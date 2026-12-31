package main

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"flag"
	"fmt"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"text/tabwriter"
	"time"

	"connectrpc.com/connect"
	commonv1 "github.com/frozenf1sh/closure-desk/server/gen/closuredesk/common/v1"
	publishingv1 "github.com/frozenf1sh/closure-desk/server/gen/closuredesk/publishing/v1"
	"github.com/google/uuid"
)

func runPost(ctx context.Context, args []string) error {
	if len(args) == 0 {
		return errors.New("用法：fblog post new | list | view | pull | push | preview | publish | unpublish")
	}
	switch args[0] {
	case "new":
		return runPostNew(args[1:])
	case "list", "ls":
		return runPostList(ctx, args[1:])
	case "view", "get":
		return runPostView(ctx, args[1:])
	case "pull":
		return runPostPull(ctx, args[1:])
	case "push":
		return runPostPush(ctx, args[1:])
	case "preview":
		return runPostPreview(ctx, args[1:])
	case "publish":
		return runPostPublish(ctx, args[1:])
	case "unpublish":
		return runPostUnpublish(ctx, args[1:])
	default:
		return fmt.Errorf("未知 post 子命令 %q（支持 new | list | view | pull | push | preview | publish | unpublish）", args[0])
	}
}

func runPostNew(args []string) error {
	fs := flag.NewFlagSet("post new", flag.ContinueOnError)
	title := fs.String("title", "", "文章标题")
	desc := fs.String("description", "", "文章摘要")
	tagsRaw := fs.String("tags", "", "逗号分隔的标签（如 后端,PostgreSQL）")
	date := fs.String("date", time.Now().Format("2006-01-02"), "展示日期（YYYY-MM-DD）")
	outDir := fs.String("dir", "", "输出目录（默认 <vault>/posts/<slug>）")
	asJSON := fs.Bool("json", false, "以 JSON 格式输出结果")
	if err := parseFlagsFlexible(fs, args); err != nil {
		if errors.Is(err, flag.ErrHelp) {
			return nil
		}
		return err
	}
	if fs.NArg() != 1 {
		return errors.New("用法：fblog post new <slug> [--title ...] [--description ...] [--tags a,b]")
	}
	slug := strings.ToLower(strings.TrimSpace(fs.Arg(0)))
	if !slugPattern.MatchString(slug) || len(slug) > 120 {
		return fmt.Errorf("slug %q 不合法（仅允许小写字母、数字和连字符）", slug)
	}
	if !dateYYYYMMDDRe.MatchString(*date) {
		return fmt.Errorf("日期 %q 格式无效，应为 YYYY-MM-DD", *date)
	}
	cfg, err := loadConfig()
	if err != nil {
		return err
	}
	targetDir := strings.TrimSpace(*outDir)
	if targetDir == "" {
		targetDir = filepath.Join(cfg.VaultDir, "posts", slug)
	} else {
		targetDir, err = expandHome(targetDir)
		if err != nil {
			return err
		}
	}
	mdPath := filepath.Join(targetDir, "index.md")
	if _, err := os.Stat(mdPath); err == nil {
		return fmt.Errorf("文章文件已存在：%s", mdPath)
	}
	if err := os.MkdirAll(targetDir, 0o755); err != nil {
		return err
	}

	postTitle := strings.TrimSpace(*title)
	if postTitle == "" {
		postTitle = slug
	}
	postDesc := strings.TrimSpace(*desc)
	if postDesc == "" {
		postDesc = "待补充摘要。"
	}
	var tags []string
	for _, t := range strings.Split(*tagsRaw, ",") {
		if s := strings.TrimSpace(t); s != "" {
			tags = append(tags, s)
		}
	}
	tagsYAML := "[]"
	if len(tags) > 0 {
		tagsYAML = "[" + strings.Join(tags, ", ") + "]"
	}

	content := fmt.Sprintf("---\ntitle: %s\ndate: %s\ndescription: %s\ntags: %s\n---\n\n## 背景\n\n待补充。\n",
		yamlScalar(postTitle), *date, yamlScalar(postDesc), tagsYAML)
	if err := os.WriteFile(mdPath, []byte(content), 0o644); err != nil {
		return err
	}
	if *asJSON {
		return printJSON(map[string]any{
			"slug": slug,
			"path": mdPath,
		})
	}
	fmt.Fprintf(os.Stdout, "已创建本地文章模板：%s\n", mdPath)
	return nil
}

func yamlScalar(v string) string {
	if strings.ContainsAny(v, ":#[]{}&*!|>'\"%@`\n") {
		escaped := strings.ReplaceAll(v, `"`, `\"`)
		return `"` + escaped + `"`
	}
	return v
}

type postListItem struct {
	ID          string   `json:"id"`
	Slug        string   `json:"slug"`
	Title       string   `json:"title"`
	Status      string   `json:"status"` // "published" | "modified" | "draft"
	Date        string   `json:"date,omitempty"`
	Tags        []string `json:"tags,omitempty"`
	Description string   `json:"description,omitempty"`
	WordCount   uint32   `json:"word_count,omitempty"`
	Etag        string   `json:"etag"`
	UpdatedAt   string   `json:"updated_at"`
}

func runPostList(ctx context.Context, args []string) error {
	fs := flag.NewFlagSet("post list", flag.ContinueOnError)
	statusFilter := fs.String("status", "all", "按状态过滤：all | published | draft | modified")
	query := fs.String("query", "", "关键词过滤（匹配 slug/标题/描述/标签）")
	tag := fs.String("tag", "", "按标签精确过滤（仅匹配已发布或带该标签的文章）")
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

	editorial, err := client.listAllEditorial(ctx)
	if err != nil {
		return err
	}
	public, err := client.listAllPublic(ctx, "", "")
	if err != nil {
		return err
	}
	pubByID := make(map[string]*publishingv1.PostSummary, len(public))
	for _, p := range public {
		pubByID[p.GetId()] = p
	}

	kw := strings.ToLower(strings.TrimSpace(*query))
	wantTag := strings.TrimSpace(*tag)
	wantStatus := strings.ToLower(strings.TrimSpace(*statusFilter))

	items := make([]postListItem, 0, len(editorial))
	for _, e := range editorial {
		st := editorialStatus(e)
		if wantStatus != "" && wantStatus != "all" && st != wantStatus {
			continue
		}
		item := postListItem{
			ID:        e.GetId(),
			Slug:      e.GetDraftLink().GetSlug(),
			Title:     e.GetDraftLink().GetTitle(),
			Status:    st,
			Etag:      e.GetEtag(),
			UpdatedAt: e.GetUpdatedAt().AsTime().UTC().Format("2006-01-02 15:04Z"),
		}
		if pub, ok := pubByID[e.GetId()]; ok {
			item.Date = pub.GetDate()
			item.Tags = pub.GetTags()
			item.Description = pub.GetDescription()
			item.WordCount = pub.GetWordCount()
		}
		if wantTag != "" && !slices.Contains(item.Tags, wantTag) {
			continue
		}
		if kw != "" {
			haystack := strings.ToLower(item.Slug + " " + item.Title + " " + item.Description + " " + strings.Join(item.Tags, " "))
			if !strings.Contains(haystack, kw) {
				continue
			}
		}
		items = append(items, item)
	}

	if *asJSON {
		return printJSON(map[string]any{"posts": items, "total": len(items)})
	}
	if len(items) == 0 {
		fmt.Fprintln(os.Stdout, "没有匹配的文章。")
		return nil
	}
	tw := tabwriter.NewWriter(os.Stdout, 0, 2, 2, ' ', 0)
	fmt.Fprintln(tw, "SLUG\tSTATUS\tDATE\tTAGS\tTITLE")
	for _, it := range items {
		dateStr := it.Date
		if dateStr == "" {
			dateStr = "-"
		}
		tagStr := strings.Join(it.Tags, ",")
		if tagStr == "" {
			tagStr = "-"
		}
		fmt.Fprintf(tw, "%s\t%s\t%s\t%s\t%s\n", it.Slug, it.Status, dateStr, tagStr, it.Title)
	}
	return tw.Flush()
}

func editorialStatus(e *publishingv1.EditorialSummary) string {
	if e.GetLiveRevision() == "" {
		return "draft"
	}
	if e.GetLiveRevision() != e.GetDraftRevision() {
		return "modified"
	}
	return "published"
}

func runPostView(ctx context.Context, args []string) error {
	fs := flag.NewFlagSet("post view", flag.ContinueOnError)
	live := fs.Bool("live", false, "读取线上已发布源码（默认读取最新草稿）")
	raw := fs.Bool("raw", false, "仅输出 Markdown 原文")
	asJSON := fs.Bool("json", false, "以 JSON 格式输出结果")
	if err := parseFlagsFlexible(fs, args); err != nil {
		if errors.Is(err, flag.ErrHelp) {
			return nil
		}
		return err
	}
	if fs.NArg() != 1 {
		return errors.New("用法：fblog post view <slug> [--live] [--raw] [--json]")
	}
	slug := strings.TrimSpace(fs.Arg(0))
	cfg, err := loadConfig()
	if err != nil {
		return err
	}
	if err := requireConfigured(cfg); err != nil {
		return err
	}
	client := newAPIClient(cfg)

	if *live {
		resp, err := client.publishing.GetPostSource(ctx, connect.NewRequest(&publishingv1.GetPostSourceRequest{Slug: slug}))
		if err != nil {
			return wrapRPCError(err)
		}
		if *raw {
			fmt.Fprint(os.Stdout, resp.Msg.GetSourceMarkdown())
			return nil
		}
		if *asJSON {
			return printJSON(map[string]any{
				"slug":            slug,
				"snapshot_id":     resp.Msg.GetSnapshotId(),
				"source_markdown": resp.Msg.GetSourceMarkdown(),
			})
		}
		fmt.Fprint(os.Stdout, resp.Msg.GetSourceMarkdown())
		return nil
	}

	summary, err := client.findEditorialBySlug(ctx, slug)
	if err != nil {
		return err
	}
	if summary == nil {
		return fmt.Errorf("未找到 slug 为 %q 的文章", slug)
	}
	resp, err := client.editorial.GetEditorialPost(ctx, connect.NewRequest(&publishingv1.GetEditorialPostRequest{Id: summary.GetId()}))
	if err != nil {
		return wrapRPCError(err)
	}
	post := resp.Msg.GetPost()
	if *raw {
		fmt.Fprint(os.Stdout, post.GetDraft().GetSourceMarkdown())
		return nil
	}
	if *asJSON {
		atts := make([]map[string]string, 0, len(post.GetDraft().GetAttachments()))
		for _, a := range post.GetDraft().GetAttachments() {
			atts = append(atts, map[string]string{"path": a.GetPath(), "asset_id": a.GetAssetId()})
		}
		return printJSON(map[string]any{
			"id":              post.GetSummary().GetId(),
			"slug":            post.GetSummary().GetDraftLink().GetSlug(),
			"title":           post.GetSummary().GetDraftLink().GetTitle(),
			"status":          editorialStatus(post.GetSummary()),
			"etag":            post.GetSummary().GetEtag(),
			"draft_revision":  post.GetSummary().GetDraftRevision(),
			"live_revision":   post.GetSummary().GetLiveRevision(),
			"attachments":     atts,
			"source_markdown": post.GetDraft().GetSourceMarkdown(),
		})
	}
	fmt.Fprintf(os.Stdout, "# %s (%s)\nStatus: %s | ETag: %s | Attachments: %d\n\n%s",
		post.GetSummary().GetDraftLink().GetTitle(),
		slug,
		editorialStatus(post.GetSummary()),
		post.GetSummary().GetEtag(),
		len(post.GetDraft().GetAttachments()),
		post.GetDraft().GetSourceMarkdown(),
	)
	return nil
}

func runPostPull(ctx context.Context, args []string) error {
	fs := flag.NewFlagSet("post pull", flag.ContinueOnError)
	outDir := fs.String("out", "", "输出目录（默认 <vault>/posts/<slug>）")
	obsidian := fs.Bool("obsidian", true, "拉取时将站点 ::: 提示块与 /articles/ 链接转为 Obsidian 原生语法")
	asJSON := fs.Bool("json", false, "以 JSON 格式输出结果")
	if err := parseFlagsFlexible(fs, args); err != nil {
		if errors.Is(err, flag.ErrHelp) {
			return nil
		}
		return err
	}
	if fs.NArg() != 1 {
		return errors.New("用法：fblog post pull <slug> [--out dir] [--json]")
	}
	slug := strings.TrimSpace(fs.Arg(0))
	cfg, err := loadConfig()
	if err != nil {
		return err
	}
	if err := requireConfigured(cfg); err != nil {
		return err
	}
	client := newAPIClient(cfg)

	summary, err := client.findEditorialBySlug(ctx, slug)
	if err != nil {
		return err
	}
	if summary == nil {
		return fmt.Errorf("未找到 slug 为 %q 的文章", slug)
	}
	resp, err := client.editorial.GetEditorialPost(ctx, connect.NewRequest(&publishingv1.GetEditorialPostRequest{Id: summary.GetId()}))
	if err != nil {
		return wrapRPCError(err)
	}
	post := resp.Msg.GetPost()

	targetDir := strings.TrimSpace(*outDir)
	if targetDir == "" {
		targetDir = filepath.Join(cfg.VaultDir, "posts", slug)
	} else {
		targetDir, err = expandHome(targetDir)
		if err != nil {
			return err
		}
	}
	if err := os.MkdirAll(targetDir, 0o755); err != nil {
		return err
	}
	mdPath := filepath.Join(targetDir, "index.md")
	localContent := post.GetDraft().GetSourceMarkdown()
	if *obsidian {
		localContent = convertSiteToObsidianMarkdown(localContent)
	}
	if err := os.WriteFile(mdPath, []byte(localContent), 0o644); err != nil {
		return err
	}

	st, _, _ := loadPostState(mdPath)
	st.PostID = post.GetSummary().GetId()
	st.Slug = slug
	st.Etag = post.GetSummary().GetEtag()
	if st.Assets == nil {
		st.Assets = map[string]AssetCache{}
	}

	downloadedImages := 0
	for _, a := range post.GetDraft().GetAttachments() {
		relPath, err := normalizeAttachmentPath(a.GetPath())
		if err != nil {
			return fmt.Errorf("远端附件路径无效 %q：%w", a.GetPath(), err)
		}
		destPath := filepath.Join(targetDir, filepath.FromSlash(relPath))
		cached := st.Assets[relPath]
		needDownload := true
		if cached.AssetID == a.GetAssetId() && cached.SHA256 != "" {
			if existingBytes, err := os.ReadFile(destPath); err == nil {
				sum := sha256.Sum256(existingBytes)
				if hex.EncodeToString(sum[:]) == cached.SHA256 {
					needDownload = false
				}
			}
		}
		if needDownload {
			data, err := client.downloadPrivateMedia(ctx, a.GetAssetId())
			if err != nil {
				return fmt.Errorf("拉取附件 %s 失败：%w", relPath, err)
			}
			if err := os.MkdirAll(filepath.Dir(destPath), 0o755); err != nil {
				return err
			}
			if err := os.WriteFile(destPath, data, 0o644); err != nil {
				return err
			}
			sum := sha256.Sum256(data)
			st.Assets[relPath] = AssetCache{
				AssetID: a.GetAssetId(),
				SHA256:  hex.EncodeToString(sum[:]),
			}
			downloadedImages++
		}
	}
	if err := savePostState(mdPath, st); err != nil {
		return err
	}
	if *asJSON {
		return printJSON(map[string]any{
			"id":                st.PostID,
			"slug":              slug,
			"etag":              st.Etag,
			"status":            editorialStatus(post.GetSummary()),
			"path":              mdPath,
			"attachments_total": len(post.GetDraft().GetAttachments()),
			"downloaded_images": downloadedImages,
		})
	}
	fmt.Fprintf(os.Stdout, "已拉取文章到：%s\n  Slug:   %s\n  Status: %s\n  ETag:   %s\n  Images: 共 %d 张（本次下载 %d 张）\n",
		mdPath, slug, editorialStatus(post.GetSummary()), st.Etag, len(post.GetDraft().GetAttachments()), downloadedImages)
	return nil
}

func runPostPush(ctx context.Context, args []string) error {
	fs := flag.NewFlagSet("post push", flag.ContinueOnError)
	explicitSlug := fs.String("slug", "", "显式指定 slug（默认自动从状态/front matter/目录名推断）")
	publish := fs.Bool("publish", false, "推送草稿后立即发布上线（默认仅保存草稿）")
	force := fs.Bool("force", false, "忽略本地与远端 etag 差异，强制覆盖远端草稿")
	obsidian := fs.Bool("obsidian", true, "推送前在内存中转换 Obsidian 嵌图与 callout 语法（不改动本地原文件）")
	asJSON := fs.Bool("json", false, "以 JSON 格式输出结果")
	if err := parseFlagsFlexible(fs, args); err != nil {
		if errors.Is(err, flag.ErrHelp) {
			return nil
		}
		return err
	}
	if fs.NArg() != 1 {
		return errors.New("用法：fblog post push <file.md|dir> [--slug slug] [--publish] [--force] [--json]")
	}

	mdPath, err := resolvePostMarkdownPath(fs.Arg(0))
	if err != nil {
		return err
	}
	rawBytes, err := os.ReadFile(mdPath)
	if err != nil {
		return fmt.Errorf("读取文章文件 %s 失败：%w", mdPath, err)
	}
	rawSource := string(rawBytes)

	meta, err := parseFrontMatter(rawSource)
	if err != nil {
		return err
	}
	state, hasState, err := loadPostState(mdPath)
	if err != nil {
		return fmt.Errorf("读取同步状态失败：%w", err)
	}
	slug, err := inferSlug(*explicitSlug, state.Slug, meta.Slug, mdPath)
	if err != nil {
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

	// 1. 拉取远端文章列表，用于查重、冲突检查，以及把 Obsidian 站内互链 [[slug]] 自动映射为 /articles/<slug>/。
	allEditorial, err := client.listAllEditorial(ctx)
	if err != nil {
		return err
	}
	knownPosts := make(map[string]string, len(allEditorial)+1)
	var foundBySlug *publishingv1.EditorialSummary
	for _, item := range allEditorial {
		itemSlug := item.GetDraftLink().GetSlug()
		if itemSlug != "" {
			knownPosts[itemSlug] = item.GetDraftLink().GetTitle()
			if itemSlug == slug {
				foundBySlug = item
			}
		}
	}
	knownPosts[slug] = meta.Title

	source := rawSource
	var linkWarnings []string
	if *obsidian {
		source, linkWarnings = convertObsidianMarkdownWithLinks(rawSource, knownPosts)
	}

	var remoteSummary *publishingv1.EditorialSummary
	var remoteAttachments map[string]string
	targetID := state.PostID
	if targetID == "" && foundBySlug != nil {
		targetID = foundBySlug.GetId()
	}
	if targetID != "" {
		resp, getErr := client.editorial.GetEditorialPost(ctx, connect.NewRequest(&publishingv1.GetEditorialPostRequest{Id: targetID}))
		if getErr == nil {
			remoteSummary = resp.Msg.GetPost().GetSummary()
			remoteAttachments = map[string]string{}
			for _, a := range resp.Msg.GetPost().GetDraft().GetAttachments() {
				remoteAttachments[a.GetPath()] = a.GetAssetId()
			}
		} else if connect.CodeOf(getErr) != connect.CodeNotFound {
			return wrapRPCError(getErr)
		}
	}
	if remoteSummary == nil && foundBySlug != nil && foundBySlug.GetId() != targetID {
		resp, err := client.editorial.GetEditorialPost(ctx, connect.NewRequest(&publishingv1.GetEditorialPostRequest{Id: foundBySlug.GetId()}))
		if err != nil {
			return wrapRPCError(err)
		}
		remoteSummary = resp.Msg.GetPost().GetSummary()
		remoteAttachments = map[string]string{}
		for _, a := range resp.Msg.GetPost().GetDraft().GetAttachments() {
			remoteAttachments[a.GetPath()] = a.GetAssetId()
		}
	}

	if remoteSummary != nil && !*force {
		if !hasState || state.Etag == "" {
			return fmt.Errorf("远端已存在文章 %q（etag=%s），但本地无同步记录；请先执行 fblog post pull %s 核对，或加 --force 覆盖",
				slug, remoteSummary.GetEtag(), slug)
		}
		if state.Etag != remoteSummary.GetEtag() {
			return fmt.Errorf("检测到版本冲突：本地同步 etag=%s，远端最新 etag=%s（可能已在网页后台修改）。请先 fblog post pull %s 合并，或加 --force 覆盖",
				state.Etag, remoteSummary.GetEtag(), slug)
		}
	}

	// 2. 扫描本地相对图片并自动上传/复用 R2 媒体资产。
	relImages, err := extractRelativeImages(source)
	if err != nil {
		return err
	}
	postDir := filepath.Dir(mdPath)
	attachments := make([]*publishingv1.Attachment, 0, len(relImages))
	uploadedCount := 0
	for _, relPath := range relImages {
		localPath := filepath.Join(postDir, filepath.FromSlash(relPath))
		fileBytes, err := os.ReadFile(localPath)
		if err != nil {
			// 若本地无此文件，但远端草稿已绑定该路径，保留远端绑定以支持纯文本修订。
			if existingID := remoteAttachments[relPath]; existingID != "" {
				attachments = append(attachments, &publishingv1.Attachment{Path: relPath, AssetId: existingID})
				continue
			}
			return fmt.Errorf("文章引用了本地图片 %q，但未找到文件 %s", relPath, localPath)
		}
		sum := sha256.Sum256(fileBytes)
		shaHex := hex.EncodeToString(sum[:])

		if cached, ok := state.Assets[relPath]; ok && cached.AssetID != "" && cached.SHA256 == shaHex {
			attachments = append(attachments, &publishingv1.Attachment{Path: relPath, AssetId: cached.AssetID})
			continue
		}
		asset, _, err := client.uploadMediaFile(ctx, localPath)
		if err != nil {
			return fmt.Errorf("上传图片 %s 失败：%w", relPath, err)
		}
		uploadedCount++
		state.Assets[relPath] = AssetCache{AssetID: asset.GetId(), SHA256: shaHex}
		attachments = append(attachments, &publishingv1.Attachment{Path: relPath, AssetId: asset.GetId()})
	}

	// 3. 创建或更新草稿。
	draft := &publishingv1.PostDraft{
		SourceMarkdown: source,
		Attachments:    attachments,
	}
	var (
		action  string
		saved   *publishingv1.EditorialSummary
		postID  string
		newEtag string
	)
	if remoteSummary == nil {
		action = "created"
		resp, err := client.editorial.CreatePost(ctx, connect.NewRequest(&publishingv1.CreatePostRequest{
			Mutation: &commonv1.Mutation{RequestId: uuid.NewString()},
			Slug:     slug,
			Draft:    draft,
		}))
		if err != nil {
			return wrapRPCError(err)
		}
		saved = resp.Msg.GetPost().GetSummary()
	} else {
		action = "updated"
		resp, err := client.editorial.UpdatePostDraft(ctx, connect.NewRequest(&publishingv1.UpdatePostDraftRequest{
			Mutation: &commonv1.Mutation{
				RequestId:    uuid.NewString(),
				ExpectedEtag: remoteSummary.GetEtag(),
			},
			Id:    remoteSummary.GetId(),
			Draft: draft,
		}))
		if err != nil {
			return wrapRPCError(err)
		}
		saved = resp.Msg.GetPost().GetSummary()
	}
	postID = saved.GetId()
	newEtag = saved.GetEtag()

	// 4. 自动调用 PreviewPostDraft 验证服务端渲染与 front matter。
	previewResp, err := client.editorial.PreviewPostDraft(ctx, connect.NewRequest(&publishingv1.PreviewPostDraftRequest{
		Id:           postID,
		ExpectedEtag: newEtag,
	}))
	if err != nil {
		// 即使预览失败，也要先保存最新 etag，方便修复后直接再次 push。
		state.PostID = postID
		state.Slug = slug
		state.Etag = newEtag
		_ = savePostState(mdPath, state)
		return fmt.Errorf("草稿已保存（etag=%s），但服务端渲染校验失败：%w", newEtag, wrapRPCError(err))
	}

	// 5. 若显式传入 --publish，则执行正式发布。
	published := false
	if *publish {
		pubResp, err := client.editorial.PublishPost(ctx, connect.NewRequest(&publishingv1.PublishPostRequest{
			Mutation: &commonv1.Mutation{
				RequestId:    uuid.NewString(),
				ExpectedEtag: newEtag,
			},
			Id: postID,
		}))
		if err != nil {
			state.PostID = postID
			state.Slug = slug
			state.Etag = newEtag
			_ = savePostState(mdPath, state)
			return fmt.Errorf("草稿已保存，但发布失败：%w", wrapRPCError(err))
		}
		saved = pubResp.Msg.GetPost()
		newEtag = saved.GetEtag()
		published = true
	}

	state.PostID = postID
	state.Slug = slug
	state.Etag = newEtag
	if err := savePostState(mdPath, state); err != nil {
		return fmt.Errorf("文章已推送，但写入本地状态文件失败：%w", err)
	}

	adminURL := strings.TrimSuffix(cfg.SiteURL, "/") + "/admin/"
	publicURL := strings.TrimSuffix(cfg.SiteURL, "/") + "/articles/" + slug + "/"
	if *asJSON {
		return printJSON(map[string]any{
			"action":          action,
			"id":              postID,
			"slug":            slug,
			"title":           meta.Title,
			"tags":            meta.Tags,
			"status":          editorialStatus(saved),
			"etag":            newEtag,
			"published":       published,
			"uploaded_images": uploadedCount,
			"headings_count":  len(previewResp.Msg.GetHeadings()),
			"link_warnings":   linkWarnings,
			"admin_url":       adminURL,
			"public_url":      publicURL,
		})
	}
	fmt.Fprintf(os.Stdout, "推送成功（%s）！\n", action)
	fmt.Fprintf(os.Stdout, "  Title:   %s\n", meta.Title)
	fmt.Fprintf(os.Stdout, "  Slug:    %s\n", slug)
	fmt.Fprintf(os.Stdout, "  Status:  %s (etag=%s)\n", editorialStatus(saved), newEtag)
	fmt.Fprintf(os.Stdout, "  Preview: 渲染校验通过（%d 个目录标题，新上传图片 %d 张）\n", len(previewResp.Msg.GetHeadings()), uploadedCount)
	if len(linkWarnings) > 0 {
		fmt.Fprintf(os.Stdout, "  警告：发现未映射到站内文章的 Obsidian 双链：%s\n", strings.Join(linkWarnings, ", "))
	}
	if published {
		fmt.Fprintf(os.Stdout, "  Live:    %s\n", publicURL)
	} else {
		fmt.Fprintf(os.Stdout, "  Admin:   %s\n", adminURL)
		fmt.Fprintf(os.Stdout, "  提示：当前为草稿状态，确认无误后执行 fblog post publish %s 正式发布。\n", slug)
	}
	return nil
}

func resolvePostMarkdownPath(input string) (string, error) {
	expanded, err := expandHome(strings.TrimSpace(input))
	if err != nil {
		return "", err
	}
	info, err := os.Stat(expanded)
	if err != nil {
		return "", fmt.Errorf("无法访问路径 %s：%w", expanded, err)
	}
	if !info.IsDir() {
		return filepath.Abs(expanded)
	}
	indexPath := filepath.Join(expanded, "index.md")
	if _, err := os.Stat(indexPath); err == nil {
		return filepath.Abs(indexPath)
	}
	// 如果目录里只有一个 .md 文件，自动使用它。
	entries, err := os.ReadDir(expanded)
	if err != nil {
		return "", err
	}
	var mds []string
	for _, e := range entries {
		if !e.IsDir() && strings.HasSuffix(strings.ToLower(e.Name()), ".md") {
			mds = append(mds, filepath.Join(expanded, e.Name()))
		}
	}
	if len(mds) == 1 {
		return filepath.Abs(mds[0])
	}
	return "", fmt.Errorf("目录 %s 中未找到 index.md，请明确指定 Markdown 文件路径", expanded)
}

func runPostPreview(ctx context.Context, args []string) error {
	fs := flag.NewFlagSet("post preview", flag.ContinueOnError)
	asJSON := fs.Bool("json", false, "以 JSON 格式输出结果")
	if err := parseFlagsFlexible(fs, args); err != nil {
		if errors.Is(err, flag.ErrHelp) {
			return nil
		}
		return err
	}
	if fs.NArg() != 1 {
		return errors.New("用法：fblog post preview <slug> [--json]")
	}
	slug := strings.TrimSpace(fs.Arg(0))
	cfg, err := loadConfig()
	if err != nil {
		return err
	}
	if err := requireConfigured(cfg); err != nil {
		return err
	}
	client := newAPIClient(cfg)
	summary, err := client.findEditorialBySlug(ctx, slug)
	if err != nil {
		return err
	}
	if summary == nil {
		return fmt.Errorf("未找到 slug 为 %q 的文章", slug)
	}
	resp, err := client.editorial.PreviewPostDraft(ctx, connect.NewRequest(&publishingv1.PreviewPostDraftRequest{
		Id:           summary.GetId(),
		ExpectedEtag: summary.GetEtag(),
	}))
	if err != nil {
		return wrapRPCError(err)
	}
	type headingItem struct {
		ID    string `json:"id"`
		Label string `json:"label"`
		Level uint32 `json:"level"`
	}
	headings := make([]headingItem, 0, len(resp.Msg.GetHeadings()))
	for _, h := range resp.Msg.GetHeadings() {
		headings = append(headings, headingItem{ID: h.GetId(), Label: h.GetLabel(), Level: h.GetLevel()})
	}
	if *asJSON {
		return printJSON(map[string]any{
			"slug":           slug,
			"etag":           summary.GetEtag(),
			"draft_revision": resp.Msg.GetDraftRevision(),
			"headings":       headings,
			"html_bytes":     len(resp.Msg.GetHtml()),
		})
	}
	fmt.Fprintf(os.Stdout, "渲染校验通过：%s（HTML %d 字节，%d 个标题）\n", slug, len(resp.Msg.GetHtml()), len(headings))
	for _, h := range headings {
		fmt.Fprintf(os.Stdout, "%s- %s (#%s)\n", strings.Repeat("  ", int(max(1, h.Level)-1)), h.Label, h.ID)
	}
	return nil
}

func runPostPublish(ctx context.Context, args []string) error {
	return runPostTransition(ctx, args, true)
}

func runPostUnpublish(ctx context.Context, args []string) error {
	return runPostTransition(ctx, args, false)
}

func runPostTransition(ctx context.Context, args []string, publish bool) error {
	cmdName := "post publish"
	if !publish {
		cmdName = "post unpublish"
	}
	fs := flag.NewFlagSet(cmdName, flag.ContinueOnError)
	asJSON := fs.Bool("json", false, "以 JSON 格式输出结果")
	if err := parseFlagsFlexible(fs, args); err != nil {
		if errors.Is(err, flag.ErrHelp) {
			return nil
		}
		return err
	}
	if fs.NArg() != 1 {
		return fmt.Errorf("用法：fblog %s <slug> [--json]", cmdName)
	}
	slug := strings.TrimSpace(fs.Arg(0))
	cfg, err := loadConfig()
	if err != nil {
		return err
	}
	if err := requireConfigured(cfg); err != nil {
		return err
	}
	client := newAPIClient(cfg)
	summary, err := client.findEditorialBySlug(ctx, slug)
	if err != nil {
		return err
	}
	if summary == nil {
		return fmt.Errorf("未找到 slug 为 %q 的文章", slug)
	}

	var updated *publishingv1.EditorialSummary
	mut := &commonv1.Mutation{RequestId: uuid.NewString(), ExpectedEtag: summary.GetEtag()}
	if publish {
		resp, err := client.editorial.PublishPost(ctx, connect.NewRequest(&publishingv1.PublishPostRequest{
			Mutation: mut,
			Id:       summary.GetId(),
		}))
		if err != nil {
			return wrapRPCError(err)
		}
		updated = resp.Msg.GetPost()
	} else {
		resp, err := client.editorial.UnpublishPost(ctx, connect.NewRequest(&publishingv1.UnpublishPostRequest{
			Mutation: mut,
			Id:       summary.GetId(),
		}))
		if err != nil {
			return wrapRPCError(err)
		}
		updated = resp.Msg.GetPost()
	}

	// 若默认 vault 目录存在对应文章的同步状态，顺手刷新其 etag，避免下次 push 误报冲突。
	defaultMD := filepath.Join(cfg.VaultDir, "posts", slug, "index.md")
	if st, ok, err := loadPostState(defaultMD); err == nil && ok && st.Slug == slug {
		st.PostID = updated.GetId()
		st.Etag = updated.GetEtag()
		_ = savePostState(defaultMD, st)
	}

	publicURL := strings.TrimSuffix(cfg.SiteURL, "/") + "/articles/" + slug + "/"
	if *asJSON {
		return printJSON(map[string]any{
			"id":         updated.GetId(),
			"slug":       slug,
			"status":     editorialStatus(updated),
			"etag":       updated.GetEtag(),
			"public_url": publicURL,
		})
	}
	if publish {
		fmt.Fprintf(os.Stdout, "已发布上线：%s\n  URL:  %s\n  ETag: %s\n", slug, publicURL, updated.GetEtag())
	} else {
		fmt.Fprintf(os.Stdout, "已撤回为草稿：%s（草稿内容已保留）\n  ETag: %s\n", slug, updated.GetEtag())
	}
	return nil
}
