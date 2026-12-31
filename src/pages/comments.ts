// Comments on a mod: one level of replies, questions and bug reports among them.
import { Hono } from 'hono';
import type { Project } from '../catalogue/project.ts';
import { limit, Refused, signedIn, type App, type Ctx } from '../http.ts';
import { safeMarkdown } from '../lib/markdown.ts';
import { projectAt } from './mod.ts';
import { officialUrl } from '../publish/publish.ts';
import { ago, chip, day, face, html, many, modUrl, option, outLink, raw, userUrl, type Html, type View } from './parts.ts';

const KINDS = [['comment', 'Comment'], ['question', 'Question'], ['bug', 'Bug report']] as const;
const PAGE = 30;
export const comments = new Hono<App>();

interface Said { id: number; parent: number | null; kind: string; about: string; body: string; at: Date; edited: Date | null; hidden: boolean; user: number; handle: string; name: string; avatar: string; staff: boolean }

export async function commentsTab(c: Ctx, v: View, p: Project): Promise<Html> {
  const { db } = c.get('s'), me = c.get('me'), q = c.req.query(), show = KINDS.some(([k]) => k === q.show) ? q.show! : '', oldest = q.sort === 'old', n = Math.min(Math.max(Number(q.n) || PAGE, PAGE), 600), one = /^\d{1,15}$/.test(q.at ?? '') ? Number(q.at) : 0;
  const roots = await db.all<{ id: number; total: number }>(`select comment_id as id, count(*) over()::int as total from comments c where project_id = $1 and parent_id is null and ($2 = '' or kind = $2) and ($3 = 0 or comment_id = (select coalesce(parent_id, comment_id) from comments where comment_id = $3))
      and not user_id = any ($4::bigint[]) and (hidden_at is null or exists (select 1 from comments k where k.parent_id = c.comment_id and k.hidden_at is null)) order by created_at ${oldest ? '' : 'desc'} limit $5`, [p.id, show, one, v.prefs.commenters, n]);
  const all = await db.all<Said>(`select c.comment_id as id, c.parent_id as parent, c.kind, c.about, c.body_md as body, c.created_at as at, c.edited_at as edited, c.hidden_at is not null as hidden, c.user_id as "user", u.handle::text, u.display_name as name, u.avatar,
      exists (select 1 from project_members m where m.project_id = c.project_id and m.user_id = c.user_id and m.accepted_at is not null) as staff
    from comments c join users u using (user_id) where (c.comment_id = any ($1::bigint[]) or c.parent_id = any ($1::bigint[])) and not (c.user_id = any ($2::bigint[])) order by c.created_at`, [roots.map((r) => r.id), v.prefs.commenters]);
  const byId = new Map(all.map((x) => [x.id, x])), total = roots[0]?.total ?? 0, base = modUrl(p, 'comments'), team = p.role === 'owner' || p.role === 'maintainer', moderator = !!me && me.role !== 'user';
  const say = (x: Said, kids: Said[] | null): Html => {
    const mine = me?.user_id === x.user, badge = x.user === p.owner_id ? 'Author' : x.staff ? 'Team' : '';
    if (x.hidden) return html`<article class="say" id="c${x.id}"><span class="face"></span><div><p class="with">Comment removed.</p>${kids?.length ? html`<div class="kids">${kids.map((k) => say(k, null))}</div>` : ''}</div></article>`;
    return html`<article class="say${one === x.id ? ' lit' : ''}" id="c${x.id}">${face(v, x.name, x.avatar)}<div><div class="top"><b><a href="${userUrl(x.handle)}">${x.name}</a></b>${badge && html`<span class="badge">${badge}</span>`}${mine && html`<span class="badge you">You</span>`}${x.kind !== 'comment' && html`<span class="badge thin">${KINDS.find(([k]) => k === x.kind)![1]}</span>`}<a class="when" href="${base}?at=${x.id}#c${x.id}" title="${day(x.at)}">${ago(x.at)}</a>${x.edited && html`<span>Edited</span>`}</div>
${x.about && html`<p class="with">${x.about}</p>`}<div class="copy"><div>${raw(safeMarkdown(x.body))}</div></div>
<div class="act">${me && kids && p.comments_open && html`<details class="reply"><summary class="link">Reply</summary>${writer(base, { parent: x.id })}</details>`}${mine && html`<details class="reply"><summary class="link">Edit</summary>${writer(base, { edit: x.id, body: x.body })}</details>`}${mine || team ? html`<form method="post" action="${base}/${x.id}/remove"><button class="link">${mine ? 'Delete' : 'Remove'}</button></form>` : moderator && html`<details class="reply"><summary class="link">Remove</summary><form class="write" method="post" action="${base}/${x.id}/remove"><input name="why" required maxlength="500" aria-label="Reason" placeholder="Reason, sent to the author"><p class="act"><button class="btn go">Remove</button></p></form></details>`}${me && !mine && html`<button class="link" form="set-view" name="commenter" value="${x.user}">Hide user</button>`}</div>
${kids?.length ? html`<div class="kids">${kids.map((k) => say(k, null))}</div>` : ''}</div></article>`;
  };
  const url = (o: Record<string, string>) => { const s = new URLSearchParams(Object.entries({ show, sort: oldest ? 'old' : '', ...o }).filter(([, x]) => x)).toString(); return `${base}${s && `?${s}`}#tabs`; };
  return html`${!p.comments_open ? html`<p class="quiet">Comments are closed.</p>` : me ? writer(base, { kinds: true, versions: p.lines }) : html`<p class="ask"><a class="btn go" href="/sign-in?next=${encodeURIComponent(`${base}#tabs`)}">Sign in to comment</a></p>`}
<div class="tools"><span class="seg" role="group" aria-label="Show">${[['', 'All'], ['question', 'Questions'], ['bug', 'Bug reports']].map(([k, t]) => html`<a href="${url({ show: k! })}" aria-pressed="${String(k === show)}" role="button">${t}</a>`)}</span><a href="${url({ sort: oldest ? '' : 'old' })}">${oldest ? 'Oldest first' : 'Newest first'}</a>${one > 0 && html`<a href="${base}#tabs">All comments</a>`}<span class="count">${many(total, 'thread')}</span></div>
${roots.map((r) => say(byId.get(r.id)!, all.filter((k) => k.parent === r.id && !k.hidden)))}${!roots.length && html`<p class="quiet">No comments.</p>`}
${total > roots.length && html`<p class="all"><a class="btn" href="${url({ n: String(n + PAGE) })}">Show more</a></p>`}${p.official_page && html`<p class="quiet">Comments on the official Mod DB: ${outLink(`${officialUrl(c.get('s'), p.official_page)}`, p.name)}</p>`}`;
}

function writer(base: string, o: { kinds?: boolean; versions?: string[]; parent?: number; edit?: number; body?: string }): Html {
  return html`<form class="write" method="post" action="${base}${o.edit ? `/${o.edit}/edit` : ''}">${o.kinds && html`<div class="chips" role="radiogroup" aria-label="Type">${KINDS.map(([k, t]) => chip('kind', k, t, k === 'comment', 'radio'))}</div><div class="bug" hidden><label>Mod version <input name="mod_version" maxlength="40"></label><label>Game version <select name="game_version">${option('', 'Select', '')}${o.versions!.map((x) => option(x, x, ''))}</select></label></div>`}${o.parent && html`<input type="hidden" name="parent" value="${o.parent}">`}
<div class="ink"><textarea name="body" rows="4" required maxlength="10000" aria-label="Comment">${o.body ?? ''}</textarea></div><p class="act"><button class="btn go">${o.edit ? 'Save' : o.parent ? 'Reply' : 'Post'}</button><span class="hint">Markdown</span></p></form>`;
}

const text = (f: FormData, k: string, max: number) => String(f.get(k) ?? '').trim().slice(0, max);
comments.post('/mods/:slug/comments', async (c) => {
  const me = signedIn(c), p = await projectAt(c), { db } = c.get('s'), f = await c.req.formData(), body = text(f, 'body', 10000), kind = text(f, 'kind', 10) || 'comment', parent = Number(f.get('parent')) || null;
  if (!p.comments_open) throw new Refused('Comments are closed.', 403);
  if (!body) throw new Refused('The comment is empty.');
  if (!KINDS.some(([k]) => k === kind)) throw new Refused('Unknown type of comment.');
  await limit(c, 'comment', 20, 600);
  const about = kind === 'bug' ? [text(f, 'mod_version', 40) && `Mod ${text(f, 'mod_version', 40)}`, text(f, 'game_version', 20) && `Game ${text(f, 'game_version', 20)}`].filter(Boolean).join(', ') : '';
  const id = await db.tx(async (t) => {
    if (parent && !await t.one('select 1 from comments where comment_id = $1 and project_id = $2 and parent_id is null and hidden_at is null', [parent, p.id])) throw new Refused('That comment is gone.', 404);
    const r = await t.one('insert into comments (project_id, parent_id, user_id, kind, about, body_md) values ($1, $2, $3, $4, $5, $6) returning comment_id', [p.id, parent, me.user_id, parent ? 'comment' : kind, parent ? '' : about, body]);
    await recount(t, p.id); return r!.comment_id;
  });
  return c.redirect(`${modUrl(p, 'comments')}#c${id}`, 303);
});
comments.post('/mods/:slug/comments/:id/edit', async (c) => {
  const me = signedIn(c), p = await projectAt(c), body = text(await c.req.formData(), 'body', 10000), id = Number(c.req.param('id'));
  if (!body) throw new Refused('The comment is empty.');
  if (!await c.get('s').db.one('update comments set body_md = $3, edited_at = now() where comment_id = $1 and user_id = $2 and project_id = $4 and hidden_at is null returning 1', [id, me.user_id, body, p.id])) throw new Refused('That is not your comment.', 403);
  return c.redirect(`${modUrl(p, 'comments')}#c${id}`, 303);
});
comments.post('/mods/:slug/comments/:id/remove', async (c) => {
  const me = signedIn(c), p = await projectAt(c), { db, mail, config } = c.get('s'), id = Number(c.req.param('id')), team = p.role === 'owner' || p.role === 'maintainer', why = text(await c.req.formData().catch(() => new FormData()), 'why', 500);
  const gone = await db.tx(async (t) => {
    const r = await t.one('update comments c set hidden_at = now() from users u where u.user_id = c.user_id and comment_id = $1 and project_id = $2 and ($3 or c.user_id = $4) and hidden_at is null returning c.user_id, c.body_md, u.email::text as email', [id, p.id, team || me.role !== 'user', me.user_id]);
    if (!r) throw new Refused('That is not your comment.', 403);
    const other = Number(r.user_id) !== me.user_id, moderated = other && !team;
    if (moderated && !why) throw new Refused('A reason is needed.');
    if (other) await t.one("insert into audit_log (actor_id, via, action, subject, subject_id, detail) values ($1, 'session', 'comment.remove', 'comment', $2, $3::text::jsonb)", [me.user_id, id, JSON.stringify(moderated ? { why } : {})]);
    await recount(t, p.id);
    return moderated ? { email: r.email as string | null, body: r.body_md as string } : null;
  });
  // The terms promise the reason to whoever a moderator acts against.
  if (gone?.email) await mail.send(gone.email, 'Your comment was removed', `A moderator removed your comment on ${p.name}: ${config.origin}${modUrl(p)}\n\nReason: ${why}\nRules: ${config.origin}/policies/content\n\nTo object, write to ${config.operator.contact ?? 'the contact address (not set)'} within 6 months.\n\nThe comment:\n${gone.body}`).catch((e: unknown) => console.error('mail', e));
  return c.redirect(`${modUrl(p, 'comments')}#tabs`, 303);
});
const recount = (db: { one: (q: string, a: unknown[]) => Promise<unknown> }, p: number) => db.one('update projects set comment_count = (select count(*) from comments where project_id = $1 and hidden_at is null) where project_id = $1', [p]);
