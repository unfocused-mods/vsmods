// What this copy of the site has counted by itself, so that not every request is a question to the database. There are many copies, and the
// database adds up what they bring. Nothing here waits for anything: two requests at once must not both read the same number.

interface Count { /** All of them together, as far as is known here. */ sum: number; /** Of those, what the database has not been told. */ more: number; /** When the time is over. */ until: number; /** Over the limit until then. */ shut: number }

export class Counts {
  readonly #of = new Map<string, Count>(); readonly #most: number;
  constructor(most = 5000) { this.#most = most; }

  /** Seconds that are left for somebody who is over a limit. Somebody who goes on regardless then costs the database nothing. */
  shut(key: string): number { return Math.max(Math.ceil(((this.#of.get(key)?.shut ?? 0) - Date.now()) / 1000), 0); }
  shutFor(key: string, seconds: number): void { const c = this.#of.get(key); if (c) { c.shut = Date.now() + seconds * 1000; c.until = Math.max(c.until, c.shut); } }

  /** One more. Answers how many the database has to be told of now: a whole step of them, or all there are once the limit may be reached. 0: none yet. */
  one(key: string, max: number, seconds: number, step: number): number {
    const now = Date.now(); let c = this.#of.get(key);
    if (!c || c.until <= now) { this.#of.delete(key); this.#of.set(key, c = { sum: 0, more: 0, until: now + seconds * 1000, shut: 0 }); if (this.#of.size > this.#most) this.#of.delete(this.#of.keys().next().value!); }
    c.sum++; c.more++; if (c.more < step && c.sum <= max) return 0;
    const all = c.more; c.more = 0; return all;
  }
  /** What the database answered: the others were counted too. */
  total(key: string, n: number): void { const c = this.#of.get(key); if (c) c.sum = Math.max(c.sum, n + c.more); }
}
