package main

import (
	"context"
	"encoding/hex"
	"errors"
	"fmt"
	"net/url"
	"os"
	"regexp"
	"strconv"
	"strings"
	"time"

	"github.com/frozenf1sh/closure-desk/server/internal/auth"
	"github.com/frozenf1sh/closure-desk/server/internal/transport/web"
	"github.com/jackc/pgx/v5/pgxpool"
)

type config struct {
	Listen        string
	MetricsListen string
	Auth          auth.Config
	DevAdminAuth  bool
	Shell         *web.Shell
}

var basePathPattern = regexp.MustCompile(`^(/[a-zA-Z0-9._~-]+)*/?$`)

// loadConfig 校验站点公共地址、签名密钥和完整的 OIDC 配置。
func loadConfig() (config, error) {
	site, err := publicSiteURL()
	if err != nil {
		return config{}, err
	}

	key, err := hex.DecodeString(os.Getenv("DESK_SECRET_KEY"))
	if err != nil || len(key) != 32 {
		return config{}, errors.New("DESK_SECRET_KEY 需要 32 字节十六进制密钥")
	}
	authCfg := auth.Config{
		SiteURL: site, Key: key, Issuer: os.Getenv("OIDC_ISSUER"), Subject: os.Getenv("OIDC_SUBJECT"),
		ClientID: os.Getenv("OIDC_CLIENT_ID"), ClientSecret: os.Getenv("OIDC_CLIENT_SECRET"),
		AdminUsername: os.Getenv("ADMIN_USERNAME"), AdminPasswordHash: os.Getenv("ADMIN_PASSWORD_HASH"),
	}
	devAuth := os.Getenv("DEV_ADMIN_AUTH") == "1" || strings.EqualFold(os.Getenv("DEV_ADMIN_AUTH"), "true")
	hasOIDC := authCfg.Issuer != "" || authCfg.Subject != "" || authCfg.ClientID != "" || authCfg.ClientSecret != ""
	hasPassword := authCfg.AdminUsername != "" || authCfg.AdminPasswordHash != ""
	modes := 0
	if hasOIDC {
		modes++
	}
	if hasPassword {
		modes++
	}
	if devAuth {
		modes++
	}
	if modes > 1 {
		return config{}, errors.New("OIDC、账号密码与 DEV_ADMIN_AUTH 鉴权模式互斥，只能启用其中一种")
	}
	if hasOIDC {
		issuer, err := url.Parse(authCfg.Issuer)
		if err != nil || issuer.Scheme != "https" || issuer.Hostname() == "" || issuer.User != nil ||
			issuer.RawQuery != "" || issuer.ForceQuery || issuer.Fragment != "" ||
			authCfg.Subject == "" || authCfg.ClientID == "" || site.Scheme != "https" {
			return config{}, errors.New("启用 OIDC 需要 HTTPS 的 SITE_URL、OIDC_ISSUER，及 OIDC_SUBJECT、OIDC_CLIENT_ID")
		}
	} else if hasPassword {
		if authCfg.AdminUsername == "" || authCfg.AdminPasswordHash == "" {
			return config{}, errors.New("启用账号密码鉴权需要同时配置 ADMIN_USERNAME 和 ADMIN_PASSWORD_HASH")
		}
		if site.Scheme != "https" && !auth.IsLoopbackHost(site.Hostname()) {
			return config{}, errors.New("启用账号密码鉴权需要 HTTPS 的 SITE_URL（仅本地回环允许 HTTP）")
		}
	} else if devAuth && !auth.IsLoopbackHost(site.Hostname()) {
		return config{}, errors.New("DEV_ADMIN_AUTH 仅允许用于 localhost / 127.0.0.1 / ::1 的本地开发 SITE_URL")
	}
	var shell *web.Shell
	if shellPath := os.Getenv("DESK_SHELL_HTML"); shellPath != "" {
		raw, err := os.ReadFile(shellPath)
		if err != nil {
			return config{}, fmt.Errorf("读取 DESK_SHELL_HTML 失败：%w", err)
		}
		shell, err = web.ParseShell(string(raw))
		if err != nil {
			return config{}, fmt.Errorf("解析 DESK_SHELL_HTML 失败：%w", err)
		}
	}
	return config{
		Listen:        setting("LISTEN_ADDR", "127.0.0.1:8081"),
		MetricsListen: os.Getenv("METRICS_LISTEN_ADDR"),
		Auth:          authCfg,
		DevAdminAuth:  devAuth,
		Shell:         shell,
	}, nil
}

// publicSiteURL 校验并规范化用于 HTML 与媒体的公共基址。
func publicSiteURL() (*url.URL, error) {
	site, err := url.Parse(setting("SITE_URL", "http://127.0.0.1:8081/"))
	if err != nil || site.Hostname() == "" || (site.Scheme != "http" && site.Scheme != "https") ||
		site.User != nil || site.RawQuery != "" || site.ForceQuery || site.Fragment != "" || site.RawPath != "" ||
		!basePathPattern.MatchString(site.Path) || strings.Contains(site.Path, "//") {
		return nil, errors.New("SITE_URL 需要 HTTP 或 HTTPS 公共基址，可带子目录")
	}
	for _, segment := range strings.Split(site.Path, "/") {
		if segment == "." || segment == ".." {
			return nil, errors.New("SITE_URL 子目录需要规范路径")
		}
	}
	site.Path = strings.TrimSuffix(site.Path, "/") + "/"
	if (site.Scheme == "https" && site.Port() == "443") || (site.Scheme == "http" && site.Port() == "80") {
		site.Host = strings.TrimSuffix(site.Host, ":"+site.Port())
	}
	site.Host = strings.ToLower(site.Host)

	return site, nil
}

// connectDatabase 建立受限连接池，并在依赖装配前验证连接。
func connectDatabase(ctx context.Context, dsn string) (*pgxpool.Pool, error) {
	if dsn == "" {
		return nil, errors.New("需要 DATABASE_URL")
	}
	config, err := pgxpool.ParseConfig(dsn)
	if err != nil {
		// pgx 的配置解析错误可能包含原始连接串。
		return nil, errors.New("数据库连接配置无效")
	}
	max, err := strconv.ParseInt(setting("DATABASE_MAX_CONNS", "8"), 10, 32)
	if err != nil || max < 1 {
		return nil, errors.New("DATABASE_MAX_CONNS 需要正整数")
	}
	config.MaxConns = int32(max)
	connect, cancel := context.WithTimeout(ctx, 8*time.Second)
	defer cancel()
	pool, err := pgxpool.NewWithConfig(connect, config)
	if err != nil {
		return nil, fmt.Errorf("创建数据库连接池：%w", err)
	}
	if err := pool.Ping(connect); err != nil {
		pool.Close()
		return nil, fmt.Errorf("连接 PostgreSQL：%w", err)
	}
	return pool, nil
}

// setting 读取非空环境变量，便于命令共用默认值。
func setting(name, fallback string) string {
	if value := os.Getenv(name); value != "" {
		return value
	}
	return fallback
}
