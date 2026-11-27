// Package gallery 定义作品展陈、图片归属和可选焦点坐标。
package gallery

import (
	"fmt"
	"strings"

	"github.com/frozenf1sh/closure-desk/server/internal/edit"
)

// Details 描述作品展示信息。缺省焦点由页面使用 50/25。
type Details struct {
	ArtistName     string   `json:"artist_name"`
	ArtistURL      string   `json:"artist_url"`
	SourcePlatform string   `json:"source_platform"`
	SourceURL      string   `json:"source_url"`
	Characters     []string `json:"characters"`
	FocalX         *uint32  `json:"focal_x,omitempty"`
	FocalY         *uint32  `json:"focal_y,omitempty"`
	SortOrder      int32    `json:"sort_order"`
}

// Spec 是作品可编辑的展示值和就绪图片标识。
type Spec struct {
	Details Details `json:"details"`
	ImageID string  `json:"image_asset_id"`
}

// Artwork 是作品、并发版本和公开图像类型。
type Artwork struct {
	ID        string
	Spec      Spec
	Version   int64
	ImageType string
}

// Normalize 校验来源链接和焦点范围，并规范化媒体 ID。
func (s Spec) Normalize() (Spec, error) {
	d := s.Details
	d.ArtistName = strings.TrimSpace(d.ArtistName)
	d.ArtistURL = strings.TrimSpace(d.ArtistURL)
	d.SourcePlatform = strings.TrimSpace(d.SourcePlatform)
	d.SourceURL = strings.TrimSpace(d.SourceURL)
	if !edit.ValidLink(d.ArtistURL) || !edit.ValidLink(d.SourceURL) ||
		(d.FocalX != nil && *d.FocalX > 100) || (d.FocalY != nil && *d.FocalY > 100) {
		return Spec{}, fmt.Errorf("%w：作品来源链接或焦点无效", edit.ErrInvalid)
	}
	s.Details = d
	image, err := edit.ID(s.ImageID)
	s.ImageID = image
	return s, err
}
