// Package postgres 用关系外键和当前发布投影存储项目。
package postgres

import (
	"context"

	"github.com/frozenf1sh/closure-desk/server/internal/edit"
	"github.com/frozenf1sh/closure-desk/server/internal/pagination"
	"github.com/frozenf1sh/closure-desk/server/internal/pgresource"
	"github.com/frozenf1sh/closure-desk/server/internal/portfolio"
	"github.com/frozenf1sh/closure-desk/server/internal/receipts"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
)

// Store 在同一个查询中读取项目和可见文章链接。
type Store struct{ db *pgxpool.Pool }

// New 装配项目使用的数据库连接池。
func New(db *pgxpool.Pool) *Store { return &Store{db} }

const fields = `select x.id::text, x.slug, x.details, x.version, coalesce(x.cover_asset_id::text,''),
	coalesce(x.related_post_id::text,''), coalesce(m.content_type,''), coalesce(p.slug,''), coalesce(s.title,'')
	from projects x
	left join media_assets m on m.id=x.cover_asset_id
	left join published_posts p on p.post_id=x.related_post_id
	left join post_snapshots s on (s.post_id,s.id)=(p.post_id,p.snapshot_id)`

// Get 根据固定的项目 slug 读取公开投影。
func (s *Store) Get(ctx context.Context, slug string) (portfolio.Project, error) {
	return scan(s.db.QueryRow(ctx, fields+` where x.slug=$1`, slug))
}

// Managed 根据 UUID 读取包含原始引用的项目。
func (s *Store) Managed(ctx context.Context, id string) (portfolio.Project, error) {
	return scan(s.db.QueryRow(ctx, fields+` where x.id=$1`, id))
}

// List 按状态和完整排序键读取一页项目。
func (s *Store) List(ctx context.Context, status int32, after pagination.Key, limit int) ([]portfolio.Project, error) {
	rows, err := s.db.Query(ctx, fields+` where ($1::smallint=0 or x.status=$1) and
		($2='' or (x.sort_order,x.id)>($3,nullif($2,'')::uuid)) order by x.sort_order,x.id limit $4`,
		status, after.ID, after.Order, limit)
	if err != nil {
		return nil, err
	}
	return pgx.CollectRows(rows, func(row pgx.CollectableRow) (portfolio.Project, error) { return scan(row) })
}

// Create 登记稳定 slug 并校验所有初始引用。
func (s *Store) Create(ctx context.Context, cmd edit.Command, slug string, spec portfolio.Spec) (portfolio.Project, error) {
	return receipts.Transact(ctx, s.db, cmd.Key, func(tx pgx.Tx) (portfolio.Project, error) {
		if err := refs(ctx, tx, spec); err != nil {
			return portfolio.Project{}, err
		}
		var id string
		err := tx.QueryRow(ctx, `insert into projects (slug,details,cover_asset_id,related_post_id)
			values ($1,$2,nullif($3,'')::uuid,nullif($4,'')::uuid) returning id::text`,
			slug, spec.Details, spec.CoverID, spec.PostID).Scan(&id)
		if err != nil {
			return portfolio.Project{}, pgresource.Error(err)
		}
		return saved(ctx, tx, cmd, id)
	})
}

// Update 锁定当前版本，原子合并字段与外键。
func (s *Store) Update(ctx context.Context, cmd edit.Command, id string, patch edit.Patch[portfolio.Spec]) (portfolio.Project, error) {
	return receipts.Transact(ctx, s.db, cmd.Key, func(tx pgx.Tx) (portfolio.Project, error) {
		current, err := locked(ctx, tx, cmd, id)
		if err != nil {
			return portfolio.Project{}, err
		}
		spec, err := patch.Apply(current.Spec)
		if err != nil {
			return portfolio.Project{}, err
		}
		spec, err = spec.Normalize()
		if err != nil {
			return portfolio.Project{}, err
		}
		if err := refs(ctx, tx, spec); err != nil {
			return portfolio.Project{}, err
		}
		_, err = tx.Exec(ctx, `update projects set details=$2,cover_asset_id=nullif($3,'')::uuid,
			related_post_id=nullif($4,'')::uuid,version=version+1 where id=$1`, id, spec.Details, spec.CoverID, spec.PostID)
		if err != nil {
			return portfolio.Project{}, pgresource.Error(err)
		}
		return saved(ctx, tx, cmd, id)
	})
}

// Delete 在版本验证后释放项目持有的引用。
func (s *Store) Delete(ctx context.Context, cmd edit.Command, id string) error {
	_, err := receipts.Transact(ctx, s.db, cmd.Key, func(tx pgx.Tx) (struct{}, error) {
		if _, err := locked(ctx, tx, cmd, id); err != nil {
			return struct{}{}, err
		}
		if _, err := tx.Exec(ctx, `delete from projects where id=$1`, id); err != nil {
			return struct{}{}, pgresource.Error(err)
		}
		return struct{}{}, pgresource.Audit(ctx, tx, cmd, id, cmd.Version+1)
	})
	return err
}

// locked 在项目事务中锁定聚合本身，并验证调用者所见版本。
func locked(ctx context.Context, tx pgx.Tx, cmd edit.Command, id string) (portfolio.Project, error) {
	item, err := scan(tx.QueryRow(ctx, fields+` where x.id=$1 for update of x`, id))
	if err == nil && item.Version != cmd.Version {
		err = edit.ErrConflict
	}
	return item, err
}

// refs 只允许就绪封面及未删除文章，并在事务中保护它们。
func refs(ctx context.Context, tx pgx.Tx, spec portfolio.Spec) error {
	if err := pgresource.Media(ctx, tx, spec.CoverID, "image"); err != nil {
		return err
	}
	return pgresource.Post(ctx, tx, spec.PostID)
}

// saved 记录审计后返回与本次写入一致的项目投影。
func saved(ctx context.Context, tx pgx.Tx, cmd edit.Command, id string) (portfolio.Project, error) {
	item, err := scan(tx.QueryRow(ctx, fields+` where x.id=$1`, id))
	if err == nil {
		err = pgresource.Audit(ctx, tx, cmd, id, item.Version)
	}
	return item, err
}

// scan 将数据库投影转换成管理和公开接口共用的领域对象。
func scan(row pgx.Row) (portfolio.Project, error) {
	var item portfolio.Project
	err := row.Scan(&item.ID, &item.Slug, &item.Spec.Details, &item.Version, &item.Spec.CoverID, &item.Spec.PostID,
		&item.CoverType, &item.PostSlug, &item.PostTitle)
	return item, pgresource.Error(err)
}
