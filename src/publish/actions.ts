// Everything an author does to a mod, its versions and its images. The forms on the site, the API and the MCP server all come here, so that none of them can do more than another.
import { stillThere } from '../auth/access.ts';
import { via, type Me } from '../auth/session.ts';
import { releasesOf, type Project, type Release } from '../catalogue/project.ts';
import { atMost, Refused } from '../http.ts';
import { announceNow } from '../notify.ts';
import { onlyChanged } from '../resync.ts';
import type { Db, Services } from '../services.ts';
import { stillMay } from '../team.ts';
import { addRelease, columns, correctedOf, findUpload, freeSlug, newProject, ownershipOf, placeFile, readDeclaration, readDetails, readReason, readVersions, redeclare, settle, type Details } from './publish.ts';

const COMPILED = 'The download holds compiled code, so its source is Public or Closed.';
const log = (t: Db, me: Me, action: string, subject: string, id: number, detail: object) => t.one('insert into audit_log (actor_id, via, action, subject, subject_id, detail) values ($1, $6, $2, $3, $4, $5::text::jsonb)', [me.user_id, action, subject, id, JSON.stringify(detail), via(me)]);
const finished = (p: Project): void => { if (p.status === 'draft') throw new Refused(`Finish ${p.name} first.`, 409); };
const words = (f: FormData, k: string, max: number): string => String(f.get(k) ?? '').trim().slice(0, max);

// ---- publishing
/** Says where it is. */
export async function createMod(s: Services, me: Me, f: FormData): Promise<string> {
  const u = await findUpload(s.db, me, String(f.get('upload'))), d = readDeclaration(f), details = await readDetails(s.db, f), games = await readVersions(s.db, f), visibility = String(f.get('visibility')); await atMost(s, me, 'publish');
  if (!['published', 'unlisted', 'private'].includes(visibility)) throw new Refused('Visibility has no answer.');
  const own = await ownershipOf(s, me, u.info.id);
  if (own.state === 'taken') throw new Refused(`The mod ID ${u.info.id} belongs to somebody else.`, 409);
  if (own.state === 'yours') throw new Refused(`${u.info.id} is already here. Add a new version to it instead.`, 409);
  if (own.state === 'unknown') throw new Refused(`The official Mod DB did not answer, so it is not known whether ${u.info.id} is in use there. Try again later.`, 409);
  if (own.state === 'official' && !own.proved) throw new Refused(`${u.info.id} is on the official Mod DB. Link your Mod DB account under Import, or add ${own.code} to its description there.`, 409);
  await placeFile(s, u);
  const { slug, project } = await s.db.tx(async (t) => {
    await stillThere(t, me);
    const slug = await freeSlug(t, details.name, u.info.id), project = await newProject(t, me, details, u.info.side, slug, own.state === 'official' ? own.official : null);
    if (!await t.one("insert into mod_ids (identifier, state, project_id, claimed_at, spelled) values ($1, 'claimed', $2, now(), nullif($3, $1)) on conflict (identifier) do update set state = 'claimed', project_id = excluded.project_id, claimed_at = now(), spelled = excluded.spelled where mod_ids.state = 'reserved' and mod_ids.project_id is null returning 1", [u.info.id, project, u.info.spelled ?? u.info.id])) throw new Refused(`The mod ID ${u.info.id} belongs to somebody else.`, 409);
    await addRelease(s, t, me, project, u, games, String(f.get('changelog') ?? ''), d, visibility, undefined, readReason(f));
    return { slug, project };
  });
  await s.files.remove(u.object_key); await announceNow(s, project);  // to nobody: whoever follows it later is not told of this one
  return slug;
}
export async function publishVersion(s: Services, me: Me, p: Project, f: FormData): Promise<number> {
  const u = await findUpload(s.db, me, String(f.get('upload'))), d = f.has('code') ? readDeclaration(f) : await correctedOf(s.db, p.id) ?? readDeclaration(f), games = await readVersions(s.db, f); await atMost(s, me, 'publish');
  finished(p); if (!p.ids.some((x) => x.toLowerCase() === u.info.id)) throw new Refused(`This file is ${u.info.spelled ?? u.info.id}. ${p.name} is ${p.ids.join(', ') || 'not a mod'}.`, 409);
  await placeFile(s, u);
  const id = await s.db.tx(async (t) => { await stillMay(t, me, p.id); const id = await addRelease(s, t, me, p.id, u, games, String(f.get('changelog') ?? ''), d, 'published', undefined, readReason(f)); await t.one('update projects set side = $2::text::mod_side where project_id = $1', [p.id, u.info.side]); return id; });
  await s.files.remove(u.object_key); await announceNow(s, p.id); return id;
}

// ---- changing the mod
export const saveDetails = (t: Db, id: number, d: Details) => t.one('update projects set name = $2, summary = $3, body = $4, body_format = $5, body_text = $6, tags = $7, category_id = $8, licence_spdx = $9, source_access = $10::text::source_access, source_url = $11, issues_url = $12, wiki_url = $13, website_url = $14, donate_url = $15, video_url = $16 where project_id = $1', [id, ...columns(d), d.category, d.licence, d.source, d.sourceUrl, ...Object.values(d.links)]);
/** The reason for the executable files of these versions. It can be changed, not taken away. */
async function saveReason(t: Db, project: number, releases: number[], reason: string): Promise<void> {
  if (!await t.one("select 1 from releases where project_id = $1 and release_id = any ($2::bigint[]) and programs <> '{}' limit 1", [project, releases])) return;
  if (!reason) throw new Refused('Executable files: say why the mod needs them.'); await t.one("update releases set program_reason = $3 where project_id = $1 and release_id = any ($2::bigint[]) and programs <> '{}'", [project, releases, reason]);
}
/** What the form shows of a mod, to tell what was changed in it. */
export const openedWith = (p: Record<string, any>) => ({ name: p.name, summary: p.summary, body: `${p.body_format}\n${p.body}`, tags: p.tags, issues_url: p.issues_url, wiki_url: p.wiki_url, website_url: p.website_url, donate_url: p.donate_url, video_url: p.video_url, source_url: p.source_access === 'public' ? p.source_url : null });
/** The version whose labels the mod has. */
export const currentOf = (p: Project, l: Release[]): Release | undefined => l.find((r) => r.release_id === p.current_release) ?? l.find((r) => r.state === 'public');

export async function editMod(s: Services, me: Me, p: Project, f: FormData): Promise<void> {
  const { db } = s, to = p.status === 'locked' ? 'locked' : String(f.get('visibility') ?? p.status); await atMost(s, me, 'edit');
  if (p.source_correction) for (const [k, x] of [['source', p.source_access], ['source_url', p.source_url], ['licence', p.licence_spdx]] as const) f.set(k, x ?? '');
  const d = await readDetails(db, f);
  finished(p); if (!['published', 'unlisted', 'private', 'archived'].includes(to) && p.status !== 'locked') throw new Refused('Visibility has no answer.');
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
    await t.one("update projects set status = case when status = 'locked' or $2::text = 'locked' then status else $2::text::project_status end, obsolete = $3, obsolete_note = $4, comments_open = $5 where project_id = $1", [p.id, to, f.get('obsolete') === '1', words(f, 'obsolete_note', 120), f.get('comments_open') === '1']);
    await log(t, me, 'project.edit', 'project', p.id, { visibility: to, source: d.source, licence: d.licence });
  });
  if (to !== p.status) await announceNow(s, p.id);
}

// ---- changing a version
export async function editVersion(s: Services, me: Me, p: Project, r: Release, f: FormData): Promise<void> {
  const sent = await readVersions(s.db, f), answers = f.has('code') ? readDeclaration(f) : null; if (r.state === 'held') throw new Refused(`Finish ${p.name} first.`, 409); await atMost(s, me, 'edit');
  await s.db.tx(async (t) => {
    await stillMay(t, me, p.id); const now = (await t.one('select changelog_md as log, array(select game_version from release_game_versions g where g.release_id = r.release_id) as games from releases r where release_id = $1', [r.release_id]))!, x = await onlyChanged({ games: sent, log: String(f.get('changelog') ?? '').slice(0, 50_000) }, f.get('was'), { games: now.games as string[], log: now.log as string }), { games } = x;
    await t.one('update releases set changelog_md = $2 where release_id = $1', [r.release_id, x.log]);
    await t.one('delete from release_game_versions where release_id = $1 and game_version <> all ($2::text[])', [r.release_id, games]); await t.one('insert into release_game_versions (release_id, game_version) select $1, unnest($2::text[]) on conflict do nothing', [r.release_id, games]);
    if (answers) await redeclare(t, me, p.id, [r.release_id], answers); if (f.has('program_reason')) await saveReason(t, p.id, [r.release_id], readReason(f));
    await settle(t, p.id); await log(t, me, 'release.edit', 'release', r.release_id, { games });
  });
}
export async function retractVersion(s: Services, me: Me, p: Project, id: number, reason: string): Promise<void> {
  const why = reason.trim().slice(0, 300); if (!why) throw new Refused('Reason is missing.'); await atMost(s, me, 'edit');
  await s.db.tx(async (t) => {
    await stillMay(t, me, p.id); if (!await t.one("update releases set state = 'retracted', retraction = $3 where release_id = $1 and project_id = $2 and state = 'public' returning 1", [id, p.id, why])) throw new Refused('Version not found.', 404);
    await settle(t, p.id); await log(t, me, 'release.retract', 'release', id, { why });
  });
}
export async function restoreVersion(s: Services, me: Me, p: Project, id: number): Promise<void> {
  await atMost(s, me, 'edit');
  await s.db.tx(async (t) => {
    await stillMay(t, me, p.id); if (!await t.one("update releases set state = 'public', retraction = null where release_id = $1 and project_id = $2 and state = 'retracted' returning 1", [id, p.id])) throw new Refused('Version not found.', 404);
    await settle(t, p.id); await log(t, me, 'release.restore', 'release', id, {});
  });
}

// ---- images
const NONE = 'Image not found.';
export async function useAsThumbnail(s: Services, me: Me, p: Project, image: number): Promise<void> {
  await atMost(s, me, 'edit');
  await s.db.tx(async (t) => {
    await stillMay(t, me, p.id); if (!await t.one('select 1 from project_images where project_id = $1 and image_id = $2', [p.id, image])) throw new Refused(NONE, 404);
    await t.one("update project_images set role = 'gallery', hidden = false where project_id = $1 and role = 'card' and image_id <> $2", [p.id, image]); await t.one("update project_images set role = 'card' where project_id = $1 and image_id = $2", [p.id, image]);
    await t.one("update projects set moddb_seen = '{\"card\": \"\"}' || moddb_seen where project_id = $1", [p.id]);
  });
}
export async function showInSlideshow(s: Services, me: Me, p: Project, image: number, show: boolean): Promise<void> {
  await atMost(s, me, 'edit'); await s.db.tx(async (t) => {
    await stillMay(t, me, p.id); const is = await t.one('select role::text from project_images where project_id = $1 and image_id = $2', [p.id, image]); if (!is) throw new Refused(NONE, 404);
    if (is.role === 'card') await t.one('update project_images set hidden = $2 where image_id = $1', [image, !show]); else if (!show) throw new Refused('Only the thumbnail can be hidden from the slideshow.', 409);
  });
}
/** The next one becomes the thumbnail when that was it. False: it was not there. */
export async function removePicture(s: Services, me: Me, p: Project, image: number): Promise<boolean> {
  await atMost(s, me, 'edit');
  return s.db.tx(async (t) => {
    await stillMay(t, me, p.id); if (!await t.one('delete from project_images where project_id = $1 and image_id = $2 returning 1', [p.id, image])) return false;
    await t.one("update project_images set role = 'card' where image_id = (select image_id from project_images where project_id = $1 order by position, image_id limit 1) and not exists (select 1 from project_images where project_id = $1 and role = 'card')", [p.id]); return true;
  });
}
