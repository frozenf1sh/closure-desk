import { expect, test } from "@playwright/test";

test.beforeEach(async ({ page }) => {
  await page.route("**/music-api/**", (r) => r.abort());
  await page.route("**/music-media/**", (r) => r.abort());
});

test("书桌相片叠平滑消融、灯箱、近况便笺、GitHub 热力图与可露希尔三空间菜单", async ({ page }) => {
  await page.goto("/");
  await expect(page.locator("html")).toHaveAttribute("data-mode", "light");
  await expect(page.locator("html")).toHaveAttribute("data-accent", "amiya");
  await expect(page.locator(".photo-card.is-top")).toHaveAttribute("data-id", "amiya-starlight");

  // 1. 社媒账号链接板、站主近况便利贴、翻页日历（含本周微日历条）放大弹窗、GitHub 热力图 & 音乐歌单浮窗
  await expect(page.locator("#desk-card-slot .social-row")).toHaveCount(5);
  await page.locator('#desk-card-slot [data-copy-value="frozenfish233@outlook.com"]').click();
  await expect(page.locator('#desk-card-slot [data-copy-value="frozenfish233@outlook.com"]')).toContainText("已复制到剪贴板");

  await expect(page.locator("#desk-cd-slot #cd-mode-tag")).toHaveText("随机");
  await expect(page.locator("#desk-cd-slot #cd-pl-name")).toHaveText("塞壬唱片");
  await page.locator("#cd-playlist-chip").click();
  await expect(page.locator("#music-modal")).toBeVisible();
  await expect(page.locator("#mm-queue .mm-track-row")).toHaveCount(10);
  await page.locator('#mm-playlist-tabs [data-pick-playlist="夜航纯音"]').click();
  await expect(page.locator("#mm-queue .mm-track-row")).toHaveCount(6);
  await page.locator("#music-modal [data-mm-close]").click();
  await expect(page.locator("#music-modal")).toBeHidden();

  await expect(page.locator("#desk-sticky-slot .sticky-list li")).toHaveCount(3);
  await expect(page.locator("#desk-calendar-slot [data-holiday-countdown]")).toContainText(/距|假期中/);
  await page.locator("#desk-calendar-slot").click();
  await expect(page.locator("#calendar-modal")).toBeVisible();
  await page.locator("#calendar-modal [data-cal-close]").first().click();
  await expect(page.locator("#calendar-modal")).toBeHidden();

  await expect(page.locator("#desk-github-slot .gh-cell")).toHaveCount(24 * 7);
  await page.locator("#desk-github-slot .gh-cell").last().hover();
  await expect(page.locator("#gh-detail")).toContainText("commits");

  // 2. 点击顶部相片顺倾角消融切到特蕾西娅双翼星穹，全站常驻蓝色主题不切换
  await page.locator(".photo-card.is-top").click();
  await expect(page.locator(".photo-card.is-top")).toHaveAttribute("data-id", "theresa-starlight");
  await expect(page.locator("html")).toHaveAttribute("data-accent", "amiya");

  // 3. 点击页码打开画作灯箱（展示角色/画师元信息槽位）
  await page.locator('.photo-card.is-top [data-inspect-id]').click();
  await expect(page.locator("#photo-lightbox")).toBeVisible();
  await expect(page.locator("#photo-lightbox .lightbox-credits")).toContainText("特蕾西娅");
  await page.locator("[data-lb-close]").click();
  await expect(page.locator("#photo-lightbox")).toBeHidden();

  // 4. 可露希尔小人提供「书桌 / 文章 / 项目」三枚大按钮，切入项目 LAB 并验证状态筛选与关联文章跳转
  await expect(page.locator("#closure-guide .closure-pill")).toHaveCount(3);
  await page.locator("#closure-guide .closure-avatar-btn").hover();
  await page.locator('#closure-guide [data-cg="projects"]').click();
  await expect(page).toHaveURL(/\/projects\/$/);
  await expect(page.locator("#space-projects")).toHaveClass(/is-active/);
  await expect(page.locator(".project-card")).toHaveCount(4);

  // 筛选时固定货架高度不跳变，且每张商品卡统一为单枚可露希尔 GitHub 按钮
  const trackHBefore = Math.round((await page.locator("#projects-grid").boundingBox()).height);
  await expect(page.locator(".shop-card .shop-buy-btn")).toHaveCount(4);
  await page.locator('#projects-filters [data-status="wip"]').click();
  await expect(page.locator(".project-card")).toHaveCount(1);
  expect(Math.round((await page.locator("#projects-grid").boundingBox()).height)).toBe(trackHBefore);
  await page.locator('#projects-filters [data-status=""]').click();
  await expect(page.locator(".project-card")).toHaveCount(4);

  // 独立个人履历时间线（左新右旧：2026 — NOW 在最左侧）
  await expect(page.locator("#tl-list .tl-node")).toHaveCount(4);
  await expect(page.locator("#tl-list .tl-node").first()).toContainText("2026 — NOW");

  // 点击商品卡直接在原位横向展开（推开相邻卡片），再点另一张卡切换展开，最后展开第一张跳关联笔记
  const card2 = page.locator('.shop-card[data-project-id="desk-blog-backend"]');
  const collapsedW = Math.round((await card2.boundingBox()).width);
  await card2.locator(".shop-cover").click();
  await expect(card2).toHaveClass(/is-expanded/);
  await page.waitForTimeout(420);
  expect(Math.round((await card2.boundingBox()).width)).toBeGreaterThan(collapsedW + 200);
  // 再点一次收起
  await card2.locator(".shop-cover").click();
  await expect(card2).not.toHaveClass(/is-expanded/);

  // 展开 Closure Desk 并点击抽屉内关联笔记直达阅览室
  const card1 = page.locator('.shop-card[data-project-id="closure-desk"]');
  await card1.locator(".shop-cover").click();
  await expect(card1).toHaveClass(/is-expanded/);
  await card1.locator(".prj-post-link").click();
  await expect(page).toHaveURL(/\/articles\/blog-as-desktop\/$/);
  await expect(page.locator("#space-articles")).toHaveClass(/is-active/);
});

test("终端三键交互（待机幕布、居中放大浮窗、清屏兼重置）与阅览室功能", async ({ page }) => {
  await page.goto("/");

  // 终端右上三键均不改变桌面终端高度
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
  await page.locator("#terminal-modal [data-tm-close]").first().click();
  await expect(page.locator("#terminal-modal")).toBeHidden();
  await expect(page.locator("#desk-terminal .terminal-history")).toContainText("PRJ // 01");

  // 清屏 + 空屏再点恢复欢迎页
  await page.locator("#term-clear-btn").click();
  await expect(page.locator("#desk-terminal .terminal-history")).toBeEmpty();
  await page.locator("#term-clear-btn").click();
  await expect(page.locator("#desk-terminal .terminal-banner")).toBeVisible();

  await page.locator("#desk-notes-slot").getByRole("link", { name: /把博客做成一个桌面/ }).click();
  await expect(page).toHaveURL(/\/articles\/blog-as-desktop\/$/);
  await expect(page.locator("#reading-article h1")).toHaveText("把博客做成一个桌面");

  // 1. 左侧标签快筛
  await page.locator('#archive-tags-bar [data-tag="Markdown"]').click();
  await expect(page.locator(".archive-entry")).toHaveCount(1);
  await page.locator('#archive-tags-bar [data-tag=""]').click();
  await expect(page.locator(".archive-entry")).toHaveCount(3);

  // 2. 文末「下一篇」翻页卡跳转
  await page.locator(".post-pager .pager-card.is-next").click();
  await expect(page).toHaveURL(/\/articles\/browser-terminal\/$/);

  // 3. 右侧目录钉住展开文字目录
  await page.locator("#outline-pin-btn").click();
  await expect(page.locator(".reader-outline")).toHaveClass(/is-pinned/);

  // 4. 一键专注阅读（收起侧栏）与还原，以及阅读中按 ⌘K 按钮直接呼出终端浮窗不离开阅览室
  await page.locator("#toggle-zen-btn").click();
  await expect(page.locator(".reading-room")).toHaveClass(/is-zen/);
  await page.locator("#exit-zen-btn").click();
  await expect(page.locator(".reading-room")).not.toHaveClass(/is-zen/);

  await page.locator("#bar-cmd-k").click();
  await expect(page.locator("#terminal-modal")).toBeVisible();
  await expect(page.locator("#space-articles")).toHaveClass(/is-active/);
  await page.keyboard.press("Escape");
  await expect(page.locator("#terminal-modal")).toBeHidden();

  // 5. 返回书桌
  await page.locator("#back-desk-btn").click();
  await expect(page).toHaveURL(/\/$/);
  await expect(page.locator("#space-desk")).toHaveClass(/is-active/);
});
