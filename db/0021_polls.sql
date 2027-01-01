-- Questions to everybody, with or without an account. The questions and answers themselves are in src/polls.ts.
-- One answer for each IP address, as a hash that needs this site's key and is another one in every poll. When a poll is closed, something random takes its place.
create table poll_votes (
  poll     text not null,
  voter    bytea not null,
  choice   text not null,
  voted_at timestamptz not null default now(),
  primary key (poll, voter)
);
create index on poll_votes (poll, choice);
