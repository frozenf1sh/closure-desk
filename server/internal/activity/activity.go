// Package activity 管理 GitHub 贡献快照、同步租约及重试规则。
package activity

import (
	"context"
	"errors"
	"fmt"
	"time"

	"github.com/frozenf1sh/closure-desk/server/internal/edit"
)

// Window 是页面展示的 24 周连续日序列长度。
const Window = 168

// RefreshInterval 是成功的快照再次抓取前的时间。
const RefreshInterval = 6 * time.Hour

// Day 是上游记录中的一个贡献日期。
type Day struct {
	Date  string
	Count uint32
	Level uint32
}

// Snapshot 保存最后一次完整抓取的数据及其新鲜度。
type Snapshot struct {
	Login     string
	FetchedAt time.Time
	Days      []Day
	Stale     bool
}

// Status 支持管理员查看同步安排和最近故障分类。
type Status struct {
	Login, ErrorCode                      string
	LastAttempt, LastSuccess, NextAttempt *time.Time
	Running                               bool
}

// Job 表示只有对应租约持有人可以提交的同步任务。
type Job struct{ Login, Lease string }

// Failure 持有供状态显示的故障分类和上游要求的重试下限。
type Failure struct {
	Code    string
	RetryAt time.Time
	Err     error
}

// Error 返回适配器失败的上下文。
func (f *Failure) Error() string { return fmt.Sprintf("GitHub 同步 %s：%v", f.Code, f.Err) }

// Source 从一个账号取完整日序列，不表示数据库状态。
type Source interface {
	Fetch(context.Context, string, time.Time) ([]Day, error)
}

// Store 跨实例协调同步任务，公开读取只查询持久快照。
type Store interface {
	Status(context.Context) (Status, error)
	Snapshot(context.Context) (*Snapshot, error)
	Queue(context.Context, edit.Command) (Status, error)
	Claim(context.Context) (*Job, error)
	Finish(context.Context, Job, []Day, time.Time, time.Time, string) error
}

// SyncOne 认领当前账号任务，在数据库事务之外读取并校验上游数据。
func SyncOne(ctx context.Context, store Store, source Source, now time.Time) error {
	return SyncOneObserved(ctx, store, source, now, nil)
}

// SyncOneObserved 在执行同步的同时将真实发生的同步结果（ok 或错误分类）上报给指标回调。
func SyncOneObserved(ctx context.Context, store Store, source Source, now time.Time, onResult func(string)) error {
	job, err := store.Claim(ctx)
	if err != nil || job == nil {
		return err
	}
	days, fetchErr := source.Fetch(ctx, job.Login, now)
	if fetchErr == nil {
		fetchErr = validateDays(days, now)
	}
	finished := time.Now().UTC()
	next := finished.Add(RefreshInterval)
	if fetchErr == nil {
		if err := store.Finish(ctx, *job, days, finished, next, ""); err != nil {
			return err
		}
		if onResult != nil {
			onResult("ok")
		}
		return nil
	}
	next = finished.Add(15 * time.Minute)
	code := "upstream_unavailable"
	var failure *Failure
	if errors.As(fetchErr, &failure) {
		code = failure.Code
		if failure.RetryAt.After(next) {
			next = failure.RetryAt
		}
	}
	if onResult != nil {
		onResult(code)
	}
	if err := store.Finish(ctx, *job, nil, finished, next, code); err != nil {
		return errors.Join(fetchErr, err)
	}
	return fetchErr
}

// StartDate 计算含当天在内的贡献窗口首日，使用上游的 UTC 公历日期。
func StartDate(now time.Time) time.Time {
	current := now.UTC()
	return time.Date(current.Year(), current.Month(), current.Day(), 0, 0, 0, 0, time.UTC).AddDate(0, 0, -Window+1)
}

// validateDays 要求窗口内全部日期严格有序，且不存在不支持的贡献等级。
func validateDays(days []Day, now time.Time) error {
	start := StartDate(now)
	if len(days) != Window {
		return &Failure{Code: "incomplete_snapshot", Err: errors.New("贡献日期数量不完整")}
	}
	for i, d := range days {
		if d.Date != start.AddDate(0, 0, i).Format(time.DateOnly) || d.Level > 4 {
			return &Failure{Code: "incomplete_snapshot", Err: errors.New("贡献日期或等级无效")}
		}
	}
	return nil
}

// Counts 由完整日序列计算窗口总量与末端连续贡献天数。
func Counts(days []Day) (uint32, uint32) {
	var sum, streak uint32
	for _, day := range days {
		sum += day.Count
	}
	i := len(days) - 1
	if i >= 0 && days[i].Count == 0 {
		i--
	}
	for ; i >= 0 && days[i].Count > 0; i-- {
		streak++
	}
	return sum, streak
}
