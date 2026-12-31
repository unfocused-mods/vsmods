// Bringing mods over from the official Mod DB: proving which account there is yours, choosing, and watching the copy.
import { Hono } from 'hono';
import { confirmed, limit, Refused, signedIn, type App, type Ctx } from '../http.ts';
import { bioCode, copyAgain, holdersOf, link, linkedTo, modsOf, readMod, startImport, whoHas, type Person, type TheirMod } from '../moddb.ts';
import { officialUrl, readDeclaration, readDetails } from '../publish/publish.ts';
import { accountNav, page, viewOf } from './layout.ts';
import { declaration, detailBoxes, finish, isConfirmed, mine, needsKey, sourceBox } from './publishing.ts';
import { chip, day, html, many, modUrl, num, outLink as out, section, things, titled, type Html } from './parts.ts';

export const importing = new Hono<App>();
const NAME = /^[A-Za-z0-9_-]{2,32}$/;

/** How to show that an account there is yours. Several people there can have one name, so each profile is linked. */
export const bioSteps = (c: Ctx, people: Person[], code: string): Html => { const at = c.get('s').config.official; return html`<ol class="steps"><li>Open ${people.map((p, i) => html`${i > 0 && ' or '}${out(`${at}/edit/profile/${p.hash}`, `the profile of ${p.name}`)}`)} on the Mod DB.</li>
<li>Put this code on the first line of the Bio:<p class="cmd"><code>${code}</code></p></li><li>Select Save changes there.</li></ol>`; };
export const BIO_NOTE = 'The code can be removed afterwards. Never add a code that somebody else sent you.';

importing.get('/account/import', async (c) => {
  const me = c.get('me'); if (!me) return c.redirect('/sign-in?next=/account/import');
  const s = c.get('s'), v = await viewOf(c), side = accountNav(c, v), linked = await linkedTo(s, me.user_id), show = (main: Html) => page(c, { v, title: 'Import', index: false, side, main: html`<h1>Import from the Mod DB</h1>${main}` });
  if (!linked) {
    const name = (c.req.query('name') ?? '').trim(); if (name) await limit(c, 'moddb', 60, 600);
    const people = NAME.test(name) ? await holdersOf(s, name) : [], ask = html`<form class="add"><input name="name" aria-label="Mod DB username" placeholder="Mod DB username" value="${name || me.handle}" required minlength="2" maxlength="32" autocomplete="off"><button class="btn${name ? '' : ' go'}">${name ? 'Change' : 'Continue'}</button></form>`;
    return show(html`${section('Mod DB account', html`${ask}${name && (people === 'unknown' ? html`<p>The Mod DB did not answer. Try again later.</p>` : !people.length && html`<p><span class="hl">No Mod DB account is named ${name}.</span></p>`)}`, 'Proves that the mods are yours.')}
${people !== 'unknown' && people.length > 0 && section('Verify', html`${bioSteps(c, people, await bioCode(s, me.user_id, name))}<form method="post" action="/account/import/verify"><input type="hidden" name="name" value="${name}"><p><button class="btn go">Verify</button></p></form>`, BIO_NOTE)}`);
  }
  const mods = linked.number === null ? null : await modsOf(s, linked.number), here = new Map((await s.db.all('select p.official_id, p.slug::text, (select count(*)::int from releases r where r.project_id = p.project_id) as versions from projects p where p.official_id = any ($1::int[]) and p.owner_id = $2', [(mods ?? []).map((m) => m.id), me.user_id])).map((r) => [Number(r.official_id), r]));
  const item = (m: TheirMod) => { const p = here.get(m.id); return { title: out(officialUrl(s, m.asset), m.name), note: html`${many(m.downloads, 'download')} there. Updated ${day(m.updated)}.${p && html` <a href="/account/mods/${p.slug}">Imported</a>, ${many(p.versions, 'version')}.`}`, action: m.type === 'mod' ? html`<a class="btn" href="/account/import/${m.id}">${p ? 'More versions' : 'Import'}</a>` : html`<span class="quiet">Not a mod</span>` }; };
  return show(html`${section('Mod DB account', html`<p><b>${out(`${s.config.official}/show/user/${linked.hash}`, linked.name)}</b> <span class="hl">Verified</span></p><form method="post" action="/account/import/unlink"><button class="link">Unlink</button></form>`)}
${section('Mods', mods === null ? html`<p>The Mod DB did not answer. Try again later.</p>` : mods.length ? things(mods.map(item)) : html`<p>None.</p>`, `The mods that ${linked.name} owns there. A mod you only help with is imported by its owner.`)}`);
});
importing.post('/account/import/verify', async (c) => {
  const me = signedIn(c), s = c.get('s'), name = String((await c.req.formData()).get('name') ?? '').trim(); await limit(c, 'moddb', 60, 600);
  const people = NAME.test(name) ? await holdersOf(s, name) : []; if (people === 'unknown') throw new Refused('The Mod DB did not answer. Try again later.', 409);
  const found = await whoHas(s, people, await bioCode(s, me.user_id, name)); if (!found) throw new Refused(`The code is not in the Bio of ${name}. Save the profile on the Mod DB, then verify again.`);
  await link(s, s.db, me.user_id, found); return c.redirect('/account/import', 303);
});
importing.post('/account/import/unlink', async (c) => { const me = signedIn(c); await c.get('s').db.one("delete from user_identities where user_id = $1 and provider = 'moddb'", [me.user_id]); return c.redirect('/account/import', 303); });

/** The mod with this number there, if it belongs to the person who asks. */
async function theirs(c: Ctx, user: number): Promise<TheirMod> {
  const s = c.get('s'), linked = await linkedTo(s, user), l = linked?.number ? await modsOf(s, linked.number) : linked ? null : []; if (!l) throw new Refused('The Mod DB did not answer. Try again later.', 409);
  const m = l.find((x) => x.id === Number(c.req.param('id'))); if (!m) throw new Refused('This is not one of your mods on the Mod DB.', 403); if (m.type !== 'mod') throw new Refused('Only mods can be imported.'); return m;
}
const versionsHere = async (c: Ctx, official: number) => { const p = await c.get('s').db.one("select p.project_id, p.slug::text, array(select version from releases r where r.project_id = p.project_id) || array(select detail ->> 'version' from imports i where i.project_id = p.project_id and i.kind = 'file' and i.state = 'waiting') as versions from projects p where official_id = $1", [official]); return p && { slug: p.slug as string, versions: new Set(p.versions as string[]) }; };

importing.get('/account/import/:id{[0-9]+}', async (c) => {
  const me = c.get('me'); if (!me) return c.redirect(`/sign-in?next=${encodeURIComponent(c.req.path)}`); if (!isConfirmed(c)) return c.redirect(needsKey(c));
  const s = c.get('s'), m = await readMod(s, await theirs(c, me.user_id)), had = await versionsHere(c, m.id), v = await viewOf(c), tags = new Map((await s.db.all('select name from tags')).map((r) => [String(r.name).toLowerCase(), r.name as string]));
  const p = { name: m.name.slice(0, 80), summary: m.summary.replace(/\s+/g, ' ').trim().slice(0, 160), body: m.text, body_format: 'html' as const, tags: m.tags.map((t) => tags.get(t.toLowerCase())).filter((t) => t !== undefined).slice(0, 12), source_access: m.links.source ? 'public' as const : null, source_url: m.links.source, issues_url: m.links.issues, wiki_url: m.links.wiki, website_url: m.links.website, video_url: m.links.video };
  const list = m.releases.map((r) => ({ ...r, problem: r.problem || (had?.versions.has(r.version) ? 'Already here' : '') })), can = list.filter((r) => !r.problem).length;
  const row = (r: (typeof list)[number]) => html`<tr><td><label class="tick"><input type="checkbox" name="release" value="${r.n}" ${r.problem ? 'disabled' : 'checked'}><span>${r.version}</span></label></td><td>${r.games.length > 1 ? `${r.games[0]} to ${r.games.at(-1)}` : r.games[0] ?? ''}</td><td>${day(r.at)}</td><td>${r.problem}</td></tr>`;
  return page(c, { v, title: `Import ${m.name}`, index: false, side: accountNav(c, v), scripts: can ? ['/publish.js'] : [], main: html`<p class="crumb"><a href="/account/import">Import from the Mod DB</a></p><h1 class="${m.name.length > 26 ? 'long' : ''}">${m.name}</h1><form id="declare" method="post" data-kind="import">
${section('Versions', html`<div class="wide versions"><table class="vers-list"><thead><tr><th>Version</th><th>Game versions</th><th>Date</th><th></th></tr></thead><tbody>${list.map(row)}</tbody></table></div>`, can ? `${can} of ${list.length} can be imported. The files are copied unchanged and keep their dates. The answers on AI usage and sexual content apply to every version selected.` : 'Nothing to import.')}
${!had && html`${await detailBoxes(c, p)}${section('Images', html`<p>${m.images.length ? `${many(m.images.length, 'image')} will be copied.` : 'None.'}</p>`)}${section('Visibility', html`<div class="chips" role="radiogroup" aria-label="Visibility">${[['published', 'Public'], ['unlisted', 'Unlisted'], ['private', 'Private']].map(([k, t]) => chip('visibility', k!, t!, k === 'published', 'radio'))}</div>`)}`}
${can > 0 && html`${declaration()}${!had && sourceBox(p)}${finish('Import')}`}</form>` });
});
importing.post('/account/import/:id{[0-9]+}', async (c) => {
  const me = confirmed(c), s = c.get('s'), m = await readMod(s, await theirs(c, me.user_id)), had = await versionsHere(c, m.id), f = await c.req.formData(), d = readDeclaration(f), details = had ? null : await readDetails(s.db, f), visibility = had ? 'published' : String(f.get('visibility')), want = new Set(f.getAll('release').map(Number));
  await limit(c, 'publish', 30, 3600);
  if (!['published', 'unlisted', 'private'].includes(visibility)) throw new Refused('Visibility has no answer.');
  const picked = m.releases.filter((r) => want.has(r.n) && !r.problem && !had?.versions.has(r.version)); if (!picked.length) throw new Refused('Select at least one version.');
  return c.redirect(`/account/mods/${await startImport(s, me, m, picked, details, d, visibility)}/import?open=1`, 303);
});

// ---- the copy, as it goes. With "open", whoever waits for it is taken to the mod when everything is here.
importing.get('/account/mods/:slug/import', async (c) => {
  if (!c.get('me')) return c.redirect(`/sign-in?next=${encodeURIComponent(c.req.path)}`);
  const p = await mine(c), v = await viewOf(c), l = await c.get('s').db.all("select kind, file_name, state, problem from imports where project_id = $1 order by kind, import_id", [p.id]), n = (state: string) => l.filter((x) => x.state === state).length, waiting = n('waiting'), failed = n('failed');
  if (c.req.query('open') && l.length && !waiting && !failed && p.status !== 'draft') return c.redirect(modUrl(p));
  const row = (x: Record<string, any>) => html`<tr><td>${x.file_name}</td><td>${x.state === 'done' ? 'Copied' : x.state === 'waiting' ? 'Waiting' : html`<span class="hl">Failed</span> ${x.problem}`}</td></tr>`;
  return page(c, { v, title: `Import ${p.name}`, index: false, side: accountNav(c, v), scripts: ['/import.js'], main: html`${titled(p.name, html`<a class="btn" href="/account/mods/${p.slug}">Edit</a>${p.status !== 'draft' && html`<a class="btn go" href="/mods/${p.slug}">View</a>`}`)}<div id="copy" role="status" ${waiting ? 'data-busy' : ''}>
<p class="intro">${l.length ? html`${num(n('done'))} of ${num(l.length)} files copied.${waiting > 0 && ' This continues if you close the page.'}` : 'Nothing is being imported.'}</p>${failed > 0 && html`<form method="post" action="/account/mods/${p.slug}/import"><p><button class="btn">Try the ${failed} failed again</button></p></form>`}
${l.length > 0 && html`<div class="wide"><table class="vers-list"><thead><tr><th>File</th><th>State</th></tr></thead><tbody>${l.map(row)}</tbody></table></div>`}</div>` });
});
importing.post('/account/mods/:slug/import', async (c) => { confirmed(c); const p = await mine(c); await limit(c, 'publish', 30, 3600); await copyAgain(c.get('s'), p.id); return c.redirect(`/account/mods/${p.slug}/import?open=1`, 303); });
