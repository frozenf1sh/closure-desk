/**
 * 项目与履历（/admin/portfolio）—— 采购部橱窗与横向时间线实时预览：
 * - 项目以游客同款 16:10 橱窗卡片网格展示，支持拖拽排序；
 * - 抽屉内提供实时卡片预览与 4 套 SVG 示意画可视化四选一，彻底移除僵尸字段 featured 与强制手填 slug；
 * - 个人履历顶部提供横向发光时间线预览，支持拖拽调序与色调圆点选择，彻底移除手填唯一键 key。
 */
import { useEffect, useState } from "preact/hooks";
import { ProjectStatus, type Project } from "../../gen/closuredesk/portfolio/v1/portfolio_pb.ts";
import { buildCoverPoster, SCHEMATIC_PRESETS } from "../../projects/schematics.js";
import { AdminIcon } from "../components/AdminIcons.tsx";
import { requestConfirm } from "../components/ConfirmDialog.tsx";
import { ConflictBanner } from "../components/ConflictBanner.tsx";
import { MediaPickerModal } from "../components/MediaPickerModal.tsx";
import { SlideDrawer } from "../components/SlideDrawer.tsx";
import { TagInput } from "../components/TagInput.tsx";
import { pushToast } from "../components/Toast.tsx";
import { resolveSiteUrl } from "../lib/base.ts";
import { invalidatePublicCache } from "../lib/cache.ts";
import { getEditorialListState, loadEditorialPosts, subscribeEditorialList } from "../lib/editorial-store.ts";
import { deepEqual, diffFieldMask } from "../lib/field-mask.ts";
import { resolveAdminAssetPreview } from "../lib/media-preview.ts";
import {
  collectAdminPages,
  formatAdminError,
  isAbortError,
  makeMutation,
  portfolioAdminClient,
  portfolioReadClient,
} from "../lib/rpc.ts";
import { isValidSlug, slugifyTitle } from "../lib/slug.ts";

type PortfolioTab = "projects" | "timeline";

const STATUS_META = [
  { value: ProjectStatus.ACTIVE, label: "运行中" },
  { value: ProjectStatus.WIP, label: "开发中" },
  { value: ProjectStatus.ARCHIVED, label: "归档" },
];

const TIMELINE_TONES = [
  { id: "current", label: "现阶段" },
  { id: "pink", label: "洋红" },
  { id: "cyan", label: "青蓝" },
  { id: "indigo", label: "蓝紫" },
] as const;

interface ProjectForm {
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

interface TimelineFormItem {
  period: string;
  tag: string;
  title: string;
  organization: string;
  summary: string;
  tone: string;
}

function statusLabel(s: ProjectStatus): string {
  return STATUS_META.find((o) => o.value === s)?.label || "运行中";
}

function emptyProjectForm(nextIdx = 0): ProjectForm {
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

function projectToMaskObject(form: ProjectForm): Record<string, unknown> {
  return {
    details: {
      name: form.name.trim(),
      code: form.code.trim(),
      badge: form.badge.trim(),
      tagline: form.tagline.trim(),
      description: form.description.trim(),
      status: form.status,
      year: Number(form.year) || 0,
      techStack: form.techStack,
      specs: form.specs.map((s) => ({ label: s.label.trim(), value: s.value.trim() })).filter((s) => s.label || s.value),
      repoUrl: form.repoUrl.trim(),
      demoUrl: form.demoUrl.trim(),
      schematic: form.schematic,
      sortOrder: Number(form.sortOrder) || 0,
    },
    coverAssetId: form.coverAssetId.trim(),
    relatedPostId: form.relatedPostId.trim(),
  };
}

function projectToProtoSpec(form: ProjectForm) {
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
      specs: form.specs.map((s) => ({ label: s.label.trim(), value: s.value.trim() })).filter((s) => s.label || s.value),
      repoUrl: form.repoUrl.trim(),
      demoUrl: form.demoUrl.trim(),
      schematic: form.schematic,
      sortOrder: Number(form.sortOrder) || 0,
    },
    coverAssetId: form.coverAssetId.trim(),
    relatedPostId: form.relatedPostId.trim(),
  };
}

export function PortfolioPage() {
  const [tab, setTab] = useState<PortfolioTab>("projects");
  const [projects, setProjects] = useState<Project[]>([]);
  const [projectsLoaded, setProjectsLoaded] = useState(false);

  const [drawerOpen, setDrawerOpen] = useState(false);
  const [formInit, setFormInit] = useState<ProjectForm | null>(null);
  const [form, setForm] = useState<ProjectForm>(emptyProjectForm());
  const [coverPickerOpen, setCoverPickerOpen] = useState(false);
  const [posts, setPosts] = useState(() => getEditorialListState().items);

  const [tlLoaded, setTlLoaded] = useState(false);
  const [tlEtag, setTlEtag] = useState("");
  const [tlInit, setTlInit] = useState<TimelineFormItem[]>([]);
  const [tlForm, setTlForm] = useState<TimelineFormItem[]>([]);

  const [dragProjIdx, setDragProjIdx] = useState<number | null>(null);
  const [dragTlIdx, setDragTlIdx] = useState<number | null>(null);

  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [conflictMsg, setConflictMsg] = useState("");

  async function loadProjects(signal?: AbortSignal) {
    setLoading(true);
    setError("");
    try {
      const list = await collectAdminPages(async (pageToken) => {
        const res = await portfolioReadClient.listProjects(
          { page: { pageSize: 100, pageToken }, status: ProjectStatus.UNSPECIFIED },
          { signal },
        );
        return { items: res.projects, nextPageToken: res.nextPageToken };
      });
      setProjects(list);
      setProjectsLoaded(true);
    } catch (err) {
      if (!isAbortError(err)) setError(formatAdminError(err, "加载项目橱窗失败").message);
    } finally {
      setLoading(false);
    }
  }

  async function loadTimeline(signal?: AbortSignal) {
    setLoading(true);
    setError("");
    try {
      const res = await portfolioReadClient.getTimeline({}, { signal });
      const entries: TimelineFormItem[] = (res.timeline?.entries ?? []).map((e) => ({
        period: e.period,
        tag: e.tag,
        title: e.title,
        organization: e.organization,
        summary: e.summary,
        tone: e.tone || "indigo",
      }));
      setTlEtag(res.etag);
      setTlInit(entries);
      setTlForm(entries.map((x) => ({ ...x })));
      setTlLoaded(true);
    } catch (err) {
      if (!isAbortError(err)) setError(formatAdminError(err, "加载履历失败").message);
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => subscribeEditorialList((st) => setPosts(st.items)), []);

  useEffect(() => {
    const ctrl = new AbortController();
    if (tab === "projects" && !projectsLoaded) void loadProjects(ctrl.signal);
    else if (tab === "timeline" && !tlLoaded) void loadTimeline(ctrl.signal);
    return () => ctrl.abort();
  }, [tab, projectsLoaded, tlLoaded]);

  async function openEditProject(proj: Project) {
    setLoading(true);
    setError("");
    setConflictMsg("");
    void loadEditorialPosts().catch(() => {});
    try {
      const res = await portfolioAdminClient.getManagedProject({ id: proj.id });
      const mp = res.project;
      if (!mp?.spec) return;
      const d = mp.spec.details;
      const next: ProjectForm = {
        id: mp.id,
        slug: mp.slug,
        etag: mp.etag,
        name: d?.name ?? "",
        code: d?.code ?? "",
        badge: d?.badge ?? "",
        tagline: d?.tagline ?? "",
        description: d?.description ?? "",
        status: d?.status ?? ProjectStatus.ACTIVE,
        year: d?.year ?? new Date().getFullYear(),
        techStack: [...(d?.techStack ?? [])],
        specs: (d?.specs ?? []).map((s) => ({ label: s.label, value: s.value })),
        repoUrl: d?.repoUrl ?? "",
        demoUrl: d?.demoUrl ?? "",
        schematic: d?.schematic ?? "desk",
        sortOrder: d?.sortOrder ?? 0,
        coverAssetId: mp.spec.coverAssetId ?? "",
        coverPreviewUrl: proj.cover?.url ? resolveSiteUrl(proj.cover.url) : "",
        relatedPostId: mp.spec.relatedPostId ?? "",
      };
      setFormInit(next);
      setForm({ ...next, techStack: [...next.techStack], specs: next.specs.map((s) => ({ ...s })) });
      setDrawerOpen(true);
    } catch (err) {
      setError(formatAdminError(err, "加载项目详情失败").message);
    } finally {
      setLoading(false);
    }
  }

  function openNewProject() {
    void loadEditorialPosts().catch(() => {});
    const blank = emptyProjectForm(projects.length);
    setFormInit(null);
    setForm(blank);
    setError("");
    setConflictMsg("");
    setDrawerOpen(true);
  }

  async function saveProject(e: Event) {
    e.preventDefault();
    if (!form.name.trim()) {
      setError("请填写项目名称");
      return;
    }
    setSaving(true);
    setError("");
    setConflictMsg("");
    try {
      const spec = projectToProtoSpec(form);
      if (!form.id) {
        const slug = form.slug.trim() ? form.slug.trim().toLowerCase() : slugifyTitle(form.name, "prj");
        if (!isValidSlug(slug)) {
          setError("自定义标识仅支持小写字母、数字和连字符");
          setSaving(false);
          return;
        }
        const res = await portfolioAdminClient.createProject({
          mutation: makeMutation(),
          slug,
          spec,
        });
        if (res.project) {
          pushToast(`已上架项目「${form.name}」`, "success");
          setDrawerOpen(false);
          invalidatePublicCache(["portfolio:projects:"]);
          await loadProjects();
        }
      } else if (formInit) {
        const paths = diffFieldMask(
          projectToMaskObject(formInit),
          projectToMaskObject(form),
          ["details.tech_stack", "details.specs"],
        );
        if (!paths.length) {
          setDrawerOpen(false);
          return;
        }
        const res = await portfolioAdminClient.updateProject({
          mutation: makeMutation(form.etag),
          id: form.id,
          spec,
          updateMask: { paths },
        });
        if (res.project) {
          pushToast(`已保存项目「${res.project.spec?.details?.name || form.name}」`, "success");
          setDrawerOpen(false);
          invalidatePublicCache(["portfolio:projects:"]);
          await loadProjects();
        }
      }
    } catch (err) {
      const info = formatAdminError(err, "保存项目失败");
      if (info.isConflict) setConflictMsg(info.message);
      else setError(info.message);
    } finally {
      setSaving(false);
    }
  }

  async function deleteProject(proj: Project) {
    const ok = await requestConfirm({
      title: `下架项目「${proj.details?.name || proj.slug}」`,
      message: "确认从可露希尔采购部展板中移除此项目？",
      confirmText: "确认删除",
      tone: "danger",
    });
    if (!ok) return;
    setSaving(true);
    setError("");
    try {
      const managed = await portfolioAdminClient.getManagedProject({ id: proj.id });
      await portfolioAdminClient.deleteProject({ mutation: makeMutation(managed.project?.etag || ""), id: proj.id });
      setProjects((prev) => prev.filter((p) => p.id !== proj.id));
      invalidatePublicCache(["portfolio:projects:"]);
      pushToast("项目已删除", "success");
    } catch (err) {
      setError(formatAdminError(err, "删除项目失败").message);
    } finally {
      setSaving(false);
    }
  }

  async function reorderProjects(fromIdx: number, toIdx: number) {
    if (fromIdx === toIdx || fromIdx < 0 || toIdx < 0) return;
    const next = [...projects];
    const [moved] = next.splice(fromIdx, 1);
    next.splice(toIdx, 0, moved);
    setProjects(next);
    try {
      for (let i = 0; i < next.length; i++) {
        const proj = next[i];
        if ((proj.details?.sortOrder ?? 0) === i) continue;
        const managed = await portfolioAdminClient.getManagedProject({ id: proj.id });
        const mp = managed.project;
        if (!mp?.spec?.details) continue;
        await portfolioAdminClient.updateProject({
          mutation: makeMutation(mp.etag),
          id: mp.id,
          spec: { ...mp.spec, details: { ...mp.spec.details, sortOrder: i } },
          updateMask: { paths: ["details.sort_order"] },
        });
      }
      invalidatePublicCache(["portfolio:projects:"]);
      pushToast("项目展示顺序已更新", "success");
    } catch (err) {
      pushToast(formatAdminError(err, "更新顺序失败").message, "error");
      void loadProjects();
    }
  }

  const tlDirty = tlLoaded && !deepEqual(tlInit, tlForm);

  async function saveTimeline(e: Event) {
    e.preventDefault();
    if (!tlDirty) return;
    setSaving(true);
    setError("");
    setConflictMsg("");
    try {
      const res = await portfolioAdminClient.updateTimeline({
        mutation: makeMutation(tlEtag),
        timeline: {
          entries: tlForm.map((item) => ({
            period: item.period.trim(),
            tag: item.tag.trim(),
            title: item.title.trim(),
            organization: item.organization.trim(),
            summary: item.summary.trim(),
            tone: item.tone,
          })),
        },
      });
      const updated = (res.timeline?.entries ?? []).map((item) => ({
        period: item.period,
        tag: item.tag,
        title: item.title,
        organization: item.organization,
        summary: item.summary,
        tone: item.tone || "indigo",
      }));
      setTlEtag(res.etag);
      setTlInit(updated);
      setTlForm(updated.map((x) => ({ ...x })));
      invalidatePublicCache(["portfolio:timeline"]);
      pushToast("个人履历已保存", "success");
    } catch (err) {
      const info = formatAdminError(err, "保存履历失败");
      if (info.isConflict) setConflictMsg(info.message);
      else setError(info.message);
    } finally {
      setSaving(false);
    }
  }

  function reorderTimeline(fromIdx: number, toIdx: number) {
    if (fromIdx === toIdx || fromIdx < 0 || toIdx < 0) return;
    const next = [...tlForm];
    const [moved] = next.splice(fromIdx, 1);
    next.splice(toIdx, 0, moved);
    setTlForm(next);
  }

  return (
    <section>
      <div class="adm-page-head">
        <div>
          <h2>项目与履历</h2>
          <p>实时预览可露希尔采购部橱窗与横向履历时间线，拖拽卡片即可排顺序。</p>
        </div>
        <div class="adm-head-actions">
          <div class="adm-segmented" role="tablist">
            <button
              type="button"
              role="tab"
              aria-selected={tab === "projects"}
              class={`adm-seg-btn${tab === "projects" ? " is-active" : ""}`}
              onClick={() => setTab("projects")}
            >
              项目橱窗 ({projects.length})
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={tab === "timeline"}
              class={`adm-seg-btn${tab === "timeline" ? " is-active" : ""}`}
              onClick={() => setTab("timeline")}
            >
              个人履历{tlDirty ? " ·" : ""}
            </button>
          </div>
          {tab === "projects" && (
            <button type="button" class="adm-btn is-primary" onClick={openNewProject} data-new-project>
              <AdminIcon name="plus" size={15} />
              <span>新增项目</span>
            </button>
          )}
        </div>
      </div>

      <ConflictBanner
        message={conflictMsg}
        onReload={() => {
          if (tab === "projects") { setDrawerOpen(false); void loadProjects(); }
          else void loadTimeline();
        }}
        onDismiss={() => setConflictMsg("")}
      />
      {error && <div class="adm-alert is-danger">{error}</div>}

      {tab === "projects" && (
        projects.length > 0 ? (
          <div class="adm-shop-grid">
            {projects.map((p, idx) => {
              const d = p.details;
              const coverUrl = p.cover?.url ? resolveSiteUrl(p.cover.url) : "";
              return (
                <article
                  key={p.id}
                  class={`adm-shop-card${dragProjIdx === idx ? " is-dragging" : ""}`}
                  data-project-row={p.slug}
                  draggable
                  onDragStart={() => setDragProjIdx(idx)}
                  onDragOver={(e) => e.preventDefault()}
                  onDrop={() => {
                    if (dragProjIdx !== null) void reorderProjects(dragProjIdx, idx);
                    setDragProjIdx(null);
                  }}
                  onDragEnd={() => setDragProjIdx(null)}
                >
                  <div class="adm-top-rail" aria-hidden="true"><i /><i /><i /></div>
                  <div class="adm-shop-cover" onClick={() => void openEditProject(p)} style="cursor:pointer">
                    {coverUrl ? (
                      <img src={coverUrl} alt={d?.name || p.slug} loading="lazy" />
                    ) : (
                      <div dangerouslySetInnerHTML={{ __html: buildCoverPoster(d?.schematic || "desk") }} />
                    )}
                    <div class="adm-shop-cover-badges">
                      {d?.badge && <span class="adm-shop-sticker">{d.badge}</span>}
                      <span class="adm-shop-status">{statusLabel(d?.status ?? ProjectStatus.ACTIVE)}</span>
                      {d?.year ? <span class="adm-shop-status">{d.year}</span> : null}
                    </div>
                  </div>
                  <div class="adm-shop-body">
                    {d?.code && <span class="adm-shop-code">{d.code}</span>}
                    <h4>{d?.name || p.slug}</h4>
                    {d?.tagline && <p class="adm-shop-tagline">{d.tagline}</p>}
                    {(d?.techStack?.length ?? 0) > 0 && (
                      <div class="adm-shop-tags">
                        {d!.techStack.slice(0, 4).map((t) => <span key={t}>{t}</span>)}
                      </div>
                    )}
                  </div>
                  <footer class="adm-shop-foot">
                    <span class="adm-subtle">{p.relatedPost?.title ? `关联：${p.relatedPost.title}` : "拖拽卡片排序"}</span>
                    <div class="adm-row" style="gap:4px">
                      <button type="button" class="adm-btn is-xs" onClick={() => void openEditProject(p)}>
                        <AdminIcon name="edit" size={12} />
                        <span>编辑</span>
                      </button>
                      <button
                        type="button"
                        class="adm-icon-btn is-danger"
                        title="删除项目"
                        disabled={saving}
                        onClick={() => void deleteProject(p)}
                      >
                        <AdminIcon name="trash" size={13} />
                      </button>
                    </div>
                  </footer>
                </article>
              );
            })}
          </div>
        ) : (
          <p class="adm-empty">{loading ? "正在摆放项目橱窗…" : "还没有项目，点击右上角「新增项目」上架第一张卡片"}</p>
        )
      )}

      {tab === "timeline" && tlLoaded && (
        <>
          {/* 顶部：游客同款横向时间线实时预览 */}
          <div class="adm-tl-preview" aria-label="履历时间线实时预览">
            <div class="adm-subtle" style="margin-bottom:4px">LIVE TIMELINE // 左新右旧实时预览</div>
            {tlForm.length > 0 ? (
              <div class="adm-tl-rail">
                {tlForm.map((item, idx) => (
                  <div key={idx} class={`adm-tl-node is-${item.tone || "indigo"}`}>
                    <span class="adm-tl-beacon" aria-hidden="true" />
                    <div class="adm-tl-node-card">
                      <div class="adm-tl-node-top">
                        <span>{item.period || "时间段"}</span>
                        <span>{item.tag || "节点"}</span>
                      </div>
                      <strong>{item.title || "未填写标题"}</strong>
                      <span>{item.organization}</span>
                      {item.summary && <span>{item.summary}</span>}
                    </div>
                  </div>
                ))}
              </div>
            ) : (
              <p class="adm-muted" style="margin:10px 0 0">暂无履历节点</p>
            )}
          </div>

          <form class="adm-card" onSubmit={(e) => void saveTimeline(e)}>
            <div class="adm-card-head">
              <div>
                <h3>履历节点列表</h3>
                <span class="adm-subtle">按左新右旧顺序排列，拖拽节点即可调整位置</span>
              </div>
              <div class="adm-row">
                <button
                  type="button"
                  class="adm-btn is-sm"
                  onClick={() =>
                    setTlForm([
                      { period: "2026 — NOW", tag: "经历", title: "", organization: "", summary: "", tone: "current" },
                      ...tlForm,
                    ])
                  }
                >
                  <AdminIcon name="plus" size={14} />
                  <span>新增节点</span>
                </button>
                <button type="submit" class="adm-btn is-primary" disabled={!tlDirty || saving} data-save-timeline>
                  {saving ? "保存中…" : "保存履历"}
                </button>
              </div>
            </div>

            <div class="adm-list-box">
              {tlForm.map((item, idx) => (
                <div
                  key={idx}
                  class={`adm-social-item-card${dragTlIdx === idx ? " is-dragging" : ""}`}
                  draggable
                  onDragStart={() => setDragTlIdx(idx)}
                  onDragOver={(e) => e.preventDefault()}
                  onDrop={() => {
                    if (dragTlIdx !== null) reorderTimeline(dragTlIdx, idx);
                    setDragTlIdx(null);
                  }}
                  onDragEnd={() => setDragTlIdx(null)}
                >
                  <div class="adm-toolbar" style="margin-bottom:10px">
                    <div class="adm-row">
                      <span class="adm-drag-handle" title="拖拽调整顺序"><AdminIcon name="drag" size={15} /></span>
                      <strong>{item.title || `履历节点 ${idx + 1}`}</strong>
                    </div>
                    <button
                      type="button"
                      class="adm-icon-btn is-danger"
                      aria-label="删除节点"
                      onClick={() => setTlForm(tlForm.filter((_, i) => i !== idx))}
                    >
                      <AdminIcon name="trash" size={14} />
                    </button>
                  </div>

                  <div class="adm-form-grid">
                    <div class="adm-field">
                      <label>时间段</label>
                      <input
                        class="adm-input"
                        placeholder="如 2026 — NOW"
                        value={item.period}
                        onInput={(e) => {
                          const next = [...tlForm];
                          next[idx] = { ...item, period: (e.currentTarget as HTMLInputElement).value };
                          setTlForm(next);
                        }}
                      />
                    </div>
                    <div class="adm-field">
                      <label>角色 / 标题</label>
                      <input
                        class="adm-input"
                        placeholder="如 后端研发工程师"
                        value={item.title}
                        onInput={(e) => {
                          const next = [...tlForm];
                          next[idx] = { ...item, title: (e.currentTarget as HTMLInputElement).value };
                          setTlForm(next);
                        }}
                      />
                    </div>
                    <div class="adm-field">
                      <label>组织 / 方向</label>
                      <input
                        class="adm-input"
                        value={item.organization}
                        onInput={(e) => {
                          const next = [...tlForm];
                          next[idx] = { ...item, organization: (e.currentTarget as HTMLInputElement).value };
                          setTlForm(next);
                        }}
                      />
                    </div>
                    <div class="adm-field">
                      <label>标签与信标色</label>
                      <div class="adm-row">
                        <input
                          class="adm-input"
                          style="flex:1"
                          placeholder="如 实习 / 教育"
                          value={item.tag}
                          onInput={(e) => {
                            const next = [...tlForm];
                            next[idx] = { ...item, tag: (e.currentTarget as HTMLInputElement).value };
                            setTlForm(next);
                          }}
                        />
                        <div class="adm-swatch-row">
                          {TIMELINE_TONES.map((t) => (
                            <button
                              key={t.id}
                              type="button"
                              class={`adm-swatch is-${t.id}${item.tone === t.id ? " is-active" : ""}`}
                              title={t.label}
                              onClick={() => {
                                const next = [...tlForm];
                                next[idx] = { ...item, tone: t.id };
                                setTlForm(next);
                              }}
                            />
                          ))}
                        </div>
                      </div>
                    </div>
                    <div class="adm-field is-full">
                      <label>一句话简述</label>
                      <input
                        class="adm-input"
                        value={item.summary}
                        onInput={(e) => {
                          const next = [...tlForm];
                          next[idx] = { ...item, summary: (e.currentTarget as HTMLInputElement).value };
                          setTlForm(next);
                        }}
                      />
                    </div>
                  </div>
                </div>
              ))}
            </div>
          </form>
        </>
      )}

      {/* 项目编辑右侧抽屉（带实时卡片预览与 4 套 SVG 示意画选择器） */}
      <SlideDrawer
        open={drawerOpen}
        wide
        title={form.id ? `编辑项目：${form.name || form.slug}` : "上架新项目"}
        subtitle="所见即所得配置封面、示意画与展板详情"
        onClose={() => setDrawerOpen(false)}
        footer={
          <>
            <button type="button" class="adm-btn" onClick={() => setDrawerOpen(false)}>取消</button>
            <button type="button" class="adm-btn is-primary" disabled={saving} onClick={(e) => void saveProject(e)}>
              {saving ? "保存中…" : "保存项目"}
            </button>
          </>
        }
      >
        <form onSubmit={(e) => void saveProject(e)}>
          {/* 实时迷你卡片预览 */}
          <div class="adm-shop-card" style="max-width:340px;margin:0 auto 18px">
            <div class="adm-top-rail" aria-hidden="true"><i /><i /><i /></div>
            <div class="adm-shop-cover">
              {form.coverPreviewUrl ? (
                <img src={form.coverPreviewUrl} alt="" />
              ) : (
                <div dangerouslySetInnerHTML={{ __html: buildCoverPoster(form.schematic || "desk") }} />
              )}
              <div class="adm-shop-cover-badges">
                {form.badge && <span class="adm-shop-sticker">{form.badge}</span>}
                <span class="adm-shop-status">{statusLabel(form.status)}</span>
                {form.year ? <span class="adm-shop-status">{form.year}</span> : null}
              </div>
            </div>
            <div class="adm-shop-body">
              {form.code && <span class="adm-shop-code">{form.code}</span>}
              <h4>{form.name || "项目名称预览"}</h4>
              <p class="adm-shop-tagline">{form.tagline || "一句话项目定位…"}</p>
            </div>
          </div>

          <div class="adm-form-grid">
            <div class="adm-field">
              <label>项目名称</label>
              <input
                class="adm-input"
                required
                placeholder="例如：Closure Desk"
                value={form.name}
                onInput={(e) => setForm({ ...form, name: (e.currentTarget as HTMLInputElement).value })}
              />
            </div>
            <div class="adm-field">
              <label>状态与年份</label>
              <div class="adm-row">
                <select
                  class="adm-select"
                  style="flex:1"
                  value={String(form.status)}
                  onChange={(e) => setForm({ ...form, status: Number((e.currentTarget as HTMLSelectElement).value) as ProjectStatus })}
                >
                  {STATUS_META.map((o) => <option key={o.value} value={String(o.value)}>{o.label}</option>)}
                </select>
                <input
                  type="number"
                  class="adm-input"
                  style="width:96px"
                  value={form.year}
                  onInput={(e) => setForm({ ...form, year: Number((e.currentTarget as HTMLInputElement).value) })}
                />
              </div>
            </div>

            <div class="adm-field is-full">
              <label>一句话定位</label>
              <input
                class="adm-input"
                placeholder="简洁介绍这个项目解决了什么问题"
                value={form.tagline}
                onInput={(e) => setForm({ ...form, tagline: (e.currentTarget as HTMLInputElement).value })}
              />
            </div>

            <div class="adm-field is-full">
              <label>详细介绍（展开卡片时展示）</label>
              <textarea
                class="adm-textarea"
                value={form.description}
                onInput={(e) => setForm({ ...form, description: (e.currentTarget as HTMLTextAreaElement).value })}
              />
            </div>

            <div class="adm-field is-full">
              <label>
                <span>橱窗封面（可上传实景图，或直接选一套内置示意画）</span>
                <div class="adm-row">
                  <button type="button" class="adm-btn is-xs" onClick={() => setCoverPickerOpen(true)}>
                    <AdminIcon name="upload" size={12} />
                    <span>{form.coverAssetId ? "更换实景封面" : "上传实景封面"}</span>
                  </button>
                  {form.coverAssetId && (
                    <button
                      type="button"
                      class="adm-btn is-xs is-ghost"
                      onClick={() => setForm({ ...form, coverAssetId: "", coverPreviewUrl: "" })}
                    >
                      改用示意画
                    </button>
                  )}
                </div>
              </label>

              {!form.coverAssetId && (
                <div class="adm-schematic-grid">
                  {SCHEMATIC_PRESETS.map((preset) => (
                    <button
                      key={preset.id}
                      type="button"
                      class={`adm-schematic-opt${form.schematic === preset.id ? " is-active" : ""}`}
                      onClick={() => setForm({ ...form, schematic: preset.id })}
                    >
                      <div class="adm-schematic-opt-art" dangerouslySetInnerHTML={{ __html: buildCoverPoster(preset.id) }} />
                      <div class="adm-schematic-opt-meta">
                        <strong>{preset.label}</strong>
                        <span>{preset.desc}</span>
                      </div>
                    </button>
                  ))}
                </div>
              )}
            </div>

            <div class="adm-field is-full">
              <label>技术栈标签</label>
              <TagInput
                values={form.techStack}
                onChange={(techStack) => setForm({ ...form, techStack })}
                placeholder="输入技术名回车添加，如 Golang、PostgreSQL…"
              />
            </div>

            <div class="adm-field">
              <label>代码仓库链接</label>
              <input
                class="adm-input"
                placeholder="https://github.com/..."
                value={form.repoUrl}
                onInput={(e) => setForm({ ...form, repoUrl: (e.currentTarget as HTMLInputElement).value })}
              />
            </div>
            <div class="adm-field">
              <label>在线演示链接（可选）</label>
              <input
                class="adm-input"
                placeholder="https://..."
                value={form.demoUrl}
                onInput={(e) => setForm({ ...form, demoUrl: (e.currentTarget as HTMLInputElement).value })}
              />
            </div>

            <div class="adm-field">
              <label>关联文章笔记（可选）</label>
              <select
                class="adm-select"
                value={form.relatedPostId}
                onChange={(e) => setForm({ ...form, relatedPostId: (e.currentTarget as HTMLSelectElement).value })}
              >
                <option value="">不关联文章</option>
                {posts.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.draftLink?.title || p.draftLink?.slug} ({p.liveRevision ? "已发布" : "草稿"})
                  </option>
                ))}
              </select>
            </div>
            <div class="adm-field">
              <label>推荐角标（可选）</label>
              <input
                class="adm-input"
                placeholder="如 ★ PICK / NEW"
                value={form.badge}
                onInput={(e) => setForm({ ...form, badge: (e.currentTarget as HTMLInputElement).value })}
              />
            </div>

            <div class="adm-field is-full">
              <details class="adm-disclosure">
                <summary>
                  <span>展开卡片规格参数与编号（可选）</span>
                  <AdminIcon name="chevron-down" size={14} />
                </summary>
                <div class="adm-disclosure-body">
                  <div class="adm-form-grid">
                    <div class="adm-field">
                      <label>陈列代号</label>
                      <input
                        class="adm-input"
                        value={form.code}
                        onInput={(e) => setForm({ ...form, code: (e.currentTarget as HTMLInputElement).value })}
                      />
                    </div>
                    {!form.id && (
                      <div class="adm-field">
                        <label>终端文件名标识（留空自动生成）</label>
                        <input
                          class="adm-input"
                          placeholder="如 closure-desk"
                          value={form.slug}
                          onInput={(e) => setForm({ ...form, slug: (e.currentTarget as HTMLInputElement).value })}
                        />
                      </div>
                    )}
                    <div class="adm-field is-full">
                      <label>项目规格参数（Specs）</label>
                      <div class="adm-list-box">
                        {form.specs.map((spec, idx) => (
                          <div key={idx} class="adm-row">
                            <input
                              class="adm-input"
                              style="flex:1"
                              placeholder="参数名（如 PROTOCOL）"
                              value={spec.label}
                              onInput={(e) => {
                                const next = [...form.specs];
                                next[idx] = { ...spec, label: (e.currentTarget as HTMLInputElement).value };
                                setForm({ ...form, specs: next });
                              }}
                            />
                            <input
                              class="adm-input"
                              style="flex:1"
                              placeholder="参数值（如 Connect RPC）"
                              value={spec.value}
                              onInput={(e) => {
                                const next = [...form.specs];
                                next[idx] = { ...spec, value: (e.currentTarget as HTMLInputElement).value };
                                setForm({ ...form, specs: next });
                              }}
                            />
                            <button
                              type="button"
                              class="adm-icon-btn is-danger"
                              aria-label="删除规格"
                              onClick={() => setForm({ ...form, specs: form.specs.filter((_, i) => i !== idx) })}
                            >
                              <AdminIcon name="trash" size={14} />
                            </button>
                          </div>
                        ))}
                        <div>
                          <button
                            type="button"
                            class="adm-btn is-xs"
                            onClick={() => setForm({ ...form, specs: [...form.specs, { label: "", value: "" }] })}
                          >
                            <AdminIcon name="plus" size={13} />
                            <span>添加规格参数</span>
                          </button>
                        </div>
                      </div>
                    </div>
                  </div>
                </div>
              </details>
            </div>
          </div>
        </form>
      </SlideDrawer>

      <MediaPickerModal
        open={coverPickerOpen}
        title="选择或上传项目实景封面"
        acceptPrefix="image/"
        acceptAttr="image/*"
        onClose={() => setCoverPickerOpen(false)}
        onSelect={(asset) => {
          setCoverPickerOpen(false);
          setForm((prev) => ({ ...prev, coverAssetId: asset.id }));
          resolveAdminAssetPreview(asset.id)
            .then((url) => setForm((prev) => (prev.coverAssetId === asset.id ? { ...prev, coverPreviewUrl: url } : prev)))
            .catch(() => {});
        }}
      />
    </section>
  );
}
