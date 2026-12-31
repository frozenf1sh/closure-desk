package main

import (
	"slices"
	"strings"
	"testing"
)

func TestConvertObsidianMarkdown(t *testing.T) {
	input := strings.Join([]string{
		"---",
		"title: MVCC 笔记",
		"date: 2026-12-31",
		"description: PostgreSQL MVCC 机制整理",
		"tags: [后端, PostgreSQL]",
		"---",
		"",
		"![[arch.png]]",
		"![[flow.webp|数据流向]]",
		"![[wide.jpg|640]]",
		"![[other-note]]",
		"",
		"> [!tip] 实战经验",
		"> 尽量避免长事务。",
		"> 参考 ![[tx.png|事务图]]",
		"",
		"```md",
		"![[code-block-should-not-change.png]]",
		"> [!warning] 代码块内原样保留",
		"```",
	}, "\n")

	got := convertObsidianMarkdown(input)

	wants := []string{
		"![](arch.png)",
		"![数据流向](flow.webp)",
		"![](wide.jpg)",
		"![[other-note]]",
		"::: tip 实战经验",
		"尽量避免长事务。",
		"参考 ![事务图](tx.png)",
		":::",
		"![[code-block-should-not-change.png]]",
		"> [!warning] 代码块内原样保留",
	}
	for _, want := range wants {
		if !strings.Contains(got, want) {
			t.Fatalf("转换结果缺少预期片段 %q\n实际输出：\n%s", want, got)
		}
	}
}

func TestExtractRelativeImages(t *testing.T) {
	md := strings.Join([]string{
		"![a](./diagram.png)",
		"![b](assets/sub.webp \"title\")",
		"![c](https://example.com/remote.png)",
		"![d](/media/already-absolute)",
		`<img src="cover.jpg" alt="cover">`,
		"```",
		"![ignored](inside-code.png)",
		"```",
	}, "\n")

	got, err := extractRelativeImages(md)
	if err != nil {
		t.Fatalf("提取相对图片失败：%v", err)
	}
	want := []string{"assets/sub.webp", "cover.jpg", "diagram.png"}
	if !slices.Equal(got, want) {
		t.Fatalf("提取结果不符：got=%v want=%v", got, want)
	}

	if _, err := extractRelativeImages("![](../secret.png)"); err == nil {
		t.Fatal("越界路径 ../secret.png 应当被拒绝")
	}
}

func TestParseFrontMatterAndInferSlug(t *testing.T) {
	md := "---\ntitle: 测试标题\ndate: 2026-12-31\ndescription: 一句话摘要\ntags: [后端, Go]\n---\n\n正文\n"
	meta, err := parseFrontMatter(md)
	if err != nil {
		t.Fatalf("合法 front matter 解析失败：%v", err)
	}
	if meta.Title != "测试标题" || meta.Date != "2026-12-31" || len(meta.Tags) != 2 {
		t.Fatalf("解析字段异常：%+v", meta)
	}

	slug, err := inferSlug("", "", "", "/tmp/blog/posts/go-context-notes/index.md")
	if err != nil || slug != "go-context-notes" {
		t.Fatalf("从目录名推断 slug 失败：slug=%q err=%v", slug, err)
	}
	slug2, err := inferSlug("", "", "", "/tmp/blog/posts/simple-note.md")
	if err != nil || slug2 != "simple-note" {
		t.Fatalf("从文件名推断 slug 失败：slug=%q err=%v", slug2, err)
	}
	if _, err := inferSlug("Bad_Slug!", "", "", "/tmp/a.md"); err == nil {
		t.Fatal("非法 slug 应当被拒绝")
	}
}

func TestConvertObsidianWikiAndRelativePostLinks(t *testing.T) {
	known := map[string]string{
		"hello-world":   "你好世界",
		"pg-mvcc-notes": "PostgreSQL MVCC 笔记",
	}
	input := strings.Join([]string{
		"参考 [[hello-world]] 和 [[posts/pg-mvcc-notes/index|MVCC 详解]]。",
		"锚点 [[hello-world#背景|建站背景]] 与相对路径 [旧文](../hello-world/index.md#尾巴)。",
		"行内代码 `[[hello-world]]` 和 `[a](../hello-world/index.md)` 保持原样。",
		"私人笔记 [[内部草稿]] 应触发警告。",
	}, "\n")

	got, warnings := convertObsidianMarkdownWithLinks(input, known)

	wants := []string{
		"参考 [你好世界](/articles/hello-world/) 和 [MVCC 详解](/articles/pg-mvcc-notes/)。",
		"锚点 [建站背景](/articles/hello-world/#背景) 与相对路径 [旧文](/articles/hello-world/#尾巴)。",
		"行内代码 `[[hello-world]]` 和 `[a](../hello-world/index.md)` 保持原样。",
		"私人笔记 [[内部草稿]] 应触发警告。",
	}
	for _, want := range wants {
		if !strings.Contains(got, want) {
			t.Fatalf("链接转换缺少预期片段 %q\n实际输出：\n%s", want, got)
		}
	}
	if !slices.Equal(warnings, []string{"[[内部草稿]]"}) {
		t.Fatalf("悬空双链警告不符：%v", warnings)
	}
}

func TestSiteToObsidianRoundTrip(t *testing.T) {
	siteMD := strings.Join([]string{
		"---",
		"title: 往返测试",
		"date: 2026-12-31",
		"description: 验证 pull 与 push 双向幂等",
		"tags: [测试]",
		"---",
		"",
		"::: tip 碎碎念",
		"第一段内容。",
		"",
		"第二段带站内链接 [你好世界](/articles/hello-world/#背景)。",
		":::",
		"",
		"行内代码 `[x](/articles/hello-world/)` 保持不变。",
		"",
		"```md",
		"::: warning 代码块里的提示块不转换",
		"原样保留",
		":::",
		"```",
	}, "\n")

	obsMD := convertSiteToObsidianMarkdown(siteMD)
	for _, want := range []string{
		"> [!tip] 碎碎念",
		"> 第一段内容。",
		">",
		"> 第二段带站内链接 [你好世界](../hello-world/index.md#背景)。",
		"行内代码 `[x](/articles/hello-world/)` 保持不变。",
		"::: warning 代码块里的提示块不转换",
	} {
		if !strings.Contains(obsMD, want) {
			t.Fatalf("Site -> Obsidian 缺少预期片段 %q\n实际输出：\n%s", want, obsMD)
		}
	}

	backToSite, warnings := convertObsidianMarkdownWithLinks(obsMD, nil)
	if len(warnings) != 0 {
		t.Fatalf("往返不应产生警告：%v", warnings)
	}
	if backToSite != siteMD {
		t.Fatalf("Obsidian -> Site 往返不一致：\n--- got ---\n%s\n--- want ---\n%s", backToSite, siteMD)
	}
}
