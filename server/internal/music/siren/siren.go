// Package siren 从固定的塞壬来源解析曲目并独立缓存歌曲、专辑和歌词。
package siren

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"path"
	"regexp"
	"strings"
	"sync"
	"time"

	"github.com/frozenf1sh/closure-desk/server/internal/music"
	"golang.org/x/sync/singleflight"
)

const apiHost = "monster-siren.hypergryph.com"

var mediaPath = regexp.MustCompile(`^/siren/(pic/[0-9]{8}/[a-f0-9]+\.(png|jpg|jpeg|webp)|lyric/[0-9]{8}/[a-f0-9]+\.lrc)$`)
var audioPath = regexp.MustCompile(`^(/[a-zA-Z0-9]+)*/siren/audio/[0-9]{8}/[a-f0-9]+\.(mp3|wav|ogg|m4a)$`)

type cached struct {
	bytes []byte
	until time.Time
}

// Adapter 只访问已知主机，并合并同一资源的并发请求。
type Adapter struct {
	client  *http.Client
	mu      sync.Mutex
	cache   map[string]cached
	pending singleflight.Group
}

// New 创建有界连接和缓存的塞壬适配器。
func New() *Adapter {
	return &Adapter{
		client: &http.Client{Timeout: 6 * time.Second, CheckRedirect: redirect},
		cache:  map[string]cached{},
	}
}

// Resolve 解析收录曲目的音频，并在封面或歌词故障时继续返回音频。
func (a *Adapter) Resolve(ctx context.Context, cid string) (music.Playback, error) {
	if !music.ValidCID(cid) {
		return music.Playback{}, music.ErrUnavailable
	}
	var song struct {
		Name     string   `json:"name"`
		AlbumCID string   `json:"albumCid"`
		Audio    string   `json:"sourceUrl"`
		Lyric    string   `json:"lyricUrl"`
		Artists  []string `json:"artists"`
	}
	deadline, err := a.loadJSON(ctx, "/api/song/"+cid, time.Minute, &song)
	if err != nil {
		return music.Playback{}, fmt.Errorf("%w：%v", music.ErrUnavailable, err)
	}
	if !validAudio(song.Audio) || song.Name == "" {
		return music.Playback{}, music.ErrUnavailable
	}
	result := music.Playback{Title: song.Name, Artist: "塞壬唱片-MSR", Album: "Monster Siren", AudioURL: song.Audio, ExpiresAt: deadline}
	if len(song.Artists) > 0 {
		result.Artist = strings.Join(song.Artists, " / ")
	}
	type albumData struct {
		Name  string `json:"name"`
		Cover string `json:"coverUrl"`
	}
	albumResult := make(chan albumData, 1)
	lyricResult := make(chan string, 1)
	go func() {
		var album albumData
		if music.ValidCID(song.AlbumCID) {
			if _, err := a.loadJSON(ctx, "/api/album/"+song.AlbumCID+"/detail", 24*time.Hour, &album); err != nil {
				album = albumData{}
			}
		}
		albumResult <- album
	}()
	go func() {
		var lrc string
		if validMedia(song.Lyric, "lyric") {
			if raw, err := a.load(ctx, song.Lyric, 24*time.Hour, 256<<10); err == nil {
				lrc = strings.ToValidUTF8(string(raw.bytes), "�")
			}
		}
		lyricResult <- lrc
	}()
	album := <-albumResult
	if album.Name != "" {
		result.Album = album.Name
	}
	if validMedia(album.Cover, "pic") {
		result.CoverURL = album.Cover
	}
	result.Lyrics = <-lyricResult
	return result, nil
}

// loadJSON 解包固定 API 中成功的响应数据。
func (a *Adapter) loadJSON(ctx context.Context, resource string, ttl time.Duration, out any) (time.Time, error) {
	result, err := a.load(ctx, "https://"+apiHost+resource, ttl, 2<<20)
	if err != nil {
		return time.Time{}, err
	}
	var envelope struct {
		Code int             `json:"code"`
		Data json.RawMessage `json:"data"`
	}
	if err := json.Unmarshal(result.bytes, &envelope); err != nil || envelope.Code != 0 || len(envelope.Data) == 0 {
		return time.Time{}, errors.New("塞壬响应格式错误")
	}
	return result.until, json.Unmarshal(envelope.Data, out)
}

// load 等待共享请求或当前调用取消，并在到期后刷新对应资源。
func (a *Adapter) load(ctx context.Context, address string, ttl time.Duration, limit int64) (cached, error) {
	if value, ok := a.lookup(address); ok {
		return value, nil
	}
	ch := a.pending.DoChan(address, func() (any, error) {
		if value, ok := a.lookup(address); ok {
			return value, nil
		}
		requestCtx, cancel := context.WithTimeout(context.WithoutCancel(ctx), 6*time.Second)
		defer cancel()
		req, err := http.NewRequestWithContext(requestCtx, http.MethodGet, address, nil)
		if err != nil {
			return cached{}, err
		}
		resp, err := a.client.Do(req)
		if err != nil {
			return cached{}, err
		}
		defer resp.Body.Close()
		if resp.StatusCode != http.StatusOK {
			return cached{}, fmt.Errorf("塞壬返回 HTTP %d", resp.StatusCode)
		}
		data, err := io.ReadAll(io.LimitReader(resp.Body, limit+1))
		if err != nil || int64(len(data)) > limit {
			return cached{}, errors.New("塞壬响应读取失败或超出限制")
		}
		value := cached{data, time.Now().Add(ttl)}
		a.save(address, value)
		return value, nil
	})
	select {
	case <-ctx.Done():
		return cached{}, ctx.Err()
	case result := <-ch:
		if result.Err != nil {
			return cached{}, result.Err
		}
		return result.Val.(cached), nil
	}
}

// lookup 只交付尚未到期的缓存。
func (a *Adapter) lookup(key string) (cached, bool) {
	a.mu.Lock()
	defer a.mu.Unlock()
	entry, ok := a.cache[key]
	return entry, ok && time.Now().Before(entry.until)
}

// save 在达到缓存上限时回收最早到期的条目。
func (a *Adapter) save(key string, value cached) {
	a.mu.Lock()
	defer a.mu.Unlock()
	if len(a.cache) >= 128 {
		var earliest time.Time
		var discard string
		for k, v := range a.cache {
			if earliest.IsZero() || v.until.Before(earliest) {
				earliest, discard = v.until, k
			}
		}
		delete(a.cache, discard)
	}
	a.cache[key] = value
}

// redirect 拒绝跳到第三方主机、非 HTTPS 或另一类资源。
func redirect(req *http.Request, via []*http.Request) error {
	if len(via) > 3 {
		return errors.New("塞壬重定向次数过多")
	}
	initial := via[0].URL
	next := req.URL
	if initial.Host == apiHost && validURL(next, apiHost) && next.Path == initial.Path {
		return nil
	}
	if validMedia(initial.String(), "lyric") && validMedia(next.String(), "lyric") {
		return nil
	}
	return errors.New("塞壬重定向目标不在允许范围")
}

// validMedia 检查封面和歌词的 HTTPS 来源。
func validMedia(raw, kind string) bool {
	parsed, err := url.Parse(raw)
	return err == nil && validURL(parsed, "web.hycdn.cn") && strings.HasPrefix(parsed.Path, "/siren/"+kind+"/") && mediaPath.MatchString(parsed.Path)
}

// validAudio 检查塞壬播放器可用的固定上游和音频路径。
func validAudio(raw string) bool {
	parsed, err := url.Parse(raw)
	return err == nil && validURL(parsed, "res01.hycdn.cn") && audioPath.MatchString(parsed.Path)
}

// validURL 限制协议、端口和路径编码，避免 URL 指向其他网络位置。
func validURL(value *url.URL, host string) bool {
	return value.Scheme == "https" && value.Host == host && value.User == nil && value.RawPath == "" &&
		path.Clean(value.Path) == value.Path && value.Fragment == ""
}
