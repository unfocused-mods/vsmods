import { Hono } from 'hono';
import { game } from './api/game.ts';
import { mcp } from './api/mcp.ts';
import { v1 } from './api/v1.ts';
import { identity } from './auth/identity.ts';
import { connecting, oauth } from './auth/oauth.ts';
import { auth, confirmPage, heldForm } from './auth/routes.ts';
import { changed, headers, notTooOften, type Refused, sameSite, testSite, whoIsAsking, type App, type Ctx } from './http.ts';
import { access } from './pages/access.ts';
import { account } from './pages/account.ts';
import { data } from './pages/data.ts';
import { page } from './pages/layout.ts';
import { lists } from './pages/lists.ts';
import { moderation } from './pages/moderation.ts';
import { notifications } from './pages/notifications.ts';
import { mod, Moved } from './pages/mod.ts';
import { html, titled } from './pages/parts.ts';
import { policies } from './pages/policies.ts';
import { editing } from './pages/editing.ts';
import { importing } from './pages/importing.ts';
import { files } from './pages/files.ts';
import { reference } from './pages/reference.ts';
import { polls } from './pages/polls.ts';
import { reporting } from './pages/reporting.ts';
import { setup } from './pages/setup.ts';
import { team } from './pages/team.ts';
import { refusalOf } from './lib/refused.ts';
import type { Services } from './services.ts';

/** Without services here, each request brings its own: on Cloudflare the database connection belongs to the request. */
export function createApp(s?: Services): Hono<App> {
  const app = new Hono<App>();
  app.use(async (c, next) => { c.set('s', s ?? c.env.s!); c.set('me', null); return next(); });
  app.use(headers, testSite);
  for (const part of [v1, mcp, oauth]) app.route('/', part);  // for programs: these look at the token that came with the request, and never at a cookie
  // A page from before the last release asks for a script of that release.
  app.get('/s/:old/:file{[a-z]+\\.(?:js|css)}', (c) => { const { shelf } = c.get('s'), { old, file } = c.req.param(); return `/s/${old}` === shelf ? c.text('File not found.', 404) : c.redirect(`${shelf}/${file}`, 302); });
  // Up to 1.21 the game asks for these with POST. Nothing is changed by it, and nobody is asking but the game.
  app.on('POST', ['/api/mods', '/api/mod/:id', '/api/gameversions'], (c) => app.fetch(new Request(c.req.url, { headers: { accept: 'application/json' } }), c.env));
  app.use(notTooOften, sameSite, changed, whoIsAsking);
  app.get('/robots.txt', (c) => c.text('User-agent: *\nDisallow: /account\nDisallow: /sign-in\nDisallow: /search\nDisallow: /report\nDisallow: /emails\nDisallow: /oauth\n'));
  app.route('/', game);
  for (const part of [lists, mod, reporting, moderation, importing, notifications, files, team, editing, account, access, connecting, identity, data, auth, reference, policies, setup, polls]) app.route('/', part);
  app.notFound((c) => say(c, 'Page not found.', 404));
  app.onError((e, c) => {
    if (e instanceof Moved) return c.redirect(e.to, 301);
    const no = refusalOf(e); if (no?.after) c.header('retry-after', String(no.after)); if (no) return say(c, no.message, no.status);
    console.error(e);
    return say(c, 'Something went wrong.', 500);
  });
  return app;
}

/** The same words for a person, as a page, and for a script, as text. */
async function say(c: Ctx, words: string, status: Refused['status'] | 500): Promise<Response> {
  if (!c.req.header('accept')?.includes('text/html')) return c.text(words, status);
  // The page a form was sent from. With "again" it puts back what had been filled in (publish.js).
  const sent = c.req.header('referer'), from = c.req.method === 'POST' && sent?.startsWith(`${c.get('s').config.origin}/`) ? new URL(sent) : null, form = from && (from.pathname === c.req.path ? `${from.pathname}?again=1` : from.pathname + from.search), here = c.req.method === 'GET' ? c.req.path : form ?? '/';
  const back = status === 401 && !c.get('me') ? html`<a class="btn go" href="/sign-in?next=${encodeURIComponent(here)}">Sign in</a>` : status === 403 && words.startsWith('Confirm') ? html`<a class="btn go" href="/confirm?next=${encodeURIComponent(here)}">Confirm</a>` : form ? html`<a class="btn go" href="${form}">Back</a>` : html`<a href="/">Home</a>`;
  // What was sent waits on the page that asks for the confirmation, and is sent again after it.
  if (status === 403 && words.startsWith('Confirm') && form) { const held = await heldForm(c, form); if (held) return confirmPage(c, form, held, 403); }
  try { return await page(c, { title: words.replace(/\.$/, ''), index: false, status, main: html`${titled(words.replace(/\.$/, ''))}<div class="empty">${form?.endsWith('?again=1') && html`<p>Your answers are kept.</p>`}<p>${back}</p></div>` }); } catch (e) { console.error(e); return c.text(words, status); }
}
