// Package edit 校验管理命令的标识、版本和字段掩码。
package edit

import (
	"errors"
	"fmt"
	"net/url"
	"regexp"
	"strconv"
	"strings"

	"github.com/frozenf1sh/closure-desk/server/internal/mutation"
	"github.com/google/uuid"
)

var (
	ErrInvalid   = errors.New("参数无效")
	ErrNotFound  = errors.New("找不到资源")
	ErrExists    = errors.New("资源标识已占用")
	ErrConflict  = errors.New("资源版本已变更")
	ErrReference = errors.New("资源引用不满足操作条件")
)

var slugPattern = regexp.MustCompile(`^[a-z0-9]+(-[a-z0-9]+)*$`)

// Command 表示经过基本校验的带版本管理写入。
type Command struct {
	Key     mutation.Key
	Version int64
}

// New 根据 RPC 操作和规范化业务参数生成写入回执的键。
func New(actor, procedure, request, etag string, versionRequired bool, params any) (Command, error) {
	req, err := ID(request)
	if err != nil || actor == "" {
		return Command{}, fmt.Errorf("%w：需要 UUID request_id 和可信写入身份", ErrInvalid)
	}
	var version int64
	if versionRequired {
		version, err = strconv.ParseInt(etag, 10, 64)
		if err != nil || version < 1 || strconv.FormatInt(version, 10) != etag {
			return Command{}, fmt.Errorf("%w：需要有效 etag", ErrInvalid)
		}
	} else if etag != "" {
		return Command{}, fmt.Errorf("%w：此操作的 etag 须留空", ErrInvalid)
	}
	key, err := mutation.NewKey(actor, procedure, req, struct {
		Version int64
		Params  any
	}{version, params})
	return Command{key, version}, err
}

// ID 校验并规范化资源 UUID。
func ID(value string) (string, error) {
	id, err := uuid.Parse(value)
	if len(value) != 36 || err != nil || id == uuid.Nil {
		return "", fmt.Errorf("%w：需要有效 UUID", ErrInvalid)
	}
	return id.String(), nil
}

// OptionalID 同时接受 UUID 和表示解除引用的空值。
func OptionalID(value string) (string, error) {
	if value == "" {
		return "", nil
	}
	return ID(value)
}

// ValidSlug 判断字符串能否作为稳定公开路径。
func ValidSlug(value string) bool {
	return len(value) <= 120 && slugPattern.MatchString(value)
}

// ValidLink 仅接受 HTTP(S) 绝对链接或表示缺省的空值。
func ValidLink(value string) bool {
	if value == "" {
		return true
	}
	u, err := url.Parse(value)
	return err == nil && u.Hostname() != "" && u.User == nil && (u.Scheme == "http" || u.Scheme == "https") &&
		!strings.ContainsAny(value, "\\ \t\r\n")
}
