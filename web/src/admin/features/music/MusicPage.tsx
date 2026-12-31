/**
 * 音乐歌单（/admin/music）—— 歌单中心化管理台主编排页。
 */
import { useEffect, useMemo, useState } from "preact/hooks";
import type { Playlist, Track } from "../../../gen/closuredesk/music/v1/music_pb.ts";
import { resolveSiteUrl } from "../../../shared/url/base.ts";
import { requestConfirm } from "../../shared/bus/confirm-bus.ts";
import { pushToast } from "../../shared/bus/toast-bus.ts";
import { useEscapeClose } from "../../shared/hooks/useEscapeClose.ts";
import { invalidatePublicCache } from "../../shared/lib/cache.ts";
import { diffFieldMask } from "../../shared/lib/field-mask.ts";
import {
  collectAdminPages,
  formatAdminError,
  isAbortError,
  makeMutation,
  musicAdminClient,
  musicReadClient,
} from "../../shared/lib/rpc.ts";
import { AdminIcon } from "../../shared/ui/AdminIcons.tsx";
import { ConflictBanner } from "../../shared/ui/ConflictBanner.tsx";
import { AddSongModal } from "./AddSongModal.tsx";
import { AuditionBar, EditTrackModal, PlaylistFormModal } from "./EditModals.tsx";
import {
  editTrackToMaskObject,
  type AuditionState,
  type EditTrackForm,
  type PlaylistForm,
} from "./model.ts";
import { PlaylistSidebar } from "./PlaylistSidebar.tsx";
import { TrackListPanel } from "./TrackListPanel.tsx";

export function MusicPage() {
  const [tracks, setTracks] = useState<Track[]>([]);
  const [playlists, setPlaylists] = useState<Playlist[]>([]);
  const [activePlId, setActivePlId] = useState("");
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [backfilling, setBackfilling] = useState(false);
  const [error, setError] = useState("");
  const [conflictMsg, setConflictMsg] = useState("");

  const [audition, setAudition] = useState<AuditionState | null>(null);
  const [addOpen, setAddOpen] = useState(false);

  const [plModalOpen, setPlModalOpen] = useState(false);
  const [plInit, setPlInit] = useState<PlaylistForm | null>(null);
  const [plForm, setPlForm] = useState<PlaylistForm>({
    id: "", etag: "", name: "", subtitle: "", badge: "MSR", sortOrder: 0, trackIds: [],
  });

  const [editTrackOpen, setEditTrackOpen] = useState(false);
  const [editTrackInit, setEditTrackInit] = useState<EditTrackForm | null>(null);
  const [editTrackForm, setEditTrackForm] = useState<EditTrackForm | null>(null);

  async function loadLibrary(signal?: AbortSignal) {
    setLoading(true);
    setError("");
    try {
      const [trackList, plList] = await Promise.all([
        collectAdminPages(async (pageToken) => {
          const res = await musicReadClient.listTracks({ page: { pageSize: 100, pageToken } }, { signal });
          return { items: res.tracks, nextPageToken: res.nextPageToken };
        }),
        collectAdminPages(async (pageToken) => {
          const res = await musicReadClient.listPlaylists({ page: { pageSize: 100, pageToken } }, { signal });
          return { items: res.playlists, nextPageToken: res.nextPageToken };
        }),
      ]);
      setTracks(trackList);
      setPlaylists(plList);
      setActivePlId((prev) => (prev && plList.some((p) => p.id === prev) ? prev : (plList[0]?.id ?? "")));
    } catch (err) {
      if (!isAbortError(err)) setError(formatAdminError(err, "加载音乐歌单失败").message);
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    const ctrl = new AbortController();
    void loadLibrary(ctrl.signal);
    return () => ctrl.abort();
  }, []);

  useEscapeClose(addOpen || plModalOpen || editTrackOpen, () => {
    if (editTrackOpen) setEditTrackOpen(false);
    else if (plModalOpen) setPlModalOpen(false);
    else if (addOpen) setAddOpen(false);
  });

  const trackById = useMemo(() => new Map(tracks.map((t) => [t.id, t])), [tracks]);
  const activePlaylist = useMemo(
    () => playlists.find((p) => p.id === activePlId) ?? playlists[0] ?? null,
    [playlists, activePlId],
  );
  const activeTracks = useMemo(() => {
    if (!activePlaylist) return [];
    return (activePlaylist.spec?.trackIds ?? [])
      .map((id) => trackById.get(id))
      .filter((t): t is Track => Boolean(t));
  }, [activePlaylist, trackById]);

  const missingCoverTracks = useMemo(
    () => activeTracks.filter((t) => !t.coverUrl),
    [activeTracks],
  );

  async function updatePlaylistTracks(pl: Playlist, nextTrackIds: string[], toastMsg?: string) {
    setSaving(true);
    setError("");
    setConflictMsg("");
    try {
      const res = await musicAdminClient.updatePlaylist({
        mutation: makeMutation(pl.etag),
        id: pl.id,
        spec: {
          name: pl.spec?.name ?? "",
          subtitle: pl.spec?.subtitle ?? "",
          badge: pl.spec?.badge ?? "",
          sortOrder: pl.spec?.sortOrder ?? 0,
          trackIds: nextTrackIds,
        },
        updateMask: { paths: ["track_ids"] },
      });
      if (res.playlist) {
        setPlaylists((prev) => prev.map((p) => (p.id === res.playlist!.id ? res.playlist! : p)));
        invalidatePublicCache(["music:library"]);
        if (toastMsg) pushToast(toastMsg, "success");
      }
    } catch (err) {
      const info = formatAdminError(err, "更新歌单曲目失败");
      if (info.isConflict) setConflictMsg(info.message);
      else setError(info.message);
    } finally {
      setSaving(false);
    }
  }

  async function auditionTrack(track: Track) {
    try {
      const res = await musicReadClient.resolveTrack({ id: track.id });
      const pb = res.playback;
      if (!pb?.audioUrl) {
        pushToast("未获取到可播放音频地址", "error");
        return;
      }
      if (pb.coverUrl || pb.artist || pb.album) {
        setTracks((prev) =>
          prev.map((t) =>
            t.id === track.id
              ? { ...t, artist: t.artist || pb.artist, album: t.album || pb.album, coverUrl: t.coverUrl || pb.coverUrl }
              : t,
          ),
        );
      }
      setAudition({
        id: track.id,
        title: pb.title || track.title,
        artist: pb.artist || track.artist || "塞壬唱片-MSR",
        coverUrl: pb.coverUrl || track.coverUrl || "",
        audioUrl: resolveSiteUrl(pb.audioUrl),
      });
    } catch (err) {
      pushToast(formatAdminError(err, "试听解析失败").message, "error");
    }
  }

  async function handleBackfillCovers() {
    if (!missingCoverTracks.length || backfilling) return;
    setBackfilling(true);
    let updatedCount = 0;
    for (const track of missingCoverTracks) {
      try {
        const res = await musicReadClient.resolveTrack({ id: track.id });
        const pb = res.playback;
        if (pb && (pb.coverUrl || pb.artist || pb.album)) {
          updatedCount++;
          setTracks((prev) =>
            prev.map((t) =>
              t.id === track.id
                ? { ...t, artist: t.artist || pb.artist, album: t.album || pb.album, coverUrl: t.coverUrl || pb.coverUrl }
                : t,
            ),
          );
        }
      } catch {
        // 单首失败跳过继续补全其余曲目
      }
    }
    setBackfilling(false);
    invalidatePublicCache(["music:library"]);
    pushToast(updatedCount > 0 ? `已补全 ${updatedCount} 首曲目的封面与专辑信息` : "未获取到可补全的封面", "info");
  }

  async function handleRemoveOrDeleteTrack(track: Track) {
    if (!activePlaylist) return;
    const otherPlaylists = playlists.filter((p) => p.id !== activePlaylist.id && p.spec?.trackIds.includes(track.id));
    if (otherPlaylists.length > 0) {
      const ok = await requestConfirm({
        title: "从当前歌单移出",
        message: `《${track.title}》同时也在其他 ${otherPlaylists.length} 个歌单中。确认仅从「${activePlaylist.spec?.name}」移出吗？`,
        confirmText: "移出歌单",
      });
      if (!ok) return;
      const nextIds = (activePlaylist.spec?.trackIds ?? []).filter((id) => id !== track.id);
      await updatePlaylistTracks(activePlaylist, nextIds, "已从当前歌单移出");
      return;
    }

    const ok = await requestConfirm({
      title: "删除歌曲",
      message: `确认将《${track.title}》从「${activePlaylist.spec?.name}」及曲库中移除？`,
      confirmText: "确认删除",
      tone: "danger",
    });
    if (!ok) return;

    setSaving(true);
    try {
      const managed = await musicAdminClient.getManagedTrack({ id: track.id });
      await musicAdminClient.deleteTrack({ mutation: makeMutation(managed.track?.etag || ""), id: track.id });
      setTracks((prev) => prev.filter((t) => t.id !== track.id));
      const refreshed = await musicReadClient.getPlaylist({ id: activePlaylist.id });
      if (refreshed.playlist) {
        setPlaylists((prev) => prev.map((p) => (p.id === refreshed.playlist!.id ? refreshed.playlist! : p)));
      }
      invalidatePublicCache(["music:library"]);
      pushToast(`已删除《${track.title}》`, "success");
    } catch (err) {
      setError(formatAdminError(err, "删除歌曲失败").message);
    } finally {
      setSaving(false);
    }
  }

  async function openEditTrack(track: Track) {
    try {
      const res = await musicAdminClient.getManagedTrack({ id: track.id });
      const mt = res.track;
      if (!mt?.spec) return;
      const provider = mt.spec.source?.provider;
      const form: EditTrackForm = {
        id: mt.id,
        etag: mt.etag,
        title: mt.spec.title,
        artist: mt.spec.artist || "",
        album: mt.spec.album || "",
        coverUrl: mt.spec.coverUrl || "",
        sourceKind: provider?.case === "audioAssetId" ? "audio" : "cid",
        cid: provider?.case === "monsterSirenCid" ? provider.value : "",
        audioAssetId: provider?.case === "audioAssetId" ? provider.value : "",
      };
      setEditTrackInit(form);
      setEditTrackForm({ ...form });
      setEditTrackOpen(true);
    } catch (err) {
      pushToast(formatAdminError(err, "读取曲目详情失败").message, "error");
    }
  }

  async function saveEditedTrack(e: Event) {
    e.preventDefault();
    if (!editTrackInit || !editTrackForm) return;
    const paths = diffFieldMask(
      editTrackToMaskObject(editTrackInit),
      editTrackToMaskObject(editTrackForm),
      ["source"],
    );
    if (!paths.length) {
      setEditTrackOpen(false);
      return;
    }
    setSaving(true);
    try {
      const res = await musicAdminClient.updateTrack({
        mutation: makeMutation(editTrackForm.etag),
        id: editTrackForm.id,
        spec: {
          title: editTrackForm.title.trim(),
          artist: editTrackForm.artist.trim(),
          album: editTrackForm.album.trim(),
          coverUrl: editTrackForm.coverUrl.trim(),
          source: {
            provider: editTrackForm.sourceKind === "cid"
              ? { case: "monsterSirenCid", value: editTrackForm.cid.trim() }
              : { case: "audioAssetId", value: editTrackForm.audioAssetId.trim() },
          },
        },
        updateMask: { paths },
      });
      if (res.track?.spec) {
        setTracks((prev) =>
          prev.map((t) =>
            t.id === res.track!.id
              ? {
                  ...t,
                  title: res.track!.spec!.title,
                  artist: res.track!.spec!.artist,
                  album: res.track!.spec!.album,
                  coverUrl: res.track!.spec!.coverUrl,
                }
              : t,
          ),
        );
        invalidatePublicCache(["music:library"]);
        pushToast("歌曲信息已更新", "success");
        setEditTrackOpen(false);
      }
    } catch (err) {
      pushToast(formatAdminError(err, "保存失败").message, "error");
    } finally {
      setSaving(false);
    }
  }

  function openNewPlaylist() {
    setPlInit(null);
    setPlForm({ id: "", etag: "", name: "", subtitle: "", badge: "MSR", sortOrder: playlists.length, trackIds: [] });
    setPlModalOpen(true);
  }

  function openEditPlaylist(pl: Playlist) {
    const f: PlaylistForm = {
      id: pl.id,
      etag: pl.etag,
      name: pl.spec?.name ?? "",
      subtitle: pl.spec?.subtitle ?? "",
      badge: pl.spec?.badge ?? "",
      sortOrder: pl.spec?.sortOrder ?? 0,
      trackIds: [...(pl.spec?.trackIds ?? [])],
    };
    setPlInit(f);
    setPlForm({ ...f, trackIds: [...f.trackIds] });
    setPlModalOpen(true);
  }

  async function savePlaylistMeta(e: Event) {
    e.preventDefault();
    setSaving(true);
    setError("");
    setConflictMsg("");
    try {
      const spec = {
        name: plForm.name.trim(),
        subtitle: plForm.subtitle.trim(),
        badge: plForm.badge.trim(),
        sortOrder: Number(plForm.sortOrder) || 0,
        trackIds: [...plForm.trackIds],
      };
      if (!plForm.id) {
        const res = await musicAdminClient.createPlaylist({ mutation: makeMutation(), spec });
        if (res.playlist) {
          setPlaylists((prev) => [...prev, res.playlist!]);
          setActivePlId(res.playlist.id);
          invalidatePublicCache(["music:library"]);
          pushToast(`已创建歌单「${spec.name}」`, "success");
          setPlModalOpen(false);
        }
      } else if (plInit) {
        const paths = diffFieldMask(
          { name: plInit.name, subtitle: plInit.subtitle, badge: plInit.badge },
          { name: spec.name, subtitle: spec.subtitle, badge: spec.badge },
        );
        if (!paths.length) {
          setPlModalOpen(false);
          return;
        }
        const res = await musicAdminClient.updatePlaylist({
          mutation: makeMutation(plForm.etag),
          id: plForm.id,
          spec,
          updateMask: { paths },
        });
        if (res.playlist) {
          setPlaylists((prev) => prev.map((p) => (p.id === res.playlist!.id ? res.playlist! : p)));
          invalidatePublicCache(["music:library"]);
          pushToast("歌单信息已更新", "success");
          setPlModalOpen(false);
        }
      }
    } catch (err) {
      const info = formatAdminError(err, "保存歌单失败");
      if (info.isConflict) setConflictMsg(info.message);
      else setError(info.message);
    } finally {
      setSaving(false);
    }
  }

  async function deletePlaylist(pl: Playlist) {
    const ok = await requestConfirm({
      title: `删除歌单「${pl.spec?.name}」`,
      message: "删除歌单不会删除曲库中的歌曲文件，确认继续吗？",
      confirmText: "删除歌单",
      tone: "danger",
    });
    if (!ok) return;
    setSaving(true);
    try {
      await musicAdminClient.deletePlaylist({ mutation: makeMutation(pl.etag), id: pl.id });
      const remaining = playlists.filter((p) => p.id !== pl.id);
      setPlaylists(remaining);
      if (activePlId === pl.id) setActivePlId(remaining[0]?.id ?? "");
      invalidatePublicCache(["music:library"]);
      pushToast("歌单已删除", "success");
    } catch (err) {
      setError(formatAdminError(err, "删除歌单失败").message);
    } finally {
      setSaving(false);
    }
  }

  async function reorderPlaylists(fromIdx: number, toIdx: number) {
    if (fromIdx === toIdx || fromIdx < 0 || toIdx < 0) return;
    const next = [...playlists];
    const [moved] = next.splice(fromIdx, 1);
    next.splice(toIdx, 0, moved);
    setPlaylists(next);
    try {
      const updatedMap = new Map<string, Playlist>();
      for (let i = 0; i < next.length; i++) {
        const pl = next[i];
        if ((pl.spec?.sortOrder ?? 0) === i) continue;
        const res = await musicAdminClient.updatePlaylist({
          mutation: makeMutation(pl.etag),
          id: pl.id,
          spec: {
            name: pl.spec?.name ?? "",
            subtitle: pl.spec?.subtitle ?? "",
            badge: pl.spec?.badge ?? "",
            sortOrder: i,
            trackIds: [...(pl.spec?.trackIds ?? [])],
          },
          updateMask: { paths: ["sort_order"] },
        });
        if (res.playlist) updatedMap.set(res.playlist.id, res.playlist);
      }
      if (updatedMap.size) {
        setPlaylists((prev) => prev.map((p) => updatedMap.get(p.id) ?? p));
        invalidatePublicCache(["music:library"]);
        pushToast("歌单顺序已更新", "success");
      }
    } catch (err) {
      pushToast(formatAdminError(err, "更新歌单顺序失败").message, "error");
      void loadLibrary();
    }
  }

  return (
    <section>
      <div class="adm-page-head">
        <div>
          <h2>音乐歌单</h2>
          <p>先选歌单、再直接在歌单里添加和管理歌曲；支持塞壬 CID 实时预览专辑封面并一键试听。</p>
        </div>
        <div class="adm-head-actions">
          <button type="button" class="adm-btn" onClick={openNewPlaylist} data-new-playlist>
            <AdminIcon name="plus" size={15} />
            <span>新建歌单</span>
          </button>
          {activePlaylist && (
            <button
              type="button"
              class="adm-btn is-primary"
              onClick={() => setAddOpen(true)}
              data-add-song-btn
            >
              <AdminIcon name="plus" size={15} />
              <span>添加歌曲到本歌单</span>
            </button>
          )}
        </div>
      </div>

      <ConflictBanner
        message={conflictMsg}
        onReload={() => void loadLibrary()}
        onDismiss={() => setConflictMsg("")}
      />
      {error && <div class="adm-alert is-danger">{error}</div>}

      {loading && playlists.length === 0 ? (
        <div class="adm-empty">正在读取歌单与唱片库…</div>
      ) : (
        <div class="adm-music-layout">
          <PlaylistSidebar
            playlists={playlists}
            activePlaylistId={activePlaylist?.id ?? ""}
            trackById={trackById}
            onSelect={setActivePlId}
            onNewPlaylist={openNewPlaylist}
            onReorder={(from, to) => void reorderPlaylists(from, to)}
          />

          <TrackListPanel
            playlist={activePlaylist}
            tracks={activeTracks}
            missingCoverCount={missingCoverTracks.length}
            playingTrackId={audition?.id ?? null}
            backfilling={backfilling}
            saving={saving}
            onBackfillCovers={() => void handleBackfillCovers()}
            onEditPlaylist={openEditPlaylist}
            onDeletePlaylist={(pl) => void deletePlaylist(pl)}
            onAuditionTrack={(track) => void auditionTrack(track)}
            onEditTrack={(track) => void openEditTrack(track)}
            onRemoveTrack={(track) => void handleRemoveOrDeleteTrack(track)}
            onReorderTracks={(fromIdx, toIdx) => {
              if (!activePlaylist) return;
              const ids = [...(activePlaylist.spec?.trackIds ?? [])];
              const [moved] = ids.splice(fromIdx, 1);
              ids.splice(toIdx, 0, moved);
              void updatePlaylistTracks(activePlaylist, ids, "播放顺序已调整");
            }}
          />
        </div>
      )}

      <AuditionBar audition={audition} onClose={() => setAudition(null)} />

      {addOpen && (
        <AddSongModal
          open={addOpen}
          activePlaylist={activePlaylist}
          allTracks={tracks}
          saving={saving}
          onClose={() => setAddOpen(false)}
          onSavingChange={setSaving}
          onTrackCreated={(added, updatedPl) => {
            if (added) setTracks((prev) => [...prev, added]);
            if (updatedPl) setPlaylists((prev) => prev.map((p) => (p.id === updatedPl.id ? updatedPl : p)));
          }}
          onReuseTrack={(t) => {
            if (!activePlaylist) return;
            const nextIds = [...(activePlaylist.spec?.trackIds ?? []), t.id];
            void updatePlaylistTracks(activePlaylist, nextIds, `已加入《${t.title}》`);
          }}
          onAudition={setAudition}
        />
      )}

      <PlaylistFormModal
        open={plModalOpen}
        form={plForm}
        saving={saving}
        onChange={setPlForm}
        onSubmit={(e) => void savePlaylistMeta(e)}
        onClose={() => setPlModalOpen(false)}
      />

      <EditTrackModal
        open={editTrackOpen}
        form={editTrackForm}
        saving={saving}
        onChange={setEditTrackForm}
        onSubmit={(e) => void saveEditedTrack(e)}
        onClose={() => setEditTrackOpen(false)}
      />
    </section>
  );
}
