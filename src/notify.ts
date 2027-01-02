// What people are told about: new versions of mods they follow, comments and bug reports on their mods, replies.
import type { Db, Services } from './services.ts';
import { askedCount } from './team.ts';

export const KINDS = [['release', 'New versions of mods you follow'], ['comment', 'Comments on your mods'], ['bug', 'Bug reports on your mods'], ['reply', 'Replies to your comments']] as const;
export type Kind = (typeof KINDS)[number][0];
export const WAYS: [string, string][] = [['off', 'Off'], ['site', 'On site'], ['email', 'On site and by email']];
export const OFTEN: [string, string][] = [['day', 'Once a day'], ['week', 'Once a week']];

const OPEN = "('published', 'unlisted', 'archived')", MOST = 100;
const hides = (u: string, who: string) => `exists (select 1 from user_blocks b where b.user_id = ${u} and b.kind = 'commenter' and b.ref_id in (${who}))`;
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
  // One mod that fails is no reason for the others to wait.
  for (const p of await db.all(`select distinct r.project_id as id from releases r join projects p using (project_id) where r.state = 'public' and r.announced_at is null and p.status in ${OPEN} limit 500`)) await announce(db, p.id).catch((e: unknown) => console.error('announce', p.id, e));
}

/** Tells whoever wrote in the thread, and the owner and maintainers of the mod. Somebody who is both is told once, and whoever hides its writer, or the one who began the thread, is not. */
export async function tellComment(db: Db, id: number): Promise<void> {
  await db.tx(async (t) => {
    const l = await t.all(`with c as (select k.*, (select r.user_id from comments r where r.comment_id = k.parent_id) as began from comments k where comment_id = $1 and hidden_at is null)
      select u.user_id, c.project_id, x.thread, c.parent_id, case when x.thread then 'reply' else c.kind end as kind from c cross join (select who.user_id, bool_or(who.thread) as thread from (
          select k.user_id, true as thread from comments k, c where (k.comment_id = c.parent_id or k.parent_id = c.parent_id) and k.hidden_at is null and k.user_id is not null
          union all select p.owner_id, false from projects p, c where p.project_id = c.project_id
          union all select m.user_id, false from project_members m, c where m.project_id = c.project_id and m.accepted_at is not null and m.role = 'maintainer') who group by 1) x
        join users u on u.user_id = x.user_id left join notification_settings s on s.user_id = u.user_id
      where u.user_id is distinct from c.user_id and u.deleted_at is null and not ${hides('u.user_id', 'c.user_id, c.began')}
        and coalesce(case when x.thread then s.reply when c.kind = 'bug' then s.bug else s.comment end, 'site') <> 'off' order by u.user_id for key share of u`, [id]); if (!l.length || !await t.one('select 1 from projects where project_id = $1 for key share', [l[0]!.project_id])) return;  // people first and then the mod
    await t.one(`insert into notifications (user_id, kind, project_id, thread_id, refs) select u, k, $3, case when k = 'reply' then $4::bigint end, array[$5::bigint] from unnest($1::bigint[], $2::text[]) with ordinality x(u, k, n) order by n ${GROWS}`, [l.map((x) => x.user_id), l.map((x) => (x.kind === 'question' ? 'comment' : x.kind)), l[0]!.project_id, l[0]!.parent_id, id]);
  });
}

// ---- reading
/** A mod that this person can open. */
const opens = (u: string) => `(p.status in ${OPEN} or p.owner_id = ${u} or exists (select 1 from project_members m where m.project_id = p.project_id and m.user_id = ${u} and m.accepted_at is not null))`;
/** What is left of a row: versions that were not taken back, comments that were not removed, and none by or below somebody hidden. `mail`: only what no email has named. */
const of = (u: string, mail: boolean) => [`r.release_id from releases r where r.release_id = any (n.refs) and r.project_id = n.project_id and r.state = 'public'${mail ? ' and r.release_id <> all (n.mailed)' : ''}`,
  `c.comment_id from comments c where c.comment_id = any (n.refs) and c.hidden_at is null and not ${hides(u, 'c.user_id, (select k.user_id from comments k where k.comment_id = c.parent_id)')}${mail ? ' and c.comment_id <> all (n.mailed)' : ''}`] as const;
const left = (u: string, mail = false) => { const [r, c] = of(u, mail); return `case when n.kind = 'release' then array(select ${r} order by 1) else array(select ${c} order by 1) end`; };
const some = (u: string, mail = false) => { const [r, c] = of(u, mail); return `case when n.kind = 'release' then exists (select ${r}) else exists (select ${c}) end`; };
/** For the number in the header: part of the question that every page asks. */
export const unreadCount = (u: string): string => `((select count(*) from (select * from notifications where user_id = ${u} and read_at is null order by updated_at desc limit ${MOST}) n join projects p using (project_id) where ${opens(u)} and ${some(u)}) + ${askedCount(u)})::int`;
/** A time exactly as the database has it: in millionths of a second. */
const EXACT = '(extract(epoch from n.updated_at) * 1000000)::bigint', time = (n: string) => `'epoch'::timestamptz + ${n} * interval '1 microsecond'`;

export interface Notice {
  id: number; kind: Kind; thread: number | null; at: Date; until: number; fresh: boolean; refs: number[]; slug: string; name: string; summary: string; category_id: string; labels: bigint; image: string | null; small: string | null;
  versions: string[]; /** The latest first. */ said: { id: number; name: string; body: string }[];
}
/** The newest hundred that are unread, and the newest hundred that are not. `mail`: of these kinds, what is unread and in no email yet. */
export async function noticesOf(db: Db, user: number, mail?: Kind[]): Promise<Notice[]> {
  const card = (k: string) => `(select i.${k} from project_images i where i.project_id = p.project_id and i.role = 'card') as`, newest = (which: string) => `(select * from notifications where user_id = $1 and read_at is ${which} order by updated_at desc limit ${MOST})`;
  const rows = (await db.all(`select n.notification_id as id, n.kind, n.thread_id as thread, n.updated_at as at, ${EXACT} as until, n.read_at is null as fresh, p.slug::text, p.name, p.summary, p.category_id, p.labels, ${card('object_key')} image, ${card('small')} small, ${left('$1', !!mail)} as refs
    from ${mail ? '(select * from notifications where user_id = $1 and read_at is null and kind = any ($2))' : `(${newest('null')} union all ${newest('not null')})`} n join projects p using (project_id) where ${opens('$1')} and ${some('$1', !!mail)} order by n.updated_at desc${mail ? ` limit ${MOST}` : ''}`, mail ? [user, mail] : [user]));
  const all = (release: boolean) => rows.filter((n) => (n.kind === 'release') === release).flatMap((n) => n.refs), [versions, said] = await Promise.all([
    db.all('select release_id as id, version from releases where release_id = any ($1::bigint[]) order by version_key', [all(true)]),
    db.all("select c.comment_id as id, coalesce(u.display_name, c.moddb_name, '') as name, left(c.body_md, 400) as body from comments c left join users u using (user_id) where c.comment_id = any ($1::bigint[]) order by c.comment_id desc", [all(false)])]);
  return rows.map((n) => { const mine = new Set(n.refs.map(Number)), is = (x: { id?: number }) => mine.has(Number(x.id)); return { ...n, labels: BigInt(n.labels), until: Number(n.until), refs: [...mine], versions: n.kind === 'release' ? versions.filter(is).map((r) => r.version) : [], said: n.kind === 'release' ? [] : said.filter(is) } as unknown as Notice; }).filter((n) => n.versions.length + n.said.length);
}
export function titleOf(n: Notice): string {
  if (n.kind === 'release') { const l = n.versions, more = l.length - 4; return `New ${l.length === 1 ? 'version' : 'versions'} of ${n.name}: ${more > 1 ? `${more} older, ${l.slice(-4).join(', ')}` : l.join(', ')}`; }
  const k = n.said.length, one = n.kind === 'bug' ? 'bug report' : n.kind === 'reply' ? 'reply' : 'comment', more = one === 'reply' ? 'replies' : `${one}s`; return `${k === 1 ? one[0]!.toUpperCase() + one.slice(1) : `${k} ${more}`} on ${n.name}`;
}
export const urlOf = (n: Notice): string => { const at = n.said[0]?.id; return n.kind === 'release' ? `/mods/${n.slug}` : n.kind === 'reply' || n.said.length === 1 ? `/mods/${n.slug}/comments?at=${at}#c${at}` : `/mods/${n.slug}/comments#comments`; };

/** What the page of a mod shows of them: its new versions, and which of these comments are new. */
export async function shownHere(db: Db, user: number, project: number, shown: number[]): Promise<{ rows: { id: number; until: number }[]; fresh: Set<number> }> {
  const l = await db.all(`select n.notification_id as id, ${EXACT} as until, n.kind, n.refs from notifications n where user_id = $1 and project_id = $2 and read_at is null`, [user, project]), here = new Set(shown.map(Number));
  return { rows: l.filter((x) => x.kind === 'release').map((x) => ({ id: Number(x.id), until: Number(x.until) })), fresh: new Set(l.filter((x) => x.kind !== 'release').flatMap((x) => x.refs.map(Number)).filter((x) => here.has(x))) };
}
const unreadOf = async (db: Db, user: number): Promise<number> => (await db.one(`select ${unreadCount('$1::bigint')} as n`, [user]))!.n;
/** Read as they were when they were shown. One that has grown since stays unread. Without a list, all of them. */
export async function markRead(db: Db, user: number, rows: { id: number; until: number }[] | null, until = 0, /** Only about this mod. */ project: number | null = null): Promise<number> {
  await db.one(rows ? `update notifications n set read_at = now() from unnest($2::bigint[], $3::bigint[]) x(id, until) where n.user_id = $1 and n.read_at is null and n.notification_id = x.id and n.updated_at <= ${time('x.until')} and ($4::bigint is null or n.project_id = $4)` : `update notifications set read_at = now() where user_id = $1 and read_at is null and updated_at <= ${time('$2::bigint')} and ($3::bigint is null or project_id = $3)`, rows ? [user, rows.map((r) => r.id), rows.map((r) => r.until), project] : [user, until, project]);
  return unreadOf(db, user);
}
/** These comments were on the screen. A row with others in it keeps those. */
export async function markSeen(db: Db, user: number, project: number, seen: number[]): Promise<number> {
  await db.tx(async (t) => {
    const l = await t.all("select notification_id as id from notifications where user_id = $1 and project_id = $2 and kind <> 'release' and read_at is null and refs && $3::bigint[] order by notification_id for update", [user, project, seen]);
    if (l.length) await t.one(`update notifications n set refs = case when cardinality(x.rest) = 0 then n.refs else x.rest end, read_at = case when cardinality(x.rest) = 0 then now() end
      from (select n.notification_id, array(select r from unnest(${left('$1::bigint')}) r where r <> all ($3::bigint[])) as rest from notifications n where n.notification_id = any ($2::bigint[])) x where n.notification_id = x.notification_id`, [user, l.map((x) => x.id), seen]);
  });
  return unreadOf(db, user);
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
/** At most so many in an hour, and so many in a day: sign-in links go out through the same service and have to get through. Whoever waited longest is first. */
const HOUR = 300, DAY = 1000;
/** The service sends nothing more for now, to anybody. */
const isFull = (e: unknown): boolean => /limit|quota|\b429\b/i.test(`${(e as { code?: string })?.code ?? ''} ${(e as Error)?.message ?? ''}`);
export async function sendSummaries(s: Services): Promise<number> {
  const today = (await s.db.one("select count(*)::int as n from notification_settings where mailed_at > now() - interval '24 hours'"))!.n, due = await s.db.all(`select s.user_id, u.email::text, s.stop_key, s.mailed_at::text as last, array_remove(array[${KINDS.map(([k]) => `case s.${k} when 'email' then '${k}' end`).join(', ')}], null) as kinds from notification_settings s join users u using (user_id)
    where 'email' in (s.release, s.comment, s.bug, s.reply) and u.email is not null and u.deleted_at is null and (s.mailed_at is null or s.mailed_at < now() - case s.often when 'day' then interval '23 hours 30 minutes' else interval '6 days 23 hours 30 minutes' end)
      and exists (select 1 from notifications n join projects p using (project_id) where n.user_id = s.user_id and n.read_at is null and not n.refs <@ n.mailed and case n.kind ${KINDS.map(([k]) => `when '${k}' then s.${k}`).join(' ')} end = 'email' and ${opens('s.user_id')} and ${some('s.user_id', true)})
    order by s.mailed_at nulls first, s.user_id limit $1`, [Math.max(0, Math.min(HOUR, DAY - today))]);
  let sent = 0, failed = 0; const { origin } = s.config;
  for (const u of due) {
    const l = await noticesOf(s.db, u.user_id, u.kinds); if (!l.length) continue;
    // Written down first: an email that is sent twice is worse than one that is late because the site stopped at this very moment.
    if (!await s.db.one('update notification_settings set mailed_at = now() where user_id = $1 and mailed_at is not distinct from $2::text::timestamptz returning 1', [u.user_id, u.last])) continue;
    const stop = `${origin}/emails/stop?key=${u.stop_key}`, line = (n: Notice) => `${titleOf(n).replace(/\s+/g, ' ')}\n${origin}${urlOf(n)}`;
    try { await s.mail.send(u.email, `${l.length} ${l.length === 1 ? 'notification' : 'notifications'}`, `${l.slice(0, 30).map(line).join('\n\n')}\n\n${l.length > 30 ? `${l.length - 30} more: ` : 'All: '}${origin}/account/notifications\n\nSettings: ${origin}/account/preferences#notifications\nStop these emails: ${stop}`, { 'List-Unsubscribe': `<${stop}>`, 'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click' }); failed = 0; } catch (e) {
      console.error('summary', e); if (isFull(e)) { await s.db.one('update notification_settings set mailed_at = $2::text::timestamptz where user_id = $1', [u.user_id, u.last]); break; }
      // An address that is refused, or no clear answer: it may have been sent, so the next try is a day or a week later, and it does not hold up the others.
      if (++failed === 3) break; continue;
    }
    await s.db.one('update notifications n set mailed = array(select r from unnest(n.refs) r where r = any (n.mailed || x.sent)) from jsonb_to_recordset($2::text::jsonb) as x(id bigint, sent bigint[]) where n.user_id = $1 and n.notification_id = x.id', [u.user_id, JSON.stringify(l.map((n) => ({ id: n.id, sent: n.refs })))]); sent++;
  }
  return sent;
}
