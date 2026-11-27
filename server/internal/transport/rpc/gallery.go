package rpc

import (
	"context"
	"log/slog"
	"net/http"
	"net/url"

	"connectrpc.com/connect"
	pb "github.com/frozenf1sh/closure-desk/server/gen/closuredesk/gallery/v1"
	"github.com/frozenf1sh/closure-desk/server/gen/closuredesk/gallery/v1/galleryv1connect"
	"github.com/frozenf1sh/closure-desk/server/internal/auth"
	"github.com/frozenf1sh/closure-desk/server/internal/edit"
	"github.com/frozenf1sh/closure-desk/server/internal/gallery"
	"github.com/frozenf1sh/closure-desk/server/internal/observe"
	"github.com/frozenf1sh/closure-desk/server/internal/pagination"
)

type galleryStore interface {
	List(context.Context, pagination.Key, int) ([]gallery.Artwork, error)
	Get(context.Context, string) (gallery.Artwork, error)
	Create(context.Context, edit.Command, gallery.Spec) (gallery.Artwork, error)
	Update(context.Context, edit.Command, string, edit.Patch[gallery.Spec]) (gallery.Artwork, error)
	Delete(context.Context, edit.Command, string) error
}

type galleryHandler struct {
	store galleryStore
	base  *url.URL
	key   []byte
}

// MountGallery 注册公开作品目录和后台展陈编辑。
func MountGallery(mux *http.ServeMux, store galleryStore, base *url.URL, key []byte, sessions *auth.Service, logger *slog.Logger, metrics *observe.Metrics) {
	h := &galleryHandler{store, base, key}
	path, handler := galleryv1connect.NewGalleryServiceHandler(h, resourceOptions(logger, metrics)...)
	mountedPublic(mux, path, handler)
	path, handler = galleryv1connect.NewGalleryAdminServiceHandler(h, adminOptions(logger, metrics, sessions)...)
	mux.Handle(path, cacheControl(handler, "no-store"))
}

// ListArtworks 分页返回展示元数据和图片。
func (h *galleryHandler) ListArtworks(ctx context.Context, req *connect.Request[pb.ListArtworksRequest]) (*connect.Response[pb.ListArtworksResponse], error) {
	input := req.Msg.GetPage()
	page, err := pagination.Parse(h.key, "artworks", int(input.GetPageSize()), input.GetPageToken())
	if err != nil {
		return nil, err
	}
	items, err := h.store.List(ctx, page.After, page.Size+1)
	if err != nil {
		return nil, err
	}
	items, token, err := pagination.Finish(page, items, func(x gallery.Artwork) pagination.Key {
		return pagination.Key{Order: x.Spec.Details.SortOrder, ID: x.ID}
	})
	if err != nil {
		return nil, err
	}
	out := &pb.ListArtworksResponse{NextPageToken: token}
	for _, item := range items {
		art, err := h.artwork(item)
		if err != nil {
			return nil, err
		}
		out.Artworks = append(out.Artworks, art)
	}
	return connect.NewResponse(out), nil
}

// GetArtwork 读取特定作品及其当前 etag。
func (h *galleryHandler) GetArtwork(ctx context.Context, req *connect.Request[pb.GetArtworkRequest]) (*connect.Response[pb.GetArtworkResponse], error) {
	id, err := edit.ID(req.Msg.GetId())
	if err != nil {
		return nil, err
	}
	item, err := h.store.Get(ctx, id)
	if err != nil {
		return nil, err
	}
	art, err := h.artwork(item)
	if err != nil {
		return nil, err
	}
	return connect.NewResponse(&pb.GetArtworkResponse{Artwork: art}), nil
}

// artwork 把作品的焦点存在性、来源和图片映射为展示视图。
func (h *galleryHandler) artwork(item gallery.Artwork) (*pb.Artwork, error) {
	details, err := responseValue(item.Spec.Details, &pb.ArtworkDetails{})
	return &pb.Artwork{Id: item.ID, Details: details, Image: fileRef(h.base, item.Spec.ImageID, item.ImageType), Etag: etag(item.Version)}, err
}

// CreateArtwork 登记已校验的新资源与引用。
func (h *galleryHandler) CreateArtwork(ctx context.Context, req *connect.Request[pb.CreateArtworkRequest]) (*connect.Response[pb.CreateArtworkResponse], error) {
	spec, err := domainValue[gallery.Spec](req.Msg.GetSpec())
	if err != nil {
		return nil, err
	}
	spec, err = spec.Normalize()
	if err != nil {
		return nil, err
	}
	parameters := spec
	command, err := resourceCommand(ctx, req.Spec().Procedure, req.Msg.GetMutation(), false, parameters)
	if err != nil {
		return nil, err
	}
	item, err := h.store.Create(ctx, command, spec)
	if err != nil {
		return nil, err
	}
	value, err := h.artwork(item)
	if err != nil {
		return nil, err
	}
	return connect.NewResponse(&pb.CreateArtworkResponse{Artwork: value}), nil
}

// UpdateArtwork 按掩码修改资源并保留未选中字段。
func (h *galleryHandler) UpdateArtwork(ctx context.Context, req *connect.Request[pb.UpdateArtworkRequest]) (*connect.Response[pb.UpdateArtworkResponse], error) {
	id, err := edit.ID(req.Msg.GetId())
	if err != nil {
		return nil, err
	}
	spec, err := domainValue[gallery.Spec](req.Msg.GetSpec())
	if err != nil {
		return nil, err
	}
	patch, err := edit.Select(spec, req.Msg.GetUpdateMask().GetPaths())
	if err != nil {
		return nil, err
	}
	parameters := struct {
		ID    string
		Patch edit.Patch[gallery.Spec]
	}{id, patch}
	command, err := resourceCommand(ctx, req.Spec().Procedure, req.Msg.GetMutation(), true, parameters)
	if err != nil {
		return nil, err
	}
	item, err := h.store.Update(ctx, command, id, patch)
	if err != nil {
		return nil, err
	}
	value, err := h.artwork(item)
	if err != nil {
		return nil, err
	}
	return connect.NewResponse(&pb.UpdateArtworkResponse{Artwork: value}), nil
}

// DeleteArtwork 按版本删除资源并释放引用。
func (h *galleryHandler) DeleteArtwork(ctx context.Context, req *connect.Request[pb.DeleteArtworkRequest]) (*connect.Response[pb.DeleteArtworkResponse], error) {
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
	return connect.NewResponse(&pb.DeleteArtworkResponse{}), nil
}
