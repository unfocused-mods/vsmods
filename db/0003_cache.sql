-- Things kept for a short while and shared by every copy of the site: answers from the official site, and counts of recent attempts.
-- Not logged: losing it in a crash costs nothing.
create unlogged table cache (
  key   text primary key,
  value jsonb not null,
  until timestamptz not null
);
create index on cache (until);
