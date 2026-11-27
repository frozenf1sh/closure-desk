// Package postgres 管理曲库、歌单排序与音频引用的事务。
package postgres

import (
	"context"

	"github.com/frozenf1sh/closure-desk/server/internal/edit"
	"github.com/frozenf1sh/closure-desk/server/internal/music"
	"github.com/frozenf1sh/closure-desk/server/internal/pagination"
	"github.com/frozenf1sh/closure-desk/server/internal/pgresource"
	"github.com/frozenf1sh/closure-desk/server/internal/receipts"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
)

// Store 共用站点连接池，事务涵盖成员调序与回执。
type Store struct{ db *pgxpool.Pool }

// New 装配曲库持久化。
func New(db *pgxpool.Pool) *Store { return &Store{db} }

const tracks = `select t.id::text,t.title,t.sort_order,t.monster_siren_cid,t.audio_asset_id::text,t.version from tracks t`
const playlists = `select p.id::text,p.name,p.subtitle,p.badge,p.sort_order,p.version,
	array(select m.track_id::text from playlist_tracks m where m.playlist_id=p.id order by m.position)
	from playlists p`

// Track 查询一首收录曲目和真实来源。
func (s *Store) Track(ctx context.Context, id string) (music.Track, error) {
	return scanTrack(s.db.QueryRow(ctx, tracks+` where t.id=$1`, id))
}

// Playlist 查询歌单内容和编辑版本。
func (s *Store) Playlist(ctx context.Context, id string) (music.Playlist, error) {
	return scanPlaylist(s.db.QueryRow(ctx, playlists+` where p.id=$1`, id))
}

// Tracks 按完整排序键读取收录曲目。
func (s *Store) Tracks(ctx context.Context, after pagination.Key, limit int) ([]music.Track, error) {
	rows, err := s.db.Query(ctx, tracks+` where ($1='' or (t.sort_order,t.id)>($2,nullif($1,'')::uuid))
		order by t.sort_order,t.id limit $3`, after.ID, after.Order, limit)
	if err != nil {
		return nil, err
	}
	return pgx.CollectRows(rows, func(row pgx.CollectableRow) (music.Track, error) { return scanTrack(row) })
}

// Playlists 按完整排序键读取带有序成员的歌单。
func (s *Store) Playlists(ctx context.Context, after pagination.Key, limit int) ([]music.Playlist, error) {
	rows, err := s.db.Query(ctx, playlists+` where ($1='' or (p.sort_order,p.id)>($2,nullif($1,'')::uuid))
		order by p.sort_order,p.id limit $3`, after.ID, after.Order, limit)
	if err != nil {
		return nil, err
	}
	return pgx.CollectRows(rows, func(row pgx.CollectableRow) (music.Playlist, error) { return scanPlaylist(row) })
}

// CreateTrack 登记校验后的可播放来源。
func (s *Store) CreateTrack(ctx context.Context, cmd edit.Command, spec music.TrackSpec) (music.Track, error) {
	return receipts.Transact(ctx, s.db, cmd.Key, func(tx pgx.Tx) (music.Track, error) {
		if err := validateAudio(ctx, tx, spec); err != nil {
			return music.Track{}, err
		}
		item, err := scanTrack(tx.QueryRow(ctx, `insert into tracks(title,sort_order,monster_siren_cid,audio_asset_id)
			values($1,$2,$3,$4) returning id::text,title,sort_order,monster_siren_cid,audio_asset_id::text,version`,
			spec.Title, spec.SortOrder, spec.Source.CID, spec.Source.AudioID))
		if err == nil {
			err = pgresource.Audit(ctx, tx, cmd, item.ID, item.Version)
		}
		return item, err
	})
}

// UpdateTrack 按版本切换来源及选中字段。
func (s *Store) UpdateTrack(ctx context.Context, cmd edit.Command, id string, patch edit.Patch[music.TrackSpec]) (music.Track, error) {
	return receipts.Transact(ctx, s.db, cmd.Key, func(tx pgx.Tx) (music.Track, error) {
		current, err := scanTrack(tx.QueryRow(ctx, tracks+` where t.id=$1 for update`, id))
		if err != nil {
			return current, err
		}
		if current.Version != cmd.Version {
			return current, edit.ErrConflict
		}
		spec, err := patch.Apply(current.Spec)
		if err != nil {
			return current, err
		}
		spec, err = spec.Normalize()
		if err != nil {
			return current, err
		}
		if err = validateAudio(ctx, tx, spec); err != nil {
			return current, err
		}
		item, err := scanTrack(tx.QueryRow(ctx, `update tracks set title=$2,sort_order=$3,monster_siren_cid=$4,
			audio_asset_id=$5,version=version+1 where id=$1
			returning id::text,title,sort_order,monster_siren_cid,audio_asset_id::text,version`,
			id, spec.Title, spec.SortOrder, spec.Source.CID, spec.Source.AudioID))
		if err == nil {
			err = pgresource.Audit(ctx, tx, cmd, item.ID, item.Version)
		}
		return item, err
	})
}

// DeleteTrack 只删除没有歌单引用的曲目。
func (s *Store) DeleteTrack(ctx context.Context, cmd edit.Command, id string) error {
	_, err := receipts.Transact(ctx, s.db, cmd.Key, func(tx pgx.Tx) (struct{}, error) {
		current, err := scanTrack(tx.QueryRow(ctx, tracks+` where t.id=$1 for update`, id))
		if err != nil {
			return struct{}{}, err
		}
		if current.Version != cmd.Version {
			return struct{}{}, edit.ErrConflict
		}
		if _, err := tx.Exec(ctx, `delete from tracks where id=$1`, id); err != nil {
			return struct{}{}, pgresource.Error(err)
		}
		return struct{}{}, pgresource.Audit(ctx, tx, cmd, id, cmd.Version+1)
	})
	return err
}

// CreatePlaylist 在同一事务创建歌单及有序成员。
func (s *Store) CreatePlaylist(ctx context.Context, cmd edit.Command, spec music.PlaylistSpec) (music.Playlist, error) {
	return receipts.Transact(ctx, s.db, cmd.Key, func(tx pgx.Tx) (music.Playlist, error) {
		item := music.Playlist{Spec: spec}
		err := tx.QueryRow(ctx, `insert into playlists(name,subtitle,badge,sort_order)
			values($1,$2,$3,$4) returning id::text,version`, spec.Name, spec.Subtitle, spec.Badge, spec.SortOrder).Scan(&item.ID, &item.Version)
		if err != nil {
			return item, pgresource.Error(err)
		}
		if err = members(ctx, tx, item.ID, spec.TrackIDs); err != nil {
			return item, err
		}
		return item, pgresource.Audit(ctx, tx, cmd, item.ID, item.Version)
	})
}

// UpdatePlaylist 用已验证的成员顺序整体替换被选中的关系字段。
func (s *Store) UpdatePlaylist(ctx context.Context, cmd edit.Command, id string, patch edit.Patch[music.PlaylistSpec]) (music.Playlist, error) {
	return receipts.Transact(ctx, s.db, cmd.Key, func(tx pgx.Tx) (music.Playlist, error) {
		item, err := lockedPlaylist(ctx, tx, cmd, id)
		if err != nil {
			return item, err
		}
		spec, err := patch.Apply(item.Spec)
		if err != nil {
			return item, err
		}
		spec, err = spec.Normalize()
		if err != nil {
			return item, err
		}
		if _, selected := patch.Values["track_ids"]; selected {
			if err = members(ctx, tx, id, spec.TrackIDs); err != nil {
				return item, err
			}
		}
		err = tx.QueryRow(ctx, `update playlists set name=$2,subtitle=$3,badge=$4,sort_order=$5,version=version+1
			where id=$1 returning version`, id, spec.Name, spec.Subtitle, spec.Badge, spec.SortOrder).Scan(&item.Version)
		if err != nil {
			return item, err
		}
		item.Spec = spec
		return item, pgresource.Audit(ctx, tx, cmd, id, item.Version)
	})
}

// DeletePlaylist 移除歌单与成员关系，曲库仍独立存在。
func (s *Store) DeletePlaylist(ctx context.Context, cmd edit.Command, id string) error {
	_, err := receipts.Transact(ctx, s.db, cmd.Key, func(tx pgx.Tx) (struct{}, error) {
		if _, err := lockedPlaylist(ctx, tx, cmd, id); err != nil {
			return struct{}{}, err
		}
		if _, err := tx.Exec(ctx, `delete from playlists where id=$1`, id); err != nil {
			return struct{}{}, pgresource.Error(err)
		}
		return struct{}{}, pgresource.Audit(ctx, tx, cmd, id, cmd.Version+1)
	})
	return err
}

// lockedPlaylist 将歌单写入串行化并复核 etag。
func lockedPlaylist(ctx context.Context, tx pgx.Tx, cmd edit.Command, id string) (music.Playlist, error) {
	item, err := scanPlaylist(tx.QueryRow(ctx, playlists+` where p.id=$1 for update of p`, id))
	if err == nil && item.Version != cmd.Version {
		err = edit.ErrConflict
	}
	return item, err
}

// members 按曲目 UUID 锁定新成员，再替换歌单关系及位置。
func members(ctx context.Context, tx pgx.Tx, id string, ids []string) error {
	rows, err := tx.Query(ctx, `select id from tracks where id in(select unnest($1::text[])::uuid) order by id for key share`, ids)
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
	if count != len(ids) {
		return edit.ErrReference
	}
	if _, err := tx.Exec(ctx, `delete from playlist_tracks where playlist_id=$1`, id); err != nil {
		return err
	}
	_, err = tx.Exec(ctx, `insert into playlist_tracks(playlist_id,position,track_id)
		select $1,position,track::uuid from unnest($2::text[]) with ordinality as x(track,position)`, id, ids)
	return pgresource.Error(err)
}

// validateAudio 确保本地来源引用的是就绪音频。
func validateAudio(ctx context.Context, tx pgx.Tx, spec music.TrackSpec) error {
	if spec.Source.AudioID == nil {
		return nil
	}
	return pgresource.Media(ctx, tx, *spec.Source.AudioID, "audio")
}

// scanTrack 解析曲名、顺序和互斥来源。
func scanTrack(row pgx.Row) (music.Track, error) {
	var item music.Track
	err := row.Scan(&item.ID, &item.Spec.Title, &item.Spec.SortOrder, &item.Spec.Source.CID, &item.Spec.Source.AudioID, &item.Version)
	return item, pgresource.Error(err)
}

// scanPlaylist 解析有序成员和当前版本。
func scanPlaylist(row pgx.Row) (music.Playlist, error) {
	var item music.Playlist
	err := row.Scan(&item.ID, &item.Spec.Name, &item.Spec.Subtitle, &item.Spec.Badge, &item.Spec.SortOrder, &item.Version, &item.Spec.TrackIDs)
	return item, pgresource.Error(err)
}
