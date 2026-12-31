// From an uploaded file to a public release. Every rule that matters is checked again by the database (make_public).
import { officialMod, safeFileName } from '../api/official.ts';
import type { Me } from '../auth/session.ts';
import { CODE, LICENCES, methodsFor, PROVIDERS, QUESTIONS, SEXUAL, SOURCES } from '../catalogue/ai.ts';
import { Refused } from '../http.ts';
import { hex, sha256, utf8 } from '../lib/bytes.ts';
import { formatVersion, parseVersion } from '../lib/version.ts';
import { TooLarge, type Db, type Services } from '../services.ts';
import { scanPackage, type PackageInfo } from './scan.ts';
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
export type Ownership = { state: 'free' | 'yours' } | { state: 'taken' } | { state: 'official'; code: string; name: string; url: string; proved: boolean } | { state: 'unknown' };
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
  return { state: 'official', code, name: o.name, url: `${s.config.official}/show/mod/${o.id}`, proved: o.text.includes(code) };
}

// ---- the form
export interface Declaration { sexual: string[]; code: string; providers: string[]; other: string; notes: string; answers: { category: string; place: string; methods: string[] }[] }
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
  return { sexual, code, providers: used ? providers : [], other: providers.includes('other') && used ? other : '', notes: one(f, 'ai_notes', 1000), answers };
}

export interface Details { name: string; summary: string; category: string; tags: string[]; body: string; format: 'markdown' | 'html'; source: string; sourceUrl: string | null; licence: string; links: Record<'issues_url' | 'wiki_url' | 'website_url' | 'donate_url' | 'video_url', string | null> }
export async function readDetails(db: Db, f: FormData): Promise<Details> {
  const url = (k: string, t: string, https = false) => { const v = one(f, k, 500); if (!v) return null; if (!URL.canParse(v) || !(https ? /^https:$/ : /^https?:$/).test(new URL(v).protocol)) throw new Refused(`${t} has to be an address that starts with https://.`); return new URL(v).href; };
  const name = one(f, 'name', 200), summary = one(f, 'summary', 1000).replace(/\s+/g, ' '), category = one(f, 'category', 60), source = one(f, 'source'), licence = one(f, 'licence'), body = String(f.get('body') ?? ''), format = one(f, 'format') === 'html' ? 'html' : 'markdown';
  if (name.length < 2 || name.length > 80) throw new Refused('Name: 2 to 80 characters.'); if (!summary) throw new Refused('Summary is missing.'); if (summary.length > 160) throw new Refused('Summary: 160 characters at most.');
  if (body.length > 400_000) throw new Refused('The description is too long.'); if (!await db.one('select 1 from categories where category_id = $1', [category])) throw new Refused('Category is missing.');
  if (!SOURCES.some(([k]) => k === source)) throw new Refused('Source has no answer.'); if (!LICENCES.some(([k]) => k === licence)) throw new Refused('Licence has no answer.');
  const sourceUrl = source === 'public' ? url('source_url', 'Repository URL', true) : null; if (source === 'public' && !sourceUrl) throw new Refused('Repository URL is missing.');
  const asked = many(f, 'tag').slice(0, 12), tags = (await db.all('select name from tags where name = any ($1::text[]) order by name', [asked])).map((r) => r.name as string);
  return { name, summary, category, tags, body, format, source, sourceUrl, licence, links: { issues_url: url('issues_url', 'Issues'), wiki_url: url('wiki_url', 'Wiki'), website_url: url('website_url', 'Website'), donate_url: url('donate_url', 'Donate'), video_url: url('video_url', 'Video') } };
}
export async function readVersions(db: Db, f: FormData): Promise<string[]> {
  const v = many(f, 'game').slice(0, 200), known = (await db.all('select version from game_versions where version = any ($1::text[]) order by version_key', [v])).map((r) => r.version as string);
  if (!known.length) throw new Refused('Game version has no answer.'); return known;
}

/** Signed so that a copy from anywhere can be checked: /api/v1/keys has the other half. */
export const signedText = (id: string, version: string, platform: string, sha: Uint8Array): Uint8Array<ArrayBuffer> => utf8(`vsmods release 1\n${id}\n${version}\n${platform}\n${hex(sha)}\n`);

export async function addRelease(s: Services, db: Db, me: Me, project: number, u: Upload, games: string[], changelog: string, d: Declaration, visibility: string): Promise<number> {
  const key = parseVersion(u.info.version)!, version = formatVersion(key), file = `files/${hex(u.sha256)}/${u.file_name}`;
  const sign = new Uint8Array(await crypto.subtle.sign('Ed25519', s.config.signKey.secret, signedText(u.info.id, version, 'any', u.sha256)));
  const r = await db.one('insert into releases (project_id, identifier, version, version_key, changelog_md, compiled_code, published_by, sexual_content) values ($1, $2, $3, $4, $5, $6, $7, $8::text[]) on conflict do nothing returning release_id', [project, u.info.id, version, key, changelog.slice(0, 50_000), u.info.compiled, me.user_id, d.sexual]);
  if (!r) throw new Refused(`Version ${version} is already published. A published file never changes: raise the version in modinfo.json.`, 409);
  const id = r.release_id as number;
  await db.one('insert into release_files (release_id, file_name, object_key, size_bytes, sha256, signature) values ($1, $2, $3, $4, $5, $6)', [id, u.file_name, file, u.size_bytes, u.sha256, sign]);
  await db.one('insert into release_game_versions (release_id, game_version) select $1, unnest($2::text[])', [id, games]);
  await db.one('insert into release_dependencies (release_id, identifier, min_version) select $1, x, v from unnest($2::text[], $3::text[]) as t(x, v) on conflict do nothing', [id, u.info.dependencies.map((x) => x.id), u.info.dependencies.map((x) => x.version)]);
  await db.one('insert into ai_disclosures (release_id, code, providers, provider_other, notes, declared_by) values ($1, $2::text::ai_code_level, $3::text[]::ai_provider[], $4, $5, $6)', [id, d.code, d.providers, d.other, d.notes, me.user_id]);
  for (const a of d.answers) await db.one('insert into ai_answers values ($1, $2, $3, $4::text[]::ai_method[])', [id, a.category, a.place, a.methods]);
  await db.one("insert into scans (release_id, scanner, verdict) values ($1, 'package', 'pass')", [id]);
  try { await db.one('select make_public($1, $2::text::project_status)', [id, visibility]); } catch (e) { if ((e as { code?: string }).code === 'P0001') throw new Refused(sentence((e as Error).message)); throw e; }
  await db.one("insert into audit_log (actor_id, via, action, subject, subject_id, detail) values ($1, 'session', 'release.publish', 'release', $2, $3::text::jsonb)", [me.user_id, id, JSON.stringify({ id: u.info.id, version, sha256: hex(u.sha256) })]);
  await db.one('delete from uploads where upload_id = $1', [u.upload_id]);
  return id;
}
const sentence = (t: string) => `${t[0]!.toUpperCase()}${t.slice(1)}.`;

/** Puts the file at the address it keeps for ever. Before the release exists, so a public release always has its file. */
export async function placeFile(s: Services, u: Upload): Promise<void> { await s.files.copy(u.object_key, `files/${hex(u.sha256)}/${u.file_name}`); }

export async function freeSlug(db: Db, name: string, id: string): Promise<string> {
  const base = (name.toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 50).replace(/-+$/, '') || id).padEnd(2, '0');
  for (const slug of [base, id.length > 1 ? id : `${id}-mod`, ...Array.from({ length: 50 }, (_, i) => `${base}-${i + 2}`)]) if (!await db.one('select 1 from projects where slug = $1 union all select 1 from project_slugs where slug = $1', [slug])) return slug;
  return `${base}-${crypto.randomUUID().slice(0, 8)}`;
}
