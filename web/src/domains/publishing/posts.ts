/**
 * 文章排序与关键词过滤纯函数。
 */

export function sortPosts<T extends { date: string; slug: string }>(posts: T[]): T[] {
  return posts.sort((a, b) => b.date.localeCompare(a.date) || a.slug.localeCompare(b.slug));
}

export function searchPosts<T extends { slug: string; title: string; description: string; tags: string[] }>(
  posts: T[],
  query: string,
): T[] {
  const terms = query.trim().toLocaleLowerCase().split(/\s+/).filter(Boolean);
  return posts.filter(({ slug, title, description, tags }) => {
    const text = [slug, title, description, ...tags].join(" ").toLocaleLowerCase();
    return terms.every((term) => text.includes(term));
  });
}
