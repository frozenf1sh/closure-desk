/**
 * 文章与发布管理列表页（/admin/posts）：
 * - 共享内存列表缓存，编辑返回不重复拉取；
 * - 支持状态筛选、新建草稿、撤回、删除与游标分页。
 */
import { useEffect, useState } from "preact/hooks";
import { timestampDate } from "@bufbuild/protobuf/wkt";
import type { EditorialSummary } from "../../gen/closuredesk/publishing/v1/editorial_pb.ts";
import { pushToast } from "../components/Toast.tsx";
import { formatLocalTime, resolveSiteUrl } from "../lib/base.ts";
import { invalidatePublicCache } from "../lib/cache.ts";
import {
  getEditorialListState,
  loadEditorialPosts,
  removeEditorialSummary,
  subscribeEditorialList,
  upsertEditorialSummary,
  type EditorialListState,
} from "../lib/editorial-store.ts";
import { navigateAdmin } from "../lib/router.ts";
import { editorialAdminClient, formatAdminError, makeMutation } from "../lib/rpc.ts";

type FilterKind = "all" | "draft" | "live" | "modified";

function postStatus(item: EditorialSummary): { kind: Exclude<FilterKind, "all">; label: string; tone: string } {
  if (!item.liveRevision) {
    return { kind: "draft", label: "草稿", tone: "" };
  }
  if (item.liveRevision === item.draftRevision) {
    return { kind: "live", label: "已发布", tone: "is-success" };
  }
  return { kind: "modified", label: "有未发布改动", tone: "is-warning" };
}

function todayISO(): string {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, "0");
  const d = String(now.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

function buildStarterMarkdown(title: string, description: string, tagsRaw: string): string {
  const tags = tagsRaw
    .split(/[,，\n]/)
    .map((s) => s.trim())
    .filter(Boolean);
  const tagLines = tags.length ? `tags:\n${tags.map((t) => `  - ${JSON.stringify(t)}`).join("\n")}\n` : "tags: []\n";
  return `---\ntitle: ${JSON.stringify(title)}\ndate: ${todayISO()}\ndescription: ${JSON.stringify(description || "待补充摘要")}\n${tagLines}---\n\n## 开始写作\n\n`;
}

export function PostsPage() {
  const [list, setList] = useState<EditorialListState>(() => getEditorialListState());
  const [error, setError] = useState("");
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState<FilterKind>("all");
  const [busyId, setBusyId] = useState("");

  // 新建文章弹窗状态
  const [createOpen, setCreateOpen] = useState(false);
  const [newSlug, setNewSlug] = useState("");
  const [newTitle, setNewTitle] = useState("");
  const [newDesc, setNewDesc] = useState("");
  const [newTags, setNewTags] = useState("随笔");
  const [creating, setCreating] = useState(false);
  const [createError, setCreateError] = useState("");

  useEffect(() => {
    const unsub = subscribeEditorialList(setList);
    loadEditorialPosts().catch((err) => setError(formatAdminError(err, "加载文章列表失败").message));
    return unsub;
  }, []);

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
    const slug = newSlug.trim().toLowerCase();
    const title = newTitle.trim();
    if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(slug)) {
      setCreateError("slug 仅允许小写字母、数字与连字符（例如 my-new-post）");
      return;
    }
    if (!title) {
      setCreateError("请输入文章标题");
      return;
    }
    setCreating(true);
    setCreateError("");
    try {
      const res = await editorialAdminClient.createPost({
        mutation: makeMutation(),
        slug,
        draft: {
          sourceMarkdown: buildStarterMarkdown(title, newDesc.trim(), newTags),
          attachments: [],
        },
      });
      if (res.post?.summary) {
        upsertEditorialSummary(res.post.summary);
        setCreateOpen(false);
        setNewSlug("");
        setNewTitle("");
        setNewDesc("");
        pushToast(`已创建草稿：${slug}`, "success");
        navigateAdmin({ page: "post-edit", id: res.post.summary.id });
      }
    } catch (err) {
      setCreateError(formatAdminError(err, "创建草稿失败").message);
    } finally {
      setCreating(false);
    }
  }

  async function handleUnpublish(item: EditorialSummary) {
    if (!window.confirm(`确认撤回《${item.draftLink?.title || item.draftLink?.slug}》？撤回后访客端将不可见，草稿保留。`)) {
      return;
    }
    setBusyId(item.id);
    try {
      const res = await editorialAdminClient.unpublishPost({
        mutation: makeMutation(item.etag),
        id: item.id,
      });
      if (res.post) upsertEditorialSummary(res.post);
      invalidatePublicCache(["posts:", "portfolio:projects:"]);
      pushToast("文章已撤回为草稿", "success");
    } catch (err) {
      pushToast(formatAdminError(err, "撤回失败").message, "error");
    } finally {
      setBusyId("");
    }
  }

  async function handleDelete(item: EditorialSummary) {
    if (!window.confirm(`永久删除草稿《${item.draftLink?.title || item.draftLink?.slug}》？删除后该 slug 将被墓碑保留且不可复用。`)) {
      return;
    }
    setBusyId(item.id);
    try {
      await editorialAdminClient.deletePost({
        mutation: makeMutation(item.etag),
        id: item.id,
      });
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
          <h2>文章与发布</h2>
          <p>草稿与发布快照双态管理；保存、发布与撤回直接回写本地状态，无多余网络轮询。</p>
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
            {list.loading ? "同步中…" : "刷新列表"}
          </button>
          <button
            type="button"
            class="adm-btn is-primary"
            onClick={() => {
              setCreateError("");
              setCreateOpen(true);
            }}
            data-new-post
          >
            + 新建文章
          </button>
        </div>
      </div>

      {error && <div class="adm-alert is-danger">{error}</div>}

      <div class="adm-card">
        <div class="adm-toolbar">
          <div class="adm-row">
            {([
              ["all", "全部"],
              ["live", "已发布"],
              ["modified", "有未发布改动"],
              ["draft", "草稿"],
            ] as const).map(([key, label]) => (
              <button
                key={key}
                type="button"
                class={`adm-btn is-sm${filter === key ? " is-primary" : ""}`}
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
            placeholder="按标题或 slug 过滤已加载文章…"
            value={query}
            onInput={(e) => setQuery((e.currentTarget as HTMLInputElement).value)}
          />
        </div>

        {filtered.length > 0 ? (
          <table class="adm-table">
            <thead>
              <tr>
                <th>标题 / Slug</th>
                <th>发布状态</th>
                <th>最近更新</th>
                <th style="text-align:right">操作</th>
              </tr>
            </thead>
            <tbody>
              {filtered.map((item) => {
                const st = postStatus(item);
                const slug = item.draftLink?.slug || "";
                const title = item.draftLink?.title || slug || "未命名草稿";
                const updated = item.updatedAt ? timestampDate(item.updatedAt) : null;
                const isBusy = busyId === item.id;
                return (
                  <tr key={item.id} data-post-row={slug}>
                    <td>
                      <a
                        href={`/admin/posts/${encodeURIComponent(item.id)}`}
                        style="font-weight:600"
                        onClick={(e) => {
                          if (e.metaKey || e.ctrlKey || e.shiftKey || e.button !== 0) return;
                          e.preventDefault();
                          navigateAdmin({ page: "post-edit", id: item.id });
                        }}
                      >
                        {title}
                      </a>
                      <div class="adm-muted" style="font-family:var(--adm-mono);font-size:12px">
                        /{slug} · etag v{item.etag}
                      </div>
                    </td>
                    <td>
                      <span class={`adm-pill ${st.tone}`}>{st.label}</span>
                    </td>
                    <td class="adm-muted">{formatLocalTime(updated)}</td>
                    <td style="text-align:right">
                      <div class="adm-row" style="justify-content:flex-end">
                        <button
                          type="button"
                          class="adm-btn is-sm"
                          onClick={() => navigateAdmin({ page: "post-edit", id: item.id })}
                        >
                          编辑
                        </button>
                        {item.liveRevision && (
                          <a
                            class="adm-btn is-sm is-ghost"
                            href={resolveSiteUrl(`articles/${slug}/`)}
                            target="_blank"
                            rel="noopener noreferrer"
                          >
                            查看 ↗
                          </a>
                        )}
                        {item.liveRevision ? (
                          <button
                            type="button"
                            class="adm-btn is-sm"
                            disabled={isBusy}
                            onClick={() => void handleUnpublish(item)}
                          >
                            撤回
                          </button>
                        ) : (
                          <button
                            type="button"
                            class="adm-btn is-sm is-danger"
                            disabled={isBusy}
                            onClick={() => void handleDelete(item)}
                          >
                            删除
                          </button>
                        )}
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        ) : (
          <p class="adm-empty">{list.loading ? "正在加载文章列表…" : "暂无符合条件的文章"}</p>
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
      </div>

      {createOpen && (
        <div class="adm-modal-backdrop" onClick={(e) => { if (e.target === e.currentTarget) setCreateOpen(false); }}>
          <form class="adm-modal" onSubmit={(e) => void handleCreate(e)}>
            <header class="adm-modal-head">
              <h3>新建文章草稿</h3>
              <button type="button" class="adm-btn is-sm" onClick={() => setCreateOpen(false)}>取消</button>
            </header>
            <div class="adm-modal-body">
              {createError && <div class="adm-alert is-danger">{createError}</div>}
              <div class="adm-form-grid">
                <div class="adm-field is-full">
                  <label for="new-post-slug">稳定 URL Slug（创建后不可更改）</label>
                  <input
                    id="new-post-slug"
                    class="adm-input"
                    required
                    placeholder="例如：admin-workbench-notes"
                    value={newSlug}
                    onInput={(e) => setNewSlug((e.currentTarget as HTMLInputElement).value)}
                  />
                </div>
                <div class="adm-field is-full">
                  <label for="new-post-title">文章标题</label>
                  <input
                    id="new-post-title"
                    class="adm-input"
                    required
                    placeholder="输入文章标题"
                    value={newTitle}
                    onInput={(e) => setNewTitle((e.currentTarget as HTMLInputElement).value)}
                  />
                </div>
                <div class="adm-field is-full">
                  <label for="new-post-desc">摘要描述</label>
                  <input
                    id="new-post-desc"
                    class="adm-input"
                    placeholder="用于首页列表、SEO 与 RSS 描述"
                    value={newDesc}
                    onInput={(e) => setNewDesc((e.currentTarget as HTMLInputElement).value)}
                  />
                </div>
                <div class="adm-field is-full">
                  <label for="new-post-tags">标签（逗号分隔）</label>
                  <input
                    id="new-post-tags"
                    class="adm-input"
                    value={newTags}
                    onInput={(e) => setNewTags((e.currentTarget as HTMLInputElement).value)}
                  />
                </div>
              </div>
            </div>
            <footer class="adm-modal-foot">
              <button type="button" class="adm-btn" onClick={() => setCreateOpen(false)}>取消</button>
              <button type="submit" class="adm-btn is-primary" disabled={creating}>
                {creating ? "创建中…" : "创建并进入编辑"}
              </button>
            </footer>
          </form>
        </div>
      )}
    </section>
  );
}
