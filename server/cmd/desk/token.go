package main

import (
	"context"
	"errors"
	"flag"
	"fmt"
	"os"
	"strings"
	"text/tabwriter"
	"time"

	"github.com/frozenf1sh/closure-desk/server/internal/auth"
	"github.com/frozenf1sh/closure-desk/server/migrations"
)

// manageTokens 管理供 CLI 与自动化 Agent 使用的 Scoped API Token。
func manageTokens(ctx context.Context, args []string) error {
	if len(args) == 0 {
		return errors.New("用法：desk token create | list | revoke")
	}
	pool, err := connectDatabase(ctx, os.Getenv("DATABASE_URL"))
	if err != nil {
		return err
	}
	defer pool.Close()
	if err := migrations.Check(ctx, pool); err != nil {
		return err
	}

	switch args[0] {
	case "create":
		flags := flag.NewFlagSet("token create", flag.ContinueOnError)
		name := flags.String("name", "", "令牌名称（如 fblog-macbook / antigravity）")
		scopesRaw := flags.String("scopes", strings.Join(auth.DefaultAgentScopes, ","), "逗号分隔的权限范围")
		days := flags.Int("days", 0, "有效天数（0 表示不过期）")
		if err := flags.Parse(args[1:]); err != nil {
			if errors.Is(err, flag.ErrHelp) {
				return nil
			}
			return err
		}
		if flags.NArg() != 0 {
			return errors.New("token create 只接受命名选项")
		}
		if *days < 0 {
			return errors.New("--days 不能为负数")
		}
		var scopes []string
		for _, part := range strings.Split(*scopesRaw, ",") {
			if trimmed := strings.TrimSpace(part); trimmed != "" {
				scopes = append(scopes, trimmed)
			}
		}
		plaintext, rec, err := auth.CreateAPIToken(ctx, pool, *name, scopes, time.Duration(*days)*24*time.Hour)
		if err != nil {
			return err
		}
		fmt.Fprintf(os.Stdout, "Token 创建成功（仅显示这一次，请立即保存）：\n")
		fmt.Fprintf(os.Stdout, "  ID:     %s\n", rec.ID)
		fmt.Fprintf(os.Stdout, "  Name:   %s\n", rec.Name)
		fmt.Fprintf(os.Stdout, "  Scopes: %s\n", strings.Join(rec.Scopes, ", "))
		if rec.ExpiresAt != nil {
			fmt.Fprintf(os.Stdout, "  Expire: %s\n", rec.ExpiresAt.Format(time.RFC3339))
		} else {
			fmt.Fprintf(os.Stdout, "  Expire: never\n")
		}
		fmt.Fprintf(os.Stdout, "  Token:  %s\n", plaintext)
		return nil

	case "list":
		if len(args) != 1 {
			return errors.New("token list 不接受参数")
		}
		records, err := auth.ListAPITokens(ctx, pool)
		if err != nil {
			return err
		}
		if len(records) == 0 {
			fmt.Fprintln(os.Stdout, "暂无 API Token。")
			return nil
		}
		tw := tabwriter.NewWriter(os.Stdout, 0, 2, 2, ' ', 0)
		fmt.Fprintln(tw, "ID\tNAME\tSTATUS\tSCOPES\tLAST_USED\tEXPIRES")
		now := time.Now().UTC()
		for _, rec := range records {
			status := "active"
			if rec.RevokedAt != nil {
				status = "revoked"
			} else if rec.ExpiresAt != nil && !now.Before(*rec.ExpiresAt) {
				status = "expired"
			}
			lastUsed := "-"
			if rec.LastUsedAt != nil {
				lastUsed = rec.LastUsedAt.UTC().Format("2006-01-02 15:04Z")
			}
			expires := "never"
			if rec.ExpiresAt != nil {
				expires = rec.ExpiresAt.UTC().Format("2006-01-02")
			}
			fmt.Fprintf(tw, "%s\t%s\t%s\t%s\t%s\t%s\n",
				rec.ID, rec.Name, status, strings.Join(rec.Scopes, ","), lastUsed, expires)
		}
		return tw.Flush()

	case "revoke":
		if len(args) != 2 {
			return errors.New("用法：desk token revoke <id-or-name>")
		}
		affected, err := auth.RevokeAPIToken(ctx, pool, args[1])
		if err != nil {
			return err
		}
		if affected == 0 {
			return fmt.Errorf("未找到处于有效状态的令牌 %q", args[1])
		}
		fmt.Fprintf(os.Stdout, "已吊销 %d 个令牌。\n", affected)
		return nil

	default:
		return fmt.Errorf("未知 token 子命令 %q（支持 create | list | revoke）", args[0])
	}
}
