"""Single-export coordinator. Inputs are already frozen and disk-owned.

Private WIP; the request owner retains this coordinator until its workers join.
"""
from __future__ import annotations

import concurrent.futures
import logging
import sys
import threading
from pathlib import Path

from PIL import Image

from . import assets, config, renderer
from .art_placement import ArtworkError, MAX_SOURCE_PIXELS, OriginalDecoderOwner, open_admitted_original, sniff_mime
from .pdf_builder import PAPER_SIZES_MM, _checked_plain, compute_layout
from .single_pdf_plan import SinglePDFError, prepare_pack, title_refusal
from .single_pdf_writer import PDFSpool, PDFSpoolCancelled, PDFSpoolError


_LOG = logging.getLogger(__name__)


def _release_local(actions, *, preserve_error):
    failure = None
    for label, release in actions:
        try:
            release()
        except Exception as error:
            if failure is None:
                failure = error
            _LOG.error("Could not close local PDF %s", label, exc_info=True)
    if failure is not None and not preserve_error:
        raise PDFSpoolError("A local PDF resource could not be closed.") from failure


class SinglePDFRun:
    def __init__(self, plan, originals, scratch: Path, cancelled: threading.Event, on_progress):
        self.plan, self.originals, self.scratch = plan, originals, scratch
        self.cancelled, self.on_progress = cancelled, on_progress
        self.spool = PDFSpool(scratch, cancelled=cancelled.is_set, progress=lambda *_: None)
        self._images = {}
        self._resources = None
        self._closed = False

    def check_cancelled(self):
        if self.cancelled.is_set():
            raise PDFSpoolCancelled("The PDF export was cancelled.")

    def _admit_headers(self):
        """Admit each distinct encoded original without decoding its pixels."""
        formats = {"image/jpeg": ("JPEG", "MPO"), "image/png": ("PNG",), "image/webp": ("WEBP",)}
        for ident, row in self.plan["originals"].items():
            self.check_cancelled()
            try:
                with open(self.originals[ident], "rb") as stream:
                    if sniff_mime(stream.read(12)) != row["mime"]:
                        raise ArtworkError("mime", ident)
                    stream.seek(0)
                    with Image.open(stream) as source:
                        if source.format not in formats[row["mime"]]:
                            raise ArtworkError("mime", ident)
                        width, height = source.size
                        if width <= 0 or height <= 0 or width * height > MAX_SOURCE_PIXELS:
                            raise ArtworkError("pixels", ident)
                        if source.format != "MPO" and (getattr(source, "is_animated", False)
                                or getattr(source, "n_frames", 1) > 1):
                            raise ArtworkError("animated", ident)
                        expected = (row["widthPx"], row["heightPx"])
                        if source.format == "PNG":
                            # Pillow's PNG getexif may load all pixels. Defer
                            # orientation proof to the actual decode instead.
                            if (width, height) not in (expected, expected[::-1]):
                                raise ArtworkError("dimensions", ident)
                        else:
                            orientation = source.getexif().get(274, 1)
                            upright = (height, width) if orientation in (5, 6, 7, 8) else (width, height)
                            if upright != expected:
                                raise ArtworkError("dimensions", ident)
            except PDFSpoolCancelled:
                raise
            except Exception as error:
                owners = self.plan["originalOwners"][ident]
                if owners:
                    front = owners[0]
                    raise SinglePDFError("missing-picture", "invalid", tileId=front["tileId"],
                        copyIds=list(front["copyIds"]), name=front["model"].get("name", ""),
                        attachmentId=ident) from error
                raise SinglePDFError("request", "invalid-custom-back") from error

    def _read_original(self, ident):
        self.check_cancelled()
        row = self.plan["originals"][ident]
        path = self.originals[ident]
        decoder = OriginalDecoderOwner()
        try:
            image = open_admitted_original(path, mime=row["mime"], width_px=row["widthPx"],
                                           height_px=row["heightPx"], owner=decoder)
            self.check_cancelled()
            return decoder, image
        except BaseException:
            _release_local((("original decoder", lambda: self._close_decoder(decoder)),), preserve_error=True)
            raise

    def _close_decoder(self, decoder):
        if decoder.close() is not True:
            raise PDFSpoolError("An original decoder is still closing.")

    def _front_original_ids(self, front):
        result = []
        for _role, ident in self.plan["artLayers"][front["tileId"]]:
            if ident not in result:
                result.append(ident)
        return result

    def _worker_count(self):
        # A straightforward fixed-size lane choice, not a memory-credit queue.
        # Full RGBA, transformed copy and encoded input can coexist per worker.
        maximum = 0
        for front in self.plan["fronts"]:
            estimate = 16 * 1024 * 1024
            for ident in self._front_original_ids(front):
                row = self.plan["originals"][ident]
                estimate += row["byteLength"] + 2 * row["widthPx"] * row["heightPx"] * 4
            maximum = max(maximum, estimate)
        if maximum > 384 * 1024 * 1024:
            return 1
        if maximum > 192 * 1024 * 1024:
            return 2
        if maximum > 96 * 1024 * 1024:
            return 3
        return 6

    def run(self):
        """Validate pack once, paint/encode concurrently, then spool one PDF."""
        self.check_cancelled()
        self._admit_headers()
        self.check_cancelled()
        images, fonts, variants = prepare_pack(self.plan, self.check_cancelled)
        self._images = images
        self._resources = renderer.PdfPainterResources(images, fonts)
        options, fronts = self.plan["options"], self.plan["fronts"]
        page_w, page_h = PAPER_SIZES_MM[options["format"]]
        _cols, _rows, card_w, _card_h, _x, _y = compute_layout(
            page_w, page_h, options["scale"] / 100, options["gap"], options["safetyMargin"], options["registrationMarks"])
        bleed = round((config.BLEED_MM / card_w) * config.CARD_WIDTH) if options["bleed"] else 0
        border = round((options["cutBorder"] / card_w) * config.CARD_WIDTH)

        def paint(front):
            self.check_cancelled()
            owners, decoded = [], {}
            canvas = None
            fit_refusal = False
            try:
                for ident in self._front_original_ids(front):
                    try:
                        owner, image = self._read_original(ident)
                    except PDFSpoolCancelled:
                        raise
                    except Exception as error:
                        raise SinglePDFError("missing-picture", "invalid", tileId=front["tileId"],
                            copyIds=list(front["copyIds"]), name=front["model"].get("name", ""), attachmentId=ident) from error
                    owners.append(owner); decoded[ident] = image
                canvas, fits, sources = self._resources.paint_front(front, self.plan["art"][front["tileId"]],
                    image_variants=variants[front["tileId"]], originals=decoded, check_cancelled=self.check_cancelled,
                    art_layers=self.plan["artLayers"][front["tileId"]])
                self.check_cancelled()
                encoded = self.spool.encode_front(front["tileId"], canvas, codec=options["pdfImageFormat"],
                                                   border_px=border, bleed_px=bleed)
                return ("front", encoded, fits, sources)
            except renderer.PdfFrontFitRequired as error:
                fit_refusal = True
                return ("fit", front, error.fits)
            except renderer.PdfFrontSourceUnavailable as error:
                if error.detail.get("reason") == "missing-picture":
                    raise SinglePDFError("missing-picture", error.failure, tileId=error.tile_id,
                        copyIds=list(error.copy_ids), name=error.card_name, attachmentId=error.asset_id) from error
                raise SinglePDFError("material", "required-asset-unavailable", issues=[{
                    "assetId":error.asset_id, "copyIds":list(error.copy_ids),
                    "failures":[{"variant":error.variant,"reason":error.failure}],"standardUsable":None}]) from error
            except renderer.OrdinaryTextUnavailable as error:
                refusal = title_refusal(error, front)
                if refusal is not None:
                    raise refusal from error
                raise
            finally:
                release = []
                if canvas is not None:
                    release.append(("canvas", canvas.close))
                for owner in reversed(owners):
                    release.append(("original decoder", lambda owner=owner: self._close_decoder(owner)))
                _release_local(release, preserve_error=fit_refusal or sys.exc_info()[0] is not None)

        results = [None] * len(fronts)
        fits_needed = []
        completed = 0
        pool = concurrent.futures.ThreadPoolExecutor(max_workers=self._worker_count(), thread_name_prefix="pf-pdf")
        futures = {}
        try:
            futures = {pool.submit(paint, front): index for index, front in enumerate(fronts)}
            for future in concurrent.futures.as_completed(futures):
                self.check_cancelled()
                index = futures[future]
                result = future.result()
                if result[0] == "fit":
                    front = result[1]
                    fits_needed.append((index, {"tileId":front["tileId"], "copyIds":list(front["copyIds"]),
                        "name":front["model"].get("name", ""),
                        "fits":[{"role":row["role"],"fit":_checked_plain(row["fit"])} for row in result[2]]}))
                else:
                    results[index] = result[1]
                    completed += 1
                    self.on_progress(completed, len(fronts))
        except BaseException:
            self.cancelled.set()
            for future in futures:
                future.cancel()
            raise
        finally:
            pool.shutdown(wait=True, cancel_futures=True)
        self.check_cancelled()
        if fits_needed:
            raise SinglePDFError("fit", "overflow", cards=[row for _, row in sorted(fits_needed)])

        back = None
        if options["backMode"] == "custom":
            owner = None
            rgb = resized = None
            try:
                owner, image = self._read_original(options["backAttachmentId"])
                rgb = image.convert("RGB")
                resized = rgb.resize((config.CARD_WIDTH, config.CARD_HEIGHT), Image.Resampling.LANCZOS)
                back = self.spool.encode_front("__back__", resized, codec=options["pdfImageFormat"],
                                               border_px=border, bleed_px=bleed)
            except PDFSpoolCancelled:
                raise
            except Exception as error:
                raise SinglePDFError("request", "invalid-custom-back") from error
            finally:
                release = []
                if resized is not None: release.append(("resized back", resized.close))
                if rgb is not None: release.append(("back", rgb.close))
                if owner is not None:
                    release.append(("back decoder", lambda: self._close_decoder(owner)))
                _release_local(release, preserve_error=sys.exc_info()[0] is not None)
        elif options["backMode"] != "none":
            asset_id = "back:" + options["backMode"]
            variant = ("standard" if self.plan["job"].policy == "all-standard" or asset_id in self.plan["job"].approved
                       else options["assetMode"]) if assets.is_paired(asset_id) else "shared"
            back = self.spool.encode_front("__back__", self._images[(asset_id, variant)], codec=options["pdfImageFormat"],
                                           border_px=border, bleed_px=bleed)
        ordered = tuple((run["tileId"], copy) for run in self.plan["runs"] for copy in run["copyIds"])
        return self.spool.assemble(tuple(results), ordered, options, back=back)

    def close(self):
        """Join is the caller's responsibility before releasing any shared image."""
        if self._closed:
            return True
        release = []
        if self._resources is not None:
            release.append(("shared painter", self._resources.close))
        for image in self._images.values():
            release.append(("pack image", image.close))
        release.append(("PDF spool", self.spool.close))
        try:
            _release_local(release, preserve_error=False)
        finally:
            self._resources = None
            self._images.clear()
            self._closed = True
        return True
