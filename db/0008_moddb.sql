-- Coming over from the official Mod DB.

-- The usernames in use there, as checksums of the name in lower case. Read only when that site does not answer: a name that is
-- taken there can be had here by the person who holds it, and by nobody else. src/moddb.ts
create table official_names (name_hash bytea primary key check (length(name_hash) = 32));

-- 'moddb': an account there, proved by a code in its bio. The subject is the profile's address, which stays when the name changes.
alter table user_identities drop constraint user_identities_provider_check;
alter table user_identities add constraint user_identities_provider_check check (provider in ('github', 'gitlab', 'codeberg', 'discord', 'vintagestory', 'moddb'));
alter table user_identities add column number integer;  -- the account's number there, by which its mods are listed
create unique index one_moddb_account on user_identities (user_id) where provider = 'moddb';

-- Pages there have a number of their own, which is not the mod's.
alter table projects add column official_page integer;

-- What is being copied from there, one row for each file and image. Removed after a while: src/housekeeping.ts
create table imports (
  import_id   bigint generated always as identity primary key,
  project_id  bigint not null references projects on delete cascade,
  user_id     bigint not null references users on delete cascade,
  kind        text not null check (kind in ('file', 'image')),
  position    integer not null,
  url         text not null,
  file_name   text not null,
  detail      jsonb not null default '{}',           -- of a file: mod id, version, game versions, changelog, date, visibility and the declaration
  state       text not null default 'waiting' check (state in ('waiting', 'done', 'failed')),
  problem     text not null default '',
  tries       integer not null default 0,
  started_at  timestamptz,
  created_at  timestamptz not null default now()
);
create index on imports (project_id, kind, position);
create index on imports (user_id);
create index on imports (created_at);
