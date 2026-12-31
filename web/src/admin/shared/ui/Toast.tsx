/**
 * 全局轻量 Toast 通知视图组件（状态总线见 ../bus/toast-bus.ts）。
 */
import { useEffect, useState } from "preact/hooks";
import { dismissToast, getToasts, subscribeToasts, type ToastItem } from "../bus/toast-bus.ts";

export function ToastHost() {
  const [list, setList] = useState<ToastItem[]>(() => getToasts());

  useEffect(() => subscribeToasts(setList), []);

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
            onClick={() => dismissToast(item.id)}
          >
            ×
          </button>
        </div>
      ))}
    </div>
  );
}
