/**
 * 写作台阅览室真预览分栏与文中插图缩略条。
 */
import { memo } from "preact/compat";
import { useEffect, useRef, useState } from "preact/hooks";
import { renderMathInElement } from "../../../domains/publishing/math.ts";
import type { DraftAttachmentSnapshot } from "../../shared/lib/draft-backup.ts";
import { resolveAdminAssetPreview } from "../../shared/lib/media-preview.ts";
import { AdminIcon } from "../../shared/ui/AdminIcons.tsx";
import { IMAGE_SIZE_PRESETS, type ImageSizePreset } from "./editor-utils.ts";

export function AttachmentMiniThumb({ assetId }: { assetId: string }) {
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

export function AttachmentsBar({
  attachments,
  imageSizePreset,
  onChangeImageSizePreset,
  onOpenPicker,
  onInsert,
  onRemove,
}: {
  attachments: DraftAttachmentSnapshot[];
  imageSizePreset: ImageSizePreset;
  onChangeImageSizePreset: (size: ImageSizePreset) => void;
  onOpenPicker: () => void;
  onInsert: (path: string) => void;
  onRemove: (idx: number) => void;
}) {
  return (
    <div class="adm-attachments-bar">
      <div class="adm-toolbar" style="margin-bottom:0;gap:8px;flex-wrap:wrap">
        <div class="adm-row" style="flex-wrap:wrap">
          <strong>文中插图（{attachments.length}）</strong>
          <span class="adm-subtle">支持拖拽/粘贴图片，以及 <code>![说明|50%](图)</code> / <code>|480</code> 自定义尺寸</span>
        </div>
        <div class="adm-row" style="gap:8px;flex-wrap:wrap">
          <div class="adm-img-size-group" role="group" aria-label="插图默认宽度预设">
            {IMAGE_SIZE_PRESETS.map((preset) => (
              <button
                key={preset.label}
                type="button"
                class={`adm-img-size-btn${imageSizePreset === preset.value ? " is-active" : ""}`}
                aria-pressed={imageSizePreset === preset.value}
                onClick={() => onChangeImageSizePreset(preset.value)}
              >
                {preset.label}
              </button>
            ))}
          </div>
          <button type="button" class="adm-btn is-xs" onClick={onOpenPicker}>
            <AdminIcon name="plus" size={13} />
            <span>上传 / 选择插图</span>
          </button>
        </div>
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
                onClick={() => onInsert(att.path)}
              >
                插入
              </button>
              <button
                type="button"
                class="adm-toast-close"
                aria-label={`移除 ${att.path}`}
                onClick={() => onRemove(idx)}
              >
                ×
              </button>
            </span>
          ))}
        </div>
      )}
    </div>
  );
}

export const PreviewPane = memo(function PreviewPane({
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
  const bodyRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!previewHtml || !bodyRef.current) return;
    void renderMathInElement(bodyRef.current);
  }, [previewHtml]);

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
        // 服务端 goldmark + 策略清洗器输出的可信预览 HTML。
        <div ref={bodyRef} class="post-body" dangerouslySetInnerHTML={{ __html: previewHtml }} />
      ) : (
        <p class="adm-empty">
          {previewLoading ? "正在生成阅览室预览…" : "保存草稿后即可查看与线上一致的排版效果"}
        </p>
      )}
    </aside>
  );
});
