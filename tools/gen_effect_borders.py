#!/usr/bin/env python3
"""Regenerate the effect-border foil atlases from a local ygocarder image directory.

Pass the checked-out reference's public/asset/image directory. The source positions
come from draw/predefined-section/layout.ts and model/canvas.ts in ygocarder.
"""
import argparse
from pathlib import Path

from PIL import Image


LEFT, TOP, WIDTH, HEIGHT = 35, 730, 743, 400
SIZES = ("large", "medium", "small")
OUTPUT = Path(__file__).resolve().parents[1] / "assets" / "effect borders"


def ordinary_tiles(folder, foil):
    with Image.open(folder / "frame" / f"effect-border-{foil}.png") as source:
        # Reference drawEffectBorderFoil uses (35, 860). Keep this exact on stock and Skill.
        border = source.convert("RGBA").crop((11, 17, 732, 264))
        for left, top, right, bottom in ((46, 877, 767, 1124),
                                         (47, 879, 766, 1124),
                                         (45, 877, 768, 1125)):
            tile = Image.new("RGBA", (WIDTH, HEIGHT))
            tile.paste(border.resize((right - left, bottom - top), Image.Resampling.LANCZOS),
                       (left - LEFT, top - TOP))
            yield tile


def pendulum_tile(folder, foil, size, styled):
    # The reference places the artless structure at (30, 185). Its
    # decorated divider sits lower on large cards than on ProxyForge.
    with Image.open(folder / "frame-pendulum" / f"border-pendulum-{size}-{foil}-artless.png") as source:
        structure = source.convert("RGBA")
    reference_top, reference_divider = {
        "large": (738, 909), "medium": (738, 877), "small": (779, 877),
    }[size]
    top = {"large": 743 if styled else 737, "medium": 767, "small": 791}[size]
    divider = 880 if styled else 878
    tile = Image.new("RGBA", (WIDTH, HEIGHT))

    def copy(rect, target):
        x, y, right, bottom = rect
        dx, dy, dright, dbottom = target
        strip = structure.crop((x - 30, y - 185, right - 30, bottom - 185))
        tile.paste(strip.resize((dright - dx, dbottom - dy), Image.Resampling.LANCZOS),
                   (dx - LEFT, dy - TOP))

    left, right = (39, 773) if styled else (45, 768)
    # Preserve the eight-pixel rails. Resize the long runs between the rails
    # so the existing divider, corners and lower effect box stay registered.
    copy((45, reference_divider - 4, 768, reference_divider + 12),
         (left, divider - 4, right, divider + 12))
    copy((45, reference_divider + 12, 768, 1107),
         (left, divider + 12, right, 1107))
    copy((45, 1107, 768, 1124), (left, 1107, right, 1124))

    # The scale-side rails share the outline. Keep the divider's ends and
    # attach the panel's two independently aligned verticals at its top.
    tile.paste((0, 0, 0, 0), (left + 28 - LEFT, divider - 4 - TOP,
                              right - 28 - LEFT, divider - TOP))
    for x, right_edge, dest, dest_right in (
        (109, 122, 102, 116) if styled else (109, 122, 109, 122),
        (691, 704, 696, 710) if styled else (691, 704, 691, 704),
    ):
        copy((x, reference_top + 8, right_edge, reference_divider),
             (dest, top + 8, dest_right, divider))
    return tile


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("reference_images", type=Path)
    args = parser.parse_args()
    OUTPUT.mkdir(parents=True, exist_ok=True)
    for finish, foil in (("foil", "gold"), ("platinum", "platinum")):
        tiles = list(ordinary_tiles(args.reference_images, foil))
        tiles.extend(pendulum_tile(args.reference_images, foil, size, styled)
                     for styled in (False, True) for size in SIZES)
        atlas = Image.new("RGBA", (WIDTH, HEIGHT * len(tiles)))
        for index, tile in enumerate(tiles):
            atlas.paste(tile, (0, index * HEIGHT))
        atlas.save(OUTPUT / f"{finish}.png", optimize=True)


if __name__ == "__main__":
    main()
