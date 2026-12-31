/**
 * 文章管理列表内存状态存储（绑定管理端 EditorialAdminService 客户端）。
 */
import type { EditorialSummary } from "../../../gen/closuredesk/publishing/v1/editorial_pb.ts";
import { editorialAdminClient } from "../lib/rpc.ts";
import { createEditorialStore, type EditorialListState as GenericEditorialListState } from "./editorial-store-core.ts";

export type EditorialListState = GenericEditorialListState<EditorialSummary>;
export { createEditorialStore };

const defaultStore = createEditorialStore<EditorialSummary>(async (pageToken) => {
  const res = await editorialAdminClient.listEditorialPosts({
    page: { pageSize: 30, pageToken },
  });
  return { posts: res.posts, nextPageToken: res.nextPageToken };
});

export const getEditorialListState = defaultStore.getState;
export const subscribeEditorialList = defaultStore.subscribe;
export const loadEditorialPosts = defaultStore.load;
export const upsertEditorialSummary = defaultStore.upsert;
export const removeEditorialSummary = defaultStore.remove;
export const resetEditorialStore = defaultStore.reset;
