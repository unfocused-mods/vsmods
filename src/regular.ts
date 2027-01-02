// What is asked of the official Mod DB at regular times, for the mods that are here. Everything that is more than a count is read in the background (mirror.ts).
import { Refused } from './http.ts';
import { tell } from './lib/tell.ts';
import { hide, markOf, queue, show, type SyncDetail } from './mirror.ts';
import { ask, modsAt, modsOf, type TheirMod } from './moddb.ts';
import type { Services } from './services.ts';

/** Minutes between two of each. The first two are one request each, and the third is 5 MB once an hour. */
const EVERY = { newest: 10, comments: 30, all: 60 } as const;
type What = keyof typeof EVERY;
/** Now, or not yet. After a failure it waits twice as long, and then twice as long again, up to 32 times. Of several servers that ask at once, one is told yes. */
const due = async (s: Services, what: What): Promise<Record<string, any> | null> => (await s.db.one('insert into moddb_reads (what) values ($1) on conflict (what) do update set asked_at = now() where moddb_reads.asked_at < now() - make_interval(mins => ($2::int - 2) * (1 << least(moddb_reads.fails, 5))) returning seen', [what, EVERY[what]]))?.seen ?? null;
async function read(s: Services, what: What, work: (seen: Record<string, any>) => Promise<Record<string, any>>): Promise<void> {
  const seen = await due(s, what); if (!seen) return;
  try { const now = await work(seen); await s.db.one("update moddb_reads set done_at = now(), fails = 0, problem = '', seen = $2::text::jsonb where what = $1", [what, JSON.stringify(now)]); } catch (e) {
    console.error('moddb', what, e); await s.db.one('update moddb_reads set fails = fails + 1, problem = $2 where what = $1', [what, (e instanceof Error ? e.message : String(e)).slice(0, 300)]);
  }
}
const SILENT = 'The Mod DB did not answer, or not with a list.';

/** By a timer, every ten minutes. With no mod here there is nothing to ask. */
export async function regular(s: Services): Promise<void> {
  if (!await s.db.one("select 1 from projects where official_id is not null and status <> 'draft' limit 1")) return;
  await read(s, 'all', async (seen) => {
    const l = await modsAt(s, '', 60_000); if (!l?.length) throw new Error(SILENT);
    // Half a list would make the rest look as if it had been removed. Its counts are still right.
    const short = l.length < 0.9 * (seen.n ?? 0) && (seen.short ?? 0) < 24; await look(s, l, short ? 'some' : 'all'); if (short) console.error('moddb', `The list has ${l.length} mods and had ${seen.n}.`); return short ? { ...seen, short: (seen.short ?? 0) + 1 } : { n: l.length };
  });
  await read(s, 'newest', async () => { const l = await modsAt(s, '?orderby=lastreleased&limit=100'); if (!l?.length) throw new Error(SILENT); await look(s, l, 'some'); return {}; });
  await read(s, 'comments', async (seen) => {
    const { status, body } = await ask(s, '/api/comments', 30_000); if (status !== 200 || !Array.isArray(body?.comments)) throw new Error(SILENT);
    const l = (body.comments as any[]).map((c) => ({ page: Number(c?.assetid), at: String(c?.lastmodified ?? '') })).filter((c) => Number.isSafeInteger(c.page) && /^\d{4}-/.test(c.at)), last = String(seen.last ?? ''), pages = [...new Set(l.filter((c) => c.at > last).map((c) => c.page))];
    // The first time there is nothing to compare with.
    if (last && pages.length) await queue(s, 'comments', (await s.db.all("select project_id, official_id, official_page from projects where official_page = any ($1::int[]) and status <> 'draft' and away is null", [pages])).map((p) => ({ project: Number(p.project_id), detail: { id: Number(p.official_id), page: Number(p.official_page) } })));
    return { last: l.reduce((a, c) => (c.at > a ? c.at : a), last) };
  });
}

/** Of a mod that is here: its counts at once, and everything else in the background when something has changed. `which`: whether a mod that is not in this list is not there. */
export async function look(s: Services, l: TheirMod[], which: 'all' | 'some'): Promise<void> {
  const here = await s.db.all(`select p.project_id as id, p.official_id as mod, p.official_page as page, p.owner_id as owner, p.away, p.moddb_mark as mark, p.moddb_comments as comments, p.moddb_missing as missing, p.moddb_author as author, p.name, p.moddb_read_at as read, i.label, i.number, u.email::text
    from projects p join users u on u.user_id = p.owner_id left join user_identities i on i.user_id = p.owner_id and i.provider = 'moddb' where p.official_id is not null and p.status <> 'draft' order by p.moddb_read_at nulls first`), byId = new Map(l.map((m) => [m.id, m])), found = here.flatMap((h) => { const m = byId.get(Number(h.mod)); return m ? [{ h, m }] : []; });
  if (found.length) await s.db.one(`update projects p set downloads = x.d, follows = x.f, trend = x.t, moddb_missing = 0 from jsonb_to_recordset($1::text::jsonb) as x(id bigint, d bigint, f int, t real) where p.project_id = x.id and (p.downloads, p.follows, p.trend, p.moddb_missing) is distinct from (x.d, x.f, x.t, 0)`, [JSON.stringify(found.map(({ h, m }) => ({ id: Number(h.id), d: m.downloads, f: m.follows, t: m.trending })))]);

  for (const { h, m } of found) if (m.author !== h.author || h.away === 'owner') await whose(s, h, m).catch((e: unknown) => console.error('moddb', 'owner', h.id, e));
  // Once a day each is read in full, because a description or a changelog can change without anything in the list. Those that waited longest are first, and not all in one hour.
  const jobs: { project: number; detail: SyncDetail }[] = [], talks: { project: number; detail: object }[] = [], day = Date.now() - 23 * 3600e3; let old = which === 'all' ? Math.ceil(here.length / 12) : 0;
  for (const { h, m } of found) {
    const mark = await markOf(m), talk = m.comments !== h.comments, late = old > 0 && new Date(h.read ?? 0).getTime() < day; if (late) old--;
    if (mark !== h.mark || late || h.away === 'gone') jobs.push({ project: Number(h.id), detail: { mod: { id: m.id, asset: m.asset, summary: m.summary }, mark, comments: m.comments, talk } }); else if (talk) talks.push({ project: Number(h.id), detail: { id: m.id, page: m.asset, count: m.comments } });
  }
  if (which === 'all') {
    // Missing twice in a row: its own page says whether it is gone.
    const not = here.filter((h) => !byId.has(Number(h.mod)) && h.away !== 'gone'); if (not.length) await s.db.one('update projects set moddb_missing = least(moddb_missing + 1, 1000) where project_id = any ($1::bigint[])', [not.map((h) => h.id)]);
    for (const h of not) if (h.missing % 24 === 1) jobs.push({ project: Number(h.id), detail: { mod: { id: Number(h.mod), asset: Number(h.page), summary: null } } });
  }
  await queue(s, 'sync', jobs); await queue(s, 'comments', talks);
}

/** The name of its owner there is another one: the same person with a new name, or somebody else. Two people can have one name, so the list of the owner's own mods decides. */
async function whose(s: Services, h: Record<string, any>, m: TheirMod): Promise<void> {
  const keep = () => s.db.one('update projects set moddb_author = $2 where project_id = $1', [h.id, m.author]);
  if (h.author === null && m.author === h.label) { await keep(); return; } if (!h.number) return;  // nobody is linked, so there is nothing to compare with
  const theirs = await modsOf(s, h.number, true); if (!theirs) throw new Refused(SILENT, 409);
  if (theirs.some((x) => x.id === m.id)) { await keep(); if (h.away === 'owner') await show(s.db, h.id); if (h.label !== m.author) await s.db.one("update user_identities set label = $3 where user_id = $1 and provider = 'moddb' and number = $2", [h.owner, h.number, m.author]); return; }
  if (await hide(s, h.id, 'owner')) await tell(s, h.email, `${h.name} is not on vsmods any more`, [`On the Mod DB, ${h.name} belongs to ${m.author} now, so vsmods does not show it. It comes back when ${m.author} imports it, or when it is yours again there.`]);
}
