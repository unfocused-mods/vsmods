// Questions to everybody, with or without an account. A poll is closed by setting open to false: its result stays on its page.
import { utf8 } from './lib/bytes.ts';
import { Refused } from './lib/refused.ts';
import type { Db, Services } from './services.ts';

export interface Poll { id: string; question: string; open: boolean; choices: { id: string; title: string; note: string }[] }
export const POLLS: Poll[] = [{
  id: 'uploads', question: 'How should mods get on vsmods?', open: true, choices: [
    { id: 'direct', title: 'Allow direct upload', note: 'Mods can be uploaded here. This could split the userbase.' },
    { id: 'proxy', title: 'Proxy only', note: 'A mod must exist on the official Mod DB. No upload option here.' }],
}];
/** The one that the main page asks about. */
export const asking = (): Poll | undefined => POLLS.find((p) => p.open);

/** What one connection has. An IPv6 connection has more addresses than anybody can count, and changes them by itself: the first half is what stays. */
export function connection(address: string): string {
  const a = address.trim().toLowerCase().replace(/%.*$/, ''), v4 = /^(?:::ffff:)?(\d+\.\d+\.\d+\.\d+)$/.exec(a)?.[1]; if (v4) return v4; if (!a.includes(':')) return a;
  const [front = '', back] = a.split('::'), f = front.split(':').filter(Boolean), b = (back ?? '').split(':').filter(Boolean), all = back === undefined ? f : [...f, ...Array<string>(Math.max(8 - f.length - b.length, 0)).fill('0'), ...b];
  return `${all.slice(0, 4).map((x) => x.replace(/^0+(?=.)/, '')).join(':')}::/64`;
}
/** Who answers: a hash of the IP address. It stays the same for as long as the poll is open, or nobody could be kept to one answer. */
export const voter = async (s: Services, poll: Poll, address: string): Promise<Uint8Array> => new Uint8Array(await crypto.subtle.sign('HMAC', s.config.addressKey, utf8(`poll|${poll.id}|${connection(address)}`)));
export const voteOf = async (db: Db, poll: Poll, who: Uint8Array): Promise<string | null> => (await db.one('select choice from poll_votes where poll = $1 and voter = $2', [poll.id, who]))?.choice as string ?? null;
export async function tally(db: Db, poll: Poll): Promise<{ of: Map<string, number>; all: number }> {
  const n = new Map((await db.all('select choice, count(*)::int as n from poll_votes where poll = $1 group by choice', [poll.id])).map((r) => [r.choice as string, Number(r.n)])), of = new Map(poll.choices.map((c) => [c.id, n.get(c.id) ?? 0]));
  return { of, all: [...of.values()].reduce((a, b) => a + b, 0) };
}
export async function vote(s: Services, poll: Poll, who: Uint8Array, choice: string): Promise<void> {
  if (!poll.open) throw new Refused('This poll is closed.', 409); if (!poll.choices.some((c) => c.id === choice)) throw new Refused('Select an answer.');
  await s.db.one('insert into poll_votes (poll, voter, choice) values ($1, $2, $3) on conflict (poll, voter) do update set choice = excluded.choice, voted_at = now() where poll_votes.choice <> excluded.choice', [poll.id, who, choice]);
}
/** The hashes of a closed poll are not needed any more. Its answers still count. */
export const forgetVoters = (db: Db): Promise<unknown> => db.one('update poll_votes set voter = uuid_send(gen_random_uuid()) where length(voter) = 32 and not poll = any ($1::text[])', [POLLS.filter((p) => p.open).map((p) => p.id)]);
