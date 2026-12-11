/**
 * PDF Exporter powered by jsPDF (UMD via CDN: window.jspdf.jsPDF)
 * - Supports A4 (210x297 mm) and Letter (215.9x279.4 mm)
 * - Centered 3x3 grid of 59x86 mm cards (scaled by user %)
 * - Configurable gap in mm and corner crop marks
 * - Duplex card backs (horizontally mirrored columns: col 0 <-> col 2)
 */

import { getBackImage } from './assets.js';
import { CARD_WIDTH, CARD_HEIGHT, renderCard } from './renderer.js';

const PAPER_SIZES_MM = {
  a4: { width: 210, height: 297 },
  letter: { width: 215.9, height: 279.4 },
};

const BASE_CARD_W_MM = 59;
const BASE_CARD_H_MM = 86;
const BLEED_MM = 0.5;
const COLS = 3;
const ROWS = 3;
const CARDS_PER_PAGE = COLS * ROWS;

/**
 * Converts a card canvas or image into a Data URL, optionally extending outer borders by bleedPx.
 */
function sourceToDataUrl(
  source,
  { width = CARD_WIDTH, height = CARD_HEIGHT, bleedPx = 0, mimeType = 'image/png', quality, fillBg = false } = {}
) {
  let srcCanvas = source;
  if (!(source instanceof HTMLCanvasElement) || source.width !== width || source.height !== height) {
    srcCanvas = document.createElement('canvas');
    srcCanvas.width = width;
    srcCanvas.height = height;
    const sctx = srcCanvas.getContext('2d');
    if (fillBg) {
      sctx.fillStyle = '#000000';
      sctx.fillRect(0, 0, width, height);
    }
    sctx.drawImage(source, 0, 0, width, height);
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
 * Generates and downloads the proxy PDF.
 * @param {Array<{ model: object, qty: number, canvas?: HTMLCanvasElement }>} deckItems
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
    cropMarks = true,
    bleed = true,
    backMode = 'none',
    customBackImage = null,
    watermark = { text: '', mode: 'none' },
  } = options;

  const paper = PAPER_SIZES_MM[format] || PAPER_SIZES_MM.a4;
  const scaleFactor = Math.max(50, Math.min(130, Number(scale) || 100)) / 100;
  const cardW = BASE_CARD_W_MM * scaleFactor;
  const cardH = BASE_CARD_H_MM * scaleFactor;
  const gapMm = Math.max(0, Number(gap) || 0);
  const bleedMm = bleed ? BLEED_MM : 0;
  const bleedPx = bleedMm > 0 ? Math.round((bleedMm / cardW) * CARD_WIDTH) : 0;
  const markLen = bleedMm > 0 ? 3 : 2.5;

  const gridW = COLS * cardW + (COLS - 1) * gapMm;
  const gridH = ROWS * cardH + (ROWS - 1) * gapMm;
  const startX = (paper.width - gridW) / 2;
  const startY = (paper.height - gridH) / 2;

  // Prepare unique card Data URLs (front)
  const frontDataUrls = new Map();
  const offscreenCanvas = document.createElement('canvas');

  for (let i = 0; i < deckItems.length; i++) {
    const item = deckItems[i];
    let sourceCanvas = item.canvas;
    if (!sourceCanvas || sourceCanvas.width !== CARD_WIDTH) {
      await renderCard(offscreenCanvas, item.model, watermark);
      sourceCanvas = offscreenCanvas;
    }
    frontDataUrls.set(i, sourceToDataUrl(sourceCanvas, { bleedPx, mimeType: 'image/png' }));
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
  if (backMode === 'proxyforge' || backMode === 'classic' || backMode === 'og') {
    const backImg = await getBackImage(backMode);
    if (backImg) {
      backDataUrl = sourceToDataUrl(backImg, { bleedPx, mimeType: 'image/jpeg', quality: 0.95, fillBg: true });
    }
  } else if (backMode === 'custom' && customBackImage) {
    backDataUrl = sourceToDataUrl(customBackImage, { bleedPx, mimeType: 'image/jpeg', quality: 0.95, fillBg: true });
  }

  const doc = new JsPDF({
    orientation: 'portrait',
    unit: 'mm',
    format: format === 'letter' ? 'letter' : 'a4',
    compress: true,
  });

  const totalFrontPages = Math.ceil(flatSlots.length / CARDS_PER_PAGE);

  for (let pageIdx = 0; pageIdx < totalFrontPages; pageIdx++) {
    if (pageIdx > 0) doc.addPage();
    if (onProgress) onProgress(pageIdx + 1, totalFrontPages);

    const slice = flatSlots.slice(
      pageIdx * CARDS_PER_PAGE,
      (pageIdx + 1) * CARDS_PER_PAGE
    );

    // Front page
    slice.forEach((itemIdx, slotIdx) => {
      const col = slotIdx % COLS;
      const row = Math.floor(slotIdx / COLS);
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

    // Duplex Back page (mirrored horizontally: col 0 <-> col 2)
    if (backDataUrl) {
      doc.addPage();
      slice.forEach((_, slotIdx) => {
        const col = slotIdx % COLS;
        const mirroredCol = COLS - 1 - col;
        const row = Math.floor(slotIdx / COLS);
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

