/**
 * 沉浸式文章写作台（/admin/posts/:id）：
 * - 写作优先布局：打开即直达「文章标题 + 正文编辑 / 阅览室实时预览」；
 * - 展示日期、摘要描述与标签退居右侧弱化抽屉（「文章信息」），标题下方仅以单行轻语展示概览；
 * - 双重自动保存防丢：本地 localStorage 即时兜底 + 停顿 2 秒静默保存草稿到服务端 + 离开页提醒；
 * - 已发布文章支持随时一键「放弃改动」恢复到当前线上快照。
 */
import { memo } from "preact/compat";
import { useEffect, useMemo, useRef, useState } from "preact/hooks";
import type { Asset } from "../../gen/closuredesk/media/v1/admin_pb.ts";
import type { EditorialPost } from "../../gen/closuredesk/publishing/v1/editorial_pb.ts";
import { AdminIcon } from "../components/AdminIcons.tsx";
import { requestConfirm } from "../components/ConfirmDialog.tsx";
import { ConflictBanner } from "../components/ConflictBanner.tsx";
import type { MarkdownEditorHandle } from "../components/MarkdownCodeEditor.tsx";
import { MediaPickerModal } from "../components/MediaPickerModal.tsx";
import { SlideDrawer } from "../components/SlideDrawer.tsx";
import { TagInput } from "../components/TagInput.tsx";
import { pushToast } from "../components/Toast.tsx";
import { resolveSiteUrl } from "../lib/base.ts";
import {
  getCachedDraftPreview,
  invalidatePublicCache,
  setCachedDraftPreview,
} from "../lib/cache.ts";
import {
  clearDraftBackup,
  hasMeaningfulBackup,
  readDraftBackup,
  writeDraftBackup,
  type DraftAttachmentSnapshot,
  type LocalDraftBackup,
} from "../lib/draft-backup.ts";
import { removeEditorialSummary, upsertEditorialSummary } from "../lib/editorial-store.ts";
import { deepEqual } from "../lib/field-mask.ts";
import { composePostSource, parsePostSource, todayISO, type PostMeta } from "../lib/frontmatter.ts";
import { resolveAdminAssetPreview } from "../lib/media-preview.ts";
import { navigateAdmin, registerNavigationGuard } from "../lib/router.ts";
import { editorialAdminClient, formatAdminError, isAbortError, makeMutation } from "../lib/rpc.ts";
import { uploadMediaAsset, type UploadProgress } from "../lib/upload.ts";

const LOCAL_BACKUP_DEBOUNCE_MS = 300;
const AUTO_SAVE_DEBOUNCE_MS = 2000;

function formatClock(date: Date): string {
  const hh = String(date.getHours()).padStart(2, "0");
  const mm = String(date.getMinutes()).padStart(2, "0");
  return `${hh}:${mm}`;
}

function allocateAttachmentPath(filename: string, existing: DraftAttachmentSnapshot[]): string {
  const clean = filename
    .trim()
    .replace(/[\\/]+/g, "-")
    .replace(/[^a-zA-Z0-9._-]/g, "-")
    .replace(/^-+/, "") || "image.webp";
  const dot = clean.lastIndexOf(".");
  const stem = dot > 0 ? clean.slice(0, dot) : clean;
  const ext = dot > 0 ? clean.slice(dot) : "";
  const used = new Set(existing.map((a) => a.path));
  if (!used.has(clean)) return clean;
  for (let i = 2; i < 1000; i++) {
    const candidate = `${stem}-${i}${ext}`;
    if (!used.has(candidate)) return candidate;
  }
  return `${stem}-${Date.now()}${ext}`;
}

function AttachmentMiniThumb({ assetId }: { assetId: string }) {
  const [url, setUrl] = useState("");
  useEffect(() => {
    const ctrl = new AbortController();
    resolveAdminAssetPreview(assetId, ctrl.signal).then(setUrl).catch(() => {});
    return () => ctrl.abort();
  }, [assetId]);
  return (
    <span class="adm-attach-thumb">
      {url ? <img src={url} alt="" /> : <AdminIcon name="image" size={14} />}
    </span>
  );
}

const PreviewPane = memo(function PreviewPane({
  date,
  title,
  tags,
  isDirty,
  previewLoading,
  saving,
  previewHeadings,
  previewHtml,
  onRefresh,
}: {
  date: string;
  title: string;
  tags: string[];
  isDirty: boolean;
  previewLoading: boolean;
  saving: boolean;
  previewHeadings: Array<{ id: string; label: string; level: number }>;
  previewHtml: string;
  onRefresh: () => void;
}) {
  return (
    <aside class="adm-preview-pane" aria-label="阅览室真预览" data-preview-pane>
      <div class="adm-preview-tape" aria-hidden="true" />
      <div class="adm-toolbar">
        <div class="adm-row">
          <strong>阅览室预览</strong>
          {isDirty && <span class="adm-pill is-warning">停顿后自动同步预览</span>}
        </div>
        <button
          type="button"
          class="adm-btn is-xs"
          disabled={previewLoading || saving}
          onClick={onRefresh}
          data-refresh-preview
        >
          {previewLoading ? "渲染中…" : isDirty ? "保存并刷新预览" : "刷新预览"}
        </button>
      </div>

      <div class="adm-preview-article-head">
        <div class="adm-subtle">{date}</div>
        <h1>{title}</h1>
        {tags.length > 0 && (
          <div class="adm-row" style="gap:6px">
            {tags.map((t) => <span key={t} class="adm-pill is-accent"># {t}</span>)}
          </div>
        )}
      </div>

      {previewHeadings.length > 0 && (
        <div class="adm-alert is-info" style="font-size:12px">
          目录：{previewHeadings.map((h) => h.label).join(" · ")}
        </div>
      )}

      {previewHtml ? (
        <div class="post-body" dangerouslySetInnerHTML={{ __html: previewHtml }} />
      ) : (
        <p class="adm-empty">
          {previewLoading ? "正在生成阅览室预览…" : "保存草稿后即可查看与线上一致的排版效果"}
        </p>
      )}
    </aside>
  );
});

type AutoSaveStatus = "idle" | "pending" | "saving" | "saved" | "error";

export function PostEditorPage({ id }: { id: string }) {
  const [EditorComponent, setEditorComponent] = useState<
    typeof import("../components/MarkdownCodeEditor.tsx").MarkdownCodeEditor | null
  >(null);
  const [post, setPost] = useState<EditorialPost | null>(null);

  // 结构化元数据 + 正文；同时支持切换原始 YAML 源码模式
  const [rawMode, setRawMode] = useState(false);
  const [meta, setMeta] = useState<PostMeta>({ title: "", date: todayISO(), description: "", tags: [] });
  const [extraLines, setExtraLines] = useState<string[]>([]);
  const [body, setBody] = useState("");
  const [rawSource, setRawSource] = useState("");
  const [metaDrawerOpen, setMetaDrawerOpen] = useState(false);

  const [attachments, setAttachments] = useState<DraftAttachmentSnapshot[]>([]);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [publishing, setPublishing] = useState(false);
  const [discarding, setDiscarding] = useState(false);
  const [previewLoading, setPreviewLoading] = useState(false);
  const [showPreview, setShowPreview] = useState(true);
  const [previewHtml, setPreviewHtml] = useState("");
  const [previewHeadings, setPreviewHeadings] = useState<Array<{ id: string; label: string; level: number }>>([]);
  const [error, setError] = useState("");
  const [conflictMsg, setConflictMsg] = useState("");
  const [pickerOpen, setPickerOpen] = useState(false);
  const [uploadState, setUploadState] = useState<UploadProgress | null>(null);

  // 自动保存与本地防丢恢复状态
  const [autoSaveStatus, setAutoSaveStatus] = useState<AutoSaveStatus>("idle");
  const [lastSavedAt, setLastSavedAt] = useState<Date | null>(null);
  const [pendingBackup, setPendingBackup] = useState<LocalDraftBackup | null>(null);
  const [docResetKey, setDocResetKey] = useState(0);
  const [editorDirty, setEditorDirty] = useState(false);

  const editorRef = useRef<MarkdownEditorHandle | null>(null);
  const previewAbortRef = useRef<AbortController | null>(null);
  const saveInFlightRef = useRef(false);
  const autoSaveTimerRef = useRef<number | null>(null);
  const backupTimerRef = useRef<number | null>(null);

  useEffect(() => {
    let active = true;
    import("../components/MarkdownCodeEditor.tsx").then((mod) => {
      if (active) setEditorComponent(() => mod.MarkdownCodeEditor);
    });
    return () => { active = false; };
  }, []);

  function clearPendingTimers() {
    if (autoSaveTimerRef.current !== null) {
      window.clearTimeout(autoSaveTimerRef.current);
      autoSaveTimerRef.current = null;
    }
    if (backupTimerRef.current !== null) {
      window.clearTimeout(backupTimerRef.current);
      backupTimerRef.current = null;
    }
  }

  function syncFromSource(sourceText: string) {
    const parsed = parsePostSource(sourceText);
    setMeta(parsed.meta);
    setExtraLines(parsed.extraLines);
    setBody(parsed.body);
    setRawSource(sourceText);
    setEditorDirty(false);
    setDocResetKey((k) => k + 1);
  }

  function getLiveEditorText(): string {
    return editorRef.current?.getValue() ?? (rawMode ? rawSource : body);
  }

  function getLiveComposedSource(): string {
    const live = getLiveEditorText();
    return rawMode ? live : composePostSource(meta, live, extraLines);
  }

  const composedSource = useMemo(
    () => (rawMode ? rawSource : composePostSource(meta, body, extraLines)),
    [rawMode, rawSource, meta, body, extraLines],
  );
  const savedSource = post?.draft?.sourceMarkdown ?? "";
  const savedParsed = useMemo(() => parsePostSource(savedSource), [savedSource]);
  const savedAttachments = useMemo<DraftAttachmentSnapshot[]>(
    () => (post?.draft?.attachments ?? []).map((a) => ({ path: a.path, assetId: a.assetId })),
    [post],
  );

  const isDirty = Boolean(post) && (
    editorDirty
    || (rawMode
      ? rawSource !== savedSource
      : (!deepEqual(meta, savedParsed.meta) || body !== savedParsed.body))
    || !deepEqual(attachments, savedAttachments)
  );

  // 持有最新输入快照，确保自动保存异步返回时不覆盖保存期间新键入的内容
  const latestComposedRef = useRef(composedSource);
  const latestAttachmentsRef = useRef(attachments);
  latestComposedRef.current = composedSource;
  latestAttachmentsRef.current = attachments;

  useEffect(() => {
    return registerNavigationGuard(() =>
      isDirty ? "文章草稿尚有未同步到服务器的改动，确认离开写作台吗？（本地仍会保留防丢暂存）" : null,
    );
  }, [isDirty]);

  // 浏览标签页关闭/刷新兜底：立即同步写入本地防丢缓存并提示
  useEffect(() => {
    if (!isDirty || !post?.summary) return;
    const onBeforeUnload = (e: BeforeUnloadEvent) => {
      writeDraftBackup(post.summary!.id, {
        sourceMarkdown: getLiveComposedSource(),
        attachments: latestAttachmentsRef.current,
        baseDraftRevision: post.summary!.draftRevision,
        savedAt: Date.now(),
      });
      e.preventDefault();
      e.returnValue = "";
    };
    window.addEventListener("beforeunload", onBeforeUnload);
    return () => window.removeEventListener("beforeunload", onBeforeUnload);
  }, [isDirty, post]);

  // 1) 本地即时防丢缓存（300ms 防抖）
  useEffect(() => {
    if (!post?.summary || loading) return;
    if (!isDirty) {
      if (backupTimerRef.current !== null) {
        window.clearTimeout(backupTimerRef.current);
        backupTimerRef.current = null;
      }
      return;
    }
    // 用户主动开始新编辑时，收起旧的本地恢复提示条
    if (pendingBackup) setPendingBackup(null);

    const postId = post.summary.id;
    const baseRev = post.summary.draftRevision;
    backupTimerRef.current = window.setTimeout(() => {
      writeDraftBackup(postId, {
        sourceMarkdown: getLiveComposedSource(),
        attachments: latestAttachmentsRef.current,
        baseDraftRevision: baseRev,
        savedAt: Date.now(),
      });
    }, LOCAL_BACKUP_DEBOUNCE_MS);

    return () => {
      if (backupTimerRef.current !== null) {
        window.clearTimeout(backupTimerRef.current);
        backupTimerRef.current = null;
      }
    };
  }, [isDirty, composedSource, attachments, post, loading, pendingBackup]);

  // 2) 服务端静默自动保存（停顿 2 秒后触发）
  useEffect(() => {
    if (!post?.summary || loading || !isDirty) {
      if (autoSaveTimerRef.current !== null) {
        window.clearTimeout(autoSaveTimerRef.current);
        autoSaveTimerRef.current = null;
      }
      return;
    }
    if (conflictMsg || publishing || discarding || saving || pendingBackup) return;

    setAutoSaveStatus((prev) => (prev === "saving" ? prev : "pending"));
    autoSaveTimerRef.current = window.setTimeout(() => {
      autoSaveTimerRef.current = null;
      void saveDraft({ refreshPreview: showPreview, silent: true });
    }, AUTO_SAVE_DEBOUNCE_MS);

    return () => {
      if (autoSaveTimerRef.current !== null) {
        window.clearTimeout(autoSaveTimerRef.current);
        autoSaveTimerRef.current = null;
      }
    };
  }, [isDirty, composedSource, attachments, post, loading, conflictMsg, publishing, discarding, saving, showPreview, pendingBackup]);

  function toggleRawMode() {
    const liveText = getLiveEditorText();
    if (!rawMode) {
      setRawSource(composePostSource(meta, liveText, extraLines));
      setRawMode(true);
      setDocResetKey((k) => k + 1);
    } else {
      syncFromSource(liveText);
      setRawMode(false);
    }
  }

  async function runPreview(targetPost: EditorialPost, { force = false } = {}) {
    const summary = targetPost.summary;
    if (!summary) return;
    if (!force) {
      const cached = getCachedDraftPreview(summary.id, summary.draftRevision);
      if (cached) {
        setPreviewHtml(cached.html);
        setPreviewHeadings(cached.headings);
        return;
      }
    }
    previewAbortRef.current?.abort();
    const ctrl = new AbortController();
    previewAbortRef.current = ctrl;
    setPreviewLoading(true);
    try {
      const res = await editorialAdminClient.previewPostDraft(
        { id: summary.id, expectedEtag: summary.etag },
        { signal: ctrl.signal },
      );
      const payload = {
        html: res.html,
        headings: res.headings.map((h) => ({ id: h.id, label: h.label, level: h.level })),
      };
      setCachedDraftPreview(summary.id, res.draftRevision || summary.draftRevision, payload);
      setPreviewHtml(payload.html);
      setPreviewHeadings(payload.headings);
      setError("");
    } catch (err) {
      if (!isAbortError(err)) {
        const info = formatAdminError(err, "预览渲染失败");
        if (info.isConflict) setConflictMsg(info.message);
        else setError(info.message);
      }
    } finally {
      setPreviewLoading(false);
    }
  }

  async function loadPost(signal?: AbortSignal) {
    clearPendingTimers();
    setLoading(true);
    setError("");
    setConflictMsg("");
    setMetaDrawerOpen(false);
    setAutoSaveStatus("idle");
    setLastSavedAt(null);
    setPendingBackup(null);
    try {
      const res = await editorialAdminClient.getEditorialPost({ id }, { signal });
      if (!res.post) {
        setError("找不到这篇文章");
        setPost(null);
        return;
      }
      const serverSource = res.post.draft?.sourceMarkdown ?? "";
      const serverAtts = (res.post.draft?.attachments ?? []).map((a) => ({
        path: a.path,
        assetId: a.assetId,
      }));
      setPost(res.post);
      syncFromSource(serverSource);
      setAttachments(serverAtts);

      // 检测上次是否残留未同步到服务器的本地防丢缓存
      const backup = readDraftBackup(res.post.summary?.id || id);
      if (hasMeaningfulBackup(backup, serverSource, serverAtts)) {
        setPendingBackup(backup);
      } else if (backup) {
        clearDraftBackup(res.post.summary?.id || id);
      }

      if (res.post.summary) upsertEditorialSummary(res.post.summary);
      if (showPreview) void runPreview(res.post);
    } catch (err) {
      if (!isAbortError(err)) setError(formatAdminError(err, "加载文章失败").message);
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    const ctrl = new AbortController();
    void loadPost(ctrl.signal);
    return () => {
      clearPendingTimers();
      ctrl.abort();
      previewAbortRef.current?.abort();
    };
  }, [id]);

  async function saveDraft({
    refreshPreview = true,
    silent = false,
  } = {}): Promise<EditorialPost | null> {
    if (!post?.summary) return null;
    if (saveInFlightRef.current) return null;
    clearPendingTimers();

    const sentSource = getLiveComposedSource();
    const sentAttachments = latestAttachmentsRef.current;
    const currentlyDirty =
      sentSource !== (post.draft?.sourceMarkdown ?? "")
      || !deepEqual(
        sentAttachments,
        (post.draft?.attachments ?? []).map((a) => ({ path: a.path, assetId: a.assetId })),
      );

    if (!currentlyDirty) {
      if (refreshPreview && showPreview) await runPreview(post);
      return post;
    }

    saveInFlightRef.current = true;
    setSaving(true);
    setAutoSaveStatus("saving");
    setError("");
    setConflictMsg("");
    try {
      const res = await editorialAdminClient.updatePostDraft({
        mutation: makeMutation(post.summary.etag),
        id: post.summary.id,
        draft: {
          sourceMarkdown: sentSource,
          attachments: sentAttachments.map((a) => ({ path: a.path, assetId: a.assetId })),
        },
      });
      if (!res.post) return null;
      setPost(res.post);
      if (res.post.summary) upsertEditorialSummary(res.post.summary);

      // 仅当用户在保存请求往返期间未继续键入新内容时，同步表单并清理本地防丢缓存
      const unchangedWhileSaving =
        getLiveComposedSource() === sentSource
        && deepEqual(latestAttachmentsRef.current, sentAttachments);
      if (unchangedWhileSaving) {
        syncFromSource(res.post.draft?.sourceMarkdown ?? sentSource);
        setAttachments(
          (res.post.draft?.attachments ?? []).map((a) => ({ path: a.path, assetId: a.assetId })),
        );
        clearDraftBackup(post.summary.id);
        setLastSavedAt(new Date());
        setAutoSaveStatus("saved");
      } else {
        setAutoSaveStatus("pending");
      }

      if (!silent) pushToast("草稿已保存", "success");
      if (refreshPreview && showPreview) await runPreview(res.post);
      return res.post;
    } catch (err) {
      const info = formatAdminError(err, "保存草稿失败");
      setAutoSaveStatus("error");
      if (info.isConflict) setConflictMsg(info.message);
      else setError(info.message);
      return null;
    } finally {
      saveInFlightRef.current = false;
      setSaving(false);
    }
  }

  async function handlePublish() {
    if (!post?.summary) return;
    clearPendingTimers();
    setPublishing(true);
    setError("");
    setConflictMsg("");
    try {
      const latest = isDirty ? await saveDraft({ refreshPreview: false, silent: true }) : post;
      if (!latest?.summary) return;
      const res = await editorialAdminClient.publishPost({
        mutation: makeMutation(latest.summary.etag),
        id: latest.summary.id,
      });
      if (res.post) {
        const updated: EditorialPost = { ...latest, summary: res.post };
        setPost(updated);
        clearDraftBackup(res.post.id);
        upsertEditorialSummary(res.post);
        invalidatePublicCache(["posts:", "portfolio:projects:"]);
        pushToast("文章已发布上线", "success");
        if (showPreview) void runPreview(updated);
      }
    } catch (err) {
      const info = formatAdminError(err, "发布失败");
      if (info.isConflict) setConflictMsg(info.message);
      else setError(info.message);
    } finally {
      setPublishing(false);
    }
  }

  async function handleDiscardChanges() {
    if (!post?.summary || !post.summary.liveRevision) return;
    const ok = await requestConfirm({
      title: "放弃未发布改动",
      message: "确认放弃当前未同步到线上的所有草稿修改，并恢复为线上已发布版本？此操作不可撤销。",
      confirmText: "放弃改动并恢复",
      tone: "danger",
    });
    if (!ok) return;

    clearPendingTimers();
    const postId = post.summary.id;
    const serverHasUnpublished = post.summary.liveRevision !== post.summary.draftRevision;

    // 仅存在尚未同步到服务端的本地修改时，直接还原内存内容即可
    if (!serverHasUnpublished) {
      clearDraftBackup(postId);
      setPendingBackup(null);
      syncFromSource(savedSource);
      setAttachments(savedAttachments);
      setAutoSaveStatus("idle");
      pushToast("已放弃未保存改动，恢复为线上版本", "success");
      return;
    }

    setDiscarding(true);
    setError("");
    setConflictMsg("");
    try {
      const res = await editorialAdminClient.discardPostDraft({
        mutation: makeMutation(post.summary.etag),
        id: postId,
      });
      if (res.post) {
        clearDraftBackup(postId);
        setPendingBackup(null);
        setPost(res.post);
        syncFromSource(res.post.draft?.sourceMarkdown ?? "");
        setAttachments(
          (res.post.draft?.attachments ?? []).map((a) => ({ path: a.path, assetId: a.assetId })),
        );
        setAutoSaveStatus("idle");
        setLastSavedAt(null);
        if (res.post.summary) upsertEditorialSummary(res.post.summary);
        pushToast("已放弃未发布改动，恢复为线上版本", "success");
        if (showPreview) void runPreview(res.post, { force: true });
      }
    } catch (err) {
      const info = formatAdminError(err, "放弃改动失败");
      if (info.isConflict) setConflictMsg(info.message);
      else setError(info.message);
    } finally {
      setDiscarding(false);
    }
  }

  async function handleUnpublish() {
    if (!post?.summary) return;
    const ok = await requestConfirm({
      title: "撤回线上发布",
      message: "撤回后访客将暂时无法阅读此文，草稿原稿会完整保留。",
      confirmText: "确认撤回",
    });
    if (!ok) return;
    clearPendingTimers();
    setPublishing(true);
    setError("");
    try {
      const res = await editorialAdminClient.unpublishPost({
        mutation: makeMutation(post.summary.etag),
        id: post.summary.id,
      });
      if (res.post) {
        setPost({ ...post, summary: res.post });
        upsertEditorialSummary(res.post);
        invalidatePublicCache(["posts:", "portfolio:projects:"]);
        pushToast("已撤回为草稿", "success");
      }
    } catch (err) {
      const info = formatAdminError(err, "撤回失败");
      if (info.isConflict) setConflictMsg(info.message);
      else setError(info.message);
    } finally {
      setPublishing(false);
    }
  }

  async function handleDelete() {
    if (!post?.summary) return;
    const ok = await requestConfirm({
      title: "永久删除草稿",
      message: "删除后将无法找回这篇文章草稿，确认继续吗？",
      confirmText: "永久删除",
      tone: "danger",
    });
    if (!ok) return;
    clearPendingTimers();
    setPublishing(true);
    try {
      await editorialAdminClient.deletePost({
        mutation: makeMutation(post.summary.etag),
        id: post.summary.id,
      });
      clearDraftBackup(post.summary.id);
      removeEditorialSummary(post.summary.id);
      invalidatePublicCache(["posts:", "portfolio:projects:"]);
      pushToast("草稿已删除", "success");
      navigateAdmin({ page: "posts" }, { skipGuard: true });
    } catch (err) {
      setError(formatAdminError(err, "删除失败").message);
    } finally {
      setPublishing(false);
    }
  }

  function restoreLocalBackup() {
    if (!pendingBackup) return;
    syncFromSource(pendingBackup.sourceMarkdown);
    setAttachments(pendingBackup.attachments);
    setPendingBackup(null);
    pushToast("已恢复本地未保存内容，稍后将自动同步草稿", "info");
  }

  function dismissLocalBackup() {
    if (post?.summary?.id) clearDraftBackup(post.summary.id);
    setPendingBackup(null);
  }

  function bindAssetToPost(asset: Asset, insertMarkdown = true) {
    const existing = attachments.find((a) => a.assetId === asset.id);
    const path = existing ? existing.path : allocateAttachmentPath(asset.filename, attachments);
    if (!existing) {
      setAttachments((prev) =>
        prev.some((a) => a.assetId === asset.id) ? prev : [...prev, { path, assetId: asset.id }],
      );
    }
    if (insertMarkdown) {
      const alt = asset.filename.replace(/\.[^.]+$/, "");
      editorRef.current?.insertAtCursor(`\n![${alt}](${path})\n`);
    }
  }

  async function handleInlineFiles(files: File[]) {
    for (const file of files) {
      try {
        const uploaded = await uploadMediaAsset(file, { onProgress: setUploadState });
        bindAssetToPost(uploaded, true);
        pushToast(`插图已上传并插入：${uploaded.filename}`, "success");
      } catch (err) {
        pushToast(formatAdminError(err, `上传 ${file.name} 失败`).message, "error");
      } finally {
        setUploadState(null);
      }
    }
  }

  const summary = post?.summary;
  const slug = summary?.draftLink?.slug || "";
  const isLive = Boolean(summary?.liveRevision);
  const hasUnpublishedChanges = isLive && summary?.liveRevision !== summary?.draftRevision;
  const canDiscard = isLive && (hasUnpublishedChanges || isDirty);
  const busy = saving || publishing || discarding;

  const autoSaveNote = (() => {
    if (saving || autoSaveStatus === "saving") return { cls: "is-saving", text: "正在自动保存…" };
    if (autoSaveStatus === "error") return { cls: "is-error", text: "自动保存失败，已暂存本地" };
    if (isDirty) return { cls: "", text: "将自动保存草稿…" };
    if (autoSaveStatus === "saved" && lastSavedAt) {
      return { cls: "is-saved", text: `已自动保存 ${formatClock(lastSavedAt)}` };
    }
    return null;
  })();

  return (
    <section>
      <div class="adm-page-head" style="margin-bottom:12px">
        <div class="adm-row" style="gap:10px">
          <button type="button" class="adm-btn is-sm" onClick={() => navigateAdmin({ page: "posts" })}>
            <AdminIcon name="arrow-left" size={14} />
            <span>返回文章列表</span>
          </button>
          {summary && (
            <span class={`adm-pill ${isLive ? (hasUnpublishedChanges ? "is-warning" : "is-success") : ""}`}>
              {isLive ? (hasUnpublishedChanges ? "有未发布改动" : "已同步线上") : "草稿"}
            </span>
          )}
          {autoSaveNote && (
            <span class={`adm-autosave-note ${autoSaveNote.cls}`} data-autosave-status>
              {autoSaveNote.cls === "is-saved" && <AdminIcon name="check" size={13} />}
              <span>{autoSaveNote.text}</span>
            </span>
          )}
        </div>

        <div class="adm-head-actions">
          {!rawMode && post && (
            <button
              type="button"
              class="adm-btn is-sm"
              onClick={() => setMetaDrawerOpen(true)}
              data-open-post-meta
            >
              <AdminIcon name="sliders" size={14} />
              <span>文章信息</span>
            </button>
          )}
          <button
            type="button"
            class="adm-btn is-sm"
            onClick={() => {
              const next = !showPreview;
              setShowPreview(next);
              if (next && post) void runPreview(post);
            }}
          >
            <AdminIcon name="eye" size={14} />
            <span>{showPreview ? "隐藏预览" : "分栏预览"}</span>
          </button>
          <button
            type="button"
            class="adm-btn is-sm"
            disabled={!isDirty || busy || !summary}
            onClick={() => void saveDraft({ refreshPreview: true, silent: false })}
            data-save-draft
          >
            {saving ? "保存中…" : "保存草稿 (⌘S)"}
          </button>
          {canDiscard && (
            <button
              type="button"
              class="adm-btn is-sm is-ghost"
              disabled={busy}
              onClick={() => void handleDiscardChanges()}
              data-discard-draft
            >
              <AdminIcon name="undo" size={13} />
              <span>{discarding ? "恢复中…" : "放弃改动"}</span>
            </button>
          )}
          <button
            type="button"
            class="adm-btn is-sm is-primary"
            disabled={busy || !summary}
            onClick={() => void handlePublish()}
            data-publish-post
          >
            {publishing ? "发布中…" : isLive ? "更新线上版本" : "发布上线"}
          </button>
          {isLive ? (
            <>
              <a
                class="adm-btn is-sm is-ghost"
                href={resolveSiteUrl(`articles/${slug}/`)}
                target="_blank"
                rel="noopener noreferrer"
              >
                <span>线上页</span>
                <AdminIcon name="external" size={13} />
              </a>
              <button type="button" class="adm-btn is-sm is-ghost" disabled={busy} onClick={() => void handleUnpublish()}>
                撤回
              </button>
            </>
          ) : (
            summary && (
              <button type="button" class="adm-icon-btn is-danger" title="删除草稿" disabled={busy} onClick={() => void handleDelete()}>
                <AdminIcon name="trash" size={14} />
              </button>
            )
          )}
        </div>
      </div>

      <ConflictBanner message={conflictMsg} onReload={() => void loadPost()} onDismiss={() => setConflictMsg("")} />
      {error && <div class="adm-alert is-danger">{error}</div>}
      {uploadState && (
        <div class="adm-alert is-info">
          正在{uploadState.stage === "optimizing" ? "优化" : "上传"}插图（{uploadState.percent}%）…
        </div>
      )}

      {pendingBackup && (
        <div class="adm-alert is-warning" style="display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap" data-backup-banner>
          <span>
            检测到本机上次未同步的草稿备份（{formatClock(new Date(pendingBackup.savedAt))}），是否恢复？
          </span>
          <div class="adm-row" style="gap:6px">
            <button type="button" class="adm-btn is-xs is-primary" onClick={restoreLocalBackup} data-restore-backup>
              恢复未保存内容
            </button>
            <button type="button" class="adm-btn is-xs is-ghost" onClick={dismissLocalBackup} data-dismiss-backup>
              忽略
            </button>
          </div>
        </div>
      )}

      {loading ? (
        <div class="adm-empty">正在打开写作台…</div>
      ) : !post ? (
        <div class="adm-empty">无法加载该文章</div>
      ) : (
        <>
          {/* 写作优先：顶部仅保留文章标题 + 一行弱化元信息入口 */}
          {!rawMode && (
            <div class="adm-title-strip">
              <input
                class="adm-title-hero-input"
                placeholder="输入文章标题…"
                value={meta.title}
                onInput={(e) => setMeta({ ...meta, title: (e.currentTarget as HTMLInputElement).value })}
                data-post-title-input
              />
              <button
                type="button"
                class="adm-meta-whisper"
                onClick={() => setMetaDrawerOpen(true)}
                data-meta-whisper
              >
                <span class="adm-meta-whisper-items">
                  <span>{meta.date || todayISO()}</span>
                  {meta.tags.length > 0 ? (
                    meta.tags.slice(0, 4).map((t) => (
                      <span key={t} class="adm-meta-whisper-tag">#{t}</span>
                    ))
                  ) : (
                    <span>未设标签</span>
                  )}
                  <span>·</span>
                  <span style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap;max-width:340px">
                    {meta.description ? meta.description : "暂未填写摘要"}
                  </span>
                </span>
                <span class="adm-meta-whisper-cta">
                  <span>日期 · 摘要 · 标签</span>
                  <AdminIcon name="chevron-right" size={13} />
                </span>
              </button>
            </div>
          )}

          <div class={`adm-editor-split${showPreview ? "" : " is-editor-only"}`}>
            <div>
              <div class="adm-md-toolbar">
                <div class="adm-row" style="gap:4px">
                  <button type="button" class="adm-btn is-xs is-ghost" onClick={() => editorRef.current?.insertAtCursor("\n## 小节标题\n")}>H2</button>
                  <button type="button" class="adm-btn is-xs is-ghost" onClick={() => editorRef.current?.insertAtCursor("**加粗文字**")}>B</button>
                  <button type="button" class="adm-btn is-xs is-ghost" onClick={() => editorRef.current?.insertAtCursor("\n```go\n\n```\n")}>代码块</button>
                  <button type="button" class="adm-btn is-xs is-ghost" onClick={() => editorRef.current?.insertAtCursor("\n::: tip 提示\n这里写补充说明\n:::\n")}>提示块</button>
                  <button type="button" class="adm-btn is-xs is-ghost" onClick={() => setPickerOpen(true)}>
                    <AdminIcon name="image" size={13} />
                    <span>插图</span>
                  </button>
                </div>
                <button type="button" class="adm-btn is-xs is-ghost" onClick={toggleRawMode}>
                  <AdminIcon name="code" size={13} />
                  <span>{rawMode ? "切回简洁模式" : "YAML 源码"}</span>
                </button>
              </div>

              {EditorComponent ? (
                <EditorComponent
                  value={rawMode ? rawSource : body}
                  resetKey={docResetKey}
                  onDocActivity={() => {
                    if (!editorDirty) setEditorDirty(true);
                  }}
                  onChange={(val) => {
                    if (rawMode) {
                      setRawSource(val);
                      setEditorDirty(val !== savedSource);
                    } else {
                      setBody(val);
                      setEditorDirty(val !== savedParsed.body);
                    }
                  }}
                  onSaveShortcut={() => void saveDraft({ refreshPreview: true, silent: false })}
                  onDropOrPasteFiles={(files) => void handleInlineFiles(files)}
                  editorRef={editorRef}
                />
              ) : (
                <div class="adm-empty">正在加载编辑器…</div>
              )}

              <div class="adm-attachments-bar">
                <div class="adm-toolbar" style="margin-bottom:0">
                  <div class="adm-row">
                    <strong>文中插图（{attachments.length}）</strong>
                    <span class="adm-subtle">可直接拖拽或粘贴图片到正文区</span>
                  </div>
                  <button type="button" class="adm-btn is-xs" onClick={() => setPickerOpen(true)}>
                    <AdminIcon name="plus" size={13} />
                    <span>上传 / 选择插图</span>
                  </button>
                </div>
                {attachments.length > 0 && (
                  <div class="adm-attach-chips">
                    {attachments.map((att, idx) => (
                      <span key={`${att.assetId}-${idx}`} class="adm-attach-chip">
                        <AttachmentMiniThumb assetId={att.assetId} />
                        <span>{att.path}</span>
                        <button
                          type="button"
                          class="adm-btn is-xs is-ghost"
                          onClick={() => editorRef.current?.insertAtCursor(`![${att.path}](${att.path})`)}
                        >
                          插入
                        </button>
                        <button
                          type="button"
                          class="adm-toast-close"
                          aria-label={`移除 ${att.path}`}
                          onClick={() => setAttachments((prev) => prev.filter((_, i) => i !== idx))}
                        >
                          ×
                        </button>
                      </span>
                    ))}
                  </div>
                )}
              </div>
            </div>

            {showPreview && (
              <PreviewPane
                date={meta.date || todayISO()}
                title={meta.title || summary?.draftLink?.title || "未命名文章"}
                tags={meta.tags}
                isDirty={isDirty}
                previewLoading={previewLoading}
                saving={saving}
                previewHeadings={previewHeadings}
                previewHtml={previewHtml}
                onRefresh={() => {
                  if (isDirty) void saveDraft({ refreshPreview: true, silent: false });
                  else if (post) void runPreview(post, { force: true });
                }}
              />
            )}
          </div>
        </>
      )}

      {/* 弱化退居抽屉的文章附属信息：展示日期、摘要描述、标签与公开链接 */}
      <SlideDrawer
        open={metaDrawerOpen}
        title="文章信息设置"
        subtitle="发布归档与搜索展示所需的辅助元信息，修改后会自动保存草稿"
        onClose={() => setMetaDrawerOpen(false)}
        footer={
          <button type="button" class="adm-btn is-primary" onClick={() => setMetaDrawerOpen(false)}>
            完成
          </button>
        }
      >
        <div class="adm-field" style="margin-bottom:16px">
          <label for="post-meta-date">展示日期</label>
          <input
            id="post-meta-date"
            type="date"
            class="adm-input"
            style="max-width:220px"
            value={meta.date}
            onInput={(e) => setMeta({ ...meta, date: (e.currentTarget as HTMLInputElement).value })}
          />
          <p class="adm-help">用于文章归档排序、月历热力点与 RSS 发布日期。</p>
        </div>

        <div class="adm-field" style="margin-bottom:16px">
          <label for="post-meta-desc">摘要描述</label>
          <textarea
            id="post-meta-desc"
            class="adm-textarea"
            rows={4}
            placeholder="一句话概括这篇内容，会显示在阅览室列表与分享卡片中…"
            value={meta.description}
            onInput={(e) => setMeta({ ...meta, description: (e.currentTarget as HTMLTextAreaElement).value })}
          />
        </div>

        <div class="adm-field" style="margin-bottom:16px">
          <label>文章标签</label>
          <TagInput
            values={meta.tags}
            onChange={(tags) => setMeta({ ...meta, tags })}
            placeholder="输入标签后回车添加…"
          />
        </div>

        {slug && (
          <div class="adm-field">
            <label>公开访问路径</label>
            <div class="adm-input" style="font-family:var(--adm-mono);font-size:12.5px;color:var(--adm-muted);background:var(--adm-surface-soft)">
              /articles/{slug}/
            </div>
            <p class="adm-help">文章创建后路径保持永久稳定，避免历史外部链接失效。</p>
          </div>
        )}
      </SlideDrawer>

      <MediaPickerModal
        open={pickerOpen}
        title="选择或上传文章插图"
        acceptPrefix="image/"
        acceptAttr="image/*"
        onClose={() => setPickerOpen(false)}
        onSelect={(asset) => {
          setPickerOpen(false);
          bindAssetToPost(asset, true);
        }}
      />
    </section>
  );
}
