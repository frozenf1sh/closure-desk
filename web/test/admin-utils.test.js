import assert from "node:assert/strict";
import test from "node:test";
import { diffFieldMask, normalizeMaskPaths } from "../src/admin/shared/lib/field-mask.ts";
import { invalidatePublicCache } from "../src/admin/shared/lib/cache.ts";
import { composePostSource, parsePostSource } from "../src/admin/shared/lib/frontmatter.ts";
import {
  clearDraftBackup,
  hasMeaningfulBackup,
  readDraftBackup,
  writeDraftBackup,
} from "../src/admin/shared/lib/draft-backup.ts";
import {
  detectArtworkPlatform,
  extractSirenCid,
  generateDateSlug,
  isValidSlug,
  slugifyTitle,
} from "../src/admin/shared/lib/slug.ts";
import { createEditorialStore } from "../src/admin/shared/stores/editorial-store-core.ts";

test("diffFieldMask 生成去重且无父子重叠的 snake_case 字段掩码", () => {
  const initial = {
    siteName: "旧站点",
    displayName: "站主",
    socialLinks: [{ label: "GitHub" }],
    details: { artistName: "A", focalX: 50, focalY: 25, characters: ["阿米娅"] },
  };
  const current = {
    siteName: "新站点",
    displayName: "站主",
    socialLinks: [{ label: "GitHub 2" }],
    details: { artistName: "A", focalX: 60, focalY: 25, characters: ["阿米娅", "特蕾西娅"] },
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

test("generateDateSlug、slugifyTitle、detectArtworkPlatform 与 extractSirenCid 自动化解析辅助", () => {
  const dateSlug = generateDateSlug(new Date(2026, 10, 27));
  assert.equal(isValidSlug(dateSlug), true);
  assert.match(dateSlug, /^20261127-[a-z0-9]{4}$/);

  assert.equal(slugifyTitle("Closure Desk Studio 2026"), "closure-desk-studio-2026");
  const cjkSlug = slugifyTitle("把博客做成一个书桌", "prj");
  assert.equal(isValidSlug(cjkSlug), true);
  assert.match(cjkSlug, /^prj-\d{8}-[a-z0-9]{4}$/);

  assert.equal(detectArtworkPlatform("https://www.pixiv.net/artworks/12345"), "pixiv");
  assert.equal(detectArtworkPlatform("https://x.com/artist/status/1"), "twitter");
  assert.equal(detectArtworkPlatform("https://foo.lofter.com/post/1"), "lofter");

  assert.equal(extractSirenCid("048738"), "048738");
  assert.equal(extractSirenCid("https://monster-siren.hypergryph.com/music/048738"), "048738");
  assert.equal(extractSirenCid("invalid-text"), "");
});

test("parsePostSource 与 composePostSource 结构化 Frontmatter 双向无损同步", () => {
  const raw = `---\ntitle: "把博客做成一个桌面"\ndate: 2026-04-20\ndescription: "清透书桌记录"\ntags:\n  - 设计\n  - "前端"\ncustom_note: keep-me\n---\n\n## 正文\n\n你好世界。`;
  const parsed = parsePostSource(raw);
  assert.equal(parsed.hasFrontmatter, true);
  assert.equal(parsed.meta.title, "把博客做成一个桌面");
  assert.equal(parsed.meta.date, "2026-04-20");
  assert.equal(parsed.meta.description, "清透书桌记录");
  assert.deepEqual(parsed.meta.tags, ["设计", "前端"]);
  assert.deepEqual(parsed.extraLines, ["custom_note: keep-me"]);
  assert.equal(parsed.body, "## 正文\n\n你好世界。");

  const rebuilt = composePostSource(
    { ...parsed.meta, title: "新标题", tags: ["设计", "Go"] },
    parsed.body,
    parsed.extraLines,
  );
  const reparsed = parsePostSource(rebuilt);
  assert.equal(reparsed.meta.title, "新标题");
  assert.deepEqual(reparsed.meta.tags, ["设计", "Go"]);
  assert.deepEqual(reparsed.extraLines, ["custom_note: keep-me"]);
  assert.equal(reparsed.body, "## 正文\n\n你好世界。");
});

test("draft-backup 本地防丢暂存读写、差异判断与清理", () => {
  const data = new Map();
  const mockStorage = {
    get length() { return data.size; },
    key: (i) => [...data.keys()][i] ?? null,
    getItem: (k) => data.get(k) ?? null,
    setItem: (k, v) => data.set(k, v),
    removeItem: (k) => data.delete(k),
    clear: () => data.clear(),
  };

  assert.equal(readDraftBackup("post-1", mockStorage), null);
  writeDraftBackup(
    "post-1",
    {
      sourceMarkdown: "# 本地新草稿",
      attachments: [{ path: "a.png", assetId: "asset-1" }],
      baseDraftRevision: "rev-1",
      savedAt: 1732710000000,
    },
    mockStorage,
  );
  const loaded = readDraftBackup("post-1", mockStorage);
  assert.equal(loaded?.sourceMarkdown, "# 本地新草稿");
  assert.equal(
    hasMeaningfulBackup(loaded, "# 本地新草稿", [{ path: "a.png", assetId: "asset-1" }]),
    false,
  );
  assert.equal(
    hasMeaningfulBackup(loaded, "# 服务端旧稿", [{ path: "a.png", assetId: "asset-1" }]),
    true,
  );
  clearDraftBackup("post-1", mockStorage);
  assert.equal(readDraftBackup("post-1", mockStorage), null);
});

test("createEditorialStore 在并发 force 刷新时不丢失新请求且丢弃过期响应", async () => {
  const resolvers = [];
  let calls = 0;
  const store = createEditorialStore((token) => {
    calls += 1;
    const seq = calls;
    return new Promise((resolve) => {
      resolvers.push({ seq, token, resolve });
    });
  });

  const p1 = store.load();
  const p2 = store.load({ force: true });
  assert.equal(calls, 2);

  // 后发起的 force 请求先返回，先发起的旧请求后返回也不得覆盖新数据
  resolvers[1].resolve({ posts: [{ id: "fresh" }], nextPageToken: "tok-2" });
  await p2;
  assert.deepEqual(store.getState().items.map((x) => x.id), ["fresh"]);

  resolvers[0].resolve({ posts: [{ id: "stale" }], nextPageToken: "tok-old" });
  await p1;
  assert.deepEqual(store.getState().items.map((x) => x.id), ["fresh"]);
  assert.equal(store.getState().nextPageToken, "tok-2");
});
