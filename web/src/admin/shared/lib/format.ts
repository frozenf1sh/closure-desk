/**
 * 管理后台公共数值与时间格式化工具。
 */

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
