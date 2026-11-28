import closureIcon from "./assets/closure/closure-icon.webp";
import {
  fetchAllPosts,
  fetchArtworks,
  fetchDeskNote,
  fetchFriends,
  fetchGithubActivity,
  fetchMusicLibrary,
  fetchOwnerPass,
  fetchPost,
  fetchPostsPage,
  fetchPostSource,
  fetchProjects,
  fetchSiteProfile,
  fetchTags,
  fetchTimeline,
  isAbortError,
  peekArtworks,
  peekDeskNote,
  peekGithubActivity,
  peekMusicLibrary,
  peekPostsPage,
  peekSiteProfile,
  resolveTrackPlayback,
} from "./api/client.ts";
import { hrefFor, postHref, siteBase } from "./blog/content.ts";
import { escapeHtml, pageTitle } from "./blog/markup.js";
import { connectNavigation } from "./blog/navigation.js";
import { mountReadingRoom } from "./blog/reader.js";
import { readRoute } from "./blog/routes.js";
import { mountClockCalendar } from "./desk/calendar.js";
import { mountCdPlayer } from "./desk/cd-player.js";
import { mountClueBoard } from "./desk/clue-board.js";
import { mountClosureGuide } from "./desk/closure-guide.js";
import { mountDeskCanvas } from "./desk/desk-bg.js";
import { mountDeskCalendarCard } from "./desk/desk-widgets.js";
import { mountGithubCard } from "./desk/github-card.js";
import { mountPhotoStack } from "./desk/photo-stack.js";
import { mountStickyNote } from "./desk/sticky-note.js";
import { mountTerminalTilt } from "./desk/terminal-tilt.js";
import { createSpaceTransition } from "./desk/transition.js";
import { mountFriendsSpace } from "./friends/view.js";
import { profile as fallbackProfile, socialLinks as fallbackSocialLinks } from "./profile.js";
import { mountProjectsSpace } from "./projects/view.js";
import { icon } from "./shared/icons.js";
import { readSetting, writeSetting } from "./shared/settings.js";
import { mountTerminal } from "./terminal/view.js";

const $ = (sel, root = document) => root.querySelector(sel);
const root = document.documentElement;
const spaceEls = {
  friends: $("#space-friends"),
  desk: $("#space-desk"),
  articles: $("#space-articles"),
  projects: $("#space-projects"),
};
const navButtons = [...document.querySelectorAll("[data-space-nav]")];
const modeBtn = $("#mode-toggle");
const termCard = $("#desk-terminal");

// 固定 favicon 为绝对 URL，避免 SPA pushState 改变路径深度后浏览器按相对路径反复抓取错误图标。
const faviconLink = document.querySelector('link[rel="icon"]');
if (faviconLink) {
  const rawHref = faviconLink.getAttribute("href") || "";
  if (rawHref && !/^(?:[a-z]+:|\/)/i.test(rawHref)) {
    faviconLink.setAttribute("href", new URL(rawHref, siteBase).href);
  }
}

// 可露希尔终端标题栏小头像
const winIcon = $("#closure-win-icon");
if (winIcon) winIcon.src = closureIcon;

// 临界阻尼弹簧曲线
const settle = (t) => 1 - (1 + t) * Math.exp(-t);
const springCurve = `linear(${Array.from({ length: 29 }, (_, i) =>
  (settle(10.5 * i / 28) / settle(10.5)).toFixed(5)).join(",")})`;
if (CSS.supports("transition-timing-function", springCurve)) {
  root.style.setProperty("--spring", springCurve);
}

function payloadSignature(value) {
  try {
    return JSON.stringify(value);
  } catch {
    return "";
  }
}

const cachedProfile = peekSiteProfile();
const cachedDeskNote = peekDeskNote();
const cachedPostsPage = peekPostsPage({ pageSize: 30 });
const cachedArtworks = peekArtworks();
const cachedMusicLibrary = peekMusicLibrary();
const cachedGithubActivity = peekGithubActivity();

let appliedProfileSig = "";
let appliedDeskNoteSig = "";
let appliedPostsSig = "";
let appliedArtworksSig = "";
let appliedMusicSig = "";
let appliedGithubSig = "";

// 运行期实时站点资料，优先复用本地持久化快照秒开，启动后由 SiteService.GetProfile 后台校验更新。
let liveProfile = cachedProfile ?? {
  siteName: fallbackProfile.siteName || "Closure Desk",
  name: fallbackProfile.name || "Closure Desk",
  username: fallbackProfile.username || "felix",
  hostname: siteBase.hostname || fallbackProfile.hostname || "localhost",
  home: fallbackProfile.home || "/home/felix",
  about: fallbackProfile.about || "",
  email: fallbackProfile.email || "",
  github: fallbackProfile.github || "",
  githubUrl: fallbackProfile.githubUrl || "",
  siteUrl: siteBase.href,
  rssUrl: new URL("rss.xml", siteBase).href,
  interests: [...(fallbackProfile.interests ?? [])],
  pod: {
    namespace: siteBase.hostname || fallbackProfile.hostname || "localhost",
    labels: { role: fallbackProfile.pod?.labels?.role || "backend" },
    annotations: {
      about: fallbackProfile.about || "",
    },
    status: fallbackProfile.pod?.status || "Running",
  },
  socialLinks: fallbackSocialLinks,
};

// 可露希尔风互动粒子书桌背景
mountDeskCanvas($("#desk-canvas"), $("#desk-surface"));

let closureGuide;
let revealTimer = null;
let activeSpace = null;
let currentRoute = { space: "desk" };
let activeRouteSeq = 0;
let latestPosts = [];
let totalPostCount = 0;
const closureGuideEl = $("#closure-guide");

// 可露希尔小跑拉幕三空间切换器（拉幕期间右下角小人隐身，避免同屏双人）
const spaceTransition = createSpaceTransition($("#space-transition"), {
  onStart() {
    closureGuideEl?.classList.add("is-dashing");
  },
  onEnd() {
    closureGuideEl?.classList.remove("is-dashing");
    closureGuide?.wave();
  },
});

// 浅雾紫白纸桌 / 夜墨紫蓝书桌切换
let colorMode = readSetting("color-mode", "light") === "dark" ? "dark" : "light";
function applyColorMode(next) {
  colorMode = next === "dark" ? "dark" : "light";
  root.dataset.mode = colorMode;
  writeSetting("color-mode", colorMode);
  const meta = document.querySelector('meta[name="theme-color"]');
  if (meta) meta.setAttribute("content", colorMode === "dark" ? "#0f1222" : "#eceffa");
  modeBtn.querySelector("use")?.setAttribute("href", colorMode === "dark" ? "#i-sun" : "#i-moon");
  modeBtn.title = colorMode === "dark" ? "切换为浅雾纸桌" : "切换为夜墨书桌";
  modeBtn.setAttribute("aria-label", modeBtn.title);
  return colorMode;
}
function toggleMode(arg = "toggle") {
  if (arg === "light" || arg === "dark") return applyColorMode(arg);
  return applyColorMode(colorMode === "dark" ? "light" : "dark");
}
modeBtn.addEventListener("click", () => toggleMode("toggle"));
applyColorMode(colorMode);

// 顶栏时钟与居中放大手账月历弹窗（按当前 42 格日期范围向后端分页查询文章）
const calendar = mountClockCalendar($("#clock-trigger"), $("#calendar-modal"), {
  postHref,
  loadRange: ({ dateFrom, dateThrough, signal }) => fetchAllPosts({ dateFrom, dateThrough, signal }),
});

let musicLoadPromise = null;
function ensureMusicLoaded({ autoplay = false, deferResolve = false } = {}) {
  if (!musicLoadPromise) {
    musicLoadPromise = fetchMusicLibrary()
      .then((lib) => {
        const sig = payloadSignature(lib);
        if (sig !== appliedMusicSig || autoplay) {
          appliedMusicSig = sig;
          cdPlayer.setLibrary(lib, { autoplay, deferResolve: deferResolve && !autoplay });
        }
        return true;
      })
      .catch(() => {
        if (!appliedMusicSig) {
          cdPlayer.setLibrary({ playlists: [], tracks: [] });
        }
        return false;
      });
  } else if (autoplay) {
    musicLoadPromise.then(() => cdPlayer.togglePlay());
  }
  return musicLoadPromise;
}

// 拟物塞壬唱片 CD 盒（曲库与歌单由后端下发，选曲时走 ResolveTrack 解析）
const cdPlayer = mountCdPlayer({
  audio: $("#player-audio"),
  cdRoot: $("#desk-cd-slot"),
  barRoot: $("#bar-music"),
  progressBar: $("#top-bar"),
  modal: $("#music-modal"),
  resolveTrack: (id, signal) => resolveTrackPlayback(id, signal),
  ensureLibrary: (opts) => ensureMusicLoaded(opts),
});
if (cachedMusicLibrary) {
  appliedMusicSig = payloadSignature(cachedMusicLibrary);
  cdPlayer.setLibrary(cachedMusicLibrary, { autoplay: false, deferResolve: true });
}

// 零跳变方舟相片叠（常驻可露希尔蓝紫主题，由后端 GalleryService 注入）
root.dataset.accent = "amiya";
const photoStack = mountPhotoStack($("#desk-photo-slot"), $("#photo-lightbox"));
if (cachedArtworks) {
  appliedArtworksSig = payloadSignature(cachedArtworks);
  photoStack.setPhotos(cachedArtworks, "暂无展示作品");
}

/** 渲染首页最新文章手账档案叠（仅需前 4 篇摘要及全站总数）。 */
function renderNotesCard(items, total, { emptyText = "暂无已发布文章" } = {}) {
  const latest = (items ?? []).slice(0, 4);
  const count = Number.isFinite(total) ? total : latest.length;
  const lastDate = latest[0]?.date ?? "";
  $("#desk-notes-slot").innerHTML = `<div class="notes-clip" aria-hidden="true"></div>
    <div class="notes-top-rail" aria-hidden="true"><i></i><i></i><i></i></div>
    <div class="notes-head">
      <div class="notes-head-title">
        <span class="notes-promo-tag">▲ HOT!</span>
        <h2 class="notes-promo-heading">最新文章！！</h2>
        <span class="notes-badge">PICK // ${String(count).padStart(2, "0")}</span>
      </div>
      <a class="notes-all" data-blog-link href="${escapeHtml(hrefFor("articles/"))}">全部 ${count} 篇 →</a>
    </div>
    ${latest.length ? `<ul class="notes-list">${latest.map((post, idx) => `<li>
      <a class="notes-item${idx === 0 ? " is-latest" : ""}" data-blog-link href="${escapeHtml(postHref(post.slug))}">
        <span class="notes-idx">${String(idx + 1).padStart(2, "0")}</span>
        <span class="notes-main">
          <span class="notes-row-top">
            <span class="notes-title">${escapeHtml(post.title)}</span>
            ${idx === 0 ? `<span class="notes-new-pill">NEW</span>` : ""}
            ${post.tags?.length ? `<span class="notes-mini-tags">${post.tags.map((t) => `<i>${escapeHtml(t)}</i>`).join("")}</span>` : ""}
          </span>
          ${post.description ? `<span class="notes-desc">${escapeHtml(post.description)}</span>` : ""}
        </span>
        <span class="notes-side">
          <time datetime="${escapeHtml(post.date)}">${escapeHtml(post.date)}</time>
          <span class="notes-arrow" aria-hidden="true">↗</span>
        </span>
      </a>
    </li>`).join("")}</ul>` : `<div class="desk-empty-card">${escapeHtml(emptyText)}</div>`}
    <div class="notes-foot">
      <span>DESK ARCHIVE${lastDate ? ` · UPDATED ${escapeHtml(lastDate)}` : ""}</span>
      <span>${String(count).padStart(2, "0")} ENTRIES</span>
    </div>`;
}
if (cachedPostsPage) {
  latestPosts = cachedPostsPage.posts;
  totalPostCount = cachedPostsPage.totalMatches;
  appliedPostsSig = payloadSignature({ posts: latestPosts, total: totalPostCount });
  renderNotesCard(latestPosts, totalPostCount);
} else {
  renderNotesCard([], 0, { emptyText: "正在加载最新文章…" });
}

/** 渲染拟物挂绳社媒账号与通讯频道链接板（简洁大字模式：Email 已迁至终端 Pod，原位替换为友链入口）。 */
const socialBoard = $("#desk-card-slot");
function renderSocialBoard(links = []) {
  socialBoard.innerHTML = `<div class="social-lanyard" aria-hidden="true"></div>
    <div class="social-stripe">
      <span class="social-stripe-id">COMMS // 0${links.length}</span>
      <span class="social-online"><i></i>ONLINE</span>
    </div>
    ${links.length ? `<ul class="social-list">${links.map((item) => {
      if (item.action === "copy") {
        return `<li>
          <button class="social-row is-tone-${escapeHtml(item.tone)}" type="button" data-copy-value="${escapeHtml(item.copyValue)}" data-copy-default="${escapeHtml(item.label)}" title="点击复制 ${escapeHtml(item.copyValue)}">
            <span class="social-ico" aria-hidden="true">${icon(item.icon)}</span>
            <span class="social-txt"><b data-copy-label>${escapeHtml(item.label)}</b></span>
            <span class="social-act" aria-hidden="true">⧉</span>
          </button>
        </li>`;
      }
      if (item.action === "route") {
        const targetHref = /^https?:\/\//i.test(item.href) ? item.href : hrefFor(item.href);
        return `<li>
          <a class="social-row is-route is-tone-${escapeHtml(item.tone)}" data-blog-link href="${escapeHtml(targetHref)}" title="进入左侧隐藏房间 · 罗德岛通行证">
            <span class="social-ico" aria-hidden="true">${icon(item.icon)}</span>
            <span class="social-txt"><b>${escapeHtml(item.label)}</b></span>
            <span class="social-act is-left-arrow" aria-hidden="true">←</span>
          </a>
        </li>`;
      }
      return `<li>
        <a class="social-row is-tone-${escapeHtml(item.tone)}" href="${escapeHtml(item.href)}" target="_blank" rel="noopener noreferrer" title="${escapeHtml(item.handle || item.label)}">
          <span class="social-ico" aria-hidden="true">${icon(item.icon)}</span>
          <span class="social-txt"><b>${escapeHtml(item.label)}</b></span>
          <span class="social-act" aria-hidden="true">↗</span>
        </a>
      </li>`;
    }).join("")}</ul>` : `<div class="desk-empty-card">暂无公开联系渠道</div>`}
    <div class="social-foot" aria-hidden="true">
      <span class="social-barcode"></span>
      <span class="social-code">LINK // OK</span>
    </div>`;
}
socialBoard.addEventListener("click", async (event) => {
  const btn = event.target.closest("[data-copy-value]");
  if (!btn) return;
  const val = btn.dataset.copyValue;
  const labelEl = btn.querySelector("[data-copy-label]");
  const actEl = btn.querySelector(".social-act");
  try {
    await navigator.clipboard?.writeText(val);
  } catch {
    /* 剪贴板权限不可用时静默回退 */
  }
  btn.classList.add("is-copied");
  if (labelEl) labelEl.textContent = "已复制";
  if (actEl) actEl.textContent = "✓";
  clearTimeout(btn._copyTimer);
  btn._copyTimer = setTimeout(() => {
    btn.classList.remove("is-copied");
    if (labelEl) labelEl.textContent = btn.dataset.copyDefault;
    if (actEl) actEl.textContent = "⧉";
  }, 1800);
});
renderSocialBoard(liveProfile.socialLinks);

// 桌面撕页日历卡（底部胶囊随最新文章发布日期自动更新）
const deskCalSlot = $("#desk-calendar-slot");
const deskCalCard = mountDeskCalendarCard(deskCalSlot, {
  onOpenCalendar: () => calendar.open(deskCalSlot),
});
if (latestPosts[0]?.date) {
  deskCalCard.setLatestPostDate(latestPosts[0].date);
}

// 站主近况便利贴（优先渲染本地快照，无缓存时给出轻量占位）
if (cachedDeskNote) {
  appliedDeskNoteSig = payloadSignature(cachedDeskNote);
  mountStickyNote($("#desk-sticky-slot"), cachedDeskNote);
} else {
  mountStickyNote($("#desk-sticky-slot"), { label: "NOW // 近况", items: ["正在读取近况…"], footer: "" });
}

// 24 周 GitHub 贡献热力图卡（优先渲染本地快照，无缓存时由 ActivityService.GetGithubActivity 渐进填充）
if (cachedGithubActivity !== undefined) {
  appliedGithubSig = payloadSignature(cachedGithubActivity);
  mountGithubCard($("#desk-github-slot"), cachedGithubActivity, liveProfile);
} else {
  mountGithubCard($("#desk-github-slot"), null, { ...liveProfile, statusText: "正在读取 GitHub 贡献快照…" });
}

// 阅览室与项目展板（均为按需异步加载）
const reader = mountReadingRoom({
  archiveRoot: $("#reading-archive"),
  readerRoot: $("#reading-article"),
  listPosts: (opts) => fetchPostsPage(opts),
  listTags: (signal) => fetchTags(signal),
  getPost: (slug, signal) => fetchPost(slug, signal),
  navigateSection(id) {
    const slug = reader.currentPost?.slug;
    if (!slug) return;
    navigate({ space: "articles", slug }, { fragment: id, animateSection: true });
  },
  onBackToDesk() {
    navigate({ space: "desk" });
  },
});

const projectsSpace = mountProjectsSpace(spaceEls.projects, {
  postHref,
  loadProjects: (status, signal) => fetchProjects(status, signal),
  loadTimeline: (signal) => fetchTimeline(signal),
  getFallbackRepoUrl: () => liveProfile.githubUrl,
});

const friendsSpace = mountFriendsSpace(spaceEls.friends, {
  getProfile: () => liveProfile,
  loadFriends: (signal) => fetchFriends(signal),
  loadOwnerPass: (signal) => fetchOwnerPass(signal),
  onBackToDesk() {
    navigate({ space: "desk" });
  },
});

const terminal = mountTerminal($("#desk-terminal-body"), {
  baseUrl: siteBase,
  profile: liveProfile,
  posts: latestPosts,
  loadPostSource: (slug) => fetchPostSource(slug),
  loadProjects: () => fetchProjects(""),
  postHref,
  openArticle(slug, opts) {
    navigate({ space: "articles", slug }, opts);
  },
  openProjects() {
    navigate({ space: "projects" });
  },
  openFriends() {
    navigate({ space: "friends" });
  },
  photoStack,
  toggleMode,
  cdPlayer,
});

// 可露希尔终端窗体 3D 鼠标微倾与分层视差
mountTerminalTilt($(".closure-window-wrap"));

// 动漫线索墙后景细绳连线层
mountClueBoard($("#desk-surface"), $("#desk-clue-strings"), $("#desk-clue-pins"));

// 可露希尔终端三键交互：− 休眠幕布 / □ FLIP 居中放大浮窗 / × 清屏兼重置
const termBodySlot = $("#desk-terminal-body");
const termSleepVeil = $("#term-sleep-veil");
const termModal = $("#terminal-modal");
const reduceMotion = matchMedia("(prefers-reduced-motion: reduce)");
let termSleeping = false;
let termModalAnim = null;

function setTerminalSleep(next) {
  termSleeping = Boolean(next);
  termCard.classList.toggle("is-sleeping", termSleeping);
  if (termSleepVeil) termSleepVeil.hidden = !termSleeping;
  if (!termSleeping && !termModal?.open) terminal.focus();
}

if (termModal) {
  termModal.innerHTML = `<div class="term-modal-shell" id="term-modal-shell">
    <header class="term-chrome closure-titlebar">
      <div class="closure-title-left">
        <img class="closure-win-icon" src="${closureIcon}" alt="" aria-hidden="true">
        <span class="closure-win-brand">CLOSURE</span>
        <span class="closure-win-sep" aria-hidden="true">//</span>
        <span class="term-title" id="term-modal-title">${escapeHtml(liveProfile.username)}@${escapeHtml(liveProfile.hostname)}</span>
        <span class="tm-focus-badge">FOCUS</span>
      </div>
      <div class="closure-win-right">
        <div class="closure-win-btns">
          <button class="cw-btn is-min" type="button" data-tm-close title="收起回书桌 (Esc)" aria-label="收起回书桌">−</button>
          <button class="cw-btn is-max" type="button" data-tm-clear title="清屏（空屏再点恢复欢迎页）" aria-label="清空或重置终端">CLR</button>
          <button class="cw-btn is-close" type="button" data-tm-close title="关闭浮窗" aria-label="关闭终端浮窗">×</button>
        </div>
      </div>
    </header>
    <div class="closure-subbar" aria-hidden="true">
      <span class="closure-arrows">◂ ▸ ◉</span>
      <span class="closure-path" id="term-modal-path">~${escapeHtml(liveProfile.home)}</span>
      <span class="closure-freq">ESC / ⌘K 关闭浮窗</span>
    </div>
    <div class="term-modal-body" id="term-modal-body"></div>
  </div>`;
}

const termModalBody = termModal?.querySelector("#term-modal-body");

/** 将实时 Profile 同步到顶栏品牌、文档标题、两个终端标题栏、社交板和项目兜底链接。 */
function applyLiveProfile(profile) {
  liveProfile = profile;
  const brandSpan = $("#brand-home span");
  if (brandSpan) brandSpan.textContent = profile.siteName;
  const termHost = `${profile.username}@${profile.hostname}`;
  const termHomePath = `~${profile.home}`;
  const deskTitle = $("#desk-terminal .term-title");
  const deskPath = $("#desk-terminal .closure-path");
  const modalTitle = $("#term-modal-title");
  const modalPath = $("#term-modal-path");
  if (deskTitle) deskTitle.textContent = termHost;
  if (deskPath) deskPath.textContent = termHomePath;
  if (modalTitle) modalTitle.textContent = termHost;
  if (modalPath) modalPath.textContent = termHomePath;

  renderSocialBoard(profile.socialLinks);
  terminal.setProfile(profile, { replayWelcome: true });
  projectsSpace.refreshFallbackLinks();
  friendsSpace.refreshProfile();
  document.title = pageTitle(currentRoute, reader.currentPost, liveProfile);
}

if (cachedProfile) {
  appliedProfileSig = payloadSignature(cachedProfile);
  applyLiveProfile(cachedProfile);
}

function returnShellToDesk() {
  if (terminal.shell && terminal.shell.parentElement !== termBodySlot) {
    termBodySlot.append(terminal.shell);
  }
  termCard.classList.remove("is-popped-out");
}

function openTerminalModal(originEl = null) {
  if (!termModal || termModal.open || !termModalBody) return;
  calendar.close();
  cdPlayer.closeModal?.();
  ensureTerminalPosts();
  if (termSleeping) setTerminalSleep(false);
  termModalBody.append(terminal.shell);
  termCard.classList.add("is-popped-out");
  termModal.showModal();

  const shellEl = termModal.querySelector("#term-modal-shell");
  if (!reduceMotion.matches && shellEl && typeof shellEl.animate === "function") {
    termModalAnim?.cancel();
    const sourceEl = originEl ?? (activeSpace === "desk" ? termCard : $("#bar-cmd-k"));
    const from = sourceEl?.getBoundingClientRect();
    const to = shellEl.getBoundingClientRect();
    const hasOrigin = from && from.width > 0 && from.height > 0 && to.width > 0;
    const dx = hasOrigin ? (from.left + from.width / 2) - (to.left + to.width / 2) : 0;
    const dy = hasOrigin ? (from.top + from.height / 2) - (to.top + to.height / 2) : -18;
    const sx = hasOrigin ? Math.max(0.28, Math.min(0.76, from.width / to.width)) : 0.9;
    termModalAnim = shellEl.animate(
      [
        { opacity: 0.15, transform: `translate3d(${dx.toFixed(1)}px, ${dy.toFixed(1)}px, 0) scale(${sx.toFixed(3)})` },
        { opacity: 1, transform: "translate3d(0, 0, 0) scale(1)" },
      ],
      { duration: 320, easing: "cubic-bezier(.22, 1, .36, 1)" },
    );
  }
  terminal.focus();
}

function closeTerminalModal() {
  if (!termModal?.open) return;
  termModalAnim?.cancel();
  termModal.close();
}

termModal?.addEventListener("close", returnShellToDesk);
termModal?.addEventListener("click", (event) => {
  if (event.target === termModal || event.target.closest("[data-tm-close]")) {
    closeTerminalModal();
    return;
  }
  if (event.target.closest("[data-tm-clear]")) {
    terminal.clearOrReset();
  }
});

$("#term-min-btn")?.addEventListener("click", () => {
  if (termModal?.open) closeTerminalModal();
  setTerminalSleep(!termSleeping);
});
termSleepVeil?.addEventListener("click", () => setTerminalSleep(false));
$("#term-max-btn")?.addEventListener("click", () => {
  if (termModal?.open) closeTerminalModal();
  else openTerminalModal();
});
$("#term-clear-btn")?.addEventListener("click", () => {
  if (termSleeping) setTerminalSleep(false);
  terminal.clearOrReset();
});

const navSlider = $("#nav-slider");
function syncNavSlider(instant = false) {
  const activeBtn = navButtons.find((b) => b.dataset.spaceNav === activeSpace);
  if (!navSlider) return;
  if (!activeBtn) {
    navSlider.style.opacity = "0";
    return;
  }
  if (instant) navSlider.style.transition = "none";
  navSlider.style.width = `${activeBtn.offsetWidth}px`;
  navSlider.style.transform = `translate3d(${activeBtn.offsetLeft}px, 0, 0)`;
  navSlider.style.opacity = "1";
  if (instant) {
    navSlider.getBoundingClientRect();
    navSlider.style.removeProperty("transition");
  }
}
window.addEventListener("resize", () => syncNavSlider(true));
const spaceNavEl = $("#space-nav");
if (spaceNavEl && typeof ResizeObserver === "function") {
  new ResizeObserver(() => syncNavSlider(true)).observe(spaceNavEl);
}
document.fonts?.ready?.then(() => syncNavSlider(true));

async function commitSpace(spaceId, route, { snapshot, fragment = "", animateSection = false, instantNav = false } = {}) {
  const reqId = ++activeRouteSeq;
  activeSpace = spaceId in spaceEls ? spaceId : "desk";
  currentRoute = route;
  delete root.dataset.bootSpace;
  for (const [id, el] of Object.entries(spaceEls)) {
    const isOn = id === activeSpace;
    el.classList.toggle("is-active", isOn);
    el.inert = !isOn;
  }
  for (const btn of navButtons) {
    btn.setAttribute("aria-current", btn.dataset.spaceNav === activeSpace ? "page" : "false");
  }
  syncNavSlider(instantNav);
  closureGuide?.syncSpace(activeSpace);

  let post = null;
  if (activeSpace === "desk") {
    ensureDeskHydrated();
    cdPlayer.ensurePreview?.();
  } else if (activeSpace === "friends") {
    await friendsSpace.ensureLoaded();
    if (reqId !== activeRouteSeq) return false;
  } else if (activeSpace === "articles") {
    post = await reader.show(route.slug);
    if (reqId !== activeRouteSeq) return false;
    if (snapshot?.reader) reader.restore(snapshot.reader);
    reader.jumpToFragment(fragment, animateSection);
  } else if (activeSpace === "projects") {
    await projectsSpace.ensureLoaded();
    if (reqId !== activeRouteSeq) return false;
  }
  document.title = pageTitle(route, post, liveProfile);
  return true;
}

function displayRoute(route, opts = {}) {
  calendar.close();
  closeTerminalModal();
  const targetSpace = route.space in spaceEls ? route.space : "desk";
  const fromSpace = activeSpace;
  const shouldShutter = fromSpace !== null && fromSpace !== targetSpace && !opts.instant;

  if (shouldShutter) {
    spaceTransition.run(fromSpace, targetSpace, () => {
      commitSpace(targetSpace, route, opts).catch((err) => {
        if (!isAbortError(err)) console.warn("路由内容加载失败", err);
      });
      const targetEl = spaceEls[targetSpace];
      clearTimeout(revealTimer);
      for (const el of Object.values(spaceEls)) el.classList.remove("is-revealing");
      targetEl.classList.add("is-revealing");
      revealTimer = setTimeout(() => targetEl.classList.remove("is-revealing"), 720);
    });
    return Promise.resolve(true);
  }
  return commitSpace(targetSpace, route, { ...opts, instantNav: opts.instant });
}

const navigate = connectNavigation({
  base: siteBase,
  capture: () => ({ reader: reader.capture() }),
  display: displayRoute,
});

function goSpace(spaceId) {
  if (spaceId === activeSpace) return;
  if (spaceId === "friends") {
    navigate({ space: "friends" });
  } else if (spaceId === "articles") {
    navigate({ space: "articles", slug: reader.currentSlug || reader.firstSlug || latestPosts[0]?.slug });
  } else if (spaceId === "projects") {
    navigate({ space: "projects" });
  } else {
    navigate({ space: "desk" });
  }
}

// 右下角放大版可露希尔向导与三空间切换按钮
closureGuide = mountClosureGuide(closureGuideEl, { onNavigateSpace: goSpace });

let corePromise = null;
let deskHydratePromise = null;
let postsHydrated = false;

/** 加载全站公共资料（顶栏品牌、终端提示符与项目兜底链接），所有直达路由均需执行一次。 */
function hydrateCore() {
  if (!corePromise) {
    corePromise = fetchSiteProfile().then(
      (profile) => {
        const sig = payloadSignature(profile);
        if (sig !== appliedProfileSig) {
          appliedProfileSig = sig;
          applyLiveProfile(profile);
        }
        return true;
      },
      () => {
        if (!appliedProfileSig) terminal.startWelcome();
        return false;
      },
    );
  }
  return corePromise;
}

/** 同步文章摘要到书桌最新文章卡与终端索引（与阅览室共享同一份客户端分页缓存，避免重复请求）。 */
function ensureTerminalPosts() {
  if (postsHydrated) return Promise.resolve(true);
  postsHydrated = true;
  return fetchPostsPage({ pageSize: 30 }).then(
    (firstPage) => {
      latestPosts = firstPage.posts;
      totalPostCount = firstPage.totalMatches;
      const sig = payloadSignature({ posts: latestPosts, total: totalPostCount });
      if (sig !== appliedPostsSig) {
        appliedPostsSig = sig;
        renderNotesCard(latestPosts, totalPostCount);
        deskCalCard.setLatestPostDate(latestPosts[0]?.date ?? null);
        terminal.setPosts(latestPosts);
      }
      // 若文章超过首页分页上限，仅从 nextPageToken 续拉后续页，避免重复请求第 1 页。
      if (firstPage.nextPageToken) {
        fetchAllPosts({ initialPage: firstPage }).then((all) => {
          if (all.length) terminal.setPosts(all);
        }).catch(() => {});
      }
      return true;
    },
    () => {
      postsHydrated = false;
      if (!appliedPostsSig) {
        renderNotesCard([], 0, { emptyText: "文章列表暂时不可用" });
        deskCalCard.setLatestPostDate(null);
      }
      return false;
    },
  );
}

/** 按需并行渐进加载全部书桌卡片数据：每张卡片在各自接口返回后独立更新，不互相阻塞首屏。 */
function ensureDeskHydrated() {
  if (deskHydratePromise) return deskHydratePromise;
  deskHydratePromise = (async () => {
    const profileTask = hydrateCore();
    const postsTask = ensureTerminalPosts();

    const noteTask = fetchDeskNote().then(
      (note) => {
        const sig = payloadSignature(note);
        if (sig !== appliedDeskNoteSig) {
          appliedDeskNoteSig = sig;
          mountStickyNote($("#desk-sticky-slot"), note);
        }
        return true;
      },
      () => {
        if (!appliedDeskNoteSig) {
          mountStickyNote($("#desk-sticky-slot"), { label: "NOW // 近况", items: ["暂未能获取近况"], footer: "" });
        }
        return false;
      },
    );

    const artworksTask = fetchArtworks().then(
      (artworks) => {
        const sig = payloadSignature(artworks);
        if (sig !== appliedArtworksSig) {
          appliedArtworksSig = sig;
          photoStack.setPhotos(artworks, "暂无展示作品");
        }
        return true;
      },
      () => {
        if (!appliedArtworksSig) {
          photoStack.setPhotos([], "图库暂时不可用");
        }
        return false;
      },
    );

    const musicTask = ensureMusicLoaded();

    const githubTask = fetchGithubActivity().then(
      (activity) => {
        const sig = payloadSignature(activity);
        if (sig !== appliedGithubSig) {
          appliedGithubSig = sig;
          mountGithubCard($("#desk-github-slot"), activity, liveProfile);
        }
        return true;
      },
      () => {
        if (!appliedGithubSig) {
          mountGithubCard($("#desk-github-slot"), null, { ...liveProfile, statusText: "GitHub 贡献数据暂时不可用" });
        }
        return false;
      },
    );

    const [profileOk, postsOk] = await Promise.all([
      profileTask,
      postsTask,
      noteTask,
      artworksTask,
      musicTask,
      githubTask,
    ]);

    return profileOk || postsOk;
  })();
  return deskHydratePromise;
}

function dismissStaticPage() {
  $("#static-page")?.remove();
  document.body.classList.remove("has-static-page");
}

function restoreStaticPage() {
  if (!$("#static-page")) return;
  delete root.dataset.js;
  delete root.dataset.bootSpace;
}

// 启动初始路由接管：启用 JS 时首帧已直接显示应用壳，接口完成后清理静态节点；仅在彻底故障时回退静态页。
const initialRoute = readRoute(location.pathname, siteBase.pathname) ?? { space: "desk" };
const hasDeskCache = Boolean(
  cachedProfile || cachedPostsPage || cachedDeskNote || cachedArtworks || cachedMusicLibrary || cachedGithubActivity,
);
hydrateCore();
(async () => {
  try {
    if (initialRoute.space === "desk") {
      const deskReady = ensureDeskHydrated();
      await displayRoute(initialRoute, { fragment: location.hash, instant: true });
      const ok = await deskReady;
      if (ok || hasDeskCache || !$("#static-page")) dismissStaticPage();
      else restoreStaticPage();
    } else {
      const ok = await displayRoute(initialRoute, { fragment: location.hash, instant: true });
      if (ok || !$("#static-page")) dismissStaticPage();
      else restoreStaticPage();
    }
  } catch (err) {
    if (!isAbortError(err)) {
      console.warn("初始路由接管失败，保留静态首屏", err);
      restoreStaticPage();
    }
  }
})();

// 顶栏导航与文章链接拦截
for (const btn of navButtons) {
  btn.addEventListener("click", () => goSpace(btn.dataset.spaceNav));
}
$("#brand-home").addEventListener("click", () => goSpace("desk"));

document.addEventListener("click", (event) => {
  const link = event.target.closest("a[data-blog-link]");
  if (!link || event.defaultPrevented || event.button !== 0
      || event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return;
  const url = new URL(link.href);
  if (url.origin !== siteBase.origin) return;
  const route = readRoute(url.pathname, siteBase.pathname);
  if (!route) return;
  event.preventDefault();
  navigate(route, { origin: link, fragment: url.hash });
});

// 快捷键：⌘K / Ctrl+K 在任意空间直接唤出或收起居中终端浮窗（不打断阅读与浏览进度）
function toggleTerminalPalette(originEl = null) {
  if (termModal?.open) closeTerminalModal();
  else openTerminalModal(originEl);
}
const cmdKBtn = $("#bar-cmd-k");
cmdKBtn.addEventListener("click", () => toggleTerminalPalette(cmdKBtn));

function isEditableTarget(target) {
  if (!(target instanceof Element)) return false;
  return Boolean(target.closest('input, textarea, select, [contenteditable=""], [contenteditable="true"], [contenteditable="plaintext-only"]'));
}

document.addEventListener("keydown", (event) => {
  if (event.defaultPrevented || event.isComposing || $("#photo-lightbox").open) return;
  if ((event.metaKey || event.ctrlKey) && !event.altKey && !event.shiftKey && event.code === "KeyK") {
    event.preventDefault();
    toggleTerminalPalette(activeSpace === "desk" ? termCard : cmdKBtn);
  } else if (event.key === "Escape" && calendar.isOpen) {
    calendar.close();
    event.preventDefault();
  } else if (
    event.key === "/"
    && !event.metaKey && !event.ctrlKey && !event.altKey
    && activeSpace === "articles"
    && !document.querySelector("dialog[open]")
    && !isEditableTarget(event.target)
  ) {
    event.preventDefault();
    reader.focusSearch();
  }
});
