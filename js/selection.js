/**
 * Format and Banlist selection (P03, X03 v1): two independent choices per document and, for each
 * tile of the committed deck (C01), the card-view marker they explain.
 *
 * Authority stays with the local card reference (C02, js/reference.js): this module never
 * resolves a passcode, never compares dates and never matches a format to a list. It asks C02 once
 * per distinct card identity and projects the answer onto every tile (X03):
 *
 *   neither chosen                                                     → no marker
 *   pool out                                                           → hand
 *   a chosen list, a verified limit 0/1/2, and no explicit format or pool in → that number
 *   otherwise                                                          → no marker
 *
 * Markers live in the card view only: nothing here touches a model, a canvas, the print preview,
 * a PDF, a deck exchange or the deck itself. The pair is not a preference: a new page starts at
 * None/None and only a project (C03 records.selection) brings a pair back.
 *
 * Pure part (no DOM): markerOf, effectiveIdentity, computeRows, selectionData, noteOf,
 * optionModel, validateSelection. Live part: createSelection() holds the pair and the per-tile
 * state for the committed deck; js/selection_view.js (createSelectionView) draws the selectors,
 * slots and details from it. This module has no DOM and imports in Node.
 */

import { DeckStateError, defaultKeyOf, tilesOf, validateDeck } from './deck_state.js';
import { getReferenceState, loadReference, onReferenceChange, retryReference } from './reference.js';
import { isRetiredReferenceChoice } from './project/reference_lineage.js';

export const SELECTION_RECORD_VERSION = 1;

const POOL_KEYS = Object.freeze(['state', 'via', 'region', 'cutoff', 'releaseDate', 'reason', 'evidenceId']);
const RESTRICTION_KEYS = Object.freeze(['state', 'limit', 'reason', 'evidenceId']);
const ROW_KEYS = Object.freeze(['tileId', 'canonicalId', 'pool', 'restriction']);
const DATA_KEYS = Object.freeze(['formatId', 'banlistId', 'snapshot', 'byTile']);
const DESCRIPTOR_KEYS = Object.freeze(['contract', 'version', 'datasetId', 'datasetVersion', 'asOf', 'sha256']);
const CATALOG_KINDS = Object.freeze(['catalog', 'catalogToken']);
const LIMITS = Object.freeze([0, 1, 2]);

export const EMPTY_SELECTION = Object.freeze({ formatId: null, banlistId: null, snapshot: null, byTile: Object.freeze([]) });

const freeze = Object.freeze;
const isObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const idOrNull = (value) => (typeof value === 'string' && value !== '' ? value : null);

/** The pair as two IDs or null (None); anything else counts as None. */
function pairOf(pair) {
  return { formatId: idOrNull(pair?.formatId), banlistId: idOrNull(pair?.banlistId) };
}

const nothingChosen = (pair) => pair.formatId === null && pair.banlistId === null;

// ---------------------------------------------------------------------------------------------
// The marker (X03, first match wins)

/**
 * The one marker a tile shows for a pair and the two C02 answers about its card:
 * null (nothing), 'hand' (out of pool) or the verified limit 0, 1 or 2.
 * Reads only the pair, pool.state, restriction.state and restriction.limit; changes nothing.
 */
export function markerOf(pair, pool, restriction) {
  const { formatId, banlistId } = pairOf(pair);
  if (formatId === null && banlistId === null) return null;
  if (pool?.state === 'out') return 'hand';
  if (
    banlistId !== null &&
    restriction?.state === 'limited' &&
    LIMITS.includes(restriction.limit) &&
    (formatId === null || pool?.state === 'in')
  ) {
    return restriction.limit;
  }
  return null;
}

/**
 * Why a C02 fact a tile has is not drawn, for the readable details (never a second marker):
 * 'no-identity' (custom, blank Token or unresolved card: nothing is checked against it),
 * 'limit-under-hand' (a verified limit of a card that is out of pool),
 * 'limit-hidden-pool-unknown' (a verified limit under a chosen format whose membership is unknown).
 */
export function noteOf(pair, row) {
  if (row.canonicalId === null) return 'no-identity';
  const { restriction, pool } = row;
  if (restriction.state !== 'limited' || !LIMITS.includes(restriction.limit)) return null;
  if (markerOf(pair, pool, restriction) === restriction.limit) return null;
  if (pool.state === 'out') return 'limit-under-hand';
  if (pairOf(pair).formatId !== null && pool.state !== 'in') return 'limit-hidden-pool-unknown';
  return null;
}

// ---------------------------------------------------------------------------------------------
// Per-tile results (X03 records.selection byTile)

/** The catalog owner claimed by C01, which can still be unverified in the installed C02 view. */
function claimedIdentity(tile) {
  return CATALOG_KINDS.includes(tile?.kind) && typeof tile.canonicalId === 'string' && tile.canonicalId !== ''
    ? tile.canonicalId
    : null;
}

/**
 * X03 binds a catalog or catalog Token claim only when the snapshot confirms that exact primary.
 * An unknown or alias claim remains unbound; it is not silently remapped to another owner.
 */
export function effectiveIdentity(tile, view) {
  const id = claimedIdentity(tile);
  if (id === null || !view) return null;
  const resolved = view.resolve(id);
  return resolved.match === 'primary' && resolved.canonicalId === id ? id : null;
}

const pick = (source, keys) => {
  const out = {};
  for (const key of keys) out[key] = source?.[key] ?? null;
  return freeze(out);
};

/** The two C02 answers for one identity, as plain records with exactly the C02 fields. */
function factsOf(view, identity, pair) {
  return {
    pool: pick(view.pool(identity, pair.formatId, pair.banlistId), POOL_KEYS),
    restriction: pick(view.restriction(identity, pair.banlistId), RESTRICTION_KEYS),
  };
}

/**
 * One row per tile, in first-copy order: { tileId, canonicalId, pool, restriction }. Each distinct
 * identity is asked once and its answers shared by its tiles (both artworks of a card, a split,
 * a moved part). None/None asks nothing and gives no rows. Answers come from `view` only.
 */
export function computeRows(view, tiles, pair) {
  const chosen = pairOf(pair);
  if (nothingChosen(chosen)) return freeze([]);
  const identities = new Map();
  const asked = new Map();
  return freeze(
    tiles.map((tile) => {
      const claim = claimedIdentity(tile);
      if (!identities.has(claim)) identities.set(claim, effectiveIdentity(tile, view));
      const canonicalId = identities.get(claim);
      let facts = asked.get(canonicalId);
      if (!facts) {
        facts = factsOf(view, canonicalId, chosen);
        asked.set(canonicalId, facts);
      }
      return freeze({ tileId: tile.tileId, canonicalId, pool: facts.pool, restriction: facts.restriction });
    })
  );
}

/** The C03 records.selection data for a deck's tiles under a pair (plain JSON, frozen). */
export function selectionData(view, tiles, pair) {
  const chosen = pairOf(pair);
  if (nothingChosen(chosen)) return EMPTY_SELECTION;
  return freeze({
    formatId: chosen.formatId,
    banlistId: chosen.banlistId,
    snapshot: pick(view.descriptor, DESCRIPTOR_KEYS),
    byTile: computeRows(view, tiles, chosen),
  });
}

// ---------------------------------------------------------------------------------------------
// The choices offered

/**
 * The formats and lists of a C02 view, for the two selectors. A list's clock is labelled from
 * the same facts C02 compares with: its linked format's pool cutoff ('linked'), the snapshot's
 * asOf for a linked current format ('rolling'), or its own effective date when it stands alone
 * ('unlinked'). Unsupported entries are listed and not selectable for a new choice.
 */
export function optionModel(view) {
  const { asOf, datasetVersion } = view.descriptor;
  const formats = view.formats().map((f) =>
    freeze({
      id: f.id,
      name: f.name,
      region: f.region,
      current: f.current === true,
      poolCutoff: f.poolCutoff ?? null,
      banlistId: f.banlistId ?? null,
      status: f.status,
      evidenceId: f.evidenceId ?? null,
      selectable: f.status !== 'unsupported',
    })
  );
  const lists = view.lists().map((l) => {
    let clock = 'unlinked';
    let cutoff = l.effectiveDate;
    let linkedFormatName = null;
    if (l.linkedFormatId !== null && l.linkedFormatId !== undefined) {
      const f = view.format(l.linkedFormatId);
      if (f) {
        linkedFormatName = f.name;
        clock = f.current ? 'rolling' : 'linked';
        cutoff = f.current ? asOf : f.poolCutoff ?? null;
      } else {
        // A validated snapshot has no broken link; never read one as a standalone list
        clock = 'broken';
        cutoff = null;
      }
    }
    return freeze({
      id: l.id,
      name: l.name,
      region: l.region,
      effectiveDate: l.effectiveDate,
      linkedFormatId: l.linkedFormatId ?? null,
      linkedFormatName,
      clock,
      cutoff,
      status: l.status,
      coverage: l.coverage,
      evidenceId: l.evidenceId ?? null,
      selectable: l.status !== 'unsupported' && clock !== 'broken',
    });
  });
  return freeze({ asOf, datasetVersion, formats: freeze(formats), lists: freeze(lists) });
}

// ---------------------------------------------------------------------------------------------
// Checking a saved selection (P13 env.validators.selection)

/** The first field where two plain records differ (key order ignored), or null. */
function firstDifference(saved, expected, keys) {
  if (!isObject(saved)) return '';
  const extra = Object.keys(saved).find((key) => !keys.includes(key));
  if (extra !== undefined) return extra;
  for (const key of keys) {
    if (!Object.prototype.hasOwnProperty.call(saved, key)) return key;
    if (!Object.is(saved[key], expected[key])) return key;
  }
  return null;
}

function sameSnapshot(left, right) {
  if (left === null || right === null) return left === right;
  return firstDifference(left, right, DESCRIPTOR_KEYS) === null;
}

const knownFormat = (view, id) => view.format(id) || isRetiredReferenceChoice(view, 'formatId', id);
const knownList = (view, id) => view.list(id) || isRetiredReferenceChoice(view, 'banlistId', id);

/**
 * Checks a saved selection against the verified installed C02 view and the deck's owners
 * (js/project/bindings.js ownersOf): known IDs, the exact snapshot, one row per tile in
 * first-copy order, each row's identity and both answers recomputed now and compared field by
 * field. A genuine C02 unknown is valid. Changed digest, unknown key, moved identity and fabricated
 * limit are errors. Return the problems and recomputed rows to share the exact validation result
 * with private preparation. Never repairs, remaps or fetches anything.
 */
function checkSelection(data, { owners, reference } = {}) {
  const problems = [];
  let rows = EMPTY_SELECTION.byTile;
  const result = () => ({ problems, rows });
  const add = (path, reason, tileId) => problems.push(tileId ? { path, reason, tileId } : { path, reason });
  if (!isObject(data)) {
    add('data', 'invalid');
    return result();
  }
  const extra = Object.keys(data).find((key) => !DATA_KEYS.includes(key));
  if (extra !== undefined) add(`data.${extra}`, 'unknown-field');
  for (const key of DATA_KEYS) if (!Object.prototype.hasOwnProperty.call(data, key)) add(`data.${key}`, 'missing');
  if (problems.length) return result();

  for (const key of ['formatId', 'banlistId']) {
    if (data[key] !== null && idOrNull(data[key]) === null) add(`data.${key}`, 'invalid');
  }
  if (problems.length) return result();
  const pair = pairOf(data);
  const tileOrder = owners?.tileOrder ?? [];

  if (nothingChosen(pair)) {
    if (data.snapshot !== null) add('data.snapshot', 'value');
    if (!Array.isArray(data.byTile) || data.byTile.length !== 0) add('data.byTile', 'value');
    return result();
  }
  if (!reference || !isObject(reference.descriptor)) {
    add('data.snapshot', 'data-unavailable');
    return result();
  }
  if (pair.formatId !== null && !knownFormat(reference, pair.formatId)) add('data.formatId', 'selection-key');
  if (pair.banlistId !== null && !knownList(reference, pair.banlistId)) add('data.banlistId', 'selection-key');

  const snap = firstDifference(data.snapshot, reference.descriptor, DESCRIPTOR_KEYS);
  if (snap !== null) add(snap === '' ? 'data.snapshot' : `data.snapshot.${snap}`, 'snapshot');

  if (!Array.isArray(data.byTile)) {
    add('data.byTile', 'invalid');
    return result();
  }
  if (data.byTile.length !== tileOrder.length) add('data.byTile', 'tiles');
  if (problems.length) return result();

  const tiles = tileOrder.map((tileId) => owners.tiles.get(tileId));
  rows = computeRows(reference, tiles, pair);
  data.byTile.forEach((row, i) => {
    const path = `data.byTile[${i}]`;
    const want = rows[i];
    const tileId = want.tileId;
    const shape = firstDifference(row, { ...want, pool: row?.pool, restriction: row?.restriction }, ROW_KEYS);
    if (shape !== null) {
      add(shape === '' ? path : `${path}.${shape}`, shape === 'tileId' ? 'tiles' : shape === 'canonicalId' ? 'identity' : 'fields', tileId);
      return;
    }
    const poolDiff = firstDifference(row.pool, want.pool, POOL_KEYS);
    if (poolDiff !== null) add(poolDiff === '' ? `${path}.pool` : `${path}.pool.${poolDiff}`, 'recompute', tileId);
    const restrictionDiff = firstDifference(row.restriction, want.restriction, RESTRICTION_KEYS);
    if (restrictionDiff !== null) {
      add(restrictionDiff === '' ? `${path}.restriction` : `${path}.restriction.${restrictionDiff}`, 'recompute', tileId);
    }
  });
  return result();
}

/** Preserve the existing P13 validator result; private preparation also uses its recomputed rows. */
export function validateSelection(data, context) {
  return checkSelection(data, context).problems;
}

/** Rebuild only the saved selector cache during an admitted C02 transition.
 * The old descriptor identifies the archived record, never the authority for a query. */
export function rebuildProjectSelection(data, owners, previous, reference) {
  const pair = pairOf(data);
  if (nothingChosen(pair)) return { data: EMPTY_SELECTION };
  const snapshot = firstDifference(data.snapshot, previous.descriptor, DESCRIPTOR_KEYS);
  if (snapshot !== null) {
    return { problem: { path: snapshot ? `data.snapshot.${snapshot}` : 'data.snapshot', reason: 'snapshot' } };
  }
  for (const key of ['formatId', 'banlistId']) {
    if (pair[key] !== null && !previous[key].includes(pair[key])) {
      return { problem: { path: `data.${key}`, reason: 'selection-key' } };
    }
  }
  const keysOf = (row, keys) => isObject(row) && Object.keys(row).length === keys.length &&
    keys.every((key) => Object.hasOwn(row, key));
  const nullableString = (value) => value === null || typeof value === 'string';
  const nullableDate = (value) => value === null || (typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value));
  const fact = (row) => typeof row.reason === 'string' && row.reason !== '' && nullableString(row.evidenceId);
  for (const [i, { tileId, pool, restriction }] of data.byTile.entries()) {
    if (!keysOf(pool, POOL_KEYS) || !['unchecked', 'in', 'out', 'unknown'].includes(pool.state) ||
        !['none', 'format', 'linked', 'rolling', 'unlinked'].includes(pool.via) ||
        ![null, 'TCG', 'OCG'].includes(pool.region) || !nullableDate(pool.cutoff) ||
        !nullableDate(pool.releaseDate) || !fact(pool)) {
      return { problem: { path: `data.byTile[${i}].pool`, reason: 'fields', tileId } };
    }
    if (!keysOf(restriction, RESTRICTION_KEYS) ||
        !['unchecked', 'limited', 'unrestricted', 'unknown'].includes(restriction.state) ||
        (restriction.state === 'limited' ? !LIMITS.includes(restriction.limit) : restriction.limit !== null) ||
        !fact(restriction)) {
      return { problem: { path: `data.byTile[${i}].restriction`, reason: 'fields', tileId } };
    }
  }
  return { data: selectionData(reference, owners.tileOrder.map((tileId) => owners.tiles.get(tileId)), pair) };
}

export class SelectionError extends Error {
  constructor(code, details = {}) {
    super(`selection: ${code}`);
    this.name = 'SelectionError';
    this.code = code;
    this.details = details;
  }
}

// A checked P13 record carries source provenance in addition to these C01 copy fields.
// The runtime C01 document intentionally omits that provenance and the generator metadata.
const COPY_FIELDS = freeze(['copyId', 'section', 'tileId', 'editGroupId', 'artLinkId', 'kind', 'rawPasscode', 'canonicalId', 'artworkId']);
const TILE_FIELDS = freeze(['tileId', 'section', 'editGroupId', 'artLinkId', 'kind', 'canonicalId', 'artworkId']);

const sameArray = (actual, expected) => Array.isArray(actual) && actual.length === expected.length &&
  expected.every((value, index) => Object.is(actual[index], value));
const sameFields = (actual, expected, fields) => isObject(actual) &&
  fields.every((key) => Object.hasOwn(actual, key) && Object.is(actual[key], expected[key]));

/** P13 checked records are frozen parsed JSON; C01 restore returns an immutable value. */
function isFrozenTree(value, visiting = new Set()) {
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return true;
  if (typeof value === 'number') return Number.isFinite(value);
  if (typeof value !== 'object' || !Object.isFrozen(value) || visiting.has(value)) return false;
  const array = Array.isArray(value);
  const prototype = Object.getPrototypeOf(value);
  if (array ? Object.keys(value).length !== value.length : prototype !== Object.prototype && prototype !== null) return false;
  // Frozen rows may share an answer object; reject a cycle, not repeated immutable data.
  // Array.from exposes sparse entries as undefined, which cannot occur in checked JSON.
  visiting.add(value);
  const children = array ? Array.from(value) : Object.values(value);
  const valid = children.every((child) => isFrozenTree(child, visiting));
  visiting.delete(value);
  return valid;
}

/**
 * Verify the host's fresh runtime doc and the exact already checked owner graph against the
 * ordered C03 deck record. The owner maps alone omit cross-tile copy interleaving. Do not make
 * another archive validator or infer source identity: P13 owns that validation and provenance.
 */
function matchesCheckedGraph(nextDoc, deckRecord, owners) {
  if (!isObject(deckRecord) || deckRecord.version !== nextDoc.version ||
      !Array.isArray(deckRecord.copies) || deckRecord.copies.length !== nextDoc.copies.length ||
      !Array.isArray(deckRecord.editGroups) || !owners ||
      !(owners.tiles instanceof Map) || !(owners.groups instanceof Map)) return false;

  const rows = new Map();
  const groups = new Map();
  for (const [index, copy] of nextDoc.copies.entries()) {
    const row = deckRecord.copies[index];
    if (!sameFields(row, copy, COPY_FIELDS) || !Object.hasOwn(row, 'sourceId')) return false;
    rows.set(copy.copyId, row);
    let group = groups.get(copy.editGroupId);
    if (!group) {
      group = { copies: [], tiles: [] };
      groups.set(copy.editGroupId, group);
    }
    group.copies.push(row);
  }

  const tiles = tilesOf(nextDoc);
  const tileOrder = tiles.map((tile) => tile.tileId);
  if (owners.tiles.size !== tiles.length || !sameArray(owners.tileOrder, tileOrder)) return false;
  for (const tile of tiles) {
    const owner = owners.tiles.get(tile.tileId);
    const members = tile.copyIds.map((id) => rows.get(id));
    if (!sameFields(owner, tile, TILE_FIELDS) || !sameArray(owner.copies, members) ||
        !Object.hasOwn(owner, 'sourceId') || !Object.is(owner.sourceId, members[0].sourceId)) return false;
    groups.get(tile.editGroupId).tiles.push(tile.tileId);
  }

  const groupOrder = [...groups.keys()];
  if (owners.groups.size !== groups.size || !sameArray(owners.groupOrder, groupOrder) ||
      Object.keys(nextDoc.editGroups).length !== groups.size || deckRecord.editGroups.length !== groups.size) return false;
  for (const [index, id] of groupOrder.entries()) {
    const expected = groups.get(id);
    const owner = owners.groups.get(id);
    const group = deckRecord.editGroups[index];
    if (!group || group.editGroupId !== id || !isObject(owner) || owner.editGroupId !== id ||
        owner.kind !== expected.copies[0].kind || owner.canonicalId !== expected.copies[0].canonicalId ||
        !sameArray(owner.copies, expected.copies) || !sameArray(owner.tiles, expected.tiles)) return false;
    const sharing = group.sharingKey;
    if (sharing !== null && (!isObject(sharing) || !Object.hasOwn(sharing, 'canonicalId') ||
        !Object.hasOwn(sharing, 'artworkId'))) return false;
    const key = sharing === null ? null : defaultKeyOf({ kind: 'catalog', canonicalId: sharing.canonicalId, artworkId: sharing.artworkId });
    if (nextDoc.editGroups[id]?.defaultKey !== key) return false;
  }
  return true;
}

/** Projection values are checked JSON-like records. Copy and freeze nested values, never Maps. */
function immutableProjection(value) {
  if (Array.isArray(value)) return freeze(value.map(immutableProjection));
  if (!isObject(value)) return value;
  return freeze(Object.fromEntries(Object.entries(value).map(([key, item]) => [key, immutableProjection(item)])));
}

// ---------------------------------------------------------------------------------------------
// The live selection (state only; js/selection_view.js draws it)

/**
 * The document's live Format and Banlist pair and, for every tile of the committed deck, what it
 * shows. No DOM: js/selection_view.js reads getState() and draws the selectors, slots and details.
 *
 * options = {
 *   onPairChange?()   a pair change is a committed change of the document (P13 live() advances;
 *                     the deck and its revision stay as they are)
 *   reference?        stand-in for js/reference.js { load, retry, state, onChange }
 * }
 *
 * getState() → S, frozen, the same object while nothing changed:
 *   S.generation   +1 on every change of S (pair, data or the deck's tiles)
 *   S.pair         { formatId, banlistId } (null = None)
 *   S.data         { state: 'loading'|'ready'|'unavailable', reason, detail, descriptor }
 *   S.formats, S.lists   the C02 records (view.formats(), view.lists()), [] unless ready
 *   S.tiles        Map tileId → T in first-copy order:
 *     T = { tileId, canonicalId, check: 'none'|'pending'|'ready'|'unavailable', forPair, snapshot,
 *           pool, restriction, marker: 'none'|'hand'|0|1|2 }
 *     check 'none': nothing chosen (no query, pool and restriction null); 'pending' / 'unavailable':
 *     a pair is chosen and the data is loading / unavailable (nothing shown, nothing inferred).
 *
 * The app calls deckChanged(doc) after every committed deck document; the view calls setFormat,
 * setBanlist and retry; the project hooks are capture, validate, prepare, install and reset.
 */
export function createSelection(options = {}) {
  const ref = options.reference ?? {
    load: loadReference,
    retry: retryReference,
    state: getReferenceState,
    onChange: onReferenceChange,
  };
  let pair = freeze({ formatId: null, banlistId: null });
  // X03 selection generation: +1 on every pair change (a new binding)
  let pairGeneration = 0;
  let doc = null;
  let state = null;
  let signature = null;
  let processedReferenceState = null;
  let disposed = false;
  const listeners = new Set();
  let stagedBinding = null;
  let checkingSeal = false;
  let deliveryDepth = 0;

  const readyView = () => {
    const s = ref.state();
    return s.state === 'ready' ? s.view : null;
  };

  /** Derive all tile state from explicit inputs. Checked preparation can reuse the validated rows. */
  function tilesState(doc, pair, view, dataState, checkedRows = null) {
    const tiles = doc ? tilesOf(doc) : [];
    const out = new Map();
    if (nothingChosen(pair)) {
      for (const tile of tiles) {
        out.set(tile.tileId, freeze({ tileId: tile.tileId, canonicalId: null, check: 'none', forPair: pair,
          snapshot: null, pool: null, restriction: null, marker: 'none' }));
      }
      return out;
    }
    if (!view) {
      const check = dataState === 'unavailable' ? 'unavailable' : 'pending';
      for (const tile of tiles) {
        out.set(tile.tileId, freeze({ tileId: tile.tileId, canonicalId: null, check, forPair: pair,
          snapshot: null, pool: null, restriction: null, marker: 'none' }));
      }
      return out;
    }
    const snapshot = view.descriptor.sha256;
    for (const row of checkedRows ?? computeRows(view, tiles, pair)) {
      const marker = markerOf(pair, row.pool, row.restriction);
      out.set(row.tileId, freeze({ tileId: row.tileId, canonicalId: row.canonicalId, check: 'ready', forPair: pair, snapshot,
        pool: row.pool, restriction: row.restriction, marker: marker === null ? 'none' : marker }));
    }
    return out;
  }

  /** Construct the complete prospective state before publishing its signature or state. */
  function deriveBinding(doc, pair, pairGeneration, refState, previousState, previousSignature, checkedRows = null) {
    const view = refState.state === 'ready' ? refState.view : null;
    const tiles = tilesState(doc, pair, view, refState.state, checkedRows);
    const data = freeze({
      state: refState.state === 'ready' ? 'ready' : refState.state === 'unavailable' ? 'unavailable' : 'loading',
      reason: refState.state === 'unavailable' ? refState.reason : null,
      detail: refState.state === 'unavailable' ? refState.detail ?? null : null,
      descriptor: view ? view.descriptor : null,
    });
    // Even identical tile results can belong to a replacement document or a newer revision.
    const next = JSON.stringify([doc?.instance, doc?.revision, pairGeneration, pair, data, [...tiles.values()]]);
    if (previousState && next === previousSignature) return null;
    const nextState = freeze({
      generation: (previousState?.generation ?? -1) + 1,
      pair,
      data,
      formats: view ? view.formats() : freeze([]),
      lists: view ? view.lists() : freeze([]),
      tiles,
    });
    return { state: nextState, signature: next };
  }

  /** Deliver only while this accepted binding is still current. The view owns its one routed subscription. */
  function notify(expected, recipients, isOwnerCurrent = null) {
    const current = () => {
      if (disposed || stagedBinding || state !== expected) return false;
      try { return !isOwnerCurrent || isOwnerCurrent() === true; } catch { return false; }
    };
    const call = (fn) => {
      try {
        fn();
      } catch (err) {
        // A diagnostic itself must not escape a committed publication.
        try { console.warn('[Selection] A listener failed:', err); } catch {}
      }
    };
    deliveryDepth++;
    try {
      for (const fn of recipients) {
        if (!current()) break;
        if (listeners.has(fn)) call(fn);
      }
    } finally {
      deliveryDepth--;
    }
  }

  /** Rebuilds S from the pair, the data and the deck; tells the listeners only when it changed. */
  function update() {
    if (disposed) return;
    if (stagedBinding) throw stalePreparation();
    const referenceState = ref.state();
    const next = deriveBinding(doc, pair, pairGeneration, referenceState, state, signature);
    if (next) {
      signature = next.signature;
      state = next.state;
    }
    // Reference changes precede listener delivery. Certify only a successfully processed state,
    // including a change whose complete display signature was identical. A throw leaves the old stamp.
    processedReferenceState = referenceState;
    if (!next) return;
    notify(state, [...listeners]);
  }

  /** Changes one side of the pair; the other side never moves. False when refused. */
  function choose(key, id) {
    if (disposed || stagedBinding) return false;
    const value = idOrNull(id);
    if (pair[key] === value) return true;
    if (value !== null) {
      // A new choice must be a selectable entry of the validated data; None is always allowed
      const view = readyView();
      const entry = view && (key === 'formatId' ? view.format(value) : view.list(value));
      if (!entry || entry.status === 'unsupported') return false;
    }
    pair = freeze({ ...pair, [key]: value });
    pairGeneration++;
    update();
    options.onPairChange?.();
    return true;
  }

  /** What a delayed result must still match to be applied (X03). */
  function ticket() {
    const view = readyView();
    return freeze({
      instance: doc?.instance ?? null,
      revision: doc?.revision ?? null,
      generation: pairGeneration,
      sha256: view ? view.descriptor.sha256 : null,
      snapshot: view ? view.descriptor : null,
    });
  }

  /** Detach the validated pair and its exact C02 tuple before the project swap. */
  function prepare(data) {
    const chosen = pairOf(data);
    if (nothingChosen(chosen)) return freeze({ ...chosen, snapshot: null });
    const view = readyView();
    if (!view) throw new SelectionError('unavailable', { path: 'data.snapshot', reason: 'data-unavailable' });
    const difference = firstDifference(data.snapshot, view.descriptor, DESCRIPTOR_KEYS);
    if (difference !== null) {
      const path = difference === '' ? 'data.snapshot' : `data.snapshot.${difference}`;
      throw new SelectionError('snapshot', { path, reason: 'snapshot' });
    }
    return freeze({ ...chosen, snapshot: pick(view.descriptor, DESCRIPTOR_KEYS) });
  }

  // Prepared project bindings are controller-owned, operation-bound and never enter live state.
  const preparedBindings = new WeakMap();
  const stalePreparation = () => new SelectionError('changed', { path: 'data', reason: 'changed' });

  function baseStamp() {
    const referenceState = ref.state();
    // During reference delivery or after a failed ordinary update, the published frame may be old.
    if (!state || state.pair !== pair || referenceState !== processedReferenceState) throw stalePreparation();
    const tiles = [...state.tiles.entries()];
    if (tiles.some(([id, row]) => id !== row?.tileId) || signature !== JSON.stringify([
      doc?.instance, doc?.revision, pairGeneration, pair, state.data, tiles.map(([, row]) => row),
    ])) throw stalePreparation();
    const descriptor = referenceState.state === 'ready' ? pick(referenceState.view.descriptor, DESCRIPTOR_KEYS) : null;
    return { doc, pair, pairGeneration, state, signature, referenceState, descriptor, tiles };
  }

  function sameBase(base) {
    const referenceState = ref.state();
    const descriptor = referenceState.state === 'ready' ? referenceState.view.descriptor : null;
    return !disposed && doc === base.doc && pair === base.pair && pairGeneration === base.pairGeneration &&
      state === base.state && signature === base.signature && referenceState === base.referenceState &&
      referenceState === processedReferenceState && sameSnapshot(base.descriptor, descriptor) &&
      state.tiles.size === base.tiles.length &&
      [...state.tiles].every(([id, row], i) => id === base.tiles[i][0] && row === base.tiles[i][1]);
  }

  function isPreparedCurrent(token, operation, host = undefined) {
    const prepared = preparedBindings.get(token);
    if (!prepared || prepared.operation !== operation || disposed || stagedBinding ||
        (host !== undefined && prepared.host !== host) ||
        (prepared.phase !== 'prepared' && prepared.phase !== 'sealed') || prepared.host?.signal.aborted) return false;
    try {
      const snapshot = prepared.projection.record.snapshot;
      return (snapshot === null || sameSnapshot(snapshot, prepared.reference.descriptor)) &&
        matchesCheckedGraph(prepared.frame.doc, prepared.deckRecord, prepared.owners) && sameBase(prepared.base);
    } catch {
      // A changed or no-longer-readable input cannot authorize even a prospective binding.
      return false;
    }
  }

  function prepareProjectSelection({ operation, nextDoc, deckRecord, owners, data, reference = null, host = null } = {}) {
    if (disposed || stagedBinding || checkingSeal) throw stalePreparation();
    const base = baseStamp();
    if ((operation === null || (typeof operation !== 'object' && typeof operation !== 'symbol')) ||
        !isObject(nextDoc) || typeof nextDoc.instance !== 'string' || nextDoc.instance === '' ||
        nextDoc.instance === doc?.instance || !Number.isSafeInteger(nextDoc.revision) || nextDoc.revision < 0 ||
        !isFrozenTree(nextDoc) || !isFrozenTree(deckRecord) || !isFrozenTree(data)) {
      throw new SelectionError('invalid', { path: 'data', reason: 'invalid-prepared-input' });
    }
    // Preparation-only callers remain supported. A publishable token must be bound to
    // the host's original operation, abort signal and old root from the start.
    if (host !== null && (!isObject(host) || !Object.isFrozen(host) || host.operation !== operation ||
        !host.signal || typeof host.signal.aborted !== 'boolean' || !isObject(host.root) ||
        typeof host.isCurrent !== 'function' || typeof host.isCommittedCurrent !== 'function')) {
      throw new SelectionError('invalid', { path: 'data', reason: 'invalid-prepared-host' });
    }
    if (host && 'candidateLocale' in host) {
      // P02 supplies this from the checked candidate settings. It is a host presentation
      // input, so it must be a fixed value of the original capsule, not a live locale getter.
      const locale = Object.getOwnPropertyDescriptor(host, 'candidateLocale');
      if (!locale || typeof locale.value !== 'string' || locale.value === '') {
        throw new SelectionError('invalid', { path: 'data', reason: 'invalid-prepared-host' });
      }
    }
    if (host && (host.signal.aborted || host.isCurrent() !== true)) throw stalePreparation();
    try {
      validateDeck(nextDoc);
    } catch (error) {
      if (!(error instanceof DeckStateError)) throw error;
      throw new SelectionError('invalid', { path: 'data.byTile', reason: 'owners' });
    }
    if (!matchesCheckedGraph(nextDoc, deckRecord, owners)) {
      throw new SelectionError('invalid', { path: 'data.byTile', reason: 'owners' });
    }
    const { problems, rows } = checkSelection(data, { owners, reference });
    if (problems.length) {
      const problem = problems[0];
      throw new SelectionError(problem.reason === 'data-unavailable' ? 'unavailable' : problem.reason, problem);
    }
    const chosen = freeze(pairOf(data));
    const ready = base.referenceState.state === 'ready' ? base.referenceState.view : null;
    if (!nothingChosen(chosen)) {
      // The checked operation may own a different handle to the very same verified C02 snapshot.
      // The live option and readiness view must be that exact descriptor too.
      if (!ready) throw new SelectionError('unavailable', { path: 'data.snapshot', reason: 'data-unavailable' });
      const difference = firstDifference(data.snapshot, ready.descriptor, DESCRIPTOR_KEYS);
      if (difference !== null) {
        throw new SelectionError('snapshot', { path: difference === '' ? 'data.snapshot' : `data.snapshot.${difference}`, reason: 'snapshot' });
      }
    }
    const nextPairGeneration = base.pairGeneration + 1;
    const binding = deriveBinding(nextDoc, chosen, nextPairGeneration, base.referenceState, base.state, null, rows);
    const record = nothingChosen(chosen) ? EMPTY_SELECTION : {
      ...chosen, snapshot: pick(data.snapshot, DESCRIPTOR_KEYS), byTile: rows,
    };
    const projection = immutableProjection({
      instance: nextDoc.instance, revision: nextDoc.revision, pairGeneration: nextPairGeneration,
      ...binding.state, tiles: [...binding.state.tiles.values()], record,
    });
    // Keep a complete private frame and a view projection with no mutable aliases to inputs.
    // The Map exists solely inside this controller's uncommitted frame; no entry point exposes it.
    const frame = freeze({
      doc: nextDoc, pair: projection.pair, pairGeneration: nextPairGeneration, signature: binding.signature,
      state: freeze({
        generation: projection.generation, pair: projection.pair, data: projection.data,
        formats: projection.formats, lists: projection.lists,
        tiles: new Map(projection.tiles.map((tile) => [tile.tileId, tile])),
      }),
    });
    if ((host && (host.signal.aborted || host.isCurrent() !== true)) ||
        (record.snapshot !== null && !sameSnapshot(projection.record.snapshot, reference.descriptor)) ||
        !matchesCheckedGraph(nextDoc, deckRecord, owners) || !sameBase(base)) throw stalePreparation();
    const token = freeze({});
    preparedBindings.set(token, { operation, base, deckRecord, owners, reference, frame, projection, host,
      phase: 'prepared', view: null });
    return token;
  }

  function selectionPresentation(token, operation) {
    if (!isPreparedCurrent(token, operation)) throw stalePreparation();
    return preparedBindings.get(token).projection;
  }

  function discardProjectSelection(token, operation) {
    const prepared = preparedBindings.get(token);
    if (!prepared || prepared.operation !== operation || prepared.phase === 'staged') return false;
    return preparedBindings.delete(token);
  }

  /**
   * Bind the complete controller frame and detached view to the host's final currentness proof.
   * The host first seals the detached view, then stages this controller, the exact view route
   * and other owners in one synchronous, nonreentrant private section. Rollback is valid only
   * before any new root or binding is observable. The host owns the coherent native publication
   * point and calls commit immediately after it.
   */
  function sealProjectSelection(token, operation, host, view) {
    const prepared = preparedBindings.get(token);
    if (!prepared || prepared.operation !== operation || prepared.phase !== 'prepared' || !host ||
        prepared.host !== host || !isObject(view) || !Object.isFrozen(view) ||
        typeof view.isSealedCurrent !== 'function' ||
        (Object.hasOwn(host, 'candidateLocale') &&
          Object.getOwnPropertyDescriptor(view, 'presentationOwner')?.value !== host)) throw stalePreparation();
    const { base, frame, projection } = prepared;
    const viewInputs = freeze({ token, operation, projection, signal: host.signal, host });
    function checkCurrent(phase) {
      if (checkingSeal || deliveryDepth || prepared.phase !== phase || !isPreparedCurrent(token, operation, host)) {
        throw stalePreparation();
      }
      checkingSeal = true;
      try {
        // These are the owners' pure, synchronous assertions. Run all fallible checks before
        // assignment, and recheck controller currency after the foreign assertions return.
        if (view.isSealedCurrent(viewInputs) !== true || host.isCurrent() !== true ||
            prepared.phase !== phase || !isPreparedCurrent(token, operation, host)) throw stalePreparation();
      } finally {
        checkingSeal = false;
      }
    }
    try {
      checkCurrent('prepared');
    } catch (error) {
      prepared.phase = 'refused';
      throw error;
    }
    let recipients = null;
    const seal = freeze({
      stage(ownerOperation) {
        if (ownerOperation !== operation) throw stalePreparation();
        try {
          checkCurrent('sealed');
          recipients = [...listeners];
        } catch (error) {
          if (prepared.phase === 'sealed') prepared.phase = 'refused';
          throw error;
        }
        // Assignment only from this point until rollback or host commit.
        stagedBinding = prepared;
        doc = frame.doc;
        pair = frame.pair;
        pairGeneration = frame.pairGeneration;
        state = frame.state;
        signature = frame.signature;
        processedReferenceState = base.referenceState;
        prepared.phase = 'staged';
      },
      isStagedCurrent(ownerOperation) {
        // Other prepared owners may check this while the host still holds its old root.
        // They must separately prove that old host is current; calling host.isCurrent
        // from here would recurse through the other owners' own currentness guards.
        if (ownerOperation !== operation || prepared.phase !== 'staged' || stagedBinding !== prepared ||
            disposed || host.signal.aborted || doc !== frame.doc || pair !== frame.pair ||
            pairGeneration !== frame.pairGeneration || state !== frame.state || signature !== frame.signature ||
            processedReferenceState !== base.referenceState || prepared.view !== view) return false;
        try {
          const referenceState = ref.state();
          const descriptor = referenceState.state === 'ready' ? referenceState.view.descriptor : null;
          return referenceState === base.referenceState && sameSnapshot(base.descriptor, descriptor) &&
            matchesCheckedGraph(frame.doc, prepared.deckRecord, prepared.owners) &&
            state.tiles.size === prepared.projection.tiles.length &&
            [...state.tiles].every(([id, row], i) => id === row.tileId && row === prepared.projection.tiles[i]);
        } catch {
          return false;
        }
      },
      rollback(ownerOperation) {
        if (ownerOperation !== operation || prepared.phase !== 'staged' || stagedBinding !== prepared) return false;
        doc = base.doc;
        pair = base.pair;
        pairGeneration = base.pairGeneration;
        state = base.state;
        signature = base.signature;
        processedReferenceState = base.referenceState;
        prepared.phase = 'rolled-back';
        stagedBinding = null;
        return true;
      },
      commit(ownerOperation) {
        if (ownerOperation !== operation || prepared.phase !== 'staged' || stagedBinding !== prepared) return false;
        // The complete host root and view route have already committed. Consume custody before
        // any listener, focus, asset or other ancillary effect is allowed to run.
        prepared.phase = 'committed';
        preparedBindings.delete(token);
        stagedBinding = null;
        return true;
      },
      publish(ownerOperation) {
        if (ownerOperation !== operation || prepared.phase !== 'committed') return false;
        prepared.phase = 'published';
        notify(frame.state, recipients, () => !host.signal.aborted && doc === frame.doc &&
          pairGeneration === frame.pairGeneration && host.isCommittedCurrent() === true);
        return true;
      },
    });
    prepared.view = view;
    prepared.phase = 'sealed';
    return seal;
  }

  const unsubscribe = ref.onChange(() => update());
  update();
  ref.load().catch(() => {
    // The state change already carries the reason; the view offers the local Retry
  });

  return {
    getState: () => state,
    subscribe(fn) {
      if (stagedBinding) throw stalePreparation();
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
    setFormat: (id) => choose('formatId', id),
    setBanlist: (id) => choose('banlistId', id),
    retry() {
      if (disposed || stagedBinding || ref.state().state === 'ready') return;
      // js/reference.js publishes only the newest attempt; its state change rebuilds S
      ref.retry().catch(() => {});
    },
    /** After every committed deck document (C01). */
    deckChanged(next) {
      if (disposed || next === doc) return;
      if (stagedBinding) throw stalePreparation();
      doc = next;
      update();
    },
    get pair() {
      return pair;
    },
    ticket,
    isCurrent(t) {
      const now = ticket();
      return !disposed && t.instance === now.instance && t.revision === now.revision &&
        t.generation === now.generation && t.sha256 === now.sha256 &&
        sameSnapshot(t.snapshot, now.snapshot);
    },
    /**
     * C03 records.selection data for the committed deck `atDoc` (the same revision as the saved
     * deck record). None/None needs no data. Otherwise the validated data must be ready: a load
     * failure is never saved as an unknown answer.
     */
    capture(atDoc) {
      if (stagedBinding) throw stalePreparation();
      if (nothingChosen(pair)) return EMPTY_SELECTION;
      const view = readyView();
      if (!view) throw new SelectionError('unavailable', { path: 'data.snapshot', reason: 'data-unavailable' });
      if (pair.formatId !== null && !knownFormat(view, pair.formatId)) {
        throw new SelectionError('selection-key', { path: 'data.formatId', reason: 'selection-key' });
      }
      if (pair.banlistId !== null && !knownList(view, pair.banlistId)) {
        throw new SelectionError('selection-key', { path: 'data.banlistId', reason: 'selection-key' });
      }
      return selectionData(view, tilesOf(atDoc), pair);
    },
    /** P13 env.validators.selection: (data, { owners, reference }) → problems. */
    validate: validateSelection,
    /** Detached preparation and the controller's part of the checked host transaction. */
    prepareProjectSelection,
    selectionPresentation,
    isPreparedCurrent,
    discardProjectSelection,
    sealProjectSelection,
    /** P13 prepare: the pair and tuple of an already validated record; touches nothing live. */
    prepare,
    /** P13 install (inside the one swap): the restored pair replaces the live one. */
    install(prepared) {
      if (disposed) return;
      if (stagedBinding) throw stalePreparation();
      // P11 does not replace a ready reference. Recheck before changing live state anyway:
      // an exact installed snapshot validated during project Open must remain the same binding.
      const accepted = prepare(prepared);
      pair = freeze(pairOf(accepted));
      pairGeneration++;
      update();
    },
    /** A new document: None/None. */
    reset() {
      if (disposed) return;
      if (stagedBinding) throw stalePreparation();
      pair = freeze({ formatId: null, banlistId: null });
      pairGeneration++;
      update();
    },
    dispose() {
      if (disposed) return;
      if (stagedBinding) throw stalePreparation();
      disposed = true;
      unsubscribe();
      listeners.clear();
    },
  };
}
