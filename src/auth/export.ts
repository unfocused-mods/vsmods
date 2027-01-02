// Everything held about one account, for its owner. Keys, codes and tokens are left out, and so are the hashes of them.
import { CLOSED, CODE_RULES, METHODS, PLACE_RULES, SEXUAL_RULES, type Label } from '../catalogue/ai.ts';
import type { Prefs } from '../prefs.ts';
import type { Services } from '../services.ts';

const LABELS: Label[] = [...CODE_RULES, ...PLACE_RULES, CLOSED, ...SEXUAL_RULES];
const say = (r: Label): string => (r.group === 'code' ? `Code: ${r.title}` : r.group === 'content' ? `Sexual content: ${r.title}` : r.method ? `${r.title}: ${METHODS.find(([m]) => m === r.method)![1]}` : r.title);
const named = (mask: bigint): string[] => LABELS.filter((r) => mask & r.bit).map(say);

export async function exportAccount(s: Services, user: number, prefs: Prefs): Promise<Record<string, unknown>> {
  const { db, config } = s, all = (sql: string, more: unknown[] = []) => db.all(sql, [user, ...more]), one = (sql: string, more: unknown[] = []) => db.one(sql, [user, ...more]);
  const version = `r.version, p.slug::text as mod`;
  return {
    site: config.origin, made_at: new Date(),
    account: await one(`select user_id as number, handle::text as username, display_name as name, email::text as email, email_verified as email_confirmed_at, bio as about, website, avatar, case when avatar like 'avatars/%' then $2 || '/images/' || avatar end as avatar_url, role::text as role, created_at, signed_in_at as last_sign_in_at, renamed_at as username_changed_at, (select jsonb_agg(jsonb_build_object('username', o.handle::text, 'until', o.left_at, 'leads_to_your_page', o.leads) order by o.left_at) from old_handles o where o.user_id = users.user_id) as earlier_usernames from users where user_id = $1`, [config.origin]),
    sign_in: {
      passkeys: await all('select label, created_at, last_used_at from passkeys where user_id = $1 order by created_at'),
      authenticator_app: await one('select confirmed_at as turned_on_at from totp_factors where user_id = $1') ?? null,
      recovery_codes_left: (await one('select count(*)::int as n from recovery_codes where user_id = $1 and used_at is null'))!.n,
      sessions: await all('select label, created_at, expires_at from sessions where user_id = $1 order by created_at'),
      links_sent: await all('select l.email::text, l.created_at as sent_at, l.expires_at, l.used_at from email_links l join users u on case when l.user_id is null then u.email = l.email else u.user_id = l.user_id end where u.user_id = $1 order by l.created_at'),
      copied_from_mod_db: await all('select p.slug::text as mod, i.file_name, i.url, i.state, i.created_at from imports i join projects p using (project_id) where i.user_id = $1 order by i.import_id'),
      other_accounts: await all('select provider, subject, label, verified_at from user_identities where user_id = $1 order by verified_at'),
      tokens: await all("select t.label as name, t.scopes as permissions, p.slug::text as only_mod, t.created_at, t.expires_at, t.last_used_at from api_tokens t left join projects p using (project_id) where t.user_id = $1 and t.kind = 'personal' order by t.token_id"),
      apps: await all('select g.client_name as name, g.client_host as site, g.client_id as app, g.scopes as permissions, p.slug::text as only_mod, g.created_at as connected_at, g.used_at as last_used_at from oauth_grants g left join projects p using (project_id) where g.user_id = $1 order by g.grant_id'),
      github_workflows: await all('select p.slug::text as mod, t.repository, t.repository_id as repository_number, t.workflow, nullif(t.environment, \'\') as environment, t.created_at as added_at, t.used_at as last_used_at from trusted_publishers t join projects p using (project_id) where t.user_id = $1 order by t.publisher_id'),
    },
    preferences: {
      hide: named(prefs.hide), warn: named(prefs.warn), game_version: prefs.line || null, hide_obsolete: prefs.hideObsolete, lists: prefs.view, descriptions: prefs.layout, theme: prefs.theme, hidden_tags: prefs.tags,
      hidden_authors: await db.all('select handle::text as username, display_name as name from users where user_id = any ($1::bigint[]) order by 1', [prefs.authors]),
      hidden_commenters: await db.all('select handle::text as username, display_name as name from users where user_id = any ($1::bigint[]) order by 1', [prefs.commenters]),
      notifications: await one('select release as new_versions, comment as comments, bug as bug_reports, reply as replies, often as emails, mailed_at as last_email_at from notification_settings where user_id = $1') ?? null,
    },
    following: await all('select p.slug::text as mod, p.name, f.notify from follows f join projects p using (project_id) where f.user_id = $1 order by 1'),
    saved_searches: await all('select name, path, notify, created_at from saved_searches where user_id = $1 order by created_at'),
    mods: await all(`select p.slug::text as mod, p.kind::text as kind, p.name, p.summary, p.body as description, p.body_format as description_format, p.category_id as category, p.tags, p.status::text as visibility, p.lock_reason as locked_because, p.source_correction, p.side::text as side, p.licence_spdx as licence,
        p.source_access::text as source, p.source_url, p.issues_url, p.wiki_url, p.website_url, p.donate_url, p.video_url, p.obsolete, p.obsolete_note, p.comments_open, p.downloads, p.moddb_downloads as downloads_from_mod_db, p.follows as followers, p.created_at, p.published_at, p.updated_at,
        array(select coalesce(m.spelled, m.identifier) from mod_ids m where m.project_id = p.project_id order by 1) as mod_ids,
        (select jsonb_agg(jsonb_build_object('username', u.handle::text, 'role', m.role::text, 'asked_to_be', m.asked_role::text, 'invited_at', m.asked_at, 'accepted_at', m.accepted_at, 'declined_at', m.declined_at) order by m.asked_at) from project_members m join users u using (user_id) where m.project_id = p.project_id) as team,
        array(select case when i.object_key like 'https:%' then i.object_key else $2 || '/images/' || i.object_key end from project_images i where i.project_id = p.project_id order by i.position, i.image_id) as images
      from projects p where p.owner_id = $1 order by p.project_id`, [config.origin]),
    member_of: await all('select p.slug::text as mod, m.role::text as role, m.asked_role::text as asked_to_be, m.asked_at as invited_at, m.accepted_at, m.declined_at from project_members m join projects p using (project_id) where m.user_id = $1 order by 1'),
    ownership_offers: await all('select p.slug::text as mod, case when x.user_id = $1 then \'to you\' else \'from you\' end as offered, x.stays::text as role_of_owner_afterwards, x.asked_at as offered_at, x.declined_at from project_transfers x join projects p using (project_id) where x.user_id = $1 or p.owner_id = $1 order by 4'),
    versions: await all(`select ${version}, (select coalesce(m.spelled, m.identifier) from mod_ids m where m.identifier = r.identifier) as mod_id, r.state::text as state, r.retraction, r.changelog_md as changelog, r.created_at, r.public_at, r.downloads, r.moddb_downloads as downloads_from_mod_db, r.sexual_content, r.programs as executable_files, nullif(r.program_reason, '') as executable_files_reason, r.published_by = $1 as published_by_you, r.built as built_on_github, d.declared_by = $1 as declared_by_you,
        d.code::text as ai_code, d.providers::text[] as ai_providers, nullif(d.provider_other, '') as ai_other_provider, nullif(d.notes, '') as ai_notes, d.correction as ai_correction, d.declared_at, d.changed_at,
        (select jsonb_object_agg(a.category || '.' || a.place, a.methods::text[]) from ai_answers a where a.release_id = r.release_id) as ai_answers,
        (select jsonb_agg(jsonb_build_object('name', f.file_name, 'bytes', f.size_bytes, 'sha256', encode(f.sha256, 'hex'), 'url', case when f.object_key ~ '^https:' then '' else $2 || '/' end || f.object_key) order by f.file_id) from release_files f where f.release_id = r.release_id) as files
      from releases r join projects p using (project_id) left join ai_disclosures d using (release_id) where p.owner_id = $1 or r.published_by = $1 or d.declared_by = $1 or d.corrected_by = $1 order by r.release_id`, [config.origin]),
    unpublished_uploads: await all('select file_name, size_bytes as bytes, info, created_at from uploads where user_id = $1 order by created_at'),
    comments: await all(`select p.slug::text as mod, c.comment_id as number, c.parent_id as reply_to, c.kind, c.about, c.body_md as text, case when c.moddb_id is not null then $2 || '/show/mod/' || p.official_page || '#cmt-' || c.moddb_id end as imported_from, c.created_at, c.edited_at, c.hidden_at as removed_at, c.removal as removed_because from comments c join projects p using (project_id) where c.user_id = $1 order by c.created_at`, [config.official]),
    reports: await all('select subject, subject_id as subject_number, category, body as text, state, resolution, created_at, resolved_at from reports where reporter_id = $1 order by created_at'),
    notifications: await all('select n.kind, p.slug::text as mod, n.thread_id as thread, n.refs as numbers, n.created_at, n.updated_at, n.read_at, n.mailed as emailed from notifications n join projects p using (project_id) where n.user_id = $1 order by n.created_at'),
    log: await all("select action, via, subject, subject_id as subject_number, detail, created_at from audit_log where actor_id = $1 or (subject = 'user' and subject_id = $1 and action not like 'report.%') order by created_at, entry_id"),
  };
}
/** A bigint too large for a number becomes text. */
export const toJson = (v: unknown): string => JSON.stringify(v, (_, x) => (typeof x === 'bigint' ? String(x) : x), 2);
