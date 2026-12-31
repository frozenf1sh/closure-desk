package main

import (
	"errors"
	"fmt"
	"net/url"
	"path"
	"path/filepath"
	"regexp"
	"slices"
	"strconv"
	"strings"

	"go.yaml.in/yaml/v3"
)

var (
	slugPattern          = regexp.MustCompile(`^[a-z0-9]+(?:-[a-z0-9]+)*$`)
	frontMatterBlockRe   = regexp.MustCompile(`^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)`)
	obsidianImageEmbedRe = regexp.MustCompile(`!\[\[([^\]|\r\n]+?)(?:\|([^\]\r\n]*))?\]\]`)
	obsidianCalloutRe    = regexp.MustCompile(`^>\s*\[!([a-zA-Z]+)\][+-]?\s*(.*)$`)
	markdownImageRe      = regexp.MustCompile(`!\[[^\]]*\]\(([^)\r\n]+)\)`)
	htmlImageSrcRe       = regexp.MustCompile(`(?i)<img\b[^>]*\bsrc=["']([^"']+)["']`)
	dateYYYYMMDDRe       = regexp.MustCompile(`^\d{4}-\d{2}-\d{2}$`)
)

// frontMatterMeta 保存从本地 Markdown 提取的关键元数据。
type frontMatterMeta struct {
	Title       string
	Date        string
	Description string
	Tags        []string
	Slug        string
}

// parseFrontMatter 解析并校验文章头部 YAML front matter。
func parseFrontMatter(source string) (frontMatterMeta, error) {
	match := frontMatterBlockRe.FindStringSubmatchIndex(source)
	if match == nil {
		return frontMatterMeta{}, errors.New("文章缺少 YAML front matter（需以 --- 包裹 title / date / description / tags）")
	}
	var root yaml.Node
	if err := yaml.Unmarshal([]byte(source[match[2]:match[3]]), &root); err != nil {
		return frontMatterMeta{}, fmt.Errorf("front matter YAML 格式错误：%w", err)
	}
	if len(root.Content) != 1 || root.Content[0].Kind != yaml.MappingNode {
		return frontMatterMeta{}, errors.New("front matter 必须是 YAML 键值映射")
	}
	fields := map[string]*yaml.Node{}
	items := root.Content[0].Content
	for i := 0; i < len(items); i += 2 {
		key := strings.TrimSpace(items[i].Value)
		if key == "" {
			return frontMatterMeta{}, errors.New("front matter 包含空键")
		}
		if _, exists := fields[key]; exists {
			return frontMatterMeta{}, fmt.Errorf("front matter 包含重复键 %q", key)
		}
		fields[key] = items[i+1]
	}

	var meta frontMatterMeta
	if n := fields["title"]; n != nil && n.Kind == yaml.ScalarNode {
		meta.Title = strings.TrimSpace(n.Value)
	}
	if n := fields["description"]; n != nil && n.Kind == yaml.ScalarNode {
		meta.Description = strings.TrimSpace(n.Value)
	}
	if n := fields["date"]; n != nil && n.Kind == yaml.ScalarNode {
		meta.Date = strings.TrimSpace(n.Value)
	}
	if n := fields["slug"]; n != nil && n.Kind == yaml.ScalarNode {
		meta.Slug = strings.TrimSpace(n.Value)
	}
	if n := fields["tags"]; n != nil {
		if n.Kind != yaml.SequenceNode {
			return frontMatterMeta{}, errors.New("front matter 中的 tags 必须是列表，例如 tags: [后端, PostgreSQL]")
		}
		for _, item := range n.Content {
			if item.Kind == yaml.ScalarNode && strings.TrimSpace(item.Value) != "" {
				meta.Tags = append(meta.Tags, strings.TrimSpace(item.Value))
			}
		}
	}

	if meta.Title == "" {
		return frontMatterMeta{}, errors.New("front matter 缺少必填字段 title")
	}
	if meta.Description == "" {
		return frontMatterMeta{}, errors.New("front matter 缺少必填字段 description")
	}
	if !dateYYYYMMDDRe.MatchString(meta.Date) {
		return frontMatterMeta{}, fmt.Errorf("front matter 的 date 必须为 YYYY-MM-DD 格式，当前为 %q", meta.Date)
	}
	return meta, nil
}

// convertObsidianMarkdown 在内存中将 Obsidian 常见写法无损转为 closure-desk 支持的标准语法：
// 1. ![[image.png]] / ![[image.png|说明]] / ![[image.png|600]] -> ![说明](image.png)
// 2. > [!note|tip|warning|danger|info|caution|important] 标题 -> ::: <variant> 标题 ... :::
// 围栏代码块（``` / ~~~）内部内容保持原样不转换。
func convertObsidianMarkdown(source string) string {
	lines := strings.Split(strings.ReplaceAll(source, "\r\n", "\n"), "\n")
	out := make([]string, 0, len(lines))
	inFence := false
	fenceChar := byte(0)
	fenceLen := 0

	for i := 0; i < len(lines); i++ {
		line := lines[i]
		trimmed := strings.TrimLeft(line, " \t")
		if isFenceToggle(trimmed, inFence, fenceChar, fenceLen) {
			if !inFence {
				inFence = true
				fenceChar = trimmed[0]
				fenceLen = countLeading(trimmed, fenceChar)
			} else {
				inFence = false
				fenceChar = 0
				fenceLen = 0
			}
			out = append(out, line)
			continue
		}
		if inFence {
			out = append(out, line)
			continue
		}

		// 检查 Obsidian Callout 块：> [!type] title
		if m := obsidianCalloutRe.FindStringSubmatch(trimmed); m != nil {
			variant := mapObsidianCalloutKind(m[1])
			title := strings.TrimSpace(m[2])
			header := "::: " + variant
			if title != "" {
				header += " " + title
			}
			out = append(out, header)
			for i+1 < len(lines) {
				nextTrim := strings.TrimLeft(lines[i+1], " \t")
				if !strings.HasPrefix(nextTrim, ">") {
					break
				}
				i++
				bodyLine := strings.TrimPrefix(nextTrim, ">")
				bodyLine = strings.TrimPrefix(bodyLine, " ")
				out = append(out, convertObsidianEmbedsInLine(bodyLine))
			}
			out = append(out, ":::")
			continue
		}

		out = append(out, convertObsidianEmbedsInLine(line))
	}
	return strings.Join(out, "\n")
}

func mapObsidianCalloutKind(kind string) string {
	switch strings.ToLower(strings.TrimSpace(kind)) {
	case "tip", "hint", "success", "check", "done":
		return "tip"
	case "warning", "caution", "attention", "important":
		return "warning"
	case "danger", "error", "fail", "failure", "bug":
		return "danger"
	default:
		return "note"
	}
}

func convertObsidianEmbedsInLine(line string) string {
	return obsidianImageEmbedRe.ReplaceAllStringFunc(line, func(match string) string {
		parts := obsidianImageEmbedRe.FindStringSubmatch(match)
		if len(parts) < 2 {
			return match
		}
		target := strings.TrimSpace(parts[1])
		ext := strings.ToLower(path.Ext(target))
		if _, ok := mediaContentType("a" + ext); !ok {
			// 非图片/媒体嵌入（如嵌入其他笔记）保持原样。
			return match
		}
		alt := ""
		if len(parts) >= 3 {
			candidate := strings.TrimSpace(parts[2])
			// Obsidian 常用 |600 或 |600x400 控制宽度，不是 alt 文本。
			if candidate != "" && !isObsidianSizeSpec(candidate) {
				alt = candidate
			}
		}
		return fmt.Sprintf("![%s](%s)", alt, target)
	})
}

func isObsidianSizeSpec(s string) bool {
	if _, err := strconv.Atoi(s); err == nil {
		return true
	}
	w, h, ok := strings.Cut(strings.ToLower(s), "x")
	if !ok {
		return false
	}
	_, errW := strconv.Atoi(w)
	_, errH := strconv.Atoi(h)
	return errW == nil && errH == nil
}

func isFenceToggle(trimmed string, inFence bool, fenceChar byte, fenceLen int) bool {
	if len(trimmed) < 3 {
		return false
	}
	ch := trimmed[0]
	if ch != '`' && ch != '~' {
		return false
	}
	n := countLeading(trimmed, ch)
	if n < 3 {
		return false
	}
	if !inFence {
		return true
	}
	return ch == fenceChar && n >= fenceLen && strings.TrimSpace(trimmed[n:]) == ""
}

func countLeading(s string, ch byte) int {
	n := 0
	for n < len(s) && s[n] == ch {
		n++
	}
	return n
}

// extractRelativeImages 扫描正文中（代码块外）引用的所有本地相对路径图片。
func extractRelativeImages(source string) ([]string, error) {
	lines := strings.Split(strings.ReplaceAll(source, "\r\n", "\n"), "\n")
	inFence := false
	fenceChar := byte(0)
	fenceLen := 0
	seen := map[string]bool{}
	var result []string

	addCandidate := func(raw string) error {
		raw = strings.TrimSpace(raw)
		if raw == "" {
			return nil
		}
		// 去掉 Markdown 图片可选 title：![alt](img.png "title")
		if strings.HasPrefix(raw, "<") {
			if end := strings.Index(raw, ">"); end > 1 {
				raw = raw[1:end]
			}
		} else if idx := strings.IndexAny(raw, " \t"); idx > 0 {
			raw = raw[:idx]
		}
		if isExternalOrAbsolute(raw) {
			return nil
		}
		cleaned, err := normalizeAttachmentPath(raw)
		if err != nil {
			return err
		}
		if !seen[cleaned] {
			seen[cleaned] = true
			result = append(result, cleaned)
		}
		return nil
	}

	for _, line := range lines {
		trimmed := strings.TrimLeft(line, " \t")
		if isFenceToggle(trimmed, inFence, fenceChar, fenceLen) {
			if !inFence {
				inFence = true
				fenceChar = trimmed[0]
				fenceLen = countLeading(trimmed, fenceChar)
			} else {
				inFence = false
				fenceChar = 0
				fenceLen = 0
			}
			continue
		}
		if inFence {
			continue
		}
		for _, m := range markdownImageRe.FindAllStringSubmatch(line, -1) {
			if err := addCandidate(m[1]); err != nil {
				return nil, err
			}
		}
		for _, m := range htmlImageSrcRe.FindAllStringSubmatch(line, -1) {
			if err := addCandidate(m[1]); err != nil {
				return nil, err
			}
		}
	}
	slices.Sort(result)
	return result, nil
}

func isExternalOrAbsolute(raw string) bool {
	if strings.HasPrefix(raw, "/") || strings.HasPrefix(raw, "#") {
		return true
	}
	u, err := url.Parse(raw)
	if err != nil {
		return false
	}
	return u.Scheme != ""
}

func normalizeAttachmentPath(raw string) (string, error) {
	if strings.Contains(raw, "\\") || strings.ContainsAny(raw, "?#") {
		return "", fmt.Errorf("本地图片路径 %q 不能包含反斜杠、查询串或锚点", raw)
	}
	cleaned := path.Clean(strings.TrimPrefix(raw, "./"))
	if cleaned == "." || cleaned == "" || strings.HasPrefix(cleaned, "/") || cleaned == ".." || strings.HasPrefix(cleaned, "../") {
		return "", fmt.Errorf("本地图片路径 %q 超出文章目录范围", raw)
	}
	return cleaned, nil
}

// inferSlug 根据显式参数、本地状态、front matter 与文件路径推导合法 slug。
func inferSlug(explicitSlug, stateSlug, fmSlug, mdFilePath string) (string, error) {
	candidate := strings.TrimSpace(explicitSlug)
	if candidate == "" {
		candidate = strings.TrimSpace(stateSlug)
	}
	if candidate == "" {
		candidate = strings.TrimSpace(fmSlug)
	}
	if candidate == "" {
		base := filepath.Base(mdFilePath)
		if strings.EqualFold(base, "index.md") || strings.EqualFold(base, "README.md") {
			candidate = filepath.Base(filepath.Dir(mdFilePath))
		} else {
			candidate = strings.TrimSuffix(base, filepath.Ext(base))
		}
	}
	candidate = strings.ToLower(strings.TrimSpace(candidate))
	if !slugPattern.MatchString(candidate) || len(candidate) > 120 {
		return "", fmt.Errorf("slug %q 不合法（仅允许小写字母、数字与连字符，如 postgres-mvcc-notes），请用 --slug 指定", candidate)
	}
	return candidate, nil
}
