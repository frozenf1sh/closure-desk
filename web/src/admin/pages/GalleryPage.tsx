/**
 * 画廊展陈管理页（/admin/gallery）：
 * - 列表直出 Artwork（含 etag 与公开图 URL），写后直接消费返回值原地更新；
 * - 集成 FocalPointPicker 可视化点图取焦点与画师/来源/角色标注。
 */
import { useEffect, useState } from "preact/hooks";
import type { Artwork } from "../../gen/closuredesk/gallery/v1/gallery_pb.ts";
import { ConflictBanner } from "../components/ConflictBanner.tsx";
import { FocalPointPicker } from "../components/FocalPointPicker.tsx";
import { MediaPickerModal } from "../components/MediaPickerModal.tsx";
import { pushToast } from "../components/Toast.tsx";
import { resolveSiteUrl } from "../lib/base.ts";
import { invalidatePublicCache } from "../lib/cache.ts";
import { diffFieldMask } from "../lib/field-mask.ts";
import { resolveAdminAssetPreview } from "../lib/media-preview.ts";
import {
  collectAdminPages,
  formatAdminError,
  galleryAdminClient,
  galleryReadClient,
  isAbortError,
  makeMutation,
} from "../lib/rpc.ts";

const PLATFORMS = ["", "pixiv", "danbooru", "twitter", "lofter", "official", "other"] as const;
const TONES = ["", "amiya", "theresa"] as const;

interface ArtworkForm {
  id: string;
  etag: string;
  title: string;
  artistName: string;
  artistUrl: string;
  sourcePlatform: string;
  sourceUrl: string;
  charactersText: string;
  tone: string;
  focalX: number | undefined;
  focalY: number | undefined;
  sortOrder: number;
  imageAssetId: string;
  previewUrl: string;
}

function emptyArtworkForm(): ArtworkForm {
  return {
    id: "",
    etag: "",
    title: "",
    artistName: "",
    artistUrl: "",
    sourcePlatform: "",
    sourceUrl: "",
    charactersText: "",
    tone: "amiya",
    focalX: undefined,
    focalY: undefined,
    sortOrder: 0,
    imageAssetId: "",
    previewUrl: "",
  };
}

function artworkToForm(art: Artwork): ArtworkForm {
  const d = art.details;
  return {
    id: art.id,
    etag: art.etag,
    title: d?.title ?? "",
    artistName: d?.artistName ?? "",
    artistUrl: d?.artistUrl ?? "",
    sourcePlatform: d?.sourcePlatform ?? "",
    sourceUrl: d?.sourceUrl ?? "",
    charactersText: (d?.characters ?? []).join(", "),
    tone: d?.tone ?? "",
    focalX: d?.focalX,
    focalY: d?.focalY,
    sortOrder: d?.sortOrder ?? 0,
    imageAssetId: art.image?.id ?? "",
    previewUrl: art.image?.url ? resolveSiteUrl(art.image.url) : "",
  };
}

function artworkToMaskObject(form: ArtworkForm): Record<string, unknown> {
  const characters = form.charactersText.split(/[,，]/).map((s) => s.trim()).filter(Boolean);
  return {
    details: {
      title: form.title.trim(),
      artistName: form.artistName.trim(),
      artistUrl: form.artistUrl.trim(),
      sourcePlatform: form.sourcePlatform,
      sourceUrl: form.sourceUrl.trim(),
      characters,
      tone: form.tone,
      focalX: form.focalX,
      focalY: form.focalY,
      sortOrder: Number(form.sortOrder) || 0,
    },
    imageAssetId: form.imageAssetId.trim(),
  };
}

function artworkToProtoSpec(form: ArtworkForm) {
  const characters = form.charactersText.split(/[,，]/).map((s) => s.trim()).filter(Boolean);
  return {
    details: {
      title: form.title.trim(),
      artistName: form.artistName.trim(),
      artistUrl: form.artistUrl.trim(),
      sourcePlatform: form.sourcePlatform,
      sourceUrl: form.sourceUrl.trim(),
      characters,
      tone: form.tone,
      focalX: form.focalX,
      focalY: form.focalY,
      sortOrder: Number(form.sortOrder) || 0,
    },
    imageAssetId: form.imageAssetId.trim(),
  };
}

export function GalleryPage() {
  const [artworks, setArtworks] = useState<Artwork[]>([]);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [conflictMsg, setConflictMsg] = useState("");

  const [modalOpen, setModalOpen] = useState(false);
  const [pickerOpen, setPickerOpen] = useState(false);
  const [formInit, setFormInit] = useState<ArtworkForm | null>(null);
  const [form, setForm] = useState<ArtworkForm>(emptyArtworkForm());

  async function loadArtworks(signal?: AbortSignal) {
    setLoading(true);
    setError("");
    try {
      const list = await collectAdminPages(async (pageToken) => {
        const res = await galleryReadClient.listArtworks({ page: { pageSize: 100, pageToken } }, { signal });
        return { items: res.artworks, nextPageToken: res.nextPageToken };
      });
      setArtworks(list);
    } catch (err) {
      if (!isAbortError(err)) setError(formatAdminError(err, "加载画廊作品失败").message);
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    const ctrl = new AbortController();
    void loadArtworks(ctrl.signal);
    return () => ctrl.abort();
  }, []);

  function openEdit(art: Artwork) {
    const f = artworkToForm(art);
    setFormInit(f);
    setForm({ ...f });
    setError("");
    setConflictMsg("");
    setModalOpen(true);
  }

  function openCreate() {
    const blank = { ...emptyArtworkForm(), sortOrder: artworks.length };
    setFormInit(null);
    setForm(blank);
    setError("");
    setConflictMsg("");
    setModalOpen(true);
  }

  async function saveArtwork(e: Event) {
    e.preventDefault();
    if (!form.imageAssetId.trim()) {
      setError("请先为作品选择一张 R2 图片");
      return;
    }
    setSaving(true);
    setError("");
    setConflictMsg("");
    try {
      const spec = artworkToProtoSpec(form);
      if (!form.id) {
        const res = await galleryAdminClient.createArtwork({ mutation: makeMutation(), spec });
        if (res.artwork) {
          setArtworks((prev) =>
            [...prev, res.artwork!].sort((a, b) => (a.details?.sortOrder ?? 0) - (b.details?.sortOrder ?? 0)),
          );
          invalidatePublicCache(["gallery:artworks"]);
          pushToast(`已添加画作：${res.artwork.details?.title}`, "success");
          setModalOpen(false);
        }
      } else if (formInit) {
        const paths = diffFieldMask(
          artworkToMaskObject(formInit),
          artworkToMaskObject(form),
          ["details.characters"],
        );
        if (!paths.length) {
          setModalOpen(false);
          return;
        }
        const res = await galleryAdminClient.updateArtwork({
          mutation: makeMutation(form.etag),
          id: form.id,
          spec,
          updateMask: { paths },
        });
        if (res.artwork) {
          setArtworks((prev) =>
            prev
              .map((a) => (a.id === res.artwork!.id ? res.artwork! : a))
              .sort((a, b) => (a.details?.sortOrder ?? 0) - (b.details?.sortOrder ?? 0)),
          );
          invalidatePublicCache(["gallery:artworks"]);
          pushToast(`已更新画作：${res.artwork.details?.title}`, "success");
          setModalOpen(false);
        }
      }
    } catch (err) {
      const info = formatAdminError(err, "保存画作失败");
      if (info.isConflict) setConflictMsg(info.message);
      else setError(info.message);
    } finally {
      setSaving(false);
    }
  }

  async function deleteArtwork(art: Artwork) {
    if (!window.confirm(`确认从书桌相片叠移除《${art.details?.title}》？`)) return;
    setSaving(true);
    setError("");
    try {
      await galleryAdminClient.deleteArtwork({ mutation: makeMutation(art.etag), id: art.id });
      setArtworks((prev) => prev.filter((a) => a.id !== art.id));
      invalidatePublicCache(["gallery:artworks"]);
      pushToast("作品已删除", "success");
    } catch (err) {
      setError(formatAdminError(err, "删除作品失败").message);
    } finally {
      setSaving(false);
    }
  }

  return (
    <section>
      <div class="adm-page-head">
        <div>
          <h2>画廊展陈</h2>
          <p>管理书桌相片叠展示顺序、画师署名、出处链接与可视化焦点构图。</p>
        </div>
        <button type="button" class="adm-btn is-primary" onClick={openCreate} data-new-artwork>
          + 新增展陈画作
        </button>
      </div>

      <ConflictBanner
        message={conflictMsg}
        onReload={() => { setModalOpen(false); void loadArtworks(); }}
        onDismiss={() => setConflictMsg("")}
      />
      {error && <div class="adm-alert is-danger">{error}</div>}

      {artworks.length > 0 ? (
        <div class="adm-media-grid">
          {artworks.map((art) => {
            const url = art.image?.url ? resolveSiteUrl(art.image.url) : "";
            const fx = art.details?.focalX ?? 50;
            const fy = art.details?.focalY ?? 25;
            return (
              <article key={art.id} class="adm-media-card" data-artwork-card={art.id}>
                <div class="adm-media-pick-thumb" style="height:142px">
                  {url ? (
                    <img
                      class="adm-thumb-img"
                      src={url}
                      alt={art.details?.title || ""}
                      loading="lazy"
                      style={`object-position:${fx}% ${fy}%`}
                    />
                  ) : (
                    <div class="adm-thumb-fallback">NO IMG</div>
                  )}
                </div>
                <div class="adm-media-pick-meta" style="gap:6px;padding:10px 12px">
                  <strong title={art.details?.title}>{art.details?.title || "未命名作品"}</strong>
                  <span>
                    排序 #{art.details?.sortOrder ?? 0} · 焦点 {fx}%/{fy}%
                  </span>
                  <span>{art.details?.artistName ? `画师：${art.details.artistName}` : "未标注画师"}</span>
                  <div class="adm-row" style="margin-top:4px">
                    <button type="button" class="adm-btn is-sm" onClick={() => openEdit(art)}>编辑</button>
                    <button type="button" class="adm-btn is-sm is-danger" disabled={saving} onClick={() => void deleteArtwork(art)}>
                      删除
                    </button>
                  </div>
                </div>
              </article>
            );
          })}
        </div>
      ) : (
        <p class="adm-empty">{loading ? "正在加载画廊作品…" : "暂无展陈画作"}</p>
      )}

      {modalOpen && (
        <div class="adm-modal-backdrop" onClick={(e) => { if (e.target === e.currentTarget) setModalOpen(false); }}>
          <form class="adm-modal is-wide" onSubmit={(e) => void saveArtwork(e)}>
            <header class="adm-modal-head">
              <h3>{form.id ? `编辑画作（ETag v${form.etag}）` : "新增展陈画作"}</h3>
              <button type="button" class="adm-btn is-sm" onClick={() => setModalOpen(false)}>关闭</button>
            </header>
            <div class="adm-modal-body">
              <div class="adm-form-grid">
                <div class="adm-field">
                  <label>作品标题</label>
                  <input
                    class="adm-input"
                    required
                    value={form.title}
                    onInput={(e) => setForm({ ...form, title: (e.currentTarget as HTMLInputElement).value })}
                  />
                </div>
                <div class="adm-field">
                  <label>图片资产（R2）</label>
                  <div class="adm-row">
                    <input class="adm-input" style="flex:1" readOnly value={form.imageAssetId} placeholder="点击右侧选择图片" />
                    <button type="button" class="adm-btn is-sm" onClick={() => setPickerOpen(true)}>选择/上传</button>
                  </div>
                </div>

                <FocalPointPicker
                  imageUrl={form.previewUrl}
                  focalX={form.focalX}
                  focalY={form.focalY}
                  onChange={({ focalX, focalY }) => setForm((prev) => ({ ...prev, focalX, focalY }))}
                />

                <div class="adm-field">
                  <label>画师署名</label>
                  <input
                    class="adm-input"
                    value={form.artistName}
                    onInput={(e) => setForm({ ...form, artistName: (e.currentTarget as HTMLInputElement).value })}
                  />
                </div>
                <div class="adm-field">
                  <label>画师主页 URL</label>
                  <input
                    class="adm-input"
                    placeholder="https://..."
                    value={form.artistUrl}
                    onInput={(e) => setForm({ ...form, artistUrl: (e.currentTarget as HTMLInputElement).value })}
                  />
                </div>
                <div class="adm-field">
                  <label>来源平台</label>
                  <select
                    class="adm-select"
                    value={form.sourcePlatform}
                    onChange={(e) => setForm({ ...form, sourcePlatform: (e.currentTarget as HTMLSelectElement).value })}
                  >
                    {PLATFORMS.map((p) => <option key={p} value={p}>{p || "未指定"}</option>)}
                  </select>
                </div>
                <div class="adm-field">
                  <label>原图出处 URL</label>
                  <input
                    class="adm-input"
                    placeholder="https://..."
                    value={form.sourceUrl}
                    onInput={(e) => setForm({ ...form, sourceUrl: (e.currentTarget as HTMLInputElement).value })}
                  />
                </div>
                <div class="adm-field">
                  <label>角色标签（逗号分隔）</label>
                  <input
                    class="adm-input"
                    value={form.charactersText}
                    onInput={(e) => setForm({ ...form, charactersText: (e.currentTarget as HTMLInputElement).value })}
                  />
                </div>
                <div class="adm-field">
                  <label>色调 / 展陈排序</label>
                  <div class="adm-row">
                    <select
                      class="adm-select"
                      style="flex:1"
                      value={form.tone}
                      onChange={(e) => setForm({ ...form, tone: (e.currentTarget as HTMLSelectElement).value })}
                    >
                      {TONES.map((t) => <option key={t} value={t}>{t || "默认"}</option>)}
                    </select>
                    <input
                      type="number"
                      class="adm-input"
                      style="width:110px"
                      value={form.sortOrder}
                      onInput={(e) => setForm({ ...form, sortOrder: Number((e.currentTarget as HTMLInputElement).value) })}
                    />
                  </div>
                </div>
              </div>
            </div>
            <footer class="adm-modal-foot">
              <button type="button" class="adm-btn" onClick={() => setModalOpen(false)}>取消</button>
              <button type="submit" class="adm-btn is-primary" disabled={saving} data-save-artwork>
                {saving ? "保存中…" : "保存作品"}
              </button>
            </footer>
          </form>
        </div>
      )}

      <MediaPickerModal
        open={pickerOpen}
        title="选择或上传画廊作品图片"
        acceptPrefix="image/"
        acceptAttr="image/*"
        onClose={() => setPickerOpen(false)}
        onSelect={(asset) => {
          setPickerOpen(false);
          setForm((prev) => ({ ...prev, imageAssetId: asset.id }));
          resolveAdminAssetPreview(asset.id)
            .then((url) => setForm((prev) => (prev.imageAssetId === asset.id ? { ...prev, previewUrl: url } : prev)))
            .catch(() => {});
        }}
      />
    </section>
  );
}
