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

import { tilesOf } from './deck_state.js';
import { getReferenceState, loadReference, onReferenceChange, retryReference } from './reference.js';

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

/**
 * Checks a saved selection against the verified installed C02 view and the deck's owners
 * (js/project/bindings.js ownersOf): known IDs, the exact snapshot, one row per tile in
 * first-copy order, each row's identity and both answers recomputed now and compared field by
 * field. A genuine C02 unknown is valid; a changed digest, an unknown selection key, a row moved
 * to another identity or a fabricated limit is not. Returns problems [{ path, reason, tileId? }]
 * (empty when valid). Never repairs, remaps or fetches anything.
 */
export function validateSelection(data, { owners, reference } = {}) {
  const problems = [];
  const add = (path, reason, tileId) => problems.push(tileId ? { path, reason, tileId } : { path, reason });
  if (!isObject(data)) {
    add('data', 'invalid');
    return problems;
  }
  const extra = Object.keys(data).find((key) => !DATA_KEYS.includes(key));
  if (extra !== undefined) add(`data.${extra}`, 'unknown-field');
  for (const key of DATA_KEYS) if (!Object.prototype.hasOwnProperty.call(data, key)) add(`data.${key}`, 'missing');
  if (problems.length) return problems;

  for (const key of ['formatId', 'banlistId']) {
    if (data[key] !== null && idOrNull(data[key]) === null) add(`data.${key}`, 'invalid');
  }
  if (problems.length) return problems;
  const pair = pairOf(data);
  const tileOrder = owners?.tileOrder ?? [];

  if (nothingChosen(pair)) {
    if (data.snapshot !== null) add('data.snapshot', 'value');
    if (!Array.isArray(data.byTile) || data.byTile.length !== 0) add('data.byTile', 'value');
    return problems;
  }
  if (!reference || !isObject(reference.descriptor)) {
    add('data.snapshot', 'data-unavailable');
    return problems;
  }
  if (pair.formatId !== null && !reference.format(pair.formatId)) add('data.formatId', 'selection-key');
  if (pair.banlistId !== null && !reference.list(pair.banlistId)) add('data.banlistId', 'selection-key');

  const snap = firstDifference(data.snapshot, reference.descriptor, DESCRIPTOR_KEYS);
  if (snap !== null) add(snap === '' ? 'data.snapshot' : `data.snapshot.${snap}`, 'snapshot');

  if (!Array.isArray(data.byTile)) {
    add('data.byTile', 'invalid');
    return problems;
  }
  if (data.byTile.length !== tileOrder.length) add('data.byTile', 'tiles');
  if (problems.length) return problems;

  const tiles = tileOrder.map((tileId) => owners.tiles.get(tileId));
  const expected = computeRows(reference, tiles, pair);
  data.byTile.forEach((row, i) => {
    const path = `data.byTile[${i}]`;
    const want = expected[i];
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
  return problems;
}

export class SelectionError extends Error {
  constructor(code, details = {}) {
    super(`selection: ${code}`);
    this.name = 'SelectionError';
    this.code = code;
    this.details = details;
  }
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
  let disposed = false;
  const listeners = new Set();

  const readyView = () => {
    const s = ref.state();
    return s.state === 'ready' ? s.view : null;
  };

  function tilesState(view, dataState) {
    const tiles = doc ? tilesOf(doc) : [];
    const out = new Map();
    const forPair = pair;
    if (nothingChosen(pair)) {
      for (const tile of tiles) {
        out.set(tile.tileId, freeze({ tileId: tile.tileId, canonicalId: null, check: 'none', forPair,
          snapshot: null, pool: null, restriction: null, marker: 'none' }));
      }
      return out;
    }
    if (!view) {
      const check = dataState === 'unavailable' ? 'unavailable' : 'pending';
      for (const tile of tiles) {
        out.set(tile.tileId, freeze({ tileId: tile.tileId, canonicalId: null, check, forPair,
          snapshot: null, pool: null, restriction: null, marker: 'none' }));
      }
      return out;
    }
    const snapshot = view.descriptor.sha256;
    for (const row of computeRows(view, tiles, pair)) {
      const marker = markerOf(pair, row.pool, row.restriction);
      out.set(row.tileId, freeze({ tileId: row.tileId, canonicalId: row.canonicalId, check: 'ready', forPair, snapshot,
        pool: row.pool, restriction: row.restriction, marker: marker === null ? 'none' : marker }));
    }
    return out;
  }

  /** Rebuilds S from the pair, the data and the deck; tells the listeners only when it changed. */
  function update() {
    if (disposed) return;
    const s = ref.state();
    const view = s.state === 'ready' ? s.view : null;
    const tiles = tilesState(view, s.state);
    const data = freeze({
      state: s.state === 'ready' ? 'ready' : s.state === 'unavailable' ? 'unavailable' : 'loading',
      reason: s.state === 'unavailable' ? s.reason : null,
      detail: s.state === 'unavailable' ? s.detail ?? null : null,
      descriptor: view ? view.descriptor : null,
    });
    // Even identical tile results can belong to a replacement document or a newer revision.
    // Publish that change so delayed view callbacks can be fenced by the state generation.
    const next = JSON.stringify([doc?.instance, doc?.revision, pairGeneration, pair, data, [...tiles.values()]]);
    if (state && next === signature) return;
    signature = next;
    state = freeze({
      generation: (state?.generation ?? -1) + 1,
      pair,
      data,
      formats: view ? view.formats() : freeze([]),
      lists: view ? view.lists() : freeze([]),
      tiles,
    });
    for (const fn of [...listeners]) {
      try {
        fn();
      } catch (err) {
        console.warn('[Selection] A listener failed:', err);
      }
    }
  }

  /** Changes one side of the pair; the other side never moves. False when refused. */
  function choose(key, id) {
    if (disposed) return false;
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

  const unsubscribe = ref.onChange(() => update());
  update();
  ref.load().catch(() => {
    // The state change already carries the reason; the view offers the local Retry
  });

  return {
    getState: () => state,
    subscribe(fn) {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
    setFormat: (id) => choose('formatId', id),
    setBanlist: (id) => choose('banlistId', id),
    retry() {
      if (disposed || ref.state().state === 'ready') return;
      // js/reference.js publishes only the newest attempt; its state change rebuilds S
      ref.retry().catch(() => {});
    },
    /** After every committed deck document (C01). */
    deckChanged(next) {
      if (disposed || next === doc) return;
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
      if (nothingChosen(pair)) return EMPTY_SELECTION;
      const view = readyView();
      if (!view) throw new SelectionError('unavailable', { path: 'data.snapshot', reason: 'data-unavailable' });
      if (pair.formatId !== null && !view.format(pair.formatId)) {
        throw new SelectionError('selection-key', { path: 'data.formatId', reason: 'selection-key' });
      }
      if (pair.banlistId !== null && !view.list(pair.banlistId)) {
        throw new SelectionError('selection-key', { path: 'data.banlistId', reason: 'selection-key' });
      }
      return selectionData(view, tilesOf(atDoc), pair);
    },
    /** P13 env.validators.selection: (data, { owners, reference }) → problems. */
    validate: validateSelection,
    /** P13 prepare: the pair and tuple of an already validated record; touches nothing live. */
    prepare,
    /** P13 install (inside the one swap): the restored pair replaces the live one. */
    install(prepared) {
      if (disposed) return;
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
      pair = freeze({ formatId: null, banlistId: null });
      pairGeneration++;
      update();
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      unsubscribe();
      listeners.clear();
    },
  };
}
