# Go 服务架构与仓库迁移

**建议采用单个 Go module 的模块化单体。** 一个站主、一套管理权限、七组业务边界，以及文章、项目、媒体之间需要在同一事务内维护的引用，适合由一个服务配一个 PostgreSQL 库承载。R2 存文件字节。GitHub 和塞壬各有独立适配器，故障只影响对应组件。本文是实现方案；可编译的 [v1 契约](../../proto/closuredesk) 与[领域设计](design.md) 已随仓库提供。

## 请求从哪里进入

| 入口 | 运行路径 | 数据一致性 |
| --- | --- | --- |
| 浏览器 JS / 管理台 | 同源 `/rpc/<完整 service 名>/<方法名>` → Go `http.ServeMux` → 生成的 Connect handler → 领域用例 | 访客只读公开投影；管理服务整组经过认证。浏览器用同一份 proto 生成的 TypeScript 描述符 |
| 首页、归档、单篇、项目、订阅 | `GET /`、`/articles/`、`/articles/<slug>/`、`/projects/`、`/rss.xml` → Go HTML/XML handler → 同一组公开查询 | 按请求组装 HTML，正文取已经渲染的快照。服务器直达与 JS 导航能看到同一篇新发布的文章 |
| 图片、文章附件、本地音频 | `GET/HEAD /media/<id>` → 校验当前公开引用 → 从私有 R2 读取，支持 Range、Content-Type、Content-Length | 未绑定、仅草稿绑定或已撤回且无其他公开引用的媒体返回 404。短期预览由管理员走独立入口 |
| 管理员上传 | BeginUpload → 浏览器直接 PUT 私有暂存对象 → CompleteUpload | 文件字节不塞进 Protobuf。确认时服务端校验所转存的确切内容 |
| 贡献与播放 | 定时任务主动抓 GitHub；ResolveTrack 仅按已收录曲目解析塞壬 | 读热力图不触发外部请求。封面、歌词、播放地址可独立过期 |

反向代理将 `/rpc/` 前缀剥离后再交给 Go，Go 内部使用生成的服务路径。部署到子目录时，RPC 基址由 `site-root` 解析，HTML、RSS 和媒体 URL 都使用同一个公共基址。`/assets/` 的 Vite 哈希产物继续由静态服务器/CDN 长期缓存。内容 HTML、RSS 和媒体在入口按可见性重新验证；条件请求的 304 判定发生在可见性检查后。出错时返回真实状态码，资产、RPC 和未知文章路径应绕开通配 HTML 回退。[Connect 路由与 Go handler](https://connectrpc.com/docs/go/getting-started/)

## 目录迁移的时机与目标

原有 Vite 应用已通过单独的路径迁移提交移入 `web/`。前端与 Go 服务各有构建上下文，Protobuf 契约仍在仓库根目录的 `proto/` 下。下面的目录树包含后续领域接入的目标位置。

```text
closure-desk/
  buf.yaml                  # proto/ 是模块根
  buf.gen.yaml              # 生成 Go、Connect-Go、TypeScript
  proto/closuredesk/        # 各领域的 v1 公共和管理契约
  docs/backend/
  web/
    package.json            # pnpm-lock.yaml、tsconfig.json、Vite/Playwright 配置同层
    index.html
    src/                    # blog、projects、desk、terminal 等现有功能目录
      gen/                  # 生成的 Protobuf-ES 描述符
    public/
    content/posts/          # 迁移期用于导入和渲染对照
    test/
    e2e/
  server/
    go.mod                  # github.com/frozenf1sh/closure-desk/server
    cmd/desk/               # 配置、装配、serve / migrate / import-content 入口
    internal/
      publishing/           # 文章值对象、用例、消费方所需的存储与渲染接口
        postgres/           # pgx 查询与事务实现
        markdown/           # 发布及预览的同一渲染器
      site/                 # 资料、近况、假期
      portfolio/            # 项目、履历
      gallery/              # 作品
      music/                # 曲库、歌单、播放解析
        siren/              # 第三方协议、缓存、地址校验
      media/                # 文件生命周期
        r2/                 # 私有暂存与已验证对象
      activity/             # GitHub 同步、快照查询
        github/             # GraphQL 适配器
      auth/                 # 管理员身份和会话
      transport/
        rpc/                # 各服务 handler、DTO 转换、错误映射
        web/                # 页面、RSS、媒体 HTTP、登录回调
    migrations/             # 版本化 SQL，按演进顺序组织
    gen/closuredesk/        # protoc-gen-go 与 protoc-gen-connect-go 产物
  deploy/                   # 拆分构建时放反代配置与镜像构建文件
```

`internal` 限定 Go 实现可见范围，`cmd/desk` 只装配依赖。单 module 可在 `server/` 直接使用 `go test ./...`。每个领域先以一个 Go package 起步；同目录中可以有 `post.go`、`publish.go`、`query.go`。有具体数据库或第三方实现时才引入相应子包。共用数据库连接池、`slog.Logger` 与时钟由入口注入，不建全站 `models`、通用 CRUD 仓储或预留空包。[Go 官方 module 布局](https://go.dev/doc/modules/layout) · [Go 接口与包的约定](https://go.dev/wiki/CodeReviewComments#interfaces)

### 一次发布如何穿过各层

1. `transport/rpc` 取得可信 Principal，将生成的 `PublishPostRequest` 转成文章 ID、期望版本和请求 ID。handler 做协议字段转换、权限检查和领域错误映射；`context.Context` 从 HTTP 一直传给渲染、数据库和上游调用。
2. `publishing` 的 `Service.Publish` 先查请求回执，再读指定草稿并验证 etag。对草稿快照在事务外渲染；若已有相同内容版本和渲染器版本的合格产物可复用。返回值是文章领域的发布结果，便于后台、导入器共用。
3. `publishing/postgres.Store` 实现用例需要的窄接口，如 `LoadDraft` 和 `CommitPublication`。后一方法用一个 pgx 事务复核版本、锁定引用、写快照和活动指针、推进聚合版本，并写入本次请求回执。若在渲染期间有人保存新版，提交返回版本冲突，旧渲染结果丢弃。
4. 公开 handler 通过发布查询返回摘要、正文或源码。项目模块用只读投影查询关联文章；可以在 SQL 中做有界联表，写表仍由所属模块控制。底层包不回调 handler，领域包不导入生成的 proto、Connect 或 pgx。

实现接口放在消费它的包；`postgres.NewStore` 等构造函数返回具体类型。跨领域一致性由明确命名的提交操作及数据库约束承担。`errors.Is/As` 识别找不到、版本冲突和业务前置条件，统一在传输入口映射，日志只在最终处理处记录一次。[Go Code Review Comments](https://go.dev/wiki/CodeReviewComments) · [pgx](https://github.com/jackc/pgx)

## PostgreSQL 的写入边界

以下是逻辑模型，实施时按垂直功能生成迁移。ID 列用 `uuid`，展示日期用 `date`，绝对时刻用 `timestamptz`，行版本用正整数。数据库角色分迁移角色与最小表权限的运行角色；前端通过服务访问数据库。连接池上限按实例数共享数据库连接预算。

| 聚合 | 主要关系和约束 | 主要读路径 |
| --- | --- | --- |
| 文章 | `posts(id, slug UNIQUE, version, draft_revision, …)`；`post_drafts` 存源码，`post_snapshots` 存 source revision、源码、HTML、目录和统计；`published_posts` 一行代表一篇当前公开文章，以复合外键确保快照属于同篇文章。草稿/快照附件各有绑定表，`(owner_id, path)` 唯一 | 公开摘要投影索引 `(date DESC, slug ASC)`。摘要、标签、搜索和上下篇共享该投影。当前规模可先用参数化子串搜索，转义 SQL 通配符，实测后再加 trigram 索引 |
| 站点 | `site_profiles`、`desk_notes`、`holiday_calendars` 各有固定单例键和独立版本。无跨聚合引用的有序链接、兴趣、便签行和区间可放显式定义形状的 JSONB | 按单例键读；校验链接类型、允许的 URL scheme、展示键、日历日期和重叠区间 |
| 展板 | `projects` 有唯一 slug、状态、sort_order、可空封面 FK 和关联文章 FK。技术栈/规格是项目内有序值。`timelines` 独立保存有序条目和版本 | `(sort_order,id)`，筛选多时补 `(status,sort_order,id)`；一次查询取得可见文章链接和封面 |
| 图库 | `artworks` 强制图片 FK、焦点区间约束、可空署名/来源，作品本身持有版本 | `(sort_order,id)`；连媒体元数据避免逐张查库 |
| 音乐 | `tracks` 用 CHECK 约束 CID 与音频 FK 恰有一个；`playlists`、`playlist_tracks` 以 `(playlist_id,position)` 和 `(playlist_id,track_id)` 唯一，FK 保证曲目存在 | 曲目/歌单按展示顺序查询，按歌单成批读成员。成员增删改序与歌单版本同一事务 |
| 媒体 | `media_assets` 存状态、预期及已验证内容信息、私有 object key、版本和过期时间；业务引用用真实 FK 指向 asset，删除受限 | 管理库按创建时间和 ID 分页；公开媒体用显式的活动引用视图检查作品、封面、本地音频、当前发布快照 |
| 外部同步 | `github_sync` 按 login 记录下次运行、租约及结果。`github_snapshots` 存账号、抓取时间和完整 168 天序列 | 单事务替换一份完整快照；读取时按 Profile 当前 login 匹配，可直接从完整序列求和与连续天数 |

草稿与活动快照分别持有自己的附件引用。首次实现可回收被替代且已无读者可寻址的旧快照，避免历史图片永久锁住资产。资源删除和新引用的竞争由 FK 与行锁收敛；给反向查询用的 FK 建索引。按固定资源 ID 顺序加锁，事务外完成 Markdown 渲染和网络 I/O。公开分页按完整键 seek，取 `page_size+1` 决定是否有下一页。优先用实际 `EXPLAIN (ANALYZE, BUFFERS)` 确认索引收益。[PostgreSQL 约束](https://www.postgresql.org/docs/current/ddl-constraints.html) · [事务隔离](https://www.postgresql.org/docs/current/transaction-iso.html)

**重试与冲突。** 在 `mutation_receipts` 上唯一约束 `(actor_id, procedure, request_id)`，记录规范化业务参数摘要及结果。事务内先认领请求，再执行带 `WHERE id = $1 AND version = $2` 的变更并写回执。相同请求同时到达时由唯一约束串行；命中回执优先于 etag 检查，同键不同参数返回 `invalid_argument`。网络丢失后重发拿到原结果，删除也一样。回执建议保留 24 小时，超过窗口的客户端应先重读状态。BeginUpload 回执保存目标身份和原截止时间，可重签剩余时长；已过期要开启新意图。一条审计记录保存 actor、操作、资源、版本、时间与 request ID，避开正文、令牌和签名 URL。

### 上传与删除

当前实现已接通 `MediaAdminService`、草稿与快照附件外键、受会话保护的预览、公开 GET/HEAD 和单区间 Range。SVG 采用基础图形允许列表重新编码，并单独保存原始与交付摘要。定时清理使用数据库租约；最终候选键在上传前进入待清理队列，只有提交成功的键会随事务移出队列。当前公开引用来自文章快照，项目、图库和本地曲库随后可加入同一可见性查询。配置见 [本地后端](../../README.md#本地后端)。

1. BeginUpload 验证声明类型、后缀、按类型的字节上限和十六进制摘要。用随机暂存键签短时 PUT，桶仅允许后台 origin 与对应的 PUT 请求头。预签名在有效期内可重复使用，暂存字节始终视为可变。[R2 预签名 URL](https://developers.cloudflare.com/r2/api/s3/presigned-urls/)
2. CompleteUpload 用一次有上限的读取把暂存对象写入该校验尝试独有的私有临时文件，计算 SHA-256、校验真实类型和实际长度。对通过的**这份字节**写入该尝试唯一的最终键。使用内容解码校验图片/音频；现有 `illustration.svg` 通过受控清洗并以安全图片响应交付，或在导入器中转成 PNG 交付、保留文章逻辑别名。清洗或转码时分别记录原始与交付摘要。无法完成安全转换的 SVG 在导入报告中报错。
3. 短事务复核状态、etag、截止时间，将最终键挂到 asset 并转 ready，同时提交回执。并发尝试只有一个键生效。临时网络故障保持 pending，内容校验失败提交 rejected。过期清理器只接管过期 pending。数据库提交结果不明时先查回执和已引用的最终键，再决定清理；孤儿扫描按宽限期排除进行中的尝试。
4. 删除先在事务内确认引用为零并删除或墓碑化元数据、登记待清理对象。提交后异步删除 R2 字节，失败退避重试。反向情况由绑定操作检查 ready 和 FK 保证。这样数据库先界定谁可读，清理延迟只占存储空间。

## 渲染、身份与外部依赖

**文章渲染。** 建议 Go 运行时使用 goldmark 解析 AST、Chroma 生成双主题高亮的 token class。按当前页面 DOM 输出 `.post-code`、复制按钮、表格包装及四种 callout；保留合法 `details/summary`，按允许列表过滤用户原始 HTML、属性与 URL。保留 [现有锚点生成](../../web/src/blog/markdown.js) 的 Unicode 规则、重复标题后缀和相对图片解析，导入时禁止路径越出文章目录。相对图片从绑定映射到基址正确的媒体 URL，公开 HTML 不依赖构建占位符。阅读器继续计算滚动进度并处理灯箱；字数排除代码块，中文及英文阅读速度沿用 [现有算法](../../web/src/blog/markup.js)。在两种主题检查 token 颜色；切换高亮引擎可能有视觉差异，使用现有三篇文章做渲染对照再切流。[goldmark 扩展机制](https://github.com/yuin/goldmark) · [Chroma HTML formatter](https://github.com/alecthomas/chroma)

**页面交付。** Vite 构建一份含哈希资源引用的页面壳，发布镜像时把同次构建的壳交给 Go 模板，静态文件交给反代。Go 用 `html/template` 输出标题、描述、真实链接与可无 JS 阅读的正文；只将经过策略清洗的渲染产物当作可信 HTML。浏览器接管对应路由成功后再移除静态内容；API 报错仍可阅读首屏。首页/归档/项目及每个已发布 slug 均处理 GET/HEAD、末尾斜杠和查询参数，未知页 404。`/rss.xml` 从当前发布列表生成绝对 URL 和稳定条目 GUID，`/interests.json` 可投影 Profile 以兼容旧直链。旧 `/post-assets/<slug>/<path>` 按当前快照中的绑定跳转到媒体入口，避免旧构建静态文件绕过撤回规则。

**管理员身份。** 单作者场景建议接已有 OIDC 提供方，按 `issuer + subject` 配置站主白名单。使用 Authorization Code + PKCE，登录和回调为普通 HTTP，服务端验证 state、nonce、签名、audience 和有效期；签发服务端可撤销的短期会话，Cookie 设 HttpOnly、Secure、SameSite=Lax。后台由会话端点取得显示身份和 CSRF token，写 RPC 校验来源与 token，登出用 POST。匿名和不在白名单的账号均无法挂接到管理用例。生成的每个 `*AdminService` handler 整组套认证中间件，新加入的方法继承保护；领域用例从可信上下文取 actor。公开读取与缓存不会因访客传入 Cookie 而返回管理视图。GitHub 贡献读取凭据和 R2 签名密钥只从服务配置载入。[OpenID Connect Core](https://openid.net/specs/openid-connect-core-1_0.html)

**GitHub。** 定时器每 6 小时设定一次刷新；管理员 RPC 把当前账号标成待同步，返回接受时的 SyncStatus，随后可读状态。多实例用每账号有截止时间的数据库租约合并任务，提交结果时核对持有者并拒绝较旧运行覆盖新结果。GraphQL 取 `user.contributionsCollection(from,to).contributionCalendar`，裁成约定的 168 个日期，检查完整性再替换。超时、限流、账号不可见或响应不完整时记录分类和下次重试时间，尊重上游重试窗口。超过一个刷新周期或最近刷新失败即标记过期；保留最后成功数据。[GitHub ContributionsCollection](https://docs.github.com/en/graphql/reference/objects#contributionscollection)

**塞壬。** 管理员只能选择 CID 或已有音频资源。适配器从固定来源构造歌曲/专辑请求，分别校验返回的音频、图片、歌词 URL 的 HTTPS 主机和允许路径，逐跳检查重定向。封面和歌词沿用现有代理可接受的 `web.hycdn.cn/siren/{pic,lyric}/`；本次抽查两条现有 CID，音频均由 HTTPS 的 `res01.hycdn.cn` 提供，`048738` 的歌词来自 `web.hycdn.cn/siren/lyric/`，纯音曲目 `125012` 无歌词。音频使用动态路径，应按已核实的主机校验，解析过期后重新取地址。当前前端把 `sourceUrl` 直接交给播放器，生产 Nginx 规则只代理 API、图片和歌词。服务端可返回已校验的上游音频 URL；本地资源走支持 Range 的媒体入口。短期缓存歌曲解析结果（起点 60 秒并受上游有效期约束），封面元数据与歌词可缓存更久，按 CID/专辑键合并同时发生的请求。切歌失败或地址到期可重新解析一次。曲目主数据只保存来源标识。[塞壬歌曲 048738](https://monster-siren.hypergryph.com/api/song/048738) · [塞壬歌曲 125012](https://monster-siren.hypergryph.com/api/song/125012)

## 实施顺序与验收

| 阶段 | 具体改动 | 可以据此决定是否进入下一阶段 |
| --- | --- | --- |
| 1 · 文件搬迁 | 单独移动 `src`、`public`、`content`、`index.html`、包清单/锁、`test`、`e2e` 及三份 Vite/TS/Playwright 配置到 `web/`。保留目录相对关系；更新 README、构建上下文、Docker COPY、ignore、反代静态路径与 CI 工作目录。根目录可用薄入口委托原有 pnpm 脚本 | 从干净 checkout 执行 `pnpm -C web install --frozen-lockfile`、`check`、`test:e2e`；包含子路径预览、直接打开文章和音乐代理 |
| 2 · 一条完整纵切 | 建 Go module、连接池、迁移、认证和媒体上传。先接文章从导入草稿到发布、来源获取、RSS 与 HTML 直达。用业务接口注入 reader/terminal，消除构建时全量 Markdown 依赖 | 两个编辑器争用 etag 只有一个成功；同请求重发一次生效；草稿图片匿名不可取；撤回后直达返回 404；无 JS 可读，目录锚点和来源文件对齐 |
| 3 · 迁入其余资源 | 先资料/假期、媒体，再文章、项目关系、图库、曲目、歌单和履历。导入器用来源自然键到 UUID 的映射及原始摘要，支持 dry-run、重跑与断点恢复；已有人编辑时报告冲突。给旧照片 ID 和歌单名生成一次性偏好映射。GitHub 从空快照开始同步 | 核对 3 篇文章（含同日排序）、4 项目、4 履历、9 作品、16 曲目和 2 歌单，校验所有附件和 FK，静态假期清单、前导零 CID、图片归属原样可追溯 |
| 4 · 前端切流 | 为现有组件注入数据加载函数。首页并行取资料、Now、最近文章、图库、歌单和活动，项目及详情按路由加载；月历按可见日期段加载。按分页拼接所需索引，终端 `cat` 改为惰性读取；路由切换取消已过期请求。为 `photos[0]` 和首曲等空集合入口补空态 | 光标翻页、筛选计数、上下篇、跨月、相片灯箱、歌词和服务器分页一致。拔掉任一外部源，文章和终端仍可用。资料变更能同时更新原来写死的品牌、浮窗、RSS 复制值和项目仓库兜底 |
| 5 · 权威数据切换 | 在预发布环境对照 HTML/目录、源文档和公开清单，再切反代。切换前冻结旧内容写入，备份 PG 与对象引用。验收后退出构建时种子数据，去掉重复的第三方 Vite/Nginx 路由 | 首次开放后台写入前可回切旧静态构建；开放后应回滚到兼容当前发布指针的应用版本，保留数据库增量，避免旧 HTML 或 JS 包重新公开已撤回的内容 |

运行中记录权限失败、RPC 耗时与 Code、数据库池等待、发布时间、上传待确认数、GitHub 快照年龄和塞壬超时。请求日志贯穿 request ID，指标标签使用方法名和结果分类。存活探针验证进程，服务就绪探针检查数据库和迁移版本；外部音乐或 GitHub 故障通过各自指标反映。部署时先应用可向后兼容的迁移，再换应用版本。备份恢复要同时验证 PG 中的快照和所引用的 R2 对象。

## 契约生成与检查

从仓库根目录执行。Buf 的模块根为 `proto/`，模式文件只依赖 Protobuf 内置类型。本次使用 Buf 1.72.0、protoc-gen-go 1.36.11、protoc-gen-connect-go 1.20.0 和 protoc-gen-es 2.17.0 验证。Go 和 Node 由 mise 固定，Go 生成器使用 `server/go.mod` 中的工具依赖，ES 生成器及运行库由 `web/pnpm-lock.yaml` 固定。先安装前端锁定依赖，再从仓库根目录运行 Buf。[Buf v2 生成配置](https://buf.build/docs/configuration/v2/buf-gen-yaml/) · [Connect-Web 代码生成](https://connectrpc.com/docs/web/generating-code/)

```sh
mise exec -- pnpm -C web install --frozen-lockfile
mise exec -- buf format --diff --exit-code
mise exec -- buf lint
mise exec -- buf build
mise exec -- buf generate
```

`server/gen` 归后端 module，`web/src/gen` 提供消息和 service 描述符；前端用 `createClient` 与 `createConnectTransport` 建立按领域的客户端。两端生成物纳入版本管理，以便重新生成并检测差异。第一版进入主分支后，PR 再对目标分支执行 `buf breaking --against '.git#branch=main'`。生成器能编译契约；领域行为仍需用真实 PostgreSQL 的事务测试、HTTP handler 测试、R2 兼容存储集成测试与现有 Playwright 路径分别验证。

本次在临时目录中生成了两端代码。Go 1.26.9 编译全部服务桩，TypeScript 严格模式检查全部描述符。随后用 Connect-Web 客户端向 Go `httptest` 服务发送公开 `GetPost` 和管理员 `PublishPost` 请求，分别验证了 GET/POST、中文响应以及 etag 字段的跨语言传递。测试 handler 只用于核对传输契约。
