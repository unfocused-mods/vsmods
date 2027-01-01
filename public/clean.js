// Two ways to show an author's HTML, full (as they laid it out) and clean (in the site's own type). Neither copies anything
// across: a new tree is built from a list of allowed elements, so scripts, forms and unknown attributes cannot get through.
const BLOCK = new Set('p div section article header footer main aside nav figure figcaption center address fieldset h1 h2 h3 h4 h5 h6 ul ol li dl dt dd table thead tbody tfoot tr td th caption pre blockquote hr details summary iframe video form'.split(' '));
const DROP = new Set('script style object embed applet input button select textarea svg math link meta base title head noscript template audio canvas frame frameset map area'.split(' '));
const INLINE = { strong: 'strong', b: 'strong', em: 'em', i: 'em', u: 'u', s: 's', strike: 's', del: 's', ins: 'u', code: 'code', kbd: 'code', tt: 'code', samp: 'code', sub: 'sub', sup: 'sup', mark: 'mark' };
const BLOCKS = [...BLOCK].join(',');
const make = (t, ...kids) => { const n = document.createElement(t); n.append(...kids); return n; };
const name = (n) => n.nodeType === 1 ? n.localName : '';

function safeUrl(u, only = /^https?:$/) {
  try { const x = new URL(String(u).trim(), 'https://mods.vintagestory.at/'); return only.test(x.protocol) ? x : null; } catch { return null; }
}
function youtube(u) {
  const x = safeUrl(u); if (!x) return null;
  const host = x.hostname.replace(/^(www|m)\./, '');
  const id = host === 'youtu.be' ? x.pathname.slice(1) : /^youtube(-nocookie)?\.com$/.test(host) ? x.searchParams.get('v') ?? x.pathname.match(/\/(?:embed|shorts|live)\/([\w-]+)/)?.[1] : null;
  return id && /^[\w-]{6,20}$/.test(id) ? id : null;
}
function film(id) {  // Nothing is asked of YouTube until somebody presses it: the picture comes by way of this site.
  const im = make('img'), b = make('button', im, make('span', 'Play video')); im.src = `/film/${id}.jpg`; im.alt = ''; im.loading = 'lazy'; im.onerror = () => im.remove(); b.type = 'button'; b.className = 'film'; b.dataset.film = id; return b;
}
function picture(src, alt = '') {
  const im = make('img'); im.src = src; im.alt = alt; im.loading = 'lazy'; im.decoding = 'async'; im.referrerPolicy = 'no-referrer'; return im;
}

function clean(html, { link = () => null, heads = true } = {}) {
  const src = new DOMParser().parseFromString(html || '', 'text/html').body;
  const out = make('div'); let pics = 0;

  // Size 0 hides text only if nothing inside sets a size again: many authors use it to close the gaps between pictures.
  const hidden = (n) => { const st = n.getAttribute?.('style') || ''; return /display:\s*none|visibility:\s*hidden|opacity:\s*0(?:\.0+)?\s*(?:;|$)/i.test(st) || !!n.hasAttribute?.('hidden') || (/font-size:\s*0(?:px|em|rem|pt|%)?\s*(?:;|$)/i.test(st) && !n.querySelector('[style*="font"]')); };
  const px = (n, k) => { const m = new RegExp(`(?:^|;)\\s*(?:max-)?${k}:\\s*([\\d.]+)px`, 'i').exec(n.getAttribute('style') || '') ?? /^\s*([\d.]+)(?:px)?\s*$/.exec(n.getAttribute(k) || ''); return m ? +m[1] : 0; };
  // A web address typed as plain text becomes a link.
  function words(s, to) {
    s = s.replace(/[\s\u00a0]+/g, ' '); let at = 0;
    if (!to.closest?.('a')) for (const m of s.matchAll(/https?:\/\/[^\s<>"')\]]+[^\s<>"')\].,;:!?]/g)) { const u = safeUrl(m[0]); if (!u) continue; to.append(s.slice(at, m.index)); to.append(anchor(u, m[0].replace(/^https?:\/\/(www\.)?/, '').replace(/\/$/, ''))); at = m.index + m[0].length; }
    to.append(s.slice(at));
  }
  function anchor(u, ...kids) {
    const ours = link(u), a = make('a', ...kids); a.href = ours ?? u.href;
    if (!ours) { a.target = '_blank'; a.rel = 'noopener noreferrer nofollow ugc'; a.title = u.hostname; }
    return a;
  }
  // Lines that begin with a typed hyphen or bullet are a list.
  function typed(run) {
    const rows = [[]]; for (const c of [...run.childNodes]) name(c) === 'br' ? rows.push([]) : rows.at(-1).push(c);
    const mark = /^\s*(?:[-–•·*►➤]|\*\*)\s+(?=\S)/, isItem = (r) => { const f = r.find((c) => c.nodeType !== 3 || c.data.trim()); return !!f && f.nodeType === 3 && (mark.test(f.data) || /^\s*[-–•*]\s*$/.test(f.data)); };
    if (rows.filter(isItem).length < 2) return [run];
    const got = []; let p = null, ul = null;
    for (const r of rows) {
      if (isItem(r)) { const f = r.find((c) => c.data?.trim()); f.data = f.data.replace(mark, '').replace(/^\s*[-–•*]\s*$/, ''); if (!ul) { ul = make('ul'); got.push(ul); p = null; } ul.append(make('li', ...r)); }
      else if (r.some((c) => c.nodeType === 1 || c.data.trim())) { ul = null; if (p) p.append(make('br'), ...r); else { p = make('p', ...r); got.push(p); } }
    }
    return got;
  }
  const isBlock = (n) => n.nodeType === 1 && !DROP.has(name(n)) && (BLOCK.has(name(n)) || !!n.querySelector(BLOCKS));
  const size = (n) => { const m = /font-size:\s*([\d.]+)(px|pt|em|rem|%)?/i.exec(n.getAttribute?.('style') || ''); if (!m) return 0; const v = +m[1]; return m[2] === 'pt' ? v * 1.33 : m[2] === 'em' || m[2] === 'rem' ? v * 15 : m[2] === '%' ? v * .15 : v; };

  function inline(n, to) {
    if (n.nodeType === 3) { words(n.data, to); return; }
    if (n.nodeType !== 1 || DROP.has(name(n)) || hidden(n)) return;
    const t = name(n), kids = (x) => { for (const c of n.childNodes) inline(c, x); return x; };
    if (t === 'br') { to.append(make('br')); return; }
    if (t === 'img') { const u = safeUrl(n.getAttribute('src'), /^https:$/) ?? safeUrl((n.getAttribute('src') || '').replace(/^http:/, 'https:'), /^https:$/); if (u) { const im = picture(u.href, (n.getAttribute('alt') || '').slice(0, 200)), w = px(n, 'width'), h = px(n, 'height'); if (w > 7) im.style.width = `${w}px`; else if (h > 7) im.style.height = `${h}px`; if ((w || h) && (w || h) < 90) im.className = 'icon'; to.append(im); pics++; } return; }
    if (t === 'a') {
      const u = safeUrl(n.getAttribute('href')), a = kids(make('a'));
      if (!u || !(a.textContent.trim() || a.querySelector('img'))) { to.append(...a.childNodes); return; }
      to.append(anchor(u, ...a.childNodes)); return;
    }
    const st = n.getAttribute('style') || '', tag = INLINE[t] ?? (/font-weight:\s*(bold|[6-9]00)/i.test(st) ? 'strong' : /line-through/i.test(st) ? 's' : /font-style:\s*italic/i.test(st) ? 'em' : null);
    if (tag && n.textContent.trim()) to.append(kids(make(tag))); else kids(to);
  }

  const solid = (n) => n.textContent.replace(/[\s\u00a0\u200b\ufeff]/g, '') !== '' || !!n.querySelector('img,button,video');
  function flush(run, to, big = 0) {
    while (run.firstChild && (name(run.firstChild) === 'br' || (run.firstChild.nodeType === 3 && !run.firstChild.data.trim()))) run.firstChild.remove();
    while (run.lastChild && (name(run.lastChild) === 'br' || (run.lastChild.nodeType === 3 && !run.lastChild.data.trim()))) run.lastChild.remove();
    if (!solid(run)) return;
    const text = run.textContent.trim();
    if (/^[-–—=_*~•·\s]{3,}$/.test(text) && !run.querySelector('img')) { to.append(make('hr')); return; }
    // A short line that is all bold, or set large, is a heading in all but name.
    const only = [...run.childNodes].filter((c) => c.nodeType === 1 || c.data.trim());
    const bold = only.length && only.every((c) => ['strong', 'u'].includes(name(c)) || (c.nodeType === 3 && /^[\s:.\-–]*$/.test(c.data)) || (name(c) === 'em' && c.querySelector('strong')));
    if (to === out && text.length > 1 && text.length < 70 && !run.querySelector('img,br,a') && !/[.!?,;]$/.test(text) && (bold || big >= 18)) { const h = make(big >= 23 ? 'h2' : 'h4'); h.textContent = text.replace(/\s*:$/, ''); to.append(h); return; }
    if (!text && run.querySelectorAll('img').length) run.className = 'pics';
    else if (only.length > 1 && only.every((c) => name(c) === 'a')) run.className = 'links';
    to.append(...typed(run));
  }

  function blocks(n, to, big = 0) {
    let run = make('p'), lastBr = false;
    const end = () => { flush(run, to, big); run = make('p'); lastBr = false; };
    for (const c of [...n.childNodes]) {
      if (isBlock(c)) { end(); block(c, to, big); continue; }
      if (name(c) === 'br') { if (lastBr) { run.lastChild?.remove(); end(); continue; } lastBr = true; run.append(make('br')); continue; }
      if (c.nodeType === 3 && !c.data.trim() && lastBr) continue;
      if (c.nodeType !== 8) lastBr = false;
      if (n.childNodes.length === 1) big = Math.max(big, size(c), size(c.firstElementChild ?? c));
      inline(c, run);
    }
    end();
  }

  function block(n, to, big) {
    if (hidden(n)) return;
    const t = name(n), into = (tag, kids = blocks) => { const x = make(tag); kids(n, x); return x; };
    const cls = n.getAttribute('class') || '';
    if (/\bspoiler\b/.test(cls)) {
      const head = n.querySelector('.spoiler-toggle'), inner = [...n.children].filter((c) => c !== head), body = inner.length === 1 && inner[0].matches('div.spoiler-text') ? inner[0] : n, d = make('details', make('summary', (head?.textContent || 'More').trim().slice(0, 300) || 'More'));
      if (body === n) head?.remove(); blocks(body, d); if (d.childNodes.length > 1) to.append(d); return;
    }
    if (/^h[1-6]$/.test(t)) {
      const text = n.textContent.replace(/\s+/g, ' ').trim();
      if (n.querySelector('img') || text.length > 110) blocks(n, to); else if (text) { const h = make(t); h.textContent = text.replace(/\s*:$/, ''); to.append(h); }
      return;
    }
    if (t === 'hr') { to.append(make('hr')); return; }
    if (t === 'iframe') { const id = youtube(n.getAttribute('src')); if (id) to.append(film(id)); return; }
    if (t === 'video') { const u = safeUrl(n.getAttribute('src') || n.querySelector('source')?.getAttribute('src'), /^https:$/); if (u) { const v = make('video'); v.src = u.href; v.controls = true; v.preload = 'none'; to.append(v); } return; }
    if (t === 'pre') { const p = make('pre'); p.textContent = n.textContent.replace(/\u00a0/g, ' ').trimEnd(); if (p.textContent.trim()) to.append(p); return; }
    if (t === 'blockquote') { const b = into('blockquote'); if (solid(b)) to.append(b); return; }
    if (t === 'details') {
      const s = [...n.children].find((c) => name(c) === 'summary'), d = make('details', make('summary', (s?.textContent || 'More').replace(/\s+/g, ' ').trim().slice(0, 300) || 'More')); s?.remove();
      blocks(n, d); to.append(d); return;
    }
    if (t === 'ul' || t === 'ol') {
      const l = make(t);
      for (const c of n.children) { if (name(c) === 'li') { const li = make('li'); blocks(c, li); if (li.childNodes.length === 1 && name(li.firstChild) === 'p') li.replaceChildren(...li.firstChild.childNodes); if (solid(li)) l.append(li); } else if (['ul', 'ol'].includes(name(c))) block(c, l.lastElementChild ?? l, 0); }
      if (l.childNodes.length) to.append(l); return;
    }
    if (t === 'table') {
      const rows = [...n.querySelectorAll('tr')].filter((r) => r.closest('table') === n), wide = Math.max(0, ...rows.map((r) => r.cells?.length ?? r.children.length));
      if (wide < 2) { for (const r of rows) for (const c of r.children) blocks(c, to); return; }  // one cell to a row is only there for its border
      const tb = make('table');
      for (const r of rows) {
        const tr = make('tr');
        for (const c of r.children) { const td = make(name(c) === 'th' ? 'th' : 'td'); for (const k of ['colspan', 'rowspan']) { const v = parseInt(c.getAttribute(k), 10); if (v > 1 && v < 30) td.setAttribute(k, v); } blocks(c, td); if (td.childNodes.length === 1 && name(td.firstChild) === 'p') td.replaceChildren(...td.firstChild.childNodes); tr.append(td); }
        if (solid(tr)) tb.append(tr);
      }
      if (tb.childNodes.length) { const w = make('div', tb); w.className = 'wide'; to.append(w); } return;
    }
    blocks(n, to, Math.max(big || 0, size(n)));
  }

  blocks(src, out);
  // Headings: whatever levels the author used become two.
  const hs = [...out.querySelectorAll('h1,h2,h3,h4,h5,h6')], top = Math.min(9, ...hs.map((h) => +h.localName[1]));
  hs.forEach((h) => { const x = make(+h.localName[1] === top ? 'h4' : 'h5'); x.textContent = h.textContent; h.replaceWith(x); });
  while (out.lastElementChild && name(out.lastElementChild) === 'hr') out.lastElementChild.remove();
  return { node: out, heads: heads ? contents(out) : [], pics };
}

// What a page is made of, for the list beside it: its headings, and the folding parts that are not inside another.
function contents(page) {
  const l = [...page.querySelectorAll('h1,h2,h3,h4,h5,h6,summary')].filter((x) => x.localName !== 'summary' || (!x.querySelector('h1,h2,h3,h4,h5,h6') && !x.parentElement.parentElement.closest('details'))).map((x) => [x, x.textContent.replace(/\s+/g, ' ').replace(/^[\p{Extended_Pictographic}\uFE0F\u200D\s]+/u, '').trim().slice(0, 90)]).filter((x) => x[1]);
  const top = Math.min(...l.filter(([x]) => x.localName !== 'summary').map(([x]) => +x.localName[1]), 9);
  return l.map(([x, w]) => [x, w, x.localName === 'summary' || (+x.localName[1] === top && (!x.closest('details') || !!x.closest('summary')))]);
}

// The author's page as they laid it out: their elements, colours, boxes, columns and spoilers. It is still a new tree.
// Only known elements are made, and each style is read as CSS and kept one property at a time. It lives in a shadow root
// whose edges clip, so nothing in it can restyle the site, cover it, or run.
const FULL = new Set('p div section article header footer main aside nav figure figcaption center address h1 h2 h3 h4 h5 h6 ul ol li dl dt dd table thead tbody tfoot tr td th caption colgroup col pre blockquote hr details summary a b strong i em u s strike del ins code kbd tt samp sub sup mark small big span font br wbr abbr cite q dfn var time ruby rt rp bdi bdo'.split(' '));
const GIVEN = new Set('align valign bgcolor border cellpadding cellspacing colspan rowspan span start reversed open title lang dir color size width height value'.split(' '));
const LOOK = /^(color|background(-.+)?|font(-.+)?|line-height|letter-spacing|word-.+|text-.+|white-space.*|(margin|padding|border|outline)(-.+)?|(min-|max-)?(width|height)|box-.+|display|flex(-.+)?|grid(-.+)?|(align|justify|place)-.+|order|(row-|column-)?gap|columns?(-.+)?|float|clear|vertical-align|overflow(-.+)?|object-.+|aspect-ratio|list-style(-.+)?|opacity|transform(-.+)?|rotate|scale|translate|filter|position|top|left|right|bottom|inset.*|z-index|cursor|table-layout|caption-side|tab-size|hyphens|direction|isolation|mix-blend-mode|visibility)$/;
const BASE = `:host{display:block;position:relative;contain:layout paint;isolation:isolate;font:16px/1.5 Archivo,Arial,sans-serif;font-stretch:97%;color:var(--k);overflow-wrap:break-word}
*{box-sizing:border-box}img,video,iframe,[width],[style*="width"]{max-width:100%}p{margin:0 0 .8em}h1,h2,h3,h4,h5,h6{line-height:1.2;margin:1.1em 0 .4em}h1{font-size:1.9em}h2{font-size:1.5em}h3{font-size:1.25em}h4,h5,h6{font-size:1.05em}
:host>*:first-child,.page>*:first-child{margin-top:0}ul,ol{margin:0 0 .9em;padding-left:1.6em}li{margin:.15em 0}a{color:inherit;text-underline-offset:2px}a:hover{text-decoration-thickness:2px}
img{height:auto;vertical-align:middle;object-fit:contain}hr{border:0;border-top:1px solid var(--rule);margin:1.2em 0}figure{margin:0 0 1em}figcaption{font-size:.9em}
.wide{overflow-x:auto;margin:0 0 1em}table{border-collapse:collapse}.wide>table{max-width:none}td,th{padding:6px 10px;vertical-align:top}table[border]:not([border="0"]) :is(td,th){border:1px solid var(--rule)}
blockquote{margin:0 0 .9em;padding:.2em 0 .2em 1em;border-left:3px solid var(--rule)}pre{font:13.5px/1.45 Consolas,monospace;background:var(--tile);color:var(--k);padding:10px 12px;overflow:auto;max-height:480px;margin:0 0 1em}code,kbd,samp,tt{font-family:Consolas,monospace;font-size:.92em}
details:not([style]){border:1px solid var(--rule);padding:0 12px;margin:0 0 .7em}summary{cursor:pointer;font-weight:700}summary:not([style]){padding:9px 0}details[open]:not([style]){padding-bottom:8px}:focus-visible{outline:3px solid var(--k);outline-offset:1px}
.film{display:block;position:relative;width:100%;max-width:860px;aspect-ratio:16/9;background:#000;border:0;padding:0;overflow:hidden;cursor:pointer;margin:0 auto 1em}.film img{position:absolute;inset:0;width:100%;height:100%;max-width:none;object-fit:cover}.film span{position:absolute;left:50%;top:50%;transform:translate(-50%,-50%);display:flex;align-items:center;gap:10px;background:#111;color:#fff;font:700 17px/1 Archivo,Arial,sans-serif;font-stretch:88%;padding:14px 18px;white-space:nowrap}.film span::before{content:'';border:8px solid transparent;border-left:14px solid;border-right:0}.film:is(:hover,:focus-visible) span{background:#ffe100;color:#111}iframe{display:block;width:100%;max-width:860px;aspect-ratio:16/9;border:0;margin:0 auto 1em}video{width:100%}.lost{display:inline-block;border:1px dashed var(--soft);color:var(--soft);background:var(--bg);font-size:14px;padding:3px 8px}`;

let made;
function sheet() { if (!made) { made = new CSSStyleSheet(); made.replaceSync(BASE); } return made; }
function look(n) {
  const st = n.style, out = []; if (!st) return '';
  for (const k of st) {
    if (!LOOK.test(k)) continue; let v = st.getPropertyValue(k); if (!v || /expression|javascript/i.test(v)) continue;
    if (k === 'position' && /fixed|sticky/.test(v)) continue;
    if (/url\(|image-set|src\(/i.test(v) && !(k === 'background-image' && [...v.matchAll(/url\(\s*["']?([^"')]*)/gi)].every((m) => safeUrl(m[1], /^https:$/)) && !/image-set|src\(/i.test(v))) continue;
    out.push(`${k}:${v}${st.getPropertyPriority(k) ? ' !important' : ''}`);
  }
  return out.join(';');
}
function full(html, { link = () => null, act = () => {} } = {}) {
  const src = new DOMParser().parseFromString(html || '', 'text/html').body, host = make('div'), root = host.attachShadow({ mode: 'open' }), page = make('div'); let pics = 0;
  root.adoptedStyleSheets = [sheet()];
  page.className = 'page'; host.className = 'own'; root.append(page);
  const to = (n, x) => { for (const c of n.childNodes) put(c, x); return x; };
  const dress = (n, x) => { const s = look(n); if (s) x.setAttribute('style', s); return x; };
  function put(n, into) {
    if (n.nodeType === 3) { into.append(n.data); return; } if (n.nodeType !== 1) return;
    const t = name(n); if (DROP.has(t) || n.hasAttribute('hidden')) return;
    if (t === 'iframe') { const id = youtube(n.getAttribute('src')); if (id) into.append(film(id)); return; }
    if (t === 'video') { const u = safeUrl(n.getAttribute('src') || n.querySelector('source')?.getAttribute('src'), /^https:$/); if (u) { const v = make('video'); v.src = u.href; v.controls = true; v.preload = 'none'; into.append(v); } return; }
    if (t === 'img') {
      const u = safeUrl((n.getAttribute('src') || '').replace(/^http:/, 'https:'), /^https:$/); if (!u) return;
      const im = dress(n, picture(u.href, (n.getAttribute('alt') || '').slice(0, 200))); for (const k of ['width', 'height']) { const v = n.getAttribute(k); if (/^\d+%?$/.test(v || '')) im.setAttribute(k, v); } into.append(im); pics++; return;
    }
    if (/(^|\s)spoiler(\s|$)/.test(n.getAttribute('class') || '')) {  // the Mod DB's own folding box
      const head = n.querySelector('.spoiler-toggle'), d = dress(n, make('details')), s = head ? to(head, dress(head, make('summary'))) : make('summary', 'More'); if (!s.textContent.trim() && !s.querySelector('img')) s.textContent = 'More';
      head?.remove(); d.append(s); to(n, d); into.append(d); return;
    }
    if (!FULL.has(t)) { to(n, into); return; }
    const x = dress(n, make(t)); for (const a of n.attributes) if (GIVEN.has(a.name) && a.value.length < 200) x.setAttribute(a.name, a.value); if (n.id) x.dataset.id = n.id.slice(0, 80);
    if (t === 'a') {
      const raw = (n.getAttribute('href') || '').trim(), u = raw.startsWith('#') ? null : safeUrl(raw);
      if (raw.length > 1 && raw[0] === '#') x.dataset.to = raw.slice(1), x.href = '#', x.removeAttribute('target'); else if (u) { const ours = link(u); x.href = ours ?? u.href; if (!ours) { x.target = '_blank'; x.rel = 'noopener noreferrer nofollow ugc'; if (!x.title) x.title = u.hostname; } }
    }
    to(n, x);
    if (t === 'table') { const w = make('div', x); w.className = 'wide'; into.append(w); } else into.append(x);
  }
  to(src, page);
  root.addEventListener('click', (e) => {
    const f = e.target.closest('[data-film]'), a = e.target.closest('a[data-to]');
    if (f) f.replaceWith(player(f.dataset.film)); else if (a) { e.preventDefault(); const k = CSS.escape(a.dataset.to), to = root.querySelector(`[data-id="${k}"]`); for (let d = to?.closest('details'); d; d = d.parentElement?.closest('details')) d.open = true; to?.scrollIntoView(); }
    act(e);
  });
  root.addEventListener('error', (e) => { if (e.target.localName === 'img') e.target.replaceWith(lost(e.target)); }, true);
  return { node: host, heads: contents(page), pics };
}
// Authors choose colours for a white page. Text that cannot be read on what is really behind it goes to black or white:
// text they coloured for some other page, and text they did not colour on a box that they did.
function readable(host) {
  const rgb = (c) => (c.match(/[\d.]+/g) ?? [0, 0, 0, 0]).map(Number), lum = ([r, g, b]) => [r, g, b].map((v) => (v /= 255) <= .03928 ? v / 12.92 : ((v + .055) / 1.055) ** 2.4).reduce((s, v, i) => s + v * [.2126, .7152, .0722][i], 0);
  const paper = rgb(getComputedStyle(document.documentElement).backgroundColor), dark = lum(paper) < .2, least = dark ? 3 : 1.7; let n = 0;
  // What is behind an element: every see-through layer down to the first solid one. A picture or a gradient counts as light, as its author saw it.
  const behind = (x) => { const over = []; let base = paper; for (let p = x; p && p !== host; p = p.parentElement) { const s = getComputedStyle(p); if (s.backgroundImage !== 'none') { const c = rgb(s.backgroundImage.match(/rgba?\([^)]*\)/)?.[0] ?? 'rgb(255,255,255)'); if ((c[3] ?? 1) > .5) { base = c; break; } } const c = rgb(s.backgroundColor), a = c[3] ?? 1; if (a > .98) { base = c; break; } if (a > 0) over.push([c, a]); } return over.reduceRight((b, [c, a]) => b.map((v, i) => (i < 3 ? c[i] * a + v * (1 - a) : 1)), base); };
  for (const x of host.shadowRoot.querySelectorAll('[style*="color"],[style*="background"],[bgcolor],font[color]')) {
    if (!x.textContent.trim()) continue; const s = getComputedStyle(x), own = x.style.color || x.getAttribute('color'), boxed = s.backgroundImage !== 'none' || (rgb(s.backgroundColor)[3] ?? 1) > .1; if (!own && !(dark && boxed)) continue;
    const A = lum(rgb(s.color)), B = lum(behind(x)); if ((Math.max(A, B) + .05) / (Math.min(A, B) + .05) < least) { x.style.color = B > .18 ? '#111' : '#fff'; n++; }
  }
  return n;
}
function lost(im) { const s = make('span', `Image missing${im.alt ? `: ${im.alt}` : ` (${new URL(im.src).hostname})`}`); s.className = 'lost'; return s; }
function player(id) { const f = make('iframe'); f.className = 'tube'; f.src = `https://www.youtube-nocookie.com/embed/${id}?autoplay=1`; f.title = 'YouTube video'; f.allow = 'autoplay; fullscreen; encrypted-media; picture-in-picture'; f.allowFullscreen = true; f.referrerPolicy = 'strict-origin-when-cross-origin'; return f; }
export { clean, contents, film, full, lost, picture, player, readable, safeUrl, youtube };
