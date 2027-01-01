// A Postgres server, by address. Used by Node in production and by Cloudflare Workers through Hyperdrive.
import postgres from 'postgres';
import { hex } from '../lib/bytes.ts';
import type { Db, Row } from '../services.ts';

export function openPostgres(url: string, max = 10): { db: Db; exec(script: string): Promise<unknown>; close(): Promise<void> } {
  const sql = postgres(url, {
    max,
    onnotice: () => {},
    // Otherwise the first citext or enum it meets is looked up on a second connection while this one waits: a deadlock in a full pool. Our SQL casts arrays of enums itself.
    fetch_types: false,
    types: { int8: { to: 20, from: [20], serialize: (v: unknown) => String(v), parse: (v: string) => { const n = Number(v); return Number.isSafeInteger(n) ? n : BigInt(v); } } },
  });
  const typed = (v: unknown) => sql.typed(literal(v) as never, UNKNOWN);
  return { db: wrap(sql, typed), exec: (script) => sql.unsafe(script).simple(), close: () => sql.end({ timeout: 5 }) };
}

// The type of a text whose type the server works out. Without one the driver first asks what the types are, and every question takes two trips to
// the database: a Worker starts with a new connection for each request, so nothing that was learned is there the next time.
const UNKNOWN = 705;
/** A value as Postgres writes it. */
export function literal(v: unknown): string | null {
  if (v === null || v === undefined) return null;
  if (v instanceof Date) return v.toISOString(); if (v instanceof Uint8Array) return `\\x${hex(v)}`;
  if (Array.isArray(v)) return `{${v.map((x) => { const t = literal(x); return t === null ? 'NULL' : Array.isArray(x) ? t : `"${t.replace(/["\\]/g, '\\$&')}"`; }).join()}}`;
  return String(v);
}

function wrap(on: postgres.Sql<any> | postgres.TransactionSql<any>, typed: (v: unknown) => unknown): Db {
  const all = async <T = Row>(text: string, args: unknown[] = []) => [...await on.unsafe(text, args.map(typed) as any[], { prepare: true })] as T[];
  return {
    all,
    one: async <T = Row>(text: string, args?: unknown[]) => (await all<T>(text, args))[0],
    tx: (work) => ('begin' in on ? (on as postgres.Sql<any>).begin((t) => work(wrap(t, typed))) as ReturnType<typeof work> : work(wrap(on, typed))),
  };
}
