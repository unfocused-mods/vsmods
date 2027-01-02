// What people are told about, who is told, when it counts as read, and the emails about it.
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { hourly } from '../src/housekeeping.ts';
import { announce, askNow, sendSummaries } from '../src/notify.ts';
import { memoryCache } from '../src/run/memory.ts';
import { addMod, addVersion, makeSite, type Site, type Version } from './site.ts';

let site: Site; before(async () => { site = await makeSite(); }); after(() => site.close());
type Browser = ReturnType<Site['browser']>;
const text = async (r: Response | Promise<Response>) => (await r).text();
async function join(handle: string): Promise<{ b: Browser; user: number; email: string }> {
  site.s.cache = memoryCache(); const b = site.browser(), email = `${handle}@example.org`; await b.go('/sign-in/email', { form: { email, next: '/' } }); const link = /http:\/\/localhost:8787(\/sign-in\/email\/\S+)/.exec(site.sent.at(-1)!.text)![1]!;
  const r = await b.go(link, { form: { handle, agree: '1' } }); assert.equal(r.status, 303, await r.text()); const user = (await site.db.one('select user_id from users where handle = $1', [handle]))!.user_id as number; await site.db.one("update sessions set strong_until = now() + interval '10 minutes' where user_id = $1", [user]); return { b, email, user };
}
const bell = async (b: Browser) => { const t = await text(b.go('/mods')); assert.match(t, /id="unread"/); return Number(/id="unread"[^>]*>(\d+)/.exec(t)![1]); };
const page = (b: Browser) => text(b.go('/account/notifications')), rows = async (b: Browser) => [...(await page(b)).matchAll(/<a class="n" href="([^"]+)">([^<]+)<\/a>/g)].map((m) => [m[1]!, m[2]!.replace(/&#39;/g, "'")] as const), titles = async (b: Browser) => (await rows(b)).map((x) => x[1]);
const version = async (project: number, id: string, v: string, o: Partial<Version> = {}) => (await addVersion(site, project, id, { v, ...o })).release;
/** As when it comes over from the Mod DB. */
const comes = async (project: number, id: string, v: string, o: Partial<Version> = { carried: '1.0.0' }) => { const r = await version(project, id, v, o); await announce(site.db, project); await askNow(site.s, project, r); return r; };
const follow = (b: Browser, project: number, ring = false) => b.go('/follow', { form: { [ring ? 'ring' : 'project']: String(project) } }), old = (project: number) => site.db.one('update releases set announced_at = now() where project_id = $1', [project]);
const settings = (b: Browser, o: Record<string, string>) => b.go('/account/notifications/settings', { form: { release: 'site', answers: 'site', often: 'day', ...o } });

test('a new version is told to those who follow the mod', async () => {
  const fan = await join('fan'), muted = await join('muted'), off = await join('offish'), gone = await join('gonefan'), own = await join('maker'), m = await addMod(site, 'lamp', { name: 'Lamp', owner: own.user }); await old(m.project); await site.db.one("insert into project_images (project_id, object_key, role, width, height) values ($1, 'lamp.png', 'card', 300, 200)", [m.project]);
  for (const x of [fan, muted, off, gone, own]) assert.equal((await follow(x.b, m.project)).status, 303); assert.equal((await follow(muted.b, m.project, true)).status, 303); assert.match(await text(muted.b.go('/mods/lamp')), /class="btn ring"[^>]*aria-pressed="false"/); assert.equal((await follow(fan.b, (await addMod(site, 'unfollowed')).project, true)).status, 404);
  assert.equal((await settings(off.b, { release: 'off' })).status, 303); await site.db.one('update users set deleted_at = now() where user_id = $1', [gone.user]);
  const v = await version(m.project, 'lamp', '1.1.0'); assert.equal(await announce(site.db, m.project), 1); assert.equal(await announce(site.db, m.project), 0, 'once');
  assert.deepEqual(await titles(fan.b), ['New version of Lamp: 1.1.0']); assert.match(await page(fan.b), /images\/lamp\.png/); assert.equal(await bell(fan.b), 1); for (const x of [muted, off, own]) assert.equal(await bell(x.b), 0); assert.doesNotMatch(await text(site.browser().go('/popular')), /id="unread"/);
  // Two more before it was read: one row. The hourly work does what was missed.
  await version(m.project, 'lamp', '1.2.0'); await version(m.project, 'lamp', '1.3.0-rc.1'); await hourly(site.s); assert.deepEqual(await titles(fan.b), ['New versions of Lamp: 1.1.0, 1.2.0, 1.3.0-rc.1']); assert.equal(await bell(fan.b), 1);
  // One that is taken back is not shown, and neither is a mod that cannot be opened.
  await site.db.one("update releases set state = 'retracted', retraction = 'Broken' where release_id = $1", [v]); assert.deepEqual(await titles(fan.b), ['New versions of Lamp: 1.2.0, 1.3.0-rc.1']); await site.db.one("update projects set status = 'private' where project_id = $1", [m.project]); assert.deepEqual(await titles(fan.b), []); assert.equal(await bell(fan.b), 0);
  await version(m.project, 'lamp', '1.4.0'); assert.equal(await announce(site.db, m.project), 0, 'not while it is private'); await site.db.one("update projects set status = 'published' where project_id = $1", [m.project]); assert.equal(await announce(site.db, m.project), 1);
  // Several old ones that came over at once: only the current one is news.
  const o = await addMod(site, 'older', { name: 'Older' }); await old(o.project); await follow(fan.b, o.project); for (const [x, at] of [['0.8.0', '2025-01-01'], ['2.0.0', '2025-03-01'], ['0.9.0', '2025-02-01']] as const) await version(o.project, 'older', x, { at }); await announce(site.db, o.project); assert.equal((await titles(fan.b))[0], 'New version of Older: 2.0.0');
});
test('a version whose answers are still to be given or confirmed is told to those who can', async () => {
  const own = await join('owner2'), help = await join('helper2'), just = await join('contrib2'), fan = await join('fan2'), m = await addMod(site, 'asked', { name: 'Asked & more', owner: own.user }); await old(m.project); await follow(fan.b, m.project);
  for (const [u, r] of [[help.user, 'maintainer'], [just.user, 'contributor']]) await site.db.one('insert into project_members (project_id, user_id, role, accepted_at) values ($1, $2, $3::text::member_role, now())', [m.project, u, r]);
  await comes(m.project, 'asked', '1.1.0'); for (const x of [own, help]) assert.deepEqual(await rows(x.b), [['/account/mods/asked', 'AI usage to confirm: Asked &amp; more 1.1.0']]); assert.equal(await bell(just.b), 0); assert.deepEqual(await titles(fan.b), ['New version of Asked &amp; more: 1.1.0'], 'it is listed at once');
  const held = await comes(m.project, 'asked', '1.2.0', { open: true }); assert.deepEqual(await rows(own.b), [['/account/mods/asked/finish', 'AI usage to declare: Asked &amp; more 1.1.0, 1.2.0']]); assert.equal(await bell(own.b), 1); assert.deepEqual(await titles(fan.b), ['New version of Asked &amp; more: 1.1.0'], 'and this one is not');
  // Opening the mod does not answer anything. Answering does, for everybody who was asked.
  assert.doesNotMatch(/<form class="seen[\s\S]*?<\/form>/.exec(await text(own.b.go('/mods/asked')))?.[0] ?? '', /name="row"/); await site.db.one('delete from releases where release_id = $1', [held]); assert.deepEqual(await titles(help.b), ['AI usage to confirm: Asked &amp; more 1.1.0']);
  assert.equal((await help.b.go('/account/mods/asked/confirm', { form: {} })).status, 303); for (const x of [own, help]) { assert.deepEqual(await titles(x.b), []); assert.equal(await bell(x.b), 0); }
  await settings(own.b, { answers: 'off' }); await comes(m.project, 'asked', '1.3.0'); assert.equal(await bell(own.b), 0); assert.equal(await bell(help.b), 1);
});
test('opening the page marks what it shows, and only that', async () => {
  const own = await join('owner3'), bo = await join('bo3'), m = await addMod(site, 'seen', { owner: own.user }), rowIn = (t: string) => /<form class="seen"[\s\S]*?name="row" value="([^"]+)"/.exec(t)?.[1]; await old(m.project); await follow(bo.b, m.project); await comes(m.project, 'seen', '1.1.0', {});
  // A new version is seen with the page of its mod, whichever part of it is open. A page that was only fetched marks nothing.
  const row = rowIn(await text(bo.b.go('/mods/seen/versions')))!; assert.ok(row); assert.equal(await bell(bo.b), 1); await comes(m.project, 'seen', '1.2.0', {}); await bo.b.go('/account/notifications/read', { form: { row } }); assert.equal(await bell(bo.b), 1, 'one more since');
  await own.b.go('/account/notifications/read', { form: { row: rowIn(await text(bo.b.go('/mods/seen')))! } }); assert.equal(await bell(bo.b), 1, 'nobody else can mark it'); await bo.b.go('/account/notifications/read', { form: { row: rowIn(await text(bo.b.go('/mods/seen')))! } }); assert.equal(await bell(bo.b), 0); assert.equal(rowIn(await text(bo.b.go('/mods/seen'))), undefined);
  await comes(m.project, 'seen', '1.3.0', {}); assert.deepEqual(await titles(bo.b), ['New version of seen: 1.3.0', 'New versions of seen: 1.1.0, 1.2.0'], 'after reading, a new row begins');
  for (const form of [{}, { row: 'x' }, { row: '1 yesterday' }, { row: '1 2026-99-99' }, { until: "now'; drop" }, { until: '-1' }] as Record<string, string>[]) assert.equal((await bo.b.go('/account/notifications/read', { form })).status, 404, JSON.stringify(form));
  // Times are exact: the database has more places than a date here.
  await site.db.one("update notifications set updated_at = date_trunc('second', now()) + interval '123456 microseconds' where user_id = $1 and read_at is null", [bo.user]); const until = Number(/name="until" value="([^"]+)"/.exec(await page(bo.b))![1]), all = (n: number) => bo.b.go('/account/notifications/read', { form: { until: String(n) } }); assert.equal(until % 1_000_000, 123456); assert.equal((await all(until - 1)).status, 303); assert.equal(await bell(bo.b), 1); await all(until); assert.equal(await bell(bo.b), 0);
  // An unread one is listed however many came after it.
  const r = await comes(m.project, 'seen', '1.4.0', {}); await site.db.one("update notifications set updated_at = now() - interval '9 days' where user_id = $1 and read_at is null", [bo.user]); await site.db.one("insert into notifications (user_id, kind, project_id, refs, read_at) select $1, 'release', $2, array[$3::bigint], now() from generate_series(1, 120)", [bo.user, m.project, r]); assert.equal(await bell(bo.b), 1); assert.match(await page(bo.b), /Mark as read: New version of seen: 1\.4\.0[\s\S]*<\/ul>/);
  // An invitation counts too, and is answered on the same page.
  await site.db.one("insert into project_members (project_id, user_id, role) values ($1, $2, 'contributor')", [m.project, bo.user]); assert.equal(await bell(bo.b), 2); assert.match(await page(bo.b), /Invitations[\s\S]*seen/); assert.equal((await site.browser().go('/account/notifications')).status, 302);
});
test('one mod that fails does not keep the others from being told', async () => {
  const ada = await join('ada5'), m = await addMod(site, 'quiet'), other = await addMod(site, 'fails'); for (const x of [m, other]) await follow(ada.b, x.project); await site.db.one('update releases set announced_at = now()'); await version(other.project, 'fails', '1.1.0'); await version(m.project, 'quiet', '1.1.0');
  const { tx } = site.s.db; let n = 0; site.s.db.tx = ((f: never) => { if (++n === 2) throw new Error('deadlock'); return tx.call(site.s.db, f); }) as typeof tx; await hourly(site.s); site.s.db.tx = tx; await hourly(site.s); assert.equal((await titles(ada.b)).filter((t) => /^New version/.test(t)).length, 2);
});
test('emails: only if turned on, one a day, each thing once, and stopped with one press', async () => {
  const own = await join('owner4'), m = await addMod(site, 'mailed', { name: 'Mailed', owner: own.user }), set = (often: string, answers = 'email') => settings(own.b, { answers, often }), mine = () => site.sent.filter((x) => x.to === own.email && /notification/.test(x.subject)); let n = 0; await old(m.project);
  const next = (id = 'mailed', project = m.project) => comes(project, id, `1.${++n}.0`);
  await next(); await sendSummaries(site.s); assert.equal(mine().length, 0); assert.equal((await set('hourly')).status, 400); assert.equal((await set('day')).status, 303); assert.match(await text(own.b.go('/account/preferences')), /name="answers"[\s\S]*?value="email" selected/); await follow(own.b, (await addMod(site, 'notmailed')).project);
  assert.equal(await sendSummaries(site.s), 1); const x = mine()[0]! as { subject: string; text: string; headers?: Record<string, string> }; assert.equal(x.subject, '1 notification'); assert.match(x.text, /^AI usage to confirm: Mailed 1\.1\.0\nhttp:\/\/localhost:8787\/account\/mods\/mailed\n/); assert.doesNotMatch(x.text, /notmailed/);
  const stop = /Stop these emails: http:\/\/localhost:8787(\S+)/.exec(x.text)![1]!; assert.deepEqual(x.headers, { 'List-Unsubscribe': `<http://localhost:8787${stop}>`, 'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click' });
  const later = (days: number) => site.db.one("update notification_settings set mailed_at = mailed_at - make_interval(days => $2) where user_id = $1", [own.user, days]); await next(); assert.equal(await sendSummaries(site.s), 0, 'once a day'); await later(1); assert.equal(await sendSummaries(site.s), 1); assert.match(mine()[1]!.text, /^AI usage to confirm: Mailed 1\.2\.0\n/, 'only the new one');
  await later(1); assert.equal(await sendSummaries(site.s), 0, 'nothing new'); await set('week'); await next(); await later(1); assert.equal(await sendSummaries(site.s), 0); await later(7);
  // The service sends no more today: nothing counts as sent, and the next hour tries again.
  const send = site.s.mail.send, last = async () => (await site.db.one('select mailed_at::text as at from notification_settings where user_id = $1', [own.user]))!.at, was = await last(); site.s.mail.send = async () => { throw Object.assign(new Error('No more'), { code: 'E_DAILY_LIMIT_EXCEEDED' }); }; assert.equal(await sendSummaries(site.s), 0); assert.equal(await last(), was); await hourly(site.s); site.s.mail.send = send; assert.equal(await sendSummaries(site.s), 1); assert.equal(mine().length, 3);
  // The database counts in millionths of a second, and a date here does not.
  await site.db.one("update notification_settings set mailed_at = date_trunc('second', now() - interval '8 days') + interval '123456 microseconds' where user_id = $1", [own.user]); await next(); assert.equal(await sendSummaries(site.s), 1); assert.equal(mine().length, 4);
  // A version that comes while the email is on its way is in the next one.
  await later(8); await next(); site.s.mail.send = async (...x) => { await next(); return send(...x); }; assert.equal(await sendSummaries(site.s), 1); site.s.mail.send = send; await later(8); assert.equal(await sendSummaries(site.s), 1); assert.match(mine().at(-1)!.text, /^AI usage to confirm: Mailed 1\.6\.0\n/); await later(8); assert.equal(await sendSummaries(site.s), 0);
  // An address that is refused, and people whose news is gone, do not hold up the others.
  const bad = await join('bad4'), gone = await join('gone4'), two = await addMod(site, 'mailed2', { owner: bad.user }), three = await addMod(site, 'mailed3', { owner: gone.user }); for (const x of [bad, gone]) await settings(x.b, { release: 'email', answers: 'email' }); await next('mailed2', two.project); const back = await next('mailed3', three.project); await site.db.one("update releases set state = 'retracted', retraction = 'Broken' where release_id = $1", [back]); await next();
  let asked = 0; site.s.mail.send = async (to, ...x) => { asked++; if (to === bad.email) throw new Error('E_RECIPIENT_SUPPRESSED'); return send(to, ...x); }; const had = mine().length; assert.equal(await sendSummaries(site.s), 1); assert.equal(mine().length, had + 1); assert.equal(asked, 2); assert.equal(await sendSummaries(site.s), 0); assert.equal(asked, 2, 'not every hour'); await site.db.one("update notification_settings set mailed_at = mailed_at - interval '1 day' where user_id = $1", [bad.user]); site.s.mail.send = send; assert.equal(await sendSummaries(site.s), 1, 'the next day, once more');
  // Read before the email: not in it.
  await next(); await later(8); await site.db.one('update notifications set read_at = now() where user_id = $1', [own.user]); assert.equal(await sendSummaries(site.s), 0);
  // Nobody is signed in where the link is opened. Opening it stops nothing.
  const guest = site.browser(), key = stop.replace(/key=.*/, 'key=00000000-0000-4000-8000-000000000000'); assert.match(await text(guest.go(stop)), /Stop emails/); const now = async () => (await site.db.one('select answers from notification_settings where user_id = $1', [own.user]))!.answers; assert.equal(await now(), 'email'); for (const u of [key, '/emails/stop', '/emails/stop?key=x']) { assert.equal((await guest.go(u)).status, 404); assert.equal((await guest.go(u, { form: {} })).status, 404); }
  assert.equal((await site.app.request(stop, { method: 'POST', body: 'List-Unsubscribe=One-Click', headers: { 'content-type': 'application/x-www-form-urlencoded' } })).status, 200, 'a mail program sends no origin'); assert.equal(await now(), 'site');
});
