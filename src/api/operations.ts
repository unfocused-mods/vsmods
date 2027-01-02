// What programs can do besides searching. Each is written down once: it is an address of the REST API, a tool of the MCP server, and a part of the page /api. What it answers is in answers.ts. Its words name other operations by their tool: for REST each becomes its address (reference.ts).
import { allowed, type Scope } from '../auth/access.ts';
import { forRun } from '../auth/github.ts';
import type { Me } from '../auth/session.ts';
import { CODE, LICENCES, methodsFor, PROVIDERS, QUESTIONS, SOURCES } from '../catalogue/ai.ts';
import { cardsById, ownCards } from '../catalogue/list.ts';
import { disclosureOf, findProject, releasesOf, type Disclosure, type Project, type Release } from '../catalogue/project.ts';
import { nowNamed } from '../auth/names.ts';
import { atMost, Refused } from '../http.ts';
import { hex, newSecret, sha256 } from '../lib/bytes.ts';
import { markRead, noticesOf, titleOf, urlOf } from '../notify.ts';
import { createMod, editMod, editVersion, openedWith, publishVersion, removePicture, restoreVersion, retractVersion, showInSlideshow, useAsThumbnail } from '../publish/actions.ts';
import { addPicture, receivePackage } from '../publish/publish.ts';
import { marksOf } from '../resync.ts';
import type { Db, Services } from '../services.ts';
import { editComment, follow, LONGEST, readTalk, removeComment, ring, threadsOf, writeComment, type Said } from '../talk.ts';
import { stillMay } from '../team.ts';
import { absolute, at, findMod, findVersion, getMod, getVersion, summary, versionNow, visibilityOf } from './public.ts';
import { ANSWERED, type Asking, type Field, type Fields } from './shape.ts';

export interface File { body: ReadableStream<Uint8Array>; size?: number }
export interface Operation {
  /** The name of the tool. */ name: string; title: string; about: string; method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE'; /** Nothing: only a tool. */ path: string;
  /** What the token has to allow. Nothing: open to everybody. */ scopes?: Scope[]; /** Any token will do. */ token?: boolean;
  fields: Fields; required?: string[]; /** The body is a file, so this is no tool. */ file?: string; rest?: true; created?: true; /** For assistants: it takes something away. */ removes?: true; example?: string; errors?: string;
  run(a: Asking & { me: Me }, x: any, file?: File): Promise<object>;
}

const keys = (l: readonly (readonly [string, ...unknown[]])[]): string[] => l.map(([k]) => k);
const text = (description: string, more: Partial<Field> = {}): Field => ({ type: 'string', description, ...more }), whole = (description: string, more: Partial<Field> = {}): Field => ({ type: 'integer', description, minimum: 1, ...more }), yes = (description: string): Field => ({ type: 'boolean', description });
const list = (description: string, more: Partial<Field> = {}): Field => ({ type: 'array', items: { type: 'string' }, description, ...more });
const MOD = text('Mod ID or slug.'), VERSION = text('Version, for example "1.2.0".'), WHICH = text('Which file, when several of a mod with more than one mod ID have this version.'), COMMENT = whole('Number of the comment.'), IMAGE = whole('Number of the image, from get_mod.');

// ---- what an author states
const DISCLOSURE: Field = {
  type: 'object', description: 'AI usage. Only the author can answer this: ask them, never guess. Every part needs an answer.', required: ['code', 'answers'], properties: {
    code: text('How the code was written.', { enum: keys(CODE) }),
    answers: { type: 'object', description: 'How each part was made. ["none"] is no AI.', required: QUESTIONS.map((q) => `${q.category}.${q.place}`), properties: Object.fromEntries(QUESTIONS.map((q) => [`${q.category}.${q.place}`, list(`${q.title}.`, { items: { type: 'string', enum: keys(methodsFor(q.category)) } })])) },
    providers: list(`Required when AI was used. ${keys(PROVIDERS).filter((k) => k !== 'other').join(', ')}, or the name of another.`), notes: text('Notes.', { maxLength: 1000 }),
  }, [ANSWERED]: ['declared_at', 'changed_at', 'correction'],
};
const ANSWERS: Fields = {
  disclosure: DISCLOSURE, sexual_content: list('["none"], or what the mod, its page or its images have. Only the author can answer this.', { items: { type: 'string', enum: ['none', 'sexual', 'kink'] } }),
  disclosure_same_as: text('Instead of disclosure and sexual_content: a version of this mod whose answers also hold here, or "latest".'), executable_files_reason: text('Required when the file holds executable files: why the mod needs them.', { maxLength: 500 }),
};
const DETAILS: Fields = {
  name: text('2 to 80 characters.', { maxLength: 80 }), summary: text('160 characters at most.', { maxLength: 160 }), category: text('Category ID, from list_categories.'), description: text('The page of the mod. Replaces all of it.', { maxLength: 400_000 }), description_format: text('What description is written in. Default: markdown. Required to change a description that is HTML.', { enum: ['markdown', 'html'] }), tags: list('From list_categories. Replaces all of them.', { maxItems: 12 }),
  source: { type: 'object', description: 'Where the source code is.', required: ['access'], properties: { access: text('"public" needs a url.', { enum: keys(SOURCES) }), url: text('Repository, https.', { maxLength: 2000 }) } }, licence: text('SPDX identifier.', { enum: keys(LICENCES) }),
  links: { type: 'object', description: 'Empty text or null removes one.', properties: Object.fromEntries([['issues', 'Issues'], ['wiki', 'Wiki'], ['website', 'Website'], ['donate', 'Donate'], ['video', 'YouTube video']].map(([k, t]) => [k!, text(`${t}.`, { maxLength: 2000 })])) },
};
const UPLOAD = text('From the answer to the upload.'), GAMES = list('Every game version it works with, for example ["1.22.0", "1.22.1"]. From list_game_versions.', { maxItems: 200 }), CHANGELOG = text('Markdown.', { maxLength: 50_000 });

/** The same fields as the forms on the site, so that one check reads both. */
function put(f: FormData, k: string, v: unknown): void { if (v === undefined) return; f.delete(k); for (const x of Array.isArray(v) ? v : [v]) f.append(k, typeof x === 'boolean' ? (x ? '1' : '') : String(x ?? '')); }
async function putDetails(db: Db, f: FormData, x: any): Promise<void> {
  if (x.tags) { const known = (await db.all('select name from tags where name = any ($1::text[])', [x.tags])).map((r) => r.name), no = x.tags.find((t: string) => !known.includes(t)); if (no !== undefined) throw new Refused(`Unknown tag: ${no}`); }
  for (const [from, to] of [['name', 'name'], ['summary', 'summary'], ['category', 'category'], ['description', 'body'], ['description_format', 'format'], ['tags', 'tag'], ['licence', 'licence']] as const) put(f, to, x[from]);
  if (x.source) { put(f, 'source', x.source.access); if (x.source.url !== undefined) put(f, 'source_url', x.source.url); } for (const [k, v] of Object.entries(x.links ?? {})) put(f, `${k}_url`, v);
  put(f, 'visibility', x.visibility === 'public' ? 'published' : x.visibility);
}
function putAnswers(f: FormData, d: Pick<Disclosure, 'code' | 'providers' | 'provider_other' | 'answers'> & { notes?: string }): void {
  put(f, 'code', d.code); put(f, 'provider', d.providers); put(f, 'provider_other', d.provider_other); put(f, 'ai_notes', d.notes); for (const q of QUESTIONS) put(f, `ai:${q.category}:${q.place}`, d.answers.get(`${q.category}:${q.place}`) ?? []);
}
/** `now`: the version that is being changed. What is not in the request stays as it is there. */
async function putDeclaration(db: Db, f: FormData, x: any, p: Project | null, now?: Release): Promise<void> {
  put(f, 'program_reason', x.executable_files_reason); if (!x.disclosure && !x.sexual_content && !x.disclosure_same_as) return;
  const from = async (r: Release): Promise<void> => { const d = await disclosureOf(db, r.release_id); if (!d) throw new Refused(`Version ${r.version} has no answers`, 409); putAnswers(f, d); put(f, 'sexual', r.sexual_content ?? []); };
  if (x.disclosure_same_as) {
    if (x.disclosure || x.sexual_content) throw new Refused('disclosure_same_as takes the place of disclosure and sexual_content'); const l = p ? (await releasesOf(db, p.id, true)).filter((r) => r.state !== 'held' && r.release_id !== now?.release_id) : [], r = x.disclosure_same_as === 'latest' ? l[0] : l.find((r) => r.version === x.disclosure_same_as);
    if (!r) throw new Refused('disclosure_same_as: there is no such version'); return from(r);
  }
  if (now) await from(now); put(f, 'sexual', x.sexual_content); const d = x.disclosure; if (!d) return;
  const known = (k: string) => k !== 'other' && PROVIDERS.some(([p]) => p === k), given: string[] = d.providers ?? [], others = given.filter((k) => !known(k)); if (others.length > 1) throw new Refused('disclosure.providers: one name that is not in the list at most');
  putAnswers(f, { code: d.code, providers: [...given.filter(known), ...(others.length ? ['other'] : [])], provider_other: others[0] ?? '', notes: d.notes, answers: new Map(Object.entries(d.answers).map(([k, v]) => [k.replace('.', ':'), v as string[]])) });
}
async function putGames(db: Db, f: FormData, l: string[]): Promise<void> {
  const known = (await db.all('select version from game_versions where version = any ($1::text[])', [l])).map((r) => r.version), no = l.find((v) => !known.includes(v)); if (no !== undefined) throw new Refused(`Unknown game version: ${no}`); put(f, 'game', l);
}

/** A mod that this token may change. */
async function own(a: Asking & { me: Me }, id: string): Promise<Project> {
  const p = await findMod(a, id); if (p.role === 'owner' || p.role === 'maintainer') return p;
  throw new Refused(a.me.access!.project !== null && await a.s.db.one("select 1 from projects p where p.project_id = $1 and (p.owner_id = $2 or exists (select 1 from project_members m where m.project_id = p.project_id and m.user_id = $2 and m.role = 'maintainer' and m.accepted_at is not null))", [p.id, a.me.user_id]) ? 'The token is for another mod' : 'This is not your mod', 403);
}
const gone = { done: true };

// ---- comments
const said = (s: Services, p: Project, c: Said) => ({
  id: Number(c.id), text: c.hidden ? null : c.body, removed: c.hidden, author: c.hidden ? null : { username: c.handle, name: c.name, role: c.user === p.owner_id ? 'owner' : c.staff ? 'team' : null }, bug_report: c.kind === 'bug', about: c.hidden ? null : c.about || null, from_mod_db: c.original !== null, created_at: at(c.at), edited_at: at(c.edited), url: `${s.config.origin}/mods/${p.slug}/comments?at=${c.id}#c${c.id}`,
});
async function thread(a: Asking, p: Project, id: number) { const t = await readTalk(a.s.db, p.slug, { n: 1, one: id, kids: 0 }), c = t.said.find((x) => Number(x.id) === id); if (!c) throw new Refused('Comment not found', 404); return said(a.s, p, c); }

// ---- files that are sent by somebody who cannot send a token with them
interface Ticket { me: Me; mod: string | null; name: string }
const ticketKey = async (t: string): Promise<string> => `ticket:${hex(await sha256(t))}`, TICKET = 900;
async function received(a: Asking & { me: Me }, name: string, file: File) {
  const u = await receivePackage(a.s, a.me, name, file.body, file.size), i = u.info, m = await a.s.db.one("select p.slug::text, p.project_id, p.owner_id = $2 or exists (select 1 from project_members m where m.project_id = p.project_id and m.user_id = $2 and m.role = 'maintainer' and m.accepted_at is not null) as own from mod_ids m join projects p using (project_id) where m.identifier = $1", [i.id, a.me.user_id]);
  return { upload: u.upload_id, file: { name: u.file_name, size: u.size_bytes, sha256: hex(u.sha256) }, mod_id: i.spelled ?? i.id, version: i.version, side: i.side, dependencies: i.dependencies.map((d) => ({ mod_id: d.spelled ?? d.id, min_version: d.version })), executable_files: i.programs ?? [], your_mod: m?.own && [null, Number(m.project_id)].includes(a.me.access!.project) ? m.slug : null, expires_in: 86_400 };
}
async function pictured(a: Asking & { me: Me }, p: Project, file: File) { await atMost(a.s, a.me, 'image'); const key = await addPicture(a.s, p.id, file.body, file.size, { allow: (t) => stillMay(t, a.me, p.id) }); return (await getMod(a, p.slug)).images.filter((i) => i.url.endsWith(key)).at(-1)!; }
/** The file for an address that prepare_upload gave out. */
export async function sentTo(s: Services, ticket: string, file: File): Promise<object> {
  const key = await ticketKey(ticket), t = await s.cache.get<Ticket>(key); if (!t || await s.cache.add(`${key}:used`, TICKET) > 1) throw new Refused('This address has expired or was used', 404);
  if (!await s.db.one('select 1 from api_tokens t join users u using (user_id) where t.token_id = $1 and t.expires_at > now() and u.deleted_at is null', [t.me.access!.token])) throw new Refused('This address has expired or was used', 404);
  const a = { s, me: t.me }; if (t.mod) return pictured(a, await own(a, t.mod), file); await atMost(s, t.me, 'upload'); return received(a, t.name, file);
}
/** A file of a release on GitHub. Nothing else is fetched. */
async function fromGitHub(a: Asking & { me: Me }, url: string): Promise<object> {
  const m = /^https:\/\/github\.com\/[\w-]+\/[\w.-]+\/releases\/download\/[^/?#\s]+\/([^/?#\s]+\.zip)$/i.exec(url); if (!m) throw new Refused('url has to be a zip file of a release: https://github.com/OWNER/NAME/releases/download/TAG/FILE.zip'); await atMost(a.s, a.me, 'upload');
  const ask = (u: string) => a.s.fetch(u, { redirect: 'manual', headers: { 'user-agent': 'vsmods' }, signal: AbortSignal.timeout(60_000) }).catch(() => null);
  let r = await ask(url); const to = r && r.status >= 300 && r.status < 400 ? r.headers.get('location') : null; if (to) { await r!.body?.cancel(); r = URL.canParse(to) && /^https:\/\/[a-z0-9-]+\.githubusercontent\.com\//.test(to) ? await ask(to) : null; }
  if (!r?.ok || !r.body) { await r?.body?.cancel(); throw new Refused(r?.status === 404 ? 'GitHub has no such file, or it is private' : 'GitHub did not answer', r?.status === 404 ? 404 : 409); }
  return received(a, decodeURIComponent(m[1]!), { body: r.body, size: Number(r.headers.get('content-length')) || undefined } as File);
}

/** Of each thread in a list of them. */
const REPLIES = 50;
const PAGED: Fields = { limit: whole('1 to 100. Default 20.', { maximum: 100 }), page: whole('Default 1.', { maximum: 10_000 }) };
export const OPERATIONS: Operation[] = [
  // ---- open to everybody
  { name: 'get_version', title: 'Get a version', about: 'One version, with its AI disclosure.', method: 'GET', path: '/mods/{mod}/versions/{version}', fields: { mod: MOD, version: VERSION, mod_id: WHICH }, required: ['mod', 'version'], example: '/api/v1/mods/{mod}/versions/{version}', errors: '404 if there is no such version.', run: (a, x) => getVersion(a, x.mod, x.version, x.mod_id) },
  {
    name: 'get_comments', title: 'Get comments', about: 'Comments on a mod, in threads.', method: 'GET', path: '/mods/{mod}/comments', fields: { mod: MOD, bug_reports: yes('Only bug reports.'), order: text('Default: newest.', { enum: ['newest', 'oldest'] }), thread: whole('Number of a comment that begins a thread. Only that thread: page, limit and total count its replies.'), ...PAGED }, required: ['mod'], example: '/api/v1/mods/{mod}/comments?limit=5', errors: '404 if there is no such mod or thread.',
    run: async (a, x) => {
      const p = await findMod(a, x.mod), limit = x.limit ?? 20, page = x.page ?? 1, from = (page - 1) * limit, one = x.thread as number | undefined, t = await readTalk(a.s.db, p.slug, one ? { n: 1, one, kids: limit, after: from } : { show: x.bug_reports ? 'bug' : '', oldest: x.order === 'oldest', n: limit, from, kids: REPLIES }), l = threadsOf(t);
      if (one !== undefined && Number(l[0]?.root.id) !== one) throw new Refused('Thread not found', 404);
      return { slug: p.slug, total: one ? l[0]!.root.replies ?? 0 : t.total, page, limit, open: p.comments_open, threads: l.map((r) => ({ ...said(a.s, p, r.root), replies: r.kids.map((k) => said(a.s, p, k)), more_replies: r.more })) };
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
  { name: 'get_my_mods', title: 'Get my mods', about: 'Your mods and those you help with, also drafts and private ones.', method: 'GET', path: '/me/mods', scopes: ['account:read'], fields: {}, run: async ({ s, me }) => ({ mods: (await ownCards(s.db, me.user_id, 'updated')).filter((m) => me.access!.project === null || m.id === me.access!.project).map((m) => ({ ...summary(s, m), visibility: visibilityOf(m.status), your_role: m.role ?? 'owner', latest_version: m.version })) }) },
  {
    name: 'get_following', title: 'Get followed mods', about: 'Mods you follow.', method: 'GET', path: '/me/following', scopes: ['account:read'], fields: {},
    run: async ({ s, me }) => { const l = await s.db.all('select project_id as id, notify from follows where user_id = $1 limit 1000', [me.user_id]), told = new Map(l.map((r) => [Number(r.id), r.notify])); return { mods: (await cardsById(s.db, l.map((r) => r.id))).map((m) => ({ ...summary(s, m), notify: told.get(Number(m.id)) })) }; },
  },
  {
    name: 'get_notifications', title: 'Get notifications', about: 'New versions of followed mods, comments on your mods, replies. The newest 100 unread and the newest 100 read.', method: 'GET', path: '/me/notifications', scopes: ['account:read'], fields: { unread: yes('Only unread ones.') },
    run: async ({ s, me }, x) => {
      // A token for one mod says nothing of another that is not public.
      const all = (await noticesOf(s.db, me.user_id)).filter((n) => !x.unread || n.fresh), one = me.access!.project, open = one === null ? null : new Set((await s.db.all("select slug::text from projects where slug = any ($1::text[]) and (project_id = $2 or status in ('published', 'archived'))", [all.map((n) => n.slug), one])).map((r) => r.slug));
      return { notifications: all.filter((n) => !open || open.has(n.slug)).map((n) => ({ id: Number(n.id), kind: n.kind, title: titleOf(n), unread: n.fresh, at: at(n.at), mod: { slug: n.slug, name: n.name }, versions: n.versions, comments: n.said.map((c) => ({ id: Number(c.id), author: c.name, text: c.body })), url: s.config.origin + urlOf(n) })) };
    },
  },
  { name: 'mark_notifications_read', title: 'Mark notifications as read', about: 'Marks notifications as read.', method: 'POST', path: '/me/notifications/read', scopes: ['follows:write'], fields: { ids: list('Leave out for all of them.', { items: { type: 'integer' }, maxItems: 200 }) }, run: async ({ s, me }, x) => { const now = (Date.now() + 1000) * 1000; return { unread: await markRead(s.db, me.user_id, x.ids ? x.ids.map((id: number) => ({ id, until: now })) : null, now, me.access!.project) }; } },
  { name: 'follow_mod', title: 'Follow a mod', about: 'Follows a mod.', method: 'PUT', path: '/me/following/{mod}', scopes: ['follows:write'], fields: { mod: MOD, notify: yes('Be told about new versions. Default: true for a mod that was not followed.') }, required: ['mod'], run: async (a, x) => { const p = await findMod(a, x.mod); await follow(a.s, a.me, p.id, true); if (x.notify !== undefined) await ring(a.s, a.me, p.id, x.notify); return { slug: p.slug, following: true }; } },
  { name: 'unfollow_mod', title: 'Unfollow a mod', about: 'Stops following a mod.', method: 'DELETE', path: '/me/following/{mod}', scopes: ['follows:write'], fields: { mod: MOD }, required: ['mod'], run: async (a, x) => { const p = await findMod(a, x.mod); await follow(a.s, a.me, p.id, false); return { slug: p.slug, following: false }; } },
  // ---- comments
  {
    name: 'write_comment', title: 'Write a comment', about: 'Writes a comment, a reply or a bug report. Everybody can read it.', method: 'POST', path: '/mods/{mod}/comments', scopes: ['comments:write'], created: true, fields: { mod: MOD, text: text('Markdown.', { maxLength: LONGEST }), reply_to: whole('Number of the comment that begins the thread.'), bug_report: yes('This is a bug report.'), mod_version: text('For a bug report.', { maxLength: 40 }), game_version: text('For a bug report.', { maxLength: 20 }) }, required: ['mod', 'text'],
    run: async (a, x) => { const p = await findMod(a, x.mod); return thread(a, p, await writeComment(a.s, a.me, p, { body: x.text, kind: x.bug_report ? 'bug' : 'comment', parent: x.reply_to ?? null, mod: x.mod_version ?? '', game: x.game_version ?? '' })); },
  },
  { name: 'edit_comment', title: 'Edit a comment', about: 'Changes your comment.', method: 'PATCH', path: '/mods/{mod}/comments/{comment}', scopes: ['comments:write'], fields: { mod: MOD, comment: COMMENT, text: text('Markdown.', { maxLength: 65_000 }) }, required: ['mod', 'comment', 'text'], run: async (a, x) => { const p = await findMod(a, x.mod); await editComment(a.s, a.me, p, x.comment, x.text); return thread(a, p, x.comment); } },
  { name: 'delete_comment', title: 'Delete a comment', about: 'Deletes your comment, or removes one on your mod.', method: 'DELETE', path: '/mods/{mod}/comments/{comment}', scopes: ['comments:write'], removes: true, fields: { mod: MOD, comment: COMMENT }, required: ['mod', 'comment'], run: async (a, x) => { const p = await findMod(a, x.mod); const k = a.me.access!.project, whole = k === null || k === p.id ? await findProject(a.s.db, p.slug, a.me) : null; await removeComment(a.s, a.me, whole && !('moved' in whole) ? whole : { ...p, role: null }, x.comment); return gone; } },
  // ---- publishing
  { name: 'upload_file', title: 'Upload a mod file', about: 'Checks a mod zip and keeps it for a day, until it is published. The body is the file.', method: 'POST', path: '/uploads', scopes: ['versions:write'], created: true, file: 'application/zip', fields: { name: text('File name, for example "mymod-1.2.0.zip".') }, required: ['name'], run: async (a, x, f) => { await atMost(a.s, a.me, 'upload'); return received(a, x.name, f!); } },
  {
    name: 'prepare_upload', title: 'Prepare an upload', about: 'Gives an address to send one file to, for example with: curl -T FILE URL. It works once, for 15 minutes. A mod zip answers with the upload for publish_version or create_mod. An image is added to the mod.', method: 'POST', path: '', scopes: [], token: true, fields: { kind: text('What is sent.', { enum: ['mod_file', 'image'] }), name: text('File name, for example "mymod-1.2.0.zip". Required for a mod file.'), mod: text('Mod ID or slug. Required for an image.') }, required: ['kind'],
    run: async (a, x) => {
      allowed(a.me, x.kind === 'image' ? 'mods:write' : 'versions:write'); if (x.kind === 'image' && !x.mod) throw new Refused('mod is required for an image'); if (x.kind === 'mod_file' && !/\.zip$/i.test(x.name ?? '')) throw new Refused('name is required for a mod file, and ends in .zip'); const mod = x.kind === 'image' ? (await own(a, x.mod)).slug : null, { secret } = await newSecret(), t: Ticket = { me: a.me, mod, name: x.name ?? '' };
      await a.s.cache.put(await ticketKey(secret), t, TICKET); return { url: `${a.s.config.origin}/api/v1/uploads/${secret}`, method: 'PUT', expires_in: TICKET };
    },
  },
  { name: 'upload_from_github', title: 'Upload from GitHub', about: 'Fetches a mod zip from a public GitHub release, and keeps it for a day, until it is published.', method: 'POST', path: '/uploads/github', scopes: ['versions:write'], created: true, fields: { url: text('https://github.com/OWNER/NAME/releases/download/TAG/FILE.zip', { maxLength: 500 }) }, required: ['url'], run: (a, x) => fromGitHub(a, x.url) },
  {
    name: 'create_mod', title: 'Create a mod', about: 'Publishes a new mod with its first version. The ID, version, side and dependencies come from modinfo.json in the file.', method: 'POST', path: '/mods', scopes: ['mods:write', 'versions:write'], created: true,
    fields: { upload: UPLOAD, ...DETAILS, visibility: text('Default: public.', { enum: ['public', 'unlisted', 'private'] }), game_versions: GAMES, changelog: CHANGELOG, ...Object.fromEntries(Object.entries(ANSWERS).filter(([k]) => k !== 'disclosure_same_as')) }, required: ['upload', 'name', 'summary', 'category', 'source', 'licence', 'game_versions', 'disclosure', 'sexual_content'],
    run: async (a, x) => {
      if (a.me.access!.project !== null) throw new Refused('The token is for one mod only', 403); const f = new FormData(); put(f, 'upload', x.upload); put(f, 'visibility', 'published'); await putDetails(a.s.db, f, x); await putDeclaration(a.s.db, f, x, null); await putGames(a.s.db, f, x.game_versions); put(f, 'changelog', x.changelog);
      const { text: _, ...m } = await getMod(a, await createMod(a.s, a.me, f)); return m;
    },
  },
  {
    name: 'edit_mod', title: 'Edit a mod', about: 'Changes the details of a mod. What is left out stays as it is. Read a description with its formatting before you change it. AI usage belongs to versions: edit_version.', method: 'PATCH', path: '/mods/{mod}', scopes: ['mods:write'], fields: { mod: MOD, ...DETAILS, visibility: text('Who can see it.', { enum: ['public', 'unlisted', 'private', 'archived'] }), obsolete: yes('Mark the mod as obsolete.'), obsolete_reason: text('120 characters at most.', { maxLength: 120 }), comments_open: yes('Allow comments.') }, required: ['mod'],
    run: async (a, x) => {
      const p = await own(a, x.mod), f = new FormData(), now: Record<string, unknown> = { name: p.name, summary: p.summary, category: p.category_id, body: p.body, format: p.body_format, tag: p.tags, source: p.source_access, source_url: p.source_url, licence: p.licence_spdx, issues_url: p.issues_url, wiki_url: p.wiki_url, website_url: p.website_url, donate_url: p.donate_url, video_url: p.video_url, visibility: p.status, obsolete: p.obsolete, obsolete_note: p.obsolete_note, comments_open: p.comments_open };
      if (p.source_correction && (x.source || x.licence)) throw new Refused('A moderator corrected the source and licence, so they cannot be changed here', 403); if (p.status === 'locked' && x.visibility) throw new Refused('A moderator locked this mod', 403);
      if (x.description !== undefined && !x.description_format && p.body_format === 'html') throw new Refused('description_format is required: the description of this mod is HTML'); if (x.description_format && x.description === undefined) throw new Refused('description_format belongs to description');
      for (const [k, v] of Object.entries(now)) put(f, k, v); put(f, 'was', await marksOf(openedWith(p))); await putDetails(a.s.db, f, x); put(f, 'obsolete', x.obsolete); put(f, 'obsolete_note', x.obsolete_reason); put(f, 'comments_open', x.comments_open);
      await editMod(a.s, a.me, p, f); const { text: _, ...m } = await getMod(a, p.slug); return m;
    },
  },
  {
    name: 'publish_version', title: 'Publish a version', about: 'Publishes a new version of a mod. The version number comes from modinfo.json in the file. A published file never changes.', method: 'POST', path: '/mods/{mod}/versions', scopes: ['versions:write'], created: true, fields: { mod: MOD, upload: UPLOAD, game_versions: GAMES, changelog: CHANGELOG, ...ANSWERS }, required: ['mod', 'upload', 'game_versions'],
    run: async (a, x) => { const p = await own(a, x.mod), f = new FormData(); put(f, 'upload', x.upload); await putDeclaration(a.s.db, f, x, p); await putGames(a.s.db, f, x.game_versions); put(f, 'changelog', x.changelog); const id = await publishVersion(a.s, a.me, p, f); return versionNow(a, p, id); },
  },
  {
    name: 'edit_version', title: 'Edit a version', about: 'Changes what is said about a version. What is left out stays as it is. The file never changes.', method: 'PATCH', path: '/mods/{mod}/versions/{version}', scopes: ['versions:write'], fields: { mod: MOD, version: VERSION, mod_id: WHICH, game_versions: GAMES, changelog: CHANGELOG, ...ANSWERS }, required: ['mod', 'version'],
    run: async (a, x) => { await own(a, x.mod); const { p, r } = await findVersion(a, x.mod, x.version, x.mod_id), f = new FormData(); put(f, 'game', r.games); put(f, 'changelog', r.changelog_md); put(f, 'was', await marksOf({ games: r.games, log: r.changelog_md })); if (r.state === 'blocked') throw new Refused('A moderator blocked this version', 403); if (x.game_versions) await putGames(a.s.db, f, x.game_versions); put(f, 'changelog', x.changelog); await putDeclaration(a.s.db, f, x, p, r); await editVersion(a.s, a.me, p, r, f); return versionNow(a, p, r.release_id); },
  },
  { name: 'retract_version', title: 'Retract a version', about: 'Warns everybody who has this version, and stops offering it. It stays downloadable.', method: 'POST', path: '/mods/{mod}/versions/{version}/retract', scopes: ['versions:write'], removes: true, fields: { mod: MOD, version: VERSION, mod_id: WHICH, reason: text('Shown to players who have it.', { maxLength: 300 }) }, required: ['mod', 'version', 'reason'], run: async (a, x) => { await own(a, x.mod); const { p, r } = await findVersion(a, x.mod, x.version, x.mod_id); await retractVersion(a.s, a.me, p, r.release_id, x.reason); return versionNow(a, p, r.release_id); } },
  { name: 'restore_version', title: 'Undo a retraction', about: 'Offers a retracted version again.', method: 'POST', path: '/mods/{mod}/versions/{version}/restore', scopes: ['versions:write'], fields: { mod: MOD, version: VERSION, mod_id: WHICH }, required: ['mod', 'version'], run: async (a, x) => { await own(a, x.mod); const { p, r } = await findVersion(a, x.mod, x.version, x.mod_id); await restoreVersion(a.s, a.me, p, r.release_id); return versionNow(a, p, r.release_id); } },
  // ---- images
  { name: 'upload_image', title: 'Add an image', about: 'PNG, JPEG, WebP or GIF, 5 MB at most. The body is the file. The first image is the thumbnail.', method: 'POST', path: '/mods/{mod}/images', scopes: ['mods:write'], created: true, file: 'image/*', fields: { mod: MOD }, required: ['mod'], run: async (a, x, f) => pictured(a, await own(a, x.mod), f!) },
  {
    name: 'edit_image', title: 'Edit an image', about: 'Makes an image the thumbnail, or hides the thumbnail from the slideshow.', method: 'PATCH', path: '/mods/{mod}/images/{image}', scopes: ['mods:write'], fields: { mod: MOD, image: IMAGE, thumbnail: { ...yes('true: use as thumbnail.') }, in_slideshow: yes('Only the thumbnail can be hidden.') }, required: ['mod', 'image'],
    run: async (a, x) => { const p = await own(a, x.mod); if (x.thumbnail === false) throw new Refused('Make another image the thumbnail instead'); if (x.thumbnail) await useAsThumbnail(a.s, a.me, p, x.image); if (x.in_slideshow !== undefined) await showInSlideshow(a.s, a.me, p, x.image, x.in_slideshow); const i = (await getMod(a, p.slug)).images.find((i) => i.id === x.image); if (!i) throw new Refused('Image not found', 404); return i; },
  },
  { name: 'remove_image', title: 'Remove an image', about: 'Removes an image.', method: 'DELETE', path: '/mods/{mod}/images/{image}', scopes: ['mods:write'], removes: true, fields: { mod: MOD, image: IMAGE }, required: ['mod', 'image'], run: async (a, x) => { if (!await removePicture(a.s, a.me, await own(a, x.mod), x.image)) throw new Refused('Image not found', 404); return gone; } },
  // ---- from a repository's CI
  { name: 'ci_token', title: 'Token for a workflow', about: 'Exchanges the ID token of a GitHub Actions run for a token that publishes versions of one mod for 15 minutes. The workflow has to be in the list on the mod’s page “Publish from GitHub”, and its run started by release, push, workflow_dispatch or schedule.', method: 'POST', path: '/ci-token', rest: true, fields: { id_token: text('From GitHub, with this site’s host name as the audience.', { maxLength: 16_000 }), mod: MOD }, required: ['id_token', 'mod'], errors: '403 if the mod does not trust the workflow.', run: (a, x) => forRun(a.s, x.id_token, x.mod) },
];
