// Comments on a mod: one level of replies, and bug reports among them. Those from the official Mod DB say so.
import { holdMod, stillMay } from '../team.ts';
import { Hono } from 'hono';
import { limit, Refused, signedIn, type App, type Ctx } from '../http.ts';
import { recount, type Project } from '../catalogue/project.ts';
import { safeMarkdown } from '../lib/markdown.ts';
import { shownHere, tellComment } from '../notify.ts';
import { projectAt } from './mod.ts';
import { commentUrl, officialUrl } from '../publish/publish.ts';
import { ago, day, face, html, many, modUrl, num, option, outLink, raw, tick, userUrl, type Html, type View } from './parts.ts';

const KINDS = ['comment', 'bug'], PAGE = 30, LONGEST = 10_000;
export const comments = new Hono<App>();

interface Said { id: number; parent: number | null; kind: string; about: string; body: string; at: Date; edited: Date | null; hidden: boolean; user: number | null; handle: string | null; name: string; avatar: string; staff: boolean; original: number | null; account: string | null }
/** One page of them. Asked for by the mod's address, so that it can be asked together with the mod. */
export interface Talk { said: Said[]; total: number; bugs: number; show: string; oldest: boolean; n: number; one: number }

export async function talkOf(c: Ctx, slug: string): Promise<Talk> {
  const q = c.req.query(), show = q.show === 'bug' ? 'bug' : '', oldest = q.sort === 'old', n = Math.min(Math.max(Math.trunc(Number(q.n)) || PAGE, PAGE), 600), one = /^\d{1,15}$/.test(q.at ?? '') ? Number(q.at) : 0, hidden = c.get('prefs').commenters;
  const rows = await c.get('s').db.all<Said & { total: number; bugs: number }>(`with it as (select project_id from projects where slug = $1), roots as (
      select comment_id, count(*) over()::int as total from comments c where project_id = (select project_id from it) and parent_id is null and ($2 = '' or kind = $2) and ($3::bigint = 0 or comment_id = (select coalesce(parent_id, comment_id) from comments where comment_id = $3::bigint))
        and not coalesce(user_id = any ($4::bigint[]), false) and (hidden_at is null or exists (select 1 from comments k where k.parent_id = c.comment_id and k.hidden_at is null)) order by created_at ${oldest ? '' : 'desc'}, comment_id ${oldest ? '' : 'desc'} limit $5)
    select c.comment_id as id, c.parent_id as parent, c.kind, c.about, c.body_md as body, c.created_at as at, c.edited_at as edited, c.hidden_at is not null as hidden, c.user_id as "user", u.handle::text, coalesce(u.display_name, c.moddb_name, '') as name, coalesce(u.avatar, '') as avatar, c.moddb_id as original, c.moddb_user as account,
      exists (select 1 from project_members m where m.project_id = c.project_id and m.user_id = c.user_id and m.accepted_at is not null) as staff, (select max(total) from roots) as total, (select count(*)::int from comments b where b.project_id = c.project_id and b.kind = 'bug' and b.hidden_at is null) as bugs
    from comments c left join users u using (user_id) where (c.comment_id in (select comment_id from roots) or c.parent_id in (select comment_id from roots)) and not coalesce(c.user_id = any ($4::bigint[]), false) order by c.created_at, c.comment_id`, [slug, show, one, hidden, n]);
  return { said: rows, total: rows[0]?.total ?? 0, bugs: rows[0]?.bugs ?? 0, show, oldest, n, one };
}

/** Comments this reader has not seen, and new versions they were told of. The script says when they were on the screen. */
export interface News { rows: { id: number; until: number }[]; fresh: Set<number> }
export async function newsOf(c: Ctx, p: Project, t: Talk): Promise<News> { const me = c.get('me'); return me?.unread ? shownHere(c.get('s').db, me.user_id, p.id, t.said.filter((x) => !x.hidden).map((x) => x.id)) : { rows: [], fresh: new Set() }; }

export function commentsPart(c: Ctx, v: View, p: Project, t: Talk, news: News): Html {
  const me = c.get('me'), s = c.get('s'), { one } = t, base = modUrl(p, 'comments'), team = p.role === 'owner' || p.role === 'maintainer', moderator = !!me && me.role !== 'user', roots = t.said.filter((x) => x.parent === null); if (!t.oldest) roots.reverse();
  const say = (x: Said, kids: Said[] | null): Html => {
    const mine = !!me && me.user_id === x.user, badge = x.user === p.owner_id ? 'Author' : x.staff ? 'Team' : '', long = Math.max(LONGEST, x.body.length);
    if (x.hidden) return html`<article class="say" id="c${x.id}"><span class="face"></span><div><p class="with">Comment removed.</p>${kids?.length ? html`<div class="kids">${kids.map((k) => say(k, null))}</div>` : ''}</div></article>`;
    return html`<article class="say${one === x.id ? ' lit' : ''}" id="c${x.id}">${face(v, x.name, x.avatar)}<div><div class="top"><b><a href="${x.handle ? userUrl(x.handle) : `${userUrl(encodeURIComponent(x.name))}?moddb=${x.account}`}" ${!x.handle && raw('rel="nofollow"')}>${x.name}</a></b>${badge && html`<span class="badge">${badge}</span>`}${mine && html`<span class="badge you">You</span>`}${x.kind === 'bug' && html`<span class="badge thin">Bug report</span>`}<time datetime="${new Date(x.at).toISOString()}" title="${day(x.at)}">${ago(x.at)}</time>${news.fresh.has(Number(x.id)) && html`<span class="hl new">New</span>`}${x.edited && html`<span>Edited</span>`}${x.original && p.official_page && html`<a class="from" href="${commentUrl(s, p.official_page, x.original)}" target="_blank" rel="noopener noreferrer nofollow">Imported from the Mod DB</a>`}</div>
${x.about && html`<p class="with">${x.about}</p>`}<div class="copy"><div>${raw(safeMarkdown(x.body))}</div></div>
<div class="act">${me && kids && p.comments_open && html`<details class="reply"><summary class="link">Reply</summary>${writer(base, { parent: x.id })}</details>`}<a class="link" href="${base}?at=${x.id}#c${x.id}" data-permalink>Permalink</a>${mine && html`<details class="reply"><summary class="link">Edit</summary>${writer(base, { edit: x.id, body: x.body, longest: long })}</details>`}${mine || team ? html`<form method="post" action="${base}/${x.id}/remove"><button class="link">${mine ? 'Delete' : 'Remove'}</button></form>` : ''}${me && !mine && x.user && html`<button class="link" form="set-view" name="commenter" value="${x.user}">Hide user</button>`}${!mine && html`<a class="link" href="/report?comment=${x.id}" rel="nofollow">Report</a>`}${moderator && !mine && html`<a class="link" href="/moderation/comment/${x.id}">Moderate</a>`}</div>
${kids?.length ? html`<div class="kids">${kids.map((k) => say(k, null))}</div>` : ''}</div></article>`;
  };
  const url = (o: Record<string, string>) => { const s = new URLSearchParams(Object.entries({ show: t.show, sort: t.oldest ? 'old' : '', ...o }).filter(([, x]) => x)).toString(); return `${base}${s && `?${s}`}#comments`; };
  return html`<div class="head"><h2>Comments</h2></div>${!p.comments_open ? html`<p class="quiet">Comments are closed.</p>` : me ? writer(base, { kinds: true, versions: p.lines }) : html`<p class="ask"><a class="btn go" href="/sign-in?next=${encodeURIComponent(`${base}#comments`)}">Sign in to comment</a></p>`}
${(roots.length > 0 || t.show || one > 0) && html`<div class="tools">${(t.bugs > 0 || t.show) && html`<span class="seg" role="group" aria-label="Show">${[['', 'All'], ['bug', 'Bug reports']].map(([k, x]) => html`<a href="${url({ show: k! })}" aria-pressed="${String(k === t.show)}" role="button" data-part>${x}</a>`)}</span>`}${t.total > 1 && html`<a href="${url({ sort: t.oldest ? '' : 'old' })}" data-part>${t.oldest ? 'Oldest first' : 'Newest first'}</a>`}${one > 0 && html`<a href="${base}#comments" data-part>All comments</a>`}<span class="count">${many(p.comments, 'comment')}</span></div>`}
${news.fresh.size > 0 && html`<form class="seen" method="post" action="/account/notifications/read"><input type="hidden" name="mod" value="${p.id}"><input type="hidden" name="seen" value="${[...news.fresh].join(' ')}"></form>`}${roots.map((r) => say(r, t.said.filter((k) => k.parent === r.id && !k.hidden)))}${!roots.length && html`<p class="quiet">No comments.</p>`}
${t.total > roots.length && html`<p class="all"><a class="btn" href="${url({ n: String(t.n + PAGE) })}" data-part>Show more</a> <span>${num(roots.length)} of ${many(t.total, 'thread')}</span></p>`}${p.official_page && html`<p class="quiet">Comments on the official Mod DB: ${outLink(`${officialUrl(s, p.official_page)}`, p.name)}</p>`}`;
}

function writer(base: string, o: { kinds?: boolean; versions?: string[]; parent?: number; edit?: number; body?: string; longest?: number }): Html {
  return html`<form class="write" method="post" action="${base}${o.edit ? `/${o.edit}/edit` : ''}">${o.parent && html`<input type="hidden" name="parent" value="${o.parent}">`}<div class="ink"><textarea name="body" rows="4" required maxlength="${o.longest ?? LONGEST}" aria-label="Comment">${o.body ?? ''}</textarea></div>
${o.kinds && html`${tick('kind', 'bug', 'Bug report', false)}<div class="bug" hidden><label>Mod version <input name="mod_version" maxlength="40"></label><label>Game version <select name="game_version">${option('', 'Select', '')}${o.versions!.map((x) => option(x, x, ''))}</select></label></div>`}<p class="act"><button class="btn go">${o.edit ? 'Save' : o.parent ? 'Reply' : 'Post'}</button><span class="hint">Markdown</span></p></form>`;
}
/** The script puts the changed list into the page; without one, the page is loaded again. */
const done = (c: Ctx, p: Project, id?: number): Response => (c.req.header('accept')?.includes('json') ? c.json({ id: id ?? null }) : c.redirect(`${modUrl(p, 'comments')}#${id ? `c${id}` : 'comments'}`, 303));

const text = (f: FormData, k: string, max: number) => String(f.get(k) ?? '').replace(/\r\n?/g, '\n').trim().slice(0, max);
comments.post('/mods/:slug/comments', async (c) => {
  const me = signedIn(c), p = await projectAt(c), { db } = c.get('s'), f = await c.req.formData(), body = text(f, 'body', LONGEST), kind = text(f, 'kind', 10) || 'comment', parent = Number(f.get('parent')) || null;
  if (!p.comments_open) throw new Refused('Comments are closed.', 403);
  if (!body) throw new Refused('The comment is empty.');
  if (!KINDS.includes(kind)) throw new Refused('Unknown type of comment.');
  await limit(c, 'comment', 20, 600);
  const about = kind === 'bug' ? [text(f, 'mod_version', 40) && `Mod ${text(f, 'mod_version', 40)}`, text(f, 'game_version', 20) && `Game ${text(f, 'game_version', 20)}`].filter(Boolean).join(', ') : '';
  const id = await db.tx(async (t) => {
    if (!await holdMod(t, [me.user_id], p.id)) throw new Refused('This account is closed.', 403);
    if (parent && !await t.one('select 1 from comments where comment_id = $1 and project_id = $2 and parent_id is null and hidden_at is null', [parent, p.id])) throw new Refused('That comment is gone.', 404);
    const r = await t.one('insert into comments (project_id, parent_id, user_id, kind, about, body_md) values ($1, $2, $3, $4, $5, $6) returning comment_id', [p.id, parent, me.user_id, parent ? 'comment' : kind, parent ? '' : about, body]);
    await recount(t, p.id); return r!.comment_id;
  });
  await tellComment(db, id).catch((e: unknown) => console.error('tell', e));
  return done(c, p, id);
});
comments.post('/mods/:slug/comments/:id/edit', async (c) => {
  const me = signedIn(c), p = await projectAt(c), body = text(await c.req.formData(), 'body', 65_000), id = Number(c.req.param('id'));
  if (!body) throw new Refused('The comment is empty.');
  if (!await c.get('s').db.one('update comments set body_md = $3, edited_at = now() where comment_id = $1 and user_id = $2 and project_id = $4 and hidden_at is null and length($3) <= greatest($5::int, length(body_md)) returning 1', [id, me.user_id, body, p.id, LONGEST])) throw new Refused(body.length > LONGEST ? `A comment has ${num(LONGEST)} characters at most.` : 'That is not your comment.', 403);
  return done(c, p, id);
});
comments.post('/mods/:slug/comments/:id/remove', async (c) => {
  const me = signedIn(c), p = await projectAt(c), { db } = c.get('s'), id = Number(c.req.param('id')), team = p.role === 'owner' || p.role === 'maintainer';
  await db.tx(async (t) => {
    if (team && !await t.one('select 1 from comments where comment_id = $1 and user_id = $2', [id, me.user_id])) await stillMay(t, me, p.id); else await holdMod(t, [me.user_id], p.id);
    const r = await t.one('update comments c set hidden_at = now() where comment_id = $1 and project_id = $2 and ($3 or c.user_id = $4) and hidden_at is null returning c.user_id', [id, p.id, team, me.user_id]); if (!r) throw new Refused('That is not your comment.', 403);
    if (Number(r.user_id) !== Number(me.user_id)) await t.one("insert into audit_log (actor_id, via, action, subject, subject_id) values ($1, 'session', 'comment.remove', 'comment', $2)", [me.user_id, id]);
    await recount(t, p.id);
  });
  return done(c, p);
});
