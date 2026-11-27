package main

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/json"
	"errors"
	"fmt"
	"net/url"
	"os"
	"path/filepath"
	"strings"

	"github.com/frozenf1sh/closure-desk/server/internal/edit"
	"github.com/frozenf1sh/closure-desk/server/internal/friends"
	friendspg "github.com/frozenf1sh/closure-desk/server/internal/friends/postgres"
	"github.com/frozenf1sh/closure-desk/server/internal/gallery"
	gallerypg "github.com/frozenf1sh/closure-desk/server/internal/gallery/postgres"
	"github.com/frozenf1sh/closure-desk/server/internal/media"
	musicpg "github.com/frozenf1sh/closure-desk/server/internal/music/postgres"
	projectpg "github.com/frozenf1sh/closure-desk/server/internal/portfolio/postgres"
	"github.com/frozenf1sh/closure-desk/server/internal/publishing"
	"github.com/frozenf1sh/closure-desk/server/internal/publishing/markdown"
	publishingpg "github.com/frozenf1sh/closure-desk/server/internal/publishing/postgres"
	pgsettings "github.com/frozenf1sh/closure-desk/server/internal/settings/postgres"
	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
)

const seedActor = "desk:import-site"

type seedWriter struct {
	db       *pgxpool.Pool
	assets   *media.Service
	renderer *markdown.Renderer
	posts    *publishing.Service
	projects *projectpg.Store
	gallery  *gallerypg.Store
	friends  *friendspg.Store
	music    *musicpg.Store
}

// newSeedWriter 将全量导入接到与 HTTP 管理命令相同的持久化路径。
func newSeedWriter(db *pgxpool.Pool, assets *media.Service, base *url.URL) *seedWriter {
	renderer := markdown.New()
	return &seedWriter{db, assets, renderer, publishing.NewService(publishingpg.NewStore(db), renderer, nil,
		func(id string, private bool) string { return media.URL(base, id, private) }),
		projectpg.New(db), gallerypg.New(db), friendspg.New(db), musicpg.New(db)}
}

// importAll 按依赖顺序导入站点设置、文章、展陈、友链与曲库，并返回旧版偏好映射表。
func (w *seedWriter) importAll(ctx context.Context, b legacySite, files *os.Root, specs map[string]media.Spec, friendFiles *os.Root, friendSpecs map[string]media.Spec, web string, publish bool) (preferenceMap, error) {
	prefs := preferenceMap{
		TopPhoto:      make(map[string]string, len(b.Artworks)),
		MusicPlaylist: make(map[string]string, len(b.Playlists)),
	}
	if err := seedSetting(ctx, w.db, "profile", b.Profile); err != nil {
		return prefs, err
	}
	if err := seedSetting(ctx, w.db, "desk_note", b.Note.Note); err != nil {
		return prefs, err
	}
	if err := seedSetting(ctx, w.db, "holiday_calendar", b.Calendar); err != nil {
		return prefs, err
	}
	if err := seedSetting(ctx, w.db, "timeline", b.Timeline); err != nil {
		return prefs, err
	}
	if err := w.importPosts(ctx, web, publish); err != nil {
		return prefs, err
	}
	if err := w.importExhibits(ctx, b, files, specs, prefs.TopPhoto); err != nil {
		return prefs, err
	}
	if err := w.importFriends(ctx, b, friendFiles, friendSpecs); err != nil {
		return prefs, err
	}
	if err := w.importMusic(ctx, b, prefs.MusicPlaylist); err != nil {
		return prefs, err
	}
	return prefs, nil
}

// importPosts 导入原稿，并仅对尚未经编辑的初始草稿执行一次明确要求的发布。
func (w *seedWriter) importPosts(ctx context.Context, web string, publish bool) error {
	dir := filepath.Join(web, "content", "posts")
	assetsDir := filepath.Join(web, "public", "post-assets")
	files, err := os.ReadDir(dir)
	if err != nil {
		return err
	}
	for _, file := range files {
		if !file.Type().IsRegular() || filepath.Ext(file.Name()) != ".md" {
			continue
		}
		slug := strings.TrimSuffix(file.Name(), ".md")
		message, err := importPost(ctx, w.posts, w.assets, w.renderer, slug, filepath.Join(dir, file.Name()), assetsDir)
		if err != nil {
			return fmt.Errorf("文章 %s：%w", slug, err)
		}
		fmt.Printf("%s：%s\n", slug, message)
		if !publish {
			continue
		}
		draft, err := w.posts.DraftBySlug(ctx, slug)
		if err != nil {
			return err
		}
		if draft.LiveRevision == draft.DraftRevision {
			continue
		}
		_, err = w.posts.Mutate(ctx, publishing.Edit{
			Action: publishing.Publish, Actor: seedActor,
			RequestID: seedRequest("publication", slug), ID: draft.ID, Etag: "1",
		})
		if err != nil {
			return fmt.Errorf("初始发布 %s：%w", slug, err)
		}
	}
	return nil
}

// importExhibits 按旧项目 slug 和相片键迁移展陈，解析关联文章并记录旧相片偏好映射。
func (w *seedWriter) importExhibits(ctx context.Context, b legacySite, files *os.Root, specs map[string]media.Spec, photoIDs map[string]string) error {
	for _, item := range b.Projects {
		spec := item.Spec
		if item.RelatedSlug != "" {
			post, err := w.posts.DraftBySlug(ctx, item.RelatedSlug)
			if err != nil {
				return err
			}
			spec.PostID = post.ID
		}
		_, err := ensureSeed(ctx, w.db, "project", item.Slug, spec, false, func(cmd edit.Command) (string, int64, error) {
			value, err := w.projects.Create(ctx, cmd, item.Slug, spec)
			return value.ID, value.Version, err
		}, func(id string) (int64, error) {
			value, err := w.projects.Managed(ctx, id)
			return value.Version, err
		})
		if err != nil {
			return err
		}
	}
	for _, item := range b.Artworks {
		file := specs[item.Key]
		input := struct {
			File    media.Spec
			Details gallery.Details
		}{file, item.Details}
		id, err := ensureSeed(ctx, w.db, "artwork", item.Key, input, false, func(cmd edit.Command) (string, int64, error) {
			asset, err := importAttachment(ctx, w.assets, files, "gallery", item.File, file)
			if err != nil {
				return "", 0, err
			}
			value, err := w.gallery.Create(ctx, cmd, gallery.Spec{Details: item.Details, ImageID: asset.ID})
			return value.ID, value.Version, err
		}, func(id string) (int64, error) {
			value, err := w.gallery.Get(ctx, id)
			return value.Version, err
		})
		if err != nil {
			return err
		}
		photoIDs[item.Key] = id
	}
	return nil
}

// importFriends 导入站主名片通行证与友链通行证，按需上传本地头像资产。
func (w *seedWriter) importFriends(ctx context.Context, b legacySite, files *os.Root, specs map[string]media.Spec) error {
	if b.OwnerPass != nil {
		file := specs["owner_pass"]
		input := struct {
			File    media.Spec
			Details friends.OwnerPassDetails
		}{file, b.OwnerPass.Details}
		_, err := ensureSeed(ctx, w.db, "owner_pass", "singleton", input, true, func(cmd edit.Command) (string, int64, error) {
			var avatarID string
			if b.OwnerPass.File != "" && files != nil {
				asset, err := importAttachment(ctx, w.assets, files, "friends", b.OwnerPass.File, file)
				if err != nil {
					return "", 0, err
				}
				avatarID = asset.ID
			}
			spec := friends.OwnerPassSpec{Details: b.OwnerPass.Details, AvatarID: avatarID}
			patch, err := edit.Select(spec, []string{"details", "avatar_asset_id"})
			if err != nil {
				return "", 0, err
			}
			updated, err := w.friends.UpdateOwnerPass(ctx, cmd, patch)
			return "singleton", updated.Version, err
		}, func(string) (int64, error) {
			value, err := w.friends.GetOwnerPass(ctx)
			return value.Version, err
		})
		if err != nil {
			return err
		}
	}
	for _, item := range b.Friends {
		file := specs[item.Key]
		input := struct {
			File    media.Spec
			Details friends.Details
		}{file, item.Details}
		_, err := ensureSeed(ctx, w.db, "friend", item.Key, input, false, func(cmd edit.Command) (string, int64, error) {
			var avatarID string
			if item.File != "" && files != nil {
				asset, err := importAttachment(ctx, w.assets, files, "friends", item.File, file)
				if err != nil {
					return "", 0, err
				}
				avatarID = asset.ID
			}
			spec, err := (friends.Spec{Details: item.Details, AvatarID: avatarID}).Normalize()
			if err != nil {
				return "", 0, err
			}
			value, err := w.friends.Create(ctx, cmd, spec)
			return value.ID, value.Version, err
		}, func(id string) (int64, error) {
			value, err := w.friends.Get(ctx, id)
			return value.Version, err
		})
		if err != nil {
			return err
		}
	}
	return nil
}

// importMusic 保留原文件标识、前导零和旧歌单成员顺序，并记录旧歌单偏好映射。
func (w *seedWriter) importMusic(ctx context.Context, b legacySite, playlistIDs map[string]string) error {
	tracks := map[string]string{}
	for _, item := range b.Tracks {
		id, err := ensureSeed(ctx, w.db, "track", item.Key, item.Spec, false, func(cmd edit.Command) (string, int64, error) {
			created, err := w.music.CreateTrack(ctx, cmd, item.Spec, "")
			return created.Track.ID, created.Track.Version, err
		}, func(id string) (int64, error) {
			value, err := w.music.Track(ctx, id)
			return value.Version, err
		})
		if err != nil {
			return err
		}
		tracks[item.Key] = id
	}
	for _, item := range b.Playlists {
		spec := item.Spec
		for _, key := range item.TrackKeys {
			spec.TrackIDs = append(spec.TrackIDs, tracks[key])
		}
		id, err := ensureSeed(ctx, w.db, "playlist", item.Key, spec, false, func(cmd edit.Command) (string, int64, error) {
			value, err := w.music.CreatePlaylist(ctx, cmd, spec)
			return value.ID, value.Version, err
		}, func(id string) (int64, error) {
			value, err := w.music.Playlist(ctx, id)
			return value.Version, err
		})
		if err != nil {
			return err
		}
		playlistIDs[item.Key] = id
	}
	return nil
}

// seedSetting 以初始化版本为前置条件设置一个版本化单例。
func seedSetting[T any](ctx context.Context, db *pgxpool.Pool, name string, value T) error {
	store := pgsettings.New[T](db, name)
	_, err := ensureSeed(ctx, db, "setting", name, value, true, func(cmd edit.Command) (string, int64, error) {
		row, err := store.Change(ctx, cmd, func(T) (T, error) { return value, nil })
		return name, row.Version, err
	}, func(string) (int64, error) {
		row, err := store.Get(ctx)
		return row.Version, err
	})
	return err
}

// ensureSeed 保存来源摘要及当前版本。中断后可以通过确定的请求 ID 取回已提交结果。
func ensureSeed(ctx context.Context, db *pgxpool.Pool, kind, key string, value any, singleton bool,
	apply func(edit.Command) (string, int64, error), revision func(string) (int64, error),
) (string, error) {
	payload, err := json.Marshal(value)
	if err != nil {
		return "", err
	}
	sum := sha256.Sum256(payload)
	var id string
	var version int64
	var known []byte
	err = db.QueryRow(ctx, `select resource_id,applied_version,source_sha256 from desk_imports where kind=$1 and source_key=$2`,
		kind, key).Scan(&id, &version, &known)
	if err == nil {
		current, err := revision(id)
		if errors.Is(err, edit.ErrNotFound) {
			return "", fmt.Errorf("%s %s：%w，目标记录已被删除", kind, key, edit.ErrConflict)
		}
		if err != nil {
			return "", err
		}
		if current != version || !bytes.Equal(sum[:], known) {
			return "", fmt.Errorf("%s %s：%w，来源或数据库记录已修改", kind, key, edit.ErrConflict)
		}
		fmt.Printf("%s %s：已导入\n", kind, key)
		return id, nil
	}
	if !errors.Is(err, pgx.ErrNoRows) {
		return "", err
	}
	tag := ""
	if singleton {
		tag = "1"
	}
	cmd, err := edit.New(seedActor, "seed."+kind, seedRequest(kind, key), tag, singleton, value)
	if err != nil {
		return "", err
	}
	id, version, err = apply(cmd)
	if err != nil {
		return "", fmt.Errorf("%s %s：%w", kind, key, err)
	}
	current, err := revision(id)
	if err != nil {
		return "", err
	}
	if current != version {
		return "", fmt.Errorf("%s %s：%w", kind, key, edit.ErrConflict)
	}
	_, err = db.Exec(ctx, `insert into desk_imports(kind,source_key,source_sha256,resource_id,applied_version)
		values($1,$2,$3,$4,$5) on conflict(kind,source_key) do nothing`, kind, key, sum[:], id, version)
	if err == nil {
		fmt.Printf("%s %s：已写入\n", kind, key)
	}
	return id, err
}

// seedRequest 为同一组固定来源标识分配稳定的重试 UUID。
func seedRequest(kind, key string) string {
	return uuid.NewSHA1(uuid.NameSpaceURL, []byte("closuredesk:legacy-site:"+kind+":"+key)).String()
}
