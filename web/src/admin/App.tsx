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
import { DeskSettingsPage } from "./pages/DeskSettingsPage.tsx";
import { GalleryPage } from "./pages/GalleryPage.tsx";
import { MediaPage } from "./pages/MediaPage.tsx";
import { MusicPage } from "./pages/MusicPage.tsx";
import { PortfolioPage } from "./pages/PortfolioPage.tsx";
import { PostEditorPage } from "./pages/PostEditorPage.tsx";
import { PostsPage } from "./pages/PostsPage.tsx";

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
        {route.page === "desk" && <DeskSettingsPage />}
        {route.page === "portfolio" && <PortfolioPage />}
        {route.page === "gallery" && <GalleryPage />}
        {route.page === "music" && <MusicPage />}
        {route.page === "media" && <MediaPage />}
      </AdminLayout>
      <ToastHost />
    </>
  );
}
