/**
 * Closure Desk 管理后台独立入口。
 * 将 favicon 固定到绝对 URL，防止 SPA history.pushState 在子路由下触发错误的相对图标请求。
 */
import { render } from "preact";
import "./styles/admin.css";
import { AdminApp } from "./App.tsx";

const iconEl = document.querySelector<HTMLLinkElement>('link[rel="icon"]');
if (iconEl?.href) {
  iconEl.href = iconEl.href;
}

const mountEl = document.getElementById("admin-root");
if (mountEl) {
  render(<AdminApp />, mountEl);
}
