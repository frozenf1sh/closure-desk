package auth

import (
	"io"
	"log/slog"
	"net/url"
	"testing"
)

func TestIsLoopbackHost(t *testing.T) {
	for _, host := range []string{"127.0.0.1", "localhost", "LOCALHOST", "::1"} {
		if !IsLoopbackHost(host) {
			t.Fatalf("期望 %q 被判定为本地回环主机", host)
		}
	}
	for _, host := range []string{"", "0.0.0.0", "192.168.1.10", "frozenf1sh.top", "127.0.0.2"} {
		if IsLoopbackHost(host) {
			t.Fatalf("不应将 %q 判定为本地回环主机", host)
		}
	}
}

func TestNewDevRejectsUnsafeConfig(t *testing.T) {
	logger := slog.New(slog.NewTextHandler(io.Discard, nil))
	publicSite, _ := url.Parse("https://frozenf1sh.top/")
	localSite, _ := url.Parse("http://127.0.0.1:4401/")

	if _, err := NewDev(Config{SiteURL: publicSite}, nil, logger); err == nil {
		t.Fatal("公网 SITE_URL 不应允许启用本地开发鉴权")
	}
	if _, err := NewDev(Config{SiteURL: localSite, Issuer: "https://idp.example.com"}, nil, logger); err == nil {
		t.Fatal("配置了 OIDC Issuer 时不应允许同时启用本地开发鉴权")
	}
	if _, err := NewDev(Config{SiteURL: localSite}, nil, logger); err == nil {
		t.Fatal("缺少数据库连接池时应拒绝初始化")
	}
}

func TestPasswordHashAndVerify(t *testing.T) {
	hash, err := HashPassword("test-secret-123")
	if err != nil {
		t.Fatalf("生成密码摘要失败：%v", err)
	}
	if !VerifyPassword("test-secret-123", hash) {
		t.Fatal("正确密码应通过校验")
	}
	if VerifyPassword("wrong-secret-123", hash) {
		t.Fatal("错误密码不应通过校验")
	}
	if _, err := HashPassword("short"); err == nil {
		t.Fatal("过短密码应被拒绝")
	}
}

func TestNewPasswordRejectsUnsafeConfig(t *testing.T) {
	logger := slog.New(slog.NewTextHandler(io.Discard, nil))
	hash, err := HashPassword("valid-secret-123")
	if err != nil {
		t.Fatalf("生成密码摘要失败：%v", err)
	}
	httpPublic, _ := url.Parse("http://blog.frozenf1sh.top/")
	httpsPublic, _ := url.Parse("https://blog.frozenf1sh.top/")

	if _, err := NewPassword(Config{SiteURL: httpPublic, AdminUsername: "f1sh", AdminPasswordHash: hash}, nil, logger); err == nil {
		t.Fatal("公网明文 HTTP 不应允许启用账号密码鉴权")
	}
	if _, err := NewPassword(Config{SiteURL: httpsPublic, Issuer: "https://idp.example.com", AdminUsername: "f1sh", AdminPasswordHash: hash}, nil, logger); err == nil {
		t.Fatal("同时配置 OIDC 与账号密码鉴权应被拒绝")
	}
	if _, err := NewPassword(Config{SiteURL: httpsPublic, AdminUsername: "f1sh", AdminPasswordHash: "invalid"}, nil, logger); err == nil {
		t.Fatal("非法密码摘要应被拒绝")
	}
	if _, err := NewPassword(Config{SiteURL: httpsPublic, AdminUsername: "f1sh", AdminPasswordHash: hash}, nil, logger); err == nil {
		t.Fatal("缺少数据库连接池时应拒绝初始化")
	}
}

func TestNormalizeAndHasScope(t *testing.T) {
	got, err := NormalizeScopes([]string{"media:write", "publishing:read", "media:write"})
	if err != nil {
		t.Fatalf("合法 scope 校验失败：%v", err)
	}
	if len(got) != 2 || got[0] != "media:write" || got[1] != "publishing:read" {
		t.Fatalf("去重排序结果异常：%v", got)
	}
	if !HasScope(got, ScopePublishingRead) || HasScope(got, ScopePublishingDelete) {
		t.Fatalf("Scope 判定逻辑错误：%v", got)
	}
	if !HasScope([]string{ScopeAll}, ScopePublishingDelete) {
		t.Fatal("通配 Scope 应匹配任意权限")
	}
	if _, err := NormalizeScopes(nil); err == nil {
		t.Fatal("空 scope 列表应被拒绝")
	}
	if _, err := NormalizeScopes([]string{"unknown:scope"}); err == nil {
		t.Fatal("未知 scope 应被拒绝")
	}
}
