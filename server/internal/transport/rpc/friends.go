package rpc

import (
	"context"
	"log/slog"
	"net/http"
	"net/url"

	"connectrpc.com/connect"
	pb "github.com/frozenf1sh/closure-desk/server/gen/closuredesk/friends/v1"
	"github.com/frozenf1sh/closure-desk/server/gen/closuredesk/friends/v1/friendsv1connect"
	"github.com/frozenf1sh/closure-desk/server/internal/auth"
	"github.com/frozenf1sh/closure-desk/server/internal/edit"
	"github.com/frozenf1sh/closure-desk/server/internal/friends"
	"github.com/frozenf1sh/closure-desk/server/internal/observe"
	"github.com/frozenf1sh/closure-desk/server/internal/pagination"
)

type friendsStore interface {
	List(context.Context, pagination.Key, int) ([]friends.Friend, error)
	Get(context.Context, string) (friends.Friend, error)
	Create(context.Context, edit.Command, friends.Spec) (friends.Friend, error)
	Update(context.Context, edit.Command, string, edit.Patch[friends.Spec]) (friends.Friend, error)
	Delete(context.Context, edit.Command, string) error
	GetOwnerPass(context.Context) (friends.OwnerPass, error)
	UpdateOwnerPass(context.Context, edit.Command, edit.Patch[friends.OwnerPassSpec]) (friends.OwnerPass, error)
}

type friendsHandler struct {
	store friendsStore
	base  *url.URL
	key   []byte
}

// MountFriends 注册友链通行证与站主名片的公开查询及管理命令。
func MountFriends(mux *http.ServeMux, store friendsStore, base *url.URL, key []byte, sessions *auth.Service, logger *slog.Logger, metrics *observe.Metrics) {
	h := &friendsHandler{store, base, key}
	path, handler := friendsv1connect.NewFriendsServiceHandler(h, resourceOptions(logger, metrics)...)
	mountedPublic(mux, path, handler)
	path, handler = friendsv1connect.NewFriendsAdminServiceHandler(h, adminOptions(logger, metrics, sessions)...)
	mux.Handle(path, cacheControl(handler, "no-store"))
}

// ListFriends 按排序键分页返回友链通行证列表。
func (h *friendsHandler) ListFriends(ctx context.Context, req *connect.Request[pb.ListFriendsRequest]) (*connect.Response[pb.ListFriendsResponse], error) {
	input := req.Msg.GetPage()
	page, err := pagination.Parse(h.key, "friends", int(input.GetPageSize()), input.GetPageToken())
	if err != nil {
		return nil, err
	}
	items, err := h.store.List(ctx, page.After, page.Size+1)
	if err != nil {
		return nil, err
	}
	items, token, err := pagination.Finish(page, items, func(x friends.Friend) pagination.Key {
		return pagination.Key{Order: x.Spec.Details.SortOrder, ID: x.ID}
	})
	if err != nil {
		return nil, err
	}
	out := &pb.ListFriendsResponse{NextPageToken: token}
	for _, item := range items {
		card, err := h.friend(item)
		if err != nil {
			return nil, err
		}
		out.Friends = append(out.Friends, card)
	}
	return connect.NewResponse(out), nil
}

// GetFriend 读取单条友链通行证及其编辑版本。
func (h *friendsHandler) GetFriend(ctx context.Context, req *connect.Request[pb.GetFriendRequest]) (*connect.Response[pb.GetFriendResponse], error) {
	id, err := edit.ID(req.Msg.GetId())
	if err != nil {
		return nil, err
	}
	item, err := h.store.Get(ctx, id)
	if err != nil {
		return nil, err
	}
	card, err := h.friend(item)
	if err != nil {
		return nil, err
	}
	return connect.NewResponse(&pb.GetFriendResponse{Friend: card}), nil
}

// GetOwnerPass 读取站主名片通行证单例及其编辑版本。
func (h *friendsHandler) GetOwnerPass(ctx context.Context, _ *connect.Request[pb.GetOwnerPassRequest]) (*connect.Response[pb.GetOwnerPassResponse], error) {
	item, err := h.store.GetOwnerPass(ctx)
	if err != nil {
		return nil, err
	}
	pass, err := h.ownerPass(item)
	if err != nil {
		return nil, err
	}
	return connect.NewResponse(&pb.GetOwnerPassResponse{OwnerPass: pass}), nil
}

// CreateFriend 登记新的友链通行证及其可选头像引用。
func (h *friendsHandler) CreateFriend(ctx context.Context, req *connect.Request[pb.CreateFriendRequest]) (*connect.Response[pb.CreateFriendResponse], error) {
	spec, err := domainValue[friends.Spec](req.Msg.GetSpec())
	if err != nil {
		return nil, err
	}
	spec, err = spec.Normalize()
	if err != nil {
		return nil, err
	}
	command, err := resourceCommand(ctx, req.Spec().Procedure, req.Msg.GetMutation(), false, spec)
	if err != nil {
		return nil, err
	}
	item, err := h.store.Create(ctx, command, spec)
	if err != nil {
		return nil, err
	}
	card, err := h.friend(item)
	if err != nil {
		return nil, err
	}
	return connect.NewResponse(&pb.CreateFriendResponse{Friend: card}), nil
}

// UpdateFriend 按字段掩码局部更新友链通行证。
func (h *friendsHandler) UpdateFriend(ctx context.Context, req *connect.Request[pb.UpdateFriendRequest]) (*connect.Response[pb.UpdateFriendResponse], error) {
	id, err := edit.ID(req.Msg.GetId())
	if err != nil {
		return nil, err
	}
	spec, err := domainValue[friends.Spec](req.Msg.GetSpec())
	if err != nil {
		return nil, err
	}
	patch, err := edit.Select(spec, req.Msg.GetUpdateMask().GetPaths())
	if err != nil {
		return nil, err
	}
	parameters := struct {
		ID    string
		Patch edit.Patch[friends.Spec]
	}{id, patch}
	command, err := resourceCommand(ctx, req.Spec().Procedure, req.Msg.GetMutation(), true, parameters)
	if err != nil {
		return nil, err
	}
	item, err := h.store.Update(ctx, command, id, patch)
	if err != nil {
		return nil, err
	}
	card, err := h.friend(item)
	if err != nil {
		return nil, err
	}
	return connect.NewResponse(&pb.UpdateFriendResponse{Friend: card}), nil
}

// DeleteFriend 按乐观锁版本删除友链并释放头像引用。
func (h *friendsHandler) DeleteFriend(ctx context.Context, req *connect.Request[pb.DeleteFriendRequest]) (*connect.Response[pb.DeleteFriendResponse], error) {
	id, err := edit.ID(req.Msg.GetId())
	if err != nil {
		return nil, err
	}
	command, err := resourceCommand(ctx, req.Spec().Procedure, req.Msg.GetMutation(), true, id)
	if err != nil {
		return nil, err
	}
	if err := h.store.Delete(ctx, command, id); err != nil {
		return nil, err
	}
	return connect.NewResponse(&pb.DeleteFriendResponse{}), nil
}

// UpdateOwnerPass 按字段掩码更新站主名片通行证单例。
func (h *friendsHandler) UpdateOwnerPass(ctx context.Context, req *connect.Request[pb.UpdateOwnerPassRequest]) (*connect.Response[pb.UpdateOwnerPassResponse], error) {
	spec, err := domainValue[friends.OwnerPassSpec](req.Msg.GetSpec())
	if err != nil {
		return nil, err
	}
	patch, err := edit.Select(spec, req.Msg.GetUpdateMask().GetPaths())
	if err != nil {
		return nil, err
	}
	command, err := resourceCommand(ctx, req.Spec().Procedure, req.Msg.GetMutation(), true, patch)
	if err != nil {
		return nil, err
	}
	item, err := h.store.UpdateOwnerPass(ctx, command, patch)
	if err != nil {
		return nil, err
	}
	pass, err := h.ownerPass(item)
	if err != nil {
		return nil, err
	}
	return connect.NewResponse(&pb.UpdateOwnerPassResponse{OwnerPass: pass}), nil
}

func (h *friendsHandler) friend(item friends.Friend) (*pb.Friend, error) {
	details, err := responseValue(item.Spec.Details, &pb.FriendDetails{})
	return &pb.Friend{
		Id:      item.ID,
		Details: details,
		Avatar:  fileRef(h.base, item.Spec.AvatarID, item.AvatarType),
		Etag:    etag(item.Version),
	}, err
}

func (h *friendsHandler) ownerPass(item friends.OwnerPass) (*pb.OwnerPass, error) {
	details, err := responseValue(item.Spec.Details, &pb.OwnerPassDetails{})
	return &pb.OwnerPass{
		Details: details,
		Avatar:  fileRef(h.base, item.Spec.AvatarID, item.AvatarType),
		Etag:    etag(item.Version),
	}, err
}
