// What a person wants to see. Kept on the account, or in a cookie for somebody who has not signed in.
import type { Me } from './auth/session.ts';
import { SEXUAL_MASK } from './catalogue/ai.ts';
import type { Services } from './services.ts';

export const THEMES = [['system', 'System'], ['light', 'Light'], ['dark', 'Dark']] as const;
export type Theme = (typeof THEMES)[number][0];
export const themeOf = (x: unknown): Theme => (x === 'light' || x === 'dark' ? x : 'system');

export interface Prefs {
  hide: bigint;             // label bits never shown in lists
  warn: bigint;             // label bits shown with a label
  line: string;             // game version: '1.22', or '' for any
  hideObsolete: boolean;
  view: 'list' | 'grid';
  layout: 'original' | 'plain';
  theme: Theme;
  tags: string[];           // hidden
  authors: number[];        // hidden
  commenters: number[];     // hidden
}
export const DEFAULTS: Prefs = { hide: SEXUAL_MASK, warn: 0n, line: '', hideObsolete: true, view: 'list', layout: 'original', theme: 'system', tags: [], authors: [], commenters: [] };
const ALL_BITS = (1n << 63n) - 1n;

export async function readPrefs(s: Services, me: Me | null, cookie: string | undefined): Promise<Prefs> {
  if (!me) return fromCookie(cookie);
  const r = await s.db.one(`select p.*, coalesce((select array_agg(t.name) from user_blocks b join tags t on t.tag_id = b.ref_id where b.user_id = $1 and b.kind = 'tag'), '{}') as tags,
      coalesce((select array_agg(ref_id) from user_blocks where user_id = $1 and kind = 'author'), '{}') as authors, coalesce((select array_agg(ref_id) from user_blocks where user_id = $1 and kind = 'commenter'), '{}') as commenters
    from (select 1) x left join user_preferences p on p.user_id = $1`, [me.user_id]);
  if (!r) return DEFAULTS;
  const lists = { tags: r.tags, authors: r.authors.map(Number), commenters: r.commenters.map(Number) };
  return r.user_id === null ? { ...DEFAULTS, ...lists } : { hide: BigInt(r.hide_mask), warn: BigInt(r.warn_mask), line: r.game_line, hideObsolete: r.hide_obsolete, view: r.list_view, layout: r.body_layout, theme: r.theme, ...lists };
}

export async function savePrefs(s: Services, me: Me, p: Prefs): Promise<void> {
  await s.db.tx(async (db) => {
    await db.one(`insert into user_preferences (user_id, hide_mask, warn_mask, game_line, hide_obsolete, list_view, body_layout, theme) values ($1, $2, $3, $4, $5, $6, $7, $8)
      on conflict (user_id) do update set hide_mask = excluded.hide_mask, warn_mask = excluded.warn_mask, game_line = excluded.game_line, hide_obsolete = excluded.hide_obsolete, list_view = excluded.list_view, body_layout = excluded.body_layout, theme = excluded.theme`,
      [me.user_id, String(p.hide), String(p.warn), p.line, p.hideObsolete, p.view, p.layout, p.theme]);
    await db.one('delete from user_blocks where user_id = $1 and kind in (\'tag\', \'author\', \'commenter\')', [me.user_id]);
    await db.one('insert into user_blocks select $1, \'tag\', tag_id from tags where name = any ($2::text[])', [me.user_id, p.tags]);
    await db.one('insert into user_blocks select $1, \'author\', user_id from users where user_id = any ($2::bigint[])', [me.user_id, p.authors]);
    await db.one('insert into user_blocks select $1, \'commenter\', user_id from users where user_id = any ($2::bigint[])', [me.user_id, p.commenters]);
  });
}

export const toCookie = (p: Prefs): string => JSON.stringify({ h: String(p.hide), w: String(p.warn), l: p.line, o: p.hideObsolete ? 1 : 0, v: p.view, b: p.layout, d: p.theme, t: p.tags.slice(0, 40), a: p.authors.slice(0, 80), c: p.commenters.slice(0, 80) });

function fromCookie(text: string | undefined): Prefs {
  if (!text) return DEFAULTS;
  try {
    const j = JSON.parse(text), mask = (v: unknown) => (typeof v === 'string' && /^\d{1,19}$/.test(v) ? BigInt(v) & ALL_BITS : 0n), ids = (v: unknown) => (Array.isArray(v) ? v.filter((x) => Number.isSafeInteger(x)).slice(0, 80) : []);
    return {
      hide: typeof j.h === 'string' ? mask(j.h) : SEXUAL_MASK, warn: mask(j.w), line: /^\d{1,3}\.\d{1,3}$/.test(j.l) ? j.l : '', hideObsolete: j.o !== 0, view: j.v === 'grid' ? 'grid' : 'list', layout: j.b === 'plain' ? 'plain' : 'original', theme: themeOf(j.d),
      tags: Array.isArray(j.t) ? j.t.filter((x: unknown) => typeof x === 'string').slice(0, 40) : [], authors: ids(j.a), commenters: ids(j.c),
    };
  } catch { return DEFAULTS; }
}
