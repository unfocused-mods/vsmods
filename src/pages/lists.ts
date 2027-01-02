// The public lists: the front page, every list, advanced search, an author's page and comparing.
import { nowNamed } from '../auth/names.ts';
import { Hono } from 'hono';
import { AI_PARTS, AI_PLACES, AI_TICKS, contentOf, METHODS, SOURCES, type AiPart } from '../catalogue/ai.ts';
import { categories, type Categories } from '../catalogue/categories.ts';
import { cardsById, count, list, tallies, whereOf, type Card } from '../catalogue/list.ts';
import { emptyQuery, every, filtersOn, linesOf, readQuery, settle, SIDES, SORTS, SPANS, ticked, TICKS, title, usual, usualLine, words, writeQuery, type Query, type Tick } from '../catalogue/query.ts';
import { Refused, type App, type Ctx } from '../http.ts';
import { kept } from '../lib/kept.ts';
import { whereIs } from '../moddb.ts';
import { browse, LISTED, page, viewOf } from './layout.ts';
import { ago, aiSummary, art, attr, byline, chip, day, downloads, face, heading, html, imageUrl, link, many, modUrl, num, option, outLink, rows, thumb, tick, tiles, uploaded, viewSwitch, userUrl, works, type Html, type Part, type View } from './parts.ts';
import { pollBanner } from './polls.ts';
import { setupBanner } from './setup.ts';

const PAGE = 60;
/** All mods are one list, and its order says what it is. These addresses are from before that. */
const RATED = '/mods?sort=rate&min=400&max=12000&updated=200', MOVED: Record<string, string> = { '/popular': '/mods', '/trending': '/mods?sort=trending', '/new': '/mods?sort=new', '/updated': '/mods?sort=updated', '/follow-rate': RATED };
export const lists = new Hono<App>();
/** The name of a list leads to it, and so does "View all". */
const listed = (t: string, href: string, note: Part = ''): Html => heading(link(href, t), link(href, 'View all'), note);

lists.get('/', async (c) => {
  const s = c.get('s'), { db } = s, prefs = c.get('prefs'), any = emptyQuery(), used = new Set<number>();
  const take = (l: Card[], n: number) => { const out = l.filter((m) => !used.has(m.id)).slice(0, n); out.forEach((m) => used.add(m.id)); return out; };
  const [v, up, fresh, changed, most, liked, sum] = await Promise.all([viewOf(c),
    list(db, any, prefs, { sort: 'trending', limit: 40, total: false }), list(db, any, prefs, { sort: 'new', limit: 60, total: false }), list(db, any, prefs, { sort: 'updated', limit: 60, total: false }), list(db, any, prefs, { sort: 'downloads', limit: 80 }),
    list(db, { ...any, min: '400', max: '12000', updated: '200' }, prefs, { sort: 'rate', limit: 40, total: false }),
    kept(s, `week:${prefs.line}:${prefs.hide}`, 60, async () => (await db.one<{ whole: number; born: number; changed: number }>(`select count(*) filter (where $1 = '' or game_lines @> array[$1::text])::int as whole, count(*) filter (where ok and published_at > now() - interval '7 days')::int as born, count(*) filter (where ok and updated_at > now() - interval '7 days')::int as changed
      from (select *, ($1 = '' or game_lines @> array[$1::text]) and labels & $2::bigint = 0 as ok from projects where status = 'published') p`, [prefs.line, String(prefs.hide)]))!)]);
  const rise = take(up.cards, 8), added = take(fresh.cards, 4), updated = take(changed.cards, 4), top = take(most.cards, 40), rate = take(liked.cards, 4);
  const guide = setupBanner(c), ask = pollBanner(c);
  return page(c, { v, about: { text: 'Mods for Vintage Story.', path: '/', image: ICON }, main: html`<h1 class="said">vsmods</h1>${(ask || guide) && html`<div class="banners">${guide}${ask}</div>`}<nav class="places" aria-label="Mods">${[...LISTED, ['#categories', 'Categories']].map(([u, t]) => html`<a class="btn" href="${u}">${t}</a>`)}</nav>${listed('Trending', '/mods?sort=trending')}${rise.length > 0 ? tiles(v, rise, 2) : html`<p class="quiet">No mods.</p>`}
${added.length > 0 && html`${listed('New', '/mods?sort=new', `${num(sum.born)} this week`)}${tiles(v, added, 1, (m) => ago(m.published_at))}`}
${updated.length > 0 && html`${listed('Recently updated', '/mods?sort=updated', `${num(sum.changed)} this week`)}${tiles(v, updated, 1, (m) => ago(m.updated_at))}`}
${top.length > 0 && html`${listed('Most downloaded', '/mods')}<ol class="rank" data-rows="4" data-least="6">${top.map((m, i) => html`<li><a href="${modUrl(m)}"><i>${i + 1}</i>${thumb(v, m)}<span><b>${m.name}</b><small>${downloads(m.downloads)}</small></span></a></li>`)}</ol>`}
${rate.length > 0 && html`${listed('Highest follow rate', RATED, '400 to 12,000 downloads')}${tiles(v, rate, 1)}`}
<div id="categories">${heading('Categories')}</div><div class="cats">${v.cats.top.map((x) => html`<a class="cat" href="/categories/${x.id}"><span class="ph art">${art(v, x.art, x.title)}</span><b>${x.title}</b><small>${num(v.counts.get(x.id) ?? 0)}</small></a>`)}</div>
<p class="quiet">${many(most.total, 'mod')}${prefs.line && ` for ${prefs.line}`}. ${sum.whole > most.total && html`${num(sum.whole - most.total)} hidden by <a href="/account/preferences">Preferences</a>.`}</p>` });
});

lists.get('/mods', (c) => listing(c, '/mods'));
for (const [from, to] of Object.entries(MOVED)) lists.get(from, (c) => { const u = new URL(to, c.req.url), asked = new URL(c.req.url).searchParams; for (const k of new Set(asked.keys())) { u.searchParams.delete(k); for (const x of asked.getAll(k)) u.searchParams.append(k, x); } return c.redirect(u.pathname + u.search, 301); });
lists.get('/categories/:id', async (c) => { if (!(await categories(c.get('s'))).get(c.req.param('id'))) throw new Refused('Category not found.', 404); return listing(c, `/categories/${c.req.param('id')}`, { cat: c.req.param('id') }); });
lists.get('/users/:handle', async (c) => {
  // From an imported comment: whoever wrote it may have no account here.
  const to = c.req.query('moddb') ? await whereIs(c.get('s'), c.req.query('moddb')!) : null; if (to) return c.redirect(to, 302);
  const u = await c.get('s').db.one('select user_id, handle::text, display_name, avatar, bio, website, deleted_at is not null and closure is not null as closed from users u where handle = $1 and (deleted_at is null or closure is not null or exists (select 1 from projects p where p.owner_id = u.user_id and p.status = \'published\'))', [c.req.param('handle')]);
  if (!u) { const now = await nowNamed(c.get('s').db, c.req.param('handle')); if (now) return c.redirect(userUrl(now.handle) + new URL(c.req.url).search, 302); throw new Refused('User not found.', 404); } if (u.closed) { u.bio = ''; u.website = ''; }
  return listing(c, userUrl(u.handle), { by: u.handle, person: u });
});

const ICON = { url: '/icon.png', width: 192, height: 192 };
async function listing(c: Ctx, path: string, o: { cat?: string; by?: string; person?: Record<string, any> } = {}): Promise<Response> {
  const s = c.get('s'), { db } = s, prefs = c.get('prefs'), asked = new URL(c.req.url).searchParams, q = settle(readQuery(asked), prefs), from = (Math.max(1, Math.min(500, Number(asked.get('page')) || 1)) - 1) * PAGE;
  const ask: Query = { ...q, cat: o.cat ? [o.cat] : q.cat, by: o.by ? [o.by] : q.by }, sort = q.sort || (q.q ? '' : 'downloads');
  const url = (change: Partial<Query>, more = '') => { const s = writeQuery({ ...q, ...change }); return `${path}${s}${more && (s ? '&' : '?') + more}`; }, text = words(q.q).plain.join(' ');
  // Everything that does not wait for the results. The counts are for the same conditions: only where nothing was found and similar spellings were, they are asked for again.
  const [v, r, tally, people, mine] = await Promise.all([viewOf(c), list(db, ask, prefs, { sort, limit: PAGE, offset: from }), asked.has('items') ? null : tallies(s, whereOf(ask, prefs).where),
    !o.by && !o.cat && text.length > 1 && !asked.has('items') ? db.all(`select handle::text, display_name from users u where (display_name ilike $1 or handle::text ilike $1) and exists (select 1 from projects p where p.owner_id = u.user_id and p.status = 'published') order by length(display_name) limit 4`, [`%${text.replace(/[\\%_]/g, '\\$&')}%`]) : [],
    o.person ? db.one("select (select array_agg(p.project_id) from project_members m join projects p using (project_id) where m.user_id = $1 and m.accepted_at is not null and p.status = 'published') as helps, count(*)::int as n, coalesce(sum(downloads), 0)::bigint as dl from projects where owner_id = $1 and status = 'published'", [o.person.user_id]) : undefined]), { cats } = v;
  if (asked.has('items')) return c.html(v.prefs.view === 'grid' ? tiles(v, r.cards, 0, undefined, 'items') : rows(v, r.cards, { head: false, tagUrl: (t) => toggleTag(q, t, url), on: q.tag }));
  const cat = o.cat ? cats.get(o.cat)! : undefined, top = cat && cats.get(cat.parent ?? cat.id)!, parts = top ? cats.parts(top.id) : [], on = filtersOn(q, cats.title);
  const [t, partCounts, elsewhere] = await Promise.all([
    r.loose ? tallies(s, r.where) : tally!, parts.length ? tallies(s, whereOf({ ...ask, cat: [top!.id] }, prefs).where) : null, !r.total && linesOf(q, prefs.line).length ? count(db, { ...ask, v: ['any'] }, prefs) : 0]);
  const helps = o.person && !asked.size && mine!.helps ? (await cardsById(db, mine!.helps.slice(0, 60))).filter((m) => !(m.labels & prefs.hide)) : [];
  const name = o.person ? o.person.display_name : cat ? cat.title : q.q || (q.sort ? title(SORTS, q.sort) : 'All mods'), tagRow = t.tags.filter(([x, n]) => !q.tag.includes(x) && n < r.total).slice(0, 24), shown = from + r.cards.length;
  // The order says which list this is, and the box at the top what was searched for. Only a category and a person have a name of their own to show.
  const main = html`${o.person ? html`<div class="person">${face(v, o.person.display_name, o.person.avatar)}<h1 class="${name.length > 22 ? 'long' : ''}">${name}</h1></div>` : cat ? html`<div class="crumb at"><a href="/mods">All mods</a> / ${top && cat !== top && html`<a href="/categories/${top.id}">${top.title}</a> / `}<h1>${name}</h1></div>` : html`<h1 class="said">${name}</h1>`}
${o.person && html`<p class="intro tally"><span>${many(mine!.n, 'mod')}</span>${downloads(mine!.dl)}${o.person.website && html`<span>${outLink(o.person.website)}</span>`}<button class="link" form="set-view" name="author" value="${o.person.user_id}">${v.prefs.authors.includes(Number(o.person.user_id)) ? 'Unhide author' : 'Hide author'}</button>${!o.person.closed && Number(o.person.user_id) !== Number(c.get('me')?.user_id) && html`<a class="link" href="/report?user=${o.person.handle}" rel="nofollow">Report</a>`}${v.staff && html`<a class="link" href="/moderation/user/${o.person.user_id}">Moderate</a>`}</p>${o.person.closed && html`<p class="intro"><span class="hl">Account closed.</span></p>`}${o.person.bio && html`<p class="intro">${o.person.bio}</p>`}`}
${parts.length > 1 && html`<nav class="shelves" aria-label="In ${top!.title}">${parts.map((x) => html`<a href="/categories/${x.id}${writeQuery(q)}" ${attr('aria-current="page"', x.id === o.cat)}><span class="ph art">${art(v, x.art, x.title)}</span><span><b>${x.title}</b><small>${num(partCounts!.categories.get(x.id) ?? 0)}</small></span></a>`)}</nav>`}
${people.length > 0 && html`<p class="also">${people.map((a) => html`<a class="pill" href="${userUrl(a.handle)}">Author: ${a.display_name}</a>`)}</p>`}
<div class="tools"><button class="btn" type="button" data-panel="filters">Filters${on.length > 0 && html`<i class="n">${on.length}</i>`}</button><label>Sort <select form="filters" name="sort" data-usual="${q.q ? '' : 'downloads'}" data-send aria-label="Sort">${q.q && option('', 'Relevance', q.sort)}${SORTS.map(([k, x]) => option(k, x, sort))}</select></label>
${viewSwitch(v)}${v.prefs.view === 'list' && html`<button class="btn" type="button" id="picking" aria-pressed="false">Compare</button>`}<span class="count">${many(r.total, 'mod')}</span>${(on.length > 0 || q.q) && (v.signedIn ? html`<form method="post" action="/account/searches"><input type="hidden" name="path" value="${url({})}"><button class="link">Save search</button></form>` : '')}</div>
${on.length > 0 && html`<p class="limits">${on.map((f) => html`<a class="lim" href="${path}${writeQuery(f.without)}" title="Remove">${f.text}<span aria-hidden="true">×</span></a>`)}<a class="link" href="${path}${writeQuery({ ...emptyQuery(), q: q.q })}">Clear all</a></p>`}
${tagRow.length > 1 && html`<div class="tagline">${tagRow.map(([x, n]) => html`<a class="tag" href="${toggleTag(q, x, url)}">${x} <small>${num(n)}</small></a>`)}<button class="tag all" type="button" data-panel="filters">All tags</button></div>`}
${r.loose && html`<p class="intro">Including similar spellings.</p>`}
${!r.total ? html`<div class="none"><p><b>No mods found.</b></p>${elsewhere > 0 && html`<p>${many(elsewhere, 'mod')} for other game versions. <a class="btn" href="${url({ v: ['any'] })}">Show</a></p>`}${on.length > 0 && html`<p><a href="${path}${writeQuery({ ...emptyQuery(), q: q.q })}">Clear filters</a></p>`}</div>`
    : v.prefs.view === 'grid' ? tiles(v, r.cards, 0, undefined, 'items') : rows(v, r.cards, { sort, sortUrl: (k) => url({ sort: k }), tagUrl: (x) => toggleTag(q, x, url), on: q.tag })}
${r.total > shown ? html`<p class="all"><a class="btn" id="more" href="${url({}, `page=${from / PAGE + 2}`)}">Show ${Math.min(PAGE, r.total - shown)} more</a> <span>${num(shown)} of ${num(r.total)}</span></p>` : ''}${helps.length > 0 && html`${heading('On the team of')}${tiles(v, helps)}`}`;
  const side = html`<div class="seg" role="group" aria-label="Sidebar"><button type="button" data-panel="browse" aria-pressed="true">Browse</button><button type="button" data-panel="filters" aria-pressed="false">Filters${on.length > 0 && html`<i class="n">${on.length}</i>`}</button></div><div data-shows="browse">${browse(v, path + (path === '/mods' && q.sort ? `?sort=${q.sort}` : ''))}</div><div data-shows="filters" hidden>${filters(v, q, cats, t, r.total, path, on.length > 0, url)}</div>`;
  return page(c, { v, title: name, main, side, q: path === '/mods' ? q.q : '', index: !asked.size, about: { path: path + (q.sort && path === '/mods' ? `?sort=${q.sort}` : ''), text: o.person ? `${many(mine!.n, 'mod')} for Vintage Story. ${o.person.bio}` : `${many(r.total, 'mod')} for Vintage Story${cat ? `: ${top && top !== cat ? `${top.title}, ` : ''}${cat.title}` : ''}.`, image: o.person && uploaded(o.person.avatar) ? { url: imageUrl(o.person.avatar) } : ICON } });
}
const toggleTag = (q: Query, t: string, url: (c: Partial<Query>) => string) => url({ tag: q.tag.includes(t) ? q.tag.filter((x) => x !== t) : [...q.tag, t], notag: q.notag.filter((x) => x !== t) });

// A number typed on the advanced page may not be among the choices here. It is listed, or changing something else would lose it.
const pick = (name: string, options: readonly (readonly [string, string, ...unknown[]])[], q: string, first = 'Any', label = name, say = (v: string) => v): Html => html`<select name="${name}" id="f-${name}" aria-label="${label}">${option('', first, q)}${options.map(([k, t]) => option(k, t, q))}${q && !options.some(([k]) => k === q) && option(q, say(q), q)}</select>`;

/** A list to tick. What is ticked is shown. It starts as the preferences have it. */
function ticks(v: View, q: Query, k: Tick, n?: Map<string, number>): Html {
  const on = ticked(q, k, v.prefs), { title: name, options } = TICKS[k];
  return html`<div class="ticks" data-ticks="${k}" data-usual="${usual(k, v.prefs, q.all).join()}">${options.map(([x, t]) => html`<div>${tick(k, x, t, on.includes(x), n && (on.includes(x) || q[k] === null) ? n.get(x) ?? 0 : undefined)}${options.length > 2 && html`<button type="button" class="only" id="only-${k}-${x}" data-only aria-label="${name}: only ${t}">Only</button>`}</div>`)}</div>`;
}
const isUsualAi = (q: Query) => AI_PARTS.every((k) => q[k] === null);
/** Every part of a mod against every way of making it: the same rows as on the preferences page. */
function aiBox(v: View, q: Query, open: boolean): Html {
  const rules = AI_PARTS.some((k) => usual(k, v.prefs, q.all).length < every(k).length), now = AI_PARTS.map((k) => ticked(q, k, v.prefs)), state = rules && isUsualAi(q) ? 'usual' : now.every((l) => l.join() === 'none') ? 'none' : now.every((l, i) => l.length === every(AI_PARTS[i]!).length) ? 'any' : '';
  const cell = (k: AiPart, x: string) => { const o = AI_TICKS[k].options.find(([y]) => y === x); return html`<td>${o && html`<label><input type="checkbox" name="${k}" value="${x}" id="t-${k}-${x}" aria-label="${AI_TICKS[k].title}: ${o[1]}" ${attr('checked', ticked(q, k, v.prefs).includes(x))}></label>`}</td>`; };
  const master = (x: string, t: string, words: Part = '') => html`<label class="${words ? 'tick' : ''}"><input type="checkbox" id="all-${x}" data-column="${x}" ${!words && html`aria-label="All: ${t}"`} ${attr('checked', AI_PLACES.every((k) => !every(k).includes(x) || ticked(q, k, v.prefs).includes(x)))}>${words && html`<span>${words}</span>`}</label>`;
  const table = html`<table><thead><tr><td></td>${METHODS.map(([, t]) => html`<th scope="col">${t}</th>`)}</tr></thead><tbody>${open && html`<tr class="all"><th scope="row">All</th><td></td>${METHODS.slice(1).map(([x, t]) => html`<td>${master(x, t)}</td>`)}</tr>`}
${AI_PLACES.map((k) => html`<tr data-ticks="${k}" data-usual="${usual(k, v.prefs, q.all).join()}"><th scope="row">${AI_TICKS[k].title}</th>${METHODS.map(([x]) => cell(k, x))}</tr>`)}</tbody></table>`;
  // In the narrow column the two ticks for everything at once come first, and the table is behind them.
  const uneven = METHODS.slice(1).some(([x]) => new Set(AI_PLACES.filter((k) => every(k).includes(x)).map((k) => ticked(q, k, v.prefs).includes(x))).size > 1) || AI_PLACES.some((k) => !ticked(q, k, v.prefs).includes('none'));
  return html`<div class="ai" data-ai><div class="seg" role="group" aria-label="AI usage">${([...(rules ? [['usual', 'Preferences']] : []), ['any', 'Any'], ['none', 'No AI']] as [string, string][]).map(([x, t]) => html`<button type="button" id="ai-${x}" data-preset="${x}" aria-pressed="${String(x === state)}">${t}</button>`)}</div>
<div class="parts"><div><h3>Code</h3>${ticks(v, q, 'code')}</div><div data-table><h3>Assets and text</h3>${open ? table : html`<div class="masters">${METHODS.slice(1).map(([x, t]) => master(x, t, t))}</div><details id="ai-parts" ${attr('open', uneven)}><summary>By part</summary>${table}</details>`}</div></div></div>`;
}
/** What is in force but has no field in this form goes along unseen. */
const carried = (q: Query, keys: readonly Tick[]): Part => keys.map((k) => q[k] && html`<input type="hidden" name="${k}" value="${q[k].join() || '-'}">`);
const versionChips = (v: View, q: Query): Html => { const on = linesOf(q, v.prefs.line); return html`<div class="chips" data-versions data-usual="${usualLine(v.prefs)}">${v.lines.map((l) => chip('v', l, l, on.includes(l)))}${chip('v', 'any', 'Any', !on.length)}</div>`; };
const categoryOptions = (cats: Categories, now: string): Html => html`${option('', 'All', now)}${cats.sections.map(([t, l]) => html`<optgroup label="${t}">${l.map((x) => html`${option(x.id, x.title, now)}${cats.parts(x.id).map((p) => option(p.id, `\u2003${p.title}`, now))}`)}</optgroup>`)}`;
const AMOUNTS = [['100', '100+'], ['1000', '1,000+'], ['10000', '10,000+'], ['100000', '100,000+']] as const;

function filters(v: View, q: Query, cats: Categories, t: Awaited<ReturnType<typeof tallies>>, total: number, path: string, any: boolean, url: (c: Partial<Query>) => string): Html {
  const box = (name: string, inner: Part) => html`<fieldset><legend>${name}</legend>${inner}</fieldset>`, n = new Map(t.tags), shown = [...new Set([...q.tag, ...q.notag, ...t.tags.map(([x]) => x)])], here = path.startsWith('/categories/') ? path.slice(12) : q.cat[0] ?? '';
  const off = (x: string) => url({ notag: q.notag.includes(x) ? q.notag.filter((y) => y !== x) : [...q.notag, x], tag: q.tag.filter((y) => y !== x) });
  return html`<form class="filters" id="filters" action="${path.startsWith('/categories/') ? '/mods' : path}" data-live><p class="sum"><b>${many(total, 'mod')}</b>${any && html`<a href="${path}${writeQuery({ ...emptyQuery(), q: q.q })}">Clear all</a>`}</p>
<input type="hidden" name="q" value="${q.q}">${(['tag', 'notag', 'by', 'noby'] as const).flatMap((k) => q[k].map((x) => html`<input type="hidden" name="${k}" value="${x}">`))}${(['not', 'in', 'any', 'allv', 'max', 'followers', 'comments', 'stale', 'before', 'after', 'hidden', 'all'] as const).map((k) => q[k] && html`<input type="hidden" name="${k}" value="${q[k]}">`)}${carried(q, ['kind', 'licence'])}
${box('Category', q.cat.length > 1 && here === q.cat[0] ? q.cat.map((x) => tick('cat', x, cats.title(x), true)) : html`<select name="cat" id="f-cat" aria-label="Category">${categoryOptions(cats, here)}</select>`)}
${box('Game version', versionChips(v, q))}${box('AI usage', aiBox(v, q, false))}
${box('Side', ticks(v, q, 'side', t.sides))}${box('Source', ticks(v, q, 'source'))}${box('Sexual content', ticks(v, q, 'sexual'))}${box('Status', ticks(v, q, 'status'))}
${box('Tags', html`<input id="f-tag" type="search" placeholder="Search tags" autocomplete="off" aria-label="Search tags"><ul class="tags">${shown.map((x, i) => { const state = q.tag.includes(x) ? 'on' : q.notag.includes(x) ? 'off' : i > 11 ? 'more' : '', say = `${state === 'off' ? 'Unhide' : 'Hide'} ${x}`; return html`<li class="${state}"><a href="${toggleTag(q, x, url)}">${x}</a><small>${state === 'off' ? '' : num(n.get(x) ?? 0)}</small><a class="no" href="${off(x)}" title="${say}" aria-label="${say}">${state === 'off' ? '+' : '×'}</a></li>`; })}</ul>${shown.length > 12 && html`<button type="button" class="link" data-moretags>All ${shown.length} tags</button>`}`)}
${box('Updated', pick('updated', SPANS, q.updated, 'Any time', 'Updated', (x) => `Last ${num(Number(x))} days`))}${box('Downloads', pick('min', AMOUNTS, q.min, 'Any', 'Downloads', (x) => `${num(Number(x))}+`))}${box('Image', tick('image', '1', 'Has image', !!q.image))}
<noscript><p><button class="btn go">Apply</button></p></noscript><p><a class="btn" href="/search${writeQuery({ ...q, cat: here ? [here] : [] })}">Advanced search</a></p></form>`;
}

lists.get('/search', async (c) => {
  const s = c.get('s'), prefs = c.get('prefs'), q = settle(readQuery(new URL(c.req.url).searchParams), prefs), [v, t, found] = await Promise.all([viewOf(c), tallies(s, whereOf(emptyQuery(), prefs).where), list(s.db, q, prefs, { limit: 12 })]), { cats } = v, n = cats.sum(t.categories), on = filtersOn(q, cats.title).length + (q.q ? 1 : 0);
  const box = (name: string, inner: Part, cls = '') => html`<fieldset class="${cls}"><legend>${name}</legend>${inner}</fieldset>`, line = (t2: string, inner: Part) => html`<label class="line"><span>${t2}</span>${inner}</label>`, amount = (k: 'min' | 'max' | 'followers' | 'comments', t2: string) => line(t2, html`<input type="number" min="1" name="${k}" value="${q[k]}" inputmode="numeric">`);
  const namesOf = (k: 'tag' | 'notag' | 'by' | 'noby') => q[k].map((x) => html`<label class="lim"><input type="checkbox" name="${k}" value="${x}" checked hidden>${k.startsWith('no') && 'Not '}${x}<span aria-hidden="true">×</span></label>`);
  return page(c, { v, title: 'Advanced search', index: !on, main: html`<h1>Advanced search</h1><form id="advanced" class="adv" action="/mods">
${box('Text', html`${line('Contains', html`<input name="q" value="${q.q}" placeholder='lantern or "exact phrase"'>`)}${line('Does not contain', html`<input name="not" value="${q.not}">`)}${line('Search in', pick('in', [['name', 'Name'], ['summary', 'Summary'], ['author', 'Author']], q.in, 'All fields'))}`)}
${box('Author', html`<div class="add"><input placeholder="Author" aria-label="Author" autocomplete="off" data-adds="by"><button type="button" class="btn" data-add="by">Require</button><button type="button" class="btn" data-add="noby">Hide</button></div><div class="picked">${namesOf('by')}${namesOf('noby')}</div>`)}
${box('Tags', html`<div class="add"><input list="l-tags" placeholder="Tag" aria-label="Tag" autocomplete="off" data-adds="tag"><button type="button" class="btn" data-add="tag">Require</button><button type="button" class="btn" data-add="notag">Hide</button></div><datalist id="l-tags">${t.tags.map(([x]) => html`<option value="${x}">`)}</datalist><div class="picked">${namesOf('tag')}${namesOf('notag')}</div><p class="often">${t.tags.filter(([x]) => !q.tag.includes(x) && !q.notag.includes(x)).slice(0, 18).map(([x]) => html`<button type="button" class="tag" data-add="tag" data-value="${x}">${x}</button>`)}</p>${tick('any', '1', 'Match any tag', !!q.any)}`)}
${box('Game version', html`${versionChips(v, q)}${tick('allv', '1', 'Match all selected versions', !!q.allv)}`)}
${box('Side', ticks(v, q, 'side'))}
${box('Type', ticks(v, q, 'kind'))}
${box('AI usage', aiBox(v, q, true), 'full')}
${box('Source', ticks(v, q, 'source'))}
${box('Licence', ticks(v, q, 'licence'))}
${box('Sexual content', ticks(v, q, 'sexual'))}
${box('Category', html`<label class="tick any"><input type="checkbox" id="any-cat" data-any="cat" ${attr('checked', !q.cat.length)}><span>Any category</span></label>${cats.sections.map(([s, l]) => html`<div><h4>${s}</h4>${l.map((x) => html`<div class="branch">${tick('cat', x.id, x.title, q.cat.includes(x.id), n.get(x.id) ?? 0)}${cats.parts(x.id).length > 1 && html`<details ${attr('open', cats.parts(x.id).some((p) => q.cat.includes(p.id)))}><summary>Subcategories</summary>${cats.parts(x.id).map((p) => tick('cat', p.id, p.title, q.cat.includes(p.id), n.get(p.id) ?? 0))}</details>`}</div>`)}</div>`)}`, 'full cols4')}
${box('Popularity', html`${amount('min', 'Min downloads')}${amount('max', 'Max downloads')}${amount('followers', 'Min followers')}${amount('comments', 'Min comments')}`)}
${box('Dates', html`${line('Updated', pick('updated', SPANS, q.updated, 'Any time'))}${line('Not updated', pick('stale', [['183', 'Last 6 months'], ['365', 'Last year'], ['730', 'Last 2 years']], q.stale))}${line('Published after', html`<input type="date" name="after" value="${q.after}">`)}${line('Published before', html`<input type="date" name="before" value="${q.before}">`)}`)}
${box('Other', html`<h3>Status</h3>${ticks(v, q, 'status')}<h3>Image</h3>${tick('image', '1', 'Has image', !!q.image)}${(v.prefs.authors.length > 0 || v.prefs.tags.length > 0 || q.hidden) && html`<h3><a href="/account/preferences">Preferences</a></h3>${tick('hidden', '1', 'Show hidden authors and tags', !!q.hidden)}`}${q.all && html`<input type="hidden" name="all" value="1">`}`)}
<div class="live full" id="live" aria-live="polite"><b>${many(found.total, 'mod')}</b><button class="btn go">Show results</button>${on > 0 && html`<a href="/search">Reset</a>`}</div></form><div id="sample">${found.total ? tiles(v, found.cards, 1) : html`<p class="quiet">No mods found.</p>`}</div>` });
});

lists.get('/compare', async (c) => {
  const { db } = c.get('s'), v = await viewOf(c), slugs = [...new Set(new URL(c.req.url).searchParams.getAll('m'))].slice(0, 4), ids = await db.all("select project_id, slug::text, source_access::text, source_url, licence_spdx from projects where slug = any ($1::citext[]) and status in ('published', 'unlisted', 'archived')", [slugs]);
  const ms = (await cardsById(db, ids.map((r) => Number(r.project_id)))).sort((a, b) => slugs.indexOf(a.slug) - slugs.indexOf(b.slug)), of = (m: Card) => ids.find((r) => r.slug === m.slug)!, r = (t: string, f: (m: Card) => Part) => html`<tr><th scope="row">${t}</th>${ms.map((m) => html`<td>${f(m)}</td>`)}</tr>`;
  if (!ms.length) return page(c, { v, title: 'Compare', main: html`<h1>Compare</h1><div class="empty"><p>No mods selected.</p></div>` });
  return page(c, { v, title: 'Compare', index: false, main: html`<h1>Compare</h1><div class="wide"><table class="beside of${ms.length}"><thead><tr><td></td>${ms.map((m) => html`<th><a href="${modUrl(m)}">${thumb(v, m)}<b>${m.name}</b></a><a href="/compare?${ms.filter((x) => x !== m).map((x) => `m=${x.slug}`).join('&')}">Remove</a></th>`)}</tr></thead><tbody>
${r('Summary', (m) => m.summary)}${r('AI usage', (m) => aiSummary(m.labels))}${r('Sexual content', (m) => contentOf(m.labels).join(', ') || 'None')}${r('Source', (m) => title(SOURCES, of(m).source_access ?? ''))}${r('Game versions', (m) => works(m.lines, v.lines))}${r('Side', (m) => title(SIDES, m.side ?? ''))}${r('Downloads', (m) => num(m.downloads))}${r('Followers', (m) => num(m.follows))}${r('Comments', (m) => num(m.comments))}${r('Updated', (m) => ago(m.updated_at))}${r('Published', (m) => day(m.published_at))}${r('Author', (m) => byline(v, m))}${r('Tags', (m) => m.tags.join(', '))}</tbody></table></div>` });
});

