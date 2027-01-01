// Mail through Resend, which asks for no library.
import type { Mail } from '../services.ts';

export function resend(key: string, from: string): Mail {
  return {
    async send(to, subject, text, headers) {
      const r = await fetch('https://api.resend.com/emails', { method: 'POST', headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json' }, body: JSON.stringify({ from, to: [to], subject, text, ...(headers ? { headers } : {}) }), signal: AbortSignal.timeout(10_000) });
      if (!r.ok) throw new Error(`The mail service answered ${r.status}`);
    },
  };
}
