package media

import (
	"context"
	"crypto/hmac"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"strings"
	"time"
)

type cursor struct {
	State State
	Time  time.Time
	ID    string
}

// List 用创建时间和 UUID 对媒体库进行签名游标分页。
func (s *Service) List(ctx context.Context, state State, size int, token string) ([]Asset, string, error) {
	if size == 0 {
		size = 30
	}
	if size < 0 || size > 100 || state > Expired {
		return nil, "", ErrInvalid
	}
	after := cursor{State: state}
	if token != "" {
		part, sig, ok := strings.Cut(token, ".")
		if !ok || len(token) > 1024 || !hmac.Equal([]byte(sig), []byte(s.signCursor(part))) {
			return nil, "", ErrInvalid
		}
		data, err := base64.RawURLEncoding.DecodeString(part)
		if err != nil || json.Unmarshal(data, &after) != nil || after.State != state {
			return nil, "", ErrInvalid
		}
	}
	items, err := s.store.List(ctx, state, after.Time, after.ID, size+1)
	if err != nil || len(items) <= size {
		return items, "", err
	}
	last := items[size-1]
	data, err := json.Marshal(cursor{state, last.CreatedAt, last.ID})
	if err != nil {
		return nil, "", err
	}
	part := base64.RawURLEncoding.EncodeToString(data)
	return items[:size], part + "." + s.signCursor(part), nil
}

// signCursor 将分页签名限制在媒体列表的用途内。
func (s *Service) signCursor(part string) string {
	mac := hmac.New(sha256.New, s.key)
	mac.Write([]byte("closuredesk:media-page:v1:"))
	mac.Write([]byte(part))
	return base64.RawURLEncoding.EncodeToString(mac.Sum(nil))
}
