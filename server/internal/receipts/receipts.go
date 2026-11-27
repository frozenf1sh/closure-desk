// Package receipts 在 PostgreSQL 中为逻辑写入提供事务内认领和重试回执。
package receipts

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"time"

	"github.com/frozenf1sh/closure-desk/server/internal/mutation"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
)

var ErrReused = errors.New("request_id 已用于不同参数")

type rowReader interface {
	QueryRow(context.Context, string, ...any) pgx.Row
}

// Lookup 只返回携带相同业务参数的已提交结果。
func Lookup[T any](ctx context.Context, db rowReader, key mutation.Key) (T, bool, error) {
	var result T
	var digest []byte
	err := db.QueryRow(ctx, `
		select parameters_sha256, result from mutation_receipts
		where actor_id = $1 and procedure = $2 and request_id = $3
	`, key.Actor, key.Operation, key.RequestID).Scan(&digest, &result)
	if errors.Is(err, pgx.ErrNoRows) {
		return result, false, nil
	}
	if err == nil && !bytes.Equal(digest, key.Digest[:]) {
		return result, false, ErrReused
	}
	return result, err == nil, err
}

// Claim 在写事务中认领请求。另一个相同请求会在唯一约束上等待其提交或回滚。
func Claim(ctx context.Context, tx pgx.Tx, key mutation.Key) (bool, error) {
	tag, err := tx.Exec(ctx, `
		insert into mutation_receipts (actor_id, procedure, request_id, parameters_sha256)
		values ($1, $2, $3, $4) on conflict do nothing
	`, key.Actor, key.Operation, key.RequestID, key.Digest[:])
	return tag.RowsAffected() == 1, err
}

// Save 在变更事务提交前保存可重放的响应。
func Save(ctx context.Context, tx pgx.Tx, key mutation.Key, result any) error {
	tag, err := tx.Exec(ctx, `
		update mutation_receipts set result = $4
		where actor_id = $1 and procedure = $2 and request_id = $3
	`, key.Actor, key.Operation, key.RequestID, result)
	if err == nil && tag.RowsAffected() != 1 {
		return fmt.Errorf("写入回执缺少已认领的记录")
	}
	return err
}

// Transact 把回执、业务 SQL 和审计写入同一个短事务。
func Transact[T any](ctx context.Context, db pgxBeginner, key mutation.Key, write func(pgx.Tx) (T, error)) (T, error) {
	var result T
	err := pgx.BeginFunc(ctx, db, func(tx pgx.Tx) error {
		claimed, err := Claim(ctx, tx, key)
		if err != nil {
			return err
		}
		if !claimed {
			var found bool
			result, found, err = Lookup[T](ctx, tx, key)
			if err == nil && !found {
				return errors.New("事务期间丢失写入回执")
			}
			return err
		}
		result, err = write(tx)
		if err != nil {
			return err
		}
		return Save(ctx, tx, key, result)
	})
	return result, err
}

type pgxBeginner interface {
	Begin(context.Context) (pgx.Tx, error)
}

type pgxExecutor interface {
	Exec(context.Context, string, ...any) (pgconn.CommandTag, error)
}

// Prune 清理超过保留窗口（默认 24 小时）的写入回执，防止回执表无限增长。
func Prune(ctx context.Context, db pgxExecutor, retention time.Duration) (int64, error) {
	if retention <= 0 {
		retention = 24 * time.Hour
	}
	cutoff := time.Now().UTC().Add(-retention)
	tag, err := db.Exec(ctx, `delete from mutation_receipts where created_at < $1`, cutoff)
	return tag.RowsAffected(), err
}
