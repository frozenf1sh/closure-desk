import { profile } from "../profile.js";

const entities = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };
export const escapeHtml = (value) => String(value).replace(/[&<>"']/g, (ch) => entities[ch]);

export function pageTitle({ space, slug }, post) {
  const brand = profile.siteName || profile.name;
  if (space === "desk") return `${brand} · 书桌`;
  if (space === "projects") return `项目 · ${brand}`;
  const title = slug ? post?.title ?? "找不到文章" : "文章";
  return `${title} · ${brand}`;
}

/** 计算文章字数（中文字符 + 英文词数）与预计阅读分钟数。 */
export function postStats(post) {
  const plain = String(post?.html ?? "")
    .replace(/<pre[\s\S]*?<\/pre>/gi, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/&[a-z#0-9]+;/gi, " ");
  const cjk = (plain.match(/[\u4e00-\u9fff]/g) ?? []).length;
  const latin = (plain.replace(/[\u4e00-\u9fff]/g, " ").match(/[A-Za-z0-9_]+/g) ?? []).length;
  const words = cjk + latin;
  const minutes = Math.max(1, Math.ceil(cjk / 320 + latin / 220));
  return { words, minutes };
}

export function postMeta(post) {
  return `<time datetime="${post.date}">${post.date}</time>${
    post.tags.map((tag) => `<span>${escapeHtml(tag)}</span>`).join("")
  }`;
}

export function articleMarkup(post, idPrefix = "reader", siteRoot = "./", options = {}) {
  const { docNum = "", prev = null, next = null, postHref = null, interactive = false } = options;
  const content = post.html.replaceAll("__POST_SITE_ROOT__", escapeHtml(siteRoot));
  let html = content;
  if (idPrefix) {
    for (const { id } of post.headings) {
      html = html.replace(`id="${escapeHtml(id)}"`, `id="${escapeHtml(`${idPrefix}-${id}`)}"`);
    }
  }

  const { words, minutes } = postStats(post);
  const tagMarkup = post.tags?.length
    ? `<div class="post-header-tags">${post.tags.map((tag) => (
      interactive
        ? `<button class="post-tag-pill" type="button" data-filter-tag="${escapeHtml(tag)}"># ${escapeHtml(tag)}</button>`
        : `<span class="post-tag-pill"># ${escapeHtml(tag)}</span>`
    )).join("")}</div>`
    : "";

  let pagerMarkup = "";
  if (interactive && postHref && (prev || next)) {
    const prevCard = prev
      ? `<a class="pager-card is-prev" data-blog-link href="${escapeHtml(postHref(prev.slug))}">
          <span class="pager-dir">← 上一篇</span>
          <strong class="pager-title">${escapeHtml(prev.title)}</strong>
          <time datetime="${prev.date}">${prev.date}</time>
        </a>`
      : `<div class="pager-card is-empty"><span class="pager-dir">← 上一篇</span><span class="pager-end">已是最新一篇</span></div>`;
    const nextCard = next
      ? `<a class="pager-card is-next" data-blog-link href="${escapeHtml(postHref(next.slug))}">
          <span class="pager-dir">下一篇 →</span>
          <strong class="pager-title">${escapeHtml(next.title)}</strong>
          <time datetime="${next.date}">${next.date}</time>
        </a>`
      : `<div class="pager-card is-empty"><span class="pager-dir">下一篇 →</span><span class="pager-end">已是最初一篇</span></div>`;
    pagerMarkup = `<nav class="post-pager" aria-label="相邻文章">${prevCard}${nextCard}</nav>`;
  }

  return `<article class="post">
    <div class="post-tape" aria-hidden="true"></div>
    <header class="post-header">
      <div class="post-header-top">
        <div class="post-header-id">
          ${docNum ? `<span class="post-doc-stamp">DOC // ${escapeHtml(docNum)}</span>` : ""}
          <time class="post-date" datetime="${post.date}">${post.date}</time>
        </div>
        <span class="post-stats">${words.toLocaleString("zh-CN")} 字 · 约 ${minutes} 分钟</span>
      </div>
      <h1 tabindex="-1">${escapeHtml(post.title)}</h1>
      ${tagMarkup}
    </header>
    <div class="post-body">${html}</div>
    ${pagerMarkup}
  </article>`;
}
