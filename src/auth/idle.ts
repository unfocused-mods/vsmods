// Accounts that nobody has signed in to for years. Those with a published mod stay, and so do moderators.
import { KEEP } from '../policy.ts';
import type { Services } from '../services.ts';
import { deleteAccount } from './delete.ts';

const PUBLISHED = "p.status not in ('draft', 'private')";
const IDLE = `u.deleted_at is null and u.role = 'user' and u.signed_in_at < now() - interval '${KEEP.idle - KEEP.idleNotice} days'
  and not exists (select 1 from projects p where p.owner_id = u.user_id and ${PUBLISHED})
  and not exists (select 1 from project_members m join projects p using (project_id) where m.user_id = u.user_id and m.accepted_at is not null and ${PUBLISHED})`;

/** A few at a time, because this runs every hour. An account is only deleted once its email has gone out and the notice has passed. */
export async function idleAccounts(s: Services, most = 50): Promise<void> {
  const on = new Date(Date.now() + KEEP.idleNotice * 86400e3).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' });
  for (const u of await s.db.all<{ user_id: number; handle: string; email: string }>(`select u.user_id, u.handle::text, u.email::text from users u where ${IDLE} and u.idle_warned_at is null and u.email is not null order by u.signed_in_at limit $1`, [most])) {
    try { await s.mail.send(u.email, 'Your vsmods account will be deleted', `Nobody has signed in to the vsmods account ${u.handle} for almost ${KEEP.idle / 365} years. It will be deleted on ${on}, with its unpublished mods and comments.\n\nTo keep it, sign in before then: ${s.config.origin}/sign-in`); }
    catch (e) { console.error('mail', e); continue; }
    await s.db.one('update users set idle_warned_at = now() where user_id = $1', [u.user_id]);
  }
  for (const u of await s.db.all<{ user_id: number }>(`select u.user_id from users u where ${IDLE} and u.idle_warned_at < now() - interval '${KEEP.idleNotice} days' order by u.signed_in_at limit $1`, [most])) await deleteAccount(s, u.user_id, 'remove');
}
