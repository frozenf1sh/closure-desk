// Package pagination 签发和校验以展示顺序及 UUID 定位的公开游标。
package pagination

import (
	"crypto/hmac"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"strings"
	"time"

	"github.com/frozenf1sh/closure-desk/server/internal/edit"
)

// Key 包含完整的排序键（数值排序键或时间戳排序键 + UUID）。
type Key struct {
	Order int32
	ID    string
	At    time.Time `json:",omitempty"`
}

// Page 保存本次查询的范围与已验证的末项排序键。
type Page struct {
	After Key
	Size  int
	scope string
	key   []byte
}

// Parse 检查大小、签名和用于绑定领域及筛选条件的查询范围。
func Parse(secret []byte, scope string, size int, token string) (Page, error) {
	if size == 0 {
		size = 30
	}
	if size < 1 || size > 100 {
		return Page{}, edit.ErrInvalid
	}
	page := Page{Size: size, scope: scope, key: secret}
	if token == "" {
		return page, nil
	}
	raw, sig, ok := strings.Cut(token, ".")
	if !ok || len(token) > 512 || !hmac.Equal([]byte(sig), []byte(page.signature(raw))) {
		return Page{}, edit.ErrInvalid
	}
	data, err := base64.RawURLEncoding.Strict().DecodeString(raw)
	if err != nil || json.Unmarshal(data, &page.After) != nil {
		return Page{}, edit.ErrInvalid
	}
	if _, err := edit.ID(page.After.ID); err != nil {
		return Page{}, err
	}
	return page, nil
}

// Finish 根据多取的一条结果决定是否签发下一页。
func Finish[T any](page Page, items []T, key func(T) Key) ([]T, string, error) {
	if len(items) <= page.Size {
		return items, "", nil
	}
	data, err := json.Marshal(key(items[page.Size-1]))
	if err != nil {
		return nil, "", err
	}
	raw := base64.RawURLEncoding.EncodeToString(data)
	return items[:page.Size], raw + "." + page.signature(raw), nil
}

// signature 区分站点分页密钥的用途和每个列表的筛选范围。
func (p Page) signature(raw string) string {
	mac := hmac.New(sha256.New, p.key)
	mac.Write([]byte("closuredesk:order:v1:" + p.scope + "\x00" + raw))
	return base64.RawURLEncoding.EncodeToString(mac.Sum(nil))
}
