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
  LAYERS,
  MODES,
  OFFSET_MAX,
  OVERFRAME_RECT,
  ZOOM_MAX,
  ZOOM_MIN,
  adjustLayer,
  anchorFor,
  cloneGroupImages,
  cropOf,
  defaultGroupImages,
  defaultLayer,
  fitZoom,
  imagesRecordOf,
  isIdentity,
  isOpacity,
  panByCard,
  panBySelector,
  panLimits,
  placeLayer,
  sameGroupImages,
  validateImagesRecord,
  zoomAbout,
} from './art_placement.js';
import { ART_ACCEPT, captureFile, captureLink, createArtIntake } from './art_sources.js';

/** A refused change to a document's images: code 'unknown-original' or 'invalid'. */
export class ArtStateError extends Error {
  constructor(code, details = {}) {
    super(code);
    this.name = 'ArtStateError';
    this.code = code;
    this.details = details;
  }
}

const copyBase = (base) => (base === null ? null : { artworkId: base.artworkId, attachmentId: base.attachmentId });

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
  const sync = () => holder.set(referenced());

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
     * Sets a tile's base: null (intentionally blank) or { artworkId, attachmentId } of an original
     * already in the store. Cancels an unfinished capture of that tile.
     */
    setBase(tileId, base) {
      live();
      if (base !== null) requireOriginal(base.attachmentId, { tileId });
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
      const base = self.baseOf(tileId);
      return {
        base: base ?? null,
        foreground: values.foreground ?? (base ? { attachmentId: base.attachmentId, artworkId: base.artworkId } : null),
        background: values.background,
        values,
        identity: isIdentity(values),
        captured: base !== undefined,
      };
    },

    /** This document's view of an original (an object URL revoked with the document) */
    urlOf: (attachmentId) => holder.url(attachmentId),
    /** The C03 attachment row { id, mime, byteLength, widthPx, heightPx } of an original */
    rowOf: (attachmentId) => store.row(attachmentId),

    /** The C07 record for Save Project (throws 'missing-base' while a base is not captured) */
    record: (owners) => imagesRecordOf({ baseOf: self.baseOf, groupOf: (id) => groups.get(id) }, owners),
    /** Map attachment ID -> original bytes for every reference of a record */
    originalsOf(record) {
      const ids = new Set();
      for (const row of record.byTile) if (row.base) ids.add(row.base.attachmentId);
      for (const row of record.byEdit) for (const layer of LAYERS) if (row[layer]) ids.add(row[layer].attachmentId);
      return store.originals(ids);
    },

    /** Lets every original go (the document was replaced or closed) */
    release() {
      if (released) return;
      released = true;
      for (const id of [...captures.keys()]) stopCapture(id);
      holder.release();
    },
  };
  return self;
}

/**
 * Builds a document's images from a checked project record (P13 Open): staged is the Map
 * id -> { bytes, mime, byteLength, widthPx, heightPx } js/project/attachments.js
 * stageAttachments gives. All or nothing: on any problem the new holder is released and the
 * error thrown, and the live document is untouched.
 */
export function documentArtFromRecord(store, data, staged, { label = 'prepared' } = {}) {
  const art = createDocumentArt(store, { label });
  const intake = store.holder(`${label}:restore`);
  try {
    const problems = validateImagesRecord(data);
    if (problems.length) throw new ArtStateError('invalid', { problems });
    const requireStaged = (attachmentId, where) => {
      if (!staged.has(attachmentId)) throw new ArtStateError('unknown-original', { attachmentId, ...where });
    };
    // The live store can already contain an ID missing in this archive. Restore must
    // depend on the staged archive's originals, including the bases hidden by an override.
    for (const { tileId, base } of data.byTile) {
      if (base) requireStaged(base.attachmentId, { tileId });
    }
    for (const row of data.byEdit) {
      for (const layer of LAYERS) {
        if (row[layer]) requireStaged(row[layer].attachmentId, { editGroupId: row.editGroupId, layer });
      }
    }
    for (const [id, original] of staged) intake.add({ id, ...original });
    for (const { tileId, base } of data.byTile) art.setBase(tileId, base);
    for (const { editGroupId, ...group } of data.byEdit) art.setGroup(editGroupId, group);
    return art;
  } catch (error) {
    art.release();
    throw error;
  } finally {
    intake.release();
  }
}

// ---------------------------------------------------------------------------------------------
// What a tile draws (js/model.js puts this on the render model as model.art)

const copyModeValues = (values) => ({
  foreground: { ...values.foreground },
  background: { ...values.background },
  frameOpacity: values.frameOpacity,
});

/**
 * The images and values a tile of the committed document draws with:
 * { mode, identity, values, foreground, background }. foreground and background are
 * { url, w, h, attachmentId } or null; a null foreground means the tile's base is not captured,
 * so the model's own artwork address stays. values are the active mode's
 * { foreground, background, frameOpacity }; identity says the legacy cover draw applies.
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
    values: copyModeValues(values[values.mode]),
    foreground: view(drawn.foreground),
    background: view(drawn.background),
  };
}

// ---------------------------------------------------------------------------------------------
// The Artwork section of the card dialog

const PCT = 100;
const ZOOM_LOG_MIN = Math.log10(ZOOM_MIN * PCT); // 1e-10 %
const ZOOM_LOG_MAX = Math.log10(ZOOM_MAX * PCT); // 3200 %
const RANGE_KEYS = { ArrowUp: 1, ArrowRight: 1, ArrowDown: -1, ArrowLeft: -1, PageUp: 10, PageDown: -10 };
const camel = (reason) => reason.replace(/-([a-z])/g, (_, c) => c.toUpperCase()).replace(/^./, (c) => c.toUpperCase());
/** Short, stable digits for text (no exponent below 1e-6 is ever needed for a crop or a percentage) */
const fmt = (n) => String(Number(Number(n).toPrecision(6)));

let editorIds = 0;

/**
 * The Artwork section: builds its controls inside container and edits one draft per opening.
 *
 * options = {
 *   container        the element the section fills (P02's #card-edit-art)
 *   t(key, params)   localized words
 *   store            the art store (js/art_sources.js createArtStore) the document uses
 *   getDocument()    the live document art (createDocumentArt)
 *   onChange()       the draft changed: redraw the dialog's preview
 *   previewSurface   the dialog's card preview canvas (pointer drags on it pan the active layer)
 *   linkOptions      extra options for captureLink (none in a shipped build)
 * }
 * open(context) starts a draft: context = { binding, isCurrent(), tileId, editGroupId, model,
 * normalRect, copies, shared, legacyUrl, focus: 'file' | 'reset' | null }. decorate(model) puts the
 * draft's images on a preview model. blocked() says why Save must wait. commit(docArt) writes the
 * draft into a document and ends it; discard() ends it with nothing written.
 */
export function createArtEditor({ container, t, store, getDocument, onChange = () => {}, previewSurface = null, linkOptions = {} }) {
  const uid = `art-ed-${(editorIds += 1)}`;
  const dom = {};
  const images = new Map(); // url -> Promise<HTMLImageElement>
  let session = null;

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
  const slider = (name, key) => {
    const id = `${uid}-${name}`;
    const range = make('input', { type: 'range', id, step: 'any', 'data-art-value': name });
    const number = make('input', { type: 'number', step: 'any', inputmode: 'decimal', 'data-art-value': name, aria: key });
    const row = make('div', { class: 'art-ed-row' }, [make('label', { for: id, text: key }), range, number, make('span', { 'aria-hidden': 'true' }, ['%'])]);
    dom[`${name}Range`] = range;
    dom[`${name}Number`] = number;
    return row;
  };

  function build() {
    dom.heading = make('h3', { id: `${uid}-heading`, text: 'artSection' });
    dom.scope = make('p', { class: 'art-ed-scope' });
    dom.layer = make('fieldset', { class: 'art-ed-layer' }, [
      make('legend', { text: 'artLayerLabel' }),
      radio('layer', 'foreground', 'artLayerForeground'),
      radio('layer', 'background', 'artLayerBackground'),
    ]);
    dom.fileInput = make('input', { type: 'file', accept: ART_ACCEPT, hidden: '', tabindex: '-1' });
    dom.fileBtn = button('artChooseFile', 'file');
    dom.linkInput = make('input', { type: 'text', inputmode: 'url', id: `${uid}-link`, autocomplete: 'off', spellcheck: 'false' });
    dom.loadBtn = button('artLoad', 'load');
    dom.status = make('p', { role: 'status', 'aria-live': 'polite', class: 'art-ed-status' });
    dom.retryBtn = button('artRetry', 'retry');
    dom.dismissBtn = button('artDismiss', 'dismiss');
    dom.useCardBtn = button('artUseCardArt', 'use-card');
    dom.removeBgBtn = button('artRemoveBackground', 'remove-background');
    dom.override = make('p', { class: 'art-ed-override', text: 'artOverrideHides' });
    dom.source = make('div', { class: 'art-ed-source' }, [
      dom.fileInput,
      dom.fileBtn,
      make('label', { for: `${uid}-link`, text: 'artLinkLabel' }),
      dom.linkInput,
      dom.loadBtn,
      dom.status,
      make('div', { class: 'art-ed-actions' }, [dom.retryBtn, dom.dismissBtn, dom.useCardBtn, dom.removeBgBtn]),
      dom.override,
    ]);
    dom.mode = make('fieldset', { class: 'art-ed-mode' }, [
      make('legend', { text: 'artModeLabel' }),
      radio('mode', 'normal', 'artModeNormal'),
      radio('mode', 'overframe', 'artModeOverframe'),
    ]);
    dom.frameHint = make('p', { class: 'art-ed-hint', text: 'artFrameOpacityHint' });
    dom.placement = make('div', { class: 'art-ed-placement' }, [
      slider('frame', 'artFrameOpacity'),
      dom.frameHint,
      make('div', { class: 'art-ed-actions' }, [button('artResetFrameOpacity', 'reset-frame')]),
      slider('zoom', 'artZoom'),
      make('div', { class: 'art-ed-actions' }, [button('artFit', 'fit'), button('artHalve', 'halve'), button('artDouble', 'double')]),
      slider('panX', 'artPanX'),
      slider('panY', 'artPanY'),
      slider('opacity', 'artLayerOpacity'),
      make('div', { class: 'art-ed-actions' }, [button('artResetPlacement', 'reset-placement')]),
    ]);
    dom.view = make('canvas', { class: 'art-ed-view', width: '320', height: '320', 'aria-hidden': 'true' });
    dom.crop = make('p', { role: 'status', 'aria-live': 'polite', class: 'art-ed-crop' });
    dom.limit = make('p', { role: 'status', 'aria-live': 'assertive', class: 'art-ed-limit' });
    container.replaceChildren(dom.heading, dom.scope, dom.layer, dom.source, dom.mode, dom.placement, dom.view, dom.crop, dom.limit);
    container.setAttribute('aria-labelledby', dom.heading.id);
    wire();
    translate();
  }

  function translate() {
    for (const node of container.querySelectorAll('[data-i18n]')) node.textContent = t(node.dataset.i18n);
    for (const node of container.querySelectorAll('[data-i18n-aria]')) node.setAttribute('aria-label', t(node.dataset.i18nAria));
  }

  // ----- Draft values

  const role = () => session.role;
  const mode = () => session.group.mode;
  const dest = (m = mode()) => (m === 'overframe' ? [...OVERFRAME_RECT] : [...session.normalRect]);
  const anchor = (m = mode()) => anchorFor({ isPendulum: session.isPendulum }, m);
  const layerValues = () => session.group[mode()][role()];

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
      if (!store.has(ref.attachmentId)) return null;
      session.view.keep(ref.attachmentId);
      const row = store.row(ref.attachmentId);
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
    render();
    onChange();
  }

  function announceLimit(kind) {
    dom.limit.textContent = t(`artLimit${kind}`);
  }

  /** Puts a new value for the active layer, or keeps the last valid one and names the limit */
  function setLayer(next, kind) {
    if (!next) {
      announceLimit(kind);
      return false;
    }
    dom.limit.textContent = '';
    session.group[mode()][role()] = next;
    changed();
    return true;
  }

  // ----- Intake

  /** One standalone sentence per reason, with its recovery (never an address or internal error) */
  const failureText = (error) => {
    if (!error || error.kind === 'cancelled') return '';
    if (!error.kind || !error.reason) return t('artFailUnknown');
    return t(`artFail${camel(error.reason)}`, error.details);
  };

  /** Runs one intake call (a request or a retry) and applies its result if it is still current */
  async function attempt(call) {
    const current = session;
    const result = await call(current.intake);
    if (session !== current || !current.isCurrent() || result.status !== 'ready') return;
    // Only the latest valid result of a role replaces its source and resets its placements
    current.group[result.role] = { origin: result.source.origin, attachmentId: result.source.id };
    for (const m of MODES) current.group[m][result.role] = defaultLayer();
    changed();
  }

  const load = (which, loader) => attempt((intake) => intake.request(which, loader));

  function loadFile(file) {
    if (!file) return; // the picker was cancelled: nothing happens
    load(role(), (signal) => captureFile(file, { signal }));
  }

  function loadLink() {
    const text = dom.linkInput.value.trim();
    if (!text) return;
    load(role(), (signal) => captureLink(text, { ...linkOptions, signal }));
  }

  // ----- Actions

  function useCardArt() {
    session.intake.reset('foreground');
    session.group.foreground = null;
    for (const m of MODES) session.group[m].foreground = defaultLayer();
    changed();
  }

  function removeBackground() {
    session.intake.reset('background');
    session.group.background = null;
    for (const m of MODES) session.group[m].background = defaultLayer();
    changed();
  }

  function zoomTo(zoom) {
    const size = sizeOf();
    const d = dest();
    if (!size) return setLayer(adjustLayer(layerValues(), { zoom }), 'Zoom');
    const centre = [d[0] + d[2] / 2, d[1] + d[3] / 2];
    return setLayer(zoomAbout(layerValues(), d, size.w, size.h, anchor(), zoom, centre), 'Zoom');
  }

  const actions = {
    file: () => dom.fileInput.click(),
    load: loadLink,
    retry: () => attempt((intake) => intake.retry(role())),
    // Cancels a pending load or clears a failure: the last good picture stays
    dismiss: () => session.intake.cancel(role()),
    'use-card': useCardArt,
    'remove-background': removeBackground,
    'reset-frame': () => {
      session.group[mode()].frameOpacity = 1;
      changed();
    },
    fit: () => {
      const size = sizeOf();
      if (size) setLayer(adjustLayer(layerValues(), { zoom: Math.max(ZOOM_MIN, fitZoom(dest(), size.w, size.h)), dx: 0, dy: 0 }), 'Zoom');
    },
    halve: () => zoomTo(layerValues().zoom / 2),
    double: () => zoomTo(layerValues().zoom * 2),
    'reset-placement': () => setLayer(adjustLayer(layerValues(), { zoom: 1, dx: 0, dy: 0 }), 'Zoom'),
  };

  // ----- Value controls

  /** Applies a control's value in percent (zoom: percent too, the range holds its logarithm) */
  function applyValue(name, pct) {
    if (!Number.isFinite(pct)) return render();
    const v = pct / PCT;
    if (name === 'frame') {
      if (!isOpacity(v)) {
        announceLimit('Opacity');
        return render();
      }
      dom.limit.textContent = '';
      session.group[mode()].frameOpacity = v;
      return changed();
    }
    const field = { zoom: 'zoom', panX: 'dx', panY: 'dy', opacity: 'opacity' }[name];
    const kind = { zoom: 'Zoom', panX: 'Pan', panY: 'Pan', opacity: 'Opacity' }[name];
    if (name === 'zoom') return zoomTo(v) || render();
    return setLayer(adjustLayer(layerValues(), { [field]: v }), kind) || render();
  }

  /** The percentage a control shows now */
  function currentPct(name) {
    if (name === 'frame') return session.group[mode()].frameOpacity * PCT;
    const field = { zoom: 'zoom', panX: 'dx', panY: 'dy', opacity: 'opacity' }[name];
    return layerValues()[field] * PCT;
  }

  /** Arrow ±1 percentage point, Page ±10, Home/End the range ends; zoom below 1% halves/doubles */
  function stepValue(name, step) {
    const now = currentPct(name);
    if (name !== 'zoom') return now + step;
    if (step > 0) return now < 1 ? Math.min(now * (step === 1 ? 2 : 10), 1) : now + step;
    const next = now + step;
    if (next >= 1) return next;
    return now > 1 ? 1 : now / (step === -1 ? 2 : 10);
  }

  function rangeEnds(name) {
    if (name === 'zoom') return [ZOOM_MIN * PCT, ZOOM_MAX * PCT];
    if (name === 'frame' || name === 'opacity') return [0, PCT];
    return [Number(dom[`${name}Range`].min), Number(dom[`${name}Range`].max)];
  }

  function onValueKey(event) {
    // Never a form submit (the card's Save) from any field of this section
    if (event.key === 'Enter' && event.target instanceof HTMLInputElement) event.preventDefault();
    const name = event.target.dataset.artValue;
    if (!name) return;
    if (event.key === 'Enter') {
      if (event.target.type === 'number') applyValue(name, Number(event.target.value));
      return;
    }
    if (event.target.type !== 'range') return;
    if (event.key === 'Home' || event.key === 'End') {
      event.preventDefault();
      const [lo, hi] = rangeEnds(name);
      applyValue(name, event.key === 'Home' ? lo : hi);
      return;
    }
    const step = RANGE_KEYS[event.key];
    if (step === undefined) return;
    event.preventDefault();
    applyValue(name, stepValue(name, step));
  }

  function onValueInput(event) {
    const input = event.target;
    const name = input.dataset.artValue;
    if (!name || input.type !== 'range') return;
    const raw = Number(input.value);
    applyValue(name, name === 'zoom' ? 10 ** raw : raw);
  }

  function onValueChange(event) {
    const input = event.target;
    if (input.dataset.artValue && input.type === 'number') applyValue(input.dataset.artValue, Number(input.value));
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
    if (!session || event.button > 0) return;
    const size = sizeOf();
    if (!size) return;
    event.preventDefault();
    event.target.setPointerCapture?.(event.pointerId);
    session.gesture = { kind, pointerId: event.pointerId, x: event.clientX, y: event.clientY, start: { ...layerValues() }, size, ...extra };
  }

  function moveGesture(event) {
    const g = session?.gesture;
    if (!g || event.pointerId !== g.pointerId) return;
    const d = dest();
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
          next = zoomAbout(g.start, d, g.size.w, g.size.h, anchor(), zoom, pivotCard);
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
    session.group[mode()][role()] = next;
    changed();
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
    event.preventDefault();
    event.stopPropagation();
    session.gesture = null;
    session.group[mode()][role()] = g.start;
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

  function wire() {
    container.addEventListener('click', (event) => {
      const action = event.target.closest('[data-art-action]')?.dataset.artAction;
      if (action && session) actions[action]();
    });
    dom.fileInput.addEventListener('change', (event) => {
      const file = event.target.files?.[0];
      // Cleared at once, so picking the same file again still counts as a pick
      event.target.value = '';
      if (session) loadFile(file);
    });
    dom.linkInput.addEventListener('keydown', (event) => {
      if (event.key !== 'Enter') return;
      event.preventDefault();
      if (session) loadLink();
    });
    container.addEventListener('keydown', (event) => session && onValueKey(event));
    container.addEventListener('input', (event) => session && onValueInput(event));
    container.addEventListener('change', (event) => {
      if (!session) return;
      const input = event.target;
      if (input.type === 'radio' && input.name === `${uid}-layer`) {
        session.role = input.value;
        render();
      } else if (input.type === 'radio' && input.name === `${uid}-mode`) {
        session.group.mode = input.value;
        changed();
      } else {
        onValueChange(event);
      }
    });
    dom.view.addEventListener('pointerdown', (event) => session && onViewDown(event));
    for (const target of [dom.view, previewSurface].filter(Boolean)) {
      target.addEventListener('pointermove', moveGesture);
      target.addEventListener('pointerup', endGesture);
      target.addEventListener('pointercancel', endGesture);
    }
    previewSurface?.addEventListener('pointerdown', (event) => session && startGesture('pan', event));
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
    if (session !== current || viewOf()?.url !== v.url) return;
    if (!v.ref && !(current.legacySize?.w > 0)) {
      current.legacySize = { w: img.naturalWidth, h: img.naturalHeight };
      return render();
    }
    const geo = viewGeometry();
    if (!geo) return;
    ctx.clearRect(0, 0, dom.view.width, dom.view.height);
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

  function setValueControl(name, pct, [lo, hi]) {
    const range = dom[`${name}Range`];
    const number = dom[`${name}Number`];
    if (name === 'zoom') {
      range.min = String(ZOOM_LOG_MIN);
      range.max = String(ZOOM_LOG_MAX);
      range.value = String(Math.log10(pct));
    } else {
      range.min = String(lo);
      range.max = String(hi);
      range.value = String(pct);
    }
    range.setAttribute('aria-valuetext', `${fmt(pct)} %`);
    if (document.activeElement !== number) number.value = fmt(pct);
  }

  function render() {
    if (!session) return;
    translate();
    const s = session;
    dom.scope.textContent = s.shared ? t('artScopeShared', { count: s.copies }) : t('artScopeOwn');
    for (const input of dom.layer.querySelectorAll('input')) input.checked = input.value === s.role;
    for (const input of dom.mode.querySelectorAll('input')) input.checked = input.value === s.group.mode;

    const which = role();
    const error = s.intake.failure(which);
    const v = viewOf(which);
    if (s.intake.pending(which)) dom.status.textContent = t('artStatusLoading');
    else if (error) dom.status.textContent = failureText(error);
    else if (v && v.ref && store.has(v.ref.attachmentId)) {
      const row = store.row(v.ref.attachmentId);
      dom.status.textContent = t('artStatusLoaded', { type: row.mime.replace('image/', '').toUpperCase(), width: row.widthPx, height: row.heightPx });
    } else dom.status.textContent = '';
    dom.retryBtn.hidden = !(error && error.retryable);
    const pending = s.intake.pending(which);
    dom.dismissBtn.hidden = !error && !pending;
    dom.dismissBtn.dataset.i18n = pending ? 'artCancelLoad' : 'artDismiss';
    dom.dismissBtn.textContent = t(dom.dismissBtn.dataset.i18n);
    dom.useCardBtn.hidden = which !== 'foreground';
    dom.useCardBtn.disabled = !s.group.foreground && !s.intake.pending('foreground') && !s.intake.failure('foreground');
    dom.removeBgBtn.hidden = which !== 'background';
    dom.removeBgBtn.disabled = !s.group.background && !s.intake.pending('background') && !s.intake.failure('background');
    dom.override.hidden = !(which === 'foreground' && s.group.foreground && s.base);

    const values = layerValues();
    const size = sizeOf(which);
    const limits = size ? panLimits(dest(), size.w, size.h, values) : { dx: [Math.min(-1, values.dx), Math.max(1, values.dx)], dy: [Math.min(-1, values.dy), Math.max(1, values.dy)] };
    setValueControl('frame', s.group[mode()].frameOpacity * PCT, [0, PCT]);
    setValueControl('zoom', values.zoom * PCT, [ZOOM_MIN * PCT, ZOOM_MAX * PCT]);
    setValueControl('panX', values.dx * PCT, limits.dx.map((n) => Math.max(-OFFSET_MAX, n) * PCT));
    setValueControl('panY', values.dy * PCT, limits.dy.map((n) => Math.max(-OFFSET_MAX, n) * PCT));
    setValueControl('opacity', values.opacity * PCT, [0, PCT]);
    const placeable = Boolean(size);
    for (const name of ['zoom', 'panX', 'panY', 'opacity']) {
      dom[`${name}Range`].disabled = !placeable;
      dom[`${name}Number`].disabled = !placeable;
    }
    if (size) {
      const [x, y, w, h] = cropOf(dest(), size.w, size.h, values, anchor());
      dom.crop.textContent = t('artCropSummary', { x: fmt(x), y: fmt(y), w: fmt(w), h: fmt(h), width: size.w, height: size.h });
    } else dom.crop.textContent = '';
    prune();
    drawView();
  }

  /** Keep the two shown originals and the current tile's reset base; release replaced pictures. */
  function prune() {
    const shown = new Set();
    for (const which of LAYERS) {
      const ref = refOf(which);
      if (ref && store.has(ref.attachmentId)) shown.add(ref.attachmentId);
    }
    const needed = new Set(shown);
    if (session.base && store.has(session.base.attachmentId)) needed.add(session.base.attachmentId);
    session.view.set(needed);
    const urls = new Set([...shown].map((id) => session.view.url(id)));
    if (session.legacyUrl) urls.add(session.legacyUrl);
    for (const url of [...images.keys()]) if (!urls.has(url)) images.delete(url);
  }

  // ----- Opening, preview, Save and dismissal

  function end() {
    if (!session) return;
    session.gesture = null;
    session.intake.close();
    session.view.release();
    session = null;
    images.clear();
    dom.limit.textContent = '';
  }

  build();

  return {
    get open() {
      return Boolean(session);
    },
    /** Starts a draft for one dialog opening (ends any earlier one, which writes nothing) */
    start(context) {
      end();
      const docArt = getDocument();
      const initial = context.initial ?? docArt.groupOf(context.editGroupId);
      const base = context.base !== undefined ? context.base : docArt.baseOf(context.tileId);
      const isCurrent = () => (context.isCurrent ? context.isCurrent() : true);
      const intake = createArtIntake(store, {
        binding: context.binding,
        isCurrent,
        // Pending and failed change whether Save may run: the dialog hears of every change
        onChange: () => session && changed(),
      });
      session = {
        tileId: context.tileId,
        editGroupId: context.editGroupId,
        isCurrent,
        group: cloneGroupImages(initial),
        base: base ?? null,
        legacyUrl: context.legacyUrl ?? null,
        legacySize: null,
        normalRect: [...context.normalRect],
        isPendulum: Boolean(context.isPendulum),
        copies: context.copies ?? 1,
        shared: Boolean(context.shared),
        role: 'foreground',
        intake,
        view: store.holder(`editor:${intake.opening.generation}`),
        gesture: null,
      };
      dom.linkInput.value = '';
      if (context.focus === 'reset') useCardArt();
      render();
      if (context.focus === 'file') dom.fileBtn.focus();
      else if (context.focus === 'reset') dom.layer.querySelector('input:checked')?.focus();
    },
    /** The dialog's card type or Pendulum size changed: reproject, never rewrite the values */
    setGeometry({ normalRect, isPendulum }) {
      if (!session) return;
      session.normalRect = [...normalRect];
      session.isPendulum = Boolean(isPendulum);
      render();
    },
    /** Puts the draft's images and values on a preview model (see artForModel) */
    decorate(model) {
      if (!session) return model;
      const fg = viewOf('foreground');
      const bg = viewOf('background');
      const usable = (v) => (v && v.w && v.h ? { url: v.url, w: v.w, h: v.h, attachmentId: v.ref?.attachmentId ?? null } : null);
      model.art = {
        mode: session.group.mode,
        identity: isIdentity(session.group),
        values: copyModeValues(session.group[session.group.mode]),
        foreground: usable(fg),
        background: usable(bg),
      };
      if (fg) {
        model.artworkUrl = fg.url;
        model.artworkFallbackUrl = '';
      }
      return model;
    },
    /** Why Save must wait: 'pending' (a picture is loading), 'failed' (a failure not dismissed) or null */
    blocked: () => (session ? session.intake.blocked() : null),
    /** The draft's values, for a caller that commits several things in one revision */
    draft: () => (session ? { tileId: session.tileId, editGroupId: session.editGroupId, group: cloneGroupImages(session.group) } : null),
    /**
     * Writes the draft into a document (at the caller's revision) and ends it: { ok: true }, or
     * { ok: false, reason } with 'closed', 'stale', 'pending', 'failed' or the refused value's code, the
     * draft then still open and the document unchanged.
     */
    commit(docArt, editGroupId = session?.editGroupId) {
      if (!session) return { ok: false, reason: 'closed' };
      if (!session.isCurrent()) return { ok: false, reason: 'stale' };
      const blocked = session.intake.blocked();
      if (blocked) return { ok: false, reason: blocked };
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
