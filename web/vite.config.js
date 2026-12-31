import { fileURLToPath } from "node:url";
import { resolve } from "node:path";
import { defineConfig } from "vite";
import { blogPages } from "./src/site/app/vite-blog.js";

const rootDir = fileURLToPath(new URL(".", import.meta.url));
const backendTarget = process.env.DESK_API_TARGET || "http://127.0.0.1:8081";

const devProxy = {
  "/rpc": { target: backendTarget, changeOrigin: false },
  "/media": { target: backendTarget, changeOrigin: false },
  "/post-assets": { target: backendTarget, changeOrigin: false },
  "/auth": { target: backendTarget, changeOrigin: false },
  "/rss.xml": { target: backendTarget, changeOrigin: false },
  "/interests.json": { target: backendTarget, changeOrigin: false },
};

/**
 * 管理后台（/admin/）独立 SPA 插件：
 * - 开发与预览服务器自动将 /admin 重定向到 /admin/，并将深层子路由回退到 /admin/index.html；
 * - 生产构建将 dist/admin/index.html 中的 ../assets/ 改写为根绝对路径 /assets/，
 *   避免 /admin/posts/:id 等多级路由在直接刷新时把静态资源错解析到 /admin/assets/。
 */
function adminSpaPlugin() {
  const attachMiddleware = (middlewares) => {
    middlewares.use((req, res, next) => {
      if (!req.url || !["GET", "HEAD"].includes(req.method || "")) return next();
      const url = new URL(req.url, "http://localhost");
      if (url.pathname === "/admin") {
        res.writeHead(308, { Location: `/admin/${url.search}` });
        res.end();
        return;
      }
      if (url.pathname.startsWith("/admin/") && !/\.[a-z0-9]+$/i.test(url.pathname)) {
        req.url = `/admin/index.html${url.search}`;
      }
      next();
    });
  };

  return {
    name: "closure-desk-admin-spa",
    configureServer({ middlewares }) {
      attachMiddleware(middlewares);
    },
    configurePreviewServer({ middlewares }) {
      attachMiddleware(middlewares);
    },
    generateBundle: {
      order: "post",
      handler(_, bundle) {
        const adminHtml = bundle["admin/index.html"];
        if (adminHtml?.type === "asset" && typeof adminHtml.source === "string") {
          adminHtml.source = adminHtml.source.replace(/(src|href)="\.\.\/assets\//g, '$1="/assets/');
        }
      },
    },
  };
}

export default defineConfig(({ command }) => ({
  // 开发模式使用根路径 `/`：避免在 `/articles/...`、`/projects/` 或 `/admin/...` 直接刷新时，
  // 相对路径把站点根与 `/rpc` 代理错解析到子目录。
  // 生产构建沿用相对基准 `./`，由 `blogPages()`、Go SSR 页面壳与 `adminSpaPlugin()` 分别处理。
  base: command === "serve" ? "/" : "./",
  plugins: [blogPages(), adminSpaPlugin()],
  build: {
    rollupOptions: {
      input: {
        main: resolve(rootDir, "index.html"),
        admin: resolve(rootDir, "admin/index.html"),
      },
    },
  },
  server: {
    fs: { allow: [rootDir] },
    host: "127.0.0.1",
    port: 4401,
    proxy: devProxy,
  },
  preview: { port: 4402, strictPort: true, proxy: devProxy },
}));
