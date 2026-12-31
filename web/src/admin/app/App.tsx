/**
 * Closure Desk Studio 管理后台根应用组件：
 * - 启动时单飞核验 /auth/session；
 * - 挂载统一 ToastHost 与自定义 ConfirmHost；
 * - 登录后默认进入所见即所得「书桌布置」工作台。
 */
import { useEffect, useState } from "preact/hooks";
import { DeskSettingsPage } from "../features/desk/DeskSettingsPage.tsx";
import { FriendsPage } from "../features/friends/FriendsPage.tsx";
import { GalleryPage } from "../features/gallery/GalleryPage.tsx";
import { MusicPage } from "../features/music/MusicPage.tsx";
import { PortfolioPage } from "../features/portfolio/PortfolioPage.tsx";
import { PostEditorPage } from "../features/posts/PostEditorPage.tsx";
import { PostsPage } from "../features/posts/PostsPage.tsx";
import { SettingsPage } from "../features/settings/SettingsPage.tsx";
import { getAuthState, loadSession, subscribeAuth, type AuthState } from "../shared/lib/auth.ts";
import { useAdminRoute } from "../shared/lib/router.ts";
import { resetEditorialStore } from "../shared/stores/editorial-store.ts";
import { ConfirmHost } from "../shared/ui/ConfirmDialog.tsx";
import { ToastHost } from "../shared/ui/Toast.tsx";
import { AdminLayout } from "./AdminLayout.tsx";
import { LoginGate } from "./LoginGate.tsx";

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
