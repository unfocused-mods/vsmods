// Finishing and editing a mod: the form says what is still missing.
import { toast } from './site.js';
const form = document.getElementById('declare'), $ = (id) => document.getElementById(id);
const el = (tag, props = {}, ...kids) => { const n = Object.assign(document.createElement(tag), props); n.append(...kids.filter((k) => k !== null && k !== undefined && k !== '')); return n; };

if (form) {
  const all = (n) => [...form.querySelectorAll(`[name="${CSS.escape(n)}"]`)], values = (n) => all(n).filter((x) => (x.type === 'checkbox' || x.type === 'radio' ? x.checked : x.value.trim())).map((x) => x.value), one = (n) => values(n)[0] ?? '', has = (n) => all(n).length > 0;
  const rows = [...form.querySelectorAll('[data-row]')], buttons = [...form.querySelectorAll('[data-publish]')], link = (t) => /^https:\/\/[^\s/]+\.[^\s]+/.test(t.trim());
  if ('compiled' in form.dataset) { const x = form.querySelector('[name=source][value=in_package]'); if (x) { x.disabled = true; x.checked = false; x.closest('label').title = 'Not available: the file holds compiled code.'; } }

  // ---- what has changed since the page was opened, compared with what the site sent: a browser can fill a form in again before this runs
  const dock = $('dock'), plain = (l) => l.filter(([, v]) => typeof v === 'string').map(([n, v]) => JSON.stringify([n, v.replaceAll('\r\n', '\n').trim()])).sort().join(), sent = (x) => (x.localName === 'select' ? ([...x.options].find((o) => o.defaultSelected) ?? x.options[0])?.value ?? '' : x.defaultValue);
  const opened = dock && plain([...form.elements].filter((x) => x.name && !x.disabled && x.localName !== 'button' && (!['checkbox', 'radio'].includes(x.type) || x.defaultChecked)).map((x) => [x.name, ['checkbox', 'radio'].includes(x.type) ? x.value : sent(x)]));
  let dirty = false, leaving = false; const warn = (e) => { if (!leaving) e.preventDefault(); };
  if (dock) { $('toast').before(dock); new ResizeObserver(() => document.documentElement.style.setProperty('--dock', `${dock.offsetHeight}px`)).observe(dock); }  // outside the column, which would hold it

  // ---- what is missing
  let said;
  const jump = (at) => { at.closest('details')?.setAttribute('open', ''); at.closest('.sect, tr').scrollIntoView({ block: 'center' }); at.focus({ preventScroll: true }); };
  const check = () => {
    const l = [], need = (ok, name, t) => { if (!ok) l.push([t, typeof name === 'string' ? form.querySelector(`[name="${name}"]`) : name]); }, ai = !['', 'none'].includes(one('code')) || rows.some((r) => [...r.querySelectorAll('input:checked')].some((x) => x.value !== 'none'));
    if ($('repo')) $('repo').hidden = one('source') !== 'public'; if ($('who-ai')) { $('who-ai').hidden = !ai; $('other-ai').hidden = !values('provider').includes('other'); }
    if ($('programs') && !$('programs').hidden) need(one('program_reason'), 'program_reason', 'Reason for executable files');
    if (has('category')) need(one('category'), 'category', 'Category');
    if (has('source')) { need(one('source'), 'source', 'Source'); if (one('source') === 'public' && has('source_url')) need(link(one('source_url')), 'source_url', 'Repository URL'); need(one('licence'), 'licence', 'Licence'); }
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
  const KEPT = 'form', path = location.pathname, texts = () => [...new FormData(form)].filter(([, v]) => typeof v === 'string'), keep = () => sessionStorage.setItem(KEPT, JSON.stringify({ path, at: Date.now(), fields: texts() }));
  const fill = (fields) => {
    const given = Map.groupBy(fields, ([n]) => n), of = (n) => (given.get(n) ?? []).map(([, v]) => v);
    for (const x of [...form.elements]) { if (!x.name || x.localName === 'button') continue; const v = of(x.name); if (x.type === 'checkbox' || x.type === 'radio') x.checked = !x.disabled && v.includes(x.value); else x.value = v[0] ?? ''; }
  };
  const putBack = () => { const k = JSON.parse(sessionStorage.getItem(KEPT) ?? 'null'); if (k?.path === path && Date.now() - k.at < 7200e3) fill(k.fields); };
  form.addEventListener('submit', () => { leaving = true; keep(); setTimeout(() => { for (const b of buttons) b.disabled = true; $('missing').textContent = 'Saving…'; said = undefined; }); });
  const again = new URLSearchParams(location.search).has('again'); if (again) try { putBack(); } catch { /* storage is off, or full */ } if (again) history.replaceState(null, '', path);
  addEventListener('pageshow', () => { leaving = false; check(); }); check();

  // ---- changes that are not saved, thrown away
  dock?.querySelector('[data-discard]').addEventListener('click', () => { const old = texts(); form.reset(); check(); toast('Changes discarded.', 'Undo', () => { fill(old); check(); }); });
}
