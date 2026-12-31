// The drawings are made from the game's models, so they are kept out of this public repository, in each site's own file storage.
//   node tools/drawings.ts store test    puts public/art/ there
//   node tools/drawings.ts fetch test    gets them back, which the deploy workflow does before it uploads the site   (or: live)
import { execFileSync } from 'node:child_process';
import { mkdirSync, readdirSync, rmSync, writeFileSync } from 'node:fs';

const [what, site] = process.argv.slice(2), ART = 'public/art', PACK = '.data/drawings.tar';
if (!['store', 'fetch'].includes(what!) || !['test', 'live'].includes(site!)) { console.error('Usage: node tools/drawings.ts store|fetch test|live'); process.exit(1); }
const key = `${site === 'test' ? 'vsmods-test' : 'vsmods'}-files/site/drawings.tar`, run = (file: string, args: string[]) => execFileSync(file, args, { stdio: ['ignore', 'ignore', 'inherit'], env: { ...process.env, WRANGLER_HIDE_BANNER: 'true' } });
const wrangler = (...args: string[]) => run(process.execPath, ['node_modules/wrangler/bin/wrangler.js', 'r2', 'object', ...args, `--file=${PACK}`, '--remote', ...(site === 'live' ? ['--jurisdiction=eu'] : [])]);
const names = () => readdirSync(ART).filter((f) => /^[a-z0-9-]+\.png$/.test(f));

mkdirSync('.data', { recursive: true }); mkdirSync(ART, { recursive: true });
if (what === 'store') {
  if (!names().length) throw new Error(`${ART} is empty.`);
  run('tar', ['-cf', PACK, '-C', ART, ...names()]); wrangler('put', key, '--content-type=application/x-tar');
} else {
  wrangler('get', key); run('tar', ['-xf', PACK, '-C', ART]);
  // The Worker cannot list its files, so it reads this to know which drawings there are.
  writeFileSync(`${ART}/index.json`, JSON.stringify(names().map((f) => f.slice(0, -4))));
}
rmSync(PACK); console.log(`${names().length} drawings`);
