// Package postgres 持久化媒体、引用可见性、写入回执与对象清理队列。
package postgres

import (
	"context"
	"errors"
	"fmt"
	"time"

	"github.com/frozenf1sh/closure-desk/server/internal/media"
	"github.com/frozenf1sh/closure-desk/server/internal/mutation"
	"github.com/frozenf1sh/closure-desk/server/internal/receipts"
	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
	"github.com/jackc/pgx/v5/pgxpool"
)

// Store 共用服务的数据库连接池。
type Store struct{ pool *pgxpool.Pool }

// NewStore 创建 PostgreSQL 媒体存储。
func NewStore(pool *pgxpool.Pool) *Store { return &Store{pool: pool} }

const columns = `a.id::text, a.filename, a.content_type, a.source_size, a.source_sha256,
	coalesce(a.delivered_size, 0), coalesce(a.delivered_sha256, ''), coalesce(a.object_key, ''),
	a.staging_key, a.expires_at, a.state, a.version, a.created_at`

// Begin 插入待上传意图，重复调用返回原资产和截止时间。
func (s *Store) Begin(ctx context.Context, key mutation.Key, asset media.Asset) (media.Asset, error) {
	return s.apply(ctx, key, func(tx pgx.Tx) (media.Asset, error) {
		_, err := tx.Exec(ctx, `
			insert into media_assets (id, filename, content_type, source_size, source_sha256, staging_key, expires_at, created_at)
			values ($1, $2, $3, $4, $5, $6, $7, $8)
		`, asset.ID, asset.Filename, asset.ContentType, asset.Size, asset.SHA256, asset.StagingKey,
			asset.Deadline, asset.CreatedAt)
		return asset, err
	})
}

// Replay 读取相同逻辑请求已提交的结果。
func (s *Store) Replay(ctx context.Context, key mutation.Key) (media.Asset, bool, error) {
	result, found, err := receipts.Lookup[media.Asset](ctx, s.pool, key)
	return result, found, mapReceipt(err)
}

// Complete 提交对象指针或拒绝状态，清理队列与指针在同一事务内维护。
func (s *Store) Complete(ctx context.Context, key mutation.Key, previous media.Asset, candidate media.Candidate) (media.Asset, error) {
	return s.apply(ctx, key, func(tx pgx.Tx) (media.Asset, error) {
		asset, err := lockAsset(ctx, tx, previous.ID, previous.Version)
		if err != nil {
			return media.Asset{}, err
		}
		if asset.State != media.Pending || !time.Now().Before(asset.Deadline) {
			return media.Asset{}, fmt.Errorf("%w：上传意图不再待确认", media.ErrPrecondition)
		}
		if candidate.Key != "" {
			removed, err := tx.Exec(ctx, `delete from media_object_cleanup where object_key = $1 and lease is null`, candidate.Key)
			if err != nil {
				return media.Asset{}, err
			}
			if removed.RowsAffected() != 1 {
				return media.Asset{}, media.ErrConflict
			}
			asset.State, asset.ObjectKey = media.Ready, candidate.Key
			asset.DeliveredSize, asset.DeliveredSHA = candidate.Size, candidate.SHA256
		} else {
			asset.State = media.Rejected
		}
		asset.Version++
		_, err = tx.Exec(ctx, `update media_assets set state=$2, version=$3, object_key=nullif($4, ''),
			delivered_size=nullif($5, 0), delivered_sha256=nullif($6, '') where id=$1`,
			asset.ID, asset.State, asset.Version, asset.ObjectKey, asset.DeliveredSize, asset.DeliveredSHA)
		if err != nil {
			return media.Asset{}, err
		}
		return asset, enqueue(ctx, tx, asset.StagingKey, asset.Deadline.Add(time.Minute))
	})
}

// Delete 遵守文章草稿和快照的外键，在返回成功前为私有字节安排回收。
func (s *Store) Delete(ctx context.Context, key mutation.Key, id string, version int64) error {
	_, err := s.apply(ctx, key, func(tx pgx.Tx) (media.Asset, error) {
		asset, err := lockAsset(ctx, tx, id, version)
		if err != nil {
			return media.Asset{}, err
		}
		if _, err := tx.Exec(ctx, `delete from media_assets where id=$1`, id); err != nil {
			var pgErr *pgconn.PgError
			if errors.As(err, &pgErr) && pgErr.Code == "23503" {
				return media.Asset{}, fmt.Errorf("%w：附件仍有引用", media.ErrPrecondition)
			}
			return media.Asset{}, err
		}
		if asset.ObjectKey != "" {
			if err := enqueue(ctx, tx, asset.ObjectKey, time.Time{}); err != nil {
				return media.Asset{}, err
			}
		}
		return asset, enqueue(ctx, tx, asset.StagingKey, asset.Deadline.Add(time.Minute))
	})
	return err
}

// apply 认领回执、写入状态及最小审计记录，再一起提交。
func (s *Store) apply(ctx context.Context, key mutation.Key, fn func(pgx.Tx) (media.Asset, error)) (media.Asset, error) {
	var result media.Asset
	err := pgx.BeginFunc(ctx, s.pool, func(tx pgx.Tx) error {
		claimed, err := receipts.Claim(ctx, tx, key)
		if err != nil {
			return err
		}
		if !claimed {
			var found bool
			result, found, err = receipts.Lookup[media.Asset](ctx, tx, key)
			if err == nil && !found {
				return errors.New("媒体回执在事务期间丢失")
			}
			return mapReceipt(err)
		}
		result, err = fn(tx)
		if err != nil {
			return err
		}
		_, err = tx.Exec(ctx, `insert into media_audit (actor_id, operation, asset_id, version, request_id)
			values ($1, $2, $3, $4, $5)`, key.Actor, key.Operation, result.ID, result.Version, key.RequestID)
		if err != nil {
			return err
		}
		return receipts.Save(ctx, tx, key, result)
	})
	return result, err
}

// lockAsset 串行化媒体状态更改和业务绑定，并复查聚合版本。
func lockAsset(ctx context.Context, tx pgx.Tx, id string, version int64) (media.Asset, error) {
	a, err := scanAsset(tx.QueryRow(ctx, `select `+columns+` from media_assets a where a.id = $1 for update`, id))
	if err == nil && a.Version != version {
		return media.Asset{}, media.ErrConflict
	}
	return a, err
}

// Get 查询任意状态的资产。
func (s *Store) Get(ctx context.Context, id string) (media.Asset, error) {
	return scanAsset(s.pool.QueryRow(ctx, `select `+columns+` from media_assets a where a.id = $1`, id))
}

// Public 允许当前公开文章、项目、作品、友链通行证或本地曲目关联的就绪文件。
func (s *Store) Public(ctx context.Context, id string) (media.Asset, error) {
	return scanAsset(s.pool.QueryRow(ctx, `select `+columns+` from media_assets a
		where a.id = $1 and a.state = 2 and (exists (
			select 1 from post_snapshot_attachments x
			join published_posts p on (p.post_id, p.snapshot_id) = (x.post_id, x.snapshot_id)
			where x.asset_id = a.id)
			or exists (select 1 from artworks x where x.image_asset_id=a.id)
			or exists (select 1 from projects x where x.cover_asset_id=a.id)
			or exists (select 1 from friends x where x.avatar_asset_id=a.id)
			or exists (select 1 from owner_pass x where x.avatar_asset_id=a.id)
			or exists (select 1 from tracks x where x.audio_asset_id=a.id))`, id))
}

// PublishedAlias 仅查询当前公开快照的旧附件路径。
func (s *Store) PublishedAlias(ctx context.Context, slug, path string) (string, error) {
	var id string
	err := s.pool.QueryRow(ctx, `select x.asset_id::text from published_posts p
		join post_snapshot_attachments x on (p.post_id, p.snapshot_id) = (x.post_id, x.snapshot_id)
		where p.slug=$1 and x.path=$2`, slug, path).Scan(&id)
	if errors.Is(err, pgx.ErrNoRows) {
		err = media.ErrNotFound
	}
	return id, err
}

// List 使用真实排序键查询管理员媒体库。
func (s *Store) List(ctx context.Context, state media.State, after time.Time, id string, limit int) ([]media.Asset, error) {
	var stamp *time.Time
	if !after.IsZero() {
		stamp = &after
	}
	rows, err := s.pool.Query(ctx, `select `+columns+` from media_assets a
		where ($1::smallint = 0 or a.state = $1)
		and ($2::timestamptz is null or a.created_at < $2 or
			(a.created_at = $2 and a.id > nullif($3::text, '')::uuid))
		order by a.created_at desc, a.id limit $4`, state, stamp, id, limit)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var items []media.Asset
	for rows.Next() {
		item, err := scanAsset(rows)
		if err != nil {
			return nil, err
		}
		items = append(items, item)
	}
	return items, rows.Err()
}

// scanAsset 将数据库状态和交付字节信息合并为领域对象。
func scanAsset(row pgx.Row) (media.Asset, error) {
	var a media.Asset
	err := row.Scan(&a.ID, &a.Filename, &a.ContentType, &a.Size, &a.SHA256, &a.DeliveredSize, &a.DeliveredSHA,
		&a.ObjectKey, &a.StagingKey, &a.Deadline, &a.State, &a.Version, &a.CreatedAt)
	if errors.Is(err, pgx.ErrNoRows) {
		err = media.ErrNotFound
	}
	return a, err
}

// mapReceipt 将重复请求参数不符映射到媒体参数错误。
func mapReceipt(err error) error {
	if errors.Is(err, receipts.ErrReused) {
		return fmt.Errorf("%w：%v", media.ErrInvalid, err)
	}
	return err
}

// StageCleanup 在候选对象写入前持久化回收任务。
func (s *Store) StageCleanup(ctx context.Context, key string, after time.Time) error {
	return enqueue(ctx, s.pool, key, after)
}

type executor interface {
	Exec(context.Context, string, ...any) (pgconn.CommandTag, error)
}

// enqueue 登记对象的最早回收时间，已有任务保持其租约。
func enqueue(ctx context.Context, db executor, key string, after time.Time) error {
	var scheduled *time.Time
	if !after.IsZero() {
		scheduled = &after
	}
	_, err := db.Exec(ctx, `insert into media_object_cleanup (object_key, run_after)
		values ($1, coalesce($2::timestamptz, now())) on conflict (object_key) do nothing`, key, scheduled)
	return err
}

// ExpirePending 仅接管已超过截止时间的待确认记录。
func (s *Store) ExpirePending(ctx context.Context) error {
	_, err := s.pool.Exec(ctx, `with expired as (
		update media_assets set state=4, version=version+1 where id in (
			select id from media_assets where state=1 and expires_at <= now()
			order by expires_at limit 50 for update skip locked
		) returning staging_key, expires_at
	)
	insert into media_object_cleanup (object_key, run_after)
	select staging_key, expires_at+interval '1 minute' from expired on conflict (object_key) do nothing`)
	return err
}

// ClaimCleanup 认领一个到期的清理任务并延长其租约。
func (s *Store) ClaimCleanup(ctx context.Context) (media.Cleanup, bool, error) {
	job := media.Cleanup{Lease: uuid.NewString()}
	err := s.pool.QueryRow(ctx, `update media_object_cleanup set lease=$1, run_after=now()+interval '2 minutes',
		attempts=attempts+1 where object_key=(
			select object_key from media_object_cleanup where run_after <= now()
			order by run_after, object_key limit 1 for update skip locked
		) returning object_key, attempts`, job.Lease).Scan(&job.Key, &job.Attempts)
	if errors.Is(err, pgx.ErrNoRows) {
		return job, false, nil
	}
	return job, err == nil, err
}

// FinishCleanup 仅允许本轮租约持有人完成任务，失败后按次数退避。
func (s *Store) FinishCleanup(ctx context.Context, job media.Cleanup, ok bool) error {
	if ok {
		_, err := s.pool.Exec(ctx, `delete from media_object_cleanup where object_key=$1 and lease=$2`, job.Key, job.Lease)
		return err
	}
	delay := 1 << min(job.Attempts-1, 5)
	_, err := s.pool.Exec(ctx, `update media_object_cleanup set run_after=now()+$3::integer*interval '1 minute', lease=null
		where object_key=$1 and lease=$2`, job.Key, job.Lease, delay)
	return err
}
