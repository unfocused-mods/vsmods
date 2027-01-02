// What a program may do for somebody: with a token they made, as an app they connected, or as the CI of a repository they trust. One check for all three.
import { limit, PROGRAM, type Ctx } from '../http.ts';
import { newSecret, sha256 } from '../lib/bytes.ts';
import { Refused } from '../lib/refused.ts';
import { plainLine } from '../lib/tell.ts';
import type { Db, Services } from '../services.ts';
import type { Me } from './session.ts';

export const SCOPES = [
  ['account:read', 'Read account', 'Your mods, also private ones. Mods you follow. Notifications. Not your email address.'],
  ['mods:write', 'Edit mods', 'Create mods. Change details, descriptions and images.'],
  ['versions:write', 'Publish versions', 'Publish, edit and retract versions.'],
  ['comments:write', 'Comment', 'Write comments. Edit and delete yours. Remove comments on your mods.'],
  ['follows:write', 'Follow mods', 'Follow and unfollow mods. Mark notifications as read.'],
] as const;
export type Scope = (typeof SCOPES)[number][0];
export const ALL: Scope[] = SCOPES.map(([k]) => k);
export const scopeName = (k: string): string => SCOPES.find(([x]) => x === k)?.[1] ?? k;
/** Unknown ones are left out: an app may ask for more than there is. */
export const readScopes = (l: readonly unknown[]): Scope[] => ALL.filter((k) => l.includes(k));

/** Where a version was built. Shown on its page when the repository is public. */
export interface Built { repository: string; commit: string; ref: string; workflow: string; run: string; public: boolean }
export interface Access { token: number; kind: 'personal' | 'oauth' | 'ci'; scopes: Scope[]; /** The one mod it may change. Null: all of theirs. */ project: number | null; expires_at: Date }

/** No token, one that does not work, or one that may not do this. The answer says so in a header that programs read. */
export class NoAccess extends Refused {
  readonly error: '' | 'invalid_token' | 'insufficient_scope'; readonly scope: string;
  constructor(message: string, error: NoAccess['error'] = '', scope: string = ALL.join(' ')) { super(message, error === 'insufficient_scope' ? 403 : 401); this.error = error; this.scope = scope; }
}
/** `at`: the address that the token is for, "/mcp" or nothing. */
export const challenge = (s: Services, e: NoAccess, at = ''): string => `Bearer ${[e.error && `error="${e.error}"`, e.error && `error_description="${e.message.replace(/["\\]/g, '')}"`, e.scope && `scope="${e.scope}"`, `resource_metadata="${s.config.origin}/.well-known/oauth-protected-resource${at}"`].filter(Boolean).join(', ')}`;

const PREFIX = { personal: 'vsmods_pat_', oauth: 'vsmods_oat_', ci: 'vsmods_ci_' } as const, SHAPE = /^vsmods_(pat|oat|ci)_[\w-]{43}$/;
export async function addToken(t: Db, o: { kind: Access['kind']; user: number; project: number | null; label: string; scopes: Scope[]; seconds: number; grant?: number; publisher?: number; resource?: string; built?: Built }): Promise<{ id: number; secret: string }> {
  const { secret, hash } = await newSecret(PREFIX[o.kind]);
  const r = await t.one('insert into api_tokens (user_id, project_id, label, token_hash, scopes, expires_at, kind, grant_id, publisher_id, resource, built) values ($1, $2, $3, $4, $5, now() + make_interval(secs => $6::int), $7, $8, $9, $10, $11::text::jsonb) returning token_id as id',
    [o.user, o.project, o.label, hash, o.scopes, o.seconds, o.kind, o.grant ?? null, o.publisher ?? null, o.resource ?? '', o.built ? JSON.stringify(o.built) : null]);
  return { id: Number(r!.id), secret };
}

/** Whose token came with the request, if one did. It never carries the powers of a moderator, and never counts as a confirmation with a passkey.
 *  `at`: the address asked. A token that an app got for another one does not work here. */
export async function bearer(c: Ctx, at: string): Promise<Me | null> {
  const h = c.req.header('authorization'); if (!h || !/^Bearer\b/i.test(h)) return null;  // another kind is not a token of ours, and not a wrong one
  const s = c.get('s'), given = h.slice(6).trim();
  const r = SHAPE.test(given) && await s.db.one(`select t.token_id, t.kind, t.scopes, t.project_id, t.resource, t.built, t.expires_at, t.grant_id, coalesce(t.last_used_at, 'epoch') < now() - interval '5 minutes' as stale, u.user_id, u.handle::text, u.display_name, u.avatar
    from api_tokens t join users u using (user_id) where t.token_hash = $1 and t.expires_at > now() and u.deleted_at is null`, [await sha256(given)]);
  if (!r) throw new NoAccess(GONE, 'invalid_token');
  if (r.resource && r.resource !== at) throw new NoAccess('The token is for another address', 'invalid_token');
  if (r.stale) { await s.db.one('update api_tokens set last_used_at = now() where token_id = $1', [r.token_id]); if (r.grant_id) await s.db.one('update oauth_grants set used_at = now() where grant_id = $1', [r.grant_id]); }
  return {
    user_id: r.user_id, handle: r.handle, display_name: r.display_name, avatar: r.avatar, role: 'user', email: null, session_id: 0, strong_until: null, unread: 0, via: r.kind === 'ci' ? `oidc:${r.built.repository}` : r.grant_id ? `app:${r.grant_id}` : `token:${r.token_id}`,
    access: { token: Number(r.token_id), kind: r.kind, scopes: readScopes(r.scopes), project: r.project_id === null ? null : Number(r.project_id), expires_at: r.expires_at }, ...(r.built ? { built: r.built } : {}),
  };
}
/** The same, and counts the request: for the account whose token it has, or for the address where it has none. Many people can share one address, above all those who use the same assistant. */
export async function asked(c: Ctx, at: string, what: keyof typeof PROGRAM): Promise<void> {
  const token = /^Bearer\b/i.test(c.req.header('authorization') ?? ''), most = PROGRAM[what]; await limit(c, token ? `${what}-token` : what, token ? most * 10 : most, 60);
  c.set('me', await bearer(c, at)); if (token) await limit(c, what, most, 60);
}
const GONE = 'The token is wrong, has expired or was removed';
/** At the start of whatever changes something: the token was looked at when the request began, and can have been removed while its body was on the way. Held until the change is done. */
export async function stillWorks(t: Db, me: { access?: Access }): Promise<void> { if (me.access && !await t.one('select 1 from api_tokens where token_id = $1 and expires_at > now() for key share', [me.access.token])) throw new NoAccess(GONE, 'invalid_token'); }
/** The same for something that belongs to no mod yet: the account is open, and stays open until this is done. */
export async function stillThere(t: Db, me: { user_id: number; access?: Access }): Promise<void> { if (!await t.one('select 1 from users where user_id = $1 and deleted_at is null for key share', [me.user_id])) throw new Refused('This account is closed.', 403); await stillWorks(t, me); }
/** A token for one mod writes nothing about another. */
export const onlyThere = (me: { access?: Access }, project: number): void => { if (me.access && me.access.project !== null && me.access.project !== Number(project)) throw new Refused('The token is for another mod.', 403); };
/** Somebody whose token allows this. */
export function allowed(me: Me | null, ...scopes: Scope[]): Me {
  if (!me?.access) throw new NoAccess('This needs a token', '', scopes.join(' '));
  const missing = scopes.find((x) => !me.access!.scopes.includes(x)); if (missing) throw new NoAccess(`The token does not have the permission ${missing}`, 'insufficient_scope', [...new Set([...me.access.scopes, ...scopes])].join(' '));
  return me;
}
/** Who reads a mod. Its team sees more of it, but a token shows that only where it was let in. */
export const readerOf = (me: Me | null, project?: number): Me | null => (me?.access && me.access.scopes.some((x) => x === 'account:read' || x === 'mods:write' || x === 'versions:write') && (me.access.project === null || project === undefined || me.access.project === project) ? me : null);

// ---- tokens that people make themselves
export const LASTS = [[7, '7 days'], [30, '30 days'], [90, '90 days'], [365, '1 year']] as const;
const MOST = 50;
export interface Kept { id: number; label: string; scopes: Scope[]; mod: string | null; created_at: Date; expires_at: Date; last_used_at: Date | null; over: boolean }
export const tokensOf = (db: Db, user: number): Promise<Kept[]> => db.all<Kept>("select t.token_id as id, t.label, t.scopes, p.name as mod, t.created_at, t.expires_at, t.last_used_at, t.expires_at < now() as over from api_tokens t left join projects p using (project_id) where t.user_id = $1 and t.kind = 'personal' order by t.created_at desc, t.token_id desc", [user]);
export interface App { id: number; name: string; host: string; scopes: Scope[]; mod: string | null; created_at: Date; used_at: Date | null }
/** Those that can still do something. */
const ALIVE = "(exists (select 1 from oauth_secrets x where x.grant_id = g.grant_id and x.used_at is null and x.expires_at > now()) or exists (select 1 from api_tokens t where t.grant_id = g.grant_id and t.expires_at > now()))";
export const appsOf = (db: Db, user: number): Promise<App[]> => db.all<App>(`select g.grant_id as id, g.client_name as name, g.client_host as host, g.scopes, p.name as mod, g.created_at, g.used_at from oauth_grants g left join projects p using (project_id) where g.user_id = $1 and ${ALIVE} order by g.created_at desc, g.grant_id desc`, [user]);

/** The mods that a token can be limited to. */
export const changeable = (db: Db, user: number): Promise<{ id: number; name: string }[]> => db.all("select p.project_id as id, p.name from projects p where p.status <> 'draft' and (p.owner_id = $1 or exists (select 1 from project_members m where m.project_id = p.project_id and m.user_id = $1 and m.role = 'maintainer' and m.accepted_at is not null)) order by lower(p.name), p.project_id", [user]);
/** From the two forms that ask for it: what it may do, and to which mod. */
export async function readAccess(db: Db, me: Me, f: FormData, asked: readonly Scope[] = ALL): Promise<{ scopes: Scope[]; project: number | null }> {
  const scopes = readScopes(f.getAll('scope')).filter((x) => asked.includes(x)), mod = String(f.get('mod') ?? ''); if (!scopes.length) throw new Refused('Permissions has no answer.');
  const project = mod ? (await changeable(db, me.user_id)).find((x) => String(x.id) === mod)?.id : null; if (project === undefined) throw new Refused('This is not your mod.', 403);
  return { scopes, project };
}
export async function newToken(s: Services, me: Me, f: FormData): Promise<{ secret: string; label: string }> {
  const label = plainLine(String(f.get('label') ?? '')).slice(0, 60), days = LASTS.find(([d]) => String(d) === f.get('days'))?.[0], { scopes, project } = await readAccess(s.db, me, f);
  if (!label) throw new Refused('Name is missing.'); if (!days) throw new Refused('Expires has no answer.');
  return s.db.tx(async (t) => {
    if (!await t.one('select 1 from users where user_id = $1 and deleted_at is null for update', [me.user_id])) throw new Refused('This account is closed.', 403);
    if ((await t.one("select count(*)::int as n from api_tokens where user_id = $1 and kind = 'personal'", [me.user_id]))!.n >= MOST) throw new Refused(`${MOST} tokens at most.`, 409);
    const { id, secret } = await addToken(t, { kind: 'personal', user: me.user_id, project, label, scopes, seconds: days * 86400 });
    await t.one("insert into audit_log (actor_id, via, action, subject, subject_id, detail) values ($1, 'session', 'token.add', 'user', $1, $2::text::jsonb)", [me.user_id, JSON.stringify({ token: id, label, scopes, project, days })]); return { secret, label };
  });
}
export async function removeToken(db: Db, me: Me, id: number): Promise<void> {
  const r = await db.one("delete from api_tokens where user_id = $1 and token_id = $2 and kind = 'personal' returning label", [me.user_id, id]); if (!r) throw new Refused('Token not found.', 404);
  await db.one("insert into audit_log (actor_id, via, action, subject, subject_id, detail) values ($1, 'session', 'token.remove', 'user', $1, $2::text::jsonb)", [me.user_id, JSON.stringify({ token: id, label: r.label })]);
}
export async function removeApp(db: Db, me: Me, id: number): Promise<void> {
  const r = await db.one('delete from oauth_grants where user_id = $1 and grant_id = $2 returning client_name', [me.user_id, id]); if (!r) throw new Refused('App not found.', 404);
  await db.one("insert into audit_log (actor_id, via, action, subject, subject_id, detail) values ($1, 'session', 'app.remove', 'user', $1, $2::text::jsonb)", [me.user_id, JSON.stringify({ app: id, name: r.client_name })]);
}
/** Every hour. An expired token of one's own stays in the list for a month, so that it can be seen why something stopped working. */
export async function forgetAccess(db: Db): Promise<void> {
  await db.one("delete from api_tokens where expires_at < now() - case when kind = 'personal' then interval '30 days' else interval '0' end");
  await db.one('delete from oauth_secrets where expires_at < now()'); await db.one("update oauth_secrets set answer = null where answer is not null and used_at < now() - interval '1 minute'");
  await db.one(`delete from oauth_grants g where g.created_at < now() - interval '1 hour' and not ${ALIVE}`);
}
