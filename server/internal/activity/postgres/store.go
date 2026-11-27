// Package postgres 用数据库租约协调 GitHub 同步并保留完整快照。
package postgres

import (
	"context"
	"errors"
	"time"

	"github.com/frozenf1sh/closure-desk/server/internal/activity"
	"github.com/frozenf1sh/closure-desk/server/internal/edit"
	"github.com/frozenf1sh/closure-desk/server/internal/receipts"
	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
)

// Store 持久化当前站主账号的同步队列和历史成功快照。
type Store struct{ db *pgxpool.Pool }

// New 装配活动管理用的数据库连接池。
func New(db *pgxpool.Pool) *Store { return &Store{db} }

const currentLogin = `(select lower(coalesce(value->>'github_login','')) from desk_settings where name='profile')`

// Status 读取当前资料指定账号的同步状态。
func (s *Store) Status(ctx context.Context) (activity.Status, error) {
	return scanStatus(ctx, s.db)
}

// Snapshot 在一次查询中按当前资料账号取得最后完整快照与失效判断。
func (s *Store) Snapshot(ctx context.Context) (*activity.Snapshot, error) {
	var item activity.Snapshot
	err := s.db.QueryRow(ctx, `select x.login,x.fetched_at,x.days,
		(coalesce(y.error_code,'')<>'' or x.fetched_at<=now()-interval '6 hours')
		from github_snapshots x join github_sync y using(login) where x.login=`+currentLogin).
		Scan(&item.Login, &item.FetchedAt, &item.Days, &item.Stale)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, nil
	}
	return &item, err
}

// Queue 提前当前账号的下次运行时间，并合并已在进行的同步。
func (s *Store) Queue(ctx context.Context, cmd edit.Command) (activity.Status, error) {
	return receipts.Transact(ctx, s.db, cmd.Key, func(tx pgx.Tx) (activity.Status, error) {
		var login string
		if err := tx.QueryRow(ctx, `select `+currentLogin).Scan(&login); err != nil {
			return activity.Status{}, err
		}
		if login == "" {
			return activity.Status{}, edit.ErrReference
		}
		_, err := tx.Exec(ctx, `insert into github_sync(login) values($1)
			on conflict(login) do update set next_attempt_at=case
				when github_sync.lease_until > now() or
					(github_sync.error_code='rate_limited' and github_sync.next_attempt_at>now())
				then github_sync.next_attempt_at else now() end`, login)
		if err != nil {
			return activity.Status{}, err
		}
		return statusFor(ctx, tx, login)
	})
}

// Claim 在短事务内为当前已到期的账号取得排他的短时租约。
func (s *Store) Claim(ctx context.Context) (*activity.Job, error) {
	var job activity.Job
	err := pgx.BeginFunc(ctx, s.db, func(tx pgx.Tx) error {
		var login string
		if err := tx.QueryRow(ctx, `select `+currentLogin).Scan(&login); err != nil {
			return err
		}
		if login == "" {
			return nil
		}
		if _, err := tx.Exec(ctx, `insert into github_sync(login) values($1) on conflict(login) do nothing`, login); err != nil {
			return err
		}
		lease := uuid.NewString()
		err := tx.QueryRow(ctx, `update github_sync set lease=$2,lease_until=now()+interval '2 minutes',last_attempt_at=now()
			where login=$1 and next_attempt_at<=now() and (lease_until is null or lease_until<=now())
			returning login,lease::text`, login, lease).Scan(&job.Login, &job.Lease)
		if errors.Is(err, pgx.ErrNoRows) {
			return nil
		}
		return err
	})
	if err != nil || job.Login == "" {
		return nil, err
	}
	return &job, nil
}

// Finish 仅提交未过期的本轮租约，失败时保留旧快照。
func (s *Store) Finish(ctx context.Context, job activity.Job, days []activity.Day, finished, next time.Time, code string) error {
	return pgx.BeginFunc(ctx, s.db, func(tx pgx.Tx) error {
		tag, err := tx.Exec(ctx, `update github_sync set last_success_at=case when $3='' then $4 else last_success_at end,
			next_attempt_at=$5,error_code=$3,lease=null,lease_until=null
			where login=$1 and lease=$2 and lease_until>now()`, job.Login, job.Lease, code, finished, next)
		if err != nil || tag.RowsAffected() == 0 || code != "" {
			return err
		}
		_, err = tx.Exec(ctx, `insert into github_snapshots(login,fetched_at,days)
			values($1,$2,$3) on conflict(login) do update set fetched_at=excluded.fetched_at,days=excluded.days
			where github_snapshots.fetched_at<=excluded.fetched_at`, job.Login, finished, days)
		return err
	})
}

type reader interface {
	QueryRow(context.Context, string, ...any) pgx.Row
}

// scanStatus 找到部署当前选择的账号，即使从未成功同步也返回可用状态。
func scanStatus(ctx context.Context, db reader) (activity.Status, error) {
	return readStatus(db.QueryRow(ctx, `select k.login,s.last_attempt_at,s.last_success_at,s.next_attempt_at,
		coalesce(s.lease_until>now(),false),coalesce(s.error_code,'')
		from (select `+currentLogin+` as login) k left join github_sync s using(login)`))
}

// statusFor 读取管理命令接受时对应该账号的排程。
func statusFor(ctx context.Context, db reader, login string) (activity.Status, error) {
	return readStatus(db.QueryRow(ctx, `select login,last_attempt_at,last_success_at,next_attempt_at,
		coalesce(lease_until>now(),false),error_code from github_sync where login=$1`, login))
}

// readStatus 转换可空的同步时间戳。
func readStatus(row pgx.Row) (activity.Status, error) {
	var value activity.Status
	err := row.Scan(&value.Login, &value.LastAttempt, &value.LastSuccess, &value.NextAttempt, &value.Running, &value.ErrorCode)
	return value, err
}
