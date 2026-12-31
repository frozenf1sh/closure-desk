import { escapeHtml } from "../../../shared/dom/html.ts";
import { icon } from "../../../shared/dom/icons.ts";

const WEEKDAYS = ["日", "一", "二", "三", "四", "五", "六"];

function pad2(n) {
  return String(n).padStart(2, "0");
}

function dateKey(d) {
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
}

/** 计算给定月份 42 格月历视图的首尾闭区间日期。 */
function visibleRange(viewMonth) {
  const y = viewMonth.getFullYear();
  const m = viewMonth.getMonth();
  const offset = (viewMonth.getDay() + 6) % 7;
  const first = new Date(y, m, 1 - offset);
  const last = new Date(y, m, 42 - offset);
  return { dateFrom: dateKey(first), dateThrough: dateKey(last) };
}

/**
 * 挂载顶栏实时时钟 + 居中手账月历弹窗：
 * - 按当前月历 42 格的实际起止日期调用 loadRange 走后端 ListPosts 闭区间查询；
 * - 切月时取消已过期的异步请求，同日多篇文章全部保留在提示与月度清单中。
 */
export function mountClockCalendar(trigger, modal, { postHref = null, loadRange = null } = {}) {
  const timeEl = trigger.querySelector("#bar-time");
  const dateEl = trigger.querySelector("#bar-date");
  const timeFmt = new Intl.DateTimeFormat("zh-CN", { hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
  const reduceMotion = matchMedia("(prefers-reduced-motion: reduce)");

  let viewMonth = new Date(new Date().getFullYear(), new Date().getMonth(), 1);
  let activeAnim = null;
  let rangeController = null;
  let rangeSeq = 0;
  let postsByDate = new Map();
  let loadingRange = false;
  const rangeCache = new Map();

  function updateClock() {
    const d = new Date();
    const hm = timeFmt.format(d);
    timeEl.textContent = hm;
    timeEl.dateTime = hm;
    dateEl.textContent = `${d.getMonth() + 1}月${d.getDate()}日 周${WEEKDAYS[d.getDay()]}`;
    setTimeout(updateClock, 60000 - d.getTime() % 60000);
  }

  function indexPosts(list) {
    const map = new Map();
    for (const post of list ?? []) {
      if (!post?.date) continue;
      if (!map.has(post.date)) map.set(post.date, []);
      map.get(post.date).push(post);
    }
    return map;
  }

  async function refreshVisibleMonth() {
    if (!loadRange) return;
    rangeController?.abort();
    const { dateFrom, dateThrough } = visibleRange(viewMonth);
    const cacheKey = `${dateFrom}|${dateThrough}`;
    const cached = rangeCache.get(cacheKey);
    if (cached) {
      postsByDate = cached;
      loadingRange = false;
      if (modal.open) renderCalendar();
      return;
    }

    const controller = new AbortController();
    rangeController = controller;
    const reqId = ++rangeSeq;
    loadingRange = true;
    try {
      const items = await loadRange({ dateFrom, dateThrough, signal: controller.signal });
      if (reqId !== rangeSeq) return;
      const indexed = indexPosts(items);
      rangeCache.set(cacheKey, indexed);
      postsByDate = indexed;
      loadingRange = false;
      if (modal.open) renderCalendar();
    } catch {
      if (reqId !== rangeSeq) return;
      loadingRange = false;
    }
  }

  function renderCalendar() {
    const today = new Date();
    const todayKey = dateKey(today);
    const y = viewMonth.getFullYear();
    const m = viewMonth.getMonth();
    const isCurrentMonth = y === today.getFullYear() && m === today.getMonth();
    const offset = (viewMonth.getDay() + 6) % 7;

    const startOfYear = new Date(today.getFullYear(), 0, 1);
    const endOfYear = new Date(today.getFullYear() + 1, 0, 1);
    const dayOfYear = Math.floor((today - startOfYear) / 86400000) + 1;
    const yearPct = Math.max(1, Math.min(100, Math.round(((today - startOfYear) / (endOfYear - startOfYear)) * 100)));

    const weekdays = [..."一二三四五六日"].map((w) => `<span class="cal-wd">${w}</span>`).join("");
    const monthPosts = [];

    const days = Array.from({ length: 42 }, (_, i) => {
      const day = new Date(y, m, i + 1 - offset);
      const key = dateKey(day);
      const inMonth = day.getMonth() === m;
      const isToday = key === todayKey;
      const dayPosts = postsByDate.get(key) ?? [];
      if (inMonth && dayPosts.length) monthPosts.push(...dayPosts);

      const classes = ["cal-day"];
      if (!inMonth) classes.push("is-out");
      if (isToday) classes.push("is-today");
      if (dayPosts.length) classes.push("has-post");

      if (dayPosts.length && postHref) {
        const first = dayPosts[0];
        const titleTip = dayPosts.map((p) => p.title).join(" / ");
        return `<a class="${classes.join(" ")}" data-blog-link data-cal-close href="${escapeHtml(postHref(first.slug))}" title="${escapeHtml(titleTip)}">
          <span>${day.getDate()}</span><i class="cal-post-dot" aria-hidden="true"></i>
        </a>`;
      }
      return `<span class="${classes.join(" ")}"><span>${day.getDate()}</span></span>`;
    }).join("");

    const monthNote = monthPosts.length
      ? `<div class="cal-month-posts">
          <span class="cal-mp-label">本月手账（${monthPosts.length} 篇）</span>
          <div class="cal-mp-list">${monthPosts.map((p) => `
            <a class="cal-mp-item" data-blog-link data-cal-close href="${escapeHtml(postHref(p.slug))}">
              <span>${escapeHtml(p.title)}</span><time>${p.date.slice(5)}</time>
            </a>`).join("")}</div>
        </div>`
      : (loadingRange ? `<div class="cal-month-posts"><span class="cal-mp-label">正在加载本月手账…</span></div>` : "");

    modal.innerHTML = `<div class="cal-modal-shell" id="cal-modal-shell">
      <div class="cal-modal-banner">
        <div class="cal-banner-left">
          <span class="cal-banner-tag">CALENDAR // ${y}</span>
          <strong class="cal-banner-ym">${y}年 ${m + 1}月</strong>
        </div>
        <div class="cal-banner-right">
          ${isCurrentMonth ? "" : `<button class="cal-today-btn" type="button" data-cal-today>今天</button>`}
          <div class="cal-nav">
            <button type="button" data-cal="-1" aria-label="上个月">${icon("chevron-left")}</button>
            <button type="button" data-cal="1" aria-label="下个月">${icon("chevron-right")}</button>
          </div>
          <button class="cal-close-btn" type="button" data-cal-close aria-label="关闭日历">${icon("close")}</button>
        </div>
      </div>

      <div class="cal-hero-strip">
        <div class="cal-hero-today">
          <strong>${pad2(today.getDate())}</strong>
          <div>
            <span>${today.getMonth() + 1}月 · 周${WEEKDAYS[today.getDay()]}</span>
            <small>${today.getFullYear()} 第 ${dayOfYear} 天 · ${yearPct}%</small>
          </div>
        </div>
        <div class="cal-hero-bar" aria-hidden="true"><i style="width:${yearPct}%"></i></div>
      </div>

      <div class="cal-grid-wrap">
        <div class="cal-grid">${weekdays}${days}</div>
      </div>
      ${monthNote}
    </div>`;
  }

  function animateOpen(originEl) {
    if (reduceMotion.matches) return;
    const shell = modal.querySelector("#cal-modal-shell");
    if (!shell || typeof shell.animate !== "function") return;
    activeAnim?.cancel();

    let dx = 0;
    let dy = 24;
    let sx = 0.84;
    let rot = -2;
    if (originEl && typeof originEl.getBoundingClientRect === "function") {
      const from = originEl.getBoundingClientRect();
      const to = shell.getBoundingClientRect();
      if (from.width > 0 && to.width > 0) {
        dx = (from.left + from.width / 2) - (to.left + to.width / 2);
        dy = (from.top + from.height / 2) - (to.top + to.height / 2);
        sx = Math.max(0.32, Math.min(0.65, from.width / to.width));
        rot = dx > 0 ? 3 : -3;
      }
    }

    activeAnim = shell.animate(
      [
        { opacity: 0, transform: `translate3d(${dx.toFixed(1)}px, ${dy.toFixed(1)}px, 0) scale(${sx.toFixed(3)}) rotate(${rot}deg)` },
        { opacity: 1, transform: "translate3d(0, 0, 0) scale(1) rotate(0deg)" },
      ],
      { duration: 340, easing: "cubic-bezier(.22, 1, .36, 1)" },
    );
  }

  function openModal(originEl = trigger) {
    if (modal.open) return;
    const today = new Date();
    viewMonth = new Date(today.getFullYear(), today.getMonth(), 1);
    const { dateFrom, dateThrough } = visibleRange(viewMonth);
    postsByDate = rangeCache.get(`${dateFrom}|${dateThrough}`) ?? new Map();
    renderCalendar();
    modal.showModal();
    trigger.setAttribute("aria-expanded", "true");
    animateOpen(originEl);
    if (!rangeCache.has(`${dateFrom}|${dateThrough}`)) refreshVisibleMonth();
  }

  function closeModal() {
    if (!modal.open) return;
    rangeController?.abort();
    activeAnim?.cancel();
    modal.close();
    trigger.setAttribute("aria-expanded", "false");
  }

  trigger.addEventListener("click", () => {
    if (modal.open) closeModal();
    else openModal(trigger);
  });

  modal.addEventListener("close", () => {
    rangeController?.abort();
    trigger.setAttribute("aria-expanded", "false");
  });

  modal.addEventListener("click", (event) => {
    if (event.target === modal || event.target.closest("[data-cal-close]")) {
      closeModal();
      return;
    }
    const stepBtn = event.target.closest("[data-cal]");
    if (stepBtn) {
      viewMonth = new Date(viewMonth.getFullYear(), viewMonth.getMonth() + Number(stepBtn.dataset.cal), 1);
      postsByDate = new Map();
      renderCalendar();
      refreshVisibleMonth();
      return;
    }
    if (event.target.closest("[data-cal-today]")) {
      const now = new Date();
      viewMonth = new Date(now.getFullYear(), now.getMonth(), 1);
      postsByDate = new Map();
      renderCalendar();
      refreshVisibleMonth();
    }
  });

  updateClock();
  return {
    open: (originEl) => openModal(originEl),
    toggle: (originEl) => (modal.open ? closeModal() : openModal(originEl)),
    close: closeModal,
    get isOpen() { return modal.open; },
  };
}
