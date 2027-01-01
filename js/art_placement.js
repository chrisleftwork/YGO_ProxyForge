/**
 * Artwork placement (C07 v1 revision 2): the editable image values of a deck and the arithmetic
 * both engines and the editor share.
 *
 * Each tile keeps its own base (the selected catalog artwork, a generated blank or nothing), and
 * each edit group keeps an optional foreground that replaces those bases, an optional background
 * under it, a mode (normal art window or overframe) and, per mode, a {zoom, dx, dy, opacity} for
 * both layers plus whole-frame or region opacity values. Images use the SHA-256 of their original
 * bytes as their names. The bytes live in js/art_sources.js and js/project/attachments.js.
 *
 * Coordinates are C05 logical card pixels (813 x 1185, origin top left). A destination is
 * [X, Y, W, H]; a source is its upright decoded size w x h in pixels. Zoom multiplies cover:
 * zoom 1 fills the destination like the legacy cover draw. Offsets are fractions of the
 * destination's width and height, positive right and down.
 *
 * Pure: no DOM, no requests, no storage. Values given to these functions are never modified.
 */

import { tilesOf, validateDeck } from './deck_state.js';

export const C07_VERSION = 1;
export const CONVERTED_CATALOG_PROVENANCE = 'catalog-converted-jpeg';

/** A refused change to a document's images. */
export class ArtStateError extends Error {
  constructor(code, details = {}) {
    super(code);
    this.name = 'ArtStateError';
    this.code = code;
    this.details = details;
  }
}

/** Where a foreground or background came from. Catalog and generated bases have no origin. */
export const ORIGINS = Object.freeze(['upload', 'deviantart-page', 'deviantart-direct', 'imgur-page', 'imgur-direct']);
export const MODES = Object.freeze(['normal', 'overframe']);
export const LAYERS = Object.freeze(['foreground', 'background']);
export const FRAME_REGIONS = Object.freeze(['outline', 'title', 'effect']);

export const ZOOM_MIN = 1e-12;
export const ZOOM_MAX = 32;
/** The numeric guard for offsets (32-bit source sizes at 32x zoom), far beyond any control range */
export const OFFSET_MAX = 2 ** 38;

export const CARD_WIDTH = 813;
export const CARD_HEIGHT = 1185;
/** The overframe destination on every card type */
export const OVERFRAME_RECT = Object.freeze([0, 0, CARD_WIDTH, CARD_HEIGHT]);

const ATTACHMENT_ID = /^sha256:[0-9a-f]{64}$/;
const LAYER_KEYS = ['zoom', 'dx', 'dy', 'opacity'];
const MODE_KEYS = ['foreground', 'background', 'frameOpacity'];
export const LAYER_LINKS = Object.freeze(['zoom', 'position', 'opacity']);
const OPTIONAL_MODE_KEYS = [
  'frameRegionOpacity', 'backgroundColor', 'backgroundFrame', 'backgroundFrameLinked',
  'backgroundBorderLinked', 'layerLinks', 'extendedInitialized', 'effectTextOutline', 'textOutlines',
];

export const LEGACY_BACKGROUND_FRAME_IDS = Object.freeze([
  'normal', 'effect', 'ritual', 'fusion', 'synchro', 'xyz', 'token', 'dark-synchro',
  'legendary', 'obelisk', 'slifer', 'ra', 'spell', 'trap', 'skill', 'link',
  'pendulum-normal', 'pendulum-effect', 'pendulum-ritual', 'pendulum-fusion', 'pendulum-synchro', 'pendulum-xyz',
]);
export const STYLED_BACKGROUND_FRAME_IDS = Object.freeze(['raviel', 'uria', 'hamon', 'zarc', 'rebirth']);
export const BACKGROUND_FRAME_IDS = Object.freeze([...LEGACY_BACKGROUND_FRAME_IDS, ...STYLED_BACKGROUND_FRAME_IDS]);
// The optional lossless panel occupies a separate strip under the original card-size body.
export const BACKGROUND_NAME_STRIP_TOP = 45;
export const BACKGROUND_NAME_STRIP_HEIGHT = 95;
export const BACKGROUND_FRAME_BORDERS = Object.freeze(['normal', 'foil', 'platinum']);
const GROUP_KEYS = ['foreground', 'background', 'mode', 'normal', 'overframe'];
const SOURCE_KEYS = ['origin', 'attachmentId'];
const BASE_KEYS = ['artworkId', 'attachmentId'];
const CONVERTED_BASE_KEYS = [...BASE_KEYS, 'provenance'];
const ROW_KEYS = ['editGroupId', ...GROUP_KEYS];
export const TEXT_OUTLINE_FIELDS = Object.freeze(['typeLine', 'pendScale', 'atk', 'def', 'edition', 'setCode', 'passcode', 'watermarkText']);

const validTextOutlines = (value) => isRecord(value) && Object.keys(value).every(
  (key) => TEXT_OUTLINE_FIELDS.includes(key) && typeof value[key] === 'boolean');
const hasOptionalTextOutlines = (value, keys) =>
  hasExactly(value, Object.hasOwn(value, 'textOutlines') ? [...keys, 'textOutlines'] : keys);
export const sameTextOutlines = (a, b) =>
  TEXT_OUTLINE_FIELDS.every((key) => a?.[key] === b?.[key]);

// Outline choices are stored once per group and accompany its active mode when painting.
export function activeModeValues(group) {
  return {
    ...group[group.mode],
    ...(group.textOutlines === undefined ? {} : { textOutlines: Object.freeze({ ...group.textOutlines }) }),
  };
}

// ---------------------------------------------------------------------------------------------
// Values

const isRecord = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const hasExactly = (value, keys) =>
  isRecord(value) && Object.keys(value).length === keys.length && keys.every((key) => Object.hasOwn(value, key));
const finite = (n) => typeof n === 'number' && Number.isFinite(n);
const catalogId = (value) => typeof value === 'string' && /^[1-9][0-9]*$/.test(value);

export const isConvertedCatalogBase = (base) => isRecord(base) &&
  Object.hasOwn(base, 'provenance') && base.provenance === CONVERTED_CATALOG_PROVENANCE;

export function validImageBase(base, allowConverted = false) {
  if (base === null) return true;
  const marked = allowConverted && isConvertedCatalogBase(base);
  const keys = marked ? CONVERTED_BASE_KEYS : BASE_KEYS;
  return isRecord(base) && Reflect.ownKeys(base).length === keys.length &&
    keys.every((key) => Object.hasOwn(base, key)) &&
    (marked ? catalogId(base.artworkId) : base.artworkId === null || catalogId(base.artworkId)) &&
    typeof base.attachmentId === 'string' && ATTACHMENT_ID.test(base.attachmentId);
}

export function copyImageBase(base) {
  if (base === null) return null;
  const { artworkId, attachmentId } = base;
  return {
    artworkId, attachmentId,
    ...(Object.hasOwn(base, 'provenance') ? { provenance: base.provenance } : {}),
  };
}

function checkedSettingsCapability(projectVersion, settingsRevision) {
  const expected = [undefined, 1, 2, 3, 3][projectVersion];
  if (!Number.isInteger(projectVersion) || expected === undefined ||
      ((projectVersion === 4 || settingsRevision !== undefined) && settingsRevision !== expected)) {
    throw new ArtStateError('invalid', { path: 'data', reason: 'settings-revision' });
  }
  return expected;
}

export const isZoom = (n) => finite(n) && n >= ZOOM_MIN && n <= ZOOM_MAX;
export const isOffset = (n) => finite(n) && Math.abs(n) <= OFFSET_MAX;
export const isOpacity = (n) => finite(n) && n >= 0 && n <= 1;

/** Whether a value is a whole, valid {zoom, dx, dy, opacity} */
export function isLayerValues(value) {
  return (
    hasExactly(value, LAYER_KEYS) &&
    isZoom(value.zoom) &&
    isOffset(value.dx) &&
    isOffset(value.dy) &&
    isOpacity(value.opacity)
  );
}

const hasModeKeys = (value) => isRecord(value) &&
  hasExactly(value, [...MODE_KEYS, ...OPTIONAL_MODE_KEYS.filter((key) => Object.hasOwn(value, key))]);

const isBackgroundColor = (value) => typeof value === 'string' && value.length === 7 && /^#[0-9a-f]{6}$/.test(value);

export function isFrameRegionOpacity(value) {
  return hasExactly(value, FRAME_REGIONS) && FRAME_REGIONS.every((region) => isOpacity(value[region]));
}

export function isBackgroundFrame(value) {
  if (!isRecord(value)) return false;
  const hasNameBox = Object.hasOwn(value, 'showNameBox');
  const hasOpacity = Object.hasOwn(value, 'opacity');
  const keys = ['frame', 'border'];
  if (hasNameBox) keys.push('showNameBox');
  if (hasOpacity) keys.push('opacity');
  return hasExactly(value, keys) &&
    BACKGROUND_FRAME_IDS.includes(value.frame) && BACKGROUND_FRAME_BORDERS.includes(value.border) &&
    (!hasNameBox || typeof value.showNameBox === 'boolean') && (!hasOpacity || isOpacity(value.opacity));
}

export function sameBackgroundFrame(a, b) {
  return a === b || (a !== undefined && b !== undefined && a.frame === b.frame &&
    a.border === b.border && (a.showNameBox ?? false) === (b.showNameBox ?? false) &&
    (a.opacity ?? 1) === (b.opacity ?? 1));
}

const isLayerLinks = (value) => hasExactly(value, LAYER_LINKS) &&
  LAYER_LINKS.every((key) => typeof value[key] === 'boolean');

export function isModeValues(value) {
  return hasModeKeys(value) && isLayerValues(value.foreground) && isLayerValues(value.background) &&
    isOpacity(value.frameOpacity) &&
    (!Object.hasOwn(value, 'frameRegionOpacity') || isFrameRegionOpacity(value.frameRegionOpacity)) &&
    (!Object.hasOwn(value, 'backgroundColor') || isBackgroundColor(value.backgroundColor)) &&
    (!Object.hasOwn(value, 'backgroundFrame') || isBackgroundFrame(value.backgroundFrame)) &&
    (!Object.hasOwn(value, 'backgroundFrameLinked') || typeof value.backgroundFrameLinked === 'boolean') &&
    (!Object.hasOwn(value, 'backgroundBorderLinked') || typeof value.backgroundBorderLinked === 'boolean') &&
    (!Object.hasOwn(value, 'layerLinks') || isLayerLinks(value.layerLinks)) &&
    (!Object.hasOwn(value, 'extendedInitialized') || value.extendedInitialized === true) &&
    (!Object.hasOwn(value, 'effectTextOutline') || typeof value.effectTextOutline === 'boolean') &&
    (!Object.hasOwn(value, 'textOutlines') || validTextOutlines(value.textOutlines));
}

/** The least opaque visible frame region selects the protected composition sources. */
export function framePlanningOpacity(values) {
  const regions = values?.frameRegionOpacity;
  return regions === undefined ? values?.frameOpacity : Math.min(regions.outline, regions.title, regions.effect);
}

export const frameIsOpaque = (values) => framePlanningOpacity(values) === 1;

/** Include the retained whole-frame value and the current choice of opacity controls. */
export function sameFrameOpacity(a, b) {
  if (!Object.is(a.frameOpacity, b.frameOpacity)) return false;
  const aRegions = a.frameRegionOpacity;
  const bRegions = b.frameRegionOpacity;
  return aRegions === undefined || bRegions === undefined ? aRegions === bRegions :
    FRAME_REGIONS.every((region) => Object.is(aRegions[region], bRegions[region]));
}

export function isImageSource(value) {
  return (
    hasExactly(value, SOURCE_KEYS) &&
    ORIGINS.includes(value.origin) &&
    typeof value.attachmentId === 'string' &&
    ATTACHMENT_ID.test(value.attachmentId)
  );
}

export const defaultLayer = () => ({ zoom: 1, dx: 0, dy: 0, opacity: 1 });
export const defaultModeValues = () => ({ foreground: defaultLayer(), background: defaultLayer(), frameOpacity: 1 });

/** A group's values when nothing was ever edited (or after an explicit full reset) */
export const defaultGroupImages = () => ({
  foreground: null,
  background: null,
  mode: 'normal',
  normal: defaultModeValues(),
  overframe: defaultModeValues(),
});

const copySource = (source) => (source ? { origin: source.origin, attachmentId: source.attachmentId } : null);
const copyLayer = ({ zoom, dx, dy, opacity }) => ({ zoom, dx, dy, opacity });
const copyMode = (mode) => ({
  foreground: copyLayer(mode.foreground),
  background: copyLayer(mode.background),
  frameOpacity: mode.frameOpacity,
  ...(Object.hasOwn(mode, 'frameRegionOpacity') ? { frameRegionOpacity: { ...mode.frameRegionOpacity } } : {}),
  ...(Object.hasOwn(mode, 'backgroundColor') ? { backgroundColor: mode.backgroundColor } : {}),
  ...(Object.hasOwn(mode, 'backgroundFrame') ? { backgroundFrame: { ...mode.backgroundFrame } } : {}),
  ...(Object.hasOwn(mode, 'backgroundFrameLinked') ? { backgroundFrameLinked: mode.backgroundFrameLinked } : {}),
  ...(Object.hasOwn(mode, 'backgroundBorderLinked') ? { backgroundBorderLinked: mode.backgroundBorderLinked } : {}),
  ...(mode.layerLinks === undefined ? {} : { layerLinks: { ...mode.layerLinks } }),
  ...(mode.extendedInitialized === true ? { extendedInitialized: true } : {}),
  ...(Object.hasOwn(mode, 'effectTextOutline') ? { effectTextOutline: mode.effectTextOutline } : {}),
  ...(Object.hasOwn(mode, 'textOutlines') ? { textOutlines: { ...mode.textOutlines } } : {}),
});

/** An independent copy of a group's values (a split copy, a draft, a frozen job) */
export function cloneGroupImages(group) {
  return {
    foreground: copySource(group.foreground),
    background: copySource(group.background),
    mode: group.mode,
    normal: copyMode(group.normal),
    overframe: copyMode(group.overframe),
    ...(group.textOutlines === undefined ? {} : { textOutlines: { ...group.textOutlines } }),
  };
}

/** Whether two groups hold the same values */
export function sameGroupImages(a, b) {
  const sameSource = (x, y) => (x === null || y === null ? x === y : x.origin === y.origin && x.attachmentId === y.attachmentId);
  const sameLayer = (x, y) => LAYER_KEYS.every((key) => Object.is(x[key], y[key]));
  const sameMode = (x, y) =>
    sameLayer(x.foreground, y.foreground) && sameLayer(x.background, y.background) &&
    x.backgroundColor === y.backgroundColor && sameBackgroundFrame(x.backgroundFrame, y.backgroundFrame) &&
    x.backgroundFrameLinked === y.backgroundFrameLinked && x.effectTextOutline === y.effectTextOutline &&
    x.backgroundBorderLinked === y.backgroundBorderLinked && x.extendedInitialized === y.extendedInitialized &&
    (x.layerLinks === undefined || y.layerLinks === undefined ? x.layerLinks === y.layerLinks :
      LAYER_LINKS.every((key) => x.layerLinks[key] === y.layerLinks[key])) && sameFrameOpacity(x, y);
  return (
    sameSource(a.foreground, b.foreground) &&
    sameSource(a.background, b.background) &&
    a.mode === b.mode && sameTextOutlines(a.textOutlines, b.textOutlines) &&
    sameMode(a.normal, b.normal) &&
    sameMode(a.overframe, b.overframe)
  );
}

/**
 * Whether a group draws exactly like the legacy card: no background, the normal window, the
 * default foreground placement and an opaque frame. Such a card keeps the legacy cover draw in
 * both engines (its foreground, if any, replaces the picture and nothing else).
 */
export function isIdentity(group) {
  if (!group) return true;
  const { normal } = group;
  return (
    group.background === null &&
    group.mode === 'normal' &&
    normal.backgroundColor === undefined && normal.backgroundFrame === undefined &&
    frameIsOpaque(normal) &&
    normal.foreground.zoom === 1 &&
    normal.foreground.dx === 0 &&
    normal.foreground.dy === 0 &&
    normal.foreground.opacity === 1
  );
}

/**
 * A layer with some values changed, or null when the result leaves a C07 range (the caller keeps
 * the last valid value and says which limit stopped it).
 */
export function adjustLayer(layer, changes) {
  const next = { ...copyLayer(layer), ...changes };
  return isLayerValues(next) ? next : null;
}

// ---------------------------------------------------------------------------------------------
// Geometry

/** The vertical anchor: the top for the normal Pendulum window, the middle otherwise */
export function anchorFor(model, mode = 'normal') {
  return mode === 'normal' && model && model.isPendulum ? 0 : 0.5;
}

/** The scale at which a w x h source just covers the destination (zoom 1) */
export function coverScale(dest, w, h) {
  return Math.max(dest[2] / w, dest[3] / h);
}

/** The zoom at which the whole source just fits inside the destination (may be far below 1%) */
export function fitZoom(dest, w, h) {
  return Math.min(dest[2] / w, dest[3] / h) / coverScale(dest, w, h);
}

/** Where a layer's whole source lands: { s, left, top, width, height } in card pixels */
export function placeLayer(dest, w, h, layer, anchor) {
  const [X, Y, W, H] = dest;
  const s = layer.zoom * coverScale(dest, w, h);
  const width = s * w;
  const height = s * h;
  return {
    s,
    left: X + (W - width) / 2 + layer.dx * W,
    top: Y + anchor * (H - height) + layer.dy * H,
    width,
    height,
  };
}

/** Both the mode toggle and Studio initialize a pristine Extended Art frame once. */
export function seedExtendedArt(group, { openedExtended = false, backgroundFrame = null, mainBorder = 'normal' }) {
  const values = group.overframe;
  if (values.extendedInitialized) return values;
  const defaults = defaultGroupImages();
  const pristine = sameGroupImages({ ...defaults, overframe: values }, defaults);
  // A saved pre-link Extended Art mode can intentionally have a neutral frame.
  if (openedExtended || group.mode === 'overframe' || !pristine) return { ...values, extendedInitialized: true };
  return {
    ...values, extendedInitialized: true,
    frameRegionOpacity: { outline: 0, title: 0, effect: 0.85 },
    backgroundFrame: { frame: backgroundFrame ?? 'normal', border: mainBorder, showNameBox: true },
    backgroundFrameLinked: backgroundFrame !== null,
  };
}

/** A tile's inherited original is the fallback, not an occupied foreground slot. */
export function cutoutRoles(group, choices) {
  const roles = LAYERS.filter((role) => choices?.[role] !== 'skip');
  if (!roles.length || roles.some((role) => choices?.[role] !== (group[role] ? 'replace' : 'add'))) {
    throw new ArtStateError('changed', { reason: 'cutout-roles' });
  }
  return roles;
}

/** Map the source image into the new window without baking its crop into either PNG. */
export function cutoutPlacement(group, choices, geometry) {
  const roles = cutoutRoles(group, choices);
  const next = cloneGroupImages(group);
  const { width, height, normalRect, backgroundOriginal } = geometry;
  const source = group[group.mode].foreground;
  let placement = source;
  if (roles.includes('foreground')) {
    next.overframe = seedExtendedArt(next, geometry);
    next.mode = 'overframe';
    if (group.mode === 'normal') {
      const image = placeLayer(normalRect, width, height, source, anchorFor(geometry, 'normal'));
      const [x, y, w, h] = OVERFRAME_RECT;
      placement = {
        zoom: image.s / coverScale(OVERFRAME_RECT, width, height),
        dx: (image.left - x - (w - image.width) / 2) / w,
        dy: (image.top - y - anchorFor(geometry, 'overframe') * (h - image.height)) / h,
        opacity: source.opacity,
      };
      if (!isLayerValues(placement)) throw new ArtStateError('invalid', { reason: 'cutout-placement' });
    }
  }
  for (const role of roles) {
    // A separately moved background still uses its own transform when the
    // replacement has the same pixel grid and destination window.
    if (role === 'background' && group.background && group.mode === next.mode &&
        backgroundOriginal?.width === width && backgroundOriginal?.height === height) continue;
    const opacity = group[role] ? group[group.mode][role].opacity : source.opacity;
    next[next.mode][role] = { ...placement, opacity };
  }
  return next;
}

/**
 * The part of the source that lands inside the destination (and the card):
 * { sx, sy, sw, sh } in source pixels and { dx, dy, dw, dh } in card pixels, or null when no part
 * of the source is visible. Engines sample only this window and never scale the whole source.
 */
export function visiblePart(dest, w, h, layer, anchor) {
  const p = placeLayer(dest, w, h, layer, anchor);
  const [X, Y, W, H] = dest;
  const x0 = Math.max(p.left, X, 0);
  const y0 = Math.max(p.top, Y, 0);
  const x1 = Math.min(p.left + p.width, X + W, CARD_WIDTH);
  const y1 = Math.min(p.top + p.height, Y + H, CARD_HEIGHT);
  if (!(x1 > x0 && y1 > y0)) return null;
  const clampTo = (value, max) => Math.min(Math.max(value, 0), max);
  const sx = clampTo((x0 - p.left) / p.s, w);
  const sy = clampTo((y0 - p.top) / p.s, h);
  const sw = clampTo((x1 - p.left) / p.s, w) - sx;
  const sh = clampTo((y1 - p.top) / p.s, h) - sy;
  if (!(sw > 0 && sh > 0)) return null;
  return { sx, sy, sw, sh, dx: x0, dy: y0, dw: x1 - x0, dh: y1 - y0 };
}

/**
 * The selection in original pixels, [x, y, width, height]: the destination mapped back into the
 * source. It can reach beyond the source (transparent space). Derived only, never stored.
 */
export function cropOf(dest, w, h, layer, anchor) {
  const p = placeLayer(dest, w, h, layer, anchor);
  const [X, Y, W, H] = dest;
  return [(X - p.left) / p.s, (Y - p.top) / p.s, W / p.s, H / p.s];
}

/**
 * The pan range the controls offer: at least +-max(1, scaled width / W) and +-max(1, scaled height
 * / H), widened to keep the current value reachable (never clamped back).
 */
export function panLimits(dest, w, h, layer) {
  const s = layer.zoom * coverScale(dest, w, h);
  const reachX = Math.min(OFFSET_MAX, Math.max(1, (s * w) / dest[2]));
  const reachY = Math.min(OFFSET_MAX, Math.max(1, (s * h) / dest[3]));
  return {
    dx: [Math.min(-reachX, layer.dx), Math.max(reachX, layer.dx)],
    dy: [Math.min(-reachY, layer.dy), Math.max(reachY, layer.dy)],
  };
}

/** Dragging the picture on the card by (deltaX, deltaY) card pixels; null past a C07 limit */
export function panByCard(layer, dest, deltaX, deltaY) {
  return adjustLayer(layer, { dx: layer.dx + deltaX / dest[2], dy: layer.dy + deltaY / dest[3] });
}

/**
 * Moving the selection over the source by (deltaU, deltaV) source pixels: the picture moves the
 * other way. Null past a C07 limit.
 */
export function panBySelector(layer, dest, w, h, deltaU, deltaV) {
  const s = layer.zoom * coverScale(dest, w, h);
  return adjustLayer(layer, { dx: layer.dx - (s * deltaU) / dest[2], dy: layer.dy - (s * deltaV) / dest[3] });
}

/**
 * The layer at a new zoom with the source point under the card point [px, py] kept where it is
 * (a corner resize passes the opposite corner, the zoom slider the destination's centre). Null
 * past a C07 limit.
 */
export function zoomAbout(layer, dest, w, h, anchor, zoom, [px, py]) {
  if (!isZoom(zoom)) return null;
  const [X, Y, W, H] = dest;
  const p = placeLayer(dest, w, h, layer, anchor);
  const u = (px - p.left) / p.s;
  const v = (py - p.top) / p.s;
  const s = zoom * coverScale(dest, w, h);
  const left = px - s * u;
  const top = py - s * v;
  return adjustLayer(layer, {
    zoom,
    dx: (left - X - (W - s * w) / 2) / W,
    dy: (top - Y - anchor * (H - s * h)) / H,
  });
}

// ---------------------------------------------------------------------------------------------
// Canvas draw (js/renderer.js calls this; the Python twin is server/art_placement.py draw_layer)

/**
 * A C07 picture a card needs (role 'foreground' or 'background') that cannot be drawn: the card
 * is then not drawn at all, never with a blank or substitute picture (C07, C04: missing required
 * bytes block every policy).
 */
export class ArtworkUnavailableError extends Error {
  constructor(role) {
    super(`Artwork ${role} could not be drawn`);
    this.name = 'ArtworkUnavailableError';
    this.role = role;
  }
}

/**
 * Draws one layer of an upright image into ctx: only the visible window, clipped to the
 * destination, at the layer's opacity (times the context's own). Draws nothing at opacity 0 or
 * when nothing is visible. size = { w, h } of the upright source when the image object does not
 * carry it.
 */
export function drawLayer(ctx, image, dest, layer, anchor, size = null) {
  const w = size ? size.w : image.naturalWidth || image.width;
  const h = size ? size.h : image.naturalHeight || image.height;
  if (!(w > 0 && h > 0) || layer.opacity === 0) return;
  const part = visiblePart(dest, w, h, layer, anchor);
  if (!part) return;
  ctx.save();
  ctx.beginPath();
  ctx.rect(dest[0], dest[1], dest[2], dest[3]);
  ctx.clip();
  ctx.globalAlpha *= layer.opacity;
  ctx.drawImage(image, part.sx, part.sy, part.sw, part.sh, part.dx, part.dy, part.dw, part.dh);
  ctx.restore();
}

// ---------------------------------------------------------------------------------------------
// The project record (C03 slot `images`, P13 binds it)

/**
 * The C07 record of a committed deck: one byTile row per tile and one byEdit row per edit group,
 * in the deck's owner order. baseOf(tileId) gives the tile's captured base (null only for an
 * intentionally blank source); groupOf(editGroupId) the group's values (undefined for a group never
 * edited: explicit defaults). Throws when a tile's base has not been captured yet, so a project is
 * never written without its originals.
 */
export function imagesRecordOf({ baseOf, groupOf }, { tileOrder, groupOrder }) {
  const byTile = tileOrder.map((tileId) => {
    const base = baseOf(tileId);
    if (base === undefined) {
      const error = new Error(`Artwork of tile ${tileId} is not captured`);
      error.code = 'missing-base';
      error.details = { tileId };
      throw error;
    }
    return { tileId, base: copyImageBase(base) };
  });
  const byEdit = groupOrder.map((editGroupId) => {
    const group = groupOf(editGroupId);
    return { editGroupId, ...cloneGroupImages(group ?? defaultGroupImages()) };
  });
  return { byTile, byEdit };
}

/**
 * C07 value checks. P13 passes the checked envelope and settings capability for full records.
 * Group-only editor calls keep the same byEdit validation and need no archive context.
 * P13 owns the wire tuple, selected owner joins and complete attachment closure.
 */
export function validateImagesRecord(data, { projectVersion, settingsRevision } = {}) {
  const problems = [];
  const bad = (path, editGroupId, reason = 'value') => problems.push({ path, reason, editGroupId });
  if (!isRecord(data) || !Array.isArray(data.byEdit)) return [{ path: 'data.byEdit', reason: 'shape' }];
  if (projectVersion !== undefined || settingsRevision !== undefined) {
    try {
      checkedSettingsCapability(projectVersion, settingsRevision);
    } catch (error) {
      return [{ path: 'data', reason: error.details.reason }];
    }
    if (!Array.isArray(data.byTile)) return [{ path: 'data.byTile', reason: 'shape' }];
    data.byTile.forEach((row, i) => {
      if (!validImageBase(row?.base, projectVersion === 4)) bad(`data.byTile[${i}].base`, undefined, 'base');
    });
  }
  data.byEdit.forEach((row, i) => {
    const path = `data.byEdit[${i}]`;
    const editGroupId = isRecord(row) && typeof row.editGroupId === 'string' ? row.editGroupId : undefined;
    if (!isRecord(row) || !hasOptionalTextOutlines(row, ROW_KEYS)) {
      bad(path, editGroupId, 'shape');
      return;
    }
    for (const layer of LAYERS) {
      if (row[layer] !== null && !isImageSource(row[layer])) bad(`${path}.${layer}`, editGroupId);
    }
    if (Object.hasOwn(row, 'textOutlines') && !validTextOutlines(row.textOutlines)) {
      bad(`${path}.textOutlines`, editGroupId);
    }
    if (!MODES.includes(row.mode)) bad(`${path}.mode`, editGroupId);
    for (const mode of MODES) {
      const values = row[mode];
      if (!hasModeKeys(values) || Object.hasOwn(values, 'textOutlines')) {
        bad(`${path}.${mode}`, editGroupId, 'shape');
        continue;
      }
      for (const layer of LAYERS) {
        if (!isLayerValues(values[layer])) bad(`${path}.${mode}.${layer}`, editGroupId);
      }
      if (!isOpacity(values.frameOpacity)) bad(`${path}.${mode}.frameOpacity`, editGroupId);
      if (Object.hasOwn(values, 'frameRegionOpacity') && !isFrameRegionOpacity(values.frameRegionOpacity)) {
        bad(`${path}.${mode}.frameRegionOpacity`, editGroupId);
      }
      if (Object.hasOwn(values, 'backgroundColor') && !isBackgroundColor(values.backgroundColor)) {
        bad(`${path}.${mode}.backgroundColor`, editGroupId);
      }
      if (Object.hasOwn(values, 'backgroundFrame') && !isBackgroundFrame(values.backgroundFrame)) {
        bad(`${path}.${mode}.backgroundFrame`, editGroupId);
      }
      if (Object.hasOwn(values, 'backgroundFrameLinked') && typeof values.backgroundFrameLinked !== 'boolean') {
        bad(`${path}.${mode}.backgroundFrameLinked`, editGroupId);
      }
      if (Object.hasOwn(values, 'layerLinks') && !isLayerLinks(values.layerLinks)) {
        bad(`${path}.${mode}.layerLinks`, editGroupId);
      }
      if (Object.hasOwn(values, 'effectTextOutline') &&
          (mode !== 'overframe' || typeof values.effectTextOutline !== 'boolean')) {
        bad(`${path}.${mode}.effectTextOutline`, editGroupId);
      }
      if (Object.hasOwn(values, 'extendedInitialized') && values.extendedInitialized !== true) {
        bad(`${path}.${mode}.extendedInitialized`, editGroupId);
      }
      if (Object.hasOwn(values, 'backgroundBorderLinked') && typeof values.backgroundBorderLinked !== 'boolean') {
        bad(`${path}.${mode}.backgroundBorderLinked`, editGroupId);
      }
    }
  });
  return problems;
}

/**
 * References of already checked C07 records, in record order and with the owner of
 * each use. Keep hidden bases and both group layers even when no pixel is drawn.
 * P13 still establishes the complete record/owner graph and staged-member closure.
 */
export function checkedImageReferences(data, { allowConverted = false } = {}) {
  if (!hasExactly(data, ['byTile', 'byEdit']) || !Array.isArray(data.byTile) ||
      !Array.isArray(data.byEdit)) {
    throw new ArtStateError('invalid', { path: 'data', reason: 'shape' });
  }
  const problems = validateImagesRecord(data);
  if (problems.length) throw new ArtStateError('invalid', { problems });

  const refs = [];
  const tileIds = new Set();
  for (const [i, row] of data.byTile.entries()) {
    const path = `data.byTile[${i}]`;
    if (!hasExactly(row, ['tileId', 'base']) || typeof row.tileId !== 'string' ||
        row.tileId === '' || tileIds.has(row.tileId)) {
      throw new ArtStateError('invalid', { path, tileId: row?.tileId, reason: 'owner-rows' });
    }
    tileIds.add(row.tileId);
    const base = row.base;
    if (base === null) continue;
    if (!validImageBase(base, allowConverted)) {
      throw new ArtStateError('invalid', { path: `${path}.base`, tileId: row.tileId, reason: 'base' });
    }
    refs.push(Object.freeze({
      attachmentId: base.attachmentId, tileId: row.tileId, path: `${path}.base.attachmentId`,
    }));
  }
  const groupIds = new Set();
  for (const [i, row] of data.byEdit.entries()) {
    const path = `data.byEdit[${i}]`;
    if (typeof row.editGroupId !== 'string' || row.editGroupId === '' || groupIds.has(row.editGroupId)) {
      throw new ArtStateError('invalid', { path, editGroupId: row.editGroupId, reason: 'owner-rows' });
    }
    groupIds.add(row.editGroupId);
    for (const layer of LAYERS) {
      if (row[layer] === null) continue;
      refs.push(Object.freeze({
        attachmentId: row[layer].attachmentId, editGroupId: row.editGroupId, layer,
        path: `${path}.${layer}.attachmentId`,
      }));
    }
  }
  return Object.freeze(refs);
}

const frozenSource = (source) => source === null ? null : Object.freeze(copySource(source));
function frozenMode(values) {
  const copy = copyMode(values);
  Object.freeze(copy.foreground);
  Object.freeze(copy.background);
  if (copy.frameRegionOpacity) Object.freeze(copy.frameRegionOpacity);
  if (copy.backgroundFrame) Object.freeze(copy.backgroundFrame);
  if (copy.layerLinks) Object.freeze(copy.layerLinks);
  if (copy.textOutlines) Object.freeze(copy.textOutlines);
  return Object.freeze(copy);
}

function frozenImagesRecord(data) {
  return Object.freeze({
    byTile: Object.freeze(data.byTile.map(({ tileId, base }) => Object.freeze({
      tileId, base: base === null ? null : Object.freeze(copyImageBase(base)),
    }))),
    byEdit: Object.freeze(data.byEdit.map((row) => Object.freeze({
      editGroupId: row.editGroupId,
      foreground: frozenSource(row.foreground),
      background: frozenSource(row.background),
      mode: row.mode,
      normal: frozenMode(row.normal),
      overframe: frozenMode(row.overframe),
      ...(row.textOutlines === undefined ? {} : { textOutlines: Object.freeze({ ...row.textOutlines }) }),
    }))),
  });
}

function requireConvertedOwner(tile, base) {
  if (isConvertedCatalogBase(base) && (tile.kind !== 'catalog' ||
      !catalogId(tile.canonicalId) || tile.artworkId !== base.artworkId)) {
    throw new ArtStateError('invalid', { tileId: tile.tileId, reason: 'converted-base-owner' });
  }
}

/** Egress to the unchanged C04/browser/native drawing-reference shape. */
export function drawingImageBase(base) {
  return base === null ? null : { artworkId: base.artworkId, attachmentId: base.attachmentId };
}

function artTilePlan(tile, row, groupImages) {
  const base = row.base === null ? null : Object.freeze(drawingImageBase(row.base));
  return Object.freeze({
    tileId: row.tileId,
    editGroupId: tile.editGroupId,
    base,
    foreground: groupImages.foreground === null ? base : frozenSource(groupImages.foreground),
    background: frozenSource(groupImages.background),
    mode: groupImages.mode,
    identity: isIdentity(groupImages),
    values: frozenMode(activeModeValues(groupImages)),
  });
}

/** Effective C07 paint layers in painting order. An inherited base is the
 * foreground. Selected layers participate through clipping and opacity. */
export function pdfFrontArtLayers(tile) {
  return [tile.background, tile.foreground].filter((ref) => ref !== null);
}

/** Distinct PDF originals in first-use order. A back-only original has no tile owner. */
export function pdfPictureOwners(plan, backAttachmentId = null) {
  const owners = new Map();
  for (const tile of plan.tiles) {
    for (const { attachmentId } of pdfFrontArtLayers(tile)) {
      if (!owners.has(attachmentId)) owners.set(attachmentId, tile);
    }
  }
  if (backAttachmentId !== null && !owners.has(backAttachmentId)) owners.set(backAttachmentId, null);
  return owners;
}

export function hasUploadedForeground(group) {
  return group?.foreground?.origin === 'upload' && typeof group.foreground.attachmentId === 'string' &&
    /^sha256:[0-9a-f]{64}$/.test(group.foreground.attachmentId);
}

export function checkedUploadWithoutBase(row, projectVersion) {
  return projectVersion === 4 && row?.imageRow?.base === null && hasUploadedForeground(row.group?.imageRow);
}

/** C07 projection of the actual committed C01 document and its captured images.
 * Use the first physical copy's order, with a separate base for each linked tile
 * and one set of image edits for each occupied (including split) group.
 * Source acceptance and original-byte custody precede this logical projection.
 */
export function liveArtPlan(doc, data) {
  validateDeck(doc);
  const references = checkedImageReferences(data, { allowConverted: true });
  const owners = tilesOf(doc);
  const tileOrder = owners.map((tile) => tile.tileId);
  const groupOrder = [...new Set(owners.map((tile) => tile.editGroupId))];
  if (tileOrder.length !== data.byTile.length || groupOrder.length !== data.byEdit.length) {
    throw new ArtStateError('invalid', { reason: 'owner-rows' });
  }
  const groups = new Map();
  for (const [i, group] of data.byEdit.entries()) {
    if (group.editGroupId !== groupOrder[i]) {
      throw new ArtStateError('invalid', { editGroupId: group.editGroupId, reason: 'owner-association' });
    }
    groups.set(group.editGroupId, group);
  }
  const tiles = owners.map((tile, i) => {
    const row = data.byTile[i];
    const group = groups.get(tile.editGroupId);
    const uploaded = row.base === null && hasUploadedForeground(group);
    if (row.tileId !== tile.tileId || (!uploaded && tile.artworkId !== (row.base === null ? null : row.base.artworkId))) {
      throw new ArtStateError('invalid', { tileId: tile.tileId, reason: 'owner-association' });
    }
    requireConvertedOwner(tile, row.base);
    return artTilePlan(tile, row, group);
  });
  return Object.freeze({
    data: frozenImagesRecord(data),
    tileOrder: Object.freeze(tileOrder),
    groupOrder: Object.freeze(groupOrder),
    references,
    copies: Object.freeze([...doc.copies]),
    tiles: Object.freeze(tiles),
  });
}

/**
 * Pure C07 logical projection of P02's actual joined checked rows, usable during
 * P13's checked resource plan. No staged bytes, URLs or leases. The settings
 * capability and envelope are separate. Only v4 carries converted bases.
 * The source owner establishes generated-vs-intentionally blank local bases.
 * All rows in this interface come from the same immutable checked projection.
 */
export function checkedArtPlan(rows) {
  const settingsRevision = checkedSettingsCapability(rows?.projectVersion, rows?.settingsRevision);
  const data = rows?.records?.images;
  const allowConverted = rows.projectVersion === 4;
  const references = checkedImageReferences(data, { allowConverted });
  const unresolvedSettings = settingsRevision === 3;
  const settings = rows.records.settings?.byTile;
  if (!Array.isArray(rows.tileOrder) || !Array.isArray(rows.groupOrder) ||
      !Array.isArray(rows.tiles) || !Array.isArray(rows.groups) ||
      !Array.isArray(rows.copies) || rows.copies !== rows.records.deck?.copies ||
      rows.tileOrder.length !== data.byTile.length || rows.tiles.length !== data.byTile.length ||
      rows.groupOrder.length !== data.byEdit.length || rows.groups.length !== data.byEdit.length ||
      (unresolvedSettings && (!Array.isArray(settings) || settings.length !== data.byTile.length ||
        rows.language !== rows.records.settings.lang ||
        !Array.isArray(rows.records.deck.editGroups) || rows.records.deck.editGroups.length !== data.byEdit.length ||
        !Array.isArray(rows.records.text?.byEdit) || rows.records.text.byEdit.length !== data.byEdit.length))) {
    throw new ArtStateError('invalid', { path: 'data', reason: 'owner-rows' });
  }
  const groups = new Map();
  for (const [i, row] of data.byEdit.entries()) {
    const group = rows.groups[i];
    if (rows.groupOrder[i] !== row.editGroupId || group?.editGroupId !== row.editGroupId ||
        group.imageRow !== row || (unresolvedSettings &&
          (group.deckRow !== rows.records.deck.editGroups[i] || group.textRow !== rows.records.text.byEdit[i]))) {
      throw new ArtStateError('invalid', {
        path: `data.byEdit[${i}]`, editGroupId: row.editGroupId, reason: 'owner-association',
      });
    }
    groups.set(row.editGroupId, group);
  }

  let coveredBase = false;
  const tiles = data.byTile.map((row, i) => {
    const tile = rows.tiles[i];
    const group = groups.get(tile?.editGroupId);
    const uploaded = checkedUploadWithoutBase(tile, rows.projectVersion);
    if (uploaded) coveredBase = true;
    if (rows.tileOrder[i] !== row.tileId || tile?.tileId !== row.tileId ||
        tile.imageRow !== row || tile.group !== group || !group ||
        (!uploaded && tile.artworkId !== (row.base === null ? null : row.base.artworkId))) {
      throw new ArtStateError('invalid', {
        path: `data.byTile[${i}]`, tileId: row.tileId, reason: 'owner-association',
      });
    }
    requireConvertedOwner(tile, row.base);
    if (unresolvedSettings) {
      const setting = settings[i];
      const fact = setting?.unresolvedCatalogSource;
      const unresolved = tile.kind === 'catalog' && tile.canonicalId === null && tile.artworkId !== null;
      if (tile.settingsRow !== setting || setting?.tileId !== tile.tileId || !Object.isFrozen(setting) ||
          !hasExactly(setting, ['tileId', 'setNumber', 'sourcePrintedOriginal', 'unresolvedCatalogSource']) ||
          (!unresolved && fact !== null)) {
        throw new ArtStateError('invalid', { tileId: tile.tileId, reason: 'unresolved-source-owner' });
      }
      if (unresolved && (!row.base || tile.artLinkId !== null || tile.sourceId !== null || group.deckRow?.sharingKey !== null ||
          group.textRow?.history !== null || !isRecord(group.textRow.current) || !Object.isFrozen(group.textRow.current) ||
          !isRecord(group.textRow.literal?.base) || !Object.isFrozen(group.textRow.literal.base) ||
          setting.sourcePrintedOriginal !== null || !Number.isSafeInteger(setting.setNumber) || setting.setNumber <= 0 ||
          !hasExactly(fact, ['serviceCardId', 'textSourceCardId', 'printedOriginal']) || !Object.isFrozen(fact) ||
          typeof fact.serviceCardId !== 'string' || !/^[1-9][0-9]*$/.test(fact.serviceCardId) ||
          typeof fact.textSourceCardId !== 'string' || !/^[1-9][0-9]*$/.test(fact.textSourceCardId) ||
          !hasExactly(fact.printedOriginal, ['state', 'digits']) || !Object.isFrozen(fact.printedOriginal) ||
          fact.printedOriginal.state !== 'digits' || fact.printedOriginal.digits !== tile.artworkId.padStart(8, '0'))) {
        throw new ArtStateError('invalid', { tileId: tile.tileId, reason: 'unresolved-source-owner' });
      }
    }
    return artTilePlan(tile, row, group.imageRow);
  });

  if (allowConverted && !coveredBase && !data.byTile.some(({ base }) => isConvertedCatalogBase(base))) {
    throw new ArtStateError('invalid', { path: 'data.byTile', reason: 'converted-base-required' });
  }
  return Object.freeze({
    data,
    settingsRevision,
    tileOrder: Object.freeze([...rows.tileOrder]),
    groupOrder: Object.freeze([...rows.groupOrder]),
    references,
    copies: Object.freeze([...rows.copies]),
    tiles: Object.freeze(tiles),
  });
}
