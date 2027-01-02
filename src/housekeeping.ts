// What has to happen every hour: by a timer in Node, by a cron trigger on Cloudflare.
import { forgetAccess } from './auth/access.ts';
import { idleAccounts } from './auth/idle.ts';
import { copyRest } from './moddb.ts';
import { announceMissed, sendSummaries } from './notify.ts';
import { announceReports } from './moderation.ts';
import { smaller } from './publish/publish.ts';
import { KEEP } from './policy.ts';
import { forgetVoters } from './polls.ts';
import type { Services } from './services.ts';
import { syncOfficial } from './sync.ts';
import { forgetAsked } from './team.ts';

/** In place of the text of a comment that is gone but has replies. Never shown. */
export const ERASED = '[deleted]';

export async function hourly(s: Services): Promise<void> {
  await announceReports(s).catch((e: unknown) => console.error('mail', e));  // first: nothing below may stop it
  await s.db.one('select refresh_trends()');
  for (const table of ['email_links', 'sessions', 'passkey_challenges']) await s.db.one(`delete from ${table} where expires_at < now()`);
  await s.db.one('delete from cache where until < now()');
  await forget(s);
  await idleAccounts(s);
  await removeFiles(s).catch((e: unknown) => console.error('files', e));  // they stay in the list
  await copyRest(s);
  for (const part of [() => announceMissed(s.db), () => sendSummaries(s)]) await part().catch((e: unknown) => console.error('notify', e));
  for (const x of await s.db.all("select image_id from project_images where small is null and (width > 640 or object_key !~ '[.]gif$') and (small_tried_at is null or small_tried_at < now() - interval '7 days') order by image_id desc limit 40")) await smaller(s, x.image_id);
  // Once a day. The official site being down is no reason to fail.
  if (await s.cache.add('sync-official', 86_000) === 1) await syncOfficial(s).catch((e: unknown) => console.error('sync', e));
}

/** How long things are kept is stated in the privacy policy. */
async function forget({ db }: Services): Promise<void> {
  const old = (column: string, days: number) => `${column} < now() - interval '${days} days'`;
  const gone = `(${old('hidden_at', KEEP.moderatedComment)} or removal is null and ${old('hidden_at', KEEP.removedComment)})`;
  await db.one(`delete from uploads where ${old('created_at', KEEP.upload)}`);  // sent and never published
  await db.one(`delete from imports where ${old('created_at', KEEP.importList)}`);
  await db.one(`delete from comments c where ${gone} and not exists (select 1 from comments k where k.parent_id = c.comment_id)`);
  await db.one(`update comments set body_md = $1, about = '', moddb_user = null, moddb_name = null where ${gone} and body_md <> $1`, [ERASED]);
  await forgetAsked(db); await forgetAccess(db); await forgetVoters(db);
  await db.one(`delete from audit_log where ${old('created_at', KEEP.log)}`);
  await db.one(`delete from reports where state <> 'open' and ${old('coalesce(resolved_at, created_at)', KEEP.closedReport)}`);
  await db.one(`delete from notifications where ${old('updated_at', KEEP.notification)}`);
}

/** Removes stored files that nothing mentions any more. The same file can belong to several mods, so each is looked up first. Their rows stay locked until the files are gone: whoever is
 *  storing one of them again right now waits for that (taken, in publish.ts). */
export async function removeFiles(s: Services, rounds = 20): Promise<void> { while (rounds-- && await someFiles(s) === MANY); }
const MANY = 500, someFiles = (s: Services): Promise<number> => s.db.tx(async (t) => {
  const l = await t.all<{ object_key: string; used: boolean }>(`select object_key, exists (select 1 from release_files f where f.object_key = r.object_key) or exists (select 1 from uploads u where u.object_key = r.object_key)
      or (r.object_key like 'images/avatars/%' and exists (select 1 from users u where u.avatar = substr(r.object_key, 8)))
      or (r.object_key like 'images/%' and exists (select 1 from project_images i where i.object_key = substr(r.object_key, 8) or i.small = substr(r.object_key, 8))) as used from file_removals r order by since limit $1 for update skip locked`, [MANY]), gone = l.filter((f) => !f.used).map((f) => f.object_key);
  if (gone.length) await s.files.remove(...gone); if (l.length) await t.one('delete from file_removals where object_key = any ($1::text[])', [l.map((f) => f.object_key)]);
  return l.length;
});
