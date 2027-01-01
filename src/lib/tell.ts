// An email about something that was decided on the site. It stands when the email cannot be sent, and the page says that it was not.
import type { Services } from '../services.ts';

/** On one line: names go into the subjects of emails. */
export const plainLine = (t: string): string => t.replace(/[\s\p{Cc}]+/gu, ' ').trim();

export type Told = 'sent' | 'failed' | 'none';
export async function tell(s: Services, to: string | null, subject: string, lines: (string | false | null | undefined)[]): Promise<Told> {
  if (!to) return 'none';
  try { await s.mail.send(to, plainLine(subject), lines.filter((x) => typeof x === 'string').join('\n')); return 'sent'; } catch (e) { console.error('mail', e); return 'failed'; }
}
