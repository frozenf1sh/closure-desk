package siren

import (
	"context"
	"errors"
	"io"
	"net/http"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/frozenf1sh/closure-desk/server/internal/music"
)

type roundTripFunc func(*http.Request) (*http.Response, error)

func (f roundTripFunc) RoundTrip(r *http.Request) (*http.Response, error) { return f(r) }

func jsonResponse(status int, body string, headers ...string) *http.Response {
	h := make(http.Header)
	h.Set("Content-Type", "application/json")
	for i := 0; i+1 < len(headers); i += 2 {
		h.Set(headers[i], headers[i+1])
	}
	return &http.Response{StatusCode: status, Header: h, Body: io.NopCloser(strings.NewReader(body))}
}

type timeoutError struct{}

func (timeoutError) Error() string   { return "upstream timeout" }
func (timeoutError) Timeout() bool   { return true }
func (timeoutError) Temporary() bool { return true }

// TestResolveSuccessAndCoalescing 验证完整解析（含前导零 CID、封面与歌词）、并发合并及缓存复用。
func TestResolveSuccessAndCoalescing(t *testing.T) {
	var songHits atomic.Int32
	var results []string
	var mu sync.Mutex

	rt := roundTripFunc(func(r *http.Request) (*http.Response, error) {
		switch r.URL.String() {
		case "https://monster-siren.hypergryph.com/api/song/048738":
			songHits.Add(1)
			time.Sleep(25 * time.Millisecond)
			return jsonResponse(http.StatusOK, `{
				"code": 0,
				"data": {
					"name": "Radiant",
					"albumCid": "1024",
					"sourceUrl": "https://res01.hycdn.cn/m-1/siren/audio/20260101/abcdef012345.mp3?token=abc",
					"lyricUrl": "https://web.hycdn.cn/siren/lyric/20260101/abcdef012345.lrc",
					"artists": ["塞壬唱片-MSR", "Mary Clare"]
				}
			}`, "Cache-Control", "max-age=30"), nil
		case "https://monster-siren.hypergryph.com/api/album/1024/detail":
			return jsonResponse(http.StatusOK, `{
				"code": 0,
				"data": {
					"name": "Radiant Album",
					"coverUrl": "https://web.hycdn.cn/siren/pic/20260101/abcdef012345.jpg"
				}
			}`), nil
		case "https://web.hycdn.cn/siren/lyric/20260101/abcdef012345.lrc":
			return jsonResponse(http.StatusOK, "[00:01.00]Hello Siren\n"), nil
		default:
			t.Fatalf("意外上游请求：%s", r.URL.String())
			return nil, nil
		}
	})

	adapter := NewWithOptions(rt, func(res string) {
		mu.Lock()
		results = append(results, res)
		mu.Unlock()
	})

	var wg sync.WaitGroup
	errs := make(chan error, 4)
	playbacks := make(chan music.Playback, 4)
	for range 4 {
		wg.Add(1)
		go func() {
			defer wg.Done()
			pb, err := adapter.Resolve(t.Context(), "048738")
			if err != nil {
				errs <- err
				return
			}
			playbacks <- pb
		}()
	}
	wg.Wait()
	close(errs)
	close(playbacks)

	for err := range errs {
		t.Fatalf("并发解析失败：%v", err)
	}
	if songHits.Load() != 1 {
		t.Fatalf("并发请求未合并：songHits = %d，期望 1", songHits.Load())
	}
	pb := <-playbacks
	if pb.Title != "Radiant" || pb.Artist != "塞壬唱片-MSR / Mary Clare" || pb.Album != "Radiant Album" ||
		!strings.HasPrefix(pb.AudioURL, "https://res01.hycdn.cn/") ||
		pb.CoverURL != "https://web.hycdn.cn/siren/pic/20260101/abcdef012345.jpg" ||
		!strings.Contains(pb.Lyrics, "Hello Siren") {
		t.Fatalf("解析结果不符：%+v", pb)
	}
	// 上游 max-age=30 应把 60s 默认过期收紧到约 30s。
	if remaining := time.Until(pb.ExpiresAt); remaining <= 0 || remaining > 35*time.Second {
		t.Fatalf("未遵守上游 max-age=30，剩余有效期 = %v", remaining)
	}
	// 再次请求应直接命中缓存。
	if _, err := adapter.Resolve(t.Context(), "048738"); err != nil {
		t.Fatal(err)
	}
	if songHits.Load() != 1 {
		t.Fatalf("缓存未命中：songHits = %d", songHits.Load())
	}
	mu.Lock()
	if len(results) != 5 || results[0] != "ok" {
		t.Fatalf("观测结果计数异常：%v", results)
	}
	mu.Unlock()
}

// TestResolveDegradesCoverAndLyrics 验证专辑封面和歌词请求失败时仍可正常播放音频。
func TestResolveDegradesCoverAndLyrics(t *testing.T) {
	rt := roundTripFunc(func(r *http.Request) (*http.Response, error) {
		switch r.URL.Path {
		case "/api/song/125012":
			return jsonResponse(http.StatusOK, `{
				"code": 0,
				"data": {
					"name": "Speed of Light (Instrumental)",
					"albumCid": "9999",
					"sourceUrl": "https://res01.hycdn.cn/siren/audio/20260101/00112233.wav",
					"lyricUrl": "https://web.hycdn.cn/siren/lyric/20260101/00112233.lrc"
				}
			}`, "Cache-Control", "no-store"), nil
		default:
			return jsonResponse(http.StatusBadGateway, "upstream down"), nil
		}
	})
	adapter := NewWithOptions(rt, nil)
	pb, err := adapter.Resolve(t.Context(), "125012")
	if err != nil {
		t.Fatalf("封面/歌词失败不应阻断音频解析：%v", err)
	}
	if pb.AudioURL == "" || pb.CoverURL != "" || pb.Lyrics != "" || pb.Album != "Monster Siren" {
		t.Fatalf("降级结果不符：%+v", pb)
	}
}

// TestResolveRejectsUntrustedURLsAndTimeout 验证非法音频域名、跨主机重定向与超时分类。
func TestResolveRejectsUntrustedURLsAndTimeout(t *testing.T) {
	t.Run("非法音频主机", func(t *testing.T) {
		var outcome string
		adapter := NewWithOptions(roundTripFunc(func(*http.Request) (*http.Response, error) {
			return jsonResponse(http.StatusOK, `{
				"code": 0,
				"data": {"name": "Evil", "sourceUrl": "https://evil.example/siren/audio/20260101/abcd.mp3"}
			}`), nil
		}), func(res string) { outcome = res })
		if _, err := adapter.Resolve(t.Context(), "048708"); !errors.Is(err, music.ErrUnavailable) {
			t.Fatalf("期望 ErrUnavailable，得到 %v", err)
		}
		if outcome != "error" {
			t.Fatalf("观测分类 = %q，期望 error", outcome)
		}
	})

	t.Run("跨主机重定向被拒绝", func(t *testing.T) {
		adapter := NewWithOptions(roundTripFunc(func(*http.Request) (*http.Response, error) {
			return jsonResponse(http.StatusFound, "", "Location", "https://evil.example/api/song/048708"), nil
		}), nil)
		if _, err := adapter.Resolve(t.Context(), "048708"); !errors.Is(err, music.ErrUnavailable) {
			t.Fatalf("跨主机重定向未被拦截：%v", err)
		}
	})

	t.Run("上游超时归类为 timeout", func(t *testing.T) {
		var outcome string
		adapter := NewWithOptions(roundTripFunc(func(*http.Request) (*http.Response, error) {
			return nil, timeoutError{}
		}), func(res string) { outcome = res })
		if _, err := adapter.Resolve(t.Context(), "048708"); !errors.Is(err, music.ErrUnavailable) {
			t.Fatalf("期望 ErrUnavailable，得到 %v", err)
		}
		if outcome != "timeout" {
			t.Fatalf("超时观测分类 = %q，期望 timeout", outcome)
		}
	})

	t.Run("调用取消", func(t *testing.T) {
		ctx, cancel := context.WithCancel(t.Context())
		cancel()
		adapter := NewWithOptions(roundTripFunc(func(r *http.Request) (*http.Response, error) {
			return nil, r.Context().Err()
		}), nil)
		if _, err := adapter.Resolve(ctx, "048708"); !errors.Is(err, music.ErrUnavailable) {
			t.Fatalf("期望 ErrUnavailable，得到 %v", err)
		}
	})
}
