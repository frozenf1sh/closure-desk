/**
 * 公开访客端共享 Connect-Web 传输实例与缓存实例。
 * 各业务域（domains/*）基于此处创建各自的领域 Client，避免重复初始化 Transport。
 */
import { createConnectTransport } from "@connectrpc/connect-web";
import { resolveRpcBaseUrl, siteBase } from "../url/base.ts";
import { createApiCache } from "./cache.ts";

export const publicTransport = createConnectTransport({
  baseUrl: resolveRpcBaseUrl(),
  useHttpGet: true,
});

export const publicApiCache = createApiCache(siteBase.href);

export const SHORT_TTL = 2 * 60_000;
export const MEDIUM_TTL = 5 * 60_000;
export const LONG_TTL = 10 * 60_000;
