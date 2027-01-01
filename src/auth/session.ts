import { newSecret, sha256 } from '../lib/bytes.ts';
import { unreadCount } from '../notify.ts';
import { KEEP } from '../policy.ts';
import type { Access, Built } from './access.ts';
import { prefsFrom, type Prefs } from '../prefs.ts';
import type { Services } from '../services.ts';

export interface Me {
  user_id: number; handle: string; display_name: string; avatar: string; role: 'user' | 'moderator' | 'admin';
  email: string | null; session_id: number; strong_until: Date | null;
  /** Notifications and invitations. */ unread: number;
  /** How they are here, for the log. Missing: in a browser. */ via?: string;
  /** With a token: what it may do. */ access?: Access; built?: Built;
}

/** For the log: in a browser, or with which token. */
export const via = (me: { via?: string }): string => me.via ?? 'session';

export interface Reader { me: Me; prefs: Prefs; following: Set<number>; /** Followed without being told of new versions. */ muted: Set<number> }
/** Who this is, what they want to see and which mods they follow: every page needs all of it, so it is one question. */
export async function findReader(s: Services, token: string): Promise<Reader | null> {
  const r = await s.db.one(`select u.user_id, u.handle::text, u.display_name, u.avatar, u.role::text, u.email::text, x.session_id, x.strong_until, p.user_id is not null as chosen, p.hide_mask, p.warn_mask, p.game_line, p.hide_obsolete, p.list_view, p.body_layout, p.theme,
      array(select t.name from user_blocks b join tags t on t.tag_id = b.ref_id where b.user_id = u.user_id and b.kind = 'tag') as tags, array(select ref_id from user_blocks b where b.user_id = u.user_id and b.kind = 'author') as authors,
      array(select ref_id from user_blocks b where b.user_id = u.user_id and b.kind = 'commenter') as commenters, array(select project_id from follows f where f.user_id = u.user_id) as following, array(select project_id from follows f where f.user_id = u.user_id and not f.notify) as muted, ${unreadCount('u.user_id')} as unread
    from sessions x join users u using (user_id) left join user_preferences p using (user_id) where x.token_hash = $1 and x.expires_at > now() and u.deleted_at is null`, [await sha256(token)]);
  if (!r) return null;
  const { user_id, handle, display_name, avatar, role, email, session_id, strong_until, unread } = r;
  return { me: { user_id, handle, display_name, avatar, role, email, session_id, strong_until, unread }, prefs: prefsFrom(r), following: new Set(r.following.map(Number)), muted: new Set(r.muted.map(Number)) };
}

export async function startSession(s: Services, user: number, agent: string, strong: boolean): Promise<{ token: string; maxAge: number }> {
  const { secret, hash } = await newSecret();
  await s.db.one(`insert into sessions (token_hash, user_id, label, expires_at, strong_until) values ($1, $2, $3, now() + make_interval(days => ${KEEP.session}), case when $4 then now() + interval '10 minutes' end)`, [hash, user, deviceName(agent), strong]);
  await s.db.one('update users set signed_in_at = now(), idle_warned_at = null where user_id = $1', [user]);
  return { token: secret, maxAge: KEEP.session * 86400 };
}

export const confirmSession = (s: Services, session: number) => s.db.one('update sessions set strong_until = now() + interval \'10 minutes\' where session_id = $1', [session]);
/** Security changes and deletions ask again after ten minutes. Publishing asks after an hour: its forms take a while to fill in. */
export const isStrong = (me: Me | null, minutes = 10): boolean => !!me?.strong_until && me.strong_until.getTime() > Date.now() - (minutes - 10) * 60_000;
/** Somebody with no passkey or app has nothing to confirm with. For them, signing in within the last ten minutes counts: it took a link sent to their email. */
export async function isFresh(s: Services, me: Me): Promise<boolean> {
  if (me.strong_until && me.strong_until > new Date()) return true;
  return !!await s.db.one(`select 1 from sessions x where x.session_id = $1 and x.created_at > now() - interval '10 minutes' and not exists (select 1 from passkeys p where p.user_id = x.user_id)
    and not exists (select 1 from totp_factors t where t.user_id = x.user_id and t.confirmed_at is not null)`, [me.session_id]);
}
export const endSession = (s: Services, user: number, session: number) => s.db.one('delete from sessions where user_id = $1 and session_id = $2', [user, session]);

export function deviceName(agent: string): string {
  const browser = /Edg\//.test(agent) ? 'Edge' : /OPR\//.test(agent) ? 'Opera' : /Firefox\//.test(agent) ? 'Firefox' : /Chrome\//.test(agent) ? 'Chrome' : /Safari\//.test(agent) ? 'Safari' : 'Unknown browser';
  const system = /Android/.test(agent) ? 'Android' : /iPhone|iPad/.test(agent) ? 'iOS' : /Windows/.test(agent) ? 'Windows' : /Mac OS/.test(agent) ? 'macOS' : /Linux/.test(agent) ? 'Linux' : '';
  return system ? `${browser} on ${system}` : browser;
}
