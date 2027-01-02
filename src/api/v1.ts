import { Hono } from 'hono';
import { allowed, asked, challenge, NoAccess } from '../auth/access.ts';
import type { Me } from '../auth/session.ts';
import { Refused, type App, type Ctx } from '../http.ts';
import { refusalOf } from '../lib/refused.ts';
import { OPERATIONS, sentTo, type File, type Operation } from './operations.ts';
import { getMod, getVersions, searchMods, vocabulary } from './public.ts';
import { ENDPOINTS, openApi } from './reference.ts';
import { bodyOf, given, wrong, type Asking } from './shape.ts';

export const v1 = new Hono<App>();
const answer = (c: Ctx, body: unknown, seconds = 60) => { c.header('cache-control', c.get('me') ? 'private, no-store' : `public, max-age=${seconds}`); return c.json(body as object); };
const asking = (c: Ctx): Asking => ({ s: c.get('s'), me: c.get('me') });

// It looks at the token that came with the request and never at a cookie, so a page anywhere may use it: a page has no token unless somebody gave it one.
v1.use('/api/v1/*', async (c, next) => {
  c.header('access-control-allow-origin', '*'); c.header('access-control-expose-headers', 'www-authenticate, retry-after'); c.header('vary', 'Authorization');
  if (c.req.method === 'OPTIONS') return c.body(null, 204, { 'access-control-allow-methods': 'GET, POST, PUT, PATCH, DELETE', 'access-control-allow-headers': 'authorization, content-type', 'access-control-max-age': '86400' });
  await asked(c, '', 'api');
  return next();
});
v1.get('/api/v1/mods', async (c) => answer(c, await searchMods(c.get('s'), new URL(c.req.url).searchParams)));
v1.get('/api/v1/mods/:id', async (c) => {
  const v = c.req.query('v') ?? ''; if (v && !/^\d{1,3}\.\d{1,3}$/.test(v)) throw new Refused('Invalid value for v');
  const { text: _, ...mod } = await getMod(asking(c), c.req.param('id'), v); return answer(c, mod);
});
v1.get('/api/v1/mods/:id/versions', async (c) => answer(c, await getVersions(asking(c), c.req.param('id'))));
v1.get('/api/v1/categories', async (c) => answer(c, { categories: (await vocabulary(c.get('s'))).categories }, 3600));
v1.get('/api/v1/tags', async (c) => answer(c, { tags: (await vocabulary(c.get('s'))).tags }, 3600));
v1.get('/api/v1/game-versions', async (c) => { const w = await vocabulary(c.get('s')); return answer(c, { lines: w.lines, game_versions: w.games }, 300); });
v1.get('/api/v1/keys', async (c) => { const k = c.get('s').config.signKey, jwk = await crypto.subtle.exportKey('jwk', k.public) as JsonWebKey; return answer(c, { keys: [{ kid: k.id, kty: jwk.kty, crv: jwk.crv, x: jwk.x, use: 'sig' }] }, 3600); });
v1.get('/api/v1/openapi.json', (c) => answer(c, openApi(c.get('s').config.origin), 3600));

const LONGEST = 1_000_000, fileOf = (c: Ctx): File => { const { body } = c.req.raw; if (!body) throw new Refused('The file is empty'); return { body, size: Number(c.req.header('content-length')) || undefined } as File; };
/** What is in the address, and in the query or the body. Everything in an address is text. */
async function read(c: Ctx, o: Operation): Promise<Record<string, unknown>> {
  const at = Object.fromEntries([...o.path.matchAll(/\{(\w+)\}/g)].map(([, k]) => [k!, c.req.param(k as never) as string]));
  const typed = (k: string, v: string): unknown => { const t = Object.hasOwn(o.fields, k) ? o.fields[k]!.type : 'string'; return t === 'integer' && /^\d{1,15}$/.test(v) ? Number(v) : t === 'boolean' && /^(1|true|0|false)$/.test(v) ? /^(1|true)$/.test(v) : v; };
  let x: Record<string, unknown> = {};
  if (o.method === 'GET' || o.method === 'DELETE' || o.file) { for (const [k, v] of new URL(c.req.url).searchParams) x[k] = typed(k, v); } else {
    const t = await bodyOf(c.req.raw, LONGEST); if (t === null) throw new Refused('The body is too long', 413); try { x = t.trim() ? JSON.parse(t) : {}; } catch { throw new Refused('The body is not JSON'); }
    if (typeof x !== 'object' || x === null || Array.isArray(x)) throw new Refused('The body has to be a JSON object');
  }
  for (const k of Object.keys(at)) if (Object.hasOwn(x, k)) throw new Refused(`${k} belongs in the address only`);
  const all = { ...x, ...Object.fromEntries(Object.entries(at).map(([k, v]) => [k, typed(k, v)])) }, no = wrong(o.fields, o.required, all); if (no) throw new Refused(no); return given(all);
}
for (const o of OPERATIONS) if (o.path) v1.on(o.method, `/api/v1${o.path.replace(/\{(\w+)\}/g, ':$1')}`, async (c) => {
  if (o.token || o.scopes) allowed(c.get('me'), ...o.scopes ?? []);
  const x = await read(c, o), r = await o.run(asking(c) as Asking & { me: Me }, x, o.file ? fileOf(c) : undefined); if (o.method === 'GET') return answer(c, r);
  return c.json(r, o.created ? 201 : 200, { 'cache-control': 'private, no-store' });
});
// The address is the permission here: prepare_upload gave it to somebody who was asked for a token.
v1.on(['PUT', 'POST'], '/api/v1/uploads/:ticket{[\\w-]{43}}', async (c) => c.json(await sentTo(c.get('s'), c.req.param('ticket'), fileOf(c)), 201, { 'cache-control': 'private, no-store' }));
const KNOWN = ENDPOINTS.map((e) => [new RegExp(`^${e.path.replace(/\{\w+\}/g, '[^/]+')}$`), e.method] as const);
v1.all('/api/v1/*', (c) => { const l = [...new Set(KNOWN.filter(([at]) => at.test(c.req.path)).map(([, m]) => m))].join(', '); return l ? c.json({ error: `This address takes ${l}` }, 405, { allow: l }) : c.json({ error: 'No such endpoint' }, 404); });
v1.onError((e, c) => {
  c.header('access-control-allow-origin', '*'); if (e instanceof NoAccess) c.header('www-authenticate', challenge(c.get('s'), e));
  const no = refusalOf(e); if (no?.after) c.header('retry-after', String(no.after)); if (no) return c.json({ error: no.message.replace(/\.$/, '') }, no.status);
  console.error(e); return c.json({ error: 'Something went wrong' }, 500);
});
