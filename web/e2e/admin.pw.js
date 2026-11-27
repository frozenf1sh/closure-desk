import { expect, test } from "@playwright/test";

const TINY_PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+X2m8AAAAASUVORK5CYII=",
  "base64",
);

/** 安装覆盖全部 7 组管理端 RPC、认证与预签名直传的 Playwright 测试桩，并记录调用次数以断言防重复请求。 */
async function installAdminMock(page) {
  const calls = [];
  let authed = false;
  const csrfToken = "csrf-test-token-123";

  let deskNote = {
    label: "NOW // 近况",
    items: ["正在开发管理后台"],
    footer: "RHODES // DESK",
    displayDate: "2026-11-27",
  };
  let deskNoteVer = 1;

  const posts = [
    {
      id: "post-1",
      slug: "blog-as-desktop",
      title: "把博客做成一个桌面",
      etag: "1",
      liveRevision: "rev-1",
      draftRevision: "rev-1",
      updatedAt: "2026-11-27T08:00:00Z",
      sourceMarkdown: "---\ntitle: 把博客做成一个桌面\ndate: 2026-04-20\ndescription: 摘要\ntags:\n  - 设计\n---\n\n## 正文\n\n你好世界。",
      attachments: [],
    },
  ];

  const artworks = [
    {
      id: "art-1",
      etag: "1",
      details: {
        title: "星海苍焰 · 阿米娅",
        artistName: "测试画师",
        artistUrl: "https://www.pixiv.net/users/1",
        sourcePlatform: "pixiv",
        sourceUrl: "https://www.pixiv.net/artworks/1",
        characters: ["阿米娅"],
        tone: "amiya",
        focalX: 50,
        focalY: 25,
        sortOrder: 0,
      },
      image: { id: "asset-in-use", url: "/media/asset-in-use", contentType: "image/png" },
    },
  ];

  const assets = [
    {
      id: "asset-in-use",
      filename: "amiya.png",
      contentType: "image/png",
      sizeBytes: "68",
      sha256Hex: "a".repeat(64),
      state: "ASSET_STATE_READY",
      etag: "1",
      createdAt: "2026-11-27T08:00:00Z",
    },
  ];

  await page.route("**/media/**", (route) => route.fulfill({ status: 200, contentType: "image/png", body: TINY_PNG }));
  await page.route("**/auth/media/**", (route) => route.fulfill({ status: 200, contentType: "image/png", body: TINY_PNG }));
  await page.route("**/presigned-upload/**", (route) => {
    calls.push({ kind: "presigned-put", headers: route.request().headers() });
    return route.fulfill({ status: 200, body: "" });
  });

  await page.route("**/auth/session", (route) => {
    calls.push({ kind: "auth", path: "/auth/session" });
    if (!authed) {
      return route.fulfill({
        status: 401,
        headers: { "Cache-Control": "no-store", "X-Desk-Auth-Mode": "dev" },
        body: "需要管理员会话",
      });
    }
    return route.fulfill({
      status: 200,
      contentType: "application/json",
      headers: { "Cache-Control": "no-store", "X-Desk-Auth-Mode": "dev" },
      body: JSON.stringify({ displayName: "本地站主", csrfToken, authMode: "dev" }),
    });
  });

  await page.route("**/auth/dev-login", (route) => {
    calls.push({ kind: "auth", path: "/auth/dev-login" });
    authed = true;
    return route.fulfill({
      status: 200,
      contentType: "application/json",
      headers: { "Cache-Control": "no-store", "X-Desk-Auth-Mode": "dev" },
      body: JSON.stringify({ displayName: "本地站主", csrfToken, authMode: "dev" }),
    });
  });

  await page.route("**/auth/logout", (route) => {
    calls.push({ kind: "auth", path: "/auth/logout", csrf: route.request().headers()["x-csrf-token"] });
    authed = false;
    return route.fulfill({ status: 204 });
  });

  await page.route("**/rpc/**", async (route) => {
    const req = route.request();
    const url = new URL(req.url());
    const idx = url.pathname.indexOf("/rpc/");
    const procedure = idx >= 0 ? url.pathname.slice(idx + 5) : url.pathname;
    let payload = {};
    try {
      payload = req.postDataJSON() ?? {};
    } catch { /* ignore */ }
    const csrf = req.headers()["x-csrf-token"] || "";
    calls.push({ kind: "rpc", procedure, payload, csrf });

    const ok = (body) => route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(body) });
    const fail = (status, code, message) => route.fulfill({
      status,
      contentType: "application/json",
      body: JSON.stringify({ code, message }),
    });

    if (!authed && procedure.includes("AdminService")) {
      return fail(401, "unauthenticated", "需要管理员会话");
    }

    switch (procedure) {
      case "closuredesk.publishing.v1.EditorialAdminService/ListEditorialPosts":
        return ok({
          posts: posts.map((p) => ({
            id: p.id,
            draftLink: { slug: p.slug, title: p.title },
            etag: p.etag,
            liveRevision: p.liveRevision,
            draftRevision: p.draftRevision,
            updatedAt: p.updatedAt,
          })),
          nextPageToken: "",
        });
      case "closuredesk.publishing.v1.EditorialAdminService/CreatePost": {
        const created = {
          id: `post-${posts.length + 1}`,
          slug: payload.slug,
          title: payload.slug,
          etag: "1",
          liveRevision: "",
          draftRevision: "rev-new-1",
          updatedAt: "2026-11-27T09:00:00Z",
          sourceMarkdown: payload.draft?.sourceMarkdown ?? "",
          attachments: payload.draft?.attachments ?? [],
        };
        posts.unshift(created);
        return ok({
          post: {
            summary: {
              id: created.id,
              draftLink: { slug: created.slug, title: created.title },
              etag: created.etag,
              liveRevision: created.liveRevision,
              draftRevision: created.draftRevision,
              updatedAt: created.updatedAt,
            },
            draft: { sourceMarkdown: created.sourceMarkdown, attachments: created.attachments },
          },
        });
      }
      case "closuredesk.publishing.v1.EditorialAdminService/GetEditorialPost": {
        const p = posts.find((x) => x.id === payload.id);
        if (!p) return fail(404, "not_found", "文章不存在");
        return ok({
          post: {
            summary: {
              id: p.id,
              draftLink: { slug: p.slug, title: p.title },
              etag: p.etag,
              liveRevision: p.liveRevision,
              draftRevision: p.draftRevision,
              updatedAt: p.updatedAt,
            },
            draft: { sourceMarkdown: p.sourceMarkdown, attachments: p.attachments },
          },
        });
      }
      case "closuredesk.publishing.v1.EditorialAdminService/UpdatePostDraft": {
        const p = posts.find((x) => x.id === payload.id);
        if (!p) return fail(404, "not_found", "文章不存在");
        p.etag = String(Number(p.etag) + 1);
        p.draftRevision = `rev-${p.etag}`;
        p.sourceMarkdown = payload.draft?.sourceMarkdown ?? p.sourceMarkdown;
        p.attachments = payload.draft?.attachments ?? [];
        return ok({
          post: {
            summary: {
              id: p.id,
              draftLink: { slug: p.slug, title: p.title },
              etag: p.etag,
              liveRevision: p.liveRevision,
              draftRevision: p.draftRevision,
              updatedAt: "2026-11-27T09:05:00Z",
            },
            draft: { sourceMarkdown: p.sourceMarkdown, attachments: p.attachments },
          },
        });
      }
      case "closuredesk.publishing.v1.EditorialAdminService/PreviewPostDraft": {
        const p = posts.find((x) => x.id === payload.id);
        return ok({
          html: `<h2 id="preview-heading">服务端真预览</h2><div class="post-callout post-callout-tip"><div class="post-callout-title">提示</div><p>版本 ${p?.draftRevision}</p></div>`,
          headings: [{ id: "preview-heading", label: "服务端真预览", level: 2 }],
          draftRevision: p?.draftRevision || "rev-1",
        });
      }
      case "closuredesk.publishing.v1.EditorialAdminService/PublishPost": {
        const p = posts.find((x) => x.id === payload.id);
        p.etag = String(Number(p.etag) + 1);
        p.liveRevision = p.draftRevision;
        return ok({
          post: {
            id: p.id,
            draftLink: { slug: p.slug, title: p.title },
            etag: p.etag,
            liveRevision: p.liveRevision,
            draftRevision: p.draftRevision,
            updatedAt: p.updatedAt,
          },
        });
      }
      case "closuredesk.site.v1.SiteService/GetDeskNote":
        return ok({ note: deskNote, etag: String(deskNoteVer) });
      case "closuredesk.site.v1.SiteAdminService/UpdateDeskNote":
        deskNote = { ...deskNote, ...(payload.note ?? {}) };
        deskNoteVer += 1;
        return ok({ note: deskNote, etag: String(deskNoteVer) });
      case "closuredesk.site.v1.SiteService/GetProfile":
        return ok({
          profile: {
            siteName: "冻鱼的小站",
            displayName: "冻鱼",
            username: "felix",
            about: "简介",
            email: "test@example.com",
            githubLogin: "frozenf1sh",
            interests: ["Go"],
            podRole: "backend",
            podStatus: "Running",
            socialLinks: [],
          },
          etag: "1",
          siteUrl: "http://127.0.0.1:4402/",
        });
      case "closuredesk.site.v1.SiteService/GetHolidayCalendar":
        return ok({ calendar: { holidays: [] }, etag: "1" });
      case "closuredesk.activity.v1.ActivityAdminService/GetGithubSyncStatus":
        return ok({ status: { login: "frozenf1sh", running: false } });
      case "closuredesk.portfolio.v1.PortfolioService/ListProjects":
        return ok({ projects: [], nextPageToken: "" });
      case "closuredesk.portfolio.v1.PortfolioService/GetTimeline":
        return ok({ timeline: { entries: [] }, etag: "1" });
      case "closuredesk.gallery.v1.GalleryService/ListArtworks":
        return ok({ artworks, nextPageToken: "" });
      case "closuredesk.gallery.v1.GalleryAdminService/UpdateArtwork": {
        const art = artworks.find((a) => a.id === payload.id);
        art.etag = String(Number(art.etag) + 1);
        art.details = { ...art.details, ...(payload.spec?.details ?? {}) };
        return ok({ artwork: art });
      }
      case "closuredesk.music.v1.MusicService/ListTracks":
        return ok({ tracks: [], nextPageToken: "" });
      case "closuredesk.music.v1.MusicService/ListPlaylists":
        return ok({ playlists: [], nextPageToken: "" });
      case "closuredesk.media.v1.MediaAdminService/ListAssets":
        return ok({ assets, nextPageToken: "" });
      case "closuredesk.media.v1.MediaAdminService/GetAssetPreview":
        return ok({ url: `/auth/media/${payload.id}`, expiresAt: "2099-01-01T00:00:00Z" });
      case "closuredesk.media.v1.MediaAdminService/BeginUpload": {
        const pending = {
          id: "asset-new-1",
          filename: payload.filename,
          contentType: payload.contentType,
          sizeBytes: String(payload.sizeBytes),
          sha256Hex: payload.sha256Hex,
          state: "ASSET_STATE_PENDING",
          etag: "1",
          createdAt: "2026-11-27T09:10:00Z",
        };
        return ok({
          asset: pending,
          target: {
            url: "http://127.0.0.1:4402/presigned-upload/asset-new-1",
            headers: { "Content-Type": payload.contentType, "X-Signed-Check": "ok" },
            expiresAt: "2099-01-01T00:00:00Z",
          },
        });
      }
      case "closuredesk.media.v1.MediaAdminService/CompleteUpload": {
        const ready = {
          id: payload.assetId,
          filename: "sample.png",
          contentType: "image/png",
          sizeBytes: String(TINY_PNG.length),
          sha256Hex: "b".repeat(64),
          state: "ASSET_STATE_READY",
          etag: "2",
          createdAt: "2026-11-27T09:10:01Z",
        };
        assets.unshift(ready);
        return ok({ asset: ready });
      }
      case "closuredesk.media.v1.MediaAdminService/DeleteAsset": {
        if (payload.id === "asset-in-use") {
          return fail(412, "failed_precondition", "媒体正在被引用");
        }
        return ok({});
      }
      default:
        return fail(404, "unimplemented", `未模拟管理 RPC：${procedure}`);
    }
  });

  return calls;
}

test("管理后台会话单飞、本地开发登录、CSRF 透传与退出登录", async ({ page }) => {
  const calls = await installAdminMock(page);
  await page.goto("/admin/");

  await expect(page.locator("[data-dev-login]")).toBeVisible();
  await page.locator("[data-dev-login]").click();
  await expect(page.locator(".adm-user-name")).toHaveText("本地站主");

  // 跨全部 6 个工作区切换路由，不应重复请求 /auth/session。
  for (const nav of ["desk", "portfolio", "gallery", "music", "media", "posts"]) {
    await page.locator(`[data-admin-nav="${nav}"]`).click();
  }
  const sessionCalls = calls.filter((c) => c.kind === "auth" && c.path === "/auth/session");
  expect(sessionCalls.length).toBe(1);

  // 登出必须透传 X-CSRF-Token 并回到登录守卫页。
  await page.locator("[data-admin-logout]").click();
  await expect(page.locator("[data-dev-login]")).toBeVisible();
  const logoutCall = calls.find((c) => c.kind === "auth" && c.path === "/auth/logout");
  expect(logoutCall?.csrf).toBe("csrf-test-token-123");
});

test("文章新建、按 draft_revision 缓存服务端预览、发布与返回列表零重复拉取", async ({ page }) => {
  const calls = await installAdminMock(page);
  await page.goto("/admin/");
  await page.locator("[data-dev-login]").click();
  await expect(page.locator('[data-post-row="blog-as-desktop"]')).toBeVisible();

  // 新建草稿并自动跳转编辑页（加载 CodeMirror + 首轮服务端真预览）
  await page.locator("[data-new-post]").click();
  await page.locator("#new-post-slug").fill("admin-plan-post");
  await page.locator("#new-post-title").fill("管理台测试文章");
  await page.getByRole("button", { name: "创建并进入编辑" }).click();

  await expect(page).toHaveURL(/\/admin\/posts\/post-2$/);
  await expect(page.locator("[data-markdown-editor]")).toBeVisible();
  await expect(page.locator("[data-preview-pane]")).toContainText("服务端真预览");

  // 隐藏再重新展开预览：相同 draft_revision 命中内存缓存，不再重复发 PreviewPostDraft。
  const previewCountBefore = calls.filter((c) => c.procedure?.endsWith("/PreviewPostDraft")).length;
  expect(previewCountBefore).toBe(1);
  await page.getByRole("button", { name: "隐藏预览" }).click();
  await page.getByRole("button", { name: "分栏预览" }).click();
  expect(calls.filter((c) => c.procedure?.endsWith("/PreviewPostDraft")).length).toBe(1);

  // 发布上线并验证携带 CSRF，返回列表时不重复拉取 ListEditorialPosts。
  await page.locator("[data-publish-post]").click();
  await expect(page.locator(".adm-pill.is-success")).toHaveText("已同步线上");
  const pubCall = calls.find((c) => c.procedure?.endsWith("/PublishPost"));
  expect(pubCall?.csrf).toBe("csrf-test-token-123");

  await page.getByRole("button", { name: "← 返回列表" }).click();
  await expect(page.locator('[data-post-row="admin-plan-post"] .adm-pill.is-success')).toHaveText("已发布");
  expect(calls.filter((c) => c.procedure?.endsWith("/ListEditorialPosts")).length).toBe(1);
});

test("书桌 FieldMask 最小化提交、图库可视化焦点拖拽、R2 三步上传与引用保护", async ({ page }) => {
  const calls = await installAdminMock(page);
  await page.goto("/admin/");
  await page.locator("[data-dev-login]").click();

  // 1. 书桌近况：仅改标题，验证 updateMask.paths 仅含 ["label"] 且保存后不重拉 GetDeskNote
  await page.locator('[data-admin-nav="desk"]').click();
  await expect(page.locator("#note-label")).toHaveValue("NOW // 近况");
  await page.locator("#note-label").fill("NOW // 管理台已上线");
  await page.locator("[data-save-note]").click();
  await expect(page.locator("[data-save-note]")).toBeDisabled();
  const updateNoteCall = calls.find((c) => c.procedure?.endsWith("/UpdateDeskNote"));
  expect(updateNoteCall?.payload?.updateMask).toBe("label");
  expect(calls.filter((c) => c.procedure?.endsWith("/GetDeskNote")).length).toBe(1);

  // 2. 画廊：点击焦点拾取画布并保存，验证 FieldMask 提交 focal_x / focal_y（ProtoJSON 编码为逗号分隔驼峰串）
  await page.locator('[data-admin-nav="gallery"]').click();
  await page.locator('[data-artwork-card="art-1"]').getByRole("button", { name: "编辑" }).click();
  const stage = page.locator("[data-focal-stage]");
  const box = await stage.boundingBox();
  await page.mouse.click(box.x + box.width * 0.25, box.y + box.height * 0.75);
  await page.locator("[data-save-artwork]").click();
  const updateArtCall = calls.find((c) => c.procedure?.endsWith("/UpdateArtwork"));
  expect(updateArtCall?.payload?.updateMask).toBe("details.focalX,details.focalY");

  // 3. 媒体库：验证 R2 三步上传（SHA-256 + 预签名 PUT 透传 headers + CompleteUpload）及被引用删除报错提示
  await page.locator('[data-admin-nav="media"]').click();
  await expect(page.locator('[data-asset-card="asset-in-use"]')).toBeVisible();
  const fileInput = page.locator('input[type="file"]');
  await fileInput.setInputFiles({ name: "sample.png", mimeType: "image/png", buffer: TINY_PNG });
  await expect(page.locator('[data-asset-card="asset-new-1"]')).toBeVisible();

  const beginCall = calls.find((c) => c.procedure?.endsWith("/BeginUpload"));
  expect(beginCall?.payload?.sha256Hex).toMatch(/^[0-9a-f]{64}$/);
  const putCall = calls.find((c) => c.kind === "presigned-put");
  expect(putCall?.headers?.["x-signed-check"]).toBe("ok");
  expect(calls.some((c) => c.procedure?.endsWith("/CompleteUpload"))).toBeTruthy();

  // 被引用资产删除时，显示清晰的中文引用拦截提示
  page.once("dialog", (d) => d.accept());
  await page.locator('[data-delete-asset="asset-in-use"]').click();
  await expect(page.locator(".adm-alert.is-danger")).toContainText("正被其他内容引用");
});
