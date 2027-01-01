import { Hono } from 'hono';
import { TOOLS } from '../api/mcp.ts';
import { ENDPOINTS, GAME, type Param } from '../api/reference.ts';
import type { App } from '../http.ts';
import { page } from './layout.ts';
import { html, titled, type Html } from './parts.ts';

export const reference = new Hono<App>();
const kind = (p: Param) => (Array.isArray(p.type) ? html`${p.type.map((x, i) => html`${i > 0 && ' '}<code>${x}</code>`)}` : p.type === '1' ? html`<code>1</code>` : p.type === 'date' ? '2026-12-31' : p.type === 'number' ? 'Number' : 'Text');
const table = (heads: string[], rows: (Html | string)[][]) => html`<div class="scroll"><table class="api-table"><thead><tr>${heads.map((h) => html`<th>${h}</th>`)}</tr></thead><tbody>${rows.map((r) => html`<tr>${r.map((x, i) => html`<td ${i > 0 && i < r.length - 1 && html`data-th="${heads[i]}"`}>${x}</td>`)}</tr>`)}</tbody></table></div>`;

reference.get('/api', async (c) => {
  const s = c.get('s'), at = s.config.origin, mod = (await s.db.one("select coalesce(m.spelled, m.identifier) as identifier from mod_ids m join projects p using (project_id) where p.status = 'published' and p.labels & (3::bigint << 44) = 0 order by p.downloads desc limit 1"))?.identifier ?? 'examplemod';
  return page(c, { title: 'API', cls: 'api', main: html`${titled('API', html`<a class="btn" href="/api/v1/openapi.json">OpenAPI document</a>`)}
<p class="intro">Read only. No key. JSON over HTTPS. 300 requests a minute.</p>
${ENDPOINTS.map((e) => html`<h2 id="${e.path.replace(/[^a-z0-9]+/g, '-').slice(1)}"><span class="verb">GET</span>${e.path}</h2><p>${e.about}</p>
${e.params.length > 0 && table(['Parameter', 'Value', 'Description'], e.params.map((p) => [html`<code>${p.name}</code>${p.many && html` <small>repeatable</small>`}`, kind(p), p.about]))}
<p><a href="${e.example.replace('{mod}', mod)}"><code>${e.example.replace('{mod}', mod)}</code></a></p>`)}
<h2 id="errors">Errors</h2><pre><code>HTTP 404
{ "error": "Mod not found" }</code></pre><p>400 invalid request. 404 not found. 429 too many requests.</p>
<h2 id="mcp">MCP</h2><pre><code>${at}/mcp</code></pre><p>Streamable HTTP. No sign-in. Protocol versions 2026-07-28, 2025-11-25, 2025-06-18 and 2025-03-26.</p>
${table(['Tool', 'Arguments', 'Description'], TOOLS.map((t) => [html`<code>${t.name}</code>`, html`${Object.keys(t.properties).map((k, i) => html`${i > 0 && ' '}<code>${k}</code>`)}`, t.description]))}
<h2 id="signatures">Signatures</h2><p>Every file is signed with Ed25519. The signature is over this text, with a line feed after each line:</p><pre><code>vsmods release 1
{mod ID, lower-case}
{version}
any
{SHA-256 of the file, lower-case hex}
</code></pre><p><code>signature</code> and the key at <a href="/api/v1/keys"><code>/api/v1/keys</code></a> are base64url.</p>
<h2 id="game">Game</h2><p>The endpoints Vintage Story uses, in the official Mod DB’s format. For programs already written for it.</p>${table(['Endpoint', 'Description'], GAME.map(([p, t]) => [html`<code>${p}</code>`, t]))}` });
});
