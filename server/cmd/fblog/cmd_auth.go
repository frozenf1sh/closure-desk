package main

import (
	"bufio"
	"context"
	"errors"
	"flag"
	"fmt"
	"net/http"
	"os"
	"strings"
)

func runAuth(ctx context.Context, args []string) error {
	if len(args) == 0 {
		return errors.New("用法：fblog auth login | status | logout")
	}
	switch args[0] {
	case "login":
		return runAuthLogin(ctx, args[1:])
	case "status":
		return runAuthStatus(ctx, args[1:])
	case "logout":
		return runAuthLogout(ctx, args[1:])
	default:
		return fmt.Errorf("未知 auth 子命令 %q（支持 login | status | logout）", args[0])
	}
}

func runAuthLogin(ctx context.Context, args []string) error {
	fs := flag.NewFlagSet("auth login", flag.ContinueOnError)
	siteURL := fs.String("url", "", "站点地址（例如 https://blog.example.com 或 http://127.0.0.1:8081）")
	token := fs.String("token", "", "API Token（cd_pat_...，推荐使用）")
	username := fs.String("username", "", "管理员用户名（过渡用账号密码登录）")
	password := fs.String("password", "", "管理员密码（建议留空由标准输入读取，避免进入 shell 历史）")
	devMode := fs.Bool("dev", false, "本地回环开发模式登录（DEV_ADMIN_AUTH=1）")
	vault := fs.String("vault", "", "本地 Obsidian 博客目录（默认 ~/Documents/Obsidian/blog）")
	asJSON := fs.Bool("json", false, "以 JSON 格式输出结果")
	if err := parseFlagsFlexible(fs, args); err != nil {
		if errors.Is(err, flag.ErrHelp) {
			return nil
		}
		return err
	}

	existing, _ := loadConfig()
	rawURL := strings.TrimSpace(*siteURL)
	if rawURL == "" {
		rawURL = existing.SiteURL
	}
	if rawURL == "" {
		return errors.New("请使用 --url 指定站点地址，例如：fblog auth login --url https://你的域名 --token cd_pat_...")
	}
	normURL, err := normalizeSiteURL(rawURL)
	if err != nil {
		return err
	}

	cfg := existing
	cfg.SiteURL = normURL
	if strings.TrimSpace(*vault) != "" {
		expanded, err := expandHome(strings.TrimSpace(*vault))
		if err != nil {
			return err
		}
		cfg.VaultDir = expanded
	} else if cfg.VaultDir == "" {
		cfg.VaultDir = defaultVaultDir()
	}

	var info sessionInfo
	switch {
	case *devMode:
		cookieVal, sInfo, err := loginDev(ctx, normURL)
		if err != nil {
			return err
		}
		cfg.AuthMode = "session"
		cfg.Token = ""
		cfg.SessionCookie = cookieVal
		cfg.CSRFToken = sInfo.CSRFToken
		info = sInfo

	case strings.TrimSpace(*token) != "":
		cfg.AuthMode = "token"
		cfg.Token = strings.TrimSpace(*token)
		cfg.SessionCookie = ""
		cfg.CSRFToken = ""
		client := newAPIClient(cfg)
		info, err = client.checkSession(ctx)
		if err != nil {
			return fmt.Errorf("校验 API Token 失败：%w", err)
		}

	case strings.TrimSpace(*username) != "":
		pwd := *password
		if pwd == "" {
			pwd = os.Getenv("FBLOG_PASSWORD")
		}
		if pwd == "" {
			fmt.Fprint(os.Stderr, "请输入管理员密码: ")
			reader := bufio.NewReader(os.Stdin)
			line, readErr := reader.ReadString('\n')
			if readErr != nil && len(line) == 0 {
				return fmt.Errorf("读取密码失败：%w", readErr)
			}
			pwd = strings.TrimRight(line, "\r\n")
		}
		cookieVal, sInfo, err := loginPassword(ctx, normURL, strings.TrimSpace(*username), pwd)
		if err != nil {
			return err
		}
		cfg.AuthMode = "session"
		cfg.Token = ""
		cfg.SessionCookie = cookieVal
		cfg.CSRFToken = sInfo.CSRFToken
		info = sInfo

	default:
		// 未指定 --username/--dev 时，引导从标准输入读取 API Token。
		fmt.Fprint(os.Stderr, "请粘贴 API Token (cd_pat_...): ")
		reader := bufio.NewReader(os.Stdin)
		line, readErr := reader.ReadString('\n')
		if readErr != nil && len(line) == 0 {
			return errors.New("未提供认证方式：请传 --token、--username 或 --dev")
		}
		tok := strings.TrimSpace(line)
		if tok == "" {
			return errors.New("API Token 不能为空")
		}
		cfg.AuthMode = "token"
		cfg.Token = tok
		cfg.SessionCookie = ""
		cfg.CSRFToken = ""
		client := newAPIClient(cfg)
		info, err = client.checkSession(ctx)
		if err != nil {
			return fmt.Errorf("校验 API Token 失败：%w", err)
		}
	}

	if err := saveConfig(cfg); err != nil {
		return fmt.Errorf("保存本地配置失败：%w", err)
	}
	if *asJSON {
		return printJSON(map[string]any{
			"status":       "ok",
			"site_url":     cfg.SiteURL,
			"vault_dir":    cfg.VaultDir,
			"auth_mode":    info.AuthMode,
			"display_name": info.DisplayName,
			"scopes":       info.Scopes,
		})
	}
	fmt.Fprintf(os.Stdout, "登录成功！\n")
	fmt.Fprintf(os.Stdout, "  Site:   %s\n", cfg.SiteURL)
	fmt.Fprintf(os.Stdout, "  Actor:  %s (%s)\n", info.DisplayName, info.AuthMode)
	if len(info.Scopes) > 0 {
		fmt.Fprintf(os.Stdout, "  Scopes: %s\n", strings.Join(info.Scopes, ", "))
	}
	fmt.Fprintf(os.Stdout, "  Vault:  %s\n", cfg.VaultDir)
	return nil
}

func runAuthStatus(ctx context.Context, args []string) error {
	fs := flag.NewFlagSet("auth status", flag.ContinueOnError)
	asJSON := fs.Bool("json", false, "以 JSON 格式输出结果")
	if err := parseFlagsFlexible(fs, args); err != nil {
		if errors.Is(err, flag.ErrHelp) {
			return nil
		}
		return err
	}
	cfg, err := loadConfig()
	if err != nil {
		return err
	}
	if err := requireConfigured(cfg); err != nil {
		return err
	}
	client := newAPIClient(cfg)
	info, err := client.checkSession(ctx)
	if err != nil {
		return err
	}
	if *asJSON {
		return printJSON(map[string]any{
			"authenticated": true,
			"site_url":      cfg.SiteURL,
			"vault_dir":     cfg.VaultDir,
			"auth_mode":     info.AuthMode,
			"display_name":  info.DisplayName,
			"scopes":        info.Scopes,
		})
	}
	fmt.Fprintf(os.Stdout, "已连接：%s\n", cfg.SiteURL)
	fmt.Fprintf(os.Stdout, "身份：  %s (%s)\n", info.DisplayName, info.AuthMode)
	if len(info.Scopes) > 0 {
		fmt.Fprintf(os.Stdout, "权限：  %s\n", strings.Join(info.Scopes, ", "))
	}
	fmt.Fprintf(os.Stdout, "知识库：%s\n", cfg.VaultDir)
	return nil
}

func runAuthLogout(ctx context.Context, args []string) error {
	fs := flag.NewFlagSet("auth logout", flag.ContinueOnError)
	if err := parseFlagsFlexible(fs, args); err != nil {
		if errors.Is(err, flag.ErrHelp) {
			return nil
		}
		return err
	}
	cfg, err := loadConfig()
	if err != nil {
		return err
	}
	if cfg.AuthMode == "session" && cfg.SessionCookie != "" && cfg.SiteURL != "" {
		req, _ := http.NewRequestWithContext(ctx, http.MethodPost, strings.TrimSuffix(cfg.SiteURL, "/")+"/auth/logout", nil)
		applyAuthHeaders(cfg, req.Header, true)
		client := newAPIClient(cfg)
		if resp, err := client.http.Do(req); err == nil {
			resp.Body.Close()
		}
	}
	cfg.AuthMode = ""
	cfg.Token = ""
	cfg.SessionCookie = ""
	cfg.CSRFToken = ""
	if err := saveConfig(cfg); err != nil {
		return err
	}
	fmt.Fprintln(os.Stdout, "已清除本地登录凭据。")
	return nil
}
