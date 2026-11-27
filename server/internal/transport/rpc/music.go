package rpc

import (
	"context"
	"fmt"
	"log/slog"
	"net/http"
	"net/url"
	"strings"

	"connectrpc.com/connect"
	pb "github.com/frozenf1sh/closure-desk/server/gen/closuredesk/music/v1"
	"github.com/frozenf1sh/closure-desk/server/gen/closuredesk/music/v1/musicv1connect"
	"github.com/frozenf1sh/closure-desk/server/internal/auth"
	"github.com/frozenf1sh/closure-desk/server/internal/edit"
	"github.com/frozenf1sh/closure-desk/server/internal/media"
	"github.com/frozenf1sh/closure-desk/server/internal/music"
	"github.com/frozenf1sh/closure-desk/server/internal/observe"
	"github.com/frozenf1sh/closure-desk/server/internal/pagination"
	"google.golang.org/protobuf/types/known/timestamppb"
)

type musicStore interface {
	Track(context.Context, string) (music.Track, error)
	Tracks(context.Context, pagination.Key, int) ([]music.Track, error)
	CreateTrack(context.Context, edit.Command, music.TrackSpec, string) (music.CreatedTrack, error)
	UpdateTrack(context.Context, edit.Command, string, edit.Patch[music.TrackSpec]) (music.Track, error)
	BackfillTrackMeta(context.Context, string, string, string, string) error
	DeleteTrack(context.Context, edit.Command, string) error
	Playlist(context.Context, string) (music.Playlist, error)
	Playlists(context.Context, pagination.Key, int) ([]music.Playlist, error)
	CreatePlaylist(context.Context, edit.Command, music.PlaylistSpec) (music.Playlist, error)
	UpdatePlaylist(context.Context, edit.Command, string, edit.Patch[music.PlaylistSpec]) (music.Playlist, error)
	DeletePlaylist(context.Context, edit.Command, string) error
}

type musicHandler struct {
	store musicStore
	siren music.Resolver
	base  *url.URL
	key   []byte
}

// MountMusic 开放曲库查询并保护管理命令，解析响应不进入缓存。
func MountMusic(mux *http.ServeMux, store musicStore, siren music.Resolver, base *url.URL, key []byte, sessions *auth.Service, logger *slog.Logger, metrics *observe.Metrics) {
	h := &musicHandler{store, siren, base, key}
	path, handler := musicv1connect.NewMusicServiceHandler(h, resourceOptions(logger, metrics)...)
	mountedPublic(mux, path, handler)
	mux.Handle(musicv1connect.MusicServiceResolveTrackProcedure, cacheControl(handler, "no-store"))
	path, handler = musicv1connect.NewMusicAdminServiceHandler(h, adminOptions(logger, metrics, sessions,
		musicv1connect.MusicAdminServiceGetManagedTrackProcedure,
		musicv1connect.MusicAdminServiceLookupSirenTrackProcedure,
	)...)
	mux.Handle(path, cacheControl(handler, "no-store"))
}

// ListTracks 返回播放列表与后台歌单所需的曲目摘要及封面元信息。
func (h *musicHandler) ListTracks(ctx context.Context, req *connect.Request[pb.ListTracksRequest]) (*connect.Response[pb.ListTracksResponse], error) {
	input := req.Msg.GetPage()
	page, err := pagination.Parse(h.key, "tracks", int(input.GetPageSize()), input.GetPageToken())
	if err != nil {
		return nil, err
	}
	items, err := h.store.Tracks(ctx, page.After, page.Size+1)
	if err != nil {
		return nil, err
	}
	items, token, err := pagination.Finish(page, items, func(x music.Track) pagination.Key { return pagination.Key{At: x.CreatedAt, ID: x.ID} })
	if err != nil {
		return nil, err
	}
	result := &pb.ListTracksResponse{NextPageToken: token}
	for _, item := range items {
		result.Tracks = append(result.Tracks, &pb.Track{
			Id:       item.ID,
			Title:    item.Spec.Title,
			Artist:   item.Spec.Artist,
			Album:    item.Spec.Album,
			CoverUrl: item.Spec.CoverURL,
		})
	}
	return connect.NewResponse(result), nil
}

// ListPlaylists 分页返回有序歌单与各自成员。
func (h *musicHandler) ListPlaylists(ctx context.Context, req *connect.Request[pb.ListPlaylistsRequest]) (*connect.Response[pb.ListPlaylistsResponse], error) {
	input := req.Msg.GetPage()
	page, err := pagination.Parse(h.key, "playlists", int(input.GetPageSize()), input.GetPageToken())
	if err != nil {
		return nil, err
	}
	items, err := h.store.Playlists(ctx, page.After, page.Size+1)
	if err != nil {
		return nil, err
	}
	items, token, err := pagination.Finish(page, items, func(x music.Playlist) pagination.Key { return pagination.Key{Order: x.Spec.SortOrder, ID: x.ID} })
	if err != nil {
		return nil, err
	}
	result := &pb.ListPlaylistsResponse{NextPageToken: token}
	for _, item := range items {
		value, err := playlistMessage(item)
		if err != nil {
			return nil, err
		}
		result.Playlists = append(result.Playlists, value)
	}
	return connect.NewResponse(result), nil
}

// GetPlaylist 读取一张歌单的有序成员及编辑版本。
func (h *musicHandler) GetPlaylist(ctx context.Context, req *connect.Request[pb.GetPlaylistRequest]) (*connect.Response[pb.GetPlaylistResponse], error) {
	id, err := edit.ID(req.Msg.GetId())
	if err != nil {
		return nil, err
	}
	item, err := h.store.Playlist(ctx, id)
	if err != nil {
		return nil, err
	}
	value, err := playlistMessage(item)
	if err != nil {
		return nil, err
	}
	return connect.NewResponse(&pb.GetPlaylistResponse{Playlist: value}), nil
}

// ResolveTrack 只解析已收录曲目的来源；若历史塞壬曲目缺少封面缓存则静默回填。
func (h *musicHandler) ResolveTrack(ctx context.Context, req *connect.Request[pb.ResolveTrackRequest]) (*connect.Response[pb.ResolveTrackResponse], error) {
	id, err := edit.ID(req.Msg.GetId())
	if err != nil {
		return nil, err
	}
	item, err := h.store.Track(ctx, id)
	if err != nil {
		return nil, err
	}
	if item.Spec.Source.AudioID != nil {
		return connect.NewResponse(&pb.ResolveTrackResponse{Playback: &pb.Playback{
			Title:    item.Spec.Title,
			Artist:   item.Spec.Artist,
			Album:    item.Spec.Album,
			CoverUrl: item.Spec.CoverURL,
			AudioUrl: media.URL(h.base, *item.Spec.Source.AudioID, false),
		}}), nil
	}
	value, err := h.siren.Resolve(ctx, *item.Spec.Source.CID)
	if err != nil {
		return nil, err
	}
	if (item.Spec.CoverURL == "" && value.CoverURL != "") || (item.Spec.Artist == "" && value.Artist != "") || (item.Spec.Album == "" && value.Album != "") {
		_ = h.store.BackfillTrackMeta(ctx, item.ID, value.Artist, value.Album, value.CoverURL)
	}
	return connect.NewResponse(&pb.ResolveTrackResponse{Playback: playbackMessage(value)}), nil
}

// LookupSirenTrack 供管理员在收录前按 CID 预解析塞壬唱片歌名、专辑封面与试听流。
func (h *musicHandler) LookupSirenTrack(ctx context.Context, req *connect.Request[pb.LookupSirenTrackRequest]) (*connect.Response[pb.LookupSirenTrackResponse], error) {
	cid := strings.TrimSpace(req.Msg.GetMonsterSirenCid())
	if !music.ValidCID(cid) {
		return nil, fmt.Errorf("%w：CID 需为十进制数字字符串", edit.ErrInvalid)
	}
	value, err := h.siren.Resolve(ctx, cid)
	if err != nil {
		return nil, err
	}
	return connect.NewResponse(&pb.LookupSirenTrackResponse{Preview: playbackMessage(value)}), nil
}

// GetManagedTrack 返回真实来源及编辑版本。
func (h *musicHandler) GetManagedTrack(ctx context.Context, req *connect.Request[pb.GetManagedTrackRequest]) (*connect.Response[pb.GetManagedTrackResponse], error) {
	id, err := edit.ID(req.Msg.GetId())
	if err != nil {
		return nil, err
	}
	item, err := h.store.Track(ctx, id)
	if err != nil {
		return nil, err
	}
	value, err := trackMessage(item)
	if err != nil {
		return nil, err
	}
	return connect.NewResponse(&pb.GetManagedTrackResponse{Track: value}), nil
}

func playbackMessage(value music.Playback) *pb.Playback {
	result := &pb.Playback{
		Title:     value.Title,
		Artist:    value.Artist,
		Album:     value.Album,
		AudioUrl:  value.AudioURL,
		CoverUrl:  value.CoverURL,
		LyricsLrc: value.Lyrics,
	}
	if !value.ExpiresAt.IsZero() {
		result.ExpiresAt = timestamppb.New(value.ExpiresAt)
	}
	return result
}

// trackMessage 保留来源 oneof 语义和编辑版本。
func trackMessage(item music.Track) (*pb.ManagedTrack, error) {
	spec, err := responseValue(item.Spec, &pb.TrackSpec{})
	return &pb.ManagedTrack{Id: item.ID, Spec: spec, Etag: etag(item.Version)}, err
}

// playlistMessage 保留歌单成员顺序和集合版本。
func playlistMessage(item music.Playlist) (*pb.Playlist, error) {
	spec, err := responseValue(item.Spec, &pb.PlaylistSpec{})
	return &pb.Playlist{Id: item.ID, Spec: spec, Etag: etag(item.Version)}, err
}

// CreateTrack 登记已校验的曲库资源；可选同步追加至指定歌单末尾。
func (h *musicHandler) CreateTrack(ctx context.Context, req *connect.Request[pb.CreateTrackRequest]) (*connect.Response[pb.CreateTrackResponse], error) {
	spec, err := domainValue[music.TrackSpec](req.Msg.GetSpec())
	if err != nil {
		return nil, err
	}
	spec, err = spec.Normalize()
	if err != nil {
		return nil, err
	}
	playlistID, err := edit.OptionalID(strings.TrimSpace(req.Msg.GetPlaylistId()))
	if err != nil {
		return nil, err
	}
	parameters := struct {
		Spec       music.TrackSpec
		PlaylistID string `json:",omitempty"`
	}{spec, playlistID}
	command, err := resourceCommand(ctx, req.Spec().Procedure, req.Msg.GetMutation(), false, parameters)
	if err != nil {
		return nil, err
	}
	created, err := h.store.CreateTrack(ctx, command, spec, playlistID)
	if err != nil {
		return nil, err
	}
	trackMsg, err := trackMessage(created.Track)
	if err != nil {
		return nil, err
	}
	resp := &pb.CreateTrackResponse{Track: trackMsg}
	if created.Playlist != nil {
		plMsg, err := playlistMessage(*created.Playlist)
		if err != nil {
			return nil, err
		}
		resp.Playlist = plMsg
	}
	return connect.NewResponse(resp), nil
}

// UpdateTrack 对当前版本应用同一事务中的显式修改。
func (h *musicHandler) UpdateTrack(ctx context.Context, req *connect.Request[pb.UpdateTrackRequest]) (*connect.Response[pb.UpdateTrackResponse], error) {
	id, err := edit.ID(req.Msg.GetId())
	if err != nil {
		return nil, err
	}
	spec, err := domainValue[music.TrackSpec](req.Msg.GetSpec())
	if err != nil {
		return nil, err
	}
	patch, err := edit.Select(spec, req.Msg.GetUpdateMask().GetPaths())
	if err != nil {
		return nil, err
	}
	parameters := struct {
		ID    string
		Patch edit.Patch[music.TrackSpec]
	}{id, patch}
	command, err := resourceCommand(ctx, req.Spec().Procedure, req.Msg.GetMutation(), true, parameters)
	if err != nil {
		return nil, err
	}
	item, err := h.store.UpdateTrack(ctx, command, id, patch)
	if err != nil {
		return nil, err
	}
	value, err := trackMessage(item)
	if err != nil {
		return nil, err
	}
	return connect.NewResponse(&pb.UpdateTrackResponse{Track: value}), nil
}

// DeleteTrack 按版本删除曲目，并级联移除歌单成员关系。
func (h *musicHandler) DeleteTrack(ctx context.Context, req *connect.Request[pb.DeleteTrackRequest]) (*connect.Response[pb.DeleteTrackResponse], error) {
	id, err := edit.ID(req.Msg.GetId())
	if err != nil {
		return nil, err
	}
	parameters := id
	command, err := resourceCommand(ctx, req.Spec().Procedure, req.Msg.GetMutation(), true, parameters)
	if err != nil {
		return nil, err
	}
	if err := h.store.DeleteTrack(ctx, command, id); err != nil {
		return nil, err
	}
	return connect.NewResponse(&pb.DeleteTrackResponse{}), nil
}

// CreatePlaylist 登记已校验的歌单资源。
func (h *musicHandler) CreatePlaylist(ctx context.Context, req *connect.Request[pb.CreatePlaylistRequest]) (*connect.Response[pb.CreatePlaylistResponse], error) {
	spec, err := domainValue[music.PlaylistSpec](req.Msg.GetSpec())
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
	item, err := h.store.CreatePlaylist(ctx, command, spec)
	if err != nil {
		return nil, err
	}
	value, err := playlistMessage(item)
	if err != nil {
		return nil, err
	}
	return connect.NewResponse(&pb.CreatePlaylistResponse{Playlist: value}), nil
}

// UpdatePlaylist 对当前版本应用同一事务中的显式修改。
func (h *musicHandler) UpdatePlaylist(ctx context.Context, req *connect.Request[pb.UpdatePlaylistRequest]) (*connect.Response[pb.UpdatePlaylistResponse], error) {
	id, err := edit.ID(req.Msg.GetId())
	if err != nil {
		return nil, err
	}
	spec, err := domainValue[music.PlaylistSpec](req.Msg.GetSpec())
	if err != nil {
		return nil, err
	}
	patch, err := edit.Select(spec, req.Msg.GetUpdateMask().GetPaths())
	if err != nil {
		return nil, err
	}
	parameters := struct {
		ID    string
		Patch edit.Patch[music.PlaylistSpec]
	}{id, patch}
	command, err := resourceCommand(ctx, req.Spec().Procedure, req.Msg.GetMutation(), true, parameters)
	if err != nil {
		return nil, err
	}
	item, err := h.store.UpdatePlaylist(ctx, command, id, patch)
	if err != nil {
		return nil, err
	}
	value, err := playlistMessage(item)
	if err != nil {
		return nil, err
	}
	return connect.NewResponse(&pb.UpdatePlaylistResponse{Playlist: value}), nil
}

// DeletePlaylist 移除歌单及其成员关系，保留曲库中的曲目。
func (h *musicHandler) DeletePlaylist(ctx context.Context, req *connect.Request[pb.DeletePlaylistRequest]) (*connect.Response[pb.DeletePlaylistResponse], error) {
	id, err := edit.ID(req.Msg.GetId())
	if err != nil {
		return nil, err
	}
	parameters := id
	command, err := resourceCommand(ctx, req.Spec().Procedure, req.Msg.GetMutation(), true, parameters)
	if err != nil {
		return nil, err
	}
	if err := h.store.DeletePlaylist(ctx, command, id); err != nil {
		return nil, err
	}
	return connect.NewResponse(&pb.DeletePlaylistResponse{}), nil
}
