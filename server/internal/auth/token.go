package auth

import (
	"context"
	"crypto/sha256"
	"errors"
	"fmt"
	"net/http"
	"slices"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
)

const (
	// TokenPrefix 标识 Closure Desk 个人访问令牌，便于识别与密钥扫描。
	TokenPrefix = "cd_pat_"
	tokenLength = len(TokenPrefix) + 43

	ScopeAll              = "*"
	ScopePublishingRead   = "publishing:read"
	ScopePublishingWrite  = "publishing:write"
	ScopePublishingDelete = "publishing:delete"
	ScopeMediaRead        = "media:read"
	ScopeMediaWrite       = "media:write"
	ScopeMediaDelete      = "media:delete"
	ScopeSiteRead         = "site:read"
	ScopeSiteWrite        = "site:write"
	ScopePortfolioRead    = "portfolio:read"
	ScopePortfolioWrite   = "portfolio:write"
	ScopeGalleryRead      = "gallery:read"
	ScopeGalleryWrite     = "gallery:write"
	ScopeFriendsRead      = "friends:read"
	ScopeFriendsWrite     = "friends:write"
	ScopeMusicRead        = "music:read"
	ScopeMusicWrite       = "music:write"
	ScopeActivityRead     = "activity:read"
	ScopeActivityWrite    = "activity:write"
)

// DefaultAgentScopes 是推荐给写作/知识管理 Agent 的最小权限集合（不含删除权限）。
var DefaultAgentScopes = []string{
	ScopePublishingRead,
	ScopePublishingWrite,
	ScopeMediaRead,
	ScopeMediaWrite,
}

var validScopes = map[string]bool{
	ScopeAll:              true,
	ScopePublishingRead:   true,
	ScopePublishingWrite:  true,
	ScopePublishingDelete: true,
	ScopeMediaRead:        true,
	ScopeMediaWrite:       true,
	ScopeMediaDelete:      true,
	ScopeSiteRead:         true,
	ScopeSiteWrite:        true,
	ScopePortfolioRead:    true,
	ScopePortfolioWrite:   true,
	ScopeGalleryRead:      true,
	ScopeGalleryWrite:     true,
	ScopeFriendsRead:      true,
	ScopeFriendsWrite:     true,
	ScopeMusicRead:        true,
	ScopeMusicWrite:       true,
	ScopeActivityRead:     true,
	ScopeActivityWrite:    true,
}

// APITokenRecord 描述数据库中的个人访问令牌元数据（不含明文）。
type APITokenRecord struct {
	ID         string     `json:"id"`
	Name       string     `json:"name"`
	Scopes     []string   `json:"scopes"`
	CreatedAt  time.Time  `json:"createdAt"`
	ExpiresAt  *time.Time `json:"expiresAt,omitempty"`
	LastUsedAt *time.Time `json:"lastUsedAt,omitempty"`
	RevokedAt  *time.Time `json:"revokedAt,omitempty"`
}

// NormalizeScopes 校验、去重并按稳定顺序规范化权限范围。
func NormalizeScopes(scopes []string) ([]string, error) {
	if len(scopes) == 0 {
		return nil, errors.New("至少需要指定一个权限范围（scope）")
	}
	seen := make(map[string]bool, len(scopes))
	out := make([]string, 0, len(scopes))
	for _, raw := range scopes {
		s := strings.TrimSpace(raw)
		if !validScopes[s] {
			return nil, fmt.Errorf("未知权限范围 %q", raw)
		}
		if !seen[s] {
			seen[s] = true
			out = append(out, s)
		}
	}
	slices.Sort(out)
	return out, nil
}

// HasScope 判断权限集合是否满足要求。
func HasScope(granted []string, required string) bool {
	if required == "" {
		return true
	}
	for _, s := range granted {
		if s == ScopeAll || s == required {
			return true
		}
	}
	return false
}

// CreateAPIToken 创建新的个人访问令牌，仅在创建时返回一次明文令牌。
func CreateAPIToken(ctx context.Context, pool *pgxpool.Pool, name string, scopes []string, ttl time.Duration) (string, APITokenRecord, error) {
	name = strings.TrimSpace(name)
	if name == "" || len(name) > 80 || strings.ContainsAny(name, "\x00\r\n") {
		return "", APITokenRecord{}, errors.New("令牌名称必须为 1-80 字符且不含控制字符")
	}
	normalized, err := NormalizeScopes(scopes)
	if err != nil {
		return "", APITokenRecord{}, err
	}
	var expiresAt *time.Time
	if ttl > 0 {
		t := time.Now().UTC().Add(ttl)
		expiresAt = &t
	}
	plaintext := TokenPrefix + secret()
	digest := sha256.Sum256([]byte(plaintext))

	var rec APITokenRecord
	err = pool.QueryRow(ctx, `
		insert into admin_api_tokens (name, token_sha256, scopes, expires_at)
		values ($1, $2, $3, $4)
		returning id::text, name, scopes, created_at, expires_at, last_used_at, revoked_at
	`, name, digest[:], normalized, expiresAt).Scan(
		&rec.ID, &rec.Name, &rec.Scopes, &rec.CreatedAt, &rec.ExpiresAt, &rec.LastUsedAt, &rec.RevokedAt,
	)
	if err != nil {
		return "", APITokenRecord{}, err
	}
	return plaintext, rec, nil
}

// ListAPITokens 按创建时间倒序返回全部令牌元数据。
func ListAPITokens(ctx context.Context, pool *pgxpool.Pool) ([]APITokenRecord, error) {
	rows, err := pool.Query(ctx, `
		select id::text, name, scopes, created_at, expires_at, last_used_at, revoked_at
		from admin_api_tokens
		order by created_at desc, id asc
	`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var list []APITokenRecord
	for rows.Next() {
		var rec APITokenRecord
		if err := rows.Scan(&rec.ID, &rec.Name, &rec.Scopes, &rec.CreatedAt, &rec.ExpiresAt, &rec.LastUsedAt, &rec.RevokedAt); err != nil {
			return nil, err
		}
		list = append(list, rec)
	}
	return list, rows.Err()
}

// RevokeAPIToken 按 ID 或名称吊销尚未吊销的个人访问令牌，返回受影响的条数。
func RevokeAPIToken(ctx context.Context, pool *pgxpool.Pool, target string) (int64, error) {
	target = strings.TrimSpace(target)
	if target == "" {
		return 0, errors.New("需要指定令牌 ID 或名称")
	}
	tag, err := pool.Exec(ctx, `
		update admin_api_tokens
		set revoked_at = now()
		where revoked_at is null and (id::text = $1 or name = $1)
	`, target)
	if err != nil {
		return 0, err
	}
	return tag.RowsAffected(), nil
}

// extractBearerToken 从 Authorization 头解析 Bearer 令牌。
func extractBearerToken(headers http.Header) (string, bool) {
	raw := strings.TrimSpace(headers.Get("Authorization"))
	if len(raw) < 8 || !strings.EqualFold(raw[:7], "Bearer ") {
		return "", false
	}
	return strings.TrimSpace(raw[7:]), true
}

// authorizeToken 验证 Bearer API Token 并校验目标 scope，跳过浏览器 CSRF 与 Origin 约束。
func (s *Service) authorizeToken(ctx context.Context, token, requiredScope string) (Principal, error) {
	if s == nil || s.pool == nil || !strings.HasPrefix(token, TokenPrefix) || len(token) != tokenLength {
		return Principal{}, ErrUnauthenticated
	}
	digest := sha256.Sum256([]byte(token))
	var (
		id        string
		name      string
		scopes    []string
		expiresAt *time.Time
		lastUsed  *time.Time
	)
	err := s.pool.QueryRow(ctx, `
		select id::text, name, scopes, expires_at, last_used_at
		from admin_api_tokens
		where token_sha256 = $1
		  and revoked_at is null
		  and (expires_at is null or expires_at > now())
	`, digest[:]).Scan(&id, &name, &scopes, &expiresAt, &lastUsed)
	if errors.Is(err, pgx.ErrNoRows) {
		return Principal{}, ErrUnauthenticated
	}
	if err != nil {
		return Principal{}, err
	}
	if !HasScope(scopes, requiredScope) {
		return Principal{}, fmt.Errorf("%w：API 令牌缺少权限 %s", ErrPermission, requiredScope)
	}
	// 仅在超过 5 分钟未刷新时更新 last_used_at，避免高频读请求争用同一行锁。
	now := time.Now().UTC()
	if lastUsed == nil || now.Sub(*lastUsed) >= 5*time.Minute {
		_, _ = s.pool.Exec(ctx, `
			update admin_api_tokens
			set last_used_at = now()
			where id = $1::uuid and (last_used_at is null or last_used_at < now() - interval '5 minutes')
		`, id)
	}
	exp := now.Add(time.Hour)
	if expiresAt != nil {
		exp = *expiresAt
	}
	return Principal{
		Actor:       "token:" + name,
		DisplayName: name,
		AuthMode:    "token",
		Scopes:      scopes,
		ExpiresAt:   exp,
	}, nil
}
