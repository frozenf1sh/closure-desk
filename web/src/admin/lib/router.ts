/**
 * 管理后台轻量 History 路由器，支持未保存修改离开拦截（Dirty Guard）。
 */
import { useEffect, useState } from "preact/hooks";
import { resolveAdminBasePath } from "./base.ts";

export type AdminRoute =
  | { page: "posts" }
  | { page: "post-edit"; id: string }
  | { page: "desk" }
  | { page: "portfolio" }
  | { page: "gallery" }
  | { page: "music" }
  | { page: "media" };

const basePath = resolveAdminBasePath();

/** 将浏览器 pathname 解析为后台强类型路由。 */
export function parseAdminRoute(pathname: string = globalThis.location?.pathname || "/admin/"): AdminRoute {
  const rel = pathname.startsWith(basePath) ? pathname.slice(basePath.length) : pathname.replace(/^\/+/, "");
  const segments = rel.split("/").filter(Boolean);
  if (segments.length === 0 || segments[0] === "posts") {
    if (segments[0] === "posts" && segments[1]) {
      return { page: "post-edit", id: decodeURIComponent(segments[1]) };
    }
    return { page: "posts" };
  }
  switch (segments[0]) {
    case "desk":
      return { page: "desk" };
    case "portfolio":
      return { page: "portfolio" };
    case "gallery":
      return { page: "gallery" };
    case "music":
      return { page: "music" };
    case "media":
      return { page: "media" };
    default:
      return { page: "posts" };
  }
}

export function adminRouteHref(route: AdminRoute): string {
  switch (route.page) {
    case "posts":
      return `${basePath}posts`;
    case "post-edit":
      return `${basePath}posts/${encodeURIComponent(route.id)}`;
    case "desk":
      return `${basePath}desk`;
    case "portfolio":
      return `${basePath}portfolio`;
    case "gallery":
      return `${basePath}gallery`;
    case "music":
      return `${basePath}music`;
    case "media":
      return `${basePath}media`;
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

/** 跳转到指定后台路由；若存在未保存修改则先征询确认。 */
export function navigateAdmin(route: AdminRoute, { replace = false, skipGuard = false } = {}): boolean {
  const nextHref = adminRouteHref(route);
  if (nextHref === globalThis.location.pathname) return true;
  if (!skipGuard && activeGuard) {
    const msg = activeGuard();
    if (msg && !window.confirm(msg)) return false;
  }
  if (replace) {
    history.replaceState(null, "", nextHref);
  } else {
    history.pushState(null, "", nextHref);
  }
  for (const fn of routeListeners) fn(route);
  return true;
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
