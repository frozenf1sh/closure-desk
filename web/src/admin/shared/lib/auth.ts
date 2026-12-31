/**
 * 管理后台会话与认证状态中心（严格单飞，避免重复请求 /auth/session）：
 * - 启动时只发一次 GET /auth/session；
 * - 未登录时从同一响应头 `X-Desk-Auth-Mode` 识别 `dev` 或 `oidc` 登录方式，零额外探测；
 * - 本地 dev 登录 POST /auth/dev-login 直接返回会话 JSON，登录成功不再多发一次 /auth/session。
 */
import { resolveSiteUrl } from "../../../shared/url/base.ts";
import { clearAdminSessionCaches } from "./cache.ts";

export type AuthMode = "oidc" | "password" | "dev" | "disabled" | "unknown";

export interface AdminSession {
  displayName: string;
  csrfToken: string;
  authMode: AuthMode;
}

export interface AuthState {
  status: "loading" | "authenticated" | "unauthenticated" | "error";
  session: AdminSession | null;
  authMode: AuthMode;
  error: string;
}

let state: AuthState = {
  status: "loading",
  session: null,
  authMode: "unknown",
  error: "",
};

let inflightSession: Promise<AuthState> | null = null;
const listeners = new Set<(next: AuthState) => void>();

function emit(next: AuthState): AuthState {
  state = next;
  for (const fn of listeners) fn(state);
  return state;
}

export function getAuthState(): AuthState {
  return state;
}

export function getCsrfToken(): string {
  return state.session?.csrfToken ?? "";
}

export function subscribeAuth(listener: (next: AuthState) => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

function parseAuthMode(raw: string | null | undefined): AuthMode {
  if (raw === "dev" || raw === "oidc" || raw === "password") return raw;
  return "unknown";
}

/**
 * 加载或刷新当前管理员会话。
 * 默认复用已有已认证/未认证状态；仅当 force=true 或尚未加载时发起单飞网络请求。
 */
export function loadSession({ force = false } = {}): Promise<AuthState> {
  if (!force && state.status !== "loading") {
    return Promise.resolve(state);
  }
  if (inflightSession) return inflightSession;

  inflightSession = (async () => {
    try {
      const res = await fetch(resolveSiteUrl("auth/session"), {
        method: "GET",
        credentials: "include",
        cache: "no-store",
        headers: { Accept: "application/json" },
      });
      const headerMode = parseAuthMode(res.headers.get("X-Desk-Auth-Mode"));

      if (res.ok) {
        const data = (await res.json()) as { displayName?: string; csrfToken?: string; authMode?: string };
        const mode = parseAuthMode(data.authMode) !== "unknown" ? parseAuthMode(data.authMode) : headerMode;
        return emit({
          status: "authenticated",
          session: {
            displayName: data.displayName || "站主",
            csrfToken: data.csrfToken || "",
            authMode: mode,
          },
          authMode: mode,
          error: "",
        });
      }

      if (res.status === 401) {
        clearAdminSessionCaches();
        return emit({
          status: "unauthenticated",
          session: null,
          authMode: headerMode !== "unknown" ? headerMode : "oidc",
          error: "",
        });
      }

      if (res.status === 404) {
        clearAdminSessionCaches();
        return emit({
          status: "unauthenticated",
          session: null,
          authMode: "disabled",
          error: "",
        });
      }

      return emit({
        status: "error",
        session: null,
        authMode: headerMode,
        error: `会话检查失败（HTTP ${res.status}）`,
      });
    } catch {
      return emit({
        status: "error",
        session: null,
        authMode: state.authMode,
        error: "无法连接到后端服务，请确认服务已启动",
      });
    } finally {
      inflightSession = null;
    }
  })();

  return inflightSession;
}

/** 将会话标记为失效（如后端管理 RPC 返回 Unauthenticated），立刻切回登录页。 */
export function markUnauthenticated(): void {
  clearAdminSessionCaches();
  emit({
    status: "unauthenticated",
    session: null,
    authMode: state.authMode === "unknown" ? "oidc" : state.authMode,
    error: "",
  });
}

/** 触发生产 OIDC 浏览器整页跳转登录。 */
export function startOidcLogin(): void {
  globalThis.location.assign(resolveSiteUrl("auth/login"));
}

/** 账号密码登录（ADMIN_USERNAME + ADMIN_PASSWORD_HASH），成功后直接复用会话与 CSRF token。 */
export async function loginWithPassword(username: string, password: string): Promise<AuthState> {
  const res = await fetch(resolveSiteUrl("auth/password-login"), {
    method: "POST",
    credentials: "include",
    cache: "no-store",
    headers: {
      Accept: "application/json",
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ username: username.trim(), password }),
  });
  if (!res.ok) {
    const text = (await res.text()).trim();
    throw new Error(text || `登录失败（HTTP ${res.status}）`);
  }
  const data = (await res.json()) as { displayName?: string; csrfToken?: string; authMode?: string };
  const mode = parseAuthMode(data.authMode) === "unknown" ? "password" : parseAuthMode(data.authMode);
  return emit({
    status: "authenticated",
    session: {
      displayName: data.displayName || username.trim() || "站主",
      csrfToken: data.csrfToken || "",
      authMode: mode,
    },
    authMode: mode,
    error: "",
  });
}

/** 本地开发模式（DEV_ADMIN_AUTH=1）一键登录，直接复用响应中的会话与 CSRF token。 */
export async function loginWithDevMode(): Promise<AuthState> {
  const res = await fetch(resolveSiteUrl("auth/dev-login"), {
    method: "POST",
    credentials: "include",
    cache: "no-store",
    headers: { Accept: "application/json" },
  });
  if (!res.ok) {
    const text = (await res.text()).trim();
    throw new Error(text || `开发登录失败（HTTP ${res.status}）`);
  }
  const data = (await res.json()) as { displayName?: string; csrfToken?: string; authMode?: string };
  return emit({
    status: "authenticated",
    session: {
      displayName: data.displayName || "本地站主",
      csrfToken: data.csrfToken || "",
      authMode: parseAuthMode(data.authMode) === "unknown" ? "dev" : parseAuthMode(data.authMode),
    },
    authMode: "dev",
    error: "",
  });
}

/** 撤销服务端管理员会话并清理浏览器端内存缓存。 */
export async function logoutAdmin(): Promise<void> {
  const csrf = getCsrfToken();
  try {
    await fetch(resolveSiteUrl("auth/logout"), {
      method: "POST",
      credentials: "include",
      cache: "no-store",
      headers: csrf ? { "X-CSRF-Token": csrf } : {},
    });
  } finally {
    clearAdminSessionCaches();
    emit({
      status: "unauthenticated",
      session: null,
      authMode: state.authMode,
      error: "",
    });
  }
}
