package main

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"time"

	"connectrpc.com/connect"
	commonv1 "github.com/frozenf1sh/closure-desk/server/gen/closuredesk/common/v1"
	mediav1 "github.com/frozenf1sh/closure-desk/server/gen/closuredesk/media/v1"
	"github.com/frozenf1sh/closure-desk/server/gen/closuredesk/media/v1/mediav1connect"
	publishingv1 "github.com/frozenf1sh/closure-desk/server/gen/closuredesk/publishing/v1"
	"github.com/frozenf1sh/closure-desk/server/gen/closuredesk/publishing/v1/publishingv1connect"
	"github.com/google/uuid"
)

type apiClient struct {
	cfg        Config
	http       *http.Client
	publishing publishingv1connect.PublishingServiceClient
	editorial  publishingv1connect.EditorialAdminServiceClient
	media      mediav1connect.MediaAdminServiceClient
}

type sessionInfo struct {
	DisplayName string   `json:"displayName"`
	CSRFToken   string   `json:"csrfToken,omitempty"`
	AuthMode    string   `json:"authMode,omitempty"`
	Scopes      []string `json:"scopes,omitempty"`
}

func newAPIClient(cfg Config) *apiClient {
	hc := &http.Client{Timeout: 30 * time.Second}
	rpcBase := strings.TrimSuffix(cfg.SiteURL, "/") + "/rpc"
	interceptor := connect.UnaryInterceptorFunc(func(next connect.UnaryFunc) connect.UnaryFunc {
		return func(ctx context.Context, req connect.AnyRequest) (connect.AnyResponse, error) {
			applyAuthHeaders(cfg, req.Header(), true)
			return next(ctx, req)
		}
	})
	opts := []connect.ClientOption{
		connect.WithProtoJSON(),
		connect.WithHTTPGet(),
		connect.WithInterceptors(interceptor),
	}
	return &apiClient{
		cfg:        cfg,
		http:       hc,
		publishing: publishingv1connect.NewPublishingServiceClient(hc, rpcBase, opts...),
		editorial:  publishingv1connect.NewEditorialAdminServiceClient(hc, rpcBase, opts...),
		media:      mediav1connect.NewMediaAdminServiceClient(hc, rpcBase, opts...),
	}
}

func applyAuthHeaders(cfg Config, h http.Header, includeWriteHeaders bool) {
	if cfg.Token != "" && (cfg.AuthMode == "" || cfg.AuthMode == "token") {
		h.Set("Authorization", "Bearer "+cfg.Token)
		return
	}
	if cfg.SessionCookie != "" {
		h.Set("Cookie", "desk_admin="+cfg.SessionCookie)
		if includeWriteHeaders {
			if origin := siteOrigin(cfg.SiteURL); origin != "" {
				h.Set("Origin", origin)
			}
			if cfg.CSRFToken != "" {
				h.Set("X-CSRF-Token", cfg.CSRFToken)
			}
		}
	}
}

// checkSession 调用 /auth/session 验证当前凭据是否有效并返回身份与权限范围。
func (c *apiClient) checkSession(ctx context.Context) (sessionInfo, error) {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, strings.TrimSuffix(c.cfg.SiteURL, "/")+"/auth/session", nil)
	if err != nil {
		return sessionInfo{}, err
	}
	applyAuthHeaders(c.cfg, req.Header, false)
	resp, err := c.http.Do(req)
	if err != nil {
		return sessionInfo{}, fmt.Errorf("连接站点失败：%w", err)
	}
	defer resp.Body.Close()
	body, _ := io.ReadAll(io.LimitReader(resp.Body, 8192))
	if resp.StatusCode != http.StatusOK {
		return sessionInfo{}, fmt.Errorf("认证失败（HTTP %d）：%s", resp.StatusCode, strings.TrimSpace(string(body)))
	}
	var info sessionInfo
	if err := json.Unmarshal(body, &info); err != nil {
		return sessionInfo{}, fmt.Errorf("解析会话响应失败：%w", err)
	}
	return info, nil
}

// loginPassword 使用账号密码登录并提取 desk_admin Cookie 与 CSRF token。
func loginPassword(ctx context.Context, siteURL, username, password string) (string, sessionInfo, error) {
	payload, err := json.Marshal(map[string]string{"username": username, "password": password})
	if err != nil {
		return "", sessionInfo{}, err
	}
	return loginSessionEndpoint(ctx, strings.TrimSuffix(siteURL, "/")+"/auth/password-login", siteOrigin(siteURL), payload)
}

// loginDev 在本地开发模式（DEV_ADMIN_AUTH=1）下登录并提取会话。
func loginDev(ctx context.Context, siteURL string) (string, sessionInfo, error) {
	return loginSessionEndpoint(ctx, strings.TrimSuffix(siteURL, "/")+"/auth/dev-login", siteOrigin(siteURL), nil)
}

func loginSessionEndpoint(ctx context.Context, endpoint, origin string, body []byte) (string, sessionInfo, error) {
	var reader io.Reader
	if body != nil {
		reader = bytes.NewReader(body)
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, endpoint, reader)
	if err != nil {
		return "", sessionInfo{}, err
	}
	req.Header.Set("Origin", origin)
	if body != nil {
		req.Header.Set("Content-Type", "application/json")
	}
	hc := &http.Client{Timeout: 15 * time.Second}
	resp, err := hc.Do(req)
	if err != nil {
		return "", sessionInfo{}, fmt.Errorf("请求登录接口失败：%w", err)
	}
	defer resp.Body.Close()
	raw, _ := io.ReadAll(io.LimitReader(resp.Body, 8192))
	if resp.StatusCode != http.StatusOK {
		return "", sessionInfo{}, fmt.Errorf("登录失败（HTTP %d）：%s", resp.StatusCode, strings.TrimSpace(string(raw)))
	}
	var cookieVal string
	for _, ck := range resp.Cookies() {
		if ck.Name == "desk_admin" && ck.Value != "" {
			cookieVal = ck.Value
			break
		}
	}
	if cookieVal == "" {
		return "", sessionInfo{}, errors.New("服务端未下发 desk_admin 会话 Cookie")
	}
	var info sessionInfo
	if err := json.Unmarshal(raw, &info); err != nil {
		return "", sessionInfo{}, fmt.Errorf("解析登录响应失败：%w", err)
	}
	return cookieVal, info, nil
}

// listAllEditorial 拉取后台全部文章摘要（自动翻页）。
func (c *apiClient) listAllEditorial(ctx context.Context) ([]*publishingv1.EditorialSummary, error) {
	var all []*publishingv1.EditorialSummary
	var token string
	for {
		resp, err := c.editorial.ListEditorialPosts(ctx, connect.NewRequest(&publishingv1.ListEditorialPostsRequest{
			Page: &commonv1.PageRequest{PageSize: 100, PageToken: token},
		}))
		if err != nil {
			return nil, wrapRPCError(err)
		}
		all = append(all, resp.Msg.GetPosts()...)
		token = resp.Msg.GetNextPageToken()
		if token == "" {
			break
		}
	}
	return all, nil
}

// listAllPublic 拉取公开文章摘要（自动翻页），可用于合并标签、日期和筛选条件。
func (c *apiClient) listAllPublic(ctx context.Context, query, tag string) ([]*publishingv1.PostSummary, error) {
	var all []*publishingv1.PostSummary
	var token string
	for {
		resp, err := c.publishing.ListPosts(ctx, connect.NewRequest(&publishingv1.ListPostsRequest{
			Page:  &commonv1.PageRequest{PageSize: 100, PageToken: token},
			Query: query,
			Tag:   tag,
		}))
		if err != nil {
			return nil, wrapRPCError(err)
		}
		all = append(all, resp.Msg.GetPosts()...)
		token = resp.Msg.GetNextPageToken()
		if token == "" {
			break
		}
	}
	return all, nil
}

// findEditorialBySlug 按 slug 查找后台文章摘要，未找到返回 nil, nil。
func (c *apiClient) findEditorialBySlug(ctx context.Context, slug string) (*publishingv1.EditorialSummary, error) {
	posts, err := c.listAllEditorial(ctx)
	if err != nil {
		return nil, err
	}
	for _, p := range posts {
		if p.GetDraftLink().GetSlug() == slug {
			return p, nil
		}
	}
	return nil, nil
}

// downloadPrivateMedia 通过管理员私有预览入口 GET /auth/media/{id} 下载附件原始字节。
func (c *apiClient) downloadPrivateMedia(ctx context.Context, assetID string) ([]byte, error) {
	endpoint := strings.TrimSuffix(c.cfg.SiteURL, "/") + "/auth/media/" + assetID
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, endpoint, nil)
	if err != nil {
		return nil, err
	}
	applyAuthHeaders(c.cfg, req.Header, false)
	resp, err := c.http.Do(req)
	if err != nil {
		return nil, fmt.Errorf("下载媒体 %s 失败：%w", assetID, err)
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		body, _ := io.ReadAll(io.LimitReader(resp.Body, 2048))
		return nil, fmt.Errorf("下载媒体 %s 返回 HTTP %d：%s", assetID, resp.StatusCode, strings.TrimSpace(string(body)))
	}
	// 与后端最大媒体上限对齐（64 MiB）。
	data, err := io.ReadAll(io.LimitReader(resp.Body, (64<<20)+1))
	if err != nil {
		return nil, err
	}
	if len(data) > 64<<20 {
		return nil, fmt.Errorf("媒体 %s 超出 64 MiB 下载上限", assetID)
	}
	return data, nil
}

// uploadMediaFile 执行 BeginUpload -> HTTP PUT -> CompleteUpload 三步上传，返回就绪的 Asset。
func (c *apiClient) uploadMediaFile(ctx context.Context, filePath string) (*mediav1.Asset, string, error) {
	data, err := os.ReadFile(filePath)
	if err != nil {
		return nil, "", fmt.Errorf("读取媒体文件 %s 失败：%w", filePath, err)
	}
	if len(data) == 0 {
		return nil, "", fmt.Errorf("媒体文件 %s 为空", filePath)
	}
	mimeType, ok := mediaContentType(filePath)
	if !ok {
		return nil, "", fmt.Errorf("不支持的媒体文件格式：%s（支持 png/jpg/jpeg/webp/svg/wav）", filepath.Base(filePath))
	}
	sum := sha256.Sum256(data)
	shaHex := hex.EncodeToString(sum[:])

	beginResp, err := c.media.BeginUpload(ctx, connect.NewRequest(&mediav1.BeginUploadRequest{
		Mutation:    &commonv1.Mutation{RequestId: uuid.NewString()},
		Filename:    filepath.Base(filePath),
		ContentType: mimeType,
		SizeBytes:   uint64(len(data)),
		Sha256Hex:   shaHex,
	}))
	if err != nil {
		return nil, "", fmt.Errorf("申请上传签名失败：%w", wrapRPCError(err))
	}
	asset := beginResp.Msg.GetAsset()
	target := beginResp.Msg.GetTarget()

	putReq, err := http.NewRequestWithContext(ctx, http.MethodPut, target.GetUrl(), bytes.NewReader(data))
	if err != nil {
		return nil, "", err
	}
	putReq.ContentLength = int64(len(data))
	for k, v := range target.GetHeaders() {
		putReq.Header.Set(k, v)
	}
	putClient := &http.Client{Timeout: 2 * time.Minute}
	putResp, err := putClient.Do(putReq)
	if err != nil {
		return nil, "", fmt.Errorf("上传字节到对象存储失败：%w", err)
	}
	putBody, _ := io.ReadAll(io.LimitReader(putResp.Body, 4096))
	putResp.Body.Close()
	if putResp.StatusCode < 200 || putResp.StatusCode >= 300 {
		return nil, "", fmt.Errorf("对象存储返回 HTTP %d：%s", putResp.StatusCode, strings.TrimSpace(string(putBody)))
	}

	completeResp, err := c.media.CompleteUpload(ctx, connect.NewRequest(&mediav1.CompleteUploadRequest{
		Mutation: &commonv1.Mutation{
			RequestId:    uuid.NewString(),
			ExpectedEtag: asset.GetEtag(),
		},
		AssetId: asset.GetId(),
	}))
	if err != nil {
		return nil, "", fmt.Errorf("确认上传失败：%w", wrapRPCError(err))
	}
	ready := completeResp.Msg.GetAsset()
	if ready.GetState() != mediav1.AssetState_ASSET_STATE_READY {
		return nil, "", fmt.Errorf("媒体校验未通过（状态：%s）", ready.GetState().String())
	}
	return ready, shaHex, nil
}

func mediaContentType(filePath string) (string, bool) {
	switch strings.ToLower(filepath.Ext(filePath)) {
	case ".png":
		return "image/png", true
	case ".jpg", ".jpeg":
		return "image/jpeg", true
	case ".webp":
		return "image/webp", true
	case ".svg":
		return "image/svg+xml", true
	case ".wav":
		return "audio/wav", true
	default:
		return "", false
	}
}

func wrapRPCError(err error) error {
	if err == nil {
		return nil
	}
	var ce *connect.Error
	if !errors.As(err, &ce) {
		return err
	}
	switch ce.Code() {
	case connect.CodeUnauthenticated:
		return fmt.Errorf("未认证或登录已过期（%s），请重新执行 fblog auth login", ce.Message())
	case connect.CodePermissionDenied:
		return fmt.Errorf("权限不足（%s），请检查 API Token 的 scope 或会话状态", ce.Message())
	case connect.CodeAborted:
		return fmt.Errorf("版本冲突（%s）：远端文章已被修改，请先 fblog post pull 合并，或加 --force 覆盖", ce.Message())
	case connect.CodeNotFound:
		return fmt.Errorf("未找到目标资源（%s）", ce.Message())
	case connect.CodeAlreadyExists:
		return fmt.Errorf("资源已存在（%s）", ce.Message())
	default:
		return fmt.Errorf("%s: %s", ce.Code().String(), ce.Message())
	}
}
