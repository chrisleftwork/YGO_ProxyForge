"""Make the small card back thumbnails shown in the back picker.

The picker shows each back 42 CSS px wide. Pointing it at the full-size backs
in assets/backs (up to about 300 KB each) would make the page download all of
them right after it loads, so the picker uses these copies, and a full-size
back is only loaded when it is drawn on a printed sheet.

Writes one 126x184 WebP (quality 85, three times the displayed width) for each
back, with the same file name, into
    assets/backs/thumbs/<name>.webp

Uses Pillow, which the app's requirements.txt already installs.

Usage:
    python tools/gen_back_thumbs.py                                 # every back
    python tools/gen_back_thumbs.py Back_card_yugioh_TCG.webp ...   # some backs
"""
import argparse
import glob
import os

from PIL import Image

REPO = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
BACKS = os.path.join(REPO, 'assets', 'backs')
OUT = os.path.join(BACKS, 'thumbs')

THUMB_SIZE = (126, 184)
QUALITY = 85


def make_thumb(name):
    src = os.path.join(BACKS, name)
    dst = os.path.join(OUT, name)
    with Image.open(src) as im:
        thumb = im.convert('RGB').resize(THUMB_SIZE, Image.LANCZOS)
    thumb.save(dst, 'WEBP', quality=QUALITY, method=6)
    print(f'{name}: {os.path.getsize(src):,} -> {os.path.getsize(dst):,} bytes')


def main():
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument('names', nargs='*', help='file names in assets/backs (default: all)')
    args = parser.parse_args()

    names = args.names or sorted(
        os.path.basename(p) for p in glob.glob(os.path.join(BACKS, '*.webp'))
    )
    os.makedirs(OUT, exist_ok=True)
    for name in names:
        make_thumb(name)


if __name__ == '__main__':
    main()
