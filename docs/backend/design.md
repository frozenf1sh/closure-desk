# Closure Desk 后端设计

本文定义管理员写入什么、访客能读到什么，以及一次变更何时生效。`proto/closuredesk` 下的 v1 文件是接口契约。[Go 架构与迁移](architecture.md) 说明如何实现它。

## 从当前页面确定数据归属

| 页面或入口 | 当前来源和行为 | 接入后的读取与管理 |
| --- | --- | --- |
| 首页文章叠、阅览室、搜索、标签、上下篇 | [文章装载](../../web/src/blog/content.ts) 一次载入所有源码和 HTML。[阅读器](../../web/src/blog/reader.js) 对全站排序后编号，再过滤、按年分组 | `publishing` 提供摘要列表、标签、详情和相邻链接。首页取前 4 篇及总数。管理员保存草稿、预览、发布、撤回和删除 |
| 无 JS 直达、标题、描述、RSS | [Vite 插件](../../web/src/blog/vite-blog.js) 为三个空间及每篇文章输出 HTML。[链接板](../../web/src/profile.js) 给出 `rss.xml`，当前仓库没有对应产物 | HTML、RSS、RPC 读取同一发布快照。改简介或发布文章后，直达页也随之更新 |
| 终端和欢迎命令 | [终端](../../web/src/terminal/view.js) 把文章源码和项目介绍投影为 `文章/<slug>.md`、`项目/<slug>.md`，还会读 [interests.json](../../web/public/interests.json) 和模拟 Pod 简介 | `ls`、补全、`search` 使用公开索引，`cat` 按需取已发布源码，项目 Markdown 由项目字段格式化，兴趣来自 Profile。命令、当前目录和历史在浏览器执行 |
| 站名、社交板、近况 | [个人资料](../../web/src/profile.js) 包含终端用户名、联系方式、链接/复制动作及 Now 便签。[首页](../../web/index.html) 和 [浮窗](../../web/src/main.js) 也写死了站名或终端标题 | `site` 管 Profile 与有序链接、兴趣，DeskNote 单独保存。两个标题栏、页面元数据和终端都使用同一份资料 |
| 顶栏月历、桌历和倒计时 | [月历](../../web/src/desk/calendar.js) 需要 42 个格子范围内的全部文章日期与标题。[桌历](../../web/src/desk/desk-widgets.js) 内置跨年的假期区间，浏览器计算农历、周数、倒数 | 当月用 `ListPosts` 的闭区间过滤；假期区间由管理员维护。浏览器继续负责时钟、农历、倒计时和面板交互 |
| 项目展板与履历 | [项目数据](../../web/src/projects/data.js) 有 4 个项目、4 段履历。[展板](../../web/src/projects/view.js) 展示规格、状态、封面或内置示意画、仓库、演示与关联文章 | `portfolio` 管项目和独立的有序履历，按状态查项目，关联文章只投影公开的标题与 slug |
| 相片叠和灯箱 | [图库](../../web/src/desk/photos.js) 有 9 张 WebP，已有署名、出处、角色和百分比焦点字段 | `gallery` 管作品和展陈顺序，引用 `media` 管的图片。首页卡片与灯箱共享同一条作品记录 |
| CD 播放器 | [曲库](../../web/src/music/library.js) 以文件夹组歌单，包含 2 个精选歌单、16 个来源描述，也支持本地音频；[适配器](../../web/src/music/adapters/monster-siren.js) 按需获取播放地址、专辑、封面和 LRC | `music` 管曲目来源与歌单成员，`ResolveTrack` 单独解析选中的曲目。模式、队列历史、歌词时间匹配、拖动与音量在浏览器 |
| GitHub 热力图 | [卡片](../../web/src/desk/github-card.js) 目前生成确定性模拟数据，[入口](../../web/src/main.js) 实际传入 24 周 | `activity` 定时同步真实贡献，访客读最近一次完整快照，管理员可查看同步状态、触发刷新 |

角色动画、图标、示意画 SVG、线索墙、静态装饰和 CSS 随前端发版。主题、顶部相片、上次歌单、音量、专注模式和目录钉住状态沿用 [浏览器设置](../../web/src/shared/settings.js)。终端中的 `whoami` 是站主展示资料，后台管理员身份另由登录系统提供。

## 领域、聚合与不变量

### 文章发布 · publishing

`Post` 有不可变 ID 和 slug。slug 沿用前端路由的 `^[a-z0-9]+(?:-[a-z0-9]+)*$`，创建时唯一，撤回保留占用。草稿由完整 UTF-8 Markdown（含 YAML front matter）和附件绑定组成。保存时可以保留未完成的正文；后台列表从草稿提取标题，提取失败回退 slug。展示日期、标题、描述和标签均从源码解析，表单式编辑器也应修改同一份源码。附件按文章内相对路径唯一，只能引用已就绪的媒体。

| 操作 | 条件与可见结果 |
| --- | --- |
| 创建、保存 | 创建得到草稿；保存替换该稿的源码和附件清单，生成新的 draft revision。公开接口仍指向上次发布版本 |
| 预览 | 管理员以 ID 和 etag 请求刚保存的版本。使用发布渲染器及仅管理员可读的图片预览地址 |
| 发布 | 验证 front matter、真实公历日期、非空正文及附件，生成 HTML、标题锚点、字数和阅读时长。事务确认 etag 后，将快照与 live 指针一起提交。渲染失败时继续展示旧版本 |
| 撤回 | 清除 live 指针。列表、搜索、标签、月历、源码、项目关联、RSS 和直达页同步失去该公开版本。保留草稿供再次发布 |
| 删除 | 要求先撤回并解除项目引用。删除草稿、快照及其绑定，释放资源引用；已使用的 slug 建议以墓碑保留，避免旧收藏指向另一篇文章 |

`draft_revision` 和 `live_revision` 表示内容版本，二者不同表示有未发布修改。`etag` 表示聚合的并发版本，发布和撤回也会改变它。`GetPostResponse.post.snapshot_id`和 `GetPostSourceResponse.snapshot_id` 标识同一不可变快照。访客只可按 slug 读取当前发布版，终端得到该快照的完整源码。

归档固定按 `date DESC, slug ASC` 排序，slug 采用 ASCII 稳定比较。`archive_position` 从 1 开始，在过滤前计算。`previous` 指向较新的一篇，`next` 指向较旧的一篇，边界省略。`ListPosts` 的 `query` 对 slug、标题、描述、标签做忽略大小写的子串匹配，空白拆词且每个词均须命中，可叠加单个精确标签和日期闭区间。`total_matches` 是过滤后总数，首页的无过滤查询同时提供全站总数。`ListTags` 返回全部公开标签，按归档中首次出现的顺序去重。月历按格子实际起止日取全分页，同日可列出多篇。

### 站点、项目与履历 · site / portfolio

- **Profile** 是单作者资料。`site_url` 从部署配置取得；主机名、GitHub URL、RSS 地址、终端 home、Pod namespace 及 about 注解可确定地派生。可编辑的 Pod role/status 只是自我介绍。SocialLink 的 `oneof` 区分普通链接、复制任意文本、引用账号/邮箱/RSS。图标和色调使用前端支持的键；展示 handle 可自定义，缺省从目标生成。
- **DeskNote** 有标题、有序文本项、落款和展示日期，单独持有 etag。旧数据只有 `11-26`，首次导入需指定种子年份并在报告中列出推断值。**HolidayCalendar** 有序保存假期起止日期，允许跨年，校验首日不晚于末日、区间互不重叠。导入的是现有前端的展示数据，其未来日期仍可由站主核订。
- **Project** 的生命周期状态是 active、wip 或 archived，三种均可展示。独立保存稳定 slug、展示编号、徽章、标题/副标题、说明、年份、有序技术栈和规格、仓库/演示链接、精选标记、示意画键、展陈顺序。可选封面引用媒体 ID；可选关联引用文章 ID。读取时一次关联到 live 快照；撤回会隐藏链接，再发布可恢复。后台表单通过 `GetManagedProject` 看到原始关联。提交项目即生效。
- **Timeline** 是独立有序集合，条目有稳定 key、原样展示的 period、类型、标题、组织、摘要和色调。间隔文本可表示 `NOW`。排序由管理员决定，更新整个列表时带集合 etag，调序与内容一次提交。

### 展陈与文件 · gallery / media

**Artwork** 保存作品标题、可选画师和主页、来源平台和链接、角色、色调、原图焦点与顺序。允许导入空署名；`by xxx` 是页面占位文字。焦点值 0 和 100 都有效，缺省横纵为 50 和 25。替换图片只更新作品的 `image_asset_id`，稳定作品 ID 保留浏览器翻图位置。项目封面和画作均只接受图片。

**Asset** 负责文件字节、类型、长度、SHA-256 和存储状态。字节不可变，替换产生新 Asset。`BeginUpload` 创建 pending 记录并返回短期 PUT 目标和签名请求头。管理员上传后用原 etag 调用 `CompleteUpload`。验证成功进入 ready；内容不符进入 rejected，超时未完成进入 expired。只有 ready 可以被绑定。媒体列表和暂存/预览地址仅向管理员开放；面向访客的 `FileRef` 由可见父资源返回，通过 HTTP 获取文件。详细的中断恢复与删除竞态见[上传流程](architecture.md#上传与删除)。

### 曲库与外部数据 · music / activity

**Track** 管理选曲标题、排序以及互斥的一种来源。塞壬 CID 是十进制字符串，`048738` 的前导零有意义；本地曲目引用 ready 音频。**Playlist** 管展示名、副标题、徽章和有序曲目 ID，同一曲在一张歌单中唯一，可属于多张。删除有成员关系的曲目须先移出歌单，删除歌单只删除关系。两个聚合保存后立即公开。首张歌单是默认歌单，导入时把「塞壬唱片」排在首位。多于一张时，前端从 `ListTracks` 生成虚拟 `__all__`，不保存合成成员。

列表只需曲名和 ID。实际选择或预载一首时才调用 `ResolveTrack`，返回真实标题、艺术家、专辑、音频地址、可选封面、原始 LRC 和可选有效期。本地来源可只返回标题和音频。封面和歌词失败可以继续播放；音频解析失败只影响该曲。上游数据与站主选曲元数据分开缓存。

**GitHub 贡献** 的账号来自 Profile。`activity` 拥有同步状态与快照，不提供人工增删每日贡献的命令。按上游日期取截至当天连续 168 天，按日从旧到新返回供前端切为 24 列；总数是窗口内每日贡献数之和，色阶映射为 0–4。连续天数从今天倒推，今天暂为零时从昨天起算，最多 168。界面单位改为「贡献」，GitHub 的统计还包含 PR、议题等活动。首次尚无快照返回成功且省略 `snapshot`；后续失败继续返回上次成功的快照并标明 `stale`。切换账号后只读取新账号的数据。[GitHub ContributionCalendar](https://docs.github.com/en/graphql/reference/objects#contributioncalendar)

## RPC 索引

所有 service 均为 unary。下表给出后台页面如何取回可编辑内容。公开列表包含全部立即生效的资源，后台可以复用该列表，再按需取编辑详情。

| 领域 | 访客读取 | 管理员操作和编辑入口 |
| --- | --- | --- |
| [publishing](../../proto/closuredesk/publishing/v1/publishing.proto) | ListPosts、ListTags、GetPost、GetPostSource | [EditorialAdminService](../../proto/closuredesk/publishing/v1/editorial.proto) 列表/详情包含草稿，支持创建、保存、预览、发布、撤回、删除 |
| [site](../../proto/closuredesk/site/v1/site.proto) | GetProfile、GetDeskNote、GetHolidayCalendar | [SiteAdminService](../../proto/closuredesk/site/v1/admin.proto) 分别更新三个单例，读接口返回编辑所需 etag |
| [portfolio](../../proto/closuredesk/portfolio/v1/portfolio.proto) | ListProjects、GetProject、GetTimeline | [PortfolioAdminService](../../proto/closuredesk/portfolio/v1/admin.proto) 读取编辑详情，增改删项目，替换履历 |
| [gallery](../../proto/closuredesk/gallery/v1/gallery.proto) | ListArtworks、GetArtwork | [GalleryAdminService](../../proto/closuredesk/gallery/v1/admin.proto) 增改删作品；详情提供 etag 与原图 ID |
| [music](../../proto/closuredesk/music/v1/music.proto) | ListTracks、ListPlaylists、GetPlaylist、ResolveTrack | [MusicAdminService](../../proto/closuredesk/music/v1/admin.proto) 读取曲目来源，增改删曲目及歌单。更新 `track_ids` 调整成员和播放顺序 |
| [activity](../../proto/closuredesk/activity/v1/activity.proto) | GetGithubActivity | [ActivityAdminService](../../proto/closuredesk/activity/v1/admin.proto) 查看同步时间、运行状态和上次错误分类；请求一次刷新 |
| [media](../../proto/closuredesk/media/v1/media.proto) | 可见资源内的 FileRef；HTTP GET、HEAD、音频 Range | [MediaAdminService](../../proto/closuredesk/media/v1/admin.proto) 开始和完成上传、分页查库、取单项、短期预览、删除 |

## 客户端与服务端共同遵守的语义

1. **标识与时间。** 服务端签发持久资源 ID（UUID），客户端按不透明字符串保存；自然键只有文章/项目 slug 等明确声明的字段。展示日期走严格 `YYYY-MM-DD`，编辑/同步/到期时刻走 `google.protobuf.Timestamp`。站点编辑时区约定 Asia/Shanghai，GitHub 的 date 直接保留上游日期。时区切换不应令同一篇文章在日历上移一天。
2. **分页。** [PageRequest](../../proto/closuredesk/common/v1/common.proto) 默认 30、最大 100。下一页传回不透明 token，空串表示结束。token 签名并绑定领域、筛选条件和末项完整排序键；不合法返回 `invalid_argument`。项目、作品、曲目、歌单均按 `sort_order ASC, id ASC`；后台文章按 `updated_at DESC, id ASC`，媒体按 `created_at DESC, id ASC`。分页提供逐页的已提交视图，并发改序后需要重新从首页读取。单例内的有序子项一次返回。
3. **并发。** `Mutation.request_id` 每次逻辑写入使用一个 UUID，网络重试复用。创建、BeginUpload 和请求同步时 expected_etag 留空；编辑、完成上传、发布、撤回、删除均须传读取到的 etag。缺失必需值为 `invalid_argument`，版本冲突为 `aborted`，前端重读并呈现本地改动。初始化迁移创建资料、便签、履历和假期四个单例及其版本，包括空集合。
4. **局部更新。** 带 `update_mask` 的方法必须给非空路径，相对 `spec`、`profile` 或 `note`，如 `details.tagline`。标量按显式掩码可设为空/零；repeated 字段按整列替换，空列表表示清除。允许嵌套叶字段；`TrackSpec.source` 的 oneof 作为完整值切换。拒绝未知路径、父子重叠、`*`、按数组下标修改或更新服务端字段。履历、假期和草稿是固定语义的整值保存命令。旧客户端不认识的新字段默认保留在局部更新之外；改变整值命令的含义需新方法或新版本。
5. **读取与缓存。** 标有 `NO_SIDE_EFFECTS` 的访客查询可以用 Connect GET。所有管理接口、预览和播放解析使用 `Cache-Control: no-store`。会随发布/撤回改变的公开内容要求重新验证，缓存键覆盖过滤或路径和公开版本。不可见文章的详情、源码和文件使用 `not_found`。普通 HTML 直达遵循相同可见性。[Connect GET 与缓存](https://connectrpc.com/docs/go/get-requests-and-caching/)
6. **错误。** slug 已占用为 `already_exists`，引用仍在使用、引用资源类型不符、状态不可转换为 `failed_precondition`，匿名/无权限分别为 `unauthenticated` / `permission_denied`，暂时无法访问供应商为 `unavailable`，超出配额为 `resource_exhausted`。参数错误可携带字段路径和原因。客户端按 Connect Code 分支，错误文案用于展示。合法 etag 下重复发布同一稿或撤回已撤回文章可直接返回现状。
7. **演进。** 每个 RPC 有独立的请求与响应消息。枚举保留 `UNSPECIFIED = 0` 用于未选择；写入业务状态时校验，读取遇到新增枚举有显示兜底。删除字段时同时 reserved 编号与名称。对 JSON 字段名、Go 导入路径和生成客户端的破坏性变更走新方法或 v2，并维持 v1 迁移窗口。[Protobuf 演进约定](https://protobuf.dev/best-practices/dos-donts/) · [Buf 配置](https://buf.build/docs/configuration/v2/buf-yaml/)
