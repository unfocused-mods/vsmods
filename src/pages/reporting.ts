// Reporting a mod, a comment or a user. Moderators answer under /moderation.
import { nowNamed } from '../auth/names.ts';
import { Hono } from 'hono';
import { findProject, releasesOf } from '../catalogue/project.ts';
import { limit, Refused, signedIn, type App, type Ctx } from '../http.ts';
import { safeMarkdown } from '../lib/markdown.ts';
import { REASONS, REASONS_FOR, type Kind, type Reason } from '../moderation.ts';
import { page, viewOf } from './layout.ts';
import { chip, html, link, modUrl, option, raw, section, userUrl, type Html } from './parts.ts';

export const reporting = new Hono<App>();
const LEAST = 20, MOST = 5000;

interface Subject { kind: Kind; id: number; name: string; url: string; param: [string, string]; title: string; shown: Html; mine: boolean; versions: string[] }
/** What is reported. Only what this reader can see. */
async function subjectOf(c: Ctx, get: (k: string) => string): Promise<Subject> {
  const { db } = c.get('s'), me = c.get('me'), mod = get('mod'), comment = Number(get('comment')), user = get('user');
  if (mod) {
    let p = await findProject(db, mod, me); if (p && 'moved' in p) p = await findProject(db, p.moved, me);
    if (p && !('moved' in p) && p.status !== 'draft') return { kind: 'project', id: p.id, name: p.name, url: modUrl(p), param: ['mod', p.slug], title: 'Mod', shown: link(modUrl(p), p.name), mine: !!p.role, versions: (await releasesOf(db, p.id)).map((r) => r.version) };
  } else if (Number.isSafeInteger(comment) && comment > 0) {
    const r = await db.one("select c.comment_id, c.body_md, c.user_id, coalesce(u.display_name, c.moddb_name, '') as who, p.slug::text, p.name from comments c join projects p using (project_id) left join users u on u.user_id = c.user_id where c.comment_id = $1 and c.hidden_at is null and p.status in ('published', 'unlisted', 'archived')", [comment]);
    if (r) return { kind: 'comment', id: comment, name: `a comment on ${r.name}`, url: `${modUrl(r as { slug: string }, 'comments')}?at=${comment}#c${comment}`, param: ['comment', String(comment)], title: 'Comment', shown: html`<p>${r.who} on ${link(modUrl(r as { slug: string }), r.name)}</p><div class="copy quote"><div>${raw(safeMarkdown(r.body_md))}</div></div>`, mine: !!me && Number(r.user_id) === Number(me.user_id), versions: [] };
  } else if (user) {
    const r = await db.one('select user_id, handle::text, display_name from users where handle = $1 and deleted_at is null', [(await nowNamed(db, user))?.handle ?? user]);
    if (r) return { kind: 'user', id: r.user_id, name: r.handle, url: userUrl(r.handle), param: ['user', r.handle], title: 'User', shown: link(userUrl(r.handle), r.display_name), mine: !!me && Number(r.user_id) === Number(me.user_id), versions: [] };
  }
  throw new Refused('There is nothing to report at this address.', 404);
}

reporting.get('/report', async (c) => {
  const it = await subjectOf(c, (k) => c.req.query(k) ?? ''), me = c.get('me'), { contact } = c.get('s').config.operator;
  if (!me) return page(c, { title: 'Report', index: false, main: html`<h1>Report</h1><div class="empty"><p class="apart"><a class="btn go" href="/sign-in?next=${encodeURIComponent(`/report?${new URLSearchParams([it.param])}`)}">Sign in</a>${contact && html`<span>Without an account: ${link(`mailto:${contact}`, contact)}</span>`}<a href="/policies/content#report">What to include</a></p></div>` });
  if (it.mine) throw new Refused('This is yours.', 409);
  return page(c, { title: 'Report', index: false, main: html`<h1>Report</h1><form method="post"><input type="hidden" name="${it.param[0]}" value="${it.param[1]}">${section(it.title, it.shown)}
${it.versions.length > 1 && section('Version', html`<select name="version" aria-label="Version">${option('', 'All', '')}${it.versions.slice(0, 200).map((x) => option(x, x, ''))}</select>`)}
${section('Reason', html`<div class="chips" role="radiogroup" aria-label="Reason">${REASONS_FOR[it.kind].map((k) => chip('category', k, REASONS[k], false, 'radio', true))}</div>`, html`Required. ${link('/policies/content', 'Content rules')}`)}
${section('Details', html`<textarea name="body" rows="7" required minlength="${LEAST}" maxlength="${MOST}" aria-label="Details"></textarea>`, html`Required. What is wrong, and where. The author is not told who reported it. For copyright: ${link('/policies/copyright#report', 'what to include')}.`)}
<p class="act publish"><button class="btn go">Send report</button></p></form>` });
});

reporting.post('/report', async (c) => {
  const me = signedIn(c), s = c.get('s'), f = await c.req.formData(), get = (k: string) => String(f.get(k) ?? ''), it = await subjectOf(c, get), category = get('category') as Reason, body = get('body').replace(/\r\n?/g, '\n').trim(), version = get('version');
  if (it.mine) throw new Refused('This is yours.', 409); if (!REASONS_FOR[it.kind].includes(category)) throw new Refused('Choose a reason.');
  if (body.length < LEAST) throw new Refused(`Details: at least ${LEAST} characters.`); if (body.length > MOST) throw new Refused(`Details: ${MOST} characters at most.`);
  await limit(c, 'report', 20, 86_400);
  const whole = version && it.versions.includes(version) ? `Version ${version}\n\n${body}` : body;
  if (!await s.db.one("insert into reports (reporter_id, subject, subject_id, category, body) values ($1, $2, $3, $4, $5) on conflict do nothing returning 1", [me.user_id, it.kind, it.id, category, whole])) throw new Refused('You have reported this already. The report is open.', 409);
  // The policies promise a receipt. Without one the report still stands.
  if (me.email) await s.mail.send(me.email, `Your report: ${it.name}`, `Your report of ${it.name} was received: ${s.config.origin}${it.url}\n\nReason: ${REASONS[category]}\n\n${whole}\n\nA moderator decides. You are told the decision and the reasons by email.`).catch((e: unknown) => console.error('mail', e));
  return c.redirect(`/report/sent?${new URLSearchParams([it.param])}`, 303);
});
reporting.get('/report/sent', async (c) => {
  const it = await subjectOf(c, (k) => c.req.query(k) ?? '').catch(() => null);
  return page(c, { title: 'Report sent', index: false, main: html`<h1>Report sent</h1><div class="empty"><p>A moderator decides. The decision and the reasons are sent to ${c.get('me')?.email ?? 'your email address'}.</p><p>${it ? html`<a class="btn go" href="${it.url}">Back</a>` : html`<a class="btn go" href="/">Home</a>`}</p></div>`, v: await viewOf(c) });
});
