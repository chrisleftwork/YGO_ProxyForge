from __future__ import annotations

import base64
import hashlib
import io
import json
import math
import os
import re
import secrets
import threading
from collections.abc import Mapping
from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass
from types import MappingProxyType
from typing import Any

from PIL import Image, ImageDraw
from reportlab.lib.units import mm
from reportlab.lib.utils import ImageReader
from reportlab.pdfgen import canvas as rl_canvas

from . import assets
from .art_placement import (IMAGE_MIMES, MAX_SOURCE_BYTES, MAX_SOURCE_PIXELS, OriginalDecoderOwner,
                            frame_is_opaque, is_image_source, is_mode_values, open_original)
from .config import (
    BACK_FILES,
    SHARED_BORDER_SOURCES,
    BASE_CARD_H_MM,
    BASE_CARD_W_MM,
    BLEED_MM,
    CARD_HEIGHT,
    CARD_WIDTH,
    NATIVE_OPTIONAL_DECLARATION_SHA256,
    NATIVE_OPTIONAL_EXPECTATION_SHA256,
    PROTECTED_LINK_SOURCES,
    PROTECTED_LINK_VERSION,
    PROTECTED_LINK_VARIANT_SOURCES,
    PROTECTED_LINK_VARIANT_VERSION,
    REGISTRATION_MARGIN_MM,
    SAFETY_MARGIN_MM,
    normalize_asset_mode,
    resolve_asset_path,
)
from .renderer import (
    apply_bleed,
    composition_source_entries,
    composition_sources,
    decode_data_url_image,
    load_artwork_image,
    prepare_source,
    render_card_image,
    validate_composition_model,
)

# Same table as PAPER_SIZES_MM in js/pdf.js
PAPER_SIZES_MM = {
    "a5": (148.0, 210.0),
    "a4": (210.0, 297.0),
    "letter": (215.9, 279.4),
    "legal": (215.9, 355.6),
    "a3": (297.0, 420.0),
    "tabloid": (279.4, 431.8),
    "a2": (420.0, 594.0),
}
CUT_BORDER_COLOR = "#1a1a1a"

# The job of a request (contract C04): one attempt at one PDF under one quality policy
JOB_VERSION = 1
JOB_POLICIES = ("requested", "all-standard", "mixed")
_JOB_ID = re.compile(r"[A-Za-z0-9_-]{1,64}")  # goes back in a response header
_COPY_ID = re.compile(r"[^\x00-\x1f\x7f-\x9f]{1,128}")


class PdfRequestError(ValueError):
    """A request this builder cannot use; the message is safe to show."""


class ArtworkUnavailableError(Exception):
    """Requested artwork could not be resolved for the listed deck entries."""

    code = "artwork_unavailable"
    message = "Requested artwork could not be loaded for one or more cards."

    def __init__(self, issues: list[dict[str, Any]]):
        super().__init__(self.message)
        self.issues = issues


def _decode_sealed_image(data_url: str) -> Image.Image | None:
    """Decode local job artwork or a custom back, applying orientation once."""
    if not isinstance(data_url, str) or not data_url.startswith("data:image/"):
        return None
    header, separator, encoded = data_url.partition(",")
    if not separator:
        return None
    parts = header[5:].split(";")
    mime = parts[0].lower()
    if mime == "image/jpg":
        mime = "image/jpeg"
    if mime not in IMAGE_MIMES:
        return decode_data_url_image(data_url)
    encoded = re.sub(r"[ \t\r\n\f\v]", "", encoded)
    if parts[-1].lower() != "base64" or len(encoded) > ((MAX_SOURCE_BYTES + 2) // 3) * 4:
        return None
    try:
        original = base64.b64decode(encoded, validate=True)
        return open_original(original, mime=mime)
    except Exception:
        return None


@dataclass(frozen=True)
class Job:
    job_id: str
    attempt: int
    policy: str
    approved: Mapping[str, frozenset[str]]  # {assetId: copy IDs}, for "mixed" only

    def __post_init__(self) -> None:
        # A frozen dataclass alone does not freeze the mapping supplied by its caller.
        # Keep this attempt's approvals independent of any later changes to that mapping.
        snapshot = {asset_id: frozenset(copy_ids) for asset_id, copy_ids in self.approved.items()}
        object.__setattr__(self, "approved", MappingProxyType(snapshot))


def _copy_id_list(value: Any) -> bool:
    """Whether value is a list of different copy IDs."""
    return (
        isinstance(value, list)
        and all(isinstance(v, str) and _COPY_ID.fullmatch(v) for v in value)
        and len(set(value)) == len(value)
    )


def parse_job(payload: dict[str, Any]) -> Job | None:
    """The checked "job" of a request, or None for a request without one. Raises PdfRequestError."""
    job = payload.get("job")
    if job is None:
        return None
    if not isinstance(job, dict) or set(job) - {"v", "jobId", "attempt", "policy", "approved"}:
        raise PdfRequestError("The PDF job is not valid.")
    if type(job.get("v")) is not int or job["v"] != JOB_VERSION:
        raise PdfRequestError("Unknown PDF job version.")
    job_id, attempt = job.get("jobId"), job.get("attempt")
    if not isinstance(job_id, str) or not _JOB_ID.fullmatch(job_id):
        raise PdfRequestError("The PDF job ID is not valid.")
    if type(attempt) is not int or attempt < 0:
        raise PdfRequestError("The PDF job attempt is not valid.")
    policy = job.get("policy", "requested")
    if policy not in JOB_POLICIES:
        raise PdfRequestError("Unknown PDF quality policy.")
    entries = job.get("approved", [])
    if not isinstance(entries, list):
        raise PdfRequestError("The approved substitutions are not valid.")
    approved: dict[str, frozenset[str]] = {}
    for entry in entries:
        if not isinstance(entry, dict) or set(entry) != {"assetId", "copyIds"}:
            raise PdfRequestError("The approved substitutions are not valid.")
        asset_id, copy_ids = entry["assetId"], entry["copyIds"]
        if not isinstance(asset_id, str) or not assets.is_paired(asset_id):
            raise PdfRequestError("An approved image is not one with two qualities.")
        if asset_id in approved or not _copy_id_list(copy_ids) or not copy_ids:
            raise PdfRequestError("The approved substitutions are not valid.")
        approved[asset_id] = frozenset(copy_ids)
    if bool(approved) != (policy == "mixed"):
        raise PdfRequestError("A mixed-quality job, and no other, names its substitutions.")
    return Job(job_id, attempt, policy, approved)


def prepare_job_face(job: Job, identity: dict, *, style_id: str, operation: object, generation: int,
                     copy_ids: tuple[str, ...], is_current):
    """Prepare an intrinsic face for an owner-checked job attempt.

    The caller owns the accepted operation and exact copies. is_current must
    authenticate that operation, this Job object, generation and copy tuple;
    this function does not turn a request's metadata into an owner receipt.
    """
    if (type(job) is not Job or not isinstance(job.job_id, str) or not _JOB_ID.fullmatch(job.job_id)
            or type(job.attempt) is not int or job.attempt < 0
            or job.policy not in JOB_POLICIES or not isinstance(copy_ids, tuple)
            or not _copy_id_list(list(copy_ids)) or not copy_ids or not callable(is_current)):
        raise PdfRequestError("The PDF face owner is not valid.")

    def owner_current(current_operation, job_id, attempt, current_generation, current_copies):
        return (job_id == job.job_id and attempt == job.attempt
                and is_current(current_operation, job, current_generation, current_copies) is True)

    return assets.NativeFaceLease(identity, style_id=style_id, operation=operation, job_id=job.job_id,
                                  attempt=job.attempt, generation=generation,
                                  copy_ids=copy_ids, is_current=owner_current)


def prepare_job_title_material(job: Job, identity: dict, *, operation: object, generation: int,
                               copy_ids: tuple[str, ...], is_current):
    """Prepare a registered recipe or pattern for an owner-checked attempt.

    The caller authenticates this exact operation, Job, generation and copy
    tuple. The selected title planner owns recipe semantics and actual use.
    """
    if (type(job) is not Job or not isinstance(job.job_id, str) or not _JOB_ID.fullmatch(job.job_id)
            or type(job.attempt) is not int or job.attempt < 0
            or job.policy not in JOB_POLICIES or not isinstance(copy_ids, tuple)
            or not _copy_id_list(list(copy_ids)) or not copy_ids or not callable(is_current)):
        raise PdfRequestError("The PDF title material owner is not valid.")

    def owner_current(current_operation, job_id, attempt, current_generation, current_copies):
        return (job_id == job.job_id and attempt == job.attempt
                and is_current(current_operation, job, current_generation, current_copies) is True)

    return assets.NativeTitleMaterialLease(identity, operation=operation, job_id=job.job_id,
                                           attempt=job.attempt, generation=generation,
                                           copy_ids=copy_ids, is_current=owner_current)


def _checked_plain(value):
    """Copy only the recursively immutable JSON values accepted by the owner."""
    if type(value) is MappingProxyType:
        if any(type(key) is not str for key in value):
            raise PdfRequestError("The checked material is not valid.")
        return {key: _checked_plain(item) for key, item in value.items()}
    if type(value) is tuple:
        return [_checked_plain(item) for item in value]
    if value is None or type(value) in (str, bool, int):
        return value
    if type(value) is float and math.isfinite(value):
        return value
    raise PdfRequestError("The checked material is not valid.")


def _unique_json_object(pairs):
    result = {}
    for key, value in pairs:
        if key in result:
            raise ValueError("duplicate declaration key")
        result[key] = value
    return result


def _checked_freeze(value):
    if type(value) is dict:
        return MappingProxyType({key: _checked_freeze(item) for key, item in value.items()})
    if type(value) is list:
        return tuple(_checked_freeze(item) for item in value)
    return value


def _pixel_fingerprint(image, scratch):
    """Fingerprint borrowed pixels without allocating a full-size byte copy."""
    digest = hashlib.sha256()
    width, height = image.size
    for top in range(0, height, 256):
        for left in range(0, width, 256):
            tile = image.crop((left, top, min(left + 256, width), min(top + 256, height)))
            scratch.append(tile)
            try:
                digest.update(tile.tobytes())
            finally:
                tile.close()
                scratch[:] = [item for item in scratch if item is not tile]
    return image.mode, image.size, digest.digest()


class NativeFrontMaterialLease:
    """Selected native pixels for one independently authenticated front.

    `selected` is the owner's ordered, immutable assetId/variant/version/
    sha256 projection, with no paths. `originals` maps attachment IDs to
    (immutable metadata row, bytes). The callback authenticates the exact operation,
    Job, generation, front, ordered copy tuple and resulting material object.
    This internal lease does not authenticate JSON or establish a PDF route.
    The owner must release the composer before revoking this lease.
    """

    def __setattr__(self, name, value):
        if hasattr(self, name):
            raise AttributeError("front material binding cannot be replaced")
        object.__setattr__(self, name, value)

    def __init__(self, job: Job, front, *, operation, generation: int, is_current,
                 asset_mode: str, selected, art, originals, cleanup_ready, on_material=None):
        if (type(job) is not Job or job.policy != "requested" or job.approved
                or operation is None or type(generation) is not int or generation < 0
                or not callable(is_current) or type(front) is not MappingProxyType
                or type(front.get("copyIds")) is not tuple or not front["copyIds"]
                or not _copy_id_list(list(front["copyIds"]))
                or asset_mode not in ("standard", "lossless") or type(asset_mode) is not str
                or type(selected) is not tuple or type(art) is not MappingProxyType
                or type(originals) is not MappingProxyType or not callable(cleanup_ready)
                or (on_material is not None and not callable(on_material))):
            raise PdfRequestError("The checked material owner is not valid.")
        snapshot, art_value = _checked_plain(front), _checked_plain(art)
        selected_value = _checked_plain(selected)
        if any(type(row) is not dict or set(row) != {"assetId", "variant", "version", "sha256"}
               for row in selected_value):
            raise PdfRequestError("The checked selected sources are not valid.")
        if (set(art_value) != {"tileId", "editGroupId", "base", "foreground", "background", "mode", "identity", "values"}
                or art_value["tileId"] != snapshot.get("tileId")
                or art_value["editGroupId"] != snapshot.get("editGroupId")
                or art_value["mode"] not in ("normal", "overframe") or type(art_value["identity"]) is not bool
                or not is_mode_values(art_value["values"])):
            raise PdfRequestError("The checked artwork owner is not valid.")
        base = art_value["base"]
        if base is not None:
            if (type(base) is not dict or set(base) != {"artworkId", "attachmentId"}
                    or type(base["attachmentId"]) is not str or len(base["attachmentId"]) != 71
                    or not base["attachmentId"].startswith("sha256:")
                    or any(ch not in "0123456789abcdef" for ch in base["attachmentId"][7:])
                    or (base["artworkId"] is not None and
                        (type(base["artworkId"]) is not str or not base["artworkId"].isascii()
                         or not base["artworkId"].isdecimal() or base["artworkId"][0] == "0"))):
                raise PdfRequestError("The checked artwork owner is not valid.")
        if ((art_value["foreground"] != base and not is_image_source(art_value["foreground"]))
                or (art_value["background"] is not None and not is_image_source(art_value["background"]))):
            raise PdfRequestError("The checked artwork owner is not valid.")
        values = art_value["values"]
        identity = (art_value["mode"] == "normal" and art_value["background"] is None
                    and "backgroundColor" not in values and "backgroundFrame" not in values and frame_is_opaque(values)
                    and values["foreground"] == {"zoom": 1, "dx": 0, "dy": 0, "opacity": 1})
        if art_value["identity"] != identity:
            raise PdfRequestError("The checked artwork owner is not valid.")
        refs = []
        for key in ("base", "foreground", "background"):
            ref = art_value[key]
            if ref is not None:
                if type(ref) is not dict or type(ref.get("attachmentId")) is not str:
                    raise PdfRequestError("The checked artwork owner is not valid.")
                if ref["attachmentId"] not in refs:
                    refs.append(ref["attachmentId"])
        if set(originals) != set(refs):
            raise PdfRequestError("The checked originals are not valid.")
        original_rows = []
        accepted_original_bytes = {}
        for ident in refs:
            value = originals[ident]
            if (type(value) is not tuple or len(value) != 2 or type(value[0]) is not MappingProxyType
                    or type(value[1]) is not bytes):
                raise PdfRequestError("The checked originals are not valid.")
            row = _checked_plain(value[0])
            if (set(row) != {"id", "mime", "byteLength", "widthPx", "heightPx"}
                    or row["id"] != ident or row["mime"] not in IMAGE_MIMES
                    or any(type(row[key]) is not int or row[key] <= 0 for key in ("byteLength", "widthPx", "heightPx"))
                    or row["byteLength"] != len(value[1]) or row["byteLength"] > MAX_SOURCE_BYTES
                    or row["widthPx"] * row["heightPx"] > MAX_SOURCE_PIXELS):
                raise PdfRequestError("The checked originals are not valid.")
            original_rows.append(_checked_freeze(row))
            accepted_original_bytes[ident] = value[1]

        self._lock = threading.RLock()
        self._revoked = False
        self._stale = False
        self._images = {}
        self._original_images = {}
        self._original_decoders = {}
        self._scratch = []
        self._image_fingerprints = {}
        self._original_fingerprints = {}
        self._bytes = {}
        self._original_bytes = {}
        self._ready = False
        self._is_current = is_current
        self._cleanup_ready = cleanup_ready
        self._operation, self._job, self._generation, self._front = operation, job, generation, front
        self._copies = front["copyIds"]
        self._snapshot = snapshot
        self._material = None
        root_fd = -1
        app_root_fd = -1
        try:
            # Paths come exclusively from the local registry, never from the caller.
            root_fd = assets._native_asset_root("front")
            raw = assets._read_native_regular(root_fd, "runtime-resources.json", "front", max_bytes=16 * 1024 * 1024)
            declaration = json.loads(raw, object_pairs_hook=_unique_json_object)
            if (type(declaration) is not dict or set(declaration) != {"version", "resources"}
                    or type(declaration["version"]) is not int or declaration["version"] != 1
                    or type(declaration["resources"]) is not list):
                raise PdfRequestError("The checked resource declaration is not valid.")
            source_ids = composition_sources(snapshot["model"], snapshot["watermark"], values["frameOpacity"],
                                             values.get("frameRegionOpacity"), values.get("backgroundFrame"))
            optional = {}
            if asset_mode == "lossless" and any(assets.is_paired(asset_id) for asset_id in source_ids):
                if hashlib.sha256(raw).hexdigest() != NATIVE_OPTIONAL_DECLARATION_SHA256:
                    raise assets.SourceError("front", "invalid", "optional declaration is not reviewed")
                try:
                    app_root_fd = assets._native_asset_root("front", app_root=True)
                    expectation = assets._read_native_regular(app_root_fd, "js/runtime_history_expectation.js", "front",
                                                              max_bytes=2 * 1024 * 1024)
                except FileNotFoundError as exc:
                    raise assets.SourceError("front", "missing", "optional authority is unavailable") from exc
                except (OSError, NotImplementedError) as exc:
                    raise assets.SourceError("front", "invalid", "optional authority cannot be read") from exc
                fd, app_root_fd = app_root_fd, -1
                os.close(fd)
                if hashlib.sha256(expectation).hexdigest() != NATIVE_OPTIONAL_EXPECTATION_SHA256:
                    raise assets.SourceError("front", "invalid", "optional authority is not reviewed")
                try:
                    text = expectation.decode("utf-8", errors="strict")
                    reference_marker = "export const referenceExpectation = Object.freeze("
                    begin = "const lossless = new Map([\n"
                    end = "].map(row => [row.path, row]));"
                    if text.count(reference_marker) != 1 or text.count(begin) != 1 or text.count(end) != 1:
                        raise ValueError("invalid optional authority markers")
                    decoder = json.JSONDecoder(object_pairs_hook=_unique_json_object)
                    start = text.index(reference_marker) + len(reference_marker)
                    reference, after = decoder.raw_decode(text, start)
                    if (type(reference) is not dict or text[after:after + 2] != ");"
                            or reference.get("declarationSha256") != NATIVE_OPTIONAL_DECLARATION_SHA256):
                        raise ValueError("invalid optional declaration binding")
                    block = text.split(begin, 1)[1].split(end, 1)[0]
                    lines = block.splitlines()
                    if not lines or len(lines) > 4096:
                        raise ValueError("invalid optional authority size")
                    identities = set()
                    for line in lines:
                        prefix = "  Object.freeze("
                        if not line.startswith(prefix) or not line.endswith("),"):
                            raise ValueError("invalid optional authority row")
                        row = json.loads(line[len(prefix):-2], object_pairs_hook=_unique_json_object)
                        if (type(row) is not dict or set(row) != {"kind", "id", "version", "path", "sha256"}
                                or row["kind"] not in ("frame", "render")
                                or any(type(row[key]) is not str or not row[key] for key in ("id", "version", "path"))
                                or not row["path"].startswith("assets/lossless ")
                                or type(row["sha256"]) is not str or len(row["sha256"]) != 64
                                or any(ch not in "0123456789abcdef" for ch in row["sha256"])
                                or row["path"] in optional or (row["kind"], row["id"]) in identities):
                            raise ValueError("invalid optional authority identity")
                        optional[row["path"]] = row
                        identities.add((row["kind"], row["id"]))
                except (UnicodeError, ValueError, TypeError, KeyError) as exc:
                    raise assets.SourceError("front", "invalid", "optional authority is not valid") from exc
            entries = []
            for asset_id in source_ids:
                relative = assets.source_rel(asset_id)
                if relative is None:
                    raise assets.SourceError(asset_id, "missing", "source is not registered")
                variant = asset_mode if assets.is_paired(asset_id) else "shared"
                path = "assets/" + resolve_asset_path(relative, "lossless" if variant == "lossless" else "standard")
                kind = "frame" if asset_id.startswith("frame:") else "render"
                rows = [row for row in declaration["resources"] if type(row) is dict
                        and row.get("kind") == kind and row.get("id") == asset_id]
                if len(rows) != 1 or type(rows[0].get("version")) is not str or not rows[0]["version"]:
                    raise assets.SourceError(asset_id, "invalid", "source declaration does not match")
                files = rows[0].get("files")
                declared_path = "assets/" + relative if variant == "lossless" else path
                matches = [item for item in files if type(item) is dict and item.get("path") == declared_path] if type(files) is list else []
                if (len(matches) != 1 or set(matches[0]) != {"path", "sha256"}
                        or type(matches[0]["sha256"]) is not str or len(matches[0]["sha256"]) != 64
                        or any(ch not in "0123456789abcdef" for ch in matches[0]["sha256"])):
                    raise assets.SourceError(asset_id, "missing", "selected source is not declared")
                selected_digest = matches[0]["sha256"]
                if variant == "lossless":
                    master = optional.get(path)
                    if (master is None or master["kind"] != kind or master["id"] != asset_id
                            or master["version"] != rows[0]["version"] or master["path"] != path):
                        raise assets.SourceError(asset_id, "missing", "selected master is not authorized")
                    selected_digest = master["sha256"]
                shared_border = SHARED_BORDER_SOURCES.get(asset_id)
                if shared_border is not None:
                    _, digest, version = shared_border
                    if rows[0]["version"] != version or selected_digest != digest:
                        raise assets.SourceError(asset_id, "invalid", "shared border source identity does not match")
                protected = PROTECTED_LINK_SOURCES.get(asset_id)
                if protected is not None and (rows[0]["version"] != PROTECTED_LINK_VERSION
                                              or selected_digest != protected[1]):
                    raise assets.SourceError(asset_id, "invalid", "protected source identity does not match")
                protected_variant = PROTECTED_LINK_VARIANT_SOURCES.get(asset_id)
                if protected_variant is not None and (variant not in ("standard", "lossless")
                        or rows[0]["version"] != PROTECTED_LINK_VARIANT_VERSION
                        or selected_digest != protected_variant[1 if variant == "standard" else 2]):
                    raise assets.SourceError(asset_id, "invalid", "protected source identity does not match")
                entries.append(MappingProxyType({"assetId": asset_id, "variant": variant, "path": path,
                                                 "version": rows[0]["version"], "sha256": selected_digest}))
            if selected_value != [{key: entry[key] for key in ("assetId", "variant", "version", "sha256")}
                                  for entry in entries]:
                raise PdfRequestError("The checked selected sources changed.")
            title = snapshot.get("titlePlan")
            pattern_id = title.get("patternId") if type(title) is dict else None
            pattern_identity = None
            if pattern_id is not None:
                key = pattern_id.removeprefix("name-pattern:") if type(pattern_id) is str and pattern_id.startswith("name-pattern:") else None
                relative = assets.NAME_PATTERN_FILES.get(key)
                digest = assets._TITLE_PATTERN_HASHES.get(key)
                if relative is None or digest is None:
                    raise PdfRequestError("The checked title pattern is not valid.")
                pattern_identity = MappingProxyType({"kind": "render", "id": pattern_id,
                    "version": "p06-resources-cba2103cbf66", "path": "assets/" + relative, "sha256": digest})
            object.__setattr__(self, "_material", MappingProxyType({
                "job": job, "front": front, "operation": operation, "generation": generation,
                "copyIds": self._copies, "assetMode": asset_mode, "art": _checked_freeze(art_value),
                "imageEntries": tuple(entries), "originalEntries": tuple(original_rows),
                "patternIdentity": pattern_identity, "assert_current": self.assert_current,
                "image_for": self.image_for, "original_for": self.original_for,
            }))
            if on_material is not None:
                on_material(self._material)
            self.assert_current()
            for entry in entries:
                ident, variant = entry["assetId"], entry["variant"]
                data = assets._read_native_regular(root_fd, entry["path"].removeprefix("assets/"), ident,
                                                   max_bytes=MAX_SOURCE_BYTES)
                if not data or hashlib.sha256(data).hexdigest() != entry["sha256"]:
                    raise assets.SourceError(ident, "invalid", "selected source bytes do not match")
                if entry["path"].lower().endswith(".webp") and (len(data) < 12 or data[:4] != b"RIFF"
                        or data[8:12] != b"WEBP" or int.from_bytes(data[4:8], "little") + 8 > len(data)):
                    raise assets.SourceError(ident, "invalid", "selected source is not a whole WebP")
                try:
                    with Image.open(io.BytesIO(data)) as source:
                        if source.width <= 0 or source.height <= 0 or source.width * source.height > MAX_SOURCE_PIXELS:
                            raise assets.SourceError(ident, "invalid", "selected source exceeds its pixel budget")
                        source.load()
                        image = source.convert("RGBA")
                        self._scratch.append(image)
                    if ident.startswith("frame:"):
                        if not assets._visible_frame(image):
                            raise assets.SourceError(ident, "invalid", "selected frame is transparent")
                        prepared = prepare_source("frame", image, asset_id=ident)
                        if prepared is not image:
                            self._scratch.append(prepared)
                            image.close()
                            self._scratch[:] = [item for item in self._scratch if item is not image]
                            image = prepared
                    self._images[(ident, variant)] = image
                    self._scratch[:] = [item for item in self._scratch if item is not image]
                    self._image_fingerprints[(ident, variant)] = _pixel_fingerprint(image, self._scratch)
                    self._bytes[(ident, variant)] = data
                except assets.SourceError:
                    raise
                except Exception as exc:
                    raise assets.SourceError(ident, "decode", "selected source could not be decoded") from exc
                self.assert_current()
            effective = {ref["attachmentId"] for ref in (art_value["foreground"], art_value["background"]) if ref is not None}
            for ident, row in zip(refs, original_rows):
                data = accepted_original_bytes[ident]
                decoder = OriginalDecoderOwner()
                self._original_decoders[ident] = decoder
                self._original_bytes[ident] = data
                image = open_original(data, attachment_id=ident, mime=row["mime"],
                                      width_px=row["widthPx"], height_px=row["heightPx"], owner=decoder)
                self._original_images[ident] = image
                if ident not in effective:
                    if decoder.close() is not True:
                        raise PdfRequestError("The checked original cleanup is pending.")
                    del self._original_decoders[ident]
                    del self._original_images[ident]
                else:
                    self._original_fingerprints[ident] = _pixel_fingerprint(image, self._scratch)
                self.assert_current()
            self.assert_current()
            fd, root_fd = root_fd, -1
            os.close(fd)
            object.__setattr__(self, "_ready", True)
            self.assert_current()
        except BaseException as error:
            close_failure = None
            if app_root_fd >= 0:
                fd, app_root_fd = app_root_fd, -1
                try:
                    os.close(fd)
                except Exception as close_error:
                    close_failure = close_error
            if root_fd >= 0:
                fd, root_fd = root_fd, -1
                try:
                    os.close(fd)
                except Exception as close_error:
                    if close_failure is None:
                        close_failure = close_error
            try:
                self.revoke()
            except BaseException as cleanup:
                error.retry_cleanup = self.revoke
                raise error from cleanup
            if close_failure is not None:
                raise error from close_failure
            raise

    @property
    def material(self):
        self.assert_current()
        return self._material

    def assert_current(self):
        with self._lock:
            def locally_current():
                return (not self._revoked and not self._stale and self._material is not None
                        and self._front["copyIds"] is self._copies
                        and _checked_plain(self._front) == self._snapshot)

            try:
                if not locally_current():
                    raise assets.NativeFaceStaleError("front")
                accepted = self._is_current(self._operation, self._job, self._generation, self._front,
                                            self._copies, self._material)
                if accepted is not True or not locally_current():
                    raise assets.NativeFaceStaleError("front")
                return True
            except BaseException as error:
                object.__setattr__(self, "_stale", True)
                if isinstance(error, Exception) and not isinstance(error, assets.NativeFaceStaleError):
                    raise assets.NativeFaceStaleError("front") from error
                raise

    def image_for(self, asset_id, variant):
        with self._lock:
            self.assert_current()
            if not self._ready:
                raise assets.SourceError(asset_id, "load", "selected material is still being prepared")
            image = self._images.get((asset_id, variant))
            if image is None:
                raise assets.SourceError(asset_id, "missing", "selected image is unavailable")
            try:
                changed = _pixel_fingerprint(image, self._scratch) != self._image_fingerprints[(asset_id, variant)]
            except Exception as exc:
                self.assert_current()
                raise assets.SourceError(asset_id, "invalid", "selected image could not be inspected") from exc
            if changed:
                raise assets.SourceError(asset_id, "invalid", "selected image changed while borrowed")
            self.assert_current()
            return image

    def original_for(self, attachment_id):
        with self._lock:
            self.assert_current()
            if not self._ready:
                raise PdfRequestError("The checked original is still being prepared.")
            image = self._original_images.get(attachment_id)
            if image is None:
                raise PdfRequestError("The checked original is unavailable.")
            try:
                changed = _pixel_fingerprint(image, self._scratch) != self._original_fingerprints[attachment_id]
            except Exception as exc:
                self.assert_current()
                raise PdfRequestError("The checked original could not be inspected.") from exc
            if changed:
                raise PdfRequestError("The checked original changed while borrowed.")
            self.assert_current()
            return image

    def prepare_front(self):
        """Prepare the P05 consumer while this independently owned lease is current."""
        from .renderer import prepare_checked_front

        material = self.material
        if not self._ready:
            raise PdfRequestError("The checked material is still being prepared.")
        # The attempt must retain the returned child before another guard can
        # fail; cleanup then remains reachable through that attempt's slot.
        return prepare_checked_front(self._job, self._front, material, operation=self._operation,
                                     generation=self._generation, is_current=self._is_current)

    def revoke(self):
        with self._lock:
            object.__setattr__(self, "_revoked", True)
            if self._cleanup_ready() is not True:
                raise PdfRequestError("The checked original cleanup is pending.")
            self._bytes.clear()
            self._image_fingerprints.clear()
            failure = None
            for image in list(self._scratch):
                try:
                    image.close()
                    self._scratch[:] = [item for item in self._scratch if item is not image]
                except BaseException as error:
                    if failure is None:
                        failure = error
            for key, image in list(self._images.items()):
                try:
                    image.close()
                    del self._images[key]
                except BaseException as error:
                    if failure is None:
                        failure = error
            for ident, decoder in list(self._original_decoders.items()):
                try:
                    if decoder.close() is not True:
                        raise PdfRequestError("The checked original cleanup is pending.")
                    del self._original_decoders[ident]
                    self._original_images.pop(ident, None)
                    self._original_fingerprints.pop(ident, None)
                    self._original_bytes.pop(ident, None)
                except BaseException as error:
                    if failure is None:
                        failure = error
            for ident in list(self._original_bytes):
                if ident not in self._original_decoders:
                    self._original_bytes.pop(ident, None)
            if failure is not None:
                raise failure


def _native_verified_source_facts(front, material, source_results):
    """Map actually drawn native leases to path-free, ordered source facts.

    This may be used only after the P05 checked consumer has completed its
    transfer and returned its complete source receipt. Image identities come
    from that attempt's verified material; shared identities come from the
    exact policies enforced by the P05 face/title leases.
    """
    snapshot = _checked_plain(front)
    if type(material) is not MappingProxyType or material.get("front") is not front:
        raise PdfRequestError("The checked native artwork owner is not valid.")
    art = _checked_plain(material["art"])
    if (type(art) is not dict or art.get("tileId") != snapshot.get("tileId")
            or art.get("editGroupId") != snapshot.get("editGroupId") or not is_mode_values(art.get("values"))):
        raise PdfRequestError("The checked native artwork owner is not valid.")
    images = {entry["assetId"]: entry for entry in material["imageEntries"]}
    facts = {}

    def add(asset_id, role, kind, variant, version, digest):
        if (type(asset_id) is not str or not asset_id or type(version) is not str or not version
                or type(digest) is not str or len(digest) != 64
                or any(char not in "0123456789abcdef" for char in digest)):
            raise PdfRequestError("The checked native source identity is not valid.")
        variants = "paired" if assets.is_paired(asset_id) else "shared"
        if kind == "font":
            role, variants = "font", "shared"
        fact = MappingProxyType({"kind": kind, "assetId": asset_id, "variant": variant,
                                 "version": version, "sha256": digest, "role": role, "variants": variants})
        if asset_id in facts:
            previous = facts[asset_id]
            if any(previous[key] != fact[key] for key in ("kind", "variant", "version", "sha256", "variants")):
                raise PdfRequestError("The checked native source identities conflict.")
        else:
            facts[asset_id] = fact

    for asset_id, role in composition_source_entries(snapshot["model"], snapshot["watermark"],
                                                      art["values"]["frameOpacity"],
                                                      art["values"].get("frameRegionOpacity"), art["values"].get("backgroundFrame")):
        entry = images.get(asset_id)
        if entry is None:
            raise PdfRequestError("A checked native image identity is unavailable.")
        add(asset_id, role, "frame" if asset_id.startswith("frame:") else "render", entry["variant"],
            entry["version"], entry["sha256"])
    title = snapshot["titlePlan"]
    if title is not None:
        pattern_id = title["patternId"]
        if pattern_id is not None:
            pattern = material["patternIdentity"]
            if type(pattern) is not MappingProxyType or pattern.get("id") != pattern_id:
                raise PdfRequestError("The checked native pattern identity is unavailable.")
            add(pattern_id, "name-pattern", "render", "shared", pattern["version"], pattern["sha256"])
        if title["recipeProvider"] is not None:
            asset_id, version, _, digest = assets._TITLE_RECIPE
            add(asset_id, "name-recipes", "render", "shared", version, digest)
        for font_id in title["fontIds"]:
            identity = (dict(zip(("fontId", "version", "path", "sha256"), assets._TITLE_ARIAL))
                        if font_id == assets._TITLE_ARIAL[0] else assets.ordinary_face_policy.identity(font_id))
            if identity is None or identity["fontId"] != font_id:
                raise PdfRequestError("The checked native face identity is unavailable.")
            add(font_id, "font", "font", "shared", identity["version"], identity["sha256"])
    for source in snapshot["ordinary"]["sourceEntries"]:
        font_id = source["assetId"]
        identity = assets.ordinary_face_policy.identity(font_id)
        if identity is None or source["identity"] != identity:
            raise PdfRequestError("The checked native face identity is unavailable.")
        add(font_id, "font", "font", "shared", identity["version"], identity["sha256"])

    drawn = {}
    for row in source_results:
        if (type(row) is not MappingProxyType or set(row) != {"assetId", "drawn", "failures"}
                or row["failures"] != () or row["assetId"] in drawn):
            raise PdfRequestError("The checked native source receipt is not valid.")
        drawn[row["assetId"]] = row["drawn"]
    if set(drawn) != set(facts) or any(drawn[key] != fact["variant"] for key, fact in facts.items()):
        raise PdfRequestError("The checked native source receipt is incomplete.")
    return tuple(facts.values())


class NativeCheckedAttempt:
    """Inactive in-process attempt owner for a *trusted* accepted-click adapter.

    The caller must already own the accepted click and cancellation lifetime.
    Neither callback, a JSON value nor this constructor authenticates an HTTP
    request. No legacy or versioned route invokes this class.
    """

    def __init__(self, job: Job, fronts: tuple, runs: tuple, *, generation: int,
                 owner_current, material_current):
        if (type(job) is not Job or type(job.job_id) is not str or not _JOB_ID.fullmatch(job.job_id)
                or type(job.attempt) is not int or job.attempt < 0 or job.policy != "requested" or job.approved
                or type(generation) is not int or generation < 0 or type(fronts) is not tuple or not fronts
                or type(runs) is not tuple or not runs or not callable(owner_current) or not callable(material_current)):
            raise PdfRequestError("The checked PDF attempt is not valid.")
        front_snapshots = tuple(_checked_plain(front) for front in fronts)
        run_snapshots = tuple(_checked_plain(run) for run in runs)
        by_tile = {}
        for front, value in zip(fronts, front_snapshots):
            if (type(front) is not MappingProxyType
                    or set(value) != {"tileId", "editGroupId", "copyIds", "model", "watermark",
                                      "editionPlan", "titlePlan", "drawPlan", "ordinary"}
                    or type(value["tileId"]) is not str or not value["tileId"]
                    or type(value["editGroupId"]) is not str or not value["editGroupId"]
                    or type(front["copyIds"]) is not tuple or not _copy_id_list(value["copyIds"])
                    or not value["copyIds"] or value["tileId"] in by_tile):
                raise PdfRequestError("The checked PDF fronts are not valid.")
            by_tile[value["tileId"]] = front
        observed, order, by_front = set(), [], {tile: [] for tile in by_tile}
        for index, (run, value) in enumerate(zip(runs, run_snapshots)):
            if (type(run) is not MappingProxyType
                    or set(value) != {"tileId", "section", "copyIds", "index", "editGroupId", "model"}
                    or type(value["index"]) is not int or value["index"] != index
                    or value["section"] not in ("main", "extra", "side")
                    or type(run["copyIds"]) is not tuple or not _copy_id_list(value["copyIds"])
                    or not value["copyIds"] or value["tileId"] not in by_tile):
                raise PdfRequestError("The checked PDF runs are not valid.")
            front = by_tile[value["tileId"]]
            if (run["model"] is not front["model"] or value["editGroupId"] != front["editGroupId"]
                    or observed.intersection(value["copyIds"])):
                raise PdfRequestError("The checked PDF copies are not valid.")
            if value["tileId"] not in order:
                order.append(value["tileId"])
            observed.update(value["copyIds"])
            by_front[value["tileId"]].extend(value["copyIds"])
        if (order != list(by_tile) or any(tuple(by_front[tile]) != front["copyIds"]
                                          for tile, front in by_tile.items())):
            raise PdfRequestError("The checked PDF copies are not complete.")
        self._lock = threading.RLock()
        self._job, self._generation, self._operation = job, generation, object()
        self._job_id, self._attempt = job.job_id, job.attempt
        self._fronts, self._runs = fronts, runs
        self._front_copies = tuple(front["copyIds"] for front in fronts)
        self._front_models = tuple(front["model"] for front in fronts)
        self._run_copies = tuple(run["copyIds"] for run in runs)
        self._run_models = tuple(run["model"] for run in runs)
        self._front_snapshots, self._run_snapshots = front_snapshots, run_snapshots
        self._owner_current, self._material_current = owner_current, material_current
        self._closed, self._stale, self._sealed = False, False, False
        self._transition = False
        self._callback_depth = 0
        self._orphan_retries = []
        self._slots = {tile: {"front": front, "material": None, "pending": False, "lease": None,
                              "child": None, "target": None, "encoded": None, "receipt": None,
                              "facts": None, "retry": None} for tile, front in by_tile.items()}
        self.assert_current()

    def _local_current(self):
        return (not self._closed and not self._stale and self._job.job_id == self._job_id
                and self._job.attempt == self._attempt and self._job.policy == "requested" and not self._job.approved
                and all(front["copyIds"] is copies and front["model"] is model
                        for front, copies, model in zip(self._fronts, self._front_copies, self._front_models))
                and all(run["copyIds"] is copies and run["model"] is model
                        for run, copies, model in zip(self._runs, self._run_copies, self._run_models))
                and tuple(_checked_plain(front) for front in self._fronts) == self._front_snapshots
                and tuple(_checked_plain(run) for run in self._runs) == self._run_snapshots)

    def assert_current(self):
        with self._lock:
            try:
                if not self._local_current():
                    raise assets.NativeFaceStaleError("attempt")
                if self._callback_depth:
                    raise assets.NativeFaceStaleError("attempt")
                self._callback_depth += 1
                try:
                    accepted = self._owner_current(self._operation, self._job, self._generation,
                                                   self._fronts, self._runs)
                finally:
                    self._callback_depth -= 1
                if accepted is not True or not self._local_current():
                    raise assets.NativeFaceStaleError("attempt")
                return True
            except BaseException as error:
                self._stale = True
                if isinstance(error, Exception) and not isinstance(error, assets.NativeFaceStaleError):
                    raise assets.NativeFaceStaleError("attempt") from error
                raise

    def _fail(self, error, slot=None):
        self._stale = True
        retry = getattr(error, "retry_cleanup", None)
        if callable(retry):
            if slot is not None and slot["retry"] is None:
                slot["retry"] = retry
            elif slot is not None and slot["retry"] is retry:
                pass
            elif not any(existing is retry for existing in self._orphan_retries):
                self._orphan_retries.append(retry)
        # The failing transition is still active. The enclosing operation
        # retains this attempt and retries only after its worker has settled.
        error.retry_cleanup = self.close
        raise error

    def prepare_front(self, front, *, asset_mode, selected, art, originals):
        """Prepare one exact accepted front; no output escapes until seal()."""
        with self._lock:
            if self._transition or self._callback_depth:
                raise PdfRequestError("A checked PDF transition is already in progress.")
            self._transition = True
            slot = None
            try:
                self.assert_current()
                if self._sealed or type(front) is not MappingProxyType:
                    raise PdfRequestError("The checked front is not available.")
                slot = self._slots.get(front.get("tileId"))
                if slot is None or slot["front"] is not front or slot["pending"] or slot["lease"] is not None:
                    raise PdfRequestError("The checked front is not available.")
                if type(originals) is not MappingProxyType:
                    raise PdfRequestError("The checked originals are not valid.")
                selected_copy = _checked_freeze(_checked_plain(selected))
                art_copy = _checked_freeze(_checked_plain(art))
                copied = {}
                for ident, value in originals.items():
                    if (type(ident) is not str or type(value) is not tuple or len(value) != 2
                            or type(value[1]) is not bytes):
                        raise PdfRequestError("The checked originals are not valid.")
                    copied[ident] = (_checked_freeze(_checked_plain(value[0])), value[1])
                originals_copy = MappingProxyType(copied)
                copies = front["copyIds"]

                def inputs_current():
                    self.assert_current()
                    try:
                        if self._callback_depth:
                            raise assets.NativeFaceStaleError("attempt")
                        self._callback_depth += 1
                        try:
                            valid = self._material_current(self._operation, self._job, self._generation, front,
                                                           copies, asset_mode, selected_copy, art_copy, originals_copy)
                        finally:
                            self._callback_depth -= 1
                    except BaseException:
                        self._stale = True
                        raise
                    if valid is not True:
                        self._stale = True
                        raise assets.NativeFaceStaleError("front")
                    self.assert_current()
                    return True

                def bind_material(material):
                    inputs_current()
                    if not slot["pending"] or slot["material"] is not None or type(material) is not MappingProxyType:
                        raise PdfRequestError("The checked material binding is not valid.")
                    slot["material"] = material
                    inputs_current()

                def material_owner(operation, job, generation, actual_front, actual_copies, material):
                    if (operation is not self._operation or job is not self._job or generation != self._generation
                            or actual_front is not front or actual_copies is not copies
                            or material is not slot["material"]):
                        return False
                    return inputs_current()

                slot["pending"] = True
                inputs_current()
                lease = NativeFrontMaterialLease(self._job, front, operation=self._operation,
                    generation=self._generation, is_current=material_owner, asset_mode=asset_mode,
                    selected=selected_copy, art=art_copy, originals=originals_copy,
                    cleanup_ready=lambda: not self._transition, on_material=bind_material)
                slot["lease"] = lease
                slot["pending"] = False
                if lease.material is not slot["material"]:
                    raise PdfRequestError("The checked material binding changed.")
                child = lease.prepare_front()
                slot["child"] = child
                lease.assert_current()
                self.assert_current()
            except BaseException as error:
                self._fail(error, slot)
            finally:
                self._transition = False

    def encode_front(self, front):
        """Paint and encode a private PNG while its exact target is current."""
        with self._lock:
            if self._transition or self._callback_depth:
                raise PdfRequestError("A checked PDF transition is already in progress.")
            self._transition = True
            slot = None
            try:
                self.assert_current()
                slot = self._slots.get(front.get("tileId")) if type(front) is MappingProxyType else None
                if (self._sealed or slot is None or slot["front"] is not front or slot["child"] is None
                        or slot["target"] is not None or slot["encoded"] is not None):
                    raise PdfRequestError("The checked front is not ready to encode.")
                copies, material, child = front["copyIds"], slot["material"], slot["child"]
                target = Image.new("RGBA", (CARD_WIDTH, CARD_HEIGHT))
                slot["target"] = target

                def target_current(operation, job, generation, at_front, at_copies, at_material, canvas):
                    self.assert_current()
                    return (operation is self._operation and job is self._job and generation == self._generation
                            and at_front is front and at_copies is copies and at_material is material
                            and canvas is target and slot["target"] is target and slot["child"] is child)

                child["paint_to"](target, copies, target_current)
                child["assert_current"]()
                results = child["source_results"]()
                if type(results) is not tuple or not results:
                    raise PdfRequestError("The checked front source results are incomplete.")
                with io.BytesIO() as output:
                    target.save(output, format="PNG")
                    encoded = output.getvalue()
                child["assert_current"]()
                if not encoded or len(encoded) > MAX_SOURCE_BYTES or child["source_results"]() != results:
                    raise PdfRequestError("The checked front encoding is not valid.")
                facts = _native_verified_source_facts(front, material, results)
                child["assert_current"]()
                self.assert_current()
                slot["encoded"] = encoded
                slot["facts"] = facts
                slot["receipt"] = MappingProxyType({"tileId": front["tileId"], "editGroupId": front["editGroupId"],
                    "copyIds": copies, "fits": child["fits"], "sourceResults": results})
            except BaseException as error:
                self._fail(error, slot)
            finally:
                self._transition = False

    def seal(self):
        """Expose all encoded fronts together to the still-current trusted owner."""
        with self._lock:
            if self._transition or self._callback_depth:
                raise PdfRequestError("A checked PDF transition is already in progress.")
            self._transition = True
            try:
                self.assert_current()
                if self._sealed or any(slot["encoded"] is None for slot in self._slots.values()):
                    raise PdfRequestError("The checked PDF attempt is incomplete.")
                for slot in self._slots.values():
                    slot["child"]["assert_current"]()
                    if slot["child"]["source_results"]() != slot["receipt"]["sourceResults"]:
                        raise PdfRequestError("The checked front source results changed.")
                self.assert_current()
                self._sealed = True
                self.assert_sealed()
                return MappingProxyType({"job": self._job, "operation": self._operation,
                    "generation": self._generation, "runs": self._runs,
                    "fronts": tuple(MappingProxyType({"receipt": slot["receipt"], "png": slot["encoded"],
                                                       "facts": slot["facts"]})
                                    for slot in self._slots.values()), "assert_current": self.assert_sealed})
            except BaseException as error:
                self._fail(error)
            finally:
                self._transition = False

    def assert_sealed(self):
        """Guard every child, target and receipt until the trusted owner finishes."""
        with self._lock:
            try:
                self.assert_current()
                if not self._sealed:
                    raise assets.NativeFaceStaleError("attempt")
                for slot in self._slots.values():
                    if (slot["child"] is None or slot["lease"] is None or slot["target"] is None
                            or slot["encoded"] is None or slot["receipt"] is None or slot["facts"] is None):
                        raise assets.NativeFaceStaleError("attempt")
                    slot["child"]["assert_current"]()
                    if slot["child"]["source_results"]() != slot["receipt"]["sourceResults"]:
                        raise assets.NativeFaceStaleError("attempt")
                self.assert_current()
                return True
            except BaseException as error:
                self._stale = True
                if isinstance(error, Exception) and not isinstance(error, assets.NativeFaceStaleError):
                    raise assets.NativeFaceStaleError("attempt") from error
                raise

    def close(self):
        """Release children before borrowed material, retaining failed cleanup for retry."""
        with self._lock:
            if self._transition:
                raise PdfRequestError("The checked PDF cleanup is pending.")
            self._closed = True
            failure = None
            for retry in list(self._orphan_retries):
                try:
                    if retry() is False:
                        raise PdfRequestError("The checked PDF cleanup is pending.")
                    self._orphan_retries[:] = [item for item in self._orphan_retries if item is not retry]
                except BaseException as error:
                    if failure is None:
                        failure = error
            if failure is not None:
                raise failure
            for slot in self._slots.values():
                slot["encoded"], slot["receipt"], slot["facts"] = None, None, None
                if slot["retry"] is not None:
                    try:
                        retry = slot["retry"]
                        if retry() is False:
                            raise PdfRequestError("The checked PDF cleanup is pending.")
                        slot["retry"] = None
                        if slot["child"] is not None and slot["child"]["release"] is retry:
                            slot["child"] = None
                    except BaseException as error:
                        if failure is None:
                            failure = error
                        continue
                if slot["child"] is not None:
                    try:
                        if slot["child"]["release"]() is False:
                            raise PdfRequestError("The checked PDF cleanup is pending.")
                        slot["child"] = None
                    except BaseException as error:
                        if failure is None:
                            failure = error
                        continue
                if slot["lease"] is not None:
                    try:
                        slot["lease"].revoke()
                        slot["lease"] = None
                    except BaseException as error:
                        if failure is None:
                            failure = error
                if slot["target"] is not None:
                    try:
                        slot["target"].close()
                        slot["target"] = None
                    except BaseException as error:
                        if failure is None:
                            failure = error
                if slot["lease"] is None and slot["target"] is None:
                    slot["material"] = None
            if failure is not None:
                raise failure


class NativeServerOperations:
    """Server-local operation factory; no HTTP authentication or route is implied."""

    def __init__(self):
        self._lock = threading.Lock()
        self._next_generation = 0

    def begin(self, job, fronts, runs, *, accepted_current, material_current, output_current):
        """Admit only from a trusted adapter which owns all three predicates."""
        if not all(callable(callback) for callback in (accepted_current, material_current, output_current)):
            raise PdfRequestError("The checked server owner is not valid.")
        with self._lock:
            generation = self._next_generation
            self._next_generation += 1
        return NativeServerOperation(job, fronts, runs, generation=generation,
            accepted_current=accepted_current, material_current=material_current, output_current=output_current)


class NativeServerOperation:
    """One server-owned cancellation and encoding lifetime, never a client credential.

    All predicates must be supplied by an already trusted admission adapter.
    Cancellation invalidates immediately. close() retires borrowed material only
    after the active worker has returned; False means the caller must retry it.
    """

    def __init__(self, job, fronts, runs, *, generation, accepted_current, material_current, output_current):
        self._lock = threading.RLock()
        self._active = True
        self._busy = False
        self._closing = False
        self._closed = False
        self._admitting = True
        self._bound_operation = None
        self._operation_id = secrets.token_urlsafe(24)
        self._generation = generation
        self._job, self._fronts, self._runs = job, fronts, runs
        self._accepted_current, self._material_current = accepted_current, material_current
        self._output_current = output_current
        self._wire_guard = None
        self._attempt = None
        self._streams = []
        self._images = []
        self._decoders = []
        self._back_owner = None
        self._pdf_started = False
        self._work_started = False
        self._ready_result = None
        self._delivery_claimed = False
        attempt = NativeCheckedAttempt(job, fronts, runs, generation=generation,
                                       owner_current=self._owner_guard, material_current=self._material_guard)
        with self._lock:
            self._attempt = attempt
            self._admitting = False
            active = self._active and self._bound_operation is not None
        if not active:
            attempt.close()
            raise assets.NativeFaceStaleError("attempt")

    def _local_current(self, operation, job, generation, fronts, runs, *, bind=False):
        with self._lock:
            if (not self._active or self._closed or job is not self._job or generation != self._generation
                    or fronts is not self._fronts or runs is not self._runs or operation is None):
                return False
            if self._bound_operation is None and bind and self._admitting:
                self._bound_operation = operation
            return operation is self._bound_operation

    def _owner_guard(self, operation, job, generation, fronts, runs):
        if not self._local_current(operation, job, generation, fronts, runs, bind=True):
            return False
        try:
            accepted = self._accepted_current(job, fronts, runs)
            with self._lock:
                wire_guard = self._wire_guard
            if accepted is True and wire_guard is not None:
                accepted = wire_guard()
        except BaseException:
            self.cancel()
            raise
        if accepted is not True or not self._local_current(operation, job, generation, fronts, runs):
            self.cancel()
            return False
        return True

    def _material_guard(self, operation, job, generation, front, copies, asset_mode, selected, art, originals):
        if not self._local_current(operation, job, generation, self._fronts, self._runs):
            return False
        try:
            accepted = self._material_current(job, front, copies, asset_mode, selected, art, originals)
        except BaseException:
            self.cancel()
            raise
        if accepted is not True or not self._local_current(operation, job, generation, self._fronts, self._runs):
            self.cancel()
            return False
        return True

    def cancel(self):
        """Latch cancellation without closing any image borrowed by a worker."""
        with self._lock:
            self._active = False

    def admission_identity(self):
        """Return this still-current server operation's opaque receipt identity."""
        with self._lock:
            if not self._active or self._closed or self._bound_operation is None:
                raise assets.NativeFaceStaleError("attempt")
            return self._operation_id, self._generation

    def bind_wire_guard(self, guard):
        """Install the trusted accepted-wire lifetime before native work starts."""
        with self._lock:
            if (not callable(guard) or not self._active or self._closed or self._busy
                    or self._wire_guard is not None or self._work_started):
                raise PdfRequestError("The checked native wire owner is not available.")
            self._wire_guard = guard

    def _run(self, action, *, stage_delivery=False, claim_delivery=False):
        with self._lock:
            if (not self._active or self._closed or self._busy or self._closing or self._attempt is None
                    or self._delivery_claimed):
                raise assets.NativeFaceStaleError("attempt")
            self._busy = True
            self._work_started = True
        try:
            result = action()
        except BaseException:
            with self._lock:
                self._active = False
                self._busy = False
            raise
        with self._lock:
            self._busy = False
            if not self._active or self._closed:
                self._active = False
                raise assets.NativeFaceStaleError("attempt")
            if stage_delivery:
                if self._ready_result is not None:
                    self._active = False
                    raise PdfRequestError("The checked PDF delivery is already staged.")
                self._ready_result = result
                return None
            if claim_delivery:
                if result is not self._ready_result:
                    self._active = False
                    raise PdfRequestError("The checked PDF delivery changed.")
                self._delivery_claimed = True
                self._ready_result = None
            return result

    def prepare_front(self, front, *, asset_mode, selected, art, originals):
        return self._run(lambda: self._attempt.prepare_front(front, asset_mode=asset_mode,
                         selected=selected, art=art, originals=originals))

    def encode_front(self, front):
        return self._run(lambda: self._attempt.encode_front(front))

    def encode_pdf(self, options, back_owner=None):
        """Encode an accepted print job with an optional retained custom back.

        This internal result must remain guarded through a future actual delivery.
        It is not an endpoint and does not establish browser authority.
        """
        def encode():
            if self._pdf_started or type(options) is not MappingProxyType:
                raise PdfRequestError("The checked PDF options are not valid.")
            values = _checked_plain(options)
            keys = {"format", "scale", "gap", "safetyMargin", "registrationMarks", "cropMarks",
                    "bleed", "cutBorder", "backMode"}
            if values.get("backMode") == "custom":
                keys.add("backAttachmentId")
            if (set(values) != keys or type(values["format"]) is not str or values["format"] not in PAPER_SIZES_MM
                    or type(values["scale"]) not in (int, float) or not 70 <= values["scale"] <= 130
                    or values["scale"] % 1 != 0
                    or type(values["gap"]) not in (int, float) or not 0 <= values["gap"] <= 10
                    or (values["gap"] * 2) % 1 != 0
                    or type(values["safetyMargin"]) is not bool
                    or type(values["registrationMarks"]) is not bool or type(values["cropMarks"]) is not bool
                    or type(values["bleed"]) is not bool or type(values["cutBorder"]) not in (int, float)
                    or values["cutBorder"] not in (0, 0.5, 1)
                    or (values["registrationMarks"] and values["cropMarks"])
                    or values["backMode"] not in ("none", "custom")):
                raise PdfRequestError("These checked PDF print options are not supported.")
            if values["backMode"] == "none":
                if back_owner is not None:
                    raise PdfRequestError("The checked PDF back owner is not valid.")
            elif (type(back_owner) is not tuple or len(back_owner) != 2
                    or type(back_owner[0]) is not MappingProxyType or type(back_owner[1]) is not bytes
                    or set(back_owner[0]) != {"id", "mime", "byteLength", "widthPx", "heightPx"}
                    or back_owner[0]["id"] != values["backAttachmentId"]
                    or type(back_owner[0]["byteLength"]) is not int
                    or back_owner[0]["byteLength"] != len(back_owner[1])):
                raise PdfRequestError("The checked PDF back owner is not valid.")
            self._back_owner = back_owner
            accepted_options = _checked_freeze(values)
            bundle = self._attempt.seal()
            assert_sealed = bundle["assert_current"]
            self._pdf_started = True

            def output_guard():
                try:
                    assert_sealed()
                    accepted = self._output_current(self._job, self._fronts, self._runs,
                                                    accepted_options, self._back_owner)
                    if accepted is not True:
                        raise assets.NativeFaceStaleError("attempt")
                    assert_sealed()
                except BaseException:
                    self.cancel()
                    raise
                return True

            output_guard()
            page_w, page_h = PAPER_SIZES_MM[values["format"]]
            cols, rows, card_w, card_h, start_x, start_top = compute_layout(
                page_w, page_h, values["scale"] / 100, values["gap"], values["safetyMargin"],
                values["registrationMarks"])
            margin = max(SAFETY_MARGIN_MM if values["safetyMargin"] else 0,
                         REGISTRATION_MARGIN_MM if values["registrationMarks"] else 0)
            if (start_x < margin or start_top < margin or start_x + cols * card_w + (cols - 1) * values["gap"] > page_w - margin
                    or start_top + rows * card_h + (rows - 1) * values["gap"] > page_h - margin):
                raise PdfRequestError("The checked PDF layout does not fit the page.")
            out = io.BytesIO()
            self._streams.append(out)
            writer = rl_canvas.Canvas(out, pagesize=(page_w * mm, page_h * mm), pageCompression=1)
            readers = {}
            receipts = {}
            bleed_mm = BLEED_MM if values["bleed"] else 0.0
            bleed_px = round((bleed_mm / card_w) * CARD_WIDTH) if bleed_mm else 0
            border_px = round((values["cutBorder"] / card_w) * CARD_WIDTH)
            mark_len = 3.0 if bleed_mm else 2.5
            sources = [(front["receipt"]["tileId"], front["png"], front["receipt"])
                       for front in bundle["fronts"]]
            back_metadata = None
            if back_owner is not None:
                metadata, original_bytes = back_owner
                output_guard()
                decoder = OriginalDecoderOwner()
                self._decoders.append(decoder)
                original = open_original(original_bytes, attachment_id=metadata["id"], mime=metadata["mime"],
                                         width_px=metadata["widthPx"], height_px=metadata["heightPx"], owner=decoder)
                output_guard()
                rgb = original.convert("RGB")
                self._images.append(rgb)
                resized = rgb.resize((CARD_WIDTH, CARD_HEIGHT), Image.Resampling.LANCZOS)
                self._images.append(resized)
                output_guard()
                back_stream = io.BytesIO()
                self._streams.append(back_stream)
                resized.save(back_stream, format="PNG")
                back_stream.seek(0)
                for owned_image in reversed(tuple(self._images)):
                    owned_image.close()
                    self._images[:] = [item for item in self._images if item is not owned_image]
                output_guard()
                back_metadata = _checked_plain(metadata)
                sources.append((None, back_stream, None))
            for tile_id, source, receipt in sources:
                if type(source) is bytes:
                    stream = io.BytesIO(source)
                    self._streams.append(stream)
                else:
                    stream = source
                if bleed_px or border_px:
                    output_guard()
                    image = Image.open(stream)
                    self._images.append(image)
                    if image.format != "PNG" or image.size != (CARD_WIDTH, CARD_HEIGHT):
                        raise PdfRequestError("The checked PDF front is not valid.")
                    image.load()
                    bordered = image
                    if border_px:
                        bordered = image.copy()
                        self._images.append(bordered)
                        ImageDraw.Draw(bordered).rectangle((0, 0, bordered.width - 1, bordered.height - 1),
                                                           outline=CUT_BORDER_COLOR, width=border_px)
                    output_guard()
                    extended = bordered
                    if bleed_px:
                        source = bordered.convert("RGB")
                        self._images.append(source)
                        width, height = source.size
                        extended = Image.new("RGB", (width + 2 * bleed_px, height + 2 * bleed_px), (0, 0, 0))
                        self._images.append(extended)
                        inset = 4
                        pad = bleed_px + inset
                        span_w, span_h = width - 2 * inset, height - 2 * inset
                        pieces = (
                            ((inset, inset, inset + 1, inset + 1), (pad, pad), (0, 0)),
                            ((width - 1 - inset, inset, width - inset, inset + 1), (pad, pad),
                             (bleed_px + width - inset, 0)),
                            ((inset, height - 1 - inset, inset + 1, height - inset), (pad, pad),
                             (0, bleed_px + height - inset)),
                            ((width - 1 - inset, height - 1 - inset, width - inset, height - inset), (pad, pad),
                             (bleed_px + width - inset, bleed_px + height - inset)),
                            ((inset, inset, width - inset, inset + 1), (span_w, pad), (pad, 0)),
                            ((inset, height - 1 - inset, width - inset, height - inset), (span_w, pad),
                             (pad, bleed_px + height - inset)),
                            ((inset, inset, inset + 1, height - inset), (pad, span_h), (0, pad)),
                            ((width - 1 - inset, inset, width - inset, height - inset), (pad, span_h),
                             (bleed_px + width - inset, pad)),
                        )
                        for box, size, position in pieces:
                            output_guard()
                            piece = source.crop(box)
                            self._images.append(piece)
                            scaled = piece.resize(size)
                            self._images.append(scaled)
                            extended.paste(scaled, position)
                        extended.paste(source, (bleed_px, bleed_px))
                    output_guard()
                    stream = io.BytesIO()
                    self._streams.append(stream)
                    extended.save(stream, format="PNG")
                    stream.seek(0)
                    for owned_image in reversed(tuple(self._images)):
                        owned_image.close()
                        self._images[:] = [item for item in self._images if item is not owned_image]
                    output_guard()
                readers[tile_id] = ImageReader(stream)
                if receipt is not None:
                    receipts[tile_id] = receipt
                output_guard()
            ordered = [(run["tileId"], copy_id) for run in bundle["runs"] for copy_id in run["copyIds"]]
            per_page = cols * rows
            pages = []
            back_copies = []
            for page_start in range(0, len(ordered), per_page):
                output_guard()
                if page_start:
                    writer.showPage()
                if values["registrationMarks"]:
                    writer.setFillColorRGB(0, 0, 0)
                    for x_mark, top_mark, w_mark, h_mark in _registration_mark_rects(page_w, page_h):
                        writer.rect(x_mark * mm, (page_h - top_mark - h_mark) * mm,
                                    w_mark * mm, h_mark * mm, stroke=0, fill=1)
                chunk = ordered[page_start:page_start + per_page]
                front_slots = []
                for index, (tile, copy_id) in enumerate(chunk):
                    output_guard()
                    col, row = index % cols, index // cols
                    x = start_x + col * (card_w + values["gap"])
                    bottom = page_h - start_top - row * (card_h + values["gap"]) - card_h
                    if tile not in readers or copy_id not in receipts[tile]["copyIds"]:
                        raise PdfRequestError("The checked PDF copies changed.")
                    writer.drawImage(readers[tile], (x - bleed_mm) * mm, (bottom - bleed_mm) * mm,
                                     width=(card_w + 2 * bleed_mm) * mm, height=(card_h + 2 * bleed_mm) * mm,
                                     preserveAspectRatio=False, mask="auto")
                    if values["cropMarks"]:
                        _draw_crop_marks(writer, x, bottom, card_w, card_h, mark_len)
                    output_guard()
                    front_slots.append({"copyId": copy_id, "row": row, "col": col})
                pages.append({"side": "front", "slots": front_slots})
                if back_owner is not None:
                    output_guard()
                    writer.showPage()
                    back_slots = []
                    for index, (_tile, copy_id) in enumerate(chunk):
                        output_guard()
                        col, row = cols - 1 - (index % cols), index // cols
                        x = start_x + col * (card_w + values["gap"])
                        bottom = page_h - start_top - row * (card_h + values["gap"]) - card_h
                        writer.drawImage(readers[None], (x - bleed_mm) * mm, (bottom - bleed_mm) * mm,
                                         width=(card_w + 2 * bleed_mm) * mm, height=(card_h + 2 * bleed_mm) * mm,
                                         preserveAspectRatio=False, mask="auto")
                        if values["cropMarks"]:
                            _draw_crop_marks(writer, x, bottom, card_w, card_h, mark_len)
                        output_guard()
                        back_slots.append({"copyId": copy_id, "row": row, "col": col})
                        back_copies.append(copy_id)
                    pages.append({"side": "back", "slots": back_slots})
            writer.save()
            output_guard()
            data = out.getvalue()
            if not data or len(data) > 128 * 1024 * 1024:
                raise PdfRequestError("The checked PDF encoding is not valid.")
            output_guard()
            result = {"job": self._job, "generation": self._generation,
                "operationId": self._operation_id,
                "operation": self._bound_operation, "options": accepted_options, "runs": bundle["runs"],
                "fronts": tuple(front["receipt"] for front in bundle["fronts"]),
                "verifiedFacts": tuple(MappingProxyType({"tileId": front["receipt"]["tileId"],
                                                            "facts": front["facts"]}) for front in bundle["fronts"]),
                "pdf": data,
                "assert_current": output_guard}
            if back_metadata is not None:
                result["layout"] = _checked_freeze({"cols": cols, "rows": rows, "pages": pages})
                result["back"] = _checked_freeze({"attachmentId": back_metadata["id"],
                    "mime": back_metadata["mime"], "byteLength": back_metadata["byteLength"],
                    "widthPx": back_metadata["widthPx"], "heightPx": back_metadata["heightPx"],
                    "copyIds": back_copies})
            return MappingProxyType(result)

        return self._run(encode, stage_delivery=True)

    def claim_delivery(self):
        """Claim staged bytes once after currentness, atomically against cancellation.

        This is an internal handoff, not an HTTP commit. A real transport must
        still serialize publication and cancellation and honor the live guard.
        """
        def claim():
            with self._lock:
                result = self._ready_result
            if type(result) is not MappingProxyType or result.get("job") is not self._job:
                raise PdfRequestError("The checked PDF delivery is not ready.")
            result["assert_current"]()
            return result

        return self._run(claim, claim_delivery=True)

    def close(self):
        """Cancel and retire after the worker ends; retry False or raised cleanup."""
        with self._lock:
            self._active = False
            if self._closed:
                return True
            if self._busy or self._closing:
                return False
            self._closing = True
            self._ready_result = None
        failure = None
        try:
            if self._attempt is not None:
                try:
                    self._attempt.close()
                except BaseException as error:
                    failure = error
            for image in list(self._images):
                try:
                    image.close()
                    self._images[:] = [item for item in self._images if item is not image]
                except BaseException as error:
                    if failure is None:
                        failure = error
            for stream in list(self._streams):
                try:
                    stream.close()
                    self._streams[:] = [item for item in self._streams if item is not stream]
                except BaseException as error:
                    if failure is None:
                        failure = error
            for decoder in list(self._decoders):
                try:
                    if decoder.close() is not True:
                        raise PdfRequestError("The checked original cleanup is pending.")
                    self._decoders[:] = [item for item in self._decoders if item is not decoder]
                except BaseException as error:
                    if failure is None:
                        failure = error
            if failure is not None:
                raise failure
            with self._lock:
                self._closed = True
                self._wire_guard = None
                self._back_owner = None
            return True
        finally:
            with self._lock:
                self._closing = False


def _deck_copies(items: list, job: Job | None) -> tuple[list[int], list[list[str]]]:
    """How many copies each deck entry prints, and with a job their IDs: its copyIds, as many as its
    qty and no ID twice. Without a job nothing names copies."""
    if job is None:
        return [max(1, int(item.get("qty") or 1)) for item in items], [[] for _ in items]
    seen: set[str] = set()
    for item in items:
        if not isinstance(item, dict) or not isinstance(item.get("model"), dict):
            raise PdfRequestError("A card of the PDF job is not valid.")
        qty, copy_ids = item.get("qty"), item.get("copyIds")
        if type(qty) is not int or qty < 1 or not _copy_id_list(copy_ids) or len(copy_ids) != qty:
            raise PdfRequestError("The copies of the PDF job are not valid.")
        if seen & set(copy_ids):
            raise PdfRequestError("The copies of the PDF job are not valid.")
        seen.update(copy_ids)
    return [item["qty"] for item in items], [item["copyIds"] for item in items]



def _to_jpeg_reader(img: Image.Image, quality: int = 92) -> ImageReader:
    buf = io.BytesIO()
    img.convert("RGB").save(buf, format="JPEG", quality=quality, optimize=True)
    buf.seek(0)
    return ImageReader(buf)


def _with_cut_border(img: Image.Image, border_px: int) -> Image.Image:
    """Returns a copy of a card image with a cut border drawn just inside its edge."""
    out = img.copy()
    ImageDraw.Draw(out).rectangle((0, 0, out.width - 1, out.height - 1), outline=CUT_BORDER_COLOR, width=border_px)
    return out


def _draw_crop_marks(c: rl_canvas.Canvas, x_mm: float, y_bottom_mm: float, w_mm: float, h_mm: float, mark_len_mm: float) -> None:
    """Draws corner crop marks on the true card edge (ReportLab origin is bottom-left)."""
    c.saveState()
    c.setStrokeColorRGB(0.47, 0.47, 0.47)
    c.setLineWidth(0.15 * mm)

    x = x_mm * mm
    y = y_bottom_mm * mm
    w = w_mm * mm
    h = h_mm * mm
    ml = mark_len_mm * mm

    # Bottom-left
    c.line(x - ml, y, x, y)
    c.line(x, y - ml, x, y)
    # Bottom-right
    c.line(x + w, y, x + w + ml, y)
    c.line(x + w, y - ml, x + w, y)
    # Top-left
    c.line(x - ml, y + h, x, y + h)
    c.line(x, y + h, x, y + h + ml)
    # Top-right
    c.line(x + w, y + h, x + w + ml, y + h)
    c.line(x + w, y + h, x + w, y + h + ml)

    c.restoreState()


def _registration_mark_rects(page_w_mm: float, page_h_mm: float) -> list[tuple[float, float, float, float]]:
    """The eight bars of Leonardo Design Studio's Page Marks for Siser Print & Cut, as (x, y, width, height)
    in mm from the top-left of the sheet (registrationMarkRects in js/pdf.js).

    Measured from LDS's own PDF output by the MTGProxyPrinter-Siser project (bigntazt), branch siser-dev:
    https://github.com/bigntazt/MTGProxyPrinter-Siser/blob/siser-dev/doc/architecture/siser-page-marks.md
    """
    return [
        (6.0, 5.5, 13.0, 1.0),
        (5.5, 6.0, 1.0, 13.0),
        (page_w_mm - 19.0, 5.5, 13.0, 1.0),
        (page_w_mm - 6.5, 6.0, 1.0, 13.0),
        (6.0, page_h_mm - 6.5, 13.0, 1.0),
        (5.5, page_h_mm - 19.0, 1.0, 13.0),
        (page_w_mm - 19.0, page_h_mm - 6.5, 13.0, 1.0),
        (page_w_mm - 6.5, page_h_mm - 19.0, 1.0, 13.0),
    ]


def _fit_count(space_mm: float, card_mm: float, gap_mm: float) -> int:
    """How many cards of size card_mm, gap_mm apart, fit in space_mm (fitCount in js/pdf.js).

    Counted in whole micrometres so an exact fit such as 5 × 54.28 + 4 × 2 = 279.4 mm is not lost to
    floating-point rounding: the space is rounded down and the card and gap up, so a grid never comes out
    larger than the space.
    """
    space = math.floor(space_mm * 1000 + 1e-6)
    card = math.ceil(card_mm * 1000 - 1e-6)
    gap = math.ceil(gap_mm * 1000 - 1e-6)
    return max(1, (space + gap) // (card + gap))


def compute_layout(
    page_w_mm: float,
    page_h_mm: float,
    scale_factor: float,
    gap_mm: float,
    safety_margin: bool,
    registration_marks: bool,
) -> tuple[int, int, float, float, float, float]:
    """Lays out as many cards as fit on the sheet, as a grid centred on it (computeLayout in js/pdf.js).

    Returns (cols, rows, card_w_mm, card_h_mm, start_x_mm, start_top_y_mm).
    """
    card_w_mm = BASE_CARD_W_MM * scale_factor
    card_h_mm = BASE_CARD_H_MM * scale_factor
    # The margins only shrink the area cards must fit in; the grid stays centred on the sheet
    margin_mm = max(SAFETY_MARGIN_MM if safety_margin else 0.0, REGISTRATION_MARGIN_MM if registration_marks else 0.0)
    cols = _fit_count(page_w_mm - 2 * margin_mm, card_w_mm, gap_mm)
    rows = _fit_count(page_h_mm - 2 * margin_mm, card_h_mm, gap_mm)
    start_x_mm = (page_w_mm - (cols * card_w_mm + (cols - 1) * gap_mm)) / 2.0
    start_top_y_mm = (page_h_mm - (rows * card_h_mm + (rows - 1) * gap_mm)) / 2.0
    return cols, rows, card_w_mm, card_h_mm, start_x_mm, start_top_y_mm


def build_deck_pdf(payload: dict[str, Any]) -> bytes:
    """The PDF of the deck in payload. options.assetMode is the quality asked for, and payload "job"
    (parse_job) the policy this attempt prints it under; without a job, exactly that quality. Every
    pack image the deck needs is read and checked before anything is rendered, and the cards are
    drawn from what was checked.

    Raises ValueError for a payload it cannot use (PdfRequestError, AssetModeError for an unknown
    assetMode, CompositionModelError) and AssetPlanError when the plan's images cannot all be used."""
    items = payload.get("items") or []
    options = payload.get("options") or {}
    if not items:
        raise PdfRequestError("No cards provided for PDF generation.")
    asset_mode = normalize_asset_mode(options.get("assetMode"))
    job = parse_job(payload)
    if job and job.policy != "requested" and asset_mode != "lossless":
        raise PdfRequestError("Only a Hi-Fi job can fall back to Lo-Fi.")
    quantities, copy_ids = _deck_copies(items, job)

    fmt = options.get("format", "a4")
    page_w_mm, page_h_mm = PAPER_SIZES_MM.get(fmt, PAPER_SIZES_MM["a4"])

    scale_pct = max(70.0, min(130.0, float(options.get("scale", 100))))
    scale_factor = scale_pct / 100.0
    gap_mm = max(0.0, float(options.get("gap", 1)))
    safety_margin = bool(options.get("safetyMargin", False))
    registration_marks = bool(options.get("registrationMarks", False))
    cols, rows, card_w_mm, card_h_mm, start_x_mm, start_top_y_mm = compute_layout(
        page_w_mm, page_h_mm, scale_factor, gap_mm, safety_margin, registration_marks
    )
    cards_per_page = cols * rows
    crop_marks = bool(options.get("cropMarks", True))
    bleed = bool(options.get("bleed", True))
    bleed_mm = BLEED_MM if bleed else 0.0
    bleed_px = round((bleed_mm / card_w_mm) * CARD_WIDTH) if bleed_mm > 0 else 0
    mark_len_mm = 3.0 if bleed_mm > 0 else 2.5
    border_px = round((float(options.get("cutBorder", 0)) / card_w_mm) * CARD_WIDTH)

    watermark = options.get("watermark") or {}
    back_mode = options.get("backMode", "none")
    custom_back_data_url = options.get("customBackDataUrl") or ""
    custom_back = None
    if back_mode == "custom" and custom_back_data_url:
        custom_back = _decode_sealed_image(custom_back_data_url)
    if job:
        if back_mode == "custom" and custom_back is None:
            raise PdfRequestError("The custom card back could not be read.")
        if back_mode not in ("none", "custom") and back_mode not in BACK_FILES:
            raise PdfRequestError("Unknown card back.")

    models = [item.get("model") or {} for item in items]
    for model in models:
        validate_composition_model(model)
    # Local job photos must be decoded before the pack is checked, as before. Remote
    # sources are resolved in the bounded render pool and live only for their group.
    sealed_photos: dict[str, Image.Image] = {}
    groups: list[tuple[str, str, list[int]]] = []
    remote_groups: dict[tuple[str, str], list[int]] = {}
    for index, model in enumerate(models):
        url = model.get("artworkUrl") or ""
        fallback = model.get("artworkFallbackUrl") or ""
        if not isinstance(url, str) or not isinstance(fallback, str):
            raise PdfRequestError("The artwork of a card is not valid.")
        if job and url.startswith("blob:"):
            raise PdfRequestError("The photo of a card could not be read.")
        if job and url.startswith("data:image/"):
            if url not in sealed_photos:
                photo = _decode_sealed_image(url)
                if photo is None:
                    raise PdfRequestError("The photo of a card could not be read.")
                sealed_photos[url] = photo
            groups.append((url, fallback, [index]))
        elif url or fallback:
            key = (url, fallback)
            if key not in remote_groups:
                remote_groups[key] = []
                groups.append((url, fallback, remote_groups[key]))
            remote_groups[key].append(index)
        else:
            groups.append((url, fallback, [index]))
    needed = assets.requirements(
        [(composition_sources(model, watermark), ids) for model, ids in zip(models, copy_ids)], back_mode
    )
    if job:
        users = {req.asset_id: set(req.copy_ids) for req in needed}
        if any(not ids <= users.get(asset_id, set()) for asset_id, ids in job.approved.items()):
            raise PdfRequestError("An approved substitution does not match the cards of the job.")
    images = assets.resolve_plan(
        needed,
        asset_mode,
        prepare_source,
        job.policy if job else "requested",
        job.approved if job else None,
    )

    def _to_print_reader(img: Image.Image) -> ImageReader:
        """Draws the cut border, adds the bleed and encodes a card or back for the PDF."""
        if border_px > 0:
            img = _with_cut_border(img, border_px)
        if bleed_px > 0:
            img = apply_bleed(img, bleed_px)
        return _to_jpeg_reader(img, quality=94)

    # An absent source is an intentional blank; a failed source is never one.
    # Reuse a decoded remote source only for entries sharing the same source pair.
    def _render_group(group: tuple[str, str, list[int]]) -> tuple[list[tuple[int, ImageReader]], list[int]]:
        url, fallback, indices = group
        photo = None
        for candidate in (url, fallback):
            if not candidate:
                continue
            if candidate.startswith("blob:"):
                if job:
                    raise PdfRequestError("The photo of a card could not be read.")
                continue
            if candidate.startswith("data:"):
                if job:
                    photo = sealed_photos.get(candidate) or _decode_sealed_image(candidate)
                    if photo is None:
                        raise PdfRequestError("The photo of a card could not be read.")
                else:
                    photo = decode_data_url_image(candidate)
            else:
                photo = load_artwork_image(candidate)
            if photo is not None:
                break
        if (url or fallback) and photo is None:
            return [], indices
        readers = []
        for index in indices:
            card = render_card_image(
                models[index], watermark, asset_mode, load=images.__getitem__, artwork=photo
            )
            readers.append((index, _to_print_reader(card)))
        return readers, []

    with ThreadPoolExecutor(max_workers=6) as pool:
        results = list(pool.map(_render_group, groups))
    missing_indices = sorted(index for _, missing in results for index in missing)
    if missing_indices:
        issues = []
        for index in missing_indices:
            issue = {"itemIndex": index, "name": str(models[index].get("name") or ""),
                     "quantity": quantities[index], "reason": "unavailable"}
            if job:
                issue["copyIds"] = copy_ids[index]
            issues.append(issue)
        raise ArtworkUnavailableError(issues)
    front_readers = [reader for _, reader in sorted(pair for readers, _ in results for pair in readers)]

    # Optional back image
    back_reader: ImageReader | None = None
    if back_mode in BACK_FILES:
        back_reader = _to_print_reader(images[f"back:{back_mode}"])
    elif custom_back is not None:
        back_img = custom_back.convert("RGB").resize((CARD_WIDTH, CARD_HEIGHT), Image.Resampling.LANCZOS)
        back_reader = _to_print_reader(back_img)

    # Expand copies into flat list of item indices
    flat_slots: list[int] = []
    for idx, qty in enumerate(quantities):
        flat_slots.extend([idx] * qty)

    pdf_buf = io.BytesIO()
    c = rl_canvas.Canvas(pdf_buf, pagesize=(page_w_mm * mm, page_h_mm * mm), pageCompression=1)

    total_pages = (len(flat_slots) + cards_per_page - 1) // cards_per_page
    for page_idx in range(total_pages):
        if page_idx > 0:
            c.showPage()

        if registration_marks:
            c.setFillColorRGB(0, 0, 0)
            for x_mm, top_y_mm, w_mm, h_mm in _registration_mark_rects(page_w_mm, page_h_mm):
                c.rect(x_mm * mm, (page_h_mm - top_y_mm - h_mm) * mm, w_mm * mm, h_mm * mm, stroke=0, fill=1)

        chunk = flat_slots[page_idx * cards_per_page : (page_idx + 1) * cards_per_page]
        for slot_idx, item_idx in enumerate(chunk):
            col = slot_idx % cols
            row = slot_idx // cols
            x_mm = start_x_mm + col * (card_w_mm + gap_mm)
            top_y_mm = start_top_y_mm + row * (card_h_mm + gap_mm)
            bottom_y_mm = page_h_mm - top_y_mm - card_h_mm

            c.drawImage(
                front_readers[item_idx],
                (x_mm - bleed_mm) * mm,
                (bottom_y_mm - bleed_mm) * mm,
                width=(card_w_mm + 2 * bleed_mm) * mm,
                height=(card_h_mm + 2 * bleed_mm) * mm,
                preserveAspectRatio=False,
            )
            if crop_marks:
                _draw_crop_marks(c, x_mm, bottom_y_mm, card_w_mm, card_h_mm, mark_len_mm)

        if back_reader is not None:
            c.showPage()
            for slot_idx in range(len(chunk)):
                col = slot_idx % cols
                mirrored_col = cols - 1 - col
                row = slot_idx // cols
                x_mm = start_x_mm + mirrored_col * (card_w_mm + gap_mm)
                top_y_mm = start_top_y_mm + row * (card_h_mm + gap_mm)
                bottom_y_mm = page_h_mm - top_y_mm - card_h_mm

                c.drawImage(
                    back_reader,
                    (x_mm - bleed_mm) * mm,
                    (bottom_y_mm - bleed_mm) * mm,
                    width=(card_w_mm + 2 * bleed_mm) * mm,
                    height=(card_h_mm + 2 * bleed_mm) * mm,
                    preserveAspectRatio=False,
                )
                if crop_marks:
                    _draw_crop_marks(c, x_mm, bottom_y_mm, card_w_mm, card_h_mm, mark_len_mm)

    c.save()
    return pdf_buf.getvalue()
