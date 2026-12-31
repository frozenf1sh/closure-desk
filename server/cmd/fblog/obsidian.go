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
	obsidianWikiLinkRe   = regexp.MustCompile(`\[\[([^\]|\r\n]+?)(?:\|([^\]\r\n]*))?\]\]`)
	relativePostLinkRe   = regexp.MustCompile(`\[([^\]\r\n]+)\]\(\.\./([a-z0-9]+(?:-[a-z0-9]+)*)/(?:index\.md)?(#[^)\s]+)?\)`)
	sitePostLinkRe       = regexp.MustCompile(`\[([^\]\r\n]+)\]\(/articles/([a-z0-9]+(?:-[a-z0-9]+)*)/?(#[^)\s]+)?\)`)
	obsidianCalloutRe    = regexp.MustCompile(`^>\s*\[!([a-zA-Z]+)\][+-]?\s*(.*)$`)
	siteCalloutOpenRe    = regexp.MustCompile(`^(:{3,})\s*(note|tip|warning|danger)(?:\s+(.*))?$`)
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
// 3. 站内文章互链 [[posts/<slug>/index|标题]] / [[<已知slug>|标题]] / [标题](../<slug>/index.md) -> [标题](/articles/<slug>/)
// 围栏代码块（``` / ~~~）与行内代码（`...`）内部内容保持原样不转换。
func convertObsidianMarkdown(source string) string {
	converted, _ := convertObsidianMarkdownWithLinks(source, nil)
	return converted
}

// convertObsidianMarkdownWithLinks 执行 Obsidian 语法转换，并返回未能映射到站内文章的悬空 wikilink 警告列表。
// knownPosts 为 slug -> title 的已知文章映射表（可为 nil）。
func convertObsidianMarkdownWithLinks(source string, knownPosts map[string]string) (string, []string) {
	lines := strings.Split(strings.ReplaceAll(source, "\r\n", "\n"), "\n")
	out := make([]string, 0, len(lines))
	inFence := false
	fenceChar := byte(0)
	fenceLen := 0
	var warnings []string
	warnSeen := map[string]bool{}
	addWarn := func(w string) {
		if !warnSeen[w] {
			warnSeen[w] = true
			warnings = append(warnings, w)
		}
	}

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
				convertedLine, ws := convertObsidianLineOutsideCode(bodyLine, knownPosts)
				for _, w := range ws {
					addWarn(w)
				}
				out = append(out, convertedLine)
			}
			out = append(out, ":::")
			continue
		}

		convertedLine, ws := convertObsidianLineOutsideCode(line, knownPosts)
		for _, w := range ws {
			addWarn(w)
		}
		out = append(out, convertedLine)
	}
	return strings.Join(out, "\n"), warnings
}

// convertSiteToObsidianMarkdown 在 pull 时将站点 Markdown 转为 Obsidian 友好格式：
// 1. ::: note|tip|warning|danger [标题] ... ::: -> > [!kind] [标题]
// 2. [标题](/articles/<slug>/#锚点) -> [标题](../<slug>/index.md#锚点)
// 围栏代码块与行内代码内部保持原样；与 convertObsidianMarkdownWithLinks 构成幂等往返。
func convertSiteToObsidianMarkdown(source string) string {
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

		if m := siteCalloutOpenRe.FindStringSubmatch(trimmed); m != nil {
			colons := len(m[1])
			kind := strings.ToLower(m[2])
			title := strings.TrimSpace(m[3])

			// 向后找到匹配的闭合 ::: 围栏，若未闭合则保持原样避免误改。
			closeIdx := -1
			for j := i + 1; j < len(lines); j++ {
				t := strings.TrimSpace(lines[j])
				if len(t) >= colons && strings.Trim(t, ":") == "" {
					closeIdx = j
					break
				}
			}
			if closeIdx > i {
				header := "> [!" + kind + "]"
				if title != "" {
					header += " " + title
				}
				out = append(out, header)
				for j := i + 1; j < closeIdx; j++ {
					body := convertSiteLinksOutsideCode(lines[j])
					if strings.TrimSpace(body) == "" {
						out = append(out, ">")
					} else {
						out = append(out, "> "+body)
					}
				}
				i = closeIdx
				continue
			}
		}

		out = append(out, convertSiteLinksOutsideCode(line))
	}
	return strings.Join(out, "\n")
}

// convertSiteLinksOutsideCode 跳过行内代码，将 [标题](/articles/<slug>/) 转为 [标题](../<slug>/index.md)。
func convertSiteLinksOutsideCode(line string) string {
	var b strings.Builder
	i := 0
	for i < len(line) {
		if line[i] == '`' {
			ticks := 0
			for i+ticks < len(line) && line[i+ticks] == '`' {
				ticks++
			}
			closeIdx := strings.Index(line[i+ticks:], strings.Repeat("`", ticks))
			if closeIdx >= 0 {
				end := i + ticks + closeIdx + ticks
				b.WriteString(line[i:end])
				i = end
				continue
			}
		}
		nextTick := strings.IndexByte(line[i:], '`')
		var seg string
		if nextTick < 0 {
			seg = line[i:]
			i = len(line)
		} else if nextTick == 0 {
			b.WriteByte('`')
			i++
			continue
		} else {
			seg = line[i : i+nextTick]
			i += nextTick
		}
		seg = sitePostLinkRe.ReplaceAllStringFunc(seg, func(match string) string {
			m := sitePostLinkRe.FindStringSubmatch(match)
			if len(m) < 3 {
				return match
			}
			label, slug := m[1], m[2]
			anchor := ""
			if len(m) >= 4 {
				anchor = m[3]
			}
			return fmt.Sprintf("[%s](../%s/index.md%s)", label, slug, anchor)
		})
		b.WriteString(seg)
	}
	return b.String()
}

// convertObsidianLineOutsideCode 跳过行内代码片段（`...`），转换普通文本中的嵌图与文章互链。
func convertObsidianLineOutsideCode(line string, knownPosts map[string]string) (string, []string) {
	var b strings.Builder
	var warnings []string
	i := 0
	for i < len(line) {
		if line[i] == '`' {
			ticks := 0
			for i+ticks < len(line) && line[i+ticks] == '`' {
				ticks++
			}
			closeIdx := strings.Index(line[i+ticks:], strings.Repeat("`", ticks))
			if closeIdx >= 0 {
				end := i + ticks + closeIdx + ticks
				b.WriteString(line[i:end])
				i = end
				continue
			}
		}
		nextTick := strings.IndexByte(line[i:], '`')
		var seg string
		if nextTick < 0 {
			seg = line[i:]
			i = len(line)
		} else if nextTick == 0 {
			b.WriteByte('`')
			i++
			continue
		} else {
			seg = line[i : i+nextTick]
			i += nextTick
		}
		seg = convertObsidianEmbedsInLine(seg)
		seg = convertRelativePostLinks(seg)
		seg, ws := convertObsidianWikiLinks(seg, knownPosts)
		warnings = append(warnings, ws...)
		b.WriteString(seg)
	}
	return b.String(), warnings
}

// convertRelativePostLinks 将 [标题](../<slug>/index.md#锚点) 转为 [标题](/articles/<slug>/#锚点)。
func convertRelativePostLinks(seg string) string {
	return relativePostLinkRe.ReplaceAllStringFunc(seg, func(match string) string {
		m := relativePostLinkRe.FindStringSubmatch(match)
		if len(m) < 3 {
			return match
		}
		label, slug := m[1], m[2]
		anchor := ""
		if len(m) >= 4 {
			anchor = m[3]
		}
		return fmt.Sprintf("[%s](/articles/%s/%s)", label, slug, anchor)
	})
}

// convertObsidianWikiLinks 将指向站内文章的 [[...]] 转为标准 Markdown 链接，并收集未解析的双链警告。
func convertObsidianWikiLinks(seg string, knownPosts map[string]string) (string, []string) {
	var warnings []string
	var out strings.Builder
	last := 0
	for _, loc := range obsidianWikiLinkRe.FindAllStringSubmatchIndex(seg, -1) {
		start, end := loc[0], loc[1]
		// 跳过图片嵌入 ![[...]]（非图片嵌入保留原样，前面已有 !）。
		if start > 0 && seg[start-1] == '!' {
			continue
		}
		out.WriteString(seg[last:start])
		rawTarget := strings.TrimSpace(seg[loc[2]:loc[3]])
		alias := ""
		if loc[4] >= 0 && loc[5] >= 0 {
			alias = strings.TrimSpace(seg[loc[4]:loc[5]])
		}
		slug, anchor, ok := resolveWikiPostTarget(rawTarget, knownPosts)
		if !ok {
			warnings = append(warnings, seg[start:end])
			out.WriteString(seg[start:end])
		} else {
			label := alias
			if label == "" {
				if title := strings.TrimSpace(knownPosts[slug]); title != "" {
					label = title
				} else {
					label = slug
				}
			}
			urlAnchor := ""
			if anchor != "" {
				urlAnchor = "#" + anchor
			}
			out.WriteString(fmt.Sprintf("[%s](/articles/%s/%s)", label, slug, urlAnchor))
		}
		last = end
	}
	out.WriteString(seg[last:])
	return out.String(), warnings
}

// resolveWikiPostTarget 识别 posts/<slug>(/index(.md)?) 或已知站内 <slug>，可选带 #锚点。
func resolveWikiPostTarget(raw string, knownPosts map[string]string) (slug, anchor string, ok bool) {
	target := strings.TrimSpace(raw)
	if before, after, hasHash := strings.Cut(target, "#"); hasHash {
		target = strings.TrimSpace(before)
		anchor = strings.TrimSpace(after)
	}
	target = strings.TrimPrefix(target, "./")
	target = strings.TrimPrefix(target, "/")

	explicitPostsPrefix := false
	if strings.HasPrefix(target, "posts/") {
		explicitPostsPrefix = true
		target = strings.TrimPrefix(target, "posts/")
	}
	target = strings.TrimSuffix(target, "/index.md")
	target = strings.TrimSuffix(target, "/index")
	target = strings.TrimSuffix(target, ".md")
	target = strings.TrimSuffix(target, "/")

	if !slugPattern.MatchString(target) {
		return "", "", false
	}
	if explicitPostsPrefix {
		return target, anchor, true
	}
	if _, exists := knownPosts[target]; exists {
		return target, anchor, true
	}
	return "", "", false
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
