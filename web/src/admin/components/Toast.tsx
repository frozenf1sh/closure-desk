/**
 * 全局轻量 Toast 通知总线与视图组件。
 */
import { useEffect, useState } from "preact/hooks";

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

export function pushToast(text: string, kind: ToastItem["kind"] = "info", durationMs = 3600): void {
  const id = seq++;
  items = [...items.slice(-4), { id, kind, text }];
  notify();
  setTimeout(() => {
    items = items.filter((item) => item.id !== id);
    notify();
  }, durationMs);
}

export function ToastHost() {
  const [list, setList] = useState<ToastItem[]>(items);

  useEffect(() => {
    listeners.add(setList);
    return () => {
      listeners.delete(setList);
    };
  }, []);

  if (!list.length) return null;
  return (
    <div class="adm-toast-host" role="status" aria-live="polite">
      {list.map((item) => (
        <div key={item.id} class={`adm-toast is-${item.kind}`}>
          <span>{item.text}</span>
          <button
            type="button"
            class="adm-toast-close"
            aria-label="关闭提示"
            onClick={() => {
              items = items.filter((x) => x.id !== item.id);
              notify();
            }}
          >
            ×
          </button>
        </div>
      ))}
    </div>
  );
}
