package main

import (
	"context"
	"fmt"
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"os"
	"strings"
	"testing"
	"time"

	"connectrpc.com/connect"
	commonv1 "github.com/frozenf1sh/closure-desk/server/gen/closuredesk/common/v1"
	publishingv1 "github.com/frozenf1sh/closure-desk/server/gen/closuredesk/publishing/v1"
	"github.com/frozenf1sh/closure-desk/server/gen/closuredesk/publishing/v1/publishingv1connect"
	"github.com/frozenf1sh/closure-desk/server/internal/auth"
	"github.com/frozenf1sh/closure-desk/server/internal/publishing"
	"github.com/frozenf1sh/closure-desk/server/internal/publishing/markdown"
	"github.com/frozenf1sh/closure-desk/server/internal/publishing/postgres"
	"github.com/frozenf1sh/closure-desk/server/migrations"
	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
)

// TestPublishingHTTP 验证真实 PostgreSQL 中的并发编辑、回执和所有公开读取的可见性。
func TestPublishingHTTP(t *testing.T) {
	ctx := t.Context()
	pool := testDatabase(t)
	requireOK(t, migrations.Apply(ctx, pool))
	requireOK(t, migrations.Apply(ctx, pool))
	requireOK(t, migrations.Check(ctx, pool))

	app := httptest.NewUnstartedServer(nil)
	site, origin := oauthSite(t, app)
	provider, pending := oidcProvider(t)
	logger := slog.New(slog.NewTextHandler(io.Discard, nil))
	key := make([]byte, 32)
	sessions, err := auth.New(ctx, auth.Config{
		Issuer: provider.URL, Subject: "owner", ClientID: "closure-desk", SiteURL: site, Key: key,
	}, pool, logger, provider.Client())
	requireOK(t, err)
	service := publishing.NewService(postgres.NewStore(pool), markdown.New(), key, nil)
	app.Config.Handler = newHandler(pool, service, nil, sessions, site, key, nil, nil, logger)
	app.StartTLS()
	t.Cleanup(app.Close)
	browser := testClient(t, app)
	anonymous := testClient(t, app)
	client := publishingv1connect.NewPublishingServiceClient(anonymous, site.String()+"rpc", connect.WithHTTPGet())
	admin := publishingv1connect.NewEditorialAdminServiceClient(browser, site.String()+"rpc")
	anonAdmin := publishingv1connect.NewEditorialAdminServiceClient(anonymous, site.String()+"rpc")

	status, _, _ := testRequest(t, anonymous, "GET", site.String()+"readyz", nil)
	if status != http.StatusNoContent {
		t.Fatalf("就绪探针 = %d", status)
	}
	_, err = anonAdmin.ListEditorialPosts(ctx, connect.NewRequest(&publishingv1.ListEditorialPostsRequest{}))
	requireCode(t, err, connect.CodeUnauthenticated)
	loginAs(t, browser, site.String(), pending, "visitor", http.StatusForbidden)
	loginAs(t, browser, site.String(), pending, "owner", http.StatusSeeOther)
	csrf := csrfToken(t, browser, site.String())

	newDraft := func(slug, source string) *publishingv1.CreatePostRequest {
		return &publishingv1.CreatePostRequest{Slug: slug, Mutation: mutation(""), Draft: &publishingv1.PostDraft{SourceMarkdown: source}}
	}
	create := newDraft("beta", testSource("原始草稿", "试写", "初稿"))
	_, err = admin.CreatePost(ctx, writeRequest(create, origin, ""))
	requireCode(t, err, connect.CodePermissionDenied)
	_, err = admin.CreatePost(ctx, writeRequest(create, "https://other.invalid", csrf))
	requireCode(t, err, connect.CodePermissionDenied)
	created, err := admin.CreatePost(ctx, writeRequest(create, origin, csrf))
	requireOK(t, err)
	initial := created.Msg.Post.Summary
	if created.Header().Get("Cache-Control") != "no-store" {
		t.Fatal("后台响应缺少 no-store")
	}

	getPost := func(slug string) (*connect.Response[publishingv1.GetPostResponse], error) {
		return client.GetPost(ctx, connect.NewRequest(&publishingv1.GetPostRequest{Slug: slug}))
	}
	_, err = getPost("beta")
	requireCode(t, err, connect.CodeNotFound)
	status, _, _ = testRequest(t, anonymous, "GET", site.String()+"articles/beta", nil)
	if status != http.StatusNotFound {
		t.Fatalf("草稿无斜杠直达状态 = %d", status)
	}

	type editResult struct {
		post *publishingv1.EditorialPost
		err  error
	}
	results := make(chan editResult, 2)
	start := make(chan struct{})
	for _, source := range []string{testSource("第一位编辑", "竞态", "唯一可见正文"), testSource("第二位编辑", "竞态", "唯一可见正文")} {
		go func() {
			<-start
			res, err := admin.UpdatePostDraft(ctx, writeRequest(&publishingv1.UpdatePostDraftRequest{
				Id: initial.Id, Mutation: mutation(initial.Etag), Draft: &publishingv1.PostDraft{SourceMarkdown: source},
			}, origin, csrf))
			if err != nil {
				results <- editResult{err: err}
				return
			}
			results <- editResult{post: res.Msg.Post}
		}()
	}
	close(start)
	a, b := <-results, <-results
	if a.err != nil {
		a, b = b, a
	}
	requireOK(t, a.err)
	requireCode(t, b.err, connect.CodeAborted)
	winner := a.post
	preview, err := admin.PreviewPostDraft(ctx, connect.NewRequest(&publishingv1.PreviewPostDraftRequest{
		Id: initial.Id, ExpectedEtag: winner.Summary.Etag,
	}))
	requireOK(t, err)
	if len(preview.Msg.Headings) != 2 || preview.Msg.Headings[1].Id != "重复-2" ||
		preview.Msg.DraftRevision != winner.Summary.DraftRevision {
		t.Fatalf("预览锚点或修订号错误：%+v", preview.Msg)
	}
	publish := func(post *publishingv1.EditorialSummary, request *commonv1.Mutation) (*connect.Response[publishingv1.PublishPostResponse], error) {
		return admin.PublishPost(ctx, writeRequest(&publishingv1.PublishPostRequest{Id: post.Id, Mutation: request}, origin, csrf))
	}
	publishRequest := mutation(winner.Summary.Etag)
	type publishResult struct {
		response *connect.Response[publishingv1.PublishPostResponse]
		err      error
	}
	publications := make(chan publishResult, 2)
	for range 2 {
		go func() {
			res, err := publish(winner.Summary, publishRequest)
			publications <- publishResult{res, err}
		}()
	}
	publishedResult, concurrentReplay := <-publications, <-publications
	requireOK(t, publishedResult.err)
	requireOK(t, concurrentReplay.err)
	published := publishedResult.response
	replayed, err := publish(winner.Summary, publishRequest)
	requireOK(t, err)
	if replayed.Msg.Post.Etag != published.Msg.Post.Etag ||
		concurrentReplay.response.Msg.Post.Etag != published.Msg.Post.Etag ||
		published.Msg.Post.LiveRevision != winner.Summary.DraftRevision {
		t.Fatalf("回执或发布版本错误：%+v / %+v", replayed.Msg.Post, published.Msg.Post)
	}
	_, err = publish(winner.Summary, &commonv1.Mutation{RequestId: publishRequest.RequestId, ExpectedEtag: published.Msg.Post.Etag})
	requireCode(t, err, connect.CodeInvalidArgument)

	visible, err := getPost("beta")
	requireOK(t, err)
	source, err := client.GetPostSource(ctx, connect.NewRequest(&publishingv1.GetPostSourceRequest{Slug: "beta"}))
	requireOK(t, err)
	if source.Msg.SnapshotId != visible.Msg.Post.SnapshotId || source.Msg.SourceMarkdown != winner.Draft.SourceMarkdown ||
		visible.Msg.Post.Html != preview.Msg.Html || visible.Header().Get("Cache-Control") != "no-cache" {
		t.Fatal("源码、HTML、预览或缓存未对应到同一份快照")
	}

	second, err := admin.CreatePost(ctx, writeRequest(newDraft("alpha", testSource("同日文章", "归档", "用于公开列表")), origin, csrf))
	requireOK(t, err)
	_, err = publish(second.Msg.Post.Summary, mutation(second.Msg.Post.Summary.Etag))
	requireOK(t, err)
	checkArchive(t, client)
	visible, err = getPost("beta")
	requireOK(t, err)
	if visible.Msg.Post.Previous.GetSlug() != "alpha" || visible.Msg.Post.Next != nil {
		t.Fatalf("相邻链接错误：%+v", visible.Msg.Post)
	}

	target := site.String() + "articles/beta/"
	status, headers, html := testRequest(t, anonymous, "GET", target, nil)
	if status != http.StatusOK || !strings.Contains(html, `id="重复-2"`) || !strings.Contains(html, "唯一可见正文") {
		t.Fatalf("直达文章未返回 HTML 快照：%d %s", status, html)
	}
	conditional := http.Header{"If-None-Match": {headers.Get("ETag")}}
	status, _, _ = testRequest(t, anonymous, "GET", target, conditional)
	if status != http.StatusNotModified {
		t.Fatalf("条件请求状态 = %d", status)
	}
	status, _, body := testRequest(t, anonymous, "HEAD", target, nil)
	if status != http.StatusOK || body != "" {
		t.Fatalf("HEAD 状态 = %d，正文 = %s", status, body)
	}
	status, headers, _ = testRequest(t, anonymous, "GET", strings.TrimSuffix(target, "/")+"?view=reader", nil)
	if status != http.StatusPermanentRedirect || headers.Get("Location") != "/lab/articles/beta/?view=reader" {
		t.Fatalf("末尾斜杠跳转错误：%d %v", status, headers)
	}
	status, _, feed := testRequest(t, anonymous, "GET", site.String()+"rss.xml", nil)
	if status != http.StatusOK || !strings.Contains(feed, "<link>"+target+"</link>") ||
		!strings.Contains(feed, "urn:uuid:"+initial.Id) {
		t.Fatalf("RSS 链接或标识错误：%d %s", status, feed)
	}

	saved, err := admin.UpdatePostDraft(ctx, writeRequest(&publishingv1.UpdatePostDraftRequest{
		Id: initial.Id, Mutation: mutation(published.Msg.Post.Etag),
		Draft: &publishingv1.PostDraft{SourceMarkdown: "未写完的新稿"},
	}, origin, csrf))
	requireOK(t, err)
	_, err = publish(saved.Msg.Post.Summary, mutation(saved.Msg.Post.Summary.Etag))
	requireCode(t, err, connect.CodeInvalidArgument)
	stillVisible, err := getPost("beta")
	requireOK(t, err)
	if stillVisible.Msg.Post.SnapshotId != visible.Msg.Post.SnapshotId {
		t.Fatal("失败的发布替换了旧快照")
	}

	// 放弃未发布的草稿改动，验证草稿原稿与修订号均恢复为线上快照，且重放幂等。
	discardReq := &publishingv1.DiscardPostDraftRequest{
		Id: initial.Id, Mutation: mutation(saved.Msg.Post.Summary.Etag),
	}
	var discarded *connect.Response[publishingv1.DiscardPostDraftResponse]
	for range 2 {
		discarded, err = admin.DiscardPostDraft(ctx, writeRequest(discardReq, origin, csrf))
		requireOK(t, err)
	}
	if discarded.Msg.Post.Summary.DraftRevision != discarded.Msg.Post.Summary.LiveRevision ||
		!strings.Contains(discarded.Msg.Post.Draft.SourceMarkdown, "唯一可见正文") {
		t.Fatalf("放弃改动未恢复线上原稿：%+v", discarded.Msg.Post)
	}
	// 再次保存一份未发布草稿，供后续测试撤回保留草稿。
	saved, err = admin.UpdatePostDraft(ctx, writeRequest(&publishingv1.UpdatePostDraftRequest{
		Id: initial.Id, Mutation: mutation(discarded.Msg.Post.Summary.Etag),
		Draft: &publishingv1.PostDraft{SourceMarkdown: "撤回前保留的新稿"},
	}, origin, csrf))
	requireOK(t, err)

	_, err = admin.DeletePost(ctx, writeRequest(&publishingv1.DeletePostRequest{
		Id: initial.Id, Mutation: mutation(saved.Msg.Post.Summary.Etag),
	}, origin, csrf))
	requireCode(t, err, connect.CodeFailedPrecondition)
	withdrawn, err := admin.UnpublishPost(ctx, writeRequest(&publishingv1.UnpublishPostRequest{
		Id: initial.Id, Mutation: mutation(saved.Msg.Post.Summary.Etag),
	}, origin, csrf))
	requireOK(t, err)
	if withdrawn.Msg.Post.LiveRevision != "" || withdrawn.Msg.Post.DraftRevision != saved.Msg.Post.Summary.DraftRevision {
		t.Fatal("撤回应只清除公开指针")
	}
	status, _, _ = testRequest(t, anonymous, "GET", target, conditional)
	if status != http.StatusNotFound {
		t.Fatalf("撤回后仍可命中旧表示：%d", status)
	}
	_, err = getPost("beta")
	requireCode(t, err, connect.CodeNotFound)
	_, err = client.GetPostSource(ctx, connect.NewRequest(&publishingv1.GetPostSourceRequest{Slug: "beta"}))
	requireCode(t, err, connect.CodeNotFound)
	status, _, feed = testRequest(t, anonymous, "GET", site.String()+"rss.xml", nil)
	if status != http.StatusOK || strings.Contains(feed, target) {
		t.Fatalf("撤回后 RSS 仍有旧文章：%d %s", status, feed)
	}
	remove := &publishingv1.DeletePostRequest{Id: initial.Id, Mutation: mutation(withdrawn.Msg.Post.Etag)}
	for range 2 {
		_, err = admin.DeletePost(ctx, writeRequest(remove, origin, csrf))
		requireOK(t, err)
	}
	// 删除后的文章允许重用同名 slug，但仍阻止与未删除文章冲突。
	recreated, err := admin.CreatePost(ctx, writeRequest(newDraft("beta", testSource("重用", "归档", "删除后可重用")), origin, csrf))
	requireOK(t, err)
	if recreated.Msg.Post.Summary.Id == initial.Id {
		t.Fatal("重用 slug 时应创建新文章聚合")
	}
	_, err = admin.CreatePost(ctx, writeRequest(newDraft("beta", testSource("重复", "归档", "活跃文章不可冲突")), origin, csrf))
	requireCode(t, err, connect.CodeAlreadyExists)
	logoutTest(t, browser, origin, site.String(), csrf)
	_, err = admin.ListEditorialPosts(ctx, connect.NewRequest(&publishingv1.ListEditorialPostsRequest{}))
	requireCode(t, err, connect.CodeUnauthenticated)
}

// checkArchive 验证同日顺序、筛选前位置与绑定查询条件的分页 token。
func checkArchive(t *testing.T, client publishingv1connect.PublishingServiceClient) {
	t.Helper()
	first, err := client.ListPosts(t.Context(), connect.NewRequest(&publishingv1.ListPostsRequest{Page: &commonv1.PageRequest{PageSize: 1}}))
	requireOK(t, err)
	if first.Msg.TotalMatches != 2 || len(first.Msg.Posts) != 1 || first.Msg.Posts[0].Link.Slug != "alpha" ||
		first.Msg.NextPageToken == "" {
		t.Fatalf("公开排序或分页错误：%+v", first.Msg)
	}
	page := &commonv1.PageRequest{PageSize: 1, PageToken: first.Msg.NextPageToken}
	second, err := client.ListPosts(t.Context(), connect.NewRequest(&publishingv1.ListPostsRequest{Page: page}))
	requireOK(t, err)
	if second.Msg.TotalMatches != 2 || len(second.Msg.Posts) != 1 || second.Msg.Posts[0].Link.Slug != "beta" ||
		second.Msg.NextPageToken != "" {
		t.Fatalf("下一页或总数错误：%+v", second.Msg)
	}
	_, err = client.ListPosts(t.Context(), connect.NewRequest(&publishingv1.ListPostsRequest{Page: page, Query: "其他"}))
	requireCode(t, err, connect.CodeInvalidArgument)
	filtered, err := client.ListPosts(t.Context(), connect.NewRequest(&publishingv1.ListPostsRequest{
		Query: "BETA 竞态", Tag: "竞态", DateFrom: "2026-11-13", DateThrough: "2026-11-13",
	}))
	requireOK(t, err)
	if filtered.Msg.TotalMatches != 1 || len(filtered.Msg.Posts) != 1 || filtered.Msg.Posts[0].ArchivePosition != 2 {
		t.Fatalf("组合筛选改变了归档位置：%+v", filtered.Msg)
	}
	tagRes, err := client.ListTags(t.Context(), connect.NewRequest(&publishingv1.ListTagsRequest{}))
	requireOK(t, err)
	if len(tagRes.Msg.Tags) != 2 || len(tagRes.Msg.TagStats) != 2 ||
		tagRes.Msg.TagStats[0].Tag != "归档" || tagRes.Msg.TagStats[0].Count != 1 ||
		tagRes.Msg.TagStats[1].Tag != "竞态" || tagRes.Msg.TagStats[1].Count != 1 {
		t.Fatalf("标签统计错误：tags=%v stats=%+v", tagRes.Msg.Tags, tagRes.Msg.TagStats)
	}
}

// testDatabase 为每次集成测试建立独立 schema，并清除这一次创建的记录。
func testDatabase(t *testing.T) *pgxpool.Pool {
	t.Helper()
	dsn := os.Getenv("DESK_TEST_DATABASE_URL")
	if dsn == "" {
		t.Skip("设置 DESK_TEST_DATABASE_URL 可运行 PostgreSQL 集成测试")
	}
	admin, err := pgxpool.New(t.Context(), dsn)
	requireOK(t, err)
	t.Cleanup(admin.Close)
	schema := "desk_test_" + strings.ReplaceAll(uuid.NewString(), "-", "")
	quoted := pgx.Identifier{schema}.Sanitize()
	_, err = admin.Exec(t.Context(), "create schema "+quoted)
	requireOK(t, err)
	t.Cleanup(func() {
		ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
		defer cancel()
		if _, err := admin.Exec(ctx, "drop schema "+quoted+" cascade"); err != nil {
			t.Error(err)
		}
	})
	config, err := pgxpool.ParseConfig(dsn)
	requireOK(t, err)
	config.ConnConfig.RuntimeParams["search_path"] = schema
	pool, err := pgxpool.NewWithConfig(t.Context(), config)
	requireOK(t, err)
	t.Cleanup(pool.Close)
	return pool
}

// testSource 生成带重复中文标题的有效原稿，用于核对渲染和排序。
func testSource(title, tag, body string) string {
	return fmt.Sprintf("---\ntitle: %s\ndate: 2026-11-13\ndescription: 含有 %% 标记的简介\ntags: [%s]\n---\n\n## 重复\n\n%s\n\n## 重复\n", title, tag, body)
}

// mutation 为一次逻辑写入分配稳定的重试标识。
func mutation(etag string) *commonv1.Mutation {
	return &commonv1.Mutation{RequestId: uuid.NewString(), ExpectedEtag: etag}
}

// writeRequest 附带浏览器写 RPC 所需的同源头及对应会话的 CSRF token。
func writeRequest[T any](data *T, origin, csrf string) *connect.Request[T] {
	req := connect.NewRequest(data)
	req.Header().Set("Origin", origin)
	req.Header().Set("X-CSRF-Token", csrf)
	return req
}

// requireOK 在后续检查依赖成功结果时立即报告错误。
func requireOK(t *testing.T, err error) {
	t.Helper()
	if err != nil {
		t.Fatal(err)
	}
}

// requireCode 检查传输层返回的业务错误分类。
func requireCode(t *testing.T, err error, want connect.Code) {
	t.Helper()
	if err == nil || connect.CodeOf(err) != want {
		t.Fatalf("RPC 错误 = %v，期望 %v", err, want)
	}
}
