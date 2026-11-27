package postgres

import (
	"context"

	"github.com/frozenf1sh/closure-desk/server/internal/publishing"
	"github.com/jackc/pgx/v5"
)

// bindDraft 锁定就绪图片，再在文章事务内替换全部草稿绑定。
func bindDraft(ctx context.Context, tx pgx.Tx, postID string, attachments []publishing.Attachment) error {
	if len(attachments) == 0 {
		_, err := tx.Exec(ctx, `delete from post_draft_attachments where post_id = $1`, postID)
		return err
	}
	paths := make([]string, 0, len(attachments))
	ids := make([]string, 0, len(attachments))
	unique := make(map[string]struct{}, len(attachments))
	for _, item := range attachments {
		paths = append(paths, item.Path)
		ids = append(ids, item.AssetID)
		unique[item.AssetID] = struct{}{}
	}
	rows, err := tx.Query(ctx, `select id from media_assets
		where id in (select unnest($1::text[])::uuid)
		  and state = 2 and content_type like 'image/%'
		order by id for key share`, ids)
	if err != nil {
		return err
	}
	count := 0
	for rows.Next() {
		count++
	}
	rows.Close()
	if err := rows.Err(); err != nil {
		return err
	}
	if count != len(unique) {
		return publishing.ErrAttachment
	}
	if _, err := tx.Exec(ctx, `delete from post_draft_attachments where post_id = $1`, postID); err != nil {
		return err
	}
	_, err = tx.Exec(ctx, `insert into post_draft_attachments (post_id, path, asset_id)
		select $1, x.path, x.asset_id::uuid from unnest($2::text[], $3::text[]) as x(path, asset_id)`, postID, paths, ids)
	return err
}
