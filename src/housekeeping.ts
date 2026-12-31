// What has to happen every hour: by a timer in Node, by a cron trigger on Cloudflare.
import type { Services } from './services.ts';
import { syncOfficial } from './sync.ts';

export async function hourly(s: Services): Promise<void> {
  await s.db.one('select refresh_trends()');
  // Files that were sent and never published.
  for (const u of await s.db.all<{ object_key: string }>("delete from uploads where created_at < now() - interval '1 day' returning object_key")) await s.files.remove(u.object_key);
  for (const table of ['email_links', 'sessions', 'passkey_challenges']) await s.db.one(`delete from ${table} where expires_at < now()`);
  await s.db.one('delete from cache where until < now()');
  // Once a day. The official site being down is no reason to fail.
  if (await s.cache.add('sync-official', 86_000) === 1) await syncOfficial(s).catch((e: unknown) => console.error('sync', e));
}
