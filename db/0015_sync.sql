-- A mod that came from the official Mod DB is read there again when its author asks. What they changed here stays, so what was there
-- the last time is remembered: a value that is still the same here can follow, and another one is the author's own.
set local lock_timeout = '5s';

alter table projects add column moddb_seen jsonb;              -- {"fields": {"name": checksum, ...}, "versions": [their numbers], "images": [addresses], "card": address of the thumbnail}
alter table projects add column moddb_differs jsonb not null default '{}';  -- changed in both places: {"name": {"mark": checksum of what is there, "there": "Its name"}, "games:1.4.2": ...}
alter table releases add column moddb_seen jsonb;              -- {"games": checksum, "log": checksum}
-- Where an image came from. Of those that are here already it is not known for certain, so they count as the author's own.
alter table project_images add column moddb_url text;

alter table imports drop constraint imports_kind_check;
alter table imports add constraint imports_kind_check check (kind in ('mod', 'file', 'image', 'comments', 'sync'));
