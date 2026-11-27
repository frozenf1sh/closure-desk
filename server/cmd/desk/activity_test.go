package main

import (
	"context"
	"errors"
	"testing"
	"time"

	"connectrpc.com/connect"
	pb "github.com/frozenf1sh/closure-desk/server/gen/closuredesk/activity/v1"
	"github.com/frozenf1sh/closure-desk/server/gen/closuredesk/activity/v1/activityv1connect"
	sitepb "github.com/frozenf1sh/closure-desk/server/gen/closuredesk/site/v1"
	"github.com/frozenf1sh/closure-desk/server/gen/closuredesk/site/v1/sitev1connect"
	"github.com/frozenf1sh/closure-desk/server/internal/activity"
	activitypg "github.com/frozenf1sh/closure-desk/server/internal/activity/postgres"
	"google.golang.org/protobuf/types/known/fieldmaskpb"
)

type contributionSource func(time.Time) ([]activity.Day, error)

// Fetch 返回测试指定的完整快照或上游失败。
func (f contributionSource) Fetch(_ context.Context, _ string, now time.Time) ([]activity.Day, error) {
	return f(now)
}

// TestGithubSnapshot 验证空态、独占租约、限流后旧数据及账号切换。
func TestGithubSnapshot(t *testing.T) {
	api := resourceAPI(t)
	ctx, base := t.Context(), api.site.String()+"rpc"
	admin := activityv1connect.NewActivityAdminServiceClient(api.browser, base)
	public := activityv1connect.NewActivityServiceClient(api.anonymous, base, connect.WithHTTPGet())
	site := sitev1connect.NewSiteAdminServiceClient(api.browser, base)
	current := func() *pb.GithubSnapshot {
		res, err := public.GetGithubActivity(ctx, connect.NewRequest(&pb.GetGithubActivityRequest{}))
		requireOK(t, err)
		return res.Msg.Snapshot
	}
	if current() != nil {
		t.Fatal("空库存在贡献快照")
	}
	setLogin := func(ver, login string) string {
		res, err := site.UpdateProfile(ctx, writeRequest(&sitepb.UpdateProfileRequest{Mutation: mutation(ver),
			Profile: &sitepb.Profile{GithubLogin: login}, UpdateMask: &fieldmaskpb.FieldMask{Paths: []string{"github_login"}},
		}, api.origin, api.csrf))
		requireOK(t, err)
		return res.Msg.Etag
	}
	ver := setLogin("1", "closure-owner")
	refresh := func() {
		_, err := admin.RefreshGithubActivity(ctx, writeRequest(&pb.RefreshGithubActivityRequest{Mutation: mutation("")}, api.origin, api.csrf))
		requireOK(t, err)
	}
	refresh()
	store := activitypg.New(api.db)
	source := contributionSource(func(now time.Time) ([]activity.Day, error) {
		other, err := store.Claim(ctx)
		requireOK(t, err)
		if other != nil {
			t.Fatal("同一账号并发取得两个租约")
		}
		days := make([]activity.Day, activity.Window)
		for i := range days {
			days[i].Date = activity.StartDate(now).AddDate(0, 0, i).Format(time.DateOnly)
		}
		days[len(days)-2].Count = 3
		return days, nil
	})
	requireOK(t, activity.SyncOne(ctx, store, source, time.Now()))
	saved := current()
	if saved == nil || saved.Stale || saved.TotalContributions != 3 || saved.StreakDays != 1 || len(saved.Days) != 168 {
		t.Fatal("公开快照或连续天数错误")
	}
	refresh()
	retry := time.Now().Add(time.Hour)
	upstream := contributionSource(func(time.Time) ([]activity.Day, error) {
		return nil, &activity.Failure{Code: "rate_limited", RetryAt: retry, Err: errors.New("限流")}
	})
	if err := activity.SyncOne(ctx, store, upstream, time.Now()); err == nil {
		t.Fatal("丢失上游错误")
	}
	res, err := admin.GetGithubSyncStatus(ctx, connect.NewRequest(&pb.GetGithubSyncStatusRequest{}))
	requireOK(t, err)
	if res.Msg.Status.LastErrorCode != "rate_limited" || !current().Stale || res.Msg.Status.NextAttemptAt.AsTime().Before(retry.Add(-time.Millisecond)) {
		t.Fatal("退避或旧快照回退错误")
	}
	setLogin(ver, "another-owner")
	if current() != nil {
		t.Fatal("切换账号仍公开旧快照")
	}
}
