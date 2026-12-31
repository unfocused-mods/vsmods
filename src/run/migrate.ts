// Runs the files in db/ that this database has not had, in order, each in one transaction.
import { readdir, readFile } from 'node:fs/promises';
import type { Db } from '../services.ts';

const FOLDER = new URL('../../db/', import.meta.url);

/** `exec` runs a script of many statements, which the Db interface leaves out. */
export async function migrate(db: Db, exec: (sql: string) => Promise<unknown>): Promise<string[]> {
  await exec('create table if not exists migrations (name text primary key, run_at timestamptz not null default now())');
  const had = new Set((await db.all<{ name: string }>('select name from migrations')).map((r) => r.name));
  const todo = (await readdir(FOLDER)).filter((n) => /^\d{4}_.*\.sql$/.test(n) && !had.has(n)).sort();
  for (const name of todo) {
    const sql = await readFile(new URL(name, FOLDER), 'utf8');
    await exec(`begin;\n${sql}\ninsert into migrations (name) values ('${name}');\ncommit;`);
  }
  return todo;
}
