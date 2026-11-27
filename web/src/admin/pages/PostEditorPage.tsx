/**
 * 文章写作与服务端真预览工作台（/admin/posts/:id）：
 * - 动态懒加载 CodeMirror 6，支持 ⌘S 保存与拖拽/粘贴图片 R2 直传；
 * - 服务端 PreviewPostDraft 结果按 postId:draftRevision 缓存，未改稿切预览 0 请求；
 * - 保存/发布/撤回均原地更新摘要缓存并定向清理访客端文章缓存。
 */
import { useEffect, useRef, useState } from "preact/hooks";
import type { Asset } from "../../gen/closuredesk/media/v1/admin_pb.ts";
import type { EditorialPost } from "../../gen/closuredesk/publishing/v1/editorial_pb.ts";
import { ConflictBanner } from "../components/ConflictBanner.tsx";
import type { MarkdownEditorHandle } from "../components/MarkdownCodeEditor.tsx";
import { MediaPickerModal } from "../components/MediaPickerModal.tsx";
import { pushToast } from "../components/Toast.tsx";
import { resolveSiteUrl } from "../lib/base.ts";
import {
  getCachedDraftPreview,
  invalidatePublicCache,
  setCachedDraftPreview,
} from "../lib/cache.ts";
import { removeEditorialSummary, upsertEditorialSummary } from "../lib/editorial-store.ts";
import { deepEqual } from "../lib/field-mask.ts";
import { navigateAdmin, registerNavigationGuard } from "../lib/router.ts";
import { editorialAdminClient, formatAdminError, isAbortError, makeMutation } from "../lib/rpc.ts";
import { uploadMediaAsset, type UploadProgress } from "../lib/upload.ts";

interface DraftAttachment {
  path: string;
  assetId: string;
}

/** 清理文件名生成合法的文章相对附件路径，并在重名时追加序号。 */
function allocateAttachmentPath(filename: string, existing: DraftAttachment[]): string {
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

export function PostEditorPage({ id }: { id: string }) {
  const [EditorComponent, setEditorComponent] = useState<typeof import("../components/MarkdownCodeEditor.tsx").MarkdownCodeEditor | null>(null);
  const [post, setPost] = useState<EditorialPost | null>(null);
  const [source, setSource] = useState("");
  const [attachments, setAttachments] = useState<DraftAttachment[]>([]);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [publishing, setPublishing] = useState(false);
  const [previewLoading, setPreviewLoading] = useState(false);
  const [showPreview, setShowPreview] = useState(true);
  const [previewHtml, setPreviewHtml] = useState("");
  const [previewHeadings, setPreviewHeadings] = useState<Array<{ id: string; label: string; level: number }>>([]);
  const [error, setError] = useState("");
  const [conflictMsg, setConflictMsg] = useState("");
  const [pickerOpen, setPickerOpen] = useState(false);
  const [uploadState, setUploadState] = useState<UploadProgress | null>(null);
  const editorRef = useRef<MarkdownEditorHandle | null>(null);
  const previewAbortRef = useRef<AbortController | null>(null);

  // 懒加载 CodeMirror 6 代码块，避免污染其他后台页面首屏体积。
  useEffect(() => {
    let active = true;
    import("../components/MarkdownCodeEditor.tsx").then((mod) => {
      if (active) setEditorComponent(() => mod.MarkdownCodeEditor);
    });
    return () => { active = false; };
  }, []);

  const savedSource = post?.draft?.sourceMarkdown ?? "";
  const savedAttachments: DraftAttachment[] = (post?.draft?.attachments ?? []).map((a) => ({
    path: a.path,
    assetId: a.assetId,
  }));
  const isDirty = Boolean(post) && (source !== savedSource || !deepEqual(attachments, savedAttachments));

  useEffect(() => {
    return registerNavigationGuard(() =>
      isDirty ? "文章草稿尚有未保存改动，确认离开编辑页吗？" : null,
    );
  }, [isDirty]);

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
        const info = formatAdminError(err, "服务端预览渲染失败");
        if (info.isConflict) setConflictMsg(info.message);
        else setError(info.message);
      }
    } finally {
      setPreviewLoading(false);
    }
  }

  async function loadPost(signal?: AbortSignal) {
    setLoading(true);
    setError("");
    setConflictMsg("");
    try {
      const res = await editorialAdminClient.getEditorialPost({ id }, { signal });
      if (!res.post) {
        setError("找不到这篇文章");
        setPost(null);
        return;
      }
      setPost(res.post);
      setSource(res.post.draft?.sourceMarkdown ?? "");
      setAttachments(
        (res.post.draft?.attachments ?? []).map((a) => ({ path: a.path, assetId: a.assetId })),
      );
      if (res.post.summary) upsertEditorialSummary(res.post.summary);
      if (showPreview) {
        void runPreview(res.post);
      }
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
      ctrl.abort();
      previewAbortRef.current?.abort();
    };
  }, [id]);

  /** 保存草稿并返回最新聚合；无脏数据时直接返回当前 post，不发空请求。 */
  async function saveDraft({ refreshPreview = true } = {}): Promise<EditorialPost | null> {
    if (!post?.summary) return null;
    if (!isDirty) {
      if (refreshPreview && showPreview) {
        await runPreview(post);
      }
      return post;
    }
    setSaving(true);
    setError("");
    setConflictMsg("");
    try {
      const res = await editorialAdminClient.updatePostDraft({
        mutation: makeMutation(post.summary.etag),
        id: post.summary.id,
        draft: {
          sourceMarkdown: source,
          attachments: attachments.map((a) => ({ path: a.path, assetId: a.assetId })),
        },
      });
      if (!res.post) return null;
      setPost(res.post);
      setSource(res.post.draft?.sourceMarkdown ?? "");
      setAttachments((res.post.draft?.attachments ?? []).map((a) => ({ path: a.path, assetId: a.assetId })));
      if (res.post.summary) upsertEditorialSummary(res.post.summary);
      pushToast("草稿已保存", "success");
      if (refreshPreview && showPreview) {
        await runPreview(res.post);
      }
      return res.post;
    } catch (err) {
      const info = formatAdminError(err, "保存草稿失败");
      if (info.isConflict) setConflictMsg(info.message);
      else setError(info.message);
      return null;
    } finally {
      setSaving(false);
    }
  }

  async function handlePublish() {
    if (!post?.summary) return;
    setPublishing(true);
    setError("");
    setConflictMsg("");
    try {
      const latest = isDirty ? await saveDraft({ refreshPreview: false }) : post;
      if (!latest?.summary) return;
      const res = await editorialAdminClient.publishPost({
        mutation: makeMutation(latest.summary.etag),
        id: latest.summary.id,
      });
      if (res.post) {
        const updated: EditorialPost = { ...latest, summary: res.post };
        setPost(updated);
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

  async function handleUnpublish() {
    if (!post?.summary || !window.confirm("确认撤回本文的公开发布状态？撤回后草稿将保留。")) return;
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
        pushToast("文章已撤回为草稿", "success");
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
    if (!window.confirm("永久删除这篇草稿？删除后该 slug 将被墓碑保留。")) return;
    setPublishing(true);
    try {
      await editorialAdminClient.deletePost({
        mutation: makeMutation(post.summary.etag),
        id: post.summary.id,
      });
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

  function bindAssetToPost(asset: Asset, insertMarkdown = true) {
    setAttachments((prev) => {
      const existing = prev.find((a) => a.assetId === asset.id);
      const path = existing ? existing.path : allocateAttachmentPath(asset.filename, prev);
      if (insertMarkdown) {
        const alt = asset.filename.replace(/\.[^.]+$/, "");
        editorRef.current?.insertAtCursor(`\n![${alt}](${path})\n`);
      }
      return existing ? prev : [...prev, { path, assetId: asset.id }];
    });
  }

  async function handleInlineFiles(files: File[]) {
    for (const file of files) {
      try {
        const uploaded = await uploadMediaAsset(file, { onProgress: setUploadState });
        bindAssetToPost(uploaded, true);
        pushToast(`图片已上传并插入：${uploaded.filename}`, "success");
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

  return (
    <section>
      <div class="adm-page-head">
        <div>
          <div class="adm-row" style="margin-bottom:4px">
            <button
              type="button"
              class="adm-btn is-sm is-ghost"
              onClick={() => navigateAdmin({ page: "posts" })}
            >
              ← 返回列表
            </button>
            {slug && <span class="adm-pill">/{slug}</span>}
            {summary && (
              <span class={`adm-pill ${isLive ? (hasUnpublishedChanges ? "is-warning" : "is-success") : ""}`}>
                {isLive ? (hasUnpublishedChanges ? "草稿有未发布改动" : "已同步线上") : "未发布草稿"}
              </span>
            )}
            {isDirty && <span class="adm-pill is-accent">未保存</span>}
          </div>
          <h2>{summary?.draftLink?.title || slug || "文章编辑器"}</h2>
        </div>

        <div class="adm-head-actions">
          <button
            type="button"
            class="adm-btn"
            onClick={() => {
              const next = !showPreview;
              setShowPreview(next);
              if (next && post) void runPreview(post);
            }}
          >
            {showPreview ? "隐藏预览" : "分栏预览"}
          </button>
          <button
            type="button"
            class="adm-btn"
            disabled={!isDirty || saving || !summary}
            onClick={() => void saveDraft({ refreshPreview: true })}
            data-save-draft
          >
            {saving ? "保存中…" : "保存草稿 (⌘S)"}
          </button>
          <button
            type="button"
            class="adm-btn is-primary"
            disabled={publishing || saving || !summary}
            onClick={() => void handlePublish()}
            data-publish-post
          >
            {publishing ? "发布中…" : isLive ? "重新发布" : "发布上线"}
          </button>
          {isLive ? (
            <>
              <a
                class="adm-btn is-ghost"
                href={resolveSiteUrl(`articles/${slug}/`)}
                target="_blank"
                rel="noopener noreferrer"
              >
                线上页 ↗
              </a>
              <button type="button" class="adm-btn" disabled={publishing} onClick={() => void handleUnpublish()}>
                撤回
              </button>
            </>
          ) : (
            summary && (
              <button type="button" class="adm-btn is-danger" disabled={publishing} onClick={() => void handleDelete()}>
                删除草稿
              </button>
            )
          )}
        </div>
      </div>

      <ConflictBanner
        message={conflictMsg}
        onReload={() => void loadPost()}
        onDismiss={() => setConflictMsg("")}
      />
      {error && <div class="adm-alert is-danger">{error}</div>}
      {uploadState && (
        <div class="adm-alert is-info">
          正在上传插图到 R2（{uploadState.stage} · {uploadState.percent}%）…
        </div>
      )}

      {loading ? (
        <div class="adm-empty">正在读取草稿原稿…</div>
      ) : !post ? (
        <div class="adm-empty">无法加载该文章</div>
      ) : (
        <div class={`adm-editor-split${showPreview ? "" : " is-editor-only"}`}>
          <div>
            {EditorComponent ? (
              <EditorComponent
                value={source}
                onChange={setSource}
                onSaveShortcut={() => void saveDraft({ refreshPreview: true })}
                onDropOrPasteFiles={(files) => void handleInlineFiles(files)}
                editorRef={editorRef}
              />
            ) : (
              <div class="adm-empty">正在加载 Markdown 编辑器…</div>
            )}

            <div class="adm-attachments-bar">
              <div class="adm-toolbar" style="margin-bottom:0">
                <div>
                  <strong>文章绑定附件（{attachments.length}）</strong>
                  <span class="adm-muted" style="margin-left:8px">
                    可直接拖拽/粘贴图片到编辑器，或从 R2 媒体库挑选绑定
                  </span>
                </div>
                <button type="button" class="adm-btn is-sm" onClick={() => setPickerOpen(true)}>
                  + 上传 / 绑定图片
                </button>
              </div>
              {attachments.length > 0 && (
                <div class="adm-attach-chips">
                  {attachments.map((att, idx) => (
                    <span key={`${att.assetId}-${idx}`} class="adm-attach-chip">
                      <span>{att.path}</span>
                      <button
                        type="button"
                        class="adm-btn is-sm is-ghost"
                        style="padding:1px 6px"
                        onClick={() => editorRef.current?.insertAtCursor(`![${att.path}](${att.path})`)}
                      >
                        插入
                      </button>
                      <button
                        type="button"
                        class="adm-toast-close"
                        aria-label={`解绑 ${att.path}`}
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
            <aside class="adm-preview-pane" aria-label="服务端真预览" data-preview-pane>
              <div class="adm-toolbar">
                <div class="adm-row">
                  <strong>服务端真预览</strong>
                  {isDirty && <span class="adm-pill is-warning">存在未保存编辑，保存后更新预览</span>}
                </div>
                <button
                  type="button"
                  class="adm-btn is-sm"
                  disabled={previewLoading || saving}
                  onClick={() => {
                    if (isDirty) void saveDraft({ refreshPreview: true });
                    else if (post) void runPreview(post, { force: true });
                  }}
                  data-refresh-preview
                >
                  {previewLoading ? "渲染中…" : isDirty ? "保存并预览" : "刷新预览"}
                </button>
              </div>
              {previewHeadings.length > 0 && (
                <div class="adm-alert is-info" style="font-size:12px">
                  目录大纲：{previewHeadings.map((h) => h.label).join(" · ")}
                </div>
              )}
              {previewHtml ? (
                <div class="post-body" dangerouslySetInnerHTML={{ __html: previewHtml }} />
              ) : (
                <p class="adm-empty">
                  {previewLoading ? "正在由 Go 后端渲染 Markdown…" : "点击「保存并预览」查看与线上完全一致的渲染效果"}
                </p>
              )}
            </aside>
          )}
        </div>
      )}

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
