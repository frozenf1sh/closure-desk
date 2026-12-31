/**
 * 后台自动化辅助工具：
 * - 从标题自动生成合法英文 slug（隐藏不必要的唯一键手填负担）；
 * - 从画作原图 URL 自动识别常见插画平台；
 * - 从塞壬唱片网页链接或纯数字输入中提取保留前导零的 CID。
 */

const SLUG_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

export function isValidSlug(value: string): boolean {
  return value.length > 0 && value.length <= 120 && SLUG_RE.test(value);
}

function randomBase36(length = 4): string {
  let out = "";
  while (out.length < length) {
    out += Math.random().toString(36).slice(2);
  }
  return out.slice(0, length);
}

/** 生成不带前缀的「日期-随机短码」文章链接（如 20261127-a7k2）。 */
export function generateDateSlug(now = new Date()): string {
  const datePart = `${now.getFullYear()}${String(now.getMonth() + 1).padStart(2, "0")}${String(now.getDate()).padStart(2, "0")}`;
  return `${datePart}-${randomBase36(4)}`;
}

/** 将标题转为符合后端约束的 slug；若不含拉丁字符，自动回退为带日期的简洁短码。 */
export function slugifyTitle(title: string, fallbackPrefix = "item"): string {
  const ascii = title
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .replace(/-{2,}/g, "-")
    .slice(0, 64)
    .replace(/-+$/, "");

  if (ascii && isValidSlug(ascii)) {
    return ascii;
  }

  const dateSlug = generateDateSlug();
  const safePrefix = fallbackPrefix.toLowerCase().replace(/[^a-z0-9]+/g, "");
  return safePrefix ? `${safePrefix}-${dateSlug}` : dateSlug;
}

/** 根据原图或画师主页链接自动推断来源平台代码。 */
export function detectArtworkPlatform(rawUrl: string): string {
  const trimmed = rawUrl.trim();
  if (!trimmed) return "";
  try {
    const host = new URL(trimmed).hostname.toLowerCase();
    if (host.includes("pixiv.net")) return "pixiv";
    if (host.includes("twitter.com") || host.includes("x.com")) return "twitter";
    if (host.includes("lofter.com")) return "lofter";
    if (host.includes("danbooru.donmai.us")) return "danbooru";
    if (host.includes("hypergryph.com") || host.includes("ak.hypergryph.com")) return "official";
  } catch {
    // 非法 URL 静默忽略
  }
  return "";
}

/** 从纯数字或塞壬唱片官网链接中提取保留前导零的 CID（1..32 位数字）。 */
export function extractSirenCid(input: string): string {
  const trimmed = input.trim();
  if (!trimmed) return "";
  if (/^[0-9]{1,32}$/.test(trimmed)) return trimmed;
  const match = trimmed.match(/(?:music|song|cid)[/=?#:]+([0-9]{1,32})/i);
  if (match) return match[1];
  const tail = trimmed.match(/\/([0-9]{4,32})(?:[/?#]|$)/);
  return tail ? tail[1] : "";
}
