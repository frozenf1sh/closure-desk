/**
 * 文章写作台纯辅助工具与常量。
 */
import type { DraftAttachmentSnapshot } from "../../shared/lib/draft-backup.ts";

export const LOCAL_BACKUP_DEBOUNCE_MS = 300;
export const AUTO_SAVE_DEBOUNCE_MS = 2000;

export type AutoSaveStatus = "idle" | "pending" | "saving" | "saved" | "error";

export type ImageSizePreset = "" | "75%" | "50%" | "360";

export const IMAGE_SIZE_PRESETS: ReadonlyArray<{ value: ImageSizePreset; label: string }> = [
  { value: "", label: "原宽" },
  { value: "75%", label: "75%" },
  { value: "50%", label: "50%" },
  { value: "360", label: "360px" },
];

/** 按所选尺寸预设生成插图 Markdown 语法（`![alt](path)` 或 `![alt|size](path)`）。 */
export function formatImageMarkdown(alt: string, path: string, size: ImageSizePreset = ""): string {
  const cleanAlt = alt.trim();
  return size ? `![${cleanAlt}|${size}](${path})` : `![${cleanAlt}](${path})`;
}

export function formatClock(date: Date): string {
  const hh = String(date.getHours()).padStart(2, "0");
  const mm = String(date.getMinutes()).padStart(2, "0");
  return `${hh}:${mm}`;
}

export function allocateAttachmentPath(filename: string, existing: DraftAttachmentSnapshot[]): string {
  const clean = filename
    .trim()
    .replace(/[\\/]+/g, "-")
    .replace(/[^a-zA-Z0-9._-]/g, "-")
    .replace(/^-+/, "") || "image.webp";
  const dot = clean.lastIndexOf(".");
  const stem = dot > 0 ? clean.slice(0, dot) : clean;
  const ext = dot > 0 ? clean.slice(dot) : "";
  const used = new Set(existing.map((a) => a.path));
  if (!used.has(clean)) return clean;
  for (let i = 2; i < 1000; i++) {
    const candidate = `${stem}-${i}${ext}`;
    if (!used.has(candidate)) return candidate;
  }
  return `${stem}-${Date.now()}${ext}`;
}
