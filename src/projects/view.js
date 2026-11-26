import { escapeHtml } from "../blog/markup.js";
import { mountDeskCanvas } from "../desk/desk-bg.js";
import { PROJECT_STATUS, projects } from "./data.js";

const SCHEMATICS = {
  desk: `<svg viewBox="0 0 260 96" aria-hidden="true">
    <rect x="14" y="16" width="112" height="64" rx="5" fill="none" stroke="currentColor" stroke-width="1.4" opacity=".65"/>
    <rect x="14" y="16" width="112" height="14" rx="4" fill="currentColor" opacity=".2"/>
    <line x1="24" y1="42" x2="96" y2="42" stroke="currentColor" stroke-width="1.5" opacity=".45"/>
    <line x1="24" y1="54" x2="78" y2="54" stroke="currentColor" stroke-width="1.5" opacity=".35"/>
    <rect x="142" y="14" width="98" height="58" rx="4" transform="rotate(-2 191 43)" fill="none" stroke="currentColor" stroke-width="1.4" opacity=".7"/>
    <circle cx="164" cy="78" r="10" fill="none" stroke="#ff3e9d" stroke-width="1.5" opacity=".75"/>
    <circle cx="164" cy="78" r="3" fill="#1ed8cc"/>
  </svg>`,
  backend: `<svg viewBox="0 0 260 96" aria-hidden="true">
    <rect x="20" y="28" width="52" height="38" rx="5" fill="none" stroke="currentColor" stroke-width="1.4" opacity=".7"/>
    <rect x="104" y="16" width="56" height="28" rx="5" fill="currentColor" opacity=".16" stroke="currentColor" stroke-width="1.4"/>
    <rect x="104" y="54" width="56" height="28" rx="5" fill="none" stroke="#ff3e9d" stroke-width="1.4" opacity=".8"/>
    <rect x="190" y="28" width="50" height="38" rx="5" fill="none" stroke="#1ed8cc" stroke-width="1.4" opacity=".85"/>
    <path d="M72 47 H90 V30 H104 M90 47 V68 H104 M160 30 H176 V47 H190 M160 68 H176 V47" fill="none" stroke="currentColor" stroke-width="1.3" stroke-dasharray="3 3" opacity=".6"/>
  </svg>`,
  k8s: `<svg viewBox="0 0 260 96" aria-hidden="true">
    <polygon points="74,16 106,34 106,66 74,84 42,66 42,34" fill="currentColor" opacity=".12" stroke="currentColor" stroke-width="1.4"/>
    <circle cx="74" cy="50" r="9" fill="none" stroke="#1ed8cc" stroke-width="1.6"/>
    <rect x="132" y="22" width="106" height="14" rx="3" fill="none" stroke="currentColor" stroke-width="1.3" opacity=".6"/>
    <rect x="132" y="43" width="84" height="14" rx="3" fill="none" stroke="#ff3e9d" stroke-width="1.3" opacity=".75"/>
    <rect x="132" y="64" width="96" height="14" rx="3" fill="none" stroke="#1ed8cc" stroke-width="1.3" opacity=".75"/>
  </svg>`,
  graphics: `<svg viewBox="0 0 260 96" aria-hidden="true">
    <polygon points="94,16 140,40 140,78 94,54" fill="currentColor" opacity=".12" stroke="currentColor" stroke-width="1.3"/>
    <polygon points="94,16 48,40 48,78 94,54" fill="none" stroke="#ff3e9d" stroke-width="1.3" opacity=".75"/>
    <line x1="94" y1="54" x2="94" y2="8" stroke="#1ed8cc" stroke-width="1.6"/>
    <circle cx="194" cy="48" r="24" fill="none" stroke="currentColor" stroke-width="1.3" stroke-dasharray="4 3" opacity=".6"/>
    <polygon points="194,28 214,62 174,62" fill="none" stroke="#1ed8cc" stroke-width="1.4"/>
  </svg>`,
};

/** 挂载「项目 LAB」展示空间：可露希尔工程蓝图风陈列板、状态快筛、关联文章直跳与粒子背景。 */
export function mountProjectsSpace(root, { posts, postHref, onBackToDesk }) {
  if (!root) return;
  const postBySlug = new Map((posts ?? []).map((p) => [p.slug, p]));
  let activeStatus = "";

  root.innerHTML = `<div class="projects-surface" id="projects-surface">
      <canvas class="desk-canvas projects-canvas" id="projects-canvas" aria-hidden="true"></canvas>
      <div class="projects-shell">
        <header class="projects-header">
          <div class="projects-head-left">
            <div class="projects-eyebrow">
              <span class="projects-stamp">ZOOT // LAB</span>
              <button class="projects-back" type="button" id="projects-back-btn">← 返回书桌</button>
            </div>
            <h1>项目与实验</h1>
            <p class="projects-sub">后端服务、终端工具、图形学实验与这个可露希尔个人书桌的演化记录。</p>
          </div>
          <div class="projects-filters" id="projects-filters" role="group" aria-label="按项目状态筛选">
            <button class="tag-chip is-active" type="button" data-status="">全部 ${projects.length}</button>
            <button class="tag-chip" type="button" data-status="active">运行中</button>
            <button class="tag-chip" type="button" data-status="wip">开发中</button>
            <button class="tag-chip" type="button" data-status="archived">归档</button>
          </div>
        </header>
        <div class="projects-grid" id="projects-grid"></div>
      </div>
    </div>`;

  const surface = root.querySelector("#projects-surface");
  const canvas = root.querySelector("#projects-canvas");
  const filtersEl = root.querySelector("#projects-filters");
  const gridEl = root.querySelector("#projects-grid");

  mountDeskCanvas(canvas, surface, { count: 48, speed: 0.9 });
  root.querySelector("#projects-back-btn")?.addEventListener("click", () => onBackToDesk?.());

  function render() {
    const items = activeStatus ? projects.filter((p) => p.status === activeStatus) : projects;
    gridEl.innerHTML = items.map((proj) => {
      const st = PROJECT_STATUS[proj.status] ?? PROJECT_STATUS.active;
      const related = proj.relatedPostSlug ? postBySlug.get(proj.relatedPostSlug) : null;
      const visual = proj.coverUrl
        ? `<img class="prj-cover-img" src="${escapeHtml(proj.coverUrl)}" alt="${escapeHtml(proj.name)}">`
        : `<div class="prj-schematic">${SCHEMATICS[proj.schematic] ?? SCHEMATICS.desk}</div>`;

      return `<article class="project-card" data-status="${escapeHtml(proj.status)}">
        <div class="prj-top">
          <span class="prj-code">${escapeHtml(proj.code)}</span>
          <span class="prj-status is-${escapeHtml(proj.status)}"><i></i>${escapeHtml(st.code)}</span>
          <span class="prj-year">${escapeHtml(proj.year)}</span>
        </div>
        <div class="prj-visual">${visual}</div>
        <div class="prj-body">
          <h2>${escapeHtml(proj.name)}</h2>
          <p class="prj-tagline">${escapeHtml(proj.tagline)}</p>
          <p class="prj-desc">${escapeHtml(proj.description)}</p>
          <ul class="prj-tags">${proj.techStack.map((t) => `<li>${escapeHtml(t)}</li>`).join("")}</ul>
        </div>
        <div class="prj-foot">
          <div class="prj-links">
            ${proj.repoUrl ? `<a class="prj-link" href="${escapeHtml(proj.repoUrl)}" target="_blank" rel="noopener noreferrer">GitHub ↗</a>` : ""}
            ${proj.demoUrl ? `<a class="prj-link is-demo" href="${escapeHtml(proj.demoUrl)}" target="_blank" rel="noopener noreferrer">在线访问 ↗</a>` : ""}
          </div>
          ${related ? `<a class="prj-post-link" data-blog-link href="${escapeHtml(postHref(related.slug))}">笔记：${escapeHtml(related.title)} →</a>` : ""}
        </div>
      </article>`;
    }).join("") || '<p class="projects-empty">该状态下暂无公开项目</p>';
  }

  filtersEl.addEventListener("click", (event) => {
    const btn = event.target.closest("[data-status]");
    if (!btn) return;
    activeStatus = btn.dataset.status;
    for (const chip of filtersEl.querySelectorAll("[data-status]")) {
      chip.classList.toggle("is-active", chip.dataset.status === activeStatus);
    }
    render();
  });

  render();
}
