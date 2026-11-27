package main

import (
	"encoding/json"
	"errors"
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"path/filepath"
	"slices"
	"testing"

	"connectrpc.com/connect"
	friendspb "github.com/frozenf1sh/closure-desk/server/gen/closuredesk/friends/v1"
	"github.com/frozenf1sh/closure-desk/server/gen/closuredesk/friends/v1/friendsv1connect"
	gallerypb "github.com/frozenf1sh/closure-desk/server/gen/closuredesk/gallery/v1"
	"github.com/frozenf1sh/closure-desk/server/gen/closuredesk/gallery/v1/galleryv1connect"
	musicpb "github.com/frozenf1sh/closure-desk/server/gen/closuredesk/music/v1"
	"github.com/frozenf1sh/closure-desk/server/gen/closuredesk/music/v1/musicv1connect"
	portfoliopb "github.com/frozenf1sh/closure-desk/server/gen/closuredesk/portfolio/v1"
	"github.com/frozenf1sh/closure-desk/server/gen/closuredesk/portfolio/v1/portfoliov1connect"
	postpb "github.com/frozenf1sh/closure-desk/server/gen/closuredesk/publishing/v1"
	"github.com/frozenf1sh/closure-desk/server/gen/closuredesk/publishing/v1/publishingv1connect"
	sitepb "github.com/frozenf1sh/closure-desk/server/gen/closuredesk/site/v1"
	"github.com/frozenf1sh/closure-desk/server/gen/closuredesk/site/v1/sitev1connect"
	"github.com/frozenf1sh/closure-desk/server/internal/auth"
	"github.com/frozenf1sh/closure-desk/server/internal/edit"
	"github.com/frozenf1sh/closure-desk/server/internal/media"
	"github.com/frozenf1sh/closure-desk/server/internal/media/r2"
	"github.com/frozenf1sh/closure-desk/server/internal/publishing"
	"github.com/frozenf1sh/closure-desk/server/internal/publishing/markdown"
	"github.com/frozenf1sh/closure-desk/server/internal/publishing/postgres"
	"github.com/frozenf1sh/closure-desk/server/migrations"
	"google.golang.org/protobuf/types/known/fieldmaskpb"
)

// TestImportSiteDryRun 验证 dry-run 无需数据库即可校验全部旧站清单、文章、附件与相片文件。
func TestImportSiteDryRun(t *testing.T) {
	webDir := filepath.Join("..", "..", "..", "web")
	if err := importSite(t.Context(), []string{"-web", webDir, "-note-year", "2026", "-dry-run"}); err != nil {
		t.Fatalf("dry-run 校验旧站失败：%v", err)
	}
	if err := importSite(t.Context(), []string{"-web", webDir, "-dry-run"}); err == nil {
		t.Fatal("缺少 -note-year 时应报错")
	}
}

// TestImportSiteEndToEnd 在真实 PostgreSQL 和 S3Mock 上验证全量导入、偏好映射、重跑、断点恢复和人工修改冲突检测。
func TestImportSiteEndToEnd(t *testing.T) {
	endpoint := os.Getenv("DESK_TEST_S3_ENDPOINT")
	if endpoint == "" {
		t.Skip("设置 DESK_TEST_S3_ENDPOINT 可运行全站导入集成测试")
	}
	ctx := t.Context()
	pool := testDatabase(t)
	requireOK(t, migrations.Apply(ctx, pool))

	r2Endpoint, err := url.Parse(endpoint)
	requireOK(t, err)
	objects := r2.NewStore(r2.Config{
		Endpoint: r2Endpoint, Bucket: "closure-desk-test", AccessKeyID: "local-test", SecretKey: "local-test-secret",
	})
	app := httptest.NewUnstartedServer(nil)
	siteURL, origin := oauthSite(t, app)
	provider, pending := oidcProvider(t)
	logger := slog.New(slog.NewTextHandler(io.Discard, nil))
	key := make([]byte, 32)
	sessions, err := auth.New(ctx, auth.Config{
		Issuer: provider.URL, Subject: "owner", ClientID: "closure-desk", SiteURL: siteURL, Key: key,
	}, pool, logger, provider.Client())
	requireOK(t, err)
	assets := mediaService(pool, objects, siteURL, key)
	posts := publishing.NewService(postgres.NewStore(pool), markdown.New(), key, assets.AssetURL)
	app.Config.Handler = newHandler(pool, posts, assets, sessions, siteURL, key, nil, nil, logger)
	app.StartTLS()
	t.Cleanup(app.Close)

	webDir := filepath.Join("..", "..", "..", "web")
	legacy, err := readLegacy(filepath.Join(webDir, "content", "legacy-site.json"))
	requireOK(t, err)
	legacy.Note.DisplayDate = "2026-" + legacy.Note.MonthDay
	requireOK(t, legacy.validate())

	photoRoot, err := os.OpenRoot(filepath.Join(webDir, "src", "assets", "photos"))
	requireOK(t, err)
	defer photoRoot.Close()
	specs := make(map[string]media.Spec, len(legacy.Artworks))
	for _, item := range legacy.Artworks {
		spec, err := inspectAttachment(photoRoot, item.File)
		requireOK(t, err)
		specs[item.Key] = spec
	}

	friendRoot, err := os.OpenRoot(filepath.Join(webDir, "src", "assets", "friends"))
	requireOK(t, err)
	defer friendRoot.Close()
	friendSpecs := make(map[string]media.Spec, len(legacy.Friends)+1)
	if legacy.OwnerPass != nil && legacy.OwnerPass.File != "" {
		spec, err := inspectAttachment(friendRoot, legacy.OwnerPass.File)
		requireOK(t, err)
		friendSpecs["owner_pass"] = spec
	}
	for _, item := range legacy.Friends {
		if item.File == "" {
			continue
		}
		spec, err := inspectAttachment(friendRoot, item.File)
		requireOK(t, err)
		friendSpecs[item.Key] = spec
	}

	writer := newSeedWriter(pool, assets, siteURL)
	prefs, err := writer.importAll(ctx, legacy, photoRoot, specs, friendRoot, friendSpecs, webDir, true)
	requireOK(t, err)

	// 验证偏好映射文件写出与内容完整。
	prefPath := filepath.Join(t.TempDir(), "nested", "preferences.json")
	requireOK(t, writePreferences(prefPath, prefs))
	rawPref, err := os.ReadFile(prefPath)
	requireOK(t, err)
	var decodedPref preferenceMap
	requireOK(t, json.Unmarshal(rawPref, &decodedPref))
	if len(decodedPref.TopPhoto) != 9 || len(decodedPref.MusicPlaylist) != 2 {
		t.Fatalf("偏好映射数量错误：%+v", decodedPref)
	}
	if decodedPref.TopPhoto["amiya-starlight"] == "" || decodedPref.MusicPlaylist["塞壬唱片"] == "" {
		t.Fatalf("偏好映射缺少关键旧键：%+v", decodedPref)
	}

	// 通过公开和管理 RPC 逐项核对阶段 3 验收清单：
	// 3 篇文章（同日 ASCII 排序）、4 项目、4 履历、9 作品、16 曲目（前导零 CID）、2 歌单（「塞壬唱片」首位）、16 假期。
	anonymous, browser := testClient(t, app), testClient(t, app)
	loginAs(t, browser, siteURL.String(), pending, "owner", http.StatusSeeOther)
	csrf := csrfToken(t, browser, siteURL.String())
	rpcBase := siteURL.String() + "rpc"

	siteClient := sitev1connect.NewSiteServiceClient(anonymous, rpcBase, connect.WithHTTPGet())
	postClient := publishingv1connect.NewPublishingServiceClient(anonymous, rpcBase, connect.WithHTTPGet())
	portfolioClient := portfoliov1connect.NewPortfolioServiceClient(anonymous, rpcBase, connect.WithHTTPGet())
	galleryClient := galleryv1connect.NewGalleryServiceClient(anonymous, rpcBase, connect.WithHTTPGet())
	friendsClient := friendsv1connect.NewFriendsServiceClient(anonymous, rpcBase, connect.WithHTTPGet())
	musicClient := musicv1connect.NewMusicServiceClient(anonymous, rpcBase, connect.WithHTTPGet())
	musicAdmin := musicv1connect.NewMusicAdminServiceClient(browser, rpcBase)
	siteAdmin := sitev1connect.NewSiteAdminServiceClient(browser, rpcBase)

	prof, err := siteClient.GetProfile(ctx, connect.NewRequest(&sitepb.GetProfileRequest{}))
	requireOK(t, err)
	if prof.Msg.Profile.SiteName != "冻鱼的小站" || prof.Msg.Profile.GithubLogin != "frozenf1sh" || len(prof.Msg.Profile.SocialLinks) != 5 {
		t.Fatalf("导入的 Profile 不符：%+v", prof.Msg.Profile)
	}
	note, err := siteClient.GetDeskNote(ctx, connect.NewRequest(&sitepb.GetDeskNoteRequest{}))
	requireOK(t, err)
	if note.Msg.Note.DisplayDate != "2026-11-26" || len(note.Msg.Note.Items) != 3 {
		t.Fatalf("导入的 DeskNote 不符：%+v", note.Msg.Note)
	}
	cal, err := siteClient.GetHolidayCalendar(ctx, connect.NewRequest(&sitepb.GetHolidayCalendarRequest{}))
	requireOK(t, err)
	if len(cal.Msg.Calendar.Holidays) != 16 {
		t.Fatalf("假期数量 = %d，期望 16", len(cal.Msg.Calendar.Holidays))
	}

	postList, err := postClient.ListPosts(ctx, connect.NewRequest(&postpb.ListPostsRequest{}))
	requireOK(t, err)
	var slugs []string
	for _, p := range postList.Msg.Posts {
		slugs = append(slugs, p.Link.Slug)
	}
	if !slices.Equal(slugs, []string{"blog-as-desktop", "browser-terminal", "markdown-showcase"}) {
		t.Fatalf("3 篇同日文章顺序错误：%v", slugs)
	}
	// 验证文章旧附件路径按当前发布快照重定向到公开媒体入口且可读。
	redirectHeaders, _ := assertMediaStatus(t, anonymous, siteURL.String()+"post-assets/markdown-showcase/illustration.svg", nil, http.StatusTemporaryRedirect)
	assertMediaStatus(t, anonymous, origin+redirectHeaders.Get("Location"), nil, http.StatusOK)

	projList, err := portfolioClient.ListProjects(ctx, connect.NewRequest(&portfoliopb.ListProjectsRequest{}))
	requireOK(t, err)
	if len(projList.Msg.Projects) != 4 {
		t.Fatalf("项目数量 = %d，期望 4", len(projList.Msg.Projects))
	}
	if projList.Msg.Projects[0].Slug != "closure-desk" || projList.Msg.Projects[0].GetRelatedPost().GetSlug() != "blog-as-desktop" {
		t.Fatalf("首个项目关联文章投影错误：%+v", projList.Msg.Projects[0])
	}
	if projList.Msg.Projects[2].Slug != "pod-lens" || projList.Msg.Projects[2].RelatedPost != nil {
		t.Fatalf("无关联文章的项目不应有 RelatedPost：%+v", projList.Msg.Projects[2])
	}
	tl, err := portfolioClient.GetTimeline(ctx, connect.NewRequest(&portfoliopb.GetTimelineRequest{}))
	requireOK(t, err)
	if len(tl.Msg.Timeline.Entries) != 4 || tl.Msg.Timeline.Entries[0].Title != "全栈研发与个人开源" {
		t.Fatalf("履历数量或首项错误：%+v", tl.Msg.Timeline)
	}

	artList, err := galleryClient.ListArtworks(ctx, connect.NewRequest(&gallerypb.ListArtworksRequest{}))
	requireOK(t, err)
	if len(artList.Msg.Artworks) != 9 {
		t.Fatalf("作品数量 = %d，期望 9", len(artList.Msg.Artworks))
	}
	firstArt := artList.Msg.Artworks[0]
	if firstArt.Id != decodedPref.TopPhoto["amiya-starlight"] || firstArt.Details.ArtistName != "" ||
		firstArt.Details.FocalX == nil || *firstArt.Details.FocalX != 50 || *firstArt.Details.FocalY != 30 {
		t.Fatalf("首张作品映射、署名或焦点错误：%+v", firstArt)
	}
	assertMediaStatus(t, anonymous, origin+firstArt.Image.Url, nil, http.StatusOK)

	friendList, err := friendsClient.ListFriends(ctx, connect.NewRequest(&friendspb.ListFriendsRequest{}))
	requireOK(t, err)
	if len(friendList.Msg.Friends) != 1 || friendList.Msg.Friends[0].Details.Name != "m1inato's Blog" {
		t.Fatalf("友链导入错误：%+v", friendList.Msg.Friends)
	}
	assertMediaStatus(t, anonymous, origin+friendList.Msg.Friends[0].Avatar.Url, nil, http.StatusOK)
	ownerRes, err := friendsClient.GetOwnerPass(ctx, connect.NewRequest(&friendspb.GetOwnerPassRequest{}))
	requireOK(t, err)
	if ownerRes.Msg.OwnerPass.Details.Name != "冻鱼" || len(ownerRes.Msg.OwnerPass.Details.Hobbies) != 4 {
		t.Fatalf("站主名片通行证导入错误：%+v", ownerRes.Msg.OwnerPass)
	}
	assertMediaStatus(t, anonymous, origin+ownerRes.Msg.OwnerPass.Avatar.Url, nil, http.StatusOK)

	trackList, err := musicClient.ListTracks(ctx, connect.NewRequest(&musicpb.ListTracksRequest{}))
	requireOK(t, err)
	if len(trackList.Msg.Tracks) != 16 {
		t.Fatalf("曲目数量 = %d，期望 16", len(trackList.Msg.Tracks))
	}
	firstTrack, err := musicAdmin.GetManagedTrack(ctx, connect.NewRequest(&musicpb.GetManagedTrackRequest{Id: trackList.Msg.Tracks[0].Id}))
	requireOK(t, err)
	if firstTrack.Msg.Track.Spec.Source.GetMonsterSirenCid() != "048708" {
		t.Fatalf("前导零 CID 丢失：%q", firstTrack.Msg.Track.Spec.Source.GetMonsterSirenCid())
	}
	plList, err := musicClient.ListPlaylists(ctx, connect.NewRequest(&musicpb.ListPlaylistsRequest{}))
	requireOK(t, err)
	if len(plList.Msg.Playlists) != 2 || plList.Msg.Playlists[0].Spec.Name != "塞壬唱片" ||
		len(plList.Msg.Playlists[0].Spec.TrackIds) != 10 || len(plList.Msg.Playlists[1].Spec.TrackIds) != 6 ||
		plList.Msg.Playlists[0].Id != decodedPref.MusicPlaylist["塞壬唱片"] {
		t.Fatalf("歌单顺序、成员数或偏好映射错误：%+v", plList.Msg.Playlists)
	}

	// 验证幂等重跑：不重复创建记录，且偏好映射 UUID 完全一致。
	rerunPrefs, err := writer.importAll(ctx, legacy, photoRoot, specs, friendRoot, friendSpecs, webDir, true)
	requireOK(t, err)
	if rerunPrefs.TopPhoto["amiya-starlight"] != prefs.TopPhoto["amiya-starlight"] ||
		rerunPrefs.MusicPlaylist["塞壬唱片"] != prefs.MusicPlaylist["塞壬唱片"] {
		t.Fatal("重跑改变了已导入资源的 UUID")
	}

	// 验证断点恢复：模拟某条资源写入后、登记 desk_imports 前进程中断，重跑应借由回执恢复原 UUID。
	_, err = pool.Exec(ctx, `delete from desk_imports where kind='playlist' and source_key='塞壬唱片'`)
	requireOK(t, err)
	resumedPrefs, err := writer.importAll(ctx, legacy, photoRoot, specs, friendRoot, friendSpecs, webDir, true)
	requireOK(t, err)
	if resumedPrefs.MusicPlaylist["塞壬唱片"] != prefs.MusicPlaylist["塞壬唱片"] {
		t.Fatal("断点恢复未能取回原歌单 UUID")
	}

	// 验证人工编辑冲突检测：后台修改站名后，再次运行全量导入必须报版本冲突而不覆盖人工改动。
	_, err = siteAdmin.UpdateProfile(ctx, writeRequest(&sitepb.UpdateProfileRequest{
		Mutation:   mutation(prof.Msg.Etag),
		Profile:    &sitepb.Profile{SiteName: "人工修改后的站名"},
		UpdateMask: &fieldmaskpb.FieldMask{Paths: []string{"site_name"}},
	}, origin, csrf))
	requireOK(t, err)
	if _, err := writer.importAll(ctx, legacy, photoRoot, specs, friendRoot, friendSpecs, webDir, true); !errors.Is(err, edit.ErrConflict) {
		t.Fatalf("人工修改后重跑导入期望 ErrConflict，实际得到：%v", err)
	}
}
