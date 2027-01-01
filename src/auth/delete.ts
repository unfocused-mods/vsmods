// Deleting an account. The row in users stays, with nothing left in it, so that versions and log entries still point at somebody.
import { ERASED } from '../housekeeping.ts';
import { tell } from '../lib/tell.ts';
import type { Db, Services } from '../services.ts';
import { passTo } from '../team.ts';

export type Choice = 'remove' | 'keep';
/** What becomes of one mod. "choice" is for its owner to say. */
export type Fate = 'passes' | 'held' | 'removed' | 'choice';
export interface Owned { id: number; name: string; slug: string; status: string; heir: number | null; heir_name: string | null; heir_handle: string | null; fate: Fate }

export async function ownedMods(db: Db, user: number): Promise<Owned[]> {
  const l = await db.all<Omit<Owned, 'fate'> & { held: boolean }>(`select p.project_id as id, p.name, p.slug::text as slug, p.status::text as status, h.user_id as heir, h.display_name as heir_name, h.handle::text as heir_handle,
      p.status = 'locked' or exists (select 1 from releases r where r.project_id = p.project_id and r.state = 'blocked') as held
    from projects p left join lateral (select u.user_id, u.display_name, u.handle from project_members m join users u using (user_id)
      where m.project_id = p.project_id and m.role = 'maintainer' and m.accepted_at is not null and u.deleted_at is null and u.user_id <> p.owner_id order by m.accepted_at, u.user_id limit 1) h on true
    where p.owner_id = $1 order by lower(p.name), p.project_id`, [user]);
  // Somebody else's work too: it goes to them. A locked mod goes to nobody: whoever gets it would answer for it. It has to stay, as one with a blocked version has to, because players who have it are warned by it. A private one is closed to everybody else already, so there is nobody to leave it up for.
  return l.map(({ held, ...m }) => ({ ...m, fate: m.heir && m.status !== 'locked' ? 'passes' : held ? 'held' : m.status === 'private' || m.status === 'draft' ? 'removed' : 'choice' }));
}

/** Everything at once, or nothing. False when there is no such account any more. */
export async function deleteAccount(s: Services, user: number, choice: Choice): Promise<{ email: string | null } | false> {
  const done = await s.db.tx(async (t) => {
    const u = await t.one('select email::text as email from users where user_id = $1 and deleted_at is null for update', [user]); if (!u) return false;
    await t.one('select 1 from projects where owner_id = $1 order by project_id for update', [user]);  // one of them can be changing hands just now
    await t.all('select 1 from users where user_id = any ($1::bigint[]) order by user_id for key share', [(await ownedMods(t, user)).map((m) => m.heir).filter((x) => x)]);  // and who gets one can be leaving
    const mods = await ownedMods(t, user), gone = mods.filter((m) => m.fate === 'removed' || (m.fate === 'choice' && choice === 'remove')).map((m) => m.id);

    for (const m of mods.filter((x) => x.fate === 'passes')) {
      await passTo(t, m.id, m.heir!, null); await t.one("insert into audit_log (via, action, subject, subject_id, detail) values ('session', 'project.transfer', 'project', $1, $2::text::jsonb)", [m.id, JSON.stringify({ from: user, to: m.heir, stays: null })]);
    }
    const passed = await t.all<{ name: string; slug: string; email: string | null }>('select p.name, p.slug::text, u.email::text from projects p join users u on u.user_id = p.owner_id where p.project_id = any ($1::bigint[])', [mods.filter((x) => x.fate === 'passes').map((m) => m.id)]);
    if (gone.length) await removeMods(t, gone);
    // Nobody is left who could take these back, so nothing may publish to the mods that stay.
    for (const table of ['trusted_publishers', 'webhooks']) await t.one(`delete from ${table} where project_id in (select project_id from projects where owner_id = $1)`, [user]);
    await t.one('delete from project_transfers where project_id in (select project_id from projects where owner_id = $1)', [user]);
    await t.one('delete from project_members where accepted_at is null and project_id in (select project_id from projects where owner_id = $1)', [user]);
    await t.one("update project_members set role = 'contributor', asked_role = null where project_id in (select project_id from projects where owner_id = $1)", [user]);

    // Comments go. One that others replied to leaves "Comment removed." in its place.
    const talked = (await t.all('select distinct project_id from comments where user_id = $1', [user])).map((r) => r.project_id);
    await t.one('insert into moddb_left_out select moddb_id from comments where user_id = $1 and moddb_id is not null on conflict do nothing', [user]);
    await t.one('delete from comments c where user_id = $1 and not exists (select 1 from comments k where k.parent_id = c.comment_id and k.user_id is distinct from $1)', [user]);
    await t.one("update comments set body_md = $2, about = '', edited_at = null, moddb_user = null, moddb_name = null, hidden_at = coalesce(hidden_at, now()) where user_id = $1", [user, ERASED]);
    await t.one('update projects p set comment_count = (select count(*) from comments c where c.project_id = p.project_id and c.hidden_at is null) where project_id = any ($1::bigint[])', [talked]);
    const followed = (await t.all('select project_id from follows where user_id = $1', [user])).map((r) => r.project_id);
    await t.one('delete from follows where user_id = $1', [user]);
    await t.one('update projects p set follows = (select count(*) from follows f where f.project_id = p.project_id) where project_id = any ($1::bigint[])', [followed]);

    for (const table of ['imports', 'user_identities', 'passkeys', 'totp_factors', 'recovery_codes', 'sessions', 'passkey_challenges', 'uploads', 'project_members', 'project_transfers', 'user_preferences', 'user_blocks', 'saved_searches', 'api_tokens', 'notifications']) await t.one(`delete from ${table} where user_id = $1`, [user]);
    if (u.email) await t.one('delete from email_links where email = $1', [u.email]);
    await t.one("delete from audit_log where actor_id = $1 and subject = 'user' and subject_id = $1", [user]);
    await t.one("insert into audit_log (via, action, subject, subject_id) values ('session', 'user.delete', 'user', $1)", [user]);
    await t.one("update users set handle = 'deleted-' || user_id, display_name = 'Deleted user', email = null, email_verified = null, role = 'user', bio = '', website = '', avatar = '', deleted_at = now() where user_id = $1", [user]);
    return { email: u.email as string | null, passed };
  });
  if (done) for (const m of done.passed) await tell(s, m.email, `You are the owner of ${m.name}`, [`The owner of ${m.name} deleted their account. You are its maintainer, and so its new owner: ${s.config.origin}/account/mods/${m.slug}/team`]);
  return done && { email: done.email };
}

/** Their versions, images, comments and counts go with them, and their files are queued for removal. An id that is in use on the
 *  Mod DB goes back to whoever has it there. Any other stays closed for good: the game of somebody who has the mod would fetch a stranger's. */
export async function removeMods(t: Db, ids: number[]): Promise<void> {
  const packs = (await t.all(`select distinct x.project_id from pack_entries e join releases r on r.release_id = e.entry_release join releases x on x.release_id = e.release_id
    where r.project_id = any ($1::bigint[]) and x.project_id <> all ($1::bigint[])`, [ids])).map((r) => r.project_id);
  await t.one('delete from pack_entries e using releases r where r.release_id = e.entry_release and r.project_id = any ($1::bigint[])', [ids]);
  await t.one("update mod_ids set state = case when official_id is null then 'retired' else 'reserved' end::mod_id_state, project_id = null, claimed_at = null where project_id = any ($1::bigint[])", [ids]);
  await t.one('delete from projects where project_id = any ($1::bigint[])', [ids]);
  await t.one('select count(refresh_labels(x)) from unnest($1::bigint[]) as x', [packs]);
}
