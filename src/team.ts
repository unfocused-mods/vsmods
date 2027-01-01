// The people of a mod: asking them, what they may do, and handing the mod to somebody else. The owner decides, and nobody joins or takes over without saying yes.
import { nowNamed } from './auth/names.ts';
import { stillWorks, type Access } from './auth/access.ts';
import type { Me } from './auth/session.ts';
import { Refused } from './http.ts';
import { tell, type Told } from './lib/tell.ts';
import { KEEP } from './policy.ts';
import type { Db, Services } from './services.ts';

export const ROLES = [['maintainer', 'Maintainer', 'Edits the mod, publishes versions, removes comments. Gets the mod if its owner deletes their account.'], ['contributor', 'Contributor', 'Named on the mod’s page. Can open the mod while it is private. Cannot edit it.']] as const;
export type Role = (typeof ROLES)[number][0];
export const roleName = (k: string | null): string => (k === 'owner' ? 'Owner' : ROLES.find(([x]) => x === k)?.[1] ?? '');
export const readRole = (x: unknown): Role => { const r = ROLES.find(([k]) => k === x); if (!r) throw new Refused('Choose the role.'); return r[0]; };
/** People on one team, and asked to join it. */
const MOST = 30;

const RECENT = `interval '${KEEP.invitation} days'`;
/** Still to be answered. */
const open = (x: string): string => `${x}.declined_at is null and ${x}.asked_at > now() - ${RECENT}`;
/** What nobody answered, and what was declined, is forgotten after the time that the privacy policy names. */
export async function forgetAsked(db: Db, project: number | null = null): Promise<void> {
  const old = `coalesce(declined_at, asked_at) < now() - ${RECENT} and ($1::bigint is null or project_id = $1)`;
  await db.one(`delete from project_members where accepted_at is null and ${old}`, [project]); await db.one(`delete from project_transfers where ${old}`, [project]);
  await db.one(`update project_members set asked_role = null, declined_at = null where accepted_at is not null and (asked_role is not null or declined_at is not null) and ${old}`, [project]);
}

/** `asked`: a contributor who has been asked to be a maintainer. */
export interface Member { user_id: number; handle: string; name: string; closed: boolean; role: Role; asked: Role | null; asked_at: Date; accepted_at: Date | null; declined_at: Date | null }
export const membersOf = (db: Db, project: number): Promise<Member[]> => db.all<Member>('select m.user_id, u.handle::text, u.display_name as name, u.deleted_at is not null as closed, m.role::text as role, m.asked_role::text as asked, m.asked_at, m.accepted_at, m.declined_at from project_members m join users u using (user_id) where m.project_id = $1 order by m.accepted_at nulls last, m.asked_at, m.user_id', [project]);
export interface Offer { user_id: number; handle: string; name: string; stays: Role | null; asked_at: Date; declined_at: Date | null }
export const offersOf = (db: Db, project: number): Promise<Offer[]> => db.all<Offer>('select x.user_id, u.handle::text, u.display_name as name, x.stays::text as stays, x.asked_at, x.declined_at from project_transfers x join users u using (user_id) where x.project_id = $1 and u.deleted_at is null order by x.declined_at nulls first', [project]);

/** What somebody has been asked and has not answered. A mod that is not public cannot be opened yet. */
export interface Asked { id: number; name: string; slug: string; seen: boolean; from: string; from_handle: string; role: Role | 'owner'; stays: Role | null; asked_at: Date }
export const askedOf = (db: Db, user: number): Promise<Asked[]> => db.all<Asked>(`select p.project_id as id, p.name, p.slug::text, p.status in ('published', 'unlisted', 'archived') as seen, u.display_name as "from", u.handle::text as from_handle, x.role, x.stays, x.asked_at
  from (select project_id, coalesce(asked_role, role)::text as role, null as stays, asked_at from project_members m where user_id = $1 and (accepted_at is null or asked_role is not null) and ${open('m')} union all select project_id, 'owner', stays::text, asked_at from project_transfers t where user_id = $1 and ${open('t')}) x
    join projects p using (project_id) join users u on u.user_id = p.owner_id order by x.asked_at desc`, [user]);

/** How many those are. Part of a larger question. */
export const askedCount = (u: string): string => `((select count(*) from project_members m where m.user_id = ${u} and (m.accepted_at is null or m.asked_role is not null) and ${open('m')}) + (select count(*) from project_transfers t where t.user_id = ${u} and ${open('t')}))`;

// ---- one change at a time
/** At the start of a transaction: first these people, in one order, and then the mod. An account is deleted and closed in this order too, so nothing waits for each other.
 *  Nobody else changes the mod until this is done. False when one of the accounts is closed. */
export async function holdMod(t: Db, people: number[], id: number): Promise<boolean> {
  const l = [...new Set(people.map(Number))], open = await t.all('select user_id from users where user_id = any ($1::bigint[]) and deleted_at is null order by user_id for key share', [l]);
  if (!await t.one('select 1 from projects where project_id = $1 for update', [id])) throw new Refused('Mod not found.', 404); return open.length === l.length;
}
/** For whatever changes a mod: whoever does may still do so. They were asked before the form was read or the file copied, and can have been removed since. `other` is somebody whom it is about. */
export async function stillMay(t: Db, me: { user_id: number; access?: Access }, id: number, roles: readonly string[] = ['owner', 'maintainer'], other?: number): Promise<void> {
  if (!await holdMod(t, other === undefined ? [me.user_id] : [me.user_id, other], id)) throw new Refused('This account is closed.', 403); await stillWorks(t, me);
  // Asked on its own: a statement that waited for the lock would still see the team from before.
  const role = (await t.one("select case when p.owner_id = $2 then 'owner' else (select m.role::text from project_members m where m.project_id = p.project_id and m.user_id = $2 and m.accepted_at is not null) end as role from projects p where project_id = $1", [id, me.user_id]))?.role as string | null;
  if (!role) throw new Refused('This is not your mod.', 403); if (!roles.includes(role)) throw new Refused(roles.length === 1 ? 'Only the owner can do this.' : 'This is not your mod.', 403);
}
interface Held { name: string; slug: string; status: string; owner_id: number; owner: string; owner_handle: string; owner_email: string | null }
const modNow = async (t: Db, id: number): Promise<Held> => (await t.one<Held>('select p.name, p.slug::text, p.status::text, p.owner_id, u.display_name as owner, u.handle::text as owner_handle, u.email::text as owner_email from projects p join users u on u.user_id = p.owner_id where p.project_id = $1', [id]))!;
async function own(t: Db, me: Me, id: number, other?: number): Promise<Held> { await stillMay(t, me, id, ['owner'], other); return modNow(t, id); }
/** For an answer: whoever gives it is not on the mod yet. */
async function asked(t: Db, me: Me, id: number): Promise<Held> {
  const was = (await t.one('select owner_id from projects where project_id = $1', [id]))?.owner_id, all = await holdMod(t, [me.user_id, was ?? 0], id), p = await modNow(t, id);
  if (!all || p.owner_id !== was) throw new Refused('This invitation has ended.', 404); return p;
}
/** Nobody is asked to join or to take over what nobody can open. */
function settled(p: Held): void { if (p.status === 'draft') throw new Refused(`Finish ${p.name} first.`, 409); if (p.status === 'locked') throw new Refused('Locked by a moderator.', 409); }
const log = (t: Db, me: Me, action: string, id: number, detail: object) => t.one("insert into audit_log (actor_id, via, action, subject, subject_id, detail) values ($1, 'session', $2, 'project', $3, $4::text::jsonb)", [me.user_id, action, id, JSON.stringify(detail)]);

export interface Person { user_id: number; handle: string; name: string; email: string | null }
export async function personNamed(db: Db, name: string): Promise<Person> {
  const asked = name.trim().replace(/^.*\/users\//, '').replace(/^@/, '').slice(0, 40), find = (by: string, x: unknown) => db.one<Person>(`select user_id, handle::text, display_name as name, email::text from users where ${by} = $1 and deleted_at is null`, [x]), u = await find('handle', asked) ?? await find('user_id', (await nowNamed(db, asked))?.user_id ?? 0); if (!u) throw new Refused('User not found.', 404); return u;
}
/** Who hides this author, or has said no to them three times, is not asked again. The author is not told which. */
async function willing(t: Db, p: Held, u: { user_id: number; name: string }): Promise<void> {
  if (Number(u.user_id) === Number(p.owner_id)) throw new Refused(`${u.name} is the owner.`, 409);
  if ((await t.one(`select exists (select 1 from user_blocks where user_id = $1 and kind = 'author' and ref_id = $2)
      or (select count(*) from (select declined_at from project_members join projects using (project_id) where user_id = $1 and owner_id = $2 union all select declined_at from project_transfers join projects using (project_id) where user_id = $1 and owner_id = $2) x where declined_at > now() - ${RECENT}) >= 3 as no`, [u.user_id, p.owner_id]))!.no) throw new Refused(`${u.name} cannot be invited now.`, 403);
}
/** `limits` is asked between two looks at the same thing: what is refused anyway does not count, and it cannot be asked inside a transaction. */
async function ask<T>(s: Services, may: (t: Db) => Promise<T>, limits: () => Promise<void>, then: (t: Db, x: T) => Promise<unknown>): Promise<T> {
  await s.db.tx(may); await limits(); return s.db.tx(async (t) => { const x = await may(t); await then(t, x); return x; });
}
const date = (at: number | Date): string => new Date(at).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' });
export const againOn = (declined: Date): string => date(new Date(declined).getTime() + KEEP.invitation * 86400e3);
const where = (s: Services, p: Held): string => (['published', 'unlisted', 'archived'].includes(p.status) ? `: ${s.config.origin}/mods/${p.slug}` : '.');
const answer = (s: Services): string[] => ['', `Accept or decline: ${s.config.origin}/account/mods`, '', `Without an answer, this ends on ${date(Date.now() + KEEP.invitation * 86400e3)}. To get no more from this author, press “Hide author” on their page.`];

// ---- the team
const roleText = (role: Role): string => `Role: ${roleName(role)}. ${ROLES.find(([k]) => k === role)![2]}`;
export async function invite(s: Services, me: Me, id: number, u: Person, role: Role, limits: () => Promise<void>): Promise<Told> {
  const p = await ask(s, async (t) => {
    const p = await own(t, me, id, u.user_id); settled(p); await forgetAsked(t, id);
    const had = await t.one('select accepted_at, declined_at from project_members where project_id = $1 and user_id = $2', [id, u.user_id]);
    if (had) throw new Refused(had.accepted_at ? `${u.name} is on the team already.` : had.declined_at ? `${u.name} declined, and can be invited again on ${againOn(had.declined_at)}.` : `${u.name} is invited already.`, 409);
    await willing(t, p, u); if ((await t.one('select count(*)::int as n from project_members where project_id = $1 and (accepted_at is not null or declined_at is null)', [id]))!.n >= MOST) throw new Refused(`A team has up to ${MOST} people.`, 409); return p;
  }, limits, async (t) => { await t.one('insert into project_members (project_id, user_id, role) values ($1, $2, $3::text::member_role)', [id, u.user_id, role]); await log(t, me, 'team.invite', id, { user: u.user_id, role }); });
  return tell(s, u.email, `Invitation to the team of ${p.name}`, [`${p.owner} (${p.owner_handle}) invites you to the team of ${p.name}${where(s, p)}`, '', roleText(role), ...answer(s)]);
}
/** `as` is the role that they were shown. */
export async function answerInvitation(s: Services, me: Me, id: number, yes: boolean, as: Role): Promise<Role | null> {
  return s.db.tx(async (t) => {
    const p = await asked(t, me, id), m = await t.one(`select coalesce(asked_role, role)::text as role, accepted_at is not null as member from project_members m where project_id = $1 and user_id = $2 and (accepted_at is null or asked_role is not null) and ${open('m')}`, [id, me.user_id]); if (!m) throw new Refused('This invitation has ended.', 404);
    if (yes) { if (m.role !== as) throw new Refused('This invitation has changed. Open “My mods” again.', 409); settled(p); }
    await t.one(yes ? 'update project_members set role = coalesce(asked_role, role), asked_role = null, accepted_at = coalesce(accepted_at, now()) where project_id = $1 and user_id = $2' : 'update project_members set declined_at = now(), asked_role = null where project_id = $1 and user_id = $2', [id, me.user_id]);
    await log(t, me, !yes ? 'team.decline' : m.member ? 'team.role' : 'team.join', id, { ...(yes && m.member && { user: me.user_id }), role: m.role }); return yes ? m.role as Role : null;
  });
}
/** A contributor is asked first. A maintainer becomes a contributor at once, and so ends what a contributor was asked. */
export async function setMember(s: Services, me: Me, id: number, user: number, role: Role, limits: () => Promise<void>): Promise<Told> {
  const memberIn = (t: Db) => t.one('select m.role::text, m.asked_role::text as asked, m.declined_at, u.user_id, u.display_name as name, u.email::text, u.deleted_at from project_members m join users u using (user_id) where m.project_id = $1 and m.user_id = $2 and m.accepted_at is not null', [id, user]).then((m) => { if (!m) throw new Refused('Not on the team.', 404); return m; });
  if (role === 'contributor') {
    const [p, m] = await s.db.tx(async (t) => {
      const p = await own(t, me, id), m = await memberIn(t); await t.one("update project_members set role = 'contributor', asked_role = null where project_id = $1 and user_id = $2", [id, user]);
      await log(t, me, 'team.role', id, { user, role }); return [p, m] as const;
    });
    return m.role === role || m.deleted_at ? 'none' : tell(s, m.email, `You are now a contributor to ${p.name}`, [`${p.owner} (${p.owner_handle}) changed your role on the team of ${p.name}${where(s, p)}`, '', roleText(role)]);
  }
  const [p, m] = await ask(s, async (t) => {
    const p = await own(t, me, id); settled(p); await forgetAsked(t, id); const m = await memberIn(t); if (m.role === role) throw new Refused(`${m.name} is a maintainer already.`, 409); if (m.deleted_at) throw new Refused('This account is closed.', 409);
    if (m.asked) throw new Refused(`${m.name} is asked already.`, 409); if (m.declined_at) throw new Refused(`${m.name} declined, and can be asked again on ${againOn(m.declined_at)}.`, 409); await willing(t, p, { user_id: user, name: m.name }); return [p, m] as const;
  }, limits, async (t) => { await t.one('update project_members set asked_role = $3::text::member_role, asked_at = now() where project_id = $1 and user_id = $2', [id, user, role]); await log(t, me, 'team.invite', id, { user, role }); });
  return tell(s, m.email, `Maintainer of ${p.name}?`, [`${p.owner} (${p.owner_handle}) asks you to become a maintainer of ${p.name}${where(s, p)}`, '', roleText(role), ...answer(s)]);
}
/** Out of the team, or an invitation taken back. The mod is not offered to them any more either. */
export async function removeMember(s: Services, me: Me, id: number, user: number): Promise<Told> {
  const [p, was, email] = await s.db.tx(async (t) => {
    const p = await own(t, me, id), m = await takeOff(t, id, user); if (!m) throw new Refused('Not on the team.', 404);
    await notOffered(t, id, user); await log(t, me, 'team.remove', id, { user, role: m.role, invitation: !m.accepted_at }); return [p, m, (await t.one('select email::text from users where user_id = $1 and deleted_at is null', [user]))?.email as string | null] as const;
  });
  return was.accepted_at ? tell(s, email, `You are no longer on the team of ${p.name}`, [`${p.owner} (${p.owner_handle}) removed you from the team of ${p.name}${where(s, p)}`]) : 'none';
}
/** Who declined to be a maintainer has still declined afterwards, and is not asked again any sooner. */
async function takeOff(t: Db, id: number, user: number): Promise<{ role: string; accepted_at: Date | null } | undefined> {
  const m = await t.one<{ role: string; accepted_at: Date | null; declined_at: Date | null }>('select role::text, accepted_at, declined_at from project_members where project_id = $1 and user_id = $2 and (accepted_at is not null or declined_at is null)', [id, user]); if (!m) return undefined;
  await t.one(m.declined_at ? 'update project_members set accepted_at = null, asked_role = null where project_id = $1 and user_id = $2' : 'delete from project_members where project_id = $1 and user_id = $2', [id, user]); return m;
}
const notOffered = (t: Db, id: number, user: number) => t.one('delete from project_transfers where project_id = $1 and user_id = $2 and declined_at is null', [id, user]);
export async function leave(s: Services, me: Me, id: number): Promise<void> {
  await s.db.tx(async (t) => {
    await stillMay(t, me, id, ROLES.map(([k]) => k)); const m = await takeOff(t, id, me.user_id);
    await notOffered(t, id, me.user_id); await log(t, me, 'team.leave', id, { role: m!.role });
  });
}

// ---- another owner
/** What the old owner had set up to publish by itself ends, and so does what they had asked others. Who said no is still left alone. */
export async function passTo(t: Db, id: number, to: number, stays: Role | null): Promise<void> {
  const from = (await t.one('select owner_id from projects where project_id = $1 for update', [id]))!.owner_id;
  await t.one('update projects set owner_id = $2, seeking_owner = false where project_id = $1', [id, to]);
  await t.one('delete from project_members where project_id = $1 and (user_id in ($2, $3) or (accepted_at is null and declined_at is null))', [id, to, from]); await t.one('update project_members set asked_role = null where project_id = $1 and asked_role is not null', [id]);
  await t.one('delete from project_transfers where project_id = $1 and (user_id = $2 or declined_at is null)', [id, to]);
  await t.one("delete from imports where project_id = $1 and state <> 'done'", [id]);  // or what is still being copied is published in the old owner's name
  for (const table of ['trusted_publishers', 'webhooks', 'oauth_grants', 'api_tokens']) await t.one(`delete from ${table} where project_id = $1`, [id]);
  if (stays) await t.one('insert into project_members (project_id, user_id, role, accepted_at) values ($1, $2, $3::text::member_role, now())', [id, from, stays]);
}
const afterwards = (who: string, stays: Role | null): string => `${who} ${stays ? `is on the team as ${roleName(stays).toLowerCase()} afterwards.` : 'is not on the team afterwards.'}`;
export async function offer(s: Services, me: Me, id: number, u: Person, stays: Role | null, limits: () => Promise<void>): Promise<Told> {
  const p = await ask(s, async (t) => {
    const p = await own(t, me, id, u.user_id); settled(p); await forgetAsked(t, id); const l = await offersOf(t, id), now = l.find((x) => !x.declined_at), no = l.find((x) => x.declined_at && Number(x.user_id) === Number(u.user_id));
    if (now) throw new Refused(`It is offered to ${now.name}. Cancel that first.`, 409); if (no) throw new Refused(`${u.name} declined, and can be asked again on ${againOn(no.declined_at!)}.`, 409); await willing(t, p, u); return p;
  }, limits, async (t) => {
    await t.one('delete from project_transfers where project_id = $1 and declined_at is null', [id]);  // to somebody whose account is closed
    await t.one('insert into project_transfers (project_id, user_id, stays) values ($1, $2, $3::text::member_role)', [id, u.user_id, stays]); await log(t, me, 'project.offer', id, { user: u.user_id, stays });
  });
  return tell(s, u.email, `${p.name} is offered to you`, [`${p.owner} (${p.owner_handle}) offers you the ownership of ${p.name}${where(s, p)}`, '', 'The owner is shown as the author, answers for what is published and declared, decides who is on the team, and can delete the mod.', afterwards(p.owner, stays), ...answer(s)]);
}
export async function withdraw(s: Services, me: Me, id: number): Promise<void> {
  await s.db.tx(async (t) => { await own(t, me, id); const x = await t.one('delete from project_transfers where project_id = $1 and declined_at is null returning user_id', [id]); if (!x) throw new Refused('It is not offered to anybody.', 404); await log(t, me, 'project.withdraw', id, { user: x.user_id }); });
}
/** `as` is what they were shown about the old owner. */
export async function answerOffer(s: Services, me: Me, id: number, yes: boolean, as: Role | null): Promise<void> {
  const [p, stays] = await s.db.tx(async (t) => {
    const p = await asked(t, me, id), x = await t.one(`select stays::text from project_transfers x where project_id = $1 and user_id = $2 and ${open('x')}`, [id, me.user_id]); if (!x) throw new Refused('This offer has ended.', 404);
    if (yes) { if (x.stays !== as) throw new Refused('This offer has changed. Open “My mods” again.', 409); settled(p); await passTo(t, id, me.user_id, x.stays); await log(t, me, 'project.transfer', id, { from: p.owner_id, to: me.user_id, stays: x.stays }); }
    else { await t.one('update project_transfers set declined_at = now() where project_id = $1 and user_id = $2', [id, me.user_id]); await log(t, me, 'project.decline', id, {}); }
    return [p, x.stays as Role | null] as const;
  });
  if (yes) await tell(s, p.owner_email, `${p.name} has a new owner`, [`${me.display_name} (${me.handle}) is now the owner of ${p.name}${where(s, p)}`, '', stays ? `You are on its team as ${roleName(stays).toLowerCase()}.` : 'You are not on its team.']);
  else await tell(s, p.owner_email, `${p.name}: offer declined`, [`${me.display_name} (${me.handle}) declined to take over ${p.name}${where(s, p)}`]);
}

/** A mod whose owner deleted their account goes to the maintainer who has been one for longest. They agreed to it when they became one. */
export async function toHeir(t: Db, id: number): Promise<{ name: string; slug: string; email: string | null } | null> {
  const from = (await t.one('select owner_id from projects where project_id = $1', [id]))!.owner_id, h = await t.one("select u.user_id, u.email::text from project_members m join users u using (user_id) where m.project_id = $1 and m.role = 'maintainer' and m.accepted_at is not null and u.deleted_at is null and u.user_id <> $2 order by m.accepted_at, u.user_id limit 1", [id, from]); if (!h) return null;
  await passTo(t, id, h.user_id, null); await t.one("insert into audit_log (via, action, subject, subject_id, detail) values ('session', 'project.transfer', 'project', $1, $2::text::jsonb)", [id, JSON.stringify({ from, to: h.user_id, stays: null })]);
  return { ...(await t.one('select name, slug::text from projects where project_id = $1', [id])) as { name: string; slug: string }, email: h.email };
}
export const tellHeir = (s: Services, m: { name: string; slug: string; email: string | null }): Promise<Told> => tell(s, m.email, `You are the owner of ${m.name}`, [`The owner of ${m.name} deleted their account. You are its maintainer, and so its new owner: ${s.config.origin}/account/mods/${m.slug}/team`]);
