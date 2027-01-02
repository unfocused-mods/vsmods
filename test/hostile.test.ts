// What somebody hostile can send: words, files and names that are made to break something.
import assert from 'node:assert/strict';
import { after, beforeEach, test } from 'node:test';
import { strToU8, zipSync } from 'fflate';
import { removeFiles } from '../src/housekeeping.ts';
import { hex, sha256 } from '../src/lib/bytes.ts';
import { descriptionHtml, plainText, safeMarkdown } from '../src/lib/markdown.ts';
import { crc32 } from '../src/publish/zip.ts';
import { scanPackage } from '../src/publish/scan.ts';
import { memoryCache } from '../src/run/memory.ts';
import { pngOf, start } from './programs.ts';
import { addMod } from './site.ts';

const k = await start(), { site, join, token, api, zip, send, DISCLOSURE, MOD, create, IP } = k, { db } = site;
beforeEach(() => { site.s.cache = memoryCache(); }); after(() => site.close());
const get = async (path: string) => { const r = await site.app.request(path, {}, IP); return { status: r.status, text: await r.text() }; };
const VERSION = { game_versions: ['1.22.0'], disclosure: DISCLOSURE, sexual_content: ['none'] };

test('a comment holds no tag of its writer, however it is written', () => {
  const tags = (t: string) => [...new Set([...safeMarkdown(t).matchAll(/<\/?([a-z\d]+)/gi)].map((m) => m[1]!))].sort().join(' ');
  for (const t of ['a <script> <form/id="x"/action="/follow"/method="post"><button/formnovalidate>Press</button></form>', '<form action="/follow" method="post"><input name=a></form>', '<pre>\n<form/action=/follow>', 'a <style> <div/style="position:fixed;inset:0">', '<!-- --><img src=x onerror=alert(1)>',
    '<textarea><form/action="/x">', '`<script>` <button/form="x">', 'x <iframe> <a/href="javascript:alert(1)">y</a>', '[a <form/id=x>](https://example.org)', '<a href="https://example.org">x</a>', '| a <form/id=x> |\n|---|\n| <button/form=x> |', '<?php <form/id=x> ?>', '<![CDATA[ <form/id=x> ]]>'])
    assert.doesNotMatch(tags(t), /form|button|input|img|script|style|div|iframe|textarea|svg/, t);
  assert.equal(safeMarkdown('<b>x</b>'), '<p>&lt;b&gt;x&lt;/b&gt;</p>\n'); assert.doesNotMatch(safeMarkdown('[x](javascript:alert(1)) [y](data:text/html,1)'), /href/); assert.match(safeMarkdown('![a](https://example.org/a.png)'), /^<p><a href="https:\/\/example\.org\/a\.png"[^>]*>a<\/a>/);
  assert.match(safeMarkdown('# A\n\n**b** _c_ ~~d~~ `e <f>`\n\n- [x] g\n- h\n\n3. i\n\n> j\n\n```js\nk < l\n```\n\n| m | n |\n|:-:|--:|\n| o | p |\n\n---\n\nhttps://example.org/?a=1&b=2'), new RegExp(['<h4>A</h4>', '<strong>b</strong> <em>c</em> <del>d</del> <code>e &lt;f&gt;</code>', '<ul>\\n<li><input checked="" disabled="" type="checkbox"> g</li>', '<ol start="3">', '<blockquote>\\n<p>j</p>',
    '<pre><code class="language-js">k &lt; l', '<th align="center">m</th>\\n<th align="right">n</th>', '<hr>', '<a href="https://example\\.org/\\?a=1&#38;b=2" target="_blank" rel="noopener noreferrer nofollow ugc">'].join('[\\s\\S]*')));
});

test('a text made of thousands of marks is shown, and quickly', async () => {
  const from = performance.now();
  for (const m of ['> ', '- ', '1. ', '>- ', '*a ', '**a *b ', '[', '![', '[a](', '~~a ', '`', '<', '<!-- ', '<script ', '<a ', '|a']) for (const n of [10_000, 60_000]) { const t = m.repeat(n / m.length); if (n === 10_000) assert.ok(safeMarkdown(t), m); assert.ok(descriptionHtml(t, 'markdown'), m); plainText(t); }
  assert.ok(performance.now() - from < 20_000, 'takes too long');
  assert.match(safeMarkdown('> > > deep'), /<blockquote>\n<blockquote>\n<blockquote>/); assert.equal(plainText('<p>One<br>two</p><script>x()</script><!-- y --> <b>3</b> < 4'), 'One\ntwo\n3 < 4');
  const { b } = await join('deepwriter'), { project } = await addMod(site, 'deepmod'); const deep = '> '.repeat(4990) + 'x';
  assert.equal((await b.go('/mods/deepmod/comments', { form: { body: deep, kind: 'comment' } })).status, 303); await db.one('update releases set changelog_md = $2 where project_id = $1', [project, deep]); await db.one("update projects set body = $2, body_format = 'markdown' where project_id = $1", [project, deep]);
  for (const at of ['/mods/deepmod', '/mods/deepmod/versions', '/api/v1/mods/deepmod', '/api/mod/deepmod']) assert.equal((await get(at)).status, 200, at);
});

test('a file is served while a version has it, and never because somebody sent it', async () => {
  const { b } = await join('filer'), t = await token(b), at = async (x: Uint8Array, name: string) => `/files/${hex(await sha256(x))}/${name}`;
  const exe = zipSync({ 'modinfo.json': strToU8(JSON.stringify({ type: 'content', modid: 'dropper', name: 'D', version: '1.0.0', dependencies: { game: '1.22.0' } })), 'run.exe': strToU8('MZ') }), u = await api(t, 'POST', '/uploads?name=dropper.zip', exe);
  assert.equal((await api(t, 'POST', '/mods', { ...MOD, name: 'Dropper', upload: u.j.upload })).status, 400); assert.equal((await get(await at(exe, 'dropper.zip'))).status, 404);
  // Refused only when it was about to be written: the file goes away again, unless a version has it.
  await create(t, 'filelamp'); const again = zip({ modid: 'filelamp', extra: 1 }), up = async (x: Uint8Array, name: string) => (await api(t, 'POST', `/uploads?name=${name}`, x)).j.upload as string; assert.equal((await api(t, 'POST', '/mods/filelamp/versions', { ...VERSION, upload: await up(again, 'again.zip') })).status, 409);
  const key = (await at(again, 'again.zip')).slice(1); assert.equal((await get(`/${key}`)).status, 404); assert.ok(await site.s.files.open(key).then((f) => f?.body.cancel().then(() => true))); await removeFiles(site.s); assert.equal(await site.s.files.open(key), null);
  const first = await at(zip({ modid: 'filelamp', name: 'Lamps' }), 'lamps.zip'); assert.equal((await get(first)).status, 200); assert.equal((await api(t, 'POST', '/mods/filelamp/versions', { ...VERSION, upload: await send(t, { modid: 'filelamp' }) })).status, 409); await removeFiles(site.s); assert.equal((await get(first)).status, 200, 'the same file again takes nothing away');
  // A blocked version does not come back under another name.
  await db.one("update releases set state = 'blocked', retraction = 'Malware' where identifier = 'filelamp'"); await api(t, 'POST', '/mods/filelamp/versions', { ...VERSION, upload: await up(zip({ modid: 'filelamp' }), 'back.zip') }); for (const name of ['lamps.zip', 'back.zip']) assert.equal((await get(await at(zip({ modid: 'filelamp' }), name))).status, 404);
  const pic = pngOf(480, 320), image = `/images/${hex(await sha256(pic))}.png`; await site.s.files.put(image.slice(1), pic, 1000); assert.equal((await get(image)).status, 404); await create(t, 'piclamp'); assert.equal((await api(t, 'POST', '/mods/piclamp/images', pic)).status, 201); assert.equal((await get(image)).status, 200);
});
test('a file that is stored again while the old one is being removed stays', async () => {
  const { b } = await join('racer'), t = await token(b), upload = await send(t, { modid: 'racelamp' }), key = `files/${hex(await sha256(zip({ modid: 'racelamp' })))}/lamps.zip`; await db.one('insert into file_removals (object_key) values ($1)', [key]);
  const [made] = await Promise.all([api(t, 'POST', '/mods', { ...MOD, name: 'Race Lamp', upload }), removeFiles(site.s)]); assert.equal(made.status, 201, made.text); await removeFiles(site.s); assert.equal((await get(`/${key}`)).status, 200);
});

test('a mod cannot take the number of another', async () => {
  const { b } = await join('numbers'), t = await token(b), a = await create(t, 'goodlamp'), list = JSON.parse((await get('/api/mods')).text).mods as { modid: number; modidstrs: string[] }[], n = list.find((m) => m.modidstrs.includes('goodlamp'))!.modid, named = async () => JSON.parse((await get(`/api/mod/${n}`)).text).mod.name; assert.equal(await named(), a.name ?? 'goodlamp');
  const r = await create(t, 'badlamp', { name: String(n) }); assert.equal(r.slug, `mod-${n}`); assert.equal(await named(), 'goodlamp'); assert.match((await api(t, 'POST', '/uploads?name=a.zip', zip({ modid: String(n) }))).text, /needs a letter/);
  await addMod(site, String(n)); assert.equal(await named(), 'goodlamp', 'one that is here already does not either');
});

test('a zip that unpacks to more than it says is refused at once', async () => {
  // One block: 258 bytes for every two bits, so 1 MB holds a gigabyte.
  const block = (bytes: number): Uint8Array => {
    const head: number[] = [], put = (v: number, n: number) => { for (let i = 0; i < n; i++) head.push(v >> i & 1); }, code = (s: string) => { for (const c of s) head.push(Number(c)); };
    put(1, 1); put(2, 2); put(29, 5); put(1, 5); put(14, 4); for (const s of [16, 17, 18, 0, 8, 7, 9, 6, 10, 5, 11, 4, 12, 3, 13, 2, 14, 1]) put([0, 1, 2, 18].includes(s) ? 2 : 0, 3);
    code('10'); code('11'); put(127, 7); code('11'); put(106, 7); code('10'); code('11'); put(17, 7); code('01'); code('01'); code('01'); code('10'); const b = new Uint8Array(bytes); head.forEach((x, i) => { b[i >> 3]! |= x << (i & 7); }); b[bytes - 1] = 0xc0; return b;
  };
  const pack = (packed: Uint8Array, size: number): Uint8Array => {
    const name = strToU8('modinfo.json'), loc = Buffer.alloc(30), cen = Buffer.alloc(46), end = Buffer.alloc(22), at = 42 + packed.length; loc.writeUInt32LE(0x04034b50, 0); loc.writeUInt16LE(20, 4); loc.writeUInt16LE(8, 8); loc.writeUInt32LE(packed.length, 18); loc.writeUInt32LE(size, 22); loc.writeUInt16LE(12, 26);
    cen.writeUInt32LE(0x02014b50, 0); cen.writeUInt16LE(20, 4); cen.writeUInt16LE(20, 6); cen.writeUInt16LE(8, 10); cen.writeUInt32LE(crc32(new Uint8Array(size)), 16); cen.writeUInt32LE(packed.length, 20); cen.writeUInt32LE(size, 24); cen.writeUInt16LE(12, 28); end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(1, 8); end.writeUInt16LE(1, 10); end.writeUInt32LE(58, 12); end.writeUInt32LE(at, 16);
    return new Uint8Array(Buffer.concat([loc, name, packed, cen, name, end]));
  };
  for (const size of [200, 200_000]) { const z = pack(block(1024 * 1024), size), from = performance.now(); await assert.rejects(scanPackage(async (a, n) => z.slice(a, a + n), z.length), /damaged/); assert.ok(performance.now() - from < 1000, `${size}: it was unpacked`); }
});
