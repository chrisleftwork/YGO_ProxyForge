/**
 * C08 v1 typography choices and effect layout policy. Renderers supply their own
 * measured glyph runs; the vertical fit rule and decoded source offsets are
 * independent of the drawing engine.
 */
export const PENDULUM_SIZES = Object.freeze(['large', 'medium', 'small']);
export const NAME_PRESETS = Object.freeze([
  'auto', 'commonB', 'commonW', 'skillDefault', 'skillArial', 'rare',
  'secretGradient', 'secret', 'platinum2', 'ultra', 'ultra2', 'platinum',
  'gold', 'animeRed', 'animeSilver', 'animeGold', 'promo', 'embossGold',
  'embossPlatinum', 'rainbowSecretRare',
]);
export const NAME_PATTERNS = Object.freeze([
  'preset', 'none', 'type1', 'type2', 'type3', 'type4', 'type5', 'type6', 'type7', 'type8', 'type9',
]);
export const NAME_FONTS = Object.freeze(['auto', 'ocg']);
export const NAME_STYLE_FIELDS = Object.freeze(['namePreset', 'namePattern', 'nameFont']);

export const EDITION_LABELS = Object.freeze({
  'first-en': '1st Edition',
  'first-fr': '1ère Édition',
  'first-de': '1\u2006. Auflage',
  'first-it': '1ª Edizione',
  'first-pt': '1ª Edição',
  'first-es': '1ª Edición',
  limited: 'LIMITED EDITION',
  speed: 'SPEED DUEL',
  terminal: 'DUEL TERMINAL',
});
export const EDITION_CHOICES = Object.freeze(['none', ...Object.keys(EDITION_LABELS), 'custom']);

const LEGACY_EDITIONS = Object.freeze({
  '1st Edition': 'first-en',
  'LIMITED EDITION': 'limited',
  'SPEED DUEL': 'speed',
  'DUEL TERMINAL': 'terminal',
});

/** Adapt a runtime preference, before restoring the control. Archive validation is strict. */
export function normalizeEditionChoice(value, { group = false } = {}) {
  if (value == null || value === '') return group ? 'inherit' : 'none';
  if (typeof value === 'string' && Object.hasOwn(LEGACY_EDITIONS, value)) return LEGACY_EDITIONS[value];
  if (EDITION_CHOICES.includes(value) || (group && value === 'inherit')) return value;
  throw new TypeError('Invalid edition choice');
}

export function defaultTypography(editGroupId) {
  return {
    editGroupId,
    pendulumSize: 'large',
    namePreset: 'auto',
    namePattern: 'preset',
    nameFont: 'auto',
    nameOutline: false,
    edition: { choice: 'inherit', custom: '' },
    descSyntax: false,
    pendDescSyntax: false,
    descShrink: false,
    pendDescShrink: false,
  };
}

const FLAGS = ['descSyntax', 'pendDescSyntax', 'descShrink', 'pendDescShrink'];
const GROUP_KEYS = Object.keys(defaultTypography(''));
const LEGACY_GROUP_KEYS = GROUP_KEYS.filter((key) => key !== 'nameOutline');
const ORDINARY_NAME_GROUP_KEYS = GROUP_KEYS.filter((key) => !NAME_STYLE_FIELDS.includes(key));
const isRecord = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const exact = (value, keys) => isRecord(value)
  && Object.keys(value).length === keys.length && keys.every((key) => Object.hasOwn(value, key));
const scalarString = (value) => typeof value === 'string' && !/[\uD800-\uDFFF]/u.test(value);

function validEdition(value, group = false) {
  return exact(value, ['choice', 'custom'])
    && (EDITION_CHOICES.includes(value.choice) || (group && value.choice === 'inherit'))
    && scalarString(value.custom);
}

/**
 * Validate the C08 data object, with C01 group IDs and C06 data supplied by the
 * project join. The archive layer also verifies installed resource requirements.
 * Data from an archive never passes through legacy choice normalization.
 */
export function validateTypographyRecord(data, { editGroupIds, text } = {}) {
  const issues = [];
  const bad = (path, reason, editGroupId) => {
    issues.push(editGroupId === undefined ? { path, reason } : { path, reason, editGroupId });
  };
  if (!exact(data, ['globalEdition', 'byEdit'])) {
    return [{ path: 'data', reason: 'shape' }];
  }
  if (!validEdition(data.globalEdition)) bad('data.globalEdition', 'value');
  if (!Array.isArray(data.byEdit)) {
    bad('data.byEdit', 'type');
    return issues;
  }
  const expected = editGroupIds == null ? null : new Set(editGroupIds);
  const seen = new Set();
  const manual = new Map((Array.isArray(text?.byEdit) ? text.byEdit : [])
    .filter(isRecord).map((row) => [row.editGroupId, row.manual]));
  for (const [index, row] of data.byEdit.entries()) {
    const path = `data.byEdit[${index}]`;
    const ordinaryName = exact(row, ORDINARY_NAME_GROUP_KEYS);
    if (!ordinaryName && !exact(row, GROUP_KEYS) && !exact(row, LEGACY_GROUP_KEYS)) {
      bad(path, 'shape');
      continue;
    }
    const id = row.editGroupId;
    if (!scalarString(id) || !id.trim()) {
      bad(`${path}.editGroupId`, 'value');
      continue;
    }
    if (seen.has(id) || (expected && !expected.has(id))) bad(`${path}.editGroupId`, 'owner', id);
    seen.add(id);
    for (const [field, choices] of [
      ['pendulumSize', PENDULUM_SIZES], ['namePreset', NAME_PRESETS],
      ['namePattern', NAME_PATTERNS], ['nameFont', NAME_FONTS],
    ]) {
      if (ordinaryName && NAME_STYLE_FIELDS.includes(field)) continue;
      if (!choices.includes(row[field])) bad(`${path}.${field}`, 'value', id);
    }
    if (!validEdition(row.edition, true)) bad(`${path}.edition`, 'value', id);
    if (Object.hasOwn(row, 'nameOutline') && typeof row.nameOutline !== 'boolean') {
      bad(`${path}.nameOutline`, 'type', id);
    }
    for (const field of FLAGS) {
      if (typeof row[field] !== 'boolean') bad(`${path}.${field}`, 'type', id);
    }
    for (const key of ['desc', 'pendDesc']) {
      const source = manual.get(id);
      if (row[`${key}Syntax`] === true
        && (!isRecord(source) || !Object.hasOwn(source, key) || !scalarString(source[key]))) {
        bad(`${path}.${key}Syntax`, 'manual-required', id);
      }
    }
  }
  if (expected) {
    for (const id of expected) if (!seen.has(id)) bad('data.byEdit', 'owner-missing', id);
  }
  return issues;
}

/** Resolve only the printed edition; retain both the group and global choices in C08. */
export function resolveEdition(group, global) {
  if (!validEdition(group, true) || !validEdition(global)) throw new TypeError('Invalid edition');
  const { choice, custom } = group.choice === 'inherit' ? global : group;
  const isCustom = choice === 'custom';
  const text = isCustom ? custom : EDITION_LABELS[choice] ?? '';
  const wide = choice === 'speed' || choice === 'terminal';
  const font = wide ? 'edition_wide' : 'edition';
  const stretch = wide ? 1.29 : choice === 'limited' ? 1.11 : choice.startsWith('first-') ? 1.08 : 1;
  let parts = text ? [{ text, font, size: wide ? 29 : 22, rise: 0 }] : [];
  if (choice === 'first-en' || choice === 'first-fr') {
    const raised = choice === 'first-en' ? 'st' : 'ère';
    parts = [
      { text: '1', font, size: 22, rise: 0 },
      { text: raised, font, size: 16, rise: 6 },
      { text: text.slice(1 + raised.length), font, size: 22, rise: 0 },
    ];
  }
  return { choice, text, isCustom, stretch, parts };
}

const whitespace = (text) => /^\p{White_Space}*$/u.test(text);
const ESCAPABLE = new Set(['\\', '<', '>', '[', ']']);

function styledRuns(chars, offset) {
  const runs = [];
  for (const [index, char] of chars.entries()) {
    const prior = runs.at(-1);
    if (prior && prior.bold === char.bold && prior.italic === char.italic) {
      prior.text += char.text;
      prior.end++;
    } else {
      runs.push({
        text: char.text, bold: char.bold, italic: char.italic,
        start: offset + index, end: offset + index + 1,
      });
    }
  }
  return runs;
}

function literalLine(raw, italic, malformed = false) {
  return {
    chars: Array.from(raw, (text) => ({ text, bold: false, italic })),
    grouped: false,
    malformed,
  };
}

/** Parse a logical line atomically. On any invalid token, even escapes stay literal. */
function scanLine(raw, syntax, italic) {
  if (!syntax) return literalLine(raw, italic);
  const chars = [];
  const stack = [];
  const grouped = raw.startsWith('[');
  let closed = false;
  const invalid = () => literalLine(raw, italic, true);
  const append = (text) => chars.push({
    text, bold: stack.includes('b'), italic: italic || stack.includes('i'),
  });
  for (let index = grouped ? 1 : 0; index < raw.length;) {
    const ch = String.fromCodePoint(raw.codePointAt(index));
    if (ch === '\\' && ESCAPABLE.has(raw[index + 1])) {
      append(raw[index + 1]);
      index += 2;
      continue;
    }
    if (ch === '<') {
      const token = /^(<\/?[bi]>)/.exec(raw.slice(index))?.[0];
      if (!token) return invalid();
      const style = token[token.length - 2];
      if (token[1] === '/') {
        if (stack.pop() !== style) return invalid();
      } else {
        if (stack.includes(style)) return invalid();
        stack.push(style);
      }
      index += token.length;
      continue;
    }
    if (ch === ']' && grouped && index === raw.length - 1 && !stack.length) {
      closed = true;
      index++;
      continue;
    }
    if (ch === '[' || ch === ']' || ch === '>') return invalid();
    append(ch);
    index += ch.length;
  }
  if (stack.length || (grouped && (!closed || chars.length === 0))) return invalid();
  return { chars, grouped, malformed: false };
}

/**
 * Decode main or Pendulum effect text only, preserving LF-separated displayed
 * source and Unicode scalar offsets even when tags or escape prefixes disappear.
 */
export function parseEffectText(source, { syntax = false, italic = false } = {}) {
  if (!scalarString(source)) throw new TypeError('Invalid effect text');
  const lines = [];
  const malformedLines = [];
  let offset = 0;
  for (const [index, raw] of source.replace(/\r\n?/g, '\n').split('\n').entries()) {
    const { chars, grouped, malformed } = scanLine(raw, syntax, italic);
    const text = chars.map((char) => char.text).join('');
    lines.push({
      text, grouped, start: offset, end: offset + chars.length,
      runs: styledRuns(chars, offset),
    });
    if (malformed) malformedLines.push(index);
    offset += chars.length + 1;
  }
  return { display: lines.map((line) => line.text).join('\n'), lines, malformedLines };
}

/**
 * Keep marks/variation selectors, emoji modifiers and ZWJ-linked scalars
 * together when breaking a word. A style boundary never becomes a break.
 */
function clusterEnds(chars, start, end) {
  const ends = [];
  let joined = false;
  for (let i = start; i < end; i++) {
    const ch = chars[i].text;
    if (ends.length && (joined || ch === '\u200d' || /[\p{M}\u{1F3FB}-\u{1F3FF}]/u.test(ch))) {
      ends[ends.length - 1] = i + 1;
    }
    else ends.push(i + 1);
    joined = ch === '\u200d';
  }
  return ends;
}

function wordRanges(chars) {
  const words = [];
  for (let index = 0; index < chars.length;) {
    if (whitespace(chars[index].text)) {
      index++;
      continue;
    }
    const start = index++;
    while (index < chars.length && !whitespace(chars[index].text)) index++;
    words.push([start, index]);
  }
  return words;
}

function wrapLine(line, width, size, measureRuns) {
  const chars = line.runs.flatMap((run) => Array.from(run.text, (text) => ({
    text, bold: run.bold, italic: run.italic,
  })));
  const makeRow = (start, end) => {
    const slice = chars.slice(start, end);
    const offset = line.start + start;
    const runs = styledRuns(slice, offset);
    const measure = runs.length ? measureRuns(runs, size) : { advance: 0, left: 0, right: 0 };
    if (!measure || ![measure.advance, measure.left, measure.right].every(Number.isFinite)
      || measure.advance < 0 || measure.left > measure.right) {
      throw new TypeError('Unmeasurable effect text');
    }
    const extent = Math.max(measure.advance, measure.right) - Math.min(0, measure.left);
    if (!Number.isFinite(extent)) throw new TypeError('Unmeasurable effect text');
    const ratio = line.grouped && extent > width ? width / extent : 1;
    return {
      text: slice.map((char) => char.text).join(''),
      start: offset, end: line.start + end, runs, measure, extent,
      grouped: line.grouped, ratio, xOffset: -Math.min(0, measure.left) * ratio,
      isLastInParagraph: false,
    };
  };
  if (line.grouped) return [{ ...makeRow(0, chars.length), isLastInParagraph: true }];

  const words = wordRanges(chars);
  if (!words.length) return [{ ...makeRow(0, 0), isLastInParagraph: true }];

  const rows = [];
  let current = null;
  for (const [start, end] of words) {
    if (current) {
      const candidate = makeRow(current.start - line.start, end);
      if (candidate.extent <= width) {
        current = candidate;
        continue;
      }
      rows.push(current);
    }
    current = makeRow(start, end);
    if (current.extent <= width) continue;

    let pieceStart = start;
    current = null;
    for (const next of clusterEnds(chars, start, end)) {
      let piece = makeRow(pieceStart, next);
      if (current && piece.extent > width) {
        rows.push(current);
        pieceStart = current.end - line.start;
        piece = makeRow(pieceStart, next);
      }
      current = piece;
    }
  }
  rows.push({ ...current, isLastInParagraph: true });
  return rows;
}

export function lineCapacity(height, size, tight = false) {
  return Math.floor(100 * height / ((tight ? 100 : 115) * size));
}

// The selected engine supplies its row spans over the decoded display string.
// Confirm they cover every non-whitespace scalar in order without breaking a
// group or cluster. Blank logical rows each occupy a row up to the final text.
function validRowSpans(spans, lines) {
  if (!Array.isArray(spans) || !spans.every((span) => exact(span, ['start', 'end'])
    && [span.start, span.end].every(Number.isSafeInteger)
    && span.start >= 0 && span.end >= span.start)) return false;
  let next = 0;
  for (const line of lines) {
    if (line.grouped || whitespace(line.text)) {
      const span = spans[next++];
      if (!span || span.start !== line.start || span.end !== (line.grouped ? line.end : line.start)) return false;
      continue;
    }
    const chars = Array.from(line.text, (text) => ({ text }));
    const boundaries = new Set();
    for (const [start, end] of wordRanges(chars)) {
      boundaries.add(start);
      for (const boundary of clusterEnds(chars, start, end)) boundaries.add(boundary);
    }
    let cursor = 0;
    while (next < spans.length && spans[next].start < line.end) {
      const { start, end } = spans[next++];
      const a = start - line.start;
      const b = end - line.start;
      if (a < cursor || b <= a || b > chars.length
        || !boundaries.has(a) || !boundaries.has(b)
        || whitespace(chars[a].text) || whitespace(chars[b - 1].text)
        || !chars.slice(cursor, a).every((ch) => whitespace(ch.text))) return false;
      cursor = b;
    }
    if (!chars.slice(cursor).every((ch) => whitespace(ch.text))) return false;
  }
  return next === spans.length;
}

/**
 * Check a C08 result from the selected engine against its frozen box input.
 * rowSpans is the actual ordered decoded source span of every wrapped row,
 * including omitted rows. The caller separately verifies job/model/engine
 * and identity of that same measured and drawn layout.
 */
export function validTextFitResult(fit, box, rowSpans) {
  const fields = [
    'key', 'size', 'minSize', 'maxSize', 'shrink', 'tight', 'lines', 'shown',
    'lost', 'omitted', 'capacityFull', 'capacityMin', 'omittedRanges',
  ];
  if (!isRecord(box) || !['desc', 'pendDesc'].includes(box.key) || !scalarString(box.text)
    || typeof (box.syntax ?? false) !== 'boolean' || typeof (box.italic ?? false) !== 'boolean'
    || !exact(fit, fields) || fit.key !== box.key || fit.minSize !== box.minSize
    || fit.maxSize !== box.maxSize || fit.shrink !== (box.shrink ?? false)
    || typeof fit.shrink !== 'boolean' || typeof fit.tight !== 'boolean') return false;
  const counts = ['size', 'minSize', 'maxSize', 'lines', 'shown', 'lost', 'omitted', 'capacityFull', 'capacityMin'];
  if (!counts.every((field) => Number.isSafeInteger(fit[field]) && fit[field] >= 0)
    || !Number.isSafeInteger(box.maxHeight) || box.maxHeight <= 0
    || fit.minSize <= 0 || fit.size < fit.minSize || fit.size > fit.maxSize) return false;
  const normal = lineCapacity(box.maxHeight, fit.size);
  const tight = fit.shrink && fit.size === fit.minSize && fit.lines > normal;
  if (fit.tight !== tight || fit.capacityFull !== lineCapacity(box.maxHeight, fit.maxSize)
    || fit.capacityMin !== lineCapacity(box.maxHeight, fit.minSize)
    || fit.shown !== Math.min(fit.lines, lineCapacity(box.maxHeight, fit.size, tight))
    || fit.lost !== fit.lines - fit.shown || (fit.lost > 0 && fit.size !== fit.minSize)
    || (fit.lost === 0) !== (fit.omitted === 0) || !Array.isArray(fit.omittedRanges)) return false;

  const { display, lines } = parseEffectText(box.text, { syntax: box.syntax ?? false, italic: box.italic ?? false });
  while (lines.length && whitespace(lines.at(-1).text)) lines.pop();
  if (!Array.isArray(rowSpans) || rowSpans.length !== fit.lines || !validRowSpans(rowSpans, lines)
    || (!lines.length && fit.size !== fit.maxSize)) return false;
  const chars = Array.from(display);
  let previousEnd = -1;
  let count = 0;
  for (const range of fit.omittedRanges) {
    if (!Array.isArray(range) || range.length !== 2
      || !range.every(Number.isSafeInteger)) return false;
    const [start, end] = range;
    if (start <= previousEnd || start < 0 || end <= start || end > chars.length) return false;
    for (let index = start; index < end; index++) if (whitespace(chars[index])) return false;
    count += end - start;
    previousEnd = end;
  }
  if (count !== fit.omitted) return false;
  if (count) {
    const suffix = chars.slice(fit.omittedRanges[0][0]);
    if (suffix.filter((ch) => !whitespace(ch)).length !== count) return false;
  }
  const expected = omittedRanges(display, rowSpans.slice(fit.shown));
  return expected.length === fit.omittedRanges.length
    && expected.every(([start, end], index) => start === fit.omittedRanges[index][0]
      && end === fit.omittedRanges[index][1]);
}

function omittedRanges(display, rows) {
  const chars = Array.from(display);
  const ranges = [];
  for (const { start, end } of rows) {
    for (let index = start; index < end; index++) {
      if (whitespace(chars[index])) continue;
      const prior = ranges.at(-1);
      if (prior && prior[1] === index) prior[1]++;
      else ranges.push([index, index + 1]);
    }
  }
  return ranges;
}

/**
 * measureRuns(runs, size) returns finite {advance, left, right} ink/advance
 * metrics relative to the run origin (plus any engine-specific painting data).
 * Its selected measurements travel with the rows. Drawing must consume those
 * rows, apply the group ratio and justify only non-final, non-grouped rows.
 */
export function layoutEffectBox(box, measureRuns) {
  const { key, text, width, maxHeight, minSize, maxSize, shrink = false, syntax = false, italic = false } = box;
  if (!['desc', 'pendDesc'].includes(key) || ![width, maxHeight, minSize, maxSize].every(Number.isSafeInteger)
    || width <= 0 || maxHeight <= 0 || minSize <= 0 || maxSize < minSize
    || typeof shrink !== 'boolean' || typeof syntax !== 'boolean' || typeof italic !== 'boolean'
    || typeof measureRuns !== 'function') throw new TypeError('Invalid effect box');
  const parsed = parseEffectText(text, { syntax, italic });
  let rows = [];
  let size = maxSize;
  for (; size >= minSize; size--) {
    rows = parsed.lines.flatMap((line) => wrapLine(line, width, size, measureRuns));
    while (rows.length && whitespace(rows.at(-1).text)) rows.pop();
    if (rows.length <= lineCapacity(maxHeight, size) || size === minSize) break;
  }
  const tight = shrink && size === minSize && rows.length > lineCapacity(maxHeight, size);
  const advanceHundredths = size * (tight ? 100 : 115);
  const shown = Math.min(rows.length, lineCapacity(maxHeight, size, tight));
  if (rows.slice(0, shown).some((row) => !row.grouped && row.extent > width)) {
    throw new TypeError('A visible effect glyph exceeds the box width');
  }
  const omitted = omittedRanges(parsed.display, rows.slice(shown));
  const fit = {
    key, size, minSize, maxSize, shrink, tight, lines: rows.length, shown,
    lost: rows.length - shown,
    omitted: omitted.reduce((count, [start, end]) => count + end - start, 0),
    capacityFull: lineCapacity(maxHeight, maxSize),
    capacityMin: lineCapacity(maxHeight, minSize),
    omittedRanges: omitted,
  };
  return {
    fit, display: parsed.display, malformedLines: parsed.malformedLines, advanceHundredths,
    rowSpans: rows.map(({ start, end }) => ({ start, end })),
    rows: rows.map((row, index) => ({ ...row, yOffset: index * advanceHundredths / 100 })),
  };
}

/*
 * Proposed checked ordinary-role selection. The owner supplies active displayed
 * roles, metric dependencies and a separately reviewed, immutable pure face
 * policy. This path does not discover coverage or open a font.
 */
const ORDINARY_LITERAL_FONTS = Object.freeze({
  legacyTitle: 'font:title',
  typeLine: 'font:type_bold',
  spellTrapHeader: 'font:type_bold',
  statLabel: 'font:type_bold',
  statValue: 'font:type_bold',
  diagonalWatermark: 'font:type_bold',
  passcode: 'font:small_print',
  setCode: 'font:small_print',
  bottomWatermark: 'font:small_print',
  edition: 'font:edition',
  editionWide: 'font:edition_wide',
  pendScaleLeft: 'font:pendulum_scale',
  pendScaleRight: 'font:pendulum_scale',
  attributeLabel: 'font:attribute',
});
const ORDINARY_EFFECT_FONTS = Object.freeze(['font:effect', 'font:lore_italic']);
const ORDINARY_LINK_SYMBOLS = new Set(['●', 'Я', 'Ø', '™', '©', '★', '∞', '☆']);
const ORDINARY_SMALL_CAPS_ROLES = new Set(['legacyTitle', 'typeLine', 'spellTrapHeader']);
export const SMALL_CAPS_ACCENT_STYLE = 'small-caps-scaled-accent';

// The native small-cap faces paint these accents at cap height. The ordinary
// treatment scales a lowercase accent's capital to the small-cap size.
const SMALL_CAPS_ACCENTS = 'àèìòùáéíóúýâêîôûäëïöüÿãõñç';

export function smallCapsAccentCapital(text) {
  if (typeof text !== 'string' || text.length !== 1) return null;
  const lower = text.toLowerCase();
  return SMALL_CAPS_ACCENTS.includes(lower) ? lower.toUpperCase() : null;
}

export function ordinarySmallCapsAccentPaint(role, text) {
  const capital = ORDINARY_SMALL_CAPS_ROLES.has(role) ? smallCapsAccentCapital(text) : null;
  return capital === text ? null : capital;
}

export class OrdinaryTextUnavailable extends Error {
  constructor(role, reason, { start = null, end = null, fontId = null, roleIndex = null } = {}) {
    super('Ordinary text unavailable: ' + role + ' (' + reason + ')');
    this.name = 'OrdinaryTextUnavailable';
    this.detail = Object.freeze({ role, reason, start, end, fontId, roleIndex });
  }
}

function ordinarySpans(input, effect) {
  if (!effect) {
    return [{ chars: literalLine(input.text, false).chars, start: 0 }];
  }
  const { lines } = parseEffectText(input.text, { syntax: input.syntax, italic: input.italic });
  const spans = [];
  for (const line of lines) {
    const chars = line.runs.flatMap((run) => Array.from(run.text, (text) => ({
      text, bold: run.bold, italic: run.italic,
    })));
    if (line.grouped) {
      // Even a trailing grouped blank is measured by the current layout
      // before its row is discarded. Retain that real measurement dependency.
      spans.push({ chars, start: line.start });
      continue;
    }
    const words = wordRanges(chars);
    if (!words.length) continue;
    const boundaries = new Set([0, ...clusterEnds(chars, 0, chars.length)]);
    // The existing word wrapper cannot preserve a cluster crossing a word
    // boundary. Fail until the paired policy for that sequence is reviewed.
    for (const [start, end] of words) {
      if (!boundaries.has(start) || !boundaries.has(end)) {
        throw new OrdinaryTextUnavailable(input.role, 'word-cluster-boundary', {
          start: line.start + start, end: line.start + end,
        });
      }
    }
    const start = words[0][0];
    const end = words.at(-1)[1];
    spans.push({ chars: chars.slice(start, end), start: line.start + start });
  }
  return spans;
}

/**
 * input describes ONE active ordinary text role or metric-only role. Its
 * checked owner decides activation, display normalization and metricFontIds.
 * policy.identity(id) supplies an independently reviewed expected material
 * identity, and policy.candidate(face, cluster) supplies reviewed coverage/
 * style evidence for that exact identity. Both are synchronous and pure.
 */
export function planOrdinaryRole(input, policy) {
  if (!exact(input, ['role', 'text', 'syntax', 'italic', 'metricFontIds'])
    || !scalarString(input.role) || !scalarString(input.text) || typeof input.syntax !== 'boolean'
    || typeof input.italic !== 'boolean' || !Array.isArray(input.metricFontIds)) {
    throw new TypeError('Invalid ordinary role');
  }
  const { role, text, syntax, italic, metricFontIds } = input;
  const policyRevision = policy?.revision;
  const effect = role === 'desc' || role === 'pendDesc';
  const primaryIds = effect ? ORDINARY_EFFECT_FONTS
    : Object.hasOwn(ORDINARY_LITERAL_FONTS, role) ? [ORDINARY_LITERAL_FONTS[role]] : [];
  if (!primaryIds.length || (!effect && (syntax || italic))
    || metricFontIds.some((id) => !primaryIds.includes(id))
    || new Set(metricFontIds).size !== metricFontIds.length
    || !scalarString(policyRevision) || !policyRevision
    || typeof policy.identity !== 'function' || typeof policy.candidate !== 'function') {
    throw new TypeError('Invalid ordinary role or face policy');
  }

  const expected = new Map();
  const required = new Map();
  const identity = (fontId) => {
    if (!expected.has(fontId)) {
      const face = policy.identity(fontId);
      if (!exact(face, ['fontId', 'version', 'path', 'sha256']) || face.fontId !== fontId
        || !scalarString(face.version) || !face.version || !scalarString(face.path) || !face.path
        || typeof face.sha256 !== 'string' || face.sha256.length !== 64 || !/^[0-9a-f]{64}$/.test(face.sha256)) {
        throw new OrdinaryTextUnavailable(role, 'unknown-face-identity', { fontId });
      }
      expected.set(fontId, Object.freeze({ ...face }));
    }
    return expected.get(fontId);
  };
  for (const fontId of metricFontIds) required.set(fontId, identity(fontId));

  const clusters = [];
  for (const span of ordinarySpans(input, effect)) {
    let start = 0;
    for (const end of clusterEnds(span.chars, 0, span.chars.length)) {
      const chars = span.chars.slice(start, end);
      const bold = chars[0].bold;
      const clusterItalic = chars[0].italic;
      const cluster = Object.freeze({
        role, text: chars.map((char) => char.text).join(''),
        start: span.start + start, end: span.start + end, bold, italic: clusterItalic,
      });
      if (chars.some((char) => char.bold !== bold || char.italic !== clusterItalic)) {
        throw new OrdinaryTextUnavailable(role, 'mixed-cluster-style', cluster);
      }
      const primaryId = effect ? (clusterItalic ? ORDINARY_EFFECT_FONTS[1] : ORDINARY_EFFECT_FONTS[0])
        : primaryIds[0];
      const fallbacks = ORDINARY_LINK_SYMBOLS.has(cluster.text)
        ? ['font:link_rating', 'font:ocg'] : ['font:ocg'];
      let selected = null;
      for (const fontId of [primaryId, ...fallbacks]) {
        const face = identity(fontId);
        const evidence = policy.candidate(face, cluster);
        if (exact(evidence, ['state']) && evidence.state === 'missing') continue;
        // A positive repertoire miss is the only reason to consider the next
        // source. Unknown coverage, style or actual source failure is distinct.
        const accentPaint = ordinarySmallCapsAccentPaint(role, cluster.text);
        const equivalent = evidence?.paintText === cluster.text
          || (cluster.text === 'e\u0301' && evidence?.paintText === 'é')
          || (policy === ordinaryFacePolicy && accentPaint !== null
            && evidence?.styleId === SMALL_CAPS_ACCENT_STYLE && evidence.paintText === accentPaint);
        if (!exact(evidence, ['state', 'paintText', 'styleId']) || evidence.state !== 'covered'
          || !equivalent || !scalarString(evidence.styleId) || !evidence.styleId) {
          throw new OrdinaryTextUnavailable(role, 'unknown-coverage-or-style', {
            start: cluster.start, end: cluster.end, fontId,
          });
        }
        required.set(fontId, face);
        selected = Object.freeze({ ...cluster, primaryId, fontId, paintText: evidence.paintText,
          styleId: evidence.styleId });
        break;
      }
      if (!selected) throw new OrdinaryTextUnavailable(role, 'cluster-unavailable', cluster);
      clusters.push(selected);
      start = end;
    }
  }
  if (policy.revision !== policyRevision) throw new TypeError('Changed ordinary face policy');
  return Object.freeze({
    role, text, syntax, italic, policyRevision,
    metricFontIds: Object.freeze([...metricFontIds]),
    clusters: Object.freeze(clusters),
    faces: Object.freeze([...required.values()]),
  });
}

/**
 * Adapt the existing C08 fit search to one previously chosen role plan.
 * The checked renderer binds plan, box, material generation and job/engine
 * before this call and measures/paints the same returned selected runs.
 */
export function layoutPlannedEffectBox(box, plan, measureSelectedRuns) {
  if (!plan || plan.role !== box?.key || !['desc', 'pendDesc'].includes(plan.role)
    || plan.text !== box.text || plan.syntax !== (box.syntax ?? false)
    || plan.italic !== (box.italic ?? false) || typeof measureSelectedRuns !== 'function') {
    throw new TypeError('Mismatched ordinary effect plan');
  }
  const byStart = new Map(plan.clusters.map((cluster) => [cluster.start, cluster]));
  return layoutEffectBox(box, (runs, size) => {
    const start = runs[0].start;
    const end = runs.at(-1).end;
    const selected = [];
    let cursor = start;
    while (cursor < end) {
      const cluster = byStart.get(cursor);
      if (!cluster || cluster.end <= cursor || cluster.end > end) {
        throw new OrdinaryTextUnavailable(plan.role, 'mismatched-measure-span', { start, end });
      }
      selected.push(cluster);
      cursor = cluster.end;
    }
    const chars = selected.flatMap((cluster) => Array.from(cluster.text, (text) => ({
      text, bold: cluster.bold, italic: cluster.italic,
    })));
    const expected = styledRuns(chars, start);
    if (expected.length !== runs.length || expected.some((run, index) =>
      Object.keys(run).some((key) => run[key] !== runs[index]?.[key]))) {
      throw new OrdinaryTextUnavailable(plan.role, 'mismatched-measure-style', { start, end });
    }
    const selectedClusters = Object.freeze(selected);
    const measured = measureSelectedRuns(selectedClusters, size, plan.metricFontIds);
    if (!isRecord(measured)) {
      throw new OrdinaryTextUnavailable(plan.role, 'unmeasurable', { start, end });
    }
    return { ...measured, selectedClusters };
  });
}

/** Plan all active roles of one checked tile in the owner's actual order. */
export function planOrdinaryRoles(inputs, policy) {
  if (!Array.isArray(inputs) || !scalarString(policy?.revision) || !policy.revision
    || typeof policy.identity !== 'function' || typeof policy.candidate !== 'function') {
    throw new TypeError('Invalid ordinary roles or face policy');
  }
  const policyRevision = policy.revision;
  const roles = [];
  const required = new Map();
  for (const [roleIndex, input] of inputs.entries()) {
    let plan;
    try {
      plan = planOrdinaryRole(input, policy);
    } catch (error) {
      if (error instanceof OrdinaryTextUnavailable) {
        throw new OrdinaryTextUnavailable(error.detail.role, error.detail.reason, { ...error.detail, roleIndex });
      }
      throw error;
    }
    if (plan.policyRevision !== policyRevision) throw new TypeError('Changed ordinary face policy');
    for (const face of plan.faces) {
      const prior = required.get(face.fontId);
      if (prior && (prior.version !== face.version || prior.path !== face.path || prior.sha256 !== face.sha256)) {
        throw new OrdinaryTextUnavailable(plan.role, 'conflicting-face-identity', { fontId: face.fontId, roleIndex });
      }
      if (!prior) required.set(face.fontId, face);
    }
    roles.push(plan);
  }
  return Object.freeze({
    policyRevision, roles: Object.freeze(roles), faces: Object.freeze([...required.values()]),
  });
}

// Exact source identities and Unicode cmap ranges. For ordinary primary faces
// sharedRanges is the intersection of all audited eligible Unicode subtables;
// effect/lore each have a single Windows Unicode BMP subtable. otherRanges
// contains the remaining union scalars, whose paired eligibility is unknown.
// Link/OCG retain only independently verified misses, pending a fallback style.
// A source selection still requires the checked renderer's intrinsic style
// contract and later actual material, measurement and paint verification.
const ORDINARY_FACE_FACTS = Object.freeze([
  [
    'font:attribute', 's1-1f055b9',
    'assets/fonts/Attribute-text-StoneSerifITCProBold.OTF',
    'd1c330bc48d7d30861ed9031a299a24184a6001f2c4456917a763e95d6bbbf87',
    [],
    [
      [0x0020, 0x007e], [0x00a0, 0x017e], [0x0192, 0x0192], [0x01fc, 0x01ff],
      [0x0218, 0x021b], [0x02c6, 0x02c7], [0x02c9, 0x02c9], [0x02d8, 0x02dd],
      [0x03a9, 0x03a9], [0x03bc, 0x03bc], [0x03c0, 0x03c0], [0x1e80, 0x1e85],
      [0x1ef2, 0x1ef3], [0x2013, 0x2014], [0x2018, 0x201a], [0x201c, 0x201e],
      [0x2020, 0x2022], [0x2026, 0x2026], [0x2030, 0x2030], [0x2039, 0x203a],
      [0x2044, 0x2044], [0x2070, 0x2070], [0x2074, 0x2079], [0x2080, 0x2089],
      [0x20ac, 0x20ac], [0x2113, 0x2113], [0x2122, 0x2122], [0x2126, 0x2126],
      [0x212e, 0x212e], [0x2153, 0x2154], [0x215b, 0x215e], [0x2202, 0x2202],
      [0x2206, 0x2206], [0x220f, 0x220f], [0x2211, 0x2212], [0x2215, 0x2215],
      [0x2219, 0x221a], [0x221e, 0x221e], [0x222b, 0x222b], [0x2248, 0x2248],
      [0x2260, 0x2260], [0x2264, 0x2265], [0x25ca, 0x25ca], [0xe097, 0xe09f],
      [0xe100, 0xe113], [0xe11e, 0xe127], [0xe134, 0xe143], [0xe22b, 0xe22b],
      [0xe506, 0xe506], [0xe508, 0xe50a], [0xe900, 0xe900], [0xf6c3, 0xf6c3],
      [0xf6dc, 0xf6dc], [0xf724, 0xf724], [0xf730, 0xf739], [0xf7a2, 0xf7a2],
      [0xfb00, 0xfb04], [0xfe5f, 0xfe5f], [0xfe6a, 0xfe6a],
    ],
    [],
  ],
  [
    'font:edition', 's1-1f055b9',
    'assets/fonts/1st-Edition-and-LIMITEDEDITION_font-StoneSerifITCProSemiBd.OTF',
    '3234654b2c17dbdf059cf8cf5bfe51e641ac742f28215f8c641fe23b7217843d',
    [],
    [
      [0x0020, 0x007e], [0x00a0, 0x017e], [0x0192, 0x0192], [0x01fc, 0x01ff],
      [0x0218, 0x021b], [0x02c6, 0x02c7], [0x02c9, 0x02c9], [0x02d8, 0x02dd],
      [0x03a9, 0x03a9], [0x03bc, 0x03bc], [0x03c0, 0x03c0], [0x1e80, 0x1e85],
      [0x1ef2, 0x1ef3], [0x2013, 0x2014], [0x2018, 0x201a], [0x201c, 0x201e],
      [0x2020, 0x2022], [0x2026, 0x2026], [0x2030, 0x2030], [0x2039, 0x203a],
      [0x2044, 0x2044], [0x2070, 0x2070], [0x2074, 0x2079], [0x2080, 0x2089],
      [0x20ac, 0x20ac], [0x2113, 0x2113], [0x2122, 0x2122], [0x2126, 0x2126],
      [0x212e, 0x212e], [0x2153, 0x2154], [0x215b, 0x215e], [0x2202, 0x2202],
      [0x2206, 0x2206], [0x220f, 0x220f], [0x2211, 0x2212], [0x2215, 0x2215],
      [0x2219, 0x221a], [0x221e, 0x221e], [0x222b, 0x222b], [0x2248, 0x2248],
      [0x2260, 0x2260], [0x2264, 0x2265], [0x25ca, 0x25ca], [0xe000, 0xe056],
      [0xe058, 0xe081], [0xe08a, 0xe08d], [0xe08f, 0xe08f], [0xe094, 0xe094],
      [0xe097, 0xe09f], [0xe100, 0xe113], [0xe11e, 0xe127], [0xe134, 0xe143],
      [0xe22b, 0xe22b], [0xe506, 0xe506], [0xe508, 0xe50a], [0xe900, 0xe900],
      [0xf6c3, 0xf6c3], [0xf6dc, 0xf6dc], [0xf724, 0xf724], [0xf730, 0xf739],
      [0xf7a2, 0xf7a2], [0xfb00, 0xfb04], [0xfe5f, 0xfe5f], [0xfe6a, 0xfe6a],
    ],
    [],
  ],
  [
    'font:edition_wide', 's1-1f055b9',
    'assets/fonts/speed-duel-and-DUEL-TERMINAL_FONT-Copperplate-Gothic-Std-31-BC.ttf',
    '2aed484db0dc3145cb5f933acb634b36241abd764b5f3354290eb841b6040329',
    [],
    [
      [0x0020, 0x007e], [0x00a0, 0x00ff], [0x0131, 0x0131], [0x0141, 0x0142],
      [0x0152, 0x0153], [0x0160, 0x0161], [0x0178, 0x0178], [0x017d, 0x017e],
      [0x0192, 0x0192], [0x02c6, 0x02c7], [0x02c9, 0x02c9], [0x02d8, 0x02dd],
      [0x03a9, 0x03a9], [0x03bc, 0x03bc], [0x03c0, 0x03c0], [0x2013, 0x2014],
      [0x2018, 0x201a], [0x201c, 0x201e], [0x2020, 0x2022], [0x2026, 0x2026],
      [0x2030, 0x2030], [0x2039, 0x203a], [0x2044, 0x2044], [0x20ac, 0x20ac],
      [0x2113, 0x2113], [0x2122, 0x2122], [0x2126, 0x2126], [0x212e, 0x212e],
      [0x2202, 0x2202], [0x2206, 0x2206], [0x220f, 0x220f], [0x2211, 0x2212],
      [0x2215, 0x2215], [0x2219, 0x221a], [0x221e, 0x221e], [0x222b, 0x222b],
      [0x2248, 0x2248], [0x2260, 0x2260], [0x2264, 0x2265], [0x25ca, 0x25ca],
      [0xf6f4, 0xf6ff], [0xf721, 0xf721], [0xf726, 0xf726], [0xf73f, 0xf73f],
      [0xf760, 0xf77a], [0xf7a1, 0xf7a1], [0xf7a8, 0xf7a8], [0xf7af, 0xf7af],
      [0xf7b4, 0xf7b4], [0xf7b8, 0xf7b8], [0xf7bf, 0xf7bf], [0xf7e0, 0xf7f6],
      [0xf7f8, 0xf7ff], [0xfb01, 0xfb02],
    ],
    [],
  ],
  [
    'font:effect', 's1-1f055b9',
    'assets/fonts/card-effect.ttf',
    '56e0b4c323c0c0d343f53bb46e9d2aaefd21410cd7d6565e635359b7e50ea0a9',
    [],
    [
      [0x0020, 0x007e], [0x00a0, 0x00ab], [0x00ae, 0x00b0], [0x00b2, 0x00f6],
      [0x00f8, 0x0103], [0x0110, 0x0113], [0x0128, 0x012b], [0x0131, 0x0131],
      [0x0141, 0x0142], [0x014c, 0x014d], [0x0152, 0x0153], [0x0160, 0x0161],
      [0x0168, 0x016b], [0x0178, 0x0178], [0x017d, 0x017e], [0x0192, 0x0192],
      [0x01a0, 0x01a1], [0x01af, 0x01b0], [0x02c6, 0x02c7], [0x02d8, 0x02dd],
      [0x037e, 0x037e], [0x03a9, 0x03a9], [0x03b1, 0x03b2], [0x03bc, 0x03bc],
      [0x1ea0, 0x1ef9], [0x2013, 0x2014], [0x2018, 0x201a], [0x201c, 0x2022],
      [0x2026, 0x2026], [0x2030, 0x2030], [0x2039, 0x203a], [0x20ac, 0x20ac],
      [0x2116, 0x2116], [0x2122, 0x2122], [0x2126, 0x2126], [0x2202, 0x2202],
      [0x2212, 0x2212], [0x2215, 0x2215], [0x22c5, 0x22c5], [0x25cf, 0x25cf],
      [0x30fb, 0x30fb], [0xe000, 0xe002], [0xf8ff, 0xf8ff], [0xfb00, 0xfb04],
    ],
    [],
  ],
  [
    'font:link_rating', 's1-1f055b9',
    'assets/fonts/Link-Scale-rog2_sans_serif_std_b_by_hammerbro101_dd8d7hb.otf',
    'b4f0525d4ecaf8090233ba605fe111459f55b8c8cf98e4c3ad51ed5cde3b6531',
    ['Ɐ', '\u2006'],
    null,
    [],
  ],
  [
    'font:lore_italic', 's1-1f055b9',
    'assets/fonts/card-lore-italic.ttf',
    '432d2e9d936f3a77ac18cff25521f1de81077a1c3510218821bafcb81802411c',
    [],
    [
      [0x0020, 0x007e], [0x0080, 0x0080], [0x00a0, 0x0103], [0x0110, 0x0113],
      [0x0128, 0x012b], [0x0131, 0x0131], [0x0141, 0x0142], [0x014c, 0x014d],
      [0x0152, 0x0153], [0x0160, 0x0161], [0x0168, 0x016b], [0x0178, 0x0178],
      [0x017d, 0x017e], [0x0192, 0x0192], [0x01a0, 0x01a1], [0x01af, 0x01b0],
      [0x02c6, 0x02c7], [0x02c9, 0x02c9], [0x02d8, 0x02dd], [0x03bc, 0x03bc],
      [0x1ea0, 0x1ef9], [0x2013, 0x2014], [0x2018, 0x201a], [0x201c, 0x201e],
      [0x2020, 0x2022], [0x2026, 0x2026], [0x2030, 0x2030], [0x2039, 0x203a],
      [0x2044, 0x2044], [0x20ac, 0x20ac], [0x2122, 0x2122], [0x2212, 0x2212],
      [0x2215, 0x2215], [0x2219, 0x2219], [0xfb01, 0xfb02],
    ],
    [],
  ],
  [
    'font:ocg', 'p06-resources-cba2103cbf66',
    'assets/typography/ocg-df-leisho-3.ttf',
    '01a2ce067b2cdc4abc5363729daab3e40199a866f821295d1d3cdc3883cc9f91',
    ['™', '©', '\u2006'],
    null,
    [],
  ],
  [
    'font:pendulum_scale', 's1-1f055b9',
    'assets/fonts/Pendulum-Scale-text_MatrixBoldSmallCaps.ttf',
    '930cfda339d21b4d6652422f3e63f610a4ff144af550729558da11b2879442d2',
    [],
    [
      [0x0020, 0x007e], [0x00a0, 0x00ac], [0x00ae, 0x00ff], [0x0131, 0x0131],
      [0x0141, 0x0142], [0x0152, 0x0153], [0x0160, 0x0161], [0x0178, 0x0178],
      [0x017d, 0x017e], [0x0192, 0x0192], [0x02c6, 0x02c7], [0x02d8, 0x02dd],
      [0x0394, 0x0394], [0x03a9, 0x03a9], [0x03c0, 0x03c0], [0x2013, 0x2014],
      [0x2018, 0x201a], [0x201c, 0x201e], [0x2020, 0x2022], [0x2026, 0x2026],
      [0x2030, 0x2030], [0x2039, 0x203a], [0x2044, 0x2044], [0x2122, 0x2122],
      [0x2202, 0x2202], [0x220f, 0x220f], [0x2211, 0x2212], [0x221a, 0x221a],
      [0x221e, 0x221e], [0x222b, 0x222b], [0x2248, 0x2248], [0x2260, 0x2260],
      [0x2264, 0x2265], [0x25ca, 0x25ca], [0xf8ff, 0xf8ff], [0xfb01, 0xfb02],
    ],
    [],
  ],
  [
    'font:small_print', 's1-1f055b9',
    'assets/fonts/card-pack-and-serial-and-watermark_fontStoneSerifITCProMedium.OTF',
    '3c466d21efc970f360b29a80238f6f07be868d67fc1760bc33ead5e9a6482206',
    [],
    [
      [0x0020, 0x007e], [0x00a0, 0x017e], [0x0192, 0x0192], [0x01fc, 0x01ff],
      [0x0218, 0x021b], [0x02c6, 0x02c7], [0x02c9, 0x02c9], [0x02d8, 0x02dd],
      [0x03a9, 0x03a9], [0x03bc, 0x03bc], [0x03c0, 0x03c0], [0x1e80, 0x1e85],
      [0x1ef2, 0x1ef3], [0x2013, 0x2014], [0x2018, 0x201a], [0x201c, 0x201e],
      [0x2020, 0x2022], [0x2026, 0x2026], [0x2030, 0x2030], [0x2039, 0x203a],
      [0x2044, 0x2044], [0x2070, 0x2070], [0x2074, 0x2079], [0x2080, 0x2089],
      [0x20ac, 0x20ac], [0x2113, 0x2113], [0x2122, 0x2122], [0x2126, 0x2126],
      [0x212e, 0x212e], [0x2153, 0x2154], [0x215b, 0x215e], [0x2202, 0x2202],
      [0x2206, 0x2206], [0x220f, 0x220f], [0x2211, 0x2212], [0x2215, 0x2215],
      [0x2219, 0x221a], [0x221e, 0x221e], [0x222b, 0x222b], [0x2248, 0x2248],
      [0x2260, 0x2260], [0x2264, 0x2265], [0x25ca, 0x25ca], [0xe000, 0xe056],
      [0xe058, 0xe081], [0xe08a, 0xe08d], [0xe08f, 0xe08f], [0xe094, 0xe094],
      [0xe097, 0xe09f], [0xe100, 0xe113], [0xe11e, 0xe127], [0xe134, 0xe143],
      [0xe22b, 0xe22b], [0xe506, 0xe506], [0xe508, 0xe50a], [0xe900, 0xe900],
      [0xf6c3, 0xf6c3], [0xf6dc, 0xf6dc], [0xf724, 0xf724], [0xf730, 0xf739],
      [0xf7a2, 0xf7a2], [0xfb00, 0xfb04], [0xfe5f, 0xfe5f], [0xfe6a, 0xfe6a],
    ],
    [],
  ],
  [
    'font:title', 's1-1f055b9',
    'assets/fonts/card-title.ttf',
    '6468a5b0b28be7129570c74f39428969a206ef0db08883557c9fca1d0b94ae62',
    ['●', 'Я', 'Ɐ', '★', '☆'],
    [
      [0x0020, 0x007e], [0x00a0, 0x00b0], [0x00b4, 0x00b8], [0x00ba, 0x00bb],
      [0x00bf, 0x00d6], [0x00d8, 0x00ff], [0x0131, 0x0131], [0x0141, 0x0142],
      [0x0152, 0x0153], [0x0178, 0x0178], [0x0192, 0x0192], [0x02c6, 0x02c7],
      [0x02c9, 0x02c9], [0x02d8, 0x02dd], [0x03a9, 0x03a9], [0x03bc, 0x03bc],
      [0x03c0, 0x03c0], [0x2010, 0x2010], [0x2013, 0x2014], [0x2018, 0x201a],
      [0x201c, 0x201e], [0x2020, 0x2022], [0x2026, 0x2026], [0x2030, 0x2030],
      [0x2039, 0x203a], [0x2044, 0x2044], [0x2122, 0x2122], [0x2126, 0x2126],
      [0x2202, 0x2202], [0x2212, 0x2212], [0x2219, 0x2219], [0x221e, 0x221e],
      [0x2264, 0x2265], [0xf000, 0xf002],
    ],
    [
      [0x0100, 0x0103], [0x0110, 0x0113], [0x0128, 0x012b], [0x014c, 0x014d],
      [0x0168, 0x016b], [0x01a0, 0x01a1], [0x01af, 0x01b0], [0x03b1, 0x03b2],
      [0x1ea0, 0x1ef9], [0x201f, 0x201f], [0x2116, 0x2116], [0x30fb, 0x30fb],
    ],
  ],
  [
    'font:type_bold', 's1-1f055b9',
    'assets/fonts/card-type-bold.ttf',
    'bfeba9dacb92f6e2caf1203ddccb4e3cf7cdd3aaf2f8787c6f2e532e2dee8fd3',
    [],
    [
      [0x0020, 0x007e], [0x00a1, 0x00ac], [0x00ae, 0x00ff], [0x0131, 0x0131],
      [0x0141, 0x0142], [0x0152, 0x0153], [0x0160, 0x0161], [0x0178, 0x0178],
      [0x017d, 0x017e], [0x0192, 0x0192], [0x02c6, 0x02c7], [0x02d8, 0x02dd],
      [0x2013, 0x2014], [0x2018, 0x201a], [0x201c, 0x201e], [0x2020, 0x2022],
      [0x2026, 0x2026], [0x2030, 0x2030], [0x2039, 0x203a], [0x2044, 0x2044],
      [0x2122, 0x2122], [0x2212, 0x2212], [0xfb01, 0xfb02],
    ],
    [
      [0x0100, 0x0103], [0x0110, 0x0113], [0x0128, 0x012b], [0x014c, 0x014d],
      [0x0168, 0x016b], [0x01a0, 0x01a1], [0x01af, 0x01b0], [0x1ea0, 0x1ef9],
    ],
  ],
].map(([fontId, version, path, sha256, missingScalars, sharedRanges, otherRanges]) => Object.freeze({
  identity: Object.freeze({ fontId, version, path, sha256 }),
  missingScalars: Object.freeze(missingScalars),
  sharedRanges: sharedRanges === null ? null : Object.freeze(sharedRanges.map(Object.freeze)),
  otherRanges: Object.freeze(otherRanges.map(Object.freeze)),
})));

/**
 * Paired source policy for the reviewed primary-face and effect-stroke contract.
 * Select independently mapped single-scalar paint input. The exact regular
 * effect e + U+0301 cluster may use the verified composed é glyph while its
 * original two-scalar source span stays intact.
 * Precomposed small-cap accents keep their raw span. Lowercase ones use
 * the same intrinsic capital glyph at the small-cap size in both engines.
 * A covered decision here establishes a source/style choice, not engine
 * readiness, measured ink, shaping of a longer sequence or a successful fit.
 */
export const ordinaryFacePolicy = Object.freeze({
  revision: 'p06-ordinary-face-policy-v5',
  identity(fontId) {
    return ORDINARY_FACE_FACTS.find(({ identity }) => identity.fontId === fontId)?.identity ?? null;
  },
  candidate(face, cluster) {
    if (!exact(face, ['fontId', 'version', 'path', 'sha256'])) return { state: 'unknown' };
    const fact = ORDINARY_FACE_FACTS.find(({ identity }) =>
      identity.fontId === face.fontId && identity.version === face.version
      && identity.path === face.path && identity.sha256 === face.sha256);
    if (!fact || !scalarString(cluster?.text)) return { state: 'unknown' };
    const text = cluster.text;
    // The verified effect face lacks U+0301 but paints precomposed é.
    // Keep this exact canonical equivalent in the paint input only.
    const paintText = face.fontId === 'font:effect' && text === 'e\u0301' ? 'é' : text;
    if (Array.from(paintText).length !== 1) {
      return { state: 'unknown' };
    }
    if (fact.missingScalars.includes(paintText)) return { state: 'missing' };
    if (fact.sharedRanges === null) return { state: 'unknown' };

    const codePoint = paintText.codePointAt(0);
    if (!fact.sharedRanges.some(([first, last]) => first <= codePoint && codePoint <= last)) {
      const mappedElsewhere = fact.otherRanges.some(([first, last]) => first <= codePoint && codePoint <= last);
      return { state: mappedElsewhere ? 'unknown' : 'missing' };
    }

    // A mapped control, isolated mark or private-use scalar still needs a
    // reviewed literal paint decision. Preserve the raw span and requested
    // style even when the exact composed effect glyph supplies the paint.
    if (!exact(cluster, ['role', 'text', 'start', 'end', 'bold', 'italic'])
      || !scalarString(cluster.role) || typeof cluster.bold !== 'boolean' || typeof cluster.italic !== 'boolean'
      || !Number.isSafeInteger(cluster.start) || !Number.isSafeInteger(cluster.end)
      || cluster.start < 0 || cluster.end - cluster.start !== Array.from(text).length
      || /[\p{C}\p{M}\p{Zl}\p{Zp}]/u.test(paintText)) {
      return { state: 'unknown' };
    }
    const effect = cluster.role === 'desc' || cluster.role === 'pendDesc';
    // Only the regular intrinsic effect face has reviewed transformed paint.
    // Bold is restricted to literal single-scalar effect-primary coverage.
    if ((cluster.bold && (!effect || text !== paintText))
      || (text !== paintText && (!effect || cluster.italic))) return { state: 'unknown' };
    const primaryId = effect ? ORDINARY_EFFECT_FONTS[cluster.italic ? 1 : 0]
      : !cluster.italic && Object.hasOwn(ORDINARY_LITERAL_FONTS, cluster.role)
        ? ORDINARY_LITERAL_FONTS[cluster.role] : null;
    if (face.fontId !== primaryId) return { state: 'unknown' };
    if (ORDINARY_SMALL_CAPS_ROLES.has(cluster.role) && (codePoint < 0x20 || codePoint > 0x7e)) {
      const capital = smallCapsAccentCapital(text);
      if (capital === null) return { state: 'unknown' };
      if (capital !== text) {
        const scalar = capital.codePointAt(0);
        if (fact.missingScalars.includes(capital) ||
            !fact.sharedRanges.some(([first, last]) => first <= scalar && scalar <= last)) {
          return { state: 'unknown' };
        }
        return { state: 'covered', paintText: capital, styleId: SMALL_CAPS_ACCENT_STYLE };
      }
    }
    return { state: 'covered', paintText,
      styleId: cluster.bold ? 'effect-bold-stroke-1px' : 'intrinsic' };
  },
});
