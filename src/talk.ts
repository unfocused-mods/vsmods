// Comments: reading them, and writing, editing and removing them. For the site, the API and the MCP server.
import { stillWorks, type Access } from './auth/access.ts';
import { via, type Me } from './auth/session.ts';
import { recount, type Project } from './catalogue/project.ts';
import { atMost, Refused } from './http.ts';
import { tellComment } from './notify.ts';
import type { Db, Services } from './services.ts';
import { holdMod, stillMay } from './team.ts';

export const LONGEST = 10_000;
export interface Said { id: number; parent: number | null; kind: string; about: string; body: string; at: Date; edited: Date | null; hidden: boolean; user: number | null; handle: string | null; name: string; avatar: string; staff: boolean; original: number | null; account: string | null }
export interface Talk { said: Said[]; total: number; bugs: number; show: string; oldest: boolean; n: number; one: number }

/** `n` threads after the first `from`, with every reply in them. `one`: the thread that this comment is in. `hidden`: people whose comments the reader does not see. */
export async function readTalk(db: Db, slug: string, { show = '', oldest = false, n, from = 0, one = 0, hidden = [] }: { show?: '' | 'bug'; oldest?: boolean; n: number; from?: number; one?: number; hidden?: number[] }): Promise<Talk> {
  const rows = await db.all<Said & { total: number; bugs: number }>(`with it as (select project_id from projects where slug = $1), roots as (
      select comment_id, count(*) over()::int as total from comments c where project_id = (select project_id from it) and parent_id is null and ($2 = '' or kind = $2) and ($3::bigint = 0 or comment_id = (select coalesce(parent_id, comment_id) from comments where comment_id = $3::bigint))
        and not coalesce(user_id = any ($4::bigint[]), false) and (hidden_at is null or exists (select 1 from comments k where k.parent_id = c.comment_id and k.hidden_at is null)) order by created_at ${oldest ? '' : 'desc'}, comment_id ${oldest ? '' : 'desc'} limit $5 offset $6)
    select c.comment_id as id, c.parent_id as parent, c.kind, c.about, c.body_md as body, c.created_at as at, c.edited_at as edited, c.hidden_at is not null as hidden, c.user_id as "user", u.handle::text, coalesce(u.display_name, c.moddb_name, '') as name, coalesce(u.avatar, '') as avatar, c.moddb_id as original, c.moddb_user as account,
      exists (select 1 from project_members m where m.project_id = c.project_id and m.user_id = c.user_id and m.accepted_at is not null) as staff, (select max(total) from roots) as total, (select count(*)::int from comments b where b.project_id = c.project_id and b.kind = 'bug' and b.hidden_at is null) as bugs
    from comments c left join users u using (user_id) where (c.comment_id in (select comment_id from roots) or c.parent_id in (select comment_id from roots)) and not coalesce(c.user_id = any ($4::bigint[]), false) order by c.created_at, c.comment_id`, [slug, show, one, hidden, n, from]);
  if (!rows.length && from) return { ...await readTalk(db, slug, { show, oldest, n: 1, one, hidden }), said: [], n };  // after the last one: how many there are is still asked
  return { said: rows, total: rows[0]?.total ?? 0, bugs: rows[0]?.bugs ?? 0, show, oldest, n, one };
}

/** Anybody may comment and follow, as long as their account is open and their token works. */
const writes = async (t: Db, me: { user_id: number; access?: Access }, project: number): Promise<void> => { if (!await holdMod(t, [me.user_id], project)) throw new Refused('This account is closed.', 403); await stillWorks(t, me); };
const clean = (t: string, max: number): string => t.replace(/\r\n?/g, '\n').trim().slice(0, max);
export async function writeComment(s: Services, me: Me, p: Project, o: { body: string; kind: string; parent: number | null; mod: string; game: string }): Promise<number> {
  const body = clean(o.body, LONGEST), { kind, parent } = o, mod = clean(o.mod, 40), game = clean(o.game, 20);
  if (!p.comments_open) throw new Refused('Comments are closed.', 403); if (!body) throw new Refused('The comment is empty.'); if (!['comment', 'bug'].includes(kind)) throw new Refused('Unknown type of comment.'); await atMost(s, me, 'comment');
  const about = kind === 'bug' ? [mod && `Mod ${mod}`, game && `Game ${game}`].filter(Boolean).join(', ') : '';
  const id = await s.db.tx(async (t) => {
    await writes(t, me, p.id);
    if (parent && !await t.one('select 1 from comments where comment_id = $1 and project_id = $2 and parent_id is null and hidden_at is null', [parent, p.id])) throw new Refused('That comment is gone.', 404);
    const r = await t.one('insert into comments (project_id, parent_id, user_id, kind, about, body_md) values ($1, $2, $3, $4, $5, $6) returning comment_id', [p.id, parent, me.user_id, parent ? 'comment' : kind, parent ? '' : about, body]);
    await recount(t, p.id); return Number(r!.comment_id);
  });
  await tellComment(s.db, id).catch((e: unknown) => console.error('tell', e)); return id;
}
export async function editComment(s: Services, me: Me, p: Project, id: number, text: string): Promise<void> {
  const body = clean(text, 65_000); if (!body) throw new Refused('The comment is empty.');
  const done = await s.db.tx(async (t) => { await writes(t, me, p.id); return t.one('update comments set body_md = $3, edited_at = now() where comment_id = $1 and user_id = $2 and project_id = $4 and hidden_at is null and length($3) <= greatest($5::int, length(body_md)) returning 1', [id, me.user_id, body, p.id, LONGEST]); });
  if (!done) throw new Refused(body.length > LONGEST ? `A comment has ${LONGEST.toLocaleString('en')} characters at most.` : 'That is not your comment.', 403);
}
/** One's own, or any on a mod of one's own. */
export async function removeComment(s: Services, me: Me, p: Project, id: number): Promise<void> {
  const team = p.role === 'owner' || p.role === 'maintainer';
  await s.db.tx(async (t) => {
    if (team && !await t.one('select 1 from comments where comment_id = $1 and user_id = $2', [id, me.user_id])) await stillMay(t, me, p.id); else await writes(t, me, p.id);
    const r = await t.one('update comments c set hidden_at = now() where comment_id = $1 and project_id = $2 and ($3 or c.user_id = $4) and hidden_at is null returning c.user_id', [id, p.id, team, me.user_id]); if (!r) throw new Refused('That is not your comment.', 403);
    if (Number(r.user_id) !== Number(me.user_id)) await t.one("insert into audit_log (actor_id, via, action, subject, subject_id) values ($1, $3, 'comment.remove', 'comment', $2)", [me.user_id, id, via(me)]);
    await recount(t, p.id);
  });
}

// ---- following
/** `on`: follow or stop. Missing: the other of what it is now. Says what it is then. */
export async function follow(s: Services, me: { user_id: number; access?: Access }, project: number, on?: boolean): Promise<boolean> {
  await atMost(s, me, 'follow');
  return s.db.tx(async (t) => {
    if (!Number.isSafeInteger(project)) throw new Refused('Mod not found.', 404); await writes(t, me, project);
    if (!await t.one("select 1 from projects where project_id = $1 and status in ('published', 'unlisted', 'archived')", [project])) throw new Refused('Mod not found.', 404);
    const is = !!await t.one('select 1 from follows where user_id = $1 and project_id = $2', [me.user_id, project]), then = on ?? !is;
    if (then && !is) await t.one('insert into follows (user_id, project_id) values ($1, $2)', [me.user_id, project]); if (!then && is) await t.one('delete from follows where user_id = $1 and project_id = $2', [me.user_id, project]);
    if (then !== is) await t.one('update projects set follows = (select count(*) from follows f where f.project_id = $1) where project_id = $1', [project]); return then;
  });
}
/** Told of its new versions, or not. Undefined: they do not follow it. */
export const ring = async (s: Services, me: { user_id: number }, project: number, on?: boolean): Promise<boolean | undefined> => (Number.isSafeInteger(project) ? (await s.db.one('update follows set notify = coalesce($3::boolean, not notify) where user_id = $1 and project_id = $2 returning notify', [me.user_id, project, on ?? null]))?.notify : undefined);
