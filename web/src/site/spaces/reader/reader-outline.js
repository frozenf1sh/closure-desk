import { readSetting, writeSetting } from "../../../shared/dom/settings.ts";

const previewRadius = 1.55;
const tickSelector = ".reader-outline-tick";
const clamp = (value, min, max) => Math.max(min, Math.min(max, value));

const PIN_ICON = `<svg class="icon" viewBox="0 0 24 24" aria-hidden="true"><path d="M9 4h6l-1 5 3 3v2H7v-2l3-3-1-5Z"/><path d="M12 14v7"/></svg>`;
const UP_ICON = `<svg class="icon" viewBox="0 0 24 24" aria-hidden="true"><path d="M12 19V5m0 0-5 5m5-5 5 5"/></svg>`;

/** 挂载右侧可钉住展开目录胶囊：顶部实时百分比 + 钉住展开文字目录 + 悬停扇形刻度 + 底部一键回顶。 */
export function mountReaderOutline(scroll, windowId, onNavigate, { onProgress } = {}) {
  const outline = document.createElement("nav");
  outline.className = "reader-outline";
  outline.setAttribute("aria-label", "文章目录");
  outline.hidden = true;
  outline.innerHTML = `<div class="outline-dock">
      <div class="outline-head">
        <span class="outline-pct" id="outline-pct">0%</span>
        <button class="outline-pin-btn" id="outline-pin-btn" type="button" aria-pressed="false" title="钉住展开文字目录">${PIN_ICON}</button>
      </div>
      <div class="outline-list-wrap" id="outline-list-wrap"></div>
      <div class="outline-foot">
        <button class="outline-top-btn" id="outline-top-btn" type="button" title="回到顶部" aria-label="回到顶部">${UP_ICON}<span>回到顶部</span></button>
      </div>
    </div>`;
  scroll.after(outline);

  const pctEl = outline.querySelector("#outline-pct");
  const pinBtn = outline.querySelector("#outline-pin-btn");
  const listWrap = outline.querySelector("#outline-list-wrap");
  const topBtn = outline.querySelector("#outline-top-btn");

  const reduceMotion = matchMedia("(prefers-reduced-motion: reduce)");
  let pinned = readSetting("outline-pinned", "0") === "1";
  let sections = [];
  let current = -1;
  let progressFrame = 0;
  let previewFrame = 0;
  let pointerY = null;
  let press = null;
  let previewed = [];

  function applyPinned(next, persist = true) {
    pinned = Boolean(next);
    outline.classList.toggle("is-pinned", pinned);
    pinBtn.setAttribute("aria-pressed", String(pinned));
    pinBtn.title = pinned ? "收起为极简刻度条" : "钉住展开文字目录";
    if (pinned) clearPreview();
    if (persist) writeSetting("outline-pinned", pinned ? "1" : "0");
  }
  applyPinned(pinned, false);

  pinBtn.addEventListener("click", () => applyPinned(!pinned));
  topBtn.addEventListener("click", () => {
    scroll.scrollTo({ top: 0, behavior: reduceMotion.matches ? "instant" : "smooth" });
  });

  function jump(heading, { animate = false, focus = false } = {}) {
    const top = scroll.scrollTop + heading.getBoundingClientRect().top - scroll.getBoundingClientRect().top - 18;
    if (focus) {
      heading.tabIndex = -1;
      heading.focus({ preventScroll: true });
    }
    scroll.scrollTo({ top, behavior: animate && !reduceMotion.matches ? "smooth" : "instant" });
  }

  function scheduleProgress() {
    if (progressFrame) return;
    progressFrame = requestAnimationFrame(() => {
      progressFrame = 0;
      const maxScroll = Math.max(0, scroll.scrollHeight - scroll.clientHeight);
      const ratio = maxScroll > 1 ? clamp(scroll.scrollTop / maxScroll, 0, 1) : 1;
      const pct = Math.round(ratio * 100);
      pctEl.textContent = `${pct}%`;
      topBtn.classList.toggle("is-ready", scroll.scrollTop > 120);
      onProgress?.(pct, ratio);

      if (!sections.length || !scroll.clientHeight) return;
      const top = scroll.getBoundingClientRect().top;
      const atEnd = scroll.scrollTop > 0 && maxScroll - scroll.scrollTop < 2;
      const next = atEnd ? sections.length - 1
        : Math.max(0, sections.findLastIndex(({ heading }) => heading.getBoundingClientRect().top <= top + 64));
      if (next === current) return;
      current = next;
      for (const [index, { button }] of sections.entries()) {
        button.toggleAttribute("data-passed", index < current);
        if (index === current) button.setAttribute("aria-current", "location");
        else button.removeAttribute("aria-current");
      }
      if (pointerY !== null || outline.contains(document.activeElement)) return;
      const area = listWrap.getBoundingClientRect();
      const row = sections[current].button.getBoundingClientRect();
      if (row.top < area.top) listWrap.scrollTop += row.top - area.top;
      else if (row.bottom > area.bottom) listWrap.scrollTop += row.bottom - area.bottom;
    });
  }

  function positionAt(y, area) {
    const first = sections[0].button.getBoundingClientRect();
    return (clamp(y, area.top, area.bottom) - first.top) / first.height - .5;
  }

  function clearLabel({ button }) {
    button.style.removeProperty("--outline-scale");
    button.style.removeProperty("--outline-opacity");
  }

  function clearPreview() {
    cancelAnimationFrame(previewFrame);
    previewFrame = 0;
    pointerY = null;
    for (const section of previewed) clearLabel(section);
    previewed = [];
    const id = press?.id;
    press = null;
    if (id !== undefined && listWrap.hasPointerCapture(id)) listWrap.releasePointerCapture(id);
  }

  function paintPreview() {
    previewFrame = 0;
    if (pinned || !sections.length) return;
    const area = listWrap.getBoundingClientRect();
    if (!area.height) return;
    if (press && Math.abs(pointerY - press.startY) > 8) {
      const edge = Math.min(32, area.height / 4);
      const up = clamp((area.top + edge - pointerY) / edge, 0, 1);
      const down = clamp((pointerY - area.bottom + edge) / edge, 0, 1);
      const before = listWrap.scrollTop;
      listWrap.scrollTop += 7 * (down - up);
      if (listWrap.scrollTop !== before) schedulePreview();
    }
    const cursor = positionAt(pointerY, area);
    const first = Math.max(0, Math.ceil(cursor - previewRadius));
    const visible = sections.slice(first, Math.floor(cursor + previewRadius) + 1);
    for (const section of previewed) if (!visible.includes(section)) clearLabel(section);
    for (const [offset, { button }] of visible.entries()) {
      const weight = 1 - Math.abs(first + offset - cursor) / previewRadius;
      const emphasis = weight * weight * (3 - 2 * weight);
      button.style.setProperty("--outline-scale", String(.86 + .39 * emphasis));
      button.style.setProperty("--outline-opacity", String(Math.min(1, 2.8 * emphasis)));
    }
    previewed = visible;
  }

  function schedulePreview() {
    if (!pinned && pointerY !== null && !previewFrame) previewFrame = requestAnimationFrame(paintPreview);
  }

  function followPointer(event) {
    if (pinned) return;
    if (press ? event.pointerId !== press.id : event.pointerType === "touch" || !event.target.closest(tickSelector)) return;
    pointerY = event.clientY;
    schedulePreview();
  }

  function endPress(event) {
    if (press?.id !== event.pointerId) return;
    let section;
    if (event.type === "pointerup") {
      const cursor = positionAt(pointerY, listWrap.getBoundingClientRect());
      section = sections[clamp(Math.round(cursor), 0, sections.length - 1)];
    }
    clearPreview();
    if (section) onNavigate(section.id);
  }

  listWrap.addEventListener("pointerover", followPointer);
  listWrap.addEventListener("pointermove", followPointer);
  listWrap.addEventListener("pointerleave", () => { if (!press) clearPreview(); });
  listWrap.addEventListener("pointerdown", (event) => {
    if (pinned || event.pointerType !== "touch" || !event.isPrimary || !event.target.closest(tickSelector)) return;
    event.preventDefault();
    press = { id: event.pointerId, startY: event.clientY };
    listWrap.setPointerCapture(event.pointerId);
    followPointer(event);
  });
  listWrap.addEventListener("pointerup", endPress);
  listWrap.addEventListener("pointercancel", endPress);
  listWrap.addEventListener("lostpointercapture", endPress);
  listWrap.addEventListener("scroll", schedulePreview, { passive: true });
  scroll.addEventListener("scroll", scheduleProgress, { passive: true });

  const observer = new ResizeObserver(() => {
    scheduleProgress();
    schedulePreview();
  });

  function setHeadings(headings) {
    clearPreview();
    current = -1;
    sections = [];
    const list = document.createElement("ol");
    const parents = [];
    for (const { id, label, level } of headings) {
      const heading = document.getElementById(`${windowId}-${id}`);
      if (!heading || !scroll.contains(heading)) continue;
      while (parents.at(-1)?.level >= level) parents.pop();
      const parent = parents.at(-1);
      let group = list;
      if (parent) {
        parent.list ??= parent.item.appendChild(document.createElement("ol"));
        group = parent.list;
      }

      const item = document.createElement("li");
      const button = document.createElement("button");
      button.type = "button";
      button.style.setProperty("--outline-depth", parents.length);
      button.addEventListener("click", () => onNavigate(id));

      const title = document.createElement("span");
      title.className = "reader-outline-title";
      title.textContent = label;

      const inlineLabel = document.createElement("span");
      inlineLabel.className = "reader-outline-inline";
      inlineLabel.textContent = label;

      const tick = document.createElement("span");
      tick.className = "reader-outline-tick";
      tick.setAttribute("aria-hidden", "true");

      button.append(title, inlineLabel, tick);
      item.append(button);
      group.append(item);
      parents.push({ item, level });
      sections.push({ id, heading, button });
    }
    listWrap.replaceChildren(list);
    outline.hidden = !sections.length;
    listWrap.scrollTop = 0;
    observer.disconnect();
    observer.observe(scroll);
    if (scroll.firstElementChild) observer.observe(scroll.firstElementChild);
    scheduleProgress();
  }

  function jumpTo(id, options) {
    const section = sections.find((item) => item.id === id);
    if (!section) return false;
    jump(section.heading, options);
    return true;
  }

  return { setHeadings, jumpTo, scheduleProgress };
}
