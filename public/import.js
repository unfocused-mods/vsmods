// While files are being copied, the list is fetched again every few seconds. When all are here, the site answers with the mod's page.
async function again() {
  const box = document.getElementById('copy'); if (!box || !('busy' in box.dataset)) return;
  const r = await fetch(location.href, { headers: { accept: 'text/html' } }).catch(() => null); if (r?.redirected) { location.replace(r.url); return; }
  const next = r?.ok ? new DOMParser().parseFromString(await r.text(), 'text/html') : null;
  if (next?.getElementById('copy')) { box.replaceWith(next.getElementById('copy')); const from = next.querySelector('.title'); if (from) document.querySelector('.title').replaceWith(from); }
  setTimeout(again, 3000);
}
setTimeout(again, 1500);
