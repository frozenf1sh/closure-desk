import { routePath } from "./routes.js";

/** 读取页面壳或文档声明的站点公共基址，兼容根路径和子目录部署。 */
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
