/**
 * 右侧滑出编辑抽屉：用于画廊、项目等在不离开主视觉画布的情况下聚焦编辑。
 */
import type { ComponentChildren } from "preact";
import { useLayoutEffect, useRef } from "preact/hooks";
import { AdminIcon } from "./AdminIcons.tsx";

export function SlideDrawer({
  open,
  title,
  subtitle,
  wide = false,
  onClose,
  footer,
  children,
}: {
  open: boolean;
  title: string;
  subtitle?: string;
  wide?: boolean;
  onClose: () => void;
  footer?: ComponentChildren;
  children: ComponentChildren;
}) {
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  useLayoutEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onCloseRef.current();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open]);

  if (!open) return null;

  return (
    <div
      class="adm-drawer-backdrop"
      role="presentation"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div class={`adm-drawer${wide ? " is-wide" : ""}`} role="dialog" aria-modal="true" aria-label={title}>
        <div class="adm-top-rail" aria-hidden="true"><i /><i /><i /></div>
        <header class="adm-drawer-head">
          <div>
            <h3>{title}</h3>
            {subtitle && <p>{subtitle}</p>}
          </div>
          <button type="button" class="adm-icon-btn" onClick={onClose} aria-label="关闭抽屉">
            <AdminIcon name="close" size={16} />
          </button>
        </header>
        <div class="adm-drawer-body">{children}</div>
        {footer && <footer class="adm-drawer-foot">{footer}</footer>}
      </div>
    </div>
  );
}
