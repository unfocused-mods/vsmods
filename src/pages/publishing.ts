// Uploading a mod or a new version, its images, and the files as they are stored.
import { announceNow } from '../notify.ts';
import { stillMay } from '../team.ts';
import { Hono } from 'hono';
import { disclosureOf, releasesOf } from '../catalogue/project.ts';
import { confirmed, limit, PUBLISHING, Refused, signedIn, type App } from '../http.ts';
import { addPicture, addRelease, correctedOf, findUpload, freeSlug, newProject, ownershipOf, placeFile, readDeclaration, readDetails, readReason, readVersions, receivePackage } from '../publish/publish.ts';
import { categoryBox, changelogBox, declaration, finish, gamesBox, isConfirmed, mine, nameBox, needsKey, optionalBoxes, programsBox, REQUIRED, sourceBox, visibilityBox } from './forms.ts';
import { accountNav, page, viewOf } from './layout.ts';
import { html, section, titled } from './parts.ts';

export const publishing = new Hono<App>();
const fileBox = html`<input type="file" id="file" accept=".zip,application/zip" aria-label="Mod zip"><input type="hidden" name="upload"><div id="file-out" role="status"></div>`;

// ---- uploading a file: it is checked at once, and published later or never
publishing.put('/account/uploads', async (c) => {
  const me = signedIn(c), s = c.get('s'); await limit(c, 'upload', 40, 3600);
  if (!c.req.raw.body) throw new Refused('The file is empty.');
  const u = await receivePackage(s, me, c.req.query('name') ?? '', c.req.raw.body, Number(c.req.header('content-length')) || undefined);
  const known = await s.db.one('select p.slug::text from mod_ids m join projects p using (project_id) where m.identifier = $1', [u.info.id]);
  const own = await ownershipOf(s, me, u.info.id);
  return c.json({ upload: u.upload_id, file: u.file_name, size: u.size_bytes, info: u.info, owner: own, project: own.state === 'yours' ? known?.slug ?? null : null });
});
publishing.post('/account/uploads/:id/owner', async (c) => { const me = signedIn(c), s = c.get('s'); await limit(c, 'owner', 30, 600); return c.json(await ownershipOf(s, me, (await findUpload(s.db, me, c.req.param('id'))).info.id)); });

publishing.get('/account/upload', async (c) => {
  if (!c.get('me')) return c.redirect('/sign-in?next=/account/upload'); if (!isConfirmed(c)) return c.redirect(needsKey(c));
  const v = await viewOf(c), { db } = c.get('s');
  return page(c, { v, title: 'Upload mod', index: false, side: accountNav(c, v), scripts: ['/publish.js'], main: html`${titled('Upload mod', html`<a class="btn" href="/account/import">Import from the Mod DB</a>`)}<form id="declare" method="post" data-kind="new">
${section('File', html`${fileBox}<div id="own" hidden></div>`, `${REQUIRED} ID, version, side and dependencies are read from modinfo.json.`)}
<div id="rest">${programsBox()}${nameBox()}${categoryBox(v)}${sourceBox()}${await gamesBox(db)}${declaration()}${visibilityBox()}
${changelogBox()}${await optionalBoxes(db)}${finish('Publish')}</div></form>` });
});
publishing.post('/account/upload', async (c) => {
  const me = confirmed(c, PUBLISHING), s = c.get('s'), f = await c.req.formData(), u = await findUpload(s.db, me, String(f.get('upload'))), d = readDeclaration(f), details = await readDetails(s.db, f), games = await readVersions(s.db, f), visibility = String(f.get('visibility'));
  await limit(c, 'publish', 30, 3600);
  if (!['published', 'unlisted', 'private'].includes(visibility)) throw new Refused('Visibility has no answer.');
  const own = await ownershipOf(s, me, u.info.id);
  if (own.state === 'taken') throw new Refused(`The mod ID ${u.info.id} belongs to somebody else.`, 409);
  if (own.state === 'yours') throw new Refused(`${u.info.id} is already here. Add a new version to it instead.`, 409);
  if (own.state === 'unknown') throw new Refused(`The official Mod DB did not answer, so it is not known whether ${u.info.id} is in use there. Try again later.`, 409);
  if (own.state === 'official' && !own.proved) throw new Refused(`${u.info.id} is on the official Mod DB. Link your Mod DB account under Import, or add ${own.code} to its description there.`, 409);
  await placeFile(s, u);
  const slug = await s.db.tx(async (t) => {
    const slug = await freeSlug(t, details.name, u.info.id), project = await newProject(t, me, details, u.info.side, slug, own.state === 'official' ? own.official : null);
    if (!await t.one("insert into mod_ids (identifier, state, project_id, claimed_at, spelled) values ($1, 'claimed', $2, now(), nullif($3, $1)) on conflict (identifier) do update set state = 'claimed', project_id = excluded.project_id, claimed_at = now(), spelled = excluded.spelled where mod_ids.state = 'reserved' and mod_ids.project_id is null returning 1", [u.info.id, project, u.info.spelled ?? u.info.id])) throw new Refused(`The mod ID ${u.info.id} belongs to somebody else.`, 409);
    await addRelease(s, t, me, project, u, games, String(f.get('changelog') ?? ''), d, visibility, undefined, readReason(f));
    return slug;
  });
  await s.files.remove(u.object_key); await announceNow(s, (await s.db.one('select project_id from projects where slug = $1', [slug]))!.project_id);  // to nobody: whoever follows it later is not told of this one
  return c.redirect(`/account/mods/${slug}?new=1`, 303);
});

// ---- a new version
publishing.get('/account/mods/:slug/release', async (c) => {
  if (!c.get('me')) return c.redirect(`/sign-in?next=${encodeURIComponent(c.req.path)}`); if (!isConfirmed(c)) return c.redirect(needsKey(c));
  const p = await mine(c); if (p.status === 'draft') return c.redirect(`/account/mods/${p.slug}/finish`);
  const v = await viewOf(c), { db } = c.get('s'), last = (await releasesOf(db, p.id, true)).find((r) => r.state !== 'held'), d = last && await disclosureOf(db, last.release_id), fixed = await correctedOf(db, p.id);
  return page(c, { v, title: `New version of ${p.name}`, index: false, side: accountNav(c, v), scripts: ['/publish.js'], main: html`<p class="crumb"><a href="/account/mods/${p.slug}">${p.name}</a></p><h1>New version</h1><form id="declare" method="post" data-kind="release" data-id="${p.ids.join(' ')}">
${section('File', html`${fileBox}<div id="own" hidden></div>`, last ? `${REQUIRED} Newest here: ${last.version}.` : REQUIRED)}<div id="rest">${programsBox([], last?.program_reason)}${await gamesBox(db)}${changelogBox()}${fixed ? section('AI usage', html`<p><span class="hl">Corrected by a moderator: ${fixed.correction}</span></p>`, 'Applies to new versions. Cannot be changed here.') : declaration({ copies: d && last ? [{ name: last.version, answers: { d, sexual: last.sexual_content } }] : [] })}${finish('Publish')}</div></form>` });
});
publishing.post('/account/mods/:slug/release', async (c) => {
  const me = confirmed(c, PUBLISHING), s = c.get('s'), f = await c.req.formData(), p = await mine(c), u = await findUpload(s.db, me, String(f.get('upload'))), d = f.has('code') ? readDeclaration(f) : await correctedOf(s.db, p.id) ?? readDeclaration(f), games = await readVersions(s.db, f);
  await limit(c, 'publish', 30, 3600);
  if (p.status === 'draft') throw new Refused(`Finish ${p.name} first.`, 409);
  if (!p.ids.some((x) => x.toLowerCase() === u.info.id)) throw new Refused(`This file is ${u.info.spelled ?? u.info.id}. ${p.name} is ${p.ids.join(', ') || 'not a mod'}.`, 409);
  await placeFile(s, u);
  await s.db.tx(async (t) => { await stillMay(t, me, p.id); await addRelease(s, t, me, p.id, u, games, String(f.get('changelog') ?? ''), d, 'published', undefined, readReason(f)); await t.one('update projects set side = $2::text::mod_side where project_id = $1', [p.id, u.info.side]); });
  await s.files.remove(u.object_key); await announceNow(s, p.id);
  return c.redirect(`/mods/${p.slug}/versions`, 303);
});

// ---- pictures
const TYPES: Record<string, string> = { png: 'image/png', jpg: 'image/jpeg', webp: 'image/webp', gif: 'image/gif' };
publishing.put('/account/mods/:slug/images', async (c) => {
  const me = signedIn(c), p = await mine(c), s = c.get('s'); await limit(c, 'image', 120, 3600); if (!c.req.raw.body) throw new Refused('The file is empty.');
  return c.json({ key: await addPicture(s, p.id, c.req.raw.body, Number(c.req.header('content-length')) || undefined, { allow: (t) => stillMay(t, me, p.id) }) });
});
publishing.post('/account/mods/:slug/images/:id/card', async (c) => { const me = signedIn(c), p = await mine(c); await c.get('s').db.tx(async (t) => { await stillMay(t, me, p.id); if (!await t.one('select 1 from project_images where project_id = $1 and image_id = $2', [p.id, Number(c.req.param('id')) || 0])) throw new Refused('Image not found.', 404); await t.one("update project_images set role = 'gallery', hidden = false where project_id = $1 and role = 'card'", [p.id]); await t.one("update project_images set role = 'card' where project_id = $1 and image_id = $2", [p.id, Number(c.req.param('id'))]); await t.one("update projects set moddb_seen = '{\"card\": \"\"}' || moddb_seen where project_id = $1", [p.id]); }); return c.redirect(`/account/mods/${p.slug}`, 303); });
publishing.post('/account/mods/:slug/images/:id/slideshow', async (c) => { const me = signedIn(c), p = await mine(c), show = (await c.req.formData()).get('show') === '1'; await c.get('s').db.tx(async (t) => { await stillMay(t, me, p.id); if (!await t.one("update project_images set hidden = $3 where project_id = $1 and image_id = $2 and role = 'card' returning 1", [p.id, Number(c.req.param('id')) || 0, !show])) throw new Refused('Image not found.', 404); }); return c.redirect(`/account/mods/${p.slug}`, 303); });
publishing.post('/account/mods/:slug/images/:id/remove', async (c) => { const me = signedIn(c), p = await mine(c); await c.get('s').db.tx(async (t) => { await stillMay(t, me, p.id); await t.one('delete from project_images where project_id = $1 and image_id = $2', [p.id, Number(c.req.param('id')) || 0]); await t.one("update project_images set role = 'card' where image_id = (select image_id from project_images where project_id = $1 order by position, image_id limit 1) and not exists (select 1 from project_images where project_id = $1 and role = 'card')", [p.id]); }); return c.redirect(`/account/mods/${p.slug}`, 303); });

// ---- stored files. Their names are their checksums, so they never change and can be kept for ever.
// Only for an hour near the readers, though: one that is removed has to be gone everywhere soon.
const keepForever = { 'cache-control': 'public, max-age=31536000, immutable', 'cloudflare-cdn-cache-control': 'public, max-age=3600' };
/** What belongs to a locked mod or a blocked version is closed to the public. Its team and moderators still see the pictures. */
publishing.get('/images/:key{.+}', async (c) => {
  const s = c.get('s'), me = c.get('me'), key = c.req.param('key'), type = TYPES[key.split('.').pop() ?? '']; if (!type || !/^[a-z0-9/-]+\.[a-z]+$/.test(key)) return c.text('Image not found.', 404);
  const [f, shut] = await Promise.all([s.files.open(`images/${key}`), s.db.one(`select bool_or(p.owner_id = $2 or exists (select 1 from project_members m where m.project_id = p.project_id and m.user_id = $2 and m.accepted_at is not null)) as team from project_images i join projects p using (project_id)
    where i.object_key = $1 or i.small = $1 having bool_and(p.status = 'locked')`, [key, me?.user_id ?? 0])]);
  const no = shut && !shut.team && (me?.role ?? 'user') === 'user'; if (no) await f?.body.cancel(); if (!f || no) return c.text('Image not found.', 404);
  return new Response(f.body, { headers: { 'content-type': type, 'content-length': String(f.size), ...(shut ? { 'cache-control': 'private, no-store' } : keepForever), 'content-security-policy': "default-src 'none'; sandbox" } });
});
publishing.get('/files/:sha/:name', async (c) => {
  const s = c.get('s'), { sha, name } = c.req.param(), key = `files/${sha}/${name}`; if (!/^[\da-f]{64}$/.test(sha) || !/^[A-Za-z0-9][A-Za-z0-9._+-]*$/.test(name)) return c.text('File not found.', 404);
  const [f, shut] = await Promise.all([s.files.open(key), s.db.one("select 1 from release_files f join releases r using (release_id) join projects p using (project_id) where f.object_key = $1 having bool_and(r.state = 'blocked' or p.status = 'locked')", [key])]); if (shut) await f?.body.cancel(); if (!f || shut) return c.text('File not found.', 404);
  return new Response(f.body, { headers: { 'content-type': 'application/zip', 'content-disposition': `attachment; filename="${name}"`, 'content-length': String(f.size), ...keepForever, 'content-security-policy': "default-src 'none'; sandbox" } });
});
