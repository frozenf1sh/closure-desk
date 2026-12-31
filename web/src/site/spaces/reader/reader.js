import { articleMarkup, postStats } from "../../../domains/publishing/markup.js";
import { renderMathInElement } from "../../../domains/publishing/math.ts";
import { postHref } from "../../../domains/publishing/routes.ts";
import { isAbortError } from "../../../shared/api/rpc-helpers.ts";
import { escapeHtml } from "../../../shared/dom/html.ts";
import { icon } from "../../../shared/dom/icons.ts";
import { readSetting, writeSetting } from "../../../shared/dom/settings.ts";
import { mountDeskCanvas } from "../../../shared/effects/particle-canvas.js";
import { siteBase } from "../../../shared/url/base.ts";
import { mountReaderOutline } from "./reader-outline.js";

const SIDEBAR_ICON = `<svg class="icon" viewBox="0 0 24 24" aria-hidden="true"><rect x="3" y="4" width="18" height="16" rx="2.5"/><path d="M9 4v16"/></svg>`;
const SEARCH_ICON = `<svg class="archive-search-ico" viewBox="0 0 24 24" aria-hidden="true"><circle cx="11" cy="11" r="6.5"/><path d="m16 16 4.2 4.2"/></svg>`;
const CHEVRON_DOWN_ICON = `<svg class="tag-toggle-chevron" viewBox="0 0 16 16" aria-hidden="true"><path d="M3.5 5.75 8 10.25l4.5-4.5"/></svg>`;
const TAG_FILTER_THRESHOLD = 10;

/** 归一化标签响应，兼容 `{ tag, count }[]` 与旧版 `string[]`。 */
function normalizeTags(raw) {
  if (!Array.isArray(raw)) return [];
  const seen = new Set();
  const list = [];
  for (const item of raw) {
    const tag = typeof item === "string" ? item : String(item?.tag ?? "");
    const count = typeof item === "string" ? 0 : Math.max(0, Number(item?.count) || 0);
    if (!tag || seen.has(tag)) continue;
    seen.add(tag);
    list.push({ tag, count });
  }
  return list;
}

/**
 * 挂载拟物金属环活页册阅览室：
 * - 归档列表、搜索、标签筛选与游标分页全部由后端 PublishingService 驱动；
 * - 切换文章、搜索或筛选时自动取消已过期的异步请求；
 * - 保留专注模式、钉住目录大纲、正文插图灯箱和代码复制按钮。
 */
export function mountReadingRoom({
  archiveRoot,
  readerRoot,
  navigateSection,
  onBackToDesk,
  listPosts,
  listTags,
  getPost,
}) {
  const roomEl = archiveRoot.closest(".reading-room");
  archiveRoot.tabIndex = -1;

  archiveRoot.innerHTML = `<div class="notebook-spine" aria-hidden="true"></div>
    <div class="archive-head">
      <div class="archive-top-row">
        <button class="back-desk-btn" type="button" id="back-desk-btn"><span class="back-desk-arrow" aria-hidden="true">←</span><span>返回书桌</span></button>
        <div class="archive-top-actions">
          <span class="archive-count" id="archive-count">0 篇</span>
          <button class="zen-toggle-btn" type="button" id="toggle-zen-btn" title="专注阅读（收起侧栏）" aria-label="专注阅读模式">${SIDEBAR_ICON}</button>
          <button class="archive-drawer-close" type="button" id="archive-drawer-close" aria-label="收起文章归档">×</button>
        </div>
      </div>
      <div class="archive-search-box" id="archive-search-box">
        ${SEARCH_ICON}
        <input class="archive-search" id="archive-search" name="q" type="search" aria-label="搜索文章" aria-keyshortcuts="/" placeholder="搜索标题、正文或标签…" autocomplete="off">
        <kbd class="archive-search-kbd" id="archive-search-kbd" aria-hidden="true" title="按 / 快速搜索">/</kbd>
        <button class="archive-search-clear" id="archive-search-clear" type="button" hidden aria-label="清空搜索" title="清空搜索">×</button>
      </div>
    </div>
    <section class="archive-tag-deck" id="archive-tag-deck" aria-label="标签索引" hidden>
      <div class="tag-deck-head">
        <span class="tag-deck-kicker"><i aria-hidden="true"></i><span id="tag-deck-kicker-text">TAG // INDEX</span></span>
        <span class="tag-deck-meta" id="tag-deck-meta">00 TAGS</span>
        <button class="tag-active-pill" id="tag-active-pill" type="button" hidden title="点击清除标签筛选">
          <span class="tag-active-hash" aria-hidden="true">#</span>
          <span class="tag-active-name" id="tag-active-name"></span>
          <span class="tag-active-x" aria-hidden="true">×</span>
        </button>
      </div>
      <div class="tag-deck-filter-wrap" id="tag-deck-filter-wrap" hidden>
        <input class="tag-deck-filter" id="tag-deck-filter" type="search" aria-label="快速检索标签" placeholder="快速检索标签…" autocomplete="off">
      </div>
      <div class="tag-deck-viewport" id="tag-deck-viewport">
        <div class="archive-tags-bar" id="archive-tags-bar" role="group" aria-label="按标签筛选"></div>
      </div>
      <div class="tag-deck-divider">
        <span class="tag-divider-line" aria-hidden="true"></span>
        <button class="tag-deck-toggle" id="tag-deck-toggle" type="button" aria-expanded="false" aria-controls="tag-deck-viewport" title="展开全部标签">
          <span class="tag-toggle-label" id="tag-toggle-label">展开更多</span>
          ${CHEVRON_DOWN_ICON}
        </button>
        <span class="tag-divider-line" aria-hidden="true"></span>
      </div>
    </section>
    <div class="archive-list" data-scroll></div>
    <div class="archive-footer" id="archive-footer" aria-live="polite">
      <div class="archive-foot-top">
        <span class="archive-foot-doc" id="archive-foot-doc">DOC // --</span>
        <span class="archive-foot-pct" id="archive-foot-pct">0%</span>
      </div>
      <div class="archive-foot-bar" aria-hidden="true"><i id="archive-foot-fill" style="width:0%"></i></div>
      <div class="archive-foot-meta" id="archive-foot-meta">共 0 篇手账</div>
    </div>`;

  const searchBox = archiveRoot.querySelector("#archive-search-box");
  const searchInput = archiveRoot.querySelector(".archive-search");
  const searchKbd = archiveRoot.querySelector("#archive-search-kbd");
  const searchClearBtn = archiveRoot.querySelector("#archive-search-clear");
  const listEl = archiveRoot.querySelector(".archive-list");
  const countEl = archiveRoot.querySelector("#archive-count");
  const tagDeck = archiveRoot.querySelector("#archive-tag-deck");
  const tagKickerText = archiveRoot.querySelector("#tag-deck-kicker-text");
  const tagDeckMeta = archiveRoot.querySelector("#tag-deck-meta");
  const tagActivePill = archiveRoot.querySelector("#tag-active-pill");
  const tagActiveName = archiveRoot.querySelector("#tag-active-name");
  const tagFilterWrap = archiveRoot.querySelector("#tag-deck-filter-wrap");
  const tagFilterInput = archiveRoot.querySelector("#tag-deck-filter");
  const tagViewport = archiveRoot.querySelector("#tag-deck-viewport");
  const tagsBar = archiveRoot.querySelector("#archive-tags-bar");
  const tagToggleBtn = archiveRoot.querySelector("#tag-deck-toggle");
  const tagToggleLabel = archiveRoot.querySelector("#tag-toggle-label");
  const footDoc = archiveRoot.querySelector("#archive-foot-doc");
  const footPct = archiveRoot.querySelector("#archive-foot-pct");
  const footFill = archiveRoot.querySelector("#archive-foot-fill");
  const footMeta = archiveRoot.querySelector("#archive-foot-meta");
  const zenBtn = archiveRoot.querySelector("#toggle-zen-btn");
  const drawerCloseBtn = archiveRoot.querySelector("#archive-drawer-close");

  archiveRoot.querySelector("#back-desk-btn").addEventListener("click", () => {
    setMobileArchiveOpen(false);
    onBackToDesk?.();
  });

  let mobileBackdrop = roomEl?.querySelector(".mobile-archive-backdrop");
  if (roomEl && !mobileBackdrop) {
    mobileBackdrop = document.createElement("button");
    mobileBackdrop.type = "button";
    mobileBackdrop.className = "mobile-archive-backdrop";
    mobileBackdrop.setAttribute("aria-label", "关闭文章归档");
    mobileBackdrop.tabIndex = -1;
    roomEl.insertBefore(mobileBackdrop, readerRoot);
  }

  readerRoot.innerHTML = `<canvas class="desk-canvas reading-canvas" id="reading-canvas" aria-hidden="true"></canvas>
    <div class="reading-progress-track" aria-hidden="true"><i class="reading-progress-fill" id="reading-progress-fill"></i></div>
    <div class="mobile-reader-bar" id="mobile-reader-bar">
      <button class="mobile-archive-btn" type="button" id="mobile-archive-btn" aria-expanded="false" aria-controls="reading-archive">
        ${SIDEBAR_ICON}
        <span>文章归档</span>
        <span class="mobile-archive-count" id="mobile-archive-count">0 篇</span>
      </button>
      <button class="mobile-back-desk-btn" type="button" id="mobile-back-desk-btn">
        <span class="back-desk-arrow" aria-hidden="true">←</span><span>书桌</span>
      </button>
    </div>
    <button class="zen-restore-btn" type="button" id="exit-zen-btn" title="展开文章目录" aria-label="展开文章目录">${SIDEBAR_ICON}<span>目录</span></button>
    <div class="reader-frame">
      <div class="reader-scroll" data-scroll></div>
    </div>
    <dialog class="img-lightbox" id="article-img-lightbox" aria-label="插图放大预览">
      <div class="img-lb-shell">
        <div class="img-lb-bar">
          <span class="img-lb-caption" id="img-lb-caption"></span>
          <button class="lb-icon-btn" type="button" data-img-lb-close aria-label="关闭">${icon("close")}</button>
        </div>
        <div class="img-lb-stage">
          <img class="img-lb-img" id="img-lb-img" alt="">
        </div>
      </div>
    </dialog>`;

  const scrollEl = readerRoot.querySelector(".reader-scroll");
  const readingCanvas = readerRoot.querySelector("#reading-canvas");
  mountDeskCanvas(readingCanvas, readerRoot, { count: 64, speed: 0.92 });
  const progressFill = readerRoot.querySelector("#reading-progress-fill");
  const exitZenBtn = readerRoot.querySelector("#exit-zen-btn");
  const mobileArchiveBtn = readerRoot.querySelector("#mobile-archive-btn");
  const mobileArchiveCount = readerRoot.querySelector("#mobile-archive-count");
  const mobileBackDeskBtn = readerRoot.querySelector("#mobile-back-desk-btn");
  const imgLightbox = readerRoot.querySelector("#article-img-lightbox");
  const imgLbImg = readerRoot.querySelector("#img-lb-img");
  const imgLbCap = readerRoot.querySelector("#img-lb-caption");

  let activeTag = "";
  let selectedSlug = "";
  let currentPost = null;
  let allTags = [];
  let tagDeckExpanded = false;
  let tagDeckHasOverflow = false;
  let tagLayoutFrame = 0;
  let archiveItems = [];
  let nextPageToken = "";
  let totalMatches = 0;
  let globalTotal = 0;
  let archiveLoaded = false;
  let tagsLoaded = false;
  let listController = null;
  let listSeq = 0;
  let pendingLoadPromise = null;
  let kbdIndex = -1;
  let postController = null;
  let postSeq = 0;
  let searchTimer = null;
  let zenMode = readSetting("reader-zen", "0") === "1";
  let mobileArchiveOpen = false;
  const compactMedia = matchMedia("(max-width: 980px)");

  function setMobileArchiveOpen(next) {
    mobileArchiveOpen = Boolean(next) && compactMedia.matches;
    roomEl?.classList.toggle("is-mobile-archive-open", mobileArchiveOpen);
    mobileArchiveBtn?.setAttribute("aria-expanded", String(mobileArchiveOpen));
    if (compactMedia.matches) {
      archiveRoot.inert = !mobileArchiveOpen;
    } else {
      archiveRoot.inert = zenMode;
    }
    if (mobileArchiveOpen) scheduleTagDeckLayout();
  }

  function applyZen(next, persist = true) {
    zenMode = Boolean(next);
    roomEl?.classList.toggle("is-zen", zenMode);
    if (!compactMedia.matches) {
      archiveRoot.inert = zenMode;
    }
    zenBtn?.setAttribute("aria-pressed", String(zenMode));
    if (persist) writeSetting("reader-zen", zenMode ? "1" : "0");
  }
  applyZen(zenMode, false);
  setMobileArchiveOpen(false);

  zenBtn?.addEventListener("click", () => applyZen(!zenMode));
  exitZenBtn?.addEventListener("click", () => applyZen(false));
  mobileArchiveBtn?.addEventListener("click", () => setMobileArchiveOpen(!mobileArchiveOpen));
  mobileBackDeskBtn?.addEventListener("click", () => {
    setMobileArchiveOpen(false);
    onBackToDesk?.();
  });
  drawerCloseBtn?.addEventListener("click", () => setMobileArchiveOpen(false));
  mobileBackdrop?.addEventListener("click", () => setMobileArchiveOpen(false));
  compactMedia.addEventListener("change", () => setMobileArchiveOpen(false));
  listEl.addEventListener("click", (event) => {
    if (compactMedia.matches && event.target.closest("a[data-post]")) {
      setMobileArchiveOpen(false);
    }
  });

  const { setHeadings, jumpTo, scheduleProgress } = mountReaderOutline(scrollEl, "reader", navigateSection, {
    onProgress(pct) {
      if (progressFill) progressFill.style.width = `${pct}%`;
      if (footPct) footPct.textContent = `${pct}%`;
      if (footFill) footFill.style.width = `${pct}%`;
    },
  });

  function highlightCurrent() {
    for (const link of listEl.querySelectorAll("[data-post]")) {
      if (link.dataset.post === selectedSlug) link.setAttribute("aria-current", "page");
      else link.removeAttribute("aria-current");
    }
  }

  function syncTagDeckHeader() {
    if (!tagDeck) return;
    const hasFilter = Boolean(activeTag);
    tagDeck.classList.toggle("has-filter", hasFilter);
    if (tagKickerText) tagKickerText.textContent = hasFilter ? "TAG // FILTER" : "TAG // INDEX";
    if (tagDeckMeta) {
      tagDeckMeta.textContent = `${String(allTags.length).padStart(2, "0")} TAGS`;
      tagDeckMeta.hidden = hasFilter;
    }
    if (tagActivePill) {
      tagActivePill.hidden = !hasFilter;
      if (tagActiveName) tagActiveName.textContent = activeTag;
    }
  }

  function syncArticleTagPills() {
    for (const btn of scrollEl.querySelectorAll("[data-filter-tag]")) {
      btn.classList.toggle("is-active", Boolean(activeTag) && btn.dataset.filterTag === activeTag);
    }
  }

  function syncTagDeckLayout() {
    if (!tagDeck || !tagViewport || !tagsBar || tagDeck.hidden) return;
    const compact = compactMedia.matches;
    const previewH = compact ? 30 : 62;
    const filterQ = (tagFilterInput?.value ?? "").trim();
    const totalH = tagsBar.scrollHeight;

    // 仅在未输入标签内滤词时统计真实折叠隐藏数，避免搜索中误判无溢出。
    let hiddenCount = 0;
    if (!filterQ) {
      for (const chip of tagsBar.querySelectorAll("[data-tag]")) {
        if (!chip.dataset.tag) continue;
        if (chip.offsetTop + chip.offsetHeight > previewH + 3) {
          hiddenCount += 1;
        }
      }
      tagDeckHasOverflow = hiddenCount > 0;
    }

    const hasOverflow = tagDeckHasOverflow;
    tagDeck.classList.toggle("has-overflow", hasOverflow);

    if (hasOverflow) {
      if (tagToggleBtn) tagToggleBtn.hidden = false;
      const isExpanded = tagDeckExpanded;
      if (tagFilterWrap) tagFilterWrap.hidden = !(isExpanded && allTags.length > TAG_FILTER_THRESHOLD);
      tagDeck.classList.toggle("is-expanded", isExpanded);
      if (isExpanded) {
        const maxAllowed = compact
          ? 124
          : Math.max(196, Math.floor((archiveRoot.clientHeight || 680) * 0.56));
        const targetH = Math.min(Math.max(totalH + 6, previewH), maxAllowed);
        tagViewport.style.maxHeight = `${targetH}px`;
        tagToggleBtn?.setAttribute("aria-expanded", "true");
        if (tagToggleBtn) tagToggleBtn.title = "收起多余标签";
        if (tagToggleLabel) tagToggleLabel.textContent = "收起";
      } else {
        tagViewport.style.maxHeight = `${previewH}px`;
        tagViewport.scrollTop = 0;
        tagToggleBtn?.setAttribute("aria-expanded", "false");
        if (tagToggleBtn) tagToggleBtn.title = `展开全部 ${allTags.length} 个标签`;
        if (tagToggleLabel) tagToggleLabel.textContent = `更多 +${hiddenCount}`;
      }
    } else {
      tagDeckExpanded = false;
      if (tagFilterWrap) tagFilterWrap.hidden = true;
      if (tagToggleBtn) tagToggleBtn.hidden = true;
      tagDeck.classList.remove("is-expanded");
      tagViewport.style.maxHeight = `${Math.max(totalH + 6, previewH)}px`;
    }
  }

  function scheduleTagDeckLayout() {
    if (tagLayoutFrame) return;
    tagLayoutFrame = requestAnimationFrame(() => {
      tagLayoutFrame = 0;
      syncTagDeckLayout();
    });
  }

  function renderTagsBar() {
    if (!tagsBar || !tagDeck) return;
    if (!allTags.length) {
      tagDeck.hidden = true;
      tagsBar.innerHTML = "";
      return;
    }
    tagDeck.hidden = false;
    syncTagDeckHeader();

    const filterQ = tagDeckExpanded ? (tagFilterInput?.value ?? "").trim().toLocaleLowerCase() : "";
    const visible = filterQ
      ? allTags.filter((item) => item.tag.toLocaleLowerCase().includes(filterQ))
      : allTags;

    const tagChips = visible.map(({ tag, count }) => (
      `<button class="tag-chip${activeTag === tag ? " is-active" : ""}" type="button" data-tag="${escapeHtml(tag)}" title="${escapeHtml(count > 0 ? `${tag} · ${count} 篇` : tag)}">`
      + `<span class="tag-chip-hash" aria-hidden="true">#</span>`
      + `<span class="tag-chip-name">${escapeHtml(tag)}</span>`
      + (count > 0 ? `<span class="tag-chip-count">${count}</span>` : "")
      + `</button>`
    )).join("");

    tagsBar.innerHTML = tagChips || `<span class="tag-deck-empty">没有匹配的标签</span>`;
    syncTagDeckLayout();
  }

  function syncTagChips() {
    syncTagDeckHeader();
    syncArticleTagPills();
    if (!tagsBar) return;
    for (const btn of tagsBar.querySelectorAll("[data-tag]")) {
      btn.classList.toggle("is-active", btn.dataset.tag === activeTag);
    }
  }

  function renderArchiveDOM() {
    const query = searchInput.value.trim();
    const isFiltered = Boolean(query || activeTag);
    const countLabel = isFiltered && globalTotal > 0
      ? `${totalMatches} / ${globalTotal} 篇`
      : `${totalMatches} 篇`;
    if (countEl) countEl.textContent = countLabel;
    if (mobileArchiveCount) mobileArchiveCount.textContent = countLabel;
    if (!currentPost && footMeta) {
      footMeta.textContent = `共 ${globalTotal || totalMatches} 篇手账`;
    }

    const years = new Map();
    for (const post of archiveItems) {
      const y = (post.date || "").slice(0, 4) || "未知";
      if (!years.has(y)) years.set(y, []);
      years.get(y).push(post);
    }

    const sections = [...years].map(([year, items]) => `<section class="archive-year">
      <h3><span>${escapeHtml(year)}</span></h3>
      <ul>${items.map((post, idx) => {
        const num = String(Math.max(1, post.archivePosition || (idx + 1))).padStart(2, "0");
        return `<li>
          <a class="archive-entry" data-blog-link data-post="${escapeHtml(post.slug)}" href="${escapeHtml(postHref(post.slug))}">
            <div class="archive-entry-top">
              <span class="archive-num">${num}</span>
              <time datetime="${escapeHtml(post.date)}">${escapeHtml((post.date || "").slice(5))}</time>
            </div>
            <span class="archive-title">${escapeHtml(post.title)}</span>
            ${post.tags?.length ? `<span class="archive-tags">${post.tags.map((t) => `<i${activeTag && t === activeTag ? ' class="is-matched"' : ""}>${escapeHtml(t)}</i>`).join("")}</span>` : ""}
          </a>
        </li>`;
      }).join("")}</ul>
    </section>`).join("");

    const moreBtn = nextPageToken
      ? `<button class="archive-load-more" type="button" data-load-more>加载更多文章…</button>`
      : "";

    listEl.innerHTML = sections ? `${sections}${moreBtn}` : '<p class="archive-empty">没有匹配的文章</p>';
    kbdIndex = -1;
    highlightCurrent();
  }

  /** 向后端请求文章列表（支持游标追加或重新筛选，自动取消过期请求）。 */
  function loadArchive({ append = false } = {}) {
    if (!listPosts) return Promise.resolve(archiveItems);
    listController?.abort();
    const controller = new AbortController();
    listController = controller;
    const reqId = ++listSeq;
    const query = searchInput.value.trim();
    const pageToken = append ? nextPageToken : "";

    const reqPromise = (async () => {
      try {
        const page = await listPosts({
          pageSize: 30,
          pageToken,
          query,
          tag: activeTag,
          signal: controller.signal,
        });
        if (reqId !== listSeq) return archiveItems;
        archiveItems = append ? [...archiveItems, ...page.posts] : page.posts;
        nextPageToken = page.nextPageToken;
        totalMatches = page.totalMatches;
        if (!query && !activeTag) globalTotal = page.totalMatches;
        archiveLoaded = true;
        renderArchiveDOM();
        return archiveItems;
      } catch (err) {
        if (isAbortError(err) || reqId !== listSeq) return archiveItems;
        if (!append) listEl.innerHTML = '<p class="archive-empty">归档加载失败，请稍后重试</p>';
        return archiveItems;
      } finally {
        if (pendingLoadPromise === reqPromise) pendingLoadPromise = null;
      }
    })();
    pendingLoadPromise = reqPromise;
    return reqPromise;
  }

  /** 按需拉取公开标签清单，避免首页首屏发出多余请求。 */
  async function ensureTags() {
    if (tagsLoaded || !listTags) return;
    tagsLoaded = true;
    try {
      allTags = normalizeTags(await listTags());
      renderTagsBar();
    } catch {
      tagsLoaded = false;
    }
  }

  function setTagFilter(tag) {
    activeTag = activeTag === tag ? "" : tag;
    syncTagChips();
    listEl.scrollTop = 0;
    loadArchive({ append: false });
  }

  function clearTagFilter() {
    if (!activeTag) return;
    activeTag = "";
    syncTagChips();
    listEl.scrollTop = 0;
    loadArchive({ append: false });
  }

  tagActivePill?.addEventListener("click", clearTagFilter);

  tagToggleBtn?.addEventListener("click", () => {
    if (!tagDeckHasOverflow) return;
    tagDeckExpanded = !tagDeckExpanded;
    if (!tagDeckExpanded && tagFilterInput) tagFilterInput.value = "";
    renderTagsBar();
  });

  tagFilterInput?.addEventListener("input", () => {
    renderTagsBar();
  });

  const tagDeckResizeObserver = new ResizeObserver(() => scheduleTagDeckLayout());
  tagDeckResizeObserver.observe(archiveRoot);
  compactMedia.addEventListener("change", () => scheduleTagDeckLayout());

  tagsBar?.addEventListener("click", (event) => {
    const chip = event.target.closest("[data-tag]");
    if (!chip) return;
    if (chip.dataset.tag === "") {
      clearTagFilter();
    } else {
      setTagFilter(chip.dataset.tag);
    }
  });

  listEl.addEventListener("click", (event) => {
    const more = event.target.closest("[data-load-more]");
    if (!more) return;
    more.disabled = true;
    more.textContent = "正在加载…";
    loadArchive({ append: true });
  });

  function getArchiveEntries() {
    return [...listEl.querySelectorAll(".archive-entry[data-post]")];
  }

  function setKeyboardSelection(nextIndex, { focusEntry = false, scroll = true } = {}) {
    const entries = getArchiveEntries();
    if (!entries.length || nextIndex < 0) {
      kbdIndex = -1;
      for (const el of entries) el.classList.remove("is-kbd-selected");
      return null;
    }
    const clamped = Math.max(0, Math.min(entries.length - 1, nextIndex));
    kbdIndex = clamped;
    entries.forEach((el, idx) => el.classList.toggle("is-kbd-selected", idx === clamped));
    const target = entries[clamped];
    if (scroll) target.scrollIntoView({ block: "nearest" });
    if (focusEntry) target.focus({ preventScroll: true });
    return target;
  }

  async function flushPendingSearch() {
    if (searchTimer) {
      clearTimeout(searchTimer);
      searchTimer = null;
      listEl.scrollTop = 0;
      await loadArchive({ append: false });
    } else if (pendingLoadPromise) {
      await pendingLoadPromise;
    }
  }

  async function openSelectedOrFirst() {
    await flushPendingSearch();
    const entries = getArchiveEntries();
    if (!entries.length) return;
    const idx = kbdIndex >= 0 && kbdIndex < entries.length ? kbdIndex : 0;
    const target = entries[idx];
    setKeyboardSelection(-1);
    if (document.activeElement instanceof HTMLElement && archiveRoot.contains(document.activeElement)) {
      document.activeElement.blur();
    }
    target.click();
  }

  function syncSearchChrome() {
    const hasValue = searchInput.value.length > 0;
    searchBox?.classList.toggle("has-value", hasValue);
    if (searchClearBtn) searchClearBtn.hidden = !hasValue;
    if (searchKbd) searchKbd.hidden = hasValue;
  }

  function clearSearch({ refocus = false } = {}) {
    clearTimeout(searchTimer);
    searchTimer = null;
    if (!searchInput.value) return;
    searchInput.value = "";
    syncSearchChrome();
    listEl.scrollTop = 0;
    loadArchive({ append: false });
    if (refocus) searchInput.focus();
  }

  function focusSearch() {
    if (zenMode) applyZen(false);
    setKeyboardSelection(-1);
    searchInput.focus({ preventScroll: true });
    searchInput.select();
  }

  searchBox?.addEventListener("click", (event) => {
    if (event.target.closest("#archive-search-clear")) return;
    searchInput.focus();
  });

  searchClearBtn?.addEventListener("click", () => clearSearch({ refocus: true }));

  searchInput.addEventListener("input", () => {
    syncSearchChrome();
    clearTimeout(searchTimer);
    searchTimer = setTimeout(() => {
      searchTimer = null;
      listEl.scrollTop = 0;
      loadArchive({ append: false });
    }, 160);
  });

  archiveRoot.addEventListener("keydown", (event) => {
    if (event.defaultPrevented || event.isComposing || event.keyCode === 229) return;
    if (event.metaKey || event.ctrlKey || event.altKey) return;

    const inSearch = event.target === searchInput;
    const inTagFilter = event.target === tagFilterInput;

    if (event.key === "Escape") {
      event.preventDefault();
      setKeyboardSelection(-1);
      if (document.activeElement instanceof HTMLElement && archiveRoot.contains(document.activeElement)) {
        document.activeElement.blur();
      }
      if (mobileArchiveOpen) setMobileArchiveOpen(false);
      return;
    }

    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      if (inTagFilter) return;
      const entries = getArchiveEntries();
      if (!entries.length) return;
      event.preventDefault();

      const step = event.key === "ArrowDown" ? 1 : -1;
      const focusedEntryIdx = event.target instanceof Element
        ? entries.indexOf(event.target.closest(".archive-entry[data-post]"))
        : -1;
      const baseIdx = kbdIndex >= 0 ? kbdIndex : focusedEntryIdx;

      if (inSearch) {
        if (step > 0) {
          setKeyboardSelection(baseIdx < 0 ? 0 : baseIdx + 1, { focusEntry: false });
        } else if (baseIdx <= 0) {
          setKeyboardSelection(-1);
        } else {
          setKeyboardSelection(baseIdx - 1, { focusEntry: false });
        }
        return;
      }

      let nextIdx;
      if (baseIdx >= 0) {
        nextIdx = baseIdx + step;
      } else {
        const currentIdx = entries.findIndex((el) => el.getAttribute("aria-current") === "page");
        if (currentIdx >= 0) nextIdx = currentIdx + step;
        else nextIdx = step > 0 ? 0 : entries.length - 1;
      }
      setKeyboardSelection(nextIdx, { focusEntry: true });
      return;
    }

    if (event.key === "Enter") {
      if (inSearch) {
        event.preventDefault();
        openSelectedOrFirst();
      } else if (event.target === archiveRoot && kbdIndex >= 0) {
        event.preventDefault();
        openSelectedOrFirst();
      }
    }
  });

  archiveRoot.addEventListener("focusout", (event) => {
    const next = event.relatedTarget;
    if (next instanceof Node && archiveRoot.contains(next)) return;
    setKeyboardSelection(-1);
  });

  listEl.addEventListener("pointermove", () => {
    if (kbdIndex >= 0 && document.activeElement === searchInput) {
      setKeyboardSelection(-1);
    }
  });

  // 正文插图灯箱关闭
  imgLightbox?.addEventListener("click", (event) => {
    if (event.target === imgLightbox || event.target.closest("[data-img-lb-close]")) {
      imgLightbox.close();
    }
  });

  scrollEl.addEventListener("click", async (event) => {
    // 1. 点击文章内标签胶囊，联动展开左侧并走服务端筛选该标签
    const tagBtn = event.target.closest("[data-filter-tag]");
    if (tagBtn && scrollEl.contains(tagBtn)) {
      if (zenMode) applyZen(false);
      if (compactMedia.matches) setMobileArchiveOpen(true);
      activeTag = tagBtn.dataset.filterTag;
      syncTagChips();
      listEl.scrollTop = 0;
      loadArchive({ append: false });
      return;
    }

    // 2. 点击正文插图弹出高清大图灯箱
    const img = event.target.closest(".post-body img");
    if (img && scrollEl.contains(img) && imgLightbox) {
      imgLbImg.src = img.currentSrc || img.src;
      imgLbImg.alt = img.alt || "";
      imgLbCap.textContent = img.alt || "文章插图预览";
      if (!imgLightbox.open) imgLightbox.showModal();
      return;
    }

    // 3. 页内锚点跳转
    const link = event.target.closest('a[href^="#"]');
    if (link && scrollEl.contains(link) && !event.defaultPrevented && event.button === 0
        && !event.metaKey && !event.ctrlKey && !event.altKey && !event.shiftKey) {
      let id;
      try { id = decodeURIComponent(link.getAttribute("href").slice(1)); } catch { return; }
      if (currentPost?.headings.some((h) => h.id === id)) {
        event.preventDefault();
        navigateSection(id);
      }
      return;
    }

    // 4. 代码块复制按钮
    const copyBtn = event.target.closest(".post-code-copy");
    if (!copyBtn || !scrollEl.contains(copyBtn)) return;
    const code = copyBtn.closest(".post-code")?.querySelector("pre code");
    if (!code) return;
    try {
      await navigator.clipboard.writeText(code.textContent);
      copyBtn.textContent = "已复制 ✓";
      copyBtn.classList.add("is-copied");
    } catch {
      copyBtn.textContent = "复制失败";
    }
    clearTimeout(copyBtn.copyTimer);
    copyBtn.copyTimer = setTimeout(() => {
      copyBtn.textContent = "复制";
      copyBtn.classList.remove("is-copied");
    }, 1800);
  });

  /** 按 slug 异步拉取文章快照并渲染，切换路由时自动取消前一次未完成请求。 */
  async function show(slug) {
    ensureTags();
    const archivePromise = archiveLoaded ? Promise.resolve(archiveItems) : loadArchive({ append: false });

    let targetSlug = slug || selectedSlug;
    if (!targetSlug) {
      const items = await archivePromise;
      targetSlug = items[0]?.slug || "";
    }
    selectedSlug = targetSlug;
    highlightCurrent();

    if (!targetSlug) {
      currentPost = null;
      scrollEl.innerHTML = `<p class="reader-empty">暂无文章</p>`;
      setHeadings([]);
      scheduleProgress();
      return null;
    }

    const switchingArticle = Boolean(currentPost && currentPost.slug !== targetSlug);
    if (currentPost?.slug === targetSlug) {
      return currentPost;
    }

    postController?.abort();
    const controller = new AbortController();
    postController = controller;
    const reqId = ++postSeq;

    if (!currentPost) {
      scrollEl.innerHTML = `<p class="reader-empty">正在载入文章…</p>`;
    }

    let post;
    try {
      post = await getPost(targetSlug, controller.signal);
    } catch (err) {
      if (reqId === postSeq && !isAbortError(err)) {
        scrollEl.innerHTML = `<p class="reader-empty">文章加载失败，请稍后重试</p>`;
      }
      throw err;
    }
    if (reqId !== postSeq) return currentPost;

    currentPost = post;
    if (post) {
      const docNum = String(Math.max(1, post.archivePosition || 1)).padStart(2, "0");
      scrollEl.innerHTML = articleMarkup(post, "reader", siteBase.href, {
        docNum,
        prev: post.previous,
        next: post.next,
        postHref,
        interactive: true,
      });
      void renderMathInElement(scrollEl).then(() => scheduleProgress());
      syncArticleTagPills();
      if (switchingArticle) {
        scrollEl.querySelector(".post")?.classList.add("is-turning");
      }
      if (navigator.clipboard?.writeText) {
        for (const btn of scrollEl.querySelectorAll(".post-code-copy")) btn.hidden = false;
      }
      const { words, minutes } = postStats(post);
      if (footDoc) footDoc.textContent = `DOC // ${docNum}`;
      if (footMeta) footMeta.textContent = `${words.toLocaleString("zh-CN")} 字 · 约 ${minutes} 分钟`;
    } else {
      scrollEl.innerHTML = `<p class="reader-empty">找不到这篇文章</p>`;
      if (footDoc) footDoc.textContent = "DOC // --";
    }
    scrollEl.scrollTop = 0;
    setHeadings(post?.headings ?? []);
    scheduleProgress();
    return post;
  }

  function jumpToFragment(fragment, animate = false) {
    const raw = (fragment || "").replace(/^#/, "");
    if (!raw) return;
    let id = raw;
    try { id = decodeURIComponent(raw); } catch { /* 保留原始片段 */ }
    jumpTo(id, { animate, focus: true });
  }

  return {
    show,
    jumpToFragment,
    focusSearch,
    get currentSlug() { return selectedSlug; },
    get currentPost() { return currentPost; },
    get firstSlug() { return archiveItems[0]?.slug || ""; },
    capture: () => ({ query: searchInput.value, tag: activeTag, scrollTop: scrollEl.scrollTop }),
    restore(snap) {
      if (!snap) return;
      let dirty = false;
      if (searchInput.value !== snap.query) { searchInput.value = snap.query ?? ""; syncSearchChrome(); dirty = true; }
      if (activeTag !== (snap.tag ?? "")) { activeTag = snap.tag ?? ""; syncTagChips(); dirty = true; }
      if (dirty) loadArchive({ append: false });
      scrollEl.scrollTop = snap.scrollTop ?? 0;
      scheduleProgress();
    },
  };
}
