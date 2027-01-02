// The pieces that pages are made of. The html tag escapes everything put into it.
import { html, raw } from 'hono/html';
import { contentOf, PROGRAMS, SEXUAL_MASK, usesOf, warningsFor } from '../catalogue/ai.ts';
import type { Categories } from '../catalogue/categories.ts';
import type { Card } from '../catalogue/list.ts';
import { drawingFor } from '../catalogue/drawings.ts';
import { SIDES, title } from '../catalogue/query.ts';
import type { Prefs } from '../prefs.ts';
import { BELL, BELL_OFF } from './logo.ts';

export { html, raw };
export type Html = ReturnType<typeof html>;
export type Part = Html | string | number | false | null | undefined | Part[];

/** What a page needs to know about the site and the reader. */
export interface View { prefs: Prefs; lines: string[]; cats: Categories; counts: Map<string, number>; art: Set<string>; following: Set<number>; muted: Set<number>; signedIn: boolean; /** A moderator reads. */ staff: boolean }

export const num = (n: number | bigint): string => Number(n).toLocaleString('en-GB');
export const many = (n: number, one: string, more = `${one}s`): string => `${num(n)} ${n === 1 ? one : more}`;
export const modUrl = (m: { slug: string }, tab = ''): string => `/mods/${m.slug}${tab && `/${tab}`}`;
export const userUrl = (handle: string): string => `/users/${handle}`;
export const imageUrl = (key: string): string => (/^https:/.test(key) ? key : `/images/${key}`);

export function ago(at: Date | string | null): string {
  if (!at) return 'Never';
  const h = (Date.now() - new Date(at).getTime()) / 36e5, d = Math.floor(h / 24);
  if (h < 0.05) return 'Just now'; if (h < 1) return `${Math.max(1, Math.round(h * 60))} minutes ago`; if (h < 1.5) return 'An hour ago'; if (h < 24) return `${Math.round(h)} hours ago`;
  return d < 2 ? 'Yesterday' : d < 14 ? `${d} days ago` : d < 60 ? `${Math.floor(d / 7)} weeks ago` : d < 700 ? `${Math.floor(d / 30.4)} months ago` : `${Math.floor(d / 365)} years ago`;
}
export const day = (at: Date | string): string => new Date(at).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' });
export const bytes = (n: number): string => (n < 1024 ** 2 ? `${Math.max(1, Math.round(n / 1024))} KB` : `${(n / 1024 ** 2).toFixed(1)} MB`);

/** A page's name, with what can be done there at the other end of the line. */
export const titled = (t: string, actions: Part = ''): Html => html`<div class="title"><h1 class="${t.length > 26 ? 'long' : ''}">${t}</h1>${actions && html`<div>${actions}</div>`}</div>`;

/** A drawing, or its first letter where there are no drawings. */
export const art = (v: View, name: string, letter = name, lazy = true): Html => v.art.has(name) ? html`<img src="/art/${name}.png" alt="" ${lazy ? raw('loading="lazy"') : ''}>` : html`<b class="letter" aria-hidden="true">${([...letter][0] ?? '?').toUpperCase()}</b>`;
/** Somebody's own picture, as opposed to one of the drawings. */
export const uploaded = (avatar: string): boolean => avatar.startsWith('avatars/');
export const face = (v: View, name: string, avatar = '', cls = ''): Html => html`<span class="face${cls && ` ${cls}`}${v.art.has(avatar) ? ' art' : uploaded(avatar) ? ' pic' : ''}">${uploaded(avatar) ? html`<img src="${imageUrl(avatar)}" alt="" width="64" height="64" loading="lazy" decoding="async">` : avatar ? art(v, avatar, name) : html`<span aria-hidden="true">${([...name][0] ?? '?').toUpperCase()}</span>`}</span>`;
/** The reader asked for a warning about this, or not to see it: no picture, and the page asks first. */
export const concealed = (p: Prefs, labels: bigint): boolean => !!(labels & (p.hide | p.warn) & SEXUAL_MASK);
/** Every picture fills the same 3:2 tile. One of another shape is cropped and keeps its top; in a tile with text, a square one goes on below the text. */
export function thumb(v: View, m: Pick<Card, 'name' | 'summary' | 'image' | 'category_id' | 'labels'> & { small?: string | null; tall?: boolean }): Html {
  const d = drawingFor(m);
  return m.image && !concealed(v.prefs, m.labels) ? html`<span class="ph${m.tall ? ' tall' : ''}"><img src="${imageUrl(m.small || m.image)}" alt="" loading="lazy" decoding="async" referrerpolicy="no-referrer" data-art="${v.art.has(d) ? d : ''}"></span>` : html`<span class="ph art">${art(v, d, m.name)}</span>`;
}

/** Who made it: their picture and their name. */
export const byline = (v: View, m: Pick<Card, 'handle' | 'author' | 'avatar'>): Html => html`<a class="author" href="${userUrl(m.handle)}">${face(v, m.author, m.avatar, 'mini')}<span>${m.author}</span></a>`;
/** An arrow into a tray. Screen readers are told the word. */
export const downloads = (n: number): Html => html`<span class="dl">${raw('<svg viewBox="0 0 14 14" aria-hidden="true"><path d="M7 1v7.6M3.6 5.6 7 9l3.4-3.4M1.5 12.6h11"/></svg>')}${num(n)}<span class="said"> downloads</span></span>`;
const ribbon = raw('<svg viewBox="0 0 16 18" aria-hidden="true"><path d="M2.75 1.75h10.5v14L8 11.6l-5.25 4.15z"/></svg>');
export const followButton = (v: View, m: { id: number; name: string }, text = false): Html => {
  const on = v.following.has(m.id), say = `${on ? 'Unfollow' : 'Follow'} ${m.name}`;
  return html`<button class="fol${text ? ' btn' : ''}" form="follow" name="project" value="${m.id}" aria-pressed="${String(on)}" title="${say}" ${text ? '' : html`aria-label="${`Follow ${m.name}`}"`}>${ribbon}${text ? html`<span>${on ? 'Following' : 'Follow'}</span>` : ''}</button>`;
};

/** Beside it on the page of a mod: whether new versions are told. */
export const ringButton = (v: View, m: { id: number }): Html | false => { const on = !v.muted.has(m.id); return v.signedIn && html`<button class="btn ring" form="follow" name="ring" value="${m.id}" aria-pressed="${String(on)}" aria-label="Notify me of new versions" title="Notifications: ${on ? 'on' : 'off'}" ${attr('hidden', !v.following.has(m.id))}>${raw(BELL)}${raw(BELL_OFF)}</button>`; };

/** Game versions in few words: "1.21 to 1.22". */
export function works(lines: string[], known: string[]): string {
  const l = [...known].reverse().filter((x) => lines.includes(x));
  if (!l.length) return 'Not specified'; if (l.length === 1) return l[0]!;
  const all = [...known].reverse();
  return l.length === all.indexOf(l.at(-1)!) - all.indexOf(l[0]!) + 1 ? `${l[0]} to ${l.at(-1)}` : l.length < 4 ? l.join(', ') : `Up to ${l.at(-1)}`;
}
export function versions(v: View, lines: string[]): Html | string {
  const text = works(lines, v.lines); if (!lines.length) return text;
  return html`<span class="vers" tabindex="0">${text}<span class="pop" role="tooltip" aria-label="${lines.join(', ')}"><span class="lines">${[...v.lines].reverse().map((l) => html`<i class="${lines.includes(l) ? 'y' : ''}">${l}</i>`)}</span></span></span>`;
}
export const warned = (v: View, labels: bigint, first: Part[] = []): Part => { const w = [...contentOf(labels), ...(labels & PROGRAMS.bit ? [PROGRAMS.title] : []), ...warningsFor(labels, v.prefs.warn)]; return first.length + w.length > 0 && html`<span class="wl">${first}${w.map((t) => html`<span class="warn">${t}</span>`)}</span>`; };
/** What somebody sees of their own mod in a list, in place of who made it and of Follow and Download. */
export interface Own { chips: Part[]; by: Part; acts: Part }

export function row(v: View, m: Card, tagUrl = (t: string) => `/mods?tag=${encodeURIComponent(t)}`, on: string[] = [], own?: Own): Html {
  return html`<li class="row${m.obsolete ? ' gone' : ''}"><div class="in">${!own && html`<label class="cmp" hidden><input type="checkbox" value="${m.slug}" data-pick="${m.name}" aria-label="Compare ${m.name}"></label>`}
<a class="t" href="${modUrl(m)}" tabindex="-1" aria-hidden="true">${thumb(v, m)}</a>
<div class="what"><a class="n" href="${modUrl(m)}">${m.name}</a>${m.obsolete && html` <small>Obsolete${m.obsolete_note && `: ${m.obsolete_note}`}</small>`} ${warned(v, m.labels, own?.chips)}<p>${m.summary}</p><p class="by">${own ? own.by : byline(v, m)}${m.side && html`<span>${title(SIDES, m.side)}</span>`}${m.tags.slice(0, 5).map((t) => html`<a class="tag${on.includes(t) ? ' on' : ''}" href="${tagUrl(t)}">${t}</a>`)}</p></div>
<div class="c v">${versions(v, m.lines)}</div><div class="c d">${downloads(m.downloads)}</div><div class="c f"><b>${num(m.follows)}</b> <i>followers</i></div><div class="c w">${ago(m.updated_at)}</div><div class="c a">${own ? own.acts : html`${followButton(v, m)}${m.kind === 'modpack' ? '' : html`<a class="btn" href="${modUrl(m, 'download')}" rel="nofollow" aria-label="Download ${m.name}">Download</a>`}`}</div></div></li>`;
}
export function rows(v: View, ms: Card[], { sort, sortUrl, tagUrl, on, head = true, own }: { sort?: string; sortUrl?: (k: string) => string; tagUrl?: (t: string) => string; on?: string[]; head?: boolean; own?: (m: Card) => Own } = {}): Html {
  const h = (k: string, t: string) => (sortUrl ? html`<a href="${sortUrl(k)}" ${sort === k ? raw('aria-current="true"') : ''}>${t}</a>` : t);
  return html`<div class="rows${own ? ' mine' : ''}">${head && html`<div class="cols"><span class="m">${h('name', 'Mod')}</span><span class="c v">Versions</span><span class="c d">${h('downloads', 'Downloads')}</span><span class="c f">${h('followers', 'Followers')}</span><span class="c w">${h('updated', 'Updated')}</span><span class="c a"></span></div>`}<ul id="items">${ms.map((m) => row(v, m, tagUrl, on, own?.(m)))}</ul></div>`;
}
export const tile = (v: View, m: Card, note?: string, chips?: Part[]): Html => html`<a class="tile" href="${modUrl(m)}">${thumb(v, m)}${warned(v, m.labels, chips)}<span class="txt"><span class="say3"><b>${m.name}</b><br>${m.summary}</span><span class="foot">${face(v, m.author, m.avatar, 'mini')}<span>${m.author}</span>${note ? html`<span>${note}</span>` : downloads(m.downloads)}</span></span></a>`;
export const tiles = (v: View, ms: Card[], lines = 0, note?: (m: Card) => string, id = ''): Html => html`<div class="tiles" ${id && html`id="${id}"`} ${lines ? html`data-rows="${lines}" data-least="${lines + 2}"` : ''}>${ms.map((m) => tile(v, m, note?.(m)))}</div>`;

export const viewSwitch = (v: View): Html => html`<span class="seg" role="group" aria-label="View"><button form="set-view" name="view" value="list" aria-pressed="${String(v.prefs.view === 'list')}">List</button><button form="set-view" name="view" value="grid" aria-pressed="${String(v.prefs.view === 'grid')}">Grid</button></span>`;
export const heading = (t: Part, more: Part = '', note: Part = ''): Html => html`<div class="head"><h2>${t}</h2>${note && html`<p>${note}</p>`}${more && html`<p class="more">${more}</p>`}</div>`;
export const link = (href: string, t: Part): Html => html`<a href="${href}">${t}</a>`;
export const option = (value: string, t: string, current: string): Html => html`<option value="${value}" ${value === current ? raw('selected') : ''}>${t}</option>`;
export const attr = (name: string, on: unknown): Html | string => (on ? raw(name) as unknown as Html : '');
export const tick = (name: string, value: string, t: Part, on: boolean, n?: number): Html => html`<label class="tick"><input type="checkbox" name="${name}" value="${value}" id="t-${name}-${value}" ${attr('checked', on)}><span>${t}</span>${n === undefined ? '' : html`<small>${num(n)}</small>`}</label>`;
export const chip = (name: string, value: string, t: string, on = false, type: 'checkbox' | 'radio' = 'checkbox', must = false): Html => html`<label class="chip"><input type="${type}" name="${name}" value="${value}" id="c-${name}-${value || 'none'}" ${attr('checked', on)} ${attr('required', must)}><span>${t}</span></label>`;
/** What a mod is called that is not simply public. Nothing for one that is. */
export const stateName = (m: { status: string; away?: string | null }): string => (m.away === 'gone' ? 'Not on the Mod DB' : m.away === 'owner' ? 'Another owner on the Mod DB' : ({ published: '', draft: 'Unfinished', locked: 'Locked', private: 'Private' } as Record<string, string>)[m.status] ?? m.status);
export const section = (t: string, inner: Part, note: Part = ''): Html => html`<section class="sect"><div><h2>${t}</h2>${note && html`<p>${note}</p>`}</div><div>${inner}</div></section>`;
export const facts = (l: (readonly [string, Part] | false | null | undefined)[]): Html => html`<dl class="facts">${l.map((r) => r && r[1] !== '' && r[1] !== null && r[1] !== undefined && html`<div><dt>${r[0]}</dt><dd>${r[1]}</dd></div>`)}</dl>`;
export const things = (l: { title: Part; note?: Part; action?: Part }[]): Html => html`<ul class="things">${l.map((x) => html`<li><span><b>${x.title}</b>${x.note && html`<small>${x.note}</small>`}</span>${x.action}</li>`)}</ul>`;
/** A link to somewhere else that an author wrote. */
export function outLink(url: string | null, t?: string): Html | string {
  if (!url || !URL.canParse(url) || !/^https?:$/.test(new URL(url).protocol)) return '';
  return html`<a href="${url}" target="_blank" rel="noopener noreferrer nofollow ugc">${t ?? new URL(url).hostname.replace(/^www\./, '')}</a>`;
}
export const aiSummary = (labels: bigint): Part => { const u = usesOf(labels); return u.length ? u.map((x) => html`<span class="use">${x}</span>`) : 'None'; };
