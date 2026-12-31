/**
 * Cloudflare R2 / S3Mock 三步预签名直传模块：
 * 1. 浏览器端预处理图片，再通过 WebCrypto 计算最终上传文件的 SHA-256；
 * 2. 调用 MediaAdminService.BeginUpload 登记上传意图并获取暂存 PUT 目标与受控请求头；
 * 3. 通过 XHR 直传对象存储（支持进度与取消），再调用 CompleteUpload 触发服务端内容校验与转存。
 */
import { AssetState, type Asset } from "../../../gen/closuredesk/media/v1/admin_pb.ts";
import { prepareImageUpload } from "./image-upload.ts";
import { makeMutation, mediaAdminClient } from "./rpc.ts";

export interface UploadProgress {
  stage: "optimizing" | "hashing" | "preparing" | "uploading" | "verifying";
  percent: number;
}

/** 计算文件完整字节的 SHA-256 十六进制摘要。 */
export async function computeSha256Hex(file: Blob): Promise<string> {
  const buf = await file.arrayBuffer();
  const digest = await crypto.subtle.digest("SHA-256", buf);
  const bytes = new Uint8Array(digest);
  let hex = "";
  for (let i = 0; i < bytes.length; i++) {
    hex += bytes[i].toString(16).padStart(2, "0");
  }
  return hex;
}

/** 使用 XHR 向预签名 URL 执行二进制 PUT，并严格透传后端签名的 headers。 */
function putPresigned(
  url: string,
  headers: Record<string, string>,
  file: Blob,
  onPercent: (pct: number) => void,
  signal?: AbortSignal,
): Promise<void> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open("PUT", url, true);

    for (const [k, v] of Object.entries(headers)) {
      xhr.setRequestHeader(k, v);
    }

    xhr.upload.onprogress = (ev) => {
      if (ev.lengthComputable && ev.total > 0) {
        onPercent(Math.min(100, Math.round((ev.loaded / ev.total) * 100)));
      }
    };

    const onAbort = () => {
      xhr.abort();
      reject(new DOMException("上传已取消", "AbortError"));
    };
    if (signal) {
      if (signal.aborted) {
        onAbort();
        return;
      }
      signal.addEventListener("abort", onAbort, { once: true });
    }

    const cleanup = () => signal?.removeEventListener("abort", onAbort);

    xhr.onload = () => {
      cleanup();
      if (xhr.status >= 200 && xhr.status < 300) {
        onPercent(100);
        resolve();
      } else {
        reject(new Error(`对象存储上传失败（HTTP ${xhr.status}）`));
      }
    };
    xhr.onerror = () => {
      cleanup();
      reject(new Error("对象存储直传网络异常，请检查存储桶 CORS 或网络连接"));
    };
    xhr.send(file);
  });
}

/** 推断文件 MIME 类型（优先使用浏览器识别值，缺失时按扩展名兜底）。 */
export function inferContentType(file: File): string {
  if (file.type) return file.type;
  const lower = file.name.toLowerCase();
  if (lower.endsWith(".webp")) return "image/webp";
  if (lower.endsWith(".png")) return "image/png";
  if (lower.endsWith(".jpg") || lower.endsWith(".jpeg")) return "image/jpeg";
  if (lower.endsWith(".gif")) return "image/gif";
  if (lower.endsWith(".avif")) return "image/avif";
  if (lower.endsWith(".svg")) return "image/svg+xml";
  if (lower.endsWith(".mp3")) return "audio/mpeg";
  if (lower.endsWith(".ogg")) return "audio/ogg";
  if (lower.endsWith(".flac")) return "audio/flac";
  if (lower.endsWith(".wav")) return "audio/wav";
  if (lower.endsWith(".m4a")) return "audio/mp4";
  return "application/octet-stream";
}

/** 执行完整三步上传流程，返回服务端校验就绪后的最终 Asset。 */
export async function uploadMediaAsset(
  file: File,
  options: {
    onProgress?: (progress: UploadProgress) => void;
    signal?: AbortSignal;
  } = {},
): Promise<Asset> {
  const { onProgress, signal } = options;
  const contentType = inferContentType(file);
  let uploadFile = file;
  if (contentType.startsWith("image/")) {
    onProgress?.({ stage: "optimizing", percent: 0 });
    uploadFile = await prepareImageUpload(file, contentType, signal);
  }
  signal?.throwIfAborted();
  onProgress?.({ stage: "hashing", percent: 0 });
  const sha256Hex = await computeSha256Hex(uploadFile);
  if (signal?.aborted) throw new DOMException("上传已取消", "AbortError");

  onProgress?.({ stage: "preparing", percent: 5 });
  const beginRes = await mediaAdminClient.beginUpload(
    {
      mutation: makeMutation(),
      filename: uploadFile.name,
      contentType: uploadFile.type || contentType,
      sizeBytes: BigInt(uploadFile.size),
      sha256Hex,
    },
    { signal },
  );

  const pendingAsset = beginRes.asset;
  const target = beginRes.target;
  if (!pendingAsset?.id || !target?.url) {
    throw new Error("后端未返回有效的上传目标");
  }

  onProgress?.({ stage: "uploading", percent: 10 });
  await putPresigned(
    target.url,
    target.headers ?? {},
    uploadFile,
    (pct) => onProgress?.({ stage: "uploading", percent: Math.max(10, Math.min(92, 10 + Math.round(pct * 0.82))) }),
    signal,
  );

  onProgress?.({ stage: "verifying", percent: 95 });
  const doneRes = await mediaAdminClient.completeUpload(
    {
      mutation: makeMutation(pendingAsset.etag),
      assetId: pendingAsset.id,
    },
    { signal },
  );

  const finalAsset = doneRes.asset;
  if (!finalAsset) {
    throw new Error("后端未返回上传完成结果");
  }
  if (finalAsset.state !== AssetState.READY) {
    throw new Error("文件未通过服务端内容安全校验（格式、魔数或哈希不匹配）");
  }
  onProgress?.({ stage: "verifying", percent: 100 });
  return finalAsset;
}
