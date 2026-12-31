package main

import (
	"context"
	"errors"
	"flag"
	"fmt"
	"os"
	"text/tabwriter"

	"connectrpc.com/connect"
	publishingv1 "github.com/frozenf1sh/closure-desk/server/gen/closuredesk/publishing/v1"
)

func runTag(ctx context.Context, args []string) error {
	if len(args) == 0 {
		return errors.New("用法：fblog tag list [--json]")
	}
	switch args[0] {
	case "list", "ls":
		return runTagList(ctx, args[1:])
	default:
		return fmt.Errorf("未知 tag 子命令 %q（支持 list）", args[0])
	}
}

func runTagList(ctx context.Context, args []string) error {
	fs := flag.NewFlagSet("tag list", flag.ContinueOnError)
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
	if cfg.SiteURL == "" {
		return errors.New("尚未配置站点地址，请先执行 fblog auth login --url https://你的域名")
	}
	client := newAPIClient(cfg)
	resp, err := client.publishing.ListTags(ctx, connect.NewRequest(&publishingv1.ListTagsRequest{}))
	if err != nil {
		return wrapRPCError(err)
	}
	type tagItem struct {
		Tag   string `json:"tag"`
		Count uint32 `json:"count"`
	}
	items := make([]tagItem, 0, len(resp.Msg.GetTagStats()))
	for _, st := range resp.Msg.GetTagStats() {
		items = append(items, tagItem{Tag: st.GetTag(), Count: st.GetCount()})
	}
	if len(items) == 0 {
		for _, t := range resp.Msg.GetTags() {
			items = append(items, tagItem{Tag: t})
		}
	}
	if *asJSON {
		return printJSON(map[string]any{"tags": items})
	}
	if len(items) == 0 {
		fmt.Fprintln(os.Stdout, "暂无公开标签。")
		return nil
	}
	tw := tabwriter.NewWriter(os.Stdout, 0, 2, 2, ' ', 0)
	fmt.Fprintln(tw, "TAG\tCOUNT")
	for _, item := range items {
		fmt.Fprintf(tw, "%s\t%d\n", item.Tag, item.Count)
	}
	return tw.Flush()
}
