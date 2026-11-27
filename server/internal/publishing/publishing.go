// Package publishing 定义文章草稿、发布快照和公开查询的业务规则。
package publishing

import (
	"context"
	"errors"
	"fmt"
	"regexp"
	"strconv"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/frozenf1sh/closure-desk/server/internal/mutation"
	"github.com/google/uuid"
)

// MaxSourceBytes 限定单篇 Markdown 原稿的字节数。
const MaxSourceBytes = 512 << 10

var (
	ErrInvalid      = errors.New("文章参数无效")
	ErrNotFound     = errors.New("找不到文章")
	ErrExists       = errors.New("文章 slug 已占用")
	ErrConflict     = errors.New("文章版本已变更")
	ErrPrecondition = errors.New("文章不满足操作条件")
	ErrAttachment   = fmt.Errorf("%w：相对图片需要就绪的媒体绑定", ErrPrecondition)
)

var slugPattern = regexp.MustCompile("^[a-z0-9]+(?:-[a-z0-9]+)*$")

// EditorialSummary 描述后台看到的草稿和当前发布版本。
type EditorialSummary struct {
	ID, Slug, Title, DraftRevision, LiveRevision string
	Version                                      int64
	UpdatedAt                                    time.Time
}

// EditorialPost 保存一份可编辑的文章和完整原稿。
type EditorialPost struct {
	EditorialSummary
	Source      string       `json:",omitempty"`
	Attachments []Attachment `json:",omitempty"`
}

// Heading 是正文目录中与 HTML 锚点配对的标题。
type Heading struct {
	ID    string
	Label string
	Level uint32
}

// Rendered 是同一次渲染生成的元数据、正文与统计。
type Rendered struct {
	Title, Date, Description, HTML string
	Tags                           []string
	Headings                       []Heading
	WordCount, ReadingMinutes      uint32
}

// Summary 是公开归档条目，位置按全站文章排序计算。
type Summary struct {
	ID, Slug, Title, Date, Description  string
	Tags                                []string
	WordCount, ReadingMinutes, Position uint32
}

// Link 是同一归档中的相邻文章入口。
type Link struct {
	Slug, Title string
}

// Post 是当前可公开读取的一份不可变渲染快照。
type Post struct {
	Summary
	SnapshotID, HTML string
	Headings         []Heading
	Previous, Next   Link
}

// Source 是当前快照的完整 Markdown，供终端按需读取。
type Source struct {
	Markdown, SnapshotID string
}

// TagStat 记录单个公开标签及其关联的已发布文章数量。
type TagStat struct {
	Tag   string
	Count uint32
}

// Renderer 负责从同一份原稿提取草稿标题和生成预览或发布快照。
type Renderer interface {
	DraftTitle(source string) string
	Render(source string, resolve ResolveImage) (Rendered, error)
}

// ReceiptKey 标识逻辑写入，相同键只能用于相同参数。
type ReceiptKey = mutation.Key

// Action 标识发布领域可以提交的写入。
type Action string

const (
	Create    Action = "create"
	Save      Action = "save"
	Publish   Action = "publish"
	Unpublish Action = "unpublish"
	Discard   Action = "discard"
	Delete    Action = "delete"
)

// Edit 是来自可信入口的编辑请求，附件使用原稿内的逻辑路径。
type Edit struct {
	Action                 Action
	Actor, RequestID, Etag string
	ID, Slug, Source       string
	Attachments            []Attachment
}

// Change 包含已校验的写入参数和可选的事务外渲染结果。
type Change struct {
	Edit
	Receipt  ReceiptKey
	Version  int64
	Title    string
	Rendered *Rendered
}

// PostFilter 是规范化后的文章搜索条件。
type PostFilter struct {
	Terms                  []string
	Tag, DateFrom, Through string
}

// PostKey 是公开文章的完整排序键。
type PostKey struct {
	Date, Slug string
}

// EditorialKey 是后台文章的完整排序键。
type EditorialKey struct {
	UpdatedAt time.Time
	ID        string
}

// Store 提供发布用例需要的编辑事务和只读投影。
type Store interface {
	Replay(context.Context, ReceiptKey) (EditorialPost, bool, error)
	Apply(context.Context, Change) (EditorialPost, error)
	GetDraft(context.Context, string) (EditorialPost, error)
	GetDraftBySlug(context.Context, string) (EditorialPost, error)
	ListDrafts(context.Context, EditorialKey, int) ([]EditorialSummary, error)
	ListPublished(context.Context, PostFilter, PostKey, int) ([]Summary, uint32, error)
	GetPublished(context.Context, string) (Post, error)
	GetSource(context.Context, string) (Source, error)
	ListTags(context.Context) ([]TagStat, error)
}

// Service 管理预览、写入、公开可见性与分页约定。
type Service struct {
	store    Store
	renderer Renderer
	pageKey  []byte
	mediaURL func(string, bool) string
}

// NewService 装配存储和渲染器，并持有用于签发分页 token 的密钥。
func NewService(store Store, renderer Renderer, pageKey []byte, mediaURL func(string, bool) string) *Service {
	return &Service{store: store, renderer: renderer, pageKey: pageKey, mediaURL: mediaURL}
}

// Mutate 提交文章变更。发布先检查回执，再在事务外渲染，提交时复查版本。
func (s *Service) Mutate(ctx context.Context, edit Edit) (EditorialPost, error) {
	change, err := s.prepare(edit)
	if err != nil {
		return EditorialPost{}, err
	}
	if edit.Action == Publish {
		previous, found, err := s.store.Replay(ctx, change.Receipt)
		if err != nil || found {
			return previous, err
		}
		draft, err := s.loadRevision(ctx, change.ID, change.Version)
		if err != nil {
			// 另一请求可能已在回执查询与读取草稿之间完成这次发布。
			previous, found, replayErr := s.store.Replay(ctx, change.Receipt)
			if replayErr != nil || found {
				return previous, replayErr
			}
			return EditorialPost{}, err
		}
		if draft.LiveRevision != draft.DraftRevision {
			rendered, err := s.renderer.Render(draft.Source, s.imageResolver(draft.Attachments, false))
			if err != nil {
				return EditorialPost{}, err
			}
			change.Rendered = &rendered
		}
	}
	return s.store.Apply(ctx, change)
}

// prepare 校验请求身份、版本与正文，并为回执摘要选取规范化参数。
func (s *Service) prepare(edit Edit) (Change, error) {
	change := Change{Edit: edit}
	requestID, err := parseID(edit.RequestID)
	if err != nil || edit.Actor == "" {
		return Change{}, fmt.Errorf("%w：写入需要可信身份和 UUID request_id", ErrInvalid)
	}
	switch edit.Action {
	case Create:
		if !validSlug(edit.Slug) || edit.Etag != "" {
			return Change{}, fmt.Errorf("%w：创建需要合法 slug 且 etag 留空", ErrInvalid)
		}
	case Save, Publish, Unpublish, Discard, Delete:
		change.ID, err = parseID(edit.ID)
		if err != nil {
			return Change{}, err
		}
		change.Version, err = parseVersion(edit.Etag)
		if err != nil {
			return Change{}, err
		}
	default:
		return Change{}, ErrInvalid
	}
	if edit.Action == Create || edit.Action == Save {
		if err := validateSource(edit.Source); err != nil {
			return Change{}, err
		}
		change.Attachments, err = normalizeAttachments(edit.Attachments)
		if err != nil {
			return Change{}, err
		}
		change.Title = s.renderer.DraftTitle(edit.Source)
	}
	change.Receipt, err = mutation.NewKey(edit.Actor, string(edit.Action), requestID, struct {
		ID, Slug, Source string
		Version          int64
		Attachments      []Attachment `json:",omitempty"`
	}{change.ID, edit.Slug, edit.Source, change.Version, change.Attachments})
	if err != nil {
		return Change{}, err
	}
	return change, nil
}

// Preview 渲染指定 etag 对应的已保存草稿，并返回内容修订号。
func (s *Service) Preview(ctx context.Context, id, etag string) (Rendered, string, error) {
	id, err := parseID(id)
	if err != nil {
		return Rendered{}, "", err
	}
	version, err := parseVersion(etag)
	if err != nil {
		return Rendered{}, "", err
	}
	draft, err := s.loadRevision(ctx, id, version)
	if err != nil {
		return Rendered{}, "", err
	}
	rendered, err := s.renderer.Render(draft.Source, s.imageResolver(draft.Attachments, true))
	return rendered, draft.DraftRevision, err
}

// ValidateImport 检查原稿是否可以导入并由当前渲染器发布。
func ValidateImport(renderer Renderer, slug, source string, resolve ResolveImage) error {
	if !validSlug(slug) {
		return fmt.Errorf("%w：slug 必须由小写字母、数字和连字符组成", ErrInvalid)
	}
	if err := validateSource(source); err != nil {
		return err
	}
	_, err := renderer.Render(source, resolve)
	return err
}

// Draft 按 UUID 读取完整后台稿件。
func (s *Service) Draft(ctx context.Context, id string) (EditorialPost, error) {
	id, err := parseID(id)
	if err != nil {
		return EditorialPost{}, err
	}
	return s.store.GetDraft(ctx, id)
}

// DraftBySlug 用迁移来源文件名查找现有草稿，便于报告人工修改冲突。
func (s *Service) DraftBySlug(ctx context.Context, slug string) (EditorialPost, error) {
	if !validSlug(slug) {
		return EditorialPost{}, ErrInvalid
	}
	return s.store.GetDraftBySlug(ctx, slug)
}

// loadRevision 确认读取到的草稿仍是调用者指定的聚合版本。
func (s *Service) loadRevision(ctx context.Context, id string, version int64) (EditorialPost, error) {
	draft, err := s.store.GetDraft(ctx, id)
	if err != nil {
		return EditorialPost{}, err
	}
	if draft.Version != version {
		return EditorialPost{}, ErrConflict
	}
	return draft, nil
}

// validateSource 检查可原样保存到 UTF-8 数据库的文本边界。
func validateSource(source string) error {
	if len(source) > MaxSourceBytes || !utf8.ValidString(source) || strings.ContainsRune(source, 0) {
		return fmt.Errorf("%w：原稿须为不超过 %d KiB 的 UTF-8 文本", ErrInvalid, MaxSourceBytes>>10)
	}
	return nil
}

// parseID 接受标准 UUID 字符串，并将大写输入转为数据库使用的小写格式。
func parseID(value string) (string, error) {
	id, err := uuid.Parse(value)
	if err != nil || len(value) != 36 || id == uuid.Nil {
		return "", fmt.Errorf("%w：需要 UUID", ErrInvalid)
	}
	return id.String(), nil
}

// parseVersion 还原当前服务生成的 etag，拒绝空值和非规范版本。
func parseVersion(etag string) (int64, error) {
	version, err := strconv.ParseInt(etag, 10, 64)
	if err != nil || version < 1 || strconv.FormatInt(version, 10) != etag {
		return 0, fmt.Errorf("%w：缺少合法 etag", ErrInvalid)
	}
	return version, nil
}

// validSlug 检查 slug 在 URL 和索引中可直接使用。
func validSlug(slug string) bool {
	return len(slug) <= 120 && slugPattern.MatchString(slug)
}
