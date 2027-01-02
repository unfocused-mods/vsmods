// What the API and the MCP server hand out: one shape for both. No reader's preferences apply, only the two defaults: obsolete mods and
// sexual content are left out unless they are asked for. Somebody's token shows them their own mods too, whatever their state.
import { readerOf } from '../auth/access.ts';
import { CODE_RULES, CODE, disclosedAs, PLACE_RULES, PROGRAMS, SEXUAL_RULES, SOURCES } from '../catalogue/ai.ts';
import { categories, gameLines } from '../catalogue/categories.ts';
import { list, type Card } from '../catalogue/list.ts';
import { disclosureOf, findProject, pickRelease, releasesOf, type Project, type Release } from '../catalogue/project.ts';
import { every, MANY, ONE, readQuery, TICK_KEYS, type Query } from '../catalogue/query.ts';
import { Refused } from '../http.ts';
import { hex, toBase64url } from '../lib/bytes.ts';
import { fitting } from '../lib/fit.ts';
import { DEFAULTS } from '../prefs.ts';
import type { Services } from '../services.ts';
import type { Asking } from './shape.ts';

export const MAX_PAGE = 100;
const KNOWN = new Set<string>(['limit', 'page', 'noai', ...MANY, ...ONE, ...TICK_KEYS].filter((k) => k !== 'all' && k !== 'hidden'));

/** The site ignores what it cannot read in an address. A program is told. */
export function strictQuery(p: URLSearchParams): Query {
  for (const k of p.keys()) if (!KNOWN.has(k)) throw new Refused(`Unknown parameter: ${k}`);
  const q = readQuery(p), bad = (k: string) => new Refused(`Invalid value for ${k}`);
  for (const k of MANY) if (p.getAll(k).some((v) => v.trim() && !q[k].includes(v.trim()))) throw bad(k);
  for (const k of ONE) if (p.get(k)?.trim() && !q[k]) throw bad(k);
  for (const k of TICK_KEYS) if (p.getAll(k).flatMap((v) => v.split(',')).some((v) => v.trim() && !every(k).includes(v.trim()))) throw bad(k);
  if (p.has('noai') && p.get('noai') !== '1') throw bad('noai');
  return q;
}
export function whole(p: URLSearchParams, k: string, otherwise: number, max: number): number {
  const v = p.get(k); if (v === null) return otherwise;
  if (!/^[1-9]\d{0,6}$/.test(v) || Number(v) > max) throw new Refused(`${k} has to be from 1 to ${max}`);
  return Number(v);
}

export const at = (d: Date | null) => (d ? new Date(d).toISOString() : null);
export const absolute = (s: Services, path: string) => (/^https:/.test(path) ? path : s.config.origin + path);
const ai = (labels: bigint) => ({
  code: CODE[1 + CODE_RULES.findIndex((r) => labels & r.bit)]![0],
  generated: PLACE_RULES.filter((r) => r.method === 'generated' && labels & r.bit).map((r) => r.place),
  llm_tools: PLACE_RULES.filter((r) => r.method === 'llm_tools' && labels & r.bit).map((r) => r.place),
});
export const summary = (s: Services, m: Card | Project) => ({
  slug: m.slug, name: m.name, summary: m.summary, url: `${s.config.origin}/mods/${m.slug}`, mod_ids: m.ids, author: { username: m.handle, name: m.author },
  category: m.category_id, kind: m.kind, side: m.side, tags: m.tags, game_versions: m.lines, downloads: m.downloads, followers: m.follows, comments: m.comments,
  published_at: at(m.published_at), updated_at: at(m.updated_at), obsolete: m.obsolete, thumbnail: m.image && absolute(s, /^https:/.test(m.image) ? m.image : `/images/${m.image}`),
  ai: ai(m.labels), sexual_content: SEXUAL_RULES.filter((r) => m.labels & r.bit).map((r) => r.place), executable_files: !!(m.labels & PROGRAMS.bit),
});

export async function searchMods(s: Services, p: URLSearchParams) {
  const q = strictQuery(p), limit = whole(p, 'limit', 20, MAX_PAGE), page = whole(p, 'page', 1, 10_000);
  const { total, cards } = await list(s.db, q, DEFAULTS, { limit, offset: (page - 1) * limit });
  return { total, page, limit, mods: cards.map((m) => summary(s, m)) };
}

/** What the site calls "published" is Public on its pages. */
export const visibilityOf = (status: string): string => (status === 'published' ? 'public' : status);
/** By its mod ID, its address, or one it had before. The ID comes first: it belongs to one mod, and anybody can give theirs a name that looks like it. */
export async function findMod({ s, me }: Asking, id: string): Promise<Project> {
  const k = id.toLowerCase(), known = (await s.db.one('select p.slug::text as slug from mod_ids m join projects p using (project_id) where m.identifier = $1', [k]))?.slug as string | undefined;
  for (let slug of new Set([known ?? k, k])) for (let i = 0; i < 3; i++) {
    let p = await findProject(s.db, slug, readerOf(me));
    if (p && !('moved' in p) && p.role && !readerOf(me, p.id)) p = await findProject(s.db, slug, null);  // a token for another of their mods
    if (p && !('moved' in p)) return p;
    if (!p?.moved || p.moved === slug) break; slug = p.moved;
  }
  throw new Refused('Mod not found', 404);
}
type Needs = Map<number, { mod_id: string; min_version: string }[]>;
async function needs(s: Services, ids: number[]): Promise<Needs> {
  const rows = await s.db.all('select release_id, coalesce(spelled, identifier) as identifier, min_version from release_dependencies where release_id = any ($1::bigint[]) order by identifier', [ids]), out: Needs = new Map();
  for (const r of rows) out.set(Number(r.release_id), [...out.get(Number(r.release_id)) ?? [], { mod_id: r.identifier, min_version: r.min_version }]);
  return out;
}
export const versionOut = (s: Services, r: Release, n: Needs, team = false) => ({
  version: r.version, mod_id: r.identifier, state: r.state, reason: r.retraction || null, game_versions: r.games, published_at: at(r.public_at), downloads: r.downloads, downloads_from_mod_db: r.moddb_downloads, changelog: r.changelog_md, dependencies: n.get(Number(r.release_id)) ?? [], sexual_content: r.sexual_content ?? [],
  built_on_github: r.built && (r.built.public || team) ? { repository: r.built.repository, commit: r.built.commit, workflow: r.built.workflow, run: r.built.run || null } : null, executable_files: r.programs.length ? { files: r.programs, reason: r.program_reason } : null,
  file: r.file_id && r.state !== 'blocked' ? { name: r.file_name, size: r.size_bytes, url: `${s.config.origin}/download/${r.file_id}/${encodeURIComponent(r.file_name!)}`, sha256: r.sha256 && hex(r.sha256), on_mod_db: r.there, signature: r.signature && toBase64url(r.signature) } : null,
});

export async function getMod(a: Asking, id: string, game = '') {
  const { s } = a, p = await findMod(a, id), { release } = pickRelease(await releasesOf(s.db, p.id, !!p.role), game), [d, images] = await Promise.all([release ? disclosureOf(s.db, release.release_id) : null, s.db.all("select image_id, object_key, role, hidden, width, height, caption from project_images where project_id = $1 and role <> 'icon' order by role = 'card' desc, position, image_id", [p.id])]);
  return {
    ...summary(s, p), visibility: visibilityOf(p.status), your_role: p.role, comments_open: p.comments_open, obsolete_reason: p.obsolete_note || null, team: p.team.map((m) => ({ username: m.handle, name: m.author, role: m.role })), downloads_from_mod_db: p.moddb_downloads, description: p.body, description_format: p.body_format, licence: p.licence_spdx, source: { access: p.source_access as (typeof SOURCES)[number][0] | null, url: p.source_url },
    links: { issues: p.issues_url, wiki: p.wiki_url, website: p.website_url, donate: p.donate_url, video: p.video_url }, images: images.map((i) => ({ id: Number(i.image_id), url: absolute(s, /^https:/.test(i.object_key) ? i.object_key : `/images/${i.object_key}`), width: i.width, height: i.height, caption: i.caption || null, thumbnail: i.role === 'card', in_slideshow: !i.hidden })),
    latest: release ? versionOut(s, release, await needs(s, [release.release_id]), !!p.role) : null, disclosure: d ? disclosedAs(d) : null, text: p.body_text,
  };
}
export async function getVersions(a: Asking, id: string) {
  const { s } = a, p = await findMod(a, id), all = await releasesOf(s.db, p.id, !!p.role), n = await needs(s, all.map((r) => r.release_id));
  const told = fitting(all, (r) => r.changelog_md, 1_000_000); return { slug: p.slug, versions: all.map((r) => ({ ...versionOut(s, r, n, !!p.role), ...(told.has(r) ? {} : { changelog: null }) })) };
}
/** One version, as it is written in the list of them. */
export async function findVersion(a: Asking, id: string, version: string, modId = ''): Promise<{ p: Project; r: Release }> {
  const p = await findMod(a, id), l = (await releasesOf(a.s.db, p.id, !!p.role)).filter((r) => r.version === version && (!modId || r.identifier?.toLowerCase() === modId.toLowerCase())); if (!l.length) throw new Refused('Version not found', 404);
  if (l.length > 1) throw new Refused(`Several files have the version ${version}. Say which with mod_id: ${l.map((r) => r.identifier).join(', ')}`, 409); return { p, r: l[0]! };
}
export async function getVersion(a: Asking, id: string, version: string, modId = '') { const { p, r } = await findVersion(a, id, version, modId); return versionNow(a, p, r.release_id); }
/** As it is after a change. */
export async function versionNow(a: Asking, p: Project, release: number) {
  const r = (await releasesOf(a.s.db, p.id, true)).find((x) => Number(x.release_id) === Number(release))!, d = await disclosureOf(a.s.db, r.release_id); return { slug: p.slug, ...versionOut(a.s, r, await needs(a.s, [r.release_id]), !!p.role), disclosure: d ? disclosedAs(d) : null };
}
export async function vocabulary(s: Services) {
  const [cats, tags, lines, games] = await Promise.all([categories(s), s.db.all<{ name: string }>('select name from tags order by lower(name)'), gameLines(s), s.db.all<{ version: string; line: string }>('select version, line from game_versions order by version_key desc')]);
  return { categories: cats.all.map((c) => ({ id: c.id, parent: c.parent, title: c.title })), tags: tags.map((t) => t.name), lines, games };
}
