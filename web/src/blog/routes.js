export const spaces = [
  { id: "friends", label: "友链", path: "friends/" },
  { id: "desk", label: "书桌", path: "" },
  { id: "articles", label: "文章", path: "articles/" },
  { id: "projects", label: "项目", path: "projects/" },
];

export const postSlug = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

export function routePath({ space, slug }) {
  if (space === "articles" && slug) return `articles/${slug}/`;
  return spaces.find(({ id }) => id === space)?.path ?? "";
}

export function readRoute(pathname, basePath) {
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
