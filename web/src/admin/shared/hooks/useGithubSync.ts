/**
 * GitHub 贡献同步状态轮询与手动触发 Hook（供书桌布置与站点设置页复用）。
 */
import { useEffect, useRef, useState } from "preact/hooks";
import type { SyncStatus } from "../../../gen/closuredesk/activity/v1/admin_pb.ts";
import { pushToast } from "../bus/toast-bus.ts";
import { invalidatePublicCache } from "../lib/cache.ts";
import { activityAdminClient, formatAdminError, isAbortError, makeMutation } from "../lib/rpc.ts";

export interface UseGithubSyncOptions {
  /** 是否允许在 running 态下轮询后端同步状态（如仅当对应 Tab 激活时开启）。 */
  pollEnabled?: boolean;
  /** 外部可选的错误上报回调。 */
  onError?: (msg: string) => void;
}

export function useGithubSync({ pollEnabled = true, onError }: UseGithubSyncOptions = {}) {
  const [status, setStatus] = useState<SyncStatus | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [busy, setBusy] = useState(false);
  const pollRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  async function load(signal?: AbortSignal, { silent = false } = {}) {
    try {
      const res = await activityAdminClient.getGithubSyncStatus({}, { signal });
      setStatus(res.status ?? null);
      setLoaded(true);
      return res.status ?? null;
    } catch (err) {
      if (!silent && !isAbortError(err)) {
        onError?.(formatAdminError(err, "读取 GitHub 同步状态失败").message);
      }
      return null;
    }
  }

  useEffect(() => {
    if (pollRef.current) {
      clearTimeout(pollRef.current);
      pollRef.current = null;
    }
    if (!pollEnabled || !status?.running) return;
    const ctrl = new AbortController();
    pollRef.current = setTimeout(() => {
      activityAdminClient
        .getGithubSyncStatus({}, { signal: ctrl.signal })
        .then((res) => {
          setStatus(res.status ?? null);
          if (res.status && !res.status.running) {
            invalidatePublicCache(["activity:github"]);
          }
        })
        .catch(() => {});
    }, 3500);
    return () => {
      ctrl.abort();
      if (pollRef.current) clearTimeout(pollRef.current);
    };
  }, [pollEnabled, status?.running, status?.lastAttemptAt]);

  async function triggerRefresh() {
    setBusy(true);
    try {
      const res = await activityAdminClient.refreshGithubActivity({ mutation: makeMutation() });
      setStatus(res.status ?? null);
      invalidatePublicCache(["activity:github"]);
      pushToast("已开始刷新 GitHub 贡献热力图", "success");
    } catch (err) {
      pushToast(formatAdminError(err, "刷新 GitHub 数据失败").message, "error");
    } finally {
      setBusy(false);
    }
  }

  return { status, setStatus, loaded, busy, load, triggerRefresh };
}
