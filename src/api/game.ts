// The addresses that Vintage Story itself asks for, so that a stock client or server works with modDbUrl set to this site.
// The behaviour follows the game's requests and the official site's public answers. Tests: test/game.test.ts
import { SEXUAL_MASK } from '../catalogue/ai.ts';
import { Hono } from 'hono';
import { bearer, readerOf } from '../auth/access.ts';
import { type App, limit, masked, PROGRAM } from '../http.ts';
import { fitting } from '../lib/fit.ts';
import { descriptionHtml, safeMarkdown } from '../lib/markdown.ts';
import { compareVersions, isFinished, parseVersion, type VersionKey } from '../lib/version.ts';
import { MOD_ID } from '../publish/scan.ts';
import type { Services } from '../services.ts';
import { askOfficial, type InstallInfo } from './official.ts';

const Code = { badSpec: 4001, noGameVersion: 4002, hosted: 4031, forced: 4032, notFound: 4041, retracted: 4101, retractedForced: 4102 } as const;
const MAX_IDS = 1000;
/** For one address: requests a minute, downloads a minute, and questions of 100 mods each that go on to the Mod DB in ten minutes. */
const OFTEN = { ...PROGRAM, official: 60 };

export const game = new Hono<App>();
game.use('/api/*', async (c, next) => { await limit(c, 'game', OFTEN.game, 60); return next(); });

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
    if (!MOD_ID.test(id)) data[id] = { errorCode: Code.notFound };  // nobody has it, here or there
    else if (version && !key) data[id] = { errorCode: Code.badSpec };
    else if (!version && !gv) data[id] = { errorCode: Code.noGameVersion };
    else if (q['hosted-mode'] && q['hosted-mode'] !== '0') data[id] = { errorCode: Code.hosted };
    else { data[id] = {}; wanted.set(id, key); }
  }
  if (!wanted.size && !Object.values(data).some((x) => x.errorCode === Code.notFound)) return q['hosted-mode'] ? c.json({ data }) : c.json({ error: 'All requested ids are malformed.', data }, 400);

  const ignore = !!q['ignore-retractions'] && q['ignore-retractions'] !== '0', ours = await answerOurs(s, wanted, gvKey, ignore);
  Object.assign(data, Object.fromEntries(ours));
  const rest = [...wanted.keys()].filter((id) => !ours.has(id)), specOf = (id: string) => { const k = specs.findLast((x) => x === id || x.startsWith(`${id}@`))!; return k; };
  let missed = 0;
  if (rest.length) {
    const who = await masked(c), theirs = await askOfficial(s, rest.map(specOf), gv, ignore, async () => await s.cache.add(`limit:official:${who}`, 600) <= OFTEN.official);
    for (const id of rest) { const info = theirs.get(specOf(id)); if (info) data[id] = info; else missed++; }
  }
  // Said as an ordinary answer: the game shows this text to the player, and shows only a status number for a failed one.
  if (missed) return c.json({ error: 'The official Mod DB did not answer. Try again later.', data });
  return c.json({ data });
});

async function answerOurs(s: Services, wanted: Map<string, VersionKey | null>, gv: VersionKey | null, ignore: boolean): Promise<Map<string, InstallInfo>> {
  const rows = await s.db.all<{ identifier: string; there: boolean; status: string | null; version: string | null; version_key: VersionKey; state: string; retraction: string | null; file_id: number; file_name: string; fits: boolean }>(`
    select m.identifier, p.official_id is not null as there, p.status::text, r.version, r.version_key, r.state::text, r.retraction, f.file_id, f.file_name,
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
    // What is not shown here, a mod or only this version of it, is the Mod DB's to answer.
    const shown = status === 'published', releases = !shown ? [] : all.filter((r) => r.version && r.file_id);
    // The newest finished release that supports this game version, or an earlier patch of the same one.
    const best = releases.filter((r) => r.fits && r.state === 'public' && isFinished(r.version_key)).sort((a, b) => compareVersions(b.version_key, a.version_key))[0];
    const pick = key ? releases.find((r) => compareVersions(r.version_key, key) === 0) : best;
    if (!pick) { if (!all[0]!.there || (shown && !key)) out.set(id, { errorCode: Code.notFound }); continue; }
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
// The Mod DB has numbers for mods, files and releases too. Ours begin at a thousand million, which still fits what the game reads, so that neither is ever taken for the other.
const FIRST = 1_000_000_000, TIME = "at time zone 'utc', 'YYYY-MM-DD HH24:MI:SS')";
const MOD = `${FIRST} + p.project_id as modid, ${FIRST} + p.project_id as assetid, p.downloads, p.follows, round(p.trend)::int as trendingpoints, p.comment_count as comments, p.name, p.summary,
  array(select coalesce(m.spelled, m.identifier) from mod_ids m where m.project_id = p.project_id order by 1) as modidstrs, u.display_name as author, p.slug::text as urlalias,
  coalesce(p.side::text, 'both') as side, case when p.kind in ('mod', 'modpack') then 'mod' else p.kind::text end as type, p.tags,
  (select i.object_key from project_images i where i.project_id = p.project_id and i.role = 'card') as logo, to_char(p.updated_at ${TIME} as lastreleased`;
const picture = (s: Services, key: string): string => (/^https:/.test(key) ? key : `${s.config.origin}/images/${key}`);

game.get('/api/mods', async (c) => {
  const s = c.get('s'), text = (c.req.query('text') ?? '').trim().slice(0, 100), most = Math.min(Math.max(Math.trunc(Number(c.req.query('limit'))) || 100, 1), 500);
  const tags = [...c.req.queries('gv[]') ?? [], ...c.req.queries('gv') ?? []].map(Number).filter((n) => Number.isInteger(n) && Math.abs(n) < 2 ** 31), line = /^v?(\d+\.\d+)/.exec(c.req.query('mv') ?? '')?.[1] ?? null;
  const sort = (c.req.query('sortBy') ?? c.req.query('sortby') ?? c.req.query('orderby') ?? '').toLowerCase(), by = Object.hasOwn(SORTS, sort) ? SORTS[sort] : 'p.trend';
  const mods = await s.db.all(`select ${MOD} from projects p join users u on u.user_id = p.owner_id
    where p.status = 'published' and p.kind <> 'modpack' and p.labels & ${SEXUAL_MASK} = 0 and ($1 = '' or p.search @@ websearch_to_tsquery('english', $1) or p.name_key like '%' || regexp_replace(lower($1), '[^[:alnum:]]+', '', 'g') || '%')
      and (cardinality($2::int[]) = 0 or exists (select 1 from releases r join release_game_versions g using (release_id) join game_versions v on v.version = g.game_version
           where r.project_id = p.project_id and r.state = 'public' and v.api_id = any ($2::int[])))
      and ($3::text is null or p.game_lines @> array[$3::text])
    order by ${by} desc nulls last, p.project_id limit $4`, [text, tags, line, most]);
  c.header('cache-control', 'public, max-age=60');
  return c.json({ statuscode: 200, mods: mods.map((m) => ({ ...m, logo: m.logo && picture(s, m.logo) })) });
});

// By mod id, or by number: one of ours, or the one that a mod has on the Mod DB. A mod that is not here is the Mod DB's to answer.
game.get('/api/mod/:id', async (c) => {
  const s = c.get('s'), id = c.req.param('id'), n = /^\d{1,10}$/.test(id) ? Number(id) : 0;
  const p = await s.db.one(`select ${MOD}, p.project_id, p.body, p.body_format, coalesce(p.website_url, '') as homepageurl, coalesce(p.source_url, '') as sourcecodeurl, coalesce(p.video_url, '') as trailervideourl, coalesce(p.issues_url, '') as issuetrackerurl, coalesce(p.wiki_url, '') as wikiurl,
      to_char(p.published_at ${TIME} as created, to_char(p.updated_at ${TIME} as lastmodified
    from projects p join users u on u.user_id = p.owner_id where p.status = 'published' and (case when $1 ~ '^[0-9]+$' then p.project_id = $2::bigint - ${FIRST} or p.official_id = $2::bigint else p.slug = $1 or exists (select 1 from mod_ids m where m.project_id = p.project_id and m.identifier = lower($1)) end)
    order by exists (select 1 from mod_ids m where m.project_id = p.project_id and m.identifier = lower($1)) desc, p.slug = $1 desc limit 1`, [id, n]);
  if (!p && n >= FIRST) return c.json({ statuscode: 404 }, 404);
  if (!p) return c.redirect(`${s.config.official}/api/mod/${encodeURIComponent(id)}`);
  const [releases, images] = await Promise.all([s.db.all(`select ${FIRST} + r.release_id as releaseid, f.file_id, f.file_name as filename, ${FIRST} + f.file_id as fileid, r.downloads, (select coalesce(m.spelled, m.identifier) from mod_ids m where m.identifier = r.identifier) as modidstr,
      r.version as modversion, to_char(r.public_at ${TIME} as created, r.changelog_md, array(select g.game_version from release_game_versions g join game_versions v on v.version = g.game_version where g.release_id = r.release_id order by v.version_key) as tags
    from releases r join release_files f using (release_id) where r.project_id = $1 and r.state = 'public' order by r.version_key desc`, [p.project_id]), s.db.all("select image_id, object_key, role, hidden from project_images where project_id = $1 and role <> 'icon' order by role = 'card' desc, position, image_id", [p.project_id])]);
  const { project_id: _, body, body_format, logo, ...mod } = p, card = logo && picture(s, logo), at = (key: string) => key.split('/').at(-1)!, told = fitting(releases, (r) => r.changelog_md, 1_000_000);
  return c.json({ statuscode: 200, mod: {
    ...mod, text: descriptionHtml(body, body_format), logofilename: card, logofile: card, logofiledb: card, releases: releases.map((x) => { const { file_id, changelog_md, ...r } = x; return { ...r, mainfile: `${s.config.origin}/download/${file_id}/${encodeURIComponent(r.filename)}`, changelog: told.has(x) ? safeMarkdown(changelog_md) : '' }; }),
    screenshots: images.filter((i) => !i.hidden).map((i) => ({ fileid: FIRST + Number(i.image_id), mainfile: picture(s, i.object_key), filename: at(i.object_key), thumbnailfilename: picture(s, i.object_key), created: mod.created })),
  } });
});

// Up to 1.21 the game asks with the number alone. The numbers below ours are of files on the Mod DB.
game.get('/download', (c) => { const n = Number(c.req.query('fileid')); return Number.isSafeInteger(n) && n > 0 ? c.redirect(n > FIRST ? `/download/${n}` : `${c.get('s').config.official}/download?fileid=${n}`) : c.text('File not found.', 404); });

// Sends the reader on to the file on the Mod DB, which counts the download. How many were sent on is counted here.
game.get('/download/:file/:name?', async (c) => {
  await limit(c, 'file', OFTEN.file, 60);
  const s = c.get('s'), n = Number(c.req.param('file')), id = n > FIRST ? n - FIRST : n;
  const f = Number.isSafeInteger(id) ? await s.db.one(`select f.object_key, f.file_name, r.release_id, r.state::text, p.status::text, p.project_id from release_files f join releases r using (release_id) join projects p using (project_id) where f.file_id = $1`, [id]) : undefined;
  // A program gets what its token lets it see.
  const own = f && (f.status === 'private' || f.status === 'draft'), me = own && (c.get('me') ?? readerOf(await bearer(c, '').catch(() => null), Number(f.project_id)));
  const team = own && me && await s.db.one(`select 1 from projects p where p.project_id = $1 and (p.owner_id = $2 or exists (select 1 from project_members m where m.project_id = $1 and m.user_id = $2 and m.accepted_at is not null))`, [f.project_id, me.user_id]);
  if (!f || !(['public', 'retracted'].includes(f.state) || (f.state === 'held' && team)) || !(f.status === 'published' || team)) return c.text('File not found.', 404);
  const seen = `download:${id}:${await masked(c)}`;
  if (!team && await s.cache.add(seen, 3600) === 1) { s.count(f.release_id, c.req.header('sec-fetch-mode') ? 'web' : 'game'); }
  c.header('cache-control', 'no-store');
  return c.redirect(/^https:/.test(f.object_key) ? f.object_key : `/${f.object_key.split('/').map(encodeURIComponent).join('/')}`);
});
