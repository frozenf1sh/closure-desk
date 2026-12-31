// Command desk 装配 Closure Desk 的 HTTP 服务、版本迁移和内容导入命令。
package main

import (
	"context"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"net/http"
	"net/url"
	"os"
	"os/signal"
	"strings"
	"syscall"
	"time"

	"github.com/frozenf1sh/closure-desk/server/internal/activity"
	"github.com/frozenf1sh/closure-desk/server/internal/activity/github"
	activitypg "github.com/frozenf1sh/closure-desk/server/internal/activity/postgres"
	"github.com/frozenf1sh/closure-desk/server/internal/auth"
	friendspg "github.com/frozenf1sh/closure-desk/server/internal/friends/postgres"
	gallerypg "github.com/frozenf1sh/closure-desk/server/internal/gallery/postgres"
	"github.com/frozenf1sh/closure-desk/server/internal/media"
	musicpg "github.com/frozenf1sh/closure-desk/server/internal/music/postgres"
	"github.com/frozenf1sh/closure-desk/server/internal/music/siren"
	"github.com/frozenf1sh/closure-desk/server/internal/observe"
	projectpg "github.com/frozenf1sh/closure-desk/server/internal/portfolio/postgres"
	"github.com/frozenf1sh/closure-desk/server/internal/publishing"
	"github.com/frozenf1sh/closure-desk/server/internal/publishing/markdown"
	"github.com/frozenf1sh/closure-desk/server/internal/publishing/postgres"
	"github.com/frozenf1sh/closure-desk/server/internal/receipts"
	"github.com/frozenf1sh/closure-desk/server/internal/transport/rpc"
	"github.com/frozenf1sh/closure-desk/server/internal/transport/web"
	"github.com/frozenf1sh/closure-desk/server/migrations"
	"github.com/jackc/pgx/v5/pgxpool"
)

// main 将单次命令的失败转换为退出状态，并处理本机退出信号。
func main() {
	logger := slog.New(observe.NewLogHandler(slog.NewTextHandler(os.Stderr, nil)))
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()

	if err := run(ctx, os.Args[1:], logger); err != nil {
		logger.Error("desk 命令失败", "error", err)
		os.Exit(1)
	}
}

// run 根据子命令装配实际需要的数据库和外部依赖。
func run(ctx context.Context, args []string, logger *slog.Logger) error {
	if len(args) == 0 {
		return errors.New("用法：desk serve | migrate | hash-password | token | import-content | import-site")
	}
	switch args[0] {
	case "hash-password":
		if len(args) != 1 {
			return errors.New("hash-password 不接受位置参数，请通过 ADMIN_PASSWORD 环境变量或标准输入传入密码")
		}
		raw := os.Getenv("ADMIN_PASSWORD")
		if raw == "" {
			data, err := io.ReadAll(io.LimitReader(os.Stdin, 4096))
			if err != nil {
				return err
			}
			raw = strings.TrimRight(string(data), "\r\n")
		}
		hash, err := auth.HashPassword(raw)
		if err != nil {
			return err
		}
		_, err = fmt.Fprintln(os.Stdout, hash)
		return err
	case "token":
		return manageTokens(ctx, args[1:])
	case "import-content":
		return importContent(ctx, args[1:])
	case "import-site":
		return importSite(ctx, args[1:])
	case "serve", "migrate":
		if len(args) != 1 {
			return fmt.Errorf("%s 不接受位置参数", args[0])
		}
	default:
		return fmt.Errorf("未知命令 %q", args[0])
	}

	dsn := os.Getenv("DATABASE_URL")
	if args[0] == "migrate" && os.Getenv("MIGRATION_DATABASE_URL") != "" {
		dsn = os.Getenv("MIGRATION_DATABASE_URL")
	}
	pool, err := connectDatabase(ctx, dsn)
	if err != nil {
		return err
	}
	defer pool.Close()

	if args[0] == "migrate" {
		timeout, cancel := context.WithTimeout(ctx, 2*time.Minute)
		defer cancel()
		if err := migrations.Apply(timeout, pool); err != nil {
			return err
		}
		logger.Info("数据库迁移已应用")
		return nil
	}
	return serve(ctx, pool, logger)
}

// serve 检查迁移，发现可选的 OIDC 提供方，并在退出时排空 HTTP 请求。
func serve(ctx context.Context, pool *pgxpool.Pool, logger *slog.Logger) error {
	config, err := loadConfig()
	if err != nil {
		return err
	}
	startup, cancel := context.WithTimeout(ctx, 12*time.Second)
	defer cancel()
	if err := migrations.Check(startup, pool); err != nil {
		return err
	}
	var sessions *auth.Service
	if config.Auth.Issuer != "" {
		sessions, err = auth.New(startup, config.Auth, pool, logger, &http.Client{Timeout: 8 * time.Second})
		if err != nil {
			return fmt.Errorf("初始化 OIDC 失败：%w", err)
		}
	} else if config.Auth.AdminUsername != "" {
		sessions, err = auth.NewPassword(config.Auth, pool, logger)
		if err != nil {
			return fmt.Errorf("初始化账号密码鉴权失败：%w", err)
		}
	} else if config.DevAdminAuth {
		sessions, err = auth.NewDev(config.Auth, pool, logger)
		if err != nil {
			return fmt.Errorf("初始化本地开发鉴权失败：%w", err)
		}
		logger.Warn("已启用仅限本地回环的开发管理员鉴权（DEV_ADMIN_AUTH=1）", "site", config.Auth.SiteURL)
	}
	metrics := observe.NewMetrics()
	objects, err := loadObjects()
	if err != nil {
		return err
	}
	assets := mediaService(pool, objects, config.Auth.SiteURL, config.Auth.Key)
	if assets != nil {
		stopCleanup := startWorker(ctx, "媒体清理", 45*time.Second, assets.CleanupBatch, logger)
		defer stopCleanup()
	}
	// 定期回收超过 24 小时保留窗口的写入回执以及已过期的管理员会话。
	stopMaintenance := startWorkerInterval(ctx, "回执与会话清理", 30*time.Minute, 30*time.Second, func(ctx context.Context) error {
		_, rErr := receipts.Prune(ctx, pool, 24*time.Hour)
		_, sErr := auth.PruneExpiredSessions(ctx, pool)
		return errors.Join(rErr, sErr)
	}, logger)
	defer stopMaintenance()

	if token := os.Getenv("DESK_GITHUB_TOKEN"); token != "" {
		store, source := activitypg.New(pool), github.New(token)
		stopSync := startWorker(ctx, "GitHub 同步", 30*time.Second, func(ctx context.Context) error {
			return activity.SyncOneObserved(ctx, store, source, time.Now(), metrics.RecordGithubSync)
		}, logger)
		defer stopSync()
	}
	service := publishing.NewService(postgres.NewStore(pool), markdown.New(), config.Auth.Key,
		func(id string, private bool) string { return media.URL(config.Auth.SiteURL, id, private) })
	server := &http.Server{
		Addr: config.Listen, Handler: newHandler(pool, service, assets, sessions, config.Auth.SiteURL, config.Auth.Key, config.Shell, metrics, logger),
		ReadHeaderTimeout: 5 * time.Second, ReadTimeout: 15 * time.Second,
		WriteTimeout: 30 * time.Second, IdleTimeout: time.Minute,
	}
	var metricsServer *http.Server
	if config.MetricsListen != "" {
		mMux := http.NewServeMux()
		mMux.Handle("GET /metrics", metrics.Handler(pool))
		metricsServer = &http.Server{
			Addr: config.MetricsListen, Handler: mMux,
			ReadHeaderTimeout: 5 * time.Second, ReadTimeout: 10 * time.Second,
			WriteTimeout: 10 * time.Second, IdleTimeout: time.Minute,
		}
		go func() {
			if err := metricsServer.ListenAndServe(); err != nil && !errors.Is(err, http.ErrServerClosed) {
				logger.Warn("指标服务异常退出", "listen", config.MetricsListen, "error", err)
			}
		}()
	}
	stopped := make(chan error, 1)
	go func() { stopped <- server.ListenAndServe() }()
	logger.Info("Closure Desk 后端启动", "listen", config.Listen, "metrics", config.MetricsListen, "site", config.Auth.SiteURL, "oidc", sessions != nil)
	select {
	case err := <-stopped:
		if metricsServer != nil {
			_ = metricsServer.Close()
		}
		return err
	case <-ctx.Done():
		shutdown, finish := context.WithTimeout(context.Background(), 10*time.Second)
		defer finish()
		if metricsServer != nil {
			_ = metricsServer.Shutdown(shutdown)
		}
		if err := server.Shutdown(shutdown); err != nil {
			return err
		}
		if err := <-stopped; !errors.Is(err, http.ErrServerClosed) {
			return err
		}
		return nil
	}
}

// newHandler 挂载公开页面、Connect、探针和启用时的认证入口，并在最外层注入 request_id 与安全头。
func newHandler(pool *pgxpool.Pool, service *publishing.Service, assets *media.Service, sessions *auth.Service, site *url.URL, key []byte, shell *web.Shell, metrics *observe.Metrics, logger *slog.Logger) http.Handler {
	app := http.NewServeMux()
	api := http.NewServeMux()
	sites := siteService(pool)
	projects := projectpg.New(pool)
	timeline := timelineStore(pool)
	friendsStore := friendspg.New(pool)
	rpc.Mount(api, service, sessions, logger, metrics)
	rpc.MountSite(api, sites, site.String(), sessions, logger, metrics)
	rpc.MountPortfolio(api, projects, timeline, site, key, sessions, logger, metrics)
	rpc.MountGallery(api, gallerypg.New(pool), site, key, sessions, logger, metrics)
	rpc.MountFriends(api, friendsStore, site, key, sessions, logger, metrics)
	rpc.MountMusic(api, musicpg.New(pool), siren.NewWithOptions(nil, metrics.RecordSiren), site, key, sessions, logger, metrics)
	rpc.MountActivity(api, activitypg.New(pool), sessions, logger, metrics)
	app.Handle("/rpc/", http.StripPrefix("/rpc", api))
	app.Handle("/", api) // 接受已经由反代剥离 /rpc 的生成路径。
	web.Mount(app, web.Dependencies{
		Posts: service, Site: sites, Projects: projects, Timeline: timeline, Friends: friendsStore,
		SiteURL: site, Shell: shell, CodeCSS: markdown.HighlightCSS(), Logger: logger,
	})
	if assets != nil {
		rpc.MountMedia(api, assets, sessions, logger, metrics)
		web.MountMedia(app, assets, sessions, logger)
	}
	if sessions != nil {
		sessions.Mount(app)
	}
	app.HandleFunc("GET /healthz", func(w http.ResponseWriter, _ *http.Request) {
		w.Header().Set("Cache-Control", "no-store")
		w.WriteHeader(http.StatusNoContent)
	})
	app.HandleFunc("GET /readyz", func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Cache-Control", "no-store")
		ctx, cancel := context.WithTimeout(r.Context(), 2*time.Second)
		defer cancel()
		if err := migrations.Check(ctx, pool); err != nil {
			http.Error(w, "数据库尚未就绪", http.StatusServiceUnavailable)
			return
		}
		w.WriteHeader(http.StatusNoContent)
	})
	var handler http.Handler = app
	if base := strings.TrimSuffix(site.Path, "/"); base != "" {
		outer := http.NewServeMux()
		outer.Handle(base+"/", http.StripPrefix(base, app))
		outer.Handle("/", app)
		handler = outer
	}
	return observe.WithRequestID(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("X-Content-Type-Options", "nosniff")
		handler.ServeHTTP(w, r)
	}))
}
