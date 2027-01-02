// What a request may hold. The same description goes to assistants, into the OpenAPI document and onto the page /api, and is what a request is checked with.
import type { Me } from '../auth/session.ts';
import type { Services } from '../services.ts';

export const ANSWERED = Symbol('only in answers');
/** As in JSON Schema. */
export interface Field {
  type: 'string' | 'integer' | 'boolean' | 'array' | 'object'; description: string; enum?: readonly string[]; minimum?: number; maximum?: number; maxLength?: number;
  items?: { type: 'string' | 'integer'; enum?: readonly string[] }; maxItems?: number; properties?: Record<string, Field>; required?: readonly string[];
  /** Also in our answers, and nothing that can be set. A symbol, so it is in no description of the field. */ [ANSWERED]?: readonly string[];
}
export type Fields = Record<string, Field>;
/** Who asks, as far as their token says. */
export interface Asking { s: Services; me: Me | null }

const a = (t: string) => `${/^[aio]/.test(t) ? 'an' : 'a'} ${t}`;
function value(k: string, p: Field, v: unknown): string | null {
  if (p.type === 'array') {
    const most = p.maxItems ?? 20, of = p.items ?? { type: 'string' }; if (!Array.isArray(v) || v.length > most || v.some((x) => (of.type === 'integer' ? !Number.isSafeInteger(x) : typeof x !== 'string' || x.length > 200 || x.includes('\0')))) return `${k} has to be a list of up to ${most} ${of.type === 'integer' ? 'numbers' : 'texts'}`;
    const no = of.enum && v.find((x) => !of.enum!.includes(x)); return no !== undefined ? `${k} takes ${of.enum!.join(', ')}` : null;
  }
  if (p.type === 'object') return p.properties ? wrong(p.properties, p.required, v, `${k}.`, p[ANSWERED]) : null;
  if (p.type === 'integer' ? !Number.isSafeInteger(v) : typeof v !== p.type) return `${k} has to be ${a(p.type)}`;
  if (p.enum && !p.enum.includes(v as string)) return `${k} has to be one of: ${p.enum.join(', ')}`;
  if (typeof v === 'number' && (v < (p.minimum ?? 0) || v > (p.maximum ?? Number.MAX_SAFE_INTEGER))) return p.maximum === undefined ? `${k} has to be ${p.minimum ?? 0} or more` : `${k} has to be from ${p.minimum ?? 0} to ${p.maximum}`;
  if (typeof v === 'string' && v.includes('\0')) return `${k} has a character that cannot be stored`;
  return typeof v === 'string' && v.length > (p.maxLength ?? 200) ? `${k} is too long: ${p.maxLength ?? 200} characters at most` : null;
}
/** What is wrong, in words that a program's author, or an assistant, can act on. */
export function wrong(fields: Fields, required: readonly string[] = [], v: unknown, at = '', answered: readonly string[] = []): string | null {
  if (typeof v !== 'object' || v === null || Array.isArray(v)) return at ? `${at.slice(0, -1)} has to be an object` : 'It has to be a JSON object';
  const o = v as Record<string, unknown>; for (const k of required) if (!Object.hasOwn(v, k) || o[k] === null) return `${at}${k} is required`;
  for (const [k, x] of Object.entries(v)) { const p = Object.hasOwn(fields, k) ? fields[k] : undefined; if (!p && answered.includes(k)) continue; if (p && x === null) continue;  // null: nothing, as in our answers
    if (!p) return `Unknown field: ${at}${k}`; const no = value(at + k, p, x); if (no) return no; }
  return null;
}
/** What is null at the top is left out. */
export const given = (x: Record<string, unknown>): Record<string, unknown> => Object.fromEntries(Object.entries(x).filter(([, v]) => v !== null));
/** The whole body, or null when it is longer than that. */
export async function bodyOf(r: { body: ReadableStream<Uint8Array> | null }, most: number): Promise<string | null> {
  const parts: Uint8Array[] = []; let n = 0; for await (const p of (r.body ?? []) as AsyncIterable<Uint8Array>) { n += p.length; if (n > most) return null; parts.push(p); }
  return new TextDecoder().decode(await new Blob(parts as BlobPart[]).arrayBuffer());
}
