/**
 * The portable project container (C03 v1): a ZIP32 archive with every member stored as is, holding
 * manifest.json and one images/<sha256> member per distinct original or encoded mask. Also the
 * limits and the error type of project files, and the strict JSON reading of the manifest.
 *
 * The reader accepts a narrow ZIP profile and reads by slices: no compression, encryption, data
 * descriptor, ZIP64, volumes, directory, link, extra field or comment, and no byte that is not part
 * of a listed member or of the directory. What a manifest means is not checked here.
 */

const MiB = 2 ** 20;

/** Inclusive: a value equal to its limit is accepted. */
export const LIMITS = Object.freeze({
  fileBytes: 512 * MiB,
  manifestBytes: 16 * MiB, // UTF-8
  imageMembers: 4096, // besides manifest.json
  sourceBytes: 64 * MiB, // one original
  sourcePixels: 40_000_000, // one original
  jsonDepth: 64,
});

/**
 * A refused project or original. `code` and `details` are for the dialog's wording:
 * - 'limit': { limit, max, actual, scope: 'aggregate' | 'member', member? }
 * - 'zip-structure', 'zip-trailing' (comment, gap, prefix or added bytes): { reason }
 * - 'zip-unsupported': { feature, member? }
 * - 'zip-name', 'zip-duplicate', 'zip-mismatch' (local vs directory), 'zip-crc': { member }
 * - 'manifest-missing'; 'manifest-json': { reason: 'utf8' | 'bom' | 'syntax' | 'value', path? }
 * - 'json-duplicate-key': { key }; 'json-depth': { max }; 'json-number': { key }
 * - 'attachment': { reason, attachmentId? } (see attachments.js)
 * - 'unreadable': the file could not be read
 * - 'cancelled': the caller's signal was aborted
 */
export class ProjectError extends Error {
  constructor(code, details = {}) {
    super(`${code} ${JSON.stringify(details)}`);
    this.name = 'ProjectError';
    this.code = code;
    this.details = Object.freeze({ ...details });
  }
}

/** Refuses `actual` when it is over limits[limit]. Nothing is ever clamped. */
export function checkLimit(limit, actual, where = {}, limits = LIMITS) {
  const max = limits[limit];
  if (!(Number.isSafeInteger(actual) && actual >= 0 && actual <= max)) {
    const scope = limit === 'fileBytes' || limit === 'imageMembers' ? 'aggregate' : 'member';
    throw new ProjectError('limit', { limit, max, actual, scope, ...where });
  }
}

// ---------------------------------------------------------------------------------------------
// CRC-32

const CRC_TABLE = Uint32Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});

export function crc32(bytes) {
  let c = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) c = CRC_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

// ---------------------------------------------------------------------------------------------
// JSON

/** The index of the quote that closes the string opening at `from`, or the text's length. */
function stringEnd(text, from) {
  for (let end = text.indexOf('"', from + 1); end >= 0; end = text.indexOf('"', end + 1)) {
    let slashes = 0;
    while (text[end - 1 - slashes] === '\\') slashes++;
    if (slashes % 2 === 0) return end;
  }
  return text.length;
}

/** Refuses a repeated object key and too deep nesting, before anything is built from the text. */
function scanJson(text, maxDepth) {
  const stack = []; // an object: its keys so far; an array: null
  let atKey = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (c === '"') {
      const end = stringEnd(text, i);
      const keys = stack[stack.length - 1];
      if (atKey && keys) {
        const key = JSON.parse(text.slice(i, end + 1)); // "a" and "a" are one key
        if (keys.has(key)) throw new ProjectError('json-duplicate-key', { key });
        keys.add(key);
        atKey = false;
      }
      i = end;
    } else if (c === '{' || c === '[') {
      if (stack.length >= maxDepth) throw new ProjectError('json-depth', { max: maxDepth });
      stack.push(c === '{' ? new Set() : null);
      atKey = c === '{';
    } else if (c === '}' || c === ']') {
      stack.pop();
      atKey = false;
    } else if (c === ',') {
      atKey = Boolean(stack[stack.length - 1]);
    }
  }
}

/** A copy without a prototype, on which `__proto__` is a key like any other. */
function bare(object) {
  const copy = Object.create(null);
  for (const key of Object.keys(object)) {
    Object.defineProperty(copy, key, { value: object[key], writable: true, enumerable: true, configurable: true });
  }
  return copy;
}

/**
 * The value of UTF-8 JSON bytes (no BOM), with objects built without a prototype. Refuses a repeated
 * key, nesting deeper than maxDepth and a number too large to be finite.
 */
export function parseStrictJson(bytes, { maxDepth = LIMITS.jsonDepth } = {}) {
  let text;
  try {
    text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
  } catch {
    throw new ProjectError('manifest-json', { reason: 'utf8' });
  }
  if (text.charCodeAt(0) === 0xfeff) throw new ProjectError('manifest-json', { reason: 'bom' });
  try {
    scanJson(text, maxDepth);
    return JSON.parse(text, (key, value) => {
      if (typeof value === 'number' && !Number.isFinite(value)) throw new ProjectError('json-number', { key });
      return value !== null && typeof value === 'object' && !Array.isArray(value) ? bare(value) : value;
    });
  } catch (error) {
    if (error instanceof ProjectError) throw error;
    throw new ProjectError('manifest-json', { reason: 'syntax' });
  }
}

/** Refuses anything JSON.stringify would drop, change or turn into another thing. */
function assertJsonValue(value, depth, maxDepth, path) {
  if (value === null || typeof value === 'boolean' || typeof value === 'string') return;
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) throw new ProjectError('json-number', { key: path });
    return;
  }
  if (typeof value !== 'object') throw new ProjectError('manifest-json', { reason: 'value', path });
  if (depth > maxDepth) throw new ProjectError('json-depth', { max: maxDepth });
  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i++) assertJsonValue(value[i], depth + 1, maxDepth, `${path}[${i}]`);
    return;
  }
  const prototype = Object.getPrototypeOf(value);
  if (prototype !== Object.prototype && prototype !== null) {
    throw new ProjectError('manifest-json', { reason: 'value', path });
  }
  for (const key of Object.keys(value)) assertJsonValue(value[key], depth + 1, maxDepth, `${path}.${key}`);
}

// ---------------------------------------------------------------------------------------------
// ZIP

const MANIFEST_NAME = 'manifest.json';
const MEMBER_NAME = /^(?:manifest\.json|images\/[0-9a-f]{64})$/;
const MAX_NAME_BYTES = 'images/'.length + 64;

const LOCAL = { signature: 0x04034b50, size: 30 };
const CENTRAL = { signature: 0x02014b50, size: 46 };
const END = { signature: 0x06054b50, size: 22 };
const WRITTEN_VERSION = 10; // stored members need ZIP 1.0
const READ_VERSION = 20; // other writers ask for 2.0
const UTF8_FLAG = 0x0800;
const DOS_DATE = 0x0021; // 1980-01-01: a project records no time

/** The exact size of an archive that holds members of these { name, size }. */
export function archiveSize(members) {
  return members.reduce((total, { name, size }) => total + LOCAL.size + CENTRAL.size + 2 * name.length + size, END.size);
}

function putName(bytes, at, name) {
  for (let i = 0; i < name.length; i++) bytes[at + i] = name.charCodeAt(i);
}

/** The fields a local and a directory header share, from `at`: version, flags … sizes, name length. */
function putMember(view, at, { crc, size, name }) {
  view.setUint16(at, WRITTEN_VERSION, true);
  view.setUint16(at + 8, DOS_DATE, true);
  view.setUint32(at + 10, crc, true);
  view.setUint32(at + 14, size, true);
  view.setUint32(at + 18, size, true);
  view.setUint16(at + 22, name.length, true);
}

function localHeader(member) {
  const bytes = new Uint8Array(LOCAL.size + member.name.length);
  const view = new DataView(bytes.buffer);
  view.setUint32(0, LOCAL.signature, true);
  putMember(view, 4, member);
  putName(bytes, LOCAL.size, member.name);
  return bytes;
}

function centralHeader(member) {
  const bytes = new Uint8Array(CENTRAL.size + member.name.length);
  const view = new DataView(bytes.buffer);
  view.setUint32(0, CENTRAL.signature, true);
  view.setUint16(4, 0x0300 | READ_VERSION, true); // made on Unix, for the file mode below
  putMember(view, 6, member);
  view.setUint32(38, (0o100644 << 16) >>> 0, true); // a regular file
  view.setUint32(42, member.offset, true);
  putName(bytes, CENTRAL.size, member.name);
  return bytes;
}

function endRecord(count, size, offset) {
  const bytes = new Uint8Array(END.size);
  const view = new DataView(bytes.buffer);
  view.setUint32(0, END.signature, true);
  view.setUint16(8, count, true);
  view.setUint16(10, count, true);
  view.setUint32(12, size, true);
  view.setUint32(16, offset, true);
  return bytes;
}

/**
 * The archive of one manifest (a plain JSON value) and its images, [{ hex, bytes }] in attachment
 * order followed by unique mask members, as parts to put one after another: small headers and the given
 * image arrays themselves, not copied (`new Blob(parts)` makes the file). Every limit is checked
 * first, and nothing is returned on a refusal. The same input gives the same bytes.
 */
export function archiveParts({ manifest, images }, limits = LIMITS) {
  checkLimit('imageMembers', images.length, {}, limits);
  assertJsonValue(manifest, 1, limits.jsonDepth, 'manifest');
  const json = new TextEncoder().encode(JSON.stringify(manifest));
  checkLimit('manifestBytes', json.length, { member: MANIFEST_NAME }, limits);

  const members = [{ name: MANIFEST_NAME, size: json.length, bytes: json }];
  const names = new Set();
  for (const { hex, bytes } of images) {
    const name = `images/${hex}`;
    if (!MEMBER_NAME.test(name)) throw new ProjectError('zip-name', { member: name });
    if (names.has(name)) throw new ProjectError('zip-duplicate', { member: name });
    names.add(name);
    checkLimit('sourceBytes', bytes.length, { member: name }, limits);
    members.push({ name, size: bytes.length, bytes });
  }
  checkLimit('fileBytes', archiveSize(members), {}, limits);

  const parts = [];
  let offset = 0;
  for (const member of members) {
    member.offset = offset;
    member.crc = crc32(member.bytes);
    parts.push(localHeader(member), member.bytes);
    offset += LOCAL.size + member.name.length + member.size;
  }
  const directory = members.map(centralHeader);
  const directorySize = directory.reduce((total, header) => total + header.length, 0);
  parts.push(...directory, endRecord(members.length, directorySize, offset));
  return parts;
}

/** archiveParts joined into one new array. */
export function writeArchive(input, limits = LIMITS) {
  const parts = archiveParts(input, limits);
  const out = new Uint8Array(parts.reduce((total, part) => total + part.length, 0));
  let at = 0;
  for (const part of parts) {
    out.set(part, at);
    at += part.length;
  }
  return out;
}

/** { size, read(start, end) → fresh bytes } of a Blob, File or Uint8Array. */
function reader(source) {
  if (source instanceof Uint8Array) {
    return { size: source.length, read: async (start, end) => new Uint8Array(source.subarray(start, end)) };
  }
  return {
    size: source.size,
    async read(start, end) {
      let bytes;
      try {
        bytes = new Uint8Array(await source.slice(start, end).arrayBuffer());
      } catch (error) {
        throw new ProjectError('unreadable', { reason: String(error?.message || error) });
      }
      if (bytes.length !== end - start) throw new ProjectError('unreadable', { reason: 'shorter than it was' });
      return bytes;
    },
  };
}

const viewOf = (bytes) => new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
const nameOf = (bytes) => Array.from(bytes, (b) => String.fromCharCode(b)).join('');

/** Why the file does not end in an end record: added bytes after one, or no archive at all. */
async function badEnd(file) {
  const tail = await file.read(Math.max(0, file.size - END.size - 0xffff), file.size);
  const view = viewOf(tail);
  for (let at = tail.length - END.size; at >= 0; at--) {
    if (view.getUint32(at, true) === END.signature) return new ProjectError('zip-trailing', { reason: 'after-end' });
  }
  return new ProjectError('zip-structure', { reason: 'no-end-record' });
}

/** Reads and checks the end record, the directory and every local header: name → member. */
async function readDirectory(file, limits) {
  const structure = (reason, member) => new ProjectError('zip-structure', { reason, member });
  const trailing = (reason) => new ProjectError('zip-trailing', { reason });
  const unsupported = (feature, member) => new ProjectError('zip-unsupported', { feature, member });

  if (file.size < END.size) throw structure('too-short');
  const end = viewOf(await file.read(file.size - END.size, file.size));
  if (end.getUint32(0, true) !== END.signature) throw await badEnd(file);
  if (end.getUint16(20, true) !== 0) throw trailing('comment');
  const count = end.getUint16(10, true);
  const size = end.getUint32(12, true);
  const offset = end.getUint32(16, true);
  if (count === 0xffff || size === 0xffffffff || offset === 0xffffffff) throw unsupported('zip64');
  if (end.getUint16(4, true) || end.getUint16(6, true) || end.getUint16(8, true) !== count) {
    throw unsupported('multi-disk');
  }
  if (count === 0) throw new ProjectError('manifest-missing');
  checkLimit('imageMembers', count - 1, {}, limits);
  if (offset + size + END.size < file.size) throw trailing('before-end');
  if (offset + size + END.size > file.size) throw structure('directory-outside-file');
  // Bounds the allocation; extra fields of another writer are still named below
  if (size > count * (CENTRAL.size + MAX_NAME_BYTES + 64)) throw structure('oversized-directory');

  const bytes = await file.read(offset, offset + size);
  const view = viewOf(bytes);
  const members = new Map();
  let at = 0;
  for (let i = 0; i < count; i++) {
    if (at + CENTRAL.size > size || view.getUint32(at, true) !== CENTRAL.signature) throw structure('directory');
    const nameLength = view.getUint16(at + 28, true);
    if (at + CENTRAL.size + nameLength > size) throw structure('directory');
    const name = nameOf(bytes.subarray(at + CENTRAL.size, at + CENTRAL.size + nameLength));
    if (!MEMBER_NAME.test(name)) throw new ProjectError('zip-name', { member: name });
    if (members.has(name)) throw new ProjectError('zip-duplicate', { member: name });

    const member = {
      name,
      version: view.getUint16(at + 6, true),
      flags: view.getUint16(at + 8, true),
      method: view.getUint16(at + 10, true),
      time: view.getUint32(at + 12, true),
      crc: view.getUint32(at + 16, true),
      size: view.getUint32(at + 24, true),
      offset: view.getUint32(at + 42, true),
    };
    if (member.flags & 0x0001) throw unsupported('encryption', name);
    if (member.flags & 0x0008) throw unsupported('data-descriptor', name);
    if (member.flags & ~UTF8_FLAG) throw unsupported('flags', name);
    if (member.method !== 0) throw unsupported('compression', name);
    if (member.version > READ_VERSION) throw unsupported('version', name);
    if (member.size === 0xffffffff || member.offset === 0xffffffff) throw unsupported('zip64', name);
    if (view.getUint32(at + 20, true) !== member.size) throw structure('sizes-differ', name);
    if (view.getUint16(at + 30, true)) throw unsupported('extra-field', name);
    if (view.getUint16(at + 32, true)) throw unsupported('comment', name);
    if (view.getUint16(at + 34, true)) throw unsupported('multi-disk', name);
    const attributes = view.getUint32(at + 38, true);
    const fileType = (attributes >>> 16) & 0o170000;
    if ((fileType && fileType !== 0o100000) || attributes & 0x10) throw unsupported('not-a-file', name);
    checkLimit(name === MANIFEST_NAME ? 'manifestBytes' : 'sourceBytes', member.size, { member: name }, limits);
    members.set(name, member);
    at += CENTRAL.size + nameLength;
  }
  if (at !== size) throw trailing('directory');
  if (!members.has(MANIFEST_NAME)) throw new ProjectError('manifest-missing');

  // The members fill the file up to the directory, with no gap or overlap
  const ordered = [...members.values()].sort((a, b) => a.offset - b.offset);
  let next = 0;
  for (const member of ordered) {
    if (member.offset < next) throw structure('overlap', member.name);
    if (member.offset > next) throw trailing('gap');
    member.data = member.offset + LOCAL.size + member.name.length;
    next = member.data + member.size;
  }
  if (next > offset) throw structure('member-over-directory');
  if (next < offset) throw trailing('gap');

  // Each local header repeats its directory entry
  for (const member of ordered) {
    const local = await file.read(member.offset, member.data);
    const header = viewOf(local);
    const same =
      header.getUint32(0, true) === LOCAL.signature &&
      header.getUint16(4, true) === member.version &&
      header.getUint16(6, true) === member.flags &&
      header.getUint16(8, true) === member.method &&
      header.getUint32(10, true) === member.time &&
      header.getUint32(14, true) === member.crc &&
      header.getUint32(18, true) === member.size &&
      header.getUint32(22, true) === member.size &&
      header.getUint16(26, true) === member.name.length &&
      header.getUint16(28, true) === 0 &&
      nameOf(local.subarray(LOCAL.size)) === member.name;
    if (!same) throw new ProjectError('zip-mismatch', { member: member.name });
  }
  return members;
}

async function readMember(file, member) {
  const bytes = await file.read(member.data, member.data + member.size);
  if (crc32(bytes) !== member.crc) throw new ProjectError('zip-crc', { member: member.name });
  return bytes;
}

/**
 * Opens a project file (Blob, File or Uint8Array): the whole container is checked, then the
 * manifest is read and parsed. Images are read one at a time, later. Changes nothing anywhere.
 *
 * Resolves with { size, names (directory order), manifest, sizeOf(hex), readImage(hex) }.
 */
export async function openArchive(source, limits = LIMITS) {
  const file = reader(source);
  checkLimit('fileBytes', file.size, {}, limits);
  const members = await readDirectory(file, limits);
  const manifest = parseStrictJson(await readMember(file, members.get(MANIFEST_NAME)), {
    maxDepth: limits.jsonDepth,
  });
  return {
    size: file.size,
    names: [...members.keys()],
    manifest,
    sizeOf: (hex) => members.get(`images/${hex}`)?.size,
    async readImage(hex) {
      const member = members.get(`images/${hex}`);
      if (!member) {
        throw new ProjectError('attachment', { reason: 'member-missing', attachmentId: `sha256:${hex}` });
      }
      return readMember(file, member);
    },
  };
}
