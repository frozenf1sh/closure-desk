/**
 * 乐观锁 ETag 并发冲突与统一操作错误横幅组件。
 */
export function ConflictBanner({
  message,
  onReload,
  onDismiss,
}: {
  message: string;
  onReload?: () => void;
  onDismiss?: () => void;
}) {
  if (!message) return null;
  return (
    <div class="adm-banner is-warning" role="alert">
      <div class="adm-banner-body">
        <strong>版本冲突</strong>
        <span>{message}</span>
      </div>
      <div class="adm-banner-actions">
        {onReload && (
          <button type="button" class="adm-btn is-primary is-sm" onClick={onReload}>
            拉取最新版本
          </button>
        )}
        {onDismiss && (
          <button type="button" class="adm-btn is-sm" onClick={onDismiss}>
            忽略
          </button>
        )}
      </div>
    </div>
  );
}
