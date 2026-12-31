/**
 * 全局可露希尔风格自定义确认浮窗视图（状态总线见 ../bus/confirm-bus.ts）。
 */
import { useEffect, useState } from "preact/hooks";
import { finishConfirm, getCurrentConfirm, subscribeConfirm, type PendingConfirm } from "../bus/confirm-bus.ts";

export function ConfirmHost() {
  const [item, setItem] = useState<PendingConfirm | null>(() => getCurrentConfirm());

  useEffect(() => subscribeConfirm(setItem), []);

  useEffect(() => {
    if (!item) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        finishConfirm(false);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [item]);

  if (!item) return null;

  return (
    <div
      class="adm-modal-backdrop adm-confirm-backdrop"
      role="presentation"
      onClick={(e) => {
        if (e.target === e.currentTarget) finishConfirm(false);
      }}
    >
      <div class="adm-modal adm-confirm-modal" role="alertdialog" aria-modal="true" aria-labelledby="adm-confirm-title" data-confirm-dialog>
        <div class="adm-top-rail" aria-hidden="true"><i /><i /><i /></div>
        <header class="adm-modal-head">
          <h3 id="adm-confirm-title">{item.title}</h3>
        </header>
        <div class="adm-modal-body">
          <p class="adm-confirm-msg">{item.message}</p>
        </div>
        <footer class="adm-modal-foot">
          <button type="button" class="adm-btn" onClick={() => finishConfirm(false)} data-confirm-cancel>
            {item.cancelText || "取消"}
          </button>
          <button
            type="button"
            class={`adm-btn ${item.tone === "danger" ? "is-danger-solid" : "is-primary"}`}
            onClick={() => finishConfirm(true)}
            data-confirm-accept
          >
            {item.confirmText || "确认"}
          </button>
        </footer>
      </div>
    </div>
  );
}
