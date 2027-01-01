// Editing a mod and its versions, and deleting one.
import { stillMay } from '../team.ts';
import { Hono } from 'hono';
import { removeMods } from '../auth/delete.ts';
import { disclosureOf, releasesOf, type Project, type Release } from '../catalogue/project.ts';
import { confirmed, limit, PUBLISHING, Refused, signedIn, type App, type Ctx } from '../http.ts';
import { unfinishedOf } from '../moddb.ts';
import { currentOf, editMod, editVersion, openedWith, restoreVersion, retractVersion } from '../publish/actions.ts';
import { marksOf, startSync, told } from '../resync.ts';
import type { Db } from '../services.ts';
import { categoryBox, changelogBox, declaration, FILES_NOTE, filesPick, finish, gamesBox, isConfirmed, mine, nameBox, needsKey, optionalBoxes, programsBox, readFiles, sourceBox, visibilityBox } from './forms.ts';
import { accountNav, page, viewOf } from './layout.ts';
import { ago, attr, chip, day, html, imageUrl, many, section, things, titled, type Html } from './parts.ts';

export const editing = new Hono<App>();
const signIn = (c: Ctx) => c.redirect(`/sign-in?next=${encodeURIComponent(c.req.path)}`);

/** The answers given for a version, to be changed. What a moderator corrected stays. */
async function answersOf(db: Db, r: Release): Promise<Html> {
  const d = await disclosureOf(db, r.release_id); if (!d) return html``;
  return d.correction ? section('AI usage', html`<p><span class="hl">Corrected by a moderator: ${d.correction}</span></p>`, 'Cannot be changed here.') : declaration({ now: { d, sexual: r.sexual_content } });
}

editing.get('/account/mods/:slug', async (c) => {
  if (!c.get('me')) return signIn(c);
  const p = await mine(c), here = `/account/mods/${p.slug}`; if (p.status === 'draft') return c.redirect(`${here}/finish`);
  const v = await viewOf(c), { db } = c.get('s'), [linked, pictures, releases, open] = await Promise.all([db.one("select 1 from user_identities where user_id = $1 and provider = 'moddb'", [c.get('me')!.user_id]), db.all("select image_id, object_key, role, hidden from project_images where project_id = $1 order by role = 'card' desc, position, image_id", [p.id]), releasesOf(db, p.id, true), unfinishedOf(db, p.owner_id)]), now = currentOf(p, releases), left = open.find((x) => x.id === p.id), differs = Object.keys(p.moddb_differs), out = releases.filter((r) => r.state !== 'held');
  const picture = (x: Record<string, any>) => html`<li><img src="${imageUrl(x.object_key)}" alt=""><span>${x.role === 'card' ? html`<b>Thumbnail</b>${pictures.length > 1 && html`<br><form method="post" action="${here}/images/${x.image_id}/slideshow"><button class="link" name="show" value="${x.hidden ? 1 : 0}">${x.hidden ? 'Show in slideshow' : 'Hide from slideshow'}</button></form>`}` : html`<form method="post" action="${here}/images/${x.image_id}/card"><button class="link">Use as thumbnail</button></form>`}</span><form method="post" action="${here}/images/${x.image_id}/remove"><button class="link">Remove</button></form></li>`;
  const version = (r: Release) => ({ title: r.version, note: html`${r.public_at ? day(r.public_at) : r.state}${r.retraction && `. ${r.state === 'blocked' ? 'Blocked by a moderator' : 'Retracted'}: ${r.retraction}`}`, action: r.state === 'blocked' ? '' : html`<a class="btn" href="${here}/versions/${r.release_id}">Edit</a>` });
  return page(c, { v, title: `Edit ${p.name}`, index: false, side: accountNav(c, v), scripts: ['/publish.js'], main: html`${titled(p.name, html`<a class="btn" href="/mods/${p.slug}">View</a><a class="btn go" href="${here}/release">New version</a>`)}${c.req.query('new') && html`<p class="intro"><span class="hl">Published.</span> Add images below.</p>`}
${left && html`<p class="intro"><span class="hl">${left.held ? `${many(left.held, 'imported version')} not finished.` : 'Versions are being imported.'}</span> <a href="${here}/${left.held ? 'finish' : 'import'}">${left.held ? 'Finish' : 'Details'}</a></p>`}
${section('Images', html`${pictures.length > 0 && html`<ul class="pictures">${pictures.map(picture)}</ul>`}<input type="file" id="image" accept="image/png,image/jpeg,image/webp,image/gif" multiple aria-label="Images" data-to="${here}/images"><div id="image-out" role="status"></div>`, 'PNG, JPEG, WebP or GIF, up to 5 MB. The first is the thumbnail. Square thumbnails are shown whole in lists.')}
<form id="declare" method="post" action="${here}" data-kind="edit" ${attr('data-compiled', out.some((r) => r.state === 'public' && r.compiled_code !== false))}><input type="hidden" name="was" value="${await marksOf(openedWith(p))}">${nameBox(p)}${categoryBox(v, p.category_id)}${p.source_correction ? html`${section('Source and licence', html`<p><span class="hl">Corrected by a moderator: ${p.source_correction}</span></p>`, 'Cannot be changed here.')}` : sourceBox(p)}
${now && html`${await answersOf(db, now)}${programsBox(now.programs, now.program_reason)}${out.length > 1 && section('Apply to', html`<div class="chips" role="radiogroup" aria-label="Apply to">${chip('apply', 'current', `Version ${now.version}`, true, 'radio')}${chip('apply', 'all', `All ${out.length} versions`, false, 'radio')}</div>`, `AI usage, sexual content and executable files. The mod has the labels of ${now.version}. Each version can be edited under Versions.`)}`}
${p.status === 'locked' ? section('Visibility', html`<p><span class="hl">Locked by a moderator${p.lock_reason && `: ${p.lock_reason}`}</span></p>`, 'Only its team can open it.') : visibilityBox(p.status, true)}${await optionalBoxes(db, p)}
${section('Obsolete', html`<label class="tick"><input type="checkbox" name="obsolete" value="1" ${attr('checked', p.obsolete)}><span>Obsolete</span></label><label class="line"><span>Reason</span><input name="obsolete_note" maxlength="120" value="${p.obsolete_note}"></label>`)}
${section('Comments', html`<label class="tick"><input type="checkbox" name="comments_open" value="1" ${attr('checked', p.comments_open)}><span>Allow comments</span></label>`)}${finish('Save')}</form>
${section('Versions', html`${things(out.slice(0, 8).map(version))}${out.length > 8 && html`<details class="older"><summary>Older</summary>${things(out.slice(8).map(version))}</details>`}`, 'Changelog, game versions, AI usage and retraction.')}
${section('Team', html`<p>${[p.author, ...p.team.map((m) => m.author)].join(', ')}</p><p><a class="btn" href="${here}/team">Team${p.role === 'owner' && ' and ownership'}</a></p>`)}
${p.status !== 'locked' && section('GitHub', html`<p><a class="btn" href="${here}/github">Publish from GitHub</a></p>`)}
${p.role === 'owner' && p.official_page && linked && section('Mod DB', html`<form method="post" action="${here}/moddb"><p>${p.moddb_read_at ? html`Synced ${ago(p.moddb_read_at).toLowerCase()}.` : 'Not synced.'}</p>${differs.length > 0 && html`<p><span class="hl">Different there:</span> ${told(differs).join(', ')}. <a href="/account/import#mod-${p.official_id}">Choose</a></p>`}<label class="line"><span>Files</span>${filesPick(p.files_there)}</label><p><button class="btn">Save and sync</button></p></form>`, html`New versions, game versions, changelogs, details, images, comments and download counts. What you changed here stays.<br>${FILES_NOTE}`)}
${p.role === 'owner' && section('Delete', html`<p><a class="btn" href="${here}/delete">Delete mod</a></p>`)}` });
});
editing.post('/account/mods/:slug', async (c) => { const me = signedIn(c); await mine(c); const f = await c.req.formData(), p = await mine(c); await editMod(c.get('s'), me, p, f); return c.redirect(`/mods/${p.slug}`, 303); });

editing.post('/account/mods/:slug/moddb', async (c) => { const me = signedIn(c), p = await mine(c, ['owner']); await limit(c, 'moddb', 60, 600); await startSync(c.get('s'), me, p.id, [], readFiles(await c.req.formData())); return c.redirect(`/account/import#mod-${p.official_id}`, 303); });

// ---- one version
async function versionAt(c: Ctx, p: Project): Promise<Release> {
  const r = (await releasesOf(c.get('s').db, p.id, true)).find((x) => String(x.release_id) === c.req.param('id')); if (!r || r.state === 'blocked') throw new Refused('Version not found.', 404); return r;
}
editing.get('/account/mods/:slug/versions/:id{[0-9]+}', async (c) => {
  if (!c.get('me')) return signIn(c);
  const p = await mine(c), r = await versionAt(c, p), here = `/account/mods/${p.slug}`, { db } = c.get('s'), v = await viewOf(c); if (r.state === 'held') return c.redirect(`${here}/finish`);
  return page(c, { v, title: `${p.name} ${r.version}`, index: false, side: accountNav(c, v), scripts: ['/publish.js'], main: html`<p class="crumb"><a href="${here}">${p.name}</a></p><h1>Version ${r.version}</h1>${r.state === 'retracted' && html`<p class="intro"><span class="hl">Retracted.</span> ${r.retraction}</p>`}
<form id="declare" method="post" data-kind="version"><input type="hidden" name="was" value="${await marksOf({ games: r.games, log: r.changelog_md })}">${await gamesBox(db, r.games)}${changelogBox(r.changelog_md)}${await answersOf(db, r)}${programsBox(r.programs, r.program_reason)}${finish('Save')}</form>
${r.state === 'retracted' ? section('Retracted', html`<form method="post" action="${here}/versions/${r.release_id}/restore"><button class="btn">Undo retraction</button></form>`, 'Players who have this version are warned.')
    : section('Retract', html`<form class="add" method="post" action="${here}/versions/${r.release_id}/retract"><input name="reason" required maxlength="300" placeholder="Reason" aria-label="Reason"><button class="btn">Retract</button></form>`, 'A retracted version stays downloadable. Players who have it are warned.')}` });
});
const edited = (c: Ctx, p: Project): Response => c.redirect(`/account/mods/${p.slug}`, 303);
editing.post('/account/mods/:slug/versions/:id{[0-9]+}', async (c) => { const me = signedIn(c), f = await c.req.formData(), p = await mine(c); await editVersion(c.get('s'), me, p, await versionAt(c, p), f); return edited(c, p); });
editing.post('/account/mods/:slug/versions/:id{[0-9]+}/retract', async (c) => { const me = confirmed(c, PUBLISHING), f = await c.req.formData(), p = await mine(c); await retractVersion(c.get('s'), me, p, Number(c.req.param('id')), String(f.get('reason') ?? '')); return edited(c, p); });
editing.post('/account/mods/:slug/versions/:id{[0-9]+}/restore', async (c) => { const me = confirmed(c, PUBLISHING), p = await mine(c); await restoreVersion(c.get('s'), me, p, Number(c.req.param('id'))); return edited(c, p); });

// ---- deleting a mod
/** Players who have a blocked version, or a locked mod, are warned by it. */
const mayGo = async (db: Db, p: Project): Promise<boolean> => !await db.one("select 1 from projects p where project_id = $1 and (status = 'locked' or exists (select 1 from releases r where r.project_id = p.project_id and r.state = 'blocked'))", [p.id]);
editing.get('/account/mods/:slug/delete', async (c) => {
  if (!c.get('me')) return signIn(c); if (!isConfirmed(c)) return c.redirect(needsKey(c));
  const p = await mine(c, ['owner']), v = await viewOf(c), { db } = c.get('s'), n = (await releasesOf(db, p.id, true)).length, can = await mayGo(db, p), theirs = (await db.all('select coalesce(spelled, identifier) as identifier from mod_ids where project_id = $1 and official_id is not null', [p.id])).map((x) => x.identifier), ids = (l: string[], then: string) => l.length > 0 && html`<li>${l.length > 1 ? 'The mod IDs' : 'The mod ID'} ${l.join(', ')} ${then}</li>`;
  return page(c, { v, title: `Delete ${p.name}`, index: false, side: accountNav(c, v), main: html`<p class="crumb"><a href="/account/mods/${p.slug}">${p.name}</a></p><h1>Delete mod</h1>${can ? html`<ul class="list"><li>${many(n, 'version')}, the images and ${many(p.comments, 'comment')} are deleted. This cannot be undone.</li>${ids(p.ids.filter((x) => !theirs.includes(x)), 'cannot be used again, not even by you.')}${ids(p.ids.filter((x) => theirs.includes(x)), 'can only be used again by the owner of the mod on the Mod DB.')}<li>To keep the mod for those who have it, set its visibility to Archived or Private.</li></ul><form method="post"><p class="act"><button class="btn go">Delete ${p.name}</button><a href="/account/mods/${p.slug}">Cancel</a></p></form>` : html`<div class="empty"><p>Locked by a moderator, or has a blocked version. It cannot be deleted.</p></div>`}` });
});
editing.post('/account/mods/:slug/delete', async (c) => {
  const me = confirmed(c, PUBLISHING), p = await mine(c, ['owner']), { db } = c.get('s'); await limit(c, 'delete', 30, 3600); if (p.status === 'draft') throw new Refused('Remove it under Finish import.', 409); if (!await mayGo(db, p)) throw new Refused('This mod cannot be deleted.', 403);
  await db.tx(async (t) => { await stillMay(t, me, p.id, ['owner']); if (!await mayGo(t, p)) throw new Refused('This mod cannot be deleted.', 403); await removeMods(t, [p.id]); await t.one("insert into audit_log (actor_id, via, action, subject, subject_id, detail) values ($1, 'session', 'project.delete', 'project', $2, $3::text::jsonb)", [me.user_id, p.id, JSON.stringify({ name: p.name, slug: p.slug, ids: p.ids })]); });
  return c.redirect('/account/mods', 303);
});
