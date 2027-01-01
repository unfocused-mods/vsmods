// What programs may not do: after their token is gone, with a token for one mod, as an app nobody checked, and as a workflow that a stranger started.
import assert from 'node:assert/strict';
import { after, beforeEach, test } from 'node:test';
import { strToU8 } from 'fflate';
import { deleteAccount } from '../src/auth/delete.ts';
import { exportAccount, toJson } from '../src/auth/export.ts';
import { closeAccount, reopenAccount } from '../src/moderation.ts';
import { prefsFromCookie } from '../src/prefs.ts';
import { memoryCache } from '../src/run/memory.ts';
import { passTo } from '../src/team.ts';
import { ALL, pngOf, start, world } from './programs.ts';
import { ORIGIN } from './site.ts';

const k = await start(), { site, join, token, api, zip, send, DISCLOSURE, MOD, create, connect, exchange, renew, ask, mcp, statement, held, IP } = k, { db } = site;
beforeEach(() => { site.s.cache = memoryCache(); }); after(() => site.close());
const JSON_BODY = { 'content-type': 'application/json' }, body = (x: object) => held(strToU8(JSON.stringify(x))), idOf = async (name: string) => String((await db.one('select project_id as id from projects where name = $1', [name]))!.id);
const close = async (by: number, whom: number, more: object = { mods: false, comments: false }) => { await db.one("update users set role = 'admin' where user_id = $1", [by]); await closeAccount(site.s, { user_id: by, handle: 'closer', role: 'admin' } as never, whom, { rule: 'malware', why: 'Malware, all of it' } as never, more as never); };
/** A page of the site, with a body that ends later. */
const post = (b: { jar: Map<string, string> }, path: string, h: { body: ReadableStream }) => site.app.request(path, { method: 'POST', headers: { cookie: [...b.jar].map(([a, v]) => `${a}=${v}`).join('; '), origin: ORIGIN, 'content-type': 'application/x-www-form-urlencoded' }, body: h.body, duplex: 'half' } as RequestInit, IP);

test('a request that was open when its token was removed changes nothing', async () => {
  const { b, user } = await join('heldone'), keep = await token(b); await create(keep, 'heldlamp'); const gone = async (t: string, ask: (h: ReturnType<typeof held>) => Promise<{ status: number }>, x: object, end: () => Promise<unknown>) => { const h = body(x), r = ask(h); await h.reading; await end(); h.finish(); const { status } = await r; assert.equal(status, 401, t); };
  const drop = async () => { const id = (await db.one("select max(token_id) as id from api_tokens where user_id = $1 and kind = 'personal'", [user]))!.id; assert.equal((await b.go('/account/access/remove', { form: { id: String(id) } })).status, 303); };
  const version = { upload: await send(keep, { modid: 'heldlamp', version: '6.6.6' }), game_versions: ['1.22.8'], disclosure_same_as: 'latest' };
  for (const [method, path, x] of [['POST', '/mods/heldlamp/versions', version], ['PATCH', '/mods/heldlamp', { summary: 'Late' }], ['POST', '/mods/heldlamp/comments', { text: 'Late' }], ['POST', '/mods', { ...MOD, name: 'Late Lamp', upload: await send(keep, { modid: 'latelamp' }) }], ['PUT', '/me/following/heldlamp', { notify: true }]] as const) { const t = await token(b); await gone(`${method} ${path}`, (h) => api(t, method, path, h.body, JSON_BODY), x, drop); }
  const m = (await api(null, 'GET', '/mods/heldlamp')).j; assert.deepEqual([m.summary, m.latest.version, m.followers], ['Lamps.', '1.0.0', 0]); assert.equal((await api(null, 'GET', '/mods/heldlamp/comments')).j.threads.length, 0); assert.equal((await api(keep, 'GET', '/mods/latelamp')).status, 404);
  // The same for an assistant that is disconnected, an address for an upload, and a workflow.
  const j = (await exchange((await connect(b)).searchParams.get('code')!)).j, h = body({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'publish_version', arguments: { mod: 'heldlamp', ...version } } }), r = site.app.request('/mcp', { method: 'POST', headers: { ...JSON_BODY, 'mcp-protocol-version': '2025-11-25', authorization: `Bearer ${j.access_token}` }, body: h.body, duplex: 'half' } as RequestInit, IP); await h.reading;
  assert.equal((await b.go('/account/access/app/remove', { form: { id: String((await db.one('select grant_id as id from oauth_grants where user_id = $1', [user]))!.id) } })).status, 303); h.finish(); await r; assert.equal((await api(null, 'GET', '/mods/heldlamp/versions/6.6.6')).status, 404);
  const t = await token(b), u = new URL((await mcp(t, 'prepare_upload', { kind: 'image', mod: 'heldlamp' })).j.result.structuredContent.url).pathname, pic = held(pngOf(480, 320)), put = site.app.request(u, { method: 'PUT', body: pic.body, duplex: 'half' } as RequestInit, IP); await pic.reading; await drop(); pic.finish(); assert.ok((await put).status >= 400); assert.equal((await api(null, 'GET', '/mods/heldlamp')).j.images.length, 0);
  assert.equal((await b.go('/account/mods/heldlamp/github', { form: { repository: 'lampworks/lamps', workflow: 'release.yml' } })).status, 303); const ci = (await api(null, 'POST', '/ci-token', { id_token: await statement(), mod: 'heldlamp' })).j.token, mine = { ...version, upload: await send(ci, { modid: 'heldlamp', version: '6.6.7' }) };
  await gone('workflow', (x) => api(ci, 'POST', '/mods/heldlamp/versions', x.body, JSON_BODY), mine, async () => b.go('/account/mods/heldlamp/github/remove', { form: { id: String((await db.one('select publisher_id as id from trusted_publishers where user_id = $1', [user]))!.id) } }));
});

test('a closed or deleted account gets no new mod, token or app', async () => {
  const { b, user } = await join('malware'), by = (await join('closer')).user, t = await token(b), a = body({ ...MOD, name: 'Bad Lamp', upload: await send(t, { modid: 'badlamp' }) }), make = api(t, 'POST', '/mods', a.body, JSON_BODY), c = held(strToU8('label=Later&days=365&scope=versions%3Awrite&mod=')), d = held(strToU8('answer=yes&scope=versions%3Awrite&mod=')), later = post(b, '/account/access', c), app = post(b, await ask(), d); await Promise.all([a.reading, c.reading, d.reading]);
  await close(by, user, { mods: true, comments: true }); for (const x of [a, c, d]) x.finish(); assert.equal((await make).status, 403); assert.ok(!/vsmods_pat_[\w-]{43}/.test(await (await later).text())); assert.ok(!(await app).headers.get('location')?.includes('code=')); assert.equal((await api(null, 'GET', '/mods/badlamp')).status, 404);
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
  const { b } = await join('limited'), all = await token(b); await create(all, 'openlamp'); await create(all, 'secretlamp'); await create(all, 'publiclamp'); const helper = await join('helper'), ht = await token(helper.b), t = await token(b, ['account:read', 'versions:write'], await idOf('openlamp'));
  await db.one("insert into project_members (project_id, user_id, role, accepted_at) values ($1, $2, 'contributor', now())", [await idOf('secretlamp'), helper.user]); await api(all, 'PATCH', '/mods/secretlamp', { visibility: 'private' }); for (const m of ['openlamp', 'secretlamp', 'publiclamp']) assert.equal((await api(ht, 'POST', `/mods/${m}/comments`, { text: 'Words' })).status, 201);
  const seen = async (x: string) => (await api(x, 'GET', '/me/notifications')).j.notifications.map((n: any) => n.mod.slug).sort(); assert.deepEqual(await seen(all), ['openlamp', 'publiclamp', 'secretlamp']); assert.deepEqual(await seen(t), ['openlamp', 'publiclamp']);
  const up = async (x: string, modid: string) => (await api(x, 'POST', '/uploads?name=a.zip', zip({ modid, version: '3.0.0' }))).j.your_mod; assert.deepEqual([await up(t, 'secretlamp'), await up(t, 'openlamp'), await up(all, 'secretlamp')], [null, 'openlamp', 'secretlamp']);
});

test('only a run that somebody with a say in the repository started', async () => {
  const { b } = await join('eventer'), t = await token(b); await create(t, 'eventlamp'); await b.go('/account/mods/eventlamp/github', { form: { repository: 'lampworks/lamps', workflow: 'release.yml' } }); const got: string[] = [];
  for (const event_name of ['issues', 'issue_comment', 'discussion', 'discussion_comment', 'fork', 'watch', 'gollum', 'workflow_run', 'pull_request', 'pull_request_target', 'pull_request_review', 'repository_dispatch', undefined, 'release', 'push', 'workflow_dispatch', 'schedule']) if ((await api(null, 'POST', '/ci-token', { id_token: await statement({ event_name }), mod: 'eventlamp' })).status === 200) got.push(String(event_name)); assert.deepEqual(got, ['release', 'push', 'workflow_dispatch', 'schedule']);
  const page = await (await b.go('/account/mods/eventlamp/github')).text(); for (const x of got) assert.ok(page.includes(`<code>${x}</code>`), x);
});

test('a mod ID means the mod that has it, whatever somebody calls theirs', async () => {
  const a = await token((await join('first')).b), z = await token((await join('squatter')).b); await create(a, 'realid', { name: 'Wanted Lamp' }); const s = await create(z, 'squatlamp', { name: 'RealId' });
  assert.notEqual(s.slug, 'realid'); assert.equal((await api(null, 'GET', '/mods/realid')).j.name, 'Wanted Lamp'); await db.one("update projects set slug = 'realid' where slug = $1", [s.slug]); assert.equal((await api(null, 'GET', '/mods/realid')).j.name, 'Wanted Lamp'); assert.equal((await api(z, 'PATCH', '/mods/realid', { summary: 'Mine' })).status, 403);
});

test('access to one mod ends when the mod goes to somebody else, and the export says where a file was built', async () => {
  const { b, user } = await join('seller'), t = await token(b); await create(t, 'soldlamp'); const id = await idOf('soldlamp'), j = (await exchange((await connect(b, { resource: '' }, { scope: ALL, mod: id })).searchParams.get('code')!, { resource: '' })).j, pat = await token(b, ALL, id), buyer = await join('buyer');
  await db.one(`update releases set built = '{"repository":"Real/Name","commit":"abc","run":"r"}' where identifier = 'soldlamp'`); const x = toJson(await exportAccount(site.s, user, prefsFromCookie(undefined))); assert.ok(x.includes('Real/Name')); assert.ok(!x.includes('token_hash'));
  await db.tx((d) => passTo(d, Number(id), buyer.user, 'maintainer')); assert.equal((await api(pat, 'GET', '/me')).status, 401); assert.equal((await api(j.access_token, 'GET', '/me')).status, 401); assert.equal((await renew(j.refresh_token)).j.error, 'invalid_grant');
});

test('files from GitHub are not fetched without end', async () => {
  const t = await token((await join('ghlimit')).b), url = 'https://github.com/a/b/releases/download/v1/x.zip', n = site.asked.length; world[url] = () => new Response('not a zip'); let last = 0; for (let i = 0; i < 60; i++) last = (await api(t, 'POST', '/uploads/github', { url })).status; assert.deepEqual([site.asked.length - n, last], [40, 429]);
  const two = await token((await join('fileless')).b); for (let i = 0; i < 40; i++) assert.equal((await api(two, 'POST', '/uploads?name=a.zip', zip({ modid: `many${i}` }))).status, 201, `${i}: counted once`); assert.equal((await api(two, 'POST', '/uploads?name=a.zip', zip({ modid: 'manyx' }))).status, 429);
});

test('what an answer says can be sent back, and nothing is lost on the way', async () => {
  const { b } = await join('careful'), t = await token(b), m = await create(t, 'roundlamp'), at = '/mods/roundlamp', v = `${at}/versions/1.0.0`;
  // Null is nothing, as in the answers. What only we say is passed over.
  const d = m.disclosure; assert.ok('declared_at' in d); const same = await api(t, 'PATCH', v, { disclosure: d, changelog: null, sexual_content: null }); assert.equal(same.status, 200, same.text); assert.equal(same.j.disclosure.changed_at, null, 'the same answers are no correction'); assert.equal((await api(t, 'PATCH', v, { disclosure: { ...d, colour: 'red' } })).status, 400); assert.equal((await api(t, 'PATCH', at, { summary: null, name: 'Round Lamp' })).j.summary, 'Lamps.');
  // Notes stay until somebody says something else.
  const { notes, ...rest } = DISCLOSURE, put = async (x: object) => (await api(t, 'PATCH', v, { disclosure: x })).j.disclosure; assert.equal((await put({ ...rest, code: 'majority_ai' })).notes, notes); assert.equal((await put({ ...rest, notes: 'Other' })).notes, 'Other'); assert.equal((await put({ ...rest, notes: '' })).notes, null);
  await api(t, 'PATCH', at, { links: { wiki: 'https://example.org/wiki' } }); assert.equal((await api(t, 'PATCH', at, { links: { wiki: null } })).j.links.wiki ?? null, null); const far = `https://example.org/${'a'.repeat(900)}`; assert.equal((await api(t, 'PATCH', at, { links: { wiki: far } })).j.links.wiki, far);
  // A description keeps its format, or says another.
  await api(t, 'PATCH', at, { description: '<h2>Lamps</h2><p>Many</p>', description_format: 'html' }); assert.equal((await api(t, 'PATCH', at, { description: '**x**' })).status, 400); assert.equal((await api(t, 'PATCH', at, { description_format: 'markdown' })).status, 400); const whole = (await mcp(t, 'get_mod', { mod: 'roundlamp', formatted: true })).j.result.structuredContent; assert.deepEqual([whole.description, whole.description_format], ['<h2>Lamps</h2><p>Many</p>', 'html']); assert.ok(!(await mcp(t, 'get_mod', { mod: 'roundlamp' })).j.result.structuredContent.description.includes('<'));
  // The thumbnail alone can be left out of the slideshow, and a picture is removed once.
  const one = (await api(t, 'POST', `${at}/images`, pngOf(480, 320))).j, two = (await api(t, 'POST', `${at}/images`, pngOf(400, 400))).j; assert.equal((await api(t, 'PATCH', `${at}/images/${one.id}`, { in_slideshow: false })).j.in_slideshow, false); assert.equal((await api(t, 'PATCH', `${at}/images/${two.id}`, { in_slideshow: false })).status, 409); assert.equal((await api(t, 'PATCH', `${at}/images/${two.id}`, { in_slideshow: true })).status, 200); assert.equal((await api(t, 'DELETE', `${at}/images/${two.id}`)).status, 200); assert.equal((await api(t, 'DELETE', `${at}/images/${two.id}`)).status, 404);
  const last = (await api(null, 'GET', '/mods?page=90')).j; assert.equal(last.mods.length, 0); assert.equal(last.total, (await api(null, 'GET', '/mods')).j.total);
});

test('two files with one version: the mod ID says which', async () => {
  const { b } = await join('twin'), t = await token(b); await create(t, 'twinlamp'); const add = async (modid: string, more: object = {}) => api(t, 'POST', '/mods/twinlamp/versions', { upload: await send(t, { modid, version: '2.0.0' }), game_versions: ['1.22.8'], disclosure_same_as: 'latest', ...more });
  await db.one("insert into mod_ids (identifier, state, project_id, claimed_at) values ('twinlampserver', 'claimed', $1, now())", [await idOf('twinlamp')]);  // as an import does
  const a = await add('twinlamp', { changelog: 'Client' }); assert.equal(a.status, 201, a.text); const z = await add('twinlampserver', { changelog: 'Server' }); assert.equal(z.status, 201, z.text); assert.deepEqual([a.j.mod_id, z.j.mod_id, z.j.changelog], ['twinlamp', 'twinlampserver', 'Server'], 'the answer is about the new one');
  for (const [id, words] of [['twinlamp', 'Client'], ['TwinLampServer', 'Server']]) assert.equal((await api(null, 'GET', `/mods/twinlamp/versions/2.0.0?mod_id=${id}`)).j.changelog, words); const e = await api(t, 'PATCH', '/mods/twinlamp/versions/2.0.0', { mod_id: 'twinlampserver', changelog: 'Server too' }); assert.deepEqual([e.j.mod_id, e.j.changelog], ['twinlampserver', 'Server too']); assert.equal((await api(null, 'GET', '/mods/twinlamp/versions/2.0.0?mod_id=twinlamp')).j.changelog, 'Client');
  assert.equal((await api(t, 'POST', '/mods/twinlamp/versions/2.0.0/retract', { mod_id: 'twinlampserver', reason: 'Broken' })).j.mod_id, 'twinlampserver'); assert.equal((await api(null, 'GET', '/mods/twinlamp/versions/2.0.0?mod_id=other')).status, 404);
});
