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
  return html.replace(/<(script|style|template)\b[\s\S]*?<\/\1\s*>/gi, ' ').replace(/<!--[\s\S]*?-->/g, ' ').replace(/<br\s*\/?>|<\/(p|div|li|h\d|tr|summary|blockquote|pre)>/gi, '\n').replace(/<[^>]*>/g, ' ')
    .replace(/&(#x[\da-f]+|#\d+|\w+);/gi, (all, e: string) => (e[0] === '#' ? safeChar(e[1]!.toLowerCase() === 'x' ? parseInt(e.slice(2), 16) : Number(e.slice(1))) : NAMED[e.toLowerCase()] ?? all))
    .replace(/[^\S\n]+/g, ' ').replace(/ ?\n[\s]*/g, '\n').trim();
}
const safeChar = (n: number) => (n > 0 && n <= 0x10ffff && !(n >= 0xd800 && n < 0xe000) ? String.fromCodePoint(n) : '');
