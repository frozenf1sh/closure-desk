/**
 * 管理后台主布局壳：左侧导航、顶栏会话状态、明暗切换与内容视口。
 */
import type { ComponentChildren } from "preact";
import { useEffect, useState } from "preact/hooks";
import { logoutAdmin, type AdminSession } from "../lib/auth.ts";
import { resolveSiteUrl } from "../lib/base.ts";
import { adminRouteHref, navigateAdmin, type AdminRoute } from "../lib/router.ts";
import { readSetting, writeSetting } from "../../shared/settings.js";

interface NavItem {
  id: AdminRoute["page"];
  label: string;
  code: string;
  route: AdminRoute;
}

const NAV_ITEMS: NavItem[] = [
  { id: "posts", label: "文章与发布", code: "01", route: { page: "posts" } },
  { id: "desk", label: "书桌与资料", code: "02", route: { page: "desk" } },
  { id: "portfolio", label: "项目与履历", code: "03", route: { page: "portfolio" } },
  { id: "gallery", label: "画廊展陈", code: "04", route: { page: "gallery" } },
  { id: "music", label: "音乐与歌单", code: "05", route: { page: "music" } },
  { id: "media", label: "媒体资产库", code: "06", route: { page: "media" } },
];

export function AdminLayout({
  session,
  route,
  children,
}: {
  session: AdminSession;
  route: AdminRoute;
  children: ComponentChildren;
}) {
  const [mode, setMode] = useState<"light" | "dark">(() =>
    readSetting("color-mode", "light") === "dark" ? "dark" : "light",
  );
  const [loggingOut, setLoggingOut] = useState(false);

  useEffect(() => {
    document.documentElement.dataset.mode = mode;
    writeSetting("color-mode", mode);
    const meta = document.querySelector('meta[name="theme-color"]');
    if (meta) meta.setAttribute("content", mode === "dark" ? "#0f1222" : "#eceffa");
  }, [mode]);

  const activeNav = route.page === "post-edit" ? "posts" : route.page;

  async function handleLogout() {
    setLoggingOut(true);
    try {
      await logoutAdmin();
    } finally {
      setLoggingOut(false);
    }
  }

  return (
    <div class="adm-shell">
      <aside class="adm-sidebar" aria-label="管理导航">
        <div class="adm-brand">
          <span class="adm-brand-badge">CD</span>
          <div>
            <strong>Closure Desk</strong>
            <small>ADMIN // CONSOLE</small>
          </div>
        </div>

        <nav class="adm-nav">
          {NAV_ITEMS.map((item) => {
            const active = activeNav === item.id;
            return (
              <a
                key={item.id}
                href={adminRouteHref(item.route)}
                class={`adm-nav-item${active ? " is-active" : ""}`}
                aria-current={active ? "page" : undefined}
                data-admin-nav={item.id}
                onClick={(e) => {
                  if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) return;
                  e.preventDefault();
                  navigateAdmin(item.route);
                }}
              >
                <span class="adm-nav-code">{item.code}</span>
                <span>{item.label}</span>
              </a>
            );
          })}
        </nav>

        <div class="adm-sidebar-foot">
          <a class="adm-btn is-ghost is-block" href={resolveSiteUrl("")} target="_blank" rel="noopener noreferrer">
            打开访客书桌 ↗
          </a>
        </div>
      </aside>

      <div class="adm-main">
        <header class="adm-topbar">
          <div class="adm-topbar-left">
            <span class="adm-status-dot" aria-hidden="true" />
            <span class="adm-user-name">{session.displayName}</span>
            {session.authMode === "dev" && <span class="adm-pill is-warning">DEV AUTH</span>}
          </div>
          <div class="adm-topbar-right">
            <button
              type="button"
              class="adm-btn is-sm"
              onClick={() => setMode((m) => (m === "dark" ? "light" : "dark"))}
            >
              {mode === "dark" ? "浅色纸桌" : "夜墨深色"}
            </button>
            <button
              type="button"
              class="adm-btn is-sm"
              disabled={loggingOut}
              onClick={handleLogout}
              data-admin-logout
            >
              {loggingOut ? "退出中…" : "退出登录"}
            </button>
          </div>
        </header>

        <main class="adm-content">{children}</main>
      </div>
    </div>
  );
}
