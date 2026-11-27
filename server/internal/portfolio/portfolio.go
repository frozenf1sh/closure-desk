// Package portfolio 定义项目展板、公开关联及有序履历。
package portfolio

import (
	"fmt"
	"slices"
	"strings"

	"github.com/frozenf1sh/closure-desk/server/internal/edit"
)

// Fact 是项目内有序的一项规格。
type Fact struct {
	Label string `json:"label"`
	Value string `json:"value"`
}

// Details 保存项目的展示值和排序键。
type Details struct {
	Name        string   `json:"name"`
	Code        string   `json:"code"`
	Badge       string   `json:"badge"`
	Tagline     string   `json:"tagline"`
	Description string   `json:"description"`
	Status      int32    `json:"status"`
	Year        uint32   `json:"year"`
	TechStack   []string `json:"tech_stack"`
	Specs       []Fact   `json:"specs"`
	RepoURL     string   `json:"repo_url"`
	DemoURL     string   `json:"demo_url"`
	Schematic   string   `json:"schematic"`
	SortOrder   int32    `json:"sort_order"`
}

// Spec 是管理员可更新的项目内容和外键。
type Spec struct {
	Details Details `json:"details"`
	CoverID string  `json:"cover_asset_id"`
	PostID  string  `json:"related_post_id"`
}

// Project 包含项目规格和与当前公开文章状态一致的投影。
type Project struct {
	ID, Slug                       string
	Spec                           Spec
	Version                        int64
	CoverType, PostSlug, PostTitle string
}

// Normalize 校验链接、展示字段和可选的外键。
func (s Spec) Normalize() (Spec, error) {
	d := s.Details
	if strings.TrimSpace(d.Name) == "" || d.Status < 1 || d.Status > 3 || d.Year > 9999 ||
		!edit.ValidLink(d.RepoURL) || !edit.ValidLink(d.DemoURL) ||
		!slices.Contains([]string{"", "desk", "backend", "k8s", "graphics"}, d.Schematic) {
		return Spec{}, fmt.Errorf("%w：项目名称、状态、链接或示意图不合法", edit.ErrInvalid)
	}
	var err error
	s.CoverID, err = edit.OptionalID(s.CoverID)
	if err != nil {
		return Spec{}, err
	}
	s.PostID, err = edit.OptionalID(s.PostID)
	return s, err
}

// TimelineEntry 保存履历条目和原样展示的时间文本。
type TimelineEntry struct {
	Period       string `json:"period"`
	Tag          string `json:"tag"`
	Title        string `json:"title"`
	Organization string `json:"organization"`
	Summary      string `json:"summary"`
	Tone         string `json:"tone"`
}

// Timeline 维护有序履历条目列表。
type Timeline struct {
	Entries []TimelineEntry `json:"entries"`
}

// Validate 拒绝无法在展板展示的履历条目。
func (t Timeline) Validate() error {
	for _, entry := range t.Entries {
		if strings.TrimSpace(entry.Title) == "" ||
			strings.TrimSpace(entry.Period) == "" ||
			!slices.Contains([]string{"", "current", "pink", "cyan", "indigo"}, entry.Tone) {
			return fmt.Errorf("%w：履历条目缺少有效标题、时间或色调", edit.ErrInvalid)
		}
	}
	return nil
}
