/**
 * 音乐管理辅助弹窗与底部试听条：歌单信息弹窗、单曲编辑弹窗、吸底试听条。
 */
import { AdminIcon } from "../../shared/ui/AdminIcons.tsx";
import type { AuditionState, EditTrackForm, PlaylistForm } from "./model.ts";

export function AuditionBar({
  audition,
  onClose,
}: {
  audition: AuditionState | null;
  onClose: () => void;
}) {
  if (!audition) return null;
  return (
    <div class="adm-audition-bar" data-audition-bar>
      <div class="adm-audition-info">
        <div class="adm-audition-cover">
          {audition.coverUrl ? (
            <img src={audition.coverUrl} alt="" referrerpolicy="no-referrer" />
          ) : (
            <AdminIcon name="disc" size={18} />
          )}
        </div>
        <div>
          <strong style="display:block;font-size:13.5px">{audition.title}</strong>
          <span class="adm-subtle">{audition.artist}</span>
        </div>
      </div>
      <div class="adm-row">
        <audio controls autoplay src={audition.audioUrl} style="height:34px" />
        <button type="button" class="adm-icon-btn" onClick={onClose} aria-label="关闭播放器">
          <AdminIcon name="close" size={15} />
        </button>
      </div>
    </div>
  );
}

export function PlaylistFormModal({
  open,
  form,
  saving,
  onChange,
  onSubmit,
  onClose,
}: {
  open: boolean;
  form: PlaylistForm;
  saving: boolean;
  onChange: (next: PlaylistForm) => void;
  onSubmit: (e: Event) => void;
  onClose: () => void;
}) {
  if (!open) return null;
  return (
    <div class="adm-modal-backdrop" onClick={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <form class="adm-modal" onSubmit={onSubmit}>
        <div class="adm-top-rail" aria-hidden="true"><i /><i /><i /></div>
        <header class="adm-modal-head">
          <h3>{form.id ? "编辑歌单信息" : "新建歌单"}</h3>
          <button type="button" class="adm-icon-btn" onClick={onClose}>
            <AdminIcon name="close" size={16} />
          </button>
        </header>
        <div class="adm-modal-body">
          <div class="adm-form-grid">
            <div class="adm-field">
              <label>歌单名称</label>
              <input
                class="adm-input"
                required
                placeholder="例如：塞壬唱片"
                value={form.name}
                onInput={(e) => onChange({ ...form, name: (e.currentTarget as HTMLInputElement).value })}
              />
            </div>
            <div class="adm-field">
              <label>角标缩写</label>
              <input
                class="adm-input"
                placeholder="如 MSR / NIGHT"
                value={form.badge}
                onInput={(e) => onChange({ ...form, badge: (e.currentTarget as HTMLInputElement).value })}
              />
            </div>
            <div class="adm-field is-full">
              <label>一句话简介</label>
              <input
                class="adm-input"
                placeholder="例如：Monster Siren · 精选人声"
                value={form.subtitle}
                onInput={(e) => onChange({ ...form, subtitle: (e.currentTarget as HTMLInputElement).value })}
              />
            </div>
          </div>
        </div>
        <footer class="adm-modal-foot">
          <button type="button" class="adm-btn" onClick={onClose}>取消</button>
          <button type="submit" class="adm-btn is-primary" disabled={saving} data-save-playlist>
            {saving ? "保存中…" : "保存歌单"}
          </button>
        </footer>
      </form>
    </div>
  );
}

export function EditTrackModal({
  open,
  form,
  saving,
  onChange,
  onSubmit,
  onClose,
}: {
  open: boolean;
  form: EditTrackForm | null;
  saving: boolean;
  onChange: (next: EditTrackForm) => void;
  onSubmit: (e: Event) => void;
  onClose: () => void;
}) {
  if (!open || !form) return null;
  return (
    <div class="adm-modal-backdrop" onClick={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <form class="adm-modal" onSubmit={onSubmit}>
        <div class="adm-top-rail" aria-hidden="true"><i /><i /><i /></div>
        <header class="adm-modal-head">
          <h3>编辑歌曲信息</h3>
          <button type="button" class="adm-icon-btn" onClick={onClose}>
            <AdminIcon name="close" size={16} />
          </button>
        </header>
        <div class="adm-modal-body">
          <div class="adm-form-grid">
            <div class="adm-field is-full">
              <label>曲目名称</label>
              <input
                class="adm-input"
                required
                value={form.title}
                onInput={(e) => onChange({ ...form, title: (e.currentTarget as HTMLInputElement).value })}
              />
            </div>
            <div class="adm-field">
              <label>歌手</label>
              <input
                class="adm-input"
                value={form.artist}
                onInput={(e) => onChange({ ...form, artist: (e.currentTarget as HTMLInputElement).value })}
              />
            </div>
            <div class="adm-field">
              <label>专辑名称</label>
              <input
                class="adm-input"
                value={form.album}
                onInput={(e) => onChange({ ...form, album: (e.currentTarget as HTMLInputElement).value })}
              />
            </div>
            {form.sourceKind === "cid" && (
              <div class="adm-field is-full">
                <label>塞壬唱片 CID</label>
                <input
                  class="adm-input"
                  required
                  pattern="[0-9]{1,32}"
                  value={form.cid}
                  onInput={(e) => onChange({ ...form, cid: (e.currentTarget as HTMLInputElement).value })}
                />
              </div>
            )}
          </div>
        </div>
        <footer class="adm-modal-foot">
          <button type="button" class="adm-btn" onClick={onClose}>取消</button>
          <button type="submit" class="adm-btn is-primary" disabled={saving}>保存修改</button>
        </footer>
      </form>
    </div>
  );
}
