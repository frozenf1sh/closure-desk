/**
 * 访客端持久化缓存键契约（公共读客户端与管理后台定向缓存失效的唯一真相来源）。
 */

export const PUBLIC_CACHE_VERSION = "v1";

/** 构造指定命名空间的浏览器持久化缓存前缀。 */
export function buildCachePrefix(namespace: string): string {
  return `closure-desk:cache:${PUBLIC_CACHE_VERSION}:${namespace}:`;
}

export type PublicCacheDomain =
  | "site:profile"
  | "site:desk-note"
  | "posts:"
  | "portfolio:projects:"
  | "portfolio:timeline"
  | "gallery:artworks"
  | "friends:list"
  | "friends:owner-pass"
  | "music:library"
  | "activity:github";
