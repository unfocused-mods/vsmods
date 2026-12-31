// Uploading, new versions and editing.
import { Hono } from 'hono';
import { CODE, LICENCES, METHODS, methodsFor, PROVIDERS, QUESTIONS, SEXUAL, SOURCES } from '../catalogue/ai.ts';
import { categories } from '../catalogue/categories.ts';
import { disclosureOf, releasesOf, type Disclosure, type Project } from '../catalogue/project.ts';
import { confirmed, limit, Refused, signedIn, type App, type Ctx } from '../http.ts';
import { unfinishedOf } from '../moddb.ts';
import type { Db } from '../services.ts';
import { addPicture, addRelease, columns, findUpload, finishMod, freeSlug, newProject, ownershipOf, placeFile, readDeclaration, readDetails, readVersions, receivePackage, type Details } from '../publish/publish.ts';
import { accountNav, page, viewOf } from './layout.ts';
import { projectAt } from './mod.ts';
import { attr, chip, day, html, imageUrl, option, section, things, titled, type Html } from './parts.ts';

export const publishing = new Hono<App>();
const REQUIRED = 'Required.';

// ---- the parts of the form
export function declaration(last?: { version: string; d: Disclosure; sexual: string[] | null }): Html {
  const cell = (q: (typeof QUESTIONS)[number], [m, t]: readonly [string, string]) => html`<td><input type="checkbox" name="ai:${q.category}:${q.place}" value="${m}" aria-label="${q.title}: ${t}"></td>`;
  return html`${section('AI usage', html`<p class="apart"><button type="button" class="btn" data-noneai>Set all to No AI</button>${last && html`<button type="button" class="btn" data-lastai="${JSON.stringify({ code: last.d.code, provider: last.d.providers, provider_other: last.d.provider_other, sexual: last.sexual, answers: Object.fromEntries(last.d.answers) })}">Same as ${last.version}</button>`}</p>
<h3 id="code-t">Code</h3><div class="chips" role="radiogroup" aria-labelledby="code-t">${CODE.map(([k, t]) => chip('code', k, t, false, 'radio'))}</div>
<div class="wide"><table class="rules"><thead><tr><th></th>${METHODS.map(([, t]) => html`<th>${t}</th>`)}</tr></thead><tbody>${QUESTIONS.map((q) => html`<tr data-row><td>${q.title}</td>${METHODS.map((m) => (methodsFor(q.category).includes(m) ? cell(q, m) : html`<td></td>`))}</tr>`)}</tbody></table></div>
<div id="who-ai" hidden><h3>AI providers</h3><div class="chips">${PROVIDERS.map(([k, t]) => chip('provider', k, t))}</div><label class="line" id="other-ai" hidden><span>Other provider</span><input name="provider_other" maxlength="100"></label></div>`, REQUIRED)}
${section('Sexual content', html`<div class="chips" id="sexual" role="group" aria-label="Sexual content">${SEXUAL.map(([k, t]) => chip('sexual', k, t))}</div>`, html`${REQUIRED} The mod, its page and its images. Pornography is not allowed: <a href="/policies/content#sexual">Content rules</a>.`)}`;
}
export const sourceBox = (p?: Partial<Project>): Html => html`${section('Source', html`<div class="chips" role="radiogroup" aria-label="Source">${SOURCES.map(([k, t]) => chip('source', k, t, p?.source_access === k, 'radio'))}</div><label class="line" id="repo" ${attr('hidden', p?.source_access !== 'public')}><span>Repository URL</span><input name="source_url" type="url" placeholder="https://" value="${p?.source_url ?? ''}" maxlength="500"></label>`, REQUIRED)}
${section('Licence', html`<select name="licence" aria-label="Licence">${option('', 'Select', p?.licence_spdx ?? '')}${LICENCES.map(([k, t]) => option(k, t, p?.licence_spdx ?? ''))}</select>`, REQUIRED)}`;
export async function categoryOptions(db: Db): Promise<(now: string) => Html> {
  const cats = await categories(db);
  return (now) => html`${cats.sections.map(([t, l]) => html`<optgroup label="${t}">${l.filter((x) => x.id !== 'packs').map((x) => html`${option(x.id, x.title, now)}${cats.parts(x.id).map((s) => option(s.id, `\u2003${s.title}`, now))}`)}</optgroup>`)}`;
}
export const visibilityBox = (now = 'published', archived = false): Html => section('Visibility', html`<div class="chips" role="radiogroup" aria-label="Visibility">${[['published', 'Public'], ['unlisted', 'Unlisted'], ['private', 'Private'], ...(archived ? [['archived', 'Archived']] : [])].map(([k, t]) => chip('visibility', k!, t!, now === k, 'radio'))}</div>`);
export async function detailBoxes(c: Ctx, p?: Partial<Project>): Promise<Html> {
  const { db } = c.get('s'), cats = await categoryOptions(db), tags = await db.all('select name from tags order by lower(name)'), now = p?.category_id ?? '', line = (k: string, t: string, v: string | null | undefined, type = 'url') => html`<label class="line"><span>${t}</span><input name="${k}" type="${type}" value="${v ?? ''}" ${type === 'url' && html`placeholder="https://"`} maxlength="500"></label>`;
  return html`${section('Name and summary', html`<label class="line"><span>Name</span><input name="name" value="${p?.name ?? ''}" maxlength="80"></label><label class="line"><span>Summary</span><input name="summary" value="${p?.summary ?? ''}" maxlength="160"></label>`, REQUIRED)}
${section('Category', html`<select name="category" aria-label="Category">${option('', 'Select', now)}${cats(now)}</select>`, REQUIRED)}
${section('Tags', html`<div class="add"><input list="l-tags" placeholder="Tag" aria-label="Tag" autocomplete="off" data-adds="tag"><button type="button" class="btn" data-add="tag">Add</button></div><datalist id="l-tags">${tags.map((t) => html`<option value="${t.name}">`)}</datalist><div class="picked">${(p?.tags ?? []).map((t) => html`<label class="lim"><input type="checkbox" name="tag" value="${t}" checked hidden>${t}<span aria-hidden="true">×</span></label>`)}</div>`, 'Up to 12.')}
${section('Description', html`<div class="chips" role="radiogroup" aria-label="Format">${chip('format', 'markdown', 'Markdown', p?.body_format !== 'html', 'radio')}${chip('format', 'html', 'HTML', p?.body_format === 'html', 'radio')}</div><textarea name="body" rows="14" aria-label="Description">${p?.body ?? ''}</textarea>`)}
${section('Links', html`${line('issues_url', 'Issues', p?.issues_url)}${line('wiki_url', 'Wiki', p?.wiki_url)}${line('website_url', 'Website', p?.website_url)}${line('donate_url', 'Donate', p?.donate_url)}${line('video_url', 'YouTube video', p?.video_url)}`)}`;
}
async function versionBox(c: Ctx): Promise<Html> {
  const all = await c.get('s').db.all("select version, line, stable from game_versions where version_key[1:2] >= '{1,18}' order by version_key desc"), lines = [...Map.groupBy(all, (v) => v.line as string)], block = ([line, l]: [string, typeof all]) => html`<fieldset class="line-set"><legend>${line}</legend><div class="chips">${l.filter((v) => v.stable || l.every((x) => !x.stable)).map((v) => chip('game', v.version, v.version))}</div></fieldset>`;
  return section('Game version', html`<div id="games">${lines.slice(0, 2).map(block)}<details><summary>Older</summary>${lines.slice(2).map(block)}</details></div>`, REQUIRED);
}
const fileBox = html`<input type="file" id="file" accept=".zip,application/zip" aria-label="Mod zip"><input type="hidden" name="upload"><div id="file-out" role="status"></div>`;
export const finish = (label: string): Html => html`<p class="act publish"><button class="btn go" id="publish" disabled>${label}</button><span id="missing" role="status"></span></p>`;
export const needsKey = (c: Ctx): string => `/confirm?next=${encodeURIComponent(new URL(c.req.url).pathname)}`;
export const isConfirmed = (c: Ctx) => { const m = c.get('me'); return !!m?.strong_until && m.strong_until > new Date(Date.now() + 60_000); };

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
  const v = await viewOf(c);
  return page(c, { v, title: 'Upload mod', index: false, side: accountNav(c, v), scripts: ['/publish.js'], main: html`${titled('Upload mod', html`<a class="btn" href="/account/import">Import from the Mod DB</a>`)}<form id="declare" method="post" data-kind="new">
${section('File', html`${fileBox}<div id="own" hidden></div>`, `${REQUIRED} ID, version, side and dependencies are read from modinfo.json.`)}
<div id="rest">${await detailBoxes(c)}${await versionBox(c)}${section('Changelog', html`<textarea name="changelog" rows="4" maxlength="50000" aria-label="Changelog"></textarea>`, 'Markdown.')}
${visibilityBox()}
${declaration()}${sourceBox()}${finish('Publish')}</div></form>` });
});
publishing.post('/account/upload', async (c) => {
  const me = confirmed(c), s = c.get('s'), f = await c.req.formData(), u = await findUpload(s.db, me, String(f.get('upload'))), d = readDeclaration(f), details = await readDetails(s.db, f), games = await readVersions(s.db, f), visibility = String(f.get('visibility'));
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
    if (!await t.one("insert into mod_ids (identifier, state, project_id, claimed_at) values ($1, 'claimed', $2, now()) on conflict (identifier) do update set state = 'claimed', project_id = excluded.project_id, claimed_at = now() where mod_ids.state = 'reserved' and mod_ids.project_id is null returning 1", [u.info.id, project])) throw new Refused(`The mod ID ${u.info.id} belongs to somebody else.`, 409);
    await addRelease(s, t, me, project, u, games, String(f.get('changelog') ?? ''), d, visibility);
    return slug;
  });
  await s.files.remove(u.object_key);
  return c.redirect(`/account/mods/${slug}?new=1`, 303);
});

// ---- somebody's own mods
export async function mine(c: Ctx, roles = ['owner', 'maintainer']): Promise<Project> { const p = await projectAt(c); if (!p.role || !roles.includes(p.role)) throw new Refused('This is not your mod.', 403); return p; }

publishing.get('/account/mods/:slug/release', async (c) => {
  if (!c.get('me')) return c.redirect(`/sign-in?next=${encodeURIComponent(c.req.path)}`); if (!isConfirmed(c)) return c.redirect(needsKey(c));
  const p = await mine(c); if (p.status === 'draft') return c.redirect(`/account/mods/${p.slug}`);
  const v = await viewOf(c), { db } = c.get('s'), last = (await releasesOf(db, p.id, true))[0], d = last && await disclosureOf(db, last.release_id);
  return page(c, { v, title: `New version of ${p.name}`, index: false, side: accountNav(c, v), scripts: ['/publish.js'], main: html`<p class="crumb"><a href="/account/mods/${p.slug}">${p.name}</a></p><h1>New version</h1><form id="declare" method="post" data-kind="release" data-id="${p.ids.join(' ')}">
${section('File', html`${fileBox}<div id="own" hidden></div>`, last ? `${REQUIRED} Newest here: ${last.version}.` : REQUIRED)}<div id="rest">${await versionBox(c)}${section('Changelog', html`<textarea name="changelog" rows="6" maxlength="50000" aria-label="Changelog"></textarea>`, 'Markdown.')}${declaration(d && last ? { version: last.version, d, sexual: last.sexual_content } : undefined)}${finish('Publish')}</div></form>` });
});
publishing.post('/account/mods/:slug/release', async (c) => {
  const me = confirmed(c), p = await mine(c), s = c.get('s'), f = await c.req.formData(), u = await findUpload(s.db, me, String(f.get('upload'))), d = readDeclaration(f), games = await readVersions(s.db, f);
  await limit(c, 'publish', 30, 3600);
  if (p.status === 'draft') throw new Refused(`Finish ${p.name} first.`, 409);
  if (!p.ids.includes(u.info.id)) throw new Refused(`This file is ${u.info.id}. ${p.name} is ${p.ids.join(', ') || 'not a mod'}.`, 409);
  await placeFile(s, u);
  await s.db.tx(async (t) => { await addRelease(s, t, me, p.id, u, games, String(f.get('changelog') ?? ''), d, 'published'); await t.one('update projects set side = $2::text::mod_side where project_id = $1', [p.id, u.info.side]); });
  await s.files.remove(u.object_key);
  return c.redirect(`/mods/${p.slug}/versions`, 303);
});

publishing.get('/account/mods/:slug', async (c) => {
  if (!c.get('me')) return c.redirect(`/sign-in?next=${encodeURIComponent(c.req.path)}`);
  const p = await mine(c), v = await viewOf(c), { db } = c.get('s'), draft = p.status === 'draft', todo = draft ? (await unfinishedOf(db, p.owner_id)).find((x) => x.id === p.id) : null;
  if (draft && (!todo || todo.reading || todo.held + todo.coming === 0)) return c.redirect(`/account/mods/${p.slug}/import`);  // nothing to answer yet, or only the copy to wait for
  if (draft && !isConfirmed(c)) return c.redirect(needsKey(c));
  const [pictures, releases] = await Promise.all([db.all('select image_id, object_key, role from project_images where project_id = $1 order by role = \'card\' desc, position, image_id', [p.id]), releasesOf(db, p.id, true)]), here = `/account/mods/${p.slug}`;
  const picture = (x: Record<string, any>) => html`<li><img src="${imageUrl(x.object_key)}" alt=""><span>${x.role === 'card' ? html`<b>Thumbnail</b>` : html`<form method="post" action="${here}/images/${x.image_id}/card"><button class="link">Use as thumbnail</button></form>`}</span><form method="post" action="${here}/images/${x.image_id}/remove"><button class="link">Remove</button></form></li>`;
  return page(c, { v, title: `Edit ${p.name}`, index: false, side: accountNav(c, v), scripts: ['/publish.js'], main: html`${titled(p.name, html`<a class="btn" href="/mods/${p.slug}">View</a>${draft ? html`<button class="btn" form="declare" formaction="${here}/discard" formnovalidate>Remove</button>` : html`<a class="btn go" href="${here}/release">New version</a>`}`)}${draft && html`<p class="intro"><span class="hl">Private.</span> Fill in the required fields to finish it.</p>`}${c.req.query('new') && html`<p class="intro"><span class="hl">Published.</span> Add images below.</p>`}
${section('Images', html`${pictures.length > 0 && html`<ul class="pictures">${pictures.map(picture)}</ul>`}<input type="file" id="image" accept="image/png,image/jpeg,image/webp,image/gif" multiple aria-label="Images" data-to="${here}/images"><div id="image-out" role="status"></div>`, 'PNG, JPEG, WebP or GIF, up to 5 MB. The first is the thumbnail.')}
${draft ? html`<form id="declare" method="post" action="${here}" data-kind="finish" ${todo!.compiled ? 'data-compiled' : ''}>${await detailBoxes(c, p)}${sourceBox(p)}${visibilityBox()}${declaration()}${finish('Finish')}</form>` : html`<form id="edit" method="post" action="${here}">${await detailBoxes(c, p)}${sourceBox(p)}
${visibilityBox(p.status, true)}
${section('Obsolete', html`<label class="tick"><input type="checkbox" name="obsolete" value="1" ${attr('checked', p.obsolete)}><span>Obsolete</span></label><label class="line"><span>Reason</span><input name="obsolete_note" maxlength="120" value="${p.obsolete_note}"></label>`)}
${section('Comments', html`<label class="tick"><input type="checkbox" name="comments_open" value="1" ${attr('checked', p.comments_open)}><span>Allow comments</span></label>`)}<p class="act publish"><button class="btn go">Save</button></p></form>`}
${section('Versions', things(releases.map((r) => ({ title: r.version, note: html`${r.public_at ? day(r.public_at) : r.state}${r.retraction && `. Retracted: ${r.retraction}`}`, action: r.state === 'public' ? html`<details class="reply"><summary class="link">Retract</summary><form class="add" method="post" action="${here}/retract"><input type="hidden" name="release" value="${r.release_id}"><input name="reason" required maxlength="300" placeholder="Reason" aria-label="Reason"><button class="btn">Retract</button></form></details>` : '' }))), 'A retracted version stays downloadable. Players are warned.')}` });
});
const saveDetails = (t: Db, id: number, d: Details) => t.one('update projects set name = $2, summary = $3, body = $4, body_format = $5, body_text = $6, tags = $7, category_id = $8, licence_spdx = $9, source_access = $10::text::source_access, source_url = $11, issues_url = $12, wiki_url = $13, website_url = $14, donate_url = $15, video_url = $16 where project_id = $1', [id, ...columns(d), d.category, d.licence, d.source, d.sourceUrl, ...Object.values(d.links)]);
publishing.post('/account/mods/:slug', async (c) => {
  const me = signedIn(c), p = await mine(c), { db } = c.get('s'), f = await c.req.formData(), d = await readDetails(db, f), to = String(f.get('visibility') ?? p.status);
  if (p.status === 'draft') {  // an imported mod: this is where it leaves 'draft'
    confirmed(c); const answers = readDeclaration(f), todo = (await unfinishedOf(db, p.owner_id)).find((x) => x.id === p.id); await limit(c, 'publish', 30, 3600);
    if (!todo || todo.reading) throw new Refused('This mod is still being copied.', 409); if (!['published', 'unlisted', 'private'].includes(to)) throw new Refused('Visibility has no answer.');
    if (d.source === 'in_package' && todo.compiled) throw new Refused('The download holds compiled code, so its source is Public or Closed.');
    await db.tx(async (t) => { if (!await t.one("select 1 from projects where project_id = $1 and status = 'draft' for update", [p.id])) throw new Refused('This mod is finished already.', 409); await saveDetails(t, p.id, d); await finishMod(t, me, p.id, answers, to); });
    return c.redirect(todo.held ? `/mods/${p.slug}` : `/account/mods/${p.slug}/import?open=1`, 303);
  }
  if (!['published', 'unlisted', 'private', 'archived'].includes(to) || p.status === 'locked') throw new Refused('This mod is locked.', 403);
  if (d.source === 'in_package' && await db.one("select 1 from releases where project_id = $1 and state = 'public' and compiled_code is distinct from false limit 1", [p.id])) throw new Refused('The download holds compiled code, so its source is Public or Closed.');
  await db.tx(async (t) => {
    await saveDetails(t, p.id, d);
    await t.one('update projects set status = $2::text::project_status, obsolete = $3, obsolete_note = $4, comments_open = $5 where project_id = $1', [p.id, to, f.get('obsolete') === '1', String(f.get('obsolete_note') ?? '').trim().slice(0, 120), f.get('comments_open') === '1']);
    await t.one("insert into audit_log (actor_id, via, action, subject, subject_id, detail) values ($1, 'session', 'project.edit', 'project', $2, $3::text::jsonb)", [me.user_id, p.id, JSON.stringify({ visibility: to, source: d.source, licence: d.licence })]);
  });
  return c.redirect(`/mods/${p.slug}`, 303);
});
publishing.post('/account/mods/:slug/retract', async (c) => {
  const me = confirmedOr(c), p = await mine(c), { db } = c.get('s'), f = await c.req.formData(), id = Number(f.get('release')), why = String(f.get('reason') ?? '').trim().slice(0, 300); if (!why) throw new Refused('Reason is missing.');
  await db.tx(async (t) => {
    if (!await t.one("update releases set state = 'retracted', retraction = $3 where release_id = $1 and project_id = $2 and state = 'public' returning 1", [id, p.id, why])) throw new Refused('Version not found.', 404);
    await t.one("update projects p set current_release = coalesce((select release_id from releases x where x.project_id = p.project_id and x.state = 'public' order by (x.version_key[4] = 15) desc, x.version_key desc limit 1), current_release) where project_id = $1", [p.id]); await t.one('select refresh_labels($1)', [p.id]);
    await t.one("insert into audit_log (actor_id, via, action, subject, subject_id, detail) values ($1, 'session', 'release.retract', 'release', $2, $3::text::jsonb)", [me.user_id, id, JSON.stringify({ why })]);
  });
  return c.redirect(`/account/mods/${p.slug}`, 303);
});
const confirmedOr = (c: Ctx) => { if (!isConfirmed(c)) throw new Refused('Confirm with a passkey or a two-factor code.', 403); return signedIn(c); };

// ---- pictures
const TYPES: Record<string, string> = { png: 'image/png', jpg: 'image/jpeg', webp: 'image/webp', gif: 'image/gif' };
publishing.put('/account/mods/:slug/images', async (c) => {
  const p = await mine(c, ['owner', 'maintainer', 'contributor']), s = c.get('s'); await limit(c, 'image', 120, 3600); if (!c.req.raw.body) throw new Refused('The file is empty.');
  return c.json({ key: await addPicture(s, p.id, c.req.raw.body, Number(c.req.header('content-length')) || undefined) });
});
publishing.post('/account/mods/:slug/images/:id/card', async (c) => { const p = await mine(c); await c.get('s').db.tx(async (t) => { if (!await t.one('select 1 from project_images where project_id = $1 and image_id = $2', [p.id, Number(c.req.param('id')) || 0])) throw new Refused('Image not found.', 404); await t.one("update project_images set role = 'gallery' where project_id = $1 and role = 'card'", [p.id]); await t.one("update project_images set role = 'card' where project_id = $1 and image_id = $2", [p.id, Number(c.req.param('id'))]); }); return c.redirect(`/account/mods/${p.slug}`, 303); });
publishing.post('/account/mods/:slug/images/:id/remove', async (c) => { const p = await mine(c); await c.get('s').db.tx(async (t) => { await t.one('delete from project_images where project_id = $1 and image_id = $2', [p.id, Number(c.req.param('id')) || 0]); await t.one("update project_images set role = 'card' where image_id = (select image_id from project_images where project_id = $1 order by position limit 1) and not exists (select 1 from project_images where project_id = $1 and role = 'card')", [p.id]); }); return c.redirect(`/account/mods/${p.slug}`, 303); });

// ---- stored files. Their names are their checksums, so they never change and can be kept for ever.
const keepForever = 'public, max-age=31536000, immutable';
publishing.get('/images/:key{.+}', async (c) => {
  const key = c.req.param('key'), type = TYPES[key.split('.').pop() ?? ''], f = type && /^[a-z0-9/-]+\.[a-z]+$/.test(key) ? await c.get('s').files.open(`images/${key}`) : null; if (!f) return c.text('Image not found.', 404);
  return new Response(f.body, { headers: { 'content-type': type!, 'content-length': String(f.size), 'cache-control': keepForever, 'content-security-policy': "default-src 'none'; sandbox" } });
});
publishing.get('/files/:sha/:name', async (c) => {
  const { sha, name } = c.req.param(), f = /^[\da-f]{64}$/.test(sha) && /^[A-Za-z0-9][A-Za-z0-9._+-]*$/.test(name) ? await c.get('s').files.open(`files/${sha}/${name}`) : null; if (!f) return c.text('File not found.', 404);
  return new Response(f.body, { headers: { 'content-type': 'application/zip', 'content-disposition': `attachment; filename="${name}"`, 'content-length': String(f.size), 'cache-control': keepForever, 'content-security-policy': "default-src 'none'; sandbox" } });
});
