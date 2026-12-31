/**
 * Closure Desk 管理工作台统一 SVG 线稿图标集（与游客页线条粗细 1.75px 保持一致）。
 */
import type { JSX } from "preact";

export type AdminIconName =
  | "desk"
  | "posts"
  | "gallery"
  | "friends"
  | "music"
  | "portfolio"
  | "settings"
  | "media"
  | "github"
  | "douyin"
  | "xiaohongshu"
  | "mail"
  | "rss"
  | "link"
  | "play"
  | "pause"
  | "plus"
  | "trash"
  | "edit"
  | "drag"
  | "upload"
  | "sun"
  | "moon"
  | "external"
  | "refresh"
  | "copy"
  | "check"
  | "chevron-down"
  | "chevron-right"
  | "close"
  | "sparkles"
  | "image"
  | "audio"
  | "search"
  | "eye"
  | "code"
  | "arrow-left"
  | "calendar"
  | "note"
  | "logout"
  | "disc"
  | "sliders"
  | "undo";

export function AdminIcon({
  name,
  size = 16,
  className = "",
}: {
  name: AdminIconName | string;
  size?: number;
  className?: string;
}): JSX.Element {
  const props = {
    width: size,
    height: size,
    viewBox: "0 0 24 24",
    fill: "none",
    stroke: "currentColor",
    "stroke-width": "1.8",
    "stroke-linecap": "round" as const,
    "stroke-linejoin": "round" as const,
    class: `adm-icon ${className}`.trim(),
    "aria-hidden": true,
  };

  switch (name) {
    case "desk":
      return <svg {...props}><rect x="3" y="4" width="18" height="12" rx="2.5" /><path d="M3 12h18M7 20h10M10 16v4m4-4v4" /></svg>;
    case "posts":
      return <svg {...props}><path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8Z" /><path d="M14 3v5h5M9 13h6M9 17h4" /></svg>;
    case "gallery":
      return <svg {...props}><rect x="3" y="4" width="18" height="16" rx="2.5" /><circle cx="9" cy="10" r="1.6" /><path d="m21 15-4.5-4.5a1.4 1.4 0 0 0-2 0L6 19" /></svg>;
    case "friends":
      return <svg {...props}><rect x="5" y="3.5" width="14" height="17" rx="2.5" /><path d="M9.5 6.8h5" /><circle cx="12" cy="11.6" r="2.1" /><path d="M8.5 17.2c.7-1.6 2-2.4 3.5-2.4s2.8.8 3.5 2.4" /></svg>;
    case "music":
      return <svg {...props}><path d="M9 17V6l11-2.5V15" /><circle cx="6.5" cy="17.5" r="2.5" /><circle cx="17.5" cy="15.5" r="2.5" /></svg>;
    case "disc":
      return <svg {...props}><circle cx="12" cy="12" r="9" /><circle cx="12" cy="12" r="2.5" /><path d="M12 6a6 6 0 0 1 6 6" /></svg>;
    case "portfolio":
      return <svg {...props}><rect x="3" y="7" width="18" height="13" rx="2.5" /><path d="M8 7V5a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2M3 12h18" /></svg>;
    case "settings":
      return <svg {...props}><circle cx="12" cy="12" r="3" /><path d="M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3h.1a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8v.1a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1Z" /></svg>;
    case "media":
      return <svg {...props}><path d="M4 6a2 2 0 0 1 2-2h4l2 2h6a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2Z" /></svg>;
    case "github":
      return <svg {...props}><path d="M9 19c-4.5 1.4-4.5-2.5-6-3m12 5v-3.8c0-1.1.1-1.4-.5-2 2.8-.3 5.5-1.4 5.5-6a4.6 4.6 0 0 0-1.3-3.2 4.2 4.2 0 0 0-.1-3.2s-1.1-.3-3.5 1.3a12.3 12.3 0 0 0-6.2 0C6.5 2.5 5.4 2.8 5.4 2.8a4.2 4.2 0 0 0-.1 3.2A4.6 4.6 0 0 0 4 9.2c0 4.6 2.7 5.7 5.5 6-.6.6-.6 1.2-.5 2V21" /></svg>;
    case "douyin":
      return <svg {...props}><path d="M14 4v10.2a3.8 3.8 0 1 1-3-3.7m3-6.5c.6 2.3 2.4 4 4.8 4.4" /></svg>;
    case "xiaohongshu":
      return <svg {...props}><rect x="3.5" y="4.5" width="17" height="15" rx="3.5" /><path d="M7.5 10h9M7.5 14h5.5m3.2-1.2 1.3 1.2-1.3 1.2" /></svg>;
    case "mail":
      return <svg {...props}><rect x="3" y="5" width="18" height="14" rx="2.5" /><path d="m4 7 8 6 8-6" /></svg>;
    case "rss":
      return <svg {...props}><path d="M4 5a15 15 0 0 1 15 15M4 12a8 8 0 0 1 8 8" /><circle cx="5.5" cy="18.5" r="1.5" fill="currentColor" stroke="none" /></svg>;
    case "link":
      return <svg {...props}><path d="M10 13a5 5 0 0 0 7.1 0l2.8-2.8a5 5 0 0 0-7.1-7.1l-1.5 1.5" /><path d="M14 11a5 5 0 0 0-7.1 0l-2.8 2.8a5 5 0 0 0 7.1 7.1l1.5-1.5" /></svg>;
    case "play":
      return <svg {...props} fill="currentColor" stroke="none"><path d="M7.5 5.6a1 1 0 0 1 1.5-.86l9.6 6.4a1 1 0 0 1 0 1.72l-9.6 6.4a1 1 0 0 1-1.5-.86Z" /></svg>;
    case "pause":
      return <svg {...props} fill="currentColor" stroke="none"><rect x="6.5" y="5" width="4" height="14" rx="1.2" /><rect x="13.5" y="5" width="4" height="14" rx="1.2" /></svg>;
    case "plus":
      return <svg {...props}><path d="M12 5v14M5 12h14" /></svg>;
    case "trash":
      return <svg {...props}><path d="M4 7h16M10 11v6M14 11v6M6 7l1 12a2 2 0 0 0 2 2h6a2 2 0 0 0 2-2l1-12M9 7V4a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v3" /></svg>;
    case "edit":
      return <svg {...props}><path d="M12 20h9M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4Z" /></svg>;
    case "drag":
      return <svg {...props} fill="currentColor" stroke="none"><circle cx="9" cy="6" r="1.4" /><circle cx="15" cy="6" r="1.4" /><circle cx="9" cy="12" r="1.4" /><circle cx="15" cy="12" r="1.4" /><circle cx="9" cy="18" r="1.4" /><circle cx="15" cy="18" r="1.4" /></svg>;
    case "upload":
      return <svg {...props}><path d="M12 16V4m0 0-4.5 4.5M12 4l4.5 4.5M4 17v2a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-2" /></svg>;
    case "sun":
      return <svg {...props}><circle cx="12" cy="12" r="4" /><path d="M12 2v2m0 16v2M2 12h2m16 0h2M5 5l1.5 1.5m11 11L19 19M5 19l1.5-1.5m11-11L19 5" /></svg>;
    case "moon":
      return <svg {...props}><path d="M20.8 15a9 9 0 0 1-11.7-11.7A9 9 0 1 0 20.8 15Z" /></svg>;
    case "external":
      return <svg {...props}><path d="M14 5h5v5M19 5l-9 9M19 14v4a1 1 0 0 1-1 1H6a1 1 0 0 1-1-1V6a1 1 0 0 1 1-1h4" /></svg>;
    case "refresh":
      return <svg {...props}><path d="M20 11a8 8 0 0 0-14.9-3M4 4v4h4M4 13a8 8 0 0 0 14.9 3M20 20v-4h-4" /></svg>;
    case "copy":
      return <svg {...props}><rect x="9" y="9" width="11" height="11" rx="2" /><path d="M5 15H4a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1h10a1 1 0 0 1 1 1v1" /></svg>;
    case "check":
      return <svg {...props}><path d="m5 12.5 4.5 4.5L19 7.5" /></svg>;
    case "chevron-down":
      return <svg {...props}><path d="m6 9 6 6 6-6" /></svg>;
    case "chevron-right":
      return <svg {...props}><path d="m9 6 6 6-6 6" /></svg>;
    case "close":
      return <svg {...props}><path d="m6 6 12 12M18 6 6 18" /></svg>;
    case "sparkles":
      return <svg {...props}><path d="m12 3 1.7 5.3L19 10l-5.3 1.7L12 17l-1.7-5.3L5 10l5.3-1.7Z" /></svg>;
    case "image":
      return <svg {...props}><rect x="3" y="4" width="18" height="16" rx="2.5" /><circle cx="8.5" cy="9.5" r="1.5" /><path d="m21 15-5-5-9 10" /></svg>;
    case "audio":
      return <svg {...props}><path d="M12 3v18M8 7v10M16 7v10M4 10v4M20 10v4" /></svg>;
    case "search":
      return <svg {...props}><circle cx="11" cy="11" r="7" /><path d="m20 20-3.5-3.5" /></svg>;
    case "eye":
      return <svg {...props}><path d="M2 12s3.8-6.5 10-6.5S22 12 22 12s-3.8 6.5-10 6.5S2 12 2 12Z" /><circle cx="12" cy="12" r="2.8" /></svg>;
    case "code":
      return <svg {...props}><path d="m8 9-4 3 4 3M16 9l4 3-4 3M14 5l-4 14" /></svg>;
    case "arrow-left":
      return <svg {...props}><path d="m15 18-6-6 6-6" /></svg>;
    case "calendar":
      return <svg {...props}><rect x="3" y="5" width="18" height="16" rx="2.5" /><path d="M3 10h18M8 3v4M16 3v4" /></svg>;
    case "note":
      return <svg {...props}><path d="M5 4h14a1 1 0 0 1 1 1v10l-5 5H5a1 1 0 0 1-1-1V5a1 1 0 0 1 1-1Z" /><path d="M15 20v-5h5M8 9h8M8 13h5" /></svg>;
    case "logout":
      return <svg {...props}><path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4M16 17l5-5-5-5M21 12H9" /></svg>;
    case "sliders":
      return <svg {...props}><path d="M4 7h10m4 0h2M4 12h4m4 0h8M4 17h12m4 0h0" /><circle cx="16" cy="7" r="2" /><circle cx="10" cy="12" r="2" /><circle cx="18" cy="17" r="2" /></svg>;
    case "undo":
      return <svg {...props}><path d="M3 7v6h6" /><path d="M21 17a9 9 0 0 0-15-6.7L3 13" /></svg>;
    default:
      return <svg {...props}><circle cx="12" cy="12" r="8" /></svg>;
  }
}
