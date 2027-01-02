// What an uploaded zip says about itself, and what it holds.
import { parseLooseJson } from '../lib/loose-json.ts';
import { parseVersion } from '../lib/version.ts';
import { BadZip, readZip, type ReadAt } from './zip.ts';

export interface PackageInfo {
  /** In lower case, as the key. */ id: string; /** As the mod writes it. */ spelled?: string; name: string; version: string; side: 'client' | 'server' | 'both'; type: string; description: string; authors: string[];
  dependencies: { id: string; spelled?: string; version: string }[]; game: string; compiled: boolean; programs: string[]; files: number; unpacked: number; notes: string[];
}
/** The game loads a mod with any ID. These are the ones in use, with room for more: nothing that means something in an address or a file name. */
export const MOD_ID = /^[a-z0-9][a-z0-9._-]{0,63}$/i;
const CORE = ['game', 'survival', 'creative'];
/** What a computer runs by itself. A mod may hold it, with a label and its author's reason. The first kind is compiled code as well. */
const BINARY = /\.(exe|com|scr|pif|cpl|msi|msp|msix|msixbundle|appx|appxbundle|jar|appimage|dmg|pkg|deb|rpm)$/i, SCRIPT = /\.(bat|cmd|ps1|psm1|vbs|vbe|js|jse|ws|wsf|wsc|wsh|sct|hta|py|pyw|pyz|lnk|url|scf|msc|chm|reg|gadget|application|appref-ms|settingcontent-ms|library-ms|desktop|sh|command)$/i, NATIVE = /\.(so|dylib)(\.\d+)*$/i;

export async function scanPackage(read: ReadAt, size: number): Promise<PackageInfo> {
  const zip = await readZip(read, size), files = zip.entries.filter((e) => !e.folder), info = files.find((e) => e.name.toLowerCase() === 'modinfo.json');
  if (!info) {
    const inner = files.find((e) => /(^|\/)modinfo\.json$/i.test(e.name));
    throw new BadZip(inner ? `modinfo.json is in ${inner.name.slice(0, -'/modinfo.json'.length)}. It has to be at the top of the zip.` : 'The zip has no modinfo.json.');
  }
  let raw: unknown;
  try { raw = parseLooseJson(new TextDecoder().decode(await zip.extract(info, 256 * 1024))); } catch (e) { throw e instanceof BadZip ? e : new BadZip(`modinfo.json: ${(e as Error).message}`); }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new BadZip('modinfo.json is not an object.');
  const get = (k: string) => Object.entries(raw).find(([x]) => x.toLowerCase() === k)?.[1], text = (k: string, max: number) => { const x = get(k); return typeof x === 'string' ? x.trim().slice(0, max) : ''; };
  const name = text('name', 80), spelled = text('modid', 80) || idFrom(name), id = spelled.toLowerCase(), version = text('version', 40), side = text('side', 20).toLowerCase(), wants = get('dependencies'), authors = get('authors');
  if (!name) throw new BadZip('modinfo.json has no name.');
  if (!MOD_ID.test(spelled)) throw new BadZip(`The mod ID in modinfo.json can have letters, digits, ".", "_" and "-", up to 64 of them, and starts with a letter or a digit: ${spelled || 'none'}`);
  if (/^\d+$/.test(spelled)) throw new BadZip(`The mod ID in modinfo.json needs a letter: ${spelled}`);  // a number alone is the number of a mod, here and on the Mod DB
  if (CORE.includes(id)) throw new BadZip(`The mod ID ${spelled} is a part of the game.`);
  if (!parseVersion(version)) throw new BadZip(`The version in modinfo.json has to look like 1.2.3 or 1.2.3-rc.1: ${version || 'none'}`);
  const dependencies = wants && typeof wants === 'object' && !Array.isArray(wants) ? Object.entries(wants).slice(0, 100).map(([k, x]) => ({ id: k.trim().toLowerCase(), spelled: k.trim(), version: typeof x === 'string' && x !== '*' ? x.trim().slice(0, 40) : '' })) : [];
  const native = files.filter((e) => NATIVE.test(e.name)).length;
  return {
    id, spelled, name, version, side: side === 'client' || side === 'server' ? side : 'both', type: text('type', 20).toLowerCase() || 'code', description: text('description', 1000), authors: Array.isArray(authors) ? authors.filter((x) => typeof x === 'string').map((x) => x.slice(0, 60)).slice(0, 20) : [],
    dependencies: dependencies.filter((d) => MOD_ID.test(d.id) && !CORE.includes(d.id)), game: dependencies.find((d) => d.id === 'game')?.version ?? '',
    compiled: files.some((e) => /\.dll$/i.test(e.name) || BINARY.test(e.name)) || native > 0, programs: files.filter((e) => BINARY.test(e.name) || SCRIPT.test(e.name)).map((e) => e.name.slice(0, 200)).slice(0, 100), files: files.length, unpacked: files.reduce((n, e) => n + e.size, 0), notes: native ? [`${native} native ${native === 1 ? 'library' : 'libraries'}`] : [],
  };
}
/** The game makes an id from the name when there is none. */
const idFrom = (name: string) => name.toLowerCase().replace(/[^a-z0-9]/g, '').replace(/^\d+/, '');

export interface Picture { type: 'png' | 'jpg' | 'webp' | 'gif'; width: number; height: number }
/** The kind and size of a picture from its first bytes. What the sender called it does not matter. */
export function readPicture(b: Uint8Array): Picture | null {
  const v = new DataView(b.buffer, b.byteOffset, b.byteLength), is = (at: number, s: string) => [...s].every((c, i) => b[at + i] === c.charCodeAt(0));
  let out: Picture | null = null;
  if (b.length > 24 && b[0] === 0x89 && is(1, 'PNG')) out = { type: 'png', width: v.getUint32(16), height: v.getUint32(20) };
  else if (b.length > 10 && is(0, 'GIF8')) out = { type: 'gif', width: v.getUint16(6, true), height: v.getUint16(8, true) };
  else if (b.length > 30 && is(0, 'RIFF') && is(8, 'WEBP')) {
    if (is(12, 'VP8X')) out = { type: 'webp', width: 1 + (b[24]! | b[25]! << 8 | b[26]! << 16), height: 1 + (b[27]! | b[28]! << 8 | b[29]! << 16) };
    else if (is(12, 'VP8L')) { const n = v.getUint32(21, true); out = { type: 'webp', width: (n & 0x3fff) + 1, height: (n >> 14 & 0x3fff) + 1 }; } else if (is(12, 'VP8 ')) out = { type: 'webp', width: v.getUint16(26, true) & 0x3fff, height: v.getUint16(28, true) & 0x3fff };
  } else if (b[0] === 0xff && b[1] === 0xd8) {
    for (let i = 2; i + 9 < b.length;) { if (b[i] !== 0xff) break; const m = b[i + 1]!; if (m >= 0xc0 && m <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(m)) { out = { type: 'jpg', width: v.getUint16(i + 7), height: v.getUint16(i + 5) }; break; } i += 2 + v.getUint16(i + 2); }
  }
  return out && out.width >= 16 && out.height >= 16 && out.width <= 8000 && out.height <= 8000 ? out : null;
}
