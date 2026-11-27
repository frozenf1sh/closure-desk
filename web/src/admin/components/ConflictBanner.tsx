/**
 * 内容更新冲突提示条：用自然语言引导刷新最新版本，不暴露 ETag 等工程术语。
 */
export function ConflictBanner({
  message,
  onReload,
  onDismiss,
}: {
  message: string;
  onReload: () => void;
  onDismiss?: () => void;
}) {
  if (!message) return null;
  return (
    <div class="adm-banner" role="alert">
      <div class="adm-banner-body">
        <strong>这份内容刚在其他标签页被更新过</strong>
        <span>{message}</span>
      </div>
      <div class="adm-banner-actions">
        <button type="button" class="adm-btn is-sm is-primary" onClick={onReload}>
          加载最新内容
        </button>
        {onDismiss && (
          <button type="button" class="adm-btn is-sm is-ghost" onClick={onDismiss}>
            稍后处理
          </button>
        )}
      </div>
    </div>
  );
}
