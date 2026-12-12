from __future__ import annotations

import base64
import hashlib
import io
import math
import threading
import unicodedata
from collections import deque
from functools import lru_cache
from pathlib import Path
from typing import Any

import requests
from PIL import Image, ImageDraw, ImageFont

from .config import (
    ARTWORK_CACHE_DIR,
    ASSETS_DIR,
    ATTRIBUTE_FILES,
    BACK_FILES,
    CARD_HEIGHT,
    CARD_WIDTH,
    FALLBACK_FONT_FILES,
    FONT_FILES,
    FRAME_FILES,
    ICON_FILES,
    LINK_ARROW_ORDER,
    link_frame_path,
)

# Text colors per frame (title, passcode / bottom watermark, set code); others use dark text.
_LIGHT_TEXT = ("#ffffff", "#f0f0f0", "#f0f0f0")
_FRAME_STYLES = {
    "spell": ("#ffffff", "#f0f0f0", "#111111"),
    "trap": ("#ffffff", "#f0f0f0", "#111111"),
    "spell-icon": ("#ffffff", "#f0f0f0", "#111111"),
    "trap-icon": ("#ffffff", "#f0f0f0", "#111111"),
    "xyz": _LIGHT_TEXT,
    "dark-synchro": _LIGHT_TEXT,
    "pendulum-xyz": ("#ffffff", "#111111", "#111111"),
    "skill": ("#111111", "#f0f0f0", "#f0f0f0"),
}
_DEFAULT_STYLE = ("#111111", "#111111", "#111111")

# Attribute orb and its label, matched to real card scans (mirrors LAYOUT_CONFIG.attribute in js/renderer.js)
ATTR_X, ATTR_Y, ATTR_SIZE = 680, 53, 77
ATTR_LABEL_OFFSET_Y = 14  # label centre below the orb's top edge
ATTR_LABEL_FONT_SIZE = 12

# Pendulum layout (813x1185 space), matching LAYOUT_CONFIG.pendulum in js/renderer.js
_PEND_ART = (48, 210, 717, 533)  # top matched to real Pendulum scans
_PEND_TEXT = (130, 752, 553, 120)  # x, y, width, max height
_PEND_SCALE_X = (84.5, 728.5)
_PEND_SCALE_Y = 862
_PEND_SCALE_SIZE = 50
_PEND_EFFECT_Y = 899
_PEND_EFFECT_MAX_H = 160

# Box (x, y, w, h) around the Link Rating digit printed on Link frames ("LINK-N", bottom right).
# Every Link frame is identical there apart from the digit (mirrors LAYOUT_CONFIG.linkRating in js/renderer.js)
_LINK_RATING_BOX = (710, 1074, 46, 42)

_LOCK = threading.Lock()
_HTTP_SESSION = requests.Session()
_HTTP_SESSION.headers.update({"User-Agent": "YGO-ProxyForge-Local/1.0"})


def _asset_path(rel_path: str) -> Path:
    return ASSETS_DIR / rel_path


@lru_cache(maxsize=32)
def get_font(key: str, size: int) -> ImageFont.FreeTypeFont:
    rel = FONT_FILES.get(key, FONT_FILES["effect"])
    return ImageFont.truetype(str(_asset_path(rel)), size=max(1, int(size)))


@lru_cache(maxsize=32)
def _fallback_fonts(size: int) -> tuple[ImageFont.FreeTypeFont, ...]:
    return tuple(ImageFont.truetype(str(path), size=max(1, int(size))) for path in FALLBACK_FONT_FILES if path.is_file())


_GLYPH_CACHE: dict[tuple[str, int, str], bool] = {}


def _has_glyph(font: ImageFont.FreeTypeFont, ch: str) -> bool:
    """Whether the font draws ch itself rather than its missing-glyph box."""
    if ch.isspace():
        return True
    key = (font.path, font.index, ch)
    if key not in _GLYPH_CACHE:
        missing = font.getmask("\U0010FFFD")
        mask = font.getmask(ch)
        _GLYPH_CACHE[key] = (mask.size, bytes(mask)) != (missing.size, bytes(missing))
    return _GLYPH_CACHE[key]


def _font_runs(text: str, font: ImageFont.FreeTypeFont) -> list[tuple[str, ImageFont.FreeTypeFont]]:
    """Splits text into runs that one font can draw: the given font, or for a character it
    lacks, the first fallback font that has it (as the browser falls back to system fonts)."""
    runs: list[tuple[str, ImageFont.FreeTypeFont]] = []
    for ch in text:
        use = font
        if not _has_glyph(font, ch):
            use = next((fb for fb in _fallback_fonts(font.size) if _has_glyph(fb, ch)), font)
        if runs and runs[-1][1] is use:
            runs[-1] = (runs[-1][0] + ch, use)
        else:
            runs.append((ch, use))
    return runs


def _text_length(draw: ImageDraw.ImageDraw, text: str, font: ImageFont.FreeTypeFont) -> float:
    return sum(draw.textlength(run, font=run_font) for run, run_font in _font_runs(text, font))


def _draw_text(draw: ImageDraw.ImageDraw, xy, text: str, font: ImageFont.FreeTypeFont, fill, anchor: str = "la") -> None:
    """draw.text with fallback fonts for characters the font lacks. Every run sits on the
    baseline the font alone would use, so the anchor keeps its meaning."""
    runs = _font_runs(text, font)
    if not runs or (len(runs) == 1 and runs[0][1] is font):
        draw.text(xy, text, font=font, fill=fill, anchor=anchor)
        return
    x, y = xy
    ascent, descent = font.getmetrics()
    baseline = {"a": y + ascent, "m": y + (ascent - descent) / 2, "d": y - descent}.get(anchor[1], y)
    total = sum(draw.textlength(run, font=run_font) for run, run_font in runs)
    if anchor[0] == "r":
        x -= total
    elif anchor[0] == "m":
        x -= total / 2
    for run, run_font in runs:
        draw.text((x, baseline), run, font=run_font, fill=fill, anchor="ls")
        x += draw.textlength(run, font=run_font)


def _ensure_frame_transparency(img: Image.Image) -> Image.Image:
    """Punch out opaque white artwork window from lossy WebP frames (cached per frame)."""
    rgba = img.convert("RGBA")
    w, h = rgba.size
    px = rgba.load()
    cx, cy = int(w * 0.5), int(h * 0.44)
    r, g, b, a = px[cx, cy]
    if a < 200 or r < 220 or g < 220 or b < 220:
        return rgba

    min_x, max_x = int(w * 0.05), int(w * 0.95)
    min_y, max_y = int(h * 0.16), int(h * 0.72)
    visited = bytearray(w * h)
    q = deque([(cx, cy)])
    visited[cy * w + cx] = 1

    def is_near_white(x: int, y: int) -> bool:
        pr, pg, pb, _ = px[x, y]
        return min(pr, pg, pb) >= 205 and (max(pr, pg, pb) - min(pr, pg, pb)) <= 32

    while q:
        x, y = q.popleft()
        px[x, y] = (0, 0, 0, 0)
        for nx, ny in ((x - 1, y), (x + 1, y), (x, y - 1), (x, y + 1)):
            if min_x <= nx <= max_x and min_y <= ny <= max_y:
                idx = ny * w + nx
                if not visited[idx] and is_near_white(nx, ny):
                    visited[idx] = 1
                    q.append((nx, ny))
    return rgba


def get_frame_image(frame_type: str, link_arrows=None) -> Image.Image:
    rel = FRAME_FILES.get(frame_type, FRAME_FILES["effect"])
    if frame_type == "link":
        rel = link_frame_path(link_arrows) or FRAME_FILES["effect"]
    return _load_frame(rel)


def _paste_link_rating(canvas: Image.Image, model: dict[str, Any]) -> None:
    """A Link Rating other than the number of lit arrows (the rating the frame prints): the digit
    is part of the frame art, so the digit box is copied from a frame that prints that rating."""
    lit = set(model.get("linkArrows") or ())
    arrow_count = sum(1 for code in LINK_ARROW_ORDER if code in lit)
    try:
        rating = int(model.get("linkRating"))
    except (TypeError, ValueError):
        return
    if arrow_count == 0 or rating == arrow_count or not 1 <= rating <= len(LINK_ARROW_ORDER):
        return
    donor = _load_frame(link_frame_path(LINK_ARROW_ORDER[:rating]))
    x, y, w, h = _LINK_RATING_BOX
    patch = donor.crop((x, y, x + w, y + h))
    canvas.paste(patch, (x, y), patch)


@lru_cache(maxsize=64)
def _load_frame(rel: str) -> Image.Image:
    with Image.open(_asset_path(rel)) as im:
        resized = im.convert("RGBA").resize((CARD_WIDTH, CARD_HEIGHT), Image.Resampling.LANCZOS)
        return _ensure_frame_transparency(resized)


@lru_cache(maxsize=16)
def get_attribute_image(attr: str) -> Image.Image | None:
    rel = ATTRIBUTE_FILES.get((attr or "").upper())
    if not rel:
        return None
    with Image.open(_asset_path(rel)) as im:
        return im.convert("RGBA")


@lru_cache(maxsize=16)
def get_icon_image(icon_key: str) -> Image.Image | None:
    rel = ICON_FILES.get((icon_key or "").lower())
    if not rel:
        return None
    with Image.open(_asset_path(rel)) as im:
        return im.convert("RGBA")


@lru_cache(maxsize=4)
def get_effect_logo_image() -> Image.Image | None:
    p = _asset_path("LogoDark.png")
    if not p.exists():
        return None
    with Image.open(p) as im:
        return im.convert("RGBA")


@lru_cache(maxsize=4)
def get_back_image(back_mode: str) -> Image.Image | None:
    rel = BACK_FILES.get(back_mode)
    if not rel:
        return None
    with Image.open(_asset_path(rel)) as im:
        return im.convert("RGB").resize((CARD_WIDTH, CARD_HEIGHT), Image.Resampling.LANCZOS)


def decode_data_url_image(data_url: str) -> Image.Image | None:
    if not data_url or not data_url.startswith("data:image/"):
        return None
    try:
        _, b64 = data_url.split(",", 1)
        raw = base64.b64decode(b64)
        return Image.open(io.BytesIO(raw)).convert("RGBA")
    except Exception:
        return None


def load_artwork_image(url: str, fallback_url: str = "") -> Image.Image | None:
    if not url:
        return None
    if url.startswith("data:image/"):
        return decode_data_url_image(url)

    for candidate in [u for u in (url, fallback_url) if u]:
        key = hashlib.sha256(candidate.encode("utf-8")).hexdigest()
        cache_path = ARTWORK_CACHE_DIR / f"{key}.img"
        if cache_path.exists():
            try:
                with Image.open(cache_path) as im:
                    return im.convert("RGBA")
            except Exception:
                pass
        try:
            resp = _HTTP_SESSION.get(candidate, timeout=15)
            resp.raise_for_status()
            with _LOCK:
                cache_path.write_bytes(resp.content)
            return Image.open(io.BytesIO(resp.content)).convert("RGBA")
        except Exception:
            continue
    return None


def _draw_cover_image(
    base: Image.Image, img: Image.Image, x: int, y: int, w: int, h: int, align_top: bool = False
) -> None:
    iw, ih = img.size
    if iw == 0 or ih == 0:
        return
    scale = max(w / iw, h / ih)
    nw, nh = max(1, int(round(iw * scale))), max(1, int(round(ih * scale)))
    resized = img.resize((nw, nh), Image.Resampling.LANCZOS)
    left = max(0, (nw - w) // 2)
    top = 0 if align_top else max(0, (nh - h) // 2)
    cropped = resized.crop((left, top, left + w, top + h))
    base.paste(cropped, (x, y), cropped if cropped.mode == "RGBA" else None)


def _wrap_text(draw: ImageDraw.ImageDraw, text: str, font: ImageFont.FreeTypeFont, max_width: int) -> list[str]:
    """Wraps text into lines at its line breaks and max_width. A word wider than a whole line
    starts a line of its own and is broken between characters, without a hyphen (see
    _break_word) (mirrors wrapText in js/renderer.js)."""
    lines: list[str] = []
    for paragraph in (text or "").replace("\r\n", "\n").split("\n"):
        words = paragraph.split()
        if not words:
            lines.append("")
            continue
        current = ""
        for i, word in enumerate(words):
            if i:
                candidate = f"{current} {word}"
                if _text_length(draw, candidate, font) <= max_width:
                    current = candidate
                    continue
                lines.append(current)
            *pieces, current = _break_word(draw, word, font, max_width)
            lines.extend(pieces)
        lines.append(current)
    return lines


def _word_characters(word: str) -> list[str]:
    """The characters of a word, in order, as the places it can be broken between: a mark typed
    after its letter (a combining accent, a variation selector) and a zero-width joiner stay with
    the character before them, and the character after a joiner with the joiner (mirrors
    wordCharacters in js/renderer.js)."""
    chars: list[str] = []
    joined = False
    for ch in word:
        if chars and (joined or ch == "\u200d" or unicodedata.category(ch).startswith("M")):
            chars[-1] += ch
        else:
            chars.append(ch)
        joined = ch == "\u200d"
    return chars


def _break_word(draw: ImageDraw.ImageDraw, word: str, font: ImageFont.FreeTypeFont, max_width: int) -> list[str]:
    """Splits a word into the pieces it prints on, one line each: the whole word when it fits
    max_width, else as many characters as fit on each line (at least one), without a hyphen
    (mirrors breakWord in js/renderer.js)."""
    if _text_length(draw, word, font) <= max_width:
        return [word]
    pieces: list[str] = []
    piece = ""
    for chars in _word_characters(word):
        if piece and _text_length(draw, piece + chars, font) > max_width:
            pieces.append(piece)
            piece = ""
        piece += chars
    pieces.append(piece)
    return pieces


_LINE_BREAKS_AS_SPACES = str.maketrans({"\t": " ", "\n": " ", "\f": " ", "\r": " "})


def _single_line(text: str) -> str:
    """Text for a one-line slot, with line breaks and tabs as spaces, as the browser's canvas
    draws it (one Portuguese name in the card data ends in a line break)."""
    return text.translate(_LINE_BREAKS_AS_SPACES)


def _draw_compressed_text(
    canvas: Image.Image,
    text: str,
    x: float,
    y: int,
    max_width: float,
    font: ImageFont.FreeTypeFont,
    fill: str,
    anchor: str = "ls",
) -> float:
    """Draws one line of text narrowed to max_width; returns the width drawn."""
    if not text:
        return 0.0
    text = _single_line(text)
    probe = ImageDraw.Draw(canvas)
    tw = _text_length(probe, text, font)
    if tw <= max_width or tw <= 0:
        _draw_text(probe, (x, y), text, font, fill, anchor)
        return tw

    # Render onto temporary strip using the exact requested anchor baseline/top, then compress X
    boxes = [probe.textbbox((0, 0), run, font=run_font, anchor=anchor) for run, run_font in _font_runs(text, font)]
    top, bottom = min(b[1] for b in boxes), max(b[3] for b in boxes)
    th = max(1, bottom - top + 8)
    tw_int = max(1, int(round(tw)) + 8)
    strip = Image.new("RGBA", (tw_int, th), (0, 0, 0, 0))
    sdraw = ImageDraw.Draw(strip)
    origin_y = -top + 4
    # The strip holds the text from its left edge; a right- or centre-anchored text is placed when pasted
    _draw_text(sdraw, (2, origin_y), text, font, fill, "l" + anchor[1])
    compressed = strip.resize((max(1, int(max_width)), th), Image.Resampling.LANCZOS)

    paste_x = x - int(max_width) if anchor.startswith("r") else x - int(max_width) / 2 if anchor.startswith("m") else x
    paste_y = y - origin_y
    # Composited rather than pasted, so the text also blends right on a transparent layer
    canvas.alpha_composite(compressed, (round(paste_x), paste_y))
    return max_width


# Edition texts printed in Copperplate rather than Stone Serif (mirrors WIDE_EDITIONS in js/renderer.js)
_WIDE_EDITIONS = ("SPEED DUEL", "DUEL TERMINAL")

# Real cards print the standard edition texts wider than their fonts draw them: each is stretched
# horizontally to the width it prints at (mirrors LAYOUT_CONFIG.edition.stretchX in js/renderer.js)
_EDITION_STRETCH = {"1st Edition": 1.08, "LIMITED EDITION": 1.11, "SPEED DUEL": 1.29, "DUEL TERMINAL": 1.29}


def _draw_stretched(
    canvas: Image.Image,
    parts: list[tuple[str, ImageFont.FreeTypeFont, int]],
    x: float,
    y: int,
    fill: str,
    scale: float,
) -> float:
    """Draws text parts (text, font, rise above the baseline) one after another from x on baseline
    y, scaled horizontally by scale, and returns the width drawn."""
    probe = ImageDraw.Draw(canvas)
    advances = [_text_length(probe, text, font) for text, font, _ in parts]
    boxes = [probe.textbbox((0, -rise), text, font=font, anchor="ls") for text, font, rise in parts]
    top, bottom = min(b[1] for b in boxes), max(b[3] for b in boxes)
    pad = 4
    # The strip lands on a whole pixel; the text starts inside it where it lands on x once scaled
    left = math.floor(x - pad * scale)
    start = (x - left) / scale
    strip = Image.new("RGBA", (math.ceil(start + sum(advances)) + pad, bottom - top + 2 * pad), (0, 0, 0, 0))
    sdraw = ImageDraw.Draw(strip)
    origin_y = pad - top
    for (text, font, rise), advance in zip(parts, advances):
        _draw_text(sdraw, (start, origin_y - rise), text, font, fill, "ls")
        start += advance
    stretched = strip.resize((max(1, round(strip.width * scale)), strip.height), Image.Resampling.LANCZOS)
    canvas.alpha_composite(stretched, (left, y - origin_y))
    return sum(advances) * scale


def _draw_edition(
    canvas: Image.Image, text: str, x: float, y: int, max_width: float, fill: str, is_custom: bool = False
) -> float:
    """Draws an edition text left-aligned at x, narrowed to max_width, and returns the width
    drawn. A standard text ("1st Edition" prints its "st" smaller and raised) prints stretched, as
    on real cards; Custom text (is_custom) prints as typed, even when it reads like a standard one
    (mirrors drawEdition in js/renderer.js)."""
    stretch = None if is_custom else _EDITION_STRETCH.get(text)
    font = get_font("edition_wide", 29) if stretch and text in _WIDE_EDITIONS else get_font("edition", 22)
    if stretch is None:
        return _draw_compressed_text(canvas, text, x, y, max_width, font, fill)
    if text == "1st Edition":
        # Narrower than any slot it goes in, so it is never squeezed
        parts = [("1", font, 0), ("st", get_font("edition", 16), 6), (" Edition", font, 0)]
        return _draw_stretched(canvas, parts, x, y, fill, stretch)
    width = _text_length(ImageDraw.Draw(canvas), text, font)
    return _draw_stretched(canvas, [(text, font, 0)], x, y, fill, min(stretch, max_width / width))


def _layout_fitted_text(
    draw: ImageDraw.ImageDraw,
    text: str,
    y: int,
    width: int,
    max_h: int,
    font_key: str,
    max_size: int,
    min_size: int,
    spacing: float = 1.15,
) -> tuple[ImageFont.FreeTypeFont, list[str], int, int]:
    """Lays text out in a box as _draw_fitted_text draws it: the largest size from max_size down
    to min_size whose lines fit max_h, else min_size, with lines spacing times the size apart. A
    line prints while it ends at most 6 px below the box. Returns (font, lines, line height, how
    many lines print) (mirrors layoutFittedText in js/renderer.js)."""
    chosen_font = get_font(font_key, min_size)
    chosen_lines: list[str] = []
    chosen_lh = int(round(min_size * spacing))
    for size in range(max_size, min_size - 1, -1):
        font = get_font(font_key, size)
        lines = _wrap_text(draw, text, font, width)
        lh = int(round(size * spacing))
        chosen_font, chosen_lines, chosen_lh = font, lines, lh
        if len(lines) * lh <= max_h:
            break
    shown = 0
    while shown < len(chosen_lines) and not y + shown * chosen_lh + chosen_lh > y + max_h + 6:
        shown += 1
    return chosen_font, chosen_lines, chosen_lh, shown


# Line spacing of a box whose text does not fit at its smallest size and whose card asks to shrink
# it to fit (descShrink / pendDescShrink): the letters stay that size (mirrors
# LAYOUT_CONFIG.effectBox.tightLineHeightRatio in js/renderer.js)
_TIGHT_SPACING = 1.0


def _lines_with_text(lines: list[str]) -> int:
    """How many of the lines there are up to the last one with text."""
    count = len(lines)
    while count and not lines[count - 1]:
        count -= 1
    return count


def _layout_fitted_box(
    draw: ImageDraw.ImageDraw, box: dict[str, Any]
) -> tuple[ImageFont.FreeTypeFont, list[str], int, int, bool]:
    """Lays a box (see _fitted_text_boxes) out as _layout_fitted_text does. Text that loses lines
    even at the box's smallest size is laid out again with tighter lines when the card asks to
    shrink it: only the line spacing changes, the letters keep that size. Returns
    _layout_fitted_text's result and whether the lines are tighter (mirrors layoutFittedBox in
    js/renderer.js)."""
    args = (draw, box["text"], box["y"], box["width"], box["max_h"], box["font_key"])
    font, lines, lh, shown = _layout_fitted_text(*args, box["max_size"], box["min_size"])
    if not box["shrink"] or shown >= _lines_with_text(lines):
        return font, lines, lh, shown, False
    return (*_layout_fitted_text(*args, font.size, font.size, spacing=_TIGHT_SPACING), True)


def _draw_fitted_text(draw: ImageDraw.ImageDraw, box: dict[str, Any]) -> None:
    """Draws a box's text (see _fitted_text_boxes) at the largest size from its max_size down to
    its min_size that fits it."""
    font, lines, lh, shown, _ = _layout_fitted_box(draw, box)
    for idx, line in enumerate(lines[:shown]):
        _draw_text(draw, (box["x"], box["y"] + idx * lh), line, font, "#111111", "la")


def _prints_type_line(model: dict[str, Any]) -> bool:
    """Whether a Monster or Skill card prints a type line: one with only spaces in it prints
    nothing, and its row goes to the text box (mirrors printsTypeLine in js/renderer.js)."""
    return model.get("cardCategory") in ("monster", "skill") and bool(str(model.get("typeLine") or "").strip())


# Main text box (x, y, width) and its height by card, and the Pendulum monster box's top and
# height (mirrors LAYOUT_CONFIG.effectBox in js/renderer.js)
_EFFECT_BOX = (62, 893, 689)
_EFFECT_MAX_H = {"monster": 166, "other": 218}
_TYPE_LINE_OFFSET = round(30 * 0.85) + 7


def _fitted_text_boxes(model: dict[str, Any]) -> list[dict[str, Any]]:
    """The boxes whose text is fitted by size, as the card draws them: the Effect text box
    (desc), below the type line when one prints, and on Pendulum frames the Pendulum Effect
    (pendDesc). shrink is the card's choice to tighten the lines of a box whose text does not fit
    (see _layout_fitted_box) (mirrors fittedTextBoxes in js/renderer.js)."""
    is_pendulum = bool(model.get("isPendulum"))
    box_x, box_top, box_w = _EFFECT_BOX
    if is_pendulum:
        box_top = _PEND_EFFECT_Y
    if model.get("cardCategory") == "monster":
        max_box_h = _PEND_EFFECT_MAX_H if is_pendulum else _EFFECT_MAX_H["monster"]
    else:
        max_box_h = _EFFECT_MAX_H["other"]
    y, max_h = box_top, max_box_h
    if _prints_type_line(model):
        y += _TYPE_LINE_OFFSET
        max_h = max(40, max_box_h - _TYPE_LINE_OFFSET)
    is_flavor = bool(model.get("isNormalMonster") or model.get("isFlavorText"))
    boxes = [
        dict(
            key="desc",
            text=model.get("desc") or model.get("description") or "",
            x=box_x,
            y=y,
            width=box_w,
            max_h=max_h,
            font_key="lore_italic" if is_flavor else "effect",
            max_size=25,
            min_size=13,
            shrink=bool(model.get("descShrink")),
        )
    ]
    if is_pendulum:
        px_, py_, pw_, ph_ = _PEND_TEXT
        boxes.insert(
            0,
            dict(key="pendDesc", text=model.get("pendDesc") or "", x=px_, y=py_, width=pw_, max_h=ph_,
                 font_key="effect", max_size=21, min_size=11, shrink=bool(model.get("pendDescShrink"))),
        )
    return boxes


def measure_card_text(model: dict[str, Any]) -> list[dict[str, Any]]:
    """How the text of each box fitted by size prints on a card, measured with the card fonts as
    the card is drawn: the size it prints at and whether with tighter lines, the lines it wraps to
    (up to the last one with text), how many of those are left off and the characters on them,
    spaces aside (omitted), and how many lines the box holds at its largest size and at its
    smallest (mirrors measureCardText in js/renderer.js, which the app checks before it exports:
    Pillow's metrics are close to the browser's, not the same)."""
    draw = ImageDraw.Draw(Image.new("RGBA", (1, 1)))
    result = []
    for box in _fitted_text_boxes(model):
        y, max_h, max_size, min_size = box["y"], box["max_h"], box["max_size"], box["min_size"]
        font, lines, lh, shown, tight = _layout_fitted_box(draw, box)
        count = _lines_with_text(lines)
        # Above the smallest size the whole text must fit the box; at the smallest, lines print
        # while they end at most 6 px below it (as _layout_fitted_text)
        full_lh, min_lh = int(round(max_size * 1.15)), int(round(min_size * 1.15))
        capacity_full = max_h // full_lh
        capacity_min = 0
        while not y + capacity_min * min_lh + min_lh > y + max_h + 6:
            capacity_min += 1
        omitted = sum(1 for line in lines[shown:count] for ch in line if not ch.isspace())
        result.append(
            dict(key=box["key"], size=font.size, tight=tight, maxSize=max_size, minSize=min_size, lines=count,
                 lost=max(0, count - shown), omitted=omitted, capacityFull=capacity_full,
                 capacityMin=capacity_min, shrink=box["shrink"])
        )
    return result


# Spell/Trap header "[ Spell Card (icon) ]", matched to reference cards (mirrors
# LAYOUT_CONFIG.spellTrapHeader in js/renderer.js). All values in card pixels.
_ST_HEADER = {
    "right_x": 733,      # right edge of "]"
    "baseline_y": 184,
    "font_size": 40,
    "tracking": 1,       # extra space between letters
    "word_gap": 16,      # extra space between words, on top of tracking
    "bracket_gap": 8,    # space inside "[" and, without an icon, before "]"
    "icon_size": 42,
    "icon_gap": 6,       # header text to icon
    "closing_gap": 3,    # icon to "]"
    "icon_y": 151,
    # Leftmost x of "[": as far from the card's left edge as "]" is from its right edge. Longer
    # header words are narrowed to fit
    "left_x": 80,
}


def _draw_squeezed_words(
    canvas: Image.Image, draw: ImageDraw.ImageDraw, words: list[str], x: float, y: int, font, squeeze: float
) -> float:
    """Draws header words from x on baseline y, spaced as _draw_spell_trap_header spaces them and
    narrowed by squeeze (on a strip, as the browser scales its canvas), and returns the width drawn."""
    cfg = _ST_HEADER
    pad = 4
    boxes = [
        draw.textbbox((0, 0), run, font=run_font, anchor="ls") for w in words for run, run_font in _font_runs(w, font)
    ]
    top, bottom = min(b[1] for b in boxes), max(b[3] for b in boxes)
    width = sum(
        sum(_text_length(draw, ch, font) for ch in w) + cfg["tracking"] * (len(w) - 1) for w in words
    ) + (cfg["word_gap"] + cfg["tracking"]) * (len(words) - 1)
    strip = Image.new("RGBA", (math.ceil(width) + 2 * pad, bottom - top + 2 * pad), (0, 0, 0, 0))
    sdraw = ImageDraw.Draw(strip)
    origin_y = pad - top
    sx: float = pad
    for i, word in enumerate(words):
        if i:
            sx += cfg["word_gap"] + cfg["tracking"]
        for j, ch in enumerate(word):
            if j:
                sx += cfg["tracking"]
            _draw_text(sdraw, (sx, origin_y), ch, font, "#111111", "ls")
            sx += _text_length(draw, ch, font)
    narrowed = strip.resize((max(1, round(strip.width * squeeze)), strip.height), Image.Resampling.LANCZOS)
    canvas.alpha_composite(narrowed, (round(x - pad * squeeze), y - origin_y))
    return width * squeeze


def _draw_spell_trap_header(canvas: Image.Image, draw: ImageDraw.ImageDraw, header_text: str, icon_img) -> None:
    """Draws "[ Spell Card (icon) ]" letter by letter so tracking and gaps match the reference
    cards. Without words, the brackets go around the icon alone; without words or icon, nothing is
    drawn. Words too long for the card are narrowed to start at left_x; brackets and icon keep
    their size (mirrors drawSpellTrapHeader in js/renderer.js)."""
    cfg = _ST_HEADER
    font = get_font("type_bold", cfg["font_size"])
    # Printed as written: the fonts draw capitals full height and lower case as small caps
    words = header_text.strip().strip("[]").split()
    if not words and icon_img is None:
        return

    def word_width(word: str) -> float:
        return sum(_text_length(draw, ch, font) for ch in word) + cfg["tracking"] * (len(word) - 1)

    open_w = draw.textlength("[", font=font)
    close_w = draw.textlength("]", font=font)
    words_w = sum(word_width(w) for w in words) + (cfg["word_gap"] + cfg["tracking"]) * max(0, len(words) - 1)
    tail_w = (cfg["icon_gap"] + cfg["icon_size"] + cfg["closing_gap"]) if icon_img is not None else cfg["bracket_gap"]
    # Words that would push "[" left of left_x are narrowed, letters and gaps alike
    fixed_w = open_w + cfg["bracket_gap"] + tail_w + close_w
    squeeze = min(1.0, (cfg["right_x"] - cfg["left_x"] - fixed_w) / words_w) if words_w > 0 else 1.0
    x = cfg["right_x"] - (open_w + cfg["bracket_gap"] + words_w * squeeze + tail_w + close_w)
    y = cfg["baseline_y"]

    draw.text((x, y), "[", font=font, fill="#111111", anchor="ls")
    x += open_w + cfg["bracket_gap"]
    if squeeze < 1:
        x += _draw_squeezed_words(canvas, draw, words, x, y, font, squeeze)
    else:
        for i, word in enumerate(words):
            if i:
                x += cfg["word_gap"] + cfg["tracking"]
            for j, ch in enumerate(word):
                if j:
                    x += cfg["tracking"]
                _draw_text(draw, (x, y), ch, font, "#111111", "ls")
                x += _text_length(draw, ch, font)
    if icon_img is not None:
        x += cfg["icon_gap"]
        size = cfg["icon_size"]
        icon = icon_img.resize((size, size), Image.Resampling.LANCZOS)
        canvas.paste(icon, (int(round(x)), cfg["icon_y"]), icon)
        x += size + cfg["closing_gap"]
    else:
        x += cfg["bracket_gap"]
    draw.text((x, y), "]", font=font, fill="#111111", anchor="ls")


def render_card_image(model: dict[str, Any], watermark: dict[str, Any] | None = None) -> Image.Image:
    """Renders a CardRenderModel dict into an 813x1185 RGBA Pillow Image."""
    watermark = watermark or {}
    frame_type = model.get("frameType", "effect")
    category = model.get("cardCategory")
    is_monster = category == "monster"
    is_skill = category == "skill"
    is_pendulum = bool(model.get("isPendulum"))
    title_color, passcode_color, set_code_color = _FRAME_STYLES.get(frame_type, _DEFAULT_STYLE)

    canvas = Image.new("RGBA", (CARD_WIDTH, CARD_HEIGHT), (18, 18, 18, 255))

    # 1. Artwork layer (x=92, y=214, w=629, h=622)
    artwork = load_artwork_image(model.get("artworkUrl", ""), model.get("artworkFallbackUrl", ""))
    if artwork is not None:
        # Pendulum artwork also covers the Pendulum box, so the window shows its top part, as on real cards
        _draw_cover_image(
            canvas, artwork, *(_PEND_ART if is_pendulum else (92, 214, 629, 622)), align_top=is_pendulum
        )

    # 2. Frame layer
    frame_img = get_frame_image(frame_type, model.get("linkArrows"))
    canvas.paste(frame_img, (0, 0), frame_img)
    if frame_type == "link":
        _paste_link_rating(canvas, model)

    # 3. Attribute & Level / Spell-Trap icons
    attr_img = get_attribute_image(model.get("attribute", ""))
    if attr_img is not None:
        attr_resized = attr_img.resize((ATTR_SIZE, ATTR_SIZE), Image.Resampling.LANCZOS)
        canvas.paste(attr_resized, (ATTR_X, ATTR_Y), attr_resized)

    draw = ImageDraw.Draw(canvas)
    attr_label = model.get("attributeLabel") or model.get("attribute") or ""
    if attr_label:
        attr_font = get_font("attribute", ATTR_LABEL_FONT_SIZE)
        draw.text((ATTR_X + ATTR_SIZE / 2, ATTR_Y + ATTR_LABEL_OFFSET_Y), str(attr_label).strip().upper(), font=attr_font, fill="#ffffff", anchor="mm")

    if is_monster:
        level = int(model.get("level") or 0)
        is_rank = model.get("levelStyle") == "rank"
        star_img = get_icon_image("dark-synchro" if frame_type == "dark-synchro" else "rank" if is_rank else "level")
        from_left = is_rank or model.get("levelSide") == "left"
        if star_img is not None and level > 0:
            star_resized = star_img.resize((46, 46), Image.Resampling.LANCZOS)
            for i in range(min(level, 13 if is_rank else 12)):
                # Rank stars, and a Dark Synchro's Level stars on the left, run left to right from the
                # left edge; other Level stars right to left
                sx = 83 + i * (46 + 5) if from_left else 730 - 46 - i * (46 + 5)
                canvas.paste(star_resized, (sx, 148), star_resized)
    elif is_skill or category == "token":
        pass  # no attribute, Level or header (Skill: the type line goes in the text box; non-monster Token: none)
    else:
        header_text = model.get("typeLine") or model.get("spellTrapHeader") or ""
        icon_key = model.get("spellTrapIcon")
        icon_img = get_icon_image(icon_key) if icon_key else None
        # Empty words keep the brackets around a chosen icon; with no icon either, nothing prints
        _draw_spell_trap_header(canvas, draw, header_text, icon_img)

    # 4. Optional subtle effect-box watermark logo
    if watermark.get("effectLogo"):
        logo = get_effect_logo_image()
        if logo is not None:
            size = 185
            logo_resized = logo.resize((size, size), Image.Resampling.LANCZOS)
            alpha = logo_resized.getchannel("A").point(lambda a: int(a * 0.065))
            logo_resized.putalpha(alpha)
            canvas.paste(logo_resized, (int(406.5 - size / 2), int(1001 - size / 2)), logo_resized)

    # 4b. Pendulum box: scales in the side columns, Pendulum Effect in the middle
    if is_pendulum:
        # Left and right Scales can be edited apart; models without them use the shared pendScale
        shared_scale = model.get("pendScale")
        scale_font = get_font("pendulum_scale", _PEND_SCALE_SIZE)
        for sx, key in zip(_PEND_SCALE_X, ("pendScaleLeft", "pendScaleRight")):
            scale = model.get(key)
            if scale is None:
                scale = shared_scale
            if scale is not None:
                draw.text((sx, _PEND_SCALE_Y), str(scale), font=scale_font, fill="#111111", anchor="ms")
        if model.get("pendDesc"):
            _draw_fitted_text(draw, _fitted_text_boxes(model)[0])

    # 5. Text layer
    # Name and type line print as written (capitals full height, lower case as small caps)
    title_font = get_font("title", 80)
    _draw_compressed_text(canvas, model.get("name", ""), 60, 114, 618, title_font, title_color, anchor="ls")

    # Type line and the Effect text box below it. An empty type line leaves its row to the text box
    box = _fitted_text_boxes(model)[-1]
    if _prints_type_line(model):
        box_top = _PEND_EFFECT_Y if is_pendulum else _EFFECT_BOX[1]
        type_font = get_font("type_bold", 30)
        baseline_y = box_top + round(30 * 0.78)
        _draw_compressed_text(
            canvas, model["typeLine"], box["x"], baseline_y, box["width"], type_font, "#111111", anchor="ls"
        )
    _draw_fitted_text(draw, box)

    if is_monster:
        stats_font = get_font("type_bold", 30)
        if model.get("atk") is not None:
            draw.text((510, 1106), str(model["atk"]), font=stats_font, fill="#111111", anchor="ls")
        if model.get("def") is not None:
            draw.text((676, 1106), str(model["def"]), font=stats_font, fill="#111111", anchor="ls")

    # Bottom row from the left: the passcode (Skill cards have none), then on Pendulum frames the
    # edition, each narrowed to its width, 24 px apart (mirrors renderTextLayer in js/renderer.js)
    is_link = frame_type == "link"
    edition = str(model.get("edition") or "")
    # Custom text prints as typed, even when it reads like a standard edition
    edition_is_custom = bool(model.get("editionIsCustom"))
    row_x = 44.0
    if model.get("passcode") and not is_skill:
        passcode_font = get_font("small_print", 23)
        passcode_w = 150 if is_pendulum else 240
        row_x += 24 + _draw_compressed_text(
            canvas, str(model["passcode"]), row_x, 1150, passcode_w, passcode_font, passcode_color
        )
    if is_pendulum and edition:
        row_x += 24 + _draw_edition(canvas, edition, row_x, 1150, 240, passcode_color, edition_is_custom)

    # Set code, right-aligned between the artwork and the text box (Link frames: between the bottom
    # and bottom-right Link Arrows; Pendulum frames: in the text box, on the ATK line), and the
    # edition under the left edge of the artwork (Link frames: right of the bottom-left Link Arrow)
    if model.get("setCode"):
        set_font = get_font("small_print", 22)
        if is_pendulum:
            _draw_compressed_text(canvas, str(model["setCode"]), 66, 1106, 300, set_font, set_code_color)
        else:
            set_x, set_w = (664, 209) if is_link else (728, 300)
            _draw_compressed_text(
                canvas, str(model["setCode"]), set_x, 872, set_w, set_font, set_code_color, anchor="rs"
            )
    if edition and not is_pendulum:
        edition_x, edition_w = (150, 205) if is_link else (85, 300)
        _draw_edition(canvas, edition, edition_x, 872, edition_w, set_code_color, edition_is_custom)

    # 6. Proxy watermark text: a card's own text replaces the global one, and an empty one hides it
    wm_text = model.get("watermarkText")
    if wm_text is None:
        wm_text = watermark.get("text")
    wm_text = _single_line(wm_text or "").strip()
    wm_mode = watermark.get("mode", "none")
    if wm_text and wm_mode == "bottom":
        wm_font = get_font("small_print", 19)
        wm_color = "#141414" if passcode_color == "#111111" else "#ffffff"
        # Drawn on its own layer and blended in at 88%, as the browser does. Narrowed to 460 px, or
        # to what the bottom row leaves free
        overlay = Image.new("RGBA", canvas.size, (0, 0, 0, 0))
        _draw_compressed_text(overlay, wm_text, 772, 1150, min(460, 772 - row_x), wm_font, wm_color, anchor="rs")
        overlay.putalpha(overlay.getchannel("A").point(lambda a: int(a * 0.88)))
        canvas = Image.alpha_composite(canvas, overlay)
    elif wm_text and wm_mode == "diagonal":
        wm_font = get_font("type_bold", 34)
        # Narrowed to 680 px before it turns, as the browser does, so a long text keeps both ends
        overlay = Image.new("RGBA", canvas.size, (0, 0, 0, 0))
        _draw_compressed_text(overlay, wm_text, CARD_WIDTH // 2, 525, 680, wm_font, (255, 255, 255, 122), anchor="mm")
        rotated = overlay.rotate(35, center=(CARD_WIDTH // 2, 525), resample=Image.Resampling.BICUBIC)
        canvas = Image.alpha_composite(canvas, rotated)

    return canvas


def apply_bleed(img: Image.Image, bleed_px: int) -> Image.Image:
    """Extends the outer border of a card image by bleed_px on all 4 sides."""
    if bleed_px <= 0:
        return img
    src = img.convert("RGB")
    w, h = src.size
    out = Image.new("RGB", (w + 2 * bleed_px, h + 2 * bleed_px), (0, 0, 0))

    inset = 4
    pad = bleed_px + inset
    span_w = w - 2 * inset
    span_h = h - 2 * inset

    # 4 corners
    out.paste(src.crop((inset, inset, inset + 1, inset + 1)).resize((pad, pad)), (0, 0))
    out.paste(src.crop((w - 1 - inset, inset, w - inset, inset + 1)).resize((pad, pad)), (bleed_px + w - inset, 0))
    out.paste(src.crop((inset, h - 1 - inset, inset + 1, h - inset)).resize((pad, pad)), (0, bleed_px + h - inset))
    out.paste(
        src.crop((w - 1 - inset, h - 1 - inset, w - inset, h - inset)).resize((pad, pad)),
        (bleed_px + w - inset, bleed_px + h - inset),
    )

    # 4 edges
    out.paste(src.crop((inset, inset, w - inset, inset + 1)).resize((span_w, pad)), (pad, 0))
    out.paste(src.crop((inset, h - 1 - inset, w - inset, h - inset)).resize((span_w, pad)), (pad, bleed_px + h - inset))
    out.paste(src.crop((inset, inset, inset + 1, h - inset)).resize((pad, span_h)), (0, pad))
    out.paste(src.crop((w - 1 - inset, inset, w - inset, h - inset)).resize((pad, span_h)), (bleed_px + w - inset, pad))

    # Center card
    out.paste(src, (bleed_px, bleed_px))
    return out
