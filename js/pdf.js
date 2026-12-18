/**
 * PDF Exporter powered by jsPDF (window.jspdf.jsPDF, loaded from js/vendor/jspdf.umd.min.js)
 * - Paper sizes from A5 to A2, plus Letter, Legal and Tabloid
 * - Centered grid of 59x86 mm cards (scaled by user %), as many as fit on the sheet
 * - Configurable gap in mm and corner crop marks
 * - Duplex card backs (horizontally mirrored columns: first <-> last)
 * - Optional Siser Print & Cut registration marks, and an SVG cut file of the card outlines
 */

import {
  backSource,
  decodeImageBlob,
  loadArtworkImage,
  normalizeAssetMode,
  releaseObjectUrl,
  resolveSource,
  retryAssetSources,
  sourceVariants,
} from './assets.js';
import { CARD_WIDTH, CARD_HEIGHT, prepareCard } from './renderer.js';
import { compositionDrawPlan } from './model.js';

/**
 * The sources a card front draws, with the part each is (C05 draw plan, the renderer's own): in
 * requirement order, once each. Roles: frame, donor, marker, digit, border, attribute, stars,
 * icon, logo.
 */
function frontSources(model, watermark) {
  const plan = compositionDrawPlan(model, watermark);
  const out = [];
  const add = (assetId, role) => {
    if (assetId && !out.some((s) => s.assetId === assetId)) out.push({ assetId, role });
  };
  add(plan.frame, 'frame');
  add(plan.donor?.assetId, 'donor');
  for (const m of plan.markers) add(m.assetId, 'marker');
  add(plan.digit?.assetId, 'digit');
  add(plan.border, 'border');
  add(plan.attribute?.assetId, 'attribute');
  add(plan.stars?.assetId, 'stars');
  add(plan.spellTrapIcon, 'icon');
  add(plan.logo, 'logo');
  return out;
}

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


// ---- Browser PDF job adapter (C04 v1) ---------------------------------------------------------

/**
 * Every source a sealed job needs, once each, in print order: { assetId, copyIds, variants, role }
 * for each card front's sources (its C05 draw plan, as the renderer draws it) and the selected
 * back. copyIds lists every copy using the source, once, in print order.
 * @param {{ model: object, copyIds: string[] }[]} items in print order
 */
export function jobRequirements(items, watermark, backMode) {
  const byId = new Map();
  const add = (assetId, role, ids) => {
    let req = byId.get(assetId);
    if (!req) {
      req = { assetId, copyIds: [], variants: sourceVariants(assetId) ?? 'shared', role };
      byId.set(assetId, req);
    }
    for (const id of ids) if (!req.copyIds.includes(id)) req.copyIds.push(id);
  };
  for (const item of items) {
    for (const { assetId, role } of frontSources(item.model, watermark)) add(assetId, role, item.copyIds);
  }
  const back = backSource(backMode);
  if (back) add(back, 'back', items.flatMap((i) => i.copyIds));
  return [...byId.values()];
}

const abortError = () => Object.assign(new Error('PDF attempt abandoned'), { name: 'AbortError' });

/**
 * Lays out the fronts (one data URL per item, repeated qty times in order) and the back on jsPDF
 * pages, as exportDeckToPdf does, and returns the PDF as a Blob. Nothing is downloaded here.
 */
async function assemblePdf(JsPDF, fronts, backDataUrl, options, onProgress, signal) {
  const { paper, gapMm, cols, rows, cardW, cardH, startX, startY } = computeLayout(options);
  const cardsPerPage = cols * rows;
  const bleedMm = options.bleed ? BLEED_MM : 0;
  const markLen = bleedMm > 0 ? 3 : 2.5;
  const flatSlots = fronts.flatMap(({ dataUrl, qty }) => Array(Math.max(1, qty)).fill(dataUrl));
  const doc = new JsPDF({ orientation: 'portrait', unit: 'mm', format: [paper.width, paper.height], compress: true });
  const totalFrontPages = Math.ceil(flatSlots.length / cardsPerPage);
  for (let pageIdx = 0; pageIdx < totalFrontPages; pageIdx++) {
    // Large decks span many sheets. Let pending cancellation/input run between batches.
    if (pageIdx > 0 && pageIdx % 16 === 0) await new Promise((resolve) => setTimeout(resolve, 0));
    if (signal.aborted) throw abortError();
    if (pageIdx > 0) doc.addPage();
    onProgress?.(pageIdx + 1, totalFrontPages);
    if (options.registrationMarks) {
      doc.setFillColor(0, 0, 0);
      for (const [x, y, w, h] of registrationMarkRects(paper.width, paper.height)) doc.rect(x, y, w, h, 'F');
    }
    const slice = flatSlots.slice(pageIdx * cardsPerPage, (pageIdx + 1) * cardsPerPage);
    slice.forEach((dataUrl, slotIdx) => {
      const x = startX + (slotIdx % cols) * (cardW + gapMm);
      const y = startY + Math.floor(slotIdx / cols) * (cardH + gapMm);
      doc.addImage(dataUrl, 'PNG', x - bleedMm, y - bleedMm, cardW + 2 * bleedMm, cardH + 2 * bleedMm);
      if (options.cropMarks) drawCropMarks(doc, x, y, cardW, cardH, markLen);
    });
    if (backDataUrl) {
      doc.addPage();
      slice.forEach((_, slotIdx) => {
        const x = startX + (cols - 1 - (slotIdx % cols)) * (cardW + gapMm);
        const y = startY + Math.floor(slotIdx / cols) * (cardH + gapMm);
        doc.addImage(backDataUrl, 'JPEG', x - bleedMm, y - bleedMm, cardW + 2 * bleedMm, cardH + 2 * bleedMm);
        if (options.cropMarks) drawCropMarks(doc, x, y, cardW, cardH, markLen);
      });
    }
  }
  if (signal.aborted) throw abortError();
  const blob = doc.output('blob');
  if (totalFrontPages > 16) await new Promise((resolve) => setTimeout(resolve, 0));
  if (signal.aborted) throw abortError();
  return blob;
}

/**
 * The browser engine of a sealed PDF job: each attempt checks every source the job needs, in the
 * job's print order, under the attempt's policy, and either returns the whole PDF as a Blob or
 * the complete list of failures (with whether each failed Hi-Fi source's Lo-Fi file is usable).
 * It never downloads, saves or picks a policy (see js/pdf_job.js). It draws only from the job's
 * own inputs: frozen models, print options, photo and custom-back bytes.
 * @param {{ items: { model: object, qty: number, copyIds: string[], photo?: Blob }[],
 *   options: object, requirements: object[], onProgress?: (page: number, total: number) => void }} job
 *   options holds the print options, watermark, backMode, customBack (a Blob) and assetMode
 */
export function createBrowserPdfAdapter(job) {
  const assetMode = normalizeAssetMode(job.options.assetMode);

  async function assess(policy, approved, signal, onFirstFailure) {
    const issues = [];
    let reported = false;
    // Every distinct source at once (the browser bounds its own connections); results kept in order
    const checks = job.requirements.map(async (req) => {
      const { result } = await resolveSource(req.assetId, assetMode, policy, approved);
      if (signal.aborted) return null;
      if (result.drawn !== null) return null;
      const issue = { assetId: req.assetId, copyIds: [...req.copyIds], failures: result.failures, standardUsable: null };
      if (!reported && policy === 'requested' && issue.failures.some((f) => f.variant === 'lossless')) {
        reported = true;
        onFirstFailure?.(issue);
      }
      if (issue.failures.some((f) => f.variant === 'lossless')) {
        // For the disclosure only: is the matching Lo-Fi file usable?
        const lofi = await resolveSource(req.assetId, assetMode, 'all-standard');
        issue.standardUsable = lofi.result.drawn !== null;
        if (!issue.standardUsable) issue.failures = [...issue.failures, ...lofi.result.failures];
      }
      return issue;
    });
    for (const issue of await Promise.all(checks)) if (issue) issues.push(issue);
    if (signal.aborted) throw abortError();
    return issues;
  }

  async function capturedContent(urls, signal) {
    const items = [];
    for (const item of job.items) {
      let model = item.model;
      if (item.photo) {
        const url = URL.createObjectURL(item.photo);
        urls.push(url);
        model = { ...model, artworkUrl: url, artworkFallbackUrl: '' };
      } else if (model.artworkUrl?.startsWith('blob:')) {
        throw Object.assign(new Error('The photo of a card could not be read.'), { kind: 'request' });
      }
      // Generated Token data URLs are sealed content too, including when there is no upload.
      if (item.photo || model.artworkUrl?.startsWith('data:image/')) {
        const image = await loadArtworkImage(model.artworkUrl);
        if (!image || !(image.naturalWidth || image.width) || !(image.naturalHeight || image.height)) {
          throw Object.assign(new Error('The photo of a card could not be read.'), { kind: 'request' });
        }
      }
      if (signal.aborted) throw abortError();
      items.push({ ...item, model });
    }
    let customBack = null;
    if (job.options.backMode === 'custom') {
      try {
        if (job.options.customBack) customBack = await decodeImageBlob(job.options.customBack);
      } catch {
        // Invalid captured user content is outside source-quality consent.
      }
      if (!customBack || !(customBack.naturalWidth || customBack.width) || !(customBack.naturalHeight || customBack.height)) {
        throw Object.assign(new Error('The custom card back could not be read.'), { kind: 'request' });
      }
    }
    if (signal.aborted) throw abortError();
    return { items, customBack };
  }

  async function render(policy, approved, signal, { items, customBack }) {
    const JsPDF = window.jspdf?.jsPDF;
    if (!JsPDF) throw new Error('jsPDF library not loaded.');
    const options = job.options;
    const scaleW = computeLayout(options).cardW;
    const bleedPx = options.bleed ? Math.round((BLEED_MM / scaleW) * CARD_WIDTH) : 0;
    const borderPx = Math.round(((options.cutBorder || 0) / scaleW) * CARD_WIDTH);
    const fronts = [];
    const canvas = document.createElement('canvas');
    for (const [index, item] of items.entries()) {
      if (index > 0 && index % 16 === 0) await new Promise((resolve) => setTimeout(resolve, 0));
      if (signal.aborted) throw abortError();
      // The very sources checked for this attempt (kept by URL and generation); a source that
      // fails now rejects, and the whole candidate is dropped
      const draw = await prepareCard(item.model, options.watermark, assetMode, { policy, approved });
      if (signal.aborted) throw abortError();
      draw(canvas);
      fronts.push({ qty: item.qty, dataUrl: sourceToDataUrl(canvas, { bleedPx, borderPx, mimeType: 'image/png' }) });
    }
    let backDataUrl = null;
    const backId = backSource(options.backMode);
    const backOpts = { bleedPx, borderPx, mimeType: 'image/jpeg', quality: 0.95, fillBg: true };
    if (backId) {
      const { image } = await resolveSource(backId, assetMode, policy, approved);
      if (!image) throw Object.assign(new Error('Back changed during the attempt'), { name: 'PlanChanged' });
      backDataUrl = sourceToDataUrl(image, backOpts);
    } else if (options.backMode === 'custom') {
      backDataUrl = sourceToDataUrl(customBack, backOpts);
    }
    if (signal.aborted) throw abortError();
    return assemblePdf(JsPDF, fronts, backDataUrl, options, job.onProgress, signal);
  }

  return {
    async run({ attempt, policy, approved: approvedList, signal, onFirstFailure }) {
      const urls = [];
      try {
        // Check sealed content before the asset plan, so a content error cannot start the Hi-Fi clock.
        const content = await capturedContent(urls, signal);
        // A later attempt rechecks every required source. A previously healthy donor or
        // standard counterpart may have failed since the requested assessment.
        if (attempt > 0) retryAssetSources(job.requirements.map((req) => req.assetId));
        const approved = new Set((approvedList ?? []).map((a) => a.assetId));
        if (policy === 'mixed') {
          // Mixed prints only the disclosed plan: the current requested failures must be exactly
          // the approved set, each with a usable Lo-Fi file
          const current = await assess('requested', null, signal, null);
          const key = (list) =>
            JSON.stringify(list.map((i) => [i.assetId, [...i.copyIds].sort()]).sort((x, y) => (x[0] < y[0] ? -1 : 1)));
          const replaceable = current.every((i) => i.standardUsable === true && i.failures.every((f) => f.variant === 'lossless'));
          if (key(current) !== key(approvedList ?? []) || !replaceable) return { kind: 'plan-changed', issues: current };
        } else {
          const issues = await assess(policy, approved, signal, onFirstFailure);
          if (issues.length > 0) return { kind: 'issues', issues };
        }
        try {
          const blob = await render(policy, approved, signal, content);
          if (!(blob?.size > 0)) throw new Error('Empty PDF');
          return { kind: 'pdf', blob };
        } catch (err) {
          if (err?.name === 'AbortError') throw err;
          if (err?.name === 'AssetSourceError' || err?.name === 'LosslessAssetError' || err?.name === 'PlanChanged') {
            // A source changed between the check and the drawing: check again, never print partly
            const issues = await assess(policy === 'mixed' ? 'requested' : policy, approved, signal, null);
            return policy === 'mixed' ? { kind: 'plan-changed', issues } : { kind: 'issues', issues };
          }
          throw err;
        }
      } finally {
        for (const url of urls) releaseObjectUrl(url);
      }
    },
  };
}
