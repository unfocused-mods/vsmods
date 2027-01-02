// What programs can do besides searching. Each is written down once: it is an address of the REST API, a tool of the MCP server, and a part of the page /api. What it answers is in answers.ts. Its words name other operations by their tool: for REST each becomes its address (reference.ts).
import type { Scope } from '../auth/access.ts';
import type { Me } from '../auth/session.ts';
import { CODE, LICENCES, methodsFor, PROVIDERS, QUESTIONS, SOURCES } from '../catalogue/ai.ts';
import { cardsById, ownCards } from '../catalogue/list.ts';
import { disclosureOf, releasesOf, type Disclosure, type Project, type Release } from '../catalogue/project.ts';
import { nowNamed } from '../auth/names.ts';
import { Refused } from '../http.ts';
import { markRead, noticesOf, titleOf, urlOf } from '../notify.ts';
import { editMod, editVersion } from '../publish/actions.ts';
import { commentUrl } from '../publish/publish.ts';
import type { Db, Services } from '../services.ts';
import { follow, readTalk, ring, threadsOf, type Said } from '../talk.ts';
import { absolute, at, findMod, findVersion, getMod, getVersion, summary, versionNow, visibilityOf } from './public.ts';
import { ANSWERED, type Asking, type Field, type Fields } from './shape.ts';

export interface Operation {
  /** The name of the tool. */ name: string; title: string; about: string; method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE'; /** Nothing: only a tool. */ path: string;
  /** What the token has to allow. Nothing: open to everybody. */ scopes?: Scope[]; /** Any token will do. */ token?: boolean;
  fields: Fields; required?: string[]; example?: string; errors?: string;
  run(a: Asking & { me: Me }, x: any): Promise<object>;
}

const keys = (l: readonly (readonly [string, ...unknown[]])[]): string[] => l.map(([k]) => k);
const text = (description: string, more: Partial<Field> = {}): Field => ({ type: 'string', description, ...more }), whole = (description: string, more: Partial<Field> = {}): Field => ({ type: 'integer', description, minimum: 1, ...more }), yes = (description: string): Field => ({ type: 'boolean', description });
const list = (description: string, more: Partial<Field> = {}): Field => ({ type: 'array', items: { type: 'string' }, description, ...more });
const MOD = text('Mod ID or slug.'), VERSION = text('Version, for example "1.2.0".'), WHICH = text('Which file, when several of a mod with more than one mod ID have this version.');

// ---- what an author states
const DISCLOSURE: Field = {
  type: 'object', description: 'AI usage. Only the author can answer this: ask them, never guess. Every part needs an answer.', required: ['code', 'answers'], properties: {
    code: text('How the code was written.', { enum: keys(CODE) }),
    answers: { type: 'object', description: 'How each part was made. ["none"] is no AI.', required: QUESTIONS.map((q) => `${q.category}.${q.place}`), properties: Object.fromEntries(QUESTIONS.map((q) => [`${q.category}.${q.place}`, list(`${q.title}.`, { items: { type: 'string', enum: keys(methodsFor(q.category)) } })])) },
    providers: list(`Required when AI was used. ${keys(PROVIDERS).filter((k) => k !== 'other').join(', ')}, or the name of another.`), notes: text('Notes.', { maxLength: 1000 }),
  }, [ANSWERED]: ['declared_for', 'declared_at', 'changed_at', 'correction'],
};
const ANSWERS: Fields = {
  disclosure: DISCLOSURE, sexual_content: list('["none"], or what the mod, its page or its images have. Only the author can answer this.', { items: { type: 'string', enum: ['none', 'sexual', 'kink'] } }),
  disclosure_same_as: text('Instead of disclosure and sexual_content: a version of this mod whose answers also hold here, or "latest". Confirms answers that were declared for that version.'), executable_files_reason: text('Required when the file holds executable files: why the mod needs them.', { maxLength: 500 }),
};
const DETAILS: Fields = {
  category: text('Category ID, from list_categories.'), source: { type: 'object', description: 'Where the source code is.', required: ['access'], properties: { access: text('"public" needs a repository: the one on the Mod DB, or else url.', { enum: keys(SOURCES) }), url: text('Repository, https. Only where the Mod DB names none.', { maxLength: 2000 }) } }, licence: text('SPDX identifier.', { enum: keys(LICENCES) }),
  donate: text('Donation link. Empty text removes it.', { maxLength: 2000 }), obsolete: yes('Mark the mod as obsolete.'), obsolete_reason: text('120 characters at most.', { maxLength: 120 }),
};

/** The same fields as the forms on the site, so that one check reads both. */
function put(f: FormData, k: string, v: unknown): void { if (v === undefined) return; f.delete(k); for (const x of Array.isArray(v) ? v : [v]) f.append(k, typeof x === 'boolean' ? (x ? '1' : '') : String(x ?? '')); }
function putAnswers(f: FormData, d: Pick<Disclosure, 'code' | 'providers' | 'provider_other' | 'answers'> & { notes?: string }): void {
  put(f, 'code', d.code); put(f, 'provider', d.providers); put(f, 'provider_other', d.provider_other); put(f, 'ai_notes', d.notes); for (const q of QUESTIONS) put(f, `ai:${q.category}:${q.place}`, d.answers.get(`${q.category}:${q.place}`) ?? []);
}
/** `now`: the version that is being changed. What is not in the request stays as it is there. */
async function putDeclaration(db: Db, f: FormData, x: any, p: Project, now: Release): Promise<void> {
  put(f, 'program_reason', x.executable_files_reason); if (!x.disclosure && !x.sexual_content && !x.disclosure_same_as) return;
  const from = async (r: Release): Promise<void> => { const d = await disclosureOf(db, r.release_id); if (!d) throw new Refused(`Version ${r.version} has no answers`, 409); putAnswers(f, d); put(f, 'sexual', r.sexual_content ?? []); };
  if (x.disclosure_same_as) {
    if (x.disclosure || x.sexual_content) throw new Refused('disclosure_same_as takes the place of disclosure and sexual_content'); const l = (await releasesOf(db, p.id, true)).filter((r) => r.state !== 'held' && r.release_id !== now.release_id), r = x.disclosure_same_as === 'latest' ? l[0] : l.find((r) => r.version === x.disclosure_same_as);
    if (!r) throw new Refused('disclosure_same_as: there is no such version'); put(f, 'confirmed', '1'); return from(r);
  }
  await from(now); put(f, 'sexual', x.sexual_content); const d = x.disclosure; if (!d) return; put(f, 'confirmed', '1');
  const known = (k: string) => k !== 'other' && PROVIDERS.some(([p]) => p === k), given: string[] = d.providers ?? [], others = given.filter((k) => !known(k)); if (others.length > 1) throw new Refused('disclosure.providers: one name that is not in the list at most');
  putAnswers(f, { code: d.code, providers: [...given.filter(known), ...(others.length ? ['other'] : [])], provider_other: others[0] ?? '', notes: d.notes, answers: new Map(Object.entries(d.answers).map(([k, v]) => [k.replace('.', ':'), v as string[]])) });
}
/** A mod that this token may change. */
async function own(a: Asking & { me: Me }, id: string): Promise<Project> {
  const p = await findMod(a, id); if (p.role === 'owner' || p.role === 'maintainer') return p;
  throw new Refused(a.me.access!.project !== null && await a.s.db.one("select 1 from projects p where p.project_id = $1 and (p.owner_id = $2 or exists (select 1 from project_members m where m.project_id = p.project_id and m.user_id = $2 and m.role = 'maintainer' and m.accepted_at is not null))", [p.id, a.me.user_id]) ? 'The token is for another mod' : 'This is not your mod', 403);
}

// ---- comments
const said = (s: Services, p: Project, c: Said) => ({
  id: Number(c.id), text: c.hidden ? null : c.body, removed: c.hidden, author: c.hidden ? null : { username: c.handle, name: c.name, role: c.user === p.owner_id ? 'owner' : c.staff ? 'team' : null }, about: c.hidden ? null : c.about || null, created_at: at(c.at), mod_db_url: c.original && p.official_page ? commentUrl(s, p.official_page, c.original) : null, url: `${s.config.origin}/mods/${p.slug}/comments?at=${c.id}#c${c.id}`,
});

/** Of each thread in a list of them. */
const REPLIES = 50;
const PAGED: Fields = { limit: whole('1 to 100. Default 20.', { maximum: 100 }), page: whole('Default 1.', { maximum: 10_000 }) };
export const OPERATIONS: Operation[] = [
  // ---- open to everybody
  { name: 'get_version', title: 'Get a version', about: 'One version, with its AI disclosure.', method: 'GET', path: '/mods/{mod}/versions/{version}', fields: { mod: MOD, version: VERSION, mod_id: WHICH }, required: ['mod', 'version'], example: '/api/v1/mods/{mod}/versions/{version}', errors: '404 if there is no such version.', run: (a, x) => getVersion(a, x.mod, x.version, x.mod_id) },
  {
    name: 'get_comments', title: 'Get comments', about: 'Comments on a mod, in threads. They are written on the Mod DB and read from there.', method: 'GET', path: '/mods/{mod}/comments', fields: { mod: MOD, order: text('Default: newest.', { enum: ['newest', 'oldest'] }), thread: whole('Number of a comment that begins a thread. Only that thread: page, limit and total count its replies.'), ...PAGED }, required: ['mod'], example: '/api/v1/mods/{mod}/comments?limit=5', errors: '404 if there is no such mod or thread.',
    run: async (a, x) => {
      const p = await findMod(a, x.mod), limit = x.limit ?? 20, page = x.page ?? 1, from = (page - 1) * limit, one = x.thread as number | undefined, t = await readTalk(a.s.db, p.slug, one ? { n: 1, one, kids: limit, after: from } : { oldest: x.order === 'oldest', n: limit, from, kids: REPLIES }), l = threadsOf(t);
      if (one !== undefined && Number(l[0]?.root.id) !== one) throw new Refused('Thread not found', 404);
      return { slug: p.slug, total: one ? l[0]!.root.replies ?? 0 : t.total, page, limit, threads: l.map((r) => ({ ...said(a.s, p, r.root), replies: r.kids.map((k) => said(a.s, p, k)), more_replies: r.more })) };
    },
  },
  {
    name: 'get_user', title: 'Get a user', about: 'One user and their public mods.', method: 'GET', path: '/users/{username}', fields: { username: text('Username.') }, required: ['username'], example: '/api/v1/users/{user}', errors: '404 if there is no such user.',
    run: async ({ s }, x) => {
      const ask = (k: string) => s.db.one("select user_id, handle::text, display_name, avatar, bio, website from users where handle = $1 and deleted_at is null", [k]), u = await ask(x.username) ?? await nowNamed(s.db, x.username).then((n) => n && ask(n.handle)); if (!u) throw new Refused('User not found', 404);
      const ids = (await s.db.all("select project_id as id from projects where owner_id = $1 and status = 'published' order by downloads desc limit 500", [u.user_id])).map((r) => r.id);
      return { username: u.handle, name: u.display_name, about: u.bio || null, website: u.website || null, avatar: u.avatar.startsWith('avatars/') ? absolute(s, `/images/${u.avatar}`) : null, url: `${s.config.origin}/users/${u.handle}`, mods: (await cardsById(s.db, ids, 'p.downloads desc')).map((m) => summary(s, m)) };
    },
  },
  // ---- one's own account
  { name: 'get_account', title: 'Get account', about: 'Whose token this is, and what it allows.', method: 'GET', path: '/me', token: true, fields: {}, run: async ({ s, me }) => { const k = me.access!, mod = k.project === null ? null : (await s.db.one('select slug::text from projects where project_id = $1', [k.project]))?.slug ?? null; return { username: me.handle, name: me.display_name, url: `${s.config.origin}/users/${me.handle}`, token: { permissions: k.scopes, only_mod: mod, expires_at: at(k.expires_at) } }; } },
  { name: 'get_my_mods', title: 'Get my mods', about: 'Your mods and those you help with, also those that nobody else can see.', method: 'GET', path: '/me/mods', scopes: ['account:read'], fields: {}, run: async ({ s, me }) => ({ mods: (await ownCards(s.db, me.user_id, 'updated')).filter((m) => me.access!.project === null || m.id === me.access!.project).map((m) => ({ ...summary(s, m), visibility: visibilityOf(m.status), your_role: m.role ?? 'owner', latest_version: m.version, versions_to_confirm: m.carried })) }) },
  {
    name: 'get_following', title: 'Get followed mods', about: 'Mods you follow.', method: 'GET', path: '/me/following', scopes: ['account:read'], fields: {},
    run: async ({ s, me }) => { const l = await s.db.all('select project_id as id, notify from follows where user_id = $1 limit 1000', [me.user_id]), told = new Map(l.map((r) => [Number(r.id), r.notify])); return { mods: (await cardsById(s.db, l.map((r) => r.id))).map((m) => ({ ...summary(s, m), notify: told.get(Number(m.id)) })) }; },
  },
  {
    name: 'get_notifications', title: 'Get notifications', about: 'New versions of followed mods, and versions of your mods with AI usage to confirm. The newest 100 unread and the newest 100 read.', method: 'GET', path: '/me/notifications', scopes: ['account:read'], fields: { unread: yes('Only unread ones.') },
    run: async ({ s, me }, x) => {
      // A token for one mod says nothing of another that is not public.
      const all = (await noticesOf(s.db, me.user_id)).filter((n) => !x.unread || n.fresh), one = me.access!.project, open = one === null ? null : new Set((await s.db.all("select slug::text from projects where slug = any ($1::text[]) and (project_id = $2 or status = 'published')", [all.map((n) => n.slug), one])).map((r) => r.slug));
      return { notifications: all.filter((n) => !open || open.has(n.slug)).map((n) => ({ id: Number(n.id), kind: n.kind, title: titleOf(n), unread: n.fresh, at: at(n.at), mod: { slug: n.slug, name: n.name }, versions: n.versions, url: s.config.origin + urlOf(n) })) };
    },
  },
  { name: 'mark_notifications_read', title: 'Mark notifications as read', about: 'Marks notifications as read.', method: 'POST', path: '/me/notifications/read', scopes: ['follows:write'], fields: { ids: list('Leave out for all of them.', { items: { type: 'integer' }, maxItems: 200 }) }, run: async ({ s, me }, x) => { const now = (Date.now() + 1000) * 1000; return { unread: await markRead(s.db, me.user_id, x.ids ? x.ids.map((id: number) => ({ id, until: now })) : null, now, me.access!.project) }; } },
  { name: 'follow_mod', title: 'Follow a mod', about: 'Follows a mod.', method: 'PUT', path: '/me/following/{mod}', scopes: ['follows:write'], fields: { mod: MOD, notify: yes('Be told about new versions. Default: true for a mod that was not followed.') }, required: ['mod'], run: async (a, x) => { const p = await findMod(a, x.mod); await follow(a.s, a.me, p.id, true); if (x.notify !== undefined) await ring(a.s, a.me, p.id, x.notify); return { slug: p.slug, following: true }; } },
  { name: 'unfollow_mod', title: 'Unfollow a mod', about: 'Stops following a mod.', method: 'DELETE', path: '/me/following/{mod}', scopes: ['follows:write'], fields: { mod: MOD }, required: ['mod'], run: async (a, x) => { const p = await findMod(a, x.mod); await follow(a.s, a.me, p.id, false); return { slug: p.slug, following: false }; } },
  // ---- what the author of a mod answers
  {
    name: 'edit_mod', title: 'Edit a mod', about: 'Changes what only vsmods asks about a mod. What is left out stays as it is. Everything else is changed on the Mod DB. AI usage belongs to versions: edit_version.', method: 'PATCH', path: '/mods/{mod}', scopes: ['mods:write'], fields: { mod: MOD, ...DETAILS }, required: ['mod'],
    run: async (a, x) => {
      const p = await own(a, x.mod), f = new FormData(); if (p.source_correction && (x.source || x.licence)) throw new Refused('A moderator corrected the source and licence, so they cannot be changed here', 403);
      if (x.source?.url && p.moddb_source_url && x.source.access === 'public' && x.source.url !== p.moddb_source_url) throw new Refused(`The repository of this mod is the one on the Mod DB: ${p.moddb_source_url}`, 409);
      for (const [k, v] of Object.entries({ category: p.category_id, source: p.source_access, source_url: p.source_url, licence: p.licence_spdx, donate_url: p.donate_url, obsolete: p.obsolete, obsolete_note: p.obsolete_note })) put(f, k, v);
      put(f, 'category', x.category); put(f, 'source', x.source?.access); put(f, 'source_url', x.source?.url); put(f, 'licence', x.licence); put(f, 'donate_url', x.donate); put(f, 'obsolete', x.obsolete); put(f, 'obsolete_note', x.obsolete_reason);
      await editMod(a.s, a.me, p, f); const { text: _, ...m } = await getMod(a, p.slug); return m;
    },
  },
  {
    name: 'edit_version', title: 'Edit a version', about: 'Changes what is declared for a version. What is left out stays as it is. A new version has the answers of the one before it, until they are confirmed or changed.', method: 'PATCH', path: '/mods/{mod}/versions/{version}', scopes: ['versions:write'], fields: { mod: MOD, version: VERSION, mod_id: WHICH, ...ANSWERS }, required: ['mod', 'version'],
    run: async (a, x) => { await own(a, x.mod); const { p, r } = await findVersion(a, x.mod, x.version, x.mod_id), f = new FormData(); if (r.state === 'blocked') throw new Refused('A moderator blocked this version', 403); await putDeclaration(a.s.db, f, x, p, r); await editVersion(a.s, a.me, p, r, f); return versionNow(a, p, r.release_id); },
  },
];
