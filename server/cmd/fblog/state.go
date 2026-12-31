package main

import (
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"time"
)

const stateFilename = ".fblog.json"

// PostState 保存单篇文章本地目录的同步状态，用于冲突检测与已上传图片 SHA-256 复用。
type PostState struct {
	PostID     string                `json:"post_id,omitempty"`
	Slug       string                `json:"slug"`
	Etag       string                `json:"etag,omitempty"`
	LastSyncAt string                `json:"last_sync_at,omitempty"`
	Assets     map[string]AssetCache `json:"assets,omitempty"`
}

// AssetCache 记录本地相对路径对应的已上传媒体摘要与 ID。
type AssetCache struct {
	AssetID string `json:"asset_id"`
	SHA256  string `json:"sha256"`
}

func statePathForPost(mdFilePath string) string {
	dir := filepath.Dir(mdFilePath)
	base := filepath.Base(mdFilePath)
	if base == "index.md" {
		return filepath.Join(dir, stateFilename)
	}
	// 非目录结构的单文件文章，使用隐藏伴随文件 .<filename>.fblog.json。
	return filepath.Join(dir, "."+base+".fblog.json")
}

func loadPostState(mdFilePath string) (PostState, bool, error) {
	p := statePathForPost(mdFilePath)
	data, err := os.ReadFile(p)
	if errors.Is(err, os.ErrNotExist) {
		return PostState{Assets: map[string]AssetCache{}}, false, nil
	}
	if err != nil {
		return PostState{}, false, err
	}
	var st PostState
	if err := json.Unmarshal(data, &st); err != nil {
		return PostState{}, false, err
	}
	if st.Assets == nil {
		st.Assets = map[string]AssetCache{}
	}
	return st, true, nil
}

func savePostState(mdFilePath string, st PostState) error {
	st.LastSyncAt = time.Now().UTC().Format(time.RFC3339)
	data, err := json.MarshalIndent(st, "", "  ")
	if err != nil {
		return err
	}
	data = append(data, '\n')
	p := statePathForPost(mdFilePath)
	tmp := p + ".tmp"
	if err := os.WriteFile(tmp, data, 0o600); err != nil {
		return err
	}
	return os.Rename(tmp, p)
}
