// Command fblog 是 Closure Desk 的类 gh 风格文章与知识库管理 CLI。
package main

import (
	"context"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"os"
	"os/signal"
	"strings"
	"syscall"
)

const version = "0.1.0"

func main() {
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()

	if err := run(ctx, os.Args[1:]); err != nil {
		fmt.Fprintf(os.Stderr, "错误：%v\n", err)
		os.Exit(1)
	}
}

func run(ctx context.Context, args []string) error {
	if len(args) == 0 || args[0] == "-h" || args[0] == "--help" || args[0] == "help" {
		printUsage()
		return nil
	}
	switch args[0] {
	case "-v", "--version", "version":
		fmt.Fprintf(os.Stdout, "fblog %s\n", version)
		return nil
	case "auth":
		return runAuth(ctx, args[1:])
	case "tag", "tags":
		return runTag(ctx, args[1:])
	case "post", "posts":
		return runPost(ctx, args[1:])
	case "media":
		return runMedia(ctx, args[1:])
	default:
		printUsage()
		return fmt.Errorf("未知命令 %q", args[0])
	}
}

func printUsage() {
	fmt.Fprint(os.Stdout, `fblog — Closure Desk 个人博客与知识文章 CLI

用法：
  fblog <command> <subcommand> [flags]

核心命令：
  auth login    配置站点地址与认证（支持 --token / --username / --dev）
  auth status   查看当前站点连接状态、身份与权限范围
  auth logout   清除本地登录凭据

  tag list      列出站内公开标签与文章计数

  post new      在本地知识库生成规范 Markdown 文章模板
  post list     列出站内全部文章（合并草稿与已发布状态）
  post view     查看文章草稿或线上源码
  post pull     拉取远端文章到本地 Obsidian 目录
  post push     校验、上传本地图片、推送草稿并跑服务端渲染预览（默认不自动上线）
  post preview  触发服务端渲染校验并打印目录大纲
  post publish  将指定文章草稿正式发布上线
  post unpublish 撤回已发布文章（保留草稿）

  media upload  上传单张图片/音频并返回 asset_id
  media list    查看媒体库中的就绪资产

常用环境变量：
  FBLOG_URL     覆盖配置文件中的站点地址
  FBLOG_TOKEN   覆盖配置文件中的 Bearer API Token
  FBLOG_VAULT   覆盖本地 Obsidian 博客目录（默认 ~/Documents/Obsidian/blog）
`)
}

func printJSON(v any) error {
	enc := json.NewEncoder(os.Stdout)
	enc.SetIndent("", "  ")
	enc.SetEscapeHTML(false)
	return enc.Encode(v)
}

// parseFlagsFlexible 允许标志出现在位置参数之后（类似 gh / cobra 风格）。
func parseFlagsFlexible(fs *flag.FlagSet, args []string) error {
	boolFlags := map[string]bool{}
	fs.VisitAll(func(f *flag.Flag) {
		type boolFlagger interface{ IsBoolFlag() bool }
		if bf, ok := f.Value.(boolFlagger); ok && bf.IsBoolFlag() {
			boolFlags[f.Name] = true
		}
	})

	var flagsPart, posPart []string
	for i := 0; i < len(args); i++ {
		arg := args[i]
		if arg == "--" {
			posPart = append(posPart, args[i+1:]...)
			break
		}
		if !strings.HasPrefix(arg, "-") || arg == "-" {
			posPart = append(posPart, arg)
			continue
		}
		flagsPart = append(flagsPart, arg)
		trimmed := strings.TrimLeft(arg, "-")
		if strings.Contains(trimmed, "=") || trimmed == "h" || trimmed == "help" {
			continue
		}
		if !boolFlags[trimmed] && i+1 < len(args) {
			i++
			flagsPart = append(flagsPart, args[i])
		}
	}
	reordered := append(flagsPart, posPart...)
	if err := fs.Parse(reordered); err != nil {
		if errors.Is(err, flag.ErrHelp) {
			return flag.ErrHelp
		}
		return err
	}
	return nil
}
