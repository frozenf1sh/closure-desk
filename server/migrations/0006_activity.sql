-- 每个账号独立持有同步期限、租约和最后一份完整快照。
create table github_sync (
    login text primary key,
    last_attempt_at timestamptz,
    last_success_at timestamptz,
    next_attempt_at timestamptz not null default now(),
    lease uuid,
    lease_until timestamptz,
    error_code text not null default '',
    check ((lease is null) = (lease_until is null))
);
create table github_snapshots (
    login text primary key references github_sync (login) on delete cascade,
    fetched_at timestamptz not null,
    days jsonb not null check (jsonb_typeof(days)='array' and jsonb_array_length(days)=168)
);
