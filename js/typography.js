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
    edition: { choice: 'inherit', custom: '' },
    descSyntax: false,
    pendDescSyntax: false,
    descShrink: false,
    pendDescShrink: false,
  };
}

const FLAGS = ['descSyntax', 'pendDescSyntax', 'descShrink', 'pendDescShrink'];
const GROUP_KEYS = Object.keys(defaultTypography(''));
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
    if (!exact(row, GROUP_KEYS)) {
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
      if (!choices.includes(row[field])) bad(`${path}.${field}`, 'value', id);
    }
    if (!validEdition(row.edition, true)) bad(`${path}.edition`, 'value', id);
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
