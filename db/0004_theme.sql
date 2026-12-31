-- Light, dark, or whatever the reader's system is set to.
alter table user_preferences add column theme text not null default 'system' check (theme in ('system', 'light', 'dark'));
