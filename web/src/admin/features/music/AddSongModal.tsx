/**
 * 「添加歌曲到歌单」三合一弹窗：塞壬唱片 CID 检索预览、从已有曲库复用、上传本地音频。
 */
import { useMemo, useState } from "preact/hooks";
import type { Playlist, Track } from "../../../gen/closuredesk/music/v1/music_pb.ts";
import { resolveSiteUrl } from "../../../shared/url/base.ts";
import { pushToast } from "../../shared/bus/toast-bus.ts";
import { invalidatePublicCache } from "../../shared/lib/cache.ts";
import { formatAdminError, makeMutation, musicAdminClient } from "../../shared/lib/rpc.ts";
import { extractSirenCid } from "../../shared/lib/slug.ts";
import { AdminIcon } from "../../shared/ui/AdminIcons.tsx";
import { MediaPickerModal } from "../../shared/ui/MediaPickerModal.tsx";
import {
  managedTrackToSummary,
  type AddSongTab,
  type AuditionState,
  type SirenPreview,
} from "./model.ts";

export function AddSongModal({
  open,
  activePlaylist,
  allTracks,
  saving,
  onClose,
  onSavingChange,
  onTrackCreated,
  onReuseTrack,
  onAudition,
}: {
  open: boolean;
  activePlaylist: Playlist | null;
  allTracks: Track[];
  saving: boolean;
  onClose: () => void;
  onSavingChange: (busy: boolean) => void;
  onTrackCreated: (track: Track | null, playlist: Playlist | null) => void;
  onReuseTrack: (track: Track) => void;
  onAudition: (audition: AuditionState) => void;
}) {
  const [addTab, setAddTab] = useState<AddSongTab>("siren");
  const [cidInput, setCidInput] = useState("");
  const [lookupLoading, setLookupLoading] = useState(false);
  const [lookupError, setLookupError] = useState("");
  const [preview, setPreview] = useState<SirenPreview | null>(null);
  const [customTitle, setCustomTitle] = useState("");
  const [libQuery, setLibQuery] = useState("");

  const [uploadTitle, setUploadTitle] = useState("");
  const [uploadArtist, setUploadArtist] = useState("");
  const [uploadAssetId, setUploadAssetId] = useState("");
  const [uploadFilename, setUploadFilename] = useState("");
  const [audioPickerOpen, setAudioPickerOpen] = useState(false);

  const reusableTracks = useMemo(() => {
    const inActive = new Set(activePlaylist?.spec?.trackIds ?? []);
    const q = libQuery.trim().toLowerCase();
    return allTracks.filter((t) => {
      if (inActive.has(t.id)) return false;
      if (!q) return true;
      return `${t.title} ${t.artist} ${t.album}`.toLowerCase().includes(q);
    });
  }, [allTracks, activePlaylist, libQuery]);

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

  async function handleAddSirenTrack(e: Event) {
    e.preventDefault();
    const cid = preview?.cid || extractSirenCid(cidInput);
    const title = (customTitle || preview?.title || "").trim();
    if (!cid || !title) {
      setLookupError("请先识别塞壬曲目或填写曲目名称");
      return;
    }
    onSavingChange(true);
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
      const added = res.track
        ? managedTrackToSummary(res.track, {
            title,
            artist: preview?.artist || "",
            album: preview?.album || "",
            coverUrl: preview?.coverUrl || "",
          })
        : null;
      onTrackCreated(added, res.playlist ?? null);
      invalidatePublicCache(["music:library"]);
      pushToast(`已将《${title}》加入${activePlaylist ? `「${activePlaylist.spec?.name}」` : "曲库"}`, "success");
      onClose();
    } catch (err) {
      setLookupError(formatAdminError(err, "添加歌曲失败").message);
    } finally {
      onSavingChange(false);
    }
  }

  async function handleAddUploadedTrack(e: Event) {
    e.preventDefault();
    if (!uploadTitle.trim() || !uploadAssetId.trim()) {
      setLookupError("请填写曲目名称并选择音频文件");
      return;
    }
    onSavingChange(true);
    try {
      const title = uploadTitle.trim();
      const artist = uploadArtist.trim();
      const res = await musicAdminClient.createTrack({
        mutation: makeMutation(),
        playlistId: activePlaylist?.id || "",
        spec: {
          title,
          artist,
          album: "",
          coverUrl: "",
          source: { provider: { case: "audioAssetId", value: uploadAssetId.trim() } },
        },
      });
      const added = res.track ? managedTrackToSummary(res.track, { title, artist }) : null;
      onTrackCreated(added, res.playlist ?? null);
      invalidatePublicCache(["music:library"]);
      pushToast(`已添加《${title}》`, "success");
      setUploadTitle("");
      setUploadArtist("");
      setUploadAssetId("");
      setUploadFilename("");
      onClose();
    } catch (err) {
      setLookupError(formatAdminError(err, "添加音频失败").message);
    } finally {
      onSavingChange(false);
    }
  }

  if (!open) return null;

  return (
    <>
      <div class="adm-modal-backdrop" onClick={(e) => { if (e.target === e.currentTarget) onClose(); }}>
        <div class="adm-modal is-wide" role="dialog" aria-modal="true" aria-label="添加歌曲到歌单">
          <div class="adm-top-rail" aria-hidden="true"><i /><i /><i /></div>
          <header class="adm-modal-head">
            <h3>添加歌曲到「{activePlaylist?.spec?.name || "歌单"}」</h3>
            <button type="button" class="adm-icon-btn" onClick={onClose} aria-label="关闭">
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
                              onAudition({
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
                  <button type="button" class="adm-btn" onClick={onClose}>取消</button>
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
                          onClick={() => onReuseTrack(t)}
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
                  <button type="button" class="adm-btn" onClick={onClose}>取消</button>
                  <button type="submit" class="adm-btn is-primary" disabled={saving || !uploadAssetId}>
                    {saving ? "添加中…" : "加入当前歌单"}
                  </button>
                </div>
              </form>
            )}
          </div>
        </div>
      </div>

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
    </>
  );
}
