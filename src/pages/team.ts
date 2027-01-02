// The team of a mod, and answering when somebody is asked to join one.
import { Hono } from 'hono';
import type { Project } from '../catalogue/project.ts';
import { confirmed, limit, PUBLISHING, Refused, signedIn, type App, type Ctx } from '../http.ts';
import { againOn, answerInvitation, invite, leave, membersOf, personNamed, readRole, removeMember, roleName, ROLES, setMember, type Asked, type Role } from '../team.ts';
import { isConfirmed, mine, needsKey } from './forms.ts';
import { accountNav, page, viewOf } from './layout.ts';
import { ago, html, link, modUrl, section, things, titled, userUrl, type Html, type Part } from './parts.ts';

export const team = new Hono<App>();
const ANYBODY = ['owner', 'maintainer', 'contributor'];
const signIn = (c: Ctx) => c.redirect(`/sign-in?next=${encodeURIComponent(c.req.path)}`);
const person = (u: { handle: string; name: string }): Html => link(userUrl(u.handle), u.name);
/** The username too, where the name is another. */
const said = (u: { handle: string; name: string }, text: string): string => (u.name.toLowerCase() === u.handle.toLowerCase() ? text : `${u.handle}. ${text}`);
/** One thing to do with one person. */
const act = (to: string, label: string, user: number, more: Part = ''): Html => html`<form method="post" action="${to}"><input type="hidden" name="user" value="${user}">${more}<button class="link">${label}</button></form>`;
const pick = (name: string, l: readonly (readonly [string, string, string])[]): Html => html`<div class="ticks" role="radiogroup" aria-label="Role">${l.map(([k, t, about]) => html`<label class="tick"><input type="radio" name="${name}" value="${k}" required><span>${t}<em>${about}</em></span></label>`)}</div>`;
const userField = html`<input name="username" required maxlength="100" autocomplete="off" autocapitalize="none" spellcheck="false" aria-label="Username" placeholder="Username">`;
const TOLD: Record<string, string> = { invited: 'Invited. Email sent.', failed: 'Saved. The email could not be sent. The question is on their page “My mods”.' };
/** The mod's name, leading back to where this person came from. */
const crumb = (p: Project): Html => html`<p class="crumb">${link(p.role === 'contributor' ? modUrl(p) : `/account/mods/${p.slug}`, p.name)}</p>`;

team.get('/account/mods/:slug/team', async (c) => {
  if (!c.get('me')) return signIn(c);
  const p = await mine(c, ANYBODY), here = `/account/mods/${p.slug}/team`; if (p.status === 'draft') return c.redirect(`/account/mods/${p.slug}/finish`);
  const { db } = c.get('s'), [v, all] = await Promise.all([viewOf(c), membersOf(db, p.id)]), on = all.filter((m) => m.accepted_at), asked = all.filter((m) => !m.accepted_at && !m.closed), owner = p.role === 'owner', may = owner && isConfirmed(c), locked = p.status === 'locked', told = TOLD[c.req.query('told') ?? ''];
  const setRole = (m: { user_id: number }, role: Role, label: string) => act(`${here}/role`, label, m.user_id, html`<input type="hidden" name="role" value="${role}">`);
  return page(c, { v, title: `Team of ${p.name}`, index: false, side: accountNav(c, v), main: html`${crumb(p)}${titled('Team', owner && !may && html`<a class="btn go" href="${needsKey(c)}">Edit</a>`)}${told && html`<p class="intro"><span class="hl">${told}</span></p>`}
${section('Members', things([{ title: person({ handle: p.handle, name: p.author }), note: said({ handle: p.handle, name: p.author }, 'Owner') }, ...on.map((m) => ({ title: m.closed ? m.name : person(m), note: said(m, `${roleName(m.role)}${m.closed ? '. Account closed.' : m.asked ? `. Asked to be maintainer ${ago(m.asked_at).toLowerCase()}.` : owner && m.declined_at ? `. Declined to be maintainer. Can be asked again on ${againOn(m.declined_at)}.` : ''}`), action: may && html`<div class="yesno">${m.asked ? setRole(m, 'contributor', 'Cancel') : m.role === 'maintainer' ? setRole(m, 'contributor', 'Make contributor') : !m.closed && !m.declined_at && !locked && setRole(m, 'maintainer', 'Make maintainer')}${act(`${here}/remove`, 'Remove', m.user_id)}</div>` }))]))}
${owner && asked.length > 0 && section('Invitations', things(asked.map((m) => ({ title: person(m), note: said(m, m.declined_at ? `Declined ${ago(m.declined_at).toLowerCase()}. Can be invited again on ${againOn(m.declined_at)}.` : `${roleName(m.role)}. Invited ${ago(m.asked_at).toLowerCase()}.`), action: may && !m.declined_at && act(`${here}/remove`, 'Cancel', m.user_id) }))))}
${may && section('Invite', locked ? html`<p>Locked by a moderator. Nobody can be invited.</p>` : html`<form class="decide" method="post" action="${here}/invite">${userField}${pick('role', ROLES)}<p class="act"><button class="btn go">Invite</button></p></form>`)}
${!owner && section('Leave', html`<form method="post" action="${here}/leave"><button class="btn">Leave team</button></form>`)}` });
});
/** What the owner does here needs their passkey, as publishing does. */
async function asOwner(c: Ctx): Promise<{ p: Project; me: ReturnType<typeof confirmed>; f: FormData; user: number; back: (told?: string) => Response }> {
  const me = confirmed(c, PUBLISHING), f = await c.req.formData(), p = await mine(c, ['owner']), user = Number(f.get('user')); await limit(c, 'team', 200, 3600);
  return { p, me, f, user: Number.isSafeInteger(user) ? user : 0, back: (told) => c.redirect(`/account/mods/${p.slug}/team${told ? `?told=${told}` : ''}`, 303) };
}
/** Each of these sends an email to somebody who did not ask for one. */
const limits = (c: Ctx, p: Project, user: number) => async (): Promise<void> => {
  await limit(c, 'ask', 60, 86400); await limit(c, 'ask-again', 6, 7 * 86400, `${p.id}:${user}`); await limit(c, 'ask-one', 10, 86400, `${c.get('me')!.user_id}:${user}`); await limit(c, 'asked', 40, 86400, user);
};
team.post('/account/mods/:slug/team/invite', async (c) => { const { p, me, f, back } = await asOwner(c), s = c.get('s'), role = readRole(f.get('role')), u = await personNamed(s.db, String(f.get('username') ?? '')); return back(await invite(s, me, p.id, u, role, limits(c, p, u.user_id)) === 'sent' ? 'invited' : 'failed'); });
team.post('/account/mods/:slug/team/role', async (c) => { const { p, me, f, user, back } = await asOwner(c), role = readRole(f.get('role')), sent = await setMember(c.get('s'), me, p.id, user, role, limits(c, p, user)); return back(role === 'contributor' ? '' : sent === 'sent' ? 'invited' : 'failed'); });
team.post('/account/mods/:slug/team/remove', async (c) => { const { p, me, user, back } = await asOwner(c); await removeMember(c.get('s'), me, p.id, user); return back(); });
team.post('/account/mods/:slug/team/leave', async (c) => { const me = signedIn(c), p = await mine(c, ANYBODY); await leave(c.get('s'), me, p.id); return c.redirect('/account/mods', 303); });

// ---- being asked. The questions are on the page "My mods".
export const askedPart = (l: Asked[]): Part => l.length > 0 && section('Invitations', things(l.map((x) => ({
  title: x.seen ? link(modUrl(x), x.name) : x.name,
  note: html`From ${link(userUrl(x.from_handle), x.from)}, ${ago(x.asked_at).toLowerCase()}.<br>${roleName(x.role)}. ${ROLES.find(([k]) => k === x.role)![2]}`,
  action: html`<form class="yesno" method="post" action="/account/invitations"><input type="hidden" name="mod" value="${x.id}"><input type="hidden" name="as" value="${x.role}"><button class="btn go" name="answer" value="yes">Accept</button><button class="btn" name="answer" value="no">Decline</button></form>` }))));
team.post('/account/invitations', async (c) => {
  const me = signedIn(c), s = c.get('s'), f = await c.req.formData(), id = Number(f.get('mod')), yes = f.get('answer') === 'yes'; if (!Number.isSafeInteger(id) || (!yes && f.get('answer') !== 'no')) throw new Refused('Accept or decline.'); await limit(c, 'answer', 60, 3600);
  const slug = async () => (await s.db.one('select slug::text from projects where project_id = $1', [id]))?.slug as string;
  const role = await answerInvitation(s, me, id, yes, readRole(f.get('as'))); return c.redirect(role === 'maintainer' ? `/account/mods/${await slug()}` : role ? `/mods/${await slug()}` : '/account/mods', 303);
});
