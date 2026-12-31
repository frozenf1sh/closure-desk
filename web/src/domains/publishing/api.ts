/**
 * Publishing 领域公开只读客户端与模型投影（对应后端 server/internal/publishing）。
 */
import { Code, ConnectError, createClient } from "@connectrpc/connect";
import { PublishingService } from "../../gen/closuredesk/publishing/v1/publishing_pb.ts";
import { MEDIUM_TTL, publicApiCache, publicTransport, SHORT_TTL } from "../../shared/api/public-transport.ts";
import { collectPages } from "../../shared/api/rpc-helpers.ts";

export const publishingClient = createClient(PublishingService, publicTransport);

export interface PostSummaryItem {
  id: string;
  slug: string;
  title: string;
  date: string;
  description: string;
  tags: string[];
  wordCount: number;
  readingMinutes: number;
  archivePosition: number;
}

export interface PostDetailItem extends PostSummaryItem {
  html: string;
  headings: Array<{ id: string; label: string; level: number }>;
  previous: { slug: string; title: string } | null;
  next: { slug: string; title: string } | null;
  snapshotId: string;
}

export interface TagStatItem {
  tag: string;
  count: number;
}

function mapPostSummary(item: {
  id: string;
  link?: { slug: string; title: string };
  date: string;
  description: string;
  tags: string[];
  wordCount: number;
  readingMinutes: number;
  archivePosition: number;
}): PostSummaryItem {
  return {
    id: item.id,
    slug: item.link?.slug || "",
    title: item.link?.title || item.link?.slug || "",
    date: item.date,
    description: item.description,
    tags: [...item.tags],
    wordCount: item.wordCount,
    readingMinutes: item.readingMinutes,
    archivePosition: item.archivePosition,
  };
}

/** 从本地持久化缓存同步窥视指定条件的公开文章分页快照。 */
export function peekPostsPage(options: {
  pageSize?: number;
  pageToken?: string;
  query?: string;
  tag?: string;
  dateFrom?: string;
  dateThrough?: string;
} = {}): { posts: PostSummaryItem[]; nextPageToken: string; totalMatches: number } | undefined {
  const pageSize = options.pageSize ?? 30;
  const pageToken = options.pageToken ?? "";
  const query = options.query ?? "";
  const tag = options.tag ?? "";
  const dateFrom = options.dateFrom ?? "";
  const dateThrough = options.dateThrough ?? "";
  if (query) return undefined;
  const key = `posts:page:${JSON.stringify([pageSize, pageToken, query, tag, dateFrom, dateThrough])}`;
  return publicApiCache.peekStale(key);
}

/** 分页查询公开文章摘要，支持关键词、精确标签与闭区间日期过滤。 */
export function fetchPostsPage(options: {
  pageSize?: number;
  pageToken?: string;
  query?: string;
  tag?: string;
  dateFrom?: string;
  dateThrough?: string;
  signal?: AbortSignal;
} = {}): Promise<{ posts: PostSummaryItem[]; nextPageToken: string; totalMatches: number }> {
  const pageSize = options.pageSize ?? 30;
  const pageToken = options.pageToken ?? "";
  const query = options.query ?? "";
  const tag = options.tag ?? "";
  const dateFrom = options.dateFrom ?? "";
  const dateThrough = options.dateThrough ?? "";
  const key = `posts:page:${JSON.stringify([pageSize, pageToken, query, tag, dateFrom, dateThrough])}`;
  const persistTtlMs = query ? 0 : SHORT_TTL;

  return publicApiCache.getOrFetch(
    key,
    async (reqSignal) => {
      const res = await publishingClient.listPosts(
        {
          page: { pageSize, pageToken },
          query,
          tag,
          dateFrom,
          dateThrough,
        },
        { signal: reqSignal },
      );
      return {
        posts: res.posts.map(mapPostSummary),
        nextPageToken: res.nextPageToken,
        totalMatches: res.totalMatches,
      };
    },
    { memoryTtlMs: query ? 60_000 : SHORT_TTL, persistTtlMs, signal: options.signal },
  );
}

/** 通过游标翻页拼接指定筛选条件下的全部文章摘要（如月历可见 42 天窗口或终端索引）。 */
export function fetchAllPosts(options: {
  query?: string;
  tag?: string;
  dateFrom?: string;
  dateThrough?: string;
  initialPage?: { posts: PostSummaryItem[]; nextPageToken: string };
  signal?: AbortSignal;
} = {}): Promise<PostSummaryItem[]> {
  const query = options.query ?? "";
  const tag = options.tag ?? "";
  const dateFrom = options.dateFrom ?? "";
  const dateThrough = options.dateThrough ?? "";
  const initialPage = options.initialPage;
  const key = `posts:all:${JSON.stringify([query, tag, dateFrom, dateThrough])}`;

  if (initialPage && !initialPage.nextPageToken) {
    const items = [...initialPage.posts];
    publicApiCache.set(key, items, { memoryTtlMs: SHORT_TTL, persistTtlMs: query ? 0 : SHORT_TTL });
    return Promise.resolve(items);
  }

  return publicApiCache.getOrFetch(
    key,
    async (reqSignal) => collectPages(
      async (pageToken) => {
        const page = await fetchPostsPage({
          query,
          tag,
          dateFrom,
          dateThrough,
          pageSize: 100,
          pageToken,
          signal: reqSignal,
        });
        return { items: page.posts, nextPageToken: page.nextPageToken };
      },
      initialPage
        ? { initialItems: initialPage.posts, initialToken: initialPage.nextPageToken }
        : undefined,
    ),
    { memoryTtlMs: query ? 60_000 : SHORT_TTL, persistTtlMs: query ? 0 : SHORT_TTL, signal: options.signal },
  );
}

/** 获取按文章数量降序排列的公开标签及计数；兼容仅返回 tags 数组的旧响应。 */
export function fetchTags(signal?: AbortSignal): Promise<TagStatItem[]> {
  return publicApiCache.getOrFetch(
    "posts:tags:v2",
    async (reqSignal) => {
      const res = await publishingClient.listTags({}, { signal: reqSignal });
      if (res.tagStats.length > 0) {
        return res.tagStats.map((item) => ({ tag: item.tag, count: item.count }));
      }
      return res.tags.map((tag) => ({ tag, count: 0 }));
    },
    { memoryTtlMs: MEDIUM_TTL, persistTtlMs: MEDIUM_TTL, signal },
  );
}

/** 按 slug 读取当前发布快照的正文 HTML、目录锚点与上下篇链接。 */
export function fetchPost(slug: string, signal?: AbortSignal): Promise<PostDetailItem | null> {
  return publicApiCache.getOrFetch(
    `posts:detail:${slug}`,
    async (reqSignal) => {
      try {
        const res = await publishingClient.getPost({ slug }, { signal: reqSignal });
        const post = res.post;
        if (!post?.summary) return null;
        const summary = mapPostSummary(post.summary);
        return {
          ...summary,
          html: post.html,
          headings: post.headings.map((h) => ({ id: h.id, label: h.label, level: h.level })),
          previous: post.previous?.slug ? { slug: post.previous.slug, title: post.previous.title } : null,
          next: post.next?.slug ? { slug: post.next.slug, title: post.next.title } : null,
          snapshotId: post.snapshotId,
        };
      } catch (err) {
        if (err instanceof ConnectError && err.code === Code.NotFound) return null;
        throw err;
      }
    },
    {
      memoryTtlMs: MEDIUM_TTL,
      persistTtlMs: MEDIUM_TTL,
      signal,
      shouldCache: (val) => val !== null,
    },
  );
}

/** 按需惰性读取已发布快照的完整 Markdown 原稿，供终端 cat 命令使用。 */
export function fetchPostSource(slug: string, signal?: AbortSignal): Promise<string | null> {
  return publicApiCache.getOrFetch(
    `posts:source:${slug}`,
    async (reqSignal) => {
      try {
        const res = await publishingClient.getPostSource({ slug }, { signal: reqSignal });
        return res.sourceMarkdown;
      } catch (err) {
        if (err instanceof ConnectError && err.code === Code.NotFound) return null;
        throw err;
      }
    },
    {
      memoryTtlMs: MEDIUM_TTL,
      persistTtlMs: MEDIUM_TTL,
      signal,
      shouldCache: (val) => val !== null,
    },
  );
}
