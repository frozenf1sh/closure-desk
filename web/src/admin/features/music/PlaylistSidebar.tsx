/**
 * 音乐管理左栏：歌单切换与拖拽排序。
 */
import { useState } from "preact/hooks";
import type { Playlist, Track } from "../../../gen/closuredesk/music/v1/music_pb.ts";
import { AdminIcon } from "../../shared/ui/AdminIcons.tsx";

export function PlaylistSidebar({
  playlists,
  activePlaylistId,
  trackById,
  onSelect,
  onNewPlaylist,
  onReorder,
}: {
  playlists: Playlist[];
  activePlaylistId: string;
  trackById: Map<string, Track>;
  onSelect: (id: string) => void;
  onNewPlaylist: () => void;
  onReorder: (fromIdx: number, toIdx: number) => void;
}) {
  const [dragPlIdx, setDragPlIdx] = useState<number | null>(null);

  return (
    <aside class="adm-playlist-panel" aria-label="歌单列表">
      <div class="adm-card-head" style="margin-bottom:6px">
        <h3>全部歌单（{playlists.length}）</h3>
        <button type="button" class="adm-icon-btn" title="新建歌单" onClick={onNewPlaylist}>
          <AdminIcon name="plus" size={15} />
        </button>
      </div>
      <div class="adm-subtle" style="margin-bottom:8px">拖拽歌单可调整书桌播放器内的切换顺序</div>

      <div class="adm-playlist-list">
        {playlists.map((pl, idx) => {
          const isActive = activePlaylistId === pl.id;
          const firstTrack = (pl.spec?.trackIds ?? []).map((id) => trackById.get(id)).find((t) => t?.coverUrl);
          return (
            <button
              key={pl.id}
              type="button"
              class={`adm-playlist-card${isActive ? " is-active" : ""}`}
              data-playlist-card={pl.id}
              draggable
              onDragStart={() => setDragPlIdx(idx)}
              onDragOver={(e) => e.preventDefault()}
              onDrop={() => {
                if (dragPlIdx !== null) onReorder(dragPlIdx, idx);
                setDragPlIdx(null);
              }}
              onDragEnd={() => setDragPlIdx(null)}
              onClick={() => onSelect(pl.id)}
            >
              <div class="adm-playlist-cover-mini">
                {firstTrack?.coverUrl ? (
                  <img src={firstTrack.coverUrl} alt="" referrerpolicy="no-referrer" />
                ) : (
                  <AdminIcon name="disc" size={20} />
                )}
              </div>
              <div class="adm-playlist-info">
                <strong>{pl.spec?.name || "未命名歌单"}</strong>
                <span>
                  {pl.spec?.badge ? `${pl.spec.badge} · ` : ""}
                  {pl.spec?.trackIds.length ?? 0} 首
                </span>
              </div>
            </button>
          );
        })}
        {playlists.length === 0 && (
          <p class="adm-empty" style="margin:6px 0;padding:22px 12px">先创建一个歌单开始收歌吧</p>
        )}
      </div>
    </aside>
  );
}
