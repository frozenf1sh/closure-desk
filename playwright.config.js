import { defineConfig } from "@playwright/test";

export default defineConfig({
  testDir: "./e2e",
  testMatch: "**/*.pw.js",
  timeout: 20000,
  use: {
    baseURL: "http://127.0.0.1:4402",
    viewport: { width: 1440, height: 900 },
  },
  webServer: {
    command: "pnpm preview --host 127.0.0.1",
    url: "http://127.0.0.1:4402",
    reuseExistingServer: !process.env.CI,
  },
});
