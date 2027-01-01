// A mod that is here already, read again on the official Mod DB: new versions, and what was changed there. What its author changed here stays.
import type { Me } from './auth/session.ts';
import { disclosureOf, type Disclosure } from './catalogue/project.ts';
import { SIDES, title } from './catalogue/query.ts';
import { Refused } from './http.ts';
import { hex, sha256 } from './lib/bytes.ts';
import { formatVersion, parseVersion } from './lib/version.ts';
import { copyTalk, countsOf, detailsOf, imagesOf, linkedTo, modsOf, readMod, ROWS, waitingFor, type TheirMod, type TheirPage, type Unfinished } from './moddb.ts';
import { columns, finishMod, settle, type Declaration, type Details } from './publish/publish.ts';
import type { Db, Services } from './services.ts';
import { stillMay } from './team.ts';

const FIELDS = [['name', 'Name'], ['summary', 'Summary'], ['body', 'Description'], ['tags', 'Tags'], ['side', 'Side'], ['source_url', 'Repository URL'], ['issues_url', 'Issues'], ['wiki_url', 'Wiki'], ['website_url', 'Website'], ['video_url', 'Video']] as const;
type Field = (typeof FIELDS)[number][0];
type Values = Record<Field, unknown>;

/** What was there when it was last read: checksums, because a description is long and only has to be told from another one. */
export interface Seen { fields: Partial<Record<Field, string>>; versions: number[]; images: string[] }
const even = (v: unknown): unknown => (typeof v === 'string' ? v.replace(/\r\n?/g, '\n').trim() : Array.isArray(v) ? [...v].sort() : v ?? '');
const address = (v: unknown): unknown => (typeof v === 'string' && URL.canParse(v) ? new URL(v).href : v);
const mark = async (k: string, v: unknown): Promise<string> => hex(await sha256(JSON.stringify(even(k.endsWith('_url') ? address(v) : v)))).slice(0, 16);

async function valuesOf(db: Db, m: TheirPage): Promise<Values> {
  const d = await detailsOf(db, m); return { name: d.name, summary: d.summary, body: d.body, tags: d.tags, side: m.side, source_url: d.sourceUrl, issues_url: d.links.issues_url, wiki_url: d.links.wiki_url, website_url: d.links.website_url, video_url: d.links.video_url };
}
export async function seenOf(db: Db, m: TheirPage): Promise<Seen> {
  const v = await valuesOf(db, m), fields: Seen['fields'] = {}; for (const [k] of FIELDS) fields[k] = await mark(k, v[k]); return { fields, versions: usable(m), images: m.images };
}
export const releaseSeen = async (r: { games: string[]; log: string; fileId?: number }) => ({ games: await mark('games', r.games), log: await mark('log', r.log), ...(r.fileId ? { file: String(r.fileId) } : {}) });
/** Those that could be copied. One that cannot is looked at again the next time. */
const usable = (m: TheirPage): number[] => m.releases.filter((r) => !r.problem).map((r) => r.n);

/** The same in both: nothing to do. Changed only there: taken. Changed only here: kept. Changed in both, or not known: its author decides. */
function decide(there: string, here: string, was: string | undefined, wanted: boolean): 'same' | 'take' | 'keep' | 'differs' {
  return there === here ? 'same' : wanted || (was !== there && was === here) ? 'take' : was === there ? 'keep' : 'differs';
}

/** What a person is shown of it. Long texts are only named. */
export interface Differs { mark: string; there: string }
const short = (k: string, v: unknown): string => (k === 'body' || k === 'log' ? '' : k === 'side' ? title(SIDES, String(v)) : Array.isArray(v) ? v.join(', ') : String(v ?? '')).slice(0, 300);

export interface Report { added: string[]; changed: string[]; images: number; removed: number; problems: string[] }
export interface SyncDetail { mod: TheirMod; take: string[]; report?: Report }

/** In the order of the form, and then the versions. */
export const inOrder = (d: Record<string, Differs>): [string, Differs][] => { const at = (k: string) => { const i = FIELDS.findIndex(([f]) => f === k); return i < 0 ? FIELDS.length : i; }; return Object.entries(d).sort(([a], [b]) => at(a) - at(b)); };
/** "games:1.4.2" and the like, for a person. Versions with the same change are named together. */
export function told(keys: string[]): string[] {
  const of = (k: string) => keys.filter((x) => x.startsWith(`${k}:`)).map((x) => x.slice(k.length + 1)), some = (l: string[]) => (l.length > 4 ? `${l.slice(0, 3).join(', ')} and ${l.length - 3} more` : l.join(', '));
  return [...FIELDS.filter(([k]) => keys.includes(k)).map(([, t]) => t), ...([['games', 'Game versions'], ['log', 'Changelog']] as const).flatMap(([k, t]) => { const l = of(k); return l.length ? [`${t} of ${some(l)}`] : []; })];
}

/** Everything but the comments and the files themselves, at once or not at all. */
async function compare(s: Services, job: number, project: number, user: number, page: TheirPage, wanted: string[]): Promise<Report> {
  const [report, ids] = await s.db.tx(async (t) => {
    await stillMay(t, { user_id: user }, project, ['owner']);
    const p = (await t.one(`select name, summary, body, body_format, tags, side::text, category_id, licence_spdx, source_access::text, source_url, issues_url, wiki_url, website_url, donate_url, video_url, source_correction, moddb_seen as seen, created_at from projects where project_id = $1`, [project]))!;
    const seen = p.seen as Seen | null, theirs = await valuesOf(t, page), fields = { ...seen?.fields }, differs: Record<string, Differs> = {}, changed: string[] = [], now: Values = { name: p.name, summary: p.summary, body: p.body, tags: p.tags, side: p.side, source_url: p.source_url, issues_url: p.issues_url, wiki_url: p.wiki_url, website_url: p.website_url, video_url: p.video_url };
    for (const [k] of FIELDS) {
      if (k === 'source_url' && (p.source_access !== 'public' || p.source_correction || !theirs[k]) || (['name', 'summary', 'body'].includes(k) && !theirs[k])) continue;
      const there = await mark(k, theirs[k]); if (!fields[k] && there === await mark(k, '')) { fields[k] = there; continue; }  // nothing there, and no way to tell whether there was: nothing to choose
      const what = decide(there, await mark(k, now[k]), fields[k], wanted.includes(k));
      if (what === 'take') { now[k] = theirs[k]; if (k === 'body') p.body_format = 'html'; changed.push(k); } if (what === 'differs') differs[k] = { mark: there, there: short(k, theirs[k]) }; else fields[k] = there;
    }
    if (changed.length) {
      const d = { name: now.name, summary: now.summary, body: now.body, format: p.body_format, tags: now.tags } as Details;
      await t.one('update projects set name = $2, summary = $3, body = $4, body_format = $5, body_text = $6, tags = $7, side = $8::text::mod_side, source_url = $9, issues_url = $10, wiki_url = $11, website_url = $12, video_url = $13 where project_id = $1', [project, ...columns(d), now.side, now.source_url, now.issues_url, now.wiki_url, now.website_url, now.video_url]);
    }

    // Versions. One that was published here by itself has nothing to do with the one there, though they have the same number.
    const here = new Map((await t.all(`select r.release_id, r.version, array_to_string(r.version_key, '.') as key, r.state::text, r.public_at, r.changelog_md as log, r.moddb_seen as seen, array(select g.game_version from release_game_versions g where g.release_id = r.release_id) as games,
      exists (select 1 from audit_log a where a.subject = 'release' and a.subject_id = r.release_id and a.action = 'release.edit') as edited from releases r where r.project_id = $1`, [project])).map((r) => [r.key as string, r]));
    const replaced: string[] = [];
    for (const r of page.releases) {
      const h = here.get(parseVersion(r.version)?.join('.') ?? ''); if (!h || h.state === 'blocked' || r.problem === 'Listed twice' || (!h.seen && Math.abs(new Date(h.public_at ?? 0).getTime() - Date.parse(r.at)) > 1000)) continue;
      const was: Record<string, string> = { ...h.seen };
      if (r.fileId) { if (was.file && was.file !== String(r.fileId)) replaced.push(`${h.version}: The file was replaced there`); was.file = String(r.fileId); }  // a version here keeps the file it came out with
      for (const k of ['games', 'log'] as const) {
        if (k === 'games' && !r.games.length) continue;
        const key = `${k}:${h.version}`, there = await mark(k, r[k]), own = await mark(k, h[k]), what = decide(there, own, was[k] ?? (h.edited ? undefined : own), wanted.includes(key));
        if (what === 'take' && k === 'games') { await t.one('delete from release_game_versions where release_id = $1 and game_version <> all ($2::text[])', [h.release_id, r.games]); await t.one('insert into release_game_versions (release_id, game_version) select $1, unnest($2::text[]) on conflict do nothing', [h.release_id, r.games]); }
        if (what === 'take' && k === 'log') await t.one('update releases set changelog_md = $2 where release_id = $1', [h.release_id, r.log]);
        if (what === 'take') changed.push(key); if (what === 'differs') differs[key] = { mark: there, there: short(k, r[k]) }; else was[k] = there;
      }
      await t.one('update releases set moddb_seen = $2::text::jsonb where release_id = $1', [h.release_id, JSON.stringify(was)]);
    }
    if (changed.some((k) => k.startsWith('games:'))) await settle(t, project);
    // Those that were there before and not chosen then are not brought in now.
    const coming = new Set((await t.all("select file_name from imports where project_id = $1 and kind = 'file' and state <> 'done'", [project])).map((x) => x.file_name)), before = new Set(seen?.versions), created = new Date(p.created_at).getTime(), newest = Math.max(0, ...page.releases.filter((r) => here.has(parseVersion(r.version)?.join('.') ?? '')).map((r) => Date.parse(r.at))), since = newest && !seen ? Math.min(created, newest) : created, isNew = (r: TheirPage['releases'][number]) => !here.has(parseVersion(r.version)?.join('.') ?? '') && !coming.has(r.file) && (seen ? !before.has(r.n) : Date.parse(r.at) > since);
    const fresh = page.releases.filter((r) => !r.problem && isNew(r)), problems = page.releases.filter((r) => r.problem && r.problem !== 'Listed twice' && isNew(r) && Date.parse(r.at) > since);

    // Images. One that was added here stays, and one that was removed here does not come back.
    const mine = await t.all('select image_id, moddb_url as url, role::text from project_images where project_id = $1 order by position, image_id', [project]), known = new Set([...(seen?.images ?? []), ...(await t.all("select url from imports where project_id = $1 and kind = 'image'", [project])).map((x) => x.url), ...mine.map((x) => x.url)]);
    const more = imagesOf(page).filter((x) => !known.has(x.url)), card = mine.find((x) => x.role === 'card'), gone = page.images.length ? mine.filter((x) => x.url && !page.images.includes(x.url)) : [], logo = more.find((x) => x.position === 0 && (!card || card.url));
    const images = more.map((x) => (x === logo ? { ...x, detail: { card: true, ...(card && gone.includes(card) ? { drop: Number(card.image_id) } : {}) } } : x)), drop = gone.filter((x) => !(logo && x === card)).map((x) => x.image_id);
    if (drop.length) {
      await t.one('delete from project_images where project_id = $1 and image_id = any ($2::bigint[])', [project, drop]);
      await t.one("update project_images set role = 'card' where image_id = (select image_id from project_images where project_id = $1 order by position, image_id limit 1) and not exists (select 1 from project_images where project_id = $1 and role = 'card')", [project]);
    }

    const rows = [...fresh.map((r, i) => ({ position: i, ...waitingFor(page, r) })), ...images], ids = rows.length ? (await t.all(ROWS, [project, user, JSON.stringify(rows)])).map((x) => Number(x.import_id)) : [];
    const report: Report = { added: fresh.map((r) => formatVersion(parseVersion(r.version)!)), changed, images: images.length, removed: gone.length, problems: [...replaced, ...problems.map((r) => `${r.version}: ${r.problem}`)].slice(0, 5) };
    await t.one('update projects set moddb_seen = $2::text::jsonb, moddb_differs = $3::text::jsonb where project_id = $1', [project, JSON.stringify({ fields, versions: usable(page), images: page.images } satisfies Seen), JSON.stringify(differs)]);
    if (rows.length + changed.length + drop.length) await t.one("insert into audit_log (actor_id, via, action, subject, subject_id, detail) values ($1, 'session', 'project.sync', 'project', $2, $3::text::jsonb)", [user, project, JSON.stringify({ moddb: page.id, versions: report.added, changed })]);
    await t.one("update imports set detail = detail || jsonb_build_object('report', $2::text::jsonb) where import_id = $1", [job, JSON.stringify(report)]);
    return [report, ids] as const;
  });
  if (ids.length) await s.copyLater(ids); return report;
}
/** Run in the background, as everything that waits for the Mod DB is. What was done the first time is not done again when the comments have to be read twice. */
export async function syncMod(s: Services, job: number, project: number, user: number, d: SyncDetail): Promise<Report> {
  const page = await readMod(s, d.mod).catch((e: unknown) => { throw e instanceof Refused ? new Error(e.message) : e; }), report = d.report ?? await compare(s, job, project, user, page, d.take);
  await copyTalk(s, project, { id: page.id, page: page.page, counts: countsOf(page) }); return report;
}

/** Writes down which mods are to be read again: one, or all that are here. Says how many. */
export async function startSync(s: Services, me: Me, only?: number, take: string[] = []): Promise<number> {
  const linked = await linkedTo(s, me.user_id), l = linked?.number ? await modsOf(s, linked.number) : linked ? null : []; if (!l) throw new Refused('The Mod DB did not answer. Try again later.', 409);
  const byId = new Map(l.map((m) => [m.id, m])), here = await s.db.all("select project_id, official_id, official_page, name from projects where owner_id = $1 and status <> 'draft' and official_id = any ($2::int[]) and ($3::bigint is null or project_id = $3::bigint) order by lower(name)", [me.user_id, [...byId.keys()], only ?? null]);
  if (!here.length) throw new Refused(only ? 'This is not one of your mods on the Mod DB.' : 'None of your mods here are from the Mod DB.', only ? 403 : 409);
  const rows = here.map((p) => ({ project: p.project_id, url: `${s.config.official}/show/mod/${p.official_page}`, detail: { mod: byId.get(Number(p.official_id))!, take } satisfies SyncDetail })), recent = "i.state = 'waiting' and coalesce(i.started_at, i.created_at) > now() - interval '10 minutes'";
  const ids = (await s.db.all(`with l as (select * from jsonb_to_recordset($2::text::jsonb) as x(project bigint, url text, detail jsonb)), old as (delete from imports i using l where i.project_id = l.project and i.kind in ('sync', 'comments') and not (i.kind = 'sync' and ${recent}))
    insert into imports (project_id, user_id, kind, position, url, file_name, detail) select l.project, $1, 'sync', 0, l.url, 'Details, comments and download counts', l.detail from l where not exists (select 1 from imports i where i.project_id = l.project and i.kind = 'sync' and ${recent}) returning import_id`, [me.user_id, JSON.stringify(rows)])).map((x) => Number(x.import_id));
  if (ids.length) await s.copyLater(ids); return ids.length;
}

/** What is different stays as it is here. It is not asked about again until it changes there once more. */
export async function keepMine(s: Services, me: Me, project: number, keys: string[]): Promise<void> {
  await s.db.tx(async (t) => {
    await stillMay(t, me, project, ['owner']); const p = (await t.one('select moddb_seen as seen, moddb_differs as differs from projects where project_id = $1', [project]))!, seen = (p.seen ?? { fields: {}, versions: [], images: [] }) as Seen;
    for (const k of keys) {
      const there = (p.differs[k] as Differs | undefined)?.mark; if (!there) continue; const [what, version] = k.split(':'); delete p.differs[k];
      if (version) await t.one('update releases set moddb_seen = coalesce(moddb_seen, \'{}\') || jsonb_build_object($3::text, $4::text) where project_id = $1 and version = $2', [project, version, what, there]); else seen.fields[what as Field] = there;
    }
    await t.one('update projects set moddb_seen = $2::text::jsonb, moddb_differs = $3::text::jsonb where project_id = $1', [project, JSON.stringify(seen), JSON.stringify(p.differs)]);
  });
}

// ---- new versions of a mod that is out: most have the same answers as the one before
export interface Before { version: string; d: Disclosure; sexual: string[]; reason: string }
export async function answersBefore(db: Db, project: number): Promise<Before | null> {
  const r = await db.one("select r.release_id, r.version, r.sexual_content, r.program_reason from releases r join ai_disclosures using (release_id) where r.project_id = $1 and r.state in ('public', 'retracted') order by r.version_key desc limit 1", [project]), d = r && await disclosureOf(db, r.release_id);
  return r && d ? { version: r.version, d, sexual: r.sexual_content, reason: r.program_reason ?? '' } : null;
}
const again = ({ d, sexual }: Before): Declaration => ({ sexual, code: d.code, providers: d.providers, other: d.provider_other, notes: d.notes, answers: [...d.answers].map(([k, methods]) => { const [category, place] = k.split(':') as [string, string]; return { category, place, methods }; }) });
/** Whether the answers of the version before are enough. Executable files need a reason, and compiled code is not its own source. */
export async function canRepeat(db: Db, p: Unfinished): Promise<Before | null> {
  if (p.status === 'draft' || p.held + p.coming === 0) return null; const b = await answersBefore(db, p.id); if (!b || (p.programs.length && !b.reason)) return null;
  return p.compiled && (await db.one("select 1 from projects where project_id = $1 and source_access = 'in_package'", [p.id])) ? null : b;
}
export async function repeat(s: Services, me: Me, p: Unfinished): Promise<boolean> {
  return s.db.tx(async (t) => { await stillMay(t, me, p.id); const b = await canRepeat(t, p); if (!b) return false; await finishMod(t, me, p.id, again(b), 'published', b.reason); return true; });
}
