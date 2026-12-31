// What the pages do beyond links and forms. Everything here works without it, apart from uploading and passkeys.
const $ = (id) => document.getElementById(id), body = document.body, wide = matchMedia('(min-width:1100px)');
const store = { get(k) { try { return localStorage.getItem(k); } catch { return null; } }, set(k, v) { try { localStorage.setItem(k, v); } catch { /* a private window */ } } };
let toastOff, typing, waiting, asking, panel = 'browse', picked = new Map();

export function toast(text) { const t = $('toast'); t.textContent = text; t.hidden = false; clearTimeout(toastOff); toastOff = setTimeout(() => { t.hidden = true; }, 4200); }
export async function send(url, init = {}) {
  const r = await fetch(url, { ...init, headers: { accept: 'application/json', ...init.headers } }).catch(() => null);
  if (!r) throw new Error('No connection.'); if (r.redirected && /\/sign-in/.test(r.url)) { location.href = r.url; throw new Error('Sign in first.'); } if (!r.ok) throw Object.assign(new Error((await r.text()).slice(0, 400)), { status: r.status });
  return (r.headers.get('content-type') ?? '').includes('json') ? r.json() : null;
}

// ---- the column at the left
function showSide(on) { if (wide.matches) { body.classList.toggle('shut', !on); store.set('side', on ? '1' : '0'); } else body.classList.toggle('drawer', on); sideState(); fit(); }
const sideOpen = () => (wide.matches ? !body.classList.contains('shut') : body.classList.contains('drawer'));
function sideState() { $('side').inert = !sideOpen(); $('menu').setAttribute('aria-expanded', sideOpen()); }
function showPanel(p) {
  const boxes = $('side').querySelectorAll('[data-shows]'); if (!boxes.length) return; panel = p;
  for (const b of boxes) b.hidden = b.dataset.shows !== p; for (const b of $('side').querySelectorAll('.seg [data-panel]')) b.setAttribute('aria-pressed', b.dataset.panel === p);
}

// ---- a row of pictures shows as many whole ones as fit, never half a line
function fit() {
  for (const g of document.querySelectorAll('[data-rows]')) {
    const kids = [...g.children]; for (const k of kids) k.hidden = false; if (!g.offsetParent) continue;
    const across = getComputedStyle(g).gridTemplateColumns.split(' ').length, lines = Math.max(+g.dataset.rows, Math.ceil((+g.dataset.least || 0) / across)), room = across * lines, whole = kids.length >= across ? Math.floor(Math.min(kids.length, room) / across) * across : kids.length;
    kids.forEach((k, i) => { k.hidden = i >= whole; });
  }
  for (const g of document.querySelectorAll('.tagline')) {
    const tags = [...g.querySelectorAll('a.tag')], all = g.querySelector('.all'); for (const t of tags) t.hidden = false; if (!all) continue;
    let room = g.clientWidth - all.offsetWidth; for (const t of tags) { room -= t.offsetWidth + 8; t.hidden = room < 0; }
  }
}

// ---- lists: a changed filter fetches the page it leads to and takes its middle
async function go(url, { push = false } = {}) {
  asking?.abort(); const mine = asking = new AbortController(), y = scrollY, sideY = $('side').scrollTop, id = document.activeElement?.id, tag = $('f-tag')?.value;
  let text; try { const r = await fetch(url, { signal: mine.signal, headers: { accept: 'text/html' } }); if (!r.ok) throw new Error(); text = await r.text(); } catch (e) { if (e.name !== 'AbortError') location.href = url; return; }
  const next = new DOMParser().parseFromString(text, 'text/html'); if (mine.signal.aborted) return;
  history[push ? 'pushState' : 'replaceState'](null, '', url); document.title = next.title;
  for (const k of ['main', 'side']) $(k).replaceChildren(...next.getElementById(k).childNodes); $('main').className = next.getElementById('main').className;
  for (const f of ['set-line', 'set-view']) $(f).elements.next.value = location.pathname + location.search;
  showPanel(panel); $('side').scrollTop = sideY; if (tag && $('f-tag')) { $('f-tag').value = tag; findTag(tag); } if (id && $(id) && document.activeElement !== $(id)) $(id).focus({ preventScroll: true });
  if (!push) scrollTo(0, y); bar(); fit();
}
/** The address a form leads to, without its empty fields. */
function addressOf(form) {
  const p = new URLSearchParams(); for (const [k, v] of new FormData(form)) if (typeof v === 'string' && v.trim()) p.append(k, v.trim());
  let path = form.getAttribute('action'); if (form.id === 'filters') { const cat = p.get('cat'); if (/^\/(mods|categories)/.test(location.pathname)) { path = cat ? `/categories/${cat}` : '/mods'; p.delete('cat'); } }
  const s = p.toString(); return path + (s && `?${s}`);
}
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
  try { const r = await send(form.getAttribute('action') ?? location.pathname, { method: 'POST', body: new FormData(form) }); if (r?.shown && $('shown')) $('shown').innerHTML = r.shown; toast('Saved.'); } catch (e) { toast(e.message); }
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
  else if (d.panel) { const back = t.closest('.tools') && sideOpen() && panel === d.panel; showPanel(back ? 'browse' : d.panel); if (!sideOpen()) showSide(true); if (!t.closest('#side')) $('side').scrollTop = 0; }
  else if (t.id === 'picking') { const on = body.classList.toggle('picking'); if (!on) picked.clear(); bar(); }
  else if (t.id === 'more') {
    e.preventDefault(); t.setAttribute('aria-disabled', 'true'); const u = new URL(t.href), r = await fetch(`${u.pathname}${u.search}&items`).catch(() => null), whole = r?.ok && await fetch(u).then((x) => x.text()).catch(() => ''); if (!whole) { location.href = t.href; return; }
    const list = new DOMParser().parseFromString(await r.text(), 'text/html').getElementById('items'), next = new DOMParser().parseFromString(whole, 'text/html').getElementById('more')?.closest('p'); $('items').append(...list.children); const old = $('more').closest('p'); if (next) old.replaceWith(next); else old.remove(); bar();
  } else if (t.classList.contains('fol')) {
    e.preventDefault(); if (!document.querySelector('#who')) { location.href = `/sign-in?next=${encodeURIComponent(location.pathname + location.search)}`; return; }
    try { const { on } = await send('/follow', { method: 'POST', body: new URLSearchParams({ project: t.value }) }); for (const b of document.querySelectorAll(`.fol[value="${t.value}"]`)) { b.setAttribute('aria-pressed', on); b.title = b.title.replace(/^\w+/, on ? 'Unfollow' : 'Follow'); const s = b.querySelector('span'); if (s) s.textContent = on ? 'Following' : 'Follow'; } toast(on ? 'Following.' : 'Unfollowed.'); } catch (x) { toast(x.message); }
  } else if ('moretags' in d) { const l = $('side').querySelector('.tags'); l.dataset.all = '1'; l.classList.add('full'); t.remove(); }
  else if (d.add) addName(t);
  else if (d.addchip) { const i = t.parentElement.querySelector('input'), v = i.value.trim().toLowerCase(), known = [...i.list.options].find((o) => o.value.toLowerCase() === v)?.value; if (!known) { toast(i.value.trim() ? `Unknown tag: ${i.value.trim()}` : 'Enter a tag.'); return; } let c = [...t.form.querySelectorAll(`[name=${d.addchip}]`)].find((x) => x.value === known); if (!c) { const l = document.createElement('label'), s = document.createElement('span'); l.className = 'chip'; c = Object.assign(document.createElement('input'), { type: 'checkbox', name: d.addchip, value: known }); s.textContent = known; l.append(c, s); t.closest('.sect').querySelector('.chips').prepend(l); } c.checked = true; i.value = ''; autosave(t.form); }
  else if (t.matches('#side .filters a[href], .limits a, .tagline a, .cols a, .shelves a') && !e.ctrlKey && !e.metaKey && !e.shiftKey && t.origin === location.origin && !t.pathname.startsWith('/search')) { e.preventDefault(); go(t.href, { push: t.matches('.shelves a') }); }
});

document.addEventListener('change', (e) => {
  const t = e.target, form = t.form; if (t.dataset.pick !== undefined) { if (t.checked) { picked.set(t.value, t.dataset.pick); if (picked.size > 4) picked.delete([...picked.keys()][0]); } else picked.delete(t.value); bar(); return; }
  if (form?.id === 'set-line') { form.requestSubmit(); return; }
  if (t.name === 'v' && t.closest('[data-versions]')) { const all = [...t.closest('[data-versions]').querySelectorAll('input')], any = all.find((x) => x.value === 'any'); if (t === any) { for (const x of all) x.checked = x === any; } else any.checked = !all.some((x) => x !== any && x.checked); }
  if (t.name === 'noai') for (const k of ['code', 'images', 'models', 'text', 'audio']) form.elements[k].value = t.checked ? 'none' : ''; else if (['code', 'images', 'models', 'text', 'audio'].includes(t.name) && form.elements.noai) form.elements.noai.checked = ['code', 'images', 'models', 'text', 'audio'].every((k) => form.elements[k].value === 'none');
  if (t.name === 'kind' && t.closest('.write')) t.closest('.write').querySelector('.bug').hidden = t.value !== 'bug';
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
addEventListener('popstate', () => location.reload());
wide.addEventListener('change', () => { body.classList.remove('drawer'); sideState(); fit(); });

if (store.get('side') === '0') body.classList.add('shut'); sideState(); showPanel('browse');
for (const i of document.querySelectorAll('img[data-art]')) if (i.complete && !i.naturalWidth) i.dispatchEvent(new Event('error'));
new ResizeObserver(() => { cancelAnimationFrame(waiting); waiting = requestAnimationFrame(fit); }).observe($('main')); fit(); document.fonts?.ready.then(fit);
