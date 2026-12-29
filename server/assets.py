"""The pack images of contract C04: which file each asset ID names, whether it can be used, and what
a card or PDF may be drawn from. js/assets.js holds the browser's side: asset IDs, variants and
failure reasons must match it. Which IDs a card front needs is composition_sources in
server/renderer.py.

Every attempt reads its files anew: a file is decoded and checked before anything is drawn from it,
and only the result of the slow frame processing is kept, by the file and pixels it was made from.
"""
from __future__ import annotations

import hashlib
import io
import json
import logging
import os
import stat
import threading
from collections import OrderedDict
from collections.abc import Mapping
from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass, field
from pathlib import Path
from types import MappingProxyType
from typing import Any, Callable

from PIL import Image, ImageFont

from . import config
from .art_placement import BACKGROUND_FRAME_IDS
from .typography import ordinary_face_policy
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

# Selected-title resources have independent reviewed identities; they are not
# image-quality alternatives or coverage claims.
_TITLE_ARIAL = ("font:arial_bold", "p06-arial-bold-766f06ac8761",
                "assets/typography/arial-bold.ttf",
                "766f06ac8761f82f25d032a220e89438f6064591af9915061f20b949efdedf69")
_TITLE_RECIPE = ("name-recipes", "p05-name-recipes-v1-67afe5010163",
                 "typography/name-recipes.json",
                 "67afe501016345d0e23635a27b3e2555f47604b8e249a0c37e68158dc072d6bb")
_TITLE_PATTERN_HASHES = MappingProxyType({
    "type1": "4dbd7916271fe48d37161f893660b3ed3dc7133ca41d1a747ae6bffcad322259",
    "type2": "a20091bdf265e3e958d74393756a7dc59550334c223f07647ec70b7e91496a3e",
    "type3": "9581b08e37a7757bbd51f0fd9225be7e8079c16c6eddb86f0ecdcd7bf9a74885",
    "type4": "1a447042b389a9a3fcd977430033d8097a6c9ab64d21e512ff3c2317e69d66e1",
    "type5": "ba7ac00a7411ae1f49df38d5c4b7505548fd2dd5c451bb54f5a791753e868c82",
    "type6": "8765306715ff404c5f5ef3cbdc2734c7f042f2876fc13a19a1698397a2213fb6",
    "type7": "175d5c9c384d8be9b2dce0ab0a2398d9446b1854f63fa76befd3aaa49b5e2d71",
    "type8": "729ba1c05b926e039488bd1f88046337f9f0b9579225b7f66f8d56d5cb78899a",
    "type9": "8dfe52633a19fb81c6c0cee47f53484d2c4b24596643e822bc6dfd970b8de274",
})

# A frame needs at least this percentage of clearly visible pixels (alpha of at least _VISIBLE_ALPHA)
# in its top and in its bottom tenth; the artwork window in between is not looked at
_FRAME_BAND_PERCENT = 1
_VISIBLE_ALPHA = 128
_WORKERS = 6


# ----------------------------------------------------------------------------- the inventory


def source_rel(asset_id: str) -> str | None:
    """The standard path under assets/ of the file asset_id names (a Hi-Fi master, where there is
    one, is resolve_asset_path of it), or None for an ID the installed inventory does not have."""
    protected = config.PROTECTED_LINK_SOURCES.get(asset_id)
    if protected is not None:
        return protected[0]
    protected_variant = config.PROTECTED_LINK_VARIANT_SOURCES.get(asset_id)
    if protected_variant is not None:
        return protected_variant[0]
    family, _, key = asset_id.partition(":")
    if family == "frame":
        if key.startswith("background/"):
            frame = key.removeprefix("background/")
            return f"background frames/Card-{frame}.webp" if frame in BACKGROUND_FRAME_IDS else None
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
        shared_border = config.SHARED_BORDER_SOURCES.get(asset_id)
        return shared_border[0] if shared_border is not None else BORDER_FILES.get(key)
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


class NativeFaceStaleError(SourceError):
    """The owner retired the operation or attempt; no result may be published."""

    def __init__(self, asset_id: str):
        super().__init__(asset_id, "load", "operation is no longer current")


def _native_asset_root(asset_id: str, *, app_root: bool = False) -> int:
    """Open the configured asset or app root without following path links."""
    required = ("O_DIRECTORY", "O_NOFOLLOW", "O_NONBLOCK")
    if (os.name != "posix" or any(not hasattr(os, flag) for flag in required)
            or os.open not in os.supports_dir_fd or os.stat not in os.supports_dir_fd
            or os.stat not in os.supports_follow_symlinks):
        raise SourceError(asset_id, "invalid", "protected face access is unavailable")
    if type(app_root) is not bool:
        raise SourceError(asset_id, "invalid", "invalid native root selection")
    root = config.ROOT_DIR if app_root else config.ASSETS_DIR
    parts = root.parts
    if not root.is_absolute() or root.anchor != "/" or len(parts) < 2:
        raise SourceError(asset_id, "invalid", "invalid asset root")
    flags = os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW | getattr(os, "O_CLOEXEC", 0)
    fd = os.open("/", flags)
    try:
        for part in parts[1:]:
            if part in ("", ".", ".."):
                raise SourceError(asset_id, "invalid", "invalid asset root")
            next_fd = os.open(part, flags, dir_fd=fd)
            old_fd, fd = fd, next_fd
            os.close(old_fd)
        result, fd = fd, -1
        return result
    finally:
        if fd >= 0:
            os.close(fd)


def _read_native_regular(root_fd: int, relative: str, asset_id: str, *, max_bytes: int | None = None) -> bytes:
    """Read a regular, no-follow asset relative to one retained root descriptor."""
    path = Path(relative)
    parts = path.parts
    if path.is_absolute() or not parts or any(part in ("", ".", "..") for part in parts):
        raise SourceError(asset_id, "invalid", "invalid registered face path")
    dir_flags = os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW | getattr(os, "O_CLOEXEC", 0)
    file_flags = os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK | getattr(os, "O_CLOEXEC", 0)
    parent_fd = os.dup(root_fd)
    file_fd = -1
    try:
        for part in parts[:-1]:
            next_fd = os.open(part, dir_flags, dir_fd=parent_fd)
            old_fd, parent_fd = parent_fd, next_fd
            os.close(old_fd)
        before = os.stat(parts[-1], dir_fd=parent_fd, follow_symlinks=False)
        if not stat.S_ISREG(before.st_mode):
            raise SourceError(asset_id, "invalid", "registered source is not a regular file")
        file_fd = os.open(parts[-1], file_flags, dir_fd=parent_fd)
        opened = os.fstat(file_fd)
        if (not stat.S_ISREG(opened.st_mode)
                or (opened.st_dev, opened.st_ino) != (before.st_dev, before.st_ino)):
            raise SourceError(asset_id, "invalid", "registered source changed while opening")
        with os.fdopen(file_fd, "rb", closefd=False) as source:
            data = source.read() if max_bytes is None else source.read(max_bytes + 1)
        if max_bytes is not None and len(data) > max_bytes:
            raise SourceError(asset_id, "invalid", "registered source exceeds its byte budget")
        return data
    finally:
        try:
            if file_fd >= 0:
                os.close(file_fd)
        finally:
            os.close(parent_fd)


class NativeFaceLease:
    """One registered ordinary face retained for a single owner-provided attempt.

    The owner must authenticate the operation and copy association before creating
    this lease. Its is_current callback must remain valid through the consumer's
    measure, paint, and publication; this object does not mint job authority.
    """

    __slots__ = ("_asset_id", "_identity", "_style_id", "_operation", "_job_id", "_attempt",
                 "_generation", "_copy_ids", "_is_current", "_bytes", "_faces",
                 "_streams", "_revoked", "_lock")

    def __setattr__(self, name, value):
        if hasattr(self, name):
            raise AttributeError("face lease binding cannot be replaced")
        object.__setattr__(self, name, value)

    def __init__(self, identity: dict, *, style_id: str, operation: object, job_id: str, attempt: int,
                 generation: int, copy_ids: tuple[str, ...], is_current: Callable):
        asset_id = identity.get("fontId") if isinstance(identity, dict) else None
        if asset_id == _TITLE_ARIAL[0]:
            expected = dict(zip(("fontId", "version", "path", "sha256"), _TITLE_ARIAL))
        else:
            expected = ordinary_face_policy.identity(asset_id) if isinstance(asset_id, str) else None
        if (expected is None or identity != expected or set(identity) != {"fontId", "version", "path", "sha256"}
                or style_id != "intrinsic" or operation is None or not isinstance(job_id, str) or not job_id
                or type(attempt) is not int or attempt < 0
                or type(generation) is not int or generation < 0
                or not isinstance(copy_ids, tuple) or not copy_ids
                or any(not isinstance(copy_id, str) or not copy_id for copy_id in copy_ids)
                or len(set(copy_ids)) != len(copy_ids) or not callable(is_current)):
            raise SourceError(asset_id or "font", "invalid", "invalid face lease")
        key = asset_id.removeprefix("font:")
        relative = config.FONT_FILES.get(key) if asset_id.startswith("font:") else None
        if relative is None or expected["path"] != "assets/" + relative:
            raise SourceError(asset_id, "invalid", "face is not registered")

        self._asset_id = asset_id
        self._identity = (asset_id, expected["version"], expected["path"], expected["sha256"])
        self._style_id = style_id
        self._operation = operation
        self._job_id = job_id
        self._attempt = attempt
        self._generation = generation
        self._copy_ids = copy_ids
        self._is_current = is_current
        self._bytes = b""
        self._faces = {}
        self._streams = {}
        self._revoked = False
        self._lock = threading.RLock()
        self.assert_current()
        try:
            root_fd = _native_asset_root(asset_id)
            try:
                declaration = _read_native_regular(root_fd, "runtime-resources.json", asset_id)
                resources = json.loads(declaration)
                if (not isinstance(resources, dict) or type(resources.get("version")) is not int
                        or resources["version"] != 1 or not isinstance(resources.get("resources"), list)):
                    raise SourceError(asset_id, "invalid", "invalid face declaration")
                rows = [row for row in resources["resources"] if isinstance(row, dict) and row.get("id") == asset_id]
                if (len(rows) != 1 or rows[0].get("kind") != "font"
                        or rows[0].get("version") != expected["version"]
                        or rows[0].get("files") != [{"path": expected["path"], "sha256": expected["sha256"]}]):
                    raise SourceError(asset_id, "invalid", "face declaration does not match")
                data = _read_native_regular(root_fd, relative, asset_id)
            finally:
                os.close(root_fd)
            if not data or hashlib.sha256(data).hexdigest() != expected["sha256"]:
                raise SourceError(asset_id, "invalid", "face bytes do not match")
        except SourceError:
            self.assert_current()
            raise
        except FileNotFoundError as exc:
            self.assert_current()
            raise SourceError(asset_id, "missing", "face or declaration is missing") from exc
        except NotImplementedError as exc:
            self.assert_current()
            raise SourceError(asset_id, "invalid", "protected face access is unavailable") from exc
        except OSError as exc:
            self.assert_current()
            raise SourceError(asset_id, "load", "face or declaration could not be read") from exc
        except (KeyError, TypeError, ValueError) as exc:
            self.assert_current()
            raise SourceError(asset_id, "invalid", "invalid face declaration") from exc
        self.assert_current()
        with self._lock:
            if self._revoked:
                raise NativeFaceStaleError(asset_id)
            object.__setattr__(self, "_bytes", data)

    @property
    def identity(self) -> dict:
        font_id, version, path, digest = self._identity
        return {"fontId": font_id, "version": version, "path": path, "sha256": digest}

    @property
    def copy_ids(self) -> tuple[str, ...]:
        return self._copy_ids

    @property
    def style_id(self) -> str:
        return self._style_id

    def assert_current(self) -> None:
        with self._lock:
            if self._revoked:
                raise NativeFaceStaleError(self._asset_id)
            try:
                current = self._is_current(self._operation, self._job_id, self._attempt,
                                           self._generation, self._copy_ids)
            except Exception as exc:
                self.revoke()
                raise NativeFaceStaleError(self._asset_id) from exc
            if self._revoked or current is not True:
                self.revoke()
                raise NativeFaceStaleError(self._asset_id)

    def font_for(self, size: int):
        """Decode retained bytes once per size; check this lease around every use."""
        if type(size) is not int or size < 1:
            raise SourceError(self._asset_id, "invalid", "invalid face size")
        self.assert_current()
        with self._lock:
            if self._revoked:
                raise NativeFaceStaleError(self._asset_id)
            face = self._faces.get(size)
            data = self._bytes
        if face is not None:
            self.assert_current()
            return face
        stream = io.BytesIO(data)
        try:
            face = ImageFont.truetype(stream, size=size)
        except Exception as exc:
            stream.close()
            self.assert_current()
            raise SourceError(self._asset_id, "decode", "face could not be decoded") from exc
        try:
            self.assert_current()
            with self._lock:
                if self._revoked:
                    raise NativeFaceStaleError(self._asset_id)
                previous = self._faces.get(size)
                if previous is not None:
                    stream.close()
                    face = previous
                else:
                    self._faces[size] = face
                    self._streams[size] = stream
            self.assert_current()
            return face
        except Exception:
            stream.close()
            raise

    def revoke(self) -> None:
        """Retire this lease on Retry, cancellation or completed publication."""
        with self._lock:
            object.__setattr__(self, "_revoked", True)
            object.__setattr__(self, "_bytes", b"")
            self._faces.clear()
            for stream in self._streams.values():
                stream.close()
            self._streams.clear()


class NativeTitleMaterialLease:
    """One registered recipe or title pattern retained for an owner-checked attempt."""

    __slots__ = ("_identity", "_operation", "_job_id", "_attempt", "_generation",
                 "_copy_ids", "_is_current", "_bytes", "_image", "_revoked", "_lock")

    def __setattr__(self, name, value):
        if hasattr(self, name):
            raise AttributeError("title material binding cannot be replaced")
        object.__setattr__(self, name, value)

    def __init__(self, identity: dict, *, operation: object, job_id: str, attempt: int,
                 generation: int, copy_ids: tuple[str, ...], is_current: Callable):
        asset_id = identity.get("id") if isinstance(identity, dict) else None
        if asset_id == _TITLE_RECIPE[0]:
            _, version, relative, digest = _TITLE_RECIPE
        elif isinstance(asset_id, str) and asset_id.startswith("name-pattern:"):
            key = asset_id.removeprefix("name-pattern:")
            relative, digest = config.NAME_PATTERN_FILES.get(key), _TITLE_PATTERN_HASHES.get(key)
            version = "p06-resources-cba2103cbf66"
        else:
            relative = digest = version = None
        expected = ({"kind": "render", "id": asset_id, "version": version,
                     "path": "assets/" + relative, "sha256": digest}
                    if relative is not None and digest is not None else None)
        if (expected is None or identity != expected
                or set(identity) != {"kind", "id", "version", "path", "sha256"}
                or operation is None or not isinstance(job_id, str) or not job_id
                or type(attempt) is not int or attempt < 0
                or type(generation) is not int or generation < 0
                or not isinstance(copy_ids, tuple) or not copy_ids
                or any(not isinstance(copy_id, str) or not copy_id for copy_id in copy_ids)
                or len(set(copy_ids)) != len(copy_ids) or not callable(is_current)):
            raise SourceError(asset_id or "name-material", "invalid", "invalid title material lease")

        self._identity = (asset_id, version, expected["path"], digest)
        self._operation = operation
        self._job_id = job_id
        self._attempt = attempt
        self._generation = generation
        self._copy_ids = copy_ids
        self._is_current = is_current
        self._bytes = b""
        self._image = None
        self._revoked = False
        self._lock = threading.RLock()
        self.assert_current()
        try:
            root_fd = _native_asset_root(asset_id)
            try:
                declaration = _read_native_regular(root_fd, "runtime-resources.json", asset_id)
                resources = json.loads(declaration)
                if (not isinstance(resources, dict) or type(resources.get("version")) is not int
                        or resources["version"] != 1 or not isinstance(resources.get("resources"), list)):
                    raise SourceError(asset_id, "invalid", "invalid title material declaration")
                rows = [row for row in resources["resources"] if isinstance(row, dict) and row.get("id") == asset_id]
                if not rows:
                    raise SourceError(asset_id, "missing", "title material is not registered")
                if (len(rows) != 1 or rows[0].get("kind") != "render"
                        or rows[0].get("version") != version
                        or rows[0].get("files") != [{"path": expected["path"], "sha256": digest}]):
                    raise SourceError(asset_id, "invalid", "title declaration does not match")
                data = _read_native_regular(root_fd, relative, asset_id)
            finally:
                os.close(root_fd)
            if not data or hashlib.sha256(data).hexdigest() != digest:
                raise SourceError(asset_id, "invalid", "title material bytes do not match")
        except SourceError:
            self.assert_current()
            raise
        except FileNotFoundError as exc:
            self.assert_current()
            raise SourceError(asset_id, "missing", "title material or declaration is missing") from exc
        except NotImplementedError as exc:
            self.assert_current()
            raise SourceError(asset_id, "invalid", "protected title material access is unavailable") from exc
        except OSError as exc:
            self.assert_current()
            raise SourceError(asset_id, "load", "title material or declaration could not be read") from exc
        except (KeyError, TypeError, ValueError) as exc:
            self.assert_current()
            raise SourceError(asset_id, "invalid", "invalid title material declaration") from exc
        self.assert_current()
        with self._lock:
            if self._revoked:
                raise NativeFaceStaleError(asset_id)
            object.__setattr__(self, "_bytes", data)

    @property
    def identity(self) -> dict:
        asset_id, version, path, digest = self._identity
        return {"kind": "render", "id": asset_id, "version": version, "path": path, "sha256": digest}

    @property
    def copy_ids(self) -> tuple[str, ...]:
        return self._copy_ids

    def assert_current(self) -> None:
        with self._lock:
            if self._revoked:
                raise NativeFaceStaleError(self._identity[0])
            try:
                current = self._is_current(self._operation, self._job_id, self._attempt,
                                           self._generation, self._copy_ids)
            except Exception as exc:
                try:
                    self.revoke()
                except Exception as cleanup:
                    raise NativeFaceStaleError(self._identity[0]) from cleanup
                raise NativeFaceStaleError(self._identity[0]) from exc
            if self._revoked or current is not True:
                try:
                    self.revoke()
                except Exception as cleanup:
                    raise NativeFaceStaleError(self._identity[0]) from cleanup
                raise NativeFaceStaleError(self._identity[0])

    def copy_bytes(self) -> bytes:
        """Return retained immutable bytes while current; the caller must recheck before use."""
        self.assert_current()
        with self._lock:
            if self._revoked:
                raise NativeFaceStaleError(self._identity[0])
            data = self._bytes
        self.assert_current()
        return data

    def pattern_image(self) -> Image.Image:
        """Decode the retained PNG, never an independently reopened path."""
        if not self._identity[0].startswith("name-pattern:"):
            raise SourceError(self._identity[0], "invalid", "title material is not a pattern")
        self.assert_current()
        with self._lock:
            if self._revoked:
                raise NativeFaceStaleError(self._identity[0])
            if self._image is None:
                image = None
                try:
                    with Image.open(io.BytesIO(self._bytes)) as original:
                        if original.format != "PNG":
                            raise SourceError(self._identity[0], "decode", "title pattern is not PNG")
                        original.load()
                        image = original.convert("RGBA")
                        object.__setattr__(self, "_image", image)
                    if image.width <= 0 or image.height <= 0:
                        raise SourceError(self._identity[0], "invalid", "title pattern has no pixels")
                    self.assert_current()
                except NativeFaceStaleError:
                    raise
                except Exception as exc:
                    self.assert_current()
                    try:
                        self.revoke()
                    except Exception as cleanup:
                        raise SourceError(self._identity[0], "load", "title pattern cleanup failed") from cleanup
                    if isinstance(exc, SourceError):
                        raise
                    raise SourceError(self._identity[0], "decode", "title pattern could not be decoded") from exc
            self.assert_current()
            return self._image

    def revoke(self) -> None:
        """Retire retained bytes and retry image cleanup if closing fails."""
        with self._lock:
            object.__setattr__(self, "_revoked", True)
            object.__setattr__(self, "_bytes", b"")
            if self._image is not None:
                self._image.close()
                object.__setattr__(self, "_image", None)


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


def decode(rel: str, kind: str, *, expected_sha256: str | None = None) -> Image.Image:
    """The file at the resolved path rel as it is stored, in RGBA, read and checked now. A frame must
    also be visible in its top and bottom (_visible_frame). Raises SourceError."""
    path = config.ASSETS_DIR / rel
    try:
        st = path.stat()
        if not stat.S_ISREG(st.st_mode) or st.st_size <= 0:
            raise SourceError(rel, "missing", "not a file with content")
        if expected_sha256 is not None:
            # Check and decode the same selected bytes, not a reopened path.
            with path.open("rb") as source:
                data = source.read(64 * 1024 * 1024 + 1)
            if (not data or len(data) > 64 * 1024 * 1024
                    or hashlib.sha256(data).hexdigest() != expected_sha256):
                raise SourceError(rel, "invalid", "selected source bytes do not match")
            if (path.suffix.lower() == ".webp" and
                    (len(data) < 12 or data[:4] != b"RIFF" or data[8:12] != b"WEBP"
                     or int.from_bytes(data[4:8], "little") + 8 > len(data))):
                raise SourceError(rel, "invalid", "not a whole WebP file")
            image_source = io.BytesIO(data)
        else:
            if path.suffix.lower() == ".webp" and not _whole_webp(path, st.st_size):
                raise SourceError(rel, "invalid", "not a whole WebP file")
            image_source = path
        with Image.open(image_source) as im:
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
    protected = config.PROTECTED_LINK_SOURCES.get(asset_id)
    protected_variant = config.PROTECTED_LINK_VARIANT_SOURCES.get(asset_id)
    if (protected is not None or protected_variant is not None) and variant not in ("standard", "lossless"):
        raise SourceError(asset_id, "invalid", "unsupported protected source variant")
    resolved = resolve_asset_path(rel, "lossless" if variant == "lossless" else "standard")
    kind = _kind(asset_id)
    shared_border = config.SHARED_BORDER_SOURCES.get(asset_id)
    if shared_border is not None:
        native = decode(resolved, kind, expected_sha256=shared_border[1])
    elif protected is not None:
        native = decode(resolved, kind, expected_sha256=protected[1])
    elif protected_variant is not None:
        native = decode(resolved, kind, expected_sha256=protected_variant[1 if variant == "standard" else 2])
    else:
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
    approved: Mapping[str, frozenset[str]] | None = None,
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
