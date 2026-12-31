/**
 * Activity 领域公开只读客户端与模型投影（对应后端 server/internal/activity）。
 */
import { createClient } from "@connectrpc/connect";
import { timestampDate } from "@bufbuild/protobuf/wkt";
import { ActivityService } from "../../gen/closuredesk/activity/v1/activity_pb.ts";
import { publicApiCache, publicTransport, SHORT_TTL } from "../../shared/api/public-transport.ts";

export const activityClient = createClient(ActivityService, publicTransport);

export interface GithubActivityData {
  username: string;
  profileUrl: string;
  weeksCount: number;
  totalContributions: number;
  streakDays: number;
  stale: boolean;
  fetchedAt: Date | null;
  weeks: Array<{ days: Array<{ date: string; count: number; level: number }> }>;
}

function reviveGithubActivity(raw: unknown): GithubActivityData | null {
  if (!raw || typeof raw !== "object") return null;
  const obj = raw as GithubActivityData & { fetchedAt?: string | null };
  return {
    ...obj,
    fetchedAt: obj.fetchedAt ? new Date(obj.fetchedAt) : null,
  };
}

/** 从本地持久化缓存同步窥视 GitHub 贡献热力图快照。 */
export function peekGithubActivity(): GithubActivityData | null | undefined {
  return publicApiCache.peekStale<GithubActivityData | null>("activity:github", reviveGithubActivity);
}

/** 读取最近一次完整的 168 天 GitHub 贡献快照；尚未同步过时返回 null 呈现空态。 */
export function fetchGithubActivity(signal?: AbortSignal): Promise<GithubActivityData | null> {
  return publicApiCache.getOrFetch(
    "activity:github",
    async (reqSignal) => {
      const res = await activityClient.getGithubActivity({}, { signal: reqSignal });
      const snap = res.snapshot;
      if (!snap || snap.days.length === 0) return null;
      const weeksCount = Math.ceil(snap.days.length / 7);
      const weeks: Array<{ days: Array<{ date: string; count: number; level: number }> }> = [];
      for (let w = 0; w < weeksCount; w++) {
        weeks.push({
          days: snap.days.slice(w * 7, (w + 1) * 7).map((d) => ({
            date: d.date,
            count: d.count,
            level: d.level,
          })),
        });
      }
      return {
        username: snap.login,
        profileUrl: snap.profileUrl || `https://github.com/${snap.login}`,
        weeksCount,
        totalContributions: snap.totalContributions,
        streakDays: snap.streakDays,
        stale: snap.stale,
        fetchedAt: snap.fetchedAt ? timestampDate(snap.fetchedAt) : null,
        weeks,
      };
    },
    {
      memoryTtlMs: SHORT_TTL,
      persistTtlMs: SHORT_TTL,
      signal,
      revive: reviveGithubActivity,
    },
  );
}
