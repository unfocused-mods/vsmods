import { Hono } from 'hono';
import { OBJECTS, type Shape, type Shapes } from '../api/answers.ts';
import { TOOLS } from '../api/mcp.ts';
import { ENDPOINTS, GAME, GAME_TEXT, RESOURCES, RULES, type Endpoint, type Param } from '../api/reference.ts';
import type { Field, Fields } from '../api/shape.ts';
import { SCOPES } from '../auth/access.ts';
import { LICENCES, METHODS, PROVIDERS, QUESTIONS } from '../catalogue/ai.ts';
import { OFTEN, PROGRAM, type App } from '../http.ts';
import { page } from './layout.ts';
import { html, link, titled, type Html } from './parts.ts';

export const reference = new Hono<App>();
const kind = (p: Param) => (Array.isArray(p.type) ? html`${p.type.map((x, i) => html`${i > 0 && ' '}<code>${x}</code>`)}` : p.type === '1' ? html`<code>1</code>` : p.type === 'date' ? '2026-12-31' : p.type === 'number' ? 'Number' : 'Text');
const table = (heads: string[], rows: (Html | string)[][]) => html`<div class="scroll"><table class="api-table"><thead><tr>${heads.map((h) => html`<th>${h}</th>`)}</tr></thead><tbody>${rows.map((r) => html`<tr>${r.map((x, i) => html`<td ${i > 0 && i < r.length - 1 && html`data-th="${heads[i]}"`}>${x}</td>`)}</tr>`)}</tbody></table></div>`;

const codes = (l: readonly string[]): Html => html`${l.map((x, i) => html`${i > 0 && ' '}<code>${x}</code>`)}`;
/** A table does not repeat what has one of its own. */
const elsewhere = (k: string, f: Shape): Html | false => (k === 'disclosure' && !f.of || k === 'answers' ? html`<a href="#disclosure">Object</a>` : k === 'licence' && f.enum!.includes('MIT') && html`<a href="#licences">SPDX</a>`), object = (k: string): Html => html`<a href="#object-${k.toLowerCase()}">${k}</a>`;
const holds = (f: Shape): Html | string => (f.type === 'array' ? html`List of ${f.items!.enum || f.items!.of ? holds(f.items!) : { integer: 'numbers', object: 'objects' }[f.items!.type as string] ?? 'texts'}` : f.of ? object(f.of) : f.enum ? codes(f.enum) : f.type === 'boolean' ? codes(['true', 'false']) : f.format ? (f.format === 'uri' ? 'Address' : 'Time') : f.type === 'integer' ? 'Number' : f.type === 'object' ? 'Object' : 'Text');
const value = (k: string, f: Shape): Html => { const to = elsewhere(k, f); return html`${to || holds(f)}${f.nullable && html`${f.enum && !to ? '' : ' or'} <code>null</code>`}`; };
/** What is answered. Those inside an object are written with a point, and those inside each of a list with []. */
const answered = (l: Shapes, at = ''): (Html | string)[][] => Object.entries(l).flatMap(([k, f]) => { const list = f.type === 'array', in_ = (list ? f.items! : f).properties, row = [html`<code>${at}${k}</code>`, value(k, f), f.description ?? '']; return in_ && k !== 'answers' ? [...(f.description || f.nullable || list ? [row] : []), ...answered(in_, `${at}${k}${list ? '[]' : ''}.`)] : [row]; });
/** Those inside an object are written with a point. What an author declares has a table of its own. */
const lines = (e: Endpoint): (Html | string)[][] => Object.entries(e.body ?? {}).flatMap(([k, f]) => [[k, f, e.required!.includes(k)] as const, ...(k === 'disclosure' ? [] : Object.entries(f.properties ?? {}).map(([x, g]) => [`${k}.${x}`, g, !!f.required?.includes(x)] as const))]).map(([k, f, must]) => [html`<code>${k}</code>${must && html` <small>required</small>`}`, value(k, f), f.description]);
/** The arguments of a tool, and in brackets what each can be where that is fixed. */
const values = (k: string, f: Field): Html | string => { const l = f.enum ?? f.items?.enum; return elsewhere(k, f) || (l ? l.join(', ') : Object.entries(f.properties ?? {}).filter(([, g]) => g.enum).map(([x, g]) => `${x}: ${g.enum!.join(', ')}`).join('. ')); };
const args = (l: Fields): Html => html`${Object.entries(l).map(([k, f], i) => { const v = values(k, f); return html`${i > 0 && ' '}<code>${k}</code>${v && html` (${v})`}`; })}`;
const index = (l: Endpoint[]): Html => html`<ul class="ends">${l.map((e) => html`<li><b>${e.method}</b><a href="#${anchor(e)}">${e.path.replace('/api/v1', '')}</a></li>`)}</ul>`;
const anchor = (e: Endpoint): string => `${e.method === 'GET' ? '' : `${e.method.toLowerCase()}-`}${e.path.replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '')}`;

const LIMITED: Record<keyof typeof OFTEN, string> = { upload: 'Uploads', publish: 'New mods and versions', image: 'Images', edit: 'Edits of mods, versions and images', comment: 'Comments, new and edited', follow: 'Follow and unfollow' };
const REQUESTS: Record<keyof typeof PROGRAM, string> = { api: 'REST API', mcp: 'MCP', game: 'Endpoints of the game, for an IP address', file: 'Downloads, for an IP address', page: 'Pages of the site, for an IP address', picture: 'Images and zip files, for an IP address' };
const often = (k: keyof typeof OFTEN): string => { const [n, s] = OFTEN[k]; return `${n} ${s === 3600 ? 'an hour' : `in ${s / 60} minutes`}`; };
reference.get('/api', async (c) => {
  const s = c.get('s'), at = s.config.origin, top = await s.db.one("select coalesce(m.spelled, m.identifier) as mod, u.handle::text as user, r.version from mod_ids m join projects p using (project_id) join users u on u.user_id = p.owner_id join releases r on r.release_id = p.current_release where p.status = 'published' and p.labels & (3::bigint << 44) = 0 order by p.downloads desc limit 1"), fill = (t: string) => t.replace('{mod}', top?.mod ?? 'examplemod').replace('{version}', top?.version ?? '1.0.0').replace('{user}', top?.user ?? 'example');
  return page(c, { title: 'API', cls: 'api', main: html`${titled('API', html`<a class="btn" href="/api/v1/openapi.json">OpenAPI document</a>`)}
<p class="intro">JSON over HTTPS. Reading needs no token.</p>
<h2 id="access">Access</h2><p>What belongs to an account, and everything that changes something, needs a token:</p><pre><code>Authorization: Bearer vsmods_pat_…</code></pre>
${table(['For', 'Use'], [['Your own scripts', html`A token from ${link('/account/access', 'Tokens and apps')}`], ['A GitHub workflow', 'No stored token. Edit mod, Publish from GitHub'], ['An app that others use', html`OAuth 2.1 with PKCE: <a href="/.well-known/oauth-authorization-server"><code>/.well-known/oauth-authorization-server</code></a>. <code>client_id</code> is the address of the app’s <a href="https://datatracker.ietf.org/doc/draft-ietf-oauth-client-id-metadata-document/" rel="noopener">client metadata document</a>, or comes from <code>/oauth/register</code>. An access token lasts an hour`]])}
${table(['Permission', 'Name', 'Allows'], SCOPES.map(([k, t, about]) => [html`<code>${k}</code>`, t, about]))}
<p>Deleting a mod, its team and its ownership, and everything under Security can only be changed on the site.</p>
<p>What the token of an app works for depends on the parameter <code>resource</code> of <code>/oauth/authorize</code>. <code>/oauth/token</code> takes the same one, or none.</p>${table(['resource', 'The token works for'], RESOURCES(at).map(([k, t]) => [k.startsWith('http') ? html`<code>${k}</code>` : k, t]))}
<h2 id="endpoints">Endpoints</h2>${index(ENDPOINTS.filter((e) => !e.scopes && e.method === 'GET'))}<h3>With a token</h3>${index(ENDPOINTS.filter((e) => e.scopes || e.method !== 'GET'))}<p>${link('#objects', 'Objects')}. ${link('#mcp', 'MCP')}. ${link('#disclosure', 'Disclosure')}. ${link('#licences', 'Licences')}. ${link('#pages', 'Pages')}. ${link('#errors', 'Errors')}. ${link('#limits', 'Limits')}. ${link('#game', 'Game')}.</p>
${ENDPOINTS.map((e) => html`<h2 id="${anchor(e)}"><span class="verb">${e.method}</span>${e.path}</h2><p>${e.about}${e.scopes && html` ${e.scopes.length ? html`Permission: ${codes(e.scopes)}.` : 'Any token.'}`}</p>
${e.params.length > 0 && table(['Parameter', 'Value', 'Description'], e.params.map((p) => [html`<code>${p.name}</code>${p.many && html` <small>repeatable</small>`}`, kind(p), p.about]))}${e.body && table(['Field', 'Value', 'Description'], lines(e))}${typeof e.answer === 'string' ? html`<p>Answer: ${object(e.answer)}.</p>` : e.answer && html`<p>Answer:</p>${table(['Field', 'Value', 'Description'], answered(e.answer))}`}
${e.example && html`<p><a href="${fill(e.example)}"><code>${fill(e.example)}</code></a></p>`}`)}
<h2 id="objects">Objects</h2><p>${RULES}</p><p>${Object.keys(OBJECTS).map((k) => html`${object(k)}. `)}</p>
${Object.entries(OBJECTS).map(([k, o]) => html`<h3 id="object-${k.toLowerCase()}">${k}</h3><p>${o.about}${o.from && html` Everything in ${object(o.from)}, and:`}</p>${table(['Field', 'Value', 'Description'], answered(o.fields))}`)}
<h2 id="disclosure">Disclosure</h2><p>AI usage of a version. The same object as in the answers for a mod or a version. Every part needs an answer. <code>providers</code> is required when AI was used: ${codes(PROVIDERS.filter(([k]) => k !== 'other').map(([k]) => k))}, or the name of another.</p><pre><code>${JSON.stringify({ code: 'majority_human', answers: Object.fromEntries(QUESTIONS.map((q) => [`${q.category}.${q.place}`, [q.place === 'translations' ? 'generated' : 'none']])), providers: ['anthropic'], notes: '' }, null, 2).replace(/\[\s+("\w+")\s+\]/g, '[$1]')}</code></pre>
<p>Code: ${codes(['none', 'majority_human', 'majority_ai', 'entirely_ai'])}. Each part: ${codes(METHODS.map(([k]) => k))}, text without <code>llm_tools</code>.</p>
<h2 id="licences">Licences</h2><p>${codes(LICENCES.map(([k]) => k))}</p>
<h2 id="pages">Pages</h2><p><code>/api/v1/mods</code> has 20 on a page and 100 at most, <code>/api/v1/mods/{mod}/comments</code> the same in threads. Nothing else has pages. With <code>thread</code>, the pages are of the replies in that thread.</p>
<h2 id="errors">Errors</h2><pre><code>HTTP 404
{ "error": "Mod not found" }</code></pre><p>400 invalid request. 401 no token, or one that does not work. 403 not allowed. 404 not found. 409 it does not fit what is there. 413 too large. 429 too many requests: the header <code>Retry-After</code> says how many seconds to wait.</p>
<h2 id="limits">Limits</h2><p>Requests with a token count for the account, and the others for the IP address. All addresses of one IPv6 /64 network count as one.</p>${table(['Requests', 'Limit'], Object.entries(REQUESTS).map(([k, t]) => [t, `${PROGRAM[k as keyof typeof PROGRAM].toLocaleString('en')} a minute`]))}<p>For one account, in the API, MCP and on the site together:</p>${table(['What', 'Limit'], [...Object.entries(LIMITED).map(([k, t]) => [t, often(k as keyof typeof OFTEN)])])}
<h2 id="mcp">MCP</h2><pre><code>${at}/mcp</code></pre><p>Streamable HTTP. Searching and reading needs no sign-in. For the rest, the assistant opens a page here where you connect it, or sends a token in the header above. Protocol versions 2026-07-28, 2025-11-25, 2025-06-18 and 2025-03-26. <code>search_mods</code> has 10 on a page and 50 at most.</p>
${table(['Tool', 'Arguments', 'Description'], TOOLS.map((t) => [html`<code>${t.name}</code>`, args(t.properties), html`${t.description}${!!t.scopes?.length && html` ${codes(t.scopes)}`}`]))}
<h2 id="signatures">Signatures</h2><p>Every file is signed with Ed25519. The signature is over this text, with a line feed after each line:</p><pre><code>vsmods release 1
{mod ID, lower-case}
{version}
any
{SHA-256 of the file, lower-case hex}
</code></pre><p><code>signature</code> and the key at <a href="/api/v1/keys"><code>/api/v1/keys</code></a> are base64url.</p>
<h2 id="game">Game</h2><p>The endpoints Vintage Story uses, in the official Mod DB’s format. For programs already written for it. ${GAME_TEXT}</p>${table(['Endpoint', 'Description'], GAME.map(([p, t]) => [html`<code>${p}</code>`, t]))}` });
});
