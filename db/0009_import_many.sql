-- Importing many mods at once, and answering the required questions afterwards.

-- 'mod': the page there. It is read in the background, and its files and images then become rows of their own.
alter table imports drop constraint imports_kind_check;
alter table imports add constraint imports_kind_check check (kind in ('mod', 'file', 'image'));

-- A version without answers waits as 'held' in a mod that is a 'draft'. Only the people of the mod can open either of them.
-- make_public is still the only way out, and it refuses a version with an answer missing.
create index releases_held on releases (project_id) where state = 'held';
create index projects_draft on projects (owner_id) where status = 'draft';
