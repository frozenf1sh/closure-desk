// Package github 从 GitHub GraphQL 读取贡献日历并分类上游故障。
package github

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"slices"
	"strconv"
	"strings"
	"time"

	"github.com/frozenf1sh/closure-desk/server/internal/activity"
)

const endpoint = "https://api.github.com/graphql"
const query = `query($login:String!,$from:DateTime!,$to:DateTime!){
	user(login:$login){contributionsCollection(from:$from,to:$to){
		contributionCalendar{weeks{contributionDays{date contributionCount contributionLevel}}}
	}}
}`

// Client 是只允许向固定来源发送 GitHub 凭据的 GraphQL 客户端。
type Client struct {
	token string
	http  *http.Client
}

// New 配置带超时的连接并禁止凭据跟随重定向。
func New(token string) *Client {
	return NewWithTransport(token, nil)
}

// NewWithTransport 允许测试替换底层传输，同时完整校验固定 GraphQL 端点与禁止重定向规则。
func NewWithTransport(token string, transport http.RoundTripper) *Client {
	return &Client{token, &http.Client{
		Timeout:       12 * time.Second,
		Transport:     transport,
		CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse },
	}}
}

// Fetch 查询并裁剪到上游日期的 168 天完整贡献窗口。
func (c *Client) Fetch(ctx context.Context, login string, now time.Time) ([]activity.Day, error) {
	start := activity.StartDate(now)
	from, until := start.Format(time.RFC3339), now.UTC().Format(time.RFC3339)
	payload, err := json.Marshal(struct {
		Query     string            `json:"query"`
		Variables map[string]string `json:"variables"`
	}{query, map[string]string{"login": login, "from": from, "to": until}})
	if err != nil {
		return nil, err
	}
	request, err := http.NewRequestWithContext(ctx, http.MethodPost, endpoint, bytes.NewReader(payload))
	if err != nil {
		return nil, err
	}
	request.Header.Set("Authorization", "Bearer "+c.token)
	request.Header.Set("Content-Type", "application/json")
	response, err := c.http.Do(request)
	if err != nil {
		code := "network_error"
		if isTimeout(err) {
			code = "timeout"
		}
		return nil, &activity.Failure{Code: code, Err: err}
	}
	defer response.Body.Close()
	if response.StatusCode != http.StatusOK {
		code := "http_error"
		retry := time.Time{}
		if response.StatusCode == http.StatusTooManyRequests ||
			(response.StatusCode == http.StatusForbidden && (response.Header.Get("X-RateLimit-Remaining") == "0" || response.Header.Get("Retry-After") != "")) {
			code, retry = "rate_limited", retryAfter(response.Header, now)
		} else if response.StatusCode == http.StatusUnauthorized || response.StatusCode == http.StatusForbidden {
			code = "forbidden"
		}
		return nil, &activity.Failure{Code: code, RetryAt: retry, Err: fmt.Errorf("HTTP %d", response.StatusCode)}
	}
	const limit = 1 << 20
	raw, err := io.ReadAll(io.LimitReader(response.Body, limit+1))
	if err != nil || len(raw) > limit {
		return nil, &activity.Failure{Code: "invalid_response", Err: errors.New("响应读取失败或超出限制")}
	}
	return parse(raw, start, now.UTC(), retryAfter(response.Header, now))
}

type rawDay struct {
	Date  string `json:"date"`
	Count uint32 `json:"contributionCount"`
	Level string `json:"contributionLevel"`
}

// parse 解包 GraphQL 并保留按天排列的数据，完整性由领域用例统一验证。
func parse(raw []byte, start, now, retry time.Time) ([]activity.Day, error) {
	var reply struct {
		Errors []struct {
			Type string `json:"type"`
		} `json:"errors"`
		Data struct {
			User *struct {
				Contributions struct {
					Calendar struct {
						Weeks []struct {
							Days []rawDay `json:"contributionDays"`
						} `json:"weeks"`
					} `json:"contributionCalendar"`
				} `json:"contributionsCollection"`
			} `json:"user"`
		} `json:"data"`
	}
	if err := json.Unmarshal(raw, &reply); err != nil {
		return nil, &activity.Failure{Code: "invalid_response", Err: err}
	}
	if len(reply.Errors) > 0 {
		code := "graphql_error"
		for _, e := range reply.Errors {
			switch e.Type {
			case "RATE_LIMITED":
				return nil, &activity.Failure{Code: "rate_limited", RetryAt: retry, Err: errors.New("GraphQL 限流")}
			case "NOT_FOUND":
				code = "not_found"
			case "FORBIDDEN":
				code = "forbidden"
			}
		}
		return nil, &activity.Failure{Code: code, Err: errors.New("GraphQL 未返回完整数据")}
	}
	if reply.Data.User == nil {
		return nil, &activity.Failure{Code: "not_found", Err: errors.New("账号不可见")}
	}
	first, last := start.Format(time.DateOnly), now.Format(time.DateOnly)
	var result []activity.Day
	levels := []string{"NONE", "FIRST_QUARTILE", "SECOND_QUARTILE", "THIRD_QUARTILE", "FOURTH_QUARTILE"}
	for _, week := range reply.Data.User.Contributions.Calendar.Weeks {
		for _, d := range week.Days {
			if d.Date < first || d.Date > last {
				continue
			}
			level := slices.Index(levels, d.Level)
			if level < 0 {
				return nil, &activity.Failure{Code: "invalid_response", Err: errors.New("未知贡献等级")}
			}
			result = append(result, activity.Day{Date: d.Date, Count: d.Count, Level: uint32(level)})
		}
	}
	return result, nil
}

// isTimeout 遍历错误链识别上下文截止或返回 Timeout()==true 的底层网络超时。
func isTimeout(err error) bool {
	if errors.Is(err, context.DeadlineExceeded) {
		return true
	}
	for cur := err; cur != nil; cur = errors.Unwrap(cur) {
		if t, ok := cur.(interface{ Timeout() bool }); ok && t.Timeout() {
			return true
		}
	}
	return false
}

// retryAfter 同时尊重 Retry-After 与 GitHub 剩余配额窗口。
func retryAfter(headers http.Header, now time.Time) time.Time {
	value := strings.TrimSpace(headers.Get("Retry-After"))
	var result time.Time
	if duration, err := strconv.ParseInt(value, 10, 32); err == nil && duration > 0 {
		result = now.Add(time.Duration(duration) * time.Second)
	} else if parsed, err := http.ParseTime(value); err == nil {
		result = parsed
	}
	if reset, err := strconv.ParseInt(headers.Get("X-RateLimit-Reset"), 10, 64); err == nil &&
		headers.Get("X-RateLimit-Remaining") == "0" && time.Unix(reset, 0).After(result) {
		result = time.Unix(reset, 0)
	}
	return result
}
