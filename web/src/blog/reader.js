import { readSetting, writeSetting } from "../shared/settings.js";
import { icon } from "../shared/icons.js";
import { mountDeskCanvas } from "../desk/desk-bg.js";
import { postHref, posts, siteBase } from "./content.ts";
import { articleMarkup, escapeHtml, postStats } from "./markup.js";
import { searchPosts } from "./posts.js";
import { mountReaderOutline } from "./reader-outline.js";

const SIDEBAR_ICON = `<svg class="icon" viewBox="0 0 24 24" aria-hidden="true"><rect x="3" y="4" width="18" height="16" rx="2.5"/><path d="M9 4v16"/></svg>`;

/** 挂载拟物金属环活页册 + 标签快筛 + 专注模式 + 翻页微过渡 + 插图灯箱 + 可钉住大纲。 */
export function mountReadingRoom({ archiveRoot, readerRoot, navigateSection, onBackToDesk }) {
  const roomEl = archiveRoot.closest(".reading-room");
  const allTags = [...new Set(posts.flatMap((p) => p.tags ?? []))];

  archiveRoot.innerHTML = `<div class="notebook-spine" aria-hidden="true"></div>
    <div class="archive-head">
      <div class="archive-top-row">
        <button class="back-desk-btn" type="button" id="back-desk-btn">← 返回书桌</button>
        <div class="archive-top-actions">
          <span class="archive-count" id="archive-count">${posts.length} 篇</span>
          <button class="zen-toggle-btn" type="button" id="toggle-zen-btn" title="专注阅读（收起侧栏）" aria-label="专注阅读模式">${SIDEBAR_ICON}</button>
        </div>
      </div>
      <input class="archive-search" type="search" aria-label="搜索文章" placeholder="筛选标题或标签…" autocomplete="off">
      ${allTags.length ? `<div class="archive-tags-bar" id="archive-tags-bar" role="group" aria-label="按标签筛选">
        <button class="tag-chip is-active" type="button" data-tag="">全部</button>
        ${allTags.map((t) => `<button class="tag-chip" type="button" data-tag="${escapeHtml(t)}">${escapeHtml(t)}</button>`).join("")}
      </div>` : ""}
    </div>
    <div class="archive-list" data-scroll></div>
    <div class="archive-footer" id="archive-footer" aria-live="polite">
      <div class="archive-foot-top">
        <span class="archive-foot-doc" id="archive-foot-doc">DOC // 01</span>
        <span class="archive-foot-pct" id="archive-foot-pct">0%</span>
      </div>
      <div class="archive-foot-bar" aria-hidden="true"><i id="archive-foot-fill" style="width:0%"></i></div>
      <div class="archive-foot-meta" id="archive-foot-meta">共 ${posts.length} 篇手账</div>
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
  let selectedSlug = posts[0]?.slug ?? "";
  let currentPost = null;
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

  function syncTagChips() {
    if (!tagsBar) return;
    for (const btn of tagsBar.querySelectorAll("[data-tag]")) {
      btn.classList.toggle("is-active", btn.dataset.tag === activeTag);
    }
  }

  function setTagFilter(tag) {
    activeTag = activeTag === tag ? "" : tag;
    syncTagChips();
    renderArchive();
    listEl.scrollTop = 0;
  }

  function renderArchive() {
    const years = new Map();
    const byQuery = searchPosts(posts, searchInput.value);
    const matched = activeTag ? byQuery.filter((p) => p.tags?.includes(activeTag)) : byQuery;
    const isFiltered = Boolean(searchInput.value.trim() || activeTag);
    if (countEl) countEl.textContent = isFiltered ? `${matched.length} / ${posts.length} 篇` : `${posts.length} 篇`;

    for (const post of matched) {
      const y = post.date.slice(0, 4);
      if (!years.has(y)) years.set(y, []);
      years.get(y).push(post);
    }

    listEl.innerHTML = [...years].map(([year, items]) => `<section class="archive-year">
      <h3><span>${year}</span></h3>
      <ul>${items.map((post) => {
        const globalIdx = posts.findIndex((p) => p.slug === post.slug) + 1;
        const num = String(Math.max(1, globalIdx)).padStart(2, "0");
        return `<li>
          <a class="archive-entry" data-blog-link data-post="${post.slug}" href="${escapeHtml(postHref(post.slug))}">
            <div class="archive-entry-top">
              <span class="archive-num">${num}</span>
              <time datetime="${post.date}">${post.date.slice(5)}</time>
            </div>
            <span class="archive-title">${escapeHtml(post.title)}</span>
            ${post.tags?.length ? `<span class="archive-tags">${post.tags.map((t) => `<i>${escapeHtml(t)}</i>`).join("")}</span>` : ""}
          </a>
        </li>`;
      }).join("")}</ul>
    </section>`).join("") || '<p class="archive-empty">没有匹配的文章</p>';
    highlightCurrent();
  }

  tagsBar?.addEventListener("click", (event) => {
    const chip = event.target.closest("[data-tag]");
    if (!chip) return;
    if (chip.dataset.tag === "") {
      activeTag = "";
      syncTagChips();
      renderArchive();
      listEl.scrollTop = 0;
    } else {
      setTagFilter(chip.dataset.tag);
    }
  });

  searchInput.addEventListener("input", () => {
    renderArchive();
    listEl.scrollTop = 0;
  });

  // 正文插图灯箱关闭
  imgLightbox?.addEventListener("click", (event) => {
    if (event.target === imgLightbox || event.target.closest("[data-img-lb-close]")) {
      imgLightbox.close();
    }
  });

  scrollEl.addEventListener("click", async (event) => {
    // 1. 点击文章内标签胶囊，联动展开左侧并筛选该标签
    const tagBtn = event.target.closest("[data-filter-tag]");
    if (tagBtn && scrollEl.contains(tagBtn)) {
      if (zenMode) applyZen(false);
      activeTag = tagBtn.dataset.filterTag;
      syncTagChips();
      renderArchive();
      listEl.scrollTop = 0;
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

  function show(slug) {
    const targetSlug = slug || selectedSlug || posts[0]?.slug || "";
    const idx = posts.findIndex((p) => p.slug === targetSlug);
    const post = idx >= 0 ? posts[idx] : null;
    selectedSlug = post?.slug ?? targetSlug;
    highlightCurrent();

    const switchingArticle = Boolean(currentPost && post && currentPost.slug !== post.slug);
    if (currentPost?.slug === post?.slug && (post || !slug)) return post;
    currentPost = post;

    if (post) {
      const docNum = String(idx + 1).padStart(2, "0");
      const prev = idx > 0 ? posts[idx - 1] : null;
      const next = idx < posts.length - 1 ? posts[idx + 1] : null;
      scrollEl.innerHTML = articleMarkup(post, "reader", siteBase.href, {
        docNum,
        prev,
        next,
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
      scrollEl.innerHTML = `<p class="reader-empty">${slug ? "找不到这篇文章" : "暂无文章"}</p>`;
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
    try { id = decodeURIComponent(raw); } catch { /* keep raw */ }
    jumpTo(id, { animate, focus: true });
  }

  renderArchive();
  return {
    show,
    jumpToFragment,
    get currentSlug() { return selectedSlug; },
    get currentPost() { return currentPost; },
    capture: () => ({ query: searchInput.value, tag: activeTag, scrollTop: scrollEl.scrollTop }),
    restore(snap) {
      if (!snap) return;
      let dirty = false;
      if (searchInput.value !== snap.query) { searchInput.value = snap.query ?? ""; dirty = true; }
      if (activeTag !== (snap.tag ?? "")) { activeTag = snap.tag ?? ""; syncTagChips(); dirty = true; }
      if (dirty) renderArchive();
      scrollEl.scrollTop = snap.scrollTop ?? 0;
      scheduleProgress();
    },
  };
}
