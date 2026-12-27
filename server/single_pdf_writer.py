"""Attempt-owned binary PDF spool for the single-request local export.

Private WIP: caller authenticates the attempt, validates inputs once, supplies
one private painted image per front and joins workers before closing `scratch`.
This module never resolves a user-supplied path or fetches a resource.
"""
from __future__ import annotations

import hashlib
import math
import os
import tempfile
import threading
import zlib
from dataclasses import dataclass
from pathlib import Path

from PIL import Image

from .config import (BLEED_MM, CARD_HEIGHT, CARD_WIDTH, REGISTRATION_MARGIN_MM,
                     SAFETY_MARGIN_MM)


class PDFSpoolError(ValueError):
    """A bounded local output cannot be completed."""


class PDFSpoolCancelled(PDFSpoolError):
    pass


@dataclass(frozen=True)
class EncodedFront:
    tile_id: str
    width: int
    height: int
    color_file: Path
    alpha_file: Path | None
    filter_name: str
    pixel_sha256: str


class _LimitedOutput:
    def __init__(self, file, limit):
        self._file = file
        self._limit = limit
        self._digest = hashlib.sha256()
        self.size = 0

    def write(self, data):
        if type(data) is not bytes or self.size + len(data) > self._limit:
            raise PDFSpoolError("The generated PDF exceeds its output limit.")
        count = self._file.write(data)
        if count != len(data):
            raise PDFSpoolError("The generated PDF could not be staged.")
        self.size += count
        self._digest.update(data)

    def hexdigest(self):
        return self._digest.hexdigest()


def _number(value):
    if not math.isfinite(value):
        raise PDFSpoolError("The PDF layout is not valid.")
    return ("%.6f" % value).rstrip("0").rstrip(".") or "0"


def _write_lines(lines):
    return ("\n".join(lines) + "\n").encode("ascii")


class PDFSpool:
    """Stage encoded fronts on disk and write a PDF without whole-output RAM copies."""

    def __init__(self, scratch: Path, *, cancelled, progress, output_limit=1342177280):
        if (not isinstance(scratch, Path) or not scratch.is_dir() or not callable(cancelled)
                or not callable(progress) or type(output_limit) is not int or output_limit <= 0):
            raise PDFSpoolError("The PDF staging owner is not valid.")
        self._scratch = scratch
        self._cancelled = cancelled
        self._progress = progress
        self._output_limit = output_limit
        self._lock = threading.Lock()
        self._closed = False
        self._paths = set()

    def _check(self):
        if self._closed or self._cancelled():
            raise PDFSpoolCancelled("The PDF export was cancelled.")

    def _new_file(self, prefix):
        self._check()
        fd, name = tempfile.mkstemp(prefix=prefix, dir=self._scratch)
        path = Path(name)
        with self._lock:
            if self._closed:
                os.close(fd)
                path.unlink(missing_ok=True)
                raise PDFSpoolCancelled("The PDF export was cancelled.")
            self._paths.add(path)
        return fd, path

    def _flate_image(self, image, path, *, alpha=False):
        compressor = zlib.compressobj(level=6)
        with open(path, "wb") as target:
            for top in range(0, image.height, 64):
                self._check()
                tile = image.crop((0, top, image.width, min(image.height, top + 64)))
                part = None
                try:
                    part = tile.getchannel("A") if alpha else tile.convert("RGB")
                    block = compressor.compress(part.tobytes())
                    if block:
                        target.write(block)
                finally:
                    if part is not None:
                        part.close()
                    tile.close()
            target.write(compressor.flush())
        self._check()

    def _add_bleed(self, image, bleed_px, *, preserve_alpha=False):
        # Match the existing local print geometry, but own and close every
        # temporary image so a 300-card attempt does not retain them.
        source = image.convert("RGB")
        width, height = source.size
        output = Image.new("RGB", (width + 2 * bleed_px, height + 2 * bleed_px), (0, 0, 0))
        alpha_source = alpha_output = None
        inset, pad = 4, bleed_px + 4
        span_w, span_h = width - 2 * inset, height - 2 * inset
        pieces = (
            ((inset,inset,inset+1,inset+1),(pad,pad),(0,0)),
            ((width-1-inset,inset,width-inset,inset+1),(pad,pad),(bleed_px+width-inset,0)),
            ((inset,height-1-inset,inset+1,height-inset),(pad,pad),(0,bleed_px+height-inset)),
            ((width-1-inset,height-1-inset,width-inset,height-inset),(pad,pad),(bleed_px+width-inset,bleed_px+height-inset)),
            ((inset,inset,width-inset,inset+1),(span_w,pad),(pad,0)),
            ((inset,height-1-inset,width-inset,height-inset),(span_w,pad),(pad,bleed_px+height-inset)),
            ((inset,inset,inset+1,height-inset),(pad,span_h),(0,pad)),
            ((width-1-inset,inset,width-inset,height-inset),(pad,span_h),(bleed_px+width-inset,pad)),
        )
        try:
            if preserve_alpha:
                # Resize alpha separately: Pillow's RGBA resize premultiplies
                # color and can change the existing edge RGB at low opacity.
                alpha_source = image.getchannel("A")
                alpha_output = Image.new("L", output.size)
            for box, size, position in pieces:
                self._check()
                piece = source.crop(box)
                scaled = None
                try:
                    scaled = piece.resize(size)
                    output.paste(scaled, position)
                finally:
                    if scaled is not None:
                        scaled.close()
                    piece.close()
                if alpha_source is not None:
                    piece = alpha_source.crop(box)
                    scaled = None
                    try:
                        scaled = piece.resize(size)
                        alpha_output.paste(scaled, position)
                    finally:
                        if scaled is not None:
                            scaled.close()
                        piece.close()
            output.paste(source, (bleed_px, bleed_px))
            if alpha_source is not None:
                alpha_output.paste(alpha_source, (bleed_px, bleed_px))
                output.putalpha(alpha_output)
            return output
        except BaseException:
            output.close()
            raise
        finally:
            if alpha_output is not None:
                alpha_output.close()
            if alpha_source is not None:
                alpha_source.close()
            source.close()

    def encode_front(self, tile_id, image, *, codec, border_px=0, bleed_px=0):
        """Encode exactly one completed private canvas into attempt-owned files."""
        from .pdf_builder import _with_cut_border

        if (type(tile_id) is not str or not tile_id or not isinstance(image, Image.Image)
                or image.size != (CARD_WIDTH, CARD_HEIGHT) or codec not in ("jpeg", "lossless")
                or type(border_px) is not int or border_px < 0
                or type(bleed_px) is not int or bleed_px < 0):
            raise PDFSpoolError("The completed PDF front is not valid.")
        self._check()
        pixel = image.convert("RGBA")
        prepared = None
        color_path = alpha_path = None
        try:
            # This digest records the exact finished painter pixels before any
            # codec/border/bleed transformation, independent of file metadata.
            digest = hashlib.sha256()
            for top in range(0, pixel.height, 64):
                self._check()
                tile = pixel.crop((0, top, pixel.width, min(pixel.height, top + 64)))
                try:
                    digest.update(tile.tobytes())
                finally:
                    tile.close()
            prepared = _with_cut_border(pixel, border_px) if border_px else pixel.copy()
            if bleed_px:
                extended = self._add_bleed(prepared, bleed_px, preserve_alpha=codec == "lossless")
                prepared.close()
                prepared = extended
            fd, color_path = self._new_file("color-")
            os.close(fd)
            if codec == "jpeg":
                rgb = prepared.convert("RGB")
                try:
                    with open(color_path, "wb") as output:
                        rgb.save(output, format="JPEG", quality=94, optimize=True)
                finally:
                    rgb.close()
                filter_name = "DCTDecode"
            else:
                rgba = prepared.convert("RGBA")
                try:
                    alpha = rgba.getchannel("A")
                    try:
                        needs_alpha = alpha.getextrema() != (255, 255)
                    finally:
                        alpha.close()
                    self._flate_image(rgba, color_path)
                    if needs_alpha:
                        fd, alpha_path = self._new_file("alpha-")
                        os.close(fd)
                        self._flate_image(rgba, alpha_path, alpha=True)
                finally:
                    rgba.close()
                filter_name = "FlateDecode"
            self._check()
            return EncodedFront(tile_id, prepared.width, prepared.height, color_path,
                                alpha_path, filter_name, digest.hexdigest())
        except BaseException:
            for path in (color_path, alpha_path):
                if path is not None:
                    path.unlink(missing_ok=True)
                    with self._lock:
                        self._paths.discard(path)
            raise
        finally:
            if prepared is not None:
                prepared.close()
            pixel.close()

    def assemble(self, fronts, ordered, options, *, back=None):
        """Write one completed file; return its path, length, digest and layout."""
        from .pdf_builder import PAPER_SIZES_MM, _registration_mark_rects, compute_layout

        self._check()
        if (type(fronts) is not tuple or not fronts or type(ordered) is not tuple or not ordered
                or type(options) is not dict or any(type(row) is not EncodedFront for row in fronts)
                or (back is not None and type(back) is not EncodedFront)):
            raise PDFSpoolError("The PDF assembly inputs are not valid.")
        records = list(fronts) + ([back] if back else [])
        if ((options.get("backMode") == "none") != (back is None)
                or options.get("pdfImageFormat") not in ("jpeg", "lossless")
                or any(record.filter_name != ("DCTDecode" if options["pdfImageFormat"] == "jpeg" else "FlateDecode")
                       for record in records)):
            raise PDFSpoolError("The PDF image format or back is not valid.")
        with self._lock:
            owned = set(self._paths)
        if (len({id(record) for record in records}) != len(records)
                or any(record.color_file not in owned or (record.alpha_file is not None and record.alpha_file not in owned)
                       or record.filter_name not in ("DCTDecode", "FlateDecode")
                       or type(record.width) is not int or record.width <= 0
                       or type(record.height) is not int or record.height <= 0 for record in records)):
            raise PDFSpoolError("The PDF image owner is not valid.")
        by_tile = {front.tile_id: front for front in fronts}
        if len(by_tile) != len(fronts) or any(
                type(row) is not tuple or len(row) != 2 or row[0] not in by_tile
                or type(row[1]) is not str or not row[1] for row in ordered):
            raise PDFSpoolError("The PDF copy order is not valid.")
        if (len({row[1] for row in ordered}) != len(ordered)
                or {row[0] for row in ordered} != set(by_tile)):
            raise PDFSpoolError("The PDF copy order is not valid.")
        fmt, scale, gap = options["format"], options["scale"], options["gap"]
        if fmt not in PAPER_SIZES_MM:
            raise PDFSpoolError("The PDF page format is not valid.")
        page_w, page_h = PAPER_SIZES_MM[fmt]
        cols, rows, card_w, card_h, start_x, start_top = compute_layout(
            page_w, page_h, scale / 100, gap, options["safetyMargin"], options["registrationMarks"])
        margin = max(SAFETY_MARGIN_MM if options["safetyMargin"] else 0,
                     REGISTRATION_MARGIN_MM if options["registrationMarks"] else 0)
        if (start_x < margin or start_top < margin
                or start_x + cols * card_w + (cols - 1) * gap > page_w - margin
                or start_top + rows * card_h + (rows - 1) * gap > page_h - margin):
            raise PDFSpoolError("The PDF layout does not fit the page.")
        per_page = cols * rows
        face_pages = [ordered[i:i + per_page] for i in range(0, len(ordered), per_page)]
        pages = [(chunk, side) for chunk in face_pages for side in (("front", "back") if back else ("front",))]
        next_id = 3
        image_ids = {}
        for record in records:
            color_id = next_id
            next_id += 1
            alpha_id = next_id if record.alpha_file else None
            next_id += bool(record.alpha_file)
            image_ids[id(record)] = (color_id, alpha_id)
        page_ids = []
        for _ in pages:
            page_ids.append((next_id, next_id + 1))
            next_id += 2
        fd, output_path = self._new_file("pdf-")
        pt = 72.0 / 25.4
        bleed_mm = BLEED_MM if options["bleed"] else 0
        mark_len = 3.0 if bleed_mm else 2.5
        offsets = [0] * next_id
        layout_pages = []
        try:
            with os.fdopen(fd, "wb") as file:
                out = _LimitedOutput(file, self._output_limit)
                out.write(b"%PDF-1.4\n%\xe2\xe3\xcf\xd3\n")
                def obj(number, data):
                    self._check()
                    offsets[number] = out.size
                    out.write(f"{number} 0 obj\n".encode("ascii"))
                    out.write(data)
                    out.write(b"\nendobj\n")
                def stream(number, dictionary, source_path):
                    self._check()
                    offsets[number] = out.size
                    size = source_path.stat().st_size
                    out.write(f"{number} 0 obj\n<< {dictionary} /Length {size} >>\nstream\n".encode("ascii"))
                    with open(source_path, "rb") as source:
                        while True:
                            self._check()
                            chunk = source.read(1024 * 1024)
                            if not chunk:
                                break
                            out.write(chunk)
                    out.write(b"\nendstream\nendobj\n")
                obj(1, b"<< /Type /Catalog /Pages 2 0 R >>")
                kids = " ".join(f"{page} 0 R" for page, _ in page_ids)
                obj(2, f"<< /Type /Pages /Count {len(pages)} /Kids [{kids}] >>".encode("ascii"))
                for record in records:
                    color_id, alpha_id = image_ids[id(record)]
                    smask = f" /SMask {alpha_id} 0 R" if alpha_id else ""
                    common = (f"/Type /XObject /Subtype /Image /Width {record.width} /Height {record.height} "
                              f"/BitsPerComponent 8 /ColorSpace /DeviceRGB /Filter /{record.filter_name}{smask}")
                    stream(color_id, common, record.color_file)
                    if alpha_id:
                        common = (f"/Type /XObject /Subtype /Image /Width {record.width} /Height {record.height} "
                                  "/BitsPerComponent 8 /ColorSpace /DeviceGray /Filter /FlateDecode")
                        stream(alpha_id, common, record.alpha_file)
                for page_number, ((chunk, side), (page_id, content_id)) in enumerate(zip(pages, page_ids)):
                    self._check()
                    used = []
                    for tile_id, _copy_id in chunk:
                        record = by_tile[tile_id] if side == "front" else back
                        if id(record) not in [id(item) for item in used]:
                            used.append(record)
                    resources = " ".join(f"/I{image_ids[id(record)][0]} {image_ids[id(record)][0]} 0 R" for record in used)
                    lines = []
                    if options["registrationMarks"]:
                        lines.append("0 0 0 rg")
                        for x, top, width, height in _registration_mark_rects(page_w, page_h):
                            lines.append("%s %s %s %s re f" % tuple(_number(v * pt) for v in
                                (x, page_h - top - height, width, height)))
                    slots = []
                    for index, (tile_id, copy_id) in enumerate(chunk):
                        self._check()
                        col = index % cols if side == "front" else cols - 1 - index % cols
                        row = index // cols
                        x = start_x + col * (card_w + gap)
                        y = page_h - start_top - row * (card_h + gap) - card_h
                        record = by_tile[tile_id] if side == "front" else back
                        image_id = image_ids[id(record)][0]
                        operands = tuple(_number(v * pt) for v in
                            (card_w + 2 * bleed_mm, card_h + 2 * bleed_mm, x - bleed_mm, y - bleed_mm))
                        lines.append("q %s 0 0 %s %s %s cm /I%d Do Q" % (*operands, image_id))
                        if options["cropMarks"]:
                            x0,y0,w,h,ml = (v * pt for v in (x,y,card_w,card_h,mark_len))
                            coords = ((x0-ml,y0,x0,y0),(x0,y0-ml,x0,y0),
                                      (x0+w,y0,x0+w+ml,y0),(x0+w,y0-ml,x0+w,y0),
                                      (x0-ml,y0+h,x0,y0+h),(x0,y0+h,x0,y0+h+ml),
                                      (x0+w,y0+h,x0+w+ml,y0+h),(x0+w,y0+h,x0+w,y0+h+ml))
                            lines.append("q 0.47 0.47 0.47 RG %s w" % _number(0.15*pt))
                            lines.extend("%s %s m %s %s l S" % tuple(_number(v) for v in line) for line in coords)
                            lines.append("Q")
                        slots.append({"copyId": copy_id, "row": row, "col": col})
                    content = _write_lines(lines)
                    obj(content_id, b"<< /Length " + str(len(content)).encode() + b" >>\nstream\n" + content + b"endstream")
                    box = f"[0 0 {_number(page_w*pt)} {_number(page_h*pt)}]"
                    obj(page_id, f"<< /Type /Page /Parent 2 0 R /MediaBox {box} /Resources << /XObject << {resources} >> >> /Contents {content_id} 0 R >>".encode("ascii"))
                    layout_pages.append({"side": side, "slots": slots})
                    self._progress("assemble", page_number + 1, len(pages))
                self._check()
                xref = out.size
                out.write(f"xref\n0 {next_id}\n0000000000 65535 f \n".encode("ascii"))
                for offset in offsets[1:]:
                    if offset <= 0 or offset > 9999999999:
                        raise PDFSpoolError("The PDF object table is not valid.")
                    out.write(f"{offset:010d} 00000 n \n".encode("ascii"))
                out.write(f"trailer\n<< /Size {next_id} /Root 1 0 R >>\nstartxref\n{xref}\n%%EOF\n".encode("ascii"))
                file.flush()
                result = {"path": output_path, "byteLength": out.size, "sha256": out.hexdigest(),
                          "layout": {"cols": cols, "rows": rows, "pages": layout_pages}}
            self._check()
            return result
        except BaseException:
            output_path.unlink(missing_ok=True)
            with self._lock:
                self._paths.discard(output_path)
            raise

    def close(self):
        """Only the settled attempt owner calls this, after joining workers/sends."""
        with self._lock:
            self._closed = True
            paths = tuple(self._paths)
        failure = None
        for path in paths:
            try:
                path.unlink(missing_ok=True)
                with self._lock:
                    self._paths.discard(path)
            except OSError as error:
                failure = failure or error
        if failure is not None:
            raise PDFSpoolError("PDF staging cleanup remains pending.") from failure
        return True
