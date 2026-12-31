package main

import (
	"encoding/json"
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"net/url"
	"testing"
	"time"

	"connectrpc.com/connect"
	commonv1 "github.com/frozenf1sh/closure-desk/server/gen/closuredesk/common/v1"
	publishingv1 "github.com/frozenf1sh/closure-desk/server/gen/closuredesk/publishing/v1"
	"github.com/frozenf1sh/closure-desk/server/gen/closuredesk/publishing/v1/publishingv1connect"
	"github.com/frozenf1sh/closure-desk/server/internal/auth"
	"github.com/frozenf1sh/closure-desk/server/internal/observe"
	"github.com/frozenf1sh/closure-desk/server/internal/publishing"
	"github.com/frozenf1sh/closure-desk/server/internal/publishing/markdown"
	"github.com/frozenf1sh/closure-desk/server/internal/publishing/postgres"
	"github.com/frozenf1sh/closure-desk/server/migrations"
	"github.com/google/uuid"
)

// TestAPITokenAuthAndScopes 验证 Scoped Bearer Token 免 CSRF/Origin、强制 Scope 边界及吊销立即生效。
func TestAPITokenAuthAndScopes(t *testing.T) {
	ctx := t.Context()
	pool := testDatabase(t)
	requireOK(t, migrations.Apply(ctx, pool))

	app := httptest.NewUnstartedServer(nil)
	app.Start()
	t.Cleanup(app.Close)

	site, err := url.Parse(app.URL + "/")
	requireOK(t, err)
	logger := slog.New(slog.NewTextHandler(io.Discard, nil))
	sessions, err := auth.NewDev(auth.Config{SiteURL: site}, pool, logger)
	requireOK(t, err)

	key := make([]byte, 32)
	service := publishing.NewService(postgres.NewStore(pool), markdown.New(), key, nil)
	app.Config.Handler = newHandler(pool, service, nil, sessions, site, key, nil, observe.NewMetrics(), logger)

	plaintext, rec, err := auth.CreateAPIToken(ctx, pool, "fblog-test", auth.DefaultAgentScopes, 24*time.Hour)
	requireOK(t, err)
	if rec.Name != "fblog-test" || len(plaintext) <= len(auth.TokenPrefix) {
		t.Fatalf("生成的令牌记录异常：%+v", rec)
	}

	// 1. /auth/session 可用 Bearer Token 验证身份和 scopes。
	client := app.Client()
	status, _, body := testRequest(t, client, "GET", site.String()+"auth/session", http.Header{
		"Authorization": {"Bearer " + plaintext},
	})
	if status != http.StatusOK {
		t.Fatalf("Bearer Token 查询 /auth/session 应返回 200，实际 %d %s", status, body)
	}
	var principal auth.Principal
	requireOK(t, json.Unmarshal([]byte(body), &principal))
	if principal.AuthMode != "token" || principal.DisplayName != "fblog-test" || len(principal.Scopes) != len(auth.DefaultAgentScopes) {
		t.Fatalf("令牌身份返回不符：%+v", principal)
	}

	// 2. Bearer Token 无需 Cookie / Origin / CSRF 即可创建和发布文章。
	editorial := publishingv1connect.NewEditorialAdminServiceClient(client, site.String()+"rpc")
	createReq := connect.NewRequest(&publishingv1.CreatePostRequest{
		Mutation: &commonv1.Mutation{RequestId: uuid.NewString()},
		Slug:     "token-hello",
		Draft: &publishingv1.PostDraft{
			SourceMarkdown: "---\ntitle: 令牌测试\ndate: 2026-12-31\ndescription: 验证 Bearer Token\ntags: [测试]\n---\n\n正文内容。\n",
		},
	})
	createReq.Header().Set("Authorization", "Bearer "+plaintext)
	created, err := editorial.CreatePost(ctx, createReq)
	requireOK(t, err)
	postID := created.Msg.GetPost().GetSummary().GetId()
	etag := created.Msg.GetPost().GetSummary().GetEtag()

	// 3. DefaultAgentScopes 不含 publishing:delete，调用 DeletePost 必须返回 PermissionDenied。
	delReq := connect.NewRequest(&publishingv1.DeletePostRequest{
		Mutation: &commonv1.Mutation{RequestId: uuid.NewString(), ExpectedEtag: etag},
		Id:       postID,
	})
	delReq.Header().Set("Authorization", "Bearer "+plaintext)
	if _, err := editorial.DeletePost(ctx, delReq); connect.CodeOf(err) != connect.CodePermissionDenied {
		t.Fatalf("无 delete scope 时应返回 PermissionDenied，实际：%v", err)
	}

	// 4. 吊销令牌后，立即可见失效并返回 Unauthenticated。
	affected, err := auth.RevokeAPIToken(ctx, pool, rec.ID)
	requireOK(t, err)
	if affected != 1 {
		t.Fatalf("期望吊销 1 条记录，实际 %d", affected)
	}
	listReq := connect.NewRequest(&publishingv1.ListEditorialPostsRequest{})
	listReq.Header().Set("Authorization", "Bearer "+plaintext)
	if _, err := editorial.ListEditorialPosts(ctx, listReq); connect.CodeOf(err) != connect.CodeUnauthenticated {
		t.Fatalf("吊销后的令牌应返回 Unauthenticated，实际：%v", err)
	}
}
