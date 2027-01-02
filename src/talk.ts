// Comments, which are written on the Mod DB and read here, and following mods. For the site, the API and the MCP server.
import { onlyThere, stillWorks, type Access } from './auth/access.ts';
import { atMost, Refused } from './http.ts';
import type { Db, Services } from './services.ts';
import { holdMod } from './team.ts';

/** `replies`: how many a thread has, where this is its first comment. */
export interface Said { id: number; parent: number | null; about: string; body: string; at: Date; edited: Date | null; hidden: boolean; user: number | null; handle: string | null; name: string; avatar: string; staff: boolean; original: number | null; account: string | null; replies: number | null }
export interface Talk { said: Said[]; total: number; oldest: boolean; n: number; one: number; /** Replies of each thread. */ kids: number; after: number }
/** So many characters of replies in one answer. */
const ROOM = 1_000_000;

/** `n` threads after the first `from`, with `kids` replies in each after the first `after`. `one`: the thread that this comment is in, and always the comment itself. `hidden`: people whose comments the reader does not see. */
export async function readTalk(db: Db, slug: string, { oldest = false, n, from = 0, one = 0, hidden = [], kids, after = 0 }: { oldest?: boolean; n: number; from?: number; one?: number; hidden?: number[]; kids: number; after?: number }): Promise<Talk> {
  const order = `order by created_at ${oldest ? '' : 'desc'}, comment_id ${oldest ? '' : 'desc'}`, rows = await db.all<Said & { total: number }>(`with it as (select project_id from projects where slug = $1), roots as (
      select comment_id, count(*) over()::int as total, row_number() over (${order}) as place from comments c where project_id = (select project_id from it) and parent_id is null and ($2::bigint = 0 or comment_id = (select coalesce(parent_id, comment_id) from comments where comment_id = $2::bigint))
        and not coalesce(user_id = any ($3::bigint[]), false) and (hidden_at is null or exists (select 1 from comments k where k.parent_id = c.comment_id and k.hidden_at is null)) ${order} limit $4 offset $5),
    kids as (select k.comment_id, k.parent_id, r.place, length(k.body_md) as size, count(*) over (partition by k.parent_id)::int as many, row_number() over (partition by k.parent_id order by k.created_at, k.comment_id) as nth
      from comments k join roots r on r.comment_id = k.parent_id where k.hidden_at is null and not coalesce(k.user_id = any ($3::bigint[]), false)),
    asked as (select comment_id, sum(size) over (order by place, nth) as far from kids where nth > $7::bigint and nth <= $7::bigint + $6::bigint),
    shown as (select comment_id from roots union select comment_id from asked where far <= ${ROOM} union select comment_id from kids where comment_id = $2::bigint)
    select c.comment_id as id, c.parent_id as parent, c.about, c.body_md as body, c.created_at as at, c.edited_at as edited, c.hidden_at is not null as hidden, c.user_id as "user", u.handle::text, coalesce(u.display_name, c.moddb_name, '') as name, coalesce(u.avatar, '') as avatar, c.moddb_id as original, c.moddb_user as account, q.many as replies,
      exists (select 1 from project_members m where m.project_id = c.project_id and m.user_id = c.user_id and m.accepted_at is not null) as staff, (select max(total) from roots) as total
    from comments c left join users u using (user_id) left join (select distinct parent_id, many from kids) q on q.parent_id = c.comment_id where c.comment_id in (select comment_id from shown) order by c.created_at, c.comment_id`, [slug, one, hidden, n, from, kids, after]);
  if (!rows.length && from) return { ...await readTalk(db, slug, { oldest, n: 1, one, hidden, kids: 0 }), said: [], n };  // after the last one: how many there are is still asked
  return { said: rows, total: rows[0]?.total ?? 0, oldest, n, one, kids, after };
}
/** In the order they are shown in. `more`: replies that are not among these, and come after them. */
export function threadsOf(t: Talk): { root: Said; kids: Said[]; more: number }[] {
  const by = Map.groupBy(t.said, (x) => x.parent), roots = by.get(null) ?? []; if (!t.oldest) roots.reverse();
  return roots.map((root) => { const kids = by.get(root.id) ?? []; return { root, kids, more: Math.max((root.replies ?? 0) - t.after - kids.length, 0) }; });
}

/** Anybody may follow, as long as their account is open and their token works. */
const writes = async (t: Db, me: { user_id: number; access?: Access }, project: number): Promise<void> => { onlyThere(me, project); if (!await holdMod(t, [me.user_id], project)) throw new Refused('This account is closed.', 403); await stillWorks(t, me); };
// ---- following
/** `on`: follow or stop. Missing: the other of what it is now. Says what it is then. */
export async function follow(s: Services, me: { user_id: number; access?: Access }, project: number, on?: boolean): Promise<boolean> {
  await atMost(s, me, 'follow');
  return s.db.tx(async (t) => {
    if (!Number.isSafeInteger(project)) throw new Refused('Mod not found.', 404); await writes(t, me, project);
    if (!await t.one("select 1 from projects where project_id = $1 and status = 'published'", [project])) throw new Refused('Mod not found.', 404);
    const is = !!await t.one('select 1 from follows where user_id = $1 and project_id = $2', [me.user_id, project]), then = on ?? !is;
    if (then && !is) await t.one('insert into follows (user_id, project_id) values ($1, $2)', [me.user_id, project]); if (!then && is) await t.one('delete from follows where user_id = $1 and project_id = $2', [me.user_id, project]);
    return then;
  });
}
/** Told of its new versions, or not. Undefined: they do not follow it. */
export const ring = async (s: Services, me: { user_id: number }, project: number, on?: boolean): Promise<boolean | undefined> => (Number.isSafeInteger(project) ? (await s.db.one('update follows set notify = coalesce($3::boolean, not notify) where user_id = $1 and project_id = $2 returning notify', [me.user_id, project, on ?? null]))?.notify : undefined);
