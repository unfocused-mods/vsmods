// While files are being copied, the list is fetched again every few seconds. When all are here, the site answers with the mod's page.
async function again() {
  const box = document.getElementById('copy'); if (!box || !('busy' in box.dataset)) return;
  const r = await fetch(location.href, { headers: { accept: 'text/html' } }).catch(() => null); if (r?.redirected) { location.replace(r.url); return; }
  const next = r?.ok ? new DOMParser().parseFromString(await r.text(), 'text/html') : null;
  if (next?.getElementById('copy')) { box.replaceWith(next.getElementById('copy')); const from = next.querySelector('.title'); if (from) document.querySelector('.title').replaceWith(from); }
  setTimeout(again, 3000);
}
// The mods to finish: only what changed is replaced, so that no answer is lost.
async function finishing() {
  const list = document.querySelector('.mods'); if (!list?.querySelector('[data-busy]')) return;
  const r = await fetch(location.href, { headers: { accept: 'text/html' } }).catch(() => null), next = r?.ok ? new DOMParser().parseFromString(await r.text(), 'text/html') : null;
  for (const now of next?.querySelectorAll('.mods > li') ?? []) { const was = list.querySelector(`[data-mod="${now.dataset.mod}"]`); if (!was) continue; if (was.dataset.ready !== now.dataset.ready) was.replaceWith(now); else was.querySelector('.state').replaceWith(now.querySelector('.state')); }
  document.getElementById('declare')?.dispatchEvent(new Event('input')); setTimeout(finishing, 3000);
}
// Select all, wherever there is a list to tick.
const every = document.querySelector('[data-every]'), ticks = () => [...document.querySelectorAll(`[name="${every.dataset.every}"]:not(:disabled)`)], pick = document.querySelector('#many button');
const count = () => { const l = ticks(), on = l.filter((x) => x.checked).length; every.checked = on > 0 && on === l.length; every.indeterminate = on > 0 && on < l.length; if (pick) { pick.disabled = !on; pick.textContent = on ? `Import ${on} ${on === 1 ? 'mod' : 'mods'}` : 'Import selected'; } };
if (every) { document.addEventListener('change', (e) => { if (e.target === every) { for (const x of ticks()) x.checked = every.checked; document.getElementById('declare')?.dispatchEvent(new Event('input')); } count(); }); count(); }
setTimeout(again, 1500); setTimeout(finishing, 1500);
