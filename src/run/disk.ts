// Files in a folder, for development and for a plain server.
import { createHash, randomUUID } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { copyFile, mkdir, open, rename, rm, stat } from 'node:fs/promises';
import path from 'node:path';
import { Readable } from 'node:stream';
import { TooLarge, type Files } from '../services.ts';

export function diskFiles(folder: string): Files {
  const root = path.resolve(folder);
  const at = (key: string) => {
    if (!/^[A-Za-z0-9][A-Za-z0-9._+/-]*$/.test(key) || key.includes('..')) throw new Error(`not a file key: ${key}`);
    return path.join(root, key);
  };
  return {
    async put(key, body, max) {
      const to = at(key), part = `${to}.${randomUUID()}.part`, hash = createHash('sha256');
      let size = 0;
      await mkdir(path.dirname(to), { recursive: true });
      const file = await open(part, 'wx');
      try {
        for await (const chunk of body instanceof Uint8Array ? [body] : body) {
          size += chunk.byteLength;
          if (size > max) throw new TooLarge();
          hash.update(chunk);
          await file.writeFile(chunk);
        }
        await file.close();
        await rename(part, to);
      } catch (e) {
        await file.close().catch(() => {});
        await rm(part, { force: true });
        throw e;
      }
      return { size, sha256: new Uint8Array(hash.digest()) };
    },
    async read(key, start, length) {
      const file = await open(at(key));
      try {
        const bytes = new Uint8Array(length);
        const { bytesRead } = await file.read(bytes, 0, length, start);
        return bytes.subarray(0, bytesRead);
      } finally { await file.close(); }
    },
    async open(key) {
      const info = await stat(at(key)).catch(() => null);
      if (!info?.isFile()) return null;
      return { size: info.size, body: Readable.toWeb(createReadStream(at(key))) as ReadableStream<Uint8Array> };
    },
    async copy(from, to) {
      await mkdir(path.dirname(at(to)), { recursive: true });
      await copyFile(at(from), at(to));
    },
    async remove(...keys) { for (const key of keys) await rm(at(key), { force: true }); },
  };
}
