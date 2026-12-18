"""The pack images of contract C04: which file each asset ID names, whether it can be used, and what
a card or PDF may be drawn from. js/assets.js holds the browser's side: asset IDs, variants and
failure reasons must match it. Which IDs a card front needs is composition_sources in
server/renderer.py.

Every attempt reads its files anew: a file is decoded and checked before anything is drawn from it,
and only the result of the slow frame processing is kept, by the file and pixels it was made from.
"""
from __future__ import annotations

import hashlib
import logging
import stat
import threading
from collections import OrderedDict
from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, Callable

from PIL import Image

from . import config
from .config import (
    ATTRIBUTE_FILES,
    BACK_FILES,
    BORDER_FILES,
    FRAME_FILES,
    ICON_FILES,
    LINK_ARROW_ORDER,
    LINK_BASE_FILE,
    MARKER_FILES,
    NAME_PATTERN_FILES,
    AssetPlanChangedError,
    LosslessAssetsUnavailableError,
    RequiredAssetUnavailableError,
    link_frame_path,
    resolve_asset_path,
)

LOG = logging.getLogger("proxyforge.assets")

LOGO_ASSET_ID = "logo:effect"
LOGO_FILE = "LogoDark.png"

# A frame needs at least this percentage of clearly visible pixels (alpha of at least _VISIBLE_ALPHA)
# in its top and in its bottom tenth; the artwork window in between is not looked at
_FRAME_BAND_PERCENT = 1
_VISIBLE_ALPHA = 128
_WORKERS = 6


# ----------------------------------------------------------------------------- the inventory


def source_rel(asset_id: str) -> str | None:
    """The standard path under assets/ of the file asset_id names (a Hi-Fi master, where there is
    one, is resolve_asset_path of it), or None for an ID the installed inventory does not have."""
    family, _, key = asset_id.partition(":")
    if family == "frame":
        if key == "link/base":
            return LINK_BASE_FILE
        if key.startswith("link/"):
            codes = key[len("link/"):].split("-")
            if codes != [code for code in LINK_ARROW_ORDER if code in codes]:
                return None
            return link_frame_path(codes)
        return FRAME_FILES.get(key)
    if family == "attribute":
        return ATTRIBUTE_FILES.get(key)
    if family == "icon":
        return ICON_FILES.get(key)
    if family == "marker":
        return MARKER_FILES.get(key)
    if family == "border":
        return BORDER_FILES.get(key)
    if family == "name-pattern":
        return NAME_PATTERN_FILES.get(key)
    if family == "back":
        return BACK_FILES.get(key)
    return LOGO_FILE if asset_id == LOGO_ASSET_ID else None


def is_paired(asset_id: str) -> bool:
    """Whether the source has a Hi-Fi master beside its standard file."""
    rel = source_rel(asset_id)
    return rel is not None and resolve_asset_path(rel, "lossless") != rel


def _kind(asset_id: str) -> str:
    family = asset_id.partition(":")[0]
    return family if family in ("frame", "back") else "image"


@dataclass
class Requirement:
    """One source a job needs, with every copy it prints on, in snapshot order."""

    asset_id: str
    copy_ids: list[str] = field(default_factory=list)


def requirements(cards: list[tuple[list[str], list[str]]], back_mode: str) -> list[Requirement]:
    """The distinct sources of a deck, fronts in deck order and then the back. cards: one
    (asset IDs of the front, copy IDs) per deck entry. A back_mode that is not a pack back ("none",
    "custom") adds nothing."""
    found: dict[str, Requirement] = {}

    def need(asset_id: str, copy_ids: list[str]) -> None:
        found.setdefault(asset_id, Requirement(asset_id)).copy_ids.extend(copy_ids)

    for asset_ids, copy_ids in cards:
        for asset_id in asset_ids:
            need(asset_id, copy_ids)
    if back_mode in BACK_FILES:
        need(f"back:{back_mode}", [copy_id for _, copy_ids in cards for copy_id in copy_ids])
    return list(found.values())


# ----------------------------------------------------------------------------- reading a file


class SourceError(Exception):
    """A pack file that cannot be used; reason is missing, load, decode or invalid."""

    def __init__(self, name: str, reason: str, detail: str):
        super().__init__(f"{name}: {reason} ({detail})")
        self.reason = reason


def _whole_webp(path: Path, size: int) -> bool:
    """Whether the file starts as a WebP and holds everything its RIFF header declares."""
    with open(path, "rb") as fh:
        head = fh.read(12)
    return (
        len(head) == 12
        and head[:4] == b"RIFF"
        and head[8:] == b"WEBP"
        and int.from_bytes(head[4:8], "little") + 8 <= size
    )


def _visible_frame(rgba: Image.Image) -> bool:
    alpha = rgba.getchannel("A")
    width, height = rgba.size
    band = max(1, height // 10)
    for top in (0, height - band):
        visible = sum(alpha.crop((0, top, width, top + band)).histogram()[_VISIBLE_ALPHA:])
        if visible * 100 < _FRAME_BAND_PERCENT * width * band:
            return False
    return True


def decode(rel: str, kind: str) -> Image.Image:
    """The file at the resolved path rel as it is stored, in RGBA, read and checked now. A frame must
    also be visible in its top and bottom (_visible_frame). Raises SourceError."""
    path = config.ASSETS_DIR / rel
    try:
        st = path.stat()
        if not stat.S_ISREG(st.st_mode) or st.st_size <= 0:
            raise SourceError(rel, "missing", "not a file with content")
        if path.suffix.lower() == ".webp" and not _whole_webp(path, st.st_size):
            raise SourceError(rel, "invalid", "not a whole WebP file")
        with Image.open(path) as im:
            im.load()
            try:
                rgba = im.convert("RGBA")
            except Exception as exc:
                raise SourceError(rel, "invalid", f"cannot be inspected: {exc}") from exc
    except SourceError:
        raise
    except FileNotFoundError as exc:
        raise SourceError(rel, "missing", "no such file") from exc
    except OSError as exc:
        # The file system sets errno; Pillow's own errors have none
        raise SourceError(rel, "load" if exc.errno is not None else "decode", str(exc)) from exc
    except Exception as exc:  # Pillow raises many kinds of error for a damaged file
        raise SourceError(rel, "decode", str(exc)) from exc
    if rgba.width <= 0 or rgba.height <= 0:
        raise SourceError(rel, "invalid", "no pixels")
    if kind == "frame" and not _visible_frame(rgba):
        raise SourceError(rel, "invalid", "transparent frame")
    return rgba


# Processed frames by file and pixels, so that reading a file anew does not clear its artwork window
# again when nothing changed
_FRAMES: OrderedDict[tuple, Image.Image] = OrderedDict()
_FRAMES_LOCK = threading.Lock()
_FRAMES_MAX = 64

Prepare = Callable[[str, Image.Image], Image.Image]


def load(asset_id: str, variant: str, prepare: Prepare) -> Image.Image:
    """The source in this variant ("standard", "lossless" or "shared"), read, checked and made ready
    to draw with prepare(kind, pixels). Raises SourceError."""
    rel = source_rel(asset_id)
    if rel is None:
        raise SourceError(asset_id, "missing", "not in the installed inventory")
    resolved = resolve_asset_path(rel, "lossless" if variant == "lossless" else "standard")
    kind = _kind(asset_id)
    native = decode(resolved, kind)
    if kind != "frame":
        return prepare(kind, native)
    key = (resolved, native.size, hashlib.sha256(native.tobytes()).digest())
    with _FRAMES_LOCK:
        done = _FRAMES.get(key)
        if done is not None:
            _FRAMES.move_to_end(key)
            return done
    done = prepare(kind, native)
    with _FRAMES_LOCK:
        _FRAMES[key] = done
        while len(_FRAMES) > _FRAMES_MAX:
            _FRAMES.popitem(last=False)
    return done


# ----------------------------------------------------------------------------- the plan of an attempt


def _load_all(wanted: list[tuple[str, str]], prepare: Prepare) -> list[Image.Image | SourceError]:
    """Each (asset ID, variant), a few at a time, in the order asked: the image or why there is none."""

    def one(item: tuple[str, str]):
        asset_id, variant = item
        try:
            return load(asset_id, variant, prepare)
        except SourceError as exc:
            LOG.warning("Required image %s (%s) cannot be used: %s", asset_id, variant, exc)
            return exc

    if not wanted:
        return []
    with ThreadPoolExecutor(max_workers=_WORKERS) as pool:
        return list(pool.map(one, wanted))


def resolve_plan(
    needed: list[Requirement],
    asset_mode: str,
    prepare: Prepare,
    policy: str = "requested",
    approved: dict[str, frozenset[str]] | None = None,
) -> dict[str, Image.Image]:
    """The images to draw with, by asset ID, when every source the policy asks for can be used:

    - "requested": each paired source in asset_mode, shared sources as they are.
    - "all-standard": every paired source from the standard file.
    - "mixed": asset_mode "lossless", with the standard file for exactly the approved substitutions
      ({assetId: copy IDs}).

    Otherwise raises, with one issue per failed source in deck order: LosslessAssetsUnavailableError
    when a Hi-Fi file is among the failures, RequiredAssetUnavailableError when not, and for "mixed"
    AssetPlanChangedError when the failures or their replacements are not the approved ones."""
    want = "standard" if policy == "all-standard" else asset_mode
    variants = [want if is_paired(req.asset_id) else "shared" for req in needed]
    loaded = _load_all([(req.asset_id, variant) for req, variant in zip(needed, variants)], prepare)
    images = {req.asset_id: got for req, got in zip(needed, loaded) if not isinstance(got, SourceError)}
    failed = [
        (req, variant, got) for req, variant, got in zip(needed, variants, loaded) if isinstance(got, SourceError)
    ]

    # For each failed Hi-Fi file, whether the standard one could take its place. That is checked for
    # a Hi-Fi failure alone: a standard or shared file that fails has no counterpart, so standardUsable is null
    masters = [req.asset_id for req, variant, _ in failed if variant == "lossless"]
    standby = dict(zip(masters, _load_all([(asset_id, "standard") for asset_id in masters], prepare)))

    issues: list[dict[str, Any]] = []
    for req, variant, error in failed:
        failures = [{"variant": variant, "reason": error.reason}]
        usable = None
        if variant == "lossless":
            spare = standby[req.asset_id]
            usable = not isinstance(spare, SourceError)
            if isinstance(spare, SourceError):
                failures.append({"variant": "standard", "reason": spare.reason})
        issues.append(
            {"assetId": req.asset_id, "copyIds": list(req.copy_ids), "failures": failures, "standardUsable": usable}
        )

    if policy == "mixed":
        current = {req.asset_id: frozenset(req.copy_ids) for req, _, _ in failed}
        # With no Hi-Fi source left this would be all Lo-Fi, which is a choice of its own
        keeps_hifi = any(v == "lossless" and req.asset_id in images for req, v in zip(needed, variants))
        if current != (approved or {}) or not all(issue["standardUsable"] for issue in issues) or not keeps_hifi:
            raise AssetPlanChangedError(issues)
        images.update({req.asset_id: standby[req.asset_id] for req, _, _ in failed})
        return images

    if failed:
        if any(variant == "lossless" for _, variant, _ in failed):
            raise LosslessAssetsUnavailableError("Required Hi-Fi card images are unavailable.", issues=issues)
        raise RequiredAssetUnavailableError("Required card images are unavailable.", issues=issues)
    return images
