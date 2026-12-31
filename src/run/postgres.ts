// A Postgres server, by address. Used by Node in production and by Cloudflare Workers through Hyperdrive.
import postgres from 'postgres';
import type { Db, Row } from '../services.ts';

export function openPostgres(url: string, max = 10): { db: Db; exec(script: string): Promise<unknown>; close(): Promise<void> } {
  const sql = postgres(url, {
    max,
    onnotice: () => {},
    // Otherwise the first citext or enum it meets is looked up on a second connection while this one waits: a deadlock in a full pool. Our SQL casts arrays of enums itself.
    fetch_types: false,
    types: { int8: { to: 20, from: [20], serialize: (v: unknown) => String(v), parse: (v: string) => { const n = Number(v); return Number.isSafeInteger(n) ? n : BigInt(v); } } },
  });
  return { db: wrap(sql), exec: (script) => sql.unsafe(script).simple(), close: () => sql.end({ timeout: 5 }) };
}

function wrap(on: postgres.Sql<any> | postgres.TransactionSql<any>): Db {
  const all = async <T = Row>(text: string, args: unknown[] = []) => [...await on.unsafe(text, args as any[], { prepare: true })] as T[];
  return {
    all,
    one: async <T = Row>(text: string, args?: unknown[]) => (await all<T>(text, args))[0],
    tx: (work) => ('begin' in on ? (on as postgres.Sql<any>).begin((t) => work(wrap(t))) as ReturnType<typeof work> : work(wrap(on))),
  };
}
