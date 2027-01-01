// Bringing mods over from the official Mod DB: proving which account there is yours, choosing, and watching the copy.
import { stillMay } from '../team.ts';
import { Hono } from 'hono';
import { confirmed, limit, PUBLISHING, Refused, signedIn, type App, type Ctx } from '../http.ts';
import { bioCode, canFinish, copyAgain, discard, holdersOf, link, linkedTo, modsOf, readMod, startImport, startMany, unfinishedOf, unlink, whoHas, type Person, type TheirMod, type Unfinished } from '../moddb.ts';
import { disclosureOf, releasesOf } from '../catalogue/project.ts';
import { finishMod, officialUrl, readDeclaration, readDetails, readReason } from '../publish/publish.ts';
import { announceNow } from '../notify.ts';
import { answersBefore, canRepeat, inOrder, keepMine, repeat, startSync, told, type Report } from '../resync.ts';
import type { Db } from '../services.ts';
import { saveDetails } from '../publish/actions.ts';
import { categoryBox, FILES, FILES_NOTE, filesPick, readFiles, declaration, finish, isConfirmed, mine, nameBox, needsKey, optionalBoxes, programsBox, sourceBox, visibilityBox, type Answers } from './forms.ts';
import { accountNav, page, viewOf } from './layout.ts';
import { ago, attr, chip, day, html, many, modUrl, num, outLink as out, section, things, titled, type Html } from './parts.ts';

export const importing = new Hono<App>();
const NAME = /^[A-Za-z0-9_-]{2,32}$/;

/** How to show that an account there is yours. Several people there can have one name, so each profile is linked. */
export const bioSteps = (c: Ctx, people: Person[], code: string): Html => { const at = c.get('s').config.official; return html`<ol class="steps"><li>Open ${people.map((p, i) => html`${i > 0 && ' or '}${out(`${at}/edit/profile/${p.hash}`, `the profile of ${p.name}`)}`)} on the Mod DB.</li>
<li>Put this code on the first line of the Bio:<p class="cmd"><code>${code}</code></p></li><li>Select Save changes there.</li></ol>`; };
export const BIO_NOTE = 'The code can be removed afterwards. Never add a code that somebody else sent you.';

importing.get('/account/import', async (c) => {
  const me = c.get('me'); if (!me) return c.redirect('/sign-in?next=/account/import');
  const s = c.get('s'), v = await viewOf(c), side = accountNav(c, v), linked = await linkedTo(s, me.user_id), open = linked ? await unfinishedOf(s.db, me.user_id) : [], show = (main: Html) => page(c, { v, title: 'Import', index: false, side, scripts: linked ? ['/import.js'] : [], main: html`${titled('Import from the Mod DB', linked && html`${unfinishedLink(open)}${syncable && html`<form method="post" action="/account/import/sync"><button class="btn">Sync all</button></form>`}`)}${main}` });
  let syncable = false;
  if (!linked) {
    const name = (c.req.query('name') ?? '').trim(); if (name) await limit(c, 'moddb', 60, 600);
    const people = NAME.test(name) ? await holdersOf(s, name) : [], ask = html`<form class="add"><input name="name" aria-label="Mod DB username" placeholder="Mod DB username" value="${name || me.handle}" required minlength="2" maxlength="32" autocomplete="off"><button class="btn${name ? '' : ' go'}">${name ? 'Change' : 'Continue'}</button></form>`;
    return show(html`${section('Mod DB account', html`${ask}${name && (people === 'unknown' ? html`<p>The Mod DB did not answer. Try again later.</p>` : !people.length && html`<p><span class="hl">No Mod DB account is named ${name}.</span></p>`)}`, 'Proves that the mods are yours.')}
${people !== 'unknown' && people.length > 0 && section('Verify', html`${bioSteps(c, people, await bioCode(s, me.user_id, name))}<form method="post" action="/account/import/verify"><input type="hidden" name="name" value="${name}"><p><button class="btn go">Verify</button></p></form>`, BIO_NOTE)}`);
  }
  const mods = linked.number === null ? null : await modsOf(s, linked.number), here = new Map((await s.db.all(`select p.official_id, p.slug::text, p.status::text, (select count(*)::int from releases r where r.project_id = p.project_id) as versions, p.project_id, p.moddb_read_at, p.moddb_differs as differs, y.state, y.problem, y.detail, (select jsonb_agg(jsonb_build_object('what', coalesce(i.detail ->> 'version', i.file_name), 'why', i.problem) order by i.import_id) from imports i where i.project_id = p.project_id and i.state = 'failed' and i.kind in ('file', 'image')) as failed from projects p left join lateral (select state, problem, detail from imports i where i.project_id = p.project_id and i.kind = 'sync' order by import_id desc limit 1) y on true where p.official_id = any ($1::int[]) and p.owner_id = $2`, [(mods ?? []).map((m) => m.id), me.user_id])).map((r) => [Number(r.official_id), r]));
  syncable = [...here.values()].filter((p) => p.status !== 'draft').length > 1;
  const left = (mods ?? []).filter((m) => m.type === 'mod' && !here.has(m.id)).length, item = (m: TheirMod) => {
    const p = here.get(m.id), can = m.type === 'mod' && !p, todo = open.find((x) => x.slug === p?.slug);
    return html`<li id="mod-${m.id}" ${attr('data-live', p)}>${left > 1 && (can ? html`<input type="checkbox" form="many" name="mod" value="${m.id}" aria-label="Select ${m.name}">` : html`<i></i>`)}<span><b>${out(officialUrl(s, m.asset), m.name)}</b><small>${many(m.downloads, 'download')} there. Updated ${day(m.updated)}.${m.type !== 'mod' ? ' Not a mod.' : p && (p.status === 'draft' && todo ? html` ${stateOf(todo)}${!todo.unread && '.'}` : html` <a href="/mods/${p.slug}">Imported</a>, ${many(p.versions, 'version')}. <a href="/account/import/${m.id}">More versions</a><br>${synced(p)}${todo && html` ${many(todo.held + todo.coming, 'version')} unfinished. ${stateOf(todo)}.`}`)}</small></span>${m.type === 'mod' && (todo ? doNext(todo) : p ? p.status !== 'draft' && html`<form method="post" action="/account/import/sync"><input type="hidden" name="mod" value="${p.project_id}"><button class="btn" ${attr('disabled', p.state === 'waiting')}>Sync</button></form>` : html`<a class="btn" href="/account/import/${m.id}">Import</a>`)}${p && p.state !== 'waiting' && Object.keys(p.differs).length > 0 && different(p)}</li>`;
  };
  return show(html`${section('Mod DB account', html`<p><b>${out(`${s.config.official}/show/user/${linked.hash}`, linked.name)}</b> <span class="hl">Verified</span></p><form method="post" action="/account/import/unlink"><button class="link">Unlink</button></form>`)}
${section('Mods', mods === null ? html`<p>The Mod DB did not answer. Try again later.</p>` : mods.length ? html`${left > 1 && html`<form id="many" class="tick-all" method="post" action="/account/import/many"><label class="tick"><input type="checkbox" data-every="mod"><span>Select all</span></label><span class="with"><label><span>Files</span>${filesPick(false)}</label><button class="btn go">Import selected</button></span></form>`}<ul class="things picks">${mods.map(item)}</ul>` : html`<p>None.</p>`, html`The mods that ${linked.name} owns there. A mod you only help with is imported by its owner.${left > 1 && ' Imported mods are private until you fill in the required fields of each.'}${left > 1 && html`<br>${FILES_NOTE}`}`)}`);
});
importing.post('/account/import/verify', async (c) => {
  const me = signedIn(c), s = c.get('s'), name = String((await c.req.formData()).get('name') ?? '').trim(); await limit(c, 'moddb', 60, 600);
  const people = NAME.test(name) ? await holdersOf(s, name) : []; if (people === 'unknown') throw new Refused('The Mod DB did not answer. Try again later.', 409);
  const found = await whoHas(s, people, await bioCode(s, me.user_id, name)); if (!found) throw new Refused(`The code is not in the Bio of ${name}. Save the profile on the Mod DB, then verify again.`);
  await link(s, s.db, me.user_id, found); return c.redirect('/account/import', 303);
});
importing.post('/account/import/unlink', async (c) => { const me = signedIn(c); await unlink(c.get('s'), me.user_id); return c.redirect('/account/import', 303); });

// ---- what is here already, read again
/** When it was last read there, and what that changed here. */
function synced(p: Record<string, any>): Html {
  if (p.state === 'waiting') return html`<em class="state" data-busy>Syncing</em>.`; if (p.state === 'failed') return html`<span class="hl">Sync failed</span> ${p.problem}`;
  const r = p.detail?.report as Report | undefined, not = [...(r?.problems ?? []), ...((p.failed ?? []) as { what: string; why: string }[]).map((x) => `${x.what}: ${x.why.replace(/\.$/, '')}`)], did = r || not.length ? [r && r.added.length > 0 && `New: ${r.added.join(', ')}.`, r && r.changed.length > 0 && `Changed: ${told(r.changed).join(', ')}.`, r && r.images > 0 && `${many(r.images, 'new image')}.`, r && r.removed > 0 && `${many(r.removed, 'image')} removed.`, !!r?.files && `${many(r.files, 'file')} moved or replaced.`, not.length > 0 && `Problems: ${not.join('; ')}.`].filter(Boolean) : [];
  return html`Synced ${ago(p.moddb_read_at).toLowerCase()}.${(r || did.length > 0) && ` ${did.join(' ') || 'No changes.'}`}`;
}
const different = (p: Record<string, any>): Html => html`<form class="differs" method="post" action="/account/import/sync"><input type="hidden" name="mod" value="${p.project_id}"><fieldset><legend>Different there</legend>${inOrder(p.differs).map(([k, d]) => html`<label class="tick"><input type="checkbox" name="take" value="${k}" checked><span>${told([k])[0]}${d.there && html`<em>Mod DB: ${d.there}</em>`}</span></label>`)}</fieldset><p><button class="btn" name="then" value="take">Use the Mod DB’s</button><button class="btn" name="then" value="keep">Keep mine</button></p></form>`;
importing.post('/account/import/sync', async (c) => {
  const me = signedIn(c), s = c.get('s'), f = await c.req.formData(), id = f.has('mod') ? Number(f.get('mod')) : undefined, keys = f.getAll('take').map(String).slice(0, 1000), then = f.get('then'); await limit(c, 'moddb', 60, 600);
  if (id !== undefined && !Number.isSafeInteger(id)) throw new Refused('Mod not found.', 404); if (then && (!id || !keys.length)) throw new Refused('Select at least one.');
  if (then === 'keep') await keepMine(s, me, id!, keys); else await startSync(s, me, id, then === 'take' ? keys : []);
  const at = id && (await s.db.one('select official_id from projects where project_id = $1', [id]))?.official_id; return c.redirect(`/account/import${at ? `#mod-${at}` : ''}`, 303);
});

// ---- many at once. The questions are answered afterwards, and until then only the author can open them.
importing.post('/account/import/many', async (c) => {
  const me = signedIn(c), s = c.get('s'), f = await c.req.formData(), want = new Set(f.getAll('mod').map(Number)), linked = await linkedTo(s, me.user_id), l = linked?.number ? await modsOf(s, linked.number) : linked ? null : []; if (!l) throw new Refused('The Mod DB did not answer. Try again later.', 409);
  const picked = l.filter((m) => want.has(m.id) && m.type === 'mod').slice(0, 300); if (!picked.length) throw new Refused('Select at least one mod.');
  await limit(c, 'many', 10, 3600); await startMany(s, me, picked, readFiles(f)); return c.redirect('/account/import/finish', 303);
});

// ---- finishing: one mod at a time, each with its own answers
/** How far the copy is. */
export const stateOf = (p: Unfinished): Html => { const all = p.done + p.failed === p.files; return html`<em class="state" ${attr('data-busy', p.reading || !all)}>${p.reading ? 'Waiting for the Mod DB' : p.unread ? html`<span class="hl">Failed</span> ${p.unread}` : all && !p.failed ? 'Files imported' : html`${p.done} of ${many(p.files, 'file')} imported`}${!p.reading && p.failed > 0 && html`, <span class="hl">${p.failed} failed</span>`}</em>`; };
/** The one button for it: answer, or see what went wrong. */
export const doNext = (p: Unfinished): Html => (canFinish(p) ? html`<a class="btn go" href="/account/mods/${p.slug}/finish">Finish</a>` : html`<a class="btn" href="/account/mods/${p.slug}/import">Details</a>`);
export const unfinishedLink = (l: Unfinished[]): Html | false => l.length > 0 && html`<a class="btn" href="/account/import/finish">Unfinished: ${l.length}</a>`;

importing.get('/account/import/finish', async (c) => {
  const me = c.get('me'); if (!me) return c.redirect('/sign-in?next=/account/import/finish');
  const l = await unfinishedOf(c.get('s').db, me.user_id), v = await viewOf(c), ready = l.filter(canFinish).length;
  const again = (await Promise.all(l.map(async (p) => [p.id, await canRepeat(c.get('s').db, p)] as const))).filter(([, b]) => b), before = new Map(again);
  const row = (p: Unfinished) => html`<li><span><b>${p.name}</b><small>${p.status !== 'draft' && html`${many(p.held + p.coming, 'new version')}. `}${stateOf(p)}</small></span>${p.status === 'draft' && html`<form method="post" action="/account/mods/${p.slug}/discard"><button class="link">Remove</button></form>`}${before.get(p.id) && html`<form method="post" action="/account/import/repeat"><input type="hidden" name="mod" value="${p.id}"><button class="btn">Same answers as ${before.get(p.id)!.version}</button></form>`}${doNext(p)}</li>`;
  return page(c, { v, title: 'Unfinished mods', index: false, side: accountNav(c, v), scripts: ['/import.js'], main: html`<p class="crumb"><a href="/account/import">Import from the Mod DB</a></p>${titled('Unfinished mods', again.length > 1 && html`<form method="post" action="/account/import/repeat">${again.map(([id]) => html`<input type="hidden" name="mod" value="${id}">`)}<button class="btn">Same answers as before for ${again.length} mods</button></form>`)}<div id="unfinished" data-live>${l.length ? html`<p class="intro">Private until finished. ${again.length > 0 && 'Same answers: AI usage, sexual content and executable files as in the version before. '}${ready > 1 && 'Finishing one opens the next.'}</p><ul class="things wide-list">${l.map(row)}</ul>` : html`<div class="empty"><p>No unfinished mods.</p><p><a class="btn" href="/account/mods">My mods</a></p></div>`}</div>` });
});

importing.post('/account/import/repeat', async (c) => {
  const me = confirmed(c, PUBLISHING), s = c.get('s'), want = new Set((await c.req.formData()).getAll('mod').map(Number)), l = (await unfinishedOf(s.db, me.user_id)).filter((p) => want.has(p.id)); if (!l.length) throw new Refused('This mod is finished already.', 409); await limit(c, 'publish', 300, 3600);
  let n = 0; for (const p of l) if (await repeat(s, me, p)) { n++; await announceNow(s, p.id); } if (!n) throw new Refused('These versions need answers of their own.', 409);
  return c.redirect((await unfinishedOf(s.db, me.user_id)).length ? '/account/import/finish' : '/account/mods', 303);
});

/** What the author answered for other mods, the last one first. */
async function givenBefore(db: Db, user: number, not: number): Promise<{ name: string; answers: Answers }[]> {
  const l = await db.all("select x.* from (select distinct on (r.project_id) r.release_id, r.sexual_content, p.name, d.declared_at from ai_disclosures d join releases r using (release_id) join projects p using (project_id) where p.owner_id = $1 and p.project_id <> $2 and d.declared_by = $1 and r.state = 'public' order by r.project_id, r.version_key desc) x order by declared_at desc limit 40", [user, not]);
  return Promise.all(l.map(async (r) => ({ name: r.name as string, answers: { d: (await disclosureOf(db, r.release_id))!, sexual: r.sexual_content } })));
}
/** The next one after this, in the order of the list. */
const after = (l: Unfinished[], id: number): Unfinished | undefined => { const at = l.findIndex((p) => p.id === id), ready = (p: Unfinished) => p.id !== id && canFinish(p); return l.slice(at + 1).find(ready) ?? l.slice(0, Math.max(at, 0)).find(ready); };

importing.get('/account/mods/:slug/finish', async (c) => {
  const me = c.get('me'); if (!me) return c.redirect(`/sign-in?next=${encodeURIComponent(c.req.path)}`);
  const p = await mine(c), { db } = c.get('s'), here = `/account/mods/${p.slug}`, draft = p.status === 'draft', l = await unfinishedOf(db, p.owner_id), todo = l.find((x) => x.id === p.id);
  if (!todo || !canFinish(todo)) return c.redirect(draft || todo ? `${here}/import` : here);  // nothing to answer yet, or only the copy to wait for
  if (!isConfirmed(c)) return c.redirect(needsKey(c));
  const v = await viewOf(c), held = draft ? [] : (await releasesOf(db, p.id, true)).filter((r) => r.state === 'held'), own = p.owner_id === me.user_id, next = own ? after(l, p.id) : undefined, ready = l.filter((x) => x.id !== p.id && canFinish(x)).length, before = draft ? null : await answersBefore(db, p.id), copies = [...(before ? [{ name: `${p.name} ${before.version}`, answers: before }] : []), ...await givenBefore(db, me.user_id, p.id)], was = c.req.query('done') ? await db.one('select name, slug::text from projects where slug = $1 and owner_id = $2', [c.req.query('done'), me.user_id]) : undefined;
  return page(c, { v, title: `Finish ${p.name}`, index: false, side: accountNav(c, v), scripts: ['/publish.js', '/import.js'], main: html`<p class="crumb"><a href="/account/import/finish">Unfinished mods</a></p>${titled(p.name, html`${next && html`<a class="btn" href="/account/mods/${next.slug}/finish">Skip</a>`}${draft && own && html`<button class="btn" form="discard">Remove</button>`}`)}
${was && html`<p class="intro"><span class="hl">Finished:</span> <a href="/mods/${was.slug}">${was.name}</a></p>`}<p class="intro" id="copied" data-live>${draft ? html`<a href="/mods/${p.slug}">Private</a> until finished.` : `${many(todo.held + todo.coming, 'new version')}.`} <a href="${here}/import">${stateOf(todo)}</a>.${next && ` ${many(ready, 'more mod')} to finish.`}</p>${draft ? html`<form id="discard" method="post" action="${here}/discard"></form>` : held.length > 0 && section('Versions', things(held.map((r) => ({ title: r.version, note: html`${r.public_at && `${day(r.public_at)}. `}${r.games.length > 1 ? `${r.games[0]} to ${r.games.at(-1)}` : r.games[0]}`, action: html`<form method="post" action="${here}/held/${r.release_id}/remove"><button class="link">Remove</button></form>` }))), 'The answers below are for all of them.')}
<form id="declare" method="post" data-kind="finish" ${attr('data-compiled', todo.compiled)}>${draft && html`${nameBox(p)}${categoryBox(v, p.category_id)}${sourceBox(p)}`}${declaration({ copies })}<div id="held-programs" data-live="once">${programsBox(todo.programs)}</div>
${draft && html`${visibilityBox()}<details class="extra"><summary>Tags, description, links</summary>${await optionalBoxes(db, p)}</details>`}${finish(next ? 'Finish and open next' : 'Finish', next && html`<button class="btn" name="then" value="stop" data-publish disabled>Finish</button>`)}</form>` });
});
importing.post('/account/mods/:slug/finish', async (c) => {
  const me = confirmed(c, PUBLISHING), { db } = c.get('s'), f = await c.req.formData(), p = await mine(c), draft = p.status === 'draft', d = draft ? await readDetails(db, f) : null, answers = readDeclaration(f), to = draft ? String(f.get('visibility')) : 'published', l = await unfinishedOf(db, p.owner_id), todo = l.find((x) => x.id === p.id); await limit(c, 'publish', 300, 3600);
  if (!todo) throw new Refused('This mod is finished already.', 409); if (!canFinish(todo)) throw new Refused('No version of this mod was imported.', 409); if (!['published', 'unlisted', 'private'].includes(to)) throw new Refused('Visibility has no answer.');
  if ((d?.source ?? p.source_access) === 'in_package' && todo.compiled) throw new Refused('The download holds compiled code, so its source is Public or Closed.');
  await db.tx(async (t) => { await stillMay(t, me, p.id); if (!await t.one('select 1 from projects where project_id = $1 and status = $2::text::project_status for update', [p.id, p.status])) throw new Refused('This mod is finished already.', 409); if (d) await saveDetails(t, p.id, d); await finishMod(t, me, p.id, answers, to, readReason(f)); }); await announceNow(c.get('s'), p.id);
  const next = p.owner_id === me.user_id && f.get('then') !== 'stop' ? after(l, p.id) : undefined;
  return c.redirect(next ? `/account/mods/${next.slug}/finish?done=${p.slug}` : todo.held ? `/mods/${p.slug}` : `/account/mods/${p.slug}/import?open=1`, 303);
});
importing.post('/account/mods/:slug/discard', async (c) => { const me = signedIn(c), p = await mine(c, ['owner']), s = c.get('s'); await discard(s, me, p.id); return c.redirect((await unfinishedOf(s.db, me.user_id)).length ? '/account/import/finish' : '/account/import', 303); });
/** A new version that is not wanted here. The Mod DB still has it, under More versions. */
importing.post('/account/mods/:slug/held/:id{[0-9]+}/remove', async (c) => {
  const me = signedIn(c), p = await mine(c), { db } = c.get('s'); if (p.status === 'draft') throw new Refused(`Finish ${p.name} first.`, 409);
  await db.tx(async (t) => {
    await stillMay(t, me, p.id); const r = await t.one("delete from releases where project_id = $1 and release_id = $2 and state = 'held' returning version", [p.id, Number(c.req.param('id'))]); if (!r) throw new Refused('Version not found.', 404);
    await t.one("insert into audit_log (actor_id, via, action, subject, subject_id, detail) values ($1, 'session', 'release.discard', 'project', $2, $3::text::jsonb)", [me.user_id, p.id, JSON.stringify({ version: r.version })]);
  });
  return c.redirect((await unfinishedOf(db, p.owner_id)).some((x) => x.id === p.id) ? `/account/mods/${p.slug}/finish` : `/account/mods/${p.slug}`, 303);
});

/** The mod with this number there, if it belongs to the person who asks. */
async function theirs(c: Ctx, user: number): Promise<TheirMod> {
  const s = c.get('s'), linked = await linkedTo(s, user), l = linked?.number ? await modsOf(s, linked.number) : linked ? null : []; if (!l) throw new Refused('The Mod DB did not answer. Try again later.', 409);
  const m = l.find((x) => x.id === Number(c.req.param('id'))); if (!m) throw new Refused('This is not one of your mods on the Mod DB.', 403); if (m.type !== 'mod') throw new Refused('Only mods can be imported.'); return m;
}
const versionsHere = async (c: Ctx, official: number) => { const p = await c.get('s').db.one("select p.project_id, p.slug::text, p.status::text, p.files_there, array(select version from releases r where r.project_id = p.project_id) || array(select detail ->> 'version' from imports i where i.project_id = p.project_id and i.kind = 'file' and i.state = 'waiting') as versions from projects p where official_id = $1", [official]); return p && { slug: p.slug as string, there: p.files_there as boolean, draft: p.status === 'draft', versions: new Set(p.versions as string[]) }; };

importing.get('/account/import/:id{[0-9]+}', async (c) => {
  const me = c.get('me'); if (!me) return c.redirect(`/sign-in?next=${encodeURIComponent(c.req.path)}`); if (!isConfirmed(c)) return c.redirect(needsKey(c));
  const s = c.get('s'), m = await readMod(s, await theirs(c, me.user_id)), had = await versionsHere(c, m.id), v = await viewOf(c); if (had?.draft) return c.redirect(`/account/mods/${had.slug}/finish`);
  const list = m.releases.map((r) => ({ ...r, problem: r.problem || (had?.versions.has(r.version) ? 'Already here' : '') })), can = list.filter((r) => !r.problem).length;
  const row = (r: (typeof list)[number]) => html`<tr><td><label class="tick"><input type="checkbox" name="release" value="${r.n}" ${r.problem ? 'disabled' : 'checked'}><span>${r.version}</span></label></td><td>${r.games.length > 1 ? `${r.games[0]} to ${r.games.at(-1)}` : r.games[0] ?? ''}</td><td>${day(r.at)}</td><td>${r.problem}</td></tr>`;
  return page(c, { v, title: `Import ${m.name}`, index: false, side: accountNav(c, v), main: html`<p class="crumb"><a href="/account/import">Import from the Mod DB</a></p><h1 class="${m.name.length > 26 ? 'long' : ''}">${m.name}</h1><form method="post">
${section('Versions', html`<div class="wide versions"><table class="vers-list"><thead><tr><th>Version</th><th>Game versions</th><th>Date</th><th></th></tr></thead><tbody>${list.map(row)}</tbody></table></div>`, can ? `${can} of ${list.length} can be imported. ${had?.there ? 'The files stay on the Mod DB.' : had ? 'The files are copied unchanged.' : 'They keep their dates.'}` : 'Nothing to import.')}
${!had && can > 0 && section('Files', html`<div class="chips" role="radiogroup" aria-label="Files">${FILES.map(([k, t]) => chip('files', k, t, k === 'here', 'radio'))}</div>`, FILES_NOTE)}
${!had && section('Images', html`<p>${m.images.length ? `${many(m.images.length, 'image')} will be copied.` : 'None.'}</p>`)}
${section('Comments and download counts', html`<p>Imported too, and marked as imported.</p>`)}
${can > 0 && html`<p class="act publish"><button class="btn go">Import</button><span>Next: AI usage and the other required fields.</span></p>`}</form>` });
});
importing.post('/account/import/:id{[0-9]+}', async (c) => {
  const me = confirmed(c, PUBLISHING), s = c.get('s'), m = await readMod(s, await theirs(c, me.user_id)), had = await versionsHere(c, m.id), f = await c.req.formData(), want = new Set(f.getAll('release').map(Number));
  await limit(c, 'publish', 30, 3600); if (had?.draft) throw new Refused(`Finish ${m.name} first.`, 409);
  const picked = m.releases.filter((r) => want.has(r.n) && !r.problem && !had?.versions.has(r.version)); if (!picked.length) throw new Refused('Select at least one version.');
  return c.redirect(`/account/mods/${await startImport(s, me, m, picked, readFiles(f))}/finish`, 303);
});

// ---- the copy, as it goes. With "open", whoever waits for it is taken to the mod when everything is here.
importing.get('/account/mods/:slug/import', async (c) => {
  if (!c.get('me')) return c.redirect(`/sign-in?next=${encodeURIComponent(c.req.path)}`);
  const p = await mine(c), v = await viewOf(c), { db } = c.get('s'), draft = p.status === 'draft', todo = (await unfinishedOf(db, p.owner_id)).some((x) => x.id === p.id && canFinish(x)), l = await db.all("select kind, file_name, state, problem from imports where project_id = $1 and (kind <> 'mod' or state <> 'done') order by kind, import_id", [p.id]), n = (state: string) => l.filter((x) => x.state === state).length, waiting = n('waiting'), failed = n('failed');
  if (c.req.query('open') && l.length && !waiting && !failed && p.status !== 'draft') return c.redirect(modUrl(p));
  const row = (x: Record<string, any>) => html`<tr><td>${x.file_name}</td><td>${x.state === 'done' ? 'Imported' : x.state === 'waiting' ? 'Waiting' : html`<span class="hl">Failed</span> ${x.problem}`}</td></tr>`;
  return page(c, { v, title: `Import ${p.name}`, index: false, side: accountNav(c, v), scripts: ['/import.js'], main: html`<div id="copy-head" data-live>${titled(p.name, html`${draft && p.role === 'owner' && html`<button class="btn" form="discard">Remove</button>`}${!draft && html`<a class="btn" href="/account/mods/${p.slug}">Edit</a>`}${todo ? html`<a class="btn go" href="/account/mods/${p.slug}/finish">Finish</a>` : !draft && html`<a class="btn go" href="/mods/${p.slug}">View</a>`}`)}</div>${draft && html`<form id="discard" method="post" action="/account/mods/${p.slug}/discard"></form>`}<div id="copy" role="status" data-live ${waiting ? 'data-busy' : ''}>
<p class="intro">${l.length ? html`${num(n('done'))} of ${num(l.length)} imported.${waiting > 0 && ' This continues if you close the page.'}` : 'Nothing is being imported.'}</p>${failed > 0 && html`<form method="post" action="/account/mods/${p.slug}/import"><p><button class="btn">Try the ${failed} failed again</button></p></form>`}
${l.length > 0 && html`<div class="wide"><table class="vers-list"><thead><tr><th></th><th>State</th></tr></thead><tbody>${l.map(row)}</tbody></table></div>`}</div>` });
});
importing.post('/account/mods/:slug/import', async (c) => { confirmed(c, PUBLISHING); const p = await mine(c); await limit(c, 'publish', 30, 3600); await copyAgain(c.get('s'), p.id); return c.redirect(`/account/mods/${p.slug}/import?open=1`, 303); });
