/**
 * Local card reference data: C02 v1 revision 2 (owned by P11).
 *
 * One validated, immutable, versioned snapshot of card identity, Token origin, regional pools and
 * independent list restrictions, read from module-relative assets/reference/{manifest,index}.json.
 * No network provider, no refresh, no persisted update. The wire format is private to P11 and is
 * documented in tools/reference/schema.json ($defs.manifest, $defs.index).
 *
 *   openSnapshot({ manifest, index })   validate bytes -> frozen view (throws ReferenceDataError)
 *   loadReference()                     shared, once-per-snapshot load of the installed pair
 *   retryReference()                    local retry after an unavailable result; stale replies lose
 *   getReferenceState(), onReferenceChange(listener)
 *
 * View reads (C02): descriptor, resources, resolve(raw), tokenStatus(canonicalId), artwork(canonicalId, code),
 * formats(), lists(), format(id), list(id), pool(canonicalId, formatId, banlistId),
 * restriction(canonicalId, banlistId), evidence(evidenceId).
 */

export const CONTRACT = 'C02';
export const CONTRACT_VERSION = 1;
export const DATASET_ID = 'pf-reference';
export const INDEX_SCHEMA = 1;

/** Stable, locale-independent reasons for an unavailable snapshot. */
export const UNAVAILABLE = Object.freeze({
  FETCH: 'fetch-failed',
  MANIFEST: 'manifest-invalid',
  INCOMPATIBLE: 'incompatible-version',
  DIGEST: 'digest-mismatch',
  IDENTITY: 'identity-mismatch',
  INDEX: 'index-invalid',
  REFERENCE: 'broken-reference',
});

export class ReferenceDataError extends Error {
  constructor(reason, detail) {
    super(`reference data unavailable: ${reason}${detail ? ` (${detail})` : ''}`);
    this.name = 'ReferenceDataError';
    this.reason = reason;
    this.detail = detail || null;
  }
}

const fail = (reason, detail) => {
  throw new ReferenceDataError(reason, detail);
};

// ---------------------------------------------------------------------------------------------
// Bytes, strict JSON, SHA-256, base64

function toBytes(value, what) {
  if (value instanceof Uint8Array) return value;
  if (value instanceof ArrayBuffer) return new Uint8Array(value);
  if (ArrayBuffer.isView(value)) return new Uint8Array(value.buffer, value.byteOffset, value.byteLength);
  return fail(what === 'manifest' ? UNAVAILABLE.MANIFEST : UNAVAILABLE.INDEX, `${what} must be bytes`);
}

function decodeUtf8(bytes, reason) {
  if (bytes.length >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) fail(reason, 'byte order mark');
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    return fail(reason, 'not UTF-8');
  }
}

/** RFC 8259 JSON parser that rejects duplicate keys instead of collapsing them. */
function parseStrictJson(text, reason) {
  let i = 0;
  const n = text.length;
  const err = (msg) => fail(reason, `${msg} at ${i}`);
  const ws = () => {
    while (i < n) {
      const c = text.charCodeAt(i);
      if (c === 0x20 || c === 0x0a || c === 0x0d || c === 0x09) i++;
      else break;
    }
  };
  const str = () => {
    i++; // opening quote
    let out = '';
    let start = i;
    for (;;) {
      if (i >= n) err('unterminated string');
      const c = text.charCodeAt(i);
      if (c === 0x22) {
        out += text.slice(start, i);
        i++;
        return out;
      }
      if (c < 0x20) err('control character in string');
      if (c === 0x5c) {
        out += text.slice(start, i);
        const e = text[i + 1];
        if (e === 'u') {
          const hex = text.slice(i + 2, i + 6);
          if (!/^[0-9a-fA-F]{4}$/.test(hex)) err('bad unicode escape');
          out += String.fromCharCode(parseInt(hex, 16));
          i += 6;
        } else {
          const map = { '"': '"', '\\': '\\', '/': '/', b: '\b', f: '\f', n: '\n', r: '\r', t: '\t' };
          if (!(e in map)) err('bad escape');
          out += map[e];
          i += 2;
        }
        start = i;
      } else {
        i++;
      }
    }
  };
  const num = () => {
    const m = /^-?(?:0|[1-9][0-9]*)(?:\.[0-9]+)?(?:[eE][+-]?[0-9]+)?/.exec(text.slice(i, i + 64));
    if (!m) err('bad number');
    i += m[0].length;
    return Number(m[0]);
  };
  const lit = (word, value) => {
    if (text.startsWith(word, i)) {
      i += word.length;
      return value;
    }
    return err('unexpected token');
  };
  const value = (depth) => {
    if (depth > 64) err('nesting too deep');
    ws();
    if (i >= n) err('unexpected end');
    const c = text[i];
    if (c === '{') {
      i++;
      const obj = {};
      const seen = new Set();
      ws();
      if (text[i] === '}') {
        i++;
        return obj;
      }
      for (;;) {
        ws();
        if (text[i] !== '"') err('expected key');
        const key = str();
        if (seen.has(key)) err(`duplicate key "${key}"`);
        seen.add(key);
        ws();
        if (text[i] !== ':') err('expected colon');
        i++;
        Object.defineProperty(obj, key, { value: value(depth + 1), enumerable: true, writable: true, configurable: true });
        ws();
        if (text[i] === ',') {
          i++;
          continue;
        }
        if (text[i] === '}') {
          i++;
          return obj;
        }
        err('expected , or }');
      }
    }
    if (c === '[') {
      i++;
      const arr = [];
      ws();
      if (text[i] === ']') {
        i++;
        return arr;
      }
      for (;;) {
        arr.push(value(depth + 1));
        ws();
        if (text[i] === ',') {
          i++;
          continue;
        }
        if (text[i] === ']') {
          i++;
          return arr;
        }
        err('expected , or ]');
      }
    }
    if (c === '"') return str();
    if (c === 't') return lit('true', true);
    if (c === 'f') return lit('false', false);
    if (c === 'n') return lit('null', null);
    return num();
  };
  const result = value(0);
  ws();
  if (i !== n) err('trailing data');
  return result;
}

const K = [
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
];

/** Plain SHA-256 for contexts without crypto.subtle (non-secure http origins). */
function sha256Js(bytes) {
  const len = bytes.length;
  const padded = new Uint8Array(((len + 9 + 63) >> 6) << 6);
  padded.set(bytes);
  padded[len] = 0x80;
  const bits = len * 8;
  const view = new DataView(padded.buffer);
  view.setUint32(padded.length - 8, Math.floor(bits / 0x100000000));
  view.setUint32(padded.length - 4, bits >>> 0);
  const h = [0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19];
  const w = new Uint32Array(64);
  for (let off = 0; off < padded.length; off += 64) {
    for (let t = 0; t < 16; t++) w[t] = view.getUint32(off + t * 4);
    for (let t = 16; t < 64; t++) {
      const a = w[t - 15];
      const b = w[t - 2];
      const s0 = ((a >>> 7) | (a << 25)) ^ ((a >>> 18) | (a << 14)) ^ (a >>> 3);
      const s1 = ((b >>> 17) | (b << 15)) ^ ((b >>> 19) | (b << 13)) ^ (b >>> 10);
      w[t] = (w[t - 16] + s0 + w[t - 7] + s1) >>> 0;
    }
    let [a, b, c, d, e, f, g, hh] = h;
    for (let t = 0; t < 64; t++) {
      const S1 = ((e >>> 6) | (e << 26)) ^ ((e >>> 11) | (e << 21)) ^ ((e >>> 25) | (e << 7));
      const ch = (e & f) ^ (~e & g);
      const t1 = (hh + S1 + ch + K[t] + w[t]) >>> 0;
      const S0 = ((a >>> 2) | (a << 30)) ^ ((a >>> 13) | (a << 19)) ^ ((a >>> 22) | (a << 10));
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const t2 = (S0 + maj) >>> 0;
      hh = g;
      g = f;
      f = e;
      e = (d + t1) >>> 0;
      d = c;
      c = b;
      b = a;
      a = (t1 + t2) >>> 0;
    }
    h[0] = (h[0] + a) >>> 0;
    h[1] = (h[1] + b) >>> 0;
    h[2] = (h[2] + c) >>> 0;
    h[3] = (h[3] + d) >>> 0;
    h[4] = (h[4] + e) >>> 0;
    h[5] = (h[5] + f) >>> 0;
    h[6] = (h[6] + g) >>> 0;
    h[7] = (h[7] + hh) >>> 0;
  }
  return h.map((x) => x.toString(16).padStart(8, '0')).join('');
}

async function sha256Hex(bytes) {
  const subtle = globalThis.crypto && globalThis.crypto.subtle;
  if (subtle && typeof subtle.digest === 'function') {
    try {
      const digest = new Uint8Array(await subtle.digest('SHA-256', bytes));
      return Array.from(digest, (b) => b.toString(16).padStart(2, '0')).join('');
    } catch {
      // fall through to the plain implementation
    }
  }
  return sha256Js(bytes);
}

const B64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
const B64_INDEX = (() => {
  const t = new Int16Array(128).fill(-1);
  for (let k = 0; k < 64; k++) t[B64.charCodeAt(k)] = k;
  return t;
})();

/** Strict canonical base64 to exactly `expected` bytes; non-canonical or wrong length is invalid data. */
function decodeBitset(text, expected, what) {
  if (typeof text !== 'string' || text.length % 4 !== 0) fail(UNAVAILABLE.INDEX, `${what}: bad base64`);
  const pad = text.endsWith('==') ? 2 : text.endsWith('=') ? 1 : 0;
  const size = (text.length / 4) * 3 - pad;
  if (size !== expected) fail(UNAVAILABLE.INDEX, `${what}: ${size} bytes, expected ${expected}`);
  const out = new Uint8Array(size);
  let o = 0;
  for (let k = 0; k < text.length; k += 4) {
    const q = [0, 1, 2, 3].map((j) => {
      const ch = text.charCodeAt(k + j);
      if (ch === 0x3d && k + j >= text.length - pad) return 0;
      const v = ch < 128 ? B64_INDEX[ch] : -1;
      if (v < 0) fail(UNAVAILABLE.INDEX, `${what}: bad base64`);
      return v;
    });
    const triple = (q[0] << 18) | (q[1] << 12) | (q[2] << 6) | q[3];
    if (o < size) out[o++] = (triple >> 16) & 0xff;
    if (o < size) out[o++] = (triple >> 8) & 0xff;
    if (o < size) out[o++] = triple & 0xff;
    if (k + 4 === text.length && pad && (triple & (pad === 2 ? 0xffff : 0xff)) !== 0) {
      fail(UNAVAILABLE.INDEX, `${what}: non-canonical base64`);
    }
  }
  return out;
}

const bit = (set, ordinal) => (set[ordinal >> 3] & (1 << (ordinal & 7))) !== 0;

// ---------------------------------------------------------------------------------------------
// Validation helpers

const ID_RE = /^[1-9][0-9]{0,9}$/;
const DAY_RE = /^([0-9]{4})-([0-9]{2})-([0-9]{2})$/;
const REASON_RE = /^[a-z][a-z0-9.-]*$/;
const EVIDENCE_ID_RE = /^[^#\u0000-\u001f]+$/;

function isDay(value) {
  if (typeof value !== 'string') return false;
  const m = DAY_RE.exec(value);
  if (!m) return false;
  const y = +m[1];
  const mo = +m[2];
  const d = +m[3];
  if (mo < 1 || mo > 12 || d < 1) return false;
  const leap = (y % 4 === 0 && y % 100 !== 0) || y % 400 === 0;
  const days = [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][mo - 1];
  return d <= days;
}

/** Numeric order of canonical decimal strings without precision loss. */
const idLess = (a, b) => a.length < b.length || (a.length === b.length && a < b);

function exactKeys(obj, keys, what, reason = UNAVAILABLE.INDEX) {
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) fail(reason, `${what}: expected object`);
  const got = Object.keys(obj).sort();
  const want = [...keys].sort();
  if (got.length !== want.length || got.some((k, j) => k !== want[j])) {
    fail(reason, `${what}: keys ${JSON.stringify(got)}`);
  }
}

const isInt = (v, min, max) => Number.isInteger(v) && v >= min && v <= max;

function check(cond, what, reason = UNAVAILABLE.INDEX) {
  if (!cond) fail(reason, what);
}

function rowsSorted(rows, width, what, n) {
  check(Array.isArray(rows), `${what}: expected array`);
  let prev = -1;
  for (const r of rows) {
    check(Array.isArray(r) && r.length === width, `${what}: bad row`);
    check(isInt(r[0], 0, n - 1), `${what}: ordinal out of range`);
    check(r[0] > prev, `${what}: ordinals not strictly increasing`);
    prev = r[0];
  }
}

const MANIFEST_KEYS = ['contract', 'version', 'datasetId', 'datasetVersion', 'asOf', 'sha256'];
const INDEX_KEYS = ['contract', 'version', 'datasetId', 'datasetVersion', 'asOf', 'schema', 'cards', 'tokens', 'days', 'release', 'formats', 'lists', 'evidence'];
const FORMAT_KEYS = ['id', 'name', 'region', 'current', 'poolCutoff', 'banlistId', 'status', 'evidence', 'domain', 'in', 'out', 'unknown'];
const LIST_KEYS = ['id', 'name', 'region', 'effectiveDate', 'linkedFormatId', 'status', 'coverage', 'evidence', 'rows', 'unknown'];
const EVIDENCE_KEYS = ['id', 'kind', 'status', 'locator', 'reason', 'corrections'];
const STATUSES = ['supported', 'provisional', 'unsupported'];
const REGIONS = ['TCG', 'OCG'];

function validateManifest(manifest) {
  exactKeys(manifest, MANIFEST_KEYS, 'manifest', UNAVAILABLE.MANIFEST);
  if (manifest.contract !== CONTRACT || manifest.version !== CONTRACT_VERSION || manifest.datasetId !== DATASET_ID) {
    fail(UNAVAILABLE.INCOMPATIBLE, `${manifest.contract} v${manifest.version} ${manifest.datasetId}`);
  }
  check(typeof manifest.datasetVersion === 'string' && manifest.datasetVersion.length > 0, 'manifest datasetVersion', UNAVAILABLE.MANIFEST);
  check(isDay(manifest.asOf), 'manifest asOf', UNAVAILABLE.MANIFEST);
  check(typeof manifest.sha256 === 'string' && /^[0-9a-f]{64}$/.test(manifest.sha256), 'manifest sha256', UNAVAILABLE.MANIFEST);
}

function validateIndex(idx, manifest) {
  exactKeys(idx, INDEX_KEYS, 'index');
  if (idx.contract !== CONTRACT || idx.version !== CONTRACT_VERSION || idx.datasetId !== DATASET_ID || idx.schema !== INDEX_SCHEMA) {
    fail(UNAVAILABLE.INCOMPATIBLE, `index ${idx.contract} v${idx.version} schema ${idx.schema}`);
  }
  if (idx.datasetVersion !== manifest.datasetVersion || idx.asOf !== manifest.asOf) {
    fail(UNAVAILABLE.IDENTITY, `manifest ${manifest.datasetVersion}/${manifest.asOf} vs index ${idx.datasetVersion}/${idx.asOf}`);
  }

  // Evidence table first: everything else references it.
  check(Array.isArray(idx.evidence), 'evidence: expected array');
  const ev = idx.evidence;
  for (let k = 0; k < ev.length; k++) {
    const e = ev[k];
    exactKeys(e, EVIDENCE_KEYS, `evidence[${k}]`);
    check(typeof e.id === 'string' && EVIDENCE_ID_RE.test(e.id), `evidence[${k}].id`);
    check(k === 0 || ev[k - 1].id < e.id, 'evidence ids not strictly increasing');
    check(['source', 'decision', 'review'].includes(e.kind), `evidence[${k}].kind`);
    check(typeof e.status === 'string' && e.status.length > 0, `evidence[${k}].status`);
    check(e.locator === null || typeof e.locator === 'string', `evidence[${k}].locator`);
    check(typeof e.reason === 'string', `evidence[${k}].reason`);
    check(Array.isArray(e.corrections) && e.corrections.every((c) => typeof c === 'string'), `evidence[${k}].corrections`);
  }
  const evRef = (v, what) => check(isInt(v, 0, ev.length - 1), `${what}: evidence reference`, UNAVAILABLE.REFERENCE);

  // Identity.
  const cards = idx.cards;
  exactKeys(cards, ['ids', 'aliases', 'ambiguous', 'noOwnImage'], 'cards');
  const ids = cards.ids;
  check(Array.isArray(ids) && ids.length > 0, 'cards.ids');
  for (let k = 0; k < ids.length; k++) {
    check(typeof ids[k] === 'string' && ID_RE.test(ids[k]), 'cards.ids: invalid ID');
    check(k === 0 || idLess(ids[k - 1], ids[k]), 'cards.ids: not strictly increasing');
  }
  const n = ids.length;
  const primary = new Map(ids.map((id, k) => [id, k]));
  const alias = new Map();
  let prev = null;
  check(Array.isArray(cards.aliases), 'cards.aliases');
  for (const a of cards.aliases) {
    check(Array.isArray(a) && a.length === 2 && typeof a[0] === 'string' && ID_RE.test(a[0]), 'cards.aliases: bad entry');
    check(isInt(a[1], 0, n - 1), 'cards.aliases: owner out of range', UNAVAILABLE.REFERENCE);
    check(!primary.has(a[0]), 'cards.aliases: alias shadows a primary');
    check(prev === null || idLess(prev, a[0]), 'cards.aliases: not strictly increasing');
    prev = a[0];
    alias.set(a[0], a[1]);
  }
  const ambiguous = new Set();
  prev = null;
  check(Array.isArray(cards.ambiguous), 'cards.ambiguous');
  for (const a of cards.ambiguous) {
    check(typeof a === 'string' && ID_RE.test(a), 'cards.ambiguous: invalid ID');
    check(!primary.has(a) && !alias.has(a), 'cards.ambiguous: overlaps a primary or alias');
    check(prev === null || idLess(prev, a), 'cards.ambiguous: not strictly increasing');
    prev = a;
    ambiguous.add(a);
  }
  const noOwnImage = new Set();
  let prevOrd = -1;
  check(Array.isArray(cards.noOwnImage), 'cards.noOwnImage');
  for (const o of cards.noOwnImage) {
    check(isInt(o, 0, n - 1) && o > prevOrd, 'cards.noOwnImage: bad ordinal');
    prevOrd = o;
    noOwnImage.add(o);
  }

  // F5 Token origin coverage.
  const bytes = (n + 7) >> 3;
  exactKeys(idx.tokens, ['covered', 'token', 'evidence'], 'tokens');
  const covered = decodeBitset(idx.tokens.covered, bytes, 'tokens.covered');
  const token = decodeBitset(idx.tokens.token, bytes, 'tokens.token');
  const pad = n & 7 ? 0xff & ~((1 << (n & 7)) - 1) : 0;
  check((covered[bytes - 1] & pad) === 0 && (token[bytes - 1] & pad) === 0, 'tokens: bits beyond the ID list');
  for (let k = 0; k < bytes; k++) check((token[k] & ~covered[k]) === 0, 'tokens: Token bit outside coverage');
  evRef(idx.tokens.evidence, 'tokens');

  // Release days.
  check(Array.isArray(idx.days), 'days');
  for (let k = 0; k < idx.days.length; k++) {
    check(isDay(idx.days[k]), 'days: invalid day');
    check(k === 0 || idx.days[k - 1] < idx.days[k], 'days: not strictly increasing');
  }
  exactKeys(idx.release, REGIONS, 'release');
  for (const r of REGIONS) {
    const arr = idx.release[r];
    check(Array.isArray(arr) && arr.length === n, `release.${r}: length`);
    for (const v of arr) check(isInt(v, -1, idx.days.length - 1), `release.${r}: day reference`, UNAVAILABLE.REFERENCE);
  }

  // Formats.
  check(Array.isArray(idx.formats), 'formats');
  const formats = new Map();
  for (let k = 0; k < idx.formats.length; k++) {
    const f = idx.formats[k];
    const what = `formats[${k}]`;
    exactKeys(f, FORMAT_KEYS, what);
    check(typeof f.id === 'string' && /^(tcg|ocg)-[a-z0-9-]+$/.test(f.id), `${what}.id`);
    check(k === 0 || idx.formats[k - 1].id < f.id, 'formats: ids not strictly increasing');
    check(typeof f.name === 'string' && f.name.length > 0, `${what}.name`);
    check(REGIONS.includes(f.region), `${what}.region`);
    check(typeof f.current === 'boolean', `${what}.current`);
    check(f.current ? f.poolCutoff === null : isDay(f.poolCutoff), `${what}.poolCutoff`);
    check(typeof f.banlistId === 'string', `${what}.banlistId`);
    check(STATUSES.includes(f.status), `${what}.status`);
    evRef(f.evidence, what);
    check(['complete', 'listed', 'none'].includes(f.domain), `${what}.domain`);
    // An unsupported format carries no membership facts, and only an unsupported format may lack them (C02).
    check((f.status === 'unsupported') === (f.domain === 'none'), `${what}: status ${f.status} with domain ${f.domain}`);
    const inSet = decodeBitset(f.in, bytes, `${what}.in`);
    check((inSet[bytes - 1] & pad) === 0, `${what}.in: bits beyond the ID list`);
    for (const key of ['out', 'unknown']) {
      rowsSorted(f[key], 3, `${what}.${key}`, n);
      for (const r of f[key]) {
        check(typeof r[1] === 'string' && REASON_RE.test(r[1]), `${what}.${key}: reason`);
        evRef(r[2], `${what}.${key}`);
        check(!bit(inSet, r[0]), `${what}.${key}: overlaps members`);
      }
    }
    const unknownOrd = new Set(f.unknown.map((r) => r[0]));
    check(f.out.every((r) => !unknownOrd.has(r[0])), `${what}: out overlaps unknown`);
    if (f.domain === 'none') check(inSet.every((b) => b === 0) && f.out.length === 0, `${what}: facts under domain none`);
    formats.set(f.id, { record: f, inSet, out: new Map(f.out.map((r) => [r[0], r])), unknown: new Map(f.unknown.map((r) => [r[0], r])) });
  }

  // Lists and the reciprocal link graph.
  check(Array.isArray(idx.lists), 'lists');
  const lists = new Map();
  for (let k = 0; k < idx.lists.length; k++) {
    const l = idx.lists[k];
    const what = `lists[${k}]`;
    exactKeys(l, LIST_KEYS, what);
    check(typeof l.id === 'string' && /^(tcg|ocg)-[a-z0-9-]+:[0-9]{4}-[0-9]{2}-[0-9]{2}(~[a-z0-9-]+)?$/.test(l.id), `${what}.id`);
    check(k === 0 || idx.lists[k - 1].id < l.id, 'lists: ids not strictly increasing');
    check(typeof l.name === 'string' && l.name.length > 0, `${what}.name`);
    check(REGIONS.includes(l.region), `${what}.region`);
    check(isDay(l.effectiveDate), `${what}.effectiveDate`);
    check(STATUSES.includes(l.status), `${what}.status`);
    check(['complete', 'partial', 'unsupported'].includes(l.coverage), `${what}.coverage`);
    // An unsupported list yields no restriction facts (C02: unsupported facts yield unknown).
    check(l.status !== 'unsupported' || l.coverage === 'unsupported', `${what}: unsupported status with ${l.coverage} coverage`);
    evRef(l.evidence, what);
    rowsSorted(l.rows, 4, `${what}.rows`, n);
    for (const r of l.rows) {
      check(isInt(r[1], 0, 3), `${what}.rows: limit`);
      evRef(r[2], `${what}.rows`);
      check(r[3] === null || isInt(r[3], 1, 1e7), `${what}.rows: line`);
    }
    rowsSorted(l.unknown, 3, `${what}.unknown`, n);
    const rowOrd = new Set(l.rows.map((r) => r[0]));
    for (const r of l.unknown) {
      check(typeof r[1] === 'string' && REASON_RE.test(r[1]), `${what}.unknown: reason`);
      evRef(r[2], `${what}.unknown`);
      check(!rowOrd.has(r[0]), `${what}.unknown: overlaps rows`);
    }
    if (l.coverage === 'unsupported') check(l.rows.length === 0, `${what}: rows under unsupported coverage`);
    lists.set(l.id, { record: l, rows: new Map(l.rows.map((r) => [r[0], r])), unknown: new Map(l.unknown.map((r) => [r[0], r])) });
  }
  for (const [id, l] of lists) {
    const link = l.record.linkedFormatId;
    if (link === null) continue;
    const f = formats.get(link);
    check(f && f.record.banlistId === id && f.record.region === l.record.region, `list ${id}: broken link to ${link}`, UNAVAILABLE.REFERENCE);
  }
  for (const [id, f] of formats) {
    const l = lists.get(f.record.banlistId);
    check(l && l.record.linkedFormatId === id, `format ${id}: broken link to ${f.record.banlistId}`, UNAVAILABLE.REFERENCE);
  }

  return { n, ids, primary, alias, ambiguous, noOwnImage, covered, token, formats, lists };
}

// ---------------------------------------------------------------------------------------------
// The view

const freeze = (o) => Object.freeze(o);

function makeView(manifest, idx, v, resources) {
  const evidenceById = new Map(idx.evidence.map((e) => [e.id, e]));
  const evId = (k) => idx.evidence[k].id;
  const dayOf = (region, ordinal) => {
    const d = idx.release[region][ordinal];
    return d < 0 ? null : idx.days[d];
  };
  const ordinalOf = (canonicalId) => (typeof canonicalId === 'string' ? v.primary.get(canonicalId) : undefined);

  const publicFormat = (f) =>
    freeze({ id: f.id, name: f.name, region: f.region, current: f.current, poolCutoff: f.poolCutoff, banlistId: f.banlistId, status: f.status, evidenceId: evId(f.evidence) });
  const publicList = (l) =>
    freeze({ id: l.id, name: l.name, region: l.region, effectiveDate: l.effectiveDate, linkedFormatId: l.linkedFormatId, status: l.status, coverage: l.coverage, evidenceId: evId(l.evidence) });
  const formatList = freeze(idx.formats.map(publicFormat));
  const listList = freeze(idx.lists.map(publicList));
  const formatById = new Map(formatList.map((f) => [f.id, f]));
  const listById = new Map(listList.map((l) => [l.id, l]));

  const descriptor = freeze({
    contract: manifest.contract,
    version: manifest.version,
    datasetId: manifest.datasetId,
    datasetVersion: manifest.datasetVersion,
    asOf: manifest.asOf,
    sha256: manifest.sha256,
  });

  function resolve(rawPasscode) {
    const raw = typeof rawPasscode === 'string' ? rawPasscode : null;
    const none = (match) => freeze({ rawPasscode: raw, canonicalId: null, artworkId: null, match });
    if (raw === null || !/^[0-9]+$/.test(raw)) return none('unknown');
    const code = raw.replace(/^0+/, '');
    if (!ID_RE.test(code)) return none('unknown');
    const p = v.primary.get(code);
    if (p !== undefined) {
      return freeze({ rawPasscode: raw, canonicalId: code, artworkId: v.noOwnImage.has(p) ? null : code, match: 'primary' });
    }
    const a = v.alias.get(code);
    if (a !== undefined) return freeze({ rawPasscode: raw, canonicalId: v.ids[a], artworkId: code, match: 'alias' });
    if (v.ambiguous.has(code)) return none('ambiguous');
    return none('unknown');
  }

  function artwork(canonicalId, code) {
    if (ordinalOf(canonicalId) === undefined) return null;
    const r = resolve(code);
    return r.canonicalId === canonicalId ? r.artworkId : null;
  }

  function tokenStatus(canonicalId) {
    const o = ordinalOf(canonicalId);
    if (o === undefined || !bit(v.covered, o)) return 'unknown';
    return bit(v.token, o) ? 'token' : 'nonToken';
  }

  const poolResult = (state, via, region, cutoff, releaseDate, reason, evidenceId) =>
    freeze({ state, via, region, cutoff, releaseDate, reason, evidenceId });

  function pool(canonicalId, formatId = null, banlistId = null) {
    if (formatId == null && banlistId == null) return poolResult('unchecked', 'none', null, null, null, 'unchecked', null);
    const o = ordinalOf(canonicalId);
    if (formatId != null) {
      const f = v.formats.get(formatId);
      if (!f) return poolResult('unknown', 'format', null, null, null, 'format.unknown-id', null);
      const rec = f.record;
      const base = (state, reason, ev) => poolResult(state, 'format', rec.region, null, null, reason, ev);
      if (o === undefined) return base('unknown', 'identity.unknown', null);
      const formatEv = evId(rec.evidence);
      if (bit(f.inSet, o)) return base('in', 'format.member', formatEv);
      const u = f.unknown.get(o);
      if (u) return base('unknown', u[1], evId(u[2]));
      const x = f.out.get(o);
      if (x) return base('out', x[1], evId(x[2]));
      if (rec.domain === 'complete') return base('out', 'format.excluded', formatEv);
      return base('unknown', rec.domain === 'none' ? 'format.unsupported' : 'format.unreviewed', formatEv);
    }
    const l = v.lists.get(banlistId);
    if (!l) return poolResult('unknown', 'none', null, null, null, 'list.unknown-id', null);
    const rec = l.record;
    let via;
    let cutoff;
    if (rec.linkedFormatId === null) {
      via = 'unlinked';
      cutoff = rec.effectiveDate;
    } else {
      const f = v.formats.get(rec.linkedFormatId).record;
      via = f.current ? 'rolling' : 'linked';
      cutoff = f.current ? idx.asOf : f.poolCutoff;
    }
    const listEv = evId(rec.evidence);
    if (rec.status === 'unsupported') return poolResult('unknown', via, rec.region, cutoff, null, 'list.unsupported', listEv);
    if (rec.linkedFormatId !== null) {
      // The list-alone clock needs a verified linked cutoff; an unsupported format has none.
      const linked = v.formats.get(rec.linkedFormatId).record;
      if (linked.status === 'unsupported') return poolResult('unknown', via, rec.region, null, null, 'format.unsupported', evId(linked.evidence));
    }
    if (o === undefined) return poolResult('unknown', via, rec.region, cutoff, null, 'identity.unknown', null);
    const release = dayOf(rec.region, o);
    if (release === null) return poolResult('unknown', via, rec.region, cutoff, null, 'release.missing', listEv);
    return release > cutoff
      ? poolResult('out', via, rec.region, cutoff, release, 'release.after-cutoff', listEv)
      : poolResult('in', via, rec.region, cutoff, release, 'release.within-cutoff', listEv);
  }

  const restrictionResult = (state, limit, reason, evidenceId) => freeze({ state, limit, reason, evidenceId });

  function restriction(canonicalId, banlistId = null) {
    if (banlistId == null) return restrictionResult('unchecked', null, 'unchecked', null);
    const l = v.lists.get(banlistId);
    if (!l) return restrictionResult('unknown', null, 'list.unknown-id', null);
    const rec = l.record;
    const listEv = evId(rec.evidence);
    const o = ordinalOf(canonicalId);
    if (o === undefined) return restrictionResult('unknown', null, 'identity.unknown', null);
    if (rec.coverage === 'unsupported') return restrictionResult('unknown', null, 'list.unsupported', listEv);
    const row = l.rows.get(o);
    if (row) {
      const ev = row[3] === null ? evId(row[2]) : `${evId(row[2])}#${row[3]}`;
      return row[1] === 3 ? restrictionResult('unrestricted', null, 'list.free-row', ev) : restrictionResult('limited', row[1], 'list.row', ev);
    }
    const u = l.unknown.get(o);
    if (u) return restrictionResult('unknown', null, u[1], evId(u[2]));
    return rec.coverage === 'complete'
      ? restrictionResult('unrestricted', null, 'list.default', listEv)
      : restrictionResult('unknown', null, 'list.gap', listEv);
  }

  function evidence(evidenceId) {
    if (typeof evidenceId !== 'string') return null;
    const hash = evidenceId.lastIndexOf('#');
    const base = hash >= 0 ? evidenceId.slice(0, hash) : evidenceId;
    const line = hash >= 0 ? Number(evidenceId.slice(hash + 1)) : null;
    const e = evidenceById.get(base);
    if (!e || (hash >= 0 && !isInt(line, 1, 1e7))) return null;
    return freeze({ id: evidenceId, kind: e.kind, status: e.status, locator: e.locator, line, reason: e.reason, corrections: freeze([...e.corrections]) });
  }

  let tokens = 0;
  let coveredCount = 0;
  for (let o = 0; o < v.n; o++) {
    if (bit(v.covered, o)) coveredCount++;
    if (bit(v.token, o)) tokens++;
  }

  return freeze({
    descriptor,
    resources: freeze({ manifest: freeze({ ...resources.manifest }), index: freeze({ ...resources.index }) }),
    counts: freeze({ cards: v.n, aliases: v.alias.size, ambiguous: v.ambiguous.size, covered: coveredCount, tokens, formats: formatList.length, lists: listList.length }),
    resolve,
    artwork,
    tokenStatus,
    formats: () => formatList,
    lists: () => listList,
    format: (id) => formatById.get(id) || null,
    list: (id) => listById.get(id) || null,
    pool,
    restriction,
    evidence,
  });
}

/**
 * Validate a manifest/index byte pair and return a frozen C02 view.
 * Throws ReferenceDataError with a stable `reason` (see UNAVAILABLE) on any problem.
 */
export async function openSnapshot({ manifest, index } = {}) {
  // Capture the pair before the first asynchronous digest so parsing and all
  // reported hashes refer to the same private bytes, even for mutable inputs.
  const manifestBytes = typeof manifest === 'string'
    ? new TextEncoder().encode(manifest)
    : new Uint8Array(toBytes(manifest, 'manifest'));
  const indexBytes = new Uint8Array(toBytes(index, 'index'));
  const m = parseStrictJson(decodeUtf8(manifestBytes, UNAVAILABLE.MANIFEST), UNAVAILABLE.MANIFEST);
  validateManifest(m);
  const digest = await sha256Hex(indexBytes);
  if (digest !== m.sha256) fail(UNAVAILABLE.DIGEST, `index ${digest}`);
  const idx = parseStrictJson(decodeUtf8(indexBytes, UNAVAILABLE.INDEX), UNAVAILABLE.INDEX);
  const v = validateIndex(idx, m);
  const resources = {
    manifest: { path: 'manifest.json', sha256: await sha256Hex(manifestBytes), bytes: manifestBytes.length },
    index: { path: 'index.json', sha256: digest, bytes: indexBytes.length },
  };
  return makeView(m, idx, v, resources);
}

// ---------------------------------------------------------------------------------------------
// Installed snapshot loader: one shared load, explicit local retry, newest attempt wins.

const BASE_URL = new URL('../assets/reference/', import.meta.url);

let generation = 0;
let pending = null;
let state = freeze({ state: 'idle', view: null, reason: null, detail: null });
const listeners = new Set();

const deliveries = [];
let delivering = false;

function publish(next) {
  state = freeze(next);
  // A transition started by a listener (for example a retry on 'unavailable') is queued, so every listener sees every
  // transition once and in order.
  deliveries.push(state);
  if (delivering) return;
  delivering = true;
  try {
    while (deliveries.length) {
      const published = deliveries.shift();
      for (const fn of [...listeners]) {
        try {
          fn(published);
        } catch {
          // a listener failure must not block other consumers
        }
      }
    }
  } finally {
    delivering = false;
  }
}

async function fetchBytes(name) {
  const message = (e) => `${name}: ${e && e.message ? e.message : 'network error'}`;
  let res;
  try {
    res = await fetch(new URL(name, BASE_URL), { cache: 'no-cache', credentials: 'same-origin' });
  } catch (e) {
    return fail(UNAVAILABLE.FETCH, message(e));
  }
  if (!res.ok) fail(UNAVAILABLE.FETCH, `${name}: HTTP ${res.status}`);
  try {
    // An interrupted body is a transfer failure, not damaged data.
    return new Uint8Array(await res.arrayBuffer());
  } catch (e) {
    return fail(UNAVAILABLE.FETCH, message(e));
  }
}

function attempt() {
  const mine = ++generation;
  const run = (async () => {
    const [manifest, index] = await Promise.all([fetchBytes('manifest.json'), fetchBytes('index.json')]);
    return openSnapshot({ manifest, index });
  })();
  const settled = run.then(
    (view) => {
      // A newer attempt owns publication; hand callers its promise (never this one, so no self-chaining).
      if (mine !== generation) return pending;
      publish({ state: 'ready', view, reason: null, detail: null });
      return view;
    },
    (error) => {
      if (mine !== generation) return pending;
      const reason = error instanceof ReferenceDataError ? error.reason : UNAVAILABLE.INDEX;
      const detail = error instanceof ReferenceDataError ? error.detail : String(error);
      publish({ state: 'unavailable', view: null, reason, detail });
      throw error instanceof ReferenceDataError ? error : new ReferenceDataError(reason, detail);
    },
  );
  // Register the shared request before any listener runs, so a listener that calls loadReference() joins this
  // attempt instead of starting another. A retry while already loading starts a new attempt without republishing.
  pending = settled;
  if (state.state !== 'loading') publish({ state: 'loading', view: null, reason: null, detail: null });
  return settled;
}

/** Load the installed snapshot once; concurrent callers share one request pair. */
export function loadReference() {
  if (state.state === 'ready') return Promise.resolve(state.view);
  if (state.state === 'unavailable') return Promise.reject(new ReferenceDataError(state.reason, state.detail));
  return pending || attempt();
}

/**
 * Local retry after an unavailable (or still loading) result. A ready snapshot is never replaced. While loading, the
 * new attempt supersedes the older one: only the newest attempt publishes, and every caller gets its outcome.
 */
export function retryReference() {
  if (state.state === 'ready') return Promise.resolve(state.view);
  return attempt();
}

export function getReferenceState() {
  return state;
}

export function onReferenceChange(listener) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

// ---------------------------------------------------------------------------------------------
// Offline editable catalog source. This separate derived resource opens from
// caller-retained bytes of the approved local catalog projection.
// The exact companion version is bound to the current accepted B11a.1 pair.

export const CATALOG_SOURCE = freeze({
  datasetId: 'pf-catalog-source',
  version: '2026-12-14.catalog-source.1',
  path: 'assets/reference/catalog-source.json',
  sha256: 'bd25c3fcc0f44487f9499ff961ec498e83d669c02444200679476b2658c78180',
  bytes: 11497504,
  sourceSha256: '15d63d0f3e4645bebf7be02553f09031a75e6d833c223d1514704edb37f544a1',
  referenceVersion: '2026-12-14.b11a.1',
  manifestSha256: '22d129bfb36e4326f798751a7c43cc7420872f12950b63ea32277e41603a686a',
  indexSha256: '7c9a05eaad906056eb4a54373c29b39649eb98466435fc47189af675b14f4a1a',
});

export class CatalogSourceError extends Error {
  constructor(reason, detail = null) {
    super(`offline catalog source unavailable: ${reason}`);
    this.name = 'CatalogSourceError';
    this.reason = reason;
    this.detail = detail;
  }
}

const catalogFail = (reason, detail) => { throw new CatalogSourceError(reason, detail); };

function currentCatalogReference(reference, captured = null) {
  const current = getReferenceState();
  if (!reference || current.state !== 'ready' || current.view !== reference ||
      (captured !== null && current !== captured)) {
    catalogFail('reference-not-current');
  }
  const { descriptor, resources } = reference;
  if (descriptor.contract !== CONTRACT || descriptor.version !== CONTRACT_VERSION ||
      descriptor.datasetId !== DATASET_ID || descriptor.datasetVersion !== CATALOG_SOURCE.referenceVersion ||
      descriptor.sha256 !== CATALOG_SOURCE.indexSha256 || resources.manifest.path !== 'manifest.json' ||
      resources.manifest.sha256 !== CATALOG_SOURCE.manifestSha256 || resources.index.path !== 'index.json' ||
      resources.index.sha256 !== CATALOG_SOURCE.indexSha256) {
    catalogFail('reference-incompatible');
  }
  return current;
}

const CARD_SOURCE_KEYS = new Set(['id', 'name', 'type', 'frameType', 'desc', 'race', 'typeline',
  'atk', 'def', 'level', 'attribute', 'scale', 'linkval', 'linkmarkers', 'pend_desc', 'monster_desc', 'card_images']);
const CARD_SOURCE_FRAMES = new Set(['spell', 'trap', 'skill', 'token', 'normal', 'effect', 'fusion',
  'ritual', 'synchro', 'xyz', 'link', 'normal_pendulum', 'effect_pendulum', 'fusion_pendulum',
  'ritual_pendulum', 'synchro_pendulum', 'xyz_pendulum']);
const CARD_SOURCE_ATTRIBUTE = new Set(['DARK', 'DIVINE', 'EARTH', 'FIRE', 'LIGHT', 'WATER', 'WIND']);
const CARD_SOURCE_LINK_MARKERS = new Set(['Top', 'Top-Left', 'Top-Right', 'Left', 'Right',
  'Bottom', 'Bottom-Left', 'Bottom-Right']);
const GALLERY_KEYS = ['id', 'image_url', 'image_url_small', 'image_url_cropped'];

function catalogArtworkAddress(value) {
  if (typeof value !== 'string' || value === '') return false;
  try {
    const url = new URL(value);
    return url.protocol === 'https:' && url.hostname === 'images.ygoprodeck.com' &&
      !url.port && !url.username && !url.password && !url.hash;
  } catch {
    return false;
  }
}

function catalogCardId(value) {
  return Number.isSafeInteger(value) && value > 0 && ID_RE.test(String(value)) ? String(value) : null;
}

function validateCatalogSource(payload, reference) {
  exactKeys(payload, ['contract', 'version', 'datasetId', 'datasetVersion', 'asOf', 'source', 'reference', 'cards'], 'catalog source');
  check(payload.contract === 'P11-CARD-SOURCE' && payload.version === 1 &&
    payload.datasetId === CATALOG_SOURCE.datasetId && payload.datasetVersion === CATALOG_SOURCE.version &&
    payload.asOf === reference.descriptor.asOf, 'catalog source identity');
  exactKeys(payload.source, ['path', 'sha256', 'bytes', 'schemaVersion', 'locale'], 'catalog source provenance');
  check(payload.source.path === 'yugioh-cards.json' && payload.source.sha256 === CATALOG_SOURCE.sourceSha256 &&
    payload.source.bytes === 49739166 && payload.source.schemaVersion === 1 && payload.source.locale === null,
    'catalog source provenance');
  exactKeys(payload.reference, ['descriptor', 'manifestSha256', 'indexSha256'], 'catalog source reference');
  exactKeys(payload.reference.descriptor, MANIFEST_KEYS, 'catalog source descriptor');
  check(MANIFEST_KEYS.every((key) => payload.reference.descriptor[key] === reference.descriptor[key]) &&
    payload.reference.manifestSha256 === reference.resources.manifest.sha256 &&
    payload.reference.indexSha256 === reference.resources.index.sha256, 'catalog source reference mismatch');
  check(Array.isArray(payload.cards) && payload.cards.length === reference.counts.cards, 'catalog source card count');
  const cards = new Map();
  let previous = null;
  let galleryCount = 0;
  for (const card of payload.cards) {
    check(card && typeof card === 'object' && !Array.isArray(card) &&
      Object.keys(card).every((key) => CARD_SOURCE_KEYS.has(key)), 'catalog source card fields');
    const cid = catalogCardId(card.id);
    check(cid !== null && (previous === null || idLess(previous, cid)), 'catalog source card ordering');
    const primary = reference.resolve(cid);
    check(primary.match === 'primary' && primary.canonicalId === cid, 'catalog source primary');
    check(['name', 'type', 'frameType', 'desc', 'race'].every((key) => typeof card[key] === 'string') &&
      CARD_SOURCE_FRAMES.has(card.frameType), 'catalog source raw strings');
    const token = card.frameType === 'token';
    check(reference.tokenStatus(cid) === (token ? 'token' : 'nonToken') &&
      (card.type.toLowerCase() === 'token') === token, 'catalog source token owner');
    for (const key of ['atk', 'def', 'level', 'scale', 'linkval']) {
      check(!Object.hasOwn(card, key) || card[key] === null || Number.isSafeInteger(card[key]), 'catalog source stat');
    }
    check(!Object.hasOwn(card, 'attribute') || card.attribute === null || typeof card.attribute === 'string', 'catalog source attribute');
    for (const key of ['pend_desc', 'monster_desc']) {
      check(!Object.hasOwn(card, key) || typeof card[key] === 'string', 'catalog source pendulum text');
    }
    for (const key of ['typeline', 'linkmarkers']) {
      if (Object.hasOwn(card, key)) {
        check(Array.isArray(card[key]) && card[key].every((word) => typeof word === 'string'), 'catalog source literal markers');
        freeze(card[key]);
      }
    }
    check(Array.isArray(card.card_images) && card.card_images.length > 0, 'catalog source gallery');
    const seen = new Set();
    for (const image of card.card_images) {
      exactKeys(image, GALLERY_KEYS, 'catalog source artwork');
      const iid = catalogCardId(image.id);
      check(iid !== null && !seen.has(iid) && reference.artwork(cid, iid) === iid &&
        GALLERY_KEYS.slice(1).every((key) => catalogArtworkAddress(image[key])), 'catalog source artwork ownership/address');
      seen.add(iid);
      freeze(image);
    }
    check(seen.has(cid), 'catalog source primary artwork');
    galleryCount += seen.size;
    freeze(card.card_images);
    cards.set(cid, freeze(card));
    previous = cid;
  }
  check(galleryCount === reference.counts.cards + reference.counts.aliases, 'catalog source complete gallery count');
  return cards;
}

// The result supplies actual raw source fields, never the mapper's inferred
// defaults. Token stats, missing pendulum split text and missing base fields
// therefore remain typed refusals until a separately verified source supplies them.
function missingCatalogFields(card) {
  const missing = ['name', 'type', 'race'].filter((key) => card[key].length === 0);
  if (['spell', 'trap', 'skill'].includes(card.frameType)) return missing;
  if (!CARD_SOURCE_ATTRIBUTE.has(card.attribute)) missing.push('attribute');
  if (!isInt(card.atk, -1, Number.MAX_SAFE_INTEGER)) missing.push('atk');
  if (card.frameType === 'link') {
    if (!isInt(card.linkval, 1, 8)) missing.push('linkval');
    if (!Array.isArray(card.linkmarkers) || card.linkmarkers.length !== card.linkval ||
        new Set(card.linkmarkers).size !== card.linkmarkers.length ||
        !card.linkmarkers.every((marker) => CARD_SOURCE_LINK_MARKERS.has(marker))) missing.push('linkmarkers');
  } else {
    if (!isInt(card.level, 0, Number.MAX_SAFE_INTEGER)) missing.push('level');
    if (!isInt(card.def, -1, Number.MAX_SAFE_INTEGER)) missing.push('def');
  }
  if (card.frameType !== 'token' && (!Array.isArray(card.typeline) || !card.typeline.length)) missing.push('typeline');
  if (card.frameType.endsWith('_pendulum')) {
    if (!isInt(card.scale, 0, Number.MAX_SAFE_INTEGER)) missing.push('scale');
    for (const key of ['pend_desc', 'monster_desc']) {
      if (!Object.hasOwn(card, key)) missing.push(key);
    }
  }
  return missing;
}

/** Open exact companion bytes against the genuine, currently loaded C02 view.
 * The source catalogue has no declared locale. Text provenance stays with the
 * checked archive. This method performs no resource acquisition or state publication.
 */
export async function openCatalogSource({ reference, bytes } = {}) {
  const captured = currentCatalogReference(reference);
  let raw;
  try {
    // Keep the hashed and parsed bytes identical even for a caller's mutable input.
    raw = new Uint8Array(toBytes(bytes, 'catalog source'));
  } catch {
    catalogFail('source-invalid');
  }
  if (raw.length !== CATALOG_SOURCE.bytes || await sha256Hex(raw) !== CATALOG_SOURCE.sha256) {
    catalogFail('source-digest-mismatch');
  }
  currentCatalogReference(reference, captured);
  let payload, cards;
  try {
    payload = parseStrictJson(decodeUtf8(raw, UNAVAILABLE.INDEX), UNAVAILABLE.INDEX);
    cards = validateCatalogSource(payload, reference);
  } catch (error) {
    catalogFail('source-invalid', error.detail ?? String(error));
  }
  currentCatalogReference(reference, captured);
  const provenance = freeze({ datasetId: payload.datasetId, version: payload.datasetVersion,
    asOf: payload.asOf, resource: freeze({ path: CATALOG_SOURCE.path, sha256: CATALOG_SOURCE.sha256, bytes: raw.length }),
    source: freeze({ ...payload.source }), referenceDescriptor: reference.descriptor,
    referenceResources: reference.resources });

  function lookup({ canonicalId, artworkId } = {}) {
    currentCatalogReference(reference, captured);
    if (typeof canonicalId !== 'string' || !ID_RE.test(canonicalId)) catalogFail('card-identity-unavailable');
    const cardJson = cards.get(canonicalId);
    if (!cardJson) catalogFail('card-identity-unavailable', canonicalId);
    if (typeof artworkId !== 'string' || !ID_RE.test(artworkId) || reference.artwork(canonicalId, artworkId) !== artworkId) {
      catalogFail('artwork-identity-unavailable', artworkId ?? null);
    }
    const artIndex = cardJson.card_images.findIndex((image) => String(image.id) === artworkId);
    if (artIndex < 0) catalogFail('artwork-identity-unavailable', artworkId);
    const missing = missingCatalogFields(cardJson);
    if (missing.length) catalogFail('card-fields-missing', freeze({ canonicalId, fields: freeze(missing) }));
    const selected = cardJson.card_images[artIndex];
    return freeze({ reference, provenance, cardJson, canonicalId, artworkId, artIndex,
      selected, address: selected.image_url_cropped || selected.image_url });
  }

  /** Bind raw name/current text to a checked restored C06 source row. Locale
   * is retained from the checked archive; this catalogue does not assert it.
   * No history/manual text, set-number guess, alternate image or translation
   * can stand in for the stored current source strings.
   */
  function lookupRestored({ canonicalId, artworkId, current, literalBase, requestedLocale } = {}) {
    const result = lookup({ canonicalId, artworkId });
    const locales = ['en', 'it', 'fr', 'de', 'pt'];
    if (!current || !locales.includes(requestedLocale) || !locales.includes(current.locale) ||
        !['ok', 'untranslated', 'lookup-error'].includes(current.status) ||
        (current.status === 'ok' && current.locale !== requestedLocale) ||
        (current.status === 'untranslated' && current.locale === requestedLocale)) {
      catalogFail('current-locale-unavailable');
    }
    const { cardJson } = result;
    const pendulum = cardJson.frameType.endsWith('_pendulum');
    if (literalBase?.name !== cardJson.name || current.desc !== (pendulum ? cardJson.monster_desc : cardJson.desc) ||
        current.pendDesc !== (pendulum ? cardJson.pend_desc : '')) {
      catalogFail('current-text-mismatch', canonicalId);
    }
    return freeze({ ...result, textLocale: freeze({ cardId: canonicalId, requestedLocale,
      locale: current.locale, status: current.status }), localeProvenance: 'checked-current-text-match' });
  }

  return freeze({ reference, provenance, lookup, lookupRestored,
    isCurrent: () => getReferenceState() === captured && getReferenceState().view === reference });
}

