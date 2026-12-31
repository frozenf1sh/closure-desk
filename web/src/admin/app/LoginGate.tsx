/**
 * 管理工作台登录守卫页：延续纸感点阵书桌与可露希尔蓝紫美学。
 */
import { useState } from "preact/hooks";
import closureIcon from "../../assets/closure/closure-icon.webp";
import { resolveSiteUrl } from "../../shared/url/base.ts";
import { loginWithDevMode, loginWithPassword, loadSession, startOidcLogin, type AuthState } from "../shared/lib/auth.ts";
import { AdminIcon } from "../shared/ui/AdminIcons.tsx";

export function LoginGate({ auth }: { auth: AuthState }) {
  const [busy, setBusy] = useState(false);
  const [localError, setLocalError] = useState("");
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");

  async function handleDevLogin() {
    setBusy(true);
    setLocalError("");
    try {
      await loginWithDevMode();
    } catch (err) {
      setLocalError(err instanceof Error ? err.message : "本地登录失败");
    } finally {
      setBusy(false);
    }
  }

  async function handlePasswordLogin(ev: Event) {
    ev.preventDefault();
    if (!username.trim() || !password) {
      setLocalError("请输入账号和密码");
      return;
    }
    setBusy(true);
    setLocalError("");
    try {
      await loginWithPassword(username, password);
      setPassword("");
    } catch (err) {
      setLocalError(err instanceof Error ? err.message : "账号或密码错误");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div class="adm-login-wrap">
      <section class="adm-login-card">
        <div class="adm-top-rail" aria-hidden="true"><i /><i /><i /></div>
        <div class="adm-login-head">
          <div class="adm-brand-avatar is-lg">
            <img src={closureIcon} alt="" aria-hidden="true" />
          </div>
          <div>
            <div class="adm-login-kicker">CLOSURE.DESK // STUDIO</div>
            <h1>回到你的书桌工作台</h1>
          </div>
        </div>
        <p class="adm-muted">
          在这里所见即所得地打理近况便利贴、文章、画廊相片叠、塞壬歌单与项目橱窗。
        </p>

        {auth.status === "loading" && (
          <div class="adm-login-state">正在确认登录状态…</div>
        )}

        {auth.status === "error" && (
          <div class="adm-alert is-danger">
            <p>{auth.error}</p>
            <button type="button" class="adm-btn is-sm" onClick={() => void loadSession({ force: true })}>
              重试连接
            </button>
          </div>
        )}

        {auth.status === "unauthenticated" && auth.authMode === "disabled" && (
          <div class="adm-alert is-warning">
            <strong>后端尚未启用管理员认证</strong>
            <p>
              本地联调请设置 <code>DEV_ADMIN_AUTH=1</code>；线上部署请配置账号密码或 HTTPS OIDC 参数。
            </p>
          </div>
        )}

        {auth.status === "unauthenticated" && auth.authMode === "password" && (
          <form class="adm-login-actions" onSubmit={handlePasswordLogin}>
            {localError && <div class="adm-alert is-danger">{localError}</div>}
            <div class="adm-field">
              <label for="adm-login-username">管理员账号</label>
              <input
                id="adm-login-username"
                name="username"
                type="text"
                class="adm-input"
                autoComplete="username"
                placeholder="输入管理员账号"
                value={username}
                onInput={(e) => setUsername((e.currentTarget as HTMLInputElement).value)}
                disabled={busy}
                required
              />
            </div>
            <div class="adm-field">
              <label for="adm-login-password">密码</label>
              <input
                id="adm-login-password"
                name="password"
                type="password"
                class="adm-input"
                autoComplete="current-password"
                placeholder="输入登录密码"
                value={password}
                onInput={(e) => setPassword((e.currentTarget as HTMLInputElement).value)}
                disabled={busy}
                required
              />
            </div>
            <button
              type="submit"
              class="adm-btn is-primary is-lg is-block"
              disabled={busy}
              data-password-login
            >
              {busy ? "正在验证身份…" : "登录工作台"}
            </button>
          </form>
        )}

        {auth.status === "unauthenticated" && auth.authMode === "dev" && (
          <div class="adm-login-actions">
            {localError && <div class="adm-alert is-danger">{localError}</div>}
            <button
              type="button"
              class="adm-btn is-primary is-lg is-block"
              disabled={busy}
              onClick={handleDevLogin}
              data-dev-login
            >
              {busy ? "正在进入工作台…" : "本地开发模式一键进入"}
            </button>
            <span class="adm-muted" style="font-size:12px;text-align:center">
              仅限本机回环地址的本地会话登录
            </span>
          </div>
        )}

        {auth.status === "unauthenticated" && (auth.authMode === "oidc" || auth.authMode === "unknown") && (
          <div class="adm-login-actions">
            <button
              type="button"
              class="adm-btn is-primary is-lg is-block"
              onClick={startOidcLogin}
              data-oidc-login
            >
              使用站主身份登录
            </button>
          </div>
        )}

        <div class="adm-login-foot">
          <a href={resolveSiteUrl("")} class="adm-back-link">
            <AdminIcon name="arrow-left" size={14} />
            <span>返回游客书桌</span>
          </a>
        </div>
      </section>
    </div>
  );
}
