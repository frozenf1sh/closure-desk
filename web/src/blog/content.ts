import { sortPosts } from "./posts.js";
import { routePath } from "./routes.js";
import type { Post } from "./types.ts";

const modules = import.meta.glob<Post>("../../content/posts/*.md", { eager: true, import: "default" });
export const posts: Post[] = sortPosts(Object.values(modules));

function readSiteBase(): URL {
  const root = typeof document === "undefined"
    ? "./"
    : document.querySelector('meta[name="site-root"]')?.getAttribute("content") || "./";
  const href = typeof location === "undefined" ? "https://local.invalid/" : location.href;
  return new URL(root, href);
}

export const siteBase = readSiteBase();
export const hrefFor = (path = "") => new URL(path, siteBase).href;
export const postHref = (slug: string) => hrefFor(routePath({ space: "articles", slug }));
