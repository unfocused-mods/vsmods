// Cloudflare's own counter of requests. All copies of the Worker in one place share it, and it takes no question to the database. It counts a little late, so somebody very fast gets somewhat more than the limit.
export interface Rate { limit(o: { key: string; delta: number }): Promise<{ success: boolean }> }
/** What the counter holds for a key in a minute: "ratelimits" in wrangler.jsonc has the same number. Each limit has to divide it. */
export const WHOLE = 6000;
/** Whether somebody is still within `max` requests a minute. One counter serves every limit: a request under a low one weighs more. Where the counter fails, the site goes on. */
export const cloudflareRate = (r: Rate) => async (key: string, max: number): Promise<boolean> => { try { return (await r.limit({ key, delta: WHOLE / max })).success; } catch (e) { console.error('The counter of requests failed.', e); return true; } };
