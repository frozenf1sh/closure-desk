/**
 * 音乐管理右栏：当前选中歌单详情、封面补全与曲目拖拽列表。
 */
import { useState } from "preact/hooks";
import type { Playlist, Track } from "../../../gen/closuredesk/music/v1/music_pb.ts";
import { AdminIcon } from "../../shared/ui/AdminIcons.tsx";

export function TrackListPanel({
  playlist,
  tracks,
  missingCoverCount,
  playingTrackId,
  backfilling,
  saving,
  onBackfillCovers,
  onEditPlaylist,
  onDeletePlaylist,
  onAuditionTrack,
  onEditTrack,
  onRemoveTrack,
  onReorderTracks,
}: {
  playlist: Playlist | null;
  tracks: Track[];
  missingCoverCount: number;
  playingTrackId: string | null;
  backfilling: boolean;
  saving: boolean;
  onBackfillCovers: () => void;
  onEditPlaylist: (pl: Playlist) => void;
  onDeletePlaylist: (pl: Playlist) => void;
  onAuditionTrack: (track: Track) => void;
  onEditTrack: (track: Track) => void;
  onRemoveTrack: (track: Track) => void;
  onReorderTracks: (fromIdx: number, toIdx: number) => void;
}) {
  const [dragTrackIdx, setDragTrackIdx] = useState<number | null>(null);

  if (!playlist) {
    return (
      <div class="adm-card">
        <div class="adm-empty">请先在左侧创建一个歌单</div>
      </div>
    );
  }

  return (
    <div class="adm-card">
      <div class="adm-toolbar">
        <div>
          <div class="adm-row" style="gap:8px;margin-bottom:4px">
            {playlist.spec?.badge && (
              <span class="adm-pill is-accent is-mono">{playlist.spec.badge}</span>
            )}
            <h3 style="margin:0;font-size:18px">{playlist.spec?.name}</h3>
          </div>
          <div class="adm-muted">
            {playlist.spec?.subtitle || "暂无简介"} · 共 {tracks.length} 首曲目
          </div>
        </div>
        <div class="adm-row">
          {missingCoverCount > 0 && (
            <button
              type="button"
              class="adm-btn is-sm"
              disabled={backfilling}
              onClick={onBackfillCovers}
            >
              <AdminIcon name="sparkles" size={14} />
              <span>{backfilling ? "补全中…" : `补全封面 (${missingCoverCount})`}</span>
            </button>
          )}
          <button type="button" class="adm-btn is-sm" onClick={() => onEditPlaylist(playlist)}>
            <AdminIcon name="edit" size={13} />
            <span>编辑歌单</span>
          </button>
          <button
            type="button"
            class="adm-icon-btn is-danger"
            title="删除此歌单"
            onClick={() => onDeletePlaylist(playlist)}
          >
            <AdminIcon name="trash" size={14} />
          </button>
        </div>
      </div>

      {tracks.length > 0 ? (
        <div class="adm-track-list">
          {tracks.map((track, idx) => {
            const isPlaying = playingTrackId === track.id;
            return (
              <div
                key={track.id}
                class={`adm-track-row${isPlaying ? " is-playing" : ""}${dragTrackIdx === idx ? " is-dragging" : ""}`}
                data-track-row={track.id}
                draggable
                onDragStart={() => setDragTrackIdx(idx)}
                onDragOver={(e) => e.preventDefault()}
                onDrop={() => {
                  if (dragTrackIdx !== null && dragTrackIdx !== idx) {
                    onReorderTracks(dragTrackIdx, idx);
                  }
                  setDragTrackIdx(null);
                }}
                onDragEnd={() => setDragTrackIdx(null)}
              >
                <span class="adm-drag-handle" title="拖拽调整顺序"><AdminIcon name="drag" size={15} /></span>
                <span class="adm-track-idx">{String(idx + 1).padStart(2, "0")}</span>
                <button
                  type="button"
                  class="adm-track-cover-btn"
                  title="点击试听"
                  onClick={() => onAuditionTrack(track)}
                >
                  {track.coverUrl ? (
                    <img src={track.coverUrl} alt="" referrerpolicy="no-referrer" />
                  ) : (
                    <AdminIcon name="disc" size={20} />
                  )}
                  <span class="adm-track-play-overlay">
                    <AdminIcon name={isPlaying ? "pause" : "play"} size={16} />
                  </span>
                </button>

                <div class="adm-track-meta">
                  <strong>{track.title}</strong>
                  <span>
                    {[track.artist, track.album].filter(Boolean).join(" · ") || "点击左侧封面即可试听并拉取专辑信息"}
                  </span>
                </div>

                <div class="adm-row" style="gap:4px">
                  <button
                    type="button"
                    class="adm-icon-btn"
                    title="编辑歌曲信息"
                    onClick={() => onEditTrack(track)}
                  >
                    <AdminIcon name="edit" size={14} />
                  </button>
                  <button
                    type="button"
                    class="adm-icon-btn is-danger"
                    title="从歌单移出或删除"
                    disabled={saving}
                    onClick={() => onRemoveTrack(track)}
                  >
                    <AdminIcon name="trash" size={14} />
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      ) : (
        <div class="adm-empty">
          这个歌单里还没有歌曲，点击右上角「添加歌曲到本歌单」即可收歌。
        </div>
      )}
    </div>
  );
}
