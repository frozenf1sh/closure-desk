// Package site 管理站点公开资料与近况两个独立聚合。
package site

import (
	"context"
	"fmt"
	"net/mail"
	"regexp"
	"slices"
	"strings"
	"time"

	"github.com/frozenf1sh/closure-desk/server/internal/edit"
	"github.com/frozenf1sh/closure-desk/server/internal/settings"
)

// Profile 是独立于部署地址的作者介绍。
type Profile struct {
	SiteName    string       `json:"site_name"`
	DisplayName string       `json:"display_name"`
	Username    string       `json:"username"`
	About       string       `json:"about"`
	Email       string       `json:"email"`
	GithubLogin string       `json:"github_login"`
	Interests   []string     `json:"interests"`
	SocialLinks []SocialLink `json:"social_links"`
	PodRole     string       `json:"pod_role"`
	PodStatus   string       `json:"pod_status"`
}

// SocialLink 描述链接或复制操作。目标三选一。
type SocialLink struct {
	Label    string  `json:"label"`
	Handle   string  `json:"handle"`
	Icon     string  `json:"icon"`
	Tone     string  `json:"tone"`
	Contact  *int32  `json:"contact,omitempty"`
	LinkURL  *string `json:"link_url,omitempty"`
	CopyText *string `json:"copy_text,omitempty"`
}

// Note 是具有独立展示日期的近况便签。
type Note struct {
	Label       string   `json:"label"`
	Items       []string `json:"items"`
	Footer      string   `json:"footer"`
	DisplayDate string   `json:"display_date"`
}

var githubLogin = regexp.MustCompile(`^[a-zA-Z0-9]+(-[a-zA-Z0-9]+)*$`)
var username = regexp.MustCompile(`^[a-zA-Z0-9][a-zA-Z0-9_-]{0,39}$`)

// Service 管理站点下两个具有独立 etag 的聚合。
type Service struct {
	profile settings.Store[Profile]
	note    settings.Store[Note]
}

// New 装配各自独立的站点资料存储。
func New(profile settings.Store[Profile], note settings.Store[Note]) *Service {
	return &Service{profile, note}
}

// Profile 读取当前的作者资料。
func (s *Service) Profile(ctx context.Context) (settings.Value[Profile], error) {
	return s.profile.Get(ctx)
}

// Note 读取当前近况便签。
func (s *Service) Note(ctx context.Context) (settings.Value[Note], error) {
	return s.note.Get(ctx)
}

// UpdateProfile 合并字段后检查完整的社交目标及账号格式。
func (s *Service) UpdateProfile(ctx context.Context, cmd edit.Command, patch edit.Patch[Profile]) (settings.Value[Profile], error) {
	return s.profile.Change(ctx, cmd, func(current Profile) (Profile, error) {
		profile, err := patch.Apply(current)
		if err != nil {
			return Profile{}, err
		}
		return profile, profile.Validate()
	})
}

// UpdateNote 合并便签字段并检验展示日期。
func (s *Service) UpdateNote(ctx context.Context, cmd edit.Command, patch edit.Patch[Note]) (settings.Value[Note], error) {
	return s.note.Change(ctx, cmd, func(current Note) (Note, error) {
		note, err := patch.Apply(current)
		if err == nil && note.DisplayDate != "" && !ValidDate(note.DisplayDate) {
			err = fmt.Errorf("%w：便签日期需要 YYYY-MM-DD", edit.ErrInvalid)
		}
		return note, err
	})
}

// Validate 校验可用账号、邮箱、键、图标、色调和链接目标。
func (p Profile) Validate() error {
	if p.Username != "" && !username.MatchString(p.Username) {
		return fmt.Errorf("%w：终端用户名格式错误", edit.ErrInvalid)
	}
	if p.GithubLogin != "" && (len(p.GithubLogin) > 39 || !githubLogin.MatchString(p.GithubLogin)) {
		return fmt.Errorf("%w：GitHub 用户名格式错误", edit.ErrInvalid)
	}
	if p.Email != "" {
		address, err := mail.ParseAddress(p.Email)
		if err != nil || address.Address != p.Email {
			return fmt.Errorf("%w：邮箱格式错误", edit.ErrInvalid)
		}
	}
	for _, link := range p.SocialLinks {
		if strings.TrimSpace(link.Label) == "" {
			return fmt.Errorf("%w：社交频道缺少展示名称", edit.ErrInvalid)
		}
		if !slices.Contains([]string{"github", "douyin", "xiaohongshu", "mail", "rss", "link"}, link.Icon) ||
			!slices.Contains([]string{"indigo", "cyan", "pink", "amber", "violet"}, link.Tone) {
			return fmt.Errorf("%w：社交图标或色调无效", edit.ErrInvalid)
		}
		valid := (link.Contact != nil && *link.Contact >= 1 && *link.Contact <= 3 && link.LinkURL == nil && link.CopyText == nil) ||
			(link.Contact == nil && link.LinkURL != nil && *link.LinkURL != "" && edit.ValidLink(*link.LinkURL) && link.CopyText == nil) ||
			(link.Contact == nil && link.LinkURL == nil && link.CopyText != nil && *link.CopyText != "")
		if !valid {
			return fmt.Errorf("%w：社交链接需要唯一的有效目标", edit.ErrInvalid)
		}
	}
	return nil
}

// ValidDate 只接受有效的四位年份公历日期。
func ValidDate(value string) bool {
	d, err := time.Parse(time.DateOnly, value)
	return err == nil && d.Year() > 0 && d.Format(time.DateOnly) == value
}
