// From an uploaded file to a public release. Every rule that matters is checked again by the database (make_public).
import { plainLine } from '../lib/tell.ts';
import { officialMod, safeFileName } from '../api/official.ts';
import { via, type Me } from '../auth/session.ts';
import { CODE, LICENCES, methodsFor, PROVIDERS, QUESTIONS, SEXUAL, SOURCES } from '../catalogue/ai.ts';
import { Refused } from '../http.ts';
import { hex, sha256, utf8 } from '../lib/bytes.ts';
import { descriptionHtml, plainText } from '../lib/markdown.ts';
import { compareVersions, formatVersion, parseVersion } from '../lib/version.ts';
import { isTheirs } from '../moddb.ts';
import { TooLarge, type Db, type Services } from '../services.ts';
import { readPicture, scanPackage, type PackageInfo } from './scan.ts';
import { BadZip } from './zip.ts';

export interface Upload { upload_id: string; file_name: string; object_key: string; size_bytes: number; sha256: Uint8Array; info: PackageInfo }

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
export async function findUpload(db: Db, me: Me, id: string): Promise<Upload> {
  const u = /^[\da-f-]{36}$/.test(id) && await db.one<Upload>("select upload_id, file_name, object_key, size_bytes, sha256, info from uploads where upload_id = $1 and user_id = $2 and kind = 'package'", [id, me.user_id]);
  if (!u) throw new Refused('Choose the file again.'); return u;
}

// ---- who may use a mod id
export type Ownership = { state: 'free' | 'yours' } | { state: 'taken' } | { state: 'official'; official: Official; code: string; name: string; url: string; proved: boolean } | { state: 'unknown' };
/** What an author puts in the mod's description on the official site to show that both accounts are theirs. */
export const proofCode = async (user: number, id: string): Promise<string> => `vsmods-${hex(await sha256(`own:${user}:${id}`)).slice(0, 12)}`;

export async function ownershipOf(s: Services, me: Me, id: string): Promise<Ownership> {
  const m = await s.db.one("select m.state::text, m.project_id, p.owner_id, exists (select 1 from project_members x where x.project_id = m.project_id and x.user_id = $2 and x.role = 'maintainer' and x.accepted_at is not null) as team from mod_ids m left join projects p using (project_id) where identifier = $1", [id, me.user_id]);
  if (m?.project_id) return { state: Number(m.owner_id) === me.user_id || m.team ? 'yours' : 'taken' };
  if (m?.state === 'disputed' || m?.state === 'retired') return { state: 'taken' };
  const o = await officialMod(s, id), code = await proofCode(me.user_id, id);
  if (o === null) return { state: 'unknown' };
  if (o === 'none') return m ? { state: 'taken' } : { state: 'free' };  // once held there, and removed: not free for anybody
  await s.db.one("insert into mod_ids (identifier, state, official_id) values ($1, 'reserved', $2) on conflict (identifier) do update set official_id = excluded.official_id where mod_ids.official_id is null", [id, o.id]);
  return { state: 'official', official: { id: o.id, page: o.page }, code, name: o.name, url: officialUrl(s, o.page), proved: o.text.includes(code) || await isTheirs(s, me.user_id, o.id) };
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
export function readName(f: FormData): { name: string; summary: string } {
  const name = plainLine(one(f, 'name', 200)), summary = one(f, 'summary', 1000).replace(/\s+/g, ' ');
  if (name.length < 2 || name.length > 80) throw new Refused('Name: 2 to 80 characters.'); if (!summary) throw new Refused('Summary is missing.'); if (summary.length > 160) throw new Refused('Summary: 160 characters at most.');
  return { name, summary };
}

/** What is null has no answer yet. Only an imported mod starts out like that. */
export interface Basics { category: string | null; source: string | null; sourceUrl: string | null; licence: string | null }
export interface Details extends Basics { name: string; summary: string; tags: string[]; body: string; format: 'markdown' | 'html'; links: Record<'issues_url' | 'wiki_url' | 'website_url' | 'donate_url' | 'video_url', string | null> }
const address = (f: FormData, k: string, t: string, https = false): string | null => { const v = one(f, k, 4000); if (!v) return null; if (v.length > 2000) throw new Refused(`${t} is too long.`); if (!URL.canParse(v) || !(https ? /^https:$/ : /^https?:$/).test(new URL(v).protocol)) throw new Refused(`${t} has to be an address that starts with https://.`); return new URL(v).href; };
/** Category, source and licence. */
export async function readBasics(db: Db, f: FormData): Promise<Basics> {
  const category = one(f, 'category', 60), source = one(f, 'source'), licence = one(f, 'licence');
  if (!await db.one('select 1 from categories where category_id = $1', [category])) throw new Refused('Category is missing.');
  if (!SOURCES.some(([x]) => x === source)) throw new Refused('Source has no answer.'); if (!LICENCES.some(([x]) => x === licence)) throw new Refused('Licence has no answer.');
  const sourceUrl = source === 'public' ? address(f, 'source_url', 'Repository URL', true) : null; if (source === 'public' && !sourceUrl) throw new Refused('Repository URL is missing.');
  return { category, source, sourceUrl, licence };
}
export async function readDetails(db: Db, f: FormData): Promise<Details> {
  const url = (k: string, t: string) => address(f, k, t);
  const { name, summary } = readName(f), body = String(f.get('body') ?? ''), format = one(f, 'format') === 'html' ? 'html' : 'markdown';
  if (body.length > 400_000) throw new Refused('The description is too long.'); const basics = await readBasics(db, f);
  const asked = many(f, 'tag').slice(0, 12), tags = (await db.all('select name from tags where name = any ($1::text[]) order by name', [asked])).map((r) => r.name as string);
  return { ...basics, name, summary, tags, body, format, links: { issues_url: url('issues_url', 'Issues'), wiki_url: url('wiki_url', 'Wiki'), website_url: url('website_url', 'Website'), donate_url: url('donate_url', 'Donate'), video_url: url('video_url', 'Video') } };
}
export async function readVersions(db: Db, f: FormData): Promise<string[]> {
  const v = many(f, 'game').slice(0, 200), known = (await db.all('select version from game_versions where version = any ($1::text[]) order by version_key', [v])).map((r) => r.version as string);
  if (!known.length) throw new Refused('Game version has no answer.'); return known;
}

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

/** Signed so that a copy from anywhere can be checked: /api/v1/keys has the other half. */
export const signedText = (id: string, version: string, platform: string, sha: Uint8Array): Uint8Array<ArrayBuffer> => utf8(`vsmods release 1\n${id}\n${version}\n${platform}\n${hex(sha)}\n`);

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
async function makePublic(db: Db, releases: number[], visibility: string): Promise<void> {
  try { await db.one('select count(make_public(r, $2::text::project_status)) from unnest($1::bigint[]) as r', [releases, visibility]); } catch (e) { if ((e as { code?: string }).code === 'P0001') throw new Refused(sentence((e as Error).message)); throw e; }
}
/** What was copied from another site keeps the days it came out there. */
const keepDates = (db: Db, project: number) => db.one("update projects p set (published_at, updated_at) = (select min(public_at), max(public_at) from releases r where r.project_id = p.project_id and r.state = 'public') where project_id = $1", [project]);

const NO_REASON = 'Executable files: say why the mod needs them.';
/** The author has answered for versions that were imported without answers. They leave 'held', and what is still being copied follows. */
export async function finishMod(t: Db, me: Me, project: number, d: Declaration, visibility: string, reason: string): Promise<void> {
  const held = await t.all("select release_id, identifier, version, public_at, programs from releases where project_id = $1 and state = 'held' order by version_key", [project]), ids = held.map((r) => Number(r.release_id));
  const later = await t.all("update imports set detail = detail || jsonb_build_object('declaration', $2::text::jsonb, 'visibility', $3::text, 'reason', $4::text) where project_id = $1 and kind = 'file' and state <> 'done' returning state", [project, JSON.stringify(d), visibility, reason]);
  if (!held.length) { if (!later.some((x) => x.state === 'waiting')) throw new Refused('No version of this mod was copied.', 409); return; }
  if (held.some((r) => r.programs.length)) { if (!reason) throw new Refused(NO_REASON); await t.one("update releases set program_reason = $2 where release_id = any ($1::bigint[]) and programs <> '{}'", [ids, reason]); }
  await declare(t, me, project, ids, d); await makePublic(t, ids, visibility);
  await t.one('update releases r set public_at = x.at from unnest($1::bigint[], $2::timestamptz[]) as x(id, at) where r.release_id = x.id and x.at is not null', [ids, held.map((r) => r.public_at?.toISOString() ?? null)]); await keepDates(t, project);
  await t.one("insert into audit_log (actor_id, via, action, subject, subject_id, detail) select $1, $5, 'release.publish', 'release', x.r, jsonb_build_object('id', x.i, 'version', x.v) from unnest($2::bigint[], $3::text[], $4::text[]) as x(r, i, v)", [me.user_id, ids, held.map((r) => r.identifier), held.map((r) => r.version), via(me)]);
}

/** The mod as its versions have it: which one is offered, for which games, and with which labels. */
export async function settle(t: Db, project: number): Promise<void> {
  await t.one(`update projects p set current_release = coalesce((select release_id from releases x where x.project_id = p.project_id and x.state = 'public' order by (x.version_key[4] = 15) desc, x.version_key desc limit 1), current_release),
    game_lines = coalesce((select array_agg(distinct v.line) from releases x join release_game_versions g using (release_id) join game_versions v on v.version = g.game_version where x.project_id = p.project_id and x.state = 'public'), game_lines) where project_id = $1`, [project]);
  await t.one('select refresh_labels($1)', [project]);
}

/** Other answers for versions that are out already. The log keeps the old ones, and the page says when they were changed. With `correction` a moderator
 *  gives them: they stay. Says which versions have other answers now. */
export async function redeclare(t: Db, me: Me, project: number, releases: number[], d: Declaration, correction = ''): Promise<string[]> {
  const all = await t.all(`select r.release_id, r.version, r.sexual_content as sexual, x.code::text, x.providers::text[] as providers, x.provider_other as other, x.notes, x.correction, (select jsonb_object_agg(a.category || ':' || a.place, a.methods) from ai_answers a where a.release_id = r.release_id) as answers
    from releases r join ai_disclosures x using (release_id) where r.project_id = $1 and r.release_id = any ($2::bigint[]) and r.state <> 'held' for update of r`, [project, releases]);
  const had = correction ? all : all.filter((r) => !r.correction); if (all.length && !had.length) throw new Refused('A moderator corrected these answers, so they cannot be changed here.', 403);
  const plain = (x: { sexual: string[]; code: string; providers: string[]; other: string; answers: Record<string, string[]> }) => JSON.stringify([[...x.sexual].sort(), x.code, [...x.providers].sort(), x.other, QUESTIONS.map((q) => [...x.answers[`${q.category}:${q.place}`] ?? []].sort())]);
  const now = plain({ ...d, answers: Object.fromEntries(d.answers.map((a) => [`${a.category}:${a.place}`, a.methods])) }), other = had.filter((r) => plain({ sexual: r.sexual ?? [], code: r.code, providers: r.providers, other: r.other, answers: r.answers ?? {} }) !== now || (d.notes !== undefined && d.notes !== r.notes)), ids = other.map((r) => Number(r.release_id)); if (!ids.length) return [];
  await t.one('update releases set sexual_content = $2::text[] where release_id = any ($1::bigint[])', [ids, d.sexual]);
  await t.one('update ai_disclosures set code = $2::text::ai_code_level, providers = $3::text[]::ai_provider[], provider_other = $4, notes = coalesce($7, notes), declared_by = case when $6 then declared_by else $5::bigint end, changed_at = now() where release_id = any ($1::bigint[])', [ids, d.code, d.providers, d.other, me.user_id, !!correction, d.notes ?? null]);
  if (correction) await t.one('update ai_disclosures set correction = $2, corrected_by = $3 where release_id = any ($1::bigint[])', [ids, correction, me.user_id]);
  await t.one('insert into ai_answers select r, x.category, x.place, x.methods::ai_method[] from unnest($1::bigint[]) as r cross join jsonb_to_recordset($2::text::jsonb) as x(category text, place text, methods text[]) on conflict (release_id, category, place) do update set methods = excluded.methods', [ids, JSON.stringify(d.answers)]);
  await t.one("insert into audit_log (actor_id, via, action, subject, subject_id, detail) select $1, $3, 'disclosure.change', 'release', x.id, x.was from jsonb_to_recordset($2::text::jsonb) as x(id bigint, was jsonb)", [me.user_id, JSON.stringify(other.map(({ release_id, correction: _, version: _v, ...was }) => ({ id: Number(release_id), was }))), via(me)]);
  await t.one('select refresh_labels($1)', [project]); return other.map((r) => r.version as string);
}

/** Without a declaration the version is held: it is stored, and nobody but its author can open it. */
export async function addRelease(s: Services, db: Db, me: Me, project: number, u: Upload, games: string[], changelog: string, d: Declaration | null, visibility: string, at?: string, reason = '', /** The address of the file, where it stays on the Mod DB. */ there = ''): Promise<number> {
  const programs = u.info.programs ?? []; if (d && programs.length && !reason) throw new Refused(NO_REASON);
  const key = parseVersion(u.info.version)!, version = formatVersion(key), sign = await signatureOf(s, u.info.id, version, u.sha256);
  const r = await db.one('insert into releases (project_id, identifier, version, version_key, changelog_md, compiled_code, published_by, programs, program_reason, published_via, built) values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11::text::jsonb) on conflict do nothing returning release_id', [project, u.info.id, version, key, changelog.slice(0, 50_000), u.info.compiled, me.user_id, programs, programs.length ? reason : '', me.access?.kind === 'ci' ? 'oidc' : me.access ? 'token' : 'web', me.built ? JSON.stringify(me.built) : null]);
  if (!r) throw new Refused(`Version ${version} is already published. A published file never changes: raise the version in modinfo.json.`, 409);
  const id = r.release_id as number;
  await db.one('insert into release_files (release_id, file_name, object_key, size_bytes, sha256, signature) values ($1, $2, $3, $4, $5, $6)', [id, u.file_name, there || placeOf(u), u.size_bytes, u.sha256, sign]);
  await db.one('insert into release_game_versions (release_id, game_version) select $1, unnest($2::text[])', [id, games]);
  if (u.info.spelled) await db.one('update mod_ids set spelled = nullif($2, $1) where identifier = $1', [u.info.id, u.info.spelled]);  // as the newest file writes it
  await depend(db, id, u);
  await db.one("insert into scans (release_id, scanner, verdict) values ($1, 'package', 'pass')", [id]);
  if (d) { await declare(db, me, project, [id], d); await makePublic(db, [id], visibility); } else await db.one("update releases set state = 'held' where release_id = $1", [id]);
  if (at) { await db.one('update releases set public_at = $2 where release_id = $1', [id, at]); if (d) await keepDates(db, project); }
  await db.one("insert into audit_log (actor_id, via, action, subject, subject_id, detail) values ($1, $5, $4, 'release', $2, $3::text::jsonb)", [me.user_id, id, JSON.stringify({ id: u.info.id, version, sha256: hex(u.sha256) }), d ? 'release.publish' : 'release.hold', via(me)]);
  await db.one('delete from uploads where upload_id = $1', [u.upload_id]);
  return id;
}
const placeOf = (u: Upload): string => `files/${hex(u.sha256)}/${u.file_name}`;
const signatureOf = async (s: Services, id: string, version: string, sha: Uint8Array): Promise<Uint8Array> => new Uint8Array(await crypto.subtle.sign('Ed25519', s.config.signKey.secret, signedText(id, version, 'any', sha)));
const depend = (db: Db, release: number, u: Upload) => db.one('insert into release_dependencies (release_id, identifier, min_version, spelled) select $1, x, v, nullif(w, x) from unnest($2::text[], $3::text[], $4::text[]) as t(x, v, w) on conflict do nothing', [release, u.info.dependencies.map((x) => x.id), u.info.dependencies.map((x) => x.version), u.info.dependencies.map((x) => x.spelled ?? x.id)]);

/** A version that came from the Mod DB gets its file from there again: to keep a copy here (`there` is empty), or because its author put another one in its place there.
 *  Only a version whose file is there can get another one. One that is kept here never changes. */
export async function changeFile(s: Services, t: Db, me: Me, project: number, release: number, u: Upload, there: string): Promise<void> {
  const r = await t.one("select r.identifier, r.version, r.version_key, r.program_reason, r.state::text, f.sha256, f.object_key, p.source_access::text as source from releases r join release_files f on f.release_id = r.release_id and f.platform = 'any' join projects p using (project_id) where r.project_id = $1 and r.release_id = $2 for update of r", [project, release]);
  if (!r || r.state === 'blocked') throw new Refused('This version is not here any more.', 404); const programs = u.info.programs ?? [];
  if (hex(r.sha256) !== hex(u.sha256)) {
    if (!/^https:/.test(r.object_key)) throw new Refused('The file there is another one. The copy on vsmods stays.', 409);
    if (u.info.id !== r.identifier || compareVersions(parseVersion(u.info.version)!, r.version_key) !== 0) throw new Refused(`The file there is ${u.info.id} ${u.info.version} now.`, 409);
    if (programs.length && !r.program_reason && r.state !== 'held') throw new Refused('The file there holds executable files now. Publish it as a new version.', 409);
    if (u.info.compiled && r.source === 'in_package') throw new Refused('The file there holds compiled code now, so its source is Public or Closed.', 409);
    await t.one("update releases set programs = $2, program_reason = case when $2::text[] = '{}' then '' else program_reason end, compiled_code = $3 where release_id = $1", [release, programs, u.info.compiled]); await t.one('delete from release_dependencies where release_id = $1', [release]); await depend(t, release, u);
  }
  await t.one("update release_files set file_name = $2, object_key = $3, size_bytes = $4, sha256 = $5, signature = $6 where release_id = $1 and platform = 'any'", [release, u.file_name, there || placeOf(u), u.size_bytes, u.sha256, await signatureOf(s, r.identifier, r.version, u.sha256)]);
  await t.one("insert into audit_log (actor_id, via, action, subject, subject_id, detail) values ($1, $4, 'release.file', 'release', $2, $3::text::jsonb)", [me.user_id, release, JSON.stringify({ sha256: hex(u.sha256), was: hex(r.sha256), ...(there ? { there } : {}) }), via(me)]);
}
const sentence = (t: string) => `${t[0]!.toUpperCase()}${t.slice(1)}.`;

/** Puts the file at the address it keeps for ever. Before the release exists, so a public release always has its file. If nothing comes of it, the hour's work takes it away again. */
export async function placeFile<T>(s: Services, u: Upload, then: () => Promise<T>): Promise<T> {
  await taken(s, placeOf(u)); await s.files.copy(u.object_key, placeOf(u)); try { return await then(); } catch (e) { await unused(s, placeOf(u)); throw e; }
}
/** Something is stored at this address again, so it is not waiting to be removed any more. */
const taken = (s: Services, key: string): Promise<unknown> => s.db.one('delete from file_removals where object_key = $1', [key]);
const unused = (s: Services, key: string): Promise<unknown> => s.db.one('insert into file_removals (object_key) values ($1) on conflict do nothing', [key]).catch((e: unknown) => console.error('file', e));

/** Never the mod ID of another mod, here or on the official Mod DB: programs find mods by either. */
export async function freeSlug(db: Db, name: string, id: string): Promise<string> {
  const base = (name.toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 50).replace(/-+$/, '') || id).padEnd(2, '0').replace(/^\d+$/, 'mod-$&');  // a number alone is the number of a mod
  for (const slug of [base, id.length > 1 && !/^\d+$/.test(id) ? id : `${id}-mod`, ...Array.from({ length: 50 }, (_, i) => `${base}-${i + 2}`)]) if (!await db.one('select 1 from projects where slug = $1 union all select 1 from project_slugs where slug = $1 union all select 1 from mod_ids where identifier = $1 and identifier <> $2', [slug, id])) return slug;
  return `${base}-${crypto.randomUUID().slice(0, 8)}`;
}
