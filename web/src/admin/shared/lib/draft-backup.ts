/**
 * 文章编辑器本地防丢缓存：
 * - 在浏览器 localStorage 按文章 ID 暂存尚未同步到服务器的草稿原稿与附件绑定；
 * - 一旦草稿成功保存（手动或自动）或放弃改动，即自动清理，防止残留旧快照。
 */

export interface DraftAttachmentSnapshot {
  path: string;
  assetId: string;
}

export interface LocalDraftBackup {
  sourceMarkdown: string;
  attachments: DraftAttachmentSnapshot[];
  baseDraftRevision: string;
  savedAt: number;
}

const BACKUP_PREFIX = "closure-desk:draft-backup:";

function resolveStorage(custom?: Storage | null): Storage | null {
  if (custom !== undefined) return custom;
  try {
    return typeof globalThis !== "undefined" && "localStorage" in globalThis
      ? globalThis.localStorage
      : null;
  } catch {
    return null;
  }
}

export function draftBackupKey(postId: string): string {
  return `${BACKUP_PREFIX}${postId}`;
}

export function readDraftBackup(postId: string, storage?: Storage | null): LocalDraftBackup | null {
  const store = resolveStorage(storage);
  if (!store || !postId) return null;
  try {
    const raw = store.getItem(draftBackupKey(postId));
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<LocalDraftBackup>;
    if (typeof parsed.sourceMarkdown !== "string" || typeof parsed.savedAt !== "number") {
      return null;
    }
    const attachments: DraftAttachmentSnapshot[] = Array.isArray(parsed.attachments)
      ? parsed.attachments
          .filter(
            (a): a is DraftAttachmentSnapshot =>
              Boolean(a) && typeof a.path === "string" && typeof a.assetId === "string",
          )
          .map((a) => ({ path: a.path, assetId: a.assetId }))
      : [];
    return {
      sourceMarkdown: parsed.sourceMarkdown,
      attachments,
      baseDraftRevision: typeof parsed.baseDraftRevision === "string" ? parsed.baseDraftRevision : "",
      savedAt: parsed.savedAt,
    };
  } catch {
    return null;
  }
}

export function writeDraftBackup(
  postId: string,
  backup: LocalDraftBackup,
  storage?: Storage | null,
): void {
  const store = resolveStorage(storage);
  if (!store || !postId) return;
  try {
    store.setItem(draftBackupKey(postId), JSON.stringify(backup));
  } catch {
    // 隐私模式或存储配额不足时静默降级，不影响正常服务器自动保存
  }
}

export function clearDraftBackup(postId: string, storage?: Storage | null): void {
  const store = resolveStorage(storage);
  if (!store || !postId) return;
  try {
    store.removeItem(draftBackupKey(postId));
  } catch {
    // ignore
  }
}

function attachmentsEqual(a: DraftAttachmentSnapshot[], b: DraftAttachmentSnapshot[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    if (a[i].path !== b[i].path || a[i].assetId !== b[i].assetId) return false;
  }
  return true;
}

/** 仅当本地暂存与服务端当前草稿确有差异时，才提示用户恢复。 */
export function hasMeaningfulBackup(
  backup: LocalDraftBackup | null,
  serverSource: string,
  serverAttachments: DraftAttachmentSnapshot[],
): backup is LocalDraftBackup {
  if (!backup) return false;
  return (
    backup.sourceMarkdown !== serverSource
    || !attachmentsEqual(backup.attachments, serverAttachments)
  );
}
