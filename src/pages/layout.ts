import { categories, gameLines } from '../catalogue/categories.ts';
import type { Ctx } from '../http.ts';
import { attr, face, html, num, option, raw, type Html, type Part, type View } from './parts.ts';

export const PLACES = [['/', 'Home'], ['/popular', 'Most downloaded'], ['/trending', 'Trending'], ['/new', 'New'], ['/updated', 'Recently updated'], ['/categories/packs', 'Modpacks'], ['/account/following', 'Following']] as const;
export const ACCOUNT = [['/account', 'Profile'], ['/account/following', 'Following'], ['/account/searches', 'Saved searches'], ['/account/mods', 'My mods'], ['/account/preferences', 'Preferences'], ['/account/security', 'Security'], ['/account/data', 'Your data']] as const;

export async function viewOf(c: Ctx): Promise<View> {
  const s = c.get('s'), me = c.get('me');
  const [lines, follows] = await Promise.all([gameLines(s.db), me ? s.db.all('select project_id from follows where user_id = $1', [me.user_id]) : []]);
  return { prefs: c.get('prefs'), lines, art: s.art, following: new Set(follows.map((r) => Number(r.project_id))), signedIn: !!me };
}

const REPOSITORY = 'https://github.com/unfocused-mods/vsmods';
/** The foot of every page. Whatever is listed here has to exist. */
const foot = (signedIn: boolean): Html => html`<nav aria-label="Footer">${([
  ['Browse', [['/popular', 'Most downloaded'], ['/new', 'New'], ['/updated', 'Recently updated'], ['/categories/packs', 'Modpacks'], ['/search', 'Advanced search']]],
  ['Account', [...(signedIn ? [] : [['/sign-in', 'Sign in']]), ['/account/upload', 'Upload mod'], ['/account/mods', 'My mods'], ['/account/preferences', 'Preferences'], ...(signedIn ? [['/account/security', 'Security'], ['/account/data', 'Your data']] : [])]],
  ['Developers', [['/api', 'API'], ['/api#mcp', 'MCP server'], [REPOSITORY, 'Source code'], [`${REPOSITORY}/issues`, 'Issues'], [`${REPOSITORY}/security/policy`, 'Report a vulnerability']]],
  ['Policies', [['/policies/privacy', 'Privacy'], ['/policies/terms', 'Terms of use'], ['/policies/content', 'Content rules'], ['/policies/copyright', 'Copyright'], ['/policies/cookies', 'Cookies'], ['/policies/ai', 'AI usage'], ['/policies#contact', 'Contact']]],
] as [string, [string, string][]][]).map(([t, l]) => html`<div><h2>${t}</h2><ul>${l.map(([u, x]) => html`<li><a href="${u}">${x}</a></li>`)}</ul></div>`)}</nav>`;

export interface Page { title?: string; cls?: string; main: Part; side?: Part; scripts?: string[]; q?: string; status?: 200 | 400 | 401 | 403 | 404 | 409 | 413 | 429 | 500; v?: View; index?: boolean }

export async function page(c: Ctx, p: Page): Promise<Response> {
  const s = c.get('s'), v = p.v ?? await viewOf(c), me = c.get('me'), path = new URL(c.req.url).pathname, here = path + new URL(c.req.url).search, side = p.side ?? await browse(c, v, path);
  const body = await html`<!DOCTYPE html>
<html lang="en-GB" ${v.prefs.theme !== 'system' && html`data-theme="${v.prefs.theme}"`}><head><meta charset="utf-8"><meta name="viewport" content="width=device-width"><meta name="color-scheme" content="${v.prefs.theme === 'system' ? 'light dark' : v.prefs.theme}">${p.index === false && raw('<meta name="robots" content="noindex">')}
<title>${p.title ? `${p.title} – vsmods` : 'vsmods'}</title><link rel="icon" href="/icon.svg"><link rel="stylesheet" href="/site.css"><script src="/site.js" type="module"></script>${(p.scripts ?? []).map((x) => html`<script src="${x}" type="module"></script>`)}</head><body class="shut">
<header class="top"><a id="skip" href="#main">Skip to content</a><button id="menu" type="button" aria-label="Menu" aria-controls="side" aria-expanded="false"><svg viewBox="0 0 18 14" aria-hidden="true"><path d="M0 1.5h18M0 7h18M0 12.5h18"/></svg></button><a class="mark" href="/">vsmods</a>${s.config.test && html`<span class="hl">Test</span>`}
<form role="search" id="find" action="/mods"><input id="q" name="q" type="search" autocomplete="off" placeholder="Search mods" aria-label="Search mods" value="${p.q ?? ''}"><label><span>Version</span><select name="line" form="set-line" aria-label="Game version" data-send>${option('', 'Any', v.prefs.line)}${v.lines.map((l) => option(l, l, v.prefs.line))}</select></label><a href="/search">Advanced</a></form>
<a class="btn add" href="/account/upload">Upload mod</a>${me ? html`<details id="who"><summary aria-label="Account: ${me.display_name}">${face(v, me.display_name, me.avatar)}<span>${me.display_name}</span></summary><div class="menu">${ACCOUNT.map(([u, t], i) => html`${i === 4 && raw('<hr>')}<a href="${u}">${t}</a>`)}<hr><form method="post" action="/sign-out"><button>Sign out</button></form></div></details>` : html`<a class="btn" href="/sign-in?next=${encodeURIComponent(path === '/' || path.startsWith('/sign-in') ? '/' : here)}">Sign in</a>`}</header>
<div class="shell"><aside id="side">${side}</aside><div class="col"><main id="main" tabindex="-1" class="${p.cls ?? ''}">${p.main}</main>
<footer>${foot(!!me)}<p>vsmods is not affiliated with Anego Studios.${s.config.sample && html` Sample catalogue, for local use only. AI usage, source, licence and account pictures are made up. Mods, images and text: official Mod DB.`}</p></footer></div></div>
<div id="shade"></div><div class="bar" id="bar" hidden></div><div id="toast" role="status" hidden></div>
<form id="follow" method="post" action="/follow" hidden></form><form id="set-line" method="post" action="/preferences/set" hidden><input type="hidden" name="next" value="${here}"></form><form id="set-view" method="post" action="/preferences/set" hidden><input type="hidden" name="next" value="${here}"></form></body></html>`;
  c.header('cache-control', 'private, no-cache');
  return c.html(body, p.status ?? 200);
}

/** The column at the left: ways to browse. */
export async function browse(c: Ctx, v: View, path: string): Promise<Html> {
  const db = c.get('s').db, cats = await categories(db), prefs = v.prefs, open = path.startsWith('/categories/') ? cats.get(path.slice(12)) : undefined, top = open?.parent ?? open?.id;
  const counts = cats.sum(new Map((await db.all(`select category_id as k, count(*)::int as n from projects p where status = 'published' and ($1 = '' or game_lines @> array[$1::text]) and labels & $2::bigint = 0 and not ($3 and obsolete) group by 1`, [prefs.line, String(prefs.hide), prefs.hideObsolete])).map((r) => [r.k as string, r.n as number])));
  const item = (id: string, t: string, cls = '') => html`<a href="/categories/${id}" class="${cls}" ${attr('aria-current="page"', id === open?.id)}><span>${t}</span><small>${num(counts.get(id) ?? 0)}</small></a>`;
  return html`<nav class="nav" aria-label="Browse"><div>${PLACES.map(([u, t]) => html`<a href="${u}" ${attr('aria-current="page"', u === path)}><span>${t}</span>${u === '/account/following' && v.following.size ? html`<small>${v.following.size}</small>` : ''}</a>`)}</div>
${cats.sections.map(([t, l]) => html`<h4>${t}</h4><div>${l.filter((x) => x.id !== 'packs').map((x) => html`${item(x.id, x.title)}${x.id === top && cats.parts(x.id).map((p) => item(p.id, p.title, 'sub'))}`)}</div>`)}</nav>`;
}
export const accountNav = (c: Ctx, v: View): Html => {
  const me = c.get('me')!, path = new URL(c.req.url).pathname;
  return html`<nav class="nav" aria-label="Account"><p class="who">${face(v, me.display_name, me.avatar)}<b>${me.display_name}</b></p><div>${ACCOUNT.map(([u, t]) => html`<a href="${u}" ${attr('aria-current="page"', u === path || (u === '/account/mods' && /^\/account\/(upload|mods)/.test(path)) || (u === '/account/data' && path.startsWith(u)))}><span>${t}</span></a>`)}</div><h4>Browse</h4><div><a href="/"><span>Home</span></a><a href="/popular"><span>Most downloaded</span></a><a href="/search"><span>Advanced search</span></a></div></nav>`;
};
