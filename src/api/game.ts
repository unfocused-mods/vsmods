// The addresses that Vintage Story itself asks for, so that a stock client or server works with modDbUrl set to this site.
// The behaviour follows the game's requests and the official site's public answers. Tests: test/game.test.ts
import { SEXUAL_MASK } from '../catalogue/ai.ts';
import { Hono } from 'hono';
import { type App, masked } from '../http.ts';
import { compareVersions, isFinished, parseVersion, type VersionKey } from '../lib/version.ts';
import { MOD_ID } from '../publish/scan.ts';
import type { Services } from '../services.ts';
import { askOfficial, type InstallInfo } from './official.ts';

const Code = { badSpec: 4001, noGameVersion: 4002, hosted: 4031, forced: 4032, notFound: 4041, retracted: 4101, retractedForced: 4102 } as const;
const MAX_IDS = 1000;

export const game = new Hono<App>();

game.get('/api/v2/mods/install-information', async (c) => {
  const s = c.get('s'), q = c.req.query(), gv = q.gv ?? '', gvKey = gv ? parseVersion(gv) : null;
  c.header('cache-control', 'no-store');
  if (gv && !gvKey) return c.json({ error: 'Invalid game version.' }, 400);
  if (!q.ids) return c.json({ error: 'Missing ids.' }, 400);
  const specs = q.ids.split(',');
  if (specs.length > MAX_IDS) return c.json({ error: `Too many ids. The limit is ${MAX_IDS}.` }, 400);

  // "/moddb install lanterns" sends an empty version, and the game prints this text. It prints only "Bad Request" for a failed answer.
  if (q.gv === '' && specs.length === 1 && !q.ids.includes('@')) {
    const now = (await s.db.all<{ version: string; version_key: VersionKey }>('select version, version_key from game_versions order by version_key desc limit 60')).find((r) => isFinished(r.version_key));
    return c.json({ error: `Add the game version: /moddb install ${MOD_ID.test(q.ids) ? q.ids : 'modid'} ${now?.version ?? '1.22.8'}` });
  }

  const data: Record<string, InstallInfo> = {}, wanted = new Map<string, VersionKey | null>();
  for (const spec of specs) {
    const at = spec.indexOf('@'), id = at < 0 ? spec : spec.slice(0, at), version = at < 0 ? '' : spec.slice(at + 1), key = version ? parseVersion(version) : null;
    if (id === '__proto__') continue;
    wanted.delete(id);
    if (version && !key) data[id] = { errorCode: Code.badSpec };
    else if (!version && !gv) data[id] = { errorCode: Code.noGameVersion };
    else if (q['hosted-mode'] && q['hosted-mode'] !== '0') data[id] = { errorCode: Code.hosted };
    else { data[id] = {}; wanted.set(id, key); }
  }
  if (!wanted.size) return q['hosted-mode'] ? c.json({ data }) : c.json({ error: 'All requested ids are malformed.', data }, 400);

  const ignore = !!q['ignore-retractions'] && q['ignore-retractions'] !== '0', ours = await answerOurs(s, wanted, gvKey, ignore);
  Object.assign(data, Object.fromEntries(ours));
  const rest = [...wanted.keys()].filter((id) => !ours.has(id)), specOf = (id: string) => { const k = specs.findLast((x) => x === id || x.startsWith(`${id}@`))!; return k; };
  let missed = 0;
  if (rest.length) {
    const theirs = await askOfficial(s, rest.map(specOf), gv, ignore);
    for (const id of rest) { const info = theirs.get(specOf(id)); if (info) data[id] = info; else missed++; }
  }
  // Said as an ordinary answer: the game shows this text to the player, and shows only a status number for a failed one.
  if (missed) return c.json({ error: 'The official Mod DB did not answer. Try again later.', data });
  return c.json({ data });
});

async function answerOurs(s: Services, wanted: Map<string, VersionKey | null>, gv: VersionKey | null, ignore: boolean): Promise<Map<string, InstallInfo>> {
  const rows = await s.db.all<{ identifier: string; status: string | null; version: string | null; version_key: VersionKey; state: string; retraction: string | null; file_id: number; file_name: string; fits: boolean }>(`
    select m.identifier, p.status::text, r.version, r.version_key, r.state::text, r.retraction, f.file_id, f.file_name,
      exists (select 1 from release_game_versions g join game_versions v on v.version = g.game_version
              where g.release_id = r.release_id and v.version_key[1:2] = $2::int[] and v.version_key <= $3::int[]) as fits
    from mod_ids m left join projects p using (project_id)
      left join releases r on r.identifier = m.identifier and r.state in ('public', 'retracted', 'blocked')
      left join release_files f on f.release_id = r.release_id and f.platform = 'any'
    where m.identifier = any ($1::text[]) and (m.project_id is not null or (m.state = 'retired' and m.official_id is null))`, [[...new Set([...wanted.keys()].map((x) => x.toLowerCase()))], gv?.slice(0, 2) ?? [0, 0], gv ?? [0, 0, 0, 0, 0]]);
  const byId = Map.groupBy(rows, (r) => r.identifier), out = new Map<string, InstallInfo>();
  // Found by any spelling, and answered under the one that was asked for.
  for (const [id, key] of wanted) {
    const all = byId.get(id.toLowerCase()); if (!all) continue;
    const status = all[0]!.status;
    // Deleted here, and never on the official site. Whoever uses the id there now is somebody else.
    if (!status) { out.set(id, { errorCode: Code.notFound }); continue; }
    if (status === 'locked') { out.set(id, { errorCode: Code.retractedForced, retractionReason: 'This mod is locked by a moderator.' }); continue; }
    const releases = status === 'draft' || status === 'private' ? [] : all.filter((r) => r.version && r.file_id);
    // The newest finished release that supports this game version, or an earlier patch of the same one.
    const best = releases.filter((r) => r.fits && r.state === 'public' && isFinished(r.version_key)).sort((a, b) => compareVersions(b.version_key, a.version_key))[0];
    const pick = key ? releases.find((r) => compareVersions(r.version_key, key) === 0) : best;
    if (!pick) { out.set(id, { errorCode: Code.notFound }); continue; }
    const info: InstallInfo = {};
    if (best && (!key || compareVersions(best.version_key, key) > 0)) info.recommendedUpgrade = best.version!;
    if (pick.state !== 'public') {
      info.retractionReason = pick.retraction ?? '';
      const forced = pick.state === 'blocked', code = ignore ? forced && Code.forced : forced ? Code.retractedForced : Code.retracted;
      if (code) { out.set(id, { ...info, errorCode: code }); continue; }
    }
    out.set(id, { ...info, fileName: pick.file_name, fileUrl: `/download/${pick.file_id}/${encodeURIComponent(pick.file_name)}` });
  }
  return out;
}

// The game looks for "v1.22.8", and reads tagid as a 32-bit number.
game.get('/api/gameversions', async (c) => {
  const rows = await c.get('s').db.all('select api_id as tagid, \'v\' || version as name from game_versions order by version_key');
  c.header('cache-control', 'public, max-age=300');
  return c.json({ statuscode: 200, gameversions: rows });
});

const SORTS: Record<string, string> = { downloads: 'p.downloads', follows: 'p.follows', comments: 'p.comment_count', trendingpoints: 'p.trend', created: 'p.published_at', lastreleased: 'p.updated_at', 'asset.created': 'p.published_at' };
const MOD = `p.project_id as modid, p.project_id as assetid, p.downloads, p.follows, round(p.trend)::int as trendingpoints, p.comment_count as comments, p.name, p.summary,
  array(select coalesce(m.spelled, m.identifier) from mod_ids m where m.project_id = p.project_id order by 1) as modidstrs, u.display_name as author, p.slug::text as urlalias,
  coalesce(p.side::text, 'both') as side, case when p.kind in ('mod', 'modpack') then 'mod' else p.kind::text end as type, p.tags,
  (select '/images/' || i.object_key from project_images i where i.project_id = p.project_id and i.role = 'card') as logo,
  to_char(p.updated_at at time zone 'utc', 'YYYY-MM-DD HH24:MI:SS') as lastreleased`;

game.get('/api/mods', async (c) => {
  const s = c.get('s'), text = (c.req.query('text') ?? '').trim().slice(0, 100), limit = Math.min(Math.max(Number(c.req.query('limit')) || 100, 1), 500);
  const tags = [...c.req.queries('gv[]') ?? [], ...c.req.queries('gv') ?? []].map(Number).filter((n) => Number.isInteger(n) && Math.abs(n) < 2 ** 31), line = /^v?(\d+\.\d+)/.exec(c.req.query('mv') ?? '')?.[1] ?? null;
  const by = SORTS[(c.req.query('sortBy') ?? c.req.query('orderby') ?? '').toLowerCase()] ?? 'p.trend';
  const mods = await s.db.all(`select ${MOD} from projects p join users u on u.user_id = p.owner_id
    where p.status = 'published' and p.kind <> 'modpack' and p.labels & ${SEXUAL_MASK} = 0 and ($1 = '' or p.search @@ websearch_to_tsquery('english', $1) or p.name_key like '%' || regexp_replace(lower($1), '[^[:alnum:]]+', '', 'g') || '%')
      and (cardinality($2::int[]) = 0 or exists (select 1 from releases r join release_game_versions g using (release_id) join game_versions v on v.version = g.game_version
           where r.project_id = p.project_id and r.state = 'public' and v.api_id = any ($2::int[])))
      and ($3::text is null or p.game_lines @> array[$3::text])
    order by ${by} desc nulls last, p.project_id limit $4`, [text, tags, line, limit]);
  c.header('cache-control', 'public, max-age=60');
  return c.json({ statuscode: 200, mods });
});

// By mod id or by number. A mod that is not here is the official site's to answer.
game.get('/api/mod/:id', async (c) => {
  const s = c.get('s'), id = c.req.param('id');
  const p = await s.db.one(`select ${MOD}, p.body as text from projects p join users u on u.user_id = p.owner_id
    where p.status in ('published', 'unlisted', 'archived') and (p.slug = $1 or p.project_id::text = $1 or exists (select 1 from mod_ids m where m.project_id = p.project_id and m.identifier = lower($1))) order by p.project_id::text = $1 desc, exists (select 1 from mod_ids m where m.project_id = p.project_id and m.identifier = lower($1)) desc limit 1`, [id]);
  if (!p) return c.redirect(`${s.config.official}/api/mod/${encodeURIComponent(id)}`);
  const releases = await s.db.all(`select r.release_id as releaseid, '/download/' || f.file_id || '/' || f.file_name as mainfile, f.file_name as filename, f.file_id as fileid, r.downloads, (select coalesce(m.spelled, m.identifier) from mod_ids m where m.identifier = r.identifier) as modidstr,
      r.version as modversion, to_char(r.public_at at time zone 'utc', 'YYYY-MM-DD HH24:MI:SS') as created, r.changelog_md as changelog, array(select g.game_version from release_game_versions g where g.release_id = r.release_id order by 1) as tags
    from releases r join release_files f using (release_id) where r.project_id = $1 and r.state = 'public' order by r.version_key desc`, [p.modid]);
  return c.json({ statuscode: 200, mod: { ...p, releases } });
});

// Counts the download, then sends the reader to the file itself, whose address never changes and can be cached for ever.
game.get('/download/:file/:name?', async (c) => {
  const s = c.get('s'), id = Number(c.req.param('file'));
  const f = Number.isSafeInteger(id) ? await s.db.one(`select f.object_key, f.file_name, r.release_id, r.state::text, p.status::text, p.project_id from release_files f join releases r using (release_id) join projects p using (project_id) where f.file_id = $1`, [id]) : undefined;
  const team = f && (f.status === 'private' || f.status === 'draft') && c.get('me') && await s.db.one(`select 1 from projects p where p.project_id = $1 and (p.owner_id = $2 or exists (select 1 from project_members m where m.project_id = $1 and m.user_id = $2 and m.accepted_at is not null))`, [f.project_id, c.get('me')!.user_id]);
  if (!f || !(['public', 'retracted'].includes(f.state) || (f.state === 'held' && team)) || !(['published', 'unlisted', 'archived'].includes(f.status) || team)) return c.text('File not found.', 404);
  const seen = `download:${id}:${await masked(c)}`;
  if (!team && await s.cache.add(seen, 3600) === 1) { s.count(f.release_id, c.req.header('sec-fetch-mode') ? 'web' : 'game'); }
  c.header('cache-control', 'no-store');
  return c.redirect(`/${f.object_key.split('/').map(encodeURIComponent).join('/')}`);
});
