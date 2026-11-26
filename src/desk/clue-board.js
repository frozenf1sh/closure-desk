const SVG_NS = "http://www.w3.org/2000/svg";

// 每张卡片依然固定「顶部居中」作为所有线索细绳的汇聚锚点（隐藏外显锚点钉，保持卡片边沿纯净）。
const NODES = {
  social: { sel: "#desk-card-slot", ax: 0.50, ay: 0.01 },
  term: { sel: "#desk-terminal", ax: 0.50, ay: 0.00 },
  notes: { sel: "#desk-notes-slot", ax: 0.50, ay: 0.00 },
  github: { sel: "#desk-github-slot", ax: 0.50, ay: 0.00 },
  cal: { sel: "#desk-calendar-slot", ax: 0.50, ay: 0.00 },
  sticky: { sel: "#desk-sticky-slot", ax: 0.50, ay: 0.01 },
  cd: { sel: "#desk-cd-slot", ax: 0.50, ay: 0.00 },
  photo: { sel: "#desk-photo-slot", ax: 0.50, ay: 0.032 },
};

// 对角双簇中心拓扑：左上「终端」斜向下扇形放射 + 右下「拍立得」向上扇形放射，零白板明面杂乱交错、无顶边平行线。
const EDGES = [
  // 左上簇中心：CLOSURE 终端 → 向斜下方放射 4 条线索（最新文章 / 近况便签 / 方舟拍立得主对角 / 塞壬 CD 盒）
  ["term", "notes", "indigo"],
  ["term", "sticky", "cyan"],
  ["term", "photo", "pink"],
  ["term", "cd", "indigo"],
  // 左侧轻支线：社媒板 ↔ 最新文章
  ["social", "notes", "cyan"],
  // 右下簇中心：方舟拍立得 → 向上扇形放射（近况便签 / GitHub / 简洁日历长斜线 / 塞壬 CD 盒）
  ["photo", "sticky", "pink"],
  ["photo", "github", "cyan"],
  ["photo", "cal", "pink"],
  ["photo", "cd", "cyan"],
];

function svgEl(tag, attrs = {}) {
  const el = document.createElementNS(SVG_NS, tag);
  for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, String(v));
  return el;
}

/**
 * 挂载卫戍协议后景线索网：
 * - 所有直线细绳固定汇聚到每张卡片的顶部居中锚点，默认隐藏锚点图标让卡片边缘保持纯粹利落；
 * - 细绳层位于 z-index: 1 后景，跨卡片时自然被卡片遮挡，悬停任意卡片联动点亮对应连线。
 */
export function mountClueBoard(surface, stringsSvg, pinsSvg, { showPins = false } = {}) {
  if (!surface || !stringsSvg) return { refresh() {} };

  let rafId = 0;
  let activeKey = null;

  const elByKey = new Map();
  for (const [key, def] of Object.entries(NODES)) {
    const el = surface.querySelector(def.sel);
    if (el) elByKey.set(key, el);
  }

  function anchorOf(key, surfRect) {
    const def = NODES[key];
    const el = elByKey.get(key);
    if (!def || !el) return null;
    const r = el.getBoundingClientRect();
    if (!r.width || !r.height) return null;
    return {
      x: r.left - surfRect.left + r.width * def.ax,
      y: r.top - surfRect.top + r.height * def.ay,
    };
  }

  function syncHighlight() {
    for (const node of stringsSvg.querySelectorAll("[data-clue-pair]")) {
      const [a, b] = node.dataset.cluePair.split("|");
      const hit = activeKey && (a === activeKey || b === activeKey);
      node.classList.toggle("is-lit", Boolean(hit));
      node.classList.toggle("is-dim", Boolean(activeKey && !hit));
    }
  }

  function draw() {
    rafId = 0;
    const surfRect = surface.getBoundingClientRect();
    if (surfRect.width < 980 || !surfRect.height) {
      stringsSvg.replaceChildren();
      pinsSvg?.replaceChildren();
      return;
    }

    const w = Math.round(surfRect.width);
    const h = Math.round(surfRect.height);
    stringsSvg.setAttribute("viewBox", `0 0 ${w} ${h}`);
    if (pinsSvg) {
      pinsSvg.setAttribute("viewBox", `0 0 ${w} ${h}`);
      if (!showPins) pinsSvg.replaceChildren();
    }

    const points = new Map();
    for (const key of Object.keys(NODES)) {
      const pt = anchorOf(key, surfRect);
      if (pt) points.set(key, pt);
    }

    const strFrag = document.createDocumentFragment();
    for (const [a, b, tone] of EDGES) {
      const p1 = points.get(a);
      const p2 = points.get(b);
      if (!p1 || !p2) continue;

      const group = svgEl("g", {
        class: `clue-link is-${tone}`,
        "data-clue-pair": `${a}|${b}`,
      });
      group.append(svgEl("line", {
        class: "clue-thread-shadow",
        x1: p1.x.toFixed(1),
        y1: (p1.y + 2.2).toFixed(1),
        x2: p2.x.toFixed(1),
        y2: (p2.y + 2.2).toFixed(1),
      }));
      group.append(svgEl("line", {
        class: "clue-thread",
        x1: p1.x.toFixed(1),
        y1: p1.y.toFixed(1),
        x2: p2.x.toFixed(1),
        y2: p2.y.toFixed(1),
      }));
      group.append(svgEl("line", {
        class: "clue-thread-pulse",
        x1: p1.x.toFixed(1),
        y1: p1.y.toFixed(1),
        x2: p2.x.toFixed(1),
        y2: p2.y.toFixed(1),
      }));
      strFrag.append(group);
    }

    stringsSvg.replaceChildren(strFrag);
    syncHighlight();
  }

  function schedule() {
    if (!rafId) rafId = requestAnimationFrame(draw);
  }

  for (const [key, el] of elByKey.entries()) {
    el.addEventListener("pointerenter", () => {
      activeKey = key;
      syncHighlight();
    });
    el.addEventListener("pointerleave", () => {
      if (activeKey === key) {
        activeKey = null;
        syncHighlight();
      }
    });
  }

  const ro = typeof ResizeObserver !== "undefined" ? new ResizeObserver(schedule) : null;
  if (ro) {
    ro.observe(surface);
    for (const el of elByKey.values()) ro.observe(el);
  }
  window.addEventListener("resize", schedule);
  elByKey.get("term")?.addEventListener("transitionend", schedule);

  schedule();
  setTimeout(schedule, 320);

  return { refresh: schedule };
}
