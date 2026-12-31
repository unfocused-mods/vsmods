// A cache in this process. Oldest out first.
import type { Cache } from '../services.ts';

export function memoryCache(max = 20_000): Cache {
  const kept = new Map<string, { value: unknown; until: number }>();
  return {
    async get<T>(key: string) {
      const hit = kept.get(key);
      if (!hit) return undefined;
      if (hit.until < Date.now()) { kept.delete(key); return undefined; }
      return hit.value as T;
    },
    async add(key, seconds) {
      const hit = kept.get(key), now = Date.now(), n = hit && hit.until > now ? (hit.value as number) + 1 : 1;
      if (hit && n > 1) hit.value = n; else { kept.set(key, { value: n, until: now + seconds * 1000 }); if (kept.size > max) kept.delete(kept.keys().next().value!); }
      return n;
    },
    async put(key, value, seconds) {
      kept.delete(key);
      kept.set(key, { value, until: Date.now() + seconds * 1000 });
      if (kept.size > max) kept.delete(kept.keys().next().value!);
    },
  };
}
