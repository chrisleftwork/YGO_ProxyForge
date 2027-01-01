"""Artwork placement for the Python renderer (C07 v1 revision 2), the twin of js/art_placement.js.

The same arithmetic as the browser: a destination is [X, Y, W, H] in 813 x 1185 logical card
pixels, a source its upright decoded size w x h, zoom multiplies cover, offsets are fractions of
the destination. Originals arrive as bytes in the job's attachment table and are checked here
before anything is drawn; nothing in this module reads a URL, a cache or the disk.
"""

from __future__ import annotations

import hashlib
import io
import math
import re
import struct
from collections.abc import Mapping
from contextlib import closing
from types import MappingProxyType
from typing import Any

from PIL import Image, ImageCms, ImageOps

C07_VERSION = 1
ORIGINS = ("upload", "deviantart-page", "deviantart-direct", "imgur-page", "imgur-direct")
MODES = ("normal", "overframe")
LAYERS = ("foreground", "background")
FRAME_REGIONS = ("outline", "title", "effect")

ZOOM_MIN = 1e-12
ZOOM_MAX = 32.0
OFFSET_MAX = float(2**38)

CARD_WIDTH = 813
CARD_HEIGHT = 1185
OVERFRAME_RECT = (0, 0, CARD_WIDTH, CARD_HEIGHT)

IMAGE_MIMES = ("image/png", "image/jpeg", "image/webp")
# One original's budgets, the same as js/project/archive.js LIMITS (inclusive)
MAX_SOURCE_BYTES = 64 * 1024 * 1024
MAX_SOURCE_PIXELS = 40_000_000

_LAYER_KEYS = ("zoom", "dx", "dy", "opacity")
_MODE_KEYS = frozenset(("foreground", "background", "frameOpacity"))
_LAYER_LINKS = {"zoom", "position", "opacity"}
_ALLOWED_MODE_KEYS = _MODE_KEYS | {
    "frameRegionOpacity", "backgroundColor", "backgroundFrame", "backgroundFrameLinked",
    "backgroundBorderLinked", "layerLinks", "extendedInitialized", "effectTextOutline", "textOutlines",
}

BACKGROUND_FRAME_IDS = (
    "normal", "effect", "ritual", "fusion", "synchro", "xyz", "token", "dark-synchro",
    "legendary", "obelisk", "slifer", "ra", "spell", "trap", "skill", "link",
    "pendulum-normal", "pendulum-effect", "pendulum-ritual", "pendulum-fusion", "pendulum-synchro", "pendulum-xyz",
    "raviel", "uria", "hamon", "zarc", "rebirth",
)
# Match the browser's atlas. The name panel strip sits below the card-size body.
BACKGROUND_NAME_STRIP_TOP = 45
BACKGROUND_NAME_STRIP_HEIGHT = 95
BACKGROUND_FRAME_BORDERS = ("normal", "foil", "platinum")
_GROUP_KEYS = ("foreground", "background", "mode", "normal", "overframe")
_TEXT_OUTLINE_FIELDS = {"typeLine", "pendScale", "atk", "def", "edition", "setCode", "passcode", "watermarkText"}


def _valid_text_outlines(value):
    return (isinstance(value, Mapping) and set(value) <= _TEXT_OUTLINE_FIELDS
            and all(type(enabled) is bool for enabled in value.values()))
_SOURCE_KEYS = ("origin", "attachmentId")


class ArtworkError(ValueError):
    """An original that cannot be drawn: reason is 'size', 'pixels', 'unsupported', 'animated',
    'decode', 'digest', 'mime' or 'dimensions'. No path, URL or byte appears in the message."""

    def __init__(self, reason: str, attachment_id: str | None = None):
        super().__init__(reason)
        self.reason = reason
        self.attachment_id = attachment_id


class ArtworkUnavailableError(RuntimeError):
    """A C07 picture a card needs (role 'foreground' or 'background') is not in the job's checked
    originals: the card is not drawn (never a blank or substitute picture; C04 blocks every policy)."""

    def __init__(self, role: str):
        super().__init__(f"artwork {role} unavailable")
        self.role = role


# ---------------------------------------------------------------------------------------------
# Values


def _finite(n: Any) -> bool:
    # Integers are finite even when they are too large to convert to a float. The caller's
    # bounds reject them without that conversion (including integers parsed from JSON).
    return (isinstance(n, int) and not isinstance(n, bool)) or (isinstance(n, float) and math.isfinite(n))


def is_zoom(n: Any) -> bool:
    return _finite(n) and ZOOM_MIN <= n <= ZOOM_MAX


def is_offset(n: Any) -> bool:
    return _finite(n) and abs(n) <= OFFSET_MAX


def is_opacity(n: Any) -> bool:
    return _finite(n) and 0 <= n <= 1


def _exact(value: Any, keys: tuple[str, ...]) -> bool:
    return isinstance(value, dict) and len(value) == len(keys) and all(k in value for k in keys)


def is_layer_values(value: Any) -> bool:
    return (
        _exact(value, _LAYER_KEYS)
        and is_zoom(value["zoom"])
        and is_offset(value["dx"])
        and is_offset(value["dy"])
        and is_opacity(value["opacity"])
    )


def _has_mode_keys(value: Any) -> bool:
    return type(value) is dict and _MODE_KEYS <= value.keys() <= _ALLOWED_MODE_KEYS


def is_background_color(value: Any) -> bool:
    return isinstance(value, str) and re.fullmatch(r"#[0-9a-f]{6}", value) is not None


def is_frame_region_opacity(value: Any) -> bool:
    return _exact(value, FRAME_REGIONS) and all(is_opacity(value[region]) for region in FRAME_REGIONS)


def is_background_frame(value: Any) -> bool:
    return (
        isinstance(value, (dict, MappingProxyType))
        and {"frame", "border"} <= value.keys() <= {"frame", "border", "showNameBox", "opacity"}
        and value["frame"] in BACKGROUND_FRAME_IDS
        and value["border"] in BACKGROUND_FRAME_BORDERS
        and ("showNameBox" not in value or type(value["showNameBox"]) is bool)
        and ("opacity" not in value or is_opacity(value["opacity"]))
    )


def _is_layer_links(value):
    return isinstance(value, dict) and set(value) == _LAYER_LINKS and all(type(link) is bool for link in value.values())


def is_mode_values(value: Any) -> bool:
    return (
        _has_mode_keys(value)
        and is_layer_values(value["foreground"])
        and is_layer_values(value["background"])
        and is_opacity(value["frameOpacity"])
        and ("frameRegionOpacity" not in value or is_frame_region_opacity(value["frameRegionOpacity"]))
        and ("backgroundColor" not in value or is_background_color(value["backgroundColor"]))
        and ("backgroundFrame" not in value or is_background_frame(value["backgroundFrame"]))
        and ("backgroundFrameLinked" not in value or type(value["backgroundFrameLinked"]) is bool)
        and ("backgroundBorderLinked" not in value or type(value["backgroundBorderLinked"]) is bool)
        and ("layerLinks" not in value or _is_layer_links(value["layerLinks"]))
        and ("extendedInitialized" not in value or value["extendedInitialized"] is True)
        and ("effectTextOutline" not in value or type(value["effectTextOutline"]) is bool)
        and ("textOutlines" not in value or _valid_text_outlines(value["textOutlines"]))
    )


def frame_planning_opacity(values) -> float:
    """The least opaque visible frame region selects the protected composition sources."""
    regions = values.get("frameRegionOpacity")
    return values["frameOpacity"] if regions is None else min(regions[region] for region in FRAME_REGIONS)


def frame_is_opaque(values) -> bool:
    return frame_planning_opacity(values) == 1


def is_image_source(value: Any) -> bool:
    if not _exact(value, _SOURCE_KEYS) or value["origin"] not in ORIGINS:
        return False
    ident = value["attachmentId"]
    return isinstance(ident, str) and len(ident) == 71 and ident.startswith("sha256:") and all(
        c in "0123456789abcdef" for c in ident[7:]
    )


def default_layer() -> dict[str, float]:
    return {"zoom": 1, "dx": 0, "dy": 0, "opacity": 1}


def default_mode_values() -> dict[str, Any]:
    return {"foreground": default_layer(), "background": default_layer(), "frameOpacity": 1}


def default_group_images() -> dict[str, Any]:
    return {
        "foreground": None,
        "background": None,
        "mode": "normal",
        "normal": default_mode_values(),
        "overframe": default_mode_values(),
    }


def is_identity(group: dict[str, Any] | None) -> bool:
    """Draws exactly like the legacy card: no background, normal window, default foreground
    placement, opaque frame (isIdentity in js/art_placement.js)."""
    if not group:
        return True
    normal = group["normal"]
    fg = normal["foreground"]
    return (
        group["background"] is None
        and group["mode"] == "normal"
        and "backgroundColor" not in normal
        and "backgroundFrame" not in normal
        and frame_is_opaque(normal)
        and fg["zoom"] == 1
        and fg["dx"] == 0
        and fg["dy"] == 0
        and fg["opacity"] == 1
    )


def validate_group(group: Any) -> list[str]:
    """The paths of every invalid value in one group's C07 values ([] when valid)."""
    if not isinstance(group, Mapping):
        return ["shape"]
    keys = (*_GROUP_KEYS, "textOutlines") if "textOutlines" in group else _GROUP_KEYS
    if not _exact(group, keys):
        return ["shape"]
    problems = [layer for layer in LAYERS if group[layer] is not None and not is_image_source(group[layer])]
    if "textOutlines" in group and not _valid_text_outlines(group["textOutlines"]):
        problems.append("textOutlines")
    if group["mode"] not in MODES:
        problems.append("mode")
    for mode in MODES:
        values = group[mode]
        if not _has_mode_keys(values) or "textOutlines" in values:
            problems.append(mode)
            continue
        problems += [f"{mode}.{layer}" for layer in LAYERS if not is_layer_values(values[layer])]
        if not is_opacity(values["frameOpacity"]):
            problems.append(f"{mode}.frameOpacity")
        if "frameRegionOpacity" in values and not is_frame_region_opacity(values["frameRegionOpacity"]):
            problems.append(f"{mode}.frameRegionOpacity")
        if "backgroundColor" in values and not is_background_color(values["backgroundColor"]):
            problems.append(f"{mode}.backgroundColor")
        if "backgroundFrame" in values and not is_background_frame(values["backgroundFrame"]):
            problems.append(f"{mode}.backgroundFrame")
        if "backgroundFrameLinked" in values and type(values["backgroundFrameLinked"]) is not bool:
            problems.append(f"{mode}.backgroundFrameLinked")
        if "layerLinks" in values and not _is_layer_links(values["layerLinks"]):
            problems.append(f"{mode}.layerLinks")
        if "effectTextOutline" in values and (mode != "overframe" or type(values["effectTextOutline"]) is not bool):
            problems.append(f"{mode}.effectTextOutline")
        if "extendedInitialized" in values and values["extendedInitialized"] is not True:
            problems.append(f"{mode}.extendedInitialized")
        if "backgroundBorderLinked" in values and type(values["backgroundBorderLinked"]) is not bool:
            problems.append(f"{mode}.backgroundBorderLinked")
    return problems


# ---------------------------------------------------------------------------------------------
# Geometry


def anchor_for(model: dict[str, Any] | None, mode: str = "normal") -> float:
    """0 (top) for the normal Pendulum window, 0.5 otherwise."""
    return 0.0 if mode == "normal" and model and model.get("isPendulum") else 0.5


def cover_scale(dest, w: float, h: float) -> float:
    return max(dest[2] / w, dest[3] / h)


def fit_zoom(dest, w: float, h: float) -> float:
    return min(dest[2] / w, dest[3] / h) / cover_scale(dest, w, h)


def place_layer(dest, w: float, h: float, layer: dict[str, float], anchor: float) -> dict[str, float]:
    x, y, dw, dh = dest
    s = layer["zoom"] * cover_scale(dest, w, h)
    width, height = s * w, s * h
    return {
        "s": s,
        "left": x + (dw - width) / 2 + layer["dx"] * dw,
        "top": y + anchor * (dh - height) + layer["dy"] * dh,
        "width": width,
        "height": height,
    }


def visible_part(dest, w: float, h: float, layer: dict[str, float], anchor: float) -> dict[str, float] | None:
    """The source window inside the destination and card (visiblePart in js/art_placement.js)."""
    p = place_layer(dest, w, h, layer, anchor)
    x, y, dw, dh = dest
    x0 = max(p["left"], x, 0)
    y0 = max(p["top"], y, 0)
    x1 = min(p["left"] + p["width"], x + dw, CARD_WIDTH)
    y1 = min(p["top"] + p["height"], y + dh, CARD_HEIGHT)
    if not (x1 > x0 and y1 > y0):
        return None

    def clamp(value: float, top: float) -> float:
        return min(max(value, 0.0), top)

    sx = clamp((x0 - p["left"]) / p["s"], w)
    sy = clamp((y0 - p["top"]) / p["s"], h)
    sw = clamp((x1 - p["left"]) / p["s"], w) - sx
    sh = clamp((y1 - p["top"]) / p["s"], h) - sy
    if not (sw > 0 and sh > 0):
        return None
    return {"sx": sx, "sy": sy, "sw": sw, "sh": sh, "dx": x0, "dy": y0, "dw": x1 - x0, "dh": y1 - y0}


def crop_of(dest, w: float, h: float, layer: dict[str, float], anchor: float) -> list[float]:
    p = place_layer(dest, w, h, layer, anchor)
    x, y, dw, dh = dest
    return [(x - p["left"]) / p["s"], (y - p["top"]) / p["s"], dw / p["s"], dh / p["s"]]


def round_edge(value: float) -> int:
    """floor(value + 0.5): how C05 rounds an edge to integer pixels."""
    return math.floor(value + 0.5)


# ---------------------------------------------------------------------------------------------
# Originals


def sniff_mime(data: bytes) -> str | None:
    if data[:8] == b"\x89PNG\r\n\x1a\n":
        return "image/png"
    if data[:3] == b"\xff\xd8\xff":
        return "image/jpeg"
    if len(data) >= 12 and data[:4] == b"RIFF" and data[8:12] == b"WEBP":
        return "image/webp"
    return None


class OriginalDecoderOwner:
    """The closable resources of one original decode.

    A checked operation retains this owner before calling open_original, and
    closes it after its worker has settled. Successful closes are removed by
    identity; failed closes remain owned for an explicit retry. After a successful
    decode the owner holds only the completed RGBA, until close or transfer.
    """

    def __init__(self):
        self._resources = []
        self._started = False
        self._closed = False
        self._result = None

    def _begin(self):
        if self._started or self._closed:
            raise RuntimeError("Original decoder owner already used")
        self._started = True

    def _retain(self, resource):
        # A conversion may return its input. Never close an alias twice.
        if not any(owned is resource for owned in self._resources):
            self._resources.append(resource)
        return resource

    def _close_resources(self, keep=None):
        failure = None
        for index in range(len(self._resources) - 1, -1, -1):
            resource = self._resources[index]
            if resource is keep:
                continue
            try:
                resource.close()
            except BaseException as error:
                if failure is None:
                    failure = error
            else:
                del self._resources[index]
        if failure is not None:
            raise failure

    def _finish(self, image):
        self._close_resources(keep=image)
        self._result = image

    def transfer(self, image: Image.Image) -> Image.Image:
        """Relinquish the completed image only after its next owner has retained it."""
        if self._closed or self._result is not image or len(self._resources) != 1 or self._resources[0] is not image:
            raise RuntimeError("Original decoder result is not transferable")
        self._resources.clear()
        self._result = None
        self._closed = True
        return image

    def close(self) -> bool:
        """Close every remaining resource, raising while any failed close is still owned."""
        if not self._closed:
            self._result = None
            self._close_resources()
            self._closed = True
        return True


def _to_srgb(img: Image.Image, owner: OriginalDecoderOwner) -> Image.Image:
    """Converts an image with an embedded colour profile to sRGB, as the browser draws it."""
    icc = img.info.get("icc_profile")
    if not icc:
        return img
    try:
        profile_stream = owner._retain(io.BytesIO(icc))
        source = ImageCms.ImageCmsProfile(profile_stream)
        target = ImageCms.createProfile("sRGB")
        if img.mode in ("L", "LA"):
            color = owner._retain(img.getchannel("L"))
        elif img.mode == "CMYK":
            color = img
        else:
            color = owner._retain(img.convert("RGB"))
        converted = owner._retain(ImageCms.profileToProfile(color, source, target, outputMode="RGB"))
        # The ICC transform applies to colour channels only. Preserve intrinsic alpha,
        # including PNG's palette or RGB transparency key, from the unconverted source.
        if "A" in img.getbands() or "transparency" in img.info:
            alpha_source = owner._retain(img.convert("RGBA"))
            alpha = owner._retain(alpha_source.getchannel("A"))
            converted.putalpha(alpha)
        return converted
    except Exception:
        return img


def _png_16bit_gray_to_rgba(img: Image.Image, owner: OriginalDecoderOwner) -> Image.Image:
    """Map the full 16-bit PNG sample range to 8 bits, as for RGB PNGs. Test tRNS against
    the original samples before quantizing, so adjacent gray values remain opaque."""
    samples = owner._retain(img.convert("I"))
    gray = owner._retain(samples.point([value >> 8 for value in range(65536)], "L"))
    transparent = img.info.get("transparency")
    alpha = None if transparent is None else owner._retain(samples.point(
        [0 if value == transparent else 255 for value in range(65536)], "L"
    ))
    gray.info.pop("transparency", None)
    rgba = owner._retain(_to_srgb(gray, owner).convert("RGBA"))
    if alpha is not None:
        rgba.putalpha(alpha)
    return rgba


def _load_upright(img: Image.Image, owner: OriginalDecoderOwner, ident: str | None) -> Image.Image:
    try:
        img.load()
    except Exception:
        raise ArtworkError("decode", ident) from None
    return owner._retain(ImageOps.exif_transpose(img))


def _upright_to_rgba(upright: Image.Image, mime: str, owner: OriginalDecoderOwner) -> Image.Image:
    if mime == "image/png" and upright.mode in ("I", "I;16", "I;16L", "I;16B"):
        return _png_16bit_gray_to_rgba(upright, owner)
    return owner._retain(_to_srgb(upright, owner).convert("RGBA"))


def open_admitted_original(
    path, *, mime: str, width_px: int, height_px: int, owner: OriginalDecoderOwner,
) -> Image.Image:
    """Decode one admitted, immutable encoded file inside its paint worker.

    The request owner has checked the content digest, type, header bounds
    and still-image metadata. Compare the exact upright RGBA size after
    orientation and conversion. The caller owns and closes the decoder in
    the same worker on every exit.
    """
    owner._begin()
    try:
        image = owner._retain(Image.open(path))
        upright = _load_upright(image, owner, None)
        rgba = _upright_to_rgba(upright, mime, owner)
    except ArtworkError:
        raise
    except (OSError, SyntaxError, TypeError, ValueError, struct.error) as error:
        raise ArtworkError("decode") from error
    if rgba.size != (width_px, height_px):
        raise ArtworkError("dimensions")
    owner._finish(rgba)
    return rgba


def open_original(
    data: bytes,
    *,
    attachment_id: str | None = None,
    mime: str | None = None,
    width_px: int | None = None,
    height_px: int | None = None,
    max_bytes: int = MAX_SOURCE_BYTES,
    max_pixels: int = MAX_SOURCE_PIXELS,
    owner: OriginalDecoderOwner | None = None,
) -> Image.Image:
    """One original as an upright sRGB RGBA image, after the checks a project open makes: its
    budgets before decoding, its digest, its sniffed type, a still image, a whole decode, EXIF
    orientation applied once and the recorded upright size. Raises ArtworkError.

    A checked caller retains owner before entry. It keeps the returned image or
    any failed cleanup until the caller closes it or registers and transfers the
    completed image. Ordinary callers receive the completed image directly.
    """
    local_owner = owner is None
    decoder = OriginalDecoderOwner() if local_owner else owner
    if not isinstance(decoder, OriginalDecoderOwner):
        raise TypeError("Invalid original decoder owner")
    decoder._begin()
    ident = attachment_id
    try:
        if len(data) > max_bytes:
            raise ArtworkError("size", ident)
        if ident is not None and "sha256:" + hashlib.sha256(data).hexdigest() != ident:
            raise ArtworkError("digest", ident)
        sniffed = sniff_mime(data)
        if sniffed is None:
            raise ArtworkError("unsupported", ident)
        if mime is not None and mime != sniffed:
            raise ArtworkError("mime", ident)
        try:
            stream = decoder._retain(io.BytesIO(data))
            img = decoder._retain(Image.open(stream))
        except Exception:
            raise ArtworkError("decode", ident) from None
        if img.width * img.height > max_pixels:
            raise ArtworkError("pixels", ident)
        # MPO files hold additional JPEG pictures (for example a depth map), not an
        # animation. The browser decodes the primary picture; retain every original byte
        # but display that same first picture in Python.
        if img.format != "MPO" and (getattr(img, "is_animated", False) or getattr(img, "n_frames", 1) > 1):
            raise ArtworkError("animated", ident)
        upright = _load_upright(img, decoder, ident)
        if width_px is not None and (upright.width, upright.height) != (width_px, height_px):
            raise ArtworkError("dimensions", ident)
        rgba = _upright_to_rgba(upright, sniffed, decoder)
        if not (rgba.width > 0 and rgba.height > 0):
            raise ArtworkError("dimensions", ident)
    except BaseException as error:
        try:
            decoder.close()
        except BaseException as cleanup:
            if local_owner:
                error.retry_cleanup = decoder.close
            raise error from cleanup
        raise

    # Final-image ownership cannot transfer while any temporary close failed.
    # Keep the result and failed resources together for the caller's next cleanup;
    # do not immediately retry those failed closes inside this operation.
    try:
        decoder._finish(rgba)
    except BaseException as cleanup:
        if local_owner:
            cleanup.retry_cleanup = decoder.close
        raise
    return decoder.transfer(rgba) if local_owner else rgba


# ---------------------------------------------------------------------------------------------
# Draw


def draw_layer(
    canvas: Image.Image, image: Image.Image, dest, layer: dict[str, float], anchor: float
) -> None:
    """Draws one layer of an upright RGBA image onto an RGBA canvas: only the visible window,
    resampled straight from the source (never the whole scaled picture), at the layer's opacity,
    clipped to the destination and card (drawLayer in js/art_placement.js)."""
    w, h = image.size
    if not (w > 0 and h > 0) or layer["opacity"] == 0:
        return
    part = visible_part(dest, w, h, layer, anchor)
    if part is None:
        return
    x0 = round_edge(part["dx"])
    y0 = round_edge(part["dy"])
    x1 = round_edge(part["dx"] + part["dw"])
    y1 = round_edge(part["dy"] + part["dh"])
    if x1 <= x0 or y1 <= y0:
        return
    p = place_layer(dest, w, h, layer, anchor)
    s = p["s"]

    def clamp(value: float, top: float) -> float:
        return min(max(value, 0.0), float(top))

    box = (
        clamp((x0 - p["left"]) / s, w),
        clamp((y0 - p["top"]) / s, h),
        clamp((x1 - p["left"]) / s, w),
        clamp((y1 - p["top"]) / s, h),
    )
    if not (box[2] > box[0] and box[3] > box[1]):
        return
    with closing(image.resize((x1 - x0, y1 - y0), Image.Resampling.LANCZOS, box=box)) as region:
        if layer["opacity"] < 1:
            factor = layer["opacity"]
            with closing(region.getchannel("A")) as alpha:
                with closing(alpha.point([math.floor(a * factor + 0.5) for a in range(256)])) as scaled:
                    region.putalpha(scaled)
        canvas.alpha_composite(region, (x0, y0))
