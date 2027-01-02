// What a stock 1.22 client and server ask for, and what they are told.
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { addMod, makeSite, ORIGIN, type Site } from './site.ts';

// The official site's own answers, recorded on 30 December 2026.
const OFFICIAL: Record<string, unknown> = {
  betterruins: { recommendedUpgrade: '0.6.6', fileName: 'BetterRuinsv0.6.6.zip', fileUrl: '/download/154555/BetterRuinsv0.6.6.zip' },
  nosuchmodxyz: { errorCode: 4041 },
  commonlib: { fileName: 'CommonLib_v1.18.0-rc.1_v2.0.0.zip', fileUrl: '/download/10139/CommonLib_v1.18.0-rc.1_v2.0.0.zip' },
  climber: { fileName: '..\\..\\Start Menu\\evil.zip', fileUrl: '/download/1/x.zip' },
  elsewhere: { fileName: 'a.zip', fileUrl: 'https://evil.example/a.zip' },
  program: { fileName: 'a.exe', fileUrl: '/download/1/a.exe' },
  hidden: { fileName: 'hidden_2.0.0.zip', fileUrl: '/download/5/hidden_2.0.0.zip' },
  linkonly: { fileName: 'linkonly_9.0.0.zip', fileUrl: '/download/6/linkonly_9.0.0.zip' },
};
let site: Site, up = true, mods: Record<string, Awaited<ReturnType<typeof addMod>>> = {};
const ask = async (query: string) => { const r = await site.app.request(`/api/v2/mods/install-information?${query}`); return { status: r.status, ...await r.json() as { error?: string; data?: Record<string, any> } }; };

before(async () => {
  site = await makeSite((url) => {
    if (!up) throw new Error('down');
    return Response.json({ data: Object.fromEntries(url.searchParams.get('ids')!.split(',').map((x) => [x.split('@')[0], OFFICIAL[x.split('@')[0]!]])) });
  });
  mods.lanterns = await addMod(site, 'lanterns', { versions: [
    { v: '1.0.0', games: ['1.21.6'] }, { v: '1.1.0', games: ['1.22.7'] }, { v: '1.2.0', games: ['1.22.9'] }, { v: '1.3.0-rc.1', games: ['1.22.7'] },
    { v: '1.0.5', games: ['1.22.7'], state: 'retracted', why: 'Eats chests' }, { v: '1.0.6', games: ['1.22.7'], state: 'blocked', why: 'Malware' }] });
  mods.hidden = await addMod(site, 'hidden', { status: 'private' });
  mods.link = await addMod(site, 'linkonly'); mods.ours = await addMod(site, 'onlyhere', { status: 'private', official: null });
  await addMod(site, 'shut', { status: 'locked' });
});
after(() => site.close());

test('the newest finished release for this game version, or an earlier patch of it', async () => {
  const { data } = await ask('gv=1.22.8&ids=lanterns');
  assert.deepEqual(data!.lanterns, { recommendedUpgrade: '1.1.0', fileName: 'lanterns_1.1.0.zip', fileUrl: `/download/${mods.lanterns!.files['1.1.0']}/lanterns_1.1.0.zip` });
  assert.equal((await ask('gv=1.22.9&ids=lanterns')).data!.lanterns.recommendedUpgrade, '1.2.0');
  assert.equal((await ask('gv=1.21.7&ids=lanterns')).data!.lanterns.recommendedUpgrade, '1.0.0');
  assert.deepEqual((await ask('gv=1.4.8&ids=lanterns')).data!.lanterns, { errorCode: 4041 });
});
test('a named version, with an upgrade when there is one', async () => {
  const old = (await ask('gv=1.22.8&ids=lanterns@1.0.0')).data!.lanterns, rc = (await ask('gv=1.22.8&ids=lanterns@1.3.0-rc.1')).data!.lanterns;
  assert.equal(old.fileName, 'lanterns_1.0.0.zip'); assert.equal(old.recommendedUpgrade, '1.1.0');
  assert.equal(rc.fileName, 'lanterns_1.3.0-rc.1.zip'); assert.equal(rc.recommendedUpgrade, undefined);
  assert.deepEqual((await ask('gv=1.22.8&ids=lanterns@99.0.0')).data!.lanterns, { errorCode: 4041 });
});
test('retracted and blocked releases', async () => {
  const q = 'gv=1.22.8&ids=lanterns@';
  assert.deepEqual((await ask(`${q}1.0.5`)).data!.lanterns, { errorCode: 4101, retractionReason: 'Eats chests', recommendedUpgrade: '1.1.0' });
  assert.equal((await ask(`${q}1.0.5&ignore-retractions=1`)).data!.lanterns.fileName, 'lanterns_1.0.5.zip');
  assert.equal((await ask(`${q}1.0.6`)).data!.lanterns.errorCode, 4102);
  const forced = (await ask(`${q}1.0.6&ignore-retractions=1`)).data!.lanterns;
  assert.equal(forced.errorCode, 4032); assert.equal(forced.fileUrl, undefined);
  assert.equal((await ask('gv=1.22.8&ids=shut')).data!.shut.errorCode, 4102);
});
test('malformed requests get the official answers', async () => {
  assert.deepEqual(await ask('ids=lanterns'), { status: 400, error: 'All requested ids are malformed.', data: { lanterns: { errorCode: 4002 } } });
  assert.deepEqual(await ask('gv=1.22.8'), { status: 400, error: 'Missing ids.' });
  assert.deepEqual(await ask('gv=&ids=lanterns'), { status: 200, error: 'Add the game version: /moddb install lanterns 1.22.9' });
  assert.equal((await ask('gv=&ids=lanterns@1.1.0')).data!.lanterns.fileName !== undefined, true);
  assert.equal((await ask('gv=latest&ids=lanterns')).error, 'Invalid game version.');
  assert.equal((await ask('gv=1.22.8&ids=lanterns@@,linkonly')).data!.lanterns.errorCode, 4001);
  assert.equal((await ask('gv=1.22.8&hosted-mode=1&ids=lanterns')).data!.lanterns.errorCode, 4031);
  assert.deepEqual(Object.keys((await ask('gv=1.22.8&ids=__proto__,linkonly')).data!), ['linkonly']);
});
test('what is not shown here is the Mod DB\'s to answer', async () => {
  const { data } = await ask('gv=1.22.8&ids=hidden,linkonly,onlyhere');
  assert.equal(data!.hidden.fileUrl, 'https://mods.vintagestory.at/download/5/hidden_2.0.0.zip'); assert.equal(data!.linkonly.fileUrl, `/download/${mods.link!.files['1.0.0']}/linkonly_1.0.0.zip`); assert.deepEqual(data!.onlyhere, { errorCode: 4041 }, 'it never had this one');
  assert.equal((await ask('gv=1.22.8&ids=linkonly@9.0.0')).data!.linkonly.fileUrl, 'https://mods.vintagestory.at/download/6/linkonly_9.0.0.zip', 'a version whose author has not answered yet'); assert.equal((await site.app.request('/api/mod/hidden')).headers.get('location'), 'https://mods.vintagestory.at/api/mod/hidden');
});
test('mods that are not here come from the official site, checked', async () => {
  const { data } = await ask('gv=1.22.8&ids=lanterns,betterruins,nosuchmodxyz,commonlib@2.0.0,climber,elsewhere,program');
  assert.equal(data!.betterruins.fileUrl, 'https://mods.vintagestory.at/download/154555/BetterRuinsv0.6.6.zip'); assert.equal(data!.betterruins.recommendedUpgrade, '0.6.6');
  assert.deepEqual(data!.nosuchmodxyz, { errorCode: 4041 }); assert.equal(data!.commonlib.fileName, 'CommonLib_v1.18.0-rc.1_v2.0.0.zip');
  assert.ok(!/[\\/]|^\./.test(data!.climber.fileName), data!.climber.fileName);
  assert.deepEqual(data!.elsewhere, { errorCode: 4041 }); assert.deepEqual(data!.program, { errorCode: 4041 });
  assert.ok(!site.asked.at(-1)!.search.includes('lanterns'), 'a mod that is here is not asked about');
  const before = site.asked.length; await ask('gv=1.22.8&ids=betterruins'); assert.equal(site.asked.length, before, 'the answer is kept');
});
test('when the official site is down, that is what is said, never "not found"', async () => {
  up = false;
  const r = await ask('gv=1.22.8&ids=lanterns,betterruins,neverseen'); up = true;
  assert.equal(r.status, 200); assert.match(r.error!, /did not answer/);
  assert.equal(r.data!.betterruins.recommendedUpgrade, '0.6.6', 'kept answers still work'); assert.equal(r.data!.lanterns.recommendedUpgrade, '1.1.0'); assert.deepEqual(r.data!.neverseen, {});
});
test('game versions as the game reads them', async () => {
  const { statuscode, gameversions } = await (await site.app.request('/api/gameversions')).json() as any;
  assert.equal(statuscode, 200); assert.ok(gameversions.every((v: any) => /^v\d/.test(v.name) && Number.isInteger(v.tagid) && Math.abs(v.tagid) < 2 ** 31));
});
test('the in-game search', async () => {
  const find = async (q: string) => (await (await site.app.request(`/api/mods?${q}`)).json() as any).mods as any[], [m] = await find('text=lanter&limit=100');
  assert.deepEqual(m.modidstrs, ['lanterns']); assert.equal(m.type, 'mod'); assert.equal(m.modid, 1_000_000_000 + Number(mods.lanterns!.project), 'not to be taken for a number of the Mod DB'); assert.ok(m.modid < 2 ** 31); assert.equal(typeof m.author, 'string');
  assert.deepEqual((await find('text=')).map((x) => x.urlalias).sort(), ['lanterns', 'linkonly'], 'private and locked mods are not listed');
  const { gameversions } = await (await site.app.request('/api/gameversions')).json() as any, tag = (v: string) => gameversions.find((x: any) => x.name === v).tagid;
  assert.equal((await find(`gv[]=${tag('v1.21.6')}`)).length, 1); assert.equal((await find('gv[]=9999')).length, 0);
});
test('a download is counted once an hour for one address, and redirected', async () => {
  const b = site.browser(), url = `/download/${mods.lanterns!.files['1.1.0']}/lanterns_1.1.0.zip`, r = await b.go(url); await b.go(url);
  assert.equal(r.status, 302); assert.match(r.headers.get('location')!, /^https:\/\/mods\.vintagestory\.at\/download\/\d+\/lanterns_1\.1\.0\.zip$/, 'where the Mod DB counts it');
  await site.counter.flush();
  assert.equal(Number((await site.db.one('select downloads from projects where project_id = $1', [mods.lanterns!.project]))!.downloads), 0, 'the number that is shown comes from the Mod DB');
  assert.deepEqual((await site.db.all('select source, downloads from download_daily')), [{ source: 'game', downloads: 1 }]);
  assert.equal((await b.go(`/download/${mods.lanterns!.files['1.0.6']}/x.zip`)).status, 404, 'a blocked file is not served');
  assert.equal((await b.go(`/download/${mods.hidden!.files['1.0.0']}/x.zip`)).status, 404, 'nor a private one');
  assert.equal((await b.go('/download/abc/x.zip')).status, 404);
});
test('one mod by id, and by redirect when it is not here', async () => {
  const { mod } = await (await site.app.request('/api/mod/lanterns')).json() as any;
  assert.deepEqual(mod.releases.map((r: any) => r.modversion), ['1.3.0-rc.1', '1.2.0', '1.1.0', '1.0.0']);
  // Every field that the Mod DB has, with full links.
  for (const k of ['modid', 'assetid', 'name', 'text', 'author', 'urlalias', 'logofilename', 'logofile', 'logofiledb', 'homepageurl', 'sourcecodeurl', 'trailervideourl', 'issuetrackerurl', 'wikiurl', 'downloads', 'follows', 'trendingpoints', 'comments', 'side', 'type', 'created', 'lastreleased', 'lastmodified', 'tags', 'releases', 'screenshots']) assert.ok(k in mod, k);
  const r = mod.releases[2]; for (const k of ['releaseid', 'mainfile', 'filename', 'fileid', 'downloads', 'tags', 'modidstr', 'modversion', 'created', 'changelog']) assert.ok(k in r, k); assert.equal(r.mainfile, `${ORIGIN}/download/${mods.lanterns!.files['1.1.0']}/lanterns_1.1.0.zip`);
  assert.equal((await site.browser().go(`/download/${r.fileid}/x.zip`)).status, 302); assert.equal((await (await site.app.request(`/api/mod/${mod.modid}`)).json() as any).mod.urlalias, 'lanterns'); assert.equal((await site.app.request('/api/mod/1999999999')).status, 404);
  await site.db.one('update projects set official_id = 77 where project_id = $1', [mods.lanterns!.project]); assert.equal((await (await site.app.request('/api/mod/77')).json() as any).mod.urlalias, 'lanterns', 'the number it has there');
  for (const x of ['betterruins', '1', mods.lanterns!.project]) assert.equal((await site.app.request(`/api/mod/${x}`)).headers.get('location'), `https://mods.vintagestory.at/api/mod/${x}`);
});
test('what versions up to 1.21 ask for, and how', async () => {
  const ask = (path: string) => site.app.request(path, { method: 'POST' }, { ip: '203.0.113.9' }), id = mods.lanterns!.files['1.1.0']!, m = await (await ask('/api/mod/lanterns')).json() as any; assert.equal(m.statuscode, 200); const r = m.mod.releases.find((x: any) => x.modversion === '1.1.0');
  assert.equal(((await (await ask('/api/gameversions')).json()) as any).statuscode, 200); assert.ok(((await (await ask('/api/mods?text=lantern&sortby=downloads&limit=5')).json()) as any).mods.length > 0); assert.equal((await ask('/api/mod/nosuchmod')).headers.get('location'), 'https://mods.vintagestory.at/api/mod/nosuchmod');
  const own = await site.app.request(`/download?fileid=${r.fileid}`); assert.equal(own.headers.get('location'), `/download/${r.fileid}`); assert.match((await site.app.request(`/download/${r.fileid}`)).headers.get('location')!, /^https:\/\/mods\.vintagestory\.at\/download\/.*1\.1\.0\.zip$/); assert.equal((await site.app.request('/download?fileid=154555')).headers.get('location'), 'https://mods.vintagestory.at/download?fileid=154555'); for (const bad of ['x', '-1', '', '1.5']) assert.equal((await site.app.request(`/download?fileid=${bad}`)).status, 404); void id;
});
test('the guide, its banner until it is hidden, and a button only where the game would find the mod', async () => {
  const b = site.browser(), page = async (u: string) => (await b.go(u)).text(); assert.match(await page('/'), /href="\/setup">Set up</); const guide = await page('/setup'); for (const x of ['.clientconfig modDbUrl http://localhost:8787/', '&quot;ModDbUrl&quot;: &quot;http://localhost:8787/&quot;,', '.clientconfig modDbUrl https://mods.vintagestory.at/']) assert.ok(guide.includes(x), x);
  assert.equal((await b.go('/setup/hide', { form: {} })).headers.get('location'), '/'); assert.doesNotMatch(await page('/'), /Set up</); const slug = async (id: string) => (await site.db.one('select slug::text from projects where project_id = $1', [mods[id]!.project]))!.slug as string, at = await slug('lanterns'); assert.match(await page(`/mods/${at}`), /href="vintagestorymodinstall:\/\/lanterns@[\d.]+"/);
  await site.db.one("update releases set state = 'retracted', retraction = 'Broken' where project_id = $1 and version = '1.0.0'", [mods.lanterns!.project]); assert.doesNotMatch(await page(`/mods/${at}/versions`), /vintagestorymodinstall:\/\/lanterns@1\.0\.0"/);
});
