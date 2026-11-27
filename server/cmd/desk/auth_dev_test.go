package main

import (
	"encoding/json"
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"net/url"
	"testing"

	"github.com/frozenf1sh/closure-desk/server/internal/auth"
	"github.com/frozenf1sh/closure-desk/server/internal/observe"
	"github.com/frozenf1sh/closure-desk/server/internal/publishing"
	"github.com/frozenf1sh/closure-desk/server/internal/publishing/markdown"
	"github.com/frozenf1sh/closure-desk/server/internal/publishing/postgres"
	"github.com/frozenf1sh/closure-desk/server/migrations"
)

// TestDevAuthSessionLifecycle 验证仅限回环的开发鉴权严格复用数据库会话、Origin 与 CSRF 校验链路。
func TestDevAuthSessionLifecycle(t *testing.T) {
	ctx := t.Context()
	pool := testDatabase(t)
	requireOK(t, migrations.Apply(ctx, pool))

	app := httptest.NewUnstartedServer(nil)
	app.Start()
	t.Cleanup(app.Close)

	site, err := url.Parse(app.URL + "/")
	requireOK(t, err)
	origin := site.Scheme + "://" + site.Host
	logger := slog.New(slog.NewTextHandler(io.Discard, nil))
	sessions, err := auth.NewDev(auth.Config{SiteURL: site}, pool, logger)
	requireOK(t, err)

	key := make([]byte, 32)
	service := publishing.NewService(postgres.NewStore(pool), markdown.New(), key, nil)
	app.Config.Handler = newHandler(pool, service, nil, sessions, site, key, nil, observe.NewMetrics(), logger)

	client := testClient(t, app)

	// 1. 未登录时 /auth/session 返回 401 且通过响应头告知前端当前为 dev 认证模式，无需额外探测请求。
	status, headers, _ := testRequest(t, client, "GET", site.String()+"auth/session", nil)
	if status != http.StatusUnauthorized || headers.Get("X-Desk-Auth-Mode") != "dev" {
		t.Fatalf("未登录会话状态或认证模式头错误：%d %v", status, headers)
	}

	// 2. 跨源调用 /auth/dev-login 必须被拒绝。
	status, _, _ = testRequest(t, client, "POST", site.String()+"auth/dev-login", http.Header{"Origin": {"https://evil.example"}})
	if status != http.StatusForbidden {
		t.Fatalf("跨源开发登录应返回 403，实际 %d", status)
	}

	// 3. 同源开发登录直接下发会话 Cookie 与 CSRF token。
	status, headers, body := testRequest(t, client, "POST", site.String()+"auth/dev-login", http.Header{"Origin": {origin}})
	if status != http.StatusOK || headers.Get("Cache-Control") != "no-store" {
		t.Fatalf("开发登录失败：%d %s", status, body)
	}
	var principal auth.Principal
	requireOK(t, json.Unmarshal([]byte(body), &principal))
	if principal.CSRF == "" || principal.AuthMode != "dev" || principal.DisplayName == "" {
		t.Fatalf("开发登录返回会话信息不完整：%+v", principal)
	}

	// 4. 随后 /auth/session 携带 Cookie 返回 200，登出缺少 CSRF 被拒，带正确 CSRF 撤销成功。
	status, _, body = testRequest(t, client, "GET", site.String()+"auth/session", nil)
	if status != http.StatusOK {
		t.Fatalf("已登录查询会话应返回 200，实际 %d %s", status, body)
	}
	status, _, _ = testRequest(t, client, "POST", site.String()+"auth/logout", http.Header{"Origin": {origin}, "X-Csrf-Token": {"wrong"}})
	if status != http.StatusForbidden {
		t.Fatalf("错误 CSRF 登出应返回 403，实际 %d", status)
	}
	logoutTest(t, client, origin, site.String(), principal.CSRF)
}
