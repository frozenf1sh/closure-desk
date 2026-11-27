// Package web 交付可直接阅读的文章、归档和 RSS。
package web

import (
	"bytes"
	"crypto/sha256"
	"embed"
	"encoding/xml"
	"errors"
	"fmt"
	"html/template"
	"log/slog"
	"net/http"
	"net/url"
	"time"

	"github.com/frozenf1sh/closure-desk/server/internal/publishing"
)

//go:embed articles.html
var templates embed.FS

var articleTemplates = template.Must(template.ParseFS(templates, "articles.html"))

type pages struct {
	service *publishing.Service
	site    *url.URL
	logger  *slog.Logger
}

type pageData struct {
	Title, Description, Canonical string
	Archive, RSS, NextPage        string
	Posts                         []publishing.Summary
	Post                          publishing.Post
	Body                          template.HTML
}

// Mount 注册文章及订阅入口，并为文章的无斜杠路径保留可见性检查。
func Mount(mux *http.ServeMux, service *publishing.Service, site *url.URL, logger *slog.Logger) {
	p := &pages{service: service, site: site, logger: logger}
	mux.HandleFunc("GET /articles", p.archive)
	mux.HandleFunc("GET /articles/{$}", p.archive)
	mux.HandleFunc("GET /articles/{slug}", p.post)
	mux.HandleFunc("GET /articles/{slug}/{$}", p.post)
	mux.HandleFunc("GET /rss.xml", p.rss)
}

// archive 用已发布摘要构建可分页的无脚本归档。
func (p *pages) archive(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-cache")
	if r.URL.Path == "/articles" {
		redirectSlash(w, r, p.site.JoinPath("articles/").Path)
		return
	}
	token := r.URL.Query().Get("page")
	page, err := p.service.List(r.Context(), publishing.ListInput{Token: token})
	if err != nil {
		p.fail(w, r, err)
		return
	}
	data := p.data("文章归档", "", p.site.JoinPath("articles/"))
	data.Posts = page.Posts
	if page.NextToken != "" {
		data.NextPage = "?" + url.Values{"page": {page.NextToken}}.Encode()
	}
	p.render(w, r, "archive", data)
}

// post 先确认文章当前发布，再处理末尾斜杠、条件读取和正文展示。
func (p *pages) post(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-cache")
	post, err := p.service.Published(r.Context(), r.PathValue("slug"))
	if err != nil {
		p.fail(w, r, err)
		return
	}
	canonical := p.articleURL(post.Slug)
	if r.URL.Path == "/articles/"+post.Slug {
		redirectSlash(w, r, canonical.Path)
		return
	}
	data := p.data(post.Title, post.Description, canonical)
	data.Post = post
	// 只有发布渲染器已清洗并存入快照的正文可以绕过模板转义。
	data.Body = template.HTML(post.HTML)
	p.render(w, r, "post", data)
}

type feed struct {
	XMLName xml.Name    `xml:"rss"`
	Version string      `xml:"version,attr"`
	Channel feedChannel `xml:"channel"`
}

type feedChannel struct {
	Title       string     `xml:"title"`
	Link        string     `xml:"link"`
	Description string     `xml:"description"`
	Items       []feedItem `xml:"item"`
}

type feedItem struct {
	Title       string   `xml:"title"`
	Link        string   `xml:"link"`
	Description string   `xml:"description"`
	PubDate     string   `xml:"pubDate"`
	GUID        feedGUID `xml:"guid"`
}

type feedGUID struct {
	IsPermalink bool   `xml:"isPermaLink,attr"`
	Value       string `xml:",chardata"`
}

// rss 从同一份公开归档读取最近三十篇，使用文章 UUID 作为稳定条目标识。
func (p *pages) rss(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-cache")
	page, err := p.service.List(r.Context(), publishing.ListInput{})
	if err != nil {
		p.fail(w, r, err)
		return
	}
	result := feed{Version: "2.0", Channel: feedChannel{
		Title: "Closure Desk", Link: p.site.String(), Description: "Closure Desk 最新文章",
	}}
	for _, post := range page.Posts {
		date, err := time.Parse(time.DateOnly, post.Date)
		if err != nil {
			p.fail(w, r, err)
			return
		}
		const utcPlusEight = 8 * 60 * 60
		local := time.FixedZone("CST", utcPlusEight)
		published := time.Date(date.Year(), date.Month(), date.Day(), 0, 0, 0, 0, local)
		result.Channel.Items = append(result.Channel.Items, feedItem{
			Title: post.Title, Link: p.articleURL(post.Slug).String(), Description: post.Description,
			PubDate: published.Format(time.RFC1123Z), GUID: feedGUID{Value: "urn:uuid:" + post.ID},
		})
	}
	body, err := xml.Marshal(result)
	if err != nil {
		p.fail(w, r, err)
		return
	}
	serveDocument(w, r, "application/rss+xml; charset=utf-8", append([]byte(xml.Header), body...))
}

// data 统一各个 HTML 页面使用的站点基址、元数据和导航。
func (p *pages) data(title, description string, canonical *url.URL) pageData {
	return pageData{
		Title: title, Description: description, Canonical: canonical.String(),
		Archive: p.site.JoinPath("articles/").Path, RSS: p.site.JoinPath("rss.xml").Path,
	}
}

// articleURL 生成携带站点公共子路径和末尾斜杠的文章链接。
func (p *pages) articleURL(slug string) *url.URL {
	return p.site.JoinPath("articles", slug+"/")
}

// render 在写出 HTTP 状态前完整执行模板。
func (p *pages) render(w http.ResponseWriter, r *http.Request, name string, data pageData) {
	var out bytes.Buffer
	if err := articleTemplates.ExecuteTemplate(&out, name, data); err != nil {
		p.fail(w, r, err)
		return
	}
	w.Header().Set("Content-Security-Policy", "default-src 'none'; style-src 'unsafe-inline'; img-src https: http:; base-uri 'none'; frame-ancestors 'none'")
	serveDocument(w, r, "text/html; charset=utf-8", out.Bytes())
}

// serveDocument 在确认可见性且生成表示之后才允许返回 304。
func serveDocument(w http.ResponseWriter, r *http.Request, contentType string, body []byte) {
	w.Header().Set("Content-Type", contentType)
	w.Header().Set("ETag", fmt.Sprintf(`"%x"`, sha256.Sum256(body)))
	http.ServeContent(w, r, "", time.Time{}, bytes.NewReader(body))
}

// redirectSlash 在规范路径跳转时保留调用者的查询参数。
func redirectSlash(w http.ResponseWriter, r *http.Request, path string) {
	target := url.URL{Path: path, RawQuery: r.URL.RawQuery}
	http.Redirect(w, r, target.String(), http.StatusPermanentRedirect)
}

// fail 将查询错误转换为真实 HTTP 状态，避开静态站的回退。
func (p *pages) fail(w http.ResponseWriter, r *http.Request, err error) {
	switch {
	case errors.Is(err, publishing.ErrNotFound):
		http.NotFound(w, r)
	case errors.Is(err, publishing.ErrInvalid):
		http.Error(w, err.Error(), http.StatusBadRequest)
	default:
		p.logger.ErrorContext(r.Context(), "页面读取失败", "path", r.URL.Path, "error", err)
		http.Error(w, "页面暂时不可用", http.StatusInternalServerError)
	}
}
