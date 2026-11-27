// Package postgres 用 PostgreSQL 实现文章发布事务和公开快照投影。
package postgres

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"

	"github.com/frozenf1sh/closure-desk/server/internal/publishing"
	"github.com/frozenf1sh/closure-desk/server/internal/receipts"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
	"github.com/jackc/pgx/v5/pgxpool"
)

// Store 共用服务的连接池，写操作在短事务中完成。
type Store struct {
	pool *pgxpool.Pool
}

// NewStore 创建发布领域的 PostgreSQL 存储。
func NewStore(pool *pgxpool.Pool) *Store {
	return &Store{pool: pool}
}

// Replay 读取已提交的写入回执。相同请求 ID 携带不同参数时返回参数错误。
func (s *Store) Replay(ctx context.Context, key publishing.ReceiptKey) (publishing.EditorialPost, bool, error) {
	return replay(ctx, s.pool, key)
}

type rowReader interface {
	QueryRow(context.Context, string, ...any) pgx.Row
}

// replay 在连接或事务中读取回执，并复核规范化参数摘要。
func replay(ctx context.Context, db rowReader, key publishing.ReceiptKey) (publishing.EditorialPost, bool, error) {
	result, found, err := receipts.Lookup[publishing.EditorialPost](ctx, db, key)
	if errors.Is(err, receipts.ErrReused) {
		err = fmt.Errorf("%w：%v", publishing.ErrInvalid, err)
	}
	return result, found, err
}

// Apply 认领回执、复查版本并提交内容变更。收到重放时返回原结果。
func (s *Store) Apply(ctx context.Context, change publishing.Change) (publishing.EditorialPost, error) {
	var result publishing.EditorialPost
	var restoredSource string
	var restoredAttachments []publishing.Attachment
	err := pgx.BeginFunc(ctx, s.pool, func(tx pgx.Tx) error {
		key := change.Receipt
		claimed, err := receipts.Claim(ctx, tx, key)
		if err != nil {
			return err
		}
		if !claimed {
			var found bool
			result, found, err = replay(ctx, tx, key)
			if err == nil && !found {
				return errors.New("写入回执在事务期间丢失")
			}
			if err == nil && change.Action == publishing.Discard && result.ID != "" {
				if current, readErr := draftByID(ctx, tx, result.ID); readErr == nil {
					restoredSource = current.Source
					restoredAttachments = current.Attachments
				}
			}
			return err
		}

		changed := true
		if change.Action == publishing.Create {
			result, err = create(ctx, tx, change)
		} else {
			result, changed, err = changeDraft(ctx, tx, change)
		}
		if err != nil {
			return err
		}
		if changed {
			if _, err := tx.Exec(ctx, `
				insert into post_audit (actor_id, operation, post_id, version, request_id)
				values ($1, $2, $3, $4, $5)
			`, key.Actor, key.Operation, result.ID, result.Version, key.RequestID); err != nil {
				return err
			}
		}
		if change.Action == publishing.Discard {
			restoredSource = result.Source
			restoredAttachments = result.Attachments
		}
		// 原稿由同摘要的创建或保存请求提供，回执无需长期保留原稿副本。
		result.Source = ""
		result.Attachments = nil
		if change.Action == publishing.Delete {
			result = publishing.EditorialPost{}
		}
		return receipts.Save(ctx, tx, key, result)
	})
	if err == nil {
		switch change.Action {
		case publishing.Create, publishing.Save:
			result.Source = change.Source
			result.Attachments = change.Attachments
		case publishing.Discard:
			result.Source = restoredSource
			result.Attachments = restoredAttachments
		}
	}
	return result, err
}

// create 同时登记永久 slug 和初始草稿。
func create(ctx context.Context, tx pgx.Tx, change publishing.Change) (publishing.EditorialPost, error) {
	var id string
	err := tx.QueryRow(ctx, `insert into posts (slug) values ($1) returning id::text`, change.Slug).Scan(&id)
	var pgErr *pgconn.PgError
	if errors.As(err, &pgErr) && pgErr.Code == "23505" &&
		(pgErr.ConstraintName == "posts_slug_key" || pgErr.ConstraintName == "posts_active_slug_key") {
		return publishing.EditorialPost{}, publishing.ErrExists
	}
	if err != nil {
		return publishing.EditorialPost{}, err
	}
	if _, err := tx.Exec(ctx, `
		insert into post_drafts (post_id, title, source_markdown) values ($1, $2, $3)
	`, id, change.Title, change.Source); err != nil {
		return publishing.EditorialPost{}, err
	}
	if err := bindDraft(ctx, tx, id, change.Attachments); err != nil {
		return publishing.EditorialPost{}, err
	}
	return draftByID(ctx, tx, id)
}

// changeDraft 先锁定文章，再读取同一已提交状态的草稿与公开指针。
func changeDraft(ctx context.Context, tx pgx.Tx, change publishing.Change) (publishing.EditorialPost, bool, error) {
	id := change.ID
	var version int64
	if err := tx.QueryRow(ctx, `
		select version from posts where id = $1 and deleted_at is null for update
	`, id).Scan(&version); err != nil {
		return publishing.EditorialPost{}, false, notFound(err)
	}
	if version != change.Version {
		return publishing.EditorialPost{}, false, publishing.ErrConflict
	}
	post, err := draftByID(ctx, tx, id)
	if err != nil {
		return publishing.EditorialPost{}, false, err
	}
	var restoredRevision string
	switch change.Action {
	case publishing.Save:
		_, err = tx.Exec(ctx, `update post_drafts set title = $2, source_markdown = $3 where post_id = $1`,
			id, change.Title, change.Source)
		if err == nil {
			err = bindDraft(ctx, tx, id, change.Attachments)
		}
	case publishing.Publish:
		if post.LiveRevision == post.DraftRevision {
			return post, false, nil
		}
		err = publish(ctx, tx, post, change.Rendered)
	case publishing.Unpublish:
		if post.LiveRevision == "" {
			return post, false, nil
		}
		err = clearPublication(ctx, tx, id)
	case publishing.Discard:
		if post.LiveRevision == "" {
			return publishing.EditorialPost{}, false, fmt.Errorf("%w：文章尚未发布，没有可恢复的线上版本", publishing.ErrPrecondition)
		}
		if post.LiveRevision == post.DraftRevision {
			return post, false, nil
		}
		restoredRevision, err = restoreDraftFromPublished(ctx, tx, id)
	case publishing.Delete:
		if post.LiveRevision != "" {
			return publishing.EditorialPost{}, false, fmt.Errorf("%w：请先撤回文章", publishing.ErrPrecondition)
		}
		var referenced bool
		if err := tx.QueryRow(ctx, `select exists(select 1 from projects where related_post_id=$1)`, id).Scan(&referenced); err != nil {
			return publishing.EditorialPost{}, false, err
		}
		if referenced {
			return publishing.EditorialPost{}, false, fmt.Errorf("%w：请先解除项目关联", publishing.ErrPrecondition)
		}
		if _, err := tx.Exec(ctx, `delete from post_drafts where post_id = $1`, id); err != nil {
			return publishing.EditorialPost{}, false, err
		}
		err = tx.QueryRow(ctx, `
			update posts set deleted_at = now(), version = version + 1, updated_at = now()
			where id = $1 returning version
		`, id).Scan(&post.Version)
		return post, err == nil, err
	default:
		return publishing.EditorialPost{}, false, publishing.ErrInvalid
	}
	if err != nil {
		return publishing.EditorialPost{}, false, err
	}
	if restoredRevision != "" {
		_, err = tx.Exec(ctx, `
			update posts set version = version + 1, updated_at = now(), draft_revision = $2::uuid
			where id = $1
		`, id, restoredRevision)
	} else {
		_, err = tx.Exec(ctx, `
			update posts set version = version + 1, updated_at = now(),
				draft_revision = case when $2 then gen_random_uuid() else draft_revision end
			where id = $1
		`, id, change.Action == publishing.Save)
	}
	if err != nil {
		return publishing.EditorialPost{}, false, err
	}
	result, err := draftByID(ctx, tx, id)
	return result, err == nil, err
}

// restoreDraftFromPublished 用当前公开快照的标题、原稿和附件覆盖草稿，并返回对应源修订号。
func restoreDraftFromPublished(ctx context.Context, tx pgx.Tx, id string) (string, error) {
	var snapshotID, sourceRevision, title, sourceMarkdown string
	if err := tx.QueryRow(ctx, `
		select s.id::text, s.source_revision::text, s.title, s.source_markdown
		from published_posts l
		join post_snapshots s on (s.post_id, s.id) = (l.post_id, l.snapshot_id)
		where l.post_id = $1
	`, id).Scan(&snapshotID, &sourceRevision, &title, &sourceMarkdown); err != nil {
		return "", notFound(err)
	}
	if _, err := tx.Exec(ctx, `
		update post_drafts set title = $2, source_markdown = $3 where post_id = $1
	`, id, title, sourceMarkdown); err != nil {
		return "", err
	}
	if _, err := tx.Exec(ctx, `delete from post_draft_attachments where post_id = $1`, id); err != nil {
		return "", err
	}
	if _, err := tx.Exec(ctx, `
		insert into post_draft_attachments (post_id, path, asset_id)
		select post_id, path, asset_id from post_snapshot_attachments
		where post_id = $1 and snapshot_id = $2::uuid
	`, id, snapshotID); err != nil {
		return "", err
	}
	return sourceRevision, nil
}

// publish 写入已渲染快照和公开索引键，回收被替换且不可再寻址的快照。
func publish(ctx context.Context, tx pgx.Tx, post publishing.EditorialPost, rendered *publishing.Rendered) error {
	if rendered == nil {
		return errors.New("发布事务缺少渲染结果")
	}
	headings := rendered.Headings
	if headings == nil {
		headings = []publishing.Heading{}
	}
	tags := rendered.Tags
	if tags == nil {
		tags = []string{}
	}
	encoded, err := json.Marshal(headings)
	if err != nil {
		return err
	}
	var snapshot string
	if err := tx.QueryRow(ctx, `
		insert into post_snapshots (post_id, source_revision, source_markdown, title, description,
			tags, html, headings, word_count, reading_minutes)
		values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10) returning id::text
	`, post.ID, post.DraftRevision, post.Source, rendered.Title, rendered.Description,
		tags, rendered.HTML, encoded, rendered.WordCount, rendered.ReadingMinutes).Scan(&snapshot); err != nil {
		return err
	}
	if _, err := tx.Exec(ctx, `
		insert into post_snapshot_attachments (post_id, snapshot_id, path, asset_id)
		select post_id, $2, path, asset_id from post_draft_attachments where post_id=$1
	`, post.ID, snapshot); err != nil {
		return err
	}
	if _, err := tx.Exec(ctx, `
		insert into published_posts (post_id, snapshot_id, slug, date)
		values ($1, $2, $3, $4::text::date)
		on conflict (post_id) do update set snapshot_id = excluded.snapshot_id, date = excluded.date
	`, post.ID, snapshot, post.Slug, rendered.Date); err != nil {
		return err
	}
	_, err = tx.Exec(ctx, `delete from post_snapshots where post_id = $1 and id <> $2`, post.ID, snapshot)
	return err
}

// clearPublication 先移除公开指针，然后回收原发布快照。
func clearPublication(ctx context.Context, tx pgx.Tx, id string) error {
	if _, err := tx.Exec(ctx, `delete from published_posts where post_id = $1`, id); err != nil {
		return err
	}
	_, err := tx.Exec(ctx, `delete from post_snapshots where post_id = $1`, id)
	return err
}

// notFound 将数据库的空结果转换成发布领域的可见性错误。
func notFound(err error) error {
	if errors.Is(err, pgx.ErrNoRows) {
		return publishing.ErrNotFound
	}
	return err
}
