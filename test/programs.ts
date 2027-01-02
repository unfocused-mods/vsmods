// What the tests of programs share: people, tokens, apps and workflows.
import assert from 'node:assert/strict';
import { strToU8, zipSync } from 'fflate';
import { codeAt, stepNow } from '../src/auth/totp.ts';
import { QUESTIONS } from '../src/catalogue/ai.ts';
import { sha256, toBase64url, utf8 } from '../src/lib/bytes.ts';
import { makeSite, ORIGIN, type Site } from './site.ts';
export const ISSUER = 'https://token.actions.githubusercontent.com', APP = 'https://app.example.org/oauth/client.json', BACK = 'https://app.example.org/back';
export const world: Record<string, () => Response> = {};
export const ALL = ['account:read', 'mods:write', 'versions:write', 'comments:write', 'follows:write'];
const unbase32 = (s: string) => { const A = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'; let bits = ''; for (const ch of s) bits += A.indexOf(ch).toString(2).padStart(5, '0'); return new Uint8Array(bits.match(/.{8}/g)!.map((b) => parseInt(b, 2))); };
export async function start() {
  const key = await crypto.subtle.generateKey({ name: 'RSASSA-PKCS1-v1_5', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' }, true, ['sign', 'verify']), jwk = await crypto.subtle.exportKey('jwk', key.publicKey);
  const site: Site = await makeSite((url) => { const f = world[url.href.split('?')[0]!]; if (f) return f(); if (url.host === 'mods.vintagestory.at') return Response.json({ statuscode: '404' }, { status: 404 }); throw new Error(`offline: ${url}`); });
  world[APP] = () => Response.json({ client_id: APP, client_name: 'Example App', redirect_uris: [BACK, 'http://127.0.0.1/callback'] });
  world[`${ISSUER}/.well-known/jwks`] = () => Response.json({ keys: [{ kid: 'k1', kty: 'RSA', use: 'sig', alg: 'RS256', n: jwk.n, e: jwk.e }] });
  world['https://api.github.com/users/lampworks'] = () => Response.json({ id: 4242, login: 'Lampworks' });
  const IP = { ip: '203.0.113.7' };
  async function join(handle: string, strong = true) {
    const b = site.browser(); await b.go('/sign-in/email', { form: { email: `${handle}@example.org` } });
    assert.equal((await b.go(/http:\/\/localhost:8787(\/sign-in\/email\/\S+)/.exec(site.sent.at(-1)!.text)![1]!, { form: { handle, agree: '1' } })).status, 303);
    if (strong) { await b.go('/account/security/app/new', { form: {} }); const secret = /<code>([A-Z2-7]{32})<\/code>/.exec(await (await b.go('/account/security')).text())![1]!; await b.go('/account/security/app', { form: { code: await codeAt(unbase32(secret), stepNow()) } }); }
    return { b, user: (await site.db.one('select user_id from users where handle = $1', [handle]))!.user_id as number };
  }
  type Browser = Awaited<ReturnType<typeof join>>['b'];
  async function token(b: Browser, scope: string[] = ALL, mod = '', label = 'Script') { const r = await b.go('/account/access', { form: { label, days: '90', scope, mod } }), t = await r.text(); assert.equal(r.status, 200, t.slice(0, 2000)); return /vsmods_pat_[\w-]{43}/.exec(t)![0]; }
  async function api(t: string | null, method: string, path: string, body?: unknown, more: Record<string, string> = {}) {
    const raw = body instanceof Uint8Array || body instanceof ReadableStream, r = await site.app.request(`/api/v1${path}`, { method, headers: { ...(t ? { authorization: `Bearer ${t}` } : {}), ...(body && !raw ? { 'content-type': 'application/json' } : {}), ...more }, ...(body === undefined ? {} : { body: raw ? body as BodyInit : JSON.stringify(body), duplex: 'half' }) } as RequestInit, IP), text = await r.text();
    let j: any = null; try { j = JSON.parse(text); } catch {} return { status: r.status, j, text, h: r.headers };
  }
  const zip = (info: object) => zipSync({ 'modinfo.json': strToU8(JSON.stringify({ type: 'content', name: 'Lamps', version: '1.0.0', dependencies: { game: '1.22.0' }, ...info })), 'assets/a.json': strToU8('{}') }, { mtime: new Date(2026, 0, 1) });  // the time is in the zip: without it the same mod is another file two seconds later
  const send = async (t: string, info: object) => { const r = await api(t, 'POST', '/uploads?name=lamps.zip', zip(info)); assert.equal(r.status, 201, r.text); return r.j.upload as string; };
  const DISCLOSURE = { code: 'majority_human', answers: Object.fromEntries(QUESTIONS.map((q) => [`${q.category}.${q.place}`, q.place === 'translations' ? ['generated'] : ['none']])), providers: ['anthropic', 'Some Model'], notes: 'Checked by hand.' };
  const MOD = { name: 'Api Lamps', summary: 'Lamps.', category: 'building-light', source: { access: 'public', url: 'https://example.org/lamps' }, licence: 'MIT', game_versions: ['1.22.0', '1.22.8'], disclosure: DISCLOSURE, sexual_content: ['none'] };
  const create = async (t: string, modid: string, more: object = {}) => { const r = await api(t, 'POST', '/mods', { ...MOD, name: modid, upload: await send(t, { modid }), ...more }); assert.equal(r.status, 201, r.text); return r.j; };
  const challengeOf = async (v: string) => toBase64url(await sha256(v)), VERIFIER = 'v'.repeat(64);
  const ask = async (more: Record<string, string> = {}) => `/oauth/authorize?${new URLSearchParams({ response_type: 'code', client_id: APP, redirect_uri: BACK, state: 's&1', code_challenge: await challengeOf(VERIFIER), code_challenge_method: 'S256', resource: `${ORIGIN}/mcp`, ...more })}`;
  const form = async (path: string, f: Record<string, string>) => { const r = await site.app.request(path, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(f).toString() }, IP), t = await r.text(); return { status: r.status, j: t ? JSON.parse(t) : null, h: r.headers }; };
  const exchange = (code: string, more: Record<string, string> = {}) => form('/oauth/token', { grant_type: 'authorization_code', code, client_id: APP, redirect_uri: BACK, code_verifier: VERIFIER, resource: `${ORIGIN}/mcp`, ...more }), renew = (refresh: string, more: Record<string, string> = {}) => form('/oauth/token', { grant_type: 'refresh_token', refresh_token: refresh, client_id: APP, ...more });
  async function connect(b: Browser, more: Record<string, string> = {}, answer: Record<string, string | string[]> = { scope: ALL }) { const r = await b.go(await ask(more), { form: { answer: 'yes', ...answer } }); assert.equal(r.status, 303, (await r.text()).slice(0, 1500)); return new URL(r.headers.get('location')!); }
  const mcp = async (t: string | null, name: string, args: object = {}) => { const r = await site.app.request('/mcp', { method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json', 'mcp-protocol-version': '2025-11-25', ...(t ? { authorization: `Bearer ${t}` } : {}) }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }) }, { ip: '203.0.113.7' }); return { status: r.status, j: await r.json() as any, h: r.headers }; };
  const b64 = (x: object) => toBase64url(utf8(JSON.stringify(x))); let run = 0;
  async function statement(more: Record<string, unknown> = {}, head: object = { alg: 'RS256', kid: 'k1', typ: 'JWT' }) {
    const now = Math.floor(Date.now() / 1000), body = `${b64(head)}.${b64({ iss: ISSUER, aud: 'localhost:8787', jti: `run-${++run}`, iat: now, nbf: now - 10, exp: now + 300, repository: 'Lampworks/lamps', repository_owner_id: '4242', repository_id: '777', repository_visibility: 'public', event_name: 'release', workflow_ref: 'Lampworks/lamps/.github/workflows/release.yml@refs/tags/v2', sha: 'a'.repeat(40), ref: 'refs/tags/v2', run_id: '99', environment: 'production', ...more })}`;
    return `${body}.${toBase64url(new Uint8Array(await crypto.subtle.sign('RSASSA-PKCS1-v1_5', key.privateKey, utf8(body))))}`;
  }
  /** A body of which the last part is sent when finish() is called. */
  function held(all: Uint8Array) { let finish!: () => void; const wait = new Promise<void>((r) => { finish = r; }); let asked!: () => void; const reading = new Promise<void>((r) => { asked = r; });
    const body = new ReadableStream<Uint8Array>({ start(c) { c.enqueue(all.slice(0, 10)); }, async pull(c) { asked(); await wait; c.enqueue(all.slice(10)); c.close(); } }, { highWaterMark: 0 }); return { body, finish, reading }; }
  return { site, join, token, api, zip, send, MOD, DISCLOSURE, create, ask, form, exchange, renew, connect, statement, held, mcp, b64, key, VERIFIER, IP };
}
export function pngOf(w: number, h: number): Uint8Array { const b = new Uint8Array(64); b.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52]); new DataView(b.buffer).setUint32(16, w); new DataView(b.buffer).setUint32(20, h); b.set([8, 6, 0, 0, 0], 24); return b; }
