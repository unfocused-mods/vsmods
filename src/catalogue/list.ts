// Lists of mods. One place builds the conditions, so that a count, a page of results and a saved search always agree.
import type { Prefs } from '../prefs.ts';
import { kept } from '../lib/kept.ts';
import type { Db, Services } from '../services.ts';
import { ALL_RIGHTS, SEXUAL_MASK } from './ai.ts';
import { emptyQuery, every, linesOf, TICK_KEYS, TICKS, words, type Query } from './query.ts';

export interface Card {
  id: number; slug: string; name: string; summary: string; handle: string; author: string; avatar: string; owner_id: number; category_id: string; kind: string; tags: string[];
  downloads: number; follows: number; comments: number; updated_at: Date; published_at: Date; side: string | null; lines: string[]; labels: bigint; obsolete: boolean; obsolete_note: string; image: string | null; /** A smaller copy of it, when there is one. */ small: string | null; /** About square, or taller. */ tall: boolean; ids: string[];
}
const COLUMNS = `p.project_id as id, p.slug::text, p.name, p.summary, u.handle::text, u.display_name as author, u.avatar, p.owner_id, p.category_id, p.kind::text, p.tags, p.downloads, p.follows, p.comment_count as comments,
  p.updated_at, p.published_at, p.side::text, p.game_lines as lines, p.labels, p.obsolete, p.obsolete_note, (select i.object_key from project_images i where i.project_id = p.project_id and i.role = 'card') as image, (select i.small from project_images i where i.project_id = p.project_id and i.role = 'card') as small, coalesce((select i.height >= 0.9 * i.width from project_images i where i.project_id = p.project_id and i.role = 'card'), false) as tall,
  array(select coalesce(m.spelled, m.identifier) from mod_ids m where m.project_id = p.project_id order by 1) as ids`;
const FROM = 'from projects p join users u on u.user_id = p.owner_id';
const asCard = (r: any): Card => ({ ...r, labels: BigInt(r.labels) });

const RATE = '(p.follows + 1.0) / (p.downloads + 400)';
const ORDER: Record<string, string> = {
  downloads: 'p.downloads desc', trending: 'p.trend desc, p.updated_at desc', followers: 'p.follows desc', rate: `${RATE} desc`, new: 'p.published_at desc', updated: 'p.updated_at desc', comments: 'p.comment_count desc', name: 'lower(p.name)',
};
const squash = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');
const like = (s: string) => `%${s.replace(/[\\%_]/g, '\\$&')}%`;

class Where {
  readonly args: unknown[] = [];
  readonly parts: string[] = ["p.status = 'published'"];
  arg(v: unknown): string { this.args.push(v); return `$${this.args.length}`; }
  add(sql: string): void { this.parts.push(sql); }
  toString(): string { return this.parts.map((x) => `(${x})`).join(' and '); }
}

export function conditions(q: Query, prefs: Prefs): { where: Where; text: string } {
  const w = new Where(), t = words(q.q), low = (l: string[]) => l.map((x) => x.toLowerCase()), lines = linesOf(q, prefs.line);
  const tags = [...q.tag, ...t.tag], notags = [...q.notag, ...t.notag], by = low([...q.by, ...t.by]), noby = low([...q.noby, ...t.noby]);
  if (lines.length) w.add(`p.game_lines ${q.allv ? '@>' : '&&'} ${w.arg(lines)}::text[]`);
  if (q.cat.length) w.add(`p.category_id in (select category_id from categories where category_id = any (${w.arg(q.cat)}::text[]) or parent_id = any (${w.arg(q.cat)}::text[]))`);
  const tagNames = (l: string[]) => `(select coalesce(array_agg(name), '{}') from tags where lower(name) = any (${w.arg(low(l))}::text[]))`;
  if (tags.length) w.add(q.any ? `p.tags && ${tagNames(tags)}` : `p.tags @> ${tagNames(tags)} and cardinality(${tagNames(tags)}) = ${w.arg(new Set(low(tags)).size)}::int`);
  if (notags.length) w.add(`not p.tags && ${tagNames(notags)}`);
  const people = (l: string[]) => `(lower(u.handle::text) = any (${w.arg(l)}::text[]) or lower(u.display_name) = any (${w.arg(l)}::text[]) or u.user_id in (select user_id from old_handles where leads and handle = any (${w.arg(l)}::text[]::citext[])))`;
  if (by.length) w.add(people(by));
  if (noby.length) w.add(`not ${people(noby)}`);
  for (const k of ['side', 'kind'] as const) if (q[k] && q[k].length < every(k).length) w.add(`p.${k}::text = any (${w.arg(q[k])}::text[])`);
  for (const [k, sql] of [['min', 'p.downloads >='], ['max', 'p.downloads <='], ['followers', 'p.follows >='], ['comments', 'p.comment_count >=']] as const) if (q[k]) w.add(`${sql} ${w.arg(Number(q[k]))}::int`);
  if (q.updated) w.add(`p.updated_at > now() - make_interval(days => ${w.arg(Number(q.updated))}::int)`);
  if (q.stale) w.add(`p.updated_at < now() - make_interval(days => ${w.arg(Number(q.stale))}::int)`);
  if (q.after) w.add(`p.published_at >= ${w.arg(q.after)}::text::date`);
  if (q.before) w.add(`p.published_at < ${w.arg(q.before)}::text::date + 1`);
  if (q.image) w.add("exists (select 1 from project_images i where i.project_id = p.project_id and i.role = 'card')");
  // The ticked lists. What is not ticked is left out, whatever else the mod has, and a list that was changed replaces the preferences for it.
  let off = 0n, asked = 0n;
  for (const k of TICK_KEYS) {
    const on = q[k], all = TICKS[k].options.reduce((m, [, , bit]) => m | (bit ?? 0n), 0n); if (!on || !all) continue;
    asked |= all; if (k === 'source') continue;
    for (const [v, , bit] of TICKS[k].options) if (bit && !on.includes(v)) off |= bit;
    if (!on.includes('none')) w.add(`p.labels & ${all} <> 0`);
  }
  if (off) w.add(`p.labels & ${off} = 0`);
  const oneOf = (k: 'source' | 'licence' | 'status', sql: Record<string, string>) => { if (q[k] && q[k].length < every(k).length) w.add(q[k].map((v) => `(${sql[v]})`).join(' or ') || 'false'); };
  const LICENCE = { permissive: "p.licence_spdx ~ '^(MIT|Apache|BSD|Unlicense|MPL)'", copyleft: "p.licence_spdx ~ '^[AL]?GPL'", cc: "p.licence_spdx like 'CC%'", reserved: `p.licence_spdx = '${ALL_RIGHTS}'` };
  oneOf('source', { available: "p.source_access in ('public', 'in_package')", closed: "p.source_access = 'closed'" });
  oneOf('licence', { ...LICENCE, other: `not coalesce(${Object.values(LICENCE).map((x) => `(${x})`).join(' or ')}, false)` });
  oneOf('status', { current: 'not p.obsolete', obsolete: 'p.obsolete' });
  if (!q.all) {  // asking for an author by name beats having hidden them
    const own = by.length ? ` or ${people(by)}` : '', mine = (sql: string) => w.add(`${sql}${own}`), hide = prefs.hide & ~asked;
    if (hide & ~SEXUAL_MASK) mine(`p.labels & ${hide & ~SEXUAL_MASK} = 0`);
    if (hide & SEXUAL_MASK) w.add(`p.labels & ${hide & SEXUAL_MASK} = 0`);  // only asking for it shows it
    if (prefs.hideObsolete && !q.status) mine('not p.obsolete');
    if (!q.hidden) {
      if (prefs.authors.length) mine(`p.owner_id <> all (${w.arg(prefs.authors)}::bigint[])`);
      const hidden = prefs.tags.filter((x) => !low(tags).includes(x.toLowerCase()));
      if (hidden.length) mine(`not p.tags && ${w.arg(hidden)}::text[]`);
    }
  }
  const everything = "(p.name || ' ' || p.summary || ' ' || u.display_name || ' ' || array_to_string(p.tags, ' '))";
  for (const x of [...t.minus, ...q.not.split(/\s+/).filter(Boolean)]) w.add(`${everything} not ilike ${w.arg(like(x))}`);
  for (const x of t.phrases) w.add(`${everything} ilike ${w.arg(like(x))}`);
  return { where: w, text: t.plain.join(' ').slice(0, 120) };
}

/** The conditions with the words that are searched for. */
export function whereOf(q: Query, prefs: Prefs): { where: Where; text: string; key: string } {
  const { where, text } = conditions(q, prefs), key = squash(text), field = q.in; if (!text) return { where, text, key };
  where.add(field === 'author' ? `(u.display_name ilike ${where.arg(like(text))} or u.handle::text ilike ${where.arg(like(text))})`
    : field === 'name' ? `p.name_key like ${where.arg(like(key))}` : field === 'summary' ? `p.summary ilike ${where.arg(like(text))}`
      : `(p.search @@ websearch_to_tsquery('english', ${where.arg(text)}) or p.search @@ websearch_to_tsquery('simple', ${where.arg(text)})${key ? ` or p.name_key like ${where.arg(like(key))}` : ''} or exists (select 1 from mod_ids m where m.project_id = p.project_id and m.identifier = ${where.arg(text.toLowerCase())}))`);
  return { where, text, key };
}

export interface Listing { total: number; cards: Card[]; loose: boolean; where: Where }

export async function list(db: Db, q: Query, prefs: Prefs, { limit = 60, offset = 0, sort = q.sort, total: counted = true } = {}): Promise<Listing> {
  const { where, text, key } = whereOf(q, prefs), field = q.in;
  // Postgres wants every argument it is given to be used, so those for the order are added after the conditions and not kept with them.
  const page = async (where: Where, order: string, more: unknown[] = []) => {
    const n = where.args.length, by = `${order.replace(/\?(\d)/g, (_, i: string) => `$${n + Number(i)}::text`)}, p.project_id desc`;
    // Which ones first, and only then what a card shows of them: pictures and ids of ten thousand mods are not needed to list sixty.
    // Counting them all takes longer than finding the first few, so that is left out where nobody is told the number.
    const rows = await db.all(`select ${COLUMNS}, h.total from (${counted ? '' : `select hit, 0 as total, row_number() over () as place from (select p.project_id as hit ${FROM} where ${where} order by ${by} limit ${Number(limit)}) x`}${!counted ? '' : `select p.project_id as hit, count(*) over() as total, row_number() over (order by ${by}) as place ${FROM} where ${where} order by place limit ${Number(limit)} offset ${Number(offset)}`}) h
      join projects p on p.project_id = h.hit join users u on u.user_id = p.owner_id order by h.place`, [...where.args, ...more]);
    const total = rows.length ? Number(rows[0]!.total) : offset ? await countWhere(db, where) : 0;
    return { total, cards: rows.map(asCard), where };
  };
  if (!text) return { ...await page(where, ORDER[sort || 'downloads']!), loose: false };

  // Exact name, start of a name, inside a name, then the words anywhere. Popular ones first among equals.
  const exact = sort ? await page(where, ORDER[sort]!) : await page(where, `(case when p.name_key = ?1 then 90 when p.name_key like ?1 || '%' then 40 when p.name_key like '%' || ?1 || '%' then 25 else 0 end
    + ts_rank(p.search, websearch_to_tsquery('english', ?2)) * 20 + ln(p.downloads + 10)) desc`, [key, text]);
  if (exact.total || field || key.length < 3) return { ...exact, loose: false };

  // Nothing: allow for a slip of the keyboard.
  const near = conditions(q, prefs).where;
  near.add(`(p.name % ${near.arg(text)}::text or p.name_key % ${near.arg(key)}::text)`);
  return { ...sort ? await page(near, ORDER[sort]!) : await page(near, 'greatest(similarity(p.name, ?2), similarity(p.name_key, ?1)) desc', [key, text]), loose: true };
}

const countWhere = async (db: Db, where: Where): Promise<number> => Number((await db.one(`select count(*) as n ${FROM} where ${where}`, where.args))!.n);
export const count = async (db: Db, q: Query, prefs: Prefs): Promise<number> => (await list(db, q, prefs, { limit: 1 })).total;

/** How many of these have each tag, side and category. */
export const tallies = (s: Services, where: Where): Promise<Tallies> => kept(s, `tallies:${where}:${JSON.stringify(where.args)}`, 60, () => tally(s.db, where));
export interface Tallies { tags: [string, number][]; sides: Map<string, number>; categories: Map<string, number> }
async function tally(db: Db, where: Where): Promise<Tallies> {
  const rows = await db.all<{ kind: string; k: string; n: number }>(`with x as materialized (select p.tags, p.side, p.category_id ${FROM} where ${where})
    (select 'tag' as kind, t as k, count(*)::int as n from x, unnest(x.tags) t group by t order by n desc, t limit 200)
    union all select 'side', side::text, count(*)::int from x where side is not null group by side
    union all select 'cat', category_id, count(*)::int from x group by category_id`, where.args);
  const of = (kind: string) => rows.filter((r) => r.kind === kind).map((r): [string, number] => [r.k, Number(r.n)]);
  return { tags: of('tag'), sides: new Map(of('side')), categories: new Map(of('cat')) };
}

/** What is listed below a mod, by its address: what needs it, what else its author made, and what is like it. */
export async function beside(db: Db, slug: string, prefs: Prefs): Promise<{ needed: Card[]; others: Card[]; similar: Card[] }> {
  const { where } = conditions(emptyQuery(), prefs), it = where.arg(slug), hide = where.arg(String(prefs.hide));
  const rows = await db.all(`with it as (select project_id, owner_id, category_id, tags from projects where slug = ${it}), chosen as (
      (select 'needed' as why, p.project_id, p.downloads::float8 as score from projects p where p.status = 'published' and p.labels & ${hide}::bigint = 0 and p.current_release in (select d.release_id from it join mod_ids m on m.project_id = it.project_id join release_dependencies d on d.identifier = m.identifier) order by 3 desc limit 12)
      union all (select 'others', p.project_id, p.downloads from it join projects p on p.owner_id = it.owner_id and p.project_id <> it.project_id where p.status = 'published' order by 3 desc limit 12)
      union all (select 'similar', p.project_id, (select count(*) from unnest(p.tags) t where t = any (it.tags)) * 2 + log(p.downloads + 1) from it join projects p on p.category_id = it.category_id and p.owner_id <> it.owner_id join users u on u.user_id = p.owner_id where ${where} order by 3 desc limit 12))
    select ${COLUMNS}, c.why ${FROM} join chosen c on c.project_id = p.project_id order by c.score desc`, where.args);
  const of = (why: string) => rows.filter((r) => r.why === why).map(asCard); return { needed: of('needed'), others: of('others'), similar: of('similar') };
}

/** Somebody's own mods and those they help with, whoever else can see them. What is unfinished comes first. */
export interface OwnCard extends Card { status: string; away: string | null; /** Versions that have the answers of the one before. */ carried: number; /** Null: they own it. */ role: string | null; version: string | null }
export async function ownCards(db: Db, user: number, sort: string): Promise<OwnCard[]> {
  return (await db.all(`select ${COLUMNS}, p.status::text, case when p.owner_id <> $1 then (select m.role::text from project_members m where m.project_id = p.project_id and m.user_id = $1) end as role, (select r.version from releases r where r.release_id = p.current_release) as version, p.away, (select count(*)::int from releases r join ai_disclosures a using (release_id) where r.project_id = p.project_id and r.state = 'public' and a.carried_from is not null) as carried
    ${FROM} where p.owner_id = $1 or exists (select 1 from project_members m where m.project_id = p.project_id and m.user_id = $1 and m.accepted_at is not null) order by p.status = 'draft' desc, ${ORDER[sort] ?? ORDER.updated}, p.project_id limit 1000`, [user])).map(asCard) as OwnCard[];
}
export async function cardsById(db: Db, ids: number[], order = 'p.updated_at desc'): Promise<Card[]> {
  return (await db.all(`select ${COLUMNS} ${FROM} where p.project_id = any ($1::bigint[]) and p.status = 'published' order by ${order}`, [ids])).map(asCard);
}
