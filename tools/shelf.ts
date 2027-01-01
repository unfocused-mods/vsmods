// Before a deploy: puts the scripts and styles in a folder named after what is in them, so that browsers can keep them for good.
//   node tools/shelf.ts
// Writes public/s/<name>/ and public/shelf.json. Neither is in the repository. Without them the files are served from public/ itself.
import { createHash } from 'node:crypto';
import { copyFileSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';

const at = new URL('../public/', import.meta.url), files = readdirSync(at).filter((f) => /^[a-z]+\.(js|css)$/.test(f)).sort(), hash = createHash('sha256');
for (const f of files) hash.update(`${f}\0`).update(readFileSync(new URL(f, at))).update('\0');
const name = hash.digest('hex').slice(0, 12), to = new URL(`s/${name}/`, at);
rmSync(new URL('s/', at), { recursive: true, force: true }); mkdirSync(to, { recursive: true });
for (const f of files) copyFileSync(new URL(f, at), new URL(f, to));
writeFileSync(new URL('shelf.json', at), JSON.stringify(`/s/${name}`));
console.log(`${files.length} files in public/s/${name}`);
