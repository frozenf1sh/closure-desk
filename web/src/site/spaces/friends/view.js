import { isAbortError } from "../../../shared/api/rpc-helpers.ts";
import { escapeHtml } from "../../../shared/dom/html.ts";
import { mountTilt } from "../../../shared/effects/card-tilt.js";
import { mountDeskCanvas } from "../../../shared/effects/particle-canvas.js";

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

function renderAvatar(url, alt, monogram) {
  if (url) {
    return `<img class="ri-pass-avatar" src="${escapeHtml(url)}" alt="${escapeHtml(alt)}" loading="lazy" decoding="async">`;
  }
  const initial = (monogram || alt || "R").trim().slice(0, 2).toUpperCase();
  return `<div class="ri-pass-avatar is-monogram" role="img" aria-label="${escapeHtml(alt)}"><span>${escapeHtml(initial)}</span></div>`;
}

function renderFriendCard(friend, idx) {
  const serial = String(idx + 1).padStart(2, "0");
  const code = `PASS // ${serial}`;
  const domain = escapeHtml(friend.domain || friend.url.replace(/^https?:\/\//i, "").replace(/^www\./i, "").replace(/\/.*$/, ""));
  const avatarUrl = friend.avatarUrl || "";
  return `<div class="ri-pass-wrap" data-pass-tilt>
    <div class="ri-pass-shadow" aria-hidden="true"></div>
    <a class="ri-pass is-friend is-tone-${escapeHtml(friend.tone || "indigo")}" href="${escapeHtml(friend.url)}" target="_blank" rel="noopener noreferrer" aria-label="访问友链 ${escapeHtml(friend.name)}">
      ${renderChrome(code)}
      <div class="ri-pass-stage">
        <div class="ri-pass-photo-frame">
          ${renderAvatar(avatarUrl, friend.name, friend.name)}
          <span class="ri-pass-photo-sheen" aria-hidden="true"></span>
          <span class="ri-pass-photo-tag" aria-hidden="true">${escapeHtml(code)}</span>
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

function renderOwnerCard(owner, profile) {
  const email = profile?.email || "";
  const siteUrl = profile?.siteUrl || "";
  const siteName = profile?.siteName || "";
  const displayName = owner?.name || profile?.name || "";
  const enName = (owner?.enName || profile?.username || "").toUpperCase();
  const primaryTitle = enName || displayName || siteName || "OWNER";
  const secondaryPill = enName && displayName ? displayName : "";
  const tone = owner?.tone || "cyan";
  const hobbies = owner?.hobbies?.length ? owner.hobbies : [];
  const avatarUrl = owner?.avatarUrl || "";
  const nameTag = [displayName, enName].filter(Boolean).join(" / ");
  const copyLines = [
    siteName || nameTag ? `名称：${siteName}${nameTag ? (siteName ? `（${nameTag}）` : nameTag) : ""}` : "",
    siteUrl ? `网址：${siteUrl}` : "",
    email ? `邮箱：${email}` : "",
  ].filter(Boolean);
  const cardCopyPayload = copyLines.join("\n");

  return `<div class="ri-pass-wrap is-owner-wrap" data-pass-tilt>
    <div class="ri-pass-shadow" aria-hidden="true"></div>
    <article class="ri-pass is-owner is-tone-${escapeHtml(tone)}" aria-label="站主本站通行证">
      ${renderChrome("OWNER // 00")}
      <div class="ri-pass-stage">
        <div class="ri-pass-photo-frame">
          ${renderAvatar(avatarUrl, displayName || primaryTitle, primaryTitle)}
          <span class="ri-pass-photo-sheen" aria-hidden="true"></span>
          <span class="ri-pass-photo-tag" aria-hidden="true">OWNER // 00</span>
        </div>
        <div class="ri-pass-plate">
          ${WATERMARK_SVG}
          <div class="ri-pass-plate-head">
            <div class="ri-pass-owner-names">
              <strong class="ri-pass-title">${escapeHtml(primaryTitle)}</strong>
              ${secondaryPill ? `<span class="ri-pass-cn-pill">${escapeHtml(secondaryPill)}</span>` : ""}
            </div>
            <span class="ri-pass-sub">CLOSURE.DESK · SITE PASS</span>
            ${email ? `<button class="ri-pass-email-btn" type="button" data-pass-copy="${escapeHtml(email)}" data-pass-copy-default="${escapeHtml(email)}" title="点击复制邮箱">
              <span class="ri-pass-email-txt" data-pass-copy-label>${escapeHtml(email)}</span>
              <span class="ri-pass-email-act" aria-hidden="true">⧉</span>
            </button>` : ""}
          </div>

          ${hobbies.length ? `<ul class="ri-pass-interests" aria-label="站主爱好">
            ${hobbies.map((tag) => `<li>${escapeHtml(tag)}</li>`).join("")}
          </ul>` : ""}

          <div class="ri-pass-plate-foot">
            <span class="ri-pass-emblem" aria-hidden="true">${EMBLEM_SVG}</span>
            <span class="ri-pass-caption">
              <b>RHODES // OWNER</b>
              <em>${escapeHtml(siteName || "CLOSURE DESK")}</em>
            </span>
            ${cardCopyPayload ? `<button class="ri-pass-copy-btn" type="button" data-pass-copy="${escapeHtml(cardCopyPayload)}" data-pass-copy-default="复制名片">
              <span data-pass-copy-label>复制名片</span>
            </button>` : ""}
          </div>
        </div>
      </div>
    </article>
  </div>`;
}

/**
 * 挂载书桌左侧「罗德岛通行证（/friends/）」空间：
 * - 进入空间时按需向后端 FriendsService 并行拉取友链列表与站主名片；
 * - 完全以服务端数据为准，未配置或接口不可用时展示清晰空态/错误提示。
 */
export function mountFriendsSpace(root, { getProfile, loadFriends, loadOwnerPass, onBackToDesk } = {}) {
  if (!root) return { ensureLoaded: async () => {}, refreshProfile() {} };

  let currentFriends = [];
  let currentOwner = null;
  let loadedOnce = false;
  let loadPromise = null;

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
          <span class="shop-count-pill" id="friends-count-pill">FRIENDS // 00</span>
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
            <span class="friends-bay-code" id="friends-bay-count">ALLIES // 00</span>
          </div>
          <div class="friends-grid" id="friends-list">
            <div class="desk-empty-card">正在读取友链通行证…</div>
          </div>
        </section>

        <section class="friends-bay is-owner" aria-label="本站名片">
          <div class="friends-bay-head">
            <span class="friends-bay-dot is-cyan"></span>
            <h2>本站名片</h2>
            <span class="friends-bay-code">HOST // PASS</span>
          </div>
          <div class="friends-grid" id="friends-owner-slot">
            <div class="desk-empty-card">正在读取本站名片…</div>
          </div>
        </section>
      </div>
    </div>
  </div>`;

  const surface = root.querySelector("#friends-surface");
  const canvas = root.querySelector("#friends-canvas");
  const countPillEl = root.querySelector("#friends-count-pill");
  const bayCountEl = root.querySelector("#friends-bay-count");
  const friendsListEl = root.querySelector("#friends-list");
  const ownerSlotEl = root.querySelector("#friends-owner-slot");

  mountDeskCanvas(canvas, surface, { count: 44, speed: 0.85 });

  function bindTilts(container) {
    container.querySelectorAll("[data-pass-tilt]").forEach((el) => {
      mountTilt(el, { maxRx: 7.5, maxRy: 9.5, dampFocusedInput: false });
    });
  }

  function renderFriends({ emptyText = "暂无收录友链" } = {}) {
    const countLabel = String(currentFriends.length).padStart(2, "0");
    if (countPillEl) countPillEl.textContent = `FRIENDS // ${countLabel}`;
    if (bayCountEl) bayCountEl.textContent = `ALLIES // ${countLabel}`;
    if (!currentFriends.length) {
      friendsListEl.innerHTML = `<div class="desk-empty-card">${escapeHtml(emptyText)}</div>`;
      return;
    }
    friendsListEl.innerHTML = currentFriends.map(renderFriendCard).join("");
    bindTilts(friendsListEl);
  }

  function renderOwner({ emptyText = "暂未配置本站名片" } = {}) {
    if (!currentOwner) {
      ownerSlotEl.innerHTML = `<div class="desk-empty-card">${escapeHtml(emptyText)}</div>`;
      return;
    }
    ownerSlotEl.innerHTML = renderOwnerCard(currentOwner, getProfile?.());
    bindTilts(ownerSlotEl);
  }

  async function ensureLoaded() {
    if (loadedOnce) return;
    if (loadPromise) return loadPromise;

    loadPromise = (async () => {
      try {
        const [friendsRes, ownerRes] = await Promise.all([
          loadFriends ? loadFriends() : Promise.resolve([]),
          loadOwnerPass ? loadOwnerPass() : Promise.resolve(null),
        ]);
        currentFriends = Array.isArray(friendsRes) ? friendsRes : [];
        currentOwner = ownerRes && (ownerRes.name || ownerRes.enName || ownerRes.hobbies?.length || ownerRes.avatarUrl)
          ? ownerRes
          : null;
        loadedOnce = true;
        renderFriends();
        renderOwner();
      } catch (err) {
        if (isAbortError(err)) return;
        currentFriends = [];
        currentOwner = null;
        renderFriends({ emptyText: "友链暂时不可用" });
        renderOwner({ emptyText: "本站名片暂时不可用" });
      } finally {
        loadPromise = null;
      }
    })();

    return loadPromise;
  }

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
    ensureLoaded,
    refreshProfile() {
      if (loadedOnce && currentOwner) renderOwner();
    },
  };
}
