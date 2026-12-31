package main

import (
	"context"
	"errors"
	"flag"
	"fmt"
	"os"
	"text/tabwriter"

	"connectrpc.com/connect"
	commonv1 "github.com/frozenf1sh/closure-desk/server/gen/closuredesk/common/v1"
	mediav1 "github.com/frozenf1sh/closure-desk/server/gen/closuredesk/media/v1"
)

func runMedia(ctx context.Context, args []string) error {
	if len(args) == 0 {
		return errors.New("用法：fblog media upload <file> | list")
	}
	switch args[0] {
	case "upload":
		return runMediaUpload(ctx, args[1:])
	case "list", "ls":
		return runMediaList(ctx, args[1:])
	default:
		return fmt.Errorf("未知 media 子命令 %q（支持 upload | list）", args[0])
	}
}

func runMediaUpload(ctx context.Context, args []string) error {
	fs := flag.NewFlagSet("media upload", flag.ContinueOnError)
	asJSON := fs.Bool("json", false, "以 JSON 格式输出结果")
	if err := parseFlagsFlexible(fs, args); err != nil {
		if errors.Is(err, flag.ErrHelp) {
			return nil
		}
		return err
	}
	if fs.NArg() != 1 {
		return errors.New("用法：fblog media upload <file> [--json]")
	}
	cfg, err := loadConfig()
	if err != nil {
		return err
	}
	if err := requireConfigured(cfg); err != nil {
		return err
	}
	client := newAPIClient(cfg)
	asset, shaHex, err := client.uploadMediaFile(ctx, fs.Arg(0))
	if err != nil {
		return err
	}
	if *asJSON {
		return printJSON(map[string]any{
			"id":           asset.GetId(),
			"filename":     asset.GetFilename(),
			"content_type": asset.GetContentType(),
			"size_bytes":   asset.GetSizeBytes(),
			"sha256":       shaHex,
			"state":        asset.GetState().String(),
		})
	}
	fmt.Fprintf(os.Stdout, "上传成功：\n  ID:   %s\n  File: %s (%s, %d bytes)\n",
		asset.GetId(), asset.GetFilename(), asset.GetContentType(), asset.GetSizeBytes())
	return nil
}

func runMediaList(ctx context.Context, args []string) error {
	fs := flag.NewFlagSet("media list", flag.ContinueOnError)
	limit := fs.Int("limit", 30, "返回条数上限（1-100）")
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
	resp, err := client.media.ListAssets(ctx, connect.NewRequest(&mediav1.ListAssetsRequest{
		Page:  &commonv1.PageRequest{PageSize: int32(*limit)},
		State: mediav1.AssetState_ASSET_STATE_READY,
	}))
	if err != nil {
		return wrapRPCError(err)
	}
	type item struct {
		ID          string `json:"id"`
		Filename    string `json:"filename"`
		ContentType string `json:"content_type"`
		SizeBytes   uint64 `json:"size_bytes"`
		SHA256      string `json:"sha256"`
		CreatedAt   string `json:"created_at"`
	}
	items := make([]item, 0, len(resp.Msg.GetAssets()))
	for _, a := range resp.Msg.GetAssets() {
		items = append(items, item{
			ID:          a.GetId(),
			Filename:    a.GetFilename(),
			ContentType: a.GetContentType(),
			SizeBytes:   a.GetSizeBytes(),
			SHA256:      a.GetSha256Hex(),
			CreatedAt:   a.GetCreatedAt().AsTime().UTC().Format("2006-01-02 15:04Z"),
		})
	}
	if *asJSON {
		return printJSON(map[string]any{"assets": items})
	}
	if len(items) == 0 {
		fmt.Fprintln(os.Stdout, "暂无就绪媒体资产。")
		return nil
	}
	tw := tabwriter.NewWriter(os.Stdout, 0, 2, 2, ' ', 0)
	fmt.Fprintln(tw, "ID\tFILENAME\tTYPE\tSIZE\tCREATED")
	for _, it := range items {
		fmt.Fprintf(tw, "%s\t%s\t%s\t%d\t%s\n", it.ID, it.Filename, it.ContentType, it.SizeBytes, it.CreatedAt)
	}
	return tw.Flush()
}
