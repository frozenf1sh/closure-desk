package observe

import (
	"bytes"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"
)

// TestRequestIDAndLogPropagation 验证请求 ID 的校验透传、自动签发以及自动写入 slog 日志。
func TestRequestIDAndLogPropagation(t *testing.T) {
	var logs bytes.Buffer
	logger := slog.New(NewLogHandler(slog.NewTextHandler(&logs, nil)))

	handler := WithRequestID(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		logger.InfoContext(r.Context(), "测试请求日志")
		w.WriteHeader(http.StatusNoContent)
	}))

	// 合法客户端请求 ID 应原样透传。
	req := httptest.NewRequest(http.MethodGet, "/", nil)
	req.Header.Set("X-Request-Id", "req-abc:123")
	rec := httptest.NewRecorder()
	handler.ServeHTTP(rec, req)
	if got := rec.Header().Get("X-Request-Id"); got != "req-abc:123" {
		t.Fatalf("透传 X-Request-Id = %q", got)
	}
	if !strings.Contains(logs.String(), "request_id=req-abc:123") {
		t.Fatalf("日志未附带 request_id：%s", logs.String())
	}

	// 含换行或非法字符的请求 ID 必须丢弃并重新生成 UUID。
	logs.Reset()
	bad := httptest.NewRequest(http.MethodGet, "/", nil)
	bad.Header.Set("X-Request-Id", "evil\ninjected=1")
	rec = httptest.NewRecorder()
	handler.ServeHTTP(rec, bad)
	generated := rec.Header().Get("X-Request-Id")
	if len(generated) != 36 || strings.Contains(generated, "evil") {
		t.Fatalf("非法请求 ID 未被替换：%q", generated)
	}
	if !strings.Contains(logs.String(), "request_id="+generated) {
		t.Fatalf("日志未附带新签发的 request_id：%s", logs.String())
	}
}

// TestMetricsRenderPrometheusFormat 验证各类计数器和耗时指标按 Prometheus 文本格式稳定导出。
func TestMetricsRenderPrometheusFormat(t *testing.T) {
	m := NewMetrics()
	m.RecordRPC("/closuredesk.publishing.v1.PublishingService/ListPosts", "ok", 15*time.Millisecond)
	m.RecordRPC("/closuredesk.publishing.v1.EditorialAdminService/PublishPost", "unauthenticated", 2*time.Millisecond)
	m.RecordAuthFailure("unauthenticated")
	m.RecordPublish(42 * time.Millisecond)
	m.RecordSiren("timeout")
	m.RecordGithubSync("rate_limited")

	body := m.Render(t.Context(), nil)
	for _, want := range []string{
		`desk_rpc_requests_total{procedure="/closuredesk.publishing.v1.PublishingService/ListPosts",code="ok"} 1`,
		`desk_rpc_requests_total{procedure="/closuredesk.publishing.v1.EditorialAdminService/PublishPost",code="unauthenticated"} 1`,
		`desk_auth_failures_total{reason="unauthenticated"} 1`,
		`desk_publish_duration_seconds_count 1`,
		`desk_siren_requests_total{result="timeout"} 1`,
		`desk_github_sync_total{result="rate_limited"} 1`,
	} {
		if !strings.Contains(body, want) {
			t.Errorf("Prometheus 指标输出缺少 %q\n实际输出：\n%s", want, body)
		}
	}
}
