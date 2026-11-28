package rpc

import (
	"bytes"
	"crypto/sha256"
	"fmt"
	"net/http"
	"strings"
)

const (
	maxETagBodyBytes = 4 << 20
	// 公开只读 GET RPC 允许浏览器短期复用并在后台按 ETag/304 静默校验，避免每次刷新串行等待跨洋往返。
	publicReadCacheControl = "public, max-age=30, stale-while-revalidate=300"
)

// publicCache 为公开只读 GET/HEAD RPC 注入短期可复用 + SWR 缓存策略与内容 ETag/304，
// 既让重复刷新与切页近乎零延迟，又能在后台或硬刷新时按内容摘要增量校验。
func publicCache(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodGet && r.Method != http.MethodHead {
			w.Header().Set("Cache-Control", "no-cache")
			next.ServeHTTP(w, r)
			return
		}
		w.Header().Set("Cache-Control", publicReadCacheControl)
		rec := &etagRecorder{target: w, header: make(http.Header)}
		next.ServeHTTP(rec, r)
		if rec.bypassed {
			return
		}
		status := rec.status
		if status == 0 {
			status = http.StatusOK
		}
		cachePolicy := rec.header.Get("Cache-Control")
		if cachePolicy == "" {
			cachePolicy = w.Header().Get("Cache-Control")
		}
		if status != http.StatusOK || strings.Contains(strings.ToLower(cachePolicy), "no-store") {
			rec.header.Del("ETag")
			copyHeaders(w.Header(), rec.header)
			w.WriteHeader(status)
			if r.Method != http.MethodHead && rec.body.Len() > 0 {
				_, _ = w.Write(rec.body.Bytes())
			}
			return
		}

		etag := computeRPCETag(rec.header.Get("Content-Type"), rec.header.Get("Content-Encoding"), rec.body.Bytes())
		rec.header.Set("ETag", etag)
		if matchesETag(r.Header.Get("If-None-Match"), etag) {
			copy304Headers(w.Header(), rec.header)
			w.WriteHeader(http.StatusNotModified)
			return
		}
		copyHeaders(w.Header(), rec.header)
		w.WriteHeader(status)
		if r.Method != http.MethodHead && rec.body.Len() > 0 {
			_, _ = w.Write(rec.body.Bytes())
		}
	})
}

type etagRecorder struct {
	target   http.ResponseWriter
	header   http.Header
	body     bytes.Buffer
	status   int
	bypassed bool
}

func (r *etagRecorder) Header() http.Header {
	if r.bypassed {
		return r.target.Header()
	}
	return r.header
}

func (r *etagRecorder) WriteHeader(code int) {
	if r.bypassed {
		r.target.WriteHeader(code)
		return
	}
	if r.status == 0 {
		r.status = code
	}
}

func (r *etagRecorder) Write(p []byte) (int, error) {
	if r.bypassed {
		return r.target.Write(p)
	}
	if r.status == 0 {
		r.status = http.StatusOK
	}
	if r.body.Len()+len(p) > maxETagBodyBytes {
		r.bypassed = true
		copyHeaders(r.target.Header(), r.header)
		r.target.WriteHeader(r.status)
		if r.body.Len() > 0 {
			if _, err := r.target.Write(r.body.Bytes()); err != nil {
				return 0, err
			}
			r.body.Reset()
		}
		return r.target.Write(p)
	}
	return r.body.Write(p)
}

func computeRPCETag(contentType, contentEncoding string, body []byte) string {
	h := sha256.New()
	_, _ = h.Write([]byte(contentType))
	_, _ = h.Write([]byte{0})
	_, _ = h.Write([]byte(contentEncoding))
	_, _ = h.Write([]byte{0})
	_, _ = h.Write(body)
	return fmt.Sprintf(`"%x"`, h.Sum(nil))
}

func matchesETag(header, etag string) bool {
	if header == "" || etag == "" {
		return false
	}
	for _, value := range strings.Split(header, ",") {
		value = strings.TrimSpace(value)
		if value == "*" || strings.TrimPrefix(value, "W/") == etag {
			return true
		}
	}
	return false
}

func copyHeaders(dst, src http.Header) {
	for k, vals := range src {
		dst[k] = append([]string(nil), vals...)
	}
}

func copy304Headers(dst, src http.Header) {
	for k, vals := range src {
		switch http.CanonicalHeaderKey(k) {
		case "Content-Length", "Content-Type", "Content-Encoding":
			continue
		default:
			dst[k] = append([]string(nil), vals...)
		}
	}
	// 防止外层已经预写入的残留长度头影响 304 响应。
	delete(dst, "Content-Length")
}
