package auth

import (
	"crypto/pbkdf2"
	"crypto/rand"
	"crypto/sha256"
	"crypto/subtle"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"net/http"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"
)

const (
	passwordScheme     = "pbkdf2-sha256"
	passwordIterations = 600000
	passwordSaltBytes  = 16
	passwordKeyBytes   = 32
	minPasswordIter    = 100000
	maxPasswordIter    = 5000000

	loginFailureWindow = 5 * time.Minute
	loginFailureLimit  = 8
)

type parsedPasswordHash struct {
	iterations int
	salt       []byte
	digest     []byte
}

type loginLimiter struct {
	mu       sync.Mutex
	failures []time.Time
}

func (l *loginLimiter) allow(now time.Time) bool {
	l.mu.Lock()
	defer l.mu.Unlock()
	l.pruneLocked(now)
	return len(l.failures) < loginFailureLimit
}

func (l *loginLimiter) recordFailure(now time.Time) {
	l.mu.Lock()
	defer l.mu.Unlock()
	l.pruneLocked(now)
	l.failures = append(l.failures, now)
}

func (l *loginLimiter) reset() {
	l.mu.Lock()
	defer l.mu.Unlock()
	l.failures = nil
}

func (l *loginLimiter) pruneLocked(now time.Time) {
	cutoff := now.Add(-loginFailureWindow)
	kept := l.failures[:0]
	for _, ts := range l.failures {
		if ts.After(cutoff) {
			kept = append(kept, ts)
		}
	}
	l.failures = kept
}

// HashPassword 使用 PBKDF2-HMAC-SHA256 生成适合写入环境变量的密码摘要。
func HashPassword(password string) (string, error) {
	if len(password) < 8 {
		return "", errors.New("管理员密码长度至少需要 8 位")
	}
	salt := make([]byte, passwordSaltBytes)
	if _, err := rand.Read(salt); err != nil {
		return "", err
	}
	digest, err := pbkdf2.Key(sha256.New, password, salt, passwordIterations, passwordKeyBytes)
	if err != nil {
		return "", err
	}
	return fmt.Sprintf(
		"%s$%d$%s$%s",
		passwordScheme,
		passwordIterations,
		base64.RawURLEncoding.EncodeToString(salt),
		base64.RawURLEncoding.EncodeToString(digest),
	), nil
}

// VerifyPassword 以恒定时间校验明文密码是否匹配 PBKDF2-HMAC-SHA256 摘要。
func VerifyPassword(password, encoded string) bool {
	parsed, err := parsePasswordHash(encoded)
	if err != nil {
		return false
	}
	derived, err := pbkdf2.Key(sha256.New, password, parsed.salt, parsed.iterations, len(parsed.digest))
	if err != nil {
		return false
	}
	return subtle.ConstantTimeCompare(derived, parsed.digest) == 1
}

func parsePasswordHash(encoded string) (parsedPasswordHash, error) {
	parts := strings.Split(strings.TrimSpace(encoded), "$")
	if len(parts) != 4 || parts[0] != passwordScheme {
		return parsedPasswordHash{}, errors.New("ADMIN_PASSWORD_HASH 必须为 pbkdf2-sha256$<iter>$<salt>$<hash> 格式")
	}
	iter, err := strconv.Atoi(parts[1])
	if err != nil || iter < minPasswordIter || iter > maxPasswordIter {
		return parsedPasswordHash{}, errors.New("ADMIN_PASSWORD_HASH 迭代次数超出安全范围")
	}
	salt, err := base64.RawURLEncoding.DecodeString(parts[2])
	if err != nil || len(salt) < 12 {
		return parsedPasswordHash{}, errors.New("ADMIN_PASSWORD_HASH 盐值无效")
	}
	digest, err := base64.RawURLEncoding.DecodeString(parts[3])
	if err != nil || len(digest) != passwordKeyBytes {
		return parsedPasswordHash{}, errors.New("ADMIN_PASSWORD_HASH 摘要无效")
	}
	return parsedPasswordHash{iterations: iter, salt: salt, digest: digest}, nil
}

// NewPassword 建立基于单管理员账号与 PBKDF2 密码摘要的会话服务。
// 复用与 OIDC 完全相同的数据库会话表、HttpOnly Cookie、Origin 与 CSRF 校验链路。
func NewPassword(config Config, pool *pgxpool.Pool, logger *slog.Logger) (*Service, error) {
	if config.Issuer != "" || config.Subject != "" || config.ClientID != "" || config.ClientSecret != "" {
		return nil, errors.New("账号密码鉴权与 OIDC 配置互斥")
	}
	if config.SiteURL == nil || (config.SiteURL.Scheme != "https" && !IsLoopbackHost(config.SiteURL.Hostname())) {
		return nil, errors.New("启用账号密码鉴权需要 HTTPS 的 SITE_URL（仅本地回环允许 HTTP）")
	}
	username := strings.TrimSpace(config.AdminUsername)
	if username == "" || len(username) > 128 || strings.ContainsAny(username, "\x00\r\n") {
		return nil, errors.New("ADMIN_USERNAME 无效")
	}
	if _, err := parsePasswordHash(config.AdminPasswordHash); err != nil {
		return nil, err
	}
	if pool == nil {
		return nil, errors.New("账号密码鉴权需要数据库连接池")
	}
	return &Service{
		pool:         pool,
		logger:       logger,
		issuer:       "password",
		subject:      username,
		basePath:     config.SiteURL.Path,
		origin:       config.SiteURL.Scheme + "://" + config.SiteURL.Host,
		passwordMode: true,
		passwordHash: strings.TrimSpace(config.AdminPasswordHash),
		loginLimit:   &loginLimiter{},
		secureCookie: config.SiteURL.Scheme == "https",
	}, nil
}

// passwordLogin 校验同源、频率限制、账号与密码摘要，并在成功后签发服务端数据库会话。
func (s *Service) passwordLogin(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	w.Header().Set("X-Desk-Auth-Mode", s.authMode())
	if !s.passwordMode {
		http.NotFound(w, r)
		return
	}
	if r.Header.Get("Origin") != s.origin {
		s.failure(w, r, ErrPermission)
		return
	}
	now := time.Now()
	if !s.loginLimit.allow(now) {
		w.Header().Set("Retry-After", "60")
		http.Error(w, "登录尝试过于频繁，请稍后再试", http.StatusTooManyRequests)
		return
	}
	var payload struct {
		Username string `json:"username"`
		Password string `json:"password"`
	}
	r.Body = http.MaxBytesReader(w, r.Body, 4<<10)
	if err := json.NewDecoder(r.Body).Decode(&payload); err != nil {
		http.Error(w, "登录请求格式无效", http.StatusBadRequest)
		return
	}
	// 无论账号是否匹配都执行密码派生校验，避免通过响应耗时区分账号是否存在。
	passwordOK := VerifyPassword(payload.Password, s.passwordHash)
	usernameOK := subtle.ConstantTimeCompare([]byte(strings.TrimSpace(payload.Username)), []byte(s.subject)) == 1
	if !usernameOK || !passwordOK {
		s.loginLimit.recordFailure(time.Now())
		if s.logger != nil {
			s.logger.WarnContext(r.Context(), "管理员账号密码登录失败", "username", strings.TrimSpace(payload.Username))
		}
		http.Error(w, "账号或密码错误", http.StatusUnauthorized)
		return
	}
	s.loginLimit.reset()
	principal, err := s.startSession(r.Context(), w, r, s.subject)
	if err != nil {
		s.failure(w, r, err)
		return
	}
	w.Header().Set("Content-Type", "application/json")
	if err := json.NewEncoder(w).Encode(principal); err != nil && s.logger != nil {
		s.logger.Warn("写入密码登录会话响应失败", "error", err)
	}
}
