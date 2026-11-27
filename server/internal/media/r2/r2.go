// Package r2 使用 AWS SDK 读写私有 R2 桶并签发暂存对象上传地址。
package r2

import (
	"context"
	"errors"
	"io"
	"net/http"
	"net/url"
	"strconv"
	"time"

	"github.com/aws/aws-sdk-go-v2/aws"
	"github.com/aws/aws-sdk-go-v2/aws/signer/v4"
	"github.com/aws/aws-sdk-go-v2/credentials"
	"github.com/aws/aws-sdk-go-v2/service/s3"
	"github.com/aws/smithy-go"
	"github.com/frozenf1sh/closure-desk/server/internal/media"
)

const region = "auto"

// Config 保存运营方提供的私有 S3 端点、桶及静态授权。
type Config struct {
	Endpoint                       *url.URL
	Bucket, AccessKeyID, SecretKey string
}

// Store 分离浏览器暂存 PUT 和服务端读写的 SDK 请求。
type Store struct {
	config      Config
	client      *s3.Client
	signer      *v4.Signer
	credentials *credentials.StaticCredentialsProvider
}

// NewStore 配置路径风格端点并仅在服务要求时启用额外校验头。
func NewStore(config Config) *Store {
	provider := credentials.NewStaticCredentialsProvider(config.AccessKeyID, config.SecretKey, "")
	transport := http.DefaultTransport.(*http.Transport).Clone()
	transport.DisableCompression = true
	transport.ResponseHeaderTimeout = 10 * time.Second
	httpClient := &http.Client{
		Transport:     transport,
		CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse },
	}
	client := s3.NewFromConfig(aws.Config{
		Region: region, Credentials: provider, HTTPClient: httpClient,
		RequestChecksumCalculation: aws.RequestChecksumCalculationWhenRequired,
		ResponseChecksumValidation: aws.ResponseChecksumValidationWhenRequired,
	}, func(options *s3.Options) {
		options.BaseEndpoint = aws.String(config.Endpoint.String())
		options.UsePathStyle = true
	})
	return &Store{config: config, client: client, signer: v4.NewSigner(), credentials: &provider}
}

// SignPut 签入 Content-Type，只允许浏览器写入本次上传的暂存键。
func (s *Store) SignPut(ctx context.Context, key, contentType string, ttl time.Duration) (string, map[string]string, error) {
	target := s.config.Endpoint.JoinPath(s.config.Bucket, key)
	query := target.Query()
	query.Set("X-Amz-Expires", strconv.FormatInt(int64(ttl/time.Second), 10))
	target.RawQuery = query.Encode()
	request, err := http.NewRequestWithContext(ctx, http.MethodPut, target.String(), nil)
	if err != nil {
		return "", nil, err
	}
	request.Header.Set("Content-Type", contentType)
	identity, err := s.credentials.Retrieve(ctx)
	if err != nil {
		return "", nil, err
	}
	address, _, err := s.signer.PresignHTTP(ctx, identity, request, "UNSIGNED-PAYLOAD", "s3", region, time.Now(),
		func(o *v4.SignerOptions) { o.DisableURIPathEscaping = true })
	return address, map[string]string{"Content-Type": contentType}, err
}

// Get 读取私有对象，按需把字节范围转发到对象存储。
func (s *Store) Get(ctx context.Context, key, byteRange string) (media.Object, error) {
	input := &s3.GetObjectInput{Bucket: &s.config.Bucket, Key: &key}
	if byteRange != "" {
		input.Range = &byteRange
	}
	response, err := s.client.GetObject(ctx, input)
	if err != nil {
		return media.Object{}, mapError(err)
	}
	size := int64(-1)
	if response.ContentLength != nil {
		size = *response.ContentLength
	}
	return media.Object{
		Body: response.Body, Size: size, ContentRange: aws.ToString(response.ContentRange),
	}, nil
}

// Put 将验证后的同一文件流写入独立交付对象。
func (s *Store) Put(ctx context.Context, key, contentType string, body io.ReadSeeker, size int64) error {
	_, err := s.client.PutObject(ctx, &s3.PutObjectInput{
		Bucket: &s.config.Bucket, Key: &key, Body: body, ContentType: &contentType, ContentLength: &size,
	})
	return mapError(err)
}

// Delete 回收指定的私有对象键。
func (s *Store) Delete(ctx context.Context, key string) error {
	_, err := s.client.DeleteObject(ctx, &s3.DeleteObjectInput{Bucket: &s.config.Bucket, Key: &key})
	return mapError(err)
}

// mapError 只把实际不存在的键当作空对象，保留桶及服务错误。
func mapError(err error) error {
	var api smithy.APIError
	if errors.As(err, &api) && (api.ErrorCode() == "NoSuchKey" || api.ErrorCode() == "NotFound") {
		return media.ErrNoObject
	}
	return err
}
