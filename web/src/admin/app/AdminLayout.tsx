/**
 * Closure Desk Studio 管理主布局壳：
 * - 沿用游客页浅雾点阵纸桌与夜墨紫蓝双模式、可露希尔像素徽标与三色霓虹顶栏细线；
 * - 导航按使用频次分层：5 个核心创作空间 + 底部低频「站点与维护」。
 */
import type { ComponentChildren } from "preact";
import { useEffect, useState } from "preact/hooks";
import closureIcon from "../../assets/closure/closure-icon.webp";
import { readSetting, writeSetting } from "../../shared/dom/settings.ts";
import { resolveSiteUrl } from "../../shared/url/base.ts";
import { logoutAdmin, type AdminSession } from "../shared/lib/auth.ts";
import { adminRouteHref, navigateAdmin, type AdminRoute } from "../shared/lib/router.ts";
import { AdminIcon, type AdminIconName } from "../shared/ui/AdminIcons.tsx";

interface NavItem {
  id: string;
  label: string;
  desc: string;
  icon: AdminIconName;
  route: AdminRoute;
}

const STUDIO_NAV: NavItem[] = [
  { id: "desk", label: "书桌布置", desc: "便利贴 · 社媒 · 日历", icon: "desk", route: { page: "desk" } },
  { id: "friends", label: "友链通行证", desc: "好友与本站名片", icon: "friends", route: { page: "friends" } },
  { id: "posts", label: "文章写作", desc: "草稿与发布", icon: "posts", route: { page: "posts" } },
  { id: "gallery", label: "画廊展陈", desc: "拍立得相片叠", icon: "gallery", route: { page: "gallery" } },
  { id: "music", label: "音乐歌单", desc: "塞壬唱片与曲目", icon: "music", route: { page: "music" } },
  { id: "portfolio", label: "项目与履历", desc: "采购部橱窗", icon: "portfolio", route: { page: "portfolio" } },
];

const ROUTE_TITLE: Record<AdminRoute["page"], { title: string; kicker: string }> = {
  desk: { title: "书桌布置", kicker: "DESK // STUDIO" },
  friends: { title: "友链通行证", kicker: "RHODES // PASSES" },
  posts: { title: "文章写作", kicker: "READING // ROOM" },
  "post-edit": { title: "文章编辑器", kicker: "EDITOR // LIVE" },
  gallery: { title: "画廊展陈", kicker: "POLAROID // DECK" },
  music: { title: "音乐歌单", kicker: "MONSTER SIREN // DECK" },
  portfolio: { title: "项目与履历", kicker: "CLOSURE // SHOP" },
  settings: { title: "站点与维护", kicker: "SYSTEM // CONFIG" },
};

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
    readSetting<string>("color-mode", "light") === "dark" ? "dark" : "light",
  );
  const [loggingOut, setLoggingOut] = useState(false);

  useEffect(() => {
    document.documentElement.dataset.mode = mode;
    writeSetting("color-mode", mode);
    const meta = document.querySelector('meta[name="theme-color"]');
    if (meta) meta.setAttribute("content", mode === "dark" ? "#0f1222" : "#eceffa");
  }, [mode]);

  const activeNav = route.page === "post-edit" ? "posts" : route.page;
  const pageInfo = ROUTE_TITLE[route.page];

  async function handleLogout() {
    setLoggingOut(true);
    try {
      await logoutAdmin();
    } finally {
      setLoggingOut(false);
    }
  }

  function onNavClick(e: MouseEvent, target: AdminRoute) {
    if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) return;
    e.preventDefault();
    navigateAdmin(target);
  }

  return (
    <div class="adm-shell">
      <aside class="adm-sidebar" aria-label="管理导航">
        <div class="adm-brand">
          <div class="adm-brand-avatar">
            <img src={closureIcon} alt="" aria-hidden="true" />
          </div>
          <div class="adm-brand-text">
            <strong>Closure Desk</strong>
            <small>STUDIO // WORKBENCH</small>
          </div>
        </div>

        <div class="adm-nav-section-label">创作空间</div>
        <nav class="adm-nav">
          {STUDIO_NAV.map((item) => {
            const active = activeNav === item.id;
            return (
              <a
                key={item.id}
                href={adminRouteHref(item.route)}
                class={`adm-nav-item${active ? " is-active" : ""}`}
                aria-current={active ? "page" : undefined}
                data-admin-nav={item.id}
                onClick={(e) => onNavClick(e, item.route)}
              >
                <span class="adm-nav-ico"><AdminIcon name={item.icon} size={17} /></span>
                <span class="adm-nav-copy">
                  <b>{item.label}</b>
                  <em>{item.desc}</em>
                </span>
              </a>
            );
          })}
        </nav>

        <div class="adm-sidebar-bottom">
          <div class="adm-nav-section-label">系统</div>
          <a
            href={adminRouteHref({ page: "settings", tab: "general" })}
            class={`adm-nav-item is-compact${activeNav === "settings" ? " is-active" : ""}`}
            aria-current={activeNav === "settings" ? "page" : undefined}
            data-admin-nav="settings"
            onClick={(e) => onNavClick(e, { page: "settings", tab: "general" })}
          >
            <span class="adm-nav-ico"><AdminIcon name="settings" size={16} /></span>
            <span class="adm-nav-copy"><b>站点与维护</b></span>
          </a>

          <a
            class="adm-visit-desk"
            href={resolveSiteUrl("")}
            target="_blank"
            rel="noopener noreferrer"
          >
            <span>打开游客书桌</span>
            <AdminIcon name="external" size={14} />
          </a>
        </div>
      </aside>

      <div class="adm-main">
        <header class="adm-topbar">
          <div class="adm-topbar-left">
            <span class="adm-topbar-kicker">{pageInfo.kicker}</span>
            <span class="adm-topbar-sep" aria-hidden="true">/</span>
            <span class="adm-topbar-title">{pageInfo.title}</span>
          </div>

          <div class="adm-topbar-right">
            <div class="adm-user-chip">
              <span class="adm-status-dot" aria-hidden="true" />
              <span class="adm-user-name">{session.displayName}</span>
              {session.authMode === "dev" && <span class="adm-pill is-warning">DEV</span>}
            </div>
            <button
              type="button"
              class="adm-icon-btn"
              onClick={() => setMode((m) => (m === "dark" ? "light" : "dark"))}
              title={mode === "dark" ? "切换浅雾纸桌" : "切换夜墨书桌"}
              aria-label={mode === "dark" ? "切换浅雾纸桌" : "切换夜墨书桌"}
            >
              <AdminIcon name={mode === "dark" ? "sun" : "moon"} size={16} />
            </button>
            <button
              type="button"
              class="adm-btn is-sm is-ghost"
              disabled={loggingOut}
              onClick={handleLogout}
              data-admin-logout
            >
              <AdminIcon name="logout" size={14} />
              <span>{loggingOut ? "退出中…" : "退出"}</span>
            </button>
          </div>
        </header>

        <main class="adm-content">{children}</main>
      </div>
    </div>
  );
}
