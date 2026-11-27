package main

import (
	"bytes"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"strconv"
	"strings"
	"testing"

	"connectrpc.com/connect"
	commonv1 "github.com/frozenf1sh/closure-desk/server/gen/closuredesk/common/v1"
	mediav1 "github.com/frozenf1sh/closure-desk/server/gen/closuredesk/media/v1"
	"github.com/frozenf1sh/closure-desk/server/gen/closuredesk/media/v1/mediav1connect"
	publishingv1 "github.com/frozenf1sh/closure-desk/server/gen/closuredesk/publishing/v1"
	"github.com/frozenf1sh/closure-desk/server/gen/closuredesk/publishing/v1/publishingv1connect"
	"github.com/frozenf1sh/closure-desk/server/internal/auth"
	"github.com/frozenf1sh/closure-desk/server/internal/media"
	"github.com/frozenf1sh/closure-desk/server/internal/media/r2"
	"github.com/frozenf1sh/closure-desk/server/internal/publishing"
	"github.com/frozenf1sh/closure-desk/server/internal/publishing/markdown"
	"github.com/frozenf1sh/closure-desk/server/internal/publishing/postgres"
	"github.com/frozenf1sh/closure-desk/server/migrations"
)

// TestMediaPublishing 验证真实数据库和 S3 兼容容器之间的上传、发布可见性和回收。
func TestMediaPublishing(t *testing.T) {
	endpoint := os.Getenv("DESK_TEST_S3_ENDPOINT")
	if endpoint == "" {
		t.Skip("设置 DESK_TEST_S3_ENDPOINT 可运行 S3 兼容媒体集成测试")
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
	site, origin := oauthSite(t, app)
	provider, pending := oidcProvider(t)
	logger := slog.New(slog.NewTextHandler(io.Discard, nil))
	key := make([]byte, 32)
	sessions, err := auth.New(ctx, auth.Config{
		Issuer: provider.URL, Subject: "owner", ClientID: "closure-desk", SiteURL: site, Key: key,
	}, pool, logger, provider.Client())
	requireOK(t, err)
	assets := mediaService(pool, objects, site, key)
	service := publishing.NewService(postgres.NewStore(pool), markdown.New(), key, assets.AssetURL)
	app.Config.Handler = newHandler(pool, service, assets, sessions, site, key, nil, nil, logger)
	app.StartTLS()
	t.Cleanup(app.Close)
	browser, anonymous := testClient(t, app), testClient(t, app)
	editor := publishingv1connect.NewEditorialAdminServiceClient(browser, site.String()+"rpc")
	admin := mediav1connect.NewMediaAdminServiceClient(browser, site.String()+"rpc")
	anonAdmin := mediav1connect.NewMediaAdminServiceClient(anonymous, site.String()+"rpc")

	_, err = anonAdmin.ListAssets(ctx, connect.NewRequest(&mediav1.ListAssetsRequest{}))
	requireCode(t, err, connect.CodeUnauthenticated)
	loginAs(t, browser, site.String(), pending, "owner", http.StatusSeeOther)
	token := csrfToken(t, browser, site.String())

	svg, err := os.ReadFile("../../../web/public/post-assets/markdown-showcase/illustration.svg")
	requireOK(t, err)
	beginRequest := uploadRequest("illustration.svg", "image/svg+xml", svg)
	begin, err := admin.BeginUpload(ctx, writeRequest(beginRequest, origin, token))
	requireOK(t, err)
	retry, err := admin.BeginUpload(ctx, writeRequest(beginRequest, origin, token))
	requireOK(t, err)
	if begin.Msg.Asset.Id != retry.Msg.Asset.Id ||
		!begin.Msg.Target.ExpiresAt.AsTime().Equal(retry.Msg.Target.ExpiresAt.AsTime()) ||
		begin.Header().Get("Cache-Control") != "no-store" {
		t.Fatal("重复上传意图改变了目标身份、截止时间或缓存策略")
	}

	draft := &publishingv1.CreatePostRequest{
		Slug: "private-picture", Mutation: mutation(""),
		Draft: &publishingv1.PostDraft{
			SourceMarkdown: testSource("带附件", "测试", "![说明](figures/illustration.svg)"),
			Attachments:    []*publishingv1.Attachment{{Path: "figures/illustration.svg", AssetId: begin.Msg.Asset.Id}},
		},
	}
	_, err = editor.CreatePost(ctx, writeRequest(draft, origin, token))
	requireCode(t, err, connect.CodeFailedPrecondition)
	completeRequest := &mediav1.CompleteUploadRequest{
		AssetId: begin.Msg.Asset.Id, Mutation: mutation(begin.Msg.Asset.Etag),
	}
	_, err = admin.CompleteUpload(ctx, writeRequest(completeRequest, origin, token))
	requireCode(t, err, connect.CodeFailedPrecondition)
	putStaged(t, begin.Msg.Target, svg)
	completed, err := admin.CompleteUpload(ctx, writeRequest(completeRequest, origin, token))
	requireOK(t, err)
	replayed, err := admin.CompleteUpload(ctx, writeRequest(completeRequest, origin, token))
	requireOK(t, err)
	ready := completed.Msg.Asset
	if ready.State != mediav1.AssetState_ASSET_STATE_READY || ready.Sha256Hex == begin.Msg.Asset.Sha256Hex ||
		replayed.Msg.Asset.Etag != ready.Etag {
		t.Fatalf("SVG 未重新编码或确认回执错误：%+v", ready)
	}

	// 原 PUT 签名在截止前仍可重用，已确认的交付对象必须维持原字节。
	bad := []byte(`<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>`)
	putStaged(t, begin.Msg.Target, bad)
	rejectedBegin, err := admin.BeginUpload(ctx, writeRequest(uploadRequest("bad.svg", "image/svg+xml", bad), origin, token))
	requireOK(t, err)
	putStaged(t, rejectedBegin.Msg.Target, bad)
	rejected, err := admin.CompleteUpload(ctx, writeRequest(&mediav1.CompleteUploadRequest{
		AssetId: rejectedBegin.Msg.Asset.Id, Mutation: mutation(rejectedBegin.Msg.Asset.Etag),
	}, origin, token))
	requireOK(t, err)
	if rejected.Msg.Asset.State != mediav1.AssetState_ASSET_STATE_REJECTED {
		t.Fatalf("脚本 SVG 通过校验：%+v", rejected.Msg.Asset)
	}

	post, err := editor.CreatePost(ctx, writeRequest(draft, origin, token))
	requireOK(t, err)
	if len(post.Msg.Post.Draft.Attachments) != 1 {
		t.Fatal("草稿响应缺少附件绑定")
	}
	preview, err := editor.PreviewPostDraft(ctx, connect.NewRequest(&publishingv1.PreviewPostDraftRequest{
		Id: post.Msg.Post.Summary.Id, ExpectedEtag: post.Msg.Post.Summary.Etag,
	}))
	requireOK(t, err)
	private, err := admin.GetAssetPreview(ctx, connect.NewRequest(&mediav1.GetAssetPreviewRequest{Id: ready.Id}))
	requireOK(t, err)
	if !strings.Contains(preview.Msg.Html, private.Msg.Url) || private.Msg.ExpiresAt == nil {
		t.Fatal("预览图片未走私有会话地址")
	}
	abs := site.ResolveReference(&url.URL{Path: private.Msg.Url}).String()
	public := origin + assets.AssetURL(ready.Id, false)
	alias := site.String() + "post-assets/private-picture/figures/illustration.svg"
	assertMediaStatus(t, anonymous, abs, nil, http.StatusNotFound)
	assertMediaStatus(t, anonymous, public, nil, http.StatusNotFound)
	assertMediaStatus(t, anonymous, alias, nil, http.StatusNotFound)
	assertMediaStatus(t, browser, abs, nil, http.StatusOK)

	published, err := editor.PublishPost(ctx, writeRequest(&publishingv1.PublishPostRequest{
		Id: post.Msg.Post.Summary.Id, Mutation: mutation(post.Msg.Post.Summary.Etag),
	}, origin, token))
	requireOK(t, err)
	headers, html := assertMediaStatus(t, anonymous, site.String()+"articles/private-picture/", nil, http.StatusOK)
	if !strings.Contains(html, assets.AssetURL(ready.Id, false)) || strings.Contains(html, private.Msg.Url) || headers.Get("Content-Type") == "" {
		t.Fatal("公开文章未使用公开媒体路径")
	}
	redirect, _ := assertMediaStatus(t, anonymous, alias, nil, http.StatusTemporaryRedirect)
	if redirect.Get("Location") != assets.AssetURL(ready.Id, false) {
		t.Fatal("旧附件路径未指向当前公开快照")
	}
	served, content := assertMediaStatus(t, anonymous, public, nil, http.StatusOK)
	contentHash := sha256.Sum256([]byte(content))
	if served.Get("Content-Type") != "image/svg+xml" || hex.EncodeToString(contentHash[:]) != ready.Sha256Hex {
		t.Fatal("交付内容在确认之后被暂存 PUT 改变")
	}
	conditional := http.Header{"If-None-Match": {served.Get("ETag")}}
	assertMediaStatus(t, anonymous, public, conditional, http.StatusNotModified)
	ranged, partial := assertMediaStatus(t, anonymous, public, http.Header{"Range": {"bytes=0-9"}}, http.StatusPartialContent)
	if partial != content[:10] || ranged.Get("Content-Range") != "bytes 0-9/"+strconv.Itoa(len(content)) {
		t.Fatal("Range 没有读取指定的私有对象字节")
	}
	status, head, empty := testRequest(t, anonymous, "HEAD", public, nil)
	if status != http.StatusOK || empty != "" || head.Get("Content-Length") != strconv.Itoa(len(content)) {
		t.Fatal("HEAD 未返回验证过的交付大小")
	}

	unbound, err := editor.UpdatePostDraft(ctx, writeRequest(&publishingv1.UpdatePostDraftRequest{
		Id: post.Msg.Post.Summary.Id, Mutation: mutation(published.Msg.Post.Etag),
		Draft: &publishingv1.PostDraft{SourceMarkdown: testSource("新稿", "测试", "已替换附件")},
	}, origin, token))
	requireOK(t, err)
	remove := &mediav1.DeleteAssetRequest{Id: ready.Id, Mutation: mutation(ready.Etag)}
	_, err = admin.DeleteAsset(ctx, writeRequest(remove, origin, token))
	requireCode(t, err, connect.CodeFailedPrecondition)
	assertMediaStatus(t, anonymous, public, nil, http.StatusOK)
	_, err = editor.UnpublishPost(ctx, writeRequest(&publishingv1.UnpublishPostRequest{
		Id: post.Msg.Post.Summary.Id, Mutation: mutation(unbound.Msg.Post.Summary.Etag),
	}, origin, token))
	requireOK(t, err)
	assertMediaStatus(t, anonymous, public, conditional, http.StatusNotFound)
	assertMediaStatus(t, anonymous, alias, nil, http.StatusNotFound)

	a, err := assets.Get(ctx, ready.Id)
	requireOK(t, err)
	// 抢在删除前建立的绑定必须受保护。删除先完成时则不能再绑定该资产。
	draft.Slug, draft.Mutation = "concurrent-reference", mutation("")
	start := make(chan struct{})
	created := make(chan *publishingv1.EditorialSummary, 1)
	boundErr := make(chan error, 1)
	deleted := make(chan error, 1)
	go func() {
		<-start
		res, err := editor.CreatePost(ctx, writeRequest(draft, origin, token))
		if err == nil {
			created <- res.Msg.Post.Summary
		}
		boundErr <- err
	}()
	go func() {
		<-start
		_, err := admin.DeleteAsset(ctx, writeRequest(remove, origin, token))
		deleted <- err
	}()
	close(start)
	bindErr, deleteErr := <-boundErr, <-deleted
	if bindErr == nil {
		requireCode(t, deleteErr, connect.CodeFailedPrecondition)
		summary := <-created
		_, err := editor.DeletePost(ctx, writeRequest(&publishingv1.DeletePostRequest{
			Id: summary.Id, Mutation: mutation(summary.Etag),
		}, origin, token))
		requireOK(t, err)
	} else {
		requireOK(t, deleteErr)
		requireCode(t, bindErr, connect.CodeFailedPrecondition)
	}
	for range 2 {
		_, err := admin.DeleteAsset(ctx, writeRequest(remove, origin, token))
		requireOK(t, err)
	}

	expiring, err := admin.BeginUpload(ctx, writeRequest(uploadRequest("expires.svg", "image/svg+xml", svg), origin, token))
	requireOK(t, err)
	putStaged(t, expiring.Msg.Target, svg)
	old, err := assets.Get(ctx, expiring.Msg.Asset.Id)
	requireOK(t, err)
	_, err = pool.Exec(ctx, `update media_assets set expires_at=now()-interval '2 minutes' where id=$1`, old.ID)
	requireOK(t, err)

	requireOK(t, assets.CleanupBatch(ctx))
	object, err := objects.Get(ctx, a.ObjectKey, "")
	if !errors.Is(err, media.ErrNoObject) {
		if object.Body != nil {
			object.Body.Close()
		}
		t.Fatalf("删除未回收私有对象：%v", err)
	}

	expired, err := assets.Get(ctx, old.ID)
	requireOK(t, err)
	if expired.State != media.Expired || expired.Version != old.Version+1 {
		t.Fatalf("到期上传未正确过期：%+v", expired)
	}
	temp, err := objects.Get(ctx, old.StagingKey, "")
	if !errors.Is(err, media.ErrNoObject) {
		if temp.Body != nil {
			temp.Body.Close()
		}
		t.Fatalf("过期暂存对象未回收：%v", err)
	}

	list, err := admin.ListAssets(ctx, connect.NewRequest(&mediav1.ListAssetsRequest{
		State: mediav1.AssetState_ASSET_STATE_REJECTED, Page: &commonv1.PageRequest{PageSize: 1},
	}))
	requireOK(t, err)
	if len(list.Msg.Assets) != 1 || list.Msg.Assets[0].Id != rejected.Msg.Asset.Id {
		t.Fatalf("媒体库状态筛选错误：%+v", list.Msg)
	}
}

// uploadRequest 为测试文件构建由原始字节计算得到的上传声明。
func uploadRequest(filename, contentType string, raw []byte) *mediav1.BeginUploadRequest {
	sum := sha256.Sum256(raw)
	return &mediav1.BeginUploadRequest{
		Mutation: mutation(""), Filename: filename, ContentType: contentType,
		SizeBytes: uint64(len(raw)), Sha256Hex: hex.EncodeToString(sum[:]),
	}
}

// putStaged 使用接口返回的签名地址和请求头真实上传暂存文件。
func putStaged(t *testing.T, target *mediav1.UploadTarget, body []byte) {
	t.Helper()
	req, err := http.NewRequestWithContext(t.Context(), http.MethodPut, target.Url, bytes.NewReader(body))
	requireOK(t, err)
	if !strings.Contains(req.URL.Query().Get("X-Amz-SignedHeaders"), "content-type") {
		t.Fatal("预签名请求缺少 Content-Type")
	}
	for name, value := range target.Headers {
		req.Header.Set(name, value)
	}
	resp, err := http.DefaultClient.Do(req)
	requireOK(t, err)
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		data, _ := io.ReadAll(resp.Body)
		t.Fatalf("PUT 失败：%d %s", resp.StatusCode, data)
	}
}

// assertMediaStatus 核对 HTTP 入口状态并返回对应的头和内容。
func assertMediaStatus(t *testing.T, client *http.Client, address string, headers http.Header, expected int) (http.Header, string) {
	t.Helper()
	status, responseHeaders, body := testRequest(t, client, "GET", address, headers)
	if status != expected {
		t.Fatalf("%s 返回 %d，期望 %d：%s", address, status, expected, body)
	}
	return responseHeaders, body
}
