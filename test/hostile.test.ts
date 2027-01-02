// What somebody hostile can send: words, files and names that are made to break something.
import assert from 'node:assert/strict';
import { after, beforeEach, test } from 'node:test';
import { strToU8, zipSync } from 'fflate';
import { removeFiles } from '../src/housekeeping.ts';
import { hex, sha256 } from '../src/lib/bytes.ts';
import { descriptionHtml, plainText, safeMarkdown } from '../src/lib/markdown.ts';
import { crc32 } from '../src/publish/zip.ts';
import { addPicture, freeSlug } from '../src/publish/publish.ts';
import { scanPackage } from '../src/publish/scan.ts';
import { memoryCache } from '../src/run/memory.ts';
import { pngOf, start } from './programs.ts';
import { addComment, addMod } from './site.ts';

const { site, IP } = await start(), { db } = site;
beforeEach(() => { site.s.cache = memoryCache(); }); after(() => site.close());
const get = async (path: string) => { const r = await site.app.request(path, {}, IP); return { status: r.status, text: await r.text() }; };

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
  const { project } = await addMod(site, 'deepmod'), deep = '> '.repeat(4990) + 'x'; await addComment(site, project, deep); await db.one('update releases set changelog_md = $2 where project_id = $1', [project, deep]); await db.one("update projects set body = $2, body_format = 'markdown' where project_id = $1", [project, deep]);
  for (const at of ['/mods/deepmod', '/mods/deepmod/versions', '/api/v1/mods/deepmod', '/api/mod/deepmod']) assert.equal((await get(at)).status, 200, at);
});

const stream = (b: Uint8Array) => new Response(b as BodyInit).body!;
test('what is stored is served while something here uses it', async () => {
  const { project } = await addMod(site, 'filelamp'), key = `files/${'ab'.repeat(32)}/lamps.zip`, { put } = site.s.files; await put.call(site.s.files, key, strToU8('PK'), 1000); assert.equal((await get(`/${key}`)).status, 404);
  await db.one('update release_files set object_key = $2 where release_id = (select release_id from releases where project_id = $1)', [project, key]); assert.equal((await get(`/${key}`)).status, 200, 'a copy from before, until the next sync'); await db.one("update releases set state = 'blocked', retraction = 'Malware' where project_id = $1", [project]); assert.equal((await get(`/${key}`)).status, 404);
  const pic = pngOf(480, 320), image = `images/${hex(await sha256(pic))}.png`; await put.call(site.s.files, image, pic, 1000); assert.equal((await get(`/${image}`)).status, 404); await addPicture(site.s, project, stream(pic)); assert.equal((await get(`/${image}`)).status, 200);
});
test('an image that is stored again while the old one is being removed stays', async () => {
  const { project } = await addMod(site, 'racelamp'), pic = pngOf(500, 320), key = `images/${hex(await sha256(pic))}.png`; await db.one('insert into file_removals (object_key) values ($1)', [key]);
  await Promise.all([addPicture(site.s, project, stream(pic)), removeFiles(site.s)]); await removeFiles(site.s); assert.equal((await get(`/${key}`)).status, 200);
});

test('a mod cannot take the number of another', async () => {
  await addMod(site, 'goodlamp'); const n = (JSON.parse((await get('/api/mods?text=goodlamp')).text).mods as { modid: number; modidstrs: string[] }[]).find((m) => m.modidstrs.includes('goodlamp'))!.modid, named = async () => JSON.parse((await get(`/api/mod/${n}`)).text).mod.name; assert.equal(await named(), 'goodlamp');
  assert.equal(await freeSlug(db, String(n), 'badlamp'), `mod-${n}`); const z = zipSync({ 'modinfo.json': strToU8(JSON.stringify({ type: 'content', modid: String(n), name: 'N', version: '1.0.0' })) }); await assert.rejects(scanPackage(async (a, k) => z.slice(a, a + k), z.length), /needs a letter/);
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
