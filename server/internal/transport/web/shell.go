package web

import (
	"errors"
	"html"
	"regexp"
	"strings"
)

var (
	shellSiteRoot = regexp.MustCompile(`<meta name="site-root" content="[^"]*">`)
	shellTitle    = regexp.MustCompile(`<title>[^<]*</title>`)
	shellDesc     = regexp.MustCompile(`<meta name="description" content="[^"]*">`)
	shellAssets   = regexp.MustCompile(`(src|href)="\./assets/`)
	shellBodyTag  = regexp.MustCompile(`<body(?:\s+class="([^"]*)")?>`)
)

// Shell 持有经过校验的 Vite 构建页面壳，用于按请求动态注入页面元数据与无脚本首屏内容。
type Shell struct {
	raw string
}

// ParseShell 检查 Vite 产出的 index.html 是否包含注入所需的标记。
func ParseShell(raw string) (*Shell, error) {
	if !strings.Contains(raw, "<!-- static-page -->") ||
		!shellSiteRoot.MatchString(raw) ||
		!shellTitle.MatchString(raw) ||
		!shellBodyTag.MatchString(raw) {
		return nil, errors.New("页面壳缺少 static-page、site-root、title 或 body 标记")
	}
	return &Shell{raw: raw}, nil
}

// Inject 将当前请求的页面标题、描述、公共基址、样式和无脚本正文填入 Vite 页面壳。
func (s *Shell) Inject(data pageData, fragment string) []byte {
	out := s.raw
	base := data.Home
	out = shellSiteRoot.ReplaceAllStringFunc(out, func(string) string {
		return `<meta name="site-root" content="` + html.EscapeString(base) + `">`
	})
	out = shellAssets.ReplaceAllString(out, `$1="`+base+`assets/`)
	out = shellTitle.ReplaceAllStringFunc(out, func(string) string {
		return `<title>` + html.EscapeString(data.PageTitle) + `</title>`
	})
	if data.Description != "" {
		descTag := `<meta name="description" content="` + html.EscapeString(data.Description) + `">`
		if shellDesc.MatchString(out) {
			out = shellDesc.ReplaceAllStringFunc(out, func(string) string { return descTag })
		} else {
			out = strings.Replace(out, "</head>", "  "+descTag+"\n</head>", 1)
		}
	}

	var headExtra strings.Builder
	headExtra.WriteString(`  <link rel="canonical" href="`)
	headExtra.WriteString(html.EscapeString(data.Canonical))
	headExtra.WriteString("\">\n")
	headExtra.WriteString(`  <link rel="alternate" type="application/rss+xml" title="`)
	headExtra.WriteString(html.EscapeString(data.SiteName))
	headExtra.WriteString(`" href="`)
	headExtra.WriteString(html.EscapeString(data.RSS))
	headExtra.WriteString("\">\n")
	if data.CodeCSS != "" {
		headExtra.WriteString("  <style id=\"desk-chroma-css\">\n")
		headExtra.WriteString(string(data.CodeCSS))
		headExtra.WriteString("\n  </style>\n")
	}
	out = strings.Replace(out, "</head>", headExtra.String()+"</head>", 1)

	out = shellBodyTag.ReplaceAllStringFunc(out, func(tag string) string {
		match := shellBodyTag.FindStringSubmatch(tag)
		if len(match) > 1 && match[1] != "" {
			if strings.Contains(match[1], "has-static-page") {
				return tag
			}
			return `<body class="` + match[1] + ` has-static-page">`
		}
		return `<body class="has-static-page">`
	})
	out = strings.Replace(out, "<!-- static-page -->", fragment, 1)
	return []byte(out)
}
