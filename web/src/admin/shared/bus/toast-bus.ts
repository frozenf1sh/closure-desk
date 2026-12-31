/**
 * 全局 Toast 通知总线（纯逻辑，零 UI 组件依赖），由 ToastHost 订阅渲染。
 */

export interface ToastItem {
  id: number;
  kind: "info" | "success" | "error";
  text: string;
}

let seq = 1;
let items: ToastItem[] = [];
const listeners = new Set<(next: ToastItem[]) => void>();

function notify(): void {
  const copy = [...items];
  for (const fn of listeners) fn(copy);
}

export function getToasts(): ToastItem[] {
  return items;
}

export function subscribeToasts(listener: (next: ToastItem[]) => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function pushToast(text: string, kind: ToastItem["kind"] = "info", durationMs = 3600): void {
  const id = seq++;
  items = [...items.slice(-4), { id, kind, text }];
  notify();
  setTimeout(() => {
    items = items.filter((item) => item.id !== id);
    notify();
  }, durationMs);
}

export function dismissToast(id: number): void {
  items = items.filter((item) => item.id !== id);
  notify();
}
