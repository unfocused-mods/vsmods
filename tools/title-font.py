"""Makes public/fonts/title.woff2, the typeface of the titles: Jersey 10 with a t, r and f of our own.

pip install fonttools brotli
python tools/title-font.py Jersey10-Regular.ttf
The file is https://github.com/google/fonts/blob/main/ofl/jersey10/Jersey10-Regular.ttf, version 1.001.
Its licence, public/fonts/OFL-title.txt, covers the result too.
"""
import hashlib
import sys
import unicodedata
from pathlib import Path

from fontTools.pens.recordingPen import DecomposingRecordingPen
from fontTools.pens.ttGlyphPen import TTGlyphPen
from fontTools.ttLib import TTFont

PIXEL = 75  # font units
SHA256 = 'db9cbd091617048a145d249daa2b815fe7083be6ab66ac26626e21a4e01c3e82'
# The last row stands on the line. Small letters are 8 rows high; the bars of t and f are level with their tops.
LETTERS = {
    't': ['.##..', '.##..', '#####', '#####', '.##..', '.##..', '.##..', '.##..', '.####', '..###'],
    'r': ['##.##', '#####', '###..', '##...', '##...', '##...', '##...', '##...'],
    'f': ['..###', '.####', '.##..', '#####', '#####', '.##..', '.##..', '.##..', '.##..', '.##..', '.##..'],
}


def pixels(rows):
    return {(x, len(rows) - 1 - y) for y, row in enumerate(rows) for x, mark in enumerate(row) if mark == '#'}


def read(font, name):
    """The pixels of a letter as it is in the font."""
    pen, shapes = DecomposingRecordingPen(font.getGlyphSet()), []
    font.getGlyphSet()[name].draw(pen)
    for op, points in pen.value:
        if op == 'moveTo':
            shapes.append([points[0]])
        elif op == 'lineTo':
            shapes[-1].append(points[0])
        elif op != 'closePath':
            raise SystemExit(f'{name} has curves')

    def inside(x, y):
        n = 0
        for shape in shapes:
            for (x0, y0), (x1, y1) in zip(shape, shape[1:] + shape[:1]):
                if (y0 <= y) != (y1 <= y) and x0 + (y - y0) / (y1 - y0) * (x1 - x0) > x:
                    n += 1 if y1 > y0 else -1
        return n

    return {(x, y) for x in range(-4, 24) for y in range(-8, 20) if inside((x + .5) * PIXEL, (y + .5) * PIXEL)}


def outline(ink):
    """The edge of the pixels, clockwise, with the ink on the right."""
    ways = {}
    for x, y in ink:
        for dx, dy, start, step in ((0, 1, (x, y + 1), (1, 0)), (1, 0, (x + 1, y + 1), (0, -1)), (0, -1, (x + 1, y), (-1, 0)), (-1, 0, (x, y), (0, 1))):
            if (x + dx, y + dy) not in ink:
                ways.setdefault(start, []).append(step)
    pen = TTGlyphPen(None)
    for start in sorted(ways):
        while ways[start]:
            at, before, corners = start, None, []
            while True:
                left = ways[at]
                step = next((s for s in left if before and s == (before[1], -before[0])), left[0])
                left.remove(step)
                if step != before:
                    corners.append(at)
                before, at = step, (at[0] + step[0], at[1] + step[1])
                if at == start:
                    break
            for i, (x, y) in enumerate(corners):
                (pen.lineTo if i else pen.moveTo)((x * PIXEL, y * PIXEL))
            pen.closePath()
    return pen.glyph()


source = Path(sys.argv[1])
if hashlib.sha256(source.read_bytes()).hexdigest() != SHA256:
    raise SystemExit(f'{source} is not version 1.001 of Jersey 10')
font = TTFont(source)
glyphs, names = font['glyf'], font.getBestCmap()
old = {c: read(font, names[ord(c)]) for c in LETTERS}
changed = []
for code, name in names.items():
    base = unicodedata.normalize('NFD', chr(code))[0]
    if base not in LETTERS:
        continue
    new = pixels(LETTERS[base])
    ink = new | {(x - (base == 'r'), y) for x, y in read(font, name) - old[base]}  # an accent stays, over the narrower r one to the left
    changed.append((name, ink))
for name, ink in changed:
    glyphs[name] = outline(ink)
    glyphs[name].recalcBounds(glyphs)
    font['hmtx'][name] = ((max(x for x, _ in ink) + 2) * PIXEL, min(x for x, _ in ink) * PIXEL)
# The hints would push pixels that already are where they belong.
for table in ('fpgm', 'prep', 'cvt ', 'gasp'):
    if table in font:
        del font[table]
for name in glyphs.keys():
    if hasattr(glyphs[name], 'program'):
        glyphs[name].removeHinting()
for record in font['name'].names:
    text = record.toUnicode()
    if record.nameID in (1, 3, 4, 6, 16):
        record.string = text.replace('Jersey10', 'vsmodsTitle').replace('Jersey 10', 'vsmods Title')
font['name'].setName('Jersey 10, version 1.001, with the letters t, r and f changed for vsmods.', 10, 3, 1, 0x409)
font.flavor = 'woff2'
font.save(Path(__file__).parent.parent / 'public' / 'fonts' / 'title.woff2')
print(len(changed), 'letters changed:', ' '.join(name for name, _ in changed))
