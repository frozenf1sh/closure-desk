package publishing

import (
	"fmt"
	"path"
	"slices"
	"strings"
	"unicode"
	"unicode/utf8"
)

// Attachment 将原稿里的逻辑相对路径绑定到一个不可变的就绪图片。
type Attachment struct {
	Path, AssetID string
}

// ResolveImage 将文章内相对图片路径转成当前视图可用的 URL。
type ResolveImage func(path string) (string, error)

// ValidAttachmentPath 检查不含上级遍历、反斜杠和控制字符的规范相对路径。
func ValidAttachmentPath(value string) bool {
	return value != "" && len(value) <= 512 && utf8.ValidString(value) && !strings.HasPrefix(value, "/") &&
		!strings.ContainsAny(value, "\\?#") && strings.IndexFunc(value, unicode.IsControl) == -1 &&
		value != "." && value != ".." && !strings.HasPrefix(value, "../") && path.Clean(value) == value
}

// normalizeAttachments 校验原始路径和 ID，并按路径排列以生成确定的回执摘要。
func normalizeAttachments(input []Attachment) ([]Attachment, error) {
	if len(input) > 100 {
		return nil, fmt.Errorf("%w：附件数量超出上限", ErrInvalid)
	}
	items := slices.Clone(input)
	slices.SortFunc(items, func(a, b Attachment) int { return strings.Compare(a.Path, b.Path) })
	for i := range items {
		if !ValidAttachmentPath(items[i].Path) || (i > 0 && items[i-1].Path == items[i].Path) {
			return nil, fmt.Errorf("%w：附件路径无效或重复", ErrInvalid)
		}
		id, err := parseID(items[i].AssetID)
		if err != nil {
			return nil, err
		}
		items[i].AssetID = id
	}
	return items, nil
}

// imageResolver 只允许 Markdown 引用该稿显式绑定的逻辑路径。
func (s *Service) imageResolver(items []Attachment, private bool) ResolveImage {
	if len(items) == 0 || s.mediaURL == nil {
		return nil
	}
	ids := make(map[string]string, len(items))
	for _, item := range items {
		ids[item.Path] = item.AssetID
	}
	return func(path string) (string, error) {
		id, ok := ids[path]
		if !ok {
			return "", fmt.Errorf("%w：%s", ErrAttachment, path)
		}
		return s.mediaURL(id, private), nil
	}
}
