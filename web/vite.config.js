import { fileURLToPath } from "node:url";
import { defineConfig } from "vite";
import { blogPages } from "./src/blog/vite-blog.js";

const backendTarget = process.env.DESK_API_TARGET || "http://127.0.0.1:8081";

const devProxy = {
  "/rpc": { target: backendTarget, changeOrigin: false },
  "/media": { target: backendTarget, changeOrigin: false },
  "/post-assets": { target: backendTarget, changeOrigin: false },
  "/auth": { target: backendTarget, changeOrigin: false },
  "/rss.xml": { target: backendTarget, changeOrigin: false },
  "/interests.json": { target: backendTarget, changeOrigin: false },
};

export default defineConfig(({ command }) => ({
  // 开发模式使用根路径 `/`：避免在 `/articles/...` 或 `/projects/` 直接刷新时，
  // `<meta name="site-root" content="./">` 把站点根与 `/rpc` 代理错解析到子目录。
  // 生产构建沿用相对基准 `./`，由 `blogPages()` 与 Go SSR 页面壳按路径深度改写。
  base: command === "serve" ? "/" : "./",
  plugins: [blogPages()],
  server: {
    fs: { allow: [fileURLToPath(new URL(".", import.meta.url))] },
    host: "127.0.0.1",
    port: 4401,
    proxy: devProxy,
  },
  preview: { port: 4402, strictPort: true, proxy: devProxy },
}));
