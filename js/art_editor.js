/**
 * The artwork of a deck document and its editing (P07, C07 v1 revision 2).
 *
 * createDocumentArt keeps the committed images of one document: each tile's base (its selected
 * catalog artwork, a generated blank, or nothing) and each edit group's C07 values (optional
 * foreground and background, mode, per-mode placement and opacities), and holds the originals
 * those name in an art store (js/art_sources.js createArtStore) for as long as the document does.
 *
 * createArtEditor is the Artwork section of the shared card dialog: one draft per opening, with
 * file and link intake (js/art_sources.js), layer, mode, placement and opacity controls, a source
 * view with the selection, and pointer panning on the dialog's card preview.
 *
 * The document state fetches, decodes and draws nothing: captures come in as checked originals,
 * drawing goes through js/art_placement.js.
 */

import {
  ArtStateError,
  BACKGROUND_FRAME_BORDERS,
  BACKGROUND_FRAME_IDS,
  CONVERTED_CATALOG_PROVENANCE,
  FRAME_REGIONS,
  LAYERS,
  LAYER_LINKS,
  MODES,
  ORIGINS,
  OFFSET_MAX,
  OVERFRAME_RECT,
  ZOOM_MAX,
  ZOOM_MIN,
  adjustLayer,
  anchorFor,
  checkedArtPlan,
  checkedImageReferences,
  cloneGroupImages,
  copyImageBase as copyBase,
  cropOf,
  cutoutPlacement,
  cutoutRoles,
  defaultGroupImages,
  defaultLayer,
  drawingImageBase,
  fitZoom,
  imagesRecordOf,
  pdfPictureOwners,
  isConvertedCatalogBase,
  isIdentity,
  activeModeValues,
  isOpacity,
  liveArtPlan,
  panByCard,
  panBySelector,
  panLimits,
  placeLayer,
  sameGroupImages,
  seedExtendedArt,
  validImageBase,
  validateImagesRecord,
  hasUploadedForeground,
  zoomAbout,
} from './art_placement.js';
import {
  ART_ACCEPT, artFailureKey, captureBytes, captureFile, captureGenerated, captureLink, catalogArtAddress,
  captureUnresolvedCatalogOriginal, createArtIntake, createArtStore,
} from './art_sources.js';
import { tilesOf, validateDeck } from './deck_state.js';
import { attachmentIdOf } from './project/attachments.js';
import { getReferenceState } from './reference.js';

// Retain the established editor export; pure checked-record validation uses the same error type.
export { ArtStateError } from './art_placement.js';

const sameBase = (a, b) => a == null || b == null
  ? a === b
  : a.artworkId === b.artworkId && a.attachmentId === b.attachmentId &&
    Object.hasOwn(a, 'provenance') === Object.hasOwn(b, 'provenance') && a.provenance === b.provenance;

const attachmentFields = ['id', 'mime', 'byteLength', 'widthPx', 'heightPx'];
const sameAttachment = (row, observed) => attachmentFields.every((key) => row[key] === observed?.[key]);

// Only a current document owner can supply an editor opening. The public token
// identifies that opening's source without handing its mutable store to the host.
const editorSources = new WeakMap();
const prospectiveDrafts = new WeakMap();

// Keep bytes in the art store until Studio actually needs the one selected picture.
function cutoutSource({ store, base, group, cutoutOriginalId }, isCurrent) {
  const describe = (id) => {
    const { mime, byteLength, widthPx, heightPx } = store.row(id);
    return Object.freeze({ attachmentId: id, mime, byteLength, width: widthPx, height: heightPx });
  };
  const foregroundId = group.foreground?.attachmentId ?? null;
  const baseOriginal = base ? describe(base.attachmentId) : null;
  // An upload replaces the working source even on catalog cards. The app can
  // resolve a prior Studio result through the original retained for that tile.
  const id = cutoutOriginalId ?? foregroundId ?? base?.attachmentId;
  if (!id) return null;
  return {
    original: id === base?.attachmentId ? baseOriginal : describe(id),
    backgroundOriginal: group.background ? describe(group.background.attachmentId) : null,
    baseOriginal, foregroundId, cutoutOriginalId,
    occupied: Object.freeze({ foreground: Boolean(group.foreground), background: Boolean(group.background) }),
    isCurrent,
    readOriginal() {
      if (!isCurrent()) throw new ArtStateError('changed', { reason: 'cutout-source' });
      return store.blob(id);
    },
  };
}

export function readCutoutSource(token) {
  const owner = editorSources.get(token);
  if (!owner?.isCurrent()) return null;
  return Object.freeze(cutoutSource(owner, owner.isCurrent));
}

// A restored original attests a checked stage and transfer. The installed
// source owner retains its own bytes and currentness after the stage retires.
const restoredOriginalTransfers = new WeakMap();

/** Authenticate an issued and transferred archive origin for an actual root
 * instance. The host still establishes installation and current source ownership. */
export function transferredRestoredOriginal(token, instance) {
  return restoredOriginalTransfers.get(token)?.transferred === true && token.instance === instance ? token : null;
}

// Cleanup is candidate-local. Retain primary and cleanup failures without claiming the
// operation was rolled back if an owned resource could not be released.
function failAfterCleanup(error, owners, alreadyFailed = []) {
  const remaining = new Set(owners.filter(Boolean));
  const cleanup = () => {
    const failures = [];
    for (const owner of remaining) {
      try {
        owner.release();
        remaining.delete(owner);
      } catch (cleanupError) {
        failures.push(cleanupError);
      }
    }
    return failures;
  };
  const failures = cleanup();
  // An owner whose earlier release threw is retained for explicit settlement. Do
  // not attempt it again while rolling back the still-unattempted owners.
  for (const owner of alreadyFailed) remaining.add(owner);
  if (remaining.size > 0) {
    const failure = new AggregateError([error, ...failures], 'Artwork preparation and cleanup failed');
    // A failed pre-return cleanup must not lose its remaining candidate owners.
    // The actual caller retains this error and determines when a safe cleanup
    // retry is permitted. Successful releases are removed from the retry set.
    let primaryCleanupPending = typeof error?.retryCleanup === 'function';
    Object.defineProperty(failure, 'retryCleanup', {
      value() {
        if (remaining.size === 0 && !primaryCleanupPending) return false;
        const retryFailures = [];
        if (primaryCleanupPending) {
          try {
            error.retryCleanup();
            primaryCleanupPending = false;
          } catch (cleanupError) {
            retryFailures.push(cleanupError);
          }
        }
        retryFailures.push(...cleanup());
        if (retryFailures.length > 0) {
          throw new AggregateError(retryFailures, 'Remaining artwork cleanup failed');
        }
        return true;
      },
    });
    throw failure;
  }
  throw error;
}

/**
 * The committed images of one document. store is an art store; label names this document's
 * holder ('deck' for the live one, another label for a prepared project).
 *
 * baseOf(tileId) is undefined until the tile's base is captured (a project cannot be saved
 * then), null for an intentionally blank source, else { artworkId, attachmentId }.
 * groupOf(editGroupId) is the group's values, or the defaults when it was never edited.
 */
export function createDocumentArt(store, { label = 'deck' } = {}) {
  const holder = store.holder(label);
  const bases = new Map(); // tileId -> base (null or { artworkId, attachmentId })
  const groups = new Map(); // editGroupId -> C07 values (absent: defaults)
  const captures = new Map(); // tileId -> unfinished capture (may also serve tiles copied from it)
  let serial = 0;
  let released = false;
  let recordGeneration = 0;

  const live = () => {
    if (released) throw new ArtStateError('released');
  };

  /** Every original the document refers to, in a stable order */
  const referenced = () => {
    const ids = new Set();
    for (const base of bases.values()) if (base) ids.add(base.attachmentId);
    for (const group of groups.values()) {
      for (const layer of LAYERS) if (group[layer]) ids.add(group[layer].attachmentId);
    }
    return ids;
  };

  /** Holds exactly what the document refers to (new ones first, so nothing shared is dropped) */
  const sync = () => {
    recordGeneration++;
    holder.set(referenced());
  };

  /** Detaches a tile from its unfinished capture; abort only after its last interested tile leaves. */
  const stopCapture = (tileId) => {
    const capture = captures.get(tileId);
    if (!capture) return;
    captures.delete(tileId);
    capture.tiles.delete(tileId);
    if (!capture.tiles.size) capture.controller.abort();
  };

  const requireOriginal = (attachmentId, where) => {
    if (!store.has(attachmentId)) throw new ArtStateError('unknown-original', { attachmentId, ...where });
  };

  // Checked Save and lease capture must observe the complete committed document, not a
  // last-good base while a new capture is still pending. The host binds the source
  // selection, printed fact and other owner records to the same generation.
  const requireSettled = () => {
    live();
    if (captures.size > 0) {
      throw new ArtStateError('pending', { tileId: captures.keys().next().value, reason: 'base-capture' });
    }
  };
  const checkedRecord = (owners) => {
    requireSettled();
    if (!Array.isArray(owners?.tileOrder) || !Array.isArray(owners?.groupOrder)) {
      throw new ArtStateError('invalid', { reason: 'owner-rows' });
    }
    for (const tileId of owners.tileOrder) {
      if (!bases.has(tileId)) throw new ArtStateError('missing-base', { tileId });
    }
    const expectedGroups = new Set(owners.groupOrder);
    if (new Set(owners.tileOrder).size !== bases.size || owners.tileOrder.length !== bases.size ||
        expectedGroups.size !== owners.groupOrder.length ||
        [...groups.keys()].some((id) => !expectedGroups.has(id))) {
      throw new ArtStateError('invalid', { reason: 'owner-rows' });
    }
    const record = self.record(owners);
    const refs = checkedImageReferences(record, { allowConverted: true });
    const ids = [...new Set(refs.map((ref) => ref.attachmentId))];
    for (const ref of refs) {
      if (!holder.has(ref.attachmentId)) throw new ArtStateError('unknown-original', ref);
    }
    if (holder.ids().length !== ids.length) throw new ArtStateError('invalid', { reason: 'holder-closure' });
    return { record, ids };
  };

  const checkedLeasePlan = (rows) => {
    const plan = checkedArtPlan(rows);
    const { record, ids } = checkedRecord(plan);
    for (const [i, tile] of record.byTile.entries()) {
      if (!sameBase(tile.base, plan.data.byTile[i].base)) {
        throw new ArtStateError('invalid', { tileId: tile.tileId, reason: 'base-changed' });
      }
    }
    for (const [i, group] of record.byEdit.entries()) {
      if (!sameGroupImages(group, plan.data.byEdit[i])) {
        throw new ArtStateError('invalid', { editGroupId: group.editGroupId, reason: 'group-changed' });
      }
    }
    return { plan, ids };
  };

  const checkGroup = (editGroupId, group) => {
    const problems = validateImagesRecord({ byEdit: [{ editGroupId, ...group }] });
    if (problems.length) throw new ArtStateError('invalid', { editGroupId, problems });
    for (const layer of LAYERS) if (group[layer]) requireOriginal(group[layer].attachmentId, { editGroupId, layer });
  };

  const self = {
    label,
    baseOf: (tileId) => (bases.has(tileId) ? copyBase(bases.get(tileId)) : undefined),
    groupOf: (editGroupId) => cloneGroupImages(groups.get(editGroupId) ?? defaultGroupImages()),
    /** Whether a group was ever given values (an unedited group draws like the legacy card) */
    isEdited: (editGroupId) => groups.has(editGroupId),

    /**
     * Sets a tile's base: null (intentionally blank), an original already in the store, or
     * a selected converted JPEG with its per-tile provenance. Cancels an unfinished capture.
     */
    setBase(tileId, base) {
      live();
      if (base !== null) {
        requireOriginal(base.attachmentId, { tileId });
        if (Object.hasOwn(base, 'provenance') &&
            (!validImageBase(base, true) || store.row(base.attachmentId).mime !== 'image/jpeg')) {
          throw new ArtStateError('invalid', { tileId, reason: 'converted-base' });
        }
      }
      stopCapture(tileId);
      bases.set(tileId, copyBase(base));
      sync();
    },

    /**
     * Captures a tile's base: load(signal) resolves with a checked original ({ id, … } as
     * js/art_sources.js gives it). Only the latest capture of a tile can set its base; a capture
     * overtaken by setBase, another capture, retain or release is detached and changes nothing
     * for that tile. Copies of its pending base still receive that original if they need it.
     * Resolves with 'ready', 'stale' or { failed: error }; the tile keeps its previous base on
     * failure.
     */
    async captureBase(tileId, artworkId, load, { signal } = {}) {
      live();
      stopCapture(tileId);
      const controller = new AbortController();
      const mine = { serial: ++serial, artworkId, controller, tiles: new Set([tileId]) };
      captures.set(tileId, mine);
      const onAbort = () => {
        // The caller's signal belongs to the initiating tile. It must not cancel an
        // independent copy's original after the initiating tile changes selection.
        if (captures.get(tileId) !== mine) return;
        if (mine.tiles.size > 1) stopCapture(tileId);
        else controller.abort();
      };
      signal?.addEventListener('abort', onAbort, { once: true });
      if (signal?.aborted) onAbort();
      const capture = store.holder(`capture:${tileId}:${mine.serial}`);
      try {
        const source = await load(controller.signal);
        if (released || !mine.tiles.size) return 'stale';
        controller.signal.throwIfAborted();
        capture.add(source);
        for (const id of mine.tiles) bases.set(id, { artworkId, attachmentId: source.id });
        sync();
        return captures.get(tileId) === mine ? 'ready' : 'stale';
      } catch (error) {
        if (released || captures.get(tileId) !== mine) return 'stale';
        return { failed: error };
      } finally {
        for (const id of mine.tiles) captures.delete(id);
        mine.tiles.clear();
        signal?.removeEventListener('abort', onAbort);
        capture.release();
      }
    },

    /** Tiles whose base capture has not finished, for Save's "still loading" list */
    pendingTiles: () => [...captures.keys()],

    /** Commits a group's values (all named originals must be in the store) */
    setGroup(editGroupId, group) {
      live();
      checkGroup(editGroupId, group);
      if (sameGroupImages(group, defaultGroupImages())) groups.delete(editGroupId);
      else groups.set(editGroupId, cloneGroupImages(group));
      sync();
    },

    /** A split or copied group starts with an independent copy of its source group's values */
    copyGroup(fromEditGroupId, toEditGroupId) {
      live();
      if (groups.has(fromEditGroupId)) groups.set(toEditGroupId, cloneGroupImages(groups.get(fromEditGroupId)));
      else groups.delete(toEditGroupId);
      sync();
    },

    /** A new tile made from another (partial move, split) keeps that tile's selected base */
    copyBase(fromTileId, toTileId) {
      live();
      if (fromTileId === toTileId) return;
      stopCapture(toTileId);
      if (bases.has(fromTileId)) {
        // A replacement is not committed before validation; copy the current base.
        bases.set(toTileId, copyBase(bases.get(fromTileId)));
      } else {
        bases.delete(toTileId);
        const capture = captures.get(fromTileId);
        if (capture) {
          // Both tiles need the same selected original, even if the first capture has
          // not finished. Share this attempt, not any future selection of either tile.
          captures.set(toTileId, capture);
          capture.tiles.add(toTileId);
        }
      }
      sync();
    },

    /** Forgets everything that is no longer in the document */
    retain({ tileIds, editGroupIds }) {
      live();
      // A capture abort can call back after a base has already been removed.
      recordGeneration++;
      const tiles = new Set(tileIds);
      const groupSet = new Set(editGroupIds);
      for (const id of [...bases.keys()]) if (!tiles.has(id)) bases.delete(id);
      for (const id of [...captures.keys()]) if (!tiles.has(id)) stopCapture(id);
      for (const id of [...groups.keys()]) if (!groupSet.has(id)) groups.delete(id);
      sync();
    },

    /**
     * What a tile draws: { base, foreground, background, values } where foreground is the group's
     * override or the tile's base (each { attachmentId, artworkId?, origin? } or null) and values is
     * the group's C07 values. identity says the legacy cover draw applies.
     */
    drawn(tileId, editGroupId) {
      const values = self.groupOf(editGroupId);
      const selected = self.baseOf(tileId);
      const base = drawingImageBase(selected ?? null);
      return {
        base,
        foreground: values.foreground ?? drawingImageBase(base),
        background: values.background,
        values,
        identity: isIdentity(values),
        captured: selected !== undefined,
      };
    },

    /** This document's view of an original (an object URL revoked with the document) */
    urlOf: (attachmentId) => holder.url(attachmentId),
    /** The C03 attachment row { id, mime, byteLength, widthPx, heightPx } of an original */
    rowOf: (attachmentId) => store.row(attachmentId),

    /** One publication check for a synchronous filmstrip list. Each later read checks anew. */
    cutoutSources(doc, requirePublished) {
      requirePublished();
      requireSettled();
      const generation = recordGeneration;
      const isCurrent = () => {
        try {
          requirePublished();
          return !released && !captures.size && generation === recordGeneration;
        } catch {
          return false;
        }
      };
      const sources = new Map();
      for (const { tileId, editGroupId } of tilesOf(doc)) {
        if (!bases.has(tileId)) continue;
        const source = cutoutSource({
          store, base: bases.get(tileId), group: groups.get(editGroupId) ?? defaultGroupImages(),
        }, isCurrent);
        if (source) sources.set(tileId, Object.freeze(source));
      }
      return sources;
    },

    /** The C07 record for Save Project (throws 'missing-base' while a base is not captured) */
    record: (owners) => imagesRecordOf({ baseOf: self.baseOf, groupOf: (id) => groups.get(id) }, owners),
    /** Map attachment ID -> original bytes for every reference of a record */
    originalsOf(record) {
      const ids = new Set();
      for (const row of record.byTile) if (row.base) ids.add(row.base.attachmentId);
      for (const row of record.byEdit) for (const layer of LAYERS) if (row[layer]) ids.add(row[layer].attachmentId);
      return store.originals(ids);
    },

    /**
     * Stable C07 contribution to a checked committed Save snapshot. Store originals()
     * returns independent byte copies. The caller owns the other records and the
     * actual committed operation/selection generation for the entire Save.
     */
    captureCheckedProject(owners, { acceptsBlank, pdfDeck = null } = {}) {
      const { record, ids } = checkedRecord(owners);
      for (const { tileId, base } of record.byTile) {
        if (base === null && (typeof acceptsBlank !== 'function' || acceptsBlank(tileId) !== true)) {
          throw new ArtStateError('invalid', { tileId, reason: 'blank-source-unverified' });
        }
      }
      if (pdfDeck === null) return { record, originals: store.originals(ids) };
      const plan = liveArtPlan(pdfDeck, record);
      const originals = new Map();
      const rows = [];
      for (const [id, { tileId, editGroupId }] of pdfPictureOwners(plan)) {
        if (!store.has(id)) {
          throw new ArtStateError('unavailable', {
            reason: 'pdf-picture-unavailable', tileId, editGroupId, attachmentId: id,
          });
        }
        rows.push(store.row(id));
        originals.set(id, store.bytes(id));
      }
      return { record, originals, rows: Object.freeze(rows), plan };
    },

    /** Assert this document still matches the same checked logical C07 input. */
    assertCheckedRecord(rows) {
      checkedLeasePlan(rows);
    },

    /** Recheck just this document's custody after joining the host's exact checked rows.
     * The caller must still guard the currency of those rows and its own operation. */
    bindCheckedRecord(rows) {
      const generation = recordGeneration;
      checkedLeasePlan(rows);
      const assertCurrent = () => {
        requireSettled();
        if (recordGeneration !== generation) throw new ArtStateError('changed', { reason: 'checked-record' });
      };
      assertCurrent();
      return assertCurrent;
    },

    /**
     * Independent full C07 closure for a checked preview or frozen output snapshot.
     * Reconcile the real document with the same immutable joined records first, then
     * use a new holder's own URL/byte custody. Changing or retiring this document
     * subsequently cannot change the leased logical values or release its originals.
     */
    leaseCheckedArt(rows, { label: leaseLabel = 'checked-art', acceptsBlank } = {}) {
      const { plan, ids } = checkedLeasePlan(rows);
      for (const { tileId, base } of plan.tiles) {
        if (base === null && (typeof acceptsBlank !== 'function' || acceptsBlank(tileId) !== true)) {
          throw new ArtStateError('invalid', { tileId, reason: 'blank-source-unverified' });
        }
      }
      const lease = store.holder(leaseLabel);
      try {
        lease.set(ids);
        return checkedArtLease(store, lease, plan, ids);
      } catch (error) {
        failAfterCleanup(error, [lease]);
      }
    },

    /** A same-store editor source from an actual committed C01 document. The host
     * owns the current root/operation check, including successful checked restore.
     * The editor may retain originals and prepare a draft; it cannot change this
     * published document through this token.
     */
    editorSource(doc, tileId, editGroupId, { operation, isCurrent, acceptsBlank, convertedPlacement } = {}) {
      live();
      if (operation === null || !['object', 'symbol'].includes(typeof operation) ||
          typeof isCurrent !== 'function' || typeof doc?.instance !== 'string' || doc.instance === '' ||
          !Number.isSafeInteger(doc.revision) || doc.revision < 0 || !Object.isFrozen(doc) ||
          !Array.isArray(doc?.copies) || !Object.isFrozen(doc.copies) || !doc.copies.every(Object.isFrozen)) {
        throw new ArtStateError('invalid', { reason: 'editor-owner' });
      }
      validateDeck(doc);
      const tiles = tilesOf(doc);
      const tile = tiles.find((row) => row.tileId === tileId && row.editGroupId === editGroupId);
      if (!tile) throw new ArtStateError('invalid', { tileId, editGroupId, reason: 'owner-association' });
      const owners = {
        tileOrder: tiles.map((row) => row.tileId),
        groupOrder: [...new Set(tiles.map((row) => row.editGroupId))],
      };
      const { record } = checkedRecord(owners);
      liveArtPlan(doc, record);
      const base = self.baseOf(tileId);
      const group = self.groupOf(editGroupId);
      const converted = isConvertedCatalogBase(base);
      if (converted !== Boolean(convertedPlacement) ||
          (converted && ((group.foreground !== null && !hasUploadedForeground(group)) ||
            typeof convertedPlacement.isCurrent !== 'function' ||
            !sameAttachment(store.row(base.attachmentId), convertedPlacement.attachment)))) {
        throw new ArtStateError('invalid', { tileId, editGroupId, reason: 'converted-editor-owner' });
      }
      const unchanged = () => !released && captures.size === 0 && bases.has(tileId) &&
        sameBase(base, bases.get(tileId)) && sameGroupImages(group, self.groupOf(editGroupId));
      const current = () => {
        if (!unchanged()) return false;
        try {
          return isCurrent(doc, operation) === true &&
            (!converted || convertedPlacement.isCurrent() === true) &&
            (base !== null || (typeof acceptsBlank === 'function' && acceptsBlank(tileId) === true)) && unchanged();
        } catch {
          return false;
        }
      };
      if (!current()) throw new ArtStateError('changed', { tileId, editGroupId, reason: 'editor-owner' });
      const source = Object.freeze({ doc, operation, tileId, editGroupId, copyIds: Object.freeze(tile.copyIds),
        ...(converted ? { kind: 'converted-placement' } : {}) });
      editorSources.set(source, { store, base, group, isCurrent: current });
      return source;
    },

    /** Lets every original go (the document was replaced or closed). */
    release() {
      if (!released) {
        released = true;
        for (const id of [...captures.keys()]) stopCapture(id);
      }
      // The logical document stays closed even if release fails. Retry only the
      // actual remaining owned holder cleanup, never reopen or reacquire it.
      holder.release();
    },
  };
  return self;
}

/** Select only C07 originals from the checked stage. The back has its own owner. */
function stagedArtEntries(refs, staged, attachmentRows = null) {
  if (!(staged instanceof Map)) throw new ArtStateError('invalid', { reason: 'staged-input' });
  const seen = new Set();
  const entries = [];
  for (const ref of refs) {
    const id = ref.attachmentId;
    if (seen.has(id)) continue;
    seen.add(id);
    if (!staged.has(id)) throw new ArtStateError('unknown-original', ref);
    const original = staged.get(id);
    if (!original || !(original.bytes instanceof Uint8Array)) {
      throw new ArtStateError('invalid', { ...ref, reason: 'staged-original' });
    }
    const { mime, byteLength, widthPx, heightPx, bytes } = original;
    const row = attachmentRows?.get(id);
    if (attachmentRows && (!row || row.id !== id || row.mime !== mime ||
        row.byteLength !== byteLength || row.widthPx !== widthPx || row.heightPx !== heightPx)) {
      throw new ArtStateError('invalid', { ...ref, reason: 'staged-metadata' });
    }
    entries.push({ id, mime, byteLength, widthPx, heightPx, bytes });
  }
  return entries;
}

/**
 * Builds a document's images from a previously checked project record and exact staged
 * originals. Preflight the entire named C07 batch, including hidden bases, before any
 * intake acquisition. The store compares actual bytes and metadata for any shared ID.
 * The caller supplies the original checked stage; neither this synchronous constructor
 * nor checkedHolder establishes archive or decode provenance.
 */
export function documentArtFromRecord(store, data, staged, { label = 'prepared', allowConverted = false } = {}) {
  const refs = checkedImageReferences(data, { allowConverted });
  const entries = stagedArtEntries(refs, staged);
  const intake = store.checkedHolder(entries, { label: `${label}:restore` });
  let art = null;
  try {
    art = createDocumentArt(store, { label });
    for (const { tileId, base } of data.byTile) art.setBase(tileId, base);
    for (const { editGroupId, ...group } of data.byEdit) art.setGroup(editGroupId, group);
  } catch (error) {
    failAfterCleanup(error, [art, intake]);
  }
  try {
    intake.release();
  } catch (error) {
    failAfterCleanup(error, [art], [intake]);
  }
  return art;
}

/** Own the retained artwork of one reserved custom creator tile.
 * The P02 reservation supplies its actual committed parent and exact prospective
 * proposal; neither the existing deck nor its publication is used as a mutable
 * art document. An optional earlier draft is a real P07 capture expressly
 * accepted by that same reservation before a type transition.
 */
export async function prepareProspectiveArtSource(proposal, {
  parentDoc, reservation, signal, isCurrent, previousDraft, acceptsDraft,
} = {}) {
  const { doc, card, base, source: original, duplicateArt, tileId, editGroupId, copyIds } = proposal ?? {};
  if (!proposal || !Object.isFrozen(proposal) || typeof proposal.isCurrent !== 'function' ||
      reservation === null || !['object', 'symbol'].includes(typeof reservation) ||
      (typeof reservation === 'object' && !Object.isFrozen(reservation)) ||
      typeof signal?.aborted !== 'boolean' || typeof isCurrent !== 'function' ||
      !parentDoc || !doc || doc === parentDoc || !Object.isFrozen(parentDoc) || !Object.isFrozen(doc) ||
      !Array.isArray(parentDoc.copies) || !Object.isFrozen(parentDoc.copies) || !parentDoc.copies.every(Object.isFrozen) ||
      !Array.isArray(doc.copies) || !Object.isFrozen(doc.copies) || !doc.copies.every(Object.isFrozen) ||
      !Object.isFrozen(parentDoc.editGroups) || !Object.isFrozen(doc.editGroups) ||
      !Array.isArray(copyIds) || !Object.isFrozen(copyIds) || copyIds.length !== 1 ||
      typeof parentDoc.instance !== 'string' || parentDoc.instance === '' ||
      !Number.isSafeInteger(parentDoc.revision) || parentDoc.revision < 0 ||
      doc.instance !== parentDoc.instance || doc.revision !== parentDoc.revision + 1) {
    throw new ArtStateError('invalid', { reason: 'creator-reservation' });
  }
  validateDeck(parentDoc);
  validateDeck(doc);
  const copyId = copyIds[0];
  const copy = doc.copies.find((entry) => entry.copyId === copyId);
  const existing = doc.copies.filter((entry) => entry.copyId !== copyId);
  if (!copy || existing.length !== parentDoc.copies.length ||
      existing.some((entry, i) => entry !== parentDoc.copies[i]) ||
      parentDoc.copies.some((entry) => entry.copyId === copyId || entry.tileId === tileId) ||
      Object.hasOwn(parentDoc.editGroups, editGroupId) ||
      copy.tileId !== tileId || copy.editGroupId !== editGroupId || copy.section !== proposal.section ||
      copy.kind !== 'custom' || copy.canonicalId !== null || copy.artworkId !== null ||
      copy.rawPasscode !== null || copy.artLinkId !== null || copy.exchangePasscode !== null ||
      doc.editGroups[editGroupId]?.defaultKey !== null) {
    throw new ArtStateError('invalid', { tileId, editGroupId, reason: 'creator-reservation' });
  }

  let active = true;
  const current = () => active && !signal.aborted && proposal.isCurrent() === true &&
    isCurrent(proposal, reservation, signal) === true && proposal.isCurrent() === true && active && !signal.aborted;
  const requireCurrent = () => {
    if (signal.aborted) throw new ArtStateError('cancelled');
    if (!current()) throw new ArtStateError('changed', { tileId, editGroupId, reason: 'creator-reservation' });
  };
  requireCurrent();
  if (!card || !Object.isFrozen(card) || !base || !Object.isFrozen(base) || typeof card.id !== 'string' ||
      card.id === '' || typeof card.customCard !== 'string' ||
      card.customCard === '' || base.id !== card.id ||
      (!duplicateArt && (card.sourceId != null || card.card_images))) {
    throw new ArtStateError('missing-base', { tileId, reason: 'creator-original' });
  }

  // Type transitions may carry only a captured P07 draft from this same
  // reservation and owner identities, explicitly accepted by the reservation.
  const requirePrevious = () => {
    if (previousDraft == null) return null;
    const previous = prospectiveDrafts.get(previousDraft);
    if (!previous || previous.reservation !== reservation || previous.parentDoc !== parentDoc ||
        previous.tileId !== tileId || previous.editGroupId !== editGroupId || previous.copyId !== copyId ||
        typeof acceptsDraft !== 'function' || acceptsDraft(previousDraft, proposal, reservation, signal) !== true) {
      throw new ArtStateError('changed', { tileId, editGroupId, reason: 'creator-draft' });
    }
    requireCurrent();
    return previous;
  };
  const previous = requirePrevious();
  const group = cloneGroupImages(previous?.group ?? duplicateArt?.group ?? defaultGroupImages());
  const entries = new Map();
  let baseId = duplicateArt?.base?.attachmentId ?? null;
  if (duplicateArt) {
    if (duplicateArt.replaceForeground && baseId !== null) {
      group.foreground = { origin: 'upload', attachmentId: baseId };
      for (const mode of MODES) group[mode].foreground = defaultLayer();
    }
    if (!(duplicateArt.originals instanceof Map) ||
        validateImagesRecord({ byEdit: [{ editGroupId, ...group }] }).length ||
        (card.sourceId != null && (baseId === null || (group.foreground && group.foreground.origin !== 'upload')))) {
      throw new ArtStateError('invalid', { tileId, reason: 'creator-original' });
    }
    for (const { attachmentId } of [duplicateArt.base, ...(!previous ? [group.foreground, group.background] : [])].filter(Boolean)) {
      if (entries.has(attachmentId)) continue;
      const captured = await captureBytes(duplicateArt.originals.get(attachmentId), { signal });
      requireCurrent();
      if (captured.id !== attachmentId) throw new ArtStateError('invalid', { tileId, reason: 'creator-original' });
      entries.set(attachmentId, captured);
    }
  }
  if (baseId === null && card.sourceId == null) {
    if (!original || !Object.isFrozen(original) || original.kind !== 'generated' ||
        original.artworkId !== null || original.cardJson !== card ||
        original.mime !== 'image/png' || typeof original.dataUrl !== 'string' ||
        !original.dataUrl.startsWith('data:image/png;base64,') || original.dataUrl !== base.artworkUrl ||
        base.artworkFallbackUrl !== '' || typeof original.copyBytes !== 'function') {
      throw new ArtStateError('missing-base', { tileId, reason: 'creator-original' });
    }
    const checked = await captureGenerated(original.dataUrl, { signal });
    requireCurrent();
    const received = original.copyBytes();
    const bytes = received instanceof Uint8Array ? new Uint8Array(received) : null;
    requireCurrent();
    if (checked.id !== original.attachmentId || checked.mime !== original.mime ||
        checked.byteLength !== original.byteLength || checked.widthPx !== original.widthPx ||
        checked.heightPx !== original.heightPx || bytes === null ||
        bytes.byteLength !== checked.byteLength || bytes.some((byte, i) => byte !== checked.bytes[i])) {
      throw new ArtStateError('invalid', { tileId, reason: 'creator-original' });
    }
    baseId = checked.id;
    entries.set(baseId, checked);
  }
  requirePrevious();

  const store = createArtStore();
  const retained = store.checkedHolder([...entries.values(), ...(previous?.entries ?? [])], { label: 'creator-art' });
  let listening = false;
  let cleanupFailure = null;
  const release = () => {
    active = false;
    if (listening) {
      signal.removeEventListener('abort', onAbort);
      listening = false;
    }
    try {
      retained.release();
      cleanupFailure = null;
    } catch (error) {
      cleanupFailure = error;
      throw error;
    }
    return true;
  };
  const onAbort = () => {
    // Abort revokes this source even when cleanup needs to be retried by the
    // reservation. An active editor opening still owns its independent holds.
    try { release(); } catch { /* retained in cleanupFailure */ }
  };
  try {
    requireCurrent();
    requirePrevious();
    const token = Object.freeze({
      kind: 'prospective', doc, operation: proposal, reservation, tileId, editGroupId, copyIds,
    });
    editorSources.set(token, {
      store, base: { artworkId: null, attachmentId: baseId }, group, isCurrent: current, parentDoc,
      cutoutOriginalId: duplicateArt?.replaceForeground ? null : previous?.cutoutOriginalId,
      localForegroundOnly: Boolean(duplicateArt && card.sourceId != null),
    });
    signal.addEventListener('abort', onAbort, { once: true });
    listening = true;
    requireCurrent();
    return Object.freeze({ source: token, release, get cleanupFailure() { return cleanupFailure; } });
  } catch (error) {
    const owner = { release };
    if (cleanupFailure) {
      failAfterCleanup(new AggregateError([error, cleanupFailure], 'Creator artwork preparation and cleanup failed'), [], [owner]);
    }
    failAfterCleanup(error, [owner]);
  }
}

/**
 * Verify the current host's completed-draw JPEG receipt. The host proves
 * verified C02 ownership and the actual selected draw. This check binds the
 * receipt to the present tile and independently verifies the bytes.
 */
async function captureConvertedBase(doc, tile, base, { operation, signal, requireCurrent }) {
  const receipt = base.converted;
  const attachment = receipt?.attachment;
  const { cardJson, address } = base;
  const selectedIsCurrent = () => base.cardJson === cardJson && base.address === address &&
    base.artworkId === tile.artworkId && base.selectedId === tile.artworkId &&
    Array.isArray(cardJson?.card_images) && catalogArtAddress(cardJson, tile.artworkId) === address;
  const refuse = (reason) => {
    throw new ArtStateError('invalid', { tileId: tile.tileId, editGroupId: tile.editGroupId, reason });
  };
  if (base.kind !== 'catalog' || tile.kind !== 'catalog' ||
      typeof tile.canonicalId !== 'string' || !/^[1-9][0-9]*$/.test(tile.canonicalId) ||
      typeof tile.artworkId !== 'string' || !/^[1-9][0-9]*$/.test(tile.artworkId) ||
      typeof address !== 'string' || address === '' || !selectedIsCurrent() ||
      ['bytes', 'original', 'stageOriginal', 'unresolvedSource', 'unresolvedArchiveSource'].some((key) => Object.hasOwn(base, key)) ||
      !receipt || !Object.isFrozen(receipt) || Object.hasOwn(receipt, 'stageConverted') ||
      receipt.provenance !== CONVERTED_CATALOG_PROVENANCE ||
      receipt.doc !== doc || receipt.operation !== operation || receipt.signal !== signal ||
      receipt.tileId !== tile.tileId || receipt.editGroupId !== tile.editGroupId ||
      receipt.canonicalId !== tile.canonicalId || receipt.artworkId !== tile.artworkId ||
      !Array.isArray(receipt.copyIds) || !Object.isFrozen(receipt.copyIds) ||
      receipt.copyIds.length !== tile.copyIds.length || !tile.copyIds.every((id, i) => id === receipt.copyIds[i]) ||
      receipt.address !== base.address || typeof receipt.copyBytes !== 'function' || typeof receipt.isCurrent !== 'function' ||
      !attachment || !Object.isFrozen(attachment) || Reflect.ownKeys(attachment).length !== attachmentFields.length ||
      !attachmentFields.every((key) => Object.hasOwn(attachment, key)) || attachment.mime !== 'image/jpeg') {
    refuse('converted-base-owner');
  }
  const assertCurrent = (sweep) => {
    requireCurrent(sweep);
    if (base.converted !== receipt || !selectedIsCurrent() || receipt.isCurrent(sweep) !== true) {
      throw new ArtStateError('changed', { tileId: tile.tileId, reason: 'converted-base-owner' });
    }
    requireCurrent(sweep);
  };
  assertCurrent();
  const bytes = receipt.copyBytes();
  assertCurrent();
  const source = await captureBytes(bytes, { signal });
  assertCurrent();
  if (!sameAttachment(attachment, source)) refuse('converted-base-custody');
  return { source, assertCurrent };
}

/** Prepare one publication of a committed C01 document from its actual source-owner inputs.
 * isCurrent(doc, operation, signal) binds the complete selected-source and edit generation
 * as well as the document. baseOf(tile) returns the owner's selected source:
 *   { kind: 'generated', artworkId: null, cardJson, dataUrl } (the actual generated original),
 *   { kind: 'catalog', artworkId, cardJson, selectedId, address, bytes } (original bytes already
 *     retained from that precise selected catalog artwork, including a local derivative;
 *     an unresolved ordinary catalog tile additionally requires its current unresolvedSource
 *     receipt of the same service entry, selected artwork and original metadata,
 *     or unresolvedArchiveSource for its own checked restored original), or
 *   { kind: 'catalog', artworkId, cardJson, selectedId, address, converted }, with the
 *     verified ordinary owner's separate accepted JPEG receipt and independent byte copier, or
 *   { kind: 'blank', artworkId: null } (intentional absence, independently confirmed by acceptsBlank).
 * groupOf(editGroupId) returns the complete committed group values (mode, normal, overframe),
 * with each layer explicitly null, { origin, bytes, attachmentId? }, or an upload's retained
 * { origin: 'upload', blob, attachmentId? }. The optional ID
 * is an already committed original identity. These are owner-supplied stable inputs; this
 * producer checks actual bytes with the real decoder and does not acquire a remote original
 * from a URL, infer one from a rendered picture, or choose an alternate on the owner's behalf.
 */
export async function prepareLiveDocumentArt(doc, {
  operation, signal, isCurrent, baseOf, groupOf, acceptsBlank, label = 'published-art',
} = {}) {
  if (operation === null || !['object', 'symbol'].includes(typeof operation) ||
      typeof signal?.aborted !== 'boolean' || typeof isCurrent !== 'function' ||
      typeof baseOf !== 'function' || typeof groupOf !== 'function' ||
      typeof doc?.instance !== 'string' || doc.instance === '' ||
      !Number.isSafeInteger(doc.revision) || doc.revision < 0 ||
      !Object.isFrozen(doc) || !Array.isArray(doc.copies) || !Object.isFrozen(doc.copies) ||
      !doc.copies.every(Object.isFrozen) || !Object.isFrozen(doc.editGroups)) {
    throw new ArtStateError('invalid', { reason: 'live-input' });
  }
  const requireCurrent = (sweep) => {
    if (signal.aborted) throw new ArtStateError('cancelled');
    const current = isCurrent(doc, operation, signal, sweep);
    if (signal.aborted) throw new ArtStateError('cancelled');
    if (current !== true) throw new ArtStateError('changed', { reason: 'owner-association' });
  };
  requireCurrent();
  validateDeck(doc);
  const tiles = tilesOf(doc).map((tile) => Object.freeze({ ...tile, copyIds: Object.freeze(tile.copyIds) }));
  const owners = {
    tileOrder: tiles.map((tile) => tile.tileId),
    groupOrder: [...new Set(tiles.map((tile) => tile.editGroupId))],
  };
  const blanks = new Map();
  const sourceAssertions = [];
  const convertedCatalogRows = [];
  const requireBlank = (tile, covered, sweep) => {
    if ((!covered && tile.artworkId !== null) || typeof acceptsBlank !== 'function' ||
        acceptsBlank(tile, doc, operation, signal) !== true) {
      throw new ArtStateError('invalid', { tileId: tile.tileId, reason: 'blank-source-unverified' });
    }
    requireCurrent(sweep);
  };
  const store = createArtStore();
  const intake = store.holder(`${label}:intake`);
  const remember = (source) => {
    requireCurrent();
    return intake.add(source);
  };
  let art = null;
  let plan;
  try {
    art = createDocumentArt(store, { label });
    for (const tile of tiles) {
      // Read each tile's own source, even when several tiles share an edit group.
      requireCurrent();
      const base = baseOf(tile);
      requireCurrent();
      if (!base || base.artworkId !== tile.artworkId) {
        throw new ArtStateError('missing-base', { tileId: tile.tileId, reason: 'source-publication' });
      }
      if (Object.hasOwn(base, 'converted')) {
        const captured = await captureConvertedBase(doc, tile, base, { operation, signal, requireCurrent });
        captured.assertCurrent();
        const attachmentId = remember(captured.source);
        const provenance = CONVERTED_CATALOG_PROVENANCE;
        art.setBase(tile.tileId, { artworkId: tile.artworkId, attachmentId, provenance });
        convertedCatalogRows.push(Object.freeze({
          tileId: tile.tileId, editGroupId: tile.editGroupId, copyIds: tile.copyIds,
          canonicalId: tile.canonicalId, artworkId: tile.artworkId, provenance,
          attachment: art.rowOf(attachmentId),
        }));
        sourceAssertions.push(captured.assertCurrent);
        continue;
      }
      if (base.kind === 'blank' || base.kind === 'uploaded') {
        const covered = base.kind === 'uploaded';
        if (covered && groupOf(tile.editGroupId)?.foreground?.origin !== 'upload') {
          throw new ArtStateError('invalid', { tileId: tile.tileId, reason: 'upload-source-unverified' });
        }
        requireBlank(tile, covered);
        blanks.set(tile.tileId, { tile, covered });
        art.setBase(tile.tileId, null);
        continue;
      }
      let source;
      const catalogTile = tile.kind === 'catalog' || tile.kind === 'catalogToken';
      if (base?.kind === 'generated') {
        const { cardJson, dataUrl } = base;
        const generated = (tile.kind === 'blankMonsterToken' && cardJson?.blankToken === 'monster') ||
          (tile.kind === 'blankNonMonsterToken' && cardJson?.blankToken === 'nonmonster') ||
          (tile.kind === 'custom' && typeof cardJson?.customCard === 'string' && !cardJson.card_images);
        if (!generated || tile.artworkId !== null) {
          throw new ArtStateError('invalid', { tileId: tile.tileId, reason: 'generated-source' });
        }
        source = await captureGenerated(dataUrl, { signal });
      } else if (base.kind === 'catalog' && tile.kind === 'catalog' && tile.canonicalId === null) {
        const captured = await captureUnresolvedCatalogOriginal(doc, tile, base, {
          operation, signal, isCurrent,
          assertArchiveOriginal(token, ownerDoc) {
            if (ownerDoc !== doc || transferredRestoredOriginal(token, doc.instance) === null) {
              throw new ArtStateError('changed', { tileId: tile.tileId, reason: 'restored-original' });
            }
            return token;
          },
        });
        captured.assertCurrent();
        source = captured.source;
        sourceAssertions.push(captured.assertCurrent);
      } else if (base?.kind === 'catalog') {
        const { cardJson, selectedId, address, bytes } = base;
        const selected = typeof selectedId === 'string' && /^[1-9][0-9]*$/.test(selectedId);
        const cardId = cardJson?.id;
        const sourceId = cardJson?.sourceId;
        const cardIdentity = (typeof cardId === 'string' || Number.isSafeInteger(cardId)) &&
          /^[1-9][0-9]*$/.test(String(cardId));
        let sameCatalogOwner = cardIdentity && String(cardId) === tile.canonicalId;
        if (catalogTile && cardIdentity && !sameCatalogOwner) {
          // The service can return a card under an alternate artwork passcode.
          // C02 must identify both that passcode and the selected art as this tile's.
          const reference = getReferenceState();
          const view = reference.state === 'ready' ? reference.view : null;
          const alias = view?.resolve(String(cardId));
          sameCatalogOwner = alias?.match === 'alias' && alias.canonicalId === tile.canonicalId &&
            view.artwork(tile.canonicalId, tile.artworkId) === tile.artworkId &&
            view.tokenStatus(tile.canonicalId) === (tile.kind === 'catalogToken' ? 'token' : 'nonToken');
          if (sameCatalogOwner) {
            sourceAssertions.push(() => {
              if (getReferenceState() !== reference) {
                throw new ArtStateError('changed', { tileId: tile.tileId, reason: 'selected-original' });
              }
            });
          }
        }
        const identity = catalogTile
          ? sameCatalogOwner && tile.artworkId === selectedId
          : tile.kind === 'custom' && tile.artworkId === null && typeof cardJson?.customCard === 'string' &&
            (typeof sourceId === 'string' || Number.isSafeInteger(sourceId)) && /^[1-9][0-9]*$/.test(String(sourceId));
        if (!selected || !identity || typeof address !== 'string' || address === '' ||
            catalogArtAddress(cardJson, selectedId) !== address || !(bytes instanceof Uint8Array)) {
          throw new ArtStateError('invalid', { tileId: tile.tileId, reason: 'selected-original' });
        }
        source = await captureBytes(bytes, { signal });
      } else {
        throw new ArtStateError('missing-base', { tileId: tile.tileId, reason: 'source-publication' });
      }
      art.setBase(tile.tileId, { artworkId: tile.artworkId, attachmentId: remember(source) });
    }

    for (const editGroupId of owners.groupOrder) {
      requireCurrent();
      const group = groupOf(editGroupId);
      requireCurrent();
      if (!group || Object.hasOwn(group, 'editGroupId') || !Object.hasOwn(group, 'foreground') || !Object.hasOwn(group, 'background')) {
        throw new ArtStateError('invalid', { editGroupId, reason: 'group-source-publication' });
      }
      const values = { ...group, foreground: null, background: null };
      const problems = validateImagesRecord({ byEdit: [{ editGroupId, ...values }] });
      if (problems.length) throw new ArtStateError('invalid', { editGroupId, problems });
      const committed = cloneGroupImages(values);
      for (const layer of LAYERS) {
        const input = group[layer];
        if (input === null) continue;
        if (!input || !ORIGINS.includes(input.origin)) {
          throw new ArtStateError('invalid', { editGroupId, layer, reason: 'layer-source-publication' });
        }
        const { origin, bytes, blob, attachmentId } = input;
        let source;
        if (bytes instanceof Uint8Array && blob === undefined) {
          source = await captureBytes(bytes, { origin, signal });
        } else if (origin === 'upload' && blob instanceof Blob && bytes === undefined) {
          source = await captureFile(blob, { signal });
        } else {
          throw new ArtStateError('invalid', { editGroupId, layer, reason: 'layer-source-publication' });
        }
        if (attachmentId !== undefined && attachmentId !== source.id) {
          throw new ArtStateError('invalid', { editGroupId, layer, reason: 'original-changed' });
        }
        committed[layer] = { origin, attachmentId: remember(source) };
      }
      art.setGroup(editGroupId, committed);
    }
    plan = liveArtPlan(doc, art.record(owners));
    requireCurrent();
    for (const { tile, covered } of blanks.values()) requireBlank(tile, covered);
    for (const assertCurrent of sourceAssertions) assertCurrent();
  } catch (error) {
    failAfterCleanup(error, [art, intake]);
  }
  try {
    intake.release();
  } catch (error) {
    failAfterCleanup(error, [art], [intake]);
  }

  // The root retains all named originals, including hidden bases. Independent
  // readers acquire their own holders and survive retirement of this root.
  const ids = [...new Set(plan.references.map((ref) => ref.attachmentId))];
  Object.freeze(convertedCatalogRows);
  let state = 'prepared';
  const requireState = (expected, sweep) => {
    if (state !== expected) throw new ArtStateError('changed', { reason: 'publication-ownership' });
    requireCurrent(sweep);
    for (const { tile, covered } of blanks.values()) requireBlank(tile, covered, sweep);
    for (const assertCurrent of sourceAssertions) assertCurrent(sweep);
    if (state !== expected) throw new ArtStateError('changed', { reason: 'publication-ownership' });
  };
  // Never share a check across events, awaits, editor calls or other readers.
  // A fresh ungrouped final check catches changes made by a source assertion.
  const requireEditorPublication = () => {
    if (!convertedCatalogRows.length && !blanks.size) return requireState('published');
    let active = true;
    const sweep = Object.freeze({ get active() { return active; } });
    try {
      requireState('published', sweep);
    } finally {
      active = false;
    }
    requireCurrent();
    if (state !== 'published') throw new ArtStateError('changed', { reason: 'publication-ownership' });
  };
  const publication = Object.freeze({
    doc,
    operation,
    cutoutSources: () => art.cutoutSources(doc, requireEditorPublication),
    editorSource(tileId, editGroupId, { convertedPlacement } = {}) {
      requireEditorPublication();
      return art.editorSource(doc, tileId, editGroupId, {
        operation,
        isCurrent() {
          requireEditorPublication();
          return true;
        },
        acceptsBlank: (id) => blanks.has(id),
        convertedPlacement,
      });
    },
    capture({ forPdf = false } = {}) {
      requireState('published');
      const result = art.captureCheckedProject(plan, {
        acceptsBlank: (tileId) => blanks.has(tileId), pdfDeck: forPdf ? doc : null,
      });
      requireState('published');
      // The host checks the current project capture and adds its instance and
      // composite revision. The C01 doc revision is not that project revision.
      return convertedCatalogRows.length ? { ...result, convertedCatalogRows } : result;
    },
    lease() {
      requireState('published');
      const holder = store.holder(`${label}:reader`);
      try {
        holder.set(ids);
        requireState('published');
        return Object.freeze({ ...checkedArtLease(store, holder, plan, ids), doc, operation });
      } catch (error) {
        failAfterCleanup(error, [holder]);
      }
    },
    release() {
      state = 'closed';
      art.release();
    },
  });
  return Object.freeze({
    transfer(ownerOperation) {
      if (ownerOperation !== operation) throw new ArtStateError('changed', { reason: 'publication-ownership' });
      requireState('prepared');
      state = 'published';
      return publication;
    },
    discard(ownerOperation) {
      if (ownerOperation !== operation || state === 'published' || state === 'closed' || state === 'discarded') return false;
      state = 'discarding';
      art.release();
      state = 'discarded';
      return true;
    },
  });
}

/**
 * Detached checked Open contribution. The host supplies the exact final P13 candidate,
 * P02 frame and original operation/signal; isBound(frame, operation, candidate, signal)
 * is the host's exact frame+candidate association check, including the P02 binding.
 * hasStageCustody attests the upstream producer's stable original bytes and trusted
 * decode through staging and handoff. acceptsBlank checks the actual same-operation,
 * source-owner decision for each null base. The current host has no such integrated adapter.
 * This function cannot authenticate a forged owner predicate or install a project.
 */
export async function prepareCheckedDocumentArt(candidate, frame, {
  operation, signal, isBound, hasStageCustody, acceptsBlank, label = 'prepared', storeOptions,
} = {}) {
  const { parts, staged, checked } = candidate ?? {};
  const version = parts?.version;
  if (![2, 3, 4].includes(version) || checked?.projectVersion !== version ||
      frame?.rows?.projectVersion !== version || frame.rows.records !== parts.records ||
      !Array.isArray(parts.attachments) || !(staged instanceof Map) ||
      operation === null || !['object', 'symbol'].includes(typeof operation) ||
      typeof signal?.aborted !== 'boolean' || typeof isBound !== 'function') {
    throw new ArtStateError('invalid', { reason: 'checked-input' });
  }

  const requireBound = () => {
    if (signal.aborted) throw new ArtStateError('cancelled');
    const bound = isBound(frame, operation, candidate, signal);
    if (signal.aborted) throw new ArtStateError('cancelled');
    if (bound !== true) throw new ArtStateError('changed', { reason: 'owner-association' });
  };
  requireBound();
  const plan = checkedArtPlan(frame.rows);
  if (version >= 3) {
    // The stage's archive facts must belong to the actual detached C01 root,
    // including its new runtime instance and ordered immutable copy membership.
    const nextDoc = frame.nextDoc;
    if (!nextDoc || !Object.isFrozen(nextDoc) || typeof nextDoc.instance !== 'string' || nextDoc.instance === '' ||
        nextDoc.revision !== 0 ||
        !Array.isArray(nextDoc.copies) || !Object.isFrozen(nextDoc.copies) || !Object.isFrozen(nextDoc.editGroups) ||
        !Object.isFrozen(frame.rows) || !Object.isFrozen(parts.records) || nextDoc.copies.length !== plan.copies.length) {
      throw new ArtStateError('invalid', { reason: 'restored-original-owner' });
    }
    validateDeck(nextDoc);
    const copyKeys = ['copyId', 'tileId', 'editGroupId', 'section', 'kind', 'canonicalId', 'artworkId', 'artLinkId', 'rawPasscode'];
    if (nextDoc.copies.some((copy, i) => !Object.isFrozen(copy) ||
        copyKeys.some((key) => copy[key] !== plan.copies[i][key]))) {
      throw new ArtStateError('invalid', { reason: 'restored-original-owner' });
    }
    const nextTiles = tilesOf(nextDoc);
    const copyRows = new Map(plan.copies.map((copy) => [copy.copyId, copy]));
    const tileKeys = ['tileId', 'editGroupId', 'section', 'kind', 'canonicalId', 'artworkId', 'artLinkId'];
    if (nextTiles.length !== frame.rows.tiles.length || nextTiles.some((tile, i) => {
      const row = frame.rows.tiles[i];
      return tileKeys.some((key) => tile[key] !== row[key]) || !Array.isArray(row.copies) ||
        tile.copyIds.length !== row.copies.length || tile.copyIds.some((copyId, j) => row.copies[j] !== copyRows.get(copyId)) ||
        (row.settingsRow.unresolvedCatalogSource !== null && nextDoc.editGroups[tile.editGroupId]?.defaultKey !== null);
    })) {
      throw new ArtStateError('invalid', { reason: 'restored-original-owner' });
    }
  }
  // A checked local artworkId of null is not source-owner proof that a generated
  // original was intentionally omitted. Require the precise source decision for
  // each explicit blank, independently of printed-original absence.
  const requireBlankAcceptance = () => {
    for (const [i, tile] of plan.tiles.entries()) {
      if (tile.base === null && (typeof acceptsBlank !== 'function' ||
          acceptsBlank(frame.rows.tiles[i], candidate, frame, operation, signal) !== true)) {
        throw new ArtStateError('invalid', { tileId: tile.tileId, reason: 'blank-source-unverified' });
      }
    }
    requireBound();
  };
  const requireCustody = () => {
    requireBound();
    requireBlankAcceptance();
    if (plan.references.length > 0 &&
        (typeof hasStageCustody !== 'function' ||
         hasStageCustody(candidate, operation, signal) !== true)) {
      throw new ArtStateError('invalid', { reason: 'stage-custody' });
    }
    requireBound();
  };
  requireCustody();

  const rows = new Map(parts.attachments.map((row) => [row.id, row]));
  const entries = stagedArtEntries(plan.references, staged, rows);
  // Capture all actual views into private fixed buffers before any await, then hash
  // those exact buffers. P13 has already performed the complete decode; hashing
  // here binds the retained content and does not stand in for decode provenance.
  const snapshots = new Map();
  const typedArrayPrototype = Object.getPrototypeOf(Uint8Array.prototype);
  const bufferOf = Object.getOwnPropertyDescriptor(typedArrayPrototype, 'buffer').get;
  const byteLengthOf = Object.getOwnPropertyDescriptor(typedArrayPrototype, 'byteLength').get;
  const resizableOf = Object.getOwnPropertyDescriptor(ArrayBuffer.prototype, 'resizable')?.get;
  for (const { id, mime, byteLength, widthPx, heightPx, bytes } of entries) {
    const buffer = bufferOf.call(bytes);
    if (!(buffer instanceof ArrayBuffer) || (resizableOf && resizableOf.call(buffer)) ||
        byteLengthOf.call(bytes) !== byteLength) {
      throw new ArtStateError('invalid', { attachmentId: id, reason: 'staged-bytes' });
    }
    const copy = new Uint8Array(bytes);
    if (copy.byteLength !== byteLength) {
      throw new ArtStateError('invalid', { attachmentId: id, reason: 'staged-bytes' });
    }
    snapshots.set(id, { bytes: copy, mime, byteLength, widthPx, heightPx });
  }
  requireCustody();
  for (const [id, original] of snapshots) {
    if ((await attachmentIdOf(original.bytes)) !== id) {
      throw new ArtStateError('invalid', { attachmentId: id, reason: 'digest' });
    }
    requireBound();
  }
  requireCustody();

  // Deliberately isolated: an existing live store is neither consulted nor changed.
  const store = createArtStore(storeOptions);
  let art = null;
  try {
    art = documentArtFromRecord(store, plan.data, snapshots, { label, allowConverted: version === 4 });
    art.assertCheckedRecord(frame.rows);
    requireBound();
  } catch (error) {
    failAfterCleanup(error, [art]);
  }

  // The prepared owner owns only this isolated bundle. The host may transfer it
  // as part of a real separately validated synchronous root installation. Transfer
  // itself claims no install success; the recipient takes responsibility for it.
  let state = 'prepared';
  const archiveTransfer = { transferred: false };
  const restoredOriginals = new Map();
  const bundle = Object.freeze({
    store, art, plan,
    /** A checked archive origin, retained by the actual source owner before transfer. */
    restoredOriginalOf(tileId) {
      if (state !== 'prepared') throw new ArtStateError('changed', { reason: 'candidate-ownership' });
      requireCustody();
      const tile = frame.rows.tiles.find((row) => row.tileId === tileId);
      if (!tile) throw new ArtStateError('invalid', { tileId, reason: 'owner-association' });
      if (version < 3 || tile.settingsRow.unresolvedCatalogSource === null) return null;
      const base = art.baseOf(tileId);
      if (!base || Object.hasOwn(base, 'provenance') || !sameBase(base, tile.imageRow.base) ||
          frame.nextDoc.editGroups[tile.editGroupId]?.defaultKey !== null) {
        throw new ArtStateError('invalid', { tileId, reason: 'restored-original-owner' });
      }
      if (!restoredOriginals.has(tileId)) {
        const copyIds = frame.nextDoc.copies.filter((copy) => copy.tileId === tileId).map((copy) => copy.copyId);
        const token = Object.freeze({
          instance: frame.nextDoc.instance, tileId, editGroupId: tile.editGroupId, copyIds: Object.freeze(copyIds),
          artworkId: tile.artworkId, fact: tile.settingsRow.unresolvedCatalogSource,
          setNumber: tile.settingsRow.setNumber, language: frame.rows.language, originalRow: art.rowOf(base.attachmentId),
          textCurrent: tile.group.textRow.current, literalBase: tile.group.textRow.literal.base,
        });
        restoredOriginalTransfers.set(token, archiveTransfer);
        restoredOriginals.set(tileId, token);
      }
      requireCustody();
      return restoredOriginals.get(tileId);
    },
  });
  return Object.freeze({
    bundle,
    transfer(ownerOperation) {
      if (ownerOperation !== operation || state !== 'prepared') {
        throw new ArtStateError('changed', { reason: 'candidate-ownership' });
      }
      requireBound();
      art.assertCheckedRecord(frame.rows);
      requireBlankAcceptance();
      if (version >= 3) requireCustody();
      if (state !== 'prepared') throw new ArtStateError('changed', { reason: 'candidate-ownership' });
      state = 'transferred';
      archiveTransfer.transferred = true;
      return bundle;
    },
    discard(ownerOperation) {
      if (ownerOperation !== operation || state === 'transferred' || state === 'discarded') return false;
      state = 'discarding';
      art.release();
      state = 'discarded';
      return true;
    },
  });
}

// ---------------------------------------------------------------------------------------------
// What a tile draws (js/model.js puts this on the render model as model.art)

const copyModeValues = (values) => ({
  foreground: { ...values.foreground },
  background: { ...values.background },
  frameOpacity: values.frameOpacity,
  ...(values.effectTextOutline === undefined ? {} : { effectTextOutline: values.effectTextOutline }),
  ...(values.textOutlines === undefined ? {} : { textOutlines: values.textOutlines }),
  ...(values.frameRegionOpacity ? { frameRegionOpacity: Object.freeze({ ...values.frameRegionOpacity }) } : {}),
  ...(values.backgroundColor === undefined ? {} : { backgroundColor: values.backgroundColor }),
  ...(values.backgroundFrame === undefined ? {} : { backgroundFrame: Object.freeze({ ...values.backgroundFrame }) }),
});

/**
 * The images and values a tile of the committed document draws with:
 * { mode, identity, values, foreground, background }. foreground and background are
 * { url, w, h, attachmentId } or null; a null foreground means the tile's base is not captured,
 * so the model's own artwork address stays. values are the active mode's
 * { foreground, background, frameOpacity, frameRegionOpacity?, backgroundColor?, backgroundFrame?, effectTextOutline?, textOutlines? };
 * identity says the legacy cover draw applies.
 */
export function artForModel(docArt, tileId, editGroupId) {
  const drawn = docArt.drawn(tileId, editGroupId);
  const view = (ref) => {
    if (!ref) return null;
    const row = docArt.rowOf(ref.attachmentId);
    return { url: docArt.urlOf(ref.attachmentId), w: row.widthPx, h: row.heightPx, attachmentId: ref.attachmentId };
  };
  const { values } = drawn;
  return {
    mode: values.mode,
    identity: drawn.identity,
    values: copyModeValues(activeModeValues(values)),
    foreground: view(drawn.foreground),
    background: view(drawn.background),
  };
}

/**
 * Logical plan and immutable original custody belong to this independent holder.
 * URL creation happens only for the future caller of a named checked role. Both
 * null layers are explicit and both legacy model artwork URL fields stay empty.
 */
function checkedArtLease(store, holder, plan, ids) {
  const tiles = new Map(plan.tiles.map((tile) => [tile.tileId, tile]));
  let closing = false;
  const requireLive = () => {
    if (closing) throw new ArtStateError('released');
  };
  const rowOf = (attachmentId) => {
    requireLive();
    if (!holder.has(attachmentId)) throw new ArtStateError('unknown-original', { attachmentId });
    return store.row(attachmentId);
  };
  const viewOf = (ref, tileId, layer) => {
    if (ref === null) return null;
    const row = rowOf(ref.attachmentId);
    let url;
    try {
      url = holder.url(ref.attachmentId);
    } catch (error) {
      const failure = new ArtStateError('unavailable', { tileId, layer, attachmentId: ref.attachmentId, reason: 'url' });
      failure.cause = error;
      throw failure;
    }
    requireLive();
    if (typeof url !== 'string' || url === '') {
      throw new ArtStateError('unavailable', { tileId, layer, attachmentId: ref.attachmentId, reason: 'url' });
    }
    return Object.freeze({ url, w: row.widthPx, h: row.heightPx, attachmentId: ref.attachmentId });
  };
  const artForTile = (tileId) => {
    requireLive();
    const tile = tiles.get(tileId);
    if (!tile) throw new ArtStateError('invalid', { tileId, reason: 'owner-association' });
    return Object.freeze({
      mode: tile.mode, identity: tile.identity, values: tile.values,
      foreground: viewOf(tile.foreground, tileId, 'foreground'),
      background: viewOf(tile.background, tileId, 'background'),
    });
  };
  return Object.freeze({
    artForTile,
    modelForTile(tileId, model) {
      return { ...model, artworkUrl: '', artworkFallbackUrl: '', art: artForTile(tileId) };
    },
    rowOf,
    originals() {
      requireLive();
      return store.originals(ids);
    },
    release() {
      closing = true;
      holder.release();
    },
  });
}

// ---------------------------------------------------------------------------------------------
// The Artwork section of the card dialog

const PCT = 100;
const DEFAULT_BACKGROUND_COLOR = '#404040';
const colorChannels = (color) => [1, 3, 5].map((offset) => Number.parseInt(color.slice(offset, offset + 2), 16));

function backgroundHex(value) {
  const hex = value.trim().replace(/^#/, '').toLowerCase();
  if (/^[0-9a-f]{6}$/.test(hex)) return `#${hex}`;
  if (/^[0-9a-f]{3}$/.test(hex)) return `#${[...hex].map((digit) => digit.repeat(2)).join('')}`;
  return null;
}
const FRAME_REGION_LABELS = { outline: 'artOutlineOpacity', title: 'artTitleBoxOpacity', effect: 'artEffectBoxOpacity' };
const uniformFrameRegions = (opacity) => Object.fromEntries(FRAME_REGIONS.map((region) => [region, opacity]));
const ZOOM_LOG_MIN = -0.3; // Use a short decimal so the range input preserves this endpoint exactly.
const ZOOM_LOG_MAX = Math.log10(ZOOM_MAX * PCT); // 3200 %
const RANGE_KEYS = { ArrowUp: 1, ArrowRight: 1, ArrowDown: -1, ArrowLeft: -1, PageUp: 10, PageDown: -10 };
/** Short, stable digits for text (no exponent below 1e-6 is ever needed for a crop or a percentage) */
const fmt = (n) => String(Number(Number(n).toPrecision(6)));

let editorIds = 0;

/**
 * The Artwork section: builds its controls inside container and edits one draft per opening.
 *
 * options = {
 *   container        the element the section fills (P02's #card-edit-art)
 *   t(key, params)   localized words
 *   store            the art store for a legacy mutable-document opening
 *   getDocument()    the corresponding legacy createDocumentArt owner
 *   onChange()       the draft changed: redraw the dialog's preview
 *   onMainBorderChange(border) sets the composition border before a linked artwork change is published
 *   previewSurface   the dialog's card preview canvas (pointer drags on it pan the active layer)
 *   backgroundFrameLabel(frame) names a stock frame in the current editor language
 *   linkOptions      extra options for captureLink (none in a shipped build)
 * }
 * start(context) starts a draft: context = { binding, isCurrent(), tileId, editGroupId, model,
 * normalRect, copies, shared, legacyUrl, focus: 'file' | 'reset' | null }. decorate(model) puts the
 * draft's images on a preview model. For a checked live or restored root, pass its artSource
 * token and current editor predicate instead of legacy store/base/initial/URL overrides.
 * captureDraft() snapshots that opening's exact group inputs for the host's current C01
 * transaction and subsequent prepareLiveDocumentArt. A source-bound draft never mutates
 * the old root. Legacy commit(docArt) and discard() retain their established roles.
 */
export function createArtEditor({ container, t, store, getDocument, onChange = () => {}, previewSurface = null,
  backgroundFrameLabel = (frame) => frame, onMainBorderChange = () => {}, linkOptions = {},
  canChangeMainFrame = () => false, onMainFrameChange = () => {},
  previewControls = null, onBeforeChange = () => {}, textOutlineControls = [] }) {
  const uid = `art-ed-${(editorIds += 1)}`;
  const dom = {};
  const images = new Map(); // url -> Promise<HTMLImageElement>
  let session = null;
  const snapshots = new WeakMap();
  const fields = { zoom: 'zoom', panX: 'dx', panY: 'dy', opacity: 'opacity' };
  const linkLabels = { zoom: 'artZoom', position: 'artLinkPosition', opacity: 'artLayerOpacity' };
  const roleLabels = { foreground: 'artLayerForeground', background: 'artLayerBackground' };
  const ownerOfControls = (which) => which ? dom.panels[which] : dom;
  const controls = (name, which) => {
    const owner = ownerOfControls(which);
    return [owner[`${name}Range`], owner[`${name}Number`]];
  };

  // ----- DOM

  const make = (tag, attrs = {}, children = []) => {
    const node = document.createElement(tag);
    for (const [key, value] of Object.entries(attrs)) {
      if (key === 'text') node.dataset.i18n = value;
      else if (key === 'aria') node.dataset.i18nAria = value;
      else if (key === 'class') node.className = value;
      else node.setAttribute(key, value);
    }
    for (const child of children) node.append(child);
    return node;
  };
  const button = (key, name) => make('button', { type: 'button', text: key, 'data-art-action': name });
  const radio = (group, value, key) => {
    const id = `${uid}-${group}-${value}`;
    const input = make('input', { type: 'radio', id, name: `${uid}-${group}`, value });
    return make('span', { class: 'art-ed-choice' }, [input, make('label', { for: id, text: key })]);
  };
  const slider = (name, key, step = '1', which) => {
    const id = `${uid}-${name}${which === 'background' ? '-background' : ''}`;
    const layer = which ? { 'data-art-role': which } : {};
    const range = make('input', { type: 'range', id, step, 'data-art-value': name, ...layer });
    const number = make('input', {
      type: 'number', step: 'any', inputmode: 'decimal', 'data-art-value': name, 'data-select-all': '', ...layer, aria: key,
    });
    const row = make('div', { class: 'art-ed-row' }, [make('label', { for: id, text: key }), range, number, make('span', { 'aria-hidden': 'true' }, ['%'])]);
    const owner = ownerOfControls(which);
    owner[`${name}Range`] = range;
    owner[`${name}Number`] = number;
    return row;
  };

  function layerPanel(which) {
    const panel = dom.panels[which] = {};
    const foreground = which === 'foreground';
    const id = `${uid}-link${foreground ? '' : '-background'}`;
    panel.fileInput = make('input', { type: 'file', accept: ART_ACCEPT, hidden: '', tabindex: '-1' });
    panel.fileBtn = button('artChooseFile', 'file');
    panel.linkInput = make('input', {
      type: 'text', inputmode: 'url', id, autocomplete: 'off', spellcheck: 'false', 'data-select-all': '',
    });
    panel.loadBtn = button('artLoad', 'load');
    panel.linkLabel = make('label', { for: id, text: foreground ? 'artForegroundLink' : 'artBackgroundLink' });
    panel.status = make('p', { role: 'status', 'aria-live': 'polite', class: 'art-ed-status' });
    panel.retryBtn = button('artRetry', 'retry');
    panel.dismissBtn = button('artDismiss', 'dismiss');
    panel.removeBtn = button(foreground ? 'artRestoreCardArt' : 'artRemoveBackground', foreground ? 'use-card' : 'remove-background');
    panel.match = button(foreground ? 'artMatchBackground' : 'artMatchForeground', 'match');
    panel.source = make('div', { class: 'art-ed-source' }, [
      panel.fileInput, panel.fileBtn, panel.linkLabel, panel.linkInput, panel.loadBtn, panel.status,
      make('div', { class: 'art-ed-actions' }, [panel.retryBtn, panel.dismissBtn, panel.removeBtn]),
    ]);
    panel.body = make('section', { class: 'art-ed-panel', 'data-layer-panel': which }, [
      make('h4', { text: roleLabels[which] }), panel.source,
      make('div', { class: 'art-ed-placement' }, [
        slider('zoom', 'artZoom', 'any', which),
        make('div', { class: 'art-ed-actions' }, [button('artFit', 'fit'), button('artHalve', 'halve'), button('artDouble', 'double')]),
        slider('panX', 'artPanX', 'any', which),
        slider('panY', 'artPanY', 'any', which),
        slider('opacity', 'artLayerOpacity', '1', which),
        make('div', { class: 'art-ed-actions' }, [button('artResetPlacement', 'reset-placement'), panel.match]),
      ]),
    ]);
    return panel.body;
  }

  function build() {
    dom.heading = make('h3', { id: `${uid}-heading`, text: 'artSection' });
    dom.scope = make('p', { class: 'art-ed-scope' });
    dom.panels = {};
    dom.links = Object.fromEntries(LAYER_LINKS.map((key) => [key, make('input', { type: 'checkbox', id: `${uid}-link-${key}` })]));
    dom.linkSummary = make('span', { class: 'art-ed-linked-summary', 'aria-live': 'polite' });
    const links = make('fieldset', { class: 'art-ed-links' }, [
      make('legend', { text: 'artLinkSettings' }),
      ...LAYER_LINKS.map((key) => make('label', { class: 'art-ed-choice', for: dom.links[key].id },
        [dom.links[key], make('span', { text: linkLabels[key] })])),
      dom.linkSummary,
    ]);
    dom.master = make('button', { type: 'button', class: 'art-ed-master', 'data-art-action': 'master' });
    // Lucide Link2 / Unlink2. ISC © Lucide contributors, with Feather portions under MIT © Cole Bemis.
    dom.master.innerHTML = `<svg viewBox="0 0 24 24" width="21" height="21" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
      <path d="M9 17H7A5 5 0 0 1 7 7h2m6 0h2a5 5 0 1 1 0 10h-2"/>
      <path class="art-ed-chain-connect" d="M8 12h8"/>
    </svg>`;
    const panels = make('div', { class: 'art-ed-panels' }, [...LAYERS.map(layerPanel), dom.master]);
    const colorField = (name, label, attrs) => {
      const id = `${uid}-background-${name}`;
      const input = make('input', { id, ...attrs });
      return { input, row: make('label', { for: id }, [make('span', { text: label }), input]) };
    };
    const picker = colorField('picker', 'artBackgroundPicker', { type: 'color' });
    const hex = colorField('hex', 'artBackgroundHex', { type: 'text', maxlength: '7',
      autocomplete: 'off', spellcheck: 'false' });
    const rgb = ['artBackgroundRed', 'artBackgroundGreen', 'artBackgroundBlue'].map((label, index) =>
      colorField(`rgb-${index}`, label, { type: 'number', inputmode: 'numeric', min: '0', max: '255', step: '1' }));
    dom.backgroundEnabled = make('input', { id: `${uid}-background-enabled`, type: 'checkbox' });
    dom.backgroundPicker = picker.input;
    dom.backgroundHex = hex.input;
    dom.backgroundRGB = rgb.map(({ input }) => input);
    dom.backgroundFields = make('div', { class: 'art-ed-background-values', hidden: '' }, [
      picker.row, hex.row,
      make('div', { class: 'art-ed-background-rgb' }, rgb.map(({ row }) => row)),
    ]);
    dom.backgroundColor = make('fieldset', { class: 'art-ed-mode' }, [
      make('legend', { text: 'artBackgroundColor' }),
      make('label', { class: 'art-ed-choice', for: dom.backgroundEnabled.id }, [
        dom.backgroundEnabled, make('span', { text: 'artBackgroundEnableColor' }),
      ]),
      dom.backgroundFields,
    ]);
    dom.backgroundFrameLabels = BACKGROUND_FRAME_IDS.map((value) => make('option', { value }));
    dom.backgroundFrameSelect = make('select', { id: `${uid}-background-frame` }, [
      make('option', { value: '', text: 'artBackgroundFrameNone' }),
      ...dom.backgroundFrameLabels,
    ]);
    const borderLabels = { normal: 'editBorderNormal', foil: 'editBorderFoil', platinum: 'editBorderPlatinum' };
    dom.backgroundBorderSelect = make('select', { id: `${uid}-background-border`, disabled: '' },
      BACKGROUND_FRAME_BORDERS.map((value) => make('option', { value, text: borderLabels[value] })));
    dom.backgroundBorderLinked = make('input', { id: `${uid}-background-border-linked`, type: 'checkbox', disabled: '' });
    dom.backgroundFrameLinked = make('input', { id: `${uid}-background-frame-linked`, type: 'checkbox', disabled: '' });
    dom.backgroundFrameLinkHint = make('p', { id: `${uid}-background-frame-link-hint`, class: 'art-ed-scope',
      text: 'artBackgroundFrameLinkHint', hidden: '' });
    dom.backgroundFrameSelect.setAttribute('aria-describedby', dom.backgroundFrameLinkHint.id);
    dom.backgroundShowNameBox = make('input', { id: `${uid}-background-show-name-box`, type: 'checkbox', disabled: '' });
    dom.backgroundFrameHint = make('p', { class: 'art-ed-scope', text: 'artBackgroundFrameHint', hidden: '' });
    dom.backgroundFrame = make('div', { class: 'art-ed-background-frame' }, [
      make('label', { class: 'form-group', for: dom.backgroundFrameSelect.id }, [
        make('span', { text: 'artBackgroundFrame' }), dom.backgroundFrameSelect,
      ]),
      make('label', { class: 'art-ed-choice', for: dom.backgroundFrameLinked.id }, [
        dom.backgroundFrameLinked, make('span', { text: 'artBackgroundFrameLinked' }),
      ]),
      dom.backgroundFrameLinkHint,
      make('label', { class: 'form-group', for: dom.backgroundBorderSelect.id }, [
        make('span', { text: 'editBorderLabel' }), dom.backgroundBorderSelect,
      ]),
      make('label', { class: 'art-ed-choice art-ed-background-border-link', for: dom.backgroundBorderLinked.id }, [
        dom.backgroundBorderLinked, make('span', { text: 'artBackgroundBorderLinked' }),
      ]),
      make('label', { class: 'art-ed-choice', for: dom.backgroundShowNameBox.id }, [
        dom.backgroundShowNameBox, make('span', { text: 'artBackgroundShowNameBox' }),
      ]),
      slider('backgroundFrameOpacity', 'artBackgroundFrameOpacity'),
      dom.backgroundFrameHint,
    ]);
    dom.mode = make('fieldset', { class: 'art-ed-mode' }, [
      make('legend', { text: 'artModeLabel' }),
      radio('mode', 'normal', 'artModeNormal'),
      radio('mode', 'overframe', 'artModeOverframe'),
    ]);
    dom.frameScope = make('fieldset', { class: 'art-ed-mode' }, [
      make('legend', { text: 'artFrameOpacity' }),
      radio('frame-scope', 'parts', 'artFrameParts'),
      radio('frame-scope', 'whole', 'artFrameWhole'),
    ]);
    dom.wholeFrame = slider('frame', 'artWholeFrameOpacity');
    dom.frameParts = make('div', { class: 'art-ed-frame-parts', hidden: '' },
      FRAME_REGIONS.map((name) => slider(name, FRAME_REGION_LABELS[name])));
    dom.effectTextOutline = make('input', { id: `${uid}-effect-text-outline`, type: 'checkbox' });
    dom.effectTextOutlineLabel = make('label', { class: 'art-ed-choice', for: dom.effectTextOutline.id, hidden: '' }, [
      dom.effectTextOutline, make('span', { text: 'artEffectTextOutline' }),
    ]);
    dom.placement = make('div', { class: 'art-ed-placement' }, [
      dom.frameScope, dom.wholeFrame, dom.frameParts,
      make('div', { class: 'art-ed-actions' }, [button('artResetFrameOpacity', 'reset-frame')]),
      dom.effectTextOutlineLabel,
    ]);
    dom.view = make('canvas', { class: 'art-ed-view', width: '320', height: '320', 'aria-hidden': 'true' });
    dom.frameView = make('canvas', { class: 'art-ed-frame-view', width: '96', height: '140', 'aria-hidden': 'true' });
    dom.crop = make('p', { role: 'status', 'aria-live': 'polite', class: 'art-ed-crop' });
    dom.limit = make('p', { role: 'status', 'aria-live': 'assertive', class: 'art-ed-limit' });
    dom.movementStatus = make('p', { class: 'art-ed-scope', role: 'status' });
    dom.motionButtons = {
      foreground: button('artMoveForegroundOnly', 'foreground-only'),
      background: button('artMoveBackgroundOnly', 'background-only'),
      both: button('artMoveBoth', 'move-both'),
    };
    dom.inspectorTitle = make('h4');
    dom.inspector = make('section', { class: 'art-ed-position-inspector', hidden: '' }, [
      dom.inspectorTitle,
      make('div', { class: 'art-ed-inspector-views' }, [
        dom.view,
        make('figure', {}, [dom.frameView, make('figcaption', { text: 'artFramePreview' })]),
      ]),
      dom.crop,
    ]);
    dom.previewControls = make('div', { class: 'art-ed-preview-controls', hidden: '' }, [
      dom.movementStatus,
      make('div', { class: 'art-ed-movement art-ed-actions' }, Object.values(dom.motionButtons)), dom.inspector, dom.limit,
    ]);
    dom.panels.background.body.append(dom.backgroundFrame, dom.backgroundColor);
    container.replaceChildren(dom.heading, dom.scope, dom.mode, links, panels, dom.placement);
    if (previewControls) previewControls.replaceChildren(dom.previewControls);
    else container.append(dom.previewControls);
    container.setAttribute('aria-labelledby', dom.heading.id);
    wire();
    translate();
  }

  function setText(node, text) {
    if (node.textContent !== text) node.textContent = text;
  }

  function translate() {
    for (const node of [...container.querySelectorAll('[data-i18n]'), ...(previewControls?.querySelectorAll('[data-i18n]') ?? [])]) {
      setText(node, t(node.dataset.i18n));
    }
    for (const node of container.querySelectorAll('[data-i18n-aria]')) node.setAttribute('aria-label', t(node.dataset.i18nAria));
    for (const option of dom.backgroundFrameLabels) {
      const label = backgroundFrameLabel(option.value);
      if (option.textContent !== label) option.textContent = label;
    }
  }

  // ----- Draft values

  const role = () => session.role;
  const mode = () => session.group.mode;
  const modeValues = () => session.group[mode()];
  const usesFrameParts = () => !session.wholeFrameModes.has(mode());
  const editable = () => session && !session.closing &&
    (session.artSource === undefined || session.isCurrent());
  const canEditSources = () => editable() && session.artSource?.kind !== 'converted-placement';
  // Placement changes stay in this opening's draft. Intake, preview and Save
  // still need their checked source. Cancel only retires the opening's own read.
  const canAdjustPlacement = () => Boolean(session?.keepPlacementWhileWaiting &&
    !session.closing && session.isOpeningCurrent() === true) || editable();
  const blocked = (opening) => opening.pending > 0 ? 'pending'
    : opening.failure ? 'failed' : opening.intake.blocked();
  const dest = (m = mode()) => (m === 'overframe' ? [...OVERFRAME_RECT] : [...session.normalRect]);
  const anchor = (m = mode()) => anchorFor({ isPendulum: session.isPendulum }, m);
  const layerValues = (which = role()) => modeValues()[which];
  const opposite = (which) => which === 'foreground' ? 'background' : 'foreground';
  const isLinked = (key) => modeValues().layerLinks?.[key] !== false;
  // No geometry is read or copied to the other layer when toggling a link.
  function setLinks(changes, target = role()) {
    const links = Object.fromEntries(LAYER_LINKS.map((key) => [key, changes[key] ?? isLinked(key)]));
    if (LAYER_LINKS.some((key) => links[key] !== isLinked(key))) {
      onBeforeChange();
      if (LAYER_LINKS.every((key) => links[key])) delete modeValues().layerLinks;
      else modeValues().layerLinks = links;
      session.role = target;
      session.gesture = null;
      changed();
    } else selectLayer(target);
  }

  function selectLayer(which) {
    if (session.role === which) return;
    session.role = which;
    session.gesture = null;
    render();
  }

  function changeMode(next) {
    if (next === mode()) return;
    onBeforeChange();
    session.group.overframe = seedExtendedArt(session.group, session);
    if (session.group.overframe.frameRegionOpacity) session.wholeFrameModes.delete('overframe');
    session.group.mode = next;
    session.gesture = null;
    changed();
  }


  /** The original a role shows: its own source, or for the foreground the tile's base */
  function refOf(which = role()) {
    const own = session.group[which];
    if (own) return own;
    if (which === 'foreground' && session.base) return session.base;
    return null;
  }
  /** { url, w, h } of what a role shows, or null; w and h are null until a legacy image loads */
  function viewOf(which = role()) {
    const ref = refOf(which);
    if (ref) {
      if (!session.store.has(ref.attachmentId)) return null;
      session.view.keep(ref.attachmentId);
      const row = session.store.row(ref.attachmentId);
      return { url: session.view.url(ref.attachmentId), w: row.widthPx, h: row.heightPx, ref };
    }
    if (which === 'foreground' && !session.group.foreground && session.legacyUrl) {
      return { url: session.legacyUrl, w: session.legacySize?.w ?? null, h: session.legacySize?.h ?? null, ref: null };
    }
    return null;
  }
  const sizeOf = (which = role()) => {
    const v = viewOf(which);
    return v && v.w && v.h ? v : null;
  };

  function changed() {
    const current = session;
    current.revision++;
    try {
      render();
      onChange();
    } catch (error) {
      if (session === current) current.failure = error;
      throw error;
    }
  }

  function cutoutOpening(parentCurrent) {
    const current = session;
    if (!current?.artSource) return null;
    const { revision } = current;
    const isCurrent = () => current === session && revision === current.revision &&
      !current.closing && !blocked(current) && parentCurrent() && current.isCurrent();
    if (!isCurrent()) return null;
    const binding = cutoutSource(current, isCurrent);
    if (!binding) return null;
    return Object.freeze({
      ...binding, source: current.artSource,
      async stage({ layers, choices, signal, isCurrent: targetCurrent, original = binding.original }) {
        const live = () => !signal?.aborted && (!targetCurrent || targetCurrent()) && isCurrent();
        if (!live()) return false;
        const selected = { ...choices };
        const roles = cutoutRoles(current.group, selected);
        const { width, height, attachmentId } = original;
        const holder = current.store.holder('cutout-apply');
        try {
          const refs = {};
          for (const role of roles) {
            const bytes = new Uint8Array(await layers[role].arrayBuffer());
            if (signal?.aborted) return false;
            const png = await captureBytes(bytes, { origin: 'upload', signal });
            if (png.mime !== 'image/png' || png.widthPx !== width || png.heightPx !== height) return false;
            refs[role] = { origin: 'upload', attachmentId: holder.add(png) };
          }
          if (!live()) return false;
          const next = cutoutPlacement(current.group, selected, {
            width, height, normalRect: current.normalRect, isPendulum: current.isPendulum,
            backgroundOriginal: binding.backgroundOriginal,
            mainBorder: current.mainBorder, backgroundFrame: current.backgroundFrame,
            openedExtended: current.openedExtended,
          });
          // The final currentness and occupancy check precedes a single synchronous history step.
          onBeforeChange();
          current.gesture = current.rangeAction = current.wheelAction = null;
          // An original kept exclusively by Studio stays under its existing tile binding.
          if (current.store.has(attachmentId)) current.cutoutOriginalId = attachmentId;
          if (next.overframe.frameRegionOpacity) current.wholeFrameModes.delete('overframe');
          current.group = Object.assign(next, refs);
          changed();
          return true;
        } finally {
          holder.release();
        }
      },
    });
  }

  function announceLimit(kind) {
    dom.limit.textContent = t(`artLimit${kind}`);
  }

  /** Both roles either reach the same relative transform or stop at the bound. */
  function setLayer(next, kind, which = role(), { gesture = null, match = false, history } = {}) {
    const previous = layerValues(which);
    if (!next) {
      announceLimit(kind);
      return false;
    }
    if (Object.keys(next).every((key) => next[key] === previous[key])) return true;
    const other = opposite(which);
    const oldOther = layerValues(other);
    const paired = match ? oldOther : adjustLayer(oldOther, {
      zoom: isLinked('zoom') && next.zoom !== previous.zoom ? oldOther.zoom * (next.zoom / previous.zoom) : oldOther.zoom,
      dx: isLinked('position') && next.dx !== previous.dx ? oldOther.dx + (next.dx - previous.dx) : oldOther.dx,
      dy: isLinked('position') && next.dy !== previous.dy ? oldOther.dy + (next.dy - previous.dy) : oldOther.dy,
      opacity: isLinked('opacity') && next.opacity !== previous.opacity
        ? Math.min(1, Math.max(0, oldOther.opacity + (next.opacity - previous.opacity))) : oldOther.opacity,
    });
    if (!paired) {
      announceLimit(kind);
      return false;
    }
    dom.limit.textContent = '';
    if (!gesture?.edited) onBeforeChange(history);
    session.gesture = gesture;
    if (gesture) {
      gesture.placement = next;
      gesture.edited = true;
    }
    modeValues()[which] = next;
    modeValues()[other] = paired;
    changed();
    return true;
  }

  // ----- Intake

  /** One standalone sentence per reason, with its recovery (never an address or internal error) */
  const failureText = (error) => {
    if (!error) return '';
    const key = artFailureKey(error);
    return key ? t(key, error.details) : '';
  };

  /** Runs one intake call (a request or a retry) and applies its result if it is still current */
  async function attempt(call) {
    if (!canEditSources()) return;
    const current = session;
    // The intake announces ready just before its result is applied to the draft.
    // Keep Save blocked until that actual source/value update has finished.
    current.pending++;
    try {
      const result = await call(current.intake);
      if (session !== current || !current.isCurrent() || result.status !== 'ready') return;
      // An accepted replacement resets placement even when its bytes have the
      // same ID. A gesture on the preceding placement cannot survive that reset.
      onBeforeChange();
      current.gesture = null;
      current.group[result.role] = { origin: result.source.origin, attachmentId: result.source.id };
      if (result.role === 'foreground') current.cutoutOriginalId = null;
      for (const m of MODES) current.group[m][result.role] = defaultLayer();
    } catch (error) {
      if (session === current) current.failure = error;
    } finally {
      current.pending--;
      if (session === current && !current.closing) changed();
    }
  }

  function load(which, loader) {
    const current = session;
    return attempt((intake) => intake.request(which, (signal) => {
      if (session !== current || !editable()) throw new ArtStateError('changed', { reason: 'editor-owner' });
      return loader(signal);
    }));
  }

  function loadFile(file, which) {
    if (!file) return; // the picker was cancelled: nothing happens
    load(which, (signal) => captureFile(file, { signal }));
  }

  function loadLink(which) {
    if (session.localForegroundOnly && which === 'foreground') return;
    const text = dom.panels[which].linkInput.value.trim();
    if (!text) return;
    load(which, (signal) => captureLink(text, { ...linkOptions, signal }));
  }

  // ----- Actions

  function useCardArt() {
    if (!editable()) return;
    const current = session;
    if (current.base === null && current.group.foreground !== null) {
      dom.panels.foreground.status.textContent = t('artRequiredRenderSourceUnavailable');
      return;
    }
    onBeforeChange();
    current.gesture = null;
    current.intake.reset('foreground');
    if (session !== current || !editable()) return;
    current.group.foreground = null;
    current.cutoutOriginalId = null;
    for (const m of MODES) current.group[m].foreground = defaultLayer();
    changed();
  }

  function removeBackground() {
    if (!editable()) return;
    const current = session;
    onBeforeChange();
    current.gesture = null;
    current.intake.reset('background');
    if (session !== current || !editable()) return;
    current.group.background = null;
    for (const m of MODES) current.group[m].background = defaultLayer();
    changed();
  }

  function zoomTo(zoom, which = role(), pivot, history) {
    const size = sizeOf(which);
    const d = dest();
    const layer = layerValues(which);
    const point = pivot ?? [d[0] + d[2] / 2, d[1] + d[3] / 2];
    const adjusted = size ? zoomAbout(layer, d, size.w, size.h, anchor(), zoom, point) : adjustLayer(layer, { zoom });
    return setLayer(adjusted, 'Zoom', which, { history });
  }

  const actions = {
    file: (which) => canEditSources() && dom.panels[which].fileInput.click(),
    load: loadLink,
    retry: (which) => attempt((intake) => intake.retry(which)),
    // Cancels a pending load or clears a failure: the last good picture stays
    dismiss: (which) => session.intake.cancel(which),
    'use-card': useCardArt,
    'remove-background': removeBackground,
    'reset-frame': () => {
      onBeforeChange();
      const values = modeValues();
      values.frameOpacity = 1;
      if (values.frameRegionOpacity) values.frameRegionOpacity = uniformFrameRegions(1);
      session.inactiveFrameRegions.delete(mode());
      changed();
    },
    fit: (which) => {
      const size = sizeOf(which);
      if (size) setLayer(adjustLayer(layerValues(which), { zoom: Math.max(ZOOM_MIN, fitZoom(dest(), size.w, size.h)), dx: 0, dy: 0 }), 'Zoom', which);
    },
    halve: (which) => zoomTo(layerValues(which).zoom / 2, which),
    double: (which) => zoomTo(layerValues(which).zoom * 2, which),
    'reset-placement': (which) => setLayer(adjustLayer(layerValues(which), { zoom: 1, dx: 0, dy: 0 }), 'Zoom', which),
    match: (which) => setLayer({ ...layerValues(opposite(which)) }, 'Zoom', which, { match: true }),
    'foreground-only': () => setLinks({ zoom: false, position: false }, 'foreground'),
    'background-only': () => setLinks({ zoom: false, position: false }, 'background'),
    'move-both': () => setLinks({ zoom: true, position: true }),
    master: () => {
      const next = !LAYER_LINKS.every(isLinked);
      setLinks({ zoom: next, position: next, opacity: next });
    },
  };

  function changeFrameScope(parts) {
    const values = modeValues();
    if (usesFrameParts() === parts) return;
    onBeforeChange();
    if (parts) {
      session.wholeFrameModes.delete(mode());
      const prior = session.inactiveFrameRegions.get(mode());
      if (prior || values.frameOpacity !== 1) {
        values.frameRegionOpacity = prior ?? uniformFrameRegions(values.frameOpacity);
      }
      session.inactiveFrameRegions.delete(mode());
    } else {
      session.wholeFrameModes.add(mode());
      if (values.frameRegionOpacity) session.inactiveFrameRegions.set(mode(), values.frameRegionOpacity);
      delete values.frameRegionOpacity;
    }
    changed();
  }

  // ----- Value controls

  /** Applies a control's value in percent. */
  function applyValue(name, pct, which = role(), history) {
    if (!Number.isFinite(pct)) return render();
    const v = pct / PCT;
    const frameRegion = FRAME_REGIONS.includes(name);
    const backgroundFrame = name === 'backgroundFrameOpacity';
    if (name === 'frame' || frameRegion || backgroundFrame) {
      const values = modeValues();
      if (backgroundFrame ? !values.backgroundFrame : frameRegion !== usesFrameParts()) return;
      if (!isOpacity(v)) {
        dom[`${name}Number`].value = fmt(currentPct(name));
        announceLimit('Opacity');
        return render();
      }
      dom.limit.textContent = '';
      if (currentPct(name) === pct) return;
      onBeforeChange(history);
      if (backgroundFrame) {
        if (v === 1) delete values.backgroundFrame.opacity;
        else values.backgroundFrame.opacity = v;
      } else if (frameRegion) {
        if (values.frameRegionOpacity || v !== 1) {
          values.frameRegionOpacity ??= uniformFrameRegions(values.frameOpacity);
          values.frameRegionOpacity[name] = v;
        }
      } else {
        if (values.frameOpacity !== v) session.inactiveFrameRegions.delete(mode());
        values.frameOpacity = v;
      }
      return changed();
    }
    const kind = { zoom: 'Zoom', panX: 'Pan', panY: 'Pan', opacity: 'Opacity' }[name];
    if (name === 'zoom') return zoomTo(v, which, undefined, history) || render();
    return setLayer(adjustLayer(layerValues(which), { [fields[name]]: v }), kind, which, { history }) || render();
  }

  /** The percentage a control shows now */
  function currentPct(name, which = role()) {
    if (name === 'backgroundFrameOpacity') return (modeValues().backgroundFrame?.opacity ?? 1) * PCT;
    if (name === 'frame') return modeValues().frameOpacity * PCT;
    if (FRAME_REGIONS.includes(name)) {
      return (modeValues().frameRegionOpacity?.[name] ?? modeValues().frameOpacity) * PCT;
    }
    return layerValues(which)[fields[name]] * PCT;
  }

  /** Arrow ±1 percentage point, Page ±10. The zoom minimum occupies the zero step. */
  function stepValue(name, step, which) {
    const next = Math.round(currentPct(name, which)) + step;
    return name === 'zoom' && next < 1 ? ZOOM_MIN * PCT : next;
  }

  function rangeEnds(name, which) {
    if (name === 'zoom') return [ZOOM_MIN * PCT, ZOOM_MAX * PCT];
    if (name === 'frame' || name === 'opacity' || name === 'backgroundFrameOpacity' || FRAME_REGIONS.includes(name)) return [0, PCT];
    const [range] = controls(name, which);
    return [Number(range.min), Number(range.max)];
  }

  function onValueKey(event) {
    // Never a form submit (the card's Save) from any field of this section
    if (event.key === 'Enter' && event.target instanceof HTMLInputElement) event.preventDefault();
    const name = event.target.dataset.artValue;
    if (!name) return;
    if (event.key === 'Enter') {
      onValueChange(event);
      return;
    }
    if (event.target.type !== 'range') return;
    const which = event.target.dataset.artRole;
    if (event.key === 'Home' || event.key === 'End') {
      event.preventDefault();
      const [lo, hi] = rangeEnds(name, which);
      applyValue(name, event.key === 'Home' ? lo : hi, which);
      return;
    }
    const step = RANGE_KEYS[event.key];
    if (step === undefined) return;
    event.preventDefault();
    applyValue(name, stepValue(name, step, which), which);
  }

  function onValueInput(event) {
    const input = event.target;
    const name = input.dataset.artValue;
    const which = input.dataset.artRole;
    if (!name) return;
    if (input.type === 'number') {
      session.restoredNumbers.delete(input);
      if (session.keepPlacementWhileWaiting) session.pendingNumbers.add(input);
      return;
    }
    if (input.type !== 'range') return;
    const raw = Number(input.value);
    if (session.rangeAction?.input !== input) session.rangeAction = { input };
    const history = session.rangeAction;
    if (name === 'zoom') {
      const pct = raw === ZOOM_LOG_MIN ? ZOOM_MIN * PCT : Math.max(1, Math.round(10 ** raw));
      return applyValue(name, pct, which, history);
    }
    if (input.step === '1') return applyValue(name, raw, which, history);
    // Pan limits depend on the picture geometry and can be fractional.
    const [lo, hi] = rangeEnds(name, which);
    const pct = raw === lo || raw === hi ? raw : Math.max(lo, Math.min(Math.round(raw), hi));
    applyValue(name, pct, which, history);
  }

  function restoreEmptyNumber(input) {
    const name = input.dataset.artValue;
    if (!name || input.type !== 'number' || Number.isFinite(input.valueAsNumber)) return false;
    input.value = fmt(currentPct(name, input.dataset.artRole));
    // A later change event must preserve the draft's full precision.
    session.restoredNumbers.add(input);
    return true;
  }

  function onValueChange(event) {
    const input = event.target;
    const name = input.dataset.artValue;
    if (input.type === 'range' && session.rangeAction?.input === input) session.rangeAction = null;
    if (!name || input.type !== 'number') return;
    const typed = session.pendingNumbers.delete(input);
    if (restoreEmptyNumber(input) || session.restoredNumbers.has(input)) return;
    if (session.keepPlacementWhileWaiting && !typed && input.value === fmt(currentPct(name, input.dataset.artRole))) return;
    applyValue(name, input.valueAsNumber, input.dataset.artRole);
  }

  function onValueBlur(event) {
    if (session.pendingNumbers.has(event.target)) onValueChange(event);
    else restoreEmptyNumber(event.target);
  }

  // ----- Gestures (pointer and touch; the value controls are their keyboard equivalents)

  const selectorCorners = [[0, 0], [1, 0], [0, 1], [1, 1]];

  const selectorRect = ({ crop: [cx, cy, cw, ch], k, ox, oy }) => [ox + cx * k, oy + cy * k, cw * k, ch * k];

  function selectorHit([left, top, width, height], x, y) {
    const inside = x >= left && x <= left + width && y >= top && y <= top + height;
    // Even at 32x the middle of the selection must remain draggable. Keep the
    // larger hit area outside the rectangle for easy grabs, choosing the nearest
    // corner when those outside areas overlap.
    const reachX = inside ? Math.min(10, width / 3) : 10;
    const reachY = inside ? Math.min(10, height / 3) : 10;
    let nearest = null;
    let distance = Infinity;
    for (const corner of selectorCorners) {
      const dx = x - (left + corner[0] * width);
      const dy = y - (top + corner[1] * height);
      const squared = dx * dx + dy * dy;
      if (Math.abs(dx) <= reachX && Math.abs(dy) <= reachY && squared < distance) {
        nearest = corner;
        distance = squared;
      }
    }
    if (nearest) return { kind: 'resize', corner: nearest };
    return inside ? { kind: 'move' } : null;
  }

  const viewGeometry = () => {
    const size = sizeOf();
    if (!size) return null;
    const d = dest();
    const crop = cropOf(d, size.w, size.h, layerValues(), anchor());
    // The view shows the source and the selection, with the source never smaller than 8 px
    const left = Math.min(0, crop[0]);
    const top = Math.min(0, crop[1]);
    const right = Math.max(size.w, crop[0] + crop[2]);
    const bottom = Math.max(size.h, crop[1] + crop[3]);
    const box = dom.view.width;
    let k = Math.min(box / (right - left), box / (bottom - top)) * 0.9;
    k = Math.max(k, 8 / Math.max(size.w, size.h));
    const ox = box / 2 - k * ((left + right) / 2);
    const oy = box / 2 - k * ((top + bottom) / 2);
    return { size, d, crop, k, ox, oy };
  };

  function startGesture(kind, event, extra = {}) {
    if (event.button > 0 || !canAdjustPlacement()) return;
    const size = sizeOf();
    if (!size) return;
    event.preventDefault();
    event.target.setPointerCapture?.(event.pointerId);
    const placement = layerValues();
    session.gesture = {
      kind, pointerId: event.pointerId, x: event.clientX, y: event.clientY,
      mode: mode(), role: role(), placement, start: { ...placement }, oppositeStart: layerValues(opposite(role())), size, ...extra,
    };
  }

  // A pointer stream belongs to the exact layer, mode and placement it started
  // on. Each successful movement advances its expected placement reference.
  // A replacement, independent value edit or target switch ends the stream.
  function gestureIsCurrent(gesture) {
    return canAdjustPlacement() && session?.gesture === gesture && mode() === gesture.mode &&
      role() === gesture.role && layerValues() === gesture.placement;
  }

  function moveGesture(event) {
    const g = session?.gesture;
    if (!g || event.pointerId !== g.pointerId) return;
    if (!gestureIsCurrent(g)) return endGesture(event);
    const d = dest(g.mode);
    let next = null;
    if (g.kind === 'pan') {
      const scale = 813 / previewSurface.getBoundingClientRect().width;
      next = panByCard(g.start, d, (event.clientX - g.x) * scale, (event.clientY - g.y) * scale);
    } else {
      const geo = g.geo;
      const scale = dom.view.width / dom.view.getBoundingClientRect().width;
      const du = ((event.clientX - g.x) * scale) / geo.k;
      const dv = ((event.clientY - g.y) * scale) / geo.k;
      if (g.kind === 'move') {
        next = panBySelector(g.start, d, g.size.w, g.size.h, du, dv);
      } else {
        // Uniform resize about the opposite corner: the new selection width in source pixels
        const [cx, cy, cw, ch] = geo.crop;
        const corner = [g.corner[0] ? cx + cw : cx, g.corner[1] ? cy + ch : cy];
        const pivot = [g.corner[0] ? cx : cx + cw, g.corner[1] ? cy : cy + ch];
        const pu = corner[0] + du;
        const pv = corner[1] + dv;
        const width = Math.max(Math.abs(pu - pivot[0]), Math.abs(pv - pivot[1]) * (cw / ch));
        if (width > 0) {
          const zoom = (g.start.zoom * cw) / width;
          const pivotCard = [g.corner[0] ? d[0] : d[0] + d[2], g.corner[1] ? d[1] : d[1] + d[3]];
          next = zoomAbout(g.start, d, g.size.w, g.size.h, anchor(g.mode), zoom, pivotCard);
        }
      }
    }
    // At a limit the gesture stops there: the last valid value stays
    if (!next) {
      announceLimit(g.kind === 'pan' || g.kind === 'move' ? 'Pan' : 'Zoom');
      endGesture(event);
      return;
    }
    dom.limit.textContent = '';
    if (!gestureIsCurrent(g)) return endGesture(event);
    if (!setLayer(next, g.kind === 'resize' ? 'Zoom' : 'Pan', g.role, { gesture: g })) endGesture(event);
  }

  function endGesture(event) {
    const g = session?.gesture;
    if (!g || (event && event.pointerId !== undefined && event.pointerId !== g.pointerId)) return;
    session.gesture = null;
  }

  /** Escape during a gesture undoes that gesture and keeps the dialog open */
  function onEscape(event) {
    const g = session?.gesture;
    if (event.key !== 'Escape' || !g) return;
    if (!gestureIsCurrent(g)) return endGesture();
    event.preventDefault();
    event.stopPropagation();
    session.gesture = null;
    session.group[g.mode][g.role] = g.start;
    session.group[g.mode][opposite(g.role)] = g.oppositeStart;
    changed();
  }

  function onViewDown(event) {
    const geo = viewGeometry();
    if (!geo) return;
    const rect = dom.view.getBoundingClientRect();
    const scale = dom.view.width / rect.width;
    const x = (event.clientX - rect.left) * scale;
    const y = (event.clientY - rect.top) * scale;
    const hit = selectorHit(selectorRect(geo), x, y);
    if (hit) startGesture(hit.kind, event, { geo, corner: hit.corner });
  }

  function setBackgroundColor(input) {
    if (!canAdjustPlacement() || !modeValues().backgroundColor) return false;
    let color;
    const index = dom.backgroundRGB.indexOf(input);
    if (index !== -1) {
      const channel = input.valueAsNumber;
      if (!Number.isInteger(channel) || channel < 0 || channel > 255) return false;
      const channels = colorChannels(modeValues().backgroundColor);
      channels[index] = channel;
      color = `#${channels.map((value) => value.toString(16).padStart(2, '0')).join('')}`;
    } else {
      color = backgroundHex(input.value);
      if (!color) return false;
    }
    dom.limit.textContent = '';
    if (modeValues().backgroundColor !== color) {
      onBeforeChange(input);
      modeValues().backgroundColor = color;
      changed();
    }
    return true;
  }

  function renderBackgroundColor(focused = document.activeElement) {
    const color = modeValues().backgroundColor;
    dom.backgroundEnabled.checked = color !== undefined;
    const enabled = color !== undefined;
    dom.backgroundFields.hidden = false;
    for (const input of [dom.backgroundPicker, dom.backgroundHex, ...dom.backgroundRGB]) input.disabled = !enabled;
    const displayed = color ?? session.lastBackgroundColors.get(mode()) ?? DEFAULT_BACKGROUND_COLOR;
    dom.backgroundPicker.value = displayed;
    if (focused !== dom.backgroundHex) dom.backgroundHex.value = displayed;
    colorChannels(displayed).forEach((value, index) => {
      const input = dom.backgroundRGB[index];
      if (focused !== input) input.value = value;
    });
  }

  function applyMainBorder(border) {
    session.mainBorder = border;
    // The main border is shared by both modes. Only their linked frames follow it.
    for (const mode of MODES) {
      const values = session.group[mode];
      if (values.backgroundBorderLinked !== false && values.backgroundFrame) {
        values.backgroundFrame.border = border;
      }
    }
  }

  function applyMainFrame(frame) {
    session.backgroundFrame = frame;
    if (frame === null) return;
    for (const mode of MODES) {
      const values = session.group[mode];
      if (values.backgroundFrameLinked === true && values.backgroundFrame) values.backgroundFrame.frame = frame;
    }
  }

  function renderBackgroundFrame() {
    const { backgroundFrame: selection, backgroundBorderLinked, backgroundFrameLinked } = modeValues();
    const linked = selection !== undefined && backgroundFrameLinked === true;
    for (const option of dom.backgroundFrameLabels) {
      option.disabled = linked && option.value !== selection.frame && !canChangeMainFrame(option.value);
    }
    dom.backgroundFrameSelect.value = selection?.frame ?? '';
    dom.backgroundFrameLinked.checked = linked;
    dom.backgroundFrameLinked.disabled = selection === undefined || (session.backgroundFrame === null && !linked);
    dom.backgroundFrameLinkHint.hidden = !dom.backgroundFrameLabels.some((option) => option.disabled);
    dom.backgroundBorderSelect.value = selection?.border ?? (backgroundBorderLinked === false ? 'normal' : session.mainBorder);
    dom.backgroundBorderSelect.disabled = selection === undefined;
    dom.backgroundBorderLinked.checked = backgroundBorderLinked !== false;
    dom.backgroundBorderLinked.disabled = selection === undefined;
    dom.backgroundShowNameBox.checked = selection?.showNameBox === true;
    dom.backgroundShowNameBox.disabled = selection === undefined;
    dom.backgroundFrameOpacityRange.disabled = selection === undefined;
    dom.backgroundFrameOpacityNumber.disabled = selection === undefined;
    setValueControl('backgroundFrameOpacity', currentPct('backgroundFrameOpacity'), [0, PCT]);
    dom.backgroundFrameHint.hidden = selection === undefined;
  }

  function setBackgroundFrame(input) {
    if (!canAdjustPlacement() ||
        (input.tagName === 'SELECT' && input.selectedIndex < 0)) {
      if (session && !session.closing) renderBackgroundFrame();
      return;
    }
    const values = modeValues();
    const current = values.backgroundFrame;
    if (input === dom.backgroundFrameSelect) {
      const frame = input.value;
      if (frame === '') {
        if (!current) return;
        onBeforeChange();
        delete values.backgroundFrame;
        delete values.backgroundFrameLinked;
      } else {
        if (!BACKGROUND_FRAME_IDS.includes(frame)) return renderBackgroundFrame();
        if (current?.frame === frame) return;
        if (current && values.backgroundFrameLinked === true) {
          renderBackgroundFrame();
          if (canChangeMainFrame(frame)) onMainFrameChange(frame);
          return;
        }
        onBeforeChange();
        const border = values.backgroundBorderLinked === false ? 'normal' : session.mainBorder;
        values.backgroundFrame = { border, ...current, frame };
        if (!current) values.backgroundFrameLinked = frame === session.backgroundFrame;
      }
    } else if (input === dom.backgroundFrameLinked) {
      if (!current || (input.checked && session.backgroundFrame === null)) return renderBackgroundFrame();
      onBeforeChange();
      values.backgroundFrameLinked = input.checked;
      if (input.checked) current.frame = session.backgroundFrame;
    } else if (input === dom.backgroundBorderLinked) {
      if (!current) return renderBackgroundFrame();
      onBeforeChange();
      if (input.checked) {
        delete values.backgroundBorderLinked;
        current.border = session.mainBorder;
      } else {
        values.backgroundBorderLinked = false;
      }
    } else if (input === dom.backgroundShowNameBox) {
      if (!current) return renderBackgroundFrame();
      onBeforeChange();
      if (input.checked) current.showNameBox = true;
      else delete current.showNameBox;
    } else {
      if (!current || !BACKGROUND_FRAME_BORDERS.includes(input.value)) return renderBackgroundFrame();
      if (current.border === input.value) return;
      onBeforeChange();
      if (values.backgroundBorderLinked === false) {
        current.border = input.value;
      } else {
        if (onMainBorderChange(input.value) === false) return renderBackgroundFrame();
        applyMainBorder(input.value);
      }
    }
    changed();
  }

  function wire() {
    dom.backgroundEnabled.addEventListener('change', () => {
      if (!canAdjustPlacement()) return;
      onBeforeChange();
      const values = modeValues();
      if (dom.backgroundEnabled.checked) {
        values.backgroundColor = session.lastBackgroundColors.get(mode()) ?? DEFAULT_BACKGROUND_COLOR;
      } else if (values.backgroundColor !== undefined) {
        session.lastBackgroundColors.set(mode(), values.backgroundColor);
        delete values.backgroundColor;
      }
      dom.limit.textContent = '';
      changed();
    });
    dom.backgroundPicker.addEventListener('input', (event) => setBackgroundColor(event.target));
    dom.backgroundPicker.addEventListener('change', (event) => setBackgroundColor(event.target));
    for (const input of [dom.backgroundFrameSelect, dom.backgroundFrameLinked, dom.backgroundBorderSelect,
      dom.backgroundBorderLinked, dom.backgroundShowNameBox]) {
      input.addEventListener('change', () => setBackgroundFrame(input));
    }
    for (const input of [dom.backgroundHex, ...dom.backgroundRGB]) {
      input.addEventListener('input', () => setBackgroundColor(input));
      const finishInput = () => {
        if (!canAdjustPlacement() || !modeValues().backgroundColor) return;
        if (!setBackgroundColor(input)) {
          dom.limit.textContent = t(input === dom.backgroundHex ? 'artBackgroundHexInvalid' : 'artBackgroundRGBInvalid');
        }
        renderBackgroundColor(null);
      };
      input.addEventListener('blur', finishInput);
      input.addEventListener('keydown', (event) => {
        if (event.key !== 'Enter') return;
        event.preventDefault();
        finishInput();
      });
    }
    const onAction = (event) => {
      const button = event.target.closest('[data-art-action]');
      if (!button || !canAdjustPlacement()) return;
      const which = button.closest('[data-layer-panel]')?.dataset.layerPanel ?? role();
      const panel = dom.panels[which];
      if (panel.source.contains(button) && button !== panel.removeBtn && !canEditSources()) return;
      actions[button.dataset.artAction]?.(which);
    };
    container.addEventListener('click', onAction);
    if (!container.contains(dom.previewControls)) dom.previewControls.addEventListener('click', onAction);
    for (const which of LAYERS) {
      const panel = dom.panels[which];
      panel.body.addEventListener('pointerdown', (event) => {
        if (event.button !== 0 || (event.target !== panel.body &&
            !event.target.matches('.art-ed-source, .art-ed-placement, .art-ed-row, .art-ed-actions'))) return;

        if (canAdjustPlacement() && !(isLinked('zoom') && isLinked('position'))) selectLayer(which);
      });
      panel.fileInput.addEventListener('change', (event) => {
        const file = event.target.files?.[0];
        event.target.value = '';
        if (canEditSources()) loadFile(file, which);
      });
      panel.linkInput.addEventListener('input', () => {
        if (!canEditSources() || session.urls[which] === panel.linkInput.value) return;
        onBeforeChange(panel.linkInput);
        session.urls[which] = panel.linkInput.value;
      });
      panel.linkInput.addEventListener('keydown', (event) => {
        if (event.key !== 'Enter') return;
        event.preventDefault();
        if (canEditSources()) loadLink(which);
      });
    }
    container.addEventListener('keydown', (event) => {
      if ((event.key === 'Enter' || (event.target.type === 'range' && event.target.dataset?.artValue)) &&
          canAdjustPlacement()) onValueKey(event);
    });
    container.addEventListener('input', (event) => {
      if (event.target.dataset?.artValue && canAdjustPlacement()) onValueInput(event);
    });
    container.addEventListener('focusout', (event) => {
      if (event.target.type === 'number' && event.target.dataset?.artValue && canAdjustPlacement()) onValueBlur(event);
    });
    container.addEventListener('change', (event) => {
      const input = event.target;
      const link = LAYER_LINKS.find((key) => dom.links[key] === input);
      if (!link && input !== dom.effectTextOutline && input.name !== `${uid}-mode` &&
          input.name !== `${uid}-frame-scope` && !input.dataset?.artValue) return;
      if (!canAdjustPlacement()) return;
      if (link) setLinks({ [link]: input.checked });
      else if (input === dom.effectTextOutline && mode() === 'overframe') {
        const values = modeValues();
        if (input.checked === (values.effectTextOutline === true)) return;
        onBeforeChange();
        if (input.checked) values.effectTextOutline = true;
        else delete values.effectTextOutline;
        changed();
      } else if (input.type === 'radio' && input.name === `${uid}-mode` && input.checked) changeMode(input.value);
      else if (input.type === 'radio' && input.name === `${uid}-frame-scope` && input.checked) changeFrameScope(input.value === 'parts');
      else onValueChange(event);
    });
    previewSurface?.addEventListener('wheel', (event) => {
      if (event.ctrlKey || !event.deltaY || !canAdjustPlacement() || !sizeOf()) return;
      const bounds = previewSurface.getBoundingClientRect();
      if (!bounds.width || !bounds.height) return;
      event.preventDefault();
      const now = performance.now();
      const previous = session.wheelAction;
      const key = previous && now - previous.time < 240 && previous.role === role() && previous.mode === mode()
        ? previous.key : {};
      session.wheelAction = { key, time: now, role: role(), mode: mode() };
      const pixels = event.deltaY * (event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? bounds.height : 1);
      const zoom = Math.max(ZOOM_MIN, Math.min(ZOOM_MAX, layerValues().zoom * Math.exp(-pixels * 0.0016)));
      const point = [(event.clientX - bounds.left) * 813 / bounds.width, (event.clientY - bounds.top) * 1185 / bounds.height];
      zoomTo(zoom, role(), point, key);
    }, { passive: false });
    dom.view.addEventListener('pointerdown', (event) => canAdjustPlacement() && onViewDown(event));
    for (const target of [dom.view, previewSurface].filter(Boolean)) {
      target.addEventListener('pointermove', moveGesture);
      target.addEventListener('pointerup', endGesture);
      target.addEventListener('pointercancel', endGesture);
    }
    previewSurface?.addEventListener('pointerdown', (event) => startGesture('pan', event));
    document.addEventListener('keydown', onEscape, true);
  }

  // ----- Rendering

  function imageOf(url) {
    if (!images.has(url)) {
      images.set(url, new Promise((resolve, reject) => {
        const img = new Image();
        img.onload = () => resolve(img);
        img.onerror = () => {
          images.delete(url); // a failure is not remembered: the next drawing tries again
          reject(new Error('image'));
        };
        img.src = url;
      }));
    }
    return images.get(url);
  }

  async function drawView() {
    const current = session;
    const ctx = dom.view.getContext('2d');
    ctx.clearRect(0, 0, dom.view.width, dom.view.height);
    const v = viewOf();
    if (!v) return;
    let img;
    try {
      img = await imageOf(v.url);
    } catch {
      return;
    }
    if (session !== current || current.closing || viewOf()?.url !== v.url) return;
    if (!v.ref && !(current.legacySize?.w > 0)) {
      current.legacySize = { w: img.naturalWidth, h: img.naturalHeight };
      return render();
    }
    const geo = viewGeometry();
    if (!geo) return;
    ctx.clearRect(0, 0, dom.view.width, dom.view.height);
    if (role() === 'background' && modeValues().backgroundColor !== undefined) {
      ctx.fillStyle = modeValues().backgroundColor;
      ctx.fillRect(geo.ox, geo.oy, geo.size.w * geo.k, geo.size.h * geo.k);
    }
    ctx.drawImage(img, geo.ox, geo.oy, geo.size.w * geo.k, geo.size.h * geo.k);
    // The card around the normal window, then the selection itself with its corner handles
    if (mode() === 'normal') {
      const p = placeLayer(geo.d, geo.size.w, geo.size.h, layerValues(), anchor());
      ctx.strokeStyle = 'rgba(255,255,255,0.6)';
      ctx.setLineDash([4, 4]);
      ctx.strokeRect(geo.ox + (-p.left / p.s) * geo.k, geo.oy + (-p.top / p.s) * geo.k, (813 / p.s) * geo.k, (1185 / p.s) * geo.k);
      ctx.setLineDash([]);
    }
    ctx.strokeStyle = '#ffcc00';
    const [x, y, width, height] = selectorRect(geo);
    // Keep the handles distinct and the interior visible when the selection is tiny.
    const handle = Math.min(4, width / 4, height / 4);
    ctx.lineWidth = Math.min(2, handle);
    ctx.strokeRect(x, y, width, height);
    ctx.fillStyle = '#ffcc00';
    for (const [i, j] of selectorCorners) {
      ctx.fillRect(x + i * width - handle, y + j * height - handle, 2 * handle, 2 * handle);
    }
  }

  function setValueControl(name, pct, [lo, hi], which) {
    const [range, number] = controls(name, which);
    let sliderPct = range.step === '1' ? Math.round(pct) : pct;
    if (name === 'zoom') {
      sliderPct = Math.round(pct) || ZOOM_MIN * PCT;
      range.min = String(ZOOM_LOG_MIN);
      range.max = String(ZOOM_LOG_MAX);
      range.value = String(sliderPct < 1 ? ZOOM_LOG_MIN : Math.log10(sliderPct));
    } else {
      range.min = String(lo);
      range.max = String(hi);
      range.value = String(sliderPct);
    }
    range.setAttribute('aria-valuetext', `${fmt(sliderPct)} %`);
    if (document.activeElement !== number && !session.pendingNumbers.has(number)) number.value = fmt(pct);
  }

  function syncTextOutlineControls() {
    if (!textOutlineControls.length) return;
    const disabled = !canAdjustPlacement();
    for (const input of textOutlineControls) {
      input.checked = session?.group.textOutlines?.[input.dataset.textOutline] === true;
      input.disabled = disabled;
    }
  }

  function render() {
    if (!session || session.closing) return;
    translate();
    const s = session;
    dom.previewControls.hidden = false;
    setText(dom.scope, s.shared ? t('artScopeShared', { count: s.copies }) : t('artScopeOwn'));
    for (const input of dom.mode.querySelectorAll('input')) input.checked = input.value === s.group.mode;
    const linked = LAYER_LINKS.filter(isLinked).length;
    for (const key of LAYER_LINKS) dom.links[key].checked = isLinked(key);
    const allLinked = linked === LAYER_LINKS.length;
    dom.master.dataset.linked = allLinked ? 'all' : linked ? 'mixed' : 'none';
    dom.master.setAttribute('aria-pressed', allLinked ? 'true' : linked ? 'mixed' : 'false');
    dom.master.setAttribute('aria-label', t(allLinked ? 'artUnlinkAll' : 'artLinkAll'));
    dom.master.title = dom.master.getAttribute('aria-label');
    dom.master.querySelector('.art-ed-chain-connect').style.display = linked ? '' : 'none';
    setText(dom.linkSummary, `${t('artLinkedCount')} ${linked}/${LAYER_LINKS.length}`);
    const movingBoth = isLinked('zoom') && isLinked('position');
    const which = role();
    const activeLayer = which === 'foreground' ? 'Foreground' : 'Background';
    setText(dom.movementStatus, `${t(isLinked('position') ? 'artDragBoth' : `artDrag${activeLayer}`)} · ${t(isLinked('zoom') ? 'artZoomBoth' : `artZoom${activeLayer}`)}`);
    dom.motionButtons.both.hidden = movingBoth;
    dom.inspector.hidden = movingBoth;
    setText(dom.inspectorTitle, t(`artImagePosition${activeLayer}`));
    const fg = layerValues('foreground');
    const bg = layerValues('background');
    const equal = ['zoom', 'dx', 'dy', 'opacity'].every((key) => fg[key] === bg[key]);
    for (const layer of LAYERS) {
      const panel = dom.panels[layer];
      panel.body.dataset.active = String(!movingBoth && layer === which);
      const converted = s.artSource?.kind === 'converted-placement';
      panel.source.hidden = converted && !s.group[layer];
      panel.fileBtn.hidden = converted;
      const localOnly = converted || (s.localForegroundOnly && layer === 'foreground');
      panel.linkLabel.hidden = localOnly;
      panel.linkInput.hidden = localOnly;
      panel.loadBtn.hidden = localOnly;
      if (document.activeElement !== panel.linkInput) panel.linkInput.value = s.urls[layer];
      const error = s.intake.failure(layer) ?? s.failure;
      const pending = s.intake.pending(layer);
      const v = viewOf(layer);
      let status = '';
      if (pending) status = t('artStatusLoading');
      else if (error) status = failureText(error);
      else if (v?.ref && s.store.has(v.ref.attachmentId)) {
        const row = s.store.row(v.ref.attachmentId);
        status = t('artStatusLoaded', { type: row.mime.replace('image/', '').toUpperCase(), width: row.widthPx, height: row.heightPx });
      }
      setText(panel.status, status);
      panel.retryBtn.hidden = !(error && error.retryable);
      panel.dismissBtn.hidden = !error && !pending;
      panel.dismissBtn.dataset.i18n = pending ? 'artCancelLoad' : 'artDismiss';
      setText(panel.dismissBtn, t(panel.dismissBtn.dataset.i18n));
      panel.removeBtn.disabled = !s.group[layer] && !pending && !error;
      panel.match.hidden = equal;
      const values = layerValues(layer);
      const size = sizeOf(layer);
      const limits = size ? panLimits(dest(), size.w, size.h, values) : { dx: [Math.min(-1, values.dx), Math.max(1, values.dx)], dy: [Math.min(-1, values.dy), Math.max(1, values.dy)] };
      setValueControl('zoom', values.zoom * PCT, [ZOOM_MIN * PCT, ZOOM_MAX * PCT], layer);
      setValueControl('panX', values.dx * PCT, limits.dx.map((n) => Math.max(-OFFSET_MAX, n) * PCT), layer);
      setValueControl('panY', values.dy * PCT, limits.dy.map((n) => Math.max(-OFFSET_MAX, n) * PCT), layer);
      setValueControl('opacity', values.opacity * PCT, [0, PCT], layer);
      for (const name of ['zoom', 'panX', 'panY', 'opacity']) {
        for (const input of controls(name, layer)) input.disabled = !size;
      }
    }
    renderBackgroundColor();
    renderBackgroundFrame();
    const values = layerValues();
    const size = sizeOf(which);
    dom.effectTextOutlineLabel.hidden = mode() !== 'overframe';
    dom.effectTextOutline.checked = modeValues().effectTextOutline === true;
    syncTextOutlineControls();
    const partsSelected = usesFrameParts();
    for (const input of dom.frameScope.querySelectorAll('input')) {
      input.checked = input.value === (partsSelected ? 'parts' : 'whole');
    }
    dom.wholeFrame.hidden = partsSelected;
    dom.frameParts.hidden = !partsSelected;
    for (const name of ['frame', ...FRAME_REGIONS]) {
      setValueControl(name, currentPct(name), [0, PCT]);
    }
    if (size) {
      const [x, y, w, h] = cropOf(dest(), size.w, size.h, values, anchor());
      setText(dom.crop, t('artCropSummary', { x: fmt(x), y: fmt(y), w: fmt(w), h: fmt(h), width: size.w, height: size.h }));
    } else setText(dom.crop, '');
    prune();
    if (!movingBoth || (s.legacyUrl && !s.legacySize)) drawView();
    refreshFramePreview();
  }

  function refreshFramePreview() {
    if (!session || dom.inspector.hidden || !previewSurface) return;
    const ctx = dom.frameView.getContext('2d');
    ctx.clearRect(0, 0, dom.frameView.width, dom.frameView.height);
    if (previewSurface.width && previewSurface.height) {
      ctx.drawImage(previewSurface, 0, 0, dom.frameView.width, dom.frameView.height);
    }
  }

  /** Keep the two shown originals and the current tile's reset base; release replaced pictures. */
  function prune() {
    const shown = new Set();
    for (const which of LAYERS) {
      const ref = refOf(which);
      if (ref && session.store.has(ref.attachmentId)) shown.add(ref.attachmentId);
    }
    const needed = new Set(shown);
    if (session.cutoutOriginalId) needed.add(session.cutoutOriginalId);
    if (session.base && session.store.has(session.base.attachmentId)) needed.add(session.base.attachmentId);
    session.view.set(needed);
    const urls = new Set([...shown].map((id) => session.view.url(id)));
    if (session.legacyUrl) urls.add(session.legacyUrl);
    for (const url of [...images.keys()]) if (!urls.has(url)) images.delete(url);
  }

  // ----- Opening, preview, Save and dismissal

  function end({ keepLayout = false } = {}) {
    if (!session) return;
    const current = session;
    if (current.cleanupFailure) throw current.cleanupFailure;
    current.closing = true;
    current.gesture = null;
    let intakeClosed = false;
    try {
      current.intake.close();
      intakeClosed = true;
      current.view.release();
    } catch (error) {
      // A closing opening can no longer produce edits. Keep its exact cleanup
      // capability when the intake provides one, or when its view alone failed.
      // An ambiguous intake close must never be silently treated as settled.
      const failure = new AggregateError([error], 'Artwork editor cleanup failed');
      if (intakeClosed || typeof error?.retryCleanup === 'function') {
        Object.defineProperty(failure, 'retryCleanup', {
          value() {
            if (session !== current || current.cleanupFailure !== failure) return false;
            if (!intakeClosed) error.retryCleanup();
            current.cleanupFailure = null;
            end();
            return true;
          },
        });
      }
      current.cleanupFailure = failure;
      throw failure;
    }
    session = null;
    if (!keepLayout) dom.previewControls.hidden = true;
    images.clear();
    dom.limit.textContent = '';
    syncTextOutlineControls();
  }

  build();
  for (const input of textOutlineControls) {
    input.addEventListener('change', () => {
      if (!canAdjustPlacement()) return;
      const key = input.dataset.textOutline;
      if (input.checked === (session.group.textOutlines?.[key] === true)) return;
      onBeforeChange();
      const choices = { ...session.group.textOutlines };
      if (input.checked) choices[key] = true;
      else delete choices[key];
      if (Object.keys(choices).length) session.group.textOutlines = choices;
      else delete session.group.textOutlines;
      changed();
    });
  }

  return {
    get open() {
      return Boolean(session);
    },
    /** Starts a draft for one dialog opening (ends any earlier one, which writes nothing) */
    start(context) {
      end();
      const token = context.artSource;
      const source = token === undefined ? null : editorSources.get(token);
      if (token !== undefined && (!source || token.tileId !== context.tileId || token.editGroupId !== context.editGroupId ||
          typeof context.isCurrent !== 'function' || context.initial !== undefined ||
          context.base !== undefined || context.legacyUrl)) {
        throw new ArtStateError('invalid', { reason: 'editor-owner' });
      }
      const activeStore = source ? source.store : store;
      const docArt = source ? null : getDocument();
      const initial = cloneGroupImages(source ? source.group : context.initial ?? docArt.groupOf(context.editGroupId));
      const mainBorder = context.mainBorder ?? 'normal';
      const mainFrame = BACKGROUND_FRAME_IDS.includes(context.backgroundFrame) ? context.backgroundFrame : null;
      // A legacy frame with a deliberate difference keeps that border when the main border changes.
      for (const mode of MODES) {
        const values = initial[mode];
        if (values.backgroundFrameLinked === undefined && values.backgroundFrame) {
          values.backgroundFrameLinked = values.backgroundFrame.frame === mainFrame;
        }
        if (values.backgroundBorderLinked === undefined && values.backgroundFrame && values.backgroundFrame.border !== mainBorder) {
          values.backgroundBorderLinked = false;
        }
      }
      const base = source ? copyBase(source.base) : context.base !== undefined ? context.base : docArt.baseOf(context.tileId);
      const normalRect = [...context.normalRect];
      let opening;
      const isCurrent = () => {
        if (opening?.closing) return false;
        if (!source) return context.isCurrent ? context.isCurrent() : true;
        try {
          const sourceToken = opening?.artSource ?? token;
          const owner = editorSources.get(sourceToken);
          const sameOpening = () => !opening?.closing && (opening?.artSource ?? token) === sourceToken;
          // Check the local opening first, then the current publication once.
          // Both checks are synchronous and no result survives this call.
          return Boolean(owner && context.isCurrent() === true && sameOpening() &&
            owner.isCurrent() === true && sameOpening());
        } catch {
          return false;
        }
      };
      if (source && !isCurrent()) throw new ArtStateError('changed', { reason: 'editor-owner' });
      const intake = createArtIntake(activeStore, {
        binding: context.binding,
        isCurrent,
        // Pending and failed change whether Save may run: the dialog hears of every change
        onChange: () => session === opening && !opening.closing && !opening.restoring && changed(),
      });
      opening = {
        tileId: context.tileId,
        editGroupId: context.editGroupId,
        artSource: token,
        store: activeStore,
        isCurrent,
        isOpeningCurrent: context.isCurrent,
        localForegroundOnly: source?.localForegroundOnly === true ||
          Boolean(source && base === null && initial.foreground?.origin === 'upload'),
        keepPlacementWhileWaiting: Boolean(source && token.kind !== 'prospective' && context.keepPlacementWhileWaiting),
        group: initial,
        urls: { foreground: '', background: '' },
        openedExtended: initial.mode === 'overframe',
        backgroundFrame: mainFrame,
        // Neutral frames show Separate parts without adding a saved artwork edit.
        wholeFrameModes: new Set(MODES.filter((m) => !initial[m].frameRegionOpacity && initial[m].frameOpacity !== 1)),
        inactiveFrameRegions: new Map(),
        base: base ?? null,
        cutoutOriginalId: source?.cutoutOriginalId,
        legacyUrl: context.legacyUrl ?? null,
        legacySize: null,
        normalRect,
        isPendulum: Boolean(context.isPendulum),
        copies: context.copies ?? 1,
        shared: Boolean(context.shared),
        role: 'foreground',
        lastBackgroundColors: new Map(),
        intake,
        view: activeStore.holder(`editor:${intake.opening.generation}`),
        gesture: null,
        restoredNumbers: new Set(),
        pendingNumbers: new Set(),
        revision: 0,
        pending: 0,
        failure: null,
        closing: false,
        cleanupFailure: null,
      };
      session = opening;
      try {
        applyMainFrame(mainFrame);
        applyMainBorder(mainBorder);
        if (source) {
          // Independently retain the hidden reset base and both named layers
          // before exposing controls or waiting on a preview image.
          const ids = [base, initial.foreground, initial.background].filter(Boolean).map((ref) => ref.attachmentId);
          opening.view.set(ids);
          if (!isCurrent()) throw new ArtStateError('changed', { reason: 'editor-owner' });
        }
        for (const panel of Object.values(dom.panels)) panel.linkInput.value = '';
        if (context.focus === 'reset') useCardArt();
        render();
        if (source && !isCurrent()) throw new ArtStateError('changed', { reason: 'editor-owner' });
        if (context.focus === 'file') dom.panels.foreground.fileBtn.focus();
        else if (context.focus === 'reset') dom.panels.foreground.fileBtn.focus();
      } catch (error) {
        try {
          end();
        } catch (cleanupError) {
          const failure = new AggregateError([error, cleanupError], 'Artwork editor opening and cleanup failed');
          if (typeof cleanupError?.retryCleanup === 'function') {
            Object.defineProperty(failure, 'retryCleanup', { value: () => cleanupError.retryCleanup() });
          }
          throw failure;
        }
        throw error;
      }
    },
    // The draft has independent holders. Renew its proof only against a checked
    // source with the same committed artwork and the same document and copies.
    rebindSource(token) {
      const current = session;
      const previous = current?.artSource;
      const original = editorSources.get(previous);
      const next = editorSources.get(token);
      if (!original || !next || current.closing || previous.kind === 'prospective' ||
          previous.kind !== token.kind || previous.doc !== token.doc || previous.tileId !== token.tileId ||
          previous.editGroupId !== token.editGroupId || previous.copyIds.length !== token.copyIds.length ||
          previous.copyIds.some((id, i) => id !== token.copyIds[i]) ||
          !sameBase(original.base, next.base) || !sameGroupImages(original.group, next.group) ||
          !next.isCurrent()) return 'stale';
      // Old asynchronous intake must settle against its own proof.
      if (current.pending) return 'pending';
      current.artSource = token;
      if (!current.isCurrent()) {
        current.artSource = previous;
        return 'stale';
      }
      current.revision++;
      current.gesture = null;
      return 'current';
    },
    /** Update the artwork window and bring linked background frames along with the card. */
    setGeometry({ normalRect, isPendulum, backgroundFrame }) {
      if (!session) return;
      const nextPendulum = Boolean(isPendulum);
      if (session.isPendulum !== nextPendulum || session.normalRect.length !== normalRect.length ||
          session.normalRect.some((value, i) => value !== normalRect[i])) session.gesture = null;
      session.normalRect = [...normalRect];
      session.isPendulum = nextPendulum;
      const nextFrame = BACKGROUND_FRAME_IDS.includes(backgroundFrame) ? backgroundFrame : null;
      if (nextFrame !== session.backgroundFrame) {
        applyMainFrame(nextFrame);
        session.revision++;
      }
      render();
    },
    refreshFramePreview,
    /** Sync the linked frames after a composition border choice or Reset. */
    setMainBorder(border) {
      if (!session || session.mainBorder === border || !canAdjustPlacement()) return;
      applyMainBorder(border);
      session.revision++;
      renderBackgroundFrame();
    },
    /** The Details reset already captured Undo and will refresh the preview. */
    resetTextOutlines(field) {
      if (!session?.group.textOutlines || !canAdjustPlacement()) return;
      const choices = session.group.textOutlines;
      if (field !== undefined && !Object.hasOwn(choices, field)) return;
      if (field !== undefined) delete choices[field];
      if (field === undefined || !Object.keys(choices).length) delete session.group.textOutlines;
      session.revision++;
      syncTextOutlineControls();
    },
    /** Puts the draft's images and values on a preview model (see artForModel) */
    decorate(model) {
      if (!session) return model;
      if (session.artSource !== undefined && !session.isCurrent()) {
        throw new ArtStateError('changed', { reason: 'editor-owner' });
      }
      const fg = viewOf('foreground');
      const bg = viewOf('background');
      const usable = (v) => (v && v.w && v.h ? { url: v.url, w: v.w, h: v.h, attachmentId: v.ref?.attachmentId ?? null } : null);
      if (session.artSource !== undefined && ((refOf('foreground') && !usable(fg)) || (refOf('background') && !usable(bg)))) {
        throw new ArtStateError('unavailable', { tileId: session.tileId, reason: 'editor-original' });
      }
      model.art = {
        mode: session.group.mode,
        identity: isIdentity(session.group),
        values: copyModeValues(activeModeValues(session.group)),
        foreground: usable(fg),
        background: usable(bg),
      };
      if (session.artSource !== undefined) {
        model.artworkUrl = '';
        model.artworkFallbackUrl = '';
      } else if (fg) {
        model.artworkUrl = fg.url;
        model.artworkFallbackUrl = '';
      }
      return model;
    },
    /** Why Save must wait: 'pending' (a picture is loading), 'failed' (a failure not dismissed) or null */
    blocked: () => (session ? session.closing || (session.artSource !== undefined && !session.isCurrent())
      ? 'stale' : blocked(session) : null),
    cutoutOpening,
    /** The draft's values, for a caller that commits several things in one revision */
    draft: () => (session ? { tileId: session.tileId, editGroupId: session.editGroupId, group: cloneGroupImages(session.group) } : null),
    snapshot() {
      const current = session;
      if (!current || current.closing) return null;
      const group = cloneGroupImages(current.group);
      const ids = [...new Set([group.foreground?.attachmentId, group.background?.attachmentId,
        current.cutoutOriginalId].filter(Boolean))];
      const holder = current.store.holder('editor-undo');
      try {
        holder.set(ids);
      } catch (error) {
        holder.release();
        throw error;
      }
      const token = Object.freeze({});
      snapshots.set(token, {
        group, ids, holder, store: current.store, cutoutOriginalId: current.cutoutOriginalId,
        tileId: current.tileId, editGroupId: current.editGroupId,
        reservation: current.artSource?.reservation,
        role: current.role, urls: { ...current.urls }, openedExtended: current.openedExtended,
        lastBackgroundColors: new Map(current.lastBackgroundColors), wholeFrameModes: new Set(current.wholeFrameModes),
        inactiveFrameRegions: new Map([...current.inactiveFrameRegions].map(([mode, values]) => [mode, { ...values }])),
      });
      return token;
    },
    restore(token) {
      const saved = snapshots.get(token);
      const current = session;
      if (!saved || !current || !editable() || saved.tileId !== current.tileId ||
          saved.editGroupId !== current.editGroupId || saved.reservation !== current.artSource?.reservation) return false;
      const imported = saved.store === current.store ? null : current.store.checkedHolder(
        saved.ids.map((id) => ({ ...saved.store.row(id), bytes: saved.store.bytes(id) })), { label: 'editor-undo-transfer' },
      );
      try {
        const existing = [current.base, current.group.foreground, current.group.background].filter(Boolean)
          .map((ref) => ref.attachmentId).filter((id) => current.store.has(id));
        current.view.set(new Set([...existing, ...saved.ids]));
        current.restoring = true;
        for (const layer of LAYERS) current.intake.cancel(layer);
        current.group = cloneGroupImages(saved.group);
        current.cutoutOriginalId = saved.cutoutOriginalId;
        current.role = saved.role;
        current.urls = { ...saved.urls };
        for (const [layer, panel] of Object.entries(dom.panels)) panel.linkInput.value = current.urls[layer];
        current.openedExtended = saved.openedExtended;
        current.lastBackgroundColors = new Map(saved.lastBackgroundColors);
        current.wholeFrameModes = new Set(saved.wholeFrameModes);
        current.inactiveFrameRegions = new Map(saved.inactiveFrameRegions);
        current.gesture = null;
        current.rangeAction = null;
        current.wheelAction = null;
        current.pendingNumbers.clear();
        current.restoredNumbers.clear();
        current.failure = null;
      } finally {
        current.restoring = false;
        imported?.release();
      }
      for (const input of container.querySelectorAll('input[data-art-value][type="number"]')) {
        input.value = fmt(currentPct(input.dataset.artValue, input.dataset.artRole));
      }
      changed();
      return true;
    },
    releaseSnapshot(token) {
      const saved = snapshots.get(token);
      if (!saved) return;
      saved.holder.release();
      snapshots.delete(token);
    },
    /** Snapshot an exact current editor draft for the host's document transaction.
     * All named group originals are copied while this opening holds them. The
     * host can retain the returned group and use values() as the new groupOf
     * input; neither the draft nor its later retirement mutates the old root.
     */
    captureDraft() {
      const current = session;
      if (!current || current.artSource === undefined) throw new ArtStateError('invalid', { reason: 'editor-owner' });
      if (!current.isCurrent()) throw new ArtStateError('changed', { reason: 'editor-owner' });
      const reason = blocked(current);
      if (reason) throw new ArtStateError(reason, { editGroupId: current.editGroupId });
      const revision = current.revision;
      const group = cloneGroupImages(current.group);
      const problems = validateImagesRecord({ byEdit: [{ editGroupId: current.editGroupId, ...group }] });
      if (problems.length) throw new ArtStateError('invalid', { editGroupId: current.editGroupId, problems });
      const originals = new Map();
      const prospective = current.artSource.kind === 'prospective';
      const entries = [];
      for (const layer of LAYERS) {
        const ref = group[layer];
        if (!ref) continue;
        const id = ref.attachmentId;
        if (!current.view.has(id) && current.intake.held(layer) !== id) {
          throw new ArtStateError('unknown-original', { editGroupId: current.editGroupId, layer, attachmentId: id });
        }
        if (!originals.has(id)) {
          const bytes = current.store.bytes(id);
          originals.set(id, bytes);
          if (prospective) entries.push({ ...current.store.row(id), bytes });
        }
      }
      const isCurrent = () => session === current && current.revision === revision &&
        current.isCurrent() && session === current && current.revision === revision && blocked(current) === null;
      if (!isCurrent()) throw new ArtStateError('changed', { reason: 'editor-owner' });
      const draft = Object.freeze({
        source: current.artSource,
        // Untouched inherits the tile's Studio source. Explicit intake/reset clears it
        // until a checked Apply pins the newly selected original.
        cutoutOriginalId: current.cutoutOriginalId,
        isCurrent,
        group: () => cloneGroupImages(group),
        values() {
          const values = cloneGroupImages(group);
          for (const layer of LAYERS) {
            const ref = values[layer];
            if (ref) values[layer] = { ...ref, bytes: new Uint8Array(originals.get(ref.attachmentId)) };
          }
          return values;
        },
      });
      if (prospective) {
        const { reservation, tileId, editGroupId, copyIds } = current.artSource;
        // A creator type switch rebuilds its store. Transfer the source of the staged cutout
        // alongside the two role images, without adding it as a third C07 role.
        const { cutoutOriginalId } = current;
        if (cutoutOriginalId && cutoutOriginalId !== current.base?.attachmentId && !originals.has(cutoutOriginalId)) {
          entries.push({ ...current.store.row(cutoutOriginalId), bytes: current.store.bytes(cutoutOriginalId) });
        }
        prospectiveDrafts.set(draft, {
          reservation, parentDoc: editorSources.get(current.artSource).parentDoc,
          tileId, editGroupId, copyId: copyIds[0], group, entries, cutoutOriginalId,
        });
      }
      return draft;
    },
    /**
     * Writes the draft into a document (at the caller's revision) and ends it: { ok: true }, or
     * { ok: false, reason } with 'closed', 'stale', 'pending', 'failed' or the refused value's code, the
     * draft then still open and the document unchanged.
     */
    commit(docArt, editGroupId = session?.editGroupId) {
      if (!session) return { ok: false, reason: 'closed' };
      if (session.artSource !== undefined) return { ok: false, reason: 'editor-owner' };
      if (!session.isCurrent()) return { ok: false, reason: 'stale' };
      const reason = blocked(session);
      if (reason) return { ok: false, reason };
      try {
        docArt.setGroup(editGroupId, session.group);
      } catch (error) {
        return { ok: false, reason: error.code || 'invalid' };
      }
      end();
      return { ok: true };
    },
    /** Ends the draft without writing anything (Cancel, Escape, backdrop, close) */
    discard: end,
    /** Language changed: new words, same values */
    retranslate: () => (session ? render() : translate()),
  };
}
