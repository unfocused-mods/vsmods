// What an author answers for a mod and its versions. The forms on the site, the API and the MCP server all come here, so that none of them can do more than another.
// Everything else about a mod is changed on the Mod DB, and read there (mirror.ts).
import { via, type Me } from '../auth/session.ts';
import { releasesOf, type Project, type Release } from '../catalogue/project.ts';
import { atMost, Refused } from '../http.ts';
import { announceNow } from '../notify.ts';
import type { Db, Services } from '../services.ts';
import { stillMay } from '../team.ts';
import { confirm, finishMod, readBasics, readDeclaration, readDonate, readReason, redeclare, type Basics } from './publish.ts';

const COMPILED = 'The download holds compiled code, so its source is Public or Closed.';
const log = (t: Db, me: Me, action: string, subject: string, id: number, detail: object) => t.one('insert into audit_log (actor_id, via, action, subject, subject_id, detail) values ($1, $6, $2, $3, $4, $5::text::jsonb)', [me.user_id, action, subject, id, JSON.stringify(detail), via(me)]);
const finished = (p: Project): void => { if (p.status === 'draft') throw new Refused(`Finish ${p.name} first.`, 409); };

/** Locks the mod. What a moderator set for source and licence stays, and the repository is the one that is named on the Mod DB, also where either changed while the form was open. */
async function saveBasics(t: Db, id: number, b: Basics): Promise<Basics> {
  const is = (await t.one('select source_correction, source_access::text, source_url, licence_spdx, moddb_source_url from projects where project_id = $1 for update', [id]))!;
  const now: Basics = is.source_correction ? { category: b.category, source: is.source_access, sourceUrl: is.source_url, licence: is.licence_spdx } : { ...b, sourceUrl: b.source === 'public' ? is.moddb_source_url ?? b.sourceUrl : null };
  await t.one('update projects set category_id = $2, licence_spdx = $3, source_access = $4::text::source_access, source_url = $5 where project_id = $1', [id, now.category, now.licence, now.source, now.sourceUrl]); return now;
}
/** What the form says, and for what it does not ask, what the mod has. */
async function basicsOf(db: Db, p: Project, f: FormData): Promise<Basics> {
  for (const [k, x] of [['category', p.category_id], ['source', p.source_access], ['source_url', p.source_url], ['licence', p.licence_spdx]] as const) if (!f.has(k) || (p.source_correction && k !== 'category')) f.set(k, x ?? '');
  return readBasics(db, f, p.moddb_source_url);
}
/** The reason for the executable files of these versions. It can be changed, not taken away. */
async function saveReason(t: Db, project: number, releases: number[], reason: string): Promise<void> {
  if (!await t.one("select 1 from releases where project_id = $1 and release_id = any ($2::bigint[]) and programs <> '{}' limit 1", [project, releases])) return;
  if (!reason) throw new Refused('Executable files: say why the mod needs them.'); await t.one("update releases set program_reason = $3 where project_id = $1 and release_id = any ($2::bigint[]) and programs <> '{}'", [project, releases, reason]);
}
/** The version whose labels the mod has. */
export const currentOf = (p: Project, l: Release[]): Release | undefined => l.find((r) => r.release_id === p.current_release) ?? l.find((r) => r.state === 'public');

/** An imported mod, or new versions of one, that wait for answers. `compiled`: one of them holds compiled code. */
export async function finish(s: Services, me: Me, p: Project, f: FormData, compiled: boolean): Promise<void> {
  const d = readDeclaration(f), b = await basicsOf(s.db, p, f); await atMost(s, me, 'publish');
  await s.db.tx(async (t) => {
    await stillMay(t, me, p.id); if (!await t.one('select 1 from projects where project_id = $1 and status = $2::text::project_status for update', [p.id, p.status])) throw new Refused('This mod is finished already.', 409);
    if ((await saveBasics(t, p.id, b)).source === 'in_package' && compiled) throw new Refused(COMPILED); await finishMod(t, me, p.id, d, readReason(f));
  });
  await announceNow(s, p.id);
}

export async function editMod(s: Services, me: Me, p: Project, f: FormData): Promise<void> {
  const { db } = s, b = await basicsOf(db, p, f), donate = readDonate(f); await atMost(s, me, 'edit'); finished(p);
  const l = (await releasesOf(db, p.id, true)).filter((r) => r.state !== 'held'), now = currentOf(p, l), ids = f.get('apply') === 'all' ? l.map((r) => r.release_id) : now ? [now.release_id] : [], answers = f.has('code') ? readDeclaration(f) : null;
  await db.tx(async (t) => {
    await stillMay(t, me, p.id); const x = await saveBasics(t, p.id, b); if (x.source === 'in_package' && l.some((r) => r.state === 'public' && r.compiled_code !== false)) throw new Refused(COMPILED);
    if (answers) await redeclare(t, me, p.id, ids, answers, '', f.get('confirmed') === '1'); if (f.has('program_reason')) await saveReason(t, p.id, ids, readReason(f));
    await t.one('update projects set donate_url = $2, obsolete = $3, obsolete_note = $4 where project_id = $1', [p.id, donate, f.get('obsolete') === '1', String(f.get('obsolete_note') ?? '').trim().slice(0, 120)]);
    await log(t, me, 'project.edit', 'project', p.id, { source: x.source, licence: x.licence });
  });
}
export async function editVersion(s: Services, me: Me, p: Project, r: Release, f: FormData): Promise<void> {
  const answers = f.has('code') ? readDeclaration(f) : null; if (r.state === 'held') throw new Refused(`Finish ${p.name} first.`, 409); await atMost(s, me, 'edit');
  await s.db.tx(async (t) => {
    await stillMay(t, me, p.id); if (answers) await redeclare(t, me, p.id, [r.release_id], answers, '', f.get('confirmed') === '1'); if (f.has('program_reason')) await saveReason(t, p.id, [r.release_id], readReason(f));
  });
}
/** The answers that these versions had from the one before are right for them too. Nothing: all of them. */
export async function confirmAnswers(s: Services, me: Me, p: Project, releases: number[] | null = null): Promise<void> {
  await atMost(s, me, 'edit'); finished(p); await s.db.tx(async (t) => { await stillMay(t, me, p.id); await confirm(t, me, p.id, releases); });
}
/** A mod that its author had made private, from before every mod here was public. */
export async function makeVisible(s: Services, me: Me, p: Project): Promise<void> {
  await atMost(s, me, 'edit');
  await s.db.tx(async (t) => { await stillMay(t, me, p.id); if (!await t.one("update projects set status = 'published' where project_id = $1 and status = 'private' and away is null returning 1", [p.id])) throw new Refused('This mod is not private.', 409); await log(t, me, 'project.edit', 'project', p.id, { visibility: 'published' }); });
}
