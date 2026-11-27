package rpc

import (
	"context"
	"encoding/json"
	"log/slog"
	"net/http"
	"net/url"
	"strconv"

	"connectrpc.com/connect"
	commonv1 "github.com/frozenf1sh/closure-desk/server/gen/closuredesk/common/v1"
	mediapb "github.com/frozenf1sh/closure-desk/server/gen/closuredesk/media/v1"
	"github.com/frozenf1sh/closure-desk/server/internal/auth"
	"github.com/frozenf1sh/closure-desk/server/internal/edit"
	"github.com/frozenf1sh/closure-desk/server/internal/media"
	"github.com/frozenf1sh/closure-desk/server/internal/observe"
	"google.golang.org/protobuf/encoding/protojson"
	"google.golang.org/protobuf/proto"
)

// domainValue 转换只包含业务字段的 Protobuf 消息，保留 oneof 与 optional 的存在性。
func domainValue[T any](msg proto.Message) (T, error) {
	var value T
	if msg == nil || !msg.ProtoReflect().IsValid() {
		return value, edit.ErrInvalid
	}
	data, err := (protojson.MarshalOptions{UseProtoNames: true, UseEnumNumbers: true}).Marshal(msg)
	if err != nil {
		return value, err
	}
	err = json.Unmarshal(data, &value)
	return value, err
}

// responseValue 将领域对象转换到名称一致的契约消息。
func responseValue[T proto.Message](value any, target T) (T, error) {
	data, err := json.Marshal(value)
	if err == nil {
		err = protojson.Unmarshal(data, target)
	}
	return target, err
}

// resourceCommand 携带登录身份、方法名和业务参数组成通用写入信息。
func resourceCommand(ctx context.Context, procedure string, meta *commonv1.Mutation, version bool, params any) (edit.Command, error) {
	return edit.New(currentPrincipal(ctx).Actor, procedure, meta.GetRequestId(), meta.GetExpectedEtag(), version, params)
}

// etag 格式化契约中不透明的数据库版本。
func etag(version int64) string { return strconv.FormatInt(version, 10) }

// resourceOptions 为公开与管理服务复用解析限制、指标记录和错误转换。
func resourceOptions(logger *slog.Logger, metrics *observe.Metrics) []connect.HandlerOption {
	return []connect.HandlerOption{connect.WithReadMaxBytes(512 << 10), connect.WithInterceptors(translateErrors(logger, metrics))}
}

// mountedPublic 统一公开资源读取的响应缓存策略。
func mountedPublic(mux *http.ServeMux, path string, h http.Handler) {
	mux.Handle(path, cacheControl(h, "no-cache"))
}

// adminOptions 给新管理服务添加默认写校验。
func adminOptions(logger *slog.Logger, metrics *observe.Metrics, sessions *auth.Service, reads ...string) []connect.HandlerOption {
	return append(resourceOptions(logger, metrics), connect.WithInterceptors(authorizeAdmin(sessions, reads...)))
}

// fileRef 返回仅由可见父资源确认的媒体路由。
func fileRef(base *url.URL, id, kind string) *mediapb.FileRef {
	if id == "" || kind == "" {
		return nil
	}
	return &mediapb.FileRef{Id: id, Url: media.URL(base, id, false), ContentType: kind}
}
