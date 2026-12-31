// A mod's page: its pictures, its description as the author laid it out, and the list of its headings.
import { clean, film, full, lost, picture, player, readable } from './clean.js';
const $ = (id) => document.getElementById(id);

const strip = $('strip'), view = $('view');
if (view && strip) {
  const items = [...strip.children], show = (a) => {
    for (const x of items) x.setAttribute('aria-current', x === a); if (a.dataset.film) { view.replaceChildren(film(a.dataset.film)); return; }
    const box = document.createElement('a'), im = picture(a.href, a.dataset.caption); im.loading = 'eager'; box.className = 'ph'; box.href = a.href; box.target = '_blank'; box.append(im); view.replaceChildren(box);
  };
  strip.addEventListener('click', (e) => { const a = e.target.closest('a'); if (a && !e.ctrlKey && !e.metaKey) { e.preventDefault(); show(a); } }); items[0].setAttribute('aria-current', 'true');
}

// Links into the official Mod DB stay as they are; links to this site open here.
const inside = (u) => (u.origin === location.origin ? u.pathname + u.search + u.hash : null), source = $('source');
function describe() {
  const { html, layout } = JSON.parse(source.textContent), own = layout === 'original', made = own ? full(html, { link: inside }) : clean(html, { link: inside }), box = $('copy');
  if ((own ? made.node.shadowRoot.querySelector('.page') : made.node).childNodes.length) {
    box.replaceChildren(made.node); if (own) { box.className = ''; readable(made.node); }
    const heads = made.heads.filter(([, , top]) => top).length > 2 ? made.heads.filter(([, , top]) => top || made.heads.length < 24) : made.heads, toc = $('toc');
    if (heads.length > 2 && toc) { const h = document.createElement('h4'); h.textContent = 'Contents'; toc.replaceChildren(h, ...heads.map(([node, t, top]) => { const b = document.createElement('button'); b.type = 'button'; b.textContent = t; if (!top) b.className = 'sub'; b.onclick = () => { for (let d = node.closest('details'); d; d = d.parentElement?.closest('details')) d.open = true; node.scrollIntoView(); }; return b; })); }
  }
}
if (source) { describe(); matchMedia('(prefers-color-scheme: dark)').addEventListener('change', describe); }
document.addEventListener('click', (e) => { const f = e.target.closest?.('.film'); if (f) f.replaceWith(player(f.dataset.film)); });
document.addEventListener('error', (e) => { const t = e.target; if (t.localName === 'img' && t.closest('.copy')) t.replaceWith(lost(t)); }, true);
