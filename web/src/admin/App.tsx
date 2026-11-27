/**
 * Closure Desk Studio 管理后台根应用组件：
 * - 启动时单飞核验 /auth/session；
 * - 挂载统一 ToastHost 与自定义 ConfirmHost；
 * - 登录后默认进入所见即所得「书桌布置」工作台。
 */
import { useEffect, useState } from "preact/hooks";
import { AdminLayout } from "./components/AdminLayout.tsx";
import { ConfirmHost } from "./components/ConfirmDialog.tsx";
import { LoginGate } from "./components/LoginGate.tsx";
import { ToastHost } from "./components/Toast.tsx";
import { getAuthState, loadSession, subscribeAuth, type AuthState } from "./lib/auth.ts";
import { resetEditorialStore } from "./lib/editorial-store.ts";
import { useAdminRoute } from "./lib/router.ts";
import { DeskSettingsPage } from "./pages/DeskSettingsPage.tsx";
import { FriendsPage } from "./pages/FriendsPage.tsx";
import { GalleryPage } from "./pages/GalleryPage.tsx";
import { MusicPage } from "./pages/MusicPage.tsx";
import { PortfolioPage } from "./pages/PortfolioPage.tsx";
import { PostEditorPage } from "./pages/PostEditorPage.tsx";
import { PostsPage } from "./pages/PostsPage.tsx";
import { SettingsPage } from "./pages/SettingsPage.tsx";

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
        <ConfirmHost />
        <ToastHost />
      </>
    );
  }

  return (
    <>
      <AdminLayout session={auth.session} route={route}>
        {route.page === "desk" && <DeskSettingsPage />}
        {route.page === "friends" && <FriendsPage />}
        {route.page === "posts" && <PostsPage />}
        {route.page === "post-edit" && <PostEditorPage id={route.id} />}
        {route.page === "gallery" && <GalleryPage />}
        {route.page === "music" && <MusicPage />}
        {route.page === "portfolio" && <PortfolioPage />}
        {route.page === "settings" && <SettingsPage initialTab={route.tab} />}
      </AdminLayout>
      <ConfirmHost />
      <ToastHost />
    </>
  );
}
