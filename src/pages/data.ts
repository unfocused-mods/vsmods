// Downloading everything held about an account, and deleting the account.
import { Hono } from 'hono';
import { deleteCookie } from 'hono/cookie';
import { deleteAccount, ownedMods, type Choice, type Owned } from '../auth/delete.ts';
import { exportAccount, toJson } from '../auth/export.ts';
import { isFresh } from '../auth/session.ts';
import { removeFiles } from '../housekeeping.ts';
import { cookieName, limit, Refused, signedIn, type App, type Ctx } from '../http.ts';
import { forgetAvatar } from './account.ts';
import { accountNav, page, viewOf } from './layout.ts';
import { html, link, modUrl, section, things, userUrl, type Html, type Part } from './parts.ts';
import { KEPT, table } from './policies.ts';

export const data = new Hono<App>();
const HERE = '/account/data', DELETE = '/account/data/delete';
const confirmAt = (c: Ctx, next: string): Response => c.redirect(`/confirm?next=${encodeURIComponent(next)}`, 303);

data.get(HERE, async (c) => {
  if (!c.get('me')) return c.redirect(`/sign-in?next=${HERE}`);
  const v = await viewOf(c);
  return page(c, { v, title: 'Your data', index: false, side: accountNav(c, v), main: html`<h1>Your data</h1>
${section('Download', html`<form method="post" action="${HERE}/download"><button class="btn">Download</button></form>`, 'One JSON file with everything held about the account, except keys, codes and session tokens.')}
${section('Delete account', html`<p><a class="btn" href="${DELETE}">Delete account</a></p>`)}
${section('Privacy', html`<p>${link('/policies/privacy', 'What is kept, why and how long')}</p>`)}` });
});
data.post(`${HERE}/download`, async (c) => {
  const me = signedIn(c), s = c.get('s'); if (!await isFresh(s, me)) return confirmAt(c, HERE);
  await limit(c, 'export', 10, 3600);
  const body = toJson(await exportAccount(s, me.user_id, c.get('prefs')));
  return c.body(body, 200, { 'content-type': 'application/json; charset=utf-8', 'content-disposition': `attachment; filename="vsmods-${me.handle}-${new Date().toISOString().slice(0, 10)}.json"`, 'cache-control': 'no-store' });
});

const mods = (l: Owned[], note: (m: Owned) => Part = () => ''): Html => things(l.map((m) => ({ title: link(modUrl(m), m.name), note: note(m) })));
data.get(DELETE, async (c) => {
  const me = c.get('me'), s = c.get('s'); if (!me) return c.redirect(`/sign-in?next=${DELETE}`);
  if (!await isFresh(s, me)) return confirmAt(c, DELETE);
  const v = await viewOf(c), all = await ownedMods(s.db, me.user_id), of = (f: Owned['fate']) => all.filter((m) => m.fate === f), [ask, passes, held, removed] = [of('choice'), of('passes'), of('held'), of('removed')];
  return page(c, { v, title: 'Delete account', index: false, side: accountNav(c, v), main: html`<p class="crumb">${link(HERE, 'Your data')}</p><h1>Delete account</h1><form method="post">
${ask.length > 0 && section('Your mods', html`<div class="ticks" role="radiogroup" aria-label="Your mods">${([['remove', 'Remove them', 'Pages, versions, files, images and comments are deleted. They disappear from modpacks.'], ['keep', 'Leave them up without your name', 'The author is shown as “Deleted user”. Names and links in descriptions and files stay. Nobody can update them.']] as const).map(([k, t, about]) => html`<label class="tick"><input type="radio" name="mods" value="${k}" required><span>${t}<em>${about}</em></span></label>`)}</div>${mods(ask)}`, 'Required.')}
${passes.length > 0 && section('Passed on', mods(passes, (m) => html`To ${link(userUrl(m.heir_handle!), m.heir_name)}`), 'Mods with another maintainer.')}
${held.length > 0 && section('Stay up without your name', mods(held), 'Locked mods, and mods with a blocked version.')}
${removed.length > 0 && section('Removed', mods(removed), 'Private mods.')}
${section('Deleted', html`<p>Email address, username, name, avatar, About, website, passkeys, authenticator app, sessions, preferences, followed mods, saved searches, places on teams, unfinished imports, and comments of the Mod DB account you linked. Nothing changes on the Mod DB.</p>`, 'At once.')}
${section('Kept', table(['Data', 'Reason', 'How long'], KEPT.filter(([who]) => !who || (who === 'mods' ? all.length : of(who).length)).map(([, ...r]) => r)))}
${section('Confirm', html`<label class="tick"><input type="checkbox" name="sure" value="1" required><span>Delete ${me.handle}. This cannot be undone.</span></label>`)}
<p class="act publish"><button class="btn go">Delete account</button><a href="${HERE}">Cancel</a></p></form>` });
});
data.post(DELETE, async (c) => {
  const me = signedIn(c), s = c.get('s'), f = await c.req.formData(), choice = String(f.get('mods') ?? '');
  if (!await isFresh(s, me)) return confirmAt(c, DELETE);
  if (f.get('sure') !== '1') throw new Refused('Tick the box to delete the account.');
  if (choice !== 'remove' && choice !== 'keep' && (await ownedMods(s.db, me.user_id)).some((m) => m.fate === 'choice')) throw new Refused('Your mods: remove them, or leave them up.');
  const gone = await deleteAccount(s, me.user_id, (choice || 'keep') as Choice); if (!gone) throw new Refused('This account is already deleted.', 404);
  // Done and saved. What fails from here on is tried again by the hourly work, or is only a notice.
  await forgetAvatar(s, me.avatar).then(() => removeFiles(s)).catch((e: unknown) => console.error('files', e));
  if (gone.email) await s.mail.send(gone.email, 'Your vsmods account was deleted', `The vsmods account ${me.handle} was deleted.${s.config.operator.contact ? `\n\nIf that was not you, write to ${s.config.operator.contact}.` : ''}`).catch((e: unknown) => console.error('mail', e));
  deleteCookie(c, cookieName(s), { path: '/', secure: s.config.origin.startsWith('https:') });
  c.set('me', null);
  return page(c, { title: 'Account deleted', index: false, main: html`<h1>Account deleted</h1><div class="empty"><p>${link('/policies/privacy#deleted', 'What is kept')}</p></div>` });
});
