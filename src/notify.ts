// What people are told about: new versions of mods they follow, comments and bug reports on their mods, replies.
import type { Db, Services } from './services.ts';
import { askedCount } from './team.ts';

export const KINDS = [['release', 'New versions of mods you follow'], ['comment', 'Comments on your mods'], ['bug', 'Bug reports on your mods'], ['reply', 'Replies to your comments']] as const;
export type Kind = (typeof KINDS)[number][0];
export const WAYS: [string, string][] = [['off', 'Off'], ['site', 'On site'], ['email', 'On site and by email']];
export const OFTEN: [string, string][] = [['day', 'Once a day'], ['week', 'Once a week']];

const OPEN = "('published', 'unlisted', 'archived')", MOST = 100;
/** One unread row grows. Once it was read, the next one begins. */
const GROWS = `on conflict (user_id, kind, project_id, coalesce(thread_id, 0)) where read_at is null do update set updated_at = now(),
  refs = (array(select x from unnest(notifications.refs) x where x <> all (excluded.refs)) || excluded.refs)[greatest(1, cardinality(notifications.refs) + cardinality(excluded.refs) - ${MOST - 1}):]`;

// ---- telling
/** Tells the followers of a mod about the versions they have not been told about. Of several old ones that came over from the Mod DB at once, only the current one is news. */
export async function announce(db: Db, project: number): Promise<number> {
  const waiting = `select 1 from releases r join projects p using (project_id) where r.project_id = $1 and r.state = 'public' and r.announced_at is null and p.status in ${OPEN}`; if (!await db.one(waiting, [project])) return 0;
  return db.tx(async (t) => {
    // People first and then the mod, as everywhere (holdMod).
    const who = await t.all(`select u.user_id from follows f join users u using (user_id) left join notification_settings s using (user_id) where f.project_id = $1 and f.notify and u.deleted_at is null and coalesce(s.release, 'site') <> 'off' order by u.user_id for key share of u`, [project]);
    if (!await t.one(`select 1 from projects where project_id = $1 and status in ${OPEN} for key share`, [project])) return 0;
    const fresh = await t.all("update releases r set announced_at = now() from projects p where r.project_id = $1 and p.project_id = $1 and r.state = 'public' and r.announced_at is null returning r.release_id as id, r.published_by as by, p.owner_id as owner, r.release_id = p.current_release or r.public_at > now() - interval '2 days' as news", [project]), news = fresh.filter((r) => r.news);
    if (!who.length || !news.length) return 0; const own = new Set([news[0]!.owner, ...news.map((r) => r.by)].map(Number)), l = who.map((u) => Number(u.user_id)).filter((u) => !own.has(u));
    return (await t.all(`insert into notifications (user_id, kind, project_id, refs) select u, 'release', $2, $3::bigint[] from unnest($1::bigint[]) with ordinality x(u, n) order by n ${GROWS} returning 1`, [l, project, news.map((r) => r.id).sort((a, b) => a - b).slice(-MOST)])).length;
  });
}
/** The same, where nobody waits for the answer and nothing fails with it: the hourly work does what was missed. */
export const announceNow = (s: Services, project: number): Promise<unknown> => announce(s.db, project).catch((e: unknown) => console.error('announce', e));
export async function announceMissed(db: Db): Promise<void> {
  for (const p of await db.all(`select distinct r.project_id as id from releases r join projects p using (project_id) where r.state = 'public' and r.announced_at is null and p.status in ${OPEN} limit 500`)) await announce(db, p.id);
}

/** Tells whoever wrote in the thread, and the owner and maintainers of the mod. Somebody who is both is told once. */
export async function tellComment(db: Db, id: number): Promise<void> {
  await db.tx(async (t) => {
    const l = await t.all(`with c as (select * from comments where comment_id = $1 and hidden_at is null)
      select u.user_id, c.project_id, x.thread, c.parent_id, case when x.thread then 'reply' else c.kind end as kind from c cross join (select who.user_id, bool_or(who.thread) as thread from (
          select k.user_id, true as thread from comments k, c where (k.comment_id = c.parent_id or k.parent_id = c.parent_id) and k.hidden_at is null and k.user_id is not null
          union all select p.owner_id, false from projects p, c where p.project_id = c.project_id
          union all select m.user_id, false from project_members m, c where m.project_id = c.project_id and m.accepted_at is not null and m.role = 'maintainer') who group by 1) x
        join users u on u.user_id = x.user_id left join notification_settings s on s.user_id = u.user_id
      where u.user_id is distinct from c.user_id and u.deleted_at is null and not exists (select 1 from user_blocks b where b.user_id = u.user_id and b.kind = 'commenter' and b.ref_id = c.user_id)
        and coalesce(case when x.thread then s.reply when c.kind = 'bug' then s.bug else s.comment end, 'site') <> 'off' order by u.user_id for key share of u`, [id]); if (!l.length) return;
    await t.one(`insert into notifications (user_id, kind, project_id, thread_id, refs) select u, k, $3, case when k = 'reply' then $4::bigint end, array[$5::bigint] from unnest($1::bigint[], $2::text[]) with ordinality x(u, k, n) order by n ${GROWS}`, [l.map((x) => x.user_id), l.map((x) => (x.kind === 'question' ? 'comment' : x.kind)), l[0]!.project_id, l[0]!.parent_id, id]);
  });
}

// ---- reading
/** A mod that this person can open. */
const opens = (u: string) => `(p.status in ${OPEN} or p.owner_id = ${u} or exists (select 1 from project_members m where m.project_id = p.project_id and m.user_id = ${u} and m.accepted_at is not null))`;
/** What is left of a row: versions that were not taken back, comments that were not removed and not written by somebody hidden. */
const left = (u: string) => `case when n.kind = 'release' then array(select r.release_id from releases r where r.release_id = any (n.refs) and r.project_id = n.project_id and r.state = 'public' order by 1)
  else array(select c.comment_id from comments c where c.comment_id = any (n.refs) and c.hidden_at is null and not exists (select 1 from user_blocks b where b.user_id = ${u} and b.kind = 'commenter' and b.ref_id = c.user_id) order by 1) end`;
/** For the number in the header: part of the question that every page asks. */
export const unreadCount = (u: string): string => `((select count(*) from (select * from notifications where user_id = ${u} and read_at is null order by updated_at desc limit ${MOST}) n join projects p using (project_id) where ${opens(u)} and cardinality(${left(u)}) > 0) + ${askedCount(u)})::int`;

export interface Notice {
  id: number; kind: Kind; thread: number | null; at: Date; /** The same, exactly as the database has it. */ until: string; fresh: boolean; refs: number[]; slug: string; name: string; summary: string; category_id: string; labels: bigint; image: string | null; small: string | null;
  versions: string[]; /** The latest first. */ said: { id: number; name: string; body: string }[];
}
/** The newest hundred. `mail`: those of these kinds that are unread and not in an email yet, with only what is new since. */
export async function noticesOf(db: Db, user: number, mail?: Kind[]): Promise<Notice[]> {
  const card = (k: string) => `(select i.${k} from project_images i where i.project_id = p.project_id and i.role = 'card') as`;
  const rows = (await db.all(`select n.notification_id as id, n.kind, n.thread_id as thread, n.updated_at as at, n.updated_at::text as until, n.read_at is null as fresh, n.mailed_at as mailed, p.slug::text, p.name, p.summary, p.category_id, p.labels, ${card('object_key')} image, ${card('small')} small, ${left('$1')} as refs
    from (select * from notifications where user_id = $1 and ($2::text[] is null or kind = any ($2) and read_at is null and updated_at > coalesce(mailed_at, '-infinity')) order by updated_at desc limit ${MOST}) n join projects p using (project_id) where ${opens('$1')} order by n.updated_at desc`, [user, mail ?? null])).filter((n) => n.refs.length);
  const of = (release: boolean) => rows.filter((n) => (n.kind === 'release') === release).flatMap((n) => n.refs), [versions, said] = await Promise.all([
    db.all('select release_id as id, version, announced_at as at from releases where release_id = any ($1::bigint[]) order by version_key', [of(true)]),
    db.all("select c.comment_id as id, coalesce(u.display_name, c.moddb_name, '') as name, left(c.body_md, 400) as body, c.created_at as at from comments c left join users u using (user_id) where c.comment_id = any ($1::bigint[]) order by c.comment_id desc", [of(false)])]);
  return rows.map((n) => { const mine = new Set(n.refs.map(Number)), is = (x: { id?: number; at?: Date }) => mine.has(Number(x.id)) && !(mail && n.mailed && x.at! <= n.mailed); return { ...n, labels: BigInt(n.labels), refs: n.refs.map(Number), versions: n.kind === 'release' ? versions.filter(is).map((r) => r.version) : [], said: n.kind === 'release' ? [] : said.filter(is) } as unknown as Notice; }).filter((n) => n.versions.length + n.said.length);
}
export function titleOf(n: Notice): string {
  if (n.kind === 'release') { const l = n.versions, more = l.length - 4; return `New ${l.length === 1 ? 'version' : 'versions'} of ${n.name}: ${more > 1 ? `${more} older, ${l.slice(-4).join(', ')}` : l.join(', ')}`; }
  const k = n.said.length, one = n.kind === 'bug' ? 'bug report' : n.kind === 'reply' ? 'reply' : 'comment', more = one === 'reply' ? 'replies' : `${one}s`; return `${k === 1 ? one[0]!.toUpperCase() + one.slice(1) : `${k} ${more}`} on ${n.name}`;
}
export const urlOf = (n: Notice): string => { const at = n.said[0]?.id; return n.kind === 'release' ? `/mods/${n.slug}` : n.kind === 'reply' || n.said.length === 1 ? `/mods/${n.slug}/comments?at=${at}#c${at}` : `/mods/${n.slug}/comments#comments`; };

/** What the page of a mod shows of them: its rows, and which comments are new. `one`: a single thread is open. */
export async function shownHere(db: Db, user: number, project: number, shown: number[], one: boolean): Promise<{ rows: { id: number; until: string }[]; fresh: Set<number> }> {
  const l = await db.all(`select notification_id as id, updated_at::text as until, refs from notifications where user_id = $1 and project_id = $2 and read_at is null and (kind = 'release' or refs <@ $3::bigint[] or kind = 'reply' and refs && $3::bigint[] or kind <> 'reply' and not $4)`, [user, project, shown, one]);
  return { rows: l.map((x) => ({ id: x.id, until: x.until })), fresh: new Set(l.flatMap((x) => x.refs.map(Number))) };
}
/** Read as they were when they were shown. One that has grown since stays unread. Without a list, all of them. */
export async function markRead(db: Db, user: number, rows: { id: number; until: string }[] | null, until: string | null = null): Promise<number> {
  await db.one(rows ? 'update notifications n set read_at = now() from unnest($2::bigint[], $3::timestamptz[]) x(id, until) where n.user_id = $1 and n.read_at is null and n.notification_id = x.id and n.updated_at <= x.until' : 'update notifications set read_at = now() where user_id = $1 and read_at is null and updated_at <= $2::timestamptz', rows ? [user, rows.map((r) => r.id), rows.map((r) => r.until)] : [user, until]);
  return (await db.one(`select ${unreadCount('$1::bigint')} as n`, [user]))!.n;
}

// ---- settings
export type Settings = Record<Kind, string> & { often: string };
export const settingsOf = async (db: Db, user: number): Promise<Settings> => (await db.one<Settings>('select release, comment, bug, reply, often from notification_settings where user_id = $1', [user])) ?? { release: 'site', comment: 'site', bug: 'site', reply: 'site', often: 'day' };
export async function saveSettings(db: Db, user: number, s: Settings): Promise<void> {
  await db.one(`insert into notification_settings (user_id, release, comment, bug, reply, often) values ($1, $2, $3, $4, $5, $6) on conflict (user_id) do update set release = excluded.release, comment = excluded.comment, bug = excluded.bug, reply = excluded.reply, often = excluded.often`, [user, s.release, s.comment, s.bug, s.reply, s.often]);
}
const KEY = /^[\da-f]{8}(-[\da-f]{4}){3}-[\da-f]{12}$/;
export const keyExists = async (db: Db, key: string): Promise<boolean> => KEY.test(key) && !!await db.one('select 1 from notification_settings where stop_key = $1', [key]);
export async function stopEmails(db: Db, key: string): Promise<boolean> {
  return KEY.test(key) && !!await db.one(`update notification_settings set ${KINDS.map(([k]) => `${k} = case ${k} when 'email' then 'site' else ${k} end`).join(', ')} where stop_key = $1 returning 1`, [key]);
}

// ---- by email
/** At most so many in an hour. Whoever waited longest is first. */
const SENDS = 300;
export async function sendSummaries(s: Services): Promise<number> {
  const due = await s.db.all(`select s.user_id, u.email::text, s.stop_key, s.mailed_at, array_remove(array[${KINDS.map(([k]) => `case s.${k} when 'email' then '${k}' end`).join(', ')}], null) as kinds from notification_settings s join users u using (user_id)
    where 'email' in (s.release, s.comment, s.bug, s.reply) and u.email is not null and u.deleted_at is null and (s.mailed_at is null or s.mailed_at < now() - case s.often when 'day' then interval '23 hours 30 minutes' else interval '6 days 23 hours 30 minutes' end)
      and exists (select 1 from notifications n where n.user_id = s.user_id and n.read_at is null and n.updated_at > coalesce(n.mailed_at, '-infinity') and case n.kind ${KINDS.map(([k]) => `when '${k}' then s.${k}`).join(' ')} end = 'email') order by s.mailed_at nulls first, s.user_id limit ${SENDS}`);
  let sent = 0; const { origin } = s.config;
  for (const u of due) {
    const l = await noticesOf(s.db, u.user_id, u.kinds); if (!l.length) continue;
    // Written down first: an email that is sent twice is worse than one that is missed when the site stops at this very moment.
    const at = (await s.db.one('update notification_settings set mailed_at = now() where user_id = $1 and mailed_at is not distinct from $2::timestamptz returning mailed_at::text as at', [u.user_id, u.mailed_at]))?.at; if (!at) continue;
    const stop = `${origin}/emails/stop?key=${u.stop_key}`, line = (n: Notice) => `${titleOf(n).replace(/\s+/g, ' ')}\n${origin}${urlOf(n)}`;
    try { await s.mail.send(u.email, `${l.length} ${l.length === 1 ? 'notification' : 'notifications'}`, `${l.slice(0, 30).map(line).join('\n\n')}\n\n${l.length > 30 ? `${l.length - 30} more: ` : 'All: '}${origin}/account/notifications\n\nSettings: ${origin}/account/preferences#notifications\nStop these emails: ${stop}`, { 'List-Unsubscribe': `<${stop}>`, 'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click' }); } catch (e) {
      await s.db.one('update notification_settings set mailed_at = $2 where user_id = $1', [u.user_id, u.mailed_at]); throw e;  // the service is down, or has sent all it may today: the others can wait too
    }
    await s.db.one('update notifications n set mailed_at = $3::timestamptz from unnest($2::bigint[]) x(id) where n.user_id = $1 and n.notification_id = x.id', [u.user_id, l.map((n) => n.id), at]); sent++;
  }
  return sent;
}
