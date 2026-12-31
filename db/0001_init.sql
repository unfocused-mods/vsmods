-- The first schema. Postgres 16 or later. Explained in docs/database.md.

create extension if not exists pg_trgm;
create extension if not exists citext;

-- ---------------------------------------------------------------- site-wide rules, one row

create table site_settings (
  only_row              boolean primary key default true check (only_row),
  -- Off: closed source is a label people can filter on. On: make_public refuses new closed releases; what is already
  -- public stays up. Changing it needs no migration.
  require_public_source boolean not null default false
);
insert into site_settings default values;

-- ---------------------------------------------------------------- people and sign-in

create type user_role as enum ('user', 'moderator', 'admin');

create table users (
  user_id        bigint generated always as identity primary key,
  handle         citext not null unique check (handle ~ '^[A-Za-z0-9_-]{2,32}$'),
  display_name   text not null,
  email          citext unique,                      -- private; never in an API response
  email_verified timestamptz,
  role           user_role not null default 'user',
  bio            text not null default '' check (length(bio) <= 600),
  website        text not null default '' check (website = '' or website ~ '^https?://'),
  avatar         text not null default '',           -- a drawing's name
  created_at     timestamptz not null default now(),
  deleted_at     timestamptz                         -- anonymised, not removed, so releases keep an author
);

-- GitHub, Discord and so on. 'vintagestory' is proof that the person owns a game account.
create table user_identities (
  provider    text not null check (provider in ('github', 'gitlab', 'codeberg', 'discord', 'vintagestory')),
  subject     text not null,
  user_id     bigint not null references users on delete cascade,
  label       text not null default '',
  verified_at timestamptz not null default now(),
  primary key (provider, subject)
);
create index on user_identities (user_id);

create table passkeys (
  credential_id bytea primary key,
  user_id       bigint not null references users on delete cascade,
  public_key    bytea not null,
  sign_count    bigint not null default 0,
  transports    text[] not null default '{}',
  label         text not null default '',
  created_at    timestamptz not null default now(),
  last_used_at  timestamptz
);
create index on passkeys (user_id);

create table totp_factors (
  user_id       bigint primary key references users on delete cascade,
  secret_sealed bytea not null,                      -- encrypted with a key the database does not hold
  last_step     bigint not null default 0,           -- a code works once
  confirmed_at  timestamptz
);

create table recovery_codes (
  user_id   bigint not null references users on delete cascade,
  code_hash bytea not null,
  used_at   timestamptz,
  primary key (user_id, code_hash)
);

create table sessions (
  session_id    bigint generated always as identity unique,
  token_hash    bytea primary key,                   -- only the hash is stored
  label         text not null default '',            -- 'Edge on Windows'
  user_id       bigint not null references users on delete cascade,
  created_at    timestamptz not null default now(),
  expires_at    timestamptz not null,
  strong_until  timestamptz                          -- recent passkey or 2FA; publishing and token changes need it
);
create index on sessions (user_id);

-- A link sent by email: signs in, or proves an address. Used once.
create table email_links (
  token_hash bytea primary key,
  email      citext not null,
  next_path  text not null default '/',
  expires_at timestamptz not null,
  used_at    timestamptz,
  created_at timestamptz not null default now()
);
create index on email_links (email, created_at desc);

-- The random value a passkey signs. Used once.
create table passkey_challenges (
  challenge  text primary key,
  user_id    bigint references users on delete cascade,
  purpose    text not null check (purpose in ('register', 'sign_in')),
  expires_at timestamptz not null
);

-- ---------------------------------------------------------------- categories

create table categories (
  category_id text primary key check (category_id ~ '^[a-z0-9-]{2,40}$'),
  parent_id   text references categories,
  section     text not null,                         -- the heading it is listed under
  title       text not null,
  art         text not null default '',              -- the drawing shown for it
  position    smallint not null
);

-- ---------------------------------------------------------------- projects

create type project_kind   as enum ('mod', 'modpack', 'tool', 'other');
create type project_status as enum ('draft', 'published', 'unlisted', 'private', 'locked', 'archived');
create type mod_side       as enum ('client', 'server', 'both');
create type member_role    as enum ('maintainer', 'contributor');
-- in_package: nothing is compiled, so the download is the source. The scan confirms it (releases.compiled_code).
create type source_access  as enum ('closed', 'public', 'in_package');

create table projects (
  project_id      bigint generated always as identity primary key,
  kind            project_kind not null,
  owner_id        bigint not null references users,
  category_id     text references categories,        -- needed to be listed
  slug            citext not null unique check (slug ~ '^[a-z0-9][a-z0-9-]{1,62}$'),
  name            text not null check (length(name) between 2 and 80),
  summary         text not null default '' check (length(summary) <= 160),
  body            text not null default '' check (length(body) <= 400000),  -- as the author wrote it, never trusted
  body_format     text not null default 'markdown' check (body_format in ('markdown', 'html')),
  body_text       text not null default '',          -- the words alone, for search
  tags            text[] not null default '{}' check (cardinality(tags) <= 12),  -- names from the tags table
  obsolete        boolean not null default false,
  obsolete_note   text not null default '',
  status          project_status not null default 'draft',
  side            mod_side,
  licence_spdx    text,                              -- an SPDX id, or 'LicenseRef-...' for a custom text
  source_access   source_access,                     -- null only in a draft
  source_url      text,                              -- needed when source_access is 'public'
  source_checked_at timestamptz,                     -- last time the link answered without a sign-in
  issues_url      text,
  wiki_url        text,
  website_url     text,
  donate_url      text,
  video_url       text,
  comments_open   boolean not null default true,
  seeking_owner   boolean not null default false,
  downloads       bigint not null default 0,
  follows         integer not null default 0,
  comment_count   integer not null default 0,        -- comments that are not hidden
  trend           real not null default 0,           -- set by refresh_trends
  current_release bigint,                            -- newest release, a finished one if there is any
  game_lines      text[] not null default '{}',      -- '1.22': every line that a public release supports
  published_at    timestamptz,                       -- first release
  labels          bigint not null default 0,         -- see label_bits; kept by refresh_labels, never by hand
  official_id     integer unique,                    -- the numeric mod id on mods.vintagestory.at, once claimed
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now(),
  search          tsvector generated always as (
                    setweight(to_tsvector('simple', name), 'A') ||
                    setweight(to_tsvector('english', summary), 'B') ||
                    setweight(to_tsvector('english', left(body_text, 20000)), 'D')) stored,
  name_key        text generated always as (regexp_replace(lower(name), '[^[:alnum:]]+', '', 'g')) stored,
  -- 'is not null' matters: a check that comes out as null passes.
  constraint source_needs_link    check (source_access is distinct from 'public'
                                         or (source_url is not null and source_url ~ '^https://')),
  -- An answer is needed to publish, not a particular answer. A pack has no source of its own.
  constraint public_states_source check (status not in ('published', 'unlisted') or kind = 'modpack'
                                         or source_access is not null),
  -- A listed project has a release, and a release goes public only through make_public, with every answer given.
  constraint public_has_release   check (status not in ('published', 'unlisted') or current_release is not null),
  constraint public_needs_category check (status not in ('published', 'unlisted') or category_id is not null),
  constraint public_needs_licence check (status not in ('published', 'unlisted') or licence_spdx is not null)
);
create index projects_search  on projects using gin (search);
create index projects_name    on projects using gin (name gin_trgm_ops);
create index projects_key     on projects using gin (name_key gin_trgm_ops);
create index projects_tags    on projects using gin (tags);
create index projects_lines   on projects using gin (game_lines);
create index projects_owner   on projects (owner_id);
create index projects_category on projects (category_id) where status = 'published';
create index projects_recent  on projects (updated_at desc, project_id) where status = 'published';
create index projects_popular on projects (downloads desc, project_id) where status = 'published';
create index projects_packs   on projects (current_release) where kind = 'modpack';

create table project_slugs (                         -- old addresses keep working
  slug       citext primary key,
  project_id bigint not null references projects on delete cascade
);

-- People besides the owner.
create table project_members (
  project_id  bigint not null references projects on delete cascade,
  user_id     bigint not null references users on delete cascade,
  role        member_role not null,
  accepted_at timestamptz,                           -- null while the invitation is open
  primary key (project_id, user_id)
);
create index on project_members (user_id);

create table tags (
  tag_id bigint generated always as identity primary key,
  slug   citext not null unique,
  name   text not null,
  facet  text not null default 'topic'               -- topic, theme, technical: the filter's groups
);
create table project_images (
  image_id   bigint generated always as identity primary key,
  project_id bigint not null references projects on delete cascade,
  object_key text not null,
  caption    text not null default '',
  role       text not null default 'gallery' check (role in ('icon', 'card', 'gallery')),
  position   smallint not null default 0,
  width      integer not null,
  height     integer not null
);
create unique index one_card on project_images (project_id) where role = 'card';
create index on project_images (project_id, position);

-- A mod id belongs to one project here. Every id already used on the official Mod DB starts 'reserved', so nobody can
-- register a famous mod's id on this site and have the game fetch theirs instead.
create type mod_id_state as enum ('reserved', 'claimed', 'disputed');
create table mod_ids (
  identifier  text primary key check (identifier ~ '^[a-z0-9]{1,64}$'),
  state       mod_id_state not null,
  project_id  bigint references projects on delete restrict,
  official_id integer,
  claimed_at  timestamptz,
  constraint claimed_has_project check ((state = 'claimed') = (project_id is not null))
);
create index on mod_ids (project_id);

-- ---------------------------------------------------------------- releases

create table game_versions (
  version     text primary key,                      -- '1.22.8', '1.23.0-rc.1'
  version_key int[] not null unique,                 -- major, minor, patch, 4 dev / 8 pre / 12 rc / 15 finished, number
  api_id      integer generated always as identity unique,  -- the game reads it as a 32-bit number
  line        text generated always as (version_key[1] || '.' || version_key[2]) stored,  -- '1.22'
  stable      boolean not null
);

create type release_state as enum ('uploading', 'scanning', 'held', 'public', 'retracted', 'blocked');

create table releases (
  release_id   bigint generated always as identity primary key,
  project_id   bigint not null references projects on delete cascade,
  identifier   text references mod_ids,              -- null for tools, packs and other
  version      text not null,
  version_key  int[] not null,
  changelog_md text not null default '',
  state        release_state not null default 'uploading',
  retraction   text,                                 -- why, shown to anyone who has it installed
  source_ref   text,                                 -- the commit it was built from
  downloads    bigint not null default 0,
  compiled_code boolean,                             -- set by the scan: does the package hold a .dll
  -- What the mod, its page and its images hold. Null until answered, and a release cannot go public without an answer.
  sexual_content text[] check (sexual_content is null or sexual_content = '{none}' or (cardinality(sexual_content) > 0 and sexual_content <@ '{sexual,kink}')),
  published_by bigint references users,
  published_via text not null default 'web' check (published_via in ('web', 'token', 'oidc')),
  created_at   timestamptz not null default now(),
  public_at    timestamptz,
  constraint retraction_has_reason check (state not in ('retracted', 'blocked') or retraction is not null)
);
create unique index releases_version on releases (project_id, coalesce(identifier, ''), version_key);
create index on releases (identifier, version_key desc) where state = 'public';

alter table projects add constraint current_release_fk
  foreign key (current_release) references releases on delete set null;

-- A file somebody has sent but not published yet. Removed after a day.
create table uploads (
  upload_id  uuid primary key default gen_random_uuid(),
  user_id    bigint not null references users on delete cascade,
  kind       text not null check (kind in ('package', 'image')),
  file_name  text not null,
  object_key text not null,
  size_bytes bigint not null,
  sha256     bytea not null,
  info       jsonb not null,                         -- what the scan read from it
  created_at timestamptz not null default now()
);
create index on uploads (user_id, created_at);
create index on uploads (created_at);

create type platform as enum ('any', 'windows', 'linux', 'macos');
create table release_files (
  file_id     bigint generated always as identity primary key,
  release_id  bigint not null references releases on delete cascade,
  platform    platform not null default 'any',
  file_name   text not null check (file_name ~ '^[A-Za-z0-9][A-Za-z0-9._+-]{0,150}\.(zip|dll|cs)$'),
  object_key  text not null,                         -- files/<sha256>/<file_name>: immutable, never overwritten
  size_bytes  bigint not null check (size_bytes > 0),
  sha256      bytea not null check (length(sha256) = 32),
  signature   bytea,                                 -- the site's Ed25519 signature over id, version, platform, sha256
  unique (release_id, platform)
);
create index on release_files (sha256);

create table release_game_versions (
  release_id   bigint not null references releases on delete cascade,
  game_version text not null references game_versions,
  basis        text not null default 'author' check (basis in ('author', 'inferred', 'reported')),
  primary key (release_id, game_version)
);
create index on release_game_versions (game_version);

create type dependency_kind as enum ('required', 'optional', 'incompatible', 'recommended');
create table release_dependencies (
  release_id  bigint not null references releases on delete cascade,
  identifier  text not null,
  min_version text not null default '',
  kind        dependency_kind not null default 'required',
  primary key (release_id, identifier)
);
create index on release_dependencies (identifier);

-- A modpack is a project whose releases list exact releases. Only releases on this site, so every entry has a disclosure.
create table pack_entries (
  release_id  bigint not null references releases on delete cascade,
  identifier  text not null,
  entry_release bigint not null references releases,
  side        mod_side not null default 'both',
  optional    boolean not null default false,
  primary key (release_id, identifier)
);
create index on pack_entries (entry_release);
create table pack_configs (
  release_id bigint not null references releases on delete cascade,
  path       text not null check (path ~ '^[A-Za-z0-9][A-Za-z0-9 ._/-]*\.(json|yaml|yml|txt)$' and path !~ '\.\.'),
  body       text not null check (length(body) <= 262144),
  primary key (release_id, path)
);

-- ---------------------------------------------------------------- AI disclosure

create type ai_code_level as enum ('none', 'majority_human', 'majority_ai', 'entirely_ai');
create type ai_method     as enum ('none', 'generated', 'llm_tools');
create type ai_provider   as enum ('anthropic', 'openai', 'google', 'mistral', 'xai', 'other');

-- One per release, so history cannot be rewritten. A release without one cannot go public.
create table ai_disclosures (
  release_id     bigint primary key references releases on delete cascade,
  code           ai_code_level not null,             -- no default: the author has to choose
  providers      ai_provider[] not null default '{}',
  provider_other text not null default '',
  notes          text not null default '' check (length(notes) <= 1000),
  declared_by    bigint references users,
  declared_at    timestamptz not null default now(),
  corrected_by   bigint references users,            -- a moderator, after a report was upheld
  correction     text
);

-- Every question on the form except code, which has its own scale above. A question added here has to be answered from the
-- next release on.
create table ai_questions (
  category text not null check (category in ('imagery', 'topology', 'text', 'audio')),
  place    text not null,
  primary key (category, place)
);
insert into ai_questions values
  ('imagery', 'textures'), ('imagery', 'ui'), ('imagery', 'mod_page'), ('topology', 'models'),
  ('text', 'in_game'), ('text', 'mod_page'), ('text', 'translations'), ('audio', 'music'), ('audio', 'sound_effects');

-- One row for each question. "No AI" is an answer that the author gives, never what an empty form means.
create table ai_answers (
  release_id bigint not null references ai_disclosures on delete cascade,
  category   text not null,
  place      text not null,
  methods    ai_method[] not null,
  primary key (release_id, category, place),
  constraint known_question foreign key (category, place) references ai_questions,
  constraint one_clear_answer check (cardinality(methods) > 0 and array_position(methods, null) is null
                                     and ('none' <> all (methods) or methods = '{none}')),
  constraint text_has_no_tools check (category <> 'text' or 'llm_tools' <> all (methods))
);

-- ---------------------------------------------------------------- labels: AI, source and content, one bit an answer

-- A person's preferences are two masks, and the filter is one comparison. A new thing to filter on is a new bit.
create table label_bits (
  bit      smallint primary key check (bit between 0 and 62),
  category text not null,
  method   text not null default '',
  place    text not null default '',
  unique (category, method, place)
);
insert into label_bits (bit, category, method, place) values
  (1, 'code', 'majority_human', ''), (2, 'code', 'majority_ai', ''), (3, 'code', 'entirely_ai', ''),
  (8, 'imagery', 'generated', 'textures'), (9, 'imagery', 'generated', 'ui'), (10, 'imagery', 'generated', 'mod_page'),
  (11, 'imagery', 'llm_tools', 'textures'), (12, 'imagery', 'llm_tools', 'ui'), (13, 'imagery', 'llm_tools', 'mod_page'),
  (16, 'topology', 'generated', 'models'), (17, 'topology', 'llm_tools', 'models'),
  (20, 'text', 'generated', 'in_game'), (21, 'text', 'generated', 'mod_page'), (22, 'text', 'generated', 'translations'),
  (24, 'audio', 'generated', 'music'), (25, 'audio', 'generated', 'sound_effects'),
  (26, 'audio', 'llm_tools', 'music'), (27, 'audio', 'llm_tools', 'sound_effects'),
  (32, 'provider', 'anthropic', ''), (33, 'provider', 'openai', ''), (34, 'provider', 'google', ''),
  (35, 'provider', 'mistral', ''), (36, 'provider', 'xai', ''), (37, 'provider', 'other', ''),
  (41, 'source', 'closed', ''),
  (44, 'content', 'sexual', ''), (45, 'content', 'kink', '');

create function release_labels(r bigint) returns bigint language sql stable as $$
  select coalesce((
    select bit_or(1::bigint << b.bit) from label_bits b
    where (b.category = 'code' and b.method = (select d.code::text from ai_disclosures d where d.release_id = r))
       or (b.category = 'content' and b.method = any (select unnest(x.sexual_content) from releases x where x.release_id = r))
       or (b.category = 'provider' and b.method in
            (select unnest(d.providers)::text from ai_disclosures d where d.release_id = r))
       or exists (select 1 from ai_answers a where a.release_id = r and a.category = b.category
                    and b.method = any (a.methods::text[]) and a.place = b.place)), 0)
$$;

create function source_labels(k project_kind, s source_access) returns bigint language sql immutable as $$
  select case when k <> 'modpack' and s = 'closed' then 1::bigint << 41 else 0::bigint end
$$;

-- A pack carries every label of what it installs.
create function project_labels(p bigint) returns bigint language sql stable as $$
  select source_labels(pr.kind, pr.source_access)
       | release_labels(pr.current_release)
       | case when pr.kind <> 'modpack' then 0::bigint else coalesce((
           select bit_or(release_labels(e.entry_release) | source_labels(ep.kind, ep.source_access))
           from pack_entries e join releases er on er.release_id = e.entry_release
                               join projects ep on ep.project_id = er.project_id
           where e.release_id = pr.current_release), 0) end
  from projects pr where pr.project_id = p
$$;

-- The project, and every pack that has it. Also called after a moderator corrects a disclosure.
create function refresh_labels(p bigint) returns void language plpgsql as $$
begin
  update projects set labels = project_labels(p) where project_id = p;
  update projects pk set labels = project_labels(pk.project_id)
    where pk.kind = 'modpack' and exists (
      select 1 from pack_entries e join releases x on x.release_id = e.entry_release
      where e.release_id = pk.current_release and x.project_id = p);
end $$;

create function source_changed() returns trigger language plpgsql as $$
begin perform refresh_labels(new.project_id); return null; end $$;
create trigger source_changed after insert or update of source_access, kind on projects
  for each row execute function source_changed();

-- Called by the publish step in the same transaction. A release goes public only with every question answered.
-- visibility is for a project's first release; later ones leave it alone.
create function make_public(r bigint, visibility project_status default 'published') returns void language plpgsql as $$
declare d ai_disclosures; used boolean; p bigint; k project_kind; src source_access; compiled boolean; missing text;
begin
  if visibility not in ('published', 'unlisted', 'private') then raise exception 'not a visibility: %', visibility; end if;
  select rel.project_id, pr.kind, pr.source_access, rel.compiled_code into p, k, src, compiled
    from releases rel join projects pr using (project_id)
    where rel.release_id = r for update of rel;
  if p is null then raise exception 'no such release'; end if;
  select * into d from ai_disclosures where release_id = r;
  if not found then raise exception 'AI disclosure is missing'; end if;
  select string_agg(q.category || ': ' || q.place, ', ' order by q.category, q.place) into missing from ai_questions q
    where not exists (select 1 from ai_answers a where a.release_id = r and a.category = q.category and a.place = q.place);
  if missing is not null then raise exception 'AI questions without an answer: %', missing; end if;
  if (select sexual_content from releases where release_id = r) is null then raise exception 'sexual content has no answer'; end if;
  if k <> 'modpack' and src is null then raise exception 'source is missing: public, in the download or closed'; end if;
  used := d.code <> 'none' or exists (select 1 from ai_answers a where a.release_id = r and a.methods <> '{none}');
  if used and cardinality(d.providers) = 0 then raise exception 'name the AI providers used'; end if;
  if not used and cardinality(d.providers) > 0 then raise exception 'providers named, but no AI use'; end if;
  if 'other' = any (d.providers) and d.provider_other = '' then raise exception 'say which other provider'; end if;
  if src = 'in_package' and compiled is distinct from false
    then raise exception 'the package holds compiled code, so say whether its source is public'; end if;
  if k <> 'modpack' and src not in ('public', 'in_package') and (select require_public_source from site_settings)
    then raise exception 'this site needs public source'; end if;
  if exists (select 1 from pack_entries e join releases x on x.release_id = e.entry_release
             join projects y on y.project_id = x.project_id where e.release_id = r and y.kind = 'modpack')
    then raise exception 'a pack cannot hold another pack'; end if;
  if exists (select 1 from pack_entries e join releases x on x.release_id = e.entry_release
             where e.release_id = r and x.state <> 'public')
    then raise exception 'a pack can hold only public releases'; end if;
  if k <> 'modpack' and not exists (select 1 from release_files f where f.release_id = r and f.signature is not null)
    then raise exception 'no signed file'; end if;
  if k <> 'tool' and k <> 'other' and not exists (select 1 from release_game_versions g where g.release_id = r)
    then raise exception 'game versions are missing'; end if;
  if exists (select 1 from releases rel left join mod_ids m on m.identifier = rel.identifier
             where rel.release_id = r and rel.identifier is not null and m.project_id is distinct from p)
    then raise exception 'this mod id belongs to someone else'; end if;
  update releases set state = 'public', public_at = now() where release_id = r;
  update projects pr set updated_at = now(),
      status = case when pr.status = 'draft' then visibility else pr.status end, current_release = (
      select x.release_id from releases x where x.project_id = p and x.state = 'public'
      order by (x.version_key[4] = 15) desc, x.version_key desc limit 1),
    published_at = coalesce(pr.published_at, now()),
    game_lines = coalesce((select array_agg(distinct v.line) from releases x join release_game_versions g using (release_id)
      join game_versions v on v.version = g.game_version where x.project_id = p and x.state = 'public'), '{}')
    where pr.project_id = p;
  perform refresh_labels(p);
end $$;

-- ---------------------------------------------------------------- what a person wants to see

create table user_preferences (
  user_id        bigint primary key references users on delete cascade,
  hide_mask      bigint not null default (3::bigint << 44),  -- label_bits never shown in lists or search. Sexual content and kink to begin with
  warn_mask      bigint not null default 0,          -- shown with a label, asks before installing
  apply_in_game  boolean not null default true,
  game_line      text not null default '',           -- '' for any
  hide_obsolete  boolean not null default true,
  list_view      text not null default 'grid' check (list_view in ('list', 'grid')),
  body_layout    text not null default 'original' check (body_layout in ('original', 'plain')),
  notify_email   boolean not null default false,
  digest         text not null default 'weekly' check (digest in ('off', 'daily', 'weekly')),
  notify         jsonb not null default '{}'         -- {"release:site": true, ...}, where it differs from the default
);
create table user_blocks (
  user_id bigint not null references users on delete cascade,
  kind    text not null check (kind in ('project', 'author', 'tag', 'commenter')),
  ref_id  bigint not null,
  primary key (user_id, kind, ref_id)
);
create table follows (
  user_id    bigint not null references users on delete cascade,
  project_id bigint not null references projects on delete cascade,
  notify     boolean not null default true,
  primary key (user_id, project_id)
);
create index on follows (project_id);
create table saved_searches (
  search_id  bigint generated always as identity primary key,
  user_id    bigint not null references users on delete cascade,
  name       text not null check (length(name) between 1 and 80),
  path       text not null check (path ~ '^/' and length(path) <= 2000),
  notify     boolean not null default false,
  created_at timestamptz not null default now(),
  unique (user_id, path)
);

-- ---------------------------------------------------------------- publishing without a browser

create table api_tokens (
  token_id    bigint generated always as identity primary key,
  user_id     bigint not null references users on delete cascade,
  project_id  bigint references projects on delete cascade,  -- null: every project of theirs
  label       text not null,
  token_hash  bytea not null unique,
  scopes      text[] not null check (scopes <@ array['read', 'release:write', 'project:write', 'comment:write']),
  expires_at  timestamptz not null,
  last_used_at timestamptz,
  revoked_at  timestamptz
);
create index on api_tokens (user_id);

-- A repository's CI may publish this project with no stored secret.
create table trusted_publishers (
  publisher_id bigint generated always as identity primary key,
  project_id   bigint not null references projects on delete cascade,
  issuer       text not null check (issuer ~ '^https://'),
  repository   text not null,
  repository_owner_id text not null,                 -- the number, so a deleted and re-registered name cannot publish
  workflow     text not null,
  environment  text not null default '',
  unique (project_id, issuer, repository, workflow, environment)
);

-- ---------------------------------------------------------------- safety

create table scans (
  scan_id     bigint generated always as identity primary key,
  release_id  bigint not null references releases on delete cascade,
  scanner     text not null,
  verdict     text not null check (verdict in ('pass', 'review', 'fail', 'error')),
  finished_at timestamptz not null default now()
);
create index on scans (release_id);

-- What the code can do, read from its IL: shown on the page, and compared with what the author declared.
create table release_capabilities (
  release_id bigint not null references releases on delete cascade,
  capability text not null check (capability in ('network', 'process', 'native_code', 'dynamic_assembly',
               'files_outside_game', 'engine_patches', 'obfuscated', 'downloads_code')),
  declared   boolean not null default false,
  found      boolean not null default false,
  detail     jsonb not null default '{}',            -- hosts, method names
  primary key (release_id, capability)
);

create table advisories (                            -- feeds the block list the game reads
  advisory_id   bigint generated always as identity primary key,
  identifier    text not null,
  version_range text not null,
  severity      text not null check (severity in ('low', 'moderate', 'high', 'malicious')),
  title         text not null,
  body_md       text not null default '',
  blocks_loading boolean not null default false,
  published_at  timestamptz
);
create index on advisories (identifier);

-- ---------------------------------------------------------------- talking, reporting, moderating

create table comments (
  comment_id bigint generated always as identity primary key,
  project_id bigint not null references projects on delete cascade,
  parent_id  bigint references comments on delete cascade,
  kind       text not null default 'comment' check (kind in ('comment', 'question', 'bug')),
  about      text not null default '',               -- mod and game version, on a bug report
  user_id    bigint not null references users,
  body_md    text not null check (length(body_md) between 1 and 10000),
  created_at timestamptz not null default now(),
  edited_at  timestamptz,
  hidden_at  timestamptz
);
create index on comments (project_id, created_at desc);

create table reports (
  report_id   bigint generated always as identity primary key,
  reporter_id bigint not null references users,
  subject     text not null check (subject in ('project', 'release', 'comment', 'user')),
  subject_id  bigint not null,
  category    text not null check (category in ('malicious', 'ai_disclosure_wrong', 'copyright', 'source_mismatch',
                'harassment', 'spam', 'other')),
  body        text not null check (length(body) >= 20),   -- evidence, not a vote
  state       text not null default 'open' check (state in ('open', 'upheld', 'dismissed')),
  resolution  text,
  resolved_by bigint references users,
  created_at  timestamptz not null default now(),
  resolved_at timestamptz
);
create unique index one_open_report on reports (reporter_id, subject, subject_id, category) where state = 'open';
create index on reports (state, created_at);

create table audit_log (                             -- append only: the application's role has insert and select
  entry_id   bigint generated always as identity primary key,
  actor_id   bigint references users,
  via        text not null,                          -- session, token:<id>, oidc:<repository>, system
  action     text not null,
  subject    text not null,
  subject_id bigint,
  detail     jsonb not null default '{}',
  created_at timestamptz not null default now()
);
create index on audit_log (subject, subject_id, created_at desc);

create table notifications (
  notification_id bigint generated always as identity primary key,
  user_id    bigint not null references users on delete cascade,
  kind       text not null,
  payload    jsonb not null,
  created_at timestamptz not null default now(),
  read_at    timestamptz
);
create index on notifications (user_id, created_at desc) where read_at is null;

create table webhooks (
  webhook_id    bigint generated always as identity primary key,
  project_id    bigint not null references projects on delete cascade,
  url           text not null check (url ~ '^https://'),
  secret_sealed bytea not null,
  events        text[] not null
);

-- ---------------------------------------------------------------- counting downloads

create table download_daily (                        -- written in batches from a queue, never per download
  day        date not null,
  release_id bigint not null references releases on delete cascade,
  source     text not null check (source in ('web', 'game', 'server', 'pack', 'api')),
  downloads  integer not null,
  primary key (day, release_id, source)
) partition by range (day);
create table download_daily_2026 partition of download_daily for values from ('2026-01-01') to ('2027-01-01');
create table download_daily_2027 partition of download_daily for values from ('2027-01-01') to ('2028-01-01');
create table download_daily_later partition of download_daily default;

-- Downloads in the last week against what a mod of its size gets anyway. Run hourly.
create function refresh_trends() returns void language sql as $$
  update projects p set trend = x.score from (
    select p.project_id, coalesce(sum(d.downloads), 0) / sqrt(p.downloads + 100.0) as score
    from projects p left join releases r using (project_id)
      left join download_daily d on d.release_id = r.release_id and d.day > current_date - 7
    where p.status = 'published' group by p.project_id) x
  where x.project_id = p.project_id and p.trend is distinct from x.score::real
$$;
