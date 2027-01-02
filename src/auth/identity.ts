// Changing the username or the email address of an account.
import { Hono } from 'hono';
import { limit, masked, Refused, signedIn, type App, type Ctx } from '../http.ts';
import { newSecret, sha256 } from '../lib/bytes.ts';
import { tell } from '../lib/tell.ts';
import { bioCode, holdersOf, linkedTo, whoHas, link, type Person } from '../moddb.ts';
import { BIO_NOTE, bioSteps } from '../pages/importing.ts';
import { accountNav, page, viewOf } from '../pages/layout.ts';
import { attr, day, html, link as to, section, things, userUrl, type Part } from '../pages/parts.ts';
import { KEEP } from '../policy.ts';
import type { Db, Services } from '../services.ts';
import { isEmail, isTaken, readHandle } from './names.ts';
import { deviceName, isFresh, type Me } from './session.ts';

export const identity = new Hono<App>();
const NAME = '/account/username', EMAIL = '/account/email', AGAIN = 30;
const field = (f: FormData, k: string, max: number) => String(f.get(k) ?? '').trim().slice(0, max);

/** Somebody with a passkey or an app uses it. Anybody else has a link sent to the address that the account has now. */
async function ready(c: Ctx, at: string): Promise<Me | Response> { if (!c.get('me') && c.req.method === 'GET') return c.redirect(`/sign-in?next=${encodeURIComponent(c.req.path)}`); const me = signedIn(c); return await isFresh(c.get('s'), me) ? me : c.redirect(`/confirm?next=${encodeURIComponent(at)}`, 303); }
const log = (db: Db, me: Me, action: string, detail: object = {}) => db.one("insert into audit_log (actor_id, via, action, subject, subject_id, detail) values ($1, 'session', $2, 'user', $1, $3::text::jsonb)", [me.user_id, action, JSON.stringify(detail)]);
const notYou = (s: Services) => s.config.operator.contact && `\nIf that was not you, write to ${s.config.operator.contact}.`;

// ---- username
async function namePage(c: Ctx, me: Me, o: { name?: string; people?: Person[]; note?: Part; leads?: boolean } = {}): Promise<Response> {
  const s = c.get('s'), { name = '', people = [], note = '', leads = true } = o, [v, old, u] = await Promise.all([viewOf(c), s.db.all('select handle::text, leads, left_at from old_handles where user_id = $1 order by left_at desc', [me.user_id]), s.db.one(`select renamed_at + interval '${AGAIN} days' as next from users where user_id = $1`, [me.user_id])]), wait = u?.next && u.next > new Date();
  return page(c, { v, title: 'Username', index: false, status: note ? 409 : 200, side: accountNav(c, v), main: html`<p class="crumb">${to('/account', 'Profile')}</p><h1>Username</h1>
${wait && !note ? section('New username', html`<p>Changed ${day(new Date(u.next.getTime() - AGAIN * 864e5))}. It can be changed again on ${day(u.next)}.</p>`) : html`<form method="post">${people.length > 0 && html`<input type="hidden" name="asked" value="${name.toLowerCase()}">`}
${section('New username', html`<label class="line"><span>Now</span><input value="${me.handle}" disabled></label><label class="line"><span>New</span><input name="handle" value="${name}" required minlength="2" maxlength="32" pattern="[A-Za-z0-9_\\-]+" autocomplete="off" autocapitalize="none" spellcheck="false"></label>${note && html`<p class="under"><span class="hl">${note}</span></p>`}`, `Letters, digits, _ and -. Public. Can be changed once in ${AGAIN} days.`)}
${people.length > 0 && section('Verify', html`<p>If that is you:</p>${bioSteps(c, people, await bioCode(s, me.user_id, name))}`, BIO_NOTE)}
${section('Old username', html`<label class="tick"><input type="checkbox" name="leads" value="1" ${attr('checked', leads)}><span>Redirect ${userUrl(me.handle)} to the new username<em>Anyone with the old link sees the new name.</em></span></label>`, 'Stays reserved for you.')}
<p class="act publish"><button class="btn go">Change username</button><a href="/account">Cancel</a></p></form>`}
${old.length > 0 && section('Earlier usernames', things(old.map((o) => ({ title: o.handle, note: `Until ${day(o.left_at)}. ${o.leads ? 'Redirects to your page.' : 'No redirect.'}`, action: html`<form method="post" action="${NAME}/old"><input type="hidden" name="handle" value="${o.handle}"><input type="hidden" name="leads" value="${o.leads ? '0' : '1'}"><button class="link">${o.leads ? 'Stop redirect' : 'Redirect'}</button></form>` }))))}` });
}
identity.get(NAME, async (c) => { const me = await ready(c, NAME); return me instanceof Response ? me : namePage(c, me); });
identity.post(NAME, async (c) => {
  const me = await ready(c, NAME); if (me instanceof Response) return me;
  const s = c.get('s'), f = await c.req.formData(), name = field(f, 'handle', 40), leads = f.get('leads') === '1', again = (note: string, people: Person[] = []) => namePage(c, me, { name, people, note, leads }); await limit(c, 'rename', 30, 3600);
  try { readHandle(name); } catch (e) { if (e instanceof Refused) return again(e.message); throw e; }
  if (name === me.handle) return again('That is your username now.'); const same = name.toLowerCase() === me.handle.toLowerCase();
  if (await isTaken(s.db, name, me.user_id)) return again('That username is taken.');
  // A username on the official Mod DB belongs to whoever has it there.
  let proof: Awaited<ReturnType<typeof whoHas>> = null;
  if (!same) {
    const people = await holdersOf(s, name), mine = await linkedTo(s, me.user_id); if (people === 'unknown') return again(`${name} is a username on the official Mod DB, which does not answer now. Try again later, or choose another username.`);
    if (people.length && !people.some((p) => p.hash === mine?.hash) && !(proof = await whoHas(s, people, await bioCode(s, me.user_id, name)))) return again(f.get('asked') === name.toLowerCase() ? 'The code is not in the Bio yet.' : `${people[0]!.name} is a username on the official Mod DB.`, people);
  }
  const done = await s.db.tx(async (t) => {
    const u = (await t.one(`select handle::text, renamed_at > now() - interval '${AGAIN} days' as lately from users where user_id = $1 and deleted_at is null for update`, [me.user_id])); if (!u) throw new Refused('Sign in first.', 401); if (u.lately && !same) return 'lately';
    if (!same) { await t.one('delete from old_handles where handle = $1 and user_id = $2', [name, me.user_id]); await t.one('insert into old_handles (handle, user_id, leads) values ($1, $2, $3) on conflict do nothing', [u.handle, me.user_id, leads]); }
    // Who has no other name is shown by this one.
    await t.one('update users set handle = $2::text, display_name = case when lower(display_name) = lower($3::text) then $2::text else display_name end, renamed_at = case when $4 then renamed_at else now() end where user_id = $1', [me.user_id, name, u.handle, same]);
    if (await isTaken(t, name, me.user_id)) throw new Refused('That username is taken.', 409);  // given up by somebody since this was looked up
    if (proof && !await t.one("select 1 from user_identities where user_id = $1 and provider = 'moddb'", [me.user_id])) await link(s, t, me.user_id, proof);  // one that is linked already stays: its mods and comments are here
    await log(t, me, 'user.rename', { from: u.handle, to: name }); return true;
  }).catch((e: unknown) => { if ((e as { code?: string })?.code === '23505') return 'taken'; throw e; });
  if (done === 'taken') return again('That username is taken.'); if (done === 'lately') return namePage(c, me);
  if (!same) await tell(s, me.email, 'Your vsmods username was changed', [`The username ${me.handle} is now ${name}: ${s.config.origin}${userUrl(name)}`, notYou(s)]);
  return c.redirect('/account', 303);
});
identity.post(`${NAME}/old`, async (c) => {
  const me = signedIn(c), f = await c.req.formData(); await c.get('s').db.one('update old_handles set leads = $3 where user_id = $1 and handle = $2', [me.user_id, field(f, 'handle', 40), f.get('leads') === '1']); return c.redirect(NAME, 303);
});

// ---- email address. The new one is used once somebody who reads it says so, signed in to the account.
identity.get(EMAIL, async (c) => {
  const me = await ready(c, EMAIL); if (me instanceof Response) return me; const v = await viewOf(c);
  return page(c, { v, title: 'Email', index: false, side: accountNav(c, v), main: html`<p class="crumb">${to('/account/security', 'Security')}</p><h1>Email</h1><form method="post">
${section('New address', html`<label class="line"><span>Now</span><input value="${me.email}" disabled></label><label class="line"><span>New</span><input type="email" name="email" required maxlength="200" autocomplete="email"></label>`, 'Private. The address changes when you open the link that is sent to the new one.')}
<p class="act publish"><button class="btn go">Send link</button><a href="/account/security">Cancel</a></p></form>` });
});
identity.post(EMAIL, async (c) => {
  const me = await ready(c, EMAIL); if (me instanceof Response) return me;
  const s = c.get('s'), email = field(await c.req.formData(), 'email', 200).toLowerCase(); if (!isEmail(email)) throw new Refused('That is not an email address.'); if (email === me.email?.toLowerCase()) throw new Refused('That is the address of this account now.');
  await limit(c, 'email-new', 10, 3600); await limit(c, 'email-one', 5, 3600, await masked(c, `${email}|${me.user_id}`)); await limit(c, 'email-to', 20, 3600, await masked(c, email));
  const { secret, hash } = await newSecret(), url = `${s.config.origin}${EMAIL}/${secret}`, from = deviceName(c.req.header('user-agent') ?? '');
  // Whether an address has an account is told to whoever reads it, and to nobody else.
  if (await s.db.one('select 1 from users where email = $1', [email])) await s.mail.send(email, 'This address already has a vsmods account', `Somebody asked to use this address for another vsmods account. It has one already, so it cannot be.\n\nTo sign in to that account: ${s.config.origin}/sign-in\n\nRequested from ${from}. If that was not you, ignore this email.`);
  else {
    await s.db.one(`insert into email_links (token_hash, email, user_id, expires_at) values ($1, $2, $3, now() + make_interval(mins => ${KEEP.linkMinutes}))`, [hash, email, me.user_id]);
    await s.mail.send(email, 'Use this address for vsmods', `Use this address for the vsmods account ${me.handle}:\n\n${url}\n\nThe link works once, for ${KEEP.linkMinutes} minutes. Open it where you are signed in. Requested from ${from}.\nIf that was not you, ignore this email.`);
  }
  const v = await viewOf(c);
  return page(c, { v, title: 'Check your email', index: false, side: accountNav(c, v), main: html`<h1>Check your email</h1><div class="empty"><p>Link sent to ${email}. It works once, for ${KEEP.linkMinutes} minutes. Until then the address stays ${me.email}.</p><p>${to(EMAIL, 'Use another address')}</p>${s.config.dev && html`<p class="ask">Development: <a href="${url}">open the link</a></p>`}</div>` });
});
const wanted = async (c: Ctx, me: Me, t: Db = c.get('s').db, use = false): Promise<string> => {
  const hash = await sha256(c.req.param('token') ?? ''), l = await t.one(use ? 'update email_links set used_at = now() where token_hash = $1 and user_id is not null and used_at is null and expires_at > now() returning email::text, user_id' : 'select email::text, user_id from email_links where token_hash = $1 and user_id is not null and used_at is null and expires_at > now()', [hash]);
  if (!l) throw new Refused('This link has expired or has been used. Ask for a new one.', 404); if (Number(l.user_id) !== Number(me.user_id)) throw new Refused('This link is for another account. Sign in to that one first.', 403); return l.email;
};
identity.get(`${EMAIL}/:token`, async (c) => {
  const me = c.get('me'); c.header('referrer-policy', 'no-referrer'); if (!me) return c.redirect(`/sign-in?next=${encodeURIComponent(c.req.path)}`);
  const email = await wanted(c, me);
  return page(c, { title: 'Email', index: false, main: html`<h1>Email</h1><form method="post">${section('New address', html`<p><b>${email}</b></p><p>In place of ${me.email}, for the account ${me.handle}.</p>`)}<p class="act publish"><button class="btn go">Use this address</button></p></form>` });
});
identity.post(`${EMAIL}/:token`, async (c) => {
  const me = signedIn(c), s = c.get('s'), ok = await s.db.tx(async (t) => {
    await t.one('select 1 from users where user_id = $1 for update', [me.user_id]); const email = await wanted(c, me, t, true);
    if (await t.one('select 1 from users where email = $1 and user_id <> $2', [email, me.user_id])) return false;
    await t.one('update users set email = $2, email_verified = now() where user_id = $1', [me.user_id, email]);
    if (me.email) await t.one('delete from email_links where email = $1 and user_id is null and used_at is null', [me.email]);  // a link sent to the old address no longer leads here
    await t.one('delete from email_links where user_id = $1 and used_at is null', [me.user_id]); await log(t, me, 'user.email'); return true;
  }).catch((e: unknown) => { if ((e as { code?: string })?.code === '23505') return false; throw e; });
  if (!ok) throw new Refused('That address has another account.', 409);
  await tell(s, me.email, 'The email address of your vsmods account was changed', [`The vsmods account ${me.handle} has another email address now. This one no longer signs in to it.`, notYou(s)]);
  return c.redirect('/account/security', 303);
});
