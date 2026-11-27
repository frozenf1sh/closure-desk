import { escapeHtml } from "../blog/markup.js";
import { mountDeskCanvas } from "../desk/desk-bg.js";
import { isAbortError } from "../api/client.ts";
import { PROJECT_STATUS } from "./data.js";

/**
 * 未配置实景 coverUrl 时，生成与首页清透纸感书桌一致的 16:10 定制橱窗封面画。
 * 一旦后台注入真实 R2 封面图，卡片会自动无缝切换为 <img>。
 */
function buildCoverPoster(proj) {
  if (proj.schematic === "backend") {
    return `<svg class="shop-poster" viewBox="0 0 400 250" preserveAspectRatio="xMidYMid slice" aria-hidden="true">
      <defs>
        <linearGradient id="bg-be" x1="0" y1="0" x2="1" y2="1">
          <stop offset="0%" stop-color="var(--poster-bg1, #eef0ff)"/><stop offset="100%" stop-color="var(--poster-bg2, #e2f3ff)"/>
        </linearGradient>
      </defs>
      <rect width="400" height="250" fill="url(#bg-be)"/>
      <g opacity=".42" stroke="#5662f0" stroke-width="1.2" stroke-dasharray="3 4" fill="none">
        <path d="M126 125 H176 V82 H210"/><path d="M126 125 H176 V168 H210"/>
        <path d="M312 82 H340 V125 H362"/><path d="M312 168 H340 V125"/>
      </g>
      <g>
        <rect x="36" y="92" width="90" height="66" rx="10" fill="var(--poster-card, #ffffff)" stroke="#5662f0" stroke-width="1.6"/>
        <rect x="36" y="92" width="90" height="18" rx="10" fill="#5662f0"/>
        <rect x="36" y="102" width="90" height="8" fill="#5662f0"/>
        <circle cx="48" cy="101" r="2.5" fill="#1ed8cc"/><circle cx="57" cy="101" r="2.5" fill="#ff3e9d"/>
        <text x="48" y="131" fill="var(--poster-ink, #1b213b)" font-family="SFMono-Regular,Consolas,monospace" font-size="11" font-weight="700">RPC</text>
        <text x="48" y="146" fill="var(--poster-sub, #6b7499)" font-family="SFMono-Regular,Consolas,monospace" font-size="8.5">PROTOBUF</text>
      </g>
      <g>
        <rect x="210" y="48" width="104" height="66" rx="10" fill="var(--poster-card, #ffffff)" stroke="#4651d8" stroke-width="1.6"/>
        <rect x="210" y="48" width="104" height="5" rx="2.5" fill="#1ed8cc"/>
        <text x="224" y="76" fill="var(--poster-ink, #1b213b)" font-family="SFMono-Regular,Consolas,monospace" font-size="11" font-weight="700">POSTGRES</text>
        <rect x="224" y="86" width="66" height="6" rx="3" fill="var(--poster-bar, #dfe3fc)"/>
        <rect x="224" y="97" width="44" height="6" rx="3" fill="#1ed8cc" opacity=".45"/>
      </g>
      <g>
        <rect x="210" y="136" width="104" height="66" rx="10" fill="var(--poster-card, #ffffff)" stroke="#ff3e9d" stroke-width="1.6"/>
        <rect x="210" y="136" width="104" height="5" rx="2.5" fill="#ff3e9d"/>
        <text x="224" y="164" fill="var(--poster-ink, #1b213b)" font-family="SFMono-Regular,Consolas,monospace" font-size="11" font-weight="700">R2 MEDIA</text>
        <rect x="224" y="174" width="72" height="6" rx="3" fill="#ff3e9d" opacity=".32"/>
        <rect x="224" y="185" width="52" height="6" rx="3" fill="var(--poster-bar, #e5e8ff)"/>
      </g>
      <circle cx="176" cy="125" r="5" fill="#5662f0"/>
      <circle cx="340" cy="125" r="5" fill="#1ed8cc"/>
    </svg>`;
  }

  if (proj.schematic === "k8s") {
    return `<svg class="shop-poster" viewBox="0 0 400 250" preserveAspectRatio="xMidYMid slice" aria-hidden="true">
      <defs>
        <linearGradient id="bg-k8s" x1="0" y1="0" x2="1" y2="1">
          <stop offset="0%" stop-color="var(--poster-bg2, #e8f7f9)"/><stop offset="100%" stop-color="var(--poster-bg1, #eaeeff)"/>
        </linearGradient>
      </defs>
      <rect width="400" height="250" fill="url(#bg-k8s)"/>
      <polygon points="94,70 138,95 138,145 94,170 50,145 50,95" fill="var(--poster-card, #ffffff)" stroke="#1ed8cc" stroke-width="2"/>
      <polygon points="94,86 124,103 124,137 94,154 64,137 64,103" fill="var(--poster-soft, #eef0fe)" stroke="#5662f0" stroke-width="1.4"/>
      <circle cx="94" cy="120" r="10" fill="#5662f0"/><circle cx="94" cy="120" r="4" fill="#1ed8cc"/>
      <g>
        <rect x="164" y="54" width="198" height="142" rx="11" fill="#161b36" stroke="#4651d8" stroke-width="1.6"/>
        <rect x="164" y="54" width="198" height="22" rx="11" fill="#4651d8"/>
        <rect x="164" y="66" width="198" height="10" fill="#4651d8"/>
        <circle cx="179" cy="65" r="3" fill="#1ed8cc"/><circle cx="190" cy="65" r="3" fill="#ff3e9d"/><circle cx="201" cy="65" r="3" fill="#f5cc2e"/>
        <text x="218" y="69" fill="#ffffff" font-family="SFMono-Regular,Consolas,monospace" font-size="9" font-weight="700">PODLENS // WATCH</text>
        <rect x="180" y="92" width="10" height="10" rx="5" fill="#1ed8cc"/>
        <rect x="198" y="94" width="112" height="6" rx="3" fill="#7c8cff" opacity=".8"/>
        <rect x="320" y="94" width="26" height="6" rx="3" fill="#1ed8cc" opacity=".7"/>
        <rect x="180" y="116" width="10" height="10" rx="5" fill="#ff3e9d"/>
        <rect x="198" y="118" width="92" height="6" rx="3" fill="#ff84c0" opacity=".85"/>
        <rect x="320" y="118" width="26" height="6" rx="3" fill="#ff3e9d" opacity=".75"/>
        <rect x="180" y="140" width="10" height="10" rx="5" fill="#1ed8cc"/>
        <rect x="198" y="142" width="104" height="6" rx="3" fill="#7c8cff" opacity=".65"/>
        <rect x="180" y="164" width="166" height="16" rx="5" fill="#232b52"/>
        <rect x="188" y="170" width="84" height="4" rx="2" fill="#1ed8cc"/>
      </g>
    </svg>`;
  }

  if (proj.schematic === "graphics") {
    return `<svg class="shop-poster" viewBox="0 0 400 250" preserveAspectRatio="xMidYMid slice" aria-hidden="true">
      <defs>
        <linearGradient id="bg-gfx" x1="0" y1="0" x2="1" y2="1">
          <stop offset="0%" stop-color="var(--poster-bg1, #f1edff)"/><stop offset="100%" stop-color="var(--poster-bg2, #e5f4ff)"/>
        </linearGradient>
        <radialGradient id="sphere-pbr" cx="35%" cy="32%" r="65%">
          <stop offset="0%" stop-color="#ffffff"/><stop offset="35%" stop-color="#8b96ff"/>
          <stop offset="78%" stop-color="#404ad8"/><stop offset="100%" stop-color="#222878"/>
        </radialGradient>
      </defs>
      <rect width="400" height="250" fill="url(#bg-gfx)"/>
      <ellipse cx="206" cy="196" rx="86" ry="18" fill="#4651d8" opacity=".18"/>
      <circle cx="200" cy="122" r="78" fill="none" stroke="#6d78ff" stroke-width="1.2" stroke-dasharray="5 5" opacity=".5"/>
      <ellipse cx="200" cy="122" rx="108" ry="34" transform="rotate(-18 200 122)" fill="none" stroke="#1ed8cc" stroke-width="1.8" opacity=".76"/>
      <circle cx="200" cy="122" r="56" fill="url(#sphere-pbr)" stroke="rgba(255,255,255,0.85)" stroke-width="2"/>
      <path d="M168 92 Q200 124 242 98" fill="none" stroke="#ff7cc0" stroke-width="1.5" opacity=".85"/>
      <polygon points="200,72 242,146 158,146" fill="none" stroke="#ffffff" stroke-width="1.2" opacity=".48"/>
      <circle cx="288" cy="76" r="7" fill="#ff3e9d"/>
      <circle cx="114" cy="162" r="6" fill="#1ed8cc"/>
    </svg>`;
  }

  return `<svg class="shop-poster" viewBox="0 0 400 250" preserveAspectRatio="xMidYMid slice" aria-hidden="true">
    <defs>
      <linearGradient id="bg-desk" x1="0" y1="0" x2="1" y2="1">
        <stop offset="0%" stop-color="var(--poster-bg1, #eef0ff)"/><stop offset="100%" stop-color="var(--poster-bg2, #e5f7f8)"/>
      </linearGradient>
    </defs>
    <rect width="400" height="250" fill="url(#bg-desk)"/>
    <g stroke="#5662f0" stroke-width="1.4" opacity=".32" fill="none">
      <path d="M118 68 Q186 112 292 86"/><path d="M118 68 Q140 144 218 178"/><path d="M292 86 Q254 148 218 178"/>
    </g>
    <g transform="translate(46,44)">
      <rect width="144" height="92" rx="9" fill="#161c38" stroke="#4651d8" stroke-width="1.6"/>
      <rect width="144" height="19" rx="9" fill="#5662f0"/>
      <rect y="11" width="144" height="8" fill="#5662f0"/>
      <rect y="19" width="144" height="2" fill="#ff3e9d"/>
      <text x="12" y="13" fill="#ffffff" font-family="SFMono-Regular,Consolas,monospace" font-size="8" font-weight="800">CLOSURE // ZOOT</text>
      <rect x="14" y="34" width="64" height="6" rx="3" fill="#1ed8cc"/>
      <rect x="14" y="48" width="96" height="5" rx="2.5" fill="#8997ff" opacity=".72"/>
      <rect x="14" y="60" width="78" height="5" rx="2.5" fill="#8997ff" opacity=".48"/>
      <rect x="14" y="73" width="32" height="5" rx="2.5" fill="#ff3e9d"/>
    </g>
    <g transform="translate(232,46) rotate(4)">
      <rect x="6" y="6" width="112" height="122" rx="6" fill="var(--poster-bar, #dfe4fc)" stroke="#6d78d8" stroke-width="1.2" opacity=".7"/>
      <rect width="112" height="122" rx="6" fill="var(--poster-card, #ffffff)" stroke="#5662f0" stroke-width="1.5"/>
      <rect x="9" y="10" width="94" height="82" rx="4" fill="var(--poster-soft, #d9e8ff)"/>
      <circle cx="42" cy="40" r="14" fill="#5662f0" opacity=".32"/>
      <path d="M12 88 L46 52 L72 74 L86 60 L102 88 Z" fill="#5662f0" opacity=".4"/>
      <rect x="14" y="102" width="48" height="5" rx="2.5" fill="var(--poster-bar, #c5ccef)"/>
    </g>
    <g transform="translate(76,154)">
      <rect width="148" height="54" rx="9" fill="var(--poster-card, #ffffff)" stroke="#4651d8" stroke-width="1.5"/>
      <circle cx="32" cy="27" r="18" fill="#1b2247" stroke="#1ed8cc" stroke-width="2"/>
      <circle cx="32" cy="27" r="6" fill="var(--poster-card, #ffffff)"/>
      <rect x="62" y="16" width="66" height="6" rx="3" fill="#5662f0"/>
      <rect x="62" y="29" width="44" height="5" rx="2.5" fill="#ff3e9d" opacity=".74"/>
    </g>
  </svg>`;
}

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

    if (expandedCard) {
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
