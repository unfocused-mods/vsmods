// A mod that is here already, read again on the official Mod DB and made the same as it is there. What its author declares exists only here, and stays.
import { disclosureOf } from './catalogue/project.ts';
import { Refused } from './http.ts';
import { hex, sha256 } from './lib/bytes.ts';
import { formatVersion, parseVersion } from './lib/version.ts';
import { ask, copyTalk, detailsOf, Gone, imagesOf, later, LONGEST, modsOf, NOT_COPIED, readMod, waitingFor, type TheirMod, type TheirPage, type TheirRelease, type Which } from './moddb.ts';
import { columns, keepDates, settle, type Declaration } from './publish/publish.ts';
import type { PackageInfo } from './publish/scan.ts';
import type { Db, Services } from './services.ts';

/** What their list says of a mod, without its counts. When this changes, the mod is read in full. */
export const markOf = async (m: TheirMod): Promise<string> => hex(await sha256(JSON.stringify([m.name, m.summary, m.side, [...m.tags].sort(), m.logo, m.alias, m.updated]))).slice(0, 16);

export interface Report { added: string[]; changed: string[]; images: number; removed: number; files: number; problems: string[] }
/** `mark`, `comments`: what the list said when this was written down. `talk`: its comments are read too. `user`: somebody asked for it, so what failed for good is tried once more. */
export interface SyncDetail { mod: Which; mark?: string; comments?: number; talk?: boolean; user?: boolean; report?: Report }

// ---- versions that are not in the list there
type Fate = { why: string } | 'deleted';
const keyOf = (id: string | null, version: string): string => `${(id ?? '').toLowerCase()} ${parseVersion(version)?.join('.') ?? ''}`, NEVER = 'Not on the Mod DB.', ONCE = 20;
/** Retracted or deleted: only the second version of its API says which. Without a clear answer nothing is said, and nothing happens. */
async function fatesOf(s: Services, project: number, page: TheirPage): Promise<Map<number, Fate>> {
  const there = new Set(page.releases.flatMap((r) => [String(r.n), keyOf(r.id, r.version)])), fates = new Map<number, Fate>();
  const missing = (await s.db.all("select release_id as id, identifier, version, official_id as n from releases where project_id = $1 and state in ('public', 'held')", [project])).filter((r) => !there.has(String(r.n)) && !there.has(keyOf(r.identifier, r.version))); if (!missing.length) return fates;
  const all = await ask(s, `/api/v2/mods/${page.id}/releases?ignore-retractions=1`); if (all.status !== 200 || !all.body || typeof all.body !== 'object') return fates;
  const list = new Map(Object.entries(all.body as Record<string, any>).map(([n, r]) => [Number(n), r])), why = (r: any): string => String(r?.retractionReason ?? '').replace(/\s+/g, ' ').trim().slice(0, 300); let asked = 0;
  for (const r of missing) {
    const n = (r.n as number | null) ?? [...list].find(([, x]) => keyOf(String(x?.identifier ?? ''), String(x?.version ?? '')) === keyOf(r.identifier, r.version))?.[0]; if (!n) { fates.set(Number(r.id), { why: NEVER }); continue; }
    if (why(list.get(n))) { fates.set(Number(r.id), { why: why(list.get(n)) }); continue; } if (list.has(n) || asked++ >= ONCE) continue;
    const one = await ask(s, `/api/v2/mods/${page.id}/releases/${n}`); if (one.status === 404) fates.set(Number(r.id), 'deleted'); else if (one.status === 200 && one.body && 'retractionReason' in one.body) fates.set(Number(r.id), { why: why(one.body) || 'Retracted on the Mod DB.' });
  }
  return fates;
}

// ---- making it the same
const FIELDS = [['name', 'Name'], ['summary', 'Summary'], ['body', 'Description'], ['tags', 'Tags'], ['side', 'Side'], ['source_url', 'Repository URL'], ['issues_url', 'Issues'], ['wiki_url', 'Wiki'], ['website_url', 'Website'], ['video_url', 'Video']] as const;
/** "games:1.4.2" and the like, for a person. Versions with the same change are named together. */
export function told(keys: string[]): string[] {
  const of = (k: string) => keys.filter((x) => x.startsWith(`${k}:`)).map((x) => x.slice(k.length + 1)), some = (l: string[]) => (l.length > 4 ? `${l.slice(0, 3).join(', ')} and ${l.length - 3} more` : l.join(', '));
  return [...FIELDS.filter(([k]) => keys.includes(k)).map(([, t]) => t), ...([['games', 'Game versions'], ['log', 'Changelog'], ['retracted', 'Retracted:'], ['restored', 'Not retracted any more:'], ['deleted', 'Deleted:']] as const).flatMap(([k, t]) => { const l = of(k); return l.length ? [`${t}${t.endsWith(':') ? '' : ' of'} ${some(l)}`] : []; })];
}
const same = (a: unknown, b: unknown): boolean => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);

/** Everything but the comments and the files themselves, at once or not at all. */
async function apply(s: Services, job: number, project: number, user: number, page: TheirPage, d: SyncDetail, fates: Map<number, Fate>): Promise<Report> {
  const [report, ids] = await s.db.tx(async (t) => {
    const p = await t.one("select name, summary, body, body_format, tags, side::text, source_access::text, source_url, moddb_source_url, issues_url, wiki_url, website_url, video_url, source_correction, away, created_at from projects where project_id = $1 and status <> 'draft' for update", [project]);
    if (!p || !await t.one("select 1 from imports where import_id = $1 and state = 'waiting'", [job])) throw new Refused('This mod is not here any more.', 404);
    const changed: string[] = [], log = (action: string, subject: string, id: number, detail: object) => t.one("insert into audit_log (actor_id, via, action, subject, subject_id, detail) values ($1, $2, $3, $4, $5, $6::text::jsonb)", [d.user ? user : null, d.user ? 'session' : 'system', action, subject, id, JSON.stringify(detail)]);

    // The page of the mod. A description that is too long for this site stays as it was. The repository is the one that is named there, and a link that its author typed here while there is none there.
    const x = await detailsOf(t, page), long = page.text.length > LONGEST, link = x.sourceUrl, open = p.source_access === null || p.source_access === 'public';
    const now: Record<string, unknown> = { name: x.name, summary: page.summary === null ? p.summary : x.summary, body: long ? p.body : x.body, body_format: long ? p.body_format : x.format, tags: x.tags, side: page.side, source_url: link && open && !p.source_correction ? link : p.source_url, issues_url: x.links.issues_url, wiki_url: x.links.wiki_url, website_url: x.links.website_url, video_url: x.links.video_url };
    for (const [k] of FIELDS) if (!same(now[k], p[k])) changed.push(k);
    if (changed.length || !same(link, p.moddb_source_url)) await t.one(`update projects set name = $2, summary = $3, body = $4, body_format = $5, body_text = $6, tags = $7, side = $8::text::mod_side, source_url = $9, source_access = case when $9::text is not null and source_access is null then 'public' else source_access end, issues_url = $10, wiki_url = $11, website_url = $12, video_url = $13, moddb_source_url = $14 where project_id = $1`,
      [project, ...columns({ ...x, name: now.name as string, summary: now.summary as string, body: now.body as string, format: now.body_format as 'html' }), now.side, now.source_url, now.issues_url, now.wiki_url, now.website_url, now.video_url, link]);

    // Its versions.
    const mine = await t.all(`select r.release_id as id, r.identifier, r.version, r.state::text, r.changelog_md as log, r.official_id as n, r.official_file as file, r.created_at, f.object_key as at, array(select g.game_version from release_game_versions g where g.release_id = r.release_id) as games, exists (select 1 from ai_disclosures a where a.release_id = r.release_id) as answered
      from releases r left join release_files f on f.release_id = r.release_id and f.platform = 'any' where r.project_id = $1 order by r.version_key desc`, [project]);
    const byNumber = new Map(mine.filter((h) => h.n).map((h) => [Number(h.n), h])), byKey = new Map(mine.map((h) => [keyOf(h.identifier, h.version), h])), found = new Map<number, TheirRelease>(), problems: string[] = [];
    for (const r of page.releases) { const h = r.problem === 'Listed twice' ? undefined : byNumber.get(r.n) ?? byKey.get(keyOf(r.id, r.version)); if (h && !found.has(Number(h.id))) found.set(Number(h.id), r); }
    const jobs = await t.all("select import_id, kind, url, state, problem, detail ->> 'n' as n, detail ? 'declaration' as answered from imports where project_id = $1 and kind in ('file', 'image')", [project]), waiting = jobs.filter((j) => j.state === 'waiting'), onWay = (r: TheirRelease) => waiting.some((j) => j.url === r.url || (j.kind === 'file' && Number(j.n) === r.n));
    // What failed because the Mod DB did not send it is tried again. Anything else would fail again, unless somebody asks for it.
    const lost = (url: string) => !d.user && jobs.some((j) => j.url === url && j.state === 'failed' && j.problem !== NOT_COPIED), moved: { release: number; r: TheirRelease }[] = [], counts: object[] = [];
    for (const h of mine) {
      const r = found.get(Number(h.id)), fate = r ? undefined : fates.get(Number(h.id)), version = h.version as string;
      if (!r) {
        if (!fate || h.state === 'blocked' || h.state === 'retracted') continue;
        // The last one stays, as retracted: a mod has at least one version.
        if (h.state === 'held' || (fate === 'deleted' && mine.some((o) => o !== h && o.state !== 'held' && fates.get(Number(o.id)) !== 'deleted'))) { await t.one('delete from releases where release_id = $1', [h.id]); await log('release.delete', 'project', project, { version }); changed.push(`deleted:${version}`); continue; }
        const why = fate === 'deleted' ? 'Deleted on the Mod DB.' : fate.why; await t.one("update releases set state = 'retracted', retraction = $2 where release_id = $1", [h.id, why]); await log('release.retract', 'release', h.id, { why }); changed.push(`retracted:${version}`); continue;
      }
      counts.push({ id: Number(h.id), n: r.n, downloads: r.downloads }); if (h.state === 'blocked') continue;
      if (h.state === 'retracted') { await t.one("update releases set state = $2::text::release_state, retraction = null where release_id = $1", [h.id, h.answered ? 'public' : 'held']); await log('release.restore', 'release', h.id, {}); changed.push(`restored:${version}`); }
      if (r.games.length && !same([...r.games].sort(), [...h.games].sort())) {
        await t.one('delete from release_game_versions where release_id = $1 and game_version <> all ($2::text[])', [h.id, r.games]); await t.one('insert into release_game_versions (release_id, game_version) select $1, unnest($2::text[]) on conflict do nothing', [h.id, r.games]); changed.push(`games:${version}`);
      }
      if (r.log !== h.log) { await t.one('update releases set changelog_md = $2 where release_id = $1', [h.id, r.log]); changed.push(`log:${version}`); }
      // Another file is read before it is offered: it has to be the same mod and version, and its checksum is shown. The same file at another address is not read again.
      if (r.problem || !r.url) continue; const known = /^https:/.test(h.at ?? '') && !!r.fileId && Number(h.file) === r.fileId;
      if (known) { if (h.at !== r.url) await t.one("update release_files set object_key = $2 where release_id = $1 and platform = 'any'", [h.id, r.url]); } else if (!onWay(r) && !lost(r.url)) moved.push({ release: Number(h.id), r });
    }
    if (counts.length) await t.one('update releases r set official_id = x.n, downloads = x.downloads from jsonb_to_recordset($1::text::jsonb) as x(id bigint, n int, downloads bigint) where r.release_id = x.id and (r.official_id, r.downloads) is distinct from (x.n, x.downloads)', [JSON.stringify(counts)]);
    const taken = new Set([...found.values()].map((r) => r.n)), created = new Date(p.created_at).getTime(), missing = page.releases.filter((r) => r.problem !== 'Listed twice' && !taken.has(r.n) && !onWay(r)), fresh = missing.filter((r) => !r.problem && !lost(r.url));
    problems.push(...missing.filter((r) => r.problem && Date.parse(r.at) > created).map((r) => `${r.version}: ${r.problem}`), ...missing.filter((r) => !r.problem && lost(r.url)).map((r) => `${r.version}: ${jobs.find((j) => j.url === r.url && j.state === 'failed')!.problem}`));
    if (changed.some((k) => /^(games|deleted|retracted|restored):/.test(k))) { await settle(t, project); await keepDates(t, project); }

    // Its images, in the order they have there. The first is the thumbnail. The old thumbnail stays until the new one is here.
    const have = await t.all('select image_id as id, moddb_url as url, role::text, position, hidden from project_images where project_id = $1 order by position, image_id', [project]), all = imagesOf(page), here = new Map(have.filter((i) => i.url).map((i) => [i.url as string, i])), coming = all.filter((i) => !here.has(i.url) && !waiting.some((j) => j.url === i.url) && !lost(i.url));
    const first = page.images[0], card = have.find((i) => i.role === 'card'), hold = !!first && !here.has(first) && (coming.some((i) => i.url === first) || waiting.some((j) => j.url === first)), old = have.filter((i) => !i.url || !page.images.includes(i.url)), drop = old.filter((i) => !(hold && i === card));
    if (drop.length) await t.one('delete from project_images where project_id = $1 and image_id = any ($2::bigint[])', [project, drop.map((i) => i.id)]);
    const order = have.filter((i) => i.url && page.images.includes(i.url) && Number(i.position) !== page.images.indexOf(i.url)); if (order.length) await t.one('update project_images i set position = x.at from jsonb_to_recordset($1::text::jsonb) as x(id bigint, at int) where i.image_id = x.id', [JSON.stringify(order.map((i) => ({ id: Number(i.id), at: page.images.indexOf(i.url) })))]);
    const lead = first ? here.get(first) : undefined; if (lead && (lead.role !== 'card' || lead.hidden !== page.apart)) { await t.one("update project_images set role = 'gallery', hidden = false where project_id = $1 and role = 'card' and image_id <> $2", [project, lead.id]); await t.one("update project_images set role = 'card', hidden = $2 where image_id = $1", [lead.id, page.apart]); }
    await t.one("update project_images set role = 'card' where image_id = (select image_id from project_images where project_id = $1 order by position, image_id limit 1) and not exists (select 1 from project_images where project_id = $1 and role = 'card')", [project]);
    const images = coming.map((i) => (i.url === first && hold && card && old.includes(card) ? { ...i, detail: { ...i.detail, drop: Number(card.id) } } : i));

    // What is to be fetched. What its author answered for a file that did not arrive stays with it.
    const again = (url: string) => jobs.find((j) => j.kind === 'file' && j.state === 'failed' && j.answered && j.url === url), retry = fresh.flatMap((r) => { const j = again(r.url); return j ? [Number(j.import_id)] : []; }), files = [...fresh.filter((r) => !again(r.url)).map((r) => waitingFor(page, r)), ...moved.map(({ release, r }) => { const w = waitingFor(page, r); return { ...w, detail: { ...w.detail, again: release } }; })].map((f, i) => ({ ...f, position: i, detail: { ...f.detail, ...(d.user ? {} : { auto: true }) } })), urls = [...files, ...images].map((f) => f.url);
    await t.one("delete from imports where project_id = $1 and kind in ('file', 'image') and state = 'failed' and url = any ($2::text[]) and import_id <> all ($3::bigint[])", [project, urls, retry]); if (retry.length) await t.one("update imports set state = 'waiting', problem = '', tries = 0, started_at = null where import_id = any ($1::bigint[])", [retry]);
    const ids = [...retry, ...await later(t, project, user, [...files, ...images])], report: Report = { added: fresh.map((r) => formatVersion(parseVersion(r.version)!)), changed, images: images.length, files: moved.length, removed: old.length, problems: problems.slice(0, 5) };
    await t.one(`update projects set downloads = $2, follows = $3, trend = $4, moddb_read_at = now(), moddb_mark = coalesce($5, moddb_mark), moddb_missing = 0, official_page = $6, status = case when away = 'gone' and status = 'private' then 'published' else status end, away = nullif(away, 'gone') where project_id = $1`, [project, page.downloads, page.follows, page.trending, d.mark ?? null, page.page]);
    if (p.away === 'gone') await log('project.back', 'project', project, { moddb: page.id });
    if (ids.length + changed.length + drop.length) await log('project.sync', 'project', project, { moddb: page.id, versions: report.added, changed });
    await t.one("update imports set detail = detail || jsonb_build_object('report', $2::text::jsonb) where import_id = $1", [job, JSON.stringify(report)]);
    return [report, ids] as const;
  });
  if (ids.length) await s.copyLater(ids); return report;
}
/** Run in the background, as everything that waits for the Mod DB is. What was done the first time is not done again when the comments have to be read twice. */
export async function syncMod(s: Services, job: number, project: number, user: number, d: SyncDetail): Promise<Report> {
  let report = d.report;
  if (report) await s.copyLater((await s.db.all("select import_id from imports where project_id = $1 and kind in ('file', 'image') and state = 'waiting' and started_at is null", [project])).map((x) => Number(x.import_id)));  // perhaps they were written down and not sent on
  else {
    const page = await readMod(s, d.mod).catch((e: unknown) => { if (e instanceof Refused && !(e instanceof Gone)) throw new Error(e.message); throw e; }).catch(async (e: unknown) => { if (e instanceof Gone) await hide(s, project, 'gone', d.user ? user : null); throw e; });
    report = await apply(s, job, project, user, page, d, await fatesOf(s, project, page));
  }
  if (d.talk) await copyTalk(s, project, { id: d.mod.id, page: d.mod.asset, ...(d.comments === undefined ? {} : { count: d.comments }) }); return report;
}

/** Not shown any more, because the Mod DB does not have it or says that it is somebody else's. Nothing of it is removed. */
export async function hide(s: Services, project: number, why: 'gone' | 'owner', by: number | null = null): Promise<boolean> {
  return s.db.tx(async (t) => {
    const p = await t.one("select status::text from projects where project_id = $1 and away is distinct from $2 and status <> 'draft' for update", [project, why]); if (!p) return false;
    await t.one("update projects set away = $2, status = case when status = 'published' then 'private' else status end where project_id = $1", [project, why]);
    await t.one("insert into audit_log (actor_id, via, action, subject, subject_id, detail) values ($1, $2, 'project.away', 'project', $3, $4::text::jsonb)", [by, by ? 'session' : 'system', project, JSON.stringify({ why })]); return true;
  });
}
/** The Mod DB says that it is its owner's after all. */
export const show = (db: Db, project: number): Promise<unknown> => db.one("update projects set status = case when status = 'private' then 'published' else status end, away = null where project_id = $1 and away = 'owner'", [project]);

// ---- writing down what is to be read
const RECENT = "i.state = 'waiting' and coalesce(i.started_at, i.created_at) > now() - interval '10 minutes'";
/** These mods are read again in the background. One that is being read already is not read twice. Says how many are. */
export async function queue(s: Services, kind: 'sync' | 'comments', l: { project: number; detail: object }[]): Promise<number> {
  if (!l.length) return 0;
  const ids = (await s.db.tx(async (t) => {
    const still = await t.all("select project_id, owner_id from projects p where project_id = any ($1::bigint[]) and status <> 'draft' and not exists (select 1 from imports i where i.project_id = p.project_id and i.kind in ('sync', $2) and " + RECENT + ') order by project_id for key share', [l.map((x) => x.project), kind]), of = new Map(still.map((p) => [Number(p.project_id), Number(p.owner_id)])), rows = l.filter((x) => of.has(Number(x.project))).map((x) => ({ project: x.project, owner: of.get(Number(x.project)), detail: x.detail }));
    await t.one("delete from imports where project_id = any ($1::bigint[]) and kind in ('sync', 'comments')", [rows.map((x) => x.project)]);
    return t.all("insert into imports (project_id, user_id, kind, position, url, file_name, detail) select x.project, x.owner, $2, 0, $3 || '/show/mod/' || p.official_page, case $2 when 'sync' then 'Details, images and versions' else 'Comments' end, x.detail from jsonb_to_recordset($1::text::jsonb) as x(project bigint, owner bigint, detail jsonb) join projects p on p.project_id = x.project returning import_id", [JSON.stringify(rows), kind, s.config.official]);
  })).map((x) => Number(x.import_id));
  if (ids.length) await s.copyLater(ids); return ids.length;
}
/** Somebody on its team wants it now. The summary is only in the list of its owner's mods. False: it is being read already. */
export async function syncNow(s: Services, p: { id: number; official_id: number | null; official_page: number | null; owner_id: number }): Promise<boolean> {
  if (!p.official_id || !p.official_page) throw new Refused('This mod is not from the Mod DB.', 409);
  const number = (await s.db.one("select number from user_identities where user_id = $1 and provider = 'moddb'", [p.owner_id]))?.number as number | null | undefined, m = number ? (await modsOf(s, number, true))?.find((x) => x.id === Number(p.official_id)) : undefined;
  return await queue(s, 'sync', [{ project: p.id, detail: { mod: { id: Number(p.official_id), asset: m?.asset ?? Number(p.official_page), summary: m?.summary ?? null }, ...(m ? { mark: await markOf(m), comments: m.comments } : {}), talk: true, user: true } satisfies SyncDetail }]) > 0;
}

// ---- a form that was open while something else changed the mod
const even = (v: unknown): unknown => (typeof v === 'string' ? v.replace(/\r\n?/g, '\n').trim() : Array.isArray(v) ? (v.length ? [...v].sort() : '') : v ?? '');
const address = (v: unknown): unknown => (typeof v === 'string' && URL.canParse(v) ? new URL(v).href : v);
const mark = async (k: string, v: unknown): Promise<string> => hex(await sha256(JSON.stringify(even(k.endsWith('_url') ? address(v) : v)))).slice(0, 16);
/** What a form was opened with. It goes with it, and comes back when it is saved. */
export const marksOf = async (v: Record<string, unknown>): Promise<string> => JSON.stringify(Object.fromEntries(await Promise.all(Object.entries(v).map(async ([k, x]) => [k, await mark(k, x)]))));
/** What was changed in the form, and for the rest what is there now. */
export async function onlyChanged<T extends Record<string, unknown>>(sent: T, opened: unknown, now: T): Promise<T> {
  let was: Record<string, unknown> = {}; try { was = JSON.parse(String(opened ?? '')) ?? {}; } catch { /* a page from before this */ }
  const r = { ...sent }; for (const k of Object.keys(sent) as (keyof T & string)[]) if (was[k] === await mark(k, sent[k])) r[k] = now[k]; return r;
}

// ---- a new version has the answers of the one before it
export interface Carried { d: Declaration; reason: string; /** The version that the answers were given for. */ from: string; by: number | null; at: Date }
/** Null: its author has to answer first. That is so for executable files that nobody has given a reason for, and for compiled code in a mod whose source is said to be in the download. */
export async function carriedFor(db: Db, project: number, status: string, i: Pick<PackageInfo, 'version' | 'programs' | 'compiled'>): Promise<Carried | null> {
  if (status === 'draft') return null;
  const r = await db.one("select r.release_id, r.version, r.sexual_content as sexual, a.carried_from, a.declared_by as by, a.declared_at as at, (select x.program_reason from releases x where x.project_id = $1 and x.program_reason <> '' order by x.version_key desc limit 1) as reason, p.source_access::text as source from releases r join ai_disclosures a using (release_id) join projects p using (project_id) where r.project_id = $1 and r.state in ('public', 'retracted') order by r.version_key < $2::int[] desc, r.version_key desc limit 1", [project, parseVersion(i.version)]), d = r && await disclosureOf(db, r.release_id);
  if (!r || !d || (i.programs.length && !r.reason) || (i.compiled && r.source === 'in_package')) return null;
  return { d: { sexual: r.sexual, code: d.code, providers: d.providers, other: d.provider_other, notes: d.notes, answers: [...d.answers].map(([k, methods]) => { const [category, place] = k.split(':') as [string, string]; return { category, place, methods }; }) }, reason: r.reason ?? '', from: r.carried_from ?? r.version, by: r.by, at: r.at };
}
