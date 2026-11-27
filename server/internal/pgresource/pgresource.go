// Package pgresource 提供资源写事务共用的引用锁和审计语句。
package pgresource

import (
	"context"
	"errors"
	"fmt"

	"github.com/frozenf1sh/closure-desk/server/internal/edit"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
)

// Error 转换记录缺失、唯一键和引用冲突。
func Error(err error) error {
	if errors.Is(err, pgx.ErrNoRows) {
		return edit.ErrNotFound
	}
	var pgErr *pgconn.PgError
	if errors.As(err, &pgErr) {
		switch pgErr.Code {
		case "23503":
			return edit.ErrReference
		case "23505":
			return edit.ErrExists
		}
	}
	return err
}

// Media 锁定符合指定媒体种类的就绪资产，防止绑定时并发删除。
func Media(ctx context.Context, tx pgx.Tx, id, kind string) error {
	if id == "" {
		return nil
	}
	var found string
	err := tx.QueryRow(ctx, `select id::text from media_assets where id=$1 and state=2
		and strpos(content_type,$2||'/')=1 for key share`, id, kind).Scan(&found)
	if errors.Is(err, pgx.ErrNoRows) {
		return fmt.Errorf("%w：需要就绪的 %s 文件", edit.ErrReference, kind)
	}
	return err
}

// Post 锁定未删除的关联文章；撤回中的文章仍可以保持关联。
func Post(ctx context.Context, tx pgx.Tx, id string) error {
	if id == "" {
		return nil
	}
	var found string
	err := tx.QueryRow(ctx, `select id::text from posts where id=$1 and deleted_at is null for key share`, id).Scan(&found)
	if errors.Is(err, pgx.ErrNoRows) {
		return edit.ErrReference
	}
	return err
}

// Audit 在资源事务内记录版本、写入人和请求标识。
func Audit(ctx context.Context, tx pgx.Tx, command edit.Command, id string, version int64) error {
	_, err := tx.Exec(ctx, `insert into desk_audit (actor_id,operation,resource_id,version,request_id)
		values ($1,$2,$3,$4,$5)`, command.Key.Actor, command.Key.Operation, id, version, command.Key.RequestID)
	return err
}
