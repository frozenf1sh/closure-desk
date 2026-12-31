/**
 * 私有媒体预览地址解析与会话级缓存：
 * - 同会话内每个 assetId 仅请求一次 MediaAdminService.GetAssetPreview；
 * - 并发渲染多张相同图片时通过 adminMemoryCache 合并为单次在途请求。
 */
import { timestampDate } from "@bufbuild/protobuf/wkt";
import { resolveSiteUrl } from "../../../shared/url/base.ts";
import { adminMemoryCache, getCachedAssetPreview, setCachedAssetPreview } from "./cache.ts";
import { mediaAdminClient } from "./rpc.ts";

export async function resolveAdminAssetPreview(assetId: string, signal?: AbortSignal): Promise<string> {
  if (!assetId) return "";
  const hit = getCachedAssetPreview(assetId);
  if (hit) return hit;

  return adminMemoryCache.getOrFetch(
    `media:preview:${assetId}`,
    async (reqSignal) => {
      const res = await mediaAdminClient.getAssetPreview({ id: assetId }, { signal: reqSignal });
      const url = resolveSiteUrl(res.url);
      const expiresAtMs = res.expiresAt ? timestampDate(res.expiresAt).getTime() : Date.now() + 30 * 60_000;
      setCachedAssetPreview(assetId, url, expiresAtMs);
      return url;
    },
    { memoryTtlMs: 30 * 60_000, persistTtlMs: 0, signal },
  );
}
