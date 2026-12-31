// A cache that every copy of the site shares, in the database. Short-lived rows in a table that is not logged.
import type { Cache, Db } from '../services.ts';

export function sharedCache(db: Db): Cache {
  return {
    get: async <T>(key: string) => (await db.one<{ value: T }>('select value from cache where key = $1 and until > now()', [key]))?.value,
    put: async (key, value, seconds) => { await db.one('insert into cache (key, value, until) values ($1, $2::text::jsonb, now() + make_interval(secs => $3::int)) on conflict (key) do update set value = excluded.value, until = excluded.until', [key, JSON.stringify(value), seconds]); },
    add: async (key, seconds) => Number((await db.one<{ n: number }>(`insert into cache (key, value, until) values ($1, '1', now() + make_interval(secs => $2::int)) on conflict (key) do update
      set value = case when cache.until > now() then to_jsonb((cache.value #>> '{}')::int + 1) else '1'::jsonb end, until = case when cache.until > now() then cache.until else excluded.until end returning (value #>> '{}')::int as n`, [key, seconds]))!.n),
  };
}
