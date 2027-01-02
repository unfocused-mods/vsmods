// A cache that every copy of the site shares, in the database. Short-lived rows in a table that is not logged.
import type { Cache, Db } from '../services.ts';

export function sharedCache(db: Db): Cache {
  return {
    get: async <T>(key: string) => (await db.one<{ value: T }>('select value from cache where key = $1 and until > now()', [key]))?.value,
    put: async (key, value, seconds) => { await db.one('insert into cache (key, value, until) values ($1, $2::text::jsonb, now() + make_interval(secs => $3::int)) on conflict (key) do update set value = excluded.value, until = excluded.until', [key, JSON.stringify(value), seconds]); },
    all: async <T>(keys: string[]) => new Map((await db.all<{ key: string; value: T }>('select key, value from cache where key = any ($1::text[]) and until > now()', [keys])).map((r) => [r.key, r.value])),
    putAll: async (rows, seconds) => { const one = new Map(rows); if (one.size) await db.one('insert into cache (key, value, until) select k, v::jsonb, now() + make_interval(secs => $3::int) from unnest($1::text[], $2::text[]) as x(k, v) order by k on conflict (key) do update set value = excluded.value, until = excluded.until', [[...one.keys()], [...one.values()].map((v) => JSON.stringify(v)), seconds]); },
    left: async (key) => Number((await db.one<{ n: number }>('select greatest(ceil(extract(epoch from until - now())), 0)::int as n from cache where key = $1', [key]))?.n ?? 0),
    add: async (key, seconds, by = 1) => Number((await db.one<{ n: number }>(`insert into cache (key, value, until) values ($1, to_jsonb($3::int), now() + make_interval(secs => $2::int)) on conflict (key) do update
      set value = case when cache.until > now() then to_jsonb((cache.value #>> '{}')::int + $3::int) else to_jsonb($3::int) end, until = case when cache.until > now() then cache.until else excluded.until end returning (value #>> '{}')::int as n`, [key, seconds, by]))!.n),
  };
}
