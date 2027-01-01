-- Invitations to the team of a mod, and offers to hand a mod over. Both wait for an answer, and both end by themselves (KEEP.invitation in src/policy.ts).
set local lock_timeout = '5s';

-- accepted_at is null until the answer. Who said no keeps the row for a while: they are not asked again in that time.
-- A contributor is asked before they become a maintainer, because a maintainer gets the mod when its owner deletes their account.
alter table project_members add column asked_at timestamptz not null default now();
alter table project_members add column declined_at timestamptz;
alter table project_members add column asked_role member_role;

create table project_transfers (
  project_id  bigint not null references projects on delete cascade,
  user_id     bigint not null references users on delete cascade,  -- who it is offered to. The offer comes from whoever owns the mod
  stays       member_role,                                         -- what its owner is afterwards. Null: not on the team
  asked_at    timestamptz not null default now(),
  declined_at timestamptz,
  primary key (project_id, user_id)
);
create unique index project_transfers_open on project_transfers (project_id) where declined_at is null;  -- to one person at a time
create index on project_transfers (user_id);

-- Who had a mod before: a decision about it stays with whoever had it then.
create index audit_transfers on audit_log (subject_id, entry_id) where action = 'project.transfer';
