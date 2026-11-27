package github

import (
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"strconv"
	"strings"
	"testing"
	"time"

	"github.com/frozenf1sh/closure-desk/server/internal/activity"
)

type rtFunc func(*http.Request) (*http.Response, error)

func (f rtFunc) RoundTrip(r *http.Request) (*http.Response, error) { return f(r) }

type netTimeout struct{}

func (netTimeout) Error() string { return "i/o timeout" }
func (netTimeout) Timeout() bool { return true }

// TestFetchTrimsWindowAndMapsLevels 验证 GraphQL 查询将多于 168 天的数据精确裁剪到 168 天并映射色阶 0..4。
func TestFetchTrimsWindowAndMapsLevels(t *testing.T) {
	now := time.Date(2026, 11, 27, 10, 0, 0, 0, time.UTC)
	start := activity.StartDate(now)

	// 构造含窗口前 2 天、窗口内 168 天及窗口后 1 天的响应。
	levels := []string{"NONE", "FIRST_QUARTILE", "SECOND_QUARTILE", "THIRD_QUARTILE", "FOURTH_QUARTILE"}
	var days []map[string]any
	for offset := -2; offset <= activity.Window; offset++ {
		d := start.AddDate(0, 0, offset)
		idx := ((offset % 5) + 5) % 5
		days = append(days, map[string]any{
			"date":              d.Format(time.DateOnly),
			"contributionCount": idx,
			"contributionLevel": levels[idx],
		})
	}
	payload, err := json.Marshal(map[string]any{
		"data": map[string]any{
			"user": map[string]any{
				"contributionsCollection": map[string]any{
					"contributionCalendar": map[string]any{
						"weeks": []map[string]any{{"contributionDays": days}},
					},
				},
			},
		},
	})
	if err != nil {
		t.Fatal(err)
	}

	client := NewWithTransport("secret-token", rtFunc(func(r *http.Request) (*http.Response, error) {
		if r.URL.String() != endpoint || r.Header.Get("Authorization") != "Bearer secret-token" {
			t.Fatalf("请求端点或凭据异常：%s / %s", r.URL.String(), r.Header.Get("Authorization"))
		}
		return &http.Response{
			StatusCode: http.StatusOK,
			Header:     http.Header{"Content-Type": {"application/json"}},
			Body:       io.NopCloser(strings.NewReader(string(payload))),
		}, nil
	}))

	got, err := client.Fetch(t.Context(), "frozenf1sh", now)
	if err != nil {
		t.Fatalf("Fetch 失败：%v", err)
	}
	if len(got) != activity.Window {
		t.Fatalf("裁剪后天数 = %d，期望 %d", len(got), activity.Window)
	}
	if got[0].Date != start.Format(time.DateOnly) || got[len(got)-1].Date != now.Format(time.DateOnly) {
		t.Fatalf("窗口首尾日期错误：%s .. %s", got[0].Date, got[len(got)-1].Date)
	}
	for i, d := range got {
		wantLevel := uint32(i % 5)
		if d.Level != wantLevel || d.Count != wantLevel {
			t.Fatalf("第 %d 天色阶或计数错误：%+v", i, d)
		}
	}
}

// TestFetchFailureClassification 验证限流窗口、账号不可见、权限错误与超时分类。
func TestFetchFailureClassification(t *testing.T) {
	now := time.Date(2026, 11, 27, 10, 0, 0, 0, time.UTC)
	resetAt := now.Add(45 * time.Minute).Unix()

	cases := []struct {
		name      string
		rt        rtFunc
		wantCode  string
		wantRetry time.Time
	}{
		{
			name: "HTTP 429 遵守 Retry-After",
			rt: func(*http.Request) (*http.Response, error) {
				return &http.Response{
					StatusCode: http.StatusTooManyRequests,
					Header:     http.Header{"Retry-After": {"120"}},
					Body:       io.NopCloser(strings.NewReader("")),
				}, nil
			},
			wantCode:  "rate_limited",
			wantRetry: now.Add(120 * time.Second),
		},
		{
			name: "HTTP 403 配额耗尽遵守 X-RateLimit-Reset",
			rt: func(*http.Request) (*http.Response, error) {
				return &http.Response{
					StatusCode: http.StatusForbidden,
					Header: http.Header{
						"X-Ratelimit-Remaining": {"0"},
						"X-Ratelimit-Reset":     {strconv.FormatInt(resetAt, 10)},
					},
					Body: io.NopCloser(strings.NewReader("")),
				}, nil
			},
			wantCode:  "rate_limited",
			wantRetry: time.Unix(resetAt, 0),
		},
		{
			name: "GraphQL NOT_FOUND",
			rt: func(*http.Request) (*http.Response, error) {
				return &http.Response{
					StatusCode: http.StatusOK,
					Header:     http.Header{},
					Body:       io.NopCloser(strings.NewReader(`{"errors":[{"type":"NOT_FOUND"}]}`)),
				}, nil
			},
			wantCode: "not_found",
		},
		{
			name: "GraphQL 用户为空视为不可见",
			rt: func(*http.Request) (*http.Response, error) {
				return &http.Response{
					StatusCode: http.StatusOK,
					Header:     http.Header{},
					Body:       io.NopCloser(strings.NewReader(`{"data":{"user":null}}`)),
				}, nil
			},
			wantCode: "not_found",
		},
		{
			name: "HTTP 401 归类为 forbidden",
			rt: func(*http.Request) (*http.Response, error) {
				return &http.Response{
					StatusCode: http.StatusUnauthorized,
					Header:     http.Header{},
					Body:       io.NopCloser(strings.NewReader("")),
				}, nil
			},
			wantCode: "forbidden",
		},
		{
			name: "网络超时归类为 timeout",
			rt: func(*http.Request) (*http.Response, error) {
				return nil, fmt.Errorf("dial: %w", netTimeout{})
			},
			wantCode: "timeout",
		},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			client := NewWithTransport("tok", tc.rt)
			_, err := client.Fetch(t.Context(), "frozenf1sh", now)
			var failure *activity.Failure
			if !errors.As(err, &failure) {
				t.Fatalf("期望 *activity.Failure，得到 %v", err)
			}
			if failure.Code != tc.wantCode {
				t.Fatalf("错误分类 = %q，期望 %q", failure.Code, tc.wantCode)
			}
			if !tc.wantRetry.IsZero() && !failure.RetryAt.Equal(tc.wantRetry) {
				t.Fatalf("RetryAt = %v，期望 %v", failure.RetryAt, tc.wantRetry)
			}
		})
	}
}
