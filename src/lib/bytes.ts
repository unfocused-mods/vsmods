export const utf8 = (s: string): Uint8Array<ArrayBuffer> => new TextEncoder().encode(s);
export const hex = (b: Uint8Array): string => Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');
export const toBase64url = (b: Uint8Array): string => btoa(String.fromCharCode(...b)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
export const fromBase64url = (s: string): Uint8Array<ArrayBuffer> => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0));
export const random = (n: number): Uint8Array<ArrayBuffer> => crypto.getRandomValues(new Uint8Array(n));
export const sha256 = async (b: Uint8Array | string): Promise<Uint8Array<ArrayBuffer>> => new Uint8Array(await crypto.subtle.digest('SHA-256', (typeof b === 'string' ? utf8(b) : b) as BufferSource));
/** A secret to hand out, and the hash of it to keep. */
export async function newSecret(prefix = ''): Promise<{ secret: string; hash: Uint8Array }> {
  const secret = prefix + toBase64url(random(32));
  return { secret, hash: await sha256(secret) };
}
