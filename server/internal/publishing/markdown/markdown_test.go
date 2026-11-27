package markdown

import (
	"errors"
	"strings"
	"testing"

	"github.com/frozenf1sh/closure-desk/server/internal/publishing"
)

// TestRenderPreservesSafeHTML 校验正文清洗保留折叠标签，并去掉脚本和事件属性。
func TestRenderPreservesSafeHTML(t *testing.T) {
	renderer := New()
	source := "---\ntitle: 标题\ndate: 2026-11-13\ndescription: 描述\n---\n\n" +
		"<details open onclick=\"alert(1)\"><summary>展开</summary><p>中文</p></details>\n\n" +
		"<script>alert(2)</script>\n\n" +
		"![示例](https://example.org/photo.png)\n\n" +
		"~~~go\nthe code is skipped\n~~~\n"
	result, err := renderer.Render(source, nil)
	if err != nil {
		t.Fatal(err)
	}
	for _, expected := range []string{"<details open", "<summary>展开</summary>", `loading="lazy"`, `class="post-code"`} {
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
