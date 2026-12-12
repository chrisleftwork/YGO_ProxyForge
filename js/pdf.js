/**
 * PDF Exporter powered by jsPDF (UMD via CDN: window.jspdf.jsPDF)
 * - Paper sizes from A5 to A2, plus Letter, Legal and Tabloid
 * - Centered grid of 59x86 mm cards (scaled by user %), as many as fit on the sheet
 * - Configurable gap in mm and corner crop marks
 * - Duplex card backs (horizontally mirrored columns: first <-> last)
 * - Optional Siser Print & Cut registration marks, and an SVG cut file of the card outlines
 */

import { BACK_FILES, getBackImage } from './assets.js';
import { CARD_WIDTH, CARD_HEIGHT, renderCard } from './renderer.js';

// Same table as PAPER_SIZES_MM in server/pdf_builder.py
const PAPER_SIZES_MM = {
  a5: { width: 148, height: 210 },
  a4: { width: 210, height: 297 },
  letter: { width: 215.9, height: 279.4 },
  legal: { width: 215.9, height: 355.6 },
  a3: { width: 297, height: 420 },
  tabloid: { width: 279.4, height: 431.8 },
  a2: { width: 420, height: 594 },
};

const BASE_CARD_W_MM = 59;
const BASE_CARD_H_MM = 86;
const BLEED_MM = 0.5;
const SAFETY_MARGIN_MM = 10;
// Keeps a 0.5 mm bleed 1 mm clear of the registration marks, which reach 6.5 mm into the sheet
const REGISTRATION_MARGIN_MM = 8;
export const CUT_BORDER_COLOR = '#1a1a1a';
// Corner radius of the card outlines in the cut file, at 100% scale
const CUT_CORNER_RADIUS_MM = 1;

/**
 * How many cards of size cardMm, gapMm apart, fit in spaceMm. Counted in whole micrometres so an
 * exact fit such as 5 × 54.28 + 4 × 2 = 279.4 mm is not lost to floating-point rounding: the space
 * is rounded down and the card and gap up, so a grid never comes out larger than the space.
 * _fit_count in server/pdf_builder.py does the same.
 */
function fitCount(spaceMm, cardMm, gapMm) {
  const space = Math.floor(spaceMm * 1000 + 1e-6);
  const card = Math.ceil(cardMm * 1000 - 1e-6);
  const gap = Math.ceil(gapMm * 1000 - 1e-6);
  return Math.max(1, Math.floor((space + gap) / (card + gap)));
}

/**
 * Lays out as many cards as fit on the sheet, as a grid centred on it.
 * compute_layout in server/pdf_builder.py does the same for the server export.
 */
export function computeLayout({ format, scale, gap, safetyMargin, registrationMarks }) {
  const paper = PAPER_SIZES_MM[format] || PAPER_SIZES_MM.a4;
  const scaleFactor = Math.max(70, Math.min(130, Number(scale) || 100)) / 100;
  const gapMm = Math.max(0, Number(gap) || 0);
  const cardW = BASE_CARD_W_MM * scaleFactor;
  const cardH = BASE_CARD_H_MM * scaleFactor;
  // The margins only shrink the area cards must fit in; the grid stays centred on the sheet
  const marginMm = Math.max(safetyMargin ? SAFETY_MARGIN_MM : 0, registrationMarks ? REGISTRATION_MARGIN_MM : 0);
  const cols = fitCount(paper.width - 2 * marginMm, cardW, gapMm);
  const rows = fitCount(paper.height - 2 * marginMm, cardH, gapMm);
  return {
    paper,
    gapMm,
    cols,
    rows,
    cardW,
    cardH,
    startX: (paper.width - (cols * cardW + (cols - 1) * gapMm)) / 2,
    startY: (paper.height - (rows * cardH + (rows - 1) * gapMm)) / 2,
  };
}

/**
 * Converts a card canvas or image into a Data URL, optionally drawing a cut border borderPx wide
 * just inside its edge, then extending outer borders by bleedPx.
 */
function sourceToDataUrl(
  source,
  {
    width = CARD_WIDTH,
    height = CARD_HEIGHT,
    bleedPx = 0,
    borderPx = 0,
    mimeType = 'image/png',
    quality,
    fillBg = false,
  } = {}
) {
  let srcCanvas = source;
  // The cut border is drawn on a copy, never on the card tile shown in the page
  if (borderPx > 0 || !(source instanceof HTMLCanvasElement) || source.width !== width || source.height !== height) {
    srcCanvas = document.createElement('canvas');
    srcCanvas.width = width;
    srcCanvas.height = height;
    const sctx = srcCanvas.getContext('2d');
    if (fillBg) {
      sctx.fillStyle = '#000000';
      sctx.fillRect(0, 0, width, height);
    }
    sctx.drawImage(source, 0, 0, width, height);
    if (borderPx > 0) {
      sctx.strokeStyle = CUT_BORDER_COLOR;
      sctx.lineWidth = borderPx;
      sctx.strokeRect(borderPx / 2, borderPx / 2, width - borderPx, height - borderPx);
    }
  }

  if (bleedPx <= 0) {
    return srcCanvas.toDataURL(mimeType, quality);
  }

  const outCanvas = document.createElement('canvas');
  outCanvas.width = width + 2 * bleedPx;
  outCanvas.height = height + 2 * bleedPx;
  const ctx = outCanvas.getContext('2d');

  if (fillBg) {
    ctx.fillStyle = '#000000';
    ctx.fillRect(0, 0, outCanvas.width, outCanvas.height);
  }

  // Sample slightly inset from the outer edge so rounded/anti-aliased corners never bleed transparent
  const inset = 4;
  const spanW = width - 2 * inset;
  const spanH = height - 2 * inset;
  const pad = bleedPx + inset;

  // 4 corners
  ctx.drawImage(srcCanvas, inset, inset, 1, 1, 0, 0, pad, pad);
  ctx.drawImage(srcCanvas, width - 1 - inset, inset, 1, 1, bleedPx + width - inset, 0, pad, pad);
  ctx.drawImage(srcCanvas, inset, height - 1 - inset, 1, 1, 0, bleedPx + height - inset, pad, pad);
  ctx.drawImage(
    srcCanvas,
    width - 1 - inset,
    height - 1 - inset,
    1,
    1,
    bleedPx + width - inset,
    bleedPx + height - inset,
    pad,
    pad
  );

  // 4 edges
  ctx.drawImage(srcCanvas, inset, inset, spanW, 1, pad, 0, spanW, pad);
  ctx.drawImage(srcCanvas, inset, height - 1 - inset, spanW, 1, pad, bleedPx + height - inset, spanW, pad);
  ctx.drawImage(srcCanvas, inset, inset, 1, spanH, 0, pad, pad, spanH);
  ctx.drawImage(srcCanvas, width - 1 - inset, inset, 1, spanH, bleedPx + width - inset, pad, pad, spanH);

  // Card face centered
  ctx.drawImage(srcCanvas, bleedPx, bleedPx, width, height);

  return outCanvas.toDataURL(mimeType, quality);
}

/**
 * Draws subtle corner crop marks around a card rectangle.
 */
function drawCropMarks(doc, x, y, w, h, markLen = 2.5) {
  doc.setDrawColor(120, 120, 120);
  doc.setLineWidth(0.15);

  // Top-left
  doc.line(x - markLen, y, x, y);
  doc.line(x, y - markLen, x, y);
  // Top-right
  doc.line(x + w, y, x + w + markLen, y);
  doc.line(x + w, y - markLen, x + w, y);
  // Bottom-left
  doc.line(x - markLen, y + h, x, y + h);
  doc.line(x, y + h, x, y + h + markLen);
  // Bottom-right
  doc.line(x + w, y + h, x + w + markLen, y + h);
  doc.line(x + w, y + h, x + w, y + h + markLen);
}

/**
 * The eight bars of Leonardo Design Studio's Page Marks for Siser Print & Cut, as [x, y, width, height]
 * in mm from the top-left of the sheet (_registration_mark_rects in server/pdf_builder.py).
 * Measured from LDS's own PDF output by the MTGProxyPrinter-Siser project (bigntazt), branch siser-dev:
 * https://github.com/bigntazt/MTGProxyPrinter-Siser/blob/siser-dev/doc/architecture/siser-page-marks.md
 */
export function registrationMarkRects(width, height) {
  return [
    [6, 5.5, 13, 1],
    [5.5, 6, 1, 13],
    [width - 19, 5.5, 13, 1],
    [width - 6.5, 6, 1, 13],
    [6, height - 6.5, 13, 1],
    [5.5, height - 19, 1, 13],
    [width - 19, height - 6.5, 13, 1],
    [width - 6.5, height - 19, 1, 13],
  ];
}

/**
 * Generates and downloads the proxy PDF.
 * @param {Array<{ model: object, qty: number, tileCanvas?: () => (HTMLCanvasElement | null) }>} deckItems
 *   tileCanvas gives a canvas that shows the card of model drawn in full, or null when none does:
 *   the card is then drawn from model
 * @param {object} options
 * @param {(page: number, totalPages: number) => void} [onProgress]
 */
export async function exportDeckToPdf(deckItems, options, onProgress) {
  const JsPDF = window.jspdf?.jsPDF;
  if (!JsPDF) {
    throw new Error('jsPDF library not loaded.');
  }

  const {
    format = 'a4',
    scale = 100,
    gap = 1,
    safetyMargin = false,
    cutBorder = 0,
    cropMarks = true,
    bleed = true,
    registrationMarks = false,
    backMode = 'none',
    customBackImage = null,
    watermark = { text: '', mode: 'none' },
  } = options;

  const { paper, gapMm, cols, rows, cardW, cardH, startX, startY } = computeLayout({
    format,
    scale,
    gap,
    safetyMargin,
    registrationMarks,
  });
  const cardsPerPage = cols * rows;
  const bleedMm = bleed ? BLEED_MM : 0;
  const bleedPx = bleedMm > 0 ? Math.round((bleedMm / cardW) * CARD_WIDTH) : 0;
  const markLen = bleedMm > 0 ? 3 : 2.5;
  const borderPx = Math.round((cutBorder / cardW) * CARD_WIDTH);

  // Prepare unique card Data URLs (front)
  const frontDataUrls = new Map();
  const offscreenCanvas = document.createElement('canvas');

  for (let i = 0; i < deckItems.length; i++) {
    const item = deckItems[i];
    // Asked for right before it is read: a tile can be drawn again while other cards are drawn
    let sourceCanvas = item.tileCanvas?.() ?? null;
    if (!sourceCanvas || sourceCanvas.width !== CARD_WIDTH) {
      await renderCard(offscreenCanvas, item.model, watermark);
      sourceCanvas = offscreenCanvas;
    }
    frontDataUrls.set(i, sourceToDataUrl(sourceCanvas, { bleedPx, borderPx, mimeType: 'image/png' }));
  }

  // Expand copies into flat list of item indices
  const flatSlots = [];
  deckItems.forEach((item, idx) => {
    const qty = Math.max(1, item.qty || 1);
    for (let c = 0; c < qty; c++) {
      flatSlots.push(idx);
    }
  });

  if (flatSlots.length === 0) return;

  // Prepare back Data URL if needed
  let backDataUrl = null;
  if (Object.hasOwn(BACK_FILES, backMode)) {
    const backImg = await getBackImage(backMode);
    if (backImg) {
      backDataUrl = sourceToDataUrl(backImg, {
        bleedPx,
        borderPx,
        mimeType: 'image/jpeg',
        quality: 0.95,
        fillBg: true,
      });
    }
  } else if (backMode === 'custom' && customBackImage) {
    backDataUrl = sourceToDataUrl(customBackImage, {
      bleedPx,
      borderPx,
      mimeType: 'image/jpeg',
      quality: 0.95,
      fillBg: true,
    });
  }

  const doc = new JsPDF({
    orientation: 'portrait',
    unit: 'mm',
    format: [paper.width, paper.height],
    compress: true,
  });

  const totalFrontPages = Math.ceil(flatSlots.length / cardsPerPage);

  for (let pageIdx = 0; pageIdx < totalFrontPages; pageIdx++) {
    if (pageIdx > 0) doc.addPage();
    if (onProgress) onProgress(pageIdx + 1, totalFrontPages);

    if (registrationMarks) {
      doc.setFillColor(0, 0, 0);
      for (const [x, y, w, h] of registrationMarkRects(paper.width, paper.height)) {
        doc.rect(x, y, w, h, 'F');
      }
    }

    const slice = flatSlots.slice(
      pageIdx * cardsPerPage,
      (pageIdx + 1) * cardsPerPage
    );

    // Front page
    slice.forEach((itemIdx, slotIdx) => {
      const col = slotIdx % cols;
      const row = Math.floor(slotIdx / cols);
      const x = startX + col * (cardW + gapMm);
      const y = startY + row * (cardH + gapMm);

      const dataUrl = frontDataUrls.get(itemIdx);
      doc.addImage(
        dataUrl,
        'PNG',
        x - bleedMm,
        y - bleedMm,
        cardW + 2 * bleedMm,
        cardH + 2 * bleedMm
      );

      if (cropMarks) {
        drawCropMarks(doc, x, y, cardW, cardH, markLen);
      }
    });

    // Duplex Back page (mirrored horizontally: first column <-> last column)
    if (backDataUrl) {
      doc.addPage();
      slice.forEach((_, slotIdx) => {
        const col = slotIdx % cols;
        const mirroredCol = cols - 1 - col;
        const row = Math.floor(slotIdx / cols);
        const x = startX + mirroredCol * (cardW + gapMm);
        const y = startY + row * (cardH + gapMm);

        doc.addImage(
          backDataUrl,
          'JPEG',
          x - bleedMm,
          y - bleedMm,
          cardW + 2 * bleedMm,
          cardH + 2 * bleedMm
        );

        if (cropMarks) {
          drawCropMarks(doc, x, y, cardW, cardH, markLen);
        }
      });
    }
  }

  const timestamp = new Date().toISOString().slice(0, 10);
  doc.save(`ygo-edison-proxies-${timestamp}.pdf`);
}

/**
 * SVG path data of a closed rectangle outline with corners of radius r (square corners at r = 0).
 */
function outlinePath(x, y, w, h, r) {
  const n = (v) => v.toFixed(3);
  const arc = (endX, endY) => (r > 0 ? ` A${n(r)} ${n(r)} 0 0 1 ${n(endX)} ${n(endY)}` : '');
  return (
    `M${n(x + r)} ${n(y)} H${n(x + w - r)}${arc(x + w, y + r)} V${n(y + h - r)}${arc(x + w - r, y + h)}` +
    ` H${n(x + r)}${arc(x, y + h - r)} V${n(y + r)}${arc(x + r, y)} Z`
  );
}

/**
 * Downloads the cut file for the current settings: an SVG in mm with the page outline, then the trim
 * outline of every card position of a full front sheet. It holds only plain closed paths, for Leonardo
 * Design Studio's "Artwork Only" import.
 */
export function downloadCutFile(options) {
  const { paper, gapMm, cols, rows, cardW, cardH, startX, startY } = computeLayout(options);
  const radius = CUT_CORNER_RADIUS_MM * (cardW / BASE_CARD_W_MM);
  const pathAttrs = 'fill="none" stroke="#000" stroke-width="0.1"';
  const w = paper.width.toFixed(3);
  const h = paper.height.toFixed(3);
  const lines = [
    `<svg xmlns="http://www.w3.org/2000/svg" width="${w}mm" height="${h}mm" viewBox="0 0 ${w} ${h}">`,
    `  <path id="page" d="${outlinePath(0, 0, paper.width, paper.height, 0)}" ${pathAttrs}/>`,
  ];
  for (let row = 0; row < rows; row++) {
    for (let col = 0; col < cols; col++) {
      const x = startX + col * (cardW + gapMm);
      const y = startY + row * (cardH + gapMm);
      lines.push(`  <path d="${outlinePath(x, y, cardW, cardH, radius)}" ${pathAttrs}/>`);
    }
  }
  lines.push('</svg>', '');

  const url = URL.createObjectURL(new Blob([lines.join('\n')], { type: 'image/svg+xml' }));
  const a = document.createElement('a');
  const timestamp = new Date().toISOString().slice(0, 10);
  a.href = url;
  a.download = `ygo-edison-proxies-cut-${timestamp}.svg`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 5000);
}

