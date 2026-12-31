package main

import (
	"encoding/json"
	"errors"
	"fmt"
	"net/url"
	"os"
	"path/filepath"
	"strings"
)

// Config 保存 fblog 的站点连接与认证凭据，默认位于 ~/.config/fblog/config.json (0600)。
type Config struct {
	SiteURL       string `json:"site_url"`
	AuthMode      string `json:"auth_mode,omitempty"` // "token" | "session"
	Token         string `json:"token,omitempty"`
	SessionCookie string `json:"session_cookie,omitempty"`
	CSRFToken     string `json:"csrf_token,omitempty"`
	VaultDir      string `json:"vault_dir,omitempty"`
}

func defaultConfigPath() (string, error) {
	if custom := strings.TrimSpace(os.Getenv("FBLOG_CONFIG")); custom != "" {
		return expandHome(custom)
	}
	home, err := os.UserHomeDir()
	if err != nil {
		return "", err
	}
	return filepath.Join(home, ".config", "fblog", "config.json"), nil
}

func defaultVaultDir() string {
	if custom := strings.TrimSpace(os.Getenv("FBLOG_VAULT")); custom != "" {
		if expanded, err := expandHome(custom); err == nil {
			return expanded
		}
	}
	home, err := os.UserHomeDir()
	if err != nil {
		return filepath.Join("Documents", "Obsidian", "blog")
	}
	return filepath.Join(home, "Documents", "Obsidian", "blog")
}

func expandHome(p string) (string, error) {
	if p == "~" {
		return os.UserHomeDir()
	}
	if strings.HasPrefix(p, "~/") {
		home, err := os.UserHomeDir()
		if err != nil {
			return "", err
		}
		return filepath.Join(home, p[2:]), nil
	}
	return p, nil
}

func normalizeSiteURL(raw string) (string, error) {
	raw = strings.TrimSpace(raw)
	if raw == "" {
		return "", errors.New("站点地址不能为空")
	}
	u, err := url.Parse(raw)
	if err != nil || (u.Scheme != "http" && u.Scheme != "https") || u.Hostname() == "" {
		return "", fmt.Errorf("无效的站点地址 %q（需包含 http:// 或 https://）", raw)
	}
	u.RawQuery = ""
	u.Fragment = ""
	u.Path = strings.TrimSuffix(u.Path, "/")
	return u.String(), nil
}

func siteOrigin(siteURL string) string {
	u, err := url.Parse(siteURL)
	if err != nil {
		return ""
	}
	return u.Scheme + "://" + u.Host
}

func loadConfig() (Config, error) {
	var cfg Config
	path, err := defaultConfigPath()
	if err == nil {
		data, readErr := os.ReadFile(path)
		if readErr == nil {
			if err := json.Unmarshal(data, &cfg); err != nil {
				return Config{}, fmt.Errorf("解析配置文件 %s 失败：%w", path, err)
			}
		} else if !errors.Is(readErr, os.ErrNotExist) {
			return Config{}, readErr
		}
	}
	// 环境变量覆盖（适合 CI 或临时切换环境）。
	if envURL := strings.TrimSpace(os.Getenv("FBLOG_URL")); envURL != "" {
		norm, err := normalizeSiteURL(envURL)
		if err != nil {
			return Config{}, err
		}
		cfg.SiteURL = norm
	}
	if envToken := strings.TrimSpace(os.Getenv("FBLOG_TOKEN")); envToken != "" {
		cfg.AuthMode = "token"
		cfg.Token = envToken
	}
	if envVault := strings.TrimSpace(os.Getenv("FBLOG_VAULT")); envVault != "" {
		if expanded, err := expandHome(envVault); err == nil {
			cfg.VaultDir = expanded
		}
	}
	if cfg.VaultDir == "" {
		cfg.VaultDir = defaultVaultDir()
	} else if expanded, err := expandHome(cfg.VaultDir); err == nil {
		cfg.VaultDir = expanded
	}
	return cfg, nil
}

func saveConfig(cfg Config) error {
	path, err := defaultConfigPath()
	if err != nil {
		return err
	}
	if err := os.MkdirAll(filepath.Dir(path), 0o700); err != nil {
		return err
	}
	data, err := json.MarshalIndent(cfg, "", "  ")
	if err != nil {
		return err
	}
	data = append(data, '\n')
	tmp := path + ".tmp"
	if err := os.WriteFile(tmp, data, 0o600); err != nil {
		return err
	}
	return os.Rename(tmp, path)
}

func requireConfigured(cfg Config) error {
	if strings.TrimSpace(cfg.SiteURL) == "" {
		return errors.New("尚未登录站点，请先执行：fblog auth login --url https://你的域名")
	}
	if cfg.AuthMode == "token" && cfg.Token != "" {
		return nil
	}
	if cfg.AuthMode == "session" && cfg.SessionCookie != "" {
		return nil
	}
	if cfg.Token != "" {
		return nil
	}
	return errors.New("缺少认证凭据，请先执行：fblog auth login --url https://你的域名")
}
