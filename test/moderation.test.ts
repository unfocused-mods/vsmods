// Reports, and what moderators do about them: who may, what changes, who is told, what is logged and what can be undone.
import assert from 'node:assert/strict';
import { after, before, beforeEach, test } from 'node:test';
import { QUESTIONS } from '../src/catalogue/ai.ts';
import { hourly } from '../src/housekeeping.ts';
import type { Me } from '../src/auth/session.ts';
import { lockMod } from '../src/moderation.ts';
import { addRelease, type Declaration, type Upload } from '../src/publish/publish.ts';
import { memoryCache } from '../src/run/memory.ts';
import { addMod, makeSite, type Site } from './site.ts';

let site: Site;
before(async () => { site = await makeSite(() => new Response('', { status: 404 })); });
beforeEach(() => { site.s.cache = memoryCache(); });
after(() => site.close());

type Browser = ReturnType<Site['browser']>;
const text = async (r: Response | Promise<Response>) => (await r).text();
/** Somebody with an account. Moderators have also just used their passkey. */
async function join(handle: string, role = 'user'): Promise<{ b: Browser; user: number; email: string }> {
  const b = site.browser(), email = `${handle}@example.org`; await b.go('/sign-in/email', { form: { email } });
  assert.equal((await b.go(/(\/sign-in\/email\/\S+)/.exec(site.sent.at(-1)!.text)![1]!, { form: { handle, agree: '1' } })).status, 303);
  const user = (await site.db.one('select user_id from users where handle = $1', [handle]))!.user_id as number;
  if (role !== 'user') { await site.db.one('update users set role = $2::text::user_role where user_id = $1', [user, role]); await strong(user); }
  return { b, user, email };
}
const strong = (user: number) => site.db.one("update sessions set strong_until = now() + interval '10 minutes' where user_id = $1", [user]);
const say = async (project: number, user: number, body: string) => { const id = (await site.db.one('insert into comments (project_id, user_id, body_md) values ($1, $2, $3) returning comment_id', [project, user, body]))!.comment_id as number; await site.db.one('update projects set comment_count = comment_count + 1 where project_id = $1', [project]); return id; };
const mailTo = (email: string) => site.sent.filter((m) => m.to === email).at(-1)!;
const last = async (n = 1) => (await site.db.all('select actor_id::int as who, via, action, subject, subject_id::int as id, detail from audit_log order by entry_id desc limit $1', [n])).reverse();
const WHY = { rule: 'malware', why: 'It sends passwords to a stranger.' };
const info = async (id: string) => ((await (await site.browser().go(`/api/v2/mods/install-information?gv=1.22.8&ids=${id}`)).json()) as any).data[id];
const ANSWERS: Record<string, string | string[]> = { sexual: 'none', code: 'none', ...Object.fromEntries(QUESTIONS.map((q) => [`ai:${q.category}:${q.place}`, 'none'])) };

test('somebody reports a mod, and is told that it arrived and what was decided', async () => {
  const a = await join('maker1'), r = await join('reader1'), m = await join('mod1', 'moderator'), { project } = await addMod(site, 'reported', { owner: a.user, versions: [{ v: '1.0.0', games: ['1.22.8'] }, { v: '1.1.0', games: ['1.22.8'] }] });
  assert.match(await text(r.b.go('/mods/reported')), /href="\/report\?mod=reported"/); assert.doesNotMatch(await text(a.b.go('/mods/reported')), /\/report\?mod/, 'not to its author');
  const page = await text(r.b.go('/report?mod=reported')); assert.match(page, /Malware/); assert.match(page, /<option value="1\.0\.0"/);
  assert.match(await text(site.browser().go('/report?mod=reported')), /\/sign-in\?next=%2Freport%3Fmod%3Dreported/); assert.equal((await a.b.go('/report?mod=reported')).status, 409); assert.equal((await r.b.go('/report?mod=nothing')).status, 404);
  const good = { mod: 'reported', category: 'malicious', version: '1.0.0', body: 'The file setup.dll sends my password away.' };
  for (const [change, status] of [[{ body: 'Too short' }, 400], [{ category: 'nope' }, 400], [{ category: '' }, 400], [{ mod: 'nothing' }, 404]] as const) assert.equal((await r.b.go('/report', { form: { ...good, ...change } })).status, status);
  const sent = await r.b.go('/report', { form: good }); assert.equal(sent.status, 303); assert.match(await text(r.b.go(sent.headers.get('location')!)), /reader1@example\.org/);
  assert.match(mailTo(r.email).text, /was received/); assert.match(mailTo(r.email).text, /setup\.dll/); assert.equal((await r.b.go('/report', { form: good })).status, 409, 'once while it is open'); assert.equal((await site.browser().go('/report', { form: good })).status, 401);
  assert.equal((await r.b.go('/report', { form: { ...good, category: 'copyright', body: 'It is a copy of my own mod, Lanterns.' } })).status, 303);

  const list = await text(m.b.go('/moderation')); assert.match(list, new RegExp(`/moderation/project/${project}`)); assert.match(list, /Malware/);
  const at = `/moderation/project/${project}`, open = await text(m.b.go(at)); assert.match(open, /Version 1\.0\.0/); assert.match(open, /reader1/); const ids = [...open.matchAll(/name="report" value="(\d+)"/g)].map((x) => x[1]!); assert.equal(ids.length, 2);
  // one is upheld and the other dismissed; a report of something else cannot be answered from here
  const { project: other } = await addMod(site, 'innocent'); assert.equal((await m.b.go(`/moderation/project/${other}/reports`, { form: { report: ids, state: 'upheld', answer: 'Not this one' } })).status, 400);
  assert.equal((await m.b.go(`${at}/reports`, { form: { report: ids, state: 'upheld', answer: '' } })).status, 400); assert.equal((await m.b.go(`${at}/reports`, { form: { report: ids, state: 'maybe', answer: 'Long enough' } })).status, 400);
  const before = site.sent.length, rows = await site.db.all('select report_id::text as id, category from reports where subject_id = $1', [project]), of = (k: string) => rows.find((x) => x.category === k)!.id as string;
  assert.equal((await m.b.go(`${at}/reports`, { form: { report: of('malicious'), state: 'upheld', answer: 'The version is blocked.' } })).status, 303); assert.match(mailTo(r.email).text, /justified[^]*The version is blocked\.[^]*To object/); assert.equal((await m.b.go(`${at}/reports`, { form: { report: of('copyright'), state: 'dismissed', answer: 'Both are under the MIT licence.' } })).status, 303); assert.match(mailTo(r.email).text, /not justified/);
  assert.equal(site.sent.length, before + 2); assert.ok(!site.sent.slice(before).some((x) => x.to === a.email), 'the author hears nothing of who reported'); assert.deepEqual((await last(2)).map((x) => [x.who, x.action, x.detail.category]), [[m.user, 'report.uphold', 'malicious'], [m.user, 'report.dismiss', 'copyright']]);
  assert.doesNotMatch(await text(m.b.go('/moderation')), new RegExp(`${at}"`)); assert.match(await text(m.b.go('/moderation?show=closed')), new RegExp(`${at}"`)); assert.equal((await m.b.go(`${at}/reports`, { form: { report: ids, state: 'upheld', answer: 'A second time' } })).status, 409); assert.equal((await r.b.go('/report', { form: good })).status, 303, 'a new one after that');
});

test('comments and users are reported too, and a moderator does not decide their own report', async () => {
  const a = await join('maker2'), m = await join('mod2', 'moderator'), { project } = await addMod(site, 'talked', { owner: a.user }), id = await say(project, a.user, 'You are all *fools*');
  const form = await text(m.b.go(`/report?comment=${id}`)); assert.match(form, /<em>fools<\/em>/); assert.doesNotMatch(form, /Wrong AI usage/); assert.equal((await m.b.go('/report', { form: { comment: String(id), category: 'harassment', body: 'This insults everybody who reads it.' } })).status, 303); assert.equal((await m.b.go('/report', { form: { comment: String(id), category: 'malicious', body: 'This insults everybody who reads it.' } })).status, 400, 'not a reason for a comment');
  assert.equal((await m.b.go('/report', { form: { user: 'maker2', category: 'impersonation', body: 'This is not the real author of that mod.' } })).status, 303); assert.equal((await a.b.go('/report?user=maker2')).status, 409); assert.match(await text(m.b.go('/users/maker2')), /\/report\?user=maker2/);
  const report = (await site.db.one("select report_id::text as id from reports where subject = 'comment' and subject_id = $1", [id]))!.id as string, answer = { form: { report, state: 'upheld', answer: 'It was removed.' } }; assert.equal((await m.b.go(`/moderation/comment/${id}/reports`, answer)).status, 409);
  const boss = await join('boss2', 'admin'); assert.equal((await boss.b.go(`/moderation/comment/${id}/reports`, answer)).status, 303);
  // what was reported can be gone by then
  await site.db.one("insert into reports (reporter_id, subject, subject_id, category, body) values ($1, 'comment', $2, 'spam', 'An advertisement for another game')", [boss.user, id]); await site.db.one('delete from comments where comment_id = $1', [id]);
  assert.match(await text(m.b.go('/moderation')), /Deleted/); const gone = await text(m.b.go(`/moderation/comment/${id}`)); assert.match(gone, /It was deleted/); assert.match(gone, /An advertisement/); assert.equal((await m.b.go('/moderation/comment/999999')).status, 404);
});

test('the pages are for moderators who have just confirmed who they are', async () => {
  const u = await join('nobody3'), m = await join('mod3', 'moderator'), { project } = await addMod(site, 'quietmod'), at = `/moderation/project/${project}`;
  for (const b of [u.b, site.browser()]) { for (const path of ['/moderation', '/moderation?show=closed', '/moderation/log', '/moderation/people', '/moderation/find?q=quietmod', at, `${at}/correct`]) assert.equal((await b.go(path)).status, 404, path); for (const act of ['lock', 'unlock', 'block', 'unblock', 'release', 'correct', 'reports']) assert.equal((await b.go(`${at}/${act}`, { form: WHY })).status, 404, act); }
  assert.match(await text(m.b.go('/')), /href="\/moderation"/); assert.doesNotMatch(await text(u.b.go('/mods/quietmod')), /\/moderation/); assert.match(await text(m.b.go('/mods/quietmod')), new RegExp(at)); assert.match((await m.b.go('/moderation')).headers.get('cache-control')!, /no-cache/);
  await site.db.one('update sessions set strong_until = null where user_id = $1', [m.user]); const r = await m.b.go(at); assert.equal(r.status, 302); assert.match(r.headers.get('location')!, /^\/confirm\?next=%2Fmoderation/); assert.equal((await m.b.go(`${at}/lock`, { form: WHY })).status, 403); assert.equal((await site.db.one('select status::text from projects where project_id = $1', [project]))!.status, 'published');
  await strong(m.user); for (const bad of [{}, { rule: 'malware' }, { why: 'A reason that is long enough' }, { rule: 'mood', why: 'A reason that is long enough' }]) assert.equal((await m.b.go(`${at}/lock`, { form: bad as Record<string, string> })).status, 400); assert.equal((await m.b.go(`${at}/close`, { form: WHY })).status, 404, 'a mod is not closed');
  for (const q of ['quietmod', 'https://test.example/mods/quietmod?x=1', 'nobody3', 'NOBODY3']) assert.equal((await m.b.go(`/moderation/find?q=${encodeURIComponent(q)}`)).status, 302, q); assert.equal((await m.b.go('/moderation/find?q=zzz')).status, 404);
});

test('a mod is locked, still edited by its author, and unlocked as it was', async () => {
  const a = await join('maker4'), m = await join('mod4', 'moderator'), { project, files } = await addMod(site, 'lockme', { owner: a.user, status: 'unlisted' }), at = `/moderation/project/${project}`, guest = site.browser();
  const key = `gallery/${'a'.repeat(8)}.png`; await site.s.files.put(`images/${key}`, new Uint8Array([1, 2, 3]), 10); await site.db.one("insert into project_images (project_id, object_key, role, width, height) values ($1, $2, 'card', 1, 1)", [project, key]); assert.equal((await guest.go(`/images/${key}`)).status, 200); const stored = `files/${'b'.repeat(64)}/lockme.zip`; await site.s.files.put(stored, new Uint8Array([1]), 10); await site.db.one('update release_files set object_key = $2 where file_id = $1', [Object.values(files)[0], stored]); assert.equal((await guest.go(`/${stored}`)).status, 200);
  assert.equal((await m.b.go(`${at}/lock`, { form: WHY })).headers.get('location'), `${at}?told=sent`); const mail = mailTo(a.email); assert.match(mail.subject, /lockme was locked/); for (const x of [/Malware or harmful code/, /policies\/content#banned/, /sends passwords to a stranger/, /To object/]) assert.match(mail.text, x);
  assert.deepEqual(await last(), [{ who: m.user, via: 'session', action: 'project.lock', subject: 'project', id: project, detail: WHY }]);
  for (const path of ['/mods/lockme', `/images/${key}`, `/${stored}`, `/download/${Object.values(files)[0]}`]) assert.equal((await guest.go(path)).status, 404, path); assert.match((await info('lockme')).retractionReason, /locked by a moderator/);
  // its author sees why, sees the pictures and can put it right, but cannot unlock it
  assert.match(await text(a.b.go('/mods/lockme')), /Locked by a moderator: It sends passwords/); const own = await a.b.go(`/images/${key}`); assert.equal(own.status, 200); assert.equal(own.headers.get('cache-control'), 'private, no-store'); assert.equal((await m.b.go(`/images/${key}`)).status, 200);
  const edit = await text(a.b.go('/account/mods/lockme')); assert.match(edit, /Locked by a moderator: It sends/); assert.doesNotMatch(edit, /name="visibility"/);
  const saved = await a.b.go('/account/mods/lockme', { form: { name: 'Lock me', summary: 'Put right', category: 'storage', source: 'public', source_url: 'https://example.org/x', licence: 'MIT', body: 'New', visibility: 'published', apply: 'current', ...ANSWERS } }); assert.equal(saved.status, 303, await saved.text()); assert.deepEqual(await site.db.one('select status::text, summary from projects where project_id = $1', [project]), { status: 'locked', summary: 'Put right' });
  assert.equal((await m.b.go(`${at}/lock`, { form: WHY })).status, 409); assert.equal((await m.b.go(`${at}/unlock`, { form: { why: 'Thank you for removing it.' } })).status, 303); assert.match(mailTo(a.email).text, /unlocked[^]*Thank you/);
  assert.deepEqual(await site.db.one('select status::text, locked_from, lock_reason from projects where project_id = $1', [project]), { status: 'unlisted', locked_from: null, lock_reason: null }); assert.equal((await guest.go(`/images/${key}`)).status, 200); assert.equal((await guest.go(`/${stored}`)).status, 200); assert.equal((await m.b.go(`${at}/unlock`, { form: {} })).status, 409); assert.equal((await last())[0]!.action, 'project.unlock');
});

test('a version is blocked and unblocked, and one that its author had retracted stays so', async () => {
  const a = await join('maker5'), m = await join('mod5', 'moderator'), { project } = await addMod(site, 'blockme', { owner: a.user, versions: [{ v: '1.0.0', games: ['1.22.8'] }, { v: '1.1.0', games: ['1.22.8'], state: 'retracted', why: 'Eats chests' }, { v: '1.2.0', games: ['1.22.8'] }] }), at = `/moderation/project/${project}`;
  const ids = Object.fromEntries((await site.db.all('select version, release_id::int as id from releases where project_id = $1', [project])).map((r) => [r.version, r.id])), block = (v: string) => m.b.go(`${at}/block`, { form: { version: String(ids[v]), ...WHY } }), state = async (v: string) => Object.values((await site.db.one('select state::text, retraction from releases where release_id = $1', [ids[v]]))!);
  assert.equal((await block('1.2.0')).status, 303); assert.deepEqual(await state('1.2.0'), ['blocked', WHY.why]); assert.match(mailTo(a.email).text, /blocked version 1\.2\.0/); assert.equal((await info('blockme')).fileName, 'blockme_1.0.0.zip', 'the one before it is offered'); assert.equal((await site.db.one('select current_release::int as r from projects where project_id = $1', [project]))!.r, ids['1.0.0']);
  const forced = ((await (await site.browser().go('/api/v2/mods/install-information?gv=1.22.8&ids=blockme@1.2.0')).json()) as any).data.blockme ?? {}; assert.equal(forced.errorCode, 4102); assert.equal(forced.retractionReason, WHY.why);
  assert.equal((await block('1.1.0')).status, 303); assert.equal((await block('1.1.0')).status, 409); assert.equal((await m.b.go(`${at}/unblock?version=${ids['1.1.0']}`, { form: {} })).status, 303); assert.deepEqual(await state('1.1.0'), ['retracted', 'Eats chests']);
  assert.equal((await m.b.go(`${at}/unblock?version=${ids['1.2.0']}`, { form: { why: 'It was a mistake.' } })).status, 303); assert.deepEqual(await state('1.2.0'), ['public', null]); assert.match(mailTo(a.email).text, /It was a mistake/); assert.equal((await info('blockme')).fileName, 'blockme_1.2.0.zip');
  const { project: other } = await addMod(site, 'bystander'); assert.equal((await m.b.go(`/moderation/project/${other}/block`, { form: { version: String(ids['1.2.0']), ...WHY } })).status, 404, 'a version of another mod'); assert.deepEqual((await last(1)).map((x) => [x.who, x.action, x.detail]), [[m.user, 'release.unblock', { why: 'It was a mistake.' }]]);
});

test('a declaration is corrected, stays as it is, and is given back', async () => {
  const a = await join('maker6'), m = await join('mod6', 'moderator'), { project } = await addMod(site, 'fibber', { owner: a.user, versions: [{ v: '1.0.0', games: ['1.22.8'] }, { v: '1.1.0', games: ['1.22.8'] }] }), at = `/moderation/project/${project}`, page = await text(m.b.go(`${at}/correct`)), version = /name="version" value="(\d+)"/.exec(page)![1]!;
  const same = { version, source: 'public', source_url: 'https://example.org/x', licence: 'MIT', apply: 'all', why: 'The icons are generated.', ...ANSWERS }; assert.equal((await m.b.go(`${at}/correct`, { form: same })).status, 400, 'nothing is different'); assert.equal((await m.b.go(`${at}/correct`, { form: { ...same, code: 'majority_ai', provider: 'anthropic', why: '' } })).status, 400);
  const fixed = await m.b.go(`${at}/correct`, { form: { ...same, source: 'closed', source_url: '', code: 'majority_ai', provider: 'anthropic' } }); assert.equal(fixed.status, 303, await fixed.text());
  const mail = mailTo(a.email).text; for (const x of [/Source and licence/, /1\.1\.0, 1\.0\.0|1\.0\.0, 1\.1\.0/, /False declaration/, /The icons are generated/]) assert.match(mail, x);
  const rows = await site.db.all('select d.code::text, d.correction, d.corrected_by::int as by, d.declared_by from ai_disclosures d join releases r using (release_id) where r.project_id = $1', [project]); assert.deepEqual(rows, Array(2).fill({ code: 'majority_ai', correction: 'The icons are generated.', by: m.user, declared_by: null })); assert.notEqual(BigInt((await site.db.one('select labels from projects where project_id = $1', [project]))!.labels), 0n);
  assert.match(await text(site.browser().go('/mods/fibber/ai')), /Corrected by a moderator: The icons are generated/); assert.deepEqual((await site.db.all("select distinct action, actor_id::int as who from audit_log where action in ('disclosure.correct', 'source.correct', 'disclosure.change') and (subject_id = $1 or subject = 'release') and actor_id = $2 order by 1", [project, m.user])).map((x) => x.action), ['disclosure.change', 'disclosure.correct', 'source.correct']);
  // its author can change the rest, and not these
  const edit = await text(a.b.go('/account/mods/fibber')); assert.doesNotMatch(edit, /name="source"|name="licence"|name="code"/); const mine = { name: 'Fibber', summary: 'Honest', category: 'storage', source: 'public', source_url: 'https://example.org/x', licence: 'MIT', body: 'x', visibility: 'published', apply: 'current' }; const r = await a.b.go('/account/mods/fibber', { form: mine }); assert.equal(r.status, 303, await r.text()); assert.deepEqual(await site.db.one('select summary, source_access::text, source_url from projects where project_id = $1', [project]), { summary: 'Honest', source_access: 'closed', source_url: null }); assert.equal((await a.b.go('/account/mods/fibber', { form: { ...mine, ...ANSWERS } })).status, 403);
  assert.equal((await m.b.go(`${at}/release`, { form: {} })).status, 303); assert.match(mailTo(a.email).text, /You can change what you declare/); assert.equal((await a.b.go('/account/mods/fibber', { form: { ...mine, ...ANSWERS } })).status, 303); assert.equal((await site.db.one('select source_access::text as x from projects where project_id = $1', [project]))!.x, 'public'); assert.equal((await m.b.go(`${at}/release`, { form: {} })).status, 409);
});

test('a comment is removed and restored', async () => {
  const a = await join('maker7'), w = await join('writer7'), m = await join('mod7', 'moderator'), { project } = await addMod(site, 'chatty', { owner: a.user }), one = await say(project, w.user, 'Buy gold at my shop'), two = await say(project, w.user, 'I take this back'), count = async () => Number((await site.db.one('select comment_count as n from projects where project_id = $1', [project]))!.n);
  assert.equal((await m.b.go(`/moderation/comment/${one}/remove`, { form: { rule: 'spam', why: 'An advertisement.' } })).status, 303); assert.equal(await count(), 1); assert.match(mailTo(w.email).text, /Spam or advertising[^]*An advertisement\.[^]*Buy gold/); const removed = await text(m.b.go(`/moderation/comment/${one}`)); assert.match(removed, /An advertisement/); assert.match(removed, /Restore comment/);
  assert.equal((await m.b.go(`/moderation/comment/${one}/restore`, { form: {} })).status, 303); assert.equal(await count(), 2); assert.match(mailTo(w.email).subject, /is back/); assert.match(await text(site.browser().go('/mods/chatty/comments')), /Buy gold/);
  // what its writer or the mod's author took away is not for a moderator to bring back
  assert.equal((await w.b.go(`/mods/chatty/comments/${two}/remove`, { form: {} })).status, 303); assert.equal((await a.b.go(`/mods/chatty/comments/${one}/remove`, { form: {} })).status, 303); for (const id of [one, two]) { assert.equal((await m.b.go(`/moderation/comment/${id}/restore`, { form: {} })).status, 409); assert.doesNotMatch(await text(m.b.go(`/moderation/comment/${id}`)), /Restore comment/); }
  assert.equal((await w.b.go(`/moderation/comment/${one}/restore`, { form: {} })).status, 404);
});

test('an account is closed with what it published, and opened again', async () => {
  const bad = await join('spammer8'), m = await join('mod8', 'moderator'), { project } = await addMod(site, 'spamware', { owner: bad.user }), { project: theirs } = await addMod(site, 'victim'), said = await say(theirs, bad.user, 'Visit my page'), at = `/moderation/user/${bad.user}`; await site.db.one("update users set bio = 'Cheap gold', website = 'https://gold.example' where user_id = $1", [bad.user]);
  const look = await text(m.b.go(at)); for (const x of [/spamware/, /Visit my page/, /Cheap gold/, /Close account/]) assert.match(look, x); assert.doesNotMatch(look, /spammer8@example\.org/, 'the email address is not for moderators'); assert.doesNotMatch(look, /name="role"/);
  assert.equal((await m.b.go(`${at}/reset`, { form: { rule: 'spam', why: 'An advertisement.' } })).status, 303); assert.deepEqual(Object.values((await site.db.one('select bio, website, avatar, display_name from users where user_id = $1', [bad.user]))!), ['', '', '', 'spammer8']); assert.match(mailTo(bad.email).subject, /profile was reset/);
  assert.equal((await m.b.go(`${at}/close`, { form: { rule: 'spam', why: 'Nothing but advertisements.', mods: '1', comments: '1' } })).status, 303); assert.match(mailTo(bad.email).text, /closed the vsmods account spammer8[^]*mods are locked[^]*comments were removed[^]*Nothing but/);
  assert.equal((await site.db.one('select status::text from projects where project_id = $1', [project]))!.status, 'locked'); assert.equal((await site.db.one('select hidden_at is not null and removal is not null as x from comments where comment_id = $1', [said]))!.x, true); assert.equal(Number((await site.db.one('select comment_count as n from projects where project_id = $1', [theirs]))!.n), 0);
  assert.deepEqual((await last(3)).map((x) => [x.who, x.action]), [[m.user, 'user.close'], [m.user, 'project.lock'], [m.user, 'comment.remove']]);
  // signed out, and the link that is sent says why it does not sign in
  assert.equal((await bad.b.go('/account')).status, 302); assert.match(await text(site.browser().go('/users/spammer8')), /Account closed/); const b = site.browser(); await b.go('/sign-in/email', { form: { email: bad.email } }); const link = /(\/sign-in\/email\/\S+)/.exec(mailTo(bad.email).text)![1]!, no = await b.go(link); assert.equal(no.status, 403); assert.match(await no.text(), /closed by a moderator[^]*Nothing but/); assert.equal((await b.go(link, { form: { handle: 'again8', agree: '1' } })).status, 403); assert.equal((await m.b.go(`${at}/close`, { form: WHY })).status, 409);
  assert.equal((await m.b.go(`${at}/reopen`, { form: {} })).status, 303); await b.go('/sign-in/email', { form: { email: bad.email } }); assert.equal((await b.go(/(\/sign-in\/email\/\S+)/.exec(mailTo(bad.email).text)![1]!, { form: {} })).status, 303); assert.equal((await b.go('/account')).status, 200); assert.equal((await site.db.one('select status::text from projects where project_id = $1', [project]))!.status, 'locked', 'the mod is decided on its own');
  const gone = await join('leaver8'); await site.db.one("update users set handle = 'deleted-' || user_id, email = null, deleted_at = now() where user_id = $1", [gone.user]); assert.equal((await m.b.go(`/moderation/user/${gone.user}/reopen`, { form: {} })).status, 404, 'an account that its owner deleted');
});

test('moderators do not decide about themselves or each other, and only an admin gives roles', async () => {
  const one = await join('mod9', 'moderator'), two = await join('mod9b', 'moderator'), boss = await join('boss9', 'admin'), u = await join('user9'), { project } = await addMod(site, 'modsown', { owner: one.user }), said = await say(project, two.user, 'A remark'), role = (b: Browser, id: number, to: string) => b.go(`/moderation/user/${id}/role`, { form: { role: to } });
  assert.equal((await one.b.go(`/moderation/project/${project}/lock`, { form: WHY })).status, 403); assert.equal((await one.b.go(`/moderation/comment/${said}/remove`, { form: WHY })).status, 403); assert.equal((await one.b.go(`/moderation/user/${two.user}/close`, { form: WHY })).status, 403); assert.equal((await one.b.go(`/moderation/user/${one.user}/close`, { form: WHY })).status, 403);
  assert.equal((await role(one.b, u.user, 'moderator')).status, 404); assert.equal((await role(boss.b, u.user, 'king')).status, 400); assert.equal((await role(boss.b, boss.user, 'user')).status, 403, 'or a site could be left without one'); assert.equal((await boss.b.go(`/moderation/user/${boss.user}/close`, { form: WHY })).status, 409);
  assert.equal((await role(boss.b, u.user, 'moderator')).status, 303); assert.deepEqual((await last()).map((x) => [x.who, x.action, x.detail]), [[boss.user, 'user.role', { from: 'user', to: 'moderator' }]]); assert.match(await text(boss.b.go('/moderation/people')), /user9[^]*cannot act/);
  assert.equal((await boss.b.go(`/moderation/user/${two.user}/close`, { form: WHY })).status, 303); assert.deepEqual((await last(2)).map((x) => x.action), ['user.role', 'user.close']); assert.equal((await two.b.go('/moderation')).status, 404);
  const log = await text(boss.b.go('/moderation/log')); for (const x of [/Closed account/, /Changed role/, /boss9/, /Malware or harmful code/]) assert.match(log, x);
});

test('an email that cannot be sent is said, and the decision stands', async () => {
  const a = await join('maker10'), m = await join('mod10', 'moderator'), { project } = await addMod(site, 'nomail', { owner: a.user }), at = `/moderation/project/${project}`, { mail } = site.s; site.s.mail = { send: async () => { throw new Error('offline'); } };
  try { assert.equal((await m.b.go(`${at}/lock`, { form: WHY })).headers.get('location'), `${at}?told=failed`); } finally { site.s.mail = mail; } assert.match(await text(m.b.go(`${at}?told=failed`)), /could not be sent/); assert.equal((await site.db.one('select status::text from projects where project_id = $1', [project]))!.status, 'locked');
  const { project: orphan } = await addMod(site, 'noaddress'); assert.match((await m.b.go(`/moderation/project/${orphan}/lock`, { form: WHY })).headers.get('location')!, /told=none/);
});

test('the operator hears of new reports once', async () => {
  const r = await join('reader11'); await addMod(site, 'newsworthy'); await site.db.one('update reports set told_at = now()'); site.s.config.operator.contact = 'operator@example.org';
  try {
    await r.b.go('/report', { form: { mod: 'newsworthy', category: 'malicious', body: 'This one is a virus, look at it.' } }); await hourly(site.s); const l = () => site.sent.filter((m) => m.to === 'operator@example.org'); assert.equal(l().length, 1); assert.match(l()[0]!.subject, /1 new report, malware/); assert.doesNotMatch(l()[0]!.text, /virus/); await hourly(site.s); assert.equal(l().length, 1);
  } finally { site.s.config.operator.contact = null; }
});

/** Something happens between what a page has read and what it writes. */
const meanwhile = (work: () => Promise<unknown>) => { const { db } = site.s, { tx } = db; db.tx = async (w) => { db.tx = tx; await work(); return tx.call(db, w) as never; }; };
const fields = (more: object = {}) => ({ name: 'Racer', summary: 'Mine', category: 'storage', source: 'public', source_url: 'https://example.org/x', licence: 'MIT', body: 'x', visibility: 'published', apply: 'current', ...more });

test('what a moderator decides while the author is saving stays', async () => {
  const a = await join('maker12'), m = await join('mod12', 'moderator'), { project } = await addMod(site, 'racer', { owner: a.user }), is = () => site.db.one('select status::text, source_access::text as source, locked_from, name from projects where project_id = $1', [project]), me = { user_id: m.user, role: 'moderator' } as Me; await strong(a.user);
  meanwhile(() => lockMod(site.s, me, project, WHY)); assert.equal((await a.b.go('/account/mods/racer', { form: fields(ANSWERS) })).status, 303); assert.deepEqual(await is(), { status: 'locked', source: 'public', locked_from: 'published', name: 'Racer' });
  await m.b.go(`/moderation/project/${project}/unlock`, { form: {} }); meanwhile(() => lockMod(site.s, me, project, WHY)); assert.equal((await a.b.go('/account/mods/racer/delete', { form: {} })).status, 403); assert.equal((await is())!.status, 'locked');
  meanwhile(async () => { await m.b.go(`/moderation/project/${project}/unlock`, { form: {} }); }); assert.equal((await a.b.go('/account/mods/racer', { form: fields(ANSWERS) })).status, 303); assert.equal((await is())!.status, 'published', 'and the other way round');
  meanwhile(() => site.db.one("update projects set source_access = 'closed', source_url = null, source_correction = 'Not true' where project_id = $1", [project])); assert.equal((await a.b.go('/account/mods/racer', { form: fields(ANSWERS) })).status, 303); assert.equal((await is())!.source, 'closed'); assert.match(await text(site.browser().go('/mods/racer/ai')), /Source and licence corrected by a moderator: Not true/);
});

test('new versions keep what a moderator corrected', async () => {
  const a = await join('maker13'), m = await join('mod13', 'moderator'), { project } = await addMod(site, 'insister', { owner: a.user }), at = `/moderation/project/${project}`, version = /name="version" value="(\d+)"/.exec(await text(m.b.go(`${at}/correct`)))![1]!; await strong(a.user);
  const none: Declaration = { sexual: ['none'], code: 'none', providers: [], other: '', notes: '', answers: QUESTIONS.map((q) => ({ category: q.category, place: q.place, methods: ['none'] })) } as never, labels = async () => BigInt((await site.db.one('select labels from projects where project_id = $1', [project]))!.labels);
  const add = (v: string) => site.db.tx((t) => addRelease(site.s, t, { user_id: a.user } as Me, project, { upload_id: crypto.randomUUID(), file_name: `insister_${v}.zip`, object_key: '', size_bytes: 9, sha256: crypto.getRandomValues(new Uint8Array(32)), info: { id: 'insister', version: v, compiled: false, programs: [], dependencies: [] } } as unknown as Upload, ['1.22.8'], '', none, 'published'));
  assert.equal((await m.b.go(`${at}/correct`, { form: { version, source: 'public', source_url: 'https://example.org/x', licence: 'MIT', why: 'It is generated.', ...ANSWERS, code: 'entirely_ai', provider: 'openai' } })).status, 303); const wrong = await labels(); assert.notEqual(wrong, 0n); assert.match(mailTo(a.email).text, /also apply to new versions/);
  const page = await text(a.b.go('/account/mods/insister/release')); assert.match(page, /Corrected by a moderator: It is generated/); assert.doesNotMatch(page, /name="code"/);
  const id = await add('2.0.0'); assert.equal(await labels(), wrong); assert.deepEqual(await site.db.one('select code::text, correction, corrected_by::int as by from ai_disclosures where release_id = $1', [id]), { code: 'entirely_ai', correction: 'It is generated.', by: m.user });
  assert.equal((await m.b.go(`${at}/release`, { form: {} })).status, 303); await add('3.0.0'); assert.equal(await labels(), 0n);
});

test('a moderator neither sees nor decides reports about themselves or another moderator', async () => {
  const r = await join('reader14'), one = await join('mod14', 'moderator'), two = await join('mod14b', 'moderator'), boss = await join('boss14', 'admin'), { project } = await addMod(site, 'modmade', { owner: one.user }), at = `/moderation/project/${project}`;
  assert.equal((await r.b.go('/report', { form: { mod: 'modmade', category: 'malicious', body: 'This one steals passwords, I think.' } })).status, 303); const id = (await site.db.one('select report_id::text as id from reports where subject_id = $1 and reporter_id = $2', [project, r.user]))!.id as string, answer = { form: { report: id, state: 'dismissed', answer: 'Nothing to see here.' } };
  for (const x of [one, two]) { const page = await text(x.b.go(at)); assert.doesNotMatch(page, /reader14|steals passwords/); assert.match(page, /Another moderator has to decide/); assert.equal((await x.b.go(`${at}/reports`, answer)).status, 403); }
  assert.match(await text(boss.b.go(at)), /reader14/); assert.equal((await boss.b.go(`${at}/reports`, answer)).status, 303);
  // and what an admin decided about a moderator is not undone by another
  const said = await say(project, two.user, 'Rubbish'); assert.equal((await boss.b.go(`/moderation/comment/${said}/remove`, { form: WHY })).status, 303); assert.equal((await one.b.go(`/moderation/comment/${said}/restore`, { form: {} })).status, 403); assert.equal((await site.db.one('select hidden_at is null as x from comments where comment_id = $1', [said]))!.x, false);
  assert.equal((await boss.b.go(`/moderation/user/${two.user}/close`, { form: WHY })).status, 303); assert.equal((await one.b.go(`/moderation/user/${two.user}/reopen`, { form: {} })).status, 403); assert.equal((await boss.b.go(`/moderation/user/${two.user}/reopen`, { form: {} })).status, 303);
  // somebody on the team of a mod is not neutral either
  const { project: shared } = await addMod(site, 'sharedmod'); await site.db.one("insert into project_members (project_id, user_id, role, accepted_at) values ($1, $2, 'maintainer', now())", [shared, one.user]); assert.equal((await one.b.go(`/moderation/project/${shared}/lock`, { form: WHY })).status, 403);
});

test('an admin deletes a mod for good', async () => {
  const a = await join('maker15'), m = await join('mod15', 'moderator'), boss = await join('boss15', 'admin'), { project } = await addMod(site, 'goneforgood', { owner: a.user }), at = `/moderation/project/${project}`;
  assert.doesNotMatch(await text(m.b.go(at)), /\/delete"/); assert.equal((await m.b.go(`${at}/delete`, { form: WHY })).status, 403); assert.equal((await boss.b.go(`${at}/delete`, { form: {} })).status, 400); assert.match(await text(boss.b.go(at)), /\/delete"/);
  const gone = await boss.b.go(`${at}/delete`, { form: WHY }); assert.equal(gone.status, 303); assert.match(await text(boss.b.go(gone.headers.get('location')!)), /It was deleted/); assert.equal(await site.db.one('select 1 from projects where project_id = $1', [project]), undefined); assert.match(mailTo(a.email).text, /deleted your mod goneforgood[^]*Malware[^]*To object/);
  assert.deepEqual((await last()).map((x) => [x.who, x.action, x.detail.rule]), [[boss.user, 'project.delete', 'malware']]); const log = await text(boss.b.go('/moderation/log')); assert.match(log, /Deleted<\/b>[^]{0,120}goneforgood/);
});

test('a closed account publishes nothing afterwards, and the log outlives a moderator', async () => {
  const a = await join('maker16'), m = await join('mod16', 'moderator'), { project } = await addMod(site, 'halfway', { owner: a.user }); await site.db.one("insert into imports (project_id, user_id, kind, position, url, file_name) values ($1, $2, 'file', 1, 'https://example.org/a.zip', 'a.zip')", [project, a.user]);
  assert.equal((await m.b.go(`/moderation/user/${a.user}/close`, { form: { ...WHY, mods: '1' } })).status, 303); assert.equal(await site.db.one('select 1 from imports where user_id = $1', [a.user]), undefined);
  const logged = () => site.db.all("select 1 from audit_log where actor_id = $1 and action = 'user.close'", [m.user]); assert.equal((await logged()).length, 1); const { deleteAccount } = await import('../src/auth/delete.ts'); await deleteAccount(site.s, m.user, 'remove'); assert.equal((await logged()).length, 1);
});

test('reports are announced although something else fails, and removed comments are kept for as long as an objection is open', async () => {
  const r = await join('reader17'), m = await join('mod17', 'moderator'), { project } = await addMod(site, 'seventeen'), one = await say(project, r.user, 'Removed by a moderator'), two = await say(project, r.user, 'Deleted by its writer'), { remove } = site.s.files; await site.db.one('update reports set told_at = now()');
  await m.b.go(`/moderation/comment/${one}/remove`, { form: WHY }); await r.b.go(`/mods/seventeen/comments/${two}/remove`, { form: {} }); const age = (days: number) => site.db.one("update comments set hidden_at = now() - make_interval(days => $2) where project_id = $1", [project, days]), left = async () => (await site.db.all('select comment_id::int as id from comments where project_id = $1', [project])).map((x) => x.id);
  await age(40); await hourly(site.s); assert.deepEqual(await left(), [one]); await age(200); await hourly(site.s); assert.deepEqual(await left(), []);
  await r.b.go('/report', { form: { mod: 'seventeen', category: 'spam', body: 'Nothing but advertisements in here.' } }); await site.db.one("insert into file_removals (object_key) values ('files/stuck.zip')"); site.s.config.operator.contact = 'operator@example.org'; site.s.files.remove = async () => { throw new Error('storage is down'); };
  try { await hourly(site.s).catch(() => {}); assert.match(mailTo('operator@example.org').subject, /1 new report/); } finally { site.s.files.remove = remove; site.s.config.operator.contact = null; await site.db.one('delete from file_removals'); }
});

test('a name is one line', async () => {
  const a = await join('maker18'); await addMod(site, 'liner', { owner: a.user }); assert.equal((await a.b.go('/account/mods/liner', { form: fields({ name: 'Nice\r\nBcc: x@example.org', ...ANSWERS }) })).status, 303); assert.equal((await site.db.one("select name from projects where slug = 'liner'"))!.name, 'Nice Bcc: x@example.org');
});
