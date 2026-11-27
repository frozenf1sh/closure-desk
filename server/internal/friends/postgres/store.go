// Package postgres 持久化有序友链通行证与站主名片通行证单例。
package postgres

import (
	"context"

	"github.com/frozenf1sh/closure-desk/server/internal/edit"
	"github.com/frozenf1sh/closure-desk/server/internal/friends"
	"github.com/frozenf1sh/closure-desk/server/internal/pagination"
	"github.com/frozenf1sh/closure-desk/server/internal/pgresource"
	"github.com/frozenf1sh/closure-desk/server/internal/receipts"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
)

const ownerAuditID = "owner_pass"

// Store 统一管理友链集合与站主名片通行证表。
type Store struct{ db *pgxpool.Pool }

// New 装配友链域使用的数据库连接池。
func New(db *pgxpool.Pool) *Store { return &Store{db} }

const friendFields = `select x.id::text, x.details, x.version,
	coalesce(x.avatar_asset_id::text, ''), coalesce(m.content_type, '')
	from friends x left join media_assets m on m.id = x.avatar_asset_id`

const ownerFields = `select x.details, x.version,
	coalesce(x.avatar_asset_id::text, ''), coalesce(m.content_type, '')
	from owner_pass x left join media_assets m on m.id = x.avatar_asset_id
	where x.singleton`

// Get 根据 UUID 读取单条友链通行证及其编辑版本。
func (s *Store) Get(ctx context.Context, id string) (friends.Friend, error) {
	return scanFriend(s.db.QueryRow(ctx, friendFields+` where x.id=$1`, id))
}

// List 按完整排序键分页读取友链通行证列表。
func (s *Store) List(ctx context.Context, after pagination.Key, limit int) ([]friends.Friend, error) {
	rows, err := s.db.Query(ctx, friendFields+` where ($1='' or (x.sort_order,x.id)>($2,nullif($1,'')::uuid)) order by x.sort_order,x.id limit $3`,
		after.ID, after.Order, limit)
	if err != nil {
		return nil, err
	}
	return pgx.CollectRows(rows, func(row pgx.CollectableRow) (friends.Friend, error) { return scanFriend(row) })
}

// Create 登记友链并锁定可选的就绪头像媒体资产。
func (s *Store) Create(ctx context.Context, cmd edit.Command, spec friends.Spec) (friends.Friend, error) {
	return receipts.Transact(ctx, s.db, cmd.Key, func(tx pgx.Tx) (friends.Friend, error) {
		if err := pgresource.Media(ctx, tx, spec.AvatarID, "image"); err != nil {
			return friends.Friend{}, err
		}
		var id string
		err := tx.QueryRow(ctx, `insert into friends (details, avatar_asset_id)
			values ($1, nullif($2, '')::uuid) returning id::text`,
			spec.Details, spec.AvatarID).Scan(&id)
		if err != nil {
			return friends.Friend{}, pgresource.Error(err)
		}
		return savedFriend(ctx, tx, cmd, id)
	})
}

// Update 锁定当前友链版本，原子合并字段掩码与可选头像引用。
func (s *Store) Update(ctx context.Context, cmd edit.Command, id string, patch edit.Patch[friends.Spec]) (friends.Friend, error) {
	return receipts.Transact(ctx, s.db, cmd.Key, func(tx pgx.Tx) (friends.Friend, error) {
		current, err := lockedFriend(ctx, tx, cmd, id)
		if err != nil {
			return friends.Friend{}, err
		}
		spec, err := patch.Apply(current.Spec)
		if err != nil {
			return friends.Friend{}, err
		}
		spec, err = spec.Normalize()
		if err != nil {
			return friends.Friend{}, err
		}
		if err := pgresource.Media(ctx, tx, spec.AvatarID, "image"); err != nil {
			return friends.Friend{}, err
		}
		_, err = tx.Exec(ctx, `update friends set details=$2, avatar_asset_id=nullif($3, '')::uuid, version=version+1 where id=$1`,
			id, spec.Details, spec.AvatarID)
		if err != nil {
			return friends.Friend{}, pgresource.Error(err)
		}
		return savedFriend(ctx, tx, cmd, id)
	})
}

// Delete 在版本验证后删除友链并释放其持有的头像媒体引用。
func (s *Store) Delete(ctx context.Context, cmd edit.Command, id string) error {
	_, err := receipts.Transact(ctx, s.db, cmd.Key, func(tx pgx.Tx) (struct{}, error) {
		if _, err := lockedFriend(ctx, tx, cmd, id); err != nil {
			return struct{}{}, err
		}
		if _, err := tx.Exec(ctx, `delete from friends where id=$1`, id); err != nil {
			return struct{}{}, pgresource.Error(err)
		}
		return struct{}{}, pgresource.Audit(ctx, tx, cmd, id, cmd.Version+1)
	})
	return err
}

// GetOwnerPass 读取站主名片通行证单例及其头像元数据。
func (s *Store) GetOwnerPass(ctx context.Context) (friends.OwnerPass, error) {
	return scanOwnerPass(s.db.QueryRow(ctx, ownerFields))
}

// UpdateOwnerPass 锁定站主名片单例版本，合并字段掩码并校验可选头像引用。
func (s *Store) UpdateOwnerPass(ctx context.Context, cmd edit.Command, patch edit.Patch[friends.OwnerPassSpec]) (friends.OwnerPass, error) {
	return receipts.Transact(ctx, s.db, cmd.Key, func(tx pgx.Tx) (friends.OwnerPass, error) {
		current, err := scanOwnerPass(tx.QueryRow(ctx, ownerFields+` for update of x`))
		if err != nil {
			return friends.OwnerPass{}, err
		}
		if current.Version != cmd.Version {
			return friends.OwnerPass{}, edit.ErrConflict
		}
		spec, err := patch.Apply(current.Spec)
		if err != nil {
			return friends.OwnerPass{}, err
		}
		spec, err = spec.Normalize()
		if err != nil {
			return friends.OwnerPass{}, err
		}
		if err := pgresource.Media(ctx, tx, spec.AvatarID, "image"); err != nil {
			return friends.OwnerPass{}, err
		}
		_, err = tx.Exec(ctx, `update owner_pass set details=$1, avatar_asset_id=nullif($2, '')::uuid, version=version+1 where singleton`,
			spec.Details, spec.AvatarID)
		if err != nil {
			return friends.OwnerPass{}, pgresource.Error(err)
		}
		updated, err := scanOwnerPass(tx.QueryRow(ctx, ownerFields))
		if err == nil {
			err = pgresource.Audit(ctx, tx, cmd, ownerAuditID, updated.Version)
		}
		return updated, err
	})
}

func lockedFriend(ctx context.Context, tx pgx.Tx, cmd edit.Command, id string) (friends.Friend, error) {
	item, err := scanFriend(tx.QueryRow(ctx, friendFields+` where x.id=$1 for update of x`, id))
	if err == nil && item.Version != cmd.Version {
		err = edit.ErrConflict
	}
	return item, err
}

func savedFriend(ctx context.Context, tx pgx.Tx, cmd edit.Command, id string) (friends.Friend, error) {
	item, err := scanFriend(tx.QueryRow(ctx, friendFields+` where x.id=$1`, id))
	if err == nil {
		err = pgresource.Audit(ctx, tx, cmd, id, item.Version)
	}
	return item, err
}

func scanFriend(row pgx.Row) (friends.Friend, error) {
	var item friends.Friend
	err := row.Scan(&item.ID, &item.Spec.Details, &item.Version, &item.Spec.AvatarID, &item.AvatarType)
	return item, pgresource.Error(err)
}

func scanOwnerPass(row pgx.Row) (friends.OwnerPass, error) {
	var item friends.OwnerPass
	err := row.Scan(&item.Spec.Details, &item.Version, &item.Spec.AvatarID, &item.AvatarType)
	return item, pgresource.Error(err)
}
