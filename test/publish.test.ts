import assert from 'node:assert/strict';
import { memoryCache } from '../src/run/memory.ts';
import { after, before, beforeEach, test } from 'node:test';
import { strToU8, zipSync } from 'fflate';
import { codeAt, stepNow } from '../src/auth/totp.ts';
import { QUESTIONS } from '../src/catalogue/ai.ts';
import { hex } from '../src/lib/bytes.ts';
import { signedText } from '../src/publish/publish.ts';
import { makeSite, ORIGIN, type Site } from './site.ts';

let site: Site, official: Record<string, { id: number; text: string }> = {}, down = false;
beforeEach(() => { site.s.cache = memoryCache(); });  // or the sign-ups of this file run into the limit for one address
before(async () => {
  site = await makeSite((url) => {
    if (down) throw new Error('offline'); const id = url.pathname.split('/').pop()!, m = official[id];
    return Response.json(m ? { statuscode: '200', mod: { modid: m.id, assetid: m.id, name: id, text: m.text, releases: [{ modidstr: id }] } } : { statuscode: '404' }, { status: m ? 200 : 404 });
  });
});
after(() => site.close());

type Browser = ReturnType<Site['browser']>;
const unbase32 = (t: string) => { const bits = [...t].map((x) => 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'.indexOf(x).toString(2).padStart(5, '0')).join(''); return Uint8Array.from(bits.match(/.{8}/g)!, (b) => parseInt(b, 2)); };
const linkIn = (text: string) => /http:\/\/localhost:8787(\/sign-in\/email\/\S+)/.exec(text)![1]!;
async function join(handle: string, { strong = true } = {}) {
  const b = site.browser(), email = `${handle}@example.org`;
  assert.equal((await b.go('/sign-in/email', { form: { email, next: '/account' } })).status, 200);
  const link = linkIn(site.sent.at(-1)!.text), r = await b.go(link, { form: { handle, agree: '1' } }); assert.equal(r.status, 303, await r.text()); assert.equal(r.headers.get('location'), '/account');
  const user = (await site.db.one('select user_id from users where handle = $1', [handle]))!.user_id as number; let secret = '', code = '';
  if (strong) { assert.equal((await b.go('/account/security/app/new', { form: {} })).status, 303); secret = /<code>([A-Z2-7]{32})<\/code>/.exec(await (await b.go('/account/security')).text())![1]!; code = await codeAt(unbase32(secret), stepNow()); const on = await b.go('/account/security/app', { form: { code } }); assert.match(await on.text(), /Recovery codes/); }
  return { b, user, email, secret, code };
}
const zip = (info: object, more = {}) => zipSync({ 'modinfo.json': strToU8(JSON.stringify({ type: 'content', name: 'Big Lamps', version: '1.0.0', dependencies: { game: '1.22.0' }, ...info })), 'assets/a.json': strToU8('{}'), ...more });
const upload = async (b: Browser, info: object, more = {}, name = 'lamps.zip') => { const r = await b.go(`/account/uploads?name=${name}`, { method: 'PUT', body: zip(info, more) as BodyInit }), t = await r.text(); return { status: r.status, t, j: r.ok ? JSON.parse(t) : null }; };
const ANSWERS: Record<string, string | string[]> = { sexual: 'none', code: 'none', ...Object.fromEntries(QUESTIONS.map((q) => [`ai:${q.category}:${q.place}`, 'none'])) };
const FORM = { name: 'Big Lamps', summary: 'Lamps, but big.', category: 'building-light', body: 'Some **bold** words', format: 'markdown', source: 'public', source_url: 'https://example.org/lamps', licence: 'MIT', game: ['1.22.0', '1.22.8'], visibility: 'published', changelog: 'First', ...ANSWERS };
const text = async (r: Response | Promise<Response>) => (await r).text();

test('an account by email: the link works once, opening it does nothing', async () => {
  const b = site.browser(); await b.go('/sign-in/email', { form: { email: 'New@Example.org', next: '//evil.example' } }); const link = linkIn(site.sent.at(-1)!.text);
  assert.equal(site.sent.at(-1)!.to, 'new@example.org'); assert.match(await text(b.go(link)), /Create account/); assert.equal(b.jar.has('session'), false);
  assert.match(await text(b.go(link, { form: { handle: 'admin' } })), /not available/); assert.match(await text(b.go(link, { form: { handle: 'a b' } })), /letters/);
  assert.match(await text(b.go(link, { form: { handle: 'newcomer' } })), /aged 13 or older/);
  const r = await b.go(link, { form: { handle: 'newcomer', agree: '1' } }); assert.equal(r.headers.get('location'), '/'); assert.ok(b.jar.get('session')); assert.equal((await b.go('/account')).status, 200);
  const again = await site.browser().go(link); assert.equal(again.status, 404); assert.equal((await site.browser().go('/account')).status, 302);
  assert.equal((await b.go('/sign-out', { form: {} })).status, 303); assert.equal((await b.go('/account')).status, 302);
});
test('two-factor: asked for at sign-in, a code counts once, a recovery code too', async () => {
  const { email, secret, user, code: spent } = await join('careful'), b = site.browser(), start = async () => { await b.go('/sign-in/email', { form: { email } }); return linkIn(site.sent.at(-1)!.text); };
  let link = await start(); assert.match(await text(b.go(link)), /Two-factor code/); assert.equal((await b.go(link, { form: { code: '000000' } })).status, 401);
  assert.equal((await b.go(link, { form: { code: spent } })).status, 401, 'the code used to turn it on is spent');
  await site.db.one('update totp_factors set last_step = 0 where user_id = $1', [user]); const code = await codeAt(unbase32(secret), stepNow()); assert.equal((await b.go(link, { form: { code } })).status, 303); link = await start(); assert.equal((await b.go(link, { form: { code } })).status, 401);
  const codes = /<pre>([^<]+)<\/pre>/.exec(await text(b.go('/account/security/codes', { form: {} })))![1]!.split('\n'); assert.equal(codes.length, 10); const c = site.browser(); assert.equal((await c.go(link, { form: { code: codes[0]!.toLowerCase() } })).status, 303); link = await start(); assert.equal((await c.go(link, { form: { code: codes[0]! } })).status, 401);
  assert.doesNotMatch(JSON.stringify(await site.db.all('select * from totp_factors')), new RegExp(secret));
});
test('publishing needs a passkey or a code, and a change has to come from the site', async () => {
  const { b } = await join('weak', { strong: false }); assert.equal((await b.go('/account/upload')).headers.get('location'), '/confirm?next=%2Faccount%2Fupload'); assert.match(await text(b.go('/confirm')), /Add a passkey/);
  const up = await upload(b, { modid: 'weaklamp' }); assert.equal(up.status, 200); const r = await b.go('/account/upload', { form: { ...FORM, upload: up.j.upload } }); assert.equal(r.status, 403); assert.equal((await b.go('/account/upload', { form: FORM, headers: { origin: 'https://evil.example' } })).status, 403);
  assert.equal((await site.browser().go('/account/uploads?name=x.zip', { method: 'PUT', body: 'x' })).status, 401);
});
test('a mod from file to download', async () => {
  const { b, user } = await join('lamplighter'), up = await upload(b, { modid: 'biglamps' }); assert.equal(up.status, 200, up.t); assert.deepEqual([up.j.info.id, up.j.info.game, up.j.owner.state], ['biglamps', '1.22.0', 'free']); assert.equal((await b.go('/account/upload')).status, 200);
  const post = async (change: object) => b.go('/account/upload', { form: { ...FORM, upload: up.j.upload, ...change } });
  // every question has to be answered, by the page's own rules
  for (const [change, why] of [[{ sexual: [] }, /Sexual content has no answer/], [{ sexual: ['none', 'kink'] }, /contradict/], [{ code: '' }, /Code has no answer/], [{ 'ai:audio:music': [] }, /Music has no answer/], [{ 'ai:audio:music': ['none', 'generated'] }, /contradict/], [{ 'ai:text:mod_page': 'llm_tools' }, /contradict/], [{ code: 'majority_ai' }, /name the providers/], [{ code: 'majority_ai', provider: 'other' }, /other provider/], [{ source: '' }, /Source has no answer/], [{ source_url: 'http://x.org' }, /https/], [{ licence: 'X' }, /Licence/], [{ game: '9.9.9' }, /Game version/], [{ category: 'nope' }, /Category/], [{ visibility: 'locked' }, /Visibility/], [{ summary: 'x'.repeat(161) }, /160/], [{ website_url: 'javascript:alert(1)' }, /https/]] as const) { const r = await post(change); assert.notEqual(r.status, 303, JSON.stringify(change)); assert.match(await r.text(), why); }
  assert.equal((await site.db.one('select count(*)::int as n from projects'))!.n, 0);
  const r = await post({ code: 'majority_human', provider: ['anthropic', 'other'], provider_other: 'Llama', 'ai:audio:music': ['generated', 'llm_tools'] }); assert.equal(r.status, 303, await r.text()); assert.equal(r.headers.get('location'), '/account/mods/big-lamps?new=1');
  const p = (await site.db.one('select * from projects where owner_id = $1', [user]))!; assert.deepEqual([p.status, p.body_text, BigInt(p.labels), p.game_lines], ['published', 'Some bold words', 1n << 1n | 1n << 24n | 1n << 26n | 1n << 32n | 1n << 37n, ['1.22']]);
  const c = site.browser(), html = await text(c.go('/mods/big-lamps')); assert.match(html, /Code: Majority human/); assert.match(html, /AI-generated: audio/); assert.match(html, /LLM with tools: audio/); const ai = await text(c.go('/mods/big-lamps/ai')); assert.match(ai, /Music<\/td><td><b>AI-generated, LLM with tools/); assert.match(ai, /Anthropic, Llama/);
  // the same file comes down, and its signature is right
  const to = (await c.go('/mods/big-lamps/download')).headers.get('location')!, file = (await c.go(to)).headers.get('location')!, got = await c.go(file), body = new Uint8Array(await got.arrayBuffer()); assert.match(got.headers.get('content-disposition')!, /attachment; filename="lamps\.zip"/); assert.equal(got.headers.get('x-content-type-options'), 'nosniff');
  const f = (await site.db.one("select f.* from release_files f join releases r using (release_id) where r.project_id = $1", [p.project_id]))!; assert.equal(hex(new Uint8Array(await crypto.subtle.digest('SHA-256', body))), hex(f.sha256)); assert.ok(await crypto.subtle.verify('Ed25519', site.s.config.signKey.public, new Uint8Array(f.signature), signedText('biglamps', '1.0.0', 'any', f.sha256)));
  const game = await (await c.go('/api/v2/mods/install-information?gv=1.22.8&ids=biglamps')).json() as any; assert.equal(JSON.stringify(game).includes('lamps.zip'), true);
  assert.deepEqual(await site.db.all('select * from uploads where user_id = $1', [user]), []);

  // a second version: same id, new number, its own answers
  const twice = await upload(b, { modid: 'biglamps' }), again = async (change: object, u = twice) => b.go('/account/mods/big-lamps/release', { form: { ...ANSWERS, game: '1.22.8', upload: u.j.upload, ...change } }); assert.match(await text(b.go('/account/mods/big-lamps/release')), /Same as 1\.0\.0/); assert.equal(twice.j.owner.state, 'yours'); assert.match(await text(again({})), /already published/);
  const other = await upload(b, { modid: 'smalllamps' }); assert.match(await text(again({}, other)), /This file is smalllamps/); const next = await upload(b, { modid: 'biglamps', version: '1.1.0-rc.1' }); assert.equal((await again({ changelog: '<script>x</script> [a](javascript:x) **b**' }, next)).status, 303);
  assert.equal((await site.db.one('select r.version from projects p join releases r on r.release_id = p.current_release where p.project_id = $1', [p.project_id]))!.version, '1.0.0', 'an unfinished version does not replace a finished one'); const log = await text(c.go('/mods/big-lamps/changelog')); assert.match(log, /&#60;script&#62;x/); assert.doesNotMatch(log, /javascript:x"|<script>x/);
  const last = await upload(b, { modid: 'biglamps', version: '1.2.0' }); assert.equal((await again({}, last)).status, 303); assert.equal(BigInt((await site.db.one('select labels from projects where project_id = $1', [p.project_id]))!.labels), 0n);
  // pulled back: gone from the button, still there for those who have it
  const id = (await site.db.one("select release_id from releases where project_id = $1 and version = '1.2.0'", [p.project_id]))!.release_id; assert.equal((await b.go(`/account/mods/big-lamps/versions/${id}/retract`, { form: { reason: 'Crashes' } })).status, 303); assert.match(await text(c.go('/mods/big-lamps/versions')), /Retracted: Crashes/); assert.match((await c.go('/mods/big-lamps/download')).headers.get('location')!, /\/lamps\.zip$/); assert.equal((await site.db.one('select r.version from projects p join releases r on r.release_id = p.current_release where p.project_id = $1', [p.project_id]))!.version, '1.0.0');

  // nobody else can touch it
  const { b: thief } = await join('thief'); for (const [path, form] of [['/account/mods/big-lamps', { ...FORM, name: 'Mine' }], [`/account/mods/big-lamps/versions/${id}/retract`, { reason: 'x' }], [`/account/mods/big-lamps/versions/${id}/restore`, {}], [`/account/mods/big-lamps/versions/${id}`, { ...ANSWERS, game: '1.22.8' }], ['/account/mods/big-lamps/delete', {}], ['/account/mods/big-lamps/release', { ...ANSWERS, game: '1.22.8', upload: last.j.upload }]] as const) assert.ok([403, 400].includes((await thief.go(path, { form: form as any })).status), path); assert.equal((await thief.go('/account/mods/big-lamps')).status, 403);
  const stolen = await upload(thief, { modid: 'biglamps', version: '9.0.0' }); assert.equal(stolen.j.owner.state, 'taken'); assert.equal((await thief.go('/account/upload', { form: { ...FORM, upload: stolen.j.upload } })).status, 409);

  // edited, then made private
  const edit = { ...FORM, name: 'Bigger Lamps', visibility: 'private', tag: ['Food', 'nonsense'], comments_open: '1' }; assert.equal((await b.go('/account/mods/big-lamps', { form: edit })).status, 303); assert.equal((await c.go('/mods/big-lamps')).status, 404); assert.equal((await c.go(to)).status, 404); assert.equal((await b.go('/mods/big-lamps')).status, 200); assert.equal((await b.go(to)).status, 302); assert.equal((await b.go('/account/mods/big-lamps', { form: { ...edit, visibility: 'published' } })).status, 303);
});
const labels = async (slug: string) => BigInt((await site.db.one('select labels from projects where slug = $1', [slug]))!.labels), bit = (n: number) => 1n << BigInt(n);
test('a mod ID with capitals, lines or a digit first: one mod has it, and its spelling is kept', async () => {
  const { b } = await join('piper'), up = await upload(b, { modid: '2Pipe_Leaf', name: 'Pipe leaf', dependencies: { game: '1.22.0', 'Some-Lib': '2.0.0' } }); assert.equal(up.status, 200, up.t); assert.equal((await b.go('/account/upload', { form: { ...FORM, name: 'Pipe leaf', upload: up.j.upload } })).status, 303);
  assert.deepEqual(await site.db.one("select identifier, spelled, state::text from mod_ids where identifier = '2pipe_leaf'"), { identifier: '2pipe_leaf', spelled: '2Pipe_Leaf', state: 'claimed' });
  // the game asks for it as the mod writes it, and gets that back; another spelling finds it too
  const c = site.browser(), ask = async (id: string) => (await (await c.go(`/api/v2/mods/install-information?gv=1.22.8&ids=${id}`)).json() as any).data; assert.match((await ask('2Pipe_Leaf'))['2Pipe_Leaf'].fileUrl, /lamps\.zip/); assert.match((await ask('2pipe_leaf@1.0.0'))['2pipe_leaf'].fileUrl, /lamps\.zip/);
  for (const id of ['2Pipe_Leaf', '2pipe_leaf']) { const m = (await (await c.go(`/api/mod/${id}`)).json() as any).mod; assert.deepEqual([m.modidstrs, m.releases[0].modidstr], [['2Pipe_Leaf'], '2Pipe_Leaf']); }
  const m = await (await c.go('/api/v1/mods/pipe-leaf')).json() as any; assert.deepEqual(m.mod_ids ?? m.mod?.mod_ids, ['2Pipe_Leaf']); assert.match(JSON.stringify(m), /Some-Lib/); assert.match(await text(c.go('/mods/pipe-leaf')), /\/moddb install 2Pipe_Leaf 1\.22\.8/); assert.match(await text(c.go('/mods/pipe-leaf')), /Some-Lib/); assert.match(await text(c.go('/mods?q=2PIPE_leaf')), /Pipe leaf/);
  // one that differs only in capitals is the same one
  const { b: other } = await join('copycat'), copy = await upload(other, { modid: '2PIPE_LEAF' }); assert.equal(copy.j.owner.state, 'taken'); assert.equal((await other.go('/account/upload', { form: { ...FORM, upload: copy.j.upload } })).status, 409);
  const next = await upload(b, { modid: '2pipe_Leaf', version: '1.1.0' }); assert.equal((await b.go('/account/mods/pipe-leaf/release', { form: { upload: next.j.upload, game: ['1.22.8'], changelog: '', ...ANSWERS } })).status, 303); assert.equal((await site.db.one("select spelled from mod_ids where identifier = '2pipe_leaf'"))!.spelled, '2pipe_Leaf', 'as the newest file writes it');
});
test('answers can be changed, for one version or all of them, and what they were is kept', async () => {
  const { b, user } = await join('rethinker'), first = await upload(b, { modid: 'rethought' }); await b.go('/account/upload', { form: { ...FORM, name: 'Rethought', upload: first.j.upload } }); const next = await upload(b, { modid: 'rethought', version: '1.1.0' }); await b.go('/account/mods/rethought/release', { form: { ...ANSWERS, game: '1.22.8', upload: next.j.upload } });
  const [v10, v11] = (await site.db.all("select release_id from releases r join projects p using (project_id) where p.slug = 'rethought' order by version_key")).map((r) => Number(r.release_id)), here = '/account/mods/rethought', form = { ...FORM, name: 'Rethought', comments_open: '1' }, codes = async () => (await site.db.all('select code::text, changed_at is not null as changed from ai_disclosures where release_id = any ($1::bigint[]) order by release_id', [[v10, v11]])).map((r) => `${r.code} ${r.changed}`);
  const page = await text(b.go(here)); for (const x of [/name="code" value="none"[^>]*checked/, /name="ai:audio:music" value="none"[^>]*checked/, /name="sexual" value="none"[^>]*checked/, /All 2 versions/, /Delete mod/]) assert.match(page, x);
  assert.equal((await b.go(here, { form })).status, 303); assert.deepEqual(await codes(), ['none false', 'none false'], 'the same answers are no change'); assert.equal((await b.go(here, { form: { ...form, 'ai:audio:music': [] } })).status, 400);
  assert.equal((await b.go(here, { form: { ...form, code: 'majority_ai', provider: 'openai', apply: 'current' } })).status, 303); assert.deepEqual(await codes(), ['none false', 'majority_ai true']); assert.ok(await labels('rethought') & bit(2)); assert.match(await text(site.browser().go('/mods/rethought/ai')), /Changed /);
  const was = await site.db.all("select subject_id, detail from audit_log where action = 'disclosure.change' and actor_id = $1", [user]); assert.equal(was.length, 1); assert.equal(Number(was[0]!.subject_id), v11); assert.equal(was[0]!.detail.code, 'none');
  assert.equal((await b.go(here, { form: { ...form, code: 'entirely_ai', provider: 'openai', sexual: 'kink', apply: 'all' } })).status, 303); assert.deepEqual(await codes(), ['entirely_ai true', 'entirely_ai true']);
  // One version alone, with its own games and changelog.
  assert.match(await text(b.go(`${here}/versions/${v10}`)), /value="1\.22\.0"[^>]*checked/); assert.equal((await b.go(`${here}/versions/${v10}`, { form: { ...ANSWERS, game: '1.22.8', changelog: 'Rewritten' } })).status, 303); assert.deepEqual(await codes(), ['none true', 'entirely_ai true']);
  assert.deepEqual(await site.db.one('select changelog_md, array(select game_version::text from release_game_versions g where g.release_id = r.release_id) as games from releases r where release_id = $1', [v10]), { changelog_md: 'Rewritten', games: ['1.22.8'] }); assert.equal((await b.go(`${here}/versions/${v10}`, { form: ANSWERS })).status, 400);
  // The mod has the labels of the version it offers, and taking a version back can be undone.
  assert.ok(await labels('rethought') & bit(3)); await b.go(`${here}/versions/${v11}/retract`, { form: { reason: 'Crashes' } }); assert.equal(await labels('rethought') & bit(3), 0n); assert.match(await text(b.go(`${here}/versions/${v11}`)), /Undo retraction/); assert.equal((await b.go(`${here}/versions/${v11}/restore`, { form: {} })).status, 303); assert.ok(await labels('rethought') & bit(3)); assert.doesNotMatch(await text(site.browser().go('/mods/rethought/versions?show=1')), /Crashes/);
  // What a moderator corrected stays as it is; the others can still be changed.
  await site.db.one("update ai_disclosures set correction = 'Checked by hand' where release_id = $1", [v11]); assert.match(await text(b.go(here)), /Corrected by a moderator: Checked by hand/); assert.equal((await b.go(here, { form: { ...form, apply: 'current' } })).status, 403); assert.equal((await b.go(here, { form: { ...form, code: 'majority_human', provider: 'openai', apply: 'all' } })).status, 303); assert.deepEqual(await codes(), ['majority_human true', 'entirely_ai true']);
  // Gone for good, and its name with it.
  assert.match(await text(b.go(`${here}/delete`)), /2 versions[\s\S]*cannot be undone/); assert.equal((await b.go(`${here}/delete`, { form: {} })).headers.get('location'), '/account/mods'); assert.equal((await b.go('/mods/rethought')).status, 404); assert.equal((await upload(b, { modid: 'rethought', version: '2.0.0' })).j.owner.state, 'taken');
});
test('a mod with a program in it says so, and why', async () => {
  const { b } = await join('installer'), exe = { 'native/Setup.exe': new Uint8Array(3) }, up = await upload(b, { modid: 'withexe' }, exe); assert.deepEqual([up.status, up.j.info.programs], [200, ['native/Setup.exe']]); const form = { ...FORM, name: 'With exe', upload: up.j.upload };
  const no = await b.go('/account/upload', { form }); assert.equal(no.status, 400); assert.match(await no.text(), /Executable files: say why/); assert.equal((await b.go('/account/upload', { form: { ...form, program_reason: '  ' } })).status, 400); assert.equal(await site.db.one("select 1 from projects where slug = 'with-exe'"), undefined);
  assert.equal((await b.go('/account/upload', { form: { ...form, program_reason: 'Patches the <b>game</b>' } })).status, 303); assert.equal(await labels('with-exe'), bit(48)); const c = site.browser(), page = await text(c.go('/mods/with-exe')); assert.match(page, /Executable files/); assert.match(page, /native\/Setup\.exe/); assert.match(page, /Patches the &lt;b&gt;game/); assert.match(await text(c.go('/mods?q=with+exe')), /class="warn">Executable files/);
  const j = await (await c.go('/api/v1/mods/with-exe/versions')).json() as any; assert.deepEqual((j.versions ?? j.items ?? j)[0].executable_files, { files: ['native/Setup.exe'], reason: 'Patches the <b>game</b>' });
  assert.equal((await b.go('/account/mods/with-exe', { form: { ...form, program_reason: '' } })).status, 400, 'the reason cannot be taken away'); assert.equal((await b.go('/account/mods/with-exe', { form: { ...form, program_reason: 'Sets up the driver' } })).status, 303); assert.match(await text(c.go('/mods/with-exe')), /Sets up the driver/);
  const next = await upload(b, { modid: 'withexe', version: '1.1.0' }, exe); assert.equal((await b.go('/account/mods/with-exe/release', { form: { ...ANSWERS, game: '1.22.8', upload: next.j.upload } })).status, 400, 'every version needs it'); await assert.rejects(site.db.one("update releases set program_reason = '' where identifier = 'withexe'"), 'the database holds the same line');
  const clean = await upload(b, { modid: 'withexe', version: '1.2.0' }); assert.equal((await b.go('/account/mods/with-exe/release', { form: { ...ANSWERS, game: '1.22.8', upload: clean.j.upload } })).status, 303); assert.equal(await labels('with-exe'), 0n, 'the label goes with the program');
});
test('source in the download is refused for compiled code', async () => {
  const { b } = await join('coder'), up = await upload(b, { modid: 'codemod' }, { 'a.dll': new Uint8Array(20) }); assert.equal(up.j.info.compiled, true); const r = await b.go('/account/upload', { form: { ...FORM, name: 'Code mod', upload: up.j.upload, source: 'in_package' } }); assert.equal(r.status, 400); assert.match(await r.text(), /compiled code/i); assert.equal((await site.db.one("select count(*)::int as n from mod_ids where identifier = 'codemod'"))!.n, 0, 'nothing is left behind');
});
test('a mod id in use on the official site has to be proved', async () => {
  official = { oldmod: { id: 77, text: '<p>Hello</p>' } }; const { b } = await join('oldhand'), up = await upload(b, { modid: 'oldmod' }), o = up.j.owner; assert.deepEqual([o.state, o.proved], ['official', false]); assert.match(o.code, /^vsmods-[\da-f]{12}$/);
  const form = { ...FORM, name: 'Old mod', upload: up.j.upload }; const no = await b.go('/account/upload', { form }); assert.equal(no.status, 409); official.oldmod!.text = `<p>${o.code}</p>`; site.s.cache = (await import('../src/run/memory.ts')).memoryCache();
  assert.equal((await (await b.go(`/account/uploads/${up.j.upload}/owner`, { method: 'POST' })).json() as any).proved, true); assert.equal((await b.go('/account/upload', { form })).status, 303);
  const { b: b2 } = await join('impostor'); official.another = { id: 78, text: o.code }; const u2 = await upload(b2, { modid: 'another' }); assert.equal(u2.j.owner.proved, false, 'a code is for one person and one mod');
  down = true; const { b: b3 } = await join('unlucky'), u3 = await upload(b3, { modid: 'whoknows' }); assert.equal(u3.j.owner.state, 'unknown'); assert.equal((await b3.go('/account/upload', { form: { ...FORM, upload: u3.j.upload } })).status, 409); down = false;
});
test('sexual content is hidden to begin with, never in the game, and asks first', async () => {
  const { b } = await join('spicy'), up = await upload(b, { modid: 'spicylamps', name: 'Spicy Lamps' }); assert.equal((await b.go('/account/upload', { form: { ...FORM, name: 'Spicy Lamps', upload: up.j.upload, sexual: ['sexual', 'kink'] } })).status, 303);
  const c = site.browser(); assert.doesNotMatch(await text(c.go('/mods?q=spicy+lamps')), /Spicy Lamps<\/a>/); assert.doesNotMatch(await text(c.go('/users/spicy')), /href="\/mods\/spicy-lamps"/); assert.doesNotMatch(await text(c.go('/api/mods')), /spicylamps/);
  const asked = await text(c.go('/mods?sexual=sexual,kink')); assert.match(asked, /Spicy Lamps<\/a>/); assert.match(asked, /class="warn">Sexual content<\/span>/);
  const gate = await text(c.go('/mods/spicy-lamps')); assert.match(gate, /Show mod/); assert.doesNotMatch(gate, /Some <b>|id="source"/); assert.equal((await c.go('/mods/spicy-lamps?show=1')).status, 302); assert.match(await text(c.go('/mods/spicy-lamps')), /id="source"/);
  const rules = Object.fromEntries([...(await text(c.go('/account/preferences'))).matchAll(/name="([a-z_-]+)"\s*value="0"/g)].map((m) => [m[1]!, '0'])); assert.ok(rules.kink && rules['music-generated'] && rules['music-llm_tools']);
  assert.equal((await c.go('/account/preferences', { form: { ...rules, view: 'list', layout: 'original', hide_obsolete: '1' } })).status, 303); assert.match(await text(c.go('/mods?q=spicy')), /Spicy Lamps<\/a>/); await c.go('/account/preferences', { form: { ...rules, kink: '2' } }); assert.doesNotMatch(await text(c.go('/mods?q=spicy')), /Spicy Lamps<\/a>/);
});
test('pictures: judged by what they are, not by their name', async () => {
  const { b } = await join('painter'), up = await upload(b, { modid: 'paints' }); await b.go('/account/upload', { form: { ...FORM, name: 'Paints', upload: up.j.upload } });
  const png = new Uint8Array(40); png.set([0x89, 0x50, 0x4e, 0x47, 13, 10, 26, 10]); new DataView(png.buffer).setUint32(16, 300); new DataView(png.buffer).setUint32(20, 200); const put = (body: Uint8Array) => b.go('/account/mods/paints/images', { method: 'PUT', body: body as BodyInit });
  const r = await put(png); assert.equal(r.status, 200); const { key } = await r.json() as any, got = await site.browser().go(`/images/${key}`); assert.equal(got.headers.get('content-type'), 'image/png'); assert.match(got.headers.get('content-security-policy')!, /sandbox/);
  assert.equal((await put(strToU8('<svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)"/>'))).status, 400); assert.equal((await put(new Uint8Array(6 * 1024 ** 2))).status, 413); assert.equal((await site.browser().go('/images/..%2f..%2fkeys.png')).status, 404); assert.equal((await site.browser().go('/files/%2e%2e/x')).status, 404);
  assert.match(await text(b.go('/mods?q=paints')), new RegExp(`/images/${key}`));
});
test('too large, wrong kind, wrong name', async () => {
  const { b } = await join('clumsy'); assert.equal((await b.go('/account/uploads?name=a.zip', { method: 'PUT', body: new Uint8Array(6 * 1024 ** 2) })).status, 413); assert.equal((await b.go('/account/uploads?name=a.exe', { method: 'PUT', body: 'x' })).status, 400); assert.equal((await b.go('/account/uploads?name=a.zip', { method: 'PUT', body: 'words' })).status, 400);
  const u = await upload(b, { modid: 'fine' }, {}, encodeURIComponent('../../My "Mod".zip')); assert.equal(u.status, 200, u.t); assert.match(u.j.file, /^[A-Za-z0-9][A-Za-z0-9._+-]*\.zip$/);
});
void ORIGIN;
test('avatars: a small square picture, and the old one goes when it is replaced', async () => {
  const { b, user } = await join('portrait'), other = await join('stranger'), picture = (w: number, h = w) => { const p = new Uint8Array(40); p.set([0x89, 0x50, 0x4e, 0x47, 13, 10, 26, 10]); const v = new DataView(p.buffer); v.setUint32(16, w); v.setUint32(20, h); return p; };
  const put = (body: Uint8Array, who = b) => who.go('/account/avatar', { method: 'PUT', body: body as BodyInit }), seen = async (key: string) => (await site.browser().go(`/images/${key}`)).status;
  const first = (await (await put(picture(256))).json() as any).avatar as string; assert.match(first, /^avatars\/[\da-f-]{36}\.png$/); assert.equal(await seen(first), 200); assert.match(await text(site.browser().go('/users/portrait')), new RegExp(`/images/${first}`));
  for (const [body, status] of [[picture(256, 200), 400], [picture(1024), 400], [strToU8('<svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)"/>'), 400], [new Uint8Array(2 * 1024 ** 2), 413]] as const) assert.equal((await put(body)).status, status);
  assert.equal(await seen(first), 200); assert.notEqual((await site.browser().go('/account/avatar', { method: 'PUT', body: picture(256) as BodyInit })).status, 200);
  const second = (await (await put(picture(128))).json() as any).avatar as string; assert.equal(await seen(first), 404); assert.equal(await seen(second), 200);
  const save = (avatar: string, who = b) => who.go('/account', { form: { name: 'Portrait', avatar, bio: '', website: '' } }); assert.equal((await save(second, other.b)).status, 400);
  assert.equal((await save(second)).status, 303); assert.equal(await seen(second), 200); assert.equal((await save('')).status, 303); assert.equal(await seen(second), 404);
  assert.equal((await site.db.one('select avatar from users where user_id = $1', [user]))!.avatar, '');
});
test('signing in starts with an email address, and says nothing about who has an account', async () => {
  site.s.cache = memoryCache(); const { b, email } = await join('regular'); await site.db.one("insert into passkeys (credential_id, user_id, public_key, label) values ('\\x5151'::bytea, (select user_id from users where handle = 'regular'), '\\x51'::bytea, 'Key')");
  const first = await (await site.browser().go('/sign-in?next=/mods')).text(); assert.match(first, /<input type="email"[^>]*autocomplete="email webauthn"/); assert.ok(first.indexOf('type="email"') < first.indexOf('data-passkey="sign-in"')); assert.match(first, /data-with-passkeys hidden/);
  const ask = async (address: string) => { const r = await site.browser().go('/sign-in/email', { form: { email: address, next: '/mods' } }); return [r.status, (await r.text()).replaceAll(address, 'X').replace(/\/sign-in\/email\/[\w-]+/g, 'LINK')]; };
  const known = await ask(email); assert.equal(known[0], 200); assert.deepEqual(known, await ask('stranger@example.org')); assert.match(String((await ask('other@example.org'))[1]), /href="\/sign-in\?next=%2Fmods">Use another email/); assert.equal((await b.go('/sign-in')).status, 302);
});
