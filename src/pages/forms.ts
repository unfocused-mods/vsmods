// The parts of the forms for uploading, finishing and editing a mod. public/publish.js says what is still missing.
import { CODE, LICENCES, METHODS, methodsFor, PROVIDERS, QUESTIONS, SEXUAL, SOURCES } from '../catalogue/ai.ts';
import type { Disclosure, Project } from '../catalogue/project.ts';
import { isStrong } from '../auth/session.ts';
import { PUBLISHING, Refused, type Ctx } from '../http.ts';
import type { Db } from '../services.ts';
import { projectAt } from './mod.ts';
import { attr, chip, html, option, section, type Html, type Part, type View } from './parts.ts';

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

/** Files that a computer runs by itself, and why the mod has them. Hidden where there are none: publish.js fills it in after an upload. */
export const programsBox = (files: string[] = [], reason = ''): Html => html`<div id="programs" ${attr('hidden', !files.length)}>${section('Executable files', html`<ul class="files" id="program-files">${files.map((f) => html`<li><code>${f}</code></li>`)}</ul><label class="field"><span>Why the mod needs them</span><textarea name="program_reason" rows="3" maxlength="500">${reason}</textarea></label>`, 'Required. The mod is labelled, and the files and the reason are shown on its page.')}</div>`;

// ---- the mod
export const nameBox = (p?: Partial<Project>): Html => section('Name and summary', html`<label class="line"><span>Name</span><input name="name" value="${p?.name ?? ''}" maxlength="80"></label><label class="line"><span>Summary</span><input name="summary" value="${p?.summary ?? ''}" maxlength="160"></label>`, REQUIRED);
export function categoryBox({ cats }: View, now = ''): Html {
  return section('Category', html`<select name="category" aria-label="Category">${option('', 'Select', now)}${cats.sections.map(([t, l]) => html`<optgroup label="${t}">${l.filter((x) => x.id !== 'packs').map((x) => html`${option(x.id, x.title, now)}${cats.parts(x.id).map((s) => option(s.id, `\u2003${s.title}`, now))}`)}</optgroup>`)}</select>`, REQUIRED);
}
export const sourceBox = (p?: Partial<Project>): Html => html`${section('Source', html`<div class="chips" role="radiogroup" aria-label="Source">${SOURCES.map(([k, t]) => chip('source', k, t, p?.source_access === k, 'radio'))}</div><label class="line" id="repo" ${attr('hidden', p?.source_access !== 'public')}><span>Repository URL</span><input name="source_url" type="url" placeholder="https://" value="${p?.source_url ?? ''}" maxlength="500"></label>`, REQUIRED)}
${section('Licence', html`<select name="licence" aria-label="Licence">${option('', 'Select', p?.licence_spdx ?? '')}${LICENCES.map(([k, t]) => option(k, t, p?.licence_spdx ?? ''))}</select>`, REQUIRED)}`;
export const visibilityBox = (now = 'published', archived = false): Html => section('Visibility', html`<div class="chips" role="radiogroup" aria-label="Visibility">${[['published', 'Public'], ['unlisted', 'Unlisted'], ['private', 'Private'], ...(archived ? [['archived', 'Archived']] : [])].map(([k, t]) => chip('visibility', k!, t!, now === k, 'radio'))}</div>`);
/** Tags, description and links: none of them has to be filled in. */
export async function optionalBoxes(db: Db, p?: Partial<Project>): Promise<Html> {
  const tags = await db.all('select name from tags order by lower(name)'), line = (k: string, t: string, v: string | null | undefined) => html`<label class="line"><span>${t}</span><input name="${k}" type="url" value="${v ?? ''}" placeholder="https://" maxlength="500"></label>`;
  return html`${section('Tags', html`<div class="add"><input list="l-tags" placeholder="Tag" aria-label="Tag" autocomplete="off" data-adds="tag"><button type="button" class="btn" data-add="tag">Add</button></div><datalist id="l-tags">${tags.map((t) => html`<option value="${t.name}">`)}</datalist><div class="picked">${(p?.tags ?? []).map((t) => html`<label class="lim"><input type="checkbox" name="tag" value="${t}" checked hidden>${t}<span aria-hidden="true">×</span></label>`)}</div>`, 'Up to 12.')}
${section('Description', html`<div class="chips" role="radiogroup" aria-label="Format">${chip('format', 'markdown', 'Markdown', p?.body_format !== 'html', 'radio')}${chip('format', 'html', 'HTML', p?.body_format === 'html', 'radio')}</div><textarea name="body" rows="14" aria-label="Description">${p?.body ?? ''}</textarea>`)}
${section('Links', html`${line('issues_url', 'Issues', p?.issues_url)}${line('wiki_url', 'Wiki', p?.wiki_url)}${line('website_url', 'Website', p?.website_url)}${line('donate_url', 'Donate', p?.donate_url)}${line('video_url', 'YouTube video', p?.video_url)}`)}`;
}

// ---- the version
export async function gamesBox(db: Db, now: string[] = []): Promise<Html> {
  const all = await db.all("select version, line, stable from game_versions where version_key[1:2] >= '{1,18}' or version = any ($1::text[]) order by version_key desc", [now]), lines = [...Map.groupBy(all, (v) => v.line as string)];
  const block = ([line, l]: [string, typeof all]) => html`<fieldset class="line-set"><legend>${line}</legend><div class="chips">${l.filter((v) => v.stable || now.includes(v.version) || l.every((x) => !x.stable)).map((v) => chip('game', v.version, v.version, now.includes(v.version)))}</div></fieldset>`, older = lines.slice(2);
  return section('Game version', html`<div id="games">${lines.slice(0, 2).map(block)}<details ${attr('open', older.some(([, l]) => l.some((v) => now.includes(v.version))))}><summary>Older</summary>${older.map(block)}</details></div>`, REQUIRED);
}
export const changelogBox = (now = ''): Html => section('Changelog', html`<textarea name="changelog" rows="6" maxlength="50000" aria-label="Changelog">${now}</textarea>`, 'Markdown.');

/** The button at the end. It works once nothing is missing. */
export const finish = (label: string, more: Part = ''): Html => html`<p class="act publish"><button class="btn go" data-publish disabled>${label}</button>${more}<span id="missing" role="status"></span></p>`;
/** The same for a form that opens with its answers in it. Out of sight until one has changed: publish.js then docks it at the bottom of the window. */
export const changes = (): Html => html`<div class="dock" id="dock" role="region" aria-label="Unsaved changes" hidden><button class="btn go" form="declare" data-publish disabled>Save</button><button type="button" class="btn" data-discard>Discard</button><span id="missing" role="status"></span></div>`;
/** Where the files of a mod from the Mod DB are. */
export const FILES = [['here', 'Copy to vsmods'], ['there', 'Leave on the Mod DB']] as const, FILES_NOTE = 'Files left on the Mod DB: downloads here are passed on to it. A version that is removed there cannot be downloaded here.';
export const filesPick = (there: boolean): Html => html`<select name="files">${FILES.map(([k, t]) => html`<option value="${k}" ${attr('selected', there === (k === 'there'))}>${t}</option>`)}</select>`;
/** Undefined: nothing was asked. */
export function readFiles(f: FormData): boolean | undefined { const v = f.get('files'); if (v === null) return undefined; if (!FILES.some(([k]) => k === v)) throw new Refused('Files has no answer.'); return v === 'there'; }
