/**
 * 公开站点空间与文章路由契约。
 */
import { hrefFor } from "../../shared/url/base.ts";

export type SpaceId = "friends" | "desk" | "articles" | "projects";

export interface SpaceDef {
  id: SpaceId;
  label: string;
  path: string;
}

export interface SiteRoute {
  space: SpaceId;
  slug?: string;
}

export const spaces: readonly SpaceDef[] = [
  { id: "friends", label: "友链", path: "friends/" },
  { id: "desk", label: "书桌", path: "" },
  { id: "articles", label: "文章", path: "articles/" },
  { id: "projects", label: "项目", path: "projects/" },
];

export const postSlug = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

export function routePath({ space, slug }: SiteRoute): string {
  if (space === "articles" && slug) return `articles/${slug}/`;
  return spaces.find(({ id }) => id === space)?.path ?? "";
}

export function postHref(slug: string): string {
  return hrefFor(routePath({ space: "articles", slug }));
}

export function readRoute(pathname: string, basePath: string): SiteRoute | null {
  if (pathname === basePath.slice(0, -1)) return { space: "desk" };
  if (!pathname.startsWith(basePath)) return null;

  const path = pathname.slice(basePath.length).replace(/(^|\/)index\.html$/, "").replace(/\/$/, "");
  const matched = spaces.find((item) => item.path.replace(/\/$/, "") === path);
  if (matched) return { space: matched.id };

  const [section, slug, extra] = path.split("/");
  if (section === "articles" && postSlug.test(slug ?? "") && extra === undefined) {
    return { space: "articles", slug };
  }
  return null;
}
