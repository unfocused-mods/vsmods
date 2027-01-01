// Where moderators work: what was reported, one mod, comment or account at a time, and the log. Nobody else can tell that these pages are here.
import { Hono } from 'hono';
import type { Me } from '../auth/session.ts';
import { disclosureOf, findProject, releasesOf, type Project } from '../catalogue/project.ts';
import { licenceName, SOURCES } from '../catalogue/ai.ts';
import { title } from '../catalogue/query.ts';
import { confirmed, PUBLISHING, Refused, type App, type Ctx } from '../http.ts';
import { ERASED } from '../housekeeping.ts';
import { safeMarkdown } from '../lib/markdown.ts';
import { answerReports, blockVersion, closeAccount, correct, deleteMod, lockMod, mayJudge, readGround, REASONS, release, removeComment, reopenAccount, resetProfile, restoreComment, RULES, ruleName, setRole, unblockVersion, unlockMod, type Kind, type Reason, type Told } from '../moderation.ts';
import { readBasics, readDeclaration, redeclare } from '../publish/publish.ts';
import type { Db } from '../services.ts';
import { declaration, finish, isConfirmed, needsKey, sourceBox } from './forms.ts';
import { page, viewOf } from './layout.ts';
import { ago, attr, chip, day, facts, html, link, many, modUrl, num, option, raw, section, things, tick, titled, userUrl, type Html, type Part, type View } from './parts.ts';

export const moderation = new Hono<App>();
const KINDS: Record<Kind, string> = { project: 'Mod', comment: 'Comment', user: 'User' };
const STATES: Record<string, string> = { published: 'Public', unlisted: 'Unlisted', private: 'Private', draft: 'Unfinished', locked: 'Locked', archived: 'Archived' };

/** Moderators. To anybody else, and to somebody who is not signed in, these pages do not exist. */
function staff(c: Ctx, admin = false): Me {
  const me = c.get('me'); if (!me || me.role === 'user' || (admin && me.role !== 'admin')) throw new Refused('Page not found.', 404); return me;
}
const acting = (c: Ctx, admin = false): Me => { staff(c, admin); return confirmed(c, PUBLISHING); };
const nav = (path: string): Html => html`<nav class="nav" aria-label="Moderation"><h4>Moderation</h4><div>${[['/moderation', 'Reports'], ['/moderation/log', 'Log'], ['/moderation/people', 'Moderators']].map(([u, t]) => html`<a href="${u}" ${attr('aria-current="page"', u === path)}><span>${t}</span></a>`)}</div><h4>Browse</h4><div><a href="/"><span>Home</span></a><a href="/mods"><span>All mods</span></a><a href="/mods?sort=updated"><span>Recently updated</span></a></div></nav>`;
/** The same four places on each of these pages, and what they have in common. */
const top = (here: string): Html => html`${titled('Moderation')}<nav class="tabs" aria-label="Pages">${[['/moderation', 'Reports'], ['/moderation?show=closed', 'Closed reports'], ['/moderation/log', 'Log'], ['/moderation/people', 'Moderators']].map(([u, t]) => html`<a href="${u}" ${attr('aria-current="page"', u === here)}>${t}</a>`)}</nav>
<form class="seek" action="/moderation/find"><input name="q" required aria-label="Find a mod or user" placeholder="Mod, mod ID or username"><button class="btn">Find</button></form>`;
const show = (c: Ctx, v: View, t: string, main: Part, path = '', scripts: string[] = []) => page(c, { v, title: t, index: false, scripts, side: nav(path), main });

// ---- reports
const NAME = `case x.subject when 'project' then (select name from projects where project_id = x.subject_id) when 'user' then (select handle::text from users where user_id = x.subject_id and (deleted_at is null or closure is not null))
  else (select 'Comment on ' || p.name from comments k join projects p using (project_id) where k.comment_id = x.subject_id) end`;
moderation.get('/moderation', async (c) => {
  staff(c); const { db } = c.get('s'), closed = c.req.query('show') === 'closed', v = await viewOf(c);
  const l = await db.all(`select x.*, ${NAME} as name from (select subject, subject_id, count(*)::int as n, array_agg(distinct category) as categories, min(created_at) as since, max(resolved_at) as done, bool_or(category = 'malicious') as urgent
    from reports where (state = 'open') = $1 group by subject, subject_id order by ${closed ? 'max(resolved_at) desc' : "bool_or(category = 'malicious') desc, min(created_at)"} limit 200) x`, [!closed]);
  return show(c, v, 'Reports', html`${top(closed ? '/moderation?show=closed' : '/moderation')}
${l.length ? html`<table class="fold"><thead><tr><th>Reported</th><th>Reason</th><th class="r">Reports</th><th>${closed ? 'Closed' : 'Since'}</th></tr></thead><tbody>${l.map((r) => html`<tr><td><a href="/moderation/${r.subject}/${r.subject_id}"><b>${r.name ?? 'Deleted'}</b></a><br><small>${KINDS[r.subject as Kind] ?? r.subject}</small></td><td>${r.categories.map((k: Reason, i: number) => html`${i > 0 && ', '}${r.urgent && !closed && k === 'malicious' ? html`<span class="hl">${REASONS[k]}</span>` : REASONS[k]}`)}</td><td class="r"><span data-n="${r.n === 1 ? 'report' : 'reports'}">${num(r.n)}</span></td><td>${ago(closed ? r.done : r.since)}</td></tr>`)}</tbody></table>` : html`<p class="quiet">No reports.</p>`}`, '/moderation');
});
moderation.get('/moderation/find', async (c) => {
  staff(c); const q = (c.req.query('q') ?? '').trim().replace(/^.*\/(?:mods|users)\/([^/?#]+).*$/, '$1'), { db } = c.get('s');
  const r = await db.one(`select 'project' as kind, project_id as id, 1 as n from projects where slug::text = lower($1) or name_key = lower(regexp_replace($1, '[^a-zA-Z0-9]', '', 'g')) union all select 'project', project_id, 2 from mod_ids where identifier = lower($1) and project_id is not null
    union all select 'user', user_id, 3 from users where handle::text = $1 or lower(handle::text) = lower($1) union all select 'user', user_id, 4 from old_handles where handle = $1 order by n limit 1`, [q]);
  if (!r) throw new Refused('Nothing found.', 404); return c.redirect(`/moderation/${r.kind}/${r.id}`);
});

// ---- the log
const DONE: Record<string, string> = { 'project.lock': 'Locked', 'project.delete': 'Deleted', 'project.unlock': 'Unlocked', 'release.block': 'Blocked', 'release.unblock': 'Unblocked', 'disclosure.correct': 'Corrected AI usage', 'disclosure.release': 'Allowed changes to AI usage', 'source.correct': 'Corrected source and licence', 'source.release': 'Allowed changes to source and licence',
  'comment.remove': 'Removed comment', 'comment.restore': 'Restored comment', 'user.close': 'Closed account', 'user.reopen': 'Reopened account', 'user.role': 'Changed role', 'user.reset': 'Reset profile', 'report.uphold': 'Upheld report', 'report.dismiss': 'Dismissed report' };
/** As the index audit_moderation has it. An author deleting their mod, or removing a comment from it, gives no reason and is not moderation. */
const MODERATION = `a.action ~ '^(project\\.((un)?lock|delete)|release\\.(un)?block|disclosure\\.(correct|release)|source\\.|comment\\.|user\\.(close|reopen|role|reset)|report\\.)' and (a.action not in ('comment.remove', 'project.delete') or a.detail ? 'why')`;
interface Entry { id: number; at: Date; action: string; subject: Kind | 'release'; target: number | null; name: string | null; version: string | null; who: string | null; via: string; detail: Record<string, string> }
const entries = (db: Db, where: string, args: unknown[], most: number) => db.all<Entry>(`select a.entry_id as id, a.created_at as at, a.action, a.subject, a.detail, a.via, w.handle::text as who, r.version, case a.subject when 'release' then r.project_id else a.subject_id end as target, coalesce(p.name, k.name, x.handle::text) as name
  from (select * from audit_log a where ${MODERATION} and ${where} order by a.entry_id desc limit ${most}) a left join users w on w.user_id = a.actor_id left join releases r on a.subject = 'release' and r.release_id = a.subject_id left join projects p on p.project_id = case a.subject when 'project' then a.subject_id when 'release' then r.project_id end
    left join lateral (select y.name from comments c join projects y using (project_id) where a.subject = 'comment' and c.comment_id = a.subject_id) k on true left join users x on a.subject = 'user' and x.user_id = a.subject_id order by a.entry_id desc`, args);
/** The mods that somebody has, or had within the year that the log goes back. */
const HAD = "(select project_id from projects where owner_id = $1 union select subject_id from audit_log where action = 'project.transfer' and detail ->> 'from' = $1::bigint::text)";
/** A decision stays with whoever had the mod then: who gave it away at the first transfer after it, or else who has it now. */
const WHOSE = (mod: string): string => `coalesce((select (t.detail ->> 'from')::bigint from audit_log t where t.action = 'project.transfer' and t.subject_id = ${mod} and t.entry_id > a.entry_id order by t.entry_id limit 1), (select owner_id from projects where project_id = ${mod}))`;
const history = (l: Entry[], about = true): Html => html`<table class="fold log-list"><thead><tr><th>Action</th><th>Reason</th><th>By</th><th>When</th></tr></thead><tbody>${l.map((e) => html`<tr><td><b>${DONE[e.action] ?? e.action}</b>${e.detail.category && `: ${REASONS[e.detail.category as Reason]}`}${e.detail.to && `: ${e.detail.to}`}${(about || e.version) && html`<br><small>${about && (e.target ? html`<a href="/moderation/${e.subject === 'release' ? 'project' : e.subject}/${e.target}">${e.name ?? e.detail.slug ?? 'Deleted'}</a>` : 'Deleted')}${e.version && ` ${e.version}`}</small>`}</td><td class="wrap">${e.detail.rule && html`${ruleName(e.detail.rule)}<br>`}${e.detail.why}</td><td>${e.who ?? (e.via === 'database' ? 'Database' : 'Deleted user')}</td><td title="${day(e.at)}">${ago(e.at)}</td></tr>`)}</tbody></table>`;
moderation.get('/moderation/log', async (c) => {
  staff(c); const v = await viewOf(c), before = Number(c.req.query('before')) || Number.MAX_SAFE_INTEGER, l = await entries(c.get('s').db, 'a.entry_id < $1', [before], 101), some = l.slice(0, 100);
  return show(c, v, 'Log', html`${top('/moderation/log')}${l.length ? history(some) : html`<p class="quiet">Nothing yet.</p>`}${l.length > 100 && html`<p class="all"><a class="btn" href="?before=${some.at(-1)!.id}">Older</a></p>`}`, '/moderation/log');
});
moderation.get('/moderation/people', async (c) => {
  staff(c); const v = await viewOf(c), l = await c.get('s').db.all("select user_id, handle::text, display_name, role::text, exists (select 1 from passkeys p where p.user_id = u.user_id) or exists (select 1 from totp_factors t where t.user_id = u.user_id and t.confirmed_at is not null) as strong from users u where role <> 'user' and deleted_at is null order by role desc, lower(handle::text)");
  return show(c, v, 'Moderators', html`${top('/moderation/people')}${things(l.map((u) => ({ title: u.display_name, note: html`${u.handle}. ${u.role === 'admin' ? 'Admin' : 'Moderator'}.${!u.strong && ' No passkey or two-factor authentication: cannot act.'}`, action: html`<a class="btn" href="/moderation/user/${u.user_id}">Open</a>` })))}${c.get('me')!.role === 'admin' && html`<p class="quiet">To add one, find the user above.</p>`}`, '/moderation/people');
});

// ---- one mod, comment or account
/** The rule and the reason: both are sent to whoever it is about. */
const ground = (to: string, label: string, more: Part = '', hint = 'Reason, sent to the author'): Html => html`<form class="decide" method="post" action="${to}">${more}<select name="rule" required aria-label="Rule">${option('', 'Rule', '')}${RULES.map(([k, t]) => option(k, t, ''))}</select><textarea name="why" rows="3" required minlength="5" maxlength="1000" aria-label="Reason" placeholder="${hint}"></textarea><p class="act"><button class="btn go">${label}</button></p></form>`;
const undo = (to: string, label: string, note = true): Html => html`<form class="decide" method="post" action="${to}">${note && html`<input name="why" maxlength="1000" aria-label="Note" placeholder="Note, sent to the author. Optional">`}<p class="act"><button class="btn">${label}</button></p></form>`;
const TOLD: Record<string, string> = { sent: 'Done. Email sent.', failed: 'Done. The email could not be sent.', none: 'Done. No email address is known.', done: 'Done.' };

async function reportsPart(db: Db, kind: Kind, id: number, here: string): Promise<Html> {
  const all = await db.all('select r.report_id, r.category, r.body, r.state, r.resolution, r.created_at, r.resolved_at, u.handle::text as who, b.handle::text as by from reports r join users u on u.user_id = r.reporter_id left join users b on b.user_id = r.resolved_by where r.subject = $1 and r.subject_id = $2 order by r.created_at desc', [kind, id]), open = all.filter((r) => r.state === 'open'), closed = all.filter((r) => r.state !== 'open');
  const head = (r: Record<string, any>) => html`<b>${REASONS[r.category as Reason]}</b> <small>${r.who}, ${ago(r.created_at)}</small>`;
  return html`${open.length > 0 && section('Reports', html`<form class="decide" method="post" action="${here}/reports">${open.map((r) => html`<div class="report"><label class="tick"><input type="checkbox" name="report" value="${r.report_id}" checked><span>${head(r)}</span></label><p class="plain">${r.body}</p></div>`)}<textarea name="answer" rows="3" required minlength="5" maxlength="1000" aria-label="Answer" placeholder="Answer, sent to those who reported"></textarea><p class="act"><button class="btn go" name="state" value="upheld">Uphold</button><button class="btn" name="state" value="dismissed">Dismiss</button></p></form>`, 'Decide below first. The author is not told who reported.')}
${closed.length > 0 && section('Closed reports', html`<details class="older"><summary>${many(closed.length, 'report')}</summary>${closed.map((r) => html`<div class="report"><p>${head(r)}</p><p class="plain">${r.body}</p><p><b>${r.state === 'upheld' ? 'Upheld' : 'Dismissed'}</b> by ${r.by ?? 'a deleted user'}, ${day(r.resolved_at)}: ${r.resolution}</p></div>`)}</details>`)}`;
}

async function modPart(c: Ctx, p: Project, here: string): Promise<Html> {
  const { db } = c.get('s'), l = (await releasesOf(db, p.id, true)).filter((r) => r.state !== 'held'), blocked = l.filter((r) => r.state === 'blocked'), rest = l.filter((r) => r.state !== 'blocked'), now = l.find((r) => r.release_id === p.current_release) ?? l[0];
  const more = (await db.one("select lock_reason, source_correction, exists (select 1 from releases r join ai_disclosures d using (release_id) where r.project_id = p.project_id and d.correction is not null) as answers, array(select coalesce(u.handle::text, 'a deleted user') || ', until ' || to_char(a.created_at, 'FMDD Month YYYY') from audit_log a left join users u on u.user_id = (a.detail->>'from')::bigint where a.subject = 'project' and a.subject_id = p.project_id and a.action = 'project.transfer' order by a.entry_id desc limit 5) as before from projects p where project_id = $1", [p.id]))!;
  return html`${section('Mod', facts([['Author', html`<a href="/moderation/user/${p.owner_id}">${p.author}</a>`], p.team.length > 0 && ['Team', p.team.map((m, i) => html`${i > 0 && ', '}${link(userUrl(m.handle), m.author)}`)], more.before.length > 0 && ['Earlier owners', more.before.join('. ')], ['Visibility', p.status === 'locked' ? html`<span class="hl">Locked</span> ${more.lock_reason}` : STATES[p.status]], ['Mod ID', p.ids.join(', ')], ['Source', p.source_url ? html`<a href="${p.source_url}" target="_blank" rel="noopener noreferrer nofollow">${p.source_url}</a>` : title(SOURCES, p.source_access ?? '')], ['Licence', licenceName(p.licence_spdx)], ['Downloads', num(p.downloads)], ['Published', p.published_at && day(p.published_at)]]))}
${p.status === 'locked' ? section('Unlock', undo(`${here}/unlock`, 'Unlock mod')) : section('Lock', ground(`${here}/lock`, 'Lock mod'), 'Only its team can open it. The game warns players who have it. The author can still edit it.')}
${rest.length > 0 && section('Block a version', ground(`${here}/block`, 'Block version', html`<select name="version" required aria-label="Version">${option('', 'Version', '')}${rest.map((r) => option(String(r.release_id), `${r.version}${r.state === 'retracted' ? ', retracted' : ''}`, ''))}</select>`, 'Reason, sent to the author and shown in the game. 300 characters'), 'It cannot be downloaded. The game warns players who have it.')}
${blocked.length > 0 && section('Blocked versions', html`${blocked.map((r) => html`<div class="report"><p><b>${r.version}</b> ${r.retraction}</p>${undo(`${here}/unblock?version=${r.release_id}`, 'Unblock')}</div>`)}`)}
${now && section('Declaration', html`<p><a class="btn" href="${here}/correct">Correct</a></p>${(more.answers || more.source_correction) && undo(`${here}/release`, 'Let the author change it', false)}`, 'AI usage, sexual content, source and licence. AI usage and sexual content also apply to new versions.')}
${c.get('me')!.role === 'admin' && section('Delete', ground(`${here}/delete`, 'Delete mod'), 'For good, with its files. The game does not warn players who have it: lock it for that.')}`;
}
async function userPart(c: Ctx, u: Record<string, any>, here: string): Promise<Html> {
  const { db } = c.get('s'), me = c.get('me')!, [old, mods, said] = await Promise.all([db.all('select handle::text, left_at from old_handles where user_id = $1 order by left_at desc', [u.user_id]), db.all('select project_id, name, status::text, downloads, owner_id = $1 as own from projects p where owner_id = $1 or exists (select 1 from project_members m where m.project_id = p.project_id and m.user_id = $1 and m.accepted_at is not null) order by owner_id = $1 desc, downloads desc limit 100', [u.user_id]), db.all('select c.comment_id, left(c.body_md, 300) as body, c.created_at, p.name from comments c join projects p using (project_id) where c.user_id = $1 and c.hidden_at is null order by c.created_at desc limit 20', [u.user_id])]), self = Number(u.user_id) === Number(me.user_id);
  return html`${section('User', facts([['Username', u.handle], old.length > 0 && ['Earlier usernames', old.map((o) => `${o.handle} until ${day(o.left_at)}`).join(', ')], ['Name', u.display_name], ['Account', u.deleted_at ? html`<span class="hl">Closed</span> ${u.closure}` : 'Open'], ['Role', { user: 'User', moderator: 'Moderator', admin: 'Admin' }[u.role as string]], ['Since', day(u.created_at)], ['Website', u.website], ['About', u.bio]]))}
${mods.length > 0 && section('Mods', things(mods.map((m) => ({ title: m.name, note: `${m.own ? '' : 'On its team. '}${STATES[m.status]}. ${many(Number(m.downloads), 'download')}.`, action: html`<a class="btn" href="/moderation/project/${m.project_id}">Open</a>` }))))}
${said.length > 0 && section('Comments', things(said.map((x) => ({ title: x.name, note: html`${ago(x.created_at)}<br>${x.body}`, action: html`<a class="btn" href="/moderation/comment/${x.comment_id}">Open</a>` }))), 'The newest 20.')}
${u.deleted_at ? section('Reopen account', undo(`${here}/reopen`, 'Reopen account', false), 'Mods that were locked and comments that were removed stay so.') : html`${section('Reset profile', ground(`${here}/reset`, 'Reset profile'), 'Removes the name, avatar, About and website.')}
${!self && section('Close account', ground(`${here}/close`, 'Close account', html`${tick('mods', '1', 'Lock all mods', false)}${tick('comments', '1', 'Remove all comments', false)}`), 'They are signed out and cannot sign in.')}`}
${me.role === 'admin' && !self && !u.deleted_at && section('Role', html`<form class="decide" method="post" action="${here}/role"><div class="chips" role="radiogroup" aria-label="Role">${[['user', 'User'], ['moderator', 'Moderator'], ['admin', 'Admin']].map(([k, t]) => chip('role', k!, t!, u.role === k, 'radio'))}</div><p class="act"><button class="btn">Save</button></p></form>`, 'A moderator needs a passkey or two-factor authentication to act. Only an admin can change roles, and act on moderators.')}`;
}
const commentPart = (x: Record<string, any>, here: string): Html => html`${section('Comment', html`${facts([['Author', x.user_id ? html`<a href="/moderation/user/${x.user_id}">${x.who}</a>` : `${x.who}, on the Mod DB`], ['Mod', html`<a href="/moderation/project/${x.project_id}">${x.mod}</a>`], ['Written', day(x.created_at)], ['State', x.hidden_at ? html`<span class="hl">Removed</span> ${x.removal}` : 'Public']])}${x.body_md === ERASED ? html`<p class="quiet">The text is deleted.</p>` : html`<div class="copy quote"><div>${raw(safeMarkdown(x.body_md))}</div></div>`}`)}
${!x.hidden_at ? section('Remove', ground(`${here}/remove`, 'Remove comment')) : x.removal && x.body_md !== ERASED && section('Restore', undo(`${here}/restore`, 'Restore comment', false))}`;

moderation.get('/moderation/:kind{project|comment|user}/:id{[0-9]{1,15}}', async (c) => {
  const me = staff(c); if (!isConfirmed(c)) return c.redirect(needsKey(c));
  const { db } = c.get('s'), kind = c.req.param('kind') as Kind, id = Number(c.req.param('id')), here = `/moderation/${kind}/${id}`, v = await viewOf(c), told = TOLD[c.req.query('told') ?? ''];
  const slug = kind === 'project' ? (await db.one('select slug::text from projects where project_id = $1', [id]))?.slug as string | undefined : undefined, found = slug ? await findProject(db, slug, me) : null, p = found && !('moved' in found) ? found : null;
  const u = kind === 'user' ? await db.one('select user_id, handle::text, display_name, role::text, created_at, deleted_at, closure, bio, website from users where user_id = $1 and (deleted_at is null or closure is not null)', [id]) : undefined;
  const x = kind === 'comment' ? await db.one("select c.*, coalesce(u.display_name, c.moddb_name, '') as who, p.name as mod, p.slug::text from comments c join projects p using (project_id) left join users u on u.user_id = c.user_id where c.comment_id = $1", [id]) : undefined;
  const past = await entries(db, kind === 'project' ? "((a.subject = 'project' and a.subject_id = $1) or (a.subject = 'release' and a.subject_id in (select release_id from releases where project_id = $1)))"
    : kind === 'comment' ? "a.subject = 'comment' and a.subject_id = $1" : `((a.subject = 'user' and a.subject_id = $1) or (a.subject = 'project' and a.subject_id in ${HAD} and ${WHOSE('a.subject_id')} = $1) or (a.subject = 'release' and a.subject_id in (select release_id from releases where project_id in ${HAD}) and ${WHOSE('(select project_id from releases where release_id = a.subject_id)')} = $1) or (a.subject = 'comment' and a.subject_id in (select comment_id from comments where user_id = $1)))`, [id], 100);
  const reports = await mayJudge(db, me, kind, id) ? await reportsPart(db, kind, id, here) : await db.one('select 1 from reports where subject = $1 and subject_id = $2 limit 1', [kind, id]) ? section('Reports', html`<p>Another moderator has to decide these.</p>`) : html``; if (!p && !u && !x && !past.length && !reports.toString().trim()) throw new Refused('Nothing is here.', 404);
  const name = p?.name ?? u?.display_name ?? (x ? `Comment on ${x.mod}` : 'Deleted'), to = p ? modUrl(p) : u ? userUrl(u.handle) : x && `${modUrl(x as { slug: string }, 'comments')}?at=${id}#c${id}`;
  return show(c, v, name, html`<p class="crumb"><a href="/moderation">Moderation</a></p>${titled(name, to && html`<a class="btn" href="${to}">View</a>`)}${told && html`<p class="intro"><span class="hl">${told}</span></p>`}${reports}${p ? await modPart(c, p, here) : u ? await userPart(c, u, here) : x ? commentPart(x, here) : html`<p class="quiet">It was deleted.</p>`}${past.length > 0 && section('History', history(past, kind === 'user'))}`);
});

/** The answers of the version that the mod is listed with. A moderator changes them for that one, or for all. */
moderation.get('/moderation/project/:id{[0-9]{1,15}}/correct', async (c) => {
  const me = staff(c); if (!isConfirmed(c)) return c.redirect(needsKey(c));
  const { db } = c.get('s'), v = await viewOf(c), p = await projectBy(db, Number(c.req.param('id')), me), l = (await releasesOf(db, p.id, true)).filter((r) => r.state !== 'held'), asked = c.req.query('version'), now = l.find((r) => String(r.release_id) === asked) ?? l.find((r) => r.release_id === p.current_release) ?? l[0]; if (!now) throw new Refused('There is no version.', 404);
  const d = await disclosureOf(db, now.release_id);
  return show(c, v, `Correct ${p.name}`, html`<p class="crumb"><a href="/moderation/project/${p.id}">${p.name}</a></p><h1>Correct declaration</h1>
${l.length > 1 && section('Version', html`<form class="add" method="get"><select name="version" aria-label="Version">${l.map((r) => option(String(r.release_id), r.version, String(now.release_id)))}</select><button class="btn">Open</button></form>`)}
<form id="declare" method="post" data-kind="correct"><input type="hidden" name="version" value="${now.release_id}">${sourceBox(p)}${d && declaration({ now: { d, sexual: now.sexual_content } })}
${d && l.length > 1 && section('Apply to', html`<div class="chips" role="radiogroup" aria-label="Apply to">${chip('apply', 'one', `Version ${now.version}`, true, 'radio')}${chip('apply', 'all', `All ${l.length} versions`, false, 'radio')}</div>`, 'AI usage and sexual content.')}
${section('Reason', html`<textarea name="why" rows="3" required minlength="5" maxlength="1000" aria-label="Reason"></textarea>`, 'Required. Sent to the author, and public on the AI usage page.')}${finish('Save')}</form>`, '', ['/publish.js']);
});
const projectBy = async (db: Db, id: number, me: Me): Promise<Project> => { const s = await db.one('select slug::text from projects where project_id = $1', [id]), p = s && await findProject(db, s.slug, me); if (!p || 'moved' in p) throw new Refused('Mod not found.', 404); return p; };
moderation.post('/moderation/project/:id{[0-9]{1,15}}/correct', async (c) => {
  const me = acting(c), s = c.get('s'), f = await c.req.formData(), p = await projectBy(s.db, Number(c.req.param('id')), me), l = (await releasesOf(s.db, p.id, true)).filter((r) => r.state !== 'held'), why = String(f.get('why') ?? '').trim().slice(0, 1000); if (why.length < 5) throw new Refused('A reason is needed.');
  f.set('category', p.category_id); const b = await readBasics(s.db, f), d = f.has('code') ? readDeclaration(f) : null, ids = l.filter((r) => f.get('apply') === 'all' || String(r.release_id) === f.get('version')).map((r) => r.release_id);
  if (b.source === 'in_package' && l.some((r) => r.state === 'public' && r.compiled_code !== false)) throw new Refused('The download holds compiled code, so its source is Public or Closed.');
  return back(c, 'project', p.id, await correct(s, me, p.id, why, { source: b.source!, url: b.sourceUrl, licence: b.licence! }, async (t) => (d ? redeclare(t, me, p.id, ids, d, why) : [])));
});

const back = (c: Ctx, kind: Kind, id: number, told: Told | 'done') => c.redirect(`/moderation/${kind}/${id}?told=${told}`, 303);
const note = (f: FormData) => String(f.get('why') ?? '').trim().slice(0, 1000);
moderation.post('/moderation/:kind{project|comment|user}/:id{[0-9]{1,15}}/:act{[a-z]+}', async (c) => {
  const what = `${c.req.param('kind')}/${c.req.param('act')}`, kind = c.req.param('kind') as Kind, me = acting(c, what === 'user/role'), s = c.get('s'), id = Number(c.req.param('id')), f = await c.req.formData(), done = (t: Told | 'done') => back(c, kind, id, t);
  if (c.req.param('act') === 'reports') {
    const state = f.get('state') === 'upheld' ? 'upheld' : f.get('state') === 'dismissed' ? 'dismissed' : null; if (!state) throw new Refused('Uphold or dismiss.');
    const name = (await s.db.one(`select ${NAME} as name from (select $1::text as subject, $2::bigint as subject_id) x`, [kind, id]))?.name ?? 'something that is deleted now', ids = (await s.db.all("select report_id from reports where subject = $1 and subject_id = $2 and report_id = any ($3::bigint[])", [kind, id, f.getAll('report').map(Number).filter(Number.isSafeInteger)])).map((r) => r.report_id);
    return done(await answerReports(s, me, kind, id, ids, state, String(f.get('answer') ?? '').trim().slice(0, 1000), name));
  }
  switch (what) {
    case 'project/lock': return done(await lockMod(s, me, id, readGround(f)));
    case 'project/unlock': return done(await unlockMod(s, me, id, note(f)));
    case 'project/block': return done(await blockVersion(s, me, id, Number(f.get('version')) || 0, readGround(f)));
    case 'project/unblock': return done(await unblockVersion(s, me, id, Number(c.req.query('version')) || 0, note(f)));
    case 'project/delete': return done(await deleteMod(s, me, id, readGround(f)));
    case 'project/release': return done(await release(s, me, id));
    case 'comment/remove': return done(await removeComment(s, me, id, readGround(f)));
    case 'comment/restore': return done(await restoreComment(s, me, id));
    case 'user/close': return done(await closeAccount(s, me, id, readGround(f), { mods: f.get('mods') === '1', comments: f.get('comments') === '1' }));
    case 'user/reopen': return done(await reopenAccount(s, me, id));
    case 'user/reset': return done(await resetProfile(s, me, id, readGround(f)));
    case 'user/role': await setRole(s, me, id, String(f.get('role') ?? '')); return done('done');
    default: throw new Refused('Page not found.', 404);
  }
});
