-- The official Mod DB has the mods, their versions, files, pictures and comments. They are read there regularly and shown here as they are there.
-- What only this site has is what their authors declare. Columns that nothing reads any more are dropped once no running version uses them.
set local lock_timeout = '5s';

alter table projects
  add column moddb_source_url text,                       -- the repository that is named there. While there is one, it is the one shown here
  add column moddb_author   text,                         -- the name that the mod's owner had there when it was last known to be theirs
  add column moddb_mark     text not null default '',     -- what the list there said of the mod when it was last read in full, as a checksum
  add column moddb_comments integer not null default -1,  -- how many comments it had there when they were last read
  add column moddb_missing  smallint not null default 0,  -- how many full lists in a row did not have it
  add column away           text check (away in ('gone', 'owner'));  -- why it is not shown: it is not there any more, or it is somebody else's there
create index on projects (moddb_read_at nulls first) where official_id is not null;
update projects set files_there = true where not files_there;
-- A mod is public, or not shown at all.
update projects set obsolete = true where status = 'archived';
update projects set status = 'published' where status in ('unlisted', 'archived');
update projects set locked_from = 'published' where locked_from in ('unlisted', 'archived');

-- The numbers of the version and of its file there.
alter table releases add column official_id integer, add column official_file integer;

-- A new version has the answers of the one before it until its author confirms or changes them: the version that they were given for.
alter table ai_disclosures add column carried_from text;
create index on ai_disclosures (release_id) where carried_from is not null;

-- Each of the regular questions to the Mod DB: when it was last asked, and how often in a row it went wrong.
create table moddb_reads (
  what     text primary key,
  asked_at timestamptz not null default now(),
  done_at  timestamptz,
  fails    integer not null default 0,
  problem  text not null default '',
  seen     jsonb not null default '{}'                    -- what the next answer is compared with
);

-- 'answers': a version of one's own mod whose answers have to be given or confirmed.
alter table notifications drop constraint notifications_kind_check;
alter table notifications add constraint notifications_kind_check check (kind in ('release', 'answers', 'comment', 'bug', 'reply'));
alter table notification_settings add column answers text not null default 'site' check (answers in ('off', 'site', 'email'));

-- A copy that was kept here goes once the version has its address on the Mod DB.
create trigger file_changed after update of object_key on release_files for each row when (old.object_key <> new.object_key and old.object_key !~ '^https:') execute function file_unused();

-- Files are not signed any more: they come from the Mod DB, and their checksum is shown.
do $$ begin execute replace(replace(pg_get_functiondef('make_public(bigint,project_status)'::regprocedure), ' and f.signature is not null', ''), 'no signed file', 'no file'); end $$;
