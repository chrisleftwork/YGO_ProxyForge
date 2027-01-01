"""Generate native CutOut layer PNGs without loading the inference runtime."""

from __future__ import annotations

import io
import json
import math
import re
from collections.abc import Sequence
from contextlib import closing
from typing import BinaryIO
from zipfile import ZIP_STORED, ZipFile

from fastapi import APIRouter, HTTPException, Request
from fastapi.responses import Response
from PIL import Image, ImageChops
from starlette.concurrency import run_in_threadpool
from starlette.datastructures import UploadFile

from .art_placement import ArtworkError, open_original

router = APIRouter()

MAX_ITEMS = 4096
MAX_BYTES = 512 * 1024 * 1024
MAX_METADATA = 1024 * 1024
ROLES = {"foreground", "background", "mask", "cleaned-foreground"}
ITEM_NAME = re.compile(r"[A-Za-z0-9][A-Za-z0-9_-]{0,79}")


class CutoutExportError(ValueError):
    pass


class _ExportBuffer(io.BytesIO):
    def write(self, data):
        if self.tell() + len(data) > MAX_BYTES:
            raise CutoutExportError("The CutOut PNG export exceeds 512 MiB. Choose fewer outputs.")
        return super().write(data)


def _parse_items(meta):
    if type(meta) is not dict or set(meta) != {"original", "items", "container"}:
        raise CutoutExportError("Invalid CutOut PNG export metadata.")
    container = meta["container"]
    if container not in ("png", "zip"):
        raise CutoutExportError("Choose PNG or ZIP for the CutOut export.")
    items = meta["items"]
    if type(items) is not list or not 1 <= len(items) <= MAX_ITEMS:
        raise CutoutExportError("Choose between 1 and 4,096 CutOut PNG items.")

    names = set()
    filenames = set()
    for item in items:
        if type(item) is not dict or set(item) != {"name", "roles"}:
            raise CutoutExportError("Invalid CutOut PNG item.")
        name, roles = item["name"], item["roles"]
        if type(name) is not str or not ITEM_NAME.fullmatch(name) or name.casefold() in names:
            raise CutoutExportError("Each CutOut PNG item needs a unique filename stem.")
        names.add(name.casefold())
        if (type(roles) is not list or not roles
                or any(type(role) is not str or role not in ROLES for role in roles)
                or len(set(roles)) != len(roles)):
            raise CutoutExportError("Choose valid, distinct roles for each CutOut PNG item.")
        for role in roles:
            filename = f"{name.casefold()}-{role}.png"
            if filename in filenames:
                raise CutoutExportError("The CutOut export contains duplicate PNG filenames.")
            filenames.add(filename)
    if container == "png" and (len(items) != 1 or len(items[0]["roles"]) != 1):
        raise CutoutExportError("Request one role for a single PNG or use ZIP for multiple PNGs.")
    return items, container


_RADIUS = 8
_MIN_SUPPORT = 95 * 255 / 2


def _estimate_edge_colors(art, mask, layer, alpha):
    """Port the Studio's weighted square-window cleanup in straight RGB."""
    with closing(mask.point([255] * 255 + [0])) as soft, closing(ImageChops.darker(soft, alpha)) as visible:
        bounds = visible.getbbox()
    if bounds is None:
        return

    left, top, right, bottom = bounds
    source, selection, output = art.load(), mask.load(), layer.load()
    width, height = art.size
    # Bound column storage even for a very wide original. Each slab overlaps its neighbors by
    # the study's blur radius, so the result is independent of the slab boundaries.
    for start in range(left, right, 1024):
        stop = min(right, start + 1024)
        first, end = max(0, start - _RADIUS), min(width, stop + _RADIUS)
        columns = [[0] * 8 for _ in range(end - first)]

        def add_row(y, direction):
            for x in range(first, end):
                coverage = selection[x, y]
                if 95 <= coverage <= 160:
                    continue
                r, g, b, a = source[x, y]
                if not a:
                    continue
                offset = 0 if coverage > 160 else 4
                seed = coverage - 160 if offset == 0 else 95 - coverage
                weight = seed * a * direction
                column = columns[x - first]
                column[offset] += weight
                column[offset + 1] += r * weight
                column[offset + 2] += g * weight
                column[offset + 3] += b * weight

        for y in range(max(0, top - _RADIUS), min(height, top + _RADIUS + 1)):
            add_row(y, 1)
        for y in range(top, bottom):
            window = [sum(col[i] for col in columns[:start - first + _RADIUS + 1]) for i in range(8)]
            for x in range(start, stop):
                coverage = selection[x, y]
                r, g, b, a = output[x, y]
                fg, bg = window[0], window[4]
                if a and coverage < 255 and fg >= _MIN_SUPPORT and bg >= _MIN_SUPPORT:
                    mix = coverage / 255
                    inverse = 1 - mix
                    correction = mix / (mix * mix + inverse * inverse)
                    rgb = []
                    for i, observed in enumerate((r, g, b), 1):
                        fore, back = window[i] / fg, window[4 + i] / bg
                        residual = observed - (mix * fore + inverse * back)
                        rgb.append(max(0, min(255, math.floor(fore + correction * residual + 0.5))))
                    output[x, y] = (*rgb, a)
                if x - _RADIUS >= first:
                    for i, value in enumerate(columns[x - _RADIUS - first]):
                        window[i] -= value
                if x + _RADIUS + 1 < end:
                    for i, value in enumerate(columns[x + _RADIUS + 1 - first]):
                        window[i] += value
            if y - _RADIUS >= 0:
                add_row(y - _RADIUS, -1)
            if y + _RADIUS + 1 < height:
                add_row(y + _RADIUS + 1, 1)


def _save_png(art, mask, selection_alpha, source_alpha, role, output):
    if role == "mask":
        mask.save(output, format="PNG")
        return
    with closing(art.copy()) as layer:
        if role == "background":
            with closing(ImageChops.subtract(source_alpha, selection_alpha)) as remaining:
                layer.putalpha(remaining)
        else:
            layer.putalpha(selection_alpha)
            if role == "cleaned-foreground":
                _estimate_edge_colors(art, mask, layer, selection_alpha)
        # The checked decoder has already converted profiled art into the app's working space.
        layer.save(output, format="PNG", icc_profile=None)


def _write_export(art, masks, items, output, archive=None):
    pixels = art.width * art.height
    with closing(art.getchannel("A")) as source_alpha, closing(Image.new("L", art.size)) as zero:
        for item, stream in zip(items, masks):
            raw = stream.read(pixels + 1)
            if len(raw) != pixels:
                raise CutoutExportError("The CutOut mask does not match the original artwork dimensions.")
            mask = Image.frombytes("L", art.size, raw)
            del raw
            with closing(mask):
                # Pillow's rounded blend equals floor((A*M+127)/255). The background takes the remainder.
                roles = item["roles"]
                alpha = None if roles == ["mask"] else Image.composite(source_alpha, zero, mask)
                try:
                    for role in roles:
                        if archive is None:
                            _save_png(art, mask, alpha, source_alpha, role, output)
                        else:
                            with archive.open(f'{item["name"]}-{role}.png', "w") as member:
                                _save_png(art, mask, alpha, source_alpha, role, member)
                finally:
                    if alpha is not None:
                        alpha.close()


def encode_cutout_pngs(original: bytes, masks: Sequence[BinaryIO], meta: dict) -> bytes:
    """Encode one PNG or a ZIP of named PNGs. The caller retains the input streams."""
    items, container = _parse_items(meta)
    if len(items) != len(masks):
        raise CutoutExportError("Supply one CutOut mask per export item, in order.")
    desc = meta["original"]  # The caller validated this with the shared original descriptor parser.
    if desc["byteLength"] != len(original):
        raise CutoutExportError("The original artwork byte count does not match.")

    with closing(open_original(original, attachment_id=desc["attachmentId"], mime=desc["mime"],
                               width_px=desc["width"], height_px=desc["height"])) as art:
        with _ExportBuffer() as output:
            if container == "png":
                _write_export(art, masks, items, output)
            else:
                with ZipFile(output, mode="w", compression=ZIP_STORED) as archive:
                    _write_export(art, masks, items, output, archive)
            return output.getvalue()


@router.post("/png")
async def cutout_png(request: Request) -> Response:
    from .cutout_inference import parse_cutout_original, read_cutout_form, read_cutout_part

    try:
        async with read_cutout_form(request, max_body=MAX_BYTES, max_files=MAX_ITEMS + 1, max_meta=MAX_METADATA) as form:
            mask_parts = form.getlist("mask")
            original_parts = form.getlist("original")
            if (set(form) != {"meta", "original", "mask"} or len(original_parts) != 1 or len(form.getlist("meta")) != 1
                    or type(form["meta"]) is not str or not all(isinstance(part, UploadFile) for part in mask_parts)):
                raise CutoutExportError("Supply CutOut metadata, original artwork and masks.")
            try:
                meta = json.loads(form["meta"])
            except (ValueError, RecursionError) as error:
                raise CutoutExportError("Invalid CutOut PNG export metadata.") from error
            if type(meta) is not dict:
                raise CutoutExportError("Invalid CutOut PNG export metadata.")
            desc = parse_cutout_original(meta.get("original"))
            meta["original"] = desc
            pixels = desc["width"] * desc["height"]
            if any(part.size != pixels for part in mask_parts):
                raise CutoutExportError("Supply one native-size L8 mask per CutOut export item, in order.")
            original = await read_cutout_part(original_parts[0], limit=desc["byteLength"])
            data = await run_in_threadpool(encode_cutout_pngs, original, [part.file for part in mask_parts], meta)
    except CutoutExportError as error:
        raise HTTPException(status_code=400, detail=str(error)) from error
    except ArtworkError as error:
        raise HTTPException(status_code=400, detail=f"Original artwork could not be opened ({error.reason}).") from error
    return Response(data, media_type="image/png" if meta["container"] == "png" else "application/zip")
