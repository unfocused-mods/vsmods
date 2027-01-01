// Which usernames there are, and who has or had them.
import { Refused } from '../http.ts';
import type { Db } from '../services.ts';

const RESERVED = /^(admin|administrator|moderator|mod|mods|vsmods|anego|anegostudios|vintagestory|official|support|staff|system|root|api|null|undefined|deleted-.*)$/i;
export function readHandle(name: string): string {
  if (!/^[A-Za-z0-9_-]{2,32}$/.test(name)) throw new Refused('A username is 2 to 32 letters, digits, _ and -.');
  if (RESERVED.test(name)) throw new Refused('That username is not available.', 409); return name;
}
export const isEmail = (t: string): boolean => /^[^\s@<>"]+@[^\s@<>"]+\.[^\s@<>"]+$/.test(t);
/** Somebody has this username, or had it. Their own old ones are free to them. */
export const isTaken = async (db: Db, name: string, me = 0): Promise<boolean> => !!await db.one('select 1 from users where handle = $1 and user_id <> $2 union all select 1 from old_handles where handle = $1 and user_id <> $2', [name, me]);
/** The account that had this username, if its owner lets the old name lead there. */
export const nowNamed = async (db: Db, name: string): Promise<{ user_id: number; handle: string } | undefined> => db.one('select u.user_id, u.handle::text from old_handles o join users u using (user_id) where o.handle = $1 and o.leads and u.deleted_at is null', [name]);
