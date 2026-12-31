/**
 * 项目橱窗子模块：卡片网格、拖拽调序、右侧抽屉编辑器（含 4 套 SVG 示意画选择器）。
 */
import { useEffect, useState } from "preact/hooks";
import { buildCoverPoster, SCHEMATIC_PRESETS } from "../../../domains/portfolio/schematics.ts";
import { ProjectStatus, type Project } from "../../../gen/closuredesk/portfolio/v1/portfolio_pb.ts";
import { resolveSiteUrl } from "../../../shared/url/base.ts";
import { requestConfirm } from "../../shared/bus/confirm-bus.ts";
import { pushToast } from "../../shared/bus/toast-bus.ts";
import { invalidatePublicCache } from "../../shared/lib/cache.ts";
import { diffFieldMask } from "../../shared/lib/field-mask.ts";
import { resolveAdminAssetPreview } from "../../shared/lib/media-preview.ts";
import {
  collectAdminPages,
  formatAdminError,
  isAbortError,
  makeMutation,
  portfolioAdminClient,
  portfolioReadClient,
} from "../../shared/lib/rpc.ts";
import { isValidSlug, slugifyTitle } from "../../shared/lib/slug.ts";
import { getEditorialListState, loadEditorialPosts, subscribeEditorialList } from "../../shared/stores/editorial-store.ts";
import { AdminIcon } from "../../shared/ui/AdminIcons.tsx";
import { MediaPickerModal } from "../../shared/ui/MediaPickerModal.tsx";
import { SlideDrawer } from "../../shared/ui/SlideDrawer.tsx";
import { TagInput } from "../../shared/ui/TagInput.tsx";
import {
  emptyProjectForm,
  projectToMaskObject,
  projectToProtoSpec,
  STATUS_META,
  statusLabel,
  type ProjectForm,
} from "./model.ts";

export interface ProjectsTabProps {
  visible: boolean;
  newSignal: number;
  reloadSignal: number;
  onCountChange: (count: number) => void;
  onError: (msg: string) => void;
  onConflict: (msg: string) => void;
}

export function ProjectsTab({
  visible,
  newSignal,
  reloadSignal,
  onCountChange,
  onError,
  onConflict,
}: ProjectsTabProps) {
  const [projects, setProjects] = useState<Project[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);

  const [drawerOpen, setDrawerOpen] = useState(false);
  const [formInit, setFormInit] = useState<ProjectForm | null>(null);
  const [form, setForm] = useState<ProjectForm>(emptyProjectForm());
  const [coverPickerOpen, setCoverPickerOpen] = useState(false);
  const [posts, setPosts] = useState(() => getEditorialListState().items);
  const [dragProjIdx, setDragProjIdx] = useState<number | null>(null);

  async function loadProjects(signal?: AbortSignal) {
    setLoading(true);
    onError("");
    try {
      const list = await collectAdminPages(async (pageToken) => {
        const res = await portfolioReadClient.listProjects(
          { page: { pageSize: 100, pageToken }, status: ProjectStatus.UNSPECIFIED },
          { signal },
        );
        return { items: res.projects, nextPageToken: res.nextPageToken };
      });
      setProjects(list);
      onCountChange(list.length);
      setLoaded(true);
    } catch (err) {
      if (!isAbortError(err)) onError(formatAdminError(err, "加载项目橱窗失败").message);
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => subscribeEditorialList((st) => setPosts(st.items)), []);

  useEffect(() => {
    if (!visible || loaded) return;
    const ctrl = new AbortController();
    void loadProjects(ctrl.signal);
    return () => ctrl.abort();
  }, [visible, loaded]);

  useEffect(() => {
    if (reloadSignal > 0) {
      setDrawerOpen(false);
      void loadProjects();
    }
  }, [reloadSignal]);

  useEffect(() => {
    if (newSignal > 0) {
      void loadEditorialPosts().catch(() => {});
      const blank = emptyProjectForm(projects.length);
      setFormInit(null);
      setForm(blank);
      onError("");
      onConflict("");
      setDrawerOpen(true);
    }
  }, [newSignal]);

  async function openEditProject(proj: Project) {
    setLoading(true);
    onError("");
    onConflict("");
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
      onError(formatAdminError(err, "加载项目详情失败").message);
    } finally {
      setLoading(false);
    }
  }

  async function saveProject(e: Event) {
    e.preventDefault();
    if (!form.name.trim()) {
      onError("请填写项目名称");
      return;
    }
    setSaving(true);
    onError("");
    onConflict("");
    try {
      const spec = projectToProtoSpec(form);
      if (!form.id) {
        const slug = form.slug.trim() ? form.slug.trim().toLowerCase() : slugifyTitle(form.name, "prj");
        if (!isValidSlug(slug)) {
          onError("自定义标识仅支持小写字母、数字和连字符");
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
      if (info.isConflict) onConflict(info.message);
      else onError(info.message);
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
    onError("");
    try {
      const managed = await portfolioAdminClient.getManagedProject({ id: proj.id });
      await portfolioAdminClient.deleteProject({ mutation: makeMutation(managed.project?.etag || ""), id: proj.id });
      setProjects((prev) => {
        const next = prev.filter((p) => p.id !== proj.id);
        onCountChange(next.length);
        return next;
      });
      invalidatePublicCache(["portfolio:projects:"]);
      pushToast("项目已删除", "success");
    } catch (err) {
      onError(formatAdminError(err, "删除项目失败").message);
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

  if (!visible) return null;

  return (
    <>
      {projects.length > 0 ? (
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
      )}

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
    </>
  );
}
