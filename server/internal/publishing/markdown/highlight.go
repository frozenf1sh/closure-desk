package markdown

import (
	"bytes"
	"strings"
	"sync"

	"github.com/alecthomas/chroma/v2"
	chromahtml "github.com/alecthomas/chroma/v2/formatters/html"
	"github.com/alecthomas/chroma/v2/lexers"
	"github.com/alecthomas/chroma/v2/styles"
	"golang.org/x/net/html"
	"golang.org/x/net/html/atom"
)

const chromaClassPrefix = "ch-"

var (
	chromaFormatter = chromahtml.New(
		chromahtml.WithClasses(true),
		chromahtml.PreventSurroundingPre(true),
		chromahtml.ClassPrefix(chromaClassPrefix),
	)
	highlightCSSOnce sync.Once
	highlightCSSBody string
)

// highlightCode 使用 Chroma 为已知语言生成带 token class 的 HTML 片段；
// 未知语言或纯文本返回 false，交由调用方保留纯文本展示。
func highlightCode(language, source string) ([]*html.Node, bool) {
	lang := strings.ToLower(strings.TrimSpace(language))
	if lang == "" || lang == "text" || lang == "plaintext" || lang == "txt" {
		return nil, false
	}
	lexer := lexers.Get(lang)
	if lexer == nil {
		return nil, false
	}
	lexer = chroma.Coalesce(lexer)
	iterator, err := lexer.Tokenise(nil, source)
	if err != nil {
		return nil, false
	}
	var rendered bytes.Buffer
	if err := chromaFormatter.Format(&rendered, styles.Fallback, iterator); err != nil {
		return nil, false
	}
	nodes, err := html.ParseFragment(&rendered, &html.Node{
		Type:     html.ElementNode,
		Data:     "code",
		DataAtom: atom.Code,
	})
	if err != nil {
		return nil, false
	}
	return nodes, true
}

// HighlightCSS 生成适配浅色（github）与深色（github-dark）双主题的 Chroma token 样式表。
// 同时兼容前端手动切换的 data-mode="dark" 与无脚本页面的系统 prefers-color-scheme。
func HighlightCSS() string {
	highlightCSSOnce.Do(func() {
		light := styles.Get("github")
		dark := styles.Get("github-dark")
		var out strings.Builder
		writeThemeCSS(&out, ".chroma", light)
		out.WriteString("\n:root[data-mode=\"dark\"] .chroma { color: #e6edf3; }\n")
		writeThemeCSS(&out, ":root[data-mode=\"dark\"] .chroma", dark)
		out.WriteString("\n@media (prefers-color-scheme: dark) {\n")
		out.WriteString("  :root:not([data-mode=\"light\"]) .chroma { color: #e6edf3; }\n")
		writeThemeCSS(&out, "  :root:not([data-mode=\"light\"]) .chroma", dark)
		out.WriteString("}\n")
		highlightCSSBody = out.String()
	})
	return highlightCSSBody
}

// writeThemeCSS 为给定主题输出各 Chroma token class 的前景色与字形规则，不覆盖代码块容器背景。
func writeThemeCSS(out *strings.Builder, scope string, style *chroma.Style) {
	if style == nil {
		return
	}
	for _, tokenType := range style.Types() {
		if tokenType == chroma.Background {
			continue
		}
		className, ok := chroma.StandardTypes[tokenType]
		if !ok || className == "" {
			continue
		}
		entry := style.Get(tokenType)
		// 仅保留文字前景和加粗/斜体/下划线属性，避免 token 自带背景色破坏纸感卡片底色。
		entry.Background = 0
		css := chromahtml.StyleEntryToCSS(entry)
		if css == "" {
			continue
		}
		out.WriteString(scope)
		out.WriteString(" .")
		out.WriteString(chromaClassPrefix)
		out.WriteString(className)
		out.WriteString(" { ")
		out.WriteString(css)
		out.WriteString("; }\n")
	}
}
