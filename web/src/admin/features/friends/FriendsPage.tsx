/**
 * 友链通行证管理（/admin/friends）：
 * - 上半区维护友链罗德岛通行证列表（支持排序、外链头像或 R2 托管头像与右侧抽屉编辑）；
 * - 下半区维护站主名片通行证单例（中文名、英文代号、色调、爱好标签与头像）。
 */
import { useEffect, useState } from "preact/hooks";
import type { Friend, OwnerPass } from "../../../gen/closuredesk/friends/v1/friends_pb.ts";
import { resolveSiteUrl } from "../../../shared/url/base.ts";
import { requestConfirm } from "../../shared/bus/confirm-bus.ts";
import { pushToast } from "../../shared/bus/toast-bus.ts";
import { invalidatePublicCache } from "../../shared/lib/cache.ts";
import { deepEqual, diffFieldMask } from "../../shared/lib/field-mask.ts";
import { resolveAdminAssetPreview } from "../../shared/lib/media-preview.ts";
import { registerNavigationGuard } from "../../shared/lib/router.ts";
import {
  collectAdminPages,
  formatAdminError,
  friendsAdminClient,
  friendsReadClient,
  isAbortError,
  makeMutation,
} from "../../shared/lib/rpc.ts";
import { AdminIcon } from "../../shared/ui/AdminIcons.tsx";
import { ConflictBanner } from "../../shared/ui/ConflictBanner.tsx";
import { MediaPickerModal } from "../../shared/ui/MediaPickerModal.tsx";
import { SlideDrawer } from "../../shared/ui/SlideDrawer.tsx";
import { TagInput } from "../../shared/ui/TagInput.tsx";

const PASS_TONES = [
  { id: "indigo", label: "蓝紫 · Indigo" },
  { id: "cyan", label: "青蓝 · Cyan" },
  { id: "pink", label: "洋红 · Pink" },
  { id: "amber", label: "琥珀 · Amber" },
  { id: "violet", label: "紫罗兰 · Violet" },
] as const;

interface FriendForm {
  id: string;
  etag: string;
  name: string;
  url: string;
  domain: string;
  tone: string;
  role: string;
  avatarUrl: string;
  avatarAssetId: string;
  previewUrl: string;
  sortOrder: number;
}

interface OwnerForm {
  etag: string;
  name: string;
  enName: string;
  tone: string;
  hobbies: string[];
  avatarUrl: string;
  avatarAssetId: string;
  previewUrl: string;
}

function emptyFriendForm(nextOrder = 0): FriendForm {
  return {
    id: "",
    etag: "",
    name: "",
    url: "",
    domain: "",
    tone: "indigo",
    role: "FRIEND PASS",
    avatarUrl: "",
    avatarAssetId: "",
    previewUrl: "",
    sortOrder: nextOrder,
  };
}

function friendToForm(item: Friend): FriendForm {
  const d = item.details;
  const assetUrl = item.avatar?.url ? resolveSiteUrl(item.avatar.url) : "";
  return {
    id: item.id,
    etag: item.etag,
    name: d?.name ?? "",
    url: d?.url ?? "",
    domain: d?.domain ?? "",
    tone: d?.tone || "indigo",
    role: d?.role || "FRIEND PASS",
    avatarUrl: d?.avatarUrl ?? "",
    avatarAssetId: item.avatar?.id ?? "",
    previewUrl: assetUrl || (d?.avatarUrl ?? ""),
    sortOrder: d?.sortOrder ?? 0,
  };
}

function friendToMaskObject(form: FriendForm): Record<string, unknown> {
  return {
    details: {
      name: form.name.trim(),
      url: form.url.trim(),
      domain: form.domain.trim(),
      tone: form.tone || "indigo",
      role: form.role.trim(),
      avatarUrl: form.avatarUrl.trim(),
      sortOrder: Number.isFinite(form.sortOrder) ? form.sortOrder : 0,
    },
    avatarAssetId: form.avatarAssetId,
  };
}

function ownerToForm(pass?: OwnerPass): OwnerForm {
  const d = pass?.details;
  const assetUrl = pass?.avatar?.url ? resolveSiteUrl(pass.avatar.url) : "";
  return {
    etag: pass?.etag ?? "1",
    name: d?.name ?? "",
    enName: d?.enName ?? "",
    tone: d?.tone || "cyan",
    hobbies: [...(d?.hobbies ?? [])],
    avatarUrl: d?.avatarUrl ?? "",
    avatarAssetId: pass?.avatar?.id ?? "",
    previewUrl: assetUrl || (d?.avatarUrl ?? ""),
  };
}

function ownerToMaskObject(form: OwnerForm): Record<string, unknown> {
  return {
    details: {
      name: form.name.trim(),
      enName: form.enName.trim(),
      tone: form.tone || "cyan",
      hobbies: form.hobbies,
      avatarUrl: form.avatarUrl.trim(),
    },
    avatarAssetId: form.avatarAssetId,
  };
}

export function FriendsPage() {
  const [friends, setFriends] = useState<Friend[]>([]);
  const [ownerInit, setOwnerInit] = useState<OwnerForm | null>(null);
  const [ownerForm, setOwnerForm] = useState<OwnerForm | null>(null);

  const [drawerOpen, setDrawerOpen] = useState(false);
  const [friendInit, setFriendInit] = useState<FriendForm | null>(null);
  const [friendForm, setFriendForm] = useState<FriendForm | null>(null);

  const [pickerTarget, setPickerTarget] = useState<"friend" | "owner" | null>(null);
  const [loading, setLoading] = useState(true);
  const [savingFriend, setSavingFriend] = useState(false);
  const [savingOwner, setSavingOwner] = useState(false);
  const [error, setError] = useState("");
  const [conflictMsg, setConflictMsg] = useState("");

  const ownerDirty = Boolean(
    ownerInit && ownerForm && !deepEqual(ownerToMaskObject(ownerInit), ownerToMaskObject(ownerForm)),
  );
  const friendDirty = Boolean(
    drawerOpen && friendInit && friendForm && !deepEqual(friendToMaskObject(friendInit), friendToMaskObject(friendForm)),
  );

  useEffect(() => {
    return registerNavigationGuard(() => (ownerDirty || friendDirty ? "友链或本站名片尚有未保存改动，确认离开吗？" : null));
  }, [ownerDirty, friendDirty]);

  async function loadAll(signal?: AbortSignal) {
    setLoading(true);
    setError("");
    setConflictMsg("");
    try {
      const [list, ownerRes] = await Promise.all([
        collectAdminPages(async (pageToken) => {
          const res = await friendsReadClient.listFriends({ page: { pageSize: 100, pageToken } }, { signal });
          return { items: res.friends, nextPageToken: res.nextPageToken };
        }),
        friendsReadClient.getOwnerPass({}, { signal }),
      ]);
      setFriends(list);
      const nextOwner = ownerToForm(ownerRes.ownerPass);
      setOwnerInit(nextOwner);
      setOwnerForm({ ...nextOwner, hobbies: [...nextOwner.hobbies] });
    } catch (err) {
      if (!isAbortError(err)) setError(formatAdminError(err, "加载友链通行证失败").message);
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    const ctrl = new AbortController();
    void loadAll(ctrl.signal);
    return () => ctrl.abort();
  }, []);

  function openNewFriend() {
    const nextOrder = friends.length ? Math.max(...friends.map((f) => f.details?.sortOrder ?? 0)) + 1 : 0;
    const form = emptyFriendForm(nextOrder);
    setFriendInit(form);
    setFriendForm({ ...form });
    setConflictMsg("");
    setDrawerOpen(true);
  }

  function openEditFriend(item: Friend) {
    const form = friendToForm(item);
    setFriendInit(form);
    setFriendForm({ ...form });
    setConflictMsg("");
    setDrawerOpen(true);
  }

  async function saveFriend(e: Event) {
    e.preventDefault();
    if (!friendForm) return;
    if (!friendForm.name.trim() || !friendForm.url.trim()) {
      setError("请填写友链站名和有效网址");
      return;
    }
    setSavingFriend(true);
    setError("");
    setConflictMsg("");
    try {
      const spec = {
        details: {
          name: friendForm.name.trim(),
          url: friendForm.url.trim(),
          domain: friendForm.domain.trim(),
          tone: friendForm.tone || "indigo",
          role: friendForm.role.trim(),
          avatarUrl: friendForm.avatarUrl.trim(),
          sortOrder: Number.isFinite(friendForm.sortOrder) ? friendForm.sortOrder : 0,
        },
        avatarAssetId: friendForm.avatarAssetId,
      };
      if (!friendForm.id) {
        await friendsAdminClient.createFriend({
          mutation: makeMutation(),
          spec,
        });
        pushToast("友链通行证已添加", "success");
      } else {
        const paths = friendInit
          ? diffFieldMask(friendToMaskObject(friendInit), friendToMaskObject(friendForm))
          : ["details", "avatar_asset_id"];
        if (!paths.length) {
          setDrawerOpen(false);
          return;
        }
        await friendsAdminClient.updateFriend({
          mutation: makeMutation(friendForm.etag),
          id: friendForm.id,
          spec,
          updateMask: { paths },
        });
        pushToast("友链通行证已更新", "success");
      }
      invalidatePublicCache(["friends:list"]);
      setDrawerOpen(false);
      await loadAll();
    } catch (err) {
      const info = formatAdminError(err, "保存友链失败");
      if (info.isConflict) setConflictMsg(info.message);
      else setError(info.message);
    } finally {
      setSavingFriend(false);
    }
  }

  async function deleteFriend(item: Friend) {
    const ok = await requestConfirm({
      title: "移除友链通行证",
      message: `确认从友链列表中移除「${item.details?.name || item.id}」吗？`,
      confirmText: "确认移除",
      cancelText: "取消",
      tone: "danger",
    });
    if (!ok) return;
    setError("");
    try {
      await friendsAdminClient.deleteFriend({
        mutation: makeMutation(item.etag),
        id: item.id,
      });
      invalidatePublicCache(["friends:list"]);
      pushToast("友链已移除", "success");
      if (drawerOpen && friendForm?.id === item.id) setDrawerOpen(false);
      await loadAll();
    } catch (err) {
      setError(formatAdminError(err, "删除友链失败").message);
    }
  }

  async function saveOwnerPass(e: Event) {
    e.preventDefault();
    if (!ownerInit || !ownerForm || !ownerDirty) return;
    const paths = diffFieldMask(ownerToMaskObject(ownerInit), ownerToMaskObject(ownerForm), ["details.hobbies"]);
    if (!paths.length) return;
    setSavingOwner(true);
    setError("");
    setConflictMsg("");
    try {
      const res = await friendsAdminClient.updateOwnerPass({
        mutation: makeMutation(ownerForm.etag),
        spec: {
          details: {
            name: ownerForm.name.trim(),
            enName: ownerForm.enName.trim(),
            tone: ownerForm.tone || "cyan",
            hobbies: ownerForm.hobbies,
            avatarUrl: ownerForm.avatarUrl.trim(),
          },
          avatarAssetId: ownerForm.avatarAssetId,
        },
        updateMask: { paths },
      });
      const updated = ownerToForm(res.ownerPass);
      setOwnerInit(updated);
      setOwnerForm({ ...updated, hobbies: [...updated.hobbies] });
      invalidatePublicCache(["friends:owner-pass"]);
      pushToast("本站名片通行证已保存", "success");
    } catch (err) {
      const info = formatAdminError(err, "保存本站名片失败");
      if (info.isConflict) setConflictMsg(info.message);
      else setError(info.message);
    } finally {
      setSavingOwner(false);
    }
  }

  async function handlePickedAsset(assetId: string) {
    let preview = "";
    try {
      preview = await resolveAdminAssetPreview(assetId);
    } catch {
      /* 忽略预览加载失败 */
    }
    if (pickerTarget === "friend" && friendForm) {
      setFriendForm({ ...friendForm, avatarAssetId: assetId, previewUrl: preview || friendForm.avatarUrl });
    } else if (pickerTarget === "owner" && ownerForm) {
      setOwnerForm({ ...ownerForm, avatarAssetId: assetId, previewUrl: preview || ownerForm.avatarUrl });
    }
    setPickerTarget(null);
  }

  return (
    <div class="adm-page" data-friends-page>
      <div class="adm-page-head">
        <div>
          <h1 class="adm-page-title">友链通行证</h1>
          <p class="adm-page-sub">管理罗德岛通行证页面的好友卡片与站主名片，支持 R2 托管头像与外链头像。</p>
        </div>
        <div class="adm-page-actions">
          <button type="button" class="adm-btn is-primary" onClick={openNewFriend} data-add-friend>
            <AdminIcon name="plus" size={15} />
            <span>新增友链</span>
          </button>
        </div>
      </div>

      {conflictMsg && <ConflictBanner message={conflictMsg} onReload={() => void loadAll()} />}
      {error && <div class="adm-alert is-danger">{error}</div>}

      <section class="adm-card">
        <div class="adm-card-head">
          <div>
            <h2>好友通行证（{friends.length}）</h2>
            <p class="adm-muted">按排序权重升序展示在 /friends/ 左侧展区，点击卡片即可编辑。</p>
          </div>
        </div>
        {loading ? (
          <div class="adm-empty">正在读取友链通行证…</div>
        ) : friends.length === 0 ? (
          <div class="adm-empty">
            <p>还没有添加友链通行证。</p>
            <button type="button" class="adm-btn is-primary" onClick={openNewFriend}>
              添加第一位好友
            </button>
          </div>
        ) : (
          <div class="adm-friends-grid">
            {friends.map((item, idx) => {
              const avatar = item.avatar?.url ? resolveSiteUrl(item.avatar.url) : (item.details?.avatarUrl || "");
              return (
                <div key={item.id} class="adm-friend-card" data-friend-card={item.id}>
                  <div class="adm-friend-thumb">
                    {avatar ? (
                      <img src={avatar} alt={item.details?.name || ""} />
                    ) : (
                      <span>{(item.details?.name || "F").slice(0, 2).toUpperCase()}</span>
                    )}
                    <span class="adm-pill">#{String(idx + 1).padStart(2, "0")}</span>
                  </div>
                  <div class="adm-friend-body">
                    <strong>{item.details?.name}</strong>
                    <small>{item.details?.domain || item.details?.url}</small>
                    <div class="adm-friend-meta">
                      <span class="adm-pill">{item.details?.tone || "indigo"}</span>
                      <span class="adm-muted">排序 {item.details?.sortOrder ?? 0}</span>
                    </div>
                  </div>
                  <div class="adm-friend-actions">
                    <button type="button" class="adm-btn is-sm is-ghost" onClick={() => openEditFriend(item)}>
                      <AdminIcon name="edit" size={14} />
                      <span>编辑</span>
                    </button>
                    <button
                      type="button"
                      class="adm-btn is-sm is-danger-ghost"
                      onClick={() => void deleteFriend(item)}
                      aria-label="删除友链"
                    >
                      <AdminIcon name="trash" size={14} />
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </section>

      {ownerForm && (
        <section class="adm-card" style="margin-top: 18px">
          <div class="adm-card-head">
            <div>
              <h2>本站名片通行证</h2>
              <p class="adm-muted">展示在友链页右侧展区；邮箱与站名自动同步自「站点与维护」。</p>
            </div>
          </div>
          <form class="adm-form-grid" onSubmit={(e) => void saveOwnerPass(e)} data-owner-pass-form>
            <div class="adm-field">
              <label>中文展示名</label>
              <input
                type="text"
                value={ownerForm.name}
                onInput={(e) => setOwnerForm({ ...ownerForm, name: e.currentTarget.value })}
                placeholder="冻鱼"
              />
            </div>
            <div class="adm-field">
              <label>英文代号</label>
              <input
                type="text"
                value={ownerForm.enName}
                onInput={(e) => setOwnerForm({ ...ownerForm, enName: e.currentTarget.value })}
                placeholder="felix"
              />
            </div>
            <div class="adm-field">
              <label>通行证色调</label>
              <select
                value={ownerForm.tone}
                onChange={(e) => setOwnerForm({ ...ownerForm, tone: e.currentTarget.value })}
              >
                {PASS_TONES.map((t) => (
                  <option key={t.id} value={t.id}>{t.label}</option>
                ))}
              </select>
            </div>
            <div class="adm-field">
              <label>外链头像地址（可选）</label>
              <input
                type="url"
                value={ownerForm.avatarUrl}
                onInput={(e) => setOwnerForm({
                  ...ownerForm,
                  avatarUrl: e.currentTarget.value,
                  previewUrl: ownerForm.avatarAssetId ? ownerForm.previewUrl : e.currentTarget.value,
                })}
                placeholder="https://..."
              />
            </div>
            <div class="adm-field is-full">
              <label>托管头像（优先于外链）</label>
              <div class="adm-avatar-row">
                <div class="adm-avatar-preview">
                  {ownerForm.previewUrl ? <img src={ownerForm.previewUrl} alt="站主头像" /> : <span>无图</span>}
                </div>
                <button type="button" class="adm-btn is-sm" onClick={() => setPickerTarget("owner")}>
                  <AdminIcon name="image" size={14} />
                  <span>上传或选择图片</span>
                </button>
                {ownerForm.avatarAssetId && (
                  <button
                    type="button"
                    class="adm-btn is-sm is-ghost"
                    onClick={() => setOwnerForm({ ...ownerForm, avatarAssetId: "", previewUrl: ownerForm.avatarUrl })}
                  >
                    清除托管图
                  </button>
                )}
              </div>
            </div>
            <div class="adm-field is-full">
              <label>爱好标签（按回车新增）</label>
              <TagInput
                values={ownerForm.hobbies}
                onChange={(hobbies) => setOwnerForm({ ...ownerForm, hobbies })}
                placeholder="如：架构设计、Cosplay"
              />
            </div>
            <div class="adm-form-foot is-full">
              <button
                type="submit"
                class="adm-btn is-primary"
                disabled={!ownerDirty || savingOwner}
                data-save-owner-pass
              >
                {savingOwner ? "保存中…" : "保存本站名片"}
              </button>
            </div>
          </form>
        </section>
      )}

      <SlideDrawer
        open={drawerOpen && Boolean(friendForm)}
        title={friendForm?.id ? "编辑友链通行证" : "新增友链通行证"}
        subtitle="RHODES // FRIEND PASS"
        onClose={() => setDrawerOpen(false)}
        footer={
          <div class="adm-drawer-actions">
            <button type="button" class="adm-btn is-ghost" onClick={() => setDrawerOpen(false)}>取消</button>
            <button
              type="submit"
              form="friend-drawer-form"
              class="adm-btn is-primary"
              disabled={savingFriend}
              data-save-friend
            >
              {savingFriend ? "保存中…" : "保存友链"}
            </button>
          </div>
        }
      >
        {friendForm && (
          <form id="friend-drawer-form" class="adm-form-stack" onSubmit={(e) => void saveFriend(e)}>
            <div class="adm-field">
              <label>站名 *</label>
              <input
                type="text"
                required
                value={friendForm.name}
                onInput={(e) => setFriendForm({ ...friendForm, name: e.currentTarget.value })}
                placeholder="m1inato's Blog"
              />
            </div>
            <div class="adm-field">
              <label>站点链接 *</label>
              <input
                type="url"
                required
                value={friendForm.url}
                onInput={(e) => setFriendForm({ ...friendForm, url: e.currentTarget.value })}
                placeholder="https://www.m1inato.studio/"
              />
            </div>
            <div class="adm-field">
              <label>展示域名（留空自动提取）</label>
              <input
                type="text"
                value={friendForm.domain}
                onInput={(e) => setFriendForm({ ...friendForm, domain: e.currentTarget.value })}
                placeholder="m1inato.studio"
              />
            </div>
            <div class="adm-form-row">
              <div class="adm-field">
                <label>通行证色调</label>
                <select
                  value={friendForm.tone}
                  onChange={(e) => setFriendForm({ ...friendForm, tone: e.currentTarget.value })}
                >
                  {PASS_TONES.map((t) => (
                    <option key={t.id} value={t.id}>{t.label}</option>
                  ))}
                </select>
              </div>
              <div class="adm-field">
                <label>排序权重</label>
                <input
                  type="number"
                  value={friendForm.sortOrder}
                  onInput={(e) => setFriendForm({ ...friendForm, sortOrder: Number(e.currentTarget.value) || 0 })}
                />
              </div>
            </div>
            <div class="adm-field">
              <label>通行证副标（可选）</label>
              <input
                type="text"
                value={friendForm.role}
                onInput={(e) => setFriendForm({ ...friendForm, role: e.currentTarget.value })}
                placeholder="FRIEND PASS"
              />
            </div>
            <div class="adm-field">
              <label>外链头像地址（可选）</label>
              <input
                type="url"
                value={friendForm.avatarUrl}
                onInput={(e) => setFriendForm({
                  ...friendForm,
                  avatarUrl: e.currentTarget.value,
                  previewUrl: friendForm.avatarAssetId ? friendForm.previewUrl : e.currentTarget.value,
                })}
                placeholder="https://..."
              />
            </div>
            <div class="adm-field">
              <label>R2 托管头像（优先于外链）</label>
              <div class="adm-avatar-row">
                <div class="adm-avatar-preview">
                  {friendForm.previewUrl ? <img src={friendForm.previewUrl} alt="友链头像" /> : <span>无图</span>}
                </div>
                <button type="button" class="adm-btn is-sm" onClick={() => setPickerTarget("friend")}>
                  <AdminIcon name="image" size={14} />
                  <span>上传或选择图片</span>
                </button>
                {friendForm.avatarAssetId && (
                  <button
                    type="button"
                    class="adm-btn is-sm is-ghost"
                    onClick={() => setFriendForm({ ...friendForm, avatarAssetId: "", previewUrl: friendForm.avatarUrl })}
                  >
                    清除托管图
                  </button>
                )}
              </div>
            </div>
          </form>
        )}
      </SlideDrawer>

      <MediaPickerModal
        open={pickerTarget !== null}
        title="选择通行证头像图片"
        acceptPrefix="image/"
        acceptAttr="image/*"
        onSelect={(asset) => void handlePickedAsset(asset.id)}
        onClose={() => setPickerTarget(null)}
      />
    </div>
  );
}
