/**
 * 音乐歌单管理模型与 Proto 转换辅助。
 */
import { create } from "@bufbuild/protobuf";
import type { ManagedTrack } from "../../../gen/closuredesk/music/v1/admin_pb.ts";
import { TrackSchema, type Track } from "../../../gen/closuredesk/music/v1/music_pb.ts";

export type AddSongTab = "siren" | "library" | "upload";

export interface SirenPreview {
  cid: string;
  title: string;
  artist: string;
  album: string;
  coverUrl: string;
  audioUrl: string;
}

export interface PlaylistForm {
  id: string;
  etag: string;
  name: string;
  subtitle: string;
  badge: string;
  sortOrder: number;
  trackIds: string[];
}

export interface EditTrackForm {
  id: string;
  etag: string;
  title: string;
  artist: string;
  album: string;
  coverUrl: string;
  sourceKind: "cid" | "audio";
  cid: string;
  audioAssetId: string;
}

export interface AuditionState {
  id: string;
  title: string;
  artist: string;
  coverUrl: string;
  audioUrl: string;
}

/** 将管理接口返回的 ManagedTrack 投影为列表展示用的标准 Track 消息。 */
export function managedTrackToSummary(
  managed: ManagedTrack,
  fallback: { title?: string; artist?: string; album?: string; coverUrl?: string } = {},
): Track {
  return create(TrackSchema, {
    id: managed.id,
    title: managed.spec?.title || fallback.title || "",
    artist: managed.spec?.artist || fallback.artist || "",
    album: managed.spec?.album || fallback.album || "",
    coverUrl: managed.spec?.coverUrl || fallback.coverUrl || "",
  });
}

export function editTrackToMaskObject(form: EditTrackForm): Record<string, unknown> {
  return {
    title: form.title.trim(),
    artist: form.artist.trim(),
    album: form.album.trim(),
    coverUrl: form.coverUrl.trim(),
    source: form.sourceKind === "cid"
      ? { monsterSirenCid: form.cid.trim() }
      : { audioAssetId: form.audioAssetId.trim() },
  };
}
