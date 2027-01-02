// What the REST API answers, and the only place where it is written. The OpenAPI document and the page /api are made from it, and test/answers.test.ts holds every real answer against it: a new operation needs a line in ANSWERS, and a call in that test.
import { ALL } from '../auth/access.ts';
import { AI_PLACES, CODE, LICENCES, methodsFor, PROVIDERS, QUESTIONS, SEXUAL, SEXUAL_RULES, SOURCES } from '../catalogue/ai.ts';
import { KINDS, SIDES } from '../catalogue/query.ts';
import { KINDS as NOTICES } from '../notify.ts';

/** Every field is always there. A Field of a request fits too, so the page writes both in the same way. */
export interface Shape { type: 'string' | 'integer' | 'boolean' | 'array' | 'object'; description?: string; nullable?: true; enum?: readonly string[]; format?: 'date-time' | 'uri'; items?: Shape; properties?: Shapes; /** One of OBJECTS. */ of?: string }
export type Shapes = Record<string, Shape>;

const keys = (l: readonly (readonly [string, ...unknown[]])[]): string[] => l.map(([k]) => k), NULL = { nullable: true } as const;
const text = (description?: string, more: Partial<Shape> = {}): Shape => ({ type: 'string', description, ...more }), whole = (description?: string): Shape => ({ type: 'integer', description }), yes = (description?: string): Shape => ({ type: 'boolean', description });
const time = (description?: string, more: Partial<Shape> = {}) => text(description, { format: 'date-time', ...more }), web = (description?: string, more: Partial<Shape> = {}) => text(description, { format: 'uri', ...more }), group = (properties: Shapes, description?: string, more: Partial<Shape> = {}): Shape => ({ type: 'object', description, properties, ...more });
const one = (of: string, description?: string, more: Partial<Shape> = {}): Shape => ({ type: 'object', of, description, ...more }), list = (items: Shape, description?: string): Shape => ({ type: 'array', items, description }), texts = (description?: string, values?: readonly string[]) => list(text(undefined, values ? { enum: values } : {}), description);

const SLUG = text('Slug of the mod.'), SIDE = (description: string, more: Partial<Shape> = {}) => text(description, { enum: keys(SIDES), ...more }), ROLE = ['owner', 'maintainer', 'contributor'], VISIBILITY = text('Only its team can see any other than public. private: for example because it is not on the Mod DB any more. draft: not finished. locked: by a moderator.', { enum: ['public', 'private', 'draft', 'locked'] });
const DEPENDENCIES = list(group({ mod_id: text(), min_version: text('Empty: any version.') })), WRITTEN = 'exactly as it was written. Clean it before you show it';

/** `from`: it has every field of that one too. */
export const OBJECTS: Record<string, { about: string; from?: string; fields: Shapes }> = {
  ModInList: { about: 'A mod in a list.', fields: {
    slug: text('In the address of its page.'), name: text(), summary: text(), url: web('Its page.'), mod_ids: texts('From modinfo.json. A mod can have several. A tool can have none.'), author: group({ username: text(), name: text('Display name.') }), category: text('Category ID. null only in a draft.', NULL), kind: text(undefined, { enum: keys(KINDS) }), side: SIDE('Where the mod runs. null: not stated.', NULL), tags: texts(),
    game_versions: texts('Game version lines, for example "1.22". A Version has the exact ones.'), downloads: whole('On the Mod DB, like followers and comments.'), followers: whole(), comments: whole(), published_at: time('First version. null only in a draft.', NULL), updated_at: time('Newest version.'), obsolete: yes('Its author marked it as obsolete.'), thumbnail: web('null: no image.', NULL),
    ai: group({ code: text('How the code was written. none in a draft with no answers too.', { enum: keys(CODE) }), generated: texts('What is AI-generated.', AI_PLACES), llm_tools: texts('What was made by an LLM with tools.', AI_PLACES) }, 'AI usage in short. A Disclosure has all of it.'), sexual_content: texts('Empty: none.', SEXUAL_RULES.map((r) => r.place)), executable_files: yes('The download holds executable files. A Version says which.'),
  } },
  Mod: { about: 'One mod.', from: 'ModInList', fields: {
    visibility: VISIBILITY, your_role: text('Role of the account that the token belongs to. null: none, or no token that shows it.', { enum: ROLE, ...NULL }), mod_db: group({ id: whole('Its number there.'), url: web('Its page there.'), read_at: time('When it was last read there.', NULL) }, 'Where the mod, its files and its comments are. null: not there.', NULL), obsolete_reason: text(undefined, NULL), team: list(group({ username: text(), name: text('Display name.'), role: text(undefined, { enum: ROLE.slice(1) }) }), 'Without the owner.'),
    description: text(`The author’s own Markdown or HTML, ${WRITTEN}: both can hold any HTML, scripts too.`), description_format: text(undefined, { enum: ['markdown', 'html'] }), licence: text('SPDX identifier. null only in a draft.', { enum: keys(LICENCES), ...NULL }), source: group({ access: text('null only in a draft.', { enum: keys(SOURCES), ...NULL }), url: web('Repository.', NULL) }),
    links: group(Object.fromEntries(['issues', 'wiki', 'website', 'donate', 'video'].map((k) => [k, web(undefined, NULL)]))), images: list(one('Image'), 'The thumbnail is first.'), latest: one('Version', 'Newest version for v, a finished one before a pre-release. With none for v it is the newest of all: look at its game_versions. null: none is public.', NULL), disclosure: one('Disclosure', 'AI usage of latest.', NULL),
  } },
  OwnMod: { about: 'One of your mods, or one you help with.', from: 'ModInList', fields: { visibility: VISIBILITY, your_role: text(undefined, { enum: ROLE }), latest_version: text('null: none yet.', NULL), versions_to_confirm: whole('Versions that have the answers of the one before them.') } },
  FollowedMod: { about: 'A mod you follow.', from: 'ModInList', fields: { notify: yes('You are told about new versions.') } },
  Version: { about: 'One version of a mod.', fields: {
    version: text(), mod_id: text('As in modinfo.json. null: not a mod, for example a tool.', NULL), state: text('retracted: on the Mod DB. blocked: by a moderator. held: its author has to answer first, only its team can see it.', { enum: ['public', 'retracted', 'blocked', 'held'] }), reason: text('Why it was retracted or blocked.', NULL), game_versions: texts('Exact ones, for example "1.22.8".'), published_at: time('On the Mod DB.', NULL),
    downloads: whole('On the Mod DB.'), changelog: text(`Markdown, ${WRITTEN}. null: too long for this list, ask for the version by itself.`, NULL), dependencies: DEPENDENCIES, sexual_content: texts('Empty: not answered yet.', keys(SEXUAL)),
    executable_files: group({ files: texts('Paths in the zip.'), reason: text('Why the mod needs them.') }, 'null: none.', NULL), file: one('File', 'null: the version is blocked.', NULL),
  } },
  VersionWithDisclosure: { about: 'One version, asked for by itself.', from: 'Version', fields: { slug: SLUG, disclosure: one('Disclosure', 'null: not answered yet.', NULL) } },
  File: { about: 'The download of a version.', fields: { name: text(), size: whole('Bytes.'), url: web('Redirects to the file on the Mod DB.'), sha256: text('Lower-case hex.') } },
  Disclosure: { about: 'AI usage of a version, as its author declared it.', fields: {
    code: text('How the code was written.', { enum: keys(CODE) }), answers: group(Object.fromEntries(QUESTIONS.map((q) => [`${q.category}.${q.place}`, texts(`${q.title}.`, keys(methodsFor(q.category)))])), 'How each part was made. Empty: not answered.'), providers: texts(`${keys(PROVIDERS).filter((k) => k !== 'other').join(', ')}, or the name of another. Empty: no AI.`), notes: text(undefined, NULL),
    declared_for: text('The version that these answers were given for, where the author has not confirmed them for this one. null: for this one.', NULL), declared_at: time(), changed_at: time('The author or a moderator changed the answers.', NULL), correction: text('Why a moderator corrected the answers.', NULL),
  } },
  Image: { about: 'An image of a mod.', fields: { id: whole(), url: web(), width: whole('Pixels.'), height: whole('Pixels.'), caption: text(undefined, NULL), thumbnail: yes('Shown in lists.'), in_slideshow: yes('Shown on the page of the mod.') } },
  Comment: { about: 'A comment or a reply.', fields: {
    id: whole(), text: text(`Markdown, ${WRITTEN}. null: removed.`, NULL), removed: yes('Only where a thread begins: the replies stay.'), author: group({ username: text('null: wrote on the Mod DB, with no account here.', NULL), name: text('Display name.'), role: text('Of this mod. team: a maintainer or contributor.', { enum: ['owner', 'team'], ...NULL }) }, 'null: removed.', NULL),
    about: text('Whom a reply is to, where that is not the one who began the thread.', NULL), created_at: time(), mod_db_url: web('The same comment on the Mod DB.', NULL), url: web(),
  } },
  Thread: { about: 'A comment that is no reply, with its replies.', from: 'Comment', fields: {
    replies: list(one('Comment'), 'Oldest first, 50 at most, or limit with thread. Fewer where they are very long. Removed ones are left out.'),
    more_replies: whole('How many come after these. Ask with thread for the rest.'),
  } },
  User: { about: 'A user and their public mods.', fields: { username: text(), name: text('Display name.'), about: text(undefined, NULL), website: web(undefined, NULL), avatar: web('null: none uploaded.', NULL), url: web('Their page.'), mods: list(one('ModInList'), 'Most downloaded first, 500 at most.') } },
  Account: { about: 'Whose token this is.', fields: { username: text(), name: text('Display name.'), url: web('Their page.'), token: group({ permissions: texts(undefined, ALL), only_mod: text('Slug of the only mod it can change. null: all of yours.', NULL), expires_at: time() }) } },
  Notification: { about: 'New versions of one mod.', fields: {
    id: whole(), kind: text('release: of a mod you follow. answers: of your own mod, with AI usage to confirm or declare.', { enum: keys(NOTICES) }), title: text('In words.'), unread: yes(), at: time('Newest thing in it.'), mod: group({ slug: text(), name: text() }), versions: texts(), url: web(),
  } },
  Category: { about: 'A category.', fields: { id: text(), parent: text('ID of the category it is in.', NULL), title: text() } },
  GameVersion: { about: 'A version of the game.', fields: { version: text('For example "1.22.8".'), line: text('For example "1.22".') } },
  Error: { about: 'What went wrong, with every status from 400 on.', fields: { error: text('In words.') } },
};
export const fieldsOf = (name: string): Shapes => { const o = OBJECTS[name]!; return { ...(o.from ? fieldsOf(o.from) : {}), ...o.fields }; };

const FOLLOWING: Shapes = { slug: SLUG, following: yes() };
/** What each address answers: one of OBJECTS, or fields of its own. */
export const ANSWERS: Record<string, string | Shapes> = {
  'GET /mods': { total: whole('Mods found, on all pages.'), page: whole(), limit: whole(), mods: list(one('ModInList')) },
  'GET /mods/{mod}': 'Mod',
  'GET /mods/{mod}/versions': { slug: SLUG, versions: list(one('Version'), 'Newest first.') },
  'GET /mods/{mod}/versions/{version}': 'VersionWithDisclosure',
  'GET /mods/{mod}/comments': { slug: SLUG, total: whole('Threads, on all pages. With thread: its replies.'), page: whole(), limit: whole(), threads: list(one('Thread')) },
  'GET /users/{username}': 'User',
  'GET /categories': { categories: list(one('Category')) },
  'GET /tags': { tags: texts() },
  'GET /game-versions': { lines: texts('Newest first, from 1.18.'), game_versions: list(one('GameVersion'), 'Newest first.') },
  'GET /me': 'Account',
  'GET /me/mods': { mods: list(one('OwnMod'), 'Drafts first, then the newest, 1,000 at most.') },
  'GET /me/following': { mods: list(one('FollowedMod'), '1,000 at most.') },
  'GET /me/notifications': { notifications: list(one('Notification'), 'Newest first.') },
  'POST /me/notifications/read': { unread: whole('How many are still unread, with invitations to teams.') },
  'PUT /me/following/{mod}': FOLLOWING, 'DELETE /me/following/{mod}': FOLLOWING,
  'PATCH /mods/{mod}': 'Mod', 'PATCH /mods/{mod}/versions/{version}': 'VersionWithDisclosure',
};

// ---- as JSON Schema
export const refTo = (name: string): { $ref: string } => ({ $ref: `#/components/schemas/${name}` });
const inside = (f: Shapes): object => ({ required: Object.keys(f), properties: Object.fromEntries(Object.entries(f).map(([k, s]) => [k, asSchema(s)])) });
export const schemaOf = (f: Shapes): object => ({ type: 'object', ...inside(f) });
function asSchema({ nullable, of, items, properties, type, ...s }: Shape): object {
  if (of) return nullable ? { ...s, anyOf: [refTo(of), { type: 'null' }] } : { ...s, ...refTo(of) };
  return { ...s, type: nullable ? [type, 'null'] : type, ...(nullable && s.enum ? { enum: [...s.enum, null] } : {}), ...(items ? { items: asSchema(items) } : {}), ...(properties ? inside(properties) : {}) };
}
export const SCHEMAS = Object.fromEntries(Object.entries(OBJECTS).map(([k, o]) => [k, { description: o.about, ...schemaOf(fieldsOf(k)) }]));
