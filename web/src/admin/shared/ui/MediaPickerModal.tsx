/**
 * 通用媒体上传与精选弹窗：支持拖入直传与缩略图点选，隐藏底层资产 ID 与校验术语。
 */
import { useEffect, useRef, useState } from "preact/hooks";
import { AssetState, type Asset } from "../../../gen/closuredesk/media/v1/admin_pb.ts";
import { pushToast } from "../bus/toast-bus.ts";
import { formatBytes } from "../lib/format.ts";
import { resolveAdminAssetPreview } from "../lib/media-preview.ts";
import { formatAdminError, isAbortError, mediaAdminClient } from "../lib/rpc.ts";
import { uploadMediaAsset, type UploadProgress } from "../lib/upload.ts";
import { AdminIcon } from "./AdminIcons.tsx";

const STAGE_LABEL: Record<UploadProgress["stage"], string> = {
  optimizing: "优化图片",
  hashing: "准备文件",
  preparing: "请求上传",
  uploading: "上传中",
  verifying: "处理中",
};

/** 惰性加载单个私有媒体缩略图，复用会话缓存避免重复请求。 */
export function AssetThumb({ asset }: { asset: Asset }) {
  const [url, setUrl] = useState("");
  const isImage = asset.contentType.startsWith("image/");

  useEffect(() => {
    if (!isImage || asset.state !== AssetState.READY) return;
    const ctrl = new AbortController();
    resolveAdminAssetPreview(asset.id, ctrl.signal)
      .then((next) => setUrl(next))
      .catch(() => {});
    return () => ctrl.abort();
  }, [asset.id, asset.state, isImage]);

  if (!isImage) {
    return (
      <div class="adm-thumb-fallback">
        <AdminIcon name={asset.contentType.startsWith("audio/") ? "audio" : "media"} size={22} />
        <span>{asset.contentType.startsWith("audio/") ? "AUDIO" : "FILE"}</span>
      </div>
    );
  }
  if (!url) {
    return (
      <div class="adm-thumb-fallback">
        <AdminIcon name="image" size={20} />
      </div>
    );
  }
  return <img class="adm-thumb-img" src={url} alt={asset.filename} loading="lazy" />;
}

export function MediaPickerModal({
  open,
  title = "选择或上传文件",
  acceptPrefix = "",
  acceptAttr = "image/*",
  onSelect,
  onClose,
}: {
  open: boolean;
  title?: string;
  acceptPrefix?: "image/" | "audio/" | "";
  acceptAttr?: string;
  onSelect: (asset: Asset) => void;
  onClose: () => void;
}) {
  const [assets, setAssets] = useState<Asset[]>([]);
  const [nextToken, setNextToken] = useState("");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [progress, setProgress] = useState<UploadProgress | null>(null);
  const [dragging, setDragging] = useState(false);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  async function loadPage(token = "", append = false, signal?: AbortSignal) {
    setLoading(true);
    setError("");
    try {
      const res = await mediaAdminClient.listAssets(
        { page: { pageSize: 30, pageToken: token }, state: AssetState.READY },
        { signal },
      );
      setAssets((prev) => (append ? [...prev, ...res.assets] : res.assets));
      setNextToken(res.nextPageToken);
    } catch (err) {
      if (!isAbortError(err)) setError(formatAdminError(err, "加载文件列表失败").message);
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    if (!open) return;
    const ctrl = new AbortController();
    void loadPage("", false, ctrl.signal);
    return () => ctrl.abort();
  }, [open]);

  if (!open) return null;

  const visible = acceptPrefix
    ? assets.filter((a) => a.contentType.startsWith(acceptPrefix))
    : assets;

  async function handleFile(file: File | undefined) {
    if (!file) return;
    setError("");
    try {
      const created = await uploadMediaAsset(file, { onProgress: setProgress });
      setAssets((prev) => [created, ...prev.filter((x) => x.id !== created.id)]);
      pushToast(`已上传：${created.filename}`, "success");
      onSelect(created);
    } catch (err) {
      setError(formatAdminError(err, "上传失败").message);
    } finally {
      setProgress(null);
      if (fileInputRef.current) fileInputRef.current.value = "";
    }
  }

  return (
    <div class="adm-modal-backdrop" onClick={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div class="adm-modal is-wide" role="dialog" aria-modal="true" aria-label={title}>
        <div class="adm-top-rail" aria-hidden="true"><i /><i /><i /></div>
        <header class="adm-modal-head">
          <h3>{title}</h3>
          <button type="button" class="adm-icon-btn" onClick={onClose} aria-label="关闭">
            <AdminIcon name="close" size={16} />
          </button>
        </header>

        <div class="adm-modal-body">
          <div
            class={`adm-dropzone${dragging ? " is-dragging" : ""}`}
            onDragOver={(e) => { e.preventDefault(); setDragging(true); }}
            onDragLeave={() => setDragging(false)}
            onDrop={(e) => {
              e.preventDefault();
              setDragging(false);
              void handleFile(e.dataTransfer?.files?.[0]);
            }}
          >
            <input
              ref={fileInputRef}
              type="file"
              accept={acceptAttr}
              hidden
              onChange={(e) => void handleFile((e.currentTarget as HTMLInputElement).files?.[0])}
            />
            <button
              type="button"
              class="adm-btn is-primary"
              disabled={Boolean(progress)}
              onClick={() => fileInputRef.current?.click()}
            >
              <AdminIcon name="upload" size={15} />
              <span>{progress ? `${STAGE_LABEL[progress.stage]} ${progress.percent}%` : "上传新文件"}</span>
            </button>
            <span class="adm-muted">支持直接拖拽文件到这里，或从下方已传素材中直接复用</span>
          </div>

          {error && <div class="adm-alert is-danger">{error}</div>}

          <div class="adm-media-picker-grid">
            {visible.map((asset) => (
              <button
                key={asset.id}
                type="button"
                class="adm-media-pick-card"
                onClick={() => onSelect(asset)}
              >
                <div class="adm-media-pick-thumb">
                  <AssetThumb asset={asset} />
                </div>
                <div class="adm-media-pick-meta">
                  <strong title={asset.filename}>{asset.filename}</strong>
                  <span>{formatBytes(asset.sizeBytes)}</span>
                </div>
              </button>
            ))}
          </div>

          {!loading && visible.length === 0 && (
            <p class="adm-empty">还没有可用素材，点击上方按钮或拖入文件即可上传。</p>
          )}

          {nextToken && (
            <div class="adm-center-row">
              <button
                type="button"
                class="adm-btn"
                disabled={loading}
                onClick={() => void loadPage(nextToken, true)}
              >
                {loading ? "加载中…" : "加载更多"}
              </button>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
