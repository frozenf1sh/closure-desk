// Package media 管理私有文件的上传验证、公开标识和延迟清理。
package media

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"io"
	"net/url"
	"os"
	"strconv"
	"time"

	"github.com/frozenf1sh/closure-desk/server/internal/mutation"
	"github.com/google/uuid"
)

// State 是媒体资产的生命周期状态。
type State uint8

const (
	Pending State = iota + 1
	Ready
	Rejected
	Expired
)

const (
	uploadLifetime = 15 * time.Minute
	objectGrace    = 10 * time.Minute
)

var (
	ErrInvalid      = errors.New("媒体参数无效")
	ErrNotFound     = errors.New("找不到媒体")
	ErrConflict     = errors.New("媒体版本已变更")
	ErrPrecondition = errors.New("媒体不满足操作条件")
	ErrUnavailable  = errors.New("对象存储暂时不可用")
	ErrNoObject     = errors.New("对象不存在")
)

// Spec 描述上传前声明的原始字节。
type Spec struct {
	Filename, ContentType, SHA256 string
	Size                          int64
}

// Asset 持有上传意图、实际交付信息及对象存储内部标识。
type Asset struct {
	Spec
	ID, ObjectKey, StagingKey string
	DeliveredSHA              string
	DeliveredSize             int64
	State                     State
	Version                   int64
	CreatedAt, Deadline       time.Time
}

// Edit 表示一次由可信站主或本地导入器发起的写入。
type Edit struct {
	Actor, RequestID, ID, Etag string
}

// Target 是浏览器所需的预签名 PUT 目标。
type Target struct {
	URL       string
	Headers   map[string]string
	ExpiresAt time.Time
}

// Object 是一次私有对象读取的字节流和实际响应范围。
type Object struct {
	Body         io.ReadCloser
	Size         int64
	ContentRange string
}

// Candidate 持有已验证的交付对象信息，失败时由清理队列回收。
type Candidate struct {
	Key, SHA256 string
	Size        int64
}

// Cleanup 表示被某个 worker 暂时认领的对象回收任务。
type Cleanup struct {
	Key, Lease string
	Attempts   int
}

// Store 提供状态提交、分页和与 PostgreSQL 可见性一致的查找。
type Store interface {
	Begin(context.Context, mutation.Key, Asset) (Asset, error)
	Replay(context.Context, mutation.Key) (Asset, bool, error)
	Complete(context.Context, mutation.Key, Asset, Candidate) (Asset, error)
	Delete(context.Context, mutation.Key, string, int64) error
	Get(context.Context, string) (Asset, error)
	Public(context.Context, string) (Asset, error)
	PublishedAlias(context.Context, string, string) (string, error)
	List(context.Context, State, time.Time, string, int) ([]Asset, error)
	StageCleanup(context.Context, string, time.Time) error
	ExpirePending(context.Context) error
	ClaimCleanup(context.Context) (Cleanup, bool, error)
	FinishCleanup(context.Context, Cleanup, bool) error
}

// Objects 封装 S3 兼容的暂存和交付操作。
type Objects interface {
	SignPut(context.Context, string, string, time.Duration) (string, map[string]string, error)
	Get(context.Context, string, string) (Object, error)
	Put(context.Context, string, string, io.ReadSeeker, int64) error
	Delete(context.Context, string) error
}

// Service 保证写入 R2 的交付字节就是完成校验的那份字节。
type Service struct {
	store   Store
	objects Objects
	base    *url.URL
	key     []byte
}

// NewService 装配媒体持久层、私有对象存储和站点基址。
func NewService(store Store, objects Objects, base *url.URL, key []byte) *Service {
	return &Service{store: store, objects: objects, base: base, key: key}
}

// Begin 校验上传声明，创建可重放的意图，并在原截止时间内重签目标。
func (s *Service) Begin(ctx context.Context, edit Edit, spec Spec) (Asset, Target, error) {
	asset, err := s.begin(ctx, edit, spec)
	if err != nil {
		return Asset{}, Target{}, err
	}
	ttl := time.Until(asset.Deadline)
	if ttl < time.Second {
		return Asset{}, Target{}, fmt.Errorf("%w：上传意图已过期，请使用新的请求 ID", ErrPrecondition)
	}
	address, headers, err := s.objects.SignPut(ctx, asset.StagingKey, asset.ContentType, ttl)
	if err != nil {
		return Asset{}, Target{}, unavailable(err)
	}
	return asset, Target{URL: address, Headers: headers, ExpiresAt: asset.Deadline}, nil
}

// begin 登记预期大小和摘要，数据库回执只保存原始意图。
func (s *Service) begin(ctx context.Context, edit Edit, spec Spec) (Asset, error) {
	spec, err := validateSpec(spec)
	if err != nil {
		return Asset{}, err
	}
	key, _, _, err := editKey(edit, "media.begin", spec, false)
	if err != nil {
		return Asset{}, err
	}
	id := uuid.NewString()
	now := time.Now().UTC().Truncate(time.Second)
	return s.store.Begin(ctx, key, Asset{
		Spec: spec, ID: id, StagingKey: "staging/" + id,
		Version: 1, State: Pending, CreatedAt: now, Deadline: now.Add(uploadLifetime),
	})
}

// Complete 用一次受限读取复制暂存字节，验证后提交该尝试独有的交付对象。
func (s *Service) Complete(ctx context.Context, edit Edit) (Asset, error) {
	ctx, cancel := context.WithTimeout(ctx, 25*time.Second)
	defer cancel()
	key, id, version, err := editKey(edit, "media.complete", nil, true)
	if err != nil {
		return Asset{}, err
	}
	if asset, found, err := s.store.Replay(ctx, key); found || err != nil {
		return asset, err
	}
	asset, err := s.Get(ctx, id)
	if err != nil || asset.Version != version || asset.State != Pending || !time.Now().Before(asset.Deadline) {
		if replayed, found, replayErr := s.store.Replay(ctx, key); found || replayErr != nil {
			return replayed, replayErr
		}
		switch {
		case err != nil:
			return Asset{}, err
		case asset.Version != version:
			return Asset{}, ErrConflict
		default:
			return Asset{}, fmt.Errorf("%w：上传意图不再待确认", ErrPrecondition)
		}
	}

	staged, err := s.objects.Get(ctx, asset.StagingKey, "")
	if err != nil {
		if errors.Is(err, ErrNoObject) {
			if replayed, found, replayErr := s.store.Replay(ctx, key); found || replayErr != nil {
				return replayed, replayErr
			}
			return Asset{}, fmt.Errorf("%w：暂存对象尚未上传", ErrPrecondition)
		}
		return Asset{}, unavailable(err)
	}
	defer staged.Body.Close()

	file, err := os.CreateTemp("", "closure-desk-media-*")
	if err != nil {
		return Asset{}, err
	}
	defer os.Remove(file.Name())
	defer file.Close()
	digest := sha256.New()
	size, err := io.Copy(io.MultiWriter(file, digest), io.LimitReader(staged.Body, asset.Size+1))
	if err != nil {
		return Asset{}, unavailable(err)
	}
	if size != asset.Size || hex.EncodeToString(digest.Sum(nil)) != asset.SHA256 {
		return s.store.Complete(ctx, key, asset, Candidate{})
	}
	delivery, err := verifyFile(file, asset.Spec)
	if errors.Is(err, errBytes) {
		return s.store.Complete(ctx, key, asset, Candidate{})
	}
	if err != nil {
		return Asset{}, err
	}
	delivery.Key = "objects/" + id + "/" + uuid.NewString()
	// 先登记候选键。即使进程在 PUT 或数据库提交期间退出，队列仍可继续回收。
	if err := s.store.StageCleanup(ctx, delivery.Key, asset.Deadline.Add(objectGrace)); err != nil {
		return Asset{}, err
	}
	if err := s.objects.Put(ctx, delivery.Key, asset.ContentType, file, delivery.Size); err != nil {
		return Asset{}, unavailable(err)
	}
	return s.store.Complete(ctx, key, asset, delivery)
}

// Delete 删除无引用资产的元数据，并在同一事务登记对象清理。
func (s *Service) Delete(ctx context.Context, edit Edit) error {
	key, id, version, err := editKey(edit, "media.delete", nil, true)
	if err != nil {
		return err
	}
	return s.store.Delete(ctx, key, id, version)
}

// Get 读取管理员可访问的任意媒体状态。
func (s *Service) Get(ctx context.Context, id string) (Asset, error) {
	id, err := parseID(id)
	if err != nil {
		return Asset{}, err
	}
	return s.store.Get(ctx, id)
}

// Read 查找当前可见的就绪媒体，私有读取由调用入口先验证会话。
func (s *Service) Read(ctx context.Context, id string, private bool) (Asset, error) {
	id, err := parseID(id)
	if err != nil {
		return Asset{}, ErrNotFound
	}
	if !private {
		return s.store.Public(ctx, id)
	}
	asset, err := s.store.Get(ctx, id)
	if err == nil && asset.State != Ready {
		err = ErrNotFound
	}
	return asset, err
}

// ResolveAlias 查找当前公开快照中的原附件路径。
func (s *Service) ResolveAlias(ctx context.Context, slug, path string) (string, error) {
	return s.store.PublishedAlias(ctx, slug, path)
}

// Open 只打开经过可见性检查的不可变交付对象。
func (s *Service) Open(ctx context.Context, asset Asset, byteRange string) (Object, error) {
	object, err := s.objects.Get(ctx, asset.ObjectKey, byteRange)
	if err != nil {
		return Object{}, unavailable(err)
	}
	return object, nil
}

// URL 按站点基址构造公开或管理员会话保护的媒体路由。
func URL(base *url.URL, id string, private bool) string {
	if private {
		return base.JoinPath("auth", "media", id).EscapedPath()
	}
	return base.JoinPath("media", id).EscapedPath()
}

// AssetURL 使用服务的公共基址为指定媒体生成路由。
func (s *Service) AssetURL(id string, private bool) string {
	return URL(s.base, id, private)
}

// CleanupBatch 过期一批上传意图，并在数据库事务外清理到期对象。
func (s *Service) CleanupBatch(ctx context.Context) error {
	if err := s.store.ExpirePending(ctx); err != nil {
		return err
	}
	var failures []error
	for range 25 {
		job, found, err := s.store.ClaimCleanup(ctx)
		if err != nil || !found {
			return errors.Join(append(failures, err)...)
		}
		err = s.objects.Delete(ctx, job.Key)
		if errors.Is(err, ErrNoObject) {
			err = nil
		}
		if err != nil {
			failures = append(failures, unavailable(err))
		}
		if finishErr := s.store.FinishCleanup(ctx, job, err == nil); finishErr != nil {
			return errors.Join(append(failures, finishErr)...)
		}
	}
	return errors.Join(failures...)
}

// editKey 校验资源 ID、逻辑请求 ID 与期望版本，签入规范化参数。
func editKey(edit Edit, op string, spec any, needsVersion bool) (mutation.Key, string, int64, error) {
	req, err := parseID(edit.RequestID)
	if err != nil || edit.Actor == "" {
		return mutation.Key{}, "", 0, fmt.Errorf("%w：需要可信身份和 UUID request_id", ErrInvalid)
	}
	var id string
	var version int64
	if needsVersion {
		id, err = parseID(edit.ID)
		if err == nil {
			version, err = strconv.ParseInt(edit.Etag, 10, 64)
		}
		if err != nil || version < 1 || strconv.FormatInt(version, 10) != edit.Etag {
			return mutation.Key{}, "", 0, fmt.Errorf("%w：需要媒体 UUID 和合法 etag", ErrInvalid)
		}
	} else if edit.Etag != "" {
		return mutation.Key{}, "", 0, fmt.Errorf("%w：创建上传时 etag 留空", ErrInvalid)
	}
	key, err := mutation.NewKey(edit.Actor, op, req, struct {
		ID      string
		Version int64
		Spec    any
	}{id, version, spec})
	return key, id, version, err
}

// parseID 规范化服务端和客户端使用的 UUID。
func parseID(value string) (string, error) {
	id, err := uuid.Parse(value)
	if err != nil || len(value) != 36 || id == uuid.Nil {
		return "", ErrInvalid
	}
	return id.String(), nil
}

// unavailable 附带供服务日志使用的根因，传输入口只向浏览器返回稳定错误。
func unavailable(err error) error {
	return fmt.Errorf("%w：%v", ErrUnavailable, err)
}
