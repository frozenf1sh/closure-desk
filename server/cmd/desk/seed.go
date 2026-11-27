package main

import (
	"context"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"io"
	"os"
	"path/filepath"

	"github.com/frozenf1sh/closure-desk/server/internal/edit"
	"github.com/frozenf1sh/closure-desk/server/internal/friends"
	"github.com/frozenf1sh/closure-desk/server/internal/gallery"
	"github.com/frozenf1sh/closure-desk/server/internal/media"
	"github.com/frozenf1sh/closure-desk/server/internal/music"
	"github.com/frozenf1sh/closure-desk/server/internal/portfolio"
	"github.com/frozenf1sh/closure-desk/server/internal/publishing"
	"github.com/frozenf1sh/closure-desk/server/internal/site"
	"github.com/frozenf1sh/closure-desk/server/migrations"
)

// legacySite 对应 web/content/legacy-site.json 的旧站迁移清单结构。
type legacySite struct {
	Profile site.Profile
	Note    struct {
		site.Note
		MonthDay string `json:"month_day"`
	}
	Calendar site.Calendar
	Timeline portfolio.Timeline
	Projects []struct {
		Slug        string
		RelatedSlug string `json:"related_slug"`
		Spec        portfolio.Spec
	}
	Artworks []struct {
		Key, File string
		Details   gallery.Details
	}
	Tracks []struct {
		Key  string
		Spec music.TrackSpec
	}
	Playlists []struct {
		Key       string
		Spec      music.PlaylistSpec
		TrackKeys []string `json:"track_keys"`
	}
	OwnerPass *struct {
		File    string                   `json:"file"`
		Details friends.OwnerPassDetails `json:"details"`
	} `json:"owner_pass"`
	Friends []struct {
		Key     string          `json:"key"`
		File    string          `json:"file"`
		Details friends.Details `json:"details"`
	} `json:"friends"`
}

// preferenceMap 保存旧版浏览器偏好（顶部相片 ID 与上次歌单名）到持久 UUID 的一次性映射。
type preferenceMap struct {
	TopPhoto      map[string]string `json:"top_photo"`
	MusicPlaylist map[string]string `json:"music_playlist"`
}

// importSite 校验旧站全量资料，并可将其写入迁移后的数据库及导出一次性偏好映射。
func importSite(ctx context.Context, args []string) error {
	flags := flag.NewFlagSet("import-site", flag.ContinueOnError)
	web := flags.String("web", "web", "旧站前端根目录")
	year := flags.Int("note-year", 0, "旧近况便签所用的四位年份")
	dry := flags.Bool("dry-run", false, "只校验数据和文件")
	publish := flags.Bool("publish", false, "首次发布导入的原始草稿")
	prefOut := flags.String("preferences-out", "", "将旧照片 ID 和歌单名到 UUID 的一次性偏好映射写入指定 JSON 文件")
	if err := flags.Parse(args); err != nil {
		if errors.Is(err, flag.ErrHelp) {
			return nil
		}
		return err
	}
	if flags.NArg() != 0 || *year < 1000 || *year > 9999 {
		return errors.New("import-site 需要 -note-year 指定旧便签的四位年份")
	}
	legacy, err := readLegacy(filepath.Join(*web, "content", "legacy-site.json"))
	if err != nil {
		return err
	}
	legacy.Note.DisplayDate = fmt.Sprintf("%04d-%s", *year, legacy.Note.MonthDay)
	fmt.Printf("旧便签日期使用指定年份，推定为 %s\n", legacy.Note.DisplayDate)
	if err := legacy.validate(); err != nil {
		return err
	}
	files, err := os.OpenRoot(filepath.Join(*web, "src", "assets", "photos"))
	if err != nil {
		return err
	}
	defer files.Close()
	specs := make(map[string]media.Spec, len(legacy.Artworks))
	for _, item := range legacy.Artworks {
		spec, err := inspectAttachment(files, item.File)
		if err != nil {
			return fmt.Errorf("旧作品 %s：%w", item.Key, err)
		}
		specs[item.Key] = spec
	}
	var friendFiles *os.Root
	friendSpecs := make(map[string]media.Spec, len(legacy.Friends)+1)
	if len(legacy.Friends) > 0 || (legacy.OwnerPass != nil && legacy.OwnerPass.File != "") {
		friendFiles, err = os.OpenRoot(filepath.Join(*web, "src", "assets", "friends"))
		if err != nil {
			return err
		}
		defer friendFiles.Close()
		if legacy.OwnerPass != nil && legacy.OwnerPass.File != "" {
			spec, err := inspectAttachment(friendFiles, legacy.OwnerPass.File)
			if err != nil {
				return fmt.Errorf("站主名片头像 %s：%w", legacy.OwnerPass.File, err)
			}
			friendSpecs["owner_pass"] = spec
		}
		for _, item := range legacy.Friends {
			if item.File == "" {
				continue
			}
			spec, err := inspectAttachment(friendFiles, item.File)
			if err != nil {
				return fmt.Errorf("友链 %s 头像：%w", item.Key, err)
			}
			friendSpecs[item.Key] = spec
		}
	}
	postsDir := filepath.Join(*web, "content", "posts")
	assetsDir := filepath.Join(*web, "public", "post-assets")
	// 预先核对项目声明的关联文章在原稿目录中均真实存在。
	for _, item := range legacy.Projects {
		if item.RelatedSlug == "" {
			continue
		}
		if _, err := os.Stat(filepath.Join(postsDir, item.RelatedSlug+".md")); err != nil {
			return fmt.Errorf("项目 %s 关联文章 %s 不存在：%w", item.Slug, item.RelatedSlug, err)
		}
	}
	if err := importContent(ctx, []string{"-dir", postsDir, "-assets-dir", assetsDir, "-dry-run"}); err != nil {
		return err
	}
	fmt.Printf("站点资料校验通过，%d 假期、%d 项目、%d 履历、%d 作品、%d 友链、%d 曲目、%d 歌单\n",
		len(legacy.Calendar.Holidays), len(legacy.Projects), len(legacy.Timeline.Entries), len(legacy.Artworks), len(legacy.Friends), len(legacy.Tracks), len(legacy.Playlists))
	if *dry {
		return nil
	}
	pool, err := connectDatabase(ctx, os.Getenv("DATABASE_URL"))
	if err != nil {
		return err
	}
	defer pool.Close()
	if err := migrations.Check(ctx, pool); err != nil {
		return err
	}
	objects, err := loadObjects()
	if err != nil {
		return err
	}
	if objects == nil {
		return errors.New("全量导入需要 R2 配置")
	}
	base, err := publicSiteURL()
	if err != nil {
		return err
	}
	writer := newSeedWriter(pool, mediaService(pool, objects, base, nil), base)
	prefs, err := writer.importAll(ctx, legacy, files, specs, friendFiles, friendSpecs, *web, *publish)
	if err != nil {
		return err
	}
	if *prefOut != "" {
		if err := writePreferences(*prefOut, prefs); err != nil {
			return err
		}
		fmt.Printf("已写入一次性偏好映射：%s（%d 作品、%d 歌单）\n", *prefOut, len(prefs.TopPhoto), len(prefs.MusicPlaylist))
	}
	return nil
}

// writePreferences 以原子替换方式输出旧版浏览器偏好迁移映射表。
func writePreferences(path string, prefs preferenceMap) error {
	data, err := json.MarshalIndent(prefs, "", "  ")
	if err != nil {
		return err
	}
	data = append(data, '\n')
	dir := filepath.Dir(path)
	if err := os.MkdirAll(dir, 0o755); err != nil {
		return err
	}
	tmp, err := os.CreateTemp(dir, ".preferences-*.tmp")
	if err != nil {
		return err
	}
	tmpName := tmp.Name()
	if _, err := tmp.Write(data); err != nil {
		tmp.Close()
		os.Remove(tmpName)
		return err
	}
	if err := tmp.Close(); err != nil {
		os.Remove(tmpName)
		return err
	}
	if err := os.Rename(tmpName, path); err != nil {
		os.Remove(tmpName)
		return err
	}
	return nil
}

// readLegacy 使用显式数据库外来源读取旧站清单。
func readLegacy(path string) (legacySite, error) {
	var out legacySite
	f, err := os.Open(path)
	if err != nil {
		return out, err
	}
	defer f.Close()
	reader := json.NewDecoder(io.LimitReader(f, 1<<20))
	reader.DisallowUnknownFields()
	if err := reader.Decode(&out); err != nil {
		return out, err
	}
	var extra any
	if err := reader.Decode(&extra); !errors.Is(err, io.EOF) {
		return out, errors.New("旧站清单含多余数据")
	}
	return out, nil
}

// validate 校验单例、资源字段和旧歌单内的稳定键，不访问数据库。
func (b legacySite) validate() error {
	if err := b.Profile.Validate(); err != nil {
		return err
	}
	if !site.ValidDate(b.Note.DisplayDate) {
		return errors.New("旧便签日期无效")
	}
	if err := b.Calendar.Validate(); err != nil {
		return err
	}
	if err := b.Timeline.Validate(); err != nil {
		return err
	}
	projects, photos, tracks, playlists := map[string]bool{}, map[string]bool{}, map[string]bool{}, map[string]bool{}
	for _, p := range b.Projects {
		if !edit.ValidSlug(p.Slug) || projects[p.Slug] || (p.RelatedSlug != "" && !edit.ValidSlug(p.RelatedSlug)) {
			return edit.ErrInvalid
		}
		projects[p.Slug] = true
		if _, err := p.Spec.Normalize(); err != nil {
			return err
		}
	}
	for _, p := range b.Artworks {
		if !edit.ValidSlug(p.Key) || photos[p.Key] || !publishing.ValidAttachmentPath(p.File) {
			return edit.ErrInvalid
		}
		photos[p.Key] = true
		if _, err := (gallery.Spec{Details: p.Details, ImageID: "00000000-0000-4000-8000-000000000001"}).Normalize(); err != nil {
			return err
		}
	}
	for _, t := range b.Tracks {
		if t.Key == "" || tracks[t.Key] {
			return edit.ErrInvalid
		}
		tracks[t.Key] = true
		if _, err := t.Spec.Normalize(); err != nil {
			return err
		}
	}
	for _, p := range b.Playlists {
		if p.Key == "" || playlists[p.Key] {
			return edit.ErrInvalid
		}
		playlists[p.Key] = true
		if _, err := p.Spec.Normalize(); err != nil {
			return err
		}
		membership := map[string]bool{}
		for _, key := range p.TrackKeys {
			if !tracks[key] || membership[key] {
				return edit.ErrReference
			}
			membership[key] = true
		}
	}
	if b.OwnerPass != nil {
		if b.OwnerPass.File != "" && !publishing.ValidAttachmentPath(b.OwnerPass.File) {
			return edit.ErrInvalid
		}
		if _, err := (friends.OwnerPassSpec{Details: b.OwnerPass.Details}).Normalize(); err != nil {
			return err
		}
	}
	friendKeys := map[string]bool{}
	for _, f := range b.Friends {
		if !edit.ValidSlug(f.Key) || friendKeys[f.Key] || (f.File != "" && !publishing.ValidAttachmentPath(f.File)) {
			return edit.ErrInvalid
		}
		friendKeys[f.Key] = true
		if _, err := (friends.Spec{Details: f.Details}).Normalize(); err != nil {
			return err
		}
	}
	return nil
}
