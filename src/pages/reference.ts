import { Hono } from 'hono';
import { TOOLS } from '../api/mcp.ts';
import { ENDPOINTS, GAME, type Endpoint, type Param } from '../api/reference.ts';
import type { Field } from '../api/shape.ts';
import { SCOPES } from '../auth/access.ts';
import { LICENCES, METHODS, PROVIDERS, QUESTIONS } from '../catalogue/ai.ts';
import { OFTEN, type App } from '../http.ts';
import { page } from './layout.ts';
import { html, link, titled, type Html } from './parts.ts';

export const reference = new Hono<App>();
const kind = (p: Param) => (Array.isArray(p.type) ? html`${p.type.map((x, i) => html`${i > 0 && ' '}<code>${x}</code>`)}` : p.type === '1' ? html`<code>1</code>` : p.type === 'date' ? '2026-12-31' : p.type === 'number' ? 'Number' : 'Text');
const table = (heads: string[], rows: (Html | string)[][]) => html`<div class="scroll"><table class="api-table"><thead><tr>${heads.map((h) => html`<th>${h}</th>`)}</tr></thead><tbody>${rows.map((r) => html`<tr>${r.map((x, i) => html`<td ${i > 0 && i < r.length - 1 && html`data-th="${heads[i]}"`}>${x}</td>`)}</tr>`)}</tbody></table></div>`;

const codes = (l: readonly string[]): Html => html`${l.map((x, i) => html`${i > 0 && ' '}<code>${x}</code>`)}`;
const holds = (f: Field): Html | string => (f.enum ? codes(f.enum) : f.items?.enum ? codes(f.items.enum) : f.type === 'array' ? (f.items?.type === 'integer' ? 'Numbers' : 'Texts') : f.type === 'boolean' ? codes(['true', 'false']) : f.type === 'integer' ? 'Number' : f.type === 'object' ? 'Object' : 'Text');
/** Those inside an object are written with a point. What an author declares has a table of its own. */
const lines = (e: Endpoint): (Html | string)[][] => Object.entries(e.body ?? {}).flatMap(([k, f]) => [[k, f, e.required!.includes(k)] as const, ...(k === 'disclosure' ? [] : Object.entries(f.properties ?? {}).map(([x, g]) => [`${k}.${x}`, g, !!f.required?.includes(x)] as const))]).map(([k, f, must]) => [html`<code>${k}</code>${must && html` <small>required</small>`}`, k === 'disclosure' ? html`<a href="#disclosure">Object</a>` : k === 'licence' ? html`<a href="#licences">SPDX</a>` : holds(f), f.description]);
const index = (l: Endpoint[]): Html => html`<ul class="ends">${l.map((e) => html`<li><b>${e.method}</b><a href="#${anchor(e)}">${e.path.replace('/api/v1', '')}</a></li>`)}</ul>`;
const anchor = (e: Endpoint): string => `${e.method === 'GET' ? '' : `${e.method.toLowerCase()}-`}${e.path.replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '')}`;

const LIMITED: Record<keyof typeof OFTEN, string> = { upload: 'Uploads', publish: 'New mods and versions', image: 'Images', edit: 'Edits', comment: 'Comments', follow: 'Follow and unfollow' };
const often = (k: keyof typeof OFTEN): string => { const [n, s] = OFTEN[k]; return `${n} ${s === 3600 ? 'an hour' : `in ${s / 60} minutes`}`; };
reference.get('/api', async (c) => {
  const s = c.get('s'), at = s.config.origin, top = await s.db.one("select coalesce(m.spelled, m.identifier) as mod, u.handle::text as user, r.version from mod_ids m join projects p using (project_id) join users u on u.user_id = p.owner_id join releases r on r.release_id = p.current_release where p.status = 'published' and p.labels & (3::bigint << 44) = 0 order by p.downloads desc limit 1"), fill = (t: string) => t.replace('{mod}', top?.mod ?? 'examplemod').replace('{version}', top?.version ?? '1.0.0').replace('{user}', top?.user ?? 'example');
  return page(c, { title: 'API', cls: 'api', main: html`${titled('API', html`<a class="btn" href="/api/v1/openapi.json">OpenAPI document</a>`)}
<p class="intro">JSON over HTTPS. 300 requests a minute. Reading needs no token.</p>
<h2 id="access">Access</h2><p>What belongs to an account, and everything that changes something, needs a token:</p><pre><code>Authorization: Bearer vsmods_pat_…</code></pre>
${table(['For', 'Use'], [['Your own scripts', html`A token from ${link('/account/access', 'Tokens and apps')}`], ['A GitHub workflow', 'No stored token. Edit mod, Publish from GitHub'], ['An app that others use', html`OAuth 2.1 with PKCE: <a href="/.well-known/oauth-authorization-server"><code>/.well-known/oauth-authorization-server</code></a>. <code>client_id</code> is the address of the app’s <a href="https://datatracker.ietf.org/doc/draft-ietf-oauth-client-id-metadata-document/" rel="noopener">client metadata document</a>, or comes from <code>/oauth/register</code>. An access token lasts an hour`]])}
${table(['Permission', 'Name', 'Allows'], SCOPES.map(([k, t, about]) => [html`<code>${k}</code>`, t, about]))}
<p>Deleting a mod, its team and its ownership, and everything under Security can only be changed on the site.</p>
<h2 id="endpoints">Endpoints</h2>${index(ENDPOINTS.filter((e) => !e.scopes && e.method === 'GET'))}<h3>With a token</h3>${index(ENDPOINTS.filter((e) => e.scopes || e.method !== 'GET'))}<p>${link('#mcp', 'MCP')}. ${link('#disclosure', 'Disclosure')}. ${link('#licences', 'Licences')}. ${link('#pages', 'Pages')}. ${link('#errors', 'Errors')}. ${link('#limits', 'Limits')}. ${link('#game', 'Game')}.</p>
${ENDPOINTS.map((e) => html`<h2 id="${anchor(e)}"><span class="verb">${e.method}</span>${e.path}</h2><p>${e.about}${e.scopes && html` ${e.scopes.length ? html`Permission: ${codes(e.scopes)}.` : 'Any token.'}`}</p>
${e.params.length > 0 && table(['Parameter', 'Value', 'Description'], e.params.map((p) => [html`<code>${p.name}</code>${p.many && html` <small>repeatable</small>`}`, kind(p), p.about]))}${e.body && table(['Field', 'Value', 'Description'], lines(e))}
${e.example && html`<p><a href="${fill(e.example)}"><code>${fill(e.example)}</code></a></p>`}`)}
<h2 id="disclosure">Disclosure</h2><p>AI usage of a version. The same object as in the answers for a mod or a version. Every part needs an answer. <code>providers</code> is required when AI was used: ${codes(PROVIDERS.filter(([k]) => k !== 'other').map(([k]) => k))}, or the name of another.</p><pre><code>${JSON.stringify({ code: 'majority_human', answers: Object.fromEntries(QUESTIONS.map((q) => [`${q.category}.${q.place}`, [q.place === 'translations' ? 'generated' : 'none']])), providers: ['anthropic'], notes: '' }, null, 2).replace(/\[\s+("\w+")\s+\]/g, '[$1]')}</code></pre>
<p>Code: ${codes(['none', 'majority_human', 'majority_ai', 'entirely_ai'])}. Each part: ${codes(METHODS.map(([k]) => k))}, text without <code>llm_tools</code>.</p>
<h2 id="licences">Licences</h2><p>${codes(LICENCES.map(([k]) => k))}</p>
<h2 id="pages">Pages</h2><p><code>/api/v1/mods</code> has 20 on a page and 100 at most, <code>/api/v1/mods/{mod}/comments</code> the same in threads, and the tool <code>search_mods</code> 10 and 50. Everything else comes whole.</p>
<h2 id="errors">Errors</h2><pre><code>HTTP 404
{ "error": "Mod not found" }</code></pre><p>400 invalid request. 401 no token, or one that does not work. 403 not allowed. 404 not found. 409 it does not fit what is there. 413 too large. 429 too many requests.</p>
<h2 id="limits">Limits</h2><p>All requests: 300 a minute from one IP address. For one account, in the API, MCP and on the site together:</p>${table(['What', 'Limit'], [...Object.entries(LIMITED).map(([k, t]) => [t, often(k as keyof typeof OFTEN)])])}
<h2 id="mcp">MCP</h2><pre><code>${at}/mcp</code></pre><p>Streamable HTTP. Searching and reading needs no sign-in. For the rest, the assistant opens a page here where you connect it, or sends a token in the header above. Protocol versions 2026-07-28, 2025-11-25, 2025-06-18 and 2025-03-26.</p>
${table(['Tool', 'Arguments', 'Description'], TOOLS.map((t) => [html`<code>${t.name}</code>`, codes(Object.keys(t.properties)), html`${t.description}${!!t.scopes?.length && html` ${codes(t.scopes)}`}`]))}
<h2 id="signatures">Signatures</h2><p>Every file is signed with Ed25519. The signature is over this text, with a line feed after each line:</p><pre><code>vsmods release 1
{mod ID, lower-case}
{version}
any
{SHA-256 of the file, lower-case hex}
</code></pre><p><code>signature</code> and the key at <a href="/api/v1/keys"><code>/api/v1/keys</code></a> are base64url.</p>
<h2 id="game">Game</h2><p>The endpoints Vintage Story uses, in the official Mod DB’s format. For programs already written for it.</p>${table(['Endpoint', 'Description'], GAME.map(([p, t]) => [html`<code>${p}</code>`, t]))}` });
});
