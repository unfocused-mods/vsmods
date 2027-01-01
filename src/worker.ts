// The site on Cloudflare: Postgres through Hyperdrive, files in R2, downloads through a queue. Settings are in wrangler.jsonc.
import { createApp } from './app.ts';
import { readConfig } from './config.ts';
import { writeDownloads } from './downloads.ts';
import { hourly } from './housekeeping.ts';
import { copyOne } from './moddb.ts';
import { cloudflareImages, type Images } from './run/cloudflare-images.ts';
import { cloudflareMail, type Sender } from './run/cloudflare-mail.ts';
import { memoryCache } from './run/memory.ts';
import { openPostgres } from './run/postgres.ts';
import { bucketFiles, type Bucket } from './run/r2.ts';
import { resend } from './run/resend.ts';
import { sharedCache } from './run/shared-cache.ts';
import type { Cache, Config, DownloadSource, Services } from './services.ts';

interface Context { waitUntil(p: Promise<unknown>): void }
interface Download { release: number; source: DownloadSource }
interface Copy { import: number }
interface Settings {
  HYPERDRIVE: { connectionString: string }; FILES: Bucket; DOWNLOADS: { send(m: Download): Promise<void> }; IMPORTS: { sendBatch(l: { body: Copy }[]): Promise<void> }; ASSETS: { fetch(url: string): Promise<Response> }; IMAGES?: Images;
  ORIGIN: string; SEAL_KEY: string; SIGNING_KEY: string; OPERATOR?: string; OPERATOR_COUNTRY?: string; CONTACT_EMAIL?: string; OFFICIAL?: string; DEV?: string; TEST_SITE?: string; TEST_PASSWORD?: string; MAX_FILE_MB?: string; EMAIL?: Sender; MAIL_KEY?: string; MAIL_FROM?: string;
}

// Kept for as long as this copy of the Worker lives.
let config: Promise<Config> | undefined, art: Promise<Set<string>> | undefined, shelf: Promise<string> | undefined;
const counted = memoryCache(5000), near = memoryCache(300), app = createApp();

/** Counting requests to the open API and for pictures of videos need not be exact across the world. Sign-in codes do. */
function cacheOf(far: Cache): Cache {
  return { get: (k) => far.get(k), put: (k, v, seconds) => far.put(k, v, seconds), add: (k, seconds) => (/^limit:(api|mcp|film):/.test(k) ? counted : far).add(k, seconds) };
}
async function services(env: Settings, ctx: Context): Promise<{ s: Services; close(): Promise<void> }> {
  const { db, close } = openPostgres(env.HYPERDRIVE.connectionString, 5);
  config ??= readConfig(env as unknown as Record<string, string>);
  const list = <T>(file: string, without: T) => env.ASSETS.fetch(`https://assets/${file}`).then(async (r) => (r.ok ? await r.json() as T : without)).catch(() => without);
  art ??= list<string[]>('art/index.json', []).then((l) => new Set(l)); shelf ??= list('shelf.json', '');  // tools/drawings.ts, tools/shelf.ts
  return {
    close,
    s: {
      config: await config, art: await art, shelf: await shelf, near, db, files: bucketFiles(env.FILES), cache: cacheOf(sharedCache(db)), fetch: (...a) => fetch(...a),
      mail: env.EMAIL && env.MAIL_FROM && env.DEV !== '1' ? cloudflareMail(env.EMAIL, env.MAIL_FROM) : env.MAIL_KEY && env.MAIL_FROM ? resend(env.MAIL_KEY, env.MAIL_FROM) : { send: async (to, subject, text) => { if (env.DEV !== '1') throw new Error('There is no EMAIL binding, and MAIL_KEY and MAIL_FROM are not set.'); console.log(`Mail to ${to}: ${subject}\n${text}`); } },
      ...(env.IMAGES ? { shrink: cloudflareImages(env.IMAGES) } : {}),
      count: (release, source) => ctx.waitUntil(env.DOWNLOADS.send({ release, source })),
      copyLater: async (ids) => { for (let i = 0; i < ids.length; i += 100) await env.IMPORTS.sendBatch(ids.slice(i, i + 100).map((x) => ({ body: { import: x } }))); },
    },
  };
}

export default {
  async fetch(req: Request, env: Settings, ctx: Context): Promise<Response> {
    // Before anything is asked or answered: a browser sends the test site's password along with whatever it asks for.
    if (req.url.startsWith('http:') && env.ORIGIN.startsWith('https:')) return Response.redirect(`https:${req.url.slice(5)}`, 308);
    const { s, close } = await services(env, ctx);
    try { return await app.fetch(req, { s, ip: req.headers.get('cf-connecting-ip') ?? '' }, ctx as never); } finally { ctx.waitUntil(close()); }
  },
  async queue(batch: { messages: { body: Download | Copy }[] }, env: Settings, ctx: Context): Promise<void> {
    const { s, close } = await services(env, ctx), all = batch.messages.map((m) => m.body), l = all.filter((x) => 'release' in x);
    // The queue of copies sends them one at a time, and sends one again that throws.
    try { for (const x of all) if ('import' in x) await copyOne(s, x.import); if (l.length) await writeDownloads(s.db, l.map((x) => x.release), l.map((x) => x.source), l.map(() => 1)); } finally { ctx.waitUntil(close()); }
  },
  async scheduled(_: unknown, env: Settings, ctx: Context): Promise<void> {
    const { s, close } = await services(env, ctx);
    try { await hourly(s); } finally { ctx.waitUntil(close()); }
  },
};
