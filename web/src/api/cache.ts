/**
 * 浏览器端公开读请求缓存与并发去重层：
 * - 同页面会话内使用内存 TTL 缓存 + 引用计数 AbortController 并发合并，消除跨组件重复 RPC；
 * - 跨标签页 / 再次访问复用 localStorage 持久化缓存；
 * - 浏览器显式刷新（reload）时跳过本地持久化旧值，走后端 ETag / 304 校验并回写最新缓存。
 */

const STORAGE_VERSION = "v1";
const MAX_PERSISTED_ENTRIES = 48;
const MAX_ENTRY_BYTES = 180_000;
const STALE_MAX_AGE_MS = 24 * 60 * 60_000;

interface MemoryEntry<T> {
  value: T;
  expiresAt: number;
}

interface PersistedEntry {
  value: unknown;
  expiresAt: number;
  savedAt: number;
}

interface InFlightEntry<T> {
  promise: Promise<T>;
  controller: AbortController;
  waiters: number;
}

export interface CachedFetchOptions<T> {
  /** 同会话内存缓存有效期（毫秒）。 */
  memoryTtlMs: number;
  /** 跨刷新/跨标签 localStorage 缓存有效期（毫秒）；0 表示仅内存缓存。 */
  persistTtlMs?: number;
  /** 外部取消信号（单个调用方取消不会中断其他并发等待方）。 */
  signal?: AbortSignal;
  /** 自定义控制是否将本次结果写入缓存（例如跳过 404 空值）。 */
  shouldCache?: (value: T) => boolean;
  /** 从 localStorage 反序列化后恢复非 JSON 原生类型（如 Date）。 */
  revive?: (raw: unknown) => T;
}

function isReloadNavigation(): boolean {
  if (typeof performance === "undefined" || typeof performance.getEntriesByType !== "function") {
    return false;
  }
  const nav = performance.getEntriesByType("navigation")[0] as PerformanceNavigationTiming | undefined;
  return nav?.type === "reload";
}

function createAbortError(): Error {
  if (typeof DOMException !== "undefined") {
    return new DOMException("The operation was aborted.", "AbortError");
  }
  const err = new Error("The operation was aborted.");
  err.name = "AbortError";
  return err;
}

function getStorage(kind: "local" | "session"): Storage | null {
  try {
    const store = kind === "local" ? globalThis.localStorage : globalThis.sessionStorage;
    return store ?? null;
  } catch {
    return null;
  }
}

export function createApiCache(namespace: string) {
  const prefix = `closure-desk:cache:${STORAGE_VERSION}:${namespace}:`;
  const memory = new Map<string, MemoryEntry<unknown>>();
  const inflight = new Map<string, InFlightEntry<unknown>>();
  // 显式 F5 刷新期间绕过持久化旧值，让每个 key 首轮走 HTTP ETag/304 校验后再更新本地缓存。
  const bypassPersistOnReload = isReloadNavigation();
  const revalidatedKeys = new Set<string>();

  function storageKey(key: string): string {
    return `${prefix}${key}`;
  }

  function readPersisted<T>(key: string, revive?: (raw: unknown) => T, { allowStale = false } = {}): T | undefined {
    if (!allowStale && bypassPersistOnReload && !revalidatedKeys.has(key)) return undefined;
    const store = getStorage("local");
    if (!store) return undefined;
    try {
      const raw = store.getItem(storageKey(key));
      if (!raw) return undefined;
      const parsed = JSON.parse(raw) as PersistedEntry;
      if (!parsed || typeof parsed.expiresAt !== "number") {
        store.removeItem(storageKey(key));
        return undefined;
      }
      const now = Date.now();
      const staleDeadline = Math.max(parsed.expiresAt, (parsed.savedAt || parsed.expiresAt) + STALE_MAX_AGE_MS);
      if (now >= staleDeadline) {
        store.removeItem(storageKey(key));
        return undefined;
      }
      if (!allowStale && now >= parsed.expiresAt) {
        return undefined;
      }
      return revive ? revive(parsed.value) : (parsed.value as T);
    } catch {
      return undefined;
    }
  }

  function prunePersisted(store: Storage): void {
    const owned: Array<{ key: string; savedAt: number; expiresAt: number }> = [];
    const now = Date.now();
    for (let i = 0; i < store.length; i++) {
      const k = store.key(i);
      if (!k || !k.startsWith(prefix)) continue;
      try {
        const parsed = JSON.parse(store.getItem(k) || "") as PersistedEntry;
        const staleDeadline = parsed && typeof parsed.expiresAt === "number"
          ? Math.max(parsed.expiresAt, (parsed.savedAt || parsed.expiresAt) + STALE_MAX_AGE_MS)
          : 0;
        if (!parsed || typeof parsed.expiresAt !== "number" || now >= staleDeadline) {
          store.removeItem(k);
          continue;
        }
        owned.push({ key: k, savedAt: parsed.savedAt || 0, expiresAt: parsed.expiresAt });
      } catch {
        store.removeItem(k);
      }
    }
    if (owned.length <= MAX_PERSISTED_ENTRIES) return;
    owned.sort((a, b) => a.savedAt - b.savedAt);
    const excess = owned.length - MAX_PERSISTED_ENTRIES;
    for (let i = 0; i < excess; i++) {
      store.removeItem(owned[i].key);
    }
  }

  function writePersisted(key: string, value: unknown, ttlMs: number): void {
    if (ttlMs <= 0) return;
    const store = getStorage("local");
    if (!store) return;
    try {
      const payload = JSON.stringify({
        value,
        expiresAt: Date.now() + ttlMs,
        savedAt: Date.now(),
      } satisfies PersistedEntry);
      if (payload.length > MAX_ENTRY_BYTES) return;
      store.setItem(storageKey(key), payload);
      prunePersisted(store);
    } catch {
      // 存储配额满或被禁用时自动清理后重试一次，失败则静默降级为纯内存缓存。
      try {
        prunePersisted(store);
      } catch {
        /* 忽略存储受限异常 */
      }
    }
  }

  function peek<T>(key: string, revive?: (raw: unknown) => T): T | undefined {
    const now = Date.now();
    const hit = memory.get(key);
    if (hit) {
      if (now < hit.expiresAt) return hit.value as T;
      memory.delete(key);
    }
    const persisted = readPersisted<T>(key, revive);
    if (persisted !== undefined) {
      memory.set(key, { value: persisted, expiresAt: now + 60_000 });
    }
    return persisted;
  }

  /** 读取内存或 localStorage 中的最近快照（含 F5 刷新期与陈旧宽限期内数据），用于首屏 SWR 秒开。 */
  function peekStale<T>(key: string, revive?: (raw: unknown) => T): T | undefined {
    const hit = memory.get(key);
    if (hit) return hit.value as T;
    return readPersisted<T>(key, revive, { allowStale: true });
  }

  function set<T>(key: string, value: T, { memoryTtlMs, persistTtlMs = 0 }: { memoryTtlMs: number; persistTtlMs?: number }): void {
    const now = Date.now();
    if (memoryTtlMs > 0) {
      memory.set(key, { value, expiresAt: now + memoryTtlMs });
    }
    revalidatedKeys.add(key);
    if (persistTtlMs > 0) {
      writePersisted(key, value, persistTtlMs);
    }
  }

  function getOrFetch<T>(
    key: string,
    loader: (signal: AbortSignal) => Promise<T>,
    options: CachedFetchOptions<T>,
  ): Promise<T> {
    const { memoryTtlMs, persistTtlMs = 0, signal, shouldCache, revive } = options;
    if (signal?.aborted) return Promise.reject(createAbortError());

    const now = Date.now();
    const memHit = memory.get(key);
    if (memHit) {
      if (now < memHit.expiresAt) return Promise.resolve(memHit.value as T);
      memory.delete(key);
    }

    if (persistTtlMs > 0) {
      const persisted = readPersisted<T>(key, revive);
      if (persisted !== undefined) {
        memory.set(key, { value: persisted, expiresAt: now + memoryTtlMs });
        return Promise.resolve(persisted);
      }
    }

    let entry = inflight.get(key) as InFlightEntry<T> | undefined;
    if (!entry) {
      const controller = new AbortController();
      const promise = loader(controller.signal)
        .then((value) => {
          revalidatedKeys.add(key);
          if (!shouldCache || shouldCache(value)) {
            if (memoryTtlMs > 0) {
              memory.set(key, { value, expiresAt: Date.now() + memoryTtlMs });
            }
            if (persistTtlMs > 0) {
              writePersisted(key, value, persistTtlMs);
            }
          }
          return value;
        })
        .finally(() => {
          if (inflight.get(key) === entry) {
            inflight.delete(key);
          }
        });
      entry = { promise, controller, waiters: 0 };
      inflight.set(key, entry as InFlightEntry<unknown>);
    }

    const active = entry;
    active.waiters += 1;
    let settled = false;

    return new Promise<T>((resolve, reject) => {
      const onAbort = () => {
        if (settled) return;
        settled = true;
        active.waiters = Math.max(0, active.waiters - 1);
        if (active.waiters === 0) {
          active.controller.abort();
        }
        reject(createAbortError());
      };

      if (signal) {
        if (signal.aborted) {
          onAbort();
          return;
        }
        signal.addEventListener("abort", onAbort, { once: true });
      }

      active.promise.then(
        (value) => {
          if (settled) return;
          settled = true;
          signal?.removeEventListener("abort", onAbort);
          resolve(value);
        },
        (err) => {
          if (settled) return;
          settled = true;
          signal?.removeEventListener("abort", onAbort);
          reject(err);
        },
      );
    });
  }

  return { getOrFetch, peek, peekStale, set };
}

/** 读写带到期时间的浏览器本地键值缓存（用于曲目封面/歌词与短期播放解析）。 */
export function readTimedStorage<T>(kind: "local" | "session", key: string): T | null {
  const store = getStorage(kind);
  if (!store) return null;
  try {
    const raw = store.getItem(key);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as { value: T; expiresAt: number };
    if (!parsed || typeof parsed.expiresAt !== "number" || Date.now() >= parsed.expiresAt) {
      store.removeItem(key);
      return null;
    }
    return parsed.value;
  } catch {
    return null;
  }
}

export function writeTimedStorage<T>(kind: "local" | "session", key: string, value: T, ttlMs: number): void {
  if (ttlMs <= 0) return;
  const store = getStorage(kind);
  if (!store) return;
  try {
    store.setItem(key, JSON.stringify({ value, expiresAt: Date.now() + ttlMs }));
  } catch {
    /* 存储受限时静默忽略 */
  }
}
