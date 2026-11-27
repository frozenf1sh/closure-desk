-- 旧站自然键映射用于断点续跑、检测人工编辑以及一次性迁移浏览器偏好。
create table desk_imports (
    kind text not null,
    source_key text not null,
    source_sha256 bytea not null check (octet_length(source_sha256)=32),
    resource_id text not null,
    applied_version bigint not null check (applied_version>0),
    primary key (kind,source_key)
);
