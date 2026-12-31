package markdown

import (
	"fmt"
	"regexp"
	"strconv"
	"strings"

	"golang.org/x/net/html"
)

const (
	minImagePx      = 16
	maxImagePx      = 2400
	minImagePercent = 10
	maxImagePercent = 100
)

var (
	// 匹配 Obsidian 风格图片尺寸后缀：
	//   "说明|480"、"说明|480px"、"说明|60%"、"说明|480x320"、"|360"
	altSizePattern = regexp.MustCompile(`^(.*?)\|\s*(\d{1,4}(?:px|%)?)(?:\s*[xX×]\s*(\d{1,4}(?:px)?))?\s*$`)
	// 供 bluemonday 白名单与属性校验复用的安全尺寸格式。
	imgDimAttrPattern = regexp.MustCompile(`^(?:\d{1,4}(?:px)?|\d{1,3}%)$`)
)

type imageDim struct {
	value     int
	isPercent bool
}

func parseImageDim(raw string, allowPercent bool) (imageDim, bool) {
	s := strings.TrimSpace(strings.ToLower(raw))
	if s == "" {
		return imageDim{}, false
	}
	if strings.HasSuffix(s, "%") {
		if !allowPercent {
			return imageDim{}, false
		}
		n, err := strconv.Atoi(strings.TrimSuffix(s, "%"))
		if err != nil || n < minImagePercent || n > maxImagePercent {
			return imageDim{}, false
		}
		return imageDim{value: n, isPercent: true}, true
	}
	s = strings.TrimSuffix(s, "px")
	n, err := strconv.Atoi(s)
	if err != nil || n < minImagePx || n > maxImagePx {
		return imageDim{}, false
	}
	return imageDim{value: n, isPercent: false}, true
}

// applyImageSize 解析并规范化图片自定义尺寸：
// 1. 优先支持 Obsidian 管道符语法（![alt|480](...)、![alt|60%](...)、![alt|480x320](...)），并清理 alt 后缀；
// 2. 兼容受控原生 HTML <img width="..." height="...">；
// 3. 统一由服务端生成安全受控的 width/height/style 属性，杜绝任意样式注入。
func applyImageSize(node *html.Node) {
	var (
		widthDim, heightDim imageDim
		hasWidth, hasHeight bool
	)

	alt := attribute(node, "alt")
	if m := altSizePattern.FindStringSubmatch(alt); m != nil {
		wRaw, hRaw := m[2], m[3]
		if hRaw == "" {
			if w, ok := parseImageDim(wRaw, true); ok {
				widthDim, hasWidth = w, true
				setAttribute(node, "alt", strings.TrimSpace(m[1]))
			}
		} else {
			w, wOK := parseImageDim(wRaw, false)
			h, hOK := parseImageDim(hRaw, false)
			if wOK && hOK {
				widthDim, hasWidth = w, true
				heightDim, hasHeight = h, true
				setAttribute(node, "alt", strings.TrimSpace(m[1]))
			}
		}
	}

	if !hasWidth && !hasHeight {
		if w, ok := parseImageDim(attribute(node, "width"), true); ok {
			widthDim, hasWidth = w, true
		}
		if h, ok := parseImageDim(attribute(node, "height"), false); ok {
			heightDim, hasHeight = h, true
		}
		// 宽度为百分比时忽略孤立像素高度，避免比例失真。
		if hasWidth && widthDim.isPercent {
			hasHeight = false
		}
	}

	removeAttribute(node, "width")
	removeAttribute(node, "height")
	removeAttribute(node, "style")

	switch {
	case hasWidth && hasHeight:
		wStr := strconv.Itoa(widthDim.value)
		hStr := strconv.Itoa(heightDim.value)
		setAttribute(node, "width", wStr)
		setAttribute(node, "height", hStr)
		setAttribute(node, "style", fmt.Sprintf("width:%spx;aspect-ratio:%s/%s", wStr, wStr, hStr))
	case hasWidth && widthDim.isPercent:
		setAttribute(node, "style", fmt.Sprintf("width:%d%%", widthDim.value))
	case hasWidth:
		wStr := strconv.Itoa(widthDim.value)
		setAttribute(node, "width", wStr)
		setAttribute(node, "style", fmt.Sprintf("width:%spx", wStr))
	case hasHeight:
		hStr := strconv.Itoa(heightDim.value)
		setAttribute(node, "height", hStr)
		setAttribute(node, "style", fmt.Sprintf("width:auto;height:%spx", hStr))
	}
}

func setAttribute(node *html.Node, key, val string) {
	for i := range node.Attr {
		if node.Attr[i].Key == key {
			node.Attr[i].Val = val
			return
		}
	}
	node.Attr = append(node.Attr, html.Attribute{Key: key, Val: val})
}

func removeAttribute(node *html.Node, key string) {
	out := node.Attr[:0]
	for _, attr := range node.Attr {
		if attr.Key != key {
			out = append(out, attr)
		}
	}
	node.Attr = out
}
