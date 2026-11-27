package markdown

import (
	"bytes"
	"strings"

	"github.com/yuin/goldmark"
	"github.com/yuin/goldmark/ast"
	"github.com/yuin/goldmark/parser"
	"github.com/yuin/goldmark/text"
	"github.com/yuin/goldmark/util"
)

// calloutLabels 定义四种受支持提示块的默认中文标题，与旧前端 markdown.js 对齐。
var calloutLabels = map[string]string{
	"note":    "提示",
	"tip":     "小贴士",
	"warning": "注意",
	"danger":  "警告",
}

// KindCallout 是提示块容器的 goldmark AST 节点类型。
var KindCallout = ast.NewNodeKind("Callout")

// Callout 表示 Markdown 中的 ::: note/tip/warning/danger 容器块。
type Callout struct {
	ast.BaseBlock
	Variant  string
	Title    string
	fenceLen int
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

type calloutParser struct{}

// Trigger 只在行首遇到冒号时尝试解析提示块围栏。
func (p *calloutParser) Trigger() []byte { return []byte{':'} }

// Open 识别形如 "::: note" 或 "::: tip 自定义标题" 的起始围栏。
func (p *calloutParser) Open(_ ast.Node, reader text.Reader, _ parser.Context) (ast.Node, parser.State) {
	line, _ := reader.PeekLine()
	indent, pos := util.IndentWidth(line, reader.LineOffset())
	if indent > 3 || pos >= len(line) || line[pos] != ':' {
		return nil, parser.NoChildren
	}
	colons := 0
	for pos+colons < len(line) && line[pos+colons] == ':' {
		colons++
	}
	if colons < 3 {
		return nil, parser.NoChildren
	}
	info := strings.TrimSpace(string(line[pos+colons:]))
	if info == "" {
		return nil, parser.NoChildren
	}
	kind, custom, _ := strings.Cut(info, " ")
	defaultTitle, ok := calloutLabels[kind]
	if !ok {
		return nil, parser.NoChildren
	}
	title := strings.TrimSpace(custom)
	if title == "" {
		title = defaultTitle
	}
	reader.AdvanceToEOL()
	return &Callout{Variant: kind, Title: title, fenceLen: colons}, parser.HasChildren
}

// Continue 检查当前行是否为匹配的闭合围栏，否则继续解析块内 Markdown。
func (p *calloutParser) Continue(node ast.Node, reader text.Reader, _ parser.Context) parser.State {
	callout := node.(*Callout)
	line, _ := reader.PeekLine()
	indent, pos := util.IndentWidth(line, reader.LineOffset())
	if indent <= 3 && pos < len(line) && line[pos] == ':' {
		colons := 0
		for pos+colons < len(line) && line[pos+colons] == ':' {
			colons++
		}
		if colons >= callout.fenceLen && len(bytes.TrimSpace(line[pos+colons:])) == 0 {
			reader.AdvanceToEOL()
			return parser.Close
		}
	}
	return parser.Continue | parser.HasChildren
}

// Close 结束提示块解析，无需额外收尾状态。
func (p *calloutParser) Close(ast.Node, text.Reader, parser.Context) {}

// CanInterruptParagraph 允许提示块在紧邻段落之后直接开启，与 markdown-it-container 行为一致。
func (p *calloutParser) CanInterruptParagraph() bool { return true }

// CanAcceptIndentedLine 允许子块自行处理缩进语义。
func (p *calloutParser) CanAcceptIndentedLine() bool { return false }

// calloutExtension 将提示块解析器挂载到 goldmark 实例。
type calloutExtension struct{}

// Extend 注册高优先级的提示块块级解析器。
func (calloutExtension) Extend(m goldmark.Markdown) {
	m.Parser().AddOptions(parser.WithBlockParsers(util.Prioritized(&calloutParser{}, 100)))
}
