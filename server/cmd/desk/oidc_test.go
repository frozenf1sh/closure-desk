package main

import (
	"crypto"
	"crypto/rand"
	"crypto/rsa"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"io"
	"net/http"
	"net/http/cookiejar"
	"net/http/httptest"
	"net/url"
	"strings"
	"testing"
	"time"

	"github.com/frozenf1sh/closure-desk/server/internal/auth"
	"github.com/google/uuid"
)

type providerCode struct {
	Nonce, Challenge, Subject string
}

// oidcProvider 创建 HTTPS 测试提供方，通过真实发现、PKCE 换令牌和 JWKS 校验测试登录。
func oidcProvider(t *testing.T) (*httptest.Server, chan<- providerCode) {
	t.Helper()
	private, err := rsa.GenerateKey(rand.Reader, 2048)
	if err != nil {
		t.Fatal(err)
	}
	pending := make(chan providerCode, 1)
	base64url := base64.RawURLEncoding
	mux := http.NewServeMux()
	mux.HandleFunc("/.well-known/openid-configuration", func(w http.ResponseWriter, r *http.Request) {
		issuer := "https://" + r.Host
		writeTestJSON(w, map[string]any{
			"issuer": issuer, "authorization_endpoint": issuer + "/authorize",
			"token_endpoint": issuer + "/token", "jwks_uri": issuer + "/jwks",
			"id_token_signing_alg_values_supported": []string{"RS256"},
		})
	})
	mux.HandleFunc("/jwks", func(w http.ResponseWriter, _ *http.Request) {
		writeTestJSON(w, map[string]any{"keys": []any{map[string]string{
			"kty": "RSA", "use": "sig", "kid": "test", "alg": "RS256",
			"n": base64url.EncodeToString(private.N.Bytes()), "e": "AQAB",
		}}})
	})
	mux.HandleFunc("POST /token", func(w http.ResponseWriter, r *http.Request) {
		if err := r.ParseForm(); err != nil || r.Form.Get("grant_type") != "authorization_code" ||
			r.Form.Get("code") == "" {
			http.Error(w, "授权码无效", http.StatusBadRequest)
			return
		}
		select {
		case attempt := <-pending:
			challenge := sha256.Sum256([]byte(r.Form.Get("code_verifier")))
			if base64url.EncodeToString(challenge[:]) != attempt.Challenge {
				http.Error(w, "PKCE 校验失败", http.StatusBadRequest)
				return
			}
			claims, err := json.Marshal(map[string]any{
				"iss": "https://" + r.Host, "aud": "closure-desk", "sub": attempt.Subject,
				"nonce": attempt.Nonce, "iat": time.Now().Unix(), "exp": time.Now().Add(time.Minute).Unix(),
				"preferred_username": "测试站主",
			})
			if err != nil {
				http.Error(w, "无法生成 claims", http.StatusInternalServerError)
				return
			}
			header := base64url.EncodeToString([]byte(`{"alg":"RS256","kid":"test"}`))
			unsigned := header + "." + base64url.EncodeToString(claims)
			digest := sha256.Sum256([]byte(unsigned))
			signature, err := rsa.SignPKCS1v15(rand.Reader, private, crypto.SHA256, digest[:])
			if err != nil {
				http.Error(w, "无法签名", http.StatusInternalServerError)
				return
			}
			writeTestJSON(w, map[string]any{
				"id_token":     unsigned + "." + base64url.EncodeToString(signature),
				"access_token": "temporary-test-token", "token_type": "Bearer",
			})
		default:
			http.Error(w, "授权码已使用", http.StatusBadRequest)
		}
	})
	server := httptest.NewTLSServer(mux)
	t.Cleanup(server.Close)
	return server, pending
}

// writeTestJSON 交付测试提供方的 JSON 响应。
func writeTestJSON(w http.ResponseWriter, body any) {
	w.Header().Set("Content-Type", "application/json")
	if err := json.NewEncoder(w).Encode(body); err != nil {
		panic(err)
	}
}

// testClient 准备普通浏览器会话行为，保留跳转以便断言回调。
func testClient(t *testing.T, server *httptest.Server) *http.Client {
	t.Helper()
	jar, err := cookiejar.New(nil)
	if err != nil {
		t.Fatal(err)
	}
	client := *server.Client()
	client.Jar = jar
	client.CheckRedirect = func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }
	return &client
}

// loginAs 通过授权端点和回调模拟浏览器登录指定的 OIDC 主体。
func loginAs(t *testing.T, client *http.Client, site string, pending chan<- providerCode, subject string, expected int) {
	t.Helper()
	status, headers, _ := testRequest(t, client, "GET", site+"auth/login", nil)
	if status != http.StatusFound {
		t.Fatalf("登录状态 = %d", status)
	}
	target, err := url.Parse(headers.Get("Location"))
	if err != nil {
		t.Fatal(err)
	}
	query := target.Query()
	if query.Get("code_challenge_method") != "S256" || query.Get("state") == "" || query.Get("nonce") == "" ||
		query.Get("redirect_uri") != site+"auth/callback" {
		t.Fatal("OIDC 登录未正确设置 PKCE、state、nonce 或回调路径")
	}
	pending <- providerCode{Nonce: query.Get("nonce"), Challenge: query.Get("code_challenge"), Subject: subject}
	callback := url.Values{"state": {query.Get("state")}, "code": {uuid.NewString()}}
	status, _, body := testRequest(t, client, "GET", site+"auth/callback?"+callback.Encode(), nil)
	if status != expected {
		t.Fatalf("回调状态 = %d, 期望 %d，%s", status, expected, body)
	}
}

// csrfToken 验证浏览器收到可用于同源管理写入的会话数据。
func csrfToken(t *testing.T, client *http.Client, site string) string {
	t.Helper()
	status, headers, body := testRequest(t, client, "GET", site+"auth/session", nil)
	if status != http.StatusOK || headers.Get("Cache-Control") != "no-store" {
		t.Fatalf("会话状态或缓存规则错误：%d %v", status, headers)
	}
	var principal auth.Principal
	if err := json.Unmarshal([]byte(body), &principal); err != nil {
		t.Fatal(err)
	}
	if principal.DisplayName != "测试站主" || principal.CSRF == "" {
		t.Fatalf("会话返回不完整：%+v", principal)
	}
	return principal.CSRF
}

// testRequest 执行浏览器无需脚本的页面或认证请求。
func testRequest(t *testing.T, client *http.Client, method, target string, headers http.Header) (int, http.Header, string) {
	t.Helper()
	request, err := http.NewRequestWithContext(t.Context(), method, target, nil)
	if err != nil {
		t.Fatal(err)
	}
	if headers != nil {
		request.Header = headers
	}
	reply, err := client.Do(request)
	if err != nil {
		t.Fatal(err)
	}
	defer reply.Body.Close()
	body, err := io.ReadAll(reply.Body)
	if err != nil {
		t.Fatal(err)
	}
	return reply.StatusCode, reply.Header, string(body)
}

// oauthSite 解析测试服务的真实 HTTPS origin 和子路径。
func oauthSite(t *testing.T, app *httptest.Server) (*url.URL, string) {
	t.Helper()
	origin := "https://" + app.Listener.Addr().String()
	site, err := url.Parse(origin + "/lab/")
	if err != nil {
		t.Fatal(err)
	}
	return site, origin
}

// logoutTest 验证会话能在服务端被撤销。
func logoutTest(t *testing.T, client *http.Client, origin, site, csrf string) {
	t.Helper()
	status, _, body := testRequest(t, client, "POST", site+"auth/logout", http.Header{
		"Origin": {origin}, "X-Csrf-Token": {csrf},
	})
	if status != http.StatusNoContent {
		t.Fatalf("登出失败：%d %s", status, body)
	}
	status, _, body = testRequest(t, client, "GET", site+"auth/session", nil)
	if status != http.StatusUnauthorized || strings.Contains(body, csrf) {
		t.Fatalf("会话未撤销：%d %s", status, body)
	}
}
