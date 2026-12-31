/**
 * 项目与履历管理表单模型与 Proto 转换辅助。
 */
import { ProjectStatus } from "../../../gen/closuredesk/portfolio/v1/portfolio_pb.ts";

export type PortfolioTab = "projects" | "timeline";

export const STATUS_META = [
  { value: ProjectStatus.ACTIVE, label: "运行中" },
  { value: ProjectStatus.WIP, label: "开发中" },
  { value: ProjectStatus.ARCHIVED, label: "归档" },
] as const;

export const TIMELINE_TONES = [
  { id: "current", label: "现阶段" },
  { id: "pink", label: "洋红" },
  { id: "cyan", label: "青蓝" },
  { id: "indigo", label: "蓝紫" },
] as const;

export interface ProjectForm {
  id: string;
  slug: string;
  etag: string;
  name: string;
  code: string;
  badge: string;
  tagline: string;
  description: string;
  status: ProjectStatus;
  year: number;
  techStack: string[];
  specs: Array<{ label: string; value: string }>;
  repoUrl: string;
  demoUrl: string;
  schematic: string;
  sortOrder: number;
  coverAssetId: string;
  coverPreviewUrl: string;
  relatedPostId: string;
}

export interface TimelineFormItem {
  period: string;
  tag: string;
  title: string;
  organization: string;
  summary: string;
  tone: string;
}

export function statusLabel(s: ProjectStatus): string {
  return STATUS_META.find((o) => o.value === s)?.label || "运行中";
}

export function emptyProjectForm(nextIdx = 0): ProjectForm {
  return {
    id: "",
    slug: "",
    etag: "",
    name: "",
    code: `PRJ // ${String(nextIdx + 1).padStart(2, "0")}`,
    badge: "",
    tagline: "",
    description: "",
    status: ProjectStatus.ACTIVE,
    year: new Date().getFullYear(),
    techStack: [],
    specs: [],
    repoUrl: "",
    demoUrl: "",
    schematic: "desk",
    sortOrder: nextIdx,
    coverAssetId: "",
    coverPreviewUrl: "",
    relatedPostId: "",
  };
}

export function projectToProtoSpec(form: ProjectForm) {
  return {
    details: {
      name: form.name.trim(),
      code: form.code.trim(),
      badge: form.badge.trim(),
      tagline: form.tagline.trim(),
      description: form.description.trim(),
      status: form.status,
      year: Math.max(0, Math.min(9999, Number(form.year) || 0)),
      techStack: form.techStack,
      specs: form.specs
        .map((s) => ({ label: s.label.trim(), value: s.value.trim() }))
        .filter((s) => s.label || s.value),
      repoUrl: form.repoUrl.trim(),
      demoUrl: form.demoUrl.trim(),
      schematic: form.schematic,
      sortOrder: Number(form.sortOrder) || 0,
    },
    coverAssetId: form.coverAssetId.trim(),
    relatedPostId: form.relatedPostId.trim(),
  };
}

export function projectToMaskObject(form: ProjectForm): Record<string, unknown> {
  return projectToProtoSpec(form) as unknown as Record<string, unknown>;
}
