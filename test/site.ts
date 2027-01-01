// A whole site in this process for a test: a real Postgres, a folder for files, and stand-ins for mail and the official site.
import { createHash, randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createApp } from '../src/app.ts';
import { newKeys, readConfig } from '../src/config.ts';
import { Counter } from '../src/downloads.ts';
import { diskFiles } from '../src/run/disk.ts';
import { memoryCache } from '../src/run/memory.ts';
import { migrate } from '../src/run/migrate.ts';
import { openPglite } from '../src/run/pglite.ts';
import type { Services } from '../src/services.ts';

export const ORIGIN = 'http://localhost:8787';

/** Making a database takes seconds, so one is made for each version of db/ and copied. */
async function readyDatabase(): Promise<Blob> {
  const folder = new URL('../db/', import.meta.url), hash = createHash('sha256'), keep = new URL('../.data/', import.meta.url);
  for (const f of readdirSync(folder).sort()) hash.update(readFileSync(new URL(f, folder)));
  const file = new URL(`test-${hash.digest('hex').slice(0, 16)}.tar`, keep);
  if (!existsSync(file)) {
    const { db, raw, close } = await openPglite();
    await migrate(db, (q) => raw.exec(q));
    const part = new URL(`test-${process.pid}.part`, keep), dump = await raw.dumpDataDir('none');
    mkdirSync(keep, { recursive: true }); writeFileSync(part, new Uint8Array(await dump.arrayBuffer())); 
    try { renameSync(part, file); } catch (e) { rmSync(part, { force: true }); if (!existsSync(file)) throw e; }  // another test process got there first
    await close();
  }
  return new Blob([readFileSync(file)]);
}

/** A database of its own on a real server, by the driver that production uses: TEST_DATABASE_URL=postgres://... The account has to be allowed to create databases. */
async function onServer(url: string) {
  const { openPostgres } = await import('../src/run/postgres.ts'), at = (name: string) => Object.assign(new URL(url), { pathname: `/${name}` }).href, server = openPostgres(url, 1), name = `vsmods_test_${randomUUID().replaceAll('-', '')}`;
  await server.exec(`create database ${name}`);
  const { db, exec, close } = openPostgres(at(name), 5); await migrate(db, exec);
  return { db, close: async () => { await close(); await server.exec(`drop database ${name} with (force)`); await server.close(); } };
}

export async function makeSite(official: (url: URL) => Response | Promise<Response> = () => { throw new Error('offline'); }) {
  const { db, close } = await (process.env.TEST_DATABASE_URL ? onServer(process.env.TEST_DATABASE_URL) : openPglite({ from: await readyDatabase() }));
  const folder = mkdtempSync(path.join(tmpdir(), 'vsmods-')), sent: { to: string; subject: string; text: string; headers?: Record<string, string> }[] = [], asked: URL[] = [], counter = new Counter(db), later: number[] = [];
  const s: Services = {
    config: await readConfig({ ORIGIN, DEV: '1', MAX_FILE_MB: '5', ...await newKeys() }),
    db, files: diskFiles(folder), cache: memoryCache(), shelf: '',
    near: { get: async () => undefined, put: async () => {}, add: async () => 1 },  // a test changes something and looks at once
    mail: { send: async (to, subject, text, headers) => { sent.push({ to, subject, text, ...(headers ? { headers } : {}) }); } },
    fetch: (async (url: string) => { asked.push(new URL(url)); return official(new URL(url)); }) as typeof fetch,
    count: (r, source) => counter.add(r, source),
    art: new Set(['chest', 'lantern']),
    copyLater: async (ids) => { later.push(...ids); },
  };
  const app = createApp(s);
  return {
    s, db, app, sent, asked, counter, later,
    /** A browser: keeps its cookies, and says where a change came from. */
    browser() {
      const jar = new Map<string, string>();
      return {
        jar,
        async go(url: string, init: RequestInit & { form?: Record<string, string | string[]> } = {}) {
          const h = new Headers(init.headers), body = init.form ? new URLSearchParams(Object.entries(init.form).flatMap(([k, v]) => [v].flat().map((x) => [k, x]))) : init.body;
          if (jar.size) h.set('cookie', [...jar].map(([k, v]) => `${k}=${v}`).join('; '));
          if (init.form) init.method ??= 'POST';
          if (init.method && init.method !== 'GET' && !h.has('origin')) h.set('origin', ORIGIN);
          const { form: _form, ...rest } = init, r = await app.request(url, { ...rest, headers: h, ...(body === undefined || body === null ? {} : { body }) }, { ip: '203.0.113.7' });
          for (const c of r.headers.getSetCookie()) { const [pair] = c.split(';'), at = pair!.indexOf('='), v = pair!.slice(at + 1); if (!v || /max-age=0/i.test(c)) jar.delete(pair!.slice(0, at)); else jar.set(pair!.slice(0, at), v); }
          return r;
        },
      };
    },
    async close() { await close(); rmSync(folder, { recursive: true, force: true }); },
  };
}
export type Site = Awaited<ReturnType<typeof makeSite>>;

let n = 0;
/** A project with one public release, put straight into the database. */
export async function addMod(site: Site, id: string, o: { versions?: { v: string; games: string[]; state?: string; why?: string }[]; status?: string; name?: string; body?: string; owner?: number; category?: string } = {}) {
  const { parseVersion } = await import('../src/lib/version.ts'), { db } = site;
  const owner = o.owner ?? (await db.one('insert into users (handle, display_name) values ($1::text, $1::text) on conflict (handle) do update set handle = excluded.handle returning user_id', [`author${++n}`]))!.user_id;
  await db.one('insert into categories values (\'storage\', null, \'Content\', \'Storage\', \'chest\', 1) on conflict do nothing');
  const p = (await db.one(`insert into projects (kind, owner_id, category_id, slug, name, summary, body, side, licence_spdx, source_access, source_url) values ('mod', $1, $5, $2, $3, 'A test', $4, 'both', 'MIT', 'public', 'https://example.org/x') returning project_id`, [owner, id, o.name ?? id, o.body ?? 'Words', o.category ?? 'storage']))!.project_id as number;
  await db.one('insert into mod_ids (identifier, state, project_id) values ($1, \'claimed\', $2) on conflict (identifier) do update set state = \'claimed\', project_id = excluded.project_id', [id, p]);
  const files: Record<string, number> = {};
  for (const x of o.versions ?? [{ v: '1.0.0', games: ['1.22.8'] }]) {
    const r = (await db.one('insert into releases (project_id, identifier, version, version_key, sexual_content) values ($1, $2, $3, $4, \'{none}\') returning release_id', [p, id, x.v, parseVersion(x.v)]))!.release_id;
    files[x.v] = (await db.one('insert into release_files (release_id, file_name, object_key, size_bytes, sha256, signature) values ($1, $2, $3, 10, $4, $4) returning file_id', [r, `${id}_${x.v}.zip`, `files/${id}/${x.v}.zip`, new Uint8Array(32).fill(1)]))!.file_id;
    for (const g of x.games) {
      await db.one('insert into game_versions (version, version_key, stable) values ($1, $2, $3) on conflict do nothing', [g, parseVersion(g), !g.includes('-')]);
      await db.one('insert into release_game_versions (release_id, game_version) values ($1, $2)', [r, g]);
    }
    await db.one('insert into ai_disclosures (release_id, code) values ($1, \'none\')', [r]);
    await db.one('insert into ai_answers select $1, category, place, \'{none}\' from ai_questions', [r]);
    await db.one('select make_public($1)', [r]);
    if (x.state) await db.one('update releases set state = $2::release_state, retraction = $3 where release_id = $1', [r, x.state, x.why ?? 'Broken']);
  }
  if (o.status) await db.one('update projects set status = $2::project_status where project_id = $1', [p, o.status]);
  return { project: p, owner, files };
}
