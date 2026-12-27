/**
 * Deck exchange: one loss preview for the two formats other apps read, a .ydk file and a ydke://
 * link. Both carry only ordered passcodes by section.
 *
 * Nothing here touches the page, the network or the deck. projectExchange takes a committed
 * snapshot of the deck and the installed card reference and says, copy by copy, which passcode goes
 * out or why none does; toYdk and toYdke write exactly those passcodes.
 *
 * A card goes out only when the reference itself knows whose its passcode is and that the card is
 * no Token: its name, its printed number and the number it was made from never count.
 */

// Above these another app may refuse the deck; both actions stay allowed
export const SIZE_ADVISORY = { main: 60, extra: 15, side: 15 };

const SECTIONS = ['main', 'extra', 'side'];
const TOKEN_KINDS = ['catalogToken', 'blankMonsterToken', 'blankNonMonsterToken'];
const MAX_PASSCODE = 0xffffffff;
// The longest string a browser can hold, and the most one copy adds to a file: ten digits and a
// line end (a link needs under six characters a copy)
const MAX_TEXT_LENGTH = 2 ** 29 - 24;
const TEXT_PER_COPY = 11;

/**
 * No exchange is possible. `code` is 'reference' (the card data is missing, unreadable or not the
 * expected kind), 'deck' (a copy names no known section or group) or 'too-large'.
 */
export class ExchangeError extends Error {
  constructor(code, message, options) {
    super(message, options);
    this.name = 'ExchangeError';
    this.code = code;
  }
}

const isPasscode = (text) =>
  typeof text === 'string' && /^[1-9]\d{0,9}$/.test(text) && Number(text) <= MAX_PASSCODE;

const isMatch = (found) => found?.match === 'primary' || found?.match === 'alias';

function isReference(reference) {
  const d = reference?.descriptor;
  return (
    d?.contract === 'C02' &&
    d.version === 1 &&
    d.datasetId === 'pf-reference' &&
    typeof d.datasetVersion === 'string' &&
    d.datasetVersion !== '' &&
    /^\d{4}-\d{2}-\d{2}$/.test(d.asOf) &&
    /^[0-9a-f]{64}$/.test(d.sha256) &&
    typeof reference.resolve === 'function' &&
    typeof reference.tokenStatus === 'function'
  );
}

/**
 * The passcode one copy goes out with, as { code, artLost }, or why it goes out with none, as
 * { omitted }. sources: the digits its tile's copies were loaded by.
 */
function choosePasscode(copy, showsToken, sources, reference) {
  const omit = (omitted) => ({ omitted });
  // Where a copy came from never changes, so a custom card or Token stays one however it looks
  if (copy.kind === 'custom') return omit('custom');
  if (TOKEN_KINDS.includes(copy.kind)) return omit('token');
  if (copy.kind !== 'catalog') return omit('unknown-origin');
  if (showsToken) return omit('token');

  const { canonicalId, artworkId } = copy;
  if (!canonicalId) return omit('unresolved');
  const owner = reference.resolve(canonicalId);
  if (owner?.match !== 'primary' || owner.canonicalId !== canonicalId) {
    return omit(owner?.match === 'ambiguous' ? 'ambiguous' : 'unresolved');
  }
  // Asked with the card's own passcode, never with an artwork's
  const status = reference.tokenStatus(canonicalId);
  if (status === 'token') return omit('token');
  if (status !== 'nonToken') return omit('token-unknown');
  // The digits a card was loaded by must be the same card's
  for (const digits of sources) {
    const source = reference.resolve(digits);
    if (source?.match === 'ambiguous') return omit('ambiguous');
    if (!isMatch(source)) return omit('unresolved');
    if (source.canonicalId !== canonicalId) return omit('conflict');
  }

  // A selected ID can be outside the exchange's uint32 range but still have an owner in C02.
  // Resolve it before considering a fallback so a conflict or ambiguity is never rescued.
  if (typeof artworkId === 'string') {
    const art = reference.resolve(artworkId);
    if (art?.match === 'ambiguous') return omit('ambiguous');
    if (isMatch(art) && art.canonicalId !== canonicalId) return omit('conflict');
    if (isPasscode(artworkId) && isMatch(art) && art.artworkId === artworkId) {
      return { code: artworkId };
    }
  }
  if (!isPasscode(canonicalId)) return omit('unsupported');
  // A selected art can be unavailable even when its digits equal the primary (no own image).
  // If no art was selected there is nothing to disclose as lost.
  return { code: canonicalId, artLost: artworkId != null };
}

/**
 * One row per copy, in deck order. An exchange of the snapshot sends the rows with a code.
 *
 * @param {{ copies: object[], editGroups: object }} snapshot the committed deck: copy rows
 *   (copyId, section, tileId, editGroupId, artLinkId, kind, rawPasscode, canonicalId, artworkId)
 *   in deck order and the edit groups by ID
 * @param {object} side what the deck rows do not hold
 * @param {{ descriptor: object, resolve: Function, tokenStatus: Function }} side.c02 the installed
 *   card reference
 * @param {Record<string, string>} [side.labels] the name shown for each tile, by tileId
 * @param {Record<string, string[]>} [side.losses] the edits of each group that stay behind, by
 *   editGroupId, such as 'text', 'upload', 'crop', 'history' or 'style'
 * @param {Set<string>} [side.splitGroups] more groups to report as split off; every group of a
 *   catalog card with no default key is one
 * @param {Set<string>} [side.tokenTiles] the tiles whose card is a Token now, or is drawn as one
 * @returns {{ rows: object[], sections: { main: string[], extra: string[], side: string[] },
 *   totals: { full: object, projected: object }, advisories: object }} rows: { copyId, tileId,
 *   section, label, artworkId, rawPasscode, code, converted, reasons }. converted: the card's own
 *   passcode is sent instead of its chosen artwork's (also listed as the 'art' loss). With a null code, reasons
 *   starts with why: 'custom', 'token', 'token-unknown', 'unresolved', 'ambiguous', 'conflict',
 *   'unsupported' or 'unknown-origin'. Then what is lost: 'art' (the chosen artwork), the group's
 *   edits, 'split' (independent edits), 'link' (artworks kept apart) and 'shared' (edits shared
 *   by copies that come back as different artworks).
 * @throws {ExchangeError}
 */
export function projectExchange(snapshot, { c02, labels = {}, losses = {}, splitGroups, tokenTiles }) {
  const { copies, editGroups } = snapshot;
  if (!isReference(c02)) throw new ExchangeError('reference', 'The card data is not available');
  // Checked before anything is built from the copies
  if (copies.length * TEXT_PER_COPY > MAX_TEXT_LENGTH) {
    throw new ExchangeError('too-large', 'Too many copies to write');
  }
  for (const copy of copies) {
    if (!SECTIONS.includes(copy.section) || !Object.hasOwn(editGroups, copy.editGroupId)) {
      throw new ExchangeError('deck', `Broken deck copy: ${copy.copyId}`);
    }
  }

  // A copy added by a quantity change has no digits of its own: it stands on its tile's
  const sources = new Map();
  for (const { tileId, rawPasscode } of copies) {
    if (!sources.has(tileId)) sources.set(tileId, new Set());
    if (rawPasscode != null) sources.get(tileId).add(rawPasscode);
  }

  let chosen;
  try {
    chosen = copies.map((copy) =>
      choosePasscode(copy, tokenTiles?.has(copy.tileId), sources.get(copy.tileId), c02)
    );
  } catch (cause) {
    throw new ExchangeError('reference', 'The card data could not be read', { cause });
  }

  // Edits shared by copies that go out with different passcodes come back apart
  const codesOfGroup = new Map();
  copies.forEach((copy, i) => {
    const { code } = chosen[i];
    if (!code) return;
    if (!codesOfGroup.has(copy.editGroupId)) codesOfGroup.set(copy.editGroupId, new Set());
    codesOfGroup.get(copy.editGroupId).add(code);
  });

  const sections = { main: [], extra: [], side: [] };
  const totals = { full: { main: 0, extra: 0, side: 0 }, projected: { main: 0, extra: 0, side: 0 } };
  const rows = copies.map((copy, i) => {
    const { code = null, omitted, artLost = false } = chosen[i];
    const group = copy.editGroupId;
    const reasons = omitted ? [omitted] : [];
    if (artLost) reasons.push('art');
    reasons.push(...(losses[group] ?? []));
    const detached = copy.kind === 'catalog' && editGroups[group].defaultKey === null;
    if (splitGroups?.has(group) || (detached && code)) reasons.push('split');
    if (copy.artLinkId != null) reasons.push('link');
    if (code && codesOfGroup.get(group).size > 1) reasons.push('shared');

    totals.full[copy.section]++;
    if (code) {
      totals.projected[copy.section]++;
      sections[copy.section].push(code);
    }
    return {
      copyId: copy.copyId,
      tileId: copy.tileId,
      section: copy.section,
      label: labels[copy.tileId] ?? '',
      artworkId: copy.artworkId ?? null,
      rawPasscode: copy.rawPasscode ?? null,
      code,
      // A real substitution: the card's own passcode stands in for a chosen artwork that cannot go
      // out. How the digits were typed (04031928) or which artwork is sent is no conversion
      converted: Boolean(code) && artLost,
      reasons,
    };
  });

  const advisories = Object.fromEntries(
    SECTIONS.map((s) => [
      s,
      { full: totals.full[s] > SIZE_ADVISORY[s], projected: totals.projected[s] > SIZE_ADVISORY[s] },
    ])
  );
  return { rows, sections, totals, advisories };
}

const isEmpty = ({ sections }) => SECTIONS.every((s) => sections[s].length === 0);

/**
 * A .ydk file (the text is ASCII, so it is the same bytes as UTF-8 without a BOM): the three
 * section lines even when empty, one passcode a line, LF line ends. Null when no card can go out.
 */
export function toYdk(projection) {
  if (isEmpty(projection)) return null;
  const { main, extra, side } = projection.sections;
  const lines = (codes) => codes.map((code) => `${code}\n`).join('');
  return `#main\n${lines(main)}#extra\n${lines(extra)}!side\n${lines(side)}`;
}

// Base64 of the passcodes as little-endian uint32s
function encodeYdkeSection(codes) {
  const bytes = new Uint8Array(codes.length * 4);
  const view = new DataView(bytes.buffer);
  codes.forEach((code, i) => view.setUint32(i * 4, Number(code), true));
  let binary = '';
  for (let start = 0; start < bytes.length; start += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(start, start + 0x8000));
  }
  return btoa(binary);
}

/** ydke://<main>!<extra>!<side>! Null when no card can go out. */
export function toYdke(projection) {
  if (isEmpty(projection)) return null;
  return `ydke://${SECTIONS.map((s) => encodeYdkeSection(projection.sections[s])).join('!')}!`;
}

/**
 * Rows that read the same, joined for the preview, in the order first met. Each keeps the IDs of
 * its copies and tiles. The digits a copy was typed with (rawPasscode) are not shown, so they do not
 * tell rows apart: a tile's copies added later have none.
 */
export function groupRows(rows) {
  const groups = new Map();
  for (const row of rows) {
    const { copyId, tileId, rawPasscode, ...shown } = row;
    const key = JSON.stringify(shown);
    if (!groups.has(key)) groups.set(key, { ...shown, count: 0, copyIds: [], tileIds: [] });
    const group = groups.get(key);
    group.count++;
    group.copyIds.push(copyId);
    if (!group.tileIds.includes(tileId)) group.tileIds.push(tileId);
  }
  return [...groups.values()];
}
