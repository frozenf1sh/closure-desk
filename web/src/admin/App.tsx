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
import { resetEditorialStore } from "./lib/editorial-store.ts";
import { useAdminRoute } from "./lib/router.ts";
import { PostEditorPage } from "./pages/PostEditorPage.tsx";
import { PostsPage } from "./pages/PostsPage.tsx";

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
    const unsub = subscribeAuth((next) => {
      if (next.status === "unauthenticated") resetEditorialStore();
      setAuth(next);
    });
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
        {route.page === "posts" && <PostsPage />}
        {route.page === "post-edit" && <PostEditorPage id={route.id} />}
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
