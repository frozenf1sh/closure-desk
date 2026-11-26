import closureRunLeft from "../assets/closure/closure-run-left.webp";
import closureRunRight from "../assets/closure/closure-run-right.webp";

const TRAIL_STICKERS = [
  { text: "ON-AIR", kind: "air" },
  { text: "1.23 FM", kind: "fm" },
  { text: "▲ CAUTION", kind: "caution" },
  { text: "★ ZOOT", kind: "sdpl" },
];

const SPARK_SVG = `<svg viewBox="0 0 28 28" aria-hidden="true"><path d="M14 1 C14.8 9.6 18.4 13.2 27 14 C18.4 14.8 14.8 18.4 14 27 C13.2 18.4 9.6 14.8 1 14 C9.6 13.2 13.2 9.6 14 1 Z"/></svg>`;

/** 可露希尔亲自小跑拉幕转场：小人领跑拖出斜切霓虹幕布，沿途撒出星芒与卫戍贴纸，揭幕时触发目标页轻弹入场。 */
export function createSpaceTransition(overlay, { onStart, onEnd } = {}) {
  const reduceMotion = matchMedia("(prefers-reduced-motion: reduce)");
  let busy = false;
  let queued = null;

  overlay.innerHTML = `<div class="run-curtain" id="run-curtain" aria-hidden="true">
      <div class="run-curtain-fill">
        <div class="run-band is-left"></div>
        <div class="run-body">
          <div class="run-marquee">CLOSURE // ON-AIR · 1.23 FM · RHODES ISLAND · CLOSURE // ON-AIR · 1.23 FM · RHODES ISLAND</div>
        </div>
        <div class="run-band is-right"></div>
      </div>
      <div class="run-actor" id="run-actor">
        <div class="run-speedlines"><i></i><i></i><i></i><i></i></div>
        <div class="run-dust"><i></i><i></i></div>
        <div class="run-bob">
          <img class="run-sprite" id="run-sprite" src="${closureRunLeft}" alt="" draggable="false">
        </div>
      </div>
    </div>
    <div class="run-trail" id="run-trail" aria-hidden="true"></div>
    <div class="run-banner" aria-hidden="true">
      <div class="shutter-badge">
        <span class="shutter-onair"><i></i>ON-AIR</span>
        <span class="shutter-title" id="shutter-label">ARTICLE ARCHIVE</span>
      </div>
    </div>`;

  const curtain = overlay.querySelector("#run-curtain");
  const sprite = overlay.querySelector("#run-sprite");
  const trail = overlay.querySelector("#run-trail");
  const labelEl = overlay.querySelector("#shutter-label");

  // 预热两张小跑动图，避免首次切页解码闪烁。
  for (const src of [closureRunLeft, closureRunRight]) {
    const img = new Image();
    img.src = src;
  }

  function spawnTrail(isForward) {
    trail.replaceChildren();
    const frag = document.createDocumentFragment();
    const driftSign = isForward ? 1 : -1;

    // 1. 沿小跑轨迹错落撒出 4 枚卫戍协议风迷你贴纸
    TRAIL_STICKERS.forEach((st, idx) => {
      const el = document.createElement("span");
      el.className = `trail-sticker is-${st.kind}`;
      el.textContent = st.text;
      const t = (idx + 0.55) / TRAIL_STICKERS.length;
      const xPct = isForward ? 88 - t * 76 : 12 + t * 76;
      const yPct = idx % 2 === 0 ? 32 + idx * 2 : 66 - idx * 2;
      const rot = (idx % 2 === 0 ? -1 : 1) * (5 + (idx % 3) * 3);
      el.style.setProperty("--tx", `${xPct.toFixed(1)}%`);
      el.style.setProperty("--ty", `${yPct.toFixed(1)}%`);
      el.style.setProperty("--tr", `${rot}deg`);
      el.style.setProperty("--tdx", `${driftSign * (26 + idx * 8)}px`);
      el.style.setProperty("--tdy", `${idx % 2 === 0 ? -18 : 16}px`);
      el.style.setProperty("--tdelay", `${Math.round(75 + t * 360)}ms`);
      frag.append(el);
    });

    // 2. 沿途爆散 12 枚四角霓虹星芒与像素菱形
    const tones = ["cyan", "pink", "indigo"];
    for (let i = 0; i < 12; i++) {
      const p = document.createElement("span");
      const isSpark = i % 2 === 0;
      const tone = tones[i % tones.length];
      p.className = isSpark ? `trail-spark is-${tone}` : `trail-diamond is-${tone}`;
      if (isSpark) p.innerHTML = SPARK_SVG;
      const t = (i + 0.35) / 12;
      const xPct = isForward ? 92 - t * 84 : 8 + t * 84;
      const yPct = 24 + ((i * 23) % 52);
      const size = isSpark ? 16 + (i % 3) * 7 : 8 + (i % 3) * 4;
      p.style.setProperty("--tx", `${xPct.toFixed(1)}%`);
      p.style.setProperty("--ty", `${yPct.toFixed(1)}%`);
      p.style.setProperty("--ts", `${size}px`);
      p.style.setProperty("--tdx", `${driftSign * (26 + (i % 4) * 14)}px`);
      p.style.setProperty("--tdy", `${((i % 3) - 1) * 26 - 10}px`);
      p.style.setProperty("--tdelay", `${Math.round(50 + t * 400)}ms`);
      frag.append(p);
    }

    trail.append(frag);
  }

  const SPACE_ORDER = { desk: 0, articles: 1, projects: 2 };
  const SPACE_TITLE = {
    desk: "FELIX · DESK",
    articles: "ARTICLE ARCHIVE",
    projects: "ZOOT // PROJECTS",
  };

  function run(fromSpace, targetSpace, commitSwitch) {
    if (reduceMotion.matches) {
      commitSwitch();
      return;
    }
    if (busy) {
      queued = { fromSpace, targetSpace, commitSwitch };
      return;
    }
    busy = true;
    const isForward = (SPACE_ORDER[targetSpace] ?? 1) >= (SPACE_ORDER[fromSpace] ?? 0);
    labelEl.textContent = SPACE_TITLE[targetSpace] ?? "FELIX · DESK";
    sprite.src = isForward ? closureRunLeft : closureRunRight;

    onStart?.(targetSpace);

    // 1. 瞬移至起跑侧（无过渡），强制回流后再启动拉幕冲刺。
    overlay.dataset.dir = isForward ? "forward" : "back";
    overlay.classList.remove("is-entering", "is-leaving", "is-hold");
    overlay.classList.add("is-primed");
    curtain.getBoundingClientRect();

    spawnTrail(isForward);
    overlay.classList.remove("is-primed");
    overlay.classList.add("is-entering");

    // 2. 幕布完全盖满视口瞬间无缝切换底层页面，并短暂停拍展示徽标。
    setTimeout(() => {
      commitSwitch();
      overlay.classList.add("is-hold");

      // 3. 幕布顺势从另一侧高速抽离揭幕，同时通知外部恢复右下角小人。
      setTimeout(() => {
        overlay.classList.remove("is-entering", "is-hold");
        overlay.classList.add("is-leaving");

        setTimeout(() => {
          onEnd?.(targetSpace);
        }, 240);

        setTimeout(() => {
          overlay.classList.remove("is-leaving");
          trail.replaceChildren();
          busy = false;
          if (queued) {
            const next = queued;
            queued = null;
            run(next.fromSpace, next.targetSpace, next.commitSwitch);
          }
        }, 450);
      }, 95);
    }, 520);
  }

  return { run };
}
