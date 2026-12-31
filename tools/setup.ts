// Prepares one of the two sites on Cloudflare and GitHub:   npm run setup -- test   (or: live)
// Asks for a Cloudflare token, a password for the test site and a database, then does the rest alone. None of them is shown or stored on this computer.
// Safe to run again. Cloudflare is only ever reached with that token, so a login of wrangler's is neither needed nor used.
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createInterface } from 'node:readline';
import { Writable } from 'node:stream';
import { newKeys } from '../src/config.ts';
import { random, toBase64url } from '../src/lib/bytes.ts';
import { migrate } from '../src/run/migrate.ts';
import { openPostgres } from '../src/run/postgres.ts';
import { syncOfficial } from '../src/sync.ts';

const site = process.argv[2] as 'test' | 'live', databaseOnly = process.argv.includes('--database-only');
if (site !== 'test' && site !== 'live') { console.error('Usage: npm run setup -- test   (or: live)'); process.exit(1); }
const REPO = 'unfocused-mods/vsmods', name = site === 'test' ? 'vsmods-test' : 'vsmods', env = `--env=${site === 'test' ? 'test' : ''}`, account = JSON.parse(readFileSync('package.json', 'utf8')).cloudflareAccount as string;
const step = (t: string) => console.log(`\n${t}`);

function ask(question: string): Promise<string> {  // what is typed is not shown
  return new Promise((done) => { const rl = createInterface({ input: process.stdin, output: new Writable({ write: (_c, _e, next) => next() }), terminal: true }); process.stdout.write(`${question}\n(hidden) > `); rl.question('', (a) => { rl.close(); console.log(); done(a.trim()); }); });
}
async function askFor(question: string, wrong: (a: string) => string | undefined): Promise<string> {
  for (;;) { const a = await ask(question), why = wrong(a); if (!why) return a; console.log(`${why}\n`); }
}
let token = '';
/** Runs a program without a shell. `may` is output that means it was done before. When it fails, it can be tried again without pasting everything a second time. */
async function run(file: string, args: string[], input?: string, may?: RegExp): Promise<string> {
  for (;;) {
    try { return execFileSync(file, args, { encoding: 'utf8', stdio: 'pipe', input: input ?? '', env: { ...process.env, CLOUDFLARE_API_TOKEN: token, CLOUDFLARE_ACCOUNT_ID: account, WRANGLER_HIDE_BANNER: 'true', WRANGLER_SEND_METRICS: 'false' } }); }
    catch (e) {
      const out = `${(e as { stdout?: string }).stdout ?? ''}${(e as { stderr?: string }).stderr ?? ''}`; if (may?.test(out)) return out;
      console.error(`\n${args.slice(0, 4).filter((a) => !/:\/\/|wrangler\.js/.test(a)).join(' ')} failed:\n${out.trim()}\n`); await ask('Press Enter to try again, or Ctrl+C to stop.');
    }
  }
}
const wrangler = (args: string[], input?: string, may?: RegExp) => run(process.execPath, ['node_modules/wrangler/bin/wrangler.js', ...args], input, may);

/** A role and a database for this site alone. Its password is made here and goes to Cloudflare and GitHub. */
async function database(admin: string): Promise<string> {
  const id = name.replaceAll('-', '_'), password = toBase64url(random(30)), a = openPostgres(admin, 1), site = new URL(admin);
  if (!await a.db.one('select 1 from pg_roles where rolname = $1', [id])) await a.exec(`create role ${id} login`);
  await a.exec(`alter role ${id} login password '${password}'`);
  await a.exec(`grant ${id} to current_user`);
  if (!await a.db.one('select 1 from pg_database where datname = $1', [id])) await a.exec(`create database ${id} owner ${id}`);
  await a.exec(`revoke connect on database ${id} from public`);
  await a.close();
  // Some providers route by what follows a dot in the user name.
  site.username = id + (/\..+$/.exec(decodeURIComponent(site.username))?.[0] ?? ''); site.password = password; site.pathname = `/${id}`;
  const s = openPostgres(site.href, 1), done = await migrate(s.db, s.exec), synced = await syncOfficial({ db: s.db, fetch, config: { official: 'https://mods.vintagestory.at' } as never });
  console.log(`Database ${id}: ${done.length} migrations, ${synced.versions.length} game versions and ${synced.ids} mod ids added.`);
  await s.close(); return site.href;
}

const isServer = (a: string) => { const u = URL.canParse(a) ? new URL(a) : undefined; return !u || !/^postgres(ql)?:$/.test(u.protocol) || !u.password ? 'That is not a connection string with a password: postgresql://user:password@host:5432/postgres' : u.port === '6432' ? 'That is the pooler. Use port 5432.' : undefined; };
async function isToken(a: string): Promise<string | undefined> {
  const r = await fetch(`https://api.cloudflare.com/client/v4/accounts/${account}/tokens/verify`, { headers: { authorization: `Bearer ${a}` } }).catch(() => undefined);
  return r?.ok ? undefined : `Cloudflare does not accept that token for this account (${r?.status ?? 'no answer'}).`;
}

step('Questions');
let has = '', password = '';
if (!databaseOnly) {
  for (let why: string | undefined = 'x'; why;) {
    token = (await ask(`Cloudflare API token for deployment, made here:\nhttps://dash.cloudflare.com/${account}/api-tokens\nPermissions, all "Edit": Workers Scripts, Workers R2 Storage, Queues, Hyperdrive, and Workers Routes for the zone vsmods.download.`)).replace(/[^\x21-\x7e]/g, '');
    why = token ? await isToken(token) : 'Nothing was pasted.'; console.log(why ? `${why}\n` : 'Cloudflare accepts it.\n');
  }
  has = await wrangler(['secret', 'list', env], '', /not found|does not exist|10007/i);
  while (site === 'test' && !has.includes('TEST_PASSWORD') && !password) {
    const a = await askFor('Choose the password that visitors of the test site have to enter.', (p) => p.length < 8 ? 'At least 8 characters.' : undefined);
    if (await ask('The same password again.') === a) password = a; else console.log('Those two differ.\n');
  }
}
const admin = process.env.ADMIN_DATABASE_URL ?? await askFor('Connection string of the Postgres server, with a role that may create roles and databases.\nUse the direct port (5432), not a pooler.', isServer);

step(`1. Database for ${site === 'test' ? 'test.vsmods.download' : 'vsmods.download'}`);
const url = await database(admin);
if (databaseOnly) process.exit(0);

step('2. Cloudflare');
let config = readFileSync('wrangler.jsonc', 'utf8');
const ids = [...config.matchAll(/"binding": "HYPERDRIVE", "id": "([0-9a-f]{32})"/g)], old = ids[site === 'live' ? 0 : 1]![1]!, many = site === 'live' ? '20' : '5';
if (/^0{31}/.test(old)) {
  const made = /\b([0-9a-f]{32})\b/.exec(await wrangler(['hyperdrive', 'create', name, `--connection-string=${url}`, '--caching-disabled', '--origin-connection-limit', many]));
  if (!made) { console.error('Hyperdrive gave no id.'); process.exit(1); }
  config = config.replace(old, made[1]!); writeFileSync('wrangler.jsonc', config);
} else await wrangler(['hyperdrive', 'update', old, `--connection-string=${url}`, '--caching-disabled', '--origin-connection-limit', many]);
console.log('Database connection: ready.');
await wrangler(['r2', 'bucket', 'create', `${name}-files`, ...(site === 'live' ? ['--jurisdiction', 'eu'] : ['--location', 'weur'])], '', /already (exists|own)/i);  // beside the database in Dublin, and for the live site by contract inside the EU; neither can be changed later
console.log('File storage: ready.');
for (const q of ['downloads', 'imports']) await wrangler(['queues', 'create', `${name}-${q}`], '', /already (exists|taken)|11009/i);
console.log('Queue: ready.');
const secrets: Record<string, string> = password ? { TEST_PASSWORD: password } : {}, file = `.data/keys-${site}.json`;
if (!has.includes('SEAL_KEY')) {
  // Keys that were made but never reached the site, because an earlier run stopped, are used now.
  if (!existsSync(file)) { mkdirSync('.data', { recursive: true }); writeFileSync(file, JSON.stringify(await newKeys(), null, 2), { mode: 0o600 }); }
  Object.assign(secrets, JSON.parse(readFileSync(file, 'utf8')));
}
if (Object.keys(secrets).length) await wrangler(['secret', 'bulk', env], JSON.stringify(secrets));
console.log(`Keys: ready.${has.includes('SEAL_KEY') ? '' : ` They are in ${file}. Move them to a password manager. Without SEAL_KEY, nobody's authenticator app works.`}`);

step('3. GitHub');
for (const [k, v] of [['DATABASE_URL', url], ['CLOUDFLARE_API_TOKEN', token]] as const) await run('gh', ['secret', 'set', k, '--repo', REPO, '--env', site], v);
await run('gh', ['variable', 'set', `DEPLOY_${site.toUpperCase()}`, '--repo', REPO, '--body', 'true']);
console.log('Done. Commit wrangler.jsonc: the next push to main deploys the site.');
process.exit(0);
