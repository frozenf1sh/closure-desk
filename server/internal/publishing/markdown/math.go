package markdown

import (
	"bytes"
	stdhtml "html"
	"strings"

	"github.com/yuin/goldmark"
	"github.com/yuin/goldmark/ast"
	"github.com/yuin/goldmark/parser"
	"github.com/yuin/goldmark/renderer"
	"github.com/yuin/goldmark/text"
	"github.com/yuin/goldmark/util"
)

// KindMathBlock 是块级 LaTeX 公式（$$...$$）的 goldmark AST 节点类型。
var KindMathBlock = ast.NewNodeKind("MathBlock")

// KindMathInline 是行内 LaTeX 公式（$...$）的 goldmark AST 节点类型。
var KindMathInline = ast.NewNodeKind("MathInline")

// MathBlock 表示独立段落的块级 LaTeX 公式。
type MathBlock struct {
	ast.BaseBlock
	lines  []string
	closed bool
}

// Kind 实现 ast.Node 接口。
func (n *MathBlock) Kind() ast.NodeKind { return KindMathBlock }

// Dump 输出调试用的 AST 结构信息。
func (n *MathBlock) Dump(source []byte, level int) {
	ast.DumpHelper(n, source, level, map[string]string{
		"Raw": n.Raw(),
	}, nil)
}

// Raw 返回去掉首尾多余空白后的完整 LaTeX 源码。
func (n *MathBlock) Raw() string {
	return strings.TrimSpace(strings.Join(n.lines, "\n"))
}

// MathInline 表示段落、列表、表格或标题中的行内 LaTeX 公式。
type MathInline struct {
	ast.BaseInline
	Raw     string
	Display bool
}

// Kind 实现 ast.Node 接口。
func (n *MathInline) Kind() ast.NodeKind { return KindMathInline }

// Dump 输出调试用的 AST 结构信息。
func (n *MathInline) Dump(source []byte, level int) {
	ast.DumpHelper(n, source, level, map[string]string{
		"Raw": n.Raw,
	}, nil)
}

type mathBlockParser struct{}

// Trigger 只在行首遇到美元符号时尝试开启块级公式。
func (p *mathBlockParser) Trigger() []byte { return []byte{'$'} }

// Open 识别单行 "$$E = mc^2$$" 或多行 "$$\n...\n$$" 块级公式。
func (p *mathBlockParser) Open(_ ast.Node, reader text.Reader, _ parser.Context) (ast.Node, parser.State) {
	line, _ := reader.PeekLine()
	indent, pos := util.IndentWidth(line, reader.LineOffset())
	if indent > 3 || pos+1 >= len(line) || line[pos] != '$' || line[pos+1] != '$' {
		return nil, parser.NoChildren
	}
	// 排除三个及以上连续美元符号（如 $$$），避免误判非公式分隔线。
	if pos+2 < len(line) && line[pos+2] == '$' {
		return nil, parser.NoChildren
	}

	rawLine := trimLineEnding(line[pos+2:])
	trimmed := bytes.TrimSpace(rawLine)

	// 单行块级公式：$$ ... $$
	if len(trimmed) > 0 && hasUnescapedDoubleDollarSuffix(trimmed) {
		inner := bytes.TrimSpace(trimmed[:len(trimmed)-2])
		if len(inner) == 0 {
			return nil, parser.NoChildren
		}
		reader.AdvanceToEOL()
		return &MathBlock{
			lines:  []string{string(inner)},
			closed: true,
		}, parser.NoChildren
	}

	// 多行块级公式：独立 $$ 行，或 $$ 后紧跟首行公式（如 $$\begin{aligned}）。
	node := &MathBlock{}
	if len(trimmed) > 0 {
		node.lines = append(node.lines, string(rawLine))
	}
	reader.AdvanceToEOL()
	return node, parser.NoChildren
}

// Continue 读取多行块级公式正文，直到遇到独立或行尾的闭合 $$。
func (p *mathBlockParser) Continue(node ast.Node, reader text.Reader, _ parser.Context) parser.State {
	mathNode := node.(*MathBlock)
	if mathNode.closed {
		return parser.Close
	}
	line, _ := reader.PeekLine()
	indent, pos := util.IndentWidth(line, reader.LineOffset())
	if indent <= 3 && pos+1 < len(line) && line[pos] == '$' && line[pos+1] == '$' {
		after := bytes.TrimSpace(trimLineEnding(line[pos+2:]))
		if len(after) == 0 {
			reader.AdvanceToEOL()
			mathNode.closed = true
			return parser.Close
		}
	}

	rawLine := trimLineEnding(line)
	trimmedRight := bytes.TrimRight(rawLine, " \t")
	if hasUnescapedDoubleDollarSuffix(trimmedRight) {
		before := trimmedRight[:len(trimmedRight)-2]
		if len(bytes.TrimSpace(before)) > 0 {
			mathNode.lines = append(mathNode.lines, string(before))
		}
		reader.AdvanceToEOL()
		mathNode.closed = true
		return parser.Close
	}

	mathNode.lines = append(mathNode.lines, string(rawLine))
	reader.AdvanceToEOL()
	return parser.Continue | parser.NoChildren
}

// Close 结束块级公式解析。
func (p *mathBlockParser) Close(ast.Node, text.Reader, parser.Context) {}

// CanInterruptParagraph 允许块级公式紧邻段落直接开启。
func (p *mathBlockParser) CanInterruptParagraph() bool { return true }

// CanAcceptIndentedLine 保留块级公式内部的多级缩进（如矩阵、aligned 环境）。
func (p *mathBlockParser) CanAcceptIndentedLine() bool { return true }

type mathInlineParser struct{}

// Trigger 在行内遇到美元符号时尝试匹配公式。
func (p *mathInlineParser) Trigger() []byte { return []byte{'$'} }

// Parse 按 Pandoc / GitHub 规则解析行内公式 $...$（以及段落内的 $$...$$），
// 避免误伤 "$5 到 $10" 等普通货币表达。
func (p *mathInlineParser) Parse(_ ast.Node, block text.Reader, _ parser.Context) ast.Node {
	line, _ := block.PeekLine()
	if len(line) < 3 || line[0] != '$' {
		return nil
	}

	savedLine, savedSegment := block.Position()

	// 段落内联的双美元公式：$$...$$
	if line[1] == '$' {
		if len(line) >= 3 && line[2] == '$' {
			return nil
		}
		block.Advance(2)
		if expr, ok := scanInlineMath(block, true); ok {
			return &MathInline{Raw: expr, Display: true}
		}
		block.SetPosition(savedLine, savedSegment)
		return nil
	}

	// 标准行内公式：$...$，开头 $ 后不能紧跟空白。
	if isMathSpace(line[1]) {
		return nil
	}
	block.Advance(1)
	if expr, ok := scanInlineMath(block, false); ok {
		return &MathInline{Raw: expr, Display: false}
	}
	block.SetPosition(savedLine, savedSegment)
	return nil
}

// scanInlineMath 扫描行内公式直到合法闭合定界符，支持软换行与 \$ 转义，不跨空行。
func scanInlineMath(block text.Reader, display bool) (string, bool) {
	var buf bytes.Buffer
	for {
		line, _ := block.PeekLine()
		if len(line) == 0 {
			return "", false
		}
		for i := 0; i < len(line); {
			b := line[i]
			if b == '\\' && i+1 < len(line) && line[i+1] != '\n' && line[i+1] != '\r' {
				buf.WriteByte(b)
				buf.WriteByte(line[i+1])
				i += 2
				continue
			}
			// 不允许行内公式跨越 Markdown 行内代码片段（`...`），防止 "$10 与 `$x$`" 被错误吞并。
			if b == '`' && bytes.IndexByte(line[i+1:], '`') >= 0 {
				return "", false
			}
			if b == '$' {
				if display {
					if i+1 < len(line) && line[i+1] == '$' {
						content := strings.TrimSpace(buf.String())
						if content == "" {
							return "", false
						}
						block.Advance(i + 2)
						return content, true
					}
					return "", false
				}
				// 单美元闭合：不能是连续 $$，前一个字符不能是空白，后一个字符不能是数字。
				// LaTeX 数学模式内不允许未转义的裸 $，若当前 $ 不合法则直接放弃匹配。
				nextIsDollar := i+1 < len(line) && line[i+1] == '$'
				nextIsDigit := i+1 < len(line) && line[i+1] >= '0' && line[i+1] <= '9'
				raw := buf.Bytes()
				prevIsSpace := len(raw) == 0 || isMathSpace(raw[len(raw)-1])
				if !nextIsDollar && !nextIsDigit && !prevIsSpace {
					block.Advance(i + 1)
					return string(raw), true
				}
				return "", false
			}
			if b == '\n' || b == '\r' {
				break
			}
			buf.WriteByte(b)
			i++
		}

		// 跨软换行继续扫描，但遇到空行即中止，防止跨段落误匹配。
		block.AdvanceToEOL()
		nextLine, _ := block.PeekLine()
		if len(nextLine) == 0 || len(bytes.TrimSpace(nextLine)) == 0 {
			return "", false
		}
		buf.WriteByte('\n')
	}
}

type mathHTMLRenderer struct{}

// RegisterFuncs 注册块级与行内公式的 HTML 渲染器。
func (r *mathHTMLRenderer) RegisterFuncs(reg renderer.NodeRendererFuncRegisterer) {
	reg.Register(KindMathBlock, r.renderMathBlock)
	reg.Register(KindMathInline, r.renderMathInline)
}

func (r *mathHTMLRenderer) renderMathBlock(w util.BufWriter, _ []byte, node ast.Node, entering bool) (ast.WalkStatus, error) {
	if !entering {
		return ast.WalkContinue, nil
	}
	n := node.(*MathBlock)
	_, _ = w.WriteString(`<div class="post-math-block">`)
	_, _ = w.WriteString(stdhtml.EscapeString(n.Raw()))
	_, _ = w.WriteString("</div>\n")
	return ast.WalkSkipChildren, nil
}

func (r *mathHTMLRenderer) renderMathInline(w util.BufWriter, _ []byte, node ast.Node, entering bool) (ast.WalkStatus, error) {
	if !entering {
		return ast.WalkContinue, nil
	}
	n := node.(*MathInline)
	cls := "post-math-inline"
	if n.Display {
		cls = "post-math-block"
	}
	_, _ = w.WriteString(`<span class="` + cls + `">`)
	_, _ = w.WriteString(stdhtml.EscapeString(n.Raw))
	_, _ = w.WriteString(`</span>`)
	return ast.WalkSkipChildren, nil
}

// mathExtension 将 LaTeX 块级与行内公式解析器及渲染器挂载到 goldmark 实例。
type mathExtension struct{}

// Extend 注册公式解析器与安全 HTML 输出。
func (mathExtension) Extend(m goldmark.Markdown) {
	m.Parser().AddOptions(
		parser.WithBlockParsers(util.Prioritized(&mathBlockParser{}, 100)),
		parser.WithInlineParsers(util.Prioritized(&mathInlineParser{}, 150)),
	)
	m.Renderer().AddOptions(
		renderer.WithNodeRenderers(util.Prioritized(&mathHTMLRenderer{}, 100)),
	)
}

func trimLineEnding(line []byte) []byte {
	line = bytes.TrimSuffix(line, []byte("\n"))
	return bytes.TrimSuffix(line, []byte("\r"))
}

func isMathSpace(b byte) bool {
	return b == ' ' || b == '\t' || b == '\n' || b == '\r'
}

// hasUnescapedDoubleDollarSuffix 检查字节切片是否以未转义的 "$$" 结尾。
func hasUnescapedDoubleDollarSuffix(b []byte) bool {
	if len(b) < 2 || b[len(b)-1] != '$' || b[len(b)-2] != '$' {
		return false
	}
	backslashes := 0
	for i := len(b) - 3; i >= 0 && b[i] == '\\'; i-- {
		backslashes++
	}
	return backslashes%2 == 0
}
