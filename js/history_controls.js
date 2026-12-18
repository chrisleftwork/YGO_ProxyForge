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
export function createHistoryBook({ selectHistory, packs, onChange = () => {} }) {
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
 * (history or current) and, over it, edited text of unknown language; language tells when the text
 * is not in the requested language (no translation or a failed lookup); reason says why a catalog
 * card in Edison or GOAT shows no history or the TCG fallback; retry is true when a pack failed.
 * Strings are '' when there is nothing to say. A row of a locally made card says nothing of history.
 */
export function describeRow(row, { lang, globalMode, edits = null }) {
  const mode = requestedModeOf(row, globalMode);
  const base = row.history ? t(lang, SOURCE_KEYS[row.history.source]) : t(lang, 'historySourceCurrent');
  const typed = edits
    ? [...MANUAL_KEYS, ...LITERAL_KEYS].some((k) => own(edits, k))
    : MANUAL_KEYS.some((k) => own(row.manual, k)) || LITERAL_KEYS.some((k) => own(row.literal?.manual ?? {}, k));
  const source = typed ? t(lang, 'historyManualOver', { source: base }) : row.reason === 'not-applicable' ? '' : base;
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
  const reason = REASON_KEYS[row.reason]
    ? t(lang, REASON_KEYS[row.reason], { mode: modeLabel(lang, mode), language: code(row.requestedLocale) })
    : '';
  return { source, language, reason, retry: row.reason === 'data-unavailable' };
}

/**
 * A catalog tile's history control: a named native select (Same as global, then the three modes),
 * a caption that says the source, language and reason, the scope of the shared edits, and Retry
 * for a pack that failed. onChoice(choice) gets null for Same as global; onRetry() the Retry press.
 * update(row, { lang, globalMode, edits, copies }) shows a committed row. The caller places it
 * beside the tile's other actions; nothing of it is drawn on the card.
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

  function update(row, { lang, globalMode, edits = null, copies = 1 }) {
    label.textContent = t(lang, 'historyTileLabel');
    const [inherit, ...modes] = select.options;
    inherit.textContent = t(lang, 'historyInherit', { mode: modeLabel(lang, globalMode) });
    modes.forEach((option) => {
      option.textContent = modeLabel(lang, option.value);
    });
    const value = row.choice ?? '';
    if (select.value !== value) select.value = value;
    const words = describeRow(row, { lang, globalMode, edits });
    const lines = [words.source, words.language, words.reason];
    if (copies > 1) lines.push(t(lang, 'historyScope', { count: copies }));
    const message = lines.filter(Boolean).join(' · ');
    if (caption.textContent !== message) caption.textContent = message;
    retry.textContent = t(lang, 'historyRetry');
    if (!words.retry && document.activeElement === retry) select.focus();
    retry.hidden = !words.retry;
  }

  return { element: root, select, update };
}
