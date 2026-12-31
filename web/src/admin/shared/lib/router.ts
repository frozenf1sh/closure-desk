/**
 * 管理后台轻量 History 路由器：
 * - 默认落地页为「书桌布置」（/admin/desk）；
 * - 支持 /admin/settings（含 /admin/media 兼容直达存储清理）与未保存自定义确认拦截。
 */
import { useEffect, useState } from "preact/hooks";
import { resolveAdminBasePath } from "../../../shared/url/base.ts";
import { requestConfirm } from "../bus/confirm-bus.ts";

export type SettingsTab = "general" | "github" | "media";

export type AdminRoute =
  | { page: "desk" }
  | { page: "posts" }
  | { page: "post-edit"; id: string }
  | { page: "gallery" }
  | { page: "friends" }
  | { page: "music" }
  | { page: "portfolio" }
  | { page: "settings"; tab?: SettingsTab };

const basePath = resolveAdminBasePath();

/** 将浏览器 pathname 解析为后台强类型路由。 */
export function parseAdminRoute(pathname: string = globalThis.location?.pathname || "/admin/"): AdminRoute {
  const rel = pathname.startsWith(basePath) ? pathname.slice(basePath.length) : pathname.replace(/^\/+/, "");
  const segments = rel.split("/").filter(Boolean);
  if (segments.length === 0 || segments[0] === "desk") {
    return { page: "desk" };
  }
  switch (segments[0]) {
    case "posts":
      if (segments[1]) return { page: "post-edit", id: decodeURIComponent(segments[1]) };
      return { page: "posts" };
    case "gallery":
      return { page: "gallery" };
    case "friends":
      return { page: "friends" };
    case "music":
      return { page: "music" };
    case "portfolio":
      return { page: "portfolio" };
    case "media":
      return { page: "settings", tab: "media" };
    case "settings": {
      const sub = segments[1];
      if (sub === "github" || sub === "media") return { page: "settings", tab: sub };
      return { page: "settings", tab: "general" };
    }
    default:
      return { page: "desk" };
  }
}

export function adminRouteHref(route: AdminRoute): string {
  switch (route.page) {
    case "desk":
      return `${basePath}desk`;
    case "posts":
      return `${basePath}posts`;
    case "post-edit":
      return `${basePath}posts/${encodeURIComponent(route.id)}`;
    case "gallery":
      return `${basePath}gallery`;
    case "friends":
      return `${basePath}friends`;
    case "music":
      return `${basePath}music`;
    case "portfolio":
      return `${basePath}portfolio`;
    case "settings":
      if (route.tab === "media") return `${basePath}media`;
      if (route.tab === "github") return `${basePath}settings/github`;
      return `${basePath}settings`;
  }
}

type DirtyGuard = () => string | null;
let activeGuard: DirtyGuard | null = null;
const routeListeners = new Set<(route: AdminRoute) => void>();

/** 注册当前页面的未保存离开提示；组件卸载时务必通过返回的清理函数注销。 */
export function registerNavigationGuard(guard: DirtyGuard): () => void {
  activeGuard = guard;
  const onBeforeUnload = (e: BeforeUnloadEvent) => {
    const msg = guard();
    if (msg) {
      e.preventDefault();
      e.returnValue = msg;
    }
  };
  window.addEventListener("beforeunload", onBeforeUnload);
  return () => {
    if (activeGuard === guard) activeGuard = null;
    window.removeEventListener("beforeunload", onBeforeUnload);
  };
}

function commitNavigation(route: AdminRoute, replace: boolean) {
  const nextHref = adminRouteHref(route);
  if (replace) {
    history.replaceState(null, "", nextHref);
  } else {
    history.pushState(null, "", nextHref);
  }
  for (const fn of routeListeners) fn(route);
}

/** 跳转到指定后台路由；存在未保存修改时通过自定义确认弹窗征询意见。 */
export function navigateAdmin(route: AdminRoute, { replace = false, skipGuard = false } = {}): void {
  const nextHref = adminRouteHref(route);
  if (nextHref === globalThis.location.pathname) return;
  if (!skipGuard && activeGuard) {
    const msg = activeGuard();
    if (msg) {
      void requestConfirm({
        title: "尚有未保存的改动",
        message: msg,
        confirmText: "放弃改动并离开",
        cancelText: "继续编辑",
        tone: "danger",
      }).then((ok) => {
        if (ok) commitNavigation(route, replace);
      });
      return;
    }
  }
  commitNavigation(route, replace);
}

export function useAdminRoute(): AdminRoute {
  const [route, setRoute] = useState<AdminRoute>(() => parseAdminRoute());

  useEffect(() => {
    const onChange = (next: AdminRoute) => setRoute(next);
    const onPopState = () => setRoute(parseAdminRoute());
    routeListeners.add(onChange);
    window.addEventListener("popstate", onPopState);
    return () => {
      routeListeners.delete(onChange);
      window.removeEventListener("popstate", onPopState);
    };
  }, []);

  return route;
}
