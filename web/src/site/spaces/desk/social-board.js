/**
 * 书桌拟物挂绳社媒账号与通讯频道链接板（支持一键复制回弹反馈与站内路由跳转）。
 */
import { escapeHtml } from "../../../shared/dom/html.ts";
import { icon } from "../../../shared/dom/icons.ts";

export function mountSocialBoard(root, { hrefFor }) {
  if (!root) return { render() {} };

  function render(links = []) {
    root.innerHTML = `<div class="social-lanyard" aria-hidden="true"></div>
      <div class="social-stripe">
        <span class="social-stripe-id">COMMS // 0${links.length}</span>
        <span class="social-online"><i></i>ONLINE</span>
      </div>
      ${links.length ? `<ul class="social-list">${links.map((item) => {
        if (item.action === "copy") {
          return `<li>
            <button class="social-row is-tone-${escapeHtml(item.tone)}" type="button" data-copy-value="${escapeHtml(item.copyValue)}" data-copy-default="${escapeHtml(item.label)}" title="点击复制 ${escapeHtml(item.copyValue)}">
              <span class="social-ico" aria-hidden="true">${icon(item.icon)}</span>
              <span class="social-txt"><b data-copy-label>${escapeHtml(item.label)}</b></span>
              <span class="social-act" aria-hidden="true">⧉</span>
            </button>
          </li>`;
        }
        if (item.action === "route") {
          const targetHref = /^https?:\/\//i.test(item.href) ? item.href : hrefFor(item.href);
          return `<li>
            <a class="social-row is-route is-tone-${escapeHtml(item.tone)}" data-blog-link href="${escapeHtml(targetHref)}" title="进入左侧隐藏房间 · 罗德岛通行证">
              <span class="social-ico" aria-hidden="true">${icon(item.icon)}</span>
              <span class="social-txt"><b>${escapeHtml(item.label)}</b></span>
              <span class="social-act is-left-arrow" aria-hidden="true">←</span>
            </a>
          </li>`;
        }
        return `<li>
          <a class="social-row is-tone-${escapeHtml(item.tone)}" href="${escapeHtml(item.href)}" target="_blank" rel="noopener noreferrer" title="${escapeHtml(item.handle || item.label)}">
            <span class="social-ico" aria-hidden="true">${icon(item.icon)}</span>
            <span class="social-txt"><b>${escapeHtml(item.label)}</b></span>
            <span class="social-act" aria-hidden="true">↗</span>
          </a>
        </li>`;
      }).join("")}</ul>` : `<div class="desk-empty-card">暂无公开联系渠道</div>`}
      <div class="social-foot" aria-hidden="true">
        <span class="social-barcode"></span>
        <span class="social-code">LINK // OK</span>
      </div>`;
  }

  root.addEventListener("click", async (event) => {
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
    if (labelEl) labelEl.textContent = "已复制";
    if (actEl) actEl.textContent = "✓";
    clearTimeout(btn._copyTimer);
    btn._copyTimer = setTimeout(() => {
      btn.classList.remove("is-copied");
      if (labelEl) labelEl.textContent = btn.dataset.copyDefault;
      if (actEl) actEl.textContent = "⧉";
    }, 1800);
  });

  return { render };
}
