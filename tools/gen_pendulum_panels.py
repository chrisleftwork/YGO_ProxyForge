#!/usr/bin/env python3
"""Pack the reference Pendulum rails and full-size scale gems over ProxyForge panel paper."""
from __future__ import annotations

import argparse
from pathlib import Path

from PIL import Image

from gen_artwork_trims import source


ROOT = Path(__file__).resolve().parents[1]
LEFT, TOP, WIDTH, HEIGHT = 27, 726, 759, 160
# Source art opening [56,758) and the installed wide Pendulum opening [48,765).
LEFT_RAIL_SHIFT, RIGHT_RAIL_SHIFT = 8, 7
EXTERIOR = {False: (47, 766), True: (39, 773)}
SIZES = ("large", "medium", "small")
# Reference panel edge, end of the unscaled gem area, divider, and our panel edge.
GEOMETRY = {"large": (738, 828, 909, 737), "medium": (738, 813, 877, 759),
            "small": (779, 838, 877, 787)}
DIVIDER = 877
SCALE_STACK_HEIGHT = 80  # 41px gem, 2px gap, 36px digit ascent and 1px descent
SCALE_CENTERS = {False: (84, 729), True: (81, 733)}
STYLES = ("auto", "raviel", "uria", "hamon", "zarc", "rebirth")


def align_rail(band: Image.Image, wide: bool) -> Image.Image:
    # Keep the styled bevel and corners 1:1. Fit the short runs around the
    # stock Large reference, with interior edges at x55 and x757.
    if wide:
        segments = (
            (LEFT + LEFT_RAIL_SHIFT, 64, LEFT, 64 - LEFT_RAIL_SHIFT),
            (64, 73, 64 - LEFT_RAIL_SHIFT, 73),
            (73, 740, 73, 740),
            (740, 749, 740, 749 + RIGHT_RAIL_SHIFT),
            (749, LEFT + WIDTH - RIGHT_RAIL_SHIFT, 749 + RIGHT_RAIL_SHIFT, LEFT + WIDTH),
        )
    else:
        segments = (
            (47, 56, 47, 55),
            (56, 66, 55, 66),
            (66, 748, 66, 748),
            (748, 758, 748, 757),
            (758, 766, 757, 766),
        )
    aligned = Image.new("RGBA", band.size)
    for start, end, left, right in segments:
        with band.crop((start - LEFT, 0, end - LEFT, HEIGHT)) as strip:
            if end - start == right - left:
                aligned.paste(strip, (left - LEFT, 0))
            else:
                with strip.resize((right - left, HEIGHT), Image.Resampling.LANCZOS) as extended:
                    aligned.paste(extended, (left - LEFT, 0))
    return aligned


def panel_rail(repo: Path, size: str, finish: str, *, wide: bool = False) -> Image.Image:
    # Use only ygocarder’s artless rail at (30, 185), because the host
    # frame provides the artwork rails. The panel corners and divider
    # stay 1:1 and only the vertical run between them is fitted.
    prefix = f"frame-pendulum/border-pendulum-{size}-{finish}"
    source_y, unscaled_end, divider, panel_y = GEOMETRY[size]
    shift = panel_y - source_y
    left = LEFT - 30
    with source(repo, f"{prefix}-artless.png") as rail:
        band = Image.new("RGBA", (WIDTH, HEIGHT))
        start = max(TOP, TOP + shift)
        with rail.crop((left, start - shift - 185, left + WIDTH, unscaled_end - 185)) as top:
            band.paste(top, (0, start - TOP))
        with rail.crop((left, unscaled_end - 185, left + WIDTH, divider - 185)) as run:
            band.paste(run.resize((WIDTH, DIVIDER - unscaled_end - shift), Image.Resampling.LANCZOS),
                       (0, unscaled_end + shift - TOP))
        with rail.crop((left, divider - 185, left + WIDTH, divider + TOP + HEIGHT - DIVIDER - 185)) as end:
            band.paste(end, (0, DIVIDER - TOP))
        aligned = align_rail(band, wide)
        band.close()
        return aligned


def clip_exterior(tile: Image.Image, wide: bool) -> None:
    # The cap keeps its inside face and ends level with the artwork and
    # Monster effect side rails. The outside overhang includes soft shadows.
    left, right = EXTERIOR[wide]
    tile.paste((0, 0, 0, 0), (0, 0, left - LEFT, HEIGHT))
    tile.paste((0, 0, 0, 0), (right - LEFT, 0, WIDTH, HEIGHT))


def panel_body(frames: Path, style: str, size: str, gems: Image.Image,
               base: Image.Image, normal: Image.Image, *, wide: bool) -> Image.Image:
    stem = "Card-pendulum-effect" if style == "auto" else f"Card-style-{style}-pendulum"
    suffix = "" if size == "large" else f"-{size}"
    with Image.open(frames / f"{stem}{suffix}.webp") as frame:
        # Sample the textured central paper, outside the old bevel and both
        # baked-in gems. Restore it through the scale columns under the new rails.
        paper = frame.convert("RGBA").crop((130, 815, 683, 863))
    tile = Image.new("RGBA", (WIDTH, HEIGHT))
    _, _, _, y = GEOMETRY[size]
    left = 45 - LEFT_RAIL_SHIFT if wide else 45
    right = 769 + RIGHT_RAIL_SHIFT if wide else 769
    # Match the inside faces of the side rails and sit the paper between
    # the eight-pixel top rail and the shared Monster-effect divider.
    inside_left, inside_right = (48, 765) if wide else (55, 757)
    with paper.resize((right - left, TOP + HEIGHT - y), Image.Resampling.LANCZOS) as fill, \
            fill.crop((inside_left - left, 8, inside_right - left, DIVIDER - y)) as inside:
        tile.paste(inside, (inside_left - LEFT, y + 8 - TOP))
    # Center the unscaled gems and reserved digit space in the inner scale
    # boxes. The digits remain text and use these centers in each renderer.
    gem_y = (y + 8 + DIVIDER - SCALE_STACK_HEIGHT) // 2 - TOP
    split = gems.width // 2
    for center, (first, last) in zip(SCALE_CENTERS[wide], ((0, split), (split, gems.width))):
        with gems.crop((first, 0, last, gems.height)) as half:
            with half.crop(half.getbbox(alpha_only=True)) as gem:
                tile.alpha_composite(gem, (center - LEFT - gem.width // 2, gem_y))
    tile.alpha_composite(base)
    tile.alpha_composite(normal)
    clip_exterior(tile, wide)
    return tile


def generate(repo: Path, frames: Path, output: Path) -> None:
    # Eighteen base cells, then six styled and six stock finish cells.
    # Both renderers share these slot positions.
    atlas = Image.new("RGBA", (WIDTH, HEIGHT * (len(STYLES) + 4) * len(SIZES)))
    for index, size in enumerate(SIZES):
        with source(repo, f"frame-pendulum/pendulum-scale-{size}.png") as gems:
            for style_slot, style in enumerate(STYLES):
                wide = style != "auto"
                with panel_rail(repo, size, "base", wide=wide) as base, \
                        panel_rail(repo, size, "normal", wide=wide) as normal, \
                        panel_body(frames, style, size, gems, base, normal, wide=wide) as body:
                    atlas.paste(body, (0, (style_slot * len(SIZES) + index) * HEIGHT))
        for first_slot, wide in ((6, True), (8, False)):
            for finish_slot, finish in enumerate(("gold", "platinum"), first_slot):
                with panel_rail(repo, size, finish, wide=wide) as overlay:
                    clip_exterior(overlay, wide)
                    atlas.paste(overlay, (0, (finish_slot * len(SIZES) + index) * HEIGHT))
    output.parent.mkdir(parents=True, exist_ok=True)
    atlas.save(output, lossless=True, exact=True, method=6)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("ygocarder", type=Path)
    parser.add_argument("--frames", type=Path, default=ROOT / "assets/lossless frames")
    parser.add_argument("--output", type=Path, default=ROOT / "assets/pendulum panels/panels.webp")
    args = parser.parse_args()
    generate(args.ygocarder, args.frames, args.output)
