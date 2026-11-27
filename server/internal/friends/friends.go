// Package friends 定义友链罗德岛通行证集合与站主名片通行证单例。
package friends

import (
	"fmt"
	"net/url"
	"slices"
	"strings"

	"github.com/frozenf1sh/closure-desk/server/internal/edit"
)

var validTones = []string{"indigo", "cyan", "pink", "amber", "violet"}

// Details 保存友链通行证的展示字段和排序键。
type Details struct {
	Name      string `json:"name"`
	URL       string `json:"url"`
	Domain    string `json:"domain"`
	Tone      string `json:"tone"`
	Role      string `json:"role"`
	AvatarURL string `json:"avatar_url"`
	SortOrder int32  `json:"sort_order"`
}

// Spec 是管理员可编辑的友链字段及可选托管头像外键。
type Spec struct {
	Details  Details `json:"details"`
	AvatarID string  `json:"avatar_asset_id"`
}

// Friend 是友链实体、并发版本和可选托管头像媒体类型。
type Friend struct {
	ID         string
	Spec       Spec
	Version    int64
	AvatarType string
}

// OwnerPassDetails 保存站主名片通行证的可编辑内容（邮箱与站点名由站点资料实时派生）。
type OwnerPassDetails struct {
	Name      string   `json:"name"`
	EnName    string   `json:"en_name"`
	Tone      string   `json:"tone"`
	Hobbies   []string `json:"hobbies"`
	AvatarURL string   `json:"avatar_url"`
}

// OwnerPassSpec 是站主通行证可编辑字段与可选托管头像外键。
type OwnerPassSpec struct {
	Details  OwnerPassDetails `json:"details"`
	AvatarID string           `json:"avatar_asset_id"`
}

// OwnerPass 是站主名片单例、并发版本和可选托管头像媒体类型。
type OwnerPass struct {
	Spec       OwnerPassSpec
	Version    int64
	AvatarType string
}

// Normalize 校验友链名称、目标链接、色调、外链头像与可选媒体标识。
func (s Spec) Normalize() (Spec, error) {
	d := s.Details
	d.Name = strings.TrimSpace(d.Name)
	d.URL = strings.TrimSpace(d.URL)
	d.Domain = strings.TrimSpace(d.Domain)
	d.Tone = strings.TrimSpace(d.Tone)
	d.Role = strings.TrimSpace(d.Role)
	d.AvatarURL = strings.TrimSpace(d.AvatarURL)

	if d.Name == "" || d.URL == "" || !edit.ValidLink(d.URL) {
		return Spec{}, fmt.Errorf("%w：友链需要有效名称和 HTTP/HTTPS 链接", edit.ErrInvalid)
	}
	if d.Tone == "" {
		d.Tone = "indigo"
	}
	if !slices.Contains(validTones, d.Tone) {
		return Spec{}, fmt.Errorf("%w：友链通行证色调无效", edit.ErrInvalid)
	}
	if !edit.ValidLink(d.AvatarURL) {
		return Spec{}, fmt.Errorf("%w：友链外链头像必须是有效的 HTTP/HTTPS 地址", edit.ErrInvalid)
	}
	if d.Domain == "" {
		if parsed, err := url.Parse(d.URL); err == nil && parsed.Hostname() != "" {
			d.Domain = strings.TrimPrefix(strings.ToLower(parsed.Hostname()), "www.")
		}
	}
	s.Details = d
	avatar, err := edit.OptionalID(s.AvatarID)
	s.AvatarID = avatar
	return s, err
}

// Normalize 规范化站主名片通行证的展示名称、色调、爱好标签与头像外键。
func (s OwnerPassSpec) Normalize() (OwnerPassSpec, error) {
	d := s.Details
	d.Name = strings.TrimSpace(d.Name)
	d.EnName = strings.TrimSpace(d.EnName)
	d.Tone = strings.TrimSpace(d.Tone)
	d.AvatarURL = strings.TrimSpace(d.AvatarURL)

	if d.Tone == "" {
		d.Tone = "cyan"
	}
	if !slices.Contains(validTones, d.Tone) {
		return OwnerPassSpec{}, fmt.Errorf("%w：站主通行证色调无效", edit.ErrInvalid)
	}
	if !edit.ValidLink(d.AvatarURL) {
		return OwnerPassSpec{}, fmt.Errorf("%w：站主外链头像必须是有效的 HTTP/HTTPS 地址", edit.ErrInvalid)
	}
	cleaned := make([]string, 0, len(d.Hobbies))
	for _, item := range d.Hobbies {
		if trimmed := strings.TrimSpace(item); trimmed != "" {
			cleaned = append(cleaned, trimmed)
		}
	}
	d.Hobbies = cleaned
	s.Details = d
	avatar, err := edit.OptionalID(s.AvatarID)
	s.AvatarID = avatar
	return s, err
}
