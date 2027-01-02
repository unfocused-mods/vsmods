import type { Me } from '../auth/session.ts';
import { compareVersions, isFinished, type VersionKey } from '../lib/version.ts';
import type { Db } from '../services.ts';

export interface Release {
  release_id: number; version: string; version_key: VersionKey; identifier: string | null; changelog_md: string; state: string; retraction: string | null; downloads: number; public_at: Date | null; created_at: Date;
  file_id: number | null; file_name: string | null; size_bytes: number | null; sha256: Uint8Array | null; games: string[]; lines: string[]; sexual_content: string[] | null; published_by: number | null; programs: string[]; program_reason: string; compiled_code: boolean | null; /** The address of its file on the Mod DB. Null: it is still kept here. */ there: string | null; /** The version that its answers were given for, where that was not this one. */ carried_from: string | null;
}
export interface Project {
  id: number; slug: string; name: string; summary: string; body: string; body_format: string; body_text: string; tags: string[]; kind: string; status: string; side: string | null; obsolete: boolean; obsolete_note: string;
  licence_spdx: string | null; source_access: string | null; source_url: string | null; issues_url: string | null; wiki_url: string | null; website_url: string | null; donate_url: string | null; video_url: string | null;
  official_id: number | null; official_page: number | null; downloads: number; moddb_read_at: Date | null; /** The repository that is named there. */ moddb_source_url: string | null; /** Why it is not shown. */ away: 'gone' | 'owner' | null; follows: number; comments: number; labels: bigint; category_id: string; current_release: number | null; updated_at: Date; published_at: Date | null; created_at: Date;
  owner_id: number; handle: string; author: string; avatar: string; image: string | null; lines: string[]; ids: string[]; lock_reason: string | null; source_correction: string | null; role: 'owner' | 'maintainer' | 'contributor' | null;
  /** Besides the owner. */ team: { handle: string; author: string; avatar: string; role: 'maintainer' | 'contributor' }[];
}

/** A project that this reader may see. Drafts and private ones exist only for their team. */
export async function findProject(db: Db, slug: string, me: Me | null): Promise<Project | { moved: string } | null> {
  const p = await db.one(`select p.*, p.project_id as id, p.slug::text as slug, p.kind::text as kind, p.status::text as status, p.side::text as side, p.source_access::text as source_access, p.comment_count as comments, p.game_lines as lines,
      u.handle::text as handle, u.display_name as author, u.avatar, (select object_key from project_images i where i.project_id = p.project_id and i.role = 'card') as image, array(select coalesce(m.spelled, m.identifier) from mod_ids m where m.project_id = p.project_id order by 1) as ids,
      case when p.owner_id = $2 then 'owner' else (select m.role::text from project_members m where m.project_id = p.project_id and m.user_id = $2 and m.accepted_at is not null) end as role,
      coalesce((select jsonb_agg(jsonb_build_object('handle', t.handle::text, 'author', t.display_name, 'avatar', t.avatar, 'role', m.role::text) order by m.role, m.accepted_at, m.user_id) from project_members m join users t using (user_id) where m.project_id = p.project_id and m.accepted_at is not null and t.deleted_at is null), '[]') as team
    from projects p join users u on u.user_id = p.owner_id where p.slug = $1`, [slug, me?.user_id ?? 0]);
  if (!p) { const old = await db.one('select p.slug::text from project_slugs s join projects p using (project_id) where s.slug = $1', [slug]); return old ? { moved: old.slug } : null; }
  if (['draft', 'private', 'locked'].includes(p.status) && !p.role && me?.role !== 'moderator' && me?.role !== 'admin') return null;
  return { ...p, labels: BigInt(p.labels) } as Project;
}

/** By its number, or by its address when nothing else is known of it yet. */
export async function releasesOf(db: Db, project: number | string, all = false): Promise<Release[]> {
  return db.all<Release>(`select r.release_id, r.version, r.version_key, (select coalesce(m.spelled, m.identifier) from mod_ids m where m.identifier = r.identifier) as identifier, r.changelog_md, r.state::text, r.retraction, r.downloads, r.public_at, r.created_at, r.sexual_content, r.published_by, r.programs, r.program_reason, r.compiled_code, case when f.object_key ~ '^https:' then f.object_key end as there, a.carried_from, f.file_id, f.file_name, f.size_bytes, f.sha256,
      coalesce(g.games, '{}') as games, coalesce(g.lines, '{}') as lines
    from releases r left join release_files f on f.release_id = r.release_id and f.platform = 'any' left join ai_disclosures a on a.release_id = r.release_id
      left join lateral (select array_agg(v.version order by v.version_key) as games, array_agg(distinct v.line) as lines from release_game_versions x join game_versions v on v.version = x.game_version where x.release_id = r.release_id) g on true
    where r.project_id = ${typeof project === 'string' ? '(select project_id from projects where slug = $1)' : '$1'} and (r.state in ('public', 'retracted', 'blocked') or $2) order by r.version_key desc`, [project, all]);
}

/** The newest finished release for a game version, or the newest there is. A held one is in the list only when its author reads. */
export function pickRelease(releases: Release[], line: string): { release: Release | undefined; fits: boolean } {
  const up = releases.filter((r) => r.state === 'public' || r.state === 'held').sort((a, b) => compareVersions(b.version_key, a.version_key)), ok = line ? up.filter((r) => r.lines.includes(line)) : up, best = (l: Release[]) => l.find((r) => isFinished(r.version_key)) ?? l[0];
  return { release: best(ok) ?? best(up), fits: ok.length > 0 };
}

export interface Disclosure { code: string; providers: string[]; provider_other: string; notes: string; declared_at: Date; changed_at: Date | null; correction: string | null; /** The version that these were given for, where they were not given for this one. */ carried_from: string | null; answers: Map<string, string[]> }
export async function disclosureOf(db: Db, release: number): Promise<Disclosure | null> {
  const d = await db.one(`select code::text, providers::text[] as providers, provider_other, notes, declared_at, changed_at, correction, carried_from,
    (select jsonb_object_agg(category || ':' || place, methods::text[]) from ai_answers a where a.release_id = d.release_id) as answers from ai_disclosures d where release_id = $1`, [release]);
  return d ? { ...d, answers: new Map(Object.entries(d.answers ?? {})) } as Disclosure : null;
}
/** The mod is locked first, so that two changes at once are both counted. */
export const recount = async (db: Db, project: number): Promise<void> => { await db.one('select 1 from projects where project_id = $1 for update', [project]); await db.one('update projects set comment_count = (select count(*) from comments where project_id = $1 and hidden_at is null) where project_id = $1', [project]); };
