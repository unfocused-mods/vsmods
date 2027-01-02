// Publishing from a repository on GitHub, with no password stored there. A run of a workflow shows GitHub's signed statement of who it is, and gets a token for one mod that lasts a quarter of an hour.
import type { Project } from '../catalogue/project.ts';
import { Refused } from '../http.ts';
import { fromBase64url, utf8 } from '../lib/bytes.ts';
import { stillMay } from '../team.ts';
import type { Db, Services } from '../services.ts';
import { addToken, type Built } from './access.ts';
import type { Me } from './session.ts';

const ISSUER = 'https://token.actions.githubusercontent.com', LASTS = 900, MOST = 10;
/** What the statement has to be addressed to. */
export const audience = (s: Services): string => new URL(s.config.origin).host;

// ---- who may publish
export interface Publisher { id: number; repository: string; workflow: string; environment: string; created_at: Date; used_at: Date | null; user_id: number; by: string }
export const publishersOf = (db: Db, project: number): Promise<Publisher[]> => db.all<Publisher>('select t.publisher_id as id, t.repository, t.workflow, t.environment, t.created_at, t.used_at, t.user_id, u.display_name as by from trusted_publishers t join users u using (user_id) where t.project_id = $1 order by t.created_at, t.publisher_id', [project]);

/** The number of an account on GitHub. Its name can go to somebody else. */
async function ownerOf(s: Services, owner: string): Promise<{ id: string; name: string } | null> {
  const ask = async (url: string): Promise<Response | null> => s.fetch(url, { headers: { accept: 'application/json', 'user-agent': 'vsmods' }, redirect: 'manual', signal: AbortSignal.timeout(6000) }).catch(() => null);
  const r = await ask(`https://api.github.com/users/${owner}`);
  if (r?.status === 404) return null; if (r?.ok) { const u = await r.json().catch(() => null) as { id?: unknown; login?: unknown } | null; if (typeof u?.id === 'number' && typeof u.login === 'string') return { id: String(u.id), name: u.login }; } else await r?.body?.cancel();
  // Its API answers only so many questions an hour. The address of the picture has the number too.
  const p = await ask(`https://github.com/${owner}.png`), id = /^https:\/\/avatars\.githubusercontent\.com\/u\/(\d+)/.exec(p?.headers.get('location') ?? '')?.[1]; await p?.body?.cancel();
  if (id) return { id, name: owner }; if (p?.status === 404) return null; throw new Refused('GitHub did not answer. Try again later.', 409);
}
export async function addPublisher(s: Services, me: Me, p: Project, f: FormData): Promise<void> {
  const one = (k: string) => String(f.get(k) ?? '').trim(), [, owner, name] = /^(?:https:\/\/github\.com\/)?([A-Za-z0-9](?:[A-Za-z0-9-]{0,38}))\/([\w.-]{1,100}?)(?:\.git)?\/?$/.exec(one('repository')) ?? [], workflow = one('workflow').replace(/^\.github\/workflows\//, ''), environment = one('environment');
  if (!owner || !name) throw new Refused('Repository has to be OWNER/NAME.'); if (!/^[\w. -]{1,100}\.ya?ml$/.test(workflow)) throw new Refused('Workflow has to be the name of a file that ends in .yml or .yaml.'); if (environment.length > 255) throw new Refused('Environment: 255 characters at most.');
  const o = await ownerOf(s, owner); if (!o) throw new Refused(`There is no account ${owner} on GitHub.`, 404);
  await s.db.tx(async (t) => {
    await stillMay(t, me, p.id); if ((await t.one('select count(*)::int as n from trusted_publishers where project_id = $1', [p.id]))!.n >= MOST) throw new Refused(`${MOST} workflows at most.`, 409);
    const r = await t.one('insert into trusted_publishers (project_id, issuer, repository, repository_owner_id, workflow, environment, user_id) values ($1, $2, $3, $4, $5, $6, $7) on conflict do nothing returning 1', [p.id, ISSUER, `${o.name}/${name}`, o.id, workflow, environment, me.user_id]); if (!r) throw new Refused('This workflow is already in the list.', 409);
    await t.one("insert into audit_log (actor_id, via, action, subject, subject_id, detail) values ($1, 'session', 'publisher.add', 'project', $2, $3::text::jsonb)", [me.user_id, p.id, JSON.stringify({ repository: `${o.name}/${name}`, workflow, environment })]);
  });
}
export async function removePublisher(s: Services, me: Me, p: Project, id: number): Promise<void> {
  await s.db.tx(async (t) => {
    await stillMay(t, me, p.id); const r = await t.one('delete from trusted_publishers where project_id = $1 and publisher_id = $2 returning repository, workflow, environment', [p.id, id]); if (!r) throw new Refused('Workflow not found.', 404);
    await t.one("insert into audit_log (actor_id, via, action, subject, subject_id, detail) values ($1, 'session', 'publisher.remove', 'project', $2, $3::text::jsonb)", [me.user_id, p.id, JSON.stringify(r)]);
  });
}

// ---- GitHub's statement
type Claims = Record<string, unknown>;
interface Key { kid: string; kty: string; n: string; e: string }
/** GitHub's public keys. Asked for again when one is used that is not known yet, once a minute at most. */
async function keyOf(s: Services, kid: string): Promise<Key | undefined> {
  const had = await s.cache.get<{ at: number; keys: Key[] }>('github:keys'), k = had?.keys.find((x) => x.kid === kid); if (k) return k; if (had && Date.now() - had.at < 60_000) return undefined;
  const r = await s.fetch(`${ISSUER}/.well-known/jwks`, { redirect: 'manual', signal: AbortSignal.timeout(6000) }).catch(() => null), j = r?.ok ? await r.json().catch(() => null) as { keys?: Key[] } | null : null; if (!j?.keys) throw new Refused('GitHub did not answer. Try again later.', 409);
  const keys = j.keys.filter((x) => x.kty === 'RSA' && typeof x.kid === 'string').map(({ kid, kty, n, e }) => ({ kid, kty, n, e })); await s.cache.put('github:keys', { at: Date.now(), keys }, 3600); return keys.find((x) => x.kid === kid);
}
const part = (t: string): any => { try { return JSON.parse(new TextDecoder().decode(fromBase64url(t))); } catch { return null; } };
export async function readStatement(s: Services, token: string): Promise<Claims> {
  const no = (why: string) => new Refused(`id_token: ${why}`, 401), [a, b, c, ...more] = token.split('.'), head = a && part(a), claims = b && part(b) as Claims; if (token.length > 16_000 || !head || !claims || !c || more.length) throw no('not a token from GitHub Actions');
  if (head.alg !== 'RS256' || typeof head.kid !== 'string' || claims.iss !== ISSUER) throw no('not a token from GitHub Actions');
  const k = await keyOf(s, head.kid); if (!k) throw no('signed with an unknown key');
  const key = await crypto.subtle.importKey('jwk', { kty: k.kty, n: k.n, e: k.e, alg: 'RS256' }, { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['verify']); let mark: Uint8Array<ArrayBuffer>; try { mark = fromBase64url(c); } catch { throw no('not a token from GitHub Actions'); }
  if (!await crypto.subtle.verify('RSASSA-PKCS1-v1_5', key, mark, utf8(`${a}.${b}`))) throw no('the signature is wrong');
  const now = Date.now() / 1000, n = (k: string) => (typeof claims[k] === 'number' ? claims[k] as number : NaN);
  if (claims.aud !== audience(s)) throw no(`the audience has to be ${audience(s)}`); if (!(n('exp') > now - 30)) throw no('it has expired'); if (n('nbf') > now + 60 || n('iat') > now + 60) throw no('it is not valid yet'); if (typeof claims.jti !== 'string' || !claims.jti) throw no('jti is missing');
  return claims;
}
export const STARTED = ['release', 'push', 'workflow_dispatch', 'schedule'];
/** A token for the mod, for this run. */
export async function forRun(s: Services, token: string, mod: string): Promise<{ token: string; expires_in: number }> {
  const c = await readStatement(s, token), t = (k: string) => (typeof c[k] === 'string' ? c[k] as string : ''), repository = t('repository'), event = t('event_name');
  // Anything else can be started by people who have no say in the repository.
  if (!STARTED.includes(event)) throw new Refused(`A run started by ${event || 'an unknown event'} cannot publish. It has to be one of: ${STARTED.join(', ')}`, 403);
  const ref = t('workflow_ref'), lead = `${repository}/.github/workflows/`, workflow = ref.toLowerCase().startsWith(lead.toLowerCase()) ? ref.slice(lead.length).split('@')[0]! : '';
  const p = workflow && await s.db.one(`select t.publisher_id, t.user_id, t.project_id from trusted_publishers t join users u using (user_id) join projects p using (project_id) where (p.slug = $1 or p.project_id = (select m.project_id from mod_ids m where m.identifier = lower($1))) and t.issuer = $2 and lower(t.repository) = lower($3) and t.repository_owner_id = $4 and t.workflow = $5 and (t.environment = '' or lower(t.environment) = lower($6)) and u.deleted_at is null
      and (p.owner_id = t.user_id or exists (select 1 from project_members m where m.project_id = p.project_id and m.user_id = t.user_id and m.role = 'maintainer' and m.accepted_at is not null)) order by p.slug = $1 and p.project_id is distinct from (select m.project_id from mod_ids m where m.identifier = lower($1)), t.environment = '', t.publisher_id limit 1`, [mod, ISSUER, repository, t('repository_owner_id'), workflow, t('environment')]);
  if (!p) throw new Refused(`There is no mod ${mod} that trusts this workflow: repository ${repository || '?'}, workflow ${workflow || '?'}, environment ${t('environment') || 'none'}`, 403);
  const number = t('repository_id'); if (!/^\d+$/.test(number)) throw new Refused('id_token: repository_id is missing', 401);
  if (!await s.db.one('update trusted_publishers set repository_id = $2 where publisher_id = $1 and coalesce(repository_id, $2) = $2 returning 1', [p.publisher_id, number])) throw new Refused(`${repository} is not the repository that published before. It was deleted and made again. Remove the workflow from the mod and add it again`, 403);
  if (await s.cache.add(`github:used:${t('jti')}`, 3600) > 1) throw new Refused('id_token: it was used before', 401);
  const built: Built = { repository, commit: t('sha'), ref: t('ref'), workflow, run: /^\d+$/.test(t('run_id')) ? `https://github.com/${repository}/actions/runs/${t('run_id')}` : '', public: t('repository_visibility') === 'public' };
  const { secret } = await addToken(s.db, { kind: 'ci', user: p.user_id, project: p.project_id, label: repository, scopes: ['versions:write'], seconds: LASTS, publisher: p.publisher_id, built }); await s.db.one('update trusted_publishers set used_at = now() where publisher_id = $1', [p.publisher_id]);
  return { token: secret, expires_in: LASTS };
}
