/**
 * Edison Pre-Errata Text Registry
 * Loads ./edison_errata.json and provides localized pre-errata text overrides by card ID.
 */

const ERRATA_URL = './edison_errata.json';

let errataMap = {};
let loadPromise = null;

export function initEdisonErrata() {
  if (loadPromise) return loadPromise;

  loadPromise = (async () => {
    try {
      const res = await fetch(ERRATA_URL, { cache: 'no-store' });
      if (!res.ok) return errataMap;
      const data = await res.json();
      if (data && typeof data === 'object') {
        errataMap = data;
      }
    } catch (err) {
      console.warn('[Errata] Unable to load edison_errata.json:', err);
    }
    return errataMap;
  })();

  return loadPromise;
}

/**
 * Returns pre-errata override fields (e.g. { desc }) if present for the card ID, or null.
 */
export function getEdisonErrataOverride(cardId, lang = 'it') {
  const entry = errataMap[String(cardId)];
  if (!entry || !entry.desc) return null;
  const desc = entry.desc[lang] ?? null;
  if (!desc) return null;
  return { desc };
}


// =============================================================================================
// C06 v1 · historical wording (P12). Everything below is new; the two S1 exports above are unchanged until
// the app switches its callers.
//
// Two packaged registries, each opened as one immutable, digest-checked view:
//   pf-edison  edison_errata.json  {sourceKey: {desc: {locale: text}, name?}}   -> source 'edison'
//   pf-goat    goat_errata.json    {schema: 1, rows: [{canonicalId, source, locale, desc, evidenceId}]}
//                                                                               -> source 'goat-ocg' | 'goat-tcg'
// Identity is C02's: every source key is resolved through the C02 view's resolve() (primary first, then a unique
// artwork alias), never by arithmetic, and a row is stored under its canonical ID. A pack that fails any check is
// rejected whole; nothing partial is ever returned.
//
// Pure part (no fetch, no DOM): openEdisonPack, openGoatPack, selectHistory, effectiveText, effectiveLiteral,
// resolveTextRow. Loader part: loadHistoryPacks, retryHistoryPack, getHistoryState, onHistoryChange.
// =============================================================================================

export const TEXT_MODES = Object.freeze(['none', 'edison', 'goat']);
export const HISTORY_SOURCES = Object.freeze(['edison', 'goat-ocg', 'goat-tcg']);
export const TEXT_LOCALES = Object.freeze(['en', 'it', 'fr', 'de', 'pt']);
export const HISTORY_REASONS = Object.freeze([
  'ocg-unavailable',
  'identity-unresolved',
  'data-unavailable',
  'translation-missing',
  'history-unavailable',
  'not-applicable',
]);
export const CURRENT_STATUSES = Object.freeze(['ok', 'untranslated', 'lookup-error', 'local']);
/** Pack ID -> packaged file (relative to the app root). */
export const PACK_IDS = Object.freeze({ 'pf-edison': 'edison_errata.json', 'pf-goat': 'goat_errata.json' });
/** Pack ID -> the history sources it can supply. */
export const PACK_SOURCES = Object.freeze({
  'pf-edison': Object.freeze(['edison']),
  'pf-goat': Object.freeze(['goat-ocg', 'goat-tcg']),
});

/** Stable, locale-independent reasons a pack is unavailable (distinct from the per-card HISTORY_REASONS). */
export const PACK_UNAVAILABLE = Object.freeze({
  FETCH: 'fetch-failed',
  UNDECLARED: 'undeclared',
  DECLARATION: 'declaration-invalid',
  DIGEST: 'digest-mismatch',
  ENCODING: 'not-utf8',
  JSON: 'json-invalid',
  SCHEMA: 'schema-invalid',
  UNRESOLVED: 'unresolved-key',
  AMBIGUOUS: 'ambiguous-key',
  DUPLICATE: 'duplicate-identity',
  DROPPED: 'rows-dropped',
});

export class HistoryDataError extends Error {
  constructor(reason, detail) {
    super(`history data unavailable: ${reason}${detail ? ` (${detail})` : ''}`);
    this.name = 'HistoryDataError';
    this.reason = reason;
    this.detail = detail || null;
  }
}

const packFail = (reason, detail) => {
  throw new HistoryDataError(reason, detail);
};

// ---------------------------------------------------------------------------------------------
// Bytes: strict UTF-8, strict JSON (duplicate members rejected), SHA-256

function decodeUtf8(bytes) {
  if (bytes.length >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) packFail(PACK_UNAVAILABLE.ENCODING, 'byte order mark');
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    return packFail(PACK_UNAVAILABLE.ENCODING, 'not UTF-8');
  }
}

/** RFC 8259 JSON parser that rejects duplicate members instead of collapsing them. */
function parseStrictJson(text) {
  let i = 0;
  const n = text.length;
  const err = (msg) => packFail(PACK_UNAVAILABLE.JSON, `${msg} at ${i}`);
  const ws = () => {
    while (i < n) {
      const c = text.charCodeAt(i);
      if (c === 0x20 || c === 0x0a || c === 0x0d || c === 0x09) i++;
      else break;
    }
  };
  const ESC = { '"': '"', '\\': '\\', '/': '/', b: '\b', f: '\f', n: '\n', r: '\r', t: '\t' };
  const str = () => {
    i++;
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
          if (!(e in ESC)) err('bad escape');
          out += ESC[e];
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
    if (!text.startsWith(word, i)) err('unexpected token');
    i += word.length;
    return value;
  };
  const value = (depth) => {
    if (depth > 32) err('nesting too deep');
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
        if (seen.has(key)) err(`duplicate member "${key}"`);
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

const SHA_K = [
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
];

/** Plain SHA-256 for contexts without crypto.subtle (an http address that is not localhost). */
function sha256Plain(bytes) {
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
      const t1 = (hh + S1 + ch + SHA_K[t] + w[t]) >>> 0;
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
  return sha256Plain(bytes);
}

function toBytes(value) {
  if (value instanceof Uint8Array) return value;
  if (value instanceof ArrayBuffer) return new Uint8Array(value);
  if (ArrayBuffer.isView(value)) return new Uint8Array(value.buffer, value.byteOffset, value.byteLength);
  return packFail(PACK_UNAVAILABLE.ENCODING, 'pack must be bytes');
}

// ---------------------------------------------------------------------------------------------
// Pack validation

const SHA256_RE = /^[0-9a-f]{64}$/;
const SOURCE_KEY_RE = /^[0-9]{1,12}$/;
const CANONICAL_RE = /^[1-9][0-9]{0,9}$/;
const EVIDENCE_ID_RE = /^[^#\u0000-\u001f\s]+$/;
const VERSION_RE = /^[^\u0000-\u001f\s]{1,128}$/;

const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const isText = (v) => typeof v === 'string' && v.trim().length > 0;

function exactKeys(obj, keys, what) {
  if (!isObject(obj)) packFail(PACK_UNAVAILABLE.SCHEMA, `${what}: expected object`);
  const own = Object.keys(obj);
  if (own.length !== keys.length || !keys.every((k) => Object.hasOwn(obj, k))) {
    packFail(PACK_UNAVAILABLE.SCHEMA, `${what}: keys must be exactly ${keys.join(', ')}`);
  }
}

function checkOptions(opts, kind) {
  if (!isObject(opts)) throw new TypeError(`${kind}: options required`);
  if (typeof opts.resolve !== 'function') throw new TypeError(`${kind}: options.resolve (the C02 resolve) required`);
  if (typeof opts.version !== 'string' || !VERSION_RE.test(opts.version)) throw new TypeError(`${kind}: options.version must be a nonempty string without spaces`);
  if (typeof opts.sha256 !== 'string' || !SHA256_RE.test(opts.sha256)) throw new TypeError(`${kind}: options.sha256 must be 64 lowercase hex digits`);
}

const rowKey = (canonicalId, source, locale) => `${canonicalId}\u0000${source}\u0000${locale}`;

/** Freeze a validated list of rows into a pack view. `rows` entries carry the seven C06 history fields. */
function makeView(datasetId, version, sha256, rows, provenance) {
  const byKey = new Map();
  const byCard = new Map();
  const byEvidence = new Map();
  for (const row of rows) {
    byKey.set(rowKey(row.canonicalId, row.source, row.locale), row);
    if (!byCard.has(row.canonicalId)) byCard.set(row.canonicalId, []);
    byCard.get(row.canonicalId).push(row);
    byEvidence.set(row.evidenceId, row);
  }
  const history = (row) =>
    Object.freeze({
      source: row.source,
      locale: row.locale,
      desc: row.desc,
      pendDesc: '',
      evidenceId: row.evidenceId,
      datasetId,
      version,
    });
  const frozen = new Map([...byKey].map(([k, row]) => [k, history(row)]));
  const frozenById = new Map([...byEvidence].map(([id, row]) => [id, history(row)]));
  const evidenceRows = new Map([...byEvidence].map(([id, row]) => [id, Object.freeze({
    canonicalId: row.canonicalId, source: row.source, locale: row.locale, desc: row.desc, pendDesc: '',
  })]));
  return Object.freeze({
    datasetId,
    version,
    sha256,
    size: rows.length,
    sources: PACK_SOURCES[datasetId],
    /** The C06 history pair for this identity, source and locale, or null. */
    find: (canonicalId, source, locale) => frozen.get(rowKey(canonicalId, source, locale)) || null,
    /** True when this identity has a row for any of `sources` in any locale (callers ask after a same-locale miss). */
    hasOtherLocale: (canonicalId, sources) => (byCard.get(canonicalId) || []).some((row) => sources.includes(row.source)),
    /** The reviewed row an evidence ID names (for the integrity check of a recorded history), or null. */
    byEvidenceId: (evidenceId) => frozenById.get(evidenceId) || null,
    /** Identity and wording for P13's synchronous C06 integrity check. */
    byEvidence: (evidenceId) => evidenceRows.get(evidenceId) || null,
    /** Pack-specific provenance of an evidence ID (Edison: the original source key), or null. */
    provenance: (evidenceId) => provenance.get(evidenceId) || null,
  });
}

async function openPack(bytesIn, opts, kind, build) {
  checkOptions(opts, kind);
  const bytes = toBytes(bytesIn);
  const digest = await sha256Hex(bytes);
  if (digest !== opts.sha256) packFail(PACK_UNAVAILABLE.DIGEST, `${kind} ${digest}`);
  const data = parseStrictJson(decodeUtf8(bytes));
  return build(data);
}

/**
 * Open edison_errata.json (pf-edison). Every source key is resolved through C02 (primary first, then a unique
 * artwork alias); every description is kept. Evidence ID: `edison-<sourceKey>-<locale>`, the key retained as provenance.
 */
function parseEdisonPack(bytes, opts, opener) {
  return opener(bytes, opts, 'openEdisonPack', (data) => {
    // The existing Edison revision is immutable, including all 124 descriptions. A
    // rehashed partial file must not be accepted under its original version label.
    if (opts.version === 's1-f21784cd' && opts.sha256 !== 'f21784cd9b50c3670b7be34c57b952319876e1c1455e4c9eb44fd4f63dc28877') {
      packFail(PACK_UNAVAILABLE.DIGEST, 'pf-edison version s1-f21784cd');
    }
    if (!isObject(data)) packFail(PACK_UNAVAILABLE.SCHEMA, 'expected an object of source keys');
    const rows = [];
    const provenance = new Map();
    const seen = new Set();
    let expected = 0;
    for (const key of Object.keys(data)) {
      const entry = data[key];
      if (!SOURCE_KEY_RE.test(key)) packFail(PACK_UNAVAILABLE.SCHEMA, `source key ${JSON.stringify(key)}`);
      if (!isObject(entry) || !isObject(entry.desc) || Object.keys(entry.desc).length === 0) packFail(PACK_UNAVAILABLE.SCHEMA, `${key}: desc required`);
      for (const extra of Object.keys(entry)) if (extra !== 'desc' && extra !== 'name') packFail(PACK_UNAVAILABLE.SCHEMA, `${key}: unexpected member "${extra}"`);
      if (Object.hasOwn(entry, 'name') && typeof entry.name !== 'string') packFail(PACK_UNAVAILABLE.SCHEMA, `${key}: name must be text`);
      const id = opts.resolve(key);
      if (!id || id.canonicalId == null) {
        packFail(id && id.match === 'ambiguous' ? PACK_UNAVAILABLE.AMBIGUOUS : PACK_UNAVAILABLE.UNRESOLVED, key);
      }
      if (!CANONICAL_RE.test(id.canonicalId) || (id.match !== 'primary' && id.match !== 'alias')) packFail(PACK_UNAVAILABLE.UNRESOLVED, key);
      for (const locale of Object.keys(entry.desc)) {
        expected++;
        if (!TEXT_LOCALES.includes(locale)) packFail(PACK_UNAVAILABLE.SCHEMA, `${key}: locale ${JSON.stringify(locale)}`);
        const desc = entry.desc[locale];
        if (!isText(desc)) packFail(PACK_UNAVAILABLE.SCHEMA, `${key}/${locale}: description must be nonempty text`);
        const k = rowKey(id.canonicalId, 'edison', locale);
        if (seen.has(k)) packFail(PACK_UNAVAILABLE.DUPLICATE, `${id.canonicalId}/${locale} (source key ${key})`);
        seen.add(k);
        const evidenceId = `edison-${key}-${locale}`;
        rows.push({ canonicalId: id.canonicalId, source: 'edison', locale, desc, evidenceId });
        provenance.set(evidenceId, Object.freeze({ sourceKey: key, match: id.match }));
      }
    }
    if (rows.length !== expected) packFail(PACK_UNAVAILABLE.DROPPED, `${rows.length} of ${expected}`);
    return makeView('pf-edison', opts.version, opts.sha256, rows, provenance);
  });
}

/**
 * Open goat_errata.json (pf-goat): `{schema: 1, rows: [{canonicalId, source, locale, desc, evidenceId}]}`, approved rows
 * only. canonicalId must be a C02 primary. One row per identity, source and locale; evidence IDs unique.
 */
function parseGoatPack(bytes, opts, opener) {
  return opener(bytes, opts, 'openGoatPack', (data) => {
    exactKeys(data, ['schema', 'rows'], 'pack');
    if (data.schema !== 1) packFail(PACK_UNAVAILABLE.SCHEMA, `schema ${JSON.stringify(data.schema)}`);
    if (!Array.isArray(data.rows)) packFail(PACK_UNAVAILABLE.SCHEMA, 'rows: expected array');
    const rows = [];
    const seen = new Set();
    const evidence = new Set();
    data.rows.forEach((r, n) => {
      const what = `rows[${n}]`;
      exactKeys(r, ['canonicalId', 'source', 'locale', 'desc', 'evidenceId'], what);
      if (typeof r.canonicalId !== 'string' || !CANONICAL_RE.test(r.canonicalId)) packFail(PACK_UNAVAILABLE.SCHEMA, `${what}.canonicalId`);
      if (r.source !== 'goat-ocg' && r.source !== 'goat-tcg') packFail(PACK_UNAVAILABLE.SCHEMA, `${what}.source`);
      if (!TEXT_LOCALES.includes(r.locale)) packFail(PACK_UNAVAILABLE.SCHEMA, `${what}.locale`);
      if (!isText(r.desc)) packFail(PACK_UNAVAILABLE.SCHEMA, `${what}.desc must be nonempty text`);
      if (typeof r.evidenceId !== 'string' || !EVIDENCE_ID_RE.test(r.evidenceId)) packFail(PACK_UNAVAILABLE.SCHEMA, `${what}.evidenceId`);
      const id = opts.resolve(r.canonicalId);
      if (!id || id.match !== 'primary' || id.canonicalId !== r.canonicalId) {
        packFail(id && id.match === 'ambiguous' ? PACK_UNAVAILABLE.AMBIGUOUS : PACK_UNAVAILABLE.UNRESOLVED, `${what}.canonicalId ${r.canonicalId} is not a C02 primary`);
      }
      const k = rowKey(r.canonicalId, r.source, r.locale);
      if (seen.has(k)) packFail(PACK_UNAVAILABLE.DUPLICATE, `${what}: ${r.canonicalId}/${r.source}/${r.locale}`);
      seen.add(k);
      if (evidence.has(r.evidenceId)) packFail(PACK_UNAVAILABLE.DUPLICATE, `${what}: evidenceId ${r.evidenceId}`);
      evidence.add(r.evidenceId);
      rows.push({ canonicalId: r.canonicalId, source: r.source, locale: r.locale, desc: r.desc, evidenceId: r.evidenceId });
    });
    return makeView('pf-goat', opts.version, opts.sha256, rows, new Map());
  });
}

/** Browser loaders retain their asynchronous digest-checked interface. */
export function openEdisonPack(bytes, opts) {
  return parseEdisonPack(bytes, opts, openPack);
}

export function openGoatPack(bytes, opts) {
  return parseGoatPack(bytes, opts, openPack);
}

/**
 * Open installed bytes synchronously for C03/C06 project validation. P13 normally supplies
 * already verified bytes; when a digest is supplied, compare it before exposing any rows.
 */
export function openHistoryPack(datasetId, bytesIn, opts = {}) {
  if (datasetId !== 'pf-edison' && datasetId !== 'pf-goat') throw new RangeError(`unknown history pack ${JSON.stringify(datasetId)}`);
  const bytes = toBytes(bytesIn);
  const digest = sha256Plain(bytes);
  if (opts.sha256 != null && opts.sha256 !== digest) packFail(PACK_UNAVAILABLE.DIGEST, `${datasetId} ${digest}`);
  const options = { ...opts, sha256: digest };
  const openVerified = (input, args, kind, build) => {
    checkOptions(args, kind);
    return build(parseStrictJson(decodeUtf8(input)));
  };
  return datasetId === 'pf-edison'
    ? parseEdisonPack(bytes, options, openVerified)
    : parseGoatPack(bytes, options, openVerified);
}

// ---------------------------------------------------------------------------------------------
// Selection and effective text (C06 priority)

const MISS_NONE = Object.freeze({ history: null, reason: null });

/**
 * Select the historical pair for one catalog identity. `packs` is `{edison, goat}`, each an opened view or null
 * (null = the pack failed or is invalid; pending packs are the caller's to hold back). Returns `{history, reason}`.
 *
 * Mode none: nothing. Edison tries Edison only. GOAT tries verified OCG, then verified TCG, in the requested locale
 * only (a TCG hit reports `ocg-unavailable`) and never Edison. With no hit the reason is, in priority order,
 * identity-unresolved, data-unavailable, translation-missing (verified only in other locales), history-unavailable.
 * A non-catalog origin has no history and reports not-applicable.
 */
export function selectHistory({ mode, origin, canonicalId, locale, packs } = {}) {
  if (!TEXT_MODES.includes(mode)) throw new RangeError(`selectHistory: mode ${JSON.stringify(mode)}`);
  if (typeof origin !== 'string' || origin.length === 0) throw new TypeError('selectHistory: origin required');
  if (!TEXT_LOCALES.includes(locale)) throw new RangeError(`selectHistory: locale ${JSON.stringify(locale)}`);
  if (origin !== 'catalog') return Object.freeze({ history: null, reason: 'not-applicable' });
  if (mode === 'none') return MISS_NONE;
  const view = mode === 'edison' ? packs?.edison : packs?.goat;
  const sources = mode === 'edison' ? PACK_SOURCES['pf-edison'] : PACK_SOURCES['pf-goat'];
  const miss = (reason) => Object.freeze({ history: null, reason });
  if (typeof canonicalId !== 'string' || !CANONICAL_RE.test(canonicalId)) return miss('identity-unresolved');
  if (view == null) return miss('data-unavailable');
  if (typeof view.find !== 'function' || typeof view.hasOtherLocale !== 'function') throw new TypeError('selectHistory: packs must be opened views');
  for (let n = 0; n < sources.length; n++) {
    const history = view.find(canonicalId, sources[n], locale);
    if (history) return Object.freeze({ history, reason: n === 0 ? null : 'ocg-unavailable' });
  }
  return miss(view.hasOtherLocale(canonicalId, sources) ? 'translation-missing' : 'history-unavailable');
}

const hasOwn = (o, k) => o != null && Object.hasOwn(o, k);

/**
 * The effective effect strings of a C06 row. An own `manual` key wins, including "" and text equal to the base;
 * otherwise `history ?? current` for that box. `from` names the layer each string came from.
 */
export function effectiveText(row) {
  if (!isObject(row) || !isObject(row.current)) throw new TypeError('effectiveText: a C06 row is required');
  const manual = row.manual == null ? {} : row.manual;
  const pick = (key) => {
    if (hasOwn(manual, key)) {
      if (typeof manual[key] !== 'string') throw new TypeError(`effectiveText: manual.${key} must be a string`);
      return [manual[key], 'manual'];
    }
    if (row.history) return [row.history[key], 'history'];
    return [row.current[key], 'current'];
  };
  const [desc, descFrom] = pick('desc');
  const [pendDesc, pendFrom] = pick('pendDesc');
  return Object.freeze({ desc, pendDesc, from: Object.freeze({ desc: descFrom, pendDesc: pendFrom }) });
}

/** The effective literal name and type line (C06 clarification A): an own manual key wins, otherwise the generated original. */
export function effectiveLiteral(row) {
  if (!isObject(row)) throw new TypeError('effectiveLiteral: a C06 row is required');
  const base = row.literal?.base ?? { name: '', typeLine: '' };
  const manual = row.literal?.manual ?? {};
  const pick = (key) => {
    if (hasOwn(manual, key)) {
      if (typeof manual[key] !== 'string') throw new TypeError(`effectiveLiteral: manual.${key} must be a string`);
      return [manual[key], 'manual'];
    }
    return [base[key] ?? '', 'base'];
  };
  const [name, nameFrom] = pick('name');
  const [typeLine, typeFrom] = pick('typeLine');
  return Object.freeze({ name, typeLine, from: Object.freeze({ name: nameFrom, typeLine: typeFrom }) });
}

/**
 * Build one frozen C06 v1 row: mode = choice ?? globalMode, one history selection, the pinned current pair and the
 * sparse manual overrides (copied, never merged into the base). `current` is `{locale, status, desc, pendDesc}`;
 * `literal` (optional) is `{base: {name, typeLine}, manual: {}}`.
 */
export function resolveTextRow({ editGroupId, choice = null, globalMode, requestedLocale, current, manual = {}, literal, origin, canonicalId, packs } = {}) {
  if (typeof editGroupId !== 'string' || editGroupId.length === 0) throw new TypeError('resolveTextRow: editGroupId required');
  if (choice !== null && !TEXT_MODES.includes(choice)) throw new RangeError(`resolveTextRow: choice ${JSON.stringify(choice)}`);
  if (!TEXT_MODES.includes(globalMode)) throw new RangeError(`resolveTextRow: globalMode ${JSON.stringify(globalMode)}`);
  if (!TEXT_LOCALES.includes(requestedLocale)) throw new RangeError(`resolveTextRow: requestedLocale ${JSON.stringify(requestedLocale)}`);
  if (!isObject(current) || !CURRENT_STATUSES.includes(current.status) || typeof current.desc !== 'string' || typeof current.pendDesc !== 'string') {
    throw new TypeError('resolveTextRow: current must be {locale, status, desc, pendDesc}');
  }
  if (current.status === 'local' ? current.locale !== null : !TEXT_LOCALES.includes(current.locale)) throw new RangeError('resolveTextRow: current.locale does not fit its status');
  if (current.status === 'ok' && current.locale !== requestedLocale) throw new RangeError('resolveTextRow: an ok current text must be in the requested locale');
  if (!isObject(manual) || Object.keys(manual).some((k) => (k !== 'desc' && k !== 'pendDesc') || typeof manual[k] !== 'string')) {
    throw new TypeError('resolveTextRow: manual allows only string desc and pendDesc');
  }
  const { history, reason } = selectHistory({ mode: choice ?? globalMode, origin, canonicalId, locale: requestedLocale, packs });
  const row = {
    editGroupId,
    choice,
    requestedLocale,
    current: Object.freeze({ locale: current.locale, status: current.status, desc: current.desc, pendDesc: current.pendDesc }),
    history,
    reason,
    manual: Object.freeze({ ...manual }),
  };
  if (literal !== undefined) {
    const base = literal?.base;
    const lm = literal?.manual ?? {};
    if (!isObject(base) || typeof base.name !== 'string' || typeof base.typeLine !== 'string') throw new TypeError('resolveTextRow: literal.base must be {name, typeLine}');
    if (!isObject(lm) || Object.keys(lm).some((k) => (k !== 'name' && k !== 'typeLine') || typeof lm[k] !== 'string')) throw new TypeError('resolveTextRow: literal.manual allows only string name and typeLine');
    row.literal = Object.freeze({ base: Object.freeze({ name: base.name, typeLine: base.typeLine }), manual: Object.freeze({ ...lm }) });
  }
  return Object.freeze(row);
}

// ---------------------------------------------------------------------------------------------
// Loader: one shared load per pack, packs independent, newest attempt wins, a failure is never cached

const frozen = (o) => Object.freeze(o);
const IDLE = frozen({ state: 'idle', view: null, reason: null, detail: null });
const slots = new Map(Object.keys(PACK_IDS).map((id) => [id, {
  generation: 0, pending: null, state: IDLE, resolve: null, tagged: null,
}]));
const historyListeners = new Set();
const deliveries = [];
let delivering = false;

function slotOf(id) {
  const slot = slots.get(id);
  if (!slot) throw new RangeError(`unknown history pack ${JSON.stringify(id)}`);
  return slot;
}

function publishPack(id, next, terminalOwner = null) {
  const slot = slotOf(id);
  slot.state = frozen(next);
  // Record the very object installed for this terminal result, before any synchronous
  // listener can retry or observe. A mismatch fails closed by leaving terminalState null.
  const receipt = terminalOwner?.receipt;
  if (terminalOwner && slot.tagged === terminalOwner && terminalOwner.generation === slot.generation &&
      receipt && (receipt.state === 'ready' || receipt.state === 'unavailable') &&
      slot.state.state === receipt.state && slot.state.view === receipt.view &&
      slot.state.reason === receipt.reason && slot.state.detail === receipt.detail) {
    terminalOwner.terminalState = slot.state;
  }
  deliveries.push(frozen({ id, ...slot.state }));
  if (delivering) return;
  delivering = true;
  try {
    while (deliveries.length) {
      const published = deliveries.shift();
      for (const fn of [...historyListeners]) {
        try {
          fn(published);
        } catch {
          // one listener's failure must not block another consumer
        }
      }
    }
  } finally {
    delivering = false;
  }
}

const APP_ROOT = new URL('../', import.meta.url);

async function fetchPackBytes(url, what) {
  let res;
  try {
    res = await fetch(url, { cache: 'no-cache', credentials: 'same-origin', redirect: 'error' });
  } catch (e) {
    return packFail(PACK_UNAVAILABLE.FETCH, `${what}: ${e && e.message ? e.message : 'network error'}`);
  }
  if (!res.ok) packFail(PACK_UNAVAILABLE.FETCH, `${what}: HTTP ${res.status}`);
  try {
    return new Uint8Array(await res.arrayBuffer());
  } catch (e) {
    return packFail(PACK_UNAVAILABLE.FETCH, `${what}: ${e && e.message ? e.message : 'interrupted'}`);
  }
}

/** The installed declaration of one pack: `{version, sha256, path}` from assets/runtime-resources.json. */
async function readDeclaration(id, tracked = null) {
  const bytes = await fetchPackBytes(new URL('assets/runtime-resources.json', APP_ROOT), 'runtime-resources.json');
  let declarationSha256 = null;
  if (tracked) {
    declarationSha256 = await sha256Hex(bytes);
    if (declarationSha256 !== tracked.context.expected.declarationSha256) {
      packFail(PACK_UNAVAILABLE.DIGEST, 'runtime-resources.json');
    }
  }
  let doc;
  try {
    doc = parseStrictJson(decodeUtf8(bytes));
  } catch (e) {
    return packFail(PACK_UNAVAILABLE.DECLARATION, e && e.detail ? e.detail : 'unreadable');
  }
  const list = isObject(doc) && doc.version === 1 && Array.isArray(doc.resources) ? doc.resources : null;
  if (!list) packFail(PACK_UNAVAILABLE.DECLARATION, 'expected version 1 and resources array');
  const entries = list.filter((r) => isObject(r) && r.kind === 'data' && r.id === id);
  if (entries.length === 0) packFail(PACK_UNAVAILABLE.UNDECLARED, id);
  if (entries.length !== 1) packFail(PACK_UNAVAILABLE.DECLARATION, `${id}: duplicate declaration`);
  const entry = entries[0];
  const file = Array.isArray(entry.files) && entry.files.length === 1 ? entry.files[0] : null;
  if (typeof entry.version !== 'string' || !VERSION_RE.test(entry.version) || !isObject(file) || typeof file.sha256 !== 'string' || !SHA256_RE.test(file.sha256)) {
    packFail(PACK_UNAVAILABLE.DECLARATION, `${id}: version and one file with a SHA-256 required`);
  }
  if (file.path !== PACK_IDS[id]) packFail(PACK_UNAVAILABLE.DECLARATION, `${id}: unexpected path`);
  const decl = { version: entry.version, sha256: file.sha256, path: file.path };
  if (tracked) {
    const expected = tracked.context.expected;
    if (decl.version !== expected.version || decl.sha256 !== expected.sha256 || decl.path !== expected.path) {
      packFail(PACK_UNAVAILABLE.DECLARATION, `${id}: declaration does not match independent expectation`);
    }
    // Only this branch has hashed the actual declaration against the independent pin,
    // parsed its schema and matched its exact dataset entry. No field is copied from
    // the expectation as an observed fact before that verification succeeds.
    if (!tracked.receipt) tracked.verifiedDeclaration = frozen({
      declarationSha256, datasetId: id, version: decl.version, path: decl.path, declaredFileSha256: decl.sha256,
    });
  }
  return decl;
}

export class HistoryReceiptError extends Error {
  constructor(code) { super(`history receipt: ${code}`); this.name = 'HistoryReceiptError'; this.code = code; }
}

function receiptContext(id, { reference, expected } = {}) {
  slotOf(id);
  const d = reference?.descriptor;
  if (!Object.isFrozen(reference) || !Object.isFrozen(d) || typeof reference?.resolve !== 'function' ||
      d?.contract !== 'C02' || d.version !== 1 || d.datasetId !== 'pf-reference' ||
      typeof d.datasetVersion !== 'string' || !VERSION_RE.test(d.datasetVersion) ||
      typeof d.asOf !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(d.asOf) ||
      typeof d.sha256 !== 'string' || !SHA256_RE.test(d.sha256)) {
    throw new HistoryReceiptError('reference-unverified');
  }
  if (!isObject(expected) || expected.path !== PACK_IDS[id] ||
      typeof expected.version !== 'string' || !VERSION_RE.test(expected.version) ||
      typeof expected.sha256 !== 'string' || !SHA256_RE.test(expected.sha256) ||
      typeof expected.declarationSha256 !== 'string' || !SHA256_RE.test(expected.declarationSha256)) {
    throw new HistoryReceiptError('expectation-unavailable');
  }
  return frozen({
    reference, resolve: reference.resolve,
    descriptor: frozen({ contract: d.contract, version: d.version, datasetId: d.datasetId,
      datasetVersion: d.datasetVersion, asOf: d.asOf, sha256: d.sha256 }),
    expected: frozen({ datasetId: id, path: expected.path, version: expected.version,
      sha256: expected.sha256, declarationSha256: expected.declarationSha256 }),
  });
}

function sameReceiptContext(a, b) {
  // Exact view identity is intentionally conservative; equal descriptors on separately
  // opened views require a future owner-reviewed revalidation path, not silent reuse.
  if (!a || !b || a.reference !== b.reference || a.resolve !== b.resolve) return false;
  for (const key of ['contract', 'version', 'datasetId', 'datasetVersion', 'asOf', 'sha256']) {
    if (a.descriptor[key] !== b.descriptor[key]) return false;
  }
  for (const key of ['datasetId', 'path', 'version', 'sha256', 'declarationSha256']) {
    if (a.expected[key] !== b.expected[key]) return false;
  }
  return true;
}

const receiptHandleOwners = new WeakMap();

function makeTrackedAttempt(id, generation, context) {
  let finish;
  const completion = new Promise((resolve) => { finish = resolve; });
  return { id, generation, context, completion, finish, receipt: null,
    verifiedDeclaration: null, verifiedFile: null, terminalState: null };
}

function settleTracked(tracked, state, view, reason, detail) {
  if (!tracked || tracked.receipt) return;
  // Snapshot before listener delivery; promise handlers run after this synchronous stack.
  const receipt = frozen({
    datasetId: tracked.id, attemptGeneration: tracked.generation, state, view, reason, detail,
    reference: tracked.context.reference, referenceDescriptor: tracked.context.descriptor,
    expected: tracked.context.expected,
    verifiedDeclaration: tracked.verifiedDeclaration, verifiedFile: tracked.verifiedFile,
  });
  tracked.receipt = receipt;
  tracked.finish(receipt);
}

function receiptHandle(tracked, kind) {
  const handle = frozen({ kind, datasetId: tracked.id, attemptGeneration: tracked.generation,
    reference: tracked.context.reference, referenceDescriptor: tracked.context.descriptor,
    expected: tracked.context.expected, completion: tracked.completion });
  receiptHandleOwners.set(handle, tracked);
  return handle;
}

function attemptPack(id, context = null) {
  const slot = slotOf(id);
  // Never issue a tagged generation that can repeat due to Number precision.
  // Legacy behavior is unchanged; the active host must roll back this refusal.
  if (context && (!Number.isSafeInteger(slot.generation) || slot.generation >= Number.MAX_SAFE_INTEGER)) {
    throw new HistoryReceiptError('generation-exhausted');
  }
  if (slot.tagged && !slot.tagged.receipt) {
    settleTracked(slot.tagged, 'superseded', null, 'superseded', null);
  }
  const mine = ++slot.generation;
  const resolve = context ? context.resolve : slot.resolve;
  const tracked = context ? makeTrackedAttempt(id, mine, context) : null;
  slot.tagged = tracked;
  const handle = tracked ? receiptHandle(tracked, 'start') : null;
  const run = (async () => {
    const decl = await readDeclaration(id, tracked);
    // A superseded tagged attempt must not initiate a new file fetch after losing ownership.
    if (tracked?.receipt) throw new HistoryReceiptError('superseded');
    const bytes = await fetchPackBytes(new URL(decl.path, APP_ROOT), decl.path);
    if (tracked) {
      const fileSha256 = await sha256Hex(bytes);
      if (fileSha256 !== decl.sha256) packFail(PACK_UNAVAILABLE.DIGEST, `${id}: file`);
      if (!tracked.receipt) tracked.verifiedFile = frozen({ path: decl.path, sha256: fileSha256 });
      if (tracked.receipt) throw new HistoryReceiptError('superseded');
    }
    const open = id === 'pf-edison' ? openEdisonPack : openGoatPack;
    return open(bytes, { resolve, version: decl.version, sha256: decl.sha256 });
  })();
  const settled = run.then(
    (view) => {
      if (mine !== slot.generation) return slot.pending;
      settleTracked(tracked, 'ready', view, null, null);
      publishPack(id, { state: 'ready', view, reason: null, detail: null }, tracked);
      return slot.state;
    },
    (error) => {
      if (mine !== slot.generation) return slot.pending;
      const known = error instanceof HistoryDataError;
      const reason = known ? error.reason : PACK_UNAVAILABLE.SCHEMA;
      const detail = known ? error.detail : String(error);
      settleTracked(tracked, 'unavailable', null, reason, detail);
      if (slot.state.state !== 'ready') {
        publishPack(id, { state: 'unavailable', view: null, reason, detail }, tracked);
      }
      return slot.state;
    },
  );
  slot.pending = settled;
  if (slot.state.state !== 'loading' && slot.state.state !== 'ready') publishPack(id, { state: 'loading', view: null, reason: null, detail: null });
  return tracked ? { handle, legacyPromise: settled } : settled;
}

export function beginHistorySlotReceipt(id, { operation, reference, expected } = {}) {
  if (operation !== 'observe' && operation !== 'retry') throw new HistoryReceiptError('operation');
  const slot = slotOf(id);
  const context = receiptContext(id, { reference, expected });
  const tagged = slot.tagged;
  if (slot.state.state === 'ready') {
    if (!tagged?.receipt || tagged.receipt.state !== 'ready' ||
        tagged.receipt.view !== slot.state.view || !sameReceiptContext(tagged.context, context)) {
      throw new HistoryReceiptError('ready-context-incompatible');
    }
    return receiptHandle(tagged, 'ready-reuse');
  }
  if (slot.state.state === 'loading') {
    if (!tagged || tagged.receipt || !sameReceiptContext(tagged.context, context)) {
      throw new HistoryReceiptError('loading-context-incompatible');
    }
    if (operation === 'observe') return receiptHandle(tagged, 'join');
  }
  if (operation === 'observe' && slot.state.state === 'unavailable') {
    if (!tagged?.receipt || tagged.receipt.state !== 'unavailable' ||
        !sameReceiptContext(tagged.context, context)) {
      throw new HistoryReceiptError('unavailable-context-incompatible');
    }
    return receiptHandle(tagged, 'unavailable-observation');
  }
  // The host has registered its current group intents and pending gate before calling.
  // Promise completion is deferred to a microtask even if a reentrant listener
  // supersedes this attempt before this function returns its locally captured handle.
  slot.resolve = context.resolve;
  return attemptPack(id, context).handle;
}

export function isCurrentHistoryReceipt(handle, receipt) {
  // WeakMap lookup first: unregistered, copied, forged or non-object handles fail closed
  // without reading their properties. Genuine handles are frozen own data objects.
  const tracked = receiptHandleOwners.get(handle);
  if (!tracked || !receipt || tracked.receipt !== receipt) return false;
  const slot = slots.get(tracked.id);
  if (!slot || slot.tagged !== tracked || slot.generation !== tracked.generation ||
      tracked.terminalState === null || slot.state !== tracked.terminalState) return false;
  if (handle.datasetId !== tracked.id || handle.attemptGeneration !== tracked.generation ||
      handle.reference !== tracked.context.reference ||
      handle.referenceDescriptor !== tracked.context.descriptor ||
      handle.expected !== tracked.context.expected || handle.completion !== tracked.completion) return false;
  if (receipt.datasetId !== tracked.id || receipt.attemptGeneration !== tracked.generation ||
      receipt.reference !== tracked.context.reference ||
      receipt.referenceDescriptor !== tracked.context.descriptor || receipt.expected !== tracked.context.expected) return false;
  if (receipt.state !== 'ready' && receipt.state !== 'unavailable') return false;
  return slot.state.state === receipt.state && slot.state.view === receipt.view &&
    slot.state.reason === receipt.reason && slot.state.detail === receipt.detail &&
    (receipt.state !== 'ready' || receipt.view !== null) &&
    (receipt.state !== 'unavailable' || receipt.view === null);
}

function requireResolve(resolve) {
  if (typeof resolve !== 'function') throw new TypeError('history packs need the C02 resolve function');
  return resolve;
}

/**
 * Load both packs once; they are independent, so one failing never blocks the other. Resolves to getHistoryState()
 * after both settle (it does not reject). A pack that already failed is not refetched here: call retryHistoryPack.
 * `resolve` is the C02 view's resolve; it is remembered for retries.
 */
export function loadHistoryPacks({ resolve } = {}) {
  requireResolve(resolve);
  const jobs = [];
  for (const [id, slot] of slots) {
    slot.resolve = resolve;
    if (slot.state.state === 'idle') jobs.push(attemptPack(id));
    else if (slot.state.state === 'loading' && slot.pending) jobs.push(slot.pending);
  }
  return Promise.all(jobs).then(() => getHistoryState());
}

/**
 * Explicit local retry of one pack. A ready pack is never replaced; while loading, the new attempt supersedes the
 * older one and only the newest publishes. Resolves to that pack's final state (it does not reject).
 */
export function retryHistoryPack(id, { resolve } = {}) {
  const slot = slotOf(id);
  if (resolve !== undefined) slot.resolve = requireResolve(resolve);
  if (slot.state.state === 'ready') return Promise.resolve(slot.state);
  requireResolve(slot.resolve);
  return attemptPack(id);
}

/** `{ 'pf-edison': {state, view, reason, detail}, 'pf-goat': {...} }`; state is idle | loading | ready | unavailable. */
export function getHistoryState() {
  return frozen(Object.fromEntries([...slots].map(([id, slot]) => [id, slot.state])));
}

/** Listener receives `{id, state, view, reason, detail}` for every transition, once and in order. Returns an unsubscribe. */
export function onHistoryChange(listener) {
  historyListeners.add(listener);
  return () => historyListeners.delete(listener);
}
