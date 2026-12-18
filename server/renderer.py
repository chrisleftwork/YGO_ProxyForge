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

from . import assets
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
    LosslessAssetsUnavailableError,
    normalize_asset_mode,
    resolve_asset_path,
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
# A styled monster's title background is independent of its semantic frame color.
_COMPOSITION_TITLE_COLORS = {
    "raviel": "#ffffff",
    "uria": "#ffffff",
    "hamon": "#ffffff",
    "zarc": "#111111",
    "rebirth": "#111111",
}

# Attribute orb and its label, matched to real card scans (mirrors LAYOUT_CONFIG.attribute in js/renderer.js)
ATTR_X, ATTR_Y, ATTR_SIZE = 680, 53, 77
ATTR_LABEL_OFFSET_Y = 14  # label centre below the orb's top edge
ATTR_LABEL_FONT_SIZE = 12
ATTR_LABEL_MAX_WIDTH = 80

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

# ---------------------------------------------------------------------------------------------
# C05 v1 card composition, as the local server needs it: the composition fields of a model a page
# sends (validate_composition_model), the C04 sources a front needs (composition_sources) and the
# star geometry. Mirrors the C05 section of js/model.js; the two must give the same answers.
# ---------------------------------------------------------------------------------------------

LINK_MARKER_ORDER = LINK_ARROW_ORDER
FRAME_STYLE_KEYS = ("auto", "raviel", "uria", "hamon", "zarc", "rebirth")
BORDER_KEYS = ("normal", "foil", "platinum")
EXTRA_ATTRIBUTE_KEYS = ("LAUGH", "MAGIC", "BOSS-1", "BOSS-2", "BOSS-3", "BOSS-START")
ATTRIBUTE_KEYS = ("DARK", "LIGHT", "EARTH", "WATER", "FIRE", "WIND", "DIVINE", "SPELL", "TRAP") + EXTRA_ATTRIBUTE_KEYS
SPELL_TRAP_ICON_KEYS = ("quick-play", "continuous", "equip", "field", "ritual", "counter")
# The icons each category can print (SPELL_TRAP_ICONS_BY_CATEGORY in js/model.js): an icon its
# category cannot take (a Field Trap) is a dormant choice and draws nothing
SPELL_TRAP_ICONS_BY_CATEGORY = {
    "spell": ("quick-play", "continuous", "equip", "field", "ritual"),
    "trap": ("continuous", "counter"),
}
PENDULUM_SIZES = ("large", "medium", "small")
PENDULUM_SIZE_OFFSETS = {"large": 0, "medium": 24, "small": 48}
MAX_LEVEL = 13
MAX_MANUAL_LINK_RATING = 8
LINK_MARKER_RECTS = {
    "TL": (55, 175, 100, 100),
    "T": (323, 165, 170, 80),
    "TR": (655, 175, 100, 100),
    "L": (45, 442, 70, 170),
    "R": (700, 442, 70, 170),
    "BL": (55, 775, 100, 100),
    "B": (323, 810, 170, 80),
    "BR": (655, 775, 100, 100),
}
REQUIRED_ASSET_UNAVAILABLE = "required_asset_unavailable"


class CompositionModelError(ValueError):
    """A model whose composition fields break C05 (a bad request): field is the model key, reason one
    of 'type', 'range', 'not-integer', 'duplicate', 'order', 'overlap', 'rating-zero-lit',
    'rating-with-lit'."""

    def __init__(self, field: str, reason: str):
        super().__init__(f"Invalid composition value for {field}: {reason}")
        self.field = field
        self.reason = reason


class RequiredSourceUnavailableError(RuntimeError):
    """A source a front needs (C04 assetId) is not in the installed inventory or cannot be used. The
    card is not drawn: nothing (no Effect frame, blank frame or other finish) stands in for it."""

    code = REQUIRED_ASSET_UNAVAILABLE

    def __init__(self, asset_id: str, reason: str = "missing"):
        super().__init__(f"Required card image {asset_id} is unavailable ({reason}).")
        self.asset_id = asset_id
        self.reason = reason


def _is_int(value: Any) -> bool:
    return isinstance(value, int) and not isinstance(value, bool)


def _markers(value: Any, field: str) -> list[str]:
    """A marker array of a model: known codes, no repeats, in C05 order (legacy None is empty)."""
    if value is None:
        return []
    if not isinstance(value, (list, tuple)) or any(c not in LINK_MARKER_ORDER for c in value):
        raise CompositionModelError(field, "type")
    if len(set(value)) != len(value):
        raise CompositionModelError(field, "duplicate")
    ordered = [c for c in LINK_MARKER_ORDER if c in value]
    if ordered != list(value):
        raise CompositionModelError(field, "order")
    return ordered


def _check_choice(model: dict[str, Any], key: str, allowed) -> None:
    """A choice field: absent or null keeps its legacy default, anything else must be allowed."""
    value = model.get(key)
    if value is not None and value not in allowed:
        raise CompositionModelError(key, "range")


def validate_composition_model(model: dict[str, Any]) -> None:
    """Checks the composition fields of a rendered model (C05 v1) before anything is drawn. A field a
    model leaves out keeps its legacy meaning (Auto style, normal border, no hidden markers, large
    Pendulum box), so models from older pages draw as before. Level, Rank and Pendulum Scales are
    integers 0..13 or absent; Link markers are known codes in order, lit and hidden disjoint; with no
    lit marker the rating is 0, with any it is 1..8.

    Raises CompositionModelError (a ValueError) naming the field."""
    if not isinstance(model, dict):
        raise CompositionModelError("model", "type")
    frame = model.get("frameType")
    category = model.get("cardCategory")
    if category is not None and category not in ("monster", "spell", "trap", "skill", "token"):
        raise CompositionModelError("cardCategory", "range")
    if frame is not None:
        if not isinstance(frame, str):
            raise CompositionModelError("frameType", "type")
        if frame != "link" and (frame not in FRAME_FILES or "/" in frame):
            raise CompositionModelError("frameType", "range")
        expected_category = (
            "spell" if frame in ("spell", "spell-icon") else
            "trap" if frame in ("trap", "trap-icon") else
            "skill" if frame == "skill" else
            "token" if frame == "token-no-stats" else "monster"
        )
        if category is not None and category != expected_category:
            raise CompositionModelError("cardCategory", "range")
    for key in ("isPendulum", "isNormalMonster"):
        if model.get(key) is not None and not isinstance(model[key], bool):
            raise CompositionModelError(key, "type")
    if frame is not None:
        if model.get("isPendulum") is not None and model["isPendulum"] != frame.startswith("pendulum-"):
            raise CompositionModelError("isPendulum", "range")
        if model.get("isNormalMonster") is True and frame not in ("normal", "pendulum-normal"):
            raise CompositionModelError("isNormalMonster", "range")
    _check_choice(model, "levelStyle", ("level", "rank"))
    if frame is not None and model.get("levelStyle") is not None:
        expected_level = "rank" if frame in ("xyz", "pendulum-xyz") else "level"
        if model["levelStyle"] != expected_level:
            raise CompositionModelError("levelStyle", "range")
    _check_choice(model, "frameStyle", FRAME_STYLE_KEYS)
    _check_choice(model, "border", BORDER_KEYS)
    _check_choice(model, "levelSide", ("left", "right"))
    _check_choice(model, "pendulumSize", PENDULUM_SIZES)
    attribute = model.get("attribute")
    if attribute not in (None, ""):
        if not isinstance(attribute, str):
            raise CompositionModelError("attribute", "type")
        if attribute.upper() not in ATTRIBUTE_KEYS:
            raise CompositionModelError("attribute", "range")
    for key in ("level", "pendScaleLeft", "pendScaleRight", "pendScale"):
        value = model.get(key)
        if value is None:
            continue
        if not _is_int(value):
            raise CompositionModelError(key, "not-integer" if isinstance(value, float) else "type")
        if not 0 <= value <= MAX_LEVEL:
            raise CompositionModelError(key, "range")
    icon = model.get("spellTrapIcon")
    if icon not in (None, "") and icon not in SPELL_TRAP_ICON_KEYS:
        raise CompositionModelError("spellTrapIcon", "range")
    for key in ("atk", "def"):
        value = model.get(key)
        if value is not None and not isinstance(value, str) and not _is_int(value) and not (
            isinstance(value, float) and math.isfinite(value)
        ):
            raise CompositionModelError(key, "type")
    lit = _markers(model.get("linkArrows"), "linkArrows")
    hidden = _markers(model.get("hiddenLinkArrows"), "hiddenLinkArrows")
    if frame != "link":
        if lit or hidden or model.get("linkRating") is not None:
            field = "linkArrows" if lit else "hiddenLinkArrows" if hidden else "linkRating"
            raise CompositionModelError(field, "range")
        return
    if set(lit) & set(hidden):
        raise CompositionModelError("hiddenLinkArrows", "overlap")
    rating = model.get("linkRating")
    if rating is None and lit and not hidden:
        return  # legacy model: the frame prints its own count
    if not _is_int(rating):
        raise CompositionModelError("linkRating", "not-integer")
    if not lit and rating != 0:
        raise CompositionModelError("linkRating", "rating-zero-lit")
    if lit and rating == 0:
        raise CompositionModelError("linkRating", "rating-with-lit")
    if lit and not 1 <= rating <= MAX_MANUAL_LINK_RATING:
        raise CompositionModelError("linkRating", "range")


def pendulum_geometry(size: str | None = None) -> dict[str, tuple[int, int, int, int]]:
    """The C05 art and Pendulum Effect boxes, matching pendulumGeometry in js/model.js."""
    d = PENDULUM_SIZE_OFFSETS.get(size, 0)
    ax, ay, aw, ah = _PEND_ART
    tx, ty, tw, th = _PEND_TEXT
    return {"art": (ax, ay, aw, ah + d), "pendDesc": (tx, ty + d, tw, th - d)}


def star_rects(model: dict[str, Any]) -> list[tuple[int, int, int, int]]:
    """The Level/Rank star rectangles a model prints (C05): none for null or 0, at most 13, right to
    left from x=684, or left to right from x=83 for Rank and a left Dark Synchro (starRects in
    js/model.js)."""
    if model.get("cardCategory") != "monster" or model.get("frameType") == "link":
        return []
    level = model.get("level")
    if not _is_int(level) or level < 1:
        return []
    n = min(level, MAX_LEVEL)
    from_left = model.get("levelStyle") == "rank" or model.get("levelSide") == "left"
    return [((83 + 51 * i) if from_left else (684 - 51 * i), 148, 46, 46) for i in range(n)]


def link_draw_mode(model: dict[str, Any]) -> str | None:
    """'baked' (stock frame for the lit set, donor for a manual rating), 'layered' (marker-free base,
    a sprite per visible marker and the independent digit: hidden markers, zero lit or a frame style),
    or None for other frames (linkDrawMode in js/model.js)."""
    if model.get("frameType") != "link":
        return None
    lit = [c for c in LINK_MARKER_ORDER if c in (model.get("linkArrows") or ())]
    hidden = [c for c in LINK_MARKER_ORDER if c in (model.get("hiddenLinkArrows") or ())]
    style = model.get("frameStyle") or "auto"
    return "baked" if lit and not hidden and style == "auto" else "layered"


def _link_rating_of(model: dict[str, Any], lit: list[str]) -> int:
    rating = model.get("linkRating")
    if not lit:
        return 0
    return rating if _is_int(rating) and 1 <= rating <= MAX_MANUAL_LINK_RATING else len(lit)


def link_rating_donor_codes(model: dict[str, Any]) -> list[str] | None:
    """The marker codes of the stock frame whose digit a baked Link with a manual rating borrows."""
    if link_draw_mode(model) != "baked":
        return None
    lit = [c for c in LINK_MARKER_ORDER if c in (model.get("linkArrows") or ())]
    rating = _link_rating_of(model, lit)
    return None if rating == len(lit) else list(LINK_MARKER_ORDER[:rating])


def frame_source_id(model: dict[str, Any]) -> str:
    """The frame surface source of a model (frameSourceId in js/model.js)."""
    frame_type = model.get("frameType") or "effect"
    category = model.get("cardCategory")
    style = (model.get("frameStyle") or "auto") if category == "monster" else "auto"
    link = link_draw_mode(model)
    size = model.get("pendulumSize") or "large"
    is_pendulum = bool(model.get("isPendulum"))
    if style != "auto":
        layout = "link" if link else "pendulum" if is_pendulum else "monster"
        suffix = f"/{size}" if is_pendulum and size != "large" else ""
        return f"frame:style/{style}/{layout}{suffix}"
    if link == "baked":
        return "frame:link/" + "-".join(c for c in LINK_MARKER_ORDER if c in model.get("linkArrows"))
    if link == "layered":
        return "frame:link/base"
    if is_pendulum and size != "large":
        return f"frame:{frame_type}/{size}"
    return f"frame:{frame_type}"


def composition_draw_plan(model: dict[str, Any], watermark: dict[str, Any] | None = None) -> dict[str, Any]:
    """The draw plan of a model (compositionDrawPlan in js/model.js): the source of every pass and
    where it goes. Hidden markers, zero stars, no attribute and the normal border draw nothing."""
    validate_composition_model(model)
    link = link_draw_mode(model)
    lit = [c for c in LINK_MARKER_ORDER if c in (model.get("linkArrows") or ())]
    hidden = [c for c in LINK_MARKER_ORDER if c in (model.get("hiddenLinkArrows") or ())]
    markers = []
    digit = None
    if link == "layered":
        for code in LINK_MARKER_ORDER:
            if code in hidden:
                continue
            state = "on" if code in lit else "off"
            markers.append({"code": code, "state": state, "assetId": f"marker:link/{code}/{state}",
                            "rect": LINK_MARKER_RECTS[code]})
        digit = {"assetId": f"icon:link-rating/{_link_rating_of(model, lit)}", "rect": _LINK_RATING_BOX}
    donor = link_rating_donor_codes(model)
    attribute = str(model.get("attribute") or "").upper()
    stars = star_rects(model)
    if not stars:
        star_id = None
    elif model.get("frameType") == "dark-synchro":
        star_id = "icon:dark-synchro"
    else:
        star_id = "icon:rank" if model.get("levelStyle") == "rank" else "icon:level"
    icon = model.get("spellTrapIcon")
    fits = icon in SPELL_TRAP_ICONS_BY_CATEGORY.get(model.get("cardCategory"), ())
    border = model.get("border") or "normal"
    return {
        "frame": frame_source_id(model),
        "donor": {"assetId": "frame:link/" + "-".join(donor), "rect": _LINK_RATING_BOX} if donor else None,
        "markers": markers,
        "digit": digit,
        "border": None if border == "normal" else f"border:{border}",
        "attribute": {"assetId": f"attribute:{attribute}", "rect": (ATTR_X, ATTR_Y, ATTR_SIZE, ATTR_SIZE)}
        if attribute in ATTRIBUTE_KEYS
        else None,
        "stars": {"assetId": star_id, "rects": stars} if star_id else None,
        "spellTrapIcon": f"icon:{icon}" if fits else None,
        "logo": "logo:effect" if (watermark or {}).get("effectLogo") else None,
    }


def composition_source_entries(model: dict[str, Any], watermark: dict[str, Any] | None = None) -> list[tuple[str, str]]:
    """The C04 sources a front needs with the part each one is, (asset ID, role), in requirement
    order, each once (compositionSourceEntries in js/model.js). Roles: frame, donor, marker, digit,
    border, attribute, stars, icon (Spell/Trap) and logo."""
    plan = composition_draw_plan(model, watermark)
    entries = [
        (plan["frame"], "frame"),
        (plan["donor"] and plan["donor"]["assetId"], "donor"),
        *((m["assetId"], "marker") for m in plan["markers"]),
        (plan["digit"] and plan["digit"]["assetId"], "digit"),
        (plan["border"], "border"),
        (plan["attribute"] and plan["attribute"]["assetId"], "attribute"),
        (plan["stars"] and plan["stars"]["assetId"], "stars"),
        (plan["spellTrapIcon"], "icon"),
        (plan["logo"], "logo"),
    ]
    out: dict[str, str] = {}
    for asset_id, role in entries:
        if asset_id and asset_id not in out:
            out[asset_id] = role
    return list(out.items())


def composition_sources(model: dict[str, Any], watermark: dict[str, Any] | None = None) -> list[str]:
    """The C04 source IDs a front needs, in requirement order, each once (compositionSources in
    js/model.js)."""
    return [asset_id for asset_id, _ in composition_source_entries(model, watermark)]


_LOCK = threading.Lock()
_HTTP_SESSION = requests.Session()
_HTTP_SESSION.headers.update({"User-Agent": "YGO-ProxyForge-Local/1.0"})


def _asset_path(rel_path: str) -> Path:
    return ASSETS_DIR / rel_path


def _load_in_mode(loader, rel: str, asset_mode: str):
    """loader(path) for rel as resolved in asset_mode; loaders cache by that resolved path. A lossless
    master that fails to open raises LosslessAssetsUnavailableError instead of whatever it raised."""
    resolved = resolve_asset_path(rel, asset_mode)
    if resolved == rel:
        return loader(rel)
    try:
        return loader(resolved)
    except Exception as exc:
        raise LosslessAssetsUnavailableError(f"Could not open the lossless asset {resolved!r}: {exc}") from exc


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


def prepare_source(kind: str, native: Image.Image) -> Image.Image:
    """A pack image as assets.decode read it, made ready to draw: a frame at card size with its artwork
    window cleared, a back at card size, anything else as it is."""
    if kind == "frame":
        return _ensure_frame_transparency(native.resize((CARD_WIDTH, CARD_HEIGHT), Image.Resampling.LANCZOS))
    if kind == "back":
        return native.convert("RGB").resize((CARD_WIDTH, CARD_HEIGHT), Image.Resampling.LANCZOS)
    return native


def load_composition_source(asset_id: str, asset_mode: str = "standard") -> Image.Image:
    """The image of a C04 source in asset_mode: frames (a Link base and frame style surfaces too) at
    card size with the artwork window cleared; attributes, icons, Link markers, rating digits and
    border finishes as they are. A source the installed inventory does not have raises
    RequiredSourceUnavailableError; a lossless master that fails to open raises
    LosslessAssetsUnavailableError (as before). Nothing stands in for a missing source."""
    family = asset_id.partition(":")[0]
    known = family in ("frame", "attribute", "icon", "marker", "border")
    rel = assets.source_rel(asset_id) if known else None
    if not rel:
        raise RequiredSourceUnavailableError(asset_id, "missing")
    return _load_in_mode(_load_frame if family == "frame" else _load_rgba, rel, asset_mode)


def _paste_in_rect(canvas: Image.Image, img: Image.Image, rect) -> None:
    """Draws img over rect ([x, y, w, h]) with source-over alpha, resized to the rect."""
    x, y, w, h = (int(v) for v in rect)
    layer = img if img.size == (w, h) else img.resize((w, h), Image.Resampling.LANCZOS)
    canvas.paste(layer, (x, y), layer)


def _styled_link_rating(img: Image.Image) -> Image.Image:
    """Extract dark rating ink, excluding the approved stock box's panel and printed edges."""
    source = img.convert("RGBA")
    if source.size != (46, 42):
        source = source.resize((46, 42), Image.Resampling.LANCZOS)
    ink = Image.new("RGBA", (46, 42))
    for y in range(8, 33):
        for x in range(8, 38):
            brightest = max(source.getpixel((x, y))[:3])
            alpha = max(0, int((180 - brightest) * 255 / 180 + 0.5))
            ink.putpixel((x, y), (17, 17, 17, alpha))
    return ink


@lru_cache(maxsize=64)
def _load_frame(rel: str) -> Image.Image:
    """The checked frame at the resolved path rel, at card size with its artwork window cleared."""
    return prepare_source("frame", assets.decode(rel, "frame"))


@lru_cache(maxsize=48)
def _load_rgba(rel: str) -> Image.Image:
    """The attribute or icon at the resolved path rel."""
    return assets.decode(rel, "image")


def get_attribute_image(attr: str, asset_mode: str = "standard") -> Image.Image | None:
    rel = ATTRIBUTE_FILES.get((attr or "").upper())
    if not rel:
        return None
    return _load_in_mode(_load_rgba, rel, asset_mode)


def get_icon_image(icon_key: str, asset_mode: str = "standard") -> Image.Image | None:
    rel = ICON_FILES.get((icon_key or "").lower())
    if not rel:
        return None
    return _load_in_mode(_load_rgba, rel, asset_mode)


@lru_cache(maxsize=4)
def get_effect_logo_image() -> Image.Image | None:
    p = _asset_path("LogoDark.png")
    if not p.exists():
        return None
    with Image.open(p) as im:
        return im.convert("RGBA")


def get_back_image(back_mode: str, asset_mode: str = "standard") -> Image.Image | None:
    rel = BACK_FILES.get(back_mode)
    if not rel:
        return None
    return _load_in_mode(_load_back, rel, asset_mode)


@lru_cache(maxsize=4)
def _load_back(rel: str) -> Image.Image:
    """The back at the resolved path rel, at card size."""
    return prepare_source("back", assets.decode(rel, "back"))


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
        px_, py_, pw_, ph_ = pendulum_geometry(model.get("pendulumSize"))["pendDesc"]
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
    validate_composition_model(model)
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


def render_card_image(
    model: dict[str, Any],
    watermark: dict[str, Any] | None = None,
    asset_mode: str = "standard",
    load=None,
    artwork: Image.Image | None = None,
) -> Image.Image:
    """Renders a CardRenderModel dict into an 813x1185 RGBA Pillow Image. asset_mode picks the frame,
    attribute and icon files (resolve_asset_path); it does not change the text layout.

    Raises AssetModeError for an unknown asset_mode, CompositionModelError for composition fields
    that break C05, RequiredSourceUnavailableError for a source the inventory lacks and
    LosslessAssetsUnavailableError if a lossless master fails to open. Every source is loaded before
    anything is drawn (C05 draw order, composition_draw_plan).

    A job passes load, which gives the image it already verified for an asset ID (every one of
    composition_sources, the logo too), and the artwork it has loaded; asset_mode then picks nothing."""
    asset_mode = normalize_asset_mode(asset_mode)
    watermark = watermark or {}
    validate_composition_model(model)
    plan = composition_draw_plan(model, watermark)
    sources = {
        sid: load(sid) if load else load_composition_source(sid, asset_mode)
        for sid in composition_sources(model, watermark)
        if load or sid != "logo:effect"
    }
    frame_type = model.get("frameType", "effect")
    category = model.get("cardCategory")
    is_skill = category == "skill"
    is_pendulum = bool(model.get("isPendulum"))
    title_color, passcode_color, set_code_color = _FRAME_STYLES.get(frame_type, _DEFAULT_STYLE)
    composition_title = _COMPOSITION_TITLE_COLORS.get(model.get("frameStyle")) if category == "monster" else None
    if composition_title is not None:
        title_color = composition_title
        # Style bodies replace the footer background too. Pendulum's set code remains on its
        # light main effect panel rather than on the styled body.
        passcode_color = "#f0f0f0" if composition_title == "#ffffff" else "#111111"
        set_code_color = "#111111" if is_pendulum else passcode_color

    canvas = Image.new("RGBA", (CARD_WIDTH, CARD_HEIGHT), (18, 18, 18, 255))

    # 1. Artwork layer (x=92, y=214, w=629, h=622)
    if artwork is None:
        artwork = load_artwork_image(model.get("artworkUrl", ""), model.get("artworkFallbackUrl", ""))
    if artwork is not None:
        # Pendulum artwork also covers the Pendulum box, so the window shows its top part, as on real cards
        art = pendulum_geometry(model.get("pendulumSize"))["art"] if is_pendulum else (92, 214, 629, 622)
        _draw_cover_image(canvas, artwork, *art, align_top=is_pendulum)

    # 2. Frame layer: the stock frame, a Link lit set, the marker-free Link base or a frame style
    frame_img = sources[plan["frame"]]
    canvas.paste(frame_img, (0, 0), frame_img)

    # 3. Outer border finish (the normal border is the frame's own), Link markers and rating, the
    # Attribute and its label, then the stars or the Spell/Trap header and icon
    if plan["border"]:
        canvas.paste(sources[plan["border"]], (0, 0), sources[plan["border"]])
    if plan["donor"]:
        # A baked Link with a manual rating: the digit box comes from a frame that prints that rating
        x, y, w, h = plan["donor"]["rect"]
        patch = sources[plan["donor"]["assetId"]].crop((x, y, x + w, y + h))
        canvas.paste(patch, (x, y), patch)
    for marker in plan["markers"]:
        _paste_in_rect(canvas, sources[marker["assetId"]], marker["rect"])
    if plan["digit"]:
        digit = sources[plan["digit"]["assetId"]]
        if plan["frame"].startswith("frame:style/"):
            digit = _styled_link_rating(digit)
        _paste_in_rect(canvas, digit, plan["digit"]["rect"])

    draw = ImageDraw.Draw(canvas)
    if plan["attribute"]:
        attr_img = sources[plan["attribute"]["assetId"]]
        attr_resized = attr_img.resize((ATTR_SIZE, ATTR_SIZE), Image.Resampling.LANCZOS)
        canvas.paste(attr_resized, (ATTR_X, ATTR_Y), attr_resized)
        # The label goes with its orb only, once; a prelettered badge carries its own word
        attribute = str(model.get("attribute") or "").upper()
        attr_label = "" if attribute in EXTRA_ATTRIBUTE_KEYS else (model.get("attributeLabel") or attribute)
        if attr_label:
            attr_font = get_font("attribute", ATTR_LABEL_FONT_SIZE)
            label_xy = (ATTR_X + ATTR_SIZE / 2, ATTR_Y + ATTR_LABEL_OFFSET_Y)
            label = str(attr_label).strip().upper()
            # Narrowed to 80 px like the browser's label (C05 max width when separate)
            if draw.textlength(label, font=attr_font) > ATTR_LABEL_MAX_WIDTH:
                _draw_compressed_text(canvas, label, *label_xy, ATTR_LABEL_MAX_WIDTH, attr_font, "#ffffff", anchor="mm")
            else:
                draw.text(label_xy, label, font=attr_font, fill="#ffffff", anchor="mm")

    if plan["stars"]:
        # Rank stars, and a Dark Synchro's Level stars on the left, run left to right from the left
        # edge; other Level stars right to left; up to 13 either way (star_rects)
        star_resized = sources[plan["stars"]["assetId"]].resize((46, 46), Image.Resampling.LANCZOS)
        for sx, sy, _, _ in plan["stars"]["rects"]:
            canvas.paste(star_resized, (sx, sy), star_resized)
    if category in ("spell", "trap"):
        header_text = model.get("typeLine") or model.get("spellTrapHeader") or ""
        icon_img = sources[plan["spellTrapIcon"]] if plan["spellTrapIcon"] else None
        # Empty words keep the brackets around a chosen icon; with no icon either, nothing prints
        _draw_spell_trap_header(canvas, draw, header_text, icon_img)
    # Skill cards and non-monster Tokens print no attribute, Level or header (Skill: the type line goes
    # in the text box)

    # 4. Optional subtle effect-box watermark logo
    if watermark.get("effectLogo"):
        logo = sources["logo:effect"] if load else get_effect_logo_image()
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

    if category == "monster":
        stats_font = get_font("type_bold", 30)
        # Styled non-Link panels leave stat ink to the semantic layout, including Legendary's
        # statless variant. Link's styled surface already carries the ATK and LINK- labels.
        if composition_title is not None and frame_type not in ("link", "legendary"):
            draw.rectangle((65, 1075, 748, 1076), fill="#111111")
            draw.text((506, 1106), "ATK/", font=stats_font, fill="#111111", anchor="rs")
            draw.text((672, 1106), "DEF/", font=stats_font, fill="#111111", anchor="rs")
        if model.get("atk") is not None:
            if composition_title is not None:
                width = 84 if frame_type == "link" else 75
                _draw_compressed_text(canvas, str(model["atk"]), 510, 1106, width, stats_font, "#111111", anchor="ls")
            else:
                draw.text((510, 1106), str(model["atk"]), font=stats_font, fill="#111111", anchor="ls")
        if model.get("def") is not None:
            if composition_title is not None:
                _draw_compressed_text(canvas, str(model["def"]), 676, 1106, 68, stats_font, "#111111", anchor="ls")
            else:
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
