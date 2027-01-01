// Somebody's own pages: profile, following, saved searches, their mods, and preferences. Preferences also work signed out.
import { Hono, type MiddlewareHandler } from 'hono';
import { setCookie } from 'hono/cookie';
import { CLOSED, CODE_RULES, METHODS, PLACE_RULES, RULES, SEXUAL_RULES, type Label } from '../catalogue/ai.ts';
import { categories } from '../catalogue/categories.ts';
import { cardsById, count, list, ownCards, tallies, type OwnCard } from '../catalogue/list.ts';
import { emptyQuery, filtersOn, readQuery, SORTS } from '../catalogue/query.ts';
import { limit, Refused, signedIn, type App, type Ctx } from '../http.ts';
import { unfinishedOf } from '../moddb.ts';
import { savePrefs, themeOf, THEMES, toCookie, type Prefs } from '../prefs.ts';
import { readPicture } from '../publish/scan.ts';
import { TooLarge, type Services } from '../services.ts';
import { doNext, unfinishedLink } from './importing.ts';
import { accountNav, page, viewOf } from './layout.ts';
import { askedOf, roleName } from '../team.ts';
import { settingsPart } from './notifications.ts';
import { askedPart } from './team.ts';
import { attr, byline, chip, face, heading, html, imageUrl, many, modUrl, num, option, outLink, rows, section, tick, tile, titled, uploaded, userUrl, viewSwitch, type Html, type Own, type Part } from './parts.ts';

export const account = new Hono<App>();
const field = (f: FormData, k: string, max: number) => String(f.get(k) ?? '').trim().slice(0, max);
const inside = (v: string): string => (/^\/(?![/\\])[^\s\\]*$/.test(v) && v.length <= 2000 ? v : '/');
const needsSignIn: MiddlewareHandler<App> = async (c, next) => (c.get('me') || c.req.method !== 'GET' ? next() : c.redirect(`/sign-in?next=${encodeURIComponent(c.req.path)}`));
for (const p of ['/account', '/account/following', '/account/searches', '/account/mods']) account.use(p, needsSignIn);

// ---- profile
export const FACES = ['hen', 'fox', 'bear', 'hare', 'raccoon', 'goat', 'wolf', 'elk', 'drifter', 'salmon', 'anvil', 'lantern', 'barrel', 'crock', 'gear', 'saddle', 'helvehammer', 'bookshelf', 'mushroom', 'cabbage'];
account.get('/account', async (c) => {
  const me = signedIn(c), { db } = c.get('s'), v = await viewOf(c), u = (await db.one("select bio, website, (select count(*)::int from projects where owner_id = $1 and status = 'published') as mods, (select count(*)::int from comments where user_id = $1 and hidden_at is null) as comments from users where user_id = $1", [me.user_id]))!, faces = FACES.filter((f) => v.art.has(f));
  return page(c, { v, title: 'Profile', index: false, scripts: ['/profile.js'], side: accountNav(c, v), main: html`<h1>Profile</h1><form method="post">
${section('Name and avatar', html`<label class="line"><span>Name</span><input name="name" value="${me.display_name}" required maxlength="40"></label><div class="line"><span>Username</span><span>${me.handle} <a href="/account/username">Change</a></span></div><fieldset class="faces" id="faces"><legend>Avatar</legend>${uploaded(me.avatar) && html`<label><input type="radio" name="avatar" value="${me.avatar}" aria-label="Uploaded" checked>${face(v, me.display_name, me.avatar)}</label>`}<label><input type="radio" name="avatar" value="" aria-label="Initial" ${attr('checked', !me.avatar)}>${face(v, me.display_name)}</label>${faces.map((f) => html`<label><input type="radio" name="avatar" value="${f}" aria-label="${f}" ${attr('checked', me.avatar === f)}>${face(v, f, f)}</label>`)}</fieldset><input type="file" id="avatar" accept="image/png,image/jpeg,image/webp,image/gif" aria-label="Upload avatar">`, 'Uploads are cropped to a square.')}
${section('About', html`<textarea name="bio" rows="3" maxlength="600" aria-label="About">${u.bio}</textarea><label class="line"><span>Website</span><input name="website" type="url" placeholder="https://" value="${u.website}" maxlength="300"></label>`)}
<p class="act publish"><button class="btn go">Save</button></p></form>
${section('Preview', html`<div class="card">${face(v, me.display_name, me.avatar)}<div><b><a href="${userUrl(me.handle)}">${me.display_name}</a></b><p>${u.bio}</p><small>${many(u.mods, 'mod')}. ${many(u.comments, 'comment')}. ${outLink(u.website)}</small></div></div>`)}` });
});
account.post('/account', async (c) => {
  const me = signedIn(c), s = c.get('s'), f = await c.req.formData(), name = field(f, 'name', 40).replace(/\s+/g, ' '), avatar = field(f, 'avatar', 80), site = field(f, 'website', 300);
  if (!name) throw new Refused('Name is missing.');
  if (/[\p{Cc}\p{Cf}]/u.test(name)) throw new Refused('The name has characters in it that cannot be seen.');
  if (avatar && avatar !== me.avatar && !(FACES.includes(avatar) && s.art.has(avatar))) throw new Refused('Unknown avatar.');
  if (site && !(URL.canParse(site) && /^https?:$/.test(new URL(site).protocol))) throw new Refused('Website has to be an address that starts with https://.');
  await s.db.one('update users set display_name = $2, avatar = $3, bio = $4, website = $5 where user_id = $1', [me.user_id, name, avatar, field(f, 'bio', 600), site && new URL(site).href]);
  if (avatar !== me.avatar) await forgetAvatar(s, me.avatar);
  return c.redirect('/account', 303);
});
/** An uploaded avatar is one person's, under a name of its own, so it goes as soon as it is replaced. */
export const forgetAvatar = async (s: Services, avatar: string): Promise<void> => { if (uploaded(avatar)) await s.files.remove(`images/${avatar}`); };
account.put('/account/avatar', async (c) => {
  const me = signedIn(c), s = c.get('s'); await limit(c, 'avatar', 20, 3600); if (!c.req.raw.body) throw new Refused('The file is empty.');
  const part = `uploads/${crypto.randomUUID()}`; let size: number;
  try { size = (await s.files.put(part, c.req.raw.body, s.config.maxAvatar, Number(c.req.header('content-length')) || undefined)).size; } catch (e) { if (e instanceof TooLarge) throw new Refused('The avatar is larger than 1 MB.', 413); throw e; }
  try {
    const k = readPicture(await s.files.read(part, 0, Math.min(size, 256 * 1024))); if (!k || k.type === 'gif') throw new Refused('That is not a PNG, JPEG or WebP of a usable size.');
    if (k.width > 512 || k.height !== k.width) throw new Refused('An avatar is square, and 512 pixels at most.');
    const key = `avatars/${crypto.randomUUID()}.${k.type}`; await s.files.copy(part, `images/${key}`);
    await s.db.one('update users set avatar = $2 where user_id = $1', [me.user_id, key]); await forgetAvatar(s, me.avatar);
    return c.json({ avatar: key, url: imageUrl(key) });
  } finally { await s.files.remove(part); }
});

// ---- following and saved searches
account.get('/account/following', async (c) => {
  const v = await viewOf(c), ms = await cardsById(c.get('s').db, [...v.following], 'p.updated_at desc'), week = ms.filter((m) => Date.now() - new Date(m.updated_at).getTime() < 7 * 864e5), rest = ms.filter((m) => !week.includes(m));
  return page(c, { v, title: 'Following', index: false, side: accountNav(c, v), main: html`<h1>Following</h1>${!ms.length && html`<div class="empty"><p>Not following any mods.</p></div>`}${week.length > 0 && html`${heading('Updated this week')}${rows(v, week)}`}${rest.length > 0 && html`${heading('Older')}${rows(v, rest, { head: !week.length })}`}` });
});

const LISTED = /^\/(mods|popular|trending|new|updated|follow-rate|categories\/[a-z0-9-]+|users\/[A-Za-z0-9_-]+)$/;
/** What a saved address asks for: its filters, with the category or author that its path names. */
function searchOf(path: string) {
  const u = new URL(path, 'http://x'), q = readQuery(u.searchParams), [, kind, id] = u.pathname.split('/');
  if (kind === 'categories') q.cat = [id!]; if (kind === 'users') q.by = [id!];
  return q;
}
account.get('/account/searches', async (c) => {
  const me = signedIn(c), { db } = c.get('s'), v = await viewOf(c), { cats } = v, l = await db.all('select search_id, name, path from saved_searches where user_id = $1 order by created_at desc', [me.user_id]);
  const found = await Promise.all(l.map((s) => count(db, searchOf(s.path), v.prefs)));
  return page(c, { v, title: 'Saved searches', index: false, side: accountNav(c, v), main: html`${titled('Saved searches', html`<a class="btn" href="/search">Advanced search</a>`)}${!l.length && html`<div class="empty"><p>No saved searches.</p></div>`}<ul class="things" ${attr('hidden', !l.length)}>${l.map((s, i) => {
    const q = searchOf(s.path), what = [q.q && `“${q.q}”`, ...filtersOn(q, cats.title).map((x) => x.text)].filter(Boolean).join(', ');
    return html`<li><span><form method="post" action="/account/searches/${s.search_id}" data-autosave><input name="name" value="${s.name}" aria-label="Name" maxlength="80" required></form><small>${what || 'No filters'}</small></span><a class="btn" href="${s.path}">${many(found[i]!, 'mod')}</a><form method="post" action="/account/searches/${s.search_id}/remove"><button class="link">Delete</button></form></li>`;
  })}</ul>` });
});
account.post('/account/searches', async (c) => {
  const me = signedIn(c), { db } = c.get('s'), path = inside(field(await c.req.formData(), 'path', 2001)), at = new URL(path, 'http://x'); await limit(c, 'search', 60, 3600);
  if (!LISTED.test(at.pathname)) throw new Refused('That is not a search.');
  const cats = await categories(c.get('s')), q = searchOf(path), name = [q.q, ...filtersOn(q, cats.title).slice(0, 3).map((x) => x.text)].filter(Boolean).join(', ').slice(0, 80) || 'All mods';
  if ((await db.one('select count(*)::int as n from saved_searches where user_id = $1', [me.user_id]))!.n >= 100) throw new Refused('100 saved searches at most.');
  await db.one('insert into saved_searches (user_id, name, path) values ($1, $2, $3) on conflict do nothing', [me.user_id, name, path]);
  return c.redirect('/account/searches', 303);
});
account.post('/account/searches/:id', async (c) => {
  const me = signedIn(c), name = field(await c.req.formData(), 'name', 80); if (!name) throw new Refused('Name is missing.');
  await c.get('s').db.one('update saved_searches set name = $3 where user_id = $1 and search_id = $2', [me.user_id, Number(c.req.param('id')) || 0, name]); return done(c, '/account/searches');
});
account.post('/account/searches/:id/remove', async (c) => { const me = signedIn(c); await c.get('s').db.one('delete from saved_searches where user_id = $1 and search_id = $2', [me.user_id, Number(c.req.param('id')) || 0]); return c.redirect('/account/searches', 303); });
const done = (c: Ctx, to: string, more: object = {}): Response => (c.req.header('accept')?.includes('json') ? c.json({ ok: true, ...more }) : c.redirect(to, 303));

// ---- somebody's own mods, in the lists that everybody else sees
const MINE = SORTS.filter(([k]) => ['updated', 'name', 'downloads', 'followers', 'comments'].includes(k));
account.get('/account/mods', async (c) => {
  const me = signedIn(c), { db } = c.get('s'), sort = MINE.find(([k]) => k === c.req.query('sort'))?.[0] ?? 'updated';
  const [v, l, unfinished, asked] = await Promise.all([viewOf(c), ownCards(db, me.user_id, sort), unfinishedOf(db, me.user_id), askedOf(db, me.user_id)]), left = new Map(unfinished.map((p) => [p.slug, p])), grid = v.prefs.view === 'grid';
  const own = (m: OwnCard): Own => {
    const todo = left.get(m.slug), at = `/account/mods/${m.slug}`, chip = (t: string, cls = 'is') => html`<span class="${cls}">${t}</span>`;
    return { chips: ([m.status === 'draft' ? chip('Unfinished', 'warn') : m.status !== 'published' ? chip(m.status[0]!.toUpperCase() + m.status.slice(1), m.status === 'locked' ? 'warn' : 'is') : false, m.role ? chip(roleName(m.role)) : false] as Part[]).filter((x) => x !== false),
      by: html`${m.role && byline(v, m)}${m.version && html`<span class="st">${m.version}</span>`}${m.status !== 'draft' && html`<a class="st" href="${modUrl(m, 'comments')}">${many(m.comments, 'comment')}</a>`}`,
      acts: html`${todo ? doNext(todo) : m.status === 'draft' ? html`<a class="btn" href="${at}/import">Details</a>` : ''}${m.role === 'contributor' ? html`<a class="btn" href="${at}/team">Team</a>` : m.status !== 'draft' && html`<a class="btn" href="${at}">Edit</a>${!todo && html`<a class="btn" href="${at}/release">New version</a>`}`}` };
  };
  return page(c, { v, title: 'My mods', index: false, side: accountNav(c, v), main: html`${titled('My mods', html`${unfinishedLink(unfinished)}<a class="btn" href="/account/import">Import</a><a class="btn go" href="/account/upload">Upload mod</a>`)}${askedPart(asked)}${!l.length ? html`<div class="empty"><p>No mods.</p></div>` : html`<form class="tools" id="sort-mine" action="/account/mods"><label>Sort <select name="sort" aria-label="Sort">${MINE.map(([k, x]) => option(k, x, sort))}</select></label><noscript><button class="btn">Sort</button></noscript>${viewSwitch(v)}<span class="count">${many(l.length, 'mod')}</span></form>
${grid ? html`<div class="tiles" id="items">${l.map((m) => { const o = own(m); return html`<div class="held">${tile(v, m, undefined, o.chips)}<p>${o.acts}</p></div>`; })}</div>` : rows(v, l, { sort, sortUrl: (k) => `/account/mods?sort=${k}`, own: (m) => own(m as OwnCard) })}`}` });
});
// ---- preferences
const CHOICES = [['0', 'Show'], ['1', 'Warn'], ['2', 'Hide']] as const;
type Choice = '0' | '1' | '2' | '';
const choiceOf = (p: Prefs, r: Label): Choice => (p.hide & r.bit ? '2' : p.warn & r.bit ? '1' : '0');
const common = (p: Prefs, l: Label[]): Choice => { const s = new Set(l.map((r) => choiceOf(p, r))); return s.size === 1 ? [...s][0]! : ''; };
/** Show, Warn or Hide. `all` names a group of others that this one sets together. */
const three = (name: string, say: string, on: Choice, all = ''): Html => html`<span class="three" role="radiogroup" aria-label="${say}">${CHOICES.map(([k, t]) => html`<label><input type="radio" ${all ? html`data-all="${all}" name="${name}"` : html`name="${name}"`} value="${k}" ${attr('checked', on === k)}><span>${t}</span></label>`)}</span>`;

account.get('/account/preferences', async (c) => {
  const { db } = c.get('s'), v = await viewOf(c), p = v.prefs, me = c.get('me'), [told, all, seen, tags, people] = await Promise.all([settingsPart(c),
    count(db, { ...emptyQuery(), all: '1' }, p), count(db, emptyQuery(), p), list(db, { ...emptyQuery(), all: '1' }, p, { limit: 1 }).then((l) => tallies(c.get('s'), l.where)),
    db.all('select user_id, display_name, handle::text from users where user_id = any ($1::bigint[]) order by lower(display_name)', [[...p.authors, ...p.commenters]])]);
  const often = [...new Set([...p.tags, ...tags.tags.slice(0, 40).map(([t]) => t)])], hidden = (kind: 'author' | 'commenter', ids: number[]) => ids.length ? html`<p class="limits">${people.filter((u) => ids.includes(Number(u.user_id))).map((u) => html`<button class="lim" type="submit" form="set-view" name="${kind}" value="${u.user_id}" title="Unhide">${u.display_name}<span aria-hidden="true">×</span></button>`)}</p>` : html`<p>None.</p>`;
  const generated = PLACE_RULES.filter((r) => r.method === 'generated'), tools = PLACE_RULES.filter((r) => r.method === 'llm_tools'), cell = (r: Label | undefined): Part => (r ? html`<td data-th="${METHODS.find(([m]) => m === r.method)![1]}">${three(r.key, `${r.title}, ${METHODS.find(([m]) => m === r.method)![1]}`, choiceOf(p, r))}</td>` : html`<td class="na"></td>`);
  return page(c, { v, title: 'Preferences', index: false, ...(me ? { side: accountNav(c, v) } : {}), main: html`<h1>Preferences</h1><p class="intro" id="shown">${shown(seen, all, p.line)}</p><form id="prefs" method="post" data-autosave>
${section('AI usage', html`<h3>Code</h3><table class="how-made"><tbody>${CODE_RULES.map((r) => html`<tr><th scope="row">${r.title}</th><td colspan="2">${three(r.key, `Code: ${r.title}`, choiceOf(p, r))}</td></tr>`)}</tbody></table>
<h3>Assets and text</h3><table class="how-made"><thead><tr><th></th><th>AI-generated</th><th>LLM with tools</th></tr></thead><tbody>
<tr class="every"><th scope="row">All</th><td data-th="AI-generated">${three('all-generated', 'All, AI-generated', common(p, generated), 'generated')}</td><td data-th="LLM with tools">${three('all-llm_tools', 'All, LLM with tools', common(p, tools), 'llm_tools')}</td></tr>
${generated.map((r) => html`<tr><th scope="row">${r.title}</th>${cell(r)}${cell(tools.find((x) => x.place === r.place))}</tr>`)}</tbody></table>`)}
${section('Source', html`<table class="how-made"><tbody><tr><th scope="row">Closed source</th><td colspan="2">${three(CLOSED.key, 'Closed source', choiceOf(p, CLOSED))}</td></tr></tbody></table>`)}
${section('Sexual content', html`<table class="how-made"><tbody>${SEXUAL_RULES.map((r) => html`<tr><th scope="row">${r.title}</th><td colspan="2">${three(r.key, `Sexual content: ${r.title}`, choiceOf(p, r))}</td></tr>`)}</tbody></table>`)}
${section('Game version', html`<select name="line" aria-label="Game version">${option('', 'Any', p.line)}${v.lines.map((l) => option(l, l, p.line))}</select>`)}
${section('Hidden tags', html`<div class="chips" id="hidden-tags">${often.map((t) => chip('tag', t, t, p.tags.includes(t)))}</div><div class="add"><input list="l-tags" placeholder="Tag" aria-label="Tag" autocomplete="off" data-adds="tag"><button type="button" class="btn" data-addchip="tag">Hide</button></div><datalist id="l-tags">${tags.tags.map(([t]) => html`<option value="${t}">`)}</datalist>`)}
${section('Obsolete mods', tick('hide_obsolete', '1', 'Hide obsolete mods', p.hideObsolete))}
${section('Display', html`<label class="line"><span>Theme</span><select name="theme">${THEMES.map(([k, t]) => option(k, t, p.theme))}</select></label><label class="line"><span>Lists</span><select name="view">${option('list', 'List', p.view)}${option('grid', 'Grid', p.view)}</select></label><label class="line"><span>Descriptions</span><select name="layout">${option('original', 'Original', p.layout)}${option('plain', 'Plain', p.layout)}</select></label>`)}
<noscript><p class="act publish"><button class="btn go">Save</button></p></noscript></form>
${told}${section('Hidden authors', hidden('author', p.authors))}${section('Hidden commenters', hidden('commenter', p.commenters))}${!me && html`<p class="quiet">Saved in a cookie in this browser. <a href="/sign-in?next=/account/preferences">Sign in</a> to save to an account.</p>`}` });
});
const shown = (seen: number, all: number, line: string): Html => html`<b>${num(seen)}</b> of ${num(all)} mods shown${line && ` for ${line}`}.`;

async function keep(c: Ctx, p: Prefs): Promise<void> {
  const me = c.get('me'), s = c.get('s');
  if (me) await savePrefs(s, me, p); else setCookie(c, 'prefs', toCookie(p), { path: '/', httpOnly: true, sameSite: 'Lax', secure: s.config.origin.startsWith('https:'), maxAge: 400 * 86400 });
}
account.post('/account/preferences', async (c) => {
  const f = await c.req.formData(), { db } = c.get('s'), had = c.get('prefs'); let hide = 0n, warn = 0n;
  for (const r of [...RULES, CLOSED, ...SEXUAL_RULES]) {
    const v = String(f.get(r.key) ?? ''); if (!CHOICES.some(([k]) => k === v)) throw new Refused(`${r.title} has no answer.`);
    if (v === '2') hide |= r.bit; else if (v === '1') warn |= r.bit;
  }
  const line = field(f, 'line', 10), tags = (await db.all('select name from tags where name = any ($1::text[])', [f.getAll('tag').map(String).slice(0, 200)])).map((r) => r.name as string);
  const p: Prefs = { ...had, hide, warn, line: /^\d{1,3}\.\d{1,3}$/.test(line) ? line : '', tags, hideObsolete: f.get('hide_obsolete') === '1', view: f.get('view') === 'grid' ? 'grid' : 'list', layout: f.get('layout') === 'plain' ? 'plain' : 'original', theme: themeOf(f.get('theme')) };
  await keep(c, p);
  if (!c.req.header('accept')?.includes('json')) return c.redirect('/account/preferences', 303);
  const [all, seen] = await Promise.all([count(db, { ...emptyQuery(), all: '1' }, p), count(db, emptyQuery(), p)]);
  return c.json({ ok: true, shown: String(await shown(seen, all, p.line)) });
});
/** One choice made on some other page: the game version at the top, list or grid, hiding somebody. */
account.post('/preferences/set', async (c) => {
  const f = await c.req.formData(), p = { ...c.get('prefs') }, flip = (l: number[], id: number) => (l.includes(id) ? l.filter((x) => x !== id) : [...l, id]), id = (k: string) => { const n = Number(f.get(k)); if (!Number.isSafeInteger(n) || n < 1) throw new Refused('User not found.', 404); return n; };
  if (f.has('line')) p.line = /^\d{1,3}\.\d{1,3}$/.test(field(f, 'line', 10)) ? field(f, 'line', 10) : '';
  if (f.has('view')) p.view = f.get('view') === 'grid' ? 'grid' : 'list';
  if (f.has('theme')) p.theme = themeOf(f.get('theme'));
  if (f.has('layout')) p.layout = f.get('layout') === 'plain' ? 'plain' : 'original';
  if (f.has('author')) p.authors = flip(p.authors, id('author')); if (f.has('commenter')) p.commenters = flip(p.commenters, id('commenter'));
  await keep(c, p);
  return c.redirect(inside(field(f, 'next', 2001)), 303);
});
