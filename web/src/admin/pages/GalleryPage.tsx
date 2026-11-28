/**
 * 画廊展陈（/admin/gallery）—— 拍立得画廊墙：
 * - 彻底移除无意义的「作品标题」与僵尸「色调」字段，聚焦图片、画师署名与焦点构图；
 * - 顶部支持直接拖拽/选择图片一键上传并入墙；
 * - 卡片支持拖拽调整书桌相片叠顺序，点击卡片在右侧滑出抽屉微调焦点与画师信息。
 */
import { useEffect, useRef, useState } from "preact/hooks";
import type { Artwork } from "../../gen/closuredesk/gallery/v1/gallery_pb.ts";
import { AdminIcon } from "../components/AdminIcons.tsx";
import { requestConfirm } from "../components/ConfirmDialog.tsx";
import { ConflictBanner } from "../components/ConflictBanner.tsx";
import { FocalPointPicker } from "../components/FocalPointPicker.tsx";
import { MediaPickerModal } from "../components/MediaPickerModal.tsx";
import { SlideDrawer } from "../components/SlideDrawer.tsx";
import { TagInput } from "../components/TagInput.tsx";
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
import { detectArtworkPlatform } from "../lib/slug.ts";
import { uploadMediaAsset, type UploadProgress } from "../lib/upload.ts";

const PLATFORMS = [
  { id: "", label: "自动识别 / 不指定" },
  { id: "pixiv", label: "Pixiv" },
  { id: "twitter", label: "X / Twitter" },
  { id: "lofter", label: "Lofter" },
  { id: "danbooru", label: "Danbooru" },
  { id: "official", label: "鹰角官方" },
  { id: "other", label: "其他来源" },
] as const;

interface ArtworkForm {
  id: string;
  etag: string;
  artistName: string;
  artistUrl: string;
  sourcePlatform: string;
  sourceUrl: string;
  characters: string[];
  focalX: number | undefined;
  focalY: number | undefined;
  sortOrder: number;
  imageAssetId: string;
  previewUrl: string;
}

function emptyArtworkForm(nextOrder = 0): ArtworkForm {
  return {
    id: "",
    etag: "",
    artistName: "",
    artistUrl: "",
    sourcePlatform: "",
    sourceUrl: "",
    characters: [],
    focalX: undefined,
    focalY: undefined,
    sortOrder: nextOrder,
    imageAssetId: "",
    previewUrl: "",
  };
}

function artworkToForm(art: Artwork): ArtworkForm {
  const d = art.details;
  return {
    id: art.id,
    etag: art.etag,
    artistName: d?.artistName ?? "",
    artistUrl: d?.artistUrl ?? "",
    sourcePlatform: d?.sourcePlatform ?? "",
    sourceUrl: d?.sourceUrl ?? "",
    characters: [...(d?.characters ?? [])],
    focalX: d?.focalX,
    focalY: d?.focalY,
    sortOrder: d?.sortOrder ?? 0,
    imageAssetId: art.image?.id ?? "",
    previewUrl: art.image?.url ? resolveSiteUrl(art.image.url) : "",
  };
}

function artworkToMaskObject(form: ArtworkForm): Record<string, unknown> {
  return {
    details: {
      artistName: form.artistName.trim(),
      artistUrl: form.artistUrl.trim(),
      sourcePlatform: form.sourcePlatform,
      sourceUrl: form.sourceUrl.trim(),
      characters: form.characters,
      focalX: form.focalX,
      focalY: form.focalY,
      sortOrder: Number(form.sortOrder) || 0,
    },
    imageAssetId: form.imageAssetId.trim(),
  };
}

function artworkToProtoSpec(form: ArtworkForm) {
  return {
    details: {
      artistName: form.artistName.trim(),
      artistUrl: form.artistUrl.trim(),
      sourcePlatform: form.sourcePlatform,
      sourceUrl: form.sourceUrl.trim(),
      characters: form.characters,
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
  const [reordering, setReordering] = useState(false);
  const [error, setError] = useState("");
  const [conflictMsg, setConflictMsg] = useState("");

  const [drawerOpen, setDrawerOpen] = useState(false);
  const [pickerOpen, setPickerOpen] = useState(false);
  const [formInit, setFormInit] = useState<ArtworkForm | null>(null);
  const [form, setForm] = useState<ArtworkForm>(emptyArtworkForm());

  const [dragIdx, setDragIdx] = useState<number | null>(null);
  const [dropActive, setDropActive] = useState(false);
  const [uploadMsg, setUploadMsg] = useState("");
  const fileInputRef = useRef<HTMLInputElement | null>(null);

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
      if (!isAbortError(err)) setError(formatAdminError(err, "加载画廊失败").message);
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
    setForm({ ...f, characters: [...f.characters] });
    setError("");
    setConflictMsg("");
    setDrawerOpen(true);
  }

  /** 拖入图片快速上传：单张直接打开标注抽屉；多张批量加入画廊后可逐张补充画师。 */
  async function handleQuickUpload(files: FileList | File[]) {
    const list = [...files].filter((f) => f.type.startsWith("image/"));
    if (!list.length) return;
    setError("");

    if (list.length === 1) {
      const file = list[0];
      try {
        const asset = await uploadMediaAsset(file, {
          onProgress: (p: UploadProgress) => setUploadMsg(
            `正在${p.stage === "optimizing" ? "优化" : "上传"} ${file.name} (${p.percent}%)…`,
          ),
        });
        const preview = await resolveAdminAssetPreview(asset.id).catch(() => "");
        const blank = {
          ...emptyArtworkForm(artworks.length),
          imageAssetId: asset.id,
          previewUrl: preview,
        };
        setFormInit(null);
        setForm(blank);
        setDrawerOpen(true);
        pushToast("图片已上传，补充画师与焦点后保存即可上墙", "info");
      } catch (err) {
        setError(formatAdminError(err, "上传图片失败").message);
      } finally {
        setUploadMsg("");
        if (fileInputRef.current) fileInputRef.current.value = "";
      }
      return;
    }

    // 批量快速上墙
    let nextOrder = artworks.length;
    const createdList: Artwork[] = [];
    for (let i = 0; i < list.length; i++) {
      const file = list[i];
      try {
        const asset = await uploadMediaAsset(file, {
          onProgress: (p: UploadProgress) => setUploadMsg(
            `(${i + 1}/${list.length}) ${p.stage === "optimizing" ? "优化" : "上传"} ${file.name} (${p.percent}%)…`,
          ),
        });
        const res = await galleryAdminClient.createArtwork({
          mutation: makeMutation(),
          spec: {
            imageAssetId: asset.id,
            details: {
              artistName: "",
              artistUrl: "",
              sourcePlatform: "",
              sourceUrl: "",
              characters: [],
              sortOrder: nextOrder++,
            },
          },
        });
        if (res.artwork) createdList.push(res.artwork);
      } catch (err) {
        setError(formatAdminError(err, `添加 ${file.name} 失败`).message);
      }
    }
    if (createdList.length) {
      setArtworks((prev) => [...prev, ...createdList]);
      invalidatePublicCache(["gallery:artworks"]);
      pushToast(`已添加 ${createdList.length} 张画作到相片叠`, "success");
    }
    setUploadMsg("");
    if (fileInputRef.current) fileInputRef.current.value = "";
  }

  async function saveArtwork(e: Event) {
    e.preventDefault();
    if (!form.imageAssetId.trim()) {
      setError("请先选择或上传一张图片");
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
          pushToast("已添加到画廊相片叠", "success");
          setDrawerOpen(false);
        }
      } else if (formInit) {
        const paths = diffFieldMask(
          artworkToMaskObject(formInit),
          artworkToMaskObject(form),
          ["details.characters"],
        );
        if (!paths.length) {
          setDrawerOpen(false);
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
          pushToast("画作信息已保存", "success");
          setDrawerOpen(false);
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
    const artistLabel = art.details?.artistName ? `画师 ${art.details.artistName} 的作品` : "这张画作";
    const ok = await requestConfirm({
      title: "移出画廊相片叠",
      message: `确认从书桌相片叠移除${artistLabel}？原始图片素材仍会保留在存储库中。`,
      confirmText: "确认移除",
      tone: "danger",
    });
    if (!ok) return;
    setSaving(true);
    setError("");
    try {
      await galleryAdminClient.deleteArtwork({ mutation: makeMutation(art.etag), id: art.id });
      setArtworks((prev) => prev.filter((a) => a.id !== art.id));
      invalidatePublicCache(["gallery:artworks"]);
      pushToast("已从画廊移除", "success");
      if (form.id === art.id) setDrawerOpen(false);
    } catch (err) {
      setError(formatAdminError(err, "移除失败").message);
    } finally {
      setSaving(false);
    }
  }

  /** 拖拽排序：仅向真正改变 sortOrder 的画作发送轻量 updateArtwork(details.sort_order)。 */
  async function reorderArtworks(fromIdx: number, toIdx: number) {
    if (fromIdx === toIdx || fromIdx < 0 || toIdx < 0 || reordering) return;
    const reordered = [...artworks];
    const [moved] = reordered.splice(fromIdx, 1);
    reordered.splice(toIdx, 0, moved);
    setArtworks(reordered);

    const changed = reordered
      .map((art, index) => ({ art, nextOrder: index }))
      .filter(({ art, nextOrder }) => (art.details?.sortOrder ?? 0) !== nextOrder);
    if (!changed.length) return;

    setReordering(true);
    try {
      const updatedMap = new Map<string, Artwork>();
      for (const { art, nextOrder } of changed) {
        const res = await galleryAdminClient.updateArtwork({
          mutation: makeMutation(art.etag),
          id: art.id,
          spec: {
            imageAssetId: art.image?.id ?? "",
            details: {
              artistName: art.details?.artistName ?? "",
              artistUrl: art.details?.artistUrl ?? "",
              sourcePlatform: art.details?.sourcePlatform ?? "",
              sourceUrl: art.details?.sourceUrl ?? "",
              characters: [...(art.details?.characters ?? [])],
              focalX: art.details?.focalX,
              focalY: art.details?.focalY,
              sortOrder: nextOrder,
            },
          },
          updateMask: { paths: ["details.sort_order"] },
        });
        if (res.artwork) updatedMap.set(res.artwork.id, res.artwork);
      }
      setArtworks((prev) => prev.map((item) => updatedMap.get(item.id) ?? item));
      invalidatePublicCache(["gallery:artworks"]);
      pushToast("相片叠顺序已更新", "success");
    } catch (err) {
      pushToast(formatAdminError(err, "保存顺序失败，已恢复原序").message, "error");
      void loadArtworks();
    } finally {
      setReordering(false);
    }
  }

  return (
    <section>
      <div class="adm-page-head">
        <div>
          <h2>画廊展陈</h2>
          <p>直接拖入插画即可上墙，标注画师与画面重心，拖拽卡片调整书桌相片叠顺序。</p>
        </div>
        <div class="adm-head-actions">
          <button
            type="button"
            class="adm-btn"
            onClick={() => {
              setFormInit(null);
              setForm(emptyArtworkForm(artworks.length));
              setPickerOpen(true);
            }}
            data-new-artwork
          >
            <AdminIcon name="image" size={15} />
            <span>从已有图片挑选</span>
          </button>
          <button
            type="button"
            class="adm-btn is-primary"
            disabled={Boolean(uploadMsg)}
            onClick={() => fileInputRef.current?.click()}
          >
            <AdminIcon name="upload" size={15} />
            <span>{uploadMsg || "上传新画作"}</span>
          </button>
        </div>
      </div>

      <div
        class={`adm-dropzone${dropActive ? " is-dragging" : ""}`}
        onDragOver={(e) => { e.preventDefault(); setDropActive(true); }}
        onDragLeave={() => setDropActive(false)}
        onDrop={(e) => {
          e.preventDefault();
          setDropActive(false);
          if (e.dataTransfer?.files?.length) void handleQuickUpload(e.dataTransfer.files);
        }}
      >
        <input
          ref={fileInputRef}
          type="file"
          accept="image/*"
          multiple
          hidden
          onChange={(e) => {
            const files = (e.currentTarget as HTMLInputElement).files;
            if (files?.length) void handleQuickUpload(files);
          }}
        />
        <div class="adm-row">
          <AdminIcon name="sparkles" size={16} />
          <span>{uploadMsg || "把插画直接拖到这里——单张自动弹出标注，多张直接批量上墙"}</span>
        </div>
        <span class="adm-subtle">共 {artworks.length} 张藏图{reordering ? " · 正在同步排序…" : ""}</span>
      </div>

      <ConflictBanner
        message={conflictMsg}
        onReload={() => { setDrawerOpen(false); void loadArtworks(); }}
        onDismiss={() => setConflictMsg("")}
      />
      {error && <div class="adm-alert is-danger">{error}</div>}

      {artworks.length > 0 ? (
        <div class="adm-polaroid-grid">
          {artworks.map((art, idx) => {
            const url = art.image?.url ? resolveSiteUrl(art.image.url) : "";
            const fx = art.details?.focalX ?? 50;
            const fy = art.details?.focalY ?? 25;
            const artist = art.details?.artistName?.trim();
            return (
              <article
                key={art.id}
                class={`adm-polaroid-card${dragIdx === idx ? " is-dragging" : ""}`}
                data-artwork-card={art.id}
                draggable
                onDragStart={() => setDragIdx(idx)}
                onDragOver={(e) => e.preventDefault()}
                onDrop={() => {
                  if (dragIdx !== null) void reorderArtworks(dragIdx, idx);
                  setDragIdx(null);
                }}
                onDragEnd={() => setDragIdx(null)}
              >
                <div class="adm-polaroid-frame" onClick={() => openEdit(art)} style="cursor:pointer">
                  {url ? (
                    <img
                      src={url}
                      alt={artist ? `by ${artist}` : "画廊藏图"}
                      loading="lazy"
                      style={`object-position:${fx}% ${fy}%`}
                    />
                  ) : (
                    <div class="adm-thumb-fallback">NO IMG</div>
                  )}
                  <span class="adm-polaroid-index">#{String(idx + 1).padStart(2, "0")}</span>
                </div>

                <div class="adm-polaroid-meta">
                  <span class="adm-polaroid-artist" title={artist || "未标注画师"}>
                    {artist ? `by ${artist}` : <span class="adm-subtle">未标注画师</span>}
                  </span>
                  <div class="adm-polaroid-actions">
                    <button
                      type="button"
                      class="adm-icon-btn"
                      title="编辑画师与焦点"
                      aria-label="编辑"
                      onClick={() => openEdit(art)}
                    >
                      <AdminIcon name="edit" size={14} />
                    </button>
                    <button
                      type="button"
                      class="adm-icon-btn is-danger"
                      title="移除"
                      aria-label="删除"
                      disabled={saving}
                      onClick={() => void deleteArtwork(art)}
                    >
                      <AdminIcon name="trash" size={14} />
                    </button>
                  </div>
                </div>
              </article>
            );
          })}
        </div>
      ) : (
        <p class="adm-empty">{loading ? "正在展开相片叠…" : "画廊还是空的，把喜欢的画作拖进上方虚线框吧"}</p>
      )}

      <SlideDrawer
        open={drawerOpen}
        wide
        title={form.id ? "编辑画作标注与焦点" : "新画作上墙"}
        subtitle="点击画面微调书桌相片叠的裁切重心，只需标注画师即可"
        onClose={() => setDrawerOpen(false)}
        footer={
          <>
            <button type="button" class="adm-btn" onClick={() => setDrawerOpen(false)}>取消</button>
            <button
              type="button"
              class="adm-btn is-primary"
              disabled={saving}
              onClick={(e) => void saveArtwork(e)}
              data-save-artwork
            >
              {saving ? "保存中…" : "保存作品"}
            </button>
          </>
        }
      >
        <form onSubmit={(e) => void saveArtwork(e)}>
          <div class="adm-form-grid">
            <FocalPointPicker
              imageUrl={form.previewUrl}
              artistName={form.artistName}
              focalX={form.focalX}
              focalY={form.focalY}
              onChange={({ focalX, focalY }) => setForm((prev) => ({ ...prev, focalX, focalY }))}
            />

            <div class="adm-field is-full">
              <div class="adm-row" style="justify-content:space-between">
                <span class="adm-subtle">想更换这张作品的图片？</span>
                <button type="button" class="adm-btn is-xs" onClick={() => setPickerOpen(true)}>
                  <AdminIcon name="image" size={13} />
                  <span>更换图片</span>
                </button>
              </div>
            </div>

            <div class="adm-field">
              <label for="art-artist-name">画师署名</label>
              <input
                id="art-artist-name"
                class="adm-input"
                placeholder="例如：幻象黑兔（显示为 by xxx）"
                value={form.artistName}
                onInput={(e) => setForm({ ...form, artistName: (e.currentTarget as HTMLInputElement).value })}
              />
            </div>

            <div class="adm-field">
              <label for="art-artist-url">画师主页链接（可选）</label>
              <input
                id="art-artist-url"
                class="adm-input"
                placeholder="https://www.pixiv.net/users/..."
                value={form.artistUrl}
                onInput={(e) => {
                  const val = (e.currentTarget as HTMLInputElement).value;
                  const detected = !form.sourcePlatform ? detectArtworkPlatform(val) : form.sourcePlatform;
                  setForm({ ...form, artistUrl: val, sourcePlatform: detected });
                }}
              />
            </div>

            <div class="adm-field is-full">
              <details class="adm-disclosure" open={Boolean(form.sourceUrl || form.characters.length)}>
                <summary>
                  <span>来源出处与角色标签（可选，用于灯箱展示）</span>
                  <AdminIcon name="chevron-down" size={14} />
                </summary>
                <div class="adm-disclosure-body">
                  <div class="adm-form-grid">
                    <div class="adm-field">
                      <label for="art-source-url">原图出处链接</label>
                      <input
                        id="art-source-url"
                        class="adm-input"
                        placeholder="粘贴 Pixiv / X / Lofter 链接自动识别平台"
                        value={form.sourceUrl}
                        onInput={(e) => {
                          const val = (e.currentTarget as HTMLInputElement).value;
                          const detected = detectArtworkPlatform(val);
                          setForm({
                            ...form,
                            sourceUrl: val,
                            sourcePlatform: detected || form.sourcePlatform,
                          });
                        }}
                      />
                    </div>
                    <div class="adm-field">
                      <label for="art-platform">来源平台</label>
                      <select
                        id="art-platform"
                        class="adm-select"
                        value={form.sourcePlatform}
                        onChange={(e) => setForm({ ...form, sourcePlatform: (e.currentTarget as HTMLSelectElement).value })}
                      >
                        {PLATFORMS.map((p) => <option key={p.id} value={p.id}>{p.label}</option>)}
                      </select>
                    </div>
                    <div class="adm-field is-full">
                      <label>出场角色标签</label>
                      <TagInput
                        values={form.characters}
                        onChange={(characters) => setForm({ ...form, characters })}
                        placeholder="输入角色名回车添加，如 阿米娅、特蕾西娅…"
                      />
                    </div>
                  </div>
                </div>
              </details>
            </div>
          </div>
        </form>
      </SlideDrawer>

      <MediaPickerModal
        open={pickerOpen}
        title="选择或上传画廊图片"
        acceptPrefix="image/"
        acceptAttr="image/*"
        onClose={() => setPickerOpen(false)}
        onSelect={(asset) => {
          setPickerOpen(false);
          setForm((prev) => ({ ...prev, imageAssetId: asset.id }));
          setDrawerOpen(true);
          resolveAdminAssetPreview(asset.id)
            .then((url) => setForm((prev) => (prev.imageAssetId === asset.id ? { ...prev, previewUrl: url } : prev)))
            .catch(() => {});
        }}
      />
    </section>
  );
}
