package postgres

import (
	"cmp"
	"context"
	"slices"
	"time"

	"github.com/frozenf1sh/closure-desk/server/internal/publishing"
	"github.com/jackc/pgx/v5"
)

const editorialFields = `
	p.id::text, p.slug, coalesce(nullif(d.title, ''), p.slug), p.version,
	p.draft_revision::text, coalesce(s.source_revision::text, ''), p.updated_at
`

const editorialJoin = `
	from posts p join post_drafts d on d.post_id = p.id
	left join published_posts l on l.post_id = p.id
	left join post_snapshots s on (s.post_id, s.id) = (l.post_id, l.snapshot_id)
`

const draftFields = editorialFields + `, d.source_markdown, coalesce((
	select jsonb_agg(jsonb_build_object('Path', x.path, 'AssetID', x.asset_id) order by x.path)
	from post_draft_attachments x where x.post_id = p.id
), '[]'::jsonb) `

// GetDraft 读取存续文章及其可编辑原稿。
func (s *Store) GetDraft(ctx context.Context, id string) (publishing.EditorialPost, error) {
	return draftByID(ctx, s.pool, id)
}

// GetDraftBySlug 按导入来源的自然键读取存续草稿。
func (s *Store) GetDraftBySlug(ctx context.Context, slug string) (publishing.EditorialPost, error) {
	return scanDraft(s.pool.QueryRow(ctx, `select `+draftFields+editorialJoin+
		` where p.slug = $1 and p.deleted_at is null`, slug))
}

// draftByID 可在同一事务中读取刚写入的文章。
func draftByID(ctx context.Context, db rowReader, id string) (publishing.EditorialPost, error) {
	return scanDraft(db.QueryRow(ctx, `select `+draftFields+editorialJoin+
		` where p.id = $1 and p.deleted_at is null`, id))
}

// scanDraft 还原文章后台投影和完整原稿。
func scanDraft(row pgx.Row) (publishing.EditorialPost, error) {
	var post publishing.EditorialPost
	err := row.Scan(&post.ID, &post.Slug, &post.Title, &post.Version, &post.DraftRevision,
		&post.LiveRevision, &post.UpdatedAt, &post.Source, &post.Attachments)
	return post, notFound(err)
}

// ListDrafts 按更新时间和 UUID 定位后台分页。
func (s *Store) ListDrafts(ctx context.Context, after publishing.EditorialKey, limit int) ([]publishing.EditorialSummary, error) {
	var cursorTime *time.Time
	if !after.UpdatedAt.IsZero() {
		cursorTime = &after.UpdatedAt
	}
	rows, err := s.pool.Query(ctx, `select `+editorialFields+editorialJoin+`
		where p.deleted_at is null
		  and ($1::timestamptz is null or p.updated_at < $1
		    or (p.updated_at = $1 and p.id > nullif($2::text, '')::uuid))
		order by p.updated_at desc, p.id limit $3
	`, cursorTime, after.ID, limit)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var posts []publishing.EditorialSummary
	for rows.Next() {
		var post publishing.EditorialSummary
		if err := rows.Scan(&post.ID, &post.Slug, &post.Title, &post.Version, &post.DraftRevision,
			&post.LiveRevision, &post.UpdatedAt); err != nil {
			return nil, err
		}
		posts = append(posts, post)
	}
	return posts, rows.Err()
}

const publishedJoin = `
	from published_posts l
	join post_snapshots s on (s.post_id, s.id) = (l.post_id, l.snapshot_id)
`

const postFilters = `
	($2 = '' or $2 = any(tags))
	and (nullif($3::text, '') is null or date >= nullif($3::text, '')::date)
	and (nullif($4::text, '') is null or date <= nullif($4::text, '')::date)
	and not exists (
	    select 1 from unnest($1::text[]) as q(term)
	    where strpos(lower(slug), lower(q.term)) = 0
	      and strpos(lower(title), lower(q.term)) = 0
	      and strpos(lower(description), lower(q.term)) = 0
	      and not exists (select 1 from unnest(tags) as t(tag) where strpos(lower(t.tag), lower(q.term)) > 0)
	)
`

// ListPublished 在同一数据库快照中读取匹配总数和一页文章。
func (s *Store) ListPublished(ctx context.Context, filter publishing.PostFilter, after publishing.PostKey, limit int) ([]publishing.Summary, uint32, error) {
	var posts []publishing.Summary
	var total uint32
	err := pgx.BeginTxFunc(ctx, s.pool, pgx.TxOptions{IsoLevel: pgx.RepeatableRead, AccessMode: pgx.ReadOnly}, func(tx pgx.Tx) error {
		params := []any{filter.Terms, filter.Tag, filter.DateFrom, filter.Through}
		if err := tx.QueryRow(ctx, `select count(*) `+publishedJoin+` where `+postFilters,
			params...).Scan(&total); err != nil {
			return err
		}
		// 先计算全站归档位置，再应用搜索、标签、日期和游标。
		rows, err := tx.Query(ctx, `
			with ranked as (
				select l.post_id, l.slug, l.date, s.title, s.description, s.tags, s.word_count, s.reading_minutes,
					row_number() over (order by l.date desc, l.slug) as position
		`+publishedJoin+`
			)
			select post_id::text, slug, title, to_char(date, 'YYYY-MM-DD'), description, tags, word_count, reading_minutes, position
			from ranked where `+postFilters+`
			and (nullif($5::text, '') is null or date < nullif($5::text, '')::date or (date = nullif($5::text, '')::date and slug > $6))
			order by date desc, slug limit $7
		`, append(params, after.Date, after.Slug, limit)...)
		if err != nil {
			return err
		}
		defer rows.Close()
		for rows.Next() {
			var post publishing.Summary
			if err := rows.Scan(&post.ID, &post.Slug, &post.Title, &post.Date, &post.Description,
				&post.Tags, &post.WordCount, &post.ReadingMinutes, &post.Position); err != nil {
				return err
			}
			posts = append(posts, post)
		}
		return rows.Err()
	})
	return posts, total, err
}

// GetPublished 通过同一条 SQL 读取公开正文、归档位置与上下篇。
func (s *Store) GetPublished(ctx context.Context, slug string) (publishing.Post, error) {
	var post publishing.Post
	err := s.pool.QueryRow(ctx, `
		with ranked as (
			select l.post_id, l.snapshot_id, l.slug, l.date, s.title, s.description, s.tags, s.word_count, s.reading_minutes,
				row_number() over archive as position,
				lag(l.slug, 1, '') over archive as previous_slug, lag(s.title, 1, '') over archive as previous_title,
				lead(l.slug, 1, '') over archive as next_slug, lead(s.title, 1, '') over archive as next_title
		`+publishedJoin+`
			window archive as (order by l.date desc, l.slug)
		)
		select r.post_id::text, r.slug, r.title, to_char(r.date, 'YYYY-MM-DD'), r.description, r.tags, r.word_count,
			r.reading_minutes, r.position, r.snapshot_id::text, s.html, s.headings,
			r.previous_slug, r.previous_title, r.next_slug, r.next_title
		from ranked r join post_snapshots s on (s.post_id, s.id) = (r.post_id, r.snapshot_id)
		where r.slug = $1
	`, slug).Scan(&post.ID, &post.Slug, &post.Title, &post.Date, &post.Description, &post.Tags,
		&post.WordCount, &post.ReadingMinutes, &post.Position, &post.SnapshotID, &post.HTML,
		&post.Headings, &post.Previous.Slug, &post.Previous.Title, &post.Next.Slug, &post.Next.Title)
	return post, notFound(err)
}

// GetSource 只通过公开指针读取快照原稿。
func (s *Store) GetSource(ctx context.Context, slug string) (publishing.Source, error) {
	var source publishing.Source
	err := s.pool.QueryRow(ctx, `select s.source_markdown, s.id::text `+publishedJoin+
		` where l.slug = $1`, slug).Scan(&source.Markdown, &source.SnapshotID)
	return source, notFound(err)
}

// ListTags 统计全部公开标签的文章数，按数量降序、同热度按归档最新出现位置排序。
func (s *Store) ListTags(ctx context.Context) ([]publishing.TagStat, error) {
	rows, err := s.pool.Query(ctx, `select s.tags `+publishedJoin+` order by l.date desc, l.slug`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	type entry struct {
		tag      string
		count    uint32
		firstPos int
	}
	byTag := map[string]*entry{}
	var items []*entry
	for rows.Next() {
		var tags []string
		if err := rows.Scan(&tags); err != nil {
			return nil, err
		}
		postSeen := map[string]struct{}{}
		for _, tag := range tags {
			if _, dup := postSeen[tag]; dup {
				continue
			}
			postSeen[tag] = struct{}{}
			if item, exists := byTag[tag]; exists {
				item.count++
			} else {
				item = &entry{tag: tag, count: 1, firstPos: len(items)}
				byTag[tag] = item
				items = append(items, item)
			}
		}
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	slices.SortFunc(items, func(a, b *entry) int {
		if c := cmp.Compare(b.count, a.count); c != 0 {
			return c
		}
		return cmp.Compare(a.firstPos, b.firstPos)
	})
	result := make([]publishing.TagStat, len(items))
	for i, item := range items {
		result[i] = publishing.TagStat{Tag: item.tag, Count: item.count}
	}
	return result, nil
}
