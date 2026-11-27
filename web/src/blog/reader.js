import { readSetting, writeSetting } from "../shared/settings.js";
import { icon } from "../shared/icons.js";
import { mountDeskCanvas } from "../desk/desk-bg.js";
import { isAbortError } from "../api/client.ts";
import { postHref, siteBase } from "./content.ts";
import { articleMarkup, escapeHtml, postStats } from "./markup.js";
import { mountReaderOutline } from "./reader-outline.js";

const SIDEBAR_ICON = `<svg class="icon" viewBox="0 0 24 24" aria-hidden="true"><rect x="3" y="4" width="18" height="16" rx="2.5"/><path d="M9 4v16"/></svg>`;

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

  archiveRoot.innerHTML = `<div class="notebook-spine" aria-hidden="true"></div>
    <div class="archive-head">
      <div class="archive-top-row">
        <button class="back-desk-btn" type="button" id="back-desk-btn">← 返回书桌</button>
        <div class="archive-top-actions">
          <span class="archive-count" id="archive-count">0 篇</span>
          <button class="zen-toggle-btn" type="button" id="toggle-zen-btn" title="专注阅读（收起侧栏）" aria-label="专注阅读模式">${SIDEBAR_ICON}</button>
        </div>
      </div>
      <input class="archive-search" id="archive-search" name="q" type="search" aria-label="搜索文章" placeholder="筛选标题或标签…" autocomplete="off">
      <div class="archive-tags-bar" id="archive-tags-bar" role="group" aria-label="按标签筛选" hidden></div>
    </div>
    <div class="archive-list" data-scroll></div>
    <div class="archive-footer" id="archive-footer" aria-live="polite">
      <div class="archive-foot-top">
        <span class="archive-foot-doc" id="archive-foot-doc">DOC // --</span>
        <span class="archive-foot-pct" id="archive-foot-pct">0%</span>
      </div>
      <div class="archive-foot-bar" aria-hidden="true"><i id="archive-foot-fill" style="width:0%"></i></div>
      <div class="archive-foot-meta" id="archive-foot-meta">共 0 篇手账</div>
    </div>`;

  const searchInput = archiveRoot.querySelector(".archive-search");
  const listEl = archiveRoot.querySelector(".archive-list");
  const countEl = archiveRoot.querySelector("#archive-count");
  const tagsBar = archiveRoot.querySelector("#archive-tags-bar");
  const footDoc = archiveRoot.querySelector("#archive-foot-doc");
  const footPct = archiveRoot.querySelector("#archive-foot-pct");
  const footFill = archiveRoot.querySelector("#archive-foot-fill");
  const footMeta = archiveRoot.querySelector("#archive-foot-meta");
  const zenBtn = archiveRoot.querySelector("#toggle-zen-btn");

  archiveRoot.querySelector("#back-desk-btn").addEventListener("click", () => onBackToDesk?.());

  readerRoot.innerHTML = `<canvas class="desk-canvas reading-canvas" id="reading-canvas" aria-hidden="true"></canvas>
    <div class="reading-progress-track" aria-hidden="true"><i class="reading-progress-fill" id="reading-progress-fill"></i></div>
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
  const imgLightbox = readerRoot.querySelector("#article-img-lightbox");
  const imgLbImg = readerRoot.querySelector("#img-lb-img");
  const imgLbCap = readerRoot.querySelector("#img-lb-caption");

  let activeTag = "";
  let selectedSlug = "";
  let currentPost = null;
  let allTags = [];
  let archiveItems = [];
  let nextPageToken = "";
  let totalMatches = 0;
  let globalTotal = 0;
  let archiveLoaded = false;
  let tagsLoaded = false;
  let listController = null;
  let listSeq = 0;
  let postController = null;
  let postSeq = 0;
  let searchTimer = null;
  let zenMode = readSetting("reader-zen", "0") === "1";

  function applyZen(next, persist = true) {
    zenMode = Boolean(next);
    roomEl?.classList.toggle("is-zen", zenMode);
    archiveRoot.inert = zenMode;
    zenBtn?.setAttribute("aria-pressed", String(zenMode));
    if (persist) writeSetting("reader-zen", zenMode ? "1" : "0");
  }
  applyZen(zenMode, false);

  zenBtn?.addEventListener("click", () => applyZen(!zenMode));
  exitZenBtn?.addEventListener("click", () => applyZen(false));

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

  function renderTagsBar() {
    if (!tagsBar) return;
    if (!allTags.length) {
      tagsBar.hidden = true;
      tagsBar.innerHTML = "";
      return;
    }
    tagsBar.hidden = false;
    tagsBar.innerHTML = `
      <button class="tag-chip${activeTag === "" ? " is-active" : ""}" type="button" data-tag="">全部</button>
      ${allTags.map((t) => `<button class="tag-chip${activeTag === t ? " is-active" : ""}" type="button" data-tag="${escapeHtml(t)}">${escapeHtml(t)}</button>`).join("")}`;
  }

  function syncTagChips() {
    if (!tagsBar) return;
    for (const btn of tagsBar.querySelectorAll("[data-tag]")) {
      btn.classList.toggle("is-active", btn.dataset.tag === activeTag);
    }
  }

  function renderArchiveDOM() {
    const query = searchInput.value.trim();
    const isFiltered = Boolean(query || activeTag);
    if (countEl) {
      countEl.textContent = isFiltered && globalTotal > 0
        ? `${totalMatches} / ${globalTotal} 篇`
        : `${totalMatches} 篇`;
    }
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
            ${post.tags?.length ? `<span class="archive-tags">${post.tags.map((t) => `<i>${escapeHtml(t)}</i>`).join("")}</span>` : ""}
          </a>
        </li>`;
      }).join("")}</ul>
    </section>`).join("");

    const moreBtn = nextPageToken
      ? `<button class="archive-load-more" type="button" data-load-more>加载更多文章…</button>`
      : "";

    listEl.innerHTML = sections ? `${sections}${moreBtn}` : '<p class="archive-empty">没有匹配的文章</p>';
    highlightCurrent();
  }

  /** 向后端请求文章列表（支持游标追加或重新筛选，自动取消过期请求）。 */
  async function loadArchive({ append = false } = {}) {
    if (!listPosts) return archiveItems;
    listController?.abort();
    const controller = new AbortController();
    listController = controller;
    const reqId = ++listSeq;
    const query = searchInput.value.trim();
    const pageToken = append ? nextPageToken : "";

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
    }
  }

  /** 按需拉取公开标签清单，避免首页首屏发出多余请求。 */
  async function ensureTags() {
    if (tagsLoaded || !listTags) return;
    tagsLoaded = true;
    try {
      allTags = await listTags();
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

  tagsBar?.addEventListener("click", (event) => {
    const chip = event.target.closest("[data-tag]");
    if (!chip) return;
    if (chip.dataset.tag === "") {
      activeTag = "";
      syncTagChips();
      listEl.scrollTop = 0;
      loadArchive({ append: false });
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

  searchInput.addEventListener("input", () => {
    clearTimeout(searchTimer);
    searchTimer = setTimeout(() => {
      listEl.scrollTop = 0;
      loadArchive({ append: false });
    }, 160);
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
    get currentSlug() { return selectedSlug; },
    get currentPost() { return currentPost; },
    get firstSlug() { return archiveItems[0]?.slug || ""; },
    capture: () => ({ query: searchInput.value, tag: activeTag, scrollTop: scrollEl.scrollTop }),
    restore(snap) {
      if (!snap) return;
      let dirty = false;
      if (searchInput.value !== snap.query) { searchInput.value = snap.query ?? ""; dirty = true; }
      if (activeTag !== (snap.tag ?? "")) { activeTag = snap.tag ?? ""; syncTagChips(); dirty = true; }
      if (dirty) loadArchive({ append: false });
      scrollEl.scrollTop = snap.scrollTop ?? 0;
      scheduleProgress();
    },
  };
}
