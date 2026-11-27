// @ts-check
/**
 * 按发布日期倒序排列文章，同日文章按 slug 保持稳定顺序。
 * @template {Pick<import("./types.js").Post, "date" | "slug">} T
 * @param {T[]} posts 需要排序的文章数组。
 * @returns {T[]} 排序后的原数组。
 */
export function sortPosts(posts) {
  return posts.sort((a, b) => b.date.localeCompare(a.date) || a.slug.localeCompare(b.slug));
}

/**
 * 按关键词查找文章；多个词需要全部匹配。
 * @template {Pick<import("./types.js").Post, "slug" | "title" | "description" | "tags">} T
 * @param {T[]} posts 待搜索的文章。
 * @param {string} query 以空格分隔的关键词。
 * @returns {T[]} 匹配的文章。
 */
export function searchPosts(posts, query) {
  const terms = query.trim().toLocaleLowerCase().split(/\s+/).filter(Boolean);
  return posts.filter(({ slug, title, description, tags }) => {
    const text = [slug, title, description, ...tags].join(" ").toLocaleLowerCase();
    return terms.every((term) => text.includes(term));
  });
}
