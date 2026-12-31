// Fills the development database with a copy of the official catalogue that you have already saved, to try the site with real names and pictures.
//   node tools/sample.ts <folder>
// AI usage, source, licence and avatars are made up, and every page says so. Other people's words and pictures: never publish the result.
import { cpSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { strToU8, zipSync } from 'fflate';
import { ALL_RIGHTS, QUESTIONS } from '../src/catalogue/ai.ts';
import { hex, sha256 } from '../src/lib/bytes.ts';
import { plainText } from '../src/lib/markdown.ts';
import { parseVersion } from '../src/lib/version.ts';
import { FACES } from '../src/pages/account.ts';
import { migrate } from '../src/run/migrate.ts';
import { openPglite } from '../src/run/pglite.ts';

const from = process.argv[2], DATA = path.resolve('.data'), folder = path.join(DATA, 'db');
if (!from || !existsSync(path.join(from, 'catalogue.js'))) { console.error('Usage: node tools/sample.ts <folder with catalogue.js, mod/, said/, thumb/ and shot/>'); process.exit(1); }
if (existsSync(folder)) { console.error(`${folder} exists. Move it away first.`); process.exit(1); }
const unwrap = (file: string): any => { const t = readFileSync(file, 'utf8'); return JSON.parse(t.slice(t.indexOf('(') + 1, t.lastIndexOf(')'))); };
const started = Date.now(), say = (t: string) => console.log(`${((Date.now() - started) / 1000).toFixed(1)} s  ${t}`);

const c = unwrap(path.join(from, 'catalogue.js')), asked = Date.parse(`${c.asked.replace(' ', 'T')}Z`), local = new Set((c.thumbs as string[]).map(Number)), whole = new Set(c.whole as number[]);
const parts: string[] = c.groups.flatMap(([, cats]: any) => cats.flatMap(([id, , , list]: any) => list.map(([s]: any) => (list.length > 1 ? `${id}-${s}` : id))));
const { db, raw, close } = await openPglite();
await migrate(db, (q) => raw.exec(q));
const load = async (sql: string, rows: object[], size = 1000) => { for (let i = 0; i < rows.length; i += size) await db.all(sql, [JSON.stringify(rows.slice(i, i + size))]); };
const rec = (cols: string) => `from jsonb_to_recordset($1::text::jsonb) as x(${cols})`;

// The same made-up answers each time, from the mod's number.
const roller = (n: number) => () => { n = n + 0x6d2b79f5 | 0; let t = Math.imul(n ^ n >>> 15, 1 | n); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296; };
const ODDS: Record<string, number> = { textures: .07, ui: .05, 'imagery:mod_page': .2, models: .05, in_game: .07, 'text:mod_page': .12, translations: .08, music: .04, sound_effects: .05 };
function made(id: number) {
  const roll = roller(id), of = <T>(l: [T, number][]) => { const x = roll(); return l.find((y) => x < y[1])![0]; };
  const code = of<string>([['none', .6], ['majority_human', .82], ['majority_ai', .93], ['entirely_ai', 1]]);
  const answers = QUESTIONS.map((q) => { const x = roll(), y = roll(), odds = ODDS[`${q.category}:${q.place}`] ?? ODDS[q.place]!; return x > odds ? 'none' : q.category !== 'text' && y < .35 ? 'llm_tools' : 'generated'; }), used = code !== 'none' || answers.some((a) => a !== 'none');
  return { code, answers, providers: used ? [of<string>([['anthropic', .45], ['openai', .8], ['google', .95], ['mistral', 1]])] : [], source: of<string>([['public', .45], ['in_package', .6], ['closed', 1]]), licence: of<string>([['MIT', .4], ['GPL-3.0-or-later', .55], ['CC-BY-NC-SA-4.0', .7], [ALL_RIGHTS, 1]]) };
}

// ---- people
const people = new Map<string, number>(), handles = new Set<string>(), users: { id: number; handle: string; name: string; avatar: string }[] = [];
function person(name: string): number {
  const had = people.get(name); if (had) return had;
  let h = name.normalize('NFKD').replace(/[^A-Za-z0-9_-]+/g, '').slice(0, 28) || 'user'; if (h.length < 2) h += '_1'; for (let i = 2, b = h; handles.has(h.toLowerCase()); i++) h = `${b}-${i}`;
  handles.add(h.toLowerCase()); const id = users.length + 1, roll = roller(id * 31); users.push({ id, handle: h, name: name.slice(0, 60), avatar: roll() < .6 ? FACES[Math.floor(roll() * FACES.length)]! : '' }); people.set(name, id); return id;
}
for (const a of c.authors) person(a);

// ---- mods
const known = new Set((await db.all('select version from game_versions')).map((r) => r.version as string)), newest = new Map((await db.all('select distinct on (line) line, version from game_versions where stable order by line, version_key desc')).map((r) => [r.line as string, r.version as string]));
const seeded = new Set((await db.all('select category_id from categories')).map((r) => r.category_id as string)), utc = (d: string) => new Date(`${d.replace(' ', 'T')}Z`).toISOString(), slugs = new Set<string>(), keys = new Set<string>(), web = (u: string) => (URL.canParse(u) && /^https:$/.test(new URL(u).protocol) ? u : null);
const projects: any[] = [], releases: any[] = [], pictures: any[] = [], comments: any[] = [], files: { key: string; body: Uint8Array }[] = []; let rid = 0, fid = 0, cid = 0;
for (const r of c.rows as any[]) {
  const [id, name0, line, author, cats, tags, downloads, follows, said, trend, updated, side, bits, logo, note, gone, , key0, alias, kind, first] = r, name = String(name0).trim().slice(0, 80).padEnd(2, '.'), m = made(id), d = whole.has(id) ? unwrap(path.join(from, 'mod', `${id}.js`)) : null;
  let slug = String(alias || name).toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 55) || `mod-${id}`; if (slug.length < 2) slug += `-${id}`; if (slugs.has(slug)) slug += `-${id}`; slugs.add(slug);
  const key = /^[a-z][a-z0-9]{0,63}$/.test(key0) && !keys.has(key0) ? key0 : `mod${id}`; keys.add(key);
  const category = parts[cats[0]] ?? 'qol', lines = (c.lines as string[]).filter((_, i) => bits & 1 << i);
  projects.push({ id, kind: ['mod', 'tool', 'other'][kind] ?? 'mod', owner: person(c.authors[author]), category: seeded.has(category) ? category : category.split('-')[0], slug, name, summary: String(line).slice(0, 160), body: d?.text?.slice(0, 390_000) ?? '', text: d ? plainText(d.text ?? '').slice(0, 100_000) : '', tags: tags.slice(0, 12).map((t: number) => c.tags[t]), obsolete: !!gone, note: gone ? String(note).slice(0, 120) : '', side: ['both', 'client', 'server'][side],
    source: m.source, url: m.source === 'public' ? web(d?.sourcecodeurl) ?? `https://example.org/${slug}` : null, licence: m.licence, issues: web(d?.issuetrackerurl), wiki: web(d?.wikiurl), site: web(d?.homepageurl), video: web(d?.trailervideourl), downloads, follows, trend, said, updated: utc(updated), first: `${first}T00:00:00Z`, key });
  let list = (d?.rel ?? []).map(([v, games, at, n, , log, file]: any[]) => ({ v, games: games.filter((g: string) => known.has(g)), at: utc(at), n, log: plainText(log ?? '').slice(0, 20_000), file })).filter((x: any) => parseVersion(x.v) && x.games.length);
  list = [...new Map(list.map((x: any) => [x.v, x])).values()]; if (!list.length) list = [{ v: '1.0.0', games: lines.map((l) => newest.get(l)).filter(Boolean), at: utc(updated), n: downloads, log: '', file: '' }]; if (!list[0].games.length) list[0].games = [newest.get('1.18') ?? [...known][0]];
  for (const [i, x] of list.entries()) {
    const release = ++rid, file = (/^[A-Za-z0-9][A-Za-z0-9._+-]*\.zip$/.test(x.file) ? x.file : `${key}_${x.v}.zip`) as string; let f: any = null;
    if (i < 3) { const body = zipSync({ 'modinfo.json': strToU8(JSON.stringify({ type: 'content', modid: key, name, version: x.v, description: 'Sample file. Empty.' }, null, 2)) }), sha = hex(await sha256(body)); f = { fid: ++fid, file, okey: `files/${sha}/${file}`, size: body.length, sha }; files.push({ key: f.okey, body }); }
    releases.push({ id: release, project: id, key, v: x.v, vk: parseVersion(x.v), log: x.log, n: x.n, at: x.at, games: x.games, code: m.code, providers: m.providers, answers: m.answers, ...(f ?? { fid: null }) });
  }
  const shots = (d?.shots ?? []).filter((s: any) => s[1] && existsSync(path.join(from, s[1]))); if (local.has(id) && existsSync(path.join(from, 'thumb', `${id}.webp`))) pictures.push({ project: id, key: `sample/thumb/${id}.webp`, role: 'card', pos: 0 }); else if (logo) pictures.push({ project: id, key: /^https:/.test(logo) ? logo : `https://moddbcdn.vintagestory.at/${logo}`, role: 'card', pos: 0 });
  for (const [i, s] of shots.entries()) pictures.push({ project: id, key: `sample/${s[1]}`, role: 'gallery', pos: i + 1 });
  const talk = d && path.join(from, 'said', `${d.assetid}.js`);
  if (talk && existsSync(talk)) {
    const roots = new Map<string, number>();
    for (const [, who, at, , html] of (unwrap(talk).list as any[]).slice(0, 120).reverse()) {
      const body = plainText(html ?? '').slice(0, 9000); if (!body) continue; const to = /^@(\S+)/.exec(body)?.[1]?.replace(/[,:]$/, ''), parent = to ? roots.get(to) ?? null : null, n = ++cid;
      comments.push({ id: n, project: id, parent, user: person(String(who)), body, at: utc(at) }); if (parent === null) roots.set(String(who), n); else roots.set(String(who), parent);
    }
  }
}
say(`${projects.length} mods, ${releases.length} releases, ${comments.length} comments read`);
await load(`insert into users (user_id, handle, display_name, avatar) overriding system value select id, handle, name, avatar ${rec('id bigint, handle text, name text, avatar text')}`, users);
await load(`insert into tags (slug, name) select lower(regexp_replace(t, '[^[:alnum:]]+', '-', 'g')), t from jsonb_array_elements_text(($1::text::jsonb) -> 0 -> 'l') t on conflict do nothing`, [{ l: c.tags }]);
await load(`insert into projects (project_id, kind, owner_id, category_id, slug, name, summary, body, body_format, body_text, tags, obsolete, obsolete_note, side, source_access, source_url, licence_spdx, issues_url, wiki_url, website_url, video_url, downloads, follows, trend, comment_count, updated_at, published_at, created_at)
  overriding system value select id, kind::project_kind, owner, category, slug, name, summary, body, 'html', text, tags, obsolete, note, side::mod_side, source::source_access, url, licence, issues, wiki, site, video, downloads, follows, trend, said, updated, first, first
  ${rec('id bigint, kind text, owner bigint, category text, slug text, name text, summary text, body text, text text, tags text[], obsolete boolean, note text, side text, source text, url text, licence text, issues text, wiki text, site text, video text, downloads bigint, follows int, trend real, said int, updated timestamptz, first timestamptz')}`, projects, 400);
await load(`insert into mod_ids (identifier, state, project_id, claimed_at) select key, 'claimed', id, now() ${rec('key text, id bigint')}`, projects); say('mods written');
await load(`insert into releases (release_id, project_id, identifier, version, version_key, changelog_md, compiled_code, sexual_content, downloads, state, public_at, created_at) overriding system value select id, project, key, v, vk, log, false, '{none}', n, 'public', at, at ${rec('id bigint, project bigint, key text, v text, vk int[], log text, n bigint, at timestamptz')}`, releases);
await load(`insert into release_files (file_id, release_id, file_name, object_key, size_bytes, sha256, signature) overriding system value select fid, id, file, okey, size, decode(sha, 'hex'), '\\x00' ${rec('fid bigint, id bigint, file text, okey text, size bigint, sha text')} where fid is not null`, releases);
await load(`insert into release_game_versions (release_id, game_version) select x.id, g ${rec('id bigint, games jsonb')}, lateral jsonb_array_elements_text(games) g on conflict do nothing`, releases);
await load(`insert into ai_disclosures (release_id, code, providers) select id, code::ai_code_level, array(select jsonb_array_elements_text(providers))::ai_provider[] ${rec('id bigint, code text, providers jsonb')}`, releases);
const asks = QUESTIONS.map((q, i) => `(${i}, '${q.category}', '${q.place}')`).join(', ');
await load(`insert into ai_answers select x.id, q.c, q.p, array[answers ->> q.i]::ai_method[] ${rec('id bigint, answers jsonb')}, (values ${asks}) q(i, c, p)`, releases); say('releases written');
await load(`insert into project_images (project_id, object_key, role, position, width, height) select project, key, role, pos, 480, 320 ${rec('project bigint, key text, role text, pos int')}`, pictures);
await load(`insert into comments (comment_id, project_id, parent_id, user_id, body_md, created_at) overriding system value select id, project, parent, "user", body, at ${rec('id bigint, project bigint, parent bigint, "user" bigint, body text, at timestamptz')}`, comments);
await db.all(`update projects p set status = 'published', current_release = (select release_id from releases r where r.project_id = p.project_id order by (version_key[4] = 15) desc, version_key desc limit 1),
  game_lines = coalesce((select array_agg(distinct v.line) from releases r join release_game_versions g using (release_id) join game_versions v on v.version = g.game_version where r.project_id = p.project_id), '{}'),
  comment_count = greatest(0, coalesce(nullif((select count(*) from comments k where k.project_id = p.project_id), 0), 0))`);
await db.all('update projects set labels = project_labels(project_id)');
for (const [t, k] of [['users', 'user_id'], ['projects', 'project_id'], ['releases', 'release_id'], ['release_files', 'file_id'], ['comments', 'comment_id']]) await db.all(`select setval(pg_get_serial_sequence('${t}', '${k}'), (select max(${k}) from ${t}))`);
await raw.exec('analyze'); say('finished in the database');

mkdirSync(DATA, { recursive: true });
const dump = await raw.dumpDataDir('none'); await close(); const kept = await openPglite({ folder, from: dump as Blob }); await kept.close(); say('database saved');
for (let i = 0; i < files.length; i += 64) await Promise.all(files.slice(i, i + 64).map(async (f) => { const to = path.join(DATA, 'files', f.key); await mkdir(path.dirname(to), { recursive: true }); await writeFile(to, f.body); }));
for (const k of ['thumb', 'shot']) cpSync(path.join(from, k), path.join(DATA, 'files', 'images', 'sample', k), { recursive: true });
writeFileSync(path.join(DATA, 'sample'), `Sample catalogue, ${new Date(asked).toISOString()}\n`); say('files written');
