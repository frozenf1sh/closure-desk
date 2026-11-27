// Package music 定义曲库、歌单和曲目解析的业务约束。
package music

import (
	"context"
	"errors"
	"fmt"
	"regexp"
	"slices"
	"strings"
	"time"

	"github.com/frozenf1sh/closure-desk/server/internal/edit"
)

var (
	cid            = regexp.MustCompile(`^[0-9]{1,32}$`)
	ErrUnavailable = errors.New("曲目暂时无法解析")
)

// TrackSource 只持有第三方来源标识或就绪音频资产。
type TrackSource struct {
	CID     *string `json:"monster_siren_cid,omitempty"`
	AudioID *string `json:"audio_asset_id,omitempty"`
}

// TrackSpec 是维护曲目时可改的全部字段。
type TrackSpec struct {
	Title    string      `json:"title"`
	Artist   string      `json:"artist"`
	Album    string      `json:"album"`
	CoverURL string      `json:"cover_url"`
	Source   TrackSource `json:"source" patch:"whole"`
}

// Track 是已登记曲目的详情、收录时间与版本。
type Track struct {
	ID        string
	Spec      TrackSpec
	Version   int64
	CreatedAt time.Time
}

// CreatedTrack 包含新建的曲目及可选的同步更新后的歌单。
type CreatedTrack struct {
	Track    Track
	Playlist *Playlist `json:",omitempty"`
}

// PlaylistSpec 保存展示信息和有序成员关系。
type PlaylistSpec struct {
	Name      string   `json:"name"`
	Subtitle  string   `json:"subtitle"`
	Badge     string   `json:"badge"`
	SortOrder int32    `json:"sort_order"`
	TrackIDs  []string `json:"track_ids"`
}

// Playlist 是歌单和独立的并发版本。
type Playlist struct {
	ID      string
	Spec    PlaylistSpec
	Version int64
}

// Playback 是当前可播放的地址及可选歌词、封面、过期时间。
type Playback struct {
	Title, Artist, Album, AudioURL, CoverURL, Lyrics string
	ExpiresAt                                        time.Time
}

// Resolver 按收录的 CID 查询外部音源。
type Resolver interface {
	Resolve(context.Context, string) (Playback, error)
}

// Normalize 保留 CID 的前导零，并要求唯一有效来源及合法封面链接。
func (s TrackSpec) Normalize() (TrackSpec, error) {
	s.Title = strings.TrimSpace(s.Title)
	s.Artist = strings.TrimSpace(s.Artist)
	s.Album = strings.TrimSpace(s.Album)
	s.CoverURL = strings.TrimSpace(s.CoverURL)
	if s.Title == "" || (s.Source.CID == nil) == (s.Source.AudioID == nil) || !edit.ValidLink(s.CoverURL) {
		return TrackSpec{}, fmt.Errorf("%w：缺少曲名、封面链接无效或未指定唯一曲目来源", edit.ErrInvalid)
	}
	if s.Source.CID != nil {
		if !ValidCID(*s.Source.CID) {
			return TrackSpec{}, fmt.Errorf("%w：CID 需为十进制字符串", edit.ErrInvalid)
		}
		return s, nil
	}
	id, err := edit.ID(*s.Source.AudioID)
	s.Source.AudioID = &id
	return s, err
}

// ValidCID 验证保存及访问塞壬曲目时使用的十进制标识。
func ValidCID(value string) bool { return cid.MatchString(value) }

// Normalize 保留歌单顺序，并拒绝重复成员。
func (s PlaylistSpec) Normalize() (PlaylistSpec, error) {
	if strings.TrimSpace(s.Name) == "" || len(s.TrackIDs) > 1000 {
		return PlaylistSpec{}, fmt.Errorf("%w：歌单名称为空或曲目过多", edit.ErrInvalid)
	}
	s.TrackIDs = slices.Clone(s.TrackIDs)
	seen := make(map[string]bool, len(s.TrackIDs))
	for i, value := range s.TrackIDs {
		id, err := edit.ID(value)
		if err != nil {
			return PlaylistSpec{}, err
		}
		if seen[id] {
			return PlaylistSpec{}, fmt.Errorf("%w：歌单含有重复曲目", edit.ErrInvalid)
		}
		seen[id], s.TrackIDs[i] = true, id
	}
	return s, nil
}
