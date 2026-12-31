/**
 * 媒体存储管理组件（收纳于「站点与维护」->「存储与清理」）：
 * - 按图片 / 音频 / 待处理筛选，拖入即传，删除时保留服务端引用保护；
 * - 隐藏 SHA-256、复制 UUID 等开发噪音，聚焦素材浏览与闲置清理。
 */
import { useEffect, useRef, useState } from "preact/hooks";
import { timestampDate } from "@bufbuild/protobuf/wkt";
import { AssetState, type Asset } from "../../../gen/closuredesk/media/v1/admin_pb.ts";
import { requestConfirm } from "../../shared/bus/confirm-bus.ts";
import { pushToast } from "../../shared/bus/toast-bus.ts";
import { formatBytes, formatLocalTime } from "../../shared/lib/format.ts";
import { formatAdminError, isAbortError, makeMutation, mediaAdminClient } from "../../shared/lib/rpc.ts";
import { uploadMediaAsset, type UploadProgress } from "../../shared/lib/upload.ts";
import { AdminIcon } from "../../shared/ui/AdminIcons.tsx";
import { AssetThumb } from "../../shared/ui/MediaPickerModal.tsx";

type MediaFilter = "all" | "image" | "audio" | "other";

export function MediaPage({ embedded = false }: { embedded?: boolean }) {
  const [filter, setFilter] = useState<MediaFilter>("all");
  const [assets, setAssets] = useState<Asset[]>([]);
  const [nextToken, setNextToken] = useState("");
  const [loading, setLoading] = useState(true);
  const [busyId, setBusyId] = useState("");
  const [error, setError] = useState("");
  const [uploadQueueMsg, setUploadQueueMsg] = useState("");
  const [dragging, setDragging] = useState(false);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  async function loadPage(state: AssetState, token = "", append = false, signal?: AbortSignal) {
    setLoading(true);
    setError("");
    try {
      const res = await mediaAdminClient.listAssets(
        { page: { pageSize: 30, pageToken: token }, state },
        { signal },
      );
      setAssets((prev) => (append ? [...prev, ...res.assets] : res.assets));
      setNextToken(res.nextPageToken);
    } catch (err) {
      if (!isAbortError(err)) setError(formatAdminError(err, "加载素材列表失败").message);
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    const ctrl = new AbortController();
    const state = filter === "other" ? AssetState.UNSPECIFIED : AssetState.READY;
    void loadPage(state, "", false, ctrl.signal);
    return () => ctrl.abort();
  }, [filter]);

  async function handleFiles(fileList: FileList | File[]) {
    const files = [...fileList];
    if (!files.length) return;
    setError("");
    for (let i = 0; i < files.length; i++) {
      const file = files[i];
      try {
        const uploaded = await uploadMediaAsset(file, {
          onProgress: (p: UploadProgress) => {
            const action = p.stage === "optimizing" ? "优化图片" : "上传";
            setUploadQueueMsg(`(${i + 1}/${files.length}) ${action} ${file.name} (${p.percent}%)…`);
          },
        });
        setAssets((prev) => [uploaded, ...prev.filter((x) => x.id !== uploaded.id)]);
        pushToast(`已上传：${uploaded.filename}`, "success");
      } catch (err) {
        setError(formatAdminError(err, `上传 ${file.name} 失败`).message);
      }
    }
    setUploadQueueMsg("");
    if (fileInputRef.current) fileInputRef.current.value = "";
  }

  async function handleDelete(asset: Asset) {
    const ok = await requestConfirm({
      title: `删除文件「${asset.filename}」`,
      message: "如果该文件仍被文章、画廊、项目封面或音乐引用，系统会自动拦截删除以确保线上链接不失效。",
      confirmText: "确认删除",
      tone: "danger",
    });
    if (!ok) return;
    setBusyId(asset.id);
    setError("");
    try {
      await mediaAdminClient.deleteAsset({ mutation: makeMutation(asset.etag), id: asset.id });
      setAssets((prev) => prev.filter((a) => a.id !== asset.id));
      pushToast(`已清理文件：${asset.filename}`, "success");
    } catch (err) {
      const info = formatAdminError(err, "删除失败");
      setError(info.isPrecondition ? `无法删除「${asset.filename}」：该资产正被其他内容引用，请先解除引用。` : info.message);
    } finally {
      setBusyId("");
    }
  }

  const visible = assets.filter((a) => {
    if (filter === "image") return a.contentType.startsWith("image/");
    if (filter === "audio") return a.contentType.startsWith("audio/");
    if (filter === "other") return a.state !== AssetState.READY;
    return true;
  });

  return (
    <section>
      {!embedded && (
        <div class="adm-page-head">
          <div>
            <h2>存储与清理</h2>
            <p>管理已上传的图片与音频素材，安全清理不再被引用的闲置文件。</p>
          </div>
        </div>
      )}

      <div
        class={`adm-dropzone${dragging ? " is-dragging" : ""}`}
        onDragOver={(e) => { e.preventDefault(); setDragging(true); }}
        onDragLeave={() => setDragging(false)}
        onDrop={(e) => {
          e.preventDefault();
          setDragging(false);
          if (e.dataTransfer?.files?.length) void handleFiles(e.dataTransfer.files);
        }}
      >
        <input
          ref={fileInputRef}
          type="file"
          multiple
          hidden
          onChange={(e) => {
            const files = (e.currentTarget as HTMLInputElement).files;
            if (files?.length) void handleFiles(files);
          }}
        />
        <button
          type="button"
          class="adm-btn is-primary"
          disabled={Boolean(uploadQueueMsg)}
          onClick={() => fileInputRef.current?.click()}
          data-upload-media
        >
          <AdminIcon name="upload" size={15} />
          <span>{uploadQueueMsg || "选择或拖拽文件上传"}</span>
        </button>
        <span class="adm-muted">支持常见图片（WebP / PNG / JPEG / SVG）与音频文件</span>
      </div>

      <div class="adm-toolbar">
        <div class="adm-segmented">
          {([
            ["all", "全部已就绪"],
            ["image", "图片"],
            ["audio", "音频"],
            ["other", "异常/待处理"],
          ] as const).map(([key, label]) => (
            <button
              key={key}
              type="button"
              class={`adm-seg-btn${filter === key ? " is-active" : ""}`}
              onClick={() => setFilter(key)}
            >
              {label}
            </button>
          ))}
        </div>
        <span class="adm-subtle">共 {visible.length} 个文件</span>
      </div>

      {error && <div class="adm-alert is-danger">{error}</div>}

      {visible.length > 0 ? (
        <div class="adm-media-grid">
          {visible.map((asset) => {
            const created = asset.createdAt ? timestampDate(asset.createdAt) : null;
            return (
              <article key={asset.id} class="adm-media-card" data-asset-card={asset.id}>
                <div class="adm-media-pick-thumb">
                  <AssetThumb asset={asset} />
                </div>
                <div class="adm-media-pick-meta">
                  <strong title={asset.filename}>{asset.filename}</strong>
                  <span>{formatBytes(asset.sizeBytes)} · {formatLocalTime(created)}</span>
                  <div class="adm-row" style="justify-content:flex-end;margin-top:4px">
                    <button
                      type="button"
                      class="adm-btn is-xs is-danger"
                      disabled={busyId === asset.id}
                      onClick={() => void handleDelete(asset)}
                      data-delete-asset={asset.id}
                    >
                      <AdminIcon name="trash" size={12} />
                      <span>删除</span>
                    </button>
                  </div>
                </div>
              </article>
            );
          })}
        </div>
      ) : (
        <p class="adm-empty">{loading ? "正在加载素材…" : "当前分类下暂无文件"}</p>
      )}

      {nextToken && (
        <div class="adm-center-row">
          <button
            type="button"
            class="adm-btn"
            disabled={loading}
            onClick={() => void loadPage(filter === "other" ? AssetState.UNSPECIFIED : AssetState.READY, nextToken, true)}
          >
            {loading ? "加载中…" : "加载更多"}
          </button>
        </div>
      )}
    </section>
  );
}
