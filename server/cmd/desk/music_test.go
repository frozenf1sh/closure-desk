package main

import (
	"slices"
	"testing"

	"connectrpc.com/connect"
	pb "github.com/frozenf1sh/closure-desk/server/gen/closuredesk/music/v1"
	"github.com/frozenf1sh/closure-desk/server/gen/closuredesk/music/v1/musicv1connect"
	"google.golang.org/protobuf/types/known/fieldmaskpb"
)

// TestMusicCatalog 验证前导零、整体切换来源、成员顺序及删除约束。
func TestMusicCatalog(t *testing.T) {
	api := resourceAPI(t)
	ctx, base := t.Context(), api.site.String()+"rpc"
	admin := musicv1connect.NewMusicAdminServiceClient(api.browser, base)
	public := musicv1connect.NewMusicServiceClient(api.anonymous, base, connect.WithHTTPGet())

	makeTrack := func(text, cid string) *pb.ManagedTrack {
		resp, err := admin.CreateTrack(ctx, writeRequest(&pb.CreateTrackRequest{Mutation: mutation(""),
			Spec: &pb.TrackSpec{Title: text, Source: &pb.TrackSource{Provider: &pb.TrackSource_MonsterSirenCid{MonsterSirenCid: cid}}},
		}, api.origin, api.csrf))
		requireOK(t, err)
		return resp.Msg.Track
	}
	a, b := makeTrack("甲", "048738"), makeTrack("乙", "125012")
	if a.Spec.Source.GetMonsterSirenCid() != "048738" {
		t.Fatal("CID 前导零丢失")
	}
	p, err := admin.CreatePlaylist(ctx, writeRequest(&pb.CreatePlaylistRequest{
		Mutation: mutation(""), Spec: &pb.PlaylistSpec{Name: "歌单", TrackIds: []string{b.Id, a.Id}},
	}, api.origin, api.csrf))
	requireOK(t, err)
	list, err := public.GetPlaylist(ctx, connect.NewRequest(&pb.GetPlaylistRequest{Id: p.Msg.Playlist.Id}))
	requireOK(t, err)
	if !slices.Equal(list.Msg.Playlist.Spec.TrackIds, []string{b.Id, a.Id}) {
		t.Fatal("歌单成员未保留输入顺序")
	}

	// 验证在指定歌单内一步创建曲目，并附带持久化封面/歌手元信息。
	createdInPl, err := admin.CreateTrack(ctx, writeRequest(&pb.CreateTrackRequest{
		Mutation:   mutation(""),
		PlaylistId: p.Msg.Playlist.Id,
		Spec: &pb.TrackSpec{
			Title:    "丙",
			Artist:   "塞壬唱片-MSR",
			Album:    "测试专辑",
			CoverUrl: "https://web.hycdn.cn/siren/pic/20260101/abcdef123456.jpg",
			Source:   &pb.TrackSource{Provider: &pb.TrackSource_MonsterSirenCid{MonsterSirenCid: "999001"}},
		},
	}, api.origin, api.csrf))
	requireOK(t, err)
	if createdInPl.Msg.Playlist == nil || !slices.Equal(createdInPl.Msg.Playlist.Spec.TrackIds, []string{b.Id, a.Id, createdInPl.Msg.Track.Id}) {
		t.Fatal("一步创建曲目未追加至目标歌单末尾")
	}

	// 验证删除仍在歌单中的曲目会级联移出歌单，并推进歌单版本号。
	_, err = admin.DeleteTrack(ctx, writeRequest(&pb.DeleteTrackRequest{Id: createdInPl.Msg.Track.Id, Mutation: mutation(createdInPl.Msg.Track.Etag)}, api.origin, api.csrf))
	requireOK(t, err)
	afterDel, err := public.GetPlaylist(ctx, connect.NewRequest(&pb.GetPlaylistRequest{Id: p.Msg.Playlist.Id}))
	requireOK(t, err)
	if !slices.Equal(afterDel.Msg.Playlist.Spec.TrackIds, []string{b.Id, a.Id}) || afterDel.Msg.Playlist.Etag == createdInPl.Msg.Playlist.Etag {
		t.Fatal("级联删除曲目未正确同步歌单成员或版本")
	}

	var asset string
	err = api.db.QueryRow(ctx, `insert into media_assets(id,filename,content_type,source_size,source_sha256,delivered_size,delivered_sha256,
		object_key,staging_key,expires_at,state,created_at) values(gen_random_uuid(),'test.wav','audio/wav',1,repeat('0',64),1,repeat('0',64),
		'objects/test-wav','staging/test-wav',now(),2,now()) returning id::text`).Scan(&asset)
	requireOK(t, err)
	update := &pb.UpdateTrackRequest{Id: a.Id, Mutation: mutation(a.Etag), Spec: &pb.TrackSpec{
		Source: &pb.TrackSource{Provider: &pb.TrackSource_AudioAssetId{AudioAssetId: asset}},
	}, UpdateMask: &fieldmaskpb.FieldMask{Paths: []string{"source.audio_asset_id"}}}
	_, err = admin.UpdateTrack(ctx, writeRequest(update, api.origin, api.csrf))
	requireCode(t, err, connect.CodeInvalidArgument)
	update.UpdateMask.Paths = []string{"source"}
	changed, err := admin.UpdateTrack(ctx, writeRequest(update, api.origin, api.csrf))
	requireOK(t, err)
	if changed.Msg.Track.Spec.Source.GetMonsterSirenCid() != "" || changed.Msg.Track.Spec.Title != "甲" {
		t.Fatal("整体替换来源影响了其他字段")
	}
	resolved, err := public.ResolveTrack(ctx, connect.NewRequest(&pb.ResolveTrackRequest{Id: a.Id}))
	requireOK(t, err)
	if resolved.Msg.Playback.AudioUrl != "/lab/media/"+asset || resolved.Header().Get("Cache-Control") != "no-store" {
		t.Fatal("本地音频未使用媒体入口或解析缓存策略不正确")
	}
}
