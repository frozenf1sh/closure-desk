// Package observe 提供请求 ID 透传、结构化日志上下文与 Prometheus 文本指标。
package observe

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
	"net/http"
	"slices"
	"strings"
	"sync"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
)

type requestIDKey struct{}

// RequestID 返回当前请求上下文中的 request_id，未绑定时返回空串。
func RequestID(ctx context.Context) string {
	id, _ := ctx.Value(requestIDKey{}).(string)
	return id
}

// WithRequestID 读取并校验客户端传入的 X-Request-Id，缺省或非法时签发新的 UUID，
// 并同时写入上下文与响应头，确保全链路日志可按单次请求串联。
func WithRequestID(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		id := sanitizeRequestID(r.Header.Get("X-Request-Id"))
		if id == "" {
			id = uuid.NewString()
		}
		w.Header().Set("X-Request-Id", id)
		ctx := context.WithValue(r.Context(), requestIDKey{}, id)
		next.ServeHTTP(w, r.WithContext(ctx))
	})
}

// sanitizeRequestID 仅接受不超过 64 字节的安全 ASCII 字符，避免日志注入。
func sanitizeRequestID(value string) string {
	value = strings.TrimSpace(value)
	if len(value) == 0 || len(value) > 64 {
		return ""
	}
	for i := range len(value) {
		c := value[i]
		ok := (c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z') ||
			(c >= '0' && c <= '9') || c == '-' || c == '_' || c == '.' || c == ':'
		if !ok {
			return ""
		}
	}
	return value
}

// LogHandler 包装标准 slog.Handler，自动将上下文中的 request_id 附加到结构化日志中。
type LogHandler struct {
	base slog.Handler
}

// NewLogHandler 返回带 request_id 自动注入能力的 slog.Handler。
func NewLogHandler(base slog.Handler) slog.Handler {
	return &LogHandler{base: base}
}

func (h *LogHandler) Enabled(ctx context.Context, level slog.Level) bool {
	return h.base.Enabled(ctx, level)
}

func (h *LogHandler) Handle(ctx context.Context, r slog.Record) error {
	if id := RequestID(ctx); id != "" {
		r = r.Clone()
		r.AddAttrs(slog.String("request_id", id))
	}
	return h.base.Handle(ctx, r)
}

func (h *LogHandler) WithAttrs(attrs []slog.Attr) slog.Handler {
	return &LogHandler{base: h.base.WithAttrs(attrs)}
}

func (h *LogHandler) WithGroup(name string) slog.Handler {
	return &LogHandler{base: h.base.WithGroup(name)}
}

type rpcKey struct {
	procedure string
	code      string
}

type durationStats struct {
	count uint64
	sum   float64
}

// Metrics 汇聚 RPC 耗时与状态码、权限失败、发布耗时以及外部依赖状态指标。
type Metrics struct {
	mu           sync.Mutex
	rpc          map[rpcKey]durationStats
	authFailures map[string]uint64
	publish      durationStats
	siren        map[string]uint64
	githubSync   map[string]uint64
}

// NewMetrics 初始化服务运行期指标注册表。
func NewMetrics() *Metrics {
	return &Metrics{
		rpc:          map[rpcKey]durationStats{},
		authFailures: map[string]uint64{},
		siren:        map[string]uint64{},
		githubSync:   map[string]uint64{},
	}
}

// RecordRPC 按方法名与 Connect 结果分类累加调用次数和总耗时。
func (m *Metrics) RecordRPC(procedure, code string, elapsed time.Duration) {
	if m == nil {
		return
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	k := rpcKey{procedure: procedure, code: code}
	s := m.rpc[k]
	s.count++
	s.sum += elapsed.Seconds()
	m.rpc[k] = s
}

// RecordAuthFailure 按原因分类记录认证或权限校验失败次数。
func (m *Metrics) RecordAuthFailure(reason string) {
	if m == nil {
		return
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	m.authFailures[reason]++
}

// RecordPublish 记录成功文章发布从渲染到提交的总耗时。
func (m *Metrics) RecordPublish(elapsed time.Duration) {
	if m == nil {
		return
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	m.publish.count++
	m.publish.sum += elapsed.Seconds()
}

// RecordSiren 记录塞壬上游解析结果分类（ok / timeout / error）。
func (m *Metrics) RecordSiren(result string) {
	if m == nil {
		return
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	m.siren[result]++
}

// RecordGithubSync 记录 GitHub 同步任务的结果分类（ok 或错误码）。
func (m *Metrics) RecordGithubSync(result string) {
	if m == nil {
		return
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	m.githubSync[result]++
}

// Handler 返回 Prometheus 0.0.4 文本格式的指标导出端点，应在内部监控地址挂载。
func (m *Metrics) Handler(pool *pgxpool.Pool) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "text/plain; version=0.0.4; charset=utf-8")
		w.Header().Set("Cache-Control", "no-store")
		_, _ = w.Write([]byte(m.Render(r.Context(), pool)))
	})
}

// Render 格式化所有内存计数器以及数据库池、待确认上传数和 GitHub 快照年龄等实时状态。
func (m *Metrics) Render(ctx context.Context, pool *pgxpool.Pool) string {
	var out strings.Builder

	m.mu.Lock()
	rpcSnapshot := make(map[rpcKey]durationStats, len(m.rpc))
	for k, v := range m.rpc {
		rpcSnapshot[k] = v
	}
	authSnapshot := make(map[string]uint64, len(m.authFailures))
	for k, v := range m.authFailures {
		authSnapshot[k] = v
	}
	publishSnapshot := m.publish
	sirenSnapshot := make(map[string]uint64, len(m.siren))
	for k, v := range m.siren {
		sirenSnapshot[k] = v
	}
	githubSnapshot := make(map[string]uint64, len(m.githubSync))
	for k, v := range m.githubSync {
		githubSnapshot[k] = v
	}
	m.mu.Unlock()

	out.WriteString("# HELP desk_rpc_requests_total Connect RPC 请求计数（按方法名与结果码分类）\n")
	out.WriteString("# TYPE desk_rpc_requests_total counter\n")
	out.WriteString("# HELP desk_rpc_duration_seconds_sum Connect RPC 累计耗时（秒）\n")
	out.WriteString("# TYPE desk_rpc_duration_seconds_sum counter\n")
	rpcKeys := make([]rpcKey, 0, len(rpcSnapshot))
	for k := range rpcSnapshot {
		rpcKeys = append(rpcKeys, k)
	}
	slices.SortFunc(rpcKeys, func(a, b rpcKey) int {
		if c := strings.Compare(a.procedure, b.procedure); c != 0 {
			return c
		}
		return strings.Compare(a.code, b.code)
	})
	for _, k := range rpcKeys {
		v := rpcSnapshot[k]
		labels := fmt.Sprintf(`procedure="%s",code="%s"`, escapeLabel(k.procedure), escapeLabel(k.code))
		fmt.Fprintf(&out, "desk_rpc_requests_total{%s} %d\n", labels, v.count)
		fmt.Fprintf(&out, "desk_rpc_duration_seconds_sum{%s} %.6f\n", labels, v.sum)
	}

	out.WriteString("# HELP desk_auth_failures_total 管理员鉴权与权限拒绝计数\n")
	out.WriteString("# TYPE desk_auth_failures_total counter\n")
	writeCounterMap(&out, "desk_auth_failures_total", "reason", authSnapshot)

	out.WriteString("# HELP desk_publish_duration_seconds_sum 文章发布累计耗时（秒）\n")
	out.WriteString("# TYPE desk_publish_duration_seconds_sum counter\n")
	fmt.Fprintf(&out, "desk_publish_duration_seconds_sum %.6f\n", publishSnapshot.sum)
	out.WriteString("# HELP desk_publish_duration_seconds_count 文章发布完成次数\n")
	out.WriteString("# TYPE desk_publish_duration_seconds_count counter\n")
	fmt.Fprintf(&out, "desk_publish_duration_seconds_count %d\n", publishSnapshot.count)

	out.WriteString("# HELP desk_siren_requests_total 塞壬上游解析结果计数\n")
	out.WriteString("# TYPE desk_siren_requests_total counter\n")
	writeCounterMap(&out, "desk_siren_requests_total", "result", sirenSnapshot)

	out.WriteString("# HELP desk_github_sync_total GitHub 贡献同步结果计数\n")
	out.WriteString("# TYPE desk_github_sync_total counter\n")
	writeCounterMap(&out, "desk_github_sync_total", "result", githubSnapshot)

	if pool != nil {
		stat := pool.Stat()
		out.WriteString("# HELP desk_db_pool_acquire_count 数据库连接池获取总次数\n")
		out.WriteString("# TYPE desk_db_pool_acquire_count counter\n")
		fmt.Fprintf(&out, "desk_db_pool_acquire_count %d\n", stat.AcquireCount())
		out.WriteString("# HELP desk_db_pool_empty_acquire_count 数据库连接池等待空闲连接的次数\n")
		out.WriteString("# TYPE desk_db_pool_empty_acquire_count counter\n")
		fmt.Fprintf(&out, "desk_db_pool_empty_acquire_count %d\n", stat.EmptyAcquireCount())
		out.WriteString("# HELP desk_db_pool_acquire_duration_seconds 数据库连接池累计等待耗时（秒）\n")
		out.WriteString("# TYPE desk_db_pool_acquire_duration_seconds counter\n")
		fmt.Fprintf(&out, "desk_db_pool_acquire_duration_seconds %.6f\n", stat.AcquireDuration().Seconds())
		out.WriteString("# HELP desk_db_pool_acquired_conns 当前占用中的数据库连接数\n")
		out.WriteString("# TYPE desk_db_pool_acquired_conns gauge\n")
		fmt.Fprintf(&out, "desk_db_pool_acquired_conns %d\n", stat.AcquiredConns())
		out.WriteString("# HELP desk_db_pool_idle_conns 当前空闲数据库连接数\n")
		out.WriteString("# TYPE desk_db_pool_idle_conns gauge\n")
		fmt.Fprintf(&out, "desk_db_pool_idle_conns %d\n", stat.IdleConns())

		queryCtx, cancel := context.WithTimeout(ctx, 2*time.Second)
		defer cancel()

		var pendingUploads int64
		if err := pool.QueryRow(queryCtx, `select count(*) from media_assets where state = 1`).Scan(&pendingUploads); err == nil {
			out.WriteString("# HELP desk_media_pending_uploads 待确认上传的媒体意图数量\n")
			out.WriteString("# TYPE desk_media_pending_uploads gauge\n")
			fmt.Fprintf(&out, "desk_media_pending_uploads %d\n", pendingUploads)
		}

		var snapshotAge float64
		err := pool.QueryRow(queryCtx, `
			select greatest(0, extract(epoch from now() - x.fetched_at))
			from github_snapshots x
			where x.login = (select lower(coalesce(value->>'github_login','')) from desk_settings where name='profile')
		`).Scan(&snapshotAge)
		if err == nil {
			out.WriteString("# HELP desk_github_snapshot_age_seconds 当前账号最近一次成功 GitHub 快照的年龄（秒）\n")
			out.WriteString("# TYPE desk_github_snapshot_age_seconds gauge\n")
			fmt.Fprintf(&out, "desk_github_snapshot_age_seconds %.3f\n", snapshotAge)
		} else if !errors.Is(err, pgx.ErrNoRows) {
			// 查询异常时忽略该 gauge，不影响其他指标抓取。
		}
	}

	return out.String()
}

// writeCounterMap 按标签值字典序稳定写出单标签计数器。
func writeCounterMap(out *strings.Builder, name, label string, values map[string]uint64) {
	keys := make([]string, 0, len(values))
	for k := range values {
		keys = append(keys, k)
	}
	slices.Sort(keys)
	for _, k := range keys {
		fmt.Fprintf(out, "%s{%s=\"%s\"} %d\n", name, label, escapeLabel(k), values[k])
	}
}

// escapeLabel 转义 Prometheus 标签值中的特殊字符。
func escapeLabel(s string) string {
	r := strings.NewReplacer(`\`, `\\`, `"`, `\"`, "\n", `\n`)
	return r.Replace(s)
}
