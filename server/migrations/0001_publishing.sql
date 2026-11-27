-- 文章聚合持有可变草稿版本，slug 在删除后仍由墓碑占用。
create table posts (
    id uuid primary key default gen_random_uuid(),
    slug text collate "C" not null unique,
    version bigint not null default 1 check (version > 0),
    draft_revision uuid not null default gen_random_uuid(),
    updated_at timestamptz not null default now(),
    deleted_at timestamptz,
    check (length(slug) <= 120 and slug ~ '^[a-z0-9]+(-[a-z0-9]+)*$')
);

create index posts_editorial_order
    on posts (updated_at desc, id) where deleted_at is null;

create table post_drafts (
    post_id uuid primary key references posts (id),
    title text not null,
    source_markdown text not null
);

create table post_snapshots (
    post_id uuid not null references posts (id),
    id uuid not null default gen_random_uuid(),
    source_revision uuid not null,
    source_markdown text not null,
    title text not null,
    description text not null,
    tags text[] not null,
    html text not null,
    headings jsonb not null check (jsonb_typeof(headings) = 'array'),
    word_count integer not null check (word_count >= 0),
    reading_minutes integer not null check (reading_minutes > 0),
    primary key (post_id, id)
);

-- 一行代表当前可见版本；复合外键约束指针只能引用同篇文章的快照。
create table published_posts (
    post_id uuid primary key,
    snapshot_id uuid not null,
    slug text collate "C" not null unique,
    date date not null,
    foreign key (post_id, snapshot_id) references post_snapshots (post_id, id)
);

create index published_posts_archive_order on published_posts (date desc, slug);

create table mutation_receipts (
    actor_id text not null,
    procedure text not null,
    request_id uuid not null,
    parameters_sha256 bytea not null check (octet_length(parameters_sha256) = 32),
    result jsonb,
    created_at timestamptz not null default now(),
    primary key (actor_id, procedure, request_id)
);

create index mutation_receipts_created_at on mutation_receipts (created_at);

create table post_audit (
    actor_id text not null,
    operation text not null,
    post_id uuid not null references posts (id),
    version bigint not null check (version > 0),
    request_id uuid not null,
    created_at timestamptz not null default now(),
    primary key (actor_id, operation, request_id)
);

create index post_audit_post_id on post_audit (post_id);

create table admin_sessions (
    token_sha256 bytea primary key check (octet_length(token_sha256) = 32),
    actor_id text not null,
    display_name text not null,
    csrf_token text not null,
    expires_at timestamptz not null
);

create index admin_sessions_expires_at on admin_sessions (expires_at);
