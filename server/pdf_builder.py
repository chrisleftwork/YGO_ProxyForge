from __future__ import annotations

import io
from concurrent.futures import ThreadPoolExecutor
from typing import Any

from PIL import Image
from reportlab.lib.pagesizes import A4, letter
from reportlab.lib.units import mm
from reportlab.lib.utils import ImageReader
from reportlab.pdfgen import canvas as rl_canvas

from .config import BASE_CARD_H_MM, BASE_CARD_W_MM, BLEED_MM, CARD_HEIGHT, CARD_WIDTH
from .renderer import apply_bleed, decode_data_url_image, get_back_image, render_card_image

PAPER_SIZES = {
    "a4": A4,
    "letter": letter,
}
COLS = 3
ROWS = 3
CARDS_PER_PAGE = COLS * ROWS


def _to_jpeg_reader(img: Image.Image, quality: int = 92) -> ImageReader:
    buf = io.BytesIO()
    img.convert("RGB").save(buf, format="JPEG", quality=quality, optimize=True)
    buf.seek(0)
    return ImageReader(buf)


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


def build_deck_pdf(payload: dict[str, Any]) -> bytes:
    items = payload.get("items") or []
    options = payload.get("options") or {}
    if not items:
        raise ValueError("No cards provided for PDF generation.")

    fmt = options.get("format", "a4")
    page_w_pt, page_h_pt = PAPER_SIZES.get(fmt, A4)
    page_w_mm = page_w_pt / mm
    page_h_mm = page_h_pt / mm

    scale_pct = max(50.0, min(130.0, float(options.get("scale", 100))))
    scale_factor = scale_pct / 100.0
    card_w_mm = BASE_CARD_W_MM * scale_factor
    card_h_mm = BASE_CARD_H_MM * scale_factor
    gap_mm = max(0.0, float(options.get("gap", 1)))
    crop_marks = bool(options.get("cropMarks", True))
    bleed = bool(options.get("bleed", True))
    bleed_mm = BLEED_MM if bleed else 0.0
    bleed_px = round((bleed_mm / card_w_mm) * CARD_WIDTH) if bleed_mm > 0 else 0
    mark_len_mm = 3.0 if bleed_mm > 0 else 2.5

    watermark = options.get("watermark") or {}
    back_mode = options.get("backMode", "none")
    custom_back_data_url = options.get("customBackDataUrl") or ""

    grid_w_mm = COLS * card_w_mm + (COLS - 1) * gap_mm
    grid_h_mm = ROWS * card_h_mm + (ROWS - 1) * gap_mm
    start_x_mm = (page_w_mm - grid_w_mm) / 2.0
    start_top_y_mm = (page_h_mm - grid_h_mm) / 2.0

    # Render unique cards in parallel
    def _render_one(item: dict[str, Any]) -> ImageReader:
        model = item.get("model") or {}
        img = render_card_image(model, watermark)
        if bleed_px > 0:
            img = apply_bleed(img, bleed_px)
        return _to_jpeg_reader(img, quality=94)

    with ThreadPoolExecutor(max_workers=6) as pool:
        front_readers = list(pool.map(_render_one, items))

    # Optional back image
    back_reader: ImageReader | None = None
    if back_mode in ("proxyforge", "classic", "og"):
        back_img = get_back_image(back_mode)
        if back_img is not None:
            if bleed_px > 0:
                back_img = apply_bleed(back_img, bleed_px)
            back_reader = _to_jpeg_reader(back_img, quality=94)
    elif back_mode == "custom" and custom_back_data_url:
        back_img = decode_data_url_image(custom_back_data_url)
        if back_img is not None:
            back_img = back_img.convert("RGB").resize((CARD_WIDTH, CARD_HEIGHT), Image.Resampling.LANCZOS)
            if bleed_px > 0:
                back_img = apply_bleed(back_img, bleed_px)
            back_reader = _to_jpeg_reader(back_img, quality=94)

    # Expand copies into flat list of item indices
    flat_slots: list[int] = []
    for idx, item in enumerate(items):
        qty = max(1, int(item.get("qty") or 1))
        flat_slots.extend([idx] * qty)

    pdf_buf = io.BytesIO()
    c = rl_canvas.Canvas(pdf_buf, pagesize=(page_w_pt, page_h_pt), pageCompression=1)

    total_pages = (len(flat_slots) + CARDS_PER_PAGE - 1) // CARDS_PER_PAGE
    for page_idx in range(total_pages):
        if page_idx > 0:
            c.showPage()

        chunk = flat_slots[page_idx * CARDS_PER_PAGE : (page_idx + 1) * CARDS_PER_PAGE]
        for slot_idx, item_idx in enumerate(chunk):
            col = slot_idx % COLS
            row = slot_idx // COLS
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
                col = slot_idx % COLS
                mirrored_col = COLS - 1 - col
                row = slot_idx // COLS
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
