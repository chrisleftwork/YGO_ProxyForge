#!/usr/bin/env python3
"""Pack the local ygocarder artwork-border samples used by both renderers.

Pass the path to a local ygocarder checkout. Read the original PNGs at the
recorded revision, where layout.ts draws art-border at (60, 170) and the
Pendulum artwork and artless borders at (30, topToPendulumStructureFrame).
"""
from __future__ import annotations

import argparse
import io
import subprocess
from pathlib import Path

from PIL import Image

SOURCE_REVISION = "c6e7c8fa6709dcf786b6d98e218e0b9ac4245907"
SOURCE_ROOT = "public/asset/image"
OUTPUT = Path(__file__).resolve().parents[1] / "assets" / "artwork trims"
LENGTH = 720
EDGE_ROWS = 12
SIZES = ("large", "medium", "small")


def source(repo: Path, rel: str) -> Image.Image:
    data = subprocess.check_output(["git", "-C", str(repo), "show", f"{SOURCE_REVISION}:{SOURCE_ROOT}/{rel}"])
    with Image.open(io.BytesIO(data)) as image:
        return image.convert("RGBA")


def pack_edge(atlas, row, image, width, sample_width, start, end, point):
    pixels = image.load()
    dst = atlas.load()
    for x in range(LENGTH):
        along = start + round(x * (end - start) / (LENGTH - 1))
        for depth in range(width):
            across = round(depth * (sample_width - 1) / (width - 1))
            dst[x, row + depth] = pixels[point(along, across)]


def generate(repo, finish, name):
    # Each group stores the left, right, top and bottom edge in that order.
    # Depth runs out from the opening, and tangent positions span the opening.
    atlas = Image.new("RGBA", (LENGTH, 4 * 4 * EDGE_ROWS))
    with source(repo, f"frame/art-border-{finish}.png") as art:
        pack_edge(atlas, 0, art, 12, 14, 49, 662, lambda y, d: (39 - d, y))
        pack_edge(atlas, EDGE_ROWS, art, 12, 14, 49, 662, lambda y, d: (654 + d, y))
        pack_edge(atlas, 2 * EDGE_ROWS, art, 12, 14, 40, 653, lambda x, d: (x, 48 - d))
        pack_edge(atlas, 3 * EDGE_ROWS, art, 12, 14, 40, 653, lambda x, d: (x, 663 + d))
    for group, size in enumerate(SIZES, 1):
        row = group * 4 * EDGE_ROWS
        base = f"frame-pendulum/border-pendulum-{size}-{finish}"
        with source(repo, f"{base}.png") as art, source(repo, f"{base}-artless.png") as artless:
            divider = art.height
            pack_edge(atlas, row, art, 8, 9, 28, divider - 2, lambda y, d: (25 - d, y))
            pack_edge(atlas, row + EDGE_ROWS, art, 8, 8, 28, divider - 2, lambda y, d: (728 + d, y))
            pack_edge(atlas, row + 2 * EDGE_ROWS, art, 8, 8, 26, 727, lambda x, d: (x, 27 - d))
            pack_edge(atlas, row + 3 * EDGE_ROWS, artless, 8, 8, 26, 727, lambda x, d: (x, divider + d))
    atlas.save(OUTPUT / f"artwork-{name}.png")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("ygocarder", type=Path)
    args = parser.parse_args()
    OUTPUT.mkdir(parents=True, exist_ok=True)
    generate(args.ygocarder, "gold", "foil")
    generate(args.ygocarder, "platinum", "platinum")
