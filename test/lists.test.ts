import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { after, before, test } from 'node:test';
import { AI_PARTS, CLOSED, CODE_RULES, FILTERS, PLACE_RULES, QUESTIONS, SEXUAL_RULES, usesOf } from '../src/catalogue/ai.ts';
import { count, list, tallies } from '../src/catalogue/list.ts';
import { emptyQuery, filtersOn, readQuery, SORTS, words, writeQuery } from '../src/catalogue/query.ts';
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
  for (const [q, want] of [['v=1.22', 'lanterns stew'], ['v=1.21&v=1.22', 'lanterns stew storm'], ['v=1.21&v=1.22&allv=1', 'stew'], ['cat=food', 'stew'], ['cat=food-cooking', 'stew'], ['cat=food&cat=world', 'stew storm'], ['tag=Food&tag=QoL', 'lanterns'], ['tag=Food&tag=QoL&any=1', 'lanterns stew storm'], ['tag=Nope', ''], ['notag=Food', 'storm'], ['side=client', 'lanterns'], ['side=client&side=server', 'lanterns storm'], ['min=100', 'lanterns stew'], ['max=100', 'storm'], ['followers=50', 'lanterns'], ['source=closed', 'storm'], ['licence=reserved', 'storm'], ['licence=permissive', 'lanterns stew'], ['obsolete=only', 'oldest'], ['obsolete=1', 'lanterns oldest stew storm'], ['obsolete=1&before=2020-05-05', 'oldest'], ['obsolete=1&before=2020-05-04', ''], ['obsolete=1&stale=365', 'oldest'], ['updated=7', 'lanterns stew storm'], ['image=1', ''], ['noai=1', 'lanterns stew storm'], ['code=entirely_ai', ''], ['kind=tool', ''], ['kind=nonsense', 'lanterns stew storm'], ['min=1e9;', 'lanterns stew storm']] as const) assert.equal(await find(q), want, q);
});
test('preferences hide; asking by name shows', async () => {
  const author = (await site.db.one("select owner_id from projects where slug = 'storm'"))!.owner_id as number, name = (await site.db.one('select handle::text from users where user_id = $1', [author]))!.handle;
  assert.equal(await find('', { line: '1.22' }), 'lanterns stew'); assert.equal(await find('v=any', { line: '1.22' }), 'lanterns stew storm'); assert.equal(await find('', { hide: CLOSED.bit }), 'lanterns stew'); assert.equal(await find('all=1', { hide: CLOSED.bit }), 'lanterns oldest stew storm');
  assert.equal(await find('', { authors: [author] }), 'lanterns stew'); assert.equal(await find(`by=${name}`, { authors: [author] }), 'storm'); assert.equal(await find('', { tags: ['Food'] }), 'storm'); assert.equal(await find('tag=Food', { tags: ['Food'] }), 'lanterns stew'); assert.equal(await find('', { hideObsolete: false }), 'lanterns oldest stew storm');
});
test('an address and a query are the same thing, both ways', () => {
  const s = 'cat=food&v=1.22&v=1.21&tag=Food&notag=Cheat&by=A+B&side=client&q=x+y&min=5&source=public&images=llm_tools&sexual=none&sort=new'; assert.equal(readQuery(new URLSearchParams(writeQuery(ask(s)))).toString(), ask(s).toString()); assert.deepEqual(readQuery(new URLSearchParams(writeQuery(ask(s)))), ask(s)); assert.equal(writeQuery(ask('noai=1')), '?noai=1'); assert.equal(writeQuery(emptyQuery()), '');
  const on = filtersOn(ask(s), (x) => x).map((x) => x.text); assert.ok(on.includes('Images: LLM with tools') && on.includes('Sexual content: None') && on.includes('Not Cheat')); assert.deepEqual(words('a "b c" -d tag:"E F" -by:g').tag, ['E F']);
});
test('counts agree with lists', async () => {
  const l = await list(site.db, ask('q=lantern'), NONE), t = await tallies(site.db, l.where); assert.deepEqual(t.tags, [['Food', 1], ['QoL', 1]]); assert.equal(await count(site.db, ask(''), NONE), 3); const p = await list(site.db, ask(''), NONE, { limit: 2, offset: 2 }); assert.deepEqual([p.total, p.cards.length], [3, 1]); assert.equal((await list(site.db, ask(''), NONE, { limit: 2, offset: 50 })).total, 3);
});
test('the labels here are the labels in the database', async () => {
  const rows = await site.db.all("select bit, category, method, place from label_bits where category <> 'provider' order by bit"), here = [...CODE_RULES.map((r, i) => [r.bit, 'code', ['majority_human', 'majority_ai', 'entirely_ai'][i], '']), ...[...PLACE_RULES, CLOSED, ...SEXUAL_RULES].map((r) => [r.bit, null, null, null])]; assert.deepEqual(rows.map((r) => 1n << BigInt(r.bit)), here.map((r) => r[0]).sort((a: any, b: any) => (a < b ? -1 : 1)));
  assert.deepEqual((await site.db.all('select category, place from ai_questions order by 1, 2')).map((r) => `${r.category}:${r.place}`), QUESTIONS.map((q) => `${q.category}:${q.place}`).sort());
  // each answer, declared alone, turns into its own label, its own words and its own filter
  const release = (await site.db.one("select current_release from projects where slug = 'stew'"))!.current_release, { place, method } = { place: Object.fromEntries(rows.map((r) => [r.bit, r.place])), method: Object.fromEntries(rows.map((r) => [r.bit, r.method])) };
  for (const r of rows.filter((x) => x.place)) {
    await site.db.one("update ai_answers set methods = '{none}' where release_id = $1", [release]); await site.db.one('update ai_answers set methods = array[$4::text]::ai_method[] where release_id = $1 and category = $2 and place = $3', [release, r.category, r.place, r.method]); await site.db.one('select refresh_labels($1)', [ids.stew]);
    const labels = BigInt((await site.db.one('select labels from projects where project_id = $1', [ids.stew]))!.labels), rule = PLACE_RULES.find((x) => x.bit === labels)!; assert.ok(rule, `${r.category} ${place[r.bit]} ${method[r.bit]}`); assert.equal(rule.method, r.method); assert.equal(usesOf(labels).length, 1); assert.match(usesOf(labels)[0]!, r.method === 'generated' ? /^AI-generated: / : /^LLM with tools: /);
    const part = AI_PARTS.find((k) => k === rule.group)!; assert.equal(await find(`${part}=${r.method}`), 'stew'); assert.equal(await find(`${part}=none`), 'lanterns storm'); assert.ok(FILTERS[part]);
  }
});
test('every page answers, for a guest and in a grid', async () => {
  const b = site.browser(); for (const view of ['list', 'grid']) { await b.go('/preferences/set', { form: { view, next: '/' } }); for (const p of ['/', '/mods', '/popular', '/trending', '/new', '/updated', '/follow-rate', '/categories/food', '/categories/food-cooking', '/search', '/search?tag=Food&by=x', '/compare', '/compare?m=stew&m=storm', '/mods?q=lantern&items', '/mods?page=2', '/mods?q=lanturns', '/mods/stew', '/mods/stew/changelog', '/mods/stew/versions', '/mods/stew/comments', '/mods/stew/ai', '/account/preferences', '/sign-in', '/users/author1', '/policies', '/policies/privacy', '/policies/terms', '/policies/content', '/policies/copyright', '/policies/cookies', '/policies/ai']) { const r = await b.go(p); assert.equal(r.status, 200, p); const t = await r.text(); assert.doesNotMatch(t, /\[object |undefined|NaN|>null<|aria-(pressed|current|expanded)=""/, p); } }
  for (const p of ['/nope', '/mods/nope', '/mods/stew/nope', '/categories/nope', '/users/nope']) { const r = await b.go(p, { headers: { accept: 'text/html' } }); assert.equal(r.status, 404); assert.match(await r.text(), /<h1/); }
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
  const home = await (await site.browser().go('/')).text(); assert.match(home, /<a class="mark" href="\/" aria-label="vsmods"><svg /); assert.match(home, /<button id="menu"[^>]* aria-label="Menu"[^>]*><svg /); assert.match(home, /href="\/account\/upload" title="Upload mod" aria-label="Upload mod"><svg /); assert.match(home, /title="Sign in" aria-label="Sign in" href="\/sign-in[^"]*"><svg /);
  for (const [name, svg] of Object.entries(files())) assert.equal(await readFile(new URL(`../public/${name}`, import.meta.url), 'utf8'), `${svg}\n`, `${name}: run node tools/logo.ts`);
});
test('every grey in the style sheet is neutral, and colours are named once', async () => {
  const css = await readFile(new URL('../public/site.css', import.meta.url), 'utf8');
  for (const [, hex] of css.matchAll(/#([\da-f]{6}|[\da-f]{3})\b(?=[;,)} ])/gi)) { const l = hex!.length === 3 ? [...hex!].map((x) => parseInt(x + x, 16)) : hex!.match(/../g)!.map((x) => parseInt(x, 16)), d = Math.max(...l) - Math.min(...l); assert.ok(d === 0 || d > 60, `#${hex} is a tinted grey`); }
  assert.equal(css.split('background:var(--y)').length, 2, 'yellow backgrounds belong in the one rule at the end, which also sets the colour of what is on them');
});
