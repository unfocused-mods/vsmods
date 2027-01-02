// Reads a zip's list of contents, and single files from it, a piece at a time. The zip itself is never held in memory.
// Anything a careful reader and a careless one could disagree about is refused, because the game's reader is another program.
import { Inflate } from 'fflate';

export class BadZip extends Error {}
export type ReadAt = (start: number, length: number) => Promise<Uint8Array>;
/** `stored` is the name as it is written in the zip. Some Windows tools write \ between folders, and `name` always has /. */
export interface Entry { name: string; stored: string; folder: boolean; method: number; packed: number; size: number; crc: number; at: number }

const MAX_ENTRIES = 50_000, MAX_LIST = 16 * 1024 ** 2, MAX_TOTAL = 2 * 1024 ** 3;
const view = (b: Uint8Array) => new DataView(b.buffer, b.byteOffset, b.byteLength);

export async function readZip(read: ReadAt, size: number): Promise<{ entries: Entry[]; extract(e: Entry, max: number): Promise<Uint8Array> }> {
  const tailAt = Math.max(0, size - 65_557), tail = await read(tailAt, size - tailAt), t = view(tail);
  let end = -1;
  for (let i = tail.length - 22; i >= 0; i--) if (t.getUint32(i, true) === 0x06054b50 && i + 22 + t.getUint16(i + 20, true) === tail.length) { end = i; break; }
  if (end < 0) throw new BadZip('This is not a zip file.');
  const count = t.getUint16(end + 10, true), listSize = t.getUint32(end + 12, true), listAt = t.getUint32(end + 16, true);
  if (t.getUint16(end + 4, true) || t.getUint16(end + 8, true) !== count) throw new BadZip('The zip is split into parts.');
  if (count === 0xffff || listSize === 0xffffffff || listAt === 0xffffffff) throw new BadZip('Zip64 is not supported.');
  if (listAt + listSize !== tailAt + end) throw new BadZip('The zip has extra data in it. Pack it again.');
  if (count > MAX_ENTRIES || listSize > MAX_LIST) throw new BadZip(`The zip holds more than ${MAX_ENTRIES.toLocaleString('en-GB')} files.`);

  const list = await read(listAt, listSize), l = view(list), utf8 = new TextDecoder('utf-8', { fatal: true }), entries: Entry[] = [], names = new Set<string>(), raw = new Map<Entry, Uint8Array>();
  let p = 0, total = 0;
  for (let i = 0; i < count; i++) {
    if (p + 46 > list.length || l.getUint32(p, true) !== 0x02014b50) throw new BadZip('The zip is damaged.');
    const flags = l.getUint16(p + 8, true), nameLength = l.getUint16(p + 28, true), next = p + 46 + nameLength + l.getUint16(p + 30, true) + l.getUint16(p + 32, true);
    let stored: string;
    try { stored = utf8.decode(list.subarray(p + 46, p + 46 + nameLength)); } catch { throw new BadZip('A file name in the zip is not UTF-8.'); }
    const name = stored.replaceAll('\\', '/'), e: Entry = { name, stored, folder: name.endsWith('/'), method: l.getUint16(p + 10, true), crc: l.getUint32(p + 16, true), packed: l.getUint32(p + 20, true), size: l.getUint32(p + 24, true), at: l.getUint32(p + 42, true) };
    const plain = checkName(name), kind = l.getUint32(p + 38, true) >>> 28;
    if (flags & 1) throw new BadZip('The zip has a password.');
    if (kind === 0xa) throw new BadZip(`${name} is a link to another file.`);
    if (e.method !== 0 && e.method !== 8) throw new BadZip(`${name} is packed in a way the game cannot read.`);
    if (names.has(plain)) throw new BadZip(`${name} is in the zip twice.`);
    if (e.size > 20 * 1024 ** 2 && e.size > e.packed * 500) throw new BadZip(`${name} unpacks to far more than its size.`);
    names.add(plain); total += e.size; entries.push(e); raw.set(e, list.subarray(p + 46, p + 46 + nameLength)); p = next;
  }
  if (p !== list.length) throw new BadZip('The zip is damaged.');
  if (total > MAX_TOTAL) throw new BadZip('The zip unpacks to more than 2 GB.');
  let from = 0;
  for (const e of [...entries].sort((a, b) => a.at - b.at)) { if (e.at < from) throw new BadZip('Files in the zip overlap.'); from = e.at + 30 + e.packed; }
  if (from > listAt) throw new BadZip('The zip is damaged.');
  // A program that goes by the lines in front of the files has to find the same names as one that goes by the list. A megabyte at a time, six at once.
  const pieces: { at: number; end: number; l: Entry[] }[] = [];
  for (const e of [...entries].sort((a, b) => a.at - b.at)) { const end = e.at + 30 + raw.get(e)!.length, p = pieces.at(-1); if (p && end - p.at <= 1024 ** 2) { p.end = end; p.l.push(e); } else pieces.push({ at: e.at, end, l: [e] }); }
  for (let i = 0; i < pieces.length; i += 6) await Promise.all(pieces.slice(i, i + 6).map(async (p) => {
    const b = await read(p.at, p.end - p.at), v = view(b); if (b.length < p.end - p.at) throw new BadZip('The zip is damaged.');
    for (const e of p.l) { const at = e.at - p.at, name = raw.get(e)!; if (v.getUint32(at, true) !== 0x04034b50 || v.getUint16(at + 8, true) !== e.method) throw new BadZip('The zip is damaged.'); if (v.getUint16(at + 26, true) !== name.length || name.some((x, k) => b[at + 30 + k] !== x)) throw new BadZip(`${e.name} has two names in the zip. Pack it again.`); }
  }));

  return {
    entries,
    async extract(e, max) {
      if (e.size > max) throw new BadZip(`${e.name} is too large.`);
      const head = await read(e.at, 30), h = view(head);
      if (head.length < 30 || h.getUint32(0, true) !== 0x04034b50) throw new BadZip('The zip is damaged.');
      const nameLength = h.getUint16(26, true), rest = await read(e.at + 30, nameLength + h.getUint16(28, true) + e.packed), packed = rest.subarray(rest.length - e.packed);
      let out: Uint8Array;
      try { out = e.method ? unpack(packed, e.size) : packed; } catch { throw new BadZip(`${e.name} is damaged.`); }
      if (out.length !== e.size || crc32(out) !== e.crc) throw new BadZip(`${e.name} is damaged.`);
      return out;
    },
  };
}

/** Unpacks a piece at a time and stops at the size that the zip gave. A zip can say 200 bytes and hold a stream that goes on for gigabytes. */
function unpack(packed: Uint8Array, size: number): Uint8Array {
  const out = new Uint8Array(size), STEP = 4096; let n = 0, done = false;
  const i = new Inflate((part, last) => { if (n + part.length > size) throw new BadZip('too long'); out.set(part, n); n += part.length; done = last; });
  for (let at = 0; at < packed.length; at += STEP) i.push(packed.subarray(at, at + STEP), at + STEP >= packed.length);
  if (!done || n !== size) throw new BadZip('too short'); return out;
}

/** Refuses a name that could be written outside the folder it is unpacked into. Returns the form that counts as "the same file" on Windows. */
function checkName(name: string): string {
  const parts = name.replace(/\/$/, '').split('/');
  if (!name || name.length > 400 || /[:*?"<>|\x00-\x1f]/.test(name) || parts.some((x) => !x || x === '.' || x === '..' || /[. ]$/.test(x))) throw new BadZip(`A file in the zip has a name that is not allowed: ${JSON.stringify(name.slice(0, 80))}`);
  return parts.join('/').normalize('NFC').toLowerCase();
}

const TABLE = Uint32Array.from({ length: 256 }, (_, i) => { for (let k = 0; k < 8; k++) i = i & 1 ? 0xedb88320 ^ (i >>> 1) : i >>> 1; return i >>> 0; });
export function crc32(b: Uint8Array): number { let c = ~0; for (const x of b) c = TABLE[(c ^ x) & 255]! ^ (c >>> 8); return ~c >>> 0; }
