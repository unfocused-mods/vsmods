-- What was for uploads, for writing comments and for publishing from elsewhere, and that no running version reads any more.
-- Two tables and a column are still mentioned by the version that runs while this is applied. They are emptied here and go next.
set local lock_timeout = '5s';

drop table webhooks;
delete from project_transfers;
delete from trusted_publishers;

delete from notifications where kind in ('comment', 'bug', 'reply');
alter table notifications drop constraint notifications_kind_check;
alter table notifications add constraint notifications_kind_check check (kind in ('release', 'answers')), drop column payload;
alter table notification_settings drop column comment, drop column bug, drop column reply;  -- and the index over them
create index on notification_settings (mailed_at nulls first) where 'email' in (release, answers);

drop function refresh_trends();  -- a trend is the Mod DB's number now
alter table projects drop column moddb_downloads, drop column moddb_seen, drop column moddb_differs, drop column comments_open;
alter table releases drop column moddb_downloads, drop column moddb_seen, drop column built, drop column published_via;
alter table release_files drop column signature;
