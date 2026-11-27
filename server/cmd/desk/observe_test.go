package main

import (
	"bytes"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"connectrpc.com/connect"
	postpb "github.com/frozenf1sh/closure-desk/server/gen/closuredesk/publishing/v1"
	"github.com/frozenf1sh/closure-desk/server/gen/closuredesk/publishing/v1/publishingv1connect"
	"github.com/frozenf1sh/closure-desk/server/internal/activity"
	activitypg "github.com/frozenf1sh/closure-desk/server/internal/activity/postgres"
	"github.com/frozenf1sh/closure-desk/server/internal/auth"
	"github.com/frozenf1sh/closure-desk/server/internal/observe"
	"github.com/frozenf1sh/closure-desk/server/internal/publishing"
	"github.com/frozenf1sh/closure-desk/server/internal/publishing/markdown"
	"github.com/frozenf1sh/closure-desk/server/internal/publishing/postgres"
	"github.com/frozenf1sh/closure-desk/server/internal/receipts"
	"github.com/frozenf1sh/closure-desk/server/migrations"
)

// TestObservabilityAndMaintenance 验证全链路 request_id、指标导出（含 PG 池/待确认上传/快照年龄）及回执与会话清理。
func TestObservabilityAndMaintenance(t *testing.T) {
	ctx := t.Context()
	pool := testDatabase(t)
	requireOK(t, migrations.Apply(ctx, pool))

	var logBuf bytes.Buffer
	logger := slog.New(observe.NewLogHandler(slog.NewTextHandler(&logBuf, nil)))
	metrics := observe.NewMetrics()

	app := httptest.NewUnstartedServer(nil)
	siteURL, origin := oauthSite(t, app)
	provider, pending := oidcProvider(t)
	key := make([]byte, 32)
	sessions, err := auth.New(ctx, auth.Config{
		Issuer: provider.URL, Subject: "owner", ClientID: "closure-desk", SiteURL: siteURL, Key: key,
	}, pool, logger, provider.Client())
	requireOK(t, err)
	posts := publishing.NewService(postgres.NewStore(pool), markdown.New(), key, nil)
	app.Config.Handler = newHandler(pool, posts, nil, sessions, siteURL, key, nil, metrics, logger)
	app.StartTLS()
	t.Cleanup(app.Close)

	anonymous, browser := testClient(t, app), testClient(t, app)
	rpcBase := siteURL.String() + "rpc"
	anonAdmin := publishingv1connect.NewEditorialAdminServiceClient(anonymous, rpcBase)

	// 匿名调用管理接口应记录权限失败日志（携带 request_id）并累加指标。
	req := connect.NewRequest(&postpb.ListEditorialPostsRequest{})
	req.Header().Set("X-Request-Id", "trace-auth-deny-1")
	_, err = anonAdmin.ListEditorialPosts(ctx, req)
	requireCode(t, err, connect.CodeUnauthenticated)
	if !strings.Contains(logBuf.String(), "request_id=trace-auth-deny-1") {
		t.Fatalf("鉴权失败日志缺少 request_id：%s", logBuf.String())
	}

	// 登录后创建并发布一篇文章，触发 publish 耗时指标与回执写入。
	loginAs(t, browser, siteURL.String(), pending, "owner", http.StatusSeeOther)
	csrf := csrfToken(t, browser, siteURL.String())
	admin := publishingv1connect.NewEditorialAdminServiceClient(browser, rpcBase)
	created, err := admin.CreatePost(ctx, writeRequest(&postpb.CreatePostRequest{
		Mutation: mutation(""), Slug: "obs-post", Draft: &postpb.PostDraft{SourceMarkdown: testSource("观测文章", "测试", "内容")},
	}, origin, csrf))
	requireOK(t, err)
	_, err = admin.PublishPost(ctx, writeRequest(&postpb.PublishPostRequest{
		Id: created.Msg.Post.Summary.Id, Mutation: mutation(created.Msg.Post.Summary.Etag),
	}, origin, csrf))
	requireOK(t, err)

	// 插入一条待确认上传记录与一份当前账号的 GitHub 快照，验证实时 gauge 采集。
	_, err = pool.Exec(ctx, `insert into media_assets(id,filename,content_type,source_size,source_sha256,
		staging_key,expires_at,state,created_at) values(gen_random_uuid(),'pending.png','image/png',10,repeat('a',64),
		'staging/pending',now()+interval '10 minutes',1,now())`)
	requireOK(t, err)
	_, err = pool.Exec(ctx, `update desk_settings set value='{"github_login":"frozenf1sh"}' where name='profile'`)
	requireOK(t, err)
	actStore := activitypg.New(pool)
	days := make([]activity.Day, activity.Window)
	now := time.Now().UTC()
	for i := range days {
		days[i].Date = activity.StartDate(now).AddDate(0, 0, i).Format(time.DateOnly)
	}
	requireOK(t, activity.SyncOneObserved(ctx, actStore, contributionSource(func(time.Time) ([]activity.Day, error) {
		return days, nil
	}), now, metrics.RecordGithubSync))

	// 通过 metrics.Handler 验证完整 Prometheus 导出内容。
	rec := httptest.NewRecorder()
	metrics.Handler(pool).ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/metrics", nil))
	if rec.Code != http.StatusOK || rec.Header().Get("Cache-Control") != "no-store" {
		t.Fatalf("/metrics 状态或缓存头异常：%d %v", rec.Code, rec.Header())
	}
	body := rec.Body.String()
	for _, want := range []string{
		`desk_auth_failures_total{reason="unauthenticated"} 1`,
		`desk_publish_duration_seconds_count 1`,
		`desk_github_sync_total{result="ok"} 1`,
		`desk_db_pool_acquire_count `,
		`desk_db_pool_acquire_duration_seconds `,
		`desk_media_pending_uploads 1`,
		`desk_github_snapshot_age_seconds `,
	} {
		if !strings.Contains(body, want) {
			t.Errorf("/metrics 缺少指标 %q\n实际输出：\n%s", want, body)
		}
	}

	// 验证超过 24 小时的回执和已过期会话会被维护任务安全清理，未过期的保留。
	_, err = pool.Exec(ctx, `update mutation_receipts set created_at = now() - interval '25 hours' where procedure = 'create'`)
	requireOK(t, err)
	_, err = pool.Exec(ctx, `insert into admin_sessions(token_sha256,actor_id,display_name,csrf_token,expires_at)
		values(decode(repeat('01',32),'hex'),'expired-actor','expired','csrf',now()-interval '1 minute')`)
	requireOK(t, err)

	prunedReceipts, err := receipts.Prune(ctx, pool, 24*time.Hour)
	requireOK(t, err)
	if prunedReceipts != 1 {
		t.Fatalf("应清理 1 条超时回执，实际清理 %d", prunedReceipts)
	}
	var remainingReceipts int
	requireOK(t, pool.QueryRow(ctx, `select count(*) from mutation_receipts`).Scan(&remainingReceipts))
	if remainingReceipts != 1 {
		t.Fatalf("应保留 1 条 24 小时内的回执，实际剩余 %d", remainingReceipts)
	}

	prunedSessions, err := auth.PruneExpiredSessions(ctx, pool)
	requireOK(t, err)
	if prunedSessions != 1 {
		t.Fatalf("应清理 1 条过期会话，实际清理 %d", prunedSessions)
	}
}
