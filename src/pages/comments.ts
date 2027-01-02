// Comments on a mod: one level of replies, and bug reports among them. Those from the official Mod DB say so.
import { Hono } from 'hono';
import { editComment, LONGEST, readTalk, removeComment, threadsOf, writeComment, type Said, type Talk } from '../talk.ts';
import { signedIn, type App, type Ctx } from '../http.ts';
import { type Project } from '../catalogue/project.ts';
import { safeMarkdown } from '../lib/markdown.ts';
import { shownHere } from '../notify.ts';
import { projectAt } from './mod.ts';
import { commentUrl, officialUrl } from '../publish/publish.ts';
import { ago, day, face, html, many, modUrl, num, option, outLink, raw, tick, userUrl, type Html, type View } from './parts.ts';

/** Threads on a page. Replies below each, and in a thread that is shown alone. */
const PAGE = 30, FEW = 10, MANY = 100;
export const comments = new Hono<App>();

/** One page of them. Asked for by the mod's address, so that it can be asked together with the mod. */
export const talkOf = (c: Ctx, slug: string): Promise<Talk> => {
  const q = c.req.query(), one = /^\d{1,15}$/.test(q.at ?? '') ? Number(q.at) : 0; return readTalk(c.get('s').db, slug, { show: q.show === 'bug' ? 'bug' : '', oldest: q.sort === 'old', n: Math.min(Math.max(Math.trunc(Number(q.n)) || PAGE, PAGE), 600), one, kids: one ? Math.min(Math.max(Math.trunc(Number(q.replies)) || MANY, MANY), 1000) : FEW, hidden: c.get('prefs').commenters });
};

/** Comments this reader has not seen, and new versions they were told of. The script says when they were on the screen. */
export interface News { rows: { id: number; until: number }[]; fresh: Set<number> }
export async function newsOf(c: Ctx, p: Project, t: Talk): Promise<News> { const me = c.get('me'); return me?.unread ? shownHere(c.get('s').db, me.user_id, p.id, t.said.filter((x) => !x.hidden).map((x) => x.id)) : { rows: [], fresh: new Set() }; }

export function commentsPart(c: Ctx, v: View, p: Project, t: Talk, news: News): Html {
  const me = c.get('me'), s = c.get('s'), { one } = t, base = modUrl(p, 'comments'), team = p.role === 'owner' || p.role === 'maintainer', moderator = !!me && me.role !== 'user', roots = threadsOf(t);
  const say = (x: Said, kids: Said[] | null, more = 0): Html => {
    const below = kids?.length || more ? html`<div class="kids">${kids!.map((k) => say(k, null))}${more > 0 && html`<p class="rest"><a class="link" href="${url({ at: String(one || x.id), ...(one ? { replies: String(t.kids + MANY) } : {}) })}" data-part>${many(more, 'more reply', 'more replies')}</a></p>`}</div>` : '';
    const mine = !!me && me.user_id === x.user, badge = x.user === p.owner_id ? 'Author' : x.staff ? 'Team' : '', long = Math.max(LONGEST, x.body.length);
    if (x.hidden) return html`<article class="say" id="c${x.id}"><span class="face"></span><div><p class="with">Comment removed.</p>${below}</div></article>`;
    return html`<article class="say${one === x.id ? ' lit' : ''}" id="c${x.id}">${face(v, x.name, x.avatar)}<div><div class="top"><b><a href="${x.handle ? userUrl(x.handle) : `${userUrl(encodeURIComponent(x.name))}?moddb=${x.account}`}" ${!x.handle && raw('rel="nofollow"')}>${x.name}</a></b>${badge && html`<span class="badge">${badge}</span>`}${mine && html`<span class="badge you">You</span>`}${x.kind === 'bug' && html`<span class="badge thin">Bug report</span>`}<time datetime="${new Date(x.at).toISOString()}" title="${day(x.at)}">${ago(x.at)}</time>${news.fresh.has(Number(x.id)) && html`<span class="hl new">New</span>`}${x.edited && html`<span>Edited</span>`}${x.original && p.official_page && html`<a class="from" href="${commentUrl(s, p.official_page, x.original)}" target="_blank" rel="noopener noreferrer nofollow">Imported from the Mod DB</a>`}</div>
${x.about && html`<p class="with">${x.about}</p>`}<div class="copy"><div>${raw(safeMarkdown(x.body))}</div></div>
<div class="act">${me && kids && p.comments_open && html`<details class="reply"><summary class="link">Reply</summary>${writer(base, { parent: x.id })}</details>`}<a class="link" href="${base}?at=${x.id}#c${x.id}" data-permalink>Permalink</a>${mine && p.comments_open && html`<details class="reply"><summary class="link">Edit</summary>${writer(base, { edit: x.id, body: x.body, longest: long })}</details>`}${mine || team ? html`<form method="post" action="${base}/${x.id}/remove"><button class="link">${mine ? 'Delete' : 'Remove'}</button></form>` : ''}${me && !mine && x.user && html`<button class="link" form="set-view" name="commenter" value="${x.user}">Hide user</button>`}${!mine && html`<a class="link" href="/report?comment=${x.id}" rel="nofollow">Report</a>`}${moderator && !mine && html`<a class="link" href="/moderation/comment/${x.id}">Moderate</a>`}</div>
${below}</div></article>`;
  };
  const url = (o: Record<string, string>) => { const s = new URLSearchParams(Object.entries({ show: t.show, sort: t.oldest ? 'old' : '', ...o }).filter(([, x]) => x)).toString(); return `${base}${s && `?${s}`}#comments`; };
  return html`<div class="head"><h2>Comments</h2></div>${!p.comments_open ? html`<p class="quiet">Comments are closed.</p>` : me ? writer(base, { kinds: true, versions: p.lines }) : html`<p class="ask"><a class="btn go" href="/sign-in?next=${encodeURIComponent(`${base}#comments`)}">Sign in to comment</a></p>`}
${(roots.length > 0 || t.show || one > 0) && html`<div class="tools">${(t.bugs > 0 || t.show) && html`<span class="seg" role="group" aria-label="Show">${[['', 'All'], ['bug', 'Bug reports']].map(([k, x]) => html`<a href="${url({ show: k! })}" aria-pressed="${String(k === t.show)}" role="button" data-part>${x}</a>`)}</span>`}${t.total > 1 && html`<a href="${url({ sort: t.oldest ? '' : 'old' })}" data-part>${t.oldest ? 'Oldest first' : 'Newest first'}</a>`}${one > 0 && html`<a href="${base}#comments" data-part>All comments</a>`}<span class="count">${many(p.comments, 'comment')}</span></div>`}
${news.fresh.size > 0 && html`<form class="seen" method="post" action="/account/notifications/read"><input type="hidden" name="mod" value="${p.id}"><input type="hidden" name="seen" value="${[...news.fresh].join(' ')}"></form>`}${roots.map((r) => say(r.root, r.kids, r.more))}${!roots.length && html`<p class="quiet">No comments.</p>`}
${t.total > roots.length && html`<p class="all"><a class="btn" href="${url({ n: String(t.n + PAGE) })}" data-part>Show more</a> <span>${num(roots.length)} of ${many(t.total, 'thread')}</span></p>`}${p.official_page && html`<p class="quiet">Comments on the official Mod DB: ${outLink(`${officialUrl(s, p.official_page)}`, p.name)}</p>`}`;
}

function writer(base: string, o: { kinds?: boolean; versions?: string[]; parent?: number; edit?: number; body?: string; longest?: number }): Html {
  return html`<form class="write" method="post" action="${base}${o.edit ? `/${o.edit}/edit` : ''}">${o.parent && html`<input type="hidden" name="parent" value="${o.parent}">`}<div class="ink"><textarea name="body" rows="4" required maxlength="${o.longest ?? LONGEST}" aria-label="Comment">${o.body ?? ''}</textarea></div>
${o.kinds && html`${tick('kind', 'bug', 'Bug report', false)}<div class="bug" hidden><label>Mod version <input name="mod_version" maxlength="40"></label><label>Game version <select name="game_version">${option('', 'Select', '')}${o.versions!.map((x) => option(x, x, ''))}</select></label></div>`}<p class="act"><button class="btn go">${o.edit ? 'Save' : o.parent ? 'Reply' : 'Post'}</button><span class="hint">Markdown</span></p></form>`;
}
/** The script puts the changed list into the page; without one, the page is loaded again. */
const done = (c: Ctx, p: Project, id?: number): Response => (c.req.header('accept')?.includes('json') ? c.json({ id: id ?? null }) : c.redirect(`${modUrl(p, 'comments')}#${id ? `c${id}` : 'comments'}`, 303));

comments.post('/mods/:slug/comments', async (c) => {
  const me = signedIn(c), p = await projectAt(c), f = await c.req.formData(), t = (k: string) => String(f.get(k) ?? '');
  return done(c, p, await writeComment(c.get('s'), me, p, { body: t('body'), kind: t('kind').trim() || 'comment', parent: Number(f.get('parent')) || null, mod: t('mod_version'), game: t('game_version') }));
});
comments.post('/mods/:slug/comments/:id/edit', async (c) => { const me = signedIn(c), p = await projectAt(c), id = Number(c.req.param('id')); await editComment(c.get('s'), me, p, id, String((await c.req.formData()).get('body') ?? '')); return done(c, p, id); });
comments.post('/mods/:slug/comments/:id/remove', async (c) => { const me = signedIn(c), p = await projectAt(c); await removeComment(c.get('s'), me, p, Number(c.req.param('id'))); return done(c, p); });
