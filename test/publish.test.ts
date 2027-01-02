import assert from 'node:assert/strict';
import { memoryCache } from '../src/run/memory.ts';
import { after, before, beforeEach, test } from 'node:test';
import { strToU8 } from 'fflate';
import { codeAt, stepNow } from '../src/auth/totp.ts';
import { QUESTIONS } from '../src/catalogue/ai.ts';
import { addMod, addVersion, makeSite, type Site } from './site.ts';

let site: Site;
beforeEach(() => { site.s.cache = memoryCache(); });  // or the sign-ups of this file run into the limit for one address
before(async () => { site = await makeSite(() => Response.json({ statuscode: '404' })); });
after(() => site.close());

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
const ANSWERS: Record<string, string | string[]> = { sexual: 'none', code: 'none', ...Object.fromEntries(QUESTIONS.map((q) => [`ai:${q.category}:${q.place}`, 'none'])) };
const FORM = { category: 'building-light', source: 'public', source_url: 'https://example.org/lamps', licence: 'MIT', ...ANSWERS };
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
  const { b, user } = await join('weak', { strong: false }), { project } = await addMod(site, 'weaklamp', { owner: user, versions: [{ v: '1.0.0' }, { v: '1.1.0', carried: '1.0.0' }] }), at = '/account/mods/weaklamp'; assert.equal((await b.go(`${at}/delete`)).headers.get('location'), `/confirm?next=${encodeURIComponent(`${at}/delete`)}`); assert.match(await text(b.go('/confirm')), /Add a passkey/);
  for (const path of ['confirm', 'delete']) assert.equal((await b.go(`${at}/${path}`, { form: {} })).status, 403, path); assert.equal((await b.go(at, { form: FORM, headers: { origin: 'https://evil.example' } })).status, 403); assert.equal((await site.db.one('select count(*)::int as n from ai_disclosures join releases using (release_id) where project_id = $1 and carried_from is not null', [project]))!.n, 1);
  for (const [method, path] of [['GET', '/account/upload'], ['PUT', '/account/uploads?name=x.zip'], ['GET', `${at}/release`], ['POST', `${at}/release`], ['PUT', `${at}/images`], ['GET', `${at}/transfer`]] as const) assert.equal((await b.go(path, method === 'GET' ? {} : { method, body: 'x' })).status, 404, `${method} ${path}: nothing is sent here`);
});
test('what only its author can say, and every question needs an answer', async () => {
  const { b, user } = await join('lamplighter'), { project } = await addMod(site, 'biglamps', { name: 'Big Lamps', owner: user, body: 'Some **bold** words' }), here = '/account/mods/biglamps', post = async (change: object) => b.go(here, { form: { ...FORM, ...change } as Record<string, string> });
  for (const [change, why] of [[{ sexual: [] }, /Sexual content has no answer/], [{ sexual: ['none', 'kink'] }, /contradict/], [{ code: '' }, /Code has no answer/], [{ 'ai:audio:music': [] }, /Music has no answer/], [{ 'ai:audio:music': ['none', 'generated'] }, /contradict/], [{ 'ai:text:mod_page': 'llm_tools' }, /contradict/], [{ code: 'majority_ai' }, /name the providers/], [{ code: 'majority_ai', provider: 'other' }, /other provider/], [{ source: '' }, /Source has no answer/], [{ source_url: 'http://x.org' }, /https/], [{ licence: 'X' }, /Licence/], [{ category: 'nope' }, /Category/], [{ donate_url: 'javascript:alert(1)' }, /https/], [{ source: 'in_package' }, /compiled code/i]] as const) { const r = await post(change); assert.notEqual(r.status, 303, JSON.stringify(change)); assert.match(await r.text(), why); }
  const is = async () => (await site.db.one('select * from projects where project_id = $1', [project]))!; assert.equal((await is()).source_url, 'https://example.org/x');
  const r = await post({ code: 'majority_human', provider: ['anthropic', 'other'], provider_other: 'Llama', 'ai:audio:music': ['generated', 'llm_tools'], donate_url: 'https://example.org/give', obsolete: '1', obsolete_note: 'Use <b>small</b> lamps', name: 'Mine', body: 'Mine', visibility: 'private' }); assert.equal(r.status, 303, await r.text());
  const p = await is(); assert.deepEqual([p.status, p.name, p.body, p.category_id, p.source_url, p.donate_url, p.obsolete, BigInt(p.labels)], ['published', 'Big Lamps', 'Some **bold** words', 'building-light', 'https://example.org/lamps', 'https://example.org/give', true, 1n << 1n | 1n << 24n | 1n << 26n | 1n << 32n | 1n << 37n], 'what is on the Mod DB is not changed here');
  const c = site.browser(), html = await text(c.go('/mods/biglamps')); for (const x of [/Code: Majority human/, /AI-generated: music</, /LLM with tools: music</, /Use &lt;b&gt;small/, /https:\/\/example\.org\/give/]) assert.match(html, x); const ai = await text(c.go('/mods/biglamps/ai')); assert.match(ai, /Music<\/td><td><b>AI-generated, LLM with tools/); assert.match(ai, /Anthropic, Llama/);
  // The repository is the one that the Mod DB names.
  await site.db.one("update projects set moddb_source_url = 'https://example.org/theirs', source_url = 'https://example.org/theirs' where project_id = $1", [project]); assert.doesNotMatch(await text(b.go(here)), /name="source_url"/); assert.equal((await post({ source_url: 'https://example.org/mine' })).status, 303); assert.equal((await is()).source_url, 'https://example.org/theirs'); await post({ source: 'closed' }); assert.deepEqual([(await is()).source_access, (await is()).source_url], ['closed', null]); await post({}); assert.equal((await is()).source_url, 'https://example.org/theirs');
  // Nobody else can touch it. One that was private can be made public, and not the other way round.
  const id = (await site.db.one('select release_id from releases where project_id = $1', [project]))!.release_id, { b: thief } = await join('thief'); for (const path of ['', `/versions/${id}`, `/versions/${id}/confirm`, '/confirm', '/public', '/sync', '/delete']) assert.equal((await thief.go(`${here}${path}`, { form: FORM })).status, 403, path); assert.equal((await thief.go(here)).status, 403);
  await site.db.one("update projects set status = 'private' where project_id = $1", [project]); assert.equal((await c.go('/mods/biglamps')).status, 404); assert.equal((await b.go('/mods/biglamps')).status, 200); assert.match(await text(b.go(here)), /Make public/); assert.equal((await b.go(`${here}/public`, { form: {} })).status, 303); assert.equal((await c.go('/mods/biglamps')).status, 200); assert.equal((await b.go(`${here}/public`, { form: {} })).status, 409);
});
const labels = async (slug: string) => BigInt((await site.db.one('select labels from projects where slug = $1', [slug]))!.labels), bit = (n: number) => 1n << BigInt(n);
test('a mod ID with capitals, lines or a digit first: one mod has it, and its spelling is kept', async () => {
  const { project } = await addMod(site, '2pipe_leaf', { name: 'Pipe leaf' }), c = site.browser(); await site.db.one("update mod_ids set spelled = '2Pipe_Leaf' where identifier = '2pipe_leaf'"); await site.db.one("insert into release_dependencies (release_id, identifier, min_version) select release_id, 'some-lib', '2.0.0' from releases where project_id = $1", [project]);
  // The game asks for it as the mod writes it, and gets that back. Another spelling finds it too.
  const ask = async (id: string) => (await (await c.go(`/api/v2/mods/install-information?gv=1.22.8&ids=${id}`)).json() as any).data; assert.match((await ask('2Pipe_Leaf'))['2Pipe_Leaf'].fileUrl, /1\.0\.0\.zip/); assert.match((await ask('2pipe_leaf@1.0.0'))['2pipe_leaf'].fileUrl, /1\.0\.0\.zip/);
  for (const id of ['2Pipe_Leaf', '2pipe_leaf']) { const m = (await (await c.go(`/api/mod/${id}`)).json() as any).mod; assert.deepEqual([m.modidstrs, m.releases[0].modidstr], [['2Pipe_Leaf'], '2Pipe_Leaf']); }
  const m = await (await c.go('/api/v1/mods/2PIPE_LEAF')).json() as any; assert.deepEqual(m.mod_ids, ['2Pipe_Leaf']); assert.match(JSON.stringify(m), /some-lib/); const page = await text(c.go('/mods/2pipe-leaf')); assert.match(page, /\/moddb install 2Pipe_Leaf 1\.22\.8/); assert.match(page, /some-lib/); assert.match(await text(c.go('/mods?q=2PIPE_leaf')), /Pipe leaf/);
});
test('answers can be changed, for one version or all of them, and what they were is kept', async () => {
  const { b, user } = await join('rethinker'), { project } = await addMod(site, 'rethought', { name: 'Rethought', owner: user, versions: [{ v: '1.0.0', games: ['1.22.0', '1.22.8'] }, { v: '1.1.0' }] });
  const [v10, v11] = (await site.db.all('select release_id from releases where project_id = $1 order by version_key', [project])).map((r) => Number(r.release_id)), here = '/account/mods/rethought', form = FORM, codes = async () => (await site.db.all('select code::text, changed_at is not null as changed from ai_disclosures where release_id = any ($1::bigint[]) order by release_id', [[v10, v11]])).map((r) => `${r.code} ${r.changed}`);
  const page = await text(b.go(here)); for (const x of [/name="code" value="none"[^>]*checked/, /name="ai:audio:music" value="none"[^>]*checked/, /name="sexual" value="none"[^>]*checked/, /All 2 versions/, /Delete from vsmods/]) assert.match(page, x);
  assert.equal((await b.go(here, { form })).status, 303); assert.deepEqual(await codes(), ['none false', 'none false'], 'the same answers are no change'); assert.equal((await b.go(here, { form: { ...form, 'ai:audio:music': [] } })).status, 400);
  assert.equal((await b.go(here, { form: { ...form, code: 'majority_ai', provider: 'openai', apply: 'current' } })).status, 303); assert.deepEqual(await codes(), ['none false', 'majority_ai true']); assert.ok(await labels('rethought') & bit(2)); assert.match(await text(site.browser().go('/mods/rethought/ai')), /Changed /);
  const was = await site.db.all("select subject_id, detail from audit_log where action = 'disclosure.change' and actor_id = $1", [user]); assert.equal(was.length, 1); assert.equal(Number(was[0]!.subject_id), v11); assert.equal(was[0]!.detail.code, 'none');
  assert.equal((await b.go(here, { form: { ...form, code: 'entirely_ai', provider: 'openai', sexual: 'kink', apply: 'all' } })).status, 303); assert.deepEqual(await codes(), ['entirely_ai true', 'entirely_ai true']);
  // One version alone. The mod has the labels of the version it offers.
  assert.match(await text(b.go(`${here}/versions/${v10}`)), /name="code" value="entirely_ai"[^>]*checked/); assert.equal((await b.go(`${here}/versions/${v10}`, { form: { ...ANSWERS, game: '9.9.9', changelog: 'Rewritten' } })).status, 303); assert.deepEqual(await codes(), ['none true', 'entirely_ai true']);
  assert.deepEqual(await site.db.one('select changelog_md, array(select game_version::text from release_game_versions g where g.release_id = r.release_id order by 1) as games from releases r where release_id = $1', [v10]), { changelog_md: '', games: ['1.22.0', '1.22.8'] }); assert.ok(await labels('rethought') & bit(3)); assert.equal((await b.go(`${here}/versions/${v10}/retract`, { form: { reason: 'Crashes' } })).status, 404);
  // What a moderator corrected stays as it is; the others can still be changed.
  await site.db.one("update ai_disclosures set correction = 'Checked by hand' where release_id = $1", [v11]); assert.match(await text(b.go(here)), /Corrected by a moderator: Checked by hand/); assert.equal((await b.go(here, { form: { ...form, apply: 'current' } })).status, 403); assert.equal((await b.go(here, { form: { ...form, code: 'majority_human', provider: 'openai', apply: 'all' } })).status, 303); assert.deepEqual(await codes(), ['majority_human true', 'entirely_ai true']);
  // Taken off this site. The mod is still on the Mod DB, and its ID is for whoever has it there.
  assert.match(await text(b.go(`${here}/delete`)), /cannot be undone[\s\S]*stays on the Mod DB/); assert.equal((await b.go(`${here}/delete`, { form: {} })).headers.get('location'), '/account/mods'); assert.equal((await b.go('/mods/rethought')).status, 404); assert.equal((await site.db.one("select state::text from mod_ids where identifier = 'rethought'"))!.state, 'reserved');
});
test('answers of the version before: labelled until they are confirmed or changed', async () => {
  const { b, user } = await join('confirmer'), { project } = await addMod(site, 'carrier', { name: 'Carrier', owner: user, versions: ['1.0.0', '1.1.0', '1.2.0', '1.3.0'].map((v, i) => ({ v, ...(i ? { carried: '1.0.0' } : {}) })) }), here = '/account/mods/carrier', c = site.browser(), ids = (await site.db.all('select release_id as id from releases where project_id = $1 order by version_key', [project])).map((r) => Number(r.id));
  const open = async () => (await site.db.all('select r.version from releases r join ai_disclosures a using (release_id) where project_id = $1 and a.carried_from is not null order by version_key', [project])).map((r) => r.version); assert.match(await text(c.go('/mods/carrier')), /Declared for 1\.0\.0/); assert.match(await text(c.go('/mods/carrier/ai')), /Declared for 1\.0\.0/); assert.match(await text(b.go(here)), /AI usage declared for 1\.0\.0/);
  // One of them, one by other answers, and the rest at once.
  assert.equal((await b.go(`${here}/versions/${ids[1]}/confirm`, { form: {} })).status, 303); assert.deepEqual(await open(), ['1.2.0', '1.3.0']); assert.equal((await b.go(`${here}/versions/${ids[3]}`, { form: { ...ANSWERS, code: 'majority_ai', provider: 'openai' } })).status, 303); assert.deepEqual(await open(), ['1.2.0']); assert.doesNotMatch(await text(c.go('/mods/carrier')), /Declared for/);
  assert.equal((await b.go(`${here}/versions/${ids[2]}`, { form: ANSWERS })).status, 303); assert.deepEqual(await open(), ['1.2.0'], 'saving without a change is no confirmation'); assert.equal((await b.go(`${here}/confirm`, { form: {} })).status, 303); assert.deepEqual(await open(), []); assert.equal((await site.db.one("select count(*)::int as n from audit_log where action = 'disclosure.confirm' and actor_id = $1", [user]))!.n, 2);
  assert.deepEqual(await site.db.all('select a.declared_by::int as by, a.changed_at is not null as changed from releases r join ai_disclosures a using (release_id) where project_id = $1 order by version_key offset 1', [project]), [{ by: user, changed: false }, { by: user, changed: false }, { by: user, changed: false }], 'the first answers for a version are no change of them');
});
test('a mod with a program in it says so, and why', async () => {
  const { b, user } = await join('installer'), { project } = await addMod(site, 'withexe', { name: 'With exe', owner: user, versions: [{ v: '1.0.0', programs: ['native/Setup.exe'] }] }), c = site.browser(), form = { ...FORM, program_reason: 'Patches the <b>game</b>' };
  for (const program_reason of ['', '  ']) { const no = await b.go('/account/mods/withexe', { form: { ...form, program_reason } }); assert.equal(no.status, 400, 'the reason cannot be taken away'); assert.match(await no.text(), /Executable files: say why/); } assert.equal((await b.go('/account/mods/withexe', { form })).status, 303);
  assert.equal(await labels('withexe'), bit(48)); const page = await text(c.go('/mods/withexe')); assert.match(page, /Executable files/); assert.match(page, /native\/Setup\.exe/); assert.match(page, /Patches the &lt;b&gt;game/); assert.match(await text(c.go('/mods?q=with+exe')), /class="warn">Executable files/);
  assert.deepEqual((await (await c.go('/api/v1/mods/withexe/versions')).json() as any).versions[0].executable_files, { files: ['native/Setup.exe'], reason: 'Patches the <b>game</b>' }); await assert.rejects(site.db.one("update releases set program_reason = '' where identifier = 'withexe'"), 'the database holds the same line');
  await addVersion(site, project, 'withexe', { v: '1.1.0' }); assert.equal(await labels('withexe'), 0n, 'the label goes with the program');
});
test('sexual content is hidden to begin with, never in the game, and asks first', async () => {
  const { b, user } = await join('spicy'); await addMod(site, 'spicylamps', { name: 'Spicy Lamps', owner: user, body: 'Some **bold** words' }); assert.equal((await b.go('/account/mods/spicylamps', { form: { ...FORM, sexual: ['sexual', 'kink'] } })).status, 303);
  const c = site.browser(); assert.doesNotMatch(await text(c.go('/mods?q=spicy+lamps')), /Spicy Lamps<\/a>/); assert.doesNotMatch(await text(c.go('/users/spicy')), /href="\/mods\/spicylamps"/); assert.doesNotMatch(await text(c.go('/api/mods')), /spicylamps/);
  const asked = await text(c.go('/mods?sexual=sexual,kink')); assert.match(asked, /Spicy Lamps<\/a>/); assert.match(asked, /class="warn">Sexual content<\/span>/);
  const gate = await text(c.go('/mods/spicylamps')); assert.match(gate, /Show mod/); assert.doesNotMatch(gate, /Some <b>|id="source"/); assert.equal((await c.go('/mods/spicylamps?show=1')).status, 302); assert.match(await text(c.go('/mods/spicylamps')), /id="source"/);
  const rules = Object.fromEntries([...(await text(c.go('/account/preferences'))).matchAll(/name="([a-z_-]+)"\s*value="0"/g)].map((m) => [m[1]!, '0'])); assert.ok(rules.kink && rules['music-generated'] && rules['music-llm_tools']);
  assert.equal((await c.go('/account/preferences', { form: { ...rules, view: 'list', layout: 'original', hide_obsolete: '1' } })).status, 303); assert.match(await text(c.go('/mods?q=spicy')), /Spicy Lamps<\/a>/); await c.go('/account/preferences', { form: { ...rules, kink: '2' } }); assert.doesNotMatch(await text(c.go('/mods?q=spicy')), /Spicy Lamps<\/a>/);
});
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
