/**
 * 全局可露希尔风格自定义确认浮窗，全面替代原生 window.confirm()。
 */
import { useEffect, useState } from "preact/hooks";

export interface ConfirmOptions {
  title: string;
  message: string;
  confirmText?: string;
  cancelText?: string;
  tone?: "primary" | "danger";
}

interface PendingConfirm extends ConfirmOptions {
  resolve: (accepted: boolean) => void;
}

const listeners = new Set<(item: PendingConfirm | null) => void>();
let currentConfirm: PendingConfirm | null = null;

function notify() {
  for (const fn of listeners) fn(currentConfirm);
}

/** 唤起异步确认浮窗，用户点击确认返回 true，取消/Esc 返回 false。 */
export function requestConfirm(options: ConfirmOptions): Promise<boolean> {
  if (currentConfirm) {
    currentConfirm.resolve(false);
  }
  return new Promise<boolean>((resolve) => {
    currentConfirm = { ...options, resolve };
    notify();
  });
}

function finish(accepted: boolean) {
  const pending = currentConfirm;
  currentConfirm = null;
  notify();
  pending?.resolve(accepted);
}

export function ConfirmHost() {
  const [item, setItem] = useState<PendingConfirm | null>(currentConfirm);

  useEffect(() => {
    listeners.add(setItem);
    return () => {
      listeners.delete(setItem);
    };
  }, []);

  useEffect(() => {
    if (!item) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        finish(false);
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
        if (e.target === e.currentTarget) finish(false);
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
          <button type="button" class="adm-btn" onClick={() => finish(false)} data-confirm-cancel>
            {item.cancelText || "取消"}
          </button>
          <button
            type="button"
            class={`adm-btn ${item.tone === "danger" ? "is-danger-solid" : "is-primary"}`}
            onClick={() => finish(true)}
            data-confirm-accept
          >
            {item.confirmText || "确认"}
          </button>
        </footer>
      </div>
    </div>
  );
}
