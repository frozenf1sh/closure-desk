package main

import (
	"github.com/frozenf1sh/closure-desk/server/internal/portfolio"
	pgsettings "github.com/frozenf1sh/closure-desk/server/internal/settings/postgres"
	"github.com/frozenf1sh/closure-desk/server/internal/site"
	"github.com/jackc/pgx/v5/pgxpool"
)

// siteService 将站点三个独立聚合绑定到各自的数据库单例。
func siteService(db *pgxpool.Pool) *site.Service {
	return site.New(
		pgsettings.New[site.Profile](db, "profile"),
		pgsettings.New[site.Note](db, "desk_note"),
		pgsettings.New[site.Calendar](db, "holiday_calendar"),
	)
}

// timelineStore 维护独立的有序履历版本。
func timelineStore(db *pgxpool.Pool) *pgsettings.Store[portfolio.Timeline] {
	return pgsettings.New[portfolio.Timeline](db, "timeline")
}
