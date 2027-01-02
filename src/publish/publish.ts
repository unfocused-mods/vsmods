// From a file on the Mod DB to a public release. Every rule that matters is checked again by the database (make_public).
import { safeFileName } from '../api/official.ts';
import { via, type Me } from '../auth/session.ts';
import { CODE, LICENCES, methodsFor, PROVIDERS, QUESTIONS, SEXUAL, SOURCES } from '../catalogue/ai.ts';
import { Refused } from '../http.ts';
import { hex } from '../lib/bytes.ts';
import { descriptionHtml, plainText } from '../lib/markdown.ts';
import { compareVersions, formatVersion, parseVersion } from '../lib/version.ts';
import { TooLarge, type Db, type Services } from '../services.ts';
import { readPicture, scanPackage, type PackageInfo } from './scan.ts';
import { BadZip } from './zip.ts';

export interface Upload { upload_id: string; file_name: string; object_key: string; size_bytes: number; sha256: Uint8Array; info: PackageInfo }

/** A file is read once, to check it. It is not kept: `remove` it afterwards. */
export async function receivePackage(s: Services, me: Me, name: string, body: ReadableStream<Uint8Array>, size?: number): Promise<Upload> {
  const file = safeFileName(name)?.replace(/[^A-Za-z0-9._+-]+/g, '_').replace(/^[^A-Za-z0-9]+/, '').slice(-150), key = `uploads/${crypto.randomUUID()}.zip`;
  if (!file || !/^[A-Za-z0-9].*\.zip$/i.test(file)) throw new Refused('The file has to be a zip.');
  let got: { size: number; sha256: Uint8Array };
  try { got = await s.files.put(key, body, s.config.maxFile, size); } catch (e) { if (e instanceof TooLarge) throw new Refused(`The file is larger than ${Math.round(s.config.maxFile / 1024 ** 2)} MB.`, 413); throw e; }
  try {
    const info = await scanPackage((at, n) => s.files.read(key, at, n), got.size);
    return (await s.db.one<Upload>('insert into uploads (user_id, kind, file_name, object_key, size_bytes, sha256, info) values ($1, \'package\', $2, $3, $4, $5, $6::text::jsonb) returning upload_id, file_name, object_key, size_bytes, sha256, info', [me.user_id, file.replace(/\.zip$/i, '.zip'), key, got.size, got.sha256, JSON.stringify(info)]))!;
  } catch (e) { await s.files.remove(key); if (e instanceof BadZip) throw new Refused(e.message); throw e; }
}

// ---- the form
export interface Declaration { sexual: string[]; code: string; providers: string[]; other: string; /** Nothing: not asked. */ notes?: string; answers: { category: string; place: string; methods: string[] }[] }
const one = (f: FormData, k: string, max = 500) => String(f.get(k) ?? '').trim().slice(0, max), many = (f: FormData, k: string) => [...new Set(f.getAll(k).map(String))];

export function readDeclaration(f: FormData): Declaration {
  const code = one(f, 'code'), providers = many(f, 'provider').filter((x) => PROVIDERS.some(([k]) => k === x)), other = one(f, 'provider_other', 100);
  if (!CODE.some(([k]) => k === code)) throw new Refused('AI usage: Code has no answer.');
  const answers = QUESTIONS.map(({ category, place, title }) => {
    const methods = many(f, `ai:${category}:${place}`), allowed = methodsFor(category).map(([k]) => k as string);
    if (!methods.length) throw new Refused(`AI usage: ${title} has no answer.`);
    if (methods.some((m) => !allowed.includes(m)) || (methods.includes('none') && methods.length > 1)) throw new Refused(`AI usage: ${title} has answers that contradict each other.`);
    return { category, place, methods };
  }), used = code !== 'none' || answers.some((a) => a.methods[0] !== 'none');
  if (used && !providers.length) throw new Refused('AI usage: name the providers.');
  if (providers.includes('other') && !other) throw new Refused('AI usage: name the other provider.');
  const sexual = many(f, 'sexual');
  if (!sexual.length) throw new Refused('Sexual content has no answer.');
  if (sexual.some((x) => !SEXUAL.some(([k]) => k === x)) || (sexual.includes('none') && sexual.length > 1)) throw new Refused('Sexual content has answers that contradict each other.');
  return { sexual, code, providers: used ? providers : [], other: providers.includes('other') && used ? other : '', ...(f.has('ai_notes') ? { notes: one(f, 'ai_notes', 1000) } : {}), answers };
}

/** Why a mod holds executable files. Asked only where there are some. */
export const readReason = (f: FormData): string => one(f, 'program_reason', 500);
/** What is null has no answer yet. Only an imported mod starts out like that. */
export interface Basics { category: string | null; source: string | null; sourceUrl: string | null; licence: string | null }
export interface Details extends Basics { name: string; summary: string; tags: string[]; body: string; format: 'markdown' | 'html'; links: Record<'issues_url' | 'wiki_url' | 'website_url' | 'donate_url' | 'video_url', string | null> }
const address = (f: FormData, k: string, t: string, https = false): string | null => { const v = one(f, k, 4000); if (!v) return null; if (v.length > 2000) throw new Refused(`${t} is too long.`); if (!URL.canParse(v) || !(https ? /^https:$/ : /^https?:$/).test(new URL(v).protocol)) throw new Refused(`${t} has to be an address that starts with https://.`); return new URL(v).href; };
/** Category, source and licence. */
export async function readBasics(db: Db, f: FormData, /** The repository that is named on the Mod DB. It is the one that is used. */ link: string | null = null): Promise<Basics> {
  const category = one(f, 'category', 60), source = one(f, 'source'), licence = one(f, 'licence');
  if (!await db.one('select 1 from categories where category_id = $1', [category])) throw new Refused('Category is missing.');
  if (!SOURCES.some(([x]) => x === source)) throw new Refused('Source has no answer.'); if (!LICENCES.some(([x]) => x === licence)) throw new Refused('Licence has no answer.');
  const sourceUrl = source === 'public' ? link ?? address(f, 'source_url', 'Repository URL', true) : null; if (source === 'public' && !sourceUrl) throw new Refused('Repository URL is missing.');
  return { category, source, sourceUrl, licence };
}
/** The one link that the Mod DB has no place for. */
export const readDonate = (f: FormData): string | null => address(f, 'donate_url', 'Donate');
/** A mod on the official site: its number, and the number of its page. */
export interface Official { id: number; page: number }
export const officialUrl = (s: Services, page: number): string => `${s.config.official}/show/mod/${page}`;
/** One comment there. */
export const commentUrl = (s: Services, page: number, comment: number): string => `${officialUrl(s, page)}#cmt-${comment}`;
export const columns = (d: Details) => [d.name, d.summary, d.body, d.format, plainText(descriptionHtml(d.body, d.format)).slice(0, 200_000), d.tags];
/** A draft. Its first release puts it on the site. */
export async function newProject(t: Db, me: Me, d: Details, side: string | null, slug: string, official: Official | null): Promise<number> {
  return (await t.one(`insert into projects (kind, owner_id, category_id, slug, name, summary, body, body_format, body_text, tags, side, licence_spdx, source_access, source_url, issues_url, wiki_url, website_url, donate_url, video_url, official_id, official_page)
    values ('mod', $1, $2, $3, $4, $5, $6, $7, $8, $9, $10::text::mod_side, $11, $12::text::source_access, $13, $14, $15, $16, $17, $18, case when not exists (select 1 from projects where official_id = $19::int) then $19::int end, $20) returning project_id`, [me.user_id, d.category, slug, ...columns(d), side, d.licence, d.source, d.sourceUrl, ...Object.values(d.links), official?.id ?? null, official?.page ?? null]))!.project_id as number;
}

const IMAGES = 30;
/** Lists show a smaller copy, of an animated picture only where it is wider than 640 pixels: the copy does not move. Where it cannot be made, they show the picture itself, and it is tried again a week later. */
export async function smaller(s: Services, image: number): Promise<void> {
  if (!s.shrink) return; const p = await s.db.one('update project_images set small_tried_at = now() where image_id = $1 returning object_key', [image]), f = p && await s.files.open(`images/${p.object_key}`).catch(() => null); if (!f) return;
  const made = await s.shrink(f.body); if (!made || made.length >= f.size) return;
  const key = `small/${String(p.object_key).split('.')[0]}.webp`; await taken(s, `images/${key}`); await s.files.put(`images/${key}`, made, s.config.maxImage); if (!await s.db.one('update project_images set small = $2 where image_id = $1 returning 1', [image, key])) await unused(s, `images/${key}`);
}
export async function addPicture(s: Services, project: number, body: ReadableStream<Uint8Array>, size?: number, o: { position?: number; /** Its address on the Mod DB. */ from?: string; /** So many go away when it comes. */ more?: number; /** As a thumbnail it is not among the pictures on the page of the mod. */ hidden?: boolean; /** True: it becomes the thumbnail. */ allow?: (t: Db) => Promise<unknown> } = {}): Promise<string> {
  const room = async (db: Db) => { if ((await db.one('select count(*)::int as n from project_images where project_id = $1', [project]))!.n >= IMAGES + (o.more ?? 0)) throw new Refused(`${IMAGES} images at most.`); }; await room(s.db);
  const part = `uploads/${crypto.randomUUID()}`; let got: { size: number; sha256: Uint8Array };
  try { got = await s.files.put(part, body, s.config.maxImage, size); } catch (e) { if (e instanceof TooLarge) throw new Refused('The image is larger than 5 MB.', 413); throw e; }
  try {
    const k = readPicture(await s.files.read(part, 0, Math.min(got.size, 256 * 1024))); if (!k) throw new Refused('That is not a PNG, JPEG, WebP or GIF of a usable size.');
    const key = `${hex(got.sha256)}.${k.type}`; await taken(s, `images/${key}`); await s.files.copy(part, `images/${key}`);
    const id = await s.db.tx(async (t) => {
      const card = await (o.allow?.(t) ?? t.one('select 1 from projects where project_id = $1 for update', [project]).then(() => false));  // and locks the mod, so that two sent at once do not both become the thumbnail, or go over the limit
      await room(t);
      if (card === true) await t.one("update project_images set role = 'gallery', hidden = false where project_id = $1 and role = 'card'", [project]);
      return (await t.one("insert into project_images (project_id, object_key, role, position, width, height, moddb_url, hidden) select $1, $2, case when x.had then 'gallery' else 'card' end, x.place, $3, $4, $6, $7 and not x.had from (select count(*) filter (where role = 'card') > 0 as had, coalesce($5::int, max(position) + 1, 1) as place from project_images where project_id = $1) x returning image_id", [project, key, k.width, k.height, o.position ?? null, o.from ?? null, !!o.hidden]))!.image_id as number;
    }).catch(async (e: unknown) => { await unused(s, `images/${key}`); throw e; });
    if (k.width > 640 || k.type !== 'gif') await smaller(s, id).catch((e: unknown) => console.error('image', e));  // the hour's work tries again
    return key;
  } finally { await s.files.remove(part); }
}

/** What a moderator corrected stays for new versions too, until a moderator lets go of it: the answers of the newest version, where it was corrected. */
export async function correctedOf(db: Db, project: number, except: number[] = []): Promise<(Declaration & { correction: string; by: number }) | null> {
  const x = await db.one(`select r.sexual_content as sexual, x.code::text, x.providers::text[] as providers, x.provider_other as other, x.notes, x.correction, x.corrected_by as by, (select jsonb_agg(jsonb_build_object('category', a.category, 'place', a.place, 'methods', a.methods)) from ai_answers a where a.release_id = r.release_id) as answers
    from releases r join ai_disclosures x using (release_id) where r.project_id = $1 and r.release_id <> all ($2::bigint[]) order by r.version_key desc limit 1`, [project, except]);
  return x?.correction ? { ...x, answers: x.answers ?? [] } as Declaration & { correction: string; by: number } : null;
}
/** One set of answers, for one version or for many. */
async function declare(db: Db, me: Me, project: number, releases: number[], given: Declaration): Promise<void> {
  const fixed = await correctedOf(db, project, releases), d = fixed ?? given;
  await db.one('update releases set sexual_content = $2::text[] where release_id = any ($1::bigint[])', [releases, d.sexual]);
  await db.one('insert into ai_disclosures (release_id, code, providers, provider_other, notes, declared_by, correction, corrected_by) select r, $2::text::ai_code_level, $3::text[]::ai_provider[], $4, $5, $6, $7, $8 from unnest($1::bigint[]) as r', [releases, d.code, d.providers, d.other, d.notes ?? '', me.user_id, fixed?.correction ?? null, fixed?.by ?? null]);
  await db.one('insert into ai_answers select r, x.category, x.place, x.methods::ai_method[] from unnest($1::bigint[]) as r cross join jsonb_to_recordset($2::text::jsonb) as x(category text, place text, methods text[])', [releases, JSON.stringify(d.answers)]);
}
async function makePublic(db: Db, releases: number[]): Promise<void> {
  try { await db.one('select count(make_public(r)) from unnest($1::bigint[]) as r', [releases]); } catch (e) { if ((e as { code?: string }).code === 'P0001') throw new Refused(sentence((e as Error).message)); throw e; }
}
/** A mod came out, and was last updated, on the days that the Mod DB says. */
export const keepDates = (db: Db, project: number) => db.one("update projects p set (published_at, updated_at) = (select coalesce(min(public_at), p.published_at), coalesce(max(public_at), p.updated_at) from releases r where r.project_id = p.project_id and r.state = 'public') where project_id = $1", [project]);

const NO_REASON = 'Executable files: say why the mod needs them.';
/** The author has answered for versions that were imported without answers. They leave 'held', and what is still being copied follows. */
export async function finishMod(t: Db, me: Me, project: number, d: Declaration, reason: string): Promise<void> {
  const held = await t.all("select release_id, identifier, version, public_at, programs from releases where project_id = $1 and state = 'held' order by version_key", [project]), ids = held.map((r) => Number(r.release_id));
  const later = await t.all("update imports set detail = detail || jsonb_build_object('declaration', $2::text::jsonb, 'reason', $3::text) where project_id = $1 and kind = 'file' and state <> 'done' and not detail ? 'again' returning state", [project, JSON.stringify(d), reason]);
  if (!held.length) { if (!later.some((x) => x.state === 'waiting')) throw new Refused('No version of this mod was copied.', 409); return; }
  if (held.some((r) => r.programs.length)) { if (!reason) throw new Refused(NO_REASON); await t.one("update releases set program_reason = $2 where release_id = any ($1::bigint[]) and programs <> '{}'", [ids, reason]); }
  await declare(t, me, project, ids, d); await makePublic(t, ids);
  await t.one('update releases r set public_at = x.at from unnest($1::bigint[], $2::timestamptz[]) as x(id, at) where r.release_id = x.id and x.at is not null', [ids, held.map((r) => r.public_at?.toISOString() ?? null)]); await keepDates(t, project);
  await t.one("insert into audit_log (actor_id, via, action, subject, subject_id, detail) select $1, $5, 'release.publish', 'release', x.r, jsonb_build_object('id', x.i, 'version', x.v) from unnest($2::bigint[], $3::text[], $4::text[]) as x(r, i, v)", [me.user_id, ids, held.map((r) => r.identifier), held.map((r) => r.version), via(me)]);
}

/** The mod as its versions have it: which one is offered, for which games, and with which labels. */
export async function settle(t: Db, project: number): Promise<void> {
  await t.one(`update projects p set current_release = coalesce((select release_id from releases x where x.project_id = p.project_id and x.state = 'public' order by (x.version_key[4] = 15) desc, x.version_key desc limit 1), current_release, (select release_id from releases x where x.project_id = p.project_id and x.state in ('retracted', 'blocked') order by x.version_key desc limit 1)),
    game_lines = coalesce((select array_agg(distinct v.line) from releases x join release_game_versions g using (release_id) join game_versions v on v.version = g.game_version where x.project_id = p.project_id and x.state = 'public'), game_lines) where project_id = $1`, [project]);
  await t.one('select refresh_labels($1)', [project]);
}

/** Other answers for versions that are out already. The log keeps the old ones, and the page says when they were changed. With `correction` a moderator
 *  gives them: they stay. Says which versions have other answers now. */
export async function redeclare(t: Db, me: Me, project: number, releases: number[], d: Declaration, correction = '', /** Answers that are the same are answers too, for a version that had them from the one before. */ confirmed = false): Promise<string[]> {
  const all = await t.all(`select r.release_id, r.version, r.sexual_content as sexual, x.code::text, x.providers::text[] as providers, x.provider_other as other, x.notes, x.correction, x.carried_from, (select jsonb_object_agg(a.category || ':' || a.place, a.methods) from ai_answers a where a.release_id = r.release_id) as answers
    from releases r join ai_disclosures x using (release_id) where r.project_id = $1 and r.release_id = any ($2::bigint[]) and r.state <> 'held' for update of r`, [project, releases]);
  const had = correction ? all : all.filter((r) => !r.correction); if (all.length && !had.length) throw new Refused('A moderator corrected these answers, so they cannot be changed here.', 403);
  const plain = (x: { sexual: string[]; code: string; providers: string[]; other: string; answers: Record<string, string[]> }) => JSON.stringify([[...x.sexual].sort(), x.code, [...x.providers].sort(), x.other, QUESTIONS.map((q) => [...x.answers[`${q.category}:${q.place}`] ?? []].sort())]);
  const now = plain({ ...d, answers: Object.fromEntries(d.answers.map((a) => [`${a.category}:${a.place}`, a.methods])) }), other = had.filter((r) => plain({ sexual: r.sexual ?? [], code: r.code, providers: r.providers, other: r.other, answers: r.answers ?? {} }) !== now || (d.notes !== undefined && d.notes !== r.notes)), ids = other.map((r) => Number(r.release_id));
  if (confirmed && !correction) await confirm(t, me, project, had.map((r) => Number(r.release_id)).filter((id) => !ids.includes(id))); if (!ids.length) return [];
  await t.one('update releases set sexual_content = $2::text[] where release_id = any ($1::bigint[])', [ids, d.sexual]);
  // What is said about AI stays said for the version before, when only the sexual content is another.
  const ai = confirmed || correction ? ids : other.filter((r) => !r.carried_from || plain({ sexual: d.sexual, code: r.code, providers: r.providers, other: r.other, answers: r.answers ?? {} }) !== now || (d.notes !== undefined && d.notes !== r.notes)).map((r) => Number(r.release_id));
  await t.one('update ai_disclosures set code = $2::text::ai_code_level, providers = $3::text[]::ai_provider[], provider_other = $4, notes = coalesce($7, notes), declared_by = case when $6 then declared_by else $5::bigint end, changed_at = case when carried_from is not null and not $6 then null else now() end, declared_at = case when carried_from is not null and not $6 then now() else declared_at end, carried_from = null where release_id = any ($1::bigint[])', [ai, d.code, d.providers, d.other, me.user_id, !!correction, d.notes ?? null]);
  if (correction) await t.one('update ai_disclosures set correction = $2, corrected_by = $3 where release_id = any ($1::bigint[])', [ids, correction, me.user_id]);
  await t.one('insert into ai_answers select r, x.category, x.place, x.methods::ai_method[] from unnest($1::bigint[]) as r cross join jsonb_to_recordset($2::text::jsonb) as x(category text, place text, methods text[]) on conflict (release_id, category, place) do update set methods = excluded.methods', [ids, JSON.stringify(d.answers)]);
  await t.one("insert into audit_log (actor_id, via, action, subject, subject_id, detail) select $1, $3, 'disclosure.change', 'release', x.id, x.was from jsonb_to_recordset($2::text::jsonb) as x(id bigint, was jsonb)", [me.user_id, JSON.stringify(other.map(({ release_id, correction: _, version: _v, carried_from: _c, ...was }) => ({ id: Number(release_id), was }))), via(me)]);
  await t.one('select refresh_labels($1)', [project]); return other.map((r) => r.version as string);
}

/** The answers that these versions had from the one before are right for them too. Says for how many that was open. */
export async function confirm(t: Db, me: Me, project: number, releases: number[] | null = null): Promise<number> {
  const l = await t.all("update ai_disclosures a set carried_from = null, declared_by = $2, declared_at = now(), changed_at = null from releases r, (select release_id, carried_from as was from ai_disclosures) b where r.release_id = a.release_id and b.release_id = a.release_id and r.project_id = $1 and a.carried_from is not null and ($3::bigint[] is null or a.release_id = any ($3::bigint[])) returning a.release_id as id, b.was", [project, me.user_id, releases]);
  if (l.length) await t.one("insert into audit_log (actor_id, via, action, subject, subject_id, detail) select $1, $3, 'disclosure.confirm', 'release', x.id, jsonb_build_object('from', x.was) from jsonb_to_recordset($2::text::jsonb) as x(id bigint, was text)", [me.user_id, JSON.stringify(l.map((r) => ({ id: Number(r.id), was: r.was }))), via(me)]); return l.length;
}

/** Without a declaration the version is held: nobody but its author can open it. */
export async function addRelease(db: Db, me: Me, project: number, u: Upload, games: string[], changelog: string, d: Declaration | null, at: string, reason: string, /** The address of the file on the Mod DB. */ url: string): Promise<number> {
  const programs = u.info.programs ?? []; if (d && programs.length && !reason) throw new Refused(NO_REASON);
  const key = parseVersion(u.info.version)!, version = formatVersion(key);
  const r = await db.one('insert into releases (project_id, identifier, version, version_key, changelog_md, compiled_code, published_by, programs, program_reason) values ($1, $2, $3, $4, $5, $6, $7, $8, $9) on conflict do nothing returning release_id', [project, u.info.id, version, key, changelog.slice(0, 50_000), u.info.compiled, me.user_id, programs, programs.length ? reason : '']);
  if (!r) throw new Refused(`Version ${version} is here already.`, 409);
  const id = r.release_id as number;
  await db.one('insert into release_files (release_id, file_name, object_key, size_bytes, sha256) values ($1, $2, $3, $4, $5)', [id, u.file_name, url, u.size_bytes, u.sha256]);
  await db.one('insert into release_game_versions (release_id, game_version) select $1, unnest($2::text[])', [id, games]);
  if (u.info.spelled) await db.one('update mod_ids set spelled = nullif($2, $1) where identifier = $1', [u.info.id, u.info.spelled]);  // as the newest file writes it
  await depend(db, id, u);
  await db.one("insert into scans (release_id, scanner, verdict) values ($1, 'package', 'pass')", [id]);
  if (d) { await declare(db, me, project, [id], d); await makePublic(db, [id]); } else await db.one("update releases set state = 'held' where release_id = $1", [id]);
  await db.one('update releases set public_at = $2 where release_id = $1', [id, at]); if (d) await keepDates(db, project);
  await db.one("insert into audit_log (actor_id, via, action, subject, subject_id, detail) values ($1, $5, $4, 'release', $2, $3::text::jsonb)", [me.user_id, id, JSON.stringify({ id: u.info.id, version, sha256: hex(u.sha256) }), d ? 'release.publish' : 'release.hold', via(me)]);
  await db.one('delete from uploads where upload_id = $1', [u.upload_id]);
  return id;
}
const depend = (db: Db, release: number, u: Upload) => db.one('insert into release_dependencies (release_id, identifier, min_version, spelled) select $1, x, v, nullif(w, x) from unnest($2::text[], $3::text[], $4::text[]) as t(x, v, w) on conflict do nothing', [release, u.info.dependencies.map((x) => x.id), u.info.dependencies.map((x) => x.version), u.info.dependencies.map((x) => x.spelled ?? x.id)]);

/** The file of a version is another one there now, or it was kept here until now. It has to be the same mod and version. True: its author has to answer for it again, and until then nobody else can open the version. */
export async function changeFile(t: Db, me: Me, project: number, release: number, u: Upload, url: string): Promise<boolean> {
  const r = await t.one("select r.identifier, r.version, r.version_key, r.program_reason, r.state::text, f.sha256, p.source_access::text as source, a.correction from releases r join release_files f on f.release_id = r.release_id and f.platform = 'any' join projects p using (project_id) left join ai_disclosures a on a.release_id = r.release_id where r.project_id = $1 and r.release_id = $2 for update of r", [project, release]);
  if (!r || r.state === 'blocked') throw new Refused('This version is not here any more.', 404); const programs = u.info.programs ?? []; let open = false;
  if (hex(r.sha256) !== hex(u.sha256)) {
    if (u.info.id !== r.identifier || compareVersions(parseVersion(u.info.version)!, r.version_key) !== 0) throw new Refused(`The file there is ${u.info.id} ${u.info.version} now.`, 409);
    open = r.state === 'public' && ((programs.length > 0 && !r.program_reason) || (u.info.compiled && r.source === 'in_package')); if (open && r.correction) throw new Refused('The file there is another one, and a moderator corrected the answers for this version.', 409);
    // It is not public any more by the time that its executable files are written down: the database wants a reason for those of a public one.
    if (open) { await t.one('delete from ai_answers where release_id = $1', [release]); await t.one('delete from ai_disclosures where release_id = $1', [release]); await t.one("update releases set state = 'held' where release_id = $1", [release]); }
    await t.one("update releases set programs = $2, program_reason = case when $2::text[] = '{}' then '' else program_reason end, compiled_code = $3 where release_id = $1", [release, programs, u.info.compiled]); await t.one('delete from release_dependencies where release_id = $1', [release]); await depend(t, release, u);
    if (open) { await settle(t, project); await keepDates(t, project); }
  }
  await t.one("update release_files set file_name = $2, object_key = $3, size_bytes = $4, sha256 = $5 where release_id = $1 and platform = 'any'", [release, u.file_name, url, u.size_bytes, u.sha256]);
  await t.one("insert into audit_log (actor_id, via, action, subject, subject_id, detail) values ($1, $4, 'release.file', 'release', $2, $3::text::jsonb)", [me.user_id, release, JSON.stringify({ sha256: hex(u.sha256), was: hex(r.sha256), there: url }), via(me)]); return open;
}
const sentence = (t: string) => `${t[0]!.toUpperCase()}${t.slice(1)}.`;

/** Something is stored at this address again, so it is not waiting to be removed any more. */
const taken = (s: Services, key: string): Promise<unknown> => s.db.one('delete from file_removals where object_key = $1', [key]);
const unused = (s: Services, key: string): Promise<unknown> => s.db.one('insert into file_removals (object_key) values ($1) on conflict do nothing', [key]).catch((e: unknown) => console.error('file', e));

/** Never the mod ID of another mod, here or on the official Mod DB: programs find mods by either. */
export async function freeSlug(db: Db, name: string, id: string): Promise<string> {
  const base = (name.toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 50).replace(/-+$/, '') || id).padEnd(2, '0').replace(/^\d+$/, 'mod-$&');  // a number alone is the number of a mod
  for (const slug of [base, id.length > 1 && !/^\d+$/.test(id) ? id : `${id}-mod`, ...Array.from({ length: 50 }, (_, i) => `${base}-${i + 2}`)]) if (!await db.one('select 1 from projects where slug = $1 union all select 1 from project_slugs where slug = $1 union all select 1 from mod_ids where identifier = $1 and identifier <> $2', [slug, id])) return slug;
  return `${base}-${crypto.randomUUID().slice(0, 8)}`;
}
