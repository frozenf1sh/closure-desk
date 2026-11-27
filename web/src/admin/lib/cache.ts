/**
 * 管理端内存缓存与跨空间访客缓存定向失效模块：
 * - 管理端只用内存缓存（persistTtlMs = 0），防止未发布草稿与私有元信息落盘到 localStorage；
 * - 写操作成功后直接更新内存状态，并按域定向清理访客端 localStorage 缓存，
 *   避免写后冗余重拉，同时确保作者切回主站立即看到更新。
 */
import { createApiCache } from "../../api/cache.ts";
import { resolveSiteRoot } from "./base.ts";

const PUBLIC_CACHE_VERSION = "v1";

/** 管理端纯内存请求去重与短期缓存实例。 */
export const adminMemoryCache = createApiCache("admin-session");

/** 私有媒体预览地址缓存（有效期内同一资产不重复请求 GetAssetPreview）。 */
const previewUrlMap = new Map<string, { url: string; expiresAtMs: number }>();

/** 草稿渲染预览缓存（按 postId:draftRevision 索引，未改稿不重复调用 PreviewPostDraft）。 */
const draftPreviewMap = new Map<string, { html: string; headings: Array<{ id: string; label: string; level: number }> }>();

export function getCachedAssetPreview(assetId: string): string | null {
  const hit = previewUrlMap.get(assetId);
  if (!hit) return null;
  if (hit.expiresAtMs > 0 && Date.now() >= hit.expiresAtMs - 10_000) {
    previewUrlMap.delete(assetId);
    return null;
  }
  return hit.url;
}

export function setCachedAssetPreview(assetId: string, url: string, expiresAtMs: number): void {
  previewUrlMap.set(assetId, { url, expiresAtMs });
}

export function getCachedDraftPreview(postId: string, revision: string) {
  if (!postId || !revision) return null;
  return draftPreviewMap.get(`${postId}:${revision}`) ?? null;
}

export function setCachedDraftPreview(
  postId: string,
  revision: string,
  value: { html: string; headings: Array<{ id: string; label: string; level: number }> },
): void {
  if (!postId || !revision) return;
  draftPreviewMap.set(`${postId}:${revision}`, value);
  // 控制内存上限，仅保留最近 24 份预览结果。
  if (draftPreviewMap.size > 24) {
    const oldest = draftPreviewMap.keys().next().value;
    if (oldest) draftPreviewMap.delete(oldest);
  }
}

export function clearAdminSessionCaches(): void {
  previewUrlMap.clear();
  draftPreviewMap.clear();
}

export type PublicCacheDomain =
  | "site:profile"
  | "site:desk-note"
  | "site:holidays"
  | "posts:"
  | "portfolio:projects:"
  | "portfolio:timeline"
  | "gallery:artworks"
  | "friends:list"
  | "friends:owner-pass"
  | "music:library"
  | "activity:github";

/**
 * 清理同源访客端 localStorage 中指定业务域的持久化缓存条目。
 * 与 web/src/api/cache.ts 的键前缀 `closure-desk:cache:v1:${siteBase.href}:` 保持严格一致。
 */
export function invalidatePublicCache(
  domains: PublicCacheDomain[],
  storage?: Storage | null,
  siteHref?: string,
): number {
  let store = storage;
  if (store === undefined) {
    try {
      store = globalThis.localStorage ?? null;
    } catch {
      store = null;
    }
  }
  if (!store || !domains.length) return 0;

  const rootHref = siteHref ?? resolveSiteRoot().href;
  const basePrefix = `closure-desk:cache:${PUBLIC_CACHE_VERSION}:${rootHref}:`;
  const toRemove: string[] = [];

  for (let i = 0; i < store.length; i++) {
    const key = store.key(i);
    if (!key || !key.startsWith(basePrefix)) continue;
    const suffix = key.slice(basePrefix.length);
    if (domains.some((d) => suffix === d || suffix.startsWith(d))) {
      toRemove.push(key);
    }
  }
  for (const key of toRemove) {
    try {
      store.removeItem(key);
    } catch {
      /* 忽略存储受限异常 */
    }
  }
  return toRemove.length;
}
