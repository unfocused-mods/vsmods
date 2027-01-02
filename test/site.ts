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
import { parseVersion } from '../src/lib/version.ts';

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
    config: await readConfig({ ORIGIN, DEV: '1', MAX_FILE_MB: '5', ...newKeys() }),
    db, files: diskFiles(folder), cache: memoryCache(), shelf: '',
    near: { get: async () => undefined, put: async () => {} },  // a test changes something and looks at once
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

let n = 0, people = 0;
/** A project with one public release, put straight into the database. */
export async function addMod(site: Site, id: string, o: { versions?: Version[]; status?: string; name?: string; body?: string; owner?: number; category?: string; /** Its number on the Mod DB. Nothing: it has one. */ official?: number | null } = {}) {
  const { db } = site;
  const at = o.official === undefined ? 700_000 + ++n : o.official, owner = o.owner ?? (await db.one('insert into users (handle, display_name) values ($1::text, $1::text) on conflict (handle) do update set handle = excluded.handle returning user_id', [`author${++people}`]))!.user_id;
  await db.one('insert into categories values (\'storage\', null, \'Content\', \'Storage\', \'chest\', 1) on conflict do nothing');
  const p = (await db.one(`insert into projects (kind, owner_id, category_id, slug, name, summary, body, side, licence_spdx, source_access, source_url, official_id, official_page, moddb_read_at) values ('mod', $1, $5, $2, $3, 'A test', $4, 'both', 'MIT', 'public', 'https://example.org/x', $6::int, $6::int * 10, now()) returning project_id`, [owner, id.replaceAll('_', '-'), o.name ?? id, o.body ?? 'Words', o.category ?? 'storage', at]))!.project_id as number;
  await db.one('insert into mod_ids (identifier, state, project_id, official_id) values ($1, \'claimed\', $2, $3) on conflict (identifier) do update set state = \'claimed\', project_id = excluded.project_id, official_id = excluded.official_id', [id, p, at]);
  const files: Record<string, number> = {}; for (const x of o.versions ?? [{ v: '1.0.0', games: ['1.22.8'] }]) files[x.v] = (await addVersion(site, p, id, x)).file;
  if (o.status) await db.one('update projects set status = $2::project_status where project_id = $1', [p, o.status]);
  return { project: p, owner, files };
}
export interface Version { v: string; games?: string[]; state?: string; why?: string; /** When it came out. */ at?: string; /** It has the answers that were given for this version. */ carried?: string; /** Nobody has answered for it yet. */ open?: boolean; programs?: string[] }
/** A further version, as an import makes one. */
export async function addVersion({ db }: Site, project: number, id: string, x: Version): Promise<{ release: number; file: number }> {
  const r = (await db.one('insert into releases (project_id, identifier, version, version_key, sexual_content, programs, program_reason, state) values ($1, $2, $3, $4, $5, $6, $7, $8::text::release_state) returning release_id', [project, id, x.v, parseVersion(x.v), x.open ? null : ['none'], x.programs ?? [], x.programs && !x.open ? 'It needs them.' : '', 'held']))!.release_id as number;
  const file = (await db.one('insert into release_files (release_id, file_name, object_key, size_bytes, sha256) values ($1, $2, $3, 10, $4) returning file_id', [r, `${id}_${x.v}.zip`, `https://mods.vintagestory.at/download/${r}/${id}_${x.v}.zip`, new Uint8Array(32).fill(1)]))!.file_id as number;
  for (const g of x.games ?? ['1.22.8']) {
    await db.one('insert into game_versions (version, version_key, stable) values ($1, $2, $3) on conflict do nothing', [g, parseVersion(g), !g.includes('-')]);
    await db.one('insert into release_game_versions (release_id, game_version) values ($1, $2)', [r, g]);
  }
  if (!x.open) {
    await db.one("insert into ai_disclosures (release_id, code, carried_from) values ($1, 'none', $2)", [r, x.carried ?? null]);
    await db.one("insert into ai_answers select $1, category, place, '{none}' from ai_questions", [r]);
    await db.one('select make_public($1)', [r]);
  }
  if (x.at) await db.one('update releases set public_at = $2 where release_id = $1', [r, x.at]);
  if (x.state) await db.one('update releases set state = $2::release_state, retraction = $3 where release_id = $1', [r, x.state, x.why ?? 'Broken']);
  return { release: r, file };
}
let said = 800_000;
/** A comment on the Mod DB. `user`: whose account there is linked here. Says its number here. */
export async function addComment({ db }: Site, project: number, body: string, o: { user?: number; parent?: number; name?: string; about?: string; hidden?: boolean } = {}): Promise<number> {
  const n = ++said, id = (await db.one("insert into comments (project_id, parent_id, user_id, about, body_md, moddb_id, moddb_user, moddb_name, hidden_at) values ($1, $2, $3, $4, $5, $6, $9, $7, case when $8 then now() end) returning comment_id", [project, o.parent ?? null, o.user ?? null, o.about ?? '', body, n, o.name ?? 'Somebody', !!o.hidden, String(n).padStart(20, 'a')]))!.comment_id as number;
  await db.one('update projects p set comment_count = (select count(*) from comments c where c.project_id = p.project_id and c.hidden_at is null) where project_id = $1', [project]); return id;
}
