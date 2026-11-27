/**
 * 书桌布置（/admin/desk）—— 所见即所得工作台：
 * - 左侧实时渲染游客同款书桌组件（冰蓝便利贴、挂绳社媒板、机械翻页日历、GitHub 同步状态）；
 * - 点击任意预览卡片，右侧即刻切换至对应聚焦编辑区，改动逐字实时反映在左侧预览中；
 * - 彻底移除手填社媒唯一键（key）、ETag 与 FieldMask 工程噪音，支持社媒频道拖拽排序。
 */
import { useEffect, useRef, useState } from "preact/hooks";
import { timestampDate } from "@bufbuild/protobuf/wkt";
import type { SyncStatus } from "../../gen/closuredesk/activity/v1/admin_pb.ts";
import { ContactTarget, type SocialLink } from "../../gen/closuredesk/site/v1/site_pb.ts";
import { AdminIcon } from "../components/AdminIcons.tsx";
import { ConflictBanner } from "../components/ConflictBanner.tsx";
import { pushToast } from "../components/Toast.tsx";
import { formatLocalTime } from "../lib/base.ts";
import { invalidatePublicCache } from "../lib/cache.ts";
import { deepEqual, diffFieldMask } from "../lib/field-mask.ts";
import { registerNavigationGuard } from "../lib/router.ts";
import {
  activityAdminClient,
  formatAdminError,
  isAbortError,
  makeMutation,
  siteAdminClient,
  siteReadClient,
} from "../lib/rpc.ts";

type DeskFocus = "note" | "social" | "calendar";

const SOCIAL_ICONS = [
  { id: "github", label: "GitHub" },
  { id: "douyin", label: "抖音" },
  { id: "xiaohongshu", label: "小红书" },
  { id: "mail", label: "邮箱" },
  { id: "rss", label: "RSS" },
  { id: "link", label: "网页" },
] as const;

const SOCIAL_TONES = [
  { id: "indigo", label: "蓝紫" },
  { id: "cyan", label: "青蓝" },
  { id: "pink", label: "洋红" },
  { id: "amber", label: "琥珀" },
  { id: "violet", label: "紫罗兰" },
] as const;

const WEEKDAYS = ["周日", "周一", "周二", "周三", "周四", "周五", "周六"];

interface NoteForm {
  label: string;
  items: string[];
  footer: string;
  displayDate: string;
}

interface SocialFormItem {
  label: string;
  handle: string;
  icon: string;
  tone: string;
  targetKind: "contact" | "linkUrl" | "copyText";
  contact: ContactTarget;
  linkUrl: string;
  copyText: string;
}

interface HolidayFormItem {
  name: string;
  startDate: string;
  endDate: string;
}

function toSocialForm(link: SocialLink): SocialFormItem {
  if (link.target.case === "linkUrl") {
    return {
      label: link.label,
      handle: link.handle,
      icon: link.icon || "link",
      tone: link.tone || "indigo",
      targetKind: "linkUrl",
      contact: ContactTarget.GITHUB_PROFILE,
      linkUrl: link.target.value,
      copyText: "",
    };
  }
  if (link.target.case === "copyText") {
    return {
      label: link.label,
      handle: link.handle,
      icon: link.icon || "mail",
      tone: link.tone || "cyan",
      targetKind: "copyText",
      contact: ContactTarget.COPY_EMAIL,
      linkUrl: "",
      copyText: link.target.value,
    };
  }
  return {
    label: link.label,
    handle: link.handle,
    icon: link.icon || "github",
    tone: link.tone || "indigo",
    targetKind: "contact",
    contact: link.target.case === "contact" ? link.target.value : ContactTarget.GITHUB_PROFILE,
    linkUrl: "",
    copyText: "",
  };
}

function toProtoSocialLinks(items: SocialFormItem[]) {
  return items.map((item) => {
    const base = {
      label: item.label.trim(),
      handle: item.handle.trim(),
      icon: item.icon,
      tone: item.tone,
    };
    if (item.targetKind === "linkUrl") {
      return { ...base, target: { case: "linkUrl" as const, value: item.linkUrl.trim() } };
    }
    if (item.targetKind === "copyText") {
      return { ...base, target: { case: "copyText" as const, value: item.copyText.trim() } };
    }
    return { ...base, target: { case: "contact" as const, value: item.contact } };
  });
}

function nextHolidayPreview(holidays: HolidayFormItem[]): string {
  const now = new Date();
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const valid = holidays
    .filter((h) => h.name.trim() && /^\d{4}-\d{2}-\d{2}$/.test(h.startDate) && /^\d{4}-\d{2}-\d{2}$/.test(h.endDate))
    .sort((a, b) => a.startDate.localeCompare(b.startDate));
  for (const h of valid) {
    const [sy, sm, sd] = h.startDate.split("-").map(Number);
    const [ey, em, ed] = h.endDate.split("-").map(Number);
    const start = new Date(sy, sm - 1, sd);
    const end = new Date(ey, em - 1, ed);
    if (today >= start && today <= end) return `${h.name}假期中`;
    if (start > today) {
      const days = Math.round((start.getTime() - today.getTime()) / 86400000);
      return `距${h.name} ${days} 天`;
    }
  }
  const nextNewYear = new Date(now.getFullYear() + 1, 0, 1);
  const days = Math.max(1, Math.round((nextNewYear.getTime() - today.getTime()) / 86400000));
  return `距元旦 ${days} 天`;
}

function formatShortDate(iso: string): string {
  return /^\d{4}-\d{2}-\d{2}$/.test(iso) ? iso.slice(5) : iso;
}

export function DeskSettingsPage() {
  const [focus, setFocus] = useState<DeskFocus>("note");

  // 1. 近况便利贴
  const [noteEtag, setNoteEtag] = useState("");
  const [noteInit, setNoteInit] = useState<NoteForm | null>(null);
  const [noteForm, setNoteForm] = useState<NoteForm | null>(null);

  // 2. 社媒挂绳板（来自 Profile.socialLinks）
  const [profileEtag, setProfileEtag] = useState("");
  const [socialInit, setSocialInit] = useState<SocialFormItem[]>([]);
  const [socialForm, setSocialForm] = useState<SocialFormItem[]>([]);
  const [socialLoaded, setSocialLoaded] = useState(false);
  const [dragIdx, setDragIdx] = useState<number | null>(null);

  // 3. 假期日历
  const [calEtag, setCalEtag] = useState("");
  const [calInit, setCalInit] = useState<HolidayFormItem[]>([]);
  const [calForm, setCalForm] = useState<HolidayFormItem[]>([]);
  const [calLoaded, setCalLoaded] = useState(false);

  // 4. GitHub 同步小卡
  const [ghStatus, setGhStatus] = useState<SyncStatus | null>(null);
  const [ghBusy, setGhBusy] = useState(false);
  const pollRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [conflictMsg, setConflictMsg] = useState("");

  const noteDirty = Boolean(noteInit && noteForm && !deepEqual(noteInit, noteForm));
  const socialDirty = socialLoaded && !deepEqual(toProtoSocialLinks(socialInit), toProtoSocialLinks(socialForm));
  const calDirty = calLoaded && !deepEqual(calInit, calForm);
  const anyDirty = noteDirty || socialDirty || calDirty;

  useEffect(() => {
    return registerNavigationGuard(() => (anyDirty ? "书桌布置尚有未保存改动，确认放弃并离开吗？" : null));
  }, [anyDirty]);

  async function loadAll(signal?: AbortSignal) {
    setLoading(true);
    setError("");
    setConflictMsg("");
    try {
      const [noteRes, profileRes, calRes, ghRes] = await Promise.all([
        siteReadClient.getDeskNote({}, { signal }),
        siteReadClient.getProfile({}, { signal }),
        siteReadClient.getHolidayCalendar({}, { signal }),
        activityAdminClient.getGithubSyncStatus({}, { signal }).catch(() => null),
      ]);

      const n = noteRes.note;
      const nextNote: NoteForm = {
        label: n?.label ?? "NOW // 近况",
        items: [...(n?.items ?? [])],
        footer: n?.footer ?? "",
        displayDate: n?.displayDate ?? "",
      };
      setNoteEtag(noteRes.etag);
      setNoteInit(nextNote);
      setNoteForm({ ...nextNote, items: [...nextNote.items] });

      const links = (profileRes.profile?.socialLinks ?? []).map(toSocialForm);
      setProfileEtag(profileRes.etag);
      setSocialInit(links);
      setSocialForm(links.map((x) => ({ ...x })));
      setSocialLoaded(true);

      const holidays = (calRes.calendar?.holidays ?? []).map((h) => ({
        name: h.name,
        startDate: h.startDate,
        endDate: h.endDate,
      }));
      setCalEtag(calRes.etag);
      setCalInit(holidays);
      setCalForm(holidays.map((x) => ({ ...x })));
      setCalLoaded(true);

      if (ghRes?.status) setGhStatus(ghRes.status);
    } catch (err) {
      if (!isAbortError(err)) setError(formatAdminError(err, "加载书桌数据失败").message);
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    const ctrl = new AbortController();
    void loadAll(ctrl.signal);
    return () => ctrl.abort();
  }, []);

  useEffect(() => {
    if (pollRef.current) {
      clearTimeout(pollRef.current);
      pollRef.current = null;
    }
    if (!ghStatus?.running) return;
    const ctrl = new AbortController();
    pollRef.current = setTimeout(() => {
      activityAdminClient
        .getGithubSyncStatus({}, { signal: ctrl.signal })
        .then((res) => {
          setGhStatus(res.status ?? null);
          if (res.status && !res.status.running) invalidatePublicCache(["activity:github"]);
        })
        .catch(() => {});
    }, 3500);
    return () => {
      ctrl.abort();
      if (pollRef.current) clearTimeout(pollRef.current);
    };
  }, [ghStatus?.running, ghStatus?.lastAttemptAt]);

  async function saveNote(e: Event) {
    e.preventDefault();
    if (!noteInit || !noteForm || !noteDirty) return;
    const paths = diffFieldMask(
      noteInit as unknown as Record<string, unknown>,
      noteForm as unknown as Record<string, unknown>,
      ["items"],
    );
    if (!paths.length) return;
    setSaving(true);
    setError("");
    setConflictMsg("");
    try {
      const res = await siteAdminClient.updateDeskNote({
        mutation: makeMutation(noteEtag),
        note: {
          label: noteForm.label.trim(),
          items: noteForm.items.map((s) => s.trim()).filter(Boolean),
          footer: noteForm.footer.trim(),
          displayDate: noteForm.displayDate.trim(),
        },
        updateMask: { paths },
      });
      const updated: NoteForm = {
        label: res.note?.label ?? "",
        items: [...(res.note?.items ?? [])],
        footer: res.note?.footer ?? "",
        displayDate: res.note?.displayDate ?? "",
      };
      setNoteEtag(res.etag);
      setNoteInit(updated);
      setNoteForm({ ...updated, items: [...updated.items] });
      invalidatePublicCache(["site:desk-note"]);
      pushToast("近况便利贴已更新", "success");
    } catch (err) {
      const info = formatAdminError(err, "保存便利贴失败");
      if (info.isConflict) setConflictMsg(info.message);
      else setError(info.message);
    } finally {
      setSaving(false);
    }
  }

  async function saveSocial(e: Event) {
    e.preventDefault();
    if (!socialDirty) return;
    setSaving(true);
    setError("");
    setConflictMsg("");
    try {
      const res = await siteAdminClient.updateProfile({
        mutation: makeMutation(profileEtag),
        profile: { socialLinks: toProtoSocialLinks(socialForm) },
        updateMask: { paths: ["social_links"] },
      });
      const updated = (res.profile?.socialLinks ?? []).map(toSocialForm);
      setProfileEtag(res.etag);
      setSocialInit(updated);
      setSocialForm(updated.map((x) => ({ ...x })));
      invalidatePublicCache(["site:profile"]);
      pushToast("社媒通讯板已保存", "success");
    } catch (err) {
      const info = formatAdminError(err, "保存社媒频道失败");
      if (info.isConflict) setConflictMsg(info.message);
      else setError(info.message);
    } finally {
      setSaving(false);
    }
  }

  async function saveCalendar(e: Event) {
    e.preventDefault();
    if (!calDirty) return;
    setSaving(true);
    setError("");
    setConflictMsg("");
    try {
      const res = await siteAdminClient.updateHolidayCalendar({
        mutation: makeMutation(calEtag),
        calendar: {
          holidays: calForm.map((h) => ({
            name: h.name.trim(),
            startDate: h.startDate.trim(),
            endDate: h.endDate.trim(),
          })),
        },
      });
      const updated = (res.calendar?.holidays ?? []).map((h) => ({
        name: h.name,
        startDate: h.startDate,
        endDate: h.endDate,
      }));
      setCalEtag(res.etag);
      setCalInit(updated);
      setCalForm(updated.map((x) => ({ ...x })));
      invalidatePublicCache(["site:holidays"]);
      pushToast("假期日历已更新", "success");
    } catch (err) {
      const info = formatAdminError(err, "保存假期日历失败");
      if (info.isConflict) setConflictMsg(info.message);
      else setError(info.message);
    } finally {
      setSaving(false);
    }
  }

  async function triggerGithubSync() {
    setGhBusy(true);
    setError("");
    try {
      const res = await activityAdminClient.refreshGithubActivity({ mutation: makeMutation() });
      setGhStatus(res.status ?? null);
      invalidatePublicCache(["activity:github"]);
      pushToast("已开始刷新 GitHub 贡献热力图", "success");
    } catch (err) {
      pushToast(formatAdminError(err, "刷新 GitHub 数据失败").message, "error");
    } finally {
      setGhBusy(false);
    }
  }

  function reorderSocial(from: number, to: number) {
    if (from === to || from < 0 || to < 0) return;
    const next = [...socialForm];
    const [moved] = next.splice(from, 1);
    next.splice(to, 0, moved);
    setSocialForm(next);
  }

  const now = new Date();
  const calYm = `${now.getFullYear()}.${String(now.getMonth() + 1).padStart(2, "0")}`;
  const calDay = String(now.getDate()).padStart(2, "0");
  const calWeekday = WEEKDAYS[now.getDay()];

  return (
    <section>
      <div class="adm-page-head">
        <div>
          <h2>书桌布置</h2>
          <p>点击左侧任意书桌卡片，即可在右侧实时修改并所见即所得地预览效果。</p>
        </div>
        <div class="adm-head-actions">
          <div class="adm-segmented" role="tablist">
            <button
              type="button"
              role="tab"
              aria-selected={focus === "note"}
              class={`adm-seg-btn${focus === "note" ? " is-active" : ""}`}
              data-desk-tab="note"
              onClick={() => setFocus("note")}
            >
              <AdminIcon name="note" size={14} />
              <span>便利贴{noteDirty ? " ·" : ""}</span>
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={focus === "social"}
              class={`adm-seg-btn${focus === "social" ? " is-active" : ""}`}
              data-desk-tab="social"
              onClick={() => setFocus("social")}
            >
              <AdminIcon name="link" size={14} />
              <span>社媒板{socialDirty ? " ·" : ""}</span>
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={focus === "calendar"}
              class={`adm-seg-btn${focus === "calendar" ? " is-active" : ""}`}
              data-desk-tab="calendar"
              onClick={() => setFocus("calendar")}
            >
              <AdminIcon name="calendar" size={14} />
              <span>假期日历{calDirty ? " ·" : ""}</span>
            </button>
          </div>
        </div>
      </div>

      <ConflictBanner message={conflictMsg} onReload={() => void loadAll()} onDismiss={() => setConflictMsg("")} />
      {error && <div class="adm-alert is-danger">{error}</div>}

      {loading && !noteForm ? (
        <div class="adm-empty">正在铺开书桌画布…</div>
      ) : (
        <div class="adm-desk-studio">
          {/* 左侧：实时可视化书桌画布 */}
          <div class="adm-desk-canvas" aria-label="书桌实时预览">
            <div class="adm-desk-canvas-head">
              <span class="adm-desk-canvas-kicker">LIVE DESK // 所见即所得预览</span>
              <span class="adm-subtle">点选卡片切换编辑项</span>
            </div>

            <div class="adm-desk-canvas-grid">
              {/* 1. 社媒挂绳板预览 */}
              <button
                type="button"
                class={`adm-widget-pick${focus === "social" ? " is-selected" : ""}`}
                onClick={() => setFocus("social")}
              >
                <span class="adm-widget-badge">正在编辑</span>
                <div class="adm-live-social">
                  <div class="adm-live-social-head">
                    <span>COMMS // 0{socialForm.length}</span>
                    <span class="adm-live-social-online"><i />ONLINE</span>
                  </div>
                  <ul class="adm-live-social-list">
                    {socialForm.length > 0 ? (
                      socialForm.map((item, idx) => (
                        <li key={idx} class={`adm-live-social-row is-${item.tone || "indigo"}`}>
                          <span class="adm-live-social-ico"><AdminIcon name={item.icon || "link"} size={15} /></span>
                          <span class="adm-live-social-txt">
                            <b>{item.label || "未命名频道"}</b>
                            <em>{item.handle || item.linkUrl || item.copyText || "待补充说明"}</em>
                          </span>
                          <span class="adm-live-social-act">
                            {item.targetKind === "copyText" || (item.targetKind === "contact" && item.contact !== ContactTarget.GITHUB_PROFILE) ? "⧉" : "↗"}
                          </span>
                        </li>
                      ))
                    ) : (
                      <li class="adm-muted" style="padding:12px;text-align:center">暂无社媒频道</li>
                    )}
                  </ul>
                </div>
              </button>

              {/* 右列堆叠：便利贴 + 翻页日历 + GitHub 同步卡 */}
              <div class="adm-list-box" style="gap:14px">
                {/* 2. 近况便利贴预览 */}
                {noteForm && (
                  <button
                    type="button"
                    class={`adm-widget-pick${focus === "note" ? " is-selected" : ""}`}
                    onClick={() => setFocus("note")}
                    data-preview-sticky
                  >
                    <span class="adm-widget-badge">正在编辑</span>
                    <div class="adm-live-sticky">
                      <div class="adm-live-sticky-head">
                        <span>{noteForm.label || "NOW // 近况"}</span>
                        <time>{formatShortDate(noteForm.displayDate) || "TODAY"}</time>
                      </div>
                      <ul class="adm-live-sticky-list">
                        {noteForm.items.filter(Boolean).length > 0 ? (
                          noteForm.items.filter(Boolean).map((line, i) => <li key={i}>{line}</li>)
                        ) : (
                          <li style="opacity:0.6">写下你的近况…</li>
                        )}
                      </ul>
                      {noteForm.footer && <div class="adm-live-sticky-foot">{noteForm.footer}</div>}
                    </div>
                  </button>
                )}

                {/* 3. 翻页日历预览 */}
                <button
                  type="button"
                  class={`adm-widget-pick${focus === "calendar" ? " is-selected" : ""}`}
                  onClick={() => setFocus("calendar")}
                >
                  <span class="adm-widget-badge">正在编辑</span>
                  <div class="adm-live-cal">
                    <div class="adm-live-cal-top">
                      <span>{calYm}</span>
                      <span>假期倒计时</span>
                    </div>
                    <div class="adm-live-cal-day">
                      <strong>{calDay}</strong>
                      <span>{calWeekday}</span>
                    </div>
                    <div class="adm-live-cal-pill">
                      <i aria-hidden="true" />
                      <span>{nextHolidayPreview(calForm)}</span>
                    </div>
                  </div>
                </button>

                {/* 4. GitHub 贡献状态轻卡 */}
                <div class="adm-live-gh">
                  <div class="adm-live-gh-head">
                    <span class="adm-live-gh-title">
                      <AdminIcon name="github" size={14} />
                      <span>@{ghStatus?.login || "未绑定账号"}</span>
                    </span>
                    <button
                      type="button"
                      class="adm-btn is-xs"
                      disabled={ghBusy || Boolean(ghStatus?.running)}
                      onClick={() => void triggerGithubSync()}
                      data-refresh-github
                    >
                      <AdminIcon name="refresh" size={12} />
                      <span>{ghStatus?.running ? "同步中…" : "刷新热力图"}</span>
                    </button>
                  </div>
                  <div class="adm-live-gh-bars" aria-hidden="true">
                    {["", "l1", "l2", "l1", "l3", "l2", "l1", "l3", "l2", "l1", "l2", "l3"].map((cls, i) => (
                      <span key={i} class={cls} />
                    ))}
                  </div>
                  <div class="adm-subtle">
                    最近更新：{formatLocalTime(ghStatus?.lastSuccessAt ? timestampDate(ghStatus.lastSuccessAt) : null)}
                  </div>
                </div>
              </div>
            </div>
          </div>

          {/* 右侧：聚焦编辑面板 */}
          <div>
            {focus === "note" && noteForm && (
              <form class="adm-card" onSubmit={(e) => void saveNote(e)}>
                <div class="adm-card-head">
                  <div>
                    <h3>近况便利贴</h3>
                    <span class="adm-subtle">展示在书桌右侧的冰蓝手账便签</span>
                  </div>
                  <button type="submit" class="adm-btn is-primary" disabled={!noteDirty || saving} data-save-note>
                    {saving ? "保存中…" : "保存改动"}
                  </button>
                </div>

                <div class="adm-form-grid">
                  <div class="adm-field">
                    <label for="note-label">便签抬头</label>
                    <input
                      id="note-label"
                      class="adm-input"
                      placeholder="NOW // 近况"
                      value={noteForm.label}
                      onInput={(e) => setNoteForm({ ...noteForm, label: (e.currentTarget as HTMLInputElement).value })}
                    />
                  </div>
                  <div class="adm-field">
                    <label for="note-date">展示日期</label>
                    <input
                      id="note-date"
                      type="date"
                      class="adm-input"
                      value={noteForm.displayDate}
                      onInput={(e) => setNoteForm({ ...noteForm, displayDate: (e.currentTarget as HTMLInputElement).value })}
                    />
                  </div>

                  <div class="adm-field is-full">
                    <label>近况清单</label>
                    <div class="adm-list-box">
                      {noteForm.items.map((item, idx) => (
                        <div key={idx} class="adm-row">
                          <input
                            class="adm-input"
                            style="flex:1"
                            placeholder="最近在忙什么…"
                            value={item}
                            onInput={(e) => {
                              const next = [...noteForm.items];
                              next[idx] = (e.currentTarget as HTMLInputElement).value;
                              setNoteForm({ ...noteForm, items: next });
                            }}
                          />
                          <button
                            type="button"
                            class="adm-icon-btn is-danger"
                            aria-label="删除条目"
                            onClick={() => setNoteForm({ ...noteForm, items: noteForm.items.filter((_, i) => i !== idx) })}
                          >
                            <AdminIcon name="trash" size={14} />
                          </button>
                        </div>
                      ))}
                      <div>
                        <button
                          type="button"
                          class="adm-btn is-sm"
                          onClick={() => setNoteForm({ ...noteForm, items: [...noteForm.items, ""] })}
                        >
                          <AdminIcon name="plus" size={14} />
                          <span>加一条近况</span>
                        </button>
                      </div>
                    </div>
                  </div>

                  <div class="adm-field is-full">
                    <label for="note-footer">底部状态小字</label>
                    <input
                      id="note-footer"
                      class="adm-input"
                      placeholder="例如：ON-AIR · 摸鱼施工中"
                      value={noteForm.footer}
                      onInput={(e) => setNoteForm({ ...noteForm, footer: (e.currentTarget as HTMLInputElement).value })}
                    />
                  </div>
                </div>
              </form>
            )}

            {focus === "social" && (
              <form class="adm-card" onSubmit={(e) => void saveSocial(e)}>
                <div class="adm-card-head">
                  <div>
                    <h3>社媒与通讯频道</h3>
                    <span class="adm-subtle">可拖拽调整顺序，改色块与图标左侧同步更新</span>
                  </div>
                  <button type="submit" class="adm-btn is-primary" disabled={!socialDirty || saving} data-save-social>
                    {saving ? "保存中…" : "保存频道"}
                  </button>
                </div>

                <div class="adm-list-box">
                  {socialForm.map((link, idx) => (
                    <div
                      key={idx}
                      class={`adm-social-item-card${dragIdx === idx ? " is-dragging" : ""}`}
                      draggable
                      onDragStart={() => setDragIdx(idx)}
                      onDragOver={(e) => e.preventDefault()}
                      onDrop={() => {
                        if (dragIdx !== null) reorderSocial(dragIdx, idx);
                        setDragIdx(null);
                      }}
                      onDragEnd={() => setDragIdx(null)}
                    >
                      <div class="adm-toolbar" style="margin-bottom:10px">
                        <div class="adm-row" style="gap:6px">
                          <span class="adm-drag-handle" title="拖拽调整顺序"><AdminIcon name="drag" size={15} /></span>
                          <strong>{link.label || `频道 ${idx + 1}`}</strong>
                        </div>
                        <button
                          type="button"
                          class="adm-icon-btn is-danger"
                          aria-label="移除频道"
                          onClick={() => setSocialForm(socialForm.filter((_, i) => i !== idx))}
                        >
                          <AdminIcon name="trash" size={14} />
                        </button>
                      </div>

                      <div class="adm-form-grid">
                        <div class="adm-field">
                          <label>频道名称</label>
                          <input
                            class="adm-input"
                            placeholder="如 GitHub / 小红书"
                            value={link.label}
                            onInput={(e) => {
                              const next = [...socialForm];
                              next[idx] = { ...link, label: (e.currentTarget as HTMLInputElement).value };
                              setSocialForm(next);
                            }}
                          />
                        </div>
                        <div class="adm-field">
                          <label>副标题展示</label>
                          <input
                            class="adm-input"
                            placeholder="如 @frozenf1sh"
                            value={link.handle}
                            onInput={(e) => {
                              const next = [...socialForm];
                              next[idx] = { ...link, handle: (e.currentTarget as HTMLInputElement).value };
                              setSocialForm(next);
                            }}
                          />
                        </div>

                        <div class="adm-field is-full">
                          <label>点击后的动作</label>
                          <div class="adm-row">
                            <select
                              class="adm-select"
                              style="max-width:170px"
                              value={link.targetKind}
                              onChange={(e) => {
                                const next = [...socialForm];
                                next[idx] = {
                                  ...link,
                                  targetKind: (e.currentTarget as HTMLSelectElement).value as SocialFormItem["targetKind"],
                                };
                                setSocialForm(next);
                              }}
                            >
                              <option value="linkUrl">打开网页链接</option>
                              <option value="copyText">点击复制文本</option>
                              <option value="contact">自动关联站点信息</option>
                            </select>

                            {link.targetKind === "linkUrl" ? (
                              <input
                                class="adm-input"
                                style="flex:1"
                                placeholder="https://..."
                                value={link.linkUrl}
                                onInput={(e) => {
                                  const next = [...socialForm];
                                  next[idx] = { ...link, linkUrl: (e.currentTarget as HTMLInputElement).value };
                                  setSocialForm(next);
                                }}
                              />
                            ) : link.targetKind === "copyText" ? (
                              <input
                                class="adm-input"
                                style="flex:1"
                                placeholder="访客点击后复制的内容"
                                value={link.copyText}
                                onInput={(e) => {
                                  const next = [...socialForm];
                                  next[idx] = { ...link, copyText: (e.currentTarget as HTMLInputElement).value };
                                  setSocialForm(next);
                                }}
                              />
                            ) : (
                              <select
                                class="adm-select"
                                style="flex:1"
                                value={String(link.contact)}
                                onChange={(e) => {
                                  const next = [...socialForm];
                                  next[idx] = { ...link, contact: Number((e.currentTarget as HTMLSelectElement).value) as ContactTarget };
                                  setSocialForm(next);
                                }}
                              >
                                <option value={String(ContactTarget.GITHUB_PROFILE)}>站主 GitHub 主页</option>
                                <option value={String(ContactTarget.COPY_EMAIL)}>一键复制公开邮箱</option>
                                <option value={String(ContactTarget.COPY_FEED_URL)}>一键复制 RSS 订阅地址</option>
                              </select>
                            )}
                          </div>
                        </div>

                        <div class="adm-field">
                          <label>图标</label>
                          <div class="adm-icon-picker">
                            {SOCIAL_ICONS.map((ic) => (
                              <button
                                key={ic.id}
                                type="button"
                                class={`adm-icon-opt${link.icon === ic.id ? " is-active" : ""}`}
                                title={ic.label}
                                onClick={() => {
                                  const next = [...socialForm];
                                  next[idx] = { ...link, icon: ic.id };
                                  setSocialForm(next);
                                }}
                              >
                                <AdminIcon name={ic.id} size={15} />
                              </button>
                            ))}
                          </div>
                        </div>

                        <div class="adm-field">
                          <label>色调</label>
                          <div class="adm-swatch-row" style="padding-top:4px">
                            {SOCIAL_TONES.map((tn) => (
                              <button
                                key={tn.id}
                                type="button"
                                class={`adm-swatch is-${tn.id}${link.tone === tn.id ? " is-active" : ""}`}
                                title={tn.label}
                                aria-label={tn.label}
                                onClick={() => {
                                  const next = [...socialForm];
                                  next[idx] = { ...link, tone: tn.id };
                                  setSocialForm(next);
                                }}
                              />
                            ))}
                          </div>
                        </div>
                      </div>
                    </div>
                  ))}

                  <div>
                    <button
                      type="button"
                      class="adm-btn is-sm"
                      onClick={() =>
                        setSocialForm([
                          ...socialForm,
                          {
                            label: "新频道",
                            handle: "@handle",
                            icon: "link",
                            tone: "indigo",
                            targetKind: "linkUrl",
                            contact: ContactTarget.GITHUB_PROFILE,
                            linkUrl: "https://",
                            copyText: "",
                          },
                        ])
                      }
                    >
                      <AdminIcon name="plus" size={14} />
                      <span>添加社媒频道</span>
                    </button>
                  </div>
                </div>
              </form>
            )}

            {focus === "calendar" && (
              <form class="adm-card" onSubmit={(e) => void saveCalendar(e)}>
                <div class="adm-card-head">
                  <div>
                    <h3>假期倒计时表</h3>
                    <span class="adm-subtle">桌面翻页日历会自动推算最近的假期天数</span>
                  </div>
                  <div class="adm-row">
                    <button
                      type="button"
                      class="adm-btn is-sm"
                      onClick={() => setCalForm([...calForm, { name: "", startDate: "", endDate: "" }])}
                    >
                      <AdminIcon name="plus" size={14} />
                      <span>新增假期</span>
                    </button>
                    <button type="submit" class="adm-btn is-primary" disabled={!calDirty || saving} data-save-calendar>
                      {saving ? "保存中…" : "保存日历"}
                    </button>
                  </div>
                </div>

                <table class="adm-table">
                  <thead>
                    <tr>
                      <th>假期名称</th>
                      <th>开始日期</th>
                      <th>结束日期</th>
                      <th style="width:44px" />
                    </tr>
                  </thead>
                  <tbody>
                    {calForm.map((h, idx) => (
                      <tr key={idx}>
                        <td>
                          <input
                            class="adm-input"
                            placeholder="如 春节"
                            value={h.name}
                            onInput={(e) => {
                              const next = [...calForm];
                              next[idx] = { ...h, name: (e.currentTarget as HTMLInputElement).value };
                              setCalForm(next);
                            }}
                          />
                        </td>
                        <td>
                          <input
                            type="date"
                            class="adm-input"
                            value={h.startDate}
                            onInput={(e) => {
                              const next = [...calForm];
                              next[idx] = { ...h, startDate: (e.currentTarget as HTMLInputElement).value };
                              setCalForm(next);
                            }}
                          />
                        </td>
                        <td>
                          <input
                            type="date"
                            class="adm-input"
                            value={h.endDate}
                            onInput={(e) => {
                              const next = [...calForm];
                              next[idx] = { ...h, endDate: (e.currentTarget as HTMLInputElement).value };
                              setCalForm(next);
                            }}
                          />
                        </td>
                        <td>
                          <button
                            type="button"
                            class="adm-icon-btn is-danger"
                            aria-label="删除假期"
                            onClick={() => setCalForm(calForm.filter((_, i) => i !== idx))}
                          >
                            <AdminIcon name="trash" size={14} />
                          </button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </form>
            )}
          </div>
        </div>
      )}
    </section>
  );
}
