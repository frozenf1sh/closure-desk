package rpc

import (
	"context"
	"log/slog"
	"math"
	"net/http"
	"strconv"

	"connectrpc.com/connect"
	commonv1 "github.com/frozenf1sh/closure-desk/server/gen/closuredesk/common/v1"
	mediav1 "github.com/frozenf1sh/closure-desk/server/gen/closuredesk/media/v1"
	"github.com/frozenf1sh/closure-desk/server/gen/closuredesk/media/v1/mediav1connect"
	"github.com/frozenf1sh/closure-desk/server/internal/auth"
	"github.com/frozenf1sh/closure-desk/server/internal/media"
	"github.com/frozenf1sh/closure-desk/server/internal/observe"
	"google.golang.org/protobuf/types/known/timestamppb"
)

type mediaHandler struct{ service *media.Service }

// MountMedia 注册完整的媒体管理 RPC，并对整组接口要求管理员会话。
func MountMedia(mux *http.ServeMux, service *media.Service, sessions *auth.Service, logger *slog.Logger, metrics *observe.Metrics) {
	prefix, handler := mediav1connect.NewMediaAdminServiceHandler(&mediaHandler{service},
		connect.WithReadMaxBytes(64<<10),
		connect.WithInterceptors(translateErrors(logger, metrics), authorizeAdmin(sessions,
			mediav1connect.MediaAdminServiceListAssetsProcedure,
			mediav1connect.MediaAdminServiceGetAssetProcedure,
			mediav1connect.MediaAdminServiceGetAssetPreviewProcedure,
		)),
	)
	mux.Handle(prefix, cacheControl(handler, "no-store"))
}

// BeginUpload 创建上传意图并给浏览器提供暂存 PUT 目标。
func (h *mediaHandler) BeginUpload(ctx context.Context, req *connect.Request[mediav1.BeginUploadRequest]) (*connect.Response[mediav1.BeginUploadResponse], error) {
	i := req.Msg
	if i.GetSizeBytes() > math.MaxInt64 {
		return nil, media.ErrInvalid
	}
	asset, target, err := h.service.Begin(ctx, mediaEdit(ctx, "", i.GetMutation()), media.Spec{
		Filename: i.GetFilename(), ContentType: i.GetContentType(), Size: int64(i.GetSizeBytes()), SHA256: i.GetSha256Hex(),
	})
	if err != nil {
		return nil, err
	}
	return connect.NewResponse(&mediav1.BeginUploadResponse{
		Asset: assetMessage(asset), Target: &mediav1.UploadTarget{
			Url: target.URL, Headers: target.Headers, ExpiresAt: timestamppb.New(target.ExpiresAt),
		},
	}), nil
}

// CompleteUpload 校验暂存字节，并返回最终就绪或拒绝状态。
func (h *mediaHandler) CompleteUpload(ctx context.Context, req *connect.Request[mediav1.CompleteUploadRequest]) (*connect.Response[mediav1.CompleteUploadResponse], error) {
	a, err := h.service.Complete(ctx, mediaEdit(ctx, req.Msg.GetAssetId(), req.Msg.GetMutation()))
	if err != nil {
		return nil, err
	}
	return connect.NewResponse(&mediav1.CompleteUploadResponse{Asset: assetMessage(a)}), nil
}

// ListAssets 按状态和创建顺序分页查询媒体库。
func (h *mediaHandler) ListAssets(ctx context.Context, req *connect.Request[mediav1.ListAssetsRequest]) (*connect.Response[mediav1.ListAssetsResponse], error) {
	p, state := req.Msg.GetPage(), req.Msg.GetState()
	if state < 0 || state > mediav1.AssetState_ASSET_STATE_EXPIRED {
		return nil, media.ErrInvalid
	}
	assets, token, err := h.service.List(ctx, media.State(state), int(p.GetPageSize()), p.GetPageToken())
	if err != nil {
		return nil, err
	}
	result := &mediav1.ListAssetsResponse{NextPageToken: token}
	for _, a := range assets {
		result.Assets = append(result.Assets, assetMessage(a))
	}
	return connect.NewResponse(result), nil
}

// GetAsset 读取管理员所需的文件声明或交付信息。
func (h *mediaHandler) GetAsset(ctx context.Context, req *connect.Request[mediav1.GetAssetRequest]) (*connect.Response[mediav1.GetAssetResponse], error) {
	a, err := h.service.Get(ctx, req.Msg.GetId())
	if err != nil {
		return nil, err
	}
	return connect.NewResponse(&mediav1.GetAssetResponse{Asset: assetMessage(a)}), nil
}

// GetAssetPreview 返回仅在当前管理会话有效期间可访问的私有路径。
func (h *mediaHandler) GetAssetPreview(ctx context.Context, req *connect.Request[mediav1.GetAssetPreviewRequest]) (*connect.Response[mediav1.GetAssetPreviewResponse], error) {
	a, err := h.service.Read(ctx, req.Msg.GetId(), true)
	if err != nil {
		return nil, err
	}
	return connect.NewResponse(&mediav1.GetAssetPreviewResponse{
		Url: h.service.AssetURL(a.ID, true), ExpiresAt: timestamppb.New(currentPrincipal(ctx).ExpiresAt),
	}), nil
}

// DeleteAsset 删除无引用的媒体并登记后台回收。
func (h *mediaHandler) DeleteAsset(ctx context.Context, req *connect.Request[mediav1.DeleteAssetRequest]) (*connect.Response[mediav1.DeleteAssetResponse], error) {
	if err := h.service.Delete(ctx, mediaEdit(ctx, req.Msg.GetId(), req.Msg.GetMutation())); err != nil {
		return nil, err
	}
	return connect.NewResponse(&mediav1.DeleteAssetResponse{}), nil
}

// mediaEdit 将可信身份和客户端并发字段组成媒体命令。
func mediaEdit(ctx context.Context, id string, mutation *commonv1.Mutation) media.Edit {
	return media.Edit{Actor: currentPrincipal(ctx).Actor, ID: id, Etag: mutation.GetExpectedEtag(), RequestID: mutation.GetRequestId()}
}

// assetMessage 就绪前展示声明，验证成功后展示实际交付字节。
func assetMessage(asset media.Asset) *mediav1.Asset {
	size, hash := asset.Size, asset.SHA256
	if asset.State == media.Ready {
		size, hash = asset.DeliveredSize, asset.DeliveredSHA
	}
	return &mediav1.Asset{
		Id: asset.ID, Filename: asset.Filename, ContentType: asset.ContentType,
		SizeBytes: uint64(size), Sha256Hex: hash, State: mediav1.AssetState(asset.State),
		Etag: strconv.FormatInt(asset.Version, 10), CreatedAt: timestamppb.New(asset.CreatedAt),
	}
}
