/**
 * 文章管理列表内存状态存储：
 * - 在列表页与编辑页之间共享已加载的文章摘要，避免返回列表时重复发起 ListEditorialPosts；
 * - 任何新建、保存、发布、撤回、删除均直接用服务端返回的最新摘要原地更新，零冗余重拉。
 */
import type { EditorialSummary } from "../../gen/closuredesk/publishing/v1/editorial_pb.ts";
import { editorialAdminClient } from "./rpc.ts";

export interface EditorialListState {
  items: EditorialSummary[];
  nextPageToken: string;
  loaded: boolean;
  loading: boolean;
}

let listState: EditorialListState = {
  items: [],
  nextPageToken: "",
  loaded: false,
  loading: false,
};

let inflightList: Promise<EditorialListState> | null = null;
const listeners = new Set<(next: EditorialListState) => void>();

function emit(next: EditorialListState): EditorialListState {
  listState = next;
  for (const fn of listeners) fn(listState);
  return listState;
}

export function getEditorialListState(): EditorialListState {
  return listState;
}

export function subscribeEditorialList(fn: (next: EditorialListState) => void): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

/** 首次加载或手动刷新文章列表（合并并发请求，已加载且未强制刷新时直接复用缓存）。 */
export function loadEditorialPosts({ force = false, append = false } = {}): Promise<EditorialListState> {
  if (!force && !append && listState.loaded) {
    return Promise.resolve(listState);
  }
  if (inflightList) return inflightList;

  const pageToken = append ? listState.nextPageToken : "";
  emit({ ...listState, loading: true });

  inflightList = (async () => {
    try {
      const res = await editorialAdminClient.listEditorialPosts({
        page: { pageSize: 30, pageToken },
      });
      const merged = append ? [...listState.items, ...res.posts] : res.posts;
      return emit({
        items: merged,
        nextPageToken: res.nextPageToken,
        loaded: true,
        loading: false,
      });
    } catch (err) {
      emit({ ...listState, loading: false });
      throw err;
    } finally {
      inflightList = null;
    }
  })();

  return inflightList;
}

/** 用写操作返回的权威 EditorialSummary 原地更新缓存，不触发列表重拉。 */
export function upsertEditorialSummary(summary: EditorialSummary): void {
  const exists = listState.items.some((item) => item.id === summary.id);
  const nextItems = exists
    ? listState.items.map((item) => (item.id === summary.id ? summary : item))
    : [summary, ...listState.items];
  emit({ ...listState, items: nextItems });
}

/** 删除文章成功后原地移除缓存条目。 */
export function removeEditorialSummary(id: string): void {
  emit({
    ...listState,
    items: listState.items.filter((item) => item.id !== id),
  });
}

export function resetEditorialStore(): void {
  emit({ items: [], nextPageToken: "", loaded: false, loading: false });
}
