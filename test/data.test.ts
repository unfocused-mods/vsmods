// What the policies promise: who runs the site, what somebody can take with them or have deleted, and how long the rest is kept.
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import type { Me } from '../src/auth/session.ts';
import { codeAt, stepNow } from '../src/auth/totp.ts';
import { newKeys, readConfig } from '../src/config.ts';
import { hourly, removeFiles } from '../src/housekeeping.ts';
import { connection } from '../src/lib/address.ts';
import { POLLS } from '../src/polls.ts';
import { ownershipOf } from '../src/publish/publish.ts';
import { memoryCache } from '../src/run/memory.ts';
import { sharedCache } from '../src/run/shared-cache.ts';
import { addMod, makeSite, type Site } from './site.ts';

let site: Site;
before(async () => { site = await makeSite(() => Response.json({ statuscode: '404' }, { status: 404 })); });
after(() => site.close());

type Browser = ReturnType<Site['browser']>;
const text = async (r: Response | Promise<Response>) => (await r).text(), count = async (sql: string, args: unknown[] = []) => (await site.db.one(`select count(*)::int as n from ${sql}`, args))!.n as number;
const lastLink = () => /(\/sign-in\/email\/\S+)/.exec(site.sent.at(-1)!.text)![1]!;
async function join(handle: string): Promise<{ b: Browser; user: number; email: string }> {
  site.s.cache = memoryCache();  // or the sign-ups of this file run into the limit for one address
  const b = site.browser(), email = `${handle}@example.org`; await b.go('/sign-in/email', { form: { email } }); assert.equal((await b.go(lastLink(), { form: { handle, agree: '1' } })).status, 303);
  return { b, email, user: (await site.db.one('select user_id from users where handle = $1', [handle]))!.user_id };
}
/** As if they had signed in an hour ago. */
const older = (user: number) => site.db.one("update sessions set created_at = now() - interval '1 hour', strong_until = null where user_id = $1", [user]);
const file = async (key: string) => { await site.s.files.put(key, new TextEncoder().encode('zip'), 1000); return key; };
const there = async (key: string) => { const f = await site.s.files.open(key); await f?.body.cancel(); return !!f; };
const say = async (project: number, user: number, body: string, parent: number | null = null) => (await site.db.one('insert into comments (project_id, user_id, body_md, parent_id) values ($1, $2, $3, $4) returning comment_id', [project, user, body, parent]))!.comment_id as number;

test('a live site names who runs it, or does not start', async () => {
  const live = { ORIGIN: 'https://vsmods.example', ...await newKeys() }, all = { OPERATOR: 'A. Person', OPERATOR_COUNTRY: 'New Zealand', CONTACT_EMAIL: 'post@example.org' };
  for (const k of Object.keys(all)) for (const none of ['', undefined]) await assert.rejects(readConfig({ ...live, ...all, [k]: none }), new RegExp(`${k} is not set`));
  await assert.rejects(readConfig({ ...live, ...all, CONTACT_EMAIL: 'nobody' }), /not an email address/);
  assert.deepEqual((await readConfig({ ...live, ...all })).operator, { name: 'A. Person', country: 'New Zealand', contact: 'post@example.org' });
  assert.deepEqual((await readConfig({ ...live, TEST_SITE: '1' })).operator, { name: null, country: null, contact: null });
  const { createApp } = await import('../src/app.ts'), named = createApp({ ...site.s, config: { ...site.s.config, operator: { name: 'A. Person', country: 'New Zealand', contact: 'post@example.org' } } });
  const plain = await text(site.browser().go('/policies/privacy')); assert.match(plain, /Not set/); assert.match(plain, /Draft for the test site/); assert.doesNotMatch(plain, /Privacy Act 2020|2026/);
  const told = await text(await named.request('/policies/privacy', {}, { ip: '203.0.113.7' })); assert.doesNotMatch(told, /Not set|Draft/); assert.match(told, /A\. Person/); assert.match(told, /mailto:post@example\.org/); assert.match(told, /Privacy Act 2020/);
});
test('what pays for the site is written down', async () => {
  const t = await text(site.browser().go('/policies/monetisation')); for (const x of [/will never publish ads/, /will never be sold/, /paid memberships on Patreon/, /It will be shut down/]) assert.match(t, x); assert.match(await text(site.browser().go('/')), /href="\/policies\/monetisation"/);
});
test('every link in the footer and the policies leads somewhere', async () => {
  const { b } = await join('reader'), guest = site.browser(), seen = new Set<string>();
  for (const [who, l] of [[guest, ['/policies', '/policies/privacy', '/policies/terms', '/policies/content', '/policies/copyright', '/policies/cookies', '/policies/monetisation', '/policies/ai']], [b, ['/account/data']]] as const) for (const p of l) for (const [, u] of (await text(who.go(p))).matchAll(/href="(\/[^"]*)"/g)) seen.add(u!);
  for (const u of seen) {
    if (/\.(css|js|woff2|txt|svg|png|webmanifest|ico)(\?|$)/.test(u)) continue;  // files in public/, which the machine serves
    const r = await b.go(u); assert.ok([200, 302, 303].includes(r.status), `${u} ${r.status}`); const id = u.split('#')[1]; if (id && r.status === 200) assert.match(await r.text(), new RegExp(`id="${id}"`), u);
  }
});
test('addresses are not kept as they are', async () => {
  const s = { ...site.s, cache: sharedCache(site.db) }, { createApp } = await import('../src/app.ts'), app = createApp(s), form = (o: Record<string, string>) => ({ method: 'POST', headers: { origin: s.config.origin }, body: new URLSearchParams(o) }), { files } = await addMod(site, 'counted');
  await app.request('/sign-in/email', form({ email: 'private@example.org' }), { ip: '203.0.113.7' }); await app.request(lastLink(), form({ handle: 'x' }), { ip: '203.0.113.7' }); await app.request('/api/v1/tags', {}, { ip: '203.0.113.7' });
  const r = await app.request(`/download/${files['1.0.0']}/counted.zip`, {}, { ip: '203.0.113.7' }); assert.ok(r.status < 400, String(r.status));
  const keys = (await site.db.all('select key from cache')).map((x) => x.key).join('\n'); assert.match(keys, /limit:email:[\da-f]{24}/); assert.match(keys, /limit:link:[\da-f]{24}/); assert.doesNotMatch(keys, /203\.0\.113|private@/);
});
test('the download holds what there is about somebody, and no secrets', async () => {
  const { b, user, email } = await join('taker'), { user: other } = await join('neighbour'), { project } = await addMod(site, 'takermod', { owner: user, body: 'My own words' }), { project: theirs } = await addMod(site, 'theirmod', { owner: other });
  await site.db.one("insert into totp_factors (user_id, secret_sealed, confirmed_at) values ($1, '\\xdeadbeef'::bytea, now())", [user]); await site.db.one("insert into recovery_codes (user_id, code_hash) values ($1, '\\xfeedface'::bytea)", [user]);
  await site.db.one("insert into passkeys (credential_id, user_id, public_key, label) values ('\\xc0ffee'::bytea, $1, '\\xbadc0de0'::bytea, 'My key')", [user]);
  await say(theirs, user, 'A comment of mine'); await say(project, other, 'Somebody else said this'); await site.db.one('insert into follows (user_id, project_id) values ($1, $2)', [user, theirs]); await site.db.one("update users set avatar = 'avatars/abc.png', bio = 'About me' where user_id = $1", [user]);
  await site.db.one("insert into reports (reporter_id, subject, subject_id, category, body) values ($1, 'project', $2, 'other', 'What I reported, at length')", [user, theirs]);
  await older(user); assert.equal((await b.go('/account/data/download', { form: {} })).headers.get('location'), '/confirm?next=%2Faccount%2Fdata', 'asks first');
  await site.db.one("update sessions set strong_until = now() + interval '10 minutes' where user_id = $1", [user]);
  const r = await b.go('/account/data/download', { form: {} }), t = await r.text(), j = JSON.parse(t); assert.equal(r.status, 200, t); assert.match(r.headers.get('content-disposition')!, /attachment; filename="vsmods-taker-\d{4}-\d\d-\d\d\.json"/); assert.equal(r.headers.get('cache-control'), 'no-store');
  assert.deepEqual([j.account.email, j.account.username, j.account.about, j.account.avatar], [email, 'taker', 'About me', 'avatars/abc.png']); assert.equal(j.account.avatar_url, 'http://localhost:8787/images/avatars/abc.png'); assert.deepEqual([j.mods[0].mod, j.mods[0].description, j.mods[0].mod_ids], ['takermod', 'My own words', ['takermod']]);
  assert.equal(j.versions.length, 1); assert.equal(j.versions[0].ai_code, 'none'); assert.equal(j.versions[0].files[0].name, 'takermod_1.0.0.zip'); assert.equal(j.comments[0].text, 'A comment of mine'); assert.equal(j.following[0].mod, 'theirmod'); assert.equal(j.reports[0].text, 'What I reported, at length'); assert.equal(j.sign_in.passkeys[0].label, 'My key'); assert.equal(j.sign_in.recovery_codes_left, 1); assert.ok(j.preferences.hide.includes('Sexual content: Sexual content') || j.preferences.hide.length); assert.equal(j.sign_in.sessions.length, 1);
  assert.doesNotMatch(t, /deadbeef|feedface|badc0de0|c0ffee|Somebody else|hash|undefined|\[object/i); const session = (await site.db.one("select encode(token_hash, 'hex') as h from sessions where user_id = $1", [user]))!.h; assert.equal(t.includes(session) || t.includes(b.jar.get('session')!), false);
  assert.equal((await site.browser().go('/account/data/download', { form: {} })).status, 401);
});
// A new table with a person in it has to be thought about: put it in src/auth/export.ts, src/auth/delete.ts and the privacy policy, then here.
test('every column that points at a person is known', async () => {
  const l = await site.db.all("select c.conrelid::regclass::text || '.' || a.attname as at from pg_constraint c join pg_attribute a on a.attrelid = c.conrelid and a.attnum = any (c.conkey) where c.contype = 'f' and c.confrelid = 'users'::regclass order by 1");
  assert.deepEqual(l.map((x) => x.at).sort(), ['ai_disclosures.corrected_by', 'ai_disclosures.declared_by', 'api_tokens.user_id', 'audit_log.actor_id', 'comments.user_id', 'email_links.user_id', 'follows.user_id', 'imports.user_id', 'notification_settings.user_id', 'notifications.user_id', 'oauth_grants.user_id', 'old_handles.user_id', 'passkey_challenges.user_id', 'passkeys.user_id', 'project_members.user_id', 'project_transfers.user_id', 'projects.owner_id', 'recovery_codes.user_id', 'releases.published_by', 'reports.reporter_id', 'reports.resolved_by', 'saved_searches.user_id', 'sessions.user_id', 'totp_factors.user_id', 'trusted_publishers.user_id', 'uploads.user_id', 'user_blocks.user_id', 'user_identities.user_id', 'user_preferences.user_id'].sort());
});
test('a poll: anybody, and one vote for each address', async () => {
  const poll = POLLS.find((x) => x.id === 'uploads')!, was = poll.open; poll.open = true;
  const at = '/polls/uploads', from = (ip: string) => { const jar = new Map<string, string>(); return async (url: string, form?: Record<string, string>) => { const r = await site.app.request(url, { ...(form ? { method: 'POST', body: new URLSearchParams(form) } : {}), headers: { origin: 'http://localhost:8787', ...(jar.size ? { cookie: [...jar].map((x) => x.join('=')).join('; ') } : {}) } }, { ip }); for (const c of r.headers.getSetCookie()) { const [k, v] = c.split(';')[0]!.split('='); jar.set(k!, v!); } return r; }; };
  const votes = () => site.db.all("select choice, count(*)::int as n from poll_votes where poll = 'uploads' group by 1 order by 1"), plain = (t: string) => t.slice(t.indexOf('class="poll"'), t.indexOf('</form>', t.indexOf('class="poll"'))).replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' '), one = from('198.51.100.1'), same = from('198.51.100.1'), two = from('198.51.100.2');
  assert.match(await text(one('/')), /Poll: How should mods get on vsmods\?/); const open = await one(at), asks = await open.text(); assert.equal(open.headers.get('cache-control'), 'private, no-cache', 'nobody else gets this page'); assert.equal(open.headers.get('cloudflare-cdn-cache-control'), null); assert.match(asks, /type="radio" name="choice" value="direct"/); assert.doesNotMatch(asks, /type="radio"[^>]*checked|<progress|Sign in to vote/, 'nothing is selected beforehand, and no result is shown before it is asked for'); assert.match(plain(await text(one(`${at}?results=1`))), /0% 0 votes/);
  for (const choice of ['', 'neither']) assert.equal((await one(at, { choice })).status, 400); assert.equal((await one('/polls/nothing')).status, 404); assert.equal((await one('/polls/nothing', { choice: 'proxy' })).status, 404); assert.equal((await site.app.request(at, { method: 'POST', body: new URLSearchParams({ choice: 'proxy' }), headers: { origin: 'https://example.org' } }, { ip: '198.51.100.9' })).status, 403, 'not from another site'); assert.deepEqual(await votes(), []);
  for (const choice of ['direct', 'direct', 'proxy']) assert.equal((await one(at, { choice })).headers.get('location'), at); await same(at, { choice: 'proxy' }); assert.deepEqual(await votes(), [{ choice: 'proxy', n: 1 }]); await two(at, { choice: 'direct' }); assert.match(plain(await text(one(at))), /Allow direct upload .* 50% 1 vote Proxy only Vote from your IP address .* 50% 1 vote Change vote 2 votes/); assert.doesNotMatch(await text(one('/')), /Poll: /, 'not asked again');
  for (const ip of ['2001:db8:1:2:aaaa::1', '2001:0db8:0001:0002:bbbb:cccc:dddd:eeee', '2001:db8:1:2::']) await from(ip)(at, { choice: 'direct' }); assert.deepEqual(await votes(), [{ choice: 'direct', n: 2 }, { choice: 'proxy', n: 1 }], 'one connection');
  for (const [a, b] of [['2001:db8::1', '2001:db8:0:0::/64'], ['::ffff:198.51.100.1', '198.51.100.1'], ['fe80::1%eth0', 'fe80:0:0:0::/64'], ['1:2:3:4:5:6:7:8', '1:2:3:4::/64'], ['::1', '0:0:0:0::/64']]) assert.equal(connection(a!), b);
  // What is kept is a hash, and not even that once the poll is closed.
  const kept = (await site.db.all("select encode(voter, 'hex') as v from poll_votes")).map((x) => x.v as string); assert.ok(kept.every((x) => x.length === 64)); await hourly(site.s); assert.deepEqual((await site.db.all("select encode(voter, 'hex') as v from poll_votes")).map((x) => x.v).sort(), [...kept].sort());
  const guest = from('198.51.100.3'); await guest('/polls/uploads/hide', {}); assert.doesNotMatch(await text(guest('/')), /Poll: /); poll.open = false;
  try { assert.equal((await two(at, { choice: 'proxy' })).status, 409); const shut = await text(one(at)); assert.match(plain(shut), /3 votes ?\. Closed\./); assert.match(shut, /Decided:<\/span> Proxy only\./); assert.doesNotMatch(shut, /type="radio"|from your IP/); assert.doesNotMatch(await text(from('198.51.100.4')('/')), /Poll: /); await hourly(site.s); const left = (await site.db.all("select encode(voter, 'hex') as v from poll_votes")).map((x) => x.v as string); assert.equal(left.length, 3); assert.ok(left.every((x) => x.length === 32 && !kept.includes(x))); assert.deepEqual(await votes(), [{ choice: 'direct', n: 2 }, { choice: 'proxy', n: 1 }]); } finally { poll.open = was; }
});
test('somebody without a passkey confirms by email', async () => {
  const { b, user, email } = await join('keyless'); assert.equal((await b.go('/account/data/delete')).status, 200, 'just signed in'); await older(user);
  assert.equal((await b.go('/account/data/delete')).headers.get('location'), '/confirm?next=%2Faccount%2Fdata%2Fdelete'); assert.equal((await b.go('/account/data/delete', { form: { sure: '1' } })).status, 303); assert.equal(await count("users where handle = 'keyless'"), 1);
  const ask = await text(b.go('/confirm?next=%2Faccount%2Fdata%2Fdelete')); assert.match(ask, /action="\/sign-in\/email"/); assert.match(await text(b.go('/confirm?next=%2Faccount%2Fupload')), /Add a passkey/);
  await b.go('/sign-in/email', { form: { email, next: '/account/data/delete' } }); assert.equal((await b.go(lastLink(), { form: {} })).headers.get('location'), '/account/data/delete'); assert.equal((await b.go('/account/data/delete')).status, 200);
  // With an app set up, an email link is not enough.
  await b.go('/account/security/app/new', { form: {} }); await site.db.one('update totp_factors set confirmed_at = now() where user_id = $1', [user]); assert.equal((await b.go('/account/data/delete')).status, 303);
  const secret = /<code>([A-Z2-7]{32})<\/code>/, bits = (t: string) => Uint8Array.from([...t].map((x) => 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'.indexOf(x).toString(2).padStart(5, '0')).join('').match(/.{8}/g)!, (x) => parseInt(x, 2));
  await site.db.one('update totp_factors set confirmed_at = null where user_id = $1', [user]); await b.go('/account/security/app/new', { form: {} }); const key = secret.exec(await text(b.go('/account/security')))![1]!; await b.go('/account/security/app', { form: { code: await codeAt(bits(key), stepNow()) } }); assert.equal((await b.go('/account/data/delete')).status, 200);
});
test('deleting an account and its mods', async () => {
  const { b, user, email } = await join('leaver'), { user: stays } = await join('stayer'), mine = await addMod(site, 'gonemod', { owner: user }), draft = await addMod(site, 'draftmod', { owner: user, status: 'draft' }), shared = await addMod(site, 'sharedmod', { owner: user }), theirs = await addMod(site, 'keptmod', { owner: stays }), pack = await addMod(site, 'somepack', { owner: stays });
  await addMod(site, 'heldmod', { owner: user, versions: [{ v: '1.0.0', games: ['1.22.8'] }, { v: '1.1.0', games: ['1.22.8'], state: 'blocked', why: 'Steals passwords' }] });
  await site.db.one("insert into project_members (project_id, user_id, role, accepted_at) values ($1, $2, 'maintainer', now())", [shared.project, stays]);
  const release = async (p: number) => (await site.db.one('select current_release as r from projects where project_id = $1', [p]))!.r as number;
  await site.db.one("update projects set kind = 'modpack' where project_id = $1", [pack.project]); await site.db.one('insert into pack_entries (release_id, identifier, entry_release) values ($1, $2, $3)', [await release(pack.project), 'gonemod', await release(mine.project)]);
  const only = await file('files/gonemod/1.0.0.zip'), both = await file('images/both.png'), alone = await file('images/alone.png'), face = await file('images/avatars/leaver.png');
  for (const [p, k] of [[mine.project, 'both.png'], [mine.project, 'alone.png'], [theirs.project, 'both.png']] as const) await site.db.one('insert into project_images (project_id, object_key, position, width, height) values ($1, $2, 1, 100, 100)', [p, k]);
  await site.db.one("update users set avatar = 'avatars/leaver.png', bio = 'Me', website = 'https://example.org' where user_id = $1", [user]);
  const asked = await say(theirs.project, user, 'My question'), reply = await say(theirs.project, stays, 'The answer', asked), lone = await say(theirs.project, user, 'Nobody replied'); await site.db.one('update projects set comment_count = 3, follows = 1 where project_id = $1', [theirs.project]); await site.db.one('insert into follows (user_id, project_id) values ($1, $2)', [user, theirs.project]);
  await site.db.one("insert into reports (reporter_id, subject, subject_id, category, body) values ($1, 'project', $2, 'other', 'Look at this mod, please')", [user, theirs.project]); await site.db.one("insert into audit_log (actor_id, via, action, subject, subject_id) values ($1, 'session', 'passkey.add', 'user', $1), ($1, 'session', 'release.publish', 'release', 1)", [user]);

  const form = await text(b.go('/account/data/delete')); assert.match(form, /Remove them/); assert.match(form, /sharedmod[\s\S]*To <a href="\/users\/stayer">/); assert.match(form, /Stay up without your name[\s\S]*heldmod/);
  assert.match(await text(b.go('/account/data/delete', { form: { mods: 'remove' } })), /Tick the box/); assert.match(await text(b.go('/account/data/delete', { form: { sure: '1' } })), /remove them, or leave them up/); assert.equal(await count("users where handle = 'leaver'"), 1);
  const done = await b.go('/account/data/delete', { form: { sure: '1', mods: 'remove' } }); assert.equal(done.status, 200); assert.match(await done.text(), /Account deleted/); assert.equal(b.jar.has('session'), false); assert.equal((await b.go('/account')).status, 302); assert.deepEqual([site.sent.at(-1)!.to, site.sent.at(-1)!.subject], [email, 'Your vsmods account was deleted']);

  const u = (await site.db.one('select * from users where user_id = $1', [user]))!; assert.deepEqual([String(u.handle), u.display_name, u.email, u.bio, u.website, u.avatar], [`deleted-${user}`, 'Deleted user', null, '', '', '']); assert.ok(u.deleted_at);
  for (const t of ['sessions', 'user_preferences', 'follows', 'saved_searches', 'passkeys', 'totp_factors', 'recovery_codes', 'user_identities', 'api_tokens', 'notifications', 'uploads', 'imports', 'project_members']) assert.equal(await count(`${t} where user_id = $1`, [user]), 0, t);
  assert.equal(await count('email_links where email = $1', [email]), 0); assert.deepEqual((await site.db.all('select action from audit_log where actor_id = $1 order by entry_id', [user])).map((x) => x.action), ['release.publish']); assert.equal(await count("audit_log where action = 'user.delete' and subject_id = $1", [user]), 1); assert.equal(await count('reports where reporter_id = $1', [user]), 1);
  // the mods
  assert.equal(await count('projects where project_id = any ($1::bigint[])', [[mine.project, draft.project]]), 0); assert.equal(Number((await site.db.one('select owner_id from projects where project_id = $1', [shared.project]))!.owner_id), stays); assert.equal(await count('project_members where project_id = $1', [shared.project]), 0);
  assert.equal((await site.browser().go('/mods/gonemod')).status, 404); const page = await text(site.browser().go('/mods/heldmod')); assert.match(page, new RegExp(`/users/deleted-${user}".{0,120}Deleted user`)); assert.doesNotMatch(page, /leaver/); assert.equal((await site.browser().go(`/users/deleted-${user}`)).status, 200); assert.equal(await count('pack_entries where release_id = $1', [await release(pack.project)]), 0);
  // the ids stay closed, to people and to the game
  assert.deepEqual((await site.db.all("select identifier, state::text, project_id from mod_ids where identifier in ('gonemod', 'draftmod') order by 1")).map((x) => [x.identifier, x.state, x.project_id]), [['draftmod', 'retired', null], ['gonemod', 'retired', null]]); assert.equal((await ownershipOf(site.s, { user_id: stays } as Me, 'gonemod')).state, 'taken');
  const before = site.asked.length, game = await (await site.browser().go('/api/v2/mods/install-information?gv=1.22.8&ids=gonemod')).text(); assert.doesNotMatch(game, /gonemod_1/); assert.equal(site.asked.length, before, 'the official site is not asked for it');
  // the comments
  assert.equal(await count('comments where comment_id = $1', [lone]), 0); assert.deepEqual(Object.values((await site.db.one('select body_md, hidden_at is not null as h from comments where comment_id = $1', [asked]))!), ['[deleted]', true]); assert.equal(await count('comments where comment_id = $1', [reply]), 1); const talk = await text(site.browser().go('/mods/keptmod/comments')); assert.match(talk, /Comment removed/); assert.match(talk, /The answer/); assert.doesNotMatch(talk, /My question|\[deleted\]/);
  assert.deepEqual(Object.values((await site.db.one('select comment_count::int as c, follows::int as f from projects where project_id = $1', [theirs.project]))!), [1, 0]);
  // the files
  assert.deepEqual(await Promise.all([only, alone, face, both].map(there)), [false, false, false, true]); assert.equal(await count('file_removals'), 0);
  // the name and the address are free again, and a "deleted" name is nobody's
  const again = site.browser(); await again.go('/sign-in/email', { form: { email } }); const link = lastLink(); assert.equal((await again.go(link, { form: { handle: 'deleted-9', agree: '1' } })).status, 409); assert.equal((await again.go(link, { form: { handle: 'leaver', agree: '1' } })).status, 303); assert.notEqual((await site.db.one("select user_id from users where handle = 'leaver'"))!.user_id, user);
});
test('deleting an account and leaving its mods', async () => {
  const { b, user } = await join('giver'), a = await addMod(site, 'givenmod', { owner: user }), draft = await addMod(site, 'halfdone', { owner: user, status: 'private' }); await site.db.one("update releases set published_by = $1 where project_id = $2", [user, a.project]);
  assert.equal((await b.go('/account/data/delete', { form: { sure: '1', mods: 'keep' } })).status, 200); const page = await site.browser().go('/mods/givenmod'), t = await page.text(); assert.equal(page.status, 200); assert.match(t, /Deleted user/); assert.doesNotMatch(t, /giver/);
  assert.equal((await site.db.one("select state::text as s from mod_ids where identifier = 'givenmod'"))!.s, 'claimed'); assert.equal((await ownershipOf(site.s, { user_id: 1 } as Me, 'givenmod')).state, 'taken'); assert.match(await text(site.browser().go('/api/v2/mods/install-information?gv=1.22.8&ids=givenmod')), /givenmod_1\.0\.0\.zip/); assert.equal(await count('projects where project_id = $1', [draft.project]), 0, 'a private mod goes');
  const { b: plain, user: nobody } = await join('modless'); assert.doesNotMatch(await text(plain.go('/account/data/delete')), /name="mods"/); assert.equal((await plain.go('/account/data/delete', { form: { sure: '1' } })).status, 200); assert.equal(await count('users where user_id = $1 and deleted_at is not null', [nobody]), 1);
});
test('the hourly work keeps to the limits', async () => {
  const { user } = await join('keeper'), { project } = await addMod(site, 'oldtalk', { owner: user }), ago = (days: number) => `now() - interval '${days} days'`, hidden = async (id: number, days: number) => site.db.one(`update comments set hidden_at = ${ago(days)} where comment_id = $1`, [id]);
  const recent = await say(project, user, 'Recent'), old = await say(project, user, 'Old'), root = await say(project, user, 'Old, answered'); await say(project, user, 'Answer', root); await hidden(recent, 29); await hidden(old, 31); await hidden(root, 31);
  await site.db.one(`insert into audit_log (via, action, subject, subject_id, created_at) values ('session', 'old', 'x', 1, ${ago(366)}), ('session', 'new', 'x', 1, ${ago(364)})`); await site.db.one(`insert into notifications (user_id, kind, project_id, refs, updated_at) values ($1, 'bug', $2, '{1}', ${ago(91)}), ($1, 'comment', $2, '{1}', ${ago(89)})`, [user, project]);
  await site.db.one(`insert into reports (reporter_id, subject, subject_id, category, body, state, created_at, resolved_at) values ($1, 'user', 1, 'other', 'This one is long closed.', 'upheld', ${ago(800)}, ${ago(366)}), ($1, 'user', 1, 'other', 'This one is still open.', 'open', ${ago(800)}, null)`, [user]);
  const kept = await file('files/kept.zip'), stale = await file('uploads/stale'); await site.db.one(`insert into uploads (user_id, kind, object_key, file_name, size_bytes, sha256, info, created_at) values ($1, 'package', 'uploads/stale', 'a.zip', 1, '\\x00'::bytea, '{}', ${ago(2)})`, [user]);
  await hourly(site.s);
  assert.deepEqual((await site.db.all('select body_md from comments where project_id = $1 order by comment_id', [project])).map((x) => x.body_md), ['Recent', '[deleted]', 'Answer']); assert.deepEqual((await site.db.all("select action from audit_log where action in ('old', 'new')")).map((x) => x.action), ['new']); assert.deepEqual((await site.db.all('select kind from notifications where user_id = $1', [user])).map((x) => x.kind), ['comment']); assert.deepEqual((await site.db.all('select body from reports where reporter_id = $1', [user])).map((x) => x.body), ['This one is still open.']);
  assert.deepEqual([await there(kept), await there(stale)], [true, false]);
});
test('a file waits for storage to answer', async () => {
  const key = await file('files/later.zip'); await site.db.one('insert into file_removals (object_key) values ($1)', [key]); await assert.rejects(removeFiles({ ...site.s, files: { ...site.s.files, remove: async () => { throw new Error('storage is down'); } } }), /down/); assert.equal(await count('file_removals'), 1); await removeFiles(site.s); assert.equal(await there(key), false); assert.equal(await count('file_removals'), 0);
});
test('moderation is logged, and the author of a comment is told why', async () => {
  const { b: mod, user: moderator } = await join('warden'), { b, user, email } = await join('shouter'), { project, owner } = await addMod(site, 'loudmod'), id = await say(project, user, 'AAAA'), path = `/mods/loudmod/comments/${id}/remove`; await site.db.one("update users set role = 'moderator' where user_id = $1", [moderator]);
  await site.db.one("update sessions set strong_until = now() + interval '5 minutes' where user_id = $1", [moderator]); const at = `/moderation/comment/${id}`;
  assert.match(await text(mod.go('/mods/loudmod/comments')), new RegExp(at)); assert.match(await text(mod.go(path, { form: {} })), /not your comment/i); assert.match(await text(mod.go(`${at}/remove`, { form: {} })), /Choose the rule/); assert.equal(await count('comments where comment_id = $1 and hidden_at is null', [id]), 1); assert.equal((await mod.go(`${at}/remove`, { form: { rule: 'harassment', why: 'Shouting' } })).status, 303);
  const m = site.sent.at(-1)!; assert.equal(m.to, email); assert.match(m.text, /Reason: Shouting/); assert.match(m.text, /To object/); assert.match(m.text, /AAAA/); assert.deepEqual((await site.db.one("select actor_id::int as a, detail->>'why' as w from audit_log where action = 'comment.remove' and subject_id = $1", [id])), { a: moderator, w: 'Shouting' });
  await site.db.one("update projects set status = 'locked' where project_id = $1", [project]); await site.db.one("update projects set status = 'published' where project_id = $1", [project]); await site.db.one("update releases set state = 'blocked', retraction = 'Harmful' where project_id = $1", [project]); await site.db.one("update ai_disclosures set corrected_by = $2, correction = 'Not true' where release_id in (select release_id from releases where project_id = $1)", [project, moderator]); void owner;
  assert.deepEqual((await site.db.all("select action from audit_log where via = 'database' and created_at > now() - interval '1 minute' order by entry_id desc limit 4")).map((x) => x.action), ['disclosure.correct', 'release.block', 'project.unlock', 'project.lock']);
  await site.db.one('update users set deleted_at = now() where user_id = $1', [user]); assert.equal((await b.go('/account')).status, 302, 'a closed account is signed out'); await site.db.one('update users set deleted_at = null where user_id = $1', [user]);
  assert.deepEqual((await site.db.all("select action, subject_id::int as id, detail->>'to' as role from audit_log where via = 'database' and subject = 'user' order by entry_id")), [{ action: 'user.role', id: moderator, role: 'moderator' }, { action: 'user.close', id: user, role: null }, { action: 'user.reopen', id: user, role: null }]);
  assert.ok(await count("audit_log where action = 'project.delete' and detail->>'slug' = 'gonemod'"));
});
test('an account that nobody signs in to is deleted, after an email', async () => {
  const { b, user, email } = await join('sleeper'), { user: author } = await join('oldauthor'), { user: helper } = await join('helper'), { user: warden } = await join('sleepywarden'), { user: awake } = await join('awake'), all = [user, author, helper, warden];
  const { project } = await addMod(site, 'classic', { owner: author }); await addMod(site, 'unfinished', { owner: user, status: 'draft' }); await site.db.one("insert into project_members (project_id, user_id, role, accepted_at) values ($1, $2, 'maintainer', now())", [project, helper]); await site.db.one("update users set role = 'moderator' where user_id = $1", [warden]);
  const idle = (days: number, who = all) => site.db.one(`update users set signed_in_at = now() - interval '${days} days' where user_id = any ($1::bigint[])`, [who]), gone = async () => (await site.db.all('select user_id::int as id from users where deleted_at is not null and user_id = any ($1::bigint[])', [[...all, awake]])).map((x) => x.id), sent = () => site.sent.filter((m) => /will be deleted/.test(m.subject)).map((m) => m.to);
  await idle(1064); await hourly(site.s); assert.deepEqual(sent(), []);
  await idle(5000); await hourly(site.s); await hourly(site.s); assert.deepEqual(sent(), [email], 'one email, and only to somebody without a published mod'); assert.deepEqual(await gone(), [], 'nobody is deleted before the notice has passed, however long ago they signed in');
  const notice = (days: number) => site.db.one(`update users set idle_warned_at = now() - interval '${days} days' where user_id = $1`, [user]); await notice(29); await hourly(site.s); assert.deepEqual(await gone(), []);
  await notice(31); await b.go('/sign-in/email', { form: { email } }); await b.go(lastLink(), { form: {} }); const back = (await site.db.one('select signed_in_at > now() - interval \'1 hour\' as fresh, idle_warned_at as w from users where user_id = $1', [user]))!;
  assert.deepEqual(back, { fresh: true, w: null }); await hourly(site.s); assert.deepEqual(await gone(), [], 'signing in keeps the account');
  await idle(5000, [user]); await notice(31); await hourly(site.s); assert.deepEqual(await gone(), [user]); assert.equal(await count("projects where slug = 'unfinished'"), 0);
});
