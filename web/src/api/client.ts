/**
 * Closure Desk 前端 Connect-Web 数据客户端与领域模型投影层。
 * 统一封装 6 组公开 Connect RPC 服务、游标分页拼接、请求取消和视图适配。
 */
import { Code, ConnectError, createClient } from "@connectrpc/connect";
import { createConnectTransport } from "@connectrpc/connect-web";
import { timestampDate } from "@bufbuild/protobuf/wkt";
import { ActivityService } from "../gen/closuredesk/activity/v1/activity_pb.ts";
import { FriendsService } from "../gen/closuredesk/friends/v1/friends_pb.ts";
import { GalleryService } from "../gen/closuredesk/gallery/v1/gallery_pb.ts";
import { MusicService } from "../gen/closuredesk/music/v1/music_pb.ts";
import { PortfolioService, ProjectStatus } from "../gen/closuredesk/portfolio/v1/portfolio_pb.ts";
import { PublishingService } from "../gen/closuredesk/publishing/v1/publishing_pb.ts";
import { ContactTarget, SiteService } from "../gen/closuredesk/site/v1/site_pb.ts";
import { siteBase } from "../blog/content.ts";
import { createApiCache } from "./cache.ts";

/** 解析同源 RPC 基址，兼容站点根路径与任意子路径部署。 */
export function resolveRpcBaseUrl(base: URL = siteBase): string {
  return new URL("rpc", base).href;
}

const transport = createConnectTransport({
  baseUrl: resolveRpcBaseUrl(),
  useHttpGet: true,
});

const apiCache = createApiCache(siteBase.href);
const SHORT_TTL = 2 * 60_000;
const MEDIUM_TTL = 5 * 60_000;
const LONG_TTL = 10 * 60_000;

export const publishingClient = createClient(PublishingService, transport);
export const siteClient = createClient(SiteService, transport);
export const portfolioClient = createClient(PortfolioService, transport);
export const galleryClient = createClient(GalleryService, transport);
export const friendsClient = createClient(FriendsService, transport);
export const musicClient = createClient(MusicService, transport);
export const activityClient = createClient(ActivityService, transport);

/** 判断错误是否源于路由切换或筛选变更主动触发的请求取消。 */
export function isAbortError(err: unknown): boolean {
  if (!err) return false;
  if (err instanceof DOMException && err.name === "AbortError") return true;
  if (err instanceof ConnectError && err.code === Code.Canceled) return true;
  return typeof err === "object" && "name" in err && (err as { name?: string }).name === "AbortError";
}

/** 按服务端不透明游标 token 持续翻页，直到取完整份结果或请求被取消。 */
async function collectAllPages<T>(
  loadPage: (pageToken: string) => Promise<{ items: T[]; nextPageToken: string }>,
  { maxPages = 50, initialItems = [], initialToken = "" }: {
    maxPages?: number;
    initialItems?: T[];
    initialToken?: string;
  } = {},
): Promise<T[]> {
  const result: T[] = [...initialItems];
  let token = initialToken;
  for (let i = 0; i < maxPages; i++) {
    const page = await loadPage(token);
    result.push(...page.items);
    if (!page.nextPageToken) break;
    token = page.nextPageToken;
  }
  return result;
}

/** 构造相对站点公共基址可访问的同源媒体或资源 URL。 */
function resolveAssetUrl(raw: string): string {
  if (!raw) return "";
  if (/^https?:\/\//i.test(raw)) return raw;
  return new URL(raw.replace(/^\/+/, ""), siteBase).href;
}

export interface SiteSocialItem {
  id: string;
  label: string;
  handle: string;
  href: string;
  copyValue: string;
  icon: string;
  tone: string;
  action: "link" | "copy" | "route";
}

export interface SiteProfileData {
  siteName: string;
  name: string;
  username: string;
  hostname: string;
  home: string;
  about: string;
  email: string;
  github: string;
  githubUrl: string;
  siteUrl: string;
  rssUrl: string;
  interests: string[];
  pod: {
    namespace: string;
    labels: { role: string };
    annotations: { about: string };
    status: string;
  };
  socialLinks: SiteSocialItem[];
  etag: string;
}

/** 从本地持久化缓存同步窥视站主公开资料快照（含刷新期 SWR 复用）。 */
export function peekSiteProfile(): SiteProfileData | undefined {
  return apiCache.peekStale<SiteProfileData>("site:profile");
}

/** 读取站主公开资料，并按设计确定性地派生主机名、GitHub、RSS、终端路径与社交链接。 */
export function fetchSiteProfile(signal?: AbortSignal): Promise<SiteProfileData> {
  return apiCache.getOrFetch(
    "site:profile",
    async (reqSignal) => {
      const res = await siteClient.getProfile({}, { signal: reqSignal });
      const p = res.profile;
      const siteUrl = res.siteUrl || siteBase.href;
      let hostname = siteBase.hostname || "localhost";
      try {
        hostname = new URL(siteUrl).hostname || hostname;
      } catch {
        // 兜底沿用浏览器当前主机名。
      }
      const username = p?.username || "felix";
      const github = p?.githubLogin || "";
      const githubUrl = github ? `https://github.com/${github}` : "";
      const rssUrl = new URL("rss.xml", siteUrl).href;
      const email = p?.email || "";
      const about = p?.about || "";
      const siteName = p?.siteName || p?.displayName || "Closure Desk";

      const socialLinks: SiteSocialItem[] = [];
      for (const [idx, link] of (p?.socialLinks ?? []).entries()) {
        const id = `social-${idx}`;
        if (link.target.case === "contact") {
          if (link.target.value === ContactTarget.GITHUB_PROFILE && githubUrl) {
            socialLinks.push({
              id,
              label: link.label,
              handle: link.handle || `@${github}`,
              href: githubUrl,
              copyValue: "",
              icon: link.icon,
              tone: link.tone,
              action: "link",
            });
          } else if (link.target.value === ContactTarget.COPY_EMAIL && email) {
            socialLinks.push({
              id,
              label: link.label,
              handle: link.handle || email,
              href: `mailto:${email}`,
              copyValue: email,
              icon: link.icon,
              tone: link.tone,
              action: "copy",
            });
          } else if (link.target.value === ContactTarget.COPY_FEED_URL) {
            socialLinks.push({
              id,
              label: link.label,
              handle: link.handle || "rss.xml",
              href: rssUrl,
              copyValue: rssUrl,
              icon: link.icon,
              tone: link.tone,
              action: "copy",
            });
          }
        } else if (link.target.case === "linkUrl" && link.target.value) {
          socialLinks.push({
            id,
            label: link.label,
            handle: link.handle || link.target.value,
            href: link.target.value,
            copyValue: "",
            icon: link.icon,
            tone: link.tone,
            action: "link",
          });
        } else if (link.target.case === "copyText" && link.target.value) {
          socialLinks.push({
            id,
            label: link.label,
            handle: link.handle || link.target.value,
            href: "",
            copyValue: link.target.value,
            icon: link.icon,
            tone: link.tone,
            action: "copy",
          });
        }
      }

      return {
        siteName,
        name: p?.displayName || siteName,
        username,
        hostname,
        home: `/home/${username}`,
        about,
        email,
        github,
        githubUrl,
        siteUrl,
        rssUrl,
        interests: [...(p?.interests ?? [])],
        pod: {
          namespace: hostname,
          labels: { role: p?.podRole || "backend" },
          annotations: { about },
          status: p?.podStatus || "Running",
        },
        socialLinks,
        etag: res.etag,
      };
    },
    { memoryTtlMs: MEDIUM_TTL, persistTtlMs: MEDIUM_TTL, signal },
  );
}

export interface DeskNoteData {
  label: string;
  items: string[];
  footer: string;
  displayDate: string;
  updatedAt: string;
}

/** 从本地持久化缓存同步窥视近况便利贴快照。 */
export function peekDeskNote(): DeskNoteData | undefined {
  return apiCache.peekStale<DeskNoteData>("site:desk-note");
}

/** 读取站主近况便利贴，并将展示日期压缩为便签右上角常用的 MM-DD 形式。 */
export function fetchDeskNote(signal?: AbortSignal): Promise<DeskNoteData> {
  return apiCache.getOrFetch(
    "site:desk-note",
    async (reqSignal) => {
      const res = await siteClient.getDeskNote({}, { signal: reqSignal });
      const n = res.note;
      const displayDate = n?.displayDate || "";
      const updatedAt = /^\d{4}-\d{2}-\d{2}$/.test(displayDate) ? displayDate.slice(5) : displayDate;
      return {
        label: n?.label || "NOW // 近况",
        items: [...(n?.items ?? [])],
        footer: n?.footer || "",
        displayDate,
        updatedAt,
      };
    },
    { memoryTtlMs: SHORT_TTL, persistTtlMs: SHORT_TTL, signal },
  );
}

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
  return apiCache.peekStale(key);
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
  // 自由文本搜索仅保留短期内存缓存，避免无意义污染 localStorage。
  const persistTtlMs = query ? 0 : SHORT_TTL;

  return apiCache.getOrFetch(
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
    apiCache.set(key, items, { memoryTtlMs: SHORT_TTL, persistTtlMs: query ? 0 : SHORT_TTL });
    return Promise.resolve(items);
  }

  return apiCache.getOrFetch(
    key,
    async (reqSignal) => collectAllPages(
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

export interface TagStatItem {
  tag: string;
  count: number;
}

/** 获取按文章数量降序排列的公开标签及计数；兼容仅返回 tags 数组的旧响应。 */
export function fetchTags(signal?: AbortSignal): Promise<TagStatItem[]> {
  return apiCache.getOrFetch(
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
  return apiCache.getOrFetch(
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
  return apiCache.getOrFetch(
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

const STATUS_TO_KEY: Record<number, "active" | "wip" | "archived"> = {
  [ProjectStatus.ACTIVE]: "active",
  [ProjectStatus.WIP]: "wip",
  [ProjectStatus.ARCHIVED]: "archived",
};

const KEY_TO_STATUS: Record<string, ProjectStatus> = {
  "": ProjectStatus.UNSPECIFIED,
  active: ProjectStatus.ACTIVE,
  wip: ProjectStatus.WIP,
  archived: ProjectStatus.ARCHIVED,
};

export interface ProjectItem {
  id: string;
  slug: string;
  code: string;
  badge: string;
  name: string;
  tagline: string;
  description: string;
  status: "active" | "wip" | "archived";
  year: string;
  techStack: string[];
  specs: Array<{ label: string; value: string }>;
  repoUrl: string;
  demoUrl: string;
  coverUrl: string;
  schematic: string;
  relatedPost: { slug: string; title: string } | null;
}

/** 按状态筛选分页拉取全部公开项目展板数据；若全量列表已在本地缓存，直接派生状态子集免去重复请求。 */
export function fetchProjects(status: string = "", signal?: AbortSignal): Promise<ProjectItem[]> {
  if (status) {
    const all = apiCache.peek<ProjectItem[]>("portfolio:projects:");
    if (all) {
      return Promise.resolve(all.filter((item) => item.status === status));
    }
  }
  const enumStatus = KEY_TO_STATUS[status] ?? ProjectStatus.UNSPECIFIED;
  return apiCache.getOrFetch(
    `portfolio:projects:${status}`,
    async (reqSignal) => collectAllPages(async (pageToken) => {
      const res = await portfolioClient.listProjects(
        { page: { pageSize: 100, pageToken }, status: enumStatus },
        { signal: reqSignal },
      );
      return {
        items: res.projects.map((p) => {
          const d = p.details;
          return {
            id: p.id,
            slug: p.slug,
            code: d?.code || "",
            badge: d?.badge || "",
            name: d?.name || p.slug,
            tagline: d?.tagline || "",
            description: d?.description || "",
            status: STATUS_TO_KEY[d?.status ?? ProjectStatus.ACTIVE] ?? "active",
            year: d?.year ? String(d.year) : "",
            techStack: [...(d?.techStack ?? [])],
            specs: (d?.specs ?? []).map((s) => ({ label: s.label, value: s.value })),
            repoUrl: d?.repoUrl || "",
            demoUrl: d?.demoUrl || "",
            coverUrl: p.cover?.url ? resolveAssetUrl(p.cover.url) : "",
            schematic: d?.schematic || "",
            relatedPost: p.relatedPost?.slug ? { slug: p.relatedPost.slug, title: p.relatedPost.title } : null,
          };
        }),
        nextPageToken: res.nextPageToken,
      };
    }),
    { memoryTtlMs: MEDIUM_TTL, persistTtlMs: MEDIUM_TTL, signal },
  );
}

export interface TimelineItem {
  id: string;
  period: string;
  tag: string;
  title: string;
  org: string;
  summary: string;
  tone: string;
}

/** 读取管理员维护的有序个人履历时间线。 */
export function fetchTimeline(signal?: AbortSignal): Promise<TimelineItem[]> {
  return apiCache.getOrFetch(
    "portfolio:timeline",
    async (reqSignal) => {
      const res = await portfolioClient.getTimeline({}, { signal: reqSignal });
      return (res.timeline?.entries ?? []).map((e, idx) => ({
        id: `tl-${idx}`,
        period: e.period,
        tag: e.tag,
        title: e.title,
        org: e.organization,
        summary: e.summary,
        tone: e.tone,
      }));
    },
    { memoryTtlMs: MEDIUM_TTL, persistTtlMs: MEDIUM_TTL, signal },
  );
}

export interface ArtworkItem {
  id: string;
  artistName: string;
  artistUrl: string;
  sourcePlatform: string;
  sourceUrl: string;
  characters: string[];
  focalX?: number;
  focalY?: number;
  url: string;
}

/** 从本地持久化缓存同步窥视图库作品列表快照。 */
export function peekArtworks(): ArtworkItem[] | undefined {
  return apiCache.peekStale<ArtworkItem[]>("gallery:artworks");
}

/** 按展陈顺序分页拉取全部图库作品及其公开媒体地址。 */
export function fetchArtworks(signal?: AbortSignal): Promise<ArtworkItem[]> {
  return apiCache.getOrFetch(
    "gallery:artworks",
    async (reqSignal) => collectAllPages(async (pageToken) => {
      const res = await galleryClient.listArtworks({ page: { pageSize: 100, pageToken } }, { signal: reqSignal });
      return {
        items: res.artworks.map((a) => ({
          id: a.id,
          artistName: a.details?.artistName || "",
          artistUrl: a.details?.artistUrl || "",
          sourcePlatform: a.details?.sourcePlatform || "",
          sourceUrl: a.details?.sourceUrl || "",
          characters: [...(a.details?.characters ?? [])],
          focalX: a.details?.focalX,
          focalY: a.details?.focalY,
          url: a.image?.url ? resolveAssetUrl(a.image.url) : "",
        })),
        nextPageToken: res.nextPageToken,
      };
    }),
    { memoryTtlMs: MEDIUM_TTL, persistTtlMs: MEDIUM_TTL, signal },
  );
}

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
  return apiCache.getOrFetch(
    "friends:list",
    async (reqSignal) => collectAllPages(async (pageToken) => {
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
  return apiCache.getOrFetch(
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

export interface MusicTrackItem {
  id: string;
  title: string;
  artist: string;
  album: string;
  coverUrl: string;
  folder: string;
}

export interface MusicPlaylistItem {
  id: string;
  name: string;
  subtitle: string;
  badge: string;
  tracks: MusicTrackItem[];
}

export interface ResolvedPlayback {
  title: string;
  artist: string;
  album: string;
  source: string;
  cover: string;
  lyrics: string;
  expiresAtMs: number;
}

/** 从本地持久化缓存同步窥视曲库与歌单快照。 */
export function peekMusicLibrary(): { tracks: MusicTrackItem[]; playlists: MusicPlaylistItem[] } | undefined {
  return apiCache.peekStale("music:library");
}

/** 并行分页拉取曲目与歌单，多于一张歌单时按设计动态生成虚拟「全部曲目」合集。 */
export function fetchMusicLibrary(signal?: AbortSignal): Promise<{
  tracks: MusicTrackItem[];
  playlists: MusicPlaylistItem[];
}> {
  return apiCache.getOrFetch(
    "music:library",
    async (reqSignal) => {
      const [rawTracks, rawPlaylists] = await Promise.all([
        collectAllPages(async (pageToken) => {
          const res = await musicClient.listTracks({ page: { pageSize: 100, pageToken } }, { signal: reqSignal });
          return { items: res.tracks, nextPageToken: res.nextPageToken };
        }),
        collectAllPages(async (pageToken) => {
          const res = await musicClient.listPlaylists({ page: { pageSize: 100, pageToken } }, { signal: reqSignal });
          return { items: res.playlists, nextPageToken: res.nextPageToken };
        }),
      ]);

      const trackById = new Map<string, MusicTrackItem>();
      const allTracks: MusicTrackItem[] = rawTracks.map((t) => {
        const item = {
          id: t.id,
          title: t.title,
          artist: t.artist || "",
          album: t.album || "",
          coverUrl: t.coverUrl || "",
          folder: "",
        };
        trackById.set(t.id, item);
        return item;
      });

      const playlists: MusicPlaylistItem[] = rawPlaylists.map((pl) => {
        const name = pl.spec?.name || "未命名歌单";
        const members: MusicTrackItem[] = [];
        for (const trackId of pl.spec?.trackIds ?? []) {
          const track = trackById.get(trackId);
          if (track) {
            if (!track.folder) track.folder = name;
            members.push(track);
          }
        }
        return {
          id: pl.id,
          name,
          subtitle: pl.spec?.subtitle || "精选歌单",
          badge: pl.spec?.badge || "LIST",
          tracks: members,
        };
      });

      // 按设计约定：超过一张歌单时由前端从 ListTracks 动态拼装虚拟 __all__ 合集。
      if (playlists.length > 1 && allTracks.length > 0) {
        playlists.push({
          id: "__all__",
          name: "全部曲目",
          subtitle: "全站收录曲库合集",
          badge: "ALL",
          tracks: [...allTracks],
        });
      }

      return { tracks: allTracks, playlists };
    },
    { memoryTtlMs: MEDIUM_TTL, persistTtlMs: MEDIUM_TTL, signal },
  );
}

/** 解析单首曲目的实时播放地址、封面、歌词及缓存有效期。 */
export async function resolveTrackPlayback(id: string, signal?: AbortSignal): Promise<ResolvedPlayback> {
  const res = await musicClient.resolveTrack({ id }, { signal });
  const pb = res.playback;
  if (!pb?.audioUrl) throw new Error("曲目缺少可播放音频地址");
  const expiresAtMs = pb.expiresAt ? timestampDate(pb.expiresAt).getTime() : 0;
  return {
    title: pb.title,
    artist: pb.artist,
    album: pb.album,
    source: resolveAssetUrl(pb.audioUrl),
    cover: pb.coverUrl || "",
    lyrics: pb.lyricsLrc || "",
    expiresAtMs,
  };
}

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
  return apiCache.peekStale<GithubActivityData | null>("activity:github", reviveGithubActivity);
}

/** 读取最近一次完整的 168 天 GitHub 贡献快照；尚未同步过时返回 null 呈现空态。 */
export function fetchGithubActivity(signal?: AbortSignal): Promise<GithubActivityData | null> {
  return apiCache.getOrFetch(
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
