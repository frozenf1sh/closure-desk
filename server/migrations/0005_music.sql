-- 来源列恰有一个，歌单位置、曲目唯一性和反查都有数据库约束。
create table tracks (
    id uuid primary key default gen_random_uuid(),
    title text not null check (length(title) > 0),
    sort_order integer not null,
    monster_siren_cid text check (monster_siren_cid ~ '^[0-9]{1,32}$'),
    audio_asset_id uuid references media_assets (id),
    version bigint not null default 1 check (version > 0),
    check ((monster_siren_cid is not null) <> (audio_asset_id is not null))
);
create index tracks_order on tracks (sort_order,id);
create index tracks_audio on tracks (audio_asset_id);

create table playlists (
    id uuid primary key default gen_random_uuid(),
    name text not null check (length(name) > 0),
    subtitle text not null,
    badge text not null,
    sort_order integer not null,
    version bigint not null default 1 check (version > 0)
);
create index playlists_order on playlists (sort_order,id);

create table playlist_tracks (
    playlist_id uuid not null references playlists (id) on delete cascade,
    position integer not null check (position > 0),
    track_id uuid not null references tracks (id),
    primary key (playlist_id,position),
    unique (playlist_id,track_id)
);
create index playlist_tracks_track on playlist_tracks (track_id);
