/**
 * 5-Layer HTML5 Canvas Card Renderer
 * Native resolution: 813 x 1185 px (exact 59 x 86 mm ratio)
 * Strictly composes real PNG/WebP assets and official Web Fonts (no geometric fallback shapes).
 */

import {
  loadArtworkImage,
  ensureFontsLoaded,
  isFontLoaded,
  normalizeAssetMode,
  resolveSource,
  sourcesError,
} from './assets.js';
import { artRect, compositionDrawPlan, compositionSourceEntries, pendulumGeometry, validateCompositionModel } from './model.js';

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
    textX: 130,
    textY: 752,
    textWidth: 553,
    textMaxHeight: 120,
    maxFontSize: 21,
    minFontSize: 11,
    scaleLeftCenterX: 84.5,
    scaleRightCenterX: 728.5,
    scaleBaselineY: 862,
    scaleFontSize: 50,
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
        const lower = ch.toLowerCase();
        // In these Small Caps TTFs, accented letters share the full-height À-Ù glyph,
        // so scale them with smallFont when inside a small-caps run.
        if (ACCENT_MAP[lower] || ACCENT_MAP[ch]) {
          pushRun(ch.toUpperCase(), true);
        } else {
          pushRun(lower, false);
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
function renderFrameLayer(ctx, frameImg) {
  if (frameImg) {
    ctx.drawImage(frameImg, 0, 0, CARD_WIDTH, CARD_HEIGHT);
  }
}

/**
 * Layer 3a: the outer border finish (foil or platinum; the normal border is the frame's own), a
 * full-card overlay whose alpha is confined to the rim.
 */
function renderBorderLayer(ctx, borderImg) {
  if (borderImg) ctx.drawImage(borderImg, 0, 0, CARD_WIDTH, CARD_HEIGHT);
}

/** Extract just the rating ink from the approved stock digit box for a different style panel. */
function styledLinkRating(img) {
  // The stock 46×42 box also contains the blue panel, stat line, hyphen and corner.
  // Restrict the dark-ink mask to the native digit area, after the source was validated.
  const canvas = document.createElement('canvas');
  canvas.width = 46;
  canvas.height = 42;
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
function renderLinkLayer(ctx, plan, images) {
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
  if (plan.digit) {
    const digit = images.get(plan.digit.assetId);
    drawIn(plan.frame.startsWith('frame:style/') ? styledLinkRating(digit) : digit, plan.digit.rect);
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
function renderIconsLayer(ctx, model, plan, images) {
  // Attribute top-right + localized label overlay. None draws neither; a prelettered badge carries
  // its own word, so only one label ever prints
  if (plan.attribute) {
    const cfg = LAYOUT_CONFIG.attribute;
    ctx.drawImage(images.get(plan.attribute.assetId), cfg.x, cfg.y, cfg.size, cfg.size);
    renderAttributeLabel(ctx, plan.attribute.label, cfg);
  }

  if (plan.stars) {
    const starImg = images.get(plan.stars.assetId);
    for (const [x, y, width, height] of plan.stars.rects) ctx.drawImage(starImg, x, y, width, height);
  }
  if (model.cardCategory === 'spell' || model.cardCategory === 'trap') {
    // Spell / Trap header right-aligned under title bar in Small Caps, with optional icon inside brackets
    drawSpellTrapHeader(ctx, model.typeLine, plan.spellTrapIcon ? images.get(plan.spellTrapIcon) : null);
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
function drawSpellTrapHeader(ctx, typeLine, iconImg) {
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

  ctx.save();
  ctx.fillStyle = '#111111';
  ctx.textAlign = 'left';
  ctx.textBaseline = 'alphabetic';
  const draw = (g, scaleX = 1) => {
    ctx.font = g.font;
    if (scaleX === 1) {
      fillTextWithAccents(ctx, g.ch, x, cfg.y);
    } else {
      ctx.save();
      ctx.translate(x, 0);
      ctx.scale(scaleX, 1);
      fillTextWithAccents(ctx, g.ch, 0, cfg.y);
      ctx.restore();
    }
    x += measureTextWithAccents(ctx, g.ch) * scaleX;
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
    ctx.drawImage(iconImg, Math.round(x), cfg.iconY, cfg.iconSize, cfg.iconSize);
    x += cfg.iconSize + cfg.closingGap;
  } else {
    x += cfg.bracketGap;
  }
  draw(close);
  ctx.restore();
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
function renderPendulumLayer(ctx, model) {
  if (!model.isPendulum) return;
  const cfg = LAYOUT_CONFIG.pendulum;

  // Left and right Scales can be edited apart; models without them use the shared pendScale
  const leftScale = model.pendScaleLeft ?? model.pendScale;
  const rightScale = model.pendScaleRight ?? model.pendScale;
  if (leftScale !== null && leftScale !== undefined) {
    ctx.save();
    ctx.fillStyle = '#111111';
    ctx.font = `${cfg.scaleFontSize}px ${cfg.scaleFontFamily}`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'alphabetic';
    ctx.fillText(String(leftScale), cfg.scaleLeftCenterX, cfg.scaleBaselineY);
    ctx.restore();
  }
  if (rightScale !== null && rightScale !== undefined) {
    ctx.save();
    ctx.fillStyle = '#111111';
    ctx.font = `${cfg.scaleFontSize}px ${cfg.scaleFontFamily}`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'alphabetic';
    ctx.fillText(String(rightScale), cfg.scaleRightCenterX, cfg.scaleBaselineY);
    ctx.restore();
  }

  if (model.pendDesc) {
    ctx.save();
    ctx.fillStyle = '#111111';
    drawFittedText(ctx, fittedTextBoxes(model).find((b) => b.key === 'pendDesc'));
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
function renderTextLayer(ctx, model) {
  const style = getModelFrameStyle(model);
  const compositionTitle = model.cardCategory === 'monster'
    ? COMPOSITION_TITLE_COLORS[model.frameStyle] : undefined;
  const titleColor = style.title;

  // 1. Card Title (Yu-Gi-Oh! native Small Caps, horizontally compressed via maxWidth)
  {
    const cfg = LAYOUT_CONFIG.title;
    ctx.save();
    ctx.fillStyle = titleColor;
    fillSmallCaps(
      ctx,
      model.name,
      cfg.x,
      cfg.y,
      cfg.maxWidth,
      cfg.fontSize,
      cfg.smallCapsRatio,
      cfg.fontFamily,
      cfg.stretchX,
      'left',
      '',
      cfg.nativeSmallCaps && isFontLoaded('YGOTitle')
    );
    ctx.restore();
  }

  // 2. Monster Type Line (native Small Caps Bold) + Effect/Lore Box (Justified + Auto-Scaling).
  // An empty type line leaves its row to the text box.
  {
    const cfg = LAYOUT_CONFIG.effectBox;
    const box = fittedTextBoxes(model).find((b) => b.key === 'desc');

    ctx.save();
    ctx.fillStyle = '#111111';

    if (printsTypeLine(model)) {
      const boxTop = model.isPendulum ? LAYOUT_CONFIG.pendulum.effectBoxY : cfg.y;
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
  }

  // 3. ATK / DEF (Monsters only)
  if (model.cardCategory === 'monster') {
    const cfg = LAYOUT_CONFIG.stats;
    ctx.save();
    const weightPrefix = cfg.fontWeight ? `${cfg.fontWeight} ` : '';
    ctx.font = `${weightPrefix}${cfg.fontSize}px ${cfg.fontFamily}`;
    ctx.fillStyle = '#111111';
    ctx.textAlign = 'left';
    ctx.textBaseline = 'alphabetic';

    // The styled monster/Pendulum panel is shared by the semantic types, including statless
    // Legendary. Its stat ink is a separate pass so the disabled stats leave a clean panel.
    // The styled Link surface already carries its own ATK and LINK- labels and separator.
    if (compositionTitle && model.frameType !== 'link' && model.frameType !== 'legendary') {
      ctx.fillRect(65, 1075, 684, 2);
      ctx.textAlign = 'right';
      ctx.fillText('ATK/', cfg.atkValueX - 4, cfg.y);
      ctx.fillText('DEF/', cfg.defValueX - 4, cfg.y);
      ctx.textAlign = 'left';
    }

    if (model.atk !== null) {
      if (compositionTitle) {
        // Leave the adjacent DEF/ or LINK- label its own ink space on the styled panel.
        const width = model.frameType === 'link' ? 84 : 75;
        ctx.fillText(String(model.atk), cfg.atkValueX, cfg.y, width);
      } else {
        ctx.fillText(String(model.atk), cfg.atkValueX, cfg.y);
      }
    }
    if (model.def !== null) {
      if (compositionTitle) {
        ctx.fillText(String(model.def), cfg.defValueX, cfg.y, 68);
      } else {
        ctx.fillText(String(model.def), cfg.defValueX, cfg.y);
      }
    }
    ctx.restore();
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
    rowX += fillTextWithAccents(ctx, model.passcode, rowX, passcode.y, maxWidth) + passcode.gap;
  }
  if (model.isPendulum && model.edition) {
    ctx.fillStyle = style.passcode;
    rowX +=
      drawEdition(ctx, model.edition, rowX, passcode.y, edition.pendulumMaxWidth, model.editionIsCustom) + passcode.gap;
  }

  // 5. Set code, right-aligned between the artwork and the text box (Pendulum frames: in the text
  // box, on the ATK line), and the edition under the left edge of the artwork
  if (model.setCode) {
    ctx.font = `${setCode.fontSize}px ${setCode.fontFamily}`;
    ctx.fillStyle = style.setCode;
    if (model.isPendulum) {
      fillTextWithAccents(ctx, model.setCode, setCode.pendulumX, setCode.pendulumY, setCode.maxWidth);
    } else {
      ctx.textAlign = 'right';
      fillTextWithAccents(
        ctx,
        model.setCode,
        isLink ? setCode.linkRightX : setCode.rightX,
        setCode.y,
        isLink ? setCode.linkMaxWidth : setCode.maxWidth
      );
    }
  }
  if (!model.isPendulum && model.edition) {
    ctx.fillStyle = style.setCode;
    drawEdition(
      ctx,
      model.edition,
      isLink ? edition.linkX : edition.x,
      setCode.y,
      isLink ? edition.linkMaxWidth : edition.maxWidth,
      model.editionIsCustom
    );
  }
  ctx.restore();
  return rowX;
}

/**
 * Layer 5: Customizable Proxy Watermark. The bottom one is narrowed to start no further left than
 * minX. A card's own watermark text replaces the global one, and an empty one hides it.
 */
function renderWatermarkLayer(ctx, model, watermark, minX) {
  const text = model.watermarkText ?? watermark?.text;
  if (!watermark || watermark.mode === 'none' || !text) return;
  const cfg = LAYOUT_CONFIG.watermark;
  const isDarkFrame = getModelFrameStyle(model).passcode !== '#111111';

  if (watermark.mode === 'bottom') {
    ctx.save();
    ctx.font = `${cfg.bottomFontSize}px ${cfg.bottomFontFamily}`;
    ctx.fillStyle = isDarkFrame ? 'rgba(255,255,255,0.88)' : 'rgba(20,20,20,0.88)';
    ctx.textAlign = 'right';
    ctx.textBaseline = 'alphabetic';
    const maxWidth = Math.min(cfg.bottomMaxWidth, cfg.bottomRightX - minX);
    fillTextWithAccents(ctx, text, cfg.bottomRightX, cfg.bottomY, maxWidth);
    ctx.restore();
  } else if (watermark.mode === 'diagonal') {
    ctx.save();
    ctx.translate(cfg.diagonalCenterX, cfg.diagonalCenterY);
    ctx.rotate((cfg.diagonalAngleDeg * Math.PI) / 180);
    ctx.font = `${cfg.diagonalFontSize}px ${cfg.diagonalFontFamily}`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.shadowColor = 'rgba(0, 0, 0, 0.55)';
    ctx.shadowBlur = 4;
    ctx.fillStyle = 'rgba(255, 255, 255, 0.48)';
    fillTextWithAccents(ctx, text, 0, 0, 680);
    ctx.restore();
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

/**
 * Loads everything a CardRenderModel's drawing needs, without touching any canvas. The sources are
 * exactly those of its C05 draw plan (compositionSources in js/model.js), each resolved once
 * through the C04 resolver (resolveSource in js/assets.js): a hidden marker, zero stars or a None
 * attribute asks for nothing, and no other image stands in for one that is missing.
 * @param {object} model CardRenderModel
 * @param {{ text: string, mode: 'none' | 'bottom' | 'diagonal', effectLogo?: boolean }} watermark
 * @param {'standard' | 'lossless'} [assetMode] the requested quality of the frame, Link, border,
 *   attribute and icon images ('standard' when left out). Text layout does not depend on it.
 * @param {{ policy?: 'requested' | 'view' | 'all-standard' | 'mixed', approved?: Set<string> | null }}
 *   [options] how each source is drawn (C04): 'requested' (default) uses the mode asked for only
 * @returns {Promise<((canvas: HTMLCanvasElement) => void) & { results: object[] }>} draws the card
 *   on a canvas in one go, so the canvas never shows a card half drawn; `results` holds the C04
 *   result of every source (requested and drawn quality, failures). Rejects with AssetSourceError
 *   (LosslessAssetError for a lossless master) carrying those results when a source the card needs
 *   has no usable variant, so an incomplete card is never drawn.
 */
export async function prepareCard(
  model,
  watermark = { text: '', mode: 'none', effectLogo: false },
  assetMode,
  { policy = 'requested', approved = null } = {}
) {
  const mode = normalizeAssetMode(assetMode);
  const plan = compositionDrawPlan(model, watermark);
  const entries = compositionSourceEntries(model, watermark);
  const ids = entries.map((e) => e.assetId);
  await ensureFontsLoaded();
  // Load all required images in parallel
  const [artworkImg, resolved] = await Promise.all([
    loadArtworkImage(model.artworkUrl, model.artworkFallbackUrl),
    Promise.all(ids.map((assetId) => resolveSource(assetId, mode, policy, approved))),
  ]);
  // Each result names the part it is (frame, donor, marker, digit, border, attribute, stars,
  // icon, logo), so a warning or a PDF disclosure can say which part of the card failed
  const results = resolved.map((r, i) => ({ ...r.result, role: entries[i].role }));
  const failure = sourcesError(results);
  if (failure) throw failure;
  const images = new Map(ids.map((assetId, i) => [assetId, resolved[i].image]));

  const draw = (canvas) => {
    // Setting the size clears the canvas, so it is set only once everything has loaded
    canvas.width = CARD_WIDTH;
    canvas.height = CARD_HEIGHT;
    const ctx = canvas.getContext('2d');
    ctx.clearRect(0, 0, CARD_WIDTH, CARD_HEIGHT);

    // C05 draw order: art, frame, border, Link markers and rating, attribute and stars or header,
    // then the effect-box logo, Pendulum box, text and watermark
    renderArtworkLayer(ctx, artworkImg, model);
    renderFrameLayer(ctx, images.get(plan.frame));
    renderBorderLayer(ctx, plan.border ? images.get(plan.border) : null);
    renderLinkLayer(ctx, plan, images);
    renderIconsLayer(ctx, model, plan, images);
    renderEffectBoxLogoLayer(ctx, plan.logo ? images.get(plan.logo) : null, watermark);
    renderPendulumLayer(ctx, model);
    const bottomRowFreeX = renderTextLayer(ctx, model);
    renderWatermarkLayer(ctx, model, watermark, bottomRowFreeX);
  };
  draw.results = results;
  return draw;
}

let measureCtx = null;

/**
 * The layout a card's choice to print a box without its last lines was made for (see
 * fitApproval): the box's text, geometry, fonts and Shrink choice, hashed (FNV-1a). Any change to
 * them makes it a new layout, which asks again.
 */
function fitSignature(box) {
  const { key: boxKey, text, width, maxHeight, fontFamily, maxSize, minSize, shrink } = box;
  const key = JSON.stringify([boxKey, text ?? '', width, maxHeight, fontFamily, maxSize, minSize, shrink]);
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
  return fittedTextBoxes(model).map((box) => ({ key: box.key, signature: fitSignature(box) }));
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
export async function measureCardText(model) {
  validateCompositionModel(model);
  await ensureFontsLoaded();
  // Not the glyph probe's context: probing a glyph changes that one's font mid-measure
  measureCtx ||= document.createElement('canvas').getContext('2d');
  const ctx = measureCtx;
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
