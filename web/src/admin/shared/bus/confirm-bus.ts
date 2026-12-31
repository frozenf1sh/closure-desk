/**
 * 全局确认弹窗状态总线（纯逻辑，零 UI 组件依赖），
 * 供路由守卫与各业务页面调用，由 ConfirmHost 订阅渲染。
 */

export interface ConfirmOptions {
  title: string;
  message: string;
  confirmText?: string;
  cancelText?: string;
  tone?: "primary" | "danger";
}

export interface PendingConfirm extends ConfirmOptions {
  resolve: (accepted: boolean) => void;
}

const listeners = new Set<(item: PendingConfirm | null) => void>();
let currentConfirm: PendingConfirm | null = null;

function notify(): void {
  for (const fn of listeners) fn(currentConfirm);
}

export function getCurrentConfirm(): PendingConfirm | null {
  return currentConfirm;
}

export function subscribeConfirm(listener: (item: PendingConfirm | null) => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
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

export function finishConfirm(accepted: boolean): void {
  const pending = currentConfirm;
  currentConfirm = null;
  notify();
  pending?.resolve(accepted);
}
