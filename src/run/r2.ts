// Files in a Cloudflare R2 bucket.
import { Refused } from '../http.ts';
import { TooLarge, type Files } from '../services.ts';

interface Stored { size: number; body: ReadableStream<Uint8Array>; arrayBuffer(): Promise<ArrayBuffer> }
export interface Bucket {
  get(key: string, o?: { range: { offset: number; length: number } }): Promise<Stored | null>;
  put(key: string, body: ReadableStream | Uint8Array): Promise<unknown>;
  delete(keys: string[]): Promise<void>;
}
declare const FixedLengthStream: new (n: number) => TransformStream<Uint8Array, Uint8Array>;
type Digest = WritableStream<Uint8Array> & { digest: Promise<ArrayBuffer> };

export function bucketFiles(bucket: Bucket): Files {
  return {
    async put(key, body, max, size) {
      if (body instanceof Uint8Array) {
        if (body.length > max) throw new TooLarge();
        await bucket.put(key, body);
        return { size: body.length, sha256: new Uint8Array(await crypto.subtle.digest('SHA-256', body as BufferSource)) };
      }
      // R2 has to know the length before it takes a stream, and the browser always sends it.
      if (!size) throw new Refused('Content-Length is missing.');
      if (size > max) throw new TooLarge();
      // One stream cannot be piped into another here, so each piece is handed to both. More or fewer bytes than were promised is an error, and R2 keeps nothing.
      const digest = new (crypto as unknown as { DigestStream: new (name: string) => Digest }).DigestStream('SHA-256'), fixed = new FixedLengthStream(size), hash = digest.getWriter(), out = fixed.writable.getWriter();
      const pump = async () => {
        try { for await (const part of body as unknown as AsyncIterable<Uint8Array>) await Promise.all([hash.write(part), out.write(part)]); await Promise.all([hash.close(), out.close()]); } catch (e) { await Promise.allSettled([hash.abort(e), out.abort(e)]); throw e; }
      };
      await Promise.all([bucket.put(key, fixed.readable), pump()]);
      return { size, sha256: new Uint8Array(await digest.digest) };
    },
    async read(key, start, length) {
      const got = await bucket.get(key, { range: { offset: start, length } });
      if (!got) throw new Error(`no such file: ${key}`);
      return new Uint8Array(await got.arrayBuffer());
    },
    async open(key) { const got = await bucket.get(key); return got && { size: got.size, body: got.body }; },
    async copy(from, to) { const got = await bucket.get(from); if (!got) throw new Error(`no such file: ${from}`); await bucket.put(to, got.body); },
    remove: (...keys) => bucket.delete(keys),
  };
}
