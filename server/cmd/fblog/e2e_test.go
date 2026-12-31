package main

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

// TestFblogPushAndPublishFlow 使用本地模拟后端验证 fblog 的认证、Obsidian 转换、推送、预览、发布与冲突保护。
func TestFblogPushAndPublishFlow(t *testing.T) {
	var (
		capturedAuth     string
		capturedMarkdown string
		currentEtag      = "1"
		liveRev          = ""
		draftRev         = "rev-1"
		created          = false
	)

	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		capturedAuth = r.Header.Get("Authorization")
		w.Header().Set("Content-Type", "application/json")

		switch r.URL.Path {
		case "/auth/session":
			if capturedAuth != "Bearer cd_pat_test_token" {
				http.Error(w, "unauthorized", http.StatusUnauthorized)
				return
			}
			_ = json.NewEncoder(w).Encode(map[string]any{
				"displayName": "antigravity",
				"authMode":    "token",
				"scopes":      []string{"publishing:read", "publishing:write", "media:read", "media:write"},
			})
		case "/rpc/closuredesk.publishing.v1.EditorialAdminService/ListEditorialPosts":
			if !created {
				_, _ = w.Write([]byte(`{"posts":[]}`))
				return
			}
			_ = json.NewEncoder(w).Encode(map[string]any{
				"posts": []map[string]any{{
					"id":            "post-uuid-1",
					"draftLink":     map[string]any{"slug": "pg-mvcc-notes", "title": "PostgreSQL MVCC 笔记"},
					"etag":          currentEtag,
					"draftRevision": draftRev,
					"liveRevision":  liveRev,
				}},
			})
		case "/auth/media/asset-img-1":
			if capturedAuth != "Bearer cd_pat_test_token" {
				http.Error(w, "unauthorized", http.StatusUnauthorized)
				return
			}
			w.Header().Set("Content-Type", "image/png")
			_, _ = w.Write([]byte("fake-png-bytes"))
		case "/rpc/closuredesk.publishing.v1.EditorialAdminService/GetEditorialPost":
			_ = json.NewEncoder(w).Encode(map[string]any{
				"post": map[string]any{
					"summary": map[string]any{
						"id":            "post-uuid-1",
						"draftLink":     map[string]any{"slug": "pg-mvcc-notes", "title": "PostgreSQL MVCC 笔记"},
						"etag":          currentEtag,
						"draftRevision": draftRev,
						"liveRevision":  liveRev,
					},
					"draft": map[string]any{
						"sourceMarkdown": capturedMarkdown,
						"attachments":    []map[string]any{{"path": "diagram.png", "assetId": "asset-img-1"}},
					},
				},
			})
		case "/rpc/closuredesk.publishing.v1.EditorialAdminService/CreatePost":
			var req struct {
				Slug  string `json:"slug"`
				Draft struct {
					SourceMarkdown string `json:"sourceMarkdown"`
				} `json:"draft"`
			}
			if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
				http.Error(w, err.Error(), http.StatusBadRequest)
				return
			}
			capturedMarkdown = req.Draft.SourceMarkdown
			created = true
			currentEtag = "1"
			_ = json.NewEncoder(w).Encode(map[string]any{
				"post": map[string]any{
					"summary": map[string]any{
						"id":            "post-uuid-1",
						"draftLink":     map[string]any{"slug": req.Slug, "title": "PostgreSQL MVCC 笔记"},
						"etag":          currentEtag,
						"draftRevision": draftRev,
					},
					"draft": map[string]any{"sourceMarkdown": capturedMarkdown},
				},
			})
		case "/rpc/closuredesk.publishing.v1.EditorialAdminService/PreviewPostDraft":
			_ = json.NewEncoder(w).Encode(map[string]any{
				"html":          "<p>ok</p>",
				"headings":      []map[string]any{{"id": "core", "label": "核心机制", "level": 2}},
				"draftRevision": draftRev,
			})
		case "/rpc/closuredesk.publishing.v1.EditorialAdminService/PublishPost":
			currentEtag = "2"
			liveRev = draftRev
			_ = json.NewEncoder(w).Encode(map[string]any{
				"post": map[string]any{
					"id":            "post-uuid-1",
					"draftLink":     map[string]any{"slug": "pg-mvcc-notes", "title": "PostgreSQL MVCC 笔记"},
					"etag":          currentEtag,
					"draftRevision": draftRev,
					"liveRevision":  liveRev,
				},
			})
		default:
			http.NotFound(w, r)
		}
	}))
	defer srv.Close()

	tmp := t.TempDir()
	cfgPath := filepath.Join(tmp, "config.json")
	vaultDir := filepath.Join(tmp, "vault")
	t.Setenv("FBLOG_CONFIG", cfgPath)
	t.Setenv("FBLOG_URL", "")
	t.Setenv("FBLOG_TOKEN", "")
	t.Setenv("FBLOG_VAULT", "")

	// 1. 登录并保存配置。
	if err := run(t.Context(), []string{"auth", "login", "--url", srv.URL, "--token", "cd_pat_test_token", "--vault", vaultDir, "--json"}); err != nil {
		t.Fatalf("auth login 失败：%v", err)
	}

	// 2. 在本地创建一篇含 Obsidian Callout 语法的文章并推送。
	postDir := filepath.Join(vaultDir, "posts", "pg-mvcc-notes")
	if err := os.MkdirAll(postDir, 0o755); err != nil {
		t.Fatal(err)
	}
	mdPath := filepath.Join(postDir, "index.md")
	localMD := "---\ntitle: PostgreSQL MVCC 笔记\ndate: 2026-12-31\ndescription: 整理 MVCC 核心原理\ntags: [后端, PostgreSQL]\n---\n\n## 核心机制\n\n> [!tip] 重点\n> 读不阻塞写，写不阻塞读。\n"
	if err := os.WriteFile(mdPath, []byte(localMD), 0o644); err != nil {
		t.Fatal(err)
	}

	if err := run(t.Context(), []string{"post", "push", postDir, "--json"}); err != nil {
		t.Fatalf("post push 失败：%v", err)
	}
	if !strings.Contains(capturedMarkdown, "> [!tip] 重点") {
		t.Fatalf("服务端应原样收到原生 Obsidian callout 语法：\n%s", capturedMarkdown)
	}
	// 验证本地原文件未被改写。
	rawAfter, err := os.ReadFile(mdPath)
	if err != nil || string(rawAfter) != localMD {
		t.Fatalf("push 不应修改本地 Obsidian 原文件")
	}

	// 3. 模拟远端 etag 被网页后台改动 -> 本地直接 push 应报冲突拒绝覆盖。
	currentEtag = "99"
	if err := run(t.Context(), []string{"post", "push", mdPath}); err == nil || !strings.Contains(err.Error(), "版本冲突") {
		t.Fatalf("远端 etag 变化时应触发冲突保护，实际：%v", err)
	}

	// 4. 正常发布并验证同步状态自动更新 etag。
	currentEtag = "1"
	if err := run(t.Context(), []string{"post", "publish", "pg-mvcc-notes", "--json"}); err != nil {
		t.Fatalf("post publish 失败：%v", err)
	}
	st, ok, err := loadPostState(mdPath)
	if err != nil || !ok || st.Etag != "2" {
		t.Fatalf("publish 后未刷新本地状态 etag：ok=%v st=%+v err=%v", ok, st, err)
	}

	// 5. 拉取文章到本地新目录，验证附件图片自动下载并写入 SHA-256 缓存。
	pullDir := filepath.Join(tmp, "pulled")
	if err := run(t.Context(), []string{"post", "pull", "pg-mvcc-notes", "--out", pullDir, "--json"}); err != nil {
		t.Fatalf("post pull 失败：%v", err)
	}
	imgBytes, err := os.ReadFile(filepath.Join(pullDir, "diagram.png"))
	if err != nil || string(imgBytes) != "fake-png-bytes" {
		t.Fatalf("pull 未自动下载附件图片：bytes=%q err=%v", string(imgBytes), err)
	}
	pullState, ok, err := loadPostState(filepath.Join(pullDir, "index.md"))
	if err != nil || !ok || pullState.Assets["diagram.png"].SHA256 == "" || pullState.Assets["diagram.png"].AssetID != "asset-img-1" {
		t.Fatalf("pull 未缓存附件 SHA-256：%+v", pullState.Assets)
	}
}
