/**
 * 通用 R2 媒体直传与选择器弹窗：
 * - 支持直接拖拽/选择文件执行三步直传（计算 SHA-256 -> BeginUpload -> PUT -> CompleteUpload）；
 * - 支持按 MIME 前缀（image/、audio/）从已有 READY 媒体库分页挑选；
 * - 缩略图统一经 resolveAdminAssetPreview 会话缓存加载，禁止重复请求预览接口。
 */
import { useEffect, useRef, useState } from "preact/hooks";
import { AssetState, type Asset } from "../../gen/closuredesk/media/v1/admin_pb.ts";
import { formatBytes } from "../lib/base.ts";
import { resolveAdminAssetPreview } from "../lib/media-preview.ts";
import { formatAdminError, isAbortError, mediaAdminClient } from "../lib/rpc.ts";
import { uploadMediaAsset, type UploadProgress } from "../lib/upload.ts";
import { pushToast } from "./Toast.tsx";

const STAGE_LABEL: Record<UploadProgress["stage"], string> = {
  hashing: "计算 SHA-256",
  preparing: "申请上传凭证",
  uploading: "直传对象存储",
  verifying: "服务端安全校验",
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
        <span>{asset.contentType.startsWith("audio/") ? "AUDIO" : "FILE"}</span>
      </div>
    );
  }
  if (!url) {
    return <div class="adm-thumb-fallback"><span>IMG</span></div>;
  }
  return <img class="adm-thumb-img" src={url} alt={asset.filename} loading="lazy" />;
}

export function MediaPickerModal({
  open,
  title = "选择或上传媒体",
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
      if (!isAbortError(err)) setError(formatAdminError(err, "加载媒体库失败").message);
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
      pushToast(`已上传并校验：${created.filename}`, "success");
      onSelect(created);
    } catch (err) {
      setError(formatAdminError(err, "文件上传失败").message);
    } finally {
      setProgress(null);
      if (fileInputRef.current) fileInputRef.current.value = "";
    }
  }

  return (
    <div class="adm-modal-backdrop" onClick={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div class="adm-modal is-wide" role="dialog" aria-modal="true" aria-label={title}>
        <header class="adm-modal-head">
          <h3>{title}</h3>
          <button type="button" class="adm-btn is-sm" onClick={onClose}>关闭</button>
        </header>

        <div class="adm-modal-body">
          <div class="adm-upload-strip">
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
              {progress ? `${STAGE_LABEL[progress.stage]} ${progress.percent}%` : "上传新文件到 R2"}
            </button>
            <span class="adm-muted">支持直接从已就绪媒体库复用，避免重复上传</span>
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
                  <span>{formatBytes(asset.sizeBytes)} · {asset.contentType}</span>
                </div>
              </button>
            ))}
          </div>

          {!loading && visible.length === 0 && (
            <p class="adm-empty">当前筛选下没有可用的就绪媒体，请点击上方按钮上传。</p>
          )}

          {nextToken && (
            <div class="adm-center-row">
              <button
                type="button"
                class="adm-btn"
                disabled={loading}
                onClick={() => void loadPage(nextToken, true)}
              >
                {loading ? "加载中…" : "加载更多媒体"}
              </button>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
