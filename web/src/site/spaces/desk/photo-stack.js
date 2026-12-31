import { artworkCaption, artworkPosition, PLATFORM_LABEL } from "../../../domains/gallery/photo-meta.js";
import { escapeHtml } from "../../../shared/dom/html.ts";
import { icon } from "../../../shared/dom/icons.ts";
import { readSetting, writeSetting } from "../../../shared/dom/settings.ts";

// 每一层相片的物理偏移与倾角；复用同一批 DOM 节点，切牌时平滑插值零跳变。
const stackSlots = [
  { x: 0, y: 0, r: -1.4, s: 1 },
  { x: 11, y: 7, r: 2.3, s: 0.984 },
  { x: -10, y: 12, r: -3.0, s: 0.966 },
  { x: 7, y: 16, r: 1.5, s: 0.948 },
];

/**
 * 挂载零跳变宽幅方舟相片叠：
 * - 支持异步注入后端图库列表（GalleryService.ListArtworks）；
 * - 空图库或加载失败时安全展示空态，避免 photos[0] 越界；
 * - 单击或拖拽顺倾角自然消融，点页码打开大图灯箱。
 */
export function mountPhotoStack(root, lightbox, { photos: initialPhotos = [], onTopChange } = {}) {
  let photos = Array.isArray(initialPhotos) ? [...initialPhotos] : [];
  let order = [];
  let lightboxIndex = 0;
  let flySeq = 0;

  const reduceMotion = matchMedia("(prefers-reduced-motion: reduce)");
  const flyingIds = new Set();
  const activeAnims = new Map();
  const cardById = new Map();
  let lightboxShell = null;

  root.innerHTML = `<div class="photo-deck" aria-label="方舟相片叠，单击或左右拖动翻看"></div>`;
  const deck = root.querySelector(".photo-deck");

  function ensureCardImageLoaded(el, { highPriority = false } = {}) {
    const img = el?.querySelector("img[data-src]");
    if (!img) return;
    if (highPriority) img.fetchPriority = "high";
    img.src = img.dataset.src;
    img.removeAttribute("data-src");
  }

  function applyCardSlot(el, index, { instant = false } = {}) {
    if (!el) return;
    if (instant) el.style.transition = "none";
    if (index >= 0 && index < stackSlots.length) {
      ensureCardImageLoaded(el, { highPriority: index === 0 });
      const slot = stackSlots[index];
      el.dataset.slot = String(index);
      el.classList.toggle("is-top", index === 0);
      el.style.setProperty("--sx", `${slot.x}px`);
      el.style.setProperty("--sy", `${slot.y}px`);
      el.style.setProperty("--sr", `${slot.r}deg`);
      el.style.setProperty("--ss", String(slot.s));
      el.style.zIndex = String(stackSlots.length + 2 - index);
      el.style.opacity = "1";
    } else {
      // 提前预热即将翻出的下一张底牌，避免翻牌瞬间闪烁，同时不一次性拉取全部隐藏底图。
      if (index === stackSlots.length) ensureCardImageLoaded(el);
      el.dataset.slot = "back";
      el.classList.remove("is-top");
      el.style.setProperty("--sx", "0px");
      el.style.setProperty("--sy", "18px");
      el.style.setProperty("--sr", "0deg");
      el.style.setProperty("--ss", "0.93");
      el.style.zIndex = "1";
      el.style.opacity = "0";
    }
    el.style.removeProperty("transform");
    if (instant) {
      el.getBoundingClientRect();
      el.style.removeProperty("transition");
    }
  }

  function applySlots({ instant = false } = {}) {
    for (let i = 0; i < order.length; i++) {
      const photo = order[i];
      if (flyingIds.has(photo.id)) continue;
      applyCardSlot(cardById.get(photo.id), i, { instant });
    }
  }

  function cancelFlight(id) {
    const prevAnim = activeAnims.get(id);
    if (prevAnim) {
      prevAnim.cancel();
      activeAnims.delete(id);
    }
    flyingIds.delete(id);
    cardById.get(id)?.classList.remove("is-flying");
  }

  function notifyTop() {
    const top = order[0] ?? null;
    if (top) writeSetting("top-photo", top.id);
    onTopChange?.(top);
  }

  function flip(direction = 1, dragState = null) {
    if (order.length <= 1) return order[0] ?? null;
    const outgoing = order[0];
    const outgoingEl = cardById.get(outgoing.id);
    if (!outgoingEl) return order[0];

    const computed = getComputedStyle(outgoingEl);
    const startTransform = computed.transform === "none"
      ? `translate3d(${stackSlots[0].x}px, ${stackSlots[0].y}px, 0) rotate(${stackSlots[0].r}deg) scale(${stackSlots[0].s})`
      : computed.transform;

    if (direction >= 0) order = [...order.slice(1), outgoing];
    else order = [order[order.length - 1], ...order.slice(0, -1)];
    cancelFlight(order[0].id);

    if (reduceMotion.matches || typeof outgoingEl.animate !== "function") {
      cancelFlight(outgoing.id);
      applySlots({ instant: true });
      notifyTop();
      return order[0];
    }

    let endTransform;
    if (dragState) {
      const sign = Math.sign(dragState.dx) || (direction >= 0 ? 1 : -1);
      const endX = dragState.dx + sign * 120;
      const endY = dragState.dy * 0.45 - 26;
      const endRot = dragState.rot + sign * 6.5;
      endTransform = `translate3d(${endX.toFixed(1)}px, ${endY.toFixed(1)}px, 0) rotate(${endRot.toFixed(2)}deg) scale(0.955)`;
    } else {
      const tiltDir = direction < 0 ? 1 : (Math.sign(stackSlots[0].r) || -1);
      const endX = tiltDir * 102;
      const endY = -30;
      const endRot = stackSlots[0].r + tiltDir * 6.4;
      endTransform = `translate3d(${endX}px, ${endY}px, 0) rotate(${endRot.toFixed(2)}deg) scale(0.96)`;
    }

    flyingIds.add(outgoing.id);
    outgoingEl.dataset.slot = "flying";
    outgoingEl.classList.remove("is-dragging", "is-top");
    outgoingEl.classList.add("is-flying");
    outgoingEl.style.removeProperty("transform");
    outgoingEl.style.zIndex = String(12 + (++flySeq % 16));

    const anim = outgoingEl.animate(
      [
        { transform: startTransform, opacity: 1, filter: "blur(0px)" },
        { transform: endTransform, opacity: 0, filter: "blur(5px)" },
      ],
      {
        duration: dragState ? 290 : 360,
        easing: "cubic-bezier(.22, .68, .28, 1)",
        fill: "forwards",
      },
    );
    activeAnims.set(outgoing.id, anim);

    applySlots();
    notifyTop();

    anim.finished.then(() => {
      if (activeAnims.get(outgoing.id) !== anim) return;
      activeAnims.delete(outgoing.id);
      flyingIds.delete(outgoing.id);
      outgoingEl.classList.remove("is-flying");
      const currentIndex = order.findIndex((p) => p.id === outgoing.id);
      applyCardSlot(outgoingEl, currentIndex, { instant: true });
      anim.cancel();
    }).catch(() => {});

    return order[0];
  }

  function bringToTop(id) {
    const idx = order.findIndex((p) => p.id === id);
    if (idx <= 0) return;
    cancelFlight(id);
    order = [...order.slice(idx), ...order.slice(0, idx)];
    applySlots();
    notifyTop();
  }

  function bindCardInteraction(card, photoId) {
    let pointerId = null;
    let startX = 0;
    let startY = 0;
    let dx = 0;
    let dy = 0;
    let rot = stackSlots[0].r;
    let moved = false;

    card.addEventListener("pointerdown", (event) => {
      if (event.button !== 0 || order[0]?.id !== photoId) return;
      if (event.target.closest("button, a")) return;
      pointerId = event.pointerId;
      startX = event.clientX;
      startY = event.clientY;
      dx = 0;
      dy = 0;
      rot = stackSlots[0].r;
      moved = false;
      card.setPointerCapture(pointerId);
    });

    card.addEventListener("pointermove", (event) => {
      if (event.pointerId !== pointerId) return;
      dx = event.clientX - startX;
      dy = event.clientY - startY;
      if (!moved && Math.hypot(dx, dy) > 6) {
        moved = true;
        card.classList.add("is-dragging");
      }
      if (!moved) return;
      rot = stackSlots[0].r + dx * 0.045;
      card.style.transform = `translate3d(${dx}px, ${-4 + dy * 0.45}px, 0) rotate(${rot}deg) scale(1.01)`;
    });

    const release = (event, cancelled = false) => {
      if (event.pointerId !== pointerId) return;
      if (card.hasPointerCapture(pointerId)) card.releasePointerCapture(pointerId);
      pointerId = null;

      if (cancelled) {
        card.classList.remove("is-dragging");
        card.style.removeProperty("transform");
        return;
      }
      if (!moved) {
        card.classList.remove("is-dragging");
        flip(1);
      } else if (Math.abs(dx) > 58) {
        flip(dx > 0 ? 1 : -1, { dx, dy, rot });
      } else {
        card.classList.remove("is-dragging");
        card.style.removeProperty("transform");
      }
    };

    card.addEventListener("pointerup", (e) => release(e, false));
    card.addEventListener("pointercancel", (e) => release(e, true));
  }

  /** 根据最新作品列表重建牌叠 DOM，空集合时呈现明确空态提示。 */
  function setPhotos(nextPhotos, emptyText = "暂无展示作品") {
    for (const anim of activeAnims.values()) anim.cancel();
    activeAnims.clear();
    flyingIds.clear();
    cardById.clear();

    photos = Array.isArray(nextPhotos) ? [...nextPhotos] : [];
    if (!photos.length) {
      order = [];
      deck.innerHTML = `<div class="desk-empty-card">${escapeHtml(emptyText)}</div>`;
      return;
    }

    const savedId = readSetting("top-photo", photos[0].id);
    const startIdx = Math.max(0, photos.findIndex((p) => p.id === savedId));
    order = [...photos.slice(startIdx), ...photos.slice(0, startIdx)];
    deck.replaceChildren();

    lightboxShell = null;
    lightbox.replaceChildren();

    const totalStr = String(photos.length).padStart(2, "0");
    for (const [origIdx, photo] of photos.entries()) {
      const numStr = String(origIdx + 1).padStart(2, "0");
      const captionText = escapeHtml(artworkCaption(photo));
      const creditNode = photo.artistName && photo.artistUrl
        ? `<a class="photo-credit-link" href="${escapeHtml(photo.artistUrl)}" target="_blank" rel="noopener noreferrer">${captionText} ↗</a>`
        : `<span class="photo-credit-text">${captionText}</span>`;

      const figure = document.createElement("figure");
      figure.className = "photo-card";
      figure.dataset.id = photo.id;
      figure.innerHTML = `<div class="photo-frame">
          <img data-src="${escapeHtml(photo.url)}" alt="${escapeHtml(captionText)}" draggable="false" decoding="async" style="object-position:${artworkPosition(photo)}">
        </div>
        <figcaption class="photo-caption">
          ${creditNode}
          <button class="photo-index-btn" type="button" data-inspect-id="${escapeHtml(photo.id)}" title="点击放大查看全部藏图与画师信息">${numStr} / ${totalStr} ↗</button>
        </figcaption>`;
      deck.append(figure);
      cardById.set(photo.id, figure);
      bindCardInteraction(figure, photo.id);
    }

    applySlots({ instant: true });
    notifyTop();
  }

  deck.addEventListener("click", (event) => {
    const inspectBtn = event.target.closest("[data-inspect-id]");
    if (!inspectBtn) return;
    event.stopPropagation();
    openLightbox(inspectBtn.dataset.inspectId);
  });

  // 大图灯箱：首次打开时一次性构建缩略图条，切图仅原地更新主图与元信息，避免重建全部 <img> 节点
  function ensureLightboxShell() {
    if (lightboxShell) return lightboxShell;
    // 打开灯箱时同步补齐所有底牌图片的加载，让牌叠与灯箱复用同一批已加载资源。
    for (const el of cardById.values()) ensureCardImageLoaded(el);
    lightbox.innerHTML = `<div class="lightbox-shell">
      <div class="lightbox-top">
        <div class="lightbox-head-meta">
          <span class="lightbox-title" data-lb-title></span>
          <div class="lightbox-credits" data-lb-credits hidden></div>
        </div>
        <div class="lightbox-actions">
          <button class="lb-btn" type="button" data-pin=""></button>
          <button class="lb-icon-btn" type="button" data-lb-close aria-label="关闭">${icon("close")}</button>
        </div>
      </div>
      <div class="lightbox-stage">
        <button class="lb-nav is-prev" type="button" data-lb-step="-1" aria-label="上一张">${icon("chevron-left")}</button>
        <img class="lightbox-img" data-lb-img alt="" decoding="async">
        <button class="lb-nav is-next" type="button" data-lb-step="1" aria-label="下一张">${icon("chevron-right")}</button>
      </div>
      <div class="lightbox-strip">${photos.map((p, idx) => `
        <button class="lb-thumb" type="button" data-lb-pick="${idx}" title="${escapeHtml(artworkCaption(p))}">
          <img src="${escapeHtml(p.url)}" alt="${escapeHtml(artworkCaption(p))}" decoding="async" style="object-position:${artworkPosition(p)}">
        </button>`).join("")}
      </div>
    </div>`;
    lightboxShell = {
      titleEl: lightbox.querySelector("[data-lb-title]"),
      creditsEl: lightbox.querySelector("[data-lb-credits]"),
      pinBtn: lightbox.querySelector("[data-pin]"),
      mainImg: lightbox.querySelector("[data-lb-img]"),
      thumbs: [...lightbox.querySelectorAll(".lb-thumb")],
    };
    return lightboxShell;
  }

  function renderLightbox() {
    if (!photos.length) return;
    const shell = ensureLightboxShell();
    const current = photos[lightboxIndex] ?? photos[0];
    const isTop = order[0]?.id === current.id;
    const platformLabel = PLATFORM_LABEL[current.sourcePlatform] || "图片来源";
    const creditParts = [];
    if (current.artistName) {
      creditParts.push(current.artistUrl
        ? `<a class="lb-meta-link" href="${escapeHtml(current.artistUrl)}" target="_blank" rel="noopener noreferrer">画师：${escapeHtml(current.artistName)} ↗</a>`
        : `<span class="lb-meta-chip">画师：${escapeHtml(current.artistName)}</span>`);
    }
    if (current.sourceUrl) {
      creditParts.push(`<a class="lb-meta-link" href="${escapeHtml(current.sourceUrl)}" target="_blank" rel="noopener noreferrer">${escapeHtml(platformLabel)} ↗</a>`);
    }
    if (current.characters?.length) {
      creditParts.push(...current.characters.map((ch) => `<span class="lb-meta-chip"># ${escapeHtml(ch)}</span>`));
    }

    const caption = artworkCaption(current);
    const numLabel = `藏图 ${String(lightboxIndex + 1).padStart(2, "0")} / ${String(photos.length).padStart(2, "0")}`;
    const heading = current.artistName ? caption : numLabel;
    shell.titleEl.textContent = heading;
    shell.creditsEl.innerHTML = creditParts.join("");
    shell.creditsEl.hidden = creditParts.length === 0;
    shell.pinBtn.dataset.pin = current.id;
    shell.pinBtn.classList.toggle("is-active", isTop);
    shell.pinBtn.textContent = isTop ? "已置于最上层" : "放到相片叠最上面";
    if (shell.mainImg.getAttribute("src") !== current.url) {
      shell.mainImg.src = current.url;
    }
    shell.mainImg.alt = heading;
    shell.thumbs.forEach((btn, idx) => btn.classList.toggle("is-current", idx === lightboxIndex));
  }

  function openLightbox(id) {
    if (!photos.length) return;
    lightboxIndex = Math.max(0, photos.findIndex((p) => p.id === id));
    renderLightbox();
    if (!lightbox.open) lightbox.showModal();
  }

  lightbox.addEventListener("click", (event) => {
    if (event.target === lightbox) { lightbox.close(); return; }
    const btn = event.target.closest("button");
    if (!btn || !photos.length) return;
    if (btn.hasAttribute("data-lb-close")) lightbox.close();
    else if (btn.dataset.lbStep) {
      lightboxIndex = (lightboxIndex + Number(btn.dataset.lbStep) + photos.length) % photos.length;
      renderLightbox();
    } else if (btn.dataset.lbPick !== undefined) {
      lightboxIndex = Number(btn.dataset.lbPick);
      renderLightbox();
    } else if (btn.dataset.pin) {
      bringToTop(btn.dataset.pin);
      renderLightbox();
    }
  });

  lightbox.addEventListener("keydown", (event) => {
    if (!photos.length) return;
    if (event.key === "ArrowLeft") {
      event.preventDefault();
      lightboxIndex = (lightboxIndex - 1 + photos.length) % photos.length;
      renderLightbox();
    } else if (event.key === "ArrowRight") {
      event.preventDefault();
      lightboxIndex = (lightboxIndex + 1) % photos.length;
      renderLightbox();
    }
  });

  setPhotos(photos, "正在加载作品…");

  return {
    setPhotos,
    flip: (dir = 1) => flip(dir),
    openLightbox: () => { if (order[0]) openLightbox(order[0].id); },
    get current() { return order[0] ?? null; },
  };
}
