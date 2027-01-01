/**
 * The originals of a portable project (C03 v1 attachments, C07 image metadata): the exact bytes of
 * each image, named by their SHA-256, with their sniffed type and upright decoded size.
 *
 * Refusals are ProjectError('attachment', { reason, attachmentId? }) with reason 'unsupported',
 * 'animated', 'orientation', 'decode', 'dimensions', 'digest', 'mime', 'size', 'shape',
 * 'duplicate', 'member-missing', 'member-extra' or 'insecure', ProjectError('limit', …) or
 * ProjectError('cancelled').
 *
 * Nothing here reads a URL, scales an image or changes a byte.
 */

import { LIMITS, ProjectError, checkLimit } from './archive.js';

/** The image types a project keeps: still PNG, JPEG and WebP. */
export const IMAGE_MIMES = Object.freeze(['image/png', 'image/jpeg', 'image/webp']);

export const ATTACHMENT_ID = /^sha256:[0-9a-f]{64}$/;

const refuse = (reason, details = {}) => new ProjectError('attachment', { reason, ...details });
const hexOf = (id) => id.slice('sha256:'.length);

/** 'sha256:' and the 64 hex digits of the bytes. Needs a secure context (https or localhost). */
export async function attachmentIdOf(bytes) {
  const subtle = globalThis.crypto?.subtle;
  if (!subtle) throw refuse('insecure');
  const digest = new Uint8Array(await subtle.digest('SHA-256', bytes));
  return `sha256:${Array.from(digest, (b) => b.toString(16).padStart(2, '0')).join('')}`;
}

// ---------------------------------------------------------------------------------------------
// Sniffing and headers (before any decode)

const ascii = (bytes, at, length) => String.fromCharCode(...bytes.subarray(at, at + length));
const viewOf = (bytes) => new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);

/** The image type the bytes themselves show, or null when it is not one of IMAGE_MIMES. */
export function sniffMime(bytes) {
  if (bytes.length >= 8 && bytes[0] === 0x89 && ascii(bytes, 1, 7) === 'PNG\r\n\x1a\n') return 'image/png';
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return 'image/jpeg';
  if (bytes.length >= 12 && ascii(bytes, 0, 4) === 'RIFF' && ascii(bytes, 8, 4) === 'WEBP') return 'image/webp';
  return null;
}

/** The Orientation (1…8) of a TIFF block as EXIF holds it, or 1. */
function tiffOrientation(tiff) {
  if (tiff.length < 8) return 1;
  const little = ascii(tiff, 0, 2) === 'II';
  if (!little && ascii(tiff, 0, 2) !== 'MM') return 1;
  const view = viewOf(tiff);
  const ifd = view.getUint32(4, little);
  if (ifd + 2 > tiff.length) return 1;
  const count = view.getUint16(ifd, little);
  for (let i = 0, at = ifd + 2; i < count && at + 12 <= tiff.length; i++, at += 12) {
    if (view.getUint16(at, little) !== 0x0112) continue;
    const value = view.getUint16(at + 8, little);
    return value >= 1 && value <= 8 ? value : 1;
  }
  return 1;
}

// A header: stored width and height, the orientation Chrome applies, whether it is animated, and
// whether it is `disputed`: an EXIF orientation that Chrome leaves alone and other decoders apply,
// or (JPEG) Exif segments that give different orientations.

function pngHeader(bytes) {
  const view = viewOf(bytes);
  if (bytes.length < 33 || ascii(bytes, 12, 4) !== 'IHDR') return null;
  const found = { width: view.getUint32(16), height: view.getUint32(20), orientation: 1, animated: false };
  let data = false; // past the first IDAT: Chrome reads neither an animation nor an orientation there
  for (let at = 8; at + 8 <= bytes.length; ) {
    const length = view.getUint32(at);
    const type = ascii(bytes, at + 4, 4);
    if (type === 'IDAT') data = true;
    if (type === 'acTL' && !data) found.animated = true;
    if (type === 'eXIf') {
      const orientation = tiffOrientation(bytes.subarray(at + 8, at + 8 + length));
      if (!data) found.orientation = orientation;
      else if (orientation !== 1) found.disputed = true;
    }
    at += 12 + length;
  }
  return found;
}

// Post-SOF TIFF only: preserve the established missing-orientation default (1),
// but refuse malformed or multiply specified values instead of guessing.
function lateExifOrientation(tiff) {
  if (tiff.length < 8) return null;
  const little = ascii(tiff, 0, 2) === 'II';
  if (!little && ascii(tiff, 0, 2) !== 'MM') return null;
  const view = viewOf(tiff);
  if (view.getUint16(2, little) !== 42) return null;
  const ifd = view.getUint32(4, little);
  if (ifd < 8 || ifd + 2 > tiff.length) return null;
  const count = view.getUint16(ifd, little);
  if (ifd + 2 + count * 12 + 4 > tiff.length) return null;
  let orientation = 1;
  let seen = false;
  for (let i = 0, at = ifd + 2; i < count; i++, at += 12) {
    if (view.getUint16(at, little) !== 0x0112) continue;
    if (seen || view.getUint16(at + 2, little) !== 3 || view.getUint32(at + 4, little) !== 1) return null;
    const value = view.getUint16(at + 8, little);
    if (value < 1 || value > 8) return null;
    seen = true;
    orientation = value;
  }
  return orientation;
}

function jpegHeader(bytes) {
  const view = viewOf(bytes);
  let orientation = 1;
  let disputed = false;
  let exifSegments = 0;
  let frame = null;
  const finish = () => frame && { ...frame, orientation, animated: false, disputed };
  let at = 2;
  while (at + 1 < bytes.length) {
    if (bytes[at] !== 0xff) return finish();
    const marker = bytes[at + 1];
    if (marker === 0xff) {
      at += 1; // fill byte
      continue;
    }
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd8)) {
      at += 2; // no length
      continue;
    }
    // Retain the first frame and its header-only preflight behavior.
    if (!frame && marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
      if (at + 9 > bytes.length) return null;
      frame = { width: view.getUint16(at + 7), height: view.getUint16(at + 5) };
    }
    // Stop before entropy bytes and before any secondary MPO image.
    if (marker === 0xd9 || marker === 0xda || at + 4 > bytes.length) return finish();
    const length = view.getUint16(at + 2);
    const exif = marker === 0xe1 && length >= 8 && ascii(bytes, at + 4, 6) === 'Exif\0\0';
    if (length < 2 || at + 2 + length > bytes.length) {
      if (frame && exif) disputed = true; // identifiable but truncated Exif
      return finish(); // a later whole-image decode still has to succeed
    }
    if (exif) {
      const tiff = bytes.subarray(at + 10, at + 2 + length);
      if (frame) {
        const found = lateExifOrientation(tiff);
        if (found === null || found !== orientation) disputed = true;
      } else {
        const found = tiffOrientation(tiff);
        if (exifSegments++ > 0 && found !== orientation) disputed = true;
        orientation = found;
      }
    }
    at += 2 + length;
  }
  return finish();
}

/** The orientation in an extended WebP's EXIF chunk, or 1. */
function webpOrientation(bytes, view) {
  for (let at = 12; at + 8 <= bytes.length; ) {
    const length = view.getUint32(at + 4, true);
    if (ascii(bytes, at, 4) === 'EXIF') {
      const chunk = bytes.subarray(at + 8, at + 8 + length);
      return tiffOrientation(ascii(chunk, 0, Math.min(6, chunk.length)) === 'Exif\0\0' ? chunk.subarray(6) : chunk);
    }
    at += 8 + length + (length % 2); // chunks are padded to an even size
  }
  return 1;
}

function webpHeader(bytes) {
  if (bytes.length < 25) return null; // a tiny lossless image ends early
  const view = viewOf(bytes);
  const chunk = ascii(bytes, 12, 4);
  const u24 = (at) => bytes[at] | (bytes[at + 1] << 8) | (bytes[at + 2] << 16);
  const still = (width, height) => ({ width, height, orientation: 1, animated: false });
  if (chunk === 'VP8X' && bytes.length >= 30) {
    const disputed = Boolean(bytes[20] & 0x08) && webpOrientation(bytes, view) !== 1;
    return { ...still(u24(24) + 1, u24(27) + 1), disputed, animated: Boolean(bytes[20] & 0x02) };
  }
  if (chunk === 'VP8 ' && bytes.length >= 30 && bytes[23] === 0x9d && bytes[24] === 0x01 && bytes[25] === 0x2a) {
    return still(view.getUint16(26, true) & 0x3fff, view.getUint16(28, true) & 0x3fff);
  }
  if (chunk === 'VP8L' && bytes[20] === 0x2f) {
    const bits = view.getUint32(21, true);
    return still((bits & 0x3fff) + 1, ((bits >>> 14) & 0x3fff) + 1);
  }
  return null;
}

/**
 * Reads an image's header without decoding it: { mime, widthPx, heightPx, orientation }, the sizes
 * upright (EXIF orientation applied once). Refuses other types, animations, too many bytes and too
 * many pixels, an image (WebP, or PNG with a late eXIf) whose EXIF turns it in some decoders but not
 * in Chrome, and a JPEG whose Exif segments disagree about the orientation.
 */
export function probeImage(bytes, limits = LIMITS) {
  checkLimit('sourceBytes', bytes.length, {}, limits);
  const mime = sniffMime(bytes);
  if (!mime) throw refuse('unsupported');
  const header = { 'image/png': pngHeader, 'image/jpeg': jpegHeader, 'image/webp': webpHeader }[mime](bytes);
  if (!header) throw refuse('decode');
  if (header.animated) throw refuse('animated');
  const { width, height, orientation } = header;
  if (header.disputed) throw refuse('orientation');
  if (!(width > 0 && height > 0)) throw refuse('dimensions');
  checkLimit('sourcePixels', width * height, {}, limits); // the same in either orientation
  const turned = orientation >= 5;
  return { mime, widthPx: turned ? height : width, heightPx: turned ? width : height, orientation };
}

// ---------------------------------------------------------------------------------------------
// Decode

/**
 * Decodes a whole image, upright: { widthPx, heightPx, release() }. createImageBitmap refuses a
 * cut-off or damaged stream that an <img> still accepts.
 */
export async function defaultDecode(bytes, mime) {
  const bitmap = await globalThis.createImageBitmap(new Blob([bytes], { type: mime }), {
    imageOrientation: 'from-image',
  });
  return { widthPx: bitmap.width, heightPx: bitmap.height, release: () => bitmap.close() };
}

/** Decodes the image once and compares its size with its header's, keeping nothing. */
async function assertDecodes(bytes, probe, decode) {
  let image;
  try {
    image = await decode(bytes, probe.mime);
  } catch {
    throw refuse('decode');
  }
  try {
    if (image.widthPx !== probe.widthPx || image.heightPx !== probe.heightPx) throw refuse('dimensions');
  } finally {
    image.release?.();
  }
}

const throwIfCancelled = (signal) => {
  if (signal?.aborted) throw new ProjectError('cancelled');
};

/** The error with the original it concerns. */
const concerning = (attachmentId, error) =>
  error instanceof ProjectError ? new ProjectError(error.code, { ...error.details, attachmentId }) : error;

/**
 * The manifest row { id, mime, byteLength, widthPx, heightPx } of one original (a Uint8Array of the
 * file as it was captured), after the same checks Open makes.
 */
export async function describe(bytes, { limits = LIMITS, decode = defaultDecode } = {}) {
  checkLimit('sourceBytes', bytes.length, {}, limits); // before hashing
  const id = await attachmentIdOf(bytes);
  try {
    const probe = probeImage(bytes, limits);
    await assertDecodes(bytes, probe, decode);
    return { id, mime: probe.mime, byteLength: bytes.length, widthPx: probe.widthPx, heightPx: probe.heightPx };
  } catch (error) {
    throw concerning(id, error);
  }
}

const ROW_KEYS = ['id', 'mime', 'byteLength', 'widthPx', 'heightPx'];
const positive = (n) => Number.isSafeInteger(n) && n > 0;
const isRow = (row) =>
  row !== null &&
  typeof row === 'object' &&
  Object.keys(row).length === ROW_KEYS.length &&
  ROW_KEYS.every((key) => Object.hasOwn(row, key)) &&
  typeof row.id === 'string' &&
  ATTACHMENT_ID.test(row.id) &&
  typeof row.mime === 'string' &&
  [row.byteLength, row.widthPx, row.heightPx].every(positive);

/** Everything the manifest rows and the member list alone can tell, before any image is read. */
function checkTable(rows, archive, limits, maskMembers) {
  checkLimit('imageMembers', rows.length + maskMembers.size, {}, limits);
  const members = new Set(archive.names.filter((name) => name.startsWith('images/')));
  const ids = new Set();
  function checkMember(id, byteLength) {
    if (ids.has(id)) throw refuse('duplicate', { attachmentId: id });
    ids.add(id);
    const where = { attachmentId: id, member: `images/${hexOf(id)}` };
    if (!members.delete(where.member)) throw refuse('member-missing', { attachmentId: id });
    if (archive.sizeOf(hexOf(id)) !== byteLength) throw refuse('size', where);
    checkLimit('sourceBytes', byteLength, where, limits);
    return where;
  }
  for (const row of rows) {
    if (!isRow(row)) throw refuse('shape', { attachmentId: row?.id });
    if (!IMAGE_MIMES.includes(row.mime)) throw refuse('unsupported', { attachmentId: row.id });
    const where = checkMember(row.id, row.byteLength);
    checkLimit('sourcePixels', row.widthPx * row.heightPx, where, limits);
  }
  // Deflated planes share the ZIP namespace but are never decoded as pictures.
  for (const [id, length] of maskMembers) {
    if (typeof id !== 'string' || !ATTACHMENT_ID.test(id) || !positive(length)) throw refuse('shape', { attachmentId: id });
    checkMember(id, length);
  }
  for (const name of members) throw refuse('member-extra', { attachmentId: `sha256:${name.slice('images/'.length)}` });
}

/** Retain verified encoded members, independent of the picked file. The shared
 * Studio codec checks each plane's samples and dimensions when it inflates it. */
export async function readMaskMembers(maskMembers, archive, { signal } = {}) {
  const masks = new Map();
  for (const [id, length] of maskMembers) {
    throwIfCancelled(signal);
    const bytes = await archive.readImage(hexOf(id));
    if (bytes.byteLength !== length) throw refuse('size', { attachmentId: id });
    if (await attachmentIdOf(bytes) !== id) throw refuse('digest', { attachmentId: id });
    masks.set(id, bytes);
  }
  throwIfCancelled(signal);
  return masks;
}

// A stage remains private until the controller binds its final checked candidate. Its
// retained buffers are never returned: every Map read produces an independent copy.
// A real Map is retained for existing consumers, but its native entries stay empty.
const stageStates = new WeakMap();
const stageKey = Object.freeze({});
const nativeMapSize = Object.getOwnPropertyDescriptor(Map.prototype, 'size').get;

function stageLive(stage) {
  const state = stageStates.get(stage);
  if (!state || state.discarded || state.signal.aborted || nativeMapSize.call(stage) !== 0) {
    throw new ProjectError('changed');
  }
  return state;
}

class StagedOriginals extends Map {
  constructor(key) {
    super();
    if (key !== stageKey) throw new TypeError('Private stage');
  }
  get size() { return stageLive(this).originals.size; }
  has(id) { return stageLive(this).originals.has(id); }
  get(id) {
    const original = stageLive(this).originals.get(id);
    return original && { ...original, bytes: original.bytes.slice() };
  }
  *keys() {
    const ids = [...stageLive(this).originals.keys()];
    for (const id of ids) { stageLive(this); yield id; }
  }
  *values() { for (const id of this.keys()) yield this.get(id); }
  *entries() { for (const id of this.keys()) yield [id, this.get(id)]; }
  [Symbol.iterator]() { return this.entries(); }
  forEach(callback, thisArg) {
    if (typeof callback !== 'function') throw new TypeError('Expected callback');
    for (const [id, original] of this) callback.call(thisArg, original, id, this);
  }
  set() { throw new TypeError('Read-only stage'); }
  delete() { throw new TypeError('Read-only stage'); }
  clear() { throw new TypeError('Read-only stage'); }
}
Object.freeze(StagedOriginals.prototype);

function sameStageRows(rows, originals) {
  if (!Array.isArray(rows) || rows.length !== originals.size) return false;
  let index = 0;
  for (const [id, original] of originals) {
    const row = rows[index++];
    if (!isRow(row) || row.id !== id || row.mime !== original.mime ||
        row.byteLength !== original.byteLength || row.widthPx !== original.widthPx ||
        row.heightPx !== original.heightPx) return false;
  }
  return true;
}

/** Check the actual decoder stage. The controller must additionally bind its final
 * checked candidate and enforce the real operation and host-currentness fences. */
export function isTrustedStage(staged, finalRows, operation, signal) {
  const state = stageStates.get(staged);
  if (!state || state.operation !== operation || state.signal !== signal) return false;
  try {
    stageLive(staged);
    if (!sameStageRows(finalRows, state.originals)) return false;
    return stageLive(staged) === state;
  } catch { return false; }
}

/** Revoke only this operation's private stage; already copied readers remain independent. */
export function discardStagedCustody(staged, operation, signal) {
  const state = stageStates.get(staged);
  if (!state || state.operation !== operation || state.signal !== signal || state.discarded) return false;
  state.discarded = true;
  state.originals.clear();
  return true;
}

/**
 * Checks every original of an opened archive (openArchive) against its manifest row, one at a time
 * in manifest order, after the whole table agrees with the member list. Resolves with
 * Map id → { bytes, mime, byteLength, widthPx, heightPx }. Any failure stages nothing.
 */
export async function stageAttachments(rows, archive, {
  limits = LIMITS, decode = defaultDecode, signal, operation, maskMembers = new Map(),
} = {}) {
  throwIfCancelled(signal);
  checkTable(rows, archive, limits, maskMembers);
  const trusted = decode === defaultDecode && operation !== null &&
    (typeof operation === 'object' || typeof operation === 'symbol') &&
    typeof signal?.aborted === 'boolean';
  // Snapshot row values before the first asynchronous read. The original manifest
  // may still be held by the caller, but cannot change what this stage checks.
  const checkedRows = rows.map(({ id, mime, byteLength, widthPx, heightPx }) =>
    ({ id, mime, byteLength, widthPx, heightPx }));
  const staged = new Map();
  for (const { id, mime, byteLength, widthPx, heightPx } of checkedRows) {
    throwIfCancelled(signal);
    try {
      const source = await archive.readImage(hexOf(id));
      if (!(source instanceof Uint8Array) || source.byteLength !== byteLength) throw refuse('size');
      // The real decoder's input and the retained bytes share this private,
      // fixed copy, never an archive view held by another owner.
      const bytes = trusted ? new Uint8Array(source) : source;
      if ((await attachmentIdOf(bytes)) !== id) throw refuse('digest');
      if (sniffMime(bytes) !== mime) throw refuse('mime');
      const probe = probeImage(bytes, limits);
      if (probe.widthPx !== widthPx || probe.heightPx !== heightPx) throw refuse('dimensions');
      await assertDecodes(bytes, probe, decode);
      staged.set(id, { bytes, mime, byteLength, widthPx, heightPx });
    } catch (error) {
      throw concerning(id, error);
    }
  }
  throwIfCancelled(signal);
  if (trusted) {
    const view = new StagedOriginals(stageKey);
    stageStates.set(view, { originals: staged, operation, signal, discarded: false });
    return Object.freeze(view);
  }
  return staged;
}
