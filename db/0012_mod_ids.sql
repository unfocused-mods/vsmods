-- The game loads a mod with any ID and tells them apart by their exact spelling, so PipeLeaf and combat-overhaul are IDs like any other.
-- "identifier" stays the key, in lower case: two mods whose IDs differ only in capitals would be a trap. "spelled" is how the mod itself
-- writes it, where that is different.
alter table mod_ids drop constraint mod_ids_identifier_check;
alter table mod_ids add constraint mod_ids_identifier_check check (identifier ~ '^[a-z0-9][a-z0-9._-]{0,63}$');
alter table mod_ids add column spelled text check (lower(spelled) = identifier);
alter table release_dependencies add column spelled text check (lower(spelled) = identifier);
