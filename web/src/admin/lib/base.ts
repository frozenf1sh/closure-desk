/**
 * 管理后台站点基址与公共格式化辅助模块。
 * 无论当前处于 /admin/ 还是 /admin/posts/<id>（亦或子路径 /blog/admin/...），
 * 均能确定性反推出站点根地址，避免相对路径在深层路由下错位。
 */

/** 解析站点根 URL（始终以 / 结尾），兼容根路径与任意子路径部署。 */
export function resolveSiteRoot(loc: { origin: string; pathname: string } = globalThis.location): URL {
  const path = loc?.pathname || "/admin/";
  const idx = path.lastIndexOf("/admin");
  const rootPath = idx >= 0 ? path.slice(0, idx + 1) : "/";
  const origin = loc?.origin || "http://127.0.0.1";
  return new URL(rootPath.endsWith("/") ? rootPath : `${rootPath}/`, origin);
}

/** 构造相对于站点根的完整同源 URL。 */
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

/** 格式化字节数为人类可读文本。 */
export function formatBytes(bytes: bigint | number | undefined): string {
  const n = typeof bytes === "bigint" ? Number(bytes) : Number(bytes ?? 0);
  if (!Number.isFinite(n) || n <= 0) return "0 B";
  const units = ["B", "KB", "MB", "GB"];
  let idx = 0;
  let val = n;
  while (val >= 1024 && idx < units.length - 1) {
    val /= 1024;
    idx += 1;
  }
  return `${val >= 10 || idx === 0 ? val.toFixed(0) : val.toFixed(1)} ${units[idx]}`;
}

/** 将 Date 或时间戳格式化为本地易读时间串。 */
export function formatLocalTime(date: Date | null | undefined): string {
  if (!date || Number.isNaN(date.getTime())) return "—";
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, "0");
  const d = String(date.getDate()).padStart(2, "0");
  const hh = String(date.getHours()).padStart(2, "0");
  const mm = String(date.getMinutes()).padStart(2, "0");
  return `${y}-${m}-${d} ${hh}:${mm}`;
}
