import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { after, before, test } from 'node:test';
import { AI_PARTS, AI_TICKS, CLOSED, CODE_RULES, PLACE_RULES, PROGRAMS, QUESTIONS, SEXUAL_RULES, usesOf, type AiPart } from '../src/catalogue/ai.ts';
import { count, list, tallies } from '../src/catalogue/list.ts';
import { emptyQuery, every, filtersOn, readQuery, settle, SORTS, TICK_KEYS, words, writeQuery } from '../src/catalogue/query.ts';
import { files } from '../src/pages/logo.ts';
import type { Prefs } from '../src/prefs.ts';
import { addMod, makeSite, type Site } from './site.ts';

let site: Site; const NONE: Prefs = { hide: 0n, warn: 0n, line: '', hideObsolete: true, view: 'list', layout: 'original', theme: 'system', tags: [], authors: [], commenters: [] };
const ids: Record<string, number> = {}, ask = (s: string) => readQuery(new URLSearchParams(s)), find = async (s: string, p: Partial<Prefs> = {}) => (await list(site.db, ask(s), { ...NONE, ...p })).cards.map((c) => c.slug).sort().join(' ');
before(async () => {
  site = await makeSite(); const { db } = site;
  for (const [id, name, games, set] of [
    ['lanterns', 'Bright Lanterns', ['1.22.8'], "downloads = 9000, follows = 90, tags = '{Food,QoL}', side = 'client', category_id = 'building-light'"], ['storm', 'Storm Watch', ['1.21.6'], "downloads = 50, tags = '{QoL}', side = 'server', category_id = 'world-weather', source_access = 'closed', licence_spdx = 'LicenseRef-All-Rights-Reserved'"],
    ['stew', "Baker's Stew", ['1.21.6', '1.22.8'], "downloads = 300, tags = '{Food}', side = 'both', category_id = 'food-cooking', summary = 'Slow stews with onions'"], ['oldest', 'Oldest', ['1.18.0'], "obsolete = true, published_at = '2020-05-05', updated_at = '2021-01-01'"]] as const) { ids[id] = (await addMod(site, id, { name, versions: [{ v: '1.0.0', games: [...games] }] })).project; await db.one(`update projects set ${set} where slug = '${id}'`); }
});
after(() => site.close());

test('finds by word, by part of a name, by id, and through a slip of the keyboard', async () => {
  for (const [q, want] of [['q=lantern', 'lanterns'], ['q=onion', 'stew'], ['q=bakersstew', 'stew'], ['q=storm', 'storm'], ['q=lanturns', 'lanterns'], ['q=xyzzy', ''], ['q="with onions"', 'stew'], ['q=-onions', 'lanterns storm'], ['q=tag:food', 'lanterns stew'], ['q=tag:food -tag:qol', 'stew'], ['q=stew&in=name', 'stew'], ['q=onions&in=name', ''], ["q=%25", ''], ["q='; drop table users; --", '']] as const) assert.equal(await find(q), want, q);
  for (const [k] of SORTS) { await find(`sort=${k}`); await find(`q=lantern&sort=${k}`); await find(`q=lanturns&sort=${k}`); }
});
test('filters', async () => {
  for (const [q, want] of [['v=1.22', 'lanterns stew'], ['v=1.21&v=1.22', 'lanterns stew storm'], ['v=1.21&v=1.22&allv=1', 'stew'], ['cat=food', 'stew'], ['cat=food-cooking', 'stew'], ['cat=food&cat=world', 'stew storm'], ['tag=Food&tag=QoL', 'lanterns'], ['tag=Food&tag=QoL&any=1', 'lanterns stew storm'], ['tag=Nope', ''], ['notag=Food', 'storm'], ['side=client', 'lanterns'], ['side=client&side=server', 'lanterns storm'], ['min=100', 'lanterns stew'], ['max=100', 'storm'], ['followers=50', 'lanterns'], ['side=client,server', 'lanterns storm'], ['side=client,server,both', 'lanterns stew storm'], ['side=-', ''], ['source=closed', 'storm'], ['source=available', 'lanterns stew'], ['source=available,closed', 'lanterns stew storm'], ['source=-', ''], ['licence=reserved', 'storm'], ['licence=permissive', 'lanterns stew'], ['licence=permissive,reserved', 'lanterns stew storm'], ['licence=copyleft,cc,other', ''], ['status=obsolete', 'oldest'], ['status=current,obsolete', 'lanterns oldest stew storm'], ['status=current,obsolete&before=2020-05-05', 'oldest'], ['status=obsolete&before=2020-05-04', ''], ['status=current,obsolete&stale=365', 'oldest'], ['updated=7', 'lanterns stew storm'], ['image=1', ''], ['noai=1', 'lanterns stew storm'], ['ai=any', 'lanterns stew storm'], ['code=entirely_ai', ''], ['code=none,entirely_ai', 'lanterns stew storm'], ['code=-', ''], ['kind=tool', ''], ['kind=nonsense', 'lanterns stew storm'], ['min=1e9;', 'lanterns stew storm']] as const) assert.equal(await find(q), want, q);
});
test('preferences hide; asking by name shows', async () => {
  const author = (await site.db.one("select owner_id from projects where slug = 'storm'"))!.owner_id as number, name = (await site.db.one('select handle::text from users where user_id = $1', [author]))!.handle;
  assert.equal(await find('', { line: '1.22' }), 'lanterns stew'); assert.equal(await find('v=any', { line: '1.22' }), 'lanterns stew storm'); assert.equal(await find('', { hide: CLOSED.bit }), 'lanterns stew'); assert.equal(await find('all=1', { hide: CLOSED.bit }), 'lanterns oldest stew storm');
  assert.equal(await find('', { authors: [author] }), 'lanterns stew'); assert.equal(await find(`by=${name}`, { authors: [author] }), 'storm'); assert.equal(await find('', { tags: ['Food'] }), 'storm'); assert.equal(await find('tag=Food', { tags: ['Food'] }), 'lanterns stew'); assert.equal(await find('', { hideObsolete: false }), 'lanterns oldest stew storm');
});
test('an address and a query are the same thing, both ways', () => {
  const s = 'cat=food&v=1.22&v=1.21&tag=Food&notag=Cheat&by=A+B&side=client&q=x+y&min=5&source=available&textures=none,llm_tools&ui=none,llm_tools&code=none,majority_human&sexual=none&sort=new'; assert.equal(readQuery(new URLSearchParams(writeQuery(ask(s)))).toString(), ask(s).toString()); assert.deepEqual(readQuery(new URLSearchParams(writeQuery(ask(s)))), ask(s)); assert.equal(writeQuery(ask('noai=1')), '?noai=1'); assert.equal(writeQuery(ask('ai=any')), '?ai=any'); assert.equal(writeQuery(ask('code=none&code=majority_ai&side=-')), '?code=none,majority_ai&side=-'); assert.equal(writeQuery(emptyQuery()), '');
  const on = filtersOn(ask(s), (x) => x).map((x) => x.text); for (const x of ['No AI-generated textures, UI', 'Code: No AI, Majority human', 'Side: Client-side', 'Source: Available', 'Sexual content: None', 'Not Cheat']) assert.ok(on.includes(x), `${x} in ${on}`); assert.deepEqual(words('a "b c" -d tag:"E F" -by:g').tag, ['E F']);
});
test('lists to tick start as the preferences have them, and say what was changed', async () => {
  const prefs: Prefs = { ...NONE, hide: PLACE_RULES.filter((r) => r.place === 'textures').reduce((m, r) => m | r.bit, CODE_RULES[2]!.bit) }, b = site.browser();
  assert.deepEqual(settle(ask('code=none,majority_human,majority_ai&textures=none&side=client,server,both&status=current&source=closed'), prefs), ask('source=closed'), 'what the preferences say already is not a filter'); assert.equal(settle(ask('textures=none,generated,llm_tools'), prefs).textures?.length, 3);
  const says = (s: string) => filtersOn(ask(s), (x) => x).map((x) => x.text).join(' | '); const places = AI_PARTS.filter((k) => k !== 'code'), without = (m: string) => places.filter((k) => every(k).includes(m)).map((k) => `${k}=${every(k).filter((x) => x !== m).join()}`).join('&');
  assert.equal(says('noai=1'), 'No AI'); assert.equal(says('ai=any'), 'Any AI usage'); assert.equal(says(without('generated')), 'No AI-generated assets or text'); assert.equal(says(without('llm_tools')), 'No LLM with tools'); assert.equal(says('music=generated&side=-'), 'No LLM with tools: music | With AI: music | Side: Nothing'); assert.equal(says(without('generated').replace('&translations=none', '')), 'No AI-generated assets or text, except translations');
  for (const q of [without('generated'), 'textures=none&ui=none,llm_tools', 'music=generated', 'code=none&ui=none,generated,llm_tools', 'noai=1', 'ai=any']) { let left = ask(q); for (let i = 0; i < 6 && filtersOn(left, (x) => x).length; i++) left = filtersOn(left, (x) => x)[0]!.without; assert.deepEqual(left, emptyQuery(), `taking every filter off ${q}`); }
  // Every option is on the pages, once, and ticked as it should be.
  const page = async (p: string) => (await b.go(p)).text(), boxes = (t: string) => [...t.matchAll(/<input type="(?:checkbox)" name="(\w+)" value="(\w+)"[^>]*?( checked)? *>/g)].map((m) => [`${m[1]}=${m[2]}`, !!m[3]] as const);
  const all = new Map(boxes(await page('/search'))); for (const k of TICK_KEYS) for (const v of every(k)) assert.equal(all.get(`${k}=${v}`), !['sexual=sexual', 'sexual=kink', 'status=obsolete'].includes(`${k}=${v}`), `${k}=${v}`);
  const some = new Map(boxes(await page('/mods?textures=none&side=client'))); assert.deepEqual([some.get('textures=none'), some.get('textures=generated'), some.get('ui=generated'), some.get('side=client'), some.get('side=server')], [true, false, true, true, false]); assert.ok(AI_TICKS['textures' as AiPart]);
  // What the column has no field for is not lost when something else is changed there.
  const kept = await page('/mods?kind=mod,tool&licence=cc&cat=food&cat=world&min=5'); assert.match(kept, /type="hidden" name="kind" value="mod,tool"/); assert.match(kept, /type="hidden" name="licence" value="cc"/); assert.match(kept, /name="cat" value="world"[^>]*checked/); assert.match(kept, /<option value="5" selected>5\+</);
});
test('counts agree with lists', async () => {
  const l = await list(site.db, ask('q=lantern'), NONE), t = await tallies(site.s, l.where); assert.deepEqual(t.tags, [['Food', 1], ['QoL', 1]]); assert.equal(await count(site.db, ask(''), NONE), 3); const p = await list(site.db, ask(''), NONE, { limit: 2, offset: 2 }); assert.deepEqual([p.total, p.cards.length], [3, 1]); assert.equal((await list(site.db, ask(''), NONE, { limit: 2, offset: 50 })).total, 3);
});
test('the labels here are the labels in the database', async () => {
  const rows = await site.db.all("select bit, category, method, place from label_bits where category <> 'provider' order by bit"), here = [...CODE_RULES.map((r, i) => [r.bit, 'code', ['majority_human', 'majority_ai', 'entirely_ai'][i], '']), ...[...PLACE_RULES, CLOSED, ...SEXUAL_RULES, PROGRAMS].map((r) => [r.bit, null, null, null])]; assert.deepEqual(rows.map((r) => 1n << BigInt(r.bit)), here.map((r) => r[0]).sort((a: any, b: any) => (a < b ? -1 : 1)));
  assert.deepEqual((await site.db.all('select category, place from ai_questions order by 1, 2')).map((r) => `${r.category}:${r.place}`), QUESTIONS.map((q) => `${q.category}:${q.place}`).sort());
  // each answer, declared alone, turns into its own label, its own words and its own filter
  const release = (await site.db.one("select current_release from projects where slug = 'stew'"))!.current_release, { place, method } = { place: Object.fromEntries(rows.map((r) => [r.bit, r.place])), method: Object.fromEntries(rows.map((r) => [r.bit, r.method])) };
  for (const r of rows.filter((x) => x.place)) {
    await site.db.one("update ai_answers set methods = '{none}' where release_id = $1", [release]); await site.db.one('update ai_answers set methods = array[$4::text]::ai_method[] where release_id = $1 and category = $2 and place = $3', [release, r.category, r.place, r.method]); await site.db.one('select refresh_labels($1)', [ids.stew]);
    const labels = BigInt((await site.db.one('select labels from projects where project_id = $1', [ids.stew]))!.labels), rule = PLACE_RULES.find((x) => x.bit === labels)!; assert.ok(rule, `${r.category} ${place[r.bit]} ${method[r.bit]}`); assert.equal(rule.method, r.method); assert.equal(usesOf(labels).length, 1); assert.match(usesOf(labels)[0]!, r.method === 'generated' ? /^AI-generated: / : /^LLM with tools: /);
    const part = AI_PARTS.find((k) => k === rule.place)!, rest = every(part).filter((x) => x !== r.method).join(); assert.equal(await find(`${part}=${r.method}`), 'stew'); assert.equal(await find(`${part}=none`), 'lanterns storm'); assert.equal(await find(`${part}=${rest}`), 'lanterns storm', 'unticked is left out'); assert.equal(await find(`${part}=none,${r.method}`), 'lanterns stew storm');
    // the preferences, until the list is touched
    assert.equal(await find('', { hide: rule.bit }), 'lanterns storm'); assert.equal(await find(`${part}=${every(part).join()}`, { hide: rule.bit }), 'lanterns stew storm', 'ticking what the preferences hide shows it'); assert.equal(await find('ai=any', { hide: rule.bit }), 'lanterns stew storm');
  }
});
test('a tag names what was ticked, and nothing else', () => {
  const says = (...l: string[]) => usesOf(l.reduce((m, k) => m | [...CODE_RULES, ...PLACE_RULES].find((r) => r.key === k)!.bit, 0n)), made = (...l: string[]) => says(...l.map((x) => `${x}-generated`))[0];
  assert.equal(made('ui'), 'AI-generated: UI'); assert.equal(made('textures'), 'AI-generated: textures'); assert.equal(made('page_images', 'models', 'translations'), 'AI-generated: mod page images, 3D models, translations'); assert.equal(made('textures', 'ui', 'page_images'), 'AI-generated: textures, UI, mod page images');
  // One word for all of them, and only then.
  assert.equal(made('ui', 'in_game_text', 'page_text', 'translations'), 'AI-generated: UI, text'); assert.equal(made('in_game_text', 'page_text', 'music'), 'AI-generated: in-game text, mod page text, music'); assert.equal(made('music', 'sound_effects'), 'AI-generated: audio');
  assert.deepEqual(says('code_full', 'ui-llm_tools', 'music-generated', 'sound_effects-llm_tools'), ['Code: Entirely AI', 'AI-generated: music', 'LLM with tools: UI, sound effects']); assert.deepEqual(says(), []);
});
test('every page answers, for a guest and in a grid', async () => {
  const b = site.browser(); for (const view of ['list', 'grid']) { await b.go('/preferences/set', { form: { view, next: '/' } }); for (const p of ['/', '/mods', '/mods?sort=trending', '/mods?sort=new', '/mods?sort=updated', '/mods?sort=rate&min=400&max=12000&updated=200', '/categories/food', '/categories/food-cooking', '/search', '/search?tag=Food&by=x', '/compare', '/compare?m=stew&m=storm', '/mods?q=lantern&items', '/mods?page=2', '/mods?q=lanturns', '/mods/stew', '/mods/stew/changelog', '/mods/stew/versions', '/mods/stew/comments', '/mods/stew/ai', '/account/preferences', '/sign-in', '/users/author1', '/policies', '/policies/privacy', '/policies/terms', '/policies/content', '/policies/copyright', '/policies/cookies', '/policies/ai']) { const r = await b.go(p); assert.equal(r.status, 200, p); const t = await r.text(); assert.doesNotMatch(t, /\[object |undefined|NaN|>null<|aria-(pressed|current|expanded)=""/, p); } }
  for (const p of ['/nope', '/mods/nope', '/mods/stew/nope', '/categories/nope', '/users/nope']) { const r = await b.go(p, { headers: { accept: 'text/html' } }); assert.equal(r.status, 404); assert.match(await r.text(), /<h1/); }
});
test('a list is named after its order, and the main page leads to each of them', async () => {
  const b = site.browser(), text = async (u: string) => (await b.go(u)).text(), name = async (u: string) => /<title>([^<]*) – vsmods<\/title>/.exec(await text(u))?.[1], home = await text('/'), to = async (u: string) => { const r = await b.go(u); assert.equal(r.status, 301); return r.headers.get('location'); };
  for (const x of ['/mods', '/mods?sort=trending', '/mods?sort=new', '/mods?sort=updated', '/categories/packs', '#categories']) assert.ok(/<nav class="places"[\s\S]*?<\/nav>/.exec(home)![0].includes(`href="${x}"`), x); assert.match(home, /<h2><a href="\/mods\?sort=trending">Trending<\/a><\/h2>/);
  assert.equal(await name('/mods'), 'All mods'); assert.equal(await name('/mods?sort=updated'), 'Recently updated'); assert.equal(await name('/mods?sort=comments'), 'Most comments'); assert.equal(await name('/mods?q=stew'), 'stew'); const updated = await text('/mods?sort=updated'); assert.match(updated, /<h1 class="said">Recently updated<\/h1>/); assert.match(updated, /<a href="\/mods\?sort=updated" aria-current="page">/);
  assert.match(await text('/categories/food-cooking'), /<div class="crumb at"><a href="\/mods">All mods<\/a> \/ <a href="\/categories\/food">[^<]+<\/a> \/ <h1>/);
  // The addresses from before keep what was asked with them.
  assert.equal(await to('/popular'), '/mods'); assert.equal(await to('/updated'), '/mods?sort=updated'); assert.equal(await to('/updated?sort=comments&tag=Food'), '/mods?sort=comments&tag=Food'); assert.equal(await to('/follow-rate?v=1.22'), '/mods?sort=rate&min=400&max=12000&updated=200&v=1.22');
});
test('a link to a page shows its name, what it is and a picture elsewhere', async () => {
  const b = site.browser(), text = async (u: string) => (await b.go(u)).text(), tag = (t: string, k: string) => new RegExp(`<meta (?:property|name)="${k}" content="([^"]*)">`).exec(t)?.[1], picture = (p: number, w: number, h: number) => site.db.one("insert into project_images (project_id, object_key, role, width, height) values ($1, $2, 'card', $3, $4)", [p, `look${w}.png`, w, h]);
  const { project, owner } = await addMod(site, 'looked-at', { name: 'Looked "at"' }); await site.db.one("update projects set summary = 'Adds a lamp' where project_id = $1", [project]); await picture(project, 1200, 675); const who = (await site.db.one('select handle::text from users where user_id = $1', [owner]))!.handle;
  const t = await text('/mods/looked-at'); assert.equal(tag(t, 'og:title'), 'Looked &quot;at&quot;'); assert.equal(tag(t, 'og:description'), `Adds a lamp. By ${who}. For 1.22.`); assert.equal(tag(t, 'description'), tag(t, 'og:description')); assert.equal(tag(t, 'og:image'), `${site.s.config.origin}/images/look1200.png`); assert.equal(tag(t, 'twitter:card'), 'summary_large_image'); assert.equal(tag(t, 'og:url'), `${site.s.config.origin}/mods/looked-at`);
  assert.match(await text('/mods/looked-at/versions'), new RegExp(`<link rel="canonical" href="${site.s.config.origin}/mods/looked-at">`));
  await site.db.one('delete from project_images where project_id = $1', [project]); await picture(project, 480, 480); assert.equal(tag(await text('/mods/looked-at'), 'twitter:card'), 'summary'); assert.match(tag(await text('/mods?sort=new'), 'og:title')!, /^Newest$/); assert.match(tag(await text('/categories/food'), 'og:description')!, /for Vintage Story: Food/); assert.equal(tag(await text('/'), 'og:title'), 'vsmods');
  // What a guest is not shown, a link to it does not show either.
  await site.db.one("update releases set sexual_content = '{kink}' where project_id = $1", [project]); await site.db.one('select refresh_labels($1)', [project]); const hidden = await text('/mods/looked-at'); assert.doesNotMatch(hidden, /Adds a lamp|look480/); assert.equal(tag(hidden, 'og:title'), 'Looked &quot;at&quot;'); assert.ok(tag(hidden, 'og:description'));
  await site.db.one("update projects set status = 'private' where project_id = $1", [project]); assert.equal(tag(await text('/mods/looked-at'), 'og:title'), undefined);
});
test('names and words from people cannot become markup', async () => {
  const evil = `"><img src=x onerror=alert(1)><script>alert(1)</script>'`; await addMod(site, 'evil', { name: `E ${evil}`.slice(0, 80), body: `</script><script>alert(1)</script><!--` }); await site.db.one("update projects set summary = $1, tags = '{Food}', obsolete_note = $1 where slug = 'evil'", [evil]); await site.db.one("update users set display_name = $1, bio = $1 where user_id = (select owner_id from projects where slug = 'evil')", [evil]);
  const b = site.browser(), handle = (await site.db.one("select handle::text from users join projects on owner_id = user_id where slug = 'evil'"))!.handle; for (const p of ['/mods', '/', '/mods/evil', `/users/${handle}`, `/mods?q=${encodeURIComponent(evil)}`, `/search?q=${encodeURIComponent(evil)}&by=${encodeURIComponent(evil)}`, '/compare?m=evil&m=stew']) { const t = await (await b.go(p)).text(); assert.doesNotMatch(t, /<img src=x|<script>alert/, p); }
});

test('the theme follows the system until somebody chooses, and the menu starts closed', async () => {
  const c = site.browser(), page = async () => (await c.go('/account/preferences')).text();
  const first = await page(); assert.match(first, /<html lang="en-GB" *>/); assert.match(first, /content="light dark"/); assert.match(first, /<body class="shut">/); assert.match(first, /id="menu"[^>]*aria-expanded="false"/);
  await c.go('/preferences/set', { form: { theme: 'dark', next: '/' } }); const dark = await page(); assert.match(dark, /<html lang="en-GB" data-theme="dark">/); assert.match(dark, /<option value="dark" selected>/);
  await c.go('/preferences/set', { form: { theme: 'nonsense', next: '/' } }); assert.match(await page(), /<html lang="en-GB" *>/);
});
test('the logo is on every page, and its files are the same drawing', async () => {
  const home = await (await site.browser().go('/')).text(); assert.match(home, /<a class="mark" href="\/" aria-label="vsmods"><svg /); assert.match(home, /<button id="menu"[^>]* aria-label="Menu"[^>]*><svg /); assert.match(home, /href="\/account\/import" title="Import mods" aria-label="Import mods"><svg /); assert.match(home, /title="Sign in" aria-label="Sign in" href="\/sign-in[^"]*"><svg /);
  for (const [name, svg] of Object.entries(files())) assert.equal(await readFile(new URL(`../public/${name}`, import.meta.url), 'utf8'), `${svg}\n`, `${name}: run node tools/logo.ts`);
});
test('every grey in the style sheet is neutral, and colours are named once', async () => {
  const css = await readFile(new URL('../public/site.css', import.meta.url), 'utf8');
  for (const [, hex] of css.matchAll(/#([\da-f]{6}|[\da-f]{3})\b(?=[;,)} ])/gi)) { const l = hex!.length === 3 ? [...hex!].map((x) => parseInt(x + x, 16)) : hex!.match(/../g)!.map((x) => parseInt(x, 16)), d = Math.max(...l) - Math.min(...l); assert.ok(d === 0 || d > 60, `#${hex} is a tinted grey`); }
  assert.equal(css.split('background:var(--y)').length, 2, 'yellow backgrounds belong in the one rule at the end, which also sets the colour of what is on them');
});
