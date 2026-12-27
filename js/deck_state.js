/**
 * Deck state: the committed deck as one ordered list of physical copies (C01 v1 revision 2).
 *
 * Pure data, no page: every change is a function from one deck document to the next, which the
 * app swaps in whole (see js/app.js). A change that is refused throws a DeckStateError and leaves
 * the document it was given as it was. Each accepted change publishes one new revision.
 *
 * A document is
 *   { version: 1, instance, revision, copies, editGroups }
 * - copies: every physical copy, Main first, then Extra, then Side, each section in its own order:
 *   { copyId, section, tileId, editGroupId, artLinkId, kind, rawPasscode, canonicalId, artworkId,
 *     exchangePasscode }. One row is exactly one copy. The copies of one tile agree on everything
 *   but copyId and rawPasscode (each keeps its own raw input).
 * - editGroups: { [editGroupId]: { defaultKey } }. Ordinary catalog additions with the same
 *   resolved card and initial artwork share the group of that default key; a detached (split) or
 *   local group has defaultKey null. The edits themselves are kept by the app under editGroupId.
 * - artLinkId: null for an ordinary tile, else the same opaque ID on two or more distinct tiles of
 *   one catalog card and edit group, each with its own artwork (Duplicate → Add). Only it reserves
 *   artworks; edit groups, sections and the current art never do.
 * - instance: a runtime ID, new for each page or opened project; revision: 0, then one more for
 *   each committed change.
 * IDs are opaque nonempty strings, never derived from an order, a language or a catalog key.
 * exchangePasscode is always null here: it is derived at exchange time (see js/deck_exchange.js).
 */

export const DECK_VERSION = 1;
export const SECTIONS = Object.freeze(['main', 'extra', 'side']);
export const KINDS = Object.freeze([
  'catalog',
  'custom',
  'catalogToken',
  'blankMonsterToken',
  'blankNonMonsterToken',
]);
const CATALOG_KINDS = ['catalog', 'catalogToken'];

/**
 * The most copies a deck can hold. An array cannot be longer than 4,294,967,295, but a deck that
 * size could never be drawn, printed or encoded: this tighter limit is checked before any
 * quantity-sized work (copy rows, sheets, PDF pages, exchange bytes), so a mistyped or pasted
 * quantity is refused at once and the deck stays as it was. It is not a deck-legality rule.
 */
export const MAX_DECK_COPIES = 10000;

/**
 * A refused change. code:
 * - 'quantity': not a positive safe integer
 * - 'capacity': the deck would hold more than MAX_DECK_COPIES copies
 * - 'tile': no such tile; 'section': not a section, or the tile's own section for a move
 * - 'held': the artwork is reserved by a linked tile, or is the source's own (Duplicate)
 * - 'kind': the action does not apply to this card (Duplicate → Add of a local card)
 * - 'invalid': a document that breaks C01 (details.reason says how)
 */
export class DeckStateError extends Error {
  constructor(code, details = {}) {
    super(details.reason ? `${code}: ${details.reason}` : code);
    this.name = 'DeckStateError';
    this.code = code;
    this.details = details;
  }
}

// ---------------------------------------------------------------------------------------------
// IDs

let fallbackCounter = 0;
function randomId() {
  if (globalThis.crypto?.randomUUID) return globalThis.crypto.randomUUID();
  fallbackCounter++;
  return `${Date.now().toString(36)}-${fallbackCounter.toString(36)}-${Math.random().toString(36).slice(2)}`;
}

/** New random IDs for copies, tiles, edit groups and artwork links (the app's default). */
export function randomIds() {
  return {
    copy: () => `c-${randomId()}`,
    tile: () => `t-${randomId()}`,
    group: () => `g-${randomId()}`,
    link: () => `l-${randomId()}`,
  };
}

/** Predictable IDs (c1, t1, g1, l1…, after `prefix`), for fixtures and tests. */
export function sequentialIds(prefix = '') {
  const next = { c: 0, t: 0, g: 0, l: 0 };
  const make = (k) => () => `${prefix}${k}${++next[k]}`;
  return { copy: make('c'), tile: make('t'), group: make('g'), link: make('l') };
}

// ---------------------------------------------------------------------------------------------
// Documents

const freezeCopy = (copy) => Object.freeze({ ...copy, exchangePasscode: null });

function makeDoc(base, copies, editGroups, revision) {
  return Object.freeze({
    version: DECK_VERSION,
    instance: base.instance,
    revision,
    copies: Object.freeze(copies),
    editGroups: Object.freeze(editGroups),
  });
}

/** Copies put in section order, each section keeping its own order. */
function inSectionOrder(copies) {
  return SECTIONS.flatMap((section) => copies.filter((c) => c.section === section));
}

/**
 * The next revision of `doc` with `copies` (any order of sections: each keeps its own order) and
 * `editGroups`. A detached group no copy uses any more is dropped: nothing can reach it again. A
 * group with a default key stays, so the same card added again gets its edits back.
 */
function commit(doc, copies, editGroups = doc.editGroups) {
  const ordered = inSectionOrder(copies).map((c) => (Object.isFrozen(c) ? c : freezeCopy(c)));
  const used = new Set(ordered.map((c) => c.editGroupId));
  const groups = {};
  for (const [id, group] of Object.entries(editGroups)) {
    if (used.has(id) || group.defaultKey !== null) groups[id] = Object.freeze({ ...group });
  }
  return makeDoc(doc, ordered, groups, doc.revision + 1);
}

/** An empty deck at revision 0. instance: a runtime ID (a new one by default). */
export function createDeck({ instance = randomId() } = {}) {
  return makeDoc({ instance }, [], {}, 0);
}

/** The same deck at the next revision (a committed change of a group's edits). */
export function bumpRevision(doc) {
  return makeDoc(doc, [...doc.copies], { ...doc.editGroups }, doc.revision + 1);
}

/** Empties the deck: no copies, no groups (Clear). */
export function clearDeck(doc) {
  return makeDoc(doc, [], {}, doc.revision + 1);
}

// ---------------------------------------------------------------------------------------------
// Views

/**
 * The tiles, by first occurrence (so Main's, then Extra's, then Side's), each with the stable
 * list of its members' copy IDs: { tileId, section, editGroupId, artLinkId, kind, canonicalId,
 * artworkId, copyIds, qty }.
 */
export function tilesOf(doc) {
  const tiles = new Map();
  for (const copy of doc.copies) {
    let tile = tiles.get(copy.tileId);
    if (!tile) {
      const { tileId, section, editGroupId, artLinkId, kind, canonicalId, artworkId } = copy;
      tile = { tileId, section, editGroupId, artLinkId, kind, canonicalId, artworkId, copyIds: [], qty: 0 };
      tiles.set(copy.tileId, tile);
    }
    tile.copyIds.push(copy.copyId);
    tile.qty++;
  }
  return [...tiles.values()];
}

/** One tile (see tilesOf), or null. */
export function tileOf(doc, tileId) {
  return tilesOf(doc).find((tile) => tile.tileId === tileId) ?? null;
}

/**
 * The copies in order as runs of one tile: { tileId, section, copyIds }. Drawing, printing and
 * exchange follow these, so the order of the copies is kept even where a tile's members are not
 * next to each other (a restored deck can hold such a tile).
 */
export function runsOf(doc) {
  const runs = [];
  for (const copy of doc.copies) {
    const last = runs[runs.length - 1];
    if (last && last.tileId === copy.tileId) last.copyIds.push(copy.copyId);
    else runs.push({ tileId: copy.tileId, section: copy.section, copyIds: [copy.copyId] });
  }
  return runs;
}

/** Copies per section: { main, extra, side, total }. */
export function sectionTotals(doc) {
  const totals = { main: 0, extra: 0, side: 0, total: doc.copies.length };
  for (const copy of doc.copies) totals[copy.section]++;
  return totals;
}

/**
 * The artwork IDs a tile may not show: those of the other distinct tiles that share its non-null
 * artwork link, in any section. Empty for an ordinary tile (null link).
 */
export function heldArtworks(doc, tileId) {
  const tile = tileOf(doc, tileId);
  const held = new Set();
  if (!tile || tile.artLinkId === null) return held;
  for (const other of tilesOf(doc)) {
    if (other.tileId !== tileId && other.artLinkId === tile.artLinkId && other.artworkId !== null) {
      held.add(other.artworkId);
    }
  }
  return held;
}

/**
 * Where an addition goes: its explicit section, else Extra for a Fusion, Link, Xyz, Synchro, Dark
 * Synchro or Skill card (Pendulum hybrids included), else `destination` ('main' or 'side'). Ritual,
 * ordinary Pendulum and Token cards follow the destination. Decided once, when the card is added.
 * @param {{ explicit?: string|null, type?: string, frameType?: string }} card
 */
export function classifySection({ explicit = null, type = '', frameType = '' } = {}, destination = 'main') {
  if (SECTIONS.includes(explicit)) return explicit;
  const frame = String(frameType || '').toLowerCase();
  const words = String(type || '').toLowerCase();
  const extraFrame = /(^|[-_])(fusion|synchro|xyz|link|skill)([-_]|$)/.test(frame) || frame === 'dark-synchro';
  const extraType = /\b(fusion|synchro|xyz|link|skill)\b/.test(words);
  if (extraFrame || extraType) return 'extra';
  return destination === 'side' ? 'side' : 'main';
}

// ---------------------------------------------------------------------------------------------
// Checks before any quantity-sized work

const isQuantity = (n) => Number.isSafeInteger(n) && n >= 1;

/** Throws 'quantity' unless n is a positive safe integer. */
export function checkQuantity(n) {
  if (!isQuantity(n)) throw new DeckStateError('quantity', { value: n });
}

/** Throws 'capacity' when a deck of `total` copies would be over MAX_DECK_COPIES. */
export function checkCapacity(total) {
  if (!Number.isSafeInteger(total) || total > MAX_DECK_COPIES) {
    throw new DeckStateError('capacity', { total, max: MAX_DECK_COPIES });
  }
}

function tileOrThrow(doc, tileId) {
  const tile = tileOf(doc, tileId);
  if (!tile) throw new DeckStateError('tile', { tileId });
  return tile;
}

function sectionOrThrow(section) {
  if (!SECTIONS.includes(section)) throw new DeckStateError('section', { section });
}

// ---------------------------------------------------------------------------------------------
// Additions

/**
 * The group a new ordinary tile joins: the one with its default key, else a new one (null key
 * for a local or unresolved card, which never shares).
 */
function groupFor(groups, defaultKey, ids) {
  if (defaultKey !== null) {
    const found = Object.entries(groups).find(([, g]) => g.defaultKey === defaultKey);
    if (found) return found[0];
  }
  const id = ids.group();
  groups[id] = { defaultKey };
  return id;
}

function checkSpec(spec) {
  sectionOrThrow(spec.section);
  if (!KINDS.includes(spec.kind)) throw new DeckStateError('invalid', { reason: 'kind', kind: spec.kind });
  checkQuantity(spec.qty);
}

/**
 * The default sharing key of an ordinary catalog addition: its resolved card and initial artwork.
 * Null for local cards and unresolved ones (they never share).
 */
export function defaultKeyOf({ kind, canonicalId, artworkId }) {
  if (!CATALOG_KINDS.includes(kind) || canonicalId === null || canonicalId === undefined) return null;
  return `${canonicalId}:${artworkId ?? ''}`;
}

/** The copies of new tiles (see appendTiles), with their tile IDs; groups get the new groups. */
function buildTiles(specs, groups, ids) {
  const copies = [];
  const tileIds = [];
  for (const spec of specs) {
    const tileId = ids.tile();
    tileIds.push(tileId);
    const defaultKey = spec.defaultKey !== undefined ? spec.defaultKey : defaultKeyOf(spec);
    const editGroupId = spec.editGroupId ?? groupFor(groups, defaultKey, ids);
    if (!groups[editGroupId]) groups[editGroupId] = { defaultKey: null };
    for (let i = 0; i < spec.qty; i++) {
      copies.push({
        copyId: ids.copy(),
        section: spec.section,
        tileId,
        editGroupId,
        artLinkId: null,
        kind: spec.kind,
        rawPasscode: spec.raws?.length === spec.qty ? spec.raws[i] ?? null : spec.rawPasscode ?? null,
        canonicalId: spec.canonicalId ?? null,
        artworkId: spec.artworkId ?? null,
      });
    }
  }
  return { copies, tileIds };
}

/**
 * Adds new ordinary tiles at the end of their sections (Add, a made-here card, a blank Token).
 * specs: [{ section, kind, canonicalId, artworkId, rawPasscode, raws?, qty, defaultKey?, editGroupId? }]
 * (raws: each member's own raw input, when there is one per copy).
 * Each new tile has a null artwork link and joins the group of its default key (see defaultKeyOf)
 * unless editGroupId names one. Every quantity and the new total are checked before any copy is
 * made.
 * after: a tile ID; new tiles in that tile's section go right after it instead of at the end
 * (a custom copy made from a tile).
 * @returns {{ doc, tileIds: string[] }}
 */
export function appendTiles(doc, specs, ids = randomIds(), { after = null } = {}) {
  specs.forEach(checkSpec);
  checkCapacity(specs.reduce((sum, s) => sum + s.qty, doc.copies.length));
  const groups = { ...doc.editGroups };
  const { copies, tileIds } = buildTiles(specs, groups, ids);
  const anchor = after === null ? null : tileOf(doc, after);
  if (!anchor) return { doc: commit(doc, [...doc.copies, ...copies], groups), tileIds };
  const lastId = anchor.copyIds[anchor.copyIds.length - 1];
  const at = doc.copies.findIndex((c) => c.copyId === lastId) + 1;
  const near = copies.filter((c) => c.section === anchor.section);
  const far = copies.filter((c) => c.section !== anchor.section);
  const ordered = [...doc.copies.slice(0, at), ...near, ...doc.copies.slice(at), ...far];
  return { doc: commit(doc, ordered, groups), tileIds };
}

/**
 * Replaces the deck's imported tiles with new ones (Replace). The tiles `retain` keeps (local
 * custom cards and blank Tokens) stay in their sections after the incoming ones, as they were.
 * New tiles join groups by default key, so matching edits are kept; detached groups never join.
 * @param {(tile: object) => boolean} retain
 * @returns {{ doc, tileIds: string[], removedTileIds: string[] }}
 */
export function replaceImported(doc, specs, ids = randomIds(), retain = (tile) => !CATALOG_KINDS.includes(tile.kind)) {
  specs.forEach(checkSpec);
  const tiles = tilesOf(doc);
  const kept = new Set(tiles.filter(retain).map((t) => t.tileId));
  const keptCopies = doc.copies.filter((c) => kept.has(c.tileId));
  checkCapacity(specs.reduce((sum, s) => sum + s.qty, keptCopies.length));
  const groups = { ...doc.editGroups };
  const { copies, tileIds } = buildTiles(specs, groups, ids);
  const next = commit(doc, [...copies, ...keptCopies], groups);
  return {
    doc: clearSingletonLinks(next),
    tileIds,
    removedTileIds: tiles.filter((t) => !kept.has(t.tileId)).map((t) => t.tileId),
  };
}

// ---------------------------------------------------------------------------------------------
// Links

/**
 * The same document with the artwork link of any tile that is the last of its link cleared (a
 * link joins two or more distinct tiles). Same revision: part of the change that left it alone.
 */
function clearSingletonLinks(doc) {
  const tilesPerLink = new Map();
  for (const copy of doc.copies) {
    if (copy.artLinkId === null) continue;
    const tiles = tilesPerLink.get(copy.artLinkId) ?? new Set();
    tiles.add(copy.tileId);
    tilesPerLink.set(copy.artLinkId, tiles);
  }
  const lone = new Set([...tilesPerLink].filter(([, tiles]) => tiles.size < 2).map(([link]) => link));
  if (lone.size === 0) return doc;
  const copies = doc.copies.map((c) => (lone.has(c.artLinkId) ? freezeCopy({ ...c, artLinkId: null }) : c));
  return makeDoc(doc, copies, { ...doc.editGroups }, doc.revision);
}

// ---------------------------------------------------------------------------------------------
// Quantity, removal, move

/**
 * Sets a tile's quantity: new copies (fresh IDs, the tile's group and link, no raw input of their
 * own) go right after its last member; fewer drops its trailing members. The same quantity
 * changes nothing (the same document comes back).
 * @returns {{ doc, added: string[], removed: string[] }}
 */
export function setQuantity(doc, tileId, qty, ids = randomIds()) {
  return setQuantities(doc, [{ tileId, qty }], ids);
}

/**
 * Sets several distinct tiles' quantities in one revision. Validate the complete final count
 * before asking for any IDs: a decrease can balance a growth even when it is listed later.
 * New and removed copy IDs are reported in change order; retained copies keep their positions.
 * The caller supplies an operation-local ID source if its own reservations must be transactional.
 * @returns {{ doc, added: string[], removed: string[] }}
 */
export function setQuantities(doc, changes, ids = randomIds()) {
  const byTile = new Map(tilesOf(doc).map((tile) => [tile.tileId, tile]));
  const targets = new Map();
  let unchanged = doc.copies.length;
  for (const { tileId, qty } of changes) {
    checkQuantity(qty);
    const tile = byTile.get(tileId);
    if (!tile) throw new DeckStateError('tile', { tileId });
    if (targets.has(tileId)) {
      throw new DeckStateError('invalid', { reason: 'quantity-duplicate', tileId });
    }
    targets.set(tileId, { tile, qty });
    unchanged -= tile.qty;
  }
  const total = [...targets.values()].reduce((sum, { qty }) => sum + qty, unchanged);
  checkCapacity(total);
  if ([...targets.values()].every(({ tile, qty }) => qty === tile.qty)) {
    return { doc, added: [], removed: [] };
  }

  const byCopy = new Map(doc.copies.map((copy) => [copy.copyId, copy]));
  // Include even the IDs retired by this candidate, and all IDs held by its other owners.
  const reserved = new Set(Object.keys(doc.editGroups));
  for (const copy of doc.copies) {
    reserved.add(copy.copyId).add(copy.tileId).add(copy.editGroupId).add(copy.artLinkId);
  }
  const added = [];
  const removed = [];
  const after = new Map();
  for (const { tile, qty } of targets.values()) {
    if (qty < tile.qty) {
      removed.push(...tile.copyIds.slice(qty));
    } else if (qty > tile.qty) {
      const lastId = tile.copyIds[tile.qty - 1];
      const model = byCopy.get(lastId);
      const fresh = [];
      for (let i = tile.qty; i < qty; i++) {
        const copyId = ids.copy();
        if (!isId(copyId) || reserved.has(copyId)) {
          throw new DeckStateError('invalid', { reason: 'copy-id', copyId });
        }
        reserved.add(copyId);
        added.push(copyId);
        fresh.push({ ...model, copyId, rawPasscode: null });
      }
      after.set(lastId, fresh);
    }
  }
  const gone = new Set(removed);
  const copies = [];
  for (const copy of doc.copies) {
    if (!gone.has(copy.copyId)) copies.push(copy);
    if (after.has(copy.copyId)) copies.push(...after.get(copy.copyId));
  }
  return { doc: commit(doc, copies), added, removed };
}

/**
 * Removes a tile and all its copies. A tile that was the last but one of its artwork link leaves
 * the other alone in it: that one's link is cleared in the same revision.
 */
export function removeTile(doc, tileId) {
  tileOrThrow(doc, tileId);
  return { doc: clearSingletonLinks(commit(doc, doc.copies.filter((c) => c.tileId !== tileId))) };
}

/**
 * Moves a tile to another section, at its end. part 'whole' moves every copy and keeps the tile,
 * its ID and its link. part 'last' moves the last member alone (of a tile of two or more): it
 * becomes a new tile there with the same group, artwork and copy ID and a null link (it repeats
 * the source's artwork); the source keeps its ID and link. Copies never merge on arrival.
 * @returns {{ doc, tileId: string, copyIds: string[] }} the tile that arrived and its copies
 */
export function moveTile(doc, tileId, toSection, part = 'whole', ids = randomIds()) {
  sectionOrThrow(toSection);
  const tile = tileOrThrow(doc, tileId);
  if (tile.section === toSection) throw new DeckStateError('section', { section: toSection, reason: 'same' });
  const whole = part === 'whole' || tile.qty === 1;
  const moving = new Set(whole ? tile.copyIds : tile.copyIds.slice(-1));
  const arrivedTile = whole ? tileId : ids.tile();
  const stay = doc.copies.filter((c) => !moving.has(c.copyId));
  const moved = doc.copies
    .filter((c) => moving.has(c.copyId))
    .map((c) => ({
      ...c,
      section: toSection,
      tileId: arrivedTile,
      artLinkId: whole ? c.artLinkId : null,
    }));
  return { doc: commit(doc, [...stay, ...moved]), tileId: arrivedTile, copyIds: [...moving] };
}

// ---------------------------------------------------------------------------------------------
// Split and duplicate

/**
 * Splits a tile's last member off to edit it alone (committed on the editor's Save): the copy
 * keeps its ID, section, position, origin, passcodes and artwork, and becomes a new tile with a
 * new detached edit group (defaultKey null) and a null artwork link. The quantity does not change.
 * A one-member tile is replaced by the new one; if that leaves its link with one tile, that link
 * is cleared too. The app copies the source group's edits to the new group.
 * @returns {{ doc, copyId, tileId, editGroupId, sourceGroupId }}
 */
export function splitCopy(doc, tileId, ids = randomIds()) {
  const tile = tileOrThrow(doc, tileId);
  const copyId = tile.copyIds[tile.copyIds.length - 1];
  const newTile = ids.tile();
  const editGroupId = ids.group();
  const groups = { ...doc.editGroups, [editGroupId]: { defaultKey: null } };
  const copies = doc.copies.map((c) =>
    c.copyId === copyId ? { ...c, tileId: newTile, editGroupId, artLinkId: null } : c
  );
  return {
    doc: clearSingletonLinks(commit(doc, copies, groups)),
    copyId,
    tileId: newTile,
    editGroupId,
    sourceGroupId: tile.editGroupId,
  };
}

/**
 * Duplicate → Add: one new copy of a resolved catalog tile, on a new tile right after the source
 * in its section, with the same origin, card and edit group and the artwork chosen. The two share
 * the source's artwork link, or a new one given to both (and to no other tile). The artwork must
 * be another than the source's and not reserved by its link (see heldArtworks).
 * @returns {{ doc, tileId, copyId, artLinkId }}
 */
export function duplicateAdd(doc, sourceTileId, artworkId, ids = randomIds()) {
  const source = tileOrThrow(doc, sourceTileId);
  if (!CATALOG_KINDS.includes(source.kind) || source.canonicalId === null) {
    throw new DeckStateError('kind', { tileId: sourceTileId });
  }
  if (artworkId === null || artworkId === source.artworkId || heldArtworks(doc, sourceTileId).has(artworkId)) {
    throw new DeckStateError('held', { artworkId });
  }
  checkCapacity(doc.copies.length + 1);
  const artLinkId = source.artLinkId ?? ids.link();
  const tileId = ids.tile();
  const copyId = ids.copy();
  const lastId = source.copyIds[source.copyIds.length - 1];
  const copies = [];
  for (const c of doc.copies) {
    copies.push(c.tileId === sourceTileId && c.artLinkId !== artLinkId ? { ...c, artLinkId } : c);
    if (c.copyId === lastId) {
      copies.push({ ...c, copyId, tileId, artLinkId, artworkId, rawPasscode: null });
    }
  }
  return { doc: commit(doc, copies), tileId, copyId, artLinkId };
}

/**
 * Shows another catalog artwork on a tile (its own base; the edit group keeps its default key). A
 * linked tile cannot take an artwork its link reserves.
 */
export function setTileArtwork(doc, tileId, artworkId) {
  const tile = tileOrThrow(doc, tileId);
  if (artworkId === tile.artworkId) return { doc };
  // A tile in an artwork link always shows one of its card's artworks (C01 AR-01)
  if (artworkId === null && tile.artLinkId !== null) throw new DeckStateError('held', { artworkId });
  if (artworkId !== null && heldArtworks(doc, tileId).has(artworkId)) {
    throw new DeckStateError('held', { artworkId });
  }
  return { doc: commit(doc, doc.copies.map((c) => (c.tileId === tileId ? { ...c, artworkId } : c))) };
}

// ---------------------------------------------------------------------------------------------
// Validation, restore and snapshots

const isId = (v) => typeof v === 'string' && v.trim() !== '';
const isDecimalOrNull = (v) => v === null || (typeof v === 'string' && /^\d+$/.test(v));
// A catalog card or artwork ID: decimal digits without leading zeros (only rawPasscode keeps them)
const isCatalogIdOrNull = (v) => v === null || (typeof v === 'string' && /^[1-9]\d*$/.test(v));

/**
 * Throws DeckStateError('invalid', { reason, … }) unless `data` is a complete, coherent C01 deck:
 * version 1, unique copy IDs, sections in order, each tile's members agreeing, every group
 * known, unique default keys, and every non-null artwork link joining two or more distinct tiles
 * of one catalog card, kind and group, each with its own non-null artwork.
 */
export function validateDeck(data) {
  const fail = (reason, extra = {}) => {
    throw new DeckStateError('invalid', { reason, ...extra });
  };
  if (!data || typeof data !== 'object') fail('not-a-deck');
  if (data.version !== DECK_VERSION) fail('version', { version: data.version });
  if (!Array.isArray(data.copies)) fail('copies');
  if (!data.editGroups || typeof data.editGroups !== 'object') fail('editGroups');
  if (data.copies.length > MAX_DECK_COPIES) fail('capacity');

  const keys = new Set();
  for (const [id, group] of Object.entries(data.editGroups)) {
    if (!isId(id) || !group || typeof group !== 'object') fail('group', { editGroupId: id });
    const key = group.defaultKey;
    if (key !== null && !isId(key)) fail('group-key', { editGroupId: id });
    if (key !== null && keys.has(key)) fail('group-key-duplicate', { editGroupId: id });
    if (key !== null) keys.add(key);
  }

  const seen = new Set();
  const tiles = new Map();
  let sectionAt = 0;
  for (const copy of data.copies) {
    if (!copy || typeof copy !== 'object') fail('copy');
    const { copyId, section, tileId, editGroupId, artLinkId, kind } = copy;
    if (!isId(copyId) || seen.has(copyId)) fail('copy-id', { copyId });
    seen.add(copyId);
    const at = SECTIONS.indexOf(section);
    if (at < 0) fail('section', { copyId });
    if (at < sectionAt) fail('section-order', { copyId });
    sectionAt = at;
    if (!isId(tileId)) fail('tile-id', { copyId });
    if (!isId(editGroupId) || !Object.hasOwn(data.editGroups, editGroupId)) fail('group-ref', { copyId });
    if (artLinkId !== null && !isId(artLinkId)) fail('link-id', { copyId });
    if (!KINDS.includes(kind)) fail('kind', { copyId });
    // Each identity field is required (null when absent), never left out
    for (const field of ['rawPasscode', 'canonicalId', 'artworkId']) {
      if (!Object.hasOwn(copy, field)) fail(field, { copyId });
    }
    if (!isDecimalOrNull(copy.rawPasscode)) fail('rawPasscode', { copyId });
    if (!isCatalogIdOrNull(copy.canonicalId)) fail('canonicalId', { copyId });
    if (!isCatalogIdOrNull(copy.artworkId)) fail('artworkId', { copyId });
    if (copy.exchangePasscode !== null && copy.exchangePasscode !== undefined) {
      const n = Number(copy.exchangePasscode);
      if (!isDecimalOrNull(copy.exchangePasscode) || n < 1 || n > 4294967295) fail('exchangePasscode', { copyId });
    }
    const facts = [section, editGroupId, artLinkId, kind, copy.canonicalId ?? null, copy.artworkId ?? null];
    const tile = tiles.get(tileId);
    if (!tile) tiles.set(tileId, facts);
    else if (facts.some((v, i) => v !== tile[i])) fail('tile-members', { tileId });
  }

  // One edit group is one card's editable state: every tile of a group has the same origin and
  // catalog identity, and a group's default sharing key names that card (local and unresolved
  // groups have none). A made-here card carries no catalog identity of its own.
  const groupFacts = new Map();
  for (const [tileId, [, group, , kind, canonicalId, artworkId]] of tiles) {
    if (!CATALOG_KINDS.includes(kind) && (canonicalId !== null || artworkId !== null)) fail('local-identity', { tileId });
    const seenGroup = groupFacts.get(group);
    if (!seenGroup) groupFacts.set(group, { kind, canonicalId });
    else if (seenGroup.kind !== kind || seenGroup.canonicalId !== canonicalId) fail('group-members', { editGroupId: group });
  }
  for (const [group, { kind, canonicalId }] of groupFacts) {
    const key = data.editGroups[group].defaultKey;
    if (key === null || key === undefined) continue;
    if (!CATALOG_KINDS.includes(kind) || canonicalId === null || !String(key).startsWith(`${canonicalId}:`)) {
      fail('group-key', { editGroupId: group });
    }
  }

  const links = new Map();
  for (const [tileId, [, group, link, kind, canonicalId, artworkId]] of tiles) {
    if (link === null) continue;
    const tilesOfLink = links.get(link) ?? [];
    tilesOfLink.push({ tileId, group, kind, canonicalId, artworkId });
    links.set(link, tilesOfLink);
  }
  for (const [link, linked] of links) {
    if (linked.length < 2) fail('link-singleton', { artLinkId: link });
    const [first] = linked;
    if (!CATALOG_KINDS.includes(first.kind) || first.canonicalId === null) fail('link-origin', { artLinkId: link });
    const arts = new Set();
    for (const t of linked) {
      if (t.kind !== first.kind || t.canonicalId !== first.canonicalId || t.group !== first.group) {
        fail('link-mixed', { artLinkId: link });
      }
      if (t.artworkId === null || arts.has(t.artworkId)) fail('link-artwork', { artLinkId: link });
      arts.add(t.artworkId);
    }
  }
}

/**
 * A deck from saved data (a project): validated whole first (see validateDeck), with the same
 * copy, tile, group and link IDs, a new runtime instance and revision 0. Nothing is repaired or
 * inferred: invalid data throws and changes nothing.
 */
export function restoreDeck(data, { instance = randomId() } = {}) {
  validateDeck(data);
  const copies = data.copies.map((c) =>
    freezeCopy({
      copyId: c.copyId,
      section: c.section,
      tileId: c.tileId,
      editGroupId: c.editGroupId,
      artLinkId: c.artLinkId,
      kind: c.kind,
      rawPasscode: c.rawPasscode ?? null,
      canonicalId: c.canonicalId ?? null,
      artworkId: c.artworkId ?? null,
    })
  );
  const groups = {};
  for (const [id, g] of Object.entries(data.editGroups)) groups[id] = Object.freeze({ defaultKey: g.defaultKey });
  return makeDoc({ instance }, copies, groups, 0);
}

let snapshots = 0;

/**
 * An immutable view of the committed deck for a consumer (PDF, exchange, project): a unique
 * runtime snapshotId, the instance and revision it was taken at, and every copy and group.
 */
export function snapshotOf(doc) {
  snapshots++;
  return Object.freeze({
    snapshotId: `s-${doc.instance}-${doc.revision}-${snapshots}`,
    instance: doc.instance,
    revision: doc.revision,
    version: doc.version,
    copies: doc.copies,
    editGroups: doc.editGroups,
  });
}

/** Whether a snapshot was taken from this very document: same instance and revision. */
export function isCurrentSnapshot(doc, snapshot) {
  return snapshot.instance === doc.instance && snapshot.revision === doc.revision;
}
