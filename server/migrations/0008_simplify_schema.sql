-- 精简冗余/废弃字段，并为曲目补充持久化元信息缓存与级联歌单关系。

update artworks
set details = details - 'title' - 'tone'
where details ?| array['title', 'tone'];

update projects
set details = details - 'featured'
where details ? 'featured';

update desk_settings
set value = jsonb_set(
    value,
    '{social_links}',
    coalesce(
        (
            select jsonb_agg(t.elem - 'key' order by t.ord)
            from jsonb_array_elements(value->'social_links') with ordinality as t(elem, ord)
        ),
        '[]'::jsonb
    )
)
where name = 'profile' and jsonb_typeof(value->'social_links') = 'array';

update desk_settings
set value = jsonb_set(
    value,
    '{entries}',
    coalesce(
        (
            select jsonb_agg(t.elem - 'key' order by t.ord)
            from jsonb_array_elements(value->'entries') with ordinality as t(elem, ord)
        ),
        '[]'::jsonb
    )
)
where name = 'timeline' and jsonb_typeof(value->'entries') = 'array';

alter table tracks
    add column artist text not null default '',
    add column album text not null default '',
    add column cover_url text not null default '',
    add column created_at timestamptz not null default clock_timestamp();

update tracks
set created_at = created_at + (sort_order * interval '1 millisecond');

drop index tracks_order;
alter table tracks drop column sort_order;
create index tracks_created_order on tracks (created_at, id);

alter table playlist_tracks drop constraint if exists playlist_tracks_track_id_fkey;
alter table playlist_tracks
    add constraint playlist_tracks_track_id_fkey
    foreign key (track_id) references tracks (id) on delete cascade;
