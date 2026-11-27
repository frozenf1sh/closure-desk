/**
 * 通用 3D 鼠标跟随微倾、分层视差与轻玻璃高光控制器（静止自动休眠零开销）。
 * 用于桌面终端窗体与友链罗德岛通行证立牌。
 */
export function mountTilt(wrap, {
  maxRx = 2.6,
  maxRy = 3.2,
  dampFocusedInput = true,
} = {}) {
  if (!wrap) return;
  const finePointer = matchMedia("(hover: hover) and (pointer: fine)");
  const reduceMotion = matchMedia("(prefers-reduced-motion: reduce)");

  let curX = 0;
  let curY = 0;
  let curGlare = 0;
  let targetX = 0;
  let targetY = 0;
  let targetGlare = 0;
  let gx = 50;
  let gy = 50;
  let raf = 0;
  let active = false;

  function applyVars() {
    const rx = (-curY * maxRx).toFixed(3);
    const ry = (curX * maxRy).toFixed(3);
    wrap.style.setProperty("--tx", curX.toFixed(4));
    wrap.style.setProperty("--ty", curY.toFixed(4));
    wrap.style.setProperty("--rx", `${rx}deg`);
    wrap.style.setProperty("--ry", `${ry}deg`);
    wrap.style.setProperty("--gx", `${gx.toFixed(1)}%`);
    wrap.style.setProperty("--gy", `${gy.toFixed(1)}%`);
    wrap.style.setProperty("--glare", curGlare.toFixed(3));
  }

  function reset() {
    cancelAnimationFrame(raf);
    raf = 0;
    curX = curY = curGlare = targetX = targetY = targetGlare = 0;
    wrap.classList.remove("is-tilting");
    for (const prop of ["--tx", "--ty", "--rx", "--ry", "--gx", "--gy", "--glare"]) {
      wrap.style.removeProperty(prop);
    }
  }

  function tick() {
    raf = 0;
    const ease = active ? 0.14 : 0.10;
    curX += (targetX - curX) * ease;
    curY += (targetY - curY) * ease;
    curGlare += (targetGlare - curGlare) * ease;
    applyVars();

    const settled = !active
      && Math.abs(curX) < 0.002
      && Math.abs(curY) < 0.002
      && Math.abs(curGlare) < 0.004;

    if (settled) {
      reset();
      return;
    }
    raf = requestAnimationFrame(tick);
  }

  function ensureRunning() {
    if (!raf) raf = requestAnimationFrame(tick);
  }

  wrap.addEventListener("pointermove", (event) => {
    if (!finePointer.matches || reduceMotion.matches) return;
    const rect = wrap.getBoundingClientRect();
    if (!rect.width || !rect.height) return;
    const nx = Math.max(-1, Math.min(1, ((event.clientX - rect.left) / rect.width) * 2 - 1));
    const ny = Math.max(-1, Math.min(1, ((event.clientY - rect.top) / rect.height) * 2 - 1));
    // 输入框聚焦打字时自动减缓倾角幅度，保证文字锐利稳重。
    const damp = dampFocusedInput && wrap.contains(document.activeElement)
      && document.activeElement?.matches("input, textarea") ? 0.35 : 1;
    targetX = nx * damp;
    targetY = ny * damp;
    targetGlare = damp;
    gx = ((nx + 1) * 50);
    gy = ((ny + 1) * 50);
    active = true;
    wrap.classList.add("is-tilting");
    ensureRunning();
  }, { passive: true });

  wrap.addEventListener("pointerleave", () => {
    active = false;
    targetX = 0;
    targetY = 0;
    targetGlare = 0;
    ensureRunning();
  });

  reduceMotion.addEventListener("change", () => {
    if (reduceMotion.matches) reset();
  });
}

/** 为可露希尔终端窗挂载克制的 3D 鼠标跟随倾斜、分层视差与轻玻璃高光。 */
export function mountTerminalTilt(wrap) {
  mountTilt(wrap, { maxRx: 2.6, maxRy: 3.2, dampFocusedInput: true });
}
