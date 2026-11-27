package main

import (
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"net/url"
	"testing"

	"connectrpc.com/connect"
	pb "github.com/frozenf1sh/closure-desk/server/gen/closuredesk/site/v1"
	"github.com/frozenf1sh/closure-desk/server/gen/closuredesk/site/v1/sitev1connect"
	"github.com/frozenf1sh/closure-desk/server/internal/auth"
	"github.com/frozenf1sh/closure-desk/server/internal/publishing"
	"github.com/frozenf1sh/closure-desk/server/internal/publishing/markdown"
	"github.com/frozenf1sh/closure-desk/server/internal/publishing/postgres"
	"github.com/frozenf1sh/closure-desk/server/migrations"
	"github.com/jackc/pgx/v5/pgxpool"
	"google.golang.org/protobuf/types/known/fieldmaskpb"
)

type resourceTest struct {
	db                 *pgxpool.Pool
	site               *url.URL
	origin, csrf       string
	browser, anonymous *http.Client
}

// resourceAPI 启动带实际迁移和管理员会话的测试服务。
func resourceAPI(t *testing.T) resourceTest {
	t.Helper()
	ctx := t.Context()
	pool := testDatabase(t)
	requireOK(t, migrations.Apply(ctx, pool))
	app := httptest.NewUnstartedServer(nil)
	site, origin := oauthSite(t, app)
	provider, pending := oidcProvider(t)
	logger := slog.New(slog.NewTextHandler(io.Discard, nil))
	key := make([]byte, 32)
	sessions, err := auth.New(ctx, auth.Config{Issuer: provider.URL, Subject: "owner", ClientID: "closure-desk",
		SiteURL: site, Key: key}, pool, logger, provider.Client())
	requireOK(t, err)
	service := publishing.NewService(postgres.NewStore(pool), markdown.New(), key, nil)
	app.Config.Handler = newHandler(pool, service, nil, sessions, site, key, nil, nil, logger)
	app.StartTLS()
	t.Cleanup(app.Close)
	browser, anonymous := testClient(t, app), testClient(t, app)
	loginAs(t, browser, site.String(), pending, "owner", http.StatusSeeOther)
	return resourceTest{pool, site, origin, csrfToken(t, browser, site.String()), browser, anonymous}
}

// TestSiteSettings 核对独立 etag、显式清除、掩码校验和假期冲突。
func TestSiteSettings(t *testing.T) {
	api := resourceAPI(t)
	base := api.site.String() + "rpc"
	public := sitev1connect.NewSiteServiceClient(api.anonymous, base, connect.WithHTTPGet())
	admin := sitev1connect.NewSiteAdminServiceClient(api.browser, base)
	ctx := t.Context()

	before, err := public.GetProfile(ctx, connect.NewRequest(&pb.GetProfileRequest{}))
	requireOK(t, err)
	if before.Msg.Etag != "1" || before.Msg.SiteUrl != api.site.String() {
		t.Fatal("站点单例或部署基址初始化错误")
	}
	spec := &pb.UpdateProfileRequest{
		Mutation:   mutation(before.Msg.Etag),
		Profile:    &pb.Profile{SiteName: "Closure Desk", Interests: []string{"Go"}, GithubLogin: "frozenf1sh"},
		UpdateMask: &fieldmaskpb.FieldMask{Paths: []string{"site_name", "interests", "github_login"}},
	}
	saved, err := admin.UpdateProfile(ctx, writeRequest(spec, api.origin, api.csrf))
	requireOK(t, err)
	spec.Profile.Username = "ignored"
	replayed, err := admin.UpdateProfile(ctx, writeRequest(spec, api.origin, api.csrf))
	requireOK(t, err)
	if replayed.Msg.Etag != saved.Msg.Etag || replayed.Msg.Profile.Username != "" {
		t.Fatal("未选中的输入影响回执或写入结果")
	}
	spec.Mutation = mutation(saved.Msg.Etag)
	spec.Profile = &pb.Profile{}
	spec.UpdateMask.Paths = []string{"interests"}
	cleared, err := admin.UpdateProfile(ctx, writeRequest(spec, api.origin, api.csrf))
	requireOK(t, err)
	if len(cleared.Msg.Profile.Interests) != 0 || cleared.Msg.Profile.SiteName != "Closure Desk" {
		t.Fatal("清空字段或保留其他字段失败")
	}
	spec.UpdateMask.Paths = []string{"site_url"}
	_, err = admin.UpdateProfile(ctx, writeRequest(spec, api.origin, api.csrf))
	requireCode(t, err, connect.CodeInvalidArgument)

	note, err := public.GetDeskNote(ctx, connect.NewRequest(&pb.GetDeskNoteRequest{}))
	requireOK(t, err)
	if note.Msg.Etag != "1" {
		t.Fatal("资料更新修改了便签版本")
	}
	calendar := &pb.UpdateHolidayCalendarRequest{Mutation: mutation("1"), Calendar: &pb.HolidayCalendar{
		Holidays: []*pb.Holiday{{Name: "元旦", StartDate: "2026-12-31", EndDate: "2027-01-02"},
			{Name: "重叠", StartDate: "2027-01-02", EndDate: "2027-01-04"}},
	}}
	_, err = admin.UpdateHolidayCalendar(ctx, writeRequest(calendar, api.origin, api.csrf))
	requireCode(t, err, connect.CodeInvalidArgument)
	calendar.Calendar.Holidays = calendar.Calendar.Holidays[:1]
	_, err = admin.UpdateHolidayCalendar(ctx, writeRequest(calendar, api.origin, api.csrf))
	requireOK(t, err)
}
