-- 为 CLI 与自动化 Agent 提供可独立吊销、按域授权的个人访问令牌（仅存 SHA-256 摘要）。
create table admin_api_tokens (
    id uuid primary key default gen_random_uuid(),
    name text not null check (length(btrim(name)) between 1 and 80),
    token_sha256 bytea not null unique check (octet_length(token_sha256) = 32),
    scopes text[] not null check (cardinality(scopes) > 0),
    created_at timestamptz not null default now(),
    expires_at timestamptz,
    last_used_at timestamptz,
    revoked_at timestamptz
);

create index admin_api_tokens_active_idx
    on admin_api_tokens (created_at desc) where revoked_at is null;
