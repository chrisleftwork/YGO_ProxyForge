/**
 * Artwork placement (C07 v1 revision 2): the editable image values of a deck and the arithmetic
 * both engines and the editor share.
 *
 * Each tile keeps its own base (the selected catalog artwork, a generated blank or nothing), and
 * each edit group keeps an optional foreground that replaces those bases, an optional background
 * under it, a mode (normal art window or overframe) and, per mode, a {zoom, dx, dy, opacity} for
 * both layers plus the frame opacity. Images are named by the SHA-256 of their original bytes; the
 * bytes themselves live elsewhere (js/art_sources.js, js/project/attachments.js).
 *
 * Coordinates are C05 logical card pixels (813 x 1185, origin top left). A destination is
 * [X, Y, W, H]; a source is its upright decoded size w x h in pixels. Zoom multiplies cover:
 * zoom 1 fills the destination like the legacy cover draw. Offsets are fractions of the
 * destination's width and height, positive right and down.
 *
 * Pure: no DOM, no requests, no storage. Values given to these functions are never modified.
 */

export const C07_VERSION = 1;

/** Where a foreground or background came from. Catalog and generated bases have no origin. */
export const ORIGINS = Object.freeze(['upload', 'deviantart-page', 'deviantart-direct', 'imgur-page', 'imgur-direct']);
export const MODES = Object.freeze(['normal', 'overframe']);
export const LAYERS = Object.freeze(['foreground', 'background']);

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
const GROUP_KEYS = ['foreground', 'background', 'mode', 'normal', 'overframe'];
const SOURCE_KEYS = ['origin', 'attachmentId'];
const ROW_KEYS = ['editGroupId', ...GROUP_KEYS];

// ---------------------------------------------------------------------------------------------
// Values

const isRecord = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const hasExactly = (value, keys) =>
  isRecord(value) && Object.keys(value).length === keys.length && keys.every((key) => Object.hasOwn(value, key));
const finite = (n) => typeof n === 'number' && Number.isFinite(n);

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
});

/** An independent copy of a group's values (a split copy, a draft, a frozen job) */
export function cloneGroupImages(group) {
  return {
    foreground: copySource(group.foreground),
    background: copySource(group.background),
    mode: group.mode,
    normal: copyMode(group.normal),
    overframe: copyMode(group.overframe),
  };
}

/** Whether two groups hold the same values */
export function sameGroupImages(a, b) {
  const sameSource = (x, y) => (x === null || y === null ? x === y : x.origin === y.origin && x.attachmentId === y.attachmentId);
  const sameLayer = (x, y) => LAYER_KEYS.every((key) => Object.is(x[key], y[key]));
  const sameMode = (x, y) =>
    sameLayer(x.foreground, y.foreground) && sameLayer(x.background, y.background) && Object.is(x.frameOpacity, y.frameOpacity);
  return (
    sameSource(a.foreground, b.foreground) &&
    sameSource(a.background, b.background) &&
    a.mode === b.mode &&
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
    normal.frameOpacity === 1 &&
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
    return { tileId, base: base === null ? null : { artworkId: base.artworkId, attachmentId: base.attachmentId } };
  });
  const byEdit = groupOrder.map((editGroupId) => {
    const group = groupOf(editGroupId);
    return { editGroupId, ...cloneGroupImages(group ?? defaultGroupImages()) };
  });
  return { byTile, byEdit };
}

/**
 * The value check of an images record (js/project/bindings.js runs the structure, the joins, the
 * attachment IDs and the base identities): every byEdit row exactly as C07 defines it. Returns the
 * problems, [] when valid.
 */
export function validateImagesRecord(data) {
  const problems = [];
  const bad = (path, editGroupId, reason = 'value') => problems.push({ path, reason, editGroupId });
  if (!isRecord(data) || !Array.isArray(data.byEdit)) return [{ path: 'data.byEdit', reason: 'shape' }];
  data.byEdit.forEach((row, i) => {
    const path = `data.byEdit[${i}]`;
    const editGroupId = isRecord(row) && typeof row.editGroupId === 'string' ? row.editGroupId : undefined;
    if (!hasExactly(row, ROW_KEYS)) {
      bad(path, editGroupId, 'shape');
      return;
    }
    for (const layer of LAYERS) {
      if (row[layer] !== null && !isImageSource(row[layer])) bad(`${path}.${layer}`, editGroupId);
    }
    if (!MODES.includes(row.mode)) bad(`${path}.mode`, editGroupId);
    for (const mode of MODES) {
      const values = row[mode];
      if (!hasExactly(values, MODE_KEYS)) {
        bad(`${path}.${mode}`, editGroupId, 'shape');
        continue;
      }
      for (const layer of LAYERS) {
        if (!isLayerValues(values[layer])) bad(`${path}.${mode}.${layer}`, editGroupId);
      }
      if (!isOpacity(values.frameOpacity)) bad(`${path}.${mode}.frameOpacity`, editGroupId);
    }
  });
  return problems;
}
