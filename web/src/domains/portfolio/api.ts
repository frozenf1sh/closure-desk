/**
 * Portfolio 领域公开只读客户端与模型投影（对应后端 server/internal/portfolio）。
 */
import { createClient } from "@connectrpc/connect";
import { PortfolioService, ProjectStatus } from "../../gen/closuredesk/portfolio/v1/portfolio_pb.ts";
import { MEDIUM_TTL, publicApiCache, publicTransport } from "../../shared/api/public-transport.ts";
import { collectPages } from "../../shared/api/rpc-helpers.ts";
import { resolveAssetUrl } from "../../shared/url/base.ts";

export const portfolioClient = createClient(PortfolioService, publicTransport);

export type ProjectStatusKey = "active" | "wip" | "archived";

const STATUS_TO_KEY: Record<number, ProjectStatusKey> = {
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
  status: ProjectStatusKey;
  year: string;
  techStack: string[];
  specs: Array<{ label: string; value: string }>;
  repoUrl: string;
  demoUrl: string;
  coverUrl: string;
  schematic: string;
  relatedPost: { slug: string; title: string } | null;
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

/** 按状态筛选分页拉取全部公开项目展板数据；若全量列表已在本地缓存，直接派生状态子集免去重复请求。 */
export function fetchProjects(status: string = "", signal?: AbortSignal): Promise<ProjectItem[]> {
  if (status) {
    const all = publicApiCache.peek<ProjectItem[]>("portfolio:projects:");
    if (all) {
      return Promise.resolve(all.filter((item) => item.status === status));
    }
  }
  const enumStatus = KEY_TO_STATUS[status] ?? ProjectStatus.UNSPECIFIED;
  return publicApiCache.getOrFetch(
    `portfolio:projects:${status}`,
    async (reqSignal) => collectPages(async (pageToken) => {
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

/** 读取管理员维护的有序个人履历时间线。 */
export function fetchTimeline(signal?: AbortSignal): Promise<TimelineItem[]> {
  return publicApiCache.getOrFetch(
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
