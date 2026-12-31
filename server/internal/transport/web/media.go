package web

import (
	"context"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"net/http"
	"strconv"
	"strings"
	"time"

	"github.com/frozenf1sh/closure-desk/server/internal/auth"
	"github.com/frozenf1sh/closure-desk/server/internal/media"
	"github.com/frozenf1sh/closure-desk/server/internal/publishing"
)

type mediaPages struct {
	service  *media.Service
	sessions *auth.Service
	logger   *slog.Logger
}

// MountMedia 注册公开交付、管理员私有预览和旧文章附件入口。
func MountMedia(mux *http.ServeMux, service *media.Service, sessions *auth.Service, logger *slog.Logger) {
	h := &mediaPages{service, sessions, logger}
	mux.HandleFunc("GET /media/{id}", h.public)
	mux.HandleFunc("GET /auth/media/{id}", h.private)
	mux.HandleFunc("GET /post-assets/{slug}/{path...}", h.alias)
}

// public 每次读取都重新检查当前公开快照的媒体引用。
func (h *mediaPages) public(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-cache")
	h.serve(w, r, false)
}

// private 在管理员会话或带 media:read 权限的令牌范围内读取草稿图片。
func (h *mediaPages) private(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	if _, err := h.sessions.AuthorizeScope(r.Context(), r.Header, false, auth.ScopeMediaRead); err != nil {
		if errors.Is(err, auth.ErrUnauthenticated) || errors.Is(err, auth.ErrPermission) {
			http.NotFound(w, r)
		} else {
			h.fail(w, r, err)
		}
		return
	}
	h.serve(w, r, true)
}

// alias 按当前公开快照将原附件路径转到媒体入口。
func (h *mediaPages) alias(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-cache")
	path := r.PathValue("path")
	if !publishing.ValidAttachmentPath(path) {
		http.NotFound(w, r)
		return
	}
	id, err := h.service.ResolveAlias(r.Context(), r.PathValue("slug"), path)
	if err != nil {
		h.fail(w, r, err)
		return
	}
	http.Redirect(w, r, h.service.AssetURL(id, false), http.StatusTemporaryRedirect)
}

// serve 确认可见后处理条件请求和单个字节范围，再从私有对象流式传输。
func (h *mediaPages) serve(w http.ResponseWriter, r *http.Request, private bool) {
	asset, err := h.service.Read(r.Context(), r.PathValue("id"), private)
	if err != nil {
		h.fail(w, r, err)
		return
	}
	size := asset.DeliveredSize
	etag := `"` + asset.DeliveredSHA + `"`
	w.Header().Set("ETag", etag)
	if tagMatches(r.Header.Get("If-None-Match"), etag) {
		w.WriteHeader(http.StatusNotModified)
		return
	}
	status := http.StatusOK
	var byteRange, contentRange string
	length := size
	if requestRange := r.Header.Get("Range"); requestRange != "" &&
		(r.Header.Get("If-Range") == "" || r.Header.Get("If-Range") == etag) {
		start, end, ok := parseRange(requestRange, size)
		if !ok {
			w.Header().Set("Content-Range", fmt.Sprintf("bytes */%d", size))
			w.WriteHeader(http.StatusRequestedRangeNotSatisfiable)
			return
		}
		byteRange = fmt.Sprintf("bytes=%d-%d", start, end)
		contentRange = fmt.Sprintf("bytes %d-%d/%d", start, end, size)
		length, status = end-start+1, http.StatusPartialContent
	}

	var body io.ReadCloser
	if r.Method == http.MethodGet {
		ctx, cancel := context.WithTimeout(r.Context(), 2*time.Minute)
		defer cancel()
		_ = http.NewResponseController(w).SetWriteDeadline(time.Now().Add(2 * time.Minute))
		object, err := h.service.Open(ctx, asset, byteRange)
		if err != nil {
			h.fail(w, r, err)
			return
		}
		body = object.Body
		defer body.Close()
		if object.ContentRange != contentRange || (object.Size >= 0 && object.Size != length) {
			h.fail(w, r, fmt.Errorf("%w：对象存储响应长度或范围不匹配", media.ErrUnavailable))
			return
		}
	}
	w.Header().Set("Content-Type", asset.ContentType)
	w.Header().Set("Content-Length", strconv.FormatInt(length, 10))
	w.Header().Set("Accept-Ranges", "bytes")
	w.Header().Set("X-Content-Type-Options", "nosniff")
	w.Header().Set("Content-Security-Policy", "sandbox; default-src 'none'")
	if contentRange != "" {
		w.Header().Set("Content-Range", contentRange)
	}
	w.WriteHeader(status)
	if body != nil {
		if _, err := io.CopyN(w, body, length); err != nil {
			h.logger.WarnContext(r.Context(), "媒体传输提前结束", "id", asset.ID, "error", err)
		}
	}
}

// tagMatches 使用弱比较处理 GET 和 HEAD 的 If-None-Match。
func tagMatches(header, etag string) bool {
	for _, value := range strings.Split(header, ",") {
		value = strings.TrimSpace(value)
		if value == "*" || strings.TrimPrefix(value, "W/") == etag {
			return true
		}
	}
	return false
}

// parseRange 将标准闭区间、开放末尾或后缀长度转换成实际字节范围。
func parseRange(header string, size int64) (int64, int64, bool) {
	unit, value, ok := strings.Cut(header, "=")
	a, b, dash := strings.Cut(value, "-")
	if !ok || !dash || !strings.EqualFold(unit, "bytes") {
		return 0, 0, false
	}
	if a == "" {
		n, err := strconv.ParseUint(b, 10, 63)
		if err != nil || n == 0 {
			return 0, 0, false
		}
		return max(0, size-int64(n)), size - 1, true
	}
	start, err := strconv.ParseUint(a, 10, 63)
	if err != nil || int64(start) >= size {
		return 0, 0, false
	}
	if b == "" {
		return int64(start), size - 1, true
	}
	end, err := strconv.ParseUint(b, 10, 63)
	return int64(start), min(int64(end), size-1), err == nil && end >= start
}

// fail 返回真实的可见性或存储错误，不泄漏私有对象键。
func (h *mediaPages) fail(w http.ResponseWriter, r *http.Request, err error) {
	w.Header().Del("ETag")
	switch {
	case errors.Is(err, media.ErrNotFound):
		http.NotFound(w, r)
	case errors.Is(err, media.ErrUnavailable):
		h.logger.WarnContext(r.Context(), "私有对象读取失败", "path", r.URL.Path, "error", err)
		http.Error(w, "媒体暂时不可用", http.StatusServiceUnavailable)
	default:
		h.logger.ErrorContext(r.Context(), "媒体读取失败", "path", r.URL.Path, "error", err)
		http.Error(w, "媒体暂时不可用", http.StatusInternalServerError)
	}
}
