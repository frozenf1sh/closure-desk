package rpc

import (
	"context"
	"fmt"
	"log/slog"
	"net/http"
	"net/url"

	"connectrpc.com/connect"
	pb "github.com/frozenf1sh/closure-desk/server/gen/closuredesk/portfolio/v1"
	"github.com/frozenf1sh/closure-desk/server/gen/closuredesk/portfolio/v1/portfoliov1connect"
	postpb "github.com/frozenf1sh/closure-desk/server/gen/closuredesk/publishing/v1"
	"github.com/frozenf1sh/closure-desk/server/internal/auth"
	"github.com/frozenf1sh/closure-desk/server/internal/edit"
	"github.com/frozenf1sh/closure-desk/server/internal/observe"
	"github.com/frozenf1sh/closure-desk/server/internal/pagination"
	"github.com/frozenf1sh/closure-desk/server/internal/portfolio"
	"github.com/frozenf1sh/closure-desk/server/internal/settings"
)

type projectStore interface {
	List(context.Context, int32, pagination.Key, int) ([]portfolio.Project, error)
	Get(context.Context, string) (portfolio.Project, error)
	Managed(context.Context, string) (portfolio.Project, error)
	Create(context.Context, edit.Command, string, portfolio.Spec) (portfolio.Project, error)
	Update(context.Context, edit.Command, string, edit.Patch[portfolio.Spec]) (portfolio.Project, error)
	Delete(context.Context, edit.Command, string) error
}

type portfolioHandler struct {
	store    projectStore
	timeline settings.Store[portfolio.Timeline]
	base     *url.URL
	key      []byte
}

// MountPortfolio 注册项目和履历的公开读取及管理写入。
func MountPortfolio(mux *http.ServeMux, store projectStore, timeline settings.Store[portfolio.Timeline], base *url.URL, key []byte, sessions *auth.Service, logger *slog.Logger, metrics *observe.Metrics) {
	h := &portfolioHandler{store, timeline, base, key}
	path, handler := portfoliov1connect.NewPortfolioServiceHandler(h, resourceOptions(logger, metrics)...)
	mountedPublic(mux, path, handler)
	path, handler = portfoliov1connect.NewPortfolioAdminServiceHandler(h, adminOptions(logger, metrics, sessions,
		portfoliov1connect.PortfolioAdminServiceGetManagedProjectProcedure)...)
	mux.Handle(path, cacheControl(handler, "no-store"))
}

// ListProjects 查询按状态筛选的项目展板。
func (h *portfolioHandler) ListProjects(ctx context.Context, req *connect.Request[pb.ListProjectsRequest]) (*connect.Response[pb.ListProjectsResponse], error) {
	status, input := req.Msg.GetStatus(), req.Msg.GetPage()
	if status < 0 || status > pb.ProjectStatus_PROJECT_STATUS_ARCHIVED {
		return nil, edit.ErrInvalid
	}
	page, err := pagination.Parse(h.key, fmt.Sprintf("projects:%d", status), int(input.GetPageSize()), input.GetPageToken())
	if err != nil {
		return nil, err
	}
	items, err := h.store.List(ctx, int32(status), page.After, page.Size+1)
	if err != nil {
		return nil, err
	}
	items, token, err := pagination.Finish(page, items, func(x portfolio.Project) pagination.Key {
		return pagination.Key{Order: x.Spec.Details.SortOrder, ID: x.ID}
	})
	if err != nil {
		return nil, err
	}
	out := &pb.ListProjectsResponse{NextPageToken: token}
	for _, item := range items {
		project, err := h.publicProject(item)
		if err != nil {
			return nil, err
		}
		out.Projects = append(out.Projects, project)
	}
	return connect.NewResponse(out), nil
}

// GetProject 通过稳定 slug 读取公开项目详情。
func (h *portfolioHandler) GetProject(ctx context.Context, req *connect.Request[pb.GetProjectRequest]) (*connect.Response[pb.GetProjectResponse], error) {
	item, err := h.store.Get(ctx, req.Msg.GetSlug())
	if err != nil {
		return nil, err
	}
	value, err := h.publicProject(item)
	if err != nil {
		return nil, err
	}
	return connect.NewResponse(&pb.GetProjectResponse{Project: value}), nil
}

// GetManagedProject 返回包括撤回文章引用的管理视图。
func (h *portfolioHandler) GetManagedProject(ctx context.Context, req *connect.Request[pb.GetManagedProjectRequest]) (*connect.Response[pb.GetManagedProjectResponse], error) {
	id, err := edit.ID(req.Msg.GetId())
	if err != nil {
		return nil, err
	}
	item, err := h.store.Managed(ctx, id)
	if err != nil {
		return nil, err
	}
	value, err := managedProject(item)
	if err != nil {
		return nil, err
	}
	return connect.NewResponse(&pb.GetManagedProjectResponse{Project: value}), nil
}

// GetTimeline 读取完整的有序履历。
func (h *portfolioHandler) GetTimeline(ctx context.Context, _ *connect.Request[pb.GetTimelineRequest]) (*connect.Response[pb.GetTimelineResponse], error) {
	stored, err := h.timeline.Get(ctx)
	if err != nil {
		return nil, err
	}
	value, err := responseValue(stored.Data, &pb.Timeline{})
	if err != nil {
		return nil, err
	}
	return connect.NewResponse(&pb.GetTimelineResponse{Timeline: value, Etag: etag(stored.Version)}), nil
}

// UpdateTimeline 整体替换已验证的有序履历。
func (h *portfolioHandler) UpdateTimeline(ctx context.Context, req *connect.Request[pb.UpdateTimelineRequest]) (*connect.Response[pb.UpdateTimelineResponse], error) {
	input, err := domainValue[portfolio.Timeline](req.Msg.GetTimeline())
	if err != nil {
		return nil, err
	}
	if err := input.Validate(); err != nil {
		return nil, err
	}
	command, err := resourceCommand(ctx, req.Spec().Procedure, req.Msg.GetMutation(), true, input)
	if err != nil {
		return nil, err
	}
	stored, err := h.timeline.Change(ctx, command, func(portfolio.Timeline) (portfolio.Timeline, error) { return input, nil })
	if err != nil {
		return nil, err
	}
	value, err := responseValue(stored.Data, &pb.Timeline{})
	if err != nil {
		return nil, err
	}
	return connect.NewResponse(&pb.UpdateTimelineResponse{Timeline: value, Etag: etag(stored.Version)}), nil
}

// publicProject 只暴露当前已发布文章的链接。
func (h *portfolioHandler) publicProject(item portfolio.Project) (*pb.Project, error) {
	details, err := responseValue(item.Spec.Details, &pb.ProjectDetails{})
	if err != nil {
		return nil, err
	}
	result := &pb.Project{Id: item.ID, Slug: item.Slug, Details: details, Cover: fileRef(h.base, item.Spec.CoverID, item.CoverType)}
	if item.PostSlug != "" {
		result.RelatedPost = &postpb.PostLink{Slug: item.PostSlug, Title: item.PostTitle}
	}
	return result, nil
}

// managedProject 保留原始外键，并携带编辑版本。
func managedProject(item portfolio.Project) (*pb.ManagedProject, error) {
	spec, err := responseValue(item.Spec, &pb.ProjectSpec{})
	return &pb.ManagedProject{Id: item.ID, Slug: item.Slug, Etag: etag(item.Version), Spec: spec}, err
}

// CreateProject 登记已校验的新资源与引用。
func (h *portfolioHandler) CreateProject(ctx context.Context, req *connect.Request[pb.CreateProjectRequest]) (*connect.Response[pb.CreateProjectResponse], error) {
	spec, err := domainValue[portfolio.Spec](req.Msg.GetSpec())
	if err != nil {
		return nil, err
	}
	spec, err = spec.Normalize()
	if err != nil {
		return nil, err
	}
	slug := req.Msg.GetSlug()
	if !edit.ValidSlug(slug) {
		return nil, edit.ErrInvalid
	}
	parameters := struct {
		Slug string
		Spec portfolio.Spec
	}{slug, spec}
	command, err := resourceCommand(ctx, req.Spec().Procedure, req.Msg.GetMutation(), false, parameters)
	if err != nil {
		return nil, err
	}
	item, err := h.store.Create(ctx, command, slug, spec)
	if err != nil {
		return nil, err
	}
	value, err := managedProject(item)
	if err != nil {
		return nil, err
	}
	return connect.NewResponse(&pb.CreateProjectResponse{Project: value}), nil
}

// UpdateProject 按掩码修改资源并保留未选中字段。
func (h *portfolioHandler) UpdateProject(ctx context.Context, req *connect.Request[pb.UpdateProjectRequest]) (*connect.Response[pb.UpdateProjectResponse], error) {
	id, err := edit.ID(req.Msg.GetId())
	if err != nil {
		return nil, err
	}
	spec, err := domainValue[portfolio.Spec](req.Msg.GetSpec())
	if err != nil {
		return nil, err
	}
	patch, err := edit.Select(spec, req.Msg.GetUpdateMask().GetPaths())
	if err != nil {
		return nil, err
	}
	parameters := struct {
		ID    string
		Patch edit.Patch[portfolio.Spec]
	}{id, patch}
	command, err := resourceCommand(ctx, req.Spec().Procedure, req.Msg.GetMutation(), true, parameters)
	if err != nil {
		return nil, err
	}
	item, err := h.store.Update(ctx, command, id, patch)
	if err != nil {
		return nil, err
	}
	value, err := managedProject(item)
	if err != nil {
		return nil, err
	}
	return connect.NewResponse(&pb.UpdateProjectResponse{Project: value}), nil
}

// DeleteProject 按版本删除资源并释放引用。
func (h *portfolioHandler) DeleteProject(ctx context.Context, req *connect.Request[pb.DeleteProjectRequest]) (*connect.Response[pb.DeleteProjectResponse], error) {
	id, err := edit.ID(req.Msg.GetId())
	if err != nil {
		return nil, err
	}
	parameters := id
	command, err := resourceCommand(ctx, req.Spec().Procedure, req.Msg.GetMutation(), true, parameters)
	if err != nil {
		return nil, err
	}
	if err := h.store.Delete(ctx, command, id); err != nil {
		return nil, err
	}
	return connect.NewResponse(&pb.DeleteProjectResponse{}), nil
}
