/**
 * Historical card text (C06 v1, clarification A): the errata mode setting, each edit group's
 * choice of historical source, its manual effect text and the record a project keeps of them.
 *
 * js/errata.js loads the packaged history packs (pf-edison, pf-goat) and picks a row's history.
 * This module holds what C06 says about a row: its fields, how a choice, a manual edit, a field
 * Reset, Inherit and Split change it, how the old Edison settings become the errata mode, and the
 * check a project's text record passes before it opens (P13 calls it as the 'text' validator).
 *
 * A row, one per C01 edit group:
 *   { editGroupId, choice, requestedLocale, current, history, reason, manual, literal? }
 * choice is null (inherit the global mode) or a mode; current is the generated text before
 * history and edits; history is null or one approved pack row in the requested locale; manual
 * holds only the effect boxes the user typed (an own key wins, even "" or text equal to the base).
 * The optional literal part keeps the generated name and type line and their manual overrides.
 */

import { t } from './i18n.js';
import { TEXT_MODES, TEXT_LOCALES, CURRENT_STATUSES, PACK_IDS, PACK_SOURCES, openHistoryPack } from './errata.js';
import { KINDS } from './deck_state.js';

export { TEXT_MODES, TEXT_LOCALES, CURRENT_STATUSES };
export const DEFAULT_MODE = 'edison';
// The pack each historical source comes from
export const SOURCE_DATASETS = Object.freeze({ edison: 'pf-edison', 'goat-ocg': 'pf-goat', 'goat-tcg': 'pf-goat' });
// The sources each mode can select, in the order it tries them
export const MODE_SOURCES = Object.freeze({ none: Object.freeze([]), edison: PACK_SOURCES['pf-edison'], goat: PACK_SOURCES['pf-goat'] });
// Why a catalog row in Edison or GOAT has no history, in the order they take precedence
export const MISSING_REASONS = Object.freeze(['identity-unresolved', 'data-unavailable', 'translation-missing', 'history-unavailable']);
export const MANUAL_KEYS = Object.freeze(['desc', 'pendDesc']);
export const LITERAL_KEYS = Object.freeze(['name', 'typeLine']);

// The settings: the radio group that holds the mode, and the checkbox it replaces
export const ERRATA_MODE_SETTING = 'errata-mode';
export const LEGACY_ERRATA_SETTING = 'edison-errata-toggle';

const ROW_FIELDS = ['editGroupId', 'choice', 'requestedLocale', 'current', 'history', 'reason', 'manual'];
const CURRENT_FIELDS = ['locale', 'status', 'desc', 'pendDesc'];
const HISTORY_FIELDS = ['source', 'locale', 'desc', 'pendDesc', 'evidenceId', 'datasetId', 'version'];

const isRecord = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const isString = (v) => typeof v === 'string';
const isId = (v) => isString(v) && v.length > 0;
const own = (o, k) => Object.prototype.hasOwnProperty.call(o, k);

// ---------------------------------------------------------------------------------------------
// Settings

/**
 * The errata mode a saved settings copy (gprx_settings) selects, read before the defaults are
 * merged. A valid errata-mode wins; otherwise the old checkbox, strictly: true is Edison, false is
 * No errata, absent is the default (Edison). An invalid stored value is reported as warning and
 * the valid old value or the default is used.
 * @returns {{ mode: string, warning: null | 'invalid-mode' | 'invalid-legacy' }}
 */
export function errataModeOf(stored) {
  if (!isRecord(stored)) return { mode: DEFAULT_MODE, warning: null };
  let warning = null;
  if (own(stored, ERRATA_MODE_SETTING)) {
    if (TEXT_MODES.includes(stored[ERRATA_MODE_SETTING])) return { mode: stored[ERRATA_MODE_SETTING], warning: null };
    warning = 'invalid-mode';
  }
  if (own(stored, LEGACY_ERRATA_SETTING)) {
    const legacy = stored[LEGACY_ERRATA_SETTING];
    if (legacy === true) return { mode: 'edison', warning };
    if (legacy === false) return { mode: 'none', warning };
    warning ??= 'invalid-legacy';
  }
  return { mode: DEFAULT_MODE, warning };
}

/**
 * The saved settings with the errata mode in its new key and the old key gone, so the next
 * successful settings write keeps only the new one. Other values are kept as they are.
 */
export function migrateErrataSettings(stored) {
  if (!isRecord(stored)) return stored;
  const { mode } = errataModeOf(stored);
  const { [LEGACY_ERRATA_SETTING]: _legacy, ...rest } = stored;
  return { ...rest, [ERRATA_MODE_SETTING]: mode };
}

/** A tile's old Edison choice (true, false, null or absent) as a C06 choice. */
export function legacyChoiceOf(useEdisonErrata) {
  if (useEdisonErrata === true) return 'edison';
  if (useEdisonErrata === false) return 'none';
  return null;
}

// ---------------------------------------------------------------------------------------------
// Rows

/** The mode a row asks for: its own choice, else the global mode. */
export function requestedModeOf(row, globalMode) {
  return row.choice ?? globalMode;
}

/** The base an effect box shows without a manual edit: the history, else the current text. */
export function baseTextOf(row) {
  const base = row.history ?? row.current;
  return { desc: base.desc, pendDesc: base.pendDesc };
}

/**
 * The text each effect box prints and where it comes from: its own manual key, else the history,
 * else the current text. An own key wins even when it is "" or equal to the base.
 * @returns {{ desc: string, pendDesc: string, from: { desc: string, pendDesc: string } }}
 */
export function effectiveTextOf(row) {
  const out = { from: {} };
  for (const key of MANUAL_KEYS) {
    if (own(row.manual, key)) {
      out[key] = row.manual[key];
      out.from[key] = 'manual';
    } else {
      out[key] = (row.history ?? row.current)[key];
      out.from[key] = row.history ? 'history' : 'current';
    }
  }
  return out;
}

/** The literal name and type line a row prints: own manual key, else the generated original. */
export function literalTextOf(row) {
  const base = row.literal?.base ?? { name: '', typeLine: '' };
  const manual = row.literal?.manual ?? {};
  return Object.fromEntries(LITERAL_KEYS.map((key) => [key, own(manual, key) ? manual[key] : base[key]]));
}

function freezeRow(row) {
  const out = {
    editGroupId: row.editGroupId,
    choice: row.choice,
    requestedLocale: row.requestedLocale,
    current: Object.freeze({ ...row.current }),
    history: row.history ? Object.freeze({ ...row.history }) : null,
    reason: row.reason,
    manual: Object.freeze({ ...row.manual }),
  };
  if (row.literal) {
    out.literal = Object.freeze({
      base: Object.freeze({ ...row.literal.base }),
      manual: Object.freeze({ ...row.literal.manual }),
    });
  }
  return Object.freeze(out);
}

/** A row with these fields changed (frozen; the given row is left as it is). */
export function withRow(row, changes) {
  return freezeRow({ ...row, ...changes });
}

/** The row with one effect box typed by the user (kept even when equal to the base). */
export function withManual(row, key, value) {
  if (!MANUAL_KEYS.includes(key) || !isString(value)) throw new TypeError(`Bad manual text ${key}`);
  return withRow(row, { manual: { ...row.manual, [key]: value } });
}

/** Field Reset: the row without that box's manual key, so it shows the latest selected base. */
export function withoutManual(row, key) {
  const { [key]: _gone, ...rest } = row.manual;
  return withRow(row, { manual: rest });
}

/** The whole editor's Reset all: no manual text or literal overrides; the source choice stays. */
export function withoutAllManual(row) {
  const changes = { manual: {} };
  if (row.literal) changes.literal = { base: row.literal.base, manual: {} };
  return withRow(row, changes);
}

/** The row with a manual name or type line (or, with value undefined, that override reset). */
export function withLiteral(row, key, value) {
  if (!LITERAL_KEYS.includes(key)) throw new TypeError(`Bad literal field ${key}`);
  const base = row.literal?.base ?? { name: '', typeLine: '' };
  const manual = { ...(row.literal?.manual ?? {}) };
  if (value === undefined) delete manual[key];
  else if (isString(value)) manual[key] = value;
  else throw new TypeError(`Bad literal text ${key}`);
  return withRow(row, { literal: { base, manual } });
}

/** Split: a deep copy of the row for the new group, inheritance choice included. */
export function splitRow(row, editGroupId) {
  if (!isId(editGroupId)) throw new TypeError('Bad edit group');
  return withRow(row, { editGroupId });
}

/** Whether the literal part must be kept (C06 clarification A): an original or an override exists. */
export function needsLiteral(row) {
  if (!row.literal) return false;
  const { base, manual } = row.literal;
  return base.name !== '' || base.typeLine !== '' || Object.keys(manual).length > 0;
}

/** A row as the project's text record keeps it (C06 v1). */
export function recordRowOf(row) {
  const out = {
    editGroupId: row.editGroupId,
    choice: row.choice,
    requestedLocale: row.requestedLocale,
    current: { ...row.current },
    history: row.history ? { ...row.history } : null,
    reason: row.reason,
    manual: { ...row.manual },
  };
  if (needsLiteral(row)) out.literal = { base: { ...row.literal.base }, manual: { ...row.literal.manual } };
  return out;
}

/** The project's text record (records.text.data) for rows in the deck's group order. */
export function textRecordOf(globalMode, rows) {
  return { globalMode, byEdit: rows.map(recordRowOf) };
}

// ---------------------------------------------------------------------------------------------
// The project check (P13 'text' validator)

/**
 * The project's text record check (P13 'text' validator): validate(data, ctx) → [{ path, reason,
 * editGroupId? }], synchronous. P13 calls it after verifying the required installed files, with
 * ctx = { owners, deck, reference, mode, language, datasets }: language is the project's content
 * language (records.settings), datasets maps a dataset ID to
 * { version, files: Map path → bytes, digests: Map path → sha256 }
 * of the hash-verified installed packs and reference is the verified C02 view.
 *
 * openPack(datasetId, bytes, { resolve, version, sha256 }) opens one pack synchronously (js/errata.js)
 * or throws. For a check of fixed values, packs ({ datasetId: view | null }) and language can be
 * given instead of read from ctx.
 *
 * It checks the fields and their agreement (mode, source, locale, reason, origin) and compares a
 * recorded history with the installed row its evidence ID names: changed text, another card,
 * locale or source, or another version is refused. It never looks anything up to repair a row: a
 * recorded absence opens as recorded, even when a lookup would find history now.
 */
export function createTextValidator({ openPack = null, packs = null, language = null } = {}) {
  return function validateText(data, ctx = {}) {
    const problems = [];
    const bad = (path, reason, editGroupId) => {
      problems.push(editGroupId ? { path, reason, editGroupId } : { path, reason });
      return false;
    };
    if (!isRecord(data) || !TEXT_MODES.includes(data.globalMode) || !Array.isArray(data.byEdit)) {
      bad('data', 'invalid');
      return problems;
    }
    const views = packs ?? packsOf(ctx, openPack, bad);
    const lang = language ?? ctx.language ?? null;
    data.byEdit.forEach((row, i) => checkRow(row, `data.byEdit[${i}]`, data.globalMode, ctx.owners, views, lang, ctx.reference, bad));
    return problems;
  };
}

export const validateTextRecord = createTextValidator({ openPack: openHistoryPack });

// The packs a project's rows name, opened from the verified installed bytes P13 hands over. A pack
// that does not open is reported once and counts as unavailable for every row that names it.
function packsOf(ctx, openPack, bad) {
  const views = {};
  const datasets = ctx.datasets instanceof Map ? ctx.datasets : new Map();
  for (const datasetId of new Set(Object.values(SOURCE_DATASETS))) {
    const installed = datasets.get(datasetId);
    if (!installed) continue;
    const path = PACK_IDS[datasetId];
    const files = installed.files;
    const sha256 = installed.digests instanceof Map ? installed.digests.get(path) : undefined;
    if (typeof openPack !== 'function' || !(files instanceof Map) || files.size !== 1 ||
        !files.has(path) || typeof sha256 !== 'string') {
      views[datasetId] = null;
      bad('data', 'pack-unavailable');
      continue;
    }
    try {
      const view = openPack(datasetId, files.get(path), { resolve: ctx.reference?.resolve, version: installed.version, sha256 });
      if (view?.datasetId !== datasetId || view.version !== installed.version || view.sha256 !== sha256) {
        throw new Error('Incompatible history pack');
      }
      views[datasetId] = view;
    } catch {
      views[datasetId] = null;
      bad('data', 'pack-invalid');
    }
  }
  return views;
}

function exactKeys(value, required, optional = []) {
  if (!isRecord(value)) return false;
  const keys = Object.keys(value);
  return required.every((k) => own(value, k)) && keys.every((k) => required.includes(k) || optional.includes(k));
}

function checkStrings(value, keys) {
  return keys.every((k) => isString(value[k]));
}

function currentLocaleMatches(current, requestedLocale) {
  if (current.status === 'local') return current.locale === null;
  if (current.status === 'ok') return current.locale === requestedLocale;
  return TEXT_LOCALES.includes(current.locale) &&
    (current.status === 'lookup-error' || current.locale !== requestedLocale);
}

function usableCurrent(current, requestedLocale, origin) {
  const generated = origin === 'catalog' || origin === 'catalogToken';
  return KINDS.includes(origin) && isRecord(current) && CURRENT_STATUSES.includes(current.status) &&
    checkStrings(current, ['desc', 'pendDesc']) && currentLocaleMatches(current, requestedLocale) &&
    generated !== (current.status === 'local');
}

function checkRow(row, path, globalMode, owners, packs, language, reference, bad) {
  const id = isRecord(row) ? row.editGroupId : undefined;
  if (!exactKeys(row, ROW_FIELDS, ['literal'])) return bad(path, 'fields', id);
  if (!(row.choice === null || TEXT_MODES.includes(row.choice))) return bad(`${path}.choice`, 'value', id);
  if (!TEXT_LOCALES.includes(row.requestedLocale)) return bad(`${path}.requestedLocale`, 'value', id);
  if (language !== null && row.requestedLocale !== language) return bad(`${path}.requestedLocale`, 'locale', id);

  // The current text: its own locale and status
  const current = row.current;
  if (!exactKeys(current, CURRENT_FIELDS) || !checkStrings(current, ['desc', 'pendDesc'])) return bad(`${path}.current`, 'fields', id);
  if (!CURRENT_STATUSES.includes(current.status)) return bad(`${path}.current.status`, 'value', id);
  if (!currentLocaleMatches(current, row.requestedLocale)) return bad(`${path}.current.locale`, 'locale', id);

  // Manual text: only the two effect boxes, as strings
  if (!isRecord(row.manual) || !Object.keys(row.manual).every((k) => MANUAL_KEYS.includes(k) && isString(row.manual[k]))) {
    return bad(`${path}.manual`, 'fields', id);
  }
  if (own(row, 'literal')) {
    const literal = row.literal;
    if (!exactKeys(literal, ['base', 'manual']) || !exactKeys(literal.base, LITERAL_KEYS) || !checkStrings(literal.base, LITERAL_KEYS)) {
      return bad(`${path}.literal`, 'fields', id);
    }
    if (!isRecord(literal.manual) || !Object.keys(literal.manual).every((k) => LITERAL_KEYS.includes(k) && isString(literal.manual[k]))) {
      return bad(`${path}.literal.manual`, 'fields', id);
    }
  }

  // The group's origin decides whether history applies at all: catalog cards only (a catalog
  // Token has generated text but no history); locally made cards have authored text
  const group = owners?.groups?.get(row.editGroupId);
  if (!group) return bad(`${path}.editGroupId`, 'dangling', id);
  const catalog = group.kind === 'catalog';
  const generated = group.kind === 'catalog' || group.kind === 'catalogToken';
  if (generated === (current.status === 'local')) return bad(`${path}.current.status`, 'origin', id);
  const mode = requestedModeOf(row, globalMode);
  if (!catalog) {
    if (row.history !== null || row.reason !== 'not-applicable') return bad(`${path}.reason`, 'origin', id);
    return true;
  }
  if (mode === 'none') {
    if (row.history !== null || row.reason !== null) return bad(`${path}.reason`, 'mode', id);
    return true;
  }
  if (row.history === null) {
    if (!MISSING_REASONS.includes(row.reason)) return bad(`${path}.reason`, 'value', id);
    // C01 can retain a claimed primary that the verified C02 view cannot resolve.
    const claim = group.canonicalId;
    const lookup = claim !== null && reference ? reference.resolve(claim) : null;
    const resolved = claim !== null && (!reference || (lookup?.match === 'primary' && lookup.canonicalId === claim));
    if ((!resolved) !== (row.reason === 'identity-unresolved')) return bad(`${path}.reason`, 'identity', id);
    return true;
  }
  return checkHistory(row, path, mode, group, packs, bad);
}

function checkHistory(row, path, mode, group, packs, bad) {
  const id = row.editGroupId;
  const history = row.history;
  const at = `${path}.history`;
  if (!exactKeys(history, HISTORY_FIELDS) || !checkStrings(history, ['desc', 'pendDesc'])) return bad(at, 'fields', id);
  if (!MODE_SOURCES[mode].includes(history.source)) return bad(`${at}.source`, 'mode', id);
  if (history.datasetId !== SOURCE_DATASETS[history.source]) return bad(`${at}.datasetId`, 'source', id);
  if (history.locale !== row.requestedLocale) return bad(`${at}.locale`, 'locale', id);
  if (!isId(history.evidenceId) || !isId(history.version)) return bad(at, 'value', id);
  const expected = history.source === 'goat-tcg' ? 'ocg-unavailable' : null;
  if (row.reason !== expected) return bad(`${path}.reason`, 'source', id);
  if (group.canonicalId === null) return bad(at, 'identity', id);

  // The installed pack must be the recorded version and hold exactly this text for this card
  const pack = packs[history.datasetId] ?? null;
  if (!pack) return bad(at, 'data-unavailable', id);
  if (pack.datasetId !== history.datasetId) return bad(`${at}.datasetId`, 'source', id);
  if (pack.version !== history.version) return bad(`${at}.version`, 'version', id);
  const entry = pack.byEvidence(history.evidenceId);
  if (!entry) return bad(`${at}.evidenceId`, 'evidence', id);
  if (entry.canonicalId !== group.canonicalId) return bad(`${at}.evidenceId`, 'identity', id);
  if (entry.source !== history.source || entry.locale !== history.locale) return bad(`${at}.evidenceId`, 'evidence', id);
  if (history.source === 'goat-tcg' && pack.find(group.canonicalId, 'goat-ocg', history.locale)) {
    return bad(`${at}.source`, 'priority', id);
  }
  if (entry.desc !== history.desc || entry.pendDesc !== history.pendDesc) return bad(at, 'text-integrity', id);
  return true;
}

// ---------------------------------------------------------------------------------------------
// The deck's text book: one source row per edit group, resolved once before edits

/**
 * The text rows of the live deck. A source row is a C06 row without the manual keys: the manual
 * effect text and the literal name and type line stay in the editor's edits for the group (see
 * composeRow), so a field Reset there shows this row's base again.
 *
 * deps.selectHistory({ mode, origin, canonicalId, locale, packs }) → { history, reason } is
 * js/errata.js's pure choice. deps.packs() gives { edison, goat }: a ready pack view, null for a
 * failed or invalid pack, or undefined while it is still loading.
 *
 * Every change that settles publishes one new revision (onChange(revision)). While a needed pack
 * is loading or a language change is waiting for its card text, the committed rows stay as they
 * were, the book is pending and capture() refuses, so no export or project takes a half-changed
 * deck. A row restored from a project is frozen: it keeps its recorded history or absence until an
 * explicit action on it (its choice, the inherited global mode, the language or a retry).
 */
export function createHistoryBook({ selectHistory, packs, onChange = () => {}, receiptBroker = null, isActive = null, onObserverError = null }) {
  if (receiptBroker !== null) {
    if (typeof isActive !== 'function' || typeof onObserverError !== 'function' ||
        typeof receiptBroker.expected !== 'function' || typeof receiptBroker.request !== 'function' ||
        typeof receiptBroker.isCurrent !== 'function') {
      throw new TypeError('Receipt-aware text owner needs a verified broker and lifecycle fence');
    }
    return createReceiptAwareHistoryBook({ selectHistory, receiptBroker, isActive, onChange, onObserverError });
  }
  let globalMode = DEFAULT_MODE;
  let locale = TEXT_LOCALES[0];
  let revision = 0;
  // A language change waiting for its card text: only the newest one may commit (A → B → A too)
  let localeTicket = 0;
  let localePending = false;
  // groupId → { row, origin, canonicalId, frozen, waiting }
  const entries = new Map();
  // Changes to choices, modes and locale may wait on different packs. Publish the entire
  // resolved set together; the displayed rows retain the previous committed interpretation.
  let committed = { globalMode, locale, rows: new Map() };

  const packsNow = () => {
    const p = packs();
    return { edison: p.edison, goat: p.goat };
  };
  // A pack the mode needs that is still loading
  const waitsFor = (mode, origin, p) =>
    origin === 'catalog' &&
    ((mode === 'edison' && p.edison === undefined) || (mode === 'goat' && p.goat === undefined));

  function resolveEntry(entry, p, requestedLocale = locale) {
    const mode = entry.row.choice ?? globalMode;
    if (waitsFor(mode, entry.origin, p)) return { waiting: true };
    const { history, reason } = selectHistory({
      mode,
      origin: entry.origin,
      canonicalId: entry.canonicalId,
      locale: requestedLocale,
      packs: { edison: p.edison ?? null, goat: p.goat ?? null },
    });
    return { waiting: false, row: withRow(entry.row, { requestedLocale, history, reason }) };
  }

  function publish() {
    if (isPending()) {
      onChange(revision);
      return;
    }
    committed = { globalMode, locale, rows: new Map([...entries].map(([id, entry]) => [id, entry.row])) };
    revision += 1;
    onChange(revision);
  }

  /** Re-resolves the entries that pass the filter; frozen ones only when the action is explicit. */
  function reresolve(filter, { explicit = false } = {}) {
    const p = packsNow();
    let changed = false;
    for (const entry of entries.values()) {
      if (!filter(entry)) continue;
      if (entry.frozen && !explicit) continue;
      if (explicit) entry.frozen = false;
      const out = resolveEntry(entry, p);
      changed = true;
      if (out.waiting) {
        entry.waiting = true;
        continue;
      }
      entry.waiting = false;
      entry.frozen = false;
      entry.row = out.row;
    }
    return changed;
  }

  const isPending = () => localePending || [...entries.values()].some((e) => e.waiting);

  return {
    get revision() {
      return revision;
    },
    get globalMode() {
      return committed.globalMode;
    },
    get locale() {
      return committed.locale;
    },
    /** Pending while a needed pack loads or a language change waits: no capture then. */
    get pending() {
      return isPending();
    },

    /** The source row of a group, or null (for a group not in the book). */
    rowOf(editGroupId) {
      return entries.has(editGroupId) ? committed.rows.get(editGroupId) ?? null : null;
    },

    /** Startup: the global mode and language before any row exists (no revision). */
    configure({ mode, language }) {
      if (entries.size > 0 || localePending) throw new Error('Configure before adding text groups');
      if (TEXT_MODES.includes(mode)) globalMode = mode;
      if (TEXT_LOCALES.includes(language)) locale = language;
      committed = { globalMode, locale, rows: new Map() };
    },

    /**
     * Adds a group's row (a new tile or one that came back): its origin, catalog identity, current
     * text and choice. A group already in the book keeps its row; use setCurrent for new text.
     */
    addGroup(editGroupId, { origin, canonicalId = null, current, choice = null }) {
      if (entries.has(editGroupId)) return committed.rows.get(editGroupId) ?? null;
      if (!isId(editGroupId) || !(choice === null || TEXT_MODES.includes(choice)) ||
          !usableCurrent(current, locale, origin)) throw new TypeError('Invalid text group base');
      const row = freezeRow({ editGroupId, choice, requestedLocale: locale, current, history: null, reason: null, manual: {} });
      const entry = { row, origin, canonicalId, frozen: false, waiting: false };
      entries.set(editGroupId, entry);
      const out = resolveEntry(entry, packsNow());
      if (out.waiting) entry.waiting = true;
      else entry.row = out.row;
      publish();
      return committed.rows.get(editGroupId) ?? null;
    },

    /** A group that left the deck. */
    dropGroup(editGroupId) {
      if (entries.delete(editGroupId)) publish();
    },

    /** Split saved: the new group starts as a deep copy of the old one's row, choice included. */
    splitGroup(fromGroupId, toGroupId) {
      const from = entries.get(fromGroupId);
      if (!from || entries.has(toGroupId)) throw new Error(`Bad split ${fromGroupId} → ${toGroupId}`);
      entries.set(toGroupId, { ...from, row: splitRow(from.row, toGroupId) });
      publish();
    },

    /** The tile's own choice (null = inherit). Explicit, so a frozen row is resolved again. */
    setChoice(editGroupId, choice) {
      if (!(choice === null || TEXT_MODES.includes(choice))) throw new TypeError(`Bad choice ${choice}`);
      const entry = entries.get(editGroupId);
      if (!entry) return;
      entry.row = withRow(entry.row, { choice });
      entry.frozen = false;
      const out = resolveEntry(entry, packsNow());
      entry.waiting = out.waiting;
      if (!out.waiting) entry.row = out.row;
      publish();
    },

    /** The global mode: rows that inherit follow it; explicit choices stay. */
    setGlobalMode(mode) {
      if (!TEXT_MODES.includes(mode) || mode === globalMode) return;
      globalMode = mode;
      reresolve((e) => e.row.choice === null, { explicit: true });
      publish();
    },

    /**
     * A language change starts: returns the ticket its card text must bring back. The committed
     * rows stay until commitLocale with the newest ticket; an older ticket commits nothing.
     */
    beginLocale() {
      localeTicket += 1;
      localePending = true;
      onChange(revision);
      return localeTicket;
    },

    /**
     * Commits a language change. currents maps each group to its new current pair: the requested
     * language, or the text it kept with its actual locale and status (untranslated, lookup-error)
     * when the card service had none or failed. Returns false for an obsolete ticket.
     */
    commitLocale(ticket, language, currents) {
      if (!localePending || ticket !== localeTicket || !TEXT_LOCALES.includes(language)) return false;
      // A service failure must still supply the available pair and its actual-language
      // status. A missing generated pair cannot be relabelled as the new locale.
      for (const [id, entry] of entries) {
        const current = currents.get(id) ?? (entry.row.current.status === 'local' ? entry.row.current : null);
        if (!usableCurrent(current, language, entry.origin)) return false;
      }
      localePending = false;
      locale = language;
      const p = packsNow();
      for (const [id, entry] of entries) {
        const current = currents.get(id);
        if (current) entry.row = withRow(entry.row, { current });
        const out = resolveEntry(entry, p);
        entry.frozen = false;
        if (out.waiting) entry.waiting = true;
        else {
          entry.waiting = false;
          entry.row = out.row;
        }
      }
      publish();
      return true;
    },

    /** Abandons a pending language change (the old language stays committed). */
    cancelLocale(ticket) {
      if (localePending && ticket === localeTicket) {
        localePending = false;
        localeTicket += 1;
        publish();
      }
    },

    /** A group's generated text changed without a language change (a refreshed card). */
    setCurrent(editGroupId, current) {
      const entry = entries.get(editGroupId);
      if (!entry || entry.frozen) return;
      if (!usableCurrent(current, locale, entry.origin)) return;
      entry.row = withRow(entry.row, { current });
      publish();
    },

    /**
     * A pack settled (loaded, failed or retried). Rows waiting for it resolve now. After an
     * explicit retry rows using that pack resolve again too, including frozen fallbacks.
     */
    packsChanged({ retried = false, datasetId = null } = {}) {
      const changed = reresolve((e) => {
        if (e.waiting) return true;
        if (!retried || e.origin !== 'catalog') return false;
        const mode = requestedModeOf(e.row, globalMode);
        return mode !== 'none' && (datasetId === null || SOURCE_DATASETS[MODE_SOURCES[mode][0]] === datasetId);
      }, { explicit: retried });
      if (changed) publish();
    },

    /**
     * The committed rows, frozen, for an export or a project: null while pending (a capture must
     * wait or be refused, never take a half-changed deck).
     */
    capture() {
      if (isPending()) return null;
      return Object.freeze({
        revision,
        globalMode: committed.globalMode,
        locale: committed.locale,
        rows: new Map(committed.rows),
      });
    },

    /**
     * Replaces the book with a validated project's record (createTextValidator first): every row
     * frozen as recorded, with no lookup. origins maps each group to { origin, canonicalId }.
     */
    restore(data, origins, language) {
      entries.clear();
      globalMode = data.globalMode;
      if (TEXT_LOCALES.includes(language)) locale = language;
      localePending = false;
      localeTicket += 1;
      for (const row of data.byEdit) {
        const o = origins.get(row.editGroupId);
        const source = freezeRow({ ...row, manual: {}, literal: row.literal ? { base: row.literal.base, manual: {} } : undefined });
        entries.set(row.editGroupId, { row: source, origin: o.origin, canonicalId: o.canonicalId, frozen: true, waiting: false });
      }
      publish();
    },
  };
}

/**
 * Receipt-aware C06 book for a host-owned document root. The host supplies one immutable
 * receipt broker and an active-owner fence. Detached restore never dispatches a request.
 * The editor's sparse manual keys remain in the host's combined edits map.
 */
function createReceiptAwareHistoryBook({ selectHistory, receiptBroker, isActive, onChange, onObserverError }) {
  const lifetime = Symbol('text owner');
  let globalMode = DEFAULT_MODE;
  let locale = TEXT_LOCALES[0];
  let localeTicket = 0;
  let localeRequest = null;
  let revision = 0;
  let sourceEpoch = 0;
  let serial = 0;
  const entries = new Map();
  let committed = { globalMode, locale, rows: new Map(), sources: new Map() };

  const desiredLocale = () => localeRequest?.language ?? locale;
  const modeOf = (entry) => entry.choice ?? globalMode;
  const datasetOf = (entry) => {
    const mode = modeOf(entry);
    return entry.origin === 'catalog' && entry.canonicalId !== null && mode !== 'none'
      ? SOURCE_DATASETS[MODE_SOURCES[mode][0]] : null;
  };
  const isPending = () => localeRequest !== null || [...entries.values()].some((entry) => entry.intent !== null);

  function notify(status = null) {
    if (!isActive()) return;
    try {
      onChange(revision, status);
    } catch (error) {
      // The committed source book cannot be rolled back by a post-commit observer.
      try { onObserverError(error); } catch { /* report through the host */ }
    }
  }

  function publish(status = null) {
    sourceEpoch += 1;
    if (!isPending()) {
      const rows = new Map([...entries].map(([id, entry]) => [id, entry.row]));
      const changed = globalMode !== committed.globalMode || locale !== committed.locale ||
        rows.size !== committed.rows.size || [...rows].some(([id, row]) => committed.rows.get(id) !== row);
      if (changed) {
        const sources = new Map([...entries].map(([id, entry]) => [id, {
          incarnation: entry.incarnation, baseGeneration: entry.baseGeneration,
          origin: entry.origin, canonicalId: entry.canonicalId, frozen: entry.frozen,
          mode: modeOf(entry),
        }]));
        committed = { globalMode, locale, rows, sources };
        // A published split now has its own ordinary committed rollback source.
        for (const entry of entries.values()) entry.splitBaseline = null;
        revision += 1;
      }
    }
    notify(status);
  }

  function usableIdentity(origin, canonicalId) {
    return canonicalId === null || (['catalog', 'catalogToken'].includes(origin) &&
      typeof canonicalId === 'string' && /^[1-9][0-9]{0,9}$/.test(canonicalId));
  }

  function literalOf(base) {
    if (base == null) return undefined;
    if (!exactKeys(base, LITERAL_KEYS) || !checkStrings(base, LITERAL_KEYS)) throw new TypeError('Invalid generated literal base');
    return Object.freeze({ base: Object.freeze({ ...base }), manual: Object.freeze({}) });
  }

  function makeEntry({ row, origin, canonicalId, frozen = false }) {
    return {
      row, origin, canonicalId, frozen,
      choice: row.choice, current: row.current, literal: row.literal,
      incarnation: Symbol(row.editGroupId), generation: 0, baseGeneration: 0,
      intent: null, selectAfterCancel: false, splitBaseline: null,
    };
  }

  function retire(entry) {
    entry.intent?.batch?.targets.delete(entry.intent);
    entry.intent = null;
    entry.generation += 1;
  }

  function currentIntent(intent) {
    const entry = entries.get(intent.id);
    return isActive() && entry === intent.entry && entry.incarnation === intent.incarnation &&
      intent.lifetime === lifetime && entry.intent === intent && entry.generation === intent.generation && entry.baseGeneration === intent.baseGeneration &&
      entry.choice === intent.choice && modeOf(entry) === intent.mode && entry.origin === intent.origin &&
      entry.canonicalId === intent.canonicalId && localeTicket === intent.localeTicket && desiredLocale() === intent.locale &&
      datasetOf(entry) === intent.datasetId;
  }

  function register(entry, kind, batch) {
    retire(entry);
    const intent = Object.freeze({
      lifetime, serial: ++serial, id: entry.row.editGroupId, entry, incarnation: entry.incarnation,
      generation: entry.generation, baseGeneration: entry.baseGeneration, choice: entry.choice,
      mode: modeOf(entry), origin: entry.origin, canonicalId: entry.canonicalId,
      localeTicket, locale: desiredLocale(), datasetId: datasetOf(entry), kind, batch,
    });
    entry.intent = intent;
    batch?.targets.add(intent);
    return intent;
  }

  function newBatch(datasetId, retry) {
    let expected = null;
    try { expected = receiptBroker.expected(datasetId); } catch { /* local refusal before dispatch */ }
    return { datasetId, retry, expected, targets: new Set(), handle: null, result: null };
  }

  function refusal(reason, detail = null) {
    return { view: null, refused: true, reason, detail };
  }

  function sameExpected(actual, expected) {
    return actual != null && expected != null &&
      ['datasetId', 'version', 'path', 'sha256', 'declarationSha256'].every((key) => actual[key] === expected[key]);
  }

  function admission(batch) {
    if (batch === null) return { view: null, refused: false, reason: null, detail: null };
    const { expected, handle, result, datasetId } = batch;
    if (result === null) return null;
    if (result.error) return refusal('history-request-refused', result.error);
    const receipt = result.receipt;
    try {
      if (!expected || expected.datasetId !== datasetId || !handle || !receipt ||
          handle.datasetId !== datasetId || receipt.datasetId !== datasetId ||
          handle.attemptGeneration !== receipt.attemptGeneration ||
          (batch.retry && handle.kind !== 'start' && handle.kind !== 'ready-reuse') ||
          !sameExpected(handle.expected, expected) || !sameExpected(receipt.expected, expected) ||
          handle.reference !== receiptBroker.reference || receipt.reference !== handle.reference ||
          receipt.referenceDescriptor !== handle.referenceDescriptor ||
          !['contract', 'version', 'datasetId', 'datasetVersion', 'asOf', 'sha256'].every((key) =>
            receipt.referenceDescriptor?.[key] === receiptBroker.reference.descriptor[key]) ||
          !receiptBroker.isCurrent(handle, receipt)) {
        return refusal('history-receipt-refused');
      }
      const declaration = receipt.verifiedDeclaration;
      const file = receipt.verifiedFile;
      const declarationVerified = declaration != null && declaration.datasetId === datasetId &&
        declaration.version === expected.version && declaration.path === expected.path &&
        declaration.declaredFileSha256 === expected.sha256 && declaration.declarationSha256 === expected.declarationSha256;
      const fileVerified = file != null && declarationVerified && file.path === expected.path && file.sha256 === expected.sha256;
      if (receipt.state === 'unavailable' && receipt.view === null && isId(receipt.reason) &&
          (declaration === null || declarationVerified) && (file === null || fileVerified)) {
        // A genuine owning failure may have no observed declaration or file digest.
        // Its status is usable; it supplies no positive history or observed identity.
        return { view: null, refused: false, reason: receipt.reason, detail: receipt.detail };
      }
      const view = receipt.view;
      if (receipt.state !== 'ready' || !declarationVerified || !fileVerified || !view || view.datasetId !== datasetId ||
          view.version !== expected.version || view.sha256 !== expected.sha256) {
        return refusal('history-provenance-refused');
      }
      return { view, refused: false, reason: null, detail: null };
    } catch (error) {
      return refusal('history-receipt-refused', String(error));
    }
  }

  function coherentRollback(entry, generation, mode, requestedLocale) {
    const id = entry.row.editGroupId;
    if (entries.get(id) !== entry || entry.generation !== generation) return null;
    const source = committed.sources.get(id);
    // Before its first publication a split owns an exact copy of its committed
    // parent's source, with the new group's own identity and base generation.
    // An earlier incarnation of the same ID is never that group's baseline.
    const baseline = source?.incarnation === entry.incarnation
      ? { ...source, row: committed.rows.get(id) } : entry.splitBaseline;
    if (!baseline?.row || baseline.incarnation !== entry.incarnation ||
        baseline.baseGeneration !== entry.baseGeneration || baseline.origin !== entry.origin ||
        baseline.canonicalId !== entry.canonicalId || baseline.mode !== mode ||
        baseline.row.choice !== entry.choice || baseline.row.requestedLocale !== requestedLocale) return null;
    return { row: baseline.row, frozen: baseline.frozen };
  }

  function rowWithSource(intent, history, reason) {
    return freezeRow({ editGroupId: intent.id, choice: intent.choice, requestedLocale: intent.locale,
      current: intent.entry.current, literal: intent.entry.literal, history, reason, manual: {} });
  }

  function selectRow(intent, view) {
    const { mode, origin, canonicalId, locale: requestedLocale } = intent;
    const packs = { edison: null, goat: null };
    if (intent.datasetId !== null) packs[mode] = view;
    const { history, reason } = selectHistory({ mode, origin, canonicalId, locale: requestedLocale, packs });
    return rowWithSource(intent, history, reason);
  }

  function unavailableRow(intent) {
    // Local failure of the source selector itself. Inputs were checked at the owner
    // boundary. Apply only C06's null-history priority; no invented pack or evidence.
    let reason = null;
    if (intent.origin !== 'catalog') reason = 'not-applicable';
    else if (intent.mode !== 'none') reason = intent.canonicalId === null ? 'identity-unresolved' : 'data-unavailable';
    return rowWithSource(intent, null, reason);
  }

  // Only the current target set can consume a batch. A failed correlation is a local
  // refusal. Retain a compatible coherent row; a newly requested incompatible source
  // needs its own explicit typed unavailable fallback (no positive data was admitted).
  function resolveTargets(intents) {
    const results = [];
    const admissions = new Map();
    for (const intent of intents) {
      if (!currentIntent(intent) || localeRequest !== null) continue;
      if (!admissions.has(intent.batch)) admissions.set(intent.batch, admission(intent.batch));
      let admitted = admissions.get(intent.batch);
      if (admitted === null) continue;
      let rollback = admitted.refused
        ? coherentRollback(intent.entry, intent.generation, intent.mode, intent.locale) : null;
      let row = rollback?.row ?? null;
      if (!rollback) {
        try {
          row = selectRow(intent, admitted.view);
        } catch (error) {
          admitted = refusal('history-selection-refused', String(error));
          rollback = coherentRollback(intent.entry, intent.generation, intent.mode, intent.locale);
          // Validated inputs permit this pure local C06 fallback even when the offered
          // positive view was unusable. No stale staged row or raw loader state is read.
          row = rollback?.row ?? unavailableRow(intent);
        }
      }
      results.push({ intent, row, admitted, rollback });
    }
    const statuses = [];
    for (const { intent, row, admitted, rollback } of results) {
      if (!currentIntent(intent)) continue;
      const entry = intent.entry;
      entry.row = row;
      entry.frozen = rollback?.frozen ?? false;
      entry.intent = null;
      intent.batch?.targets.delete(intent);
      if (admitted.reason) statuses.push(Object.freeze({
        editGroupId: intent.id, generation: intent.generation, datasetId: intent.datasetId,
        reason: admitted.reason, detail: admitted.detail ?? null, rolledBack: rollback !== null,
      }));
    }
    return { count: results.length, statuses };
  }

  function finishBatch(batch, result) {
    if (batch.result !== null) return;
    batch.result = result;
    if (!isActive()) return;
    const { count, statuses } = resolveTargets([...batch.targets]);
    if (count > 0) publish(Object.freeze(statuses));
  }

  function dispatch(batch) {
    // The reducer has already installed all targets and notified pending. The loader
    // can deliver synchronous status notifications during request; no raw event settles us.
    Promise.resolve().then(() => {
      if (![...batch.targets].some(currentIntent)) return;
      if (!batch.expected || !receiptBroker.reference?.descriptor) throw new Error('Missing verified dataset or C02 pin');
      const handle = receiptBroker.request(batch.expected, { retry: batch.retry });
      batch.handle = handle;
      if (!handle || handle.datasetId !== batch.datasetId || !Number.isSafeInteger(handle.attemptGeneration) ||
          !handle.completion || typeof handle.completion.then !== 'function') throw new Error('Missing tagged history attempt');
      return Promise.resolve(handle.completion).then((receipt) => finishBatch(batch, { receipt }));
    }).catch((error) => finishBatch(batch, { error: String(error) }));
  }

  function stage(targets, kind) {
    const batches = new Map();
    const intents = [];
    for (const entry of targets) {
      const id = datasetOf(entry);
      if (id !== null && !batches.has(id)) batches.set(id, newBatch(id, kind === 'retry'));
      if (localeRequest !== null && ['choice', 'global', 'base'].includes(kind)) entry.selectAfterCancel = true;
      intents.push(register(entry, kind, batches.get(id) ?? null));
    }
    const { statuses } = resolveTargets(intents);
    for (const batch of batches.values()) dispatch(batch);
    publish(Object.freeze(statuses));
  }

  function sourceStamp(id, forLocale = false) {
    const entry = entries.get(id);
    if (!entry || !isActive()) return null;
    return Object.freeze({ lifetime, id, incarnation: entry.incarnation, baseGeneration: entry.baseGeneration,
      generation: forLocale ? null : entry.generation, localeTicket, origin: entry.origin, canonicalId: entry.canonicalId });
  }

  function matchesStamp(entry, stamp, forLocale = false) {
    return stamp?.lifetime === lifetime && stamp.id === entry.row.editGroupId && stamp.incarnation === entry.incarnation &&
      stamp.baseGeneration === entry.baseGeneration && stamp.generation === (forLocale ? null : entry.generation) &&
      stamp.localeTicket === localeTicket && stamp.origin === entry.origin && stamp.canonicalId === entry.canonicalId;
  }

  function updateBase(id, next, stamp, explicit) {
    if (!isActive()) return false;
    const entry = entries.get(id);
    if (!entry || (!explicit && entry.frozen) || !matchesStamp(entry, stamp) ||
        !usableCurrent(next.current, locale, next.origin)) return false;
    if (!usableIdentity(next.origin, next.canonicalId)) return false;
    const literal = next.literalBase === undefined ? entry.literal : literalOf(next.literalBase);
    entry.origin = next.origin;
    entry.canonicalId = next.canonicalId;
    entry.current = Object.freeze({ ...next.current });
    entry.literal = literal;
    entry.baseGeneration += 1;
    entry.splitBaseline = null;
    stage([entry], 'base');
    return true;
  }

  return {
    get revision() { return revision; },
    // A pending/rollback ABA changes this fence even if committed revision does not.
    get sourceEpoch() { return sourceEpoch; },
    get globalMode() { return committed.globalMode; },
    get locale() { return committed.locale; },
    get pending() { return isPending(); },
    rowOf(id) { return committed.rows.get(id) ?? null; },

    configure({ mode, language }) {
      if (entries.size || localeRequest !== null || revision !== 0) throw new Error('Configure before adding text groups');
      if (TEXT_MODES.includes(mode)) globalMode = mode;
      if (TEXT_LOCALES.includes(language)) locale = language;
      committed = { globalMode, locale, rows: new Map(), sources: new Map() };
    },

    addGroup(id, { origin, canonicalId = null, current, choice = null, literalBase = null }) {
      if (!isActive()) return null;
      if (entries.has(id)) return committed.rows.get(id) ?? null;
      if (!isId(id) || !(choice === null || TEXT_MODES.includes(choice)) || !usableCurrent(current, locale, origin) ||
          !usableIdentity(origin, canonicalId)) {
        throw new TypeError('Invalid text group base');
      }
      const row = freezeRow({ editGroupId: id, choice, requestedLocale: locale, current,
        literal: literalOf(literalBase), history: null, reason: null, manual: {} });
      const entry = makeEntry({ row, origin, canonicalId });
      entries.set(id, entry);
      stage([entry], 'add');
      return committed.rows.get(id) ?? null;
    },

    dropGroup(id) {
      if (!isActive()) return;
      const entry = entries.get(id);
      if (!entry) return;
      retire(entry);
      entry.splitBaseline = null;
      entries.delete(id);
      publish();
    },

    splitGroup(fromId, toId) {
      if (!isActive()) return;
      const row = committed.rows.get(fromId);
      const source = committed.sources.get(fromId);
      const from = entries.get(fromId);
      if (!from || !source || source.incarnation !== from.incarnation || !row || entries.has(toId)) {
        throw new Error(`Bad split ${fromId} → ${toId}`);
      }
      const entry = makeEntry({ row: splitRow(row, toId), origin: source.origin,
        canonicalId: source.canonicalId, frozen: source.frozen });
      if (row.requestedLocale !== locale) {
        if (from.origin !== source.origin || from.canonicalId !== source.canonicalId ||
            !usableCurrent(from.current, locale, source.origin)) throw new Error('Missing current split base');
        entry.current = from.current;
        entry.literal = from.literal;
        entry.baseGeneration += 1;
      } else {
        entry.splitBaseline = Object.freeze({ ...source, row: entry.row,
          incarnation: entry.incarnation, baseGeneration: entry.baseGeneration });
      }
      entries.set(toId, entry);
      if (localeRequest !== null || row.requestedLocale !== locale || modeOf(entry) !== source.mode) stage([entry], 'split');
      else publish();
    },

    setChoice(id, choice) {
      if (!(choice === null || TEXT_MODES.includes(choice))) throw new TypeError(`Bad choice ${choice}`);
      if (!isActive()) return;
      const entry = entries.get(id);
      if (!entry) return;
      entry.choice = choice;
      stage([entry], 'choice');
    },

    setGlobalMode(mode) {
      if (!isActive() || !TEXT_MODES.includes(mode) || mode === globalMode) return;
      globalMode = mode;
      stage([...entries.values()].filter((entry) => entry.choice === null), 'global');
    },

    retryDataset(datasetId) {
      if (!isActive() || !own(PACK_IDS, datasetId)) return false;
      const targets = [...entries.values()].filter((entry) => datasetOf(entry) === datasetId);
      if (!targets.length) return false;
      stage(targets, 'retry');
      return true;
    },

    beginLocale(language) {
      if (!isActive()) return null;
      if (!TEXT_LOCALES.includes(language)) throw new TypeError('Invalid requested language');
      const ticket = ++localeTicket;
      localeRequest = { ticket, language };
      for (const entry of entries.values()) {
        if (['choice', 'global', 'base'].includes(entry.intent?.kind)) entry.selectAfterCancel = true;
      }
      stage([...entries.values()], 'locale');
      return ticket;
    },

    sourceStamp(id) { return sourceStamp(id); },
    localeSourceStamp(id, ticket) {
      return localeRequest && localeRequest.ticket === ticket ? sourceStamp(id, true) : null;
    },

    commitLocale(ticket, language, pairs) {
      if (!isActive() || !localeRequest || localeRequest.ticket !== ticket || localeRequest.language !== language) return false;
      const prepared = [];
      for (const [id, entry] of entries) {
        const pair = pairs.get(id);
        if (entry.current.status === 'local') {
          if (pair != null) return false;
          prepared.push({ entry, current: entry.current, literal: entry.literal, generated: false });
          continue;
        }
        if (!pair || !matchesStamp(entry, pair.stamp, true) || !usableCurrent(pair.current, language, entry.origin) ||
            !own(pair, 'literalBase') || pair.literalBase === undefined) return false;
        prepared.push({ entry, current: Object.freeze({ ...pair.current }), literal: literalOf(pair.literalBase), generated: true });
      }
      // The current language action owns both the new pair and the pack interest.
      // Replace every source token with a new generation before consuming any receipt.
      localeRequest = null;
      locale = language;
      const intents = [];
      for (const { entry, current, literal, generated } of prepared) {
        const previous = entry.intent;
        entry.current = current;
        entry.literal = literal;
        if (generated) {
          entry.baseGeneration += 1;
          entry.splitBaseline = null;
        }
        entry.selectAfterCancel = false;
        intents.push(register(entry, previous.kind, previous.batch));
      }
      const { statuses } = resolveTargets(intents);
      publish(Object.freeze(statuses));
      return true;
    },

    cancelLocale(ticket) {
      if (!isActive() || !localeRequest || localeRequest.ticket !== ticket) return false;
      localeRequest = null;
      localeTicket += 1;
      const needsSelection = [];
      for (const entry of entries.values()) {
        retire(entry);
        const rollback = entry.selectAfterCancel ? null
          : coherentRollback(entry, entry.generation, modeOf(entry), locale);
        if (rollback) {
          entry.row = rollback.row;
          entry.frozen = rollback.frozen;
        } else {
          needsSelection.push(entry);
        }
        entry.selectAfterCancel = false;
      }
      stage(needsSelection, 'locale-cancel');
      return true;
    },

    setCurrent(id, current, { stamp, literalBase } = {}) {
      const entry = entries.get(id);
      if (!entry) return false;
      return updateBase(id, { origin: entry.origin, canonicalId: entry.canonicalId, current, literalBase }, stamp, false);
    },

    // Explicit current-text acceptance keeps the existing history selection,
    // evidence and fallback reason. Validate the whole set before publishing.
    updateCurrentText(updates) {
      if (!isActive() || isPending() || !updates.size) return false;
      const prepared = [];
      for (const [id, { stamp, current, literalBase }] of updates) {
        const entry = entries.get(id);
        if (!entry || !matchesStamp(entry, stamp) || entry.canonicalId === null ||
            !['catalog', 'catalogToken'].includes(entry.origin) || entry.row.history !== null ||
            !usableCurrent(current, locale, entry.origin) || current.locale !== locale || current.status !== 'ok' ||
            !entry.literal || literalBase?.typeLine !== entry.literal.base.typeLine) return false;
        const literal = literalOf(literalBase);
        const row = withRow(entry.row, { current, literal });
        prepared.push({ entry, row });
      }
      for (const { entry, row } of prepared) {
        entry.row = row;
        entry.current = row.current;
        entry.literal = row.literal;
        entry.baseGeneration += 1;
        entry.splitBaseline = null;
      }
      publish();
      return true;
    },

    replaceSource(id, next, stamp) {
      // Only an explicit verified host source change may replace a frozen origin/base.
      return updateBase(id, next, stamp, true);
    },

    cancelSource(stamp, detail = null) {
      if (!isActive()) return false;
      const entry = entries.get(stamp?.id);
      if (!entry?.intent?.batch || !matchesStamp(entry, stamp)) return false;
      const previous = entry.intent;
      const batch = { datasetId: previous.datasetId, retry: false, expected: null,
        targets: new Set(), handle: null, result: { error: detail || 'Current history request canceled' } };
      const intent = register(entry, previous.kind, batch);
      const { statuses } = resolveTargets([intent]);
      publish(Object.freeze(statuses));
      return true;
    },

    packsChanged() { throw new Error('Receipt-aware text book requires tagged attempt settlement'); },

    capture() {
      if (isPending()) return null;
      return Object.freeze({ revision, globalMode: committed.globalMode, locale: committed.locale, rows: new Map(committed.rows) });
    },

    restore(data, origins, language) {
      if (isActive() || entries.size || revision !== 0 || !TEXT_LOCALES.includes(language) ||
          !TEXT_MODES.includes(data.globalMode) || origins.size !== data.byEdit.length) {
        throw new Error('Restore requires an inactive fresh text owner');
      }
      const prepared = new Map();
      for (const record of data.byEdit) {
        const origin = origins.get(record.editGroupId);
        if (!origin || prepared.has(record.editGroupId) || record.requestedLocale !== language ||
            !usableCurrent(record.current, language, origin.origin) || !usableIdentity(origin.origin, origin.canonicalId)) {
          throw new Error('Invalid checked text owner');
        }
        const row = freezeRow({ ...record, manual: {}, literal: record.literal ? { base: record.literal.base, manual: {} } : undefined });
        prepared.set(record.editGroupId, { row, origin: origin.origin, canonicalId: origin.canonicalId, frozen: true });
      }
      globalMode = data.globalMode;
      locale = language;
      localeTicket += 1;
      for (const [id, entry] of prepared) entries.set(id, makeEntry(entry));
      // Even an empty checked deck is a fresh committed revision of its detached owner.
      const rows = new Map([...entries].map(([id, entry]) => [id, entry.row]));
      const sources = new Map([...entries].map(([id, entry]) => [id, {
        incarnation: entry.incarnation, baseGeneration: entry.baseGeneration,
        origin: entry.origin, canonicalId: entry.canonicalId, frozen: true, mode: modeOf(entry),
      }]));
      committed = { globalMode, locale, rows, sources };
      revision = 1;
      sourceEpoch = 1;
    },
  };
}

/**
 * The full C06 row of a group: its source row with the manual effect text and the literal name and
 * type line from the group's edits (own keys only) and the generated name and type line.
 */
export function composeRow(sourceRow, edits = {}, literalBase = null) {
  const e = edits || {};
  const manual = Object.fromEntries(MANUAL_KEYS.filter((k) => own(e, k)).map((k) => [k, e[k]]));
  const changes = { manual };
  const literalManual = Object.fromEntries(LITERAL_KEYS.filter((k) => own(e, k)).map((k) => [k, e[k]]));
  const base = literalBase ?? sourceRow.literal?.base;
  if (base || Object.keys(literalManual).length > 0) {
    changes.literal = { base: { name: base?.name ?? '', typeLine: base?.typeLine ?? '' }, manual: literalManual };
  }
  return withRow(sourceRow, changes);
}

// ---------------------------------------------------------------------------------------------
// What the controls say (outside the card's pixels)

const MODE_KEYS = Object.freeze({ none: 'errataModeNone', edison: 'errataModeEdison', goat: 'errataModeGoat' });
const SOURCE_KEYS = Object.freeze({ edison: 'historySourceEdison', 'goat-ocg': 'historySourceGoatOcg', 'goat-tcg': 'historySourceGoatTcg' });
const REASON_KEYS = Object.freeze({
  'ocg-unavailable': 'historyReasonOcgUnavailable',
  'identity-unresolved': 'historyReasonIdentityUnresolved',
  'data-unavailable': 'historyReasonDataUnavailable',
  'translation-missing': 'historyReasonTranslationMissing',
  'history-unavailable': 'historyReasonHistoryUnavailable',
});
const code = (locale) => String(locale).toUpperCase();

/** The label of a mode in lang. */
export function modeLabel(lang, mode) {
  return t(lang, MODE_KEYS[mode]);
}

/**
 * What a group's text is, in words: { source, language, reason, retry }. source names the base
 * (history or current). With manual text it also identifies the edits and keeps the locale or
 * locale fallback inside the base attribution. reason explains unavailable history or the TCG
 * fallback. retry is true when a pack failed.
 * Strings are '' when there is nothing to say. A row of a locally made card says nothing of history.
 */
export function describeRow(row, { lang, globalMode, edits = null }) {
  const mode = requestedModeOf(row, globalMode);
  const base = row.history ? t(lang, SOURCE_KEYS[row.history.source]) : t(lang, 'historySourceCurrent');
  const typed = edits
    ? [...MANUAL_KEYS, ...LITERAL_KEYS].some((k) => own(edits, k))
    : MANUAL_KEYS.some((k) => own(row.manual, k)) || LITERAL_KEYS.some((k) => own(row.literal?.manual ?? {}, k));
  let language = '';
  if (row.history) {
    language = t(lang, 'historyLocale', { actual: code(row.history.locale) });
  } else if (row.current.status === 'untranslated') {
    language = t(lang, 'historyLocaleFallback', { actual: code(row.current.locale), requested: code(row.requestedLocale) });
  } else if (row.current.status === 'lookup-error') {
    language = t(lang, 'historyLocaleError', { actual: code(row.current.locale), requested: code(row.requestedLocale) });
  } else if (row.current.locale !== null) {
    language = t(lang, 'historyLocale', { actual: code(row.current.locale) });
  }
  const source = typed
    ? t(lang, 'historyManualOver', { source: language ? `${base} (${language})` : base })
    : row.reason === 'not-applicable' ? '' : base;
  const reason = REASON_KEYS[row.reason]
    ? t(lang, REASON_KEYS[row.reason], { mode: modeLabel(lang, mode), language: code(row.requestedLocale) })
    : '';
  return { source, language: typed ? '' : language, reason, retry: row.reason === 'data-unavailable' };
}

/**
 * A catalog tile's history control: a named native select (Same as global, then the three modes),
 * a caption that says the source, language and reason, the scope of the shared edits, and Retry
 * for a pack that failed. onChoice(choice) gets null for Same as global; onRetry() the Retry press.
 * update(row, { lang, globalMode, edits, copies }) shows a committed row. updateUnavailable
 * shows the current choice and the host's missing-source or failed-projection status. The caller
 * places the control beside the tile's other actions; nothing of it is drawn on the card.
 */
export function createTileHistoryControl({ id, onChoice, onRetry }) {
  const root = document.createElement('div');
  root.className = 'history-control';
  const label = document.createElement('label');
  label.htmlFor = id;
  const select = document.createElement('select');
  select.id = id;
  select.className = 'history-select';
  for (const value of ['', ...TEXT_MODES]) {
    const option = document.createElement('option');
    option.value = value;
    select.append(option);
  }
  const caption = document.createElement('p');
  caption.id = `${id}-caption`;
  caption.className = 'history-caption';
  select.setAttribute('aria-describedby', caption.id);
  const retry = document.createElement('button');
  retry.type = 'button';
  retry.className = 'btn-mini history-retry';
  retry.hidden = true;
  root.append(label, select, caption, retry);

  select.addEventListener('change', () => onChoice(select.value === '' ? null : select.value));
  retry.addEventListener('click', () => onRetry());

  function render({ lang, globalMode, choice, message, canRetry }) {
    label.textContent = t(lang, 'historyTileLabel');
    const [inherit, ...modes] = select.options;
    inherit.textContent = t(lang, 'historyInherit', { mode: modeLabel(lang, globalMode) });
    modes.forEach((option) => {
      option.textContent = modeLabel(lang, option.value);
    });
    const value = choice ?? '';
    if (select.value !== value) select.value = value;
    if (caption.textContent !== message) caption.textContent = message;
    retry.textContent = t(lang, 'historyRetry');
    if (!canRetry && document.activeElement === retry) select.focus();
    retry.hidden = !canRetry;
  }

  function update(row, { lang, globalMode, edits = null, copies = 1 }) {
    const words = describeRow(row, { lang, globalMode, edits });
    const lines = [words.source, words.language, words.reason];
    if (copies > 1) lines.push(t(lang, 'historyScope', { count: copies }));
    render({ lang, globalMode, choice: row.choice, message: lines.filter(Boolean).join(' · '), canRetry: words.retry });
  }

  function updateUnavailable({ lang, globalMode, choice, projectionFailed = false }) {
    const message = t(lang, projectionFailed ? 'errataModeProjectionFailed' : 'historyCurrentUnavailable');
    render({ lang, globalMode, choice, message, canRetry: false });
  }

  return { element: root, select, retry, update, updateUnavailable };
}
