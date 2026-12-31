import assert from "node:assert/strict";
import test from "node:test";
import { createApiCache } from "../src/shared/api/cache.ts";

function installMockStorage() {
  const map = new Map();
  const storage = {
    get length() { return map.size; },
    key(i) { return [...map.keys()][i] ?? null; },
    getItem(k) { return map.has(k) ? map.get(k) : null; },
    setItem(k, v) { map.set(k, String(v)); },
    removeItem(k) { map.delete(k); },
    clear() { map.clear(); },
  };
  const prev = globalThis.localStorage;
  Object.defineProperty(globalThis, "localStorage", { value: storage, configurable: true, writable: true });
  return () => {
    Object.defineProperty(globalThis, "localStorage", { value: prev, configurable: true, writable: true });
  };
}

test("createApiCache 合并并发请求并在单个调用方取消时不影响其余等待者", async () => {
  const restore = installMockStorage();
  try {
    const cache = createApiCache("unit-dedup");
    let calls = 0;
    let resolveFetch;
    const loader = (signal) => {
      calls += 1;
      return new Promise((resolve, reject) => {
        signal.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError")));
        resolveFetch = () => resolve({ ok: true, calls });
      });
    };

    const ctrlA = new AbortController();
    const ctrlB = new AbortController();
    const pA = cache.getOrFetch("k1", loader, { memoryTtlMs: 60_000, signal: ctrlA.signal });
    const pB = cache.getOrFetch("k1", loader, { memoryTtlMs: 60_000, signal: ctrlB.signal });
    assert.equal(calls, 1);

    ctrlA.abort();
    await assert.rejects(pA, { name: "AbortError" });
    resolveFetch();
    const resB = await pB;
    assert.deepEqual(resB, { ok: true, calls: 1 });

    // 命中内存缓存不再触发 loader
    const resC = await cache.getOrFetch("k1", loader, { memoryTtlMs: 60_000 });
    assert.deepEqual(resC, { ok: true, calls: 1 });
    assert.equal(calls, 1);
  } finally {
    restore();
  }
});

test("createApiCache 跨实例复用 localStorage 持久化缓存", async () => {
  const restore = installMockStorage();
  try {
    let calls = 0;
    const c1 = createApiCache("unit-persist");
    const first = await c1.getOrFetch(
      "profile",
      async () => ({ count: ++calls, at: new Date("2026-11-27T00:00:00Z") }),
      { memoryTtlMs: 60_000, persistTtlMs: 60_000 },
    );
    assert.equal(first.count, 1);

    // 模拟新标签页打开（新内存实例，共享 localStorage）
    const c2 = createApiCache("unit-persist");
    const second = await c2.getOrFetch(
      "profile",
      async () => ({ count: ++calls, at: new Date() }),
      {
        memoryTtlMs: 60_000,
        persistTtlMs: 60_000,
        revive: (raw) => ({ ...raw, at: new Date(raw.at) }),
      },
    );
    assert.equal(calls, 1);
    assert.equal(second.count, 1);
    assert.ok(second.at instanceof Date);
  } finally {
    restore();
  }
});

test("createApiCache 在刷新场景下通过 peekStale 返回本地快照并保留后台重验能力", async () => {
  const restore = installMockStorage();
  const prevPerf = globalThis.performance;
  Object.defineProperty(globalThis, "performance", {
    value: { getEntriesByType: () => [{ type: "reload" }] },
    configurable: true,
    writable: true,
  });
  try {
    const c1 = createApiCache("unit-swr");
    await c1.getOrFetch(
      "desk:note",
      async () => ({ items: ["old"] }),
      { memoryTtlMs: 60_000, persistTtlMs: 60_000 },
    );

    // 模拟 F5 刷新后的新实例：peekStale 秒出旧快照，getOrFetch 仍触发后端校验并更新缓存
    const c2 = createApiCache("unit-swr");
    assert.deepEqual(c2.peek("desk:note"), undefined);
    assert.deepEqual(c2.peekStale("desk:note"), { items: ["old"] });

    let calls = 0;
    const fresh = await c2.getOrFetch(
      "desk:note",
      async () => ({ items: [`fresh-${++calls}`] }),
      { memoryTtlMs: 60_000, persistTtlMs: 60_000 },
    );
    assert.equal(calls, 1);
    assert.deepEqual(fresh, { items: ["fresh-1"] });
    assert.deepEqual(c2.peekStale("desk:note"), { items: ["fresh-1"] });
  } finally {
    Object.defineProperty(globalThis, "performance", { value: prevPerf, configurable: true, writable: true });
    restore();
  }
});
