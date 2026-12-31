// Package markdown 将带 YAML 元数据的 Markdown 渲染为可预览和发布的 HTML。
package markdown

import (
	"bytes"
	"fmt"
	"net/url"
	"regexp"
	"strconv"
	"strings"
	"unicode"

	"github.com/frozenf1sh/closure-desk/server/internal/publishing"
	"github.com/microcosm-cc/bluemonday"
	"github.com/yuin/goldmark"
	"github.com/yuin/goldmark/ast"
	"github.com/yuin/goldmark/extension"
	goldhtml "github.com/yuin/goldmark/renderer/html"
	"github.com/yuin/goldmark/text"
	"go.yaml.in/yaml/v3"
	"golang.org/x/net/html"
	"golang.org/x/net/html/atom"
)

var (
	frontMatter = regexp.MustCompile(`^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)`)
	words       = regexp.MustCompile(`[\x{4e00}-\x{9fff}]|[A-Za-z0-9_]+`)
)

// Renderer 共用无状态 Markdown 解析器和只读 HTML 清洗规则。
type Renderer struct {
	markdown goldmark.Markdown
	policy   *bluemonday.Policy
}

// New 配置 GFM 和允许出现在正文中的 HTML 元素及属性。
func New() *Renderer {
	policy := bluemonday.NewPolicy()
	policy.AllowElements("p", "br", "hr", "strong", "em", "s", "del", "ul", "ol", "li", "blockquote",
		"h1", "h2", "h3", "h4", "h5", "h6", "pre", "code", "table", "thead", "tbody", "tr", "th", "td",
		"details", "summary", "a", "img", "kbd", "mark", "sub", "sup")
	policy.AllowAttrs("open").OnElements("details")
	policy.AllowAttrs("href").OnElements("a")
	policy.AllowAttrs("src", "alt").OnElements("img")
	policy.AllowAttrs("width", "height").Matching(imgDimAttrPattern).OnElements("img")
	policy.AllowAttrs("title").OnElements("a", "img")
	policy.AllowAttrs("start").Matching(regexp.MustCompile(`^\d+$`)).OnElements("ol")
	policy.AllowAttrs("class").Matching(regexp.MustCompile(`^language-[a-zA-Z0-9_+#.\-]+$`)).OnElements("code")
	policy.AllowAttrs("class").Matching(regexp.MustCompile(`^post-math-(inline|block)$`)).OnElements("span")
	policy.RequireParseableURLs(true)
	policy.AllowRelativeURLs(true)
	policy.AllowURLSchemes("http", "https", "mailto")
	return &Renderer{
		markdown: goldmark.New(
			goldmark.WithExtensions(extension.GFM, calloutExtension{}, mathExtension{}),
			goldmark.WithRendererOptions(goldhtml.WithUnsafe()),
		),
		policy: policy,
	}
}

// DraftTitle 尝试提取标题。未写完的元数据交给后台以 slug 展示。
func (r *Renderer) DraftTitle(source string) string {
	fields, _, err := splitSource(source)
	if err != nil {
		return ""
	}
	return scalar(fields["title"], "!!str")
}

// Render 校验元数据和图片来源，生成清洗后的正文、锚点和阅读统计。
func (r *Renderer) Render(source string, resolve publishing.ResolveImage) (publishing.Rendered, error) {
	fields, body, err := splitSource(source)
	if err != nil {
		return publishing.Rendered{}, err
	}
	var result publishing.Rendered
	result.Title = scalar(fields["title"], "!!str")
	result.Description = scalar(fields["description"], "!!str")
	result.Date = scalar(fields["date"], "!!str", "!!timestamp")
	if result.Title == "" || result.Description == "" || !publishing.ValidDate(result.Date) {
		return result, fmt.Errorf("%w：title、description 和 YYYY-MM-DD 日期均为必填", publishing.ErrInvalid)
	}
	result.Tags, err = tags(fields["tags"])
	if err != nil {
		return result, err
	}
	doc := r.markdown.Parser().Parse(text.NewReader(body))
	nodes, err := r.renderContainer(body, doc)
	if err != nil {
		return result, err
	}
	if len(nodes) == 0 {
		return result, fmt.Errorf("%w：缺少可渲染的正文", publishing.ErrInvalid)
	}

	usedIDs := map[string]bool{}
	root := newElement("div")
	var plain strings.Builder
	for _, node := range nodes {
		if node.Type == html.TextNode && strings.TrimSpace(node.Data) == "" {
			continue
		}
		root.AppendChild(node)
		appendText(&plain, node, true)
		if heading, ok := setHeadingID(node, usedIDs); ok {
			result.Headings = append(result.Headings, heading)
		}
		if err := decorate(node, resolve); err != nil {
			return result, err
		}
	}
	if root.FirstChild == nil {
		return result, fmt.Errorf("%w：缺少可渲染的正文", publishing.ErrInvalid)
	}
	var output bytes.Buffer
	for node := root.FirstChild; node != nil; node = node.NextSibling {
		if err := html.Render(&output, node); err != nil {
			return result, err
		}
	}

	result.HTML = output.String()
	result.WordCount, result.ReadingMinutes = stats(plain.String())
	return result, nil
}

// splitSource 分离 YAML 与正文，检出重复键并保留 YAML 标量类型。
func splitSource(source string) (map[string]*yaml.Node, []byte, error) {
	data := []byte(source)
	match := frontMatter.FindSubmatchIndex(data)
	if match == nil {
		return nil, nil, fmt.Errorf("%w：文章需要 YAML front matter", publishing.ErrInvalid)
	}
	var root yaml.Node
	if err := yaml.Unmarshal(data[match[2]:match[3]], &root); err != nil ||
		len(root.Content) != 1 || root.Content[0].Kind != yaml.MappingNode {
		return nil, nil, fmt.Errorf("%w：front matter 必须是合法的 YAML 映射", publishing.ErrInvalid)
	}
	fields := map[string]*yaml.Node{}
	children := root.Content[0].Content
	for i := 0; i < len(children); i += 2 {
		key := scalar(children[i], "!!str")
		if _, exists := fields[key]; key == "" || exists {
			return nil, nil, fmt.Errorf("%w：front matter 含空键或重复键", publishing.ErrInvalid)
		}
		fields[key] = children[i+1]
	}
	return fields, data[match[1]:], nil
}

// scalar 只接受指定类型的非空标量。
func scalar(node *yaml.Node, allowed ...string) string {
	if node != nil && node.Kind == yaml.ScalarNode && !strings.ContainsRune(node.Value, 0) {
		for _, tag := range allowed {
			if node.ShortTag() == tag {
				return strings.TrimSpace(node.Value)
			}
		}
	}
	return ""
}

// tags 校验标签序列，并保留文档中的顺序。
func tags(node *yaml.Node) ([]string, error) {
	result := []string{}
	if node == nil {
		return result, nil
	}
	invalid := fmt.Errorf("%w：tags 必须由非空字符串组成", publishing.ErrInvalid)
	if node.Kind != yaml.SequenceNode {
		return nil, invalid
	}
	for _, item := range node.Content {
		tag := scalar(item, "!!str")
		if tag == "" {
			return nil, invalid
		}
		result = append(result, tag)
	}
	return result, nil
}

// setHeadingID 为顶层标题生成 Unicode 锚点，并为重复标题追加序号。
func setHeadingID(node *html.Node, used map[string]bool) (publishing.Heading, bool) {
	if node.Type != html.ElementNode || len(node.Data) != 2 || node.Data[0] != 'h' ||
		node.Data[1] < '1' || node.Data[1] > '6' {
		return publishing.Heading{}, false
	}
	var text strings.Builder
	appendText(&text, node, false)
	label := strings.TrimSpace(text.String())
	if label == "" {
		return publishing.Heading{}, false
	}
	cleaned := strings.Map(func(r rune) rune {
		if unicode.IsLetter(r) || unicode.IsNumber(r) || unicode.IsSpace(r) || r == '_' || r == '-' {
			return unicode.ToLower(r)
		}
		return -1
	}, label)
	base := strings.Join(strings.Fields(cleaned), "-")
	if base == "" {
		base = "section"
	}
	id := base
	for suffix := 2; used[id]; suffix++ {
		id = base + "-" + strconv.Itoa(suffix)
	}
	used[id] = true
	node.Attr = append(node.Attr, html.Attribute{Key: "id", Val: id})
	return publishing.Heading{ID: id, Label: label, Level: uint32(node.Data[1] - '0')}, true
}

// appendText 收集正文显示文本，统计模式下跳过代码块并隔开文本节点。
func appendText(buffer *strings.Builder, node *html.Node, forStats bool) {
	if node.Type == html.TextNode {
		buffer.WriteString(node.Data)
		if forStats {
			buffer.WriteByte(' ')
		}
	}
	if forStats && node.DataAtom == atom.Pre {
		return
	}
	for child := node.FirstChild; child != nil; child = child.NextSibling {
		appendText(buffer, child, forStats)
	}
}

// stats 按每分钟 320 个中文字符和 220 个英文词估算阅读时间。
func stats(text string) (uint32, uint32) {
	var cjk, latin uint32
	for _, word := range words.FindAllString(text, -1) {
		if word[0] >= 0x80 {
			cjk++
		} else {
			latin++
		}
	}
	minutes := (cjk*220 + latin*320 + 320*220 - 1) / (320 * 220)
	return cjk + latin, max(1, minutes)
}

// decorate 为正文图片、代码与表格补充阅览室使用的结构。
func decorate(node *html.Node, resolve publishing.ResolveImage) error {
	for child := node.FirstChild; child != nil; {
		next := child.NextSibling
		if err := decorate(child, resolve); err != nil {
			return err
		}
		child = next
	}
	switch node.DataAtom {
	case atom.Span:
		cls := attribute(node, "class")
		if cls == "post-math-inline" || cls == "post-math-block" {
			// 确保公式容器内只包含纯文本源码，防止原始 HTML 混入子元素。
			var raw strings.Builder
			appendText(&raw, node, false)
			for node.FirstChild != nil {
				node.RemoveChild(node.FirstChild)
			}
			node.AppendChild(&html.Node{Type: html.TextNode, Data: raw.String()})
		}
	case atom.Img:
		address, err := url.Parse(attribute(node, "src"))
		if err != nil || attribute(node, "src") == "" {
			return fmt.Errorf("%w：图片 URL 无效", publishing.ErrInvalid)
		}
		if !address.IsAbs() {
			path := strings.TrimPrefix(address.Path, "./")
			if resolve == nil || address.Host != "" || !publishing.ValidAttachmentPath(path) {
				return publishing.ErrAttachment
			}
			mediaURL, err := resolve(path)
			if err != nil {
				return err
			}
			for i := range node.Attr {
				if node.Attr[i].Key == "src" {
					node.Attr[i].Val = mediaURL
				}
			}
		} else if (address.Scheme != "https" && address.Scheme != "http") || address.Host == "" || address.User != nil {
			return fmt.Errorf("%w：图片需要完整的 HTTP 或 HTTPS URL", publishing.ErrInvalid)
		}
		applyImageSize(node)
		node.Attr = append(node.Attr, html.Attribute{Key: "loading", Val: "lazy"})
	case atom.Table:
		wrap(node, newElement("div", "class", "post-table-wrap", "tabindex", "0", "role", "region", "aria-label", "表格，可横向滚动"))
	case atom.Pre:
		code := node.FirstChild
		if code != nil && code.DataAtom == atom.Code {
			language := strings.TrimPrefix(attribute(code, "class"), "language-")
			if language == "" {
				language = "text"
			}
			var raw strings.Builder
			appendText(&raw, code, false)
			if highlighted, ok := highlightCode(language, raw.String()); ok {
				for code.FirstChild != nil {
					code.RemoveChild(code.FirstChild)
				}
				for _, child := range highlighted {
					code.AppendChild(child)
				}
				node.Attr = append(node.Attr, html.Attribute{Key: "class", Val: "chroma"})
			}
			label := newElement("span")
			label.AppendChild(&html.Node{Type: html.TextNode, Data: language})
			bar := newElement("div", "class", "post-code-bar")
			bar.AppendChild(label)
			button := newElement("button", "type", "button", "class", "post-code-copy", "hidden", "")
			button.AppendChild(&html.Node{Type: html.TextNode, Data: "复制"})
			bar.AppendChild(button)
			wrapper := newElement("div", "class", "post-code")
			wrapper.AppendChild(bar)
			wrap(node, wrapper)
		}
	}
	return nil
}

// renderContainer 按 AST 边界渲染块级子节点，保证所有用户内容先经 bluemonday 清洗，
// 再由服务端安全组装受控的提示块与块级公式 DOM，防止原始 HTML 伪造受控容器或绕过策略。
func (r *Renderer) renderContainer(source []byte, container ast.Node) ([]*html.Node, error) {
	var out []*html.Node
	var chunk bytes.Buffer
	flush := func() error {
		if chunk.Len() == 0 {
			return nil
		}
		sanitized := r.policy.SanitizeBytes(chunk.Bytes())
		chunk.Reset()
		parsed, err := html.ParseFragment(bytes.NewReader(sanitized),
			&html.Node{Type: html.ElementNode, Data: "div", DataAtom: atom.Div})
		if err != nil {
			return err
		}
		out = append(out, parsed...)
		return nil
	}
	for child := container.FirstChild(); child != nil; child = child.NextSibling() {
		if callout, ok := child.(*Callout); ok {
			if err := flush(); err != nil {
				return nil, err
			}
			box := newElement("div", "class", "post-callout post-callout-"+callout.Variant)
			title := newElement("div", "class", "post-callout-title")
			title.AppendChild(&html.Node{Type: html.TextNode, Data: callout.Title})
			box.AppendChild(title)
			inner, err := r.renderContainer(source, callout)
			if err != nil {
				return nil, err
			}
			for _, item := range inner {
				box.AppendChild(item)
			}
			out = append(out, box)
			continue
		}
		if mathBlock, ok := child.(*MathBlock); ok {
			if err := flush(); err != nil {
				return nil, err
			}
			if raw := mathBlock.Raw(); raw != "" {
				box := newElement("div", "class", "post-math-block")
				box.AppendChild(&html.Node{Type: html.TextNode, Data: raw})
				out = append(out, box)
			}
			continue
		}
		if hasManagedBlock(child) {
			if err := flush(); err != nil {
				return nil, err
			}
			wrapped, err := r.renderWrappedWithManagedBlocks(source, child)
			if err != nil {
				return nil, err
			}
			out = append(out, wrapped...)
			continue
		}
		if err := r.markdown.Renderer().Render(&chunk, source, child); err != nil {
			return nil, err
		}
	}
	if err := flush(); err != nil {
		return nil, err
	}
	return out, nil
}

// hasManagedBlock 检查子树中是否嵌套了需要服务端直接组装 DOM 的受控容器（提示块或块级公式）。
func hasManagedBlock(node ast.Node) bool {
	found := false
	_ = ast.Walk(node, func(n ast.Node, entering bool) (ast.WalkStatus, error) {
		if entering && (n.Kind() == KindCallout || n.Kind() == KindMathBlock) {
			found = true
			return ast.WalkStop, nil
		}
		return ast.WalkContinue, nil
	})
	return found
}

// renderWrappedWithManagedBlocks 递归处理包含提示块或块级公式的引用或列表容器，保持嵌套结构和清洗边界完整。
func (r *Renderer) renderWrappedWithManagedBlocks(source []byte, node ast.Node) ([]*html.Node, error) {
	switch n := node.(type) {
	case *ast.Blockquote:
		el := newElement("blockquote")
		children, err := r.renderContainer(source, n)
		if err != nil {
			return nil, err
		}
		for _, child := range children {
			el.AppendChild(child)
		}
		return []*html.Node{el}, nil
	case *ast.List:
		tag := "ul"
		var attrs []string
		if n.IsOrdered() {
			tag = "ol"
			if n.Start != 1 {
				attrs = []string{"start", strconv.Itoa(n.Start)}
			}
		}
		el := newElement(tag, attrs...)
		for item := n.FirstChild(); item != nil; item = item.NextSibling() {
			li := newElement("li")
			children, err := r.renderContainer(source, item)
			if err != nil {
				return nil, err
			}
			for _, child := range children {
				li.AppendChild(child)
			}
			el.AppendChild(li)
		}
		return []*html.Node{el}, nil
	default:
		return r.renderContainer(source, node)
	}
}

// wrap 保留节点在正文中的位置，并把它移进呈现容器。
func wrap(node, wrapper *html.Node) {
	parent := node.Parent
	parent.InsertBefore(wrapper, node)
	parent.RemoveChild(node)
	wrapper.AppendChild(node)
}

// newElement 构造服务端固定的 HTML 元素和属性。
func newElement(name string, attrs ...string) *html.Node {
	node := &html.Node{Type: html.ElementNode, Data: name, DataAtom: atom.Lookup([]byte(name))}
	for i := 0; i < len(attrs); i += 2 {
		node.Attr = append(node.Attr, html.Attribute{Key: attrs[i], Val: attrs[i+1]})
	}
	return node
}

// attribute 读取已经过 HTML 清洗的属性值。
func attribute(node *html.Node, key string) string {
	for _, attr := range node.Attr {
		if attr.Key == key {
			return attr.Val
		}
	}
	return ""
}
