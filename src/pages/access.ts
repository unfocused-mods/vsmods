// Tokens that people make, and the apps that they connected.
import { Hono } from 'hono';
import { appsOf, changeable, LASTS, newToken, removeApp, removeToken, SCOPES, scopeName, tokensOf } from '../auth/access.ts';
import { isStrong } from '../auth/session.ts';
import { confirmed, limit, signedIn, type App, type Ctx } from '../http.ts';
import { tell } from '../lib/tell.ts';
import { needsKey } from './forms.ts';
import { accountNav, page, viewOf } from './layout.ts';
import { ago, day, html, option, section, things, titled, type Html } from './parts.ts';

export const access = new Hono<App>();
const can = (scopes: string[], mod: string | null): string => `${scopes.map(scopeName).join(', ')}.${mod ? ` ${mod} only.` : ''}`;
const used = (d: Date | null): string => (d ? `Last used ${ago(d).toLowerCase()}.` : 'Not used yet.');
const remove = (to: string, id: number, label: string): Html => html`<form method="post" action="${to}"><input type="hidden" name="id" value="${id}"><button class="link">${label}</button></form>`;
const id = async (c: Ctx): Promise<number> => { const n = Number((await c.req.formData()).get('id')); return Number.isSafeInteger(n) ? n : 0; };

async function show(c: Ctx, made?: { secret: string; label: string }): Promise<Response> {
  const me = signedIn(c), { db } = c.get('s'), [v, tokens, apps, mods] = await Promise.all([viewOf(c), tokensOf(db, me.user_id), appsOf(db, me.user_id), changeable(db, me.user_id)]);
  const r = await page(c, { v, title: 'Tokens and apps', index: false, side: accountNav(c, v), main: html`${titled('Tokens and apps', html`<a class="btn" href="/api#access">API</a>`)}
${made && html`<section class="ask"><h2>${made.label}</h2><p>Copy it now. It is not shown again.</p><pre class="whole">${made.secret}</pre></section>`}
${section('Apps', apps.length ? things(apps.map((a) => ({ title: a.name, note: html`${a.host || 'Not verified'}. ${can(a.scopes, a.mod)} Connected ${ago(a.created_at).toLowerCase()}. ${used(a.used_at)}`, action: remove('/account/access/app/remove', a.id, 'Disconnect') }))) : html`<p>None.</p>`, 'Assistants and programs that you let into your account.')}
${section('Tokens', tokens.length ? things(tokens.map((t) => ({ title: t.label, note: html`${can(t.scopes, t.mod)} ${t.over ? html`<span class="hl">Expired ${day(t.expires_at)}.</span>` : `Expires ${day(t.expires_at)}. ${used(t.last_used_at)}`}`, action: remove('/account/access/remove', t.id, 'Delete') }))) : html`<p>None.</p>`, 'For your own scripts. Whoever has one can do what it allows.')}
${section('New token', isStrong(me, 5) ? html`<form class="decide" method="post" action="/account/access"><label class="field"><span>Name</span><input name="label" required maxlength="60" autocomplete="off"></label><div class="ticks">${SCOPES.map(([k, t, about]) => html`<label class="tick"><input type="checkbox" name="scope" value="${k}"><span>${t}<em>${about}</em></span></label>`)}</div>
${mods.length > 0 && html`<label class="field"><span>Mods it can change, and see while they are private</span><select name="mod"><option value="">All your mods</option>${mods.map((m) => option(String(m.id), m.name, ''))}</select></label>`}<label class="field"><span>Expires in</span><select name="days">${LASTS.map(([d, t]) => option(String(d), t, '90'))}</select></label><p class="act"><button class="btn go">Create token</button></p></form>` : html`<p><a class="btn" href="${needsKey(c)}">New token</a></p>`)}` });
  if (made) r.headers.set('cache-control', 'no-store'); return r;
}
access.get('/account/access', (c) => (c.get('me') ? show(c) : c.redirect('/sign-in?next=/account/access')));
access.post('/account/access', async (c) => {
  const me = confirmed(c, 15), s = c.get('s'), f = await c.req.formData(); await limit(c, 'new-token', 30, 3600); const made = await newToken(s, me, f);
  await tell(s, me.email, 'A token was made for your vsmods account', [`The token “${made.label}” was made for the vsmods account ${me.handle}.`, '', `If that was not you, delete it, and look at Security for sessions that are not yours: ${s.config.origin}/account/access`]); return show(c, made);
});
access.post('/account/access/remove', async (c) => { const me = signedIn(c); await removeToken(c.get('s').db, me, await id(c)); return c.redirect('/account/access', 303); });
access.post('/account/access/app/remove', async (c) => { const me = signedIn(c); await removeApp(c.get('s').db, me, await id(c)); return c.redirect('/account/access', 303); });
