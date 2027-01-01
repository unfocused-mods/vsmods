import assert from 'node:assert/strict';
import { test } from 'node:test';
import { zipSync, strToU8, type Zippable } from 'fflate';
import { parseLooseJson } from '../src/lib/loose-json.ts';
import { compareVersions, formatVersion, parseVersion } from '../src/lib/version.ts';
import { scanPackage } from '../src/publish/scan.ts';

const INFO = { type: 'code', modid: 'lanterns', name: 'Lanterns', version: '1.2.0', side: 'Client', dependencies: { game: '1.22.0', commonlib: '2.0.0', other: '*' } };
const scan = (zip: Uint8Array) => scanPackage(async (at, n) => zip.subarray(at, at + n), zip.length), pack = (more: Zippable = {}, info: unknown = INFO) => zipSync({ 'modinfo.json': strToU8(typeof info === 'string' ? info : JSON.stringify(info)), ...more });
const patched = (zip: Uint8Array, find: string, to: string, times = 9) => { const s = Buffer.from(zip); for (let at = s.indexOf(find); at >= 0 && times--; at = s.indexOf(find, at + 1)) s.write(to, at, 'latin1'); return new Uint8Array(s); };

test('reads modinfo.json', async () => {
  const i = await scan(pack({ 'assets/lanterns/a.json': strToU8('{}') }));
  assert.deepEqual([i.id, i.name, i.version, i.side, i.game, i.compiled, i.files], ['lanterns', 'Lanterns', '1.2.0', 'client', '1.22.0', false, 2]);
  assert.deepEqual(i.dependencies.map((d) => [d.id, d.version]), [['commonlib', '2.0.0'], ['other', '']]);
  for (const modid of ['PipeLeaf', 'combat-overhaul', 'TA_plains', '118hair', 'NoBells-1.0.0']) { const x = await scan(pack({}, { ...INFO, modid, dependencies: { 'Big_Lib': '1.0.0', 'bad id': '' } })); assert.deepEqual([x.id, x.spelled, x.dependencies], [modid.toLowerCase(), modid, [{ id: 'big_lib', spelled: 'Big_Lib', version: '1.0.0' }]]); }
  assert.equal((await scan(pack({ 'Lanterns.DLL': new Uint8Array(9) }))).compiled, true);
});
test('reads it the way authors write it', async () => {
  const i = await scan(pack({}, "\uFEFF{ // mine\n 'Type': \"content\", Name: \"Big 'Chests' 2\", /* v */ \"Version\": \"0.1.0-pre.3\", Dependencies: { game: '*', }, }"));
  assert.deepEqual([i.id, i.type, i.version, i.side, i.game], ['bigchests2', 'content', '0.1.0-pre.3', 'both', '']);
  for (const bad of ['', '{', '{"a":1', '{"a" 1}', '[1,,2]', '{"a":1} x', '"\\u12"', '{a:nope}', '/* x', '['.repeat(80)]) assert.throws(() => parseLooseJson(bad), SyntaxError, bad);
  assert.equal(({} as any).x, undefined); assert.equal((parseLooseJson('{"__proto__":{"x":1}}') as any).x, undefined);
});
test('lists the programs and scripts in a mod', async () => {
  const x = await scan(pack({ 'native/Setup.EXE': new Uint8Array(3), 'tools\\warm up.ps1': new Uint8Array(3), 'assets/exe.json': new Uint8Array(3), 'b.exe.txt': new Uint8Array(3) })); assert.deepEqual([...x.programs].sort(), ['native/Setup.EXE', 'tools/warm up.ps1']); assert.equal(x.compiled, true);
  const y = await scan(pack({ 'run.bat': new Uint8Array(3) })); assert.deepEqual([y.programs, y.compiled], [['run.bat'], false], 'a script is its own source'); assert.deepEqual((await scan(pack())).programs, []);
});
test('refuses what it should', async () => {
  const no = (zip: Uint8Array, why: RegExp) => assert.rejects(scan(zip), (e: Error) => { assert.match(e.message, why); return true; });
  await no(strToU8('not a zip at all, only words'), /not a zip/); await no(new Uint8Array(), /not a zip/);
  await no(zipSync({ 'a.txt': strToU8('x') }), /no modinfo\.json/); await no(zipSync({ 'Lanterns/modinfo.json': strToU8('{}') }), /is in Lanterns\. It has to be at the top/);
  await no(pack({}, { ...INFO, version: '1.2' }), /has to look like/); for (const modid of ['Big Mod', '_mod', '-mod', 'a/b', 'mod:x', 'é', 'x'.repeat(65)]) await no(pack({}, { ...INFO, modid }), /starts with a letter or a digit/); for (const modid of ['game', 'Survival', 'CREATIVE']) await no(pack({}, { ...INFO, modid }), /part of the game/); await no(pack({}, '{ nope'), /line 1/);
  await no(pack({ '../evil.txt': new Uint8Array(3) }), /not allowed/); await no(pack({ 'a/../../b': new Uint8Array(3) }), /not allowed/); await no(pack({ '/etc/x': new Uint8Array(3) }), /not allowed/);
  assert.equal((await scan(pack({ 'assets\\old\\': new Uint8Array(0), 'assets\\old\\b.txt': new Uint8Array(3) }))).files, 2, 'some Windows tools pack like this'); for (const x of ['..\\b.txt', 'a\\..\\..\\b.txt', '\\b.txt', 'a\\\\b.txt', 'C:\\b.txt']) await no(pack({ [x]: new Uint8Array(3) }), /not allowed/); await no(pack({ 'a\\b.txt': new Uint8Array(3), 'a/b.txt': new Uint8Array(3) }), /twice/); await no(pack({ 'c:x': new Uint8Array(3) }), /not allowed/); await no(pack({ 'A.txt': new Uint8Array(3), 'a.txt': new Uint8Array(3) }), /twice/);
  await no(pack({ 'zeros.bin': new Uint8Array(60 * 1024 ** 2) }), /far more/);
  const good = pack(), extra = new Uint8Array(good.length + 5); extra.set(good, 5); await no(extra, /extra data/);
  await no(good.subarray(0, good.length - 1), /not a zip/); await no(patched(pack({}, INFO), 'modinfo.json', 'xodinfo.json', 1), /two names/);
  const flip = pack({ 'zz.txt': [strToU8('hello hello'), { level: 0 }] }, INFO); flip[45] = flip[45]! ^ 255; await no(flip, /damaged|JSON|line/);
});
test('versions sort as the game sorts them', () => {
  const v = ['1.2.0', '1.10.0', '1.2.0-rc.2', '1.2.0-dev.9', '1.2.0-rc.10', '1.2.0-pre.1', '20240101.0.0'].map((x) => parseVersion(x)!).sort(compareVersions).map(formatVersion);
  assert.deepEqual(v, ['1.2.0-dev.9', '1.2.0-pre.1', '1.2.0-rc.2', '1.2.0-rc.10', '1.2.0', '1.10.0', '20240101.0.0']);
  for (const bad of ['1.2', '1.2.3.4', 'v1.2.3', '1.2.3-beta.1', '1.2.3-rc1', ' 1.2.3', '1.2.3\n', '99999999999.0.0']) assert.equal(parseVersion(bad), null, bad);
});
