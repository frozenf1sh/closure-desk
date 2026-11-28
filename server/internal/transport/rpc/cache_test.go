package rpc

import (
	"net/http"
	"net/http/httptest"
	"testing"
)

func TestPublicCacheETagAnd304(t *testing.T) {
	body := `{"ok":true}`
	status := http.StatusOK

	handler := publicCache(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		w.Header().Set("Vary", "Accept-Encoding")
		w.WriteHeader(status)
		_, _ = w.Write([]byte(body))
	}))

	// 1. 首次 GET 返回 200 + 短期公开缓存/SWR + ETag。
	rec := httptest.NewRecorder()
	handler.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/rpc/test", nil))
	if rec.Code != http.StatusOK {
		t.Fatalf("首次状态码 = %d，期望 200", rec.Code)
	}
	if rec.Header().Get("Cache-Control") != publicReadCacheControl {
		t.Fatalf("Cache-Control = %q，期望 %q", rec.Header().Get("Cache-Control"), publicReadCacheControl)
	}
	etag := rec.Header().Get("ETag")
	if etag == "" || rec.Body.String() != body {
		t.Fatalf("缺少 ETag 或正文异常：etag=%q body=%q", etag, rec.Body.String())
	}

	// 2. 携带匹配 If-None-Match 返回 304 且响应体为空。
	req304 := httptest.NewRequest(http.MethodGet, "/rpc/test", nil)
	req304.Header.Set("If-None-Match", etag)
	rec304 := httptest.NewRecorder()
	handler.ServeHTTP(rec304, req304)
	if rec304.Code != http.StatusNotModified || rec304.Body.Len() != 0 {
		t.Fatalf("条件请求 = %d / %q，期望 304 空体", rec304.Code, rec304.Body.String())
	}
	if rec304.Header().Get("ETag") != etag || rec304.Header().Get("Cache-Control") != publicReadCacheControl {
		t.Fatalf("304 缺少 ETag 或 Cache-Control：%v", rec304.Header())
	}

	// 3. 内容变更后，旧 ETag 必须返回 200 和新 ETag。
	body = `{"ok":false}`
	reqChanged := httptest.NewRequest(http.MethodGet, "/rpc/test", nil)
	reqChanged.Header.Set("If-None-Match", etag)
	recChanged := httptest.NewRecorder()
	handler.ServeHTTP(recChanged, reqChanged)
	if recChanged.Code != http.StatusOK || recChanged.Header().Get("ETag") == etag || recChanged.Body.String() != body {
		t.Fatalf("内容更新未失效旧 ETag：code=%d etag=%q", recChanged.Code, recChanged.Header().Get("ETag"))
	}

	// 4. 撤回 / 404 时携带旧 ETag 绝不返回 304，且不发 ETag。
	status = http.StatusNotFound
	req404 := httptest.NewRequest(http.MethodGet, "/rpc/test", nil)
	req404.Header.Set("If-None-Match", etag)
	rec404 := httptest.NewRecorder()
	handler.ServeHTTP(rec404, req404)
	if rec404.Code != http.StatusNotFound || rec404.Header().Get("ETag") != "" {
		t.Fatalf("404 响应异常：code=%d etag=%q", rec404.Code, rec404.Header().Get("ETag"))
	}

	// 5. POST 请求透传，保留 no-cache 且不触发 304。
	status = http.StatusOK
	reqPost := httptest.NewRequest(http.MethodPost, "/rpc/test", nil)
	reqPost.Header.Set("If-None-Match", etag)
	recPost := httptest.NewRecorder()
	handler.ServeHTTP(recPost, reqPost)
	if recPost.Code != http.StatusOK || recPost.Body.String() != body || recPost.Header().Get("Cache-Control") != "no-cache" {
		t.Fatalf("POST 透传异常：code=%d cc=%q body=%q", recPost.Code, recPost.Header().Get("Cache-Control"), recPost.Body.String())
	}

	// 6. 下游显式声明 no-store 时覆盖默认缓存策略且不生成 ETag。
	noStoreHandler := publicCache(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		w.Header().Set("Cache-Control", "no-store")
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(body))
	}))
	recNoStore := httptest.NewRecorder()
	noStoreHandler.ServeHTTP(recNoStore, httptest.NewRequest(http.MethodGet, "/rpc/no-store", nil))
	if recNoStore.Code != http.StatusOK || recNoStore.Header().Get("Cache-Control") != "no-store" || recNoStore.Header().Get("ETag") != "" {
		t.Fatalf("no-store 覆盖异常：code=%d cc=%q etag=%q", recNoStore.Code, recNoStore.Header().Get("Cache-Control"), recNoStore.Header().Get("ETag"))
	}
}
