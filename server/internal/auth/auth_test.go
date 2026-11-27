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
