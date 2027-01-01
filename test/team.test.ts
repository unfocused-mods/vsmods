// The team of a mod, and handing a mod over: who may, who is asked, what each role can do, and what ends.
import assert from 'node:assert/strict';
import { after, before, beforeEach, test } from 'node:test';
import type { Me } from '../src/auth/session.ts';
import { QUESTIONS } from '../src/catalogue/ai.ts';
import { hourly } from '../src/housekeeping.ts';
import { ownershipOf } from '../src/publish/publish.ts';
import { memoryCache } from '../src/run/memory.ts';
import { addMod, makeSite, type Site } from './site.ts';

let site: Site;
before(async () => { site = await makeSite(() => new Response('', { status: 404 })); });
beforeEach(() => { site.s.cache = memoryCache(); });
after(() => site.close());

type Browser = ReturnType<Site['browser']>;
const text = async (r: Response | Promise<Response>) => (await r).text();
const strong = (user: number, minutes = 10) => site.db.one("update sessions set strong_until = now() + make_interval(mins => $2) where user_id = $1", [user, minutes]);
/** Somebody with an account, who has just used their passkey. */
async function join(handle: string): Promise<{ b: Browser; user: number; email: string }> {
  const b = site.browser(), email = `${handle}@example.org`; await b.go('/sign-in/email', { form: { email } });
  assert.equal((await b.go(/(\/sign-in\/email\/\S+)/.exec(site.sent.at(-1)!.text)![1]!, { form: { handle, agree: '1' } })).status, 303);
  const user = (await site.db.one('select user_id from users where handle = $1', [handle]))!.user_id as number; await strong(user); return { b, user, email };
}
const mailTo = (email: string) => site.sent.filter((m) => m.to === email).at(-1)!, mails = (email: string) => site.sent.filter((m) => m.to === email).length;
const rows = (project: number) => site.db.all('select user_id::int as who, role::text, accepted_at is not null as "on", declined_at is not null as no from project_members where project_id = $1 order by user_id', [project]);
const ownerOf = async (project: number) => Number((await site.db.one('select owner_id from projects where project_id = $1', [project]))!.owner_id);
const ANSWERS: Record<string, string | string[]> = { sexual: 'none', code: 'none', ...Object.fromEntries(QUESTIONS.map((q) => [`ai:${q.category}:${q.place}`, 'none'])) };
const DETAILS = { name: 'Edited', summary: 'Mine', category: 'storage', source: 'public', source_url: 'https://example.org/x', licence: 'MIT', body: 'x', visibility: 'published', apply: 'current', ...ANSWERS };
/** Answers what they were asked. `shown` is what an older page said. */
async function reply(b: Browser, mod: number, as: 'team' | 'owner', answer: string, shown: Record<string, string> = {}): Promise<Response> {
  const page = await text(b.go('/account/mods')), f = page.split('action="/account/invitations"').slice(1).find((x) => x.includes(`name="mod" value="${mod}"`) && (as === 'owner') === x.includes('name="as" value="owner"')), at = (k: string) => new RegExp(`name="${k}" value="(\\w+)"`).exec(f ?? '')?.[1];
  return b.go('/account/invitations', { form: { mod: String(mod), as: at('as') ?? (as === 'owner' ? 'owner' : 'maintainer'), stays: at('stays') ?? 'none', answer, ...shown } });
}
/** On the team at once. */
const put = (project: number, user: number, role: string) => site.db.one('insert into project_members (project_id, user_id, role, accepted_at) values ($1, $2, $3::text::member_role, now())', [project, user, role]);

test('somebody is invited, says yes, and can do what their role allows', async () => {
  const a = await join('owner1'), m = await join('helper1'), x = await join('artist1'), stranger = await join('nobody1'), { project } = await addMod(site, 'shared', { owner: a.user, status: 'private' }), at = '/account/mods/shared/team';
  assert.match(await text(a.b.go('/account/mods/shared')), /href="\/account\/mods\/shared\/team"/); assert.match(await text(a.b.go(at)), /name="username"/); assert.equal((await stranger.b.go(at)).status, 404); assert.equal((await site.browser().go(at)).status, 302);
  for (const [form, status] of [[{ username: 'helper1' }, 400], [{ username: 'nosuchuser', role: 'maintainer' }, 404], [{ username: 'owner1', role: 'maintainer' }, 409], [{ username: 'helper1', role: 'owner' }, 400]] as const) assert.equal((await a.b.go(`${at}/invite`, { form })).status, status);
  assert.equal((await stranger.b.go(`${at}/invite`, { form: { username: 'nobody1', role: 'maintainer' } })).status, 404);
  const sent = await a.b.go(`${at}/invite`, { form: { username: 'Helper1', role: 'maintainer' } }); assert.equal(sent.headers.get('location'), `${at}?told=invited`); assert.match(mailTo(m.email).subject, /^Invitation to the team of shared$/); assert.match(mailTo(m.email).text, /owner1[^]*Role: Maintainer[^]*\/account\/mods/); assert.doesNotMatch(mailTo(m.email).text, /\/mods\/shared/, 'it is private: the address would not open');
  assert.equal((await a.b.go(`${at}/invite`, { form: { username: 'helper1', role: 'contributor' } })).status, 409); assert.equal((await a.b.go(`${at}/invite`, { form: { username: 'artist1', role: 'contributor' } })).status, 303);

  // Invited is not on the team.
  assert.equal((await m.b.go('/mods/shared')).status, 404); assert.equal((await m.b.go(at)).status, 404); assert.equal((await ownershipOf(site.s, { user_id: m.user } as Me, 'shared')).state, 'taken'); assert.match(await text(m.b.go('/account/mods')), /Invitations[^]*shared[^]*owner1[^]*Maintainer/); assert.doesNotMatch(await text(stranger.b.go('/account/mods')), /Invitations/);
  assert.equal((await reply(stranger.b, project, 'team', 'yes')).status, 404); assert.equal((await reply(m.b, project, 'owner', 'yes')).status, 404); assert.equal((await reply(m.b, project, 'team', '')).status, 400);
  assert.equal((await reply(m.b, project, 'team', 'yes')).headers.get('location'), '/account/mods/shared'); assert.equal((await reply(x.b, project, 'team', 'yes')).headers.get('location'), '/mods/shared'); assert.equal((await reply(m.b, project, 'team', 'no')).status, 404, 'answered once');
  assert.deepEqual(await rows(project), [{ who: m.user, role: 'maintainer', on: true, no: false }, { who: x.user, role: 'contributor', on: true, no: false }]);

  // A maintainer changes the mod, but not who is on it and who has it.
  assert.equal((await m.b.go('/account/mods/shared', { form: { ...DETAILS, visibility: 'private' } })).status, 303); assert.equal((await site.db.one('select name from projects where project_id = $1', [project]))!.name, 'Edited'); assert.equal((await ownershipOf(site.s, { user_id: m.user } as Me, 'shared')).state, 'yours');
  for (const [path, form] of [['team/invite', { username: 'nobody1', role: 'maintainer' }], ['team/role', { user: String(x.user), role: 'maintainer' }], ['team/remove', { user: String(x.user) }], ['team/withdraw', {}], ['transfer', { username: 'helper1', stays: 'none' }], ['delete', {}]] as const) assert.equal((await m.b.go(`/account/mods/shared/${path}`, { form })).status, 403, path);
  const seen = await text(m.b.go(at)); assert.match(seen, /Leave team/); assert.doesNotMatch(seen, /name="username"|Transfer/);
  // A contributor can look, and nothing else.
  const page = await text(x.b.go('/mods/shared')); assert.match(page, /href="\/account\/mods\/shared\/team"/); assert.doesNotMatch(page, /\/account\/mods\/shared\/release|href="\/account\/mods\/shared"/); assert.match(page, /\/users\/helper1[^]*\/users\/artist1/, 'both are named'); assert.match(await text(x.b.go('/account/mods')), /Contributor/);
  for (const path of ['/account/mods/shared', '/account/mods/shared/release', '/account/mods/shared/transfer']) assert.equal((await x.b.go(path)).status, 403, path); assert.equal((await x.b.go('/account/mods/shared', { form: DETAILS })).status, 403); assert.equal((await x.b.go('/account/mods/shared/images', { method: 'PUT', body: 'x' })).status, 403);

  // To maintainer only with their yes, back at once.
  assert.equal((await a.b.go(`${at}/role`, { form: { user: String(x.user), role: 'maintainer' } })).headers.get('location'), `${at}?told=invited`); assert.match(mailTo(x.email).text, /asks you to become a maintainer[^]*Gets the mod if its owner deletes their account/); assert.equal((await rows(project))[1]!.role, 'contributor'); assert.equal((await a.b.go(`${at}/role`, { form: { user: String(x.user), role: 'maintainer' } })).status, 409); assert.match(await text(a.b.go(at)), /Asked to be maintainer/); assert.equal((await x.b.go('/account/mods/shared', { form: DETAILS })).status, 403);
  assert.equal((await reply(x.b, project, 'team', 'yes')).headers.get('location'), '/account/mods/shared'); await a.b.go(`${at}/role`, { form: { user: String(m.user), role: 'contributor' } }); assert.match(mailTo(m.email).subject, /now a contributor/); assert.deepEqual((await rows(project)).map((r) => r.role), ['contributor', 'maintainer']); assert.equal((await m.b.go('/account/mods/shared', { form: DETAILS })).status, 403);
  await a.b.go(`${at}/remove`, { form: { user: String(m.user) } }); assert.match(mailTo(m.email).subject, /no longer on the team/); assert.equal((await m.b.go('/mods/shared')).status, 404); assert.equal((await x.b.go(`${at}/leave`, { form: {} })).headers.get('location'), '/account/mods'); assert.deepEqual(await rows(project), []); assert.equal((await a.b.go(`${at}/leave`, { form: {} })).status, 403);
  assert.deepEqual((await site.db.all("select action from audit_log where subject = 'project' and subject_id = $1 and action like 'team.%' order by entry_id", [project])).map((r) => r.action), ['team.invite', 'team.invite', 'team.join', 'team.join', 'team.invite', 'team.role', 'team.role', 'team.remove', 'team.leave']);
});

test('changing the team needs a passkey', async () => {
  const a = await join('owner2'), m = await join('helper2'), { project } = await addMod(site, 'guarded', { owner: a.user }), at = '/account/mods/guarded/team'; await put(project, m.user, 'maintainer'); await site.db.one('update sessions set strong_until = null where user_id = $1', [a.user]);
  const page = await text(a.b.go(at)); assert.match(page, /helper2/); assert.match(page, /\/confirm\?next=/); assert.doesNotMatch(page, /name="username"|<form method="post" action="\/account/);
  for (const [path, form] of [['team/invite', { username: 'helper2', role: 'maintainer' }], ['team/remove', { user: String(m.user) }], ['team/role', { user: String(m.user), role: 'contributor' }], ['transfer', { username: 'helper2', stays: 'none' }]] as const) assert.equal((await a.b.go(`/account/mods/guarded/${path}`, { form })).status, 403, path);
  await strong(a.user, -20); assert.equal((await a.b.go(`${at}/role`, { form: { user: String(m.user), role: 'contributor' } })).status, 303, 'within the hour'); assert.equal((await a.b.go('/account/mods/guarded/transfer', { form: { username: 'helper2', stays: 'none' } })).status, 403, 'not for the mod itself'); assert.match((await a.b.go('/account/mods/guarded/transfer')).headers.get('location')!, /^\/confirm/);
});

test('who says no is left alone', async () => {
  const a = await join('owner3'), m = await join('busy3'), { project } = await addMod(site, 'asking', { owner: a.user }), at = '/account/mods/asking/team', ask = () => a.b.go(`${at}/invite`, { form: { username: 'busy3', role: 'contributor' } }), offer = () => a.b.go('/account/mods/asking/transfer', { form: { username: 'busy3', stays: 'maintainer' } });
  assert.equal((await ask()).status, 303); assert.match(mailTo(m.email).text, /\/mods\/asking/); await reply(m.b, project, 'team', 'no'); const n = mails(m.email); assert.match(await text(a.b.go(at)), /Declined/); assert.equal((await ask()).status, 409); assert.equal((await a.b.go(`${at}/remove`, { form: { user: String(m.user) } })).status, 404, 'nor forgotten sooner'); assert.equal(mails(m.email), n); assert.doesNotMatch(await text(m.b.go('/account/mods')), /Invitations/);
  await site.db.one("update project_members set declined_at = now() - interval '31 days', asked_at = now() - interval '32 days' where project_id = $1", [project]); assert.equal((await ask()).status, 303);
  // taken back and sent again, and again: six in a week
  const back = () => a.b.go(`${at}/remove`, { form: { user: String(m.user) } }); await back(); assert.equal(mailTo(m.email).subject, 'Invitation to the team of asking', 'nothing is said about that'); for (let n = 3; n <= 6; n++) { assert.equal((await ask()).status, 303); await back(); } assert.equal((await ask()).status, 429);
  site.s.cache = memoryCache(); assert.equal((await offer()).status, 303); await reply(m.b, project, 'owner', 'no'); assert.match(mailTo(a.email).subject, /declined/); assert.equal((await offer()).status, 409); assert.equal(await ownerOf(project), a.user);
  await site.db.one('delete from project_transfers where project_id = $1', [project]); site.s.cache = memoryCache(); await m.b.go('/preferences/set', { form: { author: String(a.user) } }); for (const go of [ask, offer]) assert.equal((await go()).status, 403, 'who hides the author is not asked');
  // without an answer it ends
  await site.db.one('delete from user_blocks where user_id = $1', [m.user]); await ask(); await offer(); for (const t of ['project_members', 'project_transfers']) await site.db.one(`update ${t} set asked_at = now() - interval '31 days' where project_id = $1`, [project]);
  assert.doesNotMatch(await text(m.b.go('/account/mods')), /Invitations/); for (const as of ['team', 'owner'] as const) assert.equal((await reply(m.b, project, as, 'yes')).status, 404); await hourly(site.s); for (const t of ['project_members', 'project_transfers']) assert.equal((await site.db.all(`select 1 from ${t} where project_id = $1`, [project])).length, 0);
});

test('a mod is handed over once the new owner accepts', async () => {
  const a = await join('owner4'), m = await join('heir4'), w = await join('waiting4'), { project } = await addMod(site, 'passedon', { owner: a.user }), to = '/account/mods/passedon/transfer', at = '/account/mods/passedon/team'; await put(project, m.user, 'maintainer'); await a.b.go(`${at}/invite`, { form: { username: 'waiting4', role: 'maintainer' } });
  await site.db.one("insert into trusted_publishers (project_id, user_id, issuer, repository, repository_owner_id, workflow) select project_id, owner_id, 'https://token.actions.githubusercontent.com', 'owner4/passedon', '1', 'release.yml' from projects where project_id = $1", [project]);
  assert.match(await text(a.b.go(to)), /New owner[^]*Your role afterwards/); for (const [form, status] of [[{ username: 'heir4' }, 400], [{ username: 'owner4', stays: 'none' }, 409], [{ username: 'ghost', stays: 'none' }, 404]] as const) assert.equal((await a.b.go(to, { form })).status, status);
  assert.equal((await a.b.go(to, { form: { username: 'heir4', stays: 'contributor' } })).headers.get('location'), `${at}?told=offered`); assert.match(mailTo(m.email).subject, /is offered to you/); assert.equal(await ownerOf(project), a.user); assert.equal((await a.b.go(to, { form: { username: 'waiting4', stays: 'none' } })).status, 409, 'one at a time'); assert.equal((await a.b.go(to)).headers.get('location'), at);
  // taken back, and offered again
  await a.b.go(`${at}/withdraw`, { form: {} }); assert.equal((await reply(m.b, project, 'owner', 'yes')).status, 404); await a.b.go(to, { form: { username: 'heir4', stays: 'contributor' } });
  assert.equal((await reply(w.b, project, 'owner', 'yes')).status, 404); await site.db.one('update sessions set strong_until = null where user_id = $1', [m.user]); assert.match((await reply(m.b, project, 'owner', 'yes')).headers.get('location')!, /^\/confirm\?next=/); assert.equal(await ownerOf(project), a.user); await strong(m.user);
  assert.equal((await reply(m.b, project, 'owner', 'yes')).headers.get('location'), at); assert.equal(await ownerOf(project), m.user); assert.deepEqual(await rows(project), [{ who: a.user, role: 'contributor', on: true, no: false }]); assert.match(mailTo(a.email).text, /heir4[^]*on its team as contributor/);
  assert.equal((await reply(w.b, project, 'team', 'yes')).status, 404, 'the old owner asked them'); assert.equal((await site.db.all('select 1 from trusted_publishers where project_id = $1', [project])).length, 0);
  assert.equal((await a.b.go('/account/mods/passedon', { form: DETAILS })).status, 403); assert.equal((await a.b.go('/account/mods/passedon/delete', { form: {} })).status, 403); assert.equal((await m.b.go('/account/mods/passedon/delete')).status, 200); assert.equal((await ownershipOf(site.s, { user_id: a.user } as Me, 'passedon')).state, 'taken');
  const page = await text(site.browser().go('/mods/passedon')); assert.match(page, /Author<\/dt><dd><a class="author" href="\/users\/heir4"/); assert.match(page, /Team<\/dt>[^]{0,80}\/users\/owner4/); assert.match(await text(site.browser().go('/users/owner4')), /On the team of[^]*\/mods\/passedon/); assert.doesNotMatch(await text(site.browser().go('/users/waiting4')), /On the team of/);
  const api = (await (await site.browser().go('/api/v1/mods/passedon')).json()) as any; assert.equal(api.author.username, 'heir4'); assert.deepEqual(api.team, [{ username: 'owner4', name: 'owner4', role: 'contributor' }]);
  assert.deepEqual((await site.db.one("select detail from audit_log where action = 'project.transfer' and subject_id = $1", [project]))!.detail, { from: a.user, to: m.user, stays: 'contributor' });
});

test('a locked mod is neither handed over nor joined', async () => {
  const a = await join('owner5'), m = await join('other5'), { project } = await addMod(site, 'stuckmod', { owner: a.user }), at = '/account/mods/stuckmod'; await a.b.go(`${at}/team/invite`, { form: { username: 'other5', role: 'maintainer' } }); await a.b.go(`${at}/transfer`, { form: { username: 'other5', stays: 'none' } }); await site.db.one("update projects set status = 'locked', locked_from = 'published' where project_id = $1", [project]);
  for (const as of ['team', 'owner'] as const) assert.equal((await reply(m.b, project, as, 'yes')).status, 409); await a.b.go(`${at}/team/withdraw`, { form: {} }); await a.b.go(`${at}/team/remove`, { form: { user: String(m.user) } });
  assert.equal((await a.b.go(`${at}/transfer`, { form: { username: 'other5', stays: 'none' } })).status, 409); assert.equal((await a.b.go(`${at}/team/invite`, { form: { username: 'other5', role: 'maintainer' } })).status, 409); assert.equal(await ownerOf(project), a.user); assert.doesNotMatch(await text(a.b.go(`${at}/team`)), /name="username"|Transfer mod/);
});

test('moderators: an invitation does not make them partial, a closed account asks nobody, and they see who had the mod before', async () => {
  const a = await join('owner6'), m = await join('mod6'), h = await join('heir6'), { project } = await addMod(site, 'suspicious', { owner: a.user }), at = '/account/mods/suspicious'; await site.db.one("update users set role = 'moderator' where user_id = $1", [m.user]);
  await a.b.go(`${at}/team/invite`, { form: { username: 'mod6', role: 'contributor' } }); const why = { rule: 'malware', why: 'It sends passwords to a stranger.' }; assert.equal((await m.b.go(`/moderation/project/${project}/lock`, { form: why })).status, 303); await m.b.go(`/moderation/project/${project}/unlock`, { form: {} });
  await a.b.go(`${at}/transfer`, { form: { username: 'heir6', stays: 'maintainer' } }); await reply(h.b, project, 'owner', 'yes'); assert.match(await text(m.b.go(`/moderation/project/${project}`)), /Team<\/dt>[^]*owner6[^]*Earlier owners<\/dt><dd>owner6, until/); assert.match(await text(m.b.go(`/moderation/user/${a.user}`)), /On its team/);
  await h.b.go(`${at}/team/invite`, { form: { username: 'mod6', role: 'contributor' } }); await h.b.go(`${at}/transfer`, { form: { username: 'mod6', stays: 'none' } }); assert.equal((await m.b.go(`/moderation/user/${h.user}/close`, { form: why })).status, 303); assert.deepEqual(await rows(project), [{ who: a.user, role: 'maintainer', on: true, no: false }]); assert.equal((await site.db.all('select 1 from project_transfers where project_id = $1', [project])).length, 0);
});

test('an account that is deleted hands its mods to their maintainers, who are told', async () => {
  const a = await join('owner7'), m = await join('heir7'), { project } = await addMod(site, 'inherited', { owner: a.user }), { project: other } = await addMod(site, 'offered7', { owner: m.user }); await put(project, m.user, 'maintainer'); await m.b.go('/account/mods/offered7/transfer', { form: { username: 'owner7', stays: 'none' } });
  const j = JSON.parse(await text(a.b.go('/account/data/download', { form: {} }))); assert.deepEqual([j.mods[0].team[0].username, j.ownership_offers[0].mod, j.ownership_offers[0].offered], ['heir7', 'offered7', 'to you']);
  assert.equal((await a.b.go('/account/data/delete', { form: { sure: '1' } })).status, 200); assert.equal(await ownerOf(project), m.user); assert.match(mailTo(m.email).subject, /^You are the owner of inherited$/); assert.equal((await site.db.all('select 1 from project_transfers where project_id = $1', [other])).length, 0); assert.match(await text(m.b.go('/account/mods/offered7/team')), /Transfer mod/);
});

// ---- what an independent review found
const lock = (project: number) => site.db.one("update projects set locked_from = status, status = 'locked', lock_reason = 'Malware' where project_id = $1", [project]);
/** Somebody else's change lands just when this request has been let in and is about to write: at the first statement that matches. */
function meanwhile(match: RegExp, change: () => Promise<unknown>): () => void {
  const tx = site.s.db.tx; let done = false;
  site.s.db.tx = (async (work: any) => { if (!done) { const e = new Error().stack ?? ''; if (match.test(e)) { done = true; await change(); } } return tx.call(site.s.db, work); }) as typeof tx;
  return () => { site.s.db.tx = tx; assert.ok(done, 'the change was made'); };
}

test('nobody gets a mod that they did not agree to: not a contributor, and not one that is locked', async () => {
  const a = await join('owner8'), v = await join('victim8'), { project } = await addMod(site, 'badmod', { owner: a.user }), at = '/account/mods/badmod/team'; await put(project, v.user, 'contributor'); await a.b.go(`${at}/role`, { form: { user: String(v.user), role: 'maintainer' } }); await lock(project);
  assert.equal((await reply(v.b, project, 'team', 'yes')).status, 409); await site.db.one('update project_members set asked_role = null'); assert.equal((await a.b.go(`${at}/role`, { form: { user: String(v.user), role: 'maintainer' } })).status, 409, 'nor asked while it is locked');
  await site.db.one("update project_members set role = 'maintainer' where project_id = $1", [project]); const n = mails(v.email); await a.b.go('/account/data/delete', { form: { sure: '1', mods: 'keep' } });
  assert.equal(await ownerOf(project), a.user); assert.equal(mails(v.email), n);
  // Once it is unlocked, the maintainer gets it, as they agreed to.
  const mod = await join('mod8'); await site.db.one("update users set role = 'moderator' where user_id = $1", [mod.user]); assert.equal((await mod.b.go(`/moderation/project/${project}/unlock`, { form: {} })).status, 303); assert.equal(await ownerOf(project), v.user); assert.match(mailTo(v.email).subject, /^You are the owner of badmod$/); assert.deepEqual(await rows(project), []);
});

test('an account that is deleted leaves no invitation behind, and a mod that it passes on is in the log', async () => {
  const a = await join('owner9'), m = await join('heir9'), x = await join('late9'), { project: kept } = await addMod(site, 'kept9', { owner: a.user }), { project: given } = await addMod(site, 'given9', { owner: a.user }); await put(given, m.user, 'maintainer');
  await a.b.go('/account/mods/kept9/team/invite', { form: { username: 'late9', role: 'maintainer' } }); await a.b.go('/account/data/delete', { form: { sure: '1', mods: 'keep' } });
  assert.equal(await ownerOf(kept), a.user); assert.equal((await reply(x.b, kept, 'team', 'yes')).status, 404); assert.deepEqual(await rows(kept), []); assert.equal(await ownerOf(given), m.user); assert.deepEqual((await site.db.one("select detail from audit_log where action = 'project.transfer' and subject_id = $1", [given]))!.detail, { from: a.user, to: m.user, stays: null });
});

test('what was still being copied for the old owner is not published for the new one', async () => {
  const a = await join('owner10'), m = await join('heir10'), { project } = await addMod(site, 'copying', { owner: a.user }); await site.db.one("insert into imports (project_id, user_id, kind, position, url, file_name) values ($1, $2, 'file', 0, 'https://mods.vintagestory.at/x', 'x.zip')", [project, a.user]);
  assert.match(await text(a.b.go('/account/mods/copying/transfer')), /still being copied/); await a.b.go('/account/mods/copying/transfer', { form: { username: 'heir10', stays: 'none' } }); await reply(m.b, project, 'owner', 'yes'); assert.equal(await ownerOf(project), m.user); assert.equal((await site.db.all('select 1 from imports where project_id = $1', [project])).length, 0);
});

test('somebody who is removed while their request runs changes nothing', async () => {
  const a = await join('owner11'), m = await join('fast11'), { project } = await addMod(site, 'racing', { owner: a.user }), r = (await site.db.one('select release_id from releases where project_id = $1', [project]))!.release_id; await strong(a.user); await strong(m.user);
  const out = () => site.db.one('delete from project_members where project_id = $1', [project]);
  for (const [path, form] of [['', DETAILS], [`/versions/${r}`, { game: '1.22.8', changelog: 'x' }], [`/versions/${r}/retract`, { reason: 'No.' }], ['/images/1/card', {}], ['/images/1/remove', {}]] as const) {
    await put(project, m.user, 'maintainer'); const back = meanwhile(/pages|publish/, out), got = await m.b.go(`/account/mods/racing${path}`, { form: form as Record<string, string> }); assert.equal(got.status, 403, path || 'edit'); back();
  }
  const now = (await site.db.one('select p.name, r.state::text, r.changelog_md from projects p join releases r using (project_id) where project_id = $1', [project]))!; assert.notEqual(now.name, 'Edited'); assert.deepEqual([now.state, now.changelog_md], ['public', '']);
  // and a mod that changed hands is not deleted by who had it
  // nor is a comment removed by who is no longer on the team
  const c = (await site.db.one("insert into comments (project_id, user_id, body_md) values ($1, $2, 'Hello') returning comment_id", [project, a.user]))!.comment_id; await put(project, m.user, 'maintainer'); const undo = meanwhile(/comments/, out), gone = await m.b.go(`/mods/racing/comments/${c}/remove`, { form: {} }); undo(); assert.equal(gone.status, 403); assert.equal((await site.db.one('select hidden_at from comments where comment_id = $1', [c]))!.hidden_at, null);
  await strong(a.user); const back = meanwhile(/editing/, () => site.db.one('update projects set owner_id = $2 where project_id = $1', [project, m.user])), got = await a.b.go('/account/mods/racing/delete', { form: {} }); back(); assert.equal(got.status, 403); assert.equal(await ownerOf(project), m.user);
});

test('a moderator who was on a mod does not decide about it after leaving or giving it away', async () => {
  const a = await join('owner12'), m = await join('mod12'), { project } = await addMod(site, 'mine12', { owner: a.user }), { project: own } = await addMod(site, 'own12', { owner: m.user }); await a.b.go('/account/mods/mine12/team/invite', { form: { username: 'mod12', role: 'maintainer' } }); await reply(m.b, project, 'team', 'yes'); await site.db.one("update users set role = 'moderator' where user_id = $1", [m.user]); await lock(project);
  assert.equal((await m.b.go(`/moderation/project/${project}/unlock`, { form: {} })).status, 403); await m.b.go('/account/mods/mine12/team/leave', { form: {} }); assert.equal((await m.b.go(`/moderation/project/${project}/unlock`, { form: {} })).status, 403, 'left, and still');
  await site.db.one("insert into reports (reporter_id, subject, subject_id, category, body) values ($1, 'project', $2, 'malicious', 'It sends passwords away.')", [a.user, own]); await m.b.go('/account/mods/own12/transfer', { form: { username: 'owner12', stays: 'none' } }); await reply(a.b, own, 'owner', 'yes'); assert.equal(await ownerOf(own), a.user);
  const { project: third } = await addMod(site, 'third12', { owner: m.user }); await site.db.one("insert into reports (reporter_id, subject, subject_id, category, body) values ($1, 'project', $2, 'malicious', 'It sends passwords away.')", [a.user, third]); await m.b.go('/account/mods/third12/delete', { form: {} }); assert.equal((await site.db.all('select 1 from projects where project_id = $1', [third])).length, 0);
  const after = await text(m.b.go(`/moderation/project/${third}`)); assert.match(after, /Another moderator has to decide/); assert.doesNotMatch(after, /sends passwords away/);
  const seen = await text(m.b.go(`/moderation/project/${own}`)); assert.match(seen, /Another moderator has to decide/); assert.doesNotMatch(seen, /sends passwords away/);
});

test('a decision stays with whoever had the mod then', async () => {
  const a = await join('owner13'), b = await join('buyer13'), m = await join('mod13'), { project } = await addMod(site, 'history13', { owner: a.user }); await site.db.one("update users set role = 'moderator' where user_id = $1", [m.user]);
  const why = { rule: 'malware', why: 'It steals passwords.' }; assert.equal((await m.b.go(`/moderation/project/${project}/lock`, { form: why })).status, 303); await m.b.go(`/moderation/project/${project}/unlock`, { form: {} }); await a.b.go('/account/mods/history13/transfer', { form: { username: 'buyer13', stays: 'none' } }); await reply(b.b, project, 'owner', 'yes');
  assert.match(await text(m.b.go(`/moderation/user/${a.user}`)), /It steals passwords/); assert.doesNotMatch(await text(m.b.go(`/moderation/user/${b.user}`)), /It steals passwords/); assert.equal((await m.b.go(`/moderation/project/${project}/lock`, { form: { ...why, why: 'Once more, by the new one.' } })).status, 303);
  assert.match(await text(m.b.go(`/moderation/user/${b.user}`)), /Once more/); assert.doesNotMatch(await text(m.b.go(`/moderation/user/${a.user}`)), /Once more/);
});

test('what is accepted is what was shown, and who is removed is offered nothing', async () => {
  const a = await join('owner14'), m = await join('twice14'), { project } = await addMod(site, 'shown14', { owner: a.user }), at = '/account/mods/shown14/team'; await a.b.go(`${at}/invite`, { form: { username: 'twice14', role: 'maintainer' } });
  assert.equal((await reply(m.b, project, 'team', 'yes', { as: 'contributor' })).status, 409); assert.equal((await reply(m.b, project, 'team', 'yes')).status, 303);
  await a.b.go('/account/mods/shown14/transfer', { form: { username: 'twice14', stays: 'maintainer' } }); assert.match(mailTo(m.email).text, /owner14 is on the team as maintainer afterwards/); assert.match(await text(m.b.go('/account/mods')), /owner14 stays on the team as maintainer/); assert.equal((await reply(m.b, project, 'owner', 'yes', { stays: 'none' })).status, 409);
  await a.b.go(`${at}/remove`, { form: { user: String(m.user) } }); assert.equal((await reply(m.b, project, 'owner', 'yes')).status, 404); assert.equal(await ownerOf(project), a.user);
});

test('no is no: after three, and after the mod has changed hands', async () => {
  const a = await join('pushy15'), other = await join('second15'), m = await join('calm15'), mods: number[] = []; for (const n of [1, 2, 3, 4]) mods.push((await addMod(site, `spam15-${n}`, { owner: a.user })).project);
  const ask = (b: Browser, n: number) => b.go(`/account/mods/spam15-${n}/team/invite`, { form: { username: 'calm15', role: 'contributor' } });
  for (const n of [1, 2, 3]) { assert.equal((await ask(a.b, n)).status, 303); await reply(m.b, mods[n - 1]!, 'team', 'no'); } assert.equal((await ask(a.b, 4)).status, 403);
  // a contributor who did not want to be a maintainer is not asked again by way of leaving
  await site.db.one('update project_members set declined_at = null, accepted_at = now() where project_id = $1', [mods[2]]); await site.db.one('delete from project_members where project_id = $1', [mods[1]]); const at3 = '/account/mods/spam15-3/team'; assert.equal((await a.b.go(`${at3}/role`, { form: { user: String(m.user), role: 'maintainer' } })).status, 303); await reply(m.b, mods[2]!, 'team', 'no'); assert.equal((await rows(mods[2]!))[0]!.on, true, 'and stays a contributor');
  await a.b.go(`${at3}/remove`, { form: { user: String(m.user) } }); assert.equal((await a.b.go(`${at3}/invite`, { form: { username: 'calm15', role: 'maintainer' } })).status, 409); assert.equal((await m.b.go(at3)).status, 403);
  await a.b.go('/account/mods/spam15-1/transfer', { form: { username: 'second15', stays: 'none' } }); await reply(other.b, mods[0]!, 'owner', 'yes'); await strong(other.user); assert.equal((await ask(other.b, 1)).status, 409);
});

test('a member whose account is closed is still listed, and can be removed', async () => {
  const a = await join('owner16'), m = await join('closed16'), { project } = await addMod(site, 'listed16', { owner: a.user }), at = '/account/mods/listed16/team'; await put(project, m.user, 'maintainer'); await site.db.one("update users set deleted_at = now(), closure = 'Spam.' where user_id = $1", [m.user]);
  assert.match(await text(a.b.go(at)), /Account closed/); assert.doesNotMatch(await text(site.browser().go('/mods/listed16')), /closed16/); await a.b.go(`${at}/remove`, { form: { user: String(m.user) } }); assert.deepEqual(await rows(project), []);
});

// On PGlite these run one after another. On a real Postgres, which the checks of a pull request use as well, they meet.
test('two things at once do not stop each other', async () => {
  const fine = async (...l: (() => Promise<Response>)[]) => { const got = await Promise.all(l.map((f) => f())); for (const r of got) assert.ok(r.status < 500, `${r.status}: ${(await r.text()).slice(0, 200)}`); };
  const mod = await join('mod17'); await site.db.one("update users set role = 'moderator' where user_id = $1", [mod.user]); const why = { rule: 'spam', why: 'Nothing but advertising.', mods: '1' };
  for (let n = 0; n < 4; n++) {
    site.s.cache = memoryCache(); const a = await join(`both17a${n}`), b = await join(`both17b${n}`), x = await join(`both17c${n}`), { project } = await addMod(site, `both17-${n}`, { owner: a.user }), at = `/account/mods/both17-${n}`, left = { sure: '1', mods: 'keep' };
    await put(project, x.user, 'maintainer'); await a.b.go(`${at}/transfer`, { form: { username: `both17b${n}`, stays: 'contributor' } });
    const say = (w: Browser) => w.go(`/mods/both17-${n}/comments`, { form: { body: 'Hello' } }); await fine(() => say(a.b), () => say(b.b), () => say(x.b), () => say(mod.b));
    const yes = () => b.b.go('/account/invitations', { form: { mod: String(project), as: 'owner', stays: 'contributor', answer: 'yes' } }), invite = () => a.b.go(`${at}/team/invite`, { form: { username: `both17b${n}`, role: 'contributor' } });
    if (n === 0) await fine(yes, () => a.b.go('/account/data/delete', { form: left })); if (n === 1) await fine(() => x.b.go('/account/data/delete', { form: left }), () => a.b.go('/account/data/delete', { form: left }));
    if (n === 2) await fine(invite, () => b.b.go('/account/data/delete', { form: left })); if (n === 3) await fine(yes, () => mod.b.go(`/moderation/user/${a.user}/close`, { form: why }), () => mod.b.go(`/moderation/user/${b.user}/close`, { form: why }));
    const who = await site.db.one("select p.status::text, u.deleted_at is not null and u.closure is not null as closed, u.deleted_at is null as open, exists (select 1 from project_members m join users v using (user_id) where m.project_id = p.project_id and m.role = 'maintainer' and v.deleted_at is null) as heir from projects p join users u on u.user_id = p.owner_id where project_id = $1", [project]);
    assert.ok(who!.open || (who!.closed ? who!.status === 'locked' : !who!.heir), `a mod nobody answers for: ${n} ${JSON.stringify(who)}`);
  }
});
test('My mods has the list and the grid, with what only its author needs', async () => {
  const { db } = site, { b, user } = await join('minelist'), one = await addMod(site, 'minepub', { name: 'Mine A' }), two = await addMod(site, 'minepriv', { name: 'Mine B' }), three = await addMod(site, 'minehelp', { name: 'Mine C' });
  await db.one("update projects set owner_id = $2, downloads = 50 where project_id = $1", [one.project, user]); await db.one("update projects set owner_id = $2, status = 'private', downloads = 70 where project_id = $1", [two.project, user]); await db.one("insert into project_members (project_id, user_id, role, accepted_at) values ($1, $2, 'contributor', now())", [three.project, user]);
  const page = async (q = '') => (await b.go(`/account/mods${q}`)).text(), l = await page('?sort=downloads'), rows = l.split('class="row"').slice(1); assert.match(l, /3 mods/); assert.deepEqual(rows.map((r) => /Mine [ABC]/.exec(r)![0]), ['Mine B', 'Mine A', 'Mine C']);
  const of = (n: string) => rows.find((r) => r.includes(n))!; assert.match(of('Mine B'), />Private</); assert.match(of('Mine B'), /\/account\/mods\/minepriv"[^>]*>Edit</); assert.match(of('Mine A'), />New version</); assert.doesNotMatch(of('Mine A'), />Private</); assert.match(of('Mine C'), />Contributor</); assert.match(of('Mine C'), />Team</); assert.doesNotMatch(of('Mine C'), />Edit<|>New version</); assert.doesNotMatch(l, />Follow<|Compare/);
  await b.go('/preferences/set', { form: { view: 'grid' } }); const g = await page('?sort=name'); assert.equal(g.split('class="held"').length, 4); assert.ok(g.indexOf('Mine A') < g.indexOf('Mine B') && g.indexOf('Mine B') < g.indexOf('Mine C')); assert.match(g, />Private</); assert.match(g, />Edit</); assert.equal((await b.go('/account/mods?sort=nonsense')).status, 200);
});
