/**
 * Browser PDF layout and checked image preparation. App exports use binary
 * image streams; callers without a format keep the jsPDF adapter behavior.
 * - Paper sizes from A5 to A2, plus Letter, Legal and Tabloid
 * - Centered grid of 59x86 mm cards (scaled by user %), as many as fit on the sheet
 * - Configurable gap in mm and corner crop marks
 * - Duplex card backs (horizontally mirrored columns: first <-> last)
 * - Optional Siser Print & Cut registration marks, and an SVG cut file of the card outlines
 */

import {
  AssetSourceError,
  assessCheckedSharedSource,
  backSource,
  decodeImageBlob,
  loadArtworkImage,
  loadCheckedLosslessAuthority,
  normalizeAssetMode,
  prepareCheckedImageSource,
  prepareCheckedOriginalImage,
  releaseObjectUrl,
  resolveSource,
  retryAssetSources,
  sourceVariants,
  sourcePath,
  variantFor,
} from './assets.js';
import { pdfPictureOwners } from './art_placement.js';
import { CARD_WIDTH, CARD_HEIGHT, prepareCard } from './renderer.js';
import * as checkedRenderer from './renderer.js';
import { artworkTrimSourceId, compositionDrawPlan, nameRecipeProviderMatches } from './model.js';
import { checkedMixedMatches, checkedQualityIssues, checkedQualityVariants } from './pdf_job.js';
import { createRasterPdf, encodePdfRaster } from './pdf_raster.js';
import { normalizePdfImageFormat } from './settings.js';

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
  add(artworkTrimSourceId(plan.border), 'border');
  add(plan.effectBorder, 'border');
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

/** A lost or restored output context invalidates the raster owned by this preparation. */
function watchPdfCanvas(canvas) {
  let invalid = false;
  const invalidate = () => { invalid = true; };
  const release = () => {
    canvas.removeEventListener?.('contextlost', invalidate);
    canvas.removeEventListener?.('contextrestored', invalidate);
  };
  try {
    canvas.addEventListener?.('contextlost', invalidate);
    canvas.addEventListener?.('contextrestored', invalidate);
    const ctx = canvas.getContext('2d');
    const assertCurrent = () => {
      if (invalid || !ctx || ctx.isContextLost?.()) {
        invalid = true;
        throw new Error('PDF output canvas context unavailable');
      }
    };
    assertCurrent();
    return { ctx, assertCurrent, release };
  } catch (error) {
    release();
    throw error;
  }
}

/**
 * Encodes a card canvas or image, optionally drawing a cut border borderPx wide
 * just inside its edge, then extending outer borders by bleedPx. The caller can retain the
 * currentness check of its completed front through the final encoding.
 */
async function encodeCardRaster(
  source,
  {
    width = CARD_WIDTH,
    height = CARD_HEIGHT,
    bleedPx = 0,
    borderPx = 0,
    mimeType = 'image/png',
    quality,
    fillBg = false,
    assertSourceCurrent,
    imageFormat,
    signal,
  } = {}
) {
  const watches = [];
  const watch = (canvas) => {
    const owner = watchPdfCanvas(canvas);
    watches.push(owner);
    return owner.ctx;
  };
  const assertCurrent = () => {
    assertSourceCurrent?.();
    for (const owner of watches) owner.assertCurrent();
  };
  const encode = async (canvas) => {
    assertCurrent();
    if (imageFormat !== undefined) {
      const raster = await encodePdfRaster(canvas, imageFormat, signal);
      assertCurrent();
      return raster;
    }
    const dataUrl = canvas.toDataURL(mimeType, quality);
    assertCurrent();
    const prefix = `data:${mimeType};base64,`;
    if (typeof dataUrl !== 'string' || !dataUrl.startsWith(prefix) || dataUrl.length === prefix.length) {
      throw new Error('PDF output image could not be encoded');
    }
    return dataUrl;
  };
  try {
    let srcCanvas = source;
    if (source instanceof HTMLCanvasElement && !assertSourceCurrent) watch(source);
    assertCurrent();
    // The cut border is drawn on a copy, never on the card tile shown in the page
    if (borderPx > 0 || !(source instanceof HTMLCanvasElement) || source.width !== width || source.height !== height) {
      srcCanvas = document.createElement('canvas');
      srcCanvas.width = width;
      srcCanvas.height = height;
      const sctx = watch(srcCanvas);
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
      assertCurrent();
    }

    if (bleedPx <= 0) {
      return await encode(srcCanvas);
    }

    const outCanvas = document.createElement('canvas');
    outCanvas.width = width + 2 * bleedPx;
    outCanvas.height = height + 2 * bleedPx;
    const ctx = watch(outCanvas);
    assertCurrent();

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

    return await encode(outCanvas);
  } finally {
    for (const owner of watches) owner.release();
  }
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

function checkedFrontSources(front) {
  return [...front.front.imageEntries, ...front.front.titleSharedEntries,
    ...front.ordinary.sourceEntries.map(({ assetId }) => ({ assetId, role: 'font' }))];
}

/** The controller's source list for the accepted checked click, including shared text material. */
export function checkedJobRequirements(projection) {
  const fronts = new Map(projection.fronts.map((front) => [front.tileId, front]));
  const expected = new Map();
  const copies = new Set();
  const add = (assetId, role, copyIds) => {
    if (!expected.has(assetId)) {
      const kind = assetId.startsWith('font:') ? 'font' : assetId.startsWith('frame:') ? 'frame' : 'render';
      const variants = sourceVariants(assetId);
      if (!variants && kind !== 'font' && assetId !== 'name-recipes') throw new TypeError('Unknown checked PDF requirement');
      expected.set(assetId, { kind, role: kind === 'font' ? 'font' : role, variants: variants ?? 'shared', copyIds: [] });
    }
    expected.get(assetId).copyIds.push(...copyIds);
  };
  for (const run of projection.runs) {
    const front = fronts.get(run.tileId);
    if (!front || !run.copyIds.length) throw new TypeError('Missing checked PDF run owner');
    for (const id of run.copyIds) {
      if (typeof id !== 'string' || !id || copies.has(id)) throw new TypeError('Invalid checked PDF copy owner');
      copies.add(id);
    }
    const seen = new Set();
    for (const { assetId, role } of checkedFrontSources(front)) {
      if (!seen.has(assetId)) add(assetId, role, run.copyIds);
      seen.add(assetId);
    }
  }
  const back = backSource(projection.art.backMode);
  if (back) add(back, 'back', [...copies]);
  if (expected.size !== projection.requirements.length) throw new TypeError('Incomplete checked PDF requirements');
  const ids = [...expected.keys()];
  return Object.freeze(projection.requirements.map(({ requirement, copyIds }, index) => {
    const assetId = requirement.id;
    const source = expected.get(assetId);
    if (ids[index] !== assetId || source.kind !== requirement.kind || !sameCopies(copyIds, source.copyIds)) {
      throw new TypeError('Checked PDF source copy coverage differs from its plan');
    }
    return Object.freeze({ assetId, copyIds: Object.freeze([...copyIds]), variants: source.variants, role: source.role });
  }));
}

function sameCopies(left, right) {
  if (!Array.isArray(left) || !Array.isArray(right) || left.length !== right.length) return false;
  for (let index = 0; index < right.length; index += 1) {
    if (!Object.hasOwn(left, index) || !Object.hasOwn(right, index) || left[index] !== right[index]) return false;
  }
  return true;
}

function sameCheckedRequirements(left, right) {
  return Array.isArray(left) && left.length === right.length && right.every((req, index) => {
    const given = left[index];
    return given?.assetId === req.assetId && given.role === req.role && given.variants === req.variants &&
      sameCopies(given.copyIds, req.copyIds);
  });
}

function checkedVariant(assetId, requested, policy, approvedIds) {
  return variantFor(assetId, policy === 'all-standard' || (policy === 'mixed' && approvedIds.has(assetId))
    ? 'standard' : requested);
}

const failureReasons = new Set(['missing', 'load', 'decode', 'invalid', 'timeout']);

/** Validate the producer's exact retained result for one registered file.
 * Only the immutable click owner may establish a read failure or supply its
 * verified bytes, including the alternate path from its pinned declaration. */
function assertQualityRead(row, req, requirement, variant) {
  const expected = requirement.files?.[0];
  const path = expected?.path ?? `assets/${sourcePath(req.assetId, variant)}`;
  if (!row || !Object.isFrozen(row) || row.assetId !== req.assetId || row.variant !== variant ||
      Reflect.ownKeys(row).length !== 6 || !['assetId', 'copyIds', 'variant', 'path', 'identity', 'reason'].every((key) => {
        const descriptor = Object.getOwnPropertyDescriptor(row, key);
        return descriptor?.enumerable && Object.hasOwn(descriptor, 'value');
      }) ||
      row.path !== path || !Object.isFrozen(row.copyIds) || !sameCopies(row.copyIds, req.copyIds)) {
    throw new TypeError('Checked quality read differs from its accepted source');
  }
  if (row.reason !== null) {
    if (!failureReasons.has(row.reason) || row.identity !== null) throw new TypeError('Invalid checked source read failure');
    return;
  }
  const identity = row.identity;
  if (!identity || !Object.isFrozen(identity) || identity.id !== req.assetId || identity.kind !== requirement.kind ||
      Reflect.ownKeys(identity).length !== 5 || !['kind', 'id', 'version', 'path', 'sha256'].every((key) => {
        const descriptor = Object.getOwnPropertyDescriptor(identity, key);
        return descriptor?.enumerable && Object.hasOwn(descriptor, 'value');
      }) ||
      identity.path !== path || typeof identity.version !== 'string' || !identity.version ||
      typeof identity.sha256 !== 'string' || !/^[0-9a-f]{64}$/.test(identity.sha256) ||
      (requirement.version !== undefined && identity.version !== requirement.version) ||
      (expected && (identity.version !== requirement.version || identity.sha256 !== expected.sha256))) {
    throw new TypeError('Checked quality read has no exact verified identity');
  }
}

function assertQualityMaterial(material, checkedInput, projection, requirements, assetMode, authority) {
  if (!Object.isFrozen(material) || material.jobId !== checkedInput.jobId || material.attempt !== checkedInput.attempt ||
      material.policy !== checkedInput.policy || material.snapshotId !== checkedInput.snapshotId ||
      material.fronts !== projection.fronts || material.runs !== projection.runs ||
      material.requirements !== projection.requirements || !Object.isFrozen(material.art) ||
      JSON.stringify(material.art.plan) !== JSON.stringify(projection.art.plan) ||
      JSON.stringify(material.art.record) !== JSON.stringify(projection.art.record) ||
      !sameCopies(material.art.originalIds, projection.art.originalIds) ||
      material.art.pdfPicturesOnly !== projection.art.pdfPicturesOnly ||
      material.art.backMode !== projection.art.backMode || material.art.backAttachmentId !== projection.art.backAttachmentId) {
    throw new TypeError('Checked quality material is outside its accepted projection');
  }
  assertQualityReadPlan(material, requirements, assetMode, authority);
}

function assertMasterExpectation(authority, declarationSha256, identity, req, requirement) {
  if (!authority || !authority.matches(declarationSha256, identity) ||
      identity.id !== req.assetId || identity.kind !== requirement.kind ||
      (requirement.version !== undefined && identity.version !== requirement.version)) {
    throw new TypeError('Checked optional lossless expectation unavailable');
  }
}

/** Every paired master, including a failed read, must have an authenticated
 * optional expectation. The expectation is kept apart from available bytes. */
function assertQualityReadPlan(material, requirements, assetMode, authority) {
  if (!Object.isFrozen(material) || !Array.isArray(material.reads) || !Object.isFrozen(material.reads) ||
      !Array.isArray(material.entries) || !Object.isFrozen(material.entries) ||
      typeof material.assertCurrent !== 'function' || typeof material.copyBytes !== 'function' ||
      typeof material.copyOriginal !== 'function' || !Object.isFrozen(material.art)) {
    throw new TypeError('Incomplete checked quality material');
  }
  material.assertCurrent();
  let index = 0;
  let masterIndex = 0;
  const entries = [];
  const paired = assetMode === 'lossless' ? requirements.filter((req) => req.variants === 'paired') : [];
  if (paired.length && (!authority || material.declarationSha256 !== authority.declarationSha256 ||
      !Array.isArray(material.losslessExpectations) || !Object.isFrozen(material.losslessExpectations) ||
      material.losslessExpectations.length !== paired.length)) {
    throw new TypeError('Incomplete optional lossless authority');
  }
  for (const [i, req] of requirements.entries()) {
    const requirement = material.requirements[i].requirement;
    let master;
    for (const variant of checkedQualityVariants(req, assetMode)) {
      if (!Object.hasOwn(material.reads, index)) throw new TypeError('Missing checked quality read');
      const row = material.reads[index++];
      assertQualityRead(row, req, requirement, variant);
      if (variant === 'lossless') {
        if (!Object.hasOwn(material.losslessExpectations, masterIndex)) throw new TypeError('Missing lossless expectation');
        master = material.losslessExpectations[masterIndex++];
        assertMasterExpectation(authority, material.declarationSha256, master, req, requirement);
        if (row.identity && (!authority.matches(material.declarationSha256, row.identity) ||
            row.identity.version !== master.version || row.identity.sha256 !== master.sha256)) {
          throw new TypeError('Retained lossless identity differs from optional expectation');
        }
      }
      if (variant === 'standard' && master && row.identity && row.identity.version !== master.version) {
        throw new TypeError('Paired base version differs from optional expectation');
      }
      if (row.identity) entries.push(row.identity);
    }
  }
  if (index !== material.reads.length || entries.length !== material.entries.length ||
      entries.some((entry, i) => !Object.hasOwn(material.entries, i) || entry !== material.entries[i]) ||
      new Set(entries).size !== entries.length) {
    throw new TypeError('Checked quality material has incomplete read coverage');
  }
}

async function checkedQualityAuthority(requirements, assetMode, assertCurrent) {
  if (assetMode !== 'lossless' || !requirements.some((req) => req.variants === 'paired')) return null;
  const authority = await loadCheckedLosslessAuthority();
  assertCurrent();
  if (!authority) throw new Error('Optional lossless authority unavailable');
  return authority;
}

/** Independently decode every retained available source and the selected
 * original artwork/back. No source request or alternate cache is made here. */
async function assessCheckedQuality(material, signal, assertCurrent, onFailure) {
  const checks = [];
  for (const row of material.reads) {
    assertCurrent();
    let reason = row.reason;
    if (reason === null) {
      try {
        if (sourceVariants(row.assetId)) {
          const image = await prepareCheckedImageSource(material, row.assetId, row.variant, signal, row.identity);
          let primaryError;
          try {
            assertCurrent();
            image.assertCurrent();
          } catch (error) {
            primaryError = error;
            throw error;
          } finally {
            disposeCheckedWork([() => image.release()], primaryError, 'Checked quality image cleanup failed');
          }
        } else {
          const recipe = await assessCheckedSharedSource(material, row.identity, signal);
          if (row.assetId === 'name-recipes' && !nameRecipeProviderMatches(recipe)) {
            throw new AssetSourceError(row.assetId, [{ variant: 'shared', reason: 'invalid' }]);
          }
        }
      } catch (error) {
        // A retired preparation may still own a failed disposer. Its
        // currentness error must not replace or classify that cleanup error.
        if (typeof error?.retryCleanup === 'function') throw error;
        assertCurrent();
        if (!(error instanceof AssetSourceError) || error.assetId !== row.assetId || error.failures.length !== 1 ||
            error.failures[0].variant !== row.variant || !failureReasons.has(error.failures[0].reason)) throw error;
        reason = error.failures[0].reason;
      }
    }
    assertCurrent();
    if (reason !== null && row.variant === 'lossless') onFailure(row, reason);
    checks.push(Object.freeze({ assetId: row.assetId, copyIds: row.copyIds, variant: row.variant, reason }));
  }
  const backAttachmentId = material.art.backMode === 'custom' ? material.art.backAttachmentId : null;
  for (const id of pdfPictureOwners(material.art.plan, backAttachmentId).keys()) {
    assertCurrent();
    const image = await prepareCheckedOriginalImage(material, id, signal);
    let primaryError;
    try {
      assertCurrent();
      image.assertCurrent();
    } catch (error) {
      primaryError = error;
      throw error;
    } finally {
      disposeCheckedWork([() => image.release()], primaryError, 'Checked quality original cleanup failed');
    }
  }
  assertCurrent();
  return Object.freeze(checks);
}

/** Restore is a view, so a genuine failed Hi-Fi source may use its verified
 * standard counterpart with a warning. This plan never grants PDF consent.
 * The host supplies its retained checked stage (both variants, actual failure
 * rows, and original custody) and owns the selected material and installation. */
export async function prepareCheckedRestoreRecovery(material, assetMode, signal) {
  const requested = normalizeAssetMode(assetMode);
  const assertCurrent = () => {
    if (signal?.aborted) throw abortError();
    material.assertCurrent();
  };
  if (!Object.isFrozen(material) || typeof material.assertCurrent !== 'function' ||
      !Array.isArray(material.fronts) || !Object.isFrozen(material.fronts) ||
      !Array.isArray(material.requirements) || !Object.isFrozen(material.requirements) ||
      !Object.isFrozen(material.art) || !Object.isFrozen(material.art?.plan) ||
      !Array.isArray(material.art.plan.copies) || !Object.isFrozen(material.art.plan.copies)) {
    throw new TypeError('Missing checked restore quality owner');
  }
  assertCurrent();
  const tileCopies = new Map(material.fronts.map((front) => [front.tileId, { front, copyIds: [] }]));
  if (tileCopies.size !== material.fronts.length) throw new TypeError('Duplicate checked restore front');
  // Use the actual stage's ordered physical copies, including noncontiguous
  // copies of the same tile. Derive the same C04 closure as the PDF click.
  const runs = material.art.plan.copies.map((copy) => {
    const tile = tileCopies.get(copy.tileId);
    if (!tile || copy.editGroupId !== tile.front.editGroupId) throw new TypeError('Checked restore copy owner mismatch');
    tile.copyIds.push(copy.copyId);
    return { tileId: copy.tileId, copyIds: [copy.copyId] };
  });
  for (const { front, copyIds } of tileCopies.values()) {
    if (!Object.isFrozen(front) || !Object.isFrozen(front.copyIds) || !front.copyIds.length ||
        !sameCopies(front.copyIds, copyIds)) throw new TypeError('Incomplete checked restore copies');
  }
  const requirements = checkedJobRequirements({ fronts: material.fronts, runs,
    requirements: material.requirements, art: material.art });
  const authority = await checkedQualityAuthority(requirements, requested, assertCurrent);
  assertQualityReadPlan(material, requirements, requested, authority);
  const checks = await assessCheckedQuality(material, signal, assertCurrent, () => {});
  const issues = checkedQualityIssues(requirements, requested, 'requested', checks);
  if (issues.some((issue) => issue.standardUsable !== true ||
      issue.failures.length !== 1 || issue.failures[0].variant !== 'lossless')) {
    assertCurrent();
    return Object.freeze({ kind: 'blocked', requested, issues, assertCurrent });
  }
  const paired = requirements.filter((req) => req.variants === 'paired');
  const policy = issues.length === 0 ? 'requested' : issues.length === paired.length ? 'all-standard' : 'mixed';
  // These rows are a view composition selection, never a PDF approval.
  const approved = Object.freeze(policy === 'mixed' ? issues.map(({ assetId, copyIds }) =>
    Object.freeze({ assetId, copyIds })) : []);
  const approvedIds = new Set(approved.map(({ assetId }) => assetId));
  const entries = Object.freeze(requirements.map(({ assetId }) => {
    const selected = checkedVariant(assetId, requested, policy, approvedIds);
    const identity = material.reads.find((row) => row.assetId === assetId && row.variant === selected)?.identity;
    if (!identity) throw new TypeError('Missing checked restore selected identity');
    return identity;
  }));
  const byIssue = new Map(issues.map((issue) => [issue.assetId, issue]));
  assertCurrent();
  return Object.freeze({
    kind: 'ready', requested, policy, approved, entries, issues, assertCurrent,
    /** Validate only actual successful paint receipts from the exact selected
     * view. Report fallback failures outside the card pixels to the host. */
    frontResults(front, layer) {
      assertCurrent();
      const selected = layer?.material;
      if (!material.fronts.includes(front) || layer?.front !== front || !selected || !Object.isFrozen(selected) ||
          selected.entries !== entries || selected.fronts !== material.fronts ||
          selected.requirements !== material.requirements || selected.art !== material.art ||
          selected.policy !== policy || selected.declarationSha256 !== material.declarationSha256 ||
          typeof layer.assertCurrent !== 'function') throw new TypeError('Checked restore paint owner mismatch');
      layer.assertCurrent();
      const sources = new Map(checkedFrontSources(front).map(({ assetId, role }) => [assetId, role]));
      const receipts = layer.sourceResults;
      if (!Array.isArray(receipts) || !Object.isFrozen(receipts) || receipts.length !== sources.size) {
        throw new TypeError('Incomplete checked restore paint results');
      }
      const seen = new Set();
      const results = Object.freeze(receipts.map((receipt, index) => {
        if (!Object.hasOwn(receipts, index) || !receipt || !Object.isFrozen(receipt) ||
            !sources.has(receipt.assetId) || seen.has(receipt.assetId) ||
            receipt.drawn !== checkedVariant(receipt.assetId, requested, policy, approvedIds) ||
            !Array.isArray(receipt.failures) || !Object.isFrozen(receipt.failures) || receipt.failures.length !== 0) {
          throw new TypeError('Checked restore paint differs from selected view');
        }
        seen.add(receipt.assetId);
        const fallback = receipt.drawn === 'standard' && requested === 'lossless';
        const issue = byIssue.get(receipt.assetId);
        if (fallback && !issue) throw new TypeError('Checked restore fallback lacks actual failure');
        return Object.freeze({ assetId: receipt.assetId, copyIds: front.copyIds, requested, drawn: receipt.drawn,
          failures: fallback ? issue.failures : Object.freeze([]) });
      }));
      if (seen.size !== sources.size) throw new TypeError('Incomplete checked restore painted sources');
      layer.assertCurrent();
      assertCurrent();
      return Object.freeze({ results, quality: Object.freeze(results.map((result) =>
        Object.freeze({ ...result, role: sources.get(result.assetId) }))) });
    },
  });
}

/** Retain only failed disposers for another cleanup attempt, including any
 * separately owned cleanup attached to the preparation's original error. */
function disposeCheckedWork(disposers, primary, message) {
  const pending = new Set(disposers);
  const dispose = () => {
    const failures = [];
    for (const release of pending) {
      try {
        release();
        pending.delete(release);
      } catch (error) {
        failures.push(error);
      }
    }
    if (failures.length) throw new AggregateError(failures, message);
  };
  try {
    dispose();
  } catch (cleanup) {
    if (typeof primary?.retryCleanup === 'function') pending.add(primary.retryCleanup);
    const failure = new AggregateError(primary ? [primary, cleanup] : [cleanup], message);
    failure.retryCleanup = dispose;
    throw failure;
  }
}

const abortError = () => Object.assign(new Error('PDF attempt abandoned'), { name: 'AbortError' });

/**
 * Lays out an encoded front per tile, ordered copies and the shared back.
 * The adapter returns the complete PDF as a Blob.
 */
async function assemblePdf(JsPDF, writer, fronts, backRaster, options, onProgress, signal) {
  const { paper, gapMm, cols, rows, cardW, cardH, startX, startY } = computeLayout(options);
  const cardsPerPage = cols * rows;
  const bleedMm = options.bleed ? BLEED_MM : 0;
  const markLen = bleedMm > 0 ? 3 : 2.5;
  const flatSlots = fronts.flatMap(({ raster, qty }) => Array(Math.max(1, qty)).fill(raster));
  const doc = writer ?? new JsPDF({ orientation: 'portrait', unit: 'mm', format: [paper.width, paper.height], compress: true });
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
    slice.forEach((raster, slotIdx) => {
      const x = startX + (slotIdx % cols) * (cardW + gapMm);
      const y = startY + Math.floor(slotIdx / cols) * (cardH + gapMm);
      doc.addImage(raster, 'PNG', x - bleedMm, y - bleedMm, cardW + 2 * bleedMm, cardH + 2 * bleedMm);
      if (options.cropMarks) drawCropMarks(doc, x, y, cardW, cardH, markLen);
    });
    if (backRaster) {
      doc.addPage();
      slice.forEach((_, slotIdx) => {
        const x = startX + (cols - 1 - (slotIdx % cols)) * (cardW + gapMm);
        const y = startY + Math.floor(slotIdx / cols) * (cardH + gapMm);
        doc.addImage(backRaster, 'JPEG', x - bleedMm, y - bleedMm, cardW + 2 * bleedMm, cardH + 2 * bleedMm);
        if (options.cropMarks) drawCropMarks(doc, x, y, cardW, cardH, markLen);
      });
    }
  }
  if (signal.aborted) throw abortError();
  const output = writer ? await doc.output() : { blob: doc.output('blob') };
  if (totalFrontPages > 16) await new Promise((resolve) => setTimeout(resolve, 0));
  if (signal.aborted) {
    output.release?.();
    throw abortError();
  }
  return output;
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
  // App exports supply a persisted format. Existing adapter callers that
  // omit it keep their encoded-front/back convention.
  const imageFormat = job.options.imageFormat === undefined ? undefined : normalizePdfImageFormat(job.options.imageFormat);
  const printOptions = Object.freeze({ ...job.options, imageFormat });
  if (job.checkedOutputVersion !== undefined && job.checkedOutputVersion !== 2) {
    throw new TypeError('Unknown checked PDF output version');
  }

  async function runChecked({ jobId, attempt, policy, approved, signal, checkedInput, onFirstFailure }) {
    if (!checkedInput || checkedInput.jobId !== jobId || checkedInput.attempt !== attempt ||
        checkedInput.signal !== signal || checkedInput.policy !== policy ||
        JSON.stringify(checkedInput.approved) !== JSON.stringify(approved)) {
      throw new TypeError('Missing checked PDF attempt owner');
    }
    checkedInput.assertCurrent();
    const projection = checkedInput.projection();
    const requirements = checkedJobRequirements(projection);
    if (projection.runs !== checkedInput.runs || projection.runs.length !== job.items.length ||
        projection.art.backMode !== job.options.backMode || !sameCheckedRequirements(job.requirements, requirements)) {
      throw new TypeError('Checked PDF requirements do not match the sealed job');
    }
    const frontsByTile = new Map(projection.fronts.map((front) => [front.tileId, front]));
    const copiesByTile = new Map(projection.fronts.map((front) => [front.tileId, []]));
    const copies = new Set();
    if (frontsByTile.size !== projection.fronts.length) throw new TypeError('Duplicate checked PDF front');
    for (const [index, run] of projection.runs.entries()) {
      const item = job.items[index];
      const front = frontsByTile.get(run.tileId);
      if (!front || front.editGroupId !== run.editGroupId || run.index !== index ||
          !sameCopies(item.copyIds, run.copyIds) || item.qty !== run.copyIds.length || item.qty <= 0 ||
          JSON.stringify(front.model) !== JSON.stringify(item.model)) {
        throw new TypeError('Checked PDF run does not match its sealed copies');
      }
      for (const id of run.copyIds) {
        if (copies.has(id)) throw new TypeError('Duplicate checked PDF copy');
        copies.add(id);
        copiesByTile.get(run.tileId).push(id);
      }
    }
    for (const front of projection.fronts) {
      if (!sameCopies(front.copyIds, copiesByTile.get(front.tileId))) throw new TypeError('Incomplete checked PDF front copies');
    }
    const supportsAssessment = typeof checkedInput.prepareQualityMaterial === 'function';
    if (!['requested', 'all-standard', 'mixed'].includes(policy) || !Array.isArray(approved) ||
        (policy === 'mixed' ? assetMode !== 'lossless' || !approved.length : approved.length !== 0)) {
      throw new TypeError('Invalid checked PDF quality plan');
    }
    if (policy !== 'requested' && !supportsAssessment) throw new Error('Checked PDF quality assessment unavailable');
    if (typeof checkedRenderer.prepareCheckedFront !== 'function') {
      throw new TypeError('Checked PDF front composition unavailable');
    }
    const JsPDF = window.jspdf?.jsPDF;
    if (imageFormat === undefined && !JsPDF) throw new Error('jsPDF library not loaded.');
    // Each checked attempt reads its own verified material. Keep the live source generations intact.
    let material;
    let qualityMaterial;
    let qualityChecks;
    let writer;
    let output;
    let handedOff = false;
    let attemptError;
    const release = () => {
      try { checkedInput.release(); }
      finally { output?.release?.(); }
    };
    const assertCurrent = () => {
      if (signal.aborted) throw abortError();
      checkedInput.assertCurrent();
      qualityMaterial?.assertCurrent();
      material?.assertCurrent();
    };
    const approvedIds = new Set(approved.map((row) => row.assetId));
    const candidate = (sourceResults) => Object.freeze({ version: 2, jobId, attempt, policy,
      snapshotId: checkedInput.snapshotId, requirements, qualityChecks, sourceResults, assertCurrent, release });
    try {
      if (supportsAssessment) {
        const authority = await checkedQualityAuthority(requirements, assetMode, assertCurrent);
        let reported = false;
        const earlyReadFailures = new Map();
        const onFailure = (row, reason) => {
          assertCurrent();
          if (policy !== 'requested' || reported || row.variant !== 'lossless') return;
          reported = true;
          onFirstFailure?.(Object.freeze({ assetId: row.assetId, copyIds: row.copyIds,
            failures: Object.freeze([Object.freeze({ variant: 'lossless', reason })]), standardUsable: null }));
        };
        qualityMaterial = await checkedInput.prepareQualityMaterial({
          onReadFailure(row, proof) {
            assertCurrent();
            const index = requirements.findIndex((req) => req.assetId === row?.assetId);
            if (index < 0 || !checkedQualityVariants(requirements[index], assetMode).includes(row.variant)) {
              throw new TypeError('Unknown checked quality failure');
            }
            assertQualityRead(row, requirements[index], projection.requirements[index].requirement, row.variant);
            if (row.reason === null) throw new TypeError('Successful source reported as a failure');
            const expected = row.variant === 'lossless' ? proof?.identity : null;
            if (row.variant === 'lossless') {
              assertMasterExpectation(authority, proof?.declarationSha256, expected,
                requirements[index], projection.requirements[index].requirement);
            }
            earlyReadFailures.set(row, expected);
            onFailure(row, row.reason);
          },
        });
        assertQualityMaterial(qualityMaterial, checkedInput, projection, requirements, assetMode, authority);
        if ([...earlyReadFailures].some(([row, identity]) => !qualityMaterial.reads.includes(row) ||
            (identity && !qualityMaterial.losslessExpectations.some((master) =>
              master.id === identity.id && master.version === identity.version && master.sha256 === identity.sha256)))) {
          throw new TypeError('Checked quality read failure changed during assessment');
        }
        qualityChecks = await assessCheckedQuality(qualityMaterial, signal, assertCurrent, onFailure);
        const issues = checkedQualityIssues(requirements, assetMode, policy === 'all-standard' ? policy : 'requested', qualityChecks);
        if (policy === 'mixed' ? !checkedMixedMatches(requirements, issues, approved) : issues.length > 0) {
          assertCurrent();
          const result = { kind: policy === 'mixed' ? 'plan-changed' : 'issues', issues, checked: candidate() };
          handedOff = true;
          return result;
        }
      }
      material = await checkedInput.prepareMaterial();
      assertCurrent();
      if (material.jobId !== jobId || material.attempt !== attempt || material.policy !== policy ||
          material.snapshotId !== checkedInput.snapshotId || material.fronts !== projection.fronts ||
          material.runs !== projection.runs || material.requirements !== projection.requirements ||
          material.art.pdfPicturesOnly !== projection.art.pdfPicturesOnly ||
          material.art.backMode !== job.options.backMode || material.art.backAttachmentId !== projection.art.backAttachmentId) {
        throw new TypeError('Checked PDF material is outside its accepted projection');
      }
      if (qualityMaterial) {
        const selected = requirements.map(({ assetId }) => qualityMaterial.reads.find((row) =>
          row.assetId === assetId && row.variant === checkedVariant(assetId, assetMode, policy, approvedIds))?.identity);
        if (material.art !== qualityMaterial.art || material.declarationSha256 !== qualityMaterial.declarationSha256 ||
            !Array.isArray(material.entries) ||
            !Object.isFrozen(material.entries) || selected.length !== material.entries.length ||
            selected.some((identity, i) => !identity || identity !== material.entries[i])) {
          throw new TypeError('Checked PDF selected material differs from its assessed bytes');
        }
      }
      const options = printOptions;
      const { cardW: scaleW, paper } = computeLayout(options);
      if (imageFormat !== undefined) writer = await createRasterPdf(paper, signal);
      const bleedPx = options.bleed ? Math.round((BLEED_MM / scaleW) * CARD_WIDTH) : 0;
      const borderPx = Math.round(((options.cutBorder || 0) / scaleW) * CARD_WIDTH);
      const encoded = new Map();
      const drawnSources = new Map();
      for (const front of projection.fronts) {
        assertCurrent();
        const canvas = document.createElement('canvas');
        canvas.width = CARD_WIDTH;
        canvas.height = CARD_HEIGHT;
        const target = watchPdfCanvas(canvas);
        let prepared;
        let primaryError;
        const isTargetCurrent = (actualFront, actualMaterial, actualCanvas) => {
          if (actualFront !== front || actualMaterial !== material || actualCanvas !== canvas) return false;
          assertCurrent();
          target.assertCurrent();
          return canvas.width === CARD_WIDTH && canvas.height === CARD_HEIGHT;
        };
        try {
          prepared = await checkedRenderer.prepareCheckedFront(front, material, { assetMode, policy, approved, signal });
          if (prepared?.front !== front || prepared.material !== material ||
              typeof prepared.assertCurrent !== 'function' || typeof prepared.paintTo !== 'function' ||
              typeof prepared.release !== 'function') throw new TypeError('Checked PDF front owner mismatch');
          const assertSourceCurrent = () => {
            if (!isTargetCurrent(front, material, canvas)) throw new Error('Checked PDF front changed');
            prepared.assertCurrent();
          };
          assertSourceCurrent();
          await prepared.paintTo(canvas, isTargetCurrent);
          assertSourceCurrent();
          const expectedSources = new Set(checkedFrontSources(front).map(({ assetId }) => assetId));
          const sourceResults = prepared.sourceResults;
          if (!Array.isArray(sourceResults) || !Object.isFrozen(sourceResults) || sourceResults.length !== expectedSources.size) {
            throw new TypeError('Checked PDF front source results are incomplete');
          }
          for (const [index, result] of sourceResults.entries()) {
            if (!Object.hasOwn(sourceResults, index) || !result || !Object.isFrozen(result) ||
                !expectedSources.delete(result.assetId) ||
                result.drawn !== checkedVariant(result.assetId, assetMode, policy, approvedIds) ||
                !Array.isArray(result.failures) || !Object.isFrozen(result.failures) || result.failures.length !== 0) {
              throw new TypeError('Checked PDF front source results are incomplete');
            }
            drawnSources.set(result.assetId, result.drawn);
          }
          if (expectedSources.size !== 0) throw new TypeError('Checked PDF front source results are incomplete');
          const raster = await encodeCardRaster(canvas, { bleedPx, borderPx, imageFormat, signal, assertSourceCurrent });
          encoded.set(front.tileId, writer ? await writer.storeImage(raster) : raster);
          assertSourceCurrent();
        } catch (error) {
          primaryError = error;
          throw error;
        } finally {
          const disposers = [() => target.release()];
          if (typeof prepared?.release === 'function') disposers.unshift(() => prepared.release());
          disposeCheckedWork(disposers, primaryError, 'Checked PDF front cleanup failed');
        }
      }
      let backRaster = null;
      const backId = backSource(options.backMode);
      if (backId || options.backMode === 'custom') {
        const back = backId
          ? await prepareCheckedImageSource(material, backId, checkedVariant(backId, assetMode, policy, approvedIds), signal)
          : await prepareCheckedOriginalImage(material, material.art.backAttachmentId, signal);
        let backError;
        try {
          if (backId) {
            if (back.assetId !== backId || back.material !== material ||
                back.variant !== checkedVariant(backId, assetMode, policy, approvedIds) ||
                !material.entries.includes(back.identity)) throw new TypeError('Checked PDF back source mismatch');
            drawnSources.set(backId, back.variant);
          }
          backRaster = await encodeCardRaster(back.image, { bleedPx, borderPx, imageFormat, signal,
            mimeType: 'image/jpeg', quality: 0.95, fillBg: true,
            assertSourceCurrent() { assertCurrent(); back.assertCurrent(); } });
          if (writer) backRaster = await writer.storeImage(backRaster);
        } catch (error) {
          backError = error;
          throw error;
        } finally {
          disposeCheckedWork([() => back.release()], backError, 'Checked PDF back cleanup failed');
        }
      }
      assertCurrent();
      const fronts = projection.runs.map((run) => ({ qty: run.copyIds.length, raster: encoded.get(run.tileId) }));
      output = await assemblePdf(JsPDF, writer, fronts, backRaster, options, job.onProgress, signal);
      assertCurrent();
      if (!(output.blob?.size > 0)) throw new Error('Empty checked PDF');
      if (drawnSources.size !== requirements.length) throw new TypeError('Incomplete checked PDF drawn sources');
      const sourceResults = Object.freeze(requirements.map(({ assetId, copyIds }) => {
        const drawn = drawnSources.get(assetId);
        if (!drawn) throw new TypeError('Missing checked PDF drawn source');
        return Object.freeze({ assetId, copyIds, drawn });
      }));
      const checked = candidate(sourceResults);
      handedOff = true;
      return { kind: 'pdf', blob: output.blob, retainBlob: output.retainBlob, checked };
    } catch (error) {
      attemptError = error;
      throw error;
    } finally {
      if (!handedOff) {
        await writer?.discard().catch((error) => console.warn('[PDF] Staging cleanup failed:', error));
        disposeCheckedWork([release], attemptError, 'Checked PDF attempt cleanup failed');
      }
    }
  }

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
    if (imageFormat === undefined && !JsPDF) throw new Error('jsPDF library not loaded.');
    const options = printOptions;
    const { cardW: scaleW, paper } = computeLayout(options);
    const writer = imageFormat === undefined ? null : await createRasterPdf(paper, signal);
    try {
      const bleedPx = options.bleed ? Math.round((BLEED_MM / scaleW) * CARD_WIDTH) : 0;
      const borderPx = Math.round(((options.cutBorder || 0) / scaleW) * CARD_WIDTH);
      const fronts = [];
      const canvas = document.createElement('canvas');
      const target = watchPdfCanvas(canvas);
      try {
        for (const [index, item] of items.entries()) {
          if (index > 0 && index % 16 === 0) await new Promise((resolve) => setTimeout(resolve, 0));
          if (signal.aborted) throw abortError();
          target.assertCurrent();
          // The very sources checked for this attempt (kept by URL and generation); a source that
          // fails now rejects, and the whole candidate is dropped
          const draw = await prepareCard(item.model, options.watermark, assetMode, { policy, approved });
          if (signal.aborted) throw abortError();
          target.assertCurrent();
          const receipt = draw(canvas);
          const assertSourceCurrent = () => {
            if (signal.aborted) throw abortError();
            target.assertCurrent();
            if (receipt?.canvas !== canvas || receipt.model !== item.model || !receipt.isCurrent() ||
                canvas.width !== CARD_WIDTH || canvas.height !== CARD_HEIGHT) {
              throw new Error('PDF front changed before encoding');
            }
          };
          const raster = await encodeCardRaster(canvas, { bleedPx, borderPx, imageFormat, signal, assertSourceCurrent });
          fronts.push({ qty: item.qty, raster: writer ? await writer.storeImage(raster) : raster });
        }
      } finally {
        target.release();
      }
      let backRaster = null;
      const backId = backSource(options.backMode);
      const backOpts = { bleedPx, borderPx, imageFormat, signal, mimeType: 'image/jpeg', quality: 0.95, fillBg: true };
      if (backId) {
        const { image } = await resolveSource(backId, assetMode, policy, approved);
        if (!image) throw Object.assign(new Error('Back changed during the attempt'), { name: 'PlanChanged' });
        backRaster = await encodeCardRaster(image, backOpts);
      } else if (options.backMode === 'custom') {
        backRaster = await encodeCardRaster(customBack, backOpts);
      }
      if (signal.aborted) throw abortError();
      if (writer && backRaster) backRaster = await writer.storeImage(backRaster);
      return await assemblePdf(JsPDF, writer, fronts, backRaster, options, job.onProgress, signal);
    } finally {
      await writer?.discard().catch((error) => console.warn('[PDF] Staging cleanup failed:', error));
    }
  }

  return {
    async run({ jobId, attempt, policy, approved: approvedList, signal, onFirstFailure, checkedInput }) {
      if (job.checkedOutputVersion === 2) {
        return runChecked({ jobId, attempt, policy, approved: approvedList, signal, checkedInput, onFirstFailure });
      }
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
          const { blob, retainBlob, release } = await render(policy, approved, signal, content);
          if (!(blob?.size > 0)) {
            release?.();
            throw new Error('Empty PDF');
          }
          return { kind: 'pdf', blob, ...(release ? { retainBlob, release } : {}) };
        } catch (err) {
          if (err?.name === 'AbortError') throw err;
          if (err?.name === 'AssetSourceError' || err?.name === 'LosslessAssetError' || err?.name === 'PlanChanged') {
            // A draw can require a selected shared resource (or an image outside the
            // sealed requirements). The image assessor cannot establish recovery or
            // quality consent for that failure, even if all its own checks pass.
            const canAssess = (assetId) => sourceVariants(assetId) !== null &&
              job.requirements.some((req) => req.assetId === assetId);
            if (err.name !== 'PlanChanged' && (!canAssess(err.assetId) ||
                err.results?.some((result) => result.drawn === null && !canAssess(result.assetId)))) {
              throw new TypeError('PDF draw failed outside the sealed image assessment', { cause: err });
            }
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
