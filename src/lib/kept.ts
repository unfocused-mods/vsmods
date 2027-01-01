// Answers that are the same for many readers, so that not every page asks the database for them again.
import type { Services } from '../services.ts';

export async function kept<T>(s: Pick<Services, 'near'>, key: string, seconds: number, ask: () => Promise<T>): Promise<T> {
  const had = await s.near.get<{ v: T }>(key); if (had) return had.v;
  const v = await ask(); await s.near.put(key, { v }, seconds); return v;
}
