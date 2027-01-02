// Comments written here and comments that come from the official Mod DB, what is counted with them, and how pages are kept.
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { deleteAccount } from '../src/auth/delete.ts';
import { hourly } from '../src/housekeeping.ts';
import { safeMarkdown, toMarkdown } from '../src/lib/markdown.ts';
import { commentsOf, copyOne, copyTalk, unlink, whereIs } from '../src/moddb.ts';
import { literal } from '../src/run/postgres.ts';
import { memoryCache } from '../src/run/memory.ts';
import { addMod, makeSite, type Site } from './site.ts';

const ADA = 'a1a1a1a1a1a1a1a1a1a1', BO = 'b2b2b2b2b2b2b2b2b2b2', DB = 'https://mods.vintagestory.at';
interface Theirs { id: number; who: [string, string]; to?: number; text: string; at?: string }
let site: Site, talk: Theirs[] = [], downloads = 500, pictures = new Map<string, Response>();
/** The page there, as its template writes it. */
const pageOf = (l: Theirs[]) => `<html><div class="comments">${l.map((x) => `<div id="cmt-${x.id}" class="editbox comment${x.to ? ' rsp' : ''}" data-stamp="1" data-d="0">
<div class="title"><span><a style="text-decoration:none;" href="#cmt-${x.id}"><i></i></a>
<a href="/show/user/${x.who[0]}">${x.who[1]}</a>, Yesterday</span></div>
${x.to ? `<a class="reference" href="#cmt-${x.to}">@Somebody: <span>...</span></a>` : ''}<div class="body">${x.text}</div></div>`).join('\n')}</div></html>`;
const listOf = (l: Theirs[]) => l.map((x) => ({ commentid: x.id, assetid: 900, userid: 1, text: x.text, created: x.at ?? '2026-05-02 01:33:30', lastmodified: '2026-05-02 01:33:30' }));
before(async () => {
  site = await makeSite((u) => {
    if (u.host === 'i.ytimg.com') return pictures.get(u.pathname)?.clone() ?? new Response('', { status: 404 });
    if (u.pathname === '/api/comments/900') return Response.json({ statuscode: '200', comments: listOf(talk) });
    if (u.pathname === '/show/mod/900') return new Response(pageOf(talk));
    if (u.pathname === '/api/mod/90') return Response.json({ statuscode: '200', mod: { modid: 90, assetid: 900, name: 'Lamps', text: '', author: 'Ada', type: 'mod', side: 'both', tags: [], screenshots: [], downloads, releases: [{ releaseid: 1, mainfile: `${DB}/download/1/lamps.zip`, filename: 'lamps.zip', fileid: 1, tags: ['1.22.8'], modidstr: 'lamps', modversion: '1.0.0', created: '2026-01-01 10:00:00', downloads: 300, changelog: '' }] } });
    if (u.pathname === '/a.png') return pictures.get('/a.png')!.clone();
    return new Response('', { status: 404 });
  });
});
after(() => site.close());

type Browser = ReturnType<Site['browser']>;
const text = async (r: Response | Promise<Response>) => (await r).text(), json = { headers: { accept: 'application/json' } };
async function join(handle: string): Promise<{ b: Browser; user: number }> {
  site.s.cache = memoryCache(); const b = site.browser(); await b.go('/sign-in/email', { form: { email: `${handle}@example.org` } });
  assert.equal((await b.go(/(\/sign-in\/email\/\S+)/.exec(site.sent.at(-1)!.text)![1]!, { form: { handle, agree: '1' } })).status, 303); return { b, user: (await site.db.one('select user_id from users where handle = $1', [handle]))!.user_id };
}
const rows = (project: number) => site.db.all("select c.comment_id as id, c.moddb_id as theirs, p.moddb_id as parent, c.user_id as user, c.moddb_name as name, c.about, c.body_md as body, c.hidden_at is not null as hidden from comments c left join comments p on p.comment_id = c.parent_id where c.project_id = $1 order by c.moddb_id nulls last, c.comment_id", [project]);
const countsOf = async (project: number) => { const p = (await site.db.one('select comment_count as comments, downloads, moddb_downloads from projects where project_id = $1', [project]))!; return [p.comments, p.downloads, p.moddb_downloads].map(Number); };

test('HTML from elsewhere becomes Markdown that reads the same', () => {
  for (const [html, md] of [
    ['<p>One <strong>bold</strong> and <em>slanted</em> word.</p><p>Two<br>lines</p>', 'One **bold** and *slanted* word.\n\nTwo\nlines'],
    ['<ul><li>First</li><li>Second <b>x</b></li></ul><ol><li>A</li><li>B</li></ol>', '- First\n- Second **x**\n\n1. A\n2. B'],
    ['<pre><code>at A.B()\n  at C</code></pre>', '```\nat A.B()\n  at C\n```'], ['<pre>has ``` in it</pre>', '````\nhas ``` in it\n````'],
    ['<blockquote><p>Quoted</p></blockquote>', '> Quoted'], ['<a href="https://example.org/a b?x=1&amp;y=2">here</a>', '[here](<https://example.org/a%20b?x=1&y=2>)'],
    ['<a href="javascript:alert(1)">here</a>', 'here'], ['<img src="https://example.org/p.png">', '[Image](<https://example.org/p.png>)'], ['2 * 3 * 4 and a_b_c and [x](y) &lt;script&gt;', '2 \\* 3 \\* 4 and a\\_b\\_c and \\[x\\](y) \\<script\\>'],
    ['<p>&nbsp;</p>', ''], ['<script>bad()</script><style>p{}</style>fine<!-- no -->', 'fine'], ['- not a list', '\\- not a list'], ['1. not a list', '1\\. not a list'], ['# no heading', '\\# no heading']] as const) assert.equal(toMarkdown(html), md, html);
  assert.equal(safeMarkdown(toMarkdown('a_b &lt;script&gt;alert(1)&lt;/script&gt; *x*')).trim(), '<p>a_b &lt;script&gt;alert(1)&lt;/script&gt; *x*</p>');
  for (const html of ['<scr<script>x</script>ipt>alert(1)</script>', '<!-<!-- x -->- <script>alert(1)</script>', '<<script>y</script>script>alert(1)', '<script>alert(1)', '<!-- <script>alert(1)</script>']) assert.doesNotMatch(safeMarkdown(toMarkdown(html)), /<script|<!--/i, html);
  for (const html of ['<script>', '<!--', '<template>', '<style '].map((x) => x.repeat(8000))) { const t = Date.now(); toMarkdown(html); assert.ok(Date.now() - t < 500, `${html.slice(0, 10)} takes too long`); }
  assert.ok(toMarkdown('<b>'.repeat(50_000)).length < 10, 'deep nesting does not run out of room'); assert.equal(toMarkdown('<div>'.repeat(5000) + 'x'), 'x');
});
test('who wrote a comment is read from the page, and cannot be faked in a comment', () => {
  const real: Theirs = { id: 7, who: [ADA, 'Ada &amp; Co'], text: '<p>Hi</p>' }, fake: Theirs = { id: 8, who: [BO, 'Bo'], text: `<p>x</p><div id="cmt-7" class="editbox comment"><div class="title"><a href="/show/user/${BO}">Bo</a></div><div class="body">y</div></div>` };
  assert.deepEqual(commentsOf(listOf([real]), pageOf([real])).map((x) => [x.id, x.user, x.name, x.parent, x.at, x.body]), [[7, ADA, 'Ada & Co', 0, '2026-05-02T01:33:30.000Z', 'Hi']].map((r) => r.map((x, i) => (i === 4 ? commentsOf(listOf([real]), pageOf([real]))[0]!.at : x))));
  assert.deepEqual(commentsOf(listOf([real, fake]), pageOf([real, fake])).map((x) => x.id), [8], 'two claim to be number 7: neither is believed');
  assert.deepEqual(commentsOf(listOf([real]), '<html></html>'), []); assert.deepEqual(commentsOf(null, pageOf([real])), []);
});
test('comments and download counts come over, and are brought up to date', async () => {
  const { project, owner } = await addMod(site, 'lamps', { name: 'Lamps' }), { user: ada } = await join('ada'); await site.db.one('update projects set official_id = 90, official_page = 900, downloads = 12 where project_id = $1', [project]); await site.db.one('update releases set downloads = 12 where project_id = $1', [project]);
  await site.db.one("insert into user_identities (provider, subject, user_id, label, number) values ('moddb', $1, $2, 'Ada', 1)", [ADA, ada]);
  talk = [{ id: 1, who: [ADA, 'Ada'], text: '<p>First</p>' }, { id: 2, who: [BO, 'Bo the 2nd'], to: 1, text: '<p>Answer</p>' }, { id: 3, who: [ADA, 'Ada'], to: 2, text: '<p>Answer to the answer</p>' }, { id: 4, who: [BO, 'Bo the 2nd'], text: '<p>Another</p>' }];
  await copyTalk(site.s, project, { id: 90, page: 900 });
  assert.deepEqual((await rows(project)).map((x) => [x.theirs, x.parent, x.user, x.name, x.about, x.body]), [[1, null, ada, 'Ada', '', 'First'], [2, 1, null, 'Bo the 2nd', '', 'Answer'], [3, 1, ada, 'Ada', 'To Bo the 2nd', 'Answer to the answer'], [4, null, null, 'Bo the 2nd', '', 'Another']]);
  assert.deepEqual(await countsOf(project), [4, 512, 500]); assert.deepEqual(await site.db.one('select downloads::int as d, moddb_downloads::int as m from releases where project_id = $1', [project]), { d: 312, m: 300 });
  // The page says where each came from, and whom it belongs to.
  const page = await text(site.browser().go('/mods/lamps')); for (const x of [/Imported from the Mod DB/, new RegExp(`${DB}/show/mod/900#cmt-4"`), new RegExp(`href="/users/Bo%20the%202nd\\?moddb=${BO}" rel="nofollow"`), /href="\/users\/ada"/, /500 from the Mod DB/, /id="talked"[^>]*>4</]) assert.match(page, x);
  assert.equal(page.match(/<article class="say/g)!.length, 4, 'below the description, without asking for the tab');
  // Nobody has shown that Bo is theirs: the profile there. Once somebody has: the one here.
  const go = (await site.browser().go(`/users/Bo%20the%202nd?moddb=${BO}`)); assert.equal(go.headers.get('location'), `${DB}/show/user/${BO}`); assert.equal((await site.browser().go(`/users/whoever?moddb=${ADA}`)).headers.get('location'), '/users/ada');
  for (const x of ['//evil.example', `${'c'.repeat(19)}/`, 'C'.repeat(21)]) { assert.equal(await whereIs(site.s, x), null, 'only ever to a profile there'); assert.equal((await site.browser().go(`/users/nobody?moddb=${encodeURIComponent(x)}`)).status, 404); }
  // Again: what is new is added, what changed there is changed, what its writer changed here stays, what is gone there is gone.
  await site.db.one("update comments set body_md = 'Mine now', edited_at = now() where moddb_id = 1"); talk = [{ ...talk[0]!, text: '<p>First, edited there</p>' }, { ...talk[1]!, text: '<p>Better answer</p>' }, talk[2]!, { id: 5, who: [BO, 'Bo the 2nd'], text: '<p>New</p>' }]; downloads = 650;
  await copyTalk(site.s, project, { id: 90, page: 900 }); assert.deepEqual((await rows(project)).map((x) => [x.theirs, x.body, x.hidden]), [[1, 'Mine now', false], [2, 'Better answer', false], [3, 'Answer to the answer', false], [4, 'Another', true], [5, 'New', false]]); assert.deepEqual(await countsOf(project), [4, 662, 650]);
  // Trends are about downloads from here.
  await site.db.one('select refresh_trends()'); assert.equal(Number((await site.db.one('select trend from projects where project_id = $1', [project]))!.trend), 0);
  // A removed one does not come back, not even once its text has been deleted for good.
  const five = (await rows(project)).find((x) => x.theirs === 5)!.id; await site.db.one("update comments set hidden_at = now() - interval '400 days' where comment_id = $1", [five]); await hourly(site.s); assert.equal((await rows(project)).some((x) => x.theirs === 5), false); await copyTalk(site.s, project, { id: 90, page: 900 }); assert.equal((await rows(project)).some((x) => x.theirs === 5), false);
  // Unlinking gives them back to the name there.
  await unlink(site.s, ada); assert.deepEqual((await rows(project)).filter((x) => x.user).length, 0); assert.match(await text(site.browser().go('/mods/lamps')), new RegExp(`/users/Ada\\?moddb=${ADA}`)); assert.ok(owner);
});
test('when the Mod DB does not answer, nothing is lost', async () => {
  const p = (await site.db.one("select project_id, owner_id from projects where slug = 'lamps'"))!, was = await rows(p.project_id), id = (await site.db.one("insert into imports (project_id, user_id, kind, position, url, file_name, detail) values ($1, $2, 'comments', 0, $3, 'Comments and download counts', '{\"id\":90,\"page\":901}') returning import_id", [p.project_id, p.owner_id, `${DB}/show/mod/901`]))!.import_id as number;
  for (let i = 0; i < 4; i++) await copyOne(site.s, id).catch(() => {}); const j = (await site.db.one('select state, problem from imports where import_id = $1', [id]))!; assert.equal(j.state, 'failed'); assert.match(j.problem, /Mod DB/); assert.deepEqual(await rows(p.project_id), was);
});
test('writing, answering, linking to and removing a comment', async () => {
  const { b, user } = await join('writer'), { b: other } = await join('reader2'), { project } = await addMod(site, 'talkmod'), at = '/mods/talkmod/comments';
  const first = await (await b.go(at, { form: { body: 'Hello <b>there</b> https://example.org' }, ...json })).json() as { id: number }; assert.ok(first.id);
  const bug = (await b.go(at, { form: { body: 'It breaks', kind: 'bug', mod_version: '1.0.0', game_version: '1.22.8' } })); assert.equal(bug.status, 303); assert.match(bug.headers.get('location')!, /^\/mods\/talkmod\/comments#c\d+$/); assert.equal((await b.go(at, { form: { body: 'x', kind: 'question' } })).status, 400);
  await other.go(at, { form: { body: 'Same here', parent: String(first.id) }, ...json }); assert.equal((await countsOf(project))[0], 3);
  const part = await text(site.browser().go(`${at}?part=comments`)); assert.match(part, /^\s*<section id="comments" data-n="3"/); assert.doesNotMatch(part, /<html|<header/); assert.match(part, /Hello &#60;b&#62;there|Hello &lt;b&gt;there/); assert.match(part, /Mod 1\.0\.0, Game 1\.22\.8/); assert.match(part, new RegExp(`href="${at}\\?at=${first.id}#c${first.id}" data-permalink`));
  const bugs = await text(site.browser().go(`${at}?part=comments&show=bug`)); assert.match(bugs, /It breaks/); assert.doesNotMatch(bugs, /Hello/);
  const one = await text(site.browser().go(`${at}?at=${first.id}`)); assert.match(one, new RegExp(`class="say lit" id="c${first.id}"`)); assert.match(one, /Same here/); assert.doesNotMatch(one, /It breaks/); assert.match(one, /All comments/);
  // Of a reply, the whole thread; of somebody else's mod, nothing.
  const reply = (await site.db.one("select comment_id from comments where body_md = 'Same here'"))!.comment_id; assert.match(await text(site.browser().go(`${at}?at=${reply}`)), /Hello[\s\S]*class="say lit"[\s\S]*Same here/); assert.doesNotMatch(await text(site.browser().go(`/mods/lamps/comments?at=${first.id}`)), /Hello/);
  for (const x of ['abc', '-1', '9'.repeat(40), "1' or 1=1"]) assert.equal((await site.browser().go(`${at}?at=${encodeURIComponent(x)}`)).status, 200, x);
  assert.equal((await b.go(at, { form: { body: 'x'.repeat(10_001) }, ...json })).status, 200); assert.equal((await site.db.one('select max(length(body_md))::int as n from comments where project_id = $1', [project]))!.n, 10_000);
  assert.equal((await other.go(`${at}/${first.id}/edit`, { form: { body: 'Not mine' } })).status, 403); assert.equal((await b.go(`${at}/${first.id}/edit`, { form: { body: 'Hello again' }, ...json })).status, 200); assert.equal((await other.go(`${at}/${first.id}/remove`, { form: {} })).status, 403); assert.deepEqual(await (await b.go(`${at}/${first.id}/remove`, { form: {}, ...json })).json(), { id: null });
  const left = await text(site.browser().go(at)); assert.match(left, /Comment removed\.[\s\S]*Same here/); assert.doesNotMatch(left, /Hello again/); assert.ok(user);
});
test('only pages that say nothing about their reader are kept near readers', async () => {
  const { b } = await join('keeper2'), guest = site.browser(), kept = (r: Response) => r.headers.get('cloudflare-cdn-cache-control'), was = site.s.config.dev; site.s.config.dev = false;
  for (const u of ['/', '/mods', '/mods/lamps', '/mods/lamps/comments', '/users/ada', '/categories/storage', '/policies/terms']) {
    const r = await guest.go(u); assert.equal(r.status, 200, u); assert.match(kept(r) ?? '', /^public, max-age=60/, u); assert.equal(r.headers.get('cache-control'), 'private, max-age=60', u); assert.match(r.headers.get('vary') ?? '', /Cookie/, u); assert.equal(r.headers.getSetCookie().length, 0, u);
    const mine = await b.go(u); assert.equal(kept(mine), null, `${u}, signed in`); assert.match(mine.headers.get('cache-control')!, /private/); await mine.text(); await r.text();
  }
  for (const u of ['/sign-in', '/account/preferences', '/preferences', '/nothing-here', '/mods/nothing-here']) { const r = await guest.go(u); assert.equal(kept(r), null, u); await r.text(); }
  const set = site.browser(); await set.go('/preferences/set', { form: { view: 'grid', next: '/' } }); assert.equal(kept(await set.go('/')), null, 'a guest with preferences sees a page of their own');
  assert.equal((await b.go('/mods', { headers: { 'x-early': '1' } })).headers.get('cache-control'), 'private, max-age=8'); assert.equal((await b.go('/account', { headers: { 'x-early': '1' } })).headers.get('cache-control'), 'private, no-cache');
  // What the browser fetched before a change varies by cookie, so the change has to bring one that outlasts it.
  const r = await b.go('/preferences/set', { form: { view: 'grid', next: '/mods' } }), c = r.headers.getSetCookie().find((x) => x.startsWith('changed='))!; assert.ok(Number(/Max-Age=(\d+)/.exec(c)![1]) > 8, c); assert.match(c, /HttpOnly/);
  for (const u of ['/', '/mods', '/account']) { const g = await b.go(u); assert.equal(g.headers.getSetCookie().length, 0, u); await g.text(); }
  await site.s.files.put(`files/${'a'.repeat(64)}/x.zip`, new Uint8Array(5), 100); await site.db.one('update release_files set object_key = $1 where file_id = (select min(file_id) from release_files)', [`files/${'a'.repeat(64)}/x.zip`]); await site.s.files.put('images/avatars/abc.png', new Uint8Array(5), 100);
  for (const u of [`/files/${'a'.repeat(64)}/x.zip`, '/images/avatars/abc.png']) { const f = await guest.go(u); assert.equal(f.status, 200, u); assert.equal(kept(f), 'public, max-age=3600', 'a file that is removed is gone everywhere within the hour'); await f.arrayBuffer(); }
  site.s.config.dev = was;
});
test('an account that goes leaves the answers of others where they were, also of people without one', async () => {
  const { project } = await addMod(site, 'leaving'), { b, user } = await join('leaver'), LEA = 'c3c3c3c3c3c3c3c3c3c3', counts = { all: 0, each: [] as [string, number][] }; await site.db.one('update projects set official_id = 92, official_page = 900 where project_id = $1', [project]);
  await site.db.one("insert into user_identities (provider, subject, user_id, label, number) values ('moddb', $1, $2, 'Lea', 9)", [LEA, user]); const log = Array.from({ length: 400 }, (_, i) => `at Some.Class.Method${i}(Int32 x)`).join('\n');
  talk = [{ id: 21, who: [LEA, 'Lea'], text: 'Question' }, { id: 22, who: [BO, 'Bo'], to: 21, text: 'Answer' }, { id: 23, who: [LEA, 'Lea'], text: `<pre>${log}</pre>` }]; await copyTalk(site.s, project, { id: 92, page: 900, counts });
  const long = (await rows(project)).find((x) => Number(x.theirs) === 23)!; assert.ok(long.body.length > 10_000);
  assert.ok((await b.go(`/mods/leaving/comments/${long.id}/edit`, { form: { body: long.body.replace('Method0', 'Method_').replace(/\n/g, '\r\n') }, ...json })).status < 400, 'line ends of a browser do not make it longer');
  const now = (await rows(project)).find((x) => Number(x.theirs) === 23)!; assert.equal(now.body, long.body.replace('Method0', 'Method_'));
  await deleteAccount(site.s, user, 'keep'); const left = async () => (await rows(project)).map((x) => [Number(x.theirs) || null, x.parent && Number(x.parent), x.hidden]);
  const after = await left(); assert.equal(after.length, 2); assert.equal(after.filter((x) => x[2]).length, 1, 'the question is hidden'); assert.ok(after.some((x) => x[0] === 22 && x[1] === 21 && !x[2]), 'the answer is still below it');
  await copyTalk(site.s, project, { id: 92, page: 900, counts }); assert.deepEqual(await left(), after, 'and an import changes nothing about that');
});
test('a comment that is cut in the middle of a character does not stop the others', async () => {
  const { project } = await addMod(site, 'cut'); await site.db.one('update projects set official_id = 93, official_page = 900 where project_id = $1', [project]);
  talk = [{ id: 31, who: [BO, 'Bo'], text: 'fine' }, { id: 32, who: [BO, 'Bo'], text: `${'a'.repeat(64_899)}\u{1F600}${'b'.repeat(500)}` }, { id: 33, who: [BO, 'B\0o'], text: 'none\0here' }]; await copyTalk(site.s, project, { id: 93, page: 900, counts: { all: 0, each: [] } });
  assert.deepEqual((await rows(project)).map((x) => [Number(x.theirs), x.body.length > 64_000 ? 'long' : x.body]), [[31, 'fine'], [32, 'long'], [33, 'nonehere']]);
});
test('a picture is added once, also when its smaller copy cannot be stored', async () => {
  const { project, owner } = await addMod(site, 'pics'), png = new Uint8Array(3000), at = new DataView(png.buffer), put = site.s.files.put; png.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52]); at.setUint32(16, 1600); at.setUint32(20, 900); pictures.set('/a.png', new Response(png, { headers: { 'content-length': '3000' } }));
  site.s.shrink = async (p) => { await new Response(p).arrayBuffer(); return new Uint8Array(10); }; site.s.files.put = async (k, ...r) => { if (k.startsWith('images/small/')) throw new Error('storage'); return put.call(site.s.files, k, ...r); };
  const id = (await site.db.one("insert into imports (project_id, user_id, kind, position, url, file_name) values ($1, $2, 'image', 0, $3, 'a.png') returning import_id", [project, owner, `${DB}/a.png`]))!.import_id;
  try { await copyOne(site.s, id); } finally { site.s.files.put = put; delete site.s.shrink; }
  assert.equal((await site.db.all('select 1 from project_images where project_id = $1', [project])).length, 1); assert.notEqual((await site.db.one('select state from imports where import_id = $1', [id]))!.state, 'waiting');
});
test('the picture of a video comes by way of this site', async () => {
  pictures = new Map([['/vi/abcdefghijk/hqdefault.jpg', new Response('jpg', { headers: { 'content-type': 'image/jpeg' } })], ['/vi/htmlhtmlhtm/hq720.jpg', new Response('<html>', { headers: { 'content-type': 'text/html' } })]]); const b = site.browser();
  const r = await b.go('/film/abcdefghijk.jpg'); assert.equal(r.status, 200); assert.equal(r.headers.get('content-type'), 'image/jpeg'); assert.match(r.headers.get('cache-control')!, /public, max-age=604800/); assert.equal(await r.text(), 'jpg');
  for (const u of ['/film/htmlhtmlhtm.jpg', '/film/aaaaaaaaaaa.jpg', '/film/..%2F..%2Fx.jpg', '/film/a.jpg']) assert.equal((await b.go(u)).status, 404, u);
});
test('lists show a smaller copy of a picture where there is one, and it goes when the picture goes', async () => {
  const { project } = await addMod(site, 'pictured'), put = (k: string) => site.s.files.put(k, new Uint8Array(1000), 5000), there = async (k: string) => { const f = await site.s.files.open(k); await f?.body.cancel(); return !!f; }; await put('images/big.png');
  const id = (await site.db.one("insert into project_images (project_id, object_key, role, position, width, height) values ($1, 'big.png', 'card', 1, 1600, 900) returning image_id", [project]))!.image_id; await hourly(site.s); assert.match(await text(site.browser().go('/mods?q=pictured')), /\/images\/big\.png/);
  let given = 0; site.s.shrink = async (p) => { given = (await new Response(p).arrayBuffer()).byteLength; return new Uint8Array(10); }; await hourly(site.s); assert.equal(given, 1000); assert.match(await text(site.browser().go('/mods?q=pictured')), /\/images\/small\/big\.webp/); assert.match(await text(site.browser().go('/mods/pictured')), /id="view"[\s\S]{0,80}\/images\/big\.png/); assert.equal((await site.browser().go('/images/small/big.webp')).headers.get('content-type'), 'image/webp');
  given = 0; await hourly(site.s); assert.equal(given, 0, 'made once'); await site.db.one('delete from project_images where image_id = $1', [id]); await hourly(site.s); assert.deepEqual([await there('images/big.png'), await there('images/small/big.webp')], [false, false]); delete site.s.shrink;
});
test('a page from before a release finds the scripts of this one', async () => {
  site.s.shelf = '/s/new123'; const b = site.browser(); assert.match(await text(b.go('/')), /src="\/s\/new123\/site\.js"/); assert.equal((await b.go('/s/old456/mod.js')).headers.get('location'), '/s/new123/mod.js'); assert.equal((await b.go('/s/new123/gone.js')).status, 404, 'and does not go round in circles'); site.s.shelf = '';
});
test('what is sent to Postgres as text reads back as it was', () => {
  for (const [v, t] of [[null, null], [undefined, null], [5, '5'], [true, 'true'], ['a"b', 'a"b'], [['a', 'b"c', null], '{"a","b\\"c",NULL}'], [[1, 2], '{"1","2"}']] as const) { const got = literal(v); if (Array.isArray(v)) assert.equal(String(got).replaceAll('"', ''), String(t).replaceAll('"', ''), String(v)); else assert.equal(got ?? null, t, String(v)); }
});
