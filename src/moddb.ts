// The official Mod DB: who somebody is there, which mods are theirs, and copying one here.
import { stillThere } from './auth/access.ts';
import { stillMay } from './team.ts';
import type { Me } from './auth/session.ts';
import { Refused } from './http.ts';
import { hex, utf8 } from './lib/bytes.ts';
import { plainText, toMarkdown } from './lib/markdown.ts';
import { recount } from './catalogue/project.ts';
import { parseVersion } from './lib/version.ts';
import { addPicture, addRelease, changeFile, columns, freeSlug, newProject, placeFile, receivePackage, type Declaration, type Details } from './publish/publish.ts';
import { announceNow } from './notify.ts';
import { arrived, releaseSeen, seenOf, syncMod, takesOver, type SyncDetail } from './resync.ts';
import type { Db, Services } from './services.ts';
import { syncVersions } from './sync.ts';

const NO_ANSWER = 'The Mod DB did not answer. Try again later.';
/** An answer, or null when the site is not reached or fails. */
async function get(s: Services, path: string, ms = 10_000): Promise<Response | null> {
  try { const r = await s.fetch(`${s.config.official}${path}`, { headers: { 'user-agent': 'vsmods' }, signal: AbortSignal.timeout(ms) }); return r.ok ? r : null; } catch { return null; }
}
const json = async (s: Services, path: string, ms?: number): Promise<any> => { try { const r = await get(s, path, ms); return r ? JSON.parse(await r.text(), (_, v) => (typeof v === 'string' ? sound(v) : v)) ?? null : null; } catch { return null; } };
/** Half a character, or none at all, is something Postgres refuses. */
const sound = (t: string) => t.toWellFormed().replaceAll('\0', ''), cut = (t: string, n: number) => t.slice(0, n).replace(/[\uD800-\uDBFF]$/, '');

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
  if ((await db.one("delete from user_identities where user_id = $1 and provider = 'moddb' and subject <> $2 returning 1", [user, person.hash]))) await letGo(db, user);
  if (!await db.one("insert into user_identities (provider, subject, user_id, label, number) values ('moddb', $1, $2, $3, $4) on conflict (provider, subject) do update set label = excluded.label, number = excluded.number, verified_at = now() where user_identities.user_id = excluded.user_id returning 1", [person.hash, user, person.name, await numberOf(s, person, page)])) throw new Refused('That Mod DB account is linked to another vsmods account.', 409);
  await db.one('update comments set user_id = $1 where moddb_user = $2 and user_id is null', [user, person.hash]);  // what they wrote there is theirs here too
  await db.one("insert into audit_log (actor_id, via, action, subject, subject_id, detail) values ($1, 'session', 'user.link', 'user', $1, $2::text::jsonb)", [user, JSON.stringify({ moddb: person.name })]);
}

/** What they wrote there goes back to the name it came with. */
const letGo = (db: Db, user: number) => db.one('update comments set user_id = null where user_id = $1 and moddb_id is not null and moddb_user is not null', [user]);
export const unlink = (s: Services, user: number): Promise<void> => s.db.tx(async (t) => { await t.one("delete from user_identities where user_id = $1 and provider = 'moddb'", [user]); await letGo(t, user); });
/** The page of whoever has this account there: here if they have shown that it is theirs, otherwise there. */
export async function whereIs(s: Services, hash: string): Promise<string | null> {
  if (!isHash(hash)) return null;
  const u = await s.db.one("select u.handle::text from user_identities i join users u using (user_id) where i.provider = 'moddb' and i.subject = $1 and u.deleted_at is null", [hash]);
  return u ? `/users/${u.handle}` : `${s.config.official}/show/user/${hash}`;
}

// ---- mods
export interface TheirMod { id: number; asset: number; alias: string; name: string; summary: string; ids: string[]; type: string; downloads: number; updated: string }
/** The mods that somebody owns there. Those where they are only on the team are not in it. Null: no answer. */
export async function modsOf(s: Services, number: number, anew = false): Promise<TheirMod[] | null> {
  const key = `moddb:mods:${number}`, kept = anew ? null : await s.cache.get<TheirMod[]>(key); if (kept) return kept;
  const l = (await json(s, `/api/mods?author=${number}`))?.mods; if (!Array.isArray(l)) return null;
  const mods = l.filter((m) => Number.isSafeInteger(Number(m.modid))).map((m) => ({ id: Number(m.modid), asset: Number(m.assetid), alias: String(m.urlalias ?? ''), name: String(m.name ?? ''), summary: String(m.summary ?? ''), ids: (Array.isArray(m.modidstrs) ? m.modidstrs : []).map((x: unknown) => String(x).toLowerCase()), type: String(m.type ?? ''), downloads: Number(m.downloads) || 0, updated: utc(m.lastreleased) }));
  await s.cache.put(key, mods, 120); return mods;
}
/** Whether this person has shown that the mod there is theirs. */
export async function isTheirs(s: Services, user: number, mod: number): Promise<boolean> {
  const me = await linkedTo(s, user); return !!me?.number && !!(await modsOf(s, me.number))?.some((m) => m.id === mod);
}

export interface TheirRelease { n: number; fileId: number; id: string; version: string; games: string[]; file: string; url: string; log: string; at: string; downloads: number; problem: string }
export interface TheirPage { id: number; page: number; name: string; summary: string; text: string; side: string; type: string; tags: string[]; links: Record<'source' | 'issues' | 'wiki' | 'website' | 'video', string>; images: string[]; /** The first of them is the thumbnail, and not among the pictures on the mod's page. */ apart: boolean; downloads: number; releases: TheirRelease[] }
const amount = (n: unknown): number => Math.min(Math.max(Math.trunc(Number(n)) || 0, 0), 2_000_000_000);
const utc = (d: unknown): string => { const t = Date.parse(`${String(d ?? '').replace(' ', 'T')}Z`); return new Date(Number.isNaN(t) ? 0 : t).toISOString(); };

export async function readMod(s: Services, mine: TheirMod): Promise<TheirPage> {
  const m = (await json(s, `/api/mod/${mine.id}`))?.mod; if (!m || Number(m.modid) !== mine.id) throw new Refused(NO_ANSWER, 409);
  const versions = async () => new Set((await s.db.all('select version from game_versions')).map((r) => r.version as string)); let known = await versions();
  // A game version can be newer than the list of them here, which is read once a day.
  if ((Array.isArray(m.releases) ? m.releases as any[] : []).some((r) => Array.isArray(r.tags) && r.tags.some((x: unknown) => { const v = String(x).replace(/^v/, ''), k = parseVersion(v); return k && (k[0] > 1 || k[1] >= 18) && !known.has(v); })) && await s.cache.add('sync-versions', 600) === 1) { await syncVersions(s).catch((e: unknown) => console.error('sync', e)); known = await versions(); }
  const host = new URL(s.config.official).hostname, theirs = `.${host.split('.').slice(1).join('.')}`;
  // Files are fetched only from the Mod DB and its file server, whatever its answer says.
  const from = (u: unknown): string => { const x = typeof u === 'string' && URL.canParse(u) ? new URL(u) : null; return x?.protocol === 'https:' && (x.hostname === host || x.hostname.endsWith(theirs)) ? x.href : ''; }, web = (u: unknown): string => (typeof u === 'string' && URL.canParse(u) && /^https?:$/.test(new URL(u).protocol) ? u : '');
  const seen = new Set<string>(), releases = (Array.isArray(m.releases) ? m.releases as any[] : []).slice(0, 500).map((r): TheirRelease => {
    const version = String(r.modversion ?? ''), file = String(r.filename ?? ''), url = from(r.mainfile), games = (Array.isArray(r.tags) ? r.tags : []).map((x: unknown) => String(x).replace(/^v/, '')).filter((x: string) => known.has(x)), key = parseVersion(version)?.join('.') ?? '';
    const problem = !key ? 'Version not readable' : !/\.zip$/i.test(file) ? 'Not a zip' : !url ? 'No file' : !games.length ? 'No supported game version' : seen.has(key) ? 'Listed twice' : ''; if (!problem) seen.add(key);
    return { n: Number(r.releaseid), fileId: Number(r.fileid) || 0, id: String(r.modidstr ?? '').toLowerCase(), version, games, file, url, log: cut(plainText(String(r.changelog ?? '')), 50_000), at: utc(r.created), downloads: amount(r.downloads), problem };
  });
  const logo = from(m.logofiledb || m.logofile), shots = (Array.isArray(m.screenshots) ? m.screenshots as any[] : []).map((x) => from(x.mainfile)), images = [...new Set([logo, ...shots].filter(Boolean))].slice(0, 30), apart = !!logo && !shots.includes(logo);
  return { id: mine.id, page: mine.asset, name: String(m.name ?? ''), summary: mine.summary, text: String(m.text ?? ''), side: ['client', 'server'].includes(m.side) ? m.side : 'both', type: String(m.type ?? ''), tags: (Array.isArray(m.tags) ? m.tags : []).map(String), images, apart, downloads: amount(m.downloads), releases,
    links: { source: web(m.sourcecodeurl), issues: web(m.issuetrackerurl), wiki: web(m.wikiurl), website: web(m.homepageurl), video: web(m.trailervideourl) } };
}

// ---- copying
interface FileDetail { /** Its number there. */ n?: number; id: string; version?: string; fileId?: number; official: number; games: string[]; log: string; at: string; downloads?: number; visibility?: string; declaration?: Declaration; reason?: string; /** The version here whose file this is. */ again?: number }
export const waitingFor = (mod: TheirPage, r: TheirRelease) => ({ kind: 'file', url: r.url, file: r.file, detail: { n: r.n, id: r.id, version: r.version, official: mod.id, fileId: r.fileId, games: r.games, log: r.log, at: r.at, downloads: r.downloads } satisfies FileDetail });
export const imagesOf = (mod: TheirPage): { kind: string; position: number; url: string; file: string; detail: object }[] => mod.images.map((url, i) => ({ kind: 'image', position: i, url, file: nameIn(url), detail: i ? {} : { card: true, ...(mod.apart ? { hidden: true } : {}) } }));
const nameIn = (url: string): string => { const n = new URL(url).pathname.split('/').pop()!; try { return sound(decodeURIComponent(n)); } catch { return n; } };
/** What was said about it there, and how often it was downloaded. */
interface TalkDetail { id: number; page: number; counts?: { all: number; each: [string, number][] } }
export const countsOf = (m: TheirPage): TalkDetail['counts'] => ({ all: m.downloads, each: m.releases.flatMap((r): [string, number][] => { const k = parseVersion(r.version)?.join('.'); return k && !r.problem ? [[k, r.downloads]] : []; }) });
const talkAbout = (s: Services, m: TheirPage) => ({ kind: 'comments', position: 0, url: `${s.config.official}/show/mod/${m.page}`, file: TALK, detail: { id: m.id, page: m.page, counts: countsOf(m) } satisfies TalkDetail });
const TALK = 'Comments and download counts';
export const ROWS = 'insert into imports (project_id, user_id, kind, position, url, file_name, detail) select $1, $2, x.kind, x.position, x.url, x.file, x.detail from jsonb_to_recordset($3::text::jsonb) as x(kind text, position int, url text, file text, detail jsonb) order by x.kind, x.position returning import_id';

/** What the page there says, as far as it fits here. Category and licence are not on it. */
export async function detailsOf(db: Db, m: TheirPage): Promise<Details> {
  const known = new Map((await db.all('select name from tags')).map((r) => [String(r.name).toLowerCase(), r.name as string])), open = m.links.source.startsWith('https://');
  return { name: shortName(m), summary: shortSummary(m), body: m.text.length > 400_000 ? '' : m.text, format: 'html', tags: m.tags.map((t) => known.get(t.toLowerCase())).filter((t) => t !== undefined).slice(0, 12), category: null, licence: null, source: open ? 'public' : null, sourceUrl: open ? m.links.source : null,
    links: { issues_url: m.links.issues || null, wiki_url: m.links.wiki || null, website_url: m.links.website || null, donate_url: null, video_url: m.links.video || null } };
}
const shortName = (m: { name: string; id: number }) => { const n = cut(m.name.trim(), 80).trim(); return n.length < 2 ? `Mod ${m.id}` : n; }, shortSummary = (m: { summary: string }) => cut(m.summary.replace(/\s+/g, ' ').trim(), 160).trim();

/** Writes down what is to be copied. A new mod is a draft, and versions of one that is here already are held, until its author has answered. */
export async function startImport(s: Services, me: Me, mod: TheirPage, picked: TheirRelease[], there = false): Promise<string> {
  const details = await detailsOf(s.db, mod), { slug, ids } = await s.db.tx(async (t) => {
    const had = await t.one('select project_id, slug::text, owner_id from projects where official_id = $1', [mod.id]);
    if (had && Number(had.owner_id) !== me.user_id) throw new Refused(`${mod.name} is already here.`, 409); if (had) await stillMay(t, me, had.project_id, ['owner']); else await stillThere(t, me);
    const slug = had ? had.slug as string : await freeSlug(t, details.name, picked[0]!.id || 'mod'), project = had ? had.project_id as number : await newProject(t, me, details, mod.side, slug, { id: mod.id, page: mod.page });
    if (!had) await t.one('update projects set moddb_seen = $2::text::jsonb, files_there = $3 where project_id = $1', [project, JSON.stringify(await seenOf(t, mod, picked.map((r) => r.n))), there]);
    const rows = [...picked.map((r, i) => ({ position: i, ...waitingFor(mod, r) })), ...(had ? [] : imagesOf(mod)), talkAbout(s, mod)];
    await t.one("delete from imports where project_id = $1 and kind = 'comments'", [project]);
    await t.one("delete from imports where project_id = $1 and kind = 'file' and state = 'failed' and file_name = any ($2::text[])", [project, picked.map((r) => r.file)]);
    const added = await t.all(ROWS, [project, me.user_id, JSON.stringify(rows)]);
    await t.one("insert into audit_log (actor_id, via, action, subject, subject_id, detail) values ($1, 'session', 'project.import', 'project', $2, $3::text::jsonb)", [me.user_id, project, JSON.stringify({ moddb: mod.id, versions: picked.length })]);
    return { slug, ids: added.map((x) => Number(x.import_id)) };
  });
  await s.copyLater(ids); return slug;
}

/** Many at once. Each becomes a draft, and its page is read in the background. Those that are here already are left alone. */
export async function startMany(s: Services, me: Me, mods: TheirMod[], there = false): Promise<number> {
  const ids: number[] = [];
  try {
    for (const m of mods) await s.db.tx(async (t) => {
      await stillThere(t, me);
      if (await t.one('select 1 from projects where official_id = $1', [m.id])) return;
      const name = shortName(m), slug = await freeSlug(t, name, m.ids[0] || 'mod'), project = await newProject(t, me, { name, summary: shortSummary(m), category: null, source: null, sourceUrl: null, licence: null, tags: [], body: '', format: 'html', links: { issues_url: null, wiki_url: null, website_url: null, donate_url: null, video_url: null } }, null, slug, { id: m.id, page: m.asset }); if (there) await t.one('update projects set files_there = true where project_id = $1', [project]);
      ids.push(Number((await t.one("insert into imports (project_id, user_id, kind, position, url, file_name, detail) values ($1, $2, 'mod', 0, $3, $4, $5::text::jsonb) returning import_id", [project, me.user_id, `${s.config.official}/show/mod/${m.asset}`, name, JSON.stringify(m)]))!.import_id));
      await t.one("insert into audit_log (actor_id, via, action, subject, subject_id, detail) values ($1, 'session', 'project.import', 'project', $2, $3::text::jsonb)", [me.user_id, project, JSON.stringify({ moddb: m.id })]);
    });
  } finally { if (ids.length) await s.copyLater(ids); }
  return ids.length;
}
async function copyPage(s: Services, project: number, user: number, m: TheirMod): Promise<void> {
  const page = await readMod(s, m).catch((e: unknown) => { throw e instanceof Refused ? new Error(e.message) : e; }), d = await detailsOf(s.db, page), picked = page.releases.filter((r) => !r.problem);
  if (!picked.length) throw new Refused('None of its versions can be imported.');
  const ids = await s.db.tx(async (t) => {
    await t.one('select 1 from projects where project_id = $1 for update', [project]);
    const had = await t.all("select import_id from imports where project_id = $1 and kind <> 'mod' and state = 'waiting'", [project]); if (had.length) return had;  // written down before, and not sent on
    await t.one(`update projects set name = $2, summary = $3, body = $4, body_format = $5, body_text = $6, tags = $7, source_access = $8::text::source_access, source_url = $9, issues_url = $10, wiki_url = $11, website_url = $12, donate_url = $13, video_url = $14, side = $15::text::mod_side where project_id = $1`, [project, ...columns(d), d.source, d.sourceUrl, ...Object.values(d.links), page.side]);
    await t.one('update projects set moddb_seen = $2::text::jsonb where project_id = $1', [project, JSON.stringify(await seenOf(t, page, picked.map((r) => r.n)))]);
    return t.all(ROWS, [project, user, JSON.stringify([...picked.map((r, i) => ({ position: i, ...waitingFor(page, r) })), ...imagesOf(page), talkAbout(s, page)])]);
  });
  await s.copyLater(ids.map((x) => Number(x.import_id)));
}

/** Mods, and versions of mods, whose author still has to answer something. Nobody else can open them. */
export interface Unfinished { id: number; slug: string; name: string; status: string; held: number; compiled: boolean; programs: string[]; files: number; done: number; failed: number; coming: number; reading: boolean; unread: string | null }
export const unfinishedOf = (db: Db, user: number): Promise<Unfinished[]> => db.all<Unfinished>(`select p.project_id as id, p.slug::text, p.name, p.status::text, r.held, r.compiled, array(select distinct f from releases x, unnest(x.programs) as f where x.project_id = p.project_id and x.state = 'held' order by f) as programs, i.files, i.done, i.failed, i.coming, i.reading, i.unread
  from projects p, lateral (select count(*)::int as held, coalesce(bool_or(compiled_code is distinct from false), false) as compiled from releases where project_id = p.project_id and state = 'held') r,
    lateral (select count(*) filter (where kind in ('file', 'image'))::int as files, count(*) filter (where kind in ('file', 'image') and state = 'done')::int as done, count(*) filter (where kind in ('file', 'image') and state = 'failed')::int as failed, count(*) filter (where kind = 'file' and state = 'waiting' and not detail ?| array['declaration', 'again'])::int as coming,
      coalesce(bool_or(kind = 'mod' and state = 'waiting'), false) as reading, max(problem) filter (where kind = 'mod' and state = 'failed') as unread, coalesce(bool_or(kind = 'file' and state <> 'done' and detail ? 'declaration'), false) as answered from imports where project_id = p.project_id) i
  where p.owner_id = $1 and ((p.status = 'draft' and not i.answered) or r.held > 0 or i.coming > 0) order by lower(p.name), p.project_id`, [user]);

/** There is a file to answer for, or one on its way. */
export const canFinish = (p: Unfinished): boolean => !p.reading && p.held + p.coming > 0;

/** Takes back an import that was never finished. The mod can be imported again. */
export async function discard(s: Services, me: Me, project: number): Promise<void> {
  await s.db.tx(async (t) => {
    if (!await t.one("select 1 from projects where project_id = $1 and status = 'draft' for update", [project])) throw new Refused('Only an unfinished mod can be removed.', 409);
    await t.one("update mod_ids set state = 'reserved', project_id = null, claimed_at = null where project_id = $1", [project]); await t.one('delete from projects where project_id = $1', [project]);
    await t.one("insert into audit_log (actor_id, via, action, subject, subject_id) values ($1, 'session', 'project.discard', 'project', $2)", [me.user_id, project]);
  });
}

const TRIES = 3;
/** Copies one file or image. A fault that may pass is thrown, so that whatever runs this tries again. */
export async function copyOne(s: Services, id: number): Promise<void> {
  const j = await s.db.one("update imports set tries = tries + 1, started_at = now() where import_id = $1 and state = 'waiting' and (started_at is null or started_at < now() - interval '15 minutes') returning project_id, user_id, kind, position, url, file_name, detail, tries", [id]); if (!j) return;
  try {
    if (j.kind === 'mod') { await copyPage(s, j.project_id, j.user_id, j.detail); await s.db.one("update imports set state = 'done', problem = '', detail = '{}' where import_id = $1", [id]); return; }
    if (j.kind === 'comments') { await copyTalk(s, j.project_id, j.detail); await s.db.one("update imports set state = 'done', problem = '', detail = '{}' where import_id = $1", [id]); return; }
    if (j.kind === 'sync') { const report = await syncMod(s, id, j.project_id, j.user_id, j.detail as SyncDetail); await s.db.one("update imports set state = 'done', problem = '', detail = jsonb_build_object('report', $2::text::jsonb) where import_id = $1", [id, JSON.stringify(report)]); return; }
    const r = await s.fetch(j.url, { headers: { 'user-agent': 'vsmods', 'accept-encoding': 'identity' }, signal: AbortSignal.timeout(10 * 60_000) }).catch(() => null); if (!r?.ok || !r.body) throw new Error('The Mod DB did not send the file.');
    const size = Number(r.headers.get('content-length')) || undefined;
    if (j.kind === 'image') await addPicture(s, j.project_id, r.body, size, { position: j.position, from: j.url, more: j.detail.drop ? 1 : 0, hidden: !!j.detail.hidden, allow: async (t) => {
      await stillMay(t, j as { user_id: number }, j.project_id); if (!await t.one('select 1 from imports where import_id = $1', [id])) throw new Refused('This import was removed.');
      await arrived(t, j.project_id, 'images', j.url); return !!j.detail.card && takesOver(t, j.project_id, j.url, j.detail.drop);
    } });
    else await copyFile(s, id, j.project_id, j.user_id, j.file_name, j.url, r.body, size);
    await s.db.one("update imports set state = 'done', detail = '{}' where import_id = $1", [id]);
  } catch (e) {
    const last = e instanceof Refused || j.tries >= TRIES; if (!(e instanceof Refused)) console.error('import', id, e);
    await s.db.one("update imports set state = $2, problem = $3, started_at = null where import_id = $1", [id, last ? 'failed' : 'waiting', last ? (e instanceof Refused ? e.message : ['mod', 'comments', 'sync'].includes(j.kind) ? NO_ANSWER : 'The file could not be copied.') : '']);
    if (!last) throw e;
  }
}
async function copyFile(s: Services, job: number, project: number, user: number, name: string, url: string, body: ReadableStream<Uint8Array>, size: number | undefined): Promise<void> {
  const me = { user_id: user } as Me, stays = async (db: Db): Promise<boolean> => !!(await db.one('select files_there from projects where project_id = $1', [project]))?.files_there, there = await stays(s.db), u = await receivePackage(s, me, name, body, size);
  try {
    const put = () => s.db.tx(async (t) => {
      await stillMay(t, me, project);  // the files of one mod go in one after another
      const d = (await t.one('select detail from imports where import_id = $1', [job]))?.detail as FileDetail | undefined; if (!d) throw new Refused('This import was removed.');  // read only now: the author may have answered while the file came in
      if (await stays(t) !== there) throw new Error('Where the files go was changed meanwhile.');
      if (d.again) { await changeFile(s, t, me, project, d.again, u, there ? url : ''); await t.one("update releases set moddb_seen = coalesce(moddb_seen, '{}') || jsonb_build_object('file', $2::text) where release_id = $1", [d.again, String(d.fileId)]); if (d.n) await arrived(t, project, 'versions', d.n); return; }
      const held = await t.one('select state::text, project_id, official_id from mod_ids where identifier = $1', [u.info.id]);
      if (Number(held?.project_id) !== project) {
        if (held ? held.state !== 'reserved' || held.project_id || (held.official_id !== null && held.official_id !== d.official) : u.info.id !== d.id) throw new Refused(`The mod ID ${u.info.id} belongs to another mod.`, 409);
        await t.one("insert into mod_ids (identifier, state, project_id, official_id, claimed_at, spelled) values ($1, 'claimed', $2, $3, now(), nullif($4, $1)) on conflict (identifier) do update set state = 'claimed', project_id = excluded.project_id, claimed_at = now(), spelled = excluded.spelled", [u.info.id, project, d.official, u.info.spelled ?? u.info.id]);
      }
      const asks = u.info.programs.length > 0 && !d.reason;  // nobody has said yet why it holds executable files
      const release = await addRelease(s, t, me, project, u, d.games, d.log, asks ? null : d.declaration ?? null, d.visibility ?? 'private', d.at, d.reason ?? '', there ? url : '');
      await t.one('update releases set moddb_seen = $2::text::jsonb where release_id = $1', [release, JSON.stringify(await releaseSeen(d))]); if (d.n) await arrived(t, project, 'versions', d.n);
      if (d.downloads) await t.one('update releases set downloads = downloads + $2, moddb_downloads = $2 where release_id = $1', [release, d.downloads]);
    });
    await (there ? put() : placeFile(s, u, put)); await announceNow(s, project);
  } finally { await s.files.remove(u.object_key); await s.db.one('delete from uploads where upload_id = $1', [u.upload_id]); }
}

// ---- comments and download counts
interface TheirComment { id: number; at: string; body: string; user: string; name: string; parent: number }
/** The list has the words and the dates. Who wrote each, and what it answers, is only on the page, in the lines above the words. */
export function commentsOf(list: unknown, page: string): TheirComment[] {
  const said = new Map<number, { user: string; name: string; parent: number } | null>();
  for (const part of page.split('<div id="cmt-').slice(1)) {
    const head = part.slice(0, Math.max(part.indexOf('<div class="body">'), 0)), id = Number(/^(\d{1,9})"/.exec(head)?.[1]), who = /<a href="\/show\/user\/([\da-f]{20})">([^<]{1,100})<\/a>/i.exec(head); if (!id || !who) continue;
    const user = who[1]!.toLowerCase(); said.set(id, said.has(id) || !isHash(user) ? null : { user, name: sound(plainText(who[2]!)), parent: Number(/class="reference" href="#cmt-(\d{1,9})"/.exec(head)?.[1]) || 0 });  // the same number twice: somebody wrote a comment that looks like one
  }
  return (Array.isArray(list) ? list as any[] : []).flatMap((x) => { const id = Number(x?.commentid), who = said.get(id); if (!who) return []; const text = sound(toMarkdown(String(x.text ?? ''))); return text ? [{ id, at: utc(x.created), body: text.length > 65_000 ? `${sound(text.slice(0, 64_900))}…` : text, ...who }] : []; });
}
/** Adds what is new, changes what was changed there, and takes away what was removed there. What its writer changed here stays. */
export async function copyTalk(s: Services, project: number, d: TalkDetail): Promise<void> {
  const l = await json(s, `/api/comments/${d.page}`, 30_000), page = Array.isArray(l?.comments) ? await (await get(s, `/show/mod/${d.page}`, 30_000))?.text() : undefined; if (page === undefined) throw new Error(NO_ANSWER);
  const all = commentsOf(l.comments, page), byId = new Map(all.map((x) => [x.id, x])), counts = d.counts ?? countsOf(await readMod(s, { id: d.id, asset: d.page, summary: '' } as TheirMod).catch((e: unknown) => { throw e instanceof Refused ? new Error(e.message) : e; }));
  // One level of replies here, ten there: a reply to a reply goes below the first comment, and says to whom it was.
  const rows = all.map((x) => { let top = x; for (let i = 0; i < 20 && byId.has(top.parent); i++) top = byId.get(top.parent)!; const to = byId.get(x.parent); return { ...x, root: top === x ? 0 : top.id, about: to && to !== top ? `To ${to.name}` : '' }; });
  await s.db.tx(async (t) => {
    await t.one('select 1 from projects where project_id = $1 for update', [project]);
    for (const reply of [false, true]) await t.one(`insert into comments (project_id, parent_id, user_id, about, body_md, created_at, moddb_id, moddb_user, moddb_name)
      select $1, (select c.comment_id from comments c where c.moddb_id = x.root and c.project_id = $1), (select i.user_id from user_identities i where i.provider = 'moddb' and i.subject = x."user"), x.about, x.body, x.at, x.id, x."user", x.name
      from jsonb_to_recordset($2::text::jsonb) as x(id int, root int, about text, body text, at timestamptz, "user" text, name text) where not exists (select 1 from moddb_left_out o where o.moddb_id = x.id) order by x.at
      on conflict (moddb_id) do update set body_md = excluded.body_md, moddb_name = excluded.moddb_name where comments.project_id = excluded.project_id and comments.hidden_at is null and comments.edited_at is null`, [project, JSON.stringify(rows.filter((x) => !!x.root === reply))]);
    await t.one('update comments set hidden_at = now() where project_id = $1 and moddb_id is not null and hidden_at is null and moddb_id <> all ($2::int[])', [project, (l.comments as any[]).map((x) => Number(x?.commentid)).filter(Number.isSafeInteger)]);
    await recount(t, project);
    // A download that was passed on is in the count there too.
    const each = [project, counts!.each.map((x) => x[0]), counts!.each.map((x) => x[1])], THERE = "exists (select 1 from release_files f where f.release_id = r.release_id and f.object_key ~ '^https:')", LISTED = "from unnest($2::text[], $3::int[]) as x(k, n) where r.project_id = $1 and array_to_string(r.version_key, '.') = x.k";
    const twice = (await t.one(`select coalesce(sum(r.downloads - r.moddb_downloads), 0)::int as n from releases r, unnest($2::text[], $3::int[]) as x(k, n) where r.project_id = $1 and array_to_string(r.version_key, '.') = x.k and ${THERE}`, each))!.n as number;
    await t.one('update projects set downloads = downloads - moddb_downloads - $3::int + $2, moddb_downloads = $2, moddb_read_at = now() where project_id = $1', [project, counts!.all, twice]);
    await t.one(`update releases r set downloads = case when ${THERE} then 0 else r.downloads - r.moddb_downloads end + x.n, moddb_downloads = x.n ${LISTED}`, each);
  });
}
/** Once more, for what failed. */
export async function copyAgain(s: Services, project: number): Promise<void> {
  await s.copyLater((await s.db.all("update imports set state = 'waiting', problem = '', tries = 0, started_at = null where project_id = $1 and state = 'failed' returning import_id", [project])).map((x) => Number(x.import_id)));
}
/** What was written down and never finished, because a server stopped. */
export async function copyRest(s: Services): Promise<void> {
  const l = (await s.db.all("select import_id from imports where state = 'waiting' and coalesce(started_at, created_at) < now() - interval '1 hour' order by import_id limit 500")).map((x) => Number(x.import_id)); if (l.length) await s.copyLater(l);
}
