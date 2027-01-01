-- Programs that act for somebody: tokens people make themselves, apps they connect, and a repository's CI.

-- An app that somebody connected. Its tokens belong to it and go with it.
create table oauth_grants (
  grant_id    bigint generated always as identity primary key,
  user_id     bigint not null references users on delete cascade,
  project_id  bigint references projects on delete cascade,  -- the one mod it may change. Null: all of theirs
  client_id   text not null,
  client_name text not null,
  client_host text not null default '',              -- the site that the app showed to be its own. Empty: nothing but its word for its name
  scopes      text[] not null,
  resource    text not null default '',              -- '/mcp': its tokens work at that address and nowhere else
  created_at  timestamptz not null default now(),
  used_at     timestamptz
);
create index on oauth_grants (user_id);
create index on oauth_grants (project_id);

-- What an app gets new access tokens with: once with a code, and then with each refresh token once.
create table oauth_secrets (
  secret_hash  bytea primary key,
  grant_id     bigint not null references oauth_grants on delete cascade,
  kind         text not null check (kind in ('code', 'refresh')),
  redirect_uri text,
  challenge    text,
  expires_at   timestamptz not null,
  used_at      timestamptz                            -- kept for a while after: a second use means that somebody else has it too
);
create index on oauth_secrets (grant_id);
create index on oauth_secrets (expires_at);

-- No row was ever written to these two.
alter table trusted_publishers
  add column user_id    bigint not null references users on delete cascade,  -- who set it up. It publishes in their name, for as long as they may
  add column created_at timestamptz not null default now(),
  add column used_at    timestamptz;
create index on trusted_publishers (user_id);

alter table api_tokens drop constraint api_tokens_scopes_check;
alter table api_tokens
  add column kind         text not null default 'personal' check (kind in ('personal', 'oauth', 'ci')),
  add column grant_id     bigint references oauth_grants on delete cascade,
  add column publisher_id bigint references trusted_publishers on delete cascade,
  add column resource     text not null default '',
  add column built        jsonb,                      -- ci: the repository, commit and run that it was given to
  add column created_at   timestamptz not null default now();
create index on api_tokens (grant_id);
create index on api_tokens (publisher_id);
create index on api_tokens (project_id);
create index on api_tokens (expires_at);

-- Where a version was built, when a repository's CI published it.
alter table releases add column built jsonb;
