package markdown

import (
	"regexp"
	"strings"

	"github.com/yuin/goldmark"
	"github.com/yuin/goldmark/ast"
	"github.com/yuin/goldmark/parser"
	"github.com/yuin/goldmark/text"
	"github.com/yuin/goldmark/util"
)

// calloutLabels 定义四种受支持提示块的默认中文标题。
var calloutLabels = map[string]string{
	"note":    "提示",
	"tip":     "小贴士",
	"warning": "注意",
	"danger":  "警告",
}

// calloutHeaderRe 匹配 Obsidian / GFM 标准告警块首行：[!note] / [!TIP] 自定义标题 / [!warning]+ 标题。
var calloutHeaderRe = regexp.MustCompile(`^\[!([a-zA-Z]+)\][+-]?(?:[ \t]+(.*))?$`)

const (
	attrCalloutVariant = "_callout_variant"
	attrCalloutTitle   = "_callout_title"
)

// KindCallout 是提示块容器的 goldmark AST 节点类型。
var KindCallout = ast.NewNodeKind("Callout")

// Callout 表示 Markdown 中的 > [!note|tip|warning|danger] 提示块。
type Callout struct {
	ast.BaseBlock
	Variant string
	Title   string
}

// Dump 输出调试用的 AST 结构信息。
func (n *Callout) Dump(source []byte, level int) {
	ast.DumpHelper(n, source, level, map[string]string{
		"Variant": n.Variant,
		"Title":   n.Title,
	}, nil)
}

// Kind 实现 ast.Node 接口，返回提示块节点的固定类型标识。
func (n *Callout) Kind() ast.NodeKind { return KindCallout }

// normalizeCalloutVariant 将 Obsidian / GFM 常见提示块类型归一到站点四种视觉变体。
func normalizeCalloutVariant(raw string) (string, bool) {
	switch strings.ToLower(strings.TrimSpace(raw)) {
	case "note", "info", "abstract", "summary", "tldr":
		return "note", true
	case "tip", "hint", "success", "check", "done":
		return "tip", true
	case "warning", "caution", "attention", "important":
		return "warning", true
	case "danger", "error", "fail", "failure", "bug":
		return "danger", true
	default:
		return "", false
	}
}

// calloutParagraphTransformer 在行内解析前识别 blockquote 首行的 [!kind] 标记，
// 裁剪掉首行标记并在父 blockquote 上记录提示块元数据，保证首行标题与正文行内解析完全解耦。
type calloutParagraphTransformer struct{}

func (t *calloutParagraphTransformer) Transform(node *ast.Paragraph, reader text.Reader, _ parser.Context) {
	bq, ok := node.Parent().(*ast.Blockquote)
	if !ok || bq.FirstChild() != node || node.Lines().Len() == 0 {
		return
	}
	seg := node.Lines().At(0)
	firstLine := strings.TrimSpace(string(seg.Value(reader.Source())))
	m := calloutHeaderRe.FindStringSubmatch(firstLine)
	if m == nil {
		return
	}
	variant, ok := normalizeCalloutVariant(m[1])
	if !ok {
		return
	}
	title := strings.TrimSpace(m[2])
	if title == "" {
		title = calloutLabels[variant]
	}

	bq.SetAttributeString(attrCalloutVariant, variant)
	bq.SetAttributeString(attrCalloutTitle, title)

	if node.Lines().Len() == 1 {
		bq.RemoveChild(bq, node)
	} else {
		node.Lines().SetSliced(1, node.Lines().Len())
	}
}

// calloutASTTransformer 将标记过的 Blockquote 替换为受控的 Callout 块节点（自底向上支持嵌套）。
type calloutASTTransformer struct{}

func (t *calloutASTTransformer) Transform(doc *ast.Document, _ text.Reader, _ parser.Context) {
	var targets []*ast.Blockquote
	_ = ast.Walk(doc, func(n ast.Node, entering bool) (ast.WalkStatus, error) {
		if !entering {
			if bq, ok := n.(*ast.Blockquote); ok {
				if _, ok := bq.AttributeString(attrCalloutVariant); ok {
					targets = append(targets, bq)
				}
			}
		}
		return ast.WalkContinue, nil
	})
	for _, bq := range targets {
		parent := bq.Parent()
		if parent == nil {
			continue
		}
		vRaw, _ := bq.AttributeString(attrCalloutVariant)
		tRaw, _ := bq.AttributeString(attrCalloutTitle)
		variant, _ := vRaw.(string)
		title, _ := tRaw.(string)

		callout := &Callout{Variant: variant, Title: title}
		for child := bq.FirstChild(); child != nil; {
			next := child.NextSibling()
			bq.RemoveChild(bq, child)
			callout.AppendChild(callout, child)
			child = next
		}
		parent.ReplaceChild(parent, bq, callout)
	}
}

// calloutExtension 将 Obsidian / GFM 风格的提示块转换器挂载到 goldmark 实例。
type calloutExtension struct{}

// Extend 注册段落与 AST 转换器，使 > [!note|tip|warning|danger] 直接渲染为受控提示块。
func (calloutExtension) Extend(m goldmark.Markdown) {
	m.Parser().AddOptions(
		parser.WithParagraphTransformers(util.Prioritized(&calloutParagraphTransformer{}, 100)),
		parser.WithASTTransformers(util.Prioritized(&calloutASTTransformer{}, 100)),
	)
}
