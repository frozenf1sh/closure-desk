/**
 * Closure Desk 公共站装配根（Composition Root）：
 * - 组装各领域 API 数据源、四个空间视图、顶栏控件与全局路由；
 * - 首屏优先用本地 SWR 快照秒开，随后按需并行水合各模块并在彻底故障时优雅回退 Go SSR 静态页。
 */
import closureIcon from "../../assets/closure/closure-icon.webp";
import { fetchGithubActivity, peekGithubActivity } from "../../domains/activity/api.ts";
import { fetchFriends, fetchOwnerPass } from "../../domains/friends/api.ts";
import { fetchArtworks, peekArtworks } from "../../domains/gallery/api.ts";
import { fetchMusicLibrary, peekMusicLibrary, resolveTrackPlayback } from "../../domains/music/api.ts";
import { fetchProjects, fetchTimeline } from "../../domains/portfolio/api.ts";
import {
  fetchAllPosts,
  fetchPost,
  fetchPostsPage,
  fetchPostSource,
  fetchTags,
  peekPostsPage,
} from "../../domains/publishing/api.ts";
import { pageTitle } from "../../domains/publishing/markup.js";
import { postHref, readRoute } from "../../domains/publishing/routes.ts";
import { fetchDeskNote, fetchSiteProfile, peekDeskNote, peekSiteProfile } from "../../domains/site/api.ts";
import { profile as fallbackProfile, socialLinks as fallbackSocialLinks } from "../../domains/site/fallback-profile.js";
import { isAbortError } from "../../shared/api/rpc-helpers.ts";
import { readSetting, writeSetting } from "../../shared/dom/settings.ts";
import { mountTerminalTilt } from "../../shared/effects/card-tilt.js";
import { mountDeskCanvas } from "../../shared/effects/particle-canvas.js";
import { hrefFor, siteBase } from "../../shared/url/base.ts";
import { mountClockCalendar } from "../spaces/desk/calendar.js";
import { mountDeskCalendarCard } from "../spaces/desk/calendar-card.js";
import { mountCdPlayer } from "../spaces/desk/cd-player.js";
import { mountClosureGuide } from "../spaces/desk/closure-guide.js";
import { mountClueBoard } from "../spaces/desk/clue-board.js";
import { mountGithubCard } from "../spaces/desk/github-card.js";
import { mountNotesCard } from "../spaces/desk/notes-card.js";
import { mountPhotoStack } from "../spaces/desk/photo-stack.js";
import { mountSocialBoard } from "../spaces/desk/social-board.js";
import { mountStickyNote } from "../spaces/desk/sticky-note.js";
import { mountTerminalWindowControls } from "../spaces/desk/terminal-modal.js";
import { createSpaceTransition } from "../spaces/desk/transition.js";
import { mountFriendsSpace } from "../spaces/friends/view.js";
import { mountProjectsSpace } from "../spaces/projects/view.js";
import { connectNavigation } from "../spaces/reader/navigation.js";
import { mountReadingRoom } from "../spaces/reader/reader.js";
import { mountTerminal } from "../terminal/view.js";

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
const cmdKBtn = $("#bar-cmd-k");

// 固定 favicon 为绝对 URL，避免 SPA pushState 改变路径深度后浏览器按相对路径反复抓取错误图标。
const faviconLink = document.querySelector('link[rel="icon"]');
if (faviconLink) {
  const rawHref = faviconLink.getAttribute("href") || "";
  if (rawHref && !/^(?:[a-z]+:|\/)/i.test(rawHref)) {
    faviconLink.setAttribute("href", new URL(rawHref, siteBase).href);
  }
}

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
    annotations: { about: fallbackProfile.about || "" },
    status: fallbackProfile.pod?.status || "Running",
  },
  socialLinks: fallbackSocialLinks,
};

mountDeskCanvas($("#desk-canvas"), $("#desk-surface"));

let closureGuide;
let revealTimer = null;
let activeSpace = null;
let currentRoute = { space: "desk" };
let activeRouteSeq = 0;
let latestPosts = [];
let totalPostCount = 0;
const closureGuideEl = $("#closure-guide");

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

root.dataset.accent = "amiya";
const photoStack = mountPhotoStack($("#desk-photo-slot"), $("#photo-lightbox"));
if (cachedArtworks) {
  appliedArtworksSig = payloadSignature(cachedArtworks);
  photoStack.setPhotos(cachedArtworks, "暂无展示作品");
}

const notesCard = mountNotesCard($("#desk-notes-slot"), { hrefFor, postHref });
if (cachedPostsPage) {
  latestPosts = cachedPostsPage.posts;
  totalPostCount = cachedPostsPage.totalMatches;
  appliedPostsSig = payloadSignature({ posts: latestPosts, total: totalPostCount });
  notesCard.render(latestPosts, totalPostCount);
} else {
  notesCard.render([], 0, { emptyText: "正在加载最新文章…" });
}

const socialBoard = mountSocialBoard($("#desk-card-slot"), { hrefFor });
socialBoard.render(liveProfile.socialLinks);

const deskCalSlot = $("#desk-calendar-slot");
const deskCalCard = mountDeskCalendarCard(deskCalSlot, {
  onOpenCalendar: () => calendar.open(deskCalSlot),
});
if (latestPosts[0]?.date) {
  deskCalCard.setLatestPostDate(latestPosts[0].date);
}

if (cachedDeskNote) {
  appliedDeskNoteSig = payloadSignature(cachedDeskNote);
  mountStickyNote($("#desk-sticky-slot"), cachedDeskNote);
} else {
  mountStickyNote($("#desk-sticky-slot"), { label: "NOW // 近况", items: ["正在读取近况…"], footer: "" });
}

if (cachedGithubActivity !== undefined) {
  appliedGithubSig = payloadSignature(cachedGithubActivity);
  mountGithubCard($("#desk-github-slot"), cachedGithubActivity, liveProfile);
} else {
  mountGithubCard($("#desk-github-slot"), null, { ...liveProfile, statusText: "正在读取 GitHub 贡献快照…" });
}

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

mountTerminalTilt($(".closure-window-wrap"));
mountClueBoard($("#desk-surface"), $("#desk-clue-strings"), $("#desk-clue-pins"));

const termWindow = mountTerminalWindowControls({
  termCard,
  termBodySlot: $("#desk-terminal-body"),
  termSleepVeil: $("#term-sleep-veil"),
  termModal: $("#terminal-modal"),
  minBtn: $("#term-min-btn"),
  maxBtn: $("#term-max-btn"),
  clearBtn: $("#term-clear-btn"),
  cmdKBtn,
  terminal,
  initialProfile: liveProfile,
  getActiveSpace: () => activeSpace,
  onBeforeOpenModal() {
    calendar.close();
    cdPlayer.closeModal?.();
    ensureTerminalPosts();
  },
});

function applyLiveProfile(profile) {
  liveProfile = profile;
  const brandSpan = $("#brand-home span");
  if (brandSpan) brandSpan.textContent = profile.siteName;
  termWindow.syncProfileHeader(profile);
  socialBoard.render(profile.socialLinks);
  terminal.setProfile(profile, { replayWelcome: true });
  projectsSpace.refreshFallbackLinks();
  friendsSpace.refreshProfile();
  document.title = pageTitle(currentRoute, reader.currentPost, liveProfile);
}

if (cachedProfile) {
  appliedProfileSig = payloadSignature(cachedProfile);
  applyLiveProfile(cachedProfile);
}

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
  termWindow.closeModal();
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

closureGuide = mountClosureGuide(closureGuideEl, { onNavigateSpace: goSpace });

let corePromise = null;
let deskHydratePromise = null;
let postsHydrated = false;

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
        notesCard.render(latestPosts, totalPostCount);
        deskCalCard.setLatestPostDate(latestPosts[0]?.date ?? null);
        terminal.setPosts(latestPosts);
      }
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
        notesCard.render([], 0, { emptyText: "文章列表暂时不可用" });
        deskCalCard.setLatestPostDate(null);
      }
      return false;
    },
  );
}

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

cmdKBtn.addEventListener("click", () => termWindow.togglePalette(cmdKBtn));

function isEditableTarget(target) {
  if (!(target instanceof Element)) return false;
  return Boolean(target.closest('input, textarea, select, [contenteditable=""], [contenteditable="true"], [contenteditable="plaintext-only"]'));
}

document.addEventListener("keydown", (event) => {
  if (event.defaultPrevented || event.isComposing || $("#photo-lightbox").open) return;
  if ((event.metaKey || event.ctrlKey) && !event.altKey && !event.shiftKey && event.code === "KeyK") {
    event.preventDefault();
    termWindow.togglePalette(activeSpace === "desk" ? termCard : cmdKBtn);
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
