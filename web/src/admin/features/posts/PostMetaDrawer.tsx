/**
 * 写作台右侧文章信息抽屉（展示日期、摘要描述、标签与只读公开路径）。
 */
import type { PostMeta } from "../../shared/lib/frontmatter.ts";
import { SlideDrawer } from "../../shared/ui/SlideDrawer.tsx";
import { TagInput } from "../../shared/ui/TagInput.tsx";

export function PostMetaDrawer({
  open,
  meta,
  slug,
  onChange,
  onClose,
}: {
  open: boolean;
  meta: PostMeta;
  slug: string;
  onChange: (next: PostMeta) => void;
  onClose: () => void;
}) {
  return (
    <SlideDrawer
      open={open}
      title="文章信息设置"
      subtitle="发布归档与搜索展示所需的辅助元信息，修改后会自动保存草稿"
      onClose={onClose}
      footer={
        <button type="button" class="adm-btn is-primary" onClick={onClose}>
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
          onInput={(e) => onChange({ ...meta, date: (e.currentTarget as HTMLInputElement).value })}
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
          onInput={(e) => onChange({ ...meta, description: (e.currentTarget as HTMLTextAreaElement).value })}
        />
      </div>

      <div class="adm-field" style="margin-bottom:16px">
        <label>文章标签</label>
        <TagInput
          values={meta.tags}
          onChange={(tags) => onChange({ ...meta, tags })}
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
  );
}
