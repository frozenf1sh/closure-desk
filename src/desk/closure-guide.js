import closureIdle from "../assets/closure/closure-idle.webp";
import closureHover from "../assets/closure/closure-hover.webp";
import closureWave from "../assets/closure/closure-wave.webp";

/**
 * 右下角放大版可露希尔向导小人：
 * - 鼠标悬停仅安静浮出「书桌 / 文章 / 项目」菜单，不循环跳动；
 * - 点击小人时触发一次欢快跳跃动作并固定/切换菜单。
 */
export function mountClosureGuide(root, { onNavigateSpace }) {
  root.innerHTML = `<nav class="closure-menu" aria-label="页面切换">
      <button class="closure-pill" type="button" data-cg="desk" style="--i:0">
        <span class="cg-dot"></span>
        <span class="cg-zh">书桌</span>
        <span class="cg-en">DESK</span>
      </button>
      <button class="closure-pill" type="button" data-cg="articles" style="--i:1">
        <span class="cg-dot"></span>
        <span class="cg-zh">文章</span>
        <span class="cg-en">BLOG</span>
      </button>
      <button class="closure-pill" type="button" data-cg="projects" style="--i:2">
        <span class="cg-dot"></span>
        <span class="cg-zh">项目</span>
        <span class="cg-en">LAB</span>
      </button>
    </nav>
    <button class="closure-avatar-btn" type="button" aria-label="可露希尔页面导航" aria-expanded="false">
      <img class="closure-sprite" id="closure-sprite" src="${closureIdle}" alt="可露希尔" draggable="false">
    </button>`;

  const avatarBtn = root.querySelector(".closure-avatar-btn");
  const sprite = root.querySelector("#closure-sprite");
  const spacePills = [...root.querySelectorAll("[data-cg]")];

  let pinned = false;
  let hovered = false;
  let actionTimer = null;
  let closeTimer = null;

  function settleIdle() {
    avatarBtn.classList.remove("is-hopping");
    sprite.src = closureIdle;
  }

  function playAction(src, duration = 900, hop = false) {
    clearTimeout(actionTimer);
    avatarBtn.classList.remove("is-hopping");
    if (hop) {
      void avatarBtn.offsetWidth;
      avatarBtn.classList.add("is-hopping");
    }
    sprite.src = src;
    actionTimer = setTimeout(() => {
      actionTimer = null;
      settleIdle();
    }, duration);
  }

  function triggerJump() {
    playAction(closureHover, 920, true);
  }

  function triggerWave() {
    playAction(closureWave, 860, false);
  }

  function setMenuOpen(open) {
    root.classList.toggle("is-open", open);
    avatarBtn.setAttribute("aria-expanded", String(open));
  }

  const openFromHover = () => {
    clearTimeout(closeTimer);
    hovered = true;
    setMenuOpen(true);
  };

  avatarBtn.addEventListener("pointerenter", openFromHover);
  root.addEventListener("pointerenter", () => {
    if (root.classList.contains("is-open")) openFromHover();
  });

  root.addEventListener("pointerleave", () => {
    hovered = false;
    if (!pinned) {
      closeTimer = setTimeout(() => {
        if (!hovered && !pinned) setMenuOpen(false);
      }, 240);
    }
  });

  avatarBtn.addEventListener("click", () => {
    pinned = !pinned;
    setMenuOpen(pinned || hovered);
    triggerJump();
  });

  document.addEventListener("pointerdown", (event) => {
    if (pinned && !root.contains(event.target)) {
      pinned = false;
      setMenuOpen(false);
    }
  });

  root.addEventListener("click", (event) => {
    const btn = event.target.closest("[data-cg]");
    if (!btn) return;
    const action = btn.dataset.cg;
    triggerWave();
    if (action === "desk" || action === "articles" || action === "projects") {
      pinned = false;
      setMenuOpen(false);
      onNavigateSpace?.(action);
    }
  });

  return {
    syncSpace(spaceId) {
      for (const pill of spacePills) {
        pill.classList.toggle("is-active", pill.dataset.cg === spaceId);
      }
    },
    wave: triggerWave,
    jump: triggerJump,
  };
}
