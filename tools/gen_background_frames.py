#!/usr/bin/env python3
"""Build blank background frame sheets from supplied SVGs and Hi-Fi frames.

Pass the directory containing Card-Xyz, Link, Pendulum and Yugioh Card Frames
to regenerate the stock sheets as well. The styled name boxes use the
ygocarder image directory at --ygocarder. Requires Pillow. The three finished
rims are separate existing runtime assets.
"""
from __future__ import annotations

import argparse
import base64
import io
import random
import xml.etree.ElementTree as ET
from pathlib import Path

from PIL import Image, ImageChops, ImageDraw, ImageFilter, ImageOps


SIZE = (813, 1185)
REPO = Path(__file__).resolve().parents[1]
HIFI_FRAMES = REPO / "assets/lossless frames"
LINK_TRIM_SOURCE = HIFI_FRAMES / "link frames/Card-link-base.webp"
YGOCARDER_IMAGES = REPO.parent / "ygocarder/public/asset/image"

# The body occupies the first 1185 rows. The optional name panel is stored
# below it, with transparent pixels around the crop and the same x coordinate.
NAME_STRIP_TOP = 45
NAME_STRIP_HEIGHT = 95
NAME_BOX = (44, 47, 769, 139)
SKILL_NAME_BOX = (41, 45, 771, 140)
FACE_SVGS = {
    "normal": "Card-Monster-Normal.svg",
    "effect": "Card-Monster-Effect.svg",
    "ritual": "Card-Monster-Ritual.svg",
    "fusion": "Card-Monster-Fusion.svg",
    "synchro": "Card-Monster-Synchro.svg",
    "token": "Card-Monster-Token.svg",
    "dark-synchro": "Card-Monster-Dark Synchro.svg",
    "legendary": "Card-Legendary.svg",
    "obelisk": "Card-Monster-Obelisk.svg",
    "slifer": "Card-Monster-Slifer.svg",
    "ra": "Card-Monster-Ra.svg",
    "spell": "Card-Magic-Spell.svg",
    "trap": "Card-Trap.svg",
    "skill": "Card-Skill.svg",
}
FRAME_SVGS = {
    **{name: f"Yugioh Card Frames/{file}" for name, file in FACE_SVGS.items()},
    "xyz": "Card-Xyz/Card-Xyz_v2.svg",
    "link": "Link/Card.svg",
    **{
        f"pendulum-{name}": f"Pendulum/Card-Pendulum_{name.title()}.svg"
        for name in ("normal", "effect", "ritual", "fusion", "synchro", "xyz")
    },
}
STYLED_FRAMES = ("raviel", "uria", "hamon", "zarc", "rebirth")
# The monster variants use a slightly wider and higher opening than stock.
STYLED_ART_RECT = (85, 190, 730, 850)
STYLED_PAPER_RECT = (33, 32, 780, 1154)

SAMPLE_SIZE = 28
PATCH_SIZE = 96
PATCH_OVERLAP = 38
STRIPS = {
    # Plain paper between the name box and art, and along the side rails.
    "stock": ((45, 151, 765, 184), (49, 235, 79, 797), (736, 235, 767, 797)),
    # The outer rails are clear of the baked-in Link markers.
    "link": ((45, 143, 765, 174), (39, 263, 70, 437), (742, 263, 773, 437),
             (39, 620, 70, 777), (742, 620, 773, 777)),
    # Skill's effect panel includes lettering. Sample only its blue paper.
    "skill": ((47, 138, 766, 173), (47, 245, 78, 792), (735, 245, 766, 792)),
}


def embedded_paper(svg: Path, *, pendulum_overlay: bool = False) -> Image.Image:
    """Use the requested paper raster, leaving SVG text and ornament layers out."""
    root = ET.parse(svg).getroot()
    elements = {node.get("id"): node for node in root.iter() if "id" in node.attrib}
    if pendulum_overlay:
        paper = next(node for node in elements["Pendulum Box"] if node.get("id") == "Background")
    else:
        paper = elements["Card Background"]
    pattern = elements[paper.attrib["fill"].removeprefix("url(#").removesuffix(")")]
    ref = next(value for key, value in pattern[0].attrib.items() if key.split("}")[-1] == "href")
    raster = elements[ref.removeprefix("#")]
    url = next(value for key, value in raster.attrib.items() if key.split("}")[-1] == "href")
    prefix, data = url.split(",", 1)
    if prefix != "data:image/png;base64":
        raise ValueError(f"Expected embedded PNG paper in {svg.name}")
    with Image.open(io.BytesIO(base64.b64decode(data))) as image:
        if image.size != SIZE:
            raise ValueError(f"Unexpected frame dimensions in {svg.name}")
        return image.convert("RGBA")


def donor_patches(image: Image.Image, family: str) -> list[Image.Image]:
    patches = []
    for left, top, right, bottom in STRIPS[family]:
        for y in range(top, bottom - SAMPLE_SIZE + 1, 8):
            for x in range(left, right - SAMPLE_SIZE + 1, 8):
                area = image.crop((x, y, x + SAMPLE_SIZE, y + SAMPLE_SIZE))
                if area.getchannel("A").getextrema() == (255, 255):
                    patches.append(area.convert("RGB"))
    if not patches:
        raise ValueError(f"No opaque paper patches for {family}")
    return patches


def quilt_paper(patches: list[Image.Image], seed: str) -> Image.Image:
    randomizer = random.Random(seed)
    # Soft overlapping patches continue the original paper texture through both
    # box areas without carrying the baked edges or the marks printed over them.
    feather = Image.new("L", (PATCH_SIZE, PATCH_SIZE))
    feather.putdata([
        round(255 * min(x, y, PATCH_SIZE - 1 - x, PATCH_SIZE - 1 - y, PATCH_OVERLAP) / PATCH_OVERLAP)
        for y in range(PATCH_SIZE) for x in range(PATCH_SIZE)
    ])
    step = PATCH_SIZE - PATCH_OVERLAP
    texture = Image.new("RGB", SIZE, patches[0].resize((1, 1)).getpixel((0, 0)))
    for y in range(-PATCH_OVERLAP, SIZE[1], step):
        for x in range(-PATCH_OVERLAP, SIZE[0], step):
            tile = randomizer.choice(patches)
            if randomizer.randrange(2):
                tile = ImageOps.mirror(tile)
            angle = randomizer.randrange(4) * 90
            if angle:
                tile = tile.rotate(angle)
            tile = tile.resize((PATCH_SIZE, PATCH_SIZE), Image.Resampling.BICUBIC)
            texture.paste(tile, (x, y), feather)
    return texture


def artwork_mask(paper: Image.Image, pendulum: bool,
                 artwork: tuple[int, int, int, int] = (95, 210, 717, 840)) -> Image.Image:
    mask = Image.new("L", SIZE, 255)
    if pendulum:
        # The supplied Pendulum raster overlays this stepped bottom of the
        # opening. Without the overlay the embedded stock paper has a smaller
        # square window, so use the window from the SVG's Pendulum path.
        draw = ImageDraw.Draw(mask)
        draw.rectangle((55, 212, 756, 731), fill=0)
        draw.rectangle((62, 732, 749, 732), fill=0)
        draw.rectangle((63, 733, 748, 733), fill=0)
        draw.rectangle((64, 734, 748, 736), fill=0)
    else:
        # Ignore outer edge alpha; the selected finish owns the rim.
        mask.paste(paper.getchannel("A").crop(artwork), artwork[:2])
    return mask


def restore_artwork_trim(background: Image.Image, donor: Image.Image, aperture: Image.Image,
                         width: int, feather: int) -> None:
    # Preserve the source bevel only within a narrow band around the opening.
    # Fade the outermost pixels into the flat paper without copying neighboring boxes.
    expanded = aperture.point(lambda value: 255 if value < 255 else 0)
    weights = Image.new("L", SIZE)
    for radius in range(1, width + 1):
        expanded = expanded.filter(ImageFilter.MaxFilter(3))
        if radius >= width - feather + 1:
            weight = round(255 * (width - radius + 1) / feather)
            weights = ImageChops.lighter(weights, expanded.point(lambda value: weight if value else 0))
    background.paste(donor.convert("RGB"), mask=ImageChops.multiply(weights, donor.getchannel("A")))


def save_with_name_box(background: Image.Image, donor: Path, name: str, output: Path) -> None:
    box = SKILL_NAME_BOX if name == "skill" else NAME_BOX
    left, top = box[:2]
    with Image.open(donor) as hifi:
        if hifi.size != SIZE or background.size != SIZE:
            raise ValueError(f"Unexpected frame dimensions for {name}")
        panel = hifi.crop(box).convert("RGBA")
    strip = Image.new("RGBA", (SIZE[0], NAME_STRIP_HEIGHT))
    strip.paste(panel, (left, top - NAME_STRIP_TOP))
    save_atlas(background, strip, output)


def save_atlas(background: Image.Image, strip: Image.Image, output: Path) -> None:
    atlas = Image.new("RGBA", (SIZE[0], SIZE[1] + NAME_STRIP_HEIGHT))
    atlas.paste(background, (0, 0))
    atlas.paste(strip, (0, SIZE[1]))
    atlas.save(output, lossless=True, exact=True, method=6)


def styled_name_strip(source: Path, name: str) -> Image.Image:
    # ygocarder draws the name art and then its normal bevel as separate layers
    # (src/draw/predefined-section/layout.ts, drawNameBackground/drawNameBorder).
    # Use their unaltered pixels rather than cropping the composited main card.
    with Image.open(source / f"background/background-name-{name}.png") as layer:
        panel = layer.convert("RGBA")
    with Image.open(source / "frame/name-border-normal.png") as layer:
        border = layer.convert("RGBA")
    panel.alpha_composite(border)
    trim = (0, NAME_STRIP_TOP, SIZE[0], NAME_STRIP_TOP + NAME_STRIP_HEIGHT)
    left, top, right, bottom = panel.getchannel("A").getbbox()
    if not (trim[0] <= left < right <= trim[2] and trim[1] <= top < bottom <= trim[3]):
        raise ValueError(f"Name panel exceeds strip for {name}")
    return panel.crop(trim)


def extend_paper_through_panel(background: Image.Image, panel: tuple[int, int, int, int],
                               upper_rows: tuple[int, int], lower_rows: tuple[int, int]) -> None:
    # Stretch adjacent paper vertically so the flame and multicolor patterns
    # continue across the former panel at the same horizontal positions.
    left, top, right, bottom = panel
    size = (right - left, bottom - top)
    upper = ImageOps.flip(background.crop((left, upper_rows[0], right, upper_rows[1])))
    lower = ImageOps.flip(background.crop((left, lower_rows[0], right, lower_rows[1])))
    continuation = Image.composite(
        lower.resize(size, Image.Resampling.BICUBIC),
        upper.resize(size, Image.Resampling.BICUBIC),
        Image.linear_gradient("L").resize(size),
    )
    mask = Image.new("L", size)
    ImageDraw.Draw(mask).rectangle((0, 3, size[0] - 1, size[1] - 4), fill=255)
    background.paste(continuation, (left, top), mask.filter(ImageFilter.GaussianBlur(1.25)))


def extend_patterned_paper(paper: Image.Image) -> Image.Image:
    left, top, right, bottom = STYLED_PAPER_RECT
    background = paper.convert("RGB")
    extend_paper_through_panel(background, (left, 39, right, 146), (32, 39), (146, 181))
    extend_paper_through_panel(background, (left, 867, right, 1132), (855, 867), (1132, 1154))
    # Reflect the exposed paper into the rim area. The selected finish will
    # cover it, but its own translucent edges should still show this paper.
    background.paste(ImageOps.mirror(background.crop((left, top, left * 2, bottom))), (0, top))
    background.paste(ImageOps.mirror(background.crop((2 * right - SIZE[0], top, right, bottom))), (right, top))
    background.paste(ImageOps.flip(background.crop((0, top, SIZE[0], top * 2))), (0, 0))
    background.paste(ImageOps.flip(background.crop((0, 2 * bottom - SIZE[1], SIZE[0], bottom))), (0, bottom))
    return background


def styled_background_paper(name: str, paper: Image.Image) -> Image.Image:
    if name in ("zarc", "rebirth"):
        # Preserve the patterned body between and through the cleared panels.
        return extend_patterned_paper(paper)
    return quilt_paper(donor_patches(paper, "stock"), name)


def make_styled_frames(output: Path, ygocarder: Path) -> None:
    output.mkdir(parents=True, exist_ok=True)
    for name in STYLED_FRAMES:
        donor = HIFI_FRAMES / f"Card-style-{name}-monster.webp"
        with Image.open(donor) as image:
            paper = image.convert("RGBA")
        aperture = artwork_mask(paper, False, STYLED_ART_RECT)
        background = styled_background_paper(name, paper)
        restore_artwork_trim(background, paper, aperture, 22, 7)
        background.putalpha(aperture)
        save_atlas(background, styled_name_strip(ygocarder, name), output / f"Card-{name}.webp")


def make_styled_pendulum_bodies(output: Path) -> None:
    output.mkdir(parents=True, exist_ok=True)
    for name in STYLED_FRAMES:
        with Image.open(HIFI_FRAMES / f"Card-style-{name}-monster.webp") as frame:
            background = styled_background_paper(name, frame.convert("RGBA"))
        with Image.open(HIFI_FRAMES / f"Card-style-{name}-pendulum.webp") as original:
            source = original.convert("RGBA")
        # The main Pendulum panel ends the Large artwork opening at y737.
        # Move the donor's y743 corner to that edge without rescaling it.
        donor = Image.new("RGBA", SIZE)
        donor.paste(source.crop((0, 0, SIZE[0], 245)), (0, 0))
        donor.paste(source.crop((0, 245, SIZE[0], 711)).resize(
            (SIZE[0], 460), Image.Resampling.BICUBIC), (0, 245))
        donor.paste(source.crop((0, 711, SIZE[0], 754)), (0, 705))
        aperture = artwork_mask(donor, False, (45, 198, 770, 748))
        restore_artwork_trim(background, donor, aperture, 8, 2)
        background.putalpha(aperture)
        background.save(output / f"Card-{name}-pendulum.webp", lossless=True, exact=True, method=6)


def make_frames(source: Path, output: Path) -> None:
    output.mkdir(parents=True, exist_ok=True)
    green = quilt_paper(donor_patches(embedded_paper(source / FRAME_SVGS["spell"]), "stock"), "pendulum:lower")
    gradient = Image.new("L", SIZE)
    ramp = [round(255 * max(0, min(1, (y - 550) / 348))) for y in range(SIZE[1])]
    gradient.putdata([value for value in ramp for _ in range(SIZE[0])])
    for name, svg in FRAME_SVGS.items():
        svg = source / svg
        paper = embedded_paper(svg)
        family = name if name in ("link", "skill") else "stock"
        background = quilt_paper(donor_patches(paper, family), name)
        pendulum = name.startswith("pendulum-")
        if pendulum:
            background.paste(green, (0, 0), gradient)
        aperture = artwork_mask(paper, pendulum)
        if pendulum:
            # The bottom bevel abuts the scale panel. Keep only its metal edge.
            restore_artwork_trim(background, embedded_paper(svg, pendulum_overlay=True), aperture, 8, 2)
        elif name == "link":
            # The supplied SVG's paper already has arrows baked into it.
            with Image.open(LINK_TRIM_SOURCE) as donor:
                restore_artwork_trim(background, donor.convert("RGBA"), aperture, 19, 5)
        else:
            restore_artwork_trim(background, paper, aperture, 22, 7)
        background.putalpha(aperture)
        donor = LINK_TRIM_SOURCE if name == "link" else HIFI_FRAMES / f"Card-{name}.webp"
        save_with_name_box(background, donor, name, output / f"Card-{name}.webp")


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("source", type=Path, nargs="?", help="Directory containing the four sets of source SVGs")
    parser.add_argument("--out", type=Path, default=REPO / "assets/background frames")
    parser.add_argument("--styled-pendulum", action="store_true", help="Build the five styled Pendulum bodies")
    parser.add_argument("--ygocarder", type=Path, default=YGOCARDER_IMAGES, help="ygocarder public/asset/image directory")
    args = parser.parse_args()
    if args.styled_pendulum:
        make_styled_pendulum_bodies(args.out)
        return
    if args.source is not None:
        make_frames(args.source, args.out)
    make_styled_frames(args.out, args.ygocarder)


if __name__ == "__main__":
    main()
