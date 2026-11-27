package publishing

import (
	"context"
	"crypto/hmac"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"strings"
	"time"
)

// ListInput 绑定一次公开分页的筛选条件和页大小。
type ListInput struct {
	Size                                 int
	Token, Query, Tag, DateFrom, Through string
}

// Page 持有同一次公开读取的条目、总数和下一页位置。
type Page struct {
	Posts        []Summary
	TotalMatches uint32
	NextToken    string
}

// List 返回公开归档中的一页，筛选不改变全站排序位置。
func (s *Service) List(ctx context.Context, input ListInput) (Page, error) {
	size, err := pageSize(input.Size)
	if err != nil {
		return Page{}, err
	}
	if len(input.Query) > 1024 || len(input.Tag) > 1024 ||
		strings.ContainsRune(input.Query, 0) || strings.ContainsRune(input.Tag, 0) {
		return Page{}, fmt.Errorf("%w：搜索或标签过滤超出允许范围", ErrInvalid)
	}
	filter := PostFilter{
		Terms: strings.Fields(input.Query),
		Tag:   input.Tag, DateFrom: input.DateFrom, Through: input.Through,
	}
	if (filter.DateFrom != "" && !ValidDate(filter.DateFrom)) ||
		(filter.Through != "" && !ValidDate(filter.Through)) ||
		(filter.Through != "" && filter.DateFrom > filter.Through) {
		return Page{}, fmt.Errorf("%w：需要 YYYY-MM-DD 格式且起止日期有序", ErrInvalid)
	}
	filterBytes, err := json.Marshal(filter)
	if err != nil {
		return Page{}, err
	}
	scope := "published-posts:" + string(filterBytes)
	var after PostKey
	if err := s.decodeCursor(scope, input.Token, &after); err != nil {
		return Page{}, err
	}
	posts, total, err := s.store.ListPublished(ctx, filter, after, size+1)
	if err != nil {
		return Page{}, err
	}
	page := Page{Posts: posts, TotalMatches: total}
	if len(posts) > size {
		last := posts[size-1]
		page.Posts = posts[:size]
		page.NextToken, err = s.encodeCursor(scope, PostKey{Date: last.Date, Slug: last.Slug})
	}
	return page, err
}

// ListEditorial 按更新时间从新到旧分页读取所有存续文章。
func (s *Service) ListEditorial(ctx context.Context, size int, token string) ([]EditorialSummary, string, error) {
	size, err := pageSize(size)
	if err != nil {
		return nil, "", err
	}
	const scope = "editorial-posts"
	var after EditorialKey
	if err := s.decodeCursor(scope, token, &after); err != nil {
		return nil, "", err
	}
	posts, err := s.store.ListDrafts(ctx, after, size+1)
	if err != nil || len(posts) <= size {
		return posts, "", err
	}
	last := posts[size-1]
	next, err := s.encodeCursor(scope, EditorialKey{UpdatedAt: last.UpdatedAt, ID: last.ID})
	return posts[:size], next, err
}

// Published 读取当前可见正文和相邻链接，隐藏草稿和已撤回版本。
func (s *Service) Published(ctx context.Context, slug string) (Post, error) {
	if !validSlug(slug) {
		return Post{}, ErrNotFound
	}
	return s.store.GetPublished(ctx, slug)
}

// Source 读取与公开正文同源的发布快照原稿。
func (s *Service) Source(ctx context.Context, slug string) (Source, error) {
	if !validSlug(slug) {
		return Source{}, ErrNotFound
	}
	return s.store.GetSource(ctx, slug)
}

// Tags 按文章数量降序、同热度按归档首次出现顺序列出全部公开标签及计数。
func (s *Service) Tags(ctx context.Context) ([]TagStat, error) {
	return s.store.ListTags(ctx)
}

// ValidDate 检查日期字符串是否为真实的公历展示日期。
func ValidDate(value string) bool {
	date, err := time.Parse(time.DateOnly, value)
	return err == nil && date.Year() > 0 && date.Format(time.DateOnly) == value
}

// pageSize 应用默认页大小并防止单次请求读取过多数据。
func pageSize(size int) (int, error) {
	if size == 0 {
		return 30, nil
	}
	if size < 0 || size > 100 {
		return 0, fmt.Errorf("%w：page_size 须在 0 到 100 之间", ErrInvalid)
	}
	return size, nil
}

// encodeCursor 签发与查询范围绑定的完整排序键。
func (s *Service) encodeCursor(scope string, key any) (string, error) {
	data, err := json.Marshal(key)
	if err != nil {
		return "", err
	}
	payload := base64.RawURLEncoding.EncodeToString(data)
	sig := base64.RawURLEncoding.EncodeToString(s.cursorMAC(scope, payload))
	return payload + "." + sig, nil
}

// decodeCursor 校验签名后解码排序键，拒绝跨筛选条件使用的 token。
func (s *Service) decodeCursor(scope, token string, key any) error {
	if token == "" {
		return nil
	}
	invalid := fmt.Errorf("%w：分页 token 无效", ErrInvalid)
	payload, sig, ok := strings.Cut(token, ".")
	if !ok || len(token) > 1024 {
		return invalid
	}
	mac, err := base64.RawURLEncoding.Strict().DecodeString(sig)
	if err != nil || !hmac.Equal(mac, s.cursorMAC(scope, payload)) {
		return invalid
	}
	data, err := base64.RawURLEncoding.Strict().DecodeString(payload)
	if err != nil || json.Unmarshal(data, key) != nil {
		return invalid
	}
	return nil
}

// cursorMAC 为分页用途和查询条件生成独立签名。
func (s *Service) cursorMAC(scope, payload string) []byte {
	mac := hmac.New(sha256.New, s.pageKey)
	mac.Write([]byte("closuredesk:cursor:v1\x00"))
	mac.Write([]byte(scope))
	mac.Write([]byte{0})
	mac.Write([]byte(payload))
	return mac.Sum(nil)
}
