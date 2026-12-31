/**
 * 可露希尔终端三键交互控制器：
 * - − 休眠幕布 / □ FLIP 居中放大浮窗 / × 清屏兼重置；
 * - 支持任意空间通过 ⌘K / Ctrl+K 呼出，关闭时无损归还终端 DOM 节点回书桌槽位。
 */
import closureIcon from "../../../assets/closure/closure-icon.webp";
import { escapeHtml } from "../../../shared/dom/html.ts";

export function mountTerminalWindowControls({
  termCard,
  termBodySlot,
  termSleepVeil,
  termModal,
  minBtn,
  maxBtn,
  clearBtn,
  cmdKBtn,
  terminal,
  initialProfile,
  getActiveSpace,
  onBeforeOpenModal,
}) {
  const reduceMotion = matchMedia("(prefers-reduced-motion: reduce)");
  let termSleeping = false;
  let termModalAnim = null;

  function setSleep(next) {
    termSleeping = Boolean(next);
    termCard.classList.toggle("is-sleeping", termSleeping);
    if (termSleepVeil) termSleepVeil.hidden = !termSleeping;
    if (!termSleeping && !termModal?.open) terminal.focus();
  }

  if (termModal) {
    termModal.innerHTML = `<div class="term-modal-shell" id="term-modal-shell">
      <header class="term-chrome closure-titlebar">
        <div class="closure-title-left">
          <img class="closure-win-icon" src="${closureIcon}" alt="" aria-hidden="true">
          <span class="closure-win-brand">CLOSURE</span>
          <span class="closure-win-sep" aria-hidden="true">//</span>
          <span class="term-title" id="term-modal-title">${escapeHtml(initialProfile.username)}@${escapeHtml(initialProfile.hostname)}</span>
          <span class="tm-focus-badge">FOCUS</span>
        </div>
        <div class="closure-win-right">
          <div class="closure-win-btns">
            <button class="cw-btn is-min" type="button" data-tm-close title="收起回书桌 (Esc)" aria-label="收起回书桌">−</button>
            <button class="cw-btn is-max" type="button" data-tm-clear title="清屏（空屏再点恢复欢迎页）" aria-label="清空或重置终端">CLR</button>
            <button class="cw-btn is-close" type="button" data-tm-close title="关闭浮窗" aria-label="关闭终端浮窗">×</button>
          </div>
        </div>
      </header>
      <div class="closure-subbar" aria-hidden="true">
        <span class="closure-arrows">◂ ▸ ◉</span>
        <span class="closure-path" id="term-modal-path">~${escapeHtml(initialProfile.home)}</span>
        <span class="closure-freq">ESC / ⌘K 关闭浮窗</span>
      </div>
      <div class="term-modal-body" id="term-modal-body"></div>
    </div>`;
  }

  const termModalBody = termModal?.querySelector("#term-modal-body");

  function returnShellToDesk() {
    if (terminal.shell && terminal.shell.parentElement !== termBodySlot) {
      termBodySlot.append(terminal.shell);
    }
    termCard.classList.remove("is-popped-out");
  }

  function openModal(originEl = null) {
    if (!termModal || termModal.open || !termModalBody) return;
    onBeforeOpenModal?.();
    if (termSleeping) setSleep(false);
    termModalBody.append(terminal.shell);
    termCard.classList.add("is-popped-out");
    termModal.showModal();

    const shellEl = termModal.querySelector("#term-modal-shell");
    if (!reduceMotion.matches && shellEl && typeof shellEl.animate === "function") {
      termModalAnim?.cancel();
      const sourceEl = originEl ?? (getActiveSpace() === "desk" ? termCard : cmdKBtn);
      const from = sourceEl?.getBoundingClientRect();
      const to = shellEl.getBoundingClientRect();
      const hasOrigin = from && from.width > 0 && from.height > 0 && to.width > 0;
      const dx = hasOrigin ? (from.left + from.width / 2) - (to.left + to.width / 2) : 0;
      const dy = hasOrigin ? (from.top + from.height / 2) - (to.top + to.height / 2) : -18;
      const sx = hasOrigin ? Math.max(0.28, Math.min(0.76, from.width / to.width)) : 0.9;
      termModalAnim = shellEl.animate(
        [
          { opacity: 0.15, transform: `translate3d(${dx.toFixed(1)}px, ${dy.toFixed(1)}px, 0) scale(${sx.toFixed(3)})` },
          { opacity: 1, transform: "translate3d(0, 0, 0) scale(1)" },
        ],
        { duration: 320, easing: "cubic-bezier(.22, 1, .36, 1)" },
      );
    }
    terminal.focus();
  }

  function closeModal() {
    if (!termModal?.open) return;
    termModalAnim?.cancel();
    termModal.close();
  }

  function togglePalette(originEl = null) {
    if (termModal?.open) closeModal();
    else openModal(originEl);
  }

  function syncProfileHeader(profile) {
    const termHost = `${profile.username}@${profile.hostname}`;
    const termHomePath = `~${profile.home}`;
    const deskTitle = termCard?.querySelector(".term-title");
    const deskPath = termCard?.querySelector(".closure-path");
    const modalTitle = termModal?.querySelector("#term-modal-title");
    const modalPath = termModal?.querySelector("#term-modal-path");
    if (deskTitle) deskTitle.textContent = termHost;
    if (deskPath) deskPath.textContent = termHomePath;
    if (modalTitle) modalTitle.textContent = termHost;
    if (modalPath) modalPath.textContent = termHomePath;
  }

  termModal?.addEventListener("close", returnShellToDesk);
  termModal?.addEventListener("click", (event) => {
    if (event.target === termModal || event.target.closest("[data-tm-close]")) {
      closeModal();
      return;
    }
    if (event.target.closest("[data-tm-clear]")) {
      terminal.clearOrReset();
    }
  });

  minBtn?.addEventListener("click", () => {
    if (termModal?.open) closeModal();
    setSleep(!termSleeping);
  });
  termSleepVeil?.addEventListener("click", () => setSleep(false));
  maxBtn?.addEventListener("click", () => togglePalette());
  clearBtn?.addEventListener("click", () => {
    if (termSleeping) setSleep(false);
    terminal.clearOrReset();
  });

  return { openModal, closeModal, togglePalette, syncProfileHeader };
}
