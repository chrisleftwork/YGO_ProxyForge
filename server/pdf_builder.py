from __future__ import annotations

import io
import math
from concurrent.futures import ThreadPoolExecutor
from typing import Any

from PIL import Image, ImageDraw
from reportlab.lib.units import mm
from reportlab.lib.utils import ImageReader
from reportlab.pdfgen import canvas as rl_canvas

from .config import (
    BACK_FILES,
    BASE_CARD_H_MM,
    BASE_CARD_W_MM,
    BLEED_MM,
    CARD_HEIGHT,
    CARD_WIDTH,
    REGISTRATION_MARGIN_MM,
    SAFETY_MARGIN_MM,
)
from .renderer import apply_bleed, decode_data_url_image, get_back_image, render_card_image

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
    items = payload.get("items") or []
    options = payload.get("options") or {}
    if not items:
        raise ValueError("No cards provided for PDF generation.")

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

    def _to_print_reader(img: Image.Image) -> ImageReader:
        """Draws the cut border, adds the bleed and encodes a card or back for the PDF."""
        if border_px > 0:
            img = _with_cut_border(img, border_px)
        if bleed_px > 0:
            img = apply_bleed(img, bleed_px)
        return _to_jpeg_reader(img, quality=94)

    # Render unique cards in parallel
    def _render_one(item: dict[str, Any]) -> ImageReader:
        model = item.get("model") or {}
        return _to_print_reader(render_card_image(model, watermark))

    with ThreadPoolExecutor(max_workers=6) as pool:
        front_readers = list(pool.map(_render_one, items))

    # Optional back image
    back_reader: ImageReader | None = None
    if back_mode in BACK_FILES:
        back_img = get_back_image(back_mode)
        if back_img is not None:
            back_reader = _to_print_reader(back_img)
    elif back_mode == "custom" and custom_back_data_url:
        back_img = decode_data_url_image(custom_back_data_url)
        if back_img is not None:
            back_img = back_img.convert("RGB").resize((CARD_WIDTH, CARD_HEIGHT), Image.Resampling.LANCZOS)
            back_reader = _to_print_reader(back_img)

    # Expand copies into flat list of item indices
    flat_slots: list[int] = []
    for idx, item in enumerate(items):
        qty = max(1, int(item.get("qty") or 1))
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
