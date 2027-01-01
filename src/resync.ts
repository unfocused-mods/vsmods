// A mod that is here already, read again on the official Mod DB: new versions, and what was changed there. What its author changed here stays.
import { via, type Me } from './auth/session.ts';
import { disclosureOf, type Disclosure } from './catalogue/project.ts';
import { SIDES, title } from './catalogue/query.ts';
import { Refused } from './http.ts';
import { hex, sha256 } from './lib/bytes.ts';
import { formatVersion, parseVersion } from './lib/version.ts';
import { copyTalk, countsOf, detailsOf, imagesOf, linkedTo, modsOf, readMod, ROWS, waitingFor, type TheirMod, type TheirPage, type TheirRelease, type Unfinished } from './moddb.ts';
import { columns, finishMod, settle, type Declaration, type Details } from './publish/publish.ts';
import type { Db, Services } from './services.ts';
import { stillMay } from './team.ts';

const FIELDS = [['name', 'Name'], ['summary', 'Summary'], ['body', 'Description'], ['tags', 'Tags'], ['side', 'Side'], ['source_url', 'Repository URL'], ['issues_url', 'Issues'], ['wiki_url', 'Wiki'], ['website_url', 'Website'], ['video_url', 'Video']] as const;
type Field = (typeof FIELDS)[number][0];
type Values = Record<Field, unknown>;

/** What was there when it was last read: checksums, because a description is long and only has to be told from another one. Versions and images are in it once
 *  they have arrived or were left out, so one that could not be copied is tried again. `card`: the thumbnail that came from there. */
export interface Seen { fields: Partial<Record<Field, string>>; versions: number[]; images: string[]; card?: string }
const even = (v: unknown): unknown => (typeof v === 'string' ? v.replace(/\r\n?/g, '\n').trim() : Array.isArray(v) ? (v.length ? [...v].sort() : '') : v ?? '');
const address = (v: unknown): unknown => (typeof v === 'string' && URL.canParse(v) ? new URL(v).href : v);
const mark = async (k: string, v: unknown): Promise<string> => hex(await sha256(JSON.stringify(even(k.endsWith('_url') ? address(v) : v)))).slice(0, 16);

async function valuesOf(db: Db, m: TheirPage): Promise<Values> {
  const d = await detailsOf(db, m); return { name: d.name, summary: d.summary, body: d.body, tags: d.tags, side: m.side, source_url: d.sourceUrl, issues_url: d.links.issues_url, wiki_url: d.links.wiki_url, website_url: d.links.website_url, video_url: d.links.video_url };
}
/** At the import of a mod. These versions and all images are on their way. */
export async function seenOf(db: Db, m: TheirPage, coming: number[]): Promise<Seen> {
  const v = await valuesOf(db, m), fields: Seen['fields'] = {}; for (const [k] of FIELDS) fields[k] = await mark(k, v[k]); return { fields, versions: usable(m).filter((n) => !coming.includes(n)), images: [] };
}
export const releaseSeen = async (r: { games: string[]; log: string; fileId?: number }) => ({ games: await mark('games', r.games), log: await mark('log', r.log), ...(r.fileId ? { file: String(r.fileId) } : {}) });
/** One that arrived. It does not come again, also when its author removes it here. */
export const arrived = (t: Db, project: number, what: 'versions' | 'images', which: number | string) => t.one('update projects set moddb_seen = jsonb_set(moddb_seen, array[$2::text], coalesce(moddb_seen -> $2::text, \'[]\') || $3::text::jsonb) where project_id = $1 and moddb_seen is not null', [project, what, JSON.stringify([which])]);
/** Whether the thumbnail is the one from there, and not one that the author chose. */
const follows = (card: Record<string, any> | null | undefined, seen: Seen | null): boolean => !card || (!!card.url && (seen?.card === undefined || card.url === seen.card));
/** A new thumbnail from there has arrived. It takes the place of the old one, unless its author has chosen another since. */
export async function takesOver(t: Db, project: number, url: string, drop?: number): Promise<boolean> {
  const seen = ((await t.one('select moddb_seen as seen from projects where project_id = $1', [project]))?.seen ?? null) as Seen | null; if (!follows(await t.one("select moddb_url as url from project_images where project_id = $1 and role = 'card'", [project]), seen)) return false;
  if (drop) await t.one("delete from project_images where project_id = $1 and image_id = $2 and role = 'card'", [project, drop]); if (seen) await t.one("update projects set moddb_seen = moddb_seen || jsonb_build_object('card', $2::text) where project_id = $1", [project, url]); return true;
}
/** Those that could be copied. One that cannot is looked at again the next time. */
const usable = (m: TheirPage): number[] => m.releases.filter((r) => !r.problem).map((r) => r.n);

/** The same in both: nothing to do. Changed only there: taken. Changed only here: kept. Changed in both, or not known: its author decides. */
function decide(there: string, here: string, was: string | undefined, wanted: boolean): 'same' | 'take' | 'keep' | 'differs' {
  return there === here ? 'same' : wanted || (was !== there && was === here) ? 'take' : was === there ? 'keep' : 'differs';
}

/** What a person is shown of it. Long texts are only named. */
export interface Differs { mark: string; there: string }
const short = (k: string, v: unknown): string => (k === 'body' || k === 'log' ? '' : k === 'side' ? title(SIDES, String(v)) : Array.isArray(v) ? v.join(', ') : String(v ?? '')).slice(0, 300);

export interface Report { added: string[]; changed: string[]; images: number; removed: number; /** Those that went from there to here or the other way, or were replaced there. */ files?: number; problems: string[] }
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
    const p = (await t.one(`select name, summary, body, body_format, tags, side::text, category_id, licence_spdx, source_access::text, source_url, issues_url, wiki_url, website_url, donate_url, video_url, source_correction, moddb_seen as seen, created_at, files_there from projects where project_id = $1`, [project]))!;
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
    const here = new Map((await t.all(`select r.release_id, r.version, array_to_string(r.version_key, '.') as key, r.state::text, r.public_at, r.changelog_md as log, r.moddb_seen as seen, (select f.object_key from release_files f where f.release_id = r.release_id and f.platform = 'any') as at, array(select g.game_version from release_game_versions g where g.release_id = r.release_id) as games,
      exists (select 1 from audit_log a where a.subject = 'release' and a.subject_id = r.release_id and a.action = 'release.edit') as edited from releases r where r.project_id = $1`, [project])).map((r) => [r.key as string, r]));
    const replaced: string[] = [], moved: { release: number; r: TheirRelease }[] = [];
    for (const r of page.releases) {
      const h = here.get(parseVersion(r.version)?.join('.') ?? ''); if (!h || h.state === 'blocked' || r.problem === 'Listed twice' || (!h.seen && Math.abs(new Date(h.public_at ?? 0).getTime() - Date.parse(r.at)) > 1000)) continue;
      const was: Record<string, string> = { ...h.seen };
      // A version whose file is here keeps the one it came out with. One whose file is there has whatever is there now.
      if (r.fileId) {
        const same = was.file === String(r.fileId), there = /^https:/.test(h.at ?? ''), asked = was.asked === String(r.fileId);
        // Never an address alone: the file is read again and compared, because the one there may have been replaced since. Once for each file, unless it comes back here.
        if (there ? !p.files_there || (!same || h.at !== r.url) && !asked : p.files_there && !asked) { if (!r.problem) { moved.push({ release: Number(h.release_id), r }); if (p.files_there) was.asked = String(r.fileId); } }
        else if (!there) { if (was.file && !same) replaced.push(`${h.version}: The file was replaced there`); was.file = String(r.fileId); }
        if (!p.files_there) delete was.asked;
      }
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
    const listed = new Set(page.releases.map((r) => parseVersion(r.version)?.join('.'))); for (const [k, h] of here) if (/^https:/.test(h.at ?? '') && !listed.has(k)) replaced.push(`${h.version}: The file is gone there, so it cannot be downloaded`);
    // Those that were there before and not chosen then are not brought in now.
    const rows = await t.all("select import_id, kind, url, state, detail ->> 'n' as n, detail ? 'declaration' as answered from imports where project_id = $1 and kind in ('file', 'image')", [project]), waiting = rows.filter((x) => x.state === 'waiting'), failed = new Map(rows.filter((x) => x.state === 'failed').map((x) => [x.url, x]));
    const before = new Set(seen?.versions), created = new Date(p.created_at).getTime(), onWay = (r: TheirRelease) => waiting.some((x) => x.url === r.url || Number(x.n) === r.n), isNew = (r: TheirRelease) => !here.has(parseVersion(r.version)?.join('.') ?? '') && !onWay(r) && (failed.has(r.url) || (seen ? !before.has(r.n) : Date.parse(r.at) > created));
    const fresh = page.releases.filter((r) => !r.problem && isNew(r)), problems = page.releases.filter((r) => r.problem && r.problem !== 'Listed twice' && isNew(r) && Date.parse(r.at) > created);

    // Images. One that was added here stays, and one that was removed here does not come back. Without anything to compare with, those there now are not new.
    const mine = await t.all('select image_id, moddb_url as url, role::text from project_images where project_id = $1 order by position, image_id', [project]), copied = rows.filter((x) => x.kind === 'image'), known = new Set([...(seen?.images ?? (copied.length ? copied.filter((x) => x.state === 'done').map((x) => x.url) : page.images)), ...waiting.map((x) => x.url), ...mine.map((x) => x.url)]);
    const first = page.images[0], more = imagesOf(page).filter((x) => !known.has(x.url)), card = mine.find((x) => x.role === 'card'), theirsIsCard = follows(card, seen), logo = theirsIsCard ? more.find((x) => x.url === first) : undefined, there = mine.find((x) => x.url && x.url === first);
    // The old thumbnail stays until the new one is here, and one that the author chose stays for good.
    const hold = !!logo || (theirsIsCard && waiting.some((x) => x.url === first)), gone = page.images.length ? mine.filter((x) => x.url && !page.images.includes(x.url) && (x !== card || theirsIsCard)) : [], drop = gone.filter((x) => !(hold && x === card)).map((x) => x.image_id);
    const images = more.map((x) => ({ ...x, detail: x === logo ? { ...x.detail, card: true, ...(card && gone.includes(card) ? { drop: Number(card.image_id) } : {}) } : {} }));
    if (theirsIsCard && there && there !== card) { await t.one("update project_images set role = 'gallery', hidden = false where project_id = $1 and role = 'card'", [project]); await t.one("update project_images set role = 'card', hidden = $2 where image_id = $1", [there.image_id, page.apart]); }
    if (drop.length) {
      await t.one('delete from project_images where project_id = $1 and image_id = any ($2::bigint[])', [project, drop]);
      await t.one("update project_images set role = 'card' where image_id = (select image_id from project_images where project_id = $1 order by position, image_id limit 1) and not exists (select 1 from project_images where project_id = $1 and role = 'card')", [project]);
    }
    const shown = !theirsIsCard ? seen?.card ?? '' : hold ? seen?.card : (await t.one("select moddb_url as url from project_images where project_id = $1 and role = 'card'", [project]))?.url ?? undefined;

    // What failed before is tried again. What was answered for such a file stays with it.
    const retry = fresh.flatMap((r) => { const x = failed.get(r.url); return x?.answered ? [Number(x.import_id)] : []; }), anew = fresh.filter((r) => !failed.get(r.url)?.answered), files = moved.filter(({ r }) => !waiting.some((x) => x.url === r.url)).map(({ release, r }, i) => { const x = waitingFor(page, r); return { position: i, ...x, detail: { ...x.detail, again: release } }; }), list = [...anew.map((r, i) => ({ position: i, ...waitingFor(page, r) })), ...files, ...images];
    await t.one("delete from imports where project_id = $1 and kind in ('file', 'image') and state = 'failed' and import_id <> all ($2::bigint[])", [project, retry]); if (retry.length) await t.one("update imports set state = 'waiting', problem = '', tries = 0, started_at = null where import_id = any ($1::bigint[])", [retry]);
    const ids = [...retry, ...(list.length ? (await t.all(ROWS, [project, user, JSON.stringify(list)])).map((x) => Number(x.import_id)) : [])], coming = new Set(page.releases.filter((r) => onWay(r) || fresh.includes(r)).map((r) => r.n)), next: Seen = { fields, versions: usable(page).filter((n) => !coming.has(n)), images: page.images.filter((u) => known.has(u) && !waiting.some((x) => x.url === u)), card: shown };
    const report: Report = { added: fresh.map((r) => formatVersion(parseVersion(r.version)!)), changed, images: images.length, files: files.length, removed: drop.length + (logo && card && gone.includes(card) ? 1 : 0), problems: [...replaced, ...problems.map((r) => `${r.version}: ${r.problem}`)].slice(0, 5) };
    await t.one('update projects set moddb_seen = $2::text::jsonb, moddb_differs = $3::text::jsonb where project_id = $1', [project, JSON.stringify(next), JSON.stringify(differs)]);
    if (ids.length + changed.length + drop.length) await t.one("insert into audit_log (actor_id, via, action, subject, subject_id, detail) values ($1, 'session', 'project.sync', 'project', $2, $3::text::jsonb)", [user, project, JSON.stringify({ moddb: page.id, versions: report.added, changed })]);
    await t.one("update imports set detail = detail || jsonb_build_object('report', $2::text::jsonb) where import_id = $1", [job, JSON.stringify(report)]);
    return [report, ids] as const;
  });
  if (ids.length) await s.copyLater(ids); return report;
}
/** Run in the background, as everything that waits for the Mod DB is. What was done the first time is not done again when the comments have to be read twice. */
export async function syncMod(s: Services, job: number, project: number, user: number, d: SyncDetail): Promise<Report> {
  const page = await readMod(s, d.mod).catch((e: unknown) => { throw e instanceof Refused ? new Error(e.message) : e; }), report = d.report ?? await compare(s, job, project, user, page, d.take);
  if (d.report) await s.copyLater((await s.db.all("select import_id from imports where project_id = $1 and kind in ('file', 'image') and state = 'waiting' and started_at is null", [project])).map((x) => Number(x.import_id)));  // perhaps they were written down and not sent on
  await copyTalk(s, project, { id: page.id, page: page.page, counts: countsOf(page) }); return report;
}

/** Writes down which mods are to be read again: one, or all that are here. Says how many. */
export async function startSync(s: Services, me: Me, only?: number, take: string[] = [], /** Where the files of this one are from now on. */ there?: boolean): Promise<number> {
  const linked = await linkedTo(s, me.user_id), l = linked?.number ? await modsOf(s, linked.number, true) : linked ? null : []; if (!l) throw new Refused('The Mod DB did not answer. Try again later.', 409);
  const byId = new Map(l.map((m) => [m.id, m])), here = await s.db.all("select project_id, official_id, official_page, name from projects where owner_id = $1 and status <> 'draft' and official_id = any ($2::int[]) and ($3::bigint is null or project_id = $3::bigint) order by lower(name)", [me.user_id, [...byId.keys()], only ?? null]);
  if (!here.length) throw new Refused(only ? 'This is not one of your mods on the Mod DB.' : 'None of your mods here are from the Mod DB.', only ? 403 : 409);
  const rows = here.map((p) => ({ project: p.project_id, url: `${s.config.official}/show/mod/${p.official_page}`, detail: { mod: byId.get(Number(p.official_id))!, take } satisfies SyncDetail })), recent = "i.state = 'waiting' and coalesce(i.started_at, i.created_at) > now() - interval '10 minutes'";
  let moves = false; const ids = (await s.db.tx(async (t) => {
    // People first and then the mods, as everywhere (holdMod).
    await t.one('select 1 from users where user_id = $1 for key share', [me.user_id]); const still = new Set((await t.all('select project_id from projects where project_id = any ($1::bigint[]) and owner_id = $2 order by project_id for key share', [rows.map((r) => r.project), me.user_id])).map((x) => Number(x.project_id)));
    if (there !== undefined && only) {
      moves = !!await t.one('select 1 from projects where project_id = $1 and files_there <> $2', [only, there]); const busy = moves && await t.one(`select 1 from imports i where i.project_id = $1 and i.kind = 'sync' and ${recent}`, [only]);
      if (moves && !busy && still.has(only)) { await t.one('update projects set files_there = $2 where project_id = $1', [only, there]); await t.one("insert into audit_log (actor_id, via, action, subject, subject_id, detail) values ($1, $4, 'project.files', 'project', $2, $3::text::jsonb)", [me.user_id, only, JSON.stringify({ there }), via(me)]); }
    }
    return t.all(`with l as (select * from jsonb_to_recordset($2::text::jsonb) as x(project bigint, url text, detail jsonb)), old as (delete from imports i using l where i.project_id = l.project and i.kind in ('sync', 'comments') and not (i.kind = 'sync' and ${recent}))
    insert into imports (project_id, user_id, kind, position, url, file_name, detail) select l.project, $1, 'sync', 0, l.url, 'Details, comments and download counts', l.detail from l where not exists (select 1 from imports i where i.project_id = l.project and i.kind = 'sync' and ${recent}) returning import_id`, [me.user_id, JSON.stringify(rows.filter((r) => still.has(Number(r.project))))]);
  })).map((x) => Number(x.import_id));
  if (!ids.length && (take.length || moves)) throw new Refused('This mod is being synced. Try again when that is done.', 409);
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

// ---- a form that was open while something else changed the mod
/** What a form was opened with. It goes with it, and comes back when it is saved. */
export const marksOf = async (v: Record<string, unknown>): Promise<string> => JSON.stringify(Object.fromEntries(await Promise.all(Object.entries(v).map(async ([k, x]) => [k, await mark(k, x)]))));
/** What was changed in the form, and for the rest what is there now. */
export async function onlyChanged<T extends Record<string, unknown>>(sent: T, opened: unknown, now: T): Promise<T> {
  let was: Record<string, unknown> = {}; try { was = JSON.parse(String(opened ?? '')) ?? {}; } catch { /* a page from before this */ }
  const r = { ...sent }; for (const k of Object.keys(sent) as (keyof T & string)[]) if (was[k] === await mark(k, sent[k])) r[k] = now[k]; return r;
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
