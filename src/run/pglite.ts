// Postgres inside the Node process, for development and tests. No server to install.
import { PGlite, types, type Transaction } from '@electric-sql/pglite';
import { citext } from '@electric-sql/pglite/contrib/citext';
import { pg_trgm } from '@electric-sql/pglite/contrib/pg_trgm';
import type { Db, Row } from '../services.ts';

export async function openPglite({ folder, from }: { folder?: string; from?: Blob } = {}): Promise<{ db: Db; raw: PGlite; close(): Promise<void> }> {
  const raw = await PGlite.create({
    ...(folder ? { dataDir: folder } : {}),
    ...(from ? { loadDataDir: from } : {}),
    extensions: { citext, pg_trgm },
    parsers: { [types.INT8]: (v: string) => wholeNumber(v) },
  });
  return { raw, db: wrap(raw), close: () => raw.close() };
}

/** A bigint column is a number when it fits, and a BigInt when it does not. */
export function wholeNumber(text: string): number | bigint {
  const n = Number(text);
  return Number.isSafeInteger(n) ? n : BigInt(text);
}

function wrap(on: PGlite | Transaction): Db {
  const all = async <T = Row>(sql: string, args: unknown[] = []) => (await on.query<T>(sql, args)).rows;
  return {
    all,
    one: async <T = Row>(sql: string, args?: unknown[]) => (await all<T>(sql, args))[0],
    // Inside a transaction, "in a transaction" is already true.
    tx: (work) => (on instanceof PGlite ? on.transaction((t) => work(wrap(t))) : work(wrap(on))),
  };
}
