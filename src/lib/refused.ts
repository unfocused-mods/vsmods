/** A refusal with words for the person who asked. `after`: in how many seconds they can ask again. */
export class Refused extends Error {
  readonly status: 400 | 401 | 403 | 404 | 409 | 413 | 429;
  readonly after: number;
  constructor(message: string, status: Refused['status'] = 400, after = 0) { super(message); this.status = status; this.after = after; }
}
/** What went wrong, where it is a refusal. Postgres refuses the character 0 in a text by itself. */
export const refusalOf = (e: unknown): Refused | null => (e instanceof Refused ? e : ['22021', '22P05'].includes((e as { code?: string } | null)?.code ?? '') ? new Refused('The text has a character that cannot be stored.') : null);
