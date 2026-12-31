// Package auth 通过 OIDC 白名单建立管理员会话，并校验写请求的来源和 CSRF token。
package auth

import (
	"context"
	"crypto/aes"
	"crypto/cipher"
	"crypto/hkdf"
	"crypto/rand"
	"crypto/sha256"
	"crypto/subtle"
	"encoding/base64"
	"encoding/json"
	"errors"
	"log/slog"
	"net/http"
	"net/url"
	"strings"
	"time"

	"github.com/coreos/go-oidc/v3/oidc"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
	"github.com/jackc/pgx/v5/pgxpool"
	"golang.org/x/oauth2"
)

const (
	sessionCookie   = "desk_admin"
	attemptCookie   = "desk_login"
	loginLifetime   = 10 * time.Minute
	sessionLifetime = 8 * time.Hour
)

var (
	ErrUnauthenticated = errors.New("需要管理员会话")
	ErrPermission      = errors.New("管理员请求的来源或 CSRF token 无效")
)

var attemptPurpose = []byte("closuredesk:oidc-login:v1")

// Config 指定唯一受信的 OIDC 发行者、站主、可选密码配置和外部站点地址。
type Config struct {
	Issuer, Subject, ClientID, ClientSecret string
	AdminUsername, AdminPasswordHash        string
	SiteURL                                 *url.URL
	Key                                     []byte
}

// Service 处理 OIDC 授权回调、单管理员密码登录（或仅限本地回环的开发登录），并在数据库中保存可撤销的短期会话。
type Service struct {
	oauth        oauth2.Config
	verifier     *oidc.IDTokenVerifier
	box          cipher.AEAD
	pool         *pgxpool.Pool
	logger       *slog.Logger
	client       *http.Client
	issuer       string
	subject      string
	basePath     string
	origin       string
	devMode      bool
	passwordMode bool
	passwordHash string
	loginLimit   *loginLimiter
	secureCookie bool
}

// Principal 表示验证过的白名单站主或受限 API 令牌主体。CSRF 由会话端点提供给同源管理台。
type Principal struct {
	Actor       string    `json:"-"`
	DisplayName string    `json:"displayName"`
	CSRF        string    `json:"csrfToken,omitempty"`
	AuthMode    string    `json:"authMode,omitempty"`
	Scopes      []string  `json:"scopes,omitempty"`
	ExpiresAt   time.Time `json:"-"`
}

// IsLoopbackHost 严格判断主机名是否属于本地回环地址，防止开发鉴权误用于公网或局域网。
func IsLoopbackHost(host string) bool {
	switch strings.ToLower(strings.TrimSpace(host)) {
	case "127.0.0.1", "localhost", "::1":
		return true
	default:
		return false
	}
}

type loginAttempt struct {
	State, Nonce, Verifier string
	Expires                time.Time
}

// New 从配置的发行者发现 OIDC 端点，并建立 ID token 校验器。
func New(ctx context.Context, config Config, pool *pgxpool.Pool, logger *slog.Logger, client *http.Client) (*Service, error) {
	cookieKey, err := hkdf.Key(sha256.New, config.Key, nil, string(attemptPurpose), 32)
	if err != nil {
		return nil, err
	}
	block, err := aes.NewCipher(cookieKey)
	if err != nil {
		return nil, err
	}
	box, err := cipher.NewGCMWithRandomNonce(block)
	if err != nil {
		return nil, err
	}
	provider, err := oidc.NewProvider(oidc.ClientContext(ctx, client), config.Issuer)
	if err != nil {
		return nil, err
	}
	return &Service{
		oauth: oauth2.Config{
			ClientID: config.ClientID, ClientSecret: config.ClientSecret, Endpoint: provider.Endpoint(),
			RedirectURL: config.SiteURL.JoinPath("auth", "callback").String(), Scopes: []string{oidc.ScopeOpenID},
		},
		verifier: provider.Verifier(&oidc.Config{ClientID: config.ClientID}),
		box:      box, pool: pool, logger: logger, client: client, issuer: config.Issuer, subject: config.Subject,
		basePath: config.SiteURL.Path,
		origin:   config.SiteURL.Scheme + "://" + config.SiteURL.Host,
		devMode:  false, secureCookie: true,
	}, nil
}

// NewDev 建立仅限本地回环地址的开发管理员会话服务。
// 与生产 OIDC 共用同一套数据库会话表、Origin 与 CSRF 校验链路，绝不绕过 Authorize。
func NewDev(config Config, pool *pgxpool.Pool, logger *slog.Logger) (*Service, error) {
	if config.Issuer != "" || config.Subject != "" || config.ClientID != "" || config.ClientSecret != "" {
		return nil, errors.New("本地开发鉴权与 OIDC 配置互斥")
	}
	if config.SiteURL == nil || !IsLoopbackHost(config.SiteURL.Hostname()) {
		return nil, errors.New("本地开发鉴权仅允许绑定 localhost / 127.0.0.1 / ::1")
	}
	if pool == nil {
		return nil, errors.New("本地开发鉴权需要数据库连接池")
	}
	return &Service{
		pool: pool, logger: logger,
		issuer: "dev-local", subject: "local-admin",
		basePath:     config.SiteURL.Path,
		origin:       config.SiteURL.Scheme + "://" + config.SiteURL.Host,
		devMode:      true,
		secureCookie: config.SiteURL.Scheme == "https",
	}, nil
}

// Mount 注册普通 HTTP 登录、回调、会话和登出入口。
func (s *Service) Mount(mux *http.ServeMux) {
	switch {
	case s.devMode:
		mux.HandleFunc("POST /auth/dev-login", s.devLogin)
	case s.passwordMode:
		mux.HandleFunc("POST /auth/password-login", s.passwordLogin)
	default:
		mux.HandleFunc("GET /auth/login", s.login)
		mux.HandleFunc("GET /auth/callback", s.callback)
	}
	mux.HandleFunc("GET /auth/session", s.session)
	mux.HandleFunc("POST /auth/logout", s.logout)
}

// Authorize 读取会话（或 Bearer 令牌）并在写操作上校验会话的 Origin 和 CSRF token。
func (s *Service) Authorize(ctx context.Context, headers http.Header, write bool) (Principal, error) {
	return s.AuthorizeScope(ctx, headers, write, "")
}

// AuthorizeScope 验证 Cookie 会话或 Bearer API 令牌；对 API 令牌额外强制校验目标权限范围。
func (s *Service) AuthorizeScope(ctx context.Context, headers http.Header, write bool, requiredScope string) (Principal, error) {
	if s == nil {
		return Principal{}, ErrUnauthenticated
	}
	if token, ok := extractBearerToken(headers); ok {
		return s.authorizeToken(ctx, token, requiredScope)
	}
	req := &http.Request{Header: headers}
	cookie, err := req.Cookie(sessionCookie)
	if err != nil || len(cookie.Value) != 43 {
		return Principal{}, ErrUnauthenticated
	}
	digest := sha256.Sum256([]byte(cookie.Value))
	var principal Principal
	err = s.pool.QueryRow(ctx, `
		select actor_id, display_name, csrf_token, expires_at from admin_sessions
		where token_sha256 = $1 and expires_at > now() and actor_id = $2
	`, digest[:], s.actor()).Scan(&principal.Actor, &principal.DisplayName, &principal.CSRF, &principal.ExpiresAt)
	if errors.Is(err, pgx.ErrNoRows) {
		return Principal{}, ErrUnauthenticated
	}
	if err != nil {
		return Principal{}, err
	}
	if write && (headers.Get("Origin") != s.origin || !equal(headers.Get("X-CSRF-Token"), principal.CSRF)) {
		return Principal{}, ErrPermission
	}
	return principal, nil
}

// login 将 state、nonce 和 PKCE verifier 放入加密的短期 HttpOnly Cookie。
func (s *Service) login(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	attempt := loginAttempt{secret(), secret(), oauth2.GenerateVerifier(), time.Now().Add(loginLifetime)}
	data, err := json.Marshal(attempt)
	if err != nil {
		s.failure(w, r, err)
		return
	}
	value := base64.RawURLEncoding.EncodeToString(s.box.Seal(nil, nil, data, attemptPurpose))
	http.SetCookie(w, s.cookie(attemptCookie, value, s.basePath+"auth/", loginLifetime))
	target := s.oauth.AuthCodeURL(attempt.State, oidc.Nonce(attempt.Nonce), oauth2.S256ChallengeOption(attempt.Verifier))
	http.Redirect(w, r, target, http.StatusFound)
}

// callback 验证授权回调及白名单身份，再创建新的服务端会话。
func (s *Service) callback(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	w.Header().Set("Referrer-Policy", "no-referrer")
	http.SetCookie(w, s.cookie(attemptCookie, "", s.basePath+"auth/", -1))
	attempt, err := s.readAttempt(r)
	if err != nil || !equal(r.URL.Query().Get("state"), attempt.State) || r.URL.Query().Get("code") == "" {
		http.Error(w, "登录请求无效或已过期", http.StatusBadRequest)
		return
	}
	ctx := oidc.ClientContext(r.Context(), s.client)
	token, err := s.oauth.Exchange(ctx, r.URL.Query().Get("code"), oauth2.VerifierOption(attempt.Verifier))
	if err != nil {
		http.Error(w, "OIDC 授权失败", http.StatusUnauthorized)
		return
	}
	raw, _ := token.Extra("id_token").(string)
	idToken, err := s.verifier.Verify(ctx, raw)
	if err != nil || !equal(idToken.Nonce, attempt.Nonce) {
		http.Error(w, "OIDC 身份校验失败", http.StatusUnauthorized)
		return
	}
	if idToken.Subject != s.subject {
		s.logger.WarnContext(r.Context(), "非白名单 OIDC 主体尝试登录", "subject", idToken.Subject)
		http.Error(w, "该账号没有管理员权限", http.StatusForbidden)
		return
	}
	var claims struct {
		Name string `json:"preferred_username"`
	}
	if err := idToken.Claims(&claims); err != nil {
		http.Error(w, "OIDC 身份格式错误", http.StatusUnauthorized)
		return
	}
	if claims.Name == "" || len(claims.Name) > 256 || strings.ContainsRune(claims.Name, 0) {
		claims.Name = idToken.Subject
	}
	if _, err := s.startSession(ctx, w, r, claims.Name); err != nil {
		s.failure(w, r, err)
		return
	}
	http.Redirect(w, r, s.basePath+"admin/", http.StatusSeeOther)
}

// devLogin 仅在回环开发模式下签发真实数据库管理员会话，并直接返回身份与 CSRF token，避免登录后再多查一次 /auth/session。
func (s *Service) devLogin(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	w.Header().Set("X-Desk-Auth-Mode", s.authMode())
	if !s.devMode {
		http.NotFound(w, r)
		return
	}
	if r.Header.Get("Origin") != s.origin {
		s.failure(w, r, ErrPermission)
		return
	}
	principal, err := s.startSession(r.Context(), w, r, "本地站主")
	if err != nil {
		s.failure(w, r, err)
		return
	}
	w.Header().Set("Content-Type", "application/json")
	if err := json.NewEncoder(w).Encode(principal); err != nil {
		s.logger.Warn("写入开发登录会话响应失败", "error", err)
	}
}

// readAttempt 读取加密登录上下文并验证其独立的过期时间。
func (s *Service) readAttempt(r *http.Request) (loginAttempt, error) {
	var attempt loginAttempt
	value, err := r.Cookie(attemptCookie)
	if err != nil {
		return attempt, err
	}
	data, err := base64.RawURLEncoding.DecodeString(value.Value)
	if err != nil {
		return attempt, err
	}
	plain, err := s.box.Open(nil, nil, data, attemptPurpose)
	if err != nil {
		return attempt, err
	}
	if err := json.Unmarshal(plain, &attempt); err != nil {
		return attempt, err
	}
	if !time.Now().Before(attempt.Expires) {
		return attempt, ErrUnauthenticated
	}
	return attempt, nil
}

// startSession 轮换当前浏览器的会话，只把新令牌的摘要写入数据库。
func (s *Service) startSession(ctx context.Context, w http.ResponseWriter, r *http.Request, name string) (Principal, error) {
	token := secret()
	csrf := secret()
	expiresAt := time.Now().Add(sessionLifetime)
	digest := sha256.Sum256([]byte(token))
	err := pgx.BeginFunc(ctx, s.pool, func(tx pgx.Tx) error {
		if _, err := tx.Exec(ctx, `delete from admin_sessions where expires_at <= now()`); err != nil {
			return err
		}
		if err := revoke(ctx, tx, r); err != nil {
			return err
		}
		_, err := tx.Exec(ctx, `
			insert into admin_sessions (token_sha256, actor_id, display_name, csrf_token, expires_at)
			values ($1, $2, $3, $4, $5)
		`, digest[:], s.actor(), name, csrf, expiresAt)
		return err
	})
	if err != nil {
		return Principal{}, err
	}
	http.SetCookie(w, s.cookie(sessionCookie, token, s.basePath, sessionLifetime))
	return Principal{
		Actor:       s.actor(),
		DisplayName: name,
		CSRF:        csrf,
		AuthMode:    s.authMode(),
		ExpiresAt:   expiresAt,
	}, nil
}

// session 供同源管理台或 CLI 读取显示身份、认证模式及绑定到会话的 CSRF token。
func (s *Service) session(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	w.Header().Set("X-Desk-Auth-Mode", s.authMode())
	principal, err := s.Authorize(r.Context(), r.Header, false)
	if err != nil {
		s.failure(w, r, err)
		return
	}
	if principal.AuthMode == "" {
		principal.AuthMode = s.authMode()
	}
	w.Header().Set("Content-Type", "application/json")
	if err := json.NewEncoder(w).Encode(principal); err != nil {
		s.logger.Warn("写入会话响应失败", "error", err)
	}
}

// logout 校验同源写请求后撤销服务端会话（仅适用于 Cookie 会话）。
func (s *Service) logout(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	if _, ok := extractBearerToken(r.Header); ok {
		s.failure(w, r, ErrPermission)
		return
	}
	if _, err := s.Authorize(r.Context(), r.Header, true); err != nil {
		s.failure(w, r, err)
		return
	}
	if err := revoke(r.Context(), s.pool, r); err != nil {
		s.failure(w, r, err)
		return
	}
	http.SetCookie(w, s.cookie(sessionCookie, "", s.basePath, -1))
	w.WriteHeader(http.StatusNoContent)
}

type executor interface {
	Exec(context.Context, string, ...any) (pgconn.CommandTag, error)
}

// PruneExpiredSessions 清理已过期的服务端管理员会话记录。
func PruneExpiredSessions(ctx context.Context, db executor) (int64, error) {
	tag, err := db.Exec(ctx, `delete from admin_sessions where expires_at <= now()`)
	return tag.RowsAffected(), err
}

// revoke 删除请求携带的旧会话摘要。
func revoke(ctx context.Context, db executor, r *http.Request) error {
	value, err := r.Cookie(sessionCookie)
	if err != nil {
		return nil
	}
	digest := sha256.Sum256([]byte(value.Value))
	_, err = db.Exec(ctx, `delete from admin_sessions where token_sha256 = $1`, digest[:])
	return err
}

// failure 返回稳定的 HTTP 状态，只有内部故障写入服务日志。
func (s *Service) failure(w http.ResponseWriter, r *http.Request, err error) {
	switch {
	case errors.Is(err, ErrUnauthenticated):
		http.Error(w, err.Error(), http.StatusUnauthorized)
	case errors.Is(err, ErrPermission):
		http.Error(w, err.Error(), http.StatusForbidden)
	default:
		s.logger.ErrorContext(r.Context(), "会话处理失败", "error", err)
		http.Error(w, "会话服务暂时不可用", http.StatusInternalServerError)
	}
}

// actor 组合配置中的发行者和主体，确保白名单变更可使旧会话失效。
func (s *Service) actor() string {
	return s.issuer + "|" + s.subject
}

// authMode 返回当前激活的认证模式标识，便于前端一次请求识别登录入口。
func (s *Service) authMode() string {
	switch {
	case s.devMode:
		return "dev"
	case s.passwordMode:
		return "password"
	default:
		return "oidc"
	}
}

// cookie 生成仅在站点对应路径发送的会话 Cookie；生产 OIDC 恒定要求 Secure=true。
func (s *Service) cookie(name, value, path string, age time.Duration) *http.Cookie {
	maxAge := int(age / time.Second)
	if age < 0 {
		maxAge = -1
	}
	return &http.Cookie{Name: name, Value: value, Path: path, MaxAge: maxAge,
		HttpOnly: true, Secure: s.secureCookie, SameSite: http.SameSiteLaxMode}
}

// secret 生成适合 URL 和 Cookie 的 256 位随机值。
func secret() string {
	var value [32]byte
	rand.Read(value[:])
	return base64.RawURLEncoding.EncodeToString(value[:])
}

// equal 恒定时间比较同一长度的随机登录或 CSRF 值。
func equal(got, want string) bool {
	return want != "" && subtle.ConstantTimeCompare([]byte(got), []byte(want)) == 1
}
