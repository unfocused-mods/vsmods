// What an author can change here: the answers that the Mod DB does not ask for. And taking a mod off this site.
import { stillMay } from '../team.ts';
import { Hono } from 'hono';
import { removeMods } from '../auth/delete.ts';
import { disclosureOf, releasesOf, type Project, type Release } from '../catalogue/project.ts';
import { confirmed, limit, PUBLISHING, Refused, signedIn, type App, type Ctx } from '../http.ts';
import { unfinishedOf } from '../moddb.ts';
import { confirmAnswers, currentOf, editMod, editVersion, makeVisible } from '../publish/actions.ts';
import { syncNow } from '../mirror.ts';
import type { Db } from '../services.ts';
import { carriedBox, categoryBox, changes, declaration, isConfirmed, mine, needsKey, programsBox, sourceBox } from './forms.ts';
import { synced } from './importing.ts';
import { accountNav, page, viewOf } from './layout.ts';
import { attr, chip, day, html, many, section, stateName, things, titled, type Html } from './parts.ts';

export const editing = new Hono<App>();
const signIn = (c: Ctx) => c.redirect(`/sign-in?next=${encodeURIComponent(c.req.path)}`), home = (c: Ctx, p: Project): Response => c.redirect(`/account/mods/${p.slug}`, 303);
/** The form for the mod on the Mod DB. */
const there = (c: Ctx, p: Project): string => `${c.get('s').config.official}/edit/mod/?assetid=${p.official_page}`, toThere = (c: Ctx, p: Project): Html => html`<a class="btn" href="${there(c, p)}" target="_blank" rel="noopener noreferrer">Edit on the Mod DB</a>`;

/** The answers given for a version, to be changed. What a moderator corrected stays. */
async function answersOf(db: Db, r: Release): Promise<Html> {
  const d = await disclosureOf(db, r.release_id); if (!d) return html``;
  return d.correction ? section('AI usage', html`<p><span class="hl">Corrected by a moderator: ${d.correction}</span></p>`, 'Cannot be changed here.') : declaration({ now: { d, sexual: r.sexual_content } });
}

editing.get('/account/mods/:slug', async (c) => {
  if (!c.get('me')) return signIn(c);
  const p = await mine(c), here = `/account/mods/${p.slug}`; if (p.status === 'draft') return c.redirect(`${here}/finish`);
  const v = await viewOf(c), { db } = c.get('s'), [releases, open, last] = await Promise.all([releasesOf(db, p.id, true), unfinishedOf(db, p.owner_id),
    db.one("select i.state, i.problem, i.detail, (select jsonb_agg(jsonb_build_object('what', coalesce(f.detail ->> 'version', f.file_name), 'why', f.problem) order by f.import_id) from imports f where f.project_id = $1 and f.state = 'failed' and f.kind in ('file', 'image')) as failed from (select 1) one left join lateral (select state, problem, detail from imports where project_id = $1 and kind = 'sync' order by import_id desc limit 1) i on true", [p.id])]), now = currentOf(p, releases), left = open.find((x) => x.id === p.id), out = releases.filter((r) => r.state !== 'held'), state = stateName(p);
  const version = (r: Release) => ({ title: r.version, note: html`${r.public_at ? day(r.public_at) : r.state}${r.carried_from && r.state === 'public' && `. AI usage declared for ${r.carried_from}`}${r.retraction && `. ${r.state === 'blocked' ? 'Blocked by a moderator' : 'Retracted'}: ${r.retraction}`}`, action: r.state === 'blocked' ? '' : html`<a class="btn" href="${here}/versions/${r.release_id}">Edit</a>` });
  return page(c, { v, title: `Edit ${p.name}`, index: false, side: accountNav(c, v), scripts: ['/publish.js', '/import.js'], main: html`${titled(p.name, html`<a class="btn" href="/mods/${p.slug}">View</a>`)}${state && html`<p class="intro"><span class="hl">${state}.</span>${p.status === 'locked' ? ` ${p.lock_reason ?? ''} Only its team can open it.` : p.away === 'owner' ? ' It is not shown. Its owner there can import it.' : p.away === 'gone' ? ' It is not shown until it is there again.' : ''}</p>`}
${left && html`<p class="intro"><span class="hl">${left.held ? `${many(left.held, 'new version')} not finished.` : 'Versions are being imported.'}</span> <a href="${here}/${left.held ? 'finish' : 'import'}">${left.held ? 'Finish' : 'Details'}</a></p>`}${carriedBox(`${here}/confirm`, out)}
${p.status === 'private' && !p.away && section('Visibility', html`<form method="post" action="${here}/public"><p><button class="btn">Make public</button></p></form>`, 'Only its team can open it.')}
${p.official_page ? section('Mod DB', html`<p id="synced" data-live>${synced({ ...last, moddb_read_at: p.moddb_read_at })}</p><div class="two-btn">${toThere(c, p)}<form method="post" action="${here}/sync"><button class="btn">Sync now</button></form></div>`, 'Name, summary, description, images, tags, side, links, versions, files and changelogs are changed there. Changes come here automatically.') : section('Mod DB', html`<p><span class="hl">This mod is not on the Mod DB.</span></p>`)}
<form id="declare" method="post" action="${here}" data-kind="edit" ${attr('data-compiled', out.some((r) => r.state === 'public' && r.compiled_code !== false))}>${categoryBox(v, p.category_id)}${p.source_correction ? section('Source and licence', html`<p><span class="hl">Corrected by a moderator: ${p.source_correction}</span></p>`, 'Cannot be changed here.') : sourceBox(p)}
${now && html`${await answersOf(db, now)}${programsBox(now.programs, now.program_reason)}${out.length > 1 && section('Apply to', html`<div class="chips" role="radiogroup" aria-label="Apply to">${chip('apply', 'current', `Version ${now.version}`, true, 'radio')}${chip('apply', 'all', `All ${out.length} versions`, false, 'radio')}</div>`, `AI usage, sexual content and executable files. The mod has the labels of ${now.version}. Each version can be edited under Versions.`)}`}
${section('Donate', html`<label class="line"><span>Link</span><input name="donate_url" type="url" value="${p.donate_url ?? ''}" placeholder="https://" maxlength="500"></label>`)}
${section('Obsolete', html`<label class="tick"><input type="checkbox" name="obsolete" value="1" ${attr('checked', p.obsolete)}><span>Obsolete</span></label><label class="line"><span>Reason</span><input name="obsolete_note" maxlength="120" value="${p.obsolete_note}"></label>`)}${changes()}</form>
${section('Versions', html`${things(out.slice(0, 8).map(version))}${out.length > 8 && html`<details class="older"><summary>Older</summary>${things(out.slice(8).map(version))}</details>`}`, 'AI usage, sexual content and executable files of each.')}
${section('Team', html`<p>${[p.author, ...p.team.map((m) => m.author)].join(', ')}</p><p><a class="btn" href="${here}/team">Team</a></p>`)}
${p.role === 'owner' && section('Delete', html`<p><a class="btn" href="${here}/delete">Delete from vsmods</a></p>`)}` });
});
editing.post('/account/mods/:slug', async (c) => { const me = signedIn(c); await mine(c); const f = await c.req.formData(), p = await mine(c); await editMod(c.get('s'), me, p, f); return c.redirect(`/mods/${p.slug}`, 303); });
editing.post('/account/mods/:slug/public', async (c) => { const me = confirmed(c, PUBLISHING), p = await mine(c, ['owner']); await makeVisible(c.get('s'), me, p); return home(c, p); });
editing.post('/account/mods/:slug/sync', async (c) => {
  const me = signedIn(c), p = await mine(c), from = (await c.req.formData()).get('from'); if (p.status === 'draft') throw new Refused(`Finish ${p.name} first.`, 409); await limit(c, 'moddb', 60, 600); await limit(c, 'sync', 6, 600, p.id);
  await syncNow(c.get('s'), p); return from === 'import' && p.owner_id === me.user_id ? c.redirect(`/account/import#mod-${p.official_id}`, 303) : home(c, p);
});
/** The answers of the version before are right for these too. */
editing.post('/account/mods/:slug/confirm', async (c) => { const me = confirmed(c, PUBLISHING), p = await mine(c); await confirmAnswers(c.get('s'), me, p); return home(c, p); });

// ---- one version
async function versionAt(c: Ctx, p: Project): Promise<Release> {
  const r = (await releasesOf(c.get('s').db, p.id, true)).find((x) => String(x.release_id) === c.req.param('id')); if (!r || r.state === 'blocked') throw new Refused('Version not found.', 404); return r;
}
editing.get('/account/mods/:slug/versions/:id{[0-9]+}', async (c) => {
  if (!c.get('me')) return signIn(c);
  const p = await mine(c), r = await versionAt(c, p), here = `/account/mods/${p.slug}`, { db } = c.get('s'), v = await viewOf(c); if (r.state === 'held') return c.redirect(`${here}/finish`);
  return page(c, { v, title: `${p.name} ${r.version}`, index: false, side: accountNav(c, v), scripts: ['/publish.js'], main: html`<p class="crumb"><a href="${here}">${p.name}</a></p><h1>Version ${r.version}</h1>${r.state === 'retracted' && html`<p class="intro"><span class="hl">Retracted.</span> ${r.retraction}</p>`}${carriedBox(`${here}/versions/${r.release_id}/confirm`, [r])}
<form id="declare" method="post" data-kind="version">${await answersOf(db, r)}${programsBox(r.programs, r.program_reason)}${changes()}</form>${p.official_page && section('Changelog, game versions, file', html`<p>${toThere(c, p)}</p>`)}` });
});
editing.post('/account/mods/:slug/versions/:id{[0-9]+}', async (c) => { const me = signedIn(c), f = await c.req.formData(), p = await mine(c); await editVersion(c.get('s'), me, p, await versionAt(c, p), f); return home(c, p); });
editing.post('/account/mods/:slug/versions/:id{[0-9]+}/confirm', async (c) => { const me = confirmed(c, PUBLISHING), p = await mine(c), r = await versionAt(c, p); await confirmAnswers(c.get('s'), me, p, [r.release_id]); return home(c, p); });

// ---- taking a mod off this site
/** Players who have a blocked version, or a locked mod, are warned by it. */
const mayGo = async (db: Db, p: Project): Promise<boolean> => !await db.one("select 1 from projects p where project_id = $1 and (status = 'locked' or exists (select 1 from releases r where r.project_id = p.project_id and r.state = 'blocked'))", [p.id]);
editing.get('/account/mods/:slug/delete', async (c) => {
  if (!c.get('me')) return signIn(c); if (!isConfirmed(c)) return c.redirect(needsKey(c));
  const p = await mine(c, ['owner']), v = await viewOf(c), { db } = c.get('s'), can = await mayGo(db, p);
  return page(c, { v, title: `Delete ${p.name}`, index: false, side: accountNav(c, v), main: html`<p class="crumb"><a href="/account/mods/${p.slug}">${p.name}</a></p><h1>Delete from vsmods</h1>${can ? html`<ul class="list"><li>Its page and everything you declared for it are deleted. This cannot be undone.</li>${p.official_id ? html`<li>It stays on the Mod DB, and can be imported again.</li>` : ''}</ul><form method="post"><p class="act"><button class="btn go">Delete ${p.name}</button><a href="/account/mods/${p.slug}">Cancel</a></p></form>` : html`<div class="empty"><p>Locked by a moderator, or has a blocked version. It cannot be deleted.</p></div>`}` });
});
editing.post('/account/mods/:slug/delete', async (c) => {
  const me = confirmed(c, PUBLISHING), p = await mine(c, ['owner']), { db } = c.get('s'); await limit(c, 'delete', 30, 3600); if (p.status === 'draft') throw new Refused('Remove it under Finish import.', 409); if (!await mayGo(db, p)) throw new Refused('This mod cannot be deleted.', 403);
  await db.tx(async (t) => { await stillMay(t, me, p.id, ['owner']); if (!await mayGo(t, p)) throw new Refused('This mod cannot be deleted.', 403); await removeMods(t, [p.id]); await t.one("insert into audit_log (actor_id, via, action, subject, subject_id, detail) values ($1, 'session', 'project.delete', 'project', $2, $3::text::jsonb)", [me.user_id, p.id, JSON.stringify({ name: p.name, slug: p.slug, ids: p.ids })]); });
  return c.redirect('/account/mods', 303);
});
