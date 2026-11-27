package rpc

import (
	"bytes"
	"crypto/sha256"
	"fmt"
	"net/http"
	"strings"
)

const maxETagBodyBytes = 4 << 20

// publicCache 为公开只读 RPC 注入 no-cache，并对 GET/HEAD 200 响应生成内容 ETag 与条件 304，
// 既保证撤稿/编辑后立即生效，又让浏览器 HTTP 缓存避免重复传输未变更的响应体。
func publicCache(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Cache-Control", "no-cache")
		if r.Method != http.MethodGet && r.Method != http.MethodHead {
			next.ServeHTTP(w, r)
			return
		}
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
