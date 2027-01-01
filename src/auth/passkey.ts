import { generateAuthenticationOptions, generateRegistrationOptions, verifyAuthenticationResponse, verifyRegistrationResponse } from '@simplewebauthn/server';
import { Refused } from '../http.ts';
import { fromBase64url, toBase64url, utf8 } from '../lib/bytes.ts';
import type { Services } from '../services.ts';
import type { Me } from './session.ts';

const host = (s: Services) => new URL(s.config.origin).hostname;
const keep = (s: Services, challenge: string, purpose: string, user: number | null) => s.db.one("insert into passkey_challenges (challenge, user_id, purpose, expires_at) values ($1, $2, $3, now() + interval '5 minutes')", [challenge, user, purpose]);
const use = async (s: Services, challenge: string, purpose: string, user: number | null) => !!await s.db.one('delete from passkey_challenges where challenge = $1 and purpose = $2 and user_id is not distinct from $3::bigint and expires_at > now() returning 1', [challenge, purpose, user]);

export async function offerRegistration(s: Services, me: Me) {
  const had = await s.db.all('select credential_id, transports from passkeys where user_id = $1', [me.user_id]);
  const o = await generateRegistrationOptions({
    rpName: 'vsmods', rpID: host(s), userName: me.handle, userDisplayName: me.display_name, userID: utf8(`vsmods:${me.user_id}`), attestationType: 'none',
    excludeCredentials: had.map((x) => ({ id: toBase64url(x.credential_id), transports: x.transports })), authenticatorSelection: { residentKey: 'required', userVerification: 'required' },
  });
  await keep(s, o.challenge, 'register', me.user_id);
  return o;
}
export async function register(s: Services, me: Me, answer: any, label: string): Promise<void> {
  const v = await verifyRegistrationResponse({ response: answer, expectedChallenge: (x) => use(s, x, 'register', me.user_id), expectedOrigin: s.config.origin, expectedRPID: host(s), requireUserVerification: true }).catch(() => null);
  if (!v?.verified) throw new Refused('The passkey was not accepted. Try again.');
  const k = v.registrationInfo.credential;
  await s.db.one('insert into passkeys (credential_id, user_id, public_key, sign_count, label, transports) values ($1, $2, $3, $4, $5, $6)', [fromBase64url(k.id), me.user_id, k.publicKey, k.counter, label.slice(0, 60), k.transports ?? []]);
}

export async function offerSignIn(s: Services) {
  const o = await generateAuthenticationOptions({ rpID: host(s), userVerification: 'required' });
  await keep(s, o.challenge, 'sign_in', null);
  return o;
}
/** Whose passkey this is. */
export async function signInWith(s: Services, answer: any): Promise<number> {
  const id = typeof answer?.id === 'string' && /^[\w-]{1,1400}$/.test(answer.id) ? answer.id : '', k = id && await s.db.one('select p.*, u.deleted_at from passkeys p join users u using (user_id) where credential_id = $1', [fromBase64url(id)]);
  if (!k) throw new Refused('This passkey is not on any account.', 401);
  const v = await verifyAuthenticationResponse({
    response: answer, expectedChallenge: (x) => use(s, x, 'sign_in', null), expectedOrigin: s.config.origin, expectedRPID: host(s), requireUserVerification: true,
    credential: { id, publicKey: new Uint8Array(k.public_key), counter: Number(k.sign_count), transports: k.transports },
  }).catch(() => null);
  if (!v?.verified) throw new Refused('The passkey was not accepted. Try again.', 401); if (k.deleted_at) throw new Refused('This account was closed by a moderator. The reason was sent by email.', 403);
  await s.db.one('update passkeys set sign_count = $2, last_used_at = now() where credential_id = $1', [k.credential_id, v.authenticationInfo.newCounter]);
  return Number(k.user_id);
}
