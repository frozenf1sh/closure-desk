/**
 * 文章管理列表纯状态机工厂（零 RPC 运行时依赖，可脱离浏览器与传输层做快速单测）。
 */

export interface EditorialListItem {
  id: string;
}

export interface EditorialListState<T extends EditorialListItem> {
  items: T[];
  nextPageToken: string;
  loaded: boolean;
  loading: boolean;
}

export type EditorialListFetcher<T extends EditorialListItem> = (
  pageToken: string,
) => Promise<{ posts: T[]; nextPageToken: string }>;

export function createEditorialStore<T extends EditorialListItem>(fetchPage: EditorialListFetcher<T>) {
  let listState: EditorialListState<T> = {
    items: [],
    nextPageToken: "",
    loaded: false,
    loading: false,
  };

  let inflightKey = "";
  let inflightList: Promise<EditorialListState<T>> | null = null;
  let requestSeq = 0;
  const listeners = new Set<(next: EditorialListState<T>) => void>();

  function emit(next: EditorialListState<T>): EditorialListState<T> {
    listState = next;
    for (const fn of listeners) fn(listState);
    return listState;
  }

  function getState(): EditorialListState<T> {
    return listState;
  }

  function subscribe(fn: (next: EditorialListState<T>) => void): () => void {
    listeners.add(fn);
    return () => listeners.delete(fn);
  }

  function load({ force = false, append = false } = {}): Promise<EditorialListState<T>> {
    if (!force && !append && listState.loaded) {
      return Promise.resolve(listState);
    }
    const pageToken = append ? listState.nextPageToken : "";
    const reqKey = append ? `append:${pageToken}` : (force ? "force" : "initial");
    if (inflightList && inflightKey === reqKey) {
      return inflightList;
    }

    const seq = ++requestSeq;
    inflightKey = reqKey;
    emit({ ...listState, loading: true });

    const promise = (async () => {
      try {
        const res = await fetchPage(pageToken);
        if (seq !== requestSeq) {
          return listState;
        }
        const merged = append ? [...listState.items, ...res.posts] : res.posts;
        return emit({
          items: merged,
          nextPageToken: res.nextPageToken,
          loaded: true,
          loading: false,
        });
      } catch (err) {
        if (seq === requestSeq) {
          emit({ ...listState, loading: false });
        }
        throw err;
      } finally {
        if (seq === requestSeq) {
          inflightList = null;
          inflightKey = "";
        }
      }
    })();

    inflightList = promise;
    return promise;
  }

  function upsert(summary: T): void {
    const exists = listState.items.some((item) => item.id === summary.id);
    const nextItems = exists
      ? listState.items.map((item) => (item.id === summary.id ? summary : item))
      : [summary, ...listState.items];
    emit({ ...listState, items: nextItems });
  }

  function remove(id: string): void {
    emit({
      ...listState,
      items: listState.items.filter((item) => item.id !== id),
    });
  }

  function reset(): void {
    requestSeq += 1;
    inflightList = null;
    inflightKey = "";
    emit({ items: [], nextPageToken: "", loaded: false, loading: false });
  }

  return { getState, subscribe, load, upsert, remove, reset };
}
