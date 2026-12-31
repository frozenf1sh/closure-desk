package markdown

import (
	"errors"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/frozenf1sh/closure-desk/server/internal/publishing"
	"golang.org/x/net/html"
	"golang.org/x/net/html/atom"
)

// TestRenderPreservesSafeHTML 校验正文清洗保留折叠标签，并去掉脚本和事件属性。
func TestRenderPreservesSafeHTML(t *testing.T) {
	renderer := New()
	source := "---\ntitle: 标题\ndate: 2026-11-13\ndescription: 描述\n---\n\n" +
		"<details open onclick=\"alert(1)\"><summary>展开</summary><p>中文</p></details>\n\n" +
		"<script>alert(2)</script>\n\n" +
		"![示例](https://example.org/photo.png)\n\n" +
		"~~~go\nfunc main() { _ = \"skipped\" }\n~~~\n"
	result, err := renderer.Render(source, nil)
	if err != nil {
		t.Fatal(err)
	}
	for _, expected := range []string{
		"<details open", "<summary>展开</summary>", `loading="lazy"`,
		`class="post-code"`, `class="chroma"`, `class="ch-`,
	} {
		if !strings.Contains(result.HTML, expected) {
			t.Errorf("正文缺少 %s，得到 %s", expected, result.HTML)
		}
	}
	for _, unwanted := range []string{"<script", "onclick", "alert("} {
		if strings.Contains(result.HTML, unwanted) {
			t.Errorf("正文含有未清洗的 %s", unwanted)
		}
	}
	if result.WordCount != 4 || result.ReadingMinutes != 1 {
		t.Fatalf("代码或属性进入阅读统计：%d 字，%d 分钟", result.WordCount, result.ReadingMinutes)
	}
}

// TestRenderRejectsUnboundImages 校验 Markdown 与原始 HTML 的相对图片都必须绑定媒体。
func TestRenderRejectsUnboundImages(t *testing.T) {
	renderer := New()
	source := "---\ntitle: 标题\ndate: 2026-11-13\ndescription: 描述\n---\n\n"
	for _, image := range []string{"![说明](../image.svg)", `<img src="image.svg" alt="原始 HTML">`} {
		if _, err := renderer.Render(source+image, nil); !errors.Is(err, publishing.ErrAttachment) {
			t.Errorf("相对图片绕过了媒体校验：%s，%v", image, err)
		}
	}
}

// TestRenderCalloutsAndSafety 校验四种 Obsidian/GFM 提示块的默认/自定义标题、内嵌 Markdown 与防伪造/防 XSS 边界。
func TestRenderCalloutsAndSafety(t *testing.T) {
	renderer := New()
	source := "---\ntitle: 提示块\ndate: 2026-11-13\ndescription: 提示块验证\n---\n\n" +
		"> [!note]\n> 默认提示 **加粗** 与 `code`。\n\n" +
		"> [!tip] <script>alert(1)</script> 小技巧\n> 包含列表：\n>\n> - 第一条\n> - 第二条\n\n" +
		"> [!WARNING] 注意\n> ~~~go\n> var x = 1\n> ~~~\n\n" +
		"> [!danger]\n> <img src=\"x.png\" onerror=\"alert(2)\">\n\n" +
		"<div class=\"post-callout post-callout-danger\"><div class=\"post-callout-title\">伪造</div></div>\n"

	result, err := renderer.Render(source, func(p string) (string, error) {
		if p == "x.png" {
			return "/media/asset-x", nil
		}
		return "", publishing.ErrAttachment
	})
	if err != nil {
		t.Fatalf("渲染提示块失败：%v", err)
	}
	for _, expected := range []string{
		`<div class="post-callout post-callout-note"><div class="post-callout-title">提示</div>`,
		`<strong>加粗</strong>`,
		`<div class="post-callout post-callout-tip"><div class="post-callout-title">&lt;script&gt;alert(1)&lt;/script&gt; 小技巧</div>`,
		`<li>第一条</li>`,
		`<div class="post-callout post-callout-warning"><div class="post-callout-title">注意</div>`,
		`<pre class="chroma"><code class="language-go">`,
		`<div class="post-callout post-callout-danger"><div class="post-callout-title">警告</div>`,
		`src="/media/asset-x"`,
	} {
		if !strings.Contains(result.HTML, expected) {
			t.Errorf("缺少预期提示块输出 %s，实际：\n%s", expected, result.HTML)
		}
	}
	for _, forbidden := range []string{"<script>", "onerror", "伪造</div>"} {
		if strings.Contains(result.HTML, forbidden) {
			t.Errorf("存在未拦截内容 %s，实际：\n%s", forbidden, result.HTML)
		}
	}
}

// TestRenderExistingPosts 对照仓库内全部三篇现存文章，核对目录锚点、提示块、代码高亮与纯文本回退。
func TestRenderExistingPosts(t *testing.T) {
	renderer := New()
	postsDir := filepath.Join("..", "..", "..", "..", "web", "content", "posts")

	cases := []struct {
		file            string
		wantTitle       string
		wantHeadings    []string
		wantTags        []string
		wantSubstrings  []string
		wantNoSubstr    []string
		resolveExpected map[string]string
	}{
		{
			file:         "blog-as-desktop.md",
			wantTitle:    "把博客做成一个桌面",
			wantHeadings: []string{"首页阅读和关于", "窗口状态和浏览历史", "文章可以单独打开"},
			wantTags:     []string{"前端", "设计"},
		},
		{
			file:         "browser-terminal.md",
			wantTitle:    "在浏览器里模拟一个小终端",
			wantHeadings: []string{"用-pod-状态写简介", "把文件留在文件里", "注册一个命令"},
			wantTags:     []string{"JavaScript", "命令行"},
			wantSubstrings: []string{
				`<div class="post-code"><div class="post-code-bar"><span>sh</span>`,
				`<div class="post-code"><div class="post-code-bar"><span>js</span>`,
				`<pre class="chroma">`,
				`class="ch-`,
			},
		},
		{
			file:         "markdown-showcase.md",
			wantTitle:    "Markdown 排版示例",
			wantHeadings: []string{"标题与列表", "无序列表", "有序列表", "引用与表格", "图片", "提示块", "代码块", "自定义-html"},
			wantTags:     []string{"Markdown", "排版"},
			resolveExpected: map[string]string{
				"illustration.svg": "/media/demo-svg",
			},
			wantSubstrings: []string{
				`<div class="post-table-wrap"`,
				`src="/media/demo-svg"`,
				`loading="lazy"`,
				`<div class="post-callout post-callout-note"><div class="post-callout-title">提示</div>`,
				`<div class="post-callout post-callout-tip"><div class="post-callout-title">小技巧</div>`,
				`<div class="post-callout post-callout-warning"><div class="post-callout-title">注意</div>`,
				`<div class="post-callout post-callout-danger"><div class="post-callout-title">警告</div>`,
				`<div class="post-code-bar"><span>js</span>`,
				`<div class="post-code-bar"><span>bash</span>`,
				`<div class="post-code-bar"><span>example</span>`,
				`<pre><code class="language-example">这里是一段纯文本。`,
				`<details>`,
				`<summary>展开查看</summary>`,
			},
			wantNoSubstr: []string{
				"[!note]",
				"[!tip]",
				"[!warning]",
				"[!danger]",
			},
		},
	}

	for _, tc := range cases {
		t.Run(tc.file, func(t *testing.T) {
			raw, err := os.ReadFile(filepath.Join(postsDir, tc.file))
			if err != nil {
				t.Fatalf("读取 %s 失败：%v", tc.file, err)
			}
			var resolve publishing.ResolveImage
			if tc.resolveExpected != nil {
				resolve = func(p string) (string, error) {
					if target, ok := tc.resolveExpected[p]; ok {
						return target, nil
					}
					return "", publishing.ErrAttachment
				}
			}
			out, err := renderer.Render(string(raw), resolve)
			if err != nil {
				t.Fatalf("渲染 %s 失败：%v", tc.file, err)
			}
			if out.Title != tc.wantTitle {
				t.Fatalf("标题 = %q，期望 %q", out.Title, tc.wantTitle)
			}
			if len(out.Headings) != len(tc.wantHeadings) {
				t.Fatalf("目录数量 = %d，期望 %d：%#v", len(out.Headings), len(tc.wantHeadings), out.Headings)
			}
			for i, wantID := range tc.wantHeadings {
				if out.Headings[i].ID != wantID {
					t.Errorf("标题 %d 锚点 = %q，期望 %q", i, out.Headings[i].ID, wantID)
				}
			}
			if strings.Join(out.Tags, ",") != strings.Join(tc.wantTags, ",") {
				t.Errorf("标签 = %v，期望 %v", out.Tags, tc.wantTags)
			}
			for _, sub := range tc.wantSubstrings {
				if !strings.Contains(out.HTML, sub) {
					t.Errorf("缺少片段 %q\n实际 HTML：\n%s", sub, out.HTML)
				}
			}
			for _, bad := range tc.wantNoSubstr {
				if strings.Contains(out.HTML, bad) {
					t.Errorf("不应残留原始语法 %q", bad)
				}
			}
			if out.WordCount == 0 || out.ReadingMinutes < 1 {
				t.Errorf("阅读统计异常：%d 字 / %d 分钟", out.WordCount, out.ReadingMinutes)
			}
		})
	}
}

// TestHighlightPreservesCopyText 校验 Chroma 高亮后 code 节点的纯文本内容与原始代码逐字符一致，保障复制按钮正确。
func TestHighlightPreservesCopyText(t *testing.T) {
	renderer := New()
	wantCode := "function greet(name) {\n  return `Hello, ${name}!`;\n}\n"
	source := "---\ntitle: 代码复制\ndate: 2026-11-13\ndescription: 验证文本还原\n---\n\n```js\n" + wantCode + "```\n"
	out, err := renderer.Render(source, nil)
	if err != nil {
		t.Fatal(err)
	}
	nodes, err := html.ParseFragment(strings.NewReader(out.HTML), &html.Node{
		Type: html.ElementNode, Data: "div", DataAtom: atom.Div,
	})
	if err != nil {
		t.Fatal(err)
	}
	var findCode func(*html.Node) *html.Node
	findCode = func(n *html.Node) *html.Node {
		if n.DataAtom == atom.Code {
			return n
		}
		for c := n.FirstChild; c != nil; c = c.NextSibling {
			if found := findCode(c); found != nil {
				return found
			}
		}
		return nil
	}
	var codeNode *html.Node
	for _, n := range nodes {
		if codeNode = findCode(n); codeNode != nil {
			break
		}
	}
	if codeNode == nil {
		t.Fatal("未找到渲染后的 code 节点")
	}
	var got strings.Builder
	appendText(&got, codeNode, false)
	if got.String() != wantCode {
		t.Fatalf("高亮后代码纯文本不匹配：\ngot:  %q\nwant: %q", got.String(), wantCode)
	}
}

// TestHighlightCSSDualTheme 校验双主题高亮 CSS 同时覆盖浅色、深色手动切换与系统暗色模式。
func TestHighlightCSSDualTheme(t *testing.T) {
	css := HighlightCSS()
	for _, needle := range []string{
		".chroma .ch-k",
		`:root[data-mode="dark"] .chroma .ch-k`,
		`@media (prefers-color-scheme: dark)`,
		`:root:not([data-mode="light"]) .chroma .ch-k`,
	} {
		if !strings.Contains(css, needle) {
			t.Errorf("双主题高亮 CSS 缺少 %q", needle)
		}
	}
	if strings.Contains(css, "background-color:") {
		t.Errorf("token 样式不应写入 background-color 干扰代码块容器底色")
	}
}

// TestRenderLatexMath 校验行内公式、块级公式、嵌套容器保护、货币不误判与 XSS 边界。
func TestRenderLatexMath(t *testing.T) {
	renderer := New()
	source := "---\ntitle: 公式测试\ndate: 2026-11-13\ndescription: LaTeX 数学公式校验\n---\n\n" +
		"行内公式 $a_1 + b_2 = c_{1,2}$ 与比较 $x < y$ 以及转义 $\\$5 + \\$3$。\n\n" +
		"普通货币价格是 $5 到 $10 之间，且行内代码 `$E=mc^2$` 不应被当作公式。\n\n" +
		"单行块级公式：\n\n" +
		"$$E = mc^2$$\n\n" +
		"多行矩阵：\n\n" +
		"$$\n\\begin{aligned}\n  f(x) &= \\int_0^\\infty e^{-x^2}\\,dx \\\\\n       &= \\frac{\\sqrt{\\pi}}{2}\n\\end{aligned}\n$$\n\n" +
		"> [!tip] 公式提示\n" +
		"> 提示块内支持 $e^{i\\pi} + 1 = 0$ 与块级公式：\n>\n" +
		"> $$\n> \\sum_{k=1}^n k = \\frac{n(n+1)}{2}\n> $$\n\n" +
		"> 引用内公式：\n>\n> $$\n> a^2 + b^2 = c^2\n> $$\n\n" +
		"<span class=\"post-math-inline\"><script>alert(1)</script>x_1</span>\n"

	out, err := renderer.Render(source, nil)
	if err != nil {
		t.Fatalf("渲染 LaTeX 失败：%v", err)
	}
	for _, expected := range []string{
		`<span class="post-math-inline">a_1 + b_2 = c_{1,2}</span>`,
		`<span class="post-math-inline">x &lt; y</span>`,
		`<span class="post-math-inline">\$5 + \$3</span>`,
		`价格是 $5 到 $10 之间`,
		`<code>$E=mc^2$</code>`,
		`<div class="post-math-block">E = mc^2</div>`,
		`<div class="post-math-block">\begin{aligned}`,
		`f(x) &amp;= \int_0^\infty e^{-x^2}\,dx \\`,
		`<span class="post-math-inline">e^{i\pi} + 1 = 0</span>`,
		`<div class="post-math-block">\sum_{k=1}^n k = \frac{n(n+1)}{2}</div>`,
		"<blockquote><p>引用内公式：</p>\n<div class=\"post-math-block\">a^2 + b^2 = c^2</div></blockquote>",
		`<span class="post-math-inline">x_1</span>`,
	} {
		if !strings.Contains(out.HTML, expected) {
			t.Errorf("缺少预期公式输出 %q\n实际 HTML：\n%s", expected, out.HTML)
		}
	}
	for _, forbidden := range []string{"<em>", "<script>", "alert(1)"} {
		if strings.Contains(out.HTML, forbidden) {
			t.Errorf("存在意外输出 %q\n实际 HTML：\n%s", forbidden, out.HTML)
		}
	}
}

// TestRenderImageCustomSize 校验 Obsidian 管道符尺寸语法、原生 HTML width/height 兼容、边界裁剪与防注入。
func TestRenderImageCustomSize(t *testing.T) {
	renderer := New()
	source := "---\ntitle: 图片尺寸\ndate: 2026-11-13\ndescription: 验证图片自定义尺寸\n---\n\n" +
		"![架构图|480](https://example.org/a.png)\n\n" +
		"![比例图|60%](https://example.org/b.png)\n\n" +
		"![双尺寸|400x260](https://example.org/c.png)\n\n" +
		"![|320](https://example.org/d.png)\n\n" +
		"![A | B 普通管道符](https://example.org/e.png)\n\n" +
		"![越界忽略|9999](https://example.org/f.png)\n\n" +
		"<img src=\"https://example.org/g.png\" alt=\"原生像素\" width=\"520\" style=\"position:fixed;background:red\">\n\n" +
		"<img src=\"https://example.org/h.png\" alt=\"原生百分比\" width=\"75%\">\n\n" +
		"<img src=\"https://example.org/i.png\" alt=\"原生纯高\" height=\"240\">\n"

	out, err := renderer.Render(source, nil)
	if err != nil {
		t.Fatalf("渲染图片尺寸失败：%v", err)
	}
	for _, expected := range []string{
		`<img src="https://example.org/a.png" alt="架构图" width="480" style="width:480px" loading="lazy"/>`,
		`<img src="https://example.org/b.png" alt="比例图" style="width:60%" loading="lazy"/>`,
		`<img src="https://example.org/c.png" alt="双尺寸" width="400" height="260" style="width:400px;aspect-ratio:400/260" loading="lazy"/>`,
		`<img src="https://example.org/d.png" alt="" width="320" style="width:320px" loading="lazy"/>`,
		`<img src="https://example.org/e.png" alt="A | B 普通管道符" loading="lazy"/>`,
		`<img src="https://example.org/f.png" alt="越界忽略|9999" loading="lazy"/>`,
		`<img src="https://example.org/g.png" alt="原生像素" width="520" style="width:520px" loading="lazy"/>`,
		`<img src="https://example.org/h.png" alt="原生百分比" style="width:75%" loading="lazy"/>`,
		`<img src="https://example.org/i.png" alt="原生纯高" height="240" style="width:auto;height:240px" loading="lazy"/>`,
	} {
		if !strings.Contains(out.HTML, expected) {
			t.Errorf("缺少预期图片输出 %q\n实际 HTML：\n%s", expected, out.HTML)
		}
	}
	for _, forbidden := range []string{"position:fixed", "background:red", `width="9999"`} {
		if strings.Contains(out.HTML, forbidden) {
			t.Errorf("存在未拦截样式或非法尺寸 %q\n实际 HTML：\n%s", forbidden, out.HTML)
		}
	}
}
