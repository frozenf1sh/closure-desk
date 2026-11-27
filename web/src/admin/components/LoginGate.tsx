/**
 * 管理后台认证守卫页面：
 * - 自动根据单飞 GET /auth/session 的响应展示 OIDC 登录或本地回环开发者登录按钮；
 * - 未配置任何认证方式时清晰给出服务端启动提示。
 */
import { useState } from "preact/hooks";
import { loginWithDevMode, loadSession, startOidcLogin, type AuthState } from "../lib/auth.ts";
import { resolveSiteUrl } from "../lib/base.ts";

export function LoginGate({ auth }: { auth: AuthState }) {
  const [busy, setBusy] = useState(false);
  const [localError, setLocalError] = useState("");

  async function handleDevLogin() {
    setBusy(true);
    setLocalError("");
    try {
      await loginWithDevMode();
    } catch (err) {
      setLocalError(err instanceof Error ? err.message : "开发登录失败");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div class="adm-login-wrap">
      <section class="adm-login-card">
        <div class="adm-login-kicker">CLOSURE.DESK // ADMIN CONSOLE</div>
        <h1>管理工作台</h1>
        <p class="adm-muted">
          管理文章草稿、书桌资料、项目履历、画廊展陈、塞壬曲库与 R2 媒体资产。
        </p>

        {auth.status === "loading" && (
          <div class="adm-login-state">正在核验管理员会话…</div>
        )}

        {auth.status === "error" && (
          <div class="adm-alert is-danger">
            <p>{auth.error}</p>
            <button type="button" class="adm-btn" onClick={() => void loadSession({ force: true })}>
              重试连接
            </button>
          </div>
        )}

        {auth.status === "unauthenticated" && auth.authMode === "disabled" && (
          <div class="adm-alert is-warning">
            <strong>后端尚未启用管理员认证</strong>
            <p>
              本地联调请为 Go 后端配置 <code>DEV_ADMIN_AUTH=1</code>（仅限回环地址）；生产环境请配置 HTTPS OIDC 环境变量。
            </p>
          </div>
        )}

        {auth.status === "unauthenticated" && auth.authMode === "dev" && (
          <div class="adm-login-actions">
            <div class="adm-alert is-info">
              当前为本地回环开发模式（<code>DEV_ADMIN_AUTH=1</code>），仍完整执行服务端数据库会话、Origin 与 CSRF 校验。
            </div>
            {localError && <div class="adm-alert is-danger">{localError}</div>}
            <button
              type="button"
              class="adm-btn is-primary is-lg"
              disabled={busy}
              onClick={handleDevLogin}
              data-dev-login
            >
              {busy ? "正在建立本地会话…" : "本地开发者一键登录"}
            </button>
          </div>
        )}

        {auth.status === "unauthenticated" && (auth.authMode === "oidc" || auth.authMode === "unknown") && (
          <div class="adm-login-actions">
            <button type="button" class="adm-btn is-primary is-lg" onClick={startOidcLogin} data-oidc-login>
              通过 OIDC 站主身份登录
            </button>
          </div>
        )}

        <div class="adm-login-foot">
          <a href={resolveSiteUrl("")} class="adm-link">
            ← 返回访客书桌
          </a>
        </div>
      </section>
    </div>
  );
}
