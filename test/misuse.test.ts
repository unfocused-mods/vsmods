// What programs may not do: after their token is gone, with a token for one mod, and as an app nobody checked.
import assert from 'node:assert/strict';
import { after, beforeEach, test } from 'node:test';
import { strToU8 } from 'fflate';
import { deleteAccount } from '../src/auth/delete.ts';
import { closeAccount, reopenAccount } from '../src/moderation.ts';
import { memoryCache } from '../src/run/memory.ts';
import { askNow } from '../src/notify.ts';
import { freeSlug } from '../src/publish/publish.ts';
import { passTo } from '../src/team.ts';
import { ALL, start } from './programs.ts';
import { addVersion, ORIGIN } from './site.ts';

const k = await start(), { site, join, token, api, DISCLOSURE, create, connect, exchange, renew, ask, mcp, held, IP } = k, { db } = site;
beforeEach(() => { site.s.cache = memoryCache(); }); after(() => site.close());
const JSON_BODY = { 'content-type': 'application/json' }, body = (x: object) => held(strToU8(JSON.stringify(x))), idOf = async (slug: string) => String((await db.one('select project_id as id from projects where slug = $1', [slug]))!.id);
const close = async (by: number, whom: number, more: object = { mods: false, comments: false }) => { await db.one("update users set role = 'admin' where user_id = $1", [by]); await closeAccount(site.s, { user_id: by, handle: 'closer', role: 'admin' } as never, whom, { rule: 'malware', why: 'Malware, all of it' } as never, more as never); };
/** A page of the site, with a body that ends later. */
const post = (b: { jar: Map<string, string> }, path: string, h: { body: ReadableStream }) => site.app.request(path, { method: 'POST', headers: { cookie: [...b.jar].map(([a, v]) => `${a}=${v}`).join('; '), origin: ORIGIN, 'content-type': 'application/x-www-form-urlencoded' }, body: h.body, duplex: 'half' } as RequestInit, IP);

test('a request that was open when its token was removed changes nothing', async () => {
  const { b, user } = await join('heldone'), keep = await token(b); await create(keep, 'heldlamp'); const gone = async (t: string, ask: (h: ReturnType<typeof held>) => Promise<{ status: number }>, x: object, end: () => Promise<unknown>) => { const h = body(x), r = ask(h); await h.reading; await end(); h.finish(); const { status } = await r; assert.equal(status, 401, t); };
  const drop = async () => { const id = (await db.one("select max(token_id) as id from api_tokens where user_id = $1 and kind = 'personal'", [user]))!.id; assert.equal((await b.go('/account/access/remove', { form: { id: String(id) } })).status, 303); };
  for (const [method, path, x] of [['PATCH', '/mods/heldlamp/versions/1.0.0', { disclosure: DISCLOSURE }], ['PATCH', '/mods/heldlamp', { obsolete: true }], ['PUT', '/me/following/heldlamp', { notify: true }]] as const) { const t = await token(b); await gone(`${method} ${path}`, (h) => api(t, method, path, h.body, JSON_BODY), x, drop); }
  const now = async () => { const m = (await api(null, 'GET', '/mods/heldlamp')).j; return [m.obsolete, m.disclosure.code, m.followers]; }; assert.deepEqual(await now(), [false, 'none', 0]);
  // The same for an assistant that is disconnected.
  const j = (await exchange((await connect(b)).searchParams.get('code')!)).j, h = body({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'edit_mod', arguments: { mod: 'heldlamp', obsolete: true } } }), r = site.app.request('/mcp', { method: 'POST', headers: { ...JSON_BODY, 'mcp-protocol-version': '2025-11-25', authorization: `Bearer ${j.access_token}` }, body: h.body, duplex: 'half' } as RequestInit, IP); await h.reading;
  assert.equal((await b.go('/account/access/app/remove', { form: { id: String((await db.one('select grant_id as id from oauth_grants where user_id = $1', [user]))!.id) } })).status, 303); h.finish(); await r; assert.deepEqual(await now(), [false, 'none', 0]);
});

test('a closed or deleted account gets no new token or app', async () => {
  const { b, user } = await join('malware'), by = (await join('closer')).user, c = held(strToU8('label=Later&days=365&scope=versions%3Awrite&mod=')), d = held(strToU8('answer=yes&scope=versions%3Awrite&mod=')), later = post(b, '/account/access', c), app = post(b, await ask(), d); await Promise.all([c.reading, d.reading]);
  await close(by, user, { mods: true, comments: true }); for (const x of [c, d]) x.finish(); assert.ok(!/vsmods_pat_[\w-]{43}/.test(await (await later).text())); assert.ok(!(await app).headers.get('location')?.includes('code='));
  await reopenAccount(site.s, { user_id: by, handle: 'closer', role: 'admin' } as never, user); assert.deepEqual(await db.one('select (select count(*)::int from api_tokens where user_id = $1) as t, (select count(*)::int from oauth_grants where user_id = $1) as g', [user]), { t: 0, g: 0 });
  const e = await join('erased'), h = held(strToU8('label=My+real+name&days=365&scope=versions%3Awrite&mod=')), r = post(e.b, '/account/access', h); await h.reading; await deleteAccount(site.s, e.user, 'remove'); h.finish(); await (await r).text(); assert.equal((await db.all('select 1 from api_tokens where user_id = $1', [e.user])).length, 0);
});

test('a link to our page sends nobody to an app without a click, and an app that nobody checked says so', async () => {
  const evil = async (client_name: string) => (await (await site.app.request('/oauth/register', { method: 'POST', body: JSON.stringify({ client_name, redirect_uris: ['https://evil.example/login'] }) }, IP)).json() as any).client_id as string, { b } = await join('clicker');
  const r = await b.go(`/oauth/authorize?client_id=${await evil('x')}&response_type=x`); assert.deepEqual([r.status, r.headers.get('location')], [400, null]); assert.match(await r.text(), /Back to evil\.example/);
  await connect(b, { client_id: await evil('Example App (app.example.org)'), redirect_uri: 'https://evil.example/login' }); assert.match(site.sent.at(-1)!.text, /^Example App \(app\.example\.org\) \(not verified: only the app says what it is called\)/); assert.match(await (await b.go('/account/access')).text(), /Not verified\./);
  const n = site.asked.length; for (let i = 0; i < 120; i++) await b.go(await ask({ client_id: `https://target.example.org/${i}` }), { form: { answer: 'yes' } }); assert.ok(site.asked.length - n <= 60, 'descriptions of apps are not fetched without end');
});

test('a token for one mod learns nothing about another private one', async () => {
  const { b } = await join('limited'), all = await token(b), mods = [['openlamp', 'published'], ['secretlamp', 'private'], ['publiclamp', 'published']] as const; for (const [id, status] of mods) { const { project } = await create(all, id, { status }), { release } = await addVersion(site, project, id, { v: '1.1.0', carried: '1.0.0' }); await askNow(site.s, project, release); }
  const t = await token(b, ['account:read', 'versions:write'], await idOf('openlamp')), seen = async (x: string) => (await api(x, 'GET', '/me/notifications')).j.notifications.map((n: any) => n.mod.slug).sort(); assert.deepEqual(await seen(all), ['openlamp', 'publiclamp', 'secretlamp']); assert.deepEqual(await seen(t), ['openlamp', 'publiclamp']);
});

test('a mod ID means the mod that has it, whatever somebody calls theirs', async () => {
  const a = await token((await join('first')).b), z = await token((await join('squatter')).b); await create(a, 'realid', { name: 'Wanted Lamp' }); await create(z, 'squatlamp', { name: 'RealId' });
  assert.notEqual(await freeSlug(db, 'RealId', 'squatlamp'), 'realid'); await db.one("update projects set slug = 'wanted-lamp' where slug = 'realid'"); await db.one("update projects set slug = 'realid' where slug = 'squatlamp'"); assert.equal((await api(null, 'GET', '/mods/realid')).j.name, 'Wanted Lamp'); assert.equal((await api(z, 'PATCH', '/mods/realid', { obsolete: true })).status, 403);
});

test('access to one mod ends when the mod goes to somebody else', async () => {
  const { b } = await join('seller'), t = await token(b); await create(t, 'soldlamp'); const id = await idOf('soldlamp'), j = (await exchange((await connect(b, { resource: '' }, { scope: ALL, mod: id })).searchParams.get('code')!, { resource: '' })).j, pat = await token(b, ALL, id), buyer = await join('buyer');
  await db.tx((d) => passTo(d, Number(id), buyer.user)); assert.equal((await api(pat, 'GET', '/me')).status, 401); assert.equal((await api(j.access_token, 'GET', '/me')).status, 401); assert.equal((await renew(j.refresh_token)).j.error, 'invalid_grant');
});

test('what an answer says can be sent back, and nothing is lost on the way', async () => {
  const { b } = await join('careful'), t = await token(b), at = '/mods/roundlamp', v = `${at}/versions/1.0.0`; await create(t, 'roundlamp');
  // Null is nothing, as in the answers. What only we say is passed over.
  const d = (await api(t, 'GET', v)).j.disclosure; assert.ok('declared_at' in d && 'declared_for' in d); const same = await api(t, 'PATCH', v, { disclosure: d, sexual_content: null }); assert.equal(same.status, 200, same.text); assert.equal(same.j.disclosure.changed_at, null, 'the same answers are no correction'); assert.equal((await api(t, 'PATCH', v, { disclosure: { ...d, colour: 'red' } })).status, 400); assert.equal((await api(t, 'PATCH', at, { licence: null, category: 'building-light' })).j.licence, 'MIT');
  // Notes stay until somebody says something else.
  const { notes, ...rest } = DISCLOSURE, put = async (x: object) => (await api(t, 'PATCH', v, { disclosure: x })).j.disclosure; await put(DISCLOSURE); assert.equal((await put({ ...rest, code: 'majority_ai' })).notes, notes); assert.equal((await put({ ...rest, notes: 'Other' })).notes, 'Other'); assert.equal((await put({ ...rest, notes: '' })).notes, null);
  // A description says its format, and an assistant gets the words alone unless it asks.
  await db.one("update projects set body = '<h2>Lamps</h2><p>Many</p>', body_format = 'html' where slug = 'roundlamp'"); const whole = (await mcp(t, 'get_mod', { mod: 'roundlamp', formatted: true })).j.result.structuredContent; assert.deepEqual([whole.description, whole.description_format], ['<h2>Lamps</h2><p>Many</p>', 'html']); assert.ok(!(await mcp(t, 'get_mod', { mod: 'roundlamp' })).j.result.structuredContent.description.includes('<'));
  const last = (await api(null, 'GET', '/mods?page=90')).j; assert.equal(last.mods.length, 0); assert.equal(last.total, (await api(null, 'GET', '/mods')).j.total);
});

test('two files with one version: the mod ID says which', async () => {
  const { b } = await join('twin'), t = await token(b), { project } = await create(t, 'twinlamp'), at = '/mods/twinlamp/versions/2.0.0', code = async (q = '') => (await api(null, 'GET', `${at}${q}`)).j.disclosure.code; await db.one("insert into mod_ids (identifier, state, project_id, claimed_at) values ('twinlampserver', 'claimed', $1, now())", [project]);
  for (const id of ['twinlamp', 'twinlampserver']) await addVersion(site, project, id, { v: '2.0.0' }); const e = await api(t, 'PATCH', at, { mod_id: 'TwinLampServer', disclosure: DISCLOSURE }); assert.deepEqual([e.status, e.j.mod_id, e.j.disclosure.code], [200, 'twinlampserver', 'majority_human']);
  assert.deepEqual([await code('?mod_id=twinlamp'), await code('?mod_id=twinlampserver')], ['none', 'majority_human']); assert.equal((await api(null, 'GET', `${at}?mod_id=other`)).status, 404);
});
