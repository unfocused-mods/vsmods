// Another username, another email address, and what still leads to whom afterwards.
import assert from 'node:assert/strict';
import { after, before, beforeEach, test } from 'node:test';
import { memoryCache } from '../src/run/memory.ts';
import { addMod, makeSite, type Site } from './site.ts';

let site: Site, people: { hash: string; name: string; bio: string }[] = [], down = false;
before(async () => {
  site = await makeSite((u) => {
    if (down) throw new Error('offline'); let m: RegExpExecArray | null;
    if ((m = /^\/api\/v2\/users\/by-name\/(.+)$/.exec(u.pathname))) return Response.json(Object.fromEntries(people.filter((p) => p.name.toLowerCase().includes(m![1]!.toLowerCase())).map((p) => [p.hash, p.name])));
    if ((m = /^\/show\/user\/(.+)$/.exec(u.pathname))) { const p = people.find((x) => x.hash === m![1]); if (p) return new Response(`<html><head><meta property="og:description" content="${p.bio}"></head><body><h2>About ${p.name}</h2></body></html>`); }
    return new Response('', { status: 404 });
  });
});
beforeEach(() => { site.s.cache = memoryCache(); people = []; down = false; });
after(() => site.close());

type Browser = ReturnType<Site['browser']>;
const text = async (r: Response | Promise<Response>) => (await r).text(), linkIn = (t: string) => /(\/(?:sign-in|account)\/email\/\S+)/.exec(t)![1]!;
async function join(handle: string, email = `${handle.toLowerCase()}@example.org`): Promise<{ b: Browser; user: number; email: string }> {
  const b = site.browser(); await b.go('/sign-in/email', { form: { email } }); assert.equal((await b.go(linkIn(site.sent.at(-1)!.text), { form: { handle, agree: '1' } })).status, 303);
  return { b, user: (await site.db.one('select user_id from users where handle = $1', [handle]))!.user_id as number, email };
}
const nameOf = async (user: number) => (await site.db.one('select handle::text, display_name from users where user_id = $1', [user]))!;
const later = (user: number) => site.db.one("update users set renamed_at = now() - interval '31 days' where user_id = $1", [user]);

test('a username is changed, stays with its owner, and leads to them', async () => {
  const a = await join('OldLamp'), x = await join('other1'); await addMod(site, 'lamp', { owner: a.user });
  assert.match(await text(a.b.go('/account')), /href="\/account\/username">Change/); assert.match(await text(a.b.go('/account/username')), /value="OldLamp" disabled/); assert.equal((await site.browser().go('/account/username')).status, 302);
  assert.equal((await a.b.go('/account/username', { form: { handle: 'NewLamp', leads: '1' } })).status, 303); assert.deepEqual(await nameOf(a.user), { handle: 'NewLamp', display_name: 'NewLamp' });
  assert.match(site.sent.at(-1)!.text, /OldLamp is now NewLamp/); assert.equal(site.sent.at(-1)!.to, a.email);
  // The old one leads to the new one: its page, what is filtered by it, an invitation, a report.
  const r = await x.b.go('/users/oldlamp?tag=Food'); assert.equal(r.status, 302); assert.equal(r.headers.get('location'), '/users/NewLamp?tag=Food'); assert.match(await text(x.b.go('/mods?by=OldLamp')), /href="\/mods\/lamp"/);
  assert.match(await text(x.b.go('/report?user=OldLamp')), /href="\/users\/NewLamp"/);
  // Nobody else gets it, by changing theirs or with a new account.
  const no = await x.b.go('/account/username', { form: { handle: 'oldlamp' } }); assert.equal(no.status, 409); assert.match(await text(no), /That username is taken\./);
  const b = site.browser(); await b.go('/sign-in/email', { form: { email: 'late@example.org' } }); assert.match(await text(b.go(linkIn(site.sent.at(-1)!.text), { form: { handle: 'OLDLAMP', agree: '1' } })), /That username is taken\./);
  // Once in 30 days. Another spelling of the same name is no change of name.
  assert.match(await text(a.b.go('/account/username')), /It can be changed again on/); await a.b.go('/account/username', { form: { handle: 'Third' } }); assert.equal((await nameOf(a.user)).handle, 'NewLamp');
  assert.equal((await a.b.go('/account/username', { form: { handle: 'newlamp' } })).status, 303); assert.equal((await nameOf(a.user)).handle, 'newlamp'); assert.equal((await site.db.all('select 1 from old_handles where user_id = $1', [a.user])).length, 1);
  // The way from the old one can be closed. It stays theirs, and they can go back to it.
  await a.b.go('/account/username/old', { form: { handle: 'OldLamp', leads: '0' } }); assert.equal((await x.b.go('/users/OldLamp')).status, 404); assert.equal((await x.b.go('/account/username', { form: { handle: 'OldLamp' } })).status, 409);
  await later(a.user); assert.equal((await a.b.go('/account/username', { form: { handle: 'OldLamp', leads: '1' } })).status, 303); assert.equal((await nameOf(a.user)).handle, 'OldLamp'); assert.deepEqual((await site.db.all('select handle::text from old_handles where user_id = $1', [a.user])).map((o) => o.handle), ['newlamp']);
});

test('a username from the Mod DB needs the same proof as with a new account', async () => {
  const a = await join('smith1'); people = [{ hash: '55fe5c0d9e3b7a624c11', name: 'Hammer', bio: '' }];
  for (const bad of ['a', 'admin', 'with space', '']) { const r = await a.b.go('/account/username', { form: { handle: bad } }); assert.equal(r.status, 409, bad); }
  const first = await a.b.go('/account/username', { form: { handle: 'hammer', leads: '1' } }), page = await text(first), code = /<code>(vsmods-\w+)<\/code>/.exec(page)![1]!; assert.equal(first.status, 409); assert.match(page, /Hammer is a username on the official Mod DB/);
  assert.match(await text(a.b.go('/account/username', { form: { handle: 'hammer', asked: 'hammer', leads: '1' } })), /The code is not in the Bio yet/); assert.equal((await nameOf(a.user)).handle, 'smith1');
  people[0]!.bio = code; assert.equal((await a.b.go('/account/username', { form: { handle: 'hammer', asked: 'hammer', leads: '1' } })).status, 303); assert.equal((await nameOf(a.user)).handle, 'hammer');
  assert.equal((await site.db.one("select label from user_identities where user_id = $1 and provider = 'moddb'", [a.user]))!.label, 'Hammer');
  // Linked now: going back to a name of the same account there asks for nothing.
  await later(a.user); await a.b.go('/account/username', { form: { handle: 'smith2' } }); await later(a.user); people[0]!.bio = ''; assert.equal((await a.b.go('/account/username', { form: { handle: 'hammer' } })).status, 303);
});

test('the email address changes once somebody who reads the new one agrees', async () => {
  const a = await join('mover1'), x = await join('stays1'); assert.match(await text(a.b.go('/account/security')), /href="\/account\/email">Change/);
  assert.equal((await a.b.go('/account/email', { form: { email: 'not an address' } })).status, 400); assert.equal((await a.b.go('/account/email', { form: { email: a.email } })).status, 400);
  const r = await a.b.go('/account/email', { form: { email: 'New@example.org' } }); assert.equal(r.status, 200); const mail = site.sent.at(-1)!, link = linkIn(mail.text); assert.equal(mail.to, 'new@example.org'); assert.match(link, /^\/account\/email\//);
  const emailOf = async () => (await site.db.one('select email::text from users where user_id = $1', [a.user]))!.email;
  // The link does nothing by being opened, for somebody else, or as a way to sign in.
  assert.equal((await site.browser().go(link)).status, 302); assert.equal((await x.b.go(link)).status, 403); assert.equal((await x.b.go(link, { form: {} })).status, 403); assert.equal((await site.browser().go(link.replace('/account/', '/sign-in/'))).status, 404); assert.match(await text(a.b.go(link)), /new@example\.org/); assert.equal(await emailOf(), a.email);
  const old = site.browser(); await old.go('/sign-in/email', { form: { email: a.email } }); const before = linkIn(site.sent.at(-1)!.text);
  assert.equal((await a.b.go(link, { form: {} })).status, 303); assert.equal(await emailOf(), 'new@example.org'); assert.equal(site.sent.at(-1)!.to, a.email); assert.match(site.sent.at(-1)!.text, /no longer signs in/); assert.doesNotMatch(site.sent.at(-1)!.text, /new@example/);
  assert.equal((await a.b.go(link, { form: {} })).status, 404); assert.equal((await old.go(before)).status, 404, 'a link to the old address is no way in');
  // The new one signs in, to the same account.
  const b = site.browser(); await b.go('/sign-in/email', { form: { email: 'new@example.org' } }); assert.equal((await b.go(linkIn(site.sent.at(-1)!.text), { form: {} })).status, 303); assert.match(await text(b.go('/account')), /mover1/);
  // Whether an address has an account is told to whoever reads it.
  const taken = await text(a.b.go('/account/email', { form: { email: x.email } })); assert.match(taken, /Link sent to stays1@example\.org/); assert.equal(site.sent.at(-1)!.to, x.email); assert.match(site.sent.at(-1)!.text, /already|has one/); assert.doesNotMatch(site.sent.at(-1)!.text, /mover1/);
});

test('both ask for a passkey, a code or a new sign-in, and go with the account', async () => {
  const a = await join('careful1'); await site.db.one("update sessions set created_at = now() - interval '1 hour' where user_id = $1", [a.user]);
  for (const at of ['/account/username', '/account/email']) { assert.equal((await a.b.go(at)).headers.get('location'), `/confirm?next=${encodeURIComponent(at)}`); assert.match(await text(a.b.go(`/confirm?next=${at}`)), /Send link/); }
  assert.equal((await a.b.go('/account/username', { form: { handle: 'careful2' } })).status, 303); assert.equal((await nameOf(a.user)).handle, 'careful1');
  await site.db.one("update sessions set strong_until = now() + interval '10 minutes' where user_id = $1", [a.user]); await a.b.go('/account/username', { form: { handle: 'careful2', leads: '1' } }); await a.b.go('/account/email', { form: { email: 'careful3@example.org' } });
  const d = await (await a.b.go('/account/data/download', { form: {} })).json() as any; assert.equal(d.account.earlier_usernames[0].username, 'careful1'); assert.ok(d.sign_in.links_sent.some((l: any) => l.email === 'careful3@example.org'));
  assert.equal((await a.b.go('/account/data/delete', { form: { sure: '1' } })).status, 200); assert.equal((await site.db.one('select (select count(*) from old_handles where user_id = $1)::int + (select count(*) from email_links where user_id = $1)::int as n', [a.user]))!.n, 0);
  assert.equal((await join('careful1', 'again@example.org')).b.jar.has('session'), true);
});
