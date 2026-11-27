/**
 * 书桌高频日常维护工作区（/admin/desk）：
 * - 按 Tab 惰性加载（近况便利贴 / 站点资料与社媒 / 假期日历 / GitHub 贡献同步）；
 * - 切回已加载 Tab 直接复用内存状态，写操作后原地回写响应与新 ETag，零冗余重拉；
 * - 严格按 diffFieldMask 提交脏字段，并定向失效同源访客端对应缓存。
 */
import { useEffect, useRef, useState } from "preact/hooks";
import { timestampDate } from "@bufbuild/protobuf/wkt";
import type { SyncStatus } from "../../gen/closuredesk/activity/v1/admin_pb.ts";
import { ContactTarget, type SocialLink } from "../../gen/closuredesk/site/v1/site_pb.ts";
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

type DeskTab = "note" | "profile" | "calendar" | "github";

const SOCIAL_ICONS = ["github", "douyin", "xiaohongshu", "mail", "rss", "link"] as const;
const SOCIAL_TONES = ["indigo", "cyan", "pink", "amber", "violet"] as const;

interface NoteForm {
  label: string;
  items: string[];
  footer: string;
  displayDate: string;
}

interface SocialFormItem {
  key: string;
  label: string;
  handle: string;
  icon: string;
  tone: string;
  targetKind: "contact" | "linkUrl" | "copyText";
  contact: ContactTarget;
  linkUrl: string;
  copyText: string;
}

interface ProfileForm {
  siteName: string;
  displayName: string;
  username: string;
  about: string;
  email: string;
  githubLogin: string;
  interests: string[];
  podRole: string;
  podStatus: string;
  socialLinks: SocialFormItem[];
}

interface HolidayFormItem {
  name: string;
  startDate: string;
  endDate: string;
}

function toSocialForm(link: SocialLink): SocialFormItem {
  if (link.target.case === "linkUrl") {
    return {
      key: link.key,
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
      key: link.key,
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
    key: link.key,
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
      key: item.key.trim(),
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

function normalizeNoteForMask(form: NoteForm): Record<string, unknown> {
  return {
    label: form.label,
    items: form.items,
    footer: form.footer,
    displayDate: form.displayDate,
  };
}

function normalizeProfileForMask(form: ProfileForm): Record<string, unknown> {
  return {
    siteName: form.siteName,
    displayName: form.displayName,
    username: form.username,
    about: form.about,
    email: form.email,
    githubLogin: form.githubLogin,
    interests: form.interests,
    podRole: form.podRole,
    podStatus: form.podStatus,
    socialLinks: toProtoSocialLinks(form.socialLinks),
  };
}

export function DeskSettingsPage() {
  const [tab, setTab] = useState<DeskTab>("note");

  // 1. 近况便利贴状态
  const [noteLoaded, setNoteLoaded] = useState(false);
  const [noteEtag, setNoteEtag] = useState("");
  const [noteInit, setNoteInit] = useState<NoteForm | null>(null);
  const [noteForm, setNoteForm] = useState<NoteForm | null>(null);

  // 2. 站点资料状态
  const [profileLoaded, setProfileLoaded] = useState(false);
  const [profileEtag, setProfileEtag] = useState("");
  const [profileInit, setProfileInit] = useState<ProfileForm | null>(null);
  const [profileForm, setProfileForm] = useState<ProfileForm | null>(null);
  const [interestsText, setInterestsText] = useState("");

  // 3. 假期日历状态
  const [calLoaded, setCalLoaded] = useState(false);
  const [calEtag, setCalEtag] = useState("");
  const [calInit, setCalInit] = useState<HolidayFormItem[]>([]);
  const [calForm, setCalForm] = useState<HolidayFormItem[]>([]);

  // 4. GitHub 同步状态
  const [ghLoaded, setGhLoaded] = useState(false);
  const [ghStatus, setGhStatus] = useState<SyncStatus | null>(null);
  const pollTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const [loadingTab, setLoadingTab] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [conflictMsg, setConflictMsg] = useState("");

  const noteDirty = Boolean(noteInit && noteForm && !deepEqual(normalizeNoteForMask(noteInit), normalizeNoteForMask(noteForm)));
  const profileDirty = Boolean(
    profileInit && profileForm && !deepEqual(normalizeProfileForMask(profileInit), normalizeProfileForMask(profileForm)),
  );
  const calDirty = calLoaded && !deepEqual(calInit, calForm);
  const anyDirty = noteDirty || profileDirty || calDirty;

  useEffect(() => {
    return registerNavigationGuard(() => (anyDirty ? "书桌设置尚有未保存改动，确认离开吗？" : null));
  }, [anyDirty]);

  async function loadNote(signal?: AbortSignal) {
    setLoadingTab(true);
    setError("");
    setConflictMsg("");
    try {
      const res = await siteReadClient.getDeskNote({}, { signal });
      const n = res.note;
      const form: NoteForm = {
        label: n?.label ?? "NOW // 近况",
        items: [...(n?.items ?? [])],
        footer: n?.footer ?? "",
        displayDate: n?.displayDate ?? "",
      };
      setNoteEtag(res.etag);
      setNoteInit(form);
      setNoteForm({ ...form, items: [...form.items] });
      setNoteLoaded(true);
    } catch (err) {
      if (!isAbortError(err)) setError(formatAdminError(err, "加载近况便利贴失败").message);
    } finally {
      setLoadingTab(false);
    }
  }

  async function loadProfile(signal?: AbortSignal) {
    setLoadingTab(true);
    setError("");
    setConflictMsg("");
    try {
      const res = await siteReadClient.getProfile({}, { signal });
      const p = res.profile;
      const form: ProfileForm = {
        siteName: p?.siteName ?? "",
        displayName: p?.displayName ?? "",
        username: p?.username ?? "",
        about: p?.about ?? "",
        email: p?.email ?? "",
        githubLogin: p?.githubLogin ?? "",
        interests: [...(p?.interests ?? [])],
        podRole: p?.podRole ?? "",
        podStatus: p?.podStatus ?? "",
        socialLinks: (p?.socialLinks ?? []).map(toSocialForm),
      };
      setProfileEtag(res.etag);
      setProfileInit(form);
      setProfileForm({ ...form, interests: [...form.interests], socialLinks: form.socialLinks.map((x) => ({ ...x })) });
      setInterestsText(form.interests.join(", "));
      setProfileLoaded(true);
    } catch (err) {
      if (!isAbortError(err)) setError(formatAdminError(err, "加载站点资料失败").message);
    } finally {
      setLoadingTab(false);
    }
  }

  async function loadCalendar(signal?: AbortSignal) {
    setLoadingTab(true);
    setError("");
    setConflictMsg("");
    try {
      const res = await siteReadClient.getHolidayCalendar({}, { signal });
      const list: HolidayFormItem[] = (res.calendar?.holidays ?? []).map((h) => ({
        name: h.name,
        startDate: h.startDate,
        endDate: h.endDate,
      }));
      setCalEtag(res.etag);
      setCalInit(list);
      setCalForm(list.map((x) => ({ ...x })));
      setCalLoaded(true);
    } catch (err) {
      if (!isAbortError(err)) setError(formatAdminError(err, "加载假期日历失败").message);
    } finally {
      setLoadingTab(false);
    }
  }

  async function loadGithubStatus(signal?: AbortSignal) {
    setLoadingTab(true);
    setError("");
    try {
      const res = await activityAdminClient.getGithubSyncStatus({}, { signal });
      setGhStatus(res.status ?? null);
      setGhLoaded(true);
    } catch (err) {
      if (!isAbortError(err)) setError(formatAdminError(err, "读取 GitHub 同步状态失败").message);
    } finally {
      setLoadingTab(false);
    }
  }

  // 惰性按 Tab 加载：仅首次进入各 Tab 时发起一次 RPC，切换回已加载 Tab 不重复请求。
  useEffect(() => {
    const ctrl = new AbortController();
    setError("");
    setConflictMsg("");
    if (tab === "note" && !noteLoaded) void loadNote(ctrl.signal);
    else if (tab === "profile" && !profileLoaded) void loadProfile(ctrl.signal);
    else if (tab === "calendar" && !calLoaded) void loadCalendar(ctrl.signal);
    else if (tab === "github" && !ghLoaded) void loadGithubStatus(ctrl.signal);
    return () => ctrl.abort();
  }, [tab, noteLoaded, profileLoaded, calLoaded, ghLoaded]);

  // 仅在 GitHub 同步 running=true 且停留在当前 Tab 时按退避周期轮询，结束后立即停止。
  useEffect(() => {
    if (pollTimerRef.current) {
      clearTimeout(pollTimerRef.current);
      pollTimerRef.current = null;
    }
    if (tab !== "github" || !ghStatus?.running) return;
    const ctrl = new AbortController();
    pollTimerRef.current = setTimeout(() => {
      activityAdminClient
        .getGithubSyncStatus({}, { signal: ctrl.signal })
        .then((res) => {
          setGhStatus(res.status ?? null);
          if (res.status && !res.status.running) {
            invalidatePublicCache(["activity:github"]);
          }
        })
        .catch(() => {});
    }, 3500);
    return () => {
      ctrl.abort();
      if (pollTimerRef.current) clearTimeout(pollTimerRef.current);
    };
  }, [tab, ghStatus?.running, ghStatus?.lastAttemptAt]);

  async function saveNote(e: Event) {
    e.preventDefault();
    if (!noteInit || !noteForm || !noteDirty) return;
    const paths = diffFieldMask(normalizeNoteForMask(noteInit), normalizeNoteForMask(noteForm), ["items"]);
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
      const info = formatAdminError(err, "保存近况失败");
      if (info.isConflict) setConflictMsg(info.message);
      else setError(info.message);
    } finally {
      setSaving(false);
    }
  }

  async function saveProfile(e: Event) {
    e.preventDefault();
    if (!profileInit || !profileForm || !profileDirty) return;
    const paths = diffFieldMask(
      normalizeProfileForMask(profileInit),
      normalizeProfileForMask(profileForm),
      ["interests", "social_links"],
    );
    if (!paths.length) return;
    setSaving(true);
    setError("");
    setConflictMsg("");
    try {
      const res = await siteAdminClient.updateProfile({
        mutation: makeMutation(profileEtag),
        profile: {
          siteName: profileForm.siteName.trim(),
          displayName: profileForm.displayName.trim(),
          username: profileForm.username.trim(),
          about: profileForm.about.trim(),
          email: profileForm.email.trim(),
          githubLogin: profileForm.githubLogin.trim(),
          interests: profileForm.interests,
          podRole: profileForm.podRole.trim(),
          podStatus: profileForm.podStatus.trim(),
          socialLinks: toProtoSocialLinks(profileForm.socialLinks),
        },
        updateMask: { paths },
      });
      const p = res.profile;
      const updated: ProfileForm = {
        siteName: p?.siteName ?? "",
        displayName: p?.displayName ?? "",
        username: p?.username ?? "",
        about: p?.about ?? "",
        email: p?.email ?? "",
        githubLogin: p?.githubLogin ?? "",
        interests: [...(p?.interests ?? [])],
        podRole: p?.podRole ?? "",
        podStatus: p?.podStatus ?? "",
        socialLinks: (p?.socialLinks ?? []).map(toSocialForm),
      };
      setProfileEtag(res.etag);
      setProfileInit(updated);
      setProfileForm({
        ...updated,
        interests: [...updated.interests],
        socialLinks: updated.socialLinks.map((x) => ({ ...x })),
      });
      setInterestsText(updated.interests.join(", "));
      invalidatePublicCache(["site:profile"]);
      pushToast("站点资料已保存", "success");
    } catch (err) {
      const info = formatAdminError(err, "保存站点资料失败");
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
      const list = (res.calendar?.holidays ?? []).map((h) => ({
        name: h.name,
        startDate: h.startDate,
        endDate: h.endDate,
      }));
      setCalEtag(res.etag);
      setCalInit(list);
      setCalForm(list.map((x) => ({ ...x })));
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
    setSaving(true);
    setError("");
    try {
      const res = await activityAdminClient.refreshGithubActivity({ mutation: makeMutation() });
      setGhStatus(res.status ?? null);
      invalidatePublicCache(["activity:github"]);
      pushToast("已提交 GitHub 贡献快照刷新任务", "success");
    } catch (err) {
      setError(formatAdminError(err, "触发 GitHub 同步失败").message);
    } finally {
      setSaving(false);
    }
  }

  function reloadCurrentTab() {
    if (tab === "note") void loadNote();
    else if (tab === "profile") void loadProfile();
    else if (tab === "calendar") void loadCalendar();
    else void loadGithubStatus();
  }

  return (
    <section>
      <div class="adm-page-head">
        <div>
          <h2>书桌与站点资料</h2>
          <p>按分页按需拉取，表单仅提交变动字段的 FieldMask，保存后自动刷新主站缓存。</p>
        </div>
        <button type="button" class="adm-btn" disabled={loadingTab} onClick={reloadCurrentTab}>
          {loadingTab ? "加载中…" : "重新同步当前页"}
        </button>
      </div>

      <div class="adm-tabs" role="tablist">
        {([
          ["note", "近况便利贴", noteDirty],
          ["profile", "站点资料与社媒", profileDirty],
          ["calendar", "假期日历", calDirty],
          ["github", "GitHub 同步", false],
        ] as const).map(([key, label, dirty]) => (
          <button
            key={key}
            type="button"
            role="tab"
            aria-selected={tab === key}
            class={`adm-tab${tab === key ? " is-active" : ""}`}
            data-desk-tab={key}
            onClick={() => setTab(key)}
          >
            {label}
            {dirty ? " *" : ""}
          </button>
        ))}
      </div>

      <ConflictBanner message={conflictMsg} onReload={reloadCurrentTab} onDismiss={() => setConflictMsg("")} />
      {error && <div class="adm-alert is-danger">{error}</div>}

      {tab === "note" && noteForm && (
        <form class="adm-card" onSubmit={(e) => void saveNote(e)}>
          <div class="adm-card-title">
            <span>近况便利贴（ETag v{noteEtag}）</span>
            <button type="submit" class="adm-btn is-primary" disabled={!noteDirty || saving} data-save-note>
              {saving ? "保存中…" : "保存近况"}
            </button>
          </div>
          <div class="adm-form-grid">
            <div class="adm-field">
              <label for="note-label">便签标题</label>
              <input
                id="note-label"
                class="adm-input"
                value={noteForm.label}
                onInput={(e) => setNoteForm({ ...noteForm, label: (e.currentTarget as HTMLInputElement).value })}
              />
            </div>
            <div class="adm-field">
              <label for="note-date">展示日期（YYYY-MM-DD）</label>
              <input
                id="note-date"
                type="date"
                class="adm-input"
                value={noteForm.displayDate}
                onInput={(e) => setNoteForm({ ...noteForm, displayDate: (e.currentTarget as HTMLInputElement).value })}
              />
            </div>
            <div class="adm-field is-full">
              <label for="note-footer">底部角标文案</label>
              <input
                id="note-footer"
                class="adm-input"
                value={noteForm.footer}
                onInput={(e) => setNoteForm({ ...noteForm, footer: (e.currentTarget as HTMLInputElement).value })}
              />
            </div>
            <div class="adm-field is-full">
              <label>近况条目（按顺序展示在书桌便利贴）</label>
              <div class="adm-list-box">
                {noteForm.items.map((item, idx) => (
                  <div key={idx} class="adm-row">
                    <input
                      class="adm-input"
                      style="flex:1"
                      value={item}
                      onInput={(e) => {
                        const next = [...noteForm.items];
                        next[idx] = (e.currentTarget as HTMLInputElement).value;
                        setNoteForm({ ...noteForm, items: next });
                      }}
                    />
                    <button
                      type="button"
                      class="adm-btn is-sm is-danger"
                      onClick={() => setNoteForm({ ...noteForm, items: noteForm.items.filter((_, i) => i !== idx) })}
                    >
                      删除
                    </button>
                  </div>
                ))}
                <div>
                  <button
                    type="button"
                    class="adm-btn is-sm"
                    onClick={() => setNoteForm({ ...noteForm, items: [...noteForm.items, ""] })}
                  >
                    + 新增一条近况
                  </button>
                </div>
              </div>
            </div>
          </div>
        </form>
      )}

      {tab === "profile" && profileForm && (
        <form class="adm-card" onSubmit={(e) => void saveProfile(e)}>
          <div class="adm-card-title">
            <span>站主公开资料（ETag v{profileEtag}）</span>
            <button type="submit" class="adm-btn is-primary" disabled={!profileDirty || saving} data-save-profile>
              {saving ? "保存资料" : "保存资料"}
            </button>
          </div>
          <div class="adm-form-grid">
            <div class="adm-field">
              <label for="pf-site-name">站点名称</label>
              <input
                id="pf-site-name"
                class="adm-input"
                value={profileForm.siteName}
                onInput={(e) => setProfileForm({ ...profileForm, siteName: (e.currentTarget as HTMLInputElement).value })}
              />
            </div>
            <div class="adm-field">
              <label for="pf-display-name">站主称呼</label>
              <input
                id="pf-display-name"
                class="adm-input"
                value={profileForm.displayName}
                onInput={(e) => setProfileForm({ ...profileForm, displayName: (e.currentTarget as HTMLInputElement).value })}
              />
            </div>
            <div class="adm-field">
              <label for="pf-username">终端用户名</label>
              <input
                id="pf-username"
                class="adm-input"
                value={profileForm.username}
                onInput={(e) => setProfileForm({ ...profileForm, username: (e.currentTarget as HTMLInputElement).value })}
              />
            </div>
            <div class="adm-field">
              <label for="pf-github">GitHub 用户名</label>
              <input
                id="pf-github"
                class="adm-input"
                value={profileForm.githubLogin}
                onInput={(e) => setProfileForm({ ...profileForm, githubLogin: (e.currentTarget as HTMLInputElement).value })}
              />
            </div>
            <div class="adm-field">
              <label for="pf-email">公开邮箱</label>
              <input
                id="pf-email"
                type="email"
                class="adm-input"
                value={profileForm.email}
                onInput={(e) => setProfileForm({ ...profileForm, email: (e.currentTarget as HTMLInputElement).value })}
              />
            </div>
            <div class="adm-field">
              <label for="pf-interests">兴趣标签（逗号分隔，用于 /interests.json）</label>
              <input
                id="pf-interests"
                class="adm-input"
                value={interestsText}
                onInput={(e) => {
                  const raw = (e.currentTarget as HTMLInputElement).value;
                  setInterestsText(raw);
                  const parsed = raw.split(/[,，]/).map((s) => s.trim()).filter(Boolean);
                  setProfileForm({ ...profileForm, interests: parsed });
                }}
              />
            </div>
            <div class="adm-field">
              <label for="pf-pod-role">模拟 Pod 角色（kubectl labels.role）</label>
              <input
                id="pf-pod-role"
                class="adm-input"
                value={profileForm.podRole}
                onInput={(e) => setProfileForm({ ...profileForm, podRole: (e.currentTarget as HTMLInputElement).value })}
              />
            </div>
            <div class="adm-field">
              <label for="pf-pod-status">模拟 Pod 状态</label>
              <input
                id="pf-pod-status"
                class="adm-input"
                value={profileForm.podStatus}
                onInput={(e) => setProfileForm({ ...profileForm, podStatus: (e.currentTarget as HTMLInputElement).value })}
              />
            </div>
            <div class="adm-field is-full">
              <label for="pf-about">个人简介</label>
              <textarea
                id="pf-about"
                class="adm-textarea"
                value={profileForm.about}
                onInput={(e) => setProfileForm({ ...profileForm, about: (e.currentTarget as HTMLTextAreaElement).value })}
              />
            </div>
            <div class="adm-field is-full">
              <label>社媒与通讯频道列表</label>
              <div class="adm-list-box">
                {profileForm.socialLinks.map((link, idx) => (
                  <div key={idx} class="adm-card" style="padding:12px;box-shadow:none">
                    <div class="adm-form-grid">
                      <div class="adm-field">
                        <label>唯一键（slug）</label>
                        <input
                          class="adm-input"
                          value={link.key}
                          onInput={(e) => {
                            const next = [...profileForm.socialLinks];
                            next[idx] = { ...link, key: (e.currentTarget as HTMLInputElement).value };
                            setProfileForm({ ...profileForm, socialLinks: next });
                          }}
                        />
                      </div>
                      <div class="adm-field">
                        <label>展示名称</label>
                        <input
                          class="adm-input"
                          value={link.label}
                          onInput={(e) => {
                            const next = [...profileForm.socialLinks];
                            next[idx] = { ...link, label: (e.currentTarget as HTMLInputElement).value };
                            setProfileForm({ ...profileForm, socialLinks: next });
                          }}
                        />
                      </div>
                      <div class="adm-field">
                        <label>副标题 / Handle</label>
                        <input
                          class="adm-input"
                          value={link.handle}
                          onInput={(e) => {
                            const next = [...profileForm.socialLinks];
                            next[idx] = { ...link, handle: (e.currentTarget as HTMLInputElement).value };
                            setProfileForm({ ...profileForm, socialLinks: next });
                          }}
                        />
                      </div>
                      <div class="adm-field">
                        <label>图标 / 色调</label>
                        <div class="adm-row">
                          <select
                            class="adm-select"
                            style="flex:1"
                            value={link.icon}
                            onChange={(e) => {
                              const next = [...profileForm.socialLinks];
                              next[idx] = { ...link, icon: (e.currentTarget as HTMLSelectElement).value };
                              setProfileForm({ ...profileForm, socialLinks: next });
                            }}
                          >
                            {SOCIAL_ICONS.map((ic) => <option key={ic} value={ic}>{ic}</option>)}
                          </select>
                          <select
                            class="adm-select"
                            style="flex:1"
                            value={link.tone}
                            onChange={(e) => {
                              const next = [...profileForm.socialLinks];
                              next[idx] = { ...link, tone: (e.currentTarget as HTMLSelectElement).value };
                              setProfileForm({ ...profileForm, socialLinks: next });
                            }}
                          >
                            {SOCIAL_TONES.map((tn) => <option key={tn} value={tn}>{tn}</option>)}
                          </select>
                        </div>
                      </div>
                      <div class="adm-field">
                        <label>目标类型</label>
                        <select
                          class="adm-select"
                          value={link.targetKind}
                          onChange={(e) => {
                            const next = [...profileForm.socialLinks];
                            next[idx] = { ...link, targetKind: (e.currentTarget as HTMLSelectElement).value as SocialFormItem["targetKind"] };
                            setProfileForm({ ...profileForm, socialLinks: next });
                          }}
                        >
                          <option value="contact">内置动态目标（GitHub / 邮箱 / RSS）</option>
                          <option value="linkUrl">外部链接 URL</option>
                          <option value="copyText">点击复制文本</option>
                        </select>
                      </div>
                      <div class="adm-field">
                        <label>目标值</label>
                        {link.targetKind === "contact" ? (
                          <select
                            class="adm-select"
                            value={String(link.contact)}
                            onChange={(e) => {
                              const next = [...profileForm.socialLinks];
                              next[idx] = { ...link, contact: Number((e.currentTarget as HTMLSelectElement).value) as ContactTarget };
                              setProfileForm({ ...profileForm, socialLinks: next });
                            }}
                          >
                            <option value={String(ContactTarget.GITHUB_PROFILE)}>GitHub 主页</option>
                            <option value={String(ContactTarget.COPY_EMAIL)}>复制站主邮箱</option>
                            <option value={String(ContactTarget.COPY_FEED_URL)}>复制 RSS 订阅地址</option>
                          </select>
                        ) : link.targetKind === "linkUrl" ? (
                          <input
                            class="adm-input"
                            placeholder="https://..."
                            value={link.linkUrl}
                            onInput={(e) => {
                              const next = [...profileForm.socialLinks];
                              next[idx] = { ...link, linkUrl: (e.currentTarget as HTMLInputElement).value };
                              setProfileForm({ ...profileForm, socialLinks: next });
                            }}
                          />
                        ) : (
                          <input
                            class="adm-input"
                            placeholder="点击后复制的内容"
                            value={link.copyText}
                            onInput={(e) => {
                              const next = [...profileForm.socialLinks];
                              next[idx] = { ...link, copyText: (e.currentTarget as HTMLInputElement).value };
                              setProfileForm({ ...profileForm, socialLinks: next });
                            }}
                          />
                        )}
                      </div>
                    </div>
                    <div class="adm-row" style="margin-top:10px;justify-content:flex-end">
                      <button
                        type="button"
                        class="adm-btn is-sm is-danger"
                        onClick={() =>
                          setProfileForm({
                            ...profileForm,
                            socialLinks: profileForm.socialLinks.filter((_, i) => i !== idx),
                          })
                        }
                      >
                        移除频道
                      </button>
                    </div>
                  </div>
                ))}
                <div>
                  <button
                    type="button"
                    class="adm-btn is-sm"
                    onClick={() =>
                      setProfileForm({
                        ...profileForm,
                        socialLinks: [
                          ...profileForm.socialLinks,
                          {
                            key: `link-${profileForm.socialLinks.length + 1}`,
                            label: "新频道",
                            handle: "@handle",
                            icon: "link",
                            tone: "indigo",
                            targetKind: "linkUrl",
                            contact: ContactTarget.GITHUB_PROFILE,
                            linkUrl: "https://",
                            copyText: "",
                          },
                        ],
                      })
                    }
                  >
                    + 新增社媒频道
                  </button>
                </div>
              </div>
            </div>
          </div>
        </form>
      )}

      {tab === "calendar" && calLoaded && (
        <form class="adm-card" onSubmit={(e) => void saveCalendar(e)}>
          <div class="adm-card-title">
            <span>法定/自定义假期倒计时清单（ETag v{calEtag}）</span>
            <div class="adm-row">
              <button
                type="button"
                class="adm-btn is-sm"
                onClick={() => setCalForm([...calForm, { name: "", startDate: "", endDate: "" }])}
              >
                + 新增假期
              </button>
              <button type="submit" class="adm-btn is-primary" disabled={!calDirty || saving} data-save-calendar>
                {saving ? "保存中…" : "保存假期日历"}
              </button>
            </div>
          </div>
          <p class="adm-muted" style="margin-top:0">
            各假期日期区间需满足开始日期 ≤ 结束日期，且彼此不得重叠。
          </p>
          <table class="adm-table">
            <thead>
              <tr>
                <th>假期名称</th>
                <th>开始日期</th>
                <th>结束日期</th>
                <th style="text-align:right">操作</th>
              </tr>
            </thead>
            <tbody>
              {calForm.map((h, idx) => (
                <tr key={idx}>
                  <td>
                    <input
                      class="adm-input"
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
                  <td style="text-align:right">
                    <button
                      type="button"
                      class="adm-btn is-sm is-danger"
                      onClick={() => setCalForm(calForm.filter((_, i) => i !== idx))}
                    >
                      删除
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </form>
      )}

      {tab === "github" && (
        <div class="adm-card">
          <div class="adm-card-title">
            <span>GitHub 贡献热力图同步运维</span>
            <button
              type="button"
              class="adm-btn is-primary"
              disabled={saving || Boolean(ghStatus?.running)}
              onClick={() => void triggerGithubSync()}
              data-refresh-github
            >
              {ghStatus?.running ? "同步执行中…" : "立即排队刷新"}
            </button>
          </div>
          {!ghLoaded ? (
            <p class="adm-empty">正在读取同步状态…</p>
          ) : (
            <div class="adm-form-grid">
              <div class="adm-field">
                <label>目标 GitHub 账号</label>
                <div><strong>{ghStatus?.login || "未配置（请在站点资料填写 GitHub 用户名）"}</strong></div>
              </div>
              <div class="adm-field">
                <label>当前状态</label>
                <div>
                  <span class={`adm-pill ${ghStatus?.running ? "is-warning" : ghStatus?.lastErrorCode ? "is-danger" : "is-success"}`}>
                    {ghStatus?.running ? "同步进行中" : ghStatus?.lastErrorCode ? `异常：${ghStatus.lastErrorCode}` : "空闲就绪"}
                  </span>
                </div>
              </div>
              <div class="adm-field">
                <label>最近一次成功同步</label>
                <div>{formatLocalTime(ghStatus?.lastSuccessAt ? timestampDate(ghStatus.lastSuccessAt) : null)}</div>
              </div>
              <div class="adm-field">
                <label>最近一次尝试 / 下次计划</label>
                <div>
                  {formatLocalTime(ghStatus?.lastAttemptAt ? timestampDate(ghStatus.lastAttemptAt) : null)}
                  {" · 下次 "}
                  {formatLocalTime(ghStatus?.nextAttemptAt ? timestampDate(ghStatus.nextAttemptAt) : null)}
                </div>
              </div>
            </div>
          )}
        </div>
      )}
    </section>
  );
}
