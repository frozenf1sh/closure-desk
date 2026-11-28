import { expect, test } from "@playwright/test";

// 1x1 透明 PNG，用于拦截 /media/* 与封面地址，避免测试期依赖外部网络或 R2 存储。
const TINY_PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+X2m8AAAAASUVORK5CYII=",
  "base64",
);

/** 解析 Connect-Web GET/POST 请求携带的 JSON 入参。 */
function parseConnectPayload(request) {
  const url = new URL(request.url());
  if (request.method() === "GET") {
    const raw = url.searchParams.get("message");
    if (!raw) return {};
    const text = url.searchParams.get("base64") === "1"
      ? Buffer.from(raw, "base64url").toString("utf8")
      : raw;
    try {
      return JSON.parse(text);
    } catch {
      return {};
    }
  }
  try {
    return request.postDataJSON() ?? {};
  } catch {
    return {};
  }
}

/** 构造 168 天（24 周）GitHub 贡献快照测试夹具。 */
function buildGithubSnapshot({ login = "frozenf1sh", stale = false } = {}) {
  const days = [];
  const start = new Date("2026-01-04T00:00:00Z");
  let total = 0;
  for (let i = 0; i < 168; i++) {
    const d = new Date(start.getTime() + i * 86400_000);
    const count = i % 3 === 0 ? 4 : i % 2;
    total += count;
    days.push({
      date: d.toISOString().slice(0, 10),
      count,
      level: count === 0 ? 0 : count >= 4 ? 3 : 1,
    });
  }
  return {
    login,
    profileUrl: `https://github.com/${login}`,
    totalContributions: total,
    streakDays: 6,
    fetchedAt: "2026-06-20T08:00:00Z",
    stale,
    days,
  };
}

/** 创建可定制的 Connect RPC 测试桩，覆盖首页、阅览室分页、项目筛选、图库、音乐与故障注入。 */
async function installRpcMock(page, overrides = {}) {
  const calls = [];
  const siteUrl = overrides.siteUrl ?? "https://frozenf1sh.top/";
  const profile = {
    siteName: "冻鱼的小站",
    displayName: "冻鱼的小站",
    username: "felix",
    about: "后端工程师，喜欢折腾云原生、系统和图形学。",
    email: "frozenfish233@outlook.com",
    githubLogin: "frozenf1sh",
    interests: ["Golang", "Kubernetes", "Graphics"],
    podRole: "backend",
    podStatus: "Running",
    socialLinks: [
      { label: "GitHub", handle: "@frozenf1sh", icon: "github", tone: "indigo", contact: "CONTACT_TARGET_GITHUB_PROFILE" },
      { label: "抖音", handle: "@冻鱼", icon: "douyin", tone: "cyan", linkUrl: "https://www.douyin.com/" },
      { label: "小红书", handle: "@冻鱼", icon: "xiaohongshu", tone: "pink", linkUrl: "https://www.xiaohongshu.com/" },
      { label: "邮箱", handle: "frozenfish233@outlook.com", icon: "mail", tone: "amber", contact: "CONTACT_TARGET_COPY_EMAIL" },
      { label: "RSS 订阅", handle: "rss.xml", icon: "rss", tone: "violet", contact: "CONTACT_TARGET_COPY_FEED_URL" },
    ],
    ...(overrides.profile ?? {}),
  };

  const posts = overrides.posts ?? [
    {
      id: "post-1",
      slug: "blog-as-desktop",
      title: "把博客做成一个桌面",
      date: "2026-04-20",
      description: "关于纸感书桌、活页阅览室与可露希尔小人的交互记录。",
      tags: ["设计", "前端"],
      wordCount: 1620,
      readingMinutes: 5,
      archivePosition: 1,
      html: `<h2 id="why-desk">为什么要做书桌</h2><p>把博客做成桌面可以保持阅读温度。</p>
        <div class="post-callout post-callout-tip"><div class="post-callout-title">提示</div><p>支持服务端 AST 级提示块清洗。</p></div>
        <div class="post-code"><div class="post-code-bar"><span>go</span><button type="button" class="post-code-copy" hidden>复制</button></div><pre class="chroma"><code><span class="ch-kd">func</span> main() {}</code></pre></div>`,
      headings: [{ id: "why-desk", label: "为什么要做书桌", level: 2 }],
      sourceMarkdown: "---\ntitle: 把博客做成一个桌面\n---\n\n# 为什么要做书桌\n正文原稿来自 GetPostSource。",
    },
    {
      id: "post-2",
      slug: "browser-terminal",
      title: "在浏览器里写一个小终端",
      date: "2026-04-12",
      description: "无真实 Shell 也能做路径补全、虚拟文件系统与命令联动。",
      tags: ["终端", "前端"],
      wordCount: 1380,
      readingMinutes: 4,
      archivePosition: 2,
      html: `<h2 id="virtual-fs">虚拟文件系统</h2><p>所有文件均按需惰性读取。</p>`,
      headings: [{ id: "virtual-fs", label: "虚拟文件系统", level: 2 }],
      sourceMarkdown: "---\ntitle: 在浏览器里写一个小终端\n---\n\n虚拟终端原稿。",
    },
    {
      id: "post-3",
      slug: "markdown-showcase",
      title: "Markdown 排版与代码高亮样本",
      date: "2026-03-28",
      description: "检验 GFM 表格、提示块与 Chroma 双主题令牌高亮。",
      tags: ["Markdown", "测试"],
      wordCount: 980,
      readingMinutes: 3,
      archivePosition: 3,
      html: `<h2 id="samples">排版样式</h2><p>包含表格、提示块与代码块。</p>`,
      headings: [{ id: "samples", label: "排版样式", level: 2 }],
      sourceMarkdown: "---\ntitle: Markdown 排版与代码高亮样本\n---\n\nMarkdown 样本。",
    },
    {
      id: "post-4",
      slug: "go-service-notes",
      title: "Go 单体博客服务记",
      date: "2026-03-02",
      description: "Connect RPC、PostgreSQL 双态快照与 R2 媒体转存。",
      tags: ["Golang"],
      wordCount: 1120,
      readingMinutes: 4,
      archivePosition: 4,
      html: `<h2 id="arch">服务架构</h2><p>模块化单体加清晰端口。</p>`,
      headings: [{ id: "arch", label: "服务架构", level: 2 }],
      sourceMarkdown: "---\ntitle: Go 单体博客服务记\n---\n\nGo 后端笔记。",
    },
  ];

  const projects = overrides.projects ?? [
    {
      id: "prj-1",
      slug: "closure-desk",
      details: {
        name: "Closure Desk",
        code: "PRJ // 01",
        badge: "★ PICK",
        tagline: "清透纸感书桌 × 可露希尔卫戍协议风个人博客",
        description: "三空间个人数字书桌与活页阅览室。",
        status: "PROJECT_STATUS_ACTIVE",
        year: 2026,
        techStack: ["Vite", "Vanilla JS", "Connect RPC"],
        specs: [{ label: "SPACES", value: "3 维空间" }],
        repoUrl: "https://github.com/frozenf1sh/closure-desk",
        demoUrl: "https://frozenf1sh.top",
        schematic: "desk",
      },
      relatedPost: { slug: "blog-as-desktop", title: "把博客做成一个桌面" },
    },
    {
      id: "prj-2",
      slug: "desk-blog-backend",
      details: {
        name: "Desk Blog · Go Service",
        code: "PRJ // 02",
        badge: "NEW",
        tagline: "Go 模块化单体博客后端：Connect RPC + PostgreSQL + R2",
        description: "文章双态乐观锁与媒体转存服务。",
        status: "PROJECT_STATUS_WIP",
        year: 2026,
        techStack: ["Golang", "PostgreSQL", "R2"],
        specs: [{ label: "PROTOCOL", value: "Connect RPC" }],
        repoUrl: "",
        demoUrl: "",
        schematic: "backend",
      },
      relatedPost: { slug: "browser-terminal", title: "在浏览器里写一个小终端" },
    },
    {
      id: "prj-3",
      slug: "pod-lens",
      details: {
        name: "PodLens CLI",
        code: "PRJ // 03",
        badge: "",
        tagline: "面向云原生排障的轻量级 Kubernetes 终端观测面板",
        description: "单文件零依赖排障工具。",
        status: "PROJECT_STATUS_ACTIVE",
        year: 2025,
        techStack: ["Golang", "Kubernetes"],
        specs: [{ label: "BINARY", value: "单文件" }],
        repoUrl: "https://github.com/frozenf1sh/pod-lens",
        demoUrl: "",
        schematic: "k8s",
      },
    },
    {
      id: "prj-4",
      slug: "tiny-raster",
      details: {
        name: "TinyRaster",
        code: "PRJ // 04",
        badge: "",
        tagline: "用 Rust 从零实现的软件光栅化与 PBR 着色实验器",
        description: "纯 CPU 软光栅学习项目。",
        status: "PROJECT_STATUS_ARCHIVED",
        year: 2025,
        techStack: ["Rust", "Graphics"],
        specs: [{ label: "PIPELINE", value: "CPU 软光栅" }],
        repoUrl: "",
        demoUrl: "",
        schematic: "graphics",
      },
      relatedPost: { slug: "markdown-showcase", title: "Markdown 排版与代码高亮样本" },
    },
  ];

  const timeline = overrides.timeline ?? [
    { period: "2026 — NOW", tag: "现阶段", title: "全栈研发与个人开源", organization: "Closure Desk", summary: "打磨书桌与 Go 后端", tone: "current" },
    { period: "2025.06 — 2025.12", tag: "实习", title: "后端研发实习生", organization: "云原生基础架构", summary: "Go 微服务与可观测性", tone: "pink" },
    { period: "2024.07 — 2024.10", tag: "实习", title: "软件工程实习生", organization: "平台工程", summary: "存储优化与自动化测试", tone: "cyan" },
    { period: "2022.09 — 2026.06", tag: "教育", title: "计算机科学与技术 · 本科", organization: "系统与图形学方向", summary: "操作系统与渲染管线", tone: "indigo" },
  ];

  const artworks = overrides.artworks ?? [
    {
      id: "art-amiya-1",
      details: {
        artistName: "画师甲",
        artistUrl: "https://www.pixiv.net/users/1",
        sourcePlatform: "pixiv",
        sourceUrl: "https://www.pixiv.net/artworks/1",
        characters: ["阿米娅"],
        focalX: 50,
        focalY: 30,
      },
      image: { id: "med-1", url: "/media/med-1" },
    },
    {
      id: "art-theresa-2",
      details: {
        artistName: "画师乙",
        artistUrl: "https://www.pixiv.net/users/2",
        sourcePlatform: "pixiv",
        sourceUrl: "https://www.pixiv.net/artworks/2",
        characters: ["特蕾西娅", "阿米娅"],
        focalX: 50,
        focalY: 24,
      },
      image: { id: "med-2", url: "/media/med-2" },
    },
  ];

  const tracks = overrides.tracks ?? [
    ...Array.from({ length: 10 }, (_, i) => ({ id: `msr-${i + 1}`, title: `塞壬曲目 ${i + 1}`, artist: "塞壬唱片-MSR", album: "罗德岛留声机", coverUrl: "/media/mock-cover.png" })),
    ...Array.from({ length: 6 }, (_, i) => ({ id: `night-${i + 1}`, title: `夜航纯音 ${i + 1}`, artist: "塞壬唱片-MSR", album: "夜航氛围", coverUrl: "/media/mock-cover.png" })),
  ];

  const playlists = overrides.playlists ?? [
    {
      id: "pl-siren",
      spec: { name: "塞壬唱片", subtitle: "罗德岛黑胶精选", badge: "MSR", trackIds: tracks.slice(0, 10).map((t) => t.id) },
    },
    {
      id: "pl-night",
      spec: { name: "夜航纯音", subtitle: "深夜编码伴奏", badge: "NIGHT", trackIds: tracks.slice(10).map((t) => t.id) },
    },
  ];

  const pageSizeLimit = overrides.listPostsPageSize ?? 100;

  await page.route("**/media/**", (route) => {
    route.fulfill({ status: 200, contentType: "image/png", body: TINY_PNG });
  });

  await page.route("**/rpc/**", async (route) => {
    const req = route.request();
    const url = new URL(req.url());
    const idx = url.pathname.indexOf("/rpc/");
    const procedure = idx >= 0 ? url.pathname.slice(idx + 5) : url.pathname;
    const payload = parseConnectPayload(req);
    calls.push({ procedure, payload });

    const ok = (body) => route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify(body),
    });
    const fail = (status, code, message) => route.fulfill({
      status,
      contentType: "application/json",
      body: JSON.stringify({ code, message }),
    });

    if (overrides.failProcedures?.has(procedure)) {
      return fail(503, "unavailable", "模拟依赖故障");
    }

    switch (procedure) {
      case "closuredesk.site.v1.SiteService/GetProfile":
        return ok({ profile, etag: "etag-profile", siteUrl });
      case "closuredesk.site.v1.SiteService/GetDeskNote":
        return ok({
          note: {
            label: "NOW // 近况",
            items: ["打磨书桌前端切流", "联调 Go Connect RPC", "整理个人项目履历"],
            footer: "RHODES // DESK",
            displayDate: "2026-06-20",
          },
          etag: "etag-note",
        });
      case "closuredesk.publishing.v1.PublishingService/ListPosts": {
        const q = (payload.query || "").trim().toLowerCase();
        const tag = payload.tag || "";
        const from = payload.dateFrom || "";
        const through = payload.dateThrough || "";
        let matched = posts.filter((p) => {
          if (tag && !p.tags.includes(tag)) return false;
          if (from && p.date < from) return false;
          if (through && p.date > through) return false;
          if (q && !`${p.title} ${p.description} ${p.tags.join(" ")}`.toLowerCase().includes(q)) return false;
          return true;
        });
        const offset = Number(payload.page?.pageToken || 0) || 0;
        const limit = Math.min(Number(payload.page?.pageSize || 30), pageSizeLimit);
        const slice = matched.slice(offset, offset + limit);
        const nextPageToken = offset + limit < matched.length ? String(offset + limit) : "";
        return ok({
          posts: slice.map((p) => ({
            id: p.id,
            link: { slug: p.slug, title: p.title },
            date: p.date,
            description: p.description,
            tags: p.tags,
            wordCount: p.wordCount,
            readingMinutes: p.readingMinutes,
            archivePosition: p.archivePosition,
          })),
          nextPageToken,
          totalMatches: matched.length,
        });
      }
      case "closuredesk.publishing.v1.PublishingService/ListTags": {
        const counts = new Map();
        for (const p of posts) {
          for (const t of new Set(p.tags)) {
            counts.set(t, (counts.get(t) ?? 0) + 1);
          }
        }
        const tagStats = [...counts.entries()]
          .sort((a, b) => b[1] - a[1])
          .map(([tag, count]) => ({ tag, count }));
        return ok({ tags: tagStats.map((item) => item.tag), tagStats });
      }
      case "closuredesk.publishing.v1.PublishingService/GetPost": {
        const idxPost = posts.findIndex((p) => p.slug === payload.slug);
        if (idxPost < 0) return fail(404, "not_found", "文章不存在");
        const p = posts[idxPost];
        const prev = idxPost > 0 ? { slug: posts[idxPost - 1].slug, title: posts[idxPost - 1].title } : undefined;
        const next = idxPost + 1 < posts.length ? { slug: posts[idxPost + 1].slug, title: posts[idxPost + 1].title } : undefined;
        return ok({
          post: {
            summary: {
              id: p.id,
              link: { slug: p.slug, title: p.title },
              date: p.date,
              description: p.description,
              tags: p.tags,
              wordCount: p.wordCount,
              readingMinutes: p.readingMinutes,
              archivePosition: p.archivePosition,
            },
            html: p.html,
            headings: p.headings,
            previous: prev,
            next,
            snapshotId: `snap-${p.id}`,
          },
        });
      }
      case "closuredesk.publishing.v1.PublishingService/GetPostSource": {
        const p = posts.find((item) => item.slug === payload.slug);
        if (!p) return fail(404, "not_found", "原稿不存在");
        return ok({ sourceMarkdown: p.sourceMarkdown, snapshotId: `snap-${p.id}` });
      }
      case "closuredesk.portfolio.v1.PortfolioService/ListProjects": {
        const status = payload.status;
        const filtered = status && status !== "PROJECT_STATUS_UNSPECIFIED" && status !== 0
          ? projects.filter((p) => p.details.status === status || (status === 2 && p.details.status === "PROJECT_STATUS_WIP"))
          : projects;
        return ok({ projects: filtered, nextPageToken: "" });
      }
      case "closuredesk.portfolio.v1.PortfolioService/GetTimeline":
        return ok({ timeline: { entries: timeline }, etag: "etag-timeline" });
      case "closuredesk.gallery.v1.GalleryService/ListArtworks":
        return ok({ artworks, nextPageToken: "" });
      case "closuredesk.friends.v1.FriendsService/ListFriends":
        return ok({
          friends: overrides.friends ?? [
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
              avatar: { id: "asset-fr-1", url: "/media/asset-fr-1", contentType: "image/webp" },
              etag: "1",
            },
          ],
          nextPageToken: "",
        });
      case "closuredesk.friends.v1.FriendsService/GetOwnerPass":
        return ok({
          ownerPass: overrides.ownerPass ?? {
            details: {
              name: "冻鱼",
              enName: "felix",
              tone: "cyan",
              hobbies: ["架构设计", "关注AI资讯", "把所有东西改成Vim键位", "Cosplay"],
            },
            avatar: { id: "asset-owner-1", url: "/media/asset-owner-1", contentType: "image/jpeg" },
            etag: "1",
          },
        });
      case "closuredesk.music.v1.MusicService/ListTracks":
        return ok({ tracks, nextPageToken: "" });
      case "closuredesk.music.v1.MusicService/ListPlaylists":
        return ok({ playlists, nextPageToken: "" });
      case "closuredesk.music.v1.MusicService/ResolveTrack": {
        const track = tracks.find((t) => t.id === payload.id) ?? tracks[0];
        return ok({
          playback: {
            title: track?.title ?? "测试曲目",
            artist: "塞壬唱片-MSR",
            album: "罗德岛留声机",
            audioUrl: "/media/mock-audio.mp3",
            coverUrl: "/media/mock-cover.png",
            lyricsLrc: "[00:00.00]第一行同步歌词\n[00:12.00]第二行同步歌词",
            expiresAt: "2099-01-01T00:00:00Z",
          },
        });
      }
      case "closuredesk.activity.v1.ActivityService/GetGithubActivity":
        return ok({
          snapshot: overrides.githubSnapshot === null
            ? undefined
            : (overrides.githubSnapshot ?? buildGithubSnapshot({ login: profile.githubLogin, stale: Boolean(overrides.githubStale) })),
        });
      default:
        return fail(404, "unimplemented", `未模拟 RPC: ${procedure}`);
    }
  });

  return calls;
}

test("书桌相片叠、音乐歌单歌词、月历日期范围、GitHub 贡献热力图与项目展板全链路", async ({ page }) => {
  const calls = await installRpcMock(page, { githubStale: true });

  await page.goto("/");
  await expect(page.locator("html")).toHaveAttribute("data-mode", "light");
  await expect(page.locator("html")).toHaveAttribute("data-accent", "amiya");
  await expect(page.locator(".photo-card.is-top")).toHaveAttribute("data-id", "art-amiya-1");

  // 1. 社媒账号链接板（精简大字 + 邮箱复制）、顶栏左侧友链通行证空间、小人四入口、站主近况便利贴与翻页日历
  await expect(page.locator("#desk-card-slot .social-row")).toHaveCount(5);
  await expect(page.locator("#desk-card-slot .social-row em")).toHaveCount(0);
  await expect(page.locator("#desk-terminal .terminal-history")).not.toContainText("email: frozenfish233@outlook.com");
  await page.locator('#desk-card-slot [data-copy-value="frozenfish233@outlook.com"]').click();
  await expect(page.locator('#desk-card-slot [data-copy-value="frozenfish233@outlook.com"]')).toContainText("已复制");
  await expect(page.locator("#closure-guide .closure-pill")).toHaveCount(4);
  await expect(page.locator("#closure-guide .closure-pill").first()).toHaveAttribute("data-cg", "friends");
  await page.locator('[data-space-nav="friends"]').click();
  await expect(page).toHaveURL(/\/friends\/$/);
  await expect(page.locator("#space-friends")).toHaveClass(/is-active/);
  await expect(page.locator("#space-friends .ri-pass.is-friend")).toContainText("m1inato's Blog");
  await expect(page.locator("#space-friends .ri-pass.is-owner")).toContainText("FELIX");
  await page.locator("#space-friends [data-friends-back]").click();
  await expect(page.locator("#space-desk")).toHaveClass(/is-active/);

  // 音乐：2 张歌单自动拼出虚拟「全部曲目」，支持歌单切换与 ResolveTrack 歌词解析
  await expect(page.locator("#desk-cd-slot #cd-mode-tag")).toHaveText("随机");
  await expect(page.locator("#desk-cd-slot #cd-pl-name")).toHaveText("塞壬唱片");
  await page.locator("#cd-playlist-chip").click();
  await expect(page.locator("#music-modal")).toBeVisible();
  await expect(page.locator("#mm-playlist-tabs .mm-pl-tab")).toHaveCount(3);
  await expect(page.locator("#mm-queue .mm-track-row")).toHaveCount(10);
  await expect(page.locator("#mm-lyrics-box")).toContainText("第一行同步歌词");
  await page.locator('#mm-playlist-tabs [data-pick-playlist="pl-night"]').click();
  await expect(page.locator("#mm-queue .mm-track-row")).toHaveCount(6);
  await page.locator("#music-modal [data-mm-close]").click();
  await expect(page.locator("#music-modal")).toBeHidden();

  // 近况便利贴、最近更新日历卡与月历日期范围请求
  await expect(page.locator("#desk-sticky-slot .sticky-list li")).toHaveCount(3);
  await expect(page.locator("#desk-calendar-slot [data-latest-update]")).toContainText(/今日更新|最近更新 \d+ 天前/);
  await page.locator("#desk-calendar-slot").click();
  await expect(page.locator("#calendar-modal")).toBeVisible();
  await expect.poll(() => calls.some((c) => c.procedure.endsWith("/ListPosts") && c.payload.dateFrom && c.payload.dateThrough)).toBeTruthy();
  const prevRangeCount = calls.filter((c) => c.procedure.endsWith("/ListPosts") && c.payload.dateFrom).length;
  await page.locator("#calendar-modal [data-cal='-1']").click();
  await expect.poll(() => calls.filter((c) => c.procedure.endsWith("/ListPosts") && c.payload.dateFrom).length).toBeGreaterThan(prevRangeCount);
  await page.locator("#calendar-modal [data-cal-close]").first().click();
  await expect(page.locator("#calendar-modal")).toBeHidden();

  // GitHub 贡献卡：使用「贡献」口径而非 commits，并展示过期缓存提示
  await expect(page.locator("#desk-github-slot .gh-cell")).toHaveCount(24 * 7);
  await expect(page.locator("#desk-github-slot .gh-stale-pill")).toHaveText("缓存");
  await page.locator("#desk-github-slot .gh-cell").last().hover();
  await expect(page.locator("#gh-detail")).toContainText("贡献");

  // 2. 相片叠翻牌与灯箱元信息（画师、出处、角色标签）
  await page.locator(".photo-card.is-top").click();
  await expect(page.locator(".photo-card.is-top")).toHaveAttribute("data-id", "art-theresa-2");
  await page.locator(".photo-card.is-top [data-inspect-id]").click();
  await expect(page.locator("#photo-lightbox")).toBeVisible();
  await expect(page.locator("#photo-lightbox .lightbox-credits")).toContainText("画师乙");
  await expect(page.locator("#photo-lightbox .lightbox-credits")).toContainText("特蕾西娅");
  await page.locator("[data-lb-close]").click();
  await expect(page.locator("#photo-lightbox")).toBeHidden();

  // 3. 项目展板按需加载、服务端状态筛选、履历时间线与关联文章跳转
  await expect(page.locator("#closure-guide .closure-pill")).toHaveCount(4);
  await page.locator("#closure-guide .closure-avatar-btn").hover();
  await page.locator('#closure-guide [data-cg="projects"]').click();
  await expect(page).toHaveURL(/\/projects\/$/);
  await expect(page.locator("#space-projects")).toHaveClass(/is-active/);
  await expect(page.locator(".project-card")).toHaveCount(4);

  const trackHBefore = Math.round((await page.locator("#projects-grid").boundingBox()).height);
  await page.locator('#projects-filters [data-status="wip"]').click();
  await expect(page.locator(".project-card")).toHaveCount(1);
  expect(Math.round((await page.locator("#projects-grid").boundingBox()).height)).toBe(trackHBefore);
  await page.locator('#projects-filters [data-status=""]').click();
  await expect(page.locator(".project-card")).toHaveCount(4);

  await expect(page.locator("#tl-list .tl-node")).toHaveCount(4);
  await expect(page.locator("#tl-list .tl-node").first()).toContainText("2026 — NOW");

  const card2 = page.locator('.shop-card[data-project-id="desk-blog-backend"]');
  const collapsedW = Math.round((await card2.boundingBox()).width);
  await card2.locator(".shop-cover").click();
  await expect(card2).toHaveClass(/is-expanded/);
  await page.waitForTimeout(420);
  expect(Math.round((await card2.boundingBox()).width)).toBeGreaterThan(collapsedW + 200);
  await card2.locator(".shop-cover").click();
  await expect(card2).not.toHaveClass(/is-expanded/);

  const card1 = page.locator('.shop-card[data-project-id="closure-desk"]');
  await card1.locator(".shop-cover").click();
  await expect(card1).toHaveClass(/is-expanded/);
  await card1.locator(".prj-post-link").click();
  await expect(page).toHaveURL(/\/articles\/blog-as-desktop\/$/);
  await expect(page.locator("#space-articles")).toHaveClass(/is-active/);
});

test("终端惰性读取原稿、三键交互与阅览室游标分页/筛选/提示块/代码高亮", async ({ page }) => {
  const calls = await installRpcMock(page, { listPostsPageSize: 2 });
  await page.goto("/");

  // 终端三键交互（待机幕布、居中放大浮窗 + 惰性 projects & cat 原稿、清屏重置）
  const beforeH = Math.round((await page.locator("#desk-terminal").boundingBox()).height);
  await page.locator("#term-min-btn").click();
  await expect(page.locator("#term-sleep-veil")).toBeVisible();
  expect(Math.round((await page.locator("#desk-terminal").boundingBox()).height)).toBe(beforeH);
  await page.locator("#term-sleep-veil").click();
  await expect(page.locator("#term-sleep-veil")).toBeHidden();

  await page.locator("#term-max-btn").click();
  await expect(page.locator("#terminal-modal")).toBeVisible();
  const modalInput = page.locator("#terminal-modal").getByRole("combobox", { name: "命令" });
  await modalInput.fill("projects");
  await modalInput.press("Enter");
  await expect(page.locator("#terminal-modal .terminal-history")).toContainText("PRJ // 01");

  await modalInput.fill("cat 文章/blog-as-desktop.md");
  await modalInput.press("Enter");
  await expect(page.locator("#terminal-modal .terminal-history")).toContainText("正文原稿来自 GetPostSource");
  expect(calls.some((c) => c.procedure.endsWith("/GetPostSource") && c.payload.slug === "blog-as-desktop")).toBeTruthy();

  await page.locator("#terminal-modal [data-tm-close]").first().click();
  await expect(page.locator("#terminal-modal")).toBeHidden();

  await page.locator("#term-clear-btn").click();
  await expect(page.locator("#desk-terminal .terminal-history")).toBeEmpty();
  await page.locator("#term-clear-btn").click();
  await expect(page.locator("#desk-terminal .terminal-banner")).toBeVisible();

  // 进入阅览室验证游标分页、服务端筛选计数、Chroma 代码块与提示块、上下篇与专注模式
  await page.locator("#desk-notes-slot").getByRole("link", { name: /把博客做成一个桌面/ }).click();
  await expect(page).toHaveURL(/\/articles\/blog-as-desktop\/$/);
  await expect(page.locator("#reading-article h1")).toHaveText("把博客做成一个桌面");
  await expect(page.locator("#reading-article .post-callout-tip")).toContainText("服务端 AST 级提示块清洗");
  await expect(page.locator("#reading-article pre.chroma .ch-kd")).toHaveText("func");

  // 游标分页：首批 2 篇，点击「加载更多文章…」后补全为 4 篇
  await expect(page.locator(".archive-entry")).toHaveCount(2);
  await page.locator("[data-load-more]").click();
  await expect(page.locator(".archive-entry")).toHaveCount(4);

  // 标签筛选：无「全部」按钮、直接显示文章数、未超过 2 行时不显示展开更多按钮，点击切换筛选且不改变标签排序
  await expect(page.locator('#archive-tags-bar [data-tag=""]')).toHaveCount(0);
  await expect(page.locator("#tag-deck-toggle")).toBeHidden();
  await expect(page.locator('#archive-tags-bar [data-tag="前端"] .tag-chip-count')).toHaveText("2");
  await expect(page.locator("#archive-tags-bar [data-tag]").first()).toHaveAttribute("data-tag", "前端");
  await page.locator('#archive-tags-bar [data-tag="Markdown"]').click();
  await expect(page.locator("#archive-tags-bar [data-tag]").first()).toHaveAttribute("data-tag", "前端");
  await expect(page.locator(".archive-entry")).toHaveCount(1);
  await expect(page.locator("#archive-count")).toHaveText("1 / 4 篇");
  await expect(page.locator(".archive-entry .archive-tags i.is-matched")).toHaveText("Markdown");
  await expect(page.locator("#tag-active-pill")).toContainText("Markdown");
  await page.locator("#tag-active-pill").click();
  await expect(page.locator("#tag-active-pill")).toBeHidden();
  await expect(page.locator(".archive-entry")).toHaveCount(2);

  // 上下篇跳转、目录钉住、专注模式、⌘K 终端与返回书桌
  await page.locator(".post-pager .pager-card.is-next").click();
  await expect(page).toHaveURL(/\/articles\/browser-terminal\/$/);
  await page.locator("#outline-pin-btn").click();
  await expect(page.locator(".reader-outline")).toHaveClass(/is-pinned/);
  await page.locator("#toggle-zen-btn").click();
  await expect(page.locator(".reading-room")).toHaveClass(/is-zen/);
  await page.locator("#exit-zen-btn").click();
  await expect(page.locator(".reading-room")).not.toHaveClass(/is-zen/);

  // 按 "/" 自动退出专注模式并聚焦搜索框：Esc 失焦但不清空；回车打开首项；侧栏聚焦支持上下键选择搜索结果
  await page.locator("#toggle-zen-btn").click();
  await expect(page.locator(".reading-room")).toHaveClass(/is-zen/);
  await page.keyboard.press("/");
  await expect(page.locator(".reading-room")).not.toHaveClass(/is-zen/);
  await expect(page.locator("#archive-search")).toBeFocused();
  await page.keyboard.type("前端");
  await expect(page.locator("#archive-search-clear")).toBeVisible();
  await expect(page.locator(".archive-entry")).toHaveCount(2);

  // Esc 仅失焦，不清空搜索框
  await page.keyboard.press("Escape");
  await expect(page.locator("#archive-search")).not.toBeFocused();
  await expect(page.locator("#archive-search")).toHaveValue("前端");

  // 聚焦搜索框后直接按回车快速打开第一个匹配结果
  await page.keyboard.press("/");
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(/\/articles\/blog-as-desktop\/$/);
  await expect(page.locator("#archive-search")).toHaveValue("前端");

  // 聚焦左侧边栏后，用上下方向键选择搜索结果并回车打开第二项
  await page.locator("#reading-archive").focus();
  await page.keyboard.press("ArrowDown");
  await expect(page.locator(".archive-entry").nth(1)).toHaveClass(/is-kbd-selected/);
  await expect(page.locator(".archive-entry").nth(1)).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(/\/articles\/browser-terminal\/$/);

  // 聚焦搜索框内也可直接用上下方向键选择结果并回车打开
  await page.keyboard.press("/");
  await page.keyboard.press("ArrowDown");
  await expect(page.locator(".archive-entry").nth(0)).toHaveClass(/is-kbd-selected/);
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(/\/articles\/blog-as-desktop\/$/);

  // 点击清除按钮恢复全部列表
  await page.locator("#archive-search-clear").click();
  await expect(page.locator("#archive-search")).toHaveValue("");
  await expect(page.locator("#archive-search-kbd")).toBeVisible();

  await page.locator("#bar-cmd-k").click();
  await expect(page.locator("#terminal-modal")).toBeVisible();
  await expect(page.locator("#space-articles")).toHaveClass(/is-active/);
  await page.keyboard.press("Escape");
  await expect(page.locator("#terminal-modal")).toBeHidden();

  await page.locator("#back-desk-btn").click();
  await expect(page).toHaveURL(/\/$/);
  await expect(page.locator("#space-desk")).toHaveClass(/is-active/);
});

test("动态站点资料同步、空集合弹性与外部依赖故障隔离", async ({ page }) => {
  const pageErrors = [];
  page.on("pageerror", (err) => pageErrors.push(err.message));

  await installRpcMock(page, {
    siteUrl: "https://lab.rhodes.dev/",
    profile: {
      siteName: "罗德岛工程部",
      displayName: "可露希尔工作台",
      username: "closure",
      about: "工程部自定义简介。",
      email: "ops@rhodes.dev",
      githubLogin: "closure-eng",
      interests: ["Go", "R2", "Robotics"],
      socialLinks: [
        { label: "GitHub", handle: "@closure-eng", icon: "github", tone: "indigo", contact: "CONTACT_TARGET_GITHUB_PROFILE" },
        { label: "邮箱", handle: "ops@rhodes.dev", icon: "mail", tone: "amber", contact: "CONTACT_TARGET_COPY_EMAIL" },
        { label: "RSS", handle: "rss.xml", icon: "rss", tone: "violet", contact: "CONTACT_TARGET_COPY_FEED_URL" },
      ],
    },
    artworks: [],
    failProcedures: new Set([
      "closuredesk.activity.v1.ActivityService/GetGithubActivity",
      "closuredesk.music.v1.MusicService/ListTracks",
      "closuredesk.music.v1.MusicService/ListPlaylists",
    ]),
  });

  await page.goto("/");

  // 动态 Profile 全量接管品牌、标题、两个终端标题栏、RSS 复制地址与项目兜底链接
  await expect(page.locator("#brand-home span")).toHaveText("罗德岛工程部");
  await expect(page).toHaveTitle("罗德岛工程部 · 书桌");
  await expect(page.locator("#desk-terminal .term-title")).toHaveText("closure@lab.rhodes.dev");
  await expect(page.locator("#desk-terminal .closure-path")).toHaveText("~/home/closure");
  await expect(page.locator('#desk-card-slot [data-copy-value="https://lab.rhodes.dev/rss.xml"]')).toHaveCount(1);

  // 空图库与音乐/GitHub 故障均有明确降级提示且无未捕获异常
  await expect(page.locator("#desk-photo-slot .desk-empty-card")).toContainText("暂无展示作品");
  await expect(page.locator("#desk-github-slot")).toContainText("GitHub 贡献数据暂时不可用");
  await expect(page.locator("#desk-cd-slot [data-music-play]")).toBeDisabled();

  // 终端与文章阅读不受外部源故障影响，且读取到最新的动态 Profile 兴趣列表
  const input = page.locator("#desk-terminal").getByRole("combobox", { name: "命令" });
  await input.fill("cat interests.json");
  await input.press("Enter");
  await expect(page.locator("#desk-terminal .terminal-history")).toContainText("Robotics");

  // 项目无自有 repoUrl 时兜底指向动态 Profile 的 GitHub 主页
  await page.locator('[data-space-nav="projects"]').click();
  await expect(page.locator('.shop-card[data-project-id="desk-blog-backend"] .shop-buy-btn')).toHaveAttribute(
    "href",
    "https://github.com/closure-eng",
  );

  // 文章阅览正常打开
  await page.locator('[data-space-nav="articles"]').click();
  await expect(page.locator("#reading-article h1")).toHaveText("把博客做成一个桌面");
  expect(pageErrors).toEqual([]);
});

test("阅览室多标签索引舱：按热度排序、分割线动态下推展开、内滤检索与稳定排序", async ({ page }) => {
  const manyTags = [
    "Golang", "Kubernetes", "PostgreSQL", "Linux", "Rust", "WebGL",
    "Docker", "Vite", "Preact", "CSS", "Shader", "Nginx",
    "Redis", "gRPC", "LinuxKernel", "DistributedSystems",
  ];
  const richPosts = Array.from({ length: 14 }, (_, i) => {
    const tags = [manyTags[i % manyTags.length]];
    if (i < 5) tags.unshift("Golang");
    if (i < 3) tags.unshift("Kubernetes");
    if (i === 13) tags.push("冷门专题");
    return {
      id: `rich-${i + 1}`,
      slug: `rich-post-${i + 1}`,
      title: `多标签归档测试文章 ${i + 1}`,
      date: `2026-04-${String(28 - i).padStart(2, "0")}`,
      description: `第 ${i + 1} 篇用于验证多标签展开与筛选的文章。`,
      tags: [...new Set(tags)],
      wordCount: 900 + i * 30,
      readingMinutes: 3,
      archivePosition: i + 1,
      html: `<h2 id="sec">章节</h2><p>多标签测试正文 ${i + 1}。</p>`,
      headings: [{ id: "sec", label: "章节", level: 2 }],
      sourceMarkdown: `# 多标签归档测试文章 ${i + 1}`,
    };
  });

  await installRpcMock(page, { posts: richPosts });
  await page.goto("/articles/");

  const tagDeck = page.locator("#archive-tag-deck");
  const viewport = page.locator("#tag-deck-viewport");
  const toggleBtn = page.locator("#tag-deck-toggle");
  const listEl = page.locator("#reading-archive .archive-list");

  await expect(tagDeck).toBeVisible();
  await expect(tagDeck).toHaveClass(/has-overflow/);
  await expect(toggleBtn).toHaveAttribute("aria-expanded", "false");
  await expect(toggleBtn).toContainText("更多 +");

  // 热门标签按文章数降序排在前列、直接显示数字角标，且无「全部」按钮
  const firstTagChip = page.locator("#archive-tags-bar [data-tag]").first();
  await expect(firstTagChip).toHaveAttribute("data-tag", "Golang");
  await expect(firstTagChip.locator(".tag-chip-count")).toHaveText("5");
  await expect(page.locator('#archive-tags-bar [data-tag=""]')).toHaveCount(0);

  const collapsedViewportH = Math.round((await viewport.boundingBox()).height);
  const listTopBefore = Math.round((await listEl.boundingBox()).y);

  // 点击分割线伸缩柄：向下展开标签索引舱并动态下推文章列表
  await toggleBtn.click();
  await expect(tagDeck).toHaveClass(/is-expanded/);
  await expect(toggleBtn).toHaveAttribute("aria-expanded", "true");
  await expect(toggleBtn).toContainText("收起");
  await expect(page.locator("#tag-deck-filter")).toBeVisible();
  await page.waitForTimeout(380);

  const expandedViewportH = Math.round((await viewport.boundingBox()).height);
  const listTopAfter = Math.round((await listEl.boundingBox()).y);
  expect(expandedViewportH).toBeGreaterThan(collapsedViewportH + 40);
  expect(listTopAfter).toBeGreaterThan(listTopBefore + 40);

  // 展开态内滤检索冷门标签并筛选
  await page.locator("#tag-deck-filter").fill("冷门");
  await expect(page.locator('#archive-tags-bar [data-tag="冷门专题"]')).toBeVisible();
  await page.locator('#archive-tags-bar [data-tag="冷门专题"]').click();
  await expect(page.locator(".archive-entry")).toHaveCount(1);
  await expect(page.locator("#tag-active-pill")).toContainText("冷门专题");

  // 收起后，标签顺序保持稳定不跳位，且顶标仍清晰显示当前筛选并可一键清除
  await toggleBtn.click();
  await expect(tagDeck).not.toHaveClass(/is-expanded/);
  await expect(page.locator("#archive-tags-bar [data-tag]").first()).toHaveAttribute("data-tag", "Golang");
  await expect(page.locator("#tag-active-pill")).toContainText("冷门专题");
  await page.locator("#tag-active-pill").click();
  await expect(page.locator(".archive-entry")).toHaveCount(14);
});

test("刷新无静态回退页闪屏、SWR 本地快照秒开与无脚本回退保留", async ({ page, browser }) => {
  let noteItems = ["初始近况：缓存首帧秒开"];
  let holdRpc = false;
  const pendingResolvers = [];

  await installRpcMock(page);
  // 包装一层可暂停的 /rpc 拦截，用于模拟慢网络刷新并核验首帧不闪静态回退页
  await page.route("**/rpc/**", async (route) => {
    const url = route.request().url();
    if (holdRpc) {
      await new Promise((resolve) => pendingResolvers.push(resolve));
    }
    if (url.includes("SiteService/GetDeskNote")) {
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          note: { label: "NOW // 近况", items: noteItems, footer: "RODOS", displayDate: "2026-11-28" },
        }),
      });
      return;
    }
    await route.fallback();
  });

  // 1. 首次访问写入 localStorage 持久化快照
  await page.goto("/");
  await expect(page.locator("#desk-sticky-slot")).toContainText("初始近况：缓存首帧秒开");
  await expect(page.locator("#desk-notes-slot")).toContainText("把博客做成一个桌面");

  // 2. 刷新期间挂起全部 RPC：静态回退页全程隐藏，书桌直接用本地快照秒开
  noteItems = ["刷新后后台重验的新近况"];
  holdRpc = true;
  await page.reload({ waitUntil: "domcontentloaded" });

  await expect(page.locator("#static-page")).toBeHidden();
  await expect(page.locator("#space-desk")).toBeVisible();
  await expect(page.locator("#brand-home span")).toHaveText("冻鱼的小站");
  await expect(page.locator("#desk-sticky-slot")).toContainText("初始近况：缓存首帧秒开");
  await expect(page.locator("#desk-notes-slot")).toContainText("把博客做成一个桌面");

  // 3. 放行后台重验请求：便签静默更新为最新内容并清理静态回退节点
  holdRpc = false;
  while (pendingResolvers.length) pendingResolvers.shift()();
  await expect(page.locator("#desk-sticky-slot")).toContainText("刷新后后台重验的新近况");
  await expect(page.locator("#static-page")).toHaveCount(0);

  // 4. 禁用 JS 时仍完整展示静态回退页（保证 SEO 与无脚本可读性）
  const noJsContext = await browser.newContext({ javaScriptEnabled: false });
  try {
    const noJsPage = await noJsContext.newPage();
    await noJsPage.goto("/");
    await expect(noJsPage.locator("#static-page")).toBeVisible();
    await expect(noJsPage.locator("#static-page .static-nav")).toContainText("书桌");
  } finally {
    await noJsContext.close();
  }
});

test("移动端（375px）四空间无挤压溢出、阅览室抽屉与项目纵向展开", async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 812 });
  await installRpcMock(page);
  await page.goto("/");

  // 1. 顶栏双行排版：品牌单行不折字、导航条与音乐条/右侧按钮无碰撞
  const brandBox = await page.locator("#brand-home").boundingBox();
  const musicBox = await page.locator("#bar-music").boundingBox();
  const navBox = await page.locator("#space-nav").boundingBox();
  expect(brandBox.height).toBeLessThan(30);
  expect(brandBox.x + brandBox.width).toBeLessThanOrEqual(musicBox.x + 1);
  expect(navBox.y).toBeGreaterThanOrEqual(brandBox.y + brandBox.height);

  // 2. 书桌无横向溢出：最新文章 → 提交记录 → 终端 → 社交图标排 → 日历+便利贴并排小方块，且 CD 盒不裁切
  const deskOverflow = await page.locator("#space-desk").evaluate((el) => el.scrollWidth - el.clientWidth);
  expect(deskOverflow).toBeLessThanOrEqual(1);
  const notesBox = await page.locator("#desk-notes-slot").boundingBox();
  const ghBox = await page.locator("#desk-github-slot").boundingBox();
  const termBox = await page.locator("#desk-terminal").boundingBox();
  const socialBox = await page.locator("#desk-card-slot").boundingBox();
  const calBox = await page.locator("#desk-calendar-slot").boundingBox();
  const stickyBox = await page.locator("#desk-sticky-slot").boundingBox();
  expect(notesBox.y).toBeLessThan(ghBox.y);
  expect(ghBox.y).toBeLessThan(termBox.y);
  expect(termBox.y).toBeLessThan(socialBox.y);
  expect(socialBox.y).toBeLessThan(calBox.y);
  expect(Math.abs(calBox.y - stickyBox.y)).toBeLessThan(6);
  expect(calBox.x + calBox.width).toBeLessThan(stickyBox.x + 2);
  const cdBox = await page.locator("#desk-cd-slot .cd-case").boundingBox();
  expect(cdBox.x + cdBox.width).toBeLessThanOrEqual(375);

  // 3. 阅览室全宽正文 + 可收起左侧归档抽屉
  await page.locator('[data-space-nav="articles"]').click();
  await expect(page.locator("#space-articles")).toHaveClass(/is-active/);
  await expect(page.locator("#mobile-archive-btn")).toBeVisible();
  const postBox = await page.locator("#reading-article .post").boundingBox();
  expect(postBox.width).toBeGreaterThan(320);

  await page.locator("#mobile-archive-btn").click();
  await expect(page.locator(".reading-room")).toHaveClass(/is-mobile-archive-open/);
  await page.locator("#reading-archive .archive-entry").nth(1).click();
  await expect(page).toHaveURL(/\/articles\/browser-terminal\/$/);
  await expect(page.locator(".reading-room")).not.toHaveClass(/is-mobile-archive-open/);

  // 4. 项目页纵向卡片与向下展开详情（不横向撑出屏幕）
  await page.locator('[data-space-nav="projects"]').click();
  await expect(page.locator("#space-projects")).toHaveClass(/is-active/);
  const card = page.locator('.shop-card[data-project-id="closure-desk"]');
  const beforeH = Math.round((await card.boundingBox()).height);
  await card.locator(".shop-cover").click();
  await expect(card).toHaveClass(/is-expanded/);
  await page.waitForTimeout(420);
  const afterBox = await card.boundingBox();
  expect(afterBox.height).toBeGreaterThan(beforeH + 100);
  expect(afterBox.x + afterBox.width).toBeLessThanOrEqual(375);

  // 5. 友链空间无横向溢出
  await page.locator('[data-space-nav="friends"]').click();
  await expect(page.locator("#space-friends")).toHaveClass(/is-active/);
  const friendsOverflow = await page.locator("#space-friends").evaluate((el) => el.scrollWidth - el.clientWidth);
  expect(friendsOverflow).toBeLessThanOrEqual(1);
});
