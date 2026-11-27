/**
 * 管理后台 Connect-Web 客户端与错误归一化层：
 * - 统一携带同源 Cookie 与 X-CSRF-Token；
 * - 统一生成 UUID 幂等 Mutation；
 * - 遇到 Unauthenticated 自动切换登录态，遇到 PermissionDenied 刷新一次 CSRF 提示重试；
 * - 管理端读请求走 POST/no-store 避免编辑器读到过期浏览器 HTTP 缓存，同时由页面 Store 消除重复调用。
 */
import { Code, ConnectError, createClient, type Interceptor } from "@connectrpc/connect";
import { createConnectTransport } from "@connectrpc/connect-web";
import { ActivityAdminService } from "../../gen/closuredesk/activity/v1/admin_pb.ts";
import { ActivityService } from "../../gen/closuredesk/activity/v1/activity_pb.ts";
import { FriendsAdminService } from "../../gen/closuredesk/friends/v1/admin_pb.ts";
import { FriendsService } from "../../gen/closuredesk/friends/v1/friends_pb.ts";
import { GalleryAdminService } from "../../gen/closuredesk/gallery/v1/admin_pb.ts";
import { GalleryService } from "../../gen/closuredesk/gallery/v1/gallery_pb.ts";
import { MediaAdminService } from "../../gen/closuredesk/media/v1/admin_pb.ts";
import { MusicAdminService } from "../../gen/closuredesk/music/v1/admin_pb.ts";
import { MusicService } from "../../gen/closuredesk/music/v1/music_pb.ts";
import { PortfolioAdminService } from "../../gen/closuredesk/portfolio/v1/admin_pb.ts";
import { PortfolioService } from "../../gen/closuredesk/portfolio/v1/portfolio_pb.ts";
import { EditorialAdminService } from "../../gen/closuredesk/publishing/v1/editorial_pb.ts";
import { SiteAdminService } from "../../gen/closuredesk/site/v1/admin_pb.ts";
import { SiteService } from "../../gen/closuredesk/site/v1/site_pb.ts";
import { getCsrfToken, loadSession, markUnauthenticated } from "./auth.ts";
import { resolveSiteUrl } from "./base.ts";

/** 管理端专用认证与 CSRF 拦截器。 */
const adminAuthInterceptor: Interceptor = (next) => async (req) => {
  const csrf = getCsrfToken();
  if (csrf) {
    req.header.set("X-CSRF-Token", csrf);
  }
  try {
    return await next(req);
  } catch (err) {
    if (err instanceof ConnectError) {
      if (err.code === Code.Unauthenticated) {
        markUnauthenticated();
      } else if (err.code === Code.PermissionDenied) {
        // CSRF 令牌可能已轮换，静默刷新一次会话以同步最新令牌。
        void loadSession({ force: true });
      }
    }
    throw err;
  }
};

const adminTransport = createConnectTransport({
  baseUrl: resolveSiteUrl("rpc"),
  useHttpGet: false,
  fetch: (input, init) => fetch(input, { ...init, credentials: "include", cache: "no-store" }),
  interceptors: [adminAuthInterceptor],
});

// 7 组管理端写入/编排客户端
export const editorialAdminClient = createClient(EditorialAdminService, adminTransport);
export const mediaAdminClient = createClient(MediaAdminService, adminTransport);
export const siteAdminClient = createClient(SiteAdminService, adminTransport);
export const portfolioAdminClient = createClient(PortfolioAdminService, adminTransport);
export const galleryAdminClient = createClient(GalleryAdminService, adminTransport);
export const friendsAdminClient = createClient(FriendsAdminService, adminTransport);
export const musicAdminClient = createClient(MusicAdminService, adminTransport);
export const activityAdminClient = createClient(ActivityAdminService, adminTransport);

// 配套的权威只读客户端（用于读取单态设置、项目/图库/友链/歌单列表与试听解析）
export const siteReadClient = createClient(SiteService, adminTransport);
export const portfolioReadClient = createClient(PortfolioService, adminTransport);
export const galleryReadClient = createClient(GalleryService, adminTransport);
export const friendsReadClient = createClient(FriendsService, adminTransport);
export const musicReadClient = createClient(MusicService, adminTransport);
export const activityReadClient = createClient(ActivityService, adminTransport);

/** 生成带随机 UUID 幂等键和可选乐观锁 ETag 的 Mutation 对象。 */
export function makeMutation(expectedEtag = ""): { requestId: string; expectedEtag: string } {
  const requestId = typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
    ? crypto.randomUUID()
    : `${Date.now().toString(16)}-${Math.random().toString(16).slice(2)}-${Math.random().toString(16).slice(2)}`;
  return { requestId, expectedEtag };
}

/** 分页拼接辅助，仅在需要完整列表的下拉选择或排序场景使用。 */
export async function collectAdminPages<T>(
  loadPage: (pageToken: string) => Promise<{ items: T[]; nextPageToken: string }>,
  maxPages = 50,
): Promise<T[]> {
  const all: T[] = [];
  let token = "";
  for (let i = 0; i < maxPages; i++) {
    const page = await loadPage(token);
    all.push(...page.items);
    if (!page.nextPageToken) break;
    token = page.nextPageToken;
  }
  return all;
}

export function isAbortError(err: unknown): boolean {
  if (!err) return false;
  if (err instanceof DOMException && err.name === "AbortError") return true;
  if (err instanceof ConnectError && err.code === Code.Canceled) return true;
  return typeof err === "object" && "name" in err && (err as { name?: string }).name === "AbortError";
}

export function isConflictError(err: unknown): boolean {
  return err instanceof ConnectError && err.code === Code.Aborted;
}

export interface NormalizedAdminError {
  code: Code | null;
  message: string;
  isConflict: boolean;
  isPrecondition: boolean;
  isAuth: boolean;
}

/** 将后端 Connect 错误码映射为面向站主的清晰中文提示。 */
export function formatAdminError(err: unknown, fallback = "操作失败，请稍后重试"): NormalizedAdminError {
  if (err instanceof ConnectError) {
    const raw = err.rawMessage?.trim() || "";
    switch (err.code) {
      case Code.Aborted:
        return {
          code: err.code,
          message: raw || "内容已在其他窗口更新（版本冲突），请先刷新最新版本后再保存。",
          isConflict: true,
          isPrecondition: false,
          isAuth: false,
        };
      case Code.FailedPrecondition:
        return {
          code: err.code,
          message: raw || "当前状态不满足该操作的前置条件。",
          isConflict: false,
          isPrecondition: true,
          isAuth: false,
        };
      case Code.AlreadyExists:
        return {
          code: err.code,
          message: raw || "该标识（slug）已存在或曾被占用，请更换后重试。",
          isConflict: false,
          isPrecondition: false,
          isAuth: false,
        };
      case Code.InvalidArgument:
        return {
          code: err.code,
          message: raw || "提交的字段格式不符合后端校验要求。",
          isConflict: false,
          isPrecondition: false,
          isAuth: false,
        };
      case Code.Unauthenticated:
        return {
          code: err.code,
          message: "管理员会话已过期，请重新登录。",
          isConflict: false,
          isPrecondition: false,
          isAuth: true,
        };
      case Code.PermissionDenied:
        return {
          code: err.code,
          message: "安全校验令牌已更新，请重试刚才的操作。",
          isConflict: false,
          isPrecondition: false,
          isAuth: true,
        };
      case Code.Unavailable:
        return {
          code: err.code,
          message: raw || "依赖服务（对象存储或外部接口）暂时不可用。",
          isConflict: false,
          isPrecondition: false,
          isAuth: false,
        };
      default:
        return {
          code: err.code,
          message: raw || fallback,
          isConflict: false,
          isPrecondition: false,
          isAuth: false,
        };
    }
  }
  if (err instanceof Error && err.message) {
    return { code: null, message: err.message, isConflict: false, isPrecondition: false, isAuth: false };
  }
  return { code: null, message: fallback, isConflict: false, isPrecondition: false, isAuth: false };
}
