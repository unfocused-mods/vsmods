// One mod: what it is, its files, its AI usage and what people say about it.
import { Hono } from 'hono';
import { getCookie, setCookie } from 'hono/cookie';
import { CODE, contentOf, PROGRAMS, licenceName, METHODS, PROVIDERS, QUESTIONS, SOURCES } from '../catalogue/ai.ts';
import { categories } from '../catalogue/categories.ts';
import { cardsById, list } from '../catalogue/list.ts';
import { disclosureOf, findProject, pickRelease, releasesOf, type Disclosure, type Project, type Release } from '../catalogue/project.ts';
import { emptyQuery, SIDES, title } from '../catalogue/query.ts';
import { limit, Refused, signedIn, type App, type Ctx } from '../http.ts';
import { hex, toBase64url } from '../lib/bytes.ts';
import { descriptionHtml, safeMarkdown } from '../lib/markdown.ts';
import { isFinished, parseVersion } from '../lib/version.ts';
import { commentsTab } from './comments.ts';
import { page, viewOf } from './layout.ts';
import { ago, aiSummary, attr, byline, bytes, concealed, day, facts, followButton, heading, html, imageUrl, link, modUrl, num, outLink, raw, thumb, tiles, userUrl, versions, warned, type Html, type Part, type View } from './parts.ts';

const TABS = [['', 'Description'], ['changelog', 'Changelog'], ['versions', 'Versions'], ['comments', 'Comments'], ['ai', 'AI usage']] as const;
export const mod = new Hono<App>();

export async function projectAt(c: Ctx): Promise<Project> {
  const slug = c.req.param('slug')!, p = await findProject(c.get('s').db, slug, c.get('me'));
  if (!p) throw new Refused('Mod not found.', 404);
  if ('moved' in p) throw new Moved(new URL(c.req.url).pathname.replace(`/mods/${slug}`, `/mods/${p.moved}`));
  return p;
}
export class Moved extends Error { readonly to: string; constructor(to: string) { super(to); this.to = to; } }

mod.post('/follow', async (c) => {
  const me = signedIn(c), { db } = c.get('s'), id = Number((await c.req.formData()).get('project'));
  await limit(c, 'follow', 200, 3600);
  const on = await db.tx(async (t) => {
    const p = Number.isSafeInteger(id) && await t.one("select project_id from projects where project_id = $1 and status in ('published', 'unlisted', 'archived') for update", [id]);
    if (!p) throw new Refused('Mod not found.', 404);
    const gone = await t.one('delete from follows where user_id = $1 and project_id = $2 returning 1', [me.user_id, id]);
    if (!gone) await t.one('insert into follows (user_id, project_id) values ($1, $2)', [me.user_id, id]);
    await t.one('update projects set follows = (select count(*) from follows f where f.project_id = $1) where project_id = $1', [id]);
    return !gone;
  });
  if (c.req.header('accept')?.includes('json')) return c.json({ on });
  return c.redirect(safeBack(c), 303);
});
const safeBack = (c: Ctx): string => { const r = c.req.header('referer'), o = c.get('s').config.origin; return r?.startsWith(`${o}/`) ? r.slice(o.length) : '/'; };

mod.get('/mods/:slug/download', async (c) => {
  const p = await projectAt(c), { release } = pickRelease(await releasesOf(c.get('s').db, p.id), c.get('prefs').line);
  if (!release?.file_id) throw new Refused('No file to download.', 404);
  return c.redirect(`/download/${release.file_id}/${encodeURIComponent(release.file_name!)}`);
});

mod.get('/mods/:slug/:tab?', async (c) => {
  const tab = c.req.param('tab') ?? '';
  if (!TABS.some(([k]) => k === tab)) throw new Refused('Page not found.', 404);
  const { db, config } = c.get('s'), [p, v] = await Promise.all([projectAt(c), viewOf(c)]), cats = await categories(db), cat = cats.get(p.category_id), top = cat?.parent ? cats.get(cat.parent) : undefined;
  if (concealed(v.prefs, p.labels) && !p.role) {  // asked not to see this, or to be told first
    const seen = (getCookie(c, 'shown') ?? '').split('.').filter((x) => /^\d+$/.test(x)), me = String(p.id);
    if (c.req.query('show') === '1') { setCookie(c, 'shown', [...new Set([...seen, me])].slice(-60).join('.'), { path: '/mods', httpOnly: true, sameSite: 'Lax', secure: config.origin.startsWith('https:') }); return c.redirect(modUrl(p, tab)); }
    if (!seen.includes(me)) return page(c, { v, title: p.name, index: false, main: html`<h1 class="${p.name.length > 26 ? 'long' : ''}">${p.name}</h1><div class="empty"><p><span class="hl">${contentOf(p.labels).join(', ')}</span></p><p class="apart"><a class="btn go" href="?show=1" rel="nofollow">Show mod</a><a href="/account/preferences">Preferences</a></p></div>` });
  }
  const releases = await releasesOf(db, p.id, !!p.role), up = releases.filter((r) => r.state === (p.status === 'draft' ? 'held' : 'public')), { release, fits } = pickRelease(up, v.prefs.line), any = emptyQuery();
  const [pictures, needs, needed, more, near, d, inner] = await Promise.all([
    db.all("select object_key, caption from project_images where project_id = $1 and role <> 'icon' order by role = 'card' desc, position", [p.id]),
    release ? db.all("select d.identifier, d.min_version, d.kind::text, m.project_id, p.slug::text, p.name from release_dependencies d left join mod_ids m on m.identifier = d.identifier left join projects p on p.project_id = m.project_id and p.status in ('published', 'unlisted', 'archived') where d.release_id = $1 and d.identifier <> 'game' order by d.identifier", [release.release_id]) : [],
    p.ids.length ? db.all("select distinct p.project_id from release_dependencies d join projects p on p.current_release = d.release_id where d.identifier = any ($1::text[]) and p.status = 'published' limit 12", [p.ids]).then((r) => cardsById(db, r.map((x) => Number(x.project_id)), 'p.downloads desc')) : [],
    list(db, { ...any, by: [p.handle], all: '1' }, v.prefs, { limit: 13 }), p.category_id ? list(db, { ...any, cat: [p.category_id] }, v.prefs, { sort: 'trending', limit: 60 }) : null,
    release ? disclosureOf(db, release.release_id) : null, tab === 'comments' ? commentsTab(c, v, p) : null]);
  const similar = (near?.cards ?? []).filter((m) => m.id !== p.id && m.owner_id !== p.owner_id).map((m) => [m.tags.filter((t) => p.tags.includes(t)).length * 2 + Math.log10(m.downloads + 1), m] as const).sort((a, b) => b[0] - a[0]).slice(0, 12).map((x) => x[1]), others = more.cards.filter((m) => m.id !== p.id).slice(0, 12);
  const listed = (m: { labels: bigint }) => !(m.labels & v.prefs.hide);
  const body = tab === 'changelog' ? changelog(up) : tab === 'versions' ? versionList(releases, release) : tab === 'comments' ? inner : tab === 'ai' ? aiTable(d, release, p, config.sample && !release?.published_by && !d?.changed_at) : description(p, v);
  return page(c, { v, title: p.name, index: p.status === 'published' && !tab, scripts: ['/mod.js'], main: html`<article class="mod" id="mod">${cat && html`<p class="crumb">${top && html`${link(`/categories/${top.id}`, top.title)} / `}${link(`/categories/${cat.id}`, cat.title)}</p>`}<h1 class="${p.name.length > 26 ? 'long' : ''}">${p.name}</h1><p class="say1">${p.summary}</p>
${p.status !== 'published' && html`<p><span class="hl">${p.status === 'locked' ? 'Locked by a moderator' : p.status === 'draft' ? 'Private. Unfinished.' : p.status[0]!.toUpperCase() + p.status.slice(1)}</span></p>`}${p.obsolete && html`<p><span class="hl">Obsolete${p.obsolete_note && `: ${p.obsolete_note}`}</span></p>`}
<div class="two"><div id="show">${gallery(v, p, pictures)}</div><aside class="order" id="order">${order(v, p, release, fits, up, needs)}</aside>
<nav class="tabs" id="tabs" aria-label="About this mod">${TABS.map(([k, t]) => html`<a href="${modUrl(p, k)}${k && '#tabs'}" ${attr('aria-current="page"', k === tab)}>${t}${k === 'versions' ? html` <small>${num(up.length)}</small>` : k === 'comments' ? html` <small>${num(p.comments)}</small>` : ''}</a>`)}</nav><div id="body">${body}</div></div>
${needed.some(listed) && html`${heading('Required by')}${tiles(v, needed.filter(listed), 1)}`}${others.length > 0 && html`${heading(`More by ${p.author}`, link(userUrl(p.handle), 'View all'))}${tiles(v, others, 1)}`}${similar.length > 0 && html`${heading('Similar mods', link(`/categories/${p.category_id}`, 'View all'))}${tiles(v, similar, 1)}`}</article>` });
});

function gallery(v: View, p: Project, pictures: Record<string, any>[]): Html {
  const video = p.video_url && youtube(p.video_url);
  if (!pictures.length && !video) return html`<div class="view">${thumb(v, p)}</div>`;
  const items = [...pictures.map((x, i) => html`<a href="${imageUrl(x.object_key)}" aria-label="Image ${i + 1}" data-caption="${x.caption}"><img src="${imageUrl(x.object_key)}" alt="" loading="lazy" referrerpolicy="no-referrer"></a>`), ...(video ? [html`<a class="vid" href="https://www.youtube.com/watch?v=${video}" data-film="${video}">Video</a>`] : [])];
  return html`<div class="view" id="view">${pictures.length ? html`<a class="ph" href="${imageUrl(pictures[0]!.object_key)}" target="_blank"><img src="${imageUrl(pictures[0]!.object_key)}" alt="${pictures[0]!.caption || p.name}" referrerpolicy="no-referrer"></a>` : thumb(v, p)}</div>${items.length > 1 && html`<div class="strip" id="strip">${items}</div>`}`;
}
export function youtube(url: string): string | null {
  if (!URL.canParse(url)) return null;
  const u = new URL(url), host = u.hostname.replace(/^(www|m)\./, ''), id = host === 'youtu.be' ? u.pathname.slice(1) : host === 'youtube.com' || host === 'youtube-nocookie.com' ? u.searchParams.get('v') ?? /\/(?:embed|shorts|live)\/([\w-]+)/.exec(u.pathname)?.[1] : null;
  return id && /^[\w-]{6,20}$/.test(id) ? id : null;
}
const madeFor = (r: Release): string => (r.games.length > 3 ? `${r.games[0]} to ${r.games.at(-1)}` : r.games.join(', ') || 'Not specified');

/** The game needs the version said: without one it asks for nothing in particular. A pre-release is only given to those who name it. */
const serverCommand = (id: string, r: Release): string => { const key = parseVersion(r.version); return `/moddb install ${id}${key && isFinished(key) ? '' : `@${r.version}`} ${r.games.at(-1)}`; };
function order(v: View, p: Project, r: Release | undefined, fits: boolean, up: Release[], needs: Record<string, any>[]): Html {
  const draft = p.status === 'draft', missing = html`<span class="hl">Missing</span>`, newest = up[0], line = v.prefs.line, need = (kind: string) => needs.filter((x) => x.kind === kind).map((x, i) => html`${i > 0 && ', '}${x.slug ? link(`/mods/${x.slug}`, x.name) : x.identifier}${x.min_version && ` ${x.min_version}+`}`), required = need('required'), clash = need('incompatible'), w = warned(v, p.labels);
  return html`${w && html`<p class="warns">${w}</p>`}${p.role && html`<p class="two-btn">${draft ? html`<a class="btn" href="/account/mods/${p.slug}/finish">Finish</a>` : html`<a class="btn" href="/account/mods/${p.slug}">Edit</a><a class="btn" href="/account/mods/${p.slug}/release">New version</a>`}</p>`}
${r?.file_id ? html`<a class="btn big" href="/download/${r.file_id}/${r.file_name}" rel="nofollow">Download ${r.version}</a>` : html`<p>No releases.</p>`}${line && r && !fits && html`<p class="note"><span class="hl">No release for ${line}.</span> Showing the latest.</p>`}${newest && r && newest !== r && html`<p class="note">Latest: ${newest.version}, for ${madeFor(newest)}.</p>`}
${!draft && html`<p class="two-btn">${followButton(v, p, true)}</p>`}
${facts([['Author', byline(v, p)], ['AI usage', draft ? missing : html`<a href="${modUrl(p, 'ai')}#tabs">${aiSummary(p.labels)}</a>`], ['Sexual content', draft ? missing : contentOf(p.labels).join(', ') || 'None'], ['Source', !p.source_access && draft ? missing : p.source_access === 'public' ? outLink(p.source_url) : title(SOURCES, p.source_access ?? '')], ['Licence', !p.licence_spdx && draft ? missing : licenceName(p.licence_spdx)], r?.programs.length ? [PROGRAMS.title, html`<ul class="files">${r.programs.map((f) => html`<li><code>${f}</code></li>`)}</ul>${r.program_reason || missing}`] : null, r && ['Game version', madeFor(r)], draft ? null : ['All releases', versions(v, p.lines)], p.side ? ['Side', title(SIDES, p.side)] : null, required.length ? ['Requires', required] : null, clash.length ? ['Incompatible', clash] : null,
    ['Updated', ago(p.updated_at)], p.published_at ? ['Published', day(p.published_at)] : null, r?.size_bytes ? ['Size', bytes(r.size_bytes)] : null, ['Downloads', num(p.downloads)], ['Followers', num(p.follows)], ['Issues', outLink(p.issues_url)], ['Wiki', outLink(p.wiki_url)], ['Website', outLink(p.website_url)], ['Donate', outLink(p.donate_url)]])}
<p class="tagset">${p.tags.map((t) => html`<a class="tag" href="/mods?tag=${encodeURIComponent(t)}">${t}</a>`)}</p>${!draft && p.ids.length > 0 && r?.file_id && r.games.length > 0 && html`<p class="cmd">Server command<code>${serverCommand(p.ids[0]!, r)}</code></p>`}<nav class="toc" id="toc"></nav>`;
}
function description(p: Project, v: View): Part {
  if (!p.body.trim()) return html`<p class="quiet">No description.</p>`;
  const own = v.prefs.layout === 'original', data = JSON.stringify({ html: descriptionHtml(p.body, p.body_format), layout: v.prefs.layout, name: p.name }).replace(/</g, '\\u003c').replace(/\u2028|\u2029/g, ' ');
  return html`<div class="how"><span class="seg" role="group" aria-label="Description layout"><button form="set-view" name="layout" value="original" aria-pressed="${String(own)}">Original</button><button form="set-view" name="layout" value="plain" aria-pressed="${String(!own)}">Plain</button></span></div>
<div id="copy" class="copy"><p class="plain">${p.body_text}</p></div><script type="application/json" id="source">${raw(data)}</script>`;
}
export const written = (text: string): Html => html`<div class="copy"><div>${raw(safeMarkdown(text))}</div></div>`;
function changelog(up: Release[]): Part {
  const l = up.filter((r) => r.changelog_md.trim()); if (!l.length) return html`<p class="quiet">No changelog.</p>`;
  return l.map((r) => html`<section class="log"><p><b>${r.version}</b>${ago(r.public_at)}<br>For ${madeFor(r)}</p>${written(r.changelog_md)}</section>`);
}
function versionList(all: Release[], now: Release | undefined): Part {
  if (!all.length) return html`<p class="quiet">No releases.</p>`;
  const state = (r: Release) => (r.state === 'public' || r.state === 'held' ? '' : html`<br><span class="hl">${r.state[0]!.toUpperCase() + r.state.slice(1)}${r.retraction && `: ${r.retraction}`}</span>`);
  return html`<table class="fold"><thead><tr><th>Version</th><th>Game version</th><th class="r">Size</th><th class="r">Downloads</th><th>Published</th><th></th></tr></thead><tbody>${all.map((r) => html`<tr><td><b class="${r === now ? 'hl' : ''}">${r.version}</b>${state(r)}${r.programs.length > 0 && html`<br><small>${PROGRAMS.title}</small>`}</td><td>${madeFor(r)}</td><td class="r">${r.size_bytes ? bytes(r.size_bytes) : ''}</td><td class="r" data-n="${r.downloads === 1 ? 'download' : 'downloads'}">${num(r.downloads)}</td><td>${ago(r.public_at)}</td><td class="acts">${r.file_id && ['public', 'retracted', 'held'].includes(r.state) && html`<a class="btn" href="/download/${r.file_id}/${r.file_name}" rel="nofollow">Download</a>`}</td></tr>
<tr class="proof"><td colspan="6">${r.sha256 && html`<details><summary>Checksum and signature</summary><dl><dt>SHA-256</dt><dd><code>${hex(r.sha256)}</code></dd>${r.signature && html`<dt>Ed25519</dt><dd><code>${toBase64url(r.signature)}</code></dd>`}</dl></details>`}</td></tr>`)}</tbody></table>`;
}
function aiTable(d: Disclosure | null, r: Release | undefined, p: Project, sample: boolean): Html {
  if (!d || !r) return html`<p class="quiet">${p.status === 'draft' ? 'Missing.' : 'No releases.'}</p>`;
  const line = (t: string, v: string) => html`<tr><td>${t}</td><td>${v === 'No AI' ? v : html`<b>${v}</b>`}</td></tr>`, who = d.providers.map((x) => (x === 'other' ? d.provider_other : title(PROVIDERS, x)));
  return html`${sample && html`<p><span class="hl">Sample data. Not declared by ${p.author}.</span></p>`}${d.correction && html`<p><span class="hl">Corrected by a moderator: ${d.correction}</span></p>`}<table class="uses"><tbody>${line('Code', title(CODE, d.code))}${QUESTIONS.map((q) => line(q.title, (d.answers.get(`${q.category}:${q.place}`) ?? []).map((m) => title(METHODS, m)).join(', ')))}${who.length > 0 && html`<tr><td>AI providers</td><td>${who.join(', ')}</td></tr>`}</tbody></table>${d.notes && html`<p>${d.notes}</p>`}<p class="quiet">Version ${r.version}. Declared ${day(d.declared_at)}.${d.changed_at && ` Changed ${day(d.changed_at)}.`}</p>`;
}
