-- What somebody is told: new versions of mods they follow, comments and bug reports on their mods, replies.
-- One unread row for each kind, mod and thread, which grows. Names and texts are read when they are shown, so what was removed since is not shown.
set local lock_timeout = '5s';

alter table notifications alter column payload set default '{}';  -- not used. Dropped once no running version reads it
alter table notifications
  add column project_id bigint not null references projects on delete cascade,
  add column thread_id  bigint references comments on delete cascade,      -- of a reply: the comment that the thread began with
  add column refs       bigint[] not null,                                 -- releases or comments, the newest last
  add column updated_at timestamptz not null default now(),
  add column mailed     bigint[] not null default '{}',                    -- those of refs that an email has named
  add constraint notifications_kind_check check (kind in ('release', 'comment', 'bug', 'reply')),
  add constraint notifications_refs_check check (cardinality(refs) between 1 and 100);
create unique index notifications_unread on notifications (user_id, kind, project_id, coalesce(thread_id, 0)) where read_at is null;
create index on notifications (user_id, updated_at desc);
create index on notifications (project_id);
create index on notifications (thread_id) where thread_id is not null;
drop index notifications_user_id_created_at_idx;

-- Apart from user_preferences: a row there says that somebody has chosen how the site looks.
create table notification_settings (
  user_id   bigint primary key references users on delete cascade,
  release   text not null default 'site' check (release in ('off', 'site', 'email')),
  comment   text not null default 'site' check (comment in ('off', 'site', 'email')),
  bug       text not null default 'site' check (bug in ('off', 'site', 'email')),
  reply     text not null default 'site' check (reply in ('off', 'site', 'email')),
  often     text not null default 'day' check (often in ('day', 'week')),
  stop_key  uuid not null default gen_random_uuid() unique,                -- in the link that stops the emails without signing in
  mailed_at timestamptz
);
create index on notification_settings (mailed_at nulls first) where 'email' in (release, comment, bug, reply);

-- When its followers were told. Those from before today are not announced.
alter table releases add column announced_at timestamptz;
update releases set announced_at = coalesce(public_at, created_at) where state <> 'held';
create index on releases (project_id) where announced_at is null and state = 'public';
