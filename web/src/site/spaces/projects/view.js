import { buildCoverPoster } from "../../../domains/portfolio/schematics.ts";
import { PROJECT_STATUS } from "../../../domains/portfolio/status.ts";
import { isAbortError } from "../../../shared/api/rpc-helpers.ts";
import { escapeHtml } from "../../../shared/dom/html.ts";
import { mountDeskCanvas } from "../../../shared/effects/particle-canvas.js";

/**
 * 挂载「可露希尔采购部 · CLOSURE SHOP」横向商品橱窗 + 独立「个人履历时间线」：
 * - 按路由进入时才向 PortfolioService 发起加载，状态筛选直接按服务端投影更新；
 * - 仓库兜底链接动态跟随 Profile.githubUrl，关联笔记直接读取后端公开文章投影。
 */
export function mountProjectsSpace(root, { postHref, loadProjects, loadTimeline, getFallbackRepoUrl }) {
  if (!root) return { ensureLoaded: async () => {} };
  let activeStatus = "";
  let expandedId = "";
  let currentProjects = [];
  let allCount = 0;
  let timelineEntries = [];
  let loadedOnce = false;
  let lastFallbackRepo = "";
  let loadController = null;
  let loadSeq = 0;

  root.innerHTML = `<div class="projects-surface" id="projects-surface">
      <canvas class="desk-canvas projects-canvas" id="projects-canvas" aria-hidden="true"></canvas>
      <div class="desk-mat-marks" aria-hidden="true">
        <span class="mat-corner is-tl"></span>
        <span class="mat-corner is-tr"></span>
        <span class="mat-corner is-bl"></span>
        <span class="mat-corner is-br"></span>
      </div>

      <div class="shop-shell">
        <header class="shop-header">
          <div class="shop-title-group">
            <span class="shop-promo-badge">★ SHOP</span>
            <h1 class="shop-heading">可露希尔采购部</h1>
            <span class="shop-count-pill" id="shop-count-pill">ZOOT // 00</span>
          </div>

          <div class="shop-controls">
            <div class="projects-filters" id="projects-filters" role="group" aria-label="按项目状态筛选">
              <button class="tag-chip is-active" type="button" data-status="">全部</button>
              <button class="tag-chip" type="button" data-status="active">运行中</button>
              <button class="tag-chip" type="button" data-status="wip">开发中</button>
              <button class="tag-chip" type="button" data-status="archived">归档</button>
            </div>
            <div class="shop-arrows" aria-label="横向滚动橱窗">
              <button class="shop-arrow-btn" type="button" data-shop-step="-1" aria-label="向左滚动">‹</button>
              <button class="shop-arrow-btn" type="button" data-shop-step="1" aria-label="向右滚动">›</button>
            </div>
          </div>
        </header>

        <div class="shop-shelf-wrap">
          <div class="shop-track" id="projects-grid" role="list" aria-label="项目橱窗"></div>
        </div>

        <section class="shop-timeline" id="shop-timeline" aria-label="个人履历时间线">
          <div class="tl-head">
            <span class="tl-badge">LOG</span>
            <h2>个人履历</h2>
            <span class="tl-range" id="tl-range">TIMELINE</span>
          </div>
          <div class="tl-rail">
            <span class="tl-wire" aria-hidden="true"></span>
            <ol class="tl-list" id="tl-list"></ol>
          </div>
        </section>
      </div>
    </div>`;

  const surface = root.querySelector("#projects-surface");
  const canvas = root.querySelector("#projects-canvas");
  const countPillEl = root.querySelector("#shop-count-pill");
  const filtersEl = root.querySelector("#projects-filters");
  const allChip = filtersEl.querySelector('[data-status=""]');
  const trackEl = root.querySelector("#projects-grid");
  const tlListEl = root.querySelector("#tl-list");
  const tlRangeEl = root.querySelector("#tl-range");

  mountDeskCanvas(canvas, surface, { count: 48, speed: 0.9 });

  function renderVisual(proj) {
    if (proj.coverUrl) {
      return `<img class="shop-cover-img" src="${escapeHtml(proj.coverUrl)}" alt="${escapeHtml(proj.name)}" loading="lazy">`;
    }
    return buildCoverPoster(proj);
  }

  function renderTimeline() {
    if (!timelineEntries.length) {
      tlListEl.innerHTML = `<li class="desk-empty-card">暂无履历记录</li>`;
      if (tlRangeEl) tlRangeEl.textContent = "TIMELINE";
      return;
    }
    if (tlRangeEl) {
      const years = timelineEntries.flatMap((e) => (e.period || "").match(/\d{4}/g) ?? []);
      tlRangeEl.textContent = years.length >= 2 ? `${years[0]} ← ${years[years.length - 1]}` : (timelineEntries[0].period || "TIMELINE");
    }
    tlListEl.innerHTML = timelineEntries.map((item) => `
      <li class="tl-node is-${escapeHtml(item.tone || "indigo")}">
        <span class="tl-beacon" aria-hidden="true"><i></i></span>
        <div class="tl-card">
          <div class="tl-top">
            <time>${escapeHtml(item.period)}</time>
            <span class="tl-tag">${escapeHtml(item.tag)}</span>
          </div>
          <strong>${escapeHtml(item.title)}</strong>
          <span class="tl-org">${escapeHtml(item.org)}</span>
          <span class="tl-summary">${escapeHtml(item.summary)}</span>
        </div>
      </li>`).join("");
  }

  function setExpanded(nextId) {
    const targetId = nextId === expandedId ? "" : nextId;
    expandedId = targetId;

    let expandedCard = null;
    for (const card of trackEl.querySelectorAll(".shop-card[data-project-id]")) {
      const isOpen = card.dataset.projectId === expandedId;
      card.classList.toggle("is-expanded", isOpen);
      card.setAttribute("aria-expanded", String(isOpen));
      const detail = card.querySelector(".shop-card-detail");
      if (detail) detail.setAttribute("aria-hidden", String(!isOpen));
      if (isOpen) expandedCard = card;
    }

    if (expandedCard && trackEl.scrollWidth > trackEl.clientWidth + 2) {
      window.setTimeout(() => {
        if (!expandedCard.classList.contains("is-expanded")) return;
        const cardLeft = expandedCard.offsetLeft;
        const cardW = expandedCard.offsetWidth;
        const targetLeft = Math.max(0, cardLeft - Math.max(24, (trackEl.clientWidth - cardW) / 2));
        trackEl.scrollTo({ left: targetLeft, behavior: "smooth" });
      }, 90);
    }
  }

  function renderProjects({ animate = false } = {}) {
    expandedId = "";
    if (countPillEl) countPillEl.textContent = `ZOOT // ${String(currentProjects.length).padStart(2, "0")}`;
    if (allChip && allCount > 0) allChip.textContent = `全部 ${allCount}`;
    const fallbackRepo = getFallbackRepoUrl?.() || "";
    lastFallbackRepo = fallbackRepo;

    trackEl.innerHTML = currentProjects.map((proj, idx) => {
      const st = PROJECT_STATUS[proj.status] ?? PROJECT_STATUS.active;
      const related = proj.relatedPost;
      const repoHref = proj.repoUrl || fallbackRepo;

      return `<article class="project-card shop-card is-${escapeHtml(proj.status)}${animate ? " is-entering" : ""}" style="--card-i:${idx}" role="listitem" data-project-id="${escapeHtml(proj.slug)}" data-status="${escapeHtml(proj.status)}" aria-expanded="false" tabindex="0">
        <div class="notes-top-rail" aria-hidden="true"><i></i><i></i><i></i></div>
        <div class="shop-card-split">
          <div class="shop-card-main">
            <div class="shop-cover">
              ${renderVisual(proj)}
              <div class="shop-cover-badges">
                ${proj.badge ? `<span class="shop-sticker">${escapeHtml(proj.badge)}</span>` : ""}
                <span class="shop-status-pill is-${escapeHtml(proj.status)}"><i></i>${escapeHtml(st.label)}</span>
                ${proj.year ? `<span class="shop-year-glass">${escapeHtml(proj.year)}</span>` : ""}
              </div>
              <span class="shop-expand-hint" aria-hidden="true">展开 ▸</span>
            </div>

            <div class="shop-card-body">
              <div class="shop-card-kicker">
                <span class="prj-code">${escapeHtml(proj.code)}</span>
              </div>
              <h2>${escapeHtml(proj.name)}</h2>
              <p class="shop-card-tagline">${escapeHtml(proj.tagline)}</p>
              <ul class="prj-tags">${proj.techStack.map((t) => `<li>${escapeHtml(t)}</li>`).join("")}</ul>
            </div>

            ${repoHref ? `<footer class="shop-card-foot">
              <a class="shop-buy-btn" href="${escapeHtml(repoHref)}" target="_blank" rel="noopener noreferrer">
                <span class="shop-buy-label">
                  <svg class="icon" aria-hidden="true"><use href="#i-github"/></svg>
                  <span>前往 GitHub</span>
                </span>
                <span class="shop-buy-tag">OPEN ↗</span>
              </a>
            </footer>` : ""}
          </div>

          <div class="shop-card-detail" aria-hidden="true">
            <div class="shop-detail-inner">
              <div class="shop-detail-head">
                <span class="shop-detail-kicker">SPEC // ${escapeHtml(proj.code)}</span>
                <button class="shop-detail-close" type="button" data-collapse-card aria-label="收起详情">×</button>
              </div>

              ${proj.specs?.length ? `<div class="shop-specs">${proj.specs.map((s) => `
                <div class="shop-spec"><span>${escapeHtml(s.label)}</span><strong>${escapeHtml(s.value)}</strong></div>`).join("")}</div>` : ""}

              <p class="shop-detail-desc">${escapeHtml(proj.description)}</p>

              ${(proj.demoUrl || related) ? `<div class="shop-detail-extras">
                ${proj.demoUrl ? `<a class="shop-extra-link is-demo" href="${escapeHtml(proj.demoUrl)}" target="_blank" rel="noopener noreferrer">在线访问 ↗</a>` : ""}
                ${related ? `<a class="prj-post-link" data-blog-link href="${escapeHtml(postHref(related.slug))}">关联笔记：${escapeHtml(related.title)} →</a>` : ""}
              </div>` : ""}
            </div>
          </div>
        </div>
      </article>`;
    }).join("") || '<p class="projects-empty">该分类下暂无陈列项目</p>';

    trackEl.scrollTo({ left: 0, behavior: "auto" });
  }

  /** 按当前状态向服务端拉取项目列表，并取消上一次未完成的筛选请求。 */
  async function refreshProjects({ animate = false } = {}) {
    loadController?.abort();
    const controller = new AbortController();
    loadController = controller;
    const reqId = ++loadSeq;

    const items = await loadProjects(activeStatus, controller.signal);
    if (reqId !== loadSeq) return;
    currentProjects = items;
    if (!activeStatus) allCount = items.length;
    renderProjects({ animate });
  }

  /** 首次进入项目空间时并行加载项目列表与履历；已加载后直接复用现有 DOM，避免重复重建卡片与封面图。 */
  async function ensureLoaded() {
    if (loadedOnce) return;
    const controller = new AbortController();
    const [projRes, tlRes] = await Promise.all([
      loadProjects(activeStatus, controller.signal),
      loadTimeline(controller.signal),
    ]);
    currentProjects = projRes;
    if (!activeStatus) allCount = projRes.length;
    timelineEntries = tlRes;
    loadedOnce = true;
    renderProjects({ animate: false });
    renderTimeline();
  }

  function stepShelf(dir) {
    const first = trackEl.querySelector(".shop-card:not(.is-expanded)") ?? trackEl.querySelector(".shop-card");
    const step = (first?.getBoundingClientRect().width ?? 340) + 22;
    trackEl.scrollBy({ left: dir * step, behavior: "smooth" });
  }

  filtersEl.addEventListener("click", (event) => {
    const btn = event.target.closest("[data-status]");
    if (!btn) return;
    activeStatus = btn.dataset.status;
    for (const chip of filtersEl.querySelectorAll("[data-status]")) {
      chip.classList.toggle("is-active", chip.dataset.status === activeStatus);
    }
    refreshProjects({ animate: true }).catch((err) => {
      if (!isAbortError(err)) trackEl.innerHTML = '<p class="projects-empty">项目加载失败，请稍后重试</p>';
    });
  });

  root.querySelectorAll("[data-shop-step]").forEach((btn) => {
    btn.addEventListener("click", () => stepShelf(Number(btn.dataset.shopStep)));
  });

  // 鼠标纵向滚轮自然映射为货架横向滑动
  trackEl.addEventListener("wheel", (event) => {
    if (Math.abs(event.deltaY) <= Math.abs(event.deltaX)) return;
    const maxScroll = trackEl.scrollWidth - trackEl.clientWidth;
    if (maxScroll <= 2) return;
    event.preventDefault();
    trackEl.scrollLeft += event.deltaY * 1.05;
  }, { passive: false });

  // 拖拽平移（超过 6px 视为拖动，不误触卡片展开）
  let dragStartX = 0;
  let dragStartScroll = 0;
  let dragging = false;
  let dragged = false;

  trackEl.addEventListener("pointerdown", (event) => {
    if (event.pointerType === "touch" || trackEl.scrollWidth <= trackEl.clientWidth + 2) return;
    if (event.button !== 0 || event.target.closest("a, button")) return;
    dragging = true;
    dragged = false;
    dragStartX = event.clientX;
    dragStartScroll = trackEl.scrollLeft;
  });

  trackEl.addEventListener("pointermove", (event) => {
    if (!dragging) return;
    const dx = event.clientX - dragStartX;
    if (Math.abs(dx) > 6) {
      dragged = true;
      trackEl.classList.add("is-dragging");
      trackEl.scrollLeft = dragStartScroll - dx;
    }
  });

  const endDrag = () => {
    if (!dragging) return;
    dragging = false;
    trackEl.classList.remove("is-dragging");
  };
  trackEl.addEventListener("pointerup", endDrag);
  trackEl.addEventListener("pointercancel", endDrag);
  trackEl.addEventListener("pointerleave", endDrag);

  trackEl.addEventListener("click", (event) => {
    if (dragged) {
      dragged = false;
      return;
    }
    if (event.target.closest("a")) return;
    if (event.target.closest("[data-collapse-card]")) {
      setExpanded("");
      return;
    }
    const card = event.target.closest(".shop-card[data-project-id]");
    if (card) setExpanded(card.dataset.projectId);
  });

  trackEl.addEventListener("keydown", (event) => {
    if (event.key === "Escape" && expandedId) {
      event.preventDefault();
      setExpanded("");
    } else if (event.key === "ArrowRight") {
      event.preventDefault();
      stepShelf(1);
    } else if (event.key === "ArrowLeft") {
      event.preventDefault();
      stepShelf(-1);
    } else if (event.key === "Enter" || event.key === " ") {
      const card = event.target.closest(".shop-card[data-project-id]");
      if (card && !event.target.closest("a, button")) {
        event.preventDefault();
        setExpanded(card.dataset.projectId);
      }
    }
  });

  return {
    ensureLoaded,
    refreshFallbackLinks() {
      const nextFallback = getFallbackRepoUrl?.() || "";
      if (loadedOnce && nextFallback !== lastFallbackRepo) {
        renderProjects({ animate: false });
      }
    },
  };
}
