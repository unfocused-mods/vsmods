// Mail through Cloudflare's own service: a binding, so there is no key to keep.
import type { Mail } from '../services.ts';

export interface Sender { send(m: { to: string; from: string; subject: string; text: string; headers?: Record<string, string> }): Promise<unknown> }
export const cloudflareMail = (by: Sender, from: string): Mail => ({ async send(to, subject, text, headers) { await by.send({ to, from, subject, text, ...(headers ? { headers } : {}) }); } });
