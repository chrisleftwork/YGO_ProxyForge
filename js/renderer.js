/**
 * 5-Layer HTML5 Canvas Card Renderer
 * Native resolution: 813 x 1185 px (exact 59 x 86 mm ratio)
 * Strictly composes real PNG/WebP assets and official Web Fonts (no geometric fallback shapes).
 */

import {
  getFrameImage,
  getAttributeImage,
  getIconImage,
  getEffectLogoImage,
  loadArtworkImage,
  ensureFontsLoaded,
  isFontLoaded,
  LINK_ARROW_ORDER,
} from './assets.js';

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
    fontFamily: '"YGOEdition", Georgia, serif',
  },
  setCode: {
    rightX: 728,
    // Link frames: end the set code left of the bottom-right Link Arrow
    linkRightX: 664,
    y: 872,
    fontSize: 22,
    fontFamily: '"YGOEdition", Georgia, serif',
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
    bottomFontFamily: '"YGOEdition", Georgia, serif',
    diagonalCenterX: 406.5,
    diagonalCenterY: 525,
    diagonalAngleDeg: -35,
    diagonalFontSize: 34,
    diagonalFontFamily: '"YGOSmallCapsBold", sans-serif',
  },
};

/**
 * Text colors per frame. Frames not listed use dark text everywhere.
 * title: card name; passcode: bottom-left passcode and bottom watermark; setCode: set code.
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

export function getFrameStyle(frameType) {
  return FRAME_STYLES[frameType] || DEFAULT_STYLE;
}

const TITLE_STOPWORDS = new Set([
  // Italian articles, prepositions & conjunctions
  'il', 'lo', 'la', 'i', 'gli', 'le',
  'un', 'uno', 'una',
  'di', 'a', 'da', 'in', 'con', 'su', 'per', 'tra', 'fra',
  'del', 'dello', 'della', 'dei', 'degli', 'delle',
  'al', 'allo', 'alla', 'ai', 'agli', 'alle',
  'dal', 'dallo', 'dalla', 'dai', 'dagli', 'dalle',
  'nel', 'nello', 'nella', 'nei', 'negli', 'nelle',
  'sul', 'sullo', 'sulla', 'sui', 'sugli', 'sulle',
  'col', 'coi', 'e', 'ed', 'o', 'od',
  // English
  'the', 'an', 'of', 'to', 'on', 'at', 'by', 'for', 'from', 'with', 'and', 'or', 'as', 'into', 'onto',
  // French
  'les', 'des', 'du', 'de', 'au', 'aux', 'en', 'dans', 'par', 'pour', 'sur', 'avec', 'et', 'ou',
  // German
  'der', 'die', 'das', 'den', 'dem', 'ein', 'eine', 'einer', 'eines', 'einem', 'einen',
  'und', 'oder', 'im', 'am', 'auf', 'aus', 'bei', 'mit', 'nach', 'von', 'vom', 'zu', 'zum', 'zur', 'für',
  // Portuguese
  'os', 'as', 'um', 'uma', 'uns', 'umas', 'do', 'dos', 'das', 'em', 'no', 'na', 'nos', 'nas',
  'pelo', 'pela', 'para', 'com', 'sem',
]);

const ELIDED_STOPWORDS = new Set([
  'l', 'gl', 'un', 'd', 'c', 's', 'm', 't', 'v',
  'dell', 'all', 'dall', 'nell', 'sull', 'coll', 'quest', 'quell',
]);

const APOSTROPHE_SUFFIXES = new Set(['s', 't', 'm', 'd', 're', 've', 'll']);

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
  for (const ch of text) {
    const spec = ACCENT_MAP[ch];
    if (spec && !isGlyphSupported(primary, ch)) {
      total += ctx.measureText(spec.base).width;
    } else {
      total += ctx.measureText(ch).width;
    }
  }
  return total;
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
 * accented characters missing from the subsetted Web Font.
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
    return;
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
}

/**
 * Splits a card title into uppercase Small Caps runs ({ text, isLarge }).
 * All characters are uppercased; initial letters of words use the larger cap size,
 * while articles and prepositions (IL, LO, LA, DI, DEL, DELL', ...) stay small caps.
 */
function buildSmallCapsSegments(title) {
  const segments = [];
  const tokens = String(title || '').split(/(\s+)/);
  let wordIndex = 0;

  const pushSeg = (text, isLarge) => {
    if (!text) return;
    const prev = segments[segments.length - 1];
    if (prev && prev.isLarge === isLarge) {
      prev.text += text;
    } else {
      segments.push({ text, isLarge });
    }
  };

  for (const token of tokens) {
    if (!token) continue;
    if (/^\s+$/.test(token)) {
      pushSeg(token, false);
      continue;
    }

    const parts = token.split(/([-'’./:\[\]])/);
    for (let i = 0; i < parts.length; i++) {
      const part = parts[i];
      if (!part) continue;

      if (/^[\[\]\/]$/.test(part)) {
        pushSeg(part, true);
        continue;
      }

      if (/^[-'’.:]$/.test(part)) {
        pushSeg(part, false);
        continue;
      }

      const prevDelim = parts[i - 1];
      const nextDelim = parts[i + 1];
      const isElided = (nextDelim === "'" || nextDelim === '’');
      const afterApostrophe = (prevDelim === "'" || prevDelim === '’');
      const alphaCore = part.replace(/^[^a-zA-ZÀ-ÿ0-9]+|[^a-zA-ZÀ-ÿ0-9]+$/g, '').toLowerCase();

      if (!alphaCore) {
        pushSeg(part.toUpperCase(), false);
        continue;
      }

      const isApostropheSuffix = afterApostrophe && APOSTROPHE_SUFFIXES.has(alphaCore);
      const isStopword = isApostropheSuffix || (
        isElided
          ? ELIDED_STOPWORDS.has(alphaCore)
          : (wordIndex > 0 && TITLE_STOPWORDS.has(alphaCore))
      );

      const upperPart = part.toUpperCase();
      if (isStopword) {
        pushSeg(upperPart, false);
      } else {
        const firstLetterIdx = upperPart.search(/[A-ZÀ-Ÿ]/);
        if (firstLetterIdx === -1) {
          pushSeg(upperPart, false);
        } else {
          if (firstLetterIdx > 0) {
            pushSeg(upperPart.slice(0, firstLetterIdx), false);
          }
          pushSeg(upperPart[firstLetterIdx], true);
          if (firstLetterIdx + 1 < upperPart.length) {
            pushSeg(upperPart.slice(firstLetterIdx + 1), false);
          }
        }
      }

      wordIndex++;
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
    return segments.map((seg) => ({ text: seg.text, useSmallFont: !seg.isLarge }));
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
 * Wraps text into lines respecting explicit newlines and maxWidth.
 * Returns { text: string, isLastInParagraph: boolean }[] for justified layout.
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
    let currentLine = words[0] || '';

    for (let i = 1; i < words.length; i++) {
      const testLine = `${currentLine} ${words[i]}`;
      if (measureTextWithAccents(ctx, testLine) <= maxWidth) {
        currentLine = testLine;
      } else {
        lines.push({ text: currentLine, isLastInParagraph: false });
        currentLine = words[i];
      }
    }
    if (currentLine) {
      lines.push({ text: currentLine, isLastInParagraph: true });
    }
  }

  return lines;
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
  const { x, y, width, height } = model?.isPendulum
    ? LAYOUT_CONFIG.pendulumArtwork
    : LAYOUT_CONFIG.artwork;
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
 * Layer 2: Real PNG/WebP card frame overlay.
 */
function renderFrameLayer(ctx, frameImg) {
  if (frameImg) {
    ctx.drawImage(frameImg, 0, 0, CARD_WIDTH, CARD_HEIGHT);
  }
}

/**
 * For a Link model whose Link Rating differs from its number of lit arrows (the rating its
 * frame prints), the arrows of a frame that prints that rating; otherwise null.
 */
function linkRatingDonorArrows(model) {
  if (model.frameType !== 'link') return null;
  const lit = new Set(model.linkArrows || []);
  const arrowCount = LINK_ARROW_ORDER.filter((c) => lit.has(c)).length;
  const rating = Number(model.linkRating);
  if (arrowCount === 0 || !Number.isInteger(rating) || rating === arrowCount) return null;
  if (rating < 1 || rating > LINK_ARROW_ORDER.length) return null;
  return LINK_ARROW_ORDER.slice(0, rating);
}

/**
 * Layer 2b: a Link Rating that differs from the number of arrows. The "LINK-N" digit is part
 * of the frame art, so the digit box is copied from a frame that prints the wanted rating.
 */
function renderLinkRatingLayer(ctx, donorFrameImg) {
  if (!donorFrameImg) return;
  const { x, y, width, height } = LAYOUT_CONFIG.linkRating;
  ctx.save();
  ctx.beginPath();
  ctx.rect(x, y, width, height);
  ctx.clip();
  ctx.drawImage(donorFrameImg, 0, 0, CARD_WIDTH, CARD_HEIGHT);
  ctx.restore();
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
 * Layer 3: Attribute, Level stars (monsters), or Spell/Trap header + icon.
 */
async function renderIconsLayer(ctx, model, attrImg, levelImg, spellTrapIconImg) {
  // Attribute top-right + localized label overlay
  if (attrImg) {
    const cfg = LAYOUT_CONFIG.attribute;
    ctx.drawImage(attrImg, cfg.x, cfg.y, cfg.size, cfg.size);
    renderAttributeLabel(ctx, model.attributeLabel || model.attribute, cfg);
  }

  if (model.cardCategory === 'monster') {
    const isRank = model.levelStyle === 'rank';
    const level = Math.max(0, Math.min(isRank ? 13 : 12, Number(model.level) || 0));
    if (level > 0 && levelImg) {
      const { rightX, y, size, gap } = LAYOUT_CONFIG.level;
      const { leftX } = LAYOUT_CONFIG.rank;
      // Rank stars run from the left, and so can a Dark Synchro's Level stars
      const fromLeft = isRank || model.levelSide === 'left';
      for (let i = 0; i < level; i++) {
        const starX = fromLeft ? leftX + i * (size + gap) : rightX - (i + 1) * size - i * gap;
        ctx.drawImage(levelImg, starX, y, size, size);
      }
    }
  } else if (model.cardCategory === 'skill' || model.cardCategory === 'token') {
    // Skill cards have no attribute, Level or header: the type line goes in the text box.
    // Non-monster Tokens print none of them.
  } else {
    // Spell / Trap header right-aligned under title bar in Small Caps, with optional icon inside brackets
    drawSpellTrapHeader(ctx, model.typeLine, spellTrapIconImg);
  }
}

/**
 * Draws "[ Spell Card (icon) ]" letter by letter so tracking and gaps match the reference cards.
 */
function drawSpellTrapHeader(ctx, typeLine, iconImg) {
  const cfg = LAYOUT_CONFIG.spellTrapHeader;
  const useNative = cfg.nativeSmallCaps && isFontLoaded('YGOSmallCapsBold');
  const weightPrefix = cfg.fontWeight ? `${cfg.fontWeight} ` : '';
  const largeFont = `${weightPrefix}${cfg.fontSize}px ${cfg.fontFamily}`;
  const smallFont = `${weightPrefix}${Math.round(cfg.fontSize * cfg.smallCapsRatio * 10) / 10}px ${cfg.fontFamily}`;

  // Each glyph with the font it needs, keeping Small Caps runs resolved per whole word
  const glyphs = (str) =>
    resolveSmallCapsRuns(buildSmallCapsSegments(str), useNative).flatMap((run) =>
      [...run.text].map((ch) => ({ ch, font: run.useSmallFont ? smallFont : largeFont }))
    );
  const width = (g) => {
    ctx.font = g.font;
    return measureTextWithAccents(ctx, g.ch);
  };
  // Cased as one line, so a preposition stays small ("Carta de Magia"), then split into words
  const words = glyphs(String(typeLine || '').trim().replace(/^\[|\]$/g, ''))
    .reduce((ws, g) => (/\s/.test(g.ch) ? ws.push([]) : ws[ws.length - 1].push(g), ws), [[]])
    .filter((gs) => gs.length);
  const [open] = glyphs('[');
  const [close] = glyphs(']');
  const wordWidth = (gs) => gs.reduce((sum, g) => sum + width(g), 0) + cfg.tracking * (gs.length - 1);

  const wordsW =
    words.reduce((sum, gs) => sum + wordWidth(gs), 0) + (cfg.wordGap + cfg.tracking) * Math.max(0, words.length - 1);
  const tailW = iconImg ? cfg.iconGap + cfg.iconSize + cfg.closingGap : cfg.bracketGap;
  let x = cfg.rightX - (width(open) + cfg.bracketGap + wordsW + tailW + width(close));

  ctx.save();
  ctx.fillStyle = '#111111';
  ctx.textAlign = 'left';
  ctx.textBaseline = 'alphabetic';
  const draw = (g) => {
    ctx.font = g.font;
    fillTextWithAccents(ctx, g.ch, x, cfg.y);
    x += measureTextWithAccents(ctx, g.ch);
  };
  draw(open);
  x += cfg.bracketGap;
  words.forEach((gs, i) => {
    if (i) x += cfg.wordGap + cfg.tracking;
    gs.forEach((g, j) => {
      if (j) x += cfg.tracking;
      draw(g);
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
 * Draws text auto-scaled (largest size from maxSize down to minSize that fits) and justified
 * inside a box. ctx.fillStyle must already be set.
 */
function drawFittedText(ctx, text, x, y, width, maxHeight, fontFamily, maxSize, minSize, lineHeightRatio) {
  ctx.save();
  ctx.textAlign = 'left';
  ctx.textBaseline = 'top';
  let chosenSize = minSize;
  let chosenLines = [];

  for (let size = maxSize; size >= minSize; size--) {
    ctx.font = `${size}px ${fontFamily}`;
    const lines = wrapText(ctx, text, width);
    const lineHeight = size * lineHeightRatio;
    if (lines.length * lineHeight <= maxHeight) {
      chosenSize = size;
      chosenLines = lines;
      break;
    }
    if (size === minSize) {
      chosenSize = size;
      chosenLines = lines;
    }
  }

  ctx.font = `${chosenSize}px ${fontFamily}`;
  const lineHeight = chosenSize * lineHeightRatio;
  for (let i = 0; i < chosenLines.length; i++) {
    const lineY = y + i * lineHeight;
    if (lineY + chosenSize > y + maxHeight + 4) break;
    const lineObj = chosenLines[i];
    if (!lineObj.text) continue;
    if (lineObj.isLastInParagraph) {
      fillTextWithAccents(ctx, lineObj.text, x, lineY);
    } else {
      fillJustifiedLine(ctx, lineObj.text, x, lineY, width, chosenSize);
    }
  }
  ctx.restore();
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
    const box = LAYOUT_CONFIG.effectBox;
    ctx.save();
    ctx.fillStyle = '#111111';
    drawFittedText(
      ctx,
      model.pendDesc,
      cfg.textX,
      cfg.textY,
      cfg.textWidth,
      cfg.textMaxHeight,
      box.descFontFamily,
      cfg.maxFontSize,
      cfg.minFontSize,
      box.lineHeightRatio
    );
    ctx.restore();
  }
}

function renderTextLayer(ctx, model) {
  const style = getFrameStyle(model.frameType);
  const titleColor = style.title;
  const hasTypeLine = model.cardCategory === 'monster' || model.cardCategory === 'skill';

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

  // 2. Monster Type Line (native Small Caps Bold) + Effect/Lore Box (Justified + Auto-Scaling)
  {
    const cfg = LAYOUT_CONFIG.effectBox;
    let cursorY = model.isPendulum ? LAYOUT_CONFIG.pendulum.effectBoxY : cfg.y;
    let availableHeight =
      model.cardCategory === 'monster'
        ? (model.isPendulum ? LAYOUT_CONFIG.pendulum.monsterMaxHeight : cfg.monsterMaxHeight)
        : cfg.spellTrapMaxHeight;

    ctx.save();
    ctx.fillStyle = '#111111';

    if (hasTypeLine) {
      const baselineY = cursorY + Math.round(cfg.typeLineFontSize * 0.78);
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
      const typeOffset = Math.round(cfg.typeLineFontSize * 0.85) + cfg.typeLineGap;
      cursorY += typeOffset;
      availableHeight -= typeOffset;
    }

    const fontFamily = model.isNormalMonster ? cfg.descItalicFontFamily : cfg.descFontFamily;
    drawFittedText(
      ctx,
      model.desc,
      cfg.x,
      cursorY,
      cfg.width,
      availableHeight,
      fontFamily,
      cfg.maxFontSize,
      cfg.minFontSize,
      cfg.lineHeightRatio
    );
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

    if (model.atk !== null) {
      ctx.fillText(String(model.atk), cfg.atkValueX, cfg.y);
    }
    if (model.def !== null) {
      ctx.fillText(String(model.def), cfg.defValueX, cfg.y);
    }
    ctx.restore();
  }

  // 4. Passcode (8 digits bottom-left; Skill cards have none)
  let passcodeEndX = LAYOUT_CONFIG.passcode.x;
  if (model.cardCategory !== 'skill' && model.passcode) {
    const cfg = LAYOUT_CONFIG.passcode;
    ctx.save();
    ctx.font = `${cfg.fontSize}px ${cfg.fontFamily}`;
    ctx.fillStyle = style.passcode;
    ctx.textAlign = 'left';
    ctx.textBaseline = 'alphabetic';
    ctx.fillText(model.passcode, cfg.x, cfg.y);
    passcodeEndX = cfg.x + ctx.measureText(model.passcode).width;
    ctx.restore();
  }

  // 5. Set Code (between artwork bottom-right and effect box top-right).
  // Pendulum frames have no gap there, so it goes on the bottom row after the passcode.
  if (model.setCode) {
    const cfg = LAYOUT_CONFIG.setCode;
    ctx.save();
    ctx.font = `${cfg.fontSize}px ${cfg.fontFamily}`;
    ctx.textBaseline = 'alphabetic';
    if (model.isPendulum) {
      ctx.fillStyle = style.passcode;
      ctx.textAlign = 'left';
      ctx.fillText(model.setCode, passcodeEndX + 24, LAYOUT_CONFIG.passcode.y);
    } else {
      ctx.fillStyle = style.setCode;
      ctx.textAlign = 'right';
      ctx.fillText(model.setCode, model.frameType === 'link' ? cfg.linkRightX : cfg.rightX, cfg.y);
    }
    ctx.restore();
  }
}

/**
 * Layer 5: Customizable Proxy Watermark.
 */
function renderWatermarkLayer(ctx, model, watermark) {
  if (!watermark || watermark.mode === 'none' || !watermark.text) return;
  const cfg = LAYOUT_CONFIG.watermark;
  const isDarkFrame = getFrameStyle(model.frameType).passcode !== '#111111';

  if (watermark.mode === 'bottom') {
    ctx.save();
    ctx.font = `${cfg.bottomFontSize}px ${cfg.bottomFontFamily}`;
    ctx.fillStyle = isDarkFrame ? 'rgba(255,255,255,0.88)' : 'rgba(20,20,20,0.88)';
    ctx.textAlign = 'right';
    ctx.textBaseline = 'alphabetic';
    fillTextWithAccents(ctx, watermark.text, cfg.bottomRightX, cfg.bottomY, 460);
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
    fillTextWithAccents(ctx, watermark.text, 0, 0, 680);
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
 * Renders a complete CardRenderModel onto the given HTMLCanvasElement.
 * @param {HTMLCanvasElement} canvas
 * @param {object} model CardRenderModel
 * @param {{ text: string, mode: 'none' | 'bottom' | 'diagonal', effectLogo?: boolean }} watermark
 */
export async function renderCard(canvas, model, watermark = { text: '', mode: 'none', effectLogo: false }) {
  canvas.width = CARD_WIDTH;
  canvas.height = CARD_HEIGHT;
  const ctx = canvas.getContext('2d');

  await ensureFontsLoaded();

  // Load all required images in parallel
  const [artworkImg, frameImg, attrImg, levelImg, spellTrapIconImg, effectLogoImg] = await Promise.all([
    loadArtworkImage(model.artworkUrl, model.artworkFallbackUrl),
    getFrameImage(model.frameType, model.linkArrows),
    model.attribute ? getAttributeImage(model.attribute) : Promise.resolve(null),
    model.cardCategory === 'monster'
      ? getIconImage(
          model.frameType === 'dark-synchro' ? 'dark-synchro' : model.levelStyle === 'rank' ? 'rank' : 'level'
        )
      : Promise.resolve(null),
    model.spellTrapIcon ? getIconImage(model.spellTrapIcon) : Promise.resolve(null),
    watermark?.effectLogo ? getEffectLogoImage() : Promise.resolve(null),
  ]);
  // Loaded before drawing starts, so each render still draws in one go
  const linkRatingDonor = linkRatingDonorArrows(model);
  const linkRatingImg = linkRatingDonor ? await getFrameImage('link', linkRatingDonor) : null;

  ctx.clearRect(0, 0, CARD_WIDTH, CARD_HEIGHT);

  // 5-Layer Pipeline (+ optional subtle effect-box logo behind text)
  renderArtworkLayer(ctx, artworkImg, model);
  renderFrameLayer(ctx, frameImg);
  renderLinkRatingLayer(ctx, linkRatingImg);
  await renderIconsLayer(ctx, model, attrImg, levelImg, spellTrapIconImg);
  renderEffectBoxLogoLayer(ctx, effectLogoImg, watermark);
  renderPendulumLayer(ctx, model);
  renderTextLayer(ctx, model);
  renderWatermarkLayer(ctx, model, watermark);
}
