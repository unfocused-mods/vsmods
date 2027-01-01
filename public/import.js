// While files are being copied, the page is fetched again every few seconds and what says how far it is, is replaced. What somebody is filling in stays.
async function refresh() {
  if (!document.querySelector('[data-live] [data-busy], [data-live][data-busy]')) return;
  const r = await fetch(location.href, { headers: { accept: 'text/html' } }).catch(() => null); if (r?.redirected && new URL(r.url).pathname !== location.pathname) { location.replace(r.url); return; }
  const next = r?.ok ? new DOMParser().parseFromString(await r.text(), 'text/html') : null;
  for (const was of document.querySelectorAll('[data-live]')) {
    const now = next?.getElementById(was.id); if (!now || was.contains(document.activeElement) || was.isEqualNode(now)) continue;
    if (was.dataset.live !== 'once' || (was.firstElementChild.hidden && !now.firstElementChild.hidden)) was.replaceWith(now);
  }
  document.getElementById('declare')?.dispatchEvent(new Event('input')); setTimeout(refresh, 3000);
}
// Select all, wherever there is a list to tick.
const every = document.querySelector('[data-every]'), ticks = () => [...document.querySelectorAll(`[type=checkbox][name="${every.dataset.every}"]:not(:disabled)`)], pick = document.querySelector('#many button');
const count = () => { const l = ticks(), on = l.filter((x) => x.checked).length; every.checked = on > 0 && on === l.length; every.indeterminate = on > 0 && on < l.length; if (pick) { pick.disabled = !on; pick.textContent = on ? `Import ${on} ${on === 1 ? 'mod' : 'mods'}` : 'Import selected'; } };
if (every) { document.addEventListener('change', (e) => { if (e.target === every) for (const x of ticks()) x.checked = every.checked; count(); }); count(); }
setTimeout(refresh, 1500);
