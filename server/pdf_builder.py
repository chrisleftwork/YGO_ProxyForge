from __future__ import annotations

import base64
import io
import math
import re
from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass
from typing import Any

from PIL import Image, ImageDraw
from reportlab.lib.units import mm
from reportlab.lib.utils import ImageReader
from reportlab.pdfgen import canvas as rl_canvas

from . import assets
from .art_placement import IMAGE_MIMES, MAX_SOURCE_BYTES, open_original
from .config import (
    BACK_FILES,
    BASE_CARD_H_MM,
    BASE_CARD_W_MM,
    BLEED_MM,
    CARD_HEIGHT,
    CARD_WIDTH,
    REGISTRATION_MARGIN_MM,
    SAFETY_MARGIN_MM,
    normalize_asset_mode,
)
from .renderer import (
    apply_bleed,
    composition_sources,
    decode_data_url_image,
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


def _decode_custom_back(data_url: str) -> Image.Image | None:
    """Decode a custom back, applying the checked original's orientation once."""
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
    approved: dict[str, frozenset[str]]  # {assetId: copy IDs}, for "mixed" only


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
        custom_back = _decode_custom_back(custom_back_data_url)
    if job:
        if back_mode == "custom" and custom_back is None:
            raise PdfRequestError("The custom card back could not be read.")
        if back_mode not in ("none", "custom") and back_mode not in BACK_FILES:
            raise PdfRequestError("Unknown card back.")

    models = [item.get("model") or {} for item in items]
    for model in models:
        validate_composition_model(model)
    # The card's own photo arrives as sealed bytes (a data URL). A job that cannot read them is a request
    # error that no quality choice can help, so it is found before any pack image is looked at. A blob: URL
    # is a browser handle the server can never open, so it is the same error. A catalog URL that cannot be
    # fetched keeps the old behaviour: render_card_image logs it and draws the card without art.
    photos: dict[str, Image.Image] = {}
    if job:
        for model in models:
            url = model.get("artworkUrl")
            if not isinstance(url, str):
                continue
            if url.startswith("blob:"):
                raise PdfRequestError("The photo of a card could not be read.")
            if url.startswith("data:image/") and url not in photos:
                photo = decode_data_url_image(url)
                if photo is None:
                    raise PdfRequestError("The photo of a card could not be read.")
                photos[url] = photo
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

    # Render unique cards in parallel
    def _render_one(model: dict[str, Any]) -> ImageReader:
        card = render_card_image(
            model, watermark, asset_mode, load=images.__getitem__, artwork=photos.get(model.get("artworkUrl"))
        )
        return _to_print_reader(card)

    with ThreadPoolExecutor(max_workers=6) as pool:
        front_readers = list(pool.map(_render_one, models))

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
