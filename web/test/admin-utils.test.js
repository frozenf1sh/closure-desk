import assert from "node:assert/strict";
import test from "node:test";
import { diffFieldMask, normalizeMaskPaths } from "../src/admin/lib/field-mask.ts";
import { invalidatePublicCache } from "../src/admin/lib/cache.ts";

test("diffFieldMask 生成去重且无父子重叠的 snake_case 字段掩码", () => {
  const initial = {
    siteName: "旧站点",
    displayName: "站主",
    socialLinks: [{ key: "github", label: "GitHub" }],
    details: { name: "A", focalX: 50, focalY: 25, characters: ["阿米娅"] },
  };
  const current = {
    siteName: "新站点",
    displayName: "站主",
    socialLinks: [{ key: "github", label: "GitHub 2" }],
    details: { name: "A", focalX: 60, focalY: 25, characters: ["阿米娅", "特蕾西娅"] },
  };
  const mask = diffFieldMask(initial, current, ["social_links", "details.characters"]);
  assert.deepEqual(mask, ["details.characters", "details.focal_x", "site_name", "social_links"]);
  assert.deepEqual(diffFieldMask(initial, initial), []);
});

test("normalizeMaskPaths 消除重复与被父路径覆盖的子路径", () => {
  assert.deepEqual(
    normalizeMaskPaths(["details.name", "details", "site_name", "site_name", "details.focal_x"]),
    ["details", "site_name"],
  );
});

test("invalidatePublicCache 仅清理指定域的同源访客 localStorage 缓存", () => {
  const data = new Map([
    ["closure-desk:cache:v1:http://127.0.0.1:4401/:posts:tags", "{}"],
    ["closure-desk:cache:v1:http://127.0.0.1:4401/:posts:detail:a", "{}"],
    ["closure-desk:cache:v1:http://127.0.0.1:4401/:site:profile", "{}"],
    ["closure-desk:cache:v1:http://127.0.0.1:4401/:gallery:artworks", "{}"],
    ["unrelated-key", "keep"],
  ]);
  const mockStorage = {
    get length() { return data.size; },
    key: (i) => [...data.keys()][i] ?? null,
    getItem: (k) => data.get(k) ?? null,
    setItem: (k, v) => data.set(k, v),
    removeItem: (k) => data.delete(k),
    clear: () => data.clear(),
  };

  const removed = invalidatePublicCache(["posts:", "site:profile"], mockStorage, "http://127.0.0.1:4401/");
  assert.equal(removed, 3);
  assert.equal(data.has("closure-desk:cache:v1:http://127.0.0.1:4401/:gallery:artworks"), true);
  assert.equal(data.has("unrelated-key"), true);
});
