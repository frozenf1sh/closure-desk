-- 友链罗德岛通行证集合与站主名片通行证单例，支持可选 R2 私有媒体头像绑定与外键保护。
create table friends (
    id uuid primary key default gen_random_uuid(),
    details jsonb not null check (jsonb_typeof(details) = 'object'),
    sort_order integer generated always as (coalesce((details->>'sort_order')::integer, 0)) stored not null,
    avatar_asset_id uuid references media_assets (id),
    version bigint not null default 1 check (version > 0)
);
create index friends_order on friends (sort_order, id);
create index friends_avatar on friends (avatar_asset_id) where avatar_asset_id is not null;

create table owner_pass (
    singleton boolean primary key default true check (singleton),
    details jsonb not null default '{}' check (jsonb_typeof(details) = 'object'),
    avatar_asset_id uuid references media_assets (id),
    version bigint not null default 1 check (version > 0)
);
create index owner_pass_avatar on owner_pass (avatar_asset_id) where avatar_asset_id is not null;
insert into owner_pass (singleton) values (true);
