-- Changing a username or an email address.

-- A username that somebody gave up stays theirs for as long as they have an account. Nobody else can take it and be mistaken for them.
create table old_handles (
  handle  citext primary key,
  user_id bigint not null references users on delete cascade,
  leads   boolean not null default true,              -- the address with it leads to them, which also shows that the two are one person
  left_at timestamptz not null default now()
);
create index on old_handles (user_id);
alter table users add column renamed_at timestamptz;

-- A link that moves an account to another email address. Without an account it signs in, as before.
alter table email_links add column user_id bigint references users on delete cascade;
