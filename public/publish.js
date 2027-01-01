// Uploading, finishing and editing a mod: the file goes up as soon as it is chosen, and the form says what is still missing.
import { send, toast } from './site.js';
const form = document.getElementById('declare'), $ = (id) => document.getElementById(id), size = (n) => (n < 1048576 ? `${Math.max(1, Math.round(n / 1024))} KB` : `${(n / 1048576).toFixed(1)} MB`);
const el = (tag, props = {}, ...kids) => { const n = Object.assign(document.createElement(tag), props); n.append(...kids.filter((k) => k !== null && k !== undefined && k !== '')); return n; };

/** PUT with progress, which fetch cannot give. */
function put(url, file, onProgress) {
  return new Promise((ok, no) => { const x = new XMLHttpRequest(); x.open('PUT', url); x.setRequestHeader('accept', 'application/json'); x.upload.onprogress = (e) => e.lengthComputable && onProgress(e.loaded / e.total); x.onload = () => (x.status < 300 ? ok(JSON.parse(x.responseText)) : no(new Error(x.responseText.slice(0, 400) || 'The upload failed.'))); x.onerror = () => no(new Error('No connection.')); x.send(file); });
}

/** Keeps what has not been saved while the page is loaded again. */
let hold = () => {};

if (form) {
  const all = (n) => [...form.querySelectorAll(`[name="${CSS.escape(n)}"]`)], values = (n) => all(n).filter((x) => (x.type === 'checkbox' || x.type === 'radio' ? x.checked : x.value.trim())).map((x) => x.value), one = (n) => values(n)[0] ?? '', has = (n) => all(n).length > 0;
  const rows = [...form.querySelectorAll('[data-row]')], isNew = form.dataset.kind === 'new', buttons = [...form.querySelectorAll('[data-publish]')], link = (t) => /^https:\/\/[^\s/]+\.[^\s]+/.test(t.trim()); let owned = false, uploaded = null;
  const noSource = (compiled) => { const x = form.querySelector('[name=source][value=in_package]'); if (!x) return; x.disabled = compiled; if (compiled) x.checked = false; x.closest('label').title = compiled ? 'Not available: the file holds compiled code.' : ''; };
  if ('compiled' in form.dataset) noSource(true);

  // ---- what has changed since the page was opened, compared with what the site sent: a browser can fill a form in again before this runs
  const dock = $('dock'), plain = (l) => l.filter(([n, v]) => n !== 'was' && typeof v === 'string').map(([n, v]) => JSON.stringify([n, v.replaceAll('\r\n', '\n').trim()])).sort().join(), sent = (x) => (x.localName === 'select' ? ([...x.options].find((o) => o.defaultSelected) ?? x.options[0])?.value ?? '' : x.defaultValue);
  const opened = dock && plain([...form.elements].filter((x) => x.name && !x.disabled && x.localName !== 'button' && (!['checkbox', 'radio'].includes(x.type) || x.defaultChecked)).map((x) => [x.name, ['checkbox', 'radio'].includes(x.type) ? x.value : sent(x)])), was = form.elements.was?.value, tags = [...form.querySelectorAll('.picked > *')];
  let dirty = false, leaving = false; const warn = (e) => { if (!leaving) e.preventDefault(); };
  if (dock) { $('toast').before(dock); new ResizeObserver(() => document.documentElement.style.setProperty('--dock', `${dock.offsetHeight}px`)).observe(dock); }  // outside the column, which would hold it

  // ---- what is missing
  let said;
  const jump = (at) => { at.closest('details')?.setAttribute('open', ''); at.closest('.sect, tr').scrollIntoView({ block: 'center' }); at.focus({ preventScroll: true }); };
  const check = () => {
    const l = [], need = (ok, name, t) => { if (!ok) l.push([t, typeof name === 'string' ? form.querySelector(`[name="${name}"]`) : name]); }, ai = !['', 'none'].includes(one('code')) || rows.some((r) => [...r.querySelectorAll('input:checked')].some((x) => x.value !== 'none'));
    if ($('repo')) $('repo').hidden = one('source') !== 'public'; if ($('who-ai')) { $('who-ai').hidden = !ai; $('other-ai').hidden = !values('provider').includes('other'); }
    if ($('file')) need(one('upload') && owned, $('file'), one('upload') ? 'Mod ID' : 'File');
    if ($('programs') && !$('programs').hidden) need(one('program_reason'), 'program_reason', 'Reason for executable files');
    if (has('name')) { need(one('name'), 'name', 'Name'); need(one('summary'), 'summary', 'Summary'); need(one('category'), 'category', 'Category'); }
    if (has('source')) { need(one('source'), 'source', 'Source'); if (one('source') === 'public') need(link(one('source_url')), 'source_url', 'Repository URL'); need(one('licence'), 'licence', 'Licence'); }
    if (has('game')) need(one('game'), 'game', 'Game version');
    if (has('code')) {
      need(one('code'), 'code', 'Code'); for (const r of rows) { const ok = !!r.querySelector('input:checked'); r.classList.toggle('open', !ok); need(ok, r.querySelector('input'), r.dataset.row); }
      if (ai) { need(one('provider'), 'provider', 'AI providers'); if (values('provider').includes('other')) need(one('provider_other'), 'provider_other', 'Other provider'); } need(one('sexual'), 'sexual', 'Sexual content');
    }
    l.sort(([, x], [, y]) => (x.compareDocumentPosition(y) & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1));  // as they stand on the page
    if (dock) { dirty = plain([...new FormData(form)]) !== opened; dock.hidden = !dirty; (dirty ? addEventListener : removeEventListener)('beforeunload', warn); }
    for (const b of buttons) b.disabled = l.length > 0 || (!!dock && !dirty);
    const now = l.map(([t]) => t).join(); if (now === said) return; said = now;  // drawn again under a pointer that is down, a button loses its click
    $('missing').replaceChildren(...(l.length ? ['Missing: ', ...l.slice(0, 3).flatMap(([t, at], i) => [i ? ', ' : '', el('button', { type: 'button', className: 'link', textContent: t, onclick: () => jump(at) })]), l.length > 3 ? ` and ${l.length - 3} more` : ''] : dock ? ['Unsaved changes'] : []));
  };

  // ---- the file
  const showOwner = (o, up) => {
    const box = $('own'), ids = (form.dataset.id ?? '').split(' '); owned = isNew ? o.state === 'free' || (o.state === 'official' && o.proved) : ids.some((x) => x.toLowerCase() === up.info.id); box.hidden = false;
    const again = () => el('button', { type: 'button', className: 'btn', textContent: 'Verify', onclick: async (e) => { e.target.disabled = true; try { up.owner = await send(`/account/uploads/${up.upload}/owner`, { method: 'POST' }); showOwner(up.owner, up); if (!owned) toast('Code not found.'); } catch (x) { toast(x.message); } e.target.disabled = false; } });
    if (!isNew) box.replaceChildren(owned ? '' : el('p', {}, el('span', { className: 'hl', textContent: `This file is ${up.info.spelled ?? up.info.id}, not ${ids.join(' or ')}.` })));
    else if (o.state === 'free') box.replaceChildren(); else if (o.state === 'yours') box.replaceChildren(el('p', {}, `${up.info.id} is already yours. `, up.project ? el('a', { href: `/account/mods/${up.project}/release`, textContent: 'Add a version' }) : ''));
    else if (o.state === 'taken') box.replaceChildren(el('p', {}, el('span', { className: 'hl', textContent: `The mod ID ${up.info.id} belongs to somebody else.` })));
    else if (o.state === 'unknown') box.replaceChildren(el('p', {}, 'The official Mod DB did not answer, so ownership could not be checked. '), again());
    else if (owned) box.replaceChildren(el('p', {}, el('span', { className: 'hl', textContent: 'Ownership verified.' })));
    else box.replaceChildren(el('p', {}, `${up.info.id} is on the official Mod DB as `, el('a', { href: o.url, target: '_blank', rel: 'noopener', textContent: o.name }), '. If it is yours, ', el('a', { href: '/account/import', target: '_blank', textContent: 'link your Mod DB account' }), ' or add this code to its description there:'), el('p', { className: 'cmd' }, el('code', { textContent: o.code })), again());
    check();
  };
  const showFile = (up) => {
    const i = up.info, line = (t, v) => el('div', {}, el('dt', { textContent: t }), el('dd', { textContent: v })); uploaded = up; form.elements.upload.value = up.upload;
    $('file-out').replaceChildren(el('dl', { className: 'facts' }, line('File', up.file), line('Name', i.name), line('ID', i.id), line('Version', i.version), line('Side', { both: 'Client and server', client: 'Client-side', server: 'Server-side' }[i.side]), line('Requires', i.dependencies.map((d) => `${d.id}${d.version && ` ${d.version}+`}`).join(', ') || 'Nothing'), line('Compiled code', i.compiled ? 'Yes' : 'No'), line('Size', `${size(up.size)}, ${i.files} ${i.files === 1 ? 'file' : 'files'}`)));
    $('programs').hidden = !i.programs.length; $('program-files').replaceChildren(...i.programs.map((t) => el('li', {}, el('code', { textContent: t })))); noSource(i.compiled); showOwner(up.owner, up);
  };
  $('file')?.addEventListener('change', async () => {
    const f = $('file').files[0], out = $('file-out'); form.elements.upload.value = ''; uploaded = null; $('own').hidden = true; $('programs').hidden = true; check(); if (!f) { out.replaceChildren(); return; }
    out.replaceChildren(el('p', { textContent: 'Uploading…' }));
    try {
      const up = await put(`/account/uploads?name=${encodeURIComponent(f.name)}`, f, (p) => { out.firstChild.textContent = p < 1 ? `Uploading: ${Math.round(p * 100)}%` : 'Checking…'; }), i = up.info;
      if (isNew) { if (!form.elements.name.value) form.elements.name.value = i.name; if (!form.elements.summary.value) form.elements.summary.value = i.description.replace(/\s+/g, ' ').slice(0, 160); }
      if (i.game && !one('game')) { const c = all('game').find((x) => x.value === i.game); if (c) c.checked = true; }
      showFile(up);
    } catch (x) { out.replaceChildren(el('p', {}, el('span', { className: 'hl', textContent: x.message }))); $('file').value = ''; check(); }
  });

  // ---- answers
  const answer = (l) => { for (const x of all('code')) x.checked = x.value === l.code; for (const r of rows) for (const x of r.querySelectorAll('input')) x.checked = (l.answers[x.name.slice(3)] ?? []).includes(x.value); for (const x of all('provider')) x.checked = l.provider.includes(x.value); form.elements.provider_other.value = l.provider_other; for (const x of all('sexual')) x.checked = (l.sexual ?? []).includes(x.value); check(); toast('AI usage and sexual content filled in.'); };
  form.addEventListener('change', (e) => { const t = e.target, r = t.closest('[data-row]');
    if (t.dataset.copies !== undefined) { const from = t.selectedOptions[0].dataset.answers; if (from) answer(JSON.parse(from)); return; }
    if (r && t.checked) for (const x of r.querySelectorAll('input')) if (x !== t && (t.value === 'none' || x.value === 'none')) x.checked = false; if (t.name === 'sexual' && t.checked) for (const x of all('sexual')) if (x !== t && (t.value === 'none' || x.value === 'none')) x.checked = false; check(); });
  form.addEventListener('input', check);
  form.addEventListener('click', (e) => {
    const t = e.target.closest('button'); if (!t) return;
    if ('noneai' in t.dataset) { form.querySelector('[name=code][value=none]').checked = true; for (const r of rows) for (const x of r.querySelectorAll('input')) x.checked = x.value === 'none'; check(); }
    else if (t.dataset.answers) answer(JSON.parse(t.dataset.answers));
  });

  // ---- what was filled in is kept while the form is sent. If the site asks for a passkey first, or refuses an answer, it comes back.
  const KEPT = 'form', path = location.pathname, texts = () => [...new FormData(form)].filter(([, v]) => typeof v === 'string'), keep = (more) => sessionStorage.setItem(KEPT, JSON.stringify({ path, at: Date.now(), uploaded, fields: texts(), ...more }));
  const fill = (fields) => {
    const given = Map.groupBy(fields, ([n]) => n), of = (n) => (given.get(n) ?? []).map(([, v]) => v);
    for (const x of [...form.elements]) { if (!x.name || x.type === 'file' || x.name === 'upload' || x.localName === 'button') continue; const v = of(x.name); if (x.type === 'checkbox' || x.type === 'radio') { x.checked = !x.disabled && v.includes(x.value); if (!x.checked && x.closest('.lim')) x.closest('.lim').remove(); } else x.value = v[0] ?? ''; }
    for (const t of of('tag')) if (!values('tag').includes(t)) form.querySelector('.picked').append(el('label', { className: 'lim' }, el('input', { type: 'checkbox', name: 'tag', value: t, checked: true, hidden: true }), t, el('span', { textContent: '×', ariaHidden: 'true' })));
  };
  const putBack = (again) => { const k = JSON.parse(sessionStorage.getItem(KEPT) ?? 'null'); if (k?.path !== path || Date.now() - k.at > 7200e3 || !(again || k.back)) return; if (k.back) sessionStorage.removeItem(KEPT); if (k.uploaded) showFile(k.uploaded); fill(k.fields); };
  form.addEventListener('submit', () => { leaving = true; keep(); setTimeout(() => { for (const b of buttons) b.disabled = true; $('missing').textContent = 'Saving…'; said = undefined; }); });
  const again = new URLSearchParams(location.search).has('again'); try { putBack(again); } catch { /* storage is off, or full */ } if (again) history.replaceState(null, '', path);
  addEventListener('pageshow', () => { leaving = false; check(); }); check();

  // ---- changes that are not saved: thrown away, or kept while an image is added, moved or removed
  dock?.querySelector('[data-discard]').addEventListener('click', () => { const old = texts(); form.querySelector('.picked')?.replaceChildren(...tags); form.reset(); if (was !== undefined) form.elements.was.value = was; check(); toast('Changes discarded.', 'Undo', () => { fill(old); check(); }); });
  hold = () => { if (dirty) try { keep({ back: true }); leaving = true; } catch { /* then the browser asks first */ } };
  document.addEventListener('submit', (e) => { if (e.target.closest('.pictures')) hold(); });
}

const image = document.getElementById('image');
image?.addEventListener('change', async () => {
  const out = document.getElementById('image-out'), l = [...image.files]; let sent = 0; image.disabled = true;
  for (const [i, f] of l.entries()) { try { await put(image.dataset.to, f, (p) => { out.textContent = `${i + 1} of ${l.length}: ${Math.round(p * 100)}%`; }); sent++; } catch (x) { toast(`${f.name}: ${x.message}`); } }
  image.disabled = false; image.value = ''; out.textContent = ''; if (sent) { hold(); location.replace(location.pathname); }
});
