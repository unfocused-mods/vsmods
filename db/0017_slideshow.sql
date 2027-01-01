-- A thumbnail that is only for lists. The Mod DB never has its thumbnails among the pictures of a mod, so those copied from there are not either.
alter table project_images add column hidden boolean not null default false;  -- not among the pictures on the page of the mod
comment on column project_images.hidden is 'Only the thumbnail can be: whatever stops being it is shown again.';
update project_images set hidden = true where role = 'card' and position = 0 and moddb_url is not null;
