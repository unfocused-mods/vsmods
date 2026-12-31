-- Deleting accounts, clearing stored files that nothing uses, and a log of what moderators do.

-- The id of a mod that was deleted. It stays closed: nobody can publish under it again.
alter type mod_id_state add value if not exists 'retired';

-- Files to remove from storage. Written in the transaction that removes the last mention of them, so none is forgotten when storage does not answer.
create table file_removals (
  object_key text primary key,
  since      timestamptz not null default now()
);
create function file_unused() returns trigger language plpgsql as $$
begin
  insert into file_removals (object_key) values (case tg_table_name when 'project_images' then 'images/' else '' end || old.object_key) on conflict do nothing;
  return null;
end $$;
create trigger file_unused after delete on project_images for each row when (old.object_key !~ '^https:') execute function file_unused();
create trigger file_unused after delete on release_files  for each row execute function file_unused();
create trigger file_unused after delete on uploads        for each row execute function file_unused();
create index on project_images (object_key);
create index on release_files (object_key);

-- What moderators do to mods, versions, disclosures and accounts is logged by the database, so also when it is done by hand.
create function log_moderation() returns trigger language plpgsql as $$
begin
  if tg_op = 'DELETE' then
    insert into audit_log (via, action, subject, subject_id, detail) values ('database', 'project.delete', 'project', old.project_id, jsonb_build_object('slug', old.slug::text));
  elsif tg_table_name = 'users' then
    insert into audit_log (via, action, subject, subject_id, detail)
      values ('database', case when new.role is distinct from old.role then 'user.role' when new.deleted_at is null then 'user.reopen' else 'user.close' end, 'user', new.user_id,
              case when new.role is distinct from old.role then jsonb_build_object('from', old.role::text, 'to', new.role::text) else '{}' end);
  elsif tg_table_name = 'projects' then
    insert into audit_log (via, action, subject, subject_id) values ('database', case new.status::text when 'locked' then 'project.lock' else 'project.unlock' end, 'project', new.project_id);
  elsif tg_table_name = 'releases' then
    insert into audit_log (via, action, subject, subject_id, detail)
      values ('database', case new.state::text when 'blocked' then 'release.block' else 'release.unblock' end, 'release', new.release_id, jsonb_build_object('why', new.retraction));
  else
    insert into audit_log (actor_id, via, action, subject, subject_id, detail)
      values (new.corrected_by, 'database', 'disclosure.correct', 'release', new.release_id, jsonb_build_object('why', new.correction));
  end if;
  return null;
end $$;
create trigger log_moderation after update of status on projects for each row
  when (old.status is distinct from new.status and (old.status = 'locked' or new.status = 'locked')) execute function log_moderation();
create trigger log_removal after delete on projects for each row execute function log_moderation();
-- Somebody deleting their own account changes the username too, and is logged by the site.
create trigger log_moderation after update of deleted_at, role on users for each row
  when (old.handle = new.handle and (old.role is distinct from new.role or (old.deleted_at is null) <> (new.deleted_at is null))) execute function log_moderation();
create trigger log_moderation after update of state on releases for each row
  when (old.state is distinct from new.state and (old.state = 'blocked' or new.state = 'blocked')) execute function log_moderation();
create trigger log_moderation after update of correction on ai_disclosures for each row
  when (old.correction is distinct from new.correction) execute function log_moderation();

-- For the limits on how long things are kept: src/housekeeping.ts
create index on comments (hidden_at) where hidden_at is not null;
create index on audit_log (created_at);
create index on audit_log (actor_id);
create index on comments (user_id);

-- An uploaded avatar: users.avatar is its key below images/, or the name of one of the site's drawings.
create function avatar_unused() returns trigger language plpgsql as $$
begin
  insert into file_removals (object_key) values ('images/' || old.avatar) on conflict do nothing;
  return null;
end $$;
create trigger avatar_unused after update of avatar on users for each row
  when (old.avatar like 'avatars/%' and old.avatar is distinct from new.avatar) execute function avatar_unused();
