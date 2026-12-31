// Package rpc 将 Connect 请求转换为领域用例，并统一公开缓存、管理员认证和错误映射。
package rpc

import (
	"context"
	"errors"
	"log/slog"
	"net/http"
	"slices"
	"strconv"
	"strings"
	"time"

	"connectrpc.com/connect"
	commonv1 "github.com/frozenf1sh/closure-desk/server/gen/closuredesk/common/v1"
	publishingv1 "github.com/frozenf1sh/closure-desk/server/gen/closuredesk/publishing/v1"
	"github.com/frozenf1sh/closure-desk/server/gen/closuredesk/publishing/v1/publishingv1connect"
	"github.com/frozenf1sh/closure-desk/server/internal/auth"
	"github.com/frozenf1sh/closure-desk/server/internal/edit"
	"github.com/frozenf1sh/closure-desk/server/internal/media"
	"github.com/frozenf1sh/closure-desk/server/internal/music"
	"github.com/frozenf1sh/closure-desk/server/internal/observe"
	"github.com/frozenf1sh/closure-desk/server/internal/publishing"
	"github.com/frozenf1sh/closure-desk/server/internal/receipts"
	"google.golang.org/protobuf/types/known/timestamppb"
)

type publishingHandler struct {
	service *publishing.Service
}

type principalKey struct{}

// Mount 注册公开与管理服务。反代可直接使用 Connect 生成的服务路径。
func Mount(mux *http.ServeMux, service *publishing.Service, sessions *auth.Service, logger *slog.Logger, metrics *observe.Metrics) {
	handler := &publishingHandler{service: service}
	options := []connect.HandlerOption{
		connect.WithReadMaxBytes(4 << 20),
		connect.WithInterceptors(translateErrors(logger, metrics)),
	}
	path, public := publishingv1connect.NewPublishingServiceHandler(handler, options...)
	mux.Handle(path, publicCache(public))

	path, editorial := publishingv1connect.NewEditorialAdminServiceHandler(handler,
		append(options, connect.WithInterceptors(authorizeAdmin(sessions,
			publishingv1connect.EditorialAdminServiceListEditorialPostsProcedure,
			publishingv1connect.EditorialAdminServiceGetEditorialPostProcedure,
			publishingv1connect.EditorialAdminServicePreviewPostDraftProcedure,
		)))...)
	mux.Handle(path, cacheControl(editorial, "no-store"))
}

// ListPosts 转换公开文章分页、搜索和日历筛选。
func (h *publishingHandler) ListPosts(ctx context.Context, req *connect.Request[publishingv1.ListPostsRequest]) (*connect.Response[publishingv1.ListPostsResponse], error) {
	input := req.Msg
	page, err := h.service.List(ctx, publishing.ListInput{
		Size: int(input.GetPage().GetPageSize()), Token: input.GetPage().GetPageToken(),
		Query: input.GetQuery(), Tag: input.GetTag(), DateFrom: input.GetDateFrom(), Through: input.GetDateThrough(),
	})
	if err != nil {
		return nil, err
	}
	result := &publishingv1.ListPostsResponse{
		TotalMatches: page.TotalMatches, NextPageToken: page.NextToken,
	}
	for _, post := range page.Posts {
		result.Posts = append(result.Posts, publicSummary(post))
	}
	return connect.NewResponse(result), nil
}

// GetPost 返回公开快照的 HTML、目录和上下篇。
func (h *publishingHandler) GetPost(ctx context.Context, req *connect.Request[publishingv1.GetPostRequest]) (*connect.Response[publishingv1.GetPostResponse], error) {
	post, err := h.service.Published(ctx, req.Msg.GetSlug())
	if err != nil {
		return nil, err
	}
	result := &publishingv1.PublishedPost{
		Summary: publicSummary(post.Summary), SnapshotId: post.SnapshotID, Html: post.HTML,
		Headings: headings(post.Headings), Previous: postLink(post.Previous), Next: postLink(post.Next),
	}
	return connect.NewResponse(&publishingv1.GetPostResponse{Post: result}), nil
}

// GetPostSource 返回当前公开版本的完整原稿和快照 ID。
func (h *publishingHandler) GetPostSource(ctx context.Context, req *connect.Request[publishingv1.GetPostSourceRequest]) (*connect.Response[publishingv1.GetPostSourceResponse], error) {
	source, err := h.service.Source(ctx, req.Msg.GetSlug())
	if err != nil {
		return nil, err
	}
	return connect.NewResponse(&publishingv1.GetPostSourceResponse{SourceMarkdown: source.Markdown, SnapshotId: source.SnapshotID}), nil
}

// ListTags 返回按热度降序排列的公开标签及关联文章数量。
func (h *publishingHandler) ListTags(ctx context.Context, _ *connect.Request[publishingv1.ListTagsRequest]) (*connect.Response[publishingv1.ListTagsResponse], error) {
	stats, err := h.service.Tags(ctx)
	if err != nil {
		return nil, err
	}
	tags := make([]string, 0, len(stats))
	protoStats := make([]*publishingv1.TagStat, 0, len(stats))
	for _, item := range stats {
		tags = append(tags, item.Tag)
		protoStats = append(protoStats, &publishingv1.TagStat{Tag: item.Tag, Count: item.Count})
	}
	return connect.NewResponse(&publishingv1.ListTagsResponse{Tags: tags, TagStats: protoStats}), nil
}

// ListEditorialPosts 返回分页的草稿标题及聚合版本。
func (h *publishingHandler) ListEditorialPosts(ctx context.Context, req *connect.Request[publishingv1.ListEditorialPostsRequest]) (*connect.Response[publishingv1.ListEditorialPostsResponse], error) {
	input := req.Msg.GetPage()
	posts, token, err := h.service.ListEditorial(ctx, int(input.GetPageSize()), input.GetPageToken())
	if err != nil {
		return nil, err
	}
	result := &publishingv1.ListEditorialPostsResponse{NextPageToken: token}
	for _, post := range posts {
		result.Posts = append(result.Posts, editorialSummary(post))
	}
	return connect.NewResponse(result), nil
}

// GetEditorialPost 读取草稿原文及当前发布状态。
func (h *publishingHandler) GetEditorialPost(ctx context.Context, req *connect.Request[publishingv1.GetEditorialPostRequest]) (*connect.Response[publishingv1.GetEditorialPostResponse], error) {
	post, err := h.service.Draft(ctx, req.Msg.GetId())
	if err != nil {
		return nil, err
	}
	return connect.NewResponse(&publishingv1.GetEditorialPostResponse{Post: editorialPost(post)}), nil
}

// CreatePost 登记新 slug 和初始草稿。
func (h *publishingHandler) CreatePost(ctx context.Context, req *connect.Request[publishingv1.CreatePostRequest]) (*connect.Response[publishingv1.CreatePostResponse], error) {
	input := req.Msg
	edit, err := draftEdit(ctx, publishing.Create, input.GetMutation(), input.GetDraft())
	if err != nil {
		return nil, err
	}
	edit.Slug = input.GetSlug()
	post, err := h.service.Mutate(ctx, edit)
	if err != nil {
		return nil, err
	}
	return connect.NewResponse(&publishingv1.CreatePostResponse{Post: editorialPost(post)}), nil
}

// UpdatePostDraft 按 etag 替换整份草稿。
func (h *publishingHandler) UpdatePostDraft(ctx context.Context, req *connect.Request[publishingv1.UpdatePostDraftRequest]) (*connect.Response[publishingv1.UpdatePostDraftResponse], error) {
	input := req.Msg
	edit, err := draftEdit(ctx, publishing.Save, input.GetMutation(), input.GetDraft())
	if err != nil {
		return nil, err
	}
	edit.ID = input.GetId()
	post, err := h.service.Mutate(ctx, edit)
	if err != nil {
		return nil, err
	}
	return connect.NewResponse(&publishingv1.UpdatePostDraftResponse{Post: editorialPost(post)}), nil
}

// PreviewPostDraft 渲染指定 etag 的已保存草稿。
func (h *publishingHandler) PreviewPostDraft(ctx context.Context, req *connect.Request[publishingv1.PreviewPostDraftRequest]) (*connect.Response[publishingv1.PreviewPostDraftResponse], error) {
	result, revision, err := h.service.Preview(ctx, req.Msg.GetId(), req.Msg.GetExpectedEtag())
	if err != nil {
		return nil, err
	}
	return connect.NewResponse(&publishingv1.PreviewPostDraftResponse{
		Html: result.HTML, Headings: headings(result.Headings), DraftRevision: revision,
	}), nil
}

// PublishPost 提交已渲染的快照与公开指针。
func (h *publishingHandler) PublishPost(ctx context.Context, req *connect.Request[publishingv1.PublishPostRequest]) (*connect.Response[publishingv1.PublishPostResponse], error) {
	post, err := h.service.Mutate(ctx, newEdit(ctx, publishing.Publish, req.Msg.GetMutation(), req.Msg.GetId()))
	if err != nil {
		return nil, err
	}
	return connect.NewResponse(&publishingv1.PublishPostResponse{Post: editorialSummary(post.EditorialSummary)}), nil
}

// UnpublishPost 移除公开发布指针并保留最新草稿。
func (h *publishingHandler) UnpublishPost(ctx context.Context, req *connect.Request[publishingv1.UnpublishPostRequest]) (*connect.Response[publishingv1.UnpublishPostResponse], error) {
	post, err := h.service.Mutate(ctx, newEdit(ctx, publishing.Unpublish, req.Msg.GetMutation(), req.Msg.GetId()))
	if err != nil {
		return nil, err
	}
	return connect.NewResponse(&publishingv1.UnpublishPostResponse{Post: editorialSummary(post.EditorialSummary)}), nil
}

// DiscardPostDraft 放弃未发布的草稿改动，将草稿内容和附件恢复到当前线上快照。
func (h *publishingHandler) DiscardPostDraft(ctx context.Context, req *connect.Request[publishingv1.DiscardPostDraftRequest]) (*connect.Response[publishingv1.DiscardPostDraftResponse], error) {
	post, err := h.service.Mutate(ctx, newEdit(ctx, publishing.Discard, req.Msg.GetMutation(), req.Msg.GetId()))
	if err != nil {
		return nil, err
	}
	return connect.NewResponse(&publishingv1.DiscardPostDraftResponse{Post: editorialPost(post)}), nil
}

// DeletePost 删除已撤回的草稿并保留 slug 墓碑。
func (h *publishingHandler) DeletePost(ctx context.Context, req *connect.Request[publishingv1.DeletePostRequest]) (*connect.Response[publishingv1.DeletePostResponse], error) {
	if _, err := h.service.Mutate(ctx, newEdit(ctx, publishing.Delete, req.Msg.GetMutation(), req.Msg.GetId())); err != nil {
		return nil, err
	}
	return connect.NewResponse(&publishingv1.DeletePostResponse{}), nil
}

// authorizeAdmin 整组保护管理 RPC，新方法默认校验写入凭据与对应领域 Scope。
func authorizeAdmin(sessions *auth.Service, readOnly ...string) connect.UnaryInterceptorFunc {
	return func(next connect.UnaryFunc) connect.UnaryFunc {
		return func(ctx context.Context, req connect.AnyRequest) (connect.AnyResponse, error) {
			procedure := req.Spec().Procedure
			isRead := slices.Contains(readOnly, procedure)
			scope := scopeForProcedure(procedure, isRead)
			principal, err := sessions.AuthorizeScope(ctx, req.Header(), !isRead, scope)
			if err != nil {
				return nil, err
			}
			return next(context.WithValue(ctx, principalKey{}, principal), req)
		}
	}
}

// scopeForProcedure 按 "/closuredesk.<domain>.v1.<Service>/<Method>" 推导所需最小权限范围。
func scopeForProcedure(procedure string, readOnly bool) string {
	trimmed := strings.TrimPrefix(procedure, "/")
	service, method, ok := strings.Cut(trimmed, "/")
	if !ok {
		return auth.ScopeAll
	}
	parts := strings.Split(service, ".")
	if len(parts) < 2 || parts[0] != "closuredesk" {
		return auth.ScopeAll
	}
	domain := parts[1]
	if (domain == "publishing" || domain == "media") && strings.HasPrefix(method, "Delete") {
		return domain + ":delete"
	}
	if readOnly {
		return domain + ":read"
	}
	return domain + ":write"
}

// currentPrincipal 返回由管理中间件验证过的站主会话。
func currentPrincipal(ctx context.Context) auth.Principal {
	principal, _ := ctx.Value(principalKey{}).(auth.Principal)
	return principal
}

// translateErrors 将领域错误映射到稳定的 Connect Code，并统一记录耗时、鉴权失败和结果指标。
func translateErrors(logger *slog.Logger, metrics *observe.Metrics) connect.UnaryInterceptorFunc {
	return func(next connect.UnaryFunc) connect.UnaryFunc {
		return func(ctx context.Context, req connect.AnyRequest) (connect.AnyResponse, error) {
			started := time.Now()
			procedure := req.Spec().Procedure
			res, err := next(ctx, req)
			elapsed := time.Since(started)
			if err == nil {
				metrics.RecordRPC(procedure, "ok", elapsed)
				if procedure == publishingv1connect.EditorialAdminServicePublishPostProcedure {
					metrics.RecordPublish(elapsed)
				}
				return res, nil
			}
			var code connect.Code
			switch {
			case errors.Is(err, edit.ErrInvalid), errors.Is(err, receipts.ErrReused), errors.Is(err, publishing.ErrInvalid), errors.Is(err, media.ErrInvalid):
				code = connect.CodeInvalidArgument
			case errors.Is(err, edit.ErrNotFound), errors.Is(err, publishing.ErrNotFound), errors.Is(err, media.ErrNotFound):
				code = connect.CodeNotFound
			case errors.Is(err, edit.ErrExists), errors.Is(err, publishing.ErrExists):
				code = connect.CodeAlreadyExists
			case errors.Is(err, edit.ErrConflict), errors.Is(err, publishing.ErrConflict), errors.Is(err, media.ErrConflict):
				code = connect.CodeAborted
			case errors.Is(err, edit.ErrReference), errors.Is(err, publishing.ErrPrecondition), errors.Is(err, media.ErrPrecondition):
				code = connect.CodeFailedPrecondition
			case errors.Is(err, auth.ErrUnauthenticated):
				code = connect.CodeUnauthenticated
				metrics.RecordAuthFailure("unauthenticated")
				logger.WarnContext(ctx, "管理接口未认证访问", "procedure", procedure, "code", code.String())
			case errors.Is(err, auth.ErrPermission):
				code = connect.CodePermissionDenied
				metrics.RecordAuthFailure("permission_denied")
				logger.WarnContext(ctx, "管理接口权限校验失败", "procedure", procedure, "code", code.String())
			case errors.Is(err, music.ErrUnavailable):
				logger.WarnContext(ctx, "塞壬解析失败", "procedure", procedure, "error", err)
				code, err = connect.CodeUnavailable, music.ErrUnavailable
			case errors.Is(err, media.ErrUnavailable):
				code = connect.CodeUnavailable
				logger.WarnContext(ctx, "对象存储请求失败", "procedure", procedure, "error", err)
				err = media.ErrUnavailable
			case errors.Is(err, context.Canceled):
				code = connect.CodeCanceled
			case errors.Is(err, context.DeadlineExceeded):
				code = connect.CodeDeadlineExceeded
			default:
				logger.ErrorContext(ctx, "RPC 处理失败", "procedure", procedure, "error", err)
				code = connect.CodeInternal
				err = errors.New("服务暂时不可用")
			}
			metrics.RecordRPC(procedure, code.String(), elapsed)
			return nil, connect.NewError(code, err)
		}
	}
}

// cacheControl 同样约束认证错误和空结果的 HTTP 缓存行为。
func cacheControl(next http.Handler, policy string) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Cache-Control", policy)
		next.ServeHTTP(w, r)
	})
}

// newEdit 仅从认证建立的上下文取得写入主体。
func newEdit(ctx context.Context, action publishing.Action, mutation *commonv1.Mutation, id string) publishing.Edit {
	return publishing.Edit{Action: action, Actor: currentPrincipal(ctx).Actor, ID: id,
		RequestID: mutation.GetRequestId(), Etag: mutation.GetExpectedEtag()}
}

// draftEdit 转换草稿整值替换请求。
func draftEdit(ctx context.Context, action publishing.Action, mutation *commonv1.Mutation, draft *publishingv1.PostDraft) (publishing.Edit, error) {
	if draft == nil {
		return publishing.Edit{}, publishing.ErrInvalid
	}
	edit := newEdit(ctx, action, mutation, "")
	edit.Source = draft.GetSourceMarkdown()
	for _, attachment := range draft.GetAttachments() {
		edit.Attachments = append(edit.Attachments, publishing.Attachment{
			Path: attachment.GetPath(), AssetID: attachment.GetAssetId(),
		})
	}
	return edit, nil
}

// publicSummary 转出公开归档需要的索引字段。
func publicSummary(post publishing.Summary) *publishingv1.PostSummary {
	return &publishingv1.PostSummary{
		Id: post.ID, Link: postLink(publishing.Link{Slug: post.Slug, Title: post.Title}),
		Date: post.Date, Description: post.Description, Tags: post.Tags,
		WordCount: post.WordCount, ReadingMinutes: post.ReadingMinutes, ArchivePosition: post.Position,
	}
}

// editorialSummary 转出后台显示字段和客户端并发控制所需的 etag。
func editorialSummary(post publishing.EditorialSummary) *publishingv1.EditorialSummary {
	return &publishingv1.EditorialSummary{
		Id: post.ID, DraftLink: postLink(publishing.Link{Slug: post.Slug, Title: post.Title}),
		Etag: strconv.FormatInt(post.Version, 10), LiveRevision: post.LiveRevision, DraftRevision: post.DraftRevision,
		UpdatedAt: timestamppb.New(post.UpdatedAt),
	}
}

// editorialPost 将完整草稿与摘要一起交给编辑器。
func editorialPost(post publishing.EditorialPost) *publishingv1.EditorialPost {
	draft := &publishingv1.PostDraft{SourceMarkdown: post.Source}
	for _, item := range post.Attachments {
		draft.Attachments = append(draft.Attachments, &publishingv1.Attachment{Path: item.Path, AssetId: item.AssetID})
	}
	return &publishingv1.EditorialPost{Summary: editorialSummary(post.EditorialSummary), Draft: draft}
}

// postLink 在归档边界省略不存在的相邻文章。
func postLink(link publishing.Link) *publishingv1.PostLink {
	if link.Slug == "" {
		return nil
	}
	return &publishingv1.PostLink{Slug: link.Slug, Title: link.Title}
}

// headings 保留目录条目与正文锚点的一一对应关系。
func headings(items []publishing.Heading) []*publishingv1.Heading {
	result := make([]*publishingv1.Heading, 0, len(items))
	for _, item := range items {
		result = append(result, &publishingv1.Heading{Id: item.ID, Label: item.Label, Level: item.Level})
	}
	return result
}
