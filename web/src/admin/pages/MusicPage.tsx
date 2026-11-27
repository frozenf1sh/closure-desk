/**
 * 音乐歌单（/admin/music）—— 歌单中心化管理台：
 * - 左栏切换歌单（支持拖拽排序与新建/编辑），右栏直接管理歌单内的歌曲；
 * - 点击「+ 添加歌曲」支持输入塞壬唱片 CID 或官网链接，实时拉取高清封面、官方歌名、歌手与专辑并一步加入当前歌单；
 * - 列表内展示专辑封面缩略图，支持点击封面试听、拖拽排序、移出本歌单或彻底删除；
 * - 历史缺少封面的塞壬曲目支持一键补全专辑封面。
 */
import { useEffect, useMemo, useState } from "preact/hooks";
import type { Playlist, Track } from "../../gen/closuredesk/music/v1/music_pb.ts";
import { AdminIcon } from "../components/AdminIcons.tsx";
import { requestConfirm } from "../components/ConfirmDialog.tsx";
import { ConflictBanner } from "../components/ConflictBanner.tsx";
import { MediaPickerModal } from "../components/MediaPickerModal.tsx";
import { pushToast } from "../components/Toast.tsx";
import { resolveSiteUrl } from "../lib/base.ts";
import { invalidatePublicCache } from "../lib/cache.ts";
import { diffFieldMask } from "../lib/field-mask.ts";
import {
  collectAdminPages,
  formatAdminError,
  isAbortError,
  makeMutation,
  musicAdminClient,
  musicReadClient,
} from "../lib/rpc.ts";
import { extractSirenCid } from "../lib/slug.ts";

type AddSongTab = "siren" | "library" | "upload";

interface SirenPreview {
  cid: string;
  title: string;
  artist: string;
  album: string;
  coverUrl: string;
  audioUrl: string;
}

interface PlaylistForm {
  id: string;
  etag: string;
  name: string;
  subtitle: string;
  badge: string;
  sortOrder: number;
  trackIds: string[];
}

interface EditTrackForm {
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

export function MusicPage() {
  const [tracks, setTracks] = useState<Track[]>([]);
  const [playlists, setPlaylists] = useState<Playlist[]>([]);
  const [activePlId, setActivePlId] = useState("");
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [backfilling, setBackfilling] = useState(false);
  const [error, setError] = useState("");
  const [conflictMsg, setConflictMsg] = useState("");

  // 底部试听播放器
  const [audition, setAudition] = useState<{
    id: string;
    title: string;
    artist: string;
    coverUrl: string;
    audioUrl: string;
  } | null>(null);

  // 拖拽状态
  const [dragTrackIdx, setDragTrackIdx] = useState<number | null>(null);
  const [dragPlIdx, setDragPlIdx] = useState<number | null>(null);

  // 「添加歌曲到当前歌单」弹窗
  const [addOpen, setAddOpen] = useState(false);
  const [addTab, setAddTab] = useState<AddSongTab>("siren");
  const [cidInput, setCidInput] = useState("");
  const [lookupLoading, setLookupLoading] = useState(false);
  const [lookupError, setLookupError] = useState("");
  const [preview, setPreview] = useState<SirenPreview | null>(null);
  const [customTitle, setCustomTitle] = useState("");
  const [libQuery, setLibQuery] = useState("");

  // 本地音频上传表单
  const [uploadTitle, setUploadTitle] = useState("");
  const [uploadArtist, setUploadArtist] = useState("");
  const [uploadAssetId, setUploadAssetId] = useState("");
  const [uploadFilename, setUploadFilename] = useState("");
  const [audioPickerOpen, setAudioPickerOpen] = useState(false);

  // 新建/编辑歌单弹窗
  const [plModalOpen, setPlModalOpen] = useState(false);
  const [plInit, setPlInit] = useState<PlaylistForm | null>(null);
  const [plForm, setPlForm] = useState<PlaylistForm>({
    id: "", etag: "", name: "", subtitle: "", badge: "MSR", sortOrder: 0, trackIds: [],
  });

  // 编辑单曲弹窗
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

  useEffect(() => {
    if (!addOpen && !plModalOpen && !editTrackOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      if (editTrackOpen) setEditTrackOpen(false);
      else if (plModalOpen) setPlModalOpen(false);
      else if (addOpen) setAddOpen(false);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [addOpen, plModalOpen, editTrackOpen]);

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

  /** 根据塞壬 CID 或官网链接拉取实时专辑封面、歌名、歌手与试听地址。 */
  async function handleLookupSiren(raw = cidInput) {
    const cid = extractSirenCid(raw);
    if (!cid) {
      setLookupError("请输入塞壬唱片数字 CID（如 048738）或粘贴官网歌曲链接");
      setPreview(null);
      return;
    }
    setLookupLoading(true);
    setLookupError("");
    try {
      const res = await musicAdminClient.lookupSirenTrack({ monsterSirenCid: cid });
      const pb = res.preview;
      if (!pb) {
        setLookupError("未查到对应塞壬曲目");
        setPreview(null);
        return;
      }
      const next: SirenPreview = {
        cid,
        title: pb.title || cid,
        artist: pb.artist || "塞壬唱片-MSR",
        album: pb.album || "Monster Siren",
        coverUrl: pb.coverUrl || "",
        audioUrl: pb.audioUrl ? resolveSiteUrl(pb.audioUrl) : "",
      };
      setPreview(next);
      setCustomTitle(next.title);
    } catch (err) {
      setPreview(null);
      setLookupError(formatAdminError(err, "解析塞壬曲目失败，请检查 CID").message);
    } finally {
      setLookupLoading(false);
    }
  }

  /** 一步入库并自动追加至当前歌单末尾。 */
  async function handleAddSirenTrack(e: Event) {
    e.preventDefault();
    const cid = preview?.cid || extractSirenCid(cidInput);
    const title = (customTitle || preview?.title || "").trim();
    if (!cid || !title) {
      setLookupError("请先识别塞壬曲目或填写曲目名称");
      return;
    }
    setSaving(true);
    setError("");
    try {
      const res = await musicAdminClient.createTrack({
        mutation: makeMutation(),
        playlistId: activePlaylist?.id || "",
        spec: {
          title,
          artist: preview?.artist || "",
          album: preview?.album || "",
          coverUrl: preview?.coverUrl || "",
          source: { provider: { case: "monsterSirenCid", value: cid } },
        },
      });
      if (res.track) {
        const added: Track = {
          $typeName: "closuredesk.music.v1.Track",
          id: res.track.id,
          title: res.track.spec?.title || title,
          artist: res.track.spec?.artist || preview?.artist || "",
          album: res.track.spec?.album || preview?.album || "",
          coverUrl: res.track.spec?.coverUrl || preview?.coverUrl || "",
        };
        setTracks((prev) => [...prev, added]);
      }
      if (res.playlist) {
        setPlaylists((prev) => prev.map((p) => (p.id === res.playlist!.id ? res.playlist! : p)));
      }
      invalidatePublicCache(["music:library"]);
      pushToast(`已将《${title}》加入${activePlaylist ? `「${activePlaylist.spec?.name}」` : "曲库"}`, "success");
      setAddOpen(false);
      setCidInput("");
      setPreview(null);
      setCustomTitle("");
    } catch (err) {
      setLookupError(formatAdminError(err, "添加歌曲失败").message);
    } finally {
      setSaving(false);
    }
  }

  /** 上传自托管音频并直接加入当前歌单。 */
  async function handleAddUploadedTrack(e: Event) {
    e.preventDefault();
    if (!uploadTitle.trim() || !uploadAssetId.trim()) {
      setLookupError("请填写曲目名称并选择音频文件");
      return;
    }
    setSaving(true);
    try {
      const res = await musicAdminClient.createTrack({
        mutation: makeMutation(),
        playlistId: activePlaylist?.id || "",
        spec: {
          title: uploadTitle.trim(),
          artist: uploadArtist.trim(),
          album: "",
          coverUrl: "",
          source: { provider: { case: "audioAssetId", value: uploadAssetId.trim() } },
        },
      });
      if (res.track) {
        setTracks((prev) => [
          ...prev,
          {
            $typeName: "closuredesk.music.v1.Track",
            id: res.track!.id,
            title: res.track!.spec?.title || uploadTitle.trim(),
            artist: res.track!.spec?.artist || uploadArtist.trim(),
            album: "",
            coverUrl: "",
          },
        ]);
      }
      if (res.playlist) {
        setPlaylists((prev) => prev.map((p) => (p.id === res.playlist!.id ? res.playlist! : p)));
      }
      invalidatePublicCache(["music:library"]);
      pushToast(`已添加《${uploadTitle.trim()}》`, "success");
      setAddOpen(false);
      setUploadTitle("");
      setUploadArtist("");
      setUploadAssetId("");
      setUploadFilename("");
    } catch (err) {
      setLookupError(formatAdminError(err, "添加音频失败").message);
    } finally {
      setSaving(false);
    }
  }

  /** 更新指定歌单的曲目列表（复用已有曲目、移出歌单、拖拽调序）。 */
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
      // 顺手同步本次解析回来的封面/专辑到本地状态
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

  /** 为当前歌单里尚无封面缓存的历史塞壬曲目逐首触发一次解析并自动落库。 */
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
      // 刷新受影响歌单以同步最新成员与 ETag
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
    const toMask = (f: EditTrackForm) => ({
      title: f.title.trim(),
      artist: f.artist.trim(),
      album: f.album.trim(),
      coverUrl: f.coverUrl.trim(),
      source: f.sourceKind === "cid" ? { monsterSirenCid: f.cid.trim() } : { audioAssetId: f.audioAssetId.trim() },
    });
    const paths = diffFieldMask(toMask(editTrackInit), toMask(editTrackForm), ["source"]);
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

  const reusableTracks = useMemo(() => {
    const inActive = new Set(activePlaylist?.spec?.trackIds ?? []);
    const q = libQuery.trim().toLowerCase();
    return tracks.filter((t) => {
      if (inActive.has(t.id)) return false;
      if (!q) return true;
      return `${t.title} ${t.artist} ${t.album}`.toLowerCase().includes(q);
    });
  }, [tracks, activePlaylist, libQuery]);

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
              onClick={() => {
                setAddTab("siren");
                setLookupError("");
                setPreview(null);
                setCidInput("");
                setCustomTitle("");
                setAddOpen(true);
              }}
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
          {/* 左栏：歌单切换列表 */}
          <aside class="adm-playlist-panel" aria-label="歌单列表">
            <div class="adm-card-head" style="margin-bottom:6px">
              <h3>全部歌单（{playlists.length}）</h3>
              <button type="button" class="adm-icon-btn" title="新建歌单" onClick={openNewPlaylist}>
                <AdminIcon name="plus" size={15} />
              </button>
            </div>
            <div class="adm-subtle" style="margin-bottom:8px">拖拽歌单可调整书桌播放器内的切换顺序</div>

            <div class="adm-playlist-list">
              {playlists.map((pl, idx) => {
                const isActive = activePlaylist?.id === pl.id;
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
                      if (dragPlIdx !== null) void reorderPlaylists(dragPlIdx, idx);
                      setDragPlIdx(null);
                    }}
                    onDragEnd={() => setDragPlIdx(null)}
                    onClick={() => setActivePlId(pl.id)}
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

          {/* 右栏：当前选中歌单详情与歌曲管理 */}
          <div class="adm-card">
            {activePlaylist ? (
              <>
                <div class="adm-toolbar">
                  <div>
                    <div class="adm-row" style="gap:8px;margin-bottom:4px">
                      {activePlaylist.spec?.badge && (
                        <span class="adm-pill is-accent is-mono">{activePlaylist.spec.badge}</span>
                      )}
                      <h3 style="margin:0;font-size:18px">{activePlaylist.spec?.name}</h3>
                    </div>
                    <div class="adm-muted">
                      {activePlaylist.spec?.subtitle || "暂无简介"} · 共 {activeTracks.length} 首曲目
                    </div>
                  </div>
                  <div class="adm-row">
                    {missingCoverTracks.length > 0 && (
                      <button
                        type="button"
                        class="adm-btn is-sm"
                        disabled={backfilling}
                        onClick={() => void handleBackfillCovers()}
                      >
                        <AdminIcon name="sparkles" size={14} />
                        <span>{backfilling ? "补全中…" : `补全封面 (${missingCoverTracks.length})`}</span>
                      </button>
                    )}
                    <button type="button" class="adm-btn is-sm" onClick={() => openEditPlaylist(activePlaylist)}>
                      <AdminIcon name="edit" size={13} />
                      <span>编辑歌单</span>
                    </button>
                    <button
                      type="button"
                      class="adm-icon-btn is-danger"
                      title="删除此歌单"
                      onClick={() => void deletePlaylist(activePlaylist)}
                    >
                      <AdminIcon name="trash" size={14} />
                    </button>
                  </div>
                </div>

                {activeTracks.length > 0 ? (
                  <div class="adm-track-list">
                    {activeTracks.map((track, idx) => {
                      const isPlaying = audition?.id === track.id;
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
                              const ids = [...(activePlaylist.spec?.trackIds ?? [])];
                              const [moved] = ids.splice(dragTrackIdx, 1);
                              ids.splice(idx, 0, moved);
                              void updatePlaylistTracks(activePlaylist, ids, "播放顺序已调整");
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
                            onClick={() => void auditionTrack(track)}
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
                              onClick={() => void openEditTrack(track)}
                            >
                              <AdminIcon name="edit" size={14} />
                            </button>
                            <button
                              type="button"
                              class="adm-icon-btn is-danger"
                              title="从歌单移出或删除"
                              disabled={saving}
                              onClick={() => void handleRemoveOrDeleteTrack(track)}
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
              </>
            ) : (
              <div class="adm-empty">请先在左侧创建一个歌单</div>
            )}
          </div>
        </div>
      )}

      {/* 吸底迷你试听条 */}
      {audition && (
        <div class="adm-audition-bar" data-audition-bar>
          <div class="adm-audition-info">
            <div class="adm-audition-cover">
              {audition.coverUrl ? (
                <img src={audition.coverUrl} alt="" referrerpolicy="no-referrer" />
              ) : (
                <AdminIcon name="disc" size={18} />
              )}
            </div>
            <div>
              <strong style="display:block;font-size:13.5px">{audition.title}</strong>
              <span class="adm-subtle">{audition.artist}</span>
            </div>
          </div>
          <div class="adm-row">
            <audio controls autoplay src={audition.audioUrl} style="height:34px" />
            <button type="button" class="adm-icon-btn" onClick={() => setAudition(null)} aria-label="关闭播放器">
              <AdminIcon name="close" size={15} />
            </button>
          </div>
        </div>
      )}

      {/* 歌单内添加歌曲弹窗 */}
      {addOpen && (
        <div class="adm-modal-backdrop" onClick={(e) => { if (e.target === e.currentTarget) setAddOpen(false); }}>
          <div class="adm-modal is-wide" role="dialog" aria-modal="true" aria-label="添加歌曲到歌单">
            <div class="adm-top-rail" aria-hidden="true"><i /><i /><i /></div>
            <header class="adm-modal-head">
              <h3>添加歌曲到「{activePlaylist?.spec?.name || "歌单"}」</h3>
              <button type="button" class="adm-icon-btn" onClick={() => setAddOpen(false)} aria-label="关闭">
                <AdminIcon name="close" size={16} />
              </button>
            </header>

            <div class="adm-modal-body">
              <div class="adm-segmented" style="margin-bottom:16px">
                <button type="button" class={`adm-seg-btn${addTab === "siren" ? " is-active" : ""}`} onClick={() => setAddTab("siren")}>
                  塞壬唱片（自动拉封面）
                </button>
                <button type="button" class={`adm-seg-btn${addTab === "library" ? " is-active" : ""}`} onClick={() => setAddTab("library")}>
                  从已有曲目挑选 ({reusableTracks.length})
                </button>
                <button type="button" class={`adm-seg-btn${addTab === "upload" ? " is-active" : ""}`} onClick={() => setAddTab("upload")}>
                  上传本地音频
                </button>
              </div>

              {lookupError && <div class="adm-alert is-danger">{lookupError}</div>}

              {addTab === "siren" && (
                <form onSubmit={(e) => void handleAddSirenTrack(e)}>
                  <div class="adm-field">
                    <label for="siren-cid-input">塞壬唱片 CID 或官网歌曲链接</label>
                    <div class="adm-row">
                      <input
                        id="siren-cid-input"
                        class="adm-input"
                        style="flex:1"
                        placeholder="输入 048738 或粘贴 https://monster-siren.hypergryph.com/music/048738"
                        value={cidInput}
                        onInput={(e) => setCidInput((e.currentTarget as HTMLInputElement).value)}
                        onKeyDown={(e) => {
                          if (e.key === "Enter" && !preview) {
                            e.preventDefault();
                            void handleLookupSiren();
                          }
                        }}
                      />
                      <button
                        type="button"
                        class="adm-btn"
                        disabled={lookupLoading || !cidInput.trim()}
                        onClick={() => void handleLookupSiren()}
                        data-lookup-siren
                      >
                        {lookupLoading ? "识别中…" : "获取封面与信息"}
                      </button>
                    </div>
                  </div>

                  {preview && (
                    <div class="adm-siren-preview" data-siren-preview>
                      <div class="adm-siren-cover">
                        {preview.coverUrl ? (
                          <img src={preview.coverUrl} alt={preview.title} referrerpolicy="no-referrer" />
                        ) : (
                          <AdminIcon name="disc" size={28} />
                        )}
                      </div>
                      <div class="adm-siren-info">
                        <strong>{preview.title}</strong>
                        <p>{preview.artist} · {preview.album}</p>
                        <div class="adm-row" style="margin-top:8px">
                          {preview.audioUrl && (
                            <button
                              type="button"
                              class="adm-btn is-xs"
                              onClick={() =>
                                setAudition({
                                  id: `preview-${preview.cid}`,
                                  title: preview.title,
                                  artist: preview.artist,
                                  coverUrl: preview.coverUrl,
                                  audioUrl: preview.audioUrl,
                                })
                              }
                            >
                              <AdminIcon name="play" size={12} />
                              <span>先听听看</span>
                            </button>
                          )}
                          <span class="adm-pill is-mono">CID {preview.cid}</span>
                        </div>
                      </div>
                    </div>
                  )}

                  <div class="adm-field" style="margin-top:12px">
                    <label for="siren-title-input">歌单内显示名称（自动填入，可按喜好微调）</label>
                    <input
                      id="siren-title-input"
                      class="adm-input"
                      required
                      placeholder="点击上方「获取封面与信息」自动填充"
                      value={customTitle}
                      onInput={(e) => setCustomTitle((e.currentTarget as HTMLInputElement).value)}
                    />
                  </div>

                  <div class="adm-modal-foot" style="margin:18px -20px -18px">
                    <button type="button" class="adm-btn" onClick={() => setAddOpen(false)}>取消</button>
                    <button type="submit" class="adm-btn is-primary" disabled={saving || !customTitle.trim()} data-confirm-add-song>
                      {saving ? "添加中…" : "加入当前歌单"}
                    </button>
                  </div>
                </form>
              )}

              {addTab === "library" && (
                <div>
                  <input
                    type="search"
                    class="adm-input"
                    style="margin-bottom:12px"
                    placeholder="按歌名、歌手或专辑筛选其他歌单已收录曲目…"
                    value={libQuery}
                    onInput={(e) => setLibQuery((e.currentTarget as HTMLInputElement).value)}
                  />
                  {reusableTracks.length > 0 ? (
                    <div class="adm-track-list" style="max-height:340px;overflow:auto">
                      {reusableTracks.map((t) => (
                        <div key={t.id} class="adm-track-row">
                          <div class="adm-track-cover-btn" style="cursor:default">
                            {t.coverUrl ? (
                              <img src={t.coverUrl} alt="" referrerpolicy="no-referrer" />
                            ) : (
                              <AdminIcon name="disc" size={18} />
                            )}
                          </div>
                          <div class="adm-track-meta">
                            <strong>{t.title}</strong>
                            <span>{[t.artist, t.album].filter(Boolean).join(" · ") || "已收录曲目"}</span>
                          </div>
                          <button
                            type="button"
                            class="adm-btn is-sm is-primary"
                            disabled={saving || !activePlaylist}
                            onClick={() => {
                              if (!activePlaylist) return;
                              const nextIds = [...(activePlaylist.spec?.trackIds ?? []), t.id];
                              void updatePlaylistTracks(activePlaylist, nextIds, `已加入《${t.title}》`);
                            }}
                          >
                            + 加入
                          </button>
                        </div>
                      ))}
                    </div>
                  ) : (
                    <p class="adm-empty">所有已收录的歌曲都已经在这个歌单里了。</p>
                  )}
                </div>
              )}

              {addTab === "upload" && (
                <form onSubmit={(e) => void handleAddUploadedTrack(e)}>
                  <div class="adm-form-grid">
                    <div class="adm-field">
                      <label>曲目名称</label>
                      <input
                        class="adm-input"
                        required
                        placeholder="输入歌名"
                        value={uploadTitle}
                        onInput={(e) => setUploadTitle((e.currentTarget as HTMLInputElement).value)}
                      />
                    </div>
                    <div class="adm-field">
                      <label>歌手 / 备注（可选）</label>
                      <input
                        class="adm-input"
                        placeholder="例如：原创 / 翻唱"
                        value={uploadArtist}
                        onInput={(e) => setUploadArtist((e.currentTarget as HTMLInputElement).value)}
                      />
                    </div>
                    <div class="adm-field is-full">
                      <label>音频文件</label>
                      <div class="adm-row">
                        <button type="button" class="adm-btn" onClick={() => setAudioPickerOpen(true)}>
                          <AdminIcon name="upload" size={15} />
                          <span>{uploadFilename || "选择或上传音频文件"}</span>
                        </button>
                        {uploadAssetId && <span class="adm-pill is-success">已选择音频</span>}
                      </div>
                    </div>
                  </div>
                  <div class="adm-modal-foot" style="margin:18px -20px -18px">
                    <button type="button" class="adm-btn" onClick={() => setAddOpen(false)}>取消</button>
                    <button type="submit" class="adm-btn is-primary" disabled={saving || !uploadAssetId}>
                      {saving ? "添加中…" : "加入当前歌单"}
                    </button>
                  </div>
                </form>
              )}
            </div>
          </div>
        </div>
      )}

      {/* 新建/编辑歌单弹窗 */}
      {plModalOpen && (
        <div class="adm-modal-backdrop" onClick={(e) => { if (e.target === e.currentTarget) setPlModalOpen(false); }}>
          <form class="adm-modal" onSubmit={(e) => void savePlaylistMeta(e)}>
            <div class="adm-top-rail" aria-hidden="true"><i /><i /><i /></div>
            <header class="adm-modal-head">
              <h3>{plForm.id ? "编辑歌单信息" : "新建歌单"}</h3>
              <button type="button" class="adm-icon-btn" onClick={() => setPlModalOpen(false)}>
                <AdminIcon name="close" size={16} />
              </button>
            </header>
            <div class="adm-modal-body">
              <div class="adm-form-grid">
                <div class="adm-field">
                  <label>歌单名称</label>
                  <input
                    class="adm-input"
                    required
                    placeholder="例如：塞壬唱片"
                    value={plForm.name}
                    onInput={(e) => setPlForm({ ...plForm, name: (e.currentTarget as HTMLInputElement).value })}
                  />
                </div>
                <div class="adm-field">
                  <label>角标缩写</label>
                  <input
                    class="adm-input"
                    placeholder="如 MSR / NIGHT"
                    value={plForm.badge}
                    onInput={(e) => setPlForm({ ...plForm, badge: (e.currentTarget as HTMLInputElement).value })}
                  />
                </div>
                <div class="adm-field is-full">
                  <label>一句话简介</label>
                  <input
                    class="adm-input"
                    placeholder="例如：Monster Siren · 精选人声"
                    value={plForm.subtitle}
                    onInput={(e) => setPlForm({ ...plForm, subtitle: (e.currentTarget as HTMLInputElement).value })}
                  />
                </div>
              </div>
            </div>
            <footer class="adm-modal-foot">
              <button type="button" class="adm-btn" onClick={() => setPlModalOpen(false)}>取消</button>
              <button type="submit" class="adm-btn is-primary" disabled={saving} data-save-playlist>
                {saving ? "保存中…" : "保存歌单"}
              </button>
            </footer>
          </form>
        </div>
      )}

      {/* 编辑单曲弹窗 */}
      {editTrackOpen && editTrackForm && (
        <div class="adm-modal-backdrop" onClick={(e) => { if (e.target === e.currentTarget) setEditTrackOpen(false); }}>
          <form class="adm-modal" onSubmit={(e) => void saveEditedTrack(e)}>
            <div class="adm-top-rail" aria-hidden="true"><i /><i /><i /></div>
            <header class="adm-modal-head">
              <h3>编辑歌曲信息</h3>
              <button type="button" class="adm-icon-btn" onClick={() => setEditTrackOpen(false)}>
                <AdminIcon name="close" size={16} />
              </button>
            </header>
            <div class="adm-modal-body">
              <div class="adm-form-grid">
                <div class="adm-field is-full">
                  <label>曲目名称</label>
                  <input
                    class="adm-input"
                    required
                    value={editTrackForm.title}
                    onInput={(e) => setEditTrackForm({ ...editTrackForm, title: (e.currentTarget as HTMLInputElement).value })}
                  />
                </div>
                <div class="adm-field">
                  <label>歌手</label>
                  <input
                    class="adm-input"
                    value={editTrackForm.artist}
                    onInput={(e) => setEditTrackForm({ ...editTrackForm, artist: (e.currentTarget as HTMLInputElement).value })}
                  />
                </div>
                <div class="adm-field">
                  <label>专辑名称</label>
                  <input
                    class="adm-input"
                    value={editTrackForm.album}
                    onInput={(e) => setEditTrackForm({ ...editTrackForm, album: (e.currentTarget as HTMLInputElement).value })}
                  />
                </div>
                {editTrackForm.sourceKind === "cid" && (
                  <div class="adm-field is-full">
                    <label>塞壬唱片 CID</label>
                    <input
                      class="adm-input"
                      required
                      pattern="[0-9]{1,32}"
                      value={editTrackForm.cid}
                      onInput={(e) => setEditTrackForm({ ...editTrackForm, cid: (e.currentTarget as HTMLInputElement).value })}
                    />
                  </div>
                )}
              </div>
            </div>
            <footer class="adm-modal-foot">
              <button type="button" class="adm-btn" onClick={() => setEditTrackOpen(false)}>取消</button>
              <button type="submit" class="adm-btn is-primary" disabled={saving}>保存修改</button>
            </footer>
          </form>
        </div>
      )}

      <MediaPickerModal
        open={audioPickerOpen}
        title="选择或上传音频文件"
        acceptPrefix="audio/"
        acceptAttr="audio/*"
        onClose={() => setAudioPickerOpen(false)}
        onSelect={(asset) => {
          setAudioPickerOpen(false);
          setUploadAssetId(asset.id);
          setUploadFilename(asset.filename);
          if (!uploadTitle) setUploadTitle(asset.filename.replace(/\.[^.]+$/, ""));
        }}
      />
    </section>
  );
}
