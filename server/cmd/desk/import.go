package main

import (
	"context"
	"errors"
	"flag"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"slices"
	"strings"

	"github.com/frozenf1sh/closure-desk/server/internal/media"
	"github.com/frozenf1sh/closure-desk/server/internal/publishing"
	"github.com/frozenf1sh/closure-desk/server/internal/publishing/markdown"
	"github.com/frozenf1sh/closure-desk/server/internal/publishing/postgres"
	"github.com/frozenf1sh/closure-desk/server/migrations"
	"github.com/google/uuid"
)

// importContent 校验或导入目录中的文章原稿，逐篇报告，且不改写现有草稿。
func importContent(ctx context.Context, args []string) error {
	flags := flag.NewFlagSet("import-content", flag.ContinueOnError)
	dir := flags.String("dir", "web/content/posts", "Markdown 原稿目录")
	assetDir := flags.String("assets-dir", "", "旧站附件根目录，默认使用同一前端项目的 public/post-assets")
	only := flags.String("slug", "", "只处理指定 slug")
	dryRun := flags.Bool("dry-run", false, "校验原稿和渲染，不连接或写入数据库")
	if err := flags.Parse(args); err != nil {
		if errors.Is(err, flag.ErrHelp) {
			return nil
		}
		return err
	}
	if flags.NArg() != 0 {
		return errors.New("import-content 只接受选项")
	}
	files, err := os.ReadDir(*dir)
	if err != nil {
		return err
	}
	renderer := markdown.New()
	if *assetDir == "" {
		*assetDir = filepath.Join(*dir, "..", "..", "public", "post-assets")
	}
	var service *publishing.Service
	var assets *media.Service
	if !*dryRun {
		pool, err := connectDatabase(ctx, os.Getenv("DATABASE_URL"))
		if err != nil {
			return err
		}
		defer pool.Close()
		if err := migrations.Check(ctx, pool); err != nil {
			return err
		}
		objects, err := loadObjects()
		if err != nil {
			return err
		}
		assets = mediaService(pool, objects, nil, nil)
		service = publishing.NewService(postgres.NewStore(pool), renderer, nil, nil)
	}

	var failures []error
	matched := false
	for _, file := range files {
		if !file.Type().IsRegular() || filepath.Ext(file.Name()) != ".md" {
			continue
		}
		slug := strings.TrimSuffix(file.Name(), ".md")
		if *only != "" && slug != *only {
			continue
		}
		matched = true
		result, err := importPost(ctx, service, assets, renderer, slug, filepath.Join(*dir, file.Name()), *assetDir)
		if err != nil {
			failures = append(failures, fmt.Errorf("%s：%w", file.Name(), err))
		} else {
			fmt.Printf("%s：%s\n", file.Name(), result)
		}
	}
	if !matched {
		return errors.New("未找到匹配的 Markdown 文件")
	}
	return errors.Join(failures...)
}

// importPost 检查源码和旧附件，保留数据库里已经经过人工编辑的草稿。
func importPost(ctx context.Context, service *publishing.Service, assets *media.Service, renderer publishing.Renderer, slug, sourcePath, assetsDir string) (string, error) {
	f, err := os.Open(sourcePath)
	if err != nil {
		return "", err
	}
	defer f.Close()
	data, err := io.ReadAll(io.LimitReader(f, publishing.MaxSourceBytes+1))
	if err != nil {
		return "", err
	}
	source := string(data)

	specs := map[string]media.Spec{}
	var root *os.Root
	defer func() {
		if root != nil {
			root.Close()
		}
	}()
	resolve := func(name string) (string, error) {
		if _, seen := specs[name]; !seen {
			if len(specs) == 100 {
				return "", fmt.Errorf("%w：附件数量超出上限", publishing.ErrInvalid)
			}
			if root == nil {
				base, err := os.OpenRoot(assetsDir)
				if err != nil {
					return "", err
				}
				defer base.Close()
				root, err = base.OpenRoot(slug)
				if err != nil {
					return "", err
				}
			}
			spec, err := inspectAttachment(root, name)
			if err != nil {
				return "", fmt.Errorf("附件 %s：%w", name, err)
			}
			specs[name] = spec
		}
		return "/media/import-check", nil
	}
	if err := publishing.ValidateImport(renderer, slug, source, resolve); err != nil {
		return "", err
	}
	if service == nil {
		return "校验通过", nil
	}
	existing, err := service.DraftBySlug(ctx, slug)
	if err == nil {
		return checkImportedDraft(ctx, assets, existing, source, specs)
	}
	if !errors.Is(err, publishing.ErrNotFound) {
		return "", err
	}
	if len(specs) > 0 && assets == nil {
		return "", fmt.Errorf("%w：导入附件需要 R2 配置", publishing.ErrAttachment)
	}

	order := make([]string, 0, len(specs))
	for name := range specs {
		order = append(order, name)
	}
	slices.Sort(order)
	bindings := make([]publishing.Attachment, 0, len(order))
	for _, name := range order {
		asset, err := importAttachment(ctx, assets, root, slug, name, specs[name])
		if err != nil {
			return "", fmt.Errorf("附件 %s：%w", name, err)
		}
		bindings = append(bindings, publishing.Attachment{Path: name, AssetID: asset.ID})
	}
	_, err = service.Mutate(ctx, publishing.Edit{
		Action: publishing.Create, Actor: "desk:import-content",
		RequestID: uuid.NewString(), Slug: slug, Source: source, Attachments: bindings,
	})
	if err == nil {
		return "已导入草稿", nil
	}
	if !errors.Is(err, publishing.ErrExists) {
		return "", err
	}
	existing, err = service.DraftBySlug(ctx, slug)
	if errors.Is(err, publishing.ErrNotFound) {
		return "", fmt.Errorf("%w：slug 已由删除墓碑占用", publishing.ErrExists)
	}
	if err != nil {
		return "", err
	}
	return checkImportedDraft(ctx, assets, existing, source, specs)
}

// checkImportedDraft 比较原稿和各路径的原始摘要，发现差异时保留数据库版本。
func checkImportedDraft(ctx context.Context, assets *media.Service, existing publishing.EditorialPost, source string, specs map[string]media.Spec) (string, error) {
	conflict := fmt.Errorf("%w：数据库草稿或附件与原始文件不同", publishing.ErrConflict)
	if existing.Source != source || len(existing.Attachments) != len(specs) {
		return "", conflict
	}
	if len(specs) > 0 && assets == nil {
		return "", fmt.Errorf("%w：核对附件需要 R2 配置", publishing.ErrAttachment)
	}
	for _, attachment := range existing.Attachments {
		spec, ok := specs[attachment.Path]
		if !ok {
			return "", conflict
		}
		asset, err := assets.Get(ctx, attachment.AssetID)
		if err != nil {
			return "", err
		}
		if asset.State != media.Ready || asset.SHA256 != spec.SHA256 || asset.Size != spec.Size {
			return "", conflict
		}
	}
	return "已存在相同草稿", nil
}

// inspectAttachment 使用受限根目录打开附件并验证原始字节。
func inspectAttachment(root *os.Root, name string) (media.Spec, error) {
	f, err := root.Open(filepath.FromSlash(name))
	if err != nil {
		return media.Spec{}, err
	}
	defer f.Close()
	info, err := f.Stat()
	if err != nil {
		return media.Spec{}, err
	}
	if !info.Mode().IsRegular() {
		return media.Spec{}, errors.New("附件需要是普通文件")
	}
	return media.InspectImport(filepath.Base(name), f)
}

// importAttachment 重新受控打开附件，上传确认通过摘要检测导入中的文件变更。
func importAttachment(ctx context.Context, assets *media.Service, root *os.Root, slug, name string, spec media.Spec) (media.Asset, error) {
	f, err := root.Open(filepath.FromSlash(name))
	if err != nil {
		return media.Asset{}, err
	}
	defer f.Close()
	return assets.Import(ctx, slug+"/"+name, spec, f)
}
