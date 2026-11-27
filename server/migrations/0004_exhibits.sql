-- 展陈字段随各展项保存，展示顺序及筛选字段使用派生列与索引。
create table projects (
    id uuid primary key default gen_random_uuid(),
    slug text collate "C" not null unique check (length(slug) <= 120 and slug ~ '^[a-z0-9]+(-[a-z0-9]+)*$'),
    details jsonb not null check (jsonb_typeof(details) = 'object'),
    sort_order integer generated always as ((details->>'sort_order')::integer) stored not null,
    status smallint generated always as ((details->>'status')::smallint) stored not null check (status between 1 and 3),
    cover_asset_id uuid references media_assets (id),
    related_post_id uuid references posts (id),
    version bigint not null default 1 check (version > 0)
);
create index projects_order on projects (sort_order,id);
create index projects_status_order on projects (status,sort_order,id);
create index projects_cover on projects (cover_asset_id);
create index projects_related_post on projects (related_post_id);

create table artworks (
    id uuid primary key default gen_random_uuid(),
    details jsonb not null check (jsonb_typeof(details) = 'object'),
    sort_order integer generated always as ((details->>'sort_order')::integer) stored not null,
    image_asset_id uuid not null references media_assets (id),
    version bigint not null default 1 check (version > 0)
);
create index artworks_order on artworks (sort_order,id);
create index artworks_image on artworks (image_asset_id);
