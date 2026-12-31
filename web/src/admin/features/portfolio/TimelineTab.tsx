/**
 * 个人履历时间线子模块：顶部游客同款横向预览 + 可拖拽排序的节点编辑表单。
 */
import { useEffect, useState } from "preact/hooks";
import { pushToast } from "../../shared/bus/toast-bus.ts";
import { invalidatePublicCache } from "../../shared/lib/cache.ts";
import { deepEqual } from "../../shared/lib/field-mask.ts";
import {
  formatAdminError,
  isAbortError,
  makeMutation,
  portfolioAdminClient,
  portfolioReadClient,
} from "../../shared/lib/rpc.ts";
import { AdminIcon } from "../../shared/ui/AdminIcons.tsx";
import { TIMELINE_TONES, type TimelineFormItem } from "./model.ts";

export interface TimelineTabProps {
  visible: boolean;
  reloadSignal: number;
  onDirtyChange: (dirty: boolean) => void;
  onError: (msg: string) => void;
  onConflict: (msg: string) => void;
}

export function TimelineTab({
  visible,
  reloadSignal,
  onDirtyChange,
  onError,
  onConflict,
}: TimelineTabProps) {
  const [loaded, setLoaded] = useState(false);
  const [etag, setEtag] = useState("");
  const [init, setInit] = useState<TimelineFormItem[]>([]);
  const [form, setForm] = useState<TimelineFormItem[]>([]);
  const [dragIdx, setDragIdx] = useState<number | null>(null);
  const [saving, setSaving] = useState(false);

  const dirty = loaded && !deepEqual(init, form);

  useEffect(() => {
    onDirtyChange(dirty);
  }, [dirty, onDirtyChange]);

  async function loadTimeline(signal?: AbortSignal) {
    onError("");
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
      setEtag(res.etag);
      setInit(entries);
      setForm(entries.map((x) => ({ ...x })));
      setLoaded(true);
    } catch (err) {
      if (!isAbortError(err)) onError(formatAdminError(err, "加载履历失败").message);
    }
  }

  useEffect(() => {
    if (!visible || loaded) return;
    const ctrl = new AbortController();
    void loadTimeline(ctrl.signal);
    return () => ctrl.abort();
  }, [visible, loaded]);

  useEffect(() => {
    if (reloadSignal > 0) void loadTimeline();
  }, [reloadSignal]);

  async function saveTimeline(e: Event) {
    e.preventDefault();
    if (!dirty) return;
    setSaving(true);
    onError("");
    onConflict("");
    try {
      const res = await portfolioAdminClient.updateTimeline({
        mutation: makeMutation(etag),
        timeline: {
          entries: form.map((item) => ({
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
      setEtag(res.etag);
      setInit(updated);
      setForm(updated.map((x) => ({ ...x })));
      invalidatePublicCache(["portfolio:timeline"]);
      pushToast("个人履历已保存", "success");
    } catch (err) {
      const info = formatAdminError(err, "保存履历失败");
      if (info.isConflict) onConflict(info.message);
      else onError(info.message);
    } finally {
      setSaving(false);
    }
  }

  function reorderTimeline(fromIdx: number, toIdx: number) {
    if (fromIdx === toIdx || fromIdx < 0 || toIdx < 0) return;
    const next = [...form];
    const [moved] = next.splice(fromIdx, 1);
    next.splice(toIdx, 0, moved);
    setForm(next);
  }

  if (!visible || !loaded) return null;

  return (
    <>
      <div class="adm-tl-preview" aria-label="履历时间线实时预览">
        <div class="adm-subtle" style="margin-bottom:4px">LIVE TIMELINE // 左新右旧实时预览</div>
        {form.length > 0 ? (
          <div class="adm-tl-rail">
            {form.map((item, idx) => (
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
                setForm([
                  { period: "2026 — NOW", tag: "经历", title: "", organization: "", summary: "", tone: "current" },
                  ...form,
                ])
              }
            >
              <AdminIcon name="plus" size={14} />
              <span>新增节点</span>
            </button>
            <button type="submit" class="adm-btn is-primary" disabled={!dirty || saving} data-save-timeline>
              {saving ? "保存中…" : "保存履历"}
            </button>
          </div>
        </div>

        <div class="adm-list-box">
          {form.map((item, idx) => (
            <div
              key={idx}
              class={`adm-social-item-card${dragIdx === idx ? " is-dragging" : ""}`}
              draggable
              onDragStart={() => setDragIdx(idx)}
              onDragOver={(e) => e.preventDefault()}
              onDrop={() => {
                if (dragIdx !== null) reorderTimeline(dragIdx, idx);
                setDragIdx(null);
              }}
              onDragEnd={() => setDragIdx(null)}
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
                  onClick={() => setForm(form.filter((_, i) => i !== idx))}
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
                      const next = [...form];
                      next[idx] = { ...item, period: (e.currentTarget as HTMLInputElement).value };
                      setForm(next);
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
                      const next = [...form];
                      next[idx] = { ...item, title: (e.currentTarget as HTMLInputElement).value };
                      setForm(next);
                    }}
                  />
                </div>
                <div class="adm-field">
                  <label>组织 / 方向</label>
                  <input
                    class="adm-input"
                    value={item.organization}
                    onInput={(e) => {
                      const next = [...form];
                      next[idx] = { ...item, organization: (e.currentTarget as HTMLInputElement).value };
                      setForm(next);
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
                        const next = [...form];
                        next[idx] = { ...item, tag: (e.currentTarget as HTMLInputElement).value };
                        setForm(next);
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
                            const next = [...form];
                            next[idx] = { ...item, tone: t.id };
                            setForm(next);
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
                      const next = [...form];
                      next[idx] = { ...item, summary: (e.currentTarget as HTMLInputElement).value };
                      setForm(next);
                    }}
                  />
                </div>
              </div>
            </div>
          ))}
        </div>
      </form>
    </>
  );
}
