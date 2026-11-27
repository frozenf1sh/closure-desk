import { escapeHtml } from "../blog/markup.js";
import { mountDeskCanvas } from "../desk/desk-bg.js";
import { mountTilt } from "../desk/terminal-tilt.js";
import { friendPasses, ownerPass } from "./data.js";

const WATERMARK_SVG = `<svg class="ri-pass-watermark" viewBox="0 0 180 180" aria-hidden="true">
  <polygon points="90,12 168,90 90,168 12,90" fill="none" stroke="currentColor" stroke-width="5"/>
  <polygon points="90,34 146,90 90,146 34,90" fill="none" stroke="currentColor" stroke-width="2.5" stroke-dasharray="6 5"/>
  <path d="M90 50 L118 90 L90 130 L62 90 Z" fill="currentColor" opacity="0.28"/>
  <path d="M90 24 V52 M90 128 V156 M24 90 H52 M128 90 H156" stroke="currentColor" stroke-width="3"/>
</svg>`;

const EMBLEM_SVG = `<svg viewBox="0 0 28 28" aria-hidden="true">
  <path d="M14 3 L25 14 L14 25 L3 14 Z" fill="none" stroke="currentColor" stroke-width="2"/>
  <path d="M14 8.5 L19.5 14 L14 19.5 L8.5 14 Z" fill="currentColor"/>
</svg>`;

function renderChrome(serialLabel) {
  return `
    <div class="ri-pass-glare" aria-hidden="true"></div>
    <div class="ri-pass-holo" aria-hidden="true"></div>
    <div class="ri-pass-top" aria-hidden="true">
      <span class="ri-pass-tab is-l"></span>
      <span class="ri-pass-slot"></span>
      <span class="ri-pass-tab is-r"></span>
    </div>
    <div class="ri-pass-left-rail" aria-hidden="true">
      <span class="ri-pass-vert-brand">RHODES ISLAND</span>
      <div class="ri-pass-left-foot">
        <span class="ri-pass-barcode"></span>
        <span class="ri-pass-serial">${escapeHtml(serialLabel)}</span>
      </div>
    </div>
    <div class="ri-pass-right-rail" aria-hidden="true">
      <span class="ri-pass-chevrons">»»»</span>
      <span class="ri-pass-inc">RHODES ISLAND INC.</span>
    </div>`;
}

function renderFriendCard(friend) {
  const domain = escapeHtml(friend.domain || friend.url.replace(/^https?:\/\//i, "").replace(/\/.*$/, ""));
  return `<div class="ri-pass-wrap" data-pass-tilt>
    <div class="ri-pass-shadow" aria-hidden="true"></div>
    <a class="ri-pass is-friend is-tone-${escapeHtml(friend.tone || "indigo")}" href="${escapeHtml(friend.url)}" target="_blank" rel="noopener noreferrer" aria-label="访问友链 ${escapeHtml(friend.name)}">
      ${renderChrome(`PASS // ${friend.serial}`)}
      <div class="ri-pass-stage">
        <div class="ri-pass-photo-frame">
          <img class="ri-pass-avatar" src="${escapeHtml(friend.avatar)}" alt="${escapeHtml(friend.name)}" loading="lazy" decoding="async">
          <span class="ri-pass-photo-sheen" aria-hidden="true"></span>
          <span class="ri-pass-photo-tag" aria-hidden="true">${escapeHtml(friend.code)}</span>
        </div>
        <div class="ri-pass-plate">
          ${WATERMARK_SVG}
          <div class="ri-pass-plate-head">
            <strong class="ri-pass-title">${escapeHtml(friend.name)}</strong>
            <span class="ri-pass-sub">ARKNIGHTS · ${escapeHtml(friend.role || "FRIEND PASS")}</span>
            <span class="ri-pass-domain">${domain}</span>
          </div>
          <div class="ri-pass-plate-foot">
            <span class="ri-pass-emblem" aria-hidden="true">${EMBLEM_SVG}</span>
            <span class="ri-pass-caption">
              <b>RHODES // ALLY</b>
              <em>CLOSURE DESK</em>
            </span>
            <span class="ri-pass-go" aria-hidden="true">OPEN ↗</span>
          </div>
        </div>
      </div>
    </a>
  </div>`;
}

function renderOwnerCard(profile) {
  const email = profile?.email || "frozenfish233@outlook.com";
  const siteUrl = profile?.siteUrl || "https://frozenf1sh.top/";
  const siteName = profile?.siteName || "冻鱼的小站";
  const displayName = ownerPass.name;
  const enName = (ownerPass.enName || profile?.username || "felix").toUpperCase();
  const cardCopyPayload = [
    `名称：${siteName}（${displayName} / ${enName}）`,
    `网址：${siteUrl}`,
    `邮箱：${email}`,
  ].join("\n");

  return `<div class="ri-pass-wrap is-owner-wrap" data-pass-tilt>
    <div class="ri-pass-shadow" aria-hidden="true"></div>
    <article class="ri-pass is-owner is-tone-${escapeHtml(ownerPass.tone)}" aria-label="站主本站通行证">
      ${renderChrome(`OWNER // ${ownerPass.serial}`)}
      <div class="ri-pass-stage">
        <div class="ri-pass-photo-frame">
          <img class="ri-pass-avatar" src="${escapeHtml(ownerPass.avatar)}" alt="${escapeHtml(displayName)}" loading="lazy" decoding="async">
          <span class="ri-pass-photo-sheen" aria-hidden="true"></span>
          <span class="ri-pass-photo-tag" aria-hidden="true">${escapeHtml(ownerPass.code)}</span>
        </div>
        <div class="ri-pass-plate">
          ${WATERMARK_SVG}
          <div class="ri-pass-plate-head">
            <div class="ri-pass-owner-names">
              <strong class="ri-pass-title">${escapeHtml(enName)}</strong>
              <span class="ri-pass-cn-pill">${escapeHtml(displayName)}</span>
            </div>
            <span class="ri-pass-sub">CLOSURE.DESK · SITE PASS</span>
            <button class="ri-pass-email-btn" type="button" data-pass-copy="${escapeHtml(email)}" data-pass-copy-default="${escapeHtml(email)}" title="点击复制邮箱">
              <span class="ri-pass-email-txt" data-pass-copy-label>${escapeHtml(email)}</span>
              <span class="ri-pass-email-act" aria-hidden="true">⧉</span>
            </button>
          </div>

          <ul class="ri-pass-interests" aria-label="站主爱好">
            ${ownerPass.interests.map((tag) => `<li>${escapeHtml(tag)}</li>`).join("")}
          </ul>

          <div class="ri-pass-plate-foot">
            <span class="ri-pass-emblem" aria-hidden="true">${EMBLEM_SVG}</span>
            <span class="ri-pass-caption">
              <b>RHODES // OWNER</b>
              <em>${escapeHtml(siteName)}</em>
            </span>
            <button class="ri-pass-copy-btn" type="button" data-pass-copy="${escapeHtml(cardCopyPayload)}" data-pass-copy-default="复制名片">
              <span data-pass-copy-label>复制名片</span>
            </button>
          </div>
        </div>
      </div>
    </article>
  </div>`;
}

/**
 * 挂载书桌左侧隐藏房间「罗德岛通行证（/friends/）」：
 * - 友链与站主名片均采用明日方舟亚克力通行证竖卡语言（1:1 头像视窗 + 斜切全息色块）；
 * - 每张通行证挂载与桌面终端同源的 3D 鼠标跟随浮动倾斜与全息高光。
 */
export function mountFriendsSpace(root, { getProfile, onBackToDesk } = {}) {
  if (!root) return { refreshProfile() {} };

  root.innerHTML = `<div class="friends-surface" id="friends-surface">
    <canvas class="desk-canvas friends-canvas" id="friends-canvas" aria-hidden="true"></canvas>
    <div class="desk-mat-marks" aria-hidden="true">
      <span class="mat-corner is-tl"></span>
      <span class="mat-corner is-tr"></span>
      <span class="mat-corner is-bl"></span>
      <span class="mat-corner is-br"></span>
      <span class="mat-label-tl">RHODES ISLAND · PASS ARCHIVE</span>
      <span class="mat-label-bl">LEFT WING // RHODES PASS</span>
    </div>

    <div class="friends-shell">
      <header class="friends-header">
        <div class="shop-title-group">
          <span class="shop-promo-badge">★ PASS</span>
          <h1 class="shop-heading">罗德岛通行证</h1>
          <span class="shop-count-pill">FRIENDS // ${String(friendPasses.length).padStart(2, "0")}</span>
        </div>

        <button class="friends-back-btn" type="button" data-friends-back>
          <span>返回书桌</span>
          <span class="friends-back-arrow" aria-hidden="true">→</span>
        </button>
      </header>

      <div class="friends-gallery" id="friends-gallery">
        <section class="friends-bay is-allies" aria-label="好友通行证">
          <div class="friends-bay-head">
            <span class="friends-bay-dot"></span>
            <h2>好友通行证</h2>
            <span class="friends-bay-code">ALLIES // ${String(friendPasses.length).padStart(2, "0")}</span>
          </div>
          <div class="friends-grid" id="friends-list"></div>
        </section>

        <section class="friends-bay is-owner" aria-label="本站名片">
          <div class="friends-bay-head">
            <span class="friends-bay-dot is-cyan"></span>
            <h2>本站名片</h2>
            <span class="friends-bay-code">HOST // PASS</span>
          </div>
          <div class="friends-grid" id="friends-owner-slot"></div>
        </section>
      </div>
    </div>
  </div>`;

  const surface = root.querySelector("#friends-surface");
  const canvas = root.querySelector("#friends-canvas");
  const friendsListEl = root.querySelector("#friends-list");
  const ownerSlotEl = root.querySelector("#friends-owner-slot");

  mountDeskCanvas(canvas, surface, { count: 44, speed: 0.85 });

  function bindTilts(container) {
    container.querySelectorAll("[data-pass-tilt]").forEach((el) => {
      mountTilt(el, { maxRx: 7.5, maxRy: 9.5, dampFocusedInput: false });
    });
  }

  friendsListEl.innerHTML = friendPasses.map(renderFriendCard).join("");
  bindTilts(friendsListEl);

  function renderOwner() {
    ownerSlotEl.innerHTML = renderOwnerCard(getProfile?.());
    bindTilts(ownerSlotEl);
  }
  renderOwner();

  root.addEventListener("click", async (event) => {
    if (event.target.closest("[data-friends-back]")) {
      onBackToDesk?.();
      return;
    }

    const copyBtn = event.target.closest("[data-pass-copy]");
    if (!copyBtn) return;
    const val = copyBtn.dataset.passCopy;
    const labelEl = copyBtn.querySelector("[data-pass-copy-label]");
    const actEl = copyBtn.querySelector(".ri-pass-email-act");
    try {
      await navigator.clipboard?.writeText(val);
    } catch {
      /* 剪贴板权限不可用时静默回退 */
    }
    copyBtn.classList.add("is-copied");
    if (labelEl) labelEl.textContent = "已复制 ✓";
    if (actEl) actEl.textContent = "✓";
    clearTimeout(copyBtn._copyTimer);
    copyBtn._copyTimer = setTimeout(() => {
      copyBtn.classList.remove("is-copied");
      if (labelEl) labelEl.textContent = copyBtn.dataset.passCopyDefault;
      if (actEl) actEl.textContent = "⧉";
    }, 1800);
  });

  return {
    refreshProfile: renderOwner,
  };
}
