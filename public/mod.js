// A mod's page: its tabs, its pictures, its description as the author laid it out, and its comments.
import { clean, film, full, lost, picture, player, readable } from './clean.js';
import { ring, send, toast } from './site.js';
const $ = (id) => document.getElementById(id), plain = (e) => e.button === 0 && !e.ctrlKey && !e.metaKey && !e.shiftKey && !e.altKey;
const el = (tag, set = {}, ...kids) => { const n = document.createElement(tag); for (const [k, v] of Object.entries(set)) if (k in n) n[k] = v; else n.setAttribute(k, v); n.append(...kids); return n; };

// ---- tabs. Everything is in the page already.
const body = $('body'), tabs = $('tabs'), links = [...tabs.children], pathOf = (a) => new URL(a.href).pathname;
function open(tab) {
  for (const s of body.children) s.hidden = !s.dataset.on.split(' ').includes(tab);
  for (const a of links) if (a.dataset.tab === tab) a.setAttribute('aria-current', 'page'); else a.removeAttribute('aria-current');
  body.dataset.tab = tab; if ($('toc')) $('toc').hidden = tab !== 'description'; fold();
}
document.addEventListener('click', (e) => {
  const a = e.target.closest?.('#tabs a, a[data-tab]'); if (!a || !plain(e)) return; e.preventDefault();
  if (a.dataset.tab !== body.dataset.tab) { open(a.dataset.tab); history.pushState(null, '', pathOf(a)); } if (!tabs.contains(a)) tabs.scrollIntoView();
});
document.addEventListener('went-back', (e) => { const a = links.find((x) => pathOf(x) === location.pathname); if (a && !location.search) { e.preventDefault(); open(a.dataset.tab); } });

// ---- pictures
const view = $('view'), strip = $('strip');
if (strip) {
  const items = [...strip.children], many = items.length > 1; let at = 0, turn = 0, zoom, started = false;
  const arrow = (d) => `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="${d}"/></svg>`, button = (cls, say, d, act) => { const b = el('button', { type: 'button', className: `step ${cls}`, title: say, ariaLabel: say, onclick: act }); b.innerHTML = arrow(d); return b; };
  const controls = () => (many ? [button('prev', 'Previous', 'M15 4 7 12l8 8', () => show(at - 1)), button('next', 'Next', 'm9 4 8 8-8 8', () => show(at + 1)), el('span', { className: 'nth' })] : []);
  const drawn = (a) => { if (a.dataset.film) return { node: film(a.dataset.film) }; const im = picture(a.href, a.dataset.caption || a.ariaLabel); im.loading = 'eager'; return { node: el('a', { className: 'ph', href: a.href, target: '_blank' }, im), im }; };
  const note = el('p', { className: 'caption' }); view.after(note);
  const say = () => { const a = items[at], t = a.dataset.caption ?? ''; for (const x of document.querySelectorAll('.nth')) x.textContent = `${at + 1} / ${items.length}`; for (const x of document.querySelectorAll('.caption')) { x.textContent = t; x.hidden = !t; } for (const x of items) x.setAttribute('aria-current', x === a); };
  async function put(box) {  // the one before stays until this one can be shown, so that nothing blinks
    const mine = ++turn, { node, im } = drawn(items[at]); if (im) await Promise.race([im.decode().catch(() => {}), new Promise((ok) => setTimeout(ok, 400))]);
    if (mine !== turn) return; const old = box.firstElementChild, had = old.contains(document.activeElement); old.replaceWith(node); if (had) node.focus({ preventScroll: true });
  }
  function show(i) {
    at = (i + items.length) % items.length; started = true; say(); const a = items[at], side = a.offsetLeft - strip.offsetLeft; if (side < strip.scrollLeft || side + a.offsetWidth > strip.scrollLeft + strip.clientWidth) strip.scrollTo({ left: side - strip.clientWidth / 2 + a.offsetWidth / 2 });
    put(zoom?.open ? zoom : view); for (const d of [1, -1]) { const n = items[(at + d + items.length) % items.length]; if (!n.dataset.film) new Image().src = n.href; }
  }
  function enlarge() {
    if (!zoom) {
      zoom = el('dialog', { id: 'zoom', ariaLabel: 'Images' }, el('div'), ...controls(), el('p', { className: 'caption' }), button('shut', 'Close', 'M5 5l14 14M19 5 5 19', () => zoom.close())); document.body.append(zoom); swipes(zoom); zoom.addEventListener('keydown', keys);
      zoom.addEventListener('click', (e) => { if (e.target === zoom || (e.target.closest('a.ph') && e.target.localName !== 'img')) { e.preventDefault(); zoom.close(); } }); zoom.addEventListener('close', () => { zoom.firstElementChild.replaceWith(el('div')); turn++; if (started) put(view); });
    }
    zoom.showModal(); say(); put(zoom);
  }
  const keys = (e) => { const d = { ArrowLeft: -1, ArrowRight: 1 }[e.key]; if (d && many) { e.preventDefault(); show(at + d); } };
  function swipes(box) {
    let x, y; box.addEventListener('touchstart', (e) => { x = e.touches.length === 1 && (visualViewport?.scale ?? 1) < 1.05 ? e.touches[0].clientX : null; y = e.touches[0].clientY; }, { passive: true });
    box.addEventListener('touchend', (e) => { if (x === null || !many) return; const dx = e.changedTouches[0].clientX - x, dy = e.changedTouches[0].clientY - y; if (Math.abs(dx) > 40 && Math.abs(dx) > Math.abs(dy) * 1.5) show(at + (dx < 0 ? 1 : -1)); }, { passive: true });
  }
  view.append(...controls()); swipes(view); $('gallery').addEventListener('keydown', keys); say();
  strip.addEventListener('click', (e) => { const a = e.target.closest('a'); if (a && plain(e)) { e.preventDefault(); show(items.indexOf(a)); } });
  view.addEventListener('click', (e) => { const a = e.target.closest('a.ph'); if (a && plain(e)) { e.preventDefault(); enlarge(); } });
}
document.addEventListener('click', (e) => { const f = e.target.closest?.('.film'); if (f && plain(e)) { e.preventDefault(); const p = player(f.dataset.film); f.replaceWith(p); p.focus({ preventScroll: true }); } });

// ---- the description
// Links into the official Mod DB stay as they are; links to this site open here.
const inside = (u) => (u.origin === location.origin ? u.pathname + u.search + u.hash : null), source = $('source');
function describe() {
  const { html, layout } = JSON.parse(source.textContent), own = layout === 'original', made = own ? full(html, { link: inside }) : clean(html, { link: inside }), box = $('copy');
  if ((own ? made.node.shadowRoot.querySelector('.page') : made.node).childNodes.length) {
    box.replaceChildren(made.node); if (own) { box.className = ''; readable(made.node); }
    const heads = made.heads.filter(([, , top]) => top).length > 2 ? made.heads.filter(([, , top]) => top || made.heads.length < 24) : made.heads, toc = $('toc');
    if (heads.length > 2 && toc) toc.replaceChildren(el('h4', {}, 'Contents'), ...heads.map(([node, t, top]) => el('button', { type: 'button', className: top ? '' : 'sub', onclick: () => { for (let d = node.closest('details'); d; d = d.parentElement?.closest('details')) d.open = true; node.scrollIntoView(); } }, t)));
  }
}
if (source) { describe(); matchMedia('(prefers-color-scheme: dark)').addEventListener('change', describe); }
document.addEventListener('error', (e) => { const t = e.target; if (t.localName !== 'img') return; if (t.closest('.copy')) t.replaceWith(lost(t)); else if (t.closest('.film, .vid')) t.remove(); }, true);

// ---- comments: only the list is fetched again when it is sorted, filtered or added to
const talk = $('comments'); let asked = location.pathname.endsWith('/comments') ? location.pathname + location.search : pathOf(links.find((a) => a.dataset.tab === 'comments'));
function fold() { for (const x of talk.querySelectorAll('.say .copy:not(.cut, .whole)')) if (x.scrollHeight > 620) { x.classList.add('cut'); x.after(el('button', { type: 'button', className: 'link unfold', onclick: (e) => { x.classList.replace('cut', 'whole'); e.target.remove(); } }, 'Show all')); } }
async function list(url, to) {
  const u = new URL(url, location.href); u.searchParams.set('part', 'comments'); talk.setAttribute('aria-busy', 'true');
  const r = await fetch(u, { headers: { accept: 'text/html' } }).catch(() => null), next = r?.ok && new DOMParser().parseFromString(await r.text(), 'text/html').getElementById('comments'); if (!next) { location.href = url; return; }
  talk.replaceChildren(...next.childNodes); talk.removeAttribute('aria-busy'); $('talked').textContent = Number(next.dataset.n).toLocaleString('en-GB'); u.searchParams.delete('part'); u.hash = ''; asked = u.pathname + u.search;
  if (body.dataset.tab === 'comments') history.replaceState(null, '', asked); fold(); look(); const c = to && $(`c${to}`); if (c) { c.classList.add('lit'); c.scrollIntoView({ block: 'center' }); }
}
talk.addEventListener('click', async (e) => {
  const a = e.target.closest('a'); if (!a || !plain(e)) return;
  if ('part' in a.dataset) { e.preventDefault(); list(a.href); }
  else if ('permalink' in a.dataset) { e.preventDefault(); for (const x of talk.querySelectorAll('.lit')) x.classList.remove('lit'); a.closest('.say').classList.add('lit'); try { await navigator.clipboard.writeText(a.href); toast('Link copied.'); } catch { location.href = a.href; } }
});
talk.addEventListener('submit', async (e) => {
  const f = e.target; if (f.id || !f.getAttribute('action')) return; e.preventDefault(); const b = f.querySelector('.btn.go, .link'); b.disabled = true;
  try { const r = await send(f.action, { method: 'POST', body: new FormData(f) }); await list(f.elements.parent || /\/(edit|remove)$/.test(f.action) ? asked : asked.split('?')[0], r?.id); } catch (x) { toast(x.message); } b.disabled = false;
});
fold(); document.fonts?.ready.then(fold);
// What is new here counts as seen once it was on the screen: comments with the first of them, a new version with the page. One after the other, so that the last number is the right one.
let telling = Promise.resolve();
const tell = async (f) => { if (!f?.classList.contains('seen')) return; f.classList.remove('seen'); try { ring((await send(f.getAttribute('action'), { method: 'POST', body: new FormData(f) })).unread); } catch { f.classList.add('seen'); } };
const eyes = new IntersectionObserver((l) => { if (document.visibilityState === 'visible') for (const { isIntersecting, target } of l) if (isIntersecting) { eyes.unobserve(target); const f = target.closest('.seen') ?? talk.querySelector('.seen'); telling = telling.then(() => tell(f)); } });
function look() { for (const f of document.querySelectorAll('.at-once.seen, .say .new')) { eyes.unobserve(f); eyes.observe(f); } }
look(); document.addEventListener('visibilitychange', look);
