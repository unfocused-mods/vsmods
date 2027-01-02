// Comments on a mod: one level of replies. They are written on the official Mod DB, and shown here as they are there.
import { readTalk, threadsOf, type Said, type Talk } from '../talk.ts';
import type { Ctx } from '../http.ts';
import { type Project } from '../catalogue/project.ts';
import { safeMarkdown } from '../lib/markdown.ts';
import { commentUrl, officialUrl } from '../publish/publish.ts';
import { ago, day, face, html, many, modUrl, num, raw, userUrl, type Html, type View } from './parts.ts';

/** Threads on a page. Replies below each, and in a thread that is shown alone. */
const PAGE = 30, FEW = 10, MANY = 100;

/** One page of them. Asked for by the mod's address, so that it can be asked together with the mod. */
export const talkOf = (c: Ctx, slug: string): Promise<Talk> => {
  const q = c.req.query(), one = /^\d{1,15}$/.test(q.at ?? '') ? Number(q.at) : 0; return readTalk(c.get('s').db, slug, { oldest: q.sort === 'old', n: Math.min(Math.max(Math.trunc(Number(q.n)) || PAGE, PAGE), 600), one, kids: one ? Math.min(Math.max(Math.trunc(Number(q.replies)) || MANY, MANY), 1000) : FEW, hidden: c.get('prefs').commenters });
};
/** To the same comment on the Mod DB, where it can be answered. */
const there = (url: string, t: string, cls = 'link'): Html => html`<a class="${cls}" href="${url}" target="_blank" rel="noopener noreferrer nofollow">${t}</a>`;

export function commentsPart(c: Ctx, v: View, p: Project, t: Talk): Html {
  const me = c.get('me'), s = c.get('s'), { one } = t, base = modUrl(p, 'comments'), moderator = !!me && me.role !== 'user', roots = threadsOf(t);
  const say = (x: Said, kids: Said[] | null, more = 0): Html => {
    const below = kids?.length || more ? html`<div class="kids">${kids!.map((k) => say(k, null))}${more > 0 && html`<p class="rest"><a class="link" href="${url({ at: String(one || x.id), ...(one ? { replies: String(t.kids + MANY) } : {}) })}" data-part>${many(more, 'more reply', 'more replies')}</a></p>`}</div>` : '';
    const mine = !!me && me.user_id === x.user, badge = x.user === p.owner_id ? 'Author' : x.staff ? 'Team' : '';
    if (x.hidden) return html`<article class="say" id="c${x.id}"><span class="face"></span><div><p class="with">Comment removed.</p>${below}</div></article>`;
    return html`<article class="say${one === x.id ? ' lit' : ''}" id="c${x.id}">${face(v, x.name, x.avatar)}<div><div class="top"><b><a href="${x.handle ? userUrl(x.handle) : `${userUrl(encodeURIComponent(x.name))}?moddb=${x.account}`}" ${!x.handle && raw('rel="nofollow"')}>${x.name}</a></b>${badge && html`<span class="badge">${badge}</span>`}${mine && html`<span class="badge you">You</span>`}<time datetime="${new Date(x.at).toISOString()}" title="${day(x.at)}">${ago(x.at)}</time></div>
${x.about && html`<p class="with">${x.about}</p>`}<div class="copy"><div>${raw(safeMarkdown(x.body))}</div></div>
<div class="act">${x.original && p.official_page && there(commentUrl(s, p.official_page, x.original), 'Reply on the Mod DB')}<a class="link" href="${base}?at=${x.id}#c${x.id}" data-permalink>Permalink</a>${me && !mine && x.user && html`<button class="link" form="set-view" name="commenter" value="${x.user}">Hide user</button>`}${!mine && html`<a class="link" href="/report?comment=${x.id}" rel="nofollow">Report</a>`}${moderator && !mine && html`<a class="link" href="/moderation/comment/${x.id}">Moderate</a>`}</div>
${below}</div></article>`;
  };
  const url = (o: Record<string, string>) => { const s = new URLSearchParams(Object.entries({ sort: t.oldest ? 'old' : '', ...o }).filter(([, x]) => x)).toString(); return `${base}${s && `?${s}`}#comments`; };
  return html`<div class="head"><h2>Comments</h2></div>${p.official_page && html`<p class="ask">${there(officialUrl(s, p.official_page), 'Comment on the Mod DB', 'btn go')}</p>`}
${(roots.length > 0 || one > 0) && html`<div class="tools">${t.total > 1 && html`<a href="${url({ sort: t.oldest ? '' : 'old' })}" data-part>${t.oldest ? 'Oldest first' : 'Newest first'}</a>`}${one > 0 && html`<a href="${base}#comments" data-part>All comments</a>`}<span class="count">${many(p.comments, 'comment')}</span></div>`}
${roots.map((r) => say(r.root, r.kids, r.more))}${!roots.length && html`<p class="quiet">No comments.</p>`}
${t.total > roots.length && html`<p class="all"><a class="btn" href="${url({ n: String(t.n + PAGE) })}" data-part>Show more</a> <span>${num(roots.length)} of ${many(t.total, 'thread')}</span></p>`}`;
}
