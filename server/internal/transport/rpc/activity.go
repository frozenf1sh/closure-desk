package rpc

import (
	"context"
	"log/slog"
	"net/http"
	"time"

	"connectrpc.com/connect"
	pb "github.com/frozenf1sh/closure-desk/server/gen/closuredesk/activity/v1"
	"github.com/frozenf1sh/closure-desk/server/gen/closuredesk/activity/v1/activityv1connect"
	"github.com/frozenf1sh/closure-desk/server/internal/activity"
	"github.com/frozenf1sh/closure-desk/server/internal/auth"
	"github.com/frozenf1sh/closure-desk/server/internal/observe"
	"google.golang.org/protobuf/types/known/timestamppb"
)

type activityHandler struct{ store activity.Store }

// MountActivity 注册只读贡献快照和受保护的刷新管理入口。
func MountActivity(mux *http.ServeMux, store activity.Store, sessions *auth.Service, logger *slog.Logger, metrics *observe.Metrics) {
	h := &activityHandler{store}
	path, handler := activityv1connect.NewActivityServiceHandler(h, resourceOptions(logger, metrics)...)
	mountedPublic(mux, path, handler)
	path, handler = activityv1connect.NewActivityAdminServiceHandler(h, adminOptions(logger, metrics, sessions,
		activityv1connect.ActivityAdminServiceGetGithubSyncStatusProcedure)...)
	mux.Handle(path, cacheControl(handler, "no-store"))
}

// GetGithubActivity 查询当前账号的最后一份成功快照，缺省时返回空响应。
func (h *activityHandler) GetGithubActivity(ctx context.Context, _ *connect.Request[pb.GetGithubActivityRequest]) (*connect.Response[pb.GetGithubActivityResponse], error) {
	value, err := h.store.Snapshot(ctx)
	if err != nil {
		return nil, err
	}
	response := &pb.GetGithubActivityResponse{}
	if value != nil {
		total, streak := activity.Counts(value.Days)
		snapshot := &pb.GithubSnapshot{Login: value.Login, ProfileUrl: "https://github.com/" + value.Login,
			FetchedAt: timestamppb.New(value.FetchedAt), Stale: value.Stale, TotalContributions: total, StreakDays: streak}
		for _, day := range value.Days {
			snapshot.Days = append(snapshot.Days, &pb.ContributionDay{Date: day.Date, Count: day.Count, Level: day.Level})
		}
		response.Snapshot = snapshot
	}
	return connect.NewResponse(response), nil
}

// GetGithubSyncStatus 返回同步周期、租约状态和最近错误分类。
func (h *activityHandler) GetGithubSyncStatus(ctx context.Context, _ *connect.Request[pb.GetGithubSyncStatusRequest]) (*connect.Response[pb.GetGithubSyncStatusResponse], error) {
	value, err := h.store.Status(ctx)
	if err != nil {
		return nil, err
	}
	return connect.NewResponse(&pb.GetGithubSyncStatusResponse{Status: syncMessage(value)}), nil
}

// RefreshGithubActivity 登记一次可重放的刷新任务，由定时 worker 抓取。
func (h *activityHandler) RefreshGithubActivity(ctx context.Context, req *connect.Request[pb.RefreshGithubActivityRequest]) (*connect.Response[pb.RefreshGithubActivityResponse], error) {
	command, err := resourceCommand(ctx, req.Spec().Procedure, req.Msg.GetMutation(), false, struct{}{})
	if err != nil {
		return nil, err
	}
	value, err := h.store.Queue(ctx, command)
	if err != nil {
		return nil, err
	}
	return connect.NewResponse(&pb.RefreshGithubActivityResponse{Status: syncMessage(value)}), nil
}

// syncMessage 保留未运行时的时间戳缺省状态。
func syncMessage(value activity.Status) *pb.SyncStatus {
	return &pb.SyncStatus{Login: value.Login, Running: value.Running, LastErrorCode: value.ErrorCode,
		LastAttemptAt: optionalTime(value.LastAttempt), LastSuccessAt: optionalTime(value.LastSuccess), NextAttemptAt: optionalTime(value.NextAttempt)}
}

// optionalTime 仅转换数据库中存在的绝对时刻。
func optionalTime(value *time.Time) *timestamppb.Timestamp {
	if value == nil {
		return nil
	}
	return timestamppb.New(*value)
}
