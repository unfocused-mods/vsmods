// The official Mod DB: who somebody is there, which mods are theirs, and copying one here.
import type { Me } from './auth/session.ts';
import { Refused } from './http.ts';
import { hex, utf8 } from './lib/bytes.ts';
import { plainText } from './lib/markdown.ts';
import { parseVersion } from './lib/version.ts';
import { addPicture, addRelease, freeSlug, newProject, placeFile, receivePackage, type Declaration, type Details } from './publish/publish.ts';
import type { Db, Services } from './services.ts';

const NO_ANSWER = 'The Mod DB did not answer. Try again later.';
/** An answer, or null when the site is not reached or fails. */
async function get(s: Services, path: string, ms = 10_000): Promise<Response | null> {
  try { const r = await s.fetch(`${s.config.official}${path}`, { headers: { 'user-agent': 'vsmods' }, signal: AbortSignal.timeout(ms) }); return r.ok ? r : null; } catch { return null; }
}
const json = async (s: Services, path: string, ms?: number): Promise<any> => { try { return await (await get(s, path, ms))?.json() ?? null; } catch { return null; } };

// ---- people. A name there is not unique and can change. The profile's address is the account.
export interface Person { hash: string; name: string }
const isHash = (h: string) => /^[\da-f]{20}$/.test(h) && !/^0+$/.test(h);  // twenty zeros open somebody's page

/** Everybody there with this name. Null: no answer. */
async function peopleNamed(s: Services, name: string): Promise<Person[] | null> {
  const l = await json(s, `/api/v2/users/by-name/${encodeURIComponent(name)}?limit=50`); if (!l || typeof l !== 'object') return null;
  return Object.entries(l).map(([h, n]) => ({ hash: h.toLowerCase(), name: String(n) })).filter((p) => isHash(p.hash) && p.name.toLowerCase() === name.toLowerCase());
}
/** Who holds this name there. 'unknown': it was taken when the list was last read, and the site does not answer now. */
export async function holdersOf(s: Services, name: string): Promise<Person[] | 'unknown'> {
  return await peopleNamed(s, name) ?? (await s.db.one("select 1 from official_names where name_hash = sha256(convert_to(lower($1::text), 'UTF8'))", [name]) ? 'unknown' : []);
}

/** What somebody puts in their bio there. It is for one person here and one name there, and says nothing about either. */
export async function bioCode(s: Services, who: string | number, name: string): Promise<string> {
  return `vsmods-${hex(new Uint8Array(await crypto.subtle.sign('HMAC', s.config.addressKey, utf8(`moddb|${who}|${name.toLowerCase()}`)))).slice(0, 12)}`;
}
/** Which of these people has the code in their bio. The page's description holds the start of the bio and nothing else; the page itself also shows what others wrote. */
export async function whoHas(s: Services, people: Person[], code: string): Promise<{ person: Person; page: string } | null> {
  let answers = 0;
  for (const person of people) {
    const page = await (await get(s, `/show/user/${person.hash}`))?.text(); if (page === undefined) continue; answers++;
    const bio = /<meta property="og:description" content="([^"]*)"/.exec(page.slice(0, page.indexOf('</head>')))?.[1] ?? '';
    if (bio.includes(code) && !/<h2>[^\n]*\[currently restricted\]/.test(page)) return { person, page };
  }
  if (!answers) throw new Refused(NO_ANSWER, 409); return null;
}

/** The number by which their mods are listed. The site gives it only in a list of everybody, where two people can have one name. */
async function numberOf(s: Services, p: Person, page?: string): Promise<number | null> {
  const l = (await json(s, '/api/authors', 30_000))?.authors; if (!Array.isArray(l)) return null;
  const same = l.filter((a) => a.name === p.name && Number.isSafeInteger(Number(a.userid))).map((a) => Number(a.userid)); if (same.length < 2) return same[0] ?? null;
  const shown = page ?? await (await get(s, `/show/user/${p.hash}`))?.text() ?? '';
  for (const n of same) if ((await modsOf(s, n))?.some((m) => shown.includes(`/show/mod/${m.asset}"`) || (m.alias && shown.includes(`"/${m.alias}"`)))) return n;
  return null;
}

export interface Linked extends Person { number: number | null }
export async function linkedTo(s: Services, user: number): Promise<Linked | null> {
  const u = await s.db.one("select subject, label, number from user_identities where user_id = $1 and provider = 'moddb'", [user]); if (!u) return null;
  const p = { hash: u.subject as string, name: u.label as string }; let number = u.number as number | null;
  if (number === null && (number = await numberOf(s, p)) !== null) await s.db.one("update user_identities set number = $2 where user_id = $1 and provider = 'moddb'", [user, number]);
  return { ...p, number };
}
export async function link(s: Services, db: Db, user: number, { person, page }: { person: Person; page: string }): Promise<void> {
  await db.one("delete from user_identities where user_id = $1 and provider = 'moddb' and subject <> $2", [user, person.hash]);
  if (!await db.one("insert into user_identities (provider, subject, user_id, label, number) values ('moddb', $1, $2, $3, $4) on conflict (provider, subject) do update set label = excluded.label, number = excluded.number, verified_at = now() where user_identities.user_id = excluded.user_id returning 1", [person.hash, user, person.name, await numberOf(s, person, page)])) throw new Refused('That Mod DB account is linked to another vsmods account.', 409);
  await db.one("insert into audit_log (actor_id, via, action, subject, subject_id, detail) values ($1, 'session', 'user.link', 'user', $1, $2::text::jsonb)", [user, JSON.stringify({ moddb: person.name })]);
}

// ---- mods
export interface TheirMod { id: number; asset: number; alias: string; name: string; summary: string; ids: string[]; type: string; downloads: number; updated: string }
/** The mods that somebody owns there. Those where they are only on the team are not in it. Null: no answer. */
export async function modsOf(s: Services, number: number): Promise<TheirMod[] | null> {
  const key = `moddb:mods:${number}`, kept = await s.cache.get<TheirMod[]>(key); if (kept) return kept;
  const l = (await json(s, `/api/mods?author=${number}`))?.mods; if (!Array.isArray(l)) return null;
  const mods = l.filter((m) => Number.isSafeInteger(Number(m.modid))).map((m) => ({ id: Number(m.modid), asset: Number(m.assetid), alias: String(m.urlalias ?? ''), name: String(m.name ?? ''), summary: String(m.summary ?? ''), ids: (Array.isArray(m.modidstrs) ? m.modidstrs : []).map((x: unknown) => String(x).toLowerCase()), type: String(m.type ?? ''), downloads: Number(m.downloads) || 0, updated: utc(m.lastreleased) }));
  await s.cache.put(key, mods, 120); return mods;
}
/** Whether this person has shown that the mod there is theirs. */
export async function isTheirs(s: Services, user: number, mod: number): Promise<boolean> {
  const me = await linkedTo(s, user); return !!me?.number && !!(await modsOf(s, me.number))?.some((m) => m.id === mod);
}

export interface TheirRelease { n: number; id: string; version: string; games: string[]; file: string; url: string; log: string; at: string; problem: string }
export interface TheirPage { id: number; page: number; name: string; summary: string; text: string; side: string; type: string; tags: string[]; links: Record<'source' | 'issues' | 'wiki' | 'website' | 'video', string>; images: string[]; releases: TheirRelease[] }
const utc = (d: unknown): string => { const t = Date.parse(`${String(d ?? '').replace(' ', 'T')}Z`); return new Date(Number.isNaN(t) ? 0 : t).toISOString(); };

export async function readMod(s: Services, mine: TheirMod): Promise<TheirPage> {
  const m = (await json(s, `/api/mod/${mine.id}`))?.mod; if (!m || Number(m.modid) !== mine.id) throw new Refused(NO_ANSWER, 409);
  const known = new Set((await s.db.all('select version from game_versions')).map((r) => r.version as string)), host = new URL(s.config.official).hostname, theirs = `.${host.split('.').slice(1).join('.')}`;
  // Files are fetched only from the Mod DB and its file server, whatever its answer says.
  const from = (u: unknown): string => { const x = typeof u === 'string' && URL.canParse(u) ? new URL(u) : null; return x?.protocol === 'https:' && (x.hostname === host || x.hostname.endsWith(theirs)) ? x.href : ''; }, web = (u: unknown): string => (typeof u === 'string' && URL.canParse(u) && /^https?:$/.test(new URL(u).protocol) ? u : '');
  const seen = new Set<string>(), releases = (Array.isArray(m.releases) ? m.releases as any[] : []).slice(0, 500).map((r): TheirRelease => {
    const version = String(r.modversion ?? ''), file = String(r.filename ?? ''), url = from(r.mainfile), games = (Array.isArray(r.tags) ? r.tags : []).map((x: unknown) => String(x).replace(/^v/, '')).filter((x: string) => known.has(x)), key = parseVersion(version)?.join('.') ?? '';
    const problem = !key ? 'Version not readable' : !/\.zip$/i.test(file) ? 'Not a zip' : !url ? 'No file' : !games.length ? 'No supported game version' : seen.has(key) ? 'Listed twice' : ''; if (!problem) seen.add(key);
    return { n: Number(r.releaseid), id: String(r.modidstr ?? '').toLowerCase(), version, games, file, url, log: plainText(String(r.changelog ?? '')).slice(0, 50_000), at: utc(r.created), problem };
  });
  const images = [...new Set([m.logofiledb || m.logofile, ...(Array.isArray(m.screenshots) ? m.screenshots as any[] : []).map((x) => x.mainfile)].map(from).filter(Boolean))].slice(0, 30);
  return { id: mine.id, page: mine.asset, name: String(m.name ?? ''), summary: mine.summary, text: String(m.text ?? ''), side: ['client', 'server'].includes(m.side) ? m.side : 'both', type: String(m.type ?? ''), tags: (Array.isArray(m.tags) ? m.tags : []).map(String), images, releases,
    links: { source: web(m.sourcecodeurl), issues: web(m.issuetrackerurl), wiki: web(m.wikiurl), website: web(m.homepageurl), video: web(m.trailervideourl) } };
}

// ---- copying
interface FileDetail { id: string; official: number; games: string[]; log: string; at: string; visibility: string; declaration: Declaration }

/** Writes down what is to be copied. The mod is a draft until its first file is here. Without details, versions are added to the mod that is here already. */
export async function startImport(s: Services, me: Me, mod: TheirPage, picked: TheirRelease[], details: Details | null, declaration: Declaration, visibility: string): Promise<string> {
  const { slug, ids } = await s.db.tx(async (t) => {
    const had = await t.one('select project_id, slug::text, owner_id from projects where official_id = $1', [mod.id]);
    if (had ? Number(had.owner_id) !== me.user_id || details : !details) throw new Refused(had ? `${mod.name} is already here.` : 'This mod is not here yet.', 409);
    const slug = had ? had.slug as string : await freeSlug(t, details!.name, picked[0]!.id || 'mod'), project = had ? had.project_id as number : await newProject(t, me, details!, mod.side, slug, { id: mod.id, page: mod.page });
    const rows = [...picked.map((r, i) => ({ kind: 'file', position: i, url: r.url, file: r.file, detail: { id: r.id, official: mod.id, games: r.games, log: r.log, at: r.at, visibility, declaration } satisfies FileDetail })), ...(had ? [] : mod.images.map((url, i) => ({ kind: 'image', position: i, url, file: decodeURIComponent(new URL(url).pathname.split('/').pop()!), detail: {} })))];
    await t.one("delete from imports where project_id = $1 and kind = 'file' and state = 'failed' and file_name = any ($2::text[])", [project, picked.map((r) => r.file)]);
    const added = await t.all('insert into imports (project_id, user_id, kind, position, url, file_name, detail) select $1, $2, x.kind, x.position, x.url, x.file, x.detail from jsonb_to_recordset($3::text::jsonb) as x(kind text, position int, url text, file text, detail jsonb) order by x.kind, x.position returning import_id', [project, me.user_id, JSON.stringify(rows)]);
    await t.one("insert into audit_log (actor_id, via, action, subject, subject_id, detail) values ($1, 'session', 'project.import', 'project', $2, $3::text::jsonb)", [me.user_id, project, JSON.stringify({ moddb: mod.id, versions: picked.length })]);
    return { slug, ids: added.map((x) => Number(x.import_id)) };
  });
  await s.copyLater(ids); return slug;
}

const TRIES = 3;
/** Copies one file or image. A fault that may pass is thrown, so that whatever runs this tries again. */
export async function copyOne(s: Services, id: number): Promise<void> {
  const j = await s.db.one("update imports set tries = tries + 1, started_at = now() where import_id = $1 and state = 'waiting' and (started_at is null or started_at < now() - interval '15 minutes') returning project_id, user_id, kind, position, url, file_name, detail, tries", [id]); if (!j) return;
  try {
    const r = await s.fetch(j.url, { headers: { 'user-agent': 'vsmods', 'accept-encoding': 'identity' }, signal: AbortSignal.timeout(10 * 60_000) }).catch(() => null); if (!r?.ok || !r.body) throw new Error('The Mod DB did not send the file.');
    const size = Number(r.headers.get('content-length')) || undefined;
    if (j.kind === 'image') await addPicture(s, j.project_id, r.body, size, j.position);
    else await copyFile(s, j.project_id, j.user_id, j.file_name, r.body, size, j.detail);
    await s.db.one("update imports set state = 'done', detail = '{}' where import_id = $1", [id]);
  } catch (e) {
    const last = e instanceof Refused || j.tries >= TRIES; if (!(e instanceof Refused)) console.error('import', id, e);
    await s.db.one("update imports set state = $2, problem = $3, started_at = null where import_id = $1", [id, last ? 'failed' : 'waiting', last ? (e instanceof Refused ? e.message : 'The file could not be copied.') : '']);
    if (!last) throw e;
  }
}
async function copyFile(s: Services, project: number, user: number, name: string, body: ReadableStream<Uint8Array>, size: number | undefined, d: FileDetail): Promise<void> {
  const me = { user_id: user } as Me, u = await receivePackage(s, me, name, body, size);
  try {
    await placeFile(s, u);
    await s.db.tx(async (t) => {
      await t.one('select 1 from projects where project_id = $1 for update', [project]);  // the files of one mod go in one after another
      const held = await t.one('select state::text, project_id, official_id from mod_ids where identifier = $1', [u.info.id]);
      if (Number(held?.project_id) !== project) {
        if (held ? held.state !== 'reserved' || held.project_id || (held.official_id !== null && held.official_id !== d.official) : u.info.id !== d.id) throw new Refused(`The mod ID ${u.info.id} belongs to another mod.`, 409);
        await t.one("insert into mod_ids (identifier, state, project_id, official_id, claimed_at) values ($1, 'claimed', $2, $3, now()) on conflict (identifier) do update set state = 'claimed', project_id = excluded.project_id, claimed_at = now()", [u.info.id, project, d.official]);
      }
      await addRelease(s, t, me, project, u, d.games, d.log, d.declaration, d.visibility, d.at);
    });
  } finally { await s.files.remove(u.object_key); await s.db.one('delete from uploads where upload_id = $1', [u.upload_id]); }
}

/** Once more, for what failed. */
export async function copyAgain(s: Services, project: number): Promise<void> {
  await s.copyLater((await s.db.all("update imports set state = 'waiting', problem = '', tries = 0, started_at = null where project_id = $1 and state = 'failed' returning import_id", [project])).map((x) => Number(x.import_id)));
}
/** What was written down and never finished, because a server stopped. */
export async function copyRest(s: Services): Promise<void> {
  const l = (await s.db.all("select import_id from imports where state = 'waiting' and coalesce(started_at, created_at) < now() - interval '1 hour' order by import_id limit 500")).map((x) => Number(x.import_id)); if (l.length) await s.copyLater(l);
}
