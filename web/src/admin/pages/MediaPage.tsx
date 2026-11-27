/**
 * 媒体资产库运维页（/admin/media）：
 * - 支持多文件拖拽顺序直传（SHA-256 -> BeginUpload -> PUT -> CompleteUpload）；
 * - 按资产状态筛选并游标分页浏览，所有图片缩略图经会话级缓存懒加载；
 * - 删除受保护（若被文章/图库/项目/曲目引用，清晰反馈后端 FailedPrecondition 提示）。
 */
import { useEffect, useRef, useState } from "preact/hooks";
import { timestampDate } from "@bufbuild/protobuf/wkt";
import { AssetState, type Asset } from "../../gen/closuredesk/media/v1/admin_pb.ts";
import { AssetThumb } from "../components/MediaPickerModal.tsx";
import { pushToast } from "../components/Toast.tsx";
import { formatBytes, formatLocalTime } from "../lib/base.ts";
import { formatAdminError, isAbortError, makeMutation, mediaAdminClient } from "../lib/rpc.ts";
import { uploadMediaAsset, type UploadProgress } from "../lib/upload.ts";

const STATE_OPTIONS = [
  { value: AssetState.UNSPECIFIED, label: "全部状态" },
  { value: AssetState.READY, label: "已就绪 (READY)" },
  { value: AssetState.PENDING, label: "上传中 (PENDING)" },
  { value: AssetState.REJECTED, label: "已拒绝 (REJECTED)" },
  { value: AssetState.EXPIRED, label: "已过期 (EXPIRED)" },
];

function stateBadge(state: AssetState): { label: string; cls: string } {
  switch (state) {
    case AssetState.READY: return { label: "READY", cls: "is-success" };
    case AssetState.PENDING: return { label: "PENDING", cls: "is-warning" };
    case AssetState.REJECTED: return { label: "REJECTED", cls: "is-danger" };
    case AssetState.EXPIRED: return { label: "EXPIRED", cls: "" };
    default: return { label: "UNKNOWN", cls: "" };
  }
}

export function MediaPage() {
  const [stateFilter, setStateFilter] = useState<AssetState>(AssetState.READY);
  const [assets, setAssets] = useState<Asset[]>([]);
  const [nextToken, setNextToken] = useState("");
  const [loading, setLoading] = useState(true);
  const [busyId, setBusyId] = useState("");
  const [error, setError] = useState("");
  const [uploadQueueMsg, setUploadQueueMsg] = useState("");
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
      if (!isAbortError(err)) setError(formatAdminError(err, "加载媒体库失败").message);
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    const ctrl = new AbortController();
    void loadPage(stateFilter, "", false, ctrl.signal);
    return () => ctrl.abort();
  }, [stateFilter]);

  async function handleFiles(fileList: FileList | File[]) {
    const files = [...fileList];
    if (!files.length) return;
    setError("");
    for (let i = 0; i < files.length; i++) {
      const file = files[i];
      try {
        const uploaded = await uploadMediaAsset(file, {
          onProgress: (p: UploadProgress) => {
            setUploadQueueMsg(`(${i + 1}/${files.length}) ${file.name} · ${p.stage} ${p.percent}%`);
          },
        });
        if (stateFilter === AssetState.UNSPECIFIED || stateFilter === AssetState.READY) {
          setAssets((prev) => [uploaded, ...prev.filter((x) => x.id !== uploaded.id)]);
        }
        pushToast(`上传成功：${uploaded.filename}`, "success");
      } catch (err) {
        setError(formatAdminError(err, `上传 ${file.name} 失败`).message);
      }
    }
    setUploadQueueMsg("");
    if (fileInputRef.current) fileInputRef.current.value = "";
  }

  async function handleDelete(asset: Asset) {
    if (!window.confirm(`确认删除媒体「${asset.filename}」？被文章、画廊、项目或曲目引用中的文件会被服务端拒绝删除。`)) {
      return;
    }
    setBusyId(asset.id);
    setError("");
    try {
      await mediaAdminClient.deleteAsset({ mutation: makeMutation(asset.etag), id: asset.id });
      setAssets((prev) => prev.filter((a) => a.id !== asset.id));
      pushToast(`已删除并登记后台对象回收：${asset.filename}`, "success");
    } catch (err) {
      const info = formatAdminError(err, "删除媒体失败");
      setError(info.isPrecondition ? `无法删除「${asset.filename}」：该资产正被其他内容引用，请先解除引用。` : info.message);
    } finally {
      setBusyId("");
    }
  }

  return (
    <section>
      <div class="adm-page-head">
        <div>
          <h2>媒体资产库</h2>
          <p>统一管理 R2 私有对象存储的图片与音频文件，校验 SHA-256 与魔数，删除自动执行引用安全检查。</p>
        </div>
        <button
          type="button"
          class="adm-btn"
          disabled={loading}
          onClick={() => void loadPage(stateFilter, "", false)}
        >
          刷新列表
        </button>
      </div>

      <div
        class="adm-upload-strip"
        onDragOver={(e) => e.preventDefault()}
        onDrop={(e) => {
          e.preventDefault();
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
          {uploadQueueMsg || "+ 选择或拖拽文件直传 R2"}
        </button>
        <span class="adm-muted">支持 WebP / PNG / JPEG / GIF / AVIF / SVG 与音频文件，客户端自动计算 SHA-256</span>
      </div>

      <div class="adm-toolbar">
        <div class="adm-row">
          {STATE_OPTIONS.map((opt) => (
            <button
              key={opt.value}
              type="button"
              class={`adm-btn is-sm${stateFilter === opt.value ? " is-primary" : ""}`}
              onClick={() => setStateFilter(opt.value)}
            >
              {opt.label}
            </button>
          ))}
        </div>
        <span class="adm-muted">已显示 {assets.length} 条</span>
      </div>

      {error && <div class="adm-alert is-danger">{error}</div>}

      {assets.length > 0 ? (
        <div class="adm-media-grid">
          {assets.map((asset) => {
            const badge = stateBadge(asset.state);
            const created = asset.createdAt ? timestampDate(asset.createdAt) : null;
            return (
              <article key={asset.id} class="adm-media-card" data-asset-card={asset.id}>
                <div class="adm-media-pick-thumb">
                  <AssetThumb asset={asset} />
                </div>
                <div class="adm-media-pick-meta" style="gap:5px;padding:10px 12px">
                  <div class="adm-row" style="justify-content:space-between">
                    <span class={`adm-pill ${badge.cls}`}>{badge.label}</span>
                    <span>{formatBytes(asset.sizeBytes)}</span>
                  </div>
                  <strong title={asset.filename}>{asset.filename}</strong>
                  <span>{asset.contentType}</span>
                  <span title={asset.sha256Hex} style="font-family:var(--adm-mono)">
                    sha256: {asset.sha256Hex.slice(0, 12)}…
                  </span>
                  <span>{formatLocalTime(created)}</span>
                  <div class="adm-row" style="margin-top:4px">
                    <button
                      type="button"
                      class="adm-btn is-sm is-ghost"
                      onClick={async () => {
                        try {
                          await navigator.clipboard?.writeText(asset.id);
                          pushToast("已复制资产 ID", "info");
                        } catch { /* ignore */ }
                      }}
                    >
                      复制 ID
                    </button>
                    <button
                      type="button"
                      class="adm-btn is-sm is-danger"
                      disabled={busyId === asset.id}
                      onClick={() => void handleDelete(asset)}
                      data-delete-asset={asset.id}
                    >
                      删除
                    </button>
                  </div>
                </div>
              </article>
            );
          })}
        </div>
      ) : (
        <p class="adm-empty">{loading ? "正在加载媒体资产…" : "当前筛选下暂无媒体文件"}</p>
      )}

      {nextToken && (
        <div class="adm-center-row">
          <button
            type="button"
            class="adm-btn"
            disabled={loading}
            onClick={() => void loadPage(stateFilter, nextToken, true)}
          >
            {loading ? "加载中…" : "加载更多媒体"}
          </button>
        </div>
      )}
    </section>
  );
}
