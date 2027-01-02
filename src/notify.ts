// What people are told about: new versions of mods they follow, and versions of their own mods that they have to answer for.
import type { Db, Services } from './services.ts';
import { askedCount } from './team.ts';

export const KINDS = [['release', 'New versions of mods you follow'], ['answers', 'New versions of your mods with AI usage to confirm']] as const;
export type Kind = (typeof KINDS)[number][0];
export const WAYS: [string, string][] = [['off', 'Off'], ['site', 'On site'], ['email', 'On site and by email']];
export const OFTEN: [string, string][] = [['day', 'Once a day'], ['week', 'Once a week']];

const OPEN = "('published')", MOST = 100;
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

/** Tells the owner and the maintainers of a mod that one of its versions has the answers of the one before, or none. */
export async function askNow(s: Services, project: number, release: number): Promise<void> {
  await s.db.tx(async (t) => {
    const who = await t.all(`select u.user_id from users u left join notification_settings s using (user_id) where u.deleted_at is null and coalesce(s.answers, 'site') <> 'off' and u.user_id in (select owner_id from projects where project_id = $1 union all select user_id from project_members where project_id = $1 and role = 'maintainer' and accepted_at is not null) order by u.user_id for key share of u`, [project]);
    if (!who.length || !await t.one('select 1 from projects where project_id = $1 for key share', [project])) return;  // people first and then the mod
    await t.one(`insert into notifications (user_id, kind, project_id, refs) select u, 'answers', $2, array[$3::bigint] from unnest($1::bigint[]) with ordinality x(u, n) order by n ${GROWS}`, [who.map((u) => u.user_id), project, release]);
  }).catch((e: unknown) => console.error('ask', e));
}

// ---- reading
/** A mod that this person can open. */
const opens = (u: string) => `(p.status in ${OPEN} or p.owner_id = ${u} or exists (select 1 from project_members m where m.project_id = p.project_id and m.user_id = ${u} and m.accepted_at is not null))`;
/** What is left of a row: versions that were not taken back, or that still wait for an answer. `mail`: only what no email has named. */
const of = (mail: boolean) => `r.release_id from releases r where r.release_id = any (n.refs) and r.project_id = n.project_id and (case n.kind when 'release' then r.state = 'public' else r.state = 'held' or (r.state = 'public' and exists (select 1 from ai_disclosures a where a.release_id = r.release_id and a.carried_from is not null)) end)${mail ? ' and r.release_id <> all (n.mailed)' : ''}`;
const left = (mail = false) => `array(select ${of(mail)} order by 1)`, some = (mail = false) => `n.kind in ('release', 'answers') and exists (select ${of(mail)})`;
/** For the number in the header: part of the question that every page asks. */
export const unreadCount = (u: string): string => `((select count(*) from (select * from notifications where user_id = ${u} and read_at is null order by updated_at desc limit ${MOST}) n join projects p using (project_id) where ${opens(u)} and ${some()}) + ${askedCount(u)})::int`;
/** A time exactly as the database has it: in millionths of a second. */
const EXACT = '(extract(epoch from n.updated_at) * 1000000)::bigint', time = (n: string) => `'epoch'::timestamptz + ${n} * interval '1 microsecond'`;

export interface Notice {
  id: number; kind: Kind; at: Date; until: number; fresh: boolean; refs: number[]; slug: string; name: string; summary: string; category_id: string; labels: bigint; image: string | null; small: string | null;
  versions: string[]; /** One of them is not shown to anybody until it is answered. */ held: boolean;
}
/** The newest hundred that are unread, and the newest hundred that are not. `mail`: of these kinds, what is unread and in no email yet. */
export async function noticesOf(db: Db, user: number, mail?: Kind[]): Promise<Notice[]> {
  const card = (k: string) => `(select i.${k} from project_images i where i.project_id = p.project_id and i.role = 'card') as`, newest = (which: string) => `(select * from notifications where user_id = $1 and read_at is ${which} order by updated_at desc limit ${MOST})`;
  const rows = (await db.all(`select n.notification_id as id, n.kind, n.updated_at as at, ${EXACT} as until, n.read_at is null as fresh, p.slug::text, p.name, p.summary, p.category_id, p.labels, ${card('object_key')} image, ${card('small')} small, ${left(!!mail)} as refs
    from ${mail ? '(select * from notifications where user_id = $1 and read_at is null and kind = any ($2))' : `(${newest('null')} union all ${newest('not null')})`} n join projects p using (project_id) where ${opens('$1')} and ${some(!!mail)} order by n.updated_at desc${mail ? ` limit ${MOST}` : ''}`, mail ? [user, mail] : [user]));
  const versions = await db.all('select release_id as id, version, state::text from releases where release_id = any ($1::bigint[]) order by version_key', [rows.flatMap((n) => n.refs)]);
  return rows.map((n) => { const mine = new Set(n.refs.map(Number)), l = versions.filter((r) => mine.has(Number(r.id))); return { ...n, labels: BigInt(n.labels), until: Number(n.until), refs: [...mine], versions: l.map((r) => r.version), held: l.some((r) => r.state === 'held') } as unknown as Notice; }).filter((n) => n.versions.length);
}
export function titleOf(n: Notice): string {
  const l = n.versions, more = l.length - 4, which = more > 1 ? `${more} older, ${l.slice(-4).join(', ')}` : l.join(', ');
  return n.kind === 'release' ? `New ${l.length === 1 ? 'version' : 'versions'} of ${n.name}: ${which}` : `AI usage to ${n.held ? 'declare' : 'confirm'}: ${n.name} ${which}`;
}
export const urlOf = (n: Notice): string => (n.kind === 'release' ? `/mods/${n.slug}` : `/account/mods/${n.slug}${n.held ? '/finish' : ''}`);

/** What counts as read when the page of a mod is opened: its new versions. */
export const shownHere = async (db: Db, user: number, project: number): Promise<{ id: number; until: number }[]> => (await db.all(`select n.notification_id as id, ${EXACT} as until from notifications n where user_id = $1 and project_id = $2 and kind = 'release' and read_at is null`, [user, project])).map((x) => ({ id: Number(x.id), until: Number(x.until) }));
const unreadOf = async (db: Db, user: number): Promise<number> => (await db.one(`select ${unreadCount('$1::bigint')} as n`, [user]))!.n;
/** Read as they were when they were shown. One that has grown since stays unread. Without a list, all of them. */
export async function markRead(db: Db, user: number, rows: { id: number; until: number }[] | null, until = 0, /** Only about this mod. */ project: number | null = null): Promise<number> {
  await db.one(rows ? `update notifications n set read_at = now() from unnest($2::bigint[], $3::bigint[]) x(id, until) where n.user_id = $1 and n.read_at is null and n.notification_id = x.id and n.updated_at <= ${time('x.until')} and ($4::bigint is null or n.project_id = $4)` : `update notifications set read_at = now() where user_id = $1 and read_at is null and updated_at <= ${time('$2::bigint')} and ($3::bigint is null or project_id = $3)`, rows ? [user, rows.map((r) => r.id), rows.map((r) => r.until), project] : [user, until, project]);
  return unreadOf(db, user);
}
// ---- settings
export type Settings = Record<Kind, string> & { often: string };
export const settingsOf = async (db: Db, user: number): Promise<Settings> => (await db.one<Settings>('select release, answers, often from notification_settings where user_id = $1', [user])) ?? { release: 'site', answers: 'site', often: 'day' };
export async function saveSettings(db: Db, user: number, s: Settings): Promise<void> {
  await db.one(`insert into notification_settings (user_id, release, answers, often) values ($1, $2, $3, $4) on conflict (user_id) do update set release = excluded.release, answers = excluded.answers, often = excluded.often`, [user, s.release, s.answers, s.often]);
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
    where 'email' in (s.release, s.answers) and u.email is not null and u.deleted_at is null and (s.mailed_at is null or s.mailed_at < now() - case s.often when 'day' then interval '23 hours 30 minutes' else interval '6 days 23 hours 30 minutes' end)
      and exists (select 1 from notifications n join projects p using (project_id) where n.user_id = s.user_id and n.read_at is null and not n.refs <@ n.mailed and case n.kind ${KINDS.map(([k]) => `when '${k}' then s.${k}`).join(' ')} else 'off' end = 'email' and ${opens('s.user_id')} and ${some(true)})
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
