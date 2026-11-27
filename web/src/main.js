import closureIcon from "./assets/closure/closure-icon.webp";
import { deskNote, profile, socialLinks } from "./profile.js";
import { hrefFor, postHref, posts, siteBase } from "./blog/content.ts";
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
import { buildGithubSnapshot, mountGithubCard } from "./desk/github-card.js";
import { mountPhotoStack } from "./desk/photo-stack.js";
import { mountStickyNote } from "./desk/sticky-note.js";
import { mountTerminalTilt } from "./desk/terminal-tilt.js";
import { createSpaceTransition } from "./desk/transition.js";
import { projects } from "./projects/data.js";
import { mountProjectsSpace } from "./projects/view.js";
import { icon } from "./shared/icons.js";
import { readSetting, writeSetting } from "./shared/settings.js";
import { mountTerminal } from "./terminal/view.js";

const $ = (sel, root = document) => root.querySelector(sel);
const root = document.documentElement;
const spaceEls = {
  desk: $("#space-desk"),
  articles: $("#space-articles"),
  projects: $("#space-projects"),
};
const navButtons = [...document.querySelectorAll("[data-space-nav]")];
const modeBtn = $("#mode-toggle");
const termCard = $("#desk-terminal");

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

// 可露希尔风互动粒子书桌背景
mountDeskCanvas($("#desk-canvas"), $("#desk-surface"));

let closureGuide;
let revealTimer = null;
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

// 顶栏时钟与居中放大手账月历弹窗（标记文章发布日期）
const calendar = mountClockCalendar($("#clock-trigger"), $("#calendar-modal"), { posts, postHref });

// 拟物塞壬唱片 CD 盒（默认随机播放塞壬唱片、静默预加载封面 + 居中放大浮窗歌单）
const cdPlayer = mountCdPlayer({
  audio: $("#player-audio"),
  cdRoot: $("#desk-cd-slot"),
  barRoot: $("#bar-music"),
  progressBar: $("#top-bar"),
  modal: $("#music-modal"),
});

// 零跳变方舟相片叠（常驻可露希尔蓝紫主题，切换相片不改全站配色）
root.dataset.accent = "amiya";
const photoStack = mountPhotoStack($("#desk-photo-slot"), $("#photo-lightbox"));

// 书桌最新文章手账档案叠（可露希尔促销推荐氛围 + 端正叠纸 + 摘要预览）
function renderNotesCard() {
  const latest = posts.slice(0, 4);
  const lastDate = latest[0]?.date ?? "";
  $("#desk-notes-slot").innerHTML = `<div class="notes-clip" aria-hidden="true"></div>
    <div class="notes-top-rail" aria-hidden="true"><i></i><i></i><i></i></div>
    <div class="notes-head">
      <div class="notes-head-title">
        <span class="notes-promo-tag">▲ HOT!</span>
        <h2 class="notes-promo-heading">最新文章！！</h2>
        <span class="notes-badge">PICK // ${String(posts.length).padStart(2, "0")}</span>
      </div>
      <a class="notes-all" data-blog-link href="${escapeHtml(hrefFor("articles/"))}">全部 ${posts.length} 篇 →</a>
    </div>
    <ul class="notes-list">${latest.map((post, idx) => `<li>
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
          <time datetime="${post.date}">${post.date}</time>
          <span class="notes-arrow" aria-hidden="true">↗</span>
        </span>
      </a>
    </li>`).join("")}</ul>
    <div class="notes-foot">
      <span>DESK ARCHIVE${lastDate ? ` · UPDATED ${escapeHtml(lastDate)}` : ""}</span>
      <span>${String(posts.length).padStart(2, "0")} ENTRIES</span>
    </div>`;
}
renderNotesCard();

// 拟物挂绳社媒账号与通讯频道链接板（精简冗余署名行，留出充裕呼吸感）
function renderSocialBoard() {
  const board = $("#desk-card-slot");
  board.innerHTML = `<div class="social-lanyard" aria-hidden="true"></div>
    <div class="social-stripe">
      <span class="social-stripe-id">COMMS // 0${socialLinks.length}</span>
      <span class="social-online"><i></i>ONLINE</span>
    </div>
    <ul class="social-list">${socialLinks.map((item) => {
      if (item.action === "copy") {
        return `<li>
          <button class="social-row is-tone-${escapeHtml(item.tone)}" type="button" data-copy-value="${escapeHtml(item.copyValue)}" data-copy-default="${escapeHtml(item.handle)}" title="点击复制 ${escapeHtml(item.copyValue)}">
            <span class="social-ico" aria-hidden="true">${icon(item.icon)}</span>
            <span class="social-txt">
              <b>${escapeHtml(item.label)}</b>
              <em data-copy-label>${escapeHtml(item.handle)}</em>
            </span>
            <span class="social-act" aria-hidden="true">⧉</span>
          </button>
        </li>`;
      }
      return `<li>
        <a class="social-row is-tone-${escapeHtml(item.tone)}" href="${escapeHtml(item.href)}" target="_blank" rel="noopener noreferrer">
          <span class="social-ico" aria-hidden="true">${icon(item.icon)}</span>
          <span class="social-txt">
            <b>${escapeHtml(item.label)}</b>
            <em>${escapeHtml(item.handle)}</em>
          </span>
          <span class="social-act" aria-hidden="true">↗</span>
        </a>
      </li>`;
    }).join("")}</ul>
    <div class="social-foot" aria-hidden="true">
      <span class="social-barcode"></span>
      <span class="social-code">LINK // OK</span>
    </div>`;

  board.addEventListener("click", async (event) => {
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
    if (labelEl) labelEl.textContent = "已复制到剪贴板";
    if (actEl) actEl.textContent = "✓";
    clearTimeout(btn._copyTimer);
    btn._copyTimer = setTimeout(() => {
      btn.classList.remove("is-copied");
      if (labelEl) labelEl.textContent = btn.dataset.copyDefault;
      if (actEl) actEl.textContent = "⧉";
    }, 1800);
  });
}
renderSocialBoard();

// 站主「Now / 近况」纸质便利贴
mountStickyNote($("#desk-sticky-slot"), deskNote);

// 桌面撕页日历卡（含农历、本周微日历条与文章标记，点击放大弹出完整月历）+ 24 周 GitHub 热力图
const deskCalSlot = $("#desk-calendar-slot");
mountDeskCalendarCard(deskCalSlot, {
  posts,
  onOpenCalendar: () => calendar.open(deskCalSlot),
});
mountGithubCard($("#desk-github-slot"), buildGithubSnapshot({
  username: profile.github,
  profileUrl: profile.githubUrl,
  weeksCount: 24,
}));

// 阅览室、项目 LAB 与交互终端
let activeSpace = null;

const reader = mountReadingRoom({
  archiveRoot: $("#reading-archive"),
  readerRoot: $("#reading-article"),
  navigateSection(id) {
    const slug = reader.currentPost?.slug;
    if (!slug) return;
    navigate({ space: "articles", slug }, { fragment: id, animateSection: true });
  },
  onBackToDesk() {
    navigate({ space: "desk" });
  },
});

mountProjectsSpace(spaceEls.projects, {
  posts,
  postHref,
  onBackToDesk() {
    navigate({ space: "desk" });
  },
});

const terminal = mountTerminal($("#desk-terminal-body"), {
  baseUrl: siteBase,
  posts,
  projects,
  postHref,
  openArticle(slug, opts) {
    navigate({ space: "articles", slug }, opts);
  },
  openProjects() {
    navigate({ space: "projects" });
  },
  photoStack,
  toggleMode,
  cdPlayer,
});

// 可露希尔终端窗体 3D 鼠标微倾与分层视差
mountTerminalTilt($(".closure-window-wrap"));

// 动漫线索墙后景细绳连线层
mountClueBoard($("#desk-surface"), $("#desk-clue-strings"), $("#desk-clue-pins"));

// 可露希尔终端三键交互（绝不改变桌面尺寸）：− 休眠幕布 / □ FLIP 居中放大浮窗 / × 清屏兼重置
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
        <span class="term-title">felix@frozenf1sh.top</span>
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
      <span class="closure-path">~/home/felix</span>
      <span class="closure-freq">ESC / ⌘K 关闭浮窗</span>
    </div>
    <div class="term-modal-body" id="term-modal-body"></div>
  </div>`;
}

const termModalBody = termModal?.querySelector("#term-modal-body");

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
  const activeBtn = navButtons.find((b) => b.dataset.spaceNav === activeSpace) ?? navButtons[0];
  if (!navSlider || !activeBtn) return;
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

function commitSpace(spaceId, route, { snapshot, fragment = "", animateSection = false, instantNav = false } = {}) {
  activeSpace = spaceId in spaceEls ? spaceId : "desk";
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
  if (activeSpace === "articles") {
    post = reader.show(route.slug);
    if (snapshot?.reader) reader.restore(snapshot.reader);
    reader.jumpToFragment(fragment, animateSection);
  }
  document.title = pageTitle(route, post);
}

function displayRoute(route, opts = {}) {
  calendar.close();
  closeTerminalModal();
  const targetSpace = route.space in spaceEls ? route.space : "desk";
  const fromSpace = activeSpace;
  const shouldShutter = fromSpace !== null && fromSpace !== targetSpace && !opts.instant;

  if (shouldShutter) {
    spaceTransition.run(fromSpace, targetSpace, () => {
      commitSpace(targetSpace, route, opts);
      const targetEl = spaceEls[targetSpace];
      clearTimeout(revealTimer);
      for (const el of Object.values(spaceEls)) el.classList.remove("is-revealing");
      targetEl.classList.add("is-revealing");
      revealTimer = setTimeout(() => targetEl.classList.remove("is-revealing"), 720);
    });
  } else {
    commitSpace(targetSpace, route, { ...opts, instantNav: opts.instant });
  }
}

const navigate = connectNavigation({
  base: siteBase,
  capture: () => ({ reader: reader.capture() }),
  display: displayRoute,
});

function goSpace(spaceId) {
  if (spaceId === activeSpace) return;
  if (spaceId === "articles") {
    navigate({ space: "articles", slug: reader.currentSlug || posts[0]?.slug });
  } else if (spaceId === "projects") {
    navigate({ space: "projects" });
  } else {
    navigate({ space: "desk" });
  }
}

// 右下角放大版可露希尔向导与三空间切换按钮
closureGuide = mountClosureGuide(closureGuideEl, { onNavigateSpace: goSpace });

const initialRoute = readRoute(location.pathname, siteBase.pathname) ?? { space: "desk" };
displayRoute(initialRoute, { fragment: location.hash, instant: true });
$("#static-page")?.remove();
document.body.classList.remove("has-static-page");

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

document.addEventListener("keydown", (event) => {
  if (event.defaultPrevented || event.isComposing || $("#photo-lightbox").open) return;
  if ((event.metaKey || event.ctrlKey) && !event.altKey && !event.shiftKey && event.code === "KeyK") {
    event.preventDefault();
    toggleTerminalPalette(activeSpace === "desk" ? termCard : cmdKBtn);
  } else if (event.key === "Escape" && calendar.isOpen) {
    calendar.close();
    event.preventDefault();
  }
});
