/**
 * 文章写作列表（/admin/posts）：
 * - 干净的卡片列表视图，隐藏内部 ETag 与强制手写 slug 噪音；
 * - 新建文章只需先写标题，URL 路径自动生成（折叠高级区可自定义）。
 */
import { Code, ConnectError } from "@connectrpc/connect";
import { useEffect, useState } from "preact/hooks";
import { timestampDate } from "@bufbuild/protobuf/wkt";
import type { EditorialSummary } from "../../gen/closuredesk/publishing/v1/editorial_pb.ts";
import { AdminIcon } from "../components/AdminIcons.tsx";
import { requestConfirm } from "../components/ConfirmDialog.tsx";
import { TagInput } from "../components/TagInput.tsx";
import { pushToast } from "../components/Toast.tsx";
import { formatLocalTime, resolveSiteUrl } from "../lib/base.ts";
import { invalidatePublicCache } from "../lib/cache.ts";
import { clearDraftBackup } from "../lib/draft-backup.ts";
import {
  getEditorialListState,
  loadEditorialPosts,
  removeEditorialSummary,
  subscribeEditorialList,
  upsertEditorialSummary,
  type EditorialListState,
} from "../lib/editorial-store.ts";
import { composePostSource, todayISO } from "../lib/frontmatter.ts";
import { navigateAdmin } from "../lib/router.ts";
import { editorialAdminClient, formatAdminError, makeMutation } from "../lib/rpc.ts";
import { generateDateSlug, isValidSlug } from "../lib/slug.ts";

type FilterKind = "all" | "draft" | "live" | "modified";

function postStatus(item: EditorialSummary): { kind: Exclude<FilterKind, "all">; label: string; tone: string } {
  if (!item.liveRevision) return { kind: "draft", label: "草稿", tone: "" };
  if (item.liveRevision === item.draftRevision) return { kind: "live", label: "已发布", tone: "is-success" };
  return { kind: "modified", label: "有未发布改动", tone: "is-warning" };
}

export function PostsPage() {
  const [list, setList] = useState<EditorialListState>(() => getEditorialListState());
  const [error, setError] = useState("");
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState<FilterKind>("all");
  const [busyId, setBusyId] = useState("");

  // 新建文章弹窗
  const [createOpen, setCreateOpen] = useState(false);
  const [newTitle, setNewTitle] = useState("");
  const [newDesc, setNewDesc] = useState("");
  const [newTags, setNewTags] = useState<string[]>(["随笔"]);
  const [autoSlug, setAutoSlug] = useState(() => generateDateSlug());
  const [customSlug, setCustomSlug] = useState("");
  const [creating, setCreating] = useState(false);
  const [createError, setCreateError] = useState("");

  useEffect(() => {
    const unsub = subscribeEditorialList(setList);
    loadEditorialPosts().catch((err) => setError(formatAdminError(err, "加载文章列表失败").message));
    return unsub;
  }, []);

  useEffect(() => {
    if (!createOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setCreateOpen(false);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [createOpen]);

  const filtered = list.items.filter((item) => {
    const st = postStatus(item);
    if (filter !== "all" && st.kind !== filter) return false;
    const q = query.trim().toLowerCase();
    if (!q) return true;
    const slug = item.draftLink?.slug?.toLowerCase() ?? "";
    const title = item.draftLink?.title?.toLowerCase() ?? "";
    return slug.includes(q) || title.includes(q);
  });

  async function handleCreate(e: Event) {
    e.preventDefault();
    const title = newTitle.trim();
    if (!title) {
      setCreateError("请先给文章起一个标题");
      return;
    }
    const isCustom = Boolean(customSlug.trim());
    let slug = isCustom ? customSlug.trim().toLowerCase() : autoSlug;
    if (!isValidSlug(slug)) {
      setCreateError("自定义链接仅允许小写字母、数字和连字符（如 my-new-post）");
      return;
    }

    setCreating(true);
    setCreateError("");
    try {
      const starter = composePostSource(
        {
          title,
          date: todayISO(),
          description: newDesc.trim() || "待补充文章摘要",
          tags: newTags,
        },
        "## 开始写作\n\n",
      );
      let res;
      try {
        res = await editorialAdminClient.createPost({
          mutation: makeMutation(),
          slug,
          draft: { sourceMarkdown: starter, attachments: [] },
        });
      } catch (err) {
        // 自动生成的日期随机短码若极小概率撞车，自动换一个随机码重试一次
        if (!isCustom && err instanceof ConnectError && err.code === Code.AlreadyExists) {
          slug = generateDateSlug();
          setAutoSlug(slug);
          res = await editorialAdminClient.createPost({
            mutation: makeMutation(),
            slug,
            draft: { sourceMarkdown: starter, attachments: [] },
          });
        } else {
          throw err;
        }
      }
      if (res.post?.summary) {
        upsertEditorialSummary(res.post.summary);
        setCreateOpen(false);
        setNewTitle("");
        setNewDesc("");
        setCustomSlug("");
        setAutoSlug(generateDateSlug());
        pushToast(`已新建文章《${title}》`, "success");
        navigateAdmin({ page: "post-edit", id: res.post.summary.id });
      }
    } catch (err) {
      setCreateError(formatAdminError(err, "新建文章失败").message);
    } finally {
      setCreating(false);
    }
  }

  async function handleDiscard(item: EditorialSummary) {
    const title = item.draftLink?.title || item.draftLink?.slug || "这篇文章";
    const ok = await requestConfirm({
      title: "放弃未发布改动",
      message: `确认放弃《${title}》的所有未发布草稿修改，并恢复为当前线上已发布版本？本地未同步缓存也会一并清理，此操作不可撤销。`,
      confirmText: "放弃改动并恢复",
      tone: "danger",
    });
    if (!ok) return;
    setBusyId(item.id);
    try {
      const res = await editorialAdminClient.discardPostDraft({
        mutation: makeMutation(item.etag),
        id: item.id,
      });
      clearDraftBackup(item.id);
      if (res.post?.summary) upsertEditorialSummary(res.post.summary);
      pushToast("已放弃未发布改动，恢复为线上版本", "success");
    } catch (err) {
      pushToast(formatAdminError(err, "放弃改动失败").message, "error");
    } finally {
      setBusyId("");
    }
  }

  async function handleUnpublish(item: EditorialSummary) {
    const title = item.draftLink?.title || item.draftLink?.slug || "这篇文章";
    const ok = await requestConfirm({
      title: "撤回线上发布",
      message: `确认将《${title}》撤回为草稿？撤回后游客页将暂时不可见，原稿会完整保留。`,
      confirmText: "撤回为草稿",
    });
    if (!ok) return;
    setBusyId(item.id);
    try {
      const res = await editorialAdminClient.unpublishPost({
        mutation: makeMutation(item.etag),
        id: item.id,
      });
      if (res.post) upsertEditorialSummary(res.post);
      invalidatePublicCache(["posts:", "portfolio:projects:"]);
      pushToast("已撤回为草稿", "success");
    } catch (err) {
      pushToast(formatAdminError(err, "撤回失败").message, "error");
    } finally {
      setBusyId("");
    }
  }

  async function handleDelete(item: EditorialSummary) {
    const title = item.draftLink?.title || item.draftLink?.slug || "这篇草稿";
    const ok = await requestConfirm({
      title: "永久删除草稿",
      message: `确认删除草稿《${title}》？删除后不可恢复。`,
      confirmText: "永久删除",
      tone: "danger",
    });
    if (!ok) return;
    setBusyId(item.id);
    try {
      await editorialAdminClient.deletePost({
        mutation: makeMutation(item.etag),
        id: item.id,
      });
      clearDraftBackup(item.id);
      removeEditorialSummary(item.id);
      invalidatePublicCache(["posts:", "portfolio:projects:"]);
      pushToast("草稿已删除", "success");
    } catch (err) {
      pushToast(formatAdminError(err, "删除失败").message, "error");
    } finally {
      setBusyId("");
    }
  }

  return (
    <section>
      <div class="adm-page-head">
        <div>
          <h2>文章写作</h2>
          <p>管理你的所有草稿与已发布文章，随时进入沉浸式分栏写作台。</p>
        </div>
        <div class="adm-head-actions">
          <button
            type="button"
            class="adm-btn"
            disabled={list.loading}
            onClick={() => {
              setError("");
              loadEditorialPosts({ force: true }).catch((err) => setError(formatAdminError(err).message));
            }}
          >
            <AdminIcon name="refresh" size={14} />
            <span>{list.loading ? "刷新中…" : "刷新"}</span>
          </button>
          <button
            type="button"
            class="adm-btn is-primary"
            onClick={() => {
              setCreateError("");
              setAutoSlug(generateDateSlug());
              setCustomSlug("");
              setCreateOpen(true);
            }}
            data-new-post
          >
            <AdminIcon name="plus" size={15} />
            <span>写新文章</span>
          </button>
        </div>
      </div>

      {error && <div class="adm-alert is-danger">{error}</div>}

      <div class="adm-toolbar">
        <div class="adm-segmented">
          {([
            ["all", "全部"],
            ["live", "已发布"],
            ["modified", "待同步改动"],
            ["draft", "草稿"],
          ] as const).map(([key, label]) => (
            <button
              key={key}
              type="button"
              class={`adm-seg-btn${filter === key ? " is-active" : ""}`}
              onClick={() => setFilter(key)}
            >
              {label}
            </button>
          ))}
        </div>
        <input
          type="search"
          class="adm-input"
          style="max-width:260px"
          placeholder="搜索文章标题…"
          value={query}
          onInput={(e) => setQuery((e.currentTarget as HTMLInputElement).value)}
        />
      </div>

      {filtered.length > 0 ? (
        <div class="adm-post-list">
          {filtered.map((item) => {
            const st = postStatus(item);
            const slug = item.draftLink?.slug || "";
            const title = item.draftLink?.title || slug || "未命名草稿";
            const updated = item.updatedAt ? timestampDate(item.updatedAt) : null;
            const isBusy = busyId === item.id;
            return (
              <article key={item.id} class="adm-post-row" data-post-row={slug}>
                <div class="adm-post-row-main">
                  <a
                    href={`/admin/posts/${encodeURIComponent(item.id)}`}
                    class="adm-post-title-link"
                    onClick={(e) => {
                      if (e.metaKey || e.ctrlKey || e.shiftKey || e.button !== 0) return;
                      e.preventDefault();
                      navigateAdmin({ page: "post-edit", id: item.id });
                    }}
                  >
                    {title}
                  </a>
                  <div class="adm-post-meta-line">
                    <span class={`adm-pill ${st.tone}`}>{st.label}</span>
                    <span>最近编辑 {formatLocalTime(updated)}</span>
                  </div>
                </div>

                <div class="adm-row">
                  <button
                    type="button"
                    class="adm-btn is-sm"
                    onClick={() => navigateAdmin({ page: "post-edit", id: item.id })}
                  >
                    <AdminIcon name="edit" size={13} />
                    <span>写作</span>
                  </button>
                  {st.kind === "modified" && (
                    <button
                      type="button"
                      class="adm-btn is-sm is-ghost"
                      disabled={isBusy}
                      onClick={() => void handleDiscard(item)}
                      data-discard-post={slug}
                    >
                      <AdminIcon name="undo" size={13} />
                      <span>放弃改动</span>
                    </button>
                  )}
                  {item.liveRevision && (
                    <a
                      class="adm-btn is-sm is-ghost"
                      href={resolveSiteUrl(`articles/${slug}/`)}
                      target="_blank"
                      rel="noopener noreferrer"
                    >
                      <span>线上阅读</span>
                      <AdminIcon name="external" size={13} />
                    </a>
                  )}
                  {item.liveRevision ? (
                    <button
                      type="button"
                      class="adm-btn is-sm is-ghost"
                      disabled={isBusy}
                      onClick={() => void handleUnpublish(item)}
                    >
                      撤回
                    </button>
                  ) : (
                    <button
                      type="button"
                      class="adm-icon-btn is-danger"
                      title="删除草稿"
                      aria-label="删除草稿"
                      disabled={isBusy}
                      onClick={() => void handleDelete(item)}
                    >
                      <AdminIcon name="trash" size={14} />
                    </button>
                  )}
                </div>
              </article>
            );
          })}
        </div>
      ) : (
        <p class="adm-empty">{list.loading ? "正在打开阅览室书架…" : "还没有符合条件的文章"}</p>
      )}

      {list.nextPageToken && (
        <div class="adm-center-row">
          <button
            type="button"
            class="adm-btn"
            disabled={list.loading}
            onClick={() => {
              loadEditorialPosts({ append: true }).catch((err) => setError(formatAdminError(err).message));
            }}
          >
            {list.loading ? "加载中…" : "加载更多文章"}
          </button>
        </div>
      )}

      {createOpen && (
        <div class="adm-modal-backdrop" onClick={(e) => { if (e.target === e.currentTarget) setCreateOpen(false); }}>
          <form class="adm-modal" onSubmit={(e) => void handleCreate(e)}>
            <div class="adm-top-rail" aria-hidden="true"><i /><i /><i /></div>
            <header class="adm-modal-head">
              <h3>写一篇新文章</h3>
              <button type="button" class="adm-icon-btn" onClick={() => setCreateOpen(false)}>
                <AdminIcon name="close" size={16} />
              </button>
            </header>
            <div class="adm-modal-body">
              {createError && <div class="adm-alert is-danger">{createError}</div>}
              <div class="adm-form-grid">
                <div class="adm-field is-full">
                  <label for="new-post-title">文章标题</label>
                  <input
                    id="new-post-title"
                    class="adm-input"
                    required
                    placeholder="先起个标题，之后随时可以改"
                    value={newTitle}
                    onInput={(e) => setNewTitle((e.currentTarget as HTMLInputElement).value)}
                  />
                </div>
                <div class="adm-field is-full">
                  <label for="new-post-slug">文章链接（可自定义）</label>
                  <div class="adm-slug-group">
                    <span class="adm-slug-prefix">/articles/</span>
                    <input
                      id="new-post-slug"
                      placeholder={autoSlug}
                      value={customSlug}
                      onInput={(e) => setCustomSlug((e.currentTarget as HTMLInputElement).value)}
                      data-new-post-slug
                    />
                    {customSlug.trim() ? (
                      <button
                        type="button"
                        class="adm-slug-action"
                        onClick={() => setCustomSlug("")}
                        title="恢复自动生成的日期短码"
                      >
                        用自动
                      </button>
                    ) : (
                      <button
                        type="button"
                        class="adm-slug-action"
                        onClick={() => setAutoSlug(generateDateSlug())}
                        title="换一个随机短码"
                        data-reroll-slug
                      >
                        <AdminIcon name="refresh" size={12} />
                        <span>换一个</span>
                      </button>
                    )}
                  </div>
                  <p class="adm-help">
                    留空将自动使用 <code>{autoSlug}</code>；如需语义化英文链接可直接输入（小写字母、数字和连字符）。
                  </p>
                </div>
                <div class="adm-field is-full">
                  <label for="new-post-desc">一句话摘要（可选）</label>
                  <input
                    id="new-post-desc"
                    class="adm-input"
                    placeholder="用于首页文章列表和分享卡片展示"
                    value={newDesc}
                    onInput={(e) => setNewDesc((e.currentTarget as HTMLInputElement).value)}
                  />
                </div>
                <div class="adm-field is-full">
                  <label>标签</label>
                  <TagInput values={newTags} onChange={setNewTags} placeholder="输入标签后回车添加…" />
                </div>
              </div>
            </div>
            <footer class="adm-modal-foot">
              <button type="button" class="adm-btn" onClick={() => setCreateOpen(false)}>取消</button>
              <button type="submit" class="adm-btn is-primary" disabled={creating}>
                {creating ? "创建中…" : "创建并开始写作"}
              </button>
            </footer>
          </form>
        </div>
      )}
    </section>
  );
}
