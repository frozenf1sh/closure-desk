/**
 * 音乐曲库与歌单编排页（/admin/music）：
 * - 支持塞壬唱片 CID（保留前导零）与 R2 自托管音频双来源管理，以及单曲试听；
 * - 歌单支持有序去重曲目编排（添加、移除、上下调整顺序）；
 * - 写操作后原地更新缓存并定向失效访客端 music:library 缓存。
 */
import { useEffect, useState } from "preact/hooks";
import type { Playlist, Track } from "../../gen/closuredesk/music/v1/music_pb.ts";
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

type MusicTab = "tracks" | "playlists";

interface TrackForm {
  id: string;
  etag: string;
  title: string;
  sourceKind: "cid" | "audio";
  cid: string;
  audioAssetId: string;
  sortOrder: number;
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

function trackToMaskObject(f: TrackForm): Record<string, unknown> {
  return {
    title: f.title.trim(),
    source: f.sourceKind === "cid"
      ? { monsterSirenCid: f.cid.trim() }
      : { audioAssetId: f.audioAssetId.trim() },
    sortOrder: Number(f.sortOrder) || 0,
  };
}

function trackToProtoSpec(f: TrackForm) {
  return {
    title: f.title.trim(),
    source: {
      provider: f.sourceKind === "cid"
        ? { case: "monsterSirenCid" as const, value: f.cid.trim() }
        : { case: "audioAssetId" as const, value: f.audioAssetId.trim() },
    },
    sortOrder: Number(f.sortOrder) || 0,
  };
}

function playlistToMaskObject(f: PlaylistForm): Record<string, unknown> {
  return {
    name: f.name.trim(),
    subtitle: f.subtitle.trim(),
    badge: f.badge.trim(),
    sortOrder: Number(f.sortOrder) || 0,
    trackIds: [...f.trackIds],
  };
}

export function MusicPage() {
  const [tab, setTab] = useState<MusicTab>("tracks");
  const [tracks, setTracks] = useState<Track[]>([]);
  const [playlists, setPlaylists] = useState<Playlist[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [conflictMsg, setConflictMsg] = useState("");

  // 试听播放器状态
  const [audition, setAudition] = useState<{ title: string; audioUrl: string } | null>(null);

  // 曲目弹窗
  const [trackModalOpen, setTrackModalOpen] = useState(false);
  const [trackInit, setTrackInit] = useState<TrackForm | null>(null);
  const [trackForm, setTrackForm] = useState<TrackForm>({
    id: "", etag: "", title: "", sourceKind: "cid", cid: "", audioAssetId: "", sortOrder: 0,
  });
  const [audioPickerOpen, setAudioPickerOpen] = useState(false);

  // 歌单弹窗
  const [plModalOpen, setPlModalOpen] = useState(false);
  const [plInit, setPlInit] = useState<PlaylistForm | null>(null);
  const [plForm, setPlForm] = useState<PlaylistForm>({
    id: "", etag: "", name: "", subtitle: "", badge: "LIST", sortOrder: 0, trackIds: [],
  });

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
      setLoaded(true);
    } catch (err) {
      if (!isAbortError(err)) setError(formatAdminError(err, "加载曲库与歌单失败").message);
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    const ctrl = new AbortController();
    void loadLibrary(ctrl.signal);
    return () => ctrl.abort();
  }, []);

  async function openEditTrack(id: string) {
    setError("");
    setConflictMsg("");
    try {
      const res = await musicAdminClient.getManagedTrack({ id });
      const mt = res.track;
      if (!mt?.spec) return;
      const provider = mt.spec.source?.provider;
      const f: TrackForm = {
        id: mt.id,
        etag: mt.etag,
        title: mt.spec.title,
        sourceKind: provider?.case === "audioAssetId" ? "audio" : "cid",
        cid: provider?.case === "monsterSirenCid" ? provider.value : "",
        audioAssetId: provider?.case === "audioAssetId" ? provider.value : "",
        sortOrder: mt.spec.sortOrder,
      };
      setTrackInit(f);
      setTrackForm({ ...f });
      setTrackModalOpen(true);
    } catch (err) {
      setError(formatAdminError(err, "读取曲目详情失败").message);
    }
  }

  async function saveTrack(e: Event) {
    e.preventDefault();
    setSaving(true);
    setError("");
    setConflictMsg("");
    try {
      const spec = trackToProtoSpec(trackForm);
      if (!trackForm.id) {
        const res = await musicAdminClient.createTrack({ mutation: makeMutation(), spec });
        if (res.track) {
          setTracks((prev) => [...prev, { id: res.track!.id, title: res.track!.spec?.title || trackForm.title } as Track]);
          invalidatePublicCache(["music:library"]);
          pushToast("曲目已收录", "success");
          setTrackModalOpen(false);
        }
      } else if (trackInit) {
        const paths = diffFieldMask(trackToMaskObject(trackInit), trackToMaskObject(trackForm), ["source"]);
        if (!paths.length) {
          setTrackModalOpen(false);
          return;
        }
        const res = await musicAdminClient.updateTrack({
          mutation: makeMutation(trackForm.etag),
          id: trackForm.id,
          spec,
          updateMask: { paths },
        });
        if (res.track) {
          setTracks((prev) =>
            prev.map((t) => (t.id === res.track!.id ? { ...t, title: res.track!.spec?.title || t.title } : t)),
          );
          invalidatePublicCache(["music:library"]);
          pushToast("曲目已更新", "success");
          setTrackModalOpen(false);
        }
      }
    } catch (err) {
      const info = formatAdminError(err, "保存曲目失败");
      if (info.isConflict) setConflictMsg(info.message);
      else setError(info.message);
    } finally {
      setSaving(false);
    }
  }

  async function deleteTrack(track: Track) {
    if (!window.confirm(`确认删除曲目「${track.title}」？若仍在歌单中，请先从歌单移除。`)) return;
    setSaving(true);
    setError("");
    try {
      const managed = await musicAdminClient.getManagedTrack({ id: track.id });
      await musicAdminClient.deleteTrack({ mutation: makeMutation(managed.track?.etag || ""), id: track.id });
      setTracks((prev) => prev.filter((t) => t.id !== track.id));
      invalidatePublicCache(["music:library"]);
      pushToast("曲目已删除", "success");
    } catch (err) {
      setError(formatAdminError(err, "删除曲目失败").message);
    } finally {
      setSaving(false);
    }
  }

  async function auditionTrack(track: Track) {
    try {
      const res = await musicReadClient.resolveTrack({ id: track.id });
      if (!res.playback?.audioUrl) {
        pushToast("未解析到可用音频地址", "error");
        return;
      }
      setAudition({ title: res.playback.title || track.title, audioUrl: resolveSiteUrl(res.playback.audioUrl) });
    } catch (err) {
      pushToast(formatAdminError(err, "解析试听地址失败").message, "error");
    }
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
    setError("");
    setConflictMsg("");
    setPlModalOpen(true);
  }

  async function savePlaylist(e: Event) {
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
          invalidatePublicCache(["music:library"]);
          pushToast("歌单已创建", "success");
          setPlModalOpen(false);
        }
      } else if (plInit) {
        const paths = diffFieldMask(playlistToMaskObject(plInit), playlistToMaskObject(plForm), ["track_ids"]);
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
          pushToast("歌单已保存", "success");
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
    if (!window.confirm(`确认删除歌单「${pl.spec?.name}」？（不会删除曲目本身）`)) return;
    setSaving(true);
    setError("");
    try {
      await musicAdminClient.deletePlaylist({ mutation: makeMutation(pl.etag), id: pl.id });
      setPlaylists((prev) => prev.filter((p) => p.id !== pl.id));
      invalidatePublicCache(["music:library"]);
      pushToast("歌单已删除", "success");
    } catch (err) {
      setError(formatAdminError(err, "删除歌单失败").message);
    } finally {
      setSaving(false);
    }
  }

  const trackById = new Map(tracks.map((t) => [t.id, t]));

  return (
    <section>
      <div class="adm-page-head">
        <div>
          <h2>音乐与歌单</h2>
          <p>支持塞壬唱片 CID 与 R2 自托管音频混合编排，单曲可一键在线试听验证。</p>
        </div>
        <div class="adm-head-actions">
          <button
            type="button"
            class="adm-btn"
            onClick={() => {
              setTrackInit(null);
              setTrackForm({ id: "", etag: "", title: "", sourceKind: "cid", cid: "", audioAssetId: "", sortOrder: tracks.length });
              setTrackModalOpen(true);
            }}
            data-new-track
          >
            + 收录曲目
          </button>
          <button
            type="button"
            class="adm-btn is-primary"
            onClick={() => {
              setPlInit(null);
              setPlForm({ id: "", etag: "", name: "", subtitle: "", badge: "LIST", sortOrder: playlists.length, trackIds: [] });
              setPlModalOpen(true);
            }}
            data-new-playlist
          >
            + 新建歌单
          </button>
        </div>
      </div>

      {audition && (
        <div class="adm-card" style="margin-bottom:14px">
          <div class="adm-toolbar" style="margin-bottom:0">
            <strong>正在试听：{audition.title}</strong>
            <div class="adm-row">
              <audio controls autoplay src={audition.audioUrl} style="height:32px" />
              <button type="button" class="adm-btn is-sm is-ghost" onClick={() => setAudition(null)}>关闭</button>
            </div>
          </div>
        </div>
      )}

      <div class="adm-tabs" role="tablist">
        <button type="button" class={`adm-tab${tab === "tracks" ? " is-active" : ""}`} onClick={() => setTab("tracks")}>
          曲目库（{tracks.length}）
        </button>
        <button type="button" class={`adm-tab${tab === "playlists" ? " is-active" : ""}`} onClick={() => setTab("playlists")} data-music-tab="playlists">
          歌单编排（{playlists.length}）
        </button>
      </div>

      <ConflictBanner
        message={conflictMsg}
        onReload={() => { setTrackModalOpen(false); setPlModalOpen(false); void loadLibrary(); }}
        onDismiss={() => setConflictMsg("")}
      />
      {error && <div class="adm-alert is-danger">{error}</div>}

      {tab === "tracks" && (
        <div class="adm-card">
          {tracks.length > 0 ? (
            <table class="adm-table">
              <thead>
                <tr>
                  <th>曲名</th>
                  <th>所属歌单</th>
                  <th style="text-align:right">操作</th>
                </tr>
              </thead>
              <tbody>
                {tracks.map((t) => {
                  const memberOf = playlists.filter((pl) => pl.spec?.trackIds.includes(t.id)).map((pl) => pl.spec?.name).filter(Boolean);
                  return (
                    <tr key={t.id}>
                      <td><strong>{t.title}</strong></td>
                      <td class="adm-muted">{memberOf.join("、") || "未编入歌单"}</td>
                      <td style="text-align:right">
                        <div class="adm-row" style="justify-content:flex-end">
                          <button type="button" class="adm-btn is-sm is-ghost" onClick={() => void auditionTrack(t)}>试听</button>
                          <button type="button" class="adm-btn is-sm" onClick={() => void openEditTrack(t.id)}>编辑</button>
                          <button type="button" class="adm-btn is-sm is-danger" disabled={saving} onClick={() => void deleteTrack(t)}>删除</button>
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          ) : (
            <p class="adm-empty">{loading && !loaded ? "正在加载曲库…" : "暂无曲目"}</p>
          )}
        </div>
      )}

      {tab === "playlists" && (
        <div class="adm-list-box">
          {playlists.map((pl) => (
            <div key={pl.id} class="adm-card" data-playlist-card={pl.id}>
              <div class="adm-toolbar" style="margin-bottom:6px">
                <div>
                  <span class="adm-pill is-accent" style="margin-right:8px">{pl.spec?.badge || "LIST"}</span>
                  <strong>{pl.spec?.name}</strong>
                  <span class="adm-muted" style="margin-left:8px">
                    {pl.spec?.subtitle} · 共 {pl.spec?.trackIds.length ?? 0} 首 · ETag v{pl.etag}
                  </span>
                </div>
                <div class="adm-row">
                  <button type="button" class="adm-btn is-sm" onClick={() => openEditPlaylist(pl)}>编排曲目</button>
                  <button type="button" class="adm-btn is-sm is-danger" disabled={saving} onClick={() => void deletePlaylist(pl)}>删除</button>
                </div>
              </div>
              <div class="adm-muted" style="font-size:12px">
                {(pl.spec?.trackIds ?? []).map((id) => trackById.get(id)?.title || id).join(" · ") || "空歌单"}
              </div>
            </div>
          ))}
          {!loading && playlists.length === 0 && <p class="adm-empty">暂无歌单</p>}
        </div>
      )}

      {trackModalOpen && (
        <div class="adm-modal-backdrop" onClick={(e) => { if (e.target === e.currentTarget) setTrackModalOpen(false); }}>
          <form class="adm-modal" onSubmit={(e) => void saveTrack(e)}>
            <header class="adm-modal-head">
              <h3>{trackForm.id ? `编辑曲目（ETag v${trackForm.etag}）` : "收录新曲目"}</h3>
              <button type="button" class="adm-btn is-sm" onClick={() => setTrackModalOpen(false)}>关闭</button>
            </header>
            <div class="adm-modal-body">
              <div class="adm-form-grid">
                <div class="adm-field is-full">
                  <label>曲目名称</label>
                  <input
                    class="adm-input"
                    required
                    value={trackForm.title}
                    onInput={(e) => setTrackForm({ ...trackForm, title: (e.currentTarget as HTMLInputElement).value })}
                  />
                </div>
                <div class="adm-field">
                  <label>音源类型</label>
                  <select
                    class="adm-select"
                    value={trackForm.sourceKind}
                    onChange={(e) => setTrackForm({ ...trackForm, sourceKind: (e.currentTarget as HTMLSelectElement).value as "cid" | "audio" })}
                  >
                    <option value="cid">塞壬唱片 CID</option>
                    <option value="audio">R2 自托管音频文件</option>
                  </select>
                </div>
                <div class="adm-field">
                  <label>排序键</label>
                  <input
                    type="number"
                    class="adm-input"
                    value={trackForm.sortOrder}
                    onInput={(e) => setTrackForm({ ...trackForm, sortOrder: Number((e.currentTarget as HTMLInputElement).value) })}
                  />
                </div>
                {trackForm.sourceKind === "cid" ? (
                  <div class="adm-field is-full">
                    <label>Monster Siren CID（保留前导零，如 048738）</label>
                    <input
                      class="adm-input"
                      required
                      pattern="[0-9]{1,32}"
                      value={trackForm.cid}
                      onInput={(e) => setTrackForm({ ...trackForm, cid: (e.currentTarget as HTMLInputElement).value })}
                    />
                  </div>
                ) : (
                  <div class="adm-field is-full">
                    <label>音频资产 ID（R2）</label>
                    <div class="adm-row">
                      <input
                        class="adm-input"
                        style="flex:1"
                        required
                        value={trackForm.audioAssetId}
                        onInput={(e) => setTrackForm({ ...trackForm, audioAssetId: (e.currentTarget as HTMLInputElement).value })}
                      />
                      <button type="button" class="adm-btn is-sm" onClick={() => setAudioPickerOpen(true)}>选择/上传音频</button>
                    </div>
                  </div>
                )}
              </div>
            </div>
            <footer class="adm-modal-foot">
              <button type="button" class="adm-btn" onClick={() => setTrackModalOpen(false)}>取消</button>
              <button type="submit" class="adm-btn is-primary" disabled={saving}>保存曲目</button>
            </footer>
          </form>
        </div>
      )}

      {plModalOpen && (
        <div class="adm-modal-backdrop" onClick={(e) => { if (e.target === e.currentTarget) setPlModalOpen(false); }}>
          <form class="adm-modal is-wide" onSubmit={(e) => void savePlaylist(e)}>
            <header class="adm-modal-head">
              <h3>{plForm.id ? `编排歌单（ETag v${plForm.etag}）` : "新建歌单"}</h3>
              <button type="button" class="adm-btn is-sm" onClick={() => setPlModalOpen(false)}>关闭</button>
            </header>
            <div class="adm-modal-body">
              <div class="adm-form-grid">
                <div class="adm-field">
                  <label>歌单名称</label>
                  <input
                    class="adm-input"
                    required
                    value={plForm.name}
                    onInput={(e) => setPlForm({ ...plForm, name: (e.currentTarget as HTMLInputElement).value })}
                  />
                </div>
                <div class="adm-field">
                  <label>角标代号（如 MSR / NIGHT）</label>
                  <input
                    class="adm-input"
                    value={plForm.badge}
                    onInput={(e) => setPlForm({ ...plForm, badge: (e.currentTarget as HTMLInputElement).value })}
                  />
                </div>
                <div class="adm-field">
                  <label>副标题描述</label>
                  <input
                    class="adm-input"
                    value={plForm.subtitle}
                    onInput={(e) => setPlForm({ ...plForm, subtitle: (e.currentTarget as HTMLInputElement).value })}
                  />
                </div>
                <div class="adm-field">
                  <label>展示排序</label>
                  <input
                    type="number"
                    class="adm-input"
                    value={plForm.sortOrder}
                    onInput={(e) => setPlForm({ ...plForm, sortOrder: Number((e.currentTarget as HTMLInputElement).value) })}
                  />
                </div>

                <div class="adm-field is-full">
                  <label>歌单曲目顺序（已选 {plForm.trackIds.length} 首）</label>
                  <div class="adm-list-box">
                    {plForm.trackIds.map((id, idx) => (
                      <div key={id} class="adm-list-row" style="padding:7px 10px">
                        <span>{idx + 1}. {trackById.get(id)?.title || id}</span>
                        <div class="adm-row">
                          <button
                            type="button"
                            class="adm-btn is-sm"
                            disabled={idx === 0}
                            onClick={() => {
                              const next = [...plForm.trackIds];
                              [next[idx - 1], next[idx]] = [next[idx], next[idx - 1]];
                              setPlForm({ ...plForm, trackIds: next });
                            }}
                          >
                            ↑
                          </button>
                          <button
                            type="button"
                            class="adm-btn is-sm"
                            disabled={idx === plForm.trackIds.length - 1}
                            onClick={() => {
                              const next = [...plForm.trackIds];
                              [next[idx + 1], next[idx]] = [next[idx], next[idx + 1]];
                              setPlForm({ ...plForm, trackIds: next });
                            }}
                          >
                            ↓
                          </button>
                          <button
                            type="button"
                            class="adm-btn is-sm is-danger"
                            onClick={() => setPlForm({ ...plForm, trackIds: plForm.trackIds.filter((x) => x !== id) })}
                          >
                            移除
                          </button>
                        </div>
                      </div>
                    ))}
                  </div>
                </div>

                <div class="adm-field is-full">
                  <label>添加曲库中未选曲目</label>
                  <div class="adm-row">
                    {tracks
                      .filter((t) => !plForm.trackIds.includes(t.id))
                      .map((t) => (
                        <button
                          key={t.id}
                          type="button"
                          class="adm-btn is-sm is-ghost"
                          onClick={() => setPlForm({ ...plForm, trackIds: [...plForm.trackIds, t.id] })}
                        >
                          + {t.title}
                        </button>
                      ))}
                  </div>
                </div>
              </div>
            </div>
            <footer class="adm-modal-foot">
              <button type="button" class="adm-btn" onClick={() => setPlModalOpen(false)}>取消</button>
              <button type="submit" class="adm-btn is-primary" disabled={saving} data-save-playlist>保存歌单</button>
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
          setTrackForm((prev) => ({ ...prev, audioAssetId: asset.id }));
        }}
      />
    </section>
  );
}
