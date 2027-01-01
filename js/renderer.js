/**
 * 5-Layer HTML5 Canvas Card Renderer
 * Native resolution: 813 x 1185 px (exact 59 x 86 mm ratio)
 * Strictly composes real PNG/WebP assets and official Web Fonts (no geometric fallback shapes).
 */

import {
  loadArtworkSource,
  ensureFontsLoaded,
  loadTypographyFont,
  sourceGeneration,
  AssetSourceError,
  ASSET_FETCH_TIMEOUT_MS,
  VARIANT_SHARED,
  variantFor,
  isFontLoaded,
  normalizeAssetMode,
  resolveSource,
  sourcesError,
} from './assets.js';
import * as assetSources from './assets.js';
import { artRect, artworkTrimSourceId, catalogArtworkSelectionOf, compositionDrawPlan, compositionSourceEntries, pendulumGeometry, validateCompositionModel, selectedTitlePlan, selectedTitleFace, nameRecipeProviderMatches, selectedTitleSharedSourceEntries, selectedTitleProviderRequirement, planCheckedOrdinaryFront, ordinaryPaintStrokeRadius, hasBakedStatLabels, CompositionError, FRAME_STYLE_KEYS, PENDULUM_SCALE_FONT_SIZE, PENDULUM_SCALE_INK_DESCENT } from './model.js';
import { ArtworkUnavailableError, drawLayer, anchorFor, visiblePart, OVERFRAME_RECT, isModeValues,
  checkedImageReferences, drawingImageBase, pdfFrontArtLayers, ArtStateError, frameIsOpaque,
  BACKGROUND_NAME_STRIP_TOP, BACKGROUND_NAME_STRIP_HEIGHT, framePlanningOpacity, sameBackgroundFrame, sameFrameOpacity, sameTextOutlines, activeModeValues } from './art_placement.js';
import {
  defaultTypography, layoutPlannedEffectBox, OrdinaryTextUnavailable, ordinaryFacePolicy,
  smallCapsAccentCapital, SMALL_CAPS_ACCENT_STYLE, NAME_STYLE_FIELDS,
} from './typography.js';

export const CARD_WIDTH = 813;
export const CARD_HEIGHT = 1185;

/**
 * Centralized layout coordinates calibrated for 813 x 1185 px templates.
 */
export const LAYOUT_CONFIG = {
  card: {
    width: CARD_WIDTH,
    height: CARD_HEIGHT,
  },
  artwork: {
    x: 92,
    y: 214,
    width: 629,
    height: 622,
  },
  // Pendulum frames: wider, shorter artwork window (inner window 55,212 702x525)
  pendulumArtwork: {
    x: 48,
    y: 210, // top matched to real Pendulum scans
    width: 717,
    height: 533,
  },
  title: {
    x: 60,
    y: 114,
    maxWidth: 618,
    fontSize: 80,
    smallCapsRatio: 0.76,
    stretchX: 1.0,
    nativeSmallCaps: true,
    fontFamily: '"YGOTitle", Georgia, serif',
  },
  // Matched to real card scans: the label sits inside the top of the orb (mirrors ATTR_* in server/renderer.py)
  attribute: {
    x: 680,
    y: 53,
    size: 77,
    labelOffsetY: 14,
    labelMaxWidth: 80,
    labelFontSize: 12,
    labelFontFamily: '"YGOAttribute", "YGOSmallCapsBold", serif',
  },
  level: {
    rightX: 730,
    y: 148,
    size: 46,
    gap: 5,
  },
  // Xyz Rank stars run left to right from the left edge (mirror of Level stars)
  rank: {
    leftX: 83,
  },
  // Pendulum box: scale columns at the sides, Pendulum Effect text in the middle
  pendulum: {
    maxFontSize: 21,
    minFontSize: 11,
    scaleFontSize: PENDULUM_SCALE_FONT_SIZE,
    scaleFontFamily: '"YGOPendulumScale", "YGOSmallCapsBold", Georgia, serif',
    // Monster text box sits a little lower on Pendulum frames
    effectBoxY: 899,
    monsterMaxHeight: 160,
  },
  // "[ Spell Card (icon) ]" matched to reference cards (mirrors _ST_HEADER in server/renderer.py)
  spellTrapHeader: {
    rightX: 733, // right edge of "]"
    y: 184,
    fontSize: 40,
    smallCapsRatio: 0.785,
    nativeSmallCaps: true,
    fontWeight: '',
    fontFamily: '"YGOSmallCapsBold", Georgia, serif',
    tracking: 1, // extra space between letters
    wordGap: 16, // extra space between words, on top of tracking
    bracketGap: 8, // space inside "[" and, without an icon, before "]"
    iconSize: 42,
    iconGap: 6, // header text to icon
    closingGap: 3, // icon to "]"
    iconY: 151,
    // Leftmost x of "[": as far from the card's left edge as "]" is from its right edge. Longer
    // header words are narrowed to fit
    leftX: 80,
  },
  effectBox: {
    x: 62,
    y: 893,
    width: 689,
    monsterMaxHeight: 166,
    spellTrapMaxHeight: 218,
    typeLineFontSize: 30,
    typeLineSmallCapsRatio: 0.785,
    typeLineStretchX: 1.0,
    typeLineNativeSmallCaps: true,
    typeLineFontWeight: '',
    typeLineFontFamily: '"YGOSmallCapsBold", Georgia, serif',
    typeLineGap: 7,
    descFontFamily: '"YGOEffect", Georgia, serif',
    descItalicFontFamily: '"YGOLoreItalic", Georgia, serif',
    maxFontSize: 25,
    minFontSize: 13,
    lineHeightRatio: 1.15,
    // Line spacing of a box whose text does not fit at its smallest size and whose card asks to
    // shrink it to fit (model.descShrink / model.pendDescShrink): the letters stay that size
    tightLineHeightRatio: 1.0,
  },
  stats: {
    // Positioned directly after the pre-printed "ATK/" and "DEF/" labels on the template
    atkValueX: 510,
    defValueX: 676,
    y: 1106,
    fontSize: 30,
    fontWeight: '',
    fontFamily: '"YGOSmallCapsBold", Georgia, serif',
  },
  passcode: {
    x: 44,
    y: 1150,
    fontSize: 23,
    maxWidth: 240,
    // Pendulum frames: the edition follows it on the bottom row
    pendulumMaxWidth: 150,
    // Space after it, and after a Pendulum edition, on the bottom row
    gap: 24,
    fontFamily: '"YGOSmallPrint", Georgia, serif',
  },
  setCode: {
    rightX: 728,
    maxWidth: 300,
    // Link frames: between the bottom and bottom-right Link Arrows
    linkRightX: 664,
    linkMaxWidth: 209,
    y: 872,
    // Pendulum frames have no gap under the artwork: in the text box, on the ATK line
    pendulumX: 66,
    pendulumY: 1106,
    fontSize: 22,
    fontFamily: '"YGOSmallPrint", Georgia, serif',
  },
  // "1st Edition", "LIMITED EDITION"...: under the left edge of the artwork, on the set code's
  // baseline (Pendulum frames: on the bottom row after the passcode)
  edition: {
    x: 85,
    maxWidth: 300,
    // Link frames: between the bottom-left and bottom Link Arrows
    linkX: 150,
    linkMaxWidth: 205,
    pendulumMaxWidth: 240,
    fontSize: 22,
    fontFamily: '"YGOEdition", Georgia, serif',
    // "SPEED DUEL" and "DUEL TERMINAL": Copperplate, whose capitals are short for their size
    wideFontSize: 29,
    wideFontFamily: '"YGOEditionWide", Georgia, serif',
    // The "st" of "1st Edition", smaller and raised (matched to real card scans)
    ordinalFontSize: 16,
    ordinalRise: 6,
    // Real cards print the standard texts wider than their fonts draw them: each is stretched
    // horizontally to the width it prints at (measured on scans of SBCB-EN001, SBCB-EN087 and
    // EXVC-ENSP1). Other texts print as the font draws them
    stretchX: {
      '1st Edition': 1.08,
      'LIMITED EDITION': 1.11,
      'SPEED DUEL': 1.29,
      'DUEL TERMINAL': 1.29,
    },
  },
  // Box around the Link Rating digit printed on Link frames ("LINK-N", bottom right). Every Link
  // frame is identical there apart from the digit (mirrors _LINK_RATING_BOX in server/renderer.py)
  linkRating: {
    x: 710,
    y: 1074,
    width: 46,
    height: 42,
  },
  effectBoxWatermark: {
    centerX: 406.5,
    centerY: 1001,
    size: 185,
    alpha: 0.065,
  },
  watermark: {
    bottomRightX: 772,
    bottomY: 1150,
    bottomFontSize: 19,
    bottomMaxWidth: 460,
    bottomFontFamily: '"YGOSmallPrint", Georgia, serif',
    diagonalCenterX: 406.5,
    diagonalCenterY: 525,
    diagonalAngleDeg: -35,
    diagonalFontSize: 34,
    diagonalFontFamily: '"YGOSmallCapsBold", sans-serif',
  },
};

/**
 * Text colors per frame. Frames not listed use dark text everywhere.
 * title: card name; passcode: the bottom row (passcode, Pendulum edition, bottom watermark);
 * setCode: set code and the edition under the artwork.
 */
const LIGHT_TEXT = { title: '#ffffff', passcode: '#f0f0f0', setCode: '#f0f0f0' };
const FRAME_STYLES = {
  spell: { title: '#ffffff', passcode: '#f0f0f0', setCode: '#111111' },
  trap: { title: '#ffffff', passcode: '#f0f0f0', setCode: '#111111' },
  'spell-icon': { title: '#ffffff', passcode: '#f0f0f0', setCode: '#111111' },
  'trap-icon': { title: '#ffffff', passcode: '#f0f0f0', setCode: '#111111' },
  xyz: LIGHT_TEXT,
  'dark-synchro': LIGHT_TEXT,
  'pendulum-xyz': { title: '#ffffff', passcode: '#111111', setCode: '#111111' },
  skill: { title: '#111111', passcode: '#f0f0f0', setCode: '#f0f0f0' },
};
const DEFAULT_STYLE = { title: '#111111', passcode: '#111111', setCode: '#111111' };
// The style surface replaces a monster's title background, independently of its semantic frame.
const COMPOSITION_TITLE_COLORS = {
  raviel: '#ffffff',
  uria: '#ffffff',
  hamon: '#ffffff',
  zarc: '#111111',
  rebirth: '#111111',
};

export function getFrameStyle(frameType) {
  return FRAME_STYLES[frameType] || DEFAULT_STYLE;
}

function getModelFrameStyle(model) {
  const semantic = getFrameStyle(model.frameType);
  const title = model.cardCategory === 'monster' ? COMPOSITION_TITLE_COLORS[model.frameStyle] : undefined;
  if (!title) return semantic;
  // These full style surfaces also replace the footer backgrounds. Pendulum's set code sits
  // inside its light main effect panel; all other footer text uses the styled body contrast.
  const footer = title === '#ffffff' ? '#f0f0f0' : '#111111';
  return { title, passcode: footer, setCode: model.isPendulum ? '#111111' : footer };
}

/**
 * Accent decomposition table for custom Web Fonts that lack Latin-1 extended glyphs.
 */
const ACCENT_MAP = {
  à: { base: 'a', accent: 'grave' },
  è: { base: 'e', accent: 'grave' },
  ì: { base: 'i', accent: 'grave' },
  ò: { base: 'o', accent: 'grave' },
  ù: { base: 'u', accent: 'grave' },
  À: { base: 'A', accent: 'grave' },
  È: { base: 'E', accent: 'grave' },
  Ì: { base: 'I', accent: 'grave' },
  Ò: { base: 'O', accent: 'grave' },
  Ù: { base: 'U', accent: 'grave' },
  á: { base: 'a', accent: 'acute' },
  é: { base: 'e', accent: 'acute' },
  í: { base: 'i', accent: 'acute' },
  ó: { base: 'o', accent: 'acute' },
  ú: { base: 'u', accent: 'acute' },
  ý: { base: 'y', accent: 'acute' },
  Á: { base: 'A', accent: 'acute' },
  É: { base: 'E', accent: 'acute' },
  Í: { base: 'I', accent: 'acute' },
  Ó: { base: 'O', accent: 'acute' },
  Ú: { base: 'U', accent: 'acute' },
  Ý: { base: 'Y', accent: 'acute' },
  â: { base: 'a', accent: 'circumflex' },
  ê: { base: 'e', accent: 'circumflex' },
  î: { base: 'i', accent: 'circumflex' },
  ô: { base: 'o', accent: 'circumflex' },
  û: { base: 'u', accent: 'circumflex' },
  Â: { base: 'A', accent: 'circumflex' },
  Ê: { base: 'E', accent: 'circumflex' },
  Î: { base: 'I', accent: 'circumflex' },
  Ô: { base: 'O', accent: 'circumflex' },
  Û: { base: 'U', accent: 'circumflex' },
  ä: { base: 'a', accent: 'diaeresis' },
  ë: { base: 'e', accent: 'diaeresis' },
  ï: { base: 'i', accent: 'diaeresis' },
  ö: { base: 'o', accent: 'diaeresis' },
  ü: { base: 'u', accent: 'diaeresis' },
  ÿ: { base: 'y', accent: 'diaeresis' },
  Ä: { base: 'A', accent: 'diaeresis' },
  Ë: { base: 'E', accent: 'diaeresis' },
  Ï: { base: 'I', accent: 'diaeresis' },
  Ö: { base: 'O', accent: 'diaeresis' },
  Ü: { base: 'U', accent: 'diaeresis' },
  ã: { base: 'a', accent: 'tilde' },
  õ: { base: 'o', accent: 'tilde' },
  ñ: { base: 'n', accent: 'tilde' },
  Ã: { base: 'A', accent: 'tilde' },
  Õ: { base: 'O', accent: 'tilde' },
  Ñ: { base: 'N', accent: 'tilde' },
  ç: { base: 'c', accent: 'cedilla' },
  Ç: { base: 'C', accent: 'cedilla' },
};

const glyphSupportCache = new Map();
let probeCanvas = null;
let probeCtx = null;

function getProbeContext() {
  if (!probeCtx) {
    probeCanvas = document.createElement('canvas');
    probeCanvas.width = 48;
    probeCanvas.height = 48;
    probeCtx = probeCanvas.getContext('2d', { willReadFrequently: true });
  }
  return probeCtx;
}

/**
 * Extracts the primary quoted/unquoted font family name from a CSS font string.
 */
function extractPrimaryFamily(cssFont) {
  const match = cssFont.match(/(?:\d+(?:\.\d+)?px\s+)(.+)$/);
  const familyList = match ? match[1] : cssFont;
  return familyList.split(',')[0].trim().replace(/^['"]|['"]$/g, '');
}

function parseFontSize(cssFont) {
  const match = cssFont.match(/(\d+(?:\.\d+)?)px/);
  return match ? parseFloat(match[1]) : 16;
}

/**
 * Checks via pixel comparison whether a primary Web Font natively includes a glyph.
 * If the font lacks the glyph, fallback to monospace vs sans-serif produces different pixels.
 */
function isGlyphSupported(primaryFamily, ch) {
  if (!ACCENT_MAP[ch]) return true;
  const cacheKey = `${primaryFamily}|${ch}`;
  if (glyphSupportCache.has(cacheKey)) {
    return glyphSupportCache.get(cacheKey);
  }

  const pCtx = getProbeContext();
  const renderSample = (fallback) => {
    pCtx.clearRect(0, 0, 48, 48);
    pCtx.font = `28px "${primaryFamily}", ${fallback}`;
    pCtx.fillStyle = '#000000';
    pCtx.textBaseline = 'alphabetic';
    pCtx.fillText(ch, 8, 34);
    return pCtx.getImageData(0, 0, 48, 48).data;
  };

  const dataA = renderSample('monospace');
  const dataB = renderSample('sans-serif');

  let hasPixels = false;
  let identical = true;
  for (let i = 3; i < dataA.length; i += 4) {
    if (dataA[i] > 0) hasPixels = true;
    if (dataA[i] !== dataB[i]) {
      identical = false;
      break;
    }
  }

  const supported = hasPixels && identical;
  glyphSupportCache.set(cacheKey, supported);
  return supported;
}

/**
 * Measures text width replacing unsupported accented characters with their base glyph width.
 */
function measureTextWithAccents(ctx, text) {
  const primary = extractPrimaryFamily(ctx.font);
  let total = 0;
  for (const ch of text) total += charWidth(ctx, primary, ch);
  return total;
}

// The width of one character as measureTextWithAccents counts it
function charWidth(ctx, primary, ch) {
  const spec = ACCENT_MAP[ch];
  return ctx.measureText(spec && !isGlyphSupported(primary, ch) ? spec.base : ch).width;
}

/**
 * Draws an accent diacritic over/under a base character using current font metrics.
 */
function drawDiacritic(ctx, base, accent, cursorX, y, baseWidth, fontSize, isItalic) {
  const metrics = ctx.measureText(base);
  const isUpper = base === base.toUpperCase() && base !== base.toLowerCase();

  let topY;
  if (typeof metrics.actualBoundingBoxAscent === 'number') {
    topY = y - metrics.actualBoundingBoxAscent;
  } else if (ctx.textBaseline === 'top') {
    topY = y + (isUpper ? fontSize * 0.14 : fontSize * 0.34);
  } else {
    topY = y - (isUpper ? fontSize * 0.72 : fontSize * 0.50);
  }

  const bottomY =
    typeof metrics.actualBoundingBoxDescent === 'number'
      ? y + metrics.actualBoundingBoxDescent
      : ctx.textBaseline === 'top'
        ? y + fontSize * 0.85
        : y;

  const italicOffset = isItalic ? fontSize * 0.08 : 0;
  const cx = cursorX + baseWidth * 0.5 + italicOffset;
  const strokeW = Math.max(1.15, fontSize * 0.082);
  const markW = Math.max(3, baseWidth * 0.42);
  const markH = isUpper ? fontSize * 0.12 : fontSize * 0.15;
  const gap = Math.max(1.2, fontSize * 0.06);
  const accentBottom = topY - gap;

  ctx.save();
  ctx.strokeStyle = ctx.fillStyle;
  ctx.lineWidth = strokeW;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';

  if (accent === 'grave') {
    ctx.beginPath();
    ctx.moveTo(cx - markW * 0.45, accentBottom - markH);
    ctx.lineTo(cx + markW * 0.25, accentBottom);
    ctx.stroke();
  } else if (accent === 'acute') {
    ctx.beginPath();
    ctx.moveTo(cx + markW * 0.45, accentBottom - markH);
    ctx.lineTo(cx - markW * 0.25, accentBottom);
    ctx.stroke();
  } else if (accent === 'circumflex') {
    ctx.beginPath();
    ctx.moveTo(cx - markW * 0.55, accentBottom);
    ctx.lineTo(cx, accentBottom - markH);
    ctx.lineTo(cx + markW * 0.55, accentBottom);
    ctx.stroke();
  } else if (accent === 'diaeresis') {
    const r = Math.max(0.9, fontSize * 0.055);
    const dotY = accentBottom - r;
    const dx = Math.max(1.8, markW * 0.42);
    ctx.beginPath();
    ctx.arc(cx - dx, dotY, r, 0, Math.PI * 2);
    ctx.arc(cx + dx, dotY, r, 0, Math.PI * 2);
    ctx.fill();
  } else if (accent === 'tilde') {
    const midY = accentBottom - markH * 0.45;
    ctx.beginPath();
    ctx.moveTo(cx - markW * 0.6, midY + markH * 0.25);
    ctx.bezierCurveTo(
      cx - markW * 0.2, midY - markH * 0.45,
      cx + markW * 0.2, midY + markH * 0.45,
      cx + markW * 0.6, midY - markH * 0.25
    );
    ctx.stroke();
  } else if (accent === 'cedilla') {
    const hookTop = bottomY - strokeW * 0.3;
    ctx.beginPath();
    ctx.moveTo(cx, hookTop);
    ctx.quadraticCurveTo(cx + markW * 0.35, hookTop + markH * 0.7, cx - markW * 0.15, hookTop + markH * 0.9);
    ctx.stroke();
  }

  ctx.restore();
}

/**
 * Draws text using the active card font, synthesizing clean diacritics for any
 * accented characters missing from the subsetted Web Font. Returns the width drawn.
 */
function fillTextWithAccents(ctx, text, x, y, maxWidth = Infinity) {
  const str = String(text || '');
  const primary = extractPrimaryFamily(ctx.font);

  let needsSynthesis = false;
  for (const ch of str) {
    if (ACCENT_MAP[ch] && !isGlyphSupported(primary, ch)) {
      needsSynthesis = true;
      break;
    }
  }

  if (!needsSynthesis) {
    if (Number.isFinite(maxWidth)) {
      ctx.fillText(str, x, y, maxWidth);
    } else {
      ctx.fillText(str, x, y);
    }
    return Math.min(ctx.measureText(str).width, maxWidth);
  }

  const fontSize = parseFontSize(ctx.font);
  const isItalic = /italic/i.test(ctx.font);
  const totalWidth = measureTextWithAccents(ctx, str);
  const scaleX = Number.isFinite(maxWidth) && totalWidth > maxWidth ? maxWidth / totalWidth : 1;

  ctx.save();
  let startX = x;
  if (ctx.textAlign === 'right') {
    startX = x - totalWidth * scaleX;
  } else if (ctx.textAlign === 'center') {
    startX = x - (totalWidth * scaleX) / 2;
  }
  ctx.textAlign = 'left';

  if (scaleX < 1) {
    ctx.translate(startX, 0);
    ctx.scale(scaleX, 1);
    startX = 0;
  }

  let cursorX = startX;
  for (const ch of str) {
    const spec = ACCENT_MAP[ch];
    if (spec && !isGlyphSupported(primary, ch)) {
      const baseW = ctx.measureText(spec.base).width;
      ctx.fillText(spec.base, cursorX, y);
      drawDiacritic(ctx, spec.base, spec.accent, cursorX, y, baseW, fontSize, isItalic);
      cursorX += baseW;
    } else {
      const w = ctx.measureText(ch).width;
      ctx.fillText(ch, cursorX, y);
      cursorX += w;
    }
  }

  ctx.restore();
  return totalWidth * scaleX;
}

/**
 * Splits text into Small Caps segments ({ text, isLarge }) exactly as it is written: capital
 * letters print full height and everything else as small caps, so names, type lines and headers
 * keep the capitals the card data or the user gave them ("CXyz", "F.A.", "Elemental HERO",
 * "Carta de Magia"). Nothing is recased.
 */
function buildSmallCapsSegments(text) {
  const segments = [];
  for (const ch of String(text || '')) {
    const isLarge = /^[\[\]\/]$/.test(ch) || (ch !== ch.toLowerCase() && ch === ch.toUpperCase());
    const prev = segments[segments.length - 1];
    if (prev && prev.isLarge === isLarge) {
      prev.text += ch;
    } else {
      segments.push({ text: ch, isLarge });
    }
  }
  return segments;
}

/**
 * Expands Small Caps segments for either native Small Caps TTFs (uppercase=large, lowercase=small)
 * or standard fonts (uppercase scaled down via smallFont).
 */
function resolveSmallCapsRuns(segments, nativeSmallCaps) {
  if (!nativeSmallCaps) {
    // Small letters print as scaled-down capitals; ß has no single capital and stays as it is
    const upper = (text) => [...text].map((ch) => (ch.toUpperCase().length === 1 ? ch.toUpperCase() : ch)).join('');
    return segments.map((seg) => ({ text: seg.isLarge ? seg.text : upper(seg.text), useSmallFont: !seg.isLarge }));
  }

  const runs = [];
  const pushRun = (text, useSmallFont) => {
    if (!text) return;
    const prev = runs[runs.length - 1];
    if (prev && prev.useSmallFont === useSmallFont) {
      prev.text += text;
    } else {
      runs.push({ text, useSmallFont });
    }
  };

  for (const seg of segments) {
    if (seg.isLarge) {
      pushRun(seg.text.toUpperCase(), false);
    } else {
      for (const ch of seg.text) {
        const capital = smallCapsAccentCapital(ch);
        if (capital !== null) {
          pushRun(capital, true);
        } else {
          pushRun(ch.toLowerCase(), false);
        }
      }
    }
  }
  return runs;
}

/**
 * Measures Small Caps segments and returns { measured, rawWidth, totalWidth, largeFont, smallFont }.
 */
function measureSmallCaps(
  ctx,
  text,
  largeSize,
  smallRatio,
  fontFamily,
  stretchX = 1,
  fontWeight = '',
  nativeSmallCaps = false
) {
  const runs = resolveSmallCapsRuns(buildSmallCapsSegments(text), nativeSmallCaps);
  const smallSize = Math.round(largeSize * smallRatio * 10) / 10;
  const weightPrefix = fontWeight ? `${fontWeight} ` : '';
  const largeFont = `${weightPrefix}${largeSize}px ${fontFamily}`;
  const smallFont = `${weightPrefix}${smallSize}px ${fontFamily}`;

  let rawWidth = 0;
  const measured = runs.map((run) => {
    ctx.font = run.useSmallFont ? smallFont : largeFont;
    const width = measureTextWithAccents(ctx, run.text);
    rawWidth += width;
    return { ...run, width };
  });

  return {
    measured,
    rawWidth,
    totalWidth: rawWidth * stretchX,
    largeFont,
    smallFont,
  };
}

/**
 * Renders text in Yu-Gi-Oh! Small Caps style with optional horizontal stretch and maxWidth clamping.
 */
function fillSmallCaps(
  ctx,
  text,
  x,
  y,
  maxWidth,
  largeSize,
  smallRatio,
  fontFamily,
  stretchX = 1,
  align = 'left',
  fontWeight = '',
  nativeSmallCaps = false
) {
  const { measured, rawWidth, totalWidth, largeFont, smallFont } = measureSmallCaps(
    ctx,
    text,
    largeSize,
    smallRatio,
    fontFamily,
    stretchX,
    fontWeight,
    nativeSmallCaps
  );
  if (measured.length === 0) return 0;

  const effectiveScaleX =
    Number.isFinite(maxWidth) && maxWidth > 0 && totalWidth > maxWidth
      ? maxWidth / rawWidth
      : stretchX;

  const drawnWidth = rawWidth * effectiveScaleX;
  const startX = align === 'right' ? x - drawnWidth : x;

  ctx.save();
  ctx.textAlign = 'left';
  ctx.textBaseline = 'alphabetic';
  ctx.translate(startX, 0);
  if (effectiveScaleX !== 1) {
    ctx.scale(effectiveScaleX, 1);
  }

  let cursorX = 0;
  for (const run of measured) {
    ctx.font = run.useSmallFont ? smallFont : largeFont;
    fillTextWithAccents(ctx, run.text, cursorX, y);
    cursorX += run.width;
  }
  ctx.restore();

  return drawnWidth;
}

/**
 * Draws an image with object-fit: cover inside a target rectangle, centred unless alignTop is set.
 */
function drawImageCover(ctx, img, dx, dy, dWidth, dHeight, alignTop = false) {
  const sRatio = img.width / img.height;
  const dRatio = dWidth / dHeight;

  let sx = 0;
  let sy = 0;
  let sWidth = img.width;
  let sHeight = img.height;

  if (sRatio > dRatio) {
    sWidth = img.height * dRatio;
    sx = (img.width - sWidth) / 2;
  } else {
    sHeight = img.width / dRatio;
    sy = alignTop ? 0 : (img.height - sHeight) / 2;
  }

  ctx.drawImage(img, sx, sy, sWidth, sHeight, dx, dy, dWidth, dHeight);
}

/**
 * Wraps text into lines respecting explicit newlines and maxWidth. A word wider than a whole line
 * starts a line of its own and is broken between characters, without a hyphen (see breakWord).
 * Returns { text: string, isLastInParagraph: boolean }[] for justified layout.
 * (mirrors _wrap_text in server/renderer.py)
 */
function wrapText(ctx, text, maxWidth) {
  const paragraphs = String(text || '').replace(/\r\n/g, '\n').split('\n');
  const lines = [];

  for (const para of paragraphs) {
    if (para.trim() === '') {
      lines.push({ text: '', isLastInParagraph: true });
      continue;
    }
    const words = para.split(/\s+/);
    let currentLine = '';

    for (let i = 0; i < words.length; i++) {
      if (i > 0) {
        const testLine = `${currentLine} ${words[i]}`;
        if (measureTextWithAccents(ctx, testLine) <= maxWidth) {
          currentLine = testLine;
          continue;
        }
        lines.push({ text: currentLine, isLastInParagraph: false });
      }
      const pieces = breakWord(ctx, words[i], maxWidth);
      currentLine = pieces.pop();
      for (const piece of pieces) lines.push({ text: piece, isLastInParagraph: false });
    }
    if (currentLine) {
      lines.push({ text: currentLine, isLastInParagraph: true });
    }
  }

  return lines;
}

/**
 * The characters of a word, in order, as the places it can be broken between: a mark typed after
 * its letter (a combining accent, a variation selector) and a zero-width joiner stay with the
 * character before them, and the character after a joiner with the joiner (mirrors
 * _word_characters in server/renderer.py).
 */
function wordCharacters(word) {
  const chars = [];
  let joined = false;
  for (const ch of word) {
    if (chars.length > 0 && (joined || ch === '\u200d' || /\p{M}/u.test(ch))) chars[chars.length - 1] += ch;
    else chars.push(ch);
    joined = ch === '\u200d';
  }
  return chars;
}

/**
 * Splits a word into the pieces it prints on, one line each: the whole word when it fits
 * maxWidth, else as many characters as fit on each line (at least one), without a hyphen. Each
 * piece is measured as measureTextWithAccents measures it (mirrors _break_word in
 * server/renderer.py).
 */
function breakWord(ctx, word, maxWidth) {
  const primary = extractPrimaryFamily(ctx.font);
  const pieces = [];
  let piece = '';
  let width = 0;
  for (const chars of wordCharacters(word)) {
    let test = width;
    for (const ch of chars) test += charWidth(ctx, primary, ch);
    if (piece && test > maxWidth) {
      pieces.push(piece);
      piece = '';
      test = 0;
      for (const ch of chars) test += charWidth(ctx, primary, ch);
    }
    piece += chars;
    width = test;
  }
  pieces.push(piece);
  return pieces;
}

/**
 * Draws a single line of text justified across boxWidth.
 */
function fillJustifiedLine(ctx, text, x, y, boxWidth, fontSize) {
  const words = text.split(' ').filter(Boolean);
  if (words.length <= 1) {
    fillTextWithAccents(ctx, text, x, y);
    return;
  }

  const wordWidths = words.map((w) => measureTextWithAccents(ctx, w));
  const totalWordsWidth = wordWidths.reduce((sum, w) => sum + w, 0);
  const gap = (boxWidth - totalWordsWidth) / (words.length - 1);

  // Guard against overly wide gaps if an unbreakable long word forced an early break
  if (gap < 0 || gap > fontSize * 1.6) {
    fillTextWithAccents(ctx, text, x, y);
    return;
  }

  let cursorX = x;
  for (let i = 0; i < words.length; i++) {
    fillTextWithAccents(ctx, words[i], cursorX, y);
    cursorX += wordWidths[i] + gap;
  }
}

/**
 * Layer 1: Artwork behind transparent frame window.
 */
function renderArtworkLayer(ctx, artworkImg, model) {
  const [x, y, width, height] = artRect(model);
  ctx.fillStyle = '#121212';
  ctx.fillRect(x, y, width, height);

  if (artworkImg) {
    ctx.save();
    ctx.beginPath();
    ctx.rect(x, y, width, height);
    ctx.clip();
    // Pendulum artwork also covers the Pendulum box, so the window shows its top part, as on real cards
    drawImageCover(ctx, artworkImg, x, y, width, height, Boolean(model?.isPendulum));
    ctx.restore();
  }
}

/**
 * Layer 2: Real PNG/WebP card frame overlay: the stock frame, a Link lit set, the marker-free Link
 * base or a frame style's surface (compositionDrawPlan in js/model.js).
 */
function renderFrameLayer(ctx, frameImg, frameClip = null) {
  if (!frameImg) return;
  if (frameClip) {
    ctx.save();
    try {
      ctx.beginPath();
      ctx.rect(...frameClip);
      ctx.clip();
      ctx.drawImage(frameImg, 0, 0, CARD_WIDTH, CARD_HEIGHT);
    } finally {
      ctx.restore();
    }
  } else {
    ctx.drawImage(frameImg, 0, 0, CARD_WIDTH, CARD_HEIGHT);
  }
}

/**
 * Layer 3a: the outer border finish (foil or platinum; the normal border is the frame's own), a
 * full-card overlay whose alpha is confined to the rim.
 */
function renderBorderLayer(ctx, borderImg, opacity) {
  if (!borderImg || opacity === 0) return;
  if (opacity === 1) {
    ctx.drawImage(borderImg, 0, 0, CARD_WIDTH, CARD_HEIGHT);
  } else {
    ctx.save();
    try {
      ctx.globalAlpha = opacity;
      ctx.drawImage(borderImg, 0, 0, CARD_WIDTH, CARD_HEIGHT);
    } finally {
      ctx.restore();
    }
  }
}

const INK_CONTRAST_RADIUS = 2;

function inkContrastPixels(ctx, rect) {
  const [, , width, height] = rect;
  const pixels = ctx.getImageData(...rect);
  const rgba = pixels.data;
  // Use the existing raster as the mask, retaining the ink's own colour and
  // coverage. Dark ink gets a light edge, light ink a dark edge. Outside the
  // two-pixel neighbourhood the original transparency is untouched.
  const dark = new Uint8Array(width * height);
  const light = new Uint8Array(width * height);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = (y * width + x) * 4;
      const alpha = rgba[i + 3];
      if (!alpha) continue;
      const luminance = Math.round((299 * rgba[i] + 587 * rgba[i + 1] + 114 * rgba[i + 2]) / 1000);
      const mask = luminance < 128 ? dark : light;
      for (let ny = Math.max(0, y - INK_CONTRAST_RADIUS); ny <= Math.min(height - 1, y + INK_CONTRAST_RADIUS); ny++) {
        for (let nx = Math.max(0, x - INK_CONTRAST_RADIUS); nx <= Math.min(width - 1, x + INK_CONTRAST_RADIUS); nx++) {
          const at = ny * width + nx;
          mask[at] = Math.max(mask[at], alpha);
        }
      }
    }
  }
  for (let at = 0; at < dark.length; at++) {
    const i = at * 4;
    const edge = Math.max(dark[at], light[at]);
    const color = light[at] > dark[at] ? 0 : 255;
    const alpha = rgba[i + 3];
    if (!edge || alpha === 255) continue;
    const beneath = edge * (255 - alpha) / 255;
    const combined = alpha + beneath;
    for (let channel = 0; channel < 3; channel++) {
      rgba[i + channel] = Math.round((rgba[i + channel] * alpha + color * beneath) / combined);
    }
    rgba[i + 3] = Math.round(combined);
  }
  return pixels;
}

function protectInk(ctx, rect = [0, 0, ctx.canvas.width, ctx.canvas.height]) {
  if (rect[2] > 0 && rect[3] > 0) ctx.putImageData(inkContrastPixels(ctx, rect), rect[0], rect[1]);
}

function protectOrdinaryInk(ctx, boxes) {
  // The effect rectangles own only their own ink. Protect the other ink
  // below the optional glyph layers independently.
  let top = 0;
  for (const { x, y, width, maxHeight } of boxes) {
    protectInk(ctx, [0, top, CARD_WIDTH, y - top]);
    protectInk(ctx, [0, y, x, maxHeight]);
    protectInk(ctx, [x + width, y, CARD_WIDTH - x - width, maxHeight]);
    top = y + maxHeight;
  }
  protectInk(ctx, [0, top, CARD_WIDTH, CARD_HEIGHT - top]);
}

// Each optional edge comes from only the glyphs in that field. A neighbor
// within the same effect box or footer cannot acquire the field's outline.
const TEXT_OUTLINE_ROLE_FIELDS = {
  pendScaleLeft: 'pendScale', pendScaleRight: 'pendScale',
  spellTrapHeader: 'typeLine',
  edition: 'edition', editionWide: 'edition', setCode: 'setCode', passcode: 'passcode',
  bottomWatermark: 'watermarkText', diagonalWatermark: 'watermarkText',
};

function paintTextOutline(ctx, enabled, rect, paint) {
  if (!enabled) return paint(ctx);
  const radius = INK_CONTRAST_RADIUS;
  const x = Math.max(0, Math.floor(rect[0] - radius));
  const y = Math.max(0, Math.floor(rect[1] - radius));
  const width = Math.min(CARD_WIDTH, Math.ceil(rect[2] + radius)) - x;
  const height = Math.min(CARD_HEIGHT, Math.ceil(rect[3] + radius)) - y;
  if (width <= 0 || height <= 0) return paint(ctx);
  const ink = inkCanvas(width, height).getContext('2d');
  if (!ink) throw new OrdinaryTextUnavailable('ordinary', 'unmeasurable');
  try {
    ink.font = ctx.font;
    ink.fillStyle = ctx.fillStyle;
    ink.textAlign = ctx.textAlign;
    ink.textBaseline = ctx.textBaseline;
    ink.direction = ctx.direction;
    ink.translate(-x, -y);
    const result = paint(ink);
    protectInk(ink);
    if (ink.isContextLost?.()) throw new OrdinaryTextUnavailable('ordinary', 'context-lost');
    ctx.drawImage(ink.canvas, x, y);
    return result;
  } finally {
    ink.canvas.width = 0;
  }
}

function rotatedInkBounds([left, top, right, bottom], x, y, angle) {
  const radians = angle * Math.PI / 180;
  const cos = Math.cos(radians), sin = Math.sin(radians);
  const corners = [[left, top], [left, bottom], [right, top], [right, bottom]].map(([px, py]) => [
    x + (px - x) * cos - (py - y) * sin,
    y + (px - x) * sin + (py - y) * cos,
  ]);
  return [Math.min(...corners.map(([px]) => px)), Math.min(...corners.map(([, py]) => py)),
    Math.max(...corners.map(([px]) => px)), Math.max(...corners.map(([, py]) => py))];
}

function effectTextOutlineFor(art, protectedInk) {
  return art?.mode === 'overframe' ? art.values.effectTextOutline === true : protectedInk;
}

const BAKED_ATK_BAND = [423, 1081, 86, 28];
const BAKED_DEF_BAND = [591, 1081, 91, 28];
const LINK_ATK_LABEL_SOURCE = 'icon:link-protected/atk-label';

function bakedStatInkBands(model, plan, outlines) {
  if (!hasBakedStatLabels(model) || plan.linkProtection) return [];
  const divider = plan.frameProtection?.inkBands[0];
  const bands = divider ? [{ rect: divider, outlined: true }] : [];
  if (divider || outlines.atk === true) bands.push({ rect: BAKED_ATK_BAND, outlined: outlines.atk === true });
  if (model.frameType !== 'link' && (divider || outlines.def === true)) {
    bands.push({ rect: BAKED_DEF_BAND, outlined: outlines.def === true });
  }
  return bands;
}

/**
 * Split the baked black divider and stat labels from a qualified stock
 * frame. Each band has a clean row of the same paper on both sides. Estimate
 * that local matte and extract the ink as coverage, leaving paper in the body.
 * Keep ordinary paper variation under 10 levels and reject an empty ink band.
 * Coordinates are at C05 size after the selected frame variant is scaled.
 */
function splitFrameStatInk(frameImg, inkBands, makeCanvas) {
  const body = makeCanvas(CARD_WIDTH, CARD_HEIGHT);
  const bodyCtx = body.getContext('2d', { willReadFrequently: true });
  if (!bodyCtx) throw new OrdinaryTextUnavailable('art', 'protected-frame-unavailable');
  renderFrameLayer(bodyCtx, frameImg);
  const bands = inkBands.map(({ rect: [x, y, width, height], outlined }) => {
    const radius = INK_CONTRAST_RADIUS;
    const layer = makeCanvas(width + 2 * radius, height + 2 * radius);
    const layerCtx = layer.getContext('2d');
    if (!layerCtx) throw new OrdinaryTextUnavailable('art', 'protected-frame-unavailable');
    const strip = bodyCtx.getImageData(x, y - 1, width, height + 2);
    const ink = layerCtx.createImageData(width, height);
    let visibleInk = false;
    const brightness = (i) => Math.max(strip.data[i], strip.data[i + 1], strip.data[i + 2]);
    for (let row = 1; row <= height; row++) {
      const weight = row / (height + 1);
      for (let col = 0; col < width; col++) {
        const top = col * 4;
        const bottom = top + (height + 1) * width * 4;
        const pixel = top + row * width * 4;
        const bright = brightness(pixel);
        const matte = (1 - weight) * brightness(top) + weight * brightness(bottom);
        if (bright + 10 > matte || strip.data[pixel + 3] !== 255) continue;
        const alpha = Math.round(255 * (1 - bright / matte));
        ink.data[pixel - width * 4 + 3] = alpha;
        visibleInk ||= alpha >= 128;
        for (let channel = 0; channel < 3; channel++) {
          strip.data[pixel + channel] = alpha === 255
            ? Math.round((1 - weight) * strip.data[top + channel] + weight * strip.data[bottom + channel])
            : Math.round(strip.data[pixel + channel] * 255 / (255 - alpha));
        }
      }
    }
    if (!visibleInk) throw new OrdinaryTextUnavailable('art', 'protected-frame-unavailable');
    bodyCtx.putImageData(strip, x, y - 1);
    layerCtx.putImageData(ink, radius, radius);
    if (outlined) protectInk(layerCtx);
    return { layer, left: x - radius, top: y - radius };
  });
  return { body, bands };
}

// These contours follow the panel and the immediate shadow on the flattened
// frames. The broad, almost transparent fringe of the source border contains
// mostly frame texture in the flattened image, so it stays with the outline.
const EFFECT_PANEL_RECTS = Object.freeze({
  // Stock and Skill follow the corresponding ygocarder border's alpha >= 85.
  stock: [
    [48, 874, 717, 1], [46, 875, 721, 1], [45, 876, 723, 1], [44, 877, 725, 1],
    [44, 878, 726, 1], [43, 879, 727, 2], [43, 881, 728, 11], [44, 892, 727, 2],
    [44, 894, 726, 215], [43, 1109, 728, 13], [44, 1122, 727, 2],
    [45, 1124, 725, 1], [46, 1125, 724, 1], [47, 1126, 722, 1], [49, 1127, 718, 1],
  ],
  skill: [
    [49, 874, 715, 1], [47, 875, 720, 1], [46, 876, 721, 2], [46, 878, 722, 3],
    [45, 881, 723, 240], [46, 1121, 721, 3], [49, 1124, 715, 1],
  ],
  styled: [[46, 878, 721, 14], [47, 892, 719, 217], [46, 1109, 721, 15], [49, 1124, 715, 1]],
  rebirth: [[46, 876, 722, 2], [44, 878, 725, 246], [46, 1124, 721, 2]],
  styledPendulum: [[40, 876, 732, 3], [39, 879, 734, 245], [42, 1124, 728, 3]],
});

function effectPanelRects(model, { lowerOnly = false } = {}) {
  const style = model.frameStyle ?? 'auto';
  const styled = style !== 'auto';
  let mainPanel = EFFECT_PANEL_RECTS.stock;
  if (model.frameType === 'skill') mainPanel = EFFECT_PANEL_RECTS.skill;
  else if (styled) {
    mainPanel = model.isPendulum ? EFFECT_PANEL_RECTS.styledPendulum :
      style === 'rebirth' ? EFFECT_PANEL_RECTS.rebirth : EFFECT_PANEL_RECTS.styled;
  }
  if (!model.isPendulum) return mainPanel;
  const lower = mainPanel.filter(([, y, , h]) => y + h > PENDULUM_PANEL_BOTTOM)
    .map(([x, y, w, h]) => [x, Math.max(y, PENDULUM_PANEL_BOTTOM), w, y + h - Math.max(y, PENDULUM_PANEL_BOTTOM)]);
  if (lowerOnly) return lower;
  return [...pendulumPanelRects(model.pendulumSize ?? 'large', styled), ...lower];
}

function pendulumLowerPanelRects(styled) {
  // On the baked lower box, the neutral metal ends before the colored
  // cardstock fringe. Keep those pixels in the outline, not the effect box.
  const [left, right] = styled ? [39, 773] : [47, 766];
  return [[left, PENDULUM_PANEL_BOTTOM, right - left, 1121 - PENDULUM_PANEL_BOTTOM],
    [left + 1, 1121, right - left - 2, 1], [left + 2, 1122, right - left - 4, 1]];
}

function frameRegionPasses(model, regions, frameClip, isolatedPendulum = false) {
  const [left, top, width, height] = frameClip ?? OVERFRAME_RECT;
  const right = left + width;
  // The styled bevel reaches the bottom row; Rebirth's painted panel also starts one row higher.
  const styled = model.frameStyle && model.frameStyle !== 'auto';
  const titleRects = [model.frameStyle === 'rebirth' ? [44, 46, 726, 93] : [44, 47, 726, styled ? 92 : 91]];
  const lower = isolatedPendulum ? pendulumLowerPanelRects(styled) : null;
  const effectRects = lower
    ? [...pendulumPanelRects(model.pendulumSize ?? 'large', styled), ...lower] : effectPanelRects(model);
  // Tile the remainder around the two panel masks. Each native pixel belongs
  // to one pass, so equal opacities cannot stack or leave a gap.
  const outlineRects = [];
  let y = top;
  const panels = [...titleRects, ...effectRects];
  for (let index = 0; index < panels.length;) {
    const [, start, , h] = panels[index];
    if (start > y) outlineRects.push([left, y, width, start - y]);
    let x = left;
    // A cap may occupy both sides of one row, leaving artwork between them.
    do {
      const [next, , w] = panels[index++];
      if (next > x) outlineRects.push([x, start, next - x, h]);
      x = next + w;
    } while (panels[index]?.[1] === start);
    if (right > x) outlineRects.push([x, start, right - x, h]);
    y = start + h;
  }
  outlineRects.push([left, y, width, top + height - y]);
  return [[regions.outline, outlineRects], [regions.title, titleRects], [regions.effect, lower ?? effectRects]];
}

function paintFrameRegions(ctx, frame, model, regions, frameClip, panel, border, makeCanvas) {
  const isolatedPendulum = Boolean(panel) && regions.effect !== regions.outline;
  for (const [opacity, rects] of frameRegionPasses(model, regions, frameClip, isolatedPendulum)) {
    if (opacity === 0) continue;
    ctx.save();
    try {
      ctx.globalAlpha = opacity;
      ctx.beginPath();
      for (const rect of rects) ctx.rect(...rect);
      ctx.clip();
      renderFrameLayer(ctx, frame);
    } finally {
      ctx.restore();
    }
  }
  if (isolatedPendulum && regions.effect > 0) {
    // The atlas has a transparent bevel. Painting it from the already
    // flattened frame lets dark artwork rails show beside the scale caps.
    const [x, y, width, height] = PENDULUM_PANEL_RECT;
    const layer = makeCanvas(width, height);
    const layerCtx = layer.getContext('2d');
    layerCtx.translate(-x, -y);
    paintPendulumPanel(layerCtx, panel, model.frameStyle, model.pendulumSize, border);
    ctx.save();
    try {
      ctx.globalAlpha = regions.effect;
      ctx.drawImage(layer, x, y);
    } finally {
      ctx.restore();
    }
  }
}

// Source aperture coordinates within each 700-row slot in gen_artwork_trims.py.
const ARTWORK_TRIM_SLOT_HEIGHT = 700;
const ARTWORK_TRIM_TOP = 160;
const ARTWORK_TRIM_SAMPLE_HEIGHT = ARTWORK_TRIM_SLOT_HEIGHT + 24;
const ARTWORK_TRIM_APERTURES = [
  [40, 49, 654, 663],  // ordinary
  [26, 28, 728, 553],  // large and medium have separate artwork
  [26, 28, 728, 553],
  [26, 28, 728, 594],  // small
];
// tools/gen_pendulum_panels.py packs paper styles, styled finishes and stock finishes.
const PENDULUM_PANEL_RECT = [27, 726, 759, 160];
const PENDULUM_PANEL_BOTTOM = PENDULUM_PANEL_RECT[1] + PENDULUM_PANEL_RECT[3];
const PENDULUM_PANEL_SIZE_SLOTS = { large: 0, medium: 1, small: 2 };

// Match the atlas's visible cap and panel pixels, including the soft outer
// rails. The gap between its top corners belongs to the frame, not the box.
function pendulumPanelRects(size, styled) {
  const [left, right] = styled ? [39, 773] : [47, 766];
  const capEdges = styled ? [[64, 751], [65, 749], [67, 747], [69, 745]]
    : [[68, 746], [69, 745], [70, 744], [71, 743]];
  let y = { large: 726, medium: 747, small: 775 }[size];
  const rects = [];
  for (const [leftEnd, rightStart] of capEdges.slice(size === 'large' ? 1 : 0)) {
    const h = leftEnd === capEdges.at(-1)[0] ? 2 : 1;
    rects.push([left, y, leftEnd - left, h], [rightStart, y, right - rightStart, h]);
    y += h;
  }
  rects.push([left, y, right - left, PENDULUM_PANEL_BOTTOM - y]);
  return rects;
}

function paintPendulumPanel(ctx, atlas, style, pendulumSize, border) {
  const [x, y, w, h] = PENDULUM_PANEL_RECT;
  const size = PENDULUM_PANEL_SIZE_SLOTS[pendulumSize ?? 'large'];
  const styleSlot = Math.max(0, FRAME_STYLE_KEYS.indexOf(style ?? 'auto'));
  ctx.drawImage(atlas, 0, (styleSlot * 3 + size) * h, w, h, x, y, w, h);
  if (border === 'border:foil' || border === 'border:platinum') {
    const finish = border === 'border:foil' ? 0 : 1;
    const slot = ((styleSlot === 0 ? 8 : 6) + finish) * 3 + size;
    ctx.drawImage(atlas, 0, slot * h, w, h, x, y, w, h);
  }
}
const ARTWORK_TRIM_GROUPS = { large: 1, medium: 2, small: 3 };
const artworkTrimCache = [];
const artworkTrimTextures = new WeakMap();

// Keep the bevel depth and corners at native scale when the opening changes
// size. Only the middle of each rail stretches to meet the opposite corner.
function artworkTrimCoordinate(position, start, end, sourceStart, sourceEnd) {
  const corner = 24;
  if (position < start + corner) return sourceStart + position - start;
  if (position >= end - corner) return sourceEnd + position - end;
  return sourceStart + corner + Math.round(
    (position - start - corner) * (sourceEnd - sourceStart - 2 * corner) / (end - start - 2 * corner));
}

// Stock Large has an artwork opening of roughly [55, 757). Its legacy
// Medium and Small sheets baked the rails at [48, 765). Remap the side
// bevels and the adjoining corner runs in the frame only. Underlying
// artwork keeps its destination and placement values.
const STOCK_PENDULUM_RAIL_TOP = 198;
const STOCK_PENDULUM_RAIL_BOTTOM = { medium: 780, small: 804 };
const STOCK_PENDULUM_RAIL_COLUMNS = [
  [36, Array.from({ length: 44 }, (_, index) => {
    const x = 36 + index;
    if (x < 44) return 0;
    if (x < 71) return index - 7;
    return 28 + Math.floor((x - 71 + 0.5) * 16 / 9);
  })],
  [733, Array.from({ length: 45 }, (_, index) => {
    if (index < 8) return 2 * index + 1;
    if (index < 35) return index + 8;
    return index;
  })],
];

function alignStockPendulumArtwork(ctx, size) {
  const railHeight = STOCK_PENDULUM_RAIL_BOTTOM[size] - STOCK_PENDULUM_RAIL_TOP;
  const height = railHeight + 12;
  for (const [left, samples] of STOCK_PENDULUM_RAIL_COLUMNS) {
    const outgoingLeft = left === 36;
    const width = samples.length;
    const strip = ctx.getImageData(left, STOCK_PENDULUM_RAIL_TOP, width, height);
    const original = strip.data.slice();
    const originalPixels = new Uint32Array(original.buffer);
    const pixels = new Uint32Array(strip.data.buffer);
    for (let y = 0; y < height; y++) {
      const row = y * width;
      // Fade only the surrounding frame texture at the ends of the splice.
      const feather = Math.min(1, y / 7, (height - y - 1) / 12);
      for (let x = 0; x < width; x++) {
        const outside = outgoingLeft ? x < 11 : x >= 33;
        if (!outside && y >= railHeight) continue;
        const position = row + x;
        const source = row + samples[x];
        const gap = outgoingLeft ? x > 0 && x < 8 : x >= 35 && x < 44;
        if (!gap && (!outside || feather === 1)) {
          pixels[position] = originalPixels[source];
          continue;
        }
        // Stretch the existing paper through the space vacated by the rail.
        const from = row + (outgoingLeft ? 0 : 42);
        const to = row + (outgoingLeft ? 1 : 44);
        const tween = outgoingLeft ? x / 8 : (x - 34) / 10;
        for (let channel = 0; channel < 4; channel++) {
          const index = position * 4 + channel;
          const fill = gap
            ? original[from * 4 + channel] * (1 - tween) + original[to * 4 + channel] * tween
            : original[source * 4 + channel];
          strip.data[index] = Math.round(original[index] * (1 - feather) + fill * feather);
        }
      }
    }
    ctx.putImageData(strip, left, STOCK_PENDULUM_RAIL_TOP);
  }
}

function smoothStockPendulumPanelShoulders(ctx, size) {
  // Medium and Small have a baked cap wider than the replacement. Remove
  // only its shoulder outside the x47..766 panel, keeping the atlas's
  // reference corners, inner rail and paper untouched.
  const top = pendulumGeometry(size).panelTop - 14;
  const height = STOCK_PENDULUM_RAIL_BOTTOM[size] + 10 - top;
  const margin = 5;
  for (const [left, width, inward] of [[35, 12, 1], [766, 14, -1]]) {
    const strip = ctx.getImageData(left, top - margin, width, height + 2 * margin);
    const stride = width * 4;
    const lower = (height + margin) * stride;
    for (let row = 0; row < height; row++) {
      const t = (row + 1) / (height + 1);
      const taper = Math.min(1, (row + 1) / margin, (height - row) / margin);
      for (let x = 0; x < width; x++) {
        const edge = inward === 1 ? x : width - 1 - x;
        const weight = Math.min(1, edge / 3) * taper;
        for (let channel = 0; channel < 4; channel++) {
          const offset = x * 4 + channel;
          const upperNear = strip.data[(margin - 1) * stride + offset];
          const upperFar = strip.data[offset];
          const lowerNear = strip.data[lower + offset];
          const lowerFar = strip.data[lower + (margin - 1) * stride + offset];
          const paper = (upperNear * (1 - t) + upperFar * t) * (1 - t)
            + (lowerFar * (1 - t) + lowerNear * t) * t;
          const index = (row + margin) * stride + offset;
          strip.data[index] = Math.round(strip.data[index] * (1 - weight) + paper * weight);
        }
      }
    }
    ctx.putImageData(strip, left, top - margin);
  }
}

function paintNameBox(ctx, atlas) {
  ctx.drawImage(atlas, 0, CARD_HEIGHT, CARD_WIDTH, BACKGROUND_NAME_STRIP_HEIGHT,
    0, BACKGROUND_NAME_STRIP_TOP, CARD_WIDTH, BACKGROUND_NAME_STRIP_HEIGHT);
}

function paintSizedPendulumBackground(ctx, frame, sourceTop, size) {
  // Preserve the upper and lower rail corners. Fit only the runs between
  // them and the blank paper above and below to follow the main panel.
  const { panelTop } = pendulumGeometry(size);
  const sourceRows = [0, 170, sourceTop - 24, sourceTop + 24, 713, 761, 905, CARD_HEIGHT];
  const targetRows = [0, 170, 186, 234, panelTop - 24, panelTop + 24, 905, CARD_HEIGHT];
  for (let i = 0; i < sourceRows.length - 1; i++) {
    ctx.drawImage(frame, 0, sourceRows[i], CARD_WIDTH, sourceRows[i + 1] - sourceRows[i],
      0, targetRows[i], CARD_WIDTH, targetRows[i + 1] - targetRows[i]);
  }
}

function finishFrameSurface(frame, texture, pendulumSize, {
  bakedLink = false, backgroundBody = false, backgroundTop = null, repairLip = true, nameBox = null,
  panel = null, style = null, border = null,
} = {}) {
  const resizeBackground = backgroundTop !== null && pendulumSize !== 'large';
  if (!frame || (!texture && !nameBox && !panel && !resizeBackground)) return frame;
  const group = ARTWORK_TRIM_GROUPS[pendulumSize] ?? 0;
  const cached = artworkTrimCache.findIndex((entry) =>
    entry.frame === frame && entry.texture === texture && entry.group === group &&
    entry.bakedLink === bakedLink && entry.backgroundBody === backgroundBody && entry.backgroundTop === backgroundTop &&
    entry.repairLip === repairLip &&
    entry.nameBox === nameBox && entry.panel === panel && entry.style === style && entry.border === border);
  if (cached >= 0) {
    const [entry] = artworkTrimCache.splice(cached, 1);
    artworkTrimCache.push(entry);
    return entry.finished;
  }

  const finished = inkCanvas(CARD_WIDTH, CARD_HEIGHT);
  const ctx = finished.getContext('2d', { willReadFrequently: true });
  if (resizeBackground) paintSizedPendulumBackground(ctx, frame, backgroundTop, pendulumSize);
  else if (backgroundBody) ctx.drawImage(frame, ...OVERFRAME_RECT, ...OVERFRAME_RECT);
  else ctx.drawImage(frame, 0, 0, CARD_WIDTH, CARD_HEIGHT);
  const alignStockRails = panel && (!style || style === 'auto') &&
    Object.hasOwn(STOCK_PENDULUM_RAIL_BOTTOM, pendulumSize);
  if (alignStockRails) alignStockPendulumArtwork(ctx, pendulumSize);
  if (texture) {
    const pixels = ctx.getImageData(0, ARTWORK_TRIM_TOP, CARD_WIDTH, ARTWORK_TRIM_SAMPLE_HEIGHT);
    let samples = artworkTrimTextures.get(texture);
    if (!samples) {
      const sampleCtx = inkCanvas(CARD_WIDTH, 9 * ARTWORK_TRIM_SLOT_HEIGHT).getContext('2d');
      sampleCtx.drawImage(texture, 0, 0);
      samples = sampleCtx.getImageData(0, 0, CARD_WIDTH, 9 * ARTWORK_TRIM_SLOT_HEIGHT).data;
      artworkTrimTextures.set(texture, samples);
    }
    // The shared metal sample is wider at the cap than the visible effect
    // panel. Keep background metal within the panel's silhouette at that join.
    const cap = backgroundTop === null ? null : pendulumPanelRects(pendulumSize, backgroundTop === 210);
    if (paintArtworkTrim(pixels.data, samples, group, bakedLink, repairLip, cap)) {
      ctx.putImageData(pixels, 0, ARTWORK_TRIM_TOP);
    } else if (!nameBox && !panel && !resizeBackground) return frame;
  }
  if (nameBox) paintNameBox(ctx, nameBox);
  if (alignStockRails) smoothStockPendulumPanelShoulders(ctx, pendulumSize);
  if (panel) paintPendulumPanel(ctx, panel, style, pendulumSize, border);
  artworkTrimCache.push({ frame, texture, group, bakedLink, backgroundBody, backgroundTop, repairLip,
    nameBox, panel, style, border, finished });
  if (artworkTrimCache.length > 4) artworkTrimCache.shift();
  return finished;
}

function paintArtworkTrim(pixels, samples, group, bakedLink, repairLip, cap) {
  const stride = 4 * CARD_WIDTH;
  const alpha = (x, y) => pixels[y * stride + x * 4 + 3];
  const middleX = 406;
  const middleY = 525 - ARTWORK_TRIM_TOP;
  if (alpha(middleX, middleY) >= 128) return false;
  let left = middleX;
  let right = middleX;
  let top = middleY;
  let bottom = middleY;
  while (left > 40 && alpha(left - 1, middleY) < 128) left--;
  while (right < 772 && alpha(right, middleY) < 128) right++;
  while (top > 24 && alpha(middleX, top - 1) < 128) top--;
  while (bottom < ARTWORK_TRIM_SLOT_HEIGHT - 8 && alpha(middleX, bottom) < 128) bottom++;
  if (left <= 40 || right >= 772 || top <= 24 || bottom >= ARTWORK_TRIM_SLOT_HEIGHT - 8) return false;

  const [sourceLeft, sourceTop, sourceRight, sourceBottom] = ARTWORK_TRIM_APERTURES[group];
  const origin = group * ARTWORK_TRIM_SLOT_HEIGHT;
  const markerOffset = 4 * ARTWORK_TRIM_SLOT_HEIGHT * stride;
  const shadowOffset = 5 * ARTWORK_TRIM_SLOT_HEIGHT * stride;
  const first = left - 24;
  const end = right + 24;
  const columns = new Int32Array(end - first);
  for (let x = first; x < end; x++) {
    columns[x - first] = artworkTrimCoordinate(x, left, right, sourceLeft, sourceRight) * 4;
  }
  for (let y = top - 24; y < Math.min(bottom + 24, ARTWORK_TRIM_SLOT_HEIGHT); y++) {
    const row = (origin + artworkTrimCoordinate(y, top, bottom, sourceTop, sourceBottom)) * stride;
    const clipCap = cap && y + ARTWORK_TRIM_TOP >= cap[0][1];
    const start = clipCap ? Math.max(first, cap[0][0]) : first;
    const stop = clipCap ? Math.min(end, cap[1][0] + cap[1][2]) : end;
    for (let x = start; x < stop; x++) {
      const target = y * stride + 4 * x;
      let sample = row + columns[x - first];
      let coverage = samples[sample + 3];
      const shadow = repairLip ? samples[sample + shadowOffset + 3] : 0;
      if ((!coverage && !shadow) || !pixels[target + 3] || (bakedLink && samples[markerOffset + target + 3])) continue;
      let underlay = target;
      if (!coverage) {
        // Some flattened frames have a dark metal lip just beyond the reference
        // rail. Isolate that narrow trough and reuse the nearby local paper under
        // the reference shadow. The rest of the existing soft fringe is intact.
        const dx = Math.sign(x - Math.max(left, Math.min(right - 1, x)));
        const dy = Math.sign(y - Math.max(top, Math.min(bottom - 1, y)));
        const step = dx * 4 + dy * stride;
        const distance = group ? 9 : 22;
        const paperX = x + distance * dx;
        const paperY = y + distance * dy;
        if (paperX < 0 || paperX >= CARD_WIDTH || paperY < 0 || paperY >= ARTWORK_TRIM_SAMPLE_HEIGHT) continue;
        const peak = Math.max(pixels[target], pixels[target + 1], pixels[target + 2]);
        const low = Math.min(pixels[target], pixels[target + 1], pixels[target + 2]);
        const fringe = target + 3 * step;
        underlay = target + distance * step;
        if (peak > 50 || peak - low > 20 ||
            Math.max(pixels[fringe], pixels[fringe + 1], pixels[fringe + 2]) < peak + 22 ||
            Math.max(pixels[underlay], pixels[underlay + 1], pixels[underlay + 2]) < 90) continue;
        sample += shadowOffset;
        coverage = shadow;
      }
      // Source-atop gives the reference material the same coverage and opacity
      // as the host frame. Keep the original aperture alpha and its shadow fringe.
      for (let channel = 0; channel < 3; channel++) {
        pixels[target + channel] = Math.round(
          (pixels[underlay + channel] * (255 - coverage) + samples[sample + channel] * coverage) / 255);
      }
    }
  }
  return true;
}

function finishEffectBorder(frame, atlas, model, makeCanvas) {
  if (!frame || !atlas) return frame;
  const style = model.frameStyle ?? 'auto';
  const styled = style !== 'auto';
  // tools/gen_effect_borders.py orders the three ordinary panels, then
  // stock and styled Pendulum panels in large, medium, small order.
  const slot = model.isPendulum
    ? (styled ? 6 : 3) + ({ large: 0, medium: 1, small: 2 })[model.pendulumSize ?? 'large']
    : model.frameType === 'skill' || !styled ? 0 : style === 'rebirth' ? 2 : 1;
  const finished = makeCanvas(CARD_WIDTH, CARD_HEIGHT);
  const ctx = finished.getContext('2d');
  renderFrameLayer(ctx, frame);
  ctx.save();
  try {
    ctx.beginPath();
    for (const rect of effectPanelRects(model, { lowerOnly: true })) ctx.rect(...rect);
    ctx.clip();
    ctx.globalCompositeOperation = 'source-atop';
    ctx.drawImage(atlas, 0, slot * 400, 743, 400, 35, 730, 743, 400);
  } finally {
    ctx.restore();
  }
  return finished;
}

function renderFrameAndBorder(ctx, model, plan, image, opacity, outlines, makeCanvas = inkCanvas) {
  const trim = artworkTrimSourceId(plan.border);
  const texture = trim ? image(trim) : null;
  const panel = plan.pendulumPanel ? image(plan.pendulumPanel) : null;
  const frame = finishFrameSurface(image(plan.frame), texture, model.isPendulum ? model.pendulumSize ?? 'large' : null, {
    bakedLink: plan.frame.startsWith('frame:link/') && plan.frame !== 'frame:link/base' && !plan.linkProtection,
    repairLip: !plan.frame.startsWith('frame:style/'),
    nameBox: plan.styledNameBox ? image(plan.styledNameBox) : null,
    panel,
    style: model.frameStyle,
    border: plan.border,
  });
  const finished = plan.effectBorder && (plan.frameRegions?.effect ?? opacity) > 0
    ? finishEffectBorder(frame, image(plan.effectBorder), model, makeCanvas)
    : frame;
  const protection = plan.frameProtection;
  const inkBands = bakedStatInkBands(model, plan, outlines);
  const stats = inkBands.length ? splitFrameStatInk(finished, inkBands, makeCanvas) : null;
  const frameClip = (protection ?? plan.linkProtection)?.frameClip;
  const body = stats?.body ?? finished;
  const regions = plan.frameRegions;
  if (regions && Object.values(regions).some((value) => value !== opacity)) {
    paintFrameRegions(ctx, body, model, regions, frameClip, panel, plan.border, makeCanvas);
  } else {
    ctx.save();
    try {
      ctx.globalAlpha = opacity;
      renderFrameLayer(ctx, body, frameClip);
    } finally {
      ctx.restore();
    }
  }
  renderBorderLayer(ctx, plan.border ? image(plan.border) : null, regions?.outline ?? 1);
  for (const { layer, left, top } of stats?.bands ?? []) ctx.drawImage(layer, left, top);
}

function needsProtectedInk(plan) {
  return Boolean(plan?.linkProtection || plan?.frameProtection);
}

function titleBackdropOpacity(plan, opacity) {
  // Some glyphs can extend into the neighboring outline. Mattes only fill
  // transparent pixels in the sampled backdrop and leave opaque paper intact.
  return plan.frameRegions ? Math.min(plan.frameRegions.title, plan.frameRegions.outline) : opacity;
}

function inkCanvas(width, height) {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  return canvas;
}

/** Extract just the rating ink from the approved stock digit box for a different style panel. */
function styledLinkRating(img, makeCanvas = null) {
  // The stock 46×42 box also contains the blue panel, stat line, hyphen and corner.
  // Restrict the dark-ink mask to the native digit area, after the source was validated.
  const canvas = makeCanvas ? makeCanvas(46, 42, { willReadFrequently: true }) : document.createElement('canvas');
  if (!makeCanvas) {
    canvas.width = 46;
    canvas.height = 42;
  }
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  ctx.drawImage(img, 0, 0, 46, 42);
  const pixels = ctx.getImageData(0, 0, 46, 42);
  for (let y = 0; y < 42; y++) {
    for (let x = 0; x < 46; x++) {
      const i = (y * 46 + x) * 4;
      const brightest = Math.max(pixels.data[i], pixels.data[i + 1], pixels.data[i + 2]);
      const alpha = x >= 8 && x < 38 && y >= 8 && y < 33
        ? Math.max(0, Math.round((180 - brightest) * 255 / 180)) : 0;
      pixels.data[i] = pixels.data[i + 1] = pixels.data[i + 2] = 17;
      pixels.data[i + 3] = alpha;
    }
  }
  ctx.putImageData(pixels, 0, 0);
  return canvas;
}

/**
 * Layer 3b: the Link markers and rating. A baked frame with a manual rating borrows the digit box
 * of a frame that prints that rating (donor); a layered Link draws one sprite per visible marker
 * in its C05 box and the independent digit. A hidden marker draws nothing.
 */
function renderLinkLayer(ctx, plan, images, outlines, makeRatingCanvas = null) {
  const drawIn = (img, [x, y, width, height]) => ctx.drawImage(img, x, y, width, height);
  if (plan.donor) {
    const [x, y, width, height] = plan.donor.rect;
    ctx.save();
    ctx.beginPath();
    ctx.rect(x, y, width, height);
    ctx.clip();
    ctx.drawImage(images.get(plan.donor.assetId), 0, 0, CARD_WIDTH, CARD_HEIGHT);
    ctx.restore();
  }
  for (const marker of plan.markers) drawIn(images.get(marker.assetId), marker.rect);
  if (plan.linkProtection) {
    // Keep the genuine rating and label sprites together so their contrast
    // edges sit below all the original ink, without touching marker pixels.
    const plainAtk = outlines.atk !== true
      ? plan.linkProtection.ink.find(({ assetId }) => assetId === LINK_ATK_LABEL_SOURCE) : null;
    const ink = [plan.digit, ...plan.linkProtection.ink.filter((entry) => entry !== plainAtk)];
    const left = Math.max(0, Math.min(...ink.map(({ rect }) => rect[0])) - INK_CONTRAST_RADIUS);
    const top = Math.max(0, Math.min(...ink.map(({ rect }) => rect[1])) - INK_CONTRAST_RADIUS);
    const right = Math.min(CARD_WIDTH, Math.max(...ink.map(({ rect }) => rect[0] + rect[2])) + INK_CONTRAST_RADIUS);
    const bottom = Math.min(CARD_HEIGHT, Math.max(...ink.map(({ rect }) => rect[1] + rect[3])) + INK_CONTRAST_RADIUS);
    const layer = (makeRatingCanvas ?? inkCanvas)(right - left, bottom - top);
    const inkCtx = layer.getContext('2d');
    if (!inkCtx) throw new OrdinaryTextUnavailable('front', 'unmeasurable');
    for (const { assetId, rect: [x, y, w, h] } of ink) {
      inkCtx.drawImage(images.get(assetId), x - left, y - top, w, h);
    }
    protectInk(inkCtx);
    ctx.drawImage(layer, left, top);
    if (plainAtk) drawIn(images.get(plainAtk.assetId), plainAtk.rect);
    return;
  }
  if (plan.digit) {
    const digit = images.get(plan.digit.assetId);
    drawIn(plan.frame.startsWith('frame:style/') ? styledLinkRating(digit, makeRatingCanvas) : digit, plan.digit.rect);
  }
}

/**
 * Draws the localized attribute name horizontally in white near the top of the attribute orb.
 */
function renderAttributeLabel(ctx, labelText, cfg) {
  const text = String(labelText || '').trim().toUpperCase();
  if (!text) return;

  const cx = cfg.x + cfg.size / 2;
  const labelY = cfg.y + cfg.labelOffsetY;

  ctx.save();
  ctx.font = `${cfg.labelFontSize}px ${cfg.labelFontFamily}`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillStyle = '#ffffff';
  ctx.fillText(text, cx, labelY, cfg.labelMaxWidth);
  ctx.restore();
}

/**
 * Layer 3c: Attribute and its label, Level/Rank stars (monsters, up to 13, see starRects in
 * js/model.js), or the Spell/Trap header + icon.
 */
function renderIconsLayer(ctx, model, plan, images, ordinaryView, outlines) {
  // Attribute top-right + localized label overlay. None draws neither; a prelettered badge carries
  // its own word, so only one label ever prints
  if (plan.attribute) {
    const cfg = LAYOUT_CONFIG.attribute;
    ctx.drawImage(images.get(plan.attribute.assetId), cfg.x, cfg.y, cfg.size, cfg.size);
    if (!ordinaryView) renderAttributeLabel(ctx, plan.attribute.label, cfg);
  }

  if (plan.stars) {
    const starImg = images.get(plan.stars.assetId);
    for (const [x, y, width, height] of plan.stars.rects) ctx.drawImage(starImg, x, y, width, height);
  }
  if (ordinaryView) {
    const icon = ordinaryView.headerIcon;
    if ((icon?.assetId ?? null) !== plan.spellTrapIcon) {
      throw new OrdinaryTextUnavailable('spellTrapHeader', 'unmeasurable');
    }
    if (icon) ctx.drawImage(images.get(icon.assetId), icon.x, icon.y, icon.width, icon.height);
  } else if (model.cardCategory === 'spell' || model.cardCategory === 'trap') {
    // Spell / Trap header right-aligned under title bar in Small Caps, with optional icon inside brackets
    drawSpellTrapHeader(ctx, model.typeLine, plan.spellTrapIcon ? images.get(plan.spellTrapIcon) : null,
      outlines.typeLine === true);
  }
  // Skill cards have no attribute, Level or header: the type line goes in the text box.
  // Non-monster Tokens print none of them.
}

/**
 * Draws "[ Spell Card (icon) ]" letter by letter so tracking and gaps match the reference cards.
 * Without words, the brackets go around the icon alone; without words or icon, nothing is drawn.
 * Words too long for the card are narrowed to start at cfg.leftX; brackets and icon keep their
 * size (mirrors _draw_spell_trap_header in server/renderer.py).
 */
function drawSpellTrapHeader(ctx, typeLine, iconImg, outlined) {
  const cfg = LAYOUT_CONFIG.spellTrapHeader;
  const useNative = cfg.nativeSmallCaps && isFontLoaded('YGOSmallCapsBold');
  const weightPrefix = cfg.fontWeight ? `${cfg.fontWeight} ` : '';
  const largeFont = `${weightPrefix}${cfg.fontSize}px ${cfg.fontFamily}`;
  const smallFont = `${weightPrefix}${Math.round(cfg.fontSize * cfg.smallCapsRatio * 10) / 10}px ${cfg.fontFamily}`;

  // Each glyph with the font it needs
  const glyphs = (str) =>
    resolveSmallCapsRuns(buildSmallCapsSegments(str), useNative).flatMap((run) =>
      [...run.text].map((ch) => ({ ch, font: run.useSmallFont ? smallFont : largeFont }))
    );
  const width = (g) => {
    ctx.font = g.font;
    return measureTextWithAccents(ctx, g.ch);
  };
  // The header as written ("Carta de Magia"), split into words
  const words = glyphs(String(typeLine || '').trim().replace(/^\[|\]$/g, ''))
    .reduce((ws, g) => (/\s/.test(g.ch) ? ws.push([]) : ws[ws.length - 1].push(g), ws), [[]])
    .filter((gs) => gs.length);
  if (words.length === 0 && !iconImg) return;
  const [open] = glyphs('[');
  const [close] = glyphs(']');
  const wordWidth = (gs) => gs.reduce((sum, g) => sum + width(g), 0) + cfg.tracking * (gs.length - 1);

  const wordsW =
    words.reduce((sum, gs) => sum + wordWidth(gs), 0) + (cfg.wordGap + cfg.tracking) * Math.max(0, words.length - 1);
  const tailW = iconImg ? cfg.iconGap + cfg.iconSize + cfg.closingGap : cfg.bracketGap;
  // Words that would push "[" left of cfg.leftX are narrowed, letters and gaps alike
  const fixedW = width(open) + cfg.bracketGap + tailW + width(close);
  const squeeze = wordsW > 0 ? Math.min(1, (cfg.rightX - cfg.leftX - fixedW) / wordsW) : 1;
  let x = cfg.rightX - (width(open) + cfg.bracketGap + wordsW * squeeze + tailW + width(close));

  let iconX;
  // Paint the words and brackets together so the icon never contributes to the outline.
  const bounds = [0, cfg.y - 2 * cfg.fontSize, CARD_WIDTH, cfg.y + cfg.fontSize];
  paintTextOutline(ctx, outlined, bounds, (ink) => {
    ink.save();
    ink.fillStyle = '#111111';
    ink.textAlign = 'left';
    ink.textBaseline = 'alphabetic';
    const draw = (g, scaleX = 1) => {
      ink.font = g.font;
      if (scaleX === 1) {
        fillTextWithAccents(ink, g.ch, x, cfg.y);
      } else {
        ink.save();
        ink.translate(x, 0);
        ink.scale(scaleX, 1);
        fillTextWithAccents(ink, g.ch, 0, cfg.y);
        ink.restore();
      }
      x += measureTextWithAccents(ink, g.ch) * scaleX;
    };
    draw(open);
    x += cfg.bracketGap;
    words.forEach((gs, i) => {
      if (i) x += (cfg.wordGap + cfg.tracking) * squeeze;
      gs.forEach((g, j) => {
        if (j) x += cfg.tracking * squeeze;
        draw(g, squeeze);
      });
    });
    if (iconImg) {
      x += cfg.iconGap;
      iconX = Math.round(x);
      x += cfg.iconSize + cfg.closingGap;
    } else {
      x += cfg.bracketGap;
    }
    draw(close);
    ink.restore();
  });
  if (iconImg) ctx.drawImage(iconImg, iconX, cfg.iconY, cfg.iconSize, cfg.iconSize);
}

/**
 * Layer 4: Official typography (Title, TypeLine, auto-scaled Effect/Lore, ATK/DEF, Passcode).
 */
/**
 * Whether a Monster or Skill card prints a type line: one with only spaces in it prints nothing,
 * and its row goes to the text box (mirrors _prints_type_line in server/renderer.py).
 */
function printsTypeLine(model) {
  const typed = model.cardCategory === 'monster' || model.cardCategory === 'skill';
  return typed && String(model.typeLine ?? '').trim() !== '';
}

/**
 * The boxes whose text is fitted by size, as the card draws them: the Effect text box (desc),
 * below the type line when one prints, and on Pendulum frames the Pendulum Effect (pendDesc).
 * shrink is the card's choice to tighten the lines of a box whose text does not fit (see
 * layoutFittedBox).
 */
function fittedTextBoxes(model) {
  const cfg = LAYOUT_CONFIG.effectBox;
  const pendulum = LAYOUT_CONFIG.pendulum;
  let y = model.isPendulum ? pendulum.effectBoxY : cfg.y;
  let maxHeight =
    model.cardCategory === 'monster'
      ? (model.isPendulum ? pendulum.monsterMaxHeight : cfg.monsterMaxHeight)
      : cfg.spellTrapMaxHeight;
  if (printsTypeLine(model)) {
    const typeOffset = Math.round(cfg.typeLineFontSize * 0.85) + cfg.typeLineGap;
    y += typeOffset;
    maxHeight -= typeOffset;
  }
  const boxes = [
    {
      key: 'desc',
      text: model.desc,
      x: cfg.x,
      y,
      width: cfg.width,
      maxHeight,
      fontFamily: model.isNormalMonster ? cfg.descItalicFontFamily : cfg.descFontFamily,
      maxSize: cfg.maxFontSize,
      minSize: cfg.minFontSize,
      lineHeightRatio: cfg.lineHeightRatio,
      shrink: Boolean(model.descShrink),
    },
  ];
  if (model.isPendulum) {
    const [x, y, width, maxHeight] = pendulumGeometry(model.pendulumSize).pendDesc;
    boxes.unshift({
      key: 'pendDesc',
      text: model.pendDesc,
      x,
      y,
      width,
      maxHeight,
      fontFamily: cfg.descFontFamily,
      maxSize: pendulum.maxFontSize,
      minSize: pendulum.minFontSize,
      lineHeightRatio: cfg.lineHeightRatio,
      shrink: Boolean(model.pendDescShrink),
    });
  }
  return boxes;
}

/**
 * Lays text out in a box as drawFittedText draws it: the largest size from maxSize down to minSize
 * whose lines fit maxHeight, else minSize. A line prints while its glyphs end at most 4 px below
 * the box; `shown` is how many of `lines` print, from the first (mirrors _layout_fitted_text in
 * server/renderer.py).
 * @returns {{ size: number, lineHeight: number, lines: { text: string, isLastInParagraph: boolean }[], shown: number }}
 */
function layoutFittedText(ctx, text, y, width, maxHeight, fontFamily, maxSize, minSize, lineHeightRatio) {
  let size = minSize;
  let lines = [];
  for (let s = maxSize; s >= minSize; s--) {
    ctx.font = `${s}px ${fontFamily}`;
    const wrapped = wrapText(ctx, text, width);
    if (wrapped.length * s * lineHeightRatio <= maxHeight || s === minSize) {
      size = s;
      lines = wrapped;
      break;
    }
  }
  const lineHeight = size * lineHeightRatio;
  let shown = 0;
  while (shown < lines.length && !(y + shown * lineHeight + size > y + maxHeight + 4)) shown++;
  return { size, lineHeight, lines, shown };
}

// How many of a layout's lines there are up to the last one with text
function linesWithText(lines) {
  let count = lines.length;
  while (count > 0 && !lines[count - 1].text) count--;
  return count;
}

/**
 * Lays a box (see fittedTextBoxes) out. Text that loses lines even at the box's smallest size is
 * laid out again with tighter lines when the card asks to shrink it (tight: true): only the line
 * spacing changes, the letters keep that size (mirrors _layout_fitted_box in server/renderer.py).
 */
function layoutFittedBox(ctx, box) {
  const { text, y, width, maxHeight, fontFamily, maxSize, minSize } = box;
  const layout = layoutFittedText(ctx, text, y, width, maxHeight, fontFamily, maxSize, minSize, box.lineHeightRatio);
  if (!box.shrink || layout.shown >= linesWithText(layout.lines)) return { ...layout, tight: false };
  const tight = LAYOUT_CONFIG.effectBox.tightLineHeightRatio;
  const { size } = layout;
  return { ...layoutFittedText(ctx, text, y, width, maxHeight, fontFamily, size, size, tight), tight: true };
}

/**
 * Draws a box's text (see fittedTextBoxes) auto-scaled (largest size from maxSize down to minSize
 * that fits) and justified inside it, and returns its layout (see layoutFittedBox).
 * ctx.fillStyle must already be set.
 */
function drawFittedText(ctx, box) {
  const { x, y, width } = box;
  ctx.save();
  ctx.textAlign = 'left';
  ctx.textBaseline = 'top';
  const layout = layoutFittedBox(ctx, box);
  const { size, lineHeight, lines, shown } = layout;
  ctx.font = `${size}px ${box.fontFamily}`;
  for (let i = 0; i < shown; i++) {
    const lineY = y + i * lineHeight;
    const lineObj = lines[i];
    if (!lineObj.text) continue;
    if (lineObj.isLastInParagraph) {
      fillTextWithAccents(ctx, lineObj.text, x, lineY);
    } else {
      fillJustifiedLine(ctx, lineObj.text, x, lineY, width, size);
    }
  }
  ctx.restore();
  return layout;
}

/**
 * Pendulum box: Pendulum Scales in the side columns and the Pendulum Effect in the middle.
 */
function renderPendulumLayer(ctx, model, scaleOutline, effectOutline) {
  if (!model.isPendulum) return;
  const cfg = LAYOUT_CONFIG.pendulum;
  const { scaleBaselineY, scaleCenters } = pendulumGeometry(model.pendulumSize, model.frameStyle);

  // An omitted side uses the legacy shared scale; null explicitly leaves that side blank.
  const scales = [model.pendScaleLeft, model.pendScaleRight];
  ctx.save();
  try {
    ctx.fillStyle = '#111111';
    ctx.font = `${cfg.scaleFontSize}px ${cfg.scaleFontFamily}`;
    ctx.textAlign = 'left';
    ctx.textBaseline = 'alphabetic';
    for (const [index, side] of scales.entries()) {
      const value = side === undefined ? model.pendScale : side;
      if (value === null || value === undefined) continue;
      const text = String(value);
      const bounds = ctx.measureText(text);
      const x = scaleCenters[index] + (bounds.actualBoundingBoxLeft - bounds.actualBoundingBoxRight) / 2;
      const y = scaleBaselineY + PENDULUM_SCALE_INK_DESCENT - bounds.actualBoundingBoxDescent;
      paintTextOutline(ctx, scaleOutline,
        [x - bounds.actualBoundingBoxLeft, y - bounds.actualBoundingBoxAscent,
          x + bounds.actualBoundingBoxRight, y + bounds.actualBoundingBoxDescent],
        (ink) => ink.fillText(text, x, y));
    }
  } finally {
    ctx.restore();
  }

  if (model.pendDesc) {
    ctx.save();
    ctx.fillStyle = '#111111';
    const box = fittedTextBoxes(model).find((b) => b.key === 'pendDesc');
    paintTextOutline(ctx, effectOutline, [box.x - 3, box.y - 3, box.x + box.width + 3, box.y + box.maxHeight + 6],
      (ink) => drawFittedText(ink, box));
    ctx.restore();
  }
}

// Edition texts printed in Copperplate rather than Stone Serif
const WIDE_EDITIONS = ['SPEED DUEL', 'DUEL TERMINAL'];

/**
 * Draws an edition text left-aligned at x, narrowed to maxWidth, and returns the width drawn.
 * A standard text ("1st Edition" prints its "st" smaller and raised) prints stretched, as on real
 * cards; Custom text (isCustom) prints as typed, even when it reads like a standard one (mirrors
 * _draw_edition in server/renderer.py). ctx.fillStyle must be set.
 */
function drawEdition(ctx, text, x, y, maxWidth, isCustom = false) {
  const cfg = LAYOUT_CONFIG.edition;
  const standard = !isCustom && Object.hasOwn(cfg.stretchX, text);
  const stretch = standard ? cfg.stretchX[text] : 1;
  const font = `${cfg.fontSize}px ${cfg.fontFamily}`;
  ctx.save();
  ctx.textAlign = 'left';
  ctx.textBaseline = 'alphabetic';
  ctx.translate(x, y);
  ctx.scale(stretch, 1);
  let width;
  if (standard && text === '1st Edition') {
    // Narrower than any slot it goes in, so it is never squeezed
    ctx.font = font;
    width = fillTextWithAccents(ctx, '1', 0, 0);
    ctx.font = `${cfg.ordinalFontSize}px ${cfg.fontFamily}`;
    width += fillTextWithAccents(ctx, 'st', width, -cfg.ordinalRise);
    ctx.font = font;
    width += fillTextWithAccents(ctx, ' Edition', width, 0);
  } else {
    ctx.font = standard && WIDE_EDITIONS.includes(text) ? `${cfg.wideFontSize}px ${cfg.wideFontFamily}` : font;
    width = fillTextWithAccents(ctx, text, 0, 0, maxWidth / stretch);
  }
  ctx.restore();
  return width * stretch;
}

/**
 * Returns where the bottom row's free space starts, which limits the bottom watermark.
 */
// C08 selected title renderer (effective model fields only). Legacy models still use
// the unchanged native small-caps path below. The pure plan owns exact glyph/face IDs.
const TITLE_LAYER_HEIGHT = 158;
const NAME_OUTLINE_RADIUS = 2;

// Existing tile/editor error handlers consume AssetSourceError.results for named Retry.
// Loader promises may share one rejection between callers with different requested modes.
function titleSourceError(title, error) {
  if (!(error instanceof AssetSourceError) || error.results?.length) return error;
  const { assetId } = error;
  const role = title.sharedSources.find((source) => source.assetId === assetId)?.role
    ?? (title.plan.patternId && title.plan.patternId === assetId ? 'name-pattern' : null);
  if (!role) return error;
  // Preserve the shared rejection as the local cause, with caller-specific result metadata.
  const failures = error.failures.map((failure) => ({ ...failure }));
  return new AssetSourceError(assetId, failures, {
    message: error.message,
    path: error.path,
    url: error.url,
    cause: error,
    results: [{ assetId, role, requested: title.requested, drawn: null, failures }],
  });
}

function titleFailure(title, assetId, reason = 'load') {
  return titleSourceError(title, new AssetSourceError(assetId, [{ variant: VARIANT_SHARED, reason }]));
}

// P04 registers the intrinsic face with explicit weight and normal style.
// All other supported FontFace selection/metric descriptors have their initial
// values. Compare with these trusted defaults, including for a cached face.
function intrinsicFaceDescriptorsMatch(face, family, weight, style = 'normal') {
  return face.family === family && face.weight === weight && face.style === style &&
    typeof face.unicodeRange === 'string' && /^U\+0{1,6}-10FFFF$/i.test(face.unicodeRange.trim()) &&
    (face.stretch === 'normal' || face.stretch === '100%') &&
    ['variant', 'featureSettings', 'variationSettings', 'ascentOverride', 'descentOverride', 'lineGapOverride']
      .every((key) => !(key in face) || face[key] === 'normal') &&
    (!('display' in face) || face.display === 'auto') &&
    (!('sizeAdjust' in face) || face.sizeAdjust === '100%');
}

/** Verify the shared material and faces of a trusted selectedTitlePlan.
 * The returned results cover successful nonimage sources only; the selected pattern still
 * requires the normal image resolver. A failure throws its typed source error.
 * The job owner must bind the result to affected copies and keep its generations current.
 */
export async function prepareSelectedTitle(plan, assetMode) {
  if (!plan) return null;
  const requested = normalizeAssetMode(assetMode);
  const sharedSources = selectedTitleSharedSourceEntries(plan);
  const required = sharedSources.map(({ assetId }) => assetId);
  if (plan.patternId) required.push(plan.patternId);
  const generations = new Map(required.map((id) => [id, sourceGeneration(id)]));
  const fontSet = globalThis.document?.fonts;
  const title = { plan, requested, sharedSources, generations, fontSet, faces: null };
  try {
    if (plan.recipeProvider) {
      // The checked provider loader is supplied by P04. Until that API is available,
      // refuse the required source without claiming the material bytes were missing.
      if (typeof assetSources.loadNameRecipeProvider !== 'function') {
        throw titleFailure(title, plan.recipeProvider.id, 'load');
      }
      const material = await assetSources.loadNameRecipeProvider(plan.recipeProvider);
      if (!nameRecipeProviderMatches(material)) throw titleFailure(title, plan.recipeProvider.id, 'invalid');
    }
    const settled = await Promise.allSettled(plan.fontIds.map(async (id) => {
      const expected = selectedTitleFace(id);
      const face = await loadTypographyFont(id);
      if (!intrinsicFaceDescriptorsMatch(face, expected.family, expected.weight)) {
        throw titleFailure(title, id, 'invalid');
      }
      return Object.freeze({ id, face, family: expected.family, weight: expected.weight });
    }));
    const failure = settled.find((result) => result.status === 'rejected');
    if (failure) throw failure.reason;
    title.faces = Object.freeze(settled.map((result) => result.value));
  } catch (error) {
    throw titleSourceError(title, error);
  }
  assertSelectedTitleCurrent(title);
  const sharedResults = sharedSources.map(({ assetId, role }) => ({
    assetId, role, requested, drawn: VARIANT_SHARED, failures: [],
  }));
  return { ...title, sharedResults };
}

/** Selected title measure and paint require the exact decoded registrations. */
export function assertSelectedTitleCurrent(title) {
  if (!title) return;
  title.assertMaterialCurrent?.();
  for (const [id, generation] of title.generations) {
    if (generation !== sourceGeneration(id)) throw titleFailure(title, id);
  }
  for (const [index, id] of title.plan.fontIds.entries()) {
    const ready = title.faces?.[index];
    if (!ready || ready.id !== id || globalThis.document?.fonts !== title.fontSet ||
        ready.face.status !== 'loaded' || !title.fontSet?.has(ready.face)) throw titleFailure(title, id);
    if (!intrinsicFaceDescriptorsMatch(ready.face, ready.family, ready.weight) ||
        [...title.fontSet].some((other) => other !== ready.face &&
          other.family.toLowerCase() === ready.family.toLowerCase())) throw titleFailure(title, id, 'invalid');
  }
}

function selectTitleRunFont(ctx, title, run) {
  assertSelectedTitleCurrent(title);
  const ready = title.faces.find(({ id }) => id === run.fontId);
  if (!ready || !Number.isFinite(run.size) || run.size <= 0) throw titleFailure(title, run.fontId, 'invalid');
  ctx.font = `${ready.weight} ${run.size}px "${ready.family}"`;
  const prefix = ctx.font.split(/\d+(?:\.\d+)?px\s+/)[0].trim();
  const weightMatches = prefix === ready.weight ||
    (ready.weight === '400' && ['', 'normal'].includes(prefix)) ||
    (ready.weight === '700' && prefix === 'bold');
  if (extractPrimaryFamily(ctx.font) !== ready.family || parseFontSize(ctx.font) !== run.size || !weightMatches) {
    throw titleFailure(title, run.fontId, 'invalid');
  }
  return { font: ctx.font, face: ready.face };
}

function titleLayer(padding = 0) {
  const canvas = document.createElement('canvas');
  canvas.width = LAYOUT_CONFIG.title.maxWidth + 2 * padding;
  canvas.height = TITLE_LAYER_HEIGHT + 2 * padding;
  return canvas;
}

function measureSelectedTitle(ctx, title, model) {
  assertSelectedTitleCurrent(title);
  const { plan } = title;
  // The reference letter-spacing ratio is 1 + spacing/2 (Arial .93, OCG .985).
  // Shape each complete run in its actual face and apply the same horizontal ratio in paint.
  const tracking = plan.primary === 'font:arial_bold' ? 0.93 : plan.primary === 'font:ocg' ? 0.985 : 1;
  const baseline = LAYOUT_CONFIG.title.y - (plan.primary === 'font:arial_bold' && model.cardCategory === 'skill' ? 3 : 0);
  const runs = [];
  let advance = 0, left = 0, right = 0, ascent = 0, descent = 0;
  ctx.save();
  try {
    ctx.textAlign = 'left';
    ctx.textBaseline = 'alphabetic';
    if (title.assertMaterialCurrent) ctx.direction = 'ltr';
    for (const run of plan.runs) {
      const selected = selectTitleRunFont(ctx, title, run);
      const m = ctx.measureText(run.text);
      if (![m.width, m.actualBoundingBoxLeft, m.actualBoundingBoxRight, m.actualBoundingBoxAscent, m.actualBoundingBoxDescent].every(Number.isFinite) ||
          m.width < 0 || m.actualBoundingBoxLeft + m.actualBoundingBoxRight < 0 ||
          m.actualBoundingBoxAscent + m.actualBoundingBoxDescent < 0) {
        throw titleFailure(title, run.fontId, 'invalid');
      }
      runs.push({ ...run, ...selected, x: advance });
      left = Math.min(left, advance - m.actualBoundingBoxLeft * tracking);
      right = Math.max(right, advance + m.actualBoundingBoxRight * tracking);
      ascent = Math.max(ascent, m.actualBoundingBoxAscent);
      descent = Math.max(descent, m.actualBoundingBoxDescent);
      advance += m.width * tracking;
      assertSelectedTitleCurrent(title);
    }
  } finally {
    ctx.restore();
  }
  assertSelectedTitleCurrent(title);
  const recipe = plan.recipe;
  const outline = recipe.hasOutline ? (recipe.lineWidth ?? 0) / 2 + Math.max(Math.abs(recipe.lineOffsetX ?? 0), Math.abs(recipe.lineOffsetY ?? 0)) : 0;
  const shadow = recipe.hasShadow ? 2 * (recipe.shadowBlur ?? 0) + Math.max(Math.abs(recipe.shadowOffsetX ?? 0), Math.abs(recipe.shadowOffsetY ?? 0)) : 0;
  const padding = Math.ceil(outline + shadow + 2);
  const width = Math.max(1, right - left);
  const scale = Math.min(1, (LAYOUT_CONFIG.title.maxWidth - 2 * padding) / width);
  if (baseline - ascent - padding < 0 || baseline + descent + padding >= TITLE_LAYER_HEIGHT || scale <= 0) {
    throw titleFailure(title, plan.primary, 'invalid');
  }
  return { runs, tracking, scale, baseline, origin: padding - left * scale,
    box: { x: padding, y: baseline - ascent, width: Math.max(1, width * scale), height: Math.max(1, ascent + descent) } };
}

function paintTitleRuns(ctx, title, layout, stroke = null) {
  ctx.save();
  try {
    ctx.textAlign = 'left';
    ctx.textBaseline = 'alphabetic';
    if (title.assertMaterialCurrent) ctx.direction = 'ltr';
    ctx.translate(layout.origin + (stroke?.lineOffsetX ?? 0), layout.baseline + (stroke?.lineOffsetY ?? 0));
    ctx.scale(layout.scale, 1);
    if (stroke) {
      ctx.strokeStyle = stroke.lineColor;
      ctx.lineWidth = stroke.lineWidth;
      ctx.lineJoin = 'round';
    } else {
      ctx.fillStyle = '#ffffff';
    }
    for (const run of layout.runs) {
      ctx.save();
      try {
        ctx.translate(run.x, 0);
        ctx.scale(layout.tracking, 1);
        const selected = selectTitleRunFont(ctx, title, run);
        if (selected.face !== run.face || selected.font !== run.font) throw titleFailure(title, run.fontId, 'invalid');
        if (stroke) ctx.strokeText(run.text, 0, 0);
        else ctx.fillText(run.text, 0, 0);
        assertSelectedTitleCurrent(title);
      } finally {
        ctx.restore();
      }
    }
  } finally {
    ctx.restore();
  }
}

/** CPU form of the local reference's distance-height / inverted Sobel / bilateral light recipe.
 * Current embossGold/embossPlatinum both use 90° pitch/yaw, maxHeight 8 and intensity ±0.9.
 * The title layer is already clipped to glyph alpha. This does not change its geometry or alpha.
 */
export function embossTitlePixels(pixels, width, height) {
  const heightMap = new Uint8Array(width * height);
  const normals = new Uint8Array(width * height * 3);
  const result = new Uint8ClampedArray(pixels);
  const nearest = [];
  // Height intensity floor(255/8) = 31 saturates before distance 9. Searching beyond
  // that radius cannot change a height-map component. Alpha zero is the background.
  for (let dy = -9; dy <= 9; dy++) {
    for (let dx = -9; dx <= 9; dx++) {
      const distanceSquared = dx * dx + dy * dy;
      if (distanceSquared <= 81) nearest.push({ dx, dy, distanceSquared });
    }
  }
  nearest.sort((a,b) => a.distanceSquared - b.distanceSquared);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const index = y * width + x;
      if (!pixels[index * 4 + 3]) continue;
      let value = 255;
      for (const point of nearest) {
        const nx = x + point.dx, ny = y + point.dy;
        if (nx < 0 || ny < 0 || nx >= width || ny >= height || !pixels[(ny * width + nx) * 4 + 3]) {
          // The reference distance transform stores the distance in a byte before scaling.
          value = Math.min(255, 31 * Math.round(Math.sqrt(point.distanceSquared)));
          break;
        }
      }
      heightMap[index] = value;
    }
  }

  const sampleHeight = (x,y) => x >= 0 && y >= 0 && x < width && y < height ? heightMap[y * width + x] : 0;
  const dz = (1 + 2 ** 9) / 2.5;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const index = y * width + x;
      if (!pixels[index * 4 + 3]) continue;
      const tl = sampleHeight(x-1,y-1), l = sampleHeight(x-1,y), bl = sampleHeight(x-1,y+1);
      const tr = sampleHeight(x+1,y-1), r = sampleHeight(x+1,y), br = sampleHeight(x+1,y+1);
      const t = sampleHeight(x,y-1), b = sampleHeight(x,y+1);
      // Equivalent top-left raster orientation of reference inverted-height Sobel shader.
      const dx = tl + 2*l + bl - tr - 2*r - br;
      const dy = tl + 2*t + tr - bl - 2*b - br;
      const magnitude = Math.sqrt(dx*dx + dy*dy + dz*dz);
      normals[index*3] = Math.round(127.5 * (dx/magnitude + 1));
      normals[index*3+1] = Math.round(127.5 * (dy/magnitude + 1));
      normals[index*3+2] = Math.round(255 * dz/magnitude);
    }
  }

  // Reference bilateral diameter 9, sigmaSpace20 and sigmaColor70. Current light
  // direction is (+1,0,0), so weight all RGB normals but only the filtered X is needed.
  const spatial = [];
  for (let dy = -4; dy <= 4; dy++) {
    for (let dx = -4; dx <= 4; dx++) {
      spatial.push({ dx, dy, exponent: -(dx*dx + dy*dy)/(2*20*20) });
    }
  }
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const index = y*width+x, pixel = index*4, center = index*3;
      if (!pixels[pixel+3]) continue;
      let weighted = 0, total = 0;
      for (const point of spatial) {
        const nx = x+point.dx, ny = y+point.dy;
        if (nx < 0 || ny < 0 || nx >= width || ny >= height) continue;
        const neighbor = (ny*width+nx)*3;
        const dr = normals[center]-normals[neighbor];
        const dg = normals[center+1]-normals[neighbor+1];
        const db = normals[center+2]-normals[neighbor+2];
        const weight = Math.exp(point.exponent-(dr*dr+dg*dg+db*db)/(2*70*70));
        weighted += weight * normals[neighbor];
        total += weight;
      }
      const filteredX = Math.round(weighted/total);
      const intensity = Math.max(-0.9, Math.min(0.9, 0.9*(filteredX/127.5-1)));
      for (let channel=0; channel<3; channel++) result[pixel+channel] = Math.round(pixels[pixel+channel]+255*intensity);
    }
  }
  return result;
}

function paintNameOutline(ctx, glyphCtx, fillCtx, outlineCtx, xOffset) {
  const { width, height } = glyphCtx.canvas;
  const glyph = glyphCtx.getImageData(0, 0, width, height).data;
  const fill = glyphCtx === fillCtx ? glyph : fillCtx.getImageData(0, 0, width, height).data;
  const radius = NAME_OUTLINE_RADIUS;
  const outline = outlineCtx.createImageData(width + 2 * radius, height + 2 * radius);
  let luminance = 0;
  let coverage = 0;
  // Grow the final-size glyph alpha by two pixels, including inside counters.
  // The styled fill supplies one contrast color for the whole name.
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const index = (y * width + x) * 4;
      const alpha = glyph[index + 3];
      if (!alpha) continue;
      luminance += (299 * fill[index] + 587 * fill[index + 1] + 114 * fill[index + 2]) * alpha;
      coverage += alpha;
      for (let dy = -radius; dy <= radius; dy++) {
        for (let dx = -radius; dx <= radius; dx++) {
          if (dx * dx + dy * dy > radius ** 2) continue;
          const at = ((y + radius + dy) * outline.width + x + radius + dx) * 4 + 3;
          outline.data[at] = Math.max(outline.data[at], alpha);
        }
      }
    }
  }
  const color = luminance < 128000 * coverage ? 255 : 0;
  for (let index = 0; index < outline.data.length; index += 4) {
    outline.data[index] = outline.data[index + 1] = outline.data[index + 2] = color;
  }
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      outline.data[((y + radius) * outline.width + x + radius) * 4 + 3] -= glyph[(y * width + x) * 4 + 3];
    }
  }
  outlineCtx.putImageData(outline, 0, 0);
  if (outlineCtx.isContextLost?.()) throw new OrdinaryTextUnavailable('name', 'context-lost');
  ctx.drawImage(outlineCtx.canvas, xOffset - radius, -radius);
}

function paintOutlinedOrdinaryName(ctx, paint) {
  const fill = inkCanvas(CARD_WIDTH, TITLE_LAYER_HEIGHT).getContext('2d');
  const radius = NAME_OUTLINE_RADIUS;
  const outline = inkCanvas(CARD_WIDTH + 2 * radius, TITLE_LAYER_HEIGHT + 2 * radius).getContext('2d');
  if (!fill || !outline) throw new OrdinaryTextUnavailable('name', 'unmeasurable');
  paint(fill);
  if (fill.isContextLost?.()) throw new OrdinaryTextUnavailable('name', 'context-lost');
  ctx.drawImage(fill.canvas, 0, 0);
  paintNameOutline(ctx, fill, fill, outline, 0);
}

function paintSelectedTitle(ctx, title, patternImage, autoColor, makeLayer = titleLayer, frameOpacity = 1) {
  assertSelectedTitleCurrent(title);
  const { plan } = title;
  if (!plan.runs.length) return;
  const recipe = plan.recipe;
  const mask = makeLayer();
  const maskCtx = mask.getContext('2d');
  if (!maskCtx) throw new OrdinaryTextUnavailable('name', 'unmeasurable');
  const layout = title.layout;
  paintTitleRuns(maskCtx, title, layout);
  const { box } = layout;
  const fill = makeLayer();
  const fillCtx = fill.getContext('2d');
  if (!fillCtx) throw new OrdinaryTextUnavailable('name', 'unmeasurable');
  if (plan.patternId) {
    if (!patternImage) throw titleFailure(title, plan.patternId, 'missing');
    // Reference pattern is laid over the actual frame/title background, then clipped to glyph alpha.
    fillCtx.drawImage(ctx.canvas, LAYOUT_CONFIG.title.x, 0, fill.width, fill.height, 0, 0, fill.width, fill.height);
    if (frameOpacity < 1) {
      // Back the sampled title layer with the art matte before pattern blending.
      // An opaque backdrop keeps its pixels, and the glyph mask clips the matte.
      fillCtx.globalCompositeOperation = 'destination-over';
      fillCtx.fillStyle = '#121212';
      fillCtx.fillRect(0, 0, fill.width, fill.height);
    }
    fillCtx.globalCompositeOperation = plan.patternBlendMode;
    fillCtx.drawImage(patternImage, box.x, box.y, box.width, box.height);
  } else {
    if (recipe.hasGradient) {
      // All named reference gradients are 180° (bottom to top).
      const gradient = fillCtx.createLinearGradient(0, box.y + box.height, 0, box.y);
      for (const stop of recipe.gradientColor.split(',')) {
        const [offset, color] = stop.split('|');
        gradient.addColorStop(Number(offset), color);
      }
      fillCtx.fillStyle = gradient;
    } else fillCtx.fillStyle = recipe.fillStyle ?? autoColor;
    fillCtx.fillRect(0, 0, fill.width, fill.height);
  }
  if (title.assertMaterialCurrent || (frameOpacity < 1 && plan.patternId)) {
    // A patterned title over a protected frame must retain its glyph alpha
    // in the preview as well as in checked output. Source-atop can
    // otherwise erase the name where the actual backdrop is transparent.
    assertSelectedTitleCurrent(title);
    const glyph = maskCtx.getImageData(0, 0, mask.width, mask.height).data;
    const needsInk = plan.runs.some((run) => !ordinarySpace(run.text));
    const hasInk = glyph.some((value, index) => index % 4 === 3 && value !== 0);
    if (needsInk && !hasInk) throw new OrdinaryTextUnavailable('name', 'unmeasurable');
    if (hasInk) {
      const coverage = fillCtx.getImageData(0, 0, fill.width, fill.height).data;
      for (let index = 3; index < glyph.length; index += 4) {
        if (glyph[index] && coverage[index] !== 255) {
          throw new OrdinaryTextUnavailable('name', 'protected-background-unavailable');
        }
      }
    }
    assertSelectedTitleCurrent(title);
  }
  fillCtx.globalCompositeOperation = 'destination-in';
  fillCtx.drawImage(mask, 0, 0);
  assertSelectedTitleCurrent(title);
  if (recipe.hasEmboss) {
    const pixels = fillCtx.getImageData(0, 0, fill.width, fill.height);
    pixels.data.set(embossTitlePixels(pixels.data, fill.width, fill.height));
    fillCtx.putImageData(pixels, 0, 0);
  }
  const painted = makeLayer();
  const paintedCtx = painted.getContext('2d');
  if (!paintedCtx) throw new OrdinaryTextUnavailable('name', 'unmeasurable');
  if (recipe.hasOutline) paintTitleRuns(paintedCtx, title, layout, recipe);
  paintedCtx.drawImage(fill, 0, 0);
  assertSelectedTitleCurrent(title);
  ctx.save();
  try {
    if (recipe.hasShadow) {
      ctx.shadowColor = recipe.shadowColor;
      ctx.shadowBlur = recipe.shadowBlur;
      ctx.shadowOffsetX = recipe.shadowOffsetX;
      ctx.shadowOffsetY = recipe.shadowOffsetY;
    }
    ctx.drawImage(painted, LAYOUT_CONFIG.title.x, 0);
    assertSelectedTitleCurrent(title);
  } finally {
    ctx.restore();
  }
  if (plan.nameOutline) {
    const outlineCtx = makeLayer(NAME_OUTLINE_RADIUS).getContext('2d');
    if (!outlineCtx) throw new OrdinaryTextUnavailable('name', 'unmeasurable');
    paintNameOutline(ctx, maskCtx, fillCtx, outlineCtx, LAYOUT_CONFIG.title.x);
    assertSelectedTitleCurrent(title);
  }
}

function renderTextLayer(ctx, model, selectedTitle, namePatternImage, plan, frameOpacity, protectedInk, effectOutline, outlines) {
  const style = getModelFrameStyle(model);
  const compositionTitle = model.cardCategory === 'monster'
    ? COMPOSITION_TITLE_COLORS[model.frameStyle] : undefined;
  const titleColor = style.title;

  // 1. Card Title (selected C08 title or original native Small Caps).
  if (selectedTitle) {
    paintSelectedTitle(ctx, selectedTitle, namePatternImage, titleColor, titleLayer,
      titleBackdropOpacity(plan, frameOpacity));
  } else {
    const cfg = LAYOUT_CONFIG.title;
    const paintName = (target) => {
      target.save();
      try {
        target.fillStyle = titleColor;
        fillSmallCaps(target, model.name, cfg.x, cfg.y, cfg.maxWidth, cfg.fontSize, cfg.smallCapsRatio,
          cfg.fontFamily, cfg.stretchX, 'left', '', cfg.nativeSmallCaps && isFontLoaded('YGOTitle'));
      } finally {
        target.restore();
      }
    };
    if (model.nameOutline === true) paintOutlinedOrdinaryName(ctx, paintName);
    else paintName(ctx);
  }
  renderPendulumLayer(ctx, model, outlines.pendScale, effectOutline);

  // 2. Monster Type Line (native Small Caps Bold) + Effect/Lore Box (Justified + Auto-Scaling).
  // An empty type line leaves its row to the text box.
  {
    const cfg = LAYOUT_CONFIG.effectBox;
    const box = fittedTextBoxes(model).find((b) => b.key === 'desc');

    const boxTop = model.isPendulum ? LAYOUT_CONFIG.pendulum.effectBoxY : cfg.y;
    paintTextOutline(ctx, effectOutline, [cfg.x - 3, boxTop - 12, cfg.x + cfg.width + 3, box.y + box.maxHeight + 6], (ctx) => {
      ctx.save();
      ctx.fillStyle = '#111111';

      if (printsTypeLine(model)) {
        const baselineY = boxTop + Math.round(cfg.typeLineFontSize * 0.78);
        fillSmallCaps(
          ctx,
          model.typeLine,
          cfg.x,
          baselineY,
          cfg.width,
          cfg.typeLineFontSize,
          cfg.typeLineSmallCapsRatio,
          cfg.typeLineFontFamily,
          cfg.typeLineStretchX,
          'left',
          cfg.typeLineFontWeight,
          cfg.typeLineNativeSmallCaps && isFontLoaded('YGOSmallCapsBold')
        );
      }

      drawFittedText(ctx, box);
      ctx.restore();
    });
  }

  // 3. ATK / DEF (Monsters only)
  if (model.cardCategory === 'monster') {
    const cfg = LAYOUT_CONFIG.stats;
    ctx.save();
    try {
      const weightPrefix = cfg.fontWeight ? `${cfg.fontWeight} ` : '';
      ctx.font = `${weightPrefix}${cfg.fontSize}px ${cfg.fontFamily}`;
      ctx.fillStyle = '#111111';
      ctx.textBaseline = 'alphabetic';

      // The styled monster/Pendulum panel is shared by the semantic types, including statless
      // Legendary. Its stat ink is a separate pass so the disabled stats leave a clean panel.
      // The styled Link surface already carries its own ATK and LINK- labels and separator.
      if (compositionTitle && model.frameType !== 'link' && model.frameType !== 'legendary') {
        ctx.textAlign = 'right';
        paintTextOutline(ctx, protectedInk, [61, 1073, 755, 1078], (ink) => ink.fillRect(65, 1075, 684, 2));
        for (const [field, label, x] of [
          ['atk', 'ATK/', cfg.atkValueX - 4], ['def', 'DEF/', cfg.defValueX - 4],
        ]) {
          paintTextOutline(ctx, outlines[field], [x - 90, cfg.y - cfg.fontSize - 8, x + 4, cfg.y + 12],
            (ink) => ink.fillText(label, x, cfg.y));
        }
      }
      ctx.textAlign = 'left';
      // Leave the adjacent DEF/ or LINK- label its own ink space on the styled panel.
      for (const [field, x, width] of [
        ['atk', cfg.atkValueX, model.frameType === 'link' ? 84 : 75],
        ['def', cfg.defValueX, 68],
      ]) {
        if (model[field] === null) continue;
        const text = String(model[field]);
        paintTextOutline(ctx, outlines[field],
          [x - 4, cfg.y - cfg.fontSize - 8, compositionTitle ? x + width + 4 : CARD_WIDTH, cfg.y + 12],
          (ink) => {
            if (compositionTitle) ink.fillText(text, x, cfg.y, width);
            else ink.fillText(text, x, cfg.y);
          });
      }
    } finally {
      ctx.restore();
    }
  }

  // 4. Bottom row from the left: the passcode (Skill cards have none), then on Pendulum frames the
  // edition. Each is narrowed to its width.
  const passcode = LAYOUT_CONFIG.passcode;
  const setCode = LAYOUT_CONFIG.setCode;
  const edition = LAYOUT_CONFIG.edition;
  const isLink = model.frameType === 'link';
  let rowX = passcode.x;
  ctx.save();
  ctx.textAlign = 'left';
  ctx.textBaseline = 'alphabetic';
  if (model.cardCategory !== 'skill' && model.passcode) {
    ctx.font = `${passcode.fontSize}px ${passcode.fontFamily}`;
    ctx.fillStyle = style.passcode;
    const maxWidth = model.isPendulum ? passcode.pendulumMaxWidth : passcode.maxWidth;
    rowX += paintTextOutline(ctx, outlines.passcode,
      [rowX, passcode.y - 30, rowX + maxWidth, passcode.y + 8],
      (ink) => fillTextWithAccents(ink, model.passcode, rowX, passcode.y, maxWidth)) + passcode.gap;
  }
  if (model.isPendulum && model.edition) {
    ctx.fillStyle = style.passcode;
    rowX += paintTextOutline(ctx, outlines.edition,
      [rowX, passcode.y - 35, rowX + edition.pendulumMaxWidth, passcode.y + 8],
      (ink) => drawEdition(ink, model.edition, rowX, passcode.y, edition.pendulumMaxWidth, model.editionIsCustom)) +
      passcode.gap;
  }

  // 5. Set code, right-aligned between the artwork and the text box (Pendulum frames: in the text
  // box, on the ATK line), and the edition under the left edge of the artwork
  if (model.setCode) {
    ctx.font = `${setCode.fontSize}px ${setCode.fontFamily}`;
    ctx.fillStyle = style.setCode;
    if (model.isPendulum) {
      const { pendulumX: x, pendulumY: y, maxWidth } = setCode;
      paintTextOutline(ctx, outlines.setCode, [x, y - 30, x + maxWidth, y + 8],
        (ink) => fillTextWithAccents(ink, model.setCode, x, y, maxWidth));
    } else {
      ctx.textAlign = 'right';
      const x = isLink ? setCode.linkRightX : setCode.rightX;
      const width = isLink ? setCode.linkMaxWidth : setCode.maxWidth;
      paintTextOutline(ctx, outlines.setCode, [x - width, setCode.y - 30, x, setCode.y + 8],
        (ink) => fillTextWithAccents(ink, model.setCode, x, setCode.y, width));
    }
  }
  if (!model.isPendulum && model.edition) {
    ctx.fillStyle = style.setCode;
    const x = isLink ? edition.linkX : edition.x;
    const width = isLink ? edition.linkMaxWidth : edition.maxWidth;
    paintTextOutline(ctx, outlines.edition, [x, setCode.y - 35, x + width, setCode.y + 8],
      (ink) => drawEdition(ink, model.edition, x, setCode.y, width, model.editionIsCustom));
  }
  ctx.restore();
  return rowX;
}

/**
 * Layer 5: Customizable Proxy Watermark. The bottom one is narrowed to start no further left than
 * minX. A card's own watermark text replaces the global one, and an empty one hides it.
 */
function renderWatermarkLayer(ctx, model, watermark, minX, outline) {
  const text = model.watermarkText ?? watermark?.text;
  if (!watermark || watermark.mode === 'none' || !text) return;
  const cfg = LAYOUT_CONFIG.watermark;
  const isDarkFrame = getModelFrameStyle(model).passcode !== '#111111';

  if (watermark.mode === 'bottom') {
    const maxWidth = Math.min(cfg.bottomMaxWidth, cfg.bottomRightX - minX);
    const x = cfg.bottomRightX, y = cfg.bottomY;
    paintTextOutline(ctx, outline, [x - maxWidth, y - 27, x, y + 8], (ink) => {
      ink.save();
      ink.font = `${cfg.bottomFontSize}px ${cfg.bottomFontFamily}`;
      ink.fillStyle = isDarkFrame ? 'rgba(255,255,255,0.88)' : 'rgba(20,20,20,0.88)';
      ink.textAlign = 'right';
      ink.textBaseline = 'alphabetic';
      fillTextWithAccents(ink, text, x, y, maxWidth);
      ink.restore();
    });
  } else if (watermark.mode === 'diagonal') {
    const { diagonalCenterX: x, diagonalCenterY: y, diagonalAngleDeg: angle } = cfg;
    const rect = outline ? rotatedInkBounds([x - 344, y - 30, x + 344, y + 30], x, y, angle) : null;
    paintTextOutline(ctx, outline, rect, (ink) => {
      ink.save();
      ink.translate(x, y);
      ink.rotate((cfg.diagonalAngleDeg * Math.PI) / 180);
      ink.font = `${cfg.diagonalFontSize}px ${cfg.diagonalFontFamily}`;
      ink.textAlign = 'center';
      ink.textBaseline = 'middle';
      ink.fillStyle = 'rgba(255, 255, 255, 0.48)';
      fillTextWithAccents(ink, text, 0, 0, 680);
      ink.restore();
    });
  }
}

/**
 * Draws the subtle transparent logo watermark centered inside the effect box behind the text.
 */
function renderEffectBoxLogoLayer(ctx, logoImg, watermark) {
  if (!logoImg || !watermark?.effectLogo) return;
  const cfg = LAYOUT_CONFIG.effectBoxWatermark;
  ctx.save();
  ctx.globalAlpha = cfg.alpha;
  ctx.drawImage(
    logoImg,
    cfg.centerX - cfg.size / 2,
    cfg.centerY - cfg.size / 2,
    cfg.size,
    cfg.size
  );
  ctx.restore();
}

// A later renderer draw on the same canvas retires the earlier draw's receipt.
// The host also checks its own tile, source and paint generation at acceptance.
const artworkPaints = new WeakMap();

/**
 * Loads everything a CardRenderModel's drawing needs, without touching any canvas. The sources are
 * exactly those of its C05 draw plan (compositionSources in js/model.js), each resolved once
 * through the C04 resolver (resolveSource in js/assets.js): a hidden marker, zero stars or a None
 * attribute asks for nothing, and no other image stands in for one that is missing.
 * @param {object} model CardRenderModel
 * @param {{ text: string, mode: 'none' | 'bottom' | 'diagonal', effectLogo?: boolean }} watermark
 * @param {'standard' | 'lossless'} [assetMode] the requested quality of the frame, Link, border,
 *   attribute and icon images ('standard' when left out). Text layout does not depend on it.
 * @param {{ policy?: 'requested' | 'view' | 'all-standard' | 'mixed', approved?: Set<string> | null,
 *   artworkModel?: object, ordinaryView?: object | null, convertedArtworkAdmission?: object | null }}
 *   [options] how each source is drawn (C04): 'requested' (default) uses the mode asked for only
 *   artworkModel is the retained generated, pre-edit model for accepting selected artwork.
 *   convertedArtworkAdmission is the live catalog host's single current selected-art admission.
 * @returns {Promise<((canvas: HTMLCanvasElement) => object) & { results: object[] }>} draws the card
 *   on a canvas in one go, so the canvas never shows a card half drawn; `results` holds the C04
 *   result of every source (requested and drawn quality, failures). A completed draw returns
 *   the actual artwork branch and, when verified, an independent original or converted receipt.
 *   Rejects with AssetSourceError
 *   (LosslessAssetError for a lossless master) carrying those results when a source the card needs
 *   has no usable variant, so an incomplete card is never drawn.
 */
export async function prepareCard(
  model,
  watermark = { text: '', mode: 'none', effectLogo: false },
  assetMode,
  options = {}
) {
  return prepareCardPaint(model, watermark, assetMode, options);
}

function drawArtworkBackgroundFrame(ctx, plan, image, makeCanvas = inkCanvas) {
  if (!plan.backgroundFrame) return;
  const { frame, body: pendulumBody, border, opacity = 1, showNameBox, pendulumSize = null } = plan.backgroundFrame;
  if (opacity === 0) return;
  const layer = opacity === 1 ? null : makeCanvas(CARD_WIDTH, CARD_HEIGHT);
  const target = layer ? layer.getContext('2d') : ctx;
  const trim = artworkTrimSourceId(border);
  const atlas = image(frame);
  const backgroundType = frame.slice('frame:background/'.length);
  const body = finishFrameSurface(pendulumBody ? image(pendulumBody) : atlas, trim ? image(trim) : null, pendulumSize, {
    backgroundBody: true,
    backgroundTop: pendulumSize === null ? null : pendulumBody ? 210 : 212,
    repairLip: !FRAME_STYLE_KEYS.includes(backgroundType),
  });
  target.drawImage(body, ...OVERFRAME_RECT, ...OVERFRAME_RECT);
  if (showNameBox) paintNameBox(target, atlas);
  renderBorderLayer(target, image(border), 1);
  if (layer) {
    ctx.save();
    try {
      ctx.globalAlpha = opacity;
      ctx.drawImage(layer, 0, 0);
    } finally {
      ctx.restore();
    }
  }
}

function drawArtworkBackdrop(ctx, destination, color) {
  ctx.fillStyle = color ?? '#121212';
  ctx.fillRect(...(color === undefined ? destination : OVERFRAME_RECT));
}

async function prepareCardPaint(
  model,
  watermark,
  assetMode,
  { policy = 'requested', approved = null, artworkModel = model,
    ordinaryView = null, convertedArtworkAdmission = null, recoveredCatalogView = null },
  retained = null
) {
  if (ordinaryView && (policy !== 'view' || ordinaryView.model !== model)) {
    throw new TypeError('Mismatched draft ordinary view');
  }
  const mode = normalizeAssetMode(assetMode);
  const art = model.art ?? null;
  if (art !== null && (!['normal', 'overframe'].includes(art.mode) ||
      !isModeValues(art.values) || typeof art.identity !== 'boolean')) {
    throw new ArtworkUnavailableError('placement');
  }
  const frameOpacity = art === null ? 1 : framePlanningOpacity(art.values);
  const plan = compositionDrawPlan(model, watermark);
  const entries = compositionSourceEntries(model, watermark);
  const styledStats = model.cardCategory === 'monster' && (model.frameStyle ?? 'auto') !== 'auto' &&
    model.frameType !== 'link';
  if (frameOpacity !== 1 && (needsProtectedInk(plan)
    ? entries.some(({ assetId }) => !assetSources.isKnownSource(assetId))
    : !(plan.border && (styledStats || ['spell', 'trap'].includes(model.cardCategory))))) {
    throw new OrdinaryTextUnavailable('art', 'protected-frame-unavailable');
  }
  const ids = entries.map((e) => e.assetId);
  const titlePlan = selectedTitlePlan(model);
  const { id: modelId, artIndex, artworkUrl, artworkFallbackUrl } = model;
  const foreground = art?.foreground ?? null;
  const background = art?.background ?? null;
  const capturedForeground = foreground?.attachmentId != null ? foreground : null;
  const localImageRef = (ref) => typeof ref?.url === 'string' && /^(blob:|data:)/.test(ref.url) &&
    Number.isInteger(ref.w) && ref.w > 0 && Number.isInteger(ref.h) && ref.h > 0;
  if (capturedForeground && !localImageRef(capturedForeground)) throw new ArtworkUnavailableError('foreground');
  if (background !== null && (background.attachmentId == null || !localImageRef(background))) {
    throw new ArtworkUnavailableError('background');
  }
  // An uncaptured live base keeps its existing selected artwork acquisition.
  // An explicit retained local picture must never fall back to that address.
  if (foreground !== null && !capturedForeground && foreground.url !== artworkUrl &&
      foreground.url !== artworkFallbackUrl) throw new ArtworkUnavailableError('foreground');
  const identityArt = art === null || (art.mode === 'normal' && background === null &&
    art.values.backgroundColor === undefined && art.values.backgroundFrame === undefined && frameOpacity === 1 &&
    art.values.foreground.zoom === 1 && art.values.foreground.dx === 0 &&
    art.values.foreground.dy === 0 && art.values.foreground.opacity === 1);
  if (art !== null && art.identity !== identityArt) throw new ArtworkUnavailableError('placement');
  if (!identityArt && policy !== 'view') {
    throw new OrdinaryTextUnavailable('art', 'checked-material-unavailable');
  }
  const artSnapshot = art === null ? null : JSON.stringify(art);
  const selection = catalogArtworkSelectionOf(artworkModel);
  const artworkMatches = (candidate) => candidate && Object.is(candidate.id, modelId) &&
    Object.is(candidate.artIndex, artIndex) && candidate.artworkUrl === artworkUrl &&
    candidate.artworkFallbackUrl === artworkFallbackUrl;
  const selectionMatches = () => selection && catalogArtworkSelectionOf(artworkModel) === selection &&
    artworkMatches(artworkModel) && selection.artIndex === artIndex &&
    selection.artworkUrl === artworkUrl && selection.address === artworkFallbackUrl;
  const admission = convertedArtworkAdmission;
  if (admission !== null && (policy !== 'view' || ordinaryView !== null || capturedForeground !== null ||
      !Object.isFrozen(admission) || !admission.canvas || admission.selection !== selection ||
      typeof admission.isCurrent !== 'function' || typeof admission.signal?.aborted !== 'boolean' ||
      !selectionMatches())) {
    throw new ArtworkUnavailableError('foreground');
  }
  const admissionCurrent = () => admission === null || (!admission.signal.aborted &&
    admission.selection === selection && selectionMatches() && admission.isCurrent() === true);
  const recoveredViewCurrent = () => recoveredCatalogView === null ||
    (selectionMatches() && recoveredCatalogView.isCurrent() &&
      assetSources.isRecoveredCatalogViewCurrent(recoveredCatalogView.artwork, artworkUrl, artworkFallbackUrl));
  if (recoveredCatalogView !== null &&
      (policy !== 'view' || ordinaryView !== null || admission !== null || retained !== null ||
        art !== null || !recoveredViewCurrent())) throw new ArtworkUnavailableError('foreground');
  const loadForeground = () => {
    if (recoveredCatalogView !== null) {
      if (!recoveredViewCurrent()) throw new ArtworkUnavailableError('foreground');
      return recoveredCatalogView.artwork;
    }
    if (capturedForeground) return loadArtworkSource(capturedForeground.url, '');
    if (admission === null) return loadArtworkSource(artworkUrl, artworkFallbackUrl);
    if (!admissionCurrent()) throw new ArtworkUnavailableError('foreground');
    return loadArtworkSource(artworkUrl, artworkFallbackUrl, { convertedArtworkAdmission: admission });
  };
  const assertRetainedCurrent = () => {
    if (retained === null) return;
    retained.assertCurrent();
    if (retained.selection !== selection || !selectionMatches() ||
        (model.art ?? null) !== art || (art !== null && JSON.stringify(art) !== artSnapshot) ||
        capturedForeground !== null || background !== null) {
      throw new ArtworkUnavailableError('foreground');
    }
  };
  assertRetainedCurrent();
  await ensureFontsLoaded();
  assertRetainedCurrent();
  const selectedTitle = await prepareSelectedTitle(titlePlan, mode);
  assertRetainedCurrent();
  if (selectedTitle) selectedTitle.layout = measureSelectedTitle(titleLayer().getContext('2d'), selectedTitle, model);
  // Keep the leased foreground out of the URL-loading branch.
  const [loadedArtwork, resolved, backgroundArtwork] = await Promise.all([
    retained === null ? loadForeground() : null,
    Promise.all(ids.map((assetId) => resolveSource(assetId, mode, policy, approved))),
    background === null ? null : loadArtworkSource(background.url, ''),
  ]);
  assertRetainedCurrent();
  const localCurrent = (loaded, ref) => ref === null || (loaded?.branch === 'local' &&
    loaded.requestAddress === ref.url && loaded.image?.complete === true &&
    loaded.image.currentSrc === ref.url && loaded.image.naturalWidth === ref.w &&
    loaded.image.naturalHeight === ref.h);
  if (!localCurrent(loadedArtwork, capturedForeground)) throw new ArtworkUnavailableError('foreground');
  if (!localCurrent(backgroundArtwork, background)) throw new ArtworkUnavailableError('background');
  // Material/face successes may be reported only for the still-current selected preflight.
  // The image resolver remains responsible for image results and errors.
  assertSelectedTitleCurrent(selectedTitle);
  const results = [
    ...resolved.map((r, i) => ({ ...r.result, role: entries[i].role })),
    ...(selectedTitle?.sharedResults ?? []),
  ];
  for (const result of ordinaryView?.sourceResults ?? []) {
    if (!results.some(({ assetId }) => assetId === result.assetId)) results.push(result);
  }
  const failure = sourcesError(results);
  if (failure) throw failure;
  const artwork = retained === null ? loadedArtwork : await retained.prepareArtwork();
  assertRetainedCurrent();
  const images = new Map(ids.map((assetId, i) => [assetId, resolved[i].image]));
  const original = artwork.branch === 'direct-original' ? artwork.original : null;
  const converted = artwork.branch === 'converted-catalog' ? artwork.converted : null;
  const convertedCurrent = () => {
    if (admission === null || !converted || !Object.isFrozen(converted) ||
        converted.admission !== admission || converted.provenance !== 'catalog-converted-jpeg' ||
        artwork.original !== null ||
        artwork.requestAddress !== artworkUrl || artwork.selectedAddress !== artworkFallbackUrl ||
        converted.responseAddress !== artworkUrl || converted.selectedAddress !== artworkFallbackUrl ||
        converted.mime !== 'image/jpeg' || typeof converted.id !== 'string' ||
        !/^sha256:[0-9a-f]{64}$/.test(converted.id) ||
        !Number.isSafeInteger(converted.byteLength) || converted.byteLength <= 0 ||
        !Number.isInteger(converted.widthPx) || converted.widthPx <= 0 ||
        !Number.isInteger(converted.heightPx) || converted.heightPx <= 0 ||
        typeof converted.blobUrl !== 'string' || !converted.blobUrl.startsWith('blob:') ||
        typeof converted.isCurrent !== 'function' || typeof converted.copyBytes !== 'function') return false;
    const { image } = artwork;
    return image && converted.image === image && image.complete === true &&
      image.src === converted.blobUrl && image.currentSrc === converted.blobUrl && image.srcset === '' &&
      image.naturalWidth === converted.widthPx && image.naturalHeight === converted.heightPx &&
      image.width === converted.widthPx && image.height === converted.heightPx && converted.isCurrent() === true;
  };
  if ((artwork.branch === 'converted-catalog' || artwork.converted != null) &&
      (!admissionCurrent() || !convertedCurrent())) {
    throw new ArtworkUnavailableError('foreground');
  }
  const artworkCurrent = () => artworkMatches(model) && (model.art ?? null) === art &&
    (art === null || JSON.stringify(art) === artSnapshot) &&
    localCurrent(artwork, capturedForeground) && localCurrent(backgroundArtwork, background) &&
    admissionCurrent() && recoveredViewCurrent() && (converted === null || convertedCurrent()) &&
    (artwork.branch !== 'direct-original' || (
      Boolean(artwork.image && original) && artwork.requestAddress === artworkFallbackUrl &&
      artwork.selectedAddress === artworkFallbackUrl && original.selectedAddress === artworkFallbackUrl &&
      original.isCurrent() === true
    ));

  const assertTypographyCurrent = (textView) => {
    assertSelectedTitleCurrent(selectedTitle);
    textView?.assertCurrent();
  };
  const drawCard = (canvas, textView) => {
    assertTypographyCurrent(textView);
    if (!artworkCurrent() || (admission !== null && canvas !== admission.canvas) ||
        (recoveredCatalogView !== null && canvas !== recoveredCatalogView.canvas)) {
      throw new Error('Artwork source changed before paint');
    }
    const paint = {};
    artworkPaints.set(canvas, paint);
    // Paint selected titles and retained artwork offscreen so a stale
    // selected source cannot publish a partially accepted card.
    const target = retained === null && (selectedTitle || textView || original || converted || !identityArt)
      ? document.createElement('canvas') : canvas;
    if (retained === null) {
      target.width = CARD_WIDTH;
      target.height = CARD_HEIGHT;
    }
    const ctx = target.getContext('2d');
    let publishedContext = null;
    const isCurrent = () => {
      assertRetainedCurrent();
      return artworkPaints.get(canvas) === paint && artworkCurrent() &&
        (converted === null || (!ctx.isContextLost?.() && !publishedContext?.isContextLost?.()));
    };
    ctx.clearRect(0, 0, CARD_WIDTH, CARD_HEIGHT);

    // C05 draw order: art, frame, border, Link markers and rating, attribute and stars or header,
    // then the effect-box logo, Pendulum box, text and watermark
    if (!isCurrent()) throw new Error('Artwork source changed before artwork layer');
    let drewConvertedForeground = false;
    if (identityArt) {
      if (retained !== null) {
        const [, , width, height] = artRect(model);
        if (!(width > 0 && height > 0)) throw new ArtworkUnavailableError('foreground');
      }
      renderArtworkLayer(ctx, artwork.image, model);
      drewConvertedForeground = converted !== null;
    } else {
      const dest = art.mode === 'overframe' ? OVERFRAME_RECT : artRect(model);
      const anchor = anchorFor(model, art.mode);
      if (retained !== null && (art.values.foreground.opacity <= 0 ||
          visiblePart(dest, artwork.image.naturalWidth, artwork.image.naturalHeight,
            art.values.foreground, anchor) === null)) {
        throw new ArtworkUnavailableError('foreground');
      }
      drawArtworkBackdrop(ctx, dest, art.values.backgroundColor);
      if (backgroundArtwork) drawLayer(ctx, backgroundArtwork.image, dest, art.values.background, anchor);
      drawArtworkBackgroundFrame(ctx, plan, (id) => images.get(id));
      if (artwork.image) {
        const layer = art.values.foreground;
        const visible = converted !== null && layer.opacity > 0 &&
          visiblePart(dest, converted.widthPx, converted.heightPx, layer, anchor) !== null;
        drawLayer(ctx, artwork.image, dest, layer, anchor);
        drewConvertedForeground = visible;
      }
    }
    if (!isCurrent()) throw new Error('Artwork source changed during artwork layer');
    const outlines = art?.values.textOutlines ?? {};
    renderFrameAndBorder(ctx, model, plan, (id) => images.get(id), frameOpacity, outlines);
    renderLinkLayer(ctx, plan, images, outlines);
    renderIconsLayer(ctx, model, plan, images, textView, outlines);
    renderEffectBoxLogoLayer(ctx, plan.logo ? images.get(plan.logo) : null, watermark);
    if (textView) {
      if (styledStats && model.frameType !== 'legendary' && !needsProtectedInk(plan)) {
        ctx.fillStyle = '#111111';
        ctx.fillRect(65, 1075, 684, 2);
      }
      if (selectedTitle) {
        paintSelectedTitle(ctx, selectedTitle, images.get(selectedTitle.plan.patternId),
          getModelFrameStyle(model).title, titleLayer, titleBackdropOpacity(plan, frameOpacity));
      }
      textView.paintTo(ctx);
    } else {
      const protectedInk = needsProtectedInk(plan);
      const effectOutline = effectTextOutlineFor(art, protectedInk);
      const bottomRowFreeX = renderTextLayer(ctx, model, selectedTitle,
        selectedTitle ? images.get(selectedTitle.plan.patternId) : null, plan, frameOpacity, protectedInk, effectOutline, outlines);
      renderWatermarkLayer(ctx, model, watermark, bottomRowFreeX, outlines.watermarkText);
    }
    if (!isCurrent()) throw new Error('Artwork source changed during paint');
    // Only the retained owner can copy its scratch paint onto the visible target.
    if (retained !== null) return;
    const selectedArtwork = selectionMatches() ? selection : null;
    const sameOriginal = original && selectedArtwork &&
      artwork.requestAddress === selectedArtwork.address && artwork.selectedAddress === selectedArtwork.address &&
      original.selectedAddress === selectedArtwork.address;
    const bytes = sameOriginal ? original.copyBytes() : null;
    if (!isCurrent()) throw new Error('Artwork source changed during original copy');
    let retainedConverted = null;
    if (drewConvertedForeground) {
      const copy = converted.copyBytes();
      if (!(copy instanceof Uint8Array) || copy.byteLength !== converted.byteLength) {
        throw new ArtworkUnavailableError('foreground');
      }
      retainedConverted = copy;
      if (!isCurrent()) throw new Error('Artwork source changed during converted copy');
    }
    if (target !== canvas) {
      assertTypographyCurrent(textView);
      if (converted !== null) {
        publishedContext = canvas.getContext('2d');
        if (!publishedContext || !isCurrent()) throw new ArtworkUnavailableError('foreground');
      }
      canvas.width = CARD_WIDTH;
      canvas.height = CARD_HEIGHT;
      publishedContext ??= canvas.getContext('2d');
      if (converted !== null && !isCurrent()) {
        throw new ArtworkUnavailableError('foreground');
      }
      publishedContext.drawImage(target, 0, 0);
    }
    if (!isCurrent()) throw new Error('Artwork source changed during publication');
    const originalCurrent = () => isCurrent() && selectionMatches();
    const receipt = bytes instanceof Uint8Array && bytes.byteLength > 0 && bytes.byteLength === original.byteLength
      ? Object.freeze({
          selectedAddress: original.selectedAddress, responseAddress: original.responseAddress,
          id: original.id, mime: original.mime, byteLength: original.byteLength,
          widthPx: original.widthPx, heightPx: original.heightPx,
          isCurrent: originalCurrent,
          copyBytes: () => originalCurrent() ? new Uint8Array(bytes) : null,
        })
      : null;
    const convertedReceipt = retainedConverted === null ? null : Object.freeze({
      provenance: 'catalog-converted-jpeg',
      admission,
      selectedAddress: artwork.selectedAddress,
      requestAddress: artwork.requestAddress,
      responseAddress: converted.responseAddress,
      id: converted.id,
      mime: converted.mime,
      byteLength: converted.byteLength,
      widthPx: converted.widthPx,
      heightPx: converted.heightPx,
      isCurrent,
      copyBytes: () => isCurrent() ? new Uint8Array(retainedConverted) : null,
    });
    // Only this completed invocation can attest its actual artwork. A
    // caller must retain an independent copy at acceptance, while this paint
    // and its host-owned source generation still match.
    return Object.freeze({
      model, artworkModel, canvas, modelId, artIndex, artworkUrl, artworkFallbackUrl,
      selection: selectedArtwork, branch: artwork.branch, requestAddress: artwork.requestAddress,
      selectedAddress: artwork.selectedAddress, originalFailure: artwork.originalFailure,
      original: receipt, isCurrent,
      ...(admission?.viewOnly &&
        assetSources.isRecoveredCatalogViewCurrent(artwork, artworkUrl, artworkFallbackUrl) ? { recoveredArtwork: artwork } : {}),
      ...(convertedReceipt === null ? {} : { converted: convertedReceipt }),
    });
  };
  const draw = (canvas) => drawCard(canvas, ordinaryView);
  draw.results = results;
  draw.assertTypographyCurrent = () => assertTypographyCurrent(ordinaryView);
  // The selected acquisition has already resolved this view-only artwork.
  // Use its exact drawable and the ordinary text layer in the same paint.
  if (policy === 'view' && ordinaryView === null && usesEffectSyntax(model) &&
      (artwork.branch === 'missing' || artwork.branch === 'proxy')) {
    draw.paintSyntaxView = async (canvas, editionPlan, isCurrent) => {
      if (!isCurrent()) return null;
      const textView = await prepareOrdinaryView(model, watermark, mode, editionPlan, { requirePlan: true });
      try {
        return isCurrent() ? drawCard(canvas, textView) : null;
      } finally {
        textView.release();
      }
    };
  }
  if (retained !== null) draw.assertArtworkCurrent = assertRetainedCurrent;
  return draw;
}

/** Prepare one live picture redraw for the exact App-issued base read and target. */
export async function prepareRetainedCatalogCard(model, watermark, assetMode, {
  artworkModel, retainedArtwork, isTargetCurrent,
}) {
  if (!retainedArtwork || !Object.isFrozen(retainedArtwork) || !retainedArtwork.canvas ||
      typeof retainedArtwork.isCurrent !== 'function' || typeof retainedArtwork.signal?.aborted !== 'boolean' ||
      typeof isTargetCurrent !== 'function') {
    throw new ArtworkUnavailableError('foreground');
  }
  const { canvas, signal, selection, attachment, pictureOrigin,
    selectedAddress, requestAddress, responseAddress } = retainedArtwork;
  if (!attachment || !Object.isFrozen(attachment)) throw new ArtworkUnavailableError('foreground');
  const cleanups = new Set();
  const paint = {};
  let closed = false;
  let invalidated = false;
  let started = false;
  let hasPaintToken = false;
  let drawable = null;
  let draw = null;
  let targetContext = null;
  let stageContext = null;

  const assertCurrent = () => {
    if (signal.aborted) throw Object.assign(new Error('Retained artwork draw abandoned'), { name: 'AbortError' });
    if (closed || invalidated || !canvas.isConnected ||
        retainedArtwork.isCurrent() !== true ||
        isTargetCurrent(retainedArtwork, artworkModel, model, canvas) !== true ||
        targetContext?.isContextLost?.() || stageContext?.isContextLost?.() ||
        (hasPaintToken && (artworkPaints.get(canvas) !== paint ||
          canvas.width !== CARD_WIDTH || canvas.height !== CARD_HEIGHT))) {
      throw new ArtworkUnavailableError('foreground');
    }
    drawable?.assertCurrent();
    draw?.assertTypographyCurrent();
  };
  const assertPreparedCurrent = () => {
    if (draw) draw.assertArtworkCurrent();
    else assertCurrent();
  };
  const isCurrent = () => {
    try {
      assertPreparedCurrent();
      return true;
    } catch {
      return false;
    }
  };
  const release = () => {
    closed = true;
    drawable = draw = null;
    targetContext = stageContext = null;
    const failures = [];
    for (const cleanup of cleanups) {
      try {
        cleanup();
        cleanups.delete(cleanup);
      } catch (error) {
        failures.push(error);
      }
    }
    if (failures.length) throw new AggregateError(failures, 'Retained picture cleanup failed');
  };
  const ownRetry = (error) => {
    const retryCleanup = error?.retryCleanup;
    if (typeof retryCleanup !== 'function') return error;
    cleanups.add(() => retryCleanup.call(error));
    const descriptors = Object.getOwnPropertyDescriptors(error);
    delete descriptors.retryCleanup;
    const failure = Object.setPrototypeOf(new Error(), Object.getPrototypeOf(error));
    return Object.defineProperties(failure, descriptors);
  };
  const invalidate = () => { invalidated = true; };
  const watch = (target) => {
    const ctx = target.getContext('2d');
    if (!ctx || ctx.isContextLost?.()) throw new ArtworkUnavailableError('foreground');
    for (const event of ['contextlost', 'contextrestored']) {
      target.addEventListener(event, invalidate);
      cleanups.add(() => target.removeEventListener(event, invalidate));
    }
    return ctx;
  };

  try {
    assertCurrent();
    targetContext = watch(canvas);
    draw = await prepareCardPaint(model, watermark, assetMode, { policy: 'view', artworkModel }, {
      selection,
      assertCurrent,
      async prepareArtwork() {
        const handle = await assetSources.prepareRetainedCatalogBaseImage(retainedArtwork);
        if (typeof handle?.release === 'function') cleanups.add(() => handle.release());
        if (!handle || !Object.isFrozen(handle) || handle.retainedArtwork !== retainedArtwork ||
            handle.signal !== signal || handle.attachment !== attachment || !handle.image ||
            typeof handle.copyBytes !== 'function' || typeof handle.assertCurrent !== 'function' ||
            typeof handle.release !== 'function') {
          throw new ArtworkUnavailableError('foreground');
        }
        drawable = handle;
        assertCurrent();
        return { image: handle.image, branch: 'retained-catalog-base' };
      },
    });
    assertPreparedCurrent();
    return Object.freeze({
      results: draw.results,
      assertCurrent: assertPreparedCurrent,
      release,
      paintTo(actualCanvas) {
        if (started) throw new ArtworkUnavailableError('foreground');
        started = true;
        try {
          assertPreparedCurrent();
          if (actualCanvas !== canvas) throw new ArtworkUnavailableError('foreground');
          const stage = document.createElement('canvas');
          stage.width = CARD_WIDTH;
          stage.height = CARD_HEIGHT;
          cleanups.add(() => { stage.width = 0; });
          cleanups.add(() => { stage.height = 0; });
          stageContext = watch(stage);
          draw(stage);
          assertPreparedCurrent();

          // Reset the old context state before the full-frame copy.
          canvas.width = CARD_WIDTH;
          if (canvas.height !== CARD_HEIGHT) canvas.height = CARD_HEIGHT;
          assertPreparedCurrent();
          artworkPaints.set(canvas, paint);
          hasPaintToken = true;
          assertPreparedCurrent();
          targetContext.save();
          try {
            targetContext.setTransform(1, 0, 0, 1, 0, 0);
            targetContext.globalAlpha = 1;
            targetContext.globalCompositeOperation = 'copy';
            targetContext.shadowColor = 'transparent';
            targetContext.filter = 'none';
            targetContext.drawImage(stage, 0, 0);
          } finally {
            targetContext.restore();
          }
          assertPreparedCurrent();
          const retainedCatalogBase = Object.freeze({
            retainedArtwork, pictureOrigin, attachment, selectedAddress, requestAddress, responseAddress,
            isCurrent,
            copyBytes() {
              if (!isCurrent()) return null;
              const bytes = drawable.copyBytes();
              return bytes instanceof Uint8Array && bytes.byteLength === attachment.byteLength && isCurrent()
                ? bytes : null;
            },
          });
          return Object.freeze({
            model, artworkModel, canvas, selection, branch: 'retained-catalog-base',
            original: null, converted: null, retainedCatalogBase, isCurrent,
          });
        } catch (error) {
          invalidate();
          // App already owns the prepared handle, including any pending cleanup.
          throw ownRetry(error);
        }
      },
    });
  } catch (error) {
    const primary = ownRetry(error);
    try {
      release();
    } catch (cleanup) {
      const failure = new AggregateError([primary, cleanup], 'Retained picture preparation and cleanup failed');
      failure.retryCleanup = release;
      throw failure;
    }
    throw primary;
  }
}

let measureCtx = null;

/**
 * The layout a card's choice to print a box without its last lines was made for (see
 * fitApproval): the box's text, geometry, fonts and Shrink choice, hashed (FNV-1a). Any change to
 * them makes it a new layout, which asks again.
 */
function fitSignature(box) {
  const { key: boxKey, text, width, maxHeight, fontFamily, maxSize, minSize, shrink } = box;
  const key = JSON.stringify([boxKey, text ?? '', width, maxHeight, fontFamily, maxSize, minSize, shrink,
    ...(box.syntax ? [true] : [])]);
  let hash = 0x811c9dc5;
  for (let i = 0; i < key.length; i++) {
    hash ^= key.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash.toString(16).padStart(8, '0');
}

/**
 * The layout of each box of a card whose text is fitted by size (see fittedTextBoxes), by its
 * signature (see fitSignature), without measuring it.
 * @param {object} model CardRenderModel
 * @returns {{ key: 'desc' | 'pendDesc', signature: string }[]}
 */
export function textFitLayouts(model) {
  validateCompositionModel(model);
  return fittedTextBoxes(model).map((box) => ({
    key: box.key, signature: fitSignature({ ...box, syntax: model[`${box.key}Syntax`] === true }),
  }));
}

/**
 * A card's choice to print a box without the lines it loses, as kept in its <box>Accepted (which
 * lists one for each layout and measure it was made for, space-separated): the box's layout (see
 * fitSignature) and what it loses there, as measured by the fonts that print it: its lines, the
 * lines left off and the characters on them, spaces aside (omitted). With the text, these say
 * which text is left off; the choice stands for no other.
 */
export function fitApproval(signature, { lines, lost, omitted }) {
  return `${signature}/${lines}/${lost}/${omitted}`;
}

// The layout a choice made by fitApproval was made for
export function fitApprovalLayout(approval) {
  return approval.split('/')[0];
}

// The choices a card holds to print a box ('desc' or 'pendDesc') without its last lines
export function fitApprovals(model, boxKey) {
  return String(model?.[`${boxKey}Accepted`] ?? '').split(' ').filter(Boolean);
}

// The characters, spaces aside, on the lines of a layout that do not print: lines from `shown`
// up to the last one with text (as omitted in measure_card_text in server/renderer.py)
function omittedCharacters(lines, shown, count) {
  let omitted = 0;
  for (const line of lines.slice(shown, count)) {
    for (const ch of line.text) if (!/\s/u.test(ch)) omitted++;
  }
  return omitted;
}

/**
 * How the text of each box fitted by size (see fittedTextBoxes) prints on a card, measured with
 * the card fonts exactly as the card is drawn: the size it prints at and whether with tighter lines
 * (tight, see layoutFittedBox), the lines it wraps to (up to the last one with text), how many of
 * those are left off and the characters on them (omitted), how many lines the box holds at its
 * largest size and at its smallest, and the card's choices for it: shrink, and accepted when it
 * is to print without the lines it loses, these very lines of this very layout (approval, see
 * fitApproval: copies of a card with another errata choice have their own). The browser's fonts
 * measure close to, not exactly as, the server's (see measure_card_text in server/renderer.py).
 * @param {object} model CardRenderModel
 * @returns {Promise<{ key: 'desc' | 'pendDesc', size: number, tight: boolean, maxSize: number,
 *   minSize: number, lines: number, lost: number, omitted: number, capacityFull: number,
 *   capacityMin: number, shrink: boolean, signature: string, approval: string,
 *   accepted: boolean }[]>}
 */
export const usesEffectSyntax = (model) => model?.descSyntax === true ||
  (Boolean(model?.isPendulum) && model.pendDescSyntax === true);

export async function measureCardText(model, { watermark, editionPlan } = {}) {
  const syntax = usesEffectSyntax(model);
  if (editionPlan || syntax) {
    const view = await prepareOrdinaryView(model, watermark, undefined, editionPlan, {
      requirePlan: syntax, measureOnly: true,
    });
    if (view) {
      try {
        view.assertCurrent();
        return view.fit;
      } finally {
        view.release();
      }
    }
  }
  validateCompositionModel(model);
  const titlePlan = selectedTitlePlan(model);
  await ensureFontsLoaded();
  const selectedTitle = await prepareSelectedTitle(titlePlan);
  if (selectedTitle?.plan.patternId) {
    const { result } = await resolveSource(selectedTitle.plan.patternId, 'standard');
    const error = sourcesError([{ ...result, role: 'name-pattern' }]);
    if (error) throw error;
  }
  assertSelectedTitleCurrent(selectedTitle);
  // Not the glyph probe's context: probing a glyph changes that one's font mid-measure
  measureCtx ||= document.createElement('canvas').getContext('2d');
  const ctx = measureCtx;
  if (selectedTitle) measureSelectedTitle(ctx, selectedTitle, model);
  return fittedTextBoxes(model).map((box) => {
    const { y, maxHeight, maxSize, minSize, lineHeightRatio } = box;
    const layout = layoutFittedBox(ctx, box);
    const lines = linesWithText(layout.lines);
    // Above the smallest size the whole text must fit the box; at the smallest, lines print while
    // they end at most 4 px below it (as layoutFittedText)
    let capacityFull = 0;
    while ((capacityFull + 1) * maxSize * lineHeightRatio <= maxHeight) capacityFull++;
    let capacityMin = 0;
    while (!(y + capacityMin * (minSize * lineHeightRatio) + minSize > y + maxHeight + 4)) capacityMin++;
    const signature = fitSignature(box);
    const lost = Math.max(0, lines - layout.shown);
    const omitted = omittedCharacters(layout.lines, layout.shown, lines);
    const approval = fitApproval(signature, { lines, lost, omitted });
    return {
      key: box.key,
      size: layout.size,
      tight: layout.tight,
      maxSize,
      minSize,
      lines,
      lost,
      omitted,
      capacityFull,
      capacityMin,
      shrink: box.shrink,
      signature,
      approval,
      accepted: fitApprovals(model, box.key).includes(approval),
    };
  });
}

/**
 * Renders a complete CardRenderModel onto the given HTMLCanvasElement. The canvas keeps what it
 * shows until the new card is drawn, in one go.
 * @param {HTMLCanvasElement} canvas
 * @param {object} model CardRenderModel
 * @param {{ text: string, mode: 'none' | 'bottom' | 'diagonal', effectLogo?: boolean }} watermark
 * @param {'standard' | 'lossless'} [assetMode] see prepareCard
 * @param {{ policy?: string, approved?: Set<string> | null }} [options] see prepareCard
 * @returns {Promise<object[]>} the C04 result of every source drawn (see prepareCard)
 */
export async function renderCard(
  canvas,
  model,
  watermark = { text: '', mode: 'none', effectLogo: false },
  assetMode,
  options = {}
) {
  const draw = await prepareCard(model, watermark, assetMode, options);
  draw(canvas);
  return draw.results;
}

// One ordinary text raster per live artwork opening. A draw takes exclusive
// ownership until its last await: closing, rebinding or starting another draw
// revokes its right to put the raster back. No artwork or paint receipt is reused.
const editorTextLayers = new WeakMap();

export function releaseEditorTextLayer(opening) {
  const slot = editorTextLayers.get(opening);
  editorTextLayers.delete(opening);
  slot?.layer?.release();
}

/** The editor previews overflow and per-box Shrink with the checked front's
 * ordinary role layout. Checked output independently requires a no-loss fit.
 */
export async function renderEditorCard(canvas, model, watermark, assetMode, editionPlan = null, opening = null) {
  const syntax = usesEffectSyntax(model);
  const slot = opening && { previous: editorTextLayers.get(opening)?.layer, layer: null };
  if (slot) editorTextLayers.set(opening, slot);
  let ordinaryView;
  try {
    ordinaryView = (editionPlan || syntax) &&
      await prepareOrdinaryView(model, watermark, assetMode, editionPlan, { requirePlan: syntax, slot });
  } finally {
    if (slot?.previous) {
      slot.previous.release();
      slot.previous = null;
    }
  }
  if (!ordinaryView) {
    const results = await renderCard(canvas, model, watermark, assetMode, { policy: 'view' });
    return { results, fit: await measureCardText(model), assertCurrent: null };
  }
  try {
    const draw = await prepareCard(ordinaryView.model, watermark, assetMode, { policy: 'view', ordinaryView });
    draw(canvas);
    if (slot && editorTextLayers.get(opening) === slot) slot.layer = ordinaryView;
    return { results: draw.results, fit: ordinaryView.fit, assertCurrent() {
      try {
        draw.assertTypographyCurrent();
      } catch (error) {
        throw ordinaryViewSourceError(error, assetMode);
      }
    } };
  } catch (error) {
    throw ordinaryViewSourceError(error, assetMode);
  } finally {
    if (slot?.layer !== ordinaryView) ordinaryView.release();
  }
}

function ordinaryViewSourceError(error, assetMode) {
  if (!(error instanceof AssetSourceError) || error.results || !error.assetId?.startsWith('font:')) return error;
  const result = { assetId: error.assetId, role: 'font', requested: normalizeAssetMode(assetMode),
    drawn: null, failures: error.failures };
  return new AssetSourceError(error.assetId, error.failures, { path: error.path, url: error.url,
    results: [result], cause: error });
}

async function prepareOrdinaryView(model, watermark, assetMode, editionPlan, {
  requirePlan = false, measureOnly = false, slot = null,
} = {}) {
  if (editionPlan == null || watermark == null) {
    throw new OrdinaryTextUnavailable('ordinary', 'missing-preview-plan');
  }
  // Apply the same implicit C08 defaults as the checked host. The resolved
  // edition is supplied from the actual draft/sidebar choices.
  const effective = { ...model, edition: model.edition ?? '', editionIsCustom: Boolean(model.editionIsCustom),
    watermarkText: model.watermarkText ?? watermark.text };
  const defaults = defaultTypography('');
  for (const key of Object.keys(defaults)) {
    if (key !== 'editGroupId' && key !== 'edition' && !NAME_STYLE_FIELDS.includes(key)) {
      effective[key] ??= defaults[key];
    }
  }
  if (effective.edition !== editionPlan.text || effective.editionIsCustom !== editionPlan.isCustom) {
    if (requirePlan) throw new OrdinaryTextUnavailable('edition', 'unavailable');
    return null;
  }
  let planned;
  try {
    planned = planCheckedOrdinaryFront(effective, watermark, editionPlan, ordinaryFacePolicy,
      effective.art?.values.frameOpacity ?? 1, effective.art?.values.frameRegionOpacity, effective.art?.values.backgroundFrame);
  } catch (error) {
    // A planning refusal has no supported checked paint to match. Keep the
    // existing view-only draft route so that the user can edit it.
    if (error instanceof OrdinaryTextUnavailable || error instanceof CompositionError) {
      if (!requirePlan) return null;
      if (error instanceof CompositionError) throw new OrdinaryTextUnavailable('ordinary', 'unavailable');
    }
    throw error;
  }
  const projection = planned.ordinary;
  const protectedInk = needsProtectedInk(planned.front.drawPlan);
  // Replan every draft. Compare the exact projected roles (including geometry),
  // checked faces, paint treatment and fit inputs. Placement, artwork and
  // selected title pixels remain the responsibility of this draft's prepareCard.
  const layouts = textFitLayouts(effective);
  const effectOutline = effectTextOutlineFor(effective.art, protectedInk);
  const textOutlines = effective.art?.values.textOutlines;
  const layerKey = slot && JSON.stringify([projection, getModelFrameStyle(effective), protectedInk,
    effectOutline, textOutlines, effective.nameOutline, layouts, assetMode, watermark,
    editionPlan, effective.art?.mode, effective.art?.values.frameOpacity,
    effective.art?.values.frameRegionOpacity, effective.art?.values.backgroundFrame]);
  if (slot?.previous && slot.previous.layerKey === layerKey) {
    const previous = slot.previous;
    try {
      previous.assertLayerCurrent();
      slot.previous = null;
      return { ...previous, model: effective };
    } catch {
      // A lost canvas or retired font must go through normal preparation again.
    }
  }
  if (slot?.previous) {
    slot.previous.release();
    slot.previous = null;
  }
  const layer = document.createElement('canvas');
  layer.width = measureOnly ? 1 : CARD_WIDTH;
  layer.height = measureOnly ? 1 : CARD_HEIGHT;
  let layerLost = false;
  const invalidateLayer = () => { layerLost = true; };
  layer.addEventListener('contextlost', invalidateLayer);
  layer.addEventListener('contextrestored', invalidateLayer);
  const release = () => {
    layer.removeEventListener('contextlost', invalidateLayer);
    layer.removeEventListener('contextrestored', invalidateLayer);
    layer.width = 0;
    layer.height = 0;
  };
  try {
    const ready = await prepareOrdinaryFaces(projection);
    const ctx = layer.getContext('2d');
    if (!ctx) throw new OrdinaryTextUnavailable('ordinary', 'unmeasurable');
    const assertLayerCurrent = () => {
      ready.assertCurrent();
      if (layerLost || ctx.isContextLost?.()) throw new OrdinaryTextUnavailable('ordinary', 'context-lost');
    };
    const faceError = (fontId, reason, cause) =>
      new AssetSourceError(fontId, [{ variant: VARIANT_SHARED, reason }], { cause });
    const { fits, headerIcon } = renderOrdinaryProjection(ctx, effective, projection,
      protectedInk, ready.faceFor, assertLayerCurrent, faceError,
      { allowPreviewOverflow: true, measureOnly, effectOutline, textOutlines });
    const fit = fits.map(({ fit }) => {
      const { signature } = layouts.find(({ key }) => key === fit.key);
      const approval = fitApproval(signature, fit);
      return { ...fit, signature, approval, approvable: false, accepted: false };
    });
    const sourceResults = projection.sourceEntries.map(({ assetId }) => ({ assetId, role: 'font',
      requested: normalizeAssetMode(assetMode), drawn: VARIANT_SHARED, failures: [] }));
    return { model: effective, headerIcon, fit, sourceResults, layerKey, assertLayerCurrent, assertCurrent: ready.assertCurrent, release,
      paintTo(target) {
        assertLayerCurrent();
        if (target.isContextLost?.()) throw new OrdinaryTextUnavailable('ordinary', 'target-context-lost');
        target.save();
        try {
          target.setTransform(1, 0, 0, 1, 0, 0);
          target.globalAlpha = 1;
          target.globalCompositeOperation = 'source-over';
          target.shadowColor = 'transparent';
          target.filter = 'none';
          target.drawImage(layer, 0, 0);
        } finally {
          target.restore();
        }
        if (target.isContextLost?.()) throw new OrdinaryTextUnavailable('ordinary', 'target-context-lost');
        assertLayerCurrent();
      } };
  } catch (error) {
    release();
    throw ordinaryViewSourceError(error, assetMode);
  }
}


// Private prospective checked ordinary metric bridge. Only an independently agreed P06
// selector/layout and a checked engine-bound measurement adapter may enter this path.
const ordinaryRecord = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const ordinaryExact = (value, keys) => ordinaryRecord(value) &&
  [Object.prototype, null].includes(Object.getPrototypeOf(value)) &&
  Reflect.ownKeys(value).length === keys.length && keys.every((key) => {
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    return descriptor?.enumerable === true && Object.hasOwn(descriptor, 'value');
  });
const ordinaryFinite = (value) => typeof value === 'number' && Number.isFinite(value);
const ordinarySpace = (text) => /^\p{White_Space}*$/u.test(text);

// Exact neutral lookup aliases from P04's independently reviewed selected-face
// register. The three title/fallback aliases use the existing title descriptor.
const ORDINARY_FACE_FAMILIES = Object.freeze({
  'font:effect': 'YGOSelectedOrdinaryEffect',
  'font:lore_italic': 'YGOSelectedOrdinaryLoreItalic',
  'font:type_bold': 'YGOSelectedOrdinaryTypeBold',
  'font:small_print': 'YGOSelectedOrdinarySmallPrint',
  'font:edition': 'YGOSelectedOrdinaryEdition',
  'font:edition_wide': 'YGOSelectedOrdinaryEditionWide',
  'font:pendulum_scale': 'YGOSelectedOrdinaryPendulumScale',
  'font:attribute': 'YGOSelectedOrdinaryAttribute',
});

function ordinaryFaceRegistration(assetId) {
  if (Object.hasOwn(ORDINARY_FACE_FAMILIES, assetId)) {
    return { family: ORDINARY_FACE_FAMILIES[assetId], weight: '400', style: 'normal' };
  }
  if (['font:title', 'font:ocg', 'font:link_rating'].includes(assetId)) {
    const { family, weight } = selectedTitleFace(assetId);
    return { family, weight, style: 'normal' };
  }
  throw new AssetSourceError(assetId, [{ variant: VARIANT_SHARED, reason: 'invalid' }]);
}

/** Prepare the exact shared faces in a frozen ordinary projection from
 * planCheckedOrdinaryFront. The caller authenticates the model, policy and
 * all-copy material/job binding before supplying this projection.
 */
export async function prepareOrdinaryFaces(projection) {
  if (!ordinaryExact(projection, ['roles', 'plan', 'sourceEntries']) ||
      !Object.isFrozen(projection) || !Array.isArray(projection.roles) || !Object.isFrozen(projection.roles) ||
      !Array.isArray(projection.plan?.faces) || !Object.isFrozen(projection.plan) ||
      !Array.isArray(projection.sourceEntries) || !Object.isFrozen(projection.sourceEntries) ||
      projection.sourceEntries.length !== projection.plan.faces.length) {
    throw new TypeError('Missing frozen checked ordinary face projection');
  }
  const seen = new Set();
  const pending = projection.sourceEntries.map((entry, index) => {
    const expected = projection.plan.faces[index];
    if (!ordinaryExact(entry, ['assetId', 'variants', 'identity', 'roleIndices']) ||
        !Object.isFrozen(entry) || !Object.isFrozen(entry.identity) ||
        !Array.isArray(entry.roleIndices) || !Object.isFrozen(entry.roleIndices) ||
        !ordinaryExact(entry.identity, ['fontId', 'version', 'path', 'sha256']) ||
        seen.has(entry.assetId) || entry.assetId !== entry.identity.fontId || entry.variants !== VARIANT_SHARED ||
        !Object.keys(entry.identity).every((key) => entry.identity[key] === expected?.[key])) {
      throw new TypeError('Mismatched checked ordinary face identity');
    }
    seen.add(entry.assetId);
    return { entry, generation: sourceGeneration(entry.assetId), ...ordinaryFaceRegistration(entry.assetId) };
  });
  const fontSet = globalThis.document?.fonts;
  // Wait for every owned load to settle before returning a failure. A shared
  // successful registration may serve other callers; Retry owns its retirement.
  const settled = await Promise.allSettled(pending.map(async ({ entry }) =>
    loadTypographyFont(entry.assetId, entry.identity)));
  const failure = settled.find((result) => result.status === 'rejected');
  if (failure) throw failure.reason;
  const faces = new Map(pending.map((ready, index) => [
    ready.entry.assetId, Object.freeze({ ...ready, face: settled[index].value }),
  ]));
  const assertCurrent = () => {
    for (const [assetId, ready] of faces) {
      if (sourceGeneration(assetId) !== ready.generation || globalThis.document?.fonts !== fontSet ||
          !fontSet?.has(ready.face) || ready.face.status !== 'loaded') {
        throw new AssetSourceError(assetId, [{ variant: VARIANT_SHARED, reason: 'load' }]);
      }
      if (!intrinsicFaceDescriptorsMatch(ready.face, ready.family, ready.weight, ready.style) ||
          [...fontSet].some((other) => other !== ready.face && other.family.toLowerCase() === ready.family.toLowerCase())) {
        throw new AssetSourceError(assetId, [{ variant: VARIANT_SHARED, reason: 'invalid' }]);
      }
    }
  };
  const faceFor = (fontId) => {
    assertCurrent();
    const ready = faces.get(fontId);
    if (!ready) throw new TypeError('Face outside checked ordinary projection');
    return ready;
  };
  const fontFor = (fontId, size) => {
    if (!ordinaryFinite(size) || size <= 0) throw new TypeError('Invalid ordinary font size');
    const ready = faceFor(fontId);
    // The intrinsic style addresses the decoded bytes using their exact P04
    // family/weight registration, with no CSS fallback list or synthetic style.
    return `${ready.weight} ${size}px "${ready.family}"`;
  };
  assertCurrent();
  // These handles establish readiness only. Retain this exact projection and
  // recheck all generations before measuring, painting and publishing.
  return Object.freeze({ projection, assertCurrent, faceFor, fontFor });
}

function ordinaryMeasuredSpan(clusters, size, metricFontIds, geometry, measureSelectedRuns) {
  if (!Array.isArray(clusters) || !clusters.length || !Number.isFinite(size) || size <= 0) {
    throw new TypeError('Invalid selected ordinary span');
  }
  const measured = measureSelectedRuns(clusters, size, metricFontIds);
  if (!ordinaryExact(measured, ['advance', 'left', 'right', 'baselineMetrics', 'paintRuns', 'positionableCuts']) ||
      ![measured.advance, measured.left, measured.right].every(ordinaryFinite) || measured.advance < 0 ||
      measured.left > measured.right || !Array.isArray(measured.paintRuns) || !measured.paintRuns.length ||
      !Array.isArray(measured.positionableCuts)) throw new TypeError('Unmeasurable selected ordinary span');
  let baselineOffset = 0;
  if (geometry.baselineRule === 'fixed') {
    if (metricFontIds.length || measured.baselineMetrics !== null) throw new TypeError('Unexpected baseline dependency');
  } else {
    const metric = measured.baselineMetrics;
    if (metricFontIds.length !== 1 || !ordinaryExact(metric, ['fontId', 'ascent', 'descent']) ||
        metric.fontId !== metricFontIds[0] || ![metric.ascent, metric.descent].every(ordinaryFinite) ||
        metric.ascent < 0 || metric.descent < 0) throw new TypeError('Unmeasurable baseline dependency');
    if (geometry.baselineRule === 'row-ascent') {
      if (metric.fontId !== geometry.baselineFontId) throw new TypeError('Mismatched row baseline');
      baselineOffset = metric.ascent;
    } else if (geometry.baselineRule === 'middle-primary') {
      baselineOffset = (metric.ascent - metric.descent) / 2;
    } else throw new TypeError('Unknown baseline rule');
  }

  // The measured engine-owned paint tokens cover the exact selected ranges, in logical
  // order, with same font/style and accepted paint text. Geometry may position a shaped
  // run differently; it may never request new glyph choices or widths at paint time.
  let index = 0;
  for (const run of measured.paintRuns) {
    if (!ordinaryExact(run, ['start', 'end', 'fontId', 'styleId', 'paintText', 'offsetX', 'advance', 'left', 'right', 'drawToken']) ||
        ![run.offsetX, run.advance, run.left, run.right].every(ordinaryFinite) || run.advance < 0 || run.left > run.right ||
        run.drawToken === null || run.drawToken === undefined || !Number.isSafeInteger(run.start) ||
        !Number.isSafeInteger(run.end) || run.start !== clusters[index]?.start) {
      throw new TypeError('Mismatched measured ordinary paint run');
    }
    const first = index;
    while (index < clusters.length && clusters[index].end <= run.end) {
      if (clusters[index].fontId !== run.fontId || clusters[index].styleId !== run.styleId) {
        throw new TypeError('Mismatched ordinary paint face or style');
      }
      index++;
    }
    if (index === first || clusters[index - 1].end !== run.end ||
        clusters.slice(first, index).map((c) => c.paintText).join('') !== run.paintText) {
      throw new TypeError('Mismatched ordinary paint span');
    }
  }
  if (index !== clusters.length) throw new TypeError('Incomplete ordinary paint coverage');
  const allowedCuts = new Set(clusters.slice(1).map((c) => c.start));
  let last = -1;
  for (const cut of measured.positionableCuts) {
    if (!Number.isSafeInteger(cut) || cut <= last || !allowedCuts.has(cut)) throw new TypeError('Invalid shaped positioning cut');
    last = cut;
  }
  const gaps = [];
  let inside = false;
  let start = null;
  for (const cluster of clusters) {
    if (ordinarySpace(cluster.text)) {
      if (inside && start === null) start = cluster.start;
    } else {
      if (start !== null) gaps.push({ start, end: cluster.start });
      inside = true;
      start = null;
    }
  }
  const extent = Math.max(measured.advance, measured.right) - Math.min(0, measured.left);
  if (!Number.isFinite(extent)) throw new TypeError('Unmeasurable ordinary extent');
  return { ...measured, extent, baselineOffset, gaps };
}

/** The caller authenticates exact owner/engine/plan/material generations before either
 * measurement or paint. The P06 callbacks are injected by the reviewed owner binding;
 * this private adapter never loads a face, chooses a fallback or reads a mutable cache.
 */
export function measureProjectedOrdinaryRole(projection, ordinal, layoutPlannedEffectBox, measureSelectedRuns) {
  if (!projection || !Array.isArray(projection.roles) || !Array.isArray(projection.plan?.roles) ||
      !Number.isSafeInteger(ordinal) || ordinal < 0 || ordinal >= projection.roles.length ||
      ordinal >= projection.plan.roles.length) throw new TypeError('Missing accepted ordinary role projection');
  const row = projection.roles[ordinal], rolePlan = projection.plan.roles[ordinal];
  if (!row || row.ordinal !== ordinal || !rolePlan || rolePlan.policyRevision !== projection.plan.policyRevision ||
      !row.geometry || typeof measureSelectedRuns !== 'function' ||
      !Array.isArray(rolePlan.clusters) || rolePlan.role !== row.input.role || rolePlan.text !== row.input.text ||
      rolePlan.syntax !== row.input.syntax || rolePlan.italic !== row.input.italic ||
      JSON.stringify(rolePlan.metricFontIds) !== JSON.stringify(row.input.metricFontIds)) {
    throw new TypeError('Mismatched measured ordinary role');
  }
  const geometry = row.geometry;
  const measure = (clusters, size, ids) => {
    if (JSON.stringify(ids) !== JSON.stringify(row.input.metricFontIds)) throw new TypeError('Changed ordinary metric plan');
    return ordinaryMeasuredSpan(clusters, size, ids, geometry, measureSelectedRuns);
  };
  if (geometry.kind !== 'effect') {
    const result = measure(rolePlan.clusters, geometry.size, rolePlan.metricFontIds);
    // For tracked header words, whole cluster positions are the only legal tracking cuts.
    // The shaper must provide repositionable glyph data without remeasuring isolated glyphs.
    const trackingCuts = geometry.kind === 'header' && geometry.partKind === 'word'
      ? rolePlan.clusters.slice(1).map((c) => c.start) : [];
    if (trackingCuts.some((cut) => !result.positionableCuts.includes(cut))) {
      throw new TypeError('Unmeasurable header tracking boundary');
    }
    return { row, rolePlan, measure: result, trackingCuts };
  }
  if (typeof layoutPlannedEffectBox !== 'function') throw new TypeError('Checked C08 layout unavailable');
  const box = { key: row.input.role, text: row.input.text, width: geometry.width, maxHeight: geometry.maxHeight,
    minSize: geometry.minSize, maxSize: geometry.maxSize, shrink: geometry.shrink, syntax: row.input.syntax, italic: row.input.italic };
  const layout = layoutPlannedEffectBox(box, rolePlan, measure);
  const paintRows = [];
  for (const measuredRow of layout.rows.slice(0, layout.fit.shown)) {
    if (!measuredRow.runs.length) continue; // Blank row retains its actual layout yOffset.
    const result = measuredRow.measure;
    const gaps = !measuredRow.grouped && !measuredRow.isLastInParagraph ? result.gaps : [];
    const extra = gaps.length ? Math.max(0, geometry.width - measuredRow.extent) / gaps.length : 0;
    if (extra > 0 && gaps.some((gap) => !result.positionableCuts.includes(gap.end))) {
      throw new TypeError('Unmeasurable ordinary justification boundary');
    }
    // Preserve the P06 chosen candidate, selected runs, row ratio and absolute row offset.
    paintRows.push({ row: measuredRow, x: geometry.x + measuredRow.xOffset,
      baselineY: geometry.y + measuredRow.yOffset + result.baselineOffset,
      scaleX: measuredRow.ratio, gapShifts: extra ? gaps.map((gap) => ({ cut: gap.end, extra })) : [] });
  }
  return { row, rolePlan, layout, paintRows };
}


/** Place the actual measured role sequence. These are paint positions, not a second font
 * measurement. The prepared renderer uses the exact returned draw tokens; protected frame,
 * image and checked art passes are separate. Half-pixel geometry is retained until rasterization.
 */
export function placeMeasuredOrdinaryRoles(projection, measuredRoles) {
  if (!projection || !Array.isArray(projection.roles) || !Array.isArray(projection.plan?.roles)) {
    throw new TypeError('Missing accepted ordinary role projection');
  }
  const roles = projection.roles, rolePlans = projection.plan.roles;
  if (!Array.isArray(measuredRoles) || roles.length !== measuredRoles.length || roles.length !== rolePlans.length ||
      measuredRoles.some((result, i) => result.row !== roles[i] || result.rolePlan !== rolePlans[i] || result.row.ordinal !== i)) {
    throw new TypeError('Incomplete measured ordinary role list');
  }
  const placements = [];
  let headerIcon = null;
  let bottomRowX = 44;
  const leftInk = (result) => Math.min(0, result.measure.left);
  const limitedScale = (extent, width, stretch = 1) => {
    if (width === null) return stretch;
    if (!ordinaryFinite(width) || width <= 0) throw new TypeError('No space for an active ordinary role');
    return extent > 0 ? Math.min(stretch, width / extent) : stretch;
  };
  const place = (result, x, baselineY, scaleX, gapShifts = []) => {
    placements.push({ result, x, baselineY, scaleX, gapShifts });
  };
  let at = 0;
  while (at < measuredRoles.length) {
    const result = measuredRoles[at];
    const g = result.row.geometry;
    if (g.kind === 'effect') {
      placements.push({ result, paintRows: result.paintRows });
      at++;
      continue;
    }
    if (g.kind === 'header') {
      const group = [];
      while (at < measuredRoles.length && measuredRoles[at].row.geometry.kind === 'header') group.push(measuredRoles[at++]);
      const open = group[0], close = group.at(-1), words = group.slice(1, -1);
      if (open.row.geometry.partKind !== 'open' || close.row.geometry.partKind !== 'close' ||
          words.some((word) => word.row.geometry.partKind !== 'word')) throw new TypeError('Incomplete header role group');
      const wordWidth = (word) => word.measure.extent + word.trackingCuts.length * g.tracking;
      const wordsWidth = words.reduce((sum, word) => sum + wordWidth(word), 0) +
        (g.wordGap + g.tracking) * Math.max(0, words.length - 1);
      const hasIcon = g.iconId !== null;
      const tail = hasIcon ? g.iconGap + g.iconSize + g.closingGap : g.bracketGap;
      const fixedWidth = open.measure.extent + g.bracketGap + tail + close.measure.extent;
      const room = g.rightX - g.leftX - fixedWidth;
      if (room < 0 || (wordsWidth > 0 && room <= 0)) throw new TypeError('No space for checked header');
      const scale = wordsWidth > 0 ? Math.min(1, room / wordsWidth) : 1;
      let x = g.rightX - fixedWidth - wordsWidth * scale;
      place(open, x - leftInk(open), g.y, 1);
      x += open.measure.extent + g.bracketGap;
      words.forEach((word, i) => {
        if (i) x += (g.wordGap + g.tracking) * scale;
        place(word, x - leftInk(word) * scale, g.y, scale,
          word.trackingCuts.map((cut) => ({ cut, extra: g.tracking })));
        x += wordWidth(word) * scale;
      });
      if (hasIcon) {
        x += g.iconGap;
        headerIcon = { assetId: g.iconId, x, y: g.iconY, width: g.iconSize, height: g.iconSize };
        x += g.iconSize + g.closingGap;
      } else x += g.bracketGap;
      place(close, x - leftInk(close), g.y, 1);
      continue;
    }
    if (g.kind === 'edition') {
      const group = [];
      while (at < measuredRoles.length && measuredRoles[at].row.geometry.kind === 'edition') group.push(measuredRoles[at++]);
      // One combined ink/advance width, one stretch and clamp; raised parts keep their rise.
      let advance = 0, left = 0, right = 0;
      const offsets = group.map((part) => {
        const offset = advance;
        left = Math.min(left, offset + part.measure.left);
        right = Math.max(right, offset + part.measure.right);
        advance += part.measure.advance;
        return offset;
      });
      const extent = Math.max(advance, right) - left;
      const scale = limitedScale(extent, g.maxWidth, g.stretch);
      const anchorX = g.bottomFlow ? bottomRowX : g.x;
      group.forEach((part, i) => place(part, anchorX + (offsets[i] - left) * scale,
        g.y - part.row.geometry.rise, scale));
      if (g.bottomFlow) bottomRowX += extent * scale + 24;
      continue;
    }
    if (g.kind !== 'literal') throw new TypeError('Unknown ordinary role geometry');
    const width = g.limitFromBottomRow ? Math.min(g.maxWidth, g.x - bottomRowX) : g.maxWidth;
    const scale = limitedScale(result.measure.extent, width);
    const occupied = result.measure.extent * scale;
    const start = g.anchor === 'right-baseline' ? g.x - occupied
      : g.anchor === 'center-baseline' || g.anchor === 'center-middle' ? g.x - occupied / 2 : g.x;
    place(result, start - leftInk(result) * scale, g.y + result.measure.baselineOffset, scale);
    if (g.bottomFlow) bottomRowX = g.x + occupied + g.gapAfter;
    at++;
  }
  return { placements, headerIcon, bottomRowX };
}

let checkedTypographyFaceAttempt = 0;

const checkedSourceResult = (assetId, drawn = VARIANT_SHARED) =>
  Object.freeze({ assetId, drawn, failures: Object.freeze([]) });

async function copyRetainedTypographyBytes(material, entry, assertCurrent, sourceError) {
  assertCurrent();
  const retained = material.copyBytes(entry);
  if (!(retained instanceof Uint8Array) || !retained.byteLength) throw sourceError(entry.id, 'invalid');
  const bytes = new Uint8Array(retained);
  let digest;
  try {
    digest = await crypto.subtle.digest('SHA-256', bytes);
  } catch (error) {
    throw sourceError(entry.id, 'invalid', error);
  }
  assertCurrent();
  if (Array.from(new Uint8Array(digest), (value) => value.toString(16).padStart(2, '0')).join('') !== entry.sha256) {
    throw sourceError(entry.id, 'invalid');
  }
  return bytes;
}

/** One exact private registration from a genuine operation's retained bytes. */
async function registerRetainedTypographyFace(material, identity, registration, fontSet, attempt, faces, assertCurrent, faceError) {
  const assetId = identity.fontId;
  const matching = material.entries.filter((item) => item?.kind === 'font' && item.id === assetId);
  const accepted = matching[0];
  if (matching.length !== 1 || !Object.isFrozen(accepted) ||
      !ordinaryExact(accepted, ['kind', 'id', 'version', 'path', 'sha256']) ||
      accepted.version !== identity.version || accepted.path !== identity.path || accepted.sha256 !== identity.sha256) {
    throw faceError(assetId, 'invalid');
  }
  const bytes = await copyRetainedTypographyBytes(material, accepted, assertCurrent, faceError);
  assertCurrent();
  // The installed-asset cache and other jobs have different lifetimes.
  const family = registration.family + 'Checked' + attempt;
  let face;
  let timer;
  try {
    if ([...fontSet].some((other) => other.family.toLowerCase() === family.toLowerCase())) throw faceError(assetId, 'invalid');
    face = new FontFace(family, bytes, { weight: registration.weight, style: registration.style });
    if (!intrinsicFaceDescriptorsMatch(face, family, registration.weight, registration.style)) {
      throw faceError(assetId, 'invalid');
    }
    await Promise.race([
      face.load(),
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(faceError(assetId, 'timeout')), ASSET_FETCH_TIMEOUT_MS);
      }),
    ]);
  } catch (error) {
    if (error instanceof AssetSourceError) throw error;
    throw faceError(assetId, 'decode', error);
  } finally {
    clearTimeout(timer);
  }
  assertCurrent();
  if (!intrinsicFaceDescriptorsMatch(face, family, registration.weight, registration.style)) {
    throw faceError(assetId, 'invalid');
  }
  faces.set(assetId, { ...registration, family, face });
  try {
    fontSet.add(face);
  } catch (error) {
    throw faceError(assetId, 'load', error);
  }
  assertCurrent();
}

/**
 * The selected title contribution of an exact checked Open/click front. The
 * material owner retains the verified provider, font and pattern bytes. The
 * output owner authenticates its private target and checked frame background
 * through paintTo's currentness predicate, including the texture sample.
 */
export async function prepareCheckedSelectedTitle(front, material, assetMode, frameOpacity = 1) {
  if (!ordinaryRecord(front) || !ordinaryRecord(front.model) || !Object.isFrozen(front) ||
      !Object.isFrozen(front.model) || !Object.isFrozen(material) || !ordinaryRecord(front.front) ||
      !Object.isFrozen(front.front) || !Array.isArray(material?.fronts) || !Object.isFrozen(material.fronts) ||
      !material.fronts.includes(front) || !Array.isArray(material.entries) || !Object.isFrozen(material.entries) ||
      typeof material.assertCurrent !== 'function' || typeof material.copyBytes !== 'function' ||
      typeof front.tileId !== 'string' || !front.tileId || typeof front.editGroupId !== 'string' || !front.editGroupId ||
      !Array.isArray(front.copyIds) || !Object.isFrozen(front.copyIds) || !front.copyIds.length ||
      front.copyIds.some((id) => typeof id !== 'string' || !id) || new Set(front.copyIds).size !== front.copyIds.length) {
    throw new OrdinaryTextUnavailable('name', 'invalid-owner-material');
  }
  material.assertCurrent();
  const plan = front.front.titlePlan;
  const drawPlan = front.front.drawPlan;
  if (JSON.stringify(plan) !== JSON.stringify(selectedTitlePlan(front.model)) ||
      JSON.stringify(front.front.providerRequirement) !== JSON.stringify(selectedTitleProviderRequirement(plan))) {
    throw new OrdinaryTextUnavailable('name', 'invalid-owner-material');
  }
  if (!plan) return null;
  if (!Object.isFrozen(plan) || !Object.isFrozen(plan.recipe) || !Object.isFrozen(plan.fontIds) ||
      !Object.isFrozen(plan.runs) || plan.runs.some((run) => !Object.isFrozen(run)) ||
      (plan.recipeProvider && !Object.isFrozen(plan.recipeProvider)) ||
      !Array.isArray(front.front.imageEntries) || !Object.isFrozen(front.front.imageEntries) ||
      front.front.imageEntries.some((entry) => !Object.isFrozen(entry))) {
    throw new OrdinaryTextUnavailable('name', 'invalid-owner-material');
  }
  const fontSet = globalThis.document?.fonts;
  if (!fontSet) throw new OrdinaryTextUnavailable('name', 'unmeasurable');
  const attempt = ++checkedTypographyFaceAttempt;
  const faces = new Map();
  const rasters = new Map();
  const verified = new Set();
  let sourceResults = Object.freeze([]);
  let pattern = null;
  let patternIdentity = null;
  let activeTarget = null;
  let released = false;
  let invalidated = false;
  const invalidate = () => { invalidated = true; };
  const title = { plan, requested: normalizeAssetMode(assetMode), sharedSources: selectedTitleSharedSourceEntries(plan),
    generations: new Map(), fontSet, faces: null, assertMaterialCurrent: assertCurrent };
  const sourceError = (id, reason, cause) =>
    titleSourceError(title, new AssetSourceError(id, [{ variant: VARIANT_SHARED, reason }], { cause }));

  function assertCurrent() {
    if (released || document.fonts !== fontSet) throw new OrdinaryTextUnavailable('name', 'changed-owner-material');
    material.assertCurrent();
    if ([...rasters.values()].some(({ ctx }) => ctx?.isContextLost?.()) || activeTarget?.ctx.isContextLost?.()) {
      invalidate();
    }
    if (invalidated) throw new OrdinaryTextUnavailable('name', 'context-lost');
    if (activeTarget && activeTarget.isCurrent(front, material, activeTarget.canvas) !== true) {
      throw new OrdinaryTextUnavailable('name', 'changed-owner-material');
    }
    for (const [id, ready] of faces) {
      if (ready.face.status !== 'loaded' || !fontSet.has(ready.face)) throw sourceError(id, 'load');
      if (!intrinsicFaceDescriptorsMatch(ready.face, ready.family, ready.weight, ready.style) ||
          [...fontSet].some((other) => other !== ready.face && other.family.toLowerCase() === ready.family.toLowerCase())) {
        throw sourceError(id, 'invalid');
      }
    }
    if (pattern && (!pattern.complete || pattern.src !== patternIdentity.src ||
        pattern.naturalWidth !== patternIdentity.width || pattern.naturalHeight !== patternIdentity.height)) {
      throw sourceError(plan.patternId, 'invalid');
    }
  }
  const makeLayer = (padding = 0) => {
    assertCurrent();
    const canvas = titleLayer(padding);
    const record = { ctx: null };
    rasters.set(canvas, record);
    canvas.addEventListener('contextlost', invalidate);
    canvas.addEventListener('contextrestored', invalidate);
    record.ctx = canvas.getContext('2d');
    if (!record.ctx) throw new OrdinaryTextUnavailable('name', 'unmeasurable');
    assertCurrent();
    return canvas;
  };
  const retireRasters = () => {
    const failures = [];
    for (const canvas of rasters.keys()) {
      try {
        canvas.removeEventListener('contextlost', invalidate);
        canvas.removeEventListener('contextrestored', invalidate);
        canvas.width = 0;
        canvas.height = 0;
        rasters.delete(canvas);
      } catch (error) {
        failures.push(error);
      }
    }
    if (failures.length) throw new AggregateError(failures, 'Checked title raster cleanup failed');
  };
  const retireTargetWatch = () => {
    const target = activeTarget;
    if (!target) return;
    const failures = [];
    for (const event of target.events) {
      try {
        target.canvas.removeEventListener(event, invalidate);
        target.events.delete(event);
      } catch (error) {
        failures.push(error);
      }
    }
    if (!target.events.size) activeTarget = null;
    if (failures.length) throw new AggregateError(failures, 'Checked title target watch cleanup failed');
  };
  const release = () => {
    released = true;
    sourceResults = Object.freeze([]);
    const failures = [];
    try { retireTargetWatch(); } catch (error) { failures.push(error); }
    try { retireRasters(); } catch (error) { failures.push(error); }
    if (pattern) {
      try {
        pattern.removeAttribute('src');
        pattern = null;
        patternIdentity = null;
      } catch (error) {
        failures.push(error);
      }
    }
    for (const [id, { face }] of faces) {
      try {
        fontSet.delete(face);
        if (fontSet.has(face)) throw sourceError(id, 'load');
        faces.delete(id);
      } catch (error) {
        failures.push(error);
      }
    }
    if (failures.length) throw new AggregateError(failures, 'Checked title material cleanup failed');
  };
  const exactEntry = (kind, id) => {
    const found = material.entries.filter((item) => item?.kind === kind && item.id === id);
    const entry = found[0];
    if (found.length !== 1 || !Object.isFrozen(entry) ||
        !ordinaryExact(entry, ['kind', 'id', 'version', 'path', 'sha256']) ||
        typeof entry.version !== 'string' || !entry.version ||
        typeof entry.sha256 !== 'string' || !/^[0-9a-f]{64}$/.test(entry.sha256)) {
      throw sourceError(id, 'invalid');
    }
    return entry;
  };
  const failAndRelease = (error) => {
    try {
      release();
    } catch (cleanup) {
      const failure = new AggregateError([error, cleanup], 'Checked title preparation and cleanup failed');
      failure.retryCleanup = release;
      throw failure;
    }
    throw error;
  };

  try {
    if (plan.recipeProvider) {
      const requirement = selectedTitleProviderRequirement(plan);
      const entry = exactEntry(requirement.kind, requirement.id);
      if (entry.version !== requirement.version || entry.path !== plan.recipeProvider.path ||
          entry.sha256 !== plan.recipeProvider.sha256 || !nameRecipeProviderMatches(material.nameRecipeMaterial)) {
        throw sourceError(entry.id, 'invalid');
      }
      const bytes = await copyRetainedTypographyBytes(material, entry, assertCurrent, sourceError);
      let data;
      try {
        data = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
      } catch (error) {
        throw sourceError(entry.id, 'invalid', error);
      }
      if (!nameRecipeProviderMatches({ data, sha256: entry.sha256 })) throw sourceError(entry.id, 'invalid');
      assertCurrent();
      verified.add(entry.id);
    }
    for (const id of plan.fontIds) {
      const face = selectedTitleFace(id);
      const identity = id === 'font:arial_bold'
        ? { fontId: id, version: 'p06-arial-bold-766f06ac8761', path: face.path, sha256: face.sha256 }
        : ordinaryFacePolicy.identity(id);
      if (!identity || identity.fontId !== id || identity.path !== face.path || identity.sha256 !== face.sha256 ||
          faces.has(id)) throw sourceError(id, 'invalid');
      await registerRetainedTypographyFace(material, identity,
        { family: face.family, weight: face.weight, style: 'normal' },
        fontSet, attempt, faces, assertCurrent, sourceError);
      verified.add(id);
    }
    title.faces = Object.freeze(plan.fontIds.map((id) => Object.freeze({ id, ...faces.get(id) })));

    if (plan.patternId) {
      const id = plan.patternId;
      const entry = exactEntry('render', id);
      if (assetSources.sourceVariants(id) !== 'shared' ||
          entry.path !== `assets/${assetSources.sourcePath(id, VARIANT_SHARED)}` ||
          front.front.imageEntries.filter((image) => image.assetId === id && image.role === 'name-pattern').length !== 1) {
        throw sourceError(id, 'invalid');
      }
      const bytes = await copyRetainedTypographyBytes(material, entry, assertCurrent, sourceError);
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), ASSET_FETCH_TIMEOUT_MS);
      try {
        pattern = await assetSources.decodeImageBlob(new Blob([bytes], { type: 'image/png' }), controller.signal);
        if (!pattern.complete || !pattern.naturalWidth || !pattern.naturalHeight) throw sourceError(id, 'decode');
        patternIdentity = Object.freeze({ src: pattern.src, width: pattern.naturalWidth, height: pattern.naturalHeight });
      } catch (error) {
        material.assertCurrent();
        if (error instanceof AssetSourceError) throw error;
        throw sourceError(id, controller.signal.aborted ? 'timeout' : 'decode', error);
      } finally {
        clearTimeout(timer);
      }
      assertCurrent();
      verified.add(id);
    }
    const measure = makeLayer();
    title.layout = measureSelectedTitle(rasters.get(measure).ctx, title, front.model);
    assertCurrent();
    retireRasters();
    return Object.freeze({
      front, material, assertCurrent, release,
      get sourceResults() { return sourceResults; },
      paintTo(canvas, isTargetCurrent) {
        try {
          assertCurrent();
          if (!canvas || canvas.width !== CARD_WIDTH || canvas.height !== CARD_HEIGHT ||
              typeof isTargetCurrent !== 'function' || isTargetCurrent(front, material, canvas) !== true) {
            throw new OrdinaryTextUnavailable('name', 'invalid-owner-material');
          }
          const ctx = canvas.getContext('2d');
          if (!ctx) throw new OrdinaryTextUnavailable('name', 'unmeasurable');
          activeTarget = { canvas, ctx, isCurrent: isTargetCurrent, events: new Set() };
          for (const event of ['contextlost', 'contextrestored']) {
            canvas.addEventListener(event, invalidate);
            activeTarget.events.add(event);
          }
          assertCurrent();
          ctx.save();
          try {
            ctx.setTransform(1, 0, 0, 1, 0, 0);
            ctx.globalAlpha = 1;
            ctx.globalCompositeOperation = 'source-over';
            ctx.shadowColor = 'transparent';
            ctx.filter = 'none';
            paintSelectedTitle(ctx, title, pattern, getModelFrameStyle(front.model).title, makeLayer,
              titleBackdropOpacity(drawPlan, frameOpacity));
            assertCurrent();
          } finally {
            ctx.restore();
          }
          assertCurrent();
          retireRasters();
          assertCurrent();
          retireTargetWatch();
          sourceResults = Object.freeze([...verified].map((id) => checkedSourceResult(id)));
        } catch (error) {
          invalidate();
          failAndRelease(error);
        }
      },
    });
  } catch (error) {
    failAndRelease(error);
  }
}

/** Measure and paint ordinary roles from the same verified face registrations.
 * Ownership and lifetime checks come from the caller: a retained output
 * lease or the current shared draft-view registrations.
 */
function renderOrdinaryProjection(ctx, model, projection, protectedInk, faceFor, assertCurrent, faceError,
    { allowPreviewOverflow = false, measureOnly = false, effectOutline = protectedInk, textOutlines = {} } = {}) {
  ctx.textAlign = 'left';
  ctx.textBaseline = 'alphabetic';
  ctx.direction = 'ltr';
  const selectFont = (fontId, size) => {
    assertCurrent();
    const ready = faceFor(fontId);
    if (!ready || !ordinaryFinite(size) || size <= 0) throw faceError(fontId, 'invalid');
    ctx.font = `${ready.weight} ${size}px "${ready.family}"`;
    const prefix = ctx.font.split(/\d+(?:\.\d+)?px\s+/)[0].trim();
    if (extractPrimaryFamily(ctx.font) !== ready.family || parseFontSize(ctx.font) !== size ||
        (prefix !== ready.weight && !(ready.weight === '400' && ['', 'normal'].includes(prefix)))) {
      throw faceError(fontId, 'invalid');
    }
    return { ready, font: ctx.font };
  };
  // Wrapping tries each successively longer line prefix, often at several
  // sizes. Identical words in those trials have identical shaping inputs.
  // Reuse only metrics within this synchronous measurement pass on this context.
  // Each new measurement still selects its checked face. Every candidate span
  // and final painted run still verifies ownership, fonts and context.
  const metrics = new Map();
  const measureRun = (fontId, size, text) => {
    const key = JSON.stringify([fontId, size, text]);
    const prior = metrics.get(key);
    if (prior) return prior;
    const selected = selectFont(fontId, size);
    const result = { ...selected, m: ctx.measureText(text) };
    if (metrics.size < 2048) metrics.set(key, result);
    return result;
  };
  const measureSelectedRuns = (clusters, size, metricFontIds, row) => {
    const { geometry, input: { role } } = row;
    const trackedHeader = geometry.kind === 'header' && geometry.partKind === 'word';
    const effect = geometry.kind === 'effect';
    const paintRuns = [];
    let advance = 0, left = 0, right = 0;
    let at = 0;
    while (at < clusters.length) {
      const first = clusters[at];
      let end = at + 1;
      // Tracked headers need individual glyph positions. Effect rows need
      // independently measured runs at the end of every interword space so
      // justification can move the next word without reshaping it at paint time.
      while (!trackedHeader && end < clusters.length && clusters[end].fontId === first.fontId &&
          clusters[end].styleId === first.styleId &&
          !(effect && ordinarySpace(clusters[end - 1].text) && !ordinarySpace(clusters[end].text))) end++;
      const span = clusters.slice(at, end);
      const styleRadius = ordinaryPaintStrokeRadius(first, role, ordinaryFacePolicy);
      if (styleRadius === null || span.some((cluster) =>
        ordinaryPaintStrokeRadius(cluster, role, ordinaryFacePolicy) !== styleRadius)) {
        throw new TypeError('Unsupported ordinary paint style');
      }
      const paintText = span.map((cluster) => cluster.paintText).join('');
      const strokeRadius = ordinarySpace(paintText) ? 0 : styleRadius;
      // The paired Pillow face lease takes integer pixels. Both checked
      // engines round this existing small-cap ratio in the same direction.
      const runSize = first.styleId === SMALL_CAPS_ACCENT_STYLE ? Math.round(size * geometry.smallCapsRatio) : size;
      const { ready, font, m } = measureRun(first.fontId, runSize, paintText);
      const runLeft = -m.actualBoundingBoxLeft - strokeRadius;
      const runRight = m.actualBoundingBoxRight + strokeRadius;
      const ascent = m.actualBoundingBoxAscent + strokeRadius;
      const descent = m.actualBoundingBoxDescent + strokeRadius;
      if (![m.width, runLeft, runRight, ascent, descent].every(ordinaryFinite) ||
          m.width < 0 || runLeft > runRight) throw new TypeError('Unmeasurable ordinary run ink');
      paintRuns.push({
        start: first.start, end: span.at(-1).end, fontId: first.fontId, styleId: first.styleId,
        paintText, offsetX: advance, advance: m.width, left: runLeft, right: runRight,
        drawToken: { ready, font, ascent, descent, strokeRadius },
      });
      left = Math.min(left, advance + runLeft);
      right = Math.max(right, advance + runRight);
      advance += m.width;
      at = end;
    }
    let baselineMetrics = null;
    if (metricFontIds.length) {
      if (metricFontIds.length !== 1) throw new TypeError('Unsupported ordinary metric faces');
      const fontId = metricFontIds[0];
      const { m } = measureRun(fontId, size, '');
      const ascent = m.fontBoundingBoxAscent, descent = m.fontBoundingBoxDescent;
      if (![ascent, descent].every(ordinaryFinite) || ascent < 0 || descent < 0 || ascent + descent <= 0) {
        throw new TypeError('Unmeasurable ordinary font baseline');
      }
      baselineMetrics = { fontId, ascent, descent };
    }
    assertCurrent();
    // Only boundaries between these independently measured paint runs are
    // positionable. Canvas does not expose the shaped positions inside a run.
    return { advance, left, right, baselineMetrics, paintRuns,
      positionableCuts: paintRuns.slice(1).map((run) => run.start) };
  };
  const measuredRoles = projection.roles.map((row, ordinal) => {
    try {
      return measureProjectedOrdinaryRole(projection, ordinal, layoutPlannedEffectBox,
        (clusters, size, metricFontIds) => measureSelectedRuns(clusters, size, metricFontIds, row));
    } catch (error) {
      if (!(error instanceof TypeError)) throw error;
      // Owner currentness and face failures retain their own typed errors.
      assertCurrent();
      const unavailable = new OrdinaryTextUnavailable(row.input.role, 'unmeasurable', { roleIndex: ordinal });
      unavailable.cause = error;
      throw unavailable;
    }
  });
  let placed;
  try {
    placed = placeMeasuredOrdinaryRoles(projection, measuredRoles);
  } catch (error) {
    if (!(error instanceof TypeError)) throw error;
    throw new OrdinaryTextUnavailable('ordinary', 'unmeasurable');
  }
  const { placements, headerIcon, bottomRowX } = placed;
  const frameStyle = getModelFrameStyle(model);
  const paint = (result, x, baselineY, scaleX, gapShifts, runs, target = ctx) => {
    const ctx = target;
    const g = result.row.geometry;
    const role = result.row.input.role;
    ctx.save();
    try {
      ctx.textAlign = 'left';
      ctx.textBaseline = 'alphabetic';
      ctx.direction = 'ltr';
      ctx.fillStyle = '#111111';
      if (role === 'attributeLabel') ctx.fillStyle = '#ffffff';
      if (role === 'legacyTitle') ctx.fillStyle = frameStyle.title;
      if (role === 'passcode' || (g.kind === 'edition' && g.bottomFlow)) ctx.fillStyle = frameStyle.passcode;
      if (role === 'setCode' || (g.kind === 'edition' && !g.bottomFlow)) ctx.fillStyle = frameStyle.setCode;
      if (role === 'bottomWatermark') {
        ctx.fillStyle = frameStyle.passcode !== '#111111' ? 'rgba(255,255,255,0.88)' : 'rgba(20,20,20,0.88)';
      }
      if (role === 'diagonalWatermark') {
        ctx.translate(g.x, g.y);
        ctx.rotate(g.angle * Math.PI / 180);
        ctx.translate(-g.x, -g.y);
        ctx.fillStyle = 'rgba(255, 255, 255, 0.48)';
      }
      ctx.translate(x, baselineY);
      ctx.scale(scaleX, 1);
      for (const run of runs) {
        assertCurrent();
        const token = run.drawToken;
        if (faceFor(run.fontId) !== token.ready) throw faceError(run.fontId, 'invalid');
        ctx.font = token.font;
        if (ctx.font !== token.font) throw faceError(run.fontId, 'invalid');
        const shift = gapShifts.filter(({ cut }) => cut <= run.start).reduce((sum, gap) => sum + gap.extra, 0);
        if (g.kind === 'effect' &&
            (baselineY - token.ascent < g.y - 1e-8 || baselineY + token.descent > g.y + g.maxHeight + 1e-8 ||
             x + (run.offsetX + shift + run.left) * scaleX < g.x - 1e-8 ||
             x + (run.offsetX + shift + run.right) * scaleX > g.x + g.width + 1e-8)) {
          throw new OrdinaryTextUnavailable(role, 'ink-outside-box', { roleIndex: result.row.ordinal,
            start: run.start, end: run.end, fontId: run.fontId });
        }
        if (measureOnly) continue;
        if (token.strokeRadius) {
          ctx.lineWidth = 2 * token.strokeRadius;
          ctx.lineJoin = 'round';
          ctx.strokeStyle = ctx.fillStyle;
          ctx.strokeText(run.paintText, run.offsetX + shift, 0);
        }
        ctx.fillText(run.paintText, run.offsetX + shift, 0);
      }
    } finally {
      ctx.restore();
    }
  };
  const fits = [];
  // The styled divider shares the stat-label layer for protected frames.
  if (protectedInk && !measureOnly && projection.roles.some(row => row.input.role === 'statLabel')) {
    ctx.fillStyle = '#111111';
    ctx.fillRect(65, 1075, 684, 2);
  }
  const paintsAfterProtection = ({ result }) => {
    const { role } = result.row.input;
    return result.row.geometry.kind === 'effect' || role === 'typeLine' ||
      role === 'legacyTitle' || role === 'attributeLabel' || role === 'statValue' || role === 'statLabel' ||
      Object.hasOwn(TEXT_OUTLINE_ROLE_FIELDS, role);
  };
  const paintOrder = protectedInk
    ? [...placements.filter((item) => !paintsAfterProtection(item)), ...placements.filter(paintsAfterProtection)]
    : placements;
  let inkProtected = !protectedInk || measureOnly;
  for (const placement of paintOrder) {
    const { result } = placement;
    const { role } = result.row.input;
    const g = result.row.geometry;
    if (!inkProtected && paintsAfterProtection(placement)) {
      assertCurrent();
      const boxes = projection.roles.filter((row) => row.geometry.kind === 'effect').map((row) => row.geometry);
      protectOrdinaryInk(ctx, boxes);
      assertCurrent();
      inkProtected = true;
    }
    const outlineField = role === 'statValue' || role === 'statLabel' ? result.row.field : TEXT_OUTLINE_ROLE_FIELDS[role];
    const outlined = !measureOnly && (g.kind === 'effect' || role === 'typeLine'
      ? effectOutline : textOutlines[outlineField] === true);
    const paintRun = (x, baseline, scale, gaps, runs) => {
      const draw = (ink) => paint(result, x, baseline, scale, gaps, runs, ink);
      if (!outlined) return draw(ctx);
      const ink = runs.map((run) => {
        const advance = run.offsetX + gaps.reduce((sum, gap) => gap.cut <= run.start ? sum + gap.extra : sum, 0);
        return {
          left: x + (advance + run.left) * scale,
          right: x + (advance + run.right) * scale,
          top: baseline - run.drawToken.ascent,
          bottom: baseline + run.drawToken.descent,
        };
      });
      const rect = [Math.min(...ink.map((run) => run.left)), Math.min(...ink.map((run) => run.top)),
        Math.max(...ink.map((run) => run.right)), Math.max(...ink.map((run) => run.bottom))];
      return paintTextOutline(ctx, true,
        role === 'diagonalWatermark' ? rotatedInkBounds(rect, g.x, g.y, g.angle) : rect, draw);
    };
    if (result.layout) {
      const { layout } = result;
      if (layout.fit.lost && !allowPreviewOverflow) {
        throw new OrdinaryTextUnavailable(result.row.input.role, 'fit-approval-required', { roleIndex: result.row.ordinal });
      }
      fits.push(Object.freeze({ fit: Object.freeze({ ...layout.fit,
        omittedRanges: Object.freeze(layout.fit.omittedRanges.map((range) => Object.freeze([...range]))) }),
      rowSpans: Object.freeze(layout.rowSpans.map((span) => Object.freeze({ ...span }))), display: layout.display }));
      // Nominal line advances and the font's actual ink can differ. Move the
      // block only if all its measured ink fits with the existing line spacing.
      const { y, maxHeight } = result.row.geometry;
      let top = Infinity;
      let bottom = -Infinity;
      for (const { baselineY, row } of placement.paintRows) {
        for (const { drawToken } of row.measure.paintRuns) {
          top = Math.min(top, baselineY - drawToken.ascent);
          bottom = Math.max(bottom, baselineY + drawToken.descent);
        }
      }
      const minShift = y - top;
      const maxShift = y + maxHeight - bottom;
      const shift = minShift <= maxShift ? Math.min(maxShift, Math.max(minShift, 0)) : 0;
      for (const row of placement.paintRows) {
        paintRun(row.x, row.baselineY + shift, row.scaleX, row.gapShifts, row.row.measure.paintRuns);
      }
    } else if (!measureOnly && result.row.input.role === 'legacyTitle' && model.nameOutline === true) {
      paintOutlinedOrdinaryName(ctx, (target) => {
        paint(result, placement.x, placement.baselineY, placement.scaleX, placement.gapShifts, result.measure.paintRuns, target);
      });
    } else if (result.row.input.role === 'pendScaleLeft' || result.row.input.role === 'pendScaleRight') {
      const runs = result.measure.paintRuns;
      const left = Math.min(...runs.map((run) => run.offsetX + run.left));
      const right = Math.max(...runs.map((run) => run.offsetX + run.right));
      const bottom = Math.max(...runs.map(({ drawToken }) => drawToken.descent));
      const { x, y } = result.row.geometry;
      paintRun(x - (left + right) / 2, y + PENDULUM_SCALE_INK_DESCENT - bottom, 1, [], runs);
    } else {
      paintRun(placement.x, placement.baselineY, placement.scaleX, placement.gapShifts, result.measure.paintRuns);
    }
  }
  if (!inkProtected) {
    assertCurrent();
    protectInk(ctx);
  }
  assertCurrent();
  return { fits: Object.freeze(fits), headerIcon: headerIcon && Object.freeze(headerIcon), bottomRowX };
}

// The restore material owns this optional guard for synchronous private rasters.
function checkedRaster(material, paint) {
  return material.withCheckedRaster ? material.withCheckedRaster(paint) : paint();
}

/**
 * Prepare the ordinary text layer of one exact owner-checked front. The owner
 * supplies its genuine retained-material lease (fronts, entries, copyBytes and
 * assertCurrent) and retains that lease through the final output of every copy.
 * The prepared Open lease and a future click lease each belong to their own
 * operation. This layer has no authority to select or construct either lease.
 */
export async function prepareCheckedOrdinaryText(front, material, art = null) {
  const projection = front?.ordinary;
  if (!ordinaryRecord(front) || !ordinaryRecord(front.model) || !Object.isFrozen(material) ||
      !Array.isArray(material?.fronts) || !Object.isFrozen(material.fronts) ||
      !material.fronts.includes(front) || !Object.isFrozen(front) || !Object.isFrozen(front.model) ||
      typeof front.tileId !== 'string' || !front.tileId || typeof front.editGroupId !== 'string' || !front.editGroupId ||
      !Array.isArray(front.copyIds) || !Object.isFrozen(front.copyIds) || !front.copyIds.length ||
      front.copyIds.some((id) => typeof id !== 'string' || !id) || new Set(front.copyIds).size !== front.copyIds.length ||
      !Array.isArray(material.entries) || !Object.isFrozen(material.entries) ||
      typeof material.copyBytes !== 'function' || typeof material.assertCurrent !== 'function' ||
      !ordinaryExact(projection, ['roles', 'plan', 'sourceEntries']) || !Object.isFrozen(projection) ||
      !Array.isArray(projection.roles) || !Object.isFrozen(projection.roles) ||
      !Object.isFrozen(projection.plan) || projection.plan?.policyRevision !== ordinaryFacePolicy.revision ||
      !Array.isArray(projection.plan.faces) || !Object.isFrozen(projection.plan.faces) ||
      !Array.isArray(projection.sourceEntries) || !Object.isFrozen(projection.sourceEntries) ||
      projection.sourceEntries.length !== projection.plan.faces.length) {
    throw new TypeError('Missing checked ordinary text material and owner');
  }
  material.assertCurrent();
  const protectedInk = needsProtectedInk(front.front?.drawPlan);
  const fontSet = globalThis.document?.fonts;
  if (!fontSet) throw new OrdinaryTextUnavailable('ordinary', 'unmeasurable');
  const faces = new Map();
  const attempt = ++checkedTypographyFaceAttempt;
  let layer = null;
  let ctx = null;
  let layerLost = false;
  const invalidateLayer = () => { layerLost = true; };
  let released = false;
  let sourceResults = Object.freeze([]);
  const faceError = (fontId, reason, cause) =>
    new AssetSourceError(fontId, [{ variant: VARIANT_SHARED, reason }], { cause });
  const assertCurrent = () => {
    if (released || document.fonts !== fontSet) throw new TypeError('Closed checked ordinary text material');
    material.assertCurrent();
    if (ctx?.isContextLost?.()) invalidateLayer();
    if (layerLost) throw new OrdinaryTextUnavailable('ordinary', 'context-lost');
    for (const [fontId, ready] of faces) {
      const { face, family, weight, style } = ready;
      if (face.status !== 'loaded' || !fontSet.has(face)) throw faceError(fontId, 'load');
      if (!intrinsicFaceDescriptorsMatch(face, family, weight, style) ||
          [...fontSet].some((other) => other !== face && other.family.toLowerCase() === family.toLowerCase())) {
        throw faceError(fontId, 'invalid');
      }
    }
  };
  const release = () => {
    released = true;
    sourceResults = Object.freeze([]);
    if (layer) {
      layer.removeEventListener('contextlost', invalidateLayer);
      layer.removeEventListener('contextrestored', invalidateLayer);
      layer.width = 0;
      layer.height = 0;
      layer = null;
      ctx = null;
    }
    // A timed-out load is never registered. Retire only this attempt's exact handles.
    const failures = [];
    for (const [fontId, { face }] of faces) {
      try {
        fontSet.delete(face);
        if (fontSet.has(face)) throw faceError(fontId, 'load');
        faces.delete(fontId);
      } catch (error) {
        failures.push(error);
      }
    }
    if (failures.length) throw new AggregateError(failures, 'Checked ordinary face cleanup failed');
  };
  try {
    for (const [index, entry] of projection.sourceEntries.entries()) {
      const { identity, assetId } = entry;
      const expected = projection.plan.faces[index];
      const policyIdentity = ordinaryFacePolicy.identity(assetId);
      if (!ordinaryExact(entry, ['assetId', 'variants', 'identity', 'roleIndices']) ||
          !Object.isFrozen(entry) || !ordinaryExact(identity, ['fontId', 'version', 'path', 'sha256']) ||
          !Object.isFrozen(identity) || entry.variants !== VARIANT_SHARED || assetId !== identity.fontId ||
          faces.has(assetId) || !Object.keys(identity).every((key) =>
            identity[key] === expected?.[key] && identity[key] === policyIdentity?.[key])) {
        throw faceError(assetId, 'invalid');
      }
      await registerRetainedTypographyFace(material, identity, ordinaryFaceRegistration(assetId),
        fontSet, attempt, faces, assertCurrent, faceError);
    }

    layer = document.createElement('canvas');
    layer.width = CARD_WIDTH;
    layer.height = CARD_HEIGHT;
    // Restoration can clear pixels without retiring any font or owner lease.
    // Once lost, this layer can never be used for another copy.
    layer.addEventListener('contextlost', invalidateLayer);
    layer.addEventListener('contextrestored', invalidateLayer);
    ctx = layer.getContext('2d');
    if (!ctx) throw new OrdinaryTextUnavailable('ordinary', 'unmeasurable');
    assertCurrent();
    const { fits, headerIcon, bottomRowX } = checkedRaster(material, () =>
      renderOrdinaryProjection(ctx, front.model, projection, protectedInk, (id) => faces.get(id), assertCurrent, faceError,
        { effectOutline: effectTextOutlineFor(art, protectedInk), textOutlines: art?.values.textOutlines }));
    return Object.freeze({
      front, material, fits, headerIcon, bottomRowX,
      assertCurrent, release,
      get sourceResults() { return sourceResults; },
      paintTo(canvas) {
        assertCurrent();
        if (canvas.width !== CARD_WIDTH || canvas.height !== CARD_HEIGHT) throw new TypeError('Mismatched checked front canvas');
        const target = canvas.getContext('2d');
        if (!target) throw new TypeError('Checked front canvas unavailable');
        const assertTargetCurrent = () => {
          if (target.isContextLost?.()) {
            invalidateLayer();
            throw new OrdinaryTextUnavailable('ordinary', 'target-context-lost');
          }
        };
        assertTargetCurrent();
        target.save();
        try {
          target.setTransform(1, 0, 0, 1, 0, 0);
          target.globalAlpha = 1;
          target.globalCompositeOperation = 'source-over';
          target.shadowColor = 'transparent';
          target.filter = 'none';
          target.drawImage(layer, 0, 0);
          assertTargetCurrent();
        } finally {
          target.restore();
        }
        assertTargetCurrent();
        assertCurrent();
        sourceResults = Object.freeze([...faces.keys()].map((id) => checkedSourceResult(id)));
      },
    });
  } catch (error) {
    try {
      release();
    } catch (cleanup) {
      const failure = new AggregateError([error, cleanup], 'Checked ordinary text preparation and cleanup failed');
      failure.retryCleanup = release;
      throw failure;
    }
    throw error;
  }
}

function assertOrdinaryCheckedArtRecord(record, artPlan, art, rows, pdfPicturesOnly) {
  const invalid = () => new OrdinaryTextUnavailable('art', 'invalid-owner-material');
  let references;
  try {
    references = checkedImageReferences(record, { allowConverted: true });
  } catch (error) {
    if (error instanceof ArtStateError) throw invalid();
    throw error;
  }
  if (!Object.isFrozen(record) || !Object.isFrozen(record.byTile) || !Object.isFrozen(record.byEdit) ||
      !Array.isArray(artPlan.references) || !Object.isFrozen(artPlan.references) ||
      references.length !== artPlan.references.length ||
      references.some((ref, index) => {
        const projected = artPlan.references[index];
        return !Object.isFrozen(projected) || !ordinaryExact(projected, Object.keys(ref)) ||
          Object.keys(ref).some((key) => ref[key] !== projected[key]);
      })) throw invalid();

  // The accepted typed catalog base retains its provenance. The drawing plan
  // can use only its exact attachment, through the existing two-key projection.
  for (const row of record.byTile) {
    const { base } = row;
    if (!base || !Object.hasOwn(base, 'provenance')) continue;
    const matches = rows.filter(({ id }) => id === base.attachmentId);
    if (!Object.isFrozen(row) || !Object.isFrozen(base)) throw invalid();
    if (pdfPicturesOnly && matches.length === 0) continue;
    if (matches.length !== 1 || !Object.isFrozen(matches[0]) || matches[0].mime !== 'image/jpeg') throw invalid();
  }
  const tile = record.byTile.find(({ tileId }) => tileId === art.tileId);
  const group = record.byEdit.find(({ editGroupId }) => editGroupId === art.editGroupId);
  const sameFields = (projected, typed) => typed === null ? projected === null :
    ordinaryExact(projected, Object.keys(typed)) && Object.keys(typed).every((key) => projected[key] === typed[key]);
  if (!tile || !group || !Object.isFrozen(tile) || !Object.isFrozen(group)) throw invalid();
  const values = activeModeValues(group);
  const base = drawingImageBase(tile.base);
  if (art.mode !== group.mode || !sameFields(art.base, base) ||
      !sameFields(art.foreground, group.foreground ?? base) || !sameFields(art.background, group.background) ||
      !sameFrameOpacity(art.values, values) || art.values.backgroundColor !== values.backgroundColor ||
      art.values.effectTextOutline !== values.effectTextOutline ||
      !sameTextOutlines(art.values.textOutlines, values.textOutlines) ||
      !sameBackgroundFrame(art.values.backgroundFrame, values.backgroundFrame) ||
      !sameFields(art.values.foreground, values.foreground) || !sameFields(art.values.background, values.background)) {
    throw invalid();
  }
}

/** Compose an ordinary checked front from an existing owning App or PDF call. */
export async function prepareCheckedFront(front, material, options = {}) {
  if ('selectedImageRoleContext' in Object(options)) {
    throw new OrdinaryTextUnavailable('art', 'invalid-owner-material');
  }
  return composeOwnedCheckedFront(front, material, options, false);
}

/** Compose a checked front from the P02-issued live selected attempt. */
export async function prepareCheckedLiveSelectedFront(front, selectedResult, { signal, liveRoleReader } = {}) {
  if (signal?.aborted) throw new DOMException('Checked front abandoned', 'AbortError');
  if (!(signal instanceof AbortSignal) ||
      typeof assetSources.openCheckedLiveSelectedImageUses !== 'function') {
    throw new OrdinaryTextUnavailable('front', 'checked-material-unavailable');
  }

  // P04 checks the fixed P02 issuer before invoking any reader supplied here.
  const access = await assetSources.openCheckedLiveSelectedImageUses(front, selectedResult, signal, liveRoleReader);
  if (signal.aborted) throw new DOMException('Checked front abandoned', 'AbortError');
  const binding = access?.binding;
  if (!access || !Object.isFrozen(access) || typeof access.assertCurrent !== 'function' ||
      !binding || !Object.isFrozen(binding) || binding.front !== front || binding.selectedResult !== selectedResult ||
      binding.signal !== signal || binding.liveRoleReader !== liveRoleReader || binding.attempt == null ||
      !binding.canvas?.isConnected || !binding.material || binding.material.policy !== binding.policy ||
      ![assetSources.ASSET_MODE_STANDARD, assetSources.ASSET_MODE_LOSSLESS].includes(binding.assetMode) ||
      !['requested', 'all-standard', 'mixed'].includes(binding.policy) ||
      (binding.assetMode === assetSources.ASSET_MODE_STANDARD && binding.policy !== 'requested') ||
      !Array.isArray(binding.approved) || !Object.isFrozen(binding.approved)) {
    throw new OrdinaryTextUnavailable('front', 'invalid-owner-material');
  }
  access.assertCurrent();
  return composeOwnedCheckedFront(front, binding.material, {
    assetMode: binding.assetMode, policy: binding.policy, approved: binding.approved, signal,
  }, true, access);
}

async function composeOwnedCheckedFront(front, material, {
  assetMode, policy = 'requested', approved = [], signal,
}, selected, liveAccess = null) {
  const liveBinding = liveAccess?.binding ?? null;
  const requested = normalizeAssetMode(assetMode);
  const mixed = policy === 'mixed';
  const model = front?.model;
  const sourcePlan = front?.front;
  const projection = front?.ordinary;
  if (!ordinaryRecord(front) || !Object.isFrozen(front) || !ordinaryRecord(model) || !Object.isFrozen(model) ||
      !ordinaryRecord(sourcePlan) || !Object.isFrozen(sourcePlan) || !ordinaryRecord(projection) ||
      !Object.isFrozen(projection) || !Object.isFrozen(material) ||
      !Array.isArray(material?.fronts) || !Object.isFrozen(material.fronts) || !material.fronts.includes(front) ||
      !Array.isArray(material.entries) || !Object.isFrozen(material.entries) ||
      typeof material.assertCurrent !== 'function' || typeof material.copyBytes !== 'function' ||
      typeof front.tileId !== 'string' || !front.tileId || typeof front.editGroupId !== 'string' || !front.editGroupId ||
      !Array.isArray(front.copyIds) || !Object.isFrozen(front.copyIds) || !front.copyIds.length ||
      front.copyIds.some((id) => typeof id !== 'string' || !id) || new Set(front.copyIds).size !== front.copyIds.length ||
      !['requested', 'all-standard', 'mixed'].includes(policy) || !Array.isArray(approved) ||
      (mixed ? requested !== assetSources.ASSET_MODE_LOSSLESS || approved.length === 0 : approved.length !== 0) ||
      (material.policy !== policy && !(policy === 'requested' && material.policy === undefined))) {
    throw new OrdinaryTextUnavailable('front', 'invalid-owner-material');
  }
  const assertLive = () => {
    if (signal?.aborted) throw Object.assign(new Error('Checked front abandoned'), { name: 'AbortError' });
  };
  assertLive();
  const selectedImageUses = liveAccess;
  if (selected && (!selectedImageUses || typeof selectedImageUses.assertCurrent !== 'function' ||
      typeof selectedImageUses.claim !== 'function' || typeof selectedImageUses.assertRoleCurrent !== 'function' ||
      typeof selectedImageUses.prepareGroup !== 'function')) {
    throw new OrdinaryTextUnavailable('art', 'invalid-owner-material');
  }
  if (!selected) {
    const { isGuardedPreparedImageMaterial } = await import('./project_host_inputs.js');
    assertLive();
    if (typeof isGuardedPreparedImageMaterial !== 'function' ||
        isGuardedPreparedImageMaterial(material) !== false) {
      throw new OrdinaryTextUnavailable('art', 'invalid-owner-material');
    }
  }
  const ownerCurrent = () => {
    assertLive();
    if (liveBinding === null) {
      material.assertCurrent();
    } else {
      // The guarded access also verifies this exact material and its App owner.
      selectedImageUses.assertCurrent();
      if (selectedImageUses.binding !== liveBinding || !liveBinding.canvas.isConnected) {
        throw new OrdinaryTextUnavailable('front', 'changed-owner-material');
      }
    }
  };
  ownerCurrent();
  // The accepted ordinary roles retain the effective watermark mode. When
  // no glyphs print, the modes have the same ordinary contribution.
  const watermarkRoles = projection.roles.filter((row) =>
    ['bottomWatermark', 'diagonalWatermark'].includes(row.input.role));
  const mode = watermarkRoles[0]?.input.role === 'bottomWatermark' ? 'bottom'
    : watermarkRoles[0]?.input.role === 'diagonalWatermark' ? 'diagonal' : 'none';
  const artPlan = material.art?.plan;
  if (!Object.isFrozen(material.art) || !Object.isFrozen(artPlan) ||
      !Array.isArray(artPlan?.tiles) || !Object.isFrozen(artPlan.tiles) ||
      !Array.isArray(artPlan.copies) || !Object.isFrozen(artPlan.copies) ||
      !Array.isArray(material.art.rows) || !Object.isFrozen(material.art.rows) ||
      (!selected && typeof material.copyOriginal !== 'function')) {
    throw new OrdinaryTextUnavailable('art', 'checked-material-unavailable');
  }
  const matchingArt = artPlan.tiles.filter((item) => item.tileId === front.tileId);
  const art = matchingArt[0];
  const pdfPicturesOnly = !selected && material.art.pdfPicturesOnly === true;
  const artCopies = artPlan.copies.filter((copy) => copy.tileId === front.tileId);
  if (matchingArt.length !== 1 || !Object.isFrozen(art) || art.editGroupId !== front.editGroupId ||
      artCopies.length !== front.copyIds.length ||
      artCopies.some((copy, i) => copy.editGroupId !== front.editGroupId || copy.copyId !== front.copyIds[i]) ||
      !['normal', 'overframe'].includes(art.mode) || !Object.isFrozen(art.values) ||
      !Object.isFrozen(art.values.foreground) || !Object.isFrozen(art.values.background) ||
      !isModeValues(art.values) ||
      (art.values.frameRegionOpacity !== undefined && !Object.isFrozen(art.values.frameRegionOpacity)) ||
      (art.values.backgroundFrame !== undefined && !Object.isFrozen(art.values.backgroundFrame)) ||
      (art.values.textOutlines !== undefined && !Object.isFrozen(art.values.textOutlines)) ||
      [art.base, art.foreground, art.background].some((ref) => ref !== null &&
        (!ordinaryRecord(ref) || !Object.isFrozen(ref) || typeof ref.attachmentId !== 'string' ||
          !/^sha256:[0-9a-f]{64}$/.test(ref.attachmentId))) ||
      (pdfPicturesOnly ? pdfFrontArtLayers(art) : [art.base, art.foreground, art.background])
        .some((ref) => ref !== null && material.art.rows.filter((row) => row.id === ref.attachmentId).length !== 1)) {
    throw new OrdinaryTextUnavailable('art', 'invalid-owner-material');
  }
  if (!selected) {
    const record = material.art.record;
    assertOrdinaryCheckedArtRecord(record, artPlan, art, material.art.rows, pdfPicturesOnly);
    // Live preparation may retain a checked value copy in the plan.
    if (Object.hasOwn(artPlan, 'data') && artPlan.data !== record) {
      assertOrdinaryCheckedArtRecord(artPlan.data, artPlan, art, material.art.rows, pdfPicturesOnly);
      if (artPlan.data.byTile.length !== record.byTile.length ||
          record.byTile.some(({ tileId, base }, i) => {
            const typed = artPlan.data.byTile[i];
            return typed.tileId !== tileId || typed.base?.provenance !== base?.provenance;
          })) throw new OrdinaryTextUnavailable('art', 'invalid-owner-material');
    }
  }
  const expected = planCheckedOrdinaryFront(model, { mode, effectLogo: sourcePlan.drawPlan.logo !== null },
    front.editionPlan, ordinaryFacePolicy, art.values.frameOpacity, art.values.frameRegionOpacity, art.values.backgroundFrame);
  const frameOpacity = framePlanningOpacity(art.values);
  if (model.frameType === 'link' && frameOpacity !== 1 &&
      (!sourcePlan.drawPlan.linkProtection ||
        expected.front.imageEntries.some(({ assetId }) => !assetSources.isKnownSource(assetId)))) {
    throw new OrdinaryTextUnavailable('art', 'protected-frame-unavailable');
  }
  if (watermarkRoles.length > 1 || JSON.stringify(expected.front) !== JSON.stringify(sourcePlan) ||
      JSON.stringify(expected.ordinary) !== JSON.stringify(projection)) {
    throw new OrdinaryTextUnavailable('front', 'invalid-owner-material');
  }
  const plan = sourcePlan.drawPlan;
  const expectedIds = [...new Set([...sourcePlan.imageEntries, ...sourcePlan.titleSharedEntries,
    ...projection.sourceEntries].map(({ assetId }) => assetId))];
  if (!Array.isArray(material.requirements) || !Object.isFrozen(material.requirements) ||
      expectedIds.some((id) => {
        const matches = material.requirements.filter(({ requirement }) => requirement.id === id);
        if (matches.length !== 1 || !Array.isArray(matches[0].copyIds) || !Object.isFrozen(matches[0].copyIds)) return true;
        const covered = matches[0].copyIds.filter((copyId) => front.copyIds.includes(copyId));
        return covered.length !== front.copyIds.length || covered.some((copyId, i) => copyId !== front.copyIds[i]);
      })) throw new OrdinaryTextUnavailable('front', 'invalid-owner-material');
  // Mixed consent covers the complete accepted click, not just the front
  // currently being painted. Disclosure may sort the approved copy IDs; the
  // material requirements retain the actual physical copy order.
  const approvedIds = new Set();
  if (mixed) {
    const byTile = new Map();
    const pairedCopies = new Map();
    const seenCopies = new Set();
    const back = assetSources.backSource(material.art.backMode);
    for (const owner of material.fronts) {
      if (!ordinaryRecord(owner) || !Object.isFrozen(owner) || typeof owner.tileId !== 'string' ||
          !owner.tileId || typeof owner.editGroupId !== 'string' || !owner.editGroupId || byTile.has(owner.tileId) ||
          !Array.isArray(owner.copyIds) || !Object.isFrozen(owner.copyIds) || !owner.copyIds.length ||
          !ordinaryRecord(owner.front) || !Object.isFrozen(owner.front) ||
          !Array.isArray(owner.front.imageEntries) || !Object.isFrozen(owner.front.imageEntries) ||
          [...owner.front.imageEntries].some((entry) => !Object.isFrozen(entry) ||
            typeof entry?.assetId !== 'string')) {
        throw new OrdinaryTextUnavailable('front', 'invalid-owner-material');
      }
      const paired = new Set(owner.front.imageEntries.filter(({ assetId }) =>
        assetSources.sourceVariants(assetId) === 'paired').map(({ assetId }) => assetId));
      if (assetSources.sourceVariants(back) === 'paired') paired.add(back);
      byTile.set(owner.tileId, { owner, paired, copies: [] });
    }
    for (const copy of artPlan.copies) {
      const tile = byTile.get(copy?.tileId);
      if (!tile || copy.editGroupId !== tile.owner.editGroupId || typeof copy.copyId !== 'string' ||
          !copy.copyId || seenCopies.has(copy.copyId)) {
        throw new OrdinaryTextUnavailable('front', 'invalid-owner-material');
      }
      seenCopies.add(copy.copyId);
      tile.copies.push(copy.copyId);
      for (const id of tile.paired) {
        if (!pairedCopies.has(id)) pairedCopies.set(id, []);
        pairedCopies.get(id).push(copy.copyId);
      }
    }
    for (const { owner, copies } of byTile.values()) {
      if (copies.length !== owner.copyIds.length || copies.some((id, i) => id !== owner.copyIds[i])) {
        throw new OrdinaryTextUnavailable('front', 'invalid-owner-material');
      }
    }
    let previousApproval = -1;
    for (const row of approved) {
      if (!ordinaryExact(row, ['assetId', 'copyIds']) || typeof row.assetId !== 'string' ||
          approvedIds.has(row.assetId) || !Array.isArray(row.copyIds)) {
        throw new OrdinaryTextUnavailable('front', 'invalid-owner-material');
      }
      const copies = pairedCopies.get(row.assetId);
      const matches = material.requirements.filter(({ requirement }) => requirement.id === row.assetId);
      const required = matches[0]?.copyIds;
      const members = new Set(row.copyIds);
      if (!copies || !copies.length || matches.length !== 1 || !Array.isArray(required) ||
          !Object.isFrozen(required) || required.length !== copies.length ||
          copies.some((id, i) => id !== required[i]) || row.copyIds.length !== copies.length ||
          members.size !== copies.length || copies.some((id) => !members.has(id))) {
        throw new OrdinaryTextUnavailable('front', 'invalid-owner-material');
      }
      if (liveBinding !== null) {
        const requirementIndex = material.requirements.indexOf(matches[0]);
        if (requirementIndex <= previousApproval || !Object.isFrozen(row) || !Object.isFrozen(row.copyIds) ||
            copies.some((id, index) => row.copyIds[index] !== id)) {
          throw new OrdinaryTextUnavailable('front', 'invalid-owner-material');
        }
        previousApproval = requirementIndex;
      }
      approvedIds.add(row.assetId);
    }
    // A job replacing every paired source requires the all-standard choice.
    if (approvedIds.size >= pairedCopies.size) throw new OrdinaryTextUnavailable('front', 'invalid-owner-material');
  }
  const selectedVariant = (id) => variantFor(id, policy === 'all-standard' || (mixed && approvedIds.has(id))
    ? assetSources.ASSET_MODE_STANDARD : requested);
  const selectedImageIdentity = (id, variant) => {
    const kind = id.startsWith('frame:') ? 'frame' : 'render';
    const matches = material.entries.filter((entry) => entry?.id === id);
    const identity = matches[0];
    const required = material.requirements.filter(({ requirement }) => requirement.id === id);
    const requirement = required[0]?.requirement;
    const rel = assetSources.sourcePath(id, variant);
    if (!rel || matches.length !== 1 || !Object.isFrozen(identity) ||
        !ordinaryExact(identity, ['kind', 'id', 'version', 'path', 'sha256']) ||
        identity.kind !== kind || required.length !== 1 || requirement.kind !== kind ||
        (requirement.version !== undefined && identity.version !== requirement.version) ||
        identity.path !== `assets/${rel}` || typeof identity.version !== 'string' || !identity.version ||
        typeof identity.sha256 !== 'string' || !/^[0-9a-f]{64}$/.test(identity.sha256)) {
      throw new AssetSourceError(id, [{ variant, reason: 'invalid' }]);
    }
    return identity;
  };
  // Even an approved source drawn on a sibling front or the back must name
  // the actual selected entry of this same material, never the assessment
  // ledger's second variant.
  for (const id of approvedIds) selectedImageIdentity(id, selectedVariant(id));
  // Fade only the independently planned body. Its exact protected sources
  // must have been sealed by the same owner and verified above.
  const styledStats = model.cardCategory === 'monster' && model.frameStyle !== 'auto' &&
    model.frameType !== 'link';
  if (frameOpacity !== 1 && !needsProtectedInk(plan) && !(plan.border &&
      (styledStats || ['spell', 'trap'].includes(model.cardCategory)))) {
    throw new OrdinaryTextUnavailable('art', 'protected-frame-unavailable');
  }
  const handles = new Set();
  const cleanups = new Set();
  const images = new Map();
  const originals = new Map();
  const artUses = new Map();
  const selectedGroups = new Map();
  const rasters = new Map();
  let targetWatch = null;
  let startedLivePaint = false;
  let stage = null;
  let released = false;
  let failureOwnsRelease = false;
  let invalidated = false;
  let sourceResults = Object.freeze([]);
  const invalidate = () => { invalidated = true; };
  const assertSelectedHandle = ({ identity, roles }, handle) => {
    if (!handle || !Object.isFrozen(handle) || handle.material !== material || handle.identity !== identity ||
        handle.attachmentId !== identity.id || !handle.image || !Array.isArray(handle.roles) ||
        !Object.isFrozen(handle.roles) || handle.roles.length !== roles.length ||
        roles.some((role, index) => handle.roles[index] !== role)) {
      throw new OrdinaryTextUnavailable('art', 'invalid-owner-material');
    }
  };
  const assertOwnedCurrent = (activeChild = null) => {
    if (released) throw new OrdinaryTextUnavailable('front', 'changed-owner-material');
    ownerCurrent();
    if ([...rasters.values()].some(({ ctx }) => ctx?.isContextLost?.()) || targetWatch?.ctx.isContextLost?.()) invalidate();
    if (invalidated) throw new OrdinaryTextUnavailable('front', 'context-lost');
    if (targetWatch && ((liveBinding !== null && (targetWatch.canvas !== liveBinding.canvas ||
        targetWatch.canvas.width !== CARD_WIDTH || targetWatch.canvas.height !== CARD_HEIGHT)) ||
        targetWatch.isCurrent(front, material, targetWatch.canvas) !== true)) {
      throw new OrdinaryTextUnavailable('front', 'changed-owner-material');
    }
    for (const { role, group } of artUses.values()) {
      if (selectedImageUses.assertRoleCurrent(role) !== group.identity) {
        throw new OrdinaryTextUnavailable('art', 'invalid-owner-material');
      }
    }
    for (const group of selectedGroups.values()) {
      if (group.handle) assertSelectedHandle(group, group.handle);
    }
    for (const handle of handles) {
      if (handle !== activeChild) handle.assertCurrent();
    }
  };
  const assertCurrent = () => assertOwnedCurrent();
  const primaryOf = (error) => {
    const seen = new Set();
    let primary = error;
    while (primary instanceof AggregateError && !seen.has(primary)) {
      seen.add(primary);
      if (Object.hasOwn(primary, 'primaryError')) return primary.primaryError;
      if (!Array.isArray(primary.errors) || primary.errors.length !== 2 ||
          ![
            'Checked image preparation and cleanup failed',
            'Checked live image preparation and cleanup failed',
            'Checked ordinary text preparation and cleanup failed',
            'Checked title preparation and cleanup failed',
            'Checked front and cleanup failed',
          ].includes(primary.message)) break;
      primary = primary.errors[0];
    }
    return primary;
  };
  const receiveChildFailure = (error) => {
    const retryCleanup = error?.retryCleanup;
    const hasRetry = typeof retryCleanup === 'function';
    const primary = liveBinding === null ? error : primaryOf(error);
    if (!hasRetry && (primary === error || Object.hasOwn(error, 'primaryError'))) return error;
    // An acquired child can expose its own release during a failed paint.
    // Its release is already retained by this front.
    if (hasRetry && (liveBinding === null || ![...handles].some((handle) => handle.release === retryCleanup))) {
      cleanups.add(() => retryCleanup.call(error));
    }
    const descriptors = Object.getOwnPropertyDescriptors(error);
    delete descriptors.retryCleanup;
    if (primary !== error) descriptors.primaryError = { value: primary };
    const diagnostic = Object.setPrototypeOf(new Error(), Object.getPrototypeOf(error));
    return Object.defineProperties(diagnostic, descriptors);
  };
  // Own a late handle or its pending retry before the next currentness check.
  const acquire = async (prepare) => {
    let value;
    try {
      value = await prepare();
    } catch (error) {
      throw receiveChildFailure(error);
    }
    if (value === null) return null;
    if (handles.has(value)) throw new OrdinaryTextUnavailable('front', 'invalid-owner-material');
    if (typeof value?.release === 'function') cleanups.add(() => value.release());
    if (typeof value?.assertCurrent !== 'function' || typeof value?.release !== 'function') {
      throw new OrdinaryTextUnavailable('front', 'checked-material-unavailable');
    }
    handles.add(value);
    assertCurrent();
    return value;
  };
  const makeCanvas = (width, height, options) => {
    assertCurrent();
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const record = { ctx: null, events: new Set() };
    rasters.set(canvas, record);
    for (const event of ['contextlost', 'contextrestored']) {
      canvas.addEventListener(event, invalidate);
      record.events.add(event);
    }
    record.ctx = canvas.getContext('2d', options);
    if (!record.ctx) throw new OrdinaryTextUnavailable('front', 'unmeasurable');
    assertCurrent();
    return canvas;
  };
  const removeWatches = (canvas, events) => {
    const failures = [];
    for (const event of events) {
      try {
        canvas.removeEventListener(event, invalidate);
        events.delete(event);
      } catch (error) {
        failures.push(error);
      }
    }
    if (failures.length) throw new AggregateError(failures, 'Checked front canvas watch cleanup failed');
  };
  const retireTarget = () => {
    if (!targetWatch) return;
    removeWatches(targetWatch.canvas, targetWatch.events);
    targetWatch = null;
  };
  const releasePending = () => {
    released = true;
    sourceResults = Object.freeze([]);
    const failures = [];
    try { retireTarget(); } catch (error) { failures.push(error); }
    for (const [canvas, record] of rasters) {
      try {
        removeWatches(canvas, record.events);
        if (liveBinding === null || canvas.width !== 0) canvas.width = 0;
        if (liveBinding === null || canvas.height !== 0) canvas.height = 0;
        rasters.delete(canvas);
      } catch (error) {
        failures.push(error);
      }
    }
    for (const cleanup of cleanups) {
      try {
        cleanup();
        cleanups.delete(cleanup);
      } catch (error) {
        failures.push(error);
      }
    }
    handles.clear();
    images.clear();
    originals.clear();
    artUses.clear();
    selectedGroups.clear();
    if (failures.length) throw new AggregateError(failures, 'Checked front cleanup failed');
  };
  const release = () => {
    if (!failureOwnsRelease) releasePending();
  };
  const fail = (error) => {
    invalidate();
    const diagnostic = liveBinding === null ? error : receiveChildFailure(error);
    if (liveBinding !== null) failureOwnsRelease = true;
    try {
      releasePending();
    } catch (cleanup) {
      const failure = new AggregateError([diagnostic, cleanup], 'Checked front and cleanup failed');
      if (liveBinding === null) {
        failure.retryCleanup = release;
      } else {
        // Only this exact capability can retry after ownership leaves the layer.
        Object.defineProperty(failure, 'primaryError', { value: primaryOf(diagnostic) });
        failure.retryCleanup = releasePending;
      }
      throw failure;
    }
    throw diagnostic;
  };
  try {
    const layers = [['background', art.background], ['foreground', art.foreground]];
    if (selected) {
      const groupRow = material.art.record.byEdit.find(({ editGroupId }) => editGroupId === front.editGroupId);
      if (!groupRow) throw new OrdinaryTextUnavailable('art', 'invalid-owner-material');
      // Claim every drawn use before sharing a row. An overridden base stays
      // in its parent owner's custody and has no drawing claim.
      for (const [kind, ref] of layers) {
        if (ref === null) continue;
        const role = selectedImageUses.claim({ kind, tileId: front.tileId, editGroupId: front.editGroupId });
        const identity = selectedImageUses.assertRoleCurrent(role);
        if (!ordinaryRecord(role) || !Object.isFrozen(role) || role.kind !== kind || role.tileId !== front.tileId ||
            role.editGroupId !== front.editGroupId ||
            role.inherited !== (kind === 'foreground' && groupRow.foreground === null) ||
            !Array.isArray(role.copyIds) || !Object.isFrozen(role.copyIds) ||
            role.copyIds.length !== front.copyIds.length || front.copyIds.some((id, index) => role.copyIds[index] !== id) ||
            role.attachment?.id !== ref.attachmentId || identity?.id !== ref.attachmentId ||
            !Object.isFrozen(identity) || !material.art.rows.includes(identity)) {
          throw new OrdinaryTextUnavailable('art', 'invalid-owner-material');
        }
        let group = selectedGroups.get(identity);
        if (!group) {
          group = { identity, roles: [], handle: null };
          selectedGroups.set(identity, group);
        }
        group.roles.push(role);
        artUses.set(kind, { role, group });
      }
      for (const { roles } of selectedGroups.values()) Object.freeze(roles);
      assertCurrent();
    }
    for (const { assetId, role } of sourcePlan.imageEntries) {
      // The retained title consumer owns its selected pattern decode.
      if (role === 'name-pattern') continue;
      const variant = selectedVariant(assetId);
      const identity = selectedImageIdentity(assetId, variant);
      const prepared = await acquire(() => assetSources.prepareCheckedImageSource(material, assetId, variant, signal));
      if (prepared.material !== material || prepared.assetId !== assetId || prepared.variant !== variant ||
          prepared.identity !== identity || !material.entries.includes(identity) || !prepared.image || images.has(assetId)) {
        throw new AssetSourceError(assetId, [{ variant, reason: 'invalid' }]);
      }
      images.set(assetId, prepared);
    }
    if (selected) {
      for (const group of selectedGroups.values()) {
        const prepared = await acquire(() => selectedImageUses.prepareGroup(group.roles));
        assertSelectedHandle(group, prepared);
        group.handle = prepared;
      }
    } else {
      for (const [, ref] of layers) {
        if (ref === null || originals.has(ref.attachmentId)) continue;
        const id = ref.attachmentId;
        const prepared = await acquire(() => assetSources.prepareCheckedOriginalImage(material, id, signal));
        if (prepared.material !== material || prepared.attachmentId !== id ||
            !material.art.rows.includes(prepared.identity) || prepared.identity.id !== id || !prepared.image) {
          throw new OrdinaryTextUnavailable('art', 'invalid-owner-material');
        }
        originals.set(id, prepared);
      }
    }
    const ordinary = await acquire(() => prepareCheckedOrdinaryText(front, material, art));
    const title = await acquire(() => prepareCheckedSelectedTitle(front, material, requested, frameOpacity));
    if (ordinary?.front !== front || ordinary.material !== material ||
        Boolean(title) !== Boolean(sourcePlan.titlePlan) || (title && (title.front !== front || title.material !== material))) {
      throw new OrdinaryTextUnavailable('front', 'invalid-owner-material');
    }
    if (front.fit !== undefined) {
      const prior = front.fit;
      const actual = ordinary.fits.map(({ fit }) => fit);
      if (prior.engine !== 'browser' || prior.measured !== true || !Array.isArray(prior.boxes) ||
          prior.boxes.length !== actual.length ||
          actual.some((fit) => {
            const boxes = prior.boxes.filter((box) => box.key === fit.key);
            return boxes.length !== 1 || boxes[0].lost !== 0 || boxes[0].omitted !== 0 || fit.lost !== 0 || fit.omitted !== 0;
          })) throw new OrdinaryTextUnavailable('ordinary', 'fit-approval-required');
    }

    stage = makeCanvas(CARD_WIDTH, CARD_HEIGHT);
    const ctx = rasters.get(stage).ctx;
    const artImage = (kind, ref) => {
      if (ref === null) return null;
      if (!selected) return originals.get(ref.attachmentId).image;
      assertCurrent();
      const use = artUses.get(kind);
      if (!use?.group.handle || use.group.identity.id !== ref.attachmentId) {
        throw new OrdinaryTextUnavailable('art', 'invalid-owner-material');
      }
      return use.group.handle.image;
    };
    const image = (id) => images.get(id)?.image;
    const identityArt = art.mode === 'normal' && art.background === null &&
      art.values.backgroundColor === undefined && art.values.backgroundFrame === undefined && frameIsOpaque(art.values) &&
      art.values.foreground.zoom === 1 && art.values.foreground.dx === 0 &&
      art.values.foreground.dy === 0 && art.values.foreground.opacity === 1;
    if (art.identity !== identityArt) throw new OrdinaryTextUnavailable('art', 'invalid-owner-material');
    assertCurrent();
    if (identityArt) {
      renderArtworkLayer(ctx, artImage('foreground', art.foreground), model);
    } else {
      const dest = art.mode === 'overframe' ? OVERFRAME_RECT : artRect(model);
      const anchor = anchorFor(model, art.mode);
      drawArtworkBackdrop(ctx, dest, art.values.backgroundColor);
      if (art.background !== null) drawLayer(ctx, artImage('background', art.background), dest, art.values.background, anchor);
      drawArtworkBackgroundFrame(ctx, plan, image, makeCanvas);
      if (art.foreground !== null) drawLayer(ctx, artImage('foreground', art.foreground), dest, art.values.foreground, anchor);
    }
    assertCurrent();
    const drawnImages = new Map();
    const completeImage = (id) => {
      if (id !== null && id !== undefined) {
        const handle = images.get(id);
        const variant = selectedVariant(id);
        if (!handle || handle.variant !== variant) throw new AssetSourceError(id, [{ variant, reason: 'invalid' }]);
        handle.assertCurrent();
        drawnImages.set(id, checkedSourceResult(id, handle.variant));
      }
    };
    completeImage(plan.backgroundFrame?.frame);
    completeImage(plan.backgroundFrame?.body);
    completeImage(plan.backgroundFrame?.border);
    completeImage(artworkTrimSourceId(plan.backgroundFrame?.border));
    const outlines = art?.values.textOutlines ?? {};
    renderFrameAndBorder(ctx, model, plan, image, frameOpacity, outlines, makeCanvas);
    completeImage(plan.frame);
    completeImage(plan.styledNameBox);
    completeImage(plan.pendulumPanel);
    completeImage(plan.border);
    completeImage(artworkTrimSourceId(plan.border));
    completeImage(plan.effectBorder);
    assertCurrent();
    renderLinkLayer(ctx, plan, new Map([...images].map(([id, handle]) => [id, handle.image])), outlines, makeCanvas);
    completeImage(plan.donor?.assetId);
    for (const marker of plan.markers) completeImage(marker.assetId);
    completeImage(plan.digit?.assetId);
    for (const ink of plan.linkProtection?.ink ?? []) completeImage(ink.assetId);
    assertCurrent();
    if (plan.attribute) {
      const cfg = LAYOUT_CONFIG.attribute;
      ctx.drawImage(image(plan.attribute.assetId), cfg.x, cfg.y, cfg.size, cfg.size);
      completeImage(plan.attribute.assetId);
    }
    if (plan.stars) {
      for (const rect of plan.stars.rects) ctx.drawImage(image(plan.stars.assetId), ...rect);
      completeImage(plan.stars.assetId);
    }
    if (plan.spellTrapIcon) {
      const icon = ordinary.headerIcon;
      if (icon?.assetId !== plan.spellTrapIcon) throw new OrdinaryTextUnavailable('spellTrapHeader', 'unmeasurable');
      ctx.drawImage(image(icon.assetId), icon.x, icon.y, icon.width, icon.height);
      completeImage(icon.assetId);
    } else if (ordinary.headerIcon) throw new OrdinaryTextUnavailable('spellTrapHeader', 'invalid-owner-material');
    assertCurrent();
    if (plan.logo) {
      renderEffectBoxLogoLayer(ctx, image(plan.logo), { effectLogo: true });
      completeImage(plan.logo);
    }
    if (styledStats && model.frameType !== 'legendary' && !needsProtectedInk(plan)) {
      ctx.fillStyle = '#111111';
      ctx.fillRect(65, 1075, 684, 2);
    }
    assertCurrent();
    if (title) {
      // This private stage contains the checked artwork, frame and protected
      // image passes just drawn from this exact material; the title's pattern
      // sampler receives only that actual stage.
      checkedRaster(material, () => title.paintTo(stage, (actualFront, actualMaterial, canvas) => {
        if (actualFront !== front || actualMaterial !== material || canvas !== stage) return false;
        // The title calls this predicate from its own currentness check.
        // Verify the private stage and all other handles here; the title
        // independently checks its own face and material on this call.
        assertOwnedCurrent(title);
        return true;
      }));
      assertCurrent();
    }
    ordinary.paintTo(stage);
    assertCurrent();

    const actualSources = new Map(drawnImages);
    for (const result of [...(title?.sourceResults ?? []), ...ordinary.sourceResults]) {
      if (!Object.isFrozen(result) || result.drawn !== VARIANT_SHARED || !Object.isFrozen(result.failures) ||
          result.failures.length !== 0 || (actualSources.has(result.assetId) &&
            actualSources.get(result.assetId).drawn !== result.drawn)) {
        throw new OrdinaryTextUnavailable('front', 'invalid-source-result');
      }
      actualSources.set(result.assetId, result);
    }
    if (actualSources.size !== expectedIds.length ||
        expectedIds.some((id) => actualSources.get(id)?.drawn !== selectedVariant(id))) {
      throw new OrdinaryTextUnavailable('front', 'incomplete-source-result');
    }
    const completedResults = Object.freeze(expectedIds.map((id) => actualSources.get(id)));
    assertCurrent();

    return Object.freeze({
      front, material, fits: ordinary.fits, assertCurrent, release,
      ...(liveBinding === null ? {} : { selectedResult: liveBinding.selectedResult, attempt: liveBinding.attempt, signal }),
      get sourceResults() {
        if (selected) assertCurrent();
        return sourceResults;
      },
      paintTo(canvas, isTargetCurrent) {
        if (liveBinding !== null) {
          if (startedLivePaint) throw new OrdinaryTextUnavailable('front', 'invalid-owner-material');
          startedLivePaint = true;
        }
        sourceResults = Object.freeze([]);
        try {
          assertCurrent();
          if (!canvas || canvas === stage || (liveBinding !== null && canvas !== liveBinding.canvas) ||
              canvas.width !== CARD_WIDTH || canvas.height !== CARD_HEIGHT ||
              typeof isTargetCurrent !== 'function' || isTargetCurrent(front, material, canvas) !== true) {
            throw new OrdinaryTextUnavailable('front', 'invalid-owner-material');
          }
          const targetCtx = canvas.getContext('2d');
          if (!targetCtx) throw new OrdinaryTextUnavailable('front', 'unmeasurable');
          targetWatch = { canvas, ctx: targetCtx, isCurrent: isTargetCurrent, events: new Set() };
          for (const event of ['contextlost', 'contextrestored']) {
            canvas.addEventListener(event, invalidate);
            targetWatch.events.add(event);
          }
          assertCurrent();
          targetCtx.save();
          try {
            targetCtx.setTransform(1, 0, 0, 1, 0, 0);
            targetCtx.globalAlpha = 1;
            targetCtx.globalCompositeOperation = 'copy';
            targetCtx.shadowColor = 'transparent';
            targetCtx.filter = 'none';
            targetCtx.drawImage(stage, 0, 0);
            assertCurrent();
          } finally {
            targetCtx.restore();
          }
          assertCurrent();
          // The live layer's temporary watch overlaps the independent App watch
          // through receipt acceptance and retires with the layer.
          if (liveBinding === null) retireTarget();
          if (selected) {
            if (targetCtx.isContextLost?.() || isTargetCurrent(front, material, canvas) !== true) {
              throw new OrdinaryTextUnavailable('front', 'changed-owner-material');
            }
            assertCurrent();
          }
          sourceResults = completedResults;
        } catch (error) {
          fail(error);
        }
      },
    });
  } catch (error) {
    fail(error);
  }
}
