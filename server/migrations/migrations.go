// Package migrations 应用随服务版本内嵌的 PostgreSQL 迁移。
package migrations

import (
	"bytes"
	"context"
	"crypto/sha256"
	"embed"
	"fmt"
	"io/fs"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
)

//go:embed *.sql
var files embed.FS

// Apply 串行执行待应用的脚本，脚本和版本记录在同一事务提交。
func Apply(ctx context.Context, pool *pgxpool.Pool) error {
	names, err := fs.Glob(files, "*.sql")
	if err != nil {
		return err
	}
	return pgx.BeginFunc(ctx, pool, func(tx pgx.Tx) error {
		if _, err := tx.Exec(ctx, `select pg_advisory_xact_lock(754706114826441101)`); err != nil {
			return err
		}
		if _, err := tx.Exec(ctx, `create table if not exists schema_migrations (
			version text primary key,
			checksum bytea not null,
			applied_at timestamptz not null default now()
		)`); err != nil {
			return err
		}
		applied, err := appliedMigrations(ctx, tx)
		if err != nil {
			return err
		}
		for version := range applied {
			if _, err := fs.Stat(files, version); err != nil {
				return fmt.Errorf("数据库迁移 %s 超出当前服务支持范围", version)
			}
		}
		for _, name := range names {
			if err := applyMigration(ctx, tx, name, applied[name]); err != nil {
				return fmt.Errorf("迁移 %s：%w", name, err)
			}
		}
		return nil
	})
}

// Check 验证当前版本所需的迁移，允许部署先应用向后兼容的新迁移。
func Check(ctx context.Context, pool *pgxpool.Pool) error {
	names, err := fs.Glob(files, "*.sql")
	if err != nil {
		return err
	}
	applied, err := appliedMigrations(ctx, pool)
	if err != nil {
		return fmt.Errorf("读取迁移记录，先执行 desk migrate：%w", err)
	}
	for _, name := range names {
		_, checksum, err := migration(name)
		if err != nil {
			return err
		}
		if !bytes.Equal(applied[name], checksum[:]) {
			return fmt.Errorf("迁移 %s 缺失或校验和不匹配", name)
		}
	}
	return nil
}

type querier interface {
	Query(context.Context, string, ...any) (pgx.Rows, error)
}

// appliedMigrations 读取已经提交的脚本版本与内容摘要。
func appliedMigrations(ctx context.Context, db querier) (map[string][]byte, error) {
	rows, err := db.Query(ctx, `select version, checksum from schema_migrations`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	applied := map[string][]byte{}
	for rows.Next() {
		var version string
		var checksum []byte
		if err := rows.Scan(&version, &checksum); err != nil {
			return nil, err
		}
		applied[version] = checksum
	}
	return applied, rows.Err()
}

// applyMigration 跳过已存在且内容相同的脚本，并拒绝已有脚本被修改。
func applyMigration(ctx context.Context, tx pgx.Tx, name string, applied []byte) error {
	script, checksum, err := migration(name)
	if err != nil {
		return err
	}
	if applied != nil {
		if !bytes.Equal(applied, checksum[:]) {
			return fmt.Errorf("已应用脚本的校验和不匹配")
		}
		return nil
	}
	if _, err := tx.Exec(ctx, string(script), pgx.QueryExecModeSimpleProtocol); err != nil {
		return err
	}
	_, err = tx.Exec(ctx, `insert into schema_migrations (version, checksum) values ($1, $2)`, name, checksum[:])
	return err
}

// migration 读取原始 SQL 和对应的 SHA-256。
func migration(name string) ([]byte, [32]byte, error) {
	script, err := files.ReadFile(name)
	return script, sha256.Sum256(script), err
}
