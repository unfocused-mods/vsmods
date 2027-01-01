import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { TOOLS } from '../src/api/mcp.ts';
import { ENDPOINTS } from '../src/api/reference.ts';
import { fromBase64url } from '../src/lib/bytes.ts';
import { addMod, makeSite, ORIGIN, type Site } from './site.ts';

let site: Site, owner = '';
before(async () => {
  site = await makeSite(); const { db } = site;
  await addMod(site, 'lanterns', { name: 'Bright Lanterns', body: '<p>Hello</p>', versions: [{ v: '1.0.0', games: ['1.21.6'] }, { v: '1.1.0', games: ['1.22.8'] }] }); await addMod(site, 'stew', { name: 'Stew', versions: [{ v: '1.0.0', games: ['1.22.8'] }] }); await addMod(site, 'spicy', { name: 'Spicy', versions: [{ v: '1.0.0', games: ['1.22.8'] }] }); await addMod(site, 'secret', { name: 'Secret', versions: [{ v: '1.0.0', games: ['1.22.8'] }] });
  await db.one("update projects set downloads = 50, tags = '{Food}' where slug = 'stew'"); await db.one("update projects set downloads = 90, body_text = 'Hello' where slug = 'lanterns'"); await db.one("update projects set status = 'private' where slug = 'secret'"); await db.one("update projects set labels = labels | (1::bigint << 44) where slug = 'spicy'"); owner = (await db.one("select u.handle::text from users u join projects p on p.owner_id = u.user_id where p.slug = 'stew'"))!.handle;
});
after(() => site.close());
const get = async (path: string, init = {}) => { const r = await site.browser().go(path, init), t = await r.text(); let j: any = null; try { j = JSON.parse(t); } catch {} return { r, j, status: r.status }; };
const slugs = async (q: string) => { const { j, status } = await get(`/api/v1/mods${q}`); assert.equal(status, 200, q); return j.mods.map((m: any) => m.slug).join(' '); };

test('searching: what is found, and what is left out unless asked for', async () => {
  assert.equal(await slugs(''), 'lanterns stew'); assert.equal(await slugs('?v=1.21'), 'lanterns'); assert.equal(await slugs('?tag=Food'), 'stew'); assert.equal(await slugs('?q=lantern'), 'lanterns'); assert.equal(await slugs('?sexual=sexual,kink'), 'spicy'); assert.equal(await slugs('?limit=1&page=2'), 'stew');
  const { j, r } = await get('/api/v1/mods?limit=1'); assert.deepEqual([j.total, j.page, j.limit, j.mods.length], [2, 1, 1, 1]); assert.equal(j.mods[0].url, `${ORIGIN}/mods/lanterns`); assert.deepEqual(j.mods[0].ai, { code: 'none', generated: [], llm_tools: [] }); assert.equal(r.headers.get('access-control-allow-origin'), '*'); assert.equal(r.headers.get('set-cookie'), null);
  for (const q of ['?nope=1', '?limit=0', '?limit=101', '?limit=x', '?page=-1', '?sort=best', '?v=1', '?side=client&side=up', '?after=yesterday', '?all=1', '?noai=yes', '?min=1;drop']) { const x = await get(`/api/v1/mods${q}`); assert.equal(x.status, 400, q); assert.equal(typeof x.j.error, 'string'); }
});
test('one mod and its versions, by id or by slug', async () => {
  const { j } = await get('/api/v1/mods/lanterns'); assert.equal(j.description, '<p>Hello</p>'); assert.equal(j.latest.version, '1.1.0'); assert.equal('text' in j, false); assert.equal((await get('/api/v1/mods/lanterns?v=1.21')).j.latest.version, '1.0.0');
  const v = (await get('/api/v1/mods/lanterns/versions')).j; assert.deepEqual(v.versions.map((x: any) => x.version), ['1.1.0', '1.0.0']); assert.match(v.versions[0].file.url, new RegExp(`^${ORIGIN}/download/\\d+/`));
  for (const p of ['/api/v1/mods/nothere', '/api/v1/mods/secret', '/api/v1/mods/secret/versions', '/api/v1/nope']) { const x = await get(p); assert.equal(x.status, 404, p); assert.ok(x.j.error); } assert.equal((await get('/api/v1/mods', { method: 'DELETE' })).status, 405); assert.equal((await get('/api/v1/mods', { method: 'POST', body: '{}' })).status, 401);
});
test('every endpoint in the reference is there, and the reference is a page', async () => {
  for (const e of ENDPOINTS.filter((e) => e.example)) { const x = await get(e.example!.replace('{mod}', 'stew').replace('{version}', '1.0.0').replace('{user}', owner)); assert.equal(x.status, 200, e.path); }
  const doc = (await get('/api/v1/openapi.json')).j; assert.deepEqual(Object.keys(doc.paths), [...new Set(ENDPOINTS.map((e) => e.path))]);
  for (const e of ENDPOINTS) assert.ok(doc.paths[e.path][e.method.toLowerCase()].responses, `${e.method} ${e.path}`);
  for (const p of ENDPOINTS[0]!.params) { const value = Array.isArray(p.type) ? p.type : [{ number: '5', date: '2026-01-01', 1: '1', text: p.name === 'v' ? '1.22' : p.name === 'cat' ? 'food' : 'x' }[p.type as string]!]; for (const v of value) assert.equal((await get(`/api/v1/mods?${p.name}=${v}`)).status, 200, `${p.name}=${v}`); }
  const page = await (await site.browser().go('/api')).text(); for (const e of ENDPOINTS) assert.ok(page.includes(e.path)); for (const t of TOOLS) assert.ok(page.includes(t.name)); assert.doesNotMatch(page, /undefined|\[object/);
});
test('the published key is the one that signs', async () => {
  const k = (await get('/api/v1/keys')).j.keys[0]; assert.equal('d' in k, false); const key = await crypto.subtle.importKey('raw', fromBase64url(k.x), 'Ed25519', true, ['verify']), sig = await crypto.subtle.sign('Ed25519', site.s.config.signKey.secret, new Uint8Array([1, 2])); assert.ok(await crypto.subtle.verify('Ed25519', key, sig, new Uint8Array([1, 2])));
});

const P = 'io.modelcontextprotocol/', NOW = '2026-07-28';
const post = async (m: unknown, headers: Record<string, string> = {}) => get('/mcp', { method: 'POST', body: typeof m === 'string' ? m : JSON.stringify(m), headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', ...headers } });
const old = (method: string, params: object = {}, v = '2025-11-25') => post({ jsonrpc: '2.0', id: 1, method, params }, method === 'initialize' ? {} : { 'mcp-protocol-version': v });
const now = (method: string, params: any = {}, headers: Record<string, string> = {}) => post({ jsonrpc: '2.0', id: 'a', method, params: { ...params, _meta: { [`${P}protocolVersion`]: NOW, [`${P}clientCapabilities`]: {} } } }, { 'mcp-protocol-version': NOW, 'mcp-method': method, ...(params.name ? { 'mcp-name': params.name } : {}), ...headers });

test('MCP: clients that open with a handshake', async () => {
  for (const v of ['2025-11-25', '2025-06-18', '2025-03-26']) { const { j } = await old('initialize', { protocolVersion: v, capabilities: {}, clientInfo: { name: 't', version: '1' } }); assert.equal(j.result.protocolVersion, v); assert.ok(j.result.serverInfo.name && j.result.capabilities.tools); }
  assert.equal((await old('initialize', { protocolVersion: '2024-11-05' })).j.result.protocolVersion, '2025-11-25'); const n = await post({ jsonrpc: '2.0', method: 'notifications/initialized' }); assert.equal(n.status, 202); assert.deepEqual((await old('ping')).j.result, {});
  const tools = (await old('tools/list')).j.result.tools; assert.equal(tools.length, TOOLS.length); for (const t of tools) { assert.match(t.name, /^[a-z_]+$/); assert.equal(t.inputSchema.type, 'object'); assert.equal(t.annotations.readOnlyHint, /^(get|list|search)_/.test(t.name), t.name); assert.ok(t.securitySchemes.length); }
  const r = (await old('tools/call', { name: 'search_mods', arguments: { query: 'lantern' } })).j.result; assert.equal(r.structuredContent.mods[0].slug, 'lanterns'); assert.deepEqual(JSON.parse(r.content[0].text), r.structuredContent); assert.equal((await old('nope')).j.error.code, -32601); assert.equal((await old('tools/list', {}, '1999-01-01')).status, 400);
});
test('MCP: clients that say their version with every request', async () => {
  const d = await now('server/discover'); assert.equal(d.status, 200); assert.equal(d.j.result.resultType, 'complete'); assert.ok(d.j.result.supportedVersions.includes(NOW)); assert.equal(d.j.result.cacheScope, 'public'); assert.equal(d.j.result._meta[`${P}serverInfo`].name, 'vsmods');
  const l = (await now('tools/list')).j.result; assert.equal(l.tools.length, TOOLS.length); assert.equal(typeof l.ttlMs, 'number'); const m = (await now('tools/call', { name: 'get_mod', arguments: { mod: 'lanterns' } })).j.result; assert.equal(m.resultType, 'complete'); assert.equal(m.structuredContent.description, 'Hello');
  for (const [r, status, code] of [[await now('nope'), 404, -32601], [await now('ping'), 404, -32601], [await now('tools/list', {}, { 'mcp-method': 'tools/call' }), 400, -32020], [await now('tools/list', {}, { 'mcp-protocol-version': '2025-11-25' }), 400, -32020], [await now('tools/call', { name: 'get_mod' }, { 'mcp-name': 'x' }), 400, -32020], [await now('tools/call', { name: 'drop_tables' }), 400, -32602], [await post({ jsonrpc: '2.0', id: 1, method: 'tools/list' }, { 'mcp-protocol-version': NOW }), 400, -32602],
    [await post({ jsonrpc: '2.0', id: 1, method: 'tools/list', params: { _meta: { [`${P}protocolVersion`]: '2099-01-01' } } }, { 'mcp-protocol-version': '2099-01-01' }), 400, -32022]] as const) { assert.equal(r.status, status); assert.equal(r.j.error.code, code); }
});
test('MCP: every tool, and what they refuse', async () => {
  const use = async (name: string, args: unknown) => (await old('tools/call', { name, arguments: args })).j.result;
  assert.equal((await use('get_versions', { mod: 'lanterns', limit: 1 })).structuredContent.versions.length, 1); assert.ok((await use('list_categories', {})).structuredContent.tags.includes('Food')); assert.equal((await use('search_mods', { no_ai: true, tags: ['Food'], game_version: '1.22', side: 'both', sort: 'new' })).isError, false);
  for (const [name, args, why] of [['get_mod', {}, /required/], ['get_mod', { mod: 5 }, /string/], ['get_mod', { mod: 'secret' }, /not found/], ['get_mod', { mod: 'x'.repeat(201) }, /too long/], ['search_mods', { nope: 1 }, /Unknown/], ['search_mods', { limit: 51 }, /1 to 50/], ['search_mods', { sort: 'best' }, /one of/], ['search_mods', { tags: 'Food' }, /list/], ['search_mods', { game_version: 'latest' }, /Invalid/], ['search_mods', [], /object/], ['search_mods', { constructor: 1 }, /Unknown/]] as const) { const r = await use(name, args); assert.equal(r.isError, true, JSON.stringify(args)); assert.match(r.content[0].text, why); }
  assert.doesNotMatch((await use('search_mods', {})).content[0].text, /spicy|secret/); assert.match((await use('search_mods', { code: ['none', 'majority_human'], no_ai_in: ['textures', 'music'], source: 'available' })).content[0].text, /stew/); assert.match(JSON.stringify(await use('search_mods', { no_ai_in: ['hats'] })), /no_ai_in takes textures/); assert.match((await use('search_mods', { sexual_content: 'sexual' })).content[0].text, /spicy/);
});
test('MCP: what is not a request', async () => {
  for (const [body, status, code] of [['{', 400, -32700], ['[]', 400, -32600], ['null', 400, -32600], [{ id: 1, method: 'ping' }, 400, -32600], [{ jsonrpc: '2.0', id: null, method: 'ping' }, 400, -32600], ['x'.repeat(700_000), 413, -32600]] as const) { const r = await post(body); assert.equal(r.status, status); assert.equal(r.j.error.code, code); }
  assert.equal((await post({ jsonrpc: '2.0', id: 1, method: 'ping' }, { origin: 'https://evil.example' })).status, 403); assert.equal((await get('/mcp')).status, 405); assert.equal((await get('/mcp', { method: 'DELETE' })).status, 405);
});
