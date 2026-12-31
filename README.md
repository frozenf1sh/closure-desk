# closure-desk

冻鱼的小站 —— 清透浅雾纸感书桌 × 明日方舟「可露希尔 · 卫戍协议 / ZOOT」主题个人交互博客。

## 特性亮点

- **可露希尔卫戍协议书桌**：支持浅雾白纸桌与夜墨紫蓝双模式、互动粒子背景、无锚点对角双簇后景线索网与可露希尔小跑拉幕三空间转场（书桌 / 文章 / 项目）。
- **交互式终端（`ZOOT // OS`）**：支持鼠标 3D 分层微倾、真实命令补全与领域只读投影（`文章/`、`项目/`）、`−` 休眠待机幕布、`□` / `⌘K` 全站任意空间唤出居中放大终端浮窗、`×` 清屏兼欢迎页重置。
- **塞壬唱片 CD 播放器**：默认随机播放「塞壬唱片」精选歌单，未播放时即静默预加载真实专辑封面与歌词；支持点击封面或顶栏歌名展开居中浮窗切换歌单、拖拽进度、调节音量与实时同步歌词。
- **桌面手账组件**：社媒与通讯频道链接板（含一键复制邮箱/RSS）、24 周可露希尔主题 GitHub 提交热力图、极简假日倒数日历与居中月历弹窗、冰蓝近况便利贴，以及顺倾角自然消融的方舟拍立得相片叠与高清灯箱。
- **纯净阅览室 & `ZOOT // LAB` 项目展板**：支持 Markdown + Shiki 代码高亮、阅读进度条、标签快筛、专注模式、钉住目录大纲、图片灯箱与项目状态筛选。

## 本地开发

一键启动本地全栈联调（自动拉起或复用本地 Docker PostgreSQL、自动执行迁移、启用本机回环 `DEV_ADMIN_AUTH=1`，并同时启动 Go 后端与 Vite 前端）：

```sh
./scripts/dev.sh
```

也可以按需单独运行前端检查或后端命令：

```sh
pnpm -C web install --frozen-lockfile
pnpm -C web dev      # 默认 http://127.0.0.1:4401/
pnpm -C web check    # 类型检查 + 语法校验 + 单元测试
pnpm -C web test:e2e # 生产构建 + Playwright 端到端测试
```

静态站镜像从仓库根目录运行 `docker build -t closure-desk .`，容器监听 8080。

## 本地后端

Go 模块化单体服务覆盖全部八组业务领域（`publishing`、`site`、`portfolio`、`gallery`、`friends`、`music`、`activity`、`media`），提供公开/管理 Connect RPC、无 JavaScript 页面直达与 Vite 页面壳注入、Chroma 双主题代码高亮、四种自定义提示块、私有 R2 媒体交付、RSS、`/interests.json` 以及全站旧数据迁移工具。需要本地 PostgreSQL 数据库，下面的命令在仓库根目录运行。

```sh
mise install
export DATABASE_URL='postgres://用户名:密码@127.0.0.1:5432/closure_desk?sslmode=disable'
export DESK_SECRET_KEY="$(openssl rand -hex 32)"
mise exec -- go -C server run ./cmd/desk migrate
mise exec -- go -C server run ./cmd/desk import-site -web web -note-year 2026 -dry-run
mise exec -- go -C server run ./cmd/desk serve
```

- 默认监听 `127.0.0.1:8081`。`LISTEN_ADDR` 设置监听地址，`SITE_URL` 设置生成公开链接的 HTTPS 或 HTTP 基址（支持子目录），`DESK_SHELL_HTML` 可选指向 Vite 构建产出的 `index.html` 以启用页面壳动态注入。另可用 `MIGRATION_DATABASE_URL` 单独指定迁移角色，并用 `DATABASE_MAX_CONNS` 调整运行连接池上限。
- `import-content` 按文件名导入单篇或多篇文章草稿；`import-site` 按 `web/content/legacy-site.json`、原稿、文章附件与图库相片执行全站迁移，支持 `-dry-run`、`-publish`、幂等重跑、断点恢复、人工编辑冲突检测，以及通过 `-preferences-out` 导出旧相片 ID 与旧歌单名到 UUID 的一次性偏好映射表。
- 公共入口包括 `/`、`/articles/`、`/articles/<slug>/`、`/projects/`、`/rss.xml`、`/interests.json` 以及 `/rpc/closuredesk.<domain>.v1.<Service>/<Method>`（同时兼容反代剥离 `/rpc/` 后的路径）。文章渲染支持 Obsidian / GFM 风格的 `> [!note]` / `> [!tip]` / `> [!warning]` / `> [!danger]` 提示块与 Chroma 双主题语法高亮（`github` / `github-dark`）。
- 开启管理 RPC 需要配置 HTTPS 的 `SITE_URL`、`OIDC_ISSUER`、`OIDC_CLIENT_ID`、`OIDC_SUBJECT`，以及提供方要求的 `OIDC_CLIENT_SECRET`。回调是站点基址下的 `auth/callback`。浏览器从 `auth/login` 登录并在 `auth/session` 读取 CSRF token，写 RPC 将其放在 `X-CSRF-Token`，同时携带同源 `Origin` 和会话 Cookie。没有 OIDC 配置时公开读取仍可用，管理 RPC 返回未认证。
- 可观测性与维护：所有请求自动透传或签发 `X-Request-Id` 并写入结构化日志；提供 `/healthz`（存活）与 `/readyz`（数据库及迁移就绪）探针；设置 `METRICS_LISTEN_ADDR`（如 `127.0.0.1:9090`）可在内部端口暴露 Prometheus `/metrics`（包含 RPC 耗时/Code、权限失败、发布耗时、连接池等待、待确认上传数、GitHub 快照年龄与塞壬上游结果）。后台自动执行媒体过期/对象回收、GitHub 贡献定时同步（需 `DESK_GITHUB_TOKEN`）以及 24 小时写入回执与过期会话清理。
- 拆分构建与反代部署文件位于 [deploy/](deploy/)（`Dockerfile.server`、`nginx.conf`、`compose.yaml`）。
- 个人访问令牌与 `fblog` CLI：应用迁移后可用 `desk token create --name antigravity` 签发受控的 Scoped Bearer Token（默认仅授予 `publishing:read,publishing:write,media:read,media:write`，不含删除权限），配合 `server/cmd/fblog`（可编译安装为 `fblog`）实现本地 Obsidian Markdown 到站点草稿/发布的同步、自动上传本地图片及渲染校验。
- `mise exec -- go -C server test ./...` 运行 Go 单元测试。设置 `DESK_TEST_DATABASE_URL` 可使用临时 schema 验证数据库与模拟 OIDC 流程；另设置 `DESK_TEST_S3_ENDPOINT` 指向本地 Adobe S3Mock（提前创建 `closure-desk-test` 桶），可运行媒体与全站导入端到端测试。

### 私有媒体

通过 `R2_ENDPOINT`、`R2_BUCKET`、`R2_ACCESS_KEY_ID`、`R2_SECRET_ACCESS_KEY` 配置私有桶。Cloudflare 端点使用账户的 S3 API 地址，例如 `https://<account-id>.r2.cloudflarestorage.com`。浏览器上传的 CORS 规则允许管理页面的 origin、`PUT` 和 `Content-Type`。可以给 `staging/` 前缀设置按天的生命周期过期规则，兜底清理在签名快到期时开始、延迟写完的暂存上传。[Cloudflare R2 预签名上传](https://developers.cloudflare.com/r2/api/s3/presigned-urls/)

`MediaAdminService` 支持 PNG、JPEG、WebP、受控的基础图形 SVG，以及 PCM WAV。客户端先调 `BeginUpload`，使用返回的 URL 和请求头直接 PUT，再用原 etag 调 `CompleteUpload`。就绪资产可以绑定到文章图片路径。预览图片需要管理员会话，公开图片由当前发布快照授权。后端接管文章流量时，将 `/media/`、`/post-assets/` 和 `/auth/` 一并交给 Go 服务，使旧附件路径也受当前发布状态约束。

## 后端设计

- [领域模型与 Connect RPC 契约](docs/backend/design.md) 从页面数据追溯到资源、公开查询与管理命令。
- [Go 服务架构与仓库迁移](docs/backend/architecture.md) 说明包边界、事务、存储和前端接入顺序。
- [Protobuf 源文件](proto/closuredesk) 可在仓库根目录通过 `buf lint` 和 `buf build` 检查。

## 版权说明

站内使用的《明日方舟》相关角色立绘、像素小人与塞壬唱片音频/封面版权均归上海鹰角网络科技有限公司及对应画师所有，本项目仅作个人非商业展示与技术学习使用。
