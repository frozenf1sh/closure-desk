# closure-desk

冻鱼的小站 —— 清透浅雾纸感书桌 × 明日方舟「可露希尔 · 卫戍协议 / ZOOT」主题个人交互博客。

## 特性亮点

- **可露希尔卫戍协议书桌**：支持浅雾白纸桌与夜墨紫蓝双模式、互动粒子背景、无锚点对角双簇后景线索网与可露希尔小跑拉幕三空间转场（书桌 / 文章 / 项目）。
- **交互式终端（`ZOOT // OS`）**：支持鼠标 3D 分层微倾、真实命令补全与领域只读投影（`文章/`、`项目/`）、`−` 休眠待机幕布、`□` / `⌘K` 全站任意空间唤出居中放大终端浮窗、`×` 清屏兼欢迎页重置。
- **塞壬唱片 CD 播放器**：默认随机播放「塞壬唱片」精选歌单，未播放时即静默预加载真实专辑封面与歌词；支持点击封面或顶栏歌名展开居中浮窗切换歌单、拖拽进度、调节音量与实时同步歌词。
- **桌面手账组件**：社媒与通讯频道链接板（含一键复制邮箱/RSS）、24 周可露希尔主题 GitHub 提交热力图、极简假日倒数日历与居中月历弹窗、冰蓝近况便利贴，以及顺倾角自然消融的方舟拍立得相片叠与高清灯箱。
- **纯净阅览室 & `ZOOT // LAB` 项目展板**：支持 Markdown + Shiki 代码高亮、阅读进度条、标签快筛、专注模式、钉住目录大纲、图片灯箱与项目状态筛选。

## 本地开发

```sh
pnpm -C web install --frozen-lockfile
pnpm -C web dev      # 默认 http://127.0.0.1:4401/
pnpm -C web check    # 类型检查 + 语法校验 + 单元测试
pnpm -C web test:e2e # 生产构建 + Playwright 端到端测试
```

静态站镜像从仓库根目录运行 `docker build -t closure-desk .`，容器监听 8080。

## 本地后端

Go 服务当前支持文章草稿、预览、发布、撤回和删除，以及公开文章 RPC、无 JavaScript 文章页与 RSS。需要一个本地 PostgreSQL 数据库，下面的命令在仓库根目录运行。

```sh
mise install
export DATABASE_URL='postgres://用户名:密码@127.0.0.1:5432/closure_desk?sslmode=disable'
export DESK_SECRET_KEY="$(openssl rand -hex 32)"
mise exec -- go -C server run ./cmd/desk migrate
mise exec -- go -C server run ./cmd/desk import-content -dir ../web/content/posts -slug blog-as-desktop
mise exec -- go -C server run ./cmd/desk serve
```

- 默认监听 `127.0.0.1:8081`。`LISTEN_ADDR` 设置监听地址，`SITE_URL` 设置生成公开链接的 HTTPS 或 HTTP 基址，支持子目录。另可用 `MIGRATION_DATABASE_URL` 单独指定迁移角色，并用 `DATABASE_MAX_CONNS` 调整运行连接池上限。
- `import-content` 按文件名导入草稿，`-dry-run` 只校验原稿。重复导入相同原稿与附件会跳过，遇到手工修改会报冲突。配置 R2 后三篇原稿均可导入。相对图片默认从对应前端的 `public/post-assets/<slug>/` 读取，也可用 `-assets-dir` 指定附件根目录。
- 公共入口包括 `/articles/`、`/articles/<slug>/`、`/rss.xml`、`/rpc/closuredesk.publishing.v1.PublishingService/ListPosts`。现有 Vite 桌面继续通过原静态镜像访问。后端文章页采用独立模板，Chroma 双主题高亮和自定义提示块待接入。
- 开启管理 RPC 需要配置 HTTPS 的 `SITE_URL`、`OIDC_ISSUER`、`OIDC_CLIENT_ID`、`OIDC_SUBJECT`，以及提供方要求的 `OIDC_CLIENT_SECRET`。回调是站点基址下的 `auth/callback`。浏览器从 `auth/login` 登录并在 `auth/session` 读取 CSRF token，写 RPC 将其放在 `X-CSRF-Token`，同时携带同源 `Origin` 和会话 Cookie。没有 OIDC 配置时公开读取仍可用，管理 RPC 返回未认证。
- `mise exec -- go -C server test ./...` 运行 Go 测试。设置 `DESK_TEST_DATABASE_URL` 可使用临时 schema 验证数据库和模拟 OIDC 流程。另设置 `DESK_TEST_S3_ENDPOINT` 指向本地 Adobe S3Mock，在其中创建 `closure-desk-test` 测试桶，可运行媒体端到端测试。

### 私有媒体

通过 `R2_ENDPOINT`、`R2_BUCKET`、`R2_ACCESS_KEY_ID`、`R2_SECRET_ACCESS_KEY` 配置私有桶。Cloudflare 端点使用账户的 S3 API 地址，例如 `https://<account-id>.r2.cloudflarestorage.com`。浏览器上传的 CORS 规则允许管理页面的 origin、`PUT` 和 `Content-Type`。可以给 `staging/` 前缀设置按天的生命周期过期规则，兜底清理在签名快到期时开始、延迟写完的暂存上传。[Cloudflare R2 预签名上传](https://developers.cloudflare.com/r2/api/s3/presigned-urls/)

`MediaAdminService` 支持 PNG、JPEG、WebP、受控的基础图形 SVG，以及 PCM WAV。客户端先调 `BeginUpload`，使用返回的 URL 和请求头直接 PUT，再用原 etag 调 `CompleteUpload`。就绪资产可以绑定到文章图片路径。预览图片需要管理员会话，公开图片由当前发布快照授权。后端接管文章流量时，将 `/media/`、`/post-assets/` 和 `/auth/` 一并交给 Go 服务，使旧附件路径也受当前发布状态约束。

## 后端设计

- [领域模型与 Connect RPC 契约](docs/backend/design.md) 从页面数据追溯到资源、公开查询与管理命令。
- [Go 服务架构与仓库迁移](docs/backend/architecture.md) 说明包边界、事务、存储和前端接入顺序。
- [Protobuf 源文件](proto/closuredesk) 可在仓库根目录通过 `buf lint` 和 `buf build` 检查。

## 版权说明

站内使用的《明日方舟》相关角色立绘、像素小人与塞壬唱片音频/封面版权均归上海鹰角网络科技有限公司及对应画师所有，本项目仅作个人非商业展示与技术学习使用。
