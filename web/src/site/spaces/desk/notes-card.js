/**
 * 书桌最新文章手账档案叠组件（展示最近 4 篇摘要及全站总数）。
 */
import { escapeHtml } from "../../../shared/dom/html.ts";

export function mountNotesCard(root, { hrefFor, postHref }) {
  function render(items, total, { emptyText = "暂无已发布文章" } = {}) {
    if (!root) return;
    const latest = (items ?? []).slice(0, 4);
    const count = Number.isFinite(total) ? total : latest.length;
    const lastDate = latest[0]?.date ?? "";
    root.innerHTML = `<div class="notes-clip" aria-hidden="true"></div>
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

  return { render };
}
