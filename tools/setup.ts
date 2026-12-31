// Prepares one of the two sites on Cloudflare and GitHub:   npm run setup -- test   (or: live)
// Asks for a database, a password for the test site and a Cloudflare token. None of them is shown or stored on this computer. Safe to run again.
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
/** Runs a program without a shell. `may` is output that means it was done before. */
function run(file: string, args: string[], input?: string, may?: RegExp): string {
  try { return execFileSync(file, args, { encoding: 'utf8', input: input ?? '', env: { ...process.env, WRANGLER_HIDE_BANNER: 'true', WRANGLER_SEND_METRICS: 'false', CLOUDFLARE_ACCOUNT_ID: account } }); }
  catch (e) { const out = `${(e as { stdout?: string }).stdout ?? ''}${(e as { stderr?: string }).stderr ?? ''}`; if (may?.test(out)) return out; console.error(`\n${args.slice(0, 3).filter((a) => !a.includes('://')).join(' ')} failed:\n${out.trim()}`); process.exit(1); }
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

step(`1. Database for ${site === 'test' ? 'test.vsmods.download' : 'vsmods.download'}`);
const url = await database(process.env.ADMIN_DATABASE_URL ?? await ask('Connection string of the Postgres server, with a role that may create roles and databases.\nUse the direct port (5432), not a pooler.'));
if (databaseOnly) process.exit(0);

step('2. Cloudflare');
let config = readFileSync('wrangler.jsonc', 'utf8');
const ids = [...config.matchAll(/"binding": "HYPERDRIVE", "id": "([0-9a-f]{32})"/g)], old = ids[site === 'live' ? 0 : 1]![1]!, many = site === 'live' ? '20' : '5';
if (/^0{31}/.test(old)) {
  const made = /"id": "([0-9a-f]{32})"|\b([0-9a-f]{32})\b/.exec(wrangler(['hyperdrive', 'create', name, `--connection-string=${url}`, '--caching-disabled', '--origin-connection-limit', many])), id = made?.[1] ?? made?.[2];
  if (!id) { console.error('Hyperdrive gave no id.'); process.exit(1); }
  config = config.replace(old, id); writeFileSync('wrangler.jsonc', config);
} else wrangler(['hyperdrive', 'update', old, `--connection-string=${url}`, '--caching-disabled', '--origin-connection-limit', many]);
wrangler(['r2', 'bucket', 'create', `${name}-files`], '', /already (exists|own)/i);
wrangler(['queues', 'create', `${name}-downloads`], '', /already (exists|taken)|11009/i);
const has = wrangler(['secret', 'list', env], '', /not found|does not exist|10007/i), secrets: Record<string, string> = {};
if (!has.includes('SEAL_KEY')) {
  Object.assign(secrets, await newKeys()); mkdirSync('.data', { recursive: true });
  const file = `.data/keys-${site}.json`; if (existsSync(file)) { console.error(`${file} exists, but the site has no keys. Move it away first.`); process.exit(1); }
  writeFileSync(file, JSON.stringify(secrets, null, 2), { mode: 0o600 }); console.log(`The site's keys are in ${file}. Move them to a password manager. Without SEAL_KEY, nobody's authenticator app works.`);
}
if (site === 'test' && !has.includes('TEST_PASSWORD')) secrets.TEST_PASSWORD = await ask('Choose the password that visitors of the test site have to enter.');
if (Object.keys(secrets).length) wrangler(['secret', 'bulk', env], JSON.stringify(secrets));

step('3. GitHub');
const token = await ask(`Cloudflare API token for deployment. Create it here:
https://dash.cloudflare.com/${account}/api-tokens
Permissions, all "Edit": Workers Scripts, Workers R2 Storage, Queues, Hyperdrive, and Workers Routes for the zone vsmods.download.`);
if (token.length < 30) { console.error('That is not a token.'); process.exit(1); }
for (const [k, v] of [['DATABASE_URL', url], ['CLOUDFLARE_API_TOKEN', token]] as const) run('gh', ['secret', 'set', k, '--repo', REPO, '--env', site], v);
run('gh', ['variable', 'set', `DEPLOY_${site.toUpperCase()}`, '--repo', REPO, '--body', 'true']);
console.log('Done. Commit wrangler.jsonc: the next push to main deploys the site.');
process.exit(0);
