#!/usr/bin/env python3
"""Pack the complete artwork rails from the pinned local ygocarder checkout."""
from __future__ import annotations

import argparse
import io
import subprocess
from pathlib import Path

from PIL import Image, ImageChops, ImageFilter

SOURCE_REVISION = "c6e7c8fa6709dcf786b6d98e218e0b9ac4245907"
SOURCE_ROOT = "public/asset/image"
ROOT = Path(__file__).resolve().parents[1]
OUTPUT = ROOT / "assets" / "artwork trims"
WIDTH = 813
SLOT_HEIGHT = 700
SIZES = ("large", "medium", "small")
LINK_MASK_TOP = 160


def source(repo: Path, rel: str) -> Image.Image:
    data = subprocess.check_output(["git", "-C", str(repo), "show", f"{SOURCE_REVISION}:{SOURCE_ROOT}/{rel}"])
    with Image.open(io.BytesIO(data)) as image:
        return image.convert("RGBA")


def link_marker_mask() -> Image.Image:
    """Protect both states of the eight markers baked into stock Link sheets."""
    link = ROOT / "assets/lossless frames/link frames"
    with Image.open(link / "Card-link-base.webp") as base_file:
        base = base_file.convert("RGB")
    mask = Image.new("L", base.size)
    for rel in ("link-8/Card-link-TL-T-TR-L-R-BL-B-BR.webp", "link-1/Card-link-TL.webp",
                "link-1/Card-link-L.webp"):
        with Image.open(link / rel) as marked:
            for box in ((66, 184, 153, 269), (660, 184, 749, 269), (66, 780, 153, 870),
                        (660, 780, 749, 870), (51, 445, 102, 606), (711, 445, 762, 606),
                        (328, 171, 486, 228), (328, 824, 486, 883)):
                diff = ImageChops.difference(base.crop(box), marked.crop(box).convert("RGB"))
                red, green, blue = diff.split()
                changed = ImageChops.lighter(ImageChops.lighter(red, green), blue).point(
                    lambda value: 255 if value > 3 else 0)
                mask.paste(ImageChops.lighter(mask.crop(box), changed), box[:2])
    # Include the antialiasing footprint of the lower-resolution stock sheets.
    return mask.filter(ImageFilter.MaxFilter(5)).crop((0, LINK_MASK_TOP, WIDTH, LINK_MASK_TOP + SLOT_HEIGHT))


def lip_shadow(base: Image.Image, rail: Image.Image) -> Image.Image:
    """Keep the reference shadow only within two pixels of the metal rail."""
    metal = rail.getchannel("A").point(lambda value: 255 if value else 0)
    outer_edge = ImageChops.subtract(metal.filter(ImageFilter.MaxFilter(5)), metal)
    base_alpha = base.getchannel("A").point(lambda value: value if value < 255 else 0)
    visible = ImageChops.multiply(outer_edge, base_alpha)
    base.putalpha(visible)
    shadow = Image.new("RGBA", base.size)
    shadow.paste(base, mask=visible.point(lambda value: 255 if value else 0))
    return shadow


def generate(repo: Path, finish: str, name: str, link_mask: Image.Image) -> None:
    atlas = Image.new("RGBA", (WIDTH, 9 * SLOT_HEIGHT))
    # drawArtBorderFoil draws this PNG at (60, 170), over the base with its
    # shadow. It is the entire visible metal rail, including the miter joints.
    rail = source(repo, f"frame/art-border-{finish}.png")
    atlas.paste(rail, (0, 0))
    atlas.paste(lip_shadow(source(repo, "frame/art-border-base.png"), rail), (0, 5 * SLOT_HEIGHT))
    for group, size in enumerate(SIZES, 1):
        base = f"frame-pendulum/border-pendulum-{size}-{finish}"
        art = source(repo, f"{base}.png")
        artless = source(repo, f"{base}-artless.png")
        # drawPendulumBorderFoil paints artless first, then the artwork section.
        # Retain the adjoining divider, stopping at the central Pendulum panel.
        rail = artless.crop((0, 0, artless.width, art.height + 8))
        rail.alpha_composite(art)
        atlas.paste(rail, (0, group * SLOT_HEIGHT))
        # Keep the shadow to the top and sides of the artwork section.
        # The divider's lower edge belongs to the Pendulum effect panel.
        shadow = lip_shadow(source(repo, f"frame-pendulum/border-pendulum-{size}-base.png"),
                            rail.crop((0, 0, rail.width, art.height)))
        atlas.paste(shadow, (0, (group + 5) * SLOT_HEIGHT))
    atlas.paste(Image.new("RGBA", link_mask.size, (0, 0, 0, 255)), (0, 4 * SLOT_HEIGHT), link_mask)
    atlas.save(OUTPUT / f"artwork-{name}.png")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("ygocarder", type=Path)
    args = parser.parse_args()
    OUTPUT.mkdir(parents=True, exist_ok=True)
    mask = link_marker_mask()
    generate(args.ygocarder, "gold", "foil", mask)
    generate(args.ygocarder, "platinum", "platinum", mask)
