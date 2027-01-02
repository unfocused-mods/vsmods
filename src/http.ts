// What every request goes through: who is asking, what they want to see, and the headers that keep a page safe.
import type { Context, MiddlewareHandler } from 'hono';
import { getCookie, setCookie } from 'hono/cookie';
import { prefsFromCookie, type Prefs } from './prefs.ts';
import type { Services } from './services.ts';
import { findReader, isStrong, type Me } from './auth/session.ts';
import { connection } from './lib/address.ts';
import { hex, utf8 } from './lib/bytes.ts';
import { Refused } from './lib/refused.ts';

export type App = { Bindings: { ip?: string; s?: Services }; Variables: { s: Services; me: Me | null; prefs: Prefs; following: Set<number>; muted: Set<number> } };
export type Ctx = Context<App>;

export const clientIp = (c: Ctx): string => c.env?.ip ?? '';
export const cookieName = (s: Services): string => (s.config.origin.startsWith('https:') ? '__Host-session' : 'session');

export { Refused };
// Pictures may come from anywhere over https, because descriptions are full of them. Scripts, styles and requests may not.
/** `to`: where else a form on this page may end up. */
export const csp = (to = ''): string => ["default-src 'none'", "script-src 'self'", "style-src 'self'", "style-src-attr 'unsafe-inline'", "font-src 'self'", "img-src 'self' https: data:", "media-src https:",
  "connect-src 'self'", 'frame-src https://www.youtube-nocookie.com', `form-action 'self'${to && ` ${to}`}`, "base-uri 'none'", "frame-ancestors 'none'", "manifest-src 'self'"].join('; ');

export const headers: MiddlewareHandler<App> = async (c, next) => {
  await next();
  const h = c.res.headers;
  h.set('x-content-type-options', 'nosniff');
  h.set('referrer-policy', 'strict-origin-when-cross-origin');
  // An app that opened these in a window of its own waits there for the answer.
  h.set('cross-origin-opener-policy', /^\/(oauth\/|sign-in|confirm)/.test(c.req.path) ? 'unsafe-none' : 'same-origin');
  h.set('permissions-policy', 'camera=(), microphone=(), geolocation=(), payment=()');
  // Without this line a cache in front of the site keeps an answer for two hours, whoever it was for.
  if (!h.has('cache-control')) h.set('cache-control', 'private, no-cache');
  if (!h.has('content-security-policy')) h.set('content-security-policy', csp());
  if (c.get('s').config.origin.startsWith('https:')) h.set('strict-transport-security', 'max-age=31536000; includeSubDomains');
};

/** Anybody can open a test site. Search engines are told to leave it out. */
export const testSite: MiddlewareHandler<App> = async (c, next) => {
  if (!c.get('s').config.test) return next();
  c.header('x-robots-tag', 'noindex, nofollow');
  if (c.req.path === '/robots.txt') return c.text('User-agent: *\nDisallow: /\n');
  return next();
};

/** A change has to come from a page of this site: the browser says which site it is on, and cannot be made to lie. */
export const sameSite: MiddlewareHandler<App> = async (c, next) => {
  if (c.req.path === '/emails/stop') return next();  // pressed in a mail program. It looks at the key in the address and at no cookie
  if (!['GET', 'HEAD', 'OPTIONS'].includes(c.req.method) && c.req.header('origin') !== c.get('s').config.origin) return c.text('This request did not come from the site.', 403);
  return next();
};

/** With something after the question mark, these put together a list that nobody has asked for before. It costs the database more than any other page. */
const LISTS = /^\/(mods|search|categories\/[^/]+|users\/[^/]+)\/?$/;
/** For one address, whoever is signed in there. It comes before everything that asks the database, so that a flood asks nothing more. What the cache near the reader answers does not get here. */
export const notTooOften: MiddlewareHandler<App> = async (c, next) => {
  c.set('prefs', prefsFromCookie(getCookie(c, 'prefs'))); c.set('following', new Set()); c.set('muted', new Set());  // for the page that says no
  const of = /^\/(api|download|film)(\/|$)/.test(c.req.path) ? null : /^\/(images|files)\//.test(c.req.path) ? 'picture' : LISTS.test(c.req.path) && new URL(c.req.url).search ? 'search' : 'page'; if (of) await limit(c, of, PROGRAM[of], 60);
  return next();
};
export const whoIsAsking: MiddlewareHandler<App> = async (c, next) => {
  const s = c.get('s'), token = getCookie(c, cookieName(s)), r = token ? await findReader(s, token) : null;
  c.set('me', r?.me ?? null); c.set('prefs', r?.prefs ?? prefsFromCookie(getCookie(c, 'prefs'))); c.set('following', r?.following ?? new Set()); c.set('muted', r?.muted ?? new Set());
  return next();
};

/** How long a page may be kept. One that shows nothing about its reader is the same for everybody without a cookie, and Cloudflare keeps it near them
 *  for a minute, and so does their browser. Anyone with a cookie gets their own, never kept: except that the browser may use one it fetched early
 *  (site.js) when its link is pressed. */
export function forEverybody(c: Ctx, whole: boolean): void {
  const open = whole && !PERSONAL.test(c.req.path), guest = open && c.req.method === 'GET' && !c.req.header('cookie');
  c.header('cache-control', guest && !c.get('s').config.dev ? 'private, max-age=60' : open && c.req.header('x-early') ? `private, max-age=${EARLY}` : 'private, no-cache');
  if (guest) c.header('cloudflare-cdn-cache-control', 'public, max-age=60, stale-while-revalidate=300');
  c.header('vary', 'Cookie, Authorization');
}
const EARLY = 8;
/** After a change, pages that the browser fetched before it must not be used: they vary by cookie, and this is one. It lasts longer than they do. */
export const changed: MiddlewareHandler<App> = async (c, next) => {
  await next();
  if (!['GET', 'HEAD', 'OPTIONS'].includes(c.req.method) && c.res.status < 400) setCookie(c, 'changed', Date.now().toString(36), { path: '/', httpOnly: true, sameSite: 'Lax', secure: c.get('s').config.origin.startsWith('https:'), maxAge: EARLY + 4 });
};
const PERSONAL = /^\/(account|emails|sign-|confirm|oauth|preferences|report|moderation|polls)/;

export function signedIn(c: Ctx): Me {
  const me = c.get('me');
  if (!me) throw new Refused('Sign in first.', 401);
  return me;
}
/** For how many minutes a passkey or a two-factor code counts for publishing: its forms take a while to fill in. */
export const PUBLISHING = 60;
/** Publishing, tokens and ownership need a passkey or a two-factor code. Everything but publishing needs one from the last ten minutes. */
export function confirmed(c: Ctx, minutes = 10): Me {
  const me = signedIn(c);
  if (!isStrong(me, minutes)) throw new Refused('Confirm with a passkey or a two-factor code.', 403);
  return me;
}

/** Stands in for an IP or email address in anything that is stored: a hash that needs this site's key, and is another one tomorrow. */
export async function masked(c: Ctx, address = connection(clientIp(c))): Promise<string> {
  return hex(new Uint8Array(await crypto.subtle.sign('HMAC', c.get('s').config.addressKey, utf8(`${new Date().toISOString().slice(0, 10)}|${address}`)))).slice(0, 24);
}
/** How often one person may: [times, seconds]. The API page lists them. */
export const OFTEN = { publish: [300, 3600], edit: [300, 3600], follow: [200, 3600] } as const;
export async function atMost(s: Services, me: { user_id: number }, what: keyof typeof OFTEN): Promise<void> {
  const [max, seconds] = OFTEN[what]; await count(s, `limit:${what}:${me.user_id}`, max, seconds);
}
/** Counted in the database, because there are many copies of the site and each would count for itself. Limits by the minute are for programs: each
 *  copy brings those together, a sixtieth of the limit at a time, and a person who looks around is never a question to the database. */
async function count(s: Services, key: string, max: number, seconds: number): Promise<void> {
  const { counts } = s; let left = counts?.shut(key) ?? 0;
  if (!left) {
    const by = counts ? counts.one(key, max, seconds, seconds > 60 ? 1 : Math.max(1, Math.floor(max / 60))) : 1; if (!by) return;
    const n = await s.cache.add(key, seconds, by); counts?.total(key, n); if (n <= max) return;
    left = await s.cache.left(key) || 1; counts?.shutFor(key, left);
  }
  throw new Refused('Too many requests. Try again later.', 429, left);
}
/** At most `max` in `seconds` for one person or address. */
export async function limit(c: Ctx, what: string, max: number, seconds: number, whom?: string | number): Promise<void> {
  await count(c.get('s'), `limit:${what}:${whom ?? c.get('me')?.user_id ?? await masked(c)}`, max, seconds);
}
/** How many requests a minute. The API page lists them. A page can have a hundred pictures. */
export const PROGRAM = { api: 300, mcp: 120, game: 300, file: 1200, page: 600, search: 120, picture: 6000 } as const;
