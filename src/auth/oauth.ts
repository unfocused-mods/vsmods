// Connecting an app to an account: OAuth 2.1, as the Model Context Protocol asks for it. Apps have no secret here: each code belongs to the app that asked (PKCE).
// An app says who it is with an address where its description is, or is given an id by /oauth/register. That id is its description, signed, so nothing is stored for apps that nobody connects.
import { Hono } from 'hono';
import { bodyOf } from '../api/shape.ts';
import { csp, limit, masked, Refused, signedIn, type App, type Ctx } from '../http.ts';
import { fromBase64url, newSecret, sha256, toBase64url, utf8 } from '../lib/bytes.ts';
import { plainLine, tell } from '../lib/tell.ts';
import { seal, unseal } from './totp.ts';
import { page } from '../pages/layout.ts';
import { facts, html, section, titled } from '../pages/parts.ts';
import { KEEP } from '../policy.ts';
import type { Db, Services } from '../services.ts';
import { addToken, ALL, changeable, readAccess, readScopes, SCOPES, scopeName, stillThere, type Scope } from './access.ts';
import { isStrong } from './session.ts';

const LAST = { code: 120, access: 3600, refresh: KEEP.app * 86400, /** An app that sends a request twice is no thief. */ twice: 30 }, LONG = 16_384;

// ---- who the app is
export interface Client { id: string; name: string; /** The site it showed to be its own. Empty: it only says what it is called. */ host: string; redirects: string[] }
const HERE = ['localhost', '127.0.0.1', '[::1]'], EDITORS = ['cursor:', 'vscode:', 'vscode-insiders:', 'windsurf:'];
/** An address that people can be sent back to: a site, a program on their computer that listens there, or one that opens its own kind of address. */
export function goesTo(u: unknown): URL | null {
  if (typeof u !== 'string' || u.length > 500 || u.includes('#') || !URL.canParse(u)) return null;
  const x = new URL(u); if (x.username || x.password) return null;
  return x.protocol === 'https:' || (x.protocol === 'http:' ? HERE.includes(x.hostname) : EDITORS.includes(x.protocol) || /^[a-z][a-z0-9-]*(\.[a-z0-9-]+)+:$/.test(x.protocol)) ? x : null;
}
const isHere = (x: URL): boolean => x.protocol === 'http:';
/** Exactly one of those the app named. A program on a computer listens wherever there is room, so its port may be another. */
const named = (c: Client, u: string): boolean => c.redirects.includes(u) || c.redirects.some((r) => { const a = goesTo(r), b = goesTo(u); return !!a && !!b && isHere(a) && isHere(b) && a.hostname === b.hostname && a.pathname === b.pathname && a.search === b.search; });
/** What an app says about itself, or what is wrong with it. */
function described(d: any): { name: string; redirects: string[] } | string {
  if (typeof d !== 'object' || d === null || Array.isArray(d)) return 'The description of the app is not an object';
  const l = d.redirect_uris, name = typeof d.client_name === 'string' ? plainLine(d.client_name).replace(/[\p{Cf}]/gu, '').slice(0, 80) : '';
  if (!Array.isArray(l) || !l.length || l.length > 20 || !l.every(goesTo)) return 'redirect_uris has to be a list of https addresses, or of http addresses on localhost';
  return { name, redirects: l };
}
const signed = async (s: Services, t: string): Promise<string> => toBase64url(new Uint8Array(await crypto.subtle.sign('HMAC', s.config.addressKey, utf8(`app|${t}`))));
const same = (a: string, b: string): boolean => { let d = a.length ^ b.length; for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i % (b.length || 1)); return d === 0; };

/** An address with a path on a site of its own. Never this site, a number, or a name that only means something inside a network. */
function ownAddress(s: Services, id: string): URL | null {
  if (id.length > 300 || !URL.canParse(id)) return null; const u = new URL(id);
  return u.protocol === 'https:' && u.href === id && u.pathname.length > 1 && !u.hash && !u.username && !u.password && !u.port && u.host !== new URL(s.config.origin).host && /^[a-z0-9-]+(\.[a-z0-9-]+)*\.[a-z][a-z0-9-]*$/.test(u.hostname) && !/\.(localhost|local|internal|lan|home|corp|test|example|invalid|arpa|onion)$/.test(u.hostname) ? u : null;
}
const short = (body: ReadableStream<Uint8Array> | null): Promise<string | null> => bodyOf({ body }, LONG);
export async function clientAt(s: Services, id: string): Promise<Client> {
  if (/^app_[\w-]+\.[\w-]{43}$/.test(id)) {
    const [text, mark] = id.slice(4).split('.') as [string, string]; if (!same(await signed(s, text), mark)) throw new Refused('This app is not known here. It has to register again.');
    const { n, r } = JSON.parse(new TextDecoder().decode(fromBase64url(text))) as { n: string; r: string[] }; return { id, name: n, host: '', redirects: r };
  }
  const u = ownAddress(s, id); if (!u) throw new Refused('This app is not known here. client_id has to be an address with a description of the app, or come from /oauth/register.');
  const key = `app:${id}`, had = await s.cache.get<Client | { no: string }>(key); if (had) { if ('no' in had) throw new Refused(had.no); return had; }
  const no = async (why: string): Promise<never> => { const words = `The app’s description at ${u.host} cannot be used: ${why}.`; await s.cache.put(key, { no: words }, 60); throw new Refused(words); };
  let text: string | null; try { const r = await s.fetch(id, { headers: { accept: 'application/json', 'user-agent': 'vsmods' }, redirect: 'manual', signal: AbortSignal.timeout(5000) }); if (r.status !== 200) { await r.body?.cancel(); return await no(`it answered ${r.status}`); } text = await short(r.body); } catch (e) { if (e instanceof Refused) throw e; return no('no answer'); }
  let d: any; try { d = JSON.parse(text ?? ''); } catch { return no(text === null ? 'too long' : 'not JSON'); }
  const x = described(d); if (typeof x === 'string') return no(x); if (d.client_id !== id) return no('client_id in it is another address'); if (!x.name) return no('client_name is missing');
  const c: Client = { id, name: x.name, host: u.host, redirects: x.redirects }; await s.cache.put(key, c, 3600); return c;
}

// ---- what programs ask, with nobody signed in
export const oauth = new Hono<App>();
const MCP = '/mcp';
/** The address that the tokens are for. Empty: the whole site, so the MCP server too. */
function resourceOf(s: Services, v: string | null | undefined): string | null { if (!v) return ''; const u = v.replace(/\/$/, ''); return u === s.config.origin ? '' : u === s.config.origin + MCP ? MCP : null; }
oauth.use('/.well-known/*', open); oauth.use('/oauth/:what{token|register|revoke}', open);
async function open(c: Ctx, next: () => Promise<void>): Promise<Response | void> {
  c.header('access-control-allow-origin', '*'); if (c.req.method === 'OPTIONS') return c.body(null, 204, { 'access-control-allow-methods': 'GET, POST', 'access-control-allow-headers': 'content-type, authorization, mcp-protocol-version', 'access-control-max-age': '86400' });
  return next();
}
const about = (c: Ctx, body: object) => c.json(body, 200, { 'cache-control': 'public, max-age=300' });
for (const at of ['', MCP]) oauth.get(`/.well-known/oauth-protected-resource${at}`, (c) => { const o = c.get('s').config.origin; return about(c, { resource: o + at, resource_name: 'vsmods', authorization_servers: [o], scopes_supported: ALL, bearer_methods_supported: ['header'], resource_documentation: `${o}/api` }); });
oauth.get('/.well-known/oauth-authorization-server', (c) => {
  const o = c.get('s').config.origin;
  return about(c, { issuer: o, authorization_endpoint: `${o}/oauth/authorize`, token_endpoint: `${o}/oauth/token`, registration_endpoint: `${o}/oauth/register`, revocation_endpoint: `${o}/oauth/revoke`, scopes_supported: ALL, response_types_supported: ['code'], response_modes_supported: ['query'], grant_types_supported: ['authorization_code', 'refresh_token'],
    token_endpoint_auth_methods_supported: ['none'], revocation_endpoint_auth_methods_supported: ['none'], code_challenge_methods_supported: ['S256'], client_id_metadata_document_supported: true, authorization_response_iss_parameter_supported: true, service_documentation: `${o}/api#access`, op_policy_uri: `${o}/policies/privacy`, op_tos_uri: `${o}/policies/terms` });
});

/** What went wrong, in the words that the standard has for it. */
class Wrong extends Error { readonly code: string; readonly status: 400 | 401; constructor(code: string, message: string, status: 400 | 401 = 400) { super(message); this.code = code; this.status = status; } }
oauth.onError((e, c) => {
  c.header('access-control-allow-origin', '*'); c.header('cache-control', 'no-store');
  if (e instanceof Wrong) return c.json({ error: e.code, error_description: e.message }, e.status); if (e instanceof Refused) return c.json({ error: e.status === 429 ? 'temporarily_unavailable' : 'invalid_request', error_description: e.message }, e.status === 429 ? 429 : 400);
  console.error(e); return c.json({ error: 'server_error', error_description: 'Something went wrong' }, 500);
});
oauth.post('/oauth/register', async (c) => {
  const s = c.get('s'); await limit(c, 'register', 100, 3600, await masked(c));
  let d: any; try { d = JSON.parse(await short(c.req.raw.body) ?? ''); } catch { throw new Wrong('invalid_client_metadata', 'The body has to be JSON, 16 KB at most'); }
  const x = described(d); if (typeof x === 'string') throw new Wrong(x.startsWith('redirect') ? 'invalid_redirect_uri' : 'invalid_client_metadata', x);
  const text = toBase64url(utf8(JSON.stringify({ n: x.name, r: x.redirects }))); if (text.length > 1600) throw new Wrong('invalid_client_metadata', 'The name and the addresses are too long');
  return c.json({ client_id: `app_${text}.${await signed(s, text)}`, client_id_issued_at: Math.floor(Date.now() / 1000), ...(x.name ? { client_name: x.name } : {}), redirect_uris: x.redirects, token_endpoint_auth_method: 'none', grant_types: ['authorization_code', 'refresh_token'], response_types: ['code'], scope: ALL.join(' ') }, 201, { 'cache-control': 'no-store' });
});

interface Grant { grant_id: number; user_id: number; project_id: number | null; client_id: string; client_name: string; scopes: string[]; resource: string; redirect_uri: string | null; challenge: string | null; over: boolean; used: boolean; again: boolean; answer: Uint8Array | null }
/** People first, then the connection, then its secret: an account is closed, and an app disconnected, in this order too. */
async function secretOf(t: Db, kind: 'code' | 'refresh', given: string): Promise<Grant | undefined> {
  const of = [await sha256(given), kind], g = await t.one('select g.grant_id, g.user_id from oauth_secrets x join oauth_grants g using (grant_id) where x.secret_hash = $1 and x.kind = $2', of);
  if (!g || !await t.one('select 1 from users where user_id = $1 and deleted_at is null for key share', [g.user_id]) || !await t.one('select 1 from oauth_grants where grant_id = $1 for update', [g.grant_id])) return undefined;
  return t.one<Grant>(`select g.*, x.redirect_uri, x.challenge, x.expires_at < now() as over, x.answer, x.used_at is not null as used, coalesce(x.used_at > now() - interval '${LAST.twice} seconds', false) as again
    from oauth_secrets x join oauth_grants g using (grant_id) where x.secret_hash = $1 and x.kind = $2 for update of x`, of);
}
async function handOut(t: Db, g: Grant, scopes: Scope[]) {
  // One that is used up is kept for a week, to notice a second use.
  await t.one("delete from api_tokens where grant_id = $1 and expires_at < now()", [g.grant_id]); const { secret, hash } = await newSecret('vsmods_ort_');
  await t.one("insert into oauth_secrets (secret_hash, grant_id, kind, expires_at) values ($1, $2, 'refresh', now() + make_interval(secs => $3::int))", [hash, g.grant_id, LAST.refresh]); await t.one('update oauth_grants set used_at = now() where grant_id = $1', [g.grant_id]);
  const { secret: access } = await addToken(t, { kind: 'oauth', user: g.user_id, project: g.project_id, label: g.client_name, scopes, seconds: LAST.access, grant: g.grant_id, resource: g.resource });
  return { access_token: access, token_type: 'Bearer', expires_in: LAST.access, refresh_token: secret, scope: scopes.join(' ') };
}
oauth.post('/oauth/token', async (c) => {
  const s = c.get('s'), f = new URLSearchParams(await short(c.req.raw.body) ?? ''), k = (x: string) => f.get(x) ?? '', type = k('grant_type'); await limit(c, 'token', 3000, 600, await masked(c));
  if (type !== 'authorization_code' && type !== 'refresh_token') throw new Wrong('unsupported_grant_type', 'grant_type has to be authorization_code or refresh_token');
  const kind = type === 'refresh_token' ? 'refresh' : 'code', given = k(kind === 'code' ? 'code' : 'refresh_token'), at = resourceOf(s, f.get('resource')); if (!given) throw new Wrong('invalid_request', `${kind === 'code' ? 'code' : 'refresh_token'} is missing`); if (!k('client_id')) throw new Wrong('invalid_client', 'client_id is missing', 401);
  if (at === null) throw new Wrong('invalid_target', 'resource is not an address of this site');
  const r = await s.db.tx(async (t) => {
    const g = await secretOf(t, kind, given), no = (why: string) => new Wrong('invalid_grant', why); if (!g || g.client_id !== k('client_id')) return no('It is wrong, or was given to another app');
    // Used before: whoever has it now is not the only one. The app is disconnected, and the person connects it again.
    if (g.used && !(kind === 'refresh' && g.again)) { await t.one('delete from oauth_grants where grant_id = $1', [g.grant_id]); return no('It was used before. The app has to be connected again'); }
    if (g.over) return no('It has expired'); if (f.get('resource') !== null && at !== g.resource) return new Wrong('invalid_target', 'resource is another one than the app was connected for');
    if (kind === 'code') { if (f.get('redirect_uri') !== null && k('redirect_uri') !== g.redirect_uri) return no('redirect_uri is another one'); if (!/^[\w.~-]{43,128}$/.test(k('code_verifier')) || !same(toBase64url(await sha256(k('code_verifier'))), g.challenge!)) return no('code_verifier does not fit'); }
    // The same answer again, so that there is one line of tokens and never two: whoever uses an old one after that is noticed.
    if (g.used && g.answer) return JSON.parse(new TextDecoder().decode(await unseal(s, g.answer, `again:${given}`))) as Awaited<ReturnType<typeof handOut>>;
    const had = readScopes(g.scopes), want = k('scope').split(' ').filter(Boolean); if (want.some((x) => !had.includes(x as Scope) && x !== 'offline_access')) return new Wrong('invalid_scope', 'scope has more than was allowed');
    await t.one("update oauth_secrets set used_at = coalesce(used_at, now()), expires_at = least(expires_at, now() + interval '7 days') where secret_hash = $1", [await sha256(given)]); const some = readScopes(want);
    const out = await handOut(t, g, some.length ? some : had); if (kind === 'refresh') await t.one('update oauth_secrets set answer = $2 where secret_hash = $1', [await sha256(given), await seal(s, utf8(JSON.stringify(out)), `again:${given}`)]); return out;
  });
  if (r instanceof Wrong) throw r; return c.json(r, 200, { 'cache-control': 'no-store' });
});
/** An app that is disconnected from its own side. Every token of it goes. */
oauth.post('/oauth/revoke', async (c) => {
  const s = c.get('s'), f = new URLSearchParams(await short(c.req.raw.body) ?? ''), hash = await sha256(f.get('token') ?? ''); await limit(c, 'token', 600, 600, await masked(c));
  await s.db.one('delete from oauth_grants where client_id = $2 and grant_id in (select grant_id from oauth_secrets where secret_hash = $1 union all select grant_id from api_tokens where token_hash = $1 and grant_id is not null)', [hash, f.get('client_id') ?? '']);
  return c.body(null, 200, { 'cache-control': 'no-store' });
});
oauth.all('/oauth/:what{token|register|revoke}', (c) => c.json({ error: 'invalid_request', error_description: 'POST only' }, 405, { allow: 'POST' }));
oauth.all('/.well-known/oauth-:what{.+}', (c) => c.json({ error: 'Not found' }, 404));

// ---- the page where somebody says yes
export const connecting = new Hono<App>();
interface Asked { client: Client; to: string; url: URL; state: string | null; challenge: string; scopes: Scope[]; resource: string }
const answer = (c: Ctx, a: Pick<Asked, 'to' | 'state'>, more: Record<string, string>): Response => c.redirect(backTo(c, a, more), 303);
function backTo(c: Ctx, a: Pick<Asked, 'to' | 'state'>, more: Record<string, string>): string {
  const u = new URL(a.to); for (const [k, v] of Object.entries({ ...more, ...(a.state === null ? {} : { state: a.state }), iss: c.get('s').config.origin })) u.searchParams.append(k, v);
  return u.href;
}
/** What is wrong with it is said here, and nobody is sent to the app without a click: anybody can have an app with any address, and a link to this page looks like ours. */
async function readAsked(c: Ctx): Promise<Asked | Response> {
  const s = c.get('s'), q = new URL(c.req.url).searchParams; for (const k of ['client_id', 'redirect_uri', 'state', 'scope', 'resource', 'response_type', 'code_challenge', 'code_challenge_method']) if (q.getAll(k).length > 1) throw new Refused(`${k} is there twice.`);
  const client = await clientAt(s, q.get('client_id') ?? ''), to = q.get('redirect_uri') ?? (client.redirects.length === 1 ? client.redirects[0]! : ''), url = goesTo(to);
  if (!url || !named(client, to)) throw new Refused('The app wants an answer at an address that is not its own (redirect_uri).');
  const state = q.get('state'), no = (error: string, error_description: string) => page(c, { title: 'Not connected', index: false, status: 400, main: html`<h1>Not connected</h1><div class="empty"><p>The app did not ask in the right way: ${error_description}.</p><p><a class="btn" href="${backTo(c, { to, state }, { error, error_description })}" rel="noreferrer">Back to ${isHere(url) || url.protocol !== 'https:' ? 'the app' : url.host}</a></p></div>` }), resource = resourceOf(s, q.get('resource')), want = (q.get('scope') ?? '').split(/\s+/).filter((x) => x && x !== 'offline_access'), scopes = want.length ? readScopes(want) : ALL;
  if (q.get('response_type') !== 'code') return no('unsupported_response_type', 'response_type has to be code'); if (q.get('code_challenge_method') !== 'S256' || !/^[\w-]{43}$/.test(q.get('code_challenge') ?? '')) return no('invalid_request', 'code_challenge with the method S256 is required');
  if (resource === null) return no('invalid_target', 'resource is not an address of this site'); if (!scopes.length) return no('invalid_scope', `scope has to be from: ${ALL.join(' ')}`);
  return { client, to, url, state, challenge: q.get('code_challenge')!, scopes, resource };
}
/** Browsers stop a form whose answer leads to an address that the page does not name. */
const source = (u: URL): string => (!/^https?:$/.test(u.protocol) || u.hostname === '[::1]' ? u.protocol : u.origin);
connecting.get('/oauth/authorize', async (c) => {
  const me = c.get('me'), s = c.get('s'), u = new URL(c.req.url), here = u.pathname + u.search; if (here.length > 3500) throw new Refused('The address is too long.');
  if (!me) return c.redirect(`/sign-in?next=${encodeURIComponent(here)}`); await limit(c, 'connect', 60, 600);
  const a = await readAsked(c); if (a instanceof Response) return a; if (!isStrong(me, 5)) return c.redirect(`/confirm?next=${encodeURIComponent(here)}`);
  const mods = await changeable(s.db, me.user_id), local = isHere(a.url), limits = a.scopes.some((x) => x === 'mods:write' || x === 'versions:write' || x === 'account:read'), name = a.client.name || 'An app with no name';
  c.header('content-security-policy', csp(source(a.url)));
  return page(c, { title: `Connect ${name}`, index: false, main: html`${titled(`Connect ${name}`)}
${section('App', facts([['Name', name], ['From', a.client.host || 'Not known. Only the app says what it is called.'], ['Goes back to', local ? 'A program on this computer' : a.url.protocol === 'https:' ? a.url.host : `A program on this computer (${a.url.protocol.slice(0, -1)})`], ['Your account', me.handle]]))}
${(local || !a.client.host) && html`<p class="intro"><span class="hl">Continue only if you have just started this yourself.</span></p>`}
<form method="post">${section('Permissions', html`<div class="ticks">${SCOPES.filter(([k]) => a.scopes.includes(k)).map(([k, t, about]) => html`<label class="tick"><input type="checkbox" name="scope" value="${k}" checked><span>${t}<em>${about}</em></span></label>`)}</div>`)}
${limits && mods.length > 0 && section('Mods', html`<select name="mod" aria-label="Mods"><option value="">All your mods</option>${mods.map((m) => html`<option value="${m.id}">${m.name}</option>`)}</select>`, 'Which of your mods it can change, and see while they are private.')}
<p class="act"><button class="btn go" name="answer" value="yes">Connect</button><button class="btn" name="answer" value="no">Cancel</button></p></form>` });
});
connecting.post('/oauth/authorize', async (c) => {
  const me = signedIn(c), s = c.get('s'); await limit(c, 'connected', 60, 3600); const a = await readAsked(c); if (a instanceof Response) return a; c.header('content-security-policy', csp(source(a.url))); const f = await c.req.formData();
  if (f.get('answer') !== 'yes') return answer(c, a, { error: 'access_denied', error_description: 'The person said no' });
  if (!isStrong(me, 15)) throw new Refused('Confirm with a passkey or a two-factor code.', 403);
  const { scopes, project } = await readAccess(s.db, me, f, a.scopes), { secret, hash } = await newSecret(), name = a.client.name || 'An app with no name';
  await s.db.tx(async (t) => {
    await stillThere(t, me); const g = (await t.one('insert into oauth_grants (user_id, project_id, client_id, client_name, client_host, scopes, resource) values ($1, $2, $3, $4, $5, $6, $7) returning grant_id', [me.user_id, project, a.client.id, name, a.client.host, scopes, a.resource]))!.grant_id;
    await t.one("insert into oauth_secrets (secret_hash, grant_id, kind, redirect_uri, challenge, expires_at) values ($1, $2, 'code', $3, $4, now() + make_interval(secs => $5::int))", [hash, g, a.to, a.challenge, LAST.code]);
    await t.one("insert into audit_log (actor_id, via, action, subject, subject_id, detail) values ($1, 'session', 'app.add', 'user', $1, $2::text::jsonb)", [me.user_id, JSON.stringify({ app: Number(g), name, host: a.client.host, scopes, project })]);
  });
  await tell(s, me.email, 'An app was connected to your vsmods account', [`${name} (${a.client.host || 'not verified: only the app says what it is called'}) was connected to the vsmods account ${me.handle}.`, '', `It can: ${scopes.map(scopeName).join(', ')}.`, '', `To disconnect it: ${s.config.origin}/account/access`]);
  return answer(c, a, { code: secret });
});
