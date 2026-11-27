package main

import (
	"context"
	"errors"
	"log/slog"
	"net"
	"net/url"
	"os"
	"regexp"
	"strings"
	"time"

	"github.com/frozenf1sh/closure-desk/server/internal/media"
	mediapg "github.com/frozenf1sh/closure-desk/server/internal/media/postgres"
	"github.com/frozenf1sh/closure-desk/server/internal/media/r2"
	"github.com/jackc/pgx/v5/pgxpool"
)

var r2Bucket = regexp.MustCompile(`^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$`)

// loadObjects 装配可选的私有 R2 存储，本机 S3 测试可使用回环 HTTP。
func loadObjects() (media.Objects, error) {
	endpoint := os.Getenv("R2_ENDPOINT")
	bucket, key, secret := os.Getenv("R2_BUCKET"), os.Getenv("R2_ACCESS_KEY_ID"), os.Getenv("R2_SECRET_ACCESS_KEY")
	if endpoint == "" && bucket == "" && key == "" && secret == "" {
		return nil, nil
	}
	address, err := url.Parse(endpoint)
	if err != nil || address.Hostname() == "" || address.User != nil || address.ForceQuery ||
		address.RawQuery != "" || address.Fragment != "" || strings.Trim(address.Path, "/") != "" ||
		!r2Bucket.MatchString(bucket) || key == "" || secret == "" {
		return nil, errors.New("需要完整的 R2_ENDPOINT、R2_BUCKET、R2_ACCESS_KEY_ID 和 R2_SECRET_ACCESS_KEY")
	}
	if address.Scheme != "https" && (address.Scheme != "http" || !loopback(address.Hostname())) {
		return nil, errors.New("R2_ENDPOINT 需使用 HTTPS，只有回环测试端点允许 HTTP")
	}
	return r2.NewStore(r2.Config{Endpoint: address, Bucket: bucket, AccessKeyID: key, SecretKey: secret}), nil
}

// loopback 校验明文测试端点是否局限在本机。
func loopback(host string) bool {
	return strings.EqualFold(host, "localhost") || net.ParseIP(host).IsLoopback()
}

// mediaService 创建媒体服务，供 HTTP 装配和本地导入共用。
func mediaService(pool *pgxpool.Pool, objects media.Objects, site *url.URL, key []byte) *media.Service {
	if objects == nil {
		return nil
	}
	return media.NewService(mediapg.NewStore(pool), objects, site, key)
}

// startWorker 每分钟轮询一次持久化后台任务，并在关闭时等待退出。
func startWorker(ctx context.Context, name string, timeout time.Duration, work func(context.Context) error, logger *slog.Logger) func() {
	return startWorkerInterval(ctx, name, time.Minute, timeout, work, logger)
}

// startWorkerInterval 按指定周期执行后台维护或同步任务，并在退出信号到达时排空当前轮次。
func startWorkerInterval(ctx context.Context, name string, interval, timeout time.Duration, work func(context.Context) error, logger *slog.Logger) func() {
	ctx, cancel := context.WithCancel(ctx)
	done := make(chan struct{})
	go func() {
		defer close(done)
		timer := time.NewTicker(interval)
		defer timer.Stop()
		for ctx.Err() == nil {
			batch, finish := context.WithTimeout(ctx, timeout)
			err := work(batch)
			finish()
			if err != nil && ctx.Err() == nil {
				logger.Warn("后台任务失败", "worker", name, "error", err)
			}
			select {
			case <-ctx.Done():
				return
			case <-timer.C:
			}
		}
	}()
	return func() { cancel(); <-done }
}
