import { readdir, readFile } from "node:fs/promises";
import { basename } from "node:path";
import { fileURLToPath } from "node:url";
import { normalizePath } from "vite";
import { profile } from "../../domains/site/fallback-profile.js";
import { compilePost } from "../../domains/publishing/markdown.js";
import { articleMarkup, pageTitle } from "../../domains/publishing/markup.js";
import { sortPosts } from "../../domains/publishing/posts.ts";
import { readRoute, routePath, spaces } from "../../domains/publishing/routes.ts";
import { escapeHtml } from "../../shared/dom/html.ts";

const postsDirectory = new URL("../../../content/posts/", import.meta.url);
const postsPath = normalizePath(fileURLToPath(postsDirectory));

async function loadPosts() {
  const files = await readdir(postsDirectory, { withFileTypes: true });
  const posts = await Promise.all(files.filter((file) => file.isFile() && file.name.endsWith(".md")).map(async ({ name }) =>
    compilePost(basename(name, ".md"), await readFile(new URL(name, postsDirectory), "utf8"))));
  return sortPosts(posts);
}

function renderPage(template, route, posts) {
  const path = routePath(route);
  const base = path ? "../".repeat(path.split("/").length - 1) : "./";
  const hrefFor = (target) => base + target;
  const post = posts.find(({ slug }) => slug === route.slug);
  const title = pageTitle(route, post, profile);
  const nav = spaces.map(({ id, label, path: p }) =>
    `<a href="${hrefFor(p)}"${id === route.space ? ' aria-current="page"' : ""}>${label}</a>`).join("");
  const list = posts.map((item) => `<li><a href="${hrefFor(routePath({ space: "articles", slug: item.slug }))}">${escapeHtml(item.title)}</a>
    <time datetime="${item.date}">${item.date}</time></li>`).join("");
  const heading = route.space === "desk"
    ? profile.name
    : route.space === "projects"
      ? "项目"
      : route.space === "friends"
        ? "友链"
        : "文章";
  const content = post
    ? articleMarkup(post, "", base)
    : `<div class="static-index"><h1>${heading}</h1><ul>${list}</ul></div>`;
  const description = post?.description ?? profile.about;

  return template
    .replace(/<meta name="site-root" content="[^"]*">/, `<meta name="site-root" content="${base}">`)
    .replace(/(src|href)="\.\/assets\//g, `$1="${base}assets/`)
    .replace(/<title>[^<]*<\/title>/, () => `<title>${escapeHtml(title)}</title>`)
    .replace(/<meta name="description" content="[^"]*">/, () => `<meta name="description" content="${escapeHtml(description)}">`)
    .replace("<body>", '<body class="has-static-page">')
    .replace("<!-- static-page -->", () => `<main class="static-page" id="static-page">
      <div class="static-inner"><nav class="static-nav" aria-label="页面">${nav}</nav>${content}</div>
    </main>`);
}

export function blogPages() {
  return {
    name: "felix-desk-blog",
    enforce: "pre",
    configurePreviewServer({ config, middlewares }) {
      const basePath = config.base.startsWith("/") ? config.base : "/";
      middlewares.use((request, response, next) => {
        if (!request.url || !["GET", "HEAD"].includes(request.method)) return next();
        const url = new URL(request.url, "http://localhost");
        if (url.pathname.endsWith("/")) return next();
        const route = readRoute(url.pathname, basePath);
        if (!route) return next();
        const path = routePath(route);
        if (!path || url.pathname !== basePath + path.slice(0, -1)) return next();
        response.writeHead(308, { Location: basePath + path + url.search });
        response.end();
      });
    },
    transform(source, id) {
      if (!id.startsWith(postsPath) || !id.endsWith(".md")) return;
      const post = compilePost(basename(id, ".md"), source);
      return { code: `export default ${JSON.stringify(post)};`, map: null };
    },
    generateBundle: {
      order: "post",
      async handler(_, bundle) {
        const index = bundle["index.html"];
        if (index?.type !== "asset" || typeof index.source !== "string") {
          this.error("缺少可用的 index.html，无法生成博客页面");
        }
        const template = index.source;
        // 保留未注入静态首屏的原始页面壳，供 Go 后端通过 DESK_SHELL_HTML 动态注入 SSR 首屏与元数据。
        this.emitFile({
          type: "asset",
          fileName: "shell.html",
          source: template,
        });
        const posts = await loadPosts();
        index.source = renderPage(template, { space: "desk" }, posts);

        const pages = [
          { space: "articles" },
          { space: "projects" },
          { space: "friends" },
          ...posts.map(({ slug }) => ({ space: "articles", slug })),
        ];
        for (const route of pages) {
          this.emitFile({
            type: "asset",
            fileName: `${routePath(route)}index.html`,
            source: renderPage(template, route, posts),
          });
        }
      },
    },
  };
}
