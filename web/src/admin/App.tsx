/**
 * Closure Desk 管理后台根应用组件：
 * - 启动时单飞核验 /auth/session；
 * - 已登录状态下按路由渲染对应工作区，保证不同页面按需加载数据与代码块。
 */
import { useEffect, useState } from "preact/hooks";
import { AdminLayout } from "./components/AdminLayout.tsx";
import { LoginGate } from "./components/LoginGate.tsx";
import { ToastHost } from "./components/Toast.tsx";
import { getAuthState, loadSession, subscribeAuth, type AuthState } from "./lib/auth.ts";
import { useAdminRoute } from "./lib/router.ts";

function PlaceholderPage({ title, detail }: { title: string; detail: string }) {
  return (
    <section class="adm-card">
      <h2 style="margin-top:0">{title}</h2>
      <p class="adm-muted">{detail}</p>
    </section>
  );
}

export function AdminApp() {
  const [auth, setAuth] = useState<AuthState>(() => getAuthState());
  const route = useAdminRoute();

  useEffect(() => {
    const unsub = subscribeAuth(setAuth);
    void loadSession();
    return unsub;
  }, []);

  if (auth.status !== "authenticated" || !auth.session) {
    return (
      <>
        <LoginGate auth={auth} />
        <ToastHost />
      </>
    );
  }

  return (
    <>
      <AdminLayout session={auth.session} route={route}>
        {route.page === "posts" && <PlaceholderPage title="文章与发布" detail="Phase 2 即将接入 EditorialAdminService 工作台。" />}
        {route.page === "post-edit" && <PlaceholderPage title={`编辑文章 ${route.id}`} detail="Phase 2 即将接入 CodeMirror 6 与服务端真预览。" />}
        {route.page === "desk" && <PlaceholderPage title="书桌与资料" detail="Phase 3 即将接入 Profile / DeskNote / HolidayCalendar / GitHub 同步。" />}
        {route.page === "portfolio" && <PlaceholderPage title="项目与履历" detail="Phase 4 即将接入 PortfolioAdminService。" />}
        {route.page === "gallery" && <PlaceholderPage title="画廊展陈" detail="Phase 4 即将接入 GalleryAdminService 与可视化焦点拾取器。" />}
        {route.page === "music" && <PlaceholderPage title="音乐与歌单" detail="Phase 4 即将接入 MusicAdminService。" />}
        {route.page === "media" && <PlaceholderPage title="媒体资产库" detail="Phase 4 即将接入 MediaAdminService 批量上传与清理。" />}
      </AdminLayout>
      <ToastHost />
    </>
  );
}
