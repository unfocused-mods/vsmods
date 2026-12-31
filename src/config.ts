import { fromBase64url, sha256, toBase64url, utf8 } from './lib/bytes.ts';
import type { Config } from './services.ts';

export type Env = Record<string, string | undefined>;
const MB = 1024 * 1024;

export async function readConfig(env: Env): Promise<Config> {
  const need = (k: string) => { const v = env[k]; if (!v) throw new Error(`${k} is not set. See README.md.`); return v; };
  const origin = need('ORIGIN').replace(/\/$/, '');
  if (!/^https:\/\//.test(origin) && env.DEV !== '1') throw new Error('ORIGIN has to be https unless DEV=1.');
  // A test site that anybody could walk into is a mistake waiting to happen, so it does not start without a password.
  const test = env.TEST_SITE === '1' ? { password: await sha256(need('TEST_PASSWORD')) } : null;
  // The policies name whoever runs the site, so a live site does not start without them. A test site, and one on somebody's own machine, say "Not set".
  const stated = (k: string) => (env.DEV === '1' || test ? env[k]?.trim() || null : need(k).trim()), contact = stated('CONTACT_EMAIL');
  if (contact && !/^[^\s@<>"]+@[^\s@<>"]+\.[^\s@<>"]+$/.test(contact)) throw new Error('CONTACT_EMAIL is not an email address.');
  const jwk = JSON.parse(need('SIGNING_KEY')) as JsonWebKey, { d: _secret, key_ops: _ops, ...open } = jwk;
  return {
    origin,
    official: (env.OFFICIAL ?? 'https://mods.vintagestory.at').replace(/\/$/, ''),
    dev: env.DEV === '1',
    sample: env.SAMPLE === '1',
    test,
    operator: { name: stated('OPERATOR'), country: stated('OPERATOR_COUNTRY'), contact },
    sealKey: await crypto.subtle.importKey('raw', fromBase64url(need('SEAL_KEY')), 'AES-GCM', false, ['encrypt', 'decrypt']),
    addressKey: await crypto.subtle.importKey('raw', await sha256(utf8(`addresses:${need('SEAL_KEY')}`)), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']),
    signKey: {
      id: toBase64url(await sha256(jwk.x!)).slice(0, 12),
      secret: await crypto.subtle.importKey('jwk', { ...jwk, key_ops: ['sign'] }, 'Ed25519', false, ['sign']),
      public: await crypto.subtle.importKey('jwk', { ...open, key_ops: ['verify'] }, 'Ed25519', true, ['verify']),
    },
    maxFile: Number(env.MAX_FILE_MB ?? 100) * MB,
    maxImage: 5 * MB, maxAvatar: MB,
  };
}

export async function newKeys(): Promise<{ SEAL_KEY: string; SIGNING_KEY: string }> {
  const pair = await crypto.subtle.generateKey('Ed25519', true, ['sign', 'verify']) as CryptoKeyPair;
  return {
    SEAL_KEY: toBase64url(crypto.getRandomValues(new Uint8Array(32))),
    SIGNING_KEY: JSON.stringify(await crypto.subtle.exportKey('jwk', pair.privateKey)),
  };
}
