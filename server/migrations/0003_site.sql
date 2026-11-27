-- 四组独立单例各有版本，字段由具体领域的 Go 值对象定义。
create table desk_settings (
    name text primary key,
    value jsonb not null default '{}' check (jsonb_typeof(value) = 'object'),
    version bigint not null default 1 check (version > 0)
);
insert into desk_settings (name) values ('profile'), ('desk_note'), ('holiday_calendar'), ('timeline');

create table desk_audit (
    actor_id text not null,
    operation text not null,
    resource_id text not null,
    version bigint not null check (version > 0),
    request_id uuid not null,
    created_at timestamptz not null default now(),
    primary key (actor_id, operation, request_id)
);
