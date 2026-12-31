/**
 * Connect-Web 通用传输辅助（公共站与管理后台共用）：
 * - 统一取消错误识别；
 * - 统一基于服务端不透明游标 token 的分页拼接。
 */
import { Code, ConnectError } from "@connectrpc/connect";

/** 判断错误是否源于路由切换、组件卸载或筛选变更主动触发的请求取消。 */
export function isAbortError(err: unknown): boolean {
  if (!err) return false;
  if (err instanceof DOMException && err.name === "AbortError") return true;
  if (err instanceof ConnectError && err.code === Code.Canceled) return true;
  return typeof err === "object" && "name" in err && (err as { name?: string }).name === "AbortError";
}

export interface CollectPagesOptions<T> {
  maxPages?: number;
  initialItems?: T[];
  initialToken?: string;
}

/** 按服务端不透明游标 token 持续翻页，直到取完整份结果或请求被取消。 */
export async function collectPages<T>(
  loadPage: (pageToken: string) => Promise<{ items: T[]; nextPageToken: string }>,
  { maxPages = 50, initialItems = [], initialToken = "" }: CollectPagesOptions<T> = {},
): Promise<T[]> {
  const result: T[] = [...initialItems];
  let token = initialToken;
  for (let i = 0; i < maxPages; i++) {
    const page = await loadPage(token);
    result.push(...page.items);
    if (!page.nextPageToken) break;
    token = page.nextPageToken;
  }
  return result;
}
