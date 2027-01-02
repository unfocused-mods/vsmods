// Signing in and out, and the security page. No passwords: a passkey, or a link sent by email with a two-factor code if there is one.
import { Hono } from 'hono';
import { deleteCookie, setCookie } from 'hono/cookie';
import { renderSVG } from 'uqr';
import { clientIp, confirmed, cookieName, limit, masked, Refused, signedIn, type App, type Ctx } from '../http.ts';
import { connection } from '../lib/address.ts';
import { newSecret, sha256 } from '../lib/bytes.ts';
import { bioCode, holdersOf, link, whoHas, type Person } from '../moddb.ts';
import { BIO_NOTE, bioSteps } from '../pages/importing.ts';
import { accountNav, page, viewOf } from '../pages/layout.ts';
import { ago, html, raw, section, things, type Part } from '../pages/parts.ts';
import { KEEP, MIN_AGE } from '../policy.ts';
import { savePrefs } from '../prefs.ts';
import { isEmail, isTaken, readHandle } from './names.ts';
import { offerRegistration, offerSignIn, register, signInWith } from './passkey.ts';
import { confirmSession, deviceName, endSession, isStrong, startSession } from './session.ts';
import { checkTotp, newRecoveryCodes, newTotp, pendingTotp, useRecoveryCode } from './totp.ts';

export const auth = new Hono<App>();
/** Only an address on this site. "//evil.example" and "/\evil.example" are addresses on another. */
export const nextPath = (v: unknown): string => { const p = String(v ?? ''); return /^\/(?![/\\])[^\s\\]*$/.test(p) && p.length < 4000 ? p : '/'; };
const field = (f: FormData, k: string, max = 200) => String(f.get(k) ?? '').trim().slice(0, max);

async function begin(c: Ctx, user: number, strong: boolean): Promise<void> {
  const s = c.get('s'), { token, maxAge } = await startSession(s, user, c.req.header('user-agent') ?? '', strong);
  setCookie(c, cookieName(s), token, { path: '/', httpOnly: true, sameSite: 'Lax', secure: s.config.origin.startsWith('https:'), maxAge });
  // Choices made before signing in are kept, unless the account has its own.
  const cookie = c.get('prefs'), has = await s.db.one('select 1 from user_preferences where user_id = $1', [user]);
  if (!has && c.req.header('cookie')?.includes('prefs=')) await savePrefs(s, { user_id: user } as any, cookie);
  deleteCookie(c, 'prefs', { path: '/' });
}

// The email comes first, for everybody. A browser that has a passkey for this site offers it in that field: public/passkey.js.
// The page never says whether an address has an account or a passkey, or anybody could ask it about anybody.
auth.get('/sign-in', async (c) => {
  const next = nextPath(c.req.query('next')); if (c.get('me')) return c.redirect(next);
  return page(c, { title: 'Sign in', index: false, scripts: ['/passkey.js'], main: html`<h1>Sign in</h1>
${section('Email', html`<div class="signin"><form method="post" action="/sign-in/email"><input type="hidden" name="next" value="${next}"><input type="email" name="email" aria-label="Email" required autofocus autocomplete="email webauthn" maxlength="200"><p><button class="btn go">Continue</button></p></form>
<p data-with-passkeys hidden><button class="btn" type="button" data-passkey="sign-in" data-next="${next}">Use a passkey</button></p></div>`, html`Sends a sign-in link. No account? The link creates one. <a href="/policies/privacy">Privacy</a>`)}` });
});
auth.post('/sign-in/email', async (c) => {
  const s = c.get('s'), f = await c.req.formData(), email = field(f, 'email').toLowerCase(), next = nextPath(f.get('next'));
  if (!isEmail(email)) throw new Refused('That is not an email address.');
  await limit(c, 'email', 10, 3600, await masked(c));
  // Somebody else who asks for links to this address does not use up those of the person who reads it.
  await limit(c, 'email-one', 5, 3600, await masked(c, `${email}|${connection(clientIp(c))}`)); await limit(c, 'email-to', 20, 3600, await masked(c, email));
  const { secret, hash } = await newSecret(), url = `${s.config.origin}/sign-in/email/${secret}`;
  await s.db.one(`insert into email_links (token_hash, email, next_path, expires_at) values ($1, $2, $3, now() + make_interval(mins => ${KEEP.linkMinutes}))`, [hash, email, next]);
  await s.mail.send(email, 'Sign in to vsmods', `Sign in to vsmods:\n\n${url}\n\nThe link works once, for ${KEEP.linkMinutes} minutes. Requested from ${deviceName(c.req.header('user-agent') ?? '')}.\nIf that was not you, ignore this email.`);
  return page(c, { title: 'Check your email', index: false, main: html`<h1>Check your email</h1><div class="empty"><p>Link sent to ${email}. It works once, for ${KEEP.linkMinutes} minutes.</p><p><a href="/sign-in${next === '/' ? '' : `?next=${encodeURIComponent(next)}`}">Use another email</a></p>${s.config.dev && html`<p class="ask">Development: <a href="${url}">open the link</a></p>`}</div>` });
});
const linkFor = async (c: Ctx) => {
  const l = await c.get('s').db.one('select l.email::text, l.next_path, u.user_id, t.confirmed_at is not null as two from email_links l left join users u on u.email = l.email and u.deleted_at is null left join totp_factors t on t.user_id = u.user_id where l.token_hash = $1 and l.user_id is null and l.used_at is null and l.expires_at > now()', [await sha256(c.req.param('token') ?? '')]);
  if (!l) throw new Refused('This link has expired or has been used. Ask for a new one.', 404);
  const shut = l.user_id ? undefined : await c.get('s').db.one('select closure from users where email = $1 and deleted_at is not null', [l.email]); if (shut) throw new Refused(`This account was closed by a moderator. Reason: ${shut.closure ?? 'sent by email'}`, 403);
  return l;
};
const signInPage = (c: Ctx, l: Record<string, any>, note = '') => page(c, { title: 'Sign in', index: false, status: note ? 401 : 200, main: html`<h1>Sign in</h1>${note && html`<p class="intro"><span class="hl">${note}</span></p>`}<form method="post">${section('Email', html`<p>${l.email}</p>`)}${l.two && section('Two-factor code', html`<input name="code" aria-label="Two-factor code" required maxlength="24" autocomplete="one-time-code">`, 'From your app, or a recovery code.')}<p class="act publish"><button class="btn go">Sign in</button></p></form>` });
/** With people: the username is theirs on the official Mod DB, and one of them has to show it. */
const createPage = async (c: Ctx, l: Record<string, any>, name = '', people: Person[] = [], note: Part = '') => page(c, { title: 'Create account', index: false, status: note ? 409 : 200, main: html`<h1>Create account</h1><form method="post">${people.length > 0 && html`<input type="hidden" name="asked" value="${name.toLowerCase()}">`}${section('Email', html`<p>${l.email}</p>`)}
${section('Username', html`<input name="handle" aria-label="Username" value="${name}" required minlength="2" maxlength="32" pattern="[A-Za-z0-9_\\-]+" autocomplete="username">${note && html`<p class="under"><span class="hl">${note}</span></p>`}`, 'Letters, digits, _ and -. Public.')}${people.length > 0 && section('Verify', html`<p>If that is you:</p>${bioSteps(c, people, await bioCode(c.get('s'), l.email, name))}<p>If not, choose another username.</p>`, BIO_NOTE)}
${section('Terms', html`<label class="tick"><input type="checkbox" name="agree" value="1" required ${people.length > 0 && 'checked'}><span>I am ${MIN_AGE} or older and accept the <a href="/policies/terms">Terms of use</a></span></label>`)}<p class="act publish"><button class="btn go">Create account</button></p></form>` });
// Mail scanners open links, so opening one does nothing. The button signs in.
auth.get('/sign-in/email/:token', async (c) => {
  const l = await linkFor(c); c.header('referrer-policy', 'no-referrer');
  return l.user_id ? signInPage(c, l) : createPage(c, l);
});
auth.post('/sign-in/email/:token', async (c) => {
  const s = c.get('s'), l = await linkFor(c), f = await c.req.formData();
  await limit(c, 'link', 20, 600, await masked(c, l.email));
  if (l.two) { const code = field(f, 'code', 40); if (!await checkTotp(s, l.user_id, code.replace(/\s/g, '')) && !await useRecoveryCode(s.db, l.user_id, code)) return signInPage(c, l, 'Wrong code.'); }
  const handle = field(f, 'handle', 40);
  if (!l.user_id) { readHandle(handle); if (f.get('agree') !== '1') throw new Refused(`Accounts are for people aged ${MIN_AGE} or older who accept the Terms of use.`); }
  // A username on the official Mod DB belongs to whoever has it there.
  let proof: Awaited<ReturnType<typeof whoHas>> = null;
  if (!l.user_id) {
    if (await isTaken(s.db, handle)) return createPage(c, l, handle, [], 'That username is taken.');
    const people = await holdersOf(s, handle); if (people === 'unknown') throw new Refused(`${handle} is a username on the official Mod DB, which does not answer now. Try again later, or choose another username.`, 409);
    if (people.length && !(proof = await whoHas(s, people, await bioCode(s, l.email, handle)))) {
      // Time to go there and come back. A link lasts two hours at most.
      await s.db.one(`update email_links set expires_at = least(greatest(expires_at, now() + make_interval(mins => ${KEEP.linkMinutes})), created_at + interval '2 hours') where token_hash = $1`, [await sha256(c.req.param('token'))]);
      return createPage(c, l, handle, people, f.get('asked') === handle.toLowerCase() ? 'The code is not in the Bio yet.' : `${people[0]!.name} is a username on the official Mod DB.`);
    }
  }
  const user = await s.db.tx(async (t) => {
    if (!await t.one('update email_links set used_at = now() where token_hash = $1 and used_at is null returning 1', [await sha256(c.req.param('token'))])) throw new Refused('This link has been used.', 404);
    if (l.user_id) { await t.one('update users set email_verified = coalesce(email_verified, now()) where user_id = $1', [l.user_id]); return l.user_id as number; }
    const u = await t.one('insert into users (handle, display_name, email, email_verified) values ($1::text, $1::text, $2, now()) on conflict do nothing returning user_id', [handle, l.email]);
    if (!u || await isTaken(t, handle, u.user_id)) throw new Refused('That username is taken.', 409); if (proof) await link(s, t, u.user_id, proof); return u.user_id as number;
  });
  await begin(c, user, l.two);
  return c.redirect(nextPath(l.next_path), 303);
});
auth.post('/sign-in/passkey/options', async (c) => { await limit(c, 'passkey', 60, 600, await masked(c)); return c.json(await offerSignIn(c.get('s')) as object); });
auth.post('/sign-in/passkey', async (c) => {
  const s = c.get('s'), me = c.get('me'), user = await signInWith(s, await c.req.json());
  if (me) { if (user !== me.user_id) throw new Refused('That passkey belongs to another account.', 403); await confirmSession(s, me.session_id); } else await begin(c, user, true);
  return c.json({ ok: true });
});
auth.post('/sign-out', async (c) => { const me = c.get('me'), s = c.get('s'); if (me) await endSession(s, me.user_id, me.session_id); deleteCookie(c, cookieName(s), { path: '/', secure: s.config.origin.startsWith('https:') }); return c.redirect('/', 303); });

// ---- confirming it is you, before something that matters
/** What was sent before it was confirmed: where to, from which page, and what was filled in. */
export interface Held { to: string; from: string; fields: [string, string][] }
/** A form that has to wait for a confirmation, to be sent again after it. Not one with files in it: a page cannot put those back. */
export async function heldForm(c: Ctx, from: string): Promise<Held | null> {
  if (c.req.method !== 'POST' || !/^(application\/x-www-form-urlencoded|multipart\/form-data)/.test(c.req.header('content-type') ?? '')) return null;
  const all = await c.req.formData().then((f) => [...f], () => null); if (!all) return null;
  const fields = all.filter(([, v]) => typeof v === 'string' || v.size > 0); if (fields.some(([, v]) => typeof v !== 'string') || fields.reduce((n, [k, v]) => n + k.length + (v as string).length, 0) > 300_000) return null;
  const u = new URL(c.req.url); return { to: u.pathname + u.search, from, fields: fields as [string, string][] };
}
export async function confirmPage(c: Ctx, next: string, held: Held | null = null, status: 200 | 401 | 403 = 200, note = ''): Promise<Response> {
  const me = signedIn(c), h = await c.get('s').db.one('select exists (select 1 from passkeys where user_id = $1) as passkey, exists (select 1 from totp_factors where user_id = $1 and confirmed_at is not null) as app', [me.user_id]);
  // The data on an account is its owner's, and so are its username and address, with or without a passkey. A link sent to their email confirms them for that, and for nothing else.
  if (!h!.passkey && !h!.app && /^\/account\/(data|username|email)(\/|$)/.test(next)) return page(c, { title: 'Confirm', index: false, status, main: html`<h1>Confirm it is you</h1>${section('Email', html`<p>${me.email}</p><form method="post" action="/sign-in/email"><input type="hidden" name="email" value="${me.email}"><input type="hidden" name="next" value="${next}"><p><button class="btn go">Send link</button></p></form>`)}` });
  if (!h!.passkey && !h!.app) return page(c, { title: 'Confirm', index: false, status, main: html`<h1>Add a passkey</h1><div class="empty"><p>Publishing, tokens and transfers need a passkey or two-factor authentication.</p><p><a class="btn go" href="/account/security">Security</a></p></div>` });
  const hidden = (l: [string, string][]) => l.map(([k, x]) => html`<input type="hidden" name="${k}" value="${x}">`);
  return page(c, { title: 'Confirm', index: false, status, scripts: ['/passkey.js'], main: html`<h1>Confirm it is you</h1>${note && html`<p class="intro"><span class="hl">${note}</span></p>`}${held && html`<form id="held" method="post" action="${held.to}" data-from="${held.from}" hidden>${hidden(held.fields)}</form>`}${h!.passkey && section('Passkey', html`<div class="signin"><button class="btn go" type="button" data-passkey="sign-in" data-next="${next}">Use a passkey</button></div>`)}${h!.app && section('Two-factor code', html`<form class="signin" method="post" action="/confirm">${held ? hidden([...held.fields, ['confirm-to', held.to], ['confirm-from', held.from]]) : html`<input type="hidden" name="next" value="${next}">`}<input name="${held ? 'confirm-code' : 'code'}" aria-label="Two-factor code" required maxlength="24" autocomplete="one-time-code"><p><button class="btn go">Confirm</button></p></form>`)}` });
}
auth.get('/confirm', (c) => confirmPage(c, nextPath(c.req.query('next'))));
auth.post('/confirm', async (c) => {
  const me = signedIn(c), s = c.get('s'), f = await c.req.formData(), to = f.has('confirm-to') ? nextPath(f.get('confirm-to')) : '', code = field(f, to ? 'confirm-code' : 'code', 40); await limit(c, 'code', 10, 600);
  if (!await checkTotp(s, me.user_id, code.replace(/\s/g, '')) && !await useRecoveryCode(s.db, me.user_id, code)) {
    const from = nextPath(f.get('confirm-from')); return confirmPage(c, to ? from : nextPath(f.get('next')), to ? { to, from, fields: [...f].filter((x): x is [string, string] => !x[0].startsWith('confirm-') && typeof x[1] === 'string') } : null, 401, 'Wrong code.');
  }
  await confirmSession(s, me.session_id); return to ? c.redirect(to, 307) : c.redirect(nextPath(f.get('next')), 303);  // 307: the browser sends the same form there
});

// ---- the security page
/** The first passkey or app can be added by whoever has the session. After that, changes need one of those already there. */
async function mayChange(c: Ctx) { const me = signedIn(c), h = await c.get('s').db.one('select 1 from passkeys where user_id = $1 union all select 1 from totp_factors where user_id = $1 and confirmed_at is not null limit 1', [me.user_id]); return h ? confirmed(c) : me; }
const post = (action: string, label: string, name = '', value: Part = '', cls = 'link') => html`<form method="post" action="${action}">${name && html`<input type="hidden" name="${name}" value="${value}">`}<button class="${cls}">${label}</button></form>`;

async function security(c: Ctx, codes: string[] = []): Promise<Response> {
  const me = signedIn(c), s = c.get('s'), v = await viewOf(c), [keys, app, left, sessions, secret] = await Promise.all([
    s.db.all("select encode(credential_id, 'hex') as id, label, created_at, last_used_at from passkeys where user_id = $1 order by created_at", [me.user_id]), s.db.one('select confirmed_at from totp_factors where user_id = $1 and confirmed_at is not null', [me.user_id]),
    s.db.one('select count(*) filter (where used_at is null)::int as n from recovery_codes where user_id = $1', [me.user_id]), s.db.all('select session_id, label, created_at from sessions where user_id = $1 and expires_at > now() order by created_at desc', [me.user_id]), pendingTotp(s, me.user_id)]);
  // Somebody who has only the session must not see the key, nor use up a code that will be refused.
  const uri = secret && (!keys.length && !app || isStrong(me)) && `otpauth://totp/vsmods:${encodeURIComponent(me.handle)}?secret=${secret}&issuer=vsmods`;
  return page(c, { v, title: 'Security', index: false, side: accountNav(c, v), scripts: ['/passkey.js'], main: html`<h1>Security</h1>
${codes.length > 0 && html`<section class="ask"><h2>Recovery codes</h2><p>Each works once. They are not shown again.</p><pre>${codes.join('\n')}</pre></section>`}
${section('Passkeys', html`${keys.length ? things(keys.map((k) => ({ title: k.label || 'Passkey', note: `Added ${ago(k.created_at).toLowerCase()}. ${k.last_used_at ? `Last used ${ago(k.last_used_at).toLowerCase()}.` : 'Not used yet.'}`, action: post('/account/security/passkey/remove', 'Remove', 'id', k.id) }))) : html`<p>None.</p>`}<p><button class="btn" type="button" data-passkey="add">Add passkey</button></p>`, 'Required to publish, create tokens or transfer a mod. Two-factor authentication also counts.')}
${section('Two-factor authentication', app ? things([{ title: 'Authenticator app', note: 'On', action: post('/account/security/app/remove', 'Turn off') }, { title: 'Recovery codes', note: `${left!.n} of 10 left`, action: post('/account/security/codes', 'Regenerate') }])
    : uri ? html`<div class="setup">${raw(renderSVG(uri, { border: 2 }))}<div><p>Scan this with an authenticator app, or enter the key:</p><p class="cmd"><code>${secret}</code></p><form method="post" action="/account/security/app"><label class="line"><span>Code</span><input name="code" required inputmode="numeric" maxlength="7" autocomplete="one-time-code"></label><p><button class="btn go">Turn on</button></p></form></div></div>` : html`<p>Off.</p>${secret ? html`<p><a class="btn" href="/confirm?next=/account/security">Set up</a></p>` : post('/account/security/app/new', 'Set up', '', '', 'btn')}`, 'Required to sign in with an emailed link. Not asked for with a passkey.')}
${section('Email', html`<p>${me.email}</p><p><a class="btn" href="/account/email">Change</a></p>`)}
${section('Sessions', things(sessions.map((x) => ({ title: x.label, note: Number(x.session_id) === me.session_id ? 'This device' : `Signed in ${ago(x.created_at).toLowerCase()}`, action: Number(x.session_id) !== me.session_id && post('/account/security/session/end', 'Sign out', 'id', x.session_id) }))))}` });
}
auth.get('/account/security', (c) => security(c));
auth.post('/account/security/passkey/options', async (c) => c.json(await offerRegistration(c.get('s'), await mayChange(c)) as object));
auth.post('/account/security/passkey', async (c) => {
  const me = await mayChange(c), s = c.get('s'); await register(s, me, await c.req.json(), deviceName(c.req.header('user-agent') ?? '')); await confirmSession(s, me.session_id); await note(c, me.user_id, 'passkey.add'); return c.json({ ok: true });
});
auth.post('/account/security/passkey/remove', async (c) => { const me = confirmed(c), id = field(await c.req.formData(), 'id', 3000); if (!/^([\da-f]{2})+$/.test(id)) throw new Refused('Passkey not found.', 404); await c.get('s').db.one("delete from passkeys where user_id = $1 and credential_id = decode($2, 'hex')", [me.user_id, id]); await note(c, me.user_id, 'passkey.remove'); return c.redirect('/account/security', 303); });
auth.post('/account/security/app/new', async (c) => { const me = await mayChange(c); await newTotp(c.get('s'), me.user_id).catch(() => { throw new Refused('Two-factor authentication is already on.', 409); }); return c.redirect('/account/security', 303); });
auth.post('/account/security/app', async (c) => {
  const me = await mayChange(c), s = c.get('s'); await limit(c, 'code', 10, 600);
  if (!await pendingTotp(s, me.user_id) || !await checkTotp(s, me.user_id, field(await c.req.formData(), 'code', 10).replace(/\s/g, ''), true)) throw new Refused('Wrong code.', 401);
  await confirmSession(s, me.session_id); await note(c, me.user_id, 'totp.on'); return security(c, await newRecoveryCodes(s.db, me.user_id));
});
auth.post('/account/security/app/remove', async (c) => { const me = confirmed(c), db = c.get('s').db; await db.one('delete from totp_factors where user_id = $1', [me.user_id]); await db.one('delete from recovery_codes where user_id = $1', [me.user_id]); await note(c, me.user_id, 'totp.off'); return c.redirect('/account/security', 303); });
auth.post('/account/security/codes', async (c) => { const me = confirmed(c), codes = await newRecoveryCodes(c.get('s').db, me.user_id); await note(c, me.user_id, 'recovery.new'); return security(c, codes); });
auth.post('/account/security/session/end', async (c) => { const me = signedIn(c), id = Number(field(await c.req.formData(), 'id')); if (Number.isSafeInteger(id)) await endSession(c.get('s'), me.user_id, id); return c.redirect('/account/security', 303); });
const note = (c: Ctx, user: number, action: string) => c.get('s').db.one("insert into audit_log (actor_id, via, action, subject, subject_id) values ($1, 'session', $2, 'user', $1)", [user, action]);
