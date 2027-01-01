// What the pages do beyond links and forms. Everything here works without it, apart from uploading and passkeys.
const $ = (id) => document.getElementById(id), body = document.body, wide = matchMedia('(min-width:1100px)');
let toastOff, typing, waiting, asking, panel = 'browse', picked = new Map();

/** `label` is a button in it, which does `run`. */
export function toast(text, label, run) {
  const t = $('toast'); t.textContent = text; if (label) t.append(Object.assign(document.createElement('button'), { type: 'button', className: 'link', textContent: label, onclick: () => { t.hidden = true; run(); } }));
  t.hidden = false; clearTimeout(toastOff); toastOff = setTimeout(() => { t.hidden = true; }, label ? 10000 : 4200);
}
/** The number at the bell in the header. */
export function ring(n) { const b = $('unread'); if (!b) return; b.textContent = n > 99 ? '99+' : n; b.hidden = !n; b.parentElement.setAttribute('aria-label', n ? `Notifications: ${n} unread` : 'Notifications'); }
const rings = (b, on) => { b.setAttribute('aria-pressed', on); b.title = `Notifications: ${on ? 'on' : 'off'}`; };
export async function send(url, init = {}) {
  const r = await fetch(url, { ...init, headers: { accept: 'application/json', ...init.headers } }).catch(() => null);
  if (!r) throw new Error('No connection.'); if (r.redirected && /\/sign-in/.test(r.url)) { location.href = r.url; throw new Error('Sign in first.'); } if (!r.ok) throw Object.assign(new Error((await r.text()).slice(0, 400)), { status: r.status });
  return (r.headers.get('content-type') ?? '').includes('json') ? r.json() : null;
}

// ---- the column at the left
function showSide(on) { if (wide.matches) { body.classList.toggle('shut', !on); } else body.classList.toggle('drawer', on); sideState(); fit(); }
const sideOpen = () => (wide.matches ? !body.classList.contains('shut') : body.classList.contains('drawer'));
function sideState() { $('side').inert = !sideOpen(); $('menu').setAttribute('aria-expanded', sideOpen()); }
function showPanel(p) {
  const boxes = $('side').querySelectorAll('[data-shows]'); if (!boxes.length) return; panel = p;
  for (const b of boxes) b.hidden = b.dataset.shows !== p; for (const b of $('side').querySelectorAll('.seg [data-panel]')) b.setAttribute('aria-pressed', b.dataset.panel === p);
}

// ---- a row of pictures shows as many as fill its lines
function fit() {
  for (const g of document.querySelectorAll('[data-rows]')) {
    const kids = [...g.children]; for (const k of kids) k.hidden = false; if (!g.offsetParent) continue;
    const across = getComputedStyle(g).gridTemplateColumns.split(' ').length, lines = Math.max(+g.dataset.rows, Math.ceil((+g.dataset.least || 0) / across)), room = across * lines;
    kids.forEach((k, i) => { k.hidden = i >= room; });
  }
  for (const g of document.querySelectorAll('.tagline')) {
    const tags = [...g.querySelectorAll('a.tag')], all = g.querySelector('.all'); for (const t of tags) t.hidden = false; if (!all) continue;
    let room = g.clientWidth - all.offsetWidth; for (const t of tags) { room -= t.offsetWidth + 8; t.hidden = room < 0; }
  }
}

// ---- lists: a changed filter fetches the page it leads to and takes its middle
async function go(url, { push = false } = {}) {
  asking?.abort(); const mine = asking = new AbortController(), y = scrollY, sideY = $('side').scrollTop, id = document.activeElement?.id, tag = $('f-tag')?.value, open = [...document.querySelectorAll('#side details[id][open]')].map((x) => x.id);
  let text; try { const r = await fetch(url, { signal: mine.signal, headers: { accept: 'text/html' } }); if (!r.ok) throw new Error(); text = await r.text(); } catch (e) { if (e.name !== 'AbortError') location.href = url; return; }
  const next = new DOMParser().parseFromString(text, 'text/html'); if (mine.signal.aborted) return;
  history[push ? 'pushState' : 'replaceState'](null, '', url); before = location.pathname + location.search; document.title = next.title;
  for (const k of ['main', 'side']) $(k).replaceChildren(...next.getElementById(k).childNodes); $('main').className = next.getElementById('main').className;
  for (const f of ['set-line', 'set-view']) $(f).elements.next.value = location.pathname + location.search;
  for (const k of open) if ($(k)) $(k).open = true; syncTicks(); showPanel(panel); $('side').scrollTop = sideY; if (tag && $('f-tag')) { $('f-tag').value = tag; findTag(tag); } if (id && $(id) && document.activeElement !== $(id)) $(id).focus({ preventScroll: true });
  if (!push) scrollTo(0, y); bar(); fit();
}
/** The address a form leads to, without its empty fields. */
function addressOf(form) {
  const p = new URLSearchParams(); for (const [k, v] of new FormData(form)) if (typeof v === 'string' && v.trim()) p.append(k, v.trim());
  // What is as it was to begin with is left out: the order, the game version, and each list that is ticked as the preferences have it.
  for (const x of form.elements) if (x.localName === 'select' && x.value === x.dataset.usual) p.delete(x.name);
  for (const g of form.querySelectorAll('[data-versions]')) if (p.getAll('v').join() === g.dataset.usual) p.delete('v');
  const ai = []; for (const g of form.querySelectorAll('[data-ticks]')) {
    const k = g.dataset.ticks, all = ticksOf(g), on = all.filter((x) => x.checked).map((x) => x.value), own = on.join() !== g.dataset.usual; p.delete(k); if (own) p.set(k, on.join() || '-');
    if (g.closest('[data-ai]')) ai.push({ k, own, state: on.join() === 'none' ? 'none' : on.length === all.length ? 'any' : '' });
  }
  for (const [state, key, value] of [['none', 'noai', '1'], ['any', 'ai', 'any']]) if (ai.some((x) => x.own) && ai.every((x) => x.state === state)) { for (const x of ai) p.delete(x.k); p.set(key, value); }
  let path = form.getAttribute('action'); if (form.id === 'filters') { const cats = p.getAll('cat'); if (/^\/(mods|categories)/.test(location.pathname)) { path = cats.length === 1 ? `/categories/${encodeURIComponent(cats[0])}` : '/mods'; if (cats.length < 2) p.delete('cat'); } }
  const s = p.toString().replaceAll('%2C', ','); return `/${path.replace(/^\/+/, '')}${s && `?${s}`}`;  // always a page of this site
}

// ---- lists to tick: what is ticked is shown
const ticksOf = (g) => [...g.querySelectorAll('input[type=checkbox]')], changed = (form) => { syncTicks(); if (form.id === 'filters') go(addressOf(form)); else sample(form); };
/** The "All" row, the three buttons above and the "Only" buttons follow the ticks. */
function syncTicks() {
  for (const c of document.querySelectorAll('[data-column]')) { const l = columnOf(c), n = l.filter((x) => x.checked).length; c.checked = n === l.length; c.indeterminate = n > 0 && n < l.length; }
  for (const box of document.querySelectorAll('[data-ai]')) {
    const l = [...box.querySelectorAll('[data-ticks]')].map((g) => ({ on: ticksOf(g).filter((x) => x.checked).map((x) => x.value), all: ticksOf(g).length, usual: g.dataset.usual })), is = { usual: l.every((x) => x.on.join() === x.usual), none: l.every((x) => x.on.join() === 'none'), any: l.every((x) => x.on.length === x.all) }; let taken = false;
    for (const b of box.querySelectorAll('[data-preset]')) { const on = !taken && is[b.dataset.preset]; b.setAttribute('aria-pressed', on); taken ||= on; }
  }
  for (const b of document.querySelectorAll('[data-only]')) { const mine = b.parentElement.querySelector('input'), on = ticksOf(b.closest('[data-ticks]')).filter((x) => x.checked); b.textContent = on.length === 1 && on[0] === mine ? 'All' : 'Only'; }
  for (const x of document.querySelectorAll('[data-any]')) x.checked = !x.form.querySelector(`[name="${x.dataset.any}"]:checked`);
}
const columnOf = (c) => [...c.closest('[data-table]').querySelectorAll(`[data-ticks] input[value="${c.dataset.column}"]`)];
function findTag(v) { const s = v.toLowerCase().trim(), l = $('side').querySelector('.tags'); l.classList.toggle('full', !!s || !!l.dataset.all); for (const x of l.children) x.hidden = !!s && !x.firstElementChild.textContent.toLowerCase().includes(s); }
let sampling;
async function sample(form) {  // advanced search says how many it would find
  sampling?.abort(); sampling = new AbortController(); const url = addressOf(form).replace(/^\/mods/, '/search');
  const r = await fetch(url, { signal: sampling.signal }).catch(() => null); if (!r?.ok) return; const next = new DOMParser().parseFromString(await r.text(), 'text/html');
  history.replaceState(null, '', url); for (const k of ['live', 'sample']) $(k)?.replaceChildren(...next.getElementById(k).childNodes); fit();
}

// ---- comparing
function bar() {
  const b = $('bar'), on = body.classList.contains('picking') && picked.size > 0; b.hidden = !on; for (const x of document.querySelectorAll('.cmp')) x.hidden = !body.classList.contains('picking');
  for (const x of document.querySelectorAll('[data-pick]')) x.checked = picked.has(x.value); $('picking')?.setAttribute('aria-pressed', body.classList.contains('picking')); if (!on) return;
  const n = document.createElement('b'), names = document.createElement('span'); n.textContent = `${picked.size} selected`; names.textContent = [...picked.values()].join(', '); b.replaceChildren(n, names);
  if (picked.size > 1) { const a = document.createElement('a'); a.className = 'btn'; a.href = `/compare?${[...picked.keys()].map((k) => `m=${encodeURIComponent(k)}`).join('&')}`; a.textContent = 'Compare'; b.append(a); } else b.append('Select 1 more.');
  const clear = document.createElement('button'); clear.className = 'link'; clear.textContent = 'Clear'; clear.onclick = () => { picked.clear(); body.classList.remove('picking'); bar(); }; b.append(clear);
}

// ---- forms that save themselves
async function autosave(form) {
  try { const r = await send(form.getAttribute('action') ?? location.pathname, { method: 'POST', body: new FormData(form) }); if (form.theme) form.theme.value === 'system' ? delete document.documentElement.dataset.theme : document.documentElement.dataset.theme = form.theme.value; if (r?.shown && $('shown')) $('shown').innerHTML = r.shown; toast('Saved.'); } catch (e) { toast(e.message); }
}
function threes(form) { for (const x of form.querySelectorAll('[data-all]')) { const l = [...form.querySelectorAll('.three input:checked:not([data-all])')].filter((y) => y.name.endsWith(`-${x.dataset.all}`)); x.checked = l.length > 0 && l.every((y) => y.value === x.value); } }

function addName(button) {  // a tag or an author typed into a box becomes one of the form's answers
  const box = button.closest('.add'), input = box?.querySelector('[data-adds]'), typed = button.dataset.value ?? input.value.trim(), name = button.dataset.add, form = button.closest('form');
  const known = input?.list ? [...input.list.options].find((o) => o.value.toLowerCase() === typed.toLowerCase())?.value : typed; const from = button.closest('fieldset, .sect');
  if (!known && !button.dataset.value) { toast(typed ? `Unknown tag: ${typed}` : 'Enter a name.'); input.focus(); return; }
  const value = known ?? typed, base = name.replace(/^no/, ''); for (const x of form.querySelectorAll(`[name="${base}"], [name="no${base}"]`)) if (x.value === value) x.closest('label').remove();
  const l = document.createElement('label'), i = document.createElement('input'), x = document.createElement('span'); l.className = 'lim'; Object.assign(i, { type: 'checkbox', name, value, checked: true, hidden: true }); x.textContent = '×'; x.ariaHidden = 'true'; l.append(i, `${name.startsWith('no') ? 'Not ' : ''}${value}`, x);
  from.querySelector('.picked').append(l); if (input) input.value = ''; if (button.dataset.value) button.remove(); form.dispatchEvent(new Event('change', { bubbles: true }));
}

document.addEventListener('click', async (e) => {
  const t = e.target.closest?.('button, a, label, #shade, summary'), who = $('who'); if (who?.open && !e.target.closest('#who')) who.open = false; if (!t) return; const d = t.dataset;
  if (t.id === 'menu') showSide(!sideOpen()); else if (t.id === 'shade') showSide(false);
  else if ('copy' in d) { try { await navigator.clipboard.writeText(d.copy); toast('Copied.'); } catch { getSelection().selectAllChildren(t.previousElementSibling); } }
  else if (d.panel) { const back = t.closest('.tools') && sideOpen() && panel === d.panel; showPanel(back ? 'browse' : d.panel); if (!sideOpen()) showSide(true); if (!t.closest('#side')) $('side').scrollTop = 0; }
  else if (t.id === 'picking') { const on = body.classList.toggle('picking'); if (!on) picked.clear(); bar(); }
  else if (t.id === 'more') {
    e.preventDefault(); t.setAttribute('aria-disabled', 'true'); const u = new URL(t.href), r = await fetch(`${u.pathname}${u.search}&items`).catch(() => null), whole = r?.ok && await fetch(u).then((x) => x.text()).catch(() => ''); if (!whole) { location.href = t.href; return; }
    const list = new DOMParser().parseFromString(await r.text(), 'text/html').getElementById('items'), next = new DOMParser().parseFromString(whole, 'text/html').getElementById('more')?.closest('p'); $('items').append(...list.children); const old = $('more').closest('p'); if (next) old.replaceWith(next); else old.remove(); bar();
  } else if (t.classList.contains('fol')) {
    e.preventDefault(); if (!document.querySelector('#who')) { location.href = `/sign-in?next=${encodeURIComponent(location.pathname + location.search)}`; return; }
    try { const { on } = await send('/follow', { method: 'POST', body: new URLSearchParams({ project: t.value }) }); for (const b of document.querySelectorAll(`.fol[value="${t.value}"]`)) { b.setAttribute('aria-pressed', on); b.title = b.title.replace(/^\w+/, on ? 'Unfollow' : 'Follow'); const s = b.querySelector('span'); if (s) s.textContent = on ? 'Following' : 'Follow'; } for (const b of document.querySelectorAll(`.ring[value="${t.value}"]`)) { b.hidden = !on; rings(b, true); } toast(on ? 'Following.' : 'Unfollowed.'); } catch (x) { toast(x.message); }
  } else if (t.classList.contains('ring')) {
    e.preventDefault(); try { const { on } = await send('/follow', { method: 'POST', body: new URLSearchParams({ ring: t.value }) }); rings(t, on); toast(`Notifications ${on ? 'on' : 'off'}.`); } catch (x) { toast(x.message); }
  } else if ('moretags' in d) { const l = $('side').querySelector('.tags'); l.dataset.all = '1'; l.classList.add('full'); t.remove(); }
  else if (d.add) addName(t);
  else if ('only' in d) { const mine = t.parentElement.querySelector('input'), l = ticksOf(t.closest('[data-ticks]')), all = t.textContent === 'All'; for (const x of l) x.checked = all || x === mine; changed(t.form); }
  else if (d.preset) { for (const g of t.closest('[data-ai]').querySelectorAll('[data-ticks]')) { const usual = g.dataset.usual.split(','); for (const x of ticksOf(g)) x.checked = d.preset === 'any' || (d.preset === 'none' ? x.value === 'none' : usual.includes(x.value)); } changed(t.form); }
  else if (d.addchip) { const i = t.parentElement.querySelector('input'), v = i.value.trim().toLowerCase(), known = [...i.list.options].find((o) => o.value.toLowerCase() === v)?.value; if (!known) { toast(i.value.trim() ? `Unknown tag: ${i.value.trim()}` : 'Enter a tag.'); return; } let c = [...t.form.querySelectorAll(`[name=${d.addchip}]`)].find((x) => x.value === known); if (!c) { const l = document.createElement('label'), s = document.createElement('span'); l.className = 'chip'; c = Object.assign(document.createElement('input'), { type: 'checkbox', name: d.addchip, value: known }); s.textContent = known; l.append(c, s); t.closest('.sect').querySelector('.chips').prepend(l); } c.checked = true; i.value = ''; autosave(t.form); }
  else if (t.matches('#side .filters a[href], .limits a, .tagline a, .cols a, .shelves a') && !e.ctrlKey && !e.metaKey && !e.shiftKey && t.origin === location.origin && !t.pathname.startsWith('/search')) { e.preventDefault(); go(t.href, { push: t.matches('.shelves a') }); }
});

document.addEventListener('change', (e) => {
  const t = e.target, form = t.form; if (t.dataset.pick !== undefined) { if (t.checked) { picked.set(t.value, t.dataset.pick); if (picked.size > 4) picked.delete([...picked.keys()][0]); } else picked.delete(t.value); bar(); return; }
  if (form?.id === 'set-line' || form?.id === 'sort-mine') { form.requestSubmit(); return; }
  if (t.name === 'v' && t.closest('[data-versions]')) { const all = [...t.closest('[data-versions]').querySelectorAll('input')], any = all.find((x) => x.value === 'any'); if (t === any) { for (const x of all) x.checked = x === any; } else any.checked = !all.some((x) => x !== any && x.checked); }
  if (t.dataset.column) for (const x of columnOf(t)) x.checked = t.checked;
  if (t.dataset.any) for (const x of form.querySelectorAll(`[name="${t.dataset.any}"]:checked`)) x.checked = false;
  if (form?.querySelector('[data-ticks]')) syncTicks();
  if (t.name === 'kind' && t.closest('.write')) t.closest('.write').querySelector('.bug').hidden = !t.checked;
  if (t.dataset.all) for (const x of form.querySelectorAll(`.three input[value="${t.value}"]:not([data-all])`)) if (x.name.endsWith(`-${t.dataset.all}`)) x.checked = true;
  if (t.closest('.lim') && !t.checked) t.closest('.lim').remove();
  if (form?.dataset.autosave !== undefined || t.dataset?.autosave !== undefined) { const f = form ?? t; threes(f); autosave(f); }
  if (form?.id === 'filters' && t.id !== 'f-tag') go(addressOf(form)); else if ((form ?? t).id === 'advanced') sample(form ?? t);
});
document.addEventListener('input', (e) => {
  const t = e.target; if (t.id === 'f-tag') findTag(t.value);
  else if (t.id === 'q') { clearTimeout(typing); typing = setTimeout(() => { if (location.pathname === '/mods') { const u = new URL(location.href); u.searchParams.delete('sort'); if (t.value.trim()) u.searchParams.set('q', t.value.trim()); else u.searchParams.delete('q'); go(u.pathname + u.search); } }, 220); }
  else if (t.form?.id === 'advanced' && t.name) { clearTimeout(typing); typing = setTimeout(() => sample(t.form), 300); }
});
document.addEventListener('submit', (e) => { const f = e.target; if (f.id === 'find') { e.preventDefault(); clearTimeout(typing); const v = $('q').value.trim(); go(v ? `/mods?q=${encodeURIComponent(v)}` : '/mods', { push: true }); } else if (f.id === 'advanced') { e.preventDefault(); location.href = addressOf(f); } else if (f.dataset.autosave !== undefined) { e.preventDefault(); autosave(f); } });
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') { if ($('who')?.open) { $('who').open = false; $('who').firstElementChild.focus(); } else if (body.classList.contains('drawer')) { showSide(false); $('menu').focus(); } }
  if (e.key === '/' && !e.target.closest('input, textarea, select')) { e.preventDefault(); $('q').focus(); }
  if (e.key === 'Enter' && e.target.dataset?.adds) { e.preventDefault(); e.target.parentElement.querySelector('[data-add], [data-addchip]').click(); }
});
// A picture that is gone becomes a drawing.
document.addEventListener('error', (e) => { const t = e.target; if (t.localName !== 'img' || t.dataset.art === undefined) return; const d = t.dataset.art; delete t.dataset.art; if (d) { t.parentElement.classList.add('art'); t.src = `/art/${d}.png`; } else t.remove(); }, true);
// Going back to something that this page can show by itself (mod.js) needs nothing. Anything else is loaded again.
let before = location.pathname + location.search;
addEventListener('popstate', () => { const now = location.pathname + location.search; if (now === before && !$('tabs')) return; before = now; if (document.dispatchEvent(new CustomEvent('went-back', { cancelable: true }))) location.reload(); });

// ---- a page is fetched when its link is pointed at or touched, so most of it is here when the link is pressed. http.ts says how long it may be used.
const early = new Map(), NOT_EARLY = /^\/(account|sign-|confirm|download|files|images|api|art|s\/|fonts)|\/download$/; let soon;
function fetchEarly(a) {
  if (!a || a.origin !== location.origin || a.target || navigator.connection?.saveData || a.hash && a.pathname === location.pathname || NOT_EARLY.test(a.pathname) || a.pathname + a.search === location.pathname + location.search || ['tab', 'part', 'permalink'].some((x) => x in a.dataset) || /[?&]show=1/.test(a.search)) return;
  const url = a.pathname + a.search; if (Date.now() - (early.get(url) ?? 0) < 8000) return; early.set(url, Date.now()); fetch(url, { headers: { 'x-early': '1', accept: 'text/html' } }).then((r) => r.arrayBuffer()).catch(() => {});
}
const linkAt = (e) => e.target.closest?.('a[href]');
document.addEventListener('pointerover', (e) => { clearTimeout(soon); const a = e.pointerType === 'mouse' && linkAt(e); if (a) soon = setTimeout(fetchEarly, 65, a); });
document.addEventListener('pointerdown', (e) => { if (e.button === 0) fetchEarly(linkAt(e)); }, { passive: true });
wide.addEventListener('change', () => { body.classList.remove('drawer'); sideState(); fit(); });

sideState(); syncTicks(); showPanel('browse');
for (const i of document.querySelectorAll('img[data-art]')) if (i.complete && !i.naturalWidth) i.dispatchEvent(new Event('error'));
new ResizeObserver(() => { cancelAnimationFrame(waiting); waiting = requestAnimationFrame(fit); }).observe($('main')); fit(); document.fonts?.ready.then(fit);
