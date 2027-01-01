/** A refusal with words for the person who asked. */
export class Refused extends Error {
  readonly status: 400 | 401 | 403 | 404 | 409 | 413 | 429;
  constructor(message: string, status: Refused['status'] = 400) { super(message); this.status = status; }
}
