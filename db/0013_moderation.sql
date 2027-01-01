-- Reports that readers send, and what moderators do about them on the site.
-- The indexes come first: once the tables are changed, nobody can read them until all of this is done.
set local lock_timeout = '5s';
create index audit_moderation on audit_log (entry_id desc) where action ~ '^(project\.((un)?lock|delete)|release\.(un)?block|disclosure\.(correct|release)|source\.|comment\.|user\.(close|reopen|role|reset)|report\.)';
create index on reports (subject, subject_id);
create index on reports (reporter_id);

alter table reports drop constraint reports_category_check;
alter table reports add constraint reports_category_check check (category in ('malicious', 'ai_disclosure_wrong', 'source_mismatch', 'sexual',
  'copyright', 'impersonation', 'harassment', 'spam', 'other'));
alter table reports add column told_at timestamptz;      -- when the operator was sent an email that it is there

-- What it takes to undo a decision, and what the one it was made about is shown.
alter table projects add column lock_reason text;
alter table projects add column locked_from project_status;        -- its visibility before, and after it is unlocked
alter table projects add column source_correction text;            -- a moderator set the source and the licence: they stay as they are
alter table releases add column own_retraction text;               -- the author had retracted it before it was blocked
alter table comments add column removal text;                      -- a moderator removed it. Null: its writer or the mod's author did
alter table users add column closure text;                         -- a moderator closed the account. Null with deleted_at: its owner deleted it
update users set closure = 'Closed before the site kept reasons.' where deleted_at is not null and email is not null;

-- The site says who acts and why for as long as the transaction lasts. By hand in the database, there is nobody to name.
create or replace function log_moderation() returns trigger language plpgsql as $$
declare
  actor bigint := nullif(current_setting('vsmods.actor', true), '')::bigint;
  said  jsonb  := coalesce(nullif(current_setting('vsmods.detail', true), '')::jsonb, '{}');
  way   text   := case when actor is null then 'database' else 'session' end;
begin
  if tg_op = 'DELETE' then
    insert into audit_log (actor_id, via, action, subject, subject_id, detail) values (actor, way, 'project.delete', 'project', old.project_id, jsonb_build_object('slug', old.slug::text) || said);
  elsif tg_table_name = 'users' then
    insert into audit_log (actor_id, via, action, subject, subject_id, detail)
      values (actor, way, case when new.role is distinct from old.role then 'user.role' when new.deleted_at is null then 'user.reopen' else 'user.close' end, 'user', new.user_id,
              case when new.role is distinct from old.role then jsonb_build_object('from', old.role::text, 'to', new.role::text) else '{}' end || said);
  elsif tg_table_name = 'projects' then
    insert into audit_log (actor_id, via, action, subject, subject_id, detail) values (actor, way, case new.status::text when 'locked' then 'project.lock' else 'project.unlock' end, 'project', new.project_id, said);
  elsif tg_table_name = 'releases' then
    insert into audit_log (actor_id, via, action, subject, subject_id, detail)
      values (actor, way, case new.state::text when 'blocked' then 'release.block' else 'release.unblock' end, 'release', new.release_id, case when new.state = 'blocked' then jsonb_build_object('why', new.retraction) else '{}' end || said);
  else
    insert into audit_log (actor_id, via, action, subject, subject_id, detail)
      values (coalesce(actor, new.corrected_by), way, case when new.correction is null then 'disclosure.release' else 'disclosure.correct' end, 'release', new.release_id, jsonb_build_object('why', new.correction) || said);
  end if;
  return null;
end $$;
