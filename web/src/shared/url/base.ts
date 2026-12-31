/**
 * 站点公共基址与 URL 解析工具（公共站与管理后台共用）。
 * 无论部署在站点根路径还是子目录（或处于深层 SPA 路由），均能确定性解析同源基址。
 */

function readSiteBase(): URL {
  const root = typeof document === "undefined"
    ? "./"
    : document.querySelector('meta[name="site-root"]')?.getAttribute("content") || "./";
  const href = typeof location === "undefined" ? "https://local.invalid/" : location.href;
  return new URL(root, href);
}

/** 公共站当前文档声明的站点公共基址 URL。 */
export const siteBase = readSiteBase();

/** 构造相对于公共站基址的绝对 URL。 */
export function hrefFor(path = ""): string {
  return new URL(path, siteBase).href;
}

/** 构造相对公共站基址可访问的同源媒体或资源 URL。 */
export function resolveAssetUrl(raw: string, base: URL = siteBase): string {
  if (!raw) return "";
  if (/^https?:\/\//i.test(raw)) return raw;
  return new URL(raw.replace(/^\/+/, ""), base).href;
}

/** 解析同源 RPC 基址，兼容站点根路径与任意子路径部署。 */
export function resolveRpcBaseUrl(base: URL = siteBase): string {
  return new URL("rpc", base).href;
}

/** 从管理后台路径反推站点根 URL（始终以 / 结尾），兼容子路径 /blog/admin/...。 */
export function resolveSiteRoot(loc: { origin: string; pathname: string } = globalThis.location): URL {
  const path = loc?.pathname || "/admin/";
  const idx = path.lastIndexOf("/admin");
  const rootPath = idx >= 0 ? path.slice(0, idx + 1) : "/";
  const origin = loc?.origin || "http://127.0.0.1";
  return new URL(rootPath.endsWith("/") ? rootPath : `${rootPath}/`, origin);
}

/** 构造相对于站点根的完整同源 URL（供管理后台使用）。 */
export function resolveSiteUrl(relativePath: string, root: URL = resolveSiteRoot()): string {
  if (!relativePath) return root.href;
  if (/^https?:\/\//i.test(relativePath)) return relativePath;
  return new URL(relativePath.replace(/^\/+/, ""), root).href;
}

/** 解析管理后台自身根路径（始终以 /admin/ 结尾）。 */
export function resolveAdminBasePath(loc: { pathname: string } = globalThis.location): string {
  const path = loc?.pathname || "/admin/";
  const idx = path.lastIndexOf("/admin");
  const prefix = idx >= 0 ? path.slice(0, idx) : "";
  return `${prefix}/admin/`;
}
