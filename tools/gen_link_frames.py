"""Generate the Link card frame WebPs for every Link Arrow combination.

Writes one 421x614 quality-100 lossy WebP per arrow pattern into
    assets/frames/link frames/link-<rating>/Card-link-<codes>.webp
or, with --lossless, one 813x1185 lossless WebP per pattern into
    assets/lossless frames/link frames/link-<rating>/Card-link-<codes>.webp
where <codes> lists the lit arrows in the fixed order TL, T, TR, L, R, BL, B, BR
joined by "-" (e.g. link-3/Card-link-TL-T-BR.webp). 255 files per set. Each
mode writes only its own set; -o sends either one to another folder.

Source: the designer's Link SVG with all 8 arrows lit (Card.svg, 813x1185,
layers named "Top Left Arrow" ... "Bottom Right Arrow", "ATK_3" and
"Link Rating_4"). For each pattern the unlit arrow layers are removed, the ATK
value ("ATK_3") is removed, and the Link Rating digit ("Link Rating_4") is
redrawn from assets/fonts/Link-Scale-*.otf as vector outlines, stretched 125%
horizontally and placed exactly like the designer's own digits.

Setup (separate from the app's requirements.txt):
    python3 -m venv .venv-tools
    .venv-tools/bin/pip install -r tools/requirements-frames.txt

Usage:
    .venv-tools/bin/python tools/gen_link_frames.py path/to/Card.svg            # all ratings
    .venv-tools/bin/python tools/gen_link_frames.py path/to/Card.svg -r 3 -r 4  # some ratings
    .venv-tools/bin/python tools/gen_link_frames.py path/to/Card.svg --lossless # lossless set
"""
import argparse
import glob
import io
import itertools
import os
import re

import resvg_py
from fontTools.pens.boundsPen import BoundsPen
from fontTools.pens.svgPathPen import SVGPathPen
from fontTools.pens.transformPen import TransformPen
from fontTools.ttLib import TTFont
from PIL import Image

REPO = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
DEFAULT_OUT = os.path.join(REPO, 'assets', 'frames', 'link frames')
DEFAULT_LOSSLESS_OUT = os.path.join(REPO, 'assets', 'lossless frames', 'link frames')
FONT_GLOB = os.path.join(REPO, 'assets', 'fonts', 'Link-Scale-*.otf')

OUT_SIZE = (421, 614)   # same as the other frames in assets/frames
SRC_SIZE = (813, 1185)

# Fixed order used in file names, with the SVG layer id for each arrow.
ARROWS = [
    ('TL', 'Top Left Arrow'), ('T', 'Top Center Arrow'), ('TR', 'Top Right Arrow'),
    ('L', 'Middle Left Arrow'), ('R', 'Middle Right Arrow'),
    ('BL', 'Bottom Left Arrow'), ('B', 'Bottom Center Arrow'), ('BR', 'Bottom Right Arrow'),
]

# Digit geometry measured from the designer's own Link SVGs.
DIGIT_TOP, DIGIT_BOTTOM = 1084.58, 1105.6
X_STRETCH = 1.25  # designer's digits are the font at 125% width
DIGIT_LEFT = {1: 725.95, 2: 722.33, 3: 722.17, 4: 722.61,
              5: 722.31, 6: 722.33, 7: 722.39, 8: 721.97}


class DigitDrawer:
    def __init__(self, font_path):
        font = TTFont(font_path)
        self.gs = font.getGlyphSet()
        self.cmap = font.getBestCmap()
        b8 = self.bounds('8')
        self.scale = (DIGIT_BOTTOM - DIGIT_TOP) / (b8[3] - b8[1])
        self.scale_x = self.scale * X_STRETCH
        self.baseline = DIGIT_BOTTOM + b8[1] * self.scale  # font y-up -> svg y-down

    def bounds(self, ch):
        bp = BoundsPen(self.gs)
        self.gs[self.cmap[ord(ch)]].draw(bp)
        return bp.bounds

    def path(self, n):
        ox = DIGIT_LEFT[n] - self.bounds(str(n))[0] * self.scale_x
        pen = SVGPathPen(self.gs)
        self.gs[self.cmap[ord(str(n))]].draw(
            TransformPen(pen, (self.scale_x, 0, 0, -self.scale, ox, self.baseline)))
        return '<path id="Link Rating_4" d="%s" fill="black"/>' % pen.getCommands()


def build_svg(base, lit, rating, digits):
    svg = base
    for code, layer in ARROWS:
        if code not in lit:
            svg, n = re.subn(r'<rect id="%s"[^>]*/>' % re.escape(layer), '', svg)
            assert n == 1, 'expected one %r layer, found %d' % (layer, n)
    svg, n = re.subn(r'<path id="ATK_3"[^>]*/>', '', svg)
    assert n == 1, 'expected one ATK_3 layer, found %d' % n
    svg, n = re.subn(r'<path id="Link Rating_4"[^>]*/>', lambda m: digits.path(rating), svg)
    assert n == 1, 'expected one Link Rating_4 layer, found %d' % n
    return svg


def render(svg, full_size=False):
    im = Image.open(io.BytesIO(bytes(resvg_py.svg_to_bytes(svg_string=svg)))).convert('RGBA')
    assert im.size == SRC_SIZE, im.size
    flat = Image.new('RGB', im.size, (255, 255, 255))
    flat.paste(im, mask=im.split()[3])
    return flat if full_size else flat.resize(OUT_SIZE, Image.LANCZOS)


def save(im, path, lossless=False):
    if lossless:
        im.save(path, 'WEBP', lossless=True, quality=100, method=6, exact=True)
    else:
        im.save(path, 'WEBP', quality=100, method=6)


def file_name(codes):
    return 'Card-link-%s.webp' % '-'.join(codes)


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument('svg', help='Link source SVG with all 8 arrows lit (Card.svg)')
    ap.add_argument('-r', '--rating', type=int, action='append', choices=range(1, 9),
                    help='Link rating to build (repeatable); default all 1-8')
    ap.add_argument('-o', '--out', default=None,
                    help='output folder (default: %s, or %s with --lossless)' % (
                        os.path.relpath(DEFAULT_OUT, REPO), os.path.relpath(DEFAULT_LOSSLESS_OUT, REPO)))
    ap.add_argument('--font', default=None, help='Link digit font (default: assets/fonts/Link-Scale-*.otf)')
    ap.add_argument('--lossless', action='store_true',
                    help='lossless WebP at the full 813x1185 source size (default: lossy q100 at 421x614)')
    args = ap.parse_args()
    # Pick the default after parsing so --lossless never lands on the runtime set.
    out = args.out if args.out is not None else (DEFAULT_LOSSLESS_OUT if args.lossless else DEFAULT_OUT)

    font = args.font or (sorted(glob.glob(FONT_GLOB)) or [None])[0]
    if not font:
        ap.error('no Link-Scale font found in assets/fonts; pass --font')
    digits = DigitDrawer(font)
    base = open(args.svg, encoding='utf-8').read()

    total = 0
    for rating in sorted(set(args.rating or range(1, 9))):
        out_dir = os.path.join(out, 'link-%d' % rating)
        os.makedirs(out_dir, exist_ok=True)
        combos = list(itertools.combinations([c for c, _ in ARROWS], rating))
        for combo in combos:
            save(render(build_svg(base, set(combo), rating, digits), full_size=args.lossless),
                 os.path.join(out_dir, file_name(combo)), lossless=args.lossless)
        print('link-%d: %d files' % (rating, len(combos)))
        total += len(combos)
    print('total: %d files -> %s' % (total, out))


if __name__ == '__main__':
    main()
