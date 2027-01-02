// A cache in this process. Oldest out first.
import type { Cache } from '../services.ts';

export function memoryCache(max = 20_000): Cache {
  // What the official site said is kept apart: anybody can ask for a lot of it, and that must not push out a count.
  const kept = new Map<string, { value: unknown; until: number }>(), said: typeof kept = new Map(), of = (key: string) => (key.startsWith('official:') ? said : kept);
  const read = (key: string) => { const hit = of(key).get(key); if (hit && hit.until <= Date.now()) { of(key).delete(key); return undefined; } return hit; };
  const write = (key: string, value: unknown, seconds: number) => { const m = of(key); m.delete(key); m.set(key, { value, until: Date.now() + seconds * 1000 }); if (m.size > max) m.delete(m.keys().next().value!); };
  return {
    async get<T>(key: string) { return read(key)?.value as T | undefined; },
    async put(key, value, seconds) { write(key, value, seconds); },
    async all<T>(keys: string[]) { return new Map(keys.flatMap((k) => { const hit = read(k); return hit ? [[k, hit.value as T] as const] : []; })); },
    async putAll(rows, seconds) { for (const [k, v] of rows) write(k, v, seconds); },
    async add(key, seconds, by = 1) { const hit = read(key); if (hit) return hit.value = (hit.value as number) + by; write(key, by, seconds); return by; },
    async left(key) { return Math.max(Math.ceil(((read(key)?.until ?? 0) - Date.now()) / 1000), 0); },
  };
}
