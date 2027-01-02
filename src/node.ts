// The site as a plain Node server. With DATABASE_URL it uses that Postgres; without, one inside this process, kept in .data.
import { mkdirSync, readdirSync, readFileSync, writeFileSync, existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { setDefaultAutoSelectFamilyAttemptTimeout } from 'node:net';
import path from 'node:path';
import { Readable } from 'node:stream';
import { fileURLToPath } from 'node:url';
import { createApp } from './app.ts';
import { newKeys, readConfig, type Env } from './config.ts';
import { Counter } from './downloads.ts';
import { hourly } from './housekeeping.ts';
import { regular } from './regular.ts';
import { copyOne } from './moddb.ts';
import { diskFiles } from './run/disk.ts';
import { memoryCache } from './run/memory.ts';
import { migrate } from './run/migrate.ts';
import { resend } from './run/resend.ts';
import type { Db, Services } from './services.ts';

const ROOT = fileURLToPath(new URL('..', import.meta.url)), DATA = path.resolve(process.env.DATA ?? path.join(ROOT, '.data')), PUBLIC = path.join(ROOT, 'public');
const env: Env = { ...process.env }, PORT = Number(env.PORT ?? 8787), HOST = env.HOST ?? '127.0.0.1';
mkdirSync(DATA, { recursive: true });
setDefaultAutoSelectFamilyAttemptTimeout(5000);  // Node gives an address 250 ms to answer, and the Mod DB's file server can be on the other side of the world
if (!env.ORIGIN) { env.ORIGIN = `http://localhost:${PORT}`; env.DEV ??= '1'; }
if (env.DEV === '1' && !env.SEAL_KEY) {  // a key made up for this machine
  const file = path.join(DATA, 'keys.json');
  if (!existsSync(file)) writeFileSync(file, JSON.stringify(newKeys()), { mode: 0o600 });
  Object.assign(env, JSON.parse(readFileSync(file, 'utf8')));
}
if (existsSync(path.join(DATA, 'sample'))) env.SAMPLE ??= '1';

async function openDatabase(): Promise<{ db: Db; close(): Promise<void> }> {
  if (env.DATABASE_URL) { const { openPostgres } = await import('./run/postgres.ts'), p = openPostgres(env.DATABASE_URL); await migrate(p.db, p.exec); return p; }
  const { openPglite } = await import('./run/pglite.ts'), p = await openPglite({ folder: path.join(DATA, 'db') }); await migrate(p.db, (q) => p.raw.exec(q)); return p;
}
const { db, close } = await openDatabase(), counter = new Counter(db), art = path.join(PUBLIC, 'art');
let copying = Promise.resolve();
const s: Services = {
  config: await readConfig(env), db, files: diskFiles(path.join(DATA, 'files')), cache: memoryCache(), near: memoryCache(300), shelf: '', fetch,
  mail: env.MAIL_KEY && env.MAIL_FROM ? resend(env.MAIL_KEY, env.MAIL_FROM) : { async send(to, subject, text) {
    if (env.DEV !== '1') throw new Error('MAIL_KEY and MAIL_FROM are not set. See README.md.');
    mkdirSync(path.join(DATA, 'mail'), { recursive: true }); writeFileSync(path.join(DATA, 'mail', `${Date.now()}.txt`), `To: ${to}\nSubject: ${subject}\n\n${text}\n`);
  } },
  art: new Set(existsSync(art) ? readdirSync(art).filter((f) => f.endsWith('.png')).map((f) => f.slice(0, -4)) : []), count: (r, source) => counter.add(r, source),
  copyLater: async (ids) => { copying = copying.then(async () => { for (const id of ids) for (let i = 0; i < 3; i++) try { await copyOne(s, id); break; } catch { await new Promise((r) => setTimeout(r, 2000)); } }); },
};
const app = createApp(s);
const every = (ms: number, what: string, work: () => Promise<unknown>) => setInterval(() => void work().catch((e: unknown) => console.error(what, e)), ms).unref();
every(10_000, 'downloads', () => counter.flush());
every(3600_000, 'hourly', () => hourly(s)); every(600_000, 'regular', () => regular(s));

const TYPES: Record<string, string> = { '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon', '.woff2': 'font/woff2', '.txt': 'text/plain; charset=utf-8' };
/** A file from public/, if that is what was asked for. */
async function shelf(url: string): Promise<{ body: Buffer; type: string } | null> {
  const p = url.split('?')[0]!, type = TYPES[path.extname(p)];
  if (!type || !/^\/[a-z0-9_/-]+\.[a-z0-9]+$/i.test(p)) return null;
  const file = path.resolve(PUBLIC, `.${p}`); if (!file.startsWith(PUBLIC + path.sep)) return null;
  const body = await readFile(file).catch(() => null);
  return body && { body, type };
}
const server = createServer(async (req, res) => {
  try {
    const f = req.method === 'GET' || req.method === 'HEAD' ? await shelf(req.url!) : null;
    if (f) { res.writeHead(200, { 'content-type': f.type, 'content-length': f.body.length, 'cache-control': env.DEV === '1' ? 'no-cache' : 'public, max-age=3600', 'x-content-type-options': 'nosniff' }); res.end(req.method === 'HEAD' ? undefined : f.body); return; }
    const h = new Headers(); for (const [k, v] of Object.entries(req.headers)) for (const x of [v].flat()) if (x !== undefined) h.append(k, x);
    // Behind a proxy that is known to set it, the reader's own address is in this header.
    const ip = (env.IP_HEADER && h.get(env.IP_HEADER)?.split(',').pop()?.trim()) || req.socket.remoteAddress || '', body = req.method === 'GET' || req.method === 'HEAD' ? undefined : Readable.toWeb(req) as ReadableStream;
    const r = await app.fetch(new Request(new URL(req.url!, s.config.origin), { method: req.method!, headers: h, ...(body ? { body, duplex: 'half' } : {}) } as RequestInit), { ip });
    const out: Record<string, string | string[]> = Object.fromEntries(r.headers), cookies = r.headers.getSetCookie(); if (cookies.length) out['set-cookie'] = cookies;
    res.writeHead(r.status, out);
    if (!r.body || req.method === 'HEAD') { await r.body?.cancel(); res.end(); } else Readable.fromWeb(r.body as any).on('error', () => res.destroy()).pipe(res);
  } catch (e) { console.error(e); if (!res.headersSent) res.writeHead(500, { 'content-type': 'text/plain' }); res.end('Something went wrong.'); }
});
server.listen(PORT, HOST, () => console.log(`vsmods: ${s.config.origin}`));
let leaving = false;
const leave = async () => { if (leaving) return; leaving = true; server.close(); server.closeAllConnections(); await counter.flush().catch(console.error); await close(); process.exit(0); };
process.on('SIGINT', leave); process.on('SIGTERM', leave);
