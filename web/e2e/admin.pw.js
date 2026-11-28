import { expect, test } from "@playwright/test";
import { createHash } from "node:crypto";

const TINY_PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+X2m8AAAAASUVORK5CYII=",
  "base64",
);

/** 安装覆盖全部 7 组精简后管理 RPC、认证、塞壬预解析与预签名直传的 Playwright 测试桩。 */
async function installAdminMock(page) {
  const calls = [];
  let authed = false;
  const csrfToken = "csrf-test-token-123";

  let deskNote = {
    label: "NOW // 近况",
    items: ["正在体验新版书桌工作台"],
    footer: "RHODES // DESK",
    displayDate: "2026-11-27",
  };
  let deskNoteVer = 1;

  let profile = {
    siteName: "冻鱼的小站",
    displayName: "冻鱼",
    username: "felix",
    about: "简介",
    email: "test@example.com",
    githubLogin: "frozenf1sh",
    interests: ["Go", "云原生"],
    podRole: "backend",
    podStatus: "Running",
    socialLinks: [
      { label: "GitHub", handle: "@frozenf1sh", icon: "github", tone: "indigo", contact: "CONTACT_TARGET_GITHUB_PROFILE" },
    ],
  };
  let profileVer = 1;

  const posts = [
    {
      id: "post-1",
      slug: "blog-as-desktop",
      title: "把博客做成一个桌面",
      etag: "1",
      liveRevision: "rev-1",
      draftRevision: "rev-1",
      updatedAt: "2026-11-27T08:00:00Z",
      sourceMarkdown: "---\ntitle: \"把博客做成一个桌面\"\ndate: 2026-04-20\ndescription: \"摘要\"\ntags:\n  - \"设计\"\n---\n\n## 正文\n\n你好世界。",
      attachments: [],
    },
  ];

  const artworks = [
    {
      id: "art-1",
      etag: "1",
      details: {
        artistName: "测试画师",
        artistUrl: "https://www.pixiv.net/users/1",
        sourcePlatform: "pixiv",
        sourceUrl: "https://www.pixiv.net/artworks/1",
        characters: ["阿米娅"],
        focalX: 50,
        focalY: 25,
        sortOrder: 0,
      },
      image: { id: "asset-in-use", url: "/media/asset-in-use", contentType: "image/png" },
    },
  ];

  const tracks = [
    {
      id: "trk-1",
      title: "Radiant",
      artist: "塞壬唱片-MSR",
      album: "Radiant OST",
      coverUrl: "/media/cover-radiant.png",
      etag: "1",
      cid: "048738",
    },
  ];

  const playlists = [
    {
      id: "pl-1",
      etag: "1",
      spec: {
        name: "塞壬唱片",
        subtitle: "Monster Siren · 精选人声",
        badge: "MSR",
        sortOrder: 0,
        trackIds: ["trk-1"],
      },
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
    const request = route.request();
    calls.push({ kind: "presigned-put", headers: request.headers(), body: request.postDataBuffer() });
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
        const titleMatch = (payload.draft?.sourceMarkdown || "").match(/title:\s*"([^"]+)"/);
        const created = {
          id: `post-${posts.length + 1}`,
          slug: payload.slug,
          title: titleMatch ? titleMatch[1] : payload.slug,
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
        const titleMatch = p.sourceMarkdown.match(/title:\s*"([^"]+)"/);
        if (titleMatch) p.title = titleMatch[1];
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
          html: `<h2 id="preview-heading">阅览室真预览</h2><div class="post-callout post-callout-tip"><div class="post-callout-title">提示</div><p>版本 ${p?.draftRevision}</p></div>`,
          headings: [{ id: "preview-heading", label: "阅览室真预览", level: 2 }],
          draftRevision: p?.draftRevision || "rev-1",
        });
      }
      case "closuredesk.publishing.v1.EditorialAdminService/PublishPost": {
        const p = posts.find((x) => x.id === payload.id);
        p.etag = String(Number(p.etag) + 1);
        p.liveRevision = p.draftRevision;
        p.liveSourceMarkdown = p.sourceMarkdown;
        p.liveTitle = p.title;
        p.liveAttachments = [...(p.attachments || [])];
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
      case "closuredesk.publishing.v1.EditorialAdminService/DiscardPostDraft": {
        const p = posts.find((x) => x.id === payload.id);
        if (!p) return fail(404, "not_found", "文章不存在");
        if (!p.liveRevision) return fail(412, "failed_precondition", "文章尚未发布");
        p.etag = String(Number(p.etag) + 1);
        p.draftRevision = p.liveRevision;
        p.sourceMarkdown = p.liveSourceMarkdown ?? p.sourceMarkdown;
        p.title = p.liveTitle ?? p.title;
        p.attachments = [...(p.liveAttachments ?? p.attachments ?? [])];
        return ok({
          post: {
            summary: {
              id: p.id,
              draftLink: { slug: p.slug, title: p.title },
              etag: p.etag,
              liveRevision: p.liveRevision,
              draftRevision: p.draftRevision,
              updatedAt: "2026-11-27T09:12:00Z",
            },
            draft: { sourceMarkdown: p.sourceMarkdown, attachments: p.attachments },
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
        return ok({ profile, etag: String(profileVer), siteUrl: "http://127.0.0.1:4402/" });
      case "closuredesk.site.v1.SiteAdminService/UpdateProfile":
        profile = { ...profile, ...(payload.profile ?? {}) };
        profileVer += 1;
        return ok({ profile, etag: String(profileVer) });
      case "closuredesk.activity.v1.ActivityAdminService/GetGithubSyncStatus":
        return ok({ status: { login: "frozenf1sh", running: false } });
      case "closuredesk.portfolio.v1.PortfolioService/ListProjects":
        return ok({ projects: [], nextPageToken: "" });
      case "closuredesk.portfolio.v1.PortfolioService/GetTimeline":
        return ok({ timeline: { entries: [] }, etag: "1" });
      case "closuredesk.gallery.v1.GalleryService/ListArtworks":
        return ok({ artworks, nextPageToken: "" });
      case "closuredesk.friends.v1.FriendsService/ListFriends":
        return ok({
          friends: [
            {
              id: "fr-1",
              details: {
                name: "m1inato's Blog",
                url: "https://www.m1inato.studio/",
                domain: "m1inato.studio",
                tone: "indigo",
                role: "FRIEND PASS",
                sortOrder: 0,
              },
              etag: "1",
            },
          ],
          nextPageToken: "",
        });
      case "closuredesk.friends.v1.FriendsService/GetOwnerPass":
        return ok({
          ownerPass: {
            details: {
              name: "冻鱼",
              enName: "felix",
              tone: "cyan",
              hobbies: ["架构设计", "Cosplay"],
            },
            etag: "1",
          },
        });
      case "closuredesk.friends.v1.FriendsAdminService/UpdateOwnerPass":
        return ok({
          ownerPass: {
            details: payload.spec?.details ?? {},
            etag: "2",
          },
        });
      case "closuredesk.gallery.v1.GalleryAdminService/UpdateArtwork": {
        const art = artworks.find((a) => a.id === payload.id);
        art.etag = String(Number(art.etag) + 1);
        art.details = { ...art.details, ...(payload.spec?.details ?? {}) };
        return ok({ artwork: art });
      }
      case "closuredesk.music.v1.MusicService/ListTracks":
        return ok({
          tracks: tracks.map((t) => ({ id: t.id, title: t.title, artist: t.artist, album: t.album, coverUrl: t.coverUrl })),
          nextPageToken: "",
        });
      case "closuredesk.music.v1.MusicService/ListPlaylists":
        return ok({ playlists, nextPageToken: "" });
      case "closuredesk.music.v1.MusicAdminService/LookupSirenTrack":
        return ok({
          preview: {
            title: "Misty Memory (Day Version)",
            artist: "塞壬唱片-MSR",
            album: "Misty Memory OST",
            audioUrl: "/media/misty.mp3",
            coverUrl: "/media/misty-cover.png",
          },
        });
      case "closuredesk.music.v1.MusicAdminService/CreateTrack": {
        const newTrack = {
          id: `trk-${tracks.length + 1}`,
          title: payload.spec?.title || "新歌曲",
          artist: payload.spec?.artist || "",
          album: payload.spec?.album || "",
          coverUrl: payload.spec?.coverUrl || "",
          etag: "1",
          cid: payload.spec?.source?.monsterSirenCid || "",
        };
        tracks.push(newTrack);
        let updatedPl;
        if (payload.playlistId) {
          const pl = playlists.find((p) => p.id === payload.playlistId);
          if (pl) {
            pl.etag = String(Number(pl.etag) + 1);
            pl.spec.trackIds = [...pl.spec.trackIds, newTrack.id];
            updatedPl = pl;
          }
        }
        return ok({
          track: { id: newTrack.id, spec: payload.spec, etag: newTrack.etag },
          playlist: updatedPl,
        });
      }
      case "closuredesk.media.v1.MediaAdminService/ListAssets":
        return ok({ assets, nextPageToken: "" });
      case "closuredesk.media.v1.MediaAdminService/GetAssetPreview":
        return ok({ url: `/auth/media/${payload.id}`, expiresAt: "2099-01-01T00:00:00Z" });
      case "closuredesk.media.v1.MediaAdminService/BeginUpload":
        return ok({
          asset: {
            id: "asset-new-1",
            filename: payload.filename,
            contentType: payload.contentType,
            sizeBytes: String(payload.sizeBytes),
            sha256Hex: payload.sha256Hex,
            state: "ASSET_STATE_PENDING",
            etag: "1",
            createdAt: "2026-11-27T09:10:00Z",
          },
          target: {
            url: "http://127.0.0.1:4402/presigned-upload/asset-new-1",
            headers: { "Content-Type": payload.contentType, "X-Signed-Check": "ok" },
            expiresAt: "2099-01-01T00:00:00Z",
          },
        });
      case "closuredesk.media.v1.MediaAdminService/CompleteUpload": {
        const { filename, contentType, sizeBytes, sha256Hex } = calls.findLast(
          (call) => call.procedure?.endsWith("/BeginUpload"),
        ).payload;
        const ready = {
          id: payload.assetId,
          filename,
          contentType,
          sizeBytes,
          sha256Hex,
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

test("默认直达书桌所见即所得画布、单飞鉴权、全工作区切换与 CSRF 登出", async ({ page }) => {
  const calls = await installAdminMock(page);
  await page.goto("/admin/");

  await expect(page.locator("[data-dev-login]")).toBeVisible();
  await page.locator("[data-dev-login]").click();
  await expect(page.locator(".adm-user-name")).toHaveText("本地站主");

  // 登录后默认进入书桌布置，修改便利贴抬头左侧预览实时同步，保存提交最小 FieldMask
  await expect(page.locator("[data-preview-sticky]")).toContainText("NOW // 近况");
  await page.locator("#note-label").fill("NOW // Studio 上线");
  await expect(page.locator("[data-preview-sticky]")).toContainText("NOW // Studio 上线");
  await page.locator("[data-save-note]").click();
  await expect(page.locator("[data-save-note]")).toBeDisabled();
  const updateNoteCall = calls.find((c) => c.procedure?.endsWith("/UpdateDeskNote"));
  expect(updateNoteCall?.payload?.updateMask).toBe("label");

  // 跨全部 7 个导航切换，不重复请求 /auth/session
  for (const nav of ["friends", "posts", "gallery", "music", "portfolio", "settings", "desk"]) {
    await page.locator(`[data-admin-nav="${nav}"]`).click();
  }
  const sessionCalls = calls.filter((c) => c.kind === "auth" && c.path === "/auth/session");
  expect(sessionCalls.length).toBe(1);

  await page.locator("[data-admin-logout]").click();
  await expect(page.locator("[data-dev-login]")).toBeVisible();
  const logoutCall = calls.find((c) => c.kind === "auth" && c.path === "/auth/logout");
  expect(logoutCall?.csrf).toBe("csrf-test-token-123");
});

test("画廊无标题标注与焦点拾取、歌单内塞壬 CID 封面预览一步加歌", async ({ page }) => {
  const calls = await installAdminMock(page);
  await page.goto("/admin/");
  await page.locator("[data-dev-login]").click();

  // 1. 画廊：无标题字段，展示 by 画师，点击焦点画布保存并检查 FieldMask
  await page.locator('[data-admin-nav="gallery"]').click();
  await expect(page.locator('[data-artwork-card="art-1"]')).toContainText("by 测试画师");
  await page.locator('[data-artwork-card="art-1"]').getByRole("button", { name: "编辑" }).click();
  const stage = page.locator("[data-focal-stage]");
  const box = await stage.boundingBox();
  await page.mouse.click(box.x + box.width * 0.25, box.y + box.height * 0.75);
  await page.locator("[data-save-artwork]").click();
  const updateArtCall = calls.find((c) => c.procedure?.endsWith("/UpdateArtwork"));
  expect(updateArtCall?.payload?.updateMask).toBe("details.focalX,details.focalY");

  // 2. 音乐歌单：直接在歌单里输入塞壬官网链接 -> 预解析封面与专辑 -> 一步加入当前歌单
  await page.locator('[data-admin-nav="music"]').click();
  await expect(page.locator('[data-track-row="trk-1"]')).toContainText("Radiant");
  await page.locator("[data-add-song-btn]").click();
  await page.locator("#siren-cid-input").fill("https://monster-siren.hypergryph.com/music/048708");
  await page.locator("[data-lookup-siren]").click();
  await expect(page.locator("[data-siren-preview]")).toContainText("Misty Memory (Day Version)");
  await expect(page.locator("[data-siren-preview]")).toContainText("Misty Memory OST");
  await page.locator("[data-confirm-add-song]").click();
  await expect(page.locator('[data-track-row="trk-2"]')).toContainText("Misty Memory (Day Version)");

  const createTrackCall = calls.find((c) => c.procedure?.endsWith("/CreateTrack"));
  expect(createTrackCall?.payload?.playlistId).toBe("pl-1");
  expect(createTrackCall?.payload?.spec?.source?.monsterSirenCid).toBe("048708");
  expect(createTrackCall?.payload?.spec?.coverUrl).toBe("/media/misty-cover.png");
});

test("文章自动 slug、结构化写作台预览缓存、发布与存储自定义确认删除拦截", async ({ page }) => {
  const calls = await installAdminMock(page);
  await page.goto("/admin/posts");
  await page.locator("[data-dev-login]").click();
  await expect(page.locator('[data-post-row="blog-as-desktop"]')).toBeVisible();

  // 新建文章：自定义链接框直接可见，留空时默认生成「日期-4位随机码」（无 post- 前缀）
  await page.locator("[data-new-post]").click();
  await expect(page.locator("[data-new-post-slug]")).toBeVisible();
  const autoSlugPlaceholder = await page.locator("[data-new-post-slug]").getAttribute("placeholder");
  expect(autoSlugPlaceholder).toMatch(/^\d{8}-[a-z0-9]{4}$/);
  await page.locator("#new-post-title").fill("Studio Notes 2026");
  await page.getByRole("button", { name: "创建并开始写作" }).click();

  await expect(page).toHaveURL(/\/admin\/posts\/post-2$/);
  await expect(page.locator("[data-post-title-input]")).toHaveValue("Studio Notes 2026");
  await expect(page.locator("[data-markdown-editor]")).toBeVisible();
  await expect(page.locator("[data-preview-pane]")).toContainText("阅览室真预览");

  // 隐藏再展开预览命中 draft_revision 内存缓存
  expect(calls.filter((c) => c.procedure?.endsWith("/PreviewPostDraft")).length).toBe(1);
  await page.getByRole("button", { name: "隐藏预览" }).click();
  await page.getByRole("button", { name: "分栏预览" }).click();
  expect(calls.filter((c) => c.procedure?.endsWith("/PreviewPostDraft")).length).toBe(1);

  // 写作优先布局：展示日期、摘要描述默认弱化在抽屉内，点「文章信息」才展开
  await expect(page.locator("#post-meta-desc")).toBeHidden();
  await page.locator("[data-open-post-meta]").click();
  await expect(page.locator("#post-meta-desc")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.locator("#post-meta-desc")).toBeHidden();

  // 发布上线并验证返回列表不重复请求 ListEditorialPosts
  await page.locator("[data-publish-post]").click();
  await expect(page.locator(".adm-pill.is-success")).toHaveText("已同步线上");

  // 修改标题后不点保存，验证停顿 2 秒后自动保存草稿，且文章进入「有未发布改动」
  await page.locator("[data-post-title-input]").fill("Studio Notes 2026 (临时草稿)");
  await expect(page.locator("[data-autosave-status]")).toContainText("已自动保存", { timeout: 6000 });
  await expect(page.locator(".adm-page-head .adm-pill.is-warning")).toHaveText("有未发布改动");
  await expect(page.locator("[data-discard-draft]")).toBeVisible();

  // 返回文章列表，切到「待同步改动」标签，点击「放弃改动」确认后恢复为线上发布版本
  await page.getByRole("button", { name: "返回文章列表" }).click();
  expect(calls.filter((c) => c.procedure?.endsWith("/ListEditorialPosts")).length).toBe(1);
  await page.getByRole("button", { name: "待同步改动" }).click();
  await expect(page.locator(`[data-post-row="${autoSlugPlaceholder}"]`)).toBeVisible();
  await page.locator(`[data-discard-post="${autoSlugPlaceholder}"]`).click();
  await expect(page.locator("[data-confirm-dialog]")).toBeVisible();
  await page.locator("[data-confirm-accept]").click();
  await expect(page.locator(`[data-post-row="${autoSlugPlaceholder}"]`)).toHaveCount(0);
  await page.getByRole("button", { name: "全部" }).click();
  await expect(page.locator(`[data-post-row="${autoSlugPlaceholder}"]`)).toContainText("Studio Notes 2026");
  await expect(page.locator(`[data-post-row="${autoSlugPlaceholder}"] .adm-pill.is-success`)).toHaveText("已发布");
  expect(calls.some((c) => c.procedure?.endsWith("/DiscardPostDraft"))).toBe(true);

  // 切到站点与维护 -> 存储与清理，验证三步上传与自定义确认浮窗拦截被引用删除
  await page.locator('[data-admin-nav="settings"]').click();
  await page.locator('[data-settings-tab="media"]').click();
  await expect(page.locator('[data-asset-card="asset-in-use"]')).toBeVisible();
  await page.locator('input[type="file"]').setInputFiles({ name: "sample.png", mimeType: "image/png", buffer: TINY_PNG });
  await expect(page.locator('[data-asset-card="asset-new-1"]')).toBeVisible();
  const originalUpload = calls.find((call) => call.kind === "presigned-put");
  expect(originalUpload.headers["content-type"]).toBe("image/png");
  expect(originalUpload.body).toEqual(TINY_PNG);

  await page.locator('[data-delete-asset="asset-in-use"]').click();
  await expect(page.locator("[data-confirm-dialog]")).toBeVisible();
  await page.locator("[data-confirm-accept]").click();
  await expect(page.locator(".adm-alert.is-danger")).toContainText("正被其他内容引用");
});

test("存储上传将 PNG 优化为 WebP 并按转换后的文件签名", async ({ page }) => {
  const calls = await installAdminMock(page);
  await page.goto("/admin/");
  await page.locator("[data-dev-login]").click();
  await page.locator('[data-admin-nav="settings"]').click();
  await page.locator('[data-settings-tab="media"]').click();
  const pngBase64 = await page.evaluate(() => {
    const canvas = document.createElement("canvas");
    canvas.width = 640;
    canvas.height = 480;
    const context = canvas.getContext("2d");
    const gradient = context.createLinearGradient(0, 0, 640, 480);
    gradient.addColorStop(0, "#ff5733");
    gradient.addColorStop(0.4, "#19467f");
    gradient.addColorStop(1, "#85cc31");
    context.fillStyle = gradient;
    context.fillRect(20, 20, 600, 440);
    return canvas.toDataURL("image/png").split(",")[1];
  });
  const png = Buffer.from(pngBase64, "base64");
  await page.locator('input[type="file"]').setInputFiles({
    name: "画廊 Sample 01.PNG",
    mimeType: "image/png",
    buffer: png,
  });
  await expect(page.locator('[data-asset-card="asset-new-1"]')).toContainText("画廊-sample-01.webp");

  const { payload } = calls.find((call) => call.procedure?.endsWith("/BeginUpload"));
  const { headers, body } = calls.find((call) => call.kind === "presigned-put");
  expect(body.length).toBeLessThan(png.length);
  expect(headers["content-type"]).toBe("image/webp");
  expect(headers["x-signed-check"]).toBe("ok");
  expect(payload).toMatchObject({
    filename: "画廊-sample-01.webp",
    contentType: "image/webp",
    sizeBytes: String(body.length),
    sha256Hex: createHash("sha256").update(body).digest("hex"),
  });

  const image = await page.evaluate(async (base64) => {
    const bytes = Uint8Array.from(atob(base64), (char) => char.charCodeAt(0));
    const bitmap = await createImageBitmap(new Blob([bytes], { type: "image/webp" }));
    const canvas = document.createElement("canvas");
    canvas.width = bitmap.width;
    canvas.height = bitmap.height;
    const context = canvas.getContext("2d");
    context.drawImage(bitmap, 0, 0);
    bitmap.close();
    return {
      width: canvas.width,
      height: canvas.height,
      cornerAlpha: context.getImageData(0, 0, 1, 1).data[3],
      centerAlpha: context.getImageData(320, 240, 1, 1).data[3],
    };
  }, body.toString("base64"));
  expect(image).toEqual({ width: 640, height: 480, cornerAlpha: 0, centerAlpha: 255 });
});
