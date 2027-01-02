import { plainLine } from '../lib/tell.ts';
import { categories, gameLines } from '../catalogue/categories.ts';
import { forEverybody, type Ctx } from '../http.ts';
import { kept } from '../lib/kept.ts';
import { BELL, GEAR, PERSON_ICON, TEST_WORD, UPLOAD, WORD } from './logo.ts';
import { attr, face, html, num, option, raw, type Html, type Part, type View } from './parts.ts';

/** The lists of all mods, by the order they are in. */
export const LISTED = [['/mods', 'All mods'], ['/mods?sort=trending', 'Trending'], ['/mods?sort=new', 'New'], ['/mods?sort=updated', 'Recently updated'], ['/categories/packs', 'Modpacks']] as const;
export const PLACES = [['/', 'Home'], ...LISTED, ['/account/following', 'Following']] as const;
export const ACCOUNT = [['/account', 'Profile'], ['/account/notifications', 'Notifications'], ['/account/following', 'Following'], ['/account/searches', 'Saved searches'], ['/account/mods', 'My mods'], ['/account/import', 'Import'], ['/account/preferences', 'Preferences'], ['/account/security', 'Security'], ['/account/access', 'Tokens and apps'], ['/account/data', 'Your data']] as const;

export async function viewOf(c: Ctx): Promise<View> {
  const s = c.get('s'), prefs = c.get('prefs'), by = [prefs.line, String(prefs.hide), prefs.hideObsolete];
  const [lines, cats, counts] = await Promise.all([gameLines(s), categories(s), kept(s, `counts:${by}`, 60, async () => new Map((await s.db.all(`select category_id as k, count(*)::int as n from projects p where status = 'published' and ($1 = '' or game_lines @> array[$1::text]) and labels & $2::bigint = 0 and not ($3 and obsolete) group by 1`, by)).map((r) => [r.k as string, r.n as number])))]);
  return { prefs, lines, cats, counts: cats.sum(counts), art: s.art, following: c.get('following'), muted: c.get('muted'), signedIn: !!c.get('me'), staff: (c.get('me')?.role ?? 'user') !== 'user' };
}

const REPOSITORY = 'https://github.com/unfocused-mods/vsmods';
/** The foot of every page. Whatever is listed here has to exist. */
const foot = (signedIn: boolean): Html => html`<nav aria-label="Footer">${([
  ['Browse', [...LISTED.map(([u, t]) => [u, t]), ['/search', 'Advanced search'], ['/setup', 'Set up the game']]],
  ['Account', [...(signedIn ? [] : [['/sign-in', 'Sign in']]), ['/account/upload', 'Upload mod'], ['/account/mods', 'My mods'], ['/account/preferences', 'Preferences'], ...(signedIn ? [['/account/security', 'Security'], ['/account/data', 'Your data']] : [])]],
  ['Developers', [['/api', 'API'], ['/api#mcp', 'MCP server'], [REPOSITORY, 'Source code'], [`${REPOSITORY}/issues`, 'Issues'], [`${REPOSITORY}/security/policy`, 'Report a vulnerability']]],
  ['Policies', [['/policies/privacy', 'Privacy'], ['/policies/terms', 'Terms of use'], ['/policies/content', 'Content rules'], ['/policies/copyright', 'Copyright'], ['/policies/cookies', 'Cookies'], ['/policies/monetisation', 'Monetisation'], ['/policies/ai', 'AI usage'], ['/policies#contact', 'Contact']]],
] as [string, [string, string][]][]).map(([t, l]) => html`<div><h2>${t}</h2><ul>${l.map(([u, x]) => html`<li><a href="${u}">${x}</a></li>`)}</ul></div>`)}</nav>`;

export interface Page { title?: string; cls?: string; main: Part; side?: Part; scripts?: string[]; /** Scripts that those import, so that they are not found out one after another. */ needs?: string[]; q?: string; status?: 200 | 400 | 401 | 403 | 404 | 409 | 413 | 429 | 500; v?: View; index?: boolean; about?: About }
/** What another site shows for a link to this page, and a search engine under its name. */
export interface About { text: string; path: string; image?: { url: string; width?: number; height?: number } | undefined }

/** A wide picture is shown large, and a square one beside the text. */
function preview(origin: string, name: string, { text, path, image }: About): Html {
  const words = plainLine(text).slice(0, 300), at = image && (image.url.startsWith('/') ? origin + image.url : image.url), wide = !!image?.width && !!image.height && image.width >= image.height * 1.25, og = (k: string, v: Part) => html`<meta property="og:${k}" content="${v}">`;
  return html`<meta name="description" content="${words}"><link rel="canonical" href="${origin}${path}">${og('site_name', 'vsmods')}${og('type', 'website')}${og('title', name)}${og('description', words)}${og('url', origin + path)}${at && html`${og('image', at)}${image.width && image.height ? html`${og('image:width', String(image.width))}${og('image:height', String(image.height))}` : ''}`}<meta name="twitter:card" content="${wide ? 'summary_large_image' : 'summary'}">`;
}
export async function page(c: Ctx, p: Page): Promise<Response> {
  const s = c.get('s'), v = p.v ?? await viewOf(c), me = c.get('me'), path = new URL(c.req.url).pathname, here = path + new URL(c.req.url).search, side = p.side ?? browse(v, path), at = (f: string) => s.shelf + f;
  const body = await html`<!DOCTYPE html>
<html lang="en-GB" ${v.prefs.theme !== 'system' && html`data-theme="${v.prefs.theme}"`}><head><meta charset="utf-8"><meta name="viewport" content="width=device-width"><meta name="color-scheme" content="${v.prefs.theme === 'system' ? 'light dark' : v.prefs.theme}">${p.index === false && raw('<meta name="robots" content="noindex">')}
<title>${p.title ? `${p.title} – vsmods` : 'vsmods'}</title>${p.about && preview(s.config.origin, p.title ?? 'vsmods', p.about)}<link rel="icon" href="/favicon.ico" sizes="16x16 32x32 48x48"><link rel="apple-touch-icon" href="/icon.png">${['archivo', 'title'].map((x) => html`<link rel="preload" href="/fonts/${x}.woff2" as="font" type="font/woff2" crossorigin>`)}<link rel="stylesheet" href="${at('/site.css')}"><script src="${at('/site.js')}" type="module"></script>${(p.scripts ?? []).map((x) => html`<script src="${at(x)}" type="module"></script>`)}${(p.needs ?? []).map((x) => html`<link rel="modulepreload" href="${at(x)}">`)}</head><body class="shut">
<header class="top"><a id="skip" href="#main">Skip to content</a><button id="menu" type="button" title="Menu" aria-label="Menu" aria-controls="side" aria-expanded="false">${raw(GEAR)}</button><a class="mark${s.config.test && ' test'}" href="/" aria-label="${s.config.test ? 'vsmods test' : 'vsmods'}">${raw(s.config.test ? TEST_WORD : WORD)}</a>
<form role="search" id="find" action="/mods"><input id="q" name="q" type="search" autocomplete="off" placeholder="Search mods" aria-label="Search mods" value="${p.q ?? ''}"><label><span>Version</span><select name="line" form="set-line" aria-label="Game version" data-send>${option('', 'Any', v.prefs.line)}${v.lines.map((l) => option(l, l, v.prefs.line))}</select></label><a href="/search">Advanced</a></form>
<a class="btn tool" href="/account/upload" title="Upload mod" aria-label="Upload mod">${raw(UPLOAD)}</a>${me ? html`<a class="btn tool bell" href="/account/notifications" title="Notifications" aria-label="Notifications${me.unread > 0 && `: ${me.unread} unread`}">${raw(BELL)}<b id="unread" ${attr('hidden', !me.unread)}>${me.unread > 99 ? '99+' : me.unread}</b></a><details id="who"><summary aria-label="Account: ${me.display_name}">${face(v, me.display_name, me.avatar)}<span>${me.display_name}</span></summary><div class="menu">${ACCOUNT.map(([u, t], i) => html`${i === 6 && raw('<hr>')}<a href="${u}">${t}</a>`)}${me.role !== 'user' && html`<a href="/moderation">Moderation</a>`}<hr><form method="post" action="/sign-out"><button>Sign out</button></form></div></details>` : html`<a class="btn tool" title="Sign in" aria-label="Sign in" href="/sign-in?next=${encodeURIComponent(path === '/' || path.startsWith('/sign-in') ? '/' : here)}">${raw(PERSON_ICON)}</a>`}</header>
<div class="shell"><aside id="side">${side}</aside><div class="col"><main id="main" tabindex="-1" class="${p.cls ?? ''}">${p.main}</main>
<footer>${foot(!!me)}<p>vsmods is not affiliated with Anego Studios.${s.config.sample && html` Sample catalogue, for local use only. AI usage, source, licence and account pictures are made up. Mods, images and text: official Mod DB.`}</p></footer></div></div>
<div id="shade"></div><div class="bar" id="bar" hidden></div><div id="toast" role="status" hidden></div>
<form id="follow" method="post" action="/follow" hidden></form><form id="set-line" method="post" action="/preferences/set" hidden><input type="hidden" name="next" value="${here}"></form><form id="set-view" method="post" action="/preferences/set" hidden><input type="hidden" name="next" value="${here}"></form></body></html>`;
  forEverybody(c, (p.status ?? 200) === 200);
  return c.html(body, p.status ?? 200);
}

/** The column at the left: ways to browse. */
export function browse({ cats, counts, following }: View, path: string): Html {
  const open = path.startsWith('/categories/') ? cats.get(path.slice(12)) : undefined, top = open?.parent ?? open?.id;
  const item = (id: string, t: string, cls = '') => html`<a href="/categories/${id}" class="${cls}" ${attr('aria-current="page"', id === open?.id)}><span>${t}</span><small>${num(counts.get(id) ?? 0)}</small></a>`;
  return html`<nav class="nav" aria-label="Browse"><div>${PLACES.map(([u, t]) => html`<a href="${u}" ${attr('aria-current="page"', u === path)}><span>${t}</span>${u === '/account/following' && following.size ? html`<small>${following.size}</small>` : ''}</a>`)}</div>
${cats.sections.map(([t, l]) => html`<h4>${t}</h4><div>${l.filter((x) => x.id !== 'packs').map((x) => html`${item(x.id, x.title)}${x.id === top && cats.parts(x.id).map((p) => item(p.id, p.title, 'sub'))}`)}</div>`)}</nav>`;
}
export const accountNav = (c: Ctx, v: View): Html => {
  const me = c.get('me')!, path = new URL(c.req.url).pathname;
  return html`<nav class="nav" aria-label="Account"><p class="who">${face(v, me.display_name, me.avatar)}<b>${me.display_name}</b></p><div>${ACCOUNT.map(([u, t]) => html`<a href="${u}" ${attr('aria-current="page"', u === path || (u === '/account/mods' && /^\/account\/(upload|mods)/.test(path)) || ((u === '/account/data' || u === '/account/import') && path.startsWith(u)))}><span>${t}</span></a>`)}${me.role !== 'user' && html`<a href="/moderation"><span>Moderation</span></a>`}</div><h4>Browse</h4><div><a href="/"><span>Home</span></a><a href="/mods"><span>All mods</span></a><a href="/search"><span>Advanced search</span></a></div></nav>`;
};
