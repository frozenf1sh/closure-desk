-- 个人站删除文章草稿后应允许重用同名 slug，仅对未删除文章强制唯一约束。
alter table posts drop constraint if exists posts_slug_key;

create unique index if not exists posts_active_slug_key
    on posts (slug) where deleted_at is null;
