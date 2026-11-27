package rpc

import (
	"context"
	"log/slog"
	"net/http"

	"connectrpc.com/connect"
	pb "github.com/frozenf1sh/closure-desk/server/gen/closuredesk/site/v1"
	"github.com/frozenf1sh/closure-desk/server/gen/closuredesk/site/v1/sitev1connect"
	"github.com/frozenf1sh/closure-desk/server/internal/auth"
	"github.com/frozenf1sh/closure-desk/server/internal/edit"
	"github.com/frozenf1sh/closure-desk/server/internal/observe"
	"github.com/frozenf1sh/closure-desk/server/internal/site"
)

type siteHandler struct {
	service *site.Service
	base    string
}

// MountSite 注册站点公开查询和登录保护的管理命令。
func MountSite(mux *http.ServeMux, service *site.Service, base string, sessions *auth.Service, logger *slog.Logger, metrics *observe.Metrics) {
	h := &siteHandler{service, base}
	path, handler := sitev1connect.NewSiteServiceHandler(h, resourceOptions(logger, metrics)...)
	mountedPublic(mux, path, handler)
	path, handler = sitev1connect.NewSiteAdminServiceHandler(h, adminOptions(logger, metrics, sessions)...)
	mux.Handle(path, cacheControl(handler, "no-store"))
}

// GetProfile 读取公开值和当前编辑版本。
func (h *siteHandler) GetProfile(ctx context.Context, _ *connect.Request[pb.GetProfileRequest]) (*connect.Response[pb.GetProfileResponse], error) {
	v, err := h.service.Profile(ctx)
	if err != nil {
		return nil, err
	}
	body, err := responseValue(v.Data, &pb.Profile{})
	if err != nil {
		return nil, err
	}
	return connect.NewResponse(&pb.GetProfileResponse{Profile: body, Etag: etag(v.Version), SiteUrl: h.base}), nil
}

// UpdateProfile 保存通过校验的站点设置。
func (h *siteHandler) UpdateProfile(ctx context.Context, req *connect.Request[pb.UpdateProfileRequest]) (*connect.Response[pb.UpdateProfileResponse], error) {
	input, err := domainValue[site.Profile](req.Msg.GetProfile())
	if err != nil {
		return nil, err
	}

	patch, err := edit.Select(input, req.Msg.GetUpdateMask().GetPaths())
	if err != nil {
		return nil, err
	}
	command, err := resourceCommand(ctx, req.Spec().Procedure, req.Msg.GetMutation(), true, patch)
	if err != nil {
		return nil, err
	}
	v, err := h.service.UpdateProfile(ctx, command, patch)
	if err != nil {
		return nil, err
	}
	body, err := responseValue(v.Data, &pb.Profile{})
	if err != nil {
		return nil, err
	}
	return connect.NewResponse(&pb.UpdateProfileResponse{Profile: body, Etag: etag(v.Version)}), nil
}

// GetDeskNote 读取公开值和当前编辑版本。
func (h *siteHandler) GetDeskNote(ctx context.Context, _ *connect.Request[pb.GetDeskNoteRequest]) (*connect.Response[pb.GetDeskNoteResponse], error) {
	v, err := h.service.Note(ctx)
	if err != nil {
		return nil, err
	}
	body, err := responseValue(v.Data, &pb.DeskNote{})
	if err != nil {
		return nil, err
	}
	return connect.NewResponse(&pb.GetDeskNoteResponse{Note: body, Etag: etag(v.Version)}), nil
}

// UpdateDeskNote 保存通过校验的站点设置。
func (h *siteHandler) UpdateDeskNote(ctx context.Context, req *connect.Request[pb.UpdateDeskNoteRequest]) (*connect.Response[pb.UpdateDeskNoteResponse], error) {
	input, err := domainValue[site.Note](req.Msg.GetNote())
	if err != nil {
		return nil, err
	}

	patch, err := edit.Select(input, req.Msg.GetUpdateMask().GetPaths())
	if err != nil {
		return nil, err
	}
	command, err := resourceCommand(ctx, req.Spec().Procedure, req.Msg.GetMutation(), true, patch)
	if err != nil {
		return nil, err
	}
	v, err := h.service.UpdateNote(ctx, command, patch)
	if err != nil {
		return nil, err
	}
	body, err := responseValue(v.Data, &pb.DeskNote{})
	if err != nil {
		return nil, err
	}
	return connect.NewResponse(&pb.UpdateDeskNoteResponse{Note: body, Etag: etag(v.Version)}), nil
}

// GetHolidayCalendar 读取公开值和当前编辑版本。
func (h *siteHandler) GetHolidayCalendar(ctx context.Context, _ *connect.Request[pb.GetHolidayCalendarRequest]) (*connect.Response[pb.GetHolidayCalendarResponse], error) {
	v, err := h.service.Calendar(ctx)
	if err != nil {
		return nil, err
	}
	body, err := responseValue(v.Data, &pb.HolidayCalendar{})
	if err != nil {
		return nil, err
	}
	return connect.NewResponse(&pb.GetHolidayCalendarResponse{Calendar: body, Etag: etag(v.Version)}), nil
}

// UpdateHolidayCalendar 保存通过校验的站点设置。
func (h *siteHandler) UpdateHolidayCalendar(ctx context.Context, req *connect.Request[pb.UpdateHolidayCalendarRequest]) (*connect.Response[pb.UpdateHolidayCalendarResponse], error) {
	input, err := domainValue[site.Calendar](req.Msg.GetCalendar())
	if err != nil {
		return nil, err
	}
	command, err := resourceCommand(ctx, req.Spec().Procedure, req.Msg.GetMutation(), true, input)
	if err != nil {
		return nil, err
	}
	v, err := h.service.ReplaceCalendar(ctx, command, input)
	if err != nil {
		return nil, err
	}
	body, err := responseValue(v.Data, &pb.HolidayCalendar{})
	if err != nil {
		return nil, err
	}
	return connect.NewResponse(&pb.UpdateHolidayCalendarResponse{Calendar: body, Etag: etag(v.Version)}), nil
}
