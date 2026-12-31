import { newSecret, sha256 } from '../lib/bytes.ts';
import type { Services } from '../services.ts';

export interface Me {
  user_id: number; handle: string; display_name: string; avatar: string; role: 'user' | 'moderator' | 'admin';
  email: string | null; session_id: number; strong_until: Date | null;
}
const DAYS = 60;

export async function findSession(s: Services, token: string): Promise<Me | null> {
  return await s.db.one<Me>(`select u.user_id, u.handle::text, u.display_name, u.avatar, u.role::text, u.email::text, x.session_id, x.strong_until
    from sessions x join users u using (user_id) where x.token_hash = $1 and x.expires_at > now() and u.deleted_at is null`, [await sha256(token)]) ?? null;
}

export async function startSession(s: Services, user: number, agent: string, strong: boolean): Promise<{ token: string; maxAge: number }> {
  const { secret, hash } = await newSecret();
  await s.db.one(`insert into sessions (token_hash, user_id, label, expires_at, strong_until) values ($1, $2, $3, now() + make_interval(days => ${DAYS}), case when $4 then now() + interval '10 minutes' end)`, [hash, user, deviceName(agent), strong]);
  return { token: secret, maxAge: DAYS * 86400 };
}

export const confirmSession = (s: Services, session: number) => s.db.one('update sessions set strong_until = now() + interval \'10 minutes\' where session_id = $1', [session]);
export const endSession = (s: Services, user: number, session: number) => s.db.one('delete from sessions where user_id = $1 and session_id = $2', [user, session]);

export function deviceName(agent: string): string {
  const browser = /Edg\//.test(agent) ? 'Edge' : /OPR\//.test(agent) ? 'Opera' : /Firefox\//.test(agent) ? 'Firefox' : /Chrome\//.test(agent) ? 'Chrome' : /Safari\//.test(agent) ? 'Safari' : 'Unknown browser';
  const system = /Android/.test(agent) ? 'Android' : /iPhone|iPad/.test(agent) ? 'iOS' : /Windows/.test(agent) ? 'Windows' : /Mac OS/.test(agent) ? 'macOS' : /Linux/.test(agent) ? 'Linux' : '';
  return system ? `${browser} on ${system}` : browser;
}
