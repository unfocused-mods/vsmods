// Writes the icons and the logo as files, from the drawing in src/pages/logo.ts.
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { crc32, deflateSync } from 'node:zlib';
import { files, iconInk } from '../src/pages/logo.ts';

const PUBLIC = fileURLToPath(new URL('../public', import.meta.url));
/** A picture in two colours, yellow and ink, each pixel of the drawing scale by scale. */
function png(drawn: 16 | 32, scale: number): Buffer {
  const size = drawn * scale, row = Math.ceil(size / 8), raw = Buffer.alloc((row + 1) * size);
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) if (iconInk(drawn, Math.floor(x / scale), Math.floor(y / scale))) raw[y * (row + 1) + 1 + (x >> 3)]! |= 0x80 >> (x & 7);
  const part = (type: string, data: Buffer) => { const b = Buffer.concat([Buffer.from(type), data]), n = Buffer.alloc(4), c = Buffer.alloc(4); n.writeUInt32BE(data.length); c.writeUInt32BE(crc32(b)); return Buffer.concat([n, b, c]); };
  const head = Buffer.alloc(13); head.writeUInt32BE(size, 0); head.writeUInt32BE(size, 4); head.set([1, 3, 0, 0, 0], 8);
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), part('IHDR', head), part('PLTE', Buffer.from([0xff, 0xe1, 0, 0x11, 0x11, 0x11])), part('IDAT', deflateSync(raw, { level: 9 })), part('IEND', Buffer.alloc(0))]);
}
function ico(l: [number, Buffer][]): Buffer {
  const head = Buffer.alloc(6 + 16 * l.length); head.writeUInt16LE(1, 2); head.writeUInt16LE(l.length, 4); let at = head.length;
  l.forEach(([n, b], i) => { const o = 6 + 16 * i; head.set([n, n, 2, 0], o); head.writeUInt16LE(1, o + 4); head.writeUInt16LE(1, o + 6); head.writeUInt32LE(b.length, o + 8); head.writeUInt32LE(at, o + 12); at += b.length; });
  return Buffer.concat([head, ...l.map(([, b]) => b)]);
}
mkdirSync(path.join(PUBLIC, 'brand'), { recursive: true });
for (const [name, svg] of Object.entries(files())) writeFileSync(path.join(PUBLIC, name), `${svg}\n`);
writeFileSync(path.join(PUBLIC, 'icon.png'), png(32, 6));
writeFileSync(path.join(PUBLIC, 'favicon.ico'), ico([[16, png(16, 1)], [32, png(32, 1)], [48, png(16, 3)]]));
