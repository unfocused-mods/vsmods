// What is new for the reader, and the page that stops the emails about it.
import { Hono } from 'hono';
import { KINDS, keyExists, markRead, markSeen, noticesOf, OFTEN, saveSettings, settingsOf, stopEmails, titleOf, urlOf, WAYS, type Kind, type Notice, type Settings } from '../notify.ts';
import { Refused, signedIn, type App, type Ctx } from '../http.ts';
import { plainText, safeMarkdown } from '../lib/markdown.ts';
import { askedOf } from '../team.ts';
import { accountNav, page, viewOf } from './layout.ts';
import { ago, attr, html, option, section, thumb, titled, type Html, type View } from './parts.ts';
import { askedPart } from './team.ts';

export const notifications = new Hono<App>();

const names = (n: Notice): string => { const l = [...new Set(n.said.map((x) => x.name))]; return l.length > 3 ? `${l.slice(0, 2).join(', ')} and ${l.length - 2} others` : l.join(', '); };
const words = (n: Notice): string => { const t = n.said[0] ? plainText(safeMarkdown(n.said[0].body)).replace(/\s+/g, ' ').replace(/ ([,.;:!?)])/g, '$1') : ''; return t.length > 200 ? `${t.slice(0, 199).trimEnd()}…` : t; };
const row = (v: View, n: Notice): Html => html`<li class="${n.fresh ? 'new' : ''}"><a class="t" href="${urlOf(n)}" tabindex="-1" aria-hidden="true">${thumb(v, n)}</a><div><a class="n" href="${urlOf(n)}">${titleOf(n)}</a>${n.fresh && html` <span class="hl">New</span>`}${words(n) && html`<p>${words(n)}</p>`}<small>${n.said.length > 0 && html`<span>${names(n)}</span>`}<span>${ago(n.at)}</span></small></div>${n.fresh && html`<form method="post" action="/account/notifications/read"><input type="hidden" name="row" value="${n.id} ${n.until}"><button class="link" aria-label="Mark as read: ${titleOf(n)}">Mark as read</button></form>`}</li>`;

notifications.get('/account/notifications', async (c) => {
  const me = c.get('me'); if (!me) return c.redirect('/sign-in?next=/account/notifications');
  const { db } = c.get('s'), [v, l, asked] = await Promise.all([viewOf(c), noticesOf(db, me.user_id), askedOf(db, me.user_id)]), fresh = l.filter((n) => n.fresh);
  return page(c, { v, title: 'Notifications', index: false, side: accountNav(c, v), main: html`${titled('Notifications', html`<a class="btn" href="/account/preferences#notifications">Settings</a>${fresh.length > 0 && html`<form method="post" action="/account/notifications/read"><input type="hidden" name="until" value="${fresh[0]!.until}"><button class="btn">Mark all as read</button></form>`}`)}${askedPart(asked)}${l.length ? html`<ul class="notices">${l.map((n) => row(v, n))}</ul>` : !asked.length && html`<div class="empty"><p>No notifications.</p></div>`}` });
});
const whole = (n: number): boolean => Number.isSafeInteger(n) && n > 0;
notifications.post('/account/notifications/read', async (c) => {
  const me = signedIn(c), f = await c.req.formData(), until = Number(f.get('until')), mod = Number(f.get('mod')), seen = String(f.get('seen') ?? '').split(' ').slice(0, 2000).map(Number), rows = f.getAll('row').slice(0, 200).map((x) => { const [id, until] = String(x).split(' ').map(Number); return { id: id!, until: until! }; }), { db } = c.get('s');
  if (f.has('seen') ? !whole(mod) || !seen.every(whole) : rows.length ? !rows.every((r) => whole(r.id) && whole(r.until)) : !whole(until)) throw new Refused('Notification not found.', 404);
  const unread = f.has('seen') ? await markSeen(db, me.user_id, mod, seen) : await markRead(db, me.user_id, rows.length ? rows : null, until);
  return c.req.header('accept')?.includes('json') ? c.json({ unread }) : c.redirect('/account/notifications', 303);
});

/** On the page with the other preferences, for somebody with an account. */
export async function settingsPart(c: Ctx): Promise<Html | false> {
  const me = c.get('me'); if (!me) return false; const s = await settingsOf(c.get('s').db, me.user_id);
  return html`<form id="notifications" method="post" action="/account/notifications/settings" data-autosave>${section('Notifications', html`${KINDS.map(([k, t]) => html`<label class="line"><span>${t}</span><select name="${k}">${WAYS.map(([x, w]) => option(x, w, s[k]))}</select></label>`)}<label class="line"><span>Emails</span><select name="often" ${attr('disabled', !me.email)}>${OFTEN.map(([x, w]) => option(x, w, s.often))}</select></label><noscript><p><button class="btn go">Save</button></p></noscript>`)}</form>`;
}
notifications.post('/account/notifications/settings', async (c) => {
  const me = signedIn(c), f = await c.req.formData(), s = Object.fromEntries([...KINDS.map(([k]) => k), 'often'].map((k) => [k, String(f.get(k) ?? '')])) as Settings; if (!f.has('often')) s.often = 'day';
  if (KINDS.some(([k]: readonly [Kind, string]) => !WAYS.some(([w]) => w === s[k])) || !OFTEN.some(([k]) => k === s.often)) throw new Refused('Unknown choice.');
  await saveSettings(c.get('s').db, me.user_id, s); return c.req.header('accept')?.includes('json') ? c.json({ ok: true }) : c.redirect('/account/preferences#notifications', 303);
});

// From the link in an email, with nobody signed in. Mail programs open links by themselves, so opening it changes nothing. Their own button sends the second request at once.
notifications.get('/emails/stop', async (c) => {
  const key = c.req.query('key') ?? ''; if (!await keyExists(c.get('s').db, key)) throw new Refused('This link does not work any more.', 404);
  return page(c, { title: 'Stop emails', index: false, main: html`${titled('Stop emails')}<form method="post"><p>No more emails about notifications. They stay on the site.</p><p><button class="btn go">Stop emails</button></p></form>` });
});
notifications.post('/emails/stop', async (c) => {
  if (!await stopEmails(c.get('s').db, c.req.query('key') ?? '')) throw new Refused('This link does not work any more.', 404);
  return page(c, { title: 'Emails stopped', index: false, main: html`${titled('Emails stopped')}<p><a href="/account/preferences#notifications">Notification settings</a></p>` });
});
