import assert from 'node:assert/strict';
import { after, before, beforeEach, test } from 'node:test';
import { strToU8, zipSync } from 'fflate';
import { codeAt, stepNow } from '../src/auth/totp.ts';
import { QUESTIONS } from '../src/catalogue/ai.ts';
import { copyOne } from '../src/moddb.ts';
import { ownershipOf } from '../src/publish/publish.ts';
import { memoryCache } from '../src/run/memory.ts';
import { makeSite, type Site } from './site.ts';

// The official Mod DB as far as an import sees it. What it answers was read from the real one on 31 December 2026.
interface Someone { hash: string; id: number; name: string; bio?: string; page?: string; banned?: boolean }
const A = '8a1f5c0d9e3b7a624c11', B = '77fe5c0d9e3b7a624c22', CDN = 'https://moddbcdn.vintagestory.at', DB = 'https://mods.vintagestory.at';
let site: Site, people: Someone[] = [], mods: any[] = [], files = new Map<string, Uint8Array>(), down = false;
const escape = (t: string) => t.replace(/[&<>"]/g, (c) => `&#${c.charCodeAt(0)};`);
const zip = (info: object, more = {}) => zipSync({ 'modinfo.json': strToU8(JSON.stringify({ type: 'content', name: 'Old Lamps', ...info })), ...more });
const png = Uint8Array.from(Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAMgAAADICAYAAACtWK6eAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64'));
const release = (n: number, v: string, o: Record<string, unknown> = {}) => ({ releaseid: n, mainfile: `${DB}/download/${n}/oldlamps_${v}.zip`, filename: `oldlamps_${v}.zip`, fileid: n, tags: ['1.22.0', '1.22.8'], modidstr: 'oldlamps', modversion: v, created: `2025-0${n}-02 10:00:00`, changelog: `<p>Change ${v}</p>`, ...o });
const list = (m: any) => ({ modid: m.modid, assetid: m.assetid, name: m.name, summary: m.summary, modidstrs: [...new Set(m.releases.map((r: any) => r.modidstr))], urlalias: m.urlalias, type: m.type, downloads: 1234, lastreleased: '2025-03-02 10:00:00' });
const answer = (u: URL): Response => {
  if (down) throw new Error('offline'); const p = decodeURIComponent(u.pathname);
  if (files.has(u.href)) return new Response(files.get(u.href) as BodyInit); let m: RegExpExecArray | null;
  if ((m = /^\/api\/v2\/users\/by-name\/(.+)$/.exec(p))) return Response.json(Object.fromEntries(people.filter((x) => x.name.toLowerCase().includes(m![1]!.toLowerCase())).map((x) => [x.hash.toUpperCase(), x.name])));
  if ((m = /^\/show\/user\/(.+)$/.exec(p))) { const x = people.find((y) => y.hash === m![1]); return x ? new Response(`<html><head>${x.bio ? `<meta property="og:description" content="${escape(x.bio.slice(0, 255))}">` : ''}</head><body><h2><span>About ${x.name}${x.banned ? ' [currently restricted]' : ''}</span></h2><p>${escape(x.bio ?? '')}</p>${x.page ?? ''}</body></html>`) : new Response('', { status: 404 }); }
  if (p === '/api/authors') return Response.json({ statuscode: '200', authors: people.map((x) => ({ userid: x.id, name: x.name })) });
  if (p === '/api/mods') return Response.json({ statuscode: '200', mods: mods.filter((x) => String(x.owner) === u.searchParams.get('author')).map(list) });
  if ((m = /^\/api\/mod\/(.+)$/.exec(p))) { const x = mods.find((y) => String(y.modid) === m![1] || y.releases.some((r: any) => r.modidstr === m![1])); return Response.json(x ? { statuscode: '200', mod: x } : { statuscode: '404' }); }
  return new Response('', { status: 404 });
};
before(async () => { site = await makeSite(answer); });
after(() => site.close());
beforeEach(() => { down = false; site.s.cache = memoryCache(); site.later.length = 0; });

type Browser = ReturnType<Site['browser']>;
const unbase32 = (t: string) => { const bits = [...t].map((x) => 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'.indexOf(x).toString(2).padStart(5, '0')).join(''); return Uint8Array.from(bits.match(/.{8}/g)!, (b) => parseInt(b, 2)); };
const text = async (r: Response | Promise<Response>) => (await r).text(), codeIn = (t: string) => /<code>(vsmods-[\da-f]{12})<\/code>/.exec(t)?.[1] ?? '';
async function linkFor(b: Browser, email: string): Promise<string> { await b.go('/sign-in/email', { form: { email, next: '/account' } }); return /http:\/\/localhost:8787(\/sign-in\/email\/\S+)/.exec(site.sent.at(-1)!.text)![1]!; }
const idOf = async (handle: string) => (await site.db.one('select user_id from users where handle = $1', [handle]))?.user_id as number | undefined;
async function join(handle: string) {
  const b = site.browser(), r = await b.go(await linkFor(b, `${handle}@example.org`), { form: { handle, agree: '1' } }); assert.equal(r.status, 303, await r.text());
  await b.go('/account/security/app/new', { form: {} }); const secret = /<code>([A-Z2-7]{32})<\/code>/.exec(await text(b.go('/account/security')))![1]!; await b.go('/account/security/app', { form: { code: await codeAt(unbase32(secret), stepNow()) } });
  return { b, user: (await idOf(handle))! };
}
const ANSWERS: Record<string, string | string[]> = { sexual: 'none', code: 'majority_human', provider: 'anthropic', ...Object.fromEntries(QUESTIONS.map((q) => [`ai:${q.category}:${q.place}`, 'none'])) };
const FORM = { name: 'Old Lamps', summary: 'Lamps.', category: 'building-light', body: '<p>Lamps</p>', format: 'html', source: 'public', source_url: 'https://example.org/lamps', licence: 'MIT', visibility: 'published', ...ANSWERS };
const copyAll = async () => { for (const id of site.later.splice(0)) await copyOne(site.s, id).catch(() => {}); };

test('a username on the official Mod DB is for the person who has it there', async () => {
  people = [{ hash: A, id: 7, name: 'LampLord', bio: 'I make lamps.' }]; const b = site.browser(), link = await linkFor(b, 'lord@example.org'), form = { handle: 'lamplord', agree: '1' };
  const no = await b.go(link, { form }), t = await no.text(), code = codeIn(t); assert.equal(no.status, 409); assert.match(t, /LampLord is a username on the official Mod DB/); assert.ok(code); assert.match(t, new RegExp(`${DB}/edit/profile/${A}`)); assert.equal(await idOf('lamplord'), undefined);
  assert.match(await text(b.go(link, { form: { ...form, asked: 'lamplord' } })), /The code is not in the Bio yet/);
  // Somebody else's code, and the code anywhere but in the bio, prove nothing.
  const other = site.browser(), theirs = codeIn(await text(other.go(await linkFor(other, 'thief@example.org'), { form }))); assert.ok(theirs && theirs !== code); people[0]!.bio = theirs; assert.equal((await b.go(link, { form })).status, 409);
  people[0]!.bio = ''; people[0]!.page = `<a href="/show/mod/1">${code}</a>`; assert.equal((await b.go(link, { form })).status, 409); people[0]!.bio = `${'x'.repeat(260)} ${code}`; assert.equal((await b.go(link, { form })).status, 409, 'only the start of a bio is read');
  people[0]!.bio = code; people[0]!.banned = true; assert.equal((await b.go(link, { form })).status, 409, 'not while the account is restricted there'); people[0]!.banned = false;
  const yes = await b.go(link, { form }); assert.equal(yes.status, 303, await yes.text()); const user = await idOf('lamplord'); assert.deepEqual(await site.db.one("select subject, label, number from user_identities where user_id = $1 and provider = 'moddb'", [user]), { subject: A, label: 'LampLord', number: 7 });
  // A name that only contains it is free, and so is one that nobody has.
  assert.ok(await join('Lamp')); assert.ok(await join('NobodyThere'));
});
test('when the official site is down, a name known to be taken there is not given away', async () => {
  await site.db.one("insert into official_names values (sha256(convert_to('sleepy', 'UTF8')))"); down = true; const b = site.browser(), link = await linkFor(b, 'sleepy@example.org');
  const r = await b.go(link, { form: { handle: 'Sleepy', agree: '1' } }); assert.equal(r.status, 409); assert.match(await r.text(), /does not answer/); assert.equal((await b.go(link, { form: { handle: 'wideawake', agree: '1' } })).status, 303);
});
test('linking an account there, once', async () => {
  people = [{ hash: A, id: 7, name: 'LampLord', bio: '' }, { hash: B, id: 9, name: 'Twin', bio: '' }, { hash: '55fe5c0d9e3b7a624c33', id: 11, name: 'Twin', bio: '' }]; mods = [{ modid: 50, assetid: 500, name: 'Twin mod', owner: 11, type: 'mod', releases: [] }];
  const { b, user } = await join('linker'); assert.match(await text(b.go('/account/import?name=nobodyhere')), /No Mod DB account is named nobodyhere/);
  const steal = codeIn(await text(b.go('/account/import?name=LampLord'))); people[0]!.bio = steal; assert.equal((await b.go('/account/import/verify', { form: { name: 'LampLord' } })).status, 409, 'it is linked to somebody else here');
  const t = await text(b.go('/account/import?name=twin')), code = codeIn(t); assert.ok(t.includes(B) && t.includes('55fe5c0d9e3b7a624c33'), 'two people have this name'); assert.equal((await b.go('/account/import/verify', { form: { name: 'twin' } })).status, 400);
  Object.assign(people[2]!, { bio: `Hello ${code}`, page: '<a href="/show/mod/500">Twin mod</a>' }); assert.equal((await b.go('/account/import/verify', { form: { name: 'twin' } })).status, 303); assert.deepEqual(await site.db.one("select subject, number from user_identities where user_id = $1", [user]), { subject: '55fe5c0d9e3b7a624c33', number: 11 }, 'the one of the two who has the code');
  assert.match(await text(b.go('/account/import')), /Twin mod/); await b.go('/account/import/unlink', { form: {} }); assert.equal(await site.db.one("select 1 from user_identities where user_id = $1", [user]), undefined);
});
test('a mod comes over with its files, dates and images', async () => {
  people = [{ hash: B, id: 21, name: 'Keeper', bio: '' }]; const { b, user } = await join('keeperhere'); people[0]!.bio = codeIn(await text(b.go('/account/import?name=Keeper'))); await b.go('/account/import/verify', { form: { name: 'Keeper' } });
  const releases = [release(4, '1.2.0'), release(3, '1.1.0'), release(2, '1.0.0', { tags: ['1.4.0'] }), release(1, '0.9.0', { filename: 'oldlamps.cs' }), release(5, '1.3.0'), release(6, '1.4.0', { mainfile: 'https://evil.example/x.zip' })];
  mods = [{ modid: 60, assetid: 600, name: 'Old Lamps', summary: 'Lamps.', text: '<p>Lamps</p>', owner: 21, side: 'client', type: 'mod', tags: ['Cosmetics', 'Unheard of'], logofiledb: `${CDN}/logo.png`, screenshots: [{ mainfile: `${CDN}/shot.png` }, { mainfile: 'https://evil.example/shot.png' }], sourcecodeurl: 'https://example.org/lamps', releases }, { modid: 61, assetid: 610, name: 'A program', owner: 21, type: 'externaltool', releases: [] }, { modid: 62, assetid: 620, name: 'Somebody else', owner: 99, type: 'mod', releases: [] }];
  files = new Map([[releases[0]!.mainfile as string, zip({ modid: 'oldlamps', version: '1.2.0' })], [releases[1]!.mainfile as string, zip({ modid: 'oldlamps', version: '1.1.0' })], [releases[4]!.mainfile as string, zip({ modid: 'famous', version: '1.3.0' })], [`${CDN}/logo.png`, png], [`${CDN}/shot.png`, strToU8('not a picture')]]);
  await site.db.one("insert into mod_ids (identifier, state, official_id) values ('oldlamps', 'reserved', 60), ('famous', 'reserved', 12) on conflict do nothing");
  const mine = await text(b.go('/account/import')); assert.match(mine, /Old Lamps/); assert.match(mine, /A program[\s\S]*Not a mod/); assert.match(mine, /show\/mod\/600"/); assert.doesNotMatch(mine, /Somebody else/); assert.equal((await b.go('/account/import/62')).status, 403); assert.equal((await b.go('/account/import/61')).status, 400);
  const page = await text(b.go('/account/import/60')); for (const x of [/3 of 6 can be imported/, /No supported game version/, /Not a zip/, /No file/, /value="Cosmetics" checked/, /1 image will be copied|2 images will be copied/, /https:\/\/example\.org\/lamps/, /name="source" value="public"[^>]*checked/]) assert.match(page, x); assert.doesNotMatch(page, /evil\.example|name="code" value="\w+"[^>]*checked/);
  assert.equal((await b.go('/account/import/60', { form: { ...FORM, release: ['4'], code: '' } })).status, 400, 'every question needs its answer'); assert.equal((await b.go('/account/import/60', { form: { ...FORM, release: ['2'] } })).status, 400);
  const go = await b.go('/account/import/60', { form: { ...FORM, release: ['4', '3', '5', '6'] } }); assert.equal(go.headers.get('location'), '/account/mods/old-lamps/import?open=1', await go.text()); assert.match(await text(b.go('/account/mods/old-lamps/import')), /0<?.* of 5 files copied[\s\S]*Waiting/); assert.equal((await site.browser().go('/mods/old-lamps')).status, 404, 'a draft until its first file is here');
  await copyAll(); const after = await text(b.go('/account/mods/old-lamps/import')); assert.match(after, /The mod ID famous belongs to another mod/); assert.match(after, /not a PNG/); assert.match(after, /3 of 5 files copied/);
  const p = (await site.db.one("select project_id, status::text, side::text, official_id, downloads, published_at, updated_at, (select version from releases r where r.release_id = p.current_release) as now from projects p where slug = 'old-lamps'"))!; assert.deepEqual([p.status, p.side, p.official_id, Number(p.downloads), p.now, p.published_at.toISOString(), p.updated_at.toISOString()], ['published', 'client', 60, 0, '1.2.0', '2025-03-02T10:00:00.000Z', '2025-04-02T10:00:00.000Z']);
  assert.deepEqual(await site.db.all("select r.version, r.changelog_md, d.code::text from releases r join ai_disclosures d using (release_id) where project_id = $1 order by version_key", [p.project_id]), [{ version: '1.1.0', changelog_md: 'Change 1.1.0', code: 'majority_human' }, { version: '1.2.0', changelog_md: 'Change 1.2.0', code: 'majority_human' }]); assert.equal((await site.db.one('select count(*)::int as n from project_images where project_id = $1', [p.project_id]))!.n, 1);
  assert.equal((await site.browser().go('/api/v2/mods/install-information?gv=1.22.8&ids=oldlamps').then((r) => r.text())).includes('/files/') || (await text(site.browser().go('/api/v2/mods/install-information?gv=1.22.8&ids=oldlamps'))).includes('oldlamps_1.2.0.zip'), true);
  assert.match(await text(site.browser().go('/mods/old-lamps/comments')), new RegExp(`${DB}/show/mod/600"`), 'the page there has a number of its own');
  // Again for what failed, and later for versions that came out since.
  files.set(`${CDN}/shot.png`, png); await b.go('/account/mods/old-lamps/import', { form: {} }); assert.equal(site.later.length, 2); await copyAll(); assert.match(await text(b.go('/account/mods/old-lamps/import')), /4 of 5/);
  mods[0].releases.unshift(release(7, '1.5.0')); files.set(`${DB}/download/7/oldlamps_1.5.0.zip`, zip({ modid: 'oldlamps', version: '1.5.0' })); site.s.cache = memoryCache(); const more = await text(b.go('/account/import/60')); assert.match(more, /Already here/); assert.doesNotMatch(more, /name="summary"/);
  assert.equal((await b.go('/account/import/60', { form: { ...ANSWERS, release: ['7', '4'] } })).status, 303); assert.equal(site.later.length, 1); await copyAll(); const none = await text(b.go('/account/import/60')); assert.match(none, /Nothing to import|1 of 7/); assert.match(none, /Already here/); assert.equal((await site.db.one("select version from releases where release_id = (select current_release from projects where slug = 'old-lamps')"))!.version, '1.5.0');
  // Whoever waits is taken to the mod once everything is here, and stays on the list while something is missing.
  const wait = '/account/mods/old-lamps/import?open=1'; assert.equal((await b.go(wait)).status, 200, 'one failed'); await site.db.one("delete from imports where state = 'failed'"); assert.equal((await b.go(wait)).headers.get('location'), '/mods/old-lamps'); assert.equal((await b.go('/account/mods/old-lamps/import')).status, 200, 'the list can still be read');
  // Nobody else can take it over, and uploading by hand accepts the linked account as proof.
  const { b: thief } = await join('thief2'); assert.equal((await thief.go('/account/import/60')).status, 403); assert.equal((await thief.go('/account/mods/old-lamps/import')).status, 403); mods.push({ modid: 63, assetid: 630, name: 'Second', text: '', owner: 21, type: 'mod', releases: [release(8, '1.0.0', { modidstr: 'second' })] }); site.s.cache = memoryCache();
  const own = await ownershipOf(site.s, { user_id: user } as never, 'second'); assert.equal(own.state === 'official' && own.proved, true); assert.equal(own.state === 'official' && own.url, `${DB}/show/mod/630`); const not = await ownershipOf(site.s, { user_id: (await idOf('thief2'))! } as never, 'second'); assert.equal(not.state === 'official' && not.proved, false);
});
test('a fault that passes is tried again, three times', async () => {
  const p = (await site.db.one("select project_id, owner_id from projects where slug = 'old-lamps'"))!, id = (await site.db.one("insert into imports (project_id, user_id, kind, position, url, file_name) values ($1, $2, 'image', 9, $3, 'late.png') returning import_id", [p.project_id, p.owner_id, `${CDN}/late.png`]))!.import_id as number, state = async () => (await site.db.one('select state, problem from imports where import_id = $1', [id]))!;
  await assert.rejects(copyOne(site.s, id)); assert.equal((await state()).state, 'waiting'); await assert.rejects(copyOne(site.s, id)); await copyOne(site.s, id); assert.deepEqual(await state(), { state: 'failed', problem: 'The file could not be copied.' }); await copyOne(site.s, id); assert.equal((await state()).state, 'failed');
});
