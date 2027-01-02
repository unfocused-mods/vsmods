// The documents of the API, held against what the site answers: each answer has every field that its description names, and no other.
import assert from 'node:assert/strict';
import { after, beforeEach, test } from 'node:test';
import { strToU8, zipSync } from 'fflate';
import { ANSWERS, fieldsOf, OBJECTS } from '../src/api/answers.ts';
import { TOOLS } from '../src/api/mcp.ts';
import { OPERATIONS } from '../src/api/operations.ts';
import { ENDPOINTS } from '../src/api/reference.ts';
import { settle } from '../src/publish/publish.ts';
import { memoryCache } from '../src/run/memory.ts';
import { pngOf, start, world } from './programs.ts';
import { addMod, ORIGIN } from './site.ts';

const w = await start(), { site, join, token, zip, MOD, statement } = w, { db } = site;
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
const send = async (t: string, body: Uint8Array) => (await api(t, 'POST', '/uploads?name=a.zip', body)).upload, make = async (t: string, modid: string, more: object = {}) => api(t, 'POST', '/mods', { ...MOD, name: modid, upload: await send(t, zip({ modid })), ...more });
const HARD = zipSync({ 'modinfo.json': strToU8(JSON.stringify({ type: 'content', name: 'Hard', modid: 'hard', version: '1.0.0', dependencies: { game: '1.22.0', soft: '1.0.0', Other: '*' } })), 'tools/run.bat': strToU8('echo') });

test('the lists that everything else is chosen from', async () => { for (const p of ['/categories', '/tags', '/game-versions', '/keys']) await api(null, 'GET', p); });

test('mods: what their author sees, what everybody sees, and every state', async () => {
  const { b, user } = await join('maker'), t = await token(b), helper = await join('helper');
  await make(t, 'soft', { source: { access: 'closed' }, disclosure: { ...MOD.disclosure, notes: '' } }); await db.one("update projects set tags = '{Food}' where slug = 'soft'");
  const m = await api(t, 'POST', '/mods', { ...MOD, name: 'Hard', upload: await send(t, HARD), executable_files_reason: 'It starts a server.', links: Object.fromEntries(['issues', 'wiki', 'website', 'donate', 'video'].map((k) => [k, `https://example.org/${k}`])) }); assert.deepEqual(m.latest.dependencies.map((d: any) => d.min_version), ['', '1.0.0']);
  await api(t, 'PATCH', '/mods/hard', { obsolete: true, obsolete_reason: 'Use Soft' }); await db.one("insert into project_members (project_id, user_id, role, accepted_at) select project_id, $1, 'maintainer', now() from projects where slug = 'hard'", [helper.user]);
  // Versions: retracted, back again, changed after it was published, corrected, held, and blocked.
  const next = async (version: string) => api(t, 'POST', '/mods/soft/versions', { upload: await send(t, zip({ modid: 'soft', version })), game_versions: ['1.22.8'], changelog: 'More', disclosure_same_as: 'latest' }), set = (version: string, sql: string) => db.one(`update releases set ${sql} where identifier = 'soft' and version = $1`, [version]); for (const v of ['1.1.0', '1.2.0', '1.3.0']) await next(v);
  await api(t, 'POST', '/mods/soft/versions/1.1.0/retract', { reason: 'Burns houses' }); await api(null, 'GET', '/mods/soft/versions/1.1.0'); await api(t, 'POST', '/mods/soft/versions/1.1.0/restore'); await api(t, 'PATCH', '/mods/soft/versions/1.1.0', { disclosure: { ...MOD.disclosure, code: 'majority_ai' } });
  await db.one("update ai_disclosures set correction = 'The textures are generated.' where release_id = (select release_id from releases where identifier = 'soft' and version = '1.1.0')"); await api(null, 'GET', '/mods/soft/versions/1.1.0');
  await set('1.2.0', "state = 'blocked', retraction = 'Malicious'"); await set('1.3.0', "state = 'held', public_at = null, sexual_content = null"); await db.one("delete from ai_disclosures where release_id = (select release_id from releases where identifier = 'soft' and version = '1.3.0')"); await settle(db, (await db.one("select project_id as id from projects where slug = 'soft'"))!.id);
  assert.deepEqual((await api(t, 'GET', '/mods/soft/versions')).versions.map((v: any) => v.state), ['held', 'blocked', 'public', 'public']); assert.equal((await api(null, 'GET', '/mods/soft/versions')).versions.length, 3); await api(t, 'GET', '/mods/soft/versions/1.3.0');
  // A list with very long changelogs leaves some of them out.
  await db.one("update releases set changelog_md = repeat('z', 600000) where identifier = 'soft'"); assert.deepEqual((await api(null, 'GET', '/mods/soft/versions')).versions.map((v: any) => v.changelog === null), [false, true, true]); await db.one("update releases set changelog_md = 'More' where identifier = 'soft'");
  // A draft has next to nothing. One that a moderator locked is there for its team only.
  await db.one("insert into projects (kind, owner_id, slug, name) values ('mod', $1, 'unfinished', 'Unfinished')", [user]); const draft = await api(t, 'GET', '/mods/unfinished'); assert.deepEqual([draft.visibility, draft.category, draft.latest], ['draft', null, null]);
  await make(t, 'shut'); await db.one("update projects set status = 'locked' where slug = 'shut'"); assert.equal((await api(t, 'GET', '/mods/shut')).visibility, 'locked'); assert.equal((await w.api(null, 'GET', '/mods/shut')).status, 404);
  const mine = (await api(t, 'GET', '/me/mods')).mods; assert.deepEqual(mine.map((x: any) => [x.slug, x.latest_version]).sort(), [['hard', '1.0.0'], ['shut', '1.0.0'], ['soft', '1.1.0'], ['unfinished', null]]); assert.equal((await api(await token(helper.b), 'GET', '/me/mods')).mods[0].your_role, 'maintainer');
  // A tool has no mod ID. Neither its side nor a signature is known.
  const tool = await addMod(site, 'mapper', { owner: user }); await db.one("update projects set kind = 'tool', side = null where project_id = $1", [tool.project]); await db.one('update releases set identifier = null where project_id = $1', [tool.project]); await db.one('update release_files set signature = null where file_id = $1', [tool.files['1.0.0']]); await db.one("update mod_ids set state = 'retired', project_id = null where identifier = 'mapper'");
  assert.deepEqual((await api(null, 'GET', '/mods/mapper')).mod_ids, []); await api(null, 'GET', '/mods?limit=5&page=1&status=current,obsolete'); await api(null, 'GET', '/mods/hard'); await api(t, 'PATCH', '/mods/soft', { summary: 'Softer.' });
  const again = await api(t, 'POST', '/uploads?name=a.zip', zip({ modid: 'soft', version: '2.0.0' })); assert.equal(again.your_mod, 'soft');
  await db.one("update users set bio = 'Makes mods', website = 'https://example.org/', avatar = 'avatars/x.png' where user_id = $1", [user]); assert.equal((await api(null, 'GET', '/users/maker')).mods.length, 3); await api(null, 'GET', '/users/helper');
});

test('the file of a private mod is for the tokens that may see it', async () => {
  const { b } = await join('hider'), t = await token(b), other = await token((await join('seeker')).b); await make(t, 'hidden'); await make(t, 'elsewhere'); const url = (await api(t, 'GET', '/mods/hidden')).latest.file.url; await db.one("update projects set status = 'private' where slug = 'hidden'");
  const id = async (slug: string) => String((await db.one('select project_id as id from projects where slug = $1', [slug]))!.id), ask = async (k: string | null) => (await site.app.request(new URL(url).pathname, k ? { headers: { authorization: `Bearer ${k}` } } : {}, { ip: '203.0.113.7' })).status;
  assert.deepEqual([await ask(t), await ask(await token(b, ['account:read'], await id('hidden'))), await ask(await token(b, ['account:read'], await id('elsewhere'))), await ask(await token(b, ['follows:write'])), await ask(other), await ask('vsmods_pat_wrong'), await ask(null)], [302, 302, 404, 404, 404, 404, 404]);
});

test('images', async () => {
  const t = await token((await join('painter')).b); await make(t, 'painted', { sexual_content: ['kink'], disclosure: { ...MOD.disclosure, answers: { ...MOD.disclosure.answers, 'imagery.textures': ['llm_tools', 'generated'] } } }); const one = await api(t, 'POST', '/mods/painted/images', pngOf(480, 320)), two = await api(t, 'POST', '/mods/painted/images', pngOf(400, 400)); assert.deepEqual([one.thumbnail, two.thumbnail], [true, false]);
  await api(t, 'PATCH', `/mods/painted/images/${two.id}`, { thumbnail: true, in_slideshow: false }); await db.one("update project_images set caption = 'At night' where image_id = $1", [one.id]); assert.equal((await api(null, 'GET', '/mods/painted')).images.length, 2); assert.equal((await api(null, 'GET', '/mods?q=painted&sexual=kink')).total, 1); await api(t, 'DELETE', `/mods/painted/images/${two.id}`);
});

test('comments, follows and notifications', async () => {
  const maker = await join('talker'), t = await token(maker.b), fan = await token((await join('fan')).b), third = await token((await join('third')).b); await make(t, 'talked'); const at = '/mods/talked/comments', project = (await db.one("select project_id as id from projects where slug = 'talked'"))!.id;
  const bug = await api(fan, 'POST', at, { text: 'It **glows**', bug_report: true, mod_version: '1.0.0', game_version: '1.22.8' }), gone = await api(fan, 'POST', at, { text: 'Hello' }); await api(t, 'POST', at, { text: 'Thanks', reply_to: bug.id }); await api(third, 'POST', at, { text: 'Hello you', reply_to: gone.id });
  assert.ok((await api(fan, 'PATCH', `${at}/${bug.id}`, { text: 'It glows a lot' })).edited_at); await api(fan, 'DELETE', `${at}/${gone.id}`); await db.one("insert into project_members (project_id, user_id, role, accepted_at) select $1, user_id, 'contributor', now() from users where handle = 'third'", [project]);
  await db.one("insert into comments (project_id, body_md, moddb_id, moddb_user, moddb_name) values ($1, 'From there', 7, $2, 'Somebody')", [project, 'a'.repeat(20)]);
  const talk = await api(null, 'GET', `${at}?limit=10&order=oldest`); assert.deepEqual(talk.threads.map((x: any) => [x.removed, x.author?.username ?? null, x.replies.map((r: any) => r.author.role)]), [[false, 'fan', ['owner']], [true, null, ['team']], [false, null, []]]);
  assert.equal((await api(fan, 'PUT', '/me/following/talked', { notify: true })).following, true); assert.equal((await api(fan, 'GET', '/me/following')).mods[0].notify, true); await api(t, 'POST', '/mods/talked/versions', { upload: await send(t, zip({ modid: 'talked', version: '1.1.0' })), game_versions: ['1.22.8'], disclosure_same_as: 'latest' });
  const told = (await api(fan, 'GET', '/me/notifications')).notifications; assert.deepEqual(told.map((n: any) => n.kind).sort(), ['release', 'reply', 'reply']); await api(t, 'GET', '/me/notifications?unread=1'); assert.equal((await api(fan, 'POST', '/me/notifications/read', {})).unread, 0); assert.equal((await api(fan, 'DELETE', '/me/following/talked')).following, false);
  await api(t, 'GET', '/me'); assert.equal((await api(await token(maker.b, ['account:read'], String(project)), 'GET', '/me')).token.only_mod, 'talked');
});

test('from GitHub', async () => {
  const { b } = await join('smith'), t = await token(b), at = 'https://github.com/Lampworks/lamps/releases/download/v1/lamps.zip'; await make(t, 'forged'); await b.go('/account/mods/forged/github', { form: { repository: 'lampworks/lamps', workflow: 'release.yml' } });
  world[at] = () => new Response(zip({ modid: 'fetched' }) as BodyInit); await api(t, 'POST', '/uploads/github', { url: at });
  for (const [version, run_id] of [['2.0.0', '99'], ['2.1.0', '']]) { const k = (await api(null, 'POST', '/ci-token', { id_token: await statement({ run_id }), mod: 'forged' })).token, v = await api(k, 'POST', '/mods/forged/versions', { upload: await send(k, zip({ modid: 'forged', version })), game_versions: ['1.22.8'], disclosure_same_as: 'latest' }); assert.equal(v.built_on_github.run === null, !run_id); }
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
  const every = new Map([...Object.keys(OBJECTS).flatMap((k) => places(doc.components.schemas[k], k)), ...ENDPOINTS.flatMap((e) => places(schemaAt(e.method, e.path, e.created ? 201 : 200), `${e.method} ${e.path}`))]);
  assert.deepEqual([...every.keys()].filter((k) => !seen.value.has(k)), [], 'described, and never there'); assert.deepEqual([...every].filter(([k, can]) => can && !seen.null.has(k)).map(([k]) => k), [], 'said to be null sometimes, and never was');
});

test('REST is documented with addresses, MCP with tools and the values they take', async () => {
  const page = await open('/api'), [, mcp] = /<h2 id="mcp">([\s\S]*?)<h2 /.exec(page)!, rest = page.replace(mcp!, ''), names = new Set([...TOOLS, ...OPERATIONS].map((t) => t.name));
  for (const [where, t] of [['the page', rest], ['openapi.json', JSON.stringify(doc)]] as const) assert.deepEqual([...names].filter((n) => new RegExp(`\\b${n}\\b`).test(t)), [], `tools in ${where}`);
  const body = doc.paths['/api/v1/mods'].post.requestBody.content['application/json'].schema.properties; assert.match(body.category.description, /from GET \/categories\./); assert.match(body.tags.description, /^From GET \/tags\./); assert.match(body.game_versions.description, /From GET \/game-versions\./); assert.match(doc.paths['/api/v1/mods/{mod}'].patch.summary, /: PATCH \/mods\/\{mod\}\/versions\/\{version\}\./); for (const t of TOOLS) assert.ok(mcp!.includes(`<code>${t.name}</code>`), t.name);
  for (const t of TOOLS) for (const [k, f] of Object.entries(t.properties)) { const l = f.enum ?? f.items?.enum; if (l && !l.includes('MIT')) assert.ok(mcp!.includes(`<code>${k}</code> (${l.join(', ')})`), `${t.name} ${k}`); } assert.match(mcp!, /<code>kind<\/code> \(mod_file, image\)/);
  assert.equal(rest.match(/<p>Answer:/g)!.length, ENDPOINTS.length); for (const k of Object.keys(OBJECTS)) assert.ok(rest.includes(`id="object-${k.toLowerCase()}"`), k); for (const [, to] of page.matchAll(/href="#([^"]+)"/g)) assert.ok(page.includes(`id="${to}"`), `#${to}`);
});

test('resource: what the token of an app works for', async () => {
  const { b } = await join('connected'), use = async (resource: string | null) => { const more = resource === null ? { resource: '' } : { resource }, k = (await w.exchange((await w.connect(b, more)).searchParams.get('code')!, more)).j.access_token; return [(await w.api(k, 'GET', '/me')).status, (await w.mcp(k, 'get_account')).status]; };
  assert.deepEqual(await use(null), [200, 200]); assert.deepEqual(await use(ORIGIN), [200, 200]); assert.deepEqual(await use(`${ORIGIN}/mcp`), [401, 200]); for (const t of [`<code>${ORIGIN}/mcp</code>`, 'MCP only']) assert.ok((await open('/api')).includes(t)); assert.match(doc.components.securitySchemes.app.description, new RegExp(`${ORIGIN}/mcp: MCP only\\.`));
});
