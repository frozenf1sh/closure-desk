package main

import (
	"encoding/json"
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"slices"
	"strings"
	"testing"

	"connectrpc.com/connect"
	portfoliopb "github.com/frozenf1sh/closure-desk/server/gen/closuredesk/portfolio/v1"
	"github.com/frozenf1sh/closure-desk/server/gen/closuredesk/portfolio/v1/portfoliov1connect"
	postpb "github.com/frozenf1sh/closure-desk/server/gen/closuredesk/publishing/v1"
	"github.com/frozenf1sh/closure-desk/server/gen/closuredesk/publishing/v1/publishingv1connect"
	sitepb "github.com/frozenf1sh/closure-desk/server/gen/closuredesk/site/v1"
	"github.com/frozenf1sh/closure-desk/server/gen/closuredesk/site/v1/sitev1connect"
	"github.com/frozenf1sh/closure-desk/server/internal/auth"
	"github.com/frozenf1sh/closure-desk/server/internal/publishing"
	"github.com/frozenf1sh/closure-desk/server/internal/publishing/markdown"
	"github.com/frozenf1sh/closure-desk/server/internal/publishing/postgres"
	"github.com/frozenf1sh/closure-desk/server/internal/transport/web"
	"github.com/frozenf1sh/closure-desk/server/migrations"
	"google.golang.org/protobuf/types/known/fieldmaskpb"
)

// TestWebPagesAndCompat 验证首页、项目页、/interests.json、动态 Profile 元数据、未知路径 404 与去前缀 RPC 共存。
func TestWebPagesAndCompat(t *testing.T) {
	api := resourceAPI(t)
	ctx, rpcBase := t.Context(), api.site.String()+"rpc"
	siteAdmin := sitev1connect.NewSiteAdminServiceClient(api.browser, rpcBase)
	editor := publishingv1connect.NewEditorialAdminServiceClient(api.browser, rpcBase)
	portfolioAdmin := portfoliov1connect.NewPortfolioAdminServiceClient(api.browser, rpcBase)

	// 更新 Profile，验证首页、RSS 与 /interests.json 均实时投影同一资料。
	_, err := siteAdmin.UpdateProfile(ctx, writeRequest(&sitepb.UpdateProfileRequest{
		Mutation: mutation("1"),
		Profile: &sitepb.Profile{
			SiteName:  "冻鱼的小站",
			About:     "后端与云原生手记",
			Interests: []string{"Golang", "云原生", "Rust"},
		},
		UpdateMask: &fieldmaskpb.FieldMask{Paths: []string{"site_name", "about", "interests"}},
	}, api.origin, api.csrf))
	requireOK(t, err)

	// 创建并发布一篇带提示块与代码高亮的文章。
	src := "---\ntitle: 直达测试\ndate: 2026-11-20\ndescription: 验证直达渲染\ntags: [Go]\n---\n\n::: tip 重点\n正文内容。\n:::\n\n```go\npackage main\n```\n"
	created, err := editor.CreatePost(ctx, writeRequest(&postpb.CreatePostRequest{
		Mutation: mutation(""), Slug: "direct-post", Draft: &postpb.PostDraft{SourceMarkdown: src},
	}, api.origin, api.csrf))
	requireOK(t, err)
	published, err := editor.PublishPost(ctx, writeRequest(&postpb.PublishPostRequest{
		Id: created.Msg.Post.Summary.Id, Mutation: mutation(created.Msg.Post.Summary.Etag),
	}, api.origin, api.csrf))
	requireOK(t, err)

	// 创建关联该文章的项目以及一条履历。
	_, err = portfolioAdmin.CreateProject(ctx, writeRequest(&portfoliopb.CreateProjectRequest{
		Mutation: mutation(""), Slug: "desk-server",
		Spec: &portfoliopb.ProjectSpec{
			Details:       &portfoliopb.ProjectDetails{Name: "Desk Server", Status: portfoliopb.ProjectStatus_PROJECT_STATUS_ACTIVE, Year: 2026, Tagline: "Go 单体后端"},
			RelatedPostId: created.Msg.Post.Summary.Id,
		},
	}, api.origin, api.csrf))
	requireOK(t, err)
	_, err = portfolioAdmin.UpdateTimeline(ctx, writeRequest(&portfoliopb.UpdateTimelineRequest{
		Mutation: mutation("1"),
		Timeline: &portfoliopb.Timeline{
			Entries: []*portfoliopb.TimelineEntry{{Key: "tl-now", Period: "2026 — NOW", Title: "研发", Organization: "Closure Desk", Tone: "current"}},
		},
	}, api.origin, api.csrf))
	requireOK(t, err)

	// 1. 首页 GET / HEAD / 条件 304。
	status, headers, html := testRequest(t, api.anonymous, "GET", api.site.String(), nil)
	if status != http.StatusOK || !strings.Contains(html, "<title>冻鱼的小站 · 书桌</title>") ||
		!strings.Contains(html, "后端与云原生手记") || !strings.Contains(html, "/lab/articles/direct-post/") {
		t.Fatalf("首页内容不符：%d %s", status, html)
	}
	status, _, _ = testRequest(t, api.anonymous, "GET", api.site.String(), http.Header{"If-None-Match": {headers.Get("ETag")}})
	if status != http.StatusNotModified {
		t.Fatalf("首页条件请求 = %d", status)
	}
	status, _, body := testRequest(t, api.anonymous, "HEAD", api.site.String(), nil)
	if status != http.StatusOK || body != "" {
		t.Fatalf("首页 HEAD = %d / %q", status, body)
	}

	// 2. 项目页末尾斜杠跳转（保留查询参数）与完整无脚本内容。
	status, headers, _ = testRequest(t, api.anonymous, "GET", api.site.String()+"projects?status=active", nil)
	if status != http.StatusPermanentRedirect || headers.Get("Location") != "/lab/projects/?status=active" {
		t.Fatalf("项目页末尾斜杠跳转错误：%d %v", status, headers)
	}
	status, _, projHTML := testRequest(t, api.anonymous, "GET", api.site.String()+"projects/", nil)
	if status != http.StatusOK || !strings.Contains(projHTML, "Desk Server") ||
		!strings.Contains(projHTML, "运行中") || !strings.Contains(projHTML, "2026 — NOW") ||
		!strings.Contains(projHTML, "/lab/articles/direct-post/") {
		t.Fatalf("项目页缺少项目、履历或关联文章：%d %s", status, projHTML)
	}

	// 3. 单篇文章直达包含 Chroma 双主题 CSS 与提示块 DOM。
	status, _, postHTML := testRequest(t, api.anonymous, "GET", api.site.String()+"articles/direct-post/", nil)
	if status != http.StatusOK || !strings.Contains(postHTML, "post-callout-tip") ||
		!strings.Contains(postHTML, ".chroma .ch-k") || !strings.Contains(postHTML, "<title>直达测试 · 冻鱼的小站</title>") {
		t.Fatalf("文章直达页缺少提示块、高亮样式或站点名：%d %s", status, postHTML)
	}

	// 4. RSS 同步使用实时站名和简介。
	status, _, rss := testRequest(t, api.anonymous, "GET", api.site.String()+"rss.xml", nil)
	if status != http.StatusOK || !strings.Contains(rss, "<title>冻鱼的小站</title>") || !strings.Contains(rss, "<description>后端与云原生手记</description>") {
		t.Fatalf("RSS 未使用实时 Profile：%d %s", status, rss)
	}

	// 5. /interests.json 投影实时 Profile 兴趣列表，并支持条件 304。
	status, headers, rawInterests := testRequest(t, api.anonymous, "GET", api.site.String()+"interests.json", nil)
	if status != http.StatusOK || !strings.HasPrefix(headers.Get("Content-Type"), "application/json") {
		t.Fatalf("/interests.json 响应异常：%d %v", status, headers)
	}
	var interests []string
	requireOK(t, json.Unmarshal([]byte(rawInterests), &interests))
	if !slices.Equal(interests, []string{"Golang", "云原生", "Rust"}) {
		t.Fatalf("/interests.json 内容 = %v", interests)
	}
	status, _, _ = testRequest(t, api.anonymous, "GET", api.site.String()+"interests.json", http.Header{"If-None-Match": {headers.Get("ETag")}})
	if status != http.StatusNotModified {
		t.Fatalf("/interests.json 条件请求 = %d", status)
	}

	// 6. 撤回文章后，项目页同步隐藏该关联文章链接；未知路径返回真实 404 而非首页回退。
	_, err = editor.UnpublishPost(ctx, writeRequest(&postpb.UnpublishPostRequest{
		Id: created.Msg.Post.Summary.Id, Mutation: mutation(published.Msg.Post.Etag),
	}, api.origin, api.csrf))
	requireOK(t, err)
	status, _, projAfter := testRequest(t, api.anonymous, "GET", api.site.String()+"projects/", nil)
	if status != http.StatusOK || strings.Contains(projAfter, "/lab/articles/direct-post/") {
		t.Fatalf("撤回文章后项目页仍展示关联链接：%d %s", status, projAfter)
	}
	status, _, _ = testRequest(t, api.anonymous, "GET", api.site.String()+"unknown-page", nil)
	if status != http.StatusNotFound {
		t.Fatalf("未知路径未返回 404：%d", status)
	}

	// 7. 验证去掉 /rpc 前缀的直连 Connect 服务路径与 GET /{$} 共存。
	directRPC := publishingv1connect.NewPublishingServiceClient(api.anonymous, strings.TrimSuffix(api.site.String(), "/"), connect.WithHTTPGet())
	listResp, err := directRPC.ListPosts(ctx, connect.NewRequest(&postpb.ListPostsRequest{}))
	requireOK(t, err)
	if listResp.Msg.TotalMatches != 0 {
		t.Fatalf("直连去前缀 RPC 响应异常：%+v", listResp.Msg)
	}
}

// TestWebViteShellInjection 验证配置 Vite 页面壳后正确注入元数据、子目录资源路径、静态正文与可见性控制。
func TestWebViteShellInjection(t *testing.T) {
	ctx := t.Context()
	pool := testDatabase(t)
	requireOK(t, migrations.Apply(ctx, pool))

	const sampleShell = `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8">
  <meta name="description" content="默认简介">
  <meta name="site-root" content="/">
  <title>默认标题</title>
  <link rel="stylesheet" href="./assets/main-abc123.css">
  <script type="module" src="./assets/main-abc123.js"></script>
</head>
<body>
  <div id="app"></div>
  <!-- static-page -->
</body>
</html>`
	shell, err := web.ParseShell(sampleShell)
	requireOK(t, err)

	app := httptest.NewUnstartedServer(nil)
	siteURL, origin := oauthSite(t, app)
	provider, pending := oidcProvider(t)
	logger := slog.New(slog.NewTextHandler(io.Discard, nil))
	key := make([]byte, 32)
	sessions, err := auth.New(ctx, auth.Config{
		Issuer: provider.URL, Subject: "owner", ClientID: "closure-desk", SiteURL: siteURL, Key: key,
	}, pool, logger, provider.Client())
	requireOK(t, err)
	posts := publishing.NewService(postgres.NewStore(pool), markdown.New(), key, nil)
	app.Config.Handler = newHandler(pool, posts, nil, sessions, siteURL, key, shell, nil, logger)
	app.StartTLS()
	t.Cleanup(app.Close)

	browser, anonymous := testClient(t, app), testClient(t, app)
	loginAs(t, browser, siteURL.String(), pending, "owner", http.StatusSeeOther)
	csrf := csrfToken(t, browser, siteURL.String())
	editor := publishingv1connect.NewEditorialAdminServiceClient(browser, siteURL.String()+"rpc")

	created, err := editor.CreatePost(ctx, writeRequest(&postpb.CreatePostRequest{
		Mutation: mutation(""), Slug: "shell-post",
		Draft: &postpb.PostDraft{SourceMarkdown: testSource("页面壳文章", "测试", "静态首屏正文")},
	}, origin, csrf))
	requireOK(t, err)
	published, err := editor.PublishPost(ctx, writeRequest(&postpb.PublishPostRequest{
		Id: created.Msg.Post.Summary.Id, Mutation: mutation(created.Msg.Post.Summary.Etag),
	}, origin, csrf))
	requireOK(t, err)

	status, headers, html := testRequest(t, anonymous, "GET", siteURL.String()+"articles/shell-post/", nil)
	if status != http.StatusOK {
		t.Fatalf("壳注入文章页状态 = %d", status)
	}
	for _, want := range []string{
		`<meta name="site-root" content="/lab/">`,
		`href="/lab/assets/main-abc123.css"`,
		`src="/lab/assets/main-abc123.js"`,
		`<title>页面壳文章 · Closure Desk</title>`,
		`<body class="has-static-page">`,
		`<main class="static-page" id="static-page">`,
		`静态首屏正文`,
		`<style id="desk-chroma-css">`,
		`<link rel="canonical" href="` + siteURL.String() + `articles/shell-post/">`,
	} {
		if !strings.Contains(html, want) {
			t.Errorf("Vite 页面壳注入缺少 %q\n实际 HTML：\n%s", want, html)
		}
	}
	if strings.Contains(html, "<!-- static-page -->") {
		t.Error("未替换 static-page 占位注释")
	}

	// 撤回后携带旧 ETag 访问也必须返回真实 404，不得返回 304 或残留壳内容。
	_, err = editor.UnpublishPost(ctx, writeRequest(&postpb.UnpublishPostRequest{
		Id: created.Msg.Post.Summary.Id, Mutation: mutation(published.Msg.Post.Etag),
	}, origin, csrf))
	requireOK(t, err)
	status, _, _ = testRequest(t, anonymous, "GET", siteURL.String()+"articles/shell-post/", http.Header{"If-None-Match": {headers.Get("ETag")}})
	if status != http.StatusNotFound {
		t.Fatalf("撤回文章后壳页面状态 = %d，期望 404", status)
	}
}
