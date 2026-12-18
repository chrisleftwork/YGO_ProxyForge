/**
 * Portable project bindings (C03 v1, owned by P13): what the manifest of a .pfproject file must
 * say, and how its eight records join into one document.
 *
 *   validateManifest(tree)             the envelope: format, version, the eight {v:1,data} records,
 *                                      the attachment rows and the requirement triples
 *   checkDocument(parts, ctx)          every record against its binding, the owner joins between
 *                                      records, attachment closure, requirements and Token origin (F5)
 *   buildManifest(parts)               the manifest of a checked document
 *   deckRecordOf / deckFromRecord      the P13 deck adapter over C01 v1 revision 2
 *   DEFAULT_SETTINGS, settings checks  the P13 settings record
 *   readDeclaration, verifyRequirements  installed resources (assets/runtime-resources.json, P08)
 *
 * parts = { records: { deck, selection, …, settings } (each the record's `data`),
 *           attachments: [{ id, mime, byteLength, widthPx, heightPx }], requires: [{ kind, id, version }] }
 *
 * Nothing here repairs, defaults or guesses: a value is either exactly valid or the whole document
 * is refused with a ProjectError naming the record, the owner and the reason. Save collects every
 * problem (mode 'save'); Open stops at the first (mode 'open'). No DOM, no storage, no network:
 * installed files are read only through ctx.readFile (same-origin by default, see readInstalledFile).
 */

import { ProjectError } from './archive.js';
import { validateDeck, defaultKeyOf, DeckStateError, SECTIONS, KINDS } from '../deck_state.js';

export const PROJECT_FORMAT = 'ProxyForge.Project';
export const PROJECT_VERSION = 1;
export const SLOT_VERSION = 1;
export const SLOTS = Object.freeze([
  'deck',
  'selection',
  'quality',
  'composition',
  'text',
  'images',
  'typography',
  'settings',
]);
export const REQUIRE_KINDS = Object.freeze(['data', 'frame', 'font', 'render']);
export const REFERENCE_DATASET = 'pf-reference';

const ATTACHMENT_ID = /^sha256:[0-9a-f]{64}$/;
const SHA256_HEX = /^[0-9a-f]{64}$/;
const RAW_DIGITS = /^[0-9]+$/;
const CATALOG_ID = /^[1-9][0-9]*$/;
const CATALOG_KINDS = Object.freeze(['catalog', 'catalogToken']);
const ATTACHMENT_FIELDS = Object.freeze(['id', 'mime', 'byteLength', 'widthPx', 'heightPx']);
const COPY_FIELDS = Object.freeze([
  'copyId',
  'section',
  'tileId',
  'editGroupId',
  'artLinkId',
  'kind',
  'rawPasscode',
  'canonicalId',
  'artworkId',
  'sourceId',
]);

// ---------------------------------------------------------------------------------------------
// Small strict checks over parsed JSON (null-prototype objects) and captured values alike

function isRecord(v) {
  if (v === null || typeof v !== 'object' || Array.isArray(v)) return false;
  const proto = Object.getPrototypeOf(v);
  return proto === null || proto === Object.prototype;
}
const own = (o, k) => Object.prototype.hasOwnProperty.call(o, k);
const isId = (v) => typeof v === 'string' && v.trim() !== '';
const isBool = (v) => typeof v === 'boolean';
const isString = (v) => typeof v === 'string';
const isPositiveSafeInteger = (v) => Number.isSafeInteger(v) && v > 0;
const oneOf = (list) => (v) => list.includes(v);

/**
 * Problems found while checking. In 'open' mode the first one throws; in 'save' mode all are
 * collected and finish() throws one ProjectError('unsupported', { issues }) listing them all.
 */
class Issues {
  constructor(mode) {
    this.collect = mode === 'save';
    this.list = [];
  }
  add(code, details) {
    const error = details instanceof ProjectError ? details : new ProjectError(code, details);
    if (!this.collect) throw error;
    this.list.push(error);
  }
  get count() {
    return this.list.length;
  }
  finish() {
    if (this.list.length === 0) return;
    if (this.list.length === 1) throw this.list[0];
    throw new ProjectError('unsupported', {
      issues: this.list.map((e) => ({ code: e.code, ...e.details })),
    });
  }
}

/**
 * A checker bound to one record: shape problems become ProjectError('slot', { slot, path, reason }).
 * exact() requires precisely the named keys; field() checks one value.
 */
function slotChecker(issues, slot) {
  const bad = (path, reason, extra = {}) => {
    issues.add('slot', { slot, path, reason, ...extra });
    return false;
  };
  const exact = (value, keys, path) => {
    if (!isRecord(value)) return bad(path, 'object');
    for (const key of Object.keys(value)) if (!keys.includes(key)) return bad(`${path}.${key}`, 'unknown-field');
    for (const key of keys) if (!own(value, key)) return bad(`${path}.${key}`, 'missing-field');
    return true;
  };
  const field = (ok, path, reason = 'value') => (ok ? true : bad(path, reason));
  const array = (value, path) => (Array.isArray(value) ? true : bad(path, 'array'));
  return { bad, exact, field, array };
}

// ---------------------------------------------------------------------------------------------
// Envelope

/**
 * Checks the manifest envelope (C03 wire format) and returns its parts. Record data is checked
 * later by checkDocument. Throws ProjectError: 'format', 'version', 'envelope', 'slot-version'.
 */
export function validateManifest(tree) {
  if (!isRecord(tree)) throw new ProjectError('envelope', { field: '', reason: 'object' });
  if (!own(tree, 'format') || tree.format !== PROJECT_FORMAT) {
    throw new ProjectError('format', { found: typeof tree.format === 'string' ? tree.format : null });
  }
  if (!own(tree, 'version') || tree.version !== PROJECT_VERSION) {
    throw new ProjectError('version', { found: Number.isSafeInteger(tree.version) ? tree.version : null });
  }
  const keys = ['format', 'version', 'records', 'attachments', 'requires'];
  for (const key of Object.keys(tree)) {
    if (!keys.includes(key)) throw new ProjectError('envelope', { field: key, reason: 'unknown-field' });
  }
  for (const key of keys) {
    if (!own(tree, key)) throw new ProjectError('envelope', { field: key, reason: 'missing-field' });
  }

  const { records } = tree;
  if (!isRecord(records)) throw new ProjectError('envelope', { field: 'records', reason: 'object' });
  for (const name of Object.keys(records)) {
    if (!SLOTS.includes(name)) throw new ProjectError('envelope', { field: `records.${name}`, reason: 'unknown-record' });
  }
  const data = {};
  for (const slot of SLOTS) {
    if (!own(records, slot)) throw new ProjectError('envelope', { field: `records.${slot}`, reason: 'missing-record' });
    const record = records[slot];
    if (!isRecord(record)) throw new ProjectError('envelope', { field: `records.${slot}`, reason: 'object' });
    if (!own(record, 'v') || record.v !== SLOT_VERSION) {
      throw new ProjectError('slot-version', { slot, found: Number.isSafeInteger(record.v) ? record.v : null });
    }
    for (const key of Object.keys(record)) {
      if (key !== 'v' && key !== 'data') {
        throw new ProjectError('envelope', { field: `records.${slot}.${key}`, reason: 'unknown-field' });
      }
    }
    if (!own(record, 'data') || !isRecord(record.data)) {
      throw new ProjectError('envelope', { field: `records.${slot}.data`, reason: 'object' });
    }
    data[slot] = record.data;
  }

  const attachments = checkAttachmentRows(tree.attachments);
  const requires = checkRequireTriples(tree.requires, 'requires');
  return { records: data, attachments, requires };
}

function checkAttachmentRows(rows) {
  if (!Array.isArray(rows)) throw new ProjectError('envelope', { field: 'attachments', reason: 'array' });
  const seen = new Set();
  rows.forEach((row, i) => {
    const path = `attachments[${i}]`;
    if (!isRecord(row)) throw new ProjectError('envelope', { field: path, reason: 'object' });
    for (const key of Object.keys(row)) {
      if (!ATTACHMENT_FIELDS.includes(key)) throw new ProjectError('envelope', { field: `${path}.${key}`, reason: 'unknown-field' });
    }
    for (const key of ATTACHMENT_FIELDS) {
      if (!own(row, key)) throw new ProjectError('envelope', { field: `${path}.${key}`, reason: 'missing-field' });
    }
    if (!isString(row.id) || !ATTACHMENT_ID.test(row.id)) throw new ProjectError('envelope', { field: `${path}.id`, reason: 'value' });
    if (seen.has(row.id)) throw new ProjectError('envelope', { field: `${path}.id`, reason: 'duplicate', attachmentId: row.id });
    seen.add(row.id);
    if (!isId(row.mime)) throw new ProjectError('envelope', { field: `${path}.mime`, reason: 'value' });
    for (const key of ['byteLength', 'widthPx', 'heightPx']) {
      if (!isPositiveSafeInteger(row[key])) throw new ProjectError('envelope', { field: `${path}.${key}`, reason: 'value' });
    }
  });
  return rows;
}

function checkRequireTriples(rows, field) {
  if (!Array.isArray(rows)) throw new ProjectError('envelope', { field, reason: 'array' });
  const seen = new Set();
  rows.forEach((row, i) => {
    const path = `${field}[${i}]`;
    if (!isRecord(row)) throw new ProjectError('envelope', { field: path, reason: 'object' });
    for (const key of Object.keys(row)) {
      if (!['kind', 'id', 'version'].includes(key)) throw new ProjectError('envelope', { field: `${path}.${key}`, reason: 'unknown-field' });
    }
    for (const key of ['kind', 'id', 'version']) {
      if (!own(row, key) || !isId(row[key])) throw new ProjectError('envelope', { field: `${path}.${key}`, reason: 'value' });
    }
    if (!REQUIRE_KINDS.includes(row.kind)) throw new ProjectError('envelope', { field: `${path}.kind`, reason: 'value' });
    const key = requireKey(row);
    if (seen.has(key)) throw new ProjectError('envelope', { field: path, reason: 'duplicate' });
    seen.add(key);
  });
  return rows;
}

const requireKey = ({ kind, id }) => `${kind}\u0000${id}`;

/** The manifest of a checked document, records in slot order. */
export function buildManifest({ records, attachments, requires }) {
  const out = { format: PROJECT_FORMAT, version: PROJECT_VERSION, records: {}, attachments, requires };
  for (const slot of SLOTS) out.records[slot] = { v: SLOT_VERSION, data: records[slot] };
  return out;
}

// ---------------------------------------------------------------------------------------------
// Deck adapter (C01 v1 revision 2 → records.deck.data)

/** The C01 default sharing key as stored: { canonicalId, artworkId } or null. */
function sharingKeyOf(defaultKey) {
  if (defaultKey === null || defaultKey === undefined) return null;
  const at = defaultKey.indexOf(':');
  const canonicalId = defaultKey.slice(0, at);
  const artworkId = defaultKey.slice(at + 1);
  return { canonicalId, artworkId: artworkId === '' ? null : artworkId };
}

/**
 * The deck record of a committed C01 document (js/deck_state.js). generatorOf(editGroupId) gives
 * the group's { type, race, typeline, customType }; sourceIdOf(copyId) a custom copy's provenance.
 * Groups no copy references are not part of the document.
 */
export function deckRecordOf(doc, { generatorOf, sourceIdOf }) {
  const copies = doc.copies.map((c) => ({
    copyId: c.copyId,
    section: c.section,
    tileId: c.tileId,
    editGroupId: c.editGroupId,
    artLinkId: c.artLinkId,
    kind: c.kind,
    rawPasscode: c.rawPasscode ?? null,
    canonicalId: c.canonicalId ?? null,
    artworkId: c.artworkId ?? null,
    sourceId: sourceIdOf(c.copyId) ?? null,
  }));
  const editGroups = [];
  const seen = new Set();
  for (const c of doc.copies) {
    if (seen.has(c.editGroupId)) continue;
    seen.add(c.editGroupId);
    const group = doc.editGroups[c.editGroupId];
    editGroups.push({
      editGroupId: c.editGroupId,
      sharingKey: sharingKeyOf(group ? group.defaultKey : null),
      generator: generatorOf(c.editGroupId),
    });
  }
  return { version: 1, copies, editGroups };
}

/**
 * The C01 deck data, provenance and generators of a checked deck record. The deck data goes to
 * restoreDeck (js/deck_state.js), which gives it a fresh runtime instance.
 */
export function deckFromRecord(data) {
  const sourceIds = new Map();
  const generators = new Map();
  const copies = data.copies.map((c) => {
    sourceIds.set(c.copyId, c.sourceId);
    return {
      copyId: c.copyId,
      section: c.section,
      tileId: c.tileId,
      editGroupId: c.editGroupId,
      artLinkId: c.artLinkId,
      kind: c.kind,
      rawPasscode: c.rawPasscode,
      canonicalId: c.canonicalId,
      artworkId: c.artworkId,
      exchangePasscode: null,
    };
  });
  const editGroups = {};
  for (const g of data.editGroups) {
    editGroups[g.editGroupId] = {
      defaultKey: g.sharingKey
        ? defaultKeyOf({ kind: 'catalog', canonicalId: g.sharingKey.canonicalId, artworkId: g.sharingKey.artworkId })
        : null,
    };
    generators.set(g.editGroupId, g.generator);
  }
  return { deck: { version: 1, copies, editGroups }, sourceIds, generators };
}

/**
 * The owners every other record joins on, from a deck record already checked by checkDeck:
 * tiles and groups in first-copy order, each with its copies and agreed facts.
 */
function ownersOf(deck) {
  const tiles = new Map();
  const groups = new Map();
  for (const c of deck.copies) {
    let tile = tiles.get(c.tileId);
    if (!tile) {
      tile = { tileId: c.tileId, section: c.section, editGroupId: c.editGroupId, artLinkId: c.artLinkId,
        kind: c.kind, canonicalId: c.canonicalId, artworkId: c.artworkId, copies: [] };
      tiles.set(c.tileId, tile);
    }
    tile.copies.push(c);
    let group = groups.get(c.editGroupId);
    if (!group) {
      group = { editGroupId: c.editGroupId, kind: c.kind, canonicalId: c.canonicalId, copies: [], tiles: [] };
      groups.set(c.editGroupId, group);
    }
    group.copies.push(c);
    if (!group.tiles.includes(c.tileId)) group.tiles.push(c.tileId);
  }
  return { tiles, groups, tileOrder: [...tiles.keys()], groupOrder: [...groups.keys()] };
}

function checkGenerator(check, generator, path, kind) {
  if (!check.exact(generator, ['type', 'race', 'typeline', 'customType'], path)) return;
  check.field(isString(generator.type), `${path}.type`);
  check.field(isString(generator.race), `${path}.race`);
  check.field(
    generator.typeline === null || (Array.isArray(generator.typeline) && generator.typeline.every(isString)),
    `${path}.typeline`,
  );
  if (generator.customType !== null) {
    check.field(isId(generator.customType), `${path}.customType`);
    check.field(kind === 'custom', `${path}.customType`, 'origin');
  }
  // The generator is the unedited source: a catalog Token claim must come from a Token source and an
  // ordinary catalog claim must not (F5 checks the same claim against C02 independently).
  if (kind === 'catalogToken') check.field(generator.type === 'Token', `${path}.type`, 'origin');
  if (kind === 'catalog') check.field(generator.type !== 'Token', `${path}.type`, 'origin');
}

/** Checks records.deck.data. Returns the owners for the joins, or null when it is unusable. */
function checkDeck(issues, data, ctx) {
  const check = slotChecker(issues, 'deck');
  const before = issues.count;
  if (!check.exact(data, ['version', 'copies', 'editGroups'], 'data')) return null;
  check.field(data.version === 1, 'data.version', 'version');
  if (!check.array(data.copies, 'data.copies') || !check.array(data.editGroups, 'data.editGroups')) return null;

  data.copies.forEach((copy, i) => {
    const path = `data.copies[${i}]`;
    if (!check.exact(copy, COPY_FIELDS, path)) return;
    for (const key of ['copyId', 'tileId', 'editGroupId']) check.field(isId(copy[key]), `${path}.${key}`);
    check.field(SECTIONS.includes(copy.section), `${path}.section`);
    check.field(copy.artLinkId === null || isId(copy.artLinkId), `${path}.artLinkId`);
    check.field(KINDS.includes(copy.kind), `${path}.kind`);
    check.field(copy.rawPasscode === null || (isString(copy.rawPasscode) && RAW_DIGITS.test(copy.rawPasscode)), `${path}.rawPasscode`);
    for (const key of ['canonicalId', 'artworkId']) {
      check.field(copy[key] === null || (isString(copy[key]) && CATALOG_ID.test(copy[key])), `${path}.${key}`);
    }
    check.field(copy.sourceId === null || isId(copy.sourceId), `${path}.sourceId`);
    if (!CATALOG_KINDS.includes(copy.kind)) {
      // Local origins carry no catalog identity: a source ID is provenance only (custom derivatives)
      for (const key of ['rawPasscode', 'canonicalId', 'artworkId']) check.field(copy[key] === null, `${path}.${key}`, 'origin');
      if (copy.kind !== 'custom') check.field(copy.sourceId === null, `${path}.sourceId`, 'origin');
    } else {
      check.field(copy.sourceId === null, `${path}.sourceId`, 'origin');
      if (copy.kind === 'catalogToken') check.field(copy.canonicalId !== null, `${path}.canonicalId`, 'origin');
      if (copy.canonicalId === null) check.field(copy.artworkId === null, `${path}.artworkId`, 'origin');
    }
  });
  if (issues.count > before) return null;

  // C01 graph rules (sections in order, tile agreement, links) are P02's: run its validator on the
  // C01 view of this record and report its reason unchanged.
  const { deck } = deckFromRecord({ copies: data.copies, editGroups: [] });
  const groupRows = new Map();
  data.editGroups.forEach((row, i) => {
    const path = `data.editGroups[${i}]`;
    if (!check.exact(row, ['editGroupId', 'sharingKey', 'generator'], path)) return;
    if (!check.field(isId(row.editGroupId), `${path}.editGroupId`)) return;
    if (groupRows.has(row.editGroupId)) {
      check.bad(`${path}.editGroupId`, 'duplicate', { editGroupId: row.editGroupId });
      return;
    }
    groupRows.set(row.editGroupId, { row, path });
    if (row.sharingKey !== null && check.exact(row.sharingKey, ['canonicalId', 'artworkId'], `${path}.sharingKey`)) {
      check.field(isString(row.sharingKey.canonicalId) && CATALOG_ID.test(row.sharingKey.canonicalId), `${path}.sharingKey.canonicalId`);
      check.field(
        row.sharingKey.artworkId === null || (isString(row.sharingKey.artworkId) && CATALOG_ID.test(row.sharingKey.artworkId)),
        `${path}.sharingKey.artworkId`,
      );
    }
  });
  if (issues.count > before) return null;
  for (const [id, { row }] of groupRows) {
    deck.editGroups[id] = {
      defaultKey: row.sharingKey ? defaultKeyOf({ kind: 'catalog', ...row.sharingKey }) : null,
    };
  }
  try {
    validateDeck(deck);
  } catch (error) {
    if (!(error instanceof DeckStateError)) throw error;
    const { reason, ...where } = error.details || {};
    check.bad('data', reason || 'invalid', where);
    return null;
  }

  const owners = ownersOf(data);
  // Exactly one group row per referenced group, in first-copy order: no unreferenced or missing rows
  const order = owners.groupOrder;
  if (data.editGroups.length !== order.length || data.editGroups.some((g, i) => g.editGroupId !== order[i])) {
    for (const id of order) if (!groupRows.has(id)) check.bad('data.editGroups', 'missing-owner', { editGroupId: id });
    for (const id of groupRows.keys()) if (!owners.groups.has(id)) check.bad('data.editGroups', 'unreferenced-owner', { editGroupId: id });
    if (issues.count === before) check.bad('data.editGroups', 'order');
    return null;
  }
  for (const [id, group] of owners.groups) {
    const { row, path } = groupRows.get(id);
    // One editable state belongs to one card: no accidental join of origins or catalog cards
    for (const c of group.copies) {
      if (c.kind !== group.kind || c.canonicalId !== group.canonicalId) {
        check.bad(path, 'mixed-group', { editGroupId: id });
        break;
      }
    }
    if (row.sharingKey !== null) {
      check.field(CATALOG_KINDS.includes(group.kind) && row.sharingKey.canonicalId === group.canonicalId, `${path}.sharingKey`, 'origin');
    }
    checkGenerator(check, row.generator, `${path}.generator`, group.kind);
    if (isRecord(row.generator) && row.generator.customType !== null) {
      // A creator type is checked against the installed registry; without it, refuse (fail closed)
      if (!Array.isArray(ctx.customTypes)) issues.add('binding-unavailable', { slot: 'deck', path: `${path}.generator.customType` });
      else check.field(ctx.customTypes.includes(row.generator.customType), `${path}.generator.customType`, 'unregistered');
    }
  }
  return issues.count > before ? null : owners;
}

// ---------------------------------------------------------------------------------------------
// Rows keyed by owner: exactly one per tile or group, in first-copy order

function checkOwnerRows(check, rows, path, key, order) {
  if (!check.array(rows, path)) return false;
  const known = new Set(order);
  const seen = new Set();
  let ok = true;
  rows.forEach((row, i) => {
    if (!isRecord(row) || !own(row, key)) {
      ok = check.bad(`${path}[${i}]`, 'object');
      return;
    }
    const id = row[key];
    if (seen.has(id)) ok = check.bad(`${path}[${i}].${key}`, 'duplicate', { [key]: id });
    else if (!known.has(id)) ok = check.bad(`${path}[${i}].${key}`, 'dangling', { [key]: id });
    seen.add(id);
  });
  for (const id of order) if (!seen.has(id)) ok = check.bad(path, 'missing-owner', { [key]: id });
  if (ok && rows.some((row, i) => row[key] !== order[i])) ok = check.bad(path, 'order');
  return ok;
}

// ---------------------------------------------------------------------------------------------
// Settings (P13 adapting P04/P02)

export const LANGS = Object.freeze(['en', 'it', 'fr', 'de', 'pt']);
export const BACK_MODES = Object.freeze([
  'none',
  'tcg',
  'ocg',
  'kr',
  'proxyforge',
  'classic',
  'og',
  'masterduel',
  'hieroglyphs',
  'anime',
  'custom',
]);
export const PAPER_FORMATS = Object.freeze(['a5', 'a4', 'letter', 'legal', 'a3', 'tabloid', 'a2']);

/** Defaults of a new document (index.html and js/app.js established options). */
export const DEFAULT_SETTINGS = Object.freeze({
  lang: 'en',
  destination: 'main',
  includeSide: true,
  replaceList: true,
  artPref: 'ask',
  useMagicWording: false,
  showNormal: false,
  watermark: Object.freeze({ mode: 'bottom', text: 'PROXY - NOT FOR TOURNAMENT USE', effectLogo: true }),
  setCode: Object.freeze({ choice: 'original', custom: '' }),
  passcode: Object.freeze({ choice: 'original', custom: '' }),
  byTile: Object.freeze([]),
  byEdit: Object.freeze([]),
  back: Object.freeze({ mode: 'none', attachmentId: null }),
  pdf: Object.freeze({
    format: 'a4',
    scale: 100,
    gap: 1,
    cutBorder: 0,
    cropMarks: true,
    bleed: true,
    safetyMargin: false,
    registrationMarks: false,
  }),
});

const onStep = (v, min, max, step) =>
  typeof v === 'number' && Number.isFinite(v) && v >= min && v <= max && Number.isInteger((v - min) / step);

function checkChoice(check, value, path, choices) {
  if (!check.exact(value, ['choice', 'custom'], path)) return;
  check.field(choices.includes(value.choice), `${path}.choice`);
  check.field(isString(value.custom), `${path}.custom`);
}

function checkSettings(issues, data, owners) {
  const check = slotChecker(issues, 'settings');
  const keys = ['lang', 'destination', 'includeSide', 'replaceList', 'artPref', 'useMagicWording', 'showNormal',
    'watermark', 'setCode', 'passcode', 'byTile', 'byEdit', 'back', 'pdf'];
  if (!check.exact(data, keys, 'data')) return;
  check.field(LANGS.includes(data.lang), 'data.lang');
  check.field(oneOf(['main', 'side'])(data.destination), 'data.destination');
  for (const key of ['includeSide', 'replaceList', 'useMagicWording', 'showNormal']) check.field(isBool(data[key]), `data.${key}`);
  check.field(oneOf(['standard', 'alternate', 'ask'])(data.artPref), 'data.artPref');
  if (check.exact(data.watermark, ['mode', 'text', 'effectLogo'], 'data.watermark')) {
    check.field(oneOf(['none', 'bottom', 'diagonal'])(data.watermark.mode), 'data.watermark.mode');
    check.field(isString(data.watermark.text), 'data.watermark.text');
    check.field(isBool(data.watermark.effectLogo), 'data.watermark.effectLogo');
  }
  checkChoice(check, data.setCode, 'data.setCode', ['original', 'hidden', 'custom']);
  checkChoice(check, data.passcode, 'data.passcode', ['original', 'hidden', 'custom']);

  if (checkOwnerRows(check, data.byTile, 'data.byTile', 'tileId', owners.tileOrder)) {
    data.byTile.forEach((row, i) => {
      const path = `data.byTile[${i}]`;
      if (!check.exact(row, ['tileId', 'setNumber'], path)) return;
      check.field(row.setNumber === null || isPositiveSafeInteger(row.setNumber), `${path}.setNumber`);
    });
  }
  if (checkOwnerRows(check, data.byEdit, 'data.byEdit', 'editGroupId', owners.groupOrder)) {
    data.byEdit.forEach((row, i) => {
      const path = `data.byEdit[${i}]`;
      if (!check.exact(row, ['editGroupId', 'setCode', 'passcode', 'watermarkText'], path)) return;
      checkChoice(check, row.setCode, `${path}.setCode`, ['inherit', 'original', 'hidden', 'custom']);
      checkChoice(check, row.passcode, `${path}.passcode`, ['inherit', 'original', 'hidden', 'custom']);
      checkChoice(check, row.watermarkText, `${path}.watermarkText`, ['inherit', 'hidden', 'custom']);
    });
  }

  if (check.exact(data.back, ['mode', 'attachmentId'], 'data.back')) {
    check.field(BACK_MODES.includes(data.back.mode), 'data.back.mode');
    check.field(data.back.attachmentId === null || (isString(data.back.attachmentId) && ATTACHMENT_ID.test(data.back.attachmentId)), 'data.back.attachmentId');
    // A selected custom back needs its original bytes; an inactive one may keep them
    if (data.back.mode === 'custom') check.field(data.back.attachmentId !== null, 'data.back.attachmentId', 'missing-bytes');
  }
  const pdfKeys = ['format', 'scale', 'gap', 'cutBorder', 'cropMarks', 'bleed', 'safetyMargin', 'registrationMarks'];
  if (check.exact(data.pdf, pdfKeys, 'data.pdf')) {
    const pdf = data.pdf;
    check.field(PAPER_FORMATS.includes(pdf.format), 'data.pdf.format');
    check.field(onStep(pdf.scale, 70, 130, 1), 'data.pdf.scale', 'range');
    check.field(onStep(pdf.gap, 0, 10, 0.5), 'data.pdf.gap', 'range');
    check.field(onStep(pdf.cutBorder, 0, 1, 0.5), 'data.pdf.cutBorder', 'range');
    for (const key of ['cropMarks', 'bleed', 'safetyMargin', 'registrationMarks']) check.field(isBool(pdf[key]), `data.pdf.${key}`);
    if (pdf.cropMarks === true && pdf.registrationMarks === true) check.bad('data.pdf.registrationMarks', 'conflict');
  }
}

// Settings fields ↔ P04's settings controls (js/settings.js CONTROLS, keyed by element id or radio
// name). Theme, the historical text toggle (C06 globalMode), the edition controls (C08
// globalEdition) and the Lo-Fi / Hi-Fi switch (C04 quality) belong to other records.
const SETTINGS_CONTROLS = Object.freeze([
  ['lang-select', ['lang']],
  ['deck-destination', ['destination']],
  ['include-side-toggle', ['includeSide']],
  ['replace-list-toggle', ['replaceList']],
  ['art-pref', ['artPref']],
  ['magic-wording-toggle', ['useMagicWording']],
  ['show-normal-toggle', ['showNormal']],
  ['watermark-mode', ['watermark', 'mode']],
  ['watermark-text', ['watermark', 'text']],
  ['watermark-effect-logo', ['watermark', 'effectLogo']],
  ['set-code-choice', ['setCode', 'choice']],
  ['set-code-custom', ['setCode', 'custom']],
  ['passcode-choice', ['passcode', 'choice']],
  ['passcode-custom', ['passcode', 'custom']],
  ['back-mode', ['back', 'mode']],
  ['pdf-format', ['pdf', 'format']],
  ['pdf-scale', ['pdf', 'scale']],
  ['pdf-bleed', ['pdf', 'bleed']],
  ['pdf-gap', ['pdf', 'gap']],
  ['pdf-cut-border', ['pdf', 'cutBorder']],
  ['pdf-crop-marks', ['pdf', 'cropMarks']],
  ['pdf-safety-margin', ['pdf', 'safetyMargin']],
  ['pdf-registration-marks', ['pdf', 'registrationMarks']],
]);
const INHERIT = Object.freeze({ choice: 'inherit', custom: '' });

/** Tiles and edit groups of a C01 document in first-copy order (the order of every owner row). */
export function ownerOrderOf(doc) {
  const tileOrder = [];
  const groupOrder = [];
  const tiles = new Set();
  const groups = new Set();
  for (const c of doc.copies) {
    if (!tiles.has(c.tileId)) {
      tiles.add(c.tileId);
      tileOrder.push(c.tileId);
    }
    if (!groups.has(c.editGroupId)) {
      groups.add(c.editGroupId);
      groupOrder.push(c.editGroupId);
    }
  }
  return { tileOrder, groupOrder };
}

/**
 * The settings record of a committed document: values as P04's readSettings() gives them, the
 * per-tile assigned set number (setNumberOf(tileId) → positive integer or null), the per-edit
 * printed field choices (choicesOf(editGroupId) → { setCode?, passcode?, watermarkText? } each
 * { choice, custom }, absent = inherit) and the retained custom back's attachment ID (kept even
 * while another back is selected). Values are copied as given, never clamped: checkSettings
 * refuses any that do not fit.
 */
export function settingsDataOf(values, { doc, setNumberOf = () => null, choicesOf = () => ({}), backAttachmentId = null }) {
  const data = { watermark: {}, setCode: {}, passcode: {}, back: {}, pdf: {} };
  for (const [control, [key, sub]] of SETTINGS_CONTROLS) {
    if (sub) data[key][sub] = values[control];
    else data[key] = values[control];
  }
  data.back.attachmentId = backAttachmentId;
  const { tileOrder, groupOrder } = ownerOrderOf(doc);
  data.byTile = tileOrder.map((tileId) => ({ tileId, setNumber: setNumberOf(tileId) ?? null }));
  data.byEdit = groupOrder.map((editGroupId) => {
    const chosen = choicesOf(editGroupId) || {};
    const pick = (key) => (chosen[key] ? { choice: chosen[key].choice, custom: chosen[key].custom } : { ...INHERIT });
    return { editGroupId, setCode: pick('setCode'), passcode: pick('passcode'), watermarkText: pick('watermarkText') };
  });
  // The same key order as DEFAULT_SETTINGS (nested objects too), so equal documents give equal bytes
  const ordered = (shape, value) =>
    isRecord(shape) ? Object.fromEntries(Object.keys(shape).map((key) => [key, value[key]])) : value;
  return Object.fromEntries(Object.keys(DEFAULT_SETTINGS).map((key) => [key, ordered(DEFAULT_SETTINGS[key], data[key])]));
}

/**
 * The control values (keyed like readSettings) of a checked settings record, for applying a
 * project without user events or a preference write. Per-tile, per-edit and back bytes rows are
 * the app's own state, not controls.
 */
export function controlValuesOf(data) {
  const values = {};
  for (const [control, [key, sub]] of SETTINGS_CONTROLS) values[control] = sub ? data[key][sub] : data[key];
  return values;
}

// ---------------------------------------------------------------------------------------------
// Interim producer globals (until the P03/P04/P12/P06 captures land)
//
// A document with no cards still needs the six producer records: their per-owner arrays are
// empty and only the global values come from today's controls (readSettings() values). These are
// exact, documented mappings, never guesses: Lo-Fi/Hi-Fi (C04: only a true switch is Hi-Fi), the
// historical text toggle (C06 R9.7: true → edison, false → none), the S1 edition select (prints
// the literal English strings, so '1st Edition' is C08 first-en). Selection defaults to X03
// None/None; a host with P03's selectors passes P03's own capture instead. A value the current
// controls cannot show (goat, a non-English first edition) is refused on Open as
// binding-unavailable, never substituted. Selection is restored by P03's own project hooks
// (js/selection.js createSelection: prepare / install), never through settings controls, so
// globalControlValuesOf does not cover it.

const S1_EDITIONS = Object.freeze([
  ['none', 'none'],
  ['1st Edition', 'first-en'],
  ['LIMITED EDITION', 'limited'],
  ['SPEED DUEL', 'speed'],
  ['DUEL TERMINAL', 'terminal'],
  ['custom', 'custom'],
]);
const ERRATA_MODES = Object.freeze([
  [true, 'edison'],
  [false, 'none'],
]);
const mapFrom = (pairs, value) => (pairs.find(([from]) => from === value) || [])[1];
const mapTo = (pairs, value) => (pairs.find(([, to]) => to === value) || [])[0];

/**
 * The selection, quality, composition, text, images and typography records of a document with no
 * cards, from readSettings() values. A value that has no mapping is left undefined, which the
 * record checks refuse by name.
 */
export function globalRecordsOf(values) {
  return {
    selection: { formatId: null, banlistId: null, snapshot: null, byTile: [] },
    quality: { assetMode: values['asset-mode-switch'] === true ? 'lossless' : 'standard' },
    composition: { byEdit: [] },
    // P12's errata-mode radio (none/edison/goat) when P04 has it, else the S1 toggle
    text: {
      globalMode: own(values, 'errata-mode') ? values['errata-mode'] : mapFrom(ERRATA_MODES, values['edison-errata-toggle']),
      byEdit: [],
    },
    images: { byTile: [], byEdit: [] },
    typography: {
      globalEdition: { choice: mapFrom(S1_EDITIONS, values['edition-choice']), custom: values['edition-custom'] },
      byEdit: [],
    },
  };
}

/**
 * The control values (keyed like readSettings) of checked producer globals, for applying a project
 * without user events. `current` is readSettings() now: it says which historical text control the
 * app has (P12's errata-mode radio or the S1 toggle). Throws ProjectError('binding-unavailable')
 * for a historical mode or edition the current controls cannot show. The selection pair is not a
 * control: P03's install restores it.
 */
export function globalControlValuesOf(records, current = {}) {
  const unavailable = (slot, path) => {
    throw new ProjectError('binding-unavailable', { slot, path, reason: 'control' });
  };
  const radio = own(current, 'errata-mode');
  const errata = radio ? records.text.globalMode : mapTo(ERRATA_MODES, records.text.globalMode);
  if (errata === undefined) unavailable('text', 'data.globalMode');
  const edition = mapTo(S1_EDITIONS, records.typography.globalEdition.choice);
  if (edition === undefined) unavailable('typography', 'data.globalEdition.choice');
  return {
    'asset-mode-switch': records.quality.assetMode === 'lossless',
    [radio ? 'errata-mode' : 'edison-errata-toggle']: errata,
    'edition-choice': edition,
    'edition-custom': records.typography.globalEdition.custom,
  };
}

// ---------------------------------------------------------------------------------------------
// Producer records: structure and joins here, values by the producer's validator

/** The settings and image references to attachments, as { attachmentId, slot, path, owner }, in record order. */
export function attachmentRefs(records) {
  const refs = [];
  const add = (attachmentId, slot, path, owner) => refs.push({ attachmentId, slot, path, owner });
  const images = records.images;
  if (isRecord(images)) {
    (Array.isArray(images.byTile) ? images.byTile : []).forEach((row, i) => {
      if (isRecord(row) && isRecord(row.base) && isString(row.base.attachmentId)) {
        add(row.base.attachmentId, 'images', `data.byTile[${i}].base.attachmentId`, { tileId: row.tileId });
      }
    });
    (Array.isArray(images.byEdit) ? images.byEdit : []).forEach((row, i) => {
      if (!isRecord(row)) return;
      for (const layer of ['foreground', 'background']) {
        if (isRecord(row[layer]) && isString(row[layer].attachmentId)) {
          add(row[layer].attachmentId, 'images', `data.byEdit[${i}].${layer}.attachmentId`, { editGroupId: row.editGroupId });
        }
      }
    });
  }
  const back = isRecord(records.settings) ? records.settings.back : null;
  if (isRecord(back) && isString(back.attachmentId)) add(back.attachmentId, 'settings', 'data.back.attachmentId', { role: 'back' });
  return refs;
}

function checkQuality(issues, data) {
  const check = slotChecker(issues, 'quality');
  if (!check.exact(data, ['assetMode'], 'data')) return;
  check.field(data.assetMode === 'standard' || data.assetMode === 'lossless', 'data.assetMode');
}

const C02_DESCRIPTOR = ['contract', 'version', 'datasetId', 'datasetVersion', 'asOf', 'sha256'];

function checkSelection(issues, data, owners, ctx) {
  const check = slotChecker(issues, 'selection');
  if (!check.exact(data, ['formatId', 'banlistId', 'snapshot', 'byTile'], 'data')) return;
  check.field(data.formatId === null || isId(data.formatId), 'data.formatId');
  check.field(data.banlistId === null || isId(data.banlistId), 'data.banlistId');
  if (data.formatId === null && data.banlistId === null) {
    // None/None: no snapshot and no rows, even with a populated deck (X03)
    check.field(data.snapshot === null, 'data.snapshot', 'value');
    check.field(Array.isArray(data.byTile) && data.byTile.length === 0, 'data.byTile', 'value');
    return;
  }
  if (check.exact(data.snapshot, C02_DESCRIPTOR, 'data.snapshot')) {
    const s = data.snapshot;
    check.field(s.contract === 'C02' && s.version === 1, 'data.snapshot.version', 'version');
    check.field(s.datasetId === REFERENCE_DATASET, 'data.snapshot.datasetId');
    check.field(isId(s.datasetVersion), 'data.snapshot.datasetVersion');
    check.field(isString(s.asOf) && /^\d{4}-\d{2}-\d{2}$/.test(s.asOf), 'data.snapshot.asOf');
    check.field(isString(s.sha256) && SHA256_HEX.test(s.sha256), 'data.snapshot.sha256');
  }
  if (checkOwnerRows(check, data.byTile, 'data.byTile', 'tileId', owners.tileOrder)) {
    data.byTile.forEach((row, i) => {
      const path = `data.byTile[${i}]`;
      if (!check.exact(row, ['tileId', 'canonicalId', 'pool', 'restriction'], path)) return;
      const tile = owners.tiles.get(row.tileId);
      // An unresolved catalog claim can have a null effective identity. The exact identity
      // and query results are recomputed by P03 after C02 has been verified.
      const expected = CATALOG_KINDS.includes(tile.kind) ? tile.canonicalId : null;
      check.field(row.canonicalId === null || row.canonicalId === expected, `${path}.canonicalId`, 'identity');
    });
  }
  // The query results themselves are recomputed by P03 against the verified C02 view (checkDocument)
}

const TEXT_MODES = ['none', 'edison', 'goat'];
const EDITIONS = ['none', 'first-en', 'first-fr', 'first-de', 'first-it', 'first-pt', 'first-es', 'limited', 'speed',
  'terminal', 'custom'];

function checkByEditRecord(issues, slot, data, owners, ctx, globals, { deferProducer = false } = {}) {
  const check = slotChecker(issues, slot);
  const keys = [...Object.keys(globals), 'byEdit'];
  if (!check.exact(data, keys, 'data')) return;
  for (const [key, test] of Object.entries(globals)) test(check, data[key], `data.${key}`);
  if (!checkOwnerRows(check, data.byEdit, 'data.byEdit', 'editGroupId', owners.groupOrder)) return;
  // A producer that needs verified installed data (C06 history packs) runs after verification
  if (!deferProducer) runProducer(issues, slot, data, owners, ctx);
}

function checkImages(issues, data, owners, ctx) {
  const check = slotChecker(issues, 'images');
  if (!check.exact(data, ['byTile', 'byEdit'], 'data')) return;
  const tilesOk = checkOwnerRows(check, data.byTile, 'data.byTile', 'tileId', owners.tileOrder);
  const groupsOk = checkOwnerRows(check, data.byEdit, 'data.byEdit', 'editGroupId', owners.groupOrder);
  if (!tilesOk || !groupsOk) return;
  data.byTile.forEach((row, i) => {
    const path = `data.byTile[${i}]`;
    if (!check.exact(row, ['tileId', 'base'], path)) return;
    const tile = owners.tiles.get(row.tileId);
    if (row.base === null) {
      // An intentionally blank source: never for a selected catalog artwork (it needs content)
      check.field(tile.artworkId === null, `${path}.base`, 'missing-bytes');
      return;
    }
    if (!check.exact(row.base, ['artworkId', 'attachmentId'], `${path}.base`)) return;
    check.field(isString(row.base.attachmentId) && ATTACHMENT_ID.test(row.base.attachmentId), `${path}.base.attachmentId`);
    // The tile's selected base matches its C01 artwork (null for a local base without a catalog ID)
    check.field(row.base.artworkId === tile.artworkId, `${path}.base.artworkId`, 'identity');
  });
  data.byEdit.forEach((row, i) => {
    const path = `data.byEdit[${i}]`;
    if (!isRecord(row)) return;
    for (const layer of ['foreground', 'background']) {
      if (!own(row, layer)) continue;
      const value = row[layer];
      if (value === null) continue;
      if (!isRecord(value) || !isString(value.attachmentId) || !ATTACHMENT_ID.test(value.attachmentId)) {
        check.bad(`${path}.${layer}`, 'value');
      }
    }
  });
  runProducer(issues, 'images', data, owners, ctx);
}

/**
 * The producer's value check for one record. Producers export validate(data, { owners, deck })
 * that either throws an error with .code/.details or .message, or returns a list of problems
 * [{ path | field, reason, editGroupId?, tileId? }] (empty when valid; each one is reported). A
 * record with owners and no producer validator is refused (fail closed), never accepted unchecked.
 */
function runProducer(issues, slot, data, owners, ctx) {
  const validator = ctx.validators && ctx.validators[slot];
  const hasRows = owners.tileOrder.length > 0 || slot === 'selection';
  if (!validator) {
    if (hasRows) issues.add('binding-unavailable', { slot });
    return;
  }
  try {
    const problems = validator(data, {
      owners,
      deck: ctx.deckRecord,
      reference: ctx.reference,
      mode: ctx.mode,
      language: ctx.language,
      datasets: ctx.datasets || new Map(),
      text: ctx.text,
    });
    if (problems !== undefined && !Array.isArray(problems)) {
      issues.add('binding-unavailable', { slot, reason: 'validator-result' });
      return;
    }
    for (const p of problems || []) {
      const where = isRecord(p) ? p : {};
      const owner = {};
      if (isId(where.editGroupId)) owner.editGroupId = where.editGroupId;
      if (isId(where.tileId)) owner.tileId = where.tileId;
      const path = isString(where.path) ? where.path : isString(where.field) ? `data.${where.field}` : 'data';
      issues.add('slot', { slot, path, reason: isString(where.reason) ? where.reason : 'invalid', ...owner });
    }
  } catch (error) {
    if (error instanceof ProjectError) {
      issues.add(error.code, { slot, ...error.details });
    } else {
      const details = error && typeof error === 'object' && error.details && typeof error.details === 'object' ? error.details : {};
      issues.add('slot', { slot, path: details.path || 'data', reason: (error && (error.code || error.reason)) || 'invalid', ...details });
    }
  }
}

// ---------------------------------------------------------------------------------------------
// Token origin and catalog ownership (F5, C02 v1 revision 2) and AR-01 link ownership

/**
 * Checks catalog claims against the installed, verified C02 view. Throws on a verified
 * contradiction; returns the tile IDs whose identity stays unverified (unknown individuals in a
 * valid snapshot keep their editable content and get no exchange eligibility).
 */
function checkIdentities(issues, owners, view) {
  const unverified = [];
  const bad = (tile, reason, extra = {}) =>
    issues.add('identity', { slot: 'deck', tileId: tile.tileId, copyIds: tile.copies.map((c) => c.copyId), reason, ...extra });
  for (const tile of owners.tiles.values()) {
    if (!CATALOG_KINDS.includes(tile.kind)) continue;
    if (tile.canonicalId === null) {
      unverified.push(tile.tileId);
      continue;
    }
    const owner = view.resolve(tile.canonicalId);
    if (owner.match === 'alias' || (owner.match === 'primary' && owner.canonicalId !== tile.canonicalId)) {
      bad(tile, 'not-canonical', { canonicalId: tile.canonicalId });
      continue;
    }
    const primaryKnown = owner.match === 'primary';
    let artworkKnown = primaryKnown;
    if (primaryKnown && tile.artworkId !== null) {
      const art = view.resolve(tile.artworkId);
      if (art.match === 'primary' || art.match === 'alias') {
        if (art.canonicalId !== tile.canonicalId || art.artworkId !== tile.artworkId) {
          bad(tile, 'artwork-owner', { artworkId: tile.artworkId });
          continue;
        }
      } else {
        artworkKnown = false; // ambiguous or unknown image lookup: keep as unverified (K9)
      }
    }
    for (const copy of tile.copies) {
      if (copy.rawPasscode === null) continue;
      const raw = view.resolve(copy.rawPasscode);
      if (raw.canonicalId !== null && raw.canonicalId !== tile.canonicalId) {
        bad(tile, 'raw-owner', { copyId: copy.copyId });
      }
    }
    // A known primary's origin must agree even when its selected artwork is unverified.
    const status = primaryKnown ? view.tokenStatus(tile.canonicalId) : 'unknown';
    if (tile.kind === 'catalogToken' && status === 'nonToken') bad(tile, 'token-claim');
    else if (tile.kind === 'catalog' && status === 'token') bad(tile, 'token-unclaimed');
    else if (status === 'unknown' || !artworkKnown) unverified.push(tile.tileId);
  }
  // AR-01: every linked tile needs a resolved owner and an artwork verified for it
  for (const tile of owners.tiles.values()) {
    if (tile.artLinkId !== null && unverified.includes(tile.tileId)) {
      issues.add('link', { slot: 'deck', artLinkId: tile.artLinkId, tileId: tile.tileId, reason: 'unverified-owner' });
    }
  }
  return unverified;
}

/** AR-01 joins outside the deck: each linked tile has its own C07 base with its own artwork. */
function checkLinkBases(issues, owners, images) {
  if (!isRecord(images) || !Array.isArray(images.byTile)) return;
  const bases = new Map(images.byTile.filter(isRecord).map((row) => [row.tileId, row.base]));
  for (const tile of owners.tiles.values()) {
    if (tile.artLinkId === null) continue;
    const base = bases.get(tile.tileId);
    if (!isRecord(base) || base.artworkId !== tile.artworkId) {
      issues.add('link', { slot: 'images', artLinkId: tile.artLinkId, tileId: tile.tileId, reason: 'base' });
    }
  }
}

// ---------------------------------------------------------------------------------------------
// Installed resources (assets/runtime-resources.json from P08) and requirement closure

const APP_ROOT = new URL('../../', import.meta.url);

/** Reads one installed app-relative file (same origin, never a cache or another host). */
export async function readInstalledFile(path) {
  const url = new URL(path, APP_ROOT);
  if (url.origin !== APP_ROOT.origin || !url.href.startsWith(APP_ROOT.href)) throw new Error('outside app');
  const res = await fetch(url, { cache: 'no-store', credentials: 'same-origin', redirect: 'error' });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return new Uint8Array(await res.arrayBuffer());
}

export async function sha256Hex(bytes) {
  // Web Crypto exists only in a secure context (https, localhost, 127.0.0.1): say so by name
  if (!globalThis.crypto || !globalThis.crypto.subtle) throw new ProjectError('requires', { reason: 'insecure' });
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

function isSafeAppPath(path) {
  if (!isString(path) || path === '' || path.length > 512) return false;
  if (/[\u0000-\u001f\u007f\\:?#%]/.test(path)) return false;
  if (path.startsWith('/')) return false;
  return path.split('/').every((seg) => seg !== '' && seg !== '.' && seg !== '..' && seg.trim() === seg);
}

/**
 * The validated declaration: Map of `${kind}\0${id}` → { kind, id, version, files: [{ path, sha256 }] }.
 * Throws ProjectError('requires', { reason: 'declaration', field }).
 */
export function readDeclaration(tree) {
  const bad = (field, why) => {
    throw new ProjectError('requires', { reason: 'declaration', field, why });
  };
  if (!isRecord(tree)) bad('', 'object');
  for (const key of Object.keys(tree)) if (key !== 'version' && key !== 'resources') bad(key, 'unknown-field');
  if (tree.version !== 1) bad('version', 'version');
  if (!Array.isArray(tree.resources)) bad('resources', 'array');
  const out = new Map();
  const digests = new Map();
  tree.resources.forEach((res, i) => {
    const path = `resources[${i}]`;
    if (!isRecord(res)) bad(path, 'object');
    for (const key of Object.keys(res)) if (!['kind', 'id', 'version', 'files'].includes(key)) bad(`${path}.${key}`, 'unknown-field');
    if (!REQUIRE_KINDS.includes(res.kind)) bad(`${path}.kind`, 'value');
    if (!isId(res.id) || !isId(res.version)) bad(path, 'value');
    if (!Array.isArray(res.files) || res.files.length === 0) bad(`${path}.files`, 'array');
    const files = res.files.map((file, j) => {
      const at = `${path}.files[${j}]`;
      if (!isRecord(file)) bad(at, 'object');
      for (const key of Object.keys(file)) if (key !== 'path' && key !== 'sha256') bad(`${at}.${key}`, 'unknown-field');
      if (!isSafeAppPath(file.path)) bad(`${at}.path`, 'unsafe-path');
      if (!isString(file.sha256) || !SHA256_HEX.test(file.sha256)) bad(`${at}.sha256`, 'value');
      const prior = digests.get(file.path);
      if (prior !== undefined && prior !== file.sha256) bad(`${at}.sha256`, 'conflict');
      digests.set(file.path, file.sha256);
      return Object.freeze({ path: file.path, sha256: file.sha256 });
    });
    const key = requireKey(res);
    if (out.has(key)) bad(path, 'duplicate');
    out.set(key, Object.freeze({ kind: res.kind, id: res.id, version: res.version, files: Object.freeze(files) }));
  });
  return out;
}

/** Required datasets are derived independently of the document's effective render models. */
function deriveDataRequirements(records, owners) {
  const need = new Map();
  const add = (kind, id, version = null, from = '') => {
    const key = requireKey({ kind, id });
    const prior = need.get(key);
    if (prior && prior.version !== null && version !== null && prior.version !== version) {
      throw new ProjectError('requires', { reason: 'inconsistent', kind, id, from });
    }
    need.set(key, { kind, id, version: (prior && prior.version) || version });
  };
  for (const tile of owners.tiles.values()) {
    if (CATALOG_KINDS.includes(tile.kind)) {
      add('data', REFERENCE_DATASET, null, 'deck');
      break;
    }
  }
  const selection = records.selection;
  if (isRecord(selection) && isRecord(selection.snapshot)) {
    add('data', selection.snapshot.datasetId, selection.snapshot.datasetVersion, 'selection');
  }
  const text = records.text;
  if (isRecord(text) && Array.isArray(text.byEdit)) {
    for (const row of text.byEdit) {
      if (isRecord(row) && isRecord(row.history) && isId(row.history.datasetId) && isId(row.history.version)) {
        add('data', row.history.datasetId, row.history.version, 'text');
      }
    }
  }
  return need;
}

/** Frame, font and render dependencies come from validated records and the verified data context. */
function deriveAssetRequirements(records, owners, ctx, checked) {
  const need = new Map();
  const add = (kind, id) => need.set(requireKey({ kind, id }), { kind, id, version: null });
  const back = records.settings.back.mode;
  if (back !== 'none' && back !== 'custom') add('render', `back:${back}`);
  if (owners.tileOrder.length > 0) {
    const planned = ctx.assetRequirements(records, owners, checked);
    if (!Array.isArray(planned)) throw new ProjectError('binding-unavailable', { slot: 'requires', reason: 'validator-result' });
    for (const item of planned) {
      if (!isRecord(item) || !REQUIRE_KINDS.includes(item.kind) || item.kind === 'data' || !isId(item.id)) {
        throw new ProjectError('binding-unavailable', { slot: 'requires', reason: 'validator-result' });
      }
      add(item.kind, item.id);
    }
  }
  return need;
}

/** Match one independently derived requirement set, or pin its versions for Save. */
function checkRequiredTriples(need, listed, declaration, issues) {
  if (listed !== null) {
    const byKey = new Map(listed.map((r) => [requireKey(r), r]));
    for (const [key, n] of need) {
      const r = byKey.get(key);
      if (!r) issues.add('requires', { reason: 'missing-triple', kind: n.kind, id: n.id });
      else if (n.version !== null && r.version !== n.version) {
        issues.add('requires', { reason: 'inconsistent', kind: n.kind, id: n.id, version: r.version });
      }
    }
    for (const [key, r] of byKey) {
      if (!need.has(key)) issues.add('requires', { reason: 'extra-triple', kind: r.kind, id: r.id });
    }
    return listed;
  }
  const requires = [];
  for (const n of need.values()) {
    const installed = declaration?.get(requireKey(n));
    if (!installed) issues.add('requires', { reason: 'not-installed', kind: n.kind, id: n.id });
    else if (n.version !== null && installed.version !== n.version) {
      issues.add('requires', { reason: 'version', kind: n.kind, id: n.id, version: n.version, installed: installed.version });
    } else requires.push({ kind: n.kind, id: n.id, version: installed.version });
  }
  return requires;
}

/**
 * Checks each required triple against the installed declaration and hashes every declared file.
 * Returns Map key → verified bytes by path (for data resources the caller reopens, e.g. C02).
 */
export async function verifyRequirements(requires, declaration, { readFile = readInstalledFile, signal } = {}) {
  if (requires.length > 0 && !declaration) throw new ProjectError('requires', { reason: 'declaration', field: '' });
  const verified = new Map();
  for (const req of requires) {
    const res = declaration.get(requireKey(req));
    if (!res) throw new ProjectError('requires', { reason: 'not-installed', kind: req.kind, id: req.id, version: req.version });
    if (res.version !== req.version) {
      throw new ProjectError('requires', { reason: 'version', kind: req.kind, id: req.id, version: req.version, installed: res.version });
    }
    const files = new Map();
    for (const file of res.files) {
      if (signal && signal.aborted) throw new ProjectError('cancelled', {});
      let bytes;
      try {
        bytes = await readFile(file.path);
      } catch {
        throw new ProjectError('requires', { reason: 'unreadable', kind: req.kind, id: req.id, path: file.path });
      }
      if ((await sha256Hex(bytes)) !== file.sha256) {
        throw new ProjectError('requires', { reason: 'hash', kind: req.kind, id: req.id, path: file.path });
      }
      files.set(file.path, bytes);
    }
    verified.set(requireKey(req), files);
  }
  if (signal?.aborted) throw new ProjectError('cancelled');
  return verified;
}

/** The verified pf-reference bytes as { manifest, index } for js/reference.js openSnapshot. */
export function referenceBytesOf(verified, version) {
  const files = verified.get(requireKey({ kind: 'data', id: REFERENCE_DATASET }));
  if (!files) return null;
  const pick = (name) => [...files].find(([path]) => path === name || path.endsWith(`/${name}`));
  const manifest = pick('manifest.json');
  const index = pick('index.json');
  if (!manifest || !index) {
    throw new ProjectError('requires', { reason: 'declaration', kind: 'data', id: REFERENCE_DATASET, version, field: 'files' });
  }
  return { manifest: manifest[1], index: index[1] };
}

// ---------------------------------------------------------------------------------------------
// The whole document

/**
 * Checks a complete document (the parts of validateManifest, or a captured Save candidate).
 *
 * ctx = {
 *   mode: 'open' | 'save',
 *   validators: { selection?, composition?, text?, images?, typography? }   producer value checks
 *   customTypes: string[]                registered creator type keys (js/custom_card.js); required
 *                                        when a group has a creator type (else binding-unavailable)
 *   assetRequirements(records, owners, { reference, datasets, unverified, language })
 *                                        pure C04 plan → [{ kind, id }] (frames, fonts, renderer);
 *                                        required for any non-empty deck (else binding-unavailable),
 *                                        called after data and all producer values are checked
 *   declaration: Map | null              readDeclaration of the installed runtime-resources.json
 *   readFile(path)                       installed file bytes (default readInstalledFile)
 *   openReference({ manifest, index })   js/reference.js openSnapshot (C02 view from verified bytes)
 *   signal
 * }
 * Save derives the requirement versions from the installed declaration; Open compares each
 * partition of the manifest's triples with its independently derived set before verification.
 * Verify datasets before deriving the exact frame, font and render requirements. Returns
 * { owners, requires, reference, unverified, datasets, language }. The candidate's prepare step
 * can use the same verified data and language as assetRequirements without reading them again.
 * Throws ProjectError (Save: 'unsupported' with all issues when there are several).
 */
export async function checkDocument(parts, ctx) {
  const mode = ctx.mode === 'save' ? 'save' : 'open';
  const issues = new Issues(mode);
  const { records } = parts;

  const owners = checkDeck(issues, records.deck, ctx);
  if (!owners) {
    issues.finish();
    throw new ProjectError('slot', { slot: 'deck', path: 'data', reason: 'invalid' });
  }
  // The project's own content language (C06 requestedLocale), never the live app's
  const language = isRecord(records.settings) && LANGS.includes(records.settings.lang) ? records.settings.lang : null;
  const local = { ...ctx, mode, deckRecord: records.deck, language, datasets: new Map(), text: records.text };
  checkSelection(issues, records.selection, owners, local);
  checkQuality(issues, records.quality);
  checkByEditRecord(issues, 'composition', records.composition, owners, local, {});
  checkByEditRecord(
    issues,
    'text',
    records.text,
    owners,
    local,
    { globalMode: (check, v, path) => check.field(TEXT_MODES.includes(v), path) },
    { deferProducer: true },
  );
  checkImages(issues, records.images, owners, local);
  checkByEditRecord(issues, 'typography', records.typography, owners, local, {
    globalEdition: (check, v, path) => checkChoice(check, v, path, EDITIONS),
  });
  checkSettings(issues, records.settings, owners);
  checkLinkBases(issues, owners, records.images);

  // Attachment closure: every reference has a row, every row is referenced
  const rows = new Set(parts.attachments.map((a) => a.id));
  const used = new Set();
  for (const ref of attachmentRefs(records)) {
    used.add(ref.attachmentId);
    if (!rows.has(ref.attachmentId)) issues.add('attachment-missing', ref);
  }
  for (const id of rows) if (!used.has(id)) issues.add('attachment-unreferenced', { attachmentId: id });

  // Every non-empty document needs an actual producer resource plan. Check for its
  // absence before reading any installed resource, even though the plan runs later.
  if (owners.tileOrder.length > 0 && typeof ctx.assetRequirements !== 'function') {
    issues.add('binding-unavailable', { slot: 'requires' });
  }

  // Verify exactly the datasets independently required by the records before any
  // producer resolves effective models or their rendering dependencies.
  let dataNeed;
  try {
    dataNeed = deriveDataRequirements(records, owners);
  } catch (error) {
    if (!(error instanceof ProjectError) || error.code === 'cancelled') throw error;
    issues.add(error.code, error.details);
    dataNeed = new Map();
  }
  const listedData = mode === 'open' ? parts.requires.filter((r) => r.kind === 'data') : null;
  const dataRequires = checkRequiredTriples(dataNeed, listedData, ctx.declaration, issues);
  issues.finish();

  const verified = await verifyRequirements(dataRequires, ctx.declaration, { readFile: ctx.readFile, signal: ctx.signal });

  // F5: catalog claims against the installed, verified C02 snapshot (independent of selectors)
  let reference = null;
  let unverified = [];
  const refTriple = dataRequires.find((r) => r.id === REFERENCE_DATASET);
  if (refTriple) {
    const bytes = referenceBytesOf(verified, refTriple.version);
    try {
      reference = await ctx.openReference(bytes);
    } catch (error) {
      throw new ProjectError('requires', { reason: 'data', kind: 'data', id: REFERENCE_DATASET, why: error && error.reason });
    }
    if (reference.descriptor.datasetVersion !== refTriple.version) {
      throw new ProjectError('requires', { reason: 'version', kind: 'data', id: REFERENCE_DATASET, installed: reference.descriptor.datasetVersion });
    }
    if (isRecord(records.selection.snapshot)) {
      const sel = records.selection;
      for (const key of C02_DESCRIPTOR) {
        if (sel.snapshot[key] !== reference.descriptor[key]) {
          throw new ProjectError('slot', { slot: 'selection', path: `data.snapshot.${key}`, reason: 'snapshot' });
        }
      }
    }
    const after = new Issues(mode);
    unverified = checkIdentities(after, owners, reference);
    after.finish();
  }
  // Verified installed datasets by ID, including their declared digests (C06 opens history packs
  // from these exact bytes and pins, never from the live app's loaded copies).
  const datasets = new Map();
  for (const r of dataRequires) {
    const key = requireKey(r);
    const digests = new Map(ctx.declaration.get(key).files.map(({ path, sha256 }) => [path, sha256]));
    datasets.set(r.id, { version: r.version, files: verified.get(key), digests });
  }
  const after = new Issues(mode);
  // C06 text: P12 validates rows, sources and recorded history against the verified packs
  // (any shape problem has already been reported: issues.finish() above throws before this point)
  runProducer(after, 'text', records.text, owners, { ...local, reference, datasets });
  // A chosen Format or Banlist: P03 recomputes every row against the same verified view (X03)
  const sel = records.selection;
  if (sel.formatId !== null || sel.banlistId !== null) {
    runProducer(after, 'selection', sel, owners, { ...local, reference, datasets });
  }
  after.finish();

  // Producers can now derive the exact resource plan from checked, detached inputs.
  // Check its non-data triples separately; the already verified datasets are not read again.
  if (ctx.signal?.aborted) throw new ProjectError('cancelled');
  const assetNeed = deriveAssetRequirements(records, owners, ctx, { reference, datasets, unverified, language });
  const listedAssets = mode === 'open' ? parts.requires.filter((r) => r.kind !== 'data') : null;
  const assetIssues = new Issues(mode);
  const assetRequires = checkRequiredTriples(assetNeed, listedAssets, ctx.declaration, assetIssues);
  assetIssues.finish();
  await verifyRequirements(assetRequires, ctx.declaration, { readFile: ctx.readFile, signal: ctx.signal });

  const requires = mode === 'open' ? parts.requires : [...dataRequires, ...assetRequires].sort(
    (a, b) => (a.kind === b.kind ? (a.id < b.id ? -1 : a.id > b.id ? 1 : 0) : a.kind < b.kind ? -1 : 1),
  );
  return { owners, requires, reference, unverified, datasets, language };
}
