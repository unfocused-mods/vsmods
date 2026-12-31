// What somebody has asked for. It is all in the address, so a search can be sent, saved or gone back to.
import type { Prefs } from '../prefs.ts';
import { AI_PARTS, AI_PLACES, AI_TICKS, CLOSED, SEXUAL_RULES, type AiPart, type Option } from './ai.ts';

export const SIDES: [string, string][] = [['client', 'Client-side'], ['server', 'Server-side'], ['both', 'Client and server']];
export const KINDS: [string, string][] = [['mod', 'Mod'], ['modpack', 'Modpack'], ['tool', 'External tool'], ['other', 'Other']];
export const SORTS: [string, string][] = [['downloads', 'Most downloaded'], ['trending', 'Trending'], ['followers', 'Most followed'], ['rate', 'Highest follow rate'], ['new', 'Newest'], ['updated', 'Recently updated'], ['comments', 'Most comments'], ['name', 'Name']];
export const LICENCE_GROUPS: [string, string][] = [['permissive', 'MIT, Apache, BSD, MPL'], ['copyleft', 'GPL'], ['cc', 'Creative Commons'], ['reserved', 'All rights reserved'], ['other', 'Other']];
export const SPANS: [string, string][] = [['7', 'Last week'], ['31', 'Last month'], ['183', 'Last 6 months'], ['365', 'Last year']];

/** Lists to tick. What is ticked is shown. Until somebody changes one, it follows their preferences. */
export const TICKS = {
  ...AI_TICKS, source: { title: 'Source', options: [['available', 'Available'], ['closed', 'Closed', CLOSED.bit]] }, licence: { title: 'Licence', options: LICENCE_GROUPS },
  sexual: { title: 'Sexual content', options: [['none', 'None'], ...SEXUAL_RULES.map((r) => [r.place, r.title, r.bit])] }, side: { title: 'Side', options: SIDES }, kind: { title: 'Type', options: KINDS },
  status: { title: 'Status', options: [['current', 'Current'], ['obsolete', 'Obsolete']] },
} as unknown as Record<Tick, { title: string; options: readonly Option[] }>;
export type Tick = AiPart | 'source' | 'licence' | 'sexual' | 'side' | 'kind' | 'status';
export const TICK_KEYS = Object.keys(TICKS) as Tick[];
export const MANY = ['cat', 'v', 'tag', 'notag', 'by', 'noby'] as const;
export const ONE = ['q', 'not', 'in', 'any', 'allv', 'min', 'max', 'followers', 'comments', 'updated', 'stale', 'after', 'before', 'image', 'hidden', 'all', 'sort'] as const;
type Many = (typeof MANY)[number];
type One = (typeof ONE)[number];
export type Query = Record<Many, string[]> & Record<One, string> & Record<Tick, string[] | null>;

const inList = (list: readonly (readonly [string, ...unknown[]])[], v: string) => list.some(([k]) => k === v);
const CHECK: Partial<Record<Many | One, (v: string) => boolean>> = {
  v: (v) => v === 'any' || /^\d{1,3}\.\d{1,3}$/.test(v), in: (v) => ['name', 'summary', 'author'].includes(v),
  sort: (v) => inList(SORTS, v),
  after: isDay, before: isDay, cat: (v) => /^[a-z0-9-]{2,40}$/.test(v),
  ...Object.fromEntries((['any', 'allv', 'image', 'hidden', 'all'] as const).map((k) => [k, (v: string) => v === '1'])),
  ...Object.fromEntries((['min', 'max', 'followers', 'comments', 'updated', 'stale'] as const).map((k) => [k, (v: string) => /^[1-9]\d{0,8}$/.test(v)])),
};
function isDay(v: string): boolean { return /^\d{4}-\d\d-\d\d$/.test(v) && !Number.isNaN(Date.parse(v)); }

export function readQuery(p: URLSearchParams): Query {
  const q = {} as Query, ok = (k: Many | One, v: string) => v.length <= 200 && (CHECK[k]?.(v) ?? true);
  for (const k of MANY) q[k] = [...new Set(p.getAll(k).map((v) => v.trim()).filter((v) => v && ok(k, v)))].slice(0, 30);
  for (const k of ONE) { const v = (p.get(k) ?? '').trim(); q[k] = v && ok(k, v) ? v : ''; }
  // "side=client,server", or once for each as a plain form sends them. "-" is a list with nothing ticked.
  for (const k of TICK_KEYS) { const l = p.getAll(k).flatMap((v) => v.split(',')).map((v) => v.trim()), on = every(k).filter((v) => l.includes(v)); q[k] = on.length || l.includes('-') ? on : null; }
  if (p.get('noai') === '1') for (const k of AI_PARTS) q[k] = ['none'];
  if (p.get('ai') === 'any') for (const k of AI_PARTS) q[k] = every(k);
  return q;
}
export const every = (k: Tick): string[] => TICKS[k].options.map(([v]) => v);
/** What is ticked before anybody touches it. */
export const usual = (k: Tick, prefs: Prefs, all = ''): string[] => (all ? every(k) : k === 'status' ? (prefs.hideObsolete ? ['current'] : every(k)) : TICKS[k].options.filter(([, , bit]) => !bit || !(prefs.hide & bit)).map(([v]) => v));
export const ticked = (q: Query, k: Tick, prefs: Prefs): string[] => q[k] ?? usual(k, prefs, q.all);
/** What is just as the preferences have it asks for nothing. */
export function settle(q: Query, prefs: Prefs): Query { if (same(q.v, [usualLine(prefs)])) q.v = []; for (const k of TICK_KEYS) if (q[k] && same(q[k], usual(k, prefs, q.all))) q[k] = null; return q; }
export const usualLine = (prefs: Prefs): string => prefs.line || 'any';
const same = (a: string[] | null, b: string[]) => a?.join() === b.join(), full = (q: Query, k: Tick) => same(q[k], every(k));
export const emptyQuery = (): Query => readQuery(new URLSearchParams());

export function writeQuery(q: Query): string {
  const p = new URLSearchParams();
  for (const k of MANY) for (const v of q[k]) p.append(k, v);
  const noai = isNoAi(q), any = isAnyAi(q);
  if (noai) p.set('noai', '1'); if (any) p.set('ai', 'any');
  for (const k of TICK_KEYS) if (q[k] && !((noai || any) && k in AI_TICKS)) p.set(k, q[k].join() || '-');
  for (const k of ONE) if (q[k]) p.set(k, q[k]);
  const s = p.toString().replaceAll('%2C', ',');
  return s && `?${s}`;
}
export const isNoAi = (q: Query): boolean => AI_PARTS.every((k) => same(q[k], ['none']));
export const isAnyAi = (q: Query): boolean => AI_PARTS.every((k) => full(q, k));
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
  each('notag', (v) => `Not ${v}`); each('by', (v) => `Author: ${v}`); each('noby', (v) => `Not author: ${v}`);
  const list = (k: Tick) => { if (q[k]) drop(`${TICKS[k].title}: ${full(q, k) ? 'Any' : TICKS[k].options.filter(([v]) => q[k]!.includes(v)).map(([, t]) => t).join(', ') || 'Nothing'}`, { [k]: null }); };
  if (isNoAi(q) || isAnyAi(q)) drop(isNoAi(q) ? 'No AI' : 'Any AI usage', Object.fromEntries(AI_PARTS.map((k) => [k, null])));
  else {
    list('code');
    // Ten parts, but one line for each thing that was asked: "No AI-generated textures, UI".
    const names = (l: readonly AiPart[]) => l.map((k) => (/^[A-Z][a-z]/.test(TICKS[k].title) ? TICKS[k].title.toLowerCase() : TICKS[k].title)).join(', ');
    const named = (l: AiPart[], of: readonly AiPart[], all: string, sep = '') => { const rest = of.filter((k) => !l.includes(k)); return !rest.length ? all : rest.length < 4 && rest.length < l.length ? `${all}, except ${names(rest)}` : `${sep} ${names(l)}`; };
    const put = (v: string, words: string, all: string, sep = '') => {
      const can = AI_PLACES.filter((k) => every(k).includes(v)), off = can.filter((k) => q[k] && !q[k].includes(v)); if (!off.length) return;
      drop(words + named(off, can, all, sep), Object.fromEntries(off.map((k) => { const l = every(k).filter((x) => x === v || q[k]!.includes(x)); return [k, l.length === every(k).length ? null : l]; })));
    };
    put('generated', 'No AI-generated', ' assets or text'); put('llm_tools', 'No LLM with tools', '', ':'); put('none', 'With AI', ': all assets and text', ':');
    const open = AI_PLACES.filter((k) => full(q, k)); if (open.length) drop(`Any AI${named(open, AI_PLACES, ': assets and text', ':')}`, Object.fromEntries(open.map((k) => [k, null])));
  }
  for (const k of ['source', 'licence', 'sexual', 'side', 'kind', 'status'] as const) list(k);
  one('not', (v) => `Not “${v}”`); one('in', (v) => ({ name: 'Name only', summary: 'Summary only', author: 'Author only' })[v] ?? v);
  one('min', (v) => `${n(v)}+ downloads`); one('max', (v) => `Max ${n(v)} downloads`); one('followers', (v) => `${n(v)}+ followers`); one('comments', (v) => `${n(v)}+ comments`);
  one('updated', (v) => `Updated: ${span(v)}`); one('stale', (v) => `Not updated: ${span(v)}`); one('after', (v) => `Published after ${longDay(v)}`); one('before', (v) => `Published before ${longDay(v)}`);
  one('image', () => 'Has image'); one('hidden', () => 'Including hidden authors and tags'); one('all', () => 'Preferences ignored');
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
