// What every request goes through: who is asking, what they want to see, and the headers that keep a page safe.
import type { Context, MiddlewareHandler } from 'hono';
import { getCookie } from 'hono/cookie';
import { readPrefs, type Prefs } from './prefs.ts';
import type { Services } from './services.ts';
import { findSession, type Me } from './auth/session.ts';

export type App = { Bindings: { ip?: string }; Variables: { s: Services; me: Me | null; prefs: Prefs } };
export type Ctx = Context<App>;

export const clientIp = (c: Ctx): string => c.env?.ip ?? '';
export const cookieName = (s: Services): string => (s.config.origin.startsWith('https:') ? '__Host-session' : 'session');

/** A refusal with words for the person who asked. */
export class Refused extends Error {
  readonly status: 400 | 401 | 403 | 404 | 409 | 413 | 429;
  constructor(message: string, status: Refused['status'] = 400) { super(message); this.status = status; }
}

// Pictures may come from anywhere over https, because descriptions are full of them. Scripts, styles and requests may not.
const CSP = ["default-src 'none'", "script-src 'self'", "style-src 'self'", "style-src-attr 'unsafe-inline'", "font-src 'self'", "img-src 'self' https: data:", "media-src https:",
  "connect-src 'self'", 'frame-src https://www.youtube-nocookie.com', "form-action 'self'", "base-uri 'none'", "frame-ancestors 'none'", "manifest-src 'self'"].join('; ');

export const headers: MiddlewareHandler<App> = async (c, next) => {
  await next();
  const h = c.res.headers;
  h.set('x-content-type-options', 'nosniff');
  h.set('referrer-policy', 'strict-origin-when-cross-origin');
  h.set('cross-origin-opener-policy', 'same-origin');
  h.set('permissions-policy', 'camera=(), microphone=(), geolocation=(), payment=()');
  if (!h.has('content-security-policy')) h.set('content-security-policy', CSP);
  if (c.get('s').config.origin.startsWith('https:')) h.set('strict-transport-security', 'max-age=31536000; includeSubDomains');
};

/** A change has to come from a page of this site: the browser says which site it is on, and cannot be made to lie. */
export const sameSite: MiddlewareHandler<App> = async (c, next) => {
  if (!['GET', 'HEAD', 'OPTIONS'].includes(c.req.method) && c.req.header('origin') !== c.get('s').config.origin) return c.text('This request did not come from the site.', 403);
  return next();
};

export const whoIsAsking: MiddlewareHandler<App> = async (c, next) => {
  const s = c.get('s'), token = getCookie(c, cookieName(s)), me = token ? await findSession(s, token) : null;
  c.set('me', me);
  c.set('prefs', await readPrefs(s, me, getCookie(c, 'prefs')));
  return next();
};

export function signedIn(c: Ctx): Me {
  const me = c.get('me');
  if (!me) throw new Refused('Sign in first.', 401);
  return me;
}
/** Publishing, tokens and ownership need a passkey or a two-factor code from the last ten minutes. */
export function confirmed(c: Ctx): Me {
  const me = signedIn(c);
  if (!me.strong_until || me.strong_until < new Date()) throw new Refused('Confirm with a passkey or a two-factor code.', 403);
  return me;
}

/** At most `max` in `seconds` for one person or address. */
export async function limit(c: Ctx, what: string, max: number, seconds: number, who = c.get('me')?.user_id ?? clientIp(c)): Promise<void> {
  const cache = c.get('s').cache, k = `limit:${what}:${who}:${Math.floor(Date.now() / 1000 / seconds)}`, n = (await cache.get<number>(k) ?? 0) + 1;
  await cache.put(k, n, seconds);
  if (n > max) throw new Refused('Too many requests. Try again later.', 429);
}
