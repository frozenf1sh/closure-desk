import { fileURLToPath } from "node:url";
import { defineConfig } from "vite";
import { blogPages } from "./src/blog/vite-blog.js";

const devProxy = {
  "/music-api": { target: "https://monster-siren.hypergryph.com", changeOrigin: true, rewrite: (path) => path.replace(/^\/music-api/, "/api") },
  "/music-media": {
    target: "https://web.hycdn.cn",
    changeOrigin: true,
    rewrite: (path) => path.replace(/^\/music-media/, ""),
    configure: (proxy) => proxy.on("proxyReq", (request) => {
      request.removeHeader("referer");
      request.removeHeader("origin");
    }),
  },
};

export default defineConfig({
  base: "./",
  plugins: [blogPages()],
  server: {
    fs: { allow: [fileURLToPath(new URL(".", import.meta.url))] },
    host: "127.0.0.1",
    port: 4401,
    proxy: devProxy,
  },
  preview: { port: 4402, strictPort: true, proxy: devProxy },
});
