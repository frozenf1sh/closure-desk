/**
 * 项目展板与个人履历管理页（/admin/portfolio）：
 * - 项目列表惰性加载，点击单项目时按需调用 GetManagedProject 获取 etag 与真实外键；
 * - 关联文章下拉复用共享 editorial-store，零额外重复文章查询；
 * - 写操作后原地更新内存列表并定向清理访客端 portfolio 缓存。
 */
import { useEffect, useState } from "preact/hooks";
import { ProjectStatus, type Project } from "../../gen/closuredesk/portfolio/v1/portfolio_pb.ts";
import { ConflictBanner } from "../components/ConflictBanner.tsx";
import { MediaPickerModal } from "../components/MediaPickerModal.tsx";
import { pushToast } from "../components/Toast.tsx";
import { invalidatePublicCache } from "../lib/cache.ts";
import { getEditorialListState, loadEditorialPosts, subscribeEditorialList } from "../lib/editorial-store.ts";
import { deepEqual, diffFieldMask } from "../lib/field-mask.ts";
import {
  collectAdminPages,
  formatAdminError,
  isAbortError,
  makeMutation,
  portfolioAdminClient,
  portfolioReadClient,
} from "../lib/rpc.ts";

type PortfolioTab = "projects" | "timeline";

const STATUS_OPTIONS = [
  { value: ProjectStatus.ACTIVE, label: "运行中（ACTIVE）" },
  { value: ProjectStatus.WIP, label: "开发中（WIP）" },
  { value: ProjectStatus.ARCHIVED, label: "归档（ARCHIVED）" },
];
const SCHEMATIC_OPTIONS = ["", "desk", "backend", "k8s", "graphics"] as const;
const TIMELINE_TONES = ["", "current", "pink", "cyan", "indigo"] as const;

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
  techStackText: string;
  specs: Array<{ label: string; value: string }>;
  repoUrl: string;
  demoUrl: string;
  schematic: string;
  featured: boolean;
  sortOrder: number;
  coverAssetId: string;
  relatedPostId: string;
}

interface TimelineFormItem {
  key: string;
  period: string;
  tag: string;
  title: string;
  organization: string;
  summary: string;
  tone: string;
}

function emptyProjectForm(): ProjectForm {
  return {
    id: "",
    slug: "",
    etag: "",
    name: "",
    code: "",
    badge: "",
    tagline: "",
    description: "",
    status: ProjectStatus.ACTIVE,
    year: new Date().getFullYear(),
    techStackText: "",
    specs: [],
    repoUrl: "",
    demoUrl: "",
    schematic: "desk",
    featured: false,
    sortOrder: 0,
    coverAssetId: "",
    relatedPostId: "",
  };
}

function projectToMaskObject(form: ProjectForm): Record<string, unknown> {
  const techStack = form.techStackText.split(/[,，]/).map((s) => s.trim()).filter(Boolean);
  return {
    details: {
      name: form.name.trim(),
      code: form.code.trim(),
      badge: form.badge.trim(),
      tagline: form.tagline.trim(),
      description: form.description.trim(),
      status: form.status,
      year: Number(form.year) || 0,
      techStack,
      specs: form.specs.map((s) => ({ label: s.label.trim(), value: s.value.trim() })).filter((s) => s.label || s.value),
      repoUrl: form.repoUrl.trim(),
      demoUrl: form.demoUrl.trim(),
      schematic: form.schematic,
      featured: form.featured,
      sortOrder: Number(form.sortOrder) || 0,
    },
    coverAssetId: form.coverAssetId.trim(),
    relatedPostId: form.relatedPostId.trim(),
  };
}

function projectToProtoSpec(form: ProjectForm) {
  const techStack = form.techStackText.split(/[,，]/).map((s) => s.trim()).filter(Boolean);
  return {
    details: {
      name: form.name.trim(),
      code: form.code.trim(),
      badge: form.badge.trim(),
      tagline: form.tagline.trim(),
      description: form.description.trim(),
      status: form.status,
      year: Math.max(0, Math.min(9999, Number(form.year) || 0)),
      techStack,
      specs: form.specs.map((s) => ({ label: s.label.trim(), value: s.value.trim() })).filter((s) => s.label || s.value),
      repoUrl: form.repoUrl.trim(),
      demoUrl: form.demoUrl.trim(),
      schematic: form.schematic,
      featured: form.featured,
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

  const [editorOpen, setEditorOpen] = useState(false);
  const [formInit, setFormInit] = useState<ProjectForm | null>(null);
  const [form, setForm] = useState<ProjectForm>(emptyProjectForm());
  const [coverPickerOpen, setCoverPickerOpen] = useState(false);
  const [posts, setPosts] = useState(() => getEditorialListState().items);

  const [tlLoaded, setTlLoaded] = useState(false);
  const [tlEtag, setTlEtag] = useState("");
  const [tlInit, setTlInit] = useState<TimelineFormItem[]>([]);
  const [tlForm, setTlForm] = useState<TimelineFormItem[]>([]);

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
      if (!isAbortError(err)) setError(formatAdminError(err, "加载项目列表失败").message);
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
        key: e.key,
        period: e.period,
        tag: e.tag,
        title: e.title,
        organization: e.organization,
        summary: e.summary,
        tone: e.tone,
      }));
      setTlEtag(res.etag);
      setTlInit(entries);
      setTlForm(entries.map((x) => ({ ...x })));
      setTlLoaded(true);
    } catch (err) {
      if (!isAbortError(err)) setError(formatAdminError(err, "加载履历时间线失败").message);
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    const unsub = subscribeEditorialList((st) => setPosts(st.items));
    return unsub;
  }, []);

  useEffect(() => {
    const ctrl = new AbortController();
    if (tab === "projects" && !projectsLoaded) void loadProjects(ctrl.signal);
    else if (tab === "timeline" && !tlLoaded) void loadTimeline(ctrl.signal);
    return () => ctrl.abort();
  }, [tab, projectsLoaded, tlLoaded]);

  async function openEditProject(id: string) {
    setLoading(true);
    setError("");
    setConflictMsg("");
    void loadEditorialPosts().catch(() => {});
    try {
      const res = await portfolioAdminClient.getManagedProject({ id });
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
        techStackText: (d?.techStack ?? []).join(", "),
        specs: (d?.specs ?? []).map((s) => ({ label: s.label, value: s.value })),
        repoUrl: d?.repoUrl ?? "",
        demoUrl: d?.demoUrl ?? "",
        schematic: d?.schematic ?? "",
        featured: Boolean(d?.featured),
        sortOrder: d?.sortOrder ?? 0,
        coverAssetId: mp.spec.coverAssetId ?? "",
        relatedPostId: mp.spec.relatedPostId ?? "",
      };
      setFormInit(next);
      setForm({ ...next, specs: next.specs.map((s) => ({ ...s })) });
      setEditorOpen(true);
    } catch (err) {
      setError(formatAdminError(err, "加载项目详情失败").message);
    } finally {
      setLoading(false);
    }
  }

  function openNewProject() {
    void loadEditorialPosts().catch(() => {});
    const blank = emptyProjectForm();
    setFormInit(null);
    setForm(blank);
    setError("");
    setConflictMsg("");
    setEditorOpen(true);
  }

  async function saveProject(e: Event) {
    e.preventDefault();
    setSaving(true);
    setError("");
    setConflictMsg("");
    try {
      const spec = projectToProtoSpec(form);
      if (!form.id) {
        const res = await portfolioAdminClient.createProject({
          mutation: makeMutation(),
          slug: form.slug.trim().toLowerCase(),
          spec,
        });
        if (res.project) {
          pushToast(`已创建项目：${form.name}`, "success");
          setEditorOpen(false);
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
          setEditorOpen(false);
          return;
        }
        const res = await portfolioAdminClient.updateProject({
          mutation: makeMutation(form.etag),
          id: form.id,
          spec,
          updateMask: { paths },
        });
        if (res.project) {
          pushToast(`已保存项目：${res.project.spec?.details?.name || form.slug}`, "success");
          setEditorOpen(false);
          invalidatePublicCache(["portfolio:projects:"]);
          // 原地更新列表摘要，避免不必要整表重拉（若未改关联文章/封面路径）。
          setProjects((prev) =>
            prev.map((p) =>
              p.id === res.project!.id && res.project!.spec?.details
                ? { ...p, details: res.project!.spec.details }
                : p,
            ),
          );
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
    if (!window.confirm(`确认删除项目「${proj.details?.name || proj.slug}」？`)) return;
    setSaving(true);
    setError("");
    try {
      const managed = await portfolioAdminClient.getManagedProject({ id: proj.id });
      const etag = managed.project?.etag || "";
      await portfolioAdminClient.deleteProject({ mutation: makeMutation(etag), id: proj.id });
      setProjects((prev) => prev.filter((p) => p.id !== proj.id));
      invalidatePublicCache(["portfolio:projects:"]);
      pushToast("项目已删除", "success");
    } catch (err) {
      setError(formatAdminError(err, "删除项目失败").message);
    } finally {
      setSaving(false);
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
            key: item.key.trim(),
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
        key: item.key,
        period: item.period,
        tag: item.tag,
        title: item.title,
        organization: item.organization,
        summary: item.summary,
        tone: item.tone,
      }));
      setTlEtag(res.etag);
      setTlInit(updated);
      setTlForm(updated.map((x) => ({ ...x })));
      invalidatePublicCache(["portfolio:timeline"]);
      pushToast("个人履历已更新", "success");
    } catch (err) {
      const info = formatAdminError(err, "保存履历失败");
      if (info.isConflict) setConflictMsg(info.message);
      else setError(info.message);
    } finally {
      setSaving(false);
    }
  }

  function moveTimeline(idx: number, dir: -1 | 1) {
    const target = idx + dir;
    if (target < 0 || target >= tlForm.length) return;
    const next = [...tlForm];
    const [item] = next.splice(idx, 1);
    next.splice(target, 0, item);
    setTlForm(next);
  }

  return (
    <section>
      <div class="adm-page-head">
        <div>
          <h2>项目与履历</h2>
          <p>管理个人项目橱窗、关联笔记及独立有序履历时间线。</p>
        </div>
        {tab === "projects" && (
          <button type="button" class="adm-btn is-primary" onClick={openNewProject} data-new-project>
            + 新建项目
          </button>
        )}
      </div>

      <div class="adm-tabs" role="tablist">
        <button type="button" class={`adm-tab${tab === "projects" ? " is-active" : ""}`} onClick={() => setTab("projects")}>
          项目展板（{projects.length}）
        </button>
        <button type="button" class={`adm-tab${tab === "timeline" ? " is-active" : ""}`} onClick={() => setTab("timeline")}>
          个人履历{tlDirty ? " *" : ""}
        </button>
      </div>

      <ConflictBanner
        message={conflictMsg}
        onReload={() => {
          if (tab === "projects" && form.id) void openEditProject(form.id);
          else if (tab === "timeline") void loadTimeline();
        }}
        onDismiss={() => setConflictMsg("")}
      />
      {error && <div class="adm-alert is-danger">{error}</div>}

      {tab === "projects" && (
        <div class="adm-card">
          {projects.length > 0 ? (
            <table class="adm-table">
              <thead>
                <tr>
                  <th>编号 / 项目名称</th>
                  <th>状态 / 年份</th>
                  <th>关联文章</th>
                  <th>排序</th>
                  <th style="text-align:right">操作</th>
                </tr>
              </thead>
              <tbody>
                {projects.map((p) => (
                  <tr key={p.id} data-project-row={p.slug}>
                    <td>
                      <strong>{p.details?.name || p.slug}</strong>
                      <div class="adm-muted" style="font-size:12px">
                        {p.details?.code} · /{p.slug}
                      </div>
                    </td>
                    <td>
                      <span class="adm-pill">
                        {p.details?.status === ProjectStatus.ACTIVE ? "运行中" : p.details?.status === ProjectStatus.WIP ? "开发中" : "归档"}
                      </span>
                      <span class="adm-muted" style="margin-left:8px">{p.details?.year || "—"}</span>
                    </td>
                    <td class="adm-muted">{p.relatedPost?.title || "—"}</td>
                    <td class="adm-muted">{p.details?.sortOrder ?? 0}</td>
                    <td style="text-align:right">
                      <div class="adm-row" style="justify-content:flex-end">
                        <button type="button" class="adm-btn is-sm" onClick={() => void openEditProject(p.id)}>编辑</button>
                        <button type="button" class="adm-btn is-sm is-danger" disabled={saving} onClick={() => void deleteProject(p)}>
                          删除
                        </button>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          ) : (
            <p class="adm-empty">{loading ? "正在加载项目展板…" : "暂无项目"}</p>
          )}
        </div>
      )}

      {tab === "timeline" && tlLoaded && (
        <form class="adm-card" onSubmit={(e) => void saveTimeline(e)}>
          <div class="adm-card-title">
            <span>有序履历时间线（左新右旧 · ETag v{tlEtag}）</span>
            <div class="adm-row">
              <button
                type="button"
                class="adm-btn is-sm"
                onClick={() =>
                  setTlForm([
                    {
                      key: `tl-${Date.now().toString(36)}`,
                      period: "2026 — NOW",
                      tag: "经历",
                      title: "",
                      organization: "",
                      summary: "",
                      tone: "current",
                    },
                    ...tlForm,
                  ])
                }
              >
                + 新增履历
              </button>
              <button type="submit" class="adm-btn is-primary" disabled={!tlDirty || saving} data-save-timeline>
                {saving ? "保存中…" : "保存履历"}
              </button>
            </div>
          </div>

          <div class="adm-list-box">
            {tlForm.map((item, idx) => (
              <div key={item.key || idx} class="adm-card" style="padding:14px;box-shadow:none">
                <div class="adm-form-grid">
                  <div class="adm-field">
                    <label>唯一键（slug）</label>
                    <input
                      class="adm-input"
                      value={item.key}
                      onInput={(e) => {
                        const next = [...tlForm];
                        next[idx] = { ...item, key: (e.currentTarget as HTMLInputElement).value };
                        setTlForm(next);
                      }}
                    />
                  </div>
                  <div class="adm-field">
                    <label>时间段（原样展示）</label>
                    <input
                      class="adm-input"
                      value={item.period}
                      onInput={(e) => {
                        const next = [...tlForm];
                        next[idx] = { ...item, period: (e.currentTarget as HTMLInputElement).value };
                        setTlForm(next);
                      }}
                    />
                  </div>
                  <div class="adm-field">
                    <label>标题</label>
                    <input
                      class="adm-input"
                      value={item.title}
                      onInput={(e) => {
                        const next = [...tlForm];
                        next[idx] = { ...item, title: (e.currentTarget as HTMLInputElement).value };
                        setTlForm(next);
                      }}
                    />
                  </div>
                  <div class="adm-field">
                    <label>组织 / 机构</label>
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
                    <label>类别标签</label>
                    <input
                      class="adm-input"
                      value={item.tag}
                      onInput={(e) => {
                        const next = [...tlForm];
                        next[idx] = { ...item, tag: (e.currentTarget as HTMLInputElement).value };
                        setTlForm(next);
                      }}
                    />
                  </div>
                  <div class="adm-field">
                    <label>节点色调</label>
                    <select
                      class="adm-select"
                      value={item.tone}
                      onChange={(e) => {
                        const next = [...tlForm];
                        next[idx] = { ...item, tone: (e.currentTarget as HTMLSelectElement).value };
                        setTlForm(next);
                      }}
                    >
                      {TIMELINE_TONES.map((t) => <option key={t} value={t}>{t || "默认"}</option>)}
                    </select>
                  </div>
                  <div class="adm-field is-full">
                    <label>简述</label>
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
                <div class="adm-row" style="margin-top:10px;justify-content:flex-end">
                  <button type="button" class="adm-btn is-sm" disabled={idx === 0} onClick={() => moveTimeline(idx, -1)}>上移</button>
                  <button type="button" class="adm-btn is-sm" disabled={idx === tlForm.length - 1} onClick={() => moveTimeline(idx, 1)}>下移</button>
                  <button type="button" class="adm-btn is-sm is-danger" onClick={() => setTlForm(tlForm.filter((_, i) => i !== idx))}>删除</button>
                </div>
              </div>
            ))}
          </div>
        </form>
      )}

      {editorOpen && (
        <div class="adm-modal-backdrop" onClick={(e) => { if (e.target === e.currentTarget) setEditorOpen(false); }}>
          <form class="adm-modal is-wide" onSubmit={(e) => void saveProject(e)}>
            <header class="adm-modal-head">
              <h3>{form.id ? `编辑项目：${form.slug}（ETag v${form.etag}）` : "新建项目"}</h3>
              <button type="button" class="adm-btn is-sm" onClick={() => setEditorOpen(false)}>关闭</button>
            </header>
            <div class="adm-modal-body">
              <div class="adm-form-grid">
                {!form.id && (
                  <div class="adm-field">
                    <label>项目 Slug（创建后固定）</label>
                    <input
                      class="adm-input"
                      required
                      value={form.slug}
                      onInput={(e) => setForm({ ...form, slug: (e.currentTarget as HTMLInputElement).value })}
                    />
                  </div>
                )}
                <div class="adm-field">
                  <label>项目名称</label>
                  <input
                    class="adm-input"
                    required
                    value={form.name}
                    onInput={(e) => setForm({ ...form, name: (e.currentTarget as HTMLInputElement).value })}
                  />
                </div>
                <div class="adm-field">
                  <label>陈列代号（如 PRJ // 01）</label>
                  <input
                    class="adm-input"
                    value={form.code}
                    onInput={(e) => setForm({ ...form, code: (e.currentTarget as HTMLInputElement).value })}
                  />
                </div>
                <div class="adm-field">
                  <label>徽章文案（如 ★ PICK / NEW）</label>
                  <input
                    class="adm-input"
                    value={form.badge}
                    onInput={(e) => setForm({ ...form, badge: (e.currentTarget as HTMLInputElement).value })}
                  />
                </div>
                <div class="adm-field">
                  <label>状态</label>
                  <select
                    class="adm-select"
                    value={String(form.status)}
                    onChange={(e) => setForm({ ...form, status: Number((e.currentTarget as HTMLSelectElement).value) as ProjectStatus })}
                  >
                    {STATUS_OPTIONS.map((o) => <option key={o.value} value={String(o.value)}>{o.label}</option>)}
                  </select>
                </div>
                <div class="adm-field">
                  <label>年份 / 排序值</label>
                  <div class="adm-row">
                    <input
                      type="number"
                      class="adm-input"
                      style="flex:1"
                      value={form.year}
                      onInput={(e) => setForm({ ...form, year: Number((e.currentTarget as HTMLInputElement).value) })}
                    />
                    <input
                      type="number"
                      class="adm-input"
                      style="flex:1"
                      value={form.sortOrder}
                      onInput={(e) => setForm({ ...form, sortOrder: Number((e.currentTarget as HTMLInputElement).value) })}
                    />
                  </div>
                </div>
                <div class="adm-field is-full">
                  <label>一句话定位（Tagline）</label>
                  <input
                    class="adm-input"
                    value={form.tagline}
                    onInput={(e) => setForm({ ...form, tagline: (e.currentTarget as HTMLInputElement).value })}
                  />
                </div>
                <div class="adm-field is-full">
                  <label>详细介绍</label>
                  <textarea
                    class="adm-textarea"
                    value={form.description}
                    onInput={(e) => setForm({ ...form, description: (e.currentTarget as HTMLTextAreaElement).value })}
                  />
                </div>
                <div class="adm-field">
                  <label>技术栈（逗号分隔）</label>
                  <input
                    class="adm-input"
                    value={form.techStackText}
                    onInput={(e) => setForm({ ...form, techStackText: (e.currentTarget as HTMLInputElement).value })}
                  />
                </div>
                <div class="adm-field">
                  <label>内置示意画主题</label>
                  <select
                    class="adm-select"
                    value={form.schematic}
                    onChange={(e) => setForm({ ...form, schematic: (e.currentTarget as HTMLSelectElement).value })}
                  >
                    {SCHEMATIC_OPTIONS.map((s) => <option key={s} value={s}>{s || "无内置示意画"}</option>)}
                  </select>
                </div>
                <div class="adm-field">
                  <label>代码仓库 URL</label>
                  <input
                    class="adm-input"
                    value={form.repoUrl}
                    onInput={(e) => setForm({ ...form, repoUrl: (e.currentTarget as HTMLInputElement).value })}
                  />
                </div>
                <div class="adm-field">
                  <label>在线演示 URL</label>
                  <input
                    class="adm-input"
                    value={form.demoUrl}
                    onInput={(e) => setForm({ ...form, demoUrl: (e.currentTarget as HTMLInputElement).value })}
                  />
                </div>
                <div class="adm-field">
                  <label>关联文章</label>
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
                  <label>封面图资产 ID</label>
                  <div class="adm-row">
                    <input
                      class="adm-input"
                      style="flex:1"
                      placeholder="留空则展示内置示意画"
                      value={form.coverAssetId}
                      onInput={(e) => setForm({ ...form, coverAssetId: (e.currentTarget as HTMLInputElement).value })}
                    />
                    <button type="button" class="adm-btn is-sm" onClick={() => setCoverPickerOpen(true)}>选择</button>
                    {form.coverAssetId && (
                      <button type="button" class="adm-btn is-sm is-ghost" onClick={() => setForm({ ...form, coverAssetId: "" })}>清除</button>
                    )}
                  </div>
                </div>
                <div class="adm-field is-full">
                  <label class="adm-checkbox-row">
                    <input
                      type="checkbox"
                      checked={form.featured}
                      onChange={(e) => setForm({ ...form, featured: (e.currentTarget as HTMLInputElement).checked })}
                    />
                    <span>精选推荐项目（Featured）</span>
                  </label>
                </div>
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
                          class="adm-btn is-sm is-danger"
                          onClick={() => setForm({ ...form, specs: form.specs.filter((_, i) => i !== idx) })}
                        >
                          删
                        </button>
                      </div>
                    ))}
                    <div>
                      <button
                        type="button"
                        class="adm-btn is-sm"
                        onClick={() => setForm({ ...form, specs: [...form.specs, { label: "", value: "" }] })}
                      >
                        + 添加规格参数
                      </button>
                    </div>
                  </div>
                </div>
              </div>
            </div>
            <footer class="adm-modal-foot">
              <button type="button" class="adm-btn" onClick={() => setEditorOpen(false)}>取消</button>
              <button type="submit" class="adm-btn is-primary" disabled={saving}>
                {saving ? "保存中…" : "保存项目"}
              </button>
            </footer>
          </form>
        </div>
      )}

      <MediaPickerModal
        open={coverPickerOpen}
        title="选择或上传项目封面图"
        acceptPrefix="image/"
        acceptAttr="image/*"
        onClose={() => setCoverPickerOpen(false)}
        onSelect={(asset) => {
          setCoverPickerOpen(false);
          setForm((prev) => ({ ...prev, coverAssetId: asset.id }));
        }}
      />
    </section>
  );
}
