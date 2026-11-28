// Package web 交付可直接阅读的首页、归档、单篇文章、项目、RSS 与兼容接口。
package web

import (
	"bytes"
	"context"
	"crypto/sha256"
	"embed"
	"encoding/json"
	"encoding/xml"
	"errors"
	"fmt"
	"html/template"
	"log/slog"
	"net/http"
	"net/url"
	"time"

	"github.com/frozenf1sh/closure-desk/server/internal/friends"
	"github.com/frozenf1sh/closure-desk/server/internal/pagination"
	"github.com/frozenf1sh/closure-desk/server/internal/portfolio"
	"github.com/frozenf1sh/closure-desk/server/internal/publishing"
	"github.com/frozenf1sh/closure-desk/server/internal/settings"
	"github.com/frozenf1sh/closure-desk/server/internal/site"
)

//go:embed pages.html
var templates embed.FS

var pageTemplates = template.Must(template.New("pages").Funcs(template.FuncMap{
	"statusLabel": projectStatusLabel,
}).ParseFS(templates, "pages.html"))

// SiteReader 读取公开站点资料，供页面元数据、RSS 和 /interests.json 使用。
type SiteReader interface {
	Profile(context.Context) (settings.Value[site.Profile], error)
}

// ProjectReader 读取公开项目展板列表，供无脚本项目直达页使用。
type ProjectReader interface {
	List(context.Context, int32, pagination.Key, int) ([]portfolio.Project, error)
}

// TimelineReader 读取有序履历，供无脚本项目直达页使用。
type TimelineReader interface {
	Get(context.Context) (settings.Value[portfolio.Timeline], error)
}

// FriendsReader 读取公开友链通行证与站主名片，供无脚本友链直达页使用。
type FriendsReader interface {
	List(context.Context, pagination.Key, int) ([]friends.Friend, error)
	GetOwnerPass(context.Context) (friends.OwnerPass, error)
}

// Dependencies 聚合页面交付所需的公开查询和可选前端页面壳。
type Dependencies struct {
	Posts    *publishing.Service
	Site     SiteReader
	Projects ProjectReader
	Timeline TimelineReader
	Friends  FriendsReader
	SiteURL  *url.URL
	Shell    *Shell
	CodeCSS  string
	Logger   *slog.Logger
}

type pages struct {
	posts    *publishing.Service
	site     SiteReader
	projects ProjectReader
	timeline TimelineReader
	friends  FriendsReader
	base     *url.URL
	shell    *Shell
	codeCSS  template.CSS
	logger   *slog.Logger
}

type pageData struct {
	Space                                  string
	SiteName, PageTitle                    string
	Title, Description, Canonical          string
	FriendsURL, Home, Archive, ProjectsURL string
	RSS, NextPage                          string
	CodeCSS                                template.CSS
	Posts                                  []publishing.Summary
	Post                                   publishing.Post
	Body                                   template.HTML
	Projects                               []portfolio.Project
	Timeline                               []portfolio.TimelineEntry
	Friends                                []friends.Friend
	OwnerPass                              friends.OwnerPass
}

// Mount 注册首页、友链、文章归档、单篇直达、项目展板、RSS 及 /interests.json 入口。
func Mount(mux *http.ServeMux, deps Dependencies) {
	p := &pages{
		posts:    deps.Posts,
		site:     deps.Site,
		projects: deps.Projects,
		timeline: deps.Timeline,
		friends:  deps.Friends,
		base:     deps.SiteURL,
		shell:    deps.Shell,
		codeCSS:  template.CSS(deps.CodeCSS),
		logger:   deps.Logger,
	}
	mux.HandleFunc("GET /{$}", p.home)
	mux.HandleFunc("GET /friends", p.friendsPage)
	mux.HandleFunc("GET /friends/{$}", p.friendsPage)
	mux.HandleFunc("GET /articles", p.archive)
	mux.HandleFunc("GET /articles/{$}", p.archive)
	mux.HandleFunc("GET /articles/{slug}", p.post)
	mux.HandleFunc("GET /articles/{slug}/{$}", p.post)
	mux.HandleFunc("GET /projects", p.projectsPage)
	mux.HandleFunc("GET /projects/{$}", p.projectsPage)
	mux.HandleFunc("GET /rss.xml", p.rss)
	mux.HandleFunc("GET /interests.json", p.interests)
}

// home 返回含站名、简介与最新文章列表的书桌直达页。
func (p *pages) home(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-cache")
	profile, err := p.loadProfile(r.Context())
	if err != nil {
		p.fail(w, r, err)
		return
	}
	page, err := p.posts.List(r.Context(), publishing.ListInput{Size: 10})
	if err != nil {
		p.fail(w, r, err)
		return
	}
	brand := siteBrand(profile)
	data := p.data("desk", brand, brand+" · 书桌", brand, profile.About, p.base)
	data.Posts = page.Posts
	p.render(w, r, "home", "static-home", data)
}

// archive 用已发布摘要构建可分页的无脚本归档。
func (p *pages) archive(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-cache")
	if r.URL.Path == "/articles" {
		redirectSlash(w, r, p.base.JoinPath("articles/").Path)
		return
	}
	profile, err := p.loadProfile(r.Context())
	if err != nil {
		p.fail(w, r, err)
		return
	}
	token := r.URL.Query().Get("page")
	page, err := p.posts.List(r.Context(), publishing.ListInput{Token: token})
	if err != nil {
		p.fail(w, r, err)
		return
	}
	brand := siteBrand(profile)
	data := p.data("articles", brand, "文章归档 · "+brand, "文章归档", profile.About, p.base.JoinPath("articles/"))
	data.Posts = page.Posts
	if page.NextToken != "" {
		data.NextPage = "?" + url.Values{"page": {page.NextToken}}.Encode()
	}
	p.render(w, r, "archive", "static-archive", data)
}

// post 先确认文章当前发布，再处理末尾斜杠、条件读取和正文展示。
func (p *pages) post(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-cache")
	post, err := p.posts.Published(r.Context(), r.PathValue("slug"))
	if err != nil {
		p.fail(w, r, err)
		return
	}
	canonical := p.articleURL(post.Slug)
	if r.URL.Path == "/articles/"+post.Slug {
		redirectSlash(w, r, canonical.Path)
		return
	}
	profile, err := p.loadProfile(r.Context())
	if err != nil {
		p.fail(w, r, err)
		return
	}
	brand := siteBrand(profile)
	data := p.data("articles", brand, post.Title+" · "+brand, post.Title, post.Description, canonical)
	data.Post = post
	// 只有发布渲染器已清洗并存入快照的正文可以绕过模板转义。
	data.Body = template.HTML(post.HTML)
	p.render(w, r, "post", "static-post", data)
}

// projectsPage 交付公开项目展板与有序履历的无脚本视图。
func (p *pages) projectsPage(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-cache")
	if r.URL.Path == "/projects" {
		redirectSlash(w, r, p.base.JoinPath("projects/").Path)
		return
	}
	profile, err := p.loadProfile(r.Context())
	if err != nil {
		p.fail(w, r, err)
		return
	}
	var items []portfolio.Project
	if p.projects != nil {
		items, err = p.projects.List(r.Context(), 0, pagination.Key{}, 100)
		if err != nil {
			p.fail(w, r, err)
			return
		}
	}
	var entries []portfolio.TimelineEntry
	if p.timeline != nil {
		stored, err := p.timeline.Get(r.Context())
		if err != nil {
			p.fail(w, r, err)
			return
		}
		entries = stored.Data.Entries
	}
	brand := siteBrand(profile)
	data := p.data("projects", brand, "项目 · "+brand, "项目与实验", profile.About, p.base.JoinPath("projects/"))
	data.Projects = items
	data.Timeline = entries
	p.render(w, r, "projects", "static-projects", data)
}

// friendsPage 交付罗德岛通行证友链列表与站主名片的无脚本视图。
func (p *pages) friendsPage(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-cache")
	if r.URL.Path == "/friends" {
		redirectSlash(w, r, p.base.JoinPath("friends/").Path)
		return
	}
	profile, err := p.loadProfile(r.Context())
	if err != nil {
		p.fail(w, r, err)
		return
	}
	var items []friends.Friend
	var owner friends.OwnerPass
	if p.friends != nil {
		items, err = p.friends.List(r.Context(), pagination.Key{}, 100)
		if err != nil {
			p.fail(w, r, err)
			return
		}
		owner, err = p.friends.GetOwnerPass(r.Context())
		if err != nil {
			p.fail(w, r, err)
			return
		}
	}
	brand := siteBrand(profile)
	data := p.data("friends", brand, "友链 · "+brand, "罗德岛通行证", profile.About, p.base.JoinPath("friends/"))
	data.Friends = items
	data.OwnerPass = owner
	p.render(w, r, "friends", "static-friends", data)
}

// interests 将 Profile 中的兴趣列表投影为 JSON 数组，兼容旧版 /interests.json 直链。
func (p *pages) interests(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "public, max-age=60, stale-while-revalidate=300")
	profile, err := p.loadProfile(r.Context())
	if err != nil {
		p.fail(w, r, err)
		return
	}
	list := profile.Interests
	if list == nil {
		list = []string{}
	}
	body, err := json.Marshal(list)
	if err != nil {
		p.fail(w, r, err)
		return
	}
	serveDocument(w, r, "application/json; charset=utf-8", append(body, '\n'))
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

// rss 从同一份公开归档读取最近三十篇，使用站点实时资料与文章 UUID 作为稳定条目标识。
func (p *pages) rss(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "public, max-age=60, stale-while-revalidate=300")
	profile, err := p.loadProfile(r.Context())
	if err != nil {
		p.fail(w, r, err)
		return
	}
	page, err := p.posts.List(r.Context(), publishing.ListInput{})
	if err != nil {
		p.fail(w, r, err)
		return
	}
	brand := siteBrand(profile)
	desc := profile.About
	if desc == "" {
		desc = brand + " 最新文章"
	}
	result := feed{Version: "2.0", Channel: feedChannel{
		Title: brand, Link: p.base.String(), Description: desc,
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

// loadProfile 读取当前站点资料；测试环境未装配站点存储时返回空值并沿用默认品牌名。
func (p *pages) loadProfile(ctx context.Context) (site.Profile, error) {
	if p.site == nil {
		return site.Profile{}, nil
	}
	stored, err := p.site.Profile(ctx)
	return stored.Data, err
}

// siteBrand 优先取站主资料中的站点名，其次显示名，缺省回退 Closure Desk。
func siteBrand(profile site.Profile) string {
	if profile.SiteName != "" {
		return profile.SiteName
	}
	if profile.DisplayName != "" {
		return profile.DisplayName
	}
	return "Closure Desk"
}

// projectStatusLabel 将项目状态枚举映射为中文展板标签。
func projectStatusLabel(status int32) string {
	switch status {
	case 1:
		return "运行中"
	case 2:
		return "开发中"
	case 3:
		return "归档"
	default:
		return "未知"
	}
}

// data 统一各个 HTML 页面使用的站点基址、元数据和导航路径。
func (p *pages) data(space, brand, pageTitle, title, description string, canonical *url.URL) pageData {
	return pageData{
		Space:       space,
		SiteName:    brand,
		PageTitle:   pageTitle,
		Title:       title,
		Description: description,
		Canonical:   canonical.String(),
		FriendsURL:  p.base.JoinPath("friends/").Path,
		Home:        p.base.Path,
		Archive:     p.base.JoinPath("articles/").Path,
		ProjectsURL: p.base.JoinPath("projects/").Path,
		RSS:         p.base.JoinPath("rss.xml").Path,
		CodeCSS:     p.codeCSS,
	}
}

// articleURL 生成携带站点公共子路径和末尾斜杠的文章链接。
func (p *pages) articleURL(slug string) *url.URL {
	return p.base.JoinPath("articles", slug+"/")
}

// render 在写出 HTTP 状态前完整执行模板，按是否配置 Vite 页面壳选择对应交付模式。
func (p *pages) render(w http.ResponseWriter, r *http.Request, standalone, staticFragment string, data pageData) {
	var out bytes.Buffer
	if p.shell != nil {
		if err := pageTemplates.ExecuteTemplate(&out, staticFragment, data); err != nil {
			p.fail(w, r, err)
			return
		}
		w.Header().Set("Content-Security-Policy", "base-uri 'self'; frame-ancestors 'none'; object-src 'none'")
		serveDocument(w, r, "text/html; charset=utf-8", p.shell.Inject(data, out.String()))
		return
	}
	if err := pageTemplates.ExecuteTemplate(&out, standalone, data); err != nil {
		p.fail(w, r, err)
		return
	}
	w.Header().Set("Content-Security-Policy", "default-src 'none'; style-src 'unsafe-inline'; img-src 'self' https: http:; base-uri 'none'; frame-ancestors 'none'")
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
