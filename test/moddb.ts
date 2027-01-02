// A stand-in for the official Mod DB, as far as this site asks it. What it answers was read from the real one on 31 December 2026 and 2 January 2027.
import { strToU8, zipSync } from 'fflate';
import { copyOne } from '../src/moddb.ts';
import { regular } from '../src/regular.ts';
import { memoryCache } from '../src/run/memory.ts';
import { makeSite, type Site } from './site.ts';

export const DB = 'https://mods.vintagestory.at', CDN = 'https://moddbcdn.vintagestory.at';
export interface Someone { hash: string; id: number; name: string; bio?: string; page?: string; banned?: boolean }
/** `why`: it is retracted there, for this reason. */
export interface Release { releaseid: number; mainfile: string; filename: string; fileid: number; tags: string[]; modidstr: string; modversion: string; created: string; changelog: string; downloads: number; why?: string }
export interface Said { id: number; page: number; who: [hash: string, name: string]; to?: number; text: string; changed?: string }
export interface Mod { modid: number; assetid: number; name: string; summary: string; text: string; owner: number; side: string; type: string; tags: string[]; logofiledb: string | null; screenshots: { mainfile: string }[]; urlalias: string | null; downloads: number; follows: number; trendingpoints: number; releases: Release[]; [link: string]: unknown }

const escape = (t: string) => t.replace(/[&<>"]/g, (c) => `&#${c.charCodeAt(0)};`);
export const zip = (id: string, version: string, more: Record<string, Uint8Array> = {}, info: object = {}): Uint8Array => zipSync({ 'modinfo.json': strToU8(JSON.stringify({ type: 'content', name: id, modid: id, version, ...info })), ...more });
export const png = Uint8Array.from(Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAMgAAADICAYAAACtWK6eAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64'));
export const release = (n: number, id: string, v: string, o: Partial<Release> = {}): Release => ({ releaseid: n, mainfile: `${DB}/download/${n}/${id}_${v}.zip`, filename: `${id}_${v}.zip`, fileid: n, tags: ['1.22.0', '1.22.8'], modidstr: id, modversion: v, created: `2025-01-${String(1 + (n % 28)).padStart(2, '0')} 10:00:00`, changelog: `<p>Change ${v}</p>`, downloads: 100, ...o });
export const mod = (n: number, name: string, owner: number, releases: Release[], o: Partial<Mod> = {}): Mod => ({ modid: n, assetid: n * 10, name, summary: `About ${name}.`, text: `<p>${name}</p>`, owner, side: 'both', type: 'mod', tags: [], logofiledb: null, screenshots: [], urlalias: null, downloads: 1234, follows: 12, trendingpoints: 3, releases, ...o });

export class ModDB {
  people: Someone[] = []; mods: Mod[] = []; files = new Map<string, Uint8Array>(); talk: Said[] = []; down = false;
  /** Its file is there too. */
  add(m: Mod, r: Release, more: Record<string, Uint8Array> = {}, as: { id?: string; version?: string } = {}): Release { m.releases.unshift(r); this.files.set(r.mainfile, zip(as.id ?? r.modidstr, as.version ?? r.modversion, more)); return r; }
  put(...m: Mod[]): void { this.mods.push(...m); for (const x of m) for (const r of x.releases) this.files.set(r.mainfile, zip(r.modidstr, r.modversion)); }
  #entry(m: Mod) { const l = m.releases.filter((r) => !r.why); return { modid: m.modid, assetid: m.assetid, downloads: m.downloads, follows: m.follows, trendingpoints: m.trendingpoints, comments: this.talk.filter((x) => x.page === m.assetid).length, name: m.name, summary: m.summary, modidstrs: [...new Set(l.map((r) => r.modidstr))], author: this.people.find((p) => p.id === m.owner)?.name ?? 'Somebody', urlalias: m.urlalias, side: m.side, type: m.type, logo: m.logofiledb, tags: m.tags, lastreleased: l.map((r) => r.created).sort().at(-1) ?? null }; }
  #said(x: Said) { return { commentid: x.id, assetid: x.page, userid: 1, text: x.text, created: '2026-05-02 01:33:30', lastmodified: x.changed ?? '2026-05-02 01:33:30' }; }
  answer = (u: URL): Response => {
    if (this.down) throw new Error('offline'); if (this.files.has(u.href)) return new Response(this.files.get(u.href) as BodyInit);
    const p = decodeURIComponent(u.pathname), q = u.searchParams, none = () => Response.json({ statuscode: '404' }); let m: RegExpExecArray | null;
    if ((m = /^\/api\/v2\/users\/by-name\/(.+)$/.exec(p))) return Response.json(Object.fromEntries(this.people.filter((x) => x.name.toLowerCase().includes(m![1]!.toLowerCase())).map((x) => [x.hash.toUpperCase(), x.name])));
    if ((m = /^\/show\/user\/(.+)$/.exec(p))) { const x = this.people.find((y) => y.hash === m![1]); return x ? new Response(`<html><head>${x.bio ? `<meta property="og:description" content="${escape(x.bio.slice(0, 255))}">` : ''}</head><body><h2><span>About ${x.name}${x.banned ? ' [currently restricted]' : ''}</span></h2><p>${escape(x.bio ?? '')}</p>${x.page ?? ''}</body></html>`) : new Response('', { status: 404 }); }
    if (p === '/api/authors') return Response.json({ statuscode: '200', authors: this.people.map((x) => ({ userid: x.id, name: x.name })) });
    if (p === '/api/mods') { let l = this.mods.filter((x) => !q.has('author') || String(x.owner) === q.get('author')).map((x) => this.#entry(x)); if (q.get('orderby') === 'lastreleased') l = l.sort((a, b) => ((a.lastreleased ?? '') < (b.lastreleased ?? '') ? 1 : -1)); return Response.json({ statuscode: '200', mods: l.slice(0, Number(q.get('limit')) || undefined) }); }
    if ((m = /^\/api\/mod\/(.+)$/.exec(p))) { const x = this.mods.find((y) => String(y.modid) === m![1] || y.releases.some((r) => r.modidstr === m![1])); if (!x) return none(); const { summary: _, owner: _o, releases, ...rest } = x; return Response.json({ statuscode: '200', mod: { ...rest, releases: releases.filter((r) => !r.why).map(({ why: _w, ...r }) => r) } }); }
    if ((m = /^\/api\/v2\/mods\/(\d+)\/releases(?:\/(\d+))?$/.exec(p))) {
      const x = this.mods.find((y) => String(y.modid) === m![1]), one = (r: Release) => ({ identifier: r.modidstr, version: r.modversion, ...(r.why ? { retractionReason: r.why } : {}) }); if (!x) return new Response('{}', { status: 404 });
      if (m[2]) { const r = x.releases.find((y) => String(y.releaseid) === m![2]); return r ? Response.json({ ...one(r), retractionReason: r.why ?? null }) : new Response('{}', { status: 404 }); }
      return Response.json(Object.fromEntries(x.releases.filter((r) => !r.why || q.get('ignore-retractions') === '1').map((r) => [r.releaseid, one(r)])));
    }
    if (p === '/api/comments') return Response.json({ statuscode: '200', comments: this.talk.map((x) => this.#said(x)).sort((a, b) => (a.lastmodified < b.lastmodified ? 1 : -1)).slice(0, 100) });
    if ((m = /^\/api\/comments\/(\d+)$/.exec(p))) return Response.json({ statuscode: '200', comments: this.talk.filter((x) => String(x.page) === m![1]).map((x) => this.#said(x)) });
    if ((m = /^\/show\/mod\/(\d+)$/.exec(p))) return new Response(`<html><div class="comments">${this.talk.filter((x) => String(x.page) === m![1]).map((x) => `<div id="cmt-${x.id}" class="editbox comment"><div class="title"><span><a href="/show/user/${x.who[0]}">${x.who[1]}</a>, Yesterday</span></div>${x.to ? `<a class="reference" href="#cmt-${x.to}">@Somebody</a>` : ''}<div class="body">${x.text}</div></div>`).join('\n')}</div></html>`);
    if (p === '/api/gameversions') return Response.json({ statuscode: '200', gameversions: [{ name: '1.22.0' }, { name: '1.22.8' }, { name: '1.21.0' }] }); if (p === '/api/tags') return Response.json({ statuscode: '200', tags: [{ name: 'Cosmetics' }, { name: 'Food' }] });
    return new Response('', { status: 404 });
  };
}

/** A site that reads this Mod DB. */
export async function withModDB(): Promise<{ site: Site; there: ModDB }> { const there = new ModDB(); return { site: await makeSite(there.answer), there }; }
/** What waits to be read, and what that brings up, until nothing is left. What fails is given back, as the queue of the real site does. */
export async function work(site: Site): Promise<void> { for (let i = 0; i < 12 && site.later.length; i++) for (const id of site.later.splice(0)) await copyOne(site.s, id).catch(() => { site.later.push(id); }); }
/** The timer, after this many minutes. */
export async function tick(site: Site, minutes = 120): Promise<void> {
  site.s.cache = memoryCache(); await site.db.one('update moddb_reads set asked_at = asked_at - make_interval(mins => $1)', [minutes]); await regular(site.s); await work(site);
}
type Browser = ReturnType<Site['browser']>;
/** Somebody with an account here who has just used their passkey. `as`: and who has shown that this account on the Mod DB is theirs. */
export async function join(site: Site, handle: string, as?: Someone): Promise<{ b: Browser; user: number; email: string }> {
  site.s.cache = memoryCache(); const b = site.browser(), email = `${handle}@example.org`; await b.go('/sign-in/email', { form: { email } });
  const r = await b.go(/(\/sign-in\/email\/\S+)/.exec(site.sent.at(-1)!.text)![1]!, { form: { handle, agree: '1' } }); if (r.status !== 303) throw new Error(await r.text());
  const user = (await site.db.one('select user_id from users where handle = $1', [handle]))!.user_id as number; await site.db.one("update sessions set strong_until = now() + interval '10 minutes' where user_id = $1", [user]);
  if (as) await site.db.one("insert into user_identities (provider, subject, user_id, label, number) values ('moddb', $1, $2, $3, $4)", [as.hash, user, as.name, as.id]); return { b, user, email };
}
