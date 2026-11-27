// Package postgres 持久化各自独立版本的站点配置单例。
package postgres

import (
	"context"

	"github.com/frozenf1sh/closure-desk/server/internal/edit"
	"github.com/frozenf1sh/closure-desk/server/internal/receipts"
	"github.com/frozenf1sh/closure-desk/server/internal/settings"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
)

// Store 读取和锁定一个固定名称的数据库单例。
type Store[T any] struct {
	db   *pgxpool.Pool
	name string
}

// New 创建指定业务单例的类型化存储。
func New[T any](db *pgxpool.Pool, name string) *Store[T] {
	return &Store[T]{db, name}
}

// Get 读取单例值及其当前版本。
func (s *Store[T]) Get(ctx context.Context) (settings.Value[T], error) {
	return scan[T](s.db.QueryRow(ctx, `select value, version from desk_settings where name=$1`, s.name))
}

// Change 串行化写入，在锁内合并字段并保存回执及审计。
func (s *Store[T]) Change(ctx context.Context, command edit.Command, apply func(T) (T, error)) (settings.Value[T], error) {
	return receipts.Transact(ctx, s.db, command.Key, func(tx pgx.Tx) (settings.Value[T], error) {
		result, err := scan[T](tx.QueryRow(ctx, `select value, version from desk_settings where name=$1 for update`, s.name))
		if err != nil {
			return result, err
		}
		if result.Version != command.Version {
			return result, edit.ErrConflict
		}
		result.Data, err = apply(result.Data)
		if err != nil {
			return result, err
		}
		err = tx.QueryRow(ctx, `update desk_settings set value=$2, version=version+1 where name=$1 returning version`,
			s.name, result.Data).Scan(&result.Version)
		if err != nil {
			return result, err
		}
		_, err = tx.Exec(ctx, `insert into desk_audit (actor_id, operation, resource_id, version, request_id)
			values ($1,$2,$3,$4,$5)`, command.Key.Actor, command.Key.Operation, s.name, result.Version, command.Key.RequestID)
		return result, err
	})
}

// scan 将 JSONB 单例解析成对应领域结构。
func scan[T any](row pgx.Row) (settings.Value[T], error) {
	var value settings.Value[T]
	err := row.Scan(&value.Data, &value.Version)
	return value, err
}
