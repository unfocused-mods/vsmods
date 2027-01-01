// What moderators can do, and who is told. Each decision is made, logged and undone here. The terms promise the reason and the rule by email.
import { removeMods } from './auth/delete.ts';
import type { Me } from './auth/session.ts';
import { recount } from './catalogue/project.ts';
import { ERASED } from './housekeeping.ts';
import { Refused } from './http.ts';
import { tell, type Told } from './lib/tell.ts';
import { settle } from './publish/publish.ts';
import { tellHeir, toHeir } from './team.ts';
import type { Db, Services } from './services.ts';

/** What somebody can report something for, and what it can be said about. */
export const REASONS = { malicious: 'Malware', ai_disclosure_wrong: 'Wrong AI usage', source_mismatch: 'Wrong source or licence', sexual: 'Sexual content', copyright: 'Copyright', impersonation: 'Impersonation', harassment: 'Harassment', spam: 'Spam', other: 'Other' } as const;
export type Reason = keyof typeof REASONS;
export type Kind = 'project' | 'comment' | 'user';
export const REASONS_FOR: Record<Kind, Reason[]> = { project: Object.keys(REASONS) as Reason[], comment: ['harassment', 'sexual', 'spam', 'copyright', 'other'], user: ['impersonation', 'harassment', 'sexual', 'spam', 'other'] };

export type { Told };

/** The rules that a decision can rest on, and where each is written. */
export const RULES = [
  ['malware', 'Malware or harmful code', '/policies/content#banned'], ['data', 'Player data sent without saying so', '/policies/content#banned'], ['declaration', 'False declaration', '/policies/content#banned'], ['copyright', 'Copyright', '/policies/copyright#rule'],
  ['sexual', 'Sexual content', '/policies/content#sexual'], ['harassment', 'Threats, harassment or hatred', '/policies/content#banned'], ['personal', 'Personal data of others', '/policies/content#banned'], ['spam', 'Spam or advertising', '/policies/content#banned'],
  ['illegal', 'Illegal content', '/policies/content#banned'], ['misuse', 'Misuse of the site', '/policies/terms#use'],
] as const;
export const ruleName = (k: unknown): string => RULES.find(([x]) => x === k)?.[1] ?? '';

export interface Ground { rule: string; why: string }
export function readGround(f: FormData): Ground {
  const rule = String(f.get('rule') ?? ''), why = String(f.get('why') ?? '').replace(/\r\n?/g, '\n').trim().slice(0, 1000);
  if (!ruleName(rule)) throw new Refused('Choose the rule.'); if (why.length < 5) throw new Refused('A reason is needed.');
  return { rule, why };
}

/** In one transaction. The triggers of db/0013_moderation.sql write the log with this. */
const act = <T>(s: Services, me: Me, detail: object, work: (t: Db) => Promise<T>): Promise<T> => s.db.tx(async (t) => {
  await t.one("select set_config('vsmods.actor', $1, true), set_config('vsmods.detail', $2, true)", [String(me.user_id), JSON.stringify(detail)]); return work(t);
});
const log = (t: Db, me: Me, action: string, subject: string, id: number, detail: object) => t.one("insert into audit_log (actor_id, via, action, subject, subject_id, detail) values ($1, 'session', $2, $3, $4, $5::text::jsonb)", [me.user_id, action, subject, id, JSON.stringify(detail)]);
/** A moderator does not decide about their own things, and only an admin about another moderator. */
function fair(me: Me, whose: { user_id: number | null; role?: string | null; member?: boolean }): void {
  if (me.role === 'admin') return;
  if (whose.member || Number(whose.user_id) === Number(me.user_id)) throw new Refused('This is or was yours. Another moderator has to decide.', 403);
  if (whose.role && whose.role !== 'user') throw new Refused('Only an admin can do this to a moderator.', 403);
}
/** Whether $2 is on the team of the mod, or was on it or had it within the year that the log goes back. Otherwise leaving it, or handing it to a friend, would be enough to decide about it. */
const WAS_ON = (mod: string): string => `exists (select 1 from audit_log a where a.subject = 'project' and a.subject_id = ${mod}
  and ((a.action in ('team.join', 'team.leave', 'project.delete') and a.actor_id = $2) or (a.action = 'team.remove' and a.detail ->> 'invitation' = 'false' and a.detail ->> 'user' = $2::bigint::text) or (a.action = 'project.transfer' and $2::bigint::text in (a.detail ->> 'from', a.detail ->> 'to'))))`;
const TOOK_PART = `(exists (select 1 from project_members m where m.project_id = p.project_id and m.user_id = $2 and m.accepted_at is not null) or ${WAS_ON('p.project_id')})`;

// ---- telling people
const contact = (s: Services) => s.config.operator.contact ?? 'the contact address (not set)';
const because = (s: Services, g: Ground) => ['', `Rule: ${ruleName(g.rule)}. ${s.config.origin}${RULES.find(([k]) => k === g.rule)![2]}`, `Reason: ${g.why}`];
const objection = (s: Services) => ['', `To object, write to ${contact(s)} within 6 months. A person decides.`];

interface Mod { project_id: number; name: string; slug: string; status: string; user_id: number; role: string; email: string | null; member: boolean }
/** Nobody else changes it until this is decided, and whoever decides may do so. */
const modOf = async (t: Db, me: Me, id: number): Promise<Mod> => { await t.one('select 1 from projects where project_id = $1 for update', [id]); const p = await t.one<Mod>(`select p.project_id, p.name, p.slug::text, p.status::text, u.user_id, u.role::text, u.email::text, ${TOOK_PART} as member from projects p join users u on u.user_id = p.owner_id where p.project_id = $1`, [id, me.user_id]); if (!p) throw new Refused('Mod not found.', 404); fair(me, p); return p; };
const at = (s: Services, p: Mod) => `${s.config.origin}/mods/${p.slug}`;

// ---- mods
export async function lockMod(s: Services, me: Me, id: number, g: Ground): Promise<Told> {
  const p = await act(s, me, g, async (t) => {
    const p = await modOf(t, me, id); if (p.status === 'locked' || p.status === 'draft') throw new Refused(p.status === 'locked' ? 'It is locked already.' : 'It is not finished, and nobody else can open it.', 409);
    await t.one("update projects set locked_from = status, status = 'locked', lock_reason = $2 where project_id = $1", [id, g.why]); return p;
  });
  return tell(s, p.email, `${p.name} was locked`, [`A moderator locked your mod ${p.name}: ${at(s, p)}`, 'Only you and its team can open it, and the game warns players who have it.', ...because(s, g), '', `You can still edit it and add versions: ${s.config.origin}/account/mods/${p.slug}`, `Once the reason is gone, write to ${contact(s)}.`, ...objection(s)]);
}
export async function unlockMod(s: Services, me: Me, id: number, why: string): Promise<Told> {
  const [p, heir] = await act(s, me, { why }, async (t) => {
    const p = await modOf(t, me, id); if (p.status !== 'locked') throw new Refused('It is not locked.', 409);
    await t.one("update projects set status = coalesce(locked_from, 'private'), locked_from = null, lock_reason = null where project_id = $1", [id]);
    return [p, await t.one('select 1 from users where user_id = $1 and deleted_at is not null and closure is null', [p.user_id]) ? await toHeir(t, id) : null] as const;  // its owner has left since
  });
  if (heir) return tellHeir(s, heir);
  return tell(s, p.email, `${p.name} was unlocked`, [`A moderator unlocked your mod ${p.name}: ${at(s, p)}`, why && `\n${why}`]);
}

const versionOf = async (t: Db, id: number, release: number) => { const r = await t.one<{ version: string; state: string }>('select version, state::text from releases where release_id = $1 and project_id = $2 for update', [release, id]); if (!r) throw new Refused('Version not found.', 404); return r; };
export async function blockVersion(s: Services, me: Me, id: number, release: number, g: Ground): Promise<Told> {
  const why = g.why.replace(/\s+/g, ' ').slice(0, 300);  // the game shows it
  const [p, r] = await act(s, me, { ...g, why }, async (t) => {
    const p = await modOf(t, me, id), r = await versionOf(t, id, release); if (!['public', 'retracted'].includes(r.state)) throw new Refused(r.state === 'blocked' ? 'It is blocked already.' : 'It is not public.', 409);
    await t.one("update releases set own_retraction = case when state = 'retracted' then retraction end, state = 'blocked', retraction = $2 where release_id = $1", [release, why]); await settle(t, id); return [p, r] as const;
  });
  return tell(s, p.email, `${p.name} ${r.version} was blocked`, [`A moderator blocked version ${r.version} of ${p.name}: ${at(s, p)}/versions`, 'It cannot be downloaded, and the game warns players who have it.', ...because(s, g), ...objection(s)]);
}
export async function unblockVersion(s: Services, me: Me, id: number, release: number, why: string): Promise<Told> {
  const [p, r] = await act(s, me, { why }, async (t) => {
    const p = await modOf(t, me, id), r = await versionOf(t, id, release); if (r.state !== 'blocked') throw new Refused('It is not blocked.', 409);
    await t.one("update releases set state = case when own_retraction is null then 'public' else 'retracted' end::release_state, retraction = own_retraction, own_retraction = null where release_id = $1", [release]); await settle(t, id); return [p, r] as const;
  });
  return tell(s, p.email, `${p.name} ${r.version} is no longer blocked`, [`A moderator lifted the block on version ${r.version} of ${p.name}: ${at(s, p)}/versions`, why && `\n${why}`]);
}

/** For good, with its files. Players who have it are not warned: a lock or a block does that. */
export async function deleteMod(s: Services, me: Me, id: number, g: Ground): Promise<Told> {
  if (me.role !== 'admin') throw new Refused('Only an admin can do this.', 403);
  const p = await act(s, me, g, async (t) => { const p = await modOf(t, me, id); await removeMods(t, [id]); return p; });
  return tell(s, p.email, `${p.name} was deleted`, [`A moderator deleted your mod ${p.name}, with its versions, images and comments. This cannot be undone.`, ...because(s, g), ...objection(s)]);
}

/** Other answers than the author's, which the author cannot change. `work` changes them and says which versions it changed. */
export async function correct(s: Services, me: Me, id: number, why: string, source: { source: string; url: string | null; licence: string } | null, work: (t: Db) => Promise<string[]>): Promise<Told> {
  const g = { rule: 'declaration', why };
  const [p, what] = await act(s, me, g, async (t) => {
    const p = await modOf(t, me, id);
    const other = source && await t.one('update projects set source_access = $2::text::source_access, source_url = $3, licence_spdx = $4, source_correction = $5 where project_id = $1 and (source_access::text, coalesce(source_url, \'\'), licence_spdx) is distinct from ($2::text, coalesce($3::text, \'\'), $4::text) returning 1', [id, source.source, source.url, source.licence, why]);
    if (other) await log(t, me, 'source.correct', 'project', id, { ...g, source: source.source, url: source.url, licence: source.licence });
    const versions = await work(t); if (!other && !versions.length) throw new Refused('Nothing was changed.');
    return [p, [other && 'Source and licence', versions.length > 0 && `AI usage and sexual content of ${versions.length > 6 ? `${versions.length} versions` : versions.join(', ')}`].filter((x) => typeof x === 'string')] as const;
  });
  return tell(s, p.email, `${p.name}: declaration corrected`, [`A moderator corrected what you declared about ${p.name}: ${at(s, p)}/ai`, '', 'Corrected:', ...what.map((x) => `- ${x}`), '', 'You cannot change these answers. Those about AI usage and sexual content also apply to new versions.', ...because(s, g), ...objection(s)]);
}
/** The author may change them again. */
export async function release(s: Services, me: Me, id: number): Promise<Told> {
  const p = await act(s, me, {}, async (t) => {
    const p = await modOf(t, me, id);
    const had = await t.one('update projects set source_correction = null where project_id = $1 and source_correction is not null returning 1', [id]); if (had) await log(t, me, 'source.release', 'project', id, {});
    const l = await t.all('update ai_disclosures d set correction = null, corrected_by = null from releases r where r.release_id = d.release_id and r.project_id = $1 and d.correction is not null returning 1', [id]);
    if (!had && !l.length) throw new Refused('Nothing was corrected.', 409); return p;
  });
  return tell(s, p.email, `${p.name}: you can change the declaration`, [`You can change what you declare about ${p.name} again: ${s.config.origin}/account/mods/${p.slug}`]);
}

// ---- comments
export async function removeComment(s: Services, me: Me, id: number, g: Ground): Promise<Told> {
  const r = await act(s, me, g, async (t) => {
    const r = await t.one('select c.user_id, c.project_id, c.body_md, c.hidden_at, u.role::text, u.email::text, p.name, p.slug::text from comments c join projects p using (project_id) left join users u on u.user_id = c.user_id where c.comment_id = $1 for update of c', [id]);
    if (!r || r.hidden_at) throw new Refused('That comment is gone.', 404); fair(me, r as { user_id: number; role: string });
    await t.one('update comments set hidden_at = now(), removal = $2 where comment_id = $1', [id, g.why]); await log(t, me, 'comment.remove', 'comment', id, g); await recount(t, r.project_id); return r;
  });
  return tell(s, r.email, 'Your comment was removed', [`A moderator removed your comment on ${r.name}: ${s.config.origin}/mods/${r.slug}`, ...because(s, g), ...objection(s), '', 'The comment:', r.body_md]);
}
export async function restoreComment(s: Services, me: Me, id: number): Promise<Told> {
  const r = await act(s, me, {}, async (t) => {
    const r = await t.one('update comments c set hidden_at = null, removal = null from projects p where p.project_id = c.project_id and c.comment_id = $1 and c.removal is not null and c.body_md <> $2 returning c.user_id, c.project_id, p.name, p.slug::text, (select u.email::text from users u where u.user_id = c.user_id) as email, (select u.role::text from users u where u.user_id = c.user_id) as role', [id, ERASED]);
    if (!r) throw new Refused('This comment cannot be restored.', 409); fair(me, r as { user_id: number; role: string }); await log(t, me, 'comment.restore', 'comment', id, {}); await recount(t, r.project_id); return r;
  });
  return tell(s, r.email, 'Your comment is back', [`A moderator restored your comment on ${r.name}: ${s.config.origin}/mods/${r.slug}/comments?at=${id}#c${id}`]);
}

// ---- accounts
interface Person { user_id: number; handle: string; role: string; email: string | null; deleted_at: Date | null; closure: string | null }
const personOf = async (t: Db, id: number): Promise<Person> => { const u = await t.one<Person>('select user_id, handle::text, role::text, email::text, deleted_at, closure from users where user_id = $1 for update', [id]); if (!u || (u.deleted_at && !u.closure)) throw new Refused('There is no such account.', 404); return u; };
export async function closeAccount(s: Services, me: Me, id: number, g: Ground, also: { mods: boolean; comments: boolean }): Promise<Told> {
  const u = await act(s, me, g, async (t) => {
    const u = await personOf(t, id); fair(me, u); if (u.deleted_at) throw new Refused('It is closed already.', 409);
    if (Number(id) === Number(me.user_id)) throw new Refused('This is your own account.', 409);
    if (u.role !== 'user') await t.one("update users set role = 'user' where user_id = $1", [id]);
    await t.one('update users set deleted_at = now(), closure = $2 where user_id = $1', [id, g.why]);
    for (const table of ['sessions', 'passkey_challenges', 'api_tokens', 'oauth_grants', 'trusted_publishers']) await t.one(`delete from ${table} where user_id = $1`, [id]);
    if (u.email) await t.one('delete from email_links where email = $1', [u.email]);
    await t.one('select 1 from projects where owner_id = $1 order by project_id for update', [id]);
    for (const table of ['project_members', 'project_transfers']) await t.one(`delete from ${table} where ${table === 'project_members' ? 'accepted_at is null and' : ''} (user_id = $1 or project_id in (select project_id from projects where owner_id = $1))`, [id]);  // what they asked others, and were asked
    await t.one('update project_members set asked_role = null where asked_role is not null and (user_id = $1 or project_id in (select project_id from projects where owner_id = $1))', [id]);
    await t.one("delete from imports where user_id = $1 and state = 'waiting'", [id]);  // or a mod that is still being copied is published afterwards
    if (also.mods) await t.one("update projects set locked_from = status, status = 'locked', lock_reason = $2 where owner_id = $1 and status not in ('locked', 'draft')", [id, g.why]);
    if (also.comments) {
      const l = await t.all('update comments set hidden_at = now(), removal = $2 where user_id = $1 and hidden_at is null returning comment_id, project_id', [id, g.why]), places = [...new Set(l.map((r) => r.project_id))];
      await t.one('select 1 from projects where project_id = any ($1::bigint[]) order by project_id for update', [places]);
      await t.one("insert into audit_log (actor_id, via, action, subject, subject_id, detail) select $1, 'session', 'comment.remove', 'comment', x, $3::text::jsonb from unnest($2::bigint[]) as x", [me.user_id, l.map((r) => r.comment_id), JSON.stringify(g)]);
      await t.one('update projects p set comment_count = (select count(*) from comments c where c.project_id = p.project_id and c.hidden_at is null) where project_id = any ($1::bigint[])', [places]);
    }
    return u;
  });
  return tell(s, u.email, 'Your vsmods account was closed', [`A moderator closed the vsmods account ${u.handle}.`, also.mods && 'Your mods are locked: nobody else can open them.', also.comments && 'Your comments were removed.', ...because(s, g), ...objection(s), '', `For a copy of your data, or to have it deleted, write to ${contact(s)}.`]);
}
/** The account only. What was locked or removed with it is decided one by one. */
export async function reopenAccount(s: Services, me: Me, id: number): Promise<Told> {
  const u = await act(s, me, {}, async (t) => { const u = await personOf(t, id); fair(me, u); if (!u.deleted_at) throw new Refused('It is not closed.', 409);
    // Closing a moderator's account also takes their role, in the same transaction and so at the same time.
    if (me.role !== 'admin' && await t.one("select 1 from audit_log a join users u on u.user_id = a.subject_id where a.subject = 'user' and a.subject_id = $1 and a.action = 'user.role' and a.created_at = u.deleted_at limit 1", [id])) throw new Refused('Only an admin can do this to a moderator.', 403);
    await t.one('update users set deleted_at = null, closure = null where user_id = $1', [id]); return u; });
  return tell(s, u.email, 'Your vsmods account is open again', [`A moderator reopened the vsmods account ${u.handle}: ${s.config.origin}/sign-in`]);
}
/** Name, avatar, About and website go. */
export async function resetProfile(s: Services, me: Me, id: number, g: Ground): Promise<Told> {
  const u = await act(s, me, g, async (t) => { const u = await personOf(t, id); fair(me, u); await t.one("update users set display_name = handle, avatar = '', bio = '', website = '' where user_id = $1", [id]); await log(t, me, 'user.reset', 'user', id, g); return u; });
  return tell(s, u.email, 'Your vsmods profile was reset', [`A moderator removed the name, avatar, About and website of the vsmods account ${u.handle}.`, ...because(s, g), ...objection(s)]);
}
export async function setRole(s: Services, me: Me, id: number, role: string): Promise<void> {
  if (me.role !== 'admin') throw new Refused('Only an admin can do this.', 403); if (!['user', 'moderator', 'admin'].includes(role)) throw new Refused('Unknown role.');
  await act(s, me, {}, async (t) => { const u = await personOf(t, id); if (Number(u.user_id) === Number(me.user_id)) throw new Refused('You cannot change your own role.', 403); if (u.deleted_at) throw new Refused('This account is closed.', 409); await t.one('update users set role = $2::text::user_role where user_id = $1', [id, role]); });
}

// ---- reports
/** Who a report is about. Nobody, when it is deleted. */
const OWNER: Record<Kind, string> = { project: `select owner_id as user_id, ${TOOK_PART} as member from projects p where project_id = $1`, comment: 'select user_id, $2::bigint is null as member from comments where comment_id = $1', user: 'select user_id, $2::bigint is null as member from users where user_id = $1' };
/** Whether this moderator may read and answer reports about it. They name who sent them. */
export async function mayJudge(db: Db, me: Me, kind: Kind, id: number): Promise<boolean> {
  const x = await db.one(`select x.user_id, x.member, u.role::text from (${OWNER[kind]}) x left join users u on u.user_id = x.user_id`, [id, me.user_id]);
  if (!x) return me.role === 'admin' || kind !== 'project' || !await db.one(`select 1 where ${WAS_ON('$1::bigint')}`, [id, me.user_id]);  // deleted, perhaps by themselves
  try { fair(me, x as { user_id: number; role: string; member: boolean }); return true; } catch { return false; }
}
/** The same answer to everybody who reported it. */
export async function answerReports(s: Services, me: Me, kind: Kind, subject: number, ids: number[], state: 'upheld' | 'dismissed', answer: string, name: string): Promise<Told> {
  if (!ids.length) throw new Refused('No report is selected.'); if (answer.length < 5) throw new Refused('An answer is needed.');
  if (!await mayJudge(s.db, me, kind, subject)) throw new Refused('Another moderator has to decide this.', 403);
  const l = await s.db.tx(async (t) => {
    const l = await t.all(`update reports r set state = $2, resolution = $3, resolved_by = $4, resolved_at = now() from users u where u.user_id = r.reporter_id and r.report_id = any ($1::bigint[]) and r.state = 'open' and (r.reporter_id <> $4 or $5) returning r.report_id, r.subject, r.subject_id, r.category, r.body, u.email::text, r.created_at`, [ids, state, answer, me.user_id, me.role === 'admin']);
    if (!l.length) throw new Refused('Those reports are closed, or your own.', 409);
    for (const r of l) await log(t, me, state === 'upheld' ? 'report.uphold' : 'report.dismiss', r.subject, r.subject_id, { report: Number(r.report_id), category: r.category, why: answer }); return l;
  });
  const sent = await Promise.all(l.map((r) => tell(s, r.email, `Your report: ${name}`, [`You reported ${name} on ${new Date(r.created_at).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' })} for: ${REASONS[r.category as Reason]}`, '', state === 'upheld' ? 'Decision: the report is justified.' : 'Decision: the report is not justified.', `Reason: ${answer}`, ...objection(s), '', 'Your report:', r.body])));
  return sent.includes('failed') ? 'failed' : 'sent';
}
/** One email an hour at most, and only when something new is there. */
export async function announceReports(s: Services): Promise<void> {
  const to = s.config.operator.contact; if (!to) return;
  const l = await s.db.all("select report_id, category from reports where state = 'open' and told_at is null"); if (!l.length) return;
  const open = (await s.db.one<{ n: number }>("select count(*)::int as n from reports where state = 'open'"))!.n;
  await s.mail.send(to, `${l.length} new ${l.length === 1 ? 'report' : 'reports'}${l.some((r) => r.category === 'malicious') ? ', malware' : ''}`, `${s.config.origin}/moderation\n\nOpen: ${open}`);
  await s.db.one('update reports set told_at = now() where report_id = any ($1::bigint[])', [l.map((r) => r.report_id)]);
}
