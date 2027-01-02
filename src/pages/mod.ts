// One mod: what it is, its files, its AI usage and what people say about it.
import { Hono } from 'hono';
import { getCookie, setCookie } from 'hono/cookie';
import { CODE, contentOf, PROGRAMS, licenceName, METHODS, PROVIDERS, QUESTIONS, SOURCES } from '../catalogue/ai.ts';
import { beside } from '../catalogue/list.ts';
import { disclosureOf, findProject, pickRelease, releasesOf, type Disclosure, type Project, type Release } from '../catalogue/project.ts';
import { SIDES, title } from '../catalogue/query.ts';
import { follow, ring } from '../talk.ts';
import { FILMS, limit, Refused, signedIn, type App, type Ctx } from '../http.ts';
import { hex, toBase64url } from '../lib/bytes.ts';
import type { Built } from '../auth/access.ts';
import { fitting } from '../lib/fit.ts';
import { descriptionHtml, safeMarkdown } from '../lib/markdown.ts';
import { isFinished, parseVersion } from '../lib/version.ts';
import { commentsPart, newsOf, talkOf } from './comments.ts';
import { page, viewOf, type About } from './layout.ts';
import { ago, aiSummary, attr, byline, bytes, concealed, day, facts, followButton, heading, html, imageUrl, link, modUrl, num, outLink, raw, ringButton, thumb, tiles, userUrl, versions, warned, works, type Html, type Part, type View } from './parts.ts';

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
  const me = signedIn(c), s = c.get('s'), f = await c.req.formData(), id = Number(f.get('project') ?? f.get('ring')), bell = f.has('ring'), on = bell ? await ring(s, me, id) : await follow(s, me, id); if (on === undefined) throw new Refused('You do not follow this mod.', 404);
  return c.req.header('accept')?.includes('json') ? c.json({ on }) : c.redirect(safeBack(c), 303);
});
const safeBack = (c: Ctx): string => { const r = c.req.header('referer'), o = c.get('s').config.origin; return r?.startsWith(`${o}/`) ? r.slice(o.length) : '/'; };

mod.get('/mods/:slug/download', async (c) => {
  const p = await projectAt(c), { release } = pickRelease(await releasesOf(c.get('s').db, p.id), c.get('prefs').line);
  if (!release?.file_id) throw new Refused('No file to download.', 404);
  return c.redirect(`/download/${release.file_id}/${encodeURIComponent(release.file_name!)}`);
});

mod.get('/mods/:slug/:tab?', async (c) => {
  const tab = c.req.param('tab') ?? '', slug = c.req.param('slug');
  if (!TABS.some(([k]) => k === tab)) throw new Refused('Page not found.', 404);
  const s = c.get('s'), { db, config } = s, prefs = c.get('prefs');
  if (c.req.query('part') === 'comments') {  // the list alone, when it was sorted, filtered or added to
    const [p, v, talk] = await Promise.all([projectAt(c), viewOf(c), talkOf(c, slug)]); c.header('vary', 'Cookie, Authorization');
    return c.html(html`<section id="comments" data-n="${p.comments}">${commentsPart(c, v, p, talk, await newsOf(c, p, talk))}</section>`);
  }
  // All of it is asked for by the address, at once. Nothing of a mod that this reader may not see gets any further.
  const waiting = Promise.all([releasesOf(db, slug, true), db.all("select i.object_key, i.small, i.caption, i.width, i.height, i.hidden from project_images i join projects p using (project_id) where p.slug = $1 and i.role <> 'icon' order by i.role = 'card' desc, i.position", [slug]), beside(db, slug, prefs), talkOf(c, slug)]); waiting.catch(() => {});
  const [p, v] = await Promise.all([projectAt(c), viewOf(c)]), cat = v.cats.get(p.category_id), top = cat?.parent ? v.cats.get(cat.parent) : undefined;
  if (concealed(v.prefs, p.labels) && !p.role) {  // asked not to see this, or to be told first
    const seen = (getCookie(c, 'shown') ?? '').split('.').filter((x) => /^\d+$/.test(x)), me = String(p.id);
    if (c.req.query('show') === '1') { setCookie(c, 'shown', [...new Set([...seen, me])].slice(-60).join('.'), { path: '/mods', httpOnly: true, sameSite: 'Lax', secure: config.origin.startsWith('https:') }); return c.redirect(modUrl(p, tab)); }
    if (!seen.includes(me)) return page(c, { v, title: p.name, index: false, about: { text: `${contentOf(p.labels).join(', ')}.`, path: modUrl(p) }, main: html`<h1 class="${p.name.length > 26 ? 'long' : ''}">${p.name}</h1><div class="empty"><p><span class="hl">${contentOf(p.labels).join(', ')}</span></p><p class="apart"><a class="btn go" href="?show=1" rel="nofollow">Show mod</a><a href="/account/preferences">Preferences</a></p></div>` });
  }
  const [all, pictures, { needed, others, similar }, talk] = await waiting, releases = all.filter((r) => p.role || ['public', 'retracted', 'blocked'].includes(r.state)), up = releases.filter((r) => r.state === (p.status === 'draft' ? 'held' : 'public')), { release, fits } = pickRelease(up, prefs.line);
  const [needs, d] = release ? await Promise.all([
    db.all("select coalesce(d.spelled, d.identifier) as identifier, d.min_version, d.kind::text, m.project_id, p.slug::text, p.name from release_dependencies d left join mod_ids m on m.identifier = d.identifier left join projects p on p.project_id = m.project_id and p.status in ('published', 'unlisted', 'archived') where d.release_id = $1 and d.identifier <> 'game' order by d.identifier", [release.release_id]),
    disclosureOf(db, release.release_id)]) : [[], null], news = await newsOf(c, p, talk);
  // Every tab is in the page, so that pressing one shows it at once (mod.js). Comments are below the description too.
  const part = (on: string[], inner: Part, more: Part = '') => html`<section data-on="${on.join(' ')}" ${more} ${attr('hidden', !on.includes(tab || 'description'))}>${inner}</section>`;
  return page(c, { v, title: p.name, index: p.status === 'published' && !tab, about: aboutMod(v, p, pictures[0]), scripts: ['/mod.js'], needs: ['/clean.js', '/site.js'], main: html`<article class="mod" id="mod">${cat && html`<p class="crumb">${top && html`${link(`/categories/${top.id}`, top.title)} / `}${link(`/categories/${cat.id}`, cat.title)}</p>`}<h1 class="${p.name.length > 26 ? 'long' : ''}">${p.name}</h1><p class="say1">${p.summary}</p>
${p.status !== 'published' && html`<p><span class="hl">${p.status === 'locked' ? `Locked by a moderator${p.lock_reason ? `: ${p.lock_reason}` : ''}` : p.status === 'draft' ? 'Private. Unfinished.' : p.status[0]!.toUpperCase() + p.status.slice(1)}</span></p>`}${p.obsolete && html`<p><span class="hl">Obsolete${p.obsolete_note && `: ${p.obsolete_note}`}</span></p>`}
<div class="two"><div id="show">${gallery(v, p, pictures)}</div><aside class="order" id="order">${order(v, p, release, fits, up, needs)}</aside>
<nav class="tabs" id="tabs" aria-label="About this mod">${TABS.map(([k, t]) => html`<a href="${modUrl(p, k)}${k && '#tabs'}" data-tab="${k || 'description'}" ${attr('aria-current="page"', k === tab)}>${t}${k === 'versions' ? html` <small>${num(up.length)}</small>` : k === 'comments' ? html` <small id="talked">${num(p.comments)}</small>` : ''}</a>`)}</nav>
<div id="body" data-tab="${tab || 'description'}">${part(['description'], description(p, v))}${part(['changelog'], changelog(up))}${part(['versions'], versionList(p, releases, release))}${part(['ai'], aiTable(d, release, p, config.sample && !release?.published_by && !d?.changed_at))}${part(['description', 'comments'], commentsPart(c, v, p, talk, news), raw('id="comments"'))}</div></div>
${needed.length > 0 && html`${heading('Required by')}${tiles(v, needed, 1)}`}${others.length > 0 && html`${heading(`More by ${p.author}`, link(userUrl(p.handle), 'View all'))}${tiles(v, others, 1)}`}${similar.length > 0 && html`${heading('Similar mods', link(`/categories/${p.category_id}`, 'View all'))}${tiles(v, similar, 1)}`}${news.rows.length > 0 && html`<form class="seen at-once" method="post" action="/account/notifications/read">${news.rows.map((r) => html`<input type="hidden" name="row" value="${r.id} ${r.until}">`)}</form>`}</article>` });
});

function aboutMod(v: View, p: Project, picture: Record<string, any> | undefined): About {
  return { text: `${p.summary.replace(/[^.!?)]$/, '$&.')} By ${p.author}.${p.lines.length > 0 ? ` For ${works(p.lines, v.lines)}.` : ''}`, path: modUrl(p), image: picture && { url: imageUrl(picture.object_key), width: picture.width, height: picture.height } };
}

/** The picture of a video comes from YouTube by way of this site, so that YouTube hears of nobody before they press play. */
mod.get('/film/:id{[A-Za-z0-9_-]{6,20}\\.jpg}', async (c) => {
  const id = c.req.param('id').slice(0, -4); await limit(c, 'film', FILMS, 60);
  for (const size of ['hq720', 'hqdefault']) {
    const r = await c.get('s').fetch(`https://i.ytimg.com/vi/${id}/${size}.jpg`, { signal: AbortSignal.timeout(8000) }).catch(() => null);
    if (r?.ok && r.body && r.headers.get('content-type') === 'image/jpeg') return c.body(r.body, 200, { 'content-type': 'image/jpeg', 'cache-control': 'public, max-age=604800' });
  }
  return c.body(null, 404, { 'cache-control': 'public, max-age=3600' });
});

/** The first picture, and the others to choose from. mod.js adds what is needed to go through them. */
function gallery(v: View, p: Project, pictures: Record<string, any>[]): Html {
  const video = p.video_url && youtube(p.video_url);
  if (!pictures.length && !video) return html`<div class="view">${thumb(v, p)}</div>`;
  // A thumbnail that is only for lists is shown here where there is nothing else.
  const among = pictures.filter((x) => !x.hidden); if (among.length || video) pictures = among;
  const first = pictures[0], items = [...pictures.map((x, i) => html`<a href="${imageUrl(x.object_key)}" target="_blank" aria-label="Image ${i + 1}" data-caption="${x.caption}"><img src="${imageUrl(x.small ?? x.object_key)}" alt="" loading="lazy" decoding="async" referrerpolicy="no-referrer"></a>`), ...(video ? [html`<a class="vid" href="https://www.youtube.com/watch?v=${video}" target="_blank" rel="noopener noreferrer" data-film="${video}" aria-label="Video"><img src="/film/${video}.jpg" alt="" loading="lazy"></a>`] : [])];
  return html`<div id="gallery" role="group" aria-label="Images"><div class="view" id="view">${first ? html`<a class="ph" href="${imageUrl(first.object_key)}" target="_blank"><img src="${imageUrl(first.object_key)}" alt="${first.caption || p.name}" fetchpriority="high" referrerpolicy="no-referrer"></a>` : html`<a class="film" href="https://www.youtube.com/watch?v=${video}" target="_blank" rel="noopener noreferrer" data-film="${video}"><img src="/film/${video}.jpg" alt=""><span>Play video</span></a>`}</div><div class="strip" id="strip" ${attr('hidden', items.length < 2)}>${items}</div></div>`;
}
export function youtube(url: string): string | null {
  if (!URL.canParse(url)) return null;
  const u = new URL(url), host = u.hostname.replace(/^(www|m)\./, ''), id = host === 'youtu.be' ? u.pathname.slice(1) : host === 'youtube.com' || host === 'youtube-nocookie.com' ? u.searchParams.get('v') ?? /\/(?:embed|shorts|live)\/([\w-]+)/.exec(u.pathname)?.[1] : null;
  return id && /^[\w-]{6,20}$/.test(id) ? id : null;
}
const madeFor = (r: Release): string => (r.games.length > 3 ? `${r.games[0]} to ${r.games.at(-1)}` : r.games.join(', ') || 'Not specified');

/** The game needs the version said: without one it asks for nothing in particular. A pre-release is only given to those who name it. */
const serverCommand = (id: string, r: Release): string => { const key = parseVersion(r.version); return `/moddb install ${id}${key && isFinished(key) ? '' : `@${r.version}`} ${r.games.at(-1)}`; };
/** Opens the game, which asks the address in its settings for the file. Only for what it would find there. */
const oneClick = (p: Project, r: Release, more: Part = ''): Part => ['published', 'unlisted', 'archived'].includes(p.status) && r.state === 'public' && !!r.identifier && html`<a class="btn one-click" href="vintagestorymodinstall://${r.identifier}@${r.version}" rel="nofollow">1-click install</a>${more}`;
function order(v: View, p: Project, r: Release | undefined, fits: boolean, up: Release[], needs: Record<string, any>[]): Html {
  const draft = p.status === 'draft', missing = html`<span class="hl">Missing</span>`, newest = up[0], line = v.prefs.line, need = (kind: string) => needs.filter((x) => x.kind === kind).map((x, i) => html`${i > 0 && ', '}${x.slug ? link(`/mods/${x.slug}`, x.name) : x.identifier}${x.min_version && ` ${x.min_version}+`}`), required = need('required'), clash = need('incompatible'), w = warned(v, p.labels);
  return html`${w && html`<p class="warns">${w}</p>`}${p.role && html`<p class="two-btn">${draft ? html`<a class="btn" href="/account/mods/${p.slug}/finish">Finish</a>` : p.role === 'contributor' ? html`<a class="btn" href="/account/mods/${p.slug}/team">Team</a>` : html`<a class="btn" href="/account/mods/${p.slug}">Edit</a><a class="btn" href="/account/mods/${p.slug}/release">New version</a>`}</p>`}
${r?.file_id ? html`<a class="btn big" href="/download/${r.file_id}/${r.file_name}" rel="nofollow">Download ${r.version}</a>${oneClick(p, r, html`<small class="one-click">First time: <a href="/setup">set up the game</a></small>`)}` : html`<p>No releases.</p>`}${line && r && !fits && html`<p class="note"><span class="hl">No release for ${line}.</span> Showing the latest.</p>`}${newest && r && newest !== r && html`<p class="note">Latest: ${newest.version}, for ${madeFor(newest)}.</p>`}
${!draft && html`<p class="two-btn">${followButton(v, p, true)}${ringButton(v, p)}</p>`}
${facts([['Author', byline(v, p)], p.team.length > 0 && ['Team', html`<span class="team">${p.team.map((m) => byline(v, m))}</span>`], ['AI usage', draft ? missing : html`<a href="${modUrl(p, 'ai')}#tabs" data-tab="ai">${aiSummary(p.labels)}</a>`], ['Sexual content', draft ? missing : contentOf(p.labels).join(', ') || 'None'], ['Source', !p.source_access && draft ? missing : p.source_access === 'public' ? outLink(p.source_url) : title(SOURCES, p.source_access ?? '')], ['Licence', !p.licence_spdx && draft ? missing : licenceName(p.licence_spdx)], r?.programs.length ? [PROGRAMS.title, html`<ul class="files">${r.programs.map((f) => html`<li><code>${f}</code></li>`)}</ul>${r.program_reason || missing}`] : null, r && ['Game version', madeFor(r)], draft ? null : ['All releases', versions(v, p.lines)], p.side ? ['Side', title(SIDES, p.side)] : null, required.length ? ['Requires', required] : null, clash.length ? ['Incompatible', clash] : null,
    ['Updated', ago(p.updated_at)], p.published_at ? ['Published', day(p.published_at)] : null, r?.size_bytes ? ['Size', html`${bytes(r.size_bytes)}${r.there && html`<small class="of">File on the Mod DB</small>`}`] : null, ['Downloads', html`${num(p.downloads)}${p.moddb_downloads > 0 && html`<small class="of">${num(p.moddb_downloads)} from the Mod DB</small>`}`], ['Followers', num(p.follows)], ['Issues', outLink(p.issues_url)], ['Wiki', outLink(p.wiki_url)], ['Website', outLink(p.website_url)], ['Donate', outLink(p.donate_url)]])}
<p class="tagset">${p.tags.map((t) => html`<a class="tag" href="/mods?tag=${encodeURIComponent(t)}">${t}</a>`)}</p>${!draft && p.ids.length > 0 && r?.file_id && r.games.length > 0 && html`<p class="cmd">Server command<code>${serverCommand(p.ids[0]!, r)}</code></p>`}${!draft && html`<p class="cmd apart">${!p.role && html`<a href="/report?mod=${p.slug}" rel="nofollow">Report</a>`}${v.staff && html` <a href="/moderation/project/${p.id}">Moderate</a>`}</p>`}<nav class="toc" id="toc"></nav>`;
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
  const told = fitting(l, (r) => r.changelog_md, 300_000);
  return l.map((r) => html`<section class="log"><p><b>${r.version}</b>${ago(r.public_at)}<br>For ${madeFor(r)}</p>${told.has(r) ? written(r.changelog_md) : html`<p class="quiet">Too long to show here.</p>`}</section>`);
}
const fromGitHub = (b: Built): Html => { const at = `https://github.com/${b.repository}`; return html`Published from GitHub: <a href="${at}" rel="noopener nofollow">${b.repository}</a>, <a href="${at}/commit/${b.commit}" rel="noopener nofollow">commit ${b.commit.slice(0, 7)}</a>${b.run && html`, <a href="${b.run}" rel="noopener nofollow">log</a>`}`; };
function versionList(p: Project, all: Release[], now: Release | undefined): Part {
  if (!all.length) return html`<p class="quiet">No releases.</p>`;
  const state = (r: Release) => (r.state === 'public' || r.state === 'held' ? '' : html`<br><span class="hl">${r.state[0]!.toUpperCase() + r.state.slice(1)}${r.retraction && `: ${r.retraction}`}</span>`);
  return html`<table class="fold"><thead><tr><th>Version</th><th>Game version</th><th class="r">Size</th><th class="r">Downloads</th><th>Published</th><th></th></tr></thead><tbody>${all.map((r) => html`<tr><td><b class="${r === now ? 'hl' : ''}">${r.version}</b>${state(r)}${r.programs.length > 0 && html`<br><small>${PROGRAMS.title}</small>`}</td><td>${madeFor(r)}</td><td class="r">${r.size_bytes ? bytes(r.size_bytes) : ''}</td><td class="r"><span data-n="${r.downloads === 1 ? 'download' : 'downloads'}">${num(r.downloads)}</span>${r.moddb_downloads > 0 && html`<small class="of">${num(r.moddb_downloads)} from the Mod DB</small>`}</td><td>${ago(r.public_at)}</td><td class="acts">${r.file_id && ['public', 'retracted', 'held'].includes(r.state) && html`<a class="btn" href="/download/${r.file_id}/${r.file_name}" rel="nofollow">Download</a>${oneClick(p, r)}`}</td></tr>
<tr class="proof"><td colspan="6">${r.built?.public && html`<p>${fromGitHub(r.built)}</p>`}${r.there && html`<p>The file is on the Mod DB.</p>`}${r.sha256 && html`<details><summary>Checksum and signature</summary><dl><dt>SHA-256</dt><dd><code>${hex(r.sha256)}</code></dd>${r.signature && html`<dt>Ed25519</dt><dd><code>${toBase64url(r.signature)}</code></dd>`}</dl></details>`}</td></tr>`)}</tbody></table>`;
}
function aiTable(d: Disclosure | null, r: Release | undefined, p: Project, sample: boolean): Html {
  if (!d || !r) return html`<p class="quiet">${p.status === 'draft' ? 'Missing.' : 'No releases.'}</p>`;
  const line = (t: string, v: string) => html`<tr><td>${t}</td><td>${v === 'No AI' ? v : html`<b>${v}</b>`}</td></tr>`, who = d.providers.map((x) => (x === 'other' ? d.provider_other : title(PROVIDERS, x)));
  return html`${sample && html`<p><span class="hl">Sample data. Not declared by ${p.author}.</span></p>`}${p.source_correction && html`<p><span class="hl">Source and licence corrected by a moderator: ${p.source_correction}</span></p>`}${d.correction && html`<p><span class="hl">Corrected by a moderator: ${d.correction}</span></p>`}<table class="uses"><tbody>${line('Code', title(CODE, d.code))}${QUESTIONS.map((q) => line(q.title, (d.answers.get(`${q.category}:${q.place}`) ?? []).map((m) => title(METHODS, m)).join(', ')))}${who.length > 0 && html`<tr><td>AI providers</td><td>${who.join(', ')}</td></tr>`}</tbody></table>${d.notes && html`<p>${d.notes}</p>`}<p class="quiet">Version ${r.version}. Declared ${day(d.declared_at)}.${d.changed_at && ` Changed ${day(d.changed_at)}.`}</p>`;
}
