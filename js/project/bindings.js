/**
 * Portable project bindings (C03, owned by P13): what the manifest of a .pfproject file must
 * say, and how its eight records join into one document.
 *
 *   validateManifest(tree)             the envelope: format, coherent envelope/slot versions,
 *                                      the attachment rows and the requirement triples
 *   checkDocument(parts, ctx)          current-version records against their bindings, owner joins between
 *                                      records, attachment closure, requirements and Token origin (F5)
 *   checkOpenDocument(parts, ctx)      validate Open and migrate only a representable legacy document
 *   buildManifest(parts)               the versioned manifest of a checked document
 *   deckRecordOf / deckFromRecord      the P13 deck adapter over C01 v1 revision 2
 *   DEFAULT_SETTINGS, settings checks  the P13 settings record
 *   readDeclaration, verifyRequirements  installed resources (assets/runtime-resources.json, P08)
 *
 * parts = { version, settingsRevision, records: { deck, selection, …, settings } (each the record's `data`),
 *           attachments: [{ id, mime, byteLength, widthPx, heightPx }], requires: [{ kind, id, version }],
 *           studio? (independently versioned, outside the render records) }
 *
 * Nothing here repairs, defaults or guesses: a value is either exactly valid or the whole document
 * is refused with a ProjectError naming the record, the owner and the reason. Save collects every
 * problem (mode 'save'); Open stops at the first (mode 'open'). No DOM, no storage, no network:
 * installed files are read only through ctx.readFile (same-origin by default, see readInstalledFile).
 */

import { DEFAULT_PDF_IMAGE_FORMAT, PDF_IMAGE_FORMAT_CONTROL } from '../settings.js';
import { ProjectError, parseStrictJson, checkLimit } from './archive.js';
import { validateCutoutStudio } from './cutout.js';
import { hasImageMaterialCustody } from './controller.js';
import { validateDeck, defaultKeyOf, DeckStateError, SECTIONS, KINDS } from '../deck_state.js';
import { formatSetCode } from '../catalog.js';
import { transferredRestoredOriginal } from '../art_editor.js';
import { LEGACY_BACKGROUND_FRAME_IDS, STYLED_BACKGROUND_FRAME_IDS, hasUploadedForeground } from '../art_placement.js';
import { rebuildProjectSelection } from '../selection.js';
import { olderProjectReference } from './reference_lineage.js';
import {
  isKnownSource, sourcePath, variantFor, VARIANT_LOSSLESS, VARIANT_STANDARD, VARIANT_SHARED,
  appearanceSourceIdentity, loadCheckedLosslessAuthority,
} from '../assets.js';

export const PROJECT_FORMAT = 'ProxyForge.Project';
const LEGACY_PROJECT_VERSION = 1;
export const PROJECT_VERSION = 2;
// The existing v2 format remains the writer default for projects that do not
// need the additional unresolved ordinary-catalog source fact.
export const UNRESOLVED_PROJECT_VERSION = 3;
export const CONVERTED_PROJECT_VERSION = 4;
export const SLOT_VERSION = 1;
export const SETTINGS_SLOT_VERSION = 2;
export const UNRESOLVED_SETTINGS_REVISION = 3;
export const CONVERTED_CATALOG_PROVENANCE = 'catalog-converted-jpeg';

const CONVERTED_IMAGES_REVISION = 2;
const SAVED_PROVIDER_TEXT_REVISION = 2;
const PROJECT_REVISIONS = Object.freeze([
  null,
  Object.freeze({ imagesRevision: SLOT_VERSION, settingsRevision: SLOT_VERSION }),
  Object.freeze({ imagesRevision: SLOT_VERSION, settingsRevision: SETTINGS_SLOT_VERSION }),
  Object.freeze({ imagesRevision: SLOT_VERSION, settingsRevision: UNRESOLVED_SETTINGS_REVISION }),
  Object.freeze({ imagesRevision: CONVERTED_IMAGES_REVISION, settingsRevision: UNRESOLVED_SETTINGS_REVISION }),
]);

function projectRevisions(version) {
  const revisions = Number.isSafeInteger(version) && own(PROJECT_REVISIONS, version) && PROJECT_REVISIONS[version];
  if (!revisions) throw new ProjectError('version', { found: version });
  return revisions;
}

function checkedRevisions(version, settingsRevision) {
  const revisions = projectRevisions(version);
  if ((version === CONVERTED_PROJECT_VERSION || settingsRevision !== undefined) &&
      settingsRevision !== revisions.settingsRevision) {
    throw new ProjectError('slot-version', {
      slot: 'settings', found: Number.isSafeInteger(settingsRevision) ? settingsRevision : null,
    });
  }
  return revisions;
}

function slotVersion(revisions, slot) {
  if (slot === 'images') return revisions.imagesRevision;
  if (slot === 'settings') return revisions.settingsRevision;
  return SLOT_VERSION;
}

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
function slotChecker(issues, slot, owner = {}) {
  const bad = (path, reason, extra = {}) => {
    issues.add('slot', { slot, path, reason, ...owner, ...extra });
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
export function validateManifest(tree, { forSave = false, allowConvertedOpen = false } = {}) {
  if (!isRecord(tree)) throw new ProjectError('envelope', { field: '', reason: 'object' });
  if (!own(tree, 'format') || tree.format !== PROJECT_FORMAT) {
    throw new ProjectError('format', { found: typeof tree.format === 'string' ? tree.format : null });
  }
  const version = own(tree, 'version') && Number.isSafeInteger(tree.version) ? tree.version : null;
  if (version === CONVERTED_PROJECT_VERSION && !forSave && allowConvertedOpen !== true) {
    throw new ProjectError('version', { found: version });
  }
  const revisions = projectRevisions(version);
  const keys = ['format', 'version', 'records', 'attachments', 'requires'];
  const hasStudio = version !== LEGACY_PROJECT_VERSION && own(tree, 'studio');
  if (hasStudio) keys.push('studio');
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
    const savedProviderText = slot === 'text' && version !== LEGACY_PROJECT_VERSION &&
      record.v === SAVED_PROVIDER_TEXT_REVISION;
    if (!own(record, 'v') || (!savedProviderText && record.v !== slotVersion(revisions, slot))) {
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
    if (slot === 'text' && savedProviderText !== own(record.data, 'savedProviderText')) {
      throw new ProjectError('slot', {
        slot, path: 'data.savedProviderText', reason: savedProviderText ? 'missing-field' : 'unknown-field',
      });
    }
    data[slot] = record.data;
  }

  const attachments = checkAttachmentRows(tree.attachments);
  const requires = checkRequireTriples(tree.requires, 'requires');
  if (hasStudio && (!isRecord(tree.studio) || tree.studio.v !== 1)) {
    throw new ProjectError('slot-version', { slot: 'studio', found: tree.studio?.v });
  }
  return { version, records: data, attachments, requires,
    ...(hasStudio ? { studio: validateCutoutStudio(tree.studio) } : {}),
    ...(forSave || version === CONVERTED_PROJECT_VERSION ? { settingsRevision: revisions.settingsRevision } : {}) };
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
export function buildManifest({ version = PROJECT_VERSION, settingsRevision, records, attachments, requires, studio }) {
  if (version === LEGACY_PROJECT_VERSION) throw new ProjectError('version', { found: version });
  const revisions = checkedRevisions(version, settingsRevision);
  const out = { format: PROJECT_FORMAT, version, records: {}, attachments, requires };
  if (studio !== undefined) out.studio = studio;
  for (const slot of SLOTS) {
    const data = records[slot];
    const v = slot === 'text' && isRecord(data) && own(data, 'savedProviderText')
      ? SAVED_PROVIDER_TEXT_REVISION : slotVersion(revisions, slot);
    out.records[slot] = { v, data };
  }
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
    sourceId: typeof sourceIdOf === 'function' ? sourceIdOf(c.copyId) : undefined,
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
        kind: c.kind, canonicalId: c.canonicalId, artworkId: c.artworkId, sourceId: c.sourceId, copies: [] };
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
    const owner = {};
    if (isRecord(copy)) {
      for (const key of ['copyId', 'tileId', 'editGroupId']) {
        if (own(copy, key) && isId(copy[key])) owner[key] = copy[key];
      }
    }
    const copyCheck = slotChecker(issues, 'deck', owner);
    if (isRecord(copy) && !own(copy, 'sourceId')) {
      copyCheck.bad(`${path}.sourceId`, 'unavailable');
      return;
    }
    if (!copyCheck.exact(copy, COPY_FIELDS, path)) return;
    for (const key of ['copyId', 'tileId', 'editGroupId']) check.field(isId(copy[key]), `${path}.${key}`);
    check.field(SECTIONS.includes(copy.section), `${path}.section`);
    check.field(copy.artLinkId === null || isId(copy.artLinkId), `${path}.artLinkId`);
    check.field(KINDS.includes(copy.kind), `${path}.kind`);
    check.field(copy.rawPasscode === null || (isString(copy.rawPasscode) && RAW_DIGITS.test(copy.rawPasscode)), `${path}.rawPasscode`);
    for (const key of ['canonicalId', 'artworkId']) {
      check.field(copy[key] === null || (isString(copy[key]) && CATALOG_ID.test(copy[key])), `${path}.${key}`);
    }
    const validSource = copyCheck.field(copy.sourceId === null || isId(copy.sourceId),
      `${path}.sourceId`, copy.sourceId === undefined ? 'unavailable' : 'value');
    if (!CATALOG_KINDS.includes(copy.kind)) {
      // Local origins carry no catalog identity: a source ID is provenance only (custom derivatives)
      for (const key of ['rawPasscode', 'canonicalId', 'artworkId']) check.field(copy[key] === null, `${path}.${key}`, 'origin');
      if (validSource && copy.kind !== 'custom') copyCheck.field(copy.sourceId === null, `${path}.sourceId`, 'origin');
    } else {
      if (validSource) copyCheck.field(copy.sourceId === null, `${path}.sourceId`, 'origin');
      // An unresolved ordinary catalog copy can retain its chosen artwork. The
      // C01 graph forbids unresolved sharing keys and links, and checkImages
      // still requires the exact selected base and an original attachment.
      if (copy.kind === 'catalogToken') check.field(copy.canonicalId !== null, `${path}.canonicalId`, 'origin');
    }
  });
  if (issues.count > before) return null;

  // Provenance is stripped by deckFromRecord. Check every raw member first so that a tile
  // cannot select one of several source facts when restoring its generated original.
  const sources = new Map();
  data.copies.forEach((copy, i) => {
    if (sources.has(copy.tileId) && sources.get(copy.tileId) !== copy.sourceId) {
      check.bad(`data.copies[${i}].sourceId`, 'mixed-source-provenance', {
        copyId: copy.copyId, tileId: copy.tileId, editGroupId: copy.editGroupId,
      });
    } else {
      sources.set(copy.tileId, copy.sourceId);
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

function checkPrintedOriginal(check, fact, tile, path) {
  const sourcedCustom = tile.kind === 'custom' && tile.sourceId !== null;
  if (!sourcedCustom) {
    check.field(fact === null, path, 'non-applicable');
    return;
  }
  if (!isRecord(fact)) {
    check.bad(path, 'original-unavailable');
    return;
  }
  if (fact.state === 'absent') {
    check.exact(fact, ['state'], path);
    return;
  }
  if (fact.state !== 'digits') {
    check.bad(`${path}.state`, 'original-unavailable');
    return;
  }
  if (!check.exact(fact, ['state', 'digits'], path)) return;
  const digits = fact.digits;
  check.field(isString(digits) && digits.length >= 8 && !/[^0-9]/.test(digits) &&
    /[1-9]/.test(digits), `${path}.digits`, 'original-digits');
}

function unresolvedSelectedCatalog(tile) {
  return tile.kind === 'catalog' && tile.canonicalId === null && tile.artworkId !== null;
}

const isCatalogId = (value) => isString(value) && CATALOG_ID.test(value) && !/[^0-9]/.test(value);

/** Compare the retained printed fact to the accepted selected-ID mapper rule.
 * A missing fact cannot be recovered from the identifier. */
function unresolvedPrintedMatches(fact, artworkId) {
  return isCatalogId(artworkId) && isRecord(fact) && fact.state === 'digits' &&
    fact.digits === artworkId.padStart(8, '0');
}

function checkUnresolvedCatalogSource(check, fact, tile, setNumber, rowPath) {
  const path = `${rowPath}.unresolvedCatalogSource`;
  if (!unresolvedSelectedCatalog(tile)) return check.field(fact === null, path, 'non-applicable');
  if (!check.exact(fact, ['serviceCardId', 'textSourceCardId', 'printedOriginal'], path)) return false;
  check.field(isCatalogId(fact.serviceCardId), `${path}.serviceCardId`);
  check.field(isCatalogId(fact.textSourceCardId), `${path}.textSourceCardId`);
  check.field(isPositiveSafeInteger(setNumber), `${rowPath}.setNumber`, 'original-unavailable');
  if (check.exact(fact.printedOriginal, ['state', 'digits'], `${path}.printedOriginal`)) {
    check.field(unresolvedPrintedMatches(fact.printedOriginal, tile.artworkId), `${path}.printedOriginal`, 'original-digits');
  }
  return true;
}

function checkSettings(issues, data, owners, settingsRevision) {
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
    const unresolvedGroups = new Map();
    data.byTile.forEach((row, i) => {
      const path = `data.byTile[${i}]`;
      const tile = owners.tiles.get(row.tileId);
      const tileCheck = slotChecker(issues, 'settings', { tileId: tile.tileId, editGroupId: tile.editGroupId });
      const keys = settingsRevision === SLOT_VERSION
        ? ['tileId', 'setNumber']
        : ['tileId', 'setNumber', 'sourcePrintedOriginal'];
      if (settingsRevision === UNRESOLVED_SETTINGS_REVISION) keys.push('unresolvedCatalogSource');
      if (!tileCheck.exact(row, keys, path)) return;
      tileCheck.field(row.setNumber === null || isPositiveSafeInteger(row.setNumber),
        `${path}.setNumber`, row.setNumber === undefined ? 'unavailable' : 'value');
      if (settingsRevision === SLOT_VERSION) {
        if (tile.kind === 'custom' && tile.sourceId !== null) {
          tileCheck.bad(`${path}.sourcePrintedOriginal`, 'legacy-original-unavailable');
        }
      } else {
        checkPrintedOriginal(tileCheck, row.sourcePrintedOriginal, tile, `${path}.sourcePrintedOriginal`);
      }
      if (settingsRevision === UNRESOLVED_SETTINGS_REVISION &&
          checkUnresolvedCatalogSource(tileCheck, row.unresolvedCatalogSource, tile, row.setNumber, path) &&
          unresolvedSelectedCatalog(tile)) {
        const serviceId = row.unresolvedCatalogSource.serviceCardId;
        const prior = unresolvedGroups.get(tile.editGroupId);
        if (prior !== undefined && prior !== serviceId) {
          tileCheck.bad(`${path}.unresolvedCatalogSource.serviceCardId`, 'mixed-source-provenance');
        }
        unresolvedGroups.set(tile.editGroupId, serviceId);
      }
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
  if (isRecord(data.pdf) && own(data.pdf, 'imageFormat')) pdfKeys.push('imageFormat');
  if (check.exact(data.pdf, pdfKeys, 'data.pdf')) {
    const pdf = data.pdf;
    if (own(pdf, 'imageFormat')) {
      check.field(pdf.imageFormat === 'jpeg' || pdf.imageFormat === 'lossless', 'data.pdf.imageFormat');
    }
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

function frozenDataRecord(value, fields) {
  return isRecord(value) && Object.isFrozen(value) && Reflect.ownKeys(value).length === fields.length &&
    fields.every((field) => {
      const descriptor = Object.getOwnPropertyDescriptor(value, field);
      return descriptor?.enumerable && own(descriptor, 'value');
    });
}

/** Consume the host's exact same-revision unresolved source receipts for Save.
 * The existing deck/image/text/settings rows own their respective facts. The
 * added versioned row carries only the service, text-source and printed fact
 * that those rows cannot represent. For restored sources the host has already
 * checked the accepted current owner and supplies its actual document instance
 * so the transferred archive origin can be authenticated. Runtime addresses,
 * receipts and stage tokens stay local. */
function captureUnresolvedCatalogSettings(records, attachments, receipts, instance) {
  if (receipts === undefined && !records.deck.copies.some(unresolvedSelectedCatalog)) return null;
  const owners = ownersOf(records.deck);
  const unresolved = [...owners.tiles.values()].filter(unresolvedSelectedCatalog);
  const refuse = (reason, tile) => {
    const owner = tile ? { tileId: tile.tileId, editGroupId: tile.editGroupId,
      copyIds: tile.copies.map(({ copyId }) => copyId) } : {};
    throw new ProjectError('binding-unavailable', { slot: 'settings', reason, ...owner });
  };
  if (!Array.isArray(receipts) || !Object.isFrozen(receipts) || receipts.length !== unresolved.length) {
    refuse('unresolved-source-unavailable', unresolved[0]);
  }
  if (unresolved.length === 0) return null;

  const targets = new Map(unresolved.map((tile) => [tile.tileId, tile]));
  const settings = records.settings;
  if (!Array.isArray(settings?.byTile) || !Array.isArray(records.images?.byTile) ||
      !Array.isArray(records.text?.byEdit) || !LANGS.includes(settings.lang)) {
    refuse('unresolved-source-unavailable', unresolved[0]);
  }
  const settingsByTile = new Map(settings.byTile.map((row) => [row.tileId, row]));
  const imagesByTile = new Map(records.images.byTile.map((row) => [row.tileId, row]));
  const textByGroup = new Map(records.text.byEdit.map((row) => [row.editGroupId, row]));
  const originalRows = new Map(attachments.map((row) => [row.id, row]));
  const facts = new Map();
  for (const receipt of receipts) {
    const archived = isRecord(receipt) && own(receipt, 'stageOriginal');
    if (!frozenDataRecord(receipt, ['tileId', 'editGroupId', 'copyIds', 'canonicalId', 'serviceCardId', 'artworkId',
      'original', 'printedOriginal', archived ? 'stageOriginal' : 'printedReceipt', 'textSource'])) {
      refuse('unresolved-source-unavailable');
    }
    const tile = targets.get(receipt.tileId);
    if (!tile || facts.has(receipt.tileId)) refuse('unresolved-source-coverage', tile);
    const settingsRow = settingsByTile.get(tile.tileId);
    const image = imagesByTile.get(tile.tileId)?.base;
    const textRow = textByGroup.get(tile.editGroupId);
    if (receipt.editGroupId !== tile.editGroupId || receipt.canonicalId !== null ||
        receipt.artworkId !== tile.artworkId || !isCatalogId(receipt.serviceCardId) ||
        !Array.isArray(receipt.copyIds) || !Object.isFrozen(receipt.copyIds) ||
        receipt.copyIds.length !== tile.copies.length ||
        !tile.copies.every((copy, i) => receipt.copyIds[i] === copy.copyId)) {
      refuse('unresolved-source-owner', tile);
    }
    let archiveOrigin = null;
    if (archived) {
      archiveOrigin = transferredRestoredOriginal(receipt.stageOriginal, instance);
      if (!isId(instance) || !archiveOrigin || archiveOrigin.artworkId !== tile.artworkId ||
          archiveOrigin.fact.serviceCardId !== receipt.serviceCardId) {
        refuse('unresolved-source-owner', tile);
      }
    }
    const original = receipt.original;
    const originalFields = ['id', 'mime', 'byteLength', 'widthPx', 'heightPx'];
    const receiptFields = archived ? originalFields : [...originalFields, 'selectedAddress', 'responseAddress'];
    if (!frozenDataRecord(original, receiptFields) ||
        (!archived && (!isId(original.selectedAddress) || !isId(original.responseAddress))) ||
        image?.artworkId !== tile.artworkId || image.attachmentId !== original.id) {
      refuse('unresolved-original-custody', tile);
    }
    const described = originalRows.get(original.id);
    if (!described || !originalFields.every((field) => original[field] === described[field]) ||
        (archiveOrigin && !originalFields.every((field) => original[field] === archiveOrigin.originalRow[field]))) {
      refuse('unresolved-original-custody', tile);
    }
    if (!settingsRow || settingsRow.sourcePrintedOriginal !== null ||
        !isPositiveSafeInteger(settingsRow.setNumber) ||
        !frozenDataRecord(receipt.printedOriginal, ['state', 'digits']) ||
        !unresolvedPrintedMatches(receipt.printedOriginal, tile.artworkId)) {
      refuse('unresolved-printed-original', tile);
    }
    if (archiveOrigin) {
      if (archiveOrigin.setNumber !== settingsRow.setNumber || archiveOrigin.language !== settings.lang ||
          archiveOrigin.fact.printedOriginal.state !== receipt.printedOriginal.state ||
          archiveOrigin.fact.printedOriginal.digits !== receipt.printedOriginal.digits) {
        refuse('unresolved-printed-original', tile);
      }
    } else {
      const printed = receipt.printedReceipt;
      if (!frozenDataRecord(printed, ['cardId', 'number', 'language', 'setCode']) ||
          printed.cardId !== receipt.serviceCardId || printed.number !== settingsRow.setNumber ||
          printed.language !== settings.lang || printed.setCode !== formatSetCode(printed.number, printed.language)) {
        refuse('unresolved-printed-original', tile);
      }
    }
    const text = receipt.textSource;
    const currentFields = ['locale', 'status', 'desc', 'pendDesc'];
    const literalFields = ['name', 'typeLine'];
    if (!frozenDataRecord(text, ['origin', 'canonicalClaim', 'sourceCardId', 'requestedLocale', 'current', 'literalBase']) ||
        text.origin !== 'catalog' || text.canonicalClaim !== null || !isCatalogId(text.sourceCardId) ||
        text.requestedLocale !== settings.lang || textRow?.requestedLocale !== settings.lang || textRow.history !== null ||
        !frozenDataRecord(text.current, currentFields) || !frozenDataRecord(text.literalBase, literalFields) ||
        !isRecord(textRow.current) || !isRecord(textRow.literal?.base) ||
        !currentFields.every((field) => text.current[field] === textRow.current[field]) ||
        !literalFields.every((field) => text.literalBase[field] === textRow.literal.base[field]) ||
        (archiveOrigin && (archiveOrigin.fact.textSourceCardId !== text.sourceCardId ||
          !currentFields.every((field) => text.current[field] === archiveOrigin.textCurrent[field]) ||
          !literalFields.every((field) => text.literalBase[field] === archiveOrigin.literalBase[field])))) {
      refuse('unresolved-text-source', tile);
    }
    facts.set(tile.tileId, Object.freeze({
      serviceCardId: receipt.serviceCardId, textSourceCardId: text.sourceCardId,
      printedOriginal: Object.freeze({ state: receipt.printedOriginal.state, digits: receipt.printedOriginal.digits }),
    }));
  }
  return Object.freeze({ ...settings, byTile: Object.freeze(settings.byTile.map((row) =>
    Object.freeze({ ...row, unresolvedCatalogSource: facts.get(row.tileId) ?? null }))) });
}

export function captureUnresolvedCatalogRecords(records, attachments, receipts, instance) {
  const settings = captureUnresolvedCatalogSettings(records, attachments, receipts, instance);
  if (settings === null) return { version: PROJECT_VERSION, records };
  return { version: UNRESOLVED_PROJECT_VERSION, records: { ...records, settings } };
}

function hasBaseProvenance(base) {
  return isRecord(base) && own(base, 'provenance');
}

function isConvertibleTile(tile) {
  return tile?.kind === 'catalog' && isCatalogId(tile.canonicalId) && isCatalogId(tile.artworkId);
}

/** Match converted custody to each marked C07 tile of this capture. The host
 * has checked the actual source, completed draw and retained C07 base. */
function collectCapturedConversions(records, attachments, { instance, revision, convertedCatalogSources }, issues) {
  const rows = Array.isArray(records.images?.byTile) ? records.images.byTile : [];
  const marked = [];
  const rowIndices = new Map();
  const markCounts = new Map();
  rows.forEach((row, index) => {
    if (!isRecord(row)) return;
    if (!rowIndices.has(row.tileId)) rowIndices.set(row.tileId, index);
    if (!hasBaseProvenance(row.base)) return;
    marked.push({ row, index });
    markCounts.set(row.tileId, (markCounts.get(row.tileId) ?? 0) + 1);
  });
  if (marked.length === 0 && convertedCatalogSources === undefined) return false;

  const { tiles } = ownersOf(records.deck);
  const ownerDetails = (tile) => tile ? {
    tileId: tile.tileId, editGroupId: tile.editGroupId, copyIds: tile.copies.map(({ copyId }) => copyId),
  } : {};
  const basePath = (index) => index === undefined ? 'data.byTile' : `data.byTile[${index}].base`;
  const refuse = (reason, index, tile, details = {}) => {
    issues.add('slot', { slot: 'images', path: basePath(index), reason, ...ownerDetails(tile), ...details });
  };

  const bundleCurrent = frozenDataRecord(convertedCatalogSources, ['instance', 'revision', 'rows']) &&
    isId(instance) && revision !== undefined && convertedCatalogSources.instance === instance &&
    convertedCatalogSources.revision === revision && Array.isArray(convertedCatalogSources.rows) &&
    Object.isFrozen(convertedCatalogSources.rows);
  const receiptsByTile = new Map();
  if (bundleCurrent) {
    const unassigned = [];
    for (const [index, receipt] of convertedCatalogSources.rows.entries()) {
      const tileId = isRecord(receipt) ? Object.getOwnPropertyDescriptor(receipt, 'tileId')?.value : undefined;
      const tile = tiles.get(tileId);
      if (!tile) {
        unassigned.push(index);
      } else if (!markCounts.has(tileId)) {
        refuse('converted-base-unmarked-receipt', rowIndices.get(tileId), tile);
      } else {
        const receipts = receiptsByTile.get(tileId) ?? [];
        receipts.push(receipt);
        receiptsByTile.set(tileId, receipts);
      }
    }
    if (unassigned.length > 0) {
      refuse('converted-base-unassigned-receipts', undefined, undefined, { receiptIndices: unassigned });
    }
  } else if (marked.length === 0) {
    refuse('converted-base-coverage');
  }

  const members = new Map(attachments.map((row) => [row.id, row]));
  for (const { row, index } of marked) {
    const tile = tiles.get(row.tileId);
    const { base } = row;
    const validId = isString(base.attachmentId) && ATTACHMENT_ID.test(base.attachmentId);
    const member = validId ? members.get(base.attachmentId) : undefined;
    if (!isConvertibleTile(tile)) refuse('converted-base-owner', index, tile);
    if (Reflect.ownKeys(base).length !== 3 || !own(base, 'artworkId') || !own(base, 'attachmentId') ||
        base.provenance !== CONVERTED_CATALOG_PROVENANCE || (tile && base.artworkId !== tile.artworkId) || !validId) {
      refuse('converted-base-marker', index, tile);
    }
    if (validId && !member) {
      // Same reference shape as attachmentRefs. The controller can reconcile
      // this secondary failure with the primary failure to describe this use.
      issues.add('attachment-missing', { slot: 'images', path: `${basePath(index)}.attachmentId`,
        owner: { tileId: row.tileId }, attachmentId: base.attachmentId, ...ownerDetails(tile) });
    } else if (member && member.mime !== 'image/jpeg') {
      refuse('converted-base-member', index, tile, { attachmentId: base.attachmentId });
    }

    const receipts = receiptsByTile.get(row.tileId);
    if (markCounts.get(row.tileId) !== 1 || receipts?.length !== 1) {
      refuse('converted-base-coverage', index, tile);
      continue;
    }
    const [receipt] = receipts;
    if (!frozenDataRecord(receipt, ['tileId', 'editGroupId', 'copyIds', 'canonicalId', 'artworkId', 'provenance', 'attachment'])) {
      refuse('converted-base-custody', index, tile);
      continue;
    }
    if (!tile || tile.editGroupId !== receipt.editGroupId ||
        tile.canonicalId !== receipt.canonicalId || tile.artworkId !== receipt.artworkId ||
        !Array.isArray(receipt.copyIds) || !Object.isFrozen(receipt.copyIds) ||
        receipt.copyIds.length !== tile.copies.length ||
        !tile.copies.every(({ copyId }, i) => copyId === receipt.copyIds[i])) {
      refuse('converted-base-owner', index, tile);
    }
    const attachment = receipt.attachment;
    if (receipt.provenance !== base.provenance || !frozenDataRecord(attachment, ATTACHMENT_FIELDS) ||
        attachment.id !== base.attachmentId || attachment.mime !== 'image/jpeg' ||
        !isPositiveSafeInteger(attachment.byteLength) || !isPositiveSafeInteger(attachment.widthPx) ||
        !isPositiveSafeInteger(attachment.heightPx) ||
        (member && !ATTACHMENT_FIELDS.every((key) => attachment[key] === member[key]))) {
      refuse('converted-base-custody', index, tile);
    }
  }
  return marked.length > 0;
}

/** Final record decision shared by controller Save and App checked-front capture. */
export function captureProjectRecordsForSave(records, attachments, snapshot) {
  if (snapshot.savedProviderText?.length) {
    records = { ...records, text: { ...records.text, savedProviderText: snapshot.savedProviderText } };
  }
  const issues = new Issues('save');
  let unresolvedSettings = null;
  try {
    unresolvedSettings = captureUnresolvedCatalogSettings(records, attachments,
      snapshot.unresolvedCatalogSources, snapshot.instance);
  } catch (error) {
    if (!(error instanceof ProjectError) || error.code !== 'binding-unavailable' ||
        error.details?.slot !== 'settings') throw error;
    issues.add(error.code, error);
  }
  const converted = collectCapturedConversions(records, attachments, snapshot, issues);
  const imageRows = Array.isArray(records.images?.byTile) ? records.images.byTile : [];
  const imageGroups = Array.isArray(records.images?.byEdit) ? records.images.byEdit : [];
  const groups = new Map(imageGroups.map((group) => [group?.editGroupId, group]));
  const unbacked = imageRows.filter((row) => row?.base === null);
  const ownerTiles = unbacked.length ? ownersOf(records.deck).tiles : null;
  const coveredBase = unbacked.some((row) => hasUploadedForeground(groups.get(ownerTiles.get(row.tileId)?.editGroupId)));
  if (converted || coveredBase) {
    const settingsRows = records.settings?.byTile;
    if (!Array.isArray(settingsRows)) {
      issues.add('slot', { slot: 'settings', path: 'data.byTile', reason: 'array' });
    } else {
      // The raw capture carries genuine facts only in its separate receipt list.
      const prefilled = settingsRows.findIndex((row) => isRecord(row) && own(row, 'unresolvedCatalogSource'));
      if (prefilled !== -1) {
        issues.add('slot', {
          slot: 'settings', path: `data.byTile[${prefilled}].unresolvedCatalogSource`, reason: 'unknown-field',
        });
      }
    }
  }
  issues.finish();

  if (!converted && !coveredBase) {
    const version = unresolvedSettings === null ? PROJECT_VERSION : UNRESOLVED_PROJECT_VERSION;
    return {
      version, settingsRevision: projectRevisions(version).settingsRevision,
      records: unresolvedSettings === null ? records : { ...records, settings: unresolvedSettings },
    };
  }
  const settings = unresolvedSettings ?? Object.freeze({
    ...records.settings,
    byTile: Object.freeze(records.settings.byTile.map((row) =>
      Object.freeze({ ...row, unresolvedCatalogSource: null }))),
  });
  return {
    version: CONVERTED_PROJECT_VERSION,
    settingsRevision: UNRESOLVED_SETTINGS_REVISION,
    records: { ...records, settings },
  };
}

/**
 * The settings record of a committed document: values as P04's readSettings() gives them, the
 * per-tile assigned set number (setNumberOf(tileId) → positive integer or known null), and the
 * generated source fact (sourcePrintedOriginalOf(tileId) → checked variant or non-applicable null),
 * both from the same immutable committed revision. Undefined is unavailable, never known absence.
 * The per-edit printed field choices (choicesOf(editGroupId) → { setCode?, passcode?, watermarkText? } each
 * { choice, custom }, absent = inherit) and the retained custom back's attachment ID (kept even
 * while another back is selected). Values are copied as given, never clamped: checkSettings
 * refuses any that do not fit.
 */
export function settingsDataOf(values, { doc, setNumberOf, sourcePrintedOriginalOf,
  choicesOf = () => ({}), backAttachmentId = null }) {
  const data = { watermark: {}, setCode: {}, passcode: {}, back: {}, pdf: {} };
  for (const [control, [key, sub]] of SETTINGS_CONTROLS) {
    if (sub) data[key][sub] = values[control];
    else data[key] = values[control];
  }
  data.back.attachmentId = backAttachmentId;
  const { tileOrder, groupOrder } = ownerOrderOf(doc);
  data.byTile = tileOrder.map((tileId) => {
    const fact = typeof sourcePrintedOriginalOf === 'function' ? sourcePrintedOriginalOf(tileId) : undefined;
    // Copy the owned fact. Preserve malformed/extra keys for refusal rather than repairing them.
    let original = fact;
    if (isRecord(fact)) {
      original = { ...fact };
      if (Object.keys(fact).length === 2 && own(fact, 'state') && own(fact, 'digits')) {
        original = { state: fact.state, digits: fact.digits };
      }
    }
    return {
      tileId,
      setNumber: typeof setNumberOf === 'function' ? setNumberOf(tileId) : undefined,
      sourcePrintedOriginal: original,
    };
  });
  data.byEdit = groupOrder.map((editGroupId) => {
    const chosen = choicesOf(editGroupId) || {};
    const pick = (key) => (chosen[key] ? { choice: chosen[key].choice, custom: chosen[key].custom } : { ...INHERIT });
    return { editGroupId, setCode: pick('setCode'), passcode: pick('passcode'), watermarkText: pick('watermarkText') };
  });
  // The same key order as DEFAULT_SETTINGS (nested objects too), so equal documents give equal bytes
  const ordered = (shape, value) =>
    isRecord(shape) ? Object.fromEntries(Object.keys(shape).map((key) => [key, value[key]])) : value;
  const result = Object.fromEntries(Object.keys(DEFAULT_SETTINGS).map((key) =>
    [key, ordered(DEFAULT_SETTINGS[key], data[key])]));
  // Legacy project print settings imply JPEG. Preserve their canonical
  // bytes and store the optional setting when a different format is chosen.
  const imageFormat = values[PDF_IMAGE_FORMAT_CONTROL];
  if (imageFormat !== undefined && imageFormat !== DEFAULT_PDF_IMAGE_FORMAT) result.pdf.imageFormat = imageFormat;
  return result;
}

/**
 * The control values (keyed like readSettings) of a checked settings record, for applying a
 * project without user events or a preference write. Per-tile, per-edit and back bytes rows are
 * the app's own state, not controls.
 */
export function controlValuesOf(data) {
  const values = {};
  for (const [control, [key, sub]] of SETTINGS_CONTROLS) values[control] = sub ? data[key][sub] : data[key];
  values[PDF_IMAGE_FORMAT_CONTROL] = data.pdf.imageFormat ?? DEFAULT_PDF_IMAGE_FORMAT;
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

/** Original image references in record order, including any retained solely by Studio. */
export function attachmentRefs(records, studio) {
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
  if (studio) {
    const owners = new Map(studio.drafts.map(({ attachmentId, tileId }) => [attachmentId, { tileId }]));
    studio.sources.forEach(({ attachmentId }, index) => {
      add(attachmentId, 'studio', `studio.sources[${index}].attachmentId`, owners.get(attachmentId) ?? {});
    });
  }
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

function checkImages(issues, data, owners, ctx, imagesRevision, attachments) {
  const check = slotChecker(issues, 'images');
  const converted = [];
  if (!check.exact(data, ['byTile', 'byEdit'], 'data')) return converted;
  const tilesOk = checkOwnerRows(check, data.byTile, 'data.byTile', 'tileId', owners.tileOrder);
  const groupsOk = checkOwnerRows(check, data.byEdit, 'data.byEdit', 'editGroupId', owners.groupOrder);
  if (!tilesOk || !groupsOk) return converted;
  const markedRevision = imagesRevision === CONVERTED_IMAGES_REVISION;
  const members = markedRevision ? new Map(attachments.map((member) => [member.id, member])) : null;
  const groups = new Map(data.byEdit.map((row) => [row?.editGroupId, row]));
  let coveredBase = false;
  data.byTile.forEach((row, i) => {
    const path = `data.byTile[${i}]`;
    if (!check.exact(row, ['tileId', 'base'], path)) return;
    const tile = owners.tiles.get(row.tileId);
    if (row.base === null) {
      // Only the exact participating user upload can cover a selected source in v4.
      const group = groups.get(tile.editGroupId);
      const covered = markedRevision && hasUploadedForeground(group) &&
        members.has(group.foreground.attachmentId) && !unresolvedSelectedCatalog(tile);
      if (covered) coveredBase = true;
      check.field(covered || tile.artworkId === null, `${path}.base`, 'missing-bytes');
      return;
    }
    const marked = markedRevision && hasBaseProvenance(row.base);
    const fields = marked ? ['artworkId', 'attachmentId', 'provenance'] : ['artworkId', 'attachmentId'];
    if (!check.exact(row.base, fields, `${path}.base`)) return;
    check.field(isString(row.base.attachmentId) && ATTACHMENT_ID.test(row.base.attachmentId), `${path}.base.attachmentId`);
    // The tile's selected base matches its C01 artwork (null for a local base without a catalog ID)
    check.field(row.base.artworkId === tile.artworkId, `${path}.base.artworkId`, 'identity');
    if (marked) {
      const owner = { tileId: tile.tileId, editGroupId: tile.editGroupId };
      const baseCheck = slotChecker(issues, 'images', owner);
      baseCheck.field(row.base.provenance === CONVERTED_CATALOG_PROVENANCE, `${path}.base.provenance`, 'value');
      baseCheck.field(isConvertibleTile(tile), `${path}.base.provenance`, 'converted-base-owner');
      baseCheck.field(members.get(row.base.attachmentId)?.mime === 'image/jpeg',
        `${path}.base.attachmentId`, 'converted-base-member');
      converted.push({ ...owner, path: `${path}.base.provenance` });
    }
  });
  data.byEdit.forEach((row, i) => {
    const path = `data.byEdit[${i}]`;
    if (!isRecord(row)) return;
    for (const layer of ['foreground', 'background']) {
      if (!own(row, layer)) continue;
      const value = row[layer];
      if (value === null) continue;
      if (hasBaseProvenance(value)) {
        check.bad(`${path}.${layer}.provenance`, 'unknown-field', { editGroupId: row.editGroupId });
        continue;
      }
      if (!isRecord(value) || !isString(value.attachmentId) || !ATTACHMENT_ID.test(value.attachmentId)) {
        check.bad(`${path}.${layer}`, 'value');
      }
    }
  });
  if (markedRevision && converted.length === 0 && !coveredBase) check.bad('data.byTile', 'converted-base-required');
  runProducer(issues, 'images', data, owners, ctx);
  return converted;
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
      ...(slot === 'images' && ctx.projectVersion === CONVERTED_PROJECT_VERSION
        ? { projectVersion: ctx.projectVersion, settingsRevision: ctx.settingsRevision } : {}),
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
      // A verified selected Token image contradicts an ordinary catalog origin.
      // Its owner is only grounds for refusal, never a new canonical claim.
      if (tile.kind === 'catalog' && tile.artworkId !== null) {
        const art = view.resolve(tile.artworkId);
        if ((art.match === 'primary' || art.match === 'alias') && art.artworkId === tile.artworkId &&
            view.tokenStatus(art.canonicalId) === 'token') {
          bad(tile, 'token-unclaimed', { artworkId: tile.artworkId });
          continue;
        }
      }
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

/** Associate checked legacy rows with their saved base for editor preparation. */
function checkedEditorEligibility(records, owners, reference, unverified) {
  const unverifiedTiles = new Set(unverified);
  const eligibility = [];
  // C03 already checked tile order, base identity and attachment table closure.
  for (const { tileId, base } of records.images.byTile) {
    if (!unverifiedTiles.has(tileId)) continue;
    const { kind, editGroupId, copies, canonicalId, artworkId, sourceId, artLinkId } = owners.tiles.get(tileId);
    if (kind !== 'catalog' || canonicalId === null || artworkId === null ||
        sourceId !== null || artLinkId !== null || base?.artworkId !== artworkId) continue;

    // The C02 checker can leave a tile unverified without resolving its selected
    // artwork when the claimed primary is unknown. Exclude a known conflicting
    // owner or Token from this association without changing the classification.
    const selected = reference.resolve(artworkId);
    if (selected.canonicalId !== null &&
        (selected.canonicalId !== canonicalId || reference.tokenStatus(selected.canonicalId) === 'token')) continue;

    eligibility.push(Object.freeze({
      tileId, editGroupId, copyIds: Object.freeze(copies.map(({ copyId }) => copyId)),
      canonicalId, artworkId, attachmentId: base.attachmentId,
    }));
  }
  return Object.freeze(eligibility);
}

/** The archived unresolved source is a separate observed service/text claim.
 * Verify contrary C02 facts and its text association without granting a
 * canonical owner or historical entitlement. Older settings cannot represent it. */
function checkUnresolvedCatalogIdentities(issues, owners, records, settingsRevision, view) {
  const settingsByTile = new Map(records.settings.byTile.map((row) => [row.tileId, row]));
  const textByGroup = new Map(records.text.byEdit.map((row) => [row.editGroupId, row]));
  for (const tile of owners.tiles.values()) {
    if (!unresolvedSelectedCatalog(tile)) continue;
    const owner = { tileId: tile.tileId, editGroupId: tile.editGroupId,
      copyIds: tile.copies.map(({ copyId }) => copyId) };
    if (settingsRevision !== UNRESOLVED_SETTINGS_REVISION) {
      issues.add('binding-unavailable', { slot: 'settings', reason: 'unresolved-source-unavailable', ...owner });
      continue;
    }
    const fact = settingsByTile.get(tile.tileId).unresolvedCatalogSource;
    const service = view.resolve(fact.serviceCardId);
    const textSource = view.resolve(fact.textSourceCardId);
    const known = (entry) => ['primary', 'alias'].includes(entry.match) && entry.canonicalId !== null;
    if ((known(service) && view.tokenStatus(service.canonicalId) === 'token') ||
        (known(textSource) && view.tokenStatus(textSource.canonicalId) === 'token')) {
      issues.add('identity', { slot: 'deck', reason: 'token-unclaimed', ...owner });
    }
    if (fact.serviceCardId !== fact.textSourceCardId &&
        (!known(service) || !known(textSource) || service.canonicalId !== textSource.canonicalId)) {
      issues.add('identity', { slot: 'text', reason: 'unresolved-text-source', ...owner });
    }
    const textRow = textByGroup.get(tile.editGroupId);
    if (!isRecord(textRow) || textRow.history !== null || !isRecord(textRow.current) ||
        !isRecord(textRow.literal?.base) ||
        !['desc', 'pendDesc'].every((key) => isString(textRow.current[key])) ||
        !['name', 'typeLine'].every((key) => isString(textRow.literal.base[key]))) {
      issues.add('slot', { slot: 'text', reason: 'unresolved-text-source', ...owner });
    }
  }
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
// Only an actual installed-file response or invalid returned buffer establishes
// these specific read failures. Arbitrary reader errors do not establish absence.
const installedReadReasons = new WeakMap();

/** Reads one installed app-relative file (same origin, never a cache or another host). */
export async function readInstalledFile(path, { signal } = {}) {
  const url = new URL(path, APP_ROOT);
  if (url.origin !== APP_ROOT.origin || !url.href.startsWith(APP_ROOT.href)) throw new Error('outside app');
  const res = await fetch(url, { cache: 'no-store', credentials: 'same-origin', redirect: 'error', signal });
  if (!res.ok) {
    const error = new Error(`HTTP ${res.status}`);
    if (res.status === 404 || res.status === 410) installedReadReasons.set(error, { path, signal, reason: 'missing' });
    throw error;
  }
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

const NAME_RECIPE_RESOURCE = Object.freeze({ kind: 'render', id: 'name-recipes' });
const MATERIAL_IDENTITY_FIELDS = Object.freeze(['kind', 'id', 'version', 'path', 'sha256']);

function sameMaterialIdentity(a, b) {
  return MATERIAL_IDENTITY_FIELDS.every((key) => a[key] === b[key]);
}

/** Independently pinned material items supplied by the complete pure producer. Only the
 * selected provider and actual required font faces use this single-file expectation. */
function pinnedMaterialOf(item, matcher) {
  const { kind, id, version, files } = item;
  const keys = ['kind', 'id', 'version', 'files'];
  if (Reflect.ownKeys(item).length !== keys.length || !keys.every((key) => own(item, key)) ||
      !isId(version) || !Array.isArray(files) || files.length !== 1 || !isRecord(files[0]) ||
      Reflect.ownKeys(files[0]).length !== 2 || !own(files[0], 'path') || !own(files[0], 'sha256') ||
      !isSafeAppPath(files[0].path) || !isString(files[0].sha256) || files[0].sha256.length !== 64 ||
      !SHA256_HEX.test(files[0].sha256) ||
      (kind === NAME_RECIPE_RESOURCE.kind && id === NAME_RECIPE_RESOURCE.id && typeof matcher !== 'function')) {
    throw new ProjectError('binding-unavailable', { slot: 'requires', reason: 'validator-result', kind, id });
  }
  // Copy the trusted expectation, never retain an owner-mutable plan object.
  const file = files[0];
  return Object.freeze({ kind, id, version, path: file.path, sha256: file.sha256 });
}

/** Frame, font and render dependencies come from validated records and the verified data context. */
function deriveAssetRequirements(records, owners, ctx, checked) {
  const need = new Map();
  const add = (item) => {
    const key = requireKey(item);
    const prior = need.get(key);
    if (prior && (item.version !== prior.version || item.path !== prior.path || item.sha256 !== prior.sha256)) {
      throw new ProjectError('requires', { reason: 'inconsistent', kind: item.kind, id: item.id, version: item.version });
    }
    if (!prior) need.set(key, item);
  };
  const back = records.settings.back.mode;
  if (back !== 'none' && back !== 'custom') add({ kind: 'render', id: `back:${back}`, version: null });
  if (owners.tileOrder.length > 0) {
    let planned;
    try {
      planned = ctx.assetRequirements(records, owners, checked);
    } catch (error) {
      if (error instanceof ProjectError) throw error;
      if (ctx.signal?.aborted) throw new ProjectError('cancelled');
      // P02/P05 map role failures to named checked owners. Refuse an unwrapped failure too,
      // without guessing a tile or copying untrusted error details into the dialog.
      throw new ProjectError('binding-unavailable', { slot: 'requires', reason: 'producer', role: 'resource-plan' });
    }
    if (!Array.isArray(planned)) throw new ProjectError('binding-unavailable', { slot: 'requires', reason: 'validator-result' });
    for (const item of planned) {
      if (!isRecord(item) || !REQUIRE_KINDS.includes(item.kind) || item.kind === 'data' || !isId(item.id)) {
        throw new ProjectError('binding-unavailable', { slot: 'requires', reason: 'validator-result' });
      }
      if (item.kind === 'font' || requireKey(item) === requireKey(NAME_RECIPE_RESOURCE)) {
        add(pinnedMaterialOf(item, ctx.nameRecipeProviderMatches));
      } else {
        const appearance = item.kind === 'render' ? appearanceSourceIdentity(item.id) : null;
        add({ kind: item.kind, id: item.id, version: appearance?.version ?? null, appearance });
      }
    }
  }
  return need;
}

/** The declaration may locate the independently expected material but cannot substitute its
 * version, file set, path or digest. The actual bytes are verified after the triple checks. */
function checkMaterialExpectation(expected, installed, issues) {
  const { kind, id, version, path, sha256 } = expected;
  const details = { kind, id, version, path };
  if (!installed) {
    issues.add('requires', { reason: 'not-installed', ...details });
    return false;
  }
  if (installed.version !== version) {
    issues.add('requires', { reason: 'version', ...details, installed: installed.version });
    return false;
  }
  if (installed.files.length !== 1 || installed.files[0].path !== path) {
    issues.add('requires', { reason: 'inconsistent', ...details });
    return false;
  }
  if (installed.files[0].sha256 !== sha256) {
    issues.add('requires', { reason: 'hash', ...details });
    return false;
  }
  return true;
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
      if (n.path !== undefined || n.appearance) checkMaterialExpectation(n.appearance ?? n, declaration?.get(key), issues);
    }
    for (const [key, r] of byKey) {
      if (!need.has(key)) issues.add('requires', { reason: 'extra-triple', kind: r.kind, id: r.id });
    }
    return listed;
  }
  const requires = [];
  for (const n of need.values()) {
    const installed = declaration?.get(requireKey(n));
    if (n.path !== undefined || n.appearance) {
      if (checkMaterialExpectation(n.appearance ?? n, installed, issues)) {
        requires.push({ kind: n.kind, id: n.id, version: n.version });
      }
      continue;
    }
    if (!installed) issues.add('requires', { reason: 'not-installed', kind: n.kind, id: n.id });
    else if (n.version !== null && installed.version !== n.version) {
      issues.add('requires', { reason: 'version', kind: n.kind, id: n.id, version: n.version, installed: installed.version });
    } else requires.push({ kind: n.kind, id: n.id, version: installed.version });
  }
  return requires;
}

const BACKGROUND_FRAME_PREFIX = 'frame:background/';
const STOCK_PENDULUM_FRAME = /^frame:pendulum-(?:effect|fusion|normal|ritual|synchro|xyz)(?:\/(?:medium|small))?$/;
const STYLED_FRAME_REQUIREMENT = /^frame:style\/([^/]+)\/(?:monster|link|pendulum(?:\/(?:medium|small))?)$/;

function styledFrameOf(req) {
  if (req.kind !== 'frame' || req.version !== 'p05-assets-1339d0bed968') return null;
  const frame = STYLED_FRAME_REQUIREMENT.exec(req.id)?.[1];
  return STYLED_BACKGROUND_FRAME_IDS.includes(frame) ? frame : null;
}

export function mayNeedCheckedAppearance(req) {
  if (styledFrameOf(req) !== null) return true;
  if (req.kind !== 'frame' || !STOCK_PENDULUM_FRAME.test(req.id)) return false;
  return req.version === (req.id.includes('/') ? 'p05-assets-1339d0bed968' : 's1-1f055b9');
}

function checkedBackgroundFrameRow(row, id, version) {
  return row?.kind === 'frame' && row.id === id && row.version === version &&
    row.files.length === 1 && row.files[0].path === `assets/${sourcePath(id, VARIANT_SHARED)}`;
}

// Earlier writers list the finish or styled frame but predate the corresponding
// shared surface. Only installed reviewed resources may fill those old plans.
async function installedAppearanceRequirements(need, listed, images, ctx) {
  if (listed === null) return [];
  const byKey = new Map(listed.map((item) => [requireKey(item), item]));
  const appearances = [...need.values()].filter((item) => item.appearance);
  const lastListed = appearances.reduce((revision, item) => byKey.has(requireKey(item))
    ? Math.max(revision, item.appearance.revision) : revision, 0);
  const changes = appearances.filter((item) => item.appearance.revision > lastListed ||
    (['border:artwork-foil', 'border:artwork-platinum'].includes(item.id) &&
      byKey.get(requireKey(item))?.version === 'artwork-trims-c6e7c8fa6709') ||
    (item.id === 'border:pendulum-panel' &&
      ['pendulum-panels-c6e7c8fa6709', 'pendulum-panels-c6e7c8fa6709-v2',
        'pendulum-panels-c6e7c8fa6709-v3'].includes(
        byKey.get(requireKey(item))?.version)));
  const selected = new Set(images.byEdit.map((row) => row[row.mode]?.backgroundFrame?.frame));
  const namePanels = new Set(listed.map(styledFrameOf).filter(Boolean));
  for (const frame of namePanels) {
    // An explicit background selection already needed its triple in older writers.
    if (selected.has(frame)) continue;
    const id = `${BACKGROUND_FRAME_PREFIX}${frame}`;
    const key = requireKey({ kind: 'frame', id });
    if (byKey.has(key) || !need.has(key)) continue;
    const row = ctx.declaration?.get(key);
    if (checkedBackgroundFrameRow(row, id, 'background-frames-4')) changes.push(row);
  }
  if (changes.length === 0) return [];
  const authority = await loadCheckedLosslessAuthority();
  if (ctx.signal?.aborted) throw new ProjectError('cancelled');
  if (!authority || authority.declarationSha256 !== ctx.declarationSha256) return [];
  return Object.freeze(changes.map(({ kind, id, version }) => Object.freeze({ kind, id, version })));
}

function replacementBackgroundFrameVersion(req) {
  if (req.kind !== 'frame' || !req.id.startsWith(BACKGROUND_FRAME_PREFIX)) return null;
  const frame = req.id.slice(BACKGROUND_FRAME_PREFIX.length);
  if (req.version === 'background-frames-3' && STYLED_BACKGROUND_FRAME_IDS.includes(frame)) {
    return 'background-frames-4';
  }
  if (['background-frames-1', 'background-frames-2'].includes(req.version) && LEGACY_BACKGROUND_FRAME_IDS.includes(frame)) {
    return 'background-frames-3';
  }
  return null;
}

export function isLegacyBackgroundFrameRequirement(req) {
  return replacementBackgroundFrameVersion(req) !== null;
}

/** Older background revisions encode the same selections as the current frame assets. */
async function installedBackgroundFrameRequirements(requires, ctx) {
  const legacy = requires.filter(isLegacyBackgroundFrameRequirement);
  if (legacy.length === 0) return [];
  const authority = await loadCheckedLosslessAuthority();
  if (ctx.signal?.aborted) throw new ProjectError('cancelled');
  if (!authority || authority.declarationSha256 !== ctx.declarationSha256) return [];
  const installed = [];
  for (const req of legacy) {
    const row = ctx.declaration?.get(requireKey(req));
    if (!checkedBackgroundFrameRow(row, req.id, replacementBackgroundFrameVersion(req))) continue;
    installed.push(Object.freeze({ kind: req.kind, id: req.id, version: row.version }));
  }
  return Object.freeze(installed);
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
      } catch (error) {
        if (signal?.aborted) throw new ProjectError('cancelled');
        if (error instanceof ProjectError && ['limit', 'cancelled'].includes(error.code)) throw error;
        if (error?.name === 'AbortError') throw error;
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

/** A private snapshot of an installed BufferSource. No callback receives the retained buffer. */
export function copyInstalledBytes(bytes, { path, signal, retainedBytes = null } = {}) {
  let view;
  try {
    if (!ArrayBuffer.isView(bytes) && !(bytes instanceof ArrayBuffer)) {
      throw new TypeError('invalid installed file bytes');
    }
    view = ArrayBuffer.isView(bytes)
      ? new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength)
      : new Uint8Array(bytes);
  } catch (error) {
    if (error instanceof TypeError && path !== undefined) {
      installedReadReasons.set(error, { path, signal, reason: 'invalid' });
    }
    throw error;
  }
  if (retainedBytes !== null) {
    checkLimit('sourceBytes', view.byteLength, { member: path });
    checkLimit('fileBytes', retainedBytes + view.byteLength, { member: path });
  }
  return view.slice();
}

/** Select mandatory material and independently expected optional masters. Only verified
 * optional bytes will later join the retained identities. The mandatory v1 declaration
 * locates the base resources; the first-party expectation authenticates the exact
 * selected paired master against the same raw declaration digest. */
async function selectedMaterials(need, requires, declaration, records, mode, ctx) {
  const selected = new Map();
  const optional = new Map();
  let authority;
  for (const req of requires) {
    const key = requireKey(req);
    const expected = need.get(key);
    if (expected.path !== undefined) {
      selected.set(key, expected);
      continue;
    }
    if (mode !== 'open' || !isKnownSource(req.id) ||
        req.kind !== (req.id.startsWith('frame:') ? 'frame' : 'render')) continue;
    const variant = variantFor(req.id, records.quality.assetMode);
    let path = `assets/${sourcePath(req.id, variant)}`;
    const registered = declaration?.get(key);
    if (!registered || registered.kind !== req.kind || registered.id !== req.id ||
        registered.version !== req.version) continue;
    if (variant === VARIANT_LOSSLESS) {
      // Optional authority is additional to the canonical mandatory base row, never
      // a different version or a replacement for mandatory verification.
      const basePath = `assets/${sourcePath(req.id, VARIANT_STANDARD)}`;
      const digest = ctx.declarationSha256;
      if (registered.files.length !== 1 || registered.files[0].path !== basePath ||
          !isString(digest) || digest.length !== 64 || !SHA256_HEX.test(digest)) {
        throw new ProjectError('requires', { reason: 'optional-authority', ...req, path });
      }
      // Reuse the independently reviewed first-party authority from C04.
      if (authority === undefined) {
        authority = await loadCheckedLosslessAuthority();
        if (ctx.signal?.aborted) throw new ProjectError('cancelled');
      }
      const identity = authority?.lookup(digest, req.kind, req.id, req.version);
      if (!identity || identity.path !== path || identity.sha256.length !== 64) {
        // No actual master attempt was authorized. This is a declaration/authority
        // refusal, never a typed failure or permission to substitute a base.
        throw new ProjectError('requires', { reason: 'optional-authority', ...req, path });
      }
      optional.set(key, identity);
      // Snapshot and verify the mandatory base as part of the existing closure.
      // Its bytes and identity will also be available to the checked restore view.
      path = basePath;
    }
    const file = registered.files.find((row) => row.path === path);
    if (file) {
      selected.set(key, Object.freeze({ kind: req.kind, id: req.id, version: req.version,
        path, sha256: file.sha256 }));
    }
  }
  return { selected, optional };
}

/** Take ownership of selected bytes before hashing. A shared selected non-data path
 * is read once in this asset pass. The existing data-read partition stays separate;
 * legacy migration supplies its operation-wide retained reader to both partitions. */
function materialReader(selected, readFile = readInstalledFile, restoreMode = false, signal) {
  const paths = new Set(selected.map((identity) => identity.path));
  const snapshots = new Map();
  let retainedBytes = 0;
  return async (path) => {
    if (!paths.has(path)) return readFile(path);
    if (!snapshots.has(path)) {
      const budget = restoreMode ? retainedBytes : null;
      const bytes = await readFile(path, { signal, retainedBytes: budget });
      if (signal?.aborted) throw new ProjectError('cancelled');
      // Both paired paths count, including a snapshot later found to have a bad digest.
      // A path already in snapshots consumes its budget only once. The legacy reader
      // receives the same budget before retaining its first-pass snapshot.
      const snapshot = copyInstalledBytes(bytes, { path, signal, retainedBytes: budget });
      if (restoreMode) retainedBytes += snapshot.byteLength;
      snapshots.set(path, snapshot);
    }
    return snapshots.get(path);
  };
}

/** Build operation-local immutable identity lists and copy-only access to verified bytes.
 * For lossless restore, the independent source-level receipt includes both attempted
 * variants. The host joins these source rows to its exact ordered physical-copy plan. */
function checkedMaterialOf(selected, optional, optionalReads, verifiedAssets, ctx, restoreMode) {
  const byKey = new Map();
  const materialKey = (identity) => `${requireKey(identity)}\0${identity.path}`;
  const entries = [];
  const imageEntries = [];
  const sourceReads = [];
  for (const [key, identity] of selected) {
    const bytes = verifiedAssets.get(key).get(identity.path);
    // materialReader supplied an owned snapshot to verifyRequirements before hashing.
    const image = identity.kind !== 'font' && key !== requireKey(NAME_RECIPE_RESOURCE);
    byKey.set(materialKey(identity), { identity, bytes, image });
    if (!image) entries.push(identity);
    else if (!optional.has(key)) imageEntries.push(identity);
    if (restoreMode) {
      if (optional.has(key)) sourceReads.push(optionalReads.get(key));
      sourceReads.push(Object.freeze({
        assetId: identity.id, kind: identity.kind,
        variant: optional.has(key) ? VARIANT_STANDARD : VARIANT_SHARED,
        path: identity.path, identity, reason: null,
      }));
    }
  }
  for (const [key, row] of optionalReads) {
    if (row.identity === null) continue;
    const identity = row.identity;
    const bytes = verifiedAssets.get(key).get(identity.path);
    byKey.set(materialKey(identity), { identity, bytes, image: true });
    imageEntries.push(identity);
  }
  const recipeIdentity = selected.get(requireKey(NAME_RECIPE_RESOURCE));
  const recipe = recipeIdentity && byKey.get(materialKey(recipeIdentity));
  let nameRecipeMaterial = null;
  if (recipe) {
    const { path, sha256, version } = recipe.identity;
    try {
      const material = Object.freeze({ data: freezeOpenParts(parseStrictJson(recipe.bytes)), sha256 });
      if (ctx.nameRecipeProviderMatches(material) !== true) throw new Error('material mismatch');
      nameRecipeMaterial = material;
    } catch {
      throw new ProjectError('requires', { reason: 'data', ...NAME_RECIPE_RESOURCE, version, path });
    }
  }
  const verifiedMaterials = Object.freeze({
    entries: Object.freeze(entries),
    imageEntries: Object.freeze(imageEntries),
    restore: restoreMode ? Object.freeze({
      declarationSha256: ctx.declarationSha256 ?? null,
      losslessExpectations: Object.freeze([...optional.values()]),
      sourceReads: Object.freeze(sourceReads),
    }) : null,
    copyBytes(expected) {
      if (ctx.signal?.aborted) throw new ProjectError('cancelled');
      if (!isRecord(expected) || Reflect.ownKeys(expected).length !== MATERIAL_IDENTITY_FIELDS.length ||
          !MATERIAL_IDENTITY_FIELDS.every((key) => {
            const descriptor = Object.getOwnPropertyDescriptor(expected, key);
            return descriptor?.enumerable && own(descriptor, 'value');
          }) ||
          !REQUIRE_KINDS.includes(expected.kind) || !isId(expected.id) || !isId(expected.version) ||
          !isSafeAppPath(expected.path) || !isString(expected.sha256) ||
          expected.sha256.length !== 64 || !SHA256_HEX.test(expected.sha256)) {
        throw new ProjectError('requires', { reason: 'material-identity', field: 'verifiedMaterials' });
      }
      const material = byKey.get(materialKey(expected));
      if (!material || !sameMaterialIdentity(expected, material.identity)) {
        throw new ProjectError('requires', { reason: 'material-identity', kind: expected.kind, id: expected.id });
      }
      // The controller admits only its final checked Open snapshot. Checking this
      // at the point of issue also protects the raw accessor after a non-aborting Cancel.
      if (material.image && !hasImageMaterialCustody(verifiedMaterials, ctx.operation, ctx.signal)) {
        throw new ProjectError('changed');
      }
      if (ctx.signal?.aborted) throw new ProjectError('cancelled');
      return material.bytes.slice();
    },
  });
  return { verifiedMaterials, nameRecipeMaterial };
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
 *   assetRequirements(records, owners, { reference, datasets, unverified, language, projectVersion, editorEligibility? })
 *                                        complete pure C04 plan → [{ kind, id }] for frames/other render
 *                                        sources; actual required fonts and render/name-recipes add
 *                                        independent { version, files: [{ path, sha256 }] } pins.
 *                                        Required for any non-empty deck (else binding-unavailable).
 *                                        Called after data and all producer values are checked.
 *                                        Producer maps unavailable roles to named ProjectError
 *                                        owner issues; an unwrapped failure refuses globally.
 *   nameRecipeProviderMatches({ data, sha256 })    synchronous true-only trusted mirror matcher
 *                                        for the selected recipe material, required if used.
 *   declaration: Map | null              readDeclaration of the installed runtime-resources.json
 *   declarationSha256                   actual raw declaration digest for lossless Open
 *   readFile(path, { signal, retainedBytes }?) installed file bytes (default readInstalledFile)
 *   openReference({ manifest, index })   js/reference.js openSnapshot (C02 view from verified bytes)
 *   signal
 * }
 * Save pins versions of ordinary unpinned image/data entries against the installed declaration;
 * independently pinned font and recipe expectations must match declaration and listed triples.
 * Open compares each partition of the manifest's triples with its independently derived set
 * before verification. Verified data precedes the complete pure frame/font/render plan. Returns
 * { owners, requires, reference, unverified, datasets, language, projectVersion,
 *   verifiedMaterials, nameRecipeMaterial }. Final candidate prepare uses the checked context
 * and copy-only verifiedMaterials.entries / copyBytes({kind,id,version,path,sha256}). The additive
 * imageEntries list holds selected registered Open images at the requested quality's exact path,
 * including any preset back. For requested-lossless Open, verifiedMaterials.restore carries
 * the actual declarationSha256, losslessExpectations and sourceReads. Its frozen source rows
 * are {assetId,kind,variant,path,identity,reason}; paired sources include verified standard
 * material and the genuinely attempted optional master outcome. A failure has identity:null.
 * The host joins each source row to its exact independently derived ordered copyIds and roles.
 * copyBytes distinguishes the two paths by full identity. Both image variants require the
 * controller's exact current final Open candidate, operation and signal. Standard and Save
 * have restore:null. The complete host plan must check the retained sources before rendering.
 * Selected recipe material is immutable
 * checked data/digest, null if unused. Each copy is separately
 * owned; no access to the private proof bytes and no new manifest content. Owners bind the
 * complete plan, exact identities and this proof to the same operation and selected attempts.
 * Throws ProjectError (Save: 'unsupported' with all issues when there are several).
 */
export async function checkDocument(parts, ctx) {
  if (parts.version === LEGACY_PROJECT_VERSION ||
      (parts.version === CONVERTED_PROJECT_VERSION && ctx.mode !== 'save')) {
    throw new ProjectError('version', { found: parts.version });
  }
  const revisions = checkedRevisions(parts.version, parts.settingsRevision);
  if (parts.version === CONVERTED_PROJECT_VERSION) checkAttachmentRows(parts.attachments);
  return checkRevision(parts, ctx, revisions);
}

async function checkRevision(parts, ctx, { imagesRevision, settingsRevision }, { detachedOpen = false } = {}) {
  // readDeclaration freezes the rows and file descriptors; keep its mapping private and
  // stable through async validation, independent expected checks and the actual byte hashes.
  // A native v2 or Save must not re-resolve a replaced declaration row after the comparison.
  const declaration = ctx.declaration;
  ctx = { ...ctx, declaration: declaration == null ? declaration : new Map(declaration) };
  const mode = ctx.mode === 'save' ? 'save' : 'open';
  const issues = new Issues(mode);
  const { records, version: projectVersion } = parts;

  const owners = checkDeck(issues, records.deck, ctx);
  if (!owners) {
    issues.finish();
    throw new ProjectError('slot', { slot: 'deck', path: 'data', reason: 'invalid' });
  }
  // The project's own content language (C06 requestedLocale), never the live app's
  const language = isRecord(records.settings) && LANGS.includes(records.settings.lang) ? records.settings.lang : null;
  const local = { ...ctx, mode, deckRecord: records.deck, language, datasets: new Map(), text: records.text,
    projectVersion, settingsRevision };
  checkSelection(issues, records.selection, owners, local);
  checkQuality(issues, records.quality);
  checkByEditRecord(issues, 'composition', records.composition, owners, local, {});
  const textGlobals = { globalMode: (check, v, path) => check.field(TEXT_MODES.includes(v), path) };
  if (isRecord(records.text) && own(records.text, 'savedProviderText')) {
    textGlobals.savedProviderText = (check, ids, path) => {
      if (!check.field(Array.isArray(ids) && ids.length > 0, path, 'array')) return;
      const selected = new Set(ids);
      const ordered = owners.groupOrder.filter((id) => selected.has(id) &&
        CATALOG_KINDS.includes(owners.groups.get(id).kind) && owners.groups.get(id).canonicalId !== null);
      check.field(ids.length === ordered.length && ids.every((id, i) => id === ordered[i]), path, 'owner-order');
    };
  }
  checkByEditRecord(
    issues,
    'text',
    records.text,
    owners,
    local,
    textGlobals,
    { deferProducer: true },
  );
  const converted = checkImages(issues, records.images, owners, local, imagesRevision, parts.attachments);
  checkByEditRecord(issues, 'typography', records.typography, owners, local, {
    globalEdition: (check, v, path) => checkChoice(check, v, path, EDITIONS),
  });
  checkSettings(issues, records.settings, owners, settingsRevision);
  checkLinkBases(issues, owners, records.images);

  // Attachment closure: every reference has a row, every row is referenced
  const rows = new Map(parts.attachments.map((a) => [a.id, a]));
  const { studio } = parts;
  if (studio) {
    const check = slotChecker(issues, 'studio');
    studio.drafts.forEach(({ tileId }, i) => {
      if (!owners.tiles.has(tileId)) check.bad(`studio.drafts[${i}].tileId`, 'dangling', { tileId });
    });
    studio.sources.forEach(({ attachmentId, mime, width, height, byteLength }, i) => {
      const row = rows.get(attachmentId);
      if (row && (row.mime !== mime || row.widthPx !== width || row.heightPx !== height || row.byteLength !== byteLength)) {
        check.bad(`studio.sources[${i}]`, 'identity', { attachmentId });
      }
    });
  }
  const used = new Set();
  for (const ref of attachmentRefs(records, studio)) {
    used.add(ref.attachmentId);
    if (!rows.has(ref.attachmentId)) issues.add('attachment-missing', { ...ref, ...ref.owner });
  }
  for (const id of rows.keys()) if (!used.has(id)) issues.add('attachment-unreferenced', { attachmentId: id });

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

  const savedReference = dataRequires.find((r) => r.id === REFERENCE_DATASET);
  const installedReference = savedReference && ctx.declaration?.get(requireKey(savedReference));
  const olderReference = detachedOpen && mode === 'open' && savedReference
    ? olderProjectReference(savedReference.version, installedReference) : null;
  const installedData = olderReference
    ? dataRequires.map((r) => r === savedReference ? installedReference : r) : dataRequires;
  const verified = await verifyRequirements(installedData, ctx.declaration, { readFile: ctx.readFile, signal: ctx.signal });

  // F5: catalog claims against the installed, verified C02 snapshot (independent of selectors)
  let reference = null;
  let unverified = [];
  let rebasedSelection = null;
  const refTriple = olderReference ? installedReference : savedReference;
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
    if (olderReference) {
      const { data, problem } = rebuildProjectSelection(records.selection, owners, olderReference, reference);
      if (problem) throw new ProjectError('slot', { slot: 'selection', ...problem });
      rebasedSelection = data;
    } else if (isRecord(records.selection.snapshot)) {
      const sel = records.selection;
      for (const key of C02_DESCRIPTOR) {
        if (sel.snapshot[key] !== reference.descriptor[key]) {
          throw new ProjectError('slot', { slot: 'selection', path: `data.snapshot.${key}`, reason: 'snapshot' });
        }
      }
    }
    const after = new Issues(mode);
    unverified = checkIdentities(after, owners, reference);
    checkUnresolvedCatalogIdentities(after, owners, records, settingsRevision, reference);
    after.finish();
  }
  // checkIdentities has verified the canonical primary, non-Token status and
  // selected art. A marked tile cannot enter the legacy unverified editor path.
  if (converted.length > 0) {
    const convertedIssues = new Issues(mode);
    const unverifiedTiles = new Set(unverified);
    for (const owner of converted) {
      const canonicalId = owners.tiles.get(owner.tileId).canonicalId;
      if (!reference || unverifiedTiles.has(owner.tileId) || reference.tokenStatus(canonicalId) !== 'nonToken') {
        convertedIssues.add('identity', { ...owner, slot: 'images', reason: 'converted-base-owner' });
      }
    }
    convertedIssues.finish();
  }
  // Verified installed datasets by ID, including their declared digests (C06 opens history packs
  // from these exact bytes and pins, never from the live app's loaded copies).
  const datasets = new Map();
  for (const r of installedData) {
    const key = requireKey(r);
    const digests = new Map(ctx.declaration.get(key).files.map(({ path, sha256 }) => [path, sha256]));
    datasets.set(r.id, { version: r.version, files: verified.get(key), digests });
  }
  const after = new Issues(mode);
  const savedProviderText = new Set(records.text.savedProviderText);
  for (const tileId of unverified) {
    const tile = owners.tiles.get(tileId);
    if (savedProviderText.has(tile.editGroupId)) {
      after.add('identity', { slot: 'text', path: 'data.savedProviderText', reason: 'unverified-owner',
        tileId, editGroupId: tile.editGroupId, copyIds: tile.copies.map(({ copyId }) => copyId) });
    }
  }
  // C06 text: P12 validates rows, sources and recorded history against the verified packs
  // (any shape problem has already been reported: issues.finish() above throws before this point)
  runProducer(after, 'text', records.text, owners, { ...local, reference, datasets });
  // A chosen Format or Banlist: P03 recomputes every row against the same verified view (X03)
  const sel = rebasedSelection ?? records.selection;
  if (sel.formatId !== null || sel.banlistId !== null) {
    runProducer(after, 'selection', sel, owners, { ...local, reference, datasets });
  }
  after.finish();

  // Producers can now derive the exact resource plan from checked, detached inputs.
  // Check its non-data triples separately; the already verified datasets are not read again.
  if (ctx.signal?.aborted) throw new ProjectError('cancelled');
  const assetContext = { reference, datasets, unverified, language, projectVersion,
    ...(projectVersion === CONVERTED_PROJECT_VERSION ? { settingsRevision } : {}) };
  if (detachedOpen || projectVersion === CONVERTED_PROJECT_VERSION) Object.freeze(unverified);
  if (detachedOpen) assetContext.editorEligibility = checkedEditorEligibility(records, owners, reference, unverified);
  if (detachedOpen || projectVersion === CONVERTED_PROJECT_VERSION) Object.freeze(assetContext);
  const assetNeed = deriveAssetRequirements(records, owners, ctx, assetContext);
  const listedAssets = mode === 'open' ? parts.requires.filter((r) => r.kind !== 'data') : null;
  const installedAppearances = detachedOpen
    ? await installedAppearanceRequirements(assetNeed, listedAssets, records.images, ctx) : [];
  const assetIssues = new Issues(mode);
  let checkedAssets = listedAssets;
  if (installedAppearances.length) {
    const installed = new Map(listedAssets.map((req) => [requireKey(req), req]));
    for (const req of installedAppearances) installed.set(requireKey(req), req);
    checkedAssets = [...installed.values()];
  }
  let assetRequires = checkRequiredTriples(assetNeed, checkedAssets, ctx.declaration, assetIssues);
  assetIssues.finish();
  // Compare the archive against the derived set before resolving installed material.
  const installedBackgroundFrames = detachedOpen && mode === 'open'
    ? await installedBackgroundFrameRequirements(assetRequires, ctx) : [];
  if (installedBackgroundFrames.length) {
    const installed = new Map(installedBackgroundFrames.map((req) => [requireKey(req), req]));
    assetRequires = assetRequires.map((req) => installed.get(requireKey(req)) ?? req);
  }
  const { selected, optional } = await selectedMaterials(assetNeed, assetRequires, ctx.declaration, records, mode, ctx);
  const restoreMode = mode === 'open' && records.quality.assetMode === 'lossless';
  const readMaterial = materialReader([...selected.values(), ...optional.values()], ctx.readFile, restoreMode, ctx.signal);
  const verifiedAssets = await verifyRequirements(assetRequires, ctx.declaration, {
    readFile: readMaterial, signal: ctx.signal,
  });
  // Attempt only authenticated selected masters after mandatory verification.
  // An observed failure remains separate from its expected byte identity.
  const optionalReads = new Map();
  for (const [key, identity] of optional) {
    if (ctx.signal?.aborted) throw new ProjectError('cancelled');
    let bytes;
    let reason = null;
    try {
      bytes = await readMaterial(identity.path);
    } catch (error) {
      if (ctx.signal?.aborted) throw new ProjectError('cancelled');
      if (error instanceof ProjectError || error instanceof RangeError || error?.name === 'AbortError') throw error;
      const observed = installedReadReasons.get(error);
      reason = observed?.path === identity.path && observed.signal === ctx.signal ? observed.reason : 'load';
    }
    if (ctx.signal?.aborted) throw new ProjectError('cancelled');
    if (reason === null) {
      const digest = await sha256Hex(bytes);
      if (ctx.signal?.aborted) throw new ProjectError('cancelled');
      if (bytes.byteLength === 0 || digest !== identity.sha256) reason = 'invalid';
      else verifiedAssets.get(key).set(identity.path, bytes);
    }
    optionalReads.set(key, Object.freeze({
      assetId: identity.id, kind: identity.kind, variant: VARIANT_LOSSLESS,
      path: identity.path, identity: reason === null ? identity : null, reason,
    }));
  }
  const { verifiedMaterials, nameRecipeMaterial } = checkedMaterialOf(
    selected, optional, optionalReads, verifiedAssets, ctx, restoreMode,
  );
  if (ctx.signal?.aborted) throw new ProjectError('cancelled');

  const requires = mode === 'open' ? parts.requires : [...dataRequires, ...assetRequires].sort(
    (a, b) => (a.kind === b.kind ? (a.id < b.id ? -1 : a.id > b.id ? 1 : 0) : a.kind < b.kind ? -1 : 1),
  );
  const checked = { owners, requires, reference, unverified, datasets, language, projectVersion,
    verifiedMaterials, nameRecipeMaterial,
    ...(installedBackgroundFrames.length ? { installedBackgroundFrames } : {}),
    ...(installedAppearances.length ? { installedAppearances } : {}),
    ...(rebasedSelection === null ? {} : { rebasedSelection }),
    ...(mode === 'save' || projectVersion === CONVERTED_PROJECT_VERSION ? { settingsRevision } : {}) };
  return detachedOpen ? Object.freeze({ ...checked, editorEligibility: assetContext.editorEligibility }) : checked;
}

/** Only parsed detached JSON reaches this boundary. The parser already bounds its depth. */
function freezeOpenParts(value) {
  if (value !== null && typeof value === 'object') {
    for (const child of Object.values(value)) freezeOpenParts(child);
    Object.freeze(value);
  }
  return value;
}

/**
 * Full legacy validation, pure staged migration of representable v1, then full v2 validation.
 * The controller has already checked the envelope, staged originals and loaded the declaration.
 * Never fetch installed files a second time. The checked bytes are retained in private snapshots
 * and each validation sees a separate copy; owner callbacks do not have access to the snapshots.
 * Both passes hash mandatory bytes and independently derive requirements against the same listed
 * triples. No permissive second-pass reader and no migration of a malformed v2 input.
 * Each pass shares its frozen editorEligibility with its requirements callback. Only the final
 * checked result can belong to the controller's branded Open candidate. Host preparation must
 * still recheck the mutable owner and dataset associations and verify stage custody.
 */
export async function checkOpenDocument(parts, ctx) {
  const open = { ...ctx, mode: 'open' };
  const supported = [LEGACY_PROJECT_VERSION, PROJECT_VERSION, UNRESOLVED_PROJECT_VERSION];
  if (ctx.allowConvertedOpen === true) supported.push(CONVERTED_PROJECT_VERSION);
  if (!supported.includes(parts.version)) {
    throw new ProjectError('version', { found: parts.version });
  }
  const revisions = projectRevisions(parts.version);
  // Validators and plans receive read-only detached records, never live document objects.
  freezeOpenParts(parts);
  if (parts.version !== LEGACY_PROJECT_VERSION) {
    if (parts.version === CONVERTED_PROJECT_VERSION) {
      checkedRevisions(parts.version, parts.settingsRevision);
      checkAttachmentRows(parts.attachments);
    }
    return { parts, checked: await checkRevision(parts, open, revisions, { detachedOpen: true }) };
  }

  // Freeze the declaration mapping for this operation; readDeclaration has already frozen
  // the individual entries and file descriptors. It is never exposed to producer callbacks.
  const declaration = open.declaration === null ? null : new Map(open.declaration);
  const retained = new Map();
  const failedReads = new Map();
  const readFile = open.readFile ?? readInstalledFile;
  const legacyReader = async (path, options) => {
    if (failedReads.has(path)) throw failedReads.get(path);
    if (!retained.has(path)) {
      const signal = options?.signal;
      const retainedBytes = options?.retainedBytes ?? null;
      try {
        const bytes = await readFile(path, options);
        if (signal?.aborted) throw new ProjectError('cancelled');
        retained.set(path, copyInstalledBytes(bytes, { path, signal, retainedBytes }));
      } catch (error) {
        // Preserve the actual attempted read failure and its private provenance.
        // The migrated check must neither retry it nor infer a failure for a new path.
        failedReads.set(path, error);
        throw error;
      }
    }
    return retained.get(path).slice();
  };
  const { requires: legacyRequires, verifiedMaterials: legacyMaterials } =
    await checkRevision(parts, { ...open, declaration, readFile: legacyReader }, revisions, { detachedOpen: true });

  // A successful legacy check refused every sourced custom and every mixed provenance tile.
  // Only explicitly non-applicable tiles remain. No original printable digits are inferred.
  const records = {
    ...parts.records,
    settings: {
      ...parts.records.settings,
      byTile: parts.records.settings.byTile.map(({ tileId, setNumber }) => ({
        tileId, setNumber, sourcePrintedOriginal: null,
      })),
    },
  };
  const migrated = freezeOpenParts(validateManifest(buildManifest({
    records, attachments: parts.attachments, requires: legacyRequires,
  })));
  const retainedReader = async (path) => {
    if (failedReads.has(path)) throw failedReads.get(path);
    if (!retained.has(path)) throw new ProjectError('requires', { reason: 'unverified-migration-resource', path });
    return retained.get(path).slice();
  };
  const checked = await checkRevision(migrated, { ...open, declaration, readFile: retainedReader },
    checkedRevisions(migrated.version, migrated.settingsRevision), { detachedOpen: true });
  const legacyEntries = [...legacyMaterials.entries, ...legacyMaterials.imageEntries];
  const currentEntries = [...checked.verifiedMaterials.entries, ...checked.verifiedMaterials.imageEntries];
  const legacyRestore = legacyMaterials.restore;
  const currentRestore = checked.verifiedMaterials.restore;
  const sameRestore = legacyRestore === null ? currentRestore === null : currentRestore !== null &&
    legacyRestore.declarationSha256 === currentRestore.declarationSha256 &&
    legacyRestore.losslessExpectations.length === currentRestore.losslessExpectations.length &&
    legacyRestore.losslessExpectations.every((identity, i) =>
      sameMaterialIdentity(identity, currentRestore.losslessExpectations[i])) &&
    legacyRestore.sourceReads.length === currentRestore.sourceReads.length &&
    legacyRestore.sourceReads.every((row, i) => {
      const next = currentRestore.sourceReads[i];
      return row.assetId === next.assetId && row.kind === next.kind && row.variant === next.variant &&
        row.path === next.path && row.reason === next.reason &&
        (row.identity === null ? next.identity === null : next.identity !== null &&
          sameMaterialIdentity(row.identity, next.identity));
    });
  if (legacyEntries.length !== currentEntries.length ||
      legacyEntries.some((identity, i) => !sameMaterialIdentity(identity, currentEntries[i])) || !sameRestore) {
    throw new ProjectError('requires', { reason: 'inconsistent', field: 'migration-material' });
  }
  return { parts: migrated, checked };
}
