-- What comes with a mod from the official Mod DB besides its files: how often it was downloaded there, and what was said about it.

-- Part of "downloads", and kept apart so that the pages can say which ones these are.
alter table projects add column moddb_downloads bigint not null default 0;
alter table releases add column moddb_downloads bigint not null default 0;
alter table projects add column moddb_read_at timestamptz;  -- when the counts and the comments were last read there

-- As before, except that a trend is about the downloads from this site only.
create or replace function refresh_trends() returns void language sql as $$
  update projects p set trend = x.score from (
    select p.project_id, coalesce(sum(d.downloads), 0) / sqrt(p.downloads - p.moddb_downloads + 100.0) as score
    from projects p left join releases r using (project_id)
      left join download_daily d on d.release_id = r.release_id and d.day > current_date - 7
    where p.status = 'published' group by p.project_id) x
  where x.project_id = p.project_id and p.trend is distinct from x.score::real
$$;

-- A comment from there belongs to an account here only once somebody has shown that the account there is theirs. Until then it has a name and
-- the address of a profile. moddb_id stays when the comment is removed, so that it is not brought back.
alter table comments alter column user_id drop not null;
alter table comments add column moddb_id integer unique;
alter table comments add column moddb_user text check (moddb_user ~ '^[0-9a-f]{20}$');
alter table comments add column moddb_name text;
alter table comments add constraint comments_from_somebody check (user_id is not null or moddb_id is not null);
create index on comments (moddb_user) where moddb_user is not null;
create index on comments (parent_id) where parent_id is not null;

-- A question is a comment. Only a bug report says more: which version it is about.
alter table comments drop constraint comments_kind_check;
update comments set kind = 'comment' where kind = 'question';
alter table comments add constraint comments_kind_check check (kind in ('comment', 'bug'));
-- Crash logs are long.
alter table comments drop constraint comments_body_md_check;
alter table comments add constraint comments_body_md_check check (length(body_md) between 1 and 65000);

-- 'comments': the comments and the download counts.
alter table imports drop constraint imports_kind_check;
alter table imports add constraint imports_kind_check check (kind in ('mod', 'file', 'image', 'comments'));

-- A smaller copy of each picture, for lists. Where there is none, the picture itself is used.
alter table project_images add column small text;
alter table project_images add column small_tried_at timestamptz;
create index on project_images (image_id) where small is null;
create index on project_images (small) where small is not null;
create or replace function file_unused() returns trigger language plpgsql as $$
begin
  insert into file_removals (object_key) values (case tg_table_name when 'project_images' then 'images/' else '' end || old.object_key) on conflict do nothing;
  if tg_table_name = 'project_images' then
    if old.small is not null then insert into file_removals (object_key) values ('images/' || old.small) on conflict do nothing; end if;
  end if;
  return null;
end $$;

-- Comments from there that were removed here, or whose writer deleted their account. They are not imported again.
create table moddb_left_out (moddb_id integer primary key);
create function comment_left_out() returns trigger language plpgsql as $$
begin insert into moddb_left_out (moddb_id) values (old.moddb_id) on conflict do nothing; return null; end $$;
create trigger left_out after delete on comments for each row when (old.moddb_id is not null and old.hidden_at is not null) execute function comment_left_out();
