// Package postgres 持久化有序作品及其图片引用。
package postgres

import (
	"context"

	"github.com/frozenf1sh/closure-desk/server/internal/edit"
	"github.com/frozenf1sh/closure-desk/server/internal/gallery"
	"github.com/frozenf1sh/closure-desk/server/internal/pagination"
	"github.com/frozenf1sh/closure-desk/server/internal/pgresource"
	"github.com/frozenf1sh/closure-desk/server/internal/receipts"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
)

// Store 在一次查询中读取作品和图片元数据。
type Store struct{ db *pgxpool.Pool }

// New 装配图库使用的数据库连接池。
func New(db *pgxpool.Pool) *Store { return &Store{db} }

const fields = `select x.id::text, x.details, x.version, x.image_asset_id::text, m.content_type
	from artworks x join media_assets m on m.id=x.image_asset_id`

// Get 根据 UUID 读取作品详情和编辑版本。
func (s *Store) Get(ctx context.Context, id string) (gallery.Artwork, error) {
	return scan(s.db.QueryRow(ctx, fields+` where x.id=$1`, id))
}

// List 按完整排序键读取一页作品。
func (s *Store) List(ctx context.Context, after pagination.Key, limit int) ([]gallery.Artwork, error) {
	rows, err := s.db.Query(ctx, fields+` where ($1='' or (x.sort_order,x.id)>($2,nullif($1,'')::uuid)) order by x.sort_order,x.id limit $3`,
		after.ID, after.Order, limit)
	if err != nil {
		return nil, err
	}
	return pgx.CollectRows(rows, func(row pgx.CollectableRow) (gallery.Artwork, error) { return scan(row) })
}

// Create 登记作品并校验其初始图片。
func (s *Store) Create(ctx context.Context, cmd edit.Command, spec gallery.Spec) (gallery.Artwork, error) {
	return receipts.Transact(ctx, s.db, cmd.Key, func(tx pgx.Tx) (gallery.Artwork, error) {
		if err := refs(ctx, tx, spec); err != nil {
			return gallery.Artwork{}, err
		}
		var id string
		err := tx.QueryRow(ctx, `insert into artworks (details,image_asset_id)
			values ($1,$2) returning id::text`,
			spec.Details, spec.ImageID).Scan(&id)
		if err != nil {
			return gallery.Artwork{}, pgresource.Error(err)
		}
		return saved(ctx, tx, cmd, id)
	})
}

// Update 锁定当前版本，原子合并字段与外键。
func (s *Store) Update(ctx context.Context, cmd edit.Command, id string, patch edit.Patch[gallery.Spec]) (gallery.Artwork, error) {
	return receipts.Transact(ctx, s.db, cmd.Key, func(tx pgx.Tx) (gallery.Artwork, error) {
		current, err := locked(ctx, tx, cmd, id)
		if err != nil {
			return gallery.Artwork{}, err
		}
		spec, err := patch.Apply(current.Spec)
		if err != nil {
			return gallery.Artwork{}, err
		}
		spec, err = spec.Normalize()
		if err != nil {
			return gallery.Artwork{}, err
		}
		if err := refs(ctx, tx, spec); err != nil {
			return gallery.Artwork{}, err
		}
		_, err = tx.Exec(ctx, `update artworks set details=$2,image_asset_id=$3,version=version+1 where id=$1`, id, spec.Details, spec.ImageID)
		if err != nil {
			return gallery.Artwork{}, pgresource.Error(err)
		}
		return saved(ctx, tx, cmd, id)
	})
}

// Delete 在版本验证后释放作品持有的图片引用。
func (s *Store) Delete(ctx context.Context, cmd edit.Command, id string) error {
	_, err := receipts.Transact(ctx, s.db, cmd.Key, func(tx pgx.Tx) (struct{}, error) {
		if _, err := locked(ctx, tx, cmd, id); err != nil {
			return struct{}{}, err
		}
		if _, err := tx.Exec(ctx, `delete from artworks where id=$1`, id); err != nil {
			return struct{}{}, pgresource.Error(err)
		}
		return struct{}{}, pgresource.Audit(ctx, tx, cmd, id, cmd.Version+1)
	})
	return err
}

// locked 在作品事务中锁定聚合本身，并验证调用者所见版本。
func locked(ctx context.Context, tx pgx.Tx, cmd edit.Command, id string) (gallery.Artwork, error) {
	item, err := scan(tx.QueryRow(ctx, fields+` where x.id=$1 for update of x`, id))
	if err == nil && item.Version != cmd.Version {
		err = edit.ErrConflict
	}
	return item, err
}

// refs 验证并锁定就绪图像，确保并发删除无法破坏新引用。
func refs(ctx context.Context, tx pgx.Tx, spec gallery.Spec) error {
	return pgresource.Media(ctx, tx, spec.ImageID, "image")
}

// saved 记录审计后返回与本次写入一致的作品投影。
func saved(ctx context.Context, tx pgx.Tx, cmd edit.Command, id string) (gallery.Artwork, error) {
	item, err := scan(tx.QueryRow(ctx, fields+` where x.id=$1`, id))
	if err == nil {
		err = pgresource.Audit(ctx, tx, cmd, id, item.Version)
	}
	return item, err
}

// scan 将数据库投影转换成管理和公开接口共用的领域对象。
func scan(row pgx.Row) (gallery.Artwork, error) {
	var item gallery.Artwork
	err := row.Scan(&item.ID, &item.Spec.Details, &item.Version, &item.Spec.ImageID, &item.ImageType)
	return item, pgresource.Error(err)
}
