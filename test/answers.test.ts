// The documents of the API, held against what the site answers: each answer has every field that its description names, and no other.
import assert from 'node:assert/strict';
import { after, beforeEach, test } from 'node:test';
import { ANSWERS, fieldsOf, OBJECTS } from '../src/api/answers.ts';
import { TOOLS } from '../src/api/mcp.ts';
import { OPERATIONS } from '../src/api/operations.ts';
import { ENDPOINTS } from '../src/api/reference.ts';
import { announce, askNow } from '../src/notify.ts';
import { settle } from '../src/publish/publish.ts';
import { memoryCache } from '../src/run/memory.ts';
import { start } from './programs.ts';
import { addComment, addMod, addVersion, ORIGIN } from './site.ts';

const w = await start(), { site, join, token, create, DISCLOSURE } = w, { db } = site;
beforeEach(() => { site.s.cache = memoryCache(); }); after(() => site.close());
const open = async (path: string) => (await site.app.request(path, {}, { ip: '203.0.113.7' })).text(), doc = JSON.parse(await open('/api/v1/openapi.json'));

// ---- a small validator for what the document uses of JSON Schema
/** Every place in the descriptions where something was seen, and where null was. A field that an object has from another one counts there. */
const seen = { value: new Set<string>(), null: new Set<string>() };
const home = (name: string, k: string): string => { const from = OBJECTS[name]?.from; return from && k in fieldsOf(from) ? home(from, k) : name; }, placeOf = (at: string, k: string): string => `${at in OBJECTS ? home(at, k) : at}.${k}`;
const nameOf = (s: any): string => s.$ref.split('/').at(-1), nullable = (s: any): boolean => [s.type].flat().includes('null') || !!s.anyOf?.some((x: any) => x.type === 'null');
const IS: Record<string, (v: any) => boolean> = { string: (v) => typeof v === 'string', integer: Number.isSafeInteger, boolean: (v) => typeof v === 'boolean', array: Array.isArray, object: (v) => typeof v === 'object' && !Array.isArray(v) };
const FORMATS: Record<string, (v: string) => boolean> = { 'date-time': (v) => /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(v) && !Number.isNaN(Date.parse(v)), uri: (v) => /^https?:/.test(v) && URL.canParse(v) };
/** What is wrong with an answer. `at`: the place in the description. */
function wrong(s: any, v: any, at: string): string[] {
  seen[v === null ? 'null' : 'value'].add(at); if (v === null) return nullable(s) ? [] : [`${at} is null`]; if (v === undefined) return [`${at} is undefined`];
  const to = s.$ref ? s : s.anyOf?.find((x: any) => x.$ref); if (to) return wrong(doc.components.schemas[nameOf(to)], v, nameOf(to));
  const type = [s.type].flat().find((t: string) => t !== 'null'); if (!IS[type]) return [`${at}: the schema has no type`]; if (!IS[type](v)) return [`${at} is no ${type}: ${JSON.stringify(v)}`];
  if (s.enum && !s.enum.includes(v)) return [`${at} is none of ${s.enum.join(', ')}: ${v}`]; if (s.format && !FORMATS[s.format]!(v)) return [`${at} is no ${s.format}: ${v}`];
  if (type === 'array') return v.flatMap((x: any) => wrong(s.items, x, `${at}[]`)); if (type !== 'object') return [];
  return [...s.required.filter((k: string) => !(k in v)).map((k: string) => `${placeOf(at, k)} is missing`), ...Object.entries(v).flatMap(([k, x]) => (s.properties[k] ? wrong(s.properties[k], x, placeOf(at, k)) : [`${at}.${k} is not in the schema`]))];
}
/** Every place there is, and whether null can be there. */
const places = (s: any, at: string): [string, boolean][] => [[at, nullable(s)], ...(s.items ? places(s.items, `${at}[]`) : []), ...Object.entries(s.properties ?? {}).flatMap(([k, x]) => places(x, placeOf(at, k)))];

const called = new Set<string>(), find = (method: string, path: string) => ENDPOINTS.find((e) => e.method === method && new RegExp(`^${e.path.replace(/\{\w+\}/g, '[^/]+')}$`).test(`/api/v1${path.split('?')[0]}`))!;
const schemaAt = (method: string, path: string, status: number): any => doc.paths[path][method.toLowerCase()].responses[status]?.content['application/json'].schema;
/** Asks, and checks the answer. */
async function api(t: string | null, method: string, path: string, body?: unknown): Promise<any> {
  const e = find(method, path), name = `${method} ${e.path}`, r = await w.api(t, method, path, body), s = schemaAt(method, e.path, r.status); assert.ok(r.status < 300, `${name}: ${r.text}`); assert.ok(s, `${name}: nothing says that it answers ${r.status}`);
  assert.deepEqual(wrong(s, r.j, name), [], name); called.add(name); return r.j;
}
const idOf = async (slug: string) => Number((await db.one('select project_id as id from projects where slug = $1', [slug]))!.id);

test('the lists that everything else is chosen from', async () => { for (const p of ['/categories', '/tags', '/game-versions']) await api(null, 'GET', p); });

test('mods: what their author sees, what everybody sees, and every state', async () => {
  const { b, user } = await join('maker'), t = await token(b), helper = await join('helper'), { project: soft } = await create(t, 'soft', { name: 'Soft' }), { project: hard } = await create(t, 'hard', { name: 'Hard', versions: [{ v: '1.0.0', programs: ['tools/run.bat'] }] });
  await db.one("update projects set tags = '{Food}', source_url = null, source_access = 'closed' where project_id = $1", [soft]); await db.one("insert into release_dependencies (release_id, identifier, min_version) select release_id, x.id, x.v from releases, (values ('other', ''), ('soft', '1.0.0')) as x(id, v) where project_id = $1", [hard]); assert.deepEqual((await api(t, 'GET', '/mods/hard')).latest.dependencies.map((d: any) => d.min_version), ['', '1.0.0']);
  await db.one("update projects set (issues_url, wiki_url, website_url, video_url) = ('https://example.org/issues', 'https://example.org/wiki', 'https://example.org', 'https://example.org/video') where project_id = $1", [hard]); await api(t, 'PATCH', '/mods/hard', { obsolete: true, obsolete_reason: 'Use Soft', donate: 'https://example.org/give' }); await db.one("insert into project_members (project_id, user_id, role, accepted_at) values ($1, $2, 'maintainer', now())", [hard, helper.user]);
  // Versions: retracted, with the answers of the one before, changed after that, corrected, held, and blocked.
  await addVersion(site, soft, 'soft', { v: '1.1.0', carried: '1.0.0' }); await addVersion(site, soft, 'soft', { v: '1.2.0', state: 'blocked', why: 'Malicious' }); const { release: held } = await addVersion(site, soft, 'soft', { v: '1.3.0', open: true }), { release: back } = await addVersion(site, soft, 'soft', { v: '0.9.0', state: 'retracted', why: 'Burns houses' }); await settle(db, soft);
  assert.equal((await api(null, 'GET', '/mods/soft/versions/1.1.0')).disclosure.declared_for, '1.0.0'); await api(null, 'GET', '/mods/soft/versions/0.9.0'); const at = '/mods/soft/versions/1.1.0'; await api(t, 'PATCH', at, { disclosure: DISCLOSURE }); assert.ok((await api(t, 'PATCH', at, { disclosure: { ...DISCLOSURE, code: 'majority_ai' } })).disclosure.changed_at);
  await db.one("update ai_disclosures set correction = 'The textures are generated.' where release_id = (select release_id from releases where identifier = 'soft' and version = '1.1.0')"); await api(null, 'GET', at);
  assert.deepEqual((await api(t, 'GET', '/mods/soft/versions')).versions.map((v: any) => v.state), ['held', 'blocked', 'public', 'public', 'retracted']); assert.equal((await api(null, 'GET', '/mods/soft/versions')).versions.length, 4); await db.one('update releases set public_at = null where release_id = $1', [held]); await api(t, 'GET', '/mods/soft/versions/1.3.0'); assert.ok(back);
  // A list with very long changelogs leaves some of them out.
  await db.one("update releases set changelog_md = repeat('z', 600000) where identifier = 'soft'"); assert.deepEqual((await api(null, 'GET', '/mods/soft/versions')).versions.map((v: any) => v.changelog === null), [false, true, true, true]); await db.one("update releases set changelog_md = 'More' where identifier = 'soft'");
  // A draft has next to nothing. One that a moderator locked is there for its team only.
  await db.one("insert into projects (kind, owner_id, slug, name) values ('mod', $1, 'unfinished', 'Unfinished')", [user]); const draft = await api(t, 'GET', '/mods/unfinished'); assert.deepEqual([draft.visibility, draft.category, draft.latest, draft.mod_db], ['draft', null, null, null]);
  await create(t, 'shut'); await db.one("update projects set status = 'locked', moddb_read_at = null where slug = 'shut'"); const shut = await api(t, 'GET', '/mods/shut'); assert.deepEqual([shut.visibility, shut.mod_db.read_at], ['locked', null]); assert.equal((await w.api(null, 'GET', '/mods/shut')).status, 404);
  const mine = (await api(t, 'GET', '/me/mods')).mods; assert.deepEqual(mine.map((x: any) => [x.slug, x.latest_version]).sort(), [['hard', '1.0.0'], ['shut', '1.0.0'], ['soft', '1.1.0'], ['unfinished', null]]); assert.equal((await api(await token(helper.b), 'GET', '/me/mods')).mods[0].your_role, 'maintainer');
  // A tool has no mod ID, and its side is not known.
  const tool = await addMod(site, 'mapper', { owner: user }); await db.one("update projects set kind = 'tool', side = null where project_id = $1", [tool.project]); await db.one('update releases set identifier = null where project_id = $1', [tool.project]); await db.one("update mod_ids set state = 'retired', project_id = null where identifier = 'mapper'");
  assert.deepEqual((await api(null, 'GET', '/mods/mapper')).mod_ids, []); await api(null, 'GET', '/mods?limit=5&page=1&status=current,obsolete'); await api(null, 'GET', '/mods/hard'); await api(t, 'PATCH', '/mods/soft', { licence: 'MIT' });
  // Images, and what hides a mod from a search.
  const { project: painted } = await create(t, 'painted'); await db.one("insert into project_images (project_id, object_key, role, position, width, height, caption, hidden) values ($1, 'one.png', 'card', 0, 480, 320, '', true), ($1, 'two.png', 'gallery', 1, 400, 400, 'At night', false)", [painted]); assert.deepEqual((await api(null, 'GET', '/mods/painted')).images.map((i: any) => [i.thumbnail, i.in_slideshow, i.caption]), [[true, false, null], [false, true, 'At night']]);
  await api(t, 'PATCH', '/mods/painted/versions/1.0.0', { sexual_content: ['kink'], disclosure: { ...DISCLOSURE, answers: { ...DISCLOSURE.answers, 'imagery.textures': ['llm_tools', 'generated'] } } }); assert.equal((await api(null, 'GET', '/mods?q=painted')).total, 0); assert.equal((await api(null, 'GET', '/mods?q=painted&sexual=kink')).total, 1);
  await db.one("update users set bio = 'Makes mods', website = 'https://example.org/', avatar = 'avatars/x.png' where user_id = $1", [user]); assert.equal((await api(null, 'GET', '/users/maker')).mods.length, 4); await api(null, 'GET', '/users/helper');
});

test('a file leads to the Mod DB, and the one of a private mod is for the tokens that may see it', async () => {
  const { b } = await join('hider'), t = await token(b), other = await token((await join('seeker')).b); await create(t, 'hidden'); await create(t, 'elsewhere'); const url = (await api(t, 'GET', '/mods/hidden')).latest.file.url, go = (k: string | null) => site.app.request(new URL(url).pathname, k ? { headers: { authorization: `Bearer ${k}` } } : {}, { ip: '203.0.113.7' }), ask = async (k: string | null) => (await go(k)).status;
  assert.match((await go(null)).headers.get('location')!, /^https:\/\/mods\.vintagestory\.at\/download\/\d+\/hidden_1\.0\.0\.zip$/); await db.one("update projects set status = 'private' where slug = 'hidden'");
  assert.deepEqual([await ask(t), await ask(await token(b, ['account:read'], String(await idOf('hidden')))), await ask(await token(b, ['account:read'], String(await idOf('elsewhere')))), await ask(await token(b, ['follows:write'])), await ask(other), await ask('vsmods_pat_wrong'), await ask(null)], [302, 302, 404, 404, 404, 404, 404]);
});

test('comments, follows and notifications', async () => {
  const maker = await join('talker'), t = await token(maker.b), fan = await join('fan'), f = await token(fan.b), third = await join('third'), { project } = await create(t, 'talked'), at = '/mods/talked/comments'; await db.one("insert into project_members (project_id, user_id, role, accepted_at) values ($1, $2, 'contributor', now())", [project, third.user]);
  const one = await addComment(site, project, 'It **glows**', { user: fan.user }), gone = await addComment(site, project, 'Comment removed.', { user: fan.user, hidden: true }); await addComment(site, project, 'Thanks', { parent: one, user: maker.user }); await addComment(site, project, 'Hello you', { parent: gone, user: third.user, about: 'To Ada' }); await addComment(site, project, 'From there');
  const talk = await api(null, 'GET', `${at}?limit=10&order=oldest`); assert.deepEqual(talk.threads.map((x: any) => [x.removed, x.author?.username ?? null, x.replies.map((r: any) => r.author.role)]), [[false, 'fan', ['owner']], [true, null, ['team']], [false, null, []]]);
  const old = await addMod(site, 'nowhere', { official: null }); await addComment(site, old.project, 'Lost'); assert.equal((await api(null, 'GET', '/mods/nowhere/comments')).threads[0].mod_db_url, null);
  assert.equal((await api(f, 'PUT', '/me/following/talked', { notify: true })).following, true); assert.equal((await api(f, 'GET', '/me/following')).mods[0].notify, true); await db.one('update releases set announced_at = now()'); const { release } = await addVersion(site, project, 'talked', { v: '1.1.0', carried: '1.0.0' }); await announce(db, project); await askNow(site.s, project, release);
  assert.deepEqual((await api(f, 'GET', '/me/notifications')).notifications.map((n: any) => n.kind), ['release']); const told = (await api(t, 'GET', '/me/notifications?unread=1')).notifications; assert.deepEqual(told.map((n: any) => [n.kind, n.versions]), [['answers', ['1.1.0']]]); assert.equal((await api(f, 'POST', '/me/notifications/read', {})).unread, 0); assert.equal((await api(f, 'DELETE', '/me/following/talked')).following, false);
  await api(t, 'GET', '/me'); assert.equal((await api(await token(maker.b, ['account:read'], String(project)), 'GET', '/me')).token.only_mod, 'talked');
});

test('what goes wrong is described too', async () => {
  const s = (path: string, status: number) => schemaAt('GET', path, status); for (const [t, path, e, status] of [[null, '/mods?nope=1', '/api/v1/mods', 400], [null, '/mods/nothere', '/api/v1/mods/{mod}', 404], [null, '/me', '/api/v1/me', 401]] as const) { const r = await w.api(t, 'GET', path); assert.equal(r.status, status); assert.deepEqual(wrong(s(e, status), r.j, 'Error'), []); }
  for (const e of ENDPOINTS) assert.equal(doc.paths[e.path][e.method.toLowerCase()].responses[429].headers['Retry-After'].schema.type, 'integer');
});

test('the validator sees what is wrong', () => {
  const s = { type: 'object', required: ['a', 'b'], properties: { a: { type: 'integer' }, b: { type: ['string', 'null'], enum: ['x', null] }, c: { type: 'array', items: { type: 'string' } } } }, is = (v: unknown) => wrong(s, v, 'try').length;
  assert.equal(is({ a: 1, b: 'x', c: ['y'] }), 0); assert.equal(is({ a: 1, b: null }), 0); for (const v of [{ a: 1 }, { a: null, b: 'x' }, { a: 1.5, b: 'x' }, { a: '1', b: 'x' }, { a: 1, b: 'y' }, { a: 1, b: 'x', c: [2] }, { a: 1, b: 'x', d: 1 }, null, []]) assert.ok(is(v), JSON.stringify(v));
});

// After all the others: they did the asking.
test('every address is described and was asked, and everything described was seen', () => {
  const all = ENDPOINTS.map((e) => `${e.method} ${e.path}`); assert.deepEqual(Object.keys(ANSWERS).sort(), all.map((k) => k.replace('/api/v1', '')).sort(), 'ANSWERS has a line for each address'); assert.deepEqual(all.filter((k) => !called.has(k)), [], 'these were never asked here');
  const every = new Map([...Object.keys(OBJECTS).flatMap((k) => places(doc.components.schemas[k], k)), ...ENDPOINTS.flatMap((e) => places(schemaAt(e.method, e.path, 200), `${e.method} ${e.path}`))]);
  assert.deepEqual([...every.keys()].filter((k) => !seen.value.has(k)), [], 'described, and never there'); assert.deepEqual([...every].filter(([k, can]) => can && !seen.null.has(k)).map(([k]) => k), [], 'said to be null sometimes, and never was');
});

test('REST is documented with addresses, MCP with tools and the values they take', async () => {
  const page = await open('/api'), [, mcp] = /<h2 id="mcp">([\s\S]*?)<h2 /.exec(page)!, rest = page.replace(mcp!, ''), names = new Set([...TOOLS, ...OPERATIONS].map((t) => t.name));
  for (const [where, t] of [['the page', rest], ['openapi.json', JSON.stringify(doc)]] as const) assert.deepEqual([...names].filter((n) => new RegExp(`\\b${n}\\b`).test(t)), [], `tools in ${where}`);
  const body = doc.paths['/api/v1/mods/{mod}'].patch.requestBody.content['application/json'].schema.properties; assert.match(body.category.description, /from GET \/categories\./); assert.match(doc.paths['/api/v1/mods/{mod}'].patch.summary, /: PATCH \/mods\/\{mod\}\/versions\/\{version\}\./); for (const t of TOOLS) assert.ok(mcp!.includes(`<code>${t.name}</code>`), t.name);
  for (const t of TOOLS) for (const [k, f] of Object.entries(t.properties)) { const l = f.enum ?? f.items?.enum; if (l && !l.includes('MIT')) assert.ok(mcp!.includes(`<code>${k}</code> (${l.join(', ')})`), `${t.name} ${k}`); }
  assert.equal(rest.match(/<p>Answer:/g)!.length, ENDPOINTS.length); for (const k of Object.keys(OBJECTS)) assert.ok(rest.includes(`id="object-${k.toLowerCase()}"`), k); for (const [, to] of page.matchAll(/href="#([^"]+)"/g)) assert.ok(page.includes(`id="${to}"`), `#${to}`);
});

test('resource: what the token of an app works for', async () => {
  const { b } = await join('connected'), use = async (resource: string | null) => { const more = resource === null ? { resource: '' } : { resource }, k = (await w.exchange((await w.connect(b, more)).searchParams.get('code')!, more)).j.access_token; return [(await w.api(k, 'GET', '/me')).status, (await w.mcp(k, 'get_account')).status]; };
  assert.deepEqual(await use(null), [200, 200]); assert.deepEqual(await use(ORIGIN), [200, 200]); assert.deepEqual(await use(`${ORIGIN}/mcp`), [401, 200]); for (const t of [`<code>${ORIGIN}/mcp</code>`, 'MCP only']) assert.ok((await open('/api')).includes(t)); assert.match(doc.components.securitySchemes.app.description, new RegExp(`${ORIGIN}/mcp: MCP only\\.`));
});
