// Six-digit codes from an authenticator app (RFC 6238), and the recovery codes for when the phone is gone.
import { hex, random, sha256, utf8 } from '../lib/bytes.ts';
import type { Db, Services } from '../services.ts';

const LETTERS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
export function base32(b: Uint8Array): string { let bits = '', out = ''; for (const x of b) bits += x.toString(2).padStart(8, '0'); for (let i = 0; i < bits.length; i += 5) out += LETTERS[parseInt(bits.slice(i, i + 5).padEnd(5, '0'), 2)]; return out; }

export async function codeAt(secret: Uint8Array, step: number): Promise<string> {
  const key = await crypto.subtle.importKey('raw', secret as BufferSource, { name: 'HMAC', hash: 'SHA-1' }, false, ['sign']), n = new DataView(new ArrayBuffer(8));
  n.setBigUint64(0, BigInt(step));
  const h = new DataView(await crypto.subtle.sign('HMAC', key, n.buffer)), at = h.getUint8(19) & 15;
  return String((h.getUint32(at) & 0x7fffffff) % 1e6).padStart(6, '0');
}
export const stepNow = (): number => Math.floor(Date.now() / 30_000);

export async function seal(s: Services, plain: Uint8Array, about: string): Promise<Uint8Array> {
  const iv = random(12), body = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: utf8(about) }, s.config.sealKey, plain as BufferSource)), out = new Uint8Array(12 + body.length);
  out.set(iv); out.set(body, 12); return out;
}
export const unseal = async (s: Services, sealed: Uint8Array, about: string): Promise<Uint8Array> => new Uint8Array(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: sealed.slice(0, 12), additionalData: utf8(about) }, s.config.sealKey, sealed.slice(12)));

/** Starts setting up an app. Nothing changes until a code from it is given back. */
export async function newTotp(s: Services, user: number): Promise<string> {
  const secret = random(20);
  const r = await s.db.one('insert into totp_factors (user_id, secret_sealed) values ($1, $2) on conflict (user_id) do update set secret_sealed = excluded.secret_sealed, last_step = 0 where totp_factors.confirmed_at is null returning 1', [user, await seal(s, secret, `totp:${user}`)]);
  if (!r) throw new Error('two-factor is already on');
  return base32(secret);
}
export async function pendingTotp(s: Services, user: number): Promise<string | null> {
  const r = await s.db.one('select secret_sealed from totp_factors where user_id = $1 and confirmed_at is null', [user]);
  return r ? base32(await unseal(s, r.secret_sealed, `totp:${user}`)) : null;
}
/** A code counts once, and only within thirty seconds of its own time. */
export async function checkTotp(s: Services, user: number, code: string, confirming = false): Promise<boolean> {
  const r = await s.db.one('select secret_sealed, last_step from totp_factors where user_id = $1 and (confirmed_at is not null or $2)', [user, confirming]);
  if (!r || !/^\d{6}$/.test(code)) return false;
  const secret = await unseal(s, r.secret_sealed, `totp:${user}`), now = stepNow();
  for (const step of [now, now - 1, now + 1]) if (await codeAt(secret, step) === code) return !!await s.db.one('update totp_factors set last_step = $2, confirmed_at = coalesce(confirmed_at, now()) where user_id = $1 and last_step < $2 returning 1', [user, step]);
  return false;
}

const tidy = (code: string) => code.toUpperCase().replace(/[^A-Z2-7]/g, ''), hashOf = (user: number, code: string) => sha256(`recovery:${user}:${tidy(code)}`);
export async function newRecoveryCodes(db: Db, user: number): Promise<string[]> {
  const codes = Array.from({ length: 10 }, () => base32(random(10)).replace(/(.{4})(?=.)/g, '$1-')), hashes = await Promise.all(codes.map((x) => hashOf(user, x)));
  await db.tx(async (t) => { await t.one('delete from recovery_codes where user_id = $1', [user]); for (const h of hashes) await t.one('insert into recovery_codes (user_id, code_hash) values ($1, $2)', [user, h]); });
  return codes;
}
export const useRecoveryCode = async (db: Db, user: number, code: string): Promise<boolean> => tidy(code).length === 16 && !!await db.one('update recovery_codes set used_at = now() where user_id = $1 and code_hash = $2 and used_at is null returning 1', [user, await hashOf(user, code)]);
export const fingerprint = async (text: string): Promise<string> => hex(await sha256(text)).slice(0, 32);
