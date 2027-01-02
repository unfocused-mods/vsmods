-- A repository on GitHub by its number: one that is deleted and made again under the same name is another one. Filled by the first run.
alter table trusted_publishers add column repository_id text;

-- The answer to a refresh token, for an app that asks twice because it did not get it. Encrypted, and emptied within the hour.
alter table oauth_secrets add column answer bytea;
