/** 可露希尔风互动粒子背景：四角星芒、像素菱形、十字准星、鼠标磁吸连线与点击波纹；隐藏空间自动休眠零开销。 */
export function mountDeskCanvas(canvas, surface, { count = 42, speed = 1 } = {}) {
  if (!canvas || typeof canvas.getContext !== "function") return;
  const ctx = canvas.getContext("2d");
  if (!ctx) return;

  const reduceMotion = matchMedia("(prefers-reduced-motion: reduce)");
  const spaceEl = canvas.closest(".space");
  let width = 0;
  let height = 0;
  let dpr = 1;
  let raf = 0;
  let pointer = { x: -9999, y: -9999, active: false };
  const ripples = [];

  const nodes = Array.from({ length: count }, (_, i) => ({
    x: Math.random(),
    y: Math.random(),
    vx: (Math.random() - 0.5) * 0.00023 * speed,
    vy: (Math.random() - 0.5) * 0.00019 * speed,
    r: 1.7 + (i % 4) * 0.72,
    kind: i % 5 === 0 ? "spark" : i % 3 === 0 ? "diamond" : i % 4 === 0 ? "cross" : "dot",
    tone: i % 3,
    phase: Math.random() * Math.PI * 2,
  }));

  function isActiveSpace() {
    return !spaceEl || spaceEl.classList.contains("is-active");
  }

  function palette() {
    const dark = document.documentElement.dataset.mode === "dark";
    const theresa = document.documentElement.dataset.accent === "theresa";
    if (dark) {
      return {
        primary: theresa ? "255, 108, 182" : "77, 226, 218",
        secondary: "110, 122, 255",
        pink: "255, 62, 157",
        alpha: 0.44,
      };
    }
    return {
      primary: theresa ? "212, 70, 138" : "76, 88, 226",
      secondary: "26, 194, 186",
      pink: "242, 74, 156",
      alpha: 0.34,
    };
  }

  function drawSpark(size, fill) {
    ctx.beginPath();
    ctx.moveTo(0, -size);
    ctx.quadraticCurveTo(0, 0, size, 0);
    ctx.quadraticCurveTo(0, 0, 0, size);
    ctx.quadraticCurveTo(0, 0, -size, 0);
    ctx.quadraticCurveTo(0, 0, 0, -size);
    ctx.closePath();
    ctx.fillStyle = fill;
    ctx.fill();
  }

  function resize() {
    const rect = canvas.parentElement.getBoundingClientRect();
    dpr = Math.min(window.devicePixelRatio || 1, 2);
    width = Math.max(1, rect.width);
    height = Math.max(1, rect.height);
    canvas.width = Math.round(width * dpr);
    canvas.height = Math.round(height * dpr);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  }

  function draw(t) {
    ctx.clearRect(0, 0, width, height);
    const pal = palette();
    const tones = [pal.primary, pal.secondary, pal.pink];

    for (const n of nodes) {
      n.x += n.vx;
      n.y += n.vy;
      if (n.x < -0.02) n.x = 1.02;
      if (n.x > 1.02) n.x = -0.02;
      if (n.y < -0.02) n.y = 1.02;
      if (n.y > 1.02) n.y = -0.02;

      const px = n.x * width;
      const py = n.y * height;
      const color = tones[n.tone];

      if (pointer.active) {
        const dx = pointer.x - px;
        const dy = pointer.y - py;
        const dist = Math.hypot(dx, dy);
        if (dist < 185 && dist > 1) {
          const pull = (1 - dist / 185) * 0.000018;
          n.x += (dx / dist) * pull * width * 0.01;
          n.y += (dy / dist) * pull * height * 0.01;
          ctx.beginPath();
          ctx.moveTo(px, py);
          ctx.lineTo(pointer.x, pointer.y);
          ctx.strokeStyle = `rgba(${pal.primary}, ${(1 - dist / 185) * pal.alpha * 0.62})`;
          ctx.lineWidth = 0.9;
          ctx.stroke();
        }
      }

      const pulse = 0.62 + 0.38 * Math.sin(t * 0.0015 + n.phase);
      ctx.save();
      ctx.translate(px, py);
      if (n.kind === "spark") {
        drawSpark(n.r * 2.2, `rgba(${color}, ${pal.alpha * pulse * 1.15})`);
      } else if (n.kind === "diamond") {
        ctx.rotate(Math.PI / 4 + Math.sin(t * 0.0007 + n.phase) * 0.25);
        ctx.fillStyle = `rgba(${color}, ${pal.alpha * pulse})`;
        const s = n.r * 1.7;
        ctx.fillRect(-s / 2, -s / 2, s, s);
      } else if (n.kind === "cross") {
        const s = n.r * 1.65;
        ctx.strokeStyle = `rgba(${color}, ${pal.alpha * pulse * 0.9})`;
        ctx.lineWidth = 1.1;
        ctx.beginPath();
        ctx.moveTo(-s, 0); ctx.lineTo(s, 0);
        ctx.moveTo(0, -s); ctx.lineTo(0, s);
        ctx.stroke();
      } else {
        ctx.beginPath();
        ctx.arc(0, 0, n.r, 0, Math.PI * 2);
        ctx.fillStyle = `rgba(${pal.primary}, ${pal.alpha * pulse * 0.72})`;
        ctx.fill();
      }
      ctx.restore();
    }

    for (let i = 0; i < nodes.length; i++) {
      const a = nodes[i];
      const ax = a.x * width;
      const ay = a.y * height;
      for (let j = i + 1; j < nodes.length; j++) {
        const b = nodes[j];
        const dist = Math.hypot(ax - b.x * width, ay - b.y * height);
        if (dist < 122) {
          ctx.beginPath();
          ctx.moveTo(ax, ay);
          ctx.lineTo(b.x * width, b.y * height);
          ctx.strokeStyle = `rgba(${pal.primary}, ${(1 - dist / 122) * pal.alpha * 0.24})`;
          ctx.lineWidth = 0.75;
          ctx.stroke();
        }
      }
    }

    for (let i = ripples.length - 1; i >= 0; i--) {
      const r = ripples[i];
      const age = (t - r.born) / 760;
      if (age >= 1) { ripples.splice(i, 1); continue; }
      const ease = 1 - Math.pow(1 - age, 3);
      const radius = 10 + ease * 116;
      ctx.beginPath();
      ctx.arc(r.x, r.y, radius, 0, Math.PI * 2);
      ctx.strokeStyle = `rgba(${pal.primary}, ${(1 - age) * 0.45})`;
      ctx.lineWidth = 1.3;
      ctx.stroke();

      ctx.beginPath();
      ctx.arc(r.x, r.y, radius * 0.56, 0, Math.PI * 2);
      ctx.strokeStyle = `rgba(${pal.pink}, ${(1 - age) * 0.28})`;
      ctx.lineWidth = 0.9;
      ctx.stroke();
    }

    if (!reduceMotion.matches && !document.hidden && isActiveSpace()) {
      raf = requestAnimationFrame(draw);
    } else {
      raf = 0;
    }
  }

  function start() {
    cancelAnimationFrame(raf);
    raf = 0;
    if (reduceMotion.matches || document.hidden || !isActiveSpace()) {
      if (reduceMotion.matches) ctx.clearRect(0, 0, width, height);
      return;
    }
    resize();
    raf = requestAnimationFrame(draw);
  }

  surface.addEventListener("pointermove", (event) => {
    const rect = canvas.getBoundingClientRect();
    pointer = { x: event.clientX - rect.left, y: event.clientY - rect.top, active: true };
  }, { passive: true });
  surface.addEventListener("pointerleave", () => { pointer.active = false; });
  surface.addEventListener("pointerdown", (event) => {
    if (event.target.closest("article, nav, dialog, button, a, input, textarea, .outline-dock, .desk-island > *")) return;
    const rect = canvas.getBoundingClientRect();
    ripples.push({ x: event.clientX - rect.left, y: event.clientY - rect.top, born: performance.now() });
  });

  new ResizeObserver(resize).observe(canvas.parentElement);
  if (spaceEl) {
    new MutationObserver(start).observe(spaceEl, { attributes: true, attributeFilter: ["class"] });
  }
  document.addEventListener("visibilitychange", start);
  reduceMotion.addEventListener("change", start);
  resize();
  start();
}
