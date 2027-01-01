import { Marked, type Tokens } from 'marked';

const escape = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const webUrl = (href: string): string | null => { if (!URL.canParse(href)) return null; const u = new URL(href); return /^https?:$/.test(u.protocol) ? u.href : null; };

// Comments and changelogs: no HTML of the writer's own, links only to the web, pictures as links.
const strict = new Marked({ gfm: true, breaks: true, renderer: {
  html: ({ text }: Tokens.HTML | Tokens.Tag) => escape(text),
  link({ href, tokens }: Tokens.Link) { const u = webUrl(href), inner = this.parser.parseInline(tokens); return u ? `<a href="${escape(u)}" target="_blank" rel="noopener noreferrer nofollow ugc">${inner}</a>` : inner; },
  image({ href, text }: Tokens.Image) { const u = webUrl(href); return u ? `<a href="${escape(u)}" target="_blank" rel="noopener noreferrer nofollow ugc">${escape(text || u)}</a>` : escape(text); },
  heading({ tokens }: Tokens.Heading) { return `<h4>${this.parser.parseInline(tokens)}</h4>`; },
} });
export const safeMarkdown = (text: string): string => strict.parse(text, { async: false });

// A description may hold HTML. It is never put into a page as it is: public/clean.js rebuilds it from a list of what is allowed.
const loose = new Marked({ gfm: true });
export const descriptionHtml = (body: string, format: string): string => (format === 'markdown' ? loose.parse(body, { async: false }) : body);

const NAMED: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };
/** The words alone, for search and for a reader with no scripts. */
export function plainText(html: string): string {
  const text = html.replace(/<(script|style|template)\b[\s\S]*?<\/\1\s*>/gi, ' ').replace(/<!--[\s\S]*?-->/g, ' ').replace(/<br\s*\/?>|<\/(p|div|li|h\d|tr|summary|blockquote|pre)>/gi, '\n').replace(/<[^>]*>/g, ' ');
  return entities(text).replace(/[^\S\n]+/g, ' ').replace(/ ?\n[\s]*/g, '\n').trim();
}
const entities = (t: string): string => t.replace(/&(#x[\da-f]+|#\d+|\w+);/gi, (all, e: string) => (e[0] === '#' ? safeChar(e[1]!.toLowerCase() === 'x' ? parseInt(e.slice(2), 16) : Number(e.slice(1))) : NAMED[e.toLowerCase()] ?? all));

// ---- HTML that somebody wrote elsewhere, as Markdown. What is shown of it goes through safeMarkdown like everything else, so nothing here has to be safe, only readable.
type Node = string | { tag: string; href: string; kids: Node[] };
const VOID = new Set(['br', 'hr', 'img', 'input', 'col', 'wbr', 'source', 'embed']), DEEPEST = 60;
function tree(html: string): Node[] {
  const top: Node[] = [], open: { tag: string; kids: Node[] }[] = [{ tag: '', kids: top }];
  // One pass: taking scripts out first could leave pieces that make a new one.
  for (const [all, hidden, end, name, more] of html.matchAll(/(<(?:script\b[\s\S]*?(?:<\/script\s*>|$)|style\b[\s\S]*?(?:<\/style\s*>|$)|template\b[\s\S]*?(?:<\/template\s*>|$)|!--[\s\S]*?(?:-->|$)))|<(\/?)([a-z][a-z\d]*)((?:"[^"]*"|'[^']*'|[^'"<>])*)>|[^<]+|</gi)) {
    if (hidden) continue;
    const into = open.at(-1)!.kids, tag = name?.toLowerCase();
    if (!tag) into.push(entities(all));
    else if (end) { const at = open.findLastIndex((x) => x.tag === tag); if (at > 0) open.length = at; }
    else { const node = { tag, href: entities(/\b(?:href|src)\s*=\s*(?:"([^"]*)"|'([^']*)')/i.exec(more!)?.slice(1).find((x) => x !== undefined) ?? ''), kids: [] as Node[] }; into.push(node); if (!VOID.has(tag) && open.length < DEEPEST) open.push(node); }
  }
  return top;
}
const words = (t: string): string => t.replace(/\s+/g, ' ').replace(/[\\`*_[\]<>~|]/g, '\\$&').replace(/^(\s*)([#+-]+)(?=\s)/, '$1\\$2').replace(/^(\s*\d+)([.)])(?=\s)/, '$1\\$2');
const around = (t: string, mark: string): string => { const [, a, x, b] = /^(\s*)([\s\S]*?)(\s*)$/.exec(t)!; return x && !x.includes('\n\n') ? `${a}${mark}${x}${mark}${b}` : t; };
const bare = (n: Node): string => (typeof n === 'string' ? n : n.tag === 'br' ? '\n' : n.kids.map(bare).join(''));
function write(n: Node): string {
  if (typeof n === 'string') return words(n);
  const kids = () => n.kids.map(write).join(''), block = (t: string) => (t.trim() ? `\n\n${t.trim()}\n\n` : ''), web = webUrl(n.href);
  switch (n.tag) {
    case 'br': return '\n';
    case 'hr': return '\n\n---\n\n';
    case 'b': case 'strong': return around(kids(), '**');
    case 'i': case 'em': return around(kids(), '*');
    case 's': case 'del': case 'strike': return around(kids(), '~~');
    case 'code': { const t = bare(n).trim(); return t.includes('\n') ? block(fence(t)) : t && `\`${t.replaceAll('`', "'")}\``; }
    case 'pre': return block(fence(bare(n).replace(/^\n|\s+$/g, '')));
    case 'a': { const t = kids().trim(); return web ? `[${t || words(web)}](<${web}>)` : t; }
    case 'img': return web ? `[Image](<${web}>)` : '';
    case 'ul': case 'ol': { let i = 0; return block(n.kids.filter((k) => typeof k !== 'string' || k.trim()).map((k) => `${n.tag === 'ol' ? `${++i}.` : '-'} ${write(k).trim().replace(/\n+/g, '\n   ')}`).join('\n')); }
    case 'blockquote': return block(kids().trim().replace(/^/gm, '> '));
    case 'h1': case 'h2': case 'h3': case 'h4': case 'h5': case 'h6': return block(`#### ${kids().trim().replace(/\s+/g, ' ')}`);
    case 'td': case 'th': return `${kids().trim()}  `;
    case 'p': case 'div': case 'table': case 'details': case 'summary': case 'section': return block(kids());
    case 'tr': return `${kids().trim()}\n`;
    default: return kids();
  }
}
const fence = (t: string): string => { const f = '`'.repeat(Math.max(3, ...[...t.matchAll(/`+/g)].map((m) => m[0].length + 1))); return t && `${f}\n${t}\n${f}`; };
export const toMarkdown = (html: string): string => write({ tag: '', href: '', kids: tree(html) }).replace(/[^\S\n]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();

const safeChar = (n: number) => (n > 0 && n <= 0x10ffff && !(n >= 0xd800 && n < 0xe000) ? String.fromCodePoint(n) : '');
