// The API's reference. The page at /api, the OpenAPI document and the tests all read it, so an endpoint cannot be there without being described.
import { AI_PARTS, AI_TICKS } from '../catalogue/ai.ts';
import { every, KINDS, LICENCE_GROUPS, SIDES, SORTS } from '../catalogue/query.ts';

export interface Param { name: string; in?: 'path' | 'query'; type: 'text' | 'number' | 'date' | '1' | readonly string[]; many?: boolean; about: string }
export interface Endpoint { path: string; about: string; params: Param[]; example: string; errors?: string }

const keys = (l: readonly (readonly [string, ...unknown[]])[]) => l.map(([k]) => k);
const ID: Param = { name: 'id', in: 'path', type: 'text', about: 'Mod ID or slug.' };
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
export const ENDPOINTS: Endpoint[] = [
  { path: '/api/v1/mods', about: 'Search mods.', params: SEARCH, example: '/api/v1/mods?q=lantern&v=1.22&limit=2', errors: '400 for an unknown parameter or an invalid value.' },
  { path: '/api/v1/mods/{id}', about: 'One mod, with its description, team, AI disclosure, executable files and latest version.', params: [ID, { name: 'v', type: 'text', about: 'Game version line for latest, for example 1.22.' }], example: '/api/v1/mods/{mod}', errors: '404 if there is no such mod.' },
  { path: '/api/v1/mods/{id}/versions', about: 'Every version, newest first, with files, checksums and dependencies.', params: [ID], example: '/api/v1/mods/{mod}/versions', errors: '404 if there is no such mod.' },
  { path: '/api/v1/categories', about: 'Categories.', params: [], example: '/api/v1/categories' },
  { path: '/api/v1/tags', about: 'Tags.', params: [], example: '/api/v1/tags' },
  { path: '/api/v1/game-versions', about: 'Game versions, newest first.', params: [], example: '/api/v1/game-versions' },
  { path: '/api/v1/keys', about: 'Public keys for file signatures.', params: [], example: '/api/v1/keys' },
];
/** What the game itself asks for, in the official site's format. */
export const GAME: [string, string][] = [
  ['/api/v2/mods/install-information?gv={version}&ids={ids}', 'File to install for each mod ID.'], ['/api/gameversions', 'Game versions.'], ['/api/mods', 'Search.'], ['/api/mod/{id}', 'One mod.'],
];

export function openApi(origin: string): object {
  const schema = (p: Param) => { const one = Array.isArray(p.type) ? { type: 'string', enum: p.type } : p.type === 'number' ? { type: 'integer', minimum: 1 } : p.type === 'date' ? { type: 'string', format: 'date' } : p.type === '1' ? { type: 'string', enum: ['1'] } : { type: 'string' }; return p.many ? { type: 'array', items: one } : one; };
  const failed = (description: string) => ({ description, content: { 'application/json': { schema: { type: 'object', required: ['error'], properties: { error: { type: 'string' } } } } } });
  return {
    openapi: '3.1.0', info: { title: 'vsmods', version: '1' }, servers: [{ url: origin }],
    paths: Object.fromEntries(ENDPOINTS.map((e) => [e.path, { get: {
      summary: e.about, parameters: e.params.map((p) => ({ name: p.name, in: p.in ?? 'query', required: p.in === 'path', description: p.about, schema: schema(p), ...(p.many ? { style: 'form', explode: true } : {}) })),
      responses: { 200: { description: 'OK', content: { 'application/json': { schema: { type: 'object' } } } }, ...(e.errors ? { [e.errors.slice(0, 3)]: failed(e.errors) } : {}), 429: failed('Too many requests.') },
    } }])),
  };
}
