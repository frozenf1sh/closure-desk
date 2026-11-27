-- 暂存对象可被预签名 PUT 重写，只有验证后的独立键能成为就绪对象。
create table media_assets (
    id uuid primary key,
    filename text not null,
    content_type text not null,
    source_size bigint not null check (source_size > 0),
    source_sha256 text not null check (source_sha256 ~ '^[0-9a-f]{64}$'),
    delivered_size bigint check (delivered_size > 0),
    delivered_sha256 text check (delivered_sha256 ~ '^[0-9a-f]{64}$'),
    object_key text unique,
    staging_key text not null unique,
    expires_at timestamptz not null,
    state smallint not null default 1 check (state between 1 and 4),
    version bigint not null default 1 check (version > 0),
    created_at timestamptz not null,
    check ((state = 2 and object_key is not null and delivered_size is not null and delivered_sha256 is not null)
        or (state <> 2 and object_key is null and delivered_size is null and delivered_sha256 is null))
);

create index media_assets_created on media_assets (created_at desc, id);
create index media_assets_state_created on media_assets (state, created_at desc, id);
create index media_assets_expiry on media_assets (expires_at) where state = 1;

create table post_draft_attachments (
    post_id uuid not null references post_drafts (post_id) on delete cascade,
    path text collate "C" not null,
    asset_id uuid not null references media_assets (id),
    primary key (post_id, path)
);

create index post_draft_attachments_asset on post_draft_attachments (asset_id);

create table post_snapshot_attachments (
    post_id uuid not null,
    snapshot_id uuid not null,
    path text collate "C" not null,
    asset_id uuid not null references media_assets (id),
    primary key (post_id, snapshot_id, path),
    foreign key (post_id, snapshot_id) references post_snapshots (post_id, id) on delete cascade
);

create index post_snapshot_attachments_asset on post_snapshot_attachments (asset_id);

create table media_object_cleanup (
    object_key text primary key,
    run_after timestamptz not null,
    lease uuid,
    attempts integer not null default 0 check (attempts >= 0)
);

create index media_object_cleanup_schedule on media_object_cleanup (run_after, object_key);

create table media_audit (
    actor_id text not null,
    operation text not null,
    asset_id uuid not null,
    version bigint not null check (version > 0),
    request_id uuid not null,
    created_at timestamptz not null default now(),
    primary key (actor_id, operation, request_id)
);
