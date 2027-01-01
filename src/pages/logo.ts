// The logo, drawn pixel by pixel. tools/logo.ts makes the icon files from the same drawing.
/** The gear, 26 by 26: a square body, two teeth on each side and a square hole. Each entry is x, y, width, height. */
const BODY = [[3, 3, 20, 20], [7, 0, 4, 26], [15, 0, 4, 26], [0, 7, 26, 4], [0, 15, 26, 4]], HOLE = [[10, 10, 6, 6]];
/** The same gear, 14 by 14, for an icon of 16 by 16, where half a pixel cannot be drawn. */
const SMALL = [[2, 2, 10, 10], [4, 1, 2, 12], [8, 1, 2, 12], [1, 4, 12, 2], [1, 8, 12, 2]], SMALL_HOLE = [[5, 5, 4, 4]];
/** The letters, each standing on the last row: 10 rows high, the t 12 and the d 13. */
const LETTERS: Record<string, string> = {
  v: `
###...###
###...###
###...###
###...###
###...###
###...###
.###.###.
.#######.
..#####..
...###...`,
  e: `
.#######.
#########
###...###
###...###
#########
#########
###......
###......
#########
.########`,
  t: `
.###...
.###...
#######
#######
.###...
.###...
.###...
.###...
.###...
.###...
.######
..#####`,
  s: `
.#######
########
###.....
###.....
#######.
.#######
.....###
.....###
########
#######.`,
  m: `
############.
#############
###..###..###
###..###..###
###..###..###
###..###..###
###..###..###
###..###..###
###..###..###
###..###..###`,
  o: `
.#######.
#########
###...###
###...###
###...###
###...###
###...###
###...###
#########
.#######.`,
  d: `
......###
......###
......###
.########
#########
###...###
###...###
###...###
###...###
###...###
###...###
#########
.########`,
};
type Pixels = Set<string>;
const fill = (l: number[][], dx = 0, dy = 0): Pixels => new Set(l.flatMap(([x, y, w, h]) => Array.from({ length: w! * h! }, (_, i) => `${x! + dx + (i % w!)},${y! + dy + Math.floor(i / w!)}`)));
/** The outline of some pixels, as an SVG path: every side that has a pixel on one side only, joined up into loops. */
export function outline(p: Pixels): string {
  const next = new Map<string, [number, number][]>(), side = (x: number, y: number, dx: number, dy: number) => { const k = `${x},${y}`; next.set(k, [...(next.get(k) ?? []), [dx, dy]]); };
  for (const k of p) {
    const [x, y] = k.split(',').map(Number) as [number, number], has = (dx: number, dy: number) => p.has(`${x + dx},${y + dy}`);
    if (!has(0, -1)) side(x, y, 1, 0); if (!has(1, 0)) side(x + 1, y, 0, 1); if (!has(0, 1)) side(x + 1, y + 1, -1, 0); if (!has(-1, 0)) side(x, y + 1, 0, -1);
  }
  let d = '';
  for (const start of [...next.keys()].sort((a, b) => { const [ax, ay] = a.split(',').map(Number) as [number, number], [bx, by] = b.split(',').map(Number) as [number, number]; return ay - by || ax - bx; })) while (next.get(start)?.length) {
    let [x, y] = start.split(',').map(Number) as [number, number], run = 0, was: [number, number] | undefined; d += `M${x} ${y}`;
    const say = () => { if (was) d += was[0] ? `h${was[0] * run}` : `v${was[1] * run}`; };
    do {
      const l = next.get(`${x},${y}`)!, turn = was && l.length > 1 ? l.findIndex(([dx, dy]) => dx === -was![1] && dy === was![0]) : 0, [step] = l.splice(Math.max(0, turn), 1) as [[number, number]];
      if (was && was[0] === step[0] && was[1] === step[1]) run++; else { say(); was = step; run = 1; }
      x += step[0]; y += step[1];
    } while (`${x},${y}` !== start);
    d += 'z';
  }
  return d;
}
const gear = (body: number[][], hole: number[][], dx = 0, dy = 0): Pixels => { const out = fill(hole, dx, dy); return new Set([...fill(body, dx, dy)].filter((k) => !out.has(k))); };
/** An arrow up out of a tray, a person and a bell: 18 by 18, for the buttons at the other end of the header. Their lines are 2 thick, like the strokes of the text. */
const ARROW = `
........##........
.......####.......
......######......
.....########.....
....###.##.###....
...###..##..###...
...##...##...##...
........##........
........##........
........##........
........##........
........##........
##......##......##
##..............##
##..............##
##..............##
##################
##################`, PERSON = `
.....########.....
....##########....
....##......##....
....##......##....
....##......##....
....##......##....
....##......##....
....##########....
.....########.....
..................
..................
.################.
##################
##..............##
##..............##
##..............##
##..............##
##..............##`, BELL_DRAWN = `
........##........
......######......
.....########.....
....###....###....
....##......##....
....##......##....
....##......##....
....##......##....
....##......##....
....##......##....
...###......###...
..###........###..
.###..........###.
##################
##################
..................
.......####.......
.......####.......`;
/** A drawing whose last row ends so far down. Each of its pixels is so many wide and high. */
const drawn = (drawing: string, down: number, each: number, x = 0): Pixels => { const g = drawing.trim().split('\n'); return fill(g.flatMap((r, y) => [...r].flatMap((m, i) => (m === '#' ? [[x + each * i, down + each * (y - g.length), each, each]] : [])))); };
const wide = (c: string): number => 2 * LETTERS[c]!.trim().split('\n')[0]!.length;
const write = (text: string, from = 0): { ink: Pixels; to: number } => { const ink: Pixels = new Set(); let x = from; for (const c of text) { for (const k of drawn(LETTERS[c]!, 26, 2, x)) ink.add(k); x += wide(c) + 4; } return { ink, to: x - 4 }; };
const word = write('vsmods'), test = write('test', word.to + 4);
const svg = (w: number, h: number, ink: Pixels, colour: string, more = '', under = ''): string => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${w} ${h}" shape-rendering="crispEdges"${more}>${under}<path fill="${colour}" d="${outline(ink)}"/></svg>`;
const YELLOW = '#ffe100', INK = '#111', PALE = '#ededed';
const inPage = (w: number, h: number, ink: Pixels): string => svg(w, h, ink, 'currentColor', ` width="${w}" height="${h}" aria-hidden="true"`);
/** What the header is made of, in the colour of the text around it. At their own size, 1 unit is 1 pixel. */
export const GEAR = inPage(26, 26, gear(BODY, HOLE)), WORD = inPage(word.to, 26, word.ink), UPLOAD = inPage(18, 18, drawn(ARROW, 18, 1)), PERSON_ICON = inPage(18, 18, drawn(PERSON, 18, 1)), BELL = inPage(18, 18, drawn(BELL_DRAWN, 18, 1)),
  /** Crossed out, with a gap beside the line. */
  BELL_OFF = inPage(18, 18, new Set([...[...drawn(BELL_DRAWN, 18, 1)].filter((k) => { const [x, y] = k.split(',').map(Number) as [number, number]; return x - y < -1 || x - y > 3; }), ...Array.from({ length: 18 }, (_, i) => [`${i},${i}`, `${Math.min(i + 1, 17)},${i}`]).flat()]));
/** The word on the test site. */
export const TEST_WORD = inPage(test.to, 26, word.ink).replace('</svg>', `<path fill="var(--y)" d="${outline(test.ink)}"/></svg>`);
const icon = gear(BODY, HOLE, 3, 3), small = gear(SMALL, SMALL_HOLE, 1, 1);
/** Whether the icon has ink here, for 16 or 32 pixels. The rest is yellow. */
export const iconInk = (size: 16 | 32, x: number, y: number): boolean => (size === 16 ? small : icon).has(`${x},${y}`);
export const files = (): Record<string, string> => ({
  'icon.svg': svg(32, 32, icon, INK, '', `<path fill="${YELLOW}" d="M0 0h32v32H0z"/>`),
  ...Object.fromEntries([['', INK], ['-dark', PALE]].flatMap(([k, ink]) => [
    [`brand/gear${k}.svg`, svg(26, 26, gear(BODY, HOLE), ink!)], [`brand/wordmark${k}.svg`, svg(word.to, 26, word.ink, ink!)],
  ])),
});
