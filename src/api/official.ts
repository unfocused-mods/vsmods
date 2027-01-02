// The official Mod DB, asked about mods that are not here. Its answers are checked before the game sees them.
import type { Services } from '../services.ts';

export interface InstallInfo {
  errorCode?: number;
  recommendedUpgrade?: string;
  fileName?: string;
  fileUrl?: string;
  retractionReason?: string;
}

const FRESH = 10 * 60;          // asked again after ten minutes
const KEEP = 24 * 3600;         // but kept a day, for when the official site is down
const AT_ONCE = 100;

/** One answer for each spec it could get. A spec with no answer means the official site was not reached. `may`: whether whoever asks may have another question sent there. */
export async function askOfficial(s: Services, specs: string[], gv: string, ignoreRetractions: boolean, may: () => Promise<boolean>): Promise<Map<string, InstallInfo>> {
  const key = (spec: string) => `official:${gv}:${ignoreRetractions ? 1 : 0}:${spec}`, had = await s.cache.all<{ at: number; info: InstallInfo }>(specs.map(key)), known = new Map<string, InstallInfo>(), ask: string[] = [], parts: string[][] = [];
  for (const spec of specs) { const hit = had.get(key(spec)); if (hit && Date.now() - hit.at < FRESH * 1000) known.set(spec, hit.info); else ask.push(spec); }
  while (ask.length) parts.push(ask.splice(0, AT_ONCE));
  await Promise.all(parts.map(async (part) => {
    const data = await may() ? await fetchPart(s, part, gv, ignoreRetractions) : null, there: [string, unknown][] = [], missing: [string, unknown][] = [];
    for (const spec of part) {
      const old = had.get(key(spec)); if (!data) { if (old) known.set(spec, old.info); continue; }
      const info = clean(data[spec.split('@')[0]!], s.config.official); known.set(spec, info); (info.fileUrl ? there : missing).push([key(spec), { at: Date.now(), info }]);
    }
    await s.cache.putAll(there, KEEP); await s.cache.putAll(missing, FRESH);
  }));
  return known;
}

async function fetchPart(s: Services, specs: string[], gv: string, ignoreRetractions: boolean): Promise<Record<string, unknown> | null> {
  const query = new URLSearchParams({ ids: specs.join(',') });
  if (gv) query.set('gv', gv);
  if (ignoreRetractions) query.set('ignore-retractions', '1');
  try {
    const r = await s.fetch(`${s.config.official}/api/v2/mods/install-information?${query}`, { headers: { 'user-agent': 'vsmods' }, signal: AbortSignal.timeout(8000) });
    const body = await r.json() as { data?: unknown };
    return body.data && typeof body.data === 'object' ? body.data as Record<string, unknown> : null;
  } catch { return null; }
}

function clean(raw: unknown, base: string): InstallInfo {
  if (!raw || typeof raw !== 'object') return { errorCode: 4041 };
  const { errorCode, recommendedUpgrade, fileName, fileUrl, retractionReason } = raw as Record<string, unknown>, out: InstallInfo = {};
  if (typeof errorCode === 'number' && errorCode) out.errorCode = errorCode;
  if (typeof recommendedUpgrade === 'string') out.recommendedUpgrade = recommendedUpgrade.slice(0, 60);
  if (typeof retractionReason === 'string') out.retractionReason = retractionReason.slice(0, 2000);
  if (typeof fileUrl === 'string' && typeof fileName === 'string') {
    const url = URL.canParse(fileUrl, base) ? new URL(fileUrl, base) : null, name = safeFileName(fileName);
    if (url?.origin === new URL(base).origin && name) Object.assign(out, { fileName: name, fileUrl: url.href });
    else out.errorCode ??= 4041;
  }
  return out;
}

/** The game writes to Mods/<this name>, so it has to be a plain name and a kind of file the game loads. */
export function safeFileName(name: string): string | null {
  const plain = name.replace(/[\x00-\x1f<>:"/\\|?*]/g, '_').replace(/^[.\s]+|[.\s]+$/g, '');
  return /\.(zip|dll|cs)$/i.test(plain) && plain.length <= 200 ? plain : null;
}

/** Whether the official site has this mod id, its number there and the number of its page. Null: no answer. */
export async function officialMod(s: Services, id: string | number): Promise<{ id: number; page: number; text: string; name: string } | 'none' | null> {
  try {
    const r = await s.fetch(`${s.config.official}/api/mod/${encodeURIComponent(id)}`, { headers: { 'user-agent': 'vsmods' }, signal: AbortSignal.timeout(8000) });
    const body = await r.json() as { statuscode?: string | number; mod?: Record<string, unknown> };
    if (String(body.statuscode) === '404') return 'none';
    const m = body.mod;
    return m && Number.isInteger(m.modid) ? { id: Number(m.modid), page: Number(m.assetid), text: String(m.text ?? ''), name: String(m.name ?? '') } : null;
  } catch { return null; }
}
