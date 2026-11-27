/**
 * 站点与维护（/admin/settings）：
 * 收纳低频的站点基础信息、终端彩蛋（配迷你实时终端预览）、GitHub 同步与 R2 存储清理，
 * 让高频创作区保持清爽专注。
 */
import { useEffect, useRef, useState } from "preact/hooks";
import { timestampDate } from "@bufbuild/protobuf/wkt";
import type { SyncStatus } from "../../gen/closuredesk/activity/v1/admin_pb.ts";
import { AdminIcon } from "../components/AdminIcons.tsx";
import { ConflictBanner } from "../components/ConflictBanner.tsx";
import { TagInput } from "../components/TagInput.tsx";
import { pushToast } from "../components/Toast.tsx";
import { formatLocalTime } from "../lib/base.ts";
import { invalidatePublicCache } from "../lib/cache.ts";
import { deepEqual, diffFieldMask } from "../lib/field-mask.ts";
import { navigateAdmin, registerNavigationGuard, type SettingsTab } from "../lib/router.ts";
import {
  activityAdminClient,
  formatAdminError,
  isAbortError,
  makeMutation,
  siteAdminClient,
  siteReadClient,
} from "../lib/rpc.ts";
import { MediaPage } from "./MediaPage.tsx";

interface BasicProfileForm {
  siteName: string;
  displayName: string;
  username: string;
  about: string;
  email: string;
  githubLogin: string;
  interests: string[];
  podRole: string;
  podStatus: string;
}

export function SettingsPage({ initialTab = "general" }: { initialTab?: SettingsTab }) {
  const [tab, setTab] = useState<SettingsTab>(initialTab);

  // 基础资料与终端彩蛋
  const [profileLoaded, setProfileLoaded] = useState(false);
  const [profileEtag, setProfileEtag] = useState("");
  const [profileInit, setProfileInit] = useState<BasicProfileForm | null>(null);
  const [profileForm, setProfileForm] = useState<BasicProfileForm | null>(null);

  // GitHub 同步
  const [ghLoaded, setGhLoaded] = useState(false);
  const [ghStatus, setGhStatus] = useState<SyncStatus | null>(null);
  const pollRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [conflictMsg, setConflictMsg] = useState("");

  useEffect(() => {
    setTab(initialTab);
  }, [initialTab]);

  const profileDirty = Boolean(profileInit && profileForm && !deepEqual(profileInit, profileForm));

  useEffect(() => {
    return registerNavigationGuard(() => (profileDirty ? "站点设置尚有未保存改动，确认离开吗？" : null));
  }, [profileDirty]);

  async function loadProfile(signal?: AbortSignal) {
    setError("");
    setConflictMsg("");
    try {
      const res = await siteReadClient.getProfile({}, { signal });
      const p = res.profile;
      const form: BasicProfileForm = {
        siteName: p?.siteName ?? "",
        displayName: p?.displayName ?? "",
        username: p?.username ?? "",
        about: p?.about ?? "",
        email: p?.email ?? "",
        githubLogin: p?.githubLogin ?? "",
        interests: [...(p?.interests ?? [])],
        podRole: p?.podRole ?? "",
        podStatus: p?.podStatus ?? "",
      };
      setProfileEtag(res.etag);
      setProfileInit(form);
      setProfileForm({ ...form, interests: [...form.interests] });
      setProfileLoaded(true);
    } catch (err) {
      if (!isAbortError(err)) setError(formatAdminError(err, "加载站点资料失败").message);
    }
  }

  async function loadGithub(signal?: AbortSignal) {
    setError("");
    try {
      const res = await activityAdminClient.getGithubSyncStatus({}, { signal });
      setGhStatus(res.status ?? null);
      setGhLoaded(true);
    } catch (err) {
      if (!isAbortError(err)) setError(formatAdminError(err, "读取 GitHub 同步状态失败").message);
    }
  }

  useEffect(() => {
    const ctrl = new AbortController();
    if (tab === "general" && !profileLoaded) void loadProfile(ctrl.signal);
    else if (tab === "github" && !ghLoaded) void loadGithub(ctrl.signal);
    return () => ctrl.abort();
  }, [tab, profileLoaded, ghLoaded]);

  useEffect(() => {
    if (pollRef.current) {
      clearTimeout(pollRef.current);
      pollRef.current = null;
    }
    if (tab !== "github" || !ghStatus?.running) return;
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
  }, [tab, ghStatus?.running, ghStatus?.lastAttemptAt]);

  async function saveProfile(e: Event) {
    e.preventDefault();
    if (!profileInit || !profileForm || !profileDirty) return;
    const paths = diffFieldMask(
      profileInit as unknown as Record<string, unknown>,
      profileForm as unknown as Record<string, unknown>,
      ["interests"],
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
        },
        updateMask: { paths },
      });
      const p = res.profile;
      const updated: BasicProfileForm = {
        siteName: p?.siteName ?? "",
        displayName: p?.displayName ?? "",
        username: p?.username ?? "",
        about: p?.about ?? "",
        email: p?.email ?? "",
        githubLogin: p?.githubLogin ?? "",
        interests: [...(p?.interests ?? [])],
        podRole: p?.podRole ?? "",
        podStatus: p?.podStatus ?? "",
      };
      setProfileEtag(res.etag);
      setProfileInit(updated);
      setProfileForm({ ...updated, interests: [...updated.interests] });
      invalidatePublicCache(["site:profile"]);
      pushToast("站点资料已保存", "success");
    } catch (err) {
      const info = formatAdminError(err, "保存资料失败");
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
      pushToast("已开始刷新 GitHub 贡献快照", "success");
    } catch (err) {
      setError(formatAdminError(err, "触发同步失败").message);
    } finally {
      setSaving(false);
    }
  }

  function switchTab(next: SettingsTab) {
    setTab(next);
    navigateAdmin({ page: "settings", tab: next }, { replace: true, skipGuard: true });
  }

  return (
    <section>
      <div class="adm-page-head">
        <div>
          <h2>站点与维护</h2>
          <p>管理不常变动的站主信息、交互终端彩蛋、GitHub 同步状态与文件存储清理。</p>
        </div>
        <div class="adm-segmented" role="tablist">
          <button
            type="button"
            role="tab"
            aria-selected={tab === "general"}
            class={`adm-seg-btn${tab === "general" ? " is-active" : ""}`}
            onClick={() => switchTab("general")}
          >
            站点与终端{profileDirty ? " ·" : ""}
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={tab === "github"}
            class={`adm-seg-btn${tab === "github" ? " is-active" : ""}`}
            onClick={() => switchTab("github")}
          >
            GitHub 同步
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={tab === "media"}
            class={`adm-seg-btn${tab === "media" ? " is-active" : ""}`}
            data-settings-tab="media"
            onClick={() => switchTab("media")}
          >
            存储与清理
          </button>
        </div>
      </div>

      <ConflictBanner message={conflictMsg} onReload={() => void loadProfile()} onDismiss={() => setConflictMsg("")} />
      {error && <div class="adm-alert is-danger">{error}</div>}

      {tab === "general" && profileForm && (
        <div class="adm-desk-studio">
          <form class="adm-card" onSubmit={(e) => void saveProfile(e)}>
            <div class="adm-card-head">
              <div>
                <h3>站主与站点基础信息</h3>
                <span class="adm-subtle">修改后自动同步到顶栏品牌、RSS、GitHub 卡片与终端</span>
              </div>
              <button type="submit" class="adm-btn is-primary" disabled={!profileDirty || saving} data-save-profile>
                {saving ? "保存中…" : "保存设置"}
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
                <details class="adm-disclosure">
                  <summary>
                    <span>书桌交互终端彩蛋设置（kubectl / interests.json）</span>
                    <AdminIcon name="chevron-down" size={14} />
                  </summary>
                  <div class="adm-disclosure-body">
                    <div class="adm-form-grid">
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
                        <label for="pf-pod-role">Pod 角色标签</label>
                        <input
                          id="pf-pod-role"
                          class="adm-input"
                          value={profileForm.podRole}
                          onInput={(e) => setProfileForm({ ...profileForm, podRole: (e.currentTarget as HTMLInputElement).value })}
                        />
                      </div>
                      <div class="adm-field">
                        <label for="pf-pod-status">Pod 运行状态</label>
                        <input
                          id="pf-pod-status"
                          class="adm-input"
                          value={profileForm.podStatus}
                          onInput={(e) => setProfileForm({ ...profileForm, podStatus: (e.currentTarget as HTMLInputElement).value })}
                        />
                      </div>
                      <div class="adm-field is-full">
                        <label>兴趣标签（终端 cat interests.json）</label>
                        <TagInput
                          values={profileForm.interests}
                          onChange={(interests) => setProfileForm({ ...profileForm, interests })}
                          placeholder="输入兴趣关键词回车添加…"
                        />
                      </div>
                    </div>
                  </div>
                </details>
              </div>
            </div>
          </form>

          {/* 右侧：终端欢迎屏实时预览 */}
          <div class="adm-terminal-mini" aria-label="终端欢迎屏实时预览">
            <div class="adm-terminal-mini-bar">
              <span>CLOSURE // {profileForm.username || "felix"}@desk</span>
              <span>LIVE PREVIEW</span>
            </div>
            <div class="adm-terminal-mini-body">
              <div><span class="adm-term-prompt">$</span> kubectl describe pod {profileForm.username || "felix"}</div>
              <div><span class="adm-term-key">Name:</span>        {profileForm.username || "felix"}</div>
              <div><span class="adm-term-key">Labels:</span>      role={profileForm.podRole || "backend"}</div>
              <div><span class="adm-term-key">Annotations:</span> about: {profileForm.about || "—"}</div>
              <div><span class="adm-term-key">Status:</span>      <span class="adm-term-val">{profileForm.podStatus || "Running"}</span></div>
              <div style="margin-top:10px"><span class="adm-term-prompt">$</span> cat interests.json</div>
              <div>{JSON.stringify(profileForm.interests)}</div>
            </div>
          </div>
        </div>
      )}

      {tab === "github" && (
        <div class="adm-card">
          <div class="adm-card-head">
            <div>
              <h3>GitHub 贡献热力图同步</h3>
              <span class="adm-subtle">后端会定时同步最近 24 周的贡献数据，你也可以随时手动触发一次</span>
            </div>
            <button
              type="button"
              class="adm-btn is-primary"
              disabled={saving || Boolean(ghStatus?.running)}
              onClick={() => void triggerGithubSync()}
            >
              <AdminIcon name="refresh" size={14} />
              <span>{ghStatus?.running ? "同步中…" : "立即刷新热力图"}</span>
            </button>
          </div>
          {!ghLoaded ? (
            <p class="adm-empty">正在读取同步状态…</p>
          ) : (
            <div class="adm-form-grid">
              <div class="adm-field">
                <label>关联 GitHub 账号</label>
                <strong>{ghStatus?.login || "未配置（可在「站点与终端」填写）"}</strong>
              </div>
              <div class="adm-field">
                <label>当前状态</label>
                <div>
                  <span class={`adm-pill ${ghStatus?.running ? "is-warning" : ghStatus?.lastErrorCode ? "is-danger" : "is-success"}`}>
                    {ghStatus?.running ? "同步进行中" : ghStatus?.lastErrorCode ? `上次同步异常 (${ghStatus.lastErrorCode})` : "正常就绪"}
                  </span>
                </div>
              </div>
              <div class="adm-field">
                <label>最近成功时间</label>
                <span>{formatLocalTime(ghStatus?.lastSuccessAt ? timestampDate(ghStatus.lastSuccessAt) : null)}</span>
              </div>
              <div class="adm-field">
                <label>下次自动同步</label>
                <span>{formatLocalTime(ghStatus?.nextAttemptAt ? timestampDate(ghStatus.nextAttemptAt) : null)}</span>
              </div>
            </div>
          )}
        </div>
      )}

      {tab === "media" && <MediaPage embedded />}
    </section>
  );
}
