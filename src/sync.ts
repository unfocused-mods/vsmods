// What the official Mod DB knows and this site has to: new game versions, and every mod id and username in use there, so that nobody can take one here.
import { agentOf } from './api/official.ts';
import { parseVersion } from './lib/version.ts';
import { MOD_ID } from './publish/scan.ts';
import type { Services } from './services.ts';

type Needs = Pick<Services, 'db' | 'fetch' | 'config'>;

async function ask(s: Needs, path: string): Promise<Record<string, unknown>[]> {
  const r = await s.fetch(`${s.config.official}/api/${path}`, { headers: agentOf(s), signal: AbortSignal.timeout(30_000) });
  if (!r.ok) throw new Error(`The official Mod DB answered ${r.status} for ${path}`);
  const l = (await r.json() as Record<string, unknown>)[path];
  if (!Array.isArray(l)) throw new Error(`The official Mod DB sent no list for ${path}`);
  return l;
}

/** Game versions that are new since the last time. */
export async function syncVersions(s: Needs): Promise<string[]> {
  const found = (await ask(s, 'gameversions')).map((v) => String(v.name)).map((name) => ({ name, key: parseVersion(name) })).filter((v) => v.key && (v.key[0] > 1 || v.key[1] >= 18));
  return found.length ? (await s.db.all<{ version: string }>(`insert into game_versions (version, version_key, stable) select v.name, v.key, v.stable from jsonb_to_recordset($1::text::jsonb) as v(name text, key int[], stable boolean) order by v.key
    on conflict do nothing returning version`, [JSON.stringify(found.map((v) => ({ ...v, stable: v.key![3] === 15 })))])).map((v) => v.version) : [];
}
/** Tags that are new. One that is gone there stays: a mod here can still have it. */
export async function syncTags(s: Needs): Promise<number> {
  const l = (await ask(s, 'tags')).map((t) => String(t.name ?? '').trim()).filter((t) => t && t.length <= 60);
  return (await s.db.one<{ n: number }>("with added as (insert into tags (slug, name) select lower(regexp_replace(t, '[^[:alnum:]]+', '-', 'g')), t from jsonb_array_elements_text($1::text::jsonb) t on conflict do nothing returning 1) select count(*)::int as n from added", [JSON.stringify(l)]))!.n;
}
/** Only ever adds. Safe to run at any time. */
export async function syncOfficial(s: Needs): Promise<{ versions: string[]; ids: number; names: number }> {
  const versions = await syncVersions(s); await syncTags(s);
  const ids = new Map<string, { n: number; spelled: string }>();  // where two mods there use one id, the older has it
  for (const m of await ask(s, 'mods')) for (const x of Array.isArray(m.modidstrs) ? m.modidstrs : []) {
    const spelled = String(x), id = spelled.toLowerCase(), n = Number(m.modid);
    if (MOD_ID.test(id) && Number.isSafeInteger(n) && n < (ids.get(id)?.n ?? Infinity)) ids.set(id, { n, spelled });
  }
  const added = await s.db.one<{ n: number }>(`with added as (insert into mod_ids (identifier, state, official_id, spelled) select i, 'reserved', n, nullif(x, i) from unnest($1::text[], $2::int[], $3::text[]) as t(i, n, x) on conflict do nothing returning 1) select count(*)::int as n from added`, [[...ids.keys()], [...ids.values()].map((x) => x.n), [...ids.values()].map((x) => x.spelled)]);
  // Only a checksum is kept of a name: src/moddb.ts asks whether one is there, and nothing here needs to list them.
  const people = (await ask(s, 'authors')).map((a) => String(a.name ?? '')).filter((x) => /^[A-Za-z0-9_-]{2,32}$/.test(x)); let names = 0;
  for (let i = 0; i < people.length; i += 20_000) names += (await s.db.one<{ n: number }>("with added as (insert into official_names (name_hash) select distinct sha256(convert_to(lower(x), 'UTF8')) from jsonb_array_elements_text($1::text::jsonb) x on conflict do nothing returning 1) select count(*)::int as n from added", [JSON.stringify(people.slice(i, i + 20_000))]))!.n;
  return { versions, ids: added!.n, names };
}
