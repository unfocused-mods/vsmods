import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { hourly } from '../src/housekeeping.ts';
import { memoryCache } from '../src/run/memory.ts';
import { sharedCache } from '../src/run/shared-cache.ts';
import type { Cache } from '../src/services.ts';
import { makeSite, type Site } from './site.ts';

let site: Site;
before(async () => { site = await makeSite(); });
after(() => site.close());

const kinds: [string, () => Cache][] = [['in memory', () => memoryCache()], ['in the database', () => sharedCache(site.db)]];
for (const [name, make] of kinds) test(`the cache ${name}: requests sent together are all counted`, async () => {
  const c = make(), all = await Promise.all(Array.from({ length: 20 }, () => c.add('a', 60))); assert.deepEqual(all.sort((x, y) => x - y), Array.from({ length: 20 }, (_, i) => i + 1));
  await c.put('b', { x: [1] }, 60); assert.deepEqual(await c.get('b'), { x: [1] }); await c.put('b', 2, 60); assert.equal(await c.get('b'), 2); assert.equal(await c.get('nothing'), undefined); assert.equal(await c.add('short', 0), 1); assert.equal(await c.add('short', 60), 1);
});
test('guesses at a code run out, however they are sent', async () => {
  const b = site.browser(); await b.go('/sign-in/email', { form: { email: 'g@example.org' } }); const link = /(\/sign-in\/email\/\S+)/.exec(site.sent.at(-1)!.text)![1]!; await b.go(link, { form: { handle: 'guesser', agree: '1' } });
  const tries = await Promise.all(Array.from({ length: 30 }, () => b.go('/confirm', { form: { code: '123456' } }))); assert.equal(tries.filter((r) => r.status === 429).length, 20);
});
test('the hourly work runs, and removes what is old', async () => {
  await sharedCache(site.db).put('old', 1, 0); const { user_id } = (await site.db.one("select user_id from users where handle = 'guesser'"))!; assert.ok(user_id);
  await hourly(site.s); assert.equal((await site.db.one("select count(*)::int as n from cache where key = 'old'"))!.n, 0);
});
test('on Cloudflare, plain http is sent to https before anything else', async () => {
  const { default: worker } = await import('../src/worker.ts'), ask = (url: string) => worker.fetch(new Request(url, { method: 'POST' }), { ORIGIN: 'https://test.example' } as never, { waitUntil: () => {} });
  const r = await ask('http://test.example/mods?q=a%20b');
  assert.equal(r.status, 308); assert.equal(r.headers.get('location'), 'https://test.example/mods?q=a%20b');
});

test('a test site asks for its password, and stays out of search engines', async () => {
  const { createApp } = await import('../src/app.ts'), { readConfig, newKeys } = await import('../src/config.ts'), env = { ORIGIN: 'https://test.example', TEST_SITE: '1', ...await newKeys() };
  await assert.rejects(readConfig(env), /TEST_PASSWORD is not set/);
  const app = createApp({ ...site.s, config: await readConfig({ ...env, TEST_PASSWORD: 'open sesame' }) }), go = (path: string, password?: string) => app.request(path, { headers: password === undefined ? {} : { authorization: `Basic ${btoa(`x:${password}`)}` } }, { ip: '203.0.113.9' });
  for (const p of ['/', '/mods', '/api', '/sign-in', '/account/upload', '/nothing']) { const r = await go(p); assert.equal(r.status, 401, p); assert.match(r.headers.get('www-authenticate')!, /^Basic/); } assert.equal((await go('/', 'wrong')).status, 401); assert.equal((await go('/', '')).status, 401);
  const r = await go('/', 'open sesame'); assert.equal(r.status, 200); assert.equal(r.headers.get('x-robots-tag'), 'noindex, nofollow'); assert.match(await r.text(), /<a class="mark test" href="\/" aria-label="vsmods test"><svg [^>]*><path [^>]*\/><path fill="var\(--y\)"/);
  assert.equal((await go('/api/v1/mods')).status, 200); assert.equal((await go('/api/gameversions')).status, 200); assert.match(await (await go('/robots.txt')).text(), /Disallow: \/\n/); const live = await site.browser().go('/'); assert.equal(live.status, 200); assert.equal(live.headers.get('x-robots-tag'), null);
});
test('the official list adds game versions and reserves ids, and never takes one from a mod here', async () => {
  const { syncOfficial } = await import('../src/sync.ts'), answers: Record<string, unknown> = {
    gameversions: { gameversions: [{ name: '1.17.9' }, { name: '1.97.0-rc.1' }, { name: '1.97.0' }, { name: 'nonsense' }] },
    mods: { mods: [{ modid: 9, modidstrs: ['TwiceUsed', 'bad id', 'Odd_One'] }, { modid: 4, modidstrs: ['twiceused'] }, { modid: 5, modidstrs: null }] },
    authors: { authors: [{ userid: 1, name: 'OldHand' }, { userid: 2, name: 'oldhand' }, { userid: 3, name: 'Somebody_Else' }, { userid: 4, name: 'not a name' }] } };
  const s = { db: site.db, config: site.s.config, fetch: (async (u: string) => Response.json(answers[u.split('/').at(-1)!])) as unknown as typeof fetch };
  assert.deepEqual(await syncOfficial(s), { versions: ['1.97.0-rc.1', '1.97.0'], ids: 2, names: 2 }); assert.deepEqual(await syncOfficial(s), { versions: [], ids: 0, names: 0 });
  assert.doesNotMatch(JSON.stringify(await site.db.all('select * from official_names')), /oldhand/i, 'only checksums are kept');
  assert.deepEqual(await site.db.all("select identifier, state::text, official_id from mod_ids where identifier like 'twice%'"), [{ identifier: 'twiceused', state: 'reserved', official_id: 4 }]); assert.deepEqual(await site.db.one("select spelled, official_id from mod_ids where identifier = 'odd_one'"), { spelled: 'Odd_One', official_id: 9 });
  assert.deepEqual((await site.db.all("select version, stable from game_versions where version like '1.97%' order by version_key")).map((v) => v.stable), [false, true]);
  await assert.rejects(syncOfficial({ ...s, fetch: (async () => new Response('', { status: 503 })) as unknown as typeof fetch }), /answered 503/);
});
