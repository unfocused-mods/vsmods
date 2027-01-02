// A question to everybody, and what was answered.
import { Hono, type Context } from 'hono';
import { getCookie, setCookie } from 'hono/cookie';
import { clientIp, limit, masked, Refused, type App, type Ctx } from '../http.ts';
import { asking, POLLS, tally, vote, voteOf, voter, type Poll } from '../polls.ts';
import { page } from './layout.ts';
import { attr, html, many, titled, type Html } from './parts.ts';

export const polls = new Hono<App>();
const HIDDEN = 'poll', find = (c: Context<App>): Poll => { const p = POLLS.find((x) => x.id === c.req.param('id')); if (!p) throw new Refused('Poll not found.', 404); return p; };

/** On the front page, until somebody votes or hides it. */
export function pollBanner(c: Ctx): Html | false {
  const p = asking(); return !!p && getCookie(c, HIDDEN) !== p.id && html`<form class="notice" method="post" action="/polls/${p.id}/hide"><p><b>Poll: ${p.question}</b> <span>${p.choices.map((x) => x.title).join(' / ')}</span></p><a class="btn go" href="/polls/${p.id}">Vote</a><button class="link">Hide</button></form>`;
}
const hide = (c: Ctx, p: Poll) => setCookie(c, HIDDEN, p.id, { path: '/', httpOnly: true, sameSite: 'Lax', secure: c.get('s').config.origin.startsWith('https:'), maxAge: 400 * 86400 });
polls.post('/polls/:id/hide', (c) => { hide(c, find(c)); return c.redirect('/', 303); });

polls.get('/polls/:id', async (c) => {
  const p = find(c), s = c.get('s'), { db } = s, mine = p.open ? await voteOf(db, p, await voter(s, p, clientIp(c))) : null, shown = !!mine || !p.open || c.req.query('results') === '1', n = shown ? await tally(db, p) : null, here = `/polls/${p.id}`;
  const share = (id: string) => (n?.all ? Math.round(n.of.get(id)! / n.all * 100) : 0);
  const choice = (x: Poll['choices'][number]): Html => html`<li><label>${p.open && html`<input type="radio" name="choice" value="${x.id}" required ${attr('checked', mine === x.id)}>`}<span><b>${x.title}</b>${mine === x.id && html` <em class="hl">Vote from your IP address</em>`}<small>${x.note}</small></span></label>${n && html`<p><progress max="100" value="${share(x.id)}" aria-label="${x.title}"></progress><span>${share(x.id)}% <small>${many(n.of.get(x.id)!, 'vote')}</small></span></p>`}</li>`;
  return page(c, { title: p.question, about: { text: p.choices.map((x) => x.title).join(' / '), path: here, image: { url: '/icon.png', width: 192, height: 192 } }, main: html`${titled(p.question)}${!p.open && p.outcome && html`<p class="intro"><span class="hl">Decided:</span> ${p.outcome}</p>`}
<form class="poll" method="post" action="${here}"><ul>${p.choices.map(choice)}</ul>
<p class="act">${p.open && html`<button class="btn go">${mine ? 'Change vote' : 'Vote'}</button>`}${n ? html`<span>${many(n.all, 'vote')}${!p.open && '. Closed.'}</span>` : html`<a href="${here}?results=1">Results</a>`}</p>
${p.open && html`<p class="quiet">No account needed. One vote for each IP address. Voting again replaces it.</p>`}</form>` });
});
polls.post('/polls/:id', async (c) => { const p = find(c), s = c.get('s'), at = clientIp(c); await limit(c, 'poll', 30, 600, await masked(c)); await vote(s, p, await voter(s, p, at), String((await c.req.formData()).get('choice') ?? '')); hide(c, p); return c.redirect(`/polls/${p.id}`, 303); });
