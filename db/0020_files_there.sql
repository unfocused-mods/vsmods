-- A mod from the official Mod DB can leave its files there. Each is still read here once: its checks, its checksum and its signature are the same as for any other.
-- The object_key of such a file is its address there, as it always was for a picture that is somewhere else.
alter table projects add column files_there boolean not null default false;

drop trigger file_unused on release_files;
create trigger file_unused after delete on release_files for each row when (old.object_key !~ '^https:') execute function file_unused();
-- The copy here goes when its version uses the one there instead.
create trigger file_moved after update of object_key on release_files for each row when (old.object_key !~ '^https:' and old.object_key is distinct from new.object_key) execute function file_unused();
