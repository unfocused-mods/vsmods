// Uploading: the file goes up as soon as it is chosen, and the form says what is still missing.
import { send, toast } from './site.js';
const form = document.getElementById('declare'), $ = (id) => document.getElementById(id), size = (n) => (n < 1048576 ? `${Math.max(1, Math.round(n / 1024))} KB` : `${(n / 1048576).toFixed(1)} MB`);
const el = (tag, props = {}, ...kids) => { const n = Object.assign(document.createElement(tag), props); n.append(...kids.filter((k) => k !== null && k !== undefined && k !== '')); return n; };

/** PUT with progress, which fetch cannot give. */
function put(url, file, onProgress) {
  return new Promise((ok, no) => { const x = new XMLHttpRequest(); x.open('PUT', url); x.setRequestHeader('accept', 'application/json'); x.upload.onprogress = (e) => e.lengthComputable && onProgress(e.loaded / e.total); x.onload = () => (x.status < 300 ? ok(JSON.parse(x.responseText)) : no(new Error(x.responseText.slice(0, 400) || 'The upload failed.'))); x.onerror = () => no(new Error('No connection.')); x.send(file); });
}

if (form) {
  const values = (n) => [...form.querySelectorAll(`[name="${CSS.escape(n)}"]`)].filter((x) => (x.type === 'checkbox' || x.type === 'radio' ? x.checked : x.value.trim())).map((x) => x.value), one = (n) => values(n)[0] ?? '', copies = form.dataset.kind === 'import', many = form.dataset.kind === 'many', fileless = copies || many || form.dataset.kind === 'finish', rows = [...form.querySelectorAll('[data-row]')], isNew = form.dataset.kind === 'new';
  const link = (t) => /^https:\/\/[^\s/]+\.[^\s]+/.test(t.trim()); let owned = false;
  if ('compiled' in form.dataset) { const x = form.querySelector('[name=source][value=in_package]'); x.disabled = true; x.closest('label').title = 'Not available: the file holds compiled code.'; }
  const check = () => {
    const answered = (r) => r.querySelector('input:checked'), open = rows.filter((r) => !answered(r)), ai = !['', 'none'].includes(one('code')) || rows.some((r) => [...r.querySelectorAll('input:checked')].some((x) => x.value !== 'none'));
    for (const r of rows) r.classList.toggle('open', open.includes(r)); $('who-ai').hidden = !ai; $('other-ai').hidden = !values('provider').includes('other'); if ($('repo')) $('repo').hidden = one('source') !== 'public';
    let n = open.length + !one('sexual') + !one('code') + (fileless ? copies && !values('release').length : !one('upload') + !values('game').length + (!!one('upload') && !owned)) + (ai && !values('provider').length) + (ai && values('provider').includes('other') && !one('provider_other'));
    if (form.elements.name) n += !one('name') + !one('summary') + !one('category') + !one('source') + !one('licence') + (one('source') === 'public' && !link(one('source_url')));
    if (many) { const l = [...form.querySelectorAll('[data-mod]')]; for (const m of l) { const u = m.querySelector('[type=url]'); if (u) u.hidden = m.querySelector('[name^="source:"]').value !== 'public'; }
      const on = l.filter((m) => m.querySelector('[name=mod]').checked), of = on.map((m) => [...m.querySelectorAll('select')].filter((x) => !x.value).length + (m.querySelector('[name^="source:"]').value === 'public' && !link(m.querySelector('[type=url]').value)));
      on.forEach((m, i) => m.classList.toggle('open', of[i] > 0)); for (const m of l) if (!on.includes(m)) m.classList.remove('open'); $('publish').textContent = on.length > 1 ? `Finish ${on.length} mods` : 'Finish';
      if (!on.length) { $('publish').disabled = true; $('missing').textContent = 'No mods selected'; return; } n += of.reduce((a, b) => a + b, 0); }
    $('publish').disabled = n > 0; $('missing').textContent = n ? `${n} required ${n === 1 ? 'field' : 'fields'} missing` : 'Complete';
  };
  const showOwner = (o, up) => {
    const box = $('own'), ids = (form.dataset.id ?? '').split(' '); owned = isNew ? o.state === 'free' || (o.state === 'official' && o.proved) : ids.includes(up.info.id); box.hidden = false;
    const again = () => el('button', { type: 'button', className: 'btn', textContent: 'Verify', onclick: async (e) => { e.target.disabled = true; try { showOwner(await send(`/account/uploads/${up.upload}/owner`, { method: 'POST' }), up); if (!owned) toast('Code not found.'); } catch (x) { toast(x.message); } e.target.disabled = false; } });
    if (!isNew) box.replaceChildren(owned ? '' : el('p', {}, el('span', { className: 'hl', textContent: `This file is ${up.info.id}, not ${ids.join(' or ')}.` })));
    else if (o.state === 'free') box.replaceChildren(); else if (o.state === 'yours') box.replaceChildren(el('p', {}, `${up.info.id} is already yours. `, up.project ? el('a', { href: `/account/mods/${up.project}/release`, textContent: 'Add a version' }) : ''));
    else if (o.state === 'taken') box.replaceChildren(el('p', {}, el('span', { className: 'hl', textContent: `The mod ID ${up.info.id} belongs to somebody else.` })));
    else if (o.state === 'unknown') box.replaceChildren(el('p', {}, 'The official Mod DB did not answer, so ownership could not be checked. '), again());
    else if (owned) box.replaceChildren(el('p', {}, el('span', { className: 'hl', textContent: 'Ownership verified.' })));
    else box.replaceChildren(el('p', {}, `${up.info.id} is on the official Mod DB as `, el('a', { href: o.url, target: '_blank', rel: 'noopener', textContent: o.name }), '. If it is yours, ', el('a', { href: '/account/import', target: '_blank', textContent: 'link your Mod DB account' }), ' or add this code to its description there:'), el('p', { className: 'cmd' }, el('code', { textContent: o.code })), again());
    check();
  };
  $('file')?.addEventListener('change', async () => {
    const f = $('file').files[0], out = $('file-out'); form.elements.upload.value = ''; $('own').hidden = true; check(); if (!f) { out.replaceChildren(); return; }
    out.replaceChildren(el('p', { textContent: 'Uploading…' }));
    try {
      const up = await put(`/account/uploads?name=${encodeURIComponent(f.name)}`, f, (p) => { out.firstChild.textContent = p < 1 ? `Uploading: ${Math.round(p * 100)}%` : 'Checking…'; }), i = up.info, line = (t, v) => el('div', {}, el('dt', { textContent: t }), el('dd', { textContent: v }));
      form.elements.upload.value = up.upload; out.replaceChildren(el('dl', { className: 'facts' }, line('Name', i.name), line('ID', i.id), line('Version', i.version), line('Side', { both: 'Client and server', client: 'Client-side', server: 'Server-side' }[i.side]), line('Requires', i.dependencies.map((d) => `${d.id}${d.version && ` ${d.version}+`}`).join(', ') || 'Nothing'), line('Compiled code', i.compiled ? 'Yes' : 'No'), line('Size', `${size(up.size)}, ${i.files} ${i.files === 1 ? 'file' : 'files'}`)));
      if (isNew) { if (!form.elements.name.value) form.elements.name.value = i.name; if (!form.elements.summary.value) form.elements.summary.value = i.description.replace(/\s+/g, ' ').slice(0, 160); }
      if (i.game && !values('game').length) { const c = [...form.querySelectorAll('[name=game]')].find((x) => x.value === i.game); if (c) c.checked = true; }
      const zipped = form.querySelector('[name=source][value=in_package]'); if (zipped) { zipped.disabled = i.compiled; if (i.compiled) zipped.checked = false; zipped.closest('label').title = i.compiled ? 'Not available: the file holds compiled code.' : ''; }
      showOwner(up.owner, up);
    } catch (x) { out.replaceChildren(el('p', {}, el('span', { className: 'hl', textContent: x.message }))); $('file').value = ''; check(); }
  });
  form.addEventListener('change', (e) => { const t = e.target, r = t.closest('[data-row]');
    if (t.dataset.all && t.value) for (const x of form.querySelectorAll(`[name^="${t.dataset.all}:"]`)) if (x.closest('[data-mod]').querySelector('[name=mod]').checked && !x.querySelector(`[value="${CSS.escape(t.value)}"]`)?.disabled) x.value = t.value;
    if (r && t.checked) for (const x of r.querySelectorAll('input')) if (x !== t && (t.value === 'none' || x.value === 'none')) x.checked = false; if (t.name === 'sexual' && t.checked) for (const x of form.querySelectorAll('[name=sexual]')) if (x !== t && (t.value === 'none' || x.value === 'none')) x.checked = false; check(); });
  form.addEventListener('input', check);
  form.addEventListener('click', (e) => {
    const t = e.target.closest('button'); if (!t) return;
    if ('noneai' in t.dataset) { form.querySelector('[name=code][value=none]').checked = true; for (const r of rows) for (const x of r.querySelectorAll('input')) x.checked = x.value === 'none'; check(); }
    else if (t.dataset.lastai) { const l = JSON.parse(t.dataset.lastai); for (const x of form.querySelectorAll('[name=code]')) x.checked = x.value === l.code; for (const r of rows) for (const x of r.querySelectorAll('input')) x.checked = (l.answers[x.name.slice(3)] ?? []).includes(x.value); for (const x of form.querySelectorAll('[name=provider]')) x.checked = l.provider.includes(x.value); form.elements.provider_other.value = l.provider_other; for (const x of form.querySelectorAll('[name=sexual]')) x.checked = (l.sexual ?? []).includes(x.value); check(); }
  });
  form.addEventListener('submit', (e) => { if (e.submitter && e.submitter !== $('publish')) return; $('publish').disabled = true; $('missing').textContent = copies ? 'Starting…' : 'Publishing…'; }); check();
}

const image = document.getElementById('image');
image?.addEventListener('change', async () => {
  const out = document.getElementById('image-out'), l = [...image.files]; let sent = 0; image.disabled = true;
  for (const [i, f] of l.entries()) { try { await put(image.dataset.to, f, (p) => { out.textContent = `${i + 1} of ${l.length}: ${Math.round(p * 100)}%`; }); sent++; } catch (x) { toast(`${f.name}: ${x.message}`); } }
  image.disabled = false; image.value = ''; out.textContent = ''; if (sent) location.replace(location.pathname);
});
