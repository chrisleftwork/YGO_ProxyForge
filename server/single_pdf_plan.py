"""One-time validation and prepared resources for a single PDF request.

Private WIP: no client path or network source is accepted. The request owner
retains all returned images and closes them after its workers have joined.
"""
from __future__ import annotations

import hashlib
import io
import json
import os
import re
from collections import OrderedDict
from types import MappingProxyType

from PIL import Image

from . import assets, config, renderer
from .art_placement import (IMAGE_MIMES, MAX_SOURCE_BYTES, MAX_SOURCE_PIXELS,
                            frame_is_opaque, is_image_source, is_mode_values)
from .pdf_builder import Job, PdfRequestError, _checked_freeze, _checked_plain, _copy_id_list, _unique_json_object, parse_job


class SinglePDFError(Exception):
    def __init__(self, kind, reason, **detail):
        super().__init__(reason)
        self.kind, self.reason, self.detail = kind, reason, detail


def title_refusal(error, front):
    """Name deterministic title drawing refusals without inventing fit counts."""
    detail = error.detail
    if (detail.get("role") in ("name", "legacyTitle")
            and detail.get("reason") in ("ink-outside-box", "unmeasurable", "unsupported-paint-style",
                                         "protected-background-unavailable", "raster-budget")
            and not isinstance(error.__cause__, MemoryError)):
        return SinglePDFError("request", "title-unavailable", tileId=front["tileId"],
                              copyIds=list(front["copyIds"]), name=front["model"].get("name", ""))
    return None


_HEX = re.compile(r"sha256:[0-9a-f]{64}\Z")


def _ref(value):
    return (type(value) is dict and type(value.get("attachmentId")) is str
            and _HEX.fullmatch(value["attachmentId"]) is not None)


def parse_plan(metadata):
    """Reconstruct and validate the frozen request; never trust client paint plans."""
    try:
        if type(metadata) is not dict or set(metadata) != {"version", "job", "options", "projection", "originals"} or type(metadata["version"]) is not int or metadata["version"] != 1:
            raise PdfRequestError("The PDF request is not valid.")
        j, options, projection, rows = (metadata[k] for k in ("job", "options", "projection", "originals"))
        if (type(j) is not dict or set(j) != {"jobId", "attempt", "snapshotId", "policy", "approved"}
                or type(j["snapshotId"]) is not str or not j["snapshotId"] or len(j["snapshotId"]) > 256):
            raise PdfRequestError("The PDF request is not valid.")
        job = parse_job({"job": {"v": 1, "jobId": j["jobId"], "attempt": j["attempt"],
                                 "policy": j["policy"], "approved": j["approved"]}})
        expected_options = {"format", "scale", "gap", "safetyMargin", "registrationMarks", "cropMarks",
                            "bleed", "cutBorder", "backMode", "backAttachmentId", "assetMode", "pdfImageFormat", "watermark"}
        if (type(options) is not dict or set(options) != expected_options or options["format"] not in ("a5", "a4", "letter", "legal", "a3", "tabloid", "a2")
                or type(options["scale"]) not in (int,float) or not 70 <= options["scale"] <= 130 or options["scale"] % 1
                or type(options["gap"]) not in (int,float) or not 0 <= options["gap"] <= 10 or options["gap"] * 2 % 1
                or any(type(options[key]) is not bool for key in ("safetyMargin", "registrationMarks", "cropMarks", "bleed"))
                or (options["registrationMarks"] and options["cropMarks"])
                or type(options["cutBorder"]) not in (int,float) or options["cutBorder"] not in (0,0.5,1)
                or options["backMode"] not in ("none", "custom", *config.BACK_FILES.keys())
                or options["assetMode"] not in ("standard", "lossless") or options["pdfImageFormat"] not in ("jpeg", "lossless")
                or type(options["watermark"]) is not dict
                or (options["backMode"] == "custom" and (type(options["backAttachmentId"]) is not str or not _HEX.fullmatch(options["backAttachmentId"])))
                or (options["backMode"] != "custom" and options["backAttachmentId"] is not None)):
            raise PdfRequestError("The PDF print options are not valid.")
        if job.policy != "requested" and options["assetMode"] != "lossless":
            raise PdfRequestError("The PDF asset policy is not valid.")
        if (type(projection) is not dict or set(projection) != {"fronts", "runs", "art"}
                or type(projection["fronts"]) is not list or not projection["fronts"]
                or type(projection["runs"]) is not list or not projection["runs"]
                or type(projection["art"]) is not dict or set(projection["art"]) != {"tiles", "backAttachmentId"}
                or projection["art"]["backAttachmentId"] != options["backAttachmentId"]
                or type(projection["art"]["tiles"]) is not list
                or len(projection["art"]["tiles"]) != len(projection["fronts"])):
            raise PdfRequestError("The PDF projection is not valid.")
        if type(rows) is not list or len(rows) > 4096:
            raise PdfRequestError("The PDF originals are not valid.")
        originals = {}
        for row in rows:
            if (type(row) is not dict or set(row) != {"id", "mime", "byteLength", "widthPx", "heightPx"}
                    or type(row["id"]) is not str or not _HEX.fullmatch(row["id"]) or row["id"] in originals
                    or row["mime"] not in IMAGE_MIMES or any(type(row[k]) is not int or row[k] <= 0 for k in ("byteLength", "widthPx", "heightPx"))
                    or row["byteLength"] > MAX_SOURCE_BYTES or row["widthPx"] * row["heightPx"] > MAX_SOURCE_PIXELS):
                raise PdfRequestError("The PDF original descriptor is not valid.")
            originals[row["id"]] = dict(row)
        if sum(row["byteLength"] for row in rows) > 512*1024*1024:
            raise SinglePDFError("capacity", "original-byte-limit")
        fronts, art_by_tile, groups = [], {}, {}
        for value, art in zip(projection["fronts"], projection["art"]["tiles"]):
            if (type(value) is not dict or set(value) != {"tileId", "editGroupId", "copyIds", "model", "editionPlan"}
                    or any(type(value[k]) is not str or not value[k] or len(value[k]) > 256 for k in ("tileId", "editGroupId"))
                    or value["tileId"] in art_by_tile or not _copy_id_list(value["copyIds"]) or not value["copyIds"]
                    or type(value["model"]) is not dict or type(value["editionPlan"]) is not dict
                    or type(art) is not dict or set(art) != {"tileId", "editGroupId", "base", "foreground", "background", "mode", "identity", "values"}
                    or art["tileId"] != value["tileId"] or art["editGroupId"] != value["editGroupId"]
                    or art["mode"] not in ("normal", "overframe") or type(art["identity"]) is not bool
                    or not is_mode_values(art["values"])):
                raise PdfRequestError("The PDF front is not valid.")
            base = art["base"]
            if base is not None and (not _ref(base) or set(base) != {"artworkId", "attachmentId"}
                    or (base["artworkId"] is not None and (type(base["artworkId"]) is not str
                        or not base["artworkId"].isascii() or not base["artworkId"].isdecimal() or base["artworkId"].startswith("0")))):
                raise PdfRequestError("The PDF artwork is not valid.")
            if ((art["foreground"] != base and not is_image_source(art["foreground"]))
                    or (art["background"] is not None and not is_image_source(art["background"]))):
                raise PdfRequestError("The PDF artwork is not valid.")
            values = art["values"]
            identity = (art["mode"] == "normal" and art["background"] is None
                        and "backgroundColor" not in values and "backgroundFrame" not in values and frame_is_opaque(values)
                        and values["foreground"] == {"zoom":1,"dx":0,"dy":0,"opacity":1})
            if art["identity"] != identity:
                raise PdfRequestError("The PDF artwork is not valid.")
            group = {"mode": art["mode"], "values": values, "background": art["background"],
                     "foreground": None if art["foreground"] == base else art["foreground"]}
            if value["editGroupId"] in groups and groups[value["editGroupId"]] != group:
                raise PdfRequestError("The PDF artwork group is not valid.")
            groups[value["editGroupId"]] = group
            try:
                renderer.validate_composition_model(value["model"])
                expected = renderer.plan_checked_ordinary_front(value["model"], options["watermark"], value["editionPlan"],
                    assets.ordinary_face_policy, title_plan=renderer.selected_title_plan(value["model"]),
                    frame_opacity=values["frameOpacity"], frame_region_opacity=values.get("frameRegionOpacity"),
                    background_frame=values.get("backgroundFrame"))
            except renderer.OrdinaryTextUnavailable as error:
                refusal = title_refusal(error, value)
                if refusal is not None:
                    raise refusal from error
                raise
            front = _checked_freeze({**value, "watermark": options["watermark"], **expected})
            fronts.append(front)
            art_by_tile[front["tileId"]] = art
        by_tile = {front["tileId"]: front for front in fronts}
        runs, seen, order, copies = [], set(), [], {tile: [] for tile in by_tile}
        for i, run in enumerate(projection["runs"]):
            if (type(run) is not dict or set(run) != {"tileId", "editGroupId", "section", "index", "copyIds"}
                    or run["tileId"] not in by_tile or run["editGroupId"] != by_tile[run["tileId"]]["editGroupId"]
                    or type(run["index"]) is not int or run["index"] != i or run["section"] not in ("main", "extra", "side")
                    or not _copy_id_list(run["copyIds"]) or not run["copyIds"] or seen.intersection(run["copyIds"])):
                raise PdfRequestError("The PDF copy order is not valid.")
            if run["tileId"] not in order:
                order.append(run["tileId"])
            seen.update(run["copyIds"]); copies[run["tileId"]].extend(run["copyIds"]); runs.append(dict(run))
        if len(seen) > 10000 or order != list(by_tile) or any(tuple(copies[tile]) != by_tile[tile]["copyIds"] for tile in by_tile):
            raise PdfRequestError("The PDF copies are not complete.")
        needed_originals = {}
        art_layers = {}
        for front in fronts:
            art = art_by_tile[front["tileId"]]
            # The renderer's effective layers already select either the base
            # or its replacement. A separate retained base is project custody,
            # not an additional picture drawn beneath that replacement.
            layers = renderer.pdf_front_art_layers(art)
            art_layers[front["tileId"]] = layers
            for _role, ident in layers:
                owners = needed_originals.setdefault(ident, [])
                if not owners or owners[-1]["tileId"] != front["tileId"]:
                    owners.append(front)
        if options["backAttachmentId"] is not None:
            needed_originals.setdefault(options["backAttachmentId"], [])
        missing = next((ident for ident in needed_originals if ident not in originals), None)
        if missing is not None:
            owners = needed_originals[missing]
            if owners:
                front = owners[0]
                raise SinglePDFError("missing-picture", "missing", tileId=front["tileId"],
                                     copyIds=list(front["copyIds"]), name=front["model"].get("name", ""), attachmentId=missing)
            raise SinglePDFError("request", "invalid-custom-back")
        if set(originals) != set(needed_originals):
            raise PdfRequestError("The PDF originals do not match the selected artwork.")
        return {"job": job, "jobId": job.job_id, "attempt": job.attempt, "snapshotId": j["snapshotId"],
                "options": dict(options), "fronts": tuple(fronts), "runs": tuple(runs), "art": art_by_tile,
                "artLayers": art_layers,
                "originals": originals, "originalOwners": needed_originals}
    except SinglePDFError:
        raise
    except renderer.OrdinaryTextUnavailable as error:
        raise SinglePDFError("fit", "unsupported-layout", actionable=False) from error
    except (PdfRequestError, KeyError, TypeError, ValueError, RecursionError, OverflowError) as error:
        raise SinglePDFError("request", "invalid-input") from error


def _read_checked(root_fd, relative, asset_id, limit=MAX_SOURCE_BYTES):
    try:
        return assets._read_native_regular(root_fd, relative, asset_id, max_bytes=limit)
    except FileNotFoundError as error:
        raise assets.SourceError(asset_id, "missing", "local source unavailable") from error
    except (OSError, NotImplementedError) as error:
        raise assets.SourceError(asset_id, "load", "local source unavailable") from error


def _authorities_checked(needs_lossless):
    root = assets._native_asset_root("pdf")
    try:
        raw = _read_checked(root, "runtime-resources.json", "pdf", 16 * 1024 * 1024)
    finally:
        os.close(root)
    if hashlib.sha256(raw).hexdigest() != config.NATIVE_OPTIONAL_DECLARATION_SHA256:
        raise SinglePDFError("material", "resource-declaration-invalid")
    declaration = json.loads(raw, object_pairs_hook=_unique_json_object)
    if type(declaration) is not dict or declaration.get("version") != 1 or type(declaration.get("resources")) is not list:
        raise SinglePDFError("material", "resource-declaration-invalid")
    index = {}
    for row in declaration["resources"]:
        if type(row) is not dict or type(row.get("id")) is not str or row["id"] in index:
            raise SinglePDFError("material", "resource-declaration-invalid")
        index[row["id"]] = row
    optional = {}
    if needs_lossless:
        root = assets._native_asset_root("pdf", app_root=True)
        try:
            raw = _read_checked(root, "js/runtime_history_expectation.js", "pdf", 2 * 1024 * 1024)
        finally:
            os.close(root)
        if hashlib.sha256(raw).hexdigest() != config.NATIVE_OPTIONAL_EXPECTATION_SHA256:
            raise SinglePDFError("material", "optional-declaration-invalid")
        text = raw.decode("utf-8", errors="strict")
        marker, begin, end = "export const referenceExpectation = Object.freeze(", "const lossless = new Map([\n", "].map(row => [row.path, row]));"
        if text.count(marker) != 1 or text.count(begin) != 1 or text.count(end) != 1:
            raise SinglePDFError("material", "optional-declaration-invalid")
        ref, after = json.JSONDecoder(object_pairs_hook=_unique_json_object).raw_decode(text, text.index(marker) + len(marker))
        if type(ref) is not dict or text[after:after+2] != ");" or ref.get("declarationSha256") != config.NATIVE_OPTIONAL_DECLARATION_SHA256:
            raise SinglePDFError("material", "optional-declaration-invalid")
        lines = text.split(begin,1)[1].split(end,1)[0].splitlines()
        if not lines or len(lines) > 4096:
            raise SinglePDFError("material", "optional-declaration-invalid")
        for line in lines:
            prefix = "  Object.freeze("
            if not line.startswith(prefix) or not line.endswith("),"):
                raise SinglePDFError("material", "optional-declaration-invalid")
            row = json.loads(line[len(prefix):-2], object_pairs_hook=_unique_json_object)
            if (type(row) is not dict or set(row) != {"kind", "id", "version", "path", "sha256"}
                    or row["path"] in optional or not row["path"].startswith("assets/lossless ")):
                raise SinglePDFError("material", "optional-declaration-invalid")
            optional[row["path"]] = row
    return index, optional


def _authorities(needs_lossless):
    try:
        return _authorities_checked(needs_lossless)
    except SinglePDFError:
        raise
    except (assets.SourceError, OSError, ValueError, TypeError, UnicodeError, RecursionError) as error:
        raise SinglePDFError("material", "resource-declaration-invalid") from error


def _asset_digest(asset_id, variant, declaration, optional):
    relative = assets.source_rel(asset_id)
    if relative is None:
        raise assets.SourceError(asset_id, "missing", "source not registered")
    resolved = config.resolve_asset_path(relative, "lossless" if variant == "lossless" else "standard")
    kind = "frame" if asset_id.startswith("frame:") else "render"
    row = declaration.get(asset_id)
    if type(row) is not dict or row.get("kind") != kind or type(row.get("version")) is not str:
        raise assets.SourceError(asset_id, "invalid", "source declaration invalid")
    standard_path = "assets/" + relative
    files = row.get("files")
    matches = [item for item in files if type(item) is dict and item.get("path") == standard_path] if type(files) is list else []
    if len(matches) != 1 or type(matches[0].get("sha256")) is not str:
        raise assets.SourceError(asset_id, "missing", "source declaration missing")
    digest = matches[0]["sha256"]
    if variant == "lossless":
        master = optional.get("assets/" + resolved)
        if (type(master) is not dict or master.get("kind") != kind or master.get("id") != asset_id
                or master.get("version") != row["version"] or type(master.get("sha256")) is not str):
            raise assets.SourceError(asset_id, "missing", "lossless source not registered")
        digest = master["sha256"]
    if not re.fullmatch(r"[0-9a-f]{64}", digest):
        raise assets.SourceError(asset_id, "invalid", "source digest invalid")
    protected = config.PROTECTED_LINK_SOURCES.get(asset_id)
    protected_variant = config.PROTECTED_LINK_VARIANT_SOURCES.get(asset_id)
    if protected is not None and (row["version"] != config.PROTECTED_LINK_VERSION or digest != protected[1]):
        raise assets.SourceError(asset_id, "invalid", "protected source differs")
    if protected_variant is not None and (row["version"] != config.PROTECTED_LINK_VARIANT_VERSION
            or variant not in ("standard", "lossless") or digest != protected_variant[1 if variant == "standard" else 2]):
        raise assets.SourceError(asset_id, "invalid", "protected source differs")
    return resolved, digest


def _decode_pack(root, asset_id, variant, declaration, optional):
    relative, digest = _asset_digest(asset_id, variant, declaration, optional)
    raw = _read_checked(root, relative, asset_id)
    if not raw or hashlib.sha256(raw).hexdigest() != digest:
        raise assets.SourceError(asset_id, "invalid", "source bytes differ")
    if relative.lower().endswith(".webp") and (len(raw) < 12 or raw[:4] != b"RIFF"
            or raw[8:12] != b"WEBP" or int.from_bytes(raw[4:8], "little") + 8 > len(raw)):
        raise assets.SourceError(asset_id, "invalid", "source is incomplete")
    try:
        with Image.open(io.BytesIO(raw)) as source:
            if source.width <= 0 or source.height <= 0 or source.width * source.height > MAX_SOURCE_PIXELS:
                raise assets.SourceError(asset_id, "invalid", "source pixel limit")
            source.load()
            rgba = source.convert("RGBA")
    except assets.SourceError:
        raise
    except Exception as error:
        raise assets.SourceError(asset_id, "decode", "source cannot be decoded") from error
    try:
        kind = "frame" if asset_id.startswith("frame:") else "back" if asset_id.startswith("back:") else "image"
        if kind == "frame" and not assets._visible_frame(rgba):
            raise assets.SourceError(asset_id, "invalid", "frame not visible")
        prepared = renderer.prepare_source(kind, rgba, asset_id=asset_id)
        if prepared is not rgba:
            rgba.close()
        return prepared
    except BaseException:
        rgba.close()
        raise



def prepare_pack(plan, check_cancelled):
    """Verify each distinct installed image/font once and retain owned copies."""
    options, job = plan["options"], plan["job"]
    by_tile = {front["tileId"]: front for front in plan["fronts"]}
    per_tile, full_per_tile, cards = {}, {}, []
    for front in plan["fronts"]:
        art = plan["art"][front["tileId"]]
        images = list(renderer.composition_sources(_checked_plain(front["model"]),
            _checked_plain(front["watermark"]), art["values"]["frameOpacity"],
            art["values"].get("frameRegionOpacity"), art["values"].get("backgroundFrame")))
        title = front["titlePlan"]
        if title is not None and title["patternId"] is not None:
            images.append(title["patternId"])
        shared = []
        if title is not None:
            if title["recipeProvider"] is not None:
                shared.append(title["recipeProvider"]["id"])
            shared.extend(title["fontIds"])
        shared.extend(entry["assetId"] for entry in front["ordinary"]["sourceEntries"])
        per_tile[front["tileId"]] = tuple(images)
        full_per_tile[front["tileId"]] = tuple(dict.fromkeys(images + shared))
    complete = OrderedDict()
    for run in plan["runs"]:
        cards.append((per_tile[run["tileId"]], run["copyIds"]))
        for asset_id in full_per_tile[run["tileId"]]:
            complete.setdefault(asset_id, []).extend(run["copyIds"])
    if options["backMode"] in config.BACK_FILES:
        complete["back:" + options["backMode"]] = [copy for run in plan["runs"] for copy in run["copyIds"]]
    needed = assets.requirements(cards, options["backMode"])
    declaration, optional = _authorities(options["assetMode"] == "lossless")
    root = assets._native_asset_root("pdf")
    images, fonts, fallback, checked = {}, {}, {}, {}
    try:
        for req in needed:
            check_cancelled()
            variant = ("standard" if job.policy == "all-standard" else options["assetMode"]) if assets.is_paired(req.asset_id) else "shared"
            try:
                images[(req.asset_id, variant)] = _decode_pack(root, req.asset_id, variant, declaration, optional)
                checked[(req.asset_id, variant)] = None
            except assets.SourceError as error:
                checked[(req.asset_id, variant)] = error.reason
        for font in (asset_id for asset_id in complete if asset_id.startswith("font:")):
            check_cancelled()
            row = declaration.get(font)
            try:
                if type(row) is not dict or row.get("kind") != "font" or type(row.get("files")) is not list or len(row["files"]) != 1:
                    raise assets.SourceError(font, "missing", "font not registered")
                file = row["files"][0]
                path, digest = file["path"], file["sha256"]
                if not path.startswith("assets/") or not re.fullmatch(r"[0-9a-f]{64}", digest):
                    raise assets.SourceError(font, "invalid", "font declaration invalid")
                data = _read_checked(root, path.removeprefix("assets/"), font)
                if not data or hashlib.sha256(data).hexdigest() != digest:
                    raise assets.SourceError(font, "invalid", "font bytes differ")
                fonts[font] = data
                checked[(font,"shared")] = None
            except (assets.SourceError, KeyError, TypeError) as error:
                checked[(font,"shared")] = error.reason if isinstance(error, assets.SourceError) else "invalid"
        if "name-recipes" in complete:
            check_cancelled()
            try:
                _asset, _version, path, digest = assets._TITLE_RECIPE
                data = _read_checked(root, path, "name-recipes")
                if not data or hashlib.sha256(data).hexdigest() != digest:
                    raise assets.SourceError("name-recipes", "invalid", "recipe bytes differ")
                checked[("name-recipes","shared")] = None
            except assets.SourceError as error:
                checked[("name-recipes","shared")] = error.reason

        def selected_variant(asset_id):
            if not assets.is_paired(asset_id): return "shared"
            return "standard" if job.policy == "all-standard" or (job.policy == "mixed" and asset_id in job.approved) else options["assetMode"]

        failed_requested = {asset_id: frozenset(copies) for asset_id, copies in complete.items()
            if assets.is_paired(asset_id) and checked.get((asset_id, "lossless")) is not None}
        mixed_valid = (job.policy != "mixed" or
            (failed_requested == dict(job.approved) and
             any(assets.is_paired(asset_id) and checked.get((asset_id,"lossless")) is None for asset_id in complete)))
        # Approved mixed replacements have to be checked before selected failure
        # classification; no substitution is used without explicit approval.
        if job.policy == "mixed":
            for asset_id in job.approved:
                check_cancelled()
                try:
                    fallback[asset_id] = _decode_pack(root, asset_id, "standard", declaration, optional)
                    checked[(asset_id,"standard")] = None
                except assets.SourceError as error:
                    checked[(asset_id,"standard")] = error.reason
        selected_failures = [asset_id for asset_id in complete if checked.get((asset_id,selected_variant(asset_id)), "missing") is not None]
        if selected_failures or not mixed_valid:
            quality, issues = [], []
            # Failure-only alternate quality assessment, in the exact frozen
            # requirement/copy order expected by the existing controller.
            for asset_id, copies in complete.items():
                variants = (("lossless","standard") if options["assetMode"] == "lossless" else ("standard",)) if assets.is_paired(asset_id) else ("shared",)
                for variant in variants:
                    key = (asset_id,variant)
                    if key not in checked:
                        check_cancelled()
                        try:
                            candidate = _decode_pack(root, asset_id, variant, declaration, optional)
                            checked[key] = None
                            candidate.close()
                        except assets.SourceError as error:
                            checked[key] = error.reason
                    quality.append({"assetId":asset_id,"copyIds":list(copies),"variant":variant,"reason":checked[key]})
                selected = ("shared" if not assets.is_paired(asset_id) else
                            "standard" if job.policy == "all-standard" else options["assetMode"])
                reason = checked[(asset_id,selected)]
                if reason is not None:
                    failures = [{"variant":selected,"reason":reason}]
                    standard = None
                    if selected == "lossless":
                        standard = checked[(asset_id,"standard")] is None
                        if not standard:
                            failures.append({"variant":"standard","reason":checked[(asset_id,"standard")]})
                    issues.append({"assetId":asset_id,"copyIds":list(copies),"failures":failures,"standardUsable":standard})
            affected = {copy for issue in issues for copy in issue["copyIds"]}
            owners = [{"tileId":front["tileId"],"copyIds":[copy for copy in front["copyIds"] if copy in affected],
                       "name":front["model"].get("name","")}
                      for front in plan["fronts"] if any(copy in affected for copy in front["copyIds"])]
            code = ("asset-plan-changed" if job.policy == "mixed" else
                    "lossless-assets-unavailable" if any(issue["failures"][0]["variant"] == "lossless" for issue in issues)
                    else "required-asset-unavailable")
            raise SinglePDFError("material", code, issues=issues, cards=owners, quality=quality)
        if job.policy == "mixed":
            for asset_id, image in fallback.items():
                images[(asset_id,"standard")] = image
            fallback.clear()
        variants = {}
        for front in plan["fronts"]:
            art = plan["art"][front["tileId"]]
            source_ids = renderer.composition_sources(_checked_plain(front["model"]), _checked_plain(front["watermark"]),
                                                       art["values"]["frameOpacity"],
                                                       art["values"].get("frameRegionOpacity"),
                                                       art["values"].get("backgroundFrame"))
            variants[front["tileId"]] = {source:selected_variant(source) for source in source_ids}
        return images, fonts, variants
    except BaseException:
        for image in list(images.values()) + list(fallback.values()):
            image.close()
        raise
    finally:
        os.close(root)
