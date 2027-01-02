// Tokens that people make, the apps that they connected, and the workflows that may publish a mod.
import { Hono } from 'hono';
import { appsOf, changeable, LASTS, newToken, removeApp, removeToken, SCOPES, scopeName, tokensOf } from '../auth/access.ts';
import { addPublisher, audience, publishersOf, removePublisher, STARTED } from '../auth/github.ts';
import { isStrong } from '../auth/session.ts';
import { releasesOf } from '../catalogue/project.ts';
import { confirmed, limit, Refused, signedIn, type App, type Ctx } from '../http.ts';
import { tell } from '../lib/tell.ts';
import { mine, needsKey } from './forms.ts';
import { accountNav, page, viewOf } from './layout.ts';
import { ago, day, html, link, option, section, things, titled, type Html } from './parts.ts';

export const access = new Hono<App>();
const can = (scopes: string[], mod: string | null): string => `${scopes.map(scopeName).join(', ')}.${mod ? ` ${mod} only.` : ''}`;
const used = (d: Date | null): string => (d ? `Last used ${ago(d).toLowerCase()}.` : 'Not used yet.');
const remove = (to: string, id: number, label: string): Html => html`<form method="post" action="${to}"><input type="hidden" name="id" value="${id}"><button class="link">${label}</button></form>`;
const id = async (c: Ctx): Promise<number> => { const n = Number((await c.req.formData()).get('id')); return Number.isSafeInteger(n) ? n : 0; };

async function show(c: Ctx, made?: { secret: string; label: string }): Promise<Response> {
  const me = signedIn(c), { db } = c.get('s'), [v, tokens, apps, mods] = await Promise.all([viewOf(c), tokensOf(db, me.user_id), appsOf(db, me.user_id), changeable(db, me.user_id)]);
  const r = await page(c, { v, title: 'Tokens and apps', index: false, side: accountNav(c, v), main: html`${titled('Tokens and apps', html`<a class="btn" href="/api#access">API</a>`)}
${made && html`<section class="ask"><h2>${made.label}</h2><p>Copy it now. It is not shown again.</p><pre class="whole">${made.secret}</pre></section>`}
${section('Apps', apps.length ? things(apps.map((a) => ({ title: a.name, note: html`${a.host || 'Not verified'}. ${can(a.scopes, a.mod)} Connected ${ago(a.created_at).toLowerCase()}. ${used(a.used_at)}`, action: remove('/account/access/app/remove', a.id, 'Disconnect') }))) : html`<p>None.</p>`, 'Assistants and programs that you let into your account.')}
${section('Tokens', tokens.length ? things(tokens.map((t) => ({ title: t.label, note: html`${can(t.scopes, t.mod)} ${t.over ? html`<span class="hl">Expired ${day(t.expires_at)}.</span>` : `Expires ${day(t.expires_at)}. ${used(t.last_used_at)}`}`, action: remove('/account/access/remove', t.id, 'Delete') }))) : html`<p>None.</p>`, 'For your own scripts. Whoever has one can do what it allows.')}
${section('New token', isStrong(me, 5) ? html`<form class="decide" method="post" action="/account/access"><label class="field"><span>Name</span><input name="label" required maxlength="60" autocomplete="off"></label><div class="ticks">${SCOPES.map(([k, t, about]) => html`<label class="tick"><input type="checkbox" name="scope" value="${k}"><span>${t}<em>${about}</em></span></label>`)}</div>
${mods.length > 0 && html`<label class="field"><span>Mods it can change, and see while they are private</span><select name="mod"><option value="">All your mods</option>${mods.map((m) => option(String(m.id), m.name, ''))}</select></label>`}<label class="field"><span>Expires in</span><select name="days">${LASTS.map(([d, t]) => option(String(d), t, '90'))}</select></label><p class="act"><button class="btn go">Create token</button></p></form>` : html`<p><a class="btn" href="${needsKey(c)}">New token</a></p>`)}` });
  if (made) r.headers.set('cache-control', 'no-store'); return r;
}
access.get('/account/access', (c) => (c.get('me') ? show(c) : c.redirect('/sign-in?next=/account/access')));
access.post('/account/access', async (c) => {
  const me = confirmed(c, 15), s = c.get('s'), f = await c.req.formData(); await limit(c, 'new-token', 30, 3600); const made = await newToken(s, me, f);
  await tell(s, me.email, 'A token was made for your vsmods account', [`The token “${made.label}” was made for the vsmods account ${me.handle}.`, '', `If that was not you, delete it, and look at Security for sessions that are not yours: ${s.config.origin}/account/access`]); return show(c, made);
});
access.post('/account/access/remove', async (c) => { const me = signedIn(c); await removeToken(c.get('s').db, me, await id(c)); return c.redirect('/account/access', 303); });
access.post('/account/access/app/remove', async (c) => { const me = signedIn(c); await removeApp(c.get('s').db, me, await id(c)); return c.redirect('/account/access', 303); });

// ---- publishing from GitHub
const workflow = (c: Ctx, mod: string, game: string): string => { const at = c.get('s').config.origin; return `# .github/workflows/release.yml
on:
  release:
    types: [published]
permissions:
  contents: read
  id-token: write
jobs:
  publish:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v6
      - run: ./build.sh  # makes mod.zip
      - name: Publish
        env:
          SITE: ${at}
          MOD: ${mod}
          GAMES: '["${game}"]'
          NOTES: \${{ github.event.release.body }}
        run: |
          call() { curl -sS --fail-with-body -o answer.json "$@" || { cat answer.json; exit 1; }; }
          call -H "Authorization: bearer $ACTIONS_ID_TOKEN_REQUEST_TOKEN" \\
            "$ACTIONS_ID_TOKEN_REQUEST_URL&audience=${audience(c.get('s'))}"
          jq --arg mod "$MOD" '{id_token: .value, mod: $mod}' answer.json > ask.json
          call --json @ask.json "$SITE/api/v1/ci-token"
          token=$(jq -r .token answer.json)
          call -X POST -T mod.zip -H "Authorization: Bearer $token" "$SITE/api/v1/uploads?name=$MOD.zip"
          jq --arg notes "$NOTES" --argjson games "$GAMES" \\
            '{upload, game_versions: $games, changelog: $notes, disclosure_same_as: "latest"}' \\
            answer.json > ask.json
          call --json @ask.json -H "Authorization: Bearer $token" "$SITE/api/v1/mods/$MOD/versions"
`; };
access.get('/account/mods/:slug/github', async (c) => {
  if (!c.get('me')) return c.redirect(`/sign-in?next=${encodeURIComponent(c.req.path)}`);
  const p = await mine(c), here = `/account/mods/${p.slug}/github`; if (p.status === 'draft') return c.redirect(`/account/mods/${p.slug}/finish`); const { db } = c.get('s'), [v, l, all] = await Promise.all([viewOf(c), publishersOf(db, p.id), releasesOf(db, p.id)]), games = all[0]?.games ?? [], repo = /^https:\/\/github\.com\/([\w-]+\/[\w.-]+?)(?:\.git)?\/?$/.exec(p.source_url ?? '')?.[1] ?? '';
  return page(c, { v, title: `Publish ${p.name} from GitHub`, index: false, side: accountNav(c, v), main: html`<p class="crumb">${link(`/account/mods/${p.slug}`, p.name)}</p>${titled('Publish from GitHub')}
${section('Workflows', l.length ? things(l.map((x) => ({ title: x.repository, note: `${x.workflow}${x.environment && `, environment ${x.environment}`}. Publishes as ${x.by}. ${used(x.used_at)}`, action: remove(`${here}/remove`, x.id, 'Remove') }))) : html`<p>None.</p>`, 'These can publish versions of this mod. No token is stored on GitHub.')}
${section('Add', isStrong(c.get('me'), 5) ? html`<form class="decide" method="post"><label class="field"><span>Repository</span><input name="repository" required maxlength="200" placeholder="owner/name" value="${repo}" autocomplete="off" spellcheck="false"></label><label class="field"><span>Workflow file</span><input name="workflow" required maxlength="100" placeholder="release.yml" autocomplete="off" spellcheck="false"></label><label class="field"><span>Environment (optional)</span><input name="environment" maxlength="255" autocomplete="off" spellcheck="false"></label><p class="act"><button class="btn go">Add</button></p></form>` : html`<p><a class="btn" href="${needsKey(c)}">Add workflow</a></p>`, html`Anyone who can change the workflow can publish, from any branch. To limit that, enter an environment that is limited on GitHub. The workflow has to be started by ${STARTED.slice(0, -1).map((x) => html`<code>${x}</code>, `)}or <code>${STARTED.at(-1)}</code>.`)}
${section('Example', html`<div class="scroll"><pre><code>${workflow(c, p.ids[0] ?? p.slug, games.at(-1) ?? '1.22.0')}</code></pre></div>`, html`The answers about AI usage and sexual content are those of the latest version, or stated in full: ${link('/api#disclosure', 'API')}.`)}` });
});
access.post('/account/mods/:slug/github', async (c) => { const me = confirmed(c, 15), f = await c.req.formData(), p = await mine(c); await limit(c, 'publisher', 30, 3600); if (p.status === 'draft') throw new Refused(`Finish ${p.name} first.`, 409); await addPublisher(c.get('s'), me, p, f); return c.redirect(`/account/mods/${p.slug}/github`, 303); });
access.post('/account/mods/:slug/github/remove', async (c) => { const me = signedIn(c), n = await id(c), p = await mine(c); await removePublisher(c.get('s'), me, p, n); return c.redirect(`/account/mods/${p.slug}/github`, 303); });
