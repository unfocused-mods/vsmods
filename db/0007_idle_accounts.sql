-- Accounts that nobody signs in to are deleted after three years, a month after an email about it: src/auth/idle.ts
alter table users add column signed_in_at timestamptz not null default now();
alter table users add column idle_warned_at timestamptz;
create index on users (signed_in_at) where deleted_at is null;
