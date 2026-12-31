// What somebody has asked for. It is all in the address, so a search can be sent, saved or gone back to.
import { AI_PARTS, FILTERS, SEXUAL_FILTER, SOURCES, type AiPart } from './ai.ts';

export const SIDES: [string, string][] = [['client', 'Client-side'], ['server', 'Server-side'], ['both', 'Client and server']];
export const KINDS: [string, string][] = [['mod', 'Mod'], ['modpack', 'Modpack'], ['tool', 'External tool'], ['other', 'Other']];
export const SORTS: [string, string][] = [['downloads', 'Most downloaded'], ['trending', 'Trending'], ['followers', 'Most followed'], ['rate', 'Highest follow rate'], ['new', 'Newest'], ['updated', 'Recently updated'], ['comments', 'Most comments'], ['name', 'Name']];
export const LICENCE_GROUPS: [string, string][] = [['permissive', 'MIT, Apache or BSD'], ['copyleft', 'GPL'], ['cc', 'Creative Commons'], ['reserved', 'All rights reserved']];
export const SPANS: [string, string][] = [['7', 'Last week'], ['31', 'Last month'], ['183', 'Last 6 months'], ['365', 'Last year']];

export const MANY = ['cat', 'v', 'tag', 'notag', 'by', 'noby', 'side', 'kind'] as const;
export const ONE = ['q', 'not', 'in', 'any', 'allv', 'min', 'max', 'followers', 'comments', 'updated', 'stale', 'after', 'before', 'image', 'obsolete', 'all', 'source', 'licence', 'sexual', 'sort', ...AI_PARTS] as const;
type Many = (typeof MANY)[number];
type One = (typeof ONE)[number];
export type Query = Record<Many, string[]> & Record<One, string>;

const inList = (list: readonly (readonly [string, ...unknown[]])[], v: string) => list.some(([k]) => k === v);
const CHECK: Partial<Record<Many | One, (v: string) => boolean>> = {
  v: (v) => v === 'any' || /^\d{1,3}\.\d{1,3}$/.test(v), side: (v) => inList(SIDES, v), kind: (v) => inList(KINDS, v), in: (v) => ['name', 'summary', 'author'].includes(v),
  source: (v) => inList(SOURCES, v), licence: (v) => inList(LICENCE_GROUPS, v), sexual: (v) => inList(SEXUAL_FILTER, v), sort: (v) => inList(SORTS, v), obsolete: (v) => v === '1' || v === 'only',
  after: isDay, before: isDay, cat: (v) => /^[a-z0-9-]{2,40}$/.test(v),
  ...Object.fromEntries((['any', 'allv', 'image', 'all'] as const).map((k) => [k, (v: string) => v === '1'])),
  ...Object.fromEntries((['min', 'max', 'followers', 'comments', 'updated', 'stale'] as const).map((k) => [k, (v: string) => /^[1-9]\d{0,8}$/.test(v)])),
  ...Object.fromEntries(AI_PARTS.map((k) => [k, (v: string) => inList(FILTERS[k].options, v)])),
};
function isDay(v: string): boolean { return /^\d{4}-\d\d-\d\d$/.test(v) && !Number.isNaN(Date.parse(v)); }

export function readQuery(p: URLSearchParams): Query {
  const q = {} as Query, ok = (k: Many | One, v: string) => v.length <= 200 && (CHECK[k]?.(v) ?? true);
  for (const k of MANY) q[k] = [...new Set(p.getAll(k).map((v) => v.trim()).filter((v) => v && ok(k, v)))].slice(0, 30);
  for (const k of ONE) { const v = (p.get(k) ?? '').trim(); q[k] = v && ok(k, v) ? v : ''; }
  if (p.get('noai') === '1') for (const k of AI_PARTS) q[k] = 'none';
  return q;
}
export const emptyQuery = (): Query => readQuery(new URLSearchParams());

export function writeQuery(q: Query): string {
  const p = new URLSearchParams();
  for (const k of MANY) for (const v of q[k]) p.append(k, v);
  const noai = isNoAi(q);
  if (noai) p.set('noai', '1');
  for (const k of ONE) if (q[k] && !(noai && AI_PARTS.includes(k as AiPart))) p.set(k, q[k]);
  const s = p.toString();
  return s && `?${s}`;
}
export const isNoAi = (q: Query): boolean => AI_PARTS.every((k) => q[k] === 'none');
export const linesOf = (q: Query, preferred: string): string[] => (q.v.includes('any') ? [] : q.v.length ? q.v : preferred ? [preferred] : []);

const n = (v: string) => Number(v).toLocaleString('en-GB');
export const longDay = (d: Date | string): string => new Date(d).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' });
const span = (d: string) => SPANS.find(([k]) => k === d)?.[1].toLowerCase() ?? (d === '730' ? 'last 2 years' : `last ${n(d)} days`);

/** Every filter in force, in words, each with the query that is left when it is taken off. */
export function filtersOn(q: Query, categoryTitle: (id: string) => string): { text: string; without: Query }[] {
  const out: { text: string; without: Query }[] = [], drop = (text: string, change: Partial<Query>) => out.push({ text, without: { ...q, ...change } });
  const each = (k: Many, say: (v: string) => string) => q[k].forEach((v) => drop(say(v), { [k]: q[k].filter((x) => x !== v) })), one = (k: One, say: (v: string) => string) => { if (q[k]) drop(say(q[k]), { [k]: '' }); };
  each('cat', categoryTitle);
  if (q.v.length) drop(q.v.includes('any') ? 'Any game version' : q.v.join(q.allv ? ' and ' : ' or '), { v: [], allv: '' });
  if (q.any && q.tag.length > 1) drop(q.tag.join(' or '), { tag: [], any: '' }); else each('tag', (v) => v);
  each('notag', (v) => `Not ${v}`); each('by', (v) => `Author: ${v}`); each('noby', (v) => `Not author: ${v}`); each('side', (v) => title(SIDES, v)); each('kind', (v) => title(KINDS, v));
  if (isNoAi(q)) drop('No AI', Object.fromEntries(AI_PARTS.map((k) => [k, '']))); else for (const k of AI_PARTS) one(k, (v) => `${FILTERS[k].title}: ${title(FILTERS[k].options, v)}`);
  one('source', (v) => `Source: ${title(SOURCES, v)}`); one('licence', (v) => title(LICENCE_GROUPS, v)); one('sexual', (v) => `Sexual content: ${title(SEXUAL_FILTER, v)}`);
  one('not', (v) => `Not “${v}”`); one('in', (v) => ({ name: 'Name only', summary: 'Summary only', author: 'Author only' })[v] ?? v);
  one('min', (v) => `${n(v)}+ downloads`); one('max', (v) => `Max ${n(v)} downloads`); one('followers', (v) => `${n(v)}+ followers`); one('comments', (v) => `${n(v)}+ comments`);
  one('updated', (v) => `Updated: ${span(v)}`); one('stale', (v) => `Not updated: ${span(v)}`); one('after', (v) => `Published after ${longDay(v)}`); one('before', (v) => `Published before ${longDay(v)}`);
  one('image', () => 'Has image'); one('obsolete', (v) => (v === 'only' ? 'Obsolete only' : 'Including obsolete')); one('all', () => 'Preferences ignored');
  return out;
}
export const title = (list: readonly (readonly [string, string, ...unknown[]])[], v: string): string => list.find(([k]) => k === v)?.[1] ?? v;

/** The search box takes plain words, and also: "exact words", -word, tag:Food, -tag:Cheat, by:Tyron */
export function words(text: string) {
  const w = { plain: [] as string[], phrases: [] as string[], minus: [] as string[], tag: [] as string[], notag: [] as string[], by: [] as string[], noby: [] as string[] };
  for (const [, no, key, quoted, bare] of text.matchAll(/(-?)(?:(by|tag):)?(?:"([^"]+)"|(\S+))/gi)) {
    const v = quoted ?? bare!, k = key?.toLowerCase();
    if (k === 'tag') w[no ? 'notag' : 'tag'].push(v); else if (k === 'by') w[no ? 'noby' : 'by'].push(v);
    else if (no && v) w.minus.push(v); else if (quoted) w.phrases.push(v); else w.plain.push(`${no}${v}`);
  }
  return w;
}
