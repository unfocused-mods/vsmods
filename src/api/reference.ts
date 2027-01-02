// The API's reference. The page at /api, the OpenAPI document and the tests all read it, so an endpoint cannot be there without being described.
import { AI_PARTS, AI_TICKS } from '../catalogue/ai.ts';
import { SCOPES, type Scope } from '../auth/access.ts';
import { every, KINDS, LICENCE_GROUPS, SIDES, SORTS } from '../catalogue/query.ts';
import { ANSWERS, refTo, SCHEMAS, schemaOf, type Shapes } from './answers.ts';
import { OPERATIONS, type Operation } from './operations.ts';
import type { Field, Fields } from './shape.ts';

export interface Param { name: string; in?: 'path' | 'query'; type: 'text' | 'number' | 'date' | '1' | readonly string[]; many?: boolean; about: string }
export interface Endpoint { method: string; path: string; about: string; params: Param[]; /** What the token has to allow. Nothing: no token. */ scopes?: Scope[]; body?: Fields; required?: readonly string[]; /** The body is a file of this type. */ file?: string; created?: boolean; /** One of OBJECTS, or fields of its own. */ answer?: string | Shapes; example?: string; errors?: string }

const keys = (l: readonly (readonly [string, ...unknown[]])[]) => l.map(([k]) => k);
const ID: Param = { name: 'mod', in: 'path', type: 'text', about: 'Mod ID or slug.' };
const SEARCH: Param[] = [
  { name: 'q', type: 'text', about: 'Words. Also: "exact phrase", -word, tag:Food, by:name.' }, { name: 'not', type: 'text', about: 'Words to exclude.' }, { name: 'in', type: ['name', 'summary', 'author'], about: 'Search one field.' },
  { name: 'v', type: 'text', many: true, about: 'Game version line, for example 1.22.' }, { name: 'allv', type: '1', about: 'Match every v, not any.' },
  { name: 'cat', type: 'text', many: true, about: 'Category ID.' }, { name: 'tag', type: 'text', many: true, about: 'Tag.' }, { name: 'any', type: '1', about: 'Match any tag, not every tag.' }, { name: 'notag', type: 'text', many: true, about: 'Tag to exclude.' },
  { name: 'by', type: 'text', many: true, about: 'Author.' }, { name: 'noby', type: 'text', many: true, about: 'Author to exclude.' }, { name: 'side', type: keys(SIDES), many: true, about: 'Where the mod runs.' }, { name: 'kind', type: keys(KINDS), many: true, about: 'Type of project.' },
  { name: 'noai', type: '1', about: 'No AI anywhere.' }, ...AI_PARTS.map((k): Param => ({ name: k, type: every(k), many: true, about: `AI usage allowed in ${AI_TICKS[k].title.replace(/^[A-Z](?=[a-z])/, (x) => x.toLowerCase())}. A mod with any other is left out.` })),
  { name: 'sexual', type: every('sexual'), many: true, about: 'Sexual content allowed. Default: none.' }, { name: 'source', type: every('source'), many: true, about: 'Source access.' }, { name: 'licence', type: keys(LICENCE_GROUPS), many: true, about: 'Licence group.' },
  { name: 'min', type: 'number', about: 'Minimum downloads.' }, { name: 'max', type: 'number', about: 'Maximum downloads.' }, { name: 'followers', type: 'number', about: 'Minimum followers.' }, { name: 'comments', type: 'number', about: 'Minimum comments.' },
  { name: 'updated', type: 'number', about: 'Updated in the last n days.' }, { name: 'stale', type: 'number', about: 'Not updated in the last n days.' }, { name: 'after', type: 'date', about: 'Published on or after.' }, { name: 'before', type: 'date', about: 'Published on or before.' },
  { name: 'image', type: '1', about: 'Has a thumbnail.' }, { name: 'status', type: every('status'), many: true, about: 'Default: current.' },
  { name: 'sort', type: keys(SORTS), about: 'Default: relevance with q, otherwise downloads.' }, { name: 'limit', type: 'number', about: '1 to 100. Default 20.' }, { name: 'page', type: 'number', about: 'Default 1.' },
];
/** `tool`: the tool that does the same and is not in OPERATIONS. */
const ENDS: (Omit<Endpoint, 'method'> & { tool?: string })[] = [
  { path: '/api/v1/mods', tool: 'search_mods', about: 'Search mods.', params: SEARCH, example: '/api/v1/mods?q=lantern&v=1.22&limit=2', errors: '400 for an unknown parameter or an invalid value.' },
  { path: '/api/v1/mods/{mod}', tool: 'get_mod', about: 'One mod, with its description, team, AI disclosure, executable files and latest version.', params: [ID, { name: 'v', type: 'text', about: 'Game version line for latest, for example 1.22.' }], example: '/api/v1/mods/{mod}', errors: '404 if there is no such mod.' },
  { path: '/api/v1/mods/{mod}/versions', tool: 'get_versions', about: 'Every version, newest first, with files, checksums and dependencies.', params: [ID], example: '/api/v1/mods/{mod}/versions', errors: '404 if there is no such mod.' },
  { path: '/api/v1/categories', tool: 'list_categories', about: 'Categories.', params: [], example: '/api/v1/categories' },
  { path: '/api/v1/tags', tool: 'list_categories', about: 'Tags.', params: [], example: '/api/v1/tags' },
  { path: '/api/v1/game-versions', tool: 'list_game_versions', about: 'Game versions, newest first.', params: [], example: '/api/v1/game-versions' },
  { path: '/api/v1/keys', about: 'Public keys for file signatures.', params: [], example: '/api/v1/keys' },
];
// The descriptions are shared with MCP and name other operations by their tool. Here each becomes its address. Of several for one tool, the one called like the field is meant, or else the first.
const short = (path: string): string => path.replace('/api/v1', ''), ADDRESSES = [...ENDS.map((e) => [e.tool, `GET ${short(e.path)}`] as const), ...OPERATIONS.filter((o) => o.path).map((o) => [o.name, `${o.method} ${o.path}`] as const)];
const inRest = (t: string, field = ''): string => t.replace(/[a-z]+(_[a-z]+)+/g, (w) => { const l = ADDRESSES.filter(([tool]) => tool === w).map(([, at]) => at); return l.find((at) => at.endsWith(`/${field}`)) ?? l[0] ?? w; });
const fieldInRest = (k: string, f: Field): Field => ({ ...f, description: inRest(f.description, k), ...(f.properties ? { properties: inRestAll(f.properties) } : {}) }), inRestAll = (l: Fields): Fields => Object.fromEntries(Object.entries(l).map(([k, f]) => [k, fieldInRest(k, f)]));
const asParam = (o: Operation, k: string, f: Field): Param => ({ name: k, in: o.path.includes(`{${k}}`) ? 'path' : 'query', type: f.enum ?? (f.type === 'integer' ? 'number' : f.type === 'boolean' ? '1' : 'text'), about: f.description });
/** What is not in the address is in the body, where there is one. */
const asEndpoint = (o: Operation): Endpoint => {
  const all = Object.entries(inRestAll(o.fields)), query = o.method === 'GET' || o.method === 'DELETE' || !!o.file, params = all.filter(([k]) => query || o.path.includes(`{${k}}`)), body = all.filter((x) => !params.includes(x));
  return { method: o.method, path: `/api/v1${o.path}`, about: inRest(o.about), params: params.map(([k, f]) => asParam(o, k, f)), ...(o.token || o.scopes ? { scopes: o.scopes ?? [] } : {}), ...(body.length ? { body: Object.fromEntries(body) } : {}), required: (o.required ?? []).filter((k) => body.some(([b]) => b === k)), ...(o.file ? { file: o.file } : {}), ...(o.created ? { created: true } : {}), ...(o.example ? { example: o.example } : {}), ...(o.errors ? { errors: o.errors } : {}) };
};
const MORE = OPERATIONS.filter((o) => o.path).map(asEndpoint), isOpen = (e: Endpoint): boolean => !e.scopes && e.method === 'GET';
export const ENDPOINTS: Endpoint[] = [...ENDS.slice(0, 3).map((e) => ({ method: 'GET', ...e })), ...MORE.filter(isOpen), ...ENDS.slice(3).map((e) => ({ method: 'GET', ...e })), ...MORE.filter((e) => !isOpen(e))].map((e) => ({ ...e, answer: ANSWERS[`${e.method} ${short(e.path)}`] }));
/** What `resource` does, in the words of the page and of the OpenAPI document. */
export const RESOURCES = (origin: string): [string, string][] => [['Left out', 'The REST API and MCP'], [origin, 'The REST API and MCP'], [`${origin}/mcp`, 'MCP only']];
/** What the game itself asks for, in the official site's format. */
export const GAME: [string, string][] = [
  ['/api/v2/mods/install-information?gv={version}&ids={ids}', 'File to install for each mod ID.'], ['/api/gameversions', 'Game versions.'], ['/api/mods', 'Search.'], ['/api/mod/{id}', 'One mod.'],
];

/** What holds for every answer. */
export const RULES = 'Every field is always there. Times are UTC, for example 2026-12-31T12:00:00.000Z. New fields can come at any time: ignore those you do not know.';
export const GAME_TEXT = 'In the answer of /api/mod/{id}, text is the description as HTML. What its author wrote is in it exactly as it was written, so clean it before you show it.';

export function openApi(origin: string): object {
  const schema = (p: Param) => { const one = Array.isArray(p.type) ? { type: 'string', enum: p.type } : p.type === 'number' ? { type: 'integer', minimum: 1 } : p.type === 'date' ? { type: 'string', format: 'date' } : p.type === '1' ? { type: 'string', enum: ['1'] } : { type: 'string' }; return p.many ? { type: 'array', items: one } : one; };
  const json = (schema: object) => ({ content: { 'application/json': { schema } } }), failed = (description: string) => ({ description, ...json(refTo('Error')) }), often = { ...failed('Too many requests.'), headers: { 'Retry-After': { description: 'Seconds to wait before the next request.', schema: { type: 'integer' } } } };
  return {
    openapi: '3.1.0', info: { title: 'vsmods', version: '1', description: `${RULES} ${GAME_TEXT}` }, servers: [{ url: origin }],
    components: { schemas: SCHEMAS, securitySchemes: { token: { type: 'http', scheme: 'bearer' }, app: { type: 'oauth2', description: `The parameter resource says what the token works for. ${RESOURCES(origin).map(([k, t]) => `${k}: ${t}.`).join(' ')}`, flows: { authorizationCode: { authorizationUrl: `${origin}/oauth/authorize`, tokenUrl: `${origin}/oauth/token`, refreshUrl: `${origin}/oauth/token`, scopes: Object.fromEntries(SCOPES.map(([k, t]) => [k, t])) } } } } },
    paths: Object.fromEntries([...Map.groupBy(ENDPOINTS, (e) => e.path)].map(([path, l]) => [path, Object.fromEntries(l.map((e) => [e.method.toLowerCase(), {
      summary: e.about, parameters: e.params.map((p) => ({ name: p.name, in: p.in ?? 'query', required: p.in === 'path' || (!!e.file && p.in === 'query'), description: p.about, schema: schema(p), ...(p.many ? { style: 'form', explode: true } : {}) })),
      ...(e.scopes ? { security: [{ token: [] }, { app: e.scopes }] } : {}),
      ...(e.file ? { requestBody: { required: true, content: { [e.file]: { schema: { type: 'string', format: 'binary' } } } } } : e.body ? { requestBody: { required: !!e.required!.length, content: { 'application/json': { schema: { type: 'object', properties: e.body, required: e.required, additionalProperties: false } } } } } : {}),
      responses: { [e.created ? 201 : 200]: { description: 'OK', ...json(typeof e.answer === 'string' ? refTo(e.answer) : schemaOf(e.answer ?? {})) }, ...(e.errors ? { [e.errors.slice(0, 3)]: failed(e.errors) } : {}), ...(e.scopes ? { 401: failed('No token, or one that does not work.'), 403: failed('The token does not allow this.') } : {}), 429: often },
    }]))])),
  };
}
