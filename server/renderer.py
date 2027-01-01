from __future__ import annotations

import base64
import hashlib
import io
import json
import logging
import math
from itertools import groupby
import tempfile
import threading
import unicodedata
from collections import OrderedDict, deque
from contextlib import ExitStack, closing
from functools import lru_cache
from pathlib import Path
from types import MappingProxyType
from typing import Any

import requests
from PIL import Image, ImageDraw, ImageFont, ImageChops, ImageColor, ImageFilter

from . import assets
from .art_placement import (
    BACKGROUND_NAME_STRIP_HEIGHT, BACKGROUND_NAME_STRIP_TOP,
    FRAME_REGIONS, IMAGE_MIMES, MAX_SOURCE_BYTES, MAX_SOURCE_PIXELS, OVERFRAME_RECT,
    anchor_for, draw_layer, frame_is_opaque, frame_planning_opacity,
    is_background_frame, is_frame_region_opacity, is_image_source, is_layer_values, is_mode_values, is_opacity,
)
from .typography import (
    OrdinaryTextUnavailable, SMALL_CAPS_ACCENT_STYLE, layout_planned_effect_box, line_capacity, ordinary_face_policy,
    ordinary_small_caps_accent_paint, parse_effect_text, plan_ordinary_roles, resolve_edition,
    small_caps_accent_capital,
)
from .config import (
    SHARED_BORDER_SOURCES,
    PENDULUM_PANEL_SOURCE,
    PENDULUM_BACKGROUND_SOURCES,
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

_LOG = logging.getLogger(__name__)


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
_PEND_SCALE_X = (84, 729)
_STYLED_PEND_SCALE_X = (81, 733)
_PEND_SCALE_SIZE = 57
_PEND_SCALE_INK_DESCENT = 1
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
_PEND_PANEL_TOP = {"large": 737, "medium": 759, "small": 787}
_PEND_TEXT_INSET = {"large": 15, "medium": 16, "small": 19}
# Match the browser 41px gem, 2px gap and 37px digit envelope.
_PEND_SCALE_BASELINE = {"large": 850, "medium": 861, "small": 875}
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

    def __init__(self, field: str, reason: str, message: str | None = None):
        super().__init__(message or f"Invalid composition value for {field}: {reason}")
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


def pendulum_geometry(size: str | None = None, style: str | None = None) -> dict[str, tuple[int, ...] | int]:
    """The C05 art, text and scale geometry, matching pendulumGeometry in js/model.js."""
    size = size if size in PENDULUM_SIZE_OFFSETS else "large"
    ax, ay, aw, ah = _PEND_ART
    panel_top = _PEND_PANEL_TOP[size]
    y = panel_top + _PEND_TEXT_INSET[size]
    return {"art": (ax, ay, aw, ah + PENDULUM_SIZE_OFFSETS[size]),
            "pendDesc": (129, y, 555, 872 - y), "panelTop": panel_top, "scaleBaselineY": _PEND_SCALE_BASELINE[size],
            "scaleCenters": _PEND_SCALE_X if not style or style == "auto" else _STYLED_PEND_SCALE_X}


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
    from_left = model.get("levelStyle") == "rank" or (
        model.get("frameType") == "dark-synchro" and model.get("levelSide") == "left"
    )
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


_BAKED_STAT_FRAMES = {
    "normal", "effect", "fusion", "ritual", "synchro", "xyz", "dark-synchro",
    "token", "obelisk", "slifer", "ra", "legendary-stats", "pendulum-normal",
    "pendulum-effect", "pendulum-fusion", "pendulum-ritual", "pendulum-synchro", "pendulum-xyz",
}
_STATLESS_AUTO_FRAMES = {"skill", "token-no-stats", "legendary"}


def _has_baked_stat_labels(model):
    frame = model.get("frameType")
    return frame == "link" or ((model.get("frameStyle") or "auto") == "auto" and frame in _BAKED_STAT_FRAMES)


def _frame_opacity_protection(model, frame_opacity, region_mode):
    frame = model.get("frameType")
    if frame_opacity >= 1 or frame == "link":
        return None
    styled = (model.get("frameStyle") or "auto") != "auto"
    baked_stats = _has_baked_stat_labels(model)
    stock_statless = not styled and frame in _STATLESS_AUTO_FRAMES
    category = model.get("cardCategory")
    has_independent_ink = (styled and category == "monster") or category in ("spell", "trap")
    needs_rim_pass = region_mode or (has_independent_ink and (model.get("border") or "normal") == "normal")
    if not baked_stats and not stock_statless and not needs_rim_pass:
        return None
    return {
        "frameClip": (28, 28, 757, 1129),
        "inkBands": ((61, 1073, 691, 7), (423, 1081, 259, 28)) if baked_stats else (),
    }


def _protected_frame_ink(plan):
    return bool(plan.get("linkProtection") or plan.get("frameProtection"))


def composition_draw_plan(model: dict[str, Any], watermark: dict[str, Any] | None = None,
                          frame_opacity: float = 1, frame_region_opacity: dict | None = None,
                        background_frame: dict | None = None) -> dict[str, Any]:
    """The draw plan of a model (compositionDrawPlan in js/model.js): the source of every pass and
    where it goes. Hidden markers, zero stars, no attribute and the normal border draw nothing."""
    validate_composition_model(model)
    if not is_opacity(frame_opacity):
        raise CompositionModelError("frameOpacity", "range")
    if frame_region_opacity is not None and not is_frame_region_opacity(frame_region_opacity):
        raise CompositionModelError("frameRegionOpacity", "range")
    if background_frame is not None and not is_background_frame(background_frame):
        raise CompositionModelError("backgroundFrame", "invalid")
    planning_opacity = frame_planning_opacity({"frameOpacity": frame_opacity, "frameRegionOpacity": frame_region_opacity})
    region_mode = frame_region_opacity is not None and planning_opacity < 1
    protected_link = model.get("frameType") == "link" and planning_opacity < 1
    frame_protection = _frame_opacity_protection(model, planning_opacity, region_mode)
    style = model.get("frameStyle") or "auto"
    link = "layered" if protected_link else link_draw_mode(model)
    lit = [c for c in LINK_MARKER_ORDER if c in (model.get("linkArrows") or ())]
    hidden = [c for c in LINK_MARKER_ORDER if c in (model.get("hiddenLinkArrows") or ())]
    markers = []
    digit = None
    if link == "layered":
        for code in LINK_MARKER_ORDER:
            if code in hidden:
                continue
            state = "on" if code in lit else "off"
            family = "link-protected-reference" if protected_link else "link"
            markers.append({"code": code, "state": state, "assetId": f"marker:{family}/{code}/{state}",
                            "rect": LINK_MARKER_RECTS[code]})
        family = "link-rating-glyph" if protected_link else "link-rating"
        digit = {"assetId": f"icon:{family}/{_link_rating_of(model, lit)}", "rect": _LINK_RATING_BOX}
    donor = None if protected_link else link_rating_donor_codes(model)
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
    plan = {
        "frame": ("frame:link/protected-base" if style == "auto" else f"frame:style/{style}/monster")
        if protected_link else frame_source_id(model),
        "donor": {"assetId": "frame:link/" + "-".join(donor), "rect": _LINK_RATING_BOX} if donor else None,
        "markers": markers,
        "digit": digit,
        "border": f"border:{border}" if protected_link or frame_protection or border != "normal" else None,
        "attribute": {"assetId": f"attribute:{attribute}", "rect": (ATTR_X, ATTR_Y, ATTR_SIZE, ATTR_SIZE)}
        if attribute in ATTRIBUTE_KEYS
        else None,
        "stars": {"assetId": star_id, "rects": stars} if star_id else None,
        "spellTrapIcon": f"icon:{icon}" if fits else None,
        "logo": "logo:effect" if (watermark or {}).get("effectLogo") else None,
    }
    if plan["frame"].startswith("frame:style/"):
        plan["styledNameBox"] = f"frame:background/{style}"
    if model.get("isPendulum"):
        plan["pendulumPanel"] = PENDULUM_PANEL_SOURCE
    if border != "normal":
        plan["effectBorder"] = f"border:effect-{border}"
    if background_frame is not None:
        plan["backgroundFrame"] = {
            "frame": f"frame:background/{background_frame['frame']}",
            "border": f"border:{background_frame['border']}",
        }
        body_id = f"border:pendulum-background/{background_frame['frame']}"
        styled_pendulum = model.get("isPendulum") and body_id in PENDULUM_BACKGROUND_SOURCES
        if styled_pendulum or background_frame["frame"].startswith("pendulum-"):
            plan["backgroundFrame"]["pendulumSize"] = (model.get("pendulumSize") or "large") if model.get("isPendulum") else "large"
        if styled_pendulum:
            plan["backgroundFrame"]["body"] = body_id
        if background_frame.get("showNameBox"):
            plan["backgroundFrame"]["showNameBox"] = True
        if "opacity" in background_frame:
            plan["backgroundFrame"]["opacity"] = background_frame["opacity"]
    if frame_protection is not None:
        plan["frameProtection"] = frame_protection
    if region_mode:
        plan["frameRegions"] = {region: frame_region_opacity[region] for region in FRAME_REGIONS}
    if protected_link:
        # The frame surface alone fades; these independent ink sources are
        # requested by the same owner plan as its visible markers and rim.
        link_label = ({"assetId": "icon:link-protected/auto-link-label", "rect": (598, 1080, 118, 30)}
                      if style == "auto" else
                      {"assetId": "icon:link-protected/styled-link-label", "rect": (600, 1080, 120, 30)})
        plan["linkProtection"] = {
            "frameClip": (28, 28, 757, 1129),
            "ink": [
                {"assetId": "icon:link-protected/styled-divider", "rect": (0, 1070, 813, 20)},
                {"assetId": "icon:link-protected/atk-label", "rect": (426, 1080, 82, 30)},
                link_label,
            ],
        }
    return plan


def _artwork_trim_source_id(border):
    return border.replace(":", ":artwork-") if border in ("border:foil", "border:platinum") else None


def composition_source_entries(model: dict[str, Any], watermark: dict[str, Any] | None = None,
                               frame_opacity: float = 1,
                               frame_region_opacity: dict | None = None,
                               background_frame: dict | None = None) -> list[tuple[str, str]]:
    """The C04 sources a front needs with the part each one is, (asset ID, role), in requirement
    order, each once (compositionSourceEntries in js/model.js). Roles: frame, donor, marker, digit,
    border, attribute, stars, icon (Spell/Trap) and logo."""
    plan = composition_draw_plan(model, watermark, frame_opacity, frame_region_opacity, background_frame)
    entries = [
        (plan["frame"], "frame"),
        (plan.get("styledNameBox"), "frame"),
        (plan.get("pendulumPanel"), "border"),
        (plan.get("backgroundFrame", {}).get("frame"), "frame"),
        (plan.get("backgroundFrame", {}).get("body"), "border"),
        (plan.get("backgroundFrame", {}).get("border"), "border"),
        (_artwork_trim_source_id(plan.get("backgroundFrame", {}).get("border")), "border"),
        (plan["donor"] and plan["donor"]["assetId"], "donor"),
        *((m["assetId"], "marker") for m in plan["markers"]),
        (plan["digit"] and plan["digit"]["assetId"], "digit"),
        (plan["border"], "border"),
        (_artwork_trim_source_id(plan["border"]), "border"),
        (plan.get("effectBorder"), "border"),
        *((ink["assetId"], "icon") for ink in plan.get("linkProtection", {}).get("ink", ())),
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


def composition_sources(model: dict[str, Any], watermark: dict[str, Any] | None = None,
                        frame_opacity: float = 1, frame_region_opacity: dict | None = None,
                        background_frame: dict | None = None) -> list[str]:
    """The C04 source IDs a front needs, in requirement order, each once (compositionSources in
    js/model.js)."""
    return [asset_id for asset_id, _ in composition_source_entries(model, watermark, frame_opacity, frame_region_opacity, background_frame)]


_ARTWORK_CACHE_WARNING_LOCK = threading.Lock()
_artwork_cache_warned = False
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


def prepare_source(kind: str, native: Image.Image, *, asset_id: str = "") -> Image.Image:
    """A pack image as assets.decode read it, made ready to draw: a frame at card size with its artwork
    window cleared, a back at card size, anything else as it is."""
    if asset_id.startswith("frame:background/"):
        if native.size != _BACKGROUND_FRAME_SIZE:
            raise assets.SourceError(asset_id, "invalid", "wrong background frame dimensions")
        with native.crop(OVERFRAME_RECT) as body:
            if not assets._visible_frame(body):
                raise assets.SourceError(asset_id, "invalid", "background frame is transparent")
        return native
    if kind == "frame":
        return _ensure_frame_transparency(native.resize((CARD_WIDTH, CARD_HEIGHT), Image.Resampling.LANCZOS))
    if kind == "back":
        return native.convert("RGB").resize((CARD_WIDTH, CARD_HEIGHT), Image.Resampling.LANCZOS)
    return native


# Source aperture coordinates within each 700-row slot in gen_artwork_trims.py.
_ARTWORK_TRIM_SLOT_HEIGHT = 700
_ARTWORK_TRIM_TOP = 160
_ARTWORK_TRIM_SAMPLE_HEIGHT = _ARTWORK_TRIM_SLOT_HEIGHT + 24
_ARTWORK_TRIM_APERTURES = (
    (40, 49, 654, 663),
    (26, 28, 728, 553),
    (26, 28, 728, 553),
    (26, 28, 728, 594),
)
_ARTWORK_TRIM_GROUPS = {"large": 1, "medium": 2, "small": 3}
_BACKGROUND_FRAME_SIZE = (CARD_WIDTH, CARD_HEIGHT + BACKGROUND_NAME_STRIP_HEIGHT)
# tools/gen_pendulum_panels.py packs paper styles, styled finishes and stock finishes.
_PENDULUM_PANEL_RECT = (27, 726, 759, 160)
_PENDULUM_PANEL_BOTTOM = _PENDULUM_PANEL_RECT[1] + _PENDULUM_PANEL_RECT[3]


def _pendulum_panel_rects(size, styled):
    # Match the visible atlas cap, leaving artwork between the top corners.
    left, right = (39, 773) if styled else (47, 766)
    caps = ((64, 751), (65, 749), (67, 747), (69, 745)) if styled else ((68, 746), (69, 745), (70, 744), (71, 743))
    y = {"large": 726, "medium": 747, "small": 775}[size]
    rects = []
    for left_end, right_start in caps[1 if size == "large" else 0:]:
        height = 2 if left_end == caps[-1][0] else 1
        rects += [(left, y, left_end - left, height), (right_start, y, right - right_start, height)]
        y += height
    rects.append((left, y, right - left, _PENDULUM_PANEL_BOTTOM - y))
    return tuple(rects)


def _paint_pendulum_panel(target, atlas, style, pendulum_size, border, position=_PENDULUM_PANEL_RECT[:2]):
    _, _, w, h = _PENDULUM_PANEL_RECT
    size = PENDULUM_SIZES.index(pendulum_size or "large")
    style_slot = FRAME_STYLE_KEYS.index(style or "auto")
    body_slot = style_slot * 3 + size
    with atlas.crop((0, body_slot * h, w, (body_slot + 1) * h)) as body:
        target.alpha_composite(body, position)
    if border in ("border:foil", "border:platinum"):
        finish = 0 if border == "border:foil" else 1
        finish_slot = ((8 if style_slot == 0 else 6) + finish) * 3 + size
        with atlas.crop((0, finish_slot * h, w, (finish_slot + 1) * h)) as finish:
            target.alpha_composite(finish, position)
_ARTWORK_TRIM_CACHE = OrderedDict()
_ARTWORK_TRIM_LOCK = threading.Lock()


def _artwork_trim_coordinate(position, start, end, source_start, source_end):
    corner = 24
    if position < start + corner:
        return source_start + position - start
    if position >= end - corner:
        return source_end + position - end
    return source_start + corner + math.floor(
        (position - start - corner) * (source_end - source_start - 2 * corner) / (end - start - 2 * corner) + 0.5
    )


def _paint_artwork_trim(pixels, samples, group, baked_link, repair_lip, cap=None):
    stride = 4 * CARD_WIDTH
    middle_x, middle_y = 406, 525 - _ARTWORK_TRIM_TOP
    if pixels[middle_y * stride + middle_x * 4 + 3] >= 128:
        return False
    left = right = middle_x
    top = bottom = middle_y
    while left > 40 and pixels[middle_y * stride + (left - 1) * 4 + 3] < 128:
        left -= 1
    while right < 772 and pixels[middle_y * stride + right * 4 + 3] < 128:
        right += 1
    while top > 24 and pixels[(top - 1) * stride + middle_x * 4 + 3] < 128:
        top -= 1
    while bottom < _ARTWORK_TRIM_SLOT_HEIGHT - 8 and pixels[bottom * stride + middle_x * 4 + 3] < 128:
        bottom += 1
    if left <= 40 or right >= 772 or top <= 24 or bottom >= _ARTWORK_TRIM_SLOT_HEIGHT - 8:
        return False

    source_left, source_top, source_right, source_bottom = _ARTWORK_TRIM_APERTURES[group]
    origin = group * _ARTWORK_TRIM_SLOT_HEIGHT
    marker_offset = 4 * _ARTWORK_TRIM_SLOT_HEIGHT * stride
    shadow_offset = 5 * _ARTWORK_TRIM_SLOT_HEIGHT * stride
    first, end = left - 24, right + 24
    columns = [4 * _artwork_trim_coordinate(x, left, right, source_left, source_right)
               for x in range(first, end)]
    for y in range(top - 24, min(bottom + 24, _ARTWORK_TRIM_SLOT_HEIGHT)):
        row = (origin + _artwork_trim_coordinate(y, top, bottom, source_top, source_bottom)) * stride
        start, stop = first, end
        if cap and y + _ARTWORK_TRIM_TOP >= cap[0][1]:
            start = max(first, cap[0][0])
            stop = min(end, cap[1][0] + cap[1][2])
        for x in range(start, stop):
            target = y * stride + x * 4
            sample = row + columns[x - first]
            coverage = samples[sample + 3]
            shadow = samples[sample + shadow_offset + 3] if repair_lip else 0
            if (not (coverage or shadow) or not pixels[target + 3]
                    or (baked_link and samples[marker_offset + target + 3])):
                continue
            underlay = target
            if not coverage:
                dx = int(x >= right) - int(x < left)
                dy = int(y >= bottom) - int(y < top)
                step = dx * 4 + dy * stride
                distance = 9 if group else 22
                paper_x, paper_y = x + distance * dx, y + distance * dy
                if not (0 <= paper_x < CARD_WIDTH and 0 <= paper_y < _ARTWORK_TRIM_SAMPLE_HEIGHT):
                    continue
                rgb = pixels[target:target + 3]
                peak = max(rgb)
                fringe = target + 3 * step
                underlay = target + distance * step
                if (peak > 50 or peak - min(rgb) > 20 or max(pixels[fringe:fringe + 3]) < peak + 22
                        or max(pixels[underlay:underlay + 3]) < 90):
                    continue
                sample += shadow_offset
                coverage = shadow
            for channel in range(3):
                pixels[target + channel] = (
                    pixels[underlay + channel] * (255 - coverage) + samples[sample + channel] * coverage + 127
                ) // 255
    return True


# Match the browser stock rail remap. Only frame pixels move, and the art
# container that defines an existing placement keeps the same geometry.
_STOCK_PENDULUM_RAIL_TOP = 198
_STOCK_PENDULUM_RAIL_BOTTOM = {"medium": 780, "small": 804}
_STOCK_PENDULUM_RAIL_COLUMNS = (
    (36, tuple(0 if x < 44 else x - 43 if x < 71 else 28 + math.floor((x - 71 + .5) * 16 / 9)
               for x in range(36, 80))),
    (733, tuple(2 * i + 1 if i < 8 else i + 8 if i < 35 else i for i in range(45))),
)


def _align_stock_pendulum_artwork(frame, size):
    rail_height = _STOCK_PENDULUM_RAIL_BOTTOM[size] - _STOCK_PENDULUM_RAIL_TOP
    height = rail_height + 12
    for left, samples in _STOCK_PENDULUM_RAIL_COLUMNS:
        outgoing_left = left == 36
        width = len(samples)
        bounds = (left, _STOCK_PENDULUM_RAIL_TOP, left + width, _STOCK_PENDULUM_RAIL_TOP + height)
        with frame.crop(bounds) as strip:
            original = memoryview(strip.tobytes())
            pixels = bytearray(original)
            whole_original = original.cast("I")
            whole_pixels = memoryview(pixels).cast("I")
            for y in range(height):
                row = y * width
                # The feather touches the surrounding paper and preserves the rail.
                feather = min(1, y / 7, (height - y - 1) / 12)
                for x, sample in enumerate(samples):
                    outside = x < 11 if outgoing_left else x >= 33
                    if not outside and y >= rail_height:
                        continue
                    position = row + x
                    source = row + sample
                    gap = 0 < x < 8 if outgoing_left else 35 <= x < 44
                    if not gap and (not outside or feather == 1):
                        whole_pixels[position] = whole_original[source]
                        continue
                    start = (row + (0 if outgoing_left else 42)) * 4
                    end = (row + (1 if outgoing_left else 44)) * 4
                    tween = x / 8 if outgoing_left else (x - 34) / 10
                    for channel in range(4):
                        index = position * 4 + channel
                        fill = (original[start + channel] * (1 - tween) + original[end + channel] * tween
                                if gap else original[source * 4 + channel])
                        pixels[index] = math.floor(original[index] * (1 - feather) + fill * feather + .5)
            with Image.frombytes("RGBA", strip.size, bytes(pixels)) as aligned:
                frame.paste(aligned, bounds[:2])


def _smooth_stock_pendulum_panel_shoulders(frame, size):
    # Match the browser repair only on the excess baked cap, outside the
    # x47..766 reference panel. Preserve the actual replacement rail.
    top = pendulum_geometry(size)["panelTop"] - 14
    height = _STOCK_PENDULUM_RAIL_BOTTOM[size] + 10 - top
    margin = 5
    for left, width, inward in ((35, 12, 1), (766, 14, -1)):
        bounds = (left, top - margin, left + width, top + height + margin)
        with frame.crop(bounds) as strip:
            pixels = bytearray(strip.tobytes())
            stride = width * 4
            lower = (height + margin) * stride
            for row in range(height):
                t = (row + 1) / (height + 1)
                taper = min(1, (row + 1) / margin, (height - row) / margin)
                for x in range(width):
                    edge = x if inward == 1 else width - 1 - x
                    weight = min(1, edge / 3) * taper
                    for channel in range(4):
                        offset = x * 4 + channel
                        upper_near = pixels[(margin - 1) * stride + offset]
                        upper_far = pixels[offset]
                        lower_near = pixels[lower + offset]
                        lower_far = pixels[lower + (margin - 1) * stride + offset]
                        paper = ((upper_near * (1 - t) + upper_far * t) * (1 - t)
                                 + (lower_far * (1 - t) + lower_near * t) * t)
                        index = (row + margin) * stride + offset
                        pixels[index] = math.floor(pixels[index] * (1 - weight) + paper * weight + .5)
            with Image.frombytes("RGBA", strip.size, bytes(pixels)) as clean:
                frame.paste(clean, bounds[:2])


def _paint_name_box(target, atlas):
    with atlas.crop((0, CARD_HEIGHT, CARD_WIDTH, _BACKGROUND_FRAME_SIZE[1])) as panel:
        target.alpha_composite(panel, (0, BACKGROUND_NAME_STRIP_TOP))


def _sized_pendulum_background(frame, source_top, size):
    # These strips preserve the rail corners while extending the artwork height.
    panel_top = pendulum_geometry(size)["panelTop"]
    source_rows = (0, 170, source_top - 24, source_top + 24, 713, 761, 905, CARD_HEIGHT)
    target_rows = (0, 170, 186, 234, panel_top - 24, panel_top + 24, 905, CARD_HEIGHT)
    body = Image.new("RGBA", (CARD_WIDTH, CARD_HEIGHT))
    for top, bottom, y, end in zip(source_rows, source_rows[1:], target_rows, target_rows[1:]):
        with frame.crop((0, top, CARD_WIDTH, bottom)) as part:
            if end - y == bottom - top:
                body.paste(part, (0, y))
            else:
                with part.resize((CARD_WIDTH, end - y), Image.Resampling.BILINEAR) as fitted:
                    body.paste(fitted, (0, y))
    return body


def _finish_frame_surface(frame, texture, *, pendulum_size=None, baked_link=False, background_body=False,
                          background_top=None, repair_lip=True, name_box=None, panel=None, style=None, border=None):
    resize_background = background_top is not None and pendulum_size != "large"
    if texture is None and name_box is None and panel is None and not resize_background:
        return frame.crop(OVERFRAME_RECT) if background_body else frame
    group = _ARTWORK_TRIM_GROUPS.get(pendulum_size, 0)
    key = (id(frame), id(texture), group, baked_link, background_body, background_top, repair_lip, id(name_box),
           id(panel), style, border)
    with _ARTWORK_TRIM_LOCK:
        cached = _ARTWORK_TRIM_CACHE.get(key)
        if cached is not None:
            _ARTWORK_TRIM_CACHE.move_to_end(key)
            return cached[-1]
    if resize_background:
        finished = _sized_pendulum_background(frame, background_top, pendulum_size)
    else:
        finished = frame.crop(OVERFRAME_RECT) if background_body else frame.copy()
    align_stock_rails = panel is not None and style in (None, "auto") and pendulum_size in _STOCK_PENDULUM_RAIL_BOTTOM
    if align_stock_rails:
        _align_stock_pendulum_artwork(finished, pendulum_size)
    if texture is not None:
        bounds = (0, _ARTWORK_TRIM_TOP, CARD_WIDTH, _ARTWORK_TRIM_TOP + _ARTWORK_TRIM_SAMPLE_HEIGHT)
        with finished.crop(bounds) as strip:
            pixels = bytearray(strip.tobytes())
        # Match the visible effect panel's outer edge where the background cap joins it.
        cap = _pendulum_panel_rects(pendulum_size, background_top == 210) if background_top is not None else None
        if _paint_artwork_trim(pixels, texture.tobytes(), group, baked_link, repair_lip, cap):
            with Image.frombytes("RGBA", (CARD_WIDTH, _ARTWORK_TRIM_SAMPLE_HEIGHT), bytes(pixels)) as painted:
                finished.paste(painted, bounds[:2])
        elif name_box is None and panel is None and not resize_background:
            finished.close()
            return frame.crop(OVERFRAME_RECT) if background_body else frame
    if name_box is not None:
        _paint_name_box(finished, name_box)
    if align_stock_rails:
        _smooth_stock_pendulum_panel_shoulders(finished, pendulum_size)
    if panel is not None:
        _paint_pendulum_panel(finished, panel, style, pendulum_size, border)
    with _ARTWORK_TRIM_LOCK:
        _ARTWORK_TRIM_CACHE[key] = (frame, texture, name_box, panel, finished)
        if len(_ARTWORK_TRIM_CACHE) > 4:
            _ARTWORK_TRIM_CACHE.popitem(last=False)
    return finished


def _ordinary_frame_surface(frame, texture, plan, model, name_box, panel):
    asset_id = plan["frame"]
    return _finish_frame_surface(
        frame, texture, pendulum_size=(model.get("pendulumSize") or "large") if model.get("isPendulum") else None,
        baked_link=(asset_id.startswith("frame:link/") and
                    asset_id != "frame:link/base" and not plan.get("linkProtection")),
        repair_lip=not asset_id.startswith("frame:style/"),
        name_box=name_box, panel=panel, style=model.get("frameStyle"), border=plan["border"],
    )


def load_composition_source(asset_id: str, asset_mode: str = "standard") -> Image.Image:
    """The image of a C04 source in asset_mode: frames (a Link base and frame style surfaces too) at
    card size with the artwork window cleared; attributes, icons, Link markers, rating digits and
    border finishes as they are. A source the installed inventory does not have raises
    RequiredSourceUnavailableError; a lossless master that fails to open raises
    LosslessAssetsUnavailableError (as before). Nothing stands in for a missing source."""
    if asset_id in SHARED_BORDER_SOURCES or asset_id.startswith("frame:background/"):
        try:
            return assets.load(asset_id, "shared", lambda kind, image: prepare_source(kind, image, asset_id=asset_id))
        except assets.SourceError as exc:
            raise RequiredSourceUnavailableError(asset_id, exc.reason) from exc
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


_INK_CONTRAST_RADIUS = 2
_TEXT_OUTLINE_ROLE_FIELDS = {
    "spellTrapHeader": "typeLine",
    "pendScaleLeft": "pendScale", "pendScaleRight": "pendScale",
    "edition": "edition", "editionWide": "edition", "setCode": "setCode", "passcode": "passcode",
    "bottomWatermark": "watermarkText", "diagonalWatermark": "watermarkText",
}


def _ink_contrast_halo(image, own, close_image):
    """Derive a two-pixel contrasting edge from the already painted RGBA ink."""
    alpha = own(image.getchannel("A"))
    luminance = own(image.convert("L"))
    dark_mask = own(luminance.point([255 if value < 128 else 0 for value in range(256)]))
    light_mask = own(ImageChops.invert(dark_mask))
    dark_ink = own(ImageChops.multiply(alpha, dark_mask))
    light_ink = own(ImageChops.multiply(alpha, light_mask))
    edge_filter = ImageFilter.MaxFilter(2 * _INK_CONTRAST_RADIUS + 1)
    dark_edge = own(dark_ink.filter(edge_filter))
    light_edge = own(light_ink.filter(edge_filter))
    edge_alpha = own(ImageChops.lighter(dark_edge, light_edge))
    light_wins = own(ImageChops.subtract(light_edge, dark_edge))
    black_edge = own(light_wins.point([0] + [255] * 255))
    halo = own(Image.new("RGBA", image.size, (255, 255, 255, 255)))
    halo.paste((0, 0, 0, 255), (0, 0, *image.size), black_edge)
    halo.putalpha(edge_alpha)
    for temporary in (black_edge, light_wins, edge_alpha, light_edge, dark_edge,
                      light_ink, dark_ink, light_mask, dark_mask, luminance, alpha):
        close_image(temporary)
    return halo


# Mirror EFFECT_PANEL_RECTS in the browser renderer. The low-alpha border
# fringe contains mostly frame texture after flattening, so it stays outside.
_EFFECT_PANEL_RECTS = {
    "stock": (
        (48, 874, 717, 1), (46, 875, 721, 1), (45, 876, 723, 1), (44, 877, 725, 1),
        (44, 878, 726, 1), (43, 879, 727, 2), (43, 881, 728, 11), (44, 892, 727, 2),
        (44, 894, 726, 215), (43, 1109, 728, 13), (44, 1122, 727, 2),
        (45, 1124, 725, 1), (46, 1125, 724, 1), (47, 1126, 722, 1), (49, 1127, 718, 1),
    ),
    "skill": (
        (49, 874, 715, 1), (47, 875, 720, 1), (46, 876, 721, 2), (46, 878, 722, 3),
        (45, 881, 723, 240), (46, 1121, 721, 3), (49, 1124, 715, 1),
    ),
    "styled": ((46, 878, 721, 14), (47, 892, 719, 217), (46, 1109, 721, 15), (49, 1124, 715, 1)),
    "rebirth": ((46, 876, 722, 2), (44, 878, 725, 246), (46, 1124, 721, 2)),
    "styledPendulum": ((40, 876, 732, 3), (39, 879, 734, 245), (42, 1124, 728, 3)),
}


def _effect_panel_rects(model, *, lower_only=False):
    style = model.get("frameStyle") or "auto"
    styled = style != "auto"
    is_pendulum = model.get("isPendulum")
    if model.get("frameType") == "skill":
        main_panel = _EFFECT_PANEL_RECTS["skill"]
    elif styled:
        key = "styledPendulum" if is_pendulum else ("rebirth" if style == "rebirth" else "styled")
        main_panel = _EFFECT_PANEL_RECTS[key]
    else:
        main_panel = _EFFECT_PANEL_RECTS["stock"]
    if not is_pendulum:
        return main_panel
    lower = tuple((x, max(y, _PENDULUM_PANEL_BOTTOM), w, y + h - max(y, _PENDULUM_PANEL_BOTTOM))
                  for x, y, w, h in main_panel if y + h > _PENDULUM_PANEL_BOTTOM)
    if lower_only:
        return lower
    return (*_pendulum_panel_rects(model.get("pendulumSize") or "large", styled), *lower)


def _pendulum_lower_panel_rects(styled):
    # Keep the colored cardstock beyond the neutral baked lower rail in the outline.
    left, right = (39, 773) if styled else (47, 766)
    return ((left, _PENDULUM_PANEL_BOTTOM, right - left, 1121 - _PENDULUM_PANEL_BOTTOM),
            (left + 1, 1121, right - left - 2, 1), (left + 2, 1122, right - left - 4, 1))


def _frame_region_passes(model, regions, frame_clip, *, isolated_pendulum=False):
    left, top, width, height = frame_clip or OVERFRAME_RECT
    right = left + width
    # Match the browser: the styled bevel includes the bottom row, and Rebirth starts higher.
    style = model.get("frameStyle") or "auto"
    title_rects = [(44, 46, 726, 93)] if style == "rebirth" else [(44, 47, 726, 92 if style != "auto" else 91)]
    lower = _pendulum_lower_panel_rects(style != "auto") if isolated_pendulum else None
    effect_rects = ((*_pendulum_panel_rects(model.get("pendulumSize") or "large", style != "auto"), *lower)
                    if lower else _effect_panel_rects(model))
    outline_rects = []
    y = top
    for (start, h), band in groupby((*title_rects, *effect_rects), lambda rect: (rect[1], rect[3])):
        if start > y:
            outline_rects.append((left, y, width, start - y))
        x = left
        for next_x, _, w, _ in band:
            if next_x > x:
                outline_rects.append((x, start, next_x - x, h))
            x = next_x + w
        if right > x:
            outline_rects.append((x, start, right - x, h))
        y = start + h
    outline_rects.append((left, y, width, top + height - y))
    return ((regions["outline"], outline_rects), (regions["title"], title_rects), (regions["effect"], lower or effect_rects))


def _finish_effect_border(frame, atlas, model):
    style = model.get("frameStyle") or "auto"
    styled = style != "auto"
    # Match the atlas order in tools/gen_effect_borders.py and the browser.
    if model.get("isPendulum"):
        size = model.get("pendulumSize") or "large"
        slot = (6 if styled else 3) + {"large": 0, "medium": 1, "small": 2}[size]
    elif model.get("frameType") == "skill" or not styled:
        slot = 0
    else:
        slot = 2 if style == "rebirth" else 1
    left, top, width, height = 35, 730, 743, 400
    with ExitStack() as stack:
        foil = stack.enter_context(atlas.crop((0, slot * height, width, (slot + 1) * height)))
        original = stack.enter_context(frame.crop((left, top, left + width, top + height)))
        mask = stack.enter_context(Image.new("L", (width, height)))
        draw = ImageDraw.Draw(mask)
        for x, y, w, h in _effect_panel_rects(model, lower_only=True):
            draw.rectangle((x - left, y - top, x + w - 1 - left, y + h - 1 - top), fill=255)
        alpha = stack.enter_context(foil.getchannel("A"))
        coverage = stack.enter_context(ImageChops.multiply(alpha, mask))
        painted = stack.enter_context(Image.composite(foil, original, coverage))
        original_alpha = stack.enter_context(original.getchannel("A"))
        painted.putalpha(original_alpha)
        finished = frame.copy()
        finished.paste(painted, (left, top))
    return finished


_BAKED_ATK_BAND = (423, 1081, 86, 28)
_BAKED_DEF_BAND = (591, 1081, 91, 28)
_LINK_ATK_LABEL_SOURCE = "icon:link-protected/atk-label"


def _baked_stat_ink_bands(model, plan, outlines):
    if not _has_baked_stat_labels(model) or plan.get("linkProtection"):
        return []
    protected_bands = plan.get("frameProtection", {}).get("inkBands", ())
    bands = [(protected_bands[0], True)] if protected_bands else []
    if protected_bands or outlines.get("atk") is True:
        bands.append((_BAKED_ATK_BAND, outlines.get("atk") is True))
    if model.get("frameType") != "link" and (protected_bands or outlines.get("def") is True):
        bands.append((_BAKED_DEF_BAND, outlines.get("def") is True))
    return bands


def _split_frame_stat_ink(image, bands, own, close_image):
    # Mirror splitFrameStatInk. Each baked ink band lies between two clean
    # rows of the same paper. Extract black coverage from that local matte.
    size = (CARD_WIDTH, CARD_HEIGHT)
    body = own(image.copy() if image.size == size else image.resize(size, Image.Resampling.LANCZOS))
    body_pixels = body.load()
    layers = []
    radius = _INK_CONTRAST_RADIUS
    for (x, y, width, height), outlined in bands:
        ink = own(Image.new("RGBA", (width + 2 * radius, height + 2 * radius)))
        ink_pixels = ink.load()
        visible_ink = False
        for row in range(height):
            weight = (row + 1) / (height + 1)
            for col in range(width):
                px, py = x + col, y + row
                top, bottom = body_pixels[px, y - 1], body_pixels[px, y + height]
                pixel = body_pixels[px, py]
                bright = max(pixel[:3])
                matte = (1 - weight) * max(top[:3]) + weight * max(bottom[:3])
                if bright + 10 > matte or pixel[3] != 255:
                    continue
                alpha = math.floor(255 * (1 - bright / matte) + 0.5)
                ink_pixels[col + radius, row + radius] = (0, 0, 0, alpha)
                visible_ink |= alpha >= 128
                if alpha == 255:
                    paper = tuple(math.floor((1 - weight) * a + weight * b + 0.5)
                                  for a, b in zip(top[:3], bottom[:3]))
                else:
                    paper = tuple(min(255, math.floor(channel * 255 / (255 - alpha) + 0.5))
                                  for channel in pixel[:3])
                body_pixels[px, py] = (*paper, 255)
        if not visible_ink:
            raise OrdinaryTextUnavailable("art", "protected-frame-unavailable")
        if outlined:
            halo = _ink_contrast_halo(ink, own, close_image)
            halo.alpha_composite(ink)
            close_image(ink)
            ink = halo
        layers.append((ink, (x - radius, y - radius)))
    return body, layers


def _composite_text_ink(layer, ink, at, outlined):
    if not outlined:
        layer.alpha_composite(ink, at)
        return
    # Only this field's ink can contribute to its contrast edge.
    radius = _INK_CONTRAST_RADIUS
    with Image.new("RGBA", (ink.width + 2 * radius, ink.height + 2 * radius)) as padded:
        padded.alpha_composite(ink, (radius, radius))
        with _ink_contrast_halo(padded, lambda image: image, Image.Image.close) as halo:
            halo.alpha_composite(padded)
            layer.alpha_composite(halo, (at[0] - radius, at[1] - radius))


def _protect_ordinary_ink(layer, boxes, own, close_image):
    # The optional glyph roles are painted separately from this protection pass.
    def protect(rect):
        if rect[2] <= rect[0] or rect[3] <= rect[1]:
            return
        ink = own(layer.crop(rect))
        halo = _ink_contrast_halo(ink, own, close_image)
        halo.alpha_composite(ink)
        layer.paste(halo, rect[:2])
        close_image(halo)
        close_image(ink)

    top = 0
    for box in boxes:
        x, y, width, max_height = (box[key] for key in ("x", "y", "width", "maxHeight"))
        bottom = y + max_height
        protect((0, top, CARD_WIDTH, y))
        protect((0, y, x, bottom))
        protect((x + width, y, CARD_WIDTH, bottom))
        top = bottom
    protect((0, top, CARD_WIDTH, CARD_HEIGHT))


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
    except Exception:
        return None
    return _decode_artwork_bytes(raw)


def _decode_artwork_bytes(raw: bytes) -> Image.Image | None:
    try:
        with Image.open(io.BytesIO(raw)) as image:
            return image.convert("RGBA")
    except Exception:
        return None


def _warn_artwork_cache_unavailable() -> None:
    global _artwork_cache_warned
    with _ARTWORK_CACHE_WARNING_LOCK:
        if _artwork_cache_warned:
            return
        _artwork_cache_warned = True
    _LOG.warning("Artwork caching is unavailable. Rendering can continue with artwork it can load. "
                 "Check cache folder permissions and free disk space, or set PROXYFORGE_CACHE_DIR "
                 "to a writable absolute directory.")


def _read_cached_artwork(cache_path: Path) -> Image.Image | None:
    try:
        raw = cache_path.read_bytes()
    except FileNotFoundError:
        return None
    except (OSError, ValueError):
        _warn_artwork_cache_unavailable()
        return None
    return _decode_artwork_bytes(raw)


def _write_cached_artwork(cache_path: Path, raw: bytes) -> None:
    temporary_path = None
    try:
        cache_path.parent.mkdir(parents=True, exist_ok=True)
        with tempfile.NamedTemporaryFile(dir=cache_path.parent, prefix=".artwork-", suffix=".tmp",
                                         delete=False) as temporary:
            temporary_path = Path(temporary.name)
            temporary.write(raw)
        temporary_path.replace(cache_path)
        temporary_path = None
    except (OSError, ValueError):
        _warn_artwork_cache_unavailable()
    finally:
        if temporary_path is not None:
            try:
                temporary_path.unlink(missing_ok=True)
            except (OSError, ValueError):
                _warn_artwork_cache_unavailable()


def load_artwork_image(url: str, fallback_url: str = "") -> Image.Image | None:
    if not url:
        return None
    if url.startswith("data:image/"):
        return decode_data_url_image(url)

    cache_dir = ARTWORK_CACHE_DIR
    if cache_dir is None:
        _warn_artwork_cache_unavailable()

    for candidate in filter(None, (url, fallback_url)):
        cache_path = None
        if cache_dir is not None:
            key = hashlib.sha256(candidate.encode("utf-8")).hexdigest()
            cache_path = cache_dir / f"{key}.img"
            image = _read_cached_artwork(cache_path)
            if image is not None:
                return image
        try:
            resp = _HTTP_SESSION.get(candidate, timeout=15)
            resp.raise_for_status()
            raw = resp.content
        except Exception:
            continue
        image = _decode_artwork_bytes(raw)
        if image is not None:
            if cache_path is not None:
                _write_cached_artwork(cache_path, raw)
            return image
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
) -> tuple[ImageFont.FreeTypeFont, list[str], float, int]:
    """Lays text out in a box as _draw_fitted_text draws it: the largest size from max_size down
    to min_size whose lines fit max_h, else min_size. Above the minimum, use fractional line
    spacing. At the minimum, use rounded spacing and allow lines to end 6 px below the box.
    Returns (font, lines, line height, how many lines print)."""
    chosen_font = get_font(font_key, min_size)
    chosen_lines: list[str] = []
    chosen_lh = int(round(min_size * spacing))
    for size in range(max_size, min_size - 1, -1):
        font = get_font(font_key, size)
        lines = _wrap_text(draw, text, font, width)
        lh = size * spacing if size > min_size else int(round(size * spacing))
        chosen_font, chosen_lines, chosen_lh = font, lines, lh
        if len(lines) <= line_capacity(max_h, size) or size == min_size:
            break
    if chosen_font.size > min_size:
        return chosen_font, chosen_lines, chosen_lh, len(chosen_lines)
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
) -> tuple[ImageFont.FreeTypeFont, list[str], float, int, bool]:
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
        _draw_text(draw, (box["x"], box["y"] + round(idx * lh)), line, font, "#111111", "la")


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
        min_lh = int(round(min_size * 1.15))
        capacity_full = line_capacity(max_h, max_size)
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


def _draw_spell_trap_header(canvas: Image.Image, draw: ImageDraw.ImageDraw, header_text: str, icon_img,
                            *, outlined=False) -> None:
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
    # Compose only the words and brackets into the outline layer.
    with ExitStack() as stack:
        top = cfg["baseline_y"] - 2 * cfg["font_size"] if outlined else 0
        text = stack.enter_context(Image.new("RGBA", (CARD_WIDTH, 3 * cfg["font_size"]))) if outlined else canvas
        text_draw = ImageDraw.Draw(text) if outlined else draw
        y = cfg["baseline_y"] - top
        text_draw.text((x, y), "[", font=font, fill="#111111", anchor="ls")
        x += open_w + cfg["bracket_gap"]
        if squeeze < 1:
            x += _draw_squeezed_words(text, text_draw, words, x, y, font, squeeze)
        else:
            for i, word in enumerate(words):
                if i:
                    x += cfg["word_gap"] + cfg["tracking"]
                for j, ch in enumerate(word):
                    if j:
                        x += cfg["tracking"]
                    _draw_text(text_draw, (x, y), ch, font, "#111111", "ls")
                    x += _text_length(text_draw, ch, font)
        if icon_img is not None:
            icon_x = int(round(x + cfg["icon_gap"]))
            x += cfg["icon_gap"] + cfg["icon_size"] + cfg["closing_gap"]
        else:
            x += cfg["bracket_gap"]
        text_draw.text((x, y), "]", font=font, fill="#111111", anchor="ls")
        if outlined:
            _composite_text_ink(canvas, text, (0, top), True)
    if icon_img is not None:
        size = cfg["icon_size"]
        with icon_img.resize((size, size), Image.Resampling.LANCZOS) as icon:
            canvas.paste(icon, (icon_x, cfg["icon_y"]), icon)



def _pendulum_scale_ink_bounds(font, text):
    mask, (x, y) = font.getmask2(text, mode="L", anchor="ls")
    left, top, right, bottom = mask.getbbox()
    return left + x, top + y, right + x, bottom + y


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
    name_outline = _name_outline_enabled(model)
    art = model.get("art")
    if art is not None:
        # The ordinary v1 raster has no retained C07 material or protected
        # opacity plan. Even identity geometry may select a replacement
        # foreground; legacy artwork URLs cannot authenticate that reference.
        values = art.get("values") if isinstance(art, dict) else None
        if (not isinstance(values, dict) or art.get("mode") != "normal" or art.get("identity") is not True
                or not {"foreground", "background"}.issubset(art)
                or art["foreground"] is not None or art["background"] is not None
                or not is_opacity(values.get("frameOpacity"))
                or ("frameRegionOpacity" in values and not is_frame_region_opacity(values["frameRegionOpacity"]))
                or "backgroundColor" in values or "backgroundFrame" in values or not frame_is_opaque(values)
                or not is_layer_values(values.get("foreground"))
                or values["foreground"] != {"zoom": 1, "dx": 0, "dy": 0, "opacity": 1}):
            raise CompositionModelError("art", "checked-material-unavailable",
                                        "C07 artwork requires the checked front owner")
    outlines = art["values"].get("textOutlines", {}) if art else {}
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
    texture = sources.get(_artwork_trim_source_id(plan["border"]))
    frame_img = _ordinary_frame_surface(sources[plan["frame"]], texture, plan, model,
                                        sources.get(plan.get("styledNameBox")), sources.get(plan.get("pendulumPanel")))
    with ExitStack() as frame_layers:
        if plan.get("effectBorder"):
            frame_img = frame_layers.enter_context(_finish_effect_border(frame_img, sources[plan["effectBorder"]], model))
        stat_bands = _baked_stat_ink_bands(model, plan, outlines)
        stat_ink = ()
        if stat_bands:
            frame_img, stat_ink = _split_frame_stat_ink(
                frame_img, stat_bands, frame_layers.enter_context, Image.Image.close)
        canvas.paste(frame_img, (0, 0), frame_img)
        if plan["border"]:
            canvas.paste(sources[plan["border"]], (0, 0), sources[plan["border"]])
        for ink_layer, position in stat_ink:
            canvas.alpha_composite(ink_layer, position)

    # 3. Link markers and rating, Attribute and its label, then stars or Spell/Trap header and icon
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
        _draw_spell_trap_header(canvas, draw, header_text, icon_img, outlined=outlines.get("typeLine") is True)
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

    def paint_text(field, box, paint):
        if outlines.get(field) is not True:
            return paint(canvas, 0, 0)
        left, top, right, bottom = map(round, box)
        left, top = max(0, left), max(0, top)
        right, bottom = min(CARD_WIDTH, right), min(CARD_HEIGHT, bottom)
        if right <= left or bottom <= top:
            return paint(canvas, 0, 0)
        with Image.new("RGBA", (right - left, bottom - top)) as ink:
            result = paint(ink, left, top)
            _composite_text_ink(canvas, ink, (left, top), True)
            return result

    # 4b. Pendulum box: scales in the side columns, Pendulum Effect in the middle
    if is_pendulum:
        # An omitted side uses the legacy shared scale; None explicitly leaves that side blank.
        shared_scale = model.get("pendScale")
        scale_font = get_font("pendulum_scale", _PEND_SCALE_SIZE)
        geometry = pendulum_geometry(model.get("pendulumSize"), model.get("frameStyle"))
        ink_bottom = geometry["scaleBaselineY"] + _PEND_SCALE_INK_DESCENT
        for sx, key in zip(geometry["scaleCenters"], ("pendScaleLeft", "pendScaleRight")):
            scale = model.get(key, shared_scale)
            if scale is not None:
                text = str(scale)
                left, top, right, bottom = _pendulum_scale_ink_bounds(scale_font, text)
                x, y = sx - (left + right) / 2, ink_bottom - bottom
                paint_text("pendScale", (x + left - 3, y + top - 3, x + right + 3, y + bottom + 3),
                           lambda target, ox, oy: ImageDraw.Draw(target).text(
                               (x - ox, y - oy), text, font=scale_font, fill="#111111", anchor="ls"))
        if model.get("pendDesc"):
            _draw_fitted_text(draw, _fitted_text_boxes(model)[0])

    # 5. Text layer
    # Name and type line print as written (capitals full height, lower case as small caps)
    title_font = get_font("title", 80)
    name = model.get("name", "")
    if name_outline and name:
        with Image.new("RGBA", (CARD_WIDTH, _TITLE_LAYER_HEIGHT)) as fill:
            _draw_compressed_text(fill, name, 60, 114, 618, title_font, title_color, anchor="ls")
            canvas.alpha_composite(fill)
            with fill.getchannel("A") as glyph, _name_outline_layer(glyph, fill) as outline:
                canvas.alpha_composite(outline, (-_NAME_OUTLINE_RADIUS, -_NAME_OUTLINE_RADIUS))
    else:
        _draw_compressed_text(canvas, name, 60, 114, 618, title_font, title_color, anchor="ls")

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
            for field, label, x in (("atk", "ATK/", 506), ("def", "DEF/", 672)):
                paint_text(field, (x - 90, 1068, x + 4, 1118),
                           lambda target, ox, oy: ImageDraw.Draw(target).text(
                               (x - ox, 1106 - oy), label, font=stats_font, fill="#111111", anchor="rs"))
        for field, x, width in (("atk", 510, 84 if frame_type == "link" else 75), ("def", 676, 68)):
            if model.get(field) is None:
                continue
            text = str(model[field])
            if composition_title is not None:
                paint_text(field, (x - 4, 1068, x + width + 4, 1118),
                           lambda target, ox, oy: _draw_compressed_text(
                               target, text, x - ox, 1106 - oy, width, stats_font, "#111111", anchor="ls"))
            else:
                paint_text(field, (x - 4, 1068, CARD_WIDTH, 1118),
                           lambda target, ox, oy: ImageDraw.Draw(target).text(
                               (x - ox, 1106 - oy), text, font=stats_font, fill="#111111", anchor="ls"))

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
        row_x += 24 + paint_text("passcode", (row_x - 3, 1118, row_x + passcode_w + 3, 1161),
                                 lambda target, ox, oy: _draw_compressed_text(
                                     target, str(model["passcode"]), row_x - ox, 1150 - oy,
                                     passcode_w, passcode_font, passcode_color))
    if is_pendulum and edition:
        row_x += 24 + paint_text("edition", (row_x - 3, 1112, row_x + 243, 1161),
                                 lambda target, ox, oy: _draw_edition(
                                     target, edition, row_x - ox, 1150 - oy, 240, passcode_color, edition_is_custom))

    # Set code, right-aligned between the artwork and the text box (Link frames: between the bottom
    # and bottom-right Link Arrows; Pendulum frames: in the text box, on the ATK line), and the
    # edition under the left edge of the artwork (Link frames: right of the bottom-left Link Arrow)
    if model.get("setCode"):
        set_font = get_font("small_print", 22)
        if is_pendulum:
            paint_text("setCode", (63, 1076, 369, 1115), lambda target, ox, oy: _draw_compressed_text(
                target, str(model["setCode"]), 66 - ox, 1106 - oy, 300, set_font, set_code_color))
        else:
            set_x, set_w = (664, 209) if is_link else (728, 300)
            paint_text("setCode", (set_x - set_w - 3, 842, set_x + 3, 881),
                       lambda target, ox, oy: _draw_compressed_text(
                           target, str(model["setCode"]), set_x - ox, 872 - oy, set_w, set_font, set_code_color,
                           anchor="rs"))
    if edition and not is_pendulum:
        edition_x, edition_w = (150, 205) if is_link else (85, 300)
        paint_text("edition", (edition_x - 3, 834, edition_x + edition_w + 3, 881),
                   lambda target, ox, oy: _draw_edition(
                       target, edition, edition_x - ox, 872 - oy, edition_w, set_code_color, edition_is_custom))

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
        glyph_rect = overlay.getbbox()
        if glyph_rect:
            with overlay.crop(glyph_rect) as glyph:
                _composite_text_ink(canvas, glyph, glyph_rect[:2], outlines.get("watermarkText") is True)
        overlay.close()
    elif wm_text and wm_mode == "diagonal":
        wm_font = get_font("type_bold", 34)
        # Narrowed to 680 px before it turns, as the browser does, so a long text keeps both ends
        overlay = Image.new("RGBA", canvas.size, (0, 0, 0, 0))
        _draw_compressed_text(overlay, wm_text, CARD_WIDTH // 2, 525, 680, wm_font, (255, 255, 255, 122), anchor="mm")
        rotated = overlay.rotate(35, center=(CARD_WIDTH // 2, 525), resample=Image.Resampling.BICUBIC)
        glyph_rect = rotated.getbbox()
        if glyph_rect:
            with rotated.crop(glyph_rect) as glyph:
                _composite_text_ink(canvas, glyph, glyph_rect[:2], outlines.get("watermarkText") is True)
        rotated.close()
        overlay.close()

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


# Prospective checked ordinary projection; keep raw checked records and actual existing legacy
# render path separate. All geometry/role inputs mirror P05 projectOrdinaryRoles.
_ORDINARY_SPACE = frozenset("\u0009\u000A\u000B\u000C\u000D\u0020\u00A0\u1680"
                            "\u2000\u2001\u2002\u2003\u2004\u2005\u2006\u2007\u2008\u2009\u200A"
                            "\u2028\u2029\u202F\u205F\u3000\uFEFF")
_ORDINARY_EFFECT_SPACE = _ORDINARY_SPACE - {"\uFEFF"} | {"\u0085"}
_ORDINARY_TRIM = "".join(_ORDINARY_SPACE)


def _ordinary_scalar_string(text: Any) -> bool:
    return isinstance(text, str) and not any(0xD800 <= ord(ch) <= 0xDFFF for ch in text)


def _ordinary_words(text: str) -> list[str]:
    words = []
    start = None
    for i, ch in enumerate(text):
        if ch in _ORDINARY_SPACE:
            if start is not None:
                words.append(text[start:i])
                start = None
        elif start is None:
            start = i
    if start is not None:
        words.append(text[start:])
    return words


def _checked_edition_parts(model: dict, plan: dict) -> list[dict]:
    if (not isinstance(plan, dict) or set(plan) != {"choice", "text", "isCustom", "stretch", "parts"}
            or not _ordinary_scalar_string(plan["text"]) or type(plan["isCustom"]) is not bool
            or plan["text"] != model["edition"] or plan["isCustom"] != model["editionIsCustom"]
            or not isinstance(plan["parts"], list)):
        raise CompositionModelError("edition", "type", "Missing or mismatched checked edition plan")
    expected = resolve_edition({"choice": plan["choice"], "custom": plan["text"] if plan["isCustom"] else ""},
                               {"choice": "none", "custom": ""})
    if (expected != plan or type(plan["stretch"]) not in (int, float)
            or any(not isinstance(part, dict) or type(part.get("size")) is not int or type(part.get("rise")) is not int
                   for part in plan["parts"])):
        raise CompositionModelError("edition", "type", "Mismatched checked edition parts")
    return expected["parts"]


def project_ordinary_roles(model: dict, watermark: dict, edition_plan: dict,
                           draw_plan: dict, title_plan: dict | None) -> list[dict]:
    """Pure paired role projection. Draw/title plans are from the exact checked model.
    Every row input has the exact five P06 keys; P05 field/ordinal/part/geometry are external.
    """
    validate_composition_model(model)
    for key in ("name", "typeLine", "desc", "pendDesc", "passcode", "setCode", "edition", "watermarkText"):
        if key not in model or not _ordinary_scalar_string(model[key]):
            raise CompositionModelError(key, "type")
    for key in ("isPendulum", "isNormalMonster", "editionIsCustom", "descSyntax", "pendDescSyntax",
                "descShrink", "pendDescShrink"):
        if key not in model or type(model[key]) is not bool:
            raise CompositionModelError(key, "type")
    if model.get("frameStyle") not in FRAME_STYLE_KEYS or model.get("pendulumSize") not in PENDULUM_SIZES:
        raise CompositionModelError("model", "type", "Checked display choices unavailable")
    for key in ("atk", "def"):
        if key not in model or (model[key] is not None and not _ordinary_scalar_string(model[key])):
            raise CompositionModelError(key, "type")
    for key in ("pendScaleLeft", "pendScaleRight"):
        if key not in model or (model[key] is not None and (not _is_int(model[key]) or not 0 <= model[key] <= 13)):
            raise CompositionModelError(key, "type")
    if (not isinstance(watermark, dict) or watermark.get("mode") not in ("none", "bottom", "diagonal")
            or not isinstance(draw_plan, dict) or "attribute" not in draw_plan or "spellTrapIcon" not in draw_plan
            or (draw_plan["spellTrapIcon"] is not None and not isinstance(draw_plan["spellTrapIcon"], str))
            or (title_plan is not None and (not isinstance(title_plan, dict) or "recipeProvider" not in title_plan))):
        raise CompositionModelError("model", "type", "Missing checked draw/title/watermark plan")
    parts = _checked_edition_parts(model, edition_plan)
    roles = []

    def add(role, field, part, text, geometry, *, syntax=False, italic=False, metric_font_ids=()):
        roles.append({"ordinal": len(roles), "field": field, "part": part, "input": {
            "role": role, "text": text, "syntax": syntax, "italic": italic, "metricFontIds": list(metric_font_ids),
        }, "geometry": geometry})

    def literal(role, field, part, text, geometry, metric_font_ids=()):
        displayed = _single_line(text)
        if displayed != "":
            add(role, field, part, displayed, geometry, metric_font_ids=metric_font_ids)

    def fixed(x, y, size, anchor, max_width=None, small_caps_ratio=None):
        return {"kind": "literal", "x": x, "y": y, "size": size, "anchor": anchor,
                "maxWidth": max_width, "smallCapsRatio": small_caps_ratio, "baselineRule": "fixed"}

    def effect(key, rect, min_size, max_size, italic):
        text, syntax, shrink = model[key], model[f"{key}Syntax"], model[f"{key}Shrink"]
        parsed = parse_effect_text(text, syntax=syntax, italic=italic)
        measures = any(line["text"] != "" if line["grouped"] else any(ch not in _ORDINARY_EFFECT_SPACE for ch in line["text"])
                       for line in parsed["lines"])
        baseline_font_id = "font:lore_italic" if italic else "font:effect"
        x, y, width, max_height = rect
        add(key, key, 0, text, {"kind": "effect", "x": x, "y": y, "width": width, "maxHeight": max_height,
                               "minSize": min_size, "maxSize": max_size, "shrink": shrink,
                               "baselineRule": "row-ascent", "baselineFontId": baseline_font_id},
            syntax=syntax, italic=italic, metric_font_ids=[baseline_font_id] if measures else [])

    if draw_plan["attribute"] is not None:
        baked = model.get("attribute") in EXTRA_ATTRIBUTE_KEYS
        label = "" if baked else model.get("attributeLabel")
        if (not _ordinary_scalar_string(label) or (not baked and label == "")
                or label != label.strip(_ORDINARY_TRIM) or label != label.upper()):
            raise CompositionModelError("attributeLabel", "type")
        literal("attributeLabel", "attributeLabel", 0, label,
                dict(fixed(718.5, 67, 12, "center-middle", 80), baselineRule="middle-primary"), ["font:attribute"])
    if model["cardCategory"] in ("spell", "trap"):
        header = _single_line(model["typeLine"]).strip(_ORDINARY_TRIM)
        if header.startswith("["):
            header = header[1:]
        if header.endswith("]"):
            header = header[:-1]
        words = _ordinary_words(header)
        if words or draw_plan["spellTrapIcon"] is not None:
            shared = {"kind": "header", "leftX": 80, "rightX": 733, "y": 184, "size": 40, "smallCapsRatio": 0.785,
                      "tracking": 1, "wordGap": 16, "bracketGap": 8, "iconId": draw_plan["spellTrapIcon"], "iconSize": 42,
                      "iconGap": 6, "closingGap": 3, "iconY": 151, "baselineRule": "fixed"}
            literal("spellTrapHeader", "typeLine", 0, "[", dict(shared, partKind="open"))
            for i, word in enumerate(words):
                literal("spellTrapHeader", "typeLine", i + 1, word, dict(shared, partKind="word"))
            literal("spellTrapHeader", "typeLine", len(words) + 1, "]", dict(shared, partKind="close"))
    if model["isPendulum"]:
        geometry = pendulum_geometry(model["pendulumSize"], model["frameStyle"])
        for x, role in zip(geometry["scaleCenters"], ("pendScaleLeft", "pendScaleRight")):
            if model[role] is not None:
                literal(role, role, 0, str(model[role]), fixed(x, geometry["scaleBaselineY"], _PEND_SCALE_SIZE, "center-baseline"))
        effect("pendDesc", geometry["pendDesc"], 11, 21, False)
    if title_plan is None:
        literal("legacyTitle", "name", 0, model["name"], fixed(60, 114, 80, "left-baseline", 618, 0.76))
    printed_type = model["cardCategory"] in ("monster", "skill") and model["typeLine"].strip(_ORDINARY_TRIM) != ""
    box_top = 899 if model["isPendulum"] else 893
    if printed_type:
        literal("typeLine", "typeLine", 0, model["typeLine"], fixed(62, box_top + 23, 30, "left-baseline", 689, 0.785))
    height = (160 if model["isPendulum"] else 166) if model["cardCategory"] == "monster" else 218
    effect("desc", (62, box_top + (33 if printed_type else 0), 689, height - (33 if printed_type else 0)),
           13, 25, model["isNormalMonster"])

    is_link = model["frameType"] == "link"
    if model["cardCategory"] == "monster":
        styled = model["frameStyle"] != "auto"
        if styled and not is_link and model["frameType"] != "legendary":
            literal("statLabel", "atk", 0, "ATK/", fixed(506, 1106, 30, "right-baseline"))
            literal("statLabel", "def", 0, "DEF/", fixed(672, 1106, 30, "right-baseline"))
        if model["atk"] is not None:
            literal("statValue", "atk", 1, model["atk"], fixed(510, 1106, 30, "left-baseline", (84 if is_link else 75) if styled else None))
        if model["def"] is not None:
            literal("statValue", "def", 1, model["def"], fixed(676, 1106, 30, "left-baseline", 68 if styled else None))

    def edition(bottom):
        x = 44 if bottom else (150 if is_link else 85)
        y = 1150 if bottom else 872
        max_width = 240 if bottom else (205 if is_link else 300)
        for i, part in enumerate(parts):
            literal("editionWide" if part["font"] == "edition_wide" else "edition", "edition", i, part["text"],
                    {"kind": "edition", "x": x, "y": y, "size": part["size"], "rise": part["rise"],
                     "stretch": edition_plan["stretch"], "maxWidth": max_width, "bottomFlow": bottom, "baselineRule": "fixed"})

    if model["cardCategory"] != "skill":
        literal("passcode", "passcode", 0, model["passcode"],
                dict(fixed(44, 1150, 23, "left-baseline", 150 if model["isPendulum"] else 240), bottomFlow=True, gapAfter=24))
    if model["isPendulum"]:
        edition(True)
    literal("setCode", "setCode", 0, model["setCode"], fixed(66, 1106, 22, "left-baseline", 300) if model["isPendulum"]
            else fixed(664 if is_link else 728, 872, 22, "right-baseline", 209 if is_link else 300))
    if not model["isPendulum"]:
        edition(False)
    if watermark["mode"] == "bottom":
        literal("bottomWatermark", "watermarkText", 0, model["watermarkText"],
                dict(fixed(772, 1150, 19, "right-baseline", 460), limitFromBottomRow=True))
    elif watermark["mode"] == "diagonal":
        literal("diagonalWatermark", "watermarkText", 0, model["watermarkText"],
                dict(fixed(406.5, 525, 34, "center-middle", 680), baselineRule="middle-primary", angle=-35), ["font:type_bold"])
    return roles


def plan_ordinary_projection(roles: list, policy) -> dict:
    """Pass the checked ordered inputs to the applied P06 pure selector.

    The caller supplies the independently trusted immutable face policy.
    Returned source entries are expectations, pending actual face verification.
    """
    if not isinstance(roles, list):
        raise TypeError("Invalid ordinary role projection")
    plan = plan_ordinary_roles([row["input"] for row in roles], policy)
    if (not isinstance(plan, dict) or not isinstance(plan.get("roles"), (list, tuple))
            or len(plan["roles"]) != len(roles) or not isinstance(plan.get("faces"), (list, tuple))
            or plan.get("policyRevision") != policy.revision):
        raise TypeError("Incomplete ordinary plan")
    required = {}
    for index, row in enumerate(roles):
        selected = plan["roles"][index]
        if (row["ordinal"] != index or not isinstance(selected, dict)
                or not isinstance(selected.get("faces"), (list, tuple)) or not isinstance(selected.get("clusters"), (list, tuple))
                or any(selected.get(key) != row["input"][key] for key in ("role", "text", "syntax", "italic"))
                or list(selected["metricFontIds"]) != row["input"]["metricFontIds"]
                or selected.get("policyRevision") != plan["policyRevision"]):
            raise TypeError("Mismatched ordinary role plan")
        expected_ids = list(dict.fromkeys([*row["input"]["metricFontIds"], *[cluster["fontId"] for cluster in selected["clusters"]]]))
        if (len(expected_ids) != len(selected["faces"]) or any(
                not isinstance(face, dict) or set(face) != {"fontId", "version", "path", "sha256"}
                or face["fontId"] != expected_ids[i]
                or not isinstance(face["version"], str) or not face["version"] or not isinstance(face["path"], str) or not face["path"]
                or not isinstance(face["sha256"], str) or len(face["sha256"]) != 64
                or any(ch not in "0123456789abcdef" for ch in face["sha256"])
                for i, face in enumerate(selected["faces"]))):
            raise TypeError("Incomplete or invalid ordinary role face list")
        for face in selected["faces"]:
            font_id = face["fontId"]
            if font_id in required:
                prior = required[font_id]
                if prior["identity"] != face:
                    raise TypeError("Conflicting ordinary face identity")
                prior["roleIndices"].append(index)
            else:
                required[font_id] = {"assetId": font_id, "variants": "shared", "identity": dict(face), "roleIndices": [index]}
    entries = list(required.values())
    if [entry["identity"] for entry in entries] != list(plan["faces"]):
        raise TypeError("Mismatched ordinary face closure")
    return {"roles": roles, "plan": plan, "sourceEntries": entries}


def _ordinary_paint_stroke_radius(cluster, role, policy):
    """Resolve checked paint treatment for exactly the installed face and style."""
    if cluster["fontId"] != cluster["primaryId"]:
        return None
    if cluster["styleId"] == "intrinsic" and not cluster["bold"] and cluster["paintText"] == cluster["text"]:
        return 0
    if (
        policy is not ordinary_face_policy or policy.revision != "p06-ordinary-face-policy-v5"
        or cluster["role"] != role
        or type(cluster["start"]) is not int or type(cluster["end"]) is not int
        or not 0 <= cluster["start"] < cluster["end"] <= 2**53 - 1
    ):
        return None
    if cluster["styleId"] == SMALL_CAPS_ACCENT_STYLE:
        paint = ordinary_small_caps_accent_paint(role, cluster["text"])
        if (paint is not None and cluster["paintText"] == paint and cluster["end"] - cluster["start"] == 1
                and cluster["bold"] is False and cluster["italic"] is False):
            return 0
        return None
    if role not in ("desc", "pendDesc"):
        return None
    if (
        cluster["styleId"] == "intrinsic" and cluster["bold"] is False and cluster["italic"] is False
        and cluster["fontId"] == "font:effect" and cluster["text"] == "e\u0301" and cluster["paintText"] == "é"
        and cluster["end"] - cluster["start"] == 2
    ):
        return 0
    if (
        cluster["styleId"] == "effect-bold-stroke-1px" and cluster["bold"] is True
        and type(cluster["italic"]) is bool
        and cluster["fontId"] == ("font:lore_italic" if cluster["italic"] else "font:effect")
        and cluster["paintText"] == cluster["text"] and len(cluster["text"]) == 1
        and cluster["end"] - cluster["start"] == 1
    ):
        return 1
    return None


def plan_checked_ordinary_front(model: dict, watermark: dict, edition_plan: dict,
                                policy, *, title_plan: dict | None, frame_opacity: float = 1,
                                frame_region_opacity: dict | None = None,
                                background_frame: dict | None = None) -> dict:
    """Plan the ordinary text contribution of one owner-checked effective model.

    The caller provides its verified same-model edition and title plans, including
    explicit legacy-title absence, and the accepted face policy. Geometry comes
    from this model's native draw plan. Actual font loading, metric measurement
    and painting require the checked source and engine context after this step.
    """
    draw_plan = composition_draw_plan(model, watermark, frame_opacity, frame_region_opacity, background_frame)
    _name_outline_enabled(model)
    has_selected_title = any(key in model for key in ("namePreset", "namePattern", "nameFont"))
    if has_selected_title != (title_plan is not None):
        raise CompositionModelError("name", "unavailable", "Checked title plan does not match model selection")
    roles = project_ordinary_roles(model, watermark, edition_plan, draw_plan, title_plan)
    ordinary = plan_ordinary_projection(roles, policy)
    for role_index, row in enumerate(roles):
        # Use the same checked primary-face styles and native small-caps subset as JS.
        small_caps = row["geometry"].get("smallCapsRatio") is not None
        for cluster in ordinary["plan"]["roles"][role_index]["clusters"]:
            if (_ordinary_paint_stroke_radius(cluster, row["input"]["role"], policy) is None
                    or (small_caps and not all(" " <= ch <= "~" for ch in cluster["text"])
                        and not (policy is ordinary_face_policy
                                 and small_caps_accent_capital(cluster["text"]) is not None))):
                raise OrdinaryTextUnavailable(row["input"]["role"], "unsupported-paint-style",
                                              start=cluster["start"], end=cluster["end"],
                                              font_id=cluster["fontId"], role_index=role_index)
    return {"drawPlan": draw_plan, "titlePlan": title_plan, "ordinary": ordinary}


def _checked_native_snapshot(value):
    """Read a privately owned, recursively immutable JSON record."""
    if type(value) is MappingProxyType and all(type(key) is str for key in value):
        return {key: _checked_native_snapshot(item) for key, item in value.items()}
    if type(value) is tuple:
        return [_checked_native_snapshot(item) for item in value]
    if value is None or type(value) in (str, bool, int):
        return value
    if type(value) is float and math.isfinite(value):
        return value
    raise OrdinaryTextUnavailable("ordinary", "invalid-owner-material")


def _place_checked_native_roles(measured_roles):
    """The paired browser role geometry, applied to Pillow's measured tokens."""
    placements = []
    header_icon = None
    bottom_row_x = 44

    def limited_scale(extent, width, stretch=1):
        if width is None:
            return stretch
        if not math.isfinite(width) or width <= 0:
            raise OrdinaryTextUnavailable("ordinary", "unmeasurable")
        return min(stretch, width / extent) if extent > 0 else stretch

    def left_ink(result):
        return min(0, result["measure"]["left"])

    def place(result, x, baseline_y, scale, gap_shifts=()):
        placements.append({"result": result, "x": x, "baselineY": baseline_y,
                           "scaleX": scale, "gapShifts": gap_shifts})

    at = 0
    while at < len(measured_roles):
        result = measured_roles[at]
        g = result["row"]["geometry"]
        if g["kind"] == "effect":
            placements.append({"result": result, "paintRows": result["paintRows"]})
            at += 1
            continue
        if g["kind"] in ("header", "edition"):
            group = []
            while at < len(measured_roles) and measured_roles[at]["row"]["geometry"]["kind"] == g["kind"]:
                group.append(measured_roles[at])
                at += 1
            if g["kind"] == "header":
                opening, closing, words = group[0], group[-1], group[1:-1]
                if (len(group) < 2 or opening["row"]["geometry"]["partKind"] != "open"
                        or closing["row"]["geometry"]["partKind"] != "close"
                        or any(word["row"]["geometry"]["partKind"] != "word" for word in words)):
                    raise OrdinaryTextUnavailable("spellTrapHeader", "unmeasurable")
                widths = [word["measure"]["extent"] + len(word["trackingCuts"]) * g["tracking"] for word in words]
                words_width = sum(widths) + (g["wordGap"] + g["tracking"]) * max(0, len(words) - 1)
                has_icon = g["iconId"] is not None
                tail = g["iconGap"] + g["iconSize"] + g["closingGap"] if has_icon else g["bracketGap"]
                fixed = opening["measure"]["extent"] + g["bracketGap"] + tail + closing["measure"]["extent"]
                room = g["rightX"] - g["leftX"] - fixed
                if room < 0 or (words_width > 0 and room <= 0):
                    raise OrdinaryTextUnavailable("spellTrapHeader", "unmeasurable")
                scale = min(1, room / words_width) if words_width > 0 else 1
                x = g["rightX"] - fixed - words_width * scale
                place(opening, x - left_ink(opening), g["y"], 1)
                x += opening["measure"]["extent"] + g["bracketGap"]
                for i, (word, width) in enumerate(zip(words, widths)):
                    if i:
                        x += (g["wordGap"] + g["tracking"]) * scale
                    place(word, x - left_ink(word) * scale, g["y"], scale,
                          [(cut, g["tracking"]) for cut in word["trackingCuts"]])
                    x += width * scale
                if has_icon:
                    x += g["iconGap"]
                    header_icon = {"assetId": g["iconId"], "x": x, "y": g["iconY"],
                                   "width": g["iconSize"], "height": g["iconSize"]}
                    x += g["iconSize"] + g["closingGap"]
                else:
                    x += g["bracketGap"]
                place(closing, x - left_ink(closing), g["y"], 1)
            else:
                advance = left = right = 0
                offsets = []
                for part in group:
                    measure = part["measure"]
                    offsets.append(advance)
                    left = min(left, advance + measure["left"])
                    right = max(right, advance + measure["right"])
                    advance += measure["advance"]
                extent = max(advance, right) - left
                scale = limited_scale(extent, g["maxWidth"], g["stretch"])
                anchor_x = bottom_row_x if g["bottomFlow"] else g["x"]
                for part, offset in zip(group, offsets):
                    place(part, anchor_x + (offset - left) * scale,
                          g["y"] - part["row"]["geometry"]["rise"], scale)
                if g["bottomFlow"]:
                    bottom_row_x += extent * scale + 24
            continue
        if g["kind"] != "literal":
            raise OrdinaryTextUnavailable("ordinary", "unmeasurable")
        width = min(g["maxWidth"], g["x"] - bottom_row_x) if g.get("limitFromBottomRow") else g["maxWidth"]
        scale = limited_scale(result["measure"]["extent"], width)
        occupied = result["measure"]["extent"] * scale
        start = g["x"]
        if g["anchor"] == "right-baseline":
            start -= occupied
        elif g["anchor"] in ("center-baseline", "center-middle"):
            start -= occupied / 2
        place(result, start - left_ink(result) * scale, g["y"] + result["measure"]["baselineOffset"], scale)
        if g.get("bottomFlow"):
            bottom_row_x = g["x"] + occupied + g["gapAfter"]
        at += 1
    return placements, header_icon, bottom_row_x


def prepare_checked_ordinary_text(job, front, *, operation, generation, is_current,
                                  frame_opacity=1, frame_region_opacity=None, background_frame=None):
    """Prepare one native ordinary layer for an actual checked request attempt.

    The P04/P02 owner must bind this exact recursively immutable front and its
    complete ordered copies to the accepted operation, actual Job and generation.
    is_current(operation, job, generation, front, copy_ids) verifies that association.
    P04 prepare_job_face supplies the retained registered bytes and size-specific
    decoded face. An image-only Job cannot establish the owner association.
    """
    return _prepare_checked_ordinary_text(
        job, front, operation=operation, generation=generation, is_current=is_current,
        frame_opacity=frame_opacity, frame_region_opacity=frame_region_opacity,
        background_frame=background_frame,
    )


def _prepare_checked_ordinary_text(job, front, *, operation, generation, is_current,
                                  frame_opacity, frame_region_opacity=None, background_frame=None,
                                  effect_outline=None, text_outlines=None, pdf=None):
    # pdf_builder imports this renderer. Resolve its actual producer only at
    # the checked entry point, after both modules have been initialized.
    from .pdf_builder import Job, prepare_job_face

    if pdf is None and (type(job) is not Job or type(job.job_id) is not str or not job.job_id
            or type(job.attempt) is not int or job.attempt < 0 or operation is None
            or type(generation) is not int or generation < 0 or not callable(is_current)
            or type(front) is not MappingProxyType
            or set(front) != {"tileId", "editGroupId", "copyIds", "model", "watermark", "editionPlan",
                              "titlePlan", "drawPlan", "ordinary"}
            or any(type(front[key]) is not str or not front[key] for key in ("tileId", "editGroupId"))
            or type(front["copyIds"]) is not tuple or not front["copyIds"]
            or any(type(copy_id) is not str or not copy_id for copy_id in front["copyIds"])
            or len(set(front["copyIds"])) != len(front["copyIds"])):
        raise OrdinaryTextUnavailable("ordinary", "invalid-owner-material")
    accepted_job_id, accepted_attempt = (job.job_id, job.attempt) if pdf is None else (None, None)
    accepted_copy_ids = front["copyIds"]
    lock = threading.RLock()
    released = False
    layer = None
    scratch = []
    leases = {}
    faces = {}
    snapshot = None
    snapshot_json = None
    source_results = ()

    def own(image):
        scratch.append(image)
        return image

    def close_image(image):
        image.close()
        scratch[:] = [item for item in scratch if item is not image]

    def face_owner_current(current_operation, current_job, current_generation, current_copies):
        return (current_operation is operation and current_job is job and current_generation == generation
                and current_copies == accepted_copy_ids
                and is_current(operation, job, generation, front, accepted_copy_ids) is True)

    def assert_current(*, check_snapshot=False):
        if pdf is not None:
            return pdf.check_cancelled()
        with lock:
            if (released or job.job_id != accepted_job_id or job.attempt != accepted_attempt
                    or front["copyIds"] is not accepted_copy_ids
                    or not face_owner_current(operation, job, generation, accepted_copy_ids)):
                raise OrdinaryTextUnavailable("ordinary", "changed-owner-material")
            if (check_snapshot and json.dumps(_checked_native_snapshot(front), sort_keys=True,
                                             allow_nan=False) != snapshot_json):
                raise OrdinaryTextUnavailable("ordinary", "changed-owner-material")
            for lease in leases.values():
                lease.assert_current()

    def release():
        nonlocal released, layer, source_results
        with lock:
            released = True
            source_results = ()
            failure = None
            for image in list(scratch):
                try:
                    close_image(image)
                except BaseException as error:
                    if failure is None:
                        failure = error
            try:
                if layer is not None:
                    layer.close()
                    layer = None
            except BaseException as error:
                if failure is None:
                    failure = error
            finally:
                faces.clear()
            for font_id, lease in list(leases.items()):
                try:
                    lease.revoke()
                    del leases[font_id]
                except BaseException as error:
                    if failure is None:
                        failure = error
            if failure is not None:
                raise failure

    if pdf is not None:
        pdf.defer_release(release, "ordinary text")

    def source_failure(font_id, reason):
        return assets.RequiredAssetUnavailableError(
            "The checked card font could not be used.",
            [{"assetId": font_id, "copyIds": list(accepted_copy_ids),
              "failures": [{"variant": "shared", "reason": reason}], "standardUsable": None}],
        )

    def role_failure(row, reason, **detail):
        return OrdinaryTextUnavailable(row["input"]["role"], reason, role_index=row["ordinal"], **detail)

    def checked_projection():
        nonlocal snapshot_json
        snapshot = _checked_native_snapshot(front)
        snapshot_json = json.dumps(snapshot, sort_keys=True, allow_nan=False)
        model = snapshot["model"]
        # Authenticate the complete accepted projection against the native P05
        # projector and installed reviewed P06 policy, using this same snapshot.
        expected = plan_checked_ordinary_front(
            model, snapshot["watermark"], snapshot["editionPlan"], ordinary_face_policy,
            title_plan=snapshot["titlePlan"], frame_opacity=frame_opacity, frame_region_opacity=frame_region_opacity,
            background_frame=background_frame,
        )
        supplied = {key: snapshot[key] for key in ("drawPlan", "titlePlan", "ordinary")}
        if json.dumps(expected, sort_keys=True, allow_nan=False) != json.dumps(supplied, sort_keys=True, allow_nan=False):
            raise OrdinaryTextUnavailable("ordinary", "invalid-owner-material")
        projection = expected["ordinary"]
        assert_current(check_snapshot=True)
        for entry in projection["sourceEntries"]:
            font_id, identity = entry["assetId"], entry["identity"]
            if (font_id in leases or identity != ordinary_face_policy.identity(font_id)
                    or entry["variants"] != "shared"):
                raise source_failure(font_id, "invalid")
            assert_current()
            try:
                lease = prepare_job_face(job, identity, style_id="intrinsic", operation=operation,
                                         generation=generation, copy_ids=accepted_copy_ids, is_current=face_owner_current)
            except assets.NativeFaceStaleError:
                raise
            except assets.SourceError as error:
                raise source_failure(font_id, error.reason) from error
            if type(lease) is not assets.NativeFaceLease:
                raise source_failure(font_id, "invalid")
            leases[font_id] = lease
            if lease.identity != identity or lease.style_id != "intrinsic" or lease.copy_ids != accepted_copy_ids:
                raise source_failure(font_id, "invalid")
            assert_current()
        return model, projection, expected["drawPlan"]

    try:
        assert_current()
        if pdf is None:
            model, projection, draw_plan = checked_projection()
        else:
            snapshot = pdf.snapshot
            model = snapshot["model"]
            projection = snapshot["ordinary"]
            draw_plan = snapshot["drawPlan"]

        def face_for(font_id, size):
            if pdf is not None:
                return pdf.font_for(font_id, size, source_failure)
            assert_current()
            if font_id not in leases or type(size) is not int or size <= 0:
                raise source_failure(font_id, "invalid")
            key = (font_id, size)
            # P04 retains verified bytes and the actual binary-stream face. Use
            # its size-specific handle for every metric and paint operation.
            try:
                face = leases[font_id].font_for(size)
            except assets.NativeFaceStaleError:
                raise
            except assets.SourceError as error:
                raise source_failure(font_id, error.reason) from error
            if (not isinstance(face, ImageFont.FreeTypeFont) or face.size != size
                    or (key in faces and faces[key] is not face)):
                raise source_failure(font_id, "invalid")
            faces[key] = face
            assert_current()
            return face

        def measure_span(row, clusters, size, metric_ids):
            g = row["geometry"]
            if not clusters or list(metric_ids) != row["input"]["metricFontIds"]:
                raise role_failure(row, "unmeasurable")
            runs = []
            advance = left = right = 0
            at = 0
            tracked = g["kind"] == "header" and g["partKind"] == "word"
            effect = g["kind"] == "effect"
            while at < len(clusters):
                first = clusters[at]
                end = at + 1
                # Retain a measured paint boundary after each effect-text gap,
                # so justification moves the following word without reshaping.
                while (not tracked and end < len(clusters) and clusters[end]["fontId"] == first["fontId"]
                       and clusters[end]["styleId"] == first["styleId"]
                       and not (effect and all(ch in _ORDINARY_EFFECT_SPACE for ch in clusters[end - 1]["text"])
                                and not all(ch in _ORDINARY_EFFECT_SPACE for ch in clusters[end]["text"]))):
                    end += 1
                span = clusters[at:end]
                role = row["input"]["role"]
                style_radius = _ordinary_paint_stroke_radius(first, role, ordinary_face_policy)
                if style_radius is None or any(
                    _ordinary_paint_stroke_radius(cluster, role, ordinary_face_policy) != style_radius
                    for cluster in span
                ):
                    raise role_failure(row, "unsupported-paint-style")
                text = "".join(cluster["paintText"] for cluster in span)
                stroke_radius = style_radius if any(ch not in _ORDINARY_EFFECT_SPACE for ch in text) else 0
                run_size = (math.floor(size * g["smallCapsRatio"] + 0.5)
                            if first["styleId"] == SMALL_CAPS_ACCENT_STYLE else size)
                font = face_for(first["fontId"], run_size)
                try:
                    length = font.getlength(text)
                    if role in ("pendScaleLeft", "pendScaleRight"):
                        run_left, top, run_right, bottom = _pendulum_scale_ink_bounds(font, text)
                    else:
                        run_left, top, run_right, bottom = font.getbbox(text, anchor="ls", stroke_width=stroke_radius)
                except MemoryError as error:
                    raise role_failure(row, "raster-budget", font_id=first["fontId"]) from error
                except (OSError, ValueError) as error:
                    raise role_failure(row, "unmeasurable", font_id=first["fontId"]) from error
                assert_current()
                if (not all(math.isfinite(value) for value in (length, run_left, run_right, top, bottom))
                        or length < 0 or run_left > run_right or top > bottom):
                    raise role_failure(row, "unmeasurable", font_id=first["fontId"])
                runs.append({"start": first["start"], "end": span[-1]["end"], "fontId": first["fontId"],
                             "paintText": text, "font": font, "size": run_size, "offsetX": advance,
                             "advance": length, "left": run_left, "right": run_right, "top": top, "bottom": bottom,
                             "strokeRadius": stroke_radius})
                left = min(left, advance + run_left)
                right = max(right, advance + run_right)
                advance += length
                at = end
            baseline_offset = 0
            if g["baselineRule"] != "fixed":
                if len(metric_ids) != 1 or (g["baselineRule"] == "row-ascent" and metric_ids[0] != g["baselineFontId"]):
                    raise role_failure(row, "unmeasurable")
                ascent, descent = face_for(metric_ids[0], size).getmetrics()
                assert_current()
                if not all(math.isfinite(v) and v >= 0 for v in (ascent, descent)) or ascent + descent <= 0:
                    raise role_failure(row, "unmeasurable", font_id=metric_ids[0])
                baseline_offset = ascent if g["baselineRule"] == "row-ascent" else (ascent - descent) / 2
            gaps = []
            inside = False
            gap_start = None
            for cluster in clusters:
                if all(ch in _ORDINARY_EFFECT_SPACE for ch in cluster["text"]):
                    if inside and gap_start is None:
                        gap_start = cluster["start"]
                else:
                    if gap_start is not None:
                        gaps.append((gap_start, cluster["start"]))
                    inside, gap_start = True, None
            extent = max(advance, right) - min(0, left)
            if not math.isfinite(extent):
                raise role_failure(row, "unmeasurable")
            assert_current()
            return {"advance": advance, "left": left, "right": right, "extent": extent,
                    "baselineOffset": baseline_offset, "paintRuns": runs, "gaps": gaps,
                    "positionableCuts": {run["start"] for run in runs[1:]}}

        def fit_receipt(layout, role):
            row = {
                "fit": MappingProxyType(dict(layout["fit"], omittedRanges=tuple(
                    tuple(span) for span in layout["fit"]["omittedRanges"]))),
                "rowSpans": tuple(MappingProxyType(dict(span)) for span in layout["rowSpans"]),
                "display": layout["display"],
            }
            if pdf is not None:
                row["role"] = role
            return MappingProxyType(row)

        measured_roles = []
        fits = []
        for row, plan in zip(projection["roles"], projection["plan"]["roles"]):
            g = row["geometry"]
            result = {"row": row, "rolePlan": plan}
            if g["kind"] == "effect":
                box = {key: g[key] for key in ("width", "maxHeight", "minSize", "maxSize", "shrink")}
                box.update(key=row["input"]["role"], text=row["input"]["text"],
                           syntax=row["input"]["syntax"], italic=row["input"]["italic"])
                try:
                    layout = layout_planned_effect_box(
                        box, plan, lambda clusters, size, ids: measure_span(row, clusters, size, ids),
                    )
                except OrdinaryTextUnavailable:
                    raise
                except MemoryError as error:
                    raise role_failure(row, "raster-budget") from error
                except (ValueError, OverflowError) as error:
                    assert_current()
                    raise role_failure(row, "unmeasurable") from error
                if pdf is None and layout["fit"]["lost"]:
                    raise role_failure(row, "fit-approval-required")
                if pdf is not None and (layout["fit"]["lost"] or layout["fit"]["omitted"]):
                    fits.append(fit_receipt(layout, row["input"]["role"]))
                    continue
                paint_rows = []
                for measured in layout["rows"][:layout["fit"]["shown"]]:
                    if not measured["runs"]:
                        continue
                    metric = measured["measure"]
                    gaps = metric["gaps"] if not measured["grouped"] and not measured["isLastInParagraph"] else []
                    extra = max(0, g["width"] - measured["extent"]) / len(gaps) if gaps else 0
                    if extra and any(end not in metric["positionableCuts"] for _, end in gaps):
                        raise role_failure(row, "unmeasurable")
                    paint_rows.append({"row": measured, "x": g["x"] + measured["xOffset"],
                                       "baselineY": g["y"] + measured["yOffset"] + metric["baselineOffset"],
                                       "scaleX": measured["ratio"],
                                       "gapShifts": [(end, extra) for _, end in gaps] if extra else []})
                # Keep existing line spacing and move the measured block only
                # when its full ink extent fits inside the box.
                top, bottom = math.inf, -math.inf
                for placement in paint_rows:
                    baseline = placement["baselineY"]
                    for run in placement["row"]["measure"]["paintRuns"]:
                        top = min(top, baseline + run["top"])
                        bottom = max(bottom, baseline + run["bottom"])
                min_shift = g["y"] - top
                max_shift = g["y"] + g["maxHeight"] - bottom
                if min_shift <= max_shift:
                    shift = min(max_shift, max(min_shift, 0))
                    for placement in paint_rows:
                        placement["baselineY"] += shift
                result.update(layout=layout, paintRows=paint_rows)
                fits.append(fit_receipt(layout, row["input"]["role"]))
            else:
                try:
                    metric = measure_span(row, plan["clusters"], g["size"], plan["metricFontIds"])
                except MemoryError as error:
                    raise role_failure(row, "raster-budget") from error
                cuts = ([cluster["start"] for cluster in plan["clusters"][1:]]
                        if g["kind"] == "header" and g["partKind"] == "word" else [])
                if any(cut not in metric["positionableCuts"] for cut in cuts):
                    raise role_failure(row, "unmeasurable")
                result.update(measure=metric, trackingCuts=cuts)
            measured_roles.append(result)

        if pdf is not None and any(row["fit"]["lost"] or row["fit"]["omitted"] for row in fits):
            assert_current()
            raise PdfFrontFitRequired(front, fits)

        placements, header_icon, bottom_row_x = _place_checked_native_roles(measured_roles)
        title_color, passcode_color, set_code_color = _FRAME_STYLES.get(model["frameType"], _DEFAULT_STYLE)
        composition_title = _COMPOSITION_TITLE_COLORS.get(model["frameStyle"]) if model["cardCategory"] == "monster" else None
        if composition_title:
            title_color = composition_title
            passcode_color = "#f0f0f0" if composition_title == "#ffffff" else "#111111"
            set_code_color = "#111111" if model["isPendulum"] else passcode_color
        try:
            layer = Image.new("RGBA", (CARD_WIDTH, CARD_HEIGHT), (0, 0, 0, 0))
        except MemoryError as error:
            raise OrdinaryTextUnavailable("ordinary", "raster-budget") from error

        protected_ink = _protected_frame_ink(draw_plan)
        effect_ink = protected_ink if effect_outline is None else effect_outline
        outlines = text_outlines or {}

        def paint(result, placement, runs):
            row, g = result["row"], result["row"]["geometry"]
            role = row["input"]["role"]
            outline_field = row["field"] if role in ("statValue", "statLabel") else _TEXT_OUTLINE_ROLE_FIELDS.get(role)
            outlined = (effect_ink if g["kind"] == "effect" or role == "typeLine"
                        else outlines.get(outline_field) is True)
            x, baseline, scale = placement["x"], placement["baselineY"], placement["scaleX"]
            if not all(math.isfinite(v) for v in (x, baseline, scale)) or scale <= 0:
                raise role_failure(row, "unmeasurable")
            color = "#111111"
            if role == "attributeLabel":
                color = "#ffffff"
            elif role == "legacyTitle":
                color = title_color
            elif role == "passcode" or (g["kind"] == "edition" and g["bottomFlow"]):
                color = passcode_color
            elif role == "setCode" or (g["kind"] == "edition" and not g["bottomFlow"]):
                color = set_code_color
            elif role == "bottomWatermark":
                color = (255, 255, 255, 224) if passcode_color != "#111111" else (20, 20, 20, 224)
            elif role == "diagonalWatermark":
                color = (255, 255, 255, 122)
            positioned = []
            for run in runs:
                offset = run["offsetX"] + sum(extra for cut, extra in placement["gapShifts"] if cut <= run["start"])
                if g["kind"] == "effect" and (
                    baseline + run["top"] < g["y"] - 1e-8 or baseline + run["bottom"] > g["y"] + g["maxHeight"] + 1e-8
                    or x + (offset + run["left"]) * scale < g["x"] - 1e-8
                    or x + (offset + run["right"]) * scale > g["x"] + g["width"] + 1e-8
                ):
                    raise role_failure(row, "ink-outside-box", start=run["start"], end=run["end"], font_id=run["fontId"])
                positioned.append((run, offset))
            # Keep measured ink plus transparent raster padding; use one affine
            # placement for the complete tokens, with rounding only at raster bounds.
            left = math.floor(min(offset + run["left"] for run, offset in positioned)) - 2
            right = math.ceil(max(offset + run["right"] for run, offset in positioned)) + 2
            top = math.floor(min(run["top"] for run, _ in positioned)) - 2
            bottom = math.ceil(max(run["bottom"] for run, _ in positioned)) + 2
            dx = math.floor(x + left * scale) - 2
            dy = math.floor(baseline + top) - 2
            dw = math.ceil(x + right * scale) + 2 - dx
            dh = math.ceil(baseline + bottom) + 2 - dy
            # Bound native text scratch using the existing 64 MiB per-source
            # byte envelope. Charge 16 bytes per source/destination/card pixel
            # for RGBA, masks, alpha extraction and resampling/crop buffers.
            # The diagonal path also holds two additional full-card rasters.
            # Use the unscaled measured bounds, before any Pillow mask or
            # temporary raster allocation; squeezing cannot evade this budget.
            sw, sh = right - left, bottom - top
            card_pixels = CARD_WIDTH * CARD_HEIGHT * (3 if role == "diagonalWatermark" else 1)
            if min(sw, sh, dw, dh) <= 0 or 16 * (sw * sh + dw * dh + card_pixels) > MAX_SOURCE_BYTES:
                raise role_failure(row, "raster-budget")
            assert_current()
            with closing(Image.new("RGBA", (sw, sh), (0, 0, 0, 0))) as strip:
                draw = ImageDraw.Draw(strip)
                for run, offset in positioned:
                    assert_current()
                    if pdf is None and face_for(run["fontId"], run["size"]) is not run["font"]:
                        raise source_failure(run["fontId"], "invalid")
                    draw.text((offset - left, -top), run["paintText"], font=run["font"], fill=color, anchor="ls",
                              stroke_width=run["strokeRadius"], stroke_fill=color)
                    assert_current()
                raw_ink = strip.getchannel("A").getbbox()
                if raw_ink and (raw_ink[0] == 0 or raw_ink[1] == 0
                                or raw_ink[2] == strip.width or raw_ink[3] == strip.height):
                    raise role_failure(row, "ink-outside-box")
                with closing(strip.transform(
                    (dw, dh), Image.Transform.AFFINE,
                    (1 / scale, 0, (dx - x) / scale - left, 0, 1, dy - baseline - top),
                    resample=Image.Resampling.BICUBIC,
                )) as raster:
                    ink = raster.getchannel("A").getbbox()
                    if ink is None:
                        if any(any(ch not in _ORDINARY_EFFECT_SPACE for ch in run["paintText"]) for run, _ in positioned):
                            raise role_failure(row, "unmeasurable")
                        return
                    if ink[0] == 0 or ink[1] == 0 or ink[2] == raster.width or ink[3] == raster.height:
                        raise role_failure(row, "ink-outside-box")
                    ink_rect = (dx + ink[0], dy + ink[1], dx + ink[2], dy + ink[3])
                    bounds = ((g["x"], g["y"], g["x"] + g["width"], g["y"] + g["maxHeight"])
                              if g["kind"] == "effect" else (0, 0, CARD_WIDTH, CARD_HEIGHT))
                    if (ink_rect[0] < bounds[0] or ink_rect[1] < bounds[1]
                            or ink_rect[2] > bounds[2] or ink_rect[3] > bounds[3]):
                        raise role_failure(row, "ink-outside-box")
                    with closing(raster.crop(ink)) as actual:
                        assert_current()
                        if role == "diagonalWatermark":
                            with closing(Image.new("RGBA", layer.size, (0, 0, 0, 0))) as overlay:
                                overlay.alpha_composite(actual, (ink_rect[0], ink_rect[1]))
                                with closing(overlay.rotate(
                                    -g["angle"], center=(g["x"], g["y"]), resample=Image.Resampling.BICUBIC,
                                )) as rotated:
                                    rotated_ink = rotated.getchannel("A").getbbox()
                                    if (rotated_ink is None or rotated_ink[0] == 0 or rotated_ink[1] == 0
                                            or rotated_ink[2] == CARD_WIDTH or rotated_ink[3] == CARD_HEIGHT):
                                        raise role_failure(row, "ink-outside-box")
                                    if outlined:
                                        with rotated.crop(rotated_ink) as glyph:
                                            _composite_text_ink(layer, glyph, rotated_ink[:2], True)
                                    else:
                                        layer.alpha_composite(rotated)
                        else:
                            _composite_text_ink(layer, actual, ink_rect[:2], outlined)
                    if role == "legacyTitle" and model.get("nameOutline") is True:
                        with raster.getchannel("A") as glyph, _name_outline_layer(glyph, raster) as outline:
                            layer.alpha_composite(outline, (dx - _NAME_OUTLINE_RADIUS, dy - _NAME_OUTLINE_RADIUS))
            assert_current()

        if protected_ink and any(row["input"]["role"] == "statLabel" for row in projection["roles"]):
            ImageDraw.Draw(layer).rectangle((65, 1075, 748, 1076), fill="#111111")

        def paints_after_protection(placement):
            row = placement["result"]["row"]
            role = row["input"]["role"]
            return (row["geometry"]["kind"] == "effect"
                    or role in ("typeLine", "legacyTitle", "attributeLabel", "statValue", "statLabel")
                    or role in _TEXT_OUTLINE_ROLE_FIELDS)

        paint_order = placements
        if protected_ink:
            paint_order = ([placement for placement in placements if not paints_after_protection(placement)]
                           + [placement for placement in placements if paints_after_protection(placement)])
        ink_protected = not protected_ink
        for placement in paint_order:
            result = placement["result"]
            try:
                if not ink_protected and paints_after_protection(placement):
                    assert_current()
                    boxes = [row["geometry"] for row in projection["roles"] if row["geometry"]["kind"] == "effect"]
                    _protect_ordinary_ink(layer, boxes, own, close_image)
                    assert_current()
                    ink_protected = True
                if "layout" in result:
                    for measured in placement["paintRows"]:
                        paint(result, measured, measured["row"]["measure"]["paintRuns"])
                elif result["row"]["input"]["role"] in ("pendScaleLeft", "pendScaleRight"):
                    runs = result["measure"]["paintRuns"]
                    left = min(run["offsetX"] + run["left"] for run in runs)
                    right = max(run["offsetX"] + run["right"] for run in runs)
                    bottom = max(run["bottom"] for run in runs)
                    g = result["row"]["geometry"]
                    paint(result, dict(placement, x=g["x"] - (left + right) / 2,
                                       baselineY=g["y"] + _PEND_SCALE_INK_DESCENT - bottom), runs)
                else:
                    paint(result, placement, result["measure"]["paintRuns"])
            except OrdinaryTextUnavailable:
                raise
            except MemoryError as error:
                raise role_failure(result["row"], "raster-budget") from error
            except (OSError, ValueError, OverflowError) as error:
                assert_current()
                raise role_failure(result["row"], "unmeasurable") from error
        if not ink_protected:
            assert_current()
            _protect_ordinary_ink(layer, (), own, close_image)
        # A required face can have no visible ink, for example a blank effect.
        # Verify its actual selected face too before reporting source closure.
        used_faces = {font_id for font_id, _ in (faces if pdf is None else pdf.faces)}
        for entry in projection["sourceEntries"]:
            if entry["assetId"] not in used_faces:
                geometry = projection["roles"][entry["roleIndices"][0]]["geometry"]
                face_for(entry["assetId"], geometry.get("size", geometry.get("maxSize")))
        assert_current(check_snapshot=True)

        def paint_to(canvas, copy_ids):
            nonlocal source_results
            with lock:
                source_results = ()
                assert_current(check_snapshot=True)
                if (type(copy_ids) is not tuple or copy_ids != accepted_copy_ids or not isinstance(canvas, Image.Image)
                        or canvas.mode != "RGBA"
                        or canvas.size != (CARD_WIDTH, CARD_HEIGHT)):
                    raise OrdinaryTextUnavailable("ordinary", "invalid-owner-material")
                try:
                    canvas.alpha_composite(layer)
                except MemoryError as error:
                    raise OrdinaryTextUnavailable("ordinary", "raster-budget") from error
                except (OSError, ValueError) as error:
                    raise OrdinaryTextUnavailable("ordinary", "unmeasurable") from error
                assert_current(check_snapshot=True)
                font_ids = leases if pdf is None else (entry["assetId"] for entry in projection["sourceEntries"])
                source_results = tuple(MappingProxyType({
                    "assetId": font_id, "drawn": "shared", "failures": (),
                }) for font_id in font_ids)

        def current_source_results():
            with lock:
                assert_current()
                return source_results

        return MappingProxyType({
            "job": job, "front": front, "operation": operation, "generation": generation, "fits": tuple(fits),
            "headerIcon": MappingProxyType(header_icon) if header_icon is not None else None,
            "bottomRowX": bottom_row_x, "assert_current": assert_current, "paint_to": paint_to, "release": release,
            "source_results": current_source_results,
        })
    except BaseException as error:
        failure = OrdinaryTextUnavailable("ordinary", "raster-budget") if isinstance(error, MemoryError) else error
        if pdf is not None:
            if failure is not error:
                raise failure from error
            raise
        try:
            release()
        except BaseException as cleanup:
            # Preserve the actual failure and a way to retire any remaining
            # owned leases if cleanup itself was incomplete.
            failure.retry_cleanup = release
            raise failure from cleanup
        if failure is not error:
            raise failure from error
        raise

# Generated from the exact local C08 recipe source and approved Unicode cmap intersections.
# Each sparse BMP page is a 32-byte bitset. Same source data as the JS model planner.
TITLE_RECIPES = {'auto': {'font': 'Auto', 'pattern': 'none'},
 'commonB': {'hasGradient': False,
             'hasOutline': False,
             'hasShadow': False,
             'hasEmboss': False,
             'pattern': 'none',
             'font': 'Auto',
             'fillStyle': '#000000'},
 'commonW': {'hasGradient': False,
             'hasOutline': False,
             'hasShadow': False,
             'hasEmboss': False,
             'pattern': 'none',
             'font': 'Auto',
             'fillStyle': '#ffffff'},
 'skillDefault': {'hasGradient': False,
                  'hasOutline': True,
                  'hasShadow': False,
                  'hasEmboss': False,
                  'pattern': 'none',
                  'font': 'Auto',
                  'fillStyle': '#ffffff',
                  'lineWidth': 6,
                  'lineColor': '#000'},
 'skillArial': {'hasGradient': False,
                'hasOutline': True,
                'hasShadow': False,
                'hasEmboss': False,
                'pattern': 'none',
                'font': 'Arial',
                'fillStyle': '#ffffff',
                'lineWidth': 6,
                'lineColor': '#000',
                'lineOffsetX': 1},
 'rare': {'hasGradient': False,
          'hasOutline': False,
          'hasShadow': False,
          'hasEmboss': False,
          'pattern': 'none',
          'font': 'Auto',
          'fillStyle': '#cfc6de'},
 'secretGradient': {'hasGradient': True,
                    'hasOutline': False,
                    'hasShadow': False,
                    'hasEmboss': False,
                    'pattern': 'none',
                    'font': 'Auto',
                    'gradientAngle': 180,
                    'gradientColor': '0.000|#7a71a6,1.000|#a8c1e5'},
 'secret': {'hasGradient': False,
            'hasOutline': False,
            'hasShadow': False,
            'hasEmboss': False,
            'pattern': 'none',
            'font': 'Auto',
            'fillStyle': '#8a8381'},
 'platinum2': {'hasGradient': False,
               'hasOutline': False,
               'hasShadow': False,
               'hasEmboss': False,
               'pattern': 'none',
               'font': 'Auto',
               'fillStyle': '#a49f9e'},
 'ultra': {'hasGradient': False,
           'hasOutline': False,
           'hasShadow': False,
           'hasEmboss': False,
           'pattern': 'none',
           'font': 'Auto',
           'fillStyle': '#dbb473'},
 'ultra2': {'hasGradient': False,
            'hasOutline': False,
            'hasShadow': False,
            'hasEmboss': False,
            'pattern': 'none',
            'font': 'Auto',
            'fillStyle': '#fee002'},
 'platinum': {'hasGradient': False,
              'hasOutline': False,
              'hasShadow': True,
              'hasEmboss': False,
              'pattern': 'none',
              'font': 'Auto',
              'fillStyle': '#CCCCCC',
              'shadowColor': '#FFFFFF',
              'shadowOffsetY': 1,
              'shadowOffsetX': 0,
              'shadowBlur': 1},
 'gold': {'hasGradient': False,
          'hasOutline': False,
          'hasShadow': True,
          'hasEmboss': False,
          'pattern': 'none',
          'font': 'Auto',
          'fillStyle': '#b88c43',
          'shadowColor': '#FCC400',
          'shadowOffsetY': 1,
          'shadowOffsetX': 0,
          'shadowBlur': 1},
 'animeRed': {'hasGradient': True,
              'hasOutline': True,
              'hasShadow': True,
              'hasEmboss': False,
              'pattern': 'none',
              'font': 'Auto',
              'gradientAngle': 180,
              'gradientColor': '0.000|#d81961,0.220|#b81654,0.270|#9e1348,0.330|#95093e,0.380|#95093e,0.450|#ba3264,0.530|#ff5e99,0.620|#ffa0c3,0.690|#ffffff,0.770|#ff5e99,0.870|#d81961,1.000|#b81654',
              'lineColor': '#333333',
              'lineOffsetX': 1,
              'lineOffsetY': 0,
              'lineWidth': 3,
              'shadowBlur': 2,
              'shadowColor': '#383838',
              'shadowOffsetX': 2,
              'shadowOffsetY': 3},
 'animeSilver': {'hasGradient': True,
                 'hasOutline': True,
                 'hasShadow': True,
                 'hasEmboss': False,
                 'pattern': 'none',
                 'font': 'Auto',
                 'shadowColor': '#383838',
                 'shadowOffsetY': 3,
                 'shadowOffsetX': 2,
                 'shadowBlur': 2,
                 'lineColor': '#333333',
                 'lineWidth': 3,
                 'lineOffsetX': 1,
                 'lineOffsetY': 0,
                 'gradientAngle': 180,
                 'gradientColor': '0.000|#cecbb8,0.220|#b0ad9b,0.270|#94917e,0.330|#797768,0.380|#797768,0.450|#d9d9d9,0.610|#ffffff,0.700|#ffffff,0.870|#d6d7c7,1.000|#c9cbb6'},
 'animeGold': {'hasGradient': True,
               'hasOutline': True,
               'hasShadow': True,
               'hasEmboss': False,
               'pattern': 'none',
               'font': 'Auto',
               'shadowColor': '#383838',
               'shadowOffsetY': 3,
               'shadowOffsetX': 2,
               'shadowBlur': 2,
               'lineColor': '#333333',
               'lineWidth': 3,
               'lineOffsetX': 1,
               'lineOffsetY': 0,
               'gradientAngle': 180,
               'gradientColor': '0.000|#eee317,0.220|#dbbe15,0.270|#d0920c,0.330|#b57f0b,0.380|#d0920c,0.450|#ffff6b,0.610|#ffffff,0.700|#ffffff,0.870|#e5dd2d,1.000|#e3da23'},
 'promo': {'hasGradient': False,
           'hasOutline': True,
           'hasShadow': True,
           'hasEmboss': False,
           'pattern': 'none',
           'font': 'Auto',
           'fillStyle': '#c7080b',
           'shadowColor': '#333333',
           'shadowOffsetY': 0,
           'shadowOffsetX': 0,
           'shadowBlur': 1,
           'lineColor': '#8a1801',
           'lineWidth': 3,
           'lineOffsetX': 0,
           'lineOffsetY': 0},
 'embossGold': {'hasGradient': False,
                'hasOutline': False,
                'hasShadow': True,
                'hasEmboss': True,
                'pattern': 'none',
                'font': 'Auto',
                'fillStyle': '#d09b0e',
                'embossPitch': 90,
                'embossYaw': 90,
                'shadowBlur': 2,
                'shadowColor': '#333333',
                'shadowOffsetX': -1,
                'shadowOffsetY': 1},
 'embossPlatinum': {'hasGradient': False,
                    'hasOutline': False,
                    'hasShadow': True,
                    'hasEmboss': True,
                    'pattern': 'none',
                    'font': 'Auto',
                    'fillStyle': '#c0c0c0',
                    'embossPitch': 90,
                    'embossYaw': 90,
                    'shadowBlur': 2,
                    'shadowColor': '#4d4d4d',
                    'shadowOffsetX': -1,
                    'shadowOffsetY': 1},
 'rainbowSecretRare': {'hasGradient': False,
                       'hasOutline': True,
                       'hasShadow': False,
                       'hasEmboss': False,
                       'pattern': 'type2',
                       'font': 'Auto',
                       'lineColor': '#333333',
                       'lineOffsetX': 0,
                       'lineOffsetY': 0,
                       'lineWidth': 6}}

TITLE_FACES = {'font:title': {'key': 'title',
                'family': 'YGOSelectedTitle',
                'weight': '400',
                'size': 80,
                'sha256': '6468a5b0b28be7129570c74f39428969a206ef0db08883557c9fca1d0b94ae62',
                'path': 'assets/fonts/card-title.ttf',
                'pages': {'0': 'AAAAAP//////////////fwAAAAD///GN//9///////8=',
                          '1': 'AAAAAAAAAgAGAAwAAAAAAQAABAAAAAAAAAAAAAAAAAA=',
                          '2': 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAwAIAPwAAAAA=',
                          '3': 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAgAQAQAAAAAAAAA=',
                          '32': 'AAAZd0cAAQYQAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=',
                          '33': 'AAAAAEQAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=',
                          '34': 'BAAEQgAAAAAAAAAAMAAAAAAAAAAAAAAAAAAAAAAAAAA=',
                          '240': 'BwAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA='}},
 'font:arial_bold': {'key': 'arial_bold',
                     'family': 'YGOArialBold',
                     'weight': '700',
                     'size': 61,
                     'sha256': '766f06ac8761f82f25d032a220e89438f6064591af9915061f20b949efdedf69',
                     'path': 'assets/typography/arial-bold.ttf',
                     'pages': {'0': 'AAAAAP//////////////fwAAAAD///////////////8=',
                               '1': '//////////////////////////////////////////8=',
                               '2': '//////////////////////////////////////////8=',
                               '3': '/////////////////////PDX///7//////////////8=',
                               '4': '//////////////////////////////////////////8=',
                               '5': '/////////v///3/+/v/////m/v///////wD///8HHwA=',
                               '6': '////3/////////////////////////////////////8=',
                               '7': 'AAAAAAAAAAAAAP///////wAAAAAAAAAAAAAAAAAAAAA=',
                               '8': 'AAAAAAAAAAAAAAAAAAAAAAAAAAD//98/AADw//////8=',
                               '29': '/////////////////////////////////wcAAAAAAMA=',
                               '30': '//////////////////////////////////////////8=',
                               '31': '//8/P/////8/P/+q////P////////9//3//P7///3H8=',
                               '32': '///8/0f8HXYQAABAAPzxgwAAHwD/////AAAAAAAAAQA=',
                               '33': 'IADIAERAAAAAYBh4AAAAABAAPwAAAQAAAAAAAAAAAAA=',
                               '34': 'RIAmxgAKAAAAAQAAMwAAAAAAAAAAAAAAAAAAAAAAAAA=',
                               '35': 'BAABAAMAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=',
                               '37': 'BRARERAQEBAAAP///x8AABERDwADHAQUEJwAA0AAAAA=',
                               '38': 'AAAAAAAAABwFAAAAaYwAAAAAAAAAAAAAAAAAAAAAAAA=',
                               '44': 'AAAAAAAAAAAAAAAA/////wAAAAAAAAAAAAAAAAAAAAA=',
                               '46': 'AACAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=',
                               '167': 'AACA////////////////////////f/8AAAAAAAAAgP8=',
                               '171': 'AAAAAAAA////////PwAAAAAAAAAAAAAAAAAAAAAAAAA=',
                               '243': 'AgAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=',
                               '251': 'fwD44P//f1/b////////////////////AwD4//////8=',
                               '252': 'AAAAAAAAAAAAAADADwAAAAAAAAAAAAAAAAAAAAAAHAA=',
                               '253': 'AAAAAAAAAPAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAFDw=',
                               '254': 'AAAAAA8AAAAAAAAAAADf/////////////////////x8=',
                               '255': 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAABA='}},
 'font:ocg': {'key': 'ocg',
              'family': 'YGOOCG',
              'weight': '400',
              'size': 64,
              'sha256': '01a2ce067b2cdc4abc5363729daab3e40199a866f821295d1d3cdc3883cc9f91',
              'path': 'assets/typography/ocg-df-leisho-3.ttf',
              'pages': {'0': '/v//////////////////fwAAAACAAVMA3///f9////8=',
                        '1': 'DwAPAAAPAAAAMAwAAA8AAUBAAAADgAEAAAAAAAAAAAA=',
                        '2': 'AAAAAAAAAAAgAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=',
                        '3': 'AAAAAAAAAAAAAAAAAAAAAAAA/v/7A/7/+wMAAAAAAAA=',
                        '4': 'AgD//////////wIAAAAAAAAAAAAAAAAAAAAAAAAAAAA=',
                        '5': 'AQAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=',
                        '30': 'AAAAAAAAAAAAAAAAAAAAAAAAAAD//////////////wM=',
                        '32': 'AAAhM2MADQgAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=',
                        '33': 'CABAAAIIBAAKAAAA/wP/AwAADwAAAAAAAAAUAAAAAAA=',
                        '34': 'rQkC5KFfMCAAAAQAwwwAAMwAAAAgAACAAAAAAAAAAAA=',
                        '35': 'AAAEAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=',
                        '36': 'AAAAAAAAAAAAAAAA//8PAAAAAAAAAAAAAAAAAAAAAAA=',
                        '37': 'D5CZOTmZmZkECAAAAAAAAAAAAAADAAwwwMgAAACAAAA=',
                        '38': 'YAAAAAAAAAAFAAAAAKQAAAAAAAAAAAAAAAAAAAAAAAA=',
                        '44': 'AAAAAAAAAAAAAAAAAIAAAAAAAAAAAAAAAAAAAAAAAAA=',
                        '48': '7/8/oAAAAAD+////////////D3j+////////////f3g=',
                        '50': 'AAAAAAAABgIAAAAAAAAAAAAAAADwAQAAAAAAAAAAAAA=',
                        '51': 'CCAQAcwIQAgAJoIAAAAAeADAAHACAAAAECAAAAAAAAA=',
                        '78': 'i2/zQ0IlRpss6ODjBAAKQGVfNtt3eUkE1+zw4zpgxRg=',
                        '79': 'C+YDNACAUTfI4Ot+AIJpmEitVi0D6GCAHGaTrTrAaMU=',
                        '80': 'YKpWxn4/QALNg2EUIBB1ISEgEgcAMLxAJKZiRahgMAo=',
                        '81': 'FwJ0hQIEhJz7fxUUNH/iEWW27yJ1H/9gcDpAOMM2Y2c=',
                        '82': '2U2yILBGyQ+YvFBIOIY/oIgjFphJvjJSqyKk690ALMc=',
                        '83': '56HhJhuECo/rJ55VQcK/iRQASIVhY00IDH/Qqj7/zwU=',
                        '84': 'Gv8DqEF6QHtFRwKAAAXrOFHcBRA0mwxxlwMAAWZjBKQ=',
                        '85': '0IBRAADACkNxkMgwCAAAWNkOAPeAX0EAsAAQlBgAgGI=',
                        '86': 'QALQCQCCVgEEUAEIEB0QBcGEEAAlQFAQD0GKTQlADaY=',
                        '87': 'GatMkcAhgQmFxAMCcgYAgAQLCAAdFAkAyUlckAkAkBY=',
                        '88': 'ZQwgIhKEMyQDDJZHBAolQigAiNAASQxPohSq0zDYhz4=',
                        '89': 'BI5hH6R+hkGQw7strVcYIR4kSCo4EQROQAobFmANQIg=',
                        '90': 'CgIClSGCYBBDAgAERBQAgAAABAwAAABwBhrBAEoCAAw=',
                        '91': 'ABpAAAQURUApAPO9eAorBam7oL98QHmD/RId6fZbacU=',
                        '92': '9u9KRBUhAv9j7StAM9BCAgAQEwBCG8pdoAAAAgOnYSw=',
                        '93': 'gEjyj4QCAAAEWA0QALJIAJQYASAEUIA3ADJNaOpJvmg=',
                        '94': 'TBhCLiCoySG5ULCAHgB8/5qE4BTBKOABDodJrA8T290=',
                        '95': 'Gr77ieKislEiVcoyxj6Lkr8dj0MDZ5gyKDDAcxEII6k=',
                        '96': 'AMBlOuOPAgROLCWmPb+hADo+1IzJBnwx4AAq1YsB3w4=',
                        '97': 'S+MijIMRkfCUfSinrMn7QIREUweQWkREyD8BAEgA1PU=',
                        '98': 'AXdf7ELEHYmDayhJCUFC0h0G/llAGCI65LefOwPw6sA=',
                        '99': 'hhMCgoCJAOQAsqEQgEvEDAnTRImvHzRIWYJFDApCcAQ=',
                        '100': 'QKDIEEAxUEQEQAABgYJABQgBLGQwagUapmAUBc+QVmQ=',
                        '101': 'IQAAMRic8Msg4eJjTBC1AYxTg5qyuIEyepiECuczAgw=',
                        '102': 'zdY40LHhcpgeioTi9MNZBJpDwiNFSBTTkgJANkECvf8=',
                        '103': 'Cevw6MB90qVCwkvSf6Sv0KAaoTRHgtgLU8QbZZTSOsg=',
                        '104': 'HgDIQAYOFDNfYR+yiADQwCqgmKjFoWsWUK+0hYvABAY=',
                        '105': 'M/kEHm4FUaIABDh2B+24cwZEMhmBQBbIinwJY4QpBKo=',
                        '106': 'JBycyg5OYSfQCQCDRggMwRFggRANVAgJDgAKzBQFAAw=',
                        '107': 'MAREoIsAhGeIUhmKXoYYi1kuYEEQjL6cYWhciQCYCAA=',
                        '108': 'AIGaCBgAkMEHQKH0BYUNZE4xTQ4GSAr/MhaoLi6FCwA=',
                        '109': 'EBiEyiAObGkyAAAWWNaQA6BRaBoAkCQR4ZgmQ1Jdrh8=',
                        '110': 'oA8orvv6AFcIZECZgMhEwAWQQbEkhMSkNBo6YACQlME=',
                        '111': 'RoI6AA0YBsEiABCZUOARFVdBggAaBCoCTwAwiRPYakQ=',
                        '112': 'oooi7cARBUAAEAIBCIgBMSBGBAIA+AgPAIkAogAAAiI=',
                        '113': 'EIIQFkIAQBDAUmAS9FIAIBCFMIIAEQJCCkO1gOFwINo=',
                        '114': 'QCABCAA1ZfzBGQSrhgIUYocARACFkEZCXECFCgcygDM=',
                        '115': 'AATAuDDO0MAwwIAACAWlDZAKQAAAAgwoBWdEQClkIkE=',
                        '116': '6AIAAGRGfIQCACDeHYZJQAgKAMCEAAEgAIQQEM1CxwE=',
                        '117': 'OnAq1WiZjx1QvhI+9a7ZgcTOEiQoCC5zrCQ0SwwCHdQ=',
                        '118': 'AioAgJcAEQjEEUQRhhdFfd1JSV5AQJGHTCXE2LpEFEk=',
                        '119': 'khsAyHECgBXBAAAMagkAwgBIAkAhMEm6gCCAHKziCBA=',
                        '120': 'BBA0AOMAFIQgQAAgEJgUFMJwqgSIhiBUYgwTBICRECA=',
                        '121': 'gkAGAkAcAVSDA+nkJSGAhDPkECjARAnmAwomgdoSAQg=',
                        '122': 'AWmQlwFAhvhN4oEADgpRphoB7IEAxkGEuK0utu+sQYc=',
                        '123': 'VI0CS2ERaAJgu1cgoFAzBMCotPcCJBIB05oAIHEiyAA=',
                        '124': 'gSCegIoMgOEJsFGBMRAoQA4qpYm2aQ5iJURE0YWAVE0=',
                        '125': 'dSyxHwfYLYZ82UFYTkFuIgCCCJ4N+LftgIxmdROTFAg=',
                        '126': 'Mg4EyE5Ipm5KLHRmwCYBugzXXRgAAAAAAAAAAAAAAAA=',
                        '127': 'AAAAAAAAQAWgcDOBgU+lA+xVEGQaw0QjYhQ0AEMKCRo=',
                        '128': 'exilEwIBSKhABETFBoHd4vAaSC0mthYEWFBAbjKAEjE=',
                        '129': '5AcADAiCCkJASDuAYEgThw2FKDQZAynlRSMKh6klGFw=',
                        '130': 'pnfF2QBe6AOBAACnVM3GQQAoBKJguAorIACe2uoIGg4=',
                        '131': 'fkLAEQiJdgMhhgUBBAComKBGSMQFDSIgolRIkQGK1yg=',
                        '132': 'mHgIAAUWIjFAQ4AITvqiBhQIEZICIBSbUi5DFgBQEJA=',
                        '133': 'QQC6hUIwICALT6gHCC+AQJEFkxpQ3wEGAqIhMDAGgE4=',
                        '134': 'xAzIBASgAYAAYDHUgAgCCgAcKAAYjkEA0GoQyhDyAEs=',
                        '135': 'TScGFSACkIgAWqiCSUVQgQQgAIAEiAgs0QgFAAGAxEo=',
                        '136': 'oOBiAI4AQgpVMIxqDgml4AYpxEIUSLOAPoAwswIBPHM=',
                        '137': 'lBQNcCAMQAkaMEDAUaSUwMqNyAXClgykAQAENMgAEAE=',
                        '138': 'DVXNqSgk2hxCATdITXoPErQyKkX7MQXSlLhE3NdoykU=',
                        '139': 'l1DRLkMZCEIC0kidQJiXoAlUTQYAAAAAAAAAAAAAAAA=',
                        '140': 'AAAAAAAAgIRCVSEEBhwAFyR2EGGH/925n2UKXF0kETw=',
                        '141': 'sK1dAAAAAAAAAAAA0CjbACIEAAIIAQhEBJhArAqNKJA=',
                        '142': 'AIcB4AAEMQCUFyGCGQBUELIsGgICnANAYL0EiAwIAHk=',
                        '143': 'KBY8ukCGCMt0coCQHgAAAAAAANiI4YecNEASBGSukSc=',
                        '144': 'a+j75o9AZlOm7n9Tq+PktZ+GAgBIhSIBAkQASBYhoCA=',
                        '145': 'BAAkAoAgBQAAflQBLBasAYQqhRAUjDAFw/vD/fpgYJA=',
                        '146': 'QGQzQAASkJYxS4NO1ACCQSkBah2AIIACAICtApEmDJ8=',
                        '147': 'RIABZ2/ZJAwQKdAYAVAhUAAQ0ASQcAECSAHDYTIBAAE=',
                        '148': 'iAAZBwIIYgUyAQ5MBQSh8AIAAAAAAAAAAAAAAAAAAAA=',
                        '149': 'AAAAAAAAAAAAAAAAAACAAI2OXgO9IQRaiDRwESYAAAA=',
                        '150': 'AAAAEALFBIgVuAH4fBTtJWDtsDuJhdcb83piGgwNxQo=',
                        '151': '0eVKUpAEDWtco2ZSVysSFnKoARFJKRgASAkIEABgbIg=',
                        '152': 'bpGPBRIwkDlA+LBJoIgbAAAAAAAAhUIAWAAAmATqFHA=',
                        '153': 'KBYdYZNRAGAkGqcAAAAAAAAAwEMgcRgQcgEnqQRgBok=',
                        '154': 'IsAMAgAJgUAtYKCMNA4AAAAAAAAAIQEREYAa00zskgg=',
                        '155': 'QAAAhazHBhg+4BIFAIA0AAjAzoABbRIKQYZWCB4BJwA=',
                        '156': 'UTc9CDLgBU7AAYQEgQBAAQAAAAAAAAAAAAAAAKAaWQA=',
                        '157': 'yEMkiEgdAMhSAQNyE5gFBICCAAQQihQNVoAIAkCgBCc=',
                        '158': 'AAAATgAAAAAAAAAAAAAgowIZrqBgJgDfEPAXeyGB0Do=',
                        '159': 'gEEoAAMQAEgAzBSAzxTEAAAgIDABAAAAAAAAAAAAAAA=',
                        '164': 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAIAA=',
                        '167': 'AAAAAAAAAAAAAAAAAAAAAAEAAAAAAAMAAAAAAAAAABg=',
                        '227': 'AAAAAAAAAAAAAAAAAAAAAAAAAAAA8P//////////DwA=',
                        '228': 'AAAAAAAAAAAAAAAAAP////////////////8fAAAAAAA=',
                        '229': 'AAAAAPD//////////////wAAAAAAAAAAAAAAAAAAAAA=',
                        '230': 'AAAAAAAAAMD//////////////////wAAAAAAAAAAAPw=',
                        '231': '////fwAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=',
                        '249': 'AAAAAAACAAAAAAAAAAAAAAAAAAAAAAAAAAAAEAAAAAA=',
                        '250': 'AMD///8/AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=',
                        '255': '/v////////////9//v////////8AAAAAAAAAAD8AAAA='}},
 'font:link_rating': {'key': 'link_rating',
                      'family': 'YGOLinkRating',
                      'weight': '400',
                      'size': 61,
                      'sha256': 'b4f0525d4ecaf8090233ba605fe111459f55b8c8cf98e4c3ad51ed5cde3b6531',
                      'path': 'assets/fonts/Link-Scale-rog2_sans_serif_std_b_by_hammerbro101_dd8d7hb.otf',
                      'pages': {'0': '////////////////////fwAAAAD+//////////////8=',
                                '1': 'AAAAAAAAAgAGAAwAAwAAYQAAAAAAAAAAAQAAAAAAAAA=',
                                '3': '/x0AAIABRAAAAAAAAgAAAAAA/v/7A/7/+wMAAAAAAAA=',
                                '4': 'AgD//////////wIAAAAAAAAAAAAAAAAAAAAAAAAAAAA=',
                                '32': 'DAB/d2cADU4QAAAAAAAAAAAAAAAAAAAAAAAAIAAAAAA=',
                                '33': 'CAZIAAYIAAAAAAAA/w//jwAADwAAAAAAcAAUAMADAAA=',
                                '34': 'jQkG5KF/MDAAAAQAwwwAAMwAAAAgAACAAAAAAADAAAA=',
                                '35': 'AAAEAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=',
                                '36': 'AAAAAAAAAAAAAAAA////////AfD//z8AAAAAAAAEAAA=',
                                '37': '////////////DwFAAuQPAP7/MAAHAIwwwsoAADyAAAA=',
                                '38': 'b0AA8AAAAAAFAAAA/6QAAAAAAAAAAAAAAAAAAAAAAAA=',
                                '39': 'AAAAAAAAAAAAAAAAAADAfwAAAAACAAAAAAAAAAAAAAA=',
                                '46': 'AAAAAAAAAAAAAAAAAAAAAABAHYoBEAAAEgACARCrBAA=',
                                '47': '//////////3/////f//9///////9//////4/AAAAAAA=',
                                '48': '//8/sAEAQAD+////////////H3j+/////////////38=',
                                '50': 'AAAAAAD8//8PAAAAAAAAAAAAXmPw/wEAAAAAAAAAAAA=',
                                '51': 'KSBwQcwMSgqEZoIAAAAA+ODDwfF/AA8AEDkQAAAAAAA=',
                                '78': 'i2/zQ0IlRpss6ODjBAAKQGVfNtt3eUkE1+zw4zpgxRg=',
                                '79': 'C+YDNACAUTfI4Ot+AIJpmEitVi0D6GCAHGaTrTvAaMU=',
                                '80': 'YKpWxn4/QALNg2EUIBB1ISEgEgcAMLxAJKZiRahgMAo=',
                                '81': 'FwJ0hQIEhJz7fxUUNH/iEWW27yJ1H/9gcDpAOMM2Y2c=',
                                '82': '2U2yILBGyQ+YvFBoOIY/oIgjFphJvjJSqyKk690ALMc=',
                                '83': '56HhJhuECo/rJ55VQcK/iRQASIVhY00IDH/Qqj7/zwU=',
                                '84': 'Gv8DqEF6QHtFRwKAAAXrOFHcBRA0mwxxlwMAAWZjBKQ=',
                                '85': '0IBRAADACkNxkMhwCAAAWNkOAPeAX0EAsAAQlBgAgGI=',
                                '86': 'QALQCQCCVgEEUAkIEB0QBcGEEAIlQFAQD0WKTQlADaY=',
                                '87': 'GatMkcAhgQmFxAMCcgYAgAQLCAAdFAkAyUlckAkAkBY=',
                                '88': 'ZQwgIhKEMyQDDJZHBgolQigAiNAASQxPohSq0zDYhz4=',
                                '89': 'BI5hH6R+hkGQw7strVcYIR4kSCo4EQROQAobFmANQIg=',
                                '90': 'CgIClSGCYBBDAgAERBQAgAAABAwAAABwBhrBAEoCAAw=',
                                '91': 'ABpAAAQURUApAPO9eAorBam7oL98QHmD/RId6fZbacU=',
                                '92': '9u9KRBUhAv9j7StIN9BCAgAQEwBCG8pdoAAAAgOnYSw=',
                                '93': 'gEjyj4QCAAAEWA0QALJIAJQYASAEUIA3ADJNaOpJvmg=',
                                '94': 'TBhCLiCoySG5ULCAHgB8/5qE4BTBKOABDodJrA8T290=',
                                '95': 'Gr77ieKislEiVcoyxj6Lkr8dj0MDZ5gyKDDAcxEII6k=',
                                '96': 'AMBlOuOPAgROLCWmPb+hADo+1IzJBnwx4AAq1YsB3w4=',
                                '97': 'S+MijIMRkfCUfSinrMn7QIREUweQWkREyD8BAEgA1PU=',
                                '98': 'AXdf7ELEHYmDayhJCUFC0h0G/llAGCI65LefOwPw6sA=',
                                '99': 'hhMCgoCJAOQAsqEQgEvEDAnTRImvHzRIWYJFDApCcAQ=',
                                '100': 'QKDYEEAxUEQEQAIBgYJABQgBLGQwagUapmAUBc+QVmQ=',
                                '101': 'IQAAMRyc8Msg4eJjTBC1AYxTg5qyuIEyepiECuczAgw=',
                                '102': 'zdY40LHhcpgeioTi9MNZBJpDwiNFSBTTkgJANkECvf8=',
                                '103': 'Cevw6MB90qVCwkvSf6Sv0KAaoTRHgtgLU8QbZZTSOsg=',
                                '104': 'PgDIQAYOFDNfYR+yiADQwCrgmKjFoWsWUK+0hYvABAY=',
                                '105': 'M/kEHm4FUaIABDh2B+24cwZEMhmBQBbIinwJY4QpBKo=',
                                '106': 'JBycyg5OYSfQCQCDRggMwRFggRANVAgJDgAKzBQFAAw=',
                                '107': 'MAREoIsAhGeIUhmKXoYYi1kuYEEQjL6cYWhciQCYCAA=',
                                '108': 'AIGaCBgAkMEHQKH0BYUNZE4xTQ4GSAr/MhaoLi6FCwA=',
                                '109': 'EBiEyiAObGkyAAAWWNaQA6BRaBoAkCQR4ZgmQ1Jdrh8=',
                                '110': 'oA8orvv6AFcIZECZgMhEwAWQQbEkhMSkNBo6YACQlME=',
                                '111': 'RoI6AA0YBsEiABKZUOARFVdBggAaBCoCTwAwiRPYakQ=',
                                '112': '4ooi7cARBUAAEAIBCIgBMSBGBAIA+AgPAIkAogAAAiI=',
                                '113': 'EIIQFkIAQRDAUmAS9FIAIBCFMIIAEQJCCkO1gOFwINo=',
                                '114': 'QCABCAA1ZfzBGQSrhgIUYocARACFkEZCXECFCgcygDM=',
                                '115': 'AATAuDDO0MAwwIAACAWlDZAKQAAAAgwoBWdEQClkIkE=',
                                '116': '6AIAAGRGfIQCACDeHYZJQAgKAMCEAAEgAIQQEM1CxwE=',
                                '117': 'OnAq1WiZjx1QvhI+9a7ZgcTOEiQoCC5zrCQ0SwwCHdQ=',
                                '118': 'AioAgNcAEQjEEUQRhhdFfd1JSV5AQJGHTCXE2LpEFEk=',
                                '119': 'khsAyHECgBXBAAAMbgkAwgBIAkAhMEm6gCCAHKziCBA=',
                                '120': 'BBA0AOMAFIQgQAAgEJgUFMJwqgSIhiBUYgwTBICRECA=',
                                '121': 'gkAGAkAcAVSDA+nkJSGAhDPkECjARAvmAwomgdoSAQg=',
                                '122': 'AWmQlwFAhvhN4oEADgpRphoB7IEAxkGEuK0utu+sQYc=',
                                '123': 'VI0CS2ERaAJgu1cgoFAzBMCotPcCJBIB05oAIHEiyAA=',
                                '124': 'gSCewIoMgOEJsFGBMRAoQA4qpYm2aQ5iJURE0YWAVE0=',
                                '125': 'dSyxHwfYLYZ82UFYTkFuIgCCCJ4N+LftgIxmdROTFAg=',
                                '126': 'Mg4EyE5Ipm5KLHRmwi4BugzXXRgAAAAAAAAAAAAAAAA=',
                                '127': 'AAAAAAAAQAWgcDOBgU+lA+xVEGQaw0QjYhQ0AEMKCRo=',
                                '128': 'exilEwIBSKhABETFBoHd4vAaSC0mthYEWFBAbjKAEjE=',
                                '129': '5AcADAiCCkJASDuAYEgThw2FKDQZAynlRSMKh6klGFw=',
                                '130': 'pnfF2QBe6AOBAACnVM3GQQAoBKJguAorIACe2uoIGg4=',
                                '131': 'fkLAEQiJdgMhhgUBBAComKBGSMQFDSIgolRIkQGK1yg=',
                                '132': 'mHwIAAUWIjFAQ4AITvqiBhQIEZICIBSbUi5DFgBQEJA=',
                                '133': 'QQC6hUowIGALT6gHCC+AQJEFkxpQ3wEGAqIhMDAGgE4=',
                                '134': 'xAzIBASgAYAAYDHUgAgCCgAcKAAYjkEA0GoQyhDyAEs=',
                                '135': 'TScGFSACkIgAWqiCSUVQgQQgAIAEiAgs0QgFAAGQxEo=',
                                '136': 'oOBigI4AQgpVMIxqDgml4AYpxEIUSLOAPoAwswIBPHM=',
                                '137': 'lBQNcCAMQAkaMEDAUaSUwMqNyAXClgykAQAENMgAEAE=',
                                '138': 'DVXNqSgk2hxCATdITXoPErQyKkX7MQXSlLhE3NdoykU=',
                                '139': 'l1DRLkMZCEIC0kidQJiXoAlUTQYAAAAAAAAAAAAAAAA=',
                                '140': 'AAAAAAAAgIRCVSEEBhwAFyR2EGGH/925n2UKXF0kETw=',
                                '141': 'sK1dAAAAAAAAAAAA0CjbACIEAAIIAQhEBJhArAqNKJA=',
                                '142': 'AIcB4AAEMQCUFyGCGQBUELIsGgICnANAYb0EiAwIAHk=',
                                '143': 'KBY8ukCGCMt0coCQHgAAAAAAANiI4YecNEASBGSukSc=',
                                '144': 'a+j75o9AZlOm7n9Tq+PktZ+GAgBIhSIBAkQASBYhoCA=',
                                '145': 'BAAkAoAgBQAAflQBLBasAYQqhRAUnDIFw/vD/fpgYJA=',
                                '146': 'QGQzQAASkJYxS4NO1ACCQSkBah2AIIACAICtApEmDJ8=',
                                '147': 'RIABZ2/ZJAwQKdAYAVAhUAAQ0ASQcAECSAHDYTIBAAE=',
                                '148': 'iAAZBwIIYgUyAQ5MBQSh8AIAAAAAAAAAAAAAAAAAAAA=',
                                '149': 'AAAAAAAAAAAAAAAAAACAAI2OXgO9IQRaiDRwESYAAAA=',
                                '150': 'AAAAEALFBIgVuAH4fBTtJWDtsDuJhdcb83piGgwNxQo=',
                                '151': '0eVKUpAEDWtco2ZSVysSFnKoARFJKRgASAkIEABgbIg=',
                                '152': 'bpGPBRIwkTlA+LBNoIgbAAAAAAAAhUIAWAAAmATqFHA=',
                                '153': 'KBYdYZNRAGAkGqcAAAAAAAAAwEMgcRgQcgEnqQRgBok=',
                                '154': 'IsAMAgAJgUAtYKSMNA4AAAAAAAAAIQEREYAa00zskgg=',
                                '155': 'QAAAhazHBhg+4BIFAIA0AAjAzoABbRIKQYZWCB4BJwA=',
                                '156': 'UTc9CDLgBU7AAYQEgQBAAQAAAAAAAAAAAAAAAKAaWQA=',
                                '157': 'yEMkiEgdAMhSAQNyE5gFBICCAAQQihQNVoCIAkCgBCc=',
                                '158': 'AAAATgAAAAAAAAAAAAAgswIZrqBgJjDfEPAXeyGB0Do=',
                                '159': 'gEEoAAMQAEgAzBSAzxTEAAAgIDABAAAAAAAAAAAAAAA=',
                                '249': 'AAAAAAACAAAAAAAAAAAAAAAAAAAAAAAAAAAAEAAAAAA=',
                                '250': 'AMD///8/AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=',
                                '251': 'BgAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=',
                                '254': 'AAAAAAAA7/8fAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=',
                                '255': '/v////////////9//v////////8AAAAAAAAAAD8BAAA='}}}

NAME_RECIPE_PROVIDER = {
    'kind': 'render',
    'id': 'name-recipes',
    'path': 'assets/typography/name-recipes.json',
    'sha256': '67afe501016345d0e23635a27b3e2555f47604b8e249a0c37e68158dc072d6bb',
}


def name_recipe_provider_matches(data: Any, sha256: str) -> bool:
    if sha256 != NAME_RECIPE_PROVIDER['sha256']:
        return False
    # JSON serialization distinguishes Boolean true from the numeric value 1.
    active = {'recipes': TITLE_RECIPES, 'faces': TITLE_FACES}
    return json.dumps(data, sort_keys=True) == json.dumps(active, sort_keys=True)


_TITLE_PICKER_SYMBOLS = frozenset('●ЯⱯØ™©★∞☆')


@lru_cache(maxsize=None)
def _title_cmap_page(font_id: str, page: int) -> bytes:
    return base64.b64decode(TITLE_FACES[font_id]['pages'].get(str(page), ''))


def _title_face_covers(font_id: str, text: str) -> bool:
    for char in text:
        scalar = ord(char)
        page, index = divmod(scalar, 256)
        bits = _title_cmap_page(font_id, page)
        if not bits or not bits[index // 8] & (1 << (index & 7)):
            return False
    return True


def _title_clusters(text: str) -> list[str]:
    clusters: list[str] = []
    for char in text:
        previous = clusters[-1] if clusters else ''
        if previous and (unicodedata.category(char).startswith('M') or 0x1F3FB <= ord(char) <= 0x1F3FF or char == '\u200d' or previous.endswith('\u200d')):
            clusters[-1] += char
        else:
            clusters.append(char)
    return clusters


def _name_outline_enabled(model: dict[str, Any]) -> bool:
    enabled = model.get("nameOutline", False)
    if type(enabled) is not bool:
        raise CompositionModelError("nameOutline", "type")
    return enabled


def selected_title_plan(model: dict[str, Any]) -> dict | None:
    """Pure effective C08 title recipe, glyph runs and source requirements (JS selectedTitlePlan)."""
    name_outline = _name_outline_enabled(model)
    if not any(key in model for key in ('namePreset', 'namePattern', 'nameFont')):
        return None
    preset = model.get('namePreset', 'auto')
    pattern_choice = model.get('namePattern', 'preset')
    font = model.get('nameFont', 'auto')
    if not isinstance(preset, str) or preset not in TITLE_RECIPES:
        raise CompositionModelError('namePreset', 'range')
    if pattern_choice not in ('preset', 'none', *(f'type{i}' for i in range(1, 10))):
        raise CompositionModelError('namePattern', 'range')
    if font not in ('auto', 'ocg'):
        raise CompositionModelError('nameFont', 'range')
    recipe = TITLE_RECIPES[preset]
    primary = 'font:ocg' if font == 'ocg' else 'font:arial_bold' if recipe['font'] == 'Arial' else 'font:title'
    pattern = recipe['pattern'] if pattern_choice == 'preset' else pattern_choice
    pattern_id = None if pattern == 'none' else f'name-pattern:{pattern}'
    recipe_provider = dict(NAME_RECIPE_PROVIDER) if preset != 'auto' or font == 'ocg' or pattern_id else None
    pattern_blend_mode = 'multiply' if pattern == 'type5' else 'lighter' if pattern == 'type7' else 'source-atop'
    pattern_override_fill = pattern in ('type5', 'type7')
    name = model.get('name')
    name = '' if name is None else name
    if not isinstance(name, str):
        raise CompositionModelError('name', 'type')
    text = _single_line(name)
    font_ids = {primary: None}
    runs = []
    for cluster in _title_clusters(text):
        fallback = ['font:ocg'] if cluster == 'Ɐ' else ['font:link_rating', 'font:ocg'] if cluster in _TITLE_PICKER_SYMBOLS else ['font:ocg']
        face_id = next((ident for ident in (primary, *fallback) if _title_face_covers(ident, cluster)), None)
        if face_id is None:
            raise CompositionModelError('name', 'unavailable', f'No bundled title face for {cluster}')
        face = TITLE_FACES[face_id]
        size = int(TITLE_FACES[primary]['size'] * 0.775 + 0.5) if face_id == 'font:link_rating' and face_id != primary else min(face['size'], TITLE_FACES[primary]['size'])
        font_ids[face_id] = None
        if runs and runs[-1]['fontId'] == face_id and runs[-1]['size'] == size:
            runs[-1]['text'] += cluster
        else:
            runs.append({'fontId': face_id, 'size': size, 'text': cluster})
    return {'preset': preset, 'font': font, 'primary': primary, 'pattern': pattern, 'patternId': pattern_id, 'recipeProvider': recipe_provider, 'patternBlendMode': pattern_blend_mode,
            'patternOverrideFill': pattern_override_fill, 'nameOutline': name_outline,
            'recipe': dict(recipe), 'fontIds': list(font_ids), 'runs': runs}


_TITLE_LAYER_WIDTH = 618
_TITLE_LAYER_HEIGHT = 158
_NAME_OUTLINE_RADIUS = 2


def _name_outline_layer(glyph: Image.Image, fill: Image.Image) -> Image.Image:
    # A 3x3 max filter plus the four radius-two offsets gives the same
    # circular neighborhood as the browser. Keep glyph and fill independent.
    radius = _NAME_OUTLINE_RADIUS
    with Image.new("L", (glyph.width + 2 * radius, glyph.height + 2 * radius)) as padded:
        padded.paste(glyph, (radius, radius))
        edge = padded.filter(ImageFilter.MaxFilter(3))
        try:
            for offset in ((-radius, 0), (radius, 0), (0, -radius), (0, radius)):
                with Image.new("L", padded.size) as shifted:
                    shifted.paste(padded, offset)
                    expanded = ImageChops.lighter(edge, shifted)
                edge.close()
                edge = expanded
            luminance = sum((299 * r + 587 * g + 114 * b) * a for r, g, b, a in fill.getdata())
            color = 255 if luminance < 128000 * sum(glyph.getdata()) else 0
            with ImageChops.subtract(edge, padded) as ring:
                outline = Image.new("RGBA", padded.size, (color, color, color, 255))
                outline.putalpha(ring)
            return outline
        finally:
            edge.close()


def _title_gradient(recipe:dict, box:tuple, auto_color:str, own) -> Image.Image:
    if not recipe.get('hasGradient'):
        return own(Image.new('RGBA',(_TITLE_LAYER_WIDTH,_TITLE_LAYER_HEIGHT),recipe.get('fillStyle',auto_color)))
    # Reference preset gradients all run 180 degrees, bottom to top.
    stops=[(float(offset),ImageColor.getrgb(color)) for offset,color in (stop.split('|') for stop in recipe['gradientColor'].split(','))]
    fill=own(Image.new('RGBA',(_TITLE_LAYER_WIDTH,_TITLE_LAYER_HEIGHT)))
    draw=ImageDraw.Draw(fill)
    _,top,_,height=box
    for y in range(_TITLE_LAYER_HEIGHT):
        t=max(0.,min(1.,(top+height-y)/height))
        for (a,ac),(b,bc) in zip(stops,stops[1:]):
            if a<=t<=b:
                ratio=(t-a)/(b-a)
                rgb=tuple(round(c+(d-c)*ratio) for c,d in zip(ac,bc))
                break
        else: rgb=stops[0][1] if t<stops[0][0] else stops[-1][1]
        draw.line((0,y,_TITLE_LAYER_WIDTH-1,y),fill=(*rgb,255))
    return fill


def _title_pattern_blend_pixel(background: tuple[int, int, int, int], texture: tuple[int, int, int, int], mode: str) -> tuple[int, int, int, int]:
    """Canvas-compatible straight-RGBA result from premultiplied blend channels.

    `lighter` adds premultiplied components before saturating. Multiply is source-over
    with the multiply blend term, and source-atop retains destination coverage.
    """
    ba, ta = background[3] / 255, texture[3] / 255
    if mode == "source-atop":
        alpha = ba
        premultiplied = [ba * (s * ta + b * (1 - ta)) for b, s in zip(background[:3], texture[:3])]
    elif mode == "lighter":
        alpha = min(1., ba + ta)
        premultiplied = [min(255., b * ba + s * ta) for b, s in zip(background[:3], texture[:3])]
    elif mode == "multiply":
        alpha = ta + ba * (1 - ta)
        premultiplied = [b * ba * (1 - ta) + s * ta * (1 - ba) + (b * s / 255) * ba * ta
                         for b, s in zip(background[:3], texture[:3])]
    else:
        raise ValueError(f"unsupported name pattern blend mode: {mode}")
    if not alpha:
        return (0, 0, 0, 0)
    return (*[max(0, min(255, math.floor(value / alpha + 0.5))) for value in premultiplied],
            math.floor(255 * alpha + 0.5))


def _blend_title_pattern(background: Image.Image, texture: Image.Image, mode: str, own) -> Image.Image:
    assert background.mode == texture.mode == 'RGBA' and background.size == texture.size
    out = own(Image.new('RGBA', background.size))
    out.putdata([_title_pattern_blend_pixel(b, s, mode) for b, s in zip(background.getdata(), texture.getdata())])
    return out


def _emboss_title_pixels(pixels: bytes, width: int, height: int) -> bytes:
    """CPU form of the local reference's distance-height / inverted Sobel / bilateral light.

    Current Embossed Gold/Platinum recipes use 90-degree pitch and yaw, maxHeight 8,
    light intensity +/-0.9. The input is already clipped to glyph alpha; retain that alpha.
    """
    height_map = bytearray(width * height)
    normals = bytearray(width * height * 3)
    result = bytearray(pixels)
    # floor(255/8) = 31, so searching beyond radius nine cannot affect a height value.
    nearest = sorted((dx*dx + dy*dy, dx, dy) for dy in range(-9,10) for dx in range(-9,10)
                     if dx*dx + dy*dy <= 81)
    for y in range(height):
        for x in range(width):
            index = y*width+x
            if not pixels[index*4+3]:
                continue
            value = 255
            for distance_squared, dx, dy in nearest:
                nx, ny = x+dx, y+dy
                if nx<0 or ny<0 or nx>=width or ny>=height or not pixels[(ny*width+nx)*4+3]:
                    # The reference distance transform stores the distance in a byte before scaling.
                    value = min(255, 31*math.floor(math.sqrt(distance_squared)+0.5))
                    break
            height_map[index] = value

    def sample_height(x: int, y: int) -> int:
        return height_map[y*width+x] if 0<=x<width and 0<=y<height else 0

    dz = (1+2**9)/2.5
    for y in range(height):
        for x in range(width):
            index = y*width+x
            if not pixels[index*4+3]:
                continue
            tl, l, bl = sample_height(x-1,y-1), sample_height(x-1,y), sample_height(x-1,y+1)
            tr, r, br = sample_height(x+1,y-1), sample_height(x+1,y), sample_height(x+1,y+1)
            t, b = sample_height(x,y-1), sample_height(x,y+1)
            # Equivalent top-left raster orientation of reference inverted-height Sobel shader.
            dx = tl + 2*l + bl - tr - 2*r - br
            dy = tl + 2*t + tr - bl - 2*b - br
            magnitude = math.sqrt(dx*dx+dy*dy+dz*dz)
            normals[index*3] = math.floor(127.5*(dx/magnitude+1)+0.5)
            normals[index*3+1] = math.floor(127.5*(dy/magnitude+1)+0.5)
            normals[index*3+2] = math.floor(255*dz/magnitude+0.5)

    # Reference bilateral diameter 9, sigmaSpace20, sigmaColor70, current light vector +X.
    # Color weights use RGB normals; only filtered X contributes to the current light vector.
    spatial = [(dx,dy,-(dx*dx+dy*dy)/(2*20*20)) for dy in range(-4,5) for dx in range(-4,5)]
    for y in range(height):
        for x in range(width):
            index = y*width+x
            pixel, center = index*4,index*3
            if not pixels[pixel+3]:
                continue
            weighted,total = 0.,0.
            for dx,dy,exponent in spatial:
                nx,ny = x+dx,y+dy
                if nx<0 or ny<0 or nx>=width or ny>=height:
                    continue
                neighbor = (ny*width+nx)*3
                dr = normals[center]-normals[neighbor]
                dg = normals[center+1]-normals[neighbor+1]
                db = normals[center+2]-normals[neighbor+2]
                weight = math.exp(exponent-(dr*dr+dg*dg+db*db)/(2*70*70))
                weighted += weight*normals[neighbor]
                total += weight
            filtered_x = math.floor(weighted/total+0.5)
            intensity = max(-0.9,min(0.9,0.9*(filtered_x/127.5-1)))
            for channel in range(3):
                result[pixel+channel] = max(0,min(255,math.floor(pixels[pixel+channel]+255*intensity+0.5)))
    return bytes(result)


def prepare_checked_selected_title(job, front, *, operation, generation, is_current, pattern_identity=None,
                                   frame_opacity=1, art_mode=None, frame_region_opacity=None, background_frame=None):
    """The native selected-title contribution for a genuine checked front.

    The owner supplies the registered pattern identity for an active pattern,
    independently resolved on the server. P04's actual material producer
    validates it against the exact registry; no request path is used here.
    The caller authenticates its same-front private target through transfer.
    """
    return _prepare_checked_selected_title(
        job, front, operation=operation, generation=generation, is_current=is_current,
        pattern_identity=pattern_identity, frame_opacity=frame_opacity, frame_region_opacity=frame_region_opacity,
        background_frame=background_frame,
    )


def _prepare_checked_selected_title(job, front, *, operation, generation, is_current, pattern_identity,
                                    frame_opacity, frame_region_opacity=None, background_frame=None, pdf=None):
    from .pdf_builder import Job, prepare_job_face, prepare_job_title_material

    if pdf is None and (type(job) is not Job or operation is None or type(generation) is not int or generation < 0
            or not callable(is_current) or type(front) is not MappingProxyType
            or set(front) != {"tileId", "editGroupId", "copyIds", "model", "watermark", "editionPlan",
                              "titlePlan", "drawPlan", "ordinary"}
            or any(type(front[key]) is not str or not front[key] for key in ("tileId", "editGroupId"))
            or type(front["copyIds"]) is not tuple or not front["copyIds"]
            or any(type(copy_id) is not str or not copy_id for copy_id in front["copyIds"])
            or len(set(front["copyIds"])) != len(front["copyIds"])):
        raise OrdinaryTextUnavailable("name", "invalid-owner-material")
    job_id, attempt = (job.job_id, job.attempt) if pdf is None else (None, None)
    copies = front["copyIds"]
    lock = threading.RLock()
    released = False
    leases = []
    font_leases = {}
    faces = {}
    tokens = []
    pattern_lease = pattern = None
    scratch = []
    snapshot_json = None
    target = None
    source_results = ()

    def owner_current(at_operation, at_job, at_generation, at_copies):
        return (at_operation is operation and at_job is job and at_generation == generation
                and at_copies == copies and is_current(operation, job, generation, front, copies) is True)

    def assert_current(*, check_snapshot=False):
        if pdf is not None:
            return pdf.check_cancelled()
        with lock:
            if (released or job.job_id != job_id or job.attempt != attempt or front["copyIds"] is not copies
                    or not owner_current(operation, job, generation, copies)):
                raise OrdinaryTextUnavailable("name", "changed-owner-material")
            if (check_snapshot and json.dumps(_checked_native_snapshot(front), sort_keys=True,
                                             allow_nan=False) != snapshot_json):
                raise OrdinaryTextUnavailable("name", "changed-owner-material")
            if target is not None and target[1](operation, job, generation, front, copies, target[0]) is not True:
                raise OrdinaryTextUnavailable("name", "changed-owner-material")
            for lease in leases:
                lease.assert_current()

    def own(image):
        scratch.append(image)
        return image

    def close_image(image):
        image.close()
        scratch[:] = [item for item in scratch if item is not image]

    def retire_scratch():
        failure = None
        for image in list(scratch):
            try:
                close_image(image)
            except BaseException as error:
                if failure is None:
                    failure = error
        if failure is not None:
            raise failure

    def release():
        nonlocal released, source_results, pattern_lease, pattern
        with lock:
            released = True
            source_results = ()
            failure = None
            try:
                retire_scratch()
            except BaseException as error:
                failure = error
            tokens.clear()
            faces.clear()
            font_leases.clear()
            pattern_lease = pattern = None
            for lease in list(leases):
                try:
                    lease.revoke()
                    leases.remove(lease)
                except BaseException as error:
                    if failure is None:
                        failure = error
            if failure is not None:
                raise failure

    if pdf is not None:
        pdf.defer_release(release, "selected title")

    def fail(error):
        failure = OrdinaryTextUnavailable("name", "raster-budget") if isinstance(error, MemoryError) else error
        if pdf is not None:
            if failure is not error:
                raise failure from error
            raise failure
        try:
            release()
        except BaseException as cleanup:
            failure.retry_cleanup = release
            raise failure from cleanup
        if failure is not error:
            raise failure from error
        raise failure

    def source_failure(asset_id, reason):
        return assets.RequiredAssetUnavailableError(
            "The checked card title source could not be used.",
            [{"assetId": asset_id, "copyIds": list(copies),
              "failures": [{"variant": "shared", "reason": reason}], "standardUsable": None}],
        )

    def acquire_material(identity):
        assert_current()
        try:
            lease = prepare_job_title_material(job, identity, operation=operation, generation=generation,
                                               copy_ids=copies, is_current=owner_current)
        except assets.NativeFaceStaleError:
            raise
        except assets.SourceError as error:
            raise source_failure(identity["id"], error.reason) from error
        if type(lease) is not assets.NativeTitleMaterialLease:
            raise source_failure(identity["id"], "invalid")
        leases.append(lease)
        if lease.identity != identity or lease.copy_ids != copies:
            raise source_failure(identity["id"], "invalid")
        assert_current()
        return lease

    def face_for(font_id, size):
        if pdf is not None:
            return pdf.font_for(font_id, size, source_failure)
        assert_current()
        try:
            face = font_leases[font_id].font_for(size)
        except assets.NativeFaceStaleError:
            raise
        except assets.SourceError as error:
            raise source_failure(font_id, error.reason) from error
        key = (font_id, size)
        if (not isinstance(face, ImageFont.FreeTypeFont) or face.size != size
                or (key in faces and faces[key] is not face)):
            raise source_failure(font_id, "invalid")
        faces[key] = face
        assert_current()
        return face

    def checked_title():
        nonlocal snapshot_json, pattern_lease, pattern
        snapshot = _checked_native_snapshot(front)
        snapshot_json = json.dumps(snapshot, sort_keys=True, allow_nan=False)
        model = snapshot["model"]
        plan = selected_title_plan(model)
        expected = plan_checked_ordinary_front(
            model, snapshot["watermark"], snapshot["editionPlan"], ordinary_face_policy, title_plan=plan,
            frame_opacity=frame_opacity, frame_region_opacity=frame_region_opacity,
            background_frame=background_frame,
        )
        supplied = {key: snapshot[key] for key in ("drawPlan", "titlePlan", "ordinary")}
        if json.dumps(expected, sort_keys=True, allow_nan=False) != json.dumps(supplied, sort_keys=True, allow_nan=False):
            raise OrdinaryTextUnavailable("name", "invalid-owner-material")
        assert_current(check_snapshot=True)
        if plan is None:
            if pattern_identity is not None:
                raise OrdinaryTextUnavailable("name", "invalid-owner-material")
            return snapshot, None

        if plan["recipeProvider"]:
            identity = dict(NAME_RECIPE_PROVIDER, version="p05-name-recipes-v1-67afe5010163")
            recipe_lease = acquire_material(identity)
            try:
                data = recipe_lease.copy_bytes()
                if type(data) is not bytes or hashlib.sha256(data).hexdigest() != identity["sha256"]:
                    raise source_failure(identity["id"], "invalid")
                decoded = json.loads(data.decode("utf-8", errors="strict"))
            except (UnicodeError, json.JSONDecodeError) as error:
                raise source_failure(identity["id"], "decode") from error
            if not name_recipe_provider_matches(decoded, identity["sha256"]):
                raise source_failure(identity["id"], "invalid")
            assert_current()

        for font_id in plan["fontIds"]:
            profile = TITLE_FACES[font_id]
            identity = ({"fontId": font_id, "version": "p06-arial-bold-766f06ac8761",
                         "path": profile["path"], "sha256": profile["sha256"]}
                        if font_id == "font:arial_bold" else ordinary_face_policy.identity(font_id))
            if identity is None or identity["path"] != profile["path"] or identity["sha256"] != profile["sha256"]:
                raise source_failure(font_id, "invalid")
            assert_current()
            try:
                lease = prepare_job_face(job, identity, style_id="intrinsic", operation=operation,
                                         generation=generation, copy_ids=copies, is_current=owner_current)
            except assets.NativeFaceStaleError:
                raise
            except assets.SourceError as error:
                raise source_failure(font_id, error.reason) from error
            if type(lease) is not assets.NativeFaceLease:
                raise source_failure(font_id, "invalid")
            leases.append(lease)
            if lease.identity != identity or lease.style_id != "intrinsic" or lease.copy_ids != copies:
                raise source_failure(font_id, "invalid")
            font_leases[font_id] = lease
            assert_current()
            if not any(run["fontId"] == font_id for run in plan["runs"]):
                # The plan still requires its primary face for an empty name.
                face_for(font_id, profile["size"])

        if plan["patternId"]:
            if type(pattern_identity) is not MappingProxyType:
                raise source_failure(plan["patternId"], "invalid")
            identity = _checked_native_snapshot(pattern_identity)
            if (set(identity) != {"kind", "id", "version", "path", "sha256"}
                    or identity["kind"] != "render" or identity["id"] != plan["patternId"]
                    or identity["path"] != "assets/" + assets.source_rel(plan["patternId"])):
                raise source_failure(plan["patternId"], "invalid")
            pattern_lease = acquire_material(identity)
            try:
                pattern = pattern_lease.pattern_image()
            except assets.NativeFaceStaleError:
                raise
            except assets.SourceError as error:
                raise source_failure(plan["patternId"], error.reason) from error
            if not isinstance(pattern, Image.Image) or pattern.mode != "RGBA" or min(pattern.size) <= 0:
                raise source_failure(plan["patternId"], "invalid")
            assert_current()
        elif pattern_identity is not None:
            raise OrdinaryTextUnavailable("name", "invalid-owner-material")
        return snapshot, plan

    try:
        assert_current()
        if pdf is None:
            snapshot, plan = checked_title()
            if plan is None:
                return None
        else:
            snapshot = pdf.snapshot
            plan = snapshot["titlePlan"]
            if plan is None:
                return None
            for font_id in plan["fontIds"]:
                if not any(run["fontId"] == font_id for run in plan["runs"]):
                    face_for(font_id, TITLE_FACES[font_id]["size"])
            if plan["patternId"]:
                pattern = pdf.pack_images.get((plan["patternId"], "shared"))
                if pattern is None:
                    raise source_failure(plan["patternId"], "missing")

        model = snapshot["model"]
        draw_plan = snapshot["drawPlan"]
        title_regions = draw_plan.get("frameRegions")
        backdrop_opacity = (min(title_regions["title"], title_regions["outline"]) if title_regions else
                            frame_planning_opacity({"frameOpacity": frame_opacity, "frameRegionOpacity": frame_region_opacity}))
        recipe = plan["recipe"]
        tracking = 0.93 if plan["primary"] == "font:arial_bold" else 0.985 if plan["primary"] == "font:ocg" else 1
        baseline = 114 - (3 if plan["primary"] == "font:arial_bold" and model["cardCategory"] == "skill" else 0)
        outline_width = math.ceil(recipe["lineWidth"] / 2) if recipe.get("hasOutline") else 0
        advance = left = right = ascent = descent = 0
        for run in plan["runs"]:
            font = face_for(run["fontId"], run["size"])
            try:
                bounds = font.getbbox(run["text"], anchor="ls")
                width = font.getlength(run["text"])
                outline = font.getbbox(run["text"], anchor="ls", stroke_width=outline_width) if outline_width else None
            except (OSError, ValueError) as error:
                raise source_failure(run["fontId"], "invalid") from error
            assert_current()
            l, t, r, b = bounds
            if not all(math.isfinite(v) for v in (*bounds, width, *(outline or ()))) or width < 0 or l > r or t > b:
                raise source_failure(run["fontId"], "invalid")
            tokens.append({**run, "font": font, "x": advance, "bounds": bounds, "outline": outline})
            left = min(left, advance + l * tracking)
            right = max(right, advance + r * tracking)
            ascent, descent = max(ascent, -t), max(descent, b)
            advance += width * tracking
        outline_padding = (recipe["lineWidth"] / 2 + max(abs(recipe.get("lineOffsetX", 0)),
                           abs(recipe.get("lineOffsetY", 0)))) if outline_width else 0
        shadow_padding = (2 * recipe.get("shadowBlur", 0) + max(abs(recipe.get("shadowOffsetX", 0)),
                          abs(recipe.get("shadowOffsetY", 0)))) if recipe.get("hasShadow") else 0
        padding = math.ceil(outline_padding + shadow_padding + 2)
        width = max(1, right - left)
        pad_y = 3

        def title_layout(horizontal_padding):
            scale = min(1, (_TITLE_LAYER_WIDTH - 2 * horizontal_padding) / width)
            if baseline - ascent - padding < 0 or baseline + descent + padding >= _TITLE_LAYER_HEIGHT or scale <= 0:
                raise OrdinaryTextUnavailable("name", "ink-outside-box")
            origin = horizontal_padding - left * scale
            box = (horizontal_padding, baseline - ascent, max(1, width * scale), max(1, ascent + descent))
            token_scale = scale * tracking
            # Reserve three transparent destination pixels around each glyph tile.
            pad_x = max(3, math.ceil(3 / token_scale))

            # Check the scratch budget for every layout before allocating masks.
            pixels = 12 * _TITLE_LAYER_WIDTH * _TITLE_LAYER_HEIGHT
            for token in tokens:
                for bounds in (token["bounds"], token["outline"]):
                    if bounds is not None:
                        l, t, r, b = bounds
                        w, h = math.ceil(r - l + 2 * pad_x), math.ceil(b - t + 2 * pad_y)
                        if min(w, h) <= 0:
                            raise OrdinaryTextUnavailable("name", "unmeasurable")
                        pixels += (w + max(1, math.ceil(w * token_scale))) * h
            if 16 * pixels > MAX_SOURCE_BYTES:
                raise OrdinaryTextUnavailable("name", "raster-budget")
            assert_current(check_snapshot=True)
            return scale, origin, box, token_scale, pad_x

        layout = title_layout(padding)

        class HorizontalTitleOverflow(OrdinaryTextUnavailable):
            pass

        def round_edge(value):
            return math.floor(value + 0.5)

        def mask_for(layout, outline=False):
            scale, origin, _, token_scale, pad_x = layout
            mask = own(Image.new("L", (_TITLE_LAYER_WIDTH, _TITLE_LAYER_HEIGHT)))
            stroke = outline_width if outline else 0
            ox = recipe.get("lineOffsetX", 0) if outline else 0
            oy = recipe.get("lineOffsetY", 0) if outline else 0
            for token in tokens:
                assert_current()
                font = face_for(token["fontId"], token["size"])
                if font is not token["font"]:
                    raise source_failure(token["fontId"], "invalid")
                l, t, r, b = token["outline"] if outline else token["bounds"]
                tile = own(Image.new("L", (math.ceil(r - l + 2 * pad_x), math.ceil(b - t + 2 * pad_y))))
                ImageDraw.Draw(tile).text((pad_x - l, pad_y - t), token["text"], anchor="ls", font=font,
                                          fill=255, stroke_width=stroke, stroke_fill=255)
                assert_current()
                raw = tile.getbbox()
                if raw and (raw[0] == 0 or raw[1] == 0 or raw[2] == tile.width or raw[3] == tile.height):
                    raise OrdinaryTextUnavailable("name", "ink-outside-box", font_id=token["fontId"])
                scaled = own(tile.resize((max(1, round_edge(tile.width * token_scale)), tile.height),
                                         Image.Resampling.LANCZOS))
                close_image(tile)
                x = round_edge(origin + token["x"] * scale + (l - pad_x) * token_scale + ox)
                y = round_edge(baseline + t - pad_y + oy)
                ink = scaled.getbbox()
                if ink is not None:
                    if ink[0] == 0 or ink[1] == 0 or ink[2] == scaled.width or ink[3] == scaled.height:
                        raise OrdinaryTextUnavailable("name", "ink-outside-box", font_id=token["fontId"])
                    dest = (x + ink[0], y + ink[1], x + ink[2], y + ink[3])
                    if dest[1] < 0 or dest[3] > mask.height:
                        raise OrdinaryTextUnavailable("name", "ink-outside-box", font_id=token["fontId"])
                    if dest[0] < 0 or dest[2] > mask.width:
                        failure = HorizontalTitleOverflow if token_scale < 1 else OrdinaryTextUnavailable
                        raise failure("name", "ink-outside-box", font_id=token["fontId"])
                    clipped = own(scaled.crop(ink))
                    other = own(mask.crop(dest))
                    merged = own(ImageChops.lighter(other, clipped))
                    mask.paste(merged, dest[:2])
                    for image in (merged, other, clipped):
                        close_image(image)
                elif any(ch not in _ORDINARY_EFFECT_SPACE for ch in token["text"]):
                    raise OrdinaryTextUnavailable("name", "unmeasurable", font_id=token["fontId"])
                close_image(scaled)
                assert_current()
            return mask

        def touches_horizontal_edge(ink):
            return ink is not None and (ink[0] == 0 or ink[2] == _TITLE_LAYER_WIDTH)

        def paint_to(canvas, copy_ids, is_target_current):
            nonlocal target, source_results
            with lock:
                source_results = ()
                try:
                    assert_current(check_snapshot=True)
                    if (type(copy_ids) is not tuple or copy_ids != copies or not isinstance(canvas, Image.Image)
                            or canvas.mode != "RGBA" or canvas.size != (CARD_WIDTH, CARD_HEIGHT)
                            or not callable(is_target_current)):
                        raise OrdinaryTextUnavailable("name", "invalid-owner-material")
                    target = (canvas, is_target_current)
                    assert_current()

                    def paint_layers(layout):
                        _, _, box, token_scale, _ = layout
                        glyph = mask_for(layout)
                        glyph_ink = glyph.getbbox()
                        horizontal_contact = touches_horizontal_edge(glyph_ink)
                        needs_ink = any(any(ch not in _ORDINARY_EFFECT_SPACE for ch in token["text"])
                                        for token in tokens)
                        if needs_ink and glyph_ink is None:
                            raise OrdinaryTextUnavailable("name", "unmeasurable")
                        if pattern is not None:
                            if pattern_lease is not None and pattern_lease.pattern_image() is not pattern:
                                raise source_failure(plan["patternId"], "invalid")
                            fill = own(canvas.crop((60, 0, 60 + _TITLE_LAYER_WIDTH, _TITLE_LAYER_HEIGHT)))
                            if backdrop_opacity < 1:
                                # Match the browser matte on the temporary title layer before blending.
                                matte = own(Image.new("RGBA", fill.size, "#121212"))
                                matte.alpha_composite(fill)
                                close_image(fill)
                                fill = matte
                            x, y = round_edge(box[0]), round_edge(box[1])
                            w = max(1, round_edge(box[0] + box[2]) - x)
                            h = max(1, round_edge(box[1] + box[3]) - y)
                            texture = own(pattern.resize((w, h), Image.Resampling.LANCZOS))
                            region = own(fill.crop((x, y, x + w, y + h)))
                            blended = _blend_title_pattern(region, texture, plan["patternBlendMode"], own)
                            fill.paste(blended, (x, y))
                            for image in (blended, region, texture):
                                close_image(image)
                        else:
                            auto_color = (_COMPOSITION_TITLE_COLORS.get(model["frameStyle"])
                                          if model["cardCategory"] == "monster" else None)
                            auto_color = auto_color or _FRAME_STYLES.get(model["frameType"], _DEFAULT_STYLE)[0]
                            fill = _title_gradient(recipe, box, auto_color, own)
                        alpha = own(fill.getchannel("A"))
                        # Clipping must retain the full protected glyph alpha
                        # after the exact pattern blend against the backdrop.
                        if any(ink_value and coverage != 255
                               for ink_value, coverage in zip(glyph.getdata(), alpha.getdata())):
                            raise OrdinaryTextUnavailable("name", "protected-background-unavailable")
                        clipped_alpha = own(ImageChops.multiply(alpha, glyph))
                        fill.putalpha(clipped_alpha)
                        for image in (clipped_alpha, alpha):
                            close_image(image)
                        assert_current()
                        if recipe.get("hasEmboss"):
                            embossed = own(Image.frombytes("RGBA", fill.size,
                                _emboss_title_pixels(fill.tobytes(), fill.width, fill.height)))
                            close_image(fill)
                            fill = embossed
                        name_outline = own(_name_outline_layer(glyph, fill)) if plan["nameOutline"] else None
                        close_image(glyph)
                        painted = own(Image.new("RGBA", fill.size))
                        if outline_width:
                            outline = own(Image.new("RGBA", fill.size, recipe["lineColor"]))
                            outline_mask = mask_for(layout, outline=True)
                            horizontal_contact = horizontal_contact or touches_horizontal_edge(outline_mask.getbbox())
                            outline.putalpha(outline_mask)
                            close_image(outline_mask)
                            painted.alpha_composite(outline)
                            close_image(outline)
                        painted.alpha_composite(fill)
                        close_image(fill)
                        if recipe.get("hasShadow"):
                            shadow = own(Image.new("RGBA", painted.size, recipe["shadowColor"]))
                            painted_alpha = own(painted.getchannel("A"))
                            blur = own(painted_alpha.filter(ImageFilter.GaussianBlur(recipe["shadowBlur"])))
                            shadow.putalpha(blur)
                            close_image(blur)
                            close_image(painted_alpha)
                            combined = own(Image.new("RGBA", painted.size))
                            combined.alpha_composite(shadow, (recipe.get("shadowOffsetX", 0), recipe.get("shadowOffsetY", 0)))
                            combined.alpha_composite(painted)
                            close_image(shadow)
                            close_image(painted)
                            painted = combined
                        alpha = own(painted.getchannel("A"))
                        ink = alpha.getbbox()
                        close_image(alpha)
                        if needs_ink and ink is None:
                            raise OrdinaryTextUnavailable("name", "unmeasurable")
                        if ink and (ink[1] == 0 or ink[3] == _TITLE_LAYER_HEIGHT):
                            raise OrdinaryTextUnavailable("name", "ink-outside-box")
                        if touches_horizontal_edge(ink):
                            if horizontal_contact and token_scale < 1:
                                raise HorizontalTitleOverflow("name", "ink-outside-box")
                            raise OrdinaryTextUnavailable("name", "ink-outside-box")
                        return painted, name_outline

                    if tokens:
                        try:
                            painted, name_outline = paint_layers(layout)
                        except HorizontalTitleOverflow:
                            # Refit once after observing resized ink at the mask edge.
                            # Release the failed attempt before allocating the new masks.
                            retire_scratch()
                            try:
                                painted, name_outline = paint_layers(title_layout(padding + 3))
                            except HorizontalTitleOverflow as error:
                                raise OrdinaryTextUnavailable(
                                    "name", "ink-outside-box", font_id=error.detail["fontId"],
                                ) from None
                        assert_current()
                        canvas.alpha_composite(painted, (60, 0))
                        close_image(painted)
                        if name_outline is not None:
                            canvas.alpha_composite(name_outline, (60 - _NAME_OUTLINE_RADIUS, -_NAME_OUTLINE_RADIUS))
                            close_image(name_outline)
                    assert_current(check_snapshot=True)
                    retire_scratch()
                    assert_current()
                    if pdf is None:
                        source_ids = [lease.identity.get("fontId", lease.identity.get("id")) for lease in leases]
                    else:
                        recipe_id = [plan["recipeProvider"]["id"]] if plan["recipeProvider"] else []
                        pattern_id = [plan["patternId"]] if plan["patternId"] else []
                        source_ids = [*recipe_id, *plan["fontIds"], *pattern_id]
                    source_results = tuple(MappingProxyType({
                        "assetId": asset_id, "drawn": "shared", "failures": (),
                    }) for asset_id in source_ids)
                except BaseException as error:
                    fail(error)
                finally:
                    target = None

        def current_source_results():
            assert_current()
            return source_results

        return MappingProxyType({
            "job": job, "front": front, "operation": operation, "generation": generation,
            "assert_current": assert_current, "paint_to": paint_to, "release": release,
            "source_results": current_source_results,
        })
    except BaseException as error:
        fail(error)


def prepare_checked_front(job, front, material, *, operation, generation, is_current):
    """Compose one native front from the accepted owner's retained material.

    The P04 adapter owns the material lease and actual decoded RGBA images.
    Its image_for and original_for methods are current, same-object lookups,
    with frame images already prepared at card size from the selected bytes.
    The composer owns only private rasters and its checked text preparations.
    is_current authenticates the exact operation, Job, generation, front,
    ordered copy tuple and material. The returned source receipt is available
    only after transfer to an independently current owner target.
    """
    return _prepare_checked_front(
        job, front, material, operation=operation, generation=generation, is_current=is_current,
    )


def pdf_front_art_layers(art):
    """Return the selected C07 draw inputs for one validated PDF front.

    C07 projects the base as the foreground when it is inherited. A selected
    replacement occupies that foreground slot. The distinct retained base is
    for Reset and is never underneath the foreground in the painter.
    """
    return tuple(
        (role, art[role]["attachmentId"])
        for role in ("background", "foreground") if art[role] is not None
    )


class PdfFrontFitRequired(OrdinaryTextUnavailable):
    """An admitted PDF front needs a fit choice before it can be painted."""

    def __init__(self, front, fits):
        super().__init__("ordinary", "fit-approval-required")
        self.tile_id = front["tileId"]
        self.copy_ids = front["copyIds"]
        self.fits = tuple(fits)


class PdfFrontSourceUnavailable(OrdinaryTextUnavailable):
    """One required picture or frame for an admitted PDF front is unavailable."""

    def __init__(self, front, reason, *, asset_id, role, variant=None, failure="missing"):
        super().__init__(role, reason)
        self.tile_id = front["tileId"]
        self.copy_ids = front["copyIds"]
        self.card_name = front["model"]["name"]
        self.asset_id = asset_id
        self.variant = variant
        self.failure = failure


def _release_pdf_local(release, tile_id, part, *, failed):
    def finish():
        if release() is False:
            raise RuntimeError("Native PDF local release did not finish.")

    try:
        finish()
    except Exception:
        # Retry only a failed release in the same worker. Each release has
        # already retired its successful items before surfacing a failure.
        _LOG.warning("Retrying local PDF %s release for tile %r", part, tile_id, exc_info=True)
        try:
            finish()
        except Exception:
            _LOG.exception("Local PDF %s release failed for tile %r", part, tile_id)
            if not failed:
                raise


class PdfPainterResources:
    """Request-owned prepared resources for the single-request native painter.

    The request owner supplies the admitted pack images at their verified
    dimensions and the installed font bytes. Close these resources after all
    workers finish, then release the admitted inputs. Resized pack images are
    shared read-only, while decoded font faces never cross worker threads.
    """

    _MAX_RESIZED_BYTES = 32 * 1024 * 1024
    _MAX_FACES_PER_WORKER = 96

    def __init__(self, pack_images, font_bytes):
        self._pack_images = pack_images
        self._font_bytes = font_bytes
        self._resized = {}
        self._resized_bytes = 0
        self._resize_lock = threading.Lock()
        self._worker = threading.local()

    def __enter__(self):
        return self

    def __exit__(self, *_exception):
        self.close()

    def close(self):
        for image in self._resized.values():
            image.close()
        self._resized.clear()
        self._resized_bytes = 0
        self._worker = threading.local()

    def _resize(self, pack_key, image, size):
        key = (pack_key, size)
        with self._resize_lock:
            cached = self._resized.get(key)
            if cached is not None:
                return cached
            cost = size[0] * size[1] * 4
            if self._resized_bytes + cost > self._MAX_RESIZED_BYTES:
                return None
            resized = image.resize(size, Image.Resampling.LANCZOS)
            self._resized[key] = resized
            self._resized_bytes += cost
            return resized

    def _font_for(self, font_id, size):
        faces = getattr(self._worker, "faces", None)
        if faces is None:
            faces = self._worker.faces = OrderedDict()
        key = (font_id, size)
        face = faces.get(key)
        if face is not None:
            faces.move_to_end(key)
            return face
        with io.BytesIO(self._font_bytes[font_id]) as stream:
            face = ImageFont.truetype(stream, size=size)
        faces[key] = face
        if len(faces) > self._MAX_FACES_PER_WORKER:
            faces.popitem(last=False)
        return face

    def paint_front(self, front, art, *, image_variants, originals, check_cancelled, art_layers=None):
        """Paint one admitted front, returning owned RGBA, exact fits and sources.

        art_layers is the ordered tuple retained by admission from
        pdf_front_art_layers. The standalone caller may let the painter
        read it from the same checked C07 art.
        """
        check_cancelled()
        if art_layers is None:
            art_layers = pdf_front_art_layers(art)
        pdf = _PdfFrontPaint(self, front, art, art_layers, image_variants, originals, check_cancelled)
        canvas = None
        try:
            with pdf.releases:
                canvas, fits, sources = _prepare_checked_front(
                    None, front, None, operation=None, generation=None, is_current=None, pdf=pdf,
                )
            check_cancelled()
            return canvas, fits, sources
        except BaseException:
            if canvas is not None:
                _release_pdf_local(canvas.close, pdf.tile_id, "transferred canvas", failed=True)
            raise
        finally:
            pdf.faces.clear()


class _PdfFrontPaint:
    """Per-card inputs and the exact faces pinned through measurement and ink."""

    def __init__(self, resources, front, art, art_layers, image_variants, originals, check_cancelled):
        self.resources = resources
        self.snapshot = _checked_native_snapshot(front)
        self.tile_id = front["tileId"]
        self.art = art
        self.art_layers = art_layers
        self.image_variants = image_variants
        self.pack_images = resources._pack_images
        self.originals = originals
        self.check_cancelled = check_cancelled
        self.faces = {}
        self.releases = ExitStack()

    def defer_release(self, release, part):
        def retire(exc_type, _error, _traceback):
            _release_pdf_local(release, self.tile_id, part, failed=exc_type is not None)

        self.releases.push(retire)

    def font_for(self, font_id, size, source_failure):
        self.check_cancelled()
        key = (font_id, size)
        face = self.faces.get(key)
        if face is None:
            try:
                face = self.resources._font_for(font_id, size)
            except KeyError as error:
                raise source_failure(font_id, "missing") from error
            except (OSError, ValueError) as error:
                raise source_failure(font_id, "decode") from error
            self.check_cancelled()
            self.faces[key] = face
        return face


def paint_pdf_front(front, art, *, image_variants, pack_images, originals, font_bytes, check_cancelled):
    """One-card entry for the admitted single-request PDF painter.

    The request owner has verified and frozen the front, artwork and source
    choices. image_variants has the composition_sources order and pack_images
    is keyed by (asset_id, variant), including any selected shared pattern.
    check_cancelled raises on cancellation. The caller closes the returned
    canvas after encoding or discard. Use PdfPainterResources for a deck.
    """
    with PdfPainterResources(pack_images, font_bytes) as resources:
        return resources.paint_front(
            front, art, image_variants=image_variants, originals=originals, check_cancelled=check_cancelled,
        )


def _checked_protected_frame(model, plan, opacity):
    # An approved split or an independently selected border and ink must
    # cover the frame opacity pass; other combinations still refuse.
    styled_stats = model["cardCategory"] == "monster" and model["frameStyle"] != "auto" and model["frameType"] != "link"
    if opacity != 1 and not _protected_frame_ink(plan) and not (plan["border"] and
            (styled_stats or model["cardCategory"] in ("spell", "trap"))):
        raise OrdinaryTextUnavailable("art", "protected-frame-unavailable")
    return styled_stats


def _prepare_checked_front(job, front, material, *, operation, generation, is_current, pdf=None):
    from .pdf_builder import Job

    if pdf is None and (type(job) is not Job or job.policy != "requested" or job.approved
            or operation is None or type(generation) is not int or generation < 0
            or not callable(is_current) or type(front) is not MappingProxyType
            or set(front) != {"tileId", "editGroupId", "copyIds", "model", "watermark",
                              "editionPlan", "titlePlan", "drawPlan", "ordinary"}
            or any(type(front[key]) is not str or not front[key] for key in ("tileId", "editGroupId"))
            or type(front["copyIds"]) is not tuple or not front["copyIds"]
            or any(type(copy_id) is not str or not copy_id for copy_id in front["copyIds"])
            or len(set(front["copyIds"])) != len(front["copyIds"])
            or type(material) is not MappingProxyType
            or set(material) != {"job", "front", "operation", "generation", "copyIds", "assetMode",
                                 "art", "imageEntries", "originalEntries", "patternIdentity",
                                 "assert_current", "image_for", "original_for"}
            or material["job"] is not job or material["front"] is not front
            or material["operation"] is not operation or material["copyIds"] is not front["copyIds"]
            or type(material["generation"]) is not int or material["generation"] != generation
            or type(material["assetMode"]) is not str
            or not all(callable(material[key]) for key in ("assert_current", "image_for", "original_for"))):
        raise OrdinaryTextUnavailable("front", "invalid-owner-material")
    job_id, attempt = (job.job_id, job.attempt) if pdf is None else (None, None)
    bindings = tuple(material.items()) if pdf is None else ()
    copies = front["copyIds"]
    metadata_keys = ("art", "imageEntries", "originalEntries", "patternIdentity")
    lock = threading.RLock()
    released = False
    stage = None
    target = None
    source_results = ()
    snapshot_json = None
    metadata_json = None
    scratch = []
    children = []
    cleanups = []
    images = {}
    originals = {}

    def assert_owner():
        if pdf is not None:
            return pdf.check_cancelled()
        if (released or job.job_id != job_id or job.attempt != attempt
                or job.policy != "requested" or job.approved or front["copyIds"] is not copies
                or len(material) != len(bindings)
                or any(key not in material or material[key] is not value for key, value in bindings)
                or is_current(operation, job, generation, front, copies, material) is not True):
            raise OrdinaryTextUnavailable("front", "changed-owner-material")
        if material["assert_current"]() is False:
            raise OrdinaryTextUnavailable("front", "changed-owner-material")

    def child_current(at_operation, at_job, at_generation, at_front, at_copies):
        if (at_operation is not operation or at_job is not job or at_generation != generation
                or at_front is not front or at_copies is not copies):
            return False
        assert_owner()
        return True

    def assert_borrows():
        for (asset_id, variant), image in images.items():
            if material["image_for"](asset_id, variant) is not image:
                raise OrdinaryTextUnavailable("front", "changed-owner-material")
        for attachment_id, image in originals.items():
            if material["original_for"](attachment_id) is not image:
                raise OrdinaryTextUnavailable("art", "changed-owner-material")

    def assert_current(*, check_snapshot=True):
        if pdf is not None:
            return pdf.check_cancelled()
        with lock:
            assert_owner()
            if check_snapshot:
                if (json.dumps(_checked_native_snapshot(front), sort_keys=True, allow_nan=False) != snapshot_json
                        or json.dumps({key: _checked_native_snapshot(material[key]) for key in metadata_keys},
                                      sort_keys=True, allow_nan=False) != metadata_json):
                    raise OrdinaryTextUnavailable("front", "changed-owner-material")
            if target is not None and target[1](operation, job, generation, front, copies,
                                                material, target[0]) is not True:
                raise OrdinaryTextUnavailable("front", "changed-owner-material")
            assert_borrows()
            for child in children:
                child["assert_current"]()
            assert_owner()

    def own(image):
        scratch.append(image)
        return image

    def close_image(image):
        image.close()
        scratch[:] = [item for item in scratch if item is not image]

    def release(*, defer=None):
        nonlocal released, stage, target, source_results
        with lock:
            released = True
            target = None
            source_results = ()
            failure = None
            for image in list(scratch):
                try:
                    close_image(image)
                except BaseException as error:
                    if failure is None:
                        failure = error
            stage = None
            for cleanup in list(cleanups):
                if cleanup is defer:
                    continue
                try:
                    if cleanup() is False:
                        raise OrdinaryTextUnavailable("front", "cleanup-pending")
                    cleanups.remove(cleanup)
                except BaseException as error:
                    if failure is None:
                        failure = error
            children.clear()
            images.clear()
            originals.clear()
            if failure is not None:
                raise failure
            if cleanups:
                return False

    def fail(error):
        failure = OrdinaryTextUnavailable("front", "raster-budget") if isinstance(error, MemoryError) else error
        # A child that already attempted cleanup may export its exact pending
        # release, including before returning a child. Defer that callback to
        # the enclosing owner's settled retry while retiring independent items.
        retry = getattr(error, "retry_cleanup", None)
        if callable(retry) and retry is not release and not any(item is retry for item in cleanups):
            cleanups.append(retry)
        try:
            pending = release(defer=retry) is False
        except BaseException as cleanup:
            failure.retry_cleanup = release
            raise failure from cleanup
        if pending:
            failure.retry_cleanup = release
        if failure is not error:
            raise failure from error
        raise failure

    if pdf is not None:
        pdf.defer_release(release, "front")

    def acquire(prepare):
        assert_current()
        child = prepare()
        if child is None:
            return None
        if pdf is None and type(child) is MappingProxyType and callable(child.get("release")):
            cleanups.append(child["release"])
        if (type(child) is not MappingProxyType or child.get("job") is not job
                or child.get("front") is not front or child.get("operation") is not operation
                or child.get("generation") != generation
                or not all(callable(child.get(key)) for key in ("assert_current", "paint_to",
                                                                "source_results", "release"))):
            raise OrdinaryTextUnavailable("front", "invalid-owner-material")
        children.append(child)
        assert_current()
        return child

    def digest(value):
        return type(value) is str and len(value) == 64 and all(ch in "0123456789abcdef" for ch in value)

    def attachment_id(value):
        return type(value) is str and value.startswith("sha256:") and digest(value[7:])

    def base_ref(value):
        return (type(value) is dict and set(value) == {"artworkId", "attachmentId"}
                and attachment_id(value["attachmentId"])
                and (value["artworkId"] is None or
                     (type(value["artworkId"]) is str and value["artworkId"].isascii()
                      and value["artworkId"].isdecimal() and value["artworkId"][0] != "0")))

    def source_failure(asset_id, variant, reason):
        if pdf is not None and asset_id.startswith(("frame:", "border:")):
            return PdfFrontSourceUnavailable(
                front, "damaged-frame", asset_id=asset_id, role="frame", variant=variant, failure=reason,
            )
        failure_type = LosslessAssetsUnavailableError if variant == "lossless" else assets.RequiredAssetUnavailableError
        return failure_type(
            "A checked card image could not be used.",
            [{"assetId": asset_id, "copyIds": list(copies), "standardUsable": None,
              "failures": [{"variant": variant, "reason": reason}]}],
        )

    def checked_inputs():
        nonlocal snapshot_json, metadata_json
        assert_owner()
        snapshot = _checked_native_snapshot(front)
        metadata = {key: _checked_native_snapshot(material[key]) for key in metadata_keys}
        snapshot_json = json.dumps(snapshot, sort_keys=True, allow_nan=False)
        metadata_json = json.dumps(metadata, sort_keys=True, allow_nan=False)
        model = snapshot["model"]
        art = metadata["art"]
        if (type(art) is not dict or set(art) != {"tileId", "editGroupId", "base", "foreground",
                                                 "background", "mode", "identity", "values"}
                or art["tileId"] != front["tileId"] or art["editGroupId"] != front["editGroupId"]
                or art["mode"] not in ("normal", "overframe") or type(art["identity"]) is not bool
                or (art["base"] is not None and not base_ref(art["base"]))
                or (art["foreground"] != art["base"] and not is_image_source(art["foreground"]))
                or (art["background"] is not None and not is_image_source(art["background"]))
                or not is_mode_values(art["values"])):
            raise OrdinaryTextUnavailable("art", "invalid-owner-material")
        values = art["values"]
        planning_opacity = frame_planning_opacity(values)
        identity_art = (art["mode"] == "normal" and art["background"] is None
                        and "backgroundColor" not in values and "backgroundFrame" not in values and frame_is_opaque(values)
                        and values["foreground"] == {"zoom": 1, "dx": 0, "dy": 0, "opacity": 1})
        if art["identity"] != identity_art:
            raise OrdinaryTextUnavailable("art", "invalid-owner-material")
        title_plan = selected_title_plan(model)
        expected = plan_checked_ordinary_front(model, snapshot["watermark"], snapshot["editionPlan"],
                                               ordinary_face_policy, title_plan=title_plan,
                                               frame_opacity=values["frameOpacity"],
                                               frame_region_opacity=values.get("frameRegionOpacity"),
                                               background_frame=values.get("backgroundFrame"))
        source_ids = composition_sources(model, snapshot["watermark"], values["frameOpacity"],
                                         values.get("frameRegionOpacity"), values.get("backgroundFrame"))
        if model["frameType"] == "link" and planning_opacity != 1 and (
                not snapshot["drawPlan"].get("linkProtection") or any(
                    assets.source_rel(asset_id) is None for asset_id in source_ids)):
            raise OrdinaryTextUnavailable("art", "protected-frame-unavailable")
        # Native tuple geometry and immutable JSON arrays have the same
        # projected representation.
        if (json.dumps(expected, sort_keys=True, allow_nan=False)
                != json.dumps({key: snapshot[key] for key in expected}, sort_keys=True, allow_nan=False)):
            raise OrdinaryTextUnavailable("front", "invalid-owner-material")
        requested = normalize_asset_mode(material["assetMode"])
        image_variants = {}
        for asset_id in source_ids:
            image_variants[asset_id] = requested if assets.is_paired(asset_id) else "shared"
        entries = metadata["imageEntries"]
        if (type(entries) is not list or len(entries) != len(image_variants)
                or any(type(entry) is not dict or set(entry) != {"assetId", "variant", "path", "version", "sha256"}
                       for entry in entries)
                or [entry["assetId"] for entry in entries] != list(image_variants)):
            raise OrdinaryTextUnavailable("front", "invalid-owner-material")
        for entry in entries:
            asset_id, variant = entry["assetId"], entry["variant"]
            relative = assets.source_rel(asset_id)
            if (relative is None or variant != image_variants[asset_id]
                    or entry["path"] != "assets/" + resolve_asset_path(
                        relative, "lossless" if variant == "lossless" else "standard")
                    or type(entry["version"]) is not str or not entry["version"] or not digest(entry["sha256"])):
                raise source_failure(asset_id, image_variants[asset_id], "invalid")

        styled_stats = _checked_protected_frame(model, expected["drawPlan"], planning_opacity)
        original_ids = {ref["attachmentId"] for ref in (art["base"], art["foreground"], art["background"]) if ref is not None}
        rows = metadata["originalEntries"]
        if (type(rows) is not list or len(rows) != len(original_ids)
                or any(type(row) is not dict or set(row) != {"id", "mime", "byteLength", "widthPx", "heightPx"}
                       or not attachment_id(row["id"]) or row["mime"] not in IMAGE_MIMES
                       or any(type(row[key]) is not int or row[key] <= 0 for key in ("byteLength", "widthPx", "heightPx"))
                       or row["byteLength"] > MAX_SOURCE_BYTES or row["widthPx"] * row["heightPx"] > MAX_SOURCE_PIXELS
                       for row in rows)
                or {row["id"] for row in rows} != original_ids):
            raise OrdinaryTextUnavailable("art", "invalid-owner-material")
        original_rows = {row["id"]: row for row in rows}

        # Require the actual selected image lookups before allocating the
        # private card. The owner retains these exact decoded objects.
        for asset_id, variant in image_variants.items():
            assert_owner()
            try:
                image = material["image_for"](asset_id, variant)
            except assets.SourceError as error:
                raise source_failure(asset_id, variant, error.reason) from error
            frame_size = _BACKGROUND_FRAME_SIZE if asset_id.startswith("frame:background/") else (CARD_WIDTH, CARD_HEIGHT)
            if (not isinstance(image, Image.Image) or image.mode != "RGBA" or min(image.size) <= 0
                    or image.width * image.height > MAX_SOURCE_PIXELS
                    or (asset_id.startswith("frame:") and image.size != frame_size)):
                raise source_failure(asset_id, variant, "invalid")
            images[(asset_id, variant)] = image
            assert_owner()
        for ref in (art["background"], art["foreground"]):
            if ref is None or ref["attachmentId"] in originals:
                continue
            ident = ref["attachmentId"]
            assert_owner()
            image = material["original_for"](ident)
            row = original_rows[ident]
            if (not isinstance(image, Image.Image) or image.mode != "RGBA"
                    or image.size != (row["widthPx"], row["heightPx"])):
                raise OrdinaryTextUnavailable("art", "checked-material-unavailable")
            originals[ident] = image
            assert_owner()
        return snapshot, expected, art, image_variants, styled_stats

    def pdf_inputs():
        art = pdf.art
        for asset_id, variant in pdf.image_variants.items():
            image = pdf.pack_images.get((asset_id, variant))
            if image is None:
                raise source_failure(asset_id, variant, "missing")
            images[(asset_id, variant)] = image
        for role, attachment_id in pdf.art_layers:
            if attachment_id in originals:
                continue
            image = pdf.originals.get(attachment_id)
            if image is None:
                raise PdfFrontSourceUnavailable(front, "missing-picture", asset_id=attachment_id, role=role)
            originals[attachment_id] = image
        return pdf.snapshot, pdf.snapshot, art, pdf.image_variants

    # Both entry points use the same protected-surface guard and paint stages.
    try:
        assert_owner()
        if pdf is None:
            snapshot, expected, art, image_variants, styled_stats = checked_inputs()
        else:
            snapshot, expected, art, image_variants = pdf_inputs()
            opacity = frame_planning_opacity(art["values"])
            if (snapshot["model"]["frameType"] == "link" and opacity != 1
                    and not expected["drawPlan"].get("linkProtection")):
                raise OrdinaryTextUnavailable("art", "protected-frame-unavailable")
            styled_stats = _checked_protected_frame(snapshot["model"], expected["drawPlan"], opacity)
        model, title_plan = snapshot["model"], expected["titlePlan"]
        values, plan = art["values"], expected["drawPlan"]

        assert_current()
        ordinary = acquire(lambda: _prepare_checked_ordinary_text(
            job, front, operation=operation, generation=generation, is_current=child_current,
            frame_opacity=values["frameOpacity"], frame_region_opacity=values.get("frameRegionOpacity"),
            background_frame=values.get("backgroundFrame"),
            effect_outline=values.get("effectTextOutline") is True if art["mode"] == "overframe" else None,
            text_outlines=values.get("textOutlines"),
            pdf=pdf))
        title = acquire(lambda: _prepare_checked_selected_title(
            job, front, operation=operation, generation=generation, is_current=child_current,
            pattern_identity=material["patternIdentity"] if pdf is None else None,
            frame_opacity=values["frameOpacity"], frame_region_opacity=values.get("frameRegionOpacity"),
            background_frame=values.get("backgroundFrame"), pdf=pdf))
        if ordinary is None or (title is None) != (title_plan is None):
            raise OrdinaryTextUnavailable("front", "invalid-owner-material")
        fits = ordinary["fits"]
        if any(row["fit"]["lost"] != 0 or row["fit"]["omitted"] != 0 for row in fits):
            raise OrdinaryTextUnavailable("ordinary", "fit-approval-required")

        # All private image transforms have bounded card or visible-window
        # dimensions. The existing text children enforce their own budgets.
        if 16 * 4 * CARD_WIDTH * CARD_HEIGHT > MAX_SOURCE_BYTES:
            raise OrdinaryTextUnavailable("front", "raster-budget")
        stage = own(Image.new("RGBA", (CARD_WIDTH, CARD_HEIGHT)))
        dest = (OVERFRAME_RECT if art["mode"] == "overframe" else
                pendulum_geometry(model["pendulumSize"])["art"] if model["isPendulum"] else (92, 214, 629, 622))
        x, y, w, h = dest
        color = values.get("backgroundColor")
        fill_bounds = (0, 0, CARD_WIDTH - 1, CARD_HEIGHT - 1) if color else (x, y, x + w - 1, y + h - 1)
        ImageDraw.Draw(stage).rectangle(fill_bounds, fill=color or "#121212")
        art_layers = pdf_front_art_layers(art) if pdf is None else pdf.art_layers
        anchor = anchor_for(model, art["mode"])

        results = {}
        def source(asset_id):
            assert_owner()
            return images[(asset_id, image_variants[asset_id])]

        def complete(asset_id):
            assert_current()
            results[asset_id] = MappingProxyType({
                "assetId": asset_id, "drawn": image_variants[asset_id], "failures": (),
            })

        def draw_image(image, rect, opacity=1, *, target_image=None, pack_key=None):
            assert_owner()
            destination = stage if target_image is None else target_image
            x, y, width, height = rect
            if (any(type(v) not in (int, float) or not math.isfinite(v) for v in rect)
                    or min(width, height) <= 0):
                raise OrdinaryTextUnavailable("front", "invalid-owner-material")
            x, y = math.floor(x + 0.5), math.floor(y + 0.5)
            width, height = math.floor(width + 0.5), math.floor(height + 0.5)
            if min(width, height) <= 0 or x < 0 or y < 0 or x + width > destination.width or y + height > destination.height:
                raise OrdinaryTextUnavailable("front", "ink-outside-box")
            resized = image
            owns_resized = False
            if image.size != (width, height):
                size = (width, height)
                resized = pdf.resources._resize(pack_key, image, size) if pack_key is not None else None
                if resized is None:
                    resized = own(image.resize(size, Image.Resampling.LANCZOS))
                    owns_resized = True
            if opacity == 1:
                destination.alpha_composite(resized, (x, y))
            else:
                faded = own(resized.copy())
                alpha = own(faded.getchannel("A"))
                scaled_alpha = own(alpha.point([math.floor(value * opacity + 0.5) for value in range(256)]))
                faded.putalpha(scaled_alpha)
                destination.alpha_composite(faded, (x, y))
                for temporary in (scaled_alpha, alpha, faded):
                    close_image(temporary)
            if owns_resized:
                close_image(resized)
            assert_owner()

        def draw_source(asset_id, rect, opacity=1):
            pack_key = (asset_id, image_variants[asset_id]) if pdf is not None else None
            draw_image(source(asset_id), rect, opacity, pack_key=pack_key)
            complete(asset_id)

        art_by_role = dict(art_layers)
        if "background" in art_by_role:
            assert_current()
            draw_layer(stage, originals[art_by_role["background"]], dest, values["background"], anchor)
        if plan.get("backgroundFrame"):
            background = plan["backgroundFrame"]
            frame_id = background["frame"]
            body_id = background.get("body")
            border_id = background["border"]
            trim_id = _artwork_trim_source_id(border_id)
            opacity = background.get("opacity", 1)
            if opacity != 0:
                target = stage if opacity == 1 else own(Image.new("RGBA", (CARD_WIDTH, CARD_HEIGHT)))
                atlas = source(frame_id)
                pendulum_size = background.get("pendulumSize")
                background_top = (210 if body_id else 212) if pendulum_size else None
                body = _finish_frame_surface(source(body_id) if body_id else atlas,
                                             source(trim_id) if trim_id else None,
                                             pendulum_size=pendulum_size, background_body=True,
                                             background_top=background_top,
                                             repair_lip=frame_id.removeprefix("frame:background/")
                                             not in _COMPOSITION_TITLE_COLORS)
                draw_image(body, OVERFRAME_RECT, target_image=target)
                if background.get("showNameBox"):
                    _paint_name_box(target, atlas)
                pack_key = (border_id, image_variants[border_id]) if pdf is not None else None
                draw_image(source(border_id), OVERFRAME_RECT, target_image=target, pack_key=pack_key)
                if target is not stage:
                    draw_image(target, OVERFRAME_RECT, opacity)
                    close_image(target)
            complete(frame_id)
            if body_id:
                complete(body_id)
            complete(border_id)
            if trim_id:
                complete(trim_id)
        if "foreground" in art_by_role:
            assert_current()
            draw_layer(stage, originals[art_by_role["foreground"]], dest, values["foreground"], anchor)
        assert_current()

        protection = plan.get("linkProtection")
        frame_protection = plan.get("frameProtection")
        frame_regions = plan.get("frameRegions")
        frame_clip = (frame_protection or protection or {}).get("frameClip")
        frame_opacity = frame_planning_opacity(values)
        outlines = values.get("textOutlines", {})
        trim_id = _artwork_trim_source_id(plan["border"])
        texture = source(trim_id) if trim_id else None
        name_box = plan.get("styledNameBox")
        panel = plan.get("pendulumPanel")
        panel_atlas = source(panel) if panel else None
        full_frame = _ordinary_frame_surface(source(plan["frame"]), texture, plan, model,
                                              source(name_box) if name_box else None, panel_atlas)
        if name_box:
            complete(name_box)
        if panel:
            complete(panel)
        if trim_id:
            complete(trim_id)
        effect_border = plan.get("effectBorder")
        effect_frame = None
        if effect_border:
            effect_opacity = frame_opacity if frame_regions is None else frame_regions["effect"]
            if effect_opacity > 0:
                effect_frame = own(_finish_effect_border(full_frame, source(effect_border), model))
                full_frame = effect_frame
            complete(effect_border)
        stat_bands = _baked_stat_ink_bands(model, plan, outlines)
        stat_ink = ()
        if stat_bands:
            full_frame, stat_ink = _split_frame_stat_ink(full_frame, stat_bands, own, close_image)
        if frame_clip is None and frame_regions is None:
            draw_image(full_frame, OVERFRAME_RECT, frame_opacity)
            complete(plan["frame"])
        else:
            isolated_pendulum = False
            if frame_regions is not None and any(value != frame_opacity for value in frame_regions.values()):
                isolated_pendulum = panel_atlas is not None and frame_regions["effect"] != frame_regions["outline"]
                passes = _frame_region_passes(model, frame_regions, frame_clip, isolated_pendulum=isolated_pendulum)
            else:
                passes = ((frame_opacity, (frame_clip,)),)
            for opacity, rects in passes:
                if opacity == 0:
                    continue
                for rect in rects:
                    x, y, w, h = rect
                    body = own(full_frame.crop((x, y, x + w, y + h)))
                    draw_image(body, rect, opacity)
                    close_image(body)
            if isolated_pendulum and frame_regions["effect"] > 0:
                x, y, width, height = _PENDULUM_PANEL_RECT
                with Image.new("RGBA", (width, height)) as effect_panel:
                    _paint_pendulum_panel(effect_panel, panel_atlas, model.get("frameStyle"), model.get("pendulumSize"),
                                          plan["border"], (0, 0))
                    draw_image(effect_panel, (x, y, width, height), frame_regions["effect"])
            complete(plan["frame"])
        if stat_bands:
            close_image(full_frame)
        if effect_frame is not None:
            close_image(effect_frame)
        if plan["border"]:
            draw_source(plan["border"], OVERFRAME_RECT, frame_regions["outline"] if frame_regions else 1)
        for ink_layer, position in stat_ink:
            stage.alpha_composite(ink_layer, position)
            close_image(ink_layer)
        if plan["donor"]:
            donor = plan["donor"]
            x, y, w, h = donor["rect"]
            patch = own(source(donor["assetId"]).crop((x, y, x + w, y + h)))
            draw_image(patch, donor["rect"])
            close_image(patch)
            complete(donor["assetId"])
        for marker in plan["markers"]:
            draw_source(marker["assetId"], marker["rect"])
        if protection is not None:
            plain_atk = next((entry for entry in protection["ink"] if entry["assetId"] == _LINK_ATK_LABEL_SOURCE),
                             None) if outlines.get("atk") is not True else None
            ink_entries = [plan["digit"], *(entry for entry in protection["ink"] if entry is not plain_atk)]
            left = max(0, min(item["rect"][0] for item in ink_entries) - _INK_CONTRAST_RADIUS)
            top = max(0, min(item["rect"][1] for item in ink_entries) - _INK_CONTRAST_RADIUS)
            right = min(CARD_WIDTH, max(item["rect"][0] + item["rect"][2] for item in ink_entries) + _INK_CONTRAST_RADIUS)
            bottom = min(CARD_HEIGHT, max(item["rect"][1] + item["rect"][3] for item in ink_entries) + _INK_CONTRAST_RADIUS)
            ink_layer = own(Image.new("RGBA", (right - left, bottom - top)))
            for item in ink_entries:
                x, y, width, height = item["rect"]
                draw_image(source(item["assetId"]), (x - left, y - top, width, height), target_image=ink_layer)
            halo = _ink_contrast_halo(ink_layer, own, close_image)
            halo.alpha_composite(ink_layer)
            stage.alpha_composite(halo, (left, top))
            close_image(halo)
            close_image(ink_layer)
            for item in ink_entries:
                complete(item["assetId"])
            if plain_atk is not None:
                draw_source(plain_atk["assetId"], plain_atk["rect"])
        elif plan["digit"]:
            digit = plan["digit"]
            if plan["frame"].startswith("frame:style/"):
                image = source(digit["assetId"])
                small = own(image.resize((46, 42), Image.Resampling.LANCZOS))
                ink = own(_styled_link_rating(small))
                if ink.getbbox() is None:
                    raise source_failure(digit["assetId"], image_variants[digit["assetId"]], "invalid")
                draw_image(ink, digit["rect"])
                close_image(ink)
                close_image(small)
                complete(digit["assetId"])
            else:
                draw_source(digit["assetId"], digit["rect"])
        if plan["attribute"]:
            draw_source(plan["attribute"]["assetId"], plan["attribute"]["rect"])
        if plan["stars"]:
            for rect in plan["stars"]["rects"]:
                draw_source(plan["stars"]["assetId"], rect)
        header_icon = ordinary["headerIcon"]
        if plan["spellTrapIcon"]:
            if header_icon is None or header_icon["assetId"] != plan["spellTrapIcon"]:
                raise OrdinaryTextUnavailable("spellTrapHeader", "unmeasurable")
            draw_source(header_icon["assetId"], tuple(header_icon[key] for key in ("x", "y", "width", "height")))
        elif header_icon is not None:
            raise OrdinaryTextUnavailable("spellTrapHeader", "invalid-owner-material")
        if plan["logo"]:
            draw_source(plan["logo"], (314, 909, 185, 185), 0.065)
        if styled_stats and model["frameType"] != "legendary" and not plan.get("frameProtection"):
            ImageDraw.Draw(stage).rectangle((65, 1075, 748, 1076), fill="#111111")
        assert_current()

        def title_target(at_operation, at_job, at_generation, at_front, at_copies, canvas):
            # The selected title checks its own retained resources. Do not
            # reenter its assert_current via the full child traversal.
            if canvas is not stage or not child_current(at_operation, at_job, at_generation, at_front, at_copies):
                return False
            assert_borrows()
            ordinary["assert_current"]()
            return True

        if title is not None:
            title["paint_to"](stage, copies, title_target)
            assert_current()
        ordinary["paint_to"](stage, copies)
        assert_current()

        expected_variants = dict(image_variants)
        if title_plan is not None:
            for asset_id in title_plan["fontIds"]:
                expected_variants[asset_id] = "shared"
            if title_plan["recipeProvider"]:
                expected_variants[title_plan["recipeProvider"]["id"]] = "shared"
            if title_plan["patternId"]:
                expected_variants[title_plan["patternId"]] = "shared"
        for entry in expected["ordinary"]["sourceEntries"]:
            expected_variants[entry["assetId"]] = "shared"
        for child in children:
            for result in child["source_results"]():
                if (type(result) is not MappingProxyType or set(result) != {"assetId", "drawn", "failures"}
                        or result["drawn"] != "shared" or result["failures"] != ()
                        or expected_variants.get(result["assetId"]) != result["drawn"]
                        or (result["assetId"] in results and results[result["assetId"]]["drawn"] != result["drawn"])):
                    raise OrdinaryTextUnavailable("front", "invalid-source-result")
                results[result["assetId"]] = result
        if set(results) != set(expected_variants) or any(
                results[asset_id]["drawn"] != variant for asset_id, variant in expected_variants.items()):
            raise OrdinaryTextUnavailable("front", "incomplete-source-result")
        completed_results = tuple(results[asset_id] for asset_id in expected_variants)
        assert_current()

        if pdf is not None:
            result = stage, fits, completed_results
            scratch.remove(stage)
            return result

        def paint_to(canvas, copy_ids, is_target_current):
            nonlocal target, source_results
            with lock:
                source_results = ()
                try:
                    assert_current()
                    if (copy_ids is not copies or not isinstance(canvas, Image.Image) or canvas is stage
                            or canvas.mode != "RGBA" or canvas.size != (CARD_WIDTH, CARD_HEIGHT)
                            or any(canvas is image for image in (*images.values(), *originals.values()))
                            or not callable(is_target_current)):
                        raise OrdinaryTextUnavailable("front", "invalid-owner-material")
                    target = (canvas, is_target_current)
                    assert_current()
                    canvas.paste(stage, (0, 0))
                    assert_current()
                    source_results = completed_results
                except BaseException as error:
                    fail(error)

        def current_source_results():
            with lock:
                assert_current()
                return source_results

        return MappingProxyType({
            "job": job, "front": front, "material": material, "operation": operation,
            "generation": generation, "fits": fits, "assert_current": assert_current,
            "paint_to": paint_to, "release": release, "source_results": current_source_results,
        })
    except BaseException as error:
        if pdf is not None:
            if isinstance(error, MemoryError):
                raise OrdinaryTextUnavailable("front", "raster-budget") from error
            raise
        fail(error)
