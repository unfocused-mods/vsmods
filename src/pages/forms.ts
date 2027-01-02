// The parts of the forms for finishing and editing a mod. public/publish.js says what is still missing.
import { CODE, LICENCES, METHODS, methodsFor, PROVIDERS, QUESTIONS, SEXUAL, SOURCES } from '../catalogue/ai.ts';
import type { Disclosure, Project, Release } from '../catalogue/project.ts';
import { isStrong } from '../auth/session.ts';
import { PUBLISHING, Refused, type Ctx } from '../http.ts';
import { projectAt } from './mod.ts';
import { attr, chip, html, option, outLink, section, type Html, type Part, type View } from './parts.ts';

export const REQUIRED = 'Required.';
/** A mod that this person may change. */
export async function mine(c: Ctx, roles = ['owner', 'maintainer']): Promise<Project> { const p = await projectAt(c); if (!p.role || !roles.includes(p.role)) throw new Refused('This is not your mod.', 403); return p; }

// ---- confirming it is you. A form is opened only with at least half the time left to fill it in.
export const needsKey = (c: Ctx): string => { const u = new URL(c.req.url); return `/confirm?next=${encodeURIComponent(u.pathname + u.search)}`; };
export const isConfirmed = (c: Ctx): boolean => isStrong(c.get('me'), PUBLISHING / 2);

// ---- AI usage and sexual content
export interface Answers { d: Disclosure; sexual: string[] | null }
const packed = ({ d, sexual }: Answers): string => JSON.stringify({ code: d.code, provider: d.providers, provider_other: d.provider_other, sexual, answers: Object.fromEntries(d.answers) });
/** `now` fills it in. `copies` are answers given before, which the author can take over with a click. */
export function declaration({ now, copies = [] }: { now?: Answers; copies?: { name: string; answers: Answers }[] } = {}): Html {
  const given = (q: (typeof QUESTIONS)[number]): string[] => now?.d.answers.get(`${q.category}:${q.place}`) ?? [], [first, ...others] = copies;
  const cell = (q: (typeof QUESTIONS)[number], [m, t]: readonly [string, string]) => html`<td><label><input type="checkbox" name="ai:${q.category}:${q.place}" value="${m}" aria-label="${q.title}: ${t}" ${attr('checked', given(q).includes(m))}></label></td>`;
  return html`${section('AI usage', html`<div class="fill"><button type="button" class="btn" data-noneai>Set all to No AI</button>${first && html`<button type="button" class="btn" data-answers="${packed(first.answers)}">Same as ${first.name}</button>`}${others.length > 0 && html`<select data-copies aria-label="Copy the answers of another mod"><option value="">Same as another mod</option>${others.map((x) => html`<option value="1" data-answers="${packed(x.answers)}">${x.name}</option>`)}</select>`}</div>
<h3 id="code-t">Code</h3><div class="chips" role="radiogroup" aria-labelledby="code-t">${CODE.map(([k, t]) => chip('code', k, t, now?.d.code === k, 'radio'))}</div>
<table class="rules"><thead><tr><th></th>${METHODS.map(([, t]) => html`<th>${t}</th>`)}</tr></thead><tbody>${QUESTIONS.map((q) => html`<tr data-row="${q.title}"><td>${q.title}</td>${METHODS.map((m) => (methodsFor(q.category).includes(m) ? cell(q, m) : html`<td></td>`))}</tr>`)}</tbody></table>
<div id="who-ai" hidden><h3>AI providers</h3><div class="chips">${PROVIDERS.map(([k, t]) => chip('provider', k, t, now?.d.providers.includes(k)))}</div><label class="line" id="other-ai" hidden><span>Other provider</span><input name="provider_other" maxlength="100" value="${now?.d.provider_other ?? ''}"></label></div>`, REQUIRED)}
${section('Sexual content', html`<div class="chips" id="sexual" role="group" aria-label="Sexual content">${SEXUAL.map(([k, t]) => chip('sexual', k, t, now?.sexual?.includes(k)))}</div>`, html`${REQUIRED} The mod, its page and its images. Pornography is not allowed: <a href="/policies/content#sexual">Content rules</a>.`)}`;
}

/** Files that a computer runs by itself, and why the mod has them. Hidden where there are none. */
export const programsBox = (files: string[] = [], reason = ''): Html => html`<div id="programs" ${attr('hidden', !files.length)}>${section('Executable files', html`<ul class="files" id="program-files">${files.map((f) => html`<li><code>${f}</code></li>`)}</ul><label class="field"><span>Why the mod needs them</span><textarea name="program_reason" rows="3" maxlength="500">${reason}</textarea></label>`, 'Required. The mod is labelled, and the files and the reason are shown on its page.')}</div>`;

// ---- the mod
export function categoryBox({ cats }: View, now = ''): Html {
  return section('Category', html`<select name="category" aria-label="Category">${option('', 'Select', now)}${cats.sections.map(([t, l]) => html`<optgroup label="${t}">${l.filter((x) => x.id !== 'packs').map((x) => html`${option(x.id, x.title, now)}${cats.parts(x.id).map((s) => option(s.id, `\u2003${s.title}`, now))}`)}</optgroup>`)}</select>`, REQUIRED);
}
/** The repository is the one that is named on the Mod DB, where there is one. */
export const sourceBox = (p: Partial<Project>): Html => html`${section('Source', html`<div class="chips" role="radiogroup" aria-label="Source">${SOURCES.map(([k, t]) => chip('source', k, t, p.source_access === k, 'radio'))}</div>${p.moddb_source_url ? html`<div class="line" id="repo" ${attr('hidden', p.source_access !== 'public')}><span>Repository URL</span><span>${outLink(p.moddb_source_url, p.moddb_source_url.replace(/^https:\/\//, ''))}</span></div>` : html`<label class="line" id="repo" ${attr('hidden', p.source_access !== 'public')}><span>Repository URL</span><input name="source_url" type="url" placeholder="https://" value="${p.source_url ?? ''}" maxlength="500"></label>`}`, html`${REQUIRED}${p.moddb_source_url && ' The repository is the one on the Mod DB.'}`)}
${section('Licence', html`<select name="licence" aria-label="Licence">${option('', 'Select', p.licence_spdx ?? '')}${LICENCES.map(([k, t]) => option(k, t, p.licence_spdx ?? ''))}</select>`, REQUIRED)}`;
/** Versions that are listed with the answers of an earlier one. The author confirms them, or answers anew below. */
export function carriedBox(to: string, l: Release[]): Html | false {
  const some = l.filter((r) => r.carried_from && r.state === 'public'); if (!some.length) return false;
  return html`<form class="ask confirm" method="post" action="${to}"><div>${[...Map.groupBy(some, (r) => r.carried_from!)].map(([from, rs]) => html`<p><b>${rs.map((r) => r.version).join(', ')}</b> ${rs.length > 1 ? 'have' : 'has'} the AI usage declared for ${from}.</p>`)}</div><button class="btn go">Confirm</button></form>`;
}

/** The button at the end. It works once nothing is missing. */
export const finish = (label: string, more: Part = ''): Html => html`<p class="act publish"><button class="btn go" data-publish disabled>${label}</button>${more}<span id="missing" role="status"></span></p>`;
/** The same for a form that opens with its answers in it. Out of sight until one has changed: publish.js then docks it at the bottom of the window. */
export const changes = (): Html => html`<div class="dock" id="dock" role="region" aria-label="Unsaved changes" hidden><button class="btn go" form="declare" data-publish disabled>Save</button><button type="button" class="btn" data-discard>Discard</button><span id="missing" role="status"></span></div>`;
