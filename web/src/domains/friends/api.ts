/**
 * Friends 领域公开只读客户端与模型投影（对应后端 server/internal/friends）。
 */
import { createClient } from "@connectrpc/connect";
import { FriendsService } from "../../gen/closuredesk/friends/v1/friends_pb.ts";
import { MEDIUM_TTL, publicApiCache, publicTransport } from "../../shared/api/public-transport.ts";
import { collectPages } from "../../shared/api/rpc-helpers.ts";
import { resolveAssetUrl } from "../../shared/url/base.ts";

export const friendsClient = createClient(FriendsService, publicTransport);

export interface FriendPassItem {
  id: string;
  name: string;
  url: string;
  domain: string;
  tone: string;
  role: string;
  avatarUrl: string;
  sortOrder: number;
}

export interface OwnerPassData {
  name: string;
  enName: string;
  tone: string;
  hobbies: string[];
  avatarUrl: string;
}

/** 按展示顺序分页拉取全部友链罗德岛通行证（优先托管头像，其次外链头像）。 */
export function fetchFriends(signal?: AbortSignal): Promise<FriendPassItem[]> {
  return publicApiCache.getOrFetch(
    "friends:list",
    async (reqSignal) => collectPages(async (pageToken) => {
      const res = await friendsClient.listFriends({ page: { pageSize: 100, pageToken } }, { signal: reqSignal });
      return {
        items: res.friends.map((f) => ({
          id: f.id,
          name: f.details?.name || "",
          url: f.details?.url || "",
          domain: f.details?.domain || "",
          tone: f.details?.tone || "indigo",
          role: f.details?.role || "FRIEND PASS",
          avatarUrl: f.avatar?.url ? resolveAssetUrl(f.avatar.url) : (f.details?.avatarUrl || ""),
          sortOrder: f.details?.sortOrder ?? 0,
        })),
        nextPageToken: res.nextPageToken,
      };
    }),
    { memoryTtlMs: MEDIUM_TTL, persistTtlMs: MEDIUM_TTL, signal },
  );
}

/** 读取站主名片通行证单例资料。 */
export function fetchOwnerPass(signal?: AbortSignal): Promise<OwnerPassData> {
  return publicApiCache.getOrFetch(
    "friends:owner-pass",
    async (reqSignal) => {
      const res = await friendsClient.getOwnerPass({}, { signal: reqSignal });
      const p = res.ownerPass;
      return {
        name: p?.details?.name || "",
        enName: p?.details?.enName || "",
        tone: p?.details?.tone || "cyan",
        hobbies: [...(p?.details?.hobbies ?? [])],
        avatarUrl: p?.avatar?.url ? resolveAssetUrl(p.avatar.url) : (p?.details?.avatarUrl || ""),
      };
    },
    { memoryTtlMs: MEDIUM_TTL, persistTtlMs: MEDIUM_TTL, signal },
  );
}
