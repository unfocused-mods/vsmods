// What people are told about, who is told, when it counts as read, and the emails about it.
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { hourly } from '../src/housekeeping.ts';
import { parseVersion } from '../src/lib/version.ts';
import { announce, sendSummaries } from '../src/notify.ts';
import { addMod, makeSite, type Site } from './site.ts';

let site: Site; before(async () => { site = await makeSite(); }); after(() => site.close());
type Browser = ReturnType<Site['browser']>;
const text = async (r: Response | Promise<Response>) => (await r).text();
async function join(handle: string): Promise<{ b: Browser; user: number; email: string }> {
  const b = site.browser(), email = `${handle}@example.org`; await b.go('/sign-in/email', { form: { email, next: '/' } }); const link = /http:\/\/localhost:8787(\/sign-in\/email\/\S+)/.exec(site.sent.at(-1)!.text)![1]!;
  const r = await b.go(link, { form: { handle, agree: '1' } }); assert.equal(r.status, 303, await r.text()); return { b, email, user: (await site.db.one('select user_id from users where handle = $1', [handle]))!.user_id as number };
}
const bell = async (b: Browser) => { const t = await text(b.go('/popular')); assert.match(t, /id="unread"/); return Number(/id="unread"[^>]*>(\d+)/.exec(t)![1]); };
const page = (b: Browser) => text(b.go('/account/notifications')), titles = async (b: Browser) => [...(await page(b)).matchAll(/<a class="n" href="([^"]+)">([^<]+)<\/a>/g)].map((m) => m[2]!.replace(/&#39;/g, "'"));
const say = async (b: Browser, mod: string, body: string, o: Record<string, string> = {}) => { site.s.cache = (await import('../src/run/memory.ts')).memoryCache(); const r = await b.go(`/mods/${mod}/comments`, { form: { body, ...o }, headers: { accept: 'application/json' } }); assert.equal(r.status, 200, await r.clone().text()); return (await r.json() as { id: number }).id; };
/** A further version, as publishing makes one. */
async function version(project: number, id: string, v: string, at?: string): Promise<number> {
  const { db } = site, r = (await db.one("insert into releases (project_id, identifier, version, version_key, sexual_content) values ($1, $2, $3, $4, '{none}') returning release_id", [project, id, v, parseVersion(v)]))!.release_id as number; await db.one('insert into release_files (release_id, file_name, object_key, size_bytes, sha256, signature) values ($1, $2, $2, 10, $3, $3)', [r, `${id}_${v}.zip`, new Uint8Array(32).fill(1)]);
  await db.one("insert into release_game_versions (release_id, game_version) values ($1, '1.22.8')", [r]); await db.one("insert into ai_disclosures (release_id, code) values ($1, 'none')", [r]); await db.one("insert into ai_answers select $1, category, place, '{none}' from ai_questions", [r]); await db.one('select make_public($1)', [r]); if (at) await db.one('update releases set public_at = $2 where release_id = $1', [r, at]); return r;
}
const follow = (b: Browser, project: number, ring = false) => b.go('/follow', { form: { [ring ? 'ring' : 'project']: String(project) } });

test('a new version is told to those who follow the mod', async () => {
  const fan = await join('fan'), muted = await join('muted'), off = await join('offish'), gone = await join('gonefan'), own = await join('maker'), m = await addMod(site, 'lamp', { name: 'Lamp', owner: own.user }); await site.db.one('update releases set announced_at = now()'); await site.db.one("insert into project_images (project_id, object_key, role, width, height) values ($1, 'lamp.png', 'card', 300, 200)", [m.project]);
  for (const x of [fan, muted, off, gone, own]) assert.equal((await follow(x.b, m.project)).status, 303); assert.equal((await follow(muted.b, m.project, true)).status, 303); assert.match(await text(muted.b.go('/mods/lamp')), /class="btn ring"[^>]*aria-pressed="false"/); assert.equal((await follow(fan.b, (await addMod(site, 'unfollowed')).project, true)).status, 404);
  assert.equal((await off.b.go('/account/notifications/settings', { form: { release: 'off', comment: 'site', bug: 'site', reply: 'site', often: 'day' } })).status, 303); await site.db.one('update users set deleted_at = now() where user_id = $1', [gone.user]);
  const v = await version(m.project, 'lamp', '1.1.0'); assert.equal(await announce(site.db, m.project), 1); assert.equal(await announce(site.db, m.project), 0, 'once');
  assert.deepEqual(await titles(fan.b), ['New version of Lamp: 1.1.0']); assert.match(await page(fan.b), /images\/lamp\.png/); assert.equal(await bell(fan.b), 1); for (const x of [muted, off, own]) assert.equal(await bell(x.b), 0); assert.doesNotMatch(await text(site.browser().go('/popular')), /id="unread"/);
  // Two more before it was read: one row. The hourly work does what was missed.
  await version(m.project, 'lamp', '1.2.0'); await version(m.project, 'lamp', '1.3.0-rc.1'); await hourly(site.s); assert.deepEqual(await titles(fan.b), ['New versions of Lamp: 1.1.0, 1.2.0, 1.3.0-rc.1']); assert.equal(await bell(fan.b), 1);
  // One that is taken back is not shown, and neither is a mod that cannot be opened.
  await site.db.one("update releases set state = 'retracted', retraction = 'Broken' where release_id = $1", [v]); assert.deepEqual(await titles(fan.b), ['New versions of Lamp: 1.2.0, 1.3.0-rc.1']); await site.db.one("update projects set status = 'private' where project_id = $1", [m.project]); assert.deepEqual(await titles(fan.b), []); assert.equal(await bell(fan.b), 0);
  await version(m.project, 'lamp', '1.4.0'); assert.equal(await announce(site.db, m.project), 0, 'not while it is private'); await site.db.one("update projects set status = 'published' where project_id = $1", [m.project]); assert.equal(await announce(site.db, m.project), 1);
  // Several old ones that were copied at once: only the current one is news.
  const old = await addMod(site, 'older', { name: 'Older' }); await site.db.one('update releases set announced_at = now()'); await follow(fan.b, old.project); await version(old.project, 'older', '0.8.0', '2025-01-01'); await version(old.project, 'older', '2.0.0', '2025-03-01'); await version(old.project, 'older', '0.9.0', '2025-02-01'); await announce(site.db, old.project); assert.equal((await titles(fan.b))[0], 'New version of Older: 2.0.0');
});
test('comments are told to the team, and replies to those in the thread, each person once', async () => {
  const own = await join('owner2'), help = await join('helper2'), just = await join('contrib2'), ada = await join('ada2'), bo = await join('bo2'), m = await addMod(site, 'talked', { name: 'Talked & more', owner: own.user });
  for (const [u, r] of [[help.user, 'maintainer'], [just.user, 'contributor']]) await site.db.one('insert into project_members (project_id, user_id, role, accepted_at) values ($1, $2, $3::text::member_role, now())', [m.project, u, r]);
  const first = await say(ada.b, 'talked', 'Hello **there**'); for (const x of [own, help]) assert.equal(await bell(x.b), 1); for (const x of [just, ada, bo]) assert.equal(await bell(x.b), 0); const t = await page(own.b); assert.match(t, /Comment on Talked &amp; more/); assert.match(t, /Hello there/); assert.match(t, new RegExp(`/mods/talked/comments\\?at=${first}#c${first}`));
  await say(bo.b, 'talked', 'It breaks', { kind: 'bug' }); await say(bo.b, 'talked', 'Second'); assert.deepEqual((await titles(own.b)).sort(), ['2 comments on Talked &amp; more', 'Bug report on Talked &amp; more']); assert.equal(await bell(own.b), 2);
  await say(own.b, 'talked', 'Thanks', { parent: String(first) }); assert.deepEqual(await titles(ada.b), ['Reply on Talked &amp; more']); assert.equal(await bell(bo.b), 0); assert.equal(await bell(own.b), 2, 'not of what one writes oneself'); assert.ok((await titles(help.b)).includes('3 comments on Talked &amp; more'));
  await say(ada.b, 'talked', 'Welcome', { parent: String(first) }); assert.ok((await titles(own.b)).includes('Reply on Talked &amp; more'), 'in a thread the owner wrote in it is a reply'); assert.ok((await titles(own.b)).includes('2 comments on Talked &amp; more'), 'and not a comment too');
  // Removed, or by somebody hidden: gone from the list and from the number.
  const last = await say(bo.b, 'talked', 'Nonsense', { parent: String(first) }); assert.ok((await titles(ada.b)).includes('2 replies on Talked &amp; more')); await bo.b.go(`/mods/talked/comments/${last}/remove`, { form: {} }); assert.ok((await titles(ada.b)).includes('Reply on Talked &amp; more'));
  await ada.b.go('/preferences/set', { form: { commenter: String(own.user) } }); assert.deepEqual(await titles(ada.b), []); assert.equal(await bell(ada.b), 0); await say(own.b, 'talked', 'Unheard', { parent: String(first) }); assert.equal((await site.db.one('select cardinality(refs) as n from notifications where user_id = $1', [ada.user]))!.n, 2, 'and it is not written down');
});
test('opening the page marks what it shows, and only that', async () => {
  const own = await join('owner3'), bo = await join('bo3'), m = await addMod(site, 'seen', { owner: own.user }), a = await say(bo.b, 'seen', 'One'), b2 = await say(bo.b, 'seen', 'Two');
  const t = await text(own.b.go('/mods/seen')), rows = [...t.matchAll(/name="row" value="([^"]+)"/g)].map((x) => x[1]!.replace(/&#43;/g, '+')); assert.equal(rows.length, 1); assert.equal(t.split('<span class="hl">New</span>').length, 3); assert.equal(await bell(own.b), 1, 'a page that was only fetched marks nothing');
  assert.doesNotMatch(await text(own.b.go(`/mods/seen/comments?at=${a}`)), /id="seen"/, 'the other one was not shown'); assert.doesNotMatch(await text(bo.b.go('/mods/seen')), /id="seen"|"hl">New</);
  const c3 = await say(bo.b, 'seen', 'Three'), read = (row: string[]) => own.b.go('/account/notifications/read', { form: { row }, headers: { accept: 'application/json' } }); assert.deepEqual(await (await read(rows)).json(), { unread: 1 }, 'one that came since is still unread');
  const again = [...(await text(own.b.go('/mods/seen'))).matchAll(/name="row" value="([^"]+)"/g)].map((x) => x[1]!); assert.deepEqual(await (await read(again)).json(), { unread: 0 }); assert.doesNotMatch(await text(own.b.go('/mods/seen')), /id="seen"|"hl">New</); assert.match(await page(own.b), /3 comments on seen/); assert.ok(a < b2 && b2 < c3);
  await say(bo.b, 'seen', 'Four'); assert.deepEqual(await titles(own.b), ['Comment on seen', '3 comments on seen'], 'after reading, a new row begins'); assert.equal((await bo.b.go('/account/notifications/read', { form: { row: again } })).status, 303); assert.equal(await bell(own.b), 1, 'nobody else can mark it');
  for (const form of [{}, { row: 'x' }, { row: '1 yesterday' }, { until: "now'; drop" }] as Record<string, string>[]) assert.equal((await own.b.go('/account/notifications/read', { form })).status, 404); const until = /name="until" value="([^"]+)"/.exec(await page(own.b))![1]!; assert.equal((await own.b.go('/account/notifications/read', { form: { until } })).status, 303); assert.equal(await bell(own.b), 0);
  // An invitation counts too, and is answered on the same page.
  await site.db.one("insert into project_members (project_id, user_id, role) values ($1, $2, 'contributor')", [m.project, bo.user]); assert.equal(await bell(bo.b), 1); assert.match(await page(bo.b), /Invitations[\s\S]*seen/); assert.equal((await site.browser().go('/account/notifications')).status, 302);
});
test('emails: only if turned on, one a day, each thing once, and stopped with one press', async () => {
  const own = await join('owner4'), bo = await join('bo4'), m = await addMod(site, 'mailed', { name: 'Mailed', owner: own.user }), set = (often: string, comment = 'email') => own.b.go('/account/notifications/settings', { form: { release: 'site', comment, bug: 'site', reply: 'site', often } }), mine = () => site.sent.filter((x) => x.to === own.email && /notification/.test(x.subject));
  await say(bo.b, 'mailed', 'Private words'); await sendSummaries(site.s); assert.equal(mine().length, 0); assert.equal((await set('hourly')).status, 400); assert.equal((await set('day')).status, 303); assert.match(await text(own.b.go('/account/preferences')), /name="comment"[\s\S]*?value="email" selected/); await say(bo.b, 'mailed', 'Broken', { kind: 'bug' });
  assert.equal(await sendSummaries(site.s), 1); const x = mine()[0]! as { subject: string; text: string; headers?: Record<string, string> }; assert.equal(x.subject, '1 notification'); assert.match(x.text, /^Comment on Mailed\nhttp:\/\/localhost:8787\/mods\/mailed\/comments\?at=\d+#c\d+\n/); assert.doesNotMatch(x.text, /Private words|bo4|Bug/);
  const stop = /Stop these emails: http:\/\/localhost:8787(\S+)/.exec(x.text)![1]!; assert.deepEqual(x.headers, { 'List-Unsubscribe': `<http://localhost:8787${stop}>`, 'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click' });
  const later = (days: number) => site.db.one("update notification_settings set mailed_at = mailed_at - make_interval(days => $2) where user_id = $1", [own.user, days]); await say(bo.b, 'mailed', 'Next'); assert.equal(await sendSummaries(site.s), 0, 'once a day'); await later(1); assert.equal(await sendSummaries(site.s), 1); assert.match(mine()[1]!.text, /^Comment on Mailed\n/, 'only the new one');
  await later(1); assert.equal(await sendSummaries(site.s), 0, 'nothing new'); await set('week'); await say(bo.b, 'mailed', 'More'); await later(1); assert.equal(await sendSummaries(site.s), 0); await later(7);
  // The service refuses: nothing counts as sent, and the next hour tries again.
  const send = site.s.mail.send; site.s.mail.send = async () => { throw new Error('E_DAILY_LIMIT_EXCEEDED'); }; await assert.rejects(sendSummaries(site.s)); await hourly(site.s); site.s.mail.send = send; assert.equal(await sendSummaries(site.s), 1); assert.equal(mine().length, 3);
  // Read before the email: not in it.
  await say(bo.b, 'mailed', 'Read'); await later(8); await site.db.one('update notifications set read_at = now() where user_id = $1', [own.user]); assert.equal(await sendSummaries(site.s), 0);
  // Nobody is signed in where the link is opened. Opening it stops nothing.
  const guest = site.browser(), key = stop.replace(/key=.*/, 'key=00000000-0000-4000-8000-000000000000'); assert.match(await text(guest.go(stop)), /Stop emails/); const now = async () => (await site.db.one('select comment from notification_settings where user_id = $1', [own.user]))!.comment; assert.equal(await now(), 'email'); for (const u of [key, '/emails/stop', '/emails/stop?key=x']) { assert.equal((await guest.go(u)).status, 404); assert.equal((await guest.go(u, { form: {} })).status, 404); }
  assert.equal((await site.app.request(stop, { method: 'POST', body: 'List-Unsubscribe=One-Click', headers: { 'content-type': 'application/x-www-form-urlencoded' } })).status, 200, 'a mail program sends no origin'); assert.equal(await now(), 'site'); assert.ok(m.project);
});
