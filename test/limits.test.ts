// How much one person, one address and one token can do, and that none of it is at the cost of somebody else.
import assert from 'node:assert/strict';
import { after, beforeEach, test } from 'node:test';
import { strToU8, zipSync } from 'fflate';
import { createApp } from '../src/app.ts';
import { scanPackage } from '../src/publish/scan.ts';
import { memoryCache } from '../src/run/memory.ts';
import { sharedCache } from '../src/run/shared-cache.ts';
import { ALL, pngOf, start } from './programs.ts';
import { addMod, ORIGIN } from './site.ts';

const k = await start(), { site, join, token, api, create, connect, exchange, renew, statement, mcp } = k, { db } = site;
beforeEach(() => { site.s.cache = memoryCache(); }); after(() => site.close());
const from = async (ip: string, path: string, init: RequestInit = {}) => site.app.request(path, init, { ip }), many = async (n: number, f: (i: number) => Promise<Response>) => { const l = await Promise.all(Array.from({ length: n }, (_, i) => f(i))); for (const r of l) await r.body?.cancel(); return l.filter((r) => r.status === 429).length; };
const idOf = async (slug: string) => Number((await db.one('select project_id as id from projects where slug = $1', [slug]))!.id);

test('requests are counted for a connection, and for an account where there is a token', async () => {
  assert.equal(await many(310, (i) => from(`2001:db8:1:2::${i.toString(16)}`, '/api/v1/keys')), 10, 'an IPv6 network is one'); assert.equal((await from('2001:db8:1:3::1', '/api/v1/keys')).status, 200);
  const r = await from('2001:db8:1:2::1', '/api/v1/keys'), wait = Number(r.headers.get('retry-after')); assert.equal(r.status, 429); assert.ok(wait > 0 && wait <= 60, String(wait)); assert.match(r.headers.get('access-control-expose-headers')!, /retry-after/);
  const [a, b] = [await token((await join('sharer')).b), await token((await join('neighbour')).b)], as = (t: string) => from('198.51.100.1', '/api/v1/keys', { headers: { authorization: `Bearer ${t}` } });
  await many(310, () => from('198.51.100.1', '/api/v1/keys')); assert.equal(await many(310, () => as(a)), 10); assert.deepEqual([(await from('198.51.100.1', '/api/v1/keys')).status, (await as(a)).status, (await as(b)).status], [429, 429, 200], 'neither takes from the other');
  await many(3000, () => as('wrong')); assert.equal((await as(b)).status, 429, 'an address has an end as well');
  const ask = (t: string) => from('198.51.100.2', '/mcp', { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${t}` }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'ping' }) }); assert.equal(await many(125, () => ask(a)), 5); assert.equal((await ask(b)).status, 200); assert.ok(Number((await ask(a)).headers.get('retry-after')) > 0);
});

test('many copies of the site count together, and a flood asks the database nothing', async () => {
  const all = sharedCache(db); let asked = 0; const far = { ...all, add: (k: string, n: number) => { asked++; return all.add(k, n); } }, copies = Array.from({ length: 5 }, () => createApp({ ...site.s, cache: far, over: memoryCache(50) })), ask = async (i: number, ip = '198.51.100.20') => copies[i % 5]!.request('/api/v1/keys', {}, { ip });
  assert.equal(await many(400, (i) => ask(i)), 100); const before = asked; assert.equal(await many(200, (i) => ask(i)), 200); assert.equal(asked, before); const wait = Number((await ask(0)).headers.get('retry-after')); assert.ok(wait > 0 && wait <= 60, String(wait)); assert.equal((await ask(0, '198.51.100.21')).status, 200);
  await db.one("update cache set until = now() where key like 'limit:api:%'"); const fresh = createApp({ ...site.s, cache: far, over: memoryCache(50) }); assert.equal((await fresh.request('/api/v1/keys', {}, { ip: '198.51.100.20' })).status, 200, 'after the minute it begins again');
});

test('pages have a limit for each address, and a refusal is a page too', async () => {
  const html = { accept: 'text/html', cookie: 'session=made-up; prefs=' }; assert.equal(await many(610, (i) => from('198.51.100.30', `/mods?q=word${i}`, { headers: html })), 10); const r = await from('198.51.100.30', '/', { headers: html }), t = await r.text(); assert.equal(r.status, 429); assert.match(t, /<h1[^>]*>Too many requests/); assert.ok(Number(r.headers.get('retry-after')) > 0); assert.doesNotMatch(r.headers.get('cache-control')!, /public/);
  assert.equal((await from('198.51.100.30', '/sign-in/email', { method: 'POST', headers: { origin: ORIGIN } })).status, 429, 'forms are counted with them'); for (const p of ['/api/v1/keys', '/api/gameversions', '/images/0.png', '/download/999']) assert.notEqual((await from('198.51.100.30', p)).status, 429, `${p} is counted by itself`); assert.equal((await from('198.51.100.31', '/mods')).status, 200);
  // Over the limit, nothing at all is asked of the database.
  let asked = 0; const { one, all } = db, far = sharedCache(db), copy = createApp({ ...site.s, cache: far, over: memoryCache(50), db: { ...db, one: ((...a: Parameters<typeof one>) => { asked++; return one.apply(db, a); }) as typeof one, all: ((...a: Parameters<typeof all>) => { asked++; return all.apply(db, a); }) as typeof all } }), go = async (i: number) => copy.request(`/mods/nothere${i}`, { headers: { cookie: 'session=made-up' } }, { ip: '198.51.100.32' });
  assert.equal(await many(620, go), 20); const before = asked; assert.ok(before > 600); assert.equal(await many(100, go), 100); assert.equal(asked, before);
});

test('the game asks as often as it needs to, and sends no flood to the Mod DB', async () => {
  const at = (ids: string[]) => `/api/v2/mods/install-information?gv=1.22.8&ids=${ids.join(',')}`, lot = (n: number) => Array.from({ length: 1000 }, (_, i) => `x${n}y${i}@1.0.0`), asked = () => site.asked.filter((u) => u.pathname === '/api/v2/mods/install-information').length;
  const first = asked(), l = await Promise.all(Array.from({ length: 20 }, (_, n) => from('198.51.100.3', at(lot(n))))); assert.ok(asked() - first <= 60, String(asked() - first)); assert.ok(l.every((r) => r.status === 200)); for (const r of l) await r.body?.cancel();
  const before = asked(), odd = await (await from('198.51.100.4', at(['a b@1.0.0', '<x>', `${'l'.repeat(65)}@1.0.0`]))).json() as any; assert.deepEqual(Object.values(odd.data).map((x: any) => x.errorCode), [4041, 4041, 4041]); assert.equal(asked(), before, 'what cannot be a mod ID is not asked for');
  await addMod(site, 'here'); assert.equal(await many(305, () => from('198.51.100.5', at(['here@1.0.0']))), 5); assert.ok(Number((await from('198.51.100.5', '/api/mods')).headers.get('retry-after')) > 0);
});
for (const [name, make] of [['in memory', () => memoryCache(50)], ['in the database', () => sharedCache(db)]] as const) test(`the cache ${name}: many at once, and how long a count lasts`, async () => {
  const c = make(); await c.putAll([['official:a', 1], ['official:b', { x: 2 }], ['official:a', 3]], 60); await c.putAll([], 60); assert.deepEqual([...await c.all(['official:a', 'official:b', 'official:c'])].sort(), [['official:a', 3], ['official:b', { x: 2 }]]);
  assert.equal(await c.left('nobody'), 0); await c.add('counted', 30); assert.ok([29, 30].includes(await c.left('counted'))); await c.putAll(Array.from({ length: 200 }, (_, i) => [`official:${i}`, i]), 60); assert.equal(await c.add('counted', 30), 2, 'answers of the Mod DB push out no count');
});

test('downloads from one network count once', async () => {
  const { files } = await addMod(site, 'counted'), before = (await db.one("select downloads from projects where slug = 'counted'"))!.downloads; for (let i = 1; i < 20; i++) assert.equal((await from(`2001:db8:9:9::${i}`, `/download/${files['1.0.0']}`)).status, 302); await site.counter.flush();
  assert.equal(Number((await db.one("select downloads from projects where slug = 'counted'"))!.downloads) - Number(before), 1);
});

test('a long thread comes in parts, on the site and in the API', async () => {
  const { b, user } = await join('talker'), { project } = await addMod(site, 'talked'), t = await token(b), root = Number((await db.one("insert into comments (project_id, user_id, body_md, created_at) values ($1, $2, 'Begins', now() - interval '2 days') returning comment_id as id", [project, user]))!.id);
  await db.one("insert into comments (project_id, user_id, parent_id, body_md, created_at) select $1, $2, $3, 'Reply ' || n, now() - interval '1 day' + n * interval '1 second' from generate_series(1, 240) n", [project, user, root]); const get = async (q = '') => (await api(t, 'GET', `/mods/talked/comments${q}`)).j;
  const all = await get(), [x] = all.threads; assert.deepEqual([all.total, x.replies.length, x.more_replies, x.replies[0].text, x.replies[49].text], [1, 50, 190, 'Reply 1', 'Reply 50']);
  const last = await get(`?thread=${root}&limit=100&page=3`); assert.deepEqual([last.total, last.threads[0].id, last.threads[0].replies.map((r: any) => r.text).join(), last.threads[0].more_replies], [240, root, Array.from({ length: 40 }, (_, i) => `Reply ${201 + i}`).join(), 0]); assert.equal((await get(`?thread=${root}&limit=100&page=2`)).threads[0].more_replies, 40); assert.deepEqual((await get(`?thread=${root}&page=99`)).threads[0].replies, []);
  for (const id of [x.replies[3].id, 999_999_999]) assert.equal((await api(t, 'GET', `/mods/talked/comments?thread=${id}`)).status, 404);
  const page = async (q = '') => (await from('198.51.100.6', `/mods/talked/comments${q}`)).text(), shown = (h: string) => [...h.matchAll(/Reply (\d+)/g)].map((m) => Number(m[1])); const short = await page(); assert.deepEqual(shown(short), Array.from({ length: 10 }, (_, i) => i + 1)); assert.match(short, new RegExp(`href="/mods/talked/comments\\?at=${root}#comments"[^>]*>230 more replies<`));
  const whole = await page(`?at=${root}`); assert.equal(shown(whole).length, 100); assert.match(whole, new RegExp(`at=${root}&amp;replies=200|at=${root}&#38;replies=200`)); assert.match(whole, /140 more replies/); assert.equal(shown(await page(`?at=${root}&replies=300`)).length, 240); const far = Number((await db.one("select comment_id as id from comments where body_md = 'Reply 230'"))!.id); assert.ok(shown(await page(`?at=${far}`)).includes(230), 'the one that was asked for is there');
  // However long they are, an answer has an end. The first comment of a thread always comes.
  await db.one("update comments set body_md = repeat('x', 10000) where parent_id = $1", [root]); const r = await api(t, 'GET', `/mods/talked/comments?thread=${root}&limit=100`); assert.ok(r.text.length < 1_100_000, String(r.text.length)); assert.equal(r.j.threads[0].replies.length, 100);
  await db.one("insert into comments (project_id, user_id, body_md) select $1, $2, 'T' from generate_series(1, 5)", [project, user]); await db.one("insert into comments (project_id, user_id, parent_id, body_md) select $1, $2, comment_id, repeat('y', 10000) from comments, generate_series(1, 50) where body_md = 'T'", [project, user]); const big = await api(t, 'GET', '/mods/talked/comments?limit=100'); assert.ok(big.text.length < 1_200_000, String(big.text.length)); assert.equal(big.j.threads.length, 6); assert.ok(big.j.threads.every((h: any) => h.replies.length + h.more_replies === (h.id === root ? 240 : 50)));
});
test('changelogs have an end too, and one version is always whole', async () => {
  const { b } = await join('chronicler'), t = await token(b), { project } = await addMod(site, 'logged', { versions: Array.from({ length: 24 }, (_, i) => ({ v: `1.0.${i}`, games: ['1.22.8'] })) }); await db.one("update releases set changelog_md = repeat('z', 50000) where project_id = $1", [project]);
  const l = (await api(t, 'GET', '/mods/logged/versions')).j.versions; assert.deepEqual([l.length, l.filter((v: any) => v.changelog !== null).length, l[0].changelog.length, l[23].changelog], [24, 20, 50_000, null]); assert.equal((await api(t, 'GET', '/mods/logged/versions/1.0.0')).j.changelog.length, 50_000);
  const game = (await (await from('198.51.100.7', '/api/mod/logged')).json() as any).mod.releases; assert.equal(game.filter((r: any) => r.changelog).length, 20); const page = await (await from('198.51.100.7', '/mods/logged/changelog')).text(); assert.ok(page.length < 500_000); assert.match(page, /Too long to show here/); assert.equal((await mcp(t, 'get_versions', { mod: 'logged', limit: 100 })).j.result.structuredContent.versions.length, 24);
});
test('an edited comment counts like a new one, and closed is closed', async () => {
  const { b } = await join('editor'), t = await token(b), { project } = await addMod(site, 'edited'), id = (await api(t, 'POST', '/mods/edited/comments', { text: 'One' })).j.id, edit = (text: string) => api(t, 'PATCH', `/mods/edited/comments/${id}`, { text });
  assert.equal((await edit('x'.repeat(10_001))).status, 403); const l = []; for (let i = 0; i < 20; i++) l.push((await edit(`Edit ${i}`)).status); assert.deepEqual([l.filter((s) => s === 200).length, l.at(-1)], [18, 429]); site.s.cache = memoryCache(); await db.one('update projects set comments_open = false where project_id = $1', [project]); assert.equal((await edit('Later')).status, 403);
  const page = async () => (await b.go('/mods/edited/comments')).text(); assert.doesNotMatch(await page(), /<summary class="link">Edit/); assert.equal((await api(t, 'DELETE', `/mods/edited/comments/${id}`)).status, 200, 'their own can still go'); await db.one('update projects set comments_open = true where project_id = $1', [project]);
  await db.one("insert into comments (project_id, user_id, body_md) select $1, user_id, repeat('i', 12000) from users where handle = 'editor'", [project]); const long = Number((await db.one('select max(comment_id) as id from comments'))!.id); assert.equal((await api(t, 'PATCH', `/mods/edited/comments/${long}`, { text: 'j'.repeat(12_000) })).status, 200, 'one that came long from the Mod DB can stay as long'); assert.match(await page(), /<summary class="link">Edit/);
});

test('images sent at once do not go over the limit', async () => {
  const { b } = await join('painter'), t = await token(b); await create(t, 'painted'); const p = await idOf('painted'); await db.one("insert into project_images (project_id, object_key, role, position, width, height) select $1, 'n' || n || '.png', 'gallery', n, 100, 100 from generate_series(1, 28) n", [p]);
  const l = await Promise.all(Array.from({ length: 6 }, (_, i) => api(t, 'POST', '/mods/painted/images', pngOf(400 + i, 300)))); assert.equal(l.filter((r) => r.status === 201).length, 2); assert.equal((await db.one('select count(*)::int as n from project_images where project_id = $1', [p]))!.n, 30);
});

test('a refresh token asked for twice gives the same tokens, and a copy is noticed', async () => {
  const { b, user } = await join('appuser'), one = (await exchange((await connect(b)).searchParams.get('code')!)).j.refresh_token, [x, y] = await Promise.all([renew(one), renew(one)]); assert.deepEqual([x.status, y.status], [200, 200]); assert.deepEqual(y.j, x.j);
  assert.doesNotMatch(JSON.stringify((await db.all("select encode(answer, 'escape') as a from oauth_secrets where answer is not null")).map((r) => r.a)), /vsmods_/, 'kept encrypted'); const next = (await renew(x.j.refresh_token)).j; assert.ok(next.refresh_token);
  await db.one("update oauth_secrets set used_at = used_at - interval '31 seconds' where used_at is not null"); assert.equal((await renew(y.j.refresh_token)).status, 400); assert.equal((await renew(next.refresh_token)).status, 400, 'nobody has it any more'); assert.equal((await db.one('select count(*)::int as n from oauth_grants where user_id = $1', [user]))!.n, 0);
});
test('a token for one mod comments on and follows that mod only', async () => {
  const { b, user } = await join('onemod'), all = await token(b); await create(all, 'minelamp'); await addMod(site, 'otherlamp'); const t = await token(b, ALL, String(await idOf('minelamp')));
  for (const [s, method, path, x] of [[403, 'POST', '/mods/otherlamp/comments', { text: 'Hi' }], [201, 'POST', '/mods/minelamp/comments', { text: 'Hi' }], [403, 'PUT', '/me/following/otherlamp', {}], [200, 'PUT', '/me/following/minelamp', {}], [403, 'DELETE', '/me/following/otherlamp', undefined]] as const) { const r = await api(t, method, path, x); assert.equal(r.status, s, `${method} ${path} ${r.text}`); if (s === 403) assert.match(r.text, /for another mod/); }
  const theirs = (await api(all, 'POST', '/mods/otherlamp/comments', { text: 'Mine' })).j.id; for (const [m, x] of [['PATCH', { text: 'Changed' }], ['DELETE', undefined]] as const) assert.equal((await api(t, m, `/mods/otherlamp/comments/${theirs}`, x)).status, 403);
  for (const mod of ['minelamp', 'otherlamp']) await db.one("insert into notifications (user_id, kind, project_id, refs) values ($1, 'release', $2, '{1}')", [user, await idOf(mod)]); await api(t, 'POST', '/me/notifications/read', {}); assert.deepEqual((await db.all('select p.slug::text as s from notifications n join projects p using (project_id) where n.user_id = $1 and n.read_at is null', [user])).map((r) => r.s), ['otherlamp']);
});
test('a repository that was made again under the same name does not publish', async () => {
  const { b } = await join('repoowner'), t = await token(b); await create(t, 'repolamp'); await b.go('/account/mods/repolamp/github', { form: { repository: 'lampworks/lamps', workflow: 'release.yml' } }); const run = async (more: object) => (await api(null, 'POST', '/ci-token', { id_token: await statement(more as never), mod: 'repolamp' })).status;
  assert.equal(await run({ repository_id: undefined }), 401); assert.deepEqual([await run({ repository_id: '777' }), await run({ repository_id: '888' }), await run({ repository_id: '777' })], [200, 403, 200]);
});

test('somebody who asks for links to an address does not stop the person who reads it', async () => {
  const ask = (ip: string, email = 'reader@example.org') => from(ip, '/sign-in/email', { method: 'POST', headers: { origin: ORIGIN, 'content-type': 'application/x-www-form-urlencoded' }, body: `email=${encodeURIComponent(email)}` }), l = []; for (let i = 0; i < 7; i++) l.push((await ask(`2001:db8:5:5::${i}`)).status);
  assert.deepEqual(l, [200, 200, 200, 200, 200, 429, 429]); assert.equal((await ask('198.51.100.8')).status, 200); const n = []; for (let i = 0; i < 30; i++) n.push((await ask(`198.51.101.${i}`)).status); assert.equal(n.filter((s) => s === 200).length, 20 - 6, 'but nobody gets more than twenty an hour');
});

test('what cannot be stored or is not known is refused in words', async () => {
  const { b } = await join('nuller'), t = await token(b); await addMod(site, 'nulled');
  for (const u of ['/api/v1/mods?q=%00', '/api/mod/%00', '/api/mods?text=%00', '/mods?q=%00', '/mods/%00', '/users/%00', '/api/v1/mods/%00', '/api/v1/users/%00']) { const r = await from('198.51.100.9', u); await r.body?.cancel(); assert.ok([400, 404].includes(r.status), `${u} ${r.status}`); }
  for (const sort of ['constructor', '__proto__', 'tostring', 'nothing']) assert.equal((await from('198.51.100.9', `/api/mods?orderby=${sort}`)).status, 200, sort);
  assert.match((await api(t, 'POST', '/mods/nulled/comments', { text: 'a\0b' })).text, /character that cannot be stored/); assert.match(JSON.stringify((await mcp(t, 'write_comment', { mod: 'nulled', text: 'a\0b' })).j), /cannot be stored/); assert.equal((await b.go('/mods/nulled/comments', { form: { body: 'a\0b', kind: 'comment' } })).status, 400);
});

test('what a computer runs by itself is found, under either name in the zip', async () => {
  const info = { 'modinfo.json': strToU8(JSON.stringify({ type: 'content', modid: 'kinds', name: 'K', version: '1.0.0' })) }, scan = (z: Uint8Array) => scanPackage(async (a, n) => z.slice(a, a + n), z.length), x = strToU8('x');
  const runs = ['a.js', 'b.jse', 'c.msp', 'd.url', 'e.py', 'f.application', 'g.gadget', 'h.msix', 'i.exe', 'j.LNK', 'k.chm', 'l.desktop'], not = ['assets/x/shapes/a.json', 'assets/x/textures/b.png', 'assets/x/lang/pl.json', 'readme.md', 'c.cs', 'd.dll', 'e.pdb', 'f.ogg', 'g.js.json']; const p = await scan(zipSync({ ...info, ...Object.fromEntries([...runs, ...not].map((n) => [n, x])) })); assert.deepEqual([...p.programs].sort(), [...runs].sort());
  const z = zipSync({ ...info, 'readme.txt': x }), at = Buffer.from(z).indexOf('readme.txt'); z.set(strToU8('readme.exe'), at); await assert.rejects(scan(z), /readme\.txt has two names/);
  const wide = zipSync({ ...info, ...Object.fromEntries(Array.from({ length: 300 }, (_, i) => [`assets/${i}.bin`, crypto.getRandomValues(new Uint8Array(20_000))])) }); let reads = 0; await scanPackage(async (a, n) => { reads++; return wide.slice(a, a + n); }, wide.length); assert.ok(reads < 15, `${reads} reads for 6 MB`);
});
