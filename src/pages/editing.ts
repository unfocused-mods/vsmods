// Editing a mod and its versions, and deleting one.
import { stillMay } from '../team.ts';
import { Hono } from 'hono';
import { removeMods } from '../auth/delete.ts';
import { disclosureOf, releasesOf, type Project, type Release } from '../catalogue/project.ts';
import { confirmed, limit, PUBLISHING, Refused, signedIn, type App, type Ctx } from '../http.ts';
import { unfinishedOf } from '../moddb.ts';
import { announceNow } from '../notify.ts';
import { marksOf, onlyChanged, startSync, told } from '../resync.ts';
import { columns, readDeclaration, readDetails, readReason, readVersions, redeclare, settle, type Details } from '../publish/publish.ts';
import type { Db } from '../services.ts';
import { categoryBox, changelogBox, declaration, finish, gamesBox, isConfirmed, mine, nameBox, needsKey, optionalBoxes, programsBox, sourceBox, visibilityBox } from './forms.ts';
import { accountNav, page, viewOf } from './layout.ts';
import { ago, attr, chip, day, html, imageUrl, many, section, things, titled, type Html } from './parts.ts';

export const editing = new Hono<App>();
const COMPILED = 'The download holds compiled code, so its source is Public or Closed.';
const signIn = (c: Ctx) => c.redirect(`/sign-in?next=${encodeURIComponent(c.req.path)}`);

/** The answers given for a version, to be changed. What a moderator corrected stays. */
async function answersOf(db: Db, r: Release): Promise<Html> {
  const d = await disclosureOf(db, r.release_id); if (!d) return html``;
  return d.correction ? section('AI usage', html`<p><span class="hl">Corrected by a moderator: ${d.correction}</span></p>`, 'Cannot be changed here.') : declaration({ now: { d, sexual: r.sexual_content } });
}
export const saveDetails = (t: Db, id: number, d: Details) => t.one('update projects set name = $2, summary = $3, body = $4, body_format = $5, body_text = $6, tags = $7, category_id = $8, licence_spdx = $9, source_access = $10::text::source_access, source_url = $11, issues_url = $12, wiki_url = $13, website_url = $14, donate_url = $15, video_url = $16 where project_id = $1', [id, ...columns(d), d.category, d.licence, d.source, d.sourceUrl, ...Object.values(d.links)]);
/** The reason for the executable files of these versions. It can be changed, not taken away. */
async function saveReason(t: Db, project: number, releases: number[], reason: string): Promise<void> {
  if (!await t.one("select 1 from releases where project_id = $1 and release_id = any ($2::bigint[]) and programs <> '{}' limit 1", [project, releases])) return;
  if (!reason) throw new Refused('Executable files: say why the mod needs them.'); await t.one("update releases set program_reason = $3 where project_id = $1 and release_id = any ($2::bigint[]) and programs <> '{}'", [project, releases, reason]);
}
const log = (t: Db, user: number, action: string, subject: string, id: number, detail: object) => t.one("insert into audit_log (actor_id, via, action, subject, subject_id, detail) values ($1, 'session', $2, $3, $4, $5::text::jsonb)", [user, action, subject, id, JSON.stringify(detail)]);
/** What the form shows of a mod, to tell what was changed in it. */
const openedWith = (p: Record<string, any>) => ({ name: p.name, summary: p.summary, body: `${p.body_format}\n${p.body}`, tags: p.tags, issues_url: p.issues_url, wiki_url: p.wiki_url, website_url: p.website_url, donate_url: p.donate_url, video_url: p.video_url, source_url: p.source_access === 'public' ? p.source_url : null });
/** The version whose labels the mod has. */
const currentOf = (p: Project, l: Release[]): Release | undefined => l.find((r) => r.release_id === p.current_release) ?? l.find((r) => r.state === 'public');

editing.get('/account/mods/:slug', async (c) => {
  if (!c.get('me')) return signIn(c);
  const p = await mine(c), here = `/account/mods/${p.slug}`; if (p.status === 'draft') return c.redirect(`${here}/finish`);
  const v = await viewOf(c), { db } = c.get('s'), [linked, pictures, releases, open] = await Promise.all([db.one("select 1 from user_identities where user_id = $1 and provider = 'moddb'", [c.get('me')!.user_id]), db.all("select image_id, object_key, role, hidden from project_images where project_id = $1 order by role = 'card' desc, position, image_id", [p.id]), releasesOf(db, p.id, true), unfinishedOf(db, p.owner_id)]), now = currentOf(p, releases), left = open.find((x) => x.id === p.id), differs = Object.keys(p.moddb_differs), out = releases.filter((r) => r.state !== 'held');
  const picture = (x: Record<string, any>) => html`<li><img src="${imageUrl(x.object_key)}" alt=""><span>${x.role === 'card' ? html`<b>Thumbnail</b>${pictures.length > 1 && html`<br><form method="post" action="${here}/images/${x.image_id}/slideshow"><button class="link" name="show" value="${x.hidden ? 1 : 0}">${x.hidden ? 'Show in slideshow' : 'Hide from slideshow'}</button></form>`}` : html`<form method="post" action="${here}/images/${x.image_id}/card"><button class="link">Use as thumbnail</button></form>`}</span><form method="post" action="${here}/images/${x.image_id}/remove"><button class="link">Remove</button></form></li>`;
  const version = (r: Release) => ({ title: r.version, note: html`${r.public_at ? day(r.public_at) : r.state}${r.retraction && `. ${r.state === 'blocked' ? 'Blocked by a moderator' : 'Retracted'}: ${r.retraction}`}`, action: r.state === 'blocked' ? '' : html`<a class="btn" href="${here}/versions/${r.release_id}">Edit</a>` });
  return page(c, { v, title: `Edit ${p.name}`, index: false, side: accountNav(c, v), scripts: ['/publish.js'], main: html`${titled(p.name, html`<a class="btn" href="/mods/${p.slug}">View</a><a class="btn go" href="${here}/release">New version</a>`)}${c.req.query('new') && html`<p class="intro"><span class="hl">Published.</span> Add images below.</p>`}
${left && html`<p class="intro"><span class="hl">${left.held ? `${many(left.held, 'imported version')} not finished.` : 'Versions are being copied.'}</span> <a href="${here}/${left.held ? 'finish' : 'import'}">${left.held ? 'Finish' : 'Details'}</a></p>`}
${section('Images', html`${pictures.length > 0 && html`<ul class="pictures">${pictures.map(picture)}</ul>`}<input type="file" id="image" accept="image/png,image/jpeg,image/webp,image/gif" multiple aria-label="Images" data-to="${here}/images"><div id="image-out" role="status"></div>`, 'PNG, JPEG, WebP or GIF, up to 5 MB. The first is the thumbnail. Square thumbnails are shown whole in lists.')}
<form id="declare" method="post" action="${here}" data-kind="edit" ${attr('data-compiled', out.some((r) => r.state === 'public' && r.compiled_code !== false))}><input type="hidden" name="was" value="${await marksOf(openedWith(p))}">${nameBox(p)}${categoryBox(v, p.category_id)}${p.source_correction ? html`${section('Source and licence', html`<p><span class="hl">Corrected by a moderator: ${p.source_correction}</span></p>`, 'Cannot be changed here.')}` : sourceBox(p)}
${now && html`${await answersOf(db, now)}${programsBox(now.programs, now.program_reason)}${out.length > 1 && section('Apply to', html`<div class="chips" role="radiogroup" aria-label="Apply to">${chip('apply', 'current', `Version ${now.version}`, true, 'radio')}${chip('apply', 'all', `All ${out.length} versions`, false, 'radio')}</div>`, `AI usage, sexual content and executable files. The mod has the labels of ${now.version}. Each version can be edited under Versions.`)}`}
${p.status === 'locked' ? section('Visibility', html`<p><span class="hl">Locked by a moderator${p.lock_reason && `: ${p.lock_reason}`}</span></p>`, 'Only its team can open it.') : visibilityBox(p.status, true)}${await optionalBoxes(db, p)}
${section('Obsolete', html`<label class="tick"><input type="checkbox" name="obsolete" value="1" ${attr('checked', p.obsolete)}><span>Obsolete</span></label><label class="line"><span>Reason</span><input name="obsolete_note" maxlength="120" value="${p.obsolete_note}"></label>`)}
${section('Comments', html`<label class="tick"><input type="checkbox" name="comments_open" value="1" ${attr('checked', p.comments_open)}><span>Allow comments</span></label>`)}${finish('Save')}</form>
${section('Versions', html`${things(out.slice(0, 8).map(version))}${out.length > 8 && html`<details class="older"><summary>Older</summary>${things(out.slice(8).map(version))}</details>`}`, 'Changelog, game versions, AI usage and retraction.')}
${section('Team', html`<p>${[p.author, ...p.team.map((m) => m.author)].join(', ')}</p><p><a class="btn" href="${here}/team">Team${p.role === 'owner' && ' and ownership'}</a></p>`)}
${p.role === 'owner' && p.official_page && linked && section('Mod DB', html`<form method="post" action="${here}/moddb"><p>${p.moddb_read_at ? html`Synced ${ago(p.moddb_read_at).toLowerCase()}.` : 'Not synced.'}</p>${differs.length > 0 && html`<p><span class="hl">Different there:</span> ${told(differs).join(', ')}. <a href="/account/import#mod-${p.official_id}">Choose</a></p>`}<p><button class="btn">Sync</button></p></form>`, 'New versions, game versions, changelogs, details, images, comments and download counts. What you changed here stays.')}
${p.role === 'owner' && section('Delete', html`<p><a class="btn" href="${here}/delete">Delete mod</a></p>`)}` });
});
editing.post('/account/mods/:slug', async (c) => {
  const me = signedIn(c), { db } = c.get('s'); await mine(c); const f = await c.req.formData(), p = await mine(c), to = p.status === 'locked' ? 'locked' : String(f.get('visibility') ?? p.status);
  if (p.source_correction) for (const [k, x] of [['source', p.source_access], ['source_url', p.source_url], ['licence', p.licence_spdx]] as const) f.set(k, x ?? '');
  const d = await readDetails(db, f);
  if (p.status === 'draft') throw new Refused(`Finish ${p.name} first.`, 409); if (!['published', 'unlisted', 'private', 'archived'].includes(to) && p.status !== 'locked') throw new Refused('Visibility has no answer.');
  const l = (await releasesOf(db, p.id, true)).filter((r) => r.state !== 'held'), now = currentOf(p, l), ids = f.get('apply') === 'all' ? l.map((r) => r.release_id) : now ? [now.release_id] : [], answers = f.has('code') ? readDeclaration(f) : null;
  if (d.source === 'in_package' && l.some((r) => r.state === 'public' && r.compiled_code !== false)) throw new Refused(COMPILED);
  await db.tx(async (t) => {
    await stillMay(t, me, p.id);
    // A moderator can have decided something since. What they set stays.
    const is = (await t.one('select source_correction, source_access::text, source_url, licence_spdx, name, summary, body, body_format, tags, issues_url, wiki_url, website_url, donate_url, video_url from projects where project_id = $1 for update', [p.id]))!; if (is.source_correction) Object.assign(d, { source: is.source_access, sourceUrl: is.source_url, licence: is.licence_spdx });
    // So can a sync, or somebody else on the team. What was not changed in this form is left as it is now.
    const now = openedWith(is), x = await onlyChanged({ name: d.name, summary: d.summary, body: `${d.format}\n${d.body}`, tags: d.tags, ...d.links, source_url: d.source === 'public' ? d.sourceUrl : null }, f.get('was'), now as never) as typeof now;
    Object.assign(d, { name: x.name, summary: x.summary, tags: x.tags, links: { issues_url: x.issues_url, wiki_url: x.wiki_url, website_url: x.website_url, donate_url: x.donate_url, video_url: x.video_url }, format: x.body.slice(0, x.body.indexOf('\n')), body: x.body.slice(x.body.indexOf('\n') + 1) }); if (d.source === 'public' && x.source_url) d.sourceUrl = x.source_url;
    await saveDetails(t, p.id, d); if (answers) await redeclare(t, me, p.id, ids, answers); if (f.has('program_reason')) await saveReason(t, p.id, ids, readReason(f));
    await t.one("update projects set status = case when status = 'locked' or $2::text = 'locked' then status else $2::text::project_status end, obsolete = $3, obsolete_note = $4, comments_open = $5 where project_id = $1", [p.id, to, f.get('obsolete') === '1', String(f.get('obsolete_note') ?? '').trim().slice(0, 120), f.get('comments_open') === '1']);
    await log(t, me.user_id, 'project.edit', 'project', p.id, { visibility: to, source: d.source, licence: d.licence });
  });
  if (to !== p.status) await announceNow(c.get('s'), p.id);
  return c.redirect(`/mods/${p.slug}`, 303);
});

editing.post('/account/mods/:slug/moddb', async (c) => { const me = signedIn(c), p = await mine(c, ['owner']); await limit(c, 'moddb', 60, 600); await startSync(c.get('s'), me, p.id); return c.redirect(`/account/import#mod-${p.official_id}`, 303); });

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
editing.post('/account/mods/:slug/versions/:id{[0-9]+}', async (c) => {
  const me = signedIn(c), { db } = c.get('s'), f = await c.req.formData(), p = await mine(c), r = await versionAt(c, p), sent = await readVersions(db, f), answers = f.has('code') ? readDeclaration(f) : null; if (r.state === 'held') throw new Refused(`Finish ${p.name} first.`, 409);
  await db.tx(async (t) => {
    await stillMay(t, me, p.id); const now = (await t.one('select changelog_md as log, array(select game_version from release_game_versions g where g.release_id = r.release_id) as games from releases r where release_id = $1', [r.release_id]))!, x = await onlyChanged({ games: sent, log: String(f.get('changelog') ?? '').slice(0, 50_000) }, f.get('was'), { games: now.games as string[], log: now.log as string }), { games } = x;
    await t.one('update releases set changelog_md = $2 where release_id = $1', [r.release_id, x.log]);
    await t.one('delete from release_game_versions where release_id = $1 and game_version <> all ($2::text[])', [r.release_id, games]); await t.one('insert into release_game_versions (release_id, game_version) select $1, unnest($2::text[]) on conflict do nothing', [r.release_id, games]);
    if (answers) await redeclare(t, me, p.id, [r.release_id], answers); if (f.has('program_reason')) await saveReason(t, p.id, [r.release_id], readReason(f));
    await settle(t, p.id); await log(t, me.user_id, 'release.edit', 'release', r.release_id, { games });
  });
  return c.redirect(`/account/mods/${p.slug}`, 303);
});
editing.post('/account/mods/:slug/versions/:id{[0-9]+}/retract', async (c) => {
  const me = confirmed(c, PUBLISHING), { db } = c.get('s'), id = Number(c.req.param('id')), f = await c.req.formData(), p = await mine(c), why = String(f.get('reason') ?? '').trim().slice(0, 300); if (!why) throw new Refused('Reason is missing.');
  await db.tx(async (t) => {
    await stillMay(t, me, p.id); if (!await t.one("update releases set state = 'retracted', retraction = $3 where release_id = $1 and project_id = $2 and state = 'public' returning 1", [id, p.id, why])) throw new Refused('Version not found.', 404);
    await settle(t, p.id); await log(t, me.user_id, 'release.retract', 'release', id, { why });
  });
  return c.redirect(`/account/mods/${p.slug}`, 303);
});
editing.post('/account/mods/:slug/versions/:id{[0-9]+}/restore', async (c) => {
  const me = confirmed(c, PUBLISHING), p = await mine(c), { db } = c.get('s'), id = Number(c.req.param('id'));
  await db.tx(async (t) => {
    await stillMay(t, me, p.id); if (!await t.one("update releases set state = 'public', retraction = null where release_id = $1 and project_id = $2 and state = 'retracted' returning 1", [id, p.id])) throw new Refused('Version not found.', 404);
    await settle(t, p.id); await log(t, me.user_id, 'release.restore', 'release', id, {});
  });
  return c.redirect(`/account/mods/${p.slug}`, 303);
});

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
  await db.tx(async (t) => { await stillMay(t, me, p.id, ['owner']); if (!await mayGo(t, p)) throw new Refused('This mod cannot be deleted.', 403); await removeMods(t, [p.id]); await log(t, me.user_id, 'project.delete', 'project', p.id, { name: p.name, slug: p.slug, ids: p.ids }); });
  return c.redirect('/account/mods', 303);
});
