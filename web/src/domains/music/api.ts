/**
 * Music 领域公开只读客户端与模型投影（对应后端 server/internal/music）。
 */
import { createClient } from "@connectrpc/connect";
import { timestampDate } from "@bufbuild/protobuf/wkt";
import { MusicService } from "../../gen/closuredesk/music/v1/music_pb.ts";
import { MEDIUM_TTL, publicApiCache, publicTransport } from "../../shared/api/public-transport.ts";
import { collectPages } from "../../shared/api/rpc-helpers.ts";
import { resolveAssetUrl } from "../../shared/url/base.ts";

export const musicClient = createClient(MusicService, publicTransport);

export interface MusicTrackItem {
  id: string;
  title: string;
  artist: string;
  album: string;
  coverUrl: string;
  folder: string;
}

export interface MusicPlaylistItem {
  id: string;
  name: string;
  subtitle: string;
  badge: string;
  tracks: MusicTrackItem[];
}

export interface ResolvedPlayback {
  title: string;
  artist: string;
  album: string;
  source: string;
  cover: string;
  lyrics: string;
  expiresAtMs: number;
}

/** 从本地持久化缓存同步窥视曲库与歌单快照。 */
export function peekMusicLibrary(): { tracks: MusicTrackItem[]; playlists: MusicPlaylistItem[] } | undefined {
  return publicApiCache.peekStale("music:library");
}

/** 并行分页拉取曲目与歌单，多于一张歌单时按设计动态生成虚拟「全部曲目」合集。 */
export function fetchMusicLibrary(signal?: AbortSignal): Promise<{
  tracks: MusicTrackItem[];
  playlists: MusicPlaylistItem[];
}> {
  return publicApiCache.getOrFetch(
    "music:library",
    async (reqSignal) => {
      const [rawTracks, rawPlaylists] = await Promise.all([
        collectPages(async (pageToken) => {
          const res = await musicClient.listTracks({ page: { pageSize: 100, pageToken } }, { signal: reqSignal });
          return { items: res.tracks, nextPageToken: res.nextPageToken };
        }),
        collectPages(async (pageToken) => {
          const res = await musicClient.listPlaylists({ page: { pageSize: 100, pageToken } }, { signal: reqSignal });
          return { items: res.playlists, nextPageToken: res.nextPageToken };
        }),
      ]);

      const trackById = new Map<string, MusicTrackItem>();
      const allTracks: MusicTrackItem[] = rawTracks.map((t) => {
        const item: MusicTrackItem = {
          id: t.id,
          title: t.title,
          artist: t.artist || "",
          album: t.album || "",
          coverUrl: t.coverUrl || "",
          folder: "",
        };
        trackById.set(t.id, item);
        return item;
      });

      const playlists: MusicPlaylistItem[] = rawPlaylists.map((pl) => {
        const name = pl.spec?.name || "未命名歌单";
        const members: MusicTrackItem[] = [];
        for (const trackId of pl.spec?.trackIds ?? []) {
          const track = trackById.get(trackId);
          if (track) {
            if (!track.folder) track.folder = name;
            members.push(track);
          }
        }
        return {
          id: pl.id,
          name,
          subtitle: pl.spec?.subtitle || "精选歌单",
          badge: pl.spec?.badge || "LIST",
          tracks: members,
        };
      });

      if (playlists.length > 1 && allTracks.length > 0) {
        playlists.push({
          id: "__all__",
          name: "全部曲目",
          subtitle: "全站收录曲库合集",
          badge: "ALL",
          tracks: [...allTracks],
        });
      }

      return { tracks: allTracks, playlists };
    },
    { memoryTtlMs: MEDIUM_TTL, persistTtlMs: MEDIUM_TTL, signal },
  );
}

/** 解析单首曲目的实时播放地址、封面、歌词及缓存有效期。 */
export async function resolveTrackPlayback(id: string, signal?: AbortSignal): Promise<ResolvedPlayback> {
  const res = await musicClient.resolveTrack({ id }, { signal });
  const pb = res.playback;
  if (!pb?.audioUrl) throw new Error("曲目缺少可播放音频地址");
  const expiresAtMs = pb.expiresAt ? timestampDate(pb.expiresAt).getTime() : 0;
  return {
    title: pb.title,
    artist: pb.artist,
    album: pb.album,
    source: resolveAssetUrl(pb.audioUrl),
    cover: pb.coverUrl || "",
    lyrics: pb.lyricsLrc || "",
    expiresAtMs,
  };
}
