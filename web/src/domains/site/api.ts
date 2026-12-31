/**
 * Site 领域公开只读客户端与模型投影（对应后端 server/internal/site）。
 */
import { createClient } from "@connectrpc/connect";
import { ContactTarget, SiteService } from "../../gen/closuredesk/site/v1/site_pb.ts";
import { MEDIUM_TTL, publicApiCache, publicTransport, SHORT_TTL } from "../../shared/api/public-transport.ts";
import { siteBase } from "../../shared/url/base.ts";

export const siteClient = createClient(SiteService, publicTransport);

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

export interface DeskNoteData {
  label: string;
  items: string[];
  footer: string;
  displayDate: string;
  updatedAt: string;
}

/** 从本地持久化缓存同步窥视站主公开资料快照（含刷新期 SWR 复用）。 */
export function peekSiteProfile(): SiteProfileData | undefined {
  return publicApiCache.peekStale<SiteProfileData>("site:profile");
}

/** 读取站主公开资料，并确定性地派生主机名、GitHub、RSS、终端路径与社交链接。 */
export function fetchSiteProfile(signal?: AbortSignal): Promise<SiteProfileData> {
  return publicApiCache.getOrFetch(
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

/** 从本地持久化缓存同步窥视近况便利贴快照。 */
export function peekDeskNote(): DeskNoteData | undefined {
  return publicApiCache.peekStale<DeskNoteData>("site:desk-note");
}

/** 读取站主近况便利贴，并将展示日期压缩为便签右上角常用的 MM-DD 形式。 */
export function fetchDeskNote(signal?: AbortSignal): Promise<DeskNoteData> {
  return publicApiCache.getOrFetch(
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
