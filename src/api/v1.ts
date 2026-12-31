import { Hono } from 'hono';
import { limit, Refused, type App, type Ctx } from '../http.ts';
import { getMod, getVersions, searchMods, vocabulary } from './public.ts';
import { openApi } from './reference.ts';

export const v1 = new Hono<App>();
const answer = (c: Ctx, body: unknown, seconds = 60) => { c.header('cache-control', `public, max-age=${seconds}`); return c.json(body as object); };

// No sign-in and nothing private, so any page may read it.
v1.use('/api/v1/*', async (c, next) => {
  c.header('access-control-allow-origin', '*');
  if (!['GET', 'HEAD', 'OPTIONS'].includes(c.req.method)) return c.json({ error: 'Read only' }, 405, { allow: 'GET, HEAD' });
  if (c.req.method === 'OPTIONS') return c.body(null, 204, { 'access-control-allow-methods': 'GET', 'access-control-max-age': '86400' });
  await limit(c, 'api', 300, 60);
  return next();
});
v1.get('/api/v1/mods', async (c) => answer(c, await searchMods(c.get('s'), new URL(c.req.url).searchParams)));
v1.get('/api/v1/mods/:id', async (c) => {
  const v = c.req.query('v') ?? ''; if (v && !/^\d{1,3}\.\d{1,3}$/.test(v)) throw new Refused('Invalid value for v');
  const { text: _, ...mod } = await getMod(c.get('s'), c.req.param('id'), v); return answer(c, mod);
});
v1.get('/api/v1/mods/:id/versions', async (c) => answer(c, await getVersions(c.get('s'), c.req.param('id'))));
v1.get('/api/v1/categories', async (c) => answer(c, { categories: (await vocabulary(c.get('s'))).categories }, 3600));
v1.get('/api/v1/tags', async (c) => answer(c, { tags: (await vocabulary(c.get('s'))).tags }, 3600));
v1.get('/api/v1/game-versions', async (c) => { const w = await vocabulary(c.get('s')); return answer(c, { lines: w.lines, game_versions: w.games }, 300); });
v1.get('/api/v1/keys', async (c) => { const k = c.get('s').config.signKey, jwk = await crypto.subtle.exportKey('jwk', k.public) as JsonWebKey; return answer(c, { keys: [{ kid: k.id, kty: jwk.kty, crv: jwk.crv, x: jwk.x, use: 'sig' }] }, 3600); });
v1.get('/api/v1/openapi.json', (c) => answer(c, openApi(c.get('s').config.origin), 3600));
v1.all('/api/v1/*', (c) => c.json({ error: 'No such endpoint' }, 404));
v1.onError((e, c) => {
  c.header('access-control-allow-origin', '*');
  if (e instanceof Refused) return c.json({ error: e.message.replace(/\.$/, '') }, e.status);
  console.error(e); return c.json({ error: 'Something went wrong' }, 500);
});
