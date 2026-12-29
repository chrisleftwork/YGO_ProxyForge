/**
 * Detached checked project inputs (P02).
 *
 * P13 validates the records, their producers and installed data before calling the
 * resource planner. The final Open candidate has also passed the normalized
 * check. This module joins those checked inputs, derives the pure front resource
 * requirements and prepares one fresh C01 document without consulting live owners.
 */
import { DECK_VERSION, restoreDeck, runsOf, tilesOf, validateDeck } from './deck_state.js';
import { deckFromRecord, LANGS, ownerOrderOf, PROJECT_VERSION, UNRESOLVED_PROJECT_VERSION,
  CONVERTED_PROJECT_VERSION, UNRESOLVED_SETTINGS_REVISION, CONVERTED_CATALOG_PROVENANCE, readDeclaration,
  sha256Hex } from './project/bindings.js';
import { ProjectError, parseStrictJson, checkLimit } from './project/archive.js';
import { attachmentIdOf, describe, IMAGE_MIMES } from './project/attachments.js';
import { DECLARATION_PATH, hasImageMaterialCustody, hasStageCustody } from './project/controller.js';
import { checkedUploadWithoutBase, checkedArtPlan, liveArtPlan, pdfPictureOwners } from './art_placement.js';
import { getReferenceState, CATALOG_SOURCE, DATASET_ID } from './reference.js';
import { checkedFrontProjection, generatedSourcePrintedOriginal, planCheckedOrdinaryFront, planCheckedSavedEditor,
  selectedTitleFace, nameRecipeProviderMatches, CompositionError } from './model.js';
import { OrdinaryTextUnavailable, ordinaryFacePolicy } from './typography.js';
import { isKnownSource, backSource, sourcePath, sourceVariants, variantFor, sourceGeneration,
  loadCheckedLosslessAuthority,
  ASSET_MODE_LOSSLESS, ASSET_MODE_STANDARD, ASSET_FETCH_TIMEOUT_MS,
  VARIANT_STANDARD, VARIANT_LOSSLESS, VARIANT_SHARED } from './assets.js';

const TILE_FIELDS = [
  'tileId', 'section', 'editGroupId', 'artLinkId', 'kind',
  'canonicalId', 'artworkId', 'sourceId',
];
const GROUP_FIELDS = ['editGroupId', 'kind', 'canonicalId'];

function refuse(slot, path, reason, owner = {}) {
  throw new ProjectError('binding-unavailable', { slot, path, reason, ...owner });
}

function isRecord(value) {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === null || prototype === Object.prototype;
}

function sameArray(actual, expected) {
  return Array.isArray(actual) && actual.length === expected.length &&
    expected.every((value, i) => Object.is(actual[i], value));
}

function sameFields(actual, expected, fields) {
  return isRecord(actual) &&
    fields.every((key) => Object.hasOwn(actual, key) && Object.is(actual[key], expected[key]));
}

function sameRecord(actual, expected) {
  return sameFields(actual, expected, Object.keys(expected)) &&
    Object.keys(actual).length === Object.keys(expected).length;
}

function sameMap(actual, expected) {
  return actual instanceof Map && sameArray([...actual.keys()], [...expected.keys()]) &&
    [...expected].every(([key, value]) => Object.is(actual.get(key), value));
}

const keyOf = ({ kind, id }) => `${kind}:${id}`;
const materialKeyOf = (identity) => `${keyOf(identity)}\0${identity.path}`;

/** Copy only mutable JSON branches. In particular, keep the exact frozen Open
 * record/row references shared with P13 and P03. A Save capture can be mutable.
 */
function immutableJson(value, visiting = new Set(), allowUndefined = false) {
  if (value === null || typeof value === 'string' || typeof value === 'boolean' ||
      (allowUndefined && value === undefined) ||
      (typeof value === 'number' && Number.isFinite(value))) return value;
  if (typeof value !== 'object' || visiting.has(value)) {
    refuse('deck', 'data', 'checked-record-value');
  }
  const array = Array.isArray(value);
  if (array ? Object.keys(value).length !== value.length : !isRecord(value)) {
    refuse('deck', 'data', 'checked-record-value');
  }
  visiting.add(value);
  const keys = array ? Array.from(value.keys()) : Object.keys(value);
  const children = keys.map((key) => immutableJson(value[key], visiting, allowUndefined));
  visiting.delete(value);
  if (Object.isFrozen(value) && keys.every((key, i) => Object.is(value[key], children[i]))) return value;
  return Object.freeze(array ? children : Object.fromEntries(keys.map((key, i) => [key, children[i]])));
}

/** Existing PDF models and mapper inputs can omit ordinary layout fields. */
export function immutablePdfValue(value) {
  return immutableJson(value, new Set(), true);
}

/** Reconcile the mutable P13 owner wrappers against their exact checked copy rows.
 * Owner order comes from physical copies, never enumeration of C01 group keys.
 */
function checkedOwnerGraph(deck, owners) {
  if (deck?.version !== DECK_VERSION || !Array.isArray(deck.copies) ||
      !Array.isArray(deck.editGroups) || !deck.copies.every(isRecord)) {
    refuse('deck', 'data', 'owner-association');
  }
  const { tileOrder, groupOrder } = ownerOrderOf(deck);
  if (!(owners?.tiles instanceof Map) || !(owners.groups instanceof Map) ||
      !sameArray(owners.tileOrder, tileOrder) || !sameArray(owners.groupOrder, groupOrder) ||
      !sameArray([...owners.tiles.keys()], tileOrder) || !sameArray([...owners.groups.keys()], groupOrder)) {
    refuse('deck', 'data', 'owner-order');
  }
  checkRows(deck.editGroups, 'deck', 'data.editGroups', 'editGroupId', groupOrder);

  const tiles = new Map(tileOrder.map((id) => [id, []]));
  const groups = new Map(groupOrder.map((id) => [id, { copies: [], tileIds: [] }]));
  const copyIds = new Set();
  for (const copy of deck.copies) {
    const { copyId, tileId, editGroupId } = copy;
    const owner = owners.tiles.get(tileId);
    const group = owners.groups.get(editGroupId);
    if (copyIds.has(copyId) || !sameFields(owner, copy, TILE_FIELDS) ||
        !sameFields(group, copy, GROUP_FIELDS)) {
      refuse('deck', 'data.copies', 'owner-association', { copyId, tileId, editGroupId });
    }
    copyIds.add(copyId);
    tiles.get(tileId).push(copy);
    groups.get(editGroupId).copies.push(copy);
  }
  for (const [tileId, copies] of tiles) {
    const owner = owners.tiles.get(tileId);
    if (!sameArray(owner.copies, copies)) {
      refuse('deck', 'data.copies', 'owner-association', { tileId });
    }
    groups.get(owner.editGroupId).tileIds.push(tileId);
  }
  for (const [editGroupId, expected] of groups) {
    const owner = owners.groups.get(editGroupId);
    if (!sameArray(owner.copies, expected.copies) || !sameArray(owner.tiles, expected.tileIds)) {
      refuse('deck', 'data.editGroups', 'owner-association', { editGroupId });
    }
  }
  return { tileOrder, groupOrder, groups };
}

/** Per-owner row order was checked by P13. Check again at the join so a mismatched
 * record or changed wrapper cannot associate a row with a different card.
 */
function checkRows(rows, slot, path, key, order) {
  if (!Array.isArray(rows) || rows.length !== order.length) refuse(slot, path, 'owner-rows');
  for (const [i, id] of order.entries()) {
    const row = rows[i];
    if (!isRecord(row) || !Object.hasOwn(row, key) || row[key] !== id) {
      refuse(slot, `${path}[${i}]`, 'owner-rows', { [key]: id });
    }
  }
}

function checkedSettingsRevision(projectVersion, settingsRevision) {
  if (![1, PROJECT_VERSION, UNRESOLVED_PROJECT_VERSION, CONVERTED_PROJECT_VERSION].includes(projectVersion)) {
    refuse('settings', 'data', 'version');
  }
  const expected = projectVersion === CONVERTED_PROJECT_VERSION ? UNRESOLVED_SETTINGS_REVISION : projectVersion;
  // Direct legacy callers may omit this field; v4 must carry P13's validated value.
  if ((projectVersion === CONVERTED_PROJECT_VERSION || settingsRevision !== undefined) && settingsRevision !== expected) {
    refuse('settings', 'data', 'version');
  }
  return expected;
}

function checkJoinedRows(records, projectVersion, settingsRevision, tileOrder, groupOrder, owners) {
  for (const slot of ['composition', 'text', 'images', 'typography', 'settings']) {
    checkRows(records[slot]?.byEdit, slot, 'data.byEdit', 'editGroupId', groupOrder);
  }
  for (const slot of ['images', 'settings']) {
    checkRows(records[slot]?.byTile, slot, 'data.byTile', 'tileId', tileOrder);
  }
  const selection = records.selection;
  if (!isRecord(selection)) refuse('selection', 'data', 'owner-rows');
  const none = selection.formatId === null && selection.banlistId === null;
  if (none ? selection.snapshot !== null : !isRecord(selection.snapshot)) {
    refuse('selection', 'data.snapshot', 'owner-rows');
  }
  checkRows(selection.byTile, 'selection', 'data.byTile', 'tileId', none ? [] : tileOrder);

  for (const [i, tileId] of tileOrder.entries()) {
    const row = records.settings.byTile[i];
    const tile = owners.tiles.get(tileId);
    const unresolvedVersion = settingsRevision === UNRESOLVED_SETTINGS_REVISION;
    if (Object.hasOwn(row, 'sourcePrintedOriginal') !== (settingsRevision !== 1) ||
        Object.hasOwn(row, 'unresolvedCatalogSource') !== unresolvedVersion ||
        (projectVersion === 1 && tile.kind === 'custom' && tile.sourceId !== null)) {
      refuse('settings', `data.byTile[${i}].sourcePrintedOriginal`, 'version', { tileId });
    }
    if (unresolvedVersion) {
      const required = tile.kind === 'catalog' && tile.canonicalId === null && tile.artworkId !== null;
      if (required ? !isRecord(row.unresolvedCatalogSource) : row.unresolvedCatalogSource !== null) {
        refuse('settings', `data.byTile[${i}].unresolvedCatalogSource`, 'origin', { tileId });
      }
    }
  }
}

/**
 * Shared ordered input for the all-copy resource planner and detached Open.
 * The context is the one P13 passes to assetRequirements, including the legacy
 * and current versions. The result carries raw values; it is not a resource plan.
 */
export function joinCheckedRows(records, owners, context = {}) {
  const { projectVersion, language } = context;
  const settingsRevision = checkedSettingsRevision(projectVersion, context.settingsRevision);
  if (!LANGS.includes(language) || language !== records?.settings?.lang) {
    refuse('settings', 'data.lang', 'language');
  }
  const { tileOrder, groupOrder, groups } = checkedOwnerGraph(records.deck, owners);
  checkJoinedRows(records, projectVersion, settingsRevision, tileOrder, groupOrder, owners);
  const snapshot = immutableJson(records);
  const tileCopies = new Map(tileOrder.map((id) => [id, []]));
  const groupCopies = new Map(groupOrder.map((id) => [id, []]));
  for (const copy of snapshot.deck.copies) {
    tileCopies.get(copy.tileId).push(copy);
    groupCopies.get(copy.editGroupId).push(copy);
  }
  const groupRows = groupOrder.map((editGroupId, i) => {
    const copies = Object.freeze(groupCopies.get(editGroupId));
    const { kind, canonicalId } = copies[0];
    return Object.freeze({
      editGroupId, kind, canonicalId,
      deckRow: snapshot.deck.editGroups[i],
      copies,
      tileIds: Object.freeze(groups.get(editGroupId).tileIds),
      compositionRow: snapshot.composition.byEdit[i],
      textRow: snapshot.text.byEdit[i],
      imageRow: snapshot.images.byEdit[i],
      typographyRow: snapshot.typography.byEdit[i],
      settingsRow: snapshot.settings.byEdit[i],
    });
  });
  const byGroup = new Map(groupRows.map((row) => [row.editGroupId, row]));
  const tileRows = tileOrder.map((tileId, i) => {
    const copies = Object.freeze(tileCopies.get(tileId));
    const { section, editGroupId, artLinkId, kind, canonicalId, artworkId, sourceId } = copies[0];
    return Object.freeze({
      tileId, section, editGroupId, artLinkId, kind, canonicalId, artworkId, sourceId,
      copies,
      group: byGroup.get(editGroupId),
      imageRow: snapshot.images.byTile[i],
      settingsRow: snapshot.settings.byTile[i],
      selectionRow: snapshot.selection.byTile[i] ?? null,
    });
  });
  const origins = groupRows.map(({ editGroupId, kind, canonicalId }) =>
    Object.freeze({ editGroupId, origin: kind, canonicalId }));
  const rows = Object.freeze({
    projectVersion, language, records: snapshot, copies: snapshot.deck.copies,
    ...(projectVersion === CONVERTED_PROJECT_VERSION ? { settingsRevision } : {}),
    tileOrder: Object.freeze(tileOrder), groupOrder: Object.freeze(groupOrder),
    groups: Object.freeze(groupRows), tiles: Object.freeze(tileRows),
    origins: Object.freeze(origins),
  });
  checkConvertedOwners(rows, context);
  return rows;
}

/** Recheck C02 and per-tile claims only; no stage or byte authority exists in
 * the resource callback. P13 owns schema and attachment closure. */
function checkConvertedOwners(rows, context) {
  let marked = 0;
  let covered = 0;
  for (const tile of rows.tiles) {
    const base = tile.imageRow.base;
    if (checkedUploadWithoutBase(tile, rows.projectVersion)) {
      covered++;
      if (['catalog', 'catalogToken'].includes(tile.kind) &&
          (tile.canonicalId === null || !context.reference || !Array.isArray(context.unverified) ||
            context.unverified.includes(tile.tileId))) {
        refuse('images', 'data.byTile', 'upload-source-owner', { tileId: tile.tileId, editGroupId: tile.editGroupId });
      }
    }
    if (!isRecord(base) || !Object.hasOwn(base, 'provenance')) continue;
    marked++;
    const owner = { tileId: tile.tileId, editGroupId: tile.editGroupId,
      copyIds: tile.copies.map(({ copyId }) => copyId) };
    if (rows.projectVersion !== CONVERTED_PROJECT_VERSION ||
        Reflect.ownKeys(base).length !== 3 || base.provenance !== CONVERTED_CATALOG_PROVENANCE ||
        !Object.hasOwn(base, 'artworkId') || !Object.hasOwn(base, 'attachmentId') ||
        tile.kind !== 'catalog' || tile.sourceId !== null || tile.canonicalId === null || tile.artworkId === null ||
        base.artworkId !== tile.artworkId || typeof base.attachmentId !== 'string' ||
        !/^sha256:[0-9a-f]{64}$/.test(base.attachmentId) || tile.settingsRow.sourcePrintedOriginal !== null ||
        tile.settingsRow.unresolvedCatalogSource !== null || !Array.isArray(context.unverified) ||
        context.unverified.includes(tile.tileId) || !context.reference) {
      refuse('images', 'data.byTile', 'converted-base-owner', owner);
    }
    const primary = context.reference.resolve(tile.canonicalId);
    const selected = context.reference.resolve(tile.artworkId);
    if (primary?.match !== 'primary' || primary.canonicalId !== tile.canonicalId ||
        context.reference.tokenStatus(tile.canonicalId) !== 'nonToken' ||
        !['primary', 'alias'].includes(selected?.match) || selected.canonicalId !== tile.canonicalId ||
        selected.artworkId !== tile.artworkId) {
      refuse('images', 'data.byTile', 'converted-base-owner', owner);
    }
  }
  if (rows.projectVersion === CONVERTED_PROJECT_VERSION && marked === 0 && covered === 0) {
    refuse('images', 'data.byTile', 'converted-base-required');
  }
}

/** Eligibility is an association to checked rows, not proof of staged bytes or
 * printed provenance. Open supplies it; older direct/Save callers may omit it. */
function checkEditorEligibility(rows, context) {
  if (!Object.hasOwn(context, 'editorEligibility')) return;
  const entries = context.editorEligibility;
  const keys = ['tileId', 'editGroupId', 'copyIds', 'canonicalId', 'artworkId', 'attachmentId'];
  if (!Array.isArray(entries) || !Object.isFrozen(entries) || !Array.isArray(context.unverified)) {
    refuse('deck', 'data', 'editor-eligibility');
  }
  let previous = -1;
  for (const entry of entries) {
    const index = rows.tiles.findIndex((tile) => tile.tileId === entry?.tileId);
    const tile = rows.tiles[index];
    if (!isRecord(entry) || !Object.isFrozen(entry) || Reflect.ownKeys(entry).length !== keys.length ||
        !keys.every((key) => Object.hasOwn(entry, key)) || !Array.isArray(entry.copyIds) ||
        !Object.isFrozen(entry.copyIds) || index <= previous || !tile ||
        tile.kind !== 'catalog' || tile.canonicalId === null || tile.artworkId === null ||
        tile.sourceId !== null || tile.artLinkId !== null || !context.unverified.includes(tile.tileId) ||
        entry.editGroupId !== tile.editGroupId || entry.canonicalId !== tile.canonicalId ||
        entry.artworkId !== tile.artworkId || !sameArray(entry.copyIds, tile.copies.map(({ copyId }) => copyId)) ||
        tile.imageRow.base?.artworkId !== tile.artworkId ||
        entry.attachmentId !== tile.imageRow.base?.attachmentId) {
      refuse('deck', 'data', 'editor-eligibility');
    }
    const selected = context.reference?.resolve(tile.artworkId);
    if (!selected || (selected.canonicalId !== null &&
        (selected.canonicalId !== tile.canonicalId || context.reference.tokenStatus(selected.canonicalId) === 'token'))) {
      refuse('deck', 'data', 'editor-eligibility', { tileId: tile.tileId });
    }
    previous = index;
  }
}

/** The ordinary generated original is an identity-derived value, before any
 * display choice. A checked sourced custom has its independent v2 fact instead.
 */
function ordinaryPrintedOriginal(tile, reference, unverified, owner) {
  if (tile.kind !== 'catalog' && tile.kind !== 'catalogToken') {
    return tile.sourceId === null ? '' : undefined;
  }
  const archived = tile.settingsRow.unresolvedCatalogSource;
  if (archived != null) {
    // The v3 fact was checked by P13. Keep it distinct from a C02 owner
    // and compare the retained typed original to its own selected stable ID.
    if (!reference || !unverified?.has(tile.tileId) || tile.kind !== 'catalog' || tile.canonicalId !== null ||
        tile.artworkId === null || tile.artLinkId !== null || tile.sourceId !== null ||
        tile.group.deckRow.sharingKey !== null || tile.settingsRow.sourcePrintedOriginal !== null ||
        !isRecord(archived.printedOriginal) || archived.printedOriginal.state !== 'digits' ||
        archived.printedOriginal.digits !== generatedSourcePrintedOriginal({ state: 'selected-id', id: tile.artworkId }).digits) {
      refuse('settings', 'data.byTile', 'original-unavailable', owner);
    }
    return archived.printedOriginal.digits;
  }
  if (!reference || !unverified || unverified.has(tile.tileId) || tile.canonicalId === null) {
    refuse('settings', 'data.byTile', 'original-unavailable', owner);
  }
  const primary = reference.resolve(tile.canonicalId);
  const status = tile.kind === 'catalogToken' ? 'token' : 'nonToken';
  if (primary.match !== 'primary' || primary.canonicalId !== tile.canonicalId ||
      reference.tokenStatus(tile.canonicalId) !== status) {
    refuse('settings', 'data.byTile', 'original-unavailable', owner);
  }
  if (tile.artworkId !== null) {
    const selected = reference.resolve(tile.artworkId);
    if (!['primary', 'alias'].includes(selected.match) || selected.canonicalId !== tile.canonicalId ||
        selected.artworkId !== tile.artworkId) {
      refuse('settings', 'data.byTile', 'original-unavailable', owner);
    }
  }
  return generatedSourcePrintedOriginal({ state: 'selected-id', id: tile.artworkId ?? tile.canonicalId }).digits;
}

function fontRequirement(identity) {
  return { kind: 'font', id: identity.fontId, version: identity.version,
    files: [{ path: identity.path, sha256: identity.sha256 }] };
}

// Arial Bold is a selected-title-only face, outside the ordinary policy's
// candidates. Its independently reviewed version and material are explicit.
const ARIAL_TITLE_IDENTITY = Object.freeze({ fontId: 'font:arial_bold', version: 'p06-arial-bold-766f06ac8761',
  path: 'assets/typography/arial-bold.ttf', sha256: '766f06ac8761f82f25d032a220e89438f6064591af9915061f20b949efdedf69' });

function titleFontRequirement(fontId, owner) {
  const face = selectedTitleFace(fontId);
  const identity = fontId === ARIAL_TITLE_IDENTITY.fontId ? ARIAL_TITLE_IDENTITY : ordinaryFacePolicy.identity(fontId);
  if (!identity || identity.fontId !== fontId || typeof identity.version !== 'string' || !identity.version ||
      identity.path !== face.path || identity.sha256 !== face.sha256) {
    refuse('requires', 'requires', 'title-face-identity', { ...owner, role: 'name-font', fontId });
  }
  return fontRequirement(identity);
}

function checkedSources({ imageEntries, providerRequirement, titleFontIds, ordinaryFaces }, owner, checkFaces = false) {
  const sources = [];
  for (const { assetId, role } of imageEntries) {
    if (!isKnownSource(assetId)) refuse('requires', 'requires', 'source', { ...owner, role, id: assetId });
    sources.push({ kind: assetId.startsWith('frame:') ? 'frame' : 'render', id: assetId });
  }
  if (providerRequirement) sources.push(providerRequirement);
  for (const fontId of titleFontIds) sources.push(titleFontRequirement(fontId, owner));
  for (const identity of ordinaryFaces) {
    if (checkFaces && !sameRecord(identity, ordinaryFacePolicy.identity(identity.fontId) ?? {})) {
      refuse('requires', 'requires', 'ordinary-face-identity', { ...owner, fontId: identity.fontId });
    }
    sources.push(fontRequirement(identity));
  }
  return sources;
}

function checkedFrontSources(front, ordinary, owner) {
  return checkedSources({ imageEntries: front.imageEntries, providerRequirement: front.providerRequirement,
    titleFontIds: front.titlePlan?.fontIds ?? [], ordinaryFaces: ordinary.sourceEntries.map(({ identity }) => identity) }, owner);
}

function checkedTilePlan(tile, art, rows, context, unverified, eligibility) {
  const { group } = tile;
  const owner = { tileId: tile.tileId, editGroupId: tile.editGroupId, copyIds: tile.copies.map((copy) => copy.copyId) };
  const settings = rows.records.settings;
  try {
    if (art?.tileId !== tile.tileId || art.editGroupId !== tile.editGroupId) {
      refuse('images', 'data', 'owner-association', owner);
    }
    if (eligibility) {
      if (art.base?.attachmentId !== eligibility.attachmentId) {
        refuse('images', 'data', 'editor-eligibility', owner);
      }
      const editor = planCheckedSavedEditor({
        compositionRow: group.compositionRow, textRow: group.textRow, typographyRow: group.typographyRow,
        globalEdition: rows.records.typography.globalEdition, tileSettings: tile.settingsRow,
        settings, groupSettings: group.settingsRow, language: rows.language, magicWording: settings.useMagicWording,
        frameOpacity: art.values.frameOpacity,
        frameRegionOpacity: art.values.frameRegionOpacity,
        backgroundFrame: art.values.backgroundFrame,
        printedSource: { state: 'unavailable', reason: 'original-unavailable' },
      });
      const sources = checkedSources(editor.requirements, owner, true);
      return { sources, eligibility, projection: immutableJson({ ...owner, kind: editor.kind,
        printedSource: editor.printedSource, savedDisplay: editor.savedDisplay }) };
    }
    const original = ordinaryPrintedOriginal(tile, context.reference, unverified, owner);
    const projected = checkedFrontProjection({
      compositionRow: group.compositionRow, textRow: group.textRow, typographyRow: group.typographyRow,
      globalEdition: rows.records.typography.globalEdition,
      printed: { projectVersion: rows.settingsRevision ?? rows.projectVersion, kind: tile.kind, sourceId: tile.sourceId,
        canonicalId: tile.canonicalId, artworkId: tile.artworkId, settingsRow: tile.settingsRow, ordinaryOriginal: original },
      settings, groupSettings: group.settingsRow, language: rows.language, magicWording: settings.useMagicWording,
    });
    const model = immutableJson(projected.model);
    const editionPlan = immutableJson(projected.editionPlan);
    const { front, ordinary } = planCheckedOrdinaryFront(model, settings.watermark, editionPlan,
      ordinaryFacePolicy, art.values.frameOpacity, art.values.frameRegionOpacity, art.values.backgroundFrame);
    if (!front.titlePlan) refuse('requires', 'requires', 'title-plan', owner);
    const sources = checkedFrontSources(front, ordinary, owner);
    // The final Open consumer must retain this very effective model and plan,
    // rather than generating another model after P13 verifies the requirements.
    return { sources, projection: immutableJson({ ...owner, base: projected.base, model, editionPlan,
      textFrom: projected.textFrom, front, ordinary }) };
  } catch (error) {
    if (error instanceof ProjectError) throw error;
    if (error instanceof OrdinaryTextUnavailable) {
      const { reason, ...detail } = error.detail;
      refuse('requires', 'requires', reason, { ...owner, ...detail });
    }
    if (error instanceof CompositionError) {
      refuse('requires', 'requires', error.reason, { ...owner, role: error.field });
    }
    refuse('requires', 'requires', 'producer', { ...owner, role: 'resource-plan' });
  }
}

// Only the exact immutable Open record can authorize a later detached material
// binding. A migrated final v2 record has its own independently derived plan.
const resourcePlans = new WeakMap();

function orderedFrontRequirements(copies, tileSources) {
  const required = new Map();
  for (const copy of copies) {
    for (const item of tileSources.get(copy.tileId)) {
      const key = `${item.kind}:${item.id}`;
      const prior = required.get(key);
      if (prior) {
        const expected = prior.requirement;
        if (expected.version !== item.version || expected.files?.[0]?.path !== item.files?.[0]?.path ||
            expected.files?.[0]?.sha256 !== item.files?.[0]?.sha256) {
          const affected = copies.filter((member) => tileSources.get(member.tileId)
            .some((source) => source.kind === item.kind && source.id === item.id));
          refuse('requires', 'requires', 'inconsistent', { kind: item.kind, id: item.id,
            tileId: copy.tileId, editGroupId: copy.editGroupId, copyIds: affected.map((member) => member.copyId) });
        }
        if (prior.copyIds.at(-1) !== copy.copyId) prior.copyIds.push(copy.copyId);
      } else {
        required.set(key, { requirement: immutableJson(item), copyIds: [copy.copyId] });
      }
    }
  }
  return Object.freeze([...required.values()].map(({ requirement, copyIds }) =>
    Object.freeze({ requirement, copyIds: Object.freeze(copyIds) })));
}

/** Actual pure front requirements for P13's checked-record callback. One
 * effective projection per tile, then a join in physical copy order. Back,
 * attachments and datasets remain the independent P13 requirements. The
 * current P06 policy refuses any unproved ordinary cluster/style decision.
 */
export function planCheckedProjectResources(records, owners, context) {
  const rows = joinCheckedRows(records, owners, context);
  checkEditorEligibility(rows, context);
  const artPlan = checkedArtPlan(rows);
  const unverified = Array.isArray(context.unverified) ? new Set(context.unverified) : null;
  const eligible = new Map((context.editorEligibility ?? []).map((entry) => [entry.tileId, entry]));
  const tiles = rows.tiles.map((tile, i) => checkedTilePlan(tile, artPlan.tiles[i], rows, context, unverified,
    eligible.get(tile.tileId)));
  const tileSources = new Map(tiles.map(({ projection, sources }) => [projection.tileId, sources]));
  const requirements = orderedFrontRequirements(rows.copies, tileSources);
  if (rows.records === records) {
    resourcePlans.set(records, Object.freeze({ rows, owners, reference: context.reference,
      datasets: context.datasets, datasetEntries: new Map(context.datasets),
      unverified: context.unverified, unverifiedTiles: Object.freeze([...(unverified ?? [])]),
      hasEditorEligibility: Object.hasOwn(context, 'editorEligibility'), editorEligibility: context.editorEligibility,
      fronts: Object.freeze(tiles.map(({ projection, eligibility }) => eligibility ? null : projection)),
      editorPlans: Object.freeze(tiles.map(({ projection, eligibility }) => eligibility
        ? Object.freeze({ eligibility, projection }) : null)), requirements, artPlan }));
  }
  return requirements;
}

/** The controller has already converted the deck. Compare its wrapper with the
 * P13 adapter's canonical projection of the exact final record. Group keys are
 * compared by ID, because integer-like group IDs can change object enumeration.
 */
function checkDeckWrapper(wrapper, record) {
  const expected = deckFromRecord(record);
  if (wrapper?.deck?.version !== expected.deck.version ||
      !Array.isArray(wrapper.deck.copies) || wrapper.deck.copies.length !== expected.deck.copies.length ||
      !sameMap(wrapper.sourceIds, expected.sourceIds) || !sameMap(wrapper.generators, expected.generators) ||
      !isRecord(wrapper.deck.editGroups) ||
      Object.keys(wrapper.deck.editGroups).length !== expected.generators.size) {
    refuse('deck', 'data', 'deck-wrapper');
  }
  for (const [i, copy] of expected.deck.copies.entries()) {
    if (!sameRecord(wrapper.deck.copies[i], copy)) {
      refuse('deck', `data.copies[${i}]`, 'deck-wrapper', { copyId: copy.copyId });
    }
  }
  for (const id of expected.generators.keys()) {
    if (!Object.hasOwn(wrapper.deck.editGroups, id) ||
        !sameRecord(wrapper.deck.editGroups[id], expected.deck.editGroups[id])) {
      refuse('deck', 'data.editGroups', 'deck-wrapper', { editGroupId: id });
    }
  }
}

const bindings = new WeakMap();

/** Prepare one fresh C01 document from P13's final normalized checked candidate.
 * Keep the operation's original mutable owner/map wrappers private. A caller
 * retains those inputs for later P03/P12/etc preparation; this public immutable
 * projection holds no owner Map, verified byte handle or install capability.
 */
export function prepareCheckedOwnerInputs(candidate, { operation, signal } = {}) {
  if (signal?.aborted) throw new ProjectError('cancelled');
  if (operation === null || (typeof operation !== 'object' && typeof operation !== 'symbol') ||
      typeof signal?.aborted !== 'boolean') {
    refuse('deck', 'data', 'operation');
  }
  const { parts, staged, checked, deck } = candidate ?? {};
  if (![PROJECT_VERSION, UNRESOLVED_PROJECT_VERSION, CONVERTED_PROJECT_VERSION].includes(parts?.version) ||
      checked?.projectVersion !== parts.version) {
    refuse('deck', 'data', 'version');
  }
  if (!(staged instanceof Map)) refuse('images', 'data', 'staged-input');
  const owners = checked.owners;
  const rows = joinCheckedRows(parts.records, owners, checked);
  checkEditorEligibility(rows, checked);
  if (!Object.isFrozen(parts) || rows.records !== parts.records) {
    refuse('deck', 'data', 'immutable-records');
  }
  const plan = resourcePlans.get(parts.records);
  if (Object.hasOwn(checked, 'editorEligibility') && (checked.editorEligibility.length > 0 || plan) &&
      (!plan || !plan.hasEditorEligibility || plan.editorEligibility !== checked.editorEligibility ||
        plan.rows.records !== parts.records || plan.owners !== owners || plan.reference !== checked.reference ||
        plan.datasets !== checked.datasets || !sameMap(checked.datasets, plan.datasetEntries) ||
        plan.unverified !== checked.unverified || !sameArray(checked.unverified, plan.unverifiedTiles))) {
    refuse('requires', 'requires', 'checked-plan-association');
  }
  checkDeckWrapper(deck, parts.records.deck);
  if (signal?.aborted) throw new ProjectError('cancelled');
  const nextDoc = restoreDeck(deck.deck);
  const frame = Object.freeze({ nextDoc, rows });
  bindings.set(frame, {
    operation, signal, candidate, parts, staged, checked, deck, owners,
    reference: checked.reference,
    datasets: checked.datasets, unverified: checked.unverified, requires: checked.requires,
    hasEditorEligibility: Object.hasOwn(checked, 'editorEligibility'), editorEligibility: checked.editorEligibility, plan,
    verifiedMaterials: checked.verifiedMaterials, materialEntries: checked.verifiedMaterials?.entries,
    imageEntries: checked.verifiedMaterials?.imageEntries,
    restore: checked.verifiedMaterials?.restore,
    copyMaterial: checked.verifiedMaterials?.copyBytes, nameRecipeMaterial: checked.nameRecipeMaterial,
    tiles: owners.tiles, groups: owners.groups,
    tileOwners: [...owners.tiles.values()], groupOwners: [...owners.groups.values()],
    sourceIds: deck.sourceIds, generators: deck.generators, deckData: deck.deck,
  });
  return frame;
}

/** Check only the detached binding and its input association. Host currency
 * (old root, pending intent, settings, reference display, sourceEpoch) belongs
 * to the future host and its respective owners.
 */
export function isPreparedOwnerInputBound(frame, operation) {
  const binding = bindings.get(frame);
  if (!binding || binding.operation !== operation || binding.signal?.aborted) return false;
  const { candidate, parts, staged, checked, deck, owners } = binding;
  try {
    if (candidate.parts !== parts || candidate.staged !== staged || candidate.checked !== checked ||
        candidate.deck !== deck || checked.owners !== owners || checked.reference !== binding.reference ||
        checked.datasets !== binding.datasets || checked.unverified !== binding.unverified || checked.requires !== binding.requires ||
        Object.hasOwn(checked, 'editorEligibility') !== binding.hasEditorEligibility ||
        checked.editorEligibility !== binding.editorEligibility ||
        checked.verifiedMaterials !== binding.verifiedMaterials || checked.verifiedMaterials?.entries !== binding.materialEntries ||
        checked.verifiedMaterials?.imageEntries !== binding.imageEntries ||
        checked.verifiedMaterials?.restore !== binding.restore ||
        checked.verifiedMaterials?.copyBytes !== binding.copyMaterial || checked.nameRecipeMaterial !== binding.nameRecipeMaterial ||
        checked.projectVersion !== frame.rows.projectVersion || checked.language !== frame.rows.language ||
        owners.tiles !== binding.tiles || owners.groups !== binding.groups ||
        !sameArray([...owners.tiles.values()], binding.tileOwners) ||
        !sameArray([...owners.groups.values()], binding.groupOwners) ||
        deck.sourceIds !== binding.sourceIds || deck.generators !== binding.generators || deck.deck !== binding.deckData) {
      return false;
    }
    const { tileOrder, groupOrder } = checkedOwnerGraph(parts.records.deck, owners);
    const settingsRevision = checkedSettingsRevision(checked.projectVersion, checked.settingsRevision);
    checkJoinedRows(parts.records, checked.projectVersion, settingsRevision, tileOrder, groupOrder, owners);
    checkEditorEligibility(frame.rows, checked);
    if (binding.hasEditorEligibility &&
        (binding.editorEligibility.length > 0 || binding.plan || resourcePlans.get(parts.records)) &&
        (resourcePlans.get(parts.records) !== binding.plan || binding.plan?.editorEligibility !== checked.editorEligibility ||
          binding.plan.owners !== owners || binding.plan.reference !== checked.reference ||
          binding.plan.datasets !== checked.datasets || !sameMap(checked.datasets, binding.plan.datasetEntries) ||
          binding.plan.unverified !== checked.unverified || !sameArray(checked.unverified, binding.plan.unverifiedTiles))) return false;
    checkDeckWrapper(deck, parts.records.deck);
    return true;
  } catch {
    return false;
  }
}

/** Join P13's genuine paired-source custody to the complete ordered physical
 * copy plan. A failed master has an expectation and an attempted-read row,
 * but never an available material entry or copy capability. */
function checkedRestoreMaterial(binding, requirements, listed, expected, materialEntries, images) {
  const restore = binding.restore;
  if (!isRecord(restore) || !Object.isFrozen(restore) ||
      !Array.isArray(restore.sourceReads) || !Object.isFrozen(restore.sourceReads) ||
      !Array.isArray(restore.losslessExpectations) || !Object.isFrozen(restore.losslessExpectations) ||
      !restore.sourceReads.every((row) => isRecord(row) && Object.isFrozen(row)) ||
      !restore.losslessExpectations.every((identity) => isRecord(identity) && Object.isFrozen(identity)) ||
      (requirements.length > 0 && (typeof restore.declarationSha256 !== 'string' ||
        !/^[0-9a-f]{64}$/.test(restore.declarationSha256)))) {
    refuse('requires', 'requires', 'restore-material');
  }
  const masters = new Map(restore.losslessExpectations.map((identity) => [keyOf(identity), identity]));
  const sources = new Map(restore.sourceReads.map((row) => [`${row.kind}:${row.assetId}\0${row.variant}`, row]));
  if (masters.size !== restore.losslessExpectations.length || sources.size !== restore.sourceReads.length) {
    refuse('requires', 'requires', 'restore-material');
  }
  const reads = [];
  const entries = [];
  const losslessExpectations = [];
  const requestedImages = new Set();
  const validIdentity = (identity, kind, id, version, path) => Boolean(isRecord(identity) && Object.isFrozen(identity) &&
    Reflect.ownKeys(identity).length === 5 &&
    typeof identity.sha256 === 'string' && /^[0-9a-f]{64}$/.test(identity.sha256) &&
    sameRecord(identity, { kind, id, version, path, sha256: identity.sha256 }));
  for (const { requirement, copyIds } of requirements) {
    const { kind, id } = requirement;
    const key = keyOf(requirement);
    const version = listed.get(key)?.version;
    const fixed = expected.get(key);
    const paired = sourceVariants(id) === 'paired';
    const master = masters.get(key);
    const owner = { kind, id, copyIds };
    if (!version || (paired ? !validIdentity(master, kind, id, version, `assets/${sourcePath(id, VARIANT_LOSSLESS)}`) : master !== undefined)) {
      refuse('requires', 'requires', 'restore-material', owner);
    }
    if (paired) {
      losslessExpectations.push(master);
      masters.delete(key);
    }
    for (const variant of paired ? [VARIANT_LOSSLESS, VARIANT_STANDARD] : [VARIANT_SHARED]) {
      const sourceKey = `${key}\0${variant}`;
      const row = sources.get(sourceKey);
      const path = fixed?.path ?? `assets/${sourcePath(id, variant)}`;
      if (!isRecord(row) || !Object.isFrozen(row) || Reflect.ownKeys(row).length !== 6 || !sameRecord(row, {
        assetId: id, kind, variant, path, identity: row.identity, reason: row.reason,
      })) refuse('requires', 'requires', 'restore-read', { ...owner, variant });
      const { identity, reason } = row;
      if (reason === null) {
        if (!validIdentity(identity, kind, id, version, path) || (fixed &&
            (identity !== materialEntries.get(key) || !sameRecord(identity, fixed))) ||
            (variant === VARIANT_LOSSLESS && !sameRecord(identity, master))) {
          refuse('requires', 'requires', 'restore-read', { ...owner, variant });
        }
        if (!fixed && variant !== VARIANT_STANDARD) {
          if (images.get(key) !== identity) refuse('requires', 'requires', 'restore-read', { ...owner, variant });
          requestedImages.add(key);
        }
        entries.push(identity);
      } else if (variant !== VARIANT_LOSSLESS || identity !== null || !['missing', 'load', 'invalid', 'timeout'].includes(reason) || images.has(key)) {
        refuse('requires', 'requires', 'restore-read', { ...owner, variant });
      }
      sources.delete(sourceKey);
      reads.push(Object.freeze({ assetId: id, copyIds, variant, path, identity, reason }));
    }
  }
  if (masters.size || sources.size || requestedImages.size !== images.size) {
    refuse('requires', 'requires', 'restore-material');
  }
  return Object.freeze({ declarationSha256: restore.declarationSha256,
    losslessExpectations: Object.freeze(losslessExpectations), reads: Object.freeze(reads), entries: Object.freeze(entries) });
}

/** Bind the actual P13-verified material to the exact resource plan from the
 * final checked callback. Copy-only byte access remains private to this
 * operation, and is invalid after cancellation, stale host input or discard.
 * It establishes retained bytes, not decoded renderer readiness.
 */
export function prepareCheckedMaterialInputs(frame, operation, { isCurrent } = {}) {
  const binding = bindings.get(frame);
  const requireCurrent = () => {
    if (binding?.signal.aborted) throw new ProjectError('cancelled');
    if (!binding || typeof isCurrent !== 'function' || !isPreparedOwnerInputBound(frame, operation) ||
        isCurrent(frame, operation, binding.candidate, binding.signal) !== true) throw new ProjectError('changed');
    if (binding.signal.aborted) throw new ProjectError('cancelled');
  };
  requireCurrent();
  const { parts, checked, owners } = binding;
  const plan = resourcePlans.get(parts.records);
  const occupied = frame.rows.copies.length > 0;
  const requirePlan = () => {
    if (occupied && (!plan || resourcePlans.get(parts.records) !== plan || plan.rows.records !== frame.rows.records ||
        plan.artPlan.data !== frame.rows.records.images ||
        plan.owners !== owners || plan.reference !== checked.reference || plan.datasets !== checked.datasets ||
        !sameMap(checked.datasets, plan.datasetEntries) || plan.unverified !== checked.unverified ||
        plan.hasEditorEligibility !== Object.hasOwn(checked, 'editorEligibility') ||
        plan.editorEligibility !== checked.editorEligibility ||
        !sameArray(checked.unverified, plan.unverifiedTiles) || plan.rows.projectVersion !== frame.rows.projectVersion ||
        plan.rows.language !== frame.rows.language)) {
      refuse('requires', 'requires', 'checked-plan-association');
    }
  };
  requirePlan();
  // App currently accepts checked fronts only. A future released mixed owner
  // must bind these exact editor plans and the controller's final stage custody.
  if (occupied && plan.editorPlans.some(Boolean)) {
    refuse('settings', 'data.byTile', 'editor-consumer-unavailable');
  }
  const fronts = occupied ? plan.fronts : Object.freeze([]);
  const artPlan = occupied ? plan.artPlan : checkedArtPlan(frame.rows);
  let requirements = occupied ? plan.requirements : Object.freeze([]);
  if (!Array.isArray(checked.requires) || checked.requires !== parts.requires ||
      !Object.isFrozen(checked.verifiedMaterials) || !Array.isArray(binding.materialEntries) ||
      !Object.isFrozen(binding.materialEntries) || !Array.isArray(binding.imageEntries) ||
      !Object.isFrozen(binding.imageEntries) || typeof binding.copyMaterial !== 'function') {
    refuse('requires', 'requires', 'verified-material');
  }
  const listed = new Map(checked.requires.map((item) => [keyOf(item), item]));
  // The checked archive retains its original triples. Join verified bytes to their installed revisions.
  for (const requirement of checked.installedBackgroundFrames ?? []) listed.set(keyOf(requirement), requirement);
  for (const requirement of checked.installedAppearances ?? []) listed.set(keyOf(requirement), requirement);
  const expected = new Map();
  const imageNeed = new Map();
  for (const { requirement, copyIds } of requirements) {
    const key = keyOf(requirement);
    const found = listed.get(key);
    if (!found || (requirement.version !== undefined && found.version !== requirement.version)) {
      refuse('requires', 'requires', 'checked-plan-association', { kind: requirement.kind, id: requirement.id, copyIds });
    }
    if (requirement.files) {
      const { kind, id, version, files } = requirement;
      expected.set(key, Object.freeze({ kind, id, version, path: files[0].path, sha256: files[0].sha256 }));
    } else {
      imageNeed.set(key, { requirement: found, copyIds });
    }
  }
  const back = backSource(frame.rows.records.settings.back.mode);
  if (back) {
    const key = `render:${back}`;
    const requirement = listed.get(key);
    const copyIds = frame.rows.copies.map(({ copyId }) => copyId);
    if (!requirement) refuse('requires', 'requires', 'checked-plan-association', { kind: 'render', id: back, copyIds });
    imageNeed.set(key, { requirement, copyIds });
    if (frame.rows.records.quality.assetMode === ASSET_MODE_LOSSLESS) {
      requirements = Object.freeze([...requirements, Object.freeze({ requirement, copyIds: Object.freeze(copyIds) })]);
    }
  }
  const materialEntries = new Map(binding.materialEntries.map((identity) => [keyOf(identity), identity]));
  if (binding.materialEntries.length !== expected.size || materialEntries.size !== expected.size ||
      [...expected].some(([key, identity]) => !Object.isFrozen(materialEntries.get(key)) ||
        !sameRecord(materialEntries.get(key), identity))) {
    refuse('requires', 'requires', 'verified-material');
  }
  const recipe = expected.get('render:name-recipes');
  if (recipe ? (binding.nameRecipeMaterial?.sha256 !== recipe.sha256 ||
      nameRecipeProviderMatches(binding.nameRecipeMaterial) !== true) : binding.nameRecipeMaterial !== null) {
    refuse('requires', 'requires', 'verified-material', { kind: 'render', id: 'name-recipes' });
  }
  const images = new Map(binding.imageEntries.map((identity) => [keyOf(identity), identity]));
  if (images.size !== binding.imageEntries.length || images.size > imageNeed.size) {
    refuse('requires', 'requires', 'verified-image-material');
  }
  const lossless = frame.rows.records.quality.assetMode === ASSET_MODE_LOSSLESS;
  const restore = lossless ? checkedRestoreMaterial(binding, requirements, listed, expected, materialEntries, images) : null;
  if (!lossless) for (const [key, { requirement, copyIds }] of imageNeed) {
    const { kind, id, version } = requirement;
    const variant = variantFor(id, frame.rows.records.quality.assetMode);
    const identity = images.get(key);
    if (!isKnownSource(id) || !identity || !Object.isFrozen(identity) ||
        !sameRecord(identity, { kind, id, version, path: `assets/${sourcePath(id, variant)}`, sha256: identity.sha256 }) ||
        typeof identity.sha256 !== 'string' || !/^[0-9a-f]{64}$/.test(identity.sha256)) {
      refuse('requires', 'requires', 'selected-image-material', { kind, id, variant, copyIds });
    }
    expected.set(key, identity);
  }
  const entries = restore?.entries ?? Object.freeze([...expected.values()]);
  const identities = new Map(entries.map((identity) => [materialKeyOf(identity), identity]));
  if (identities.size !== entries.length) refuse('requires', 'requires', 'material-identity');
  const generations = new Map(requirements.map(({ requirement }) => [requirement.id, sourceGeneration(requirement.id)]));
  if (back && !generations.has(back)) generations.set(back, sourceGeneration(back));
  const requireGeneration = () => {
    requireCurrent();
    requirePlan();
    if (lossless && !hasImageMaterialCustody(binding.verifiedMaterials, operation, binding.signal)) {
      refuse('requires', 'requires', 'restore-material-custody');
    }
    if ([...generations].some(([id, generation]) => sourceGeneration(id) !== generation)) throw new ProjectError('changed');
  };
  // P13 revokes its candidate accessor on return. Take independent owned
  // copies now, while that exact candidate and operation still have custody.
  const retained = new Map();
  let retainedBytes = 0;
  for (const [key, identity] of identities) {
    requireGeneration();
    const bytes = binding.verifiedMaterials.copyBytes(identity);
    if (!(bytes instanceof Uint8Array) || bytes.byteLength === 0) refuse('requires', 'requires', 'verified-material', identity);
    if (lossless) {
      checkLimit('sourceBytes', bytes.byteLength, { member: identity.path });
      retainedBytes += bytes.byteLength;
      checkLimit('fileBytes', retainedBytes);
    }
    retained.set(key, bytes);
  }
  requireGeneration();
  let closed = false;
  const assertCurrent = () => {
    if (closed) throw new ProjectError('changed');
    requireGeneration();
  };
  return Object.freeze({
    fronts, requirements, artPlan, ...(restore ?? {}), entries, nameRecipeMaterial: binding.nameRecipeMaterial,
    assertCurrent,
    copyBytes(identity) {
      assertCurrent();
      const accepted = identity && identities.get(materialKeyOf(identity));
      if (!accepted || !sameRecord(identity, accepted)) refuse('requires', 'requires', 'material-identity');
      return new Uint8Array(retained.get(materialKeyOf(accepted)));
    },
    release() { closed = true; retained.clear(); },
  });
}

export function discardPreparedOwnerInputs(frame, operation) {
  const binding = bindings.get(frame);
  if (!binding || binding.operation !== operation) return false;
  if (resourcePlans.get(binding.parts.records)?.owners === binding.owners) {
    resourcePlans.delete(binding.parts.records);
  }
  return bindings.delete(frame);
}

/** Read one installed file for the quality ledger. Keep transport failures
 * separate from owner changes, verification failures, and resource limits. */
async function readQualityFile(path, signal, assertCurrent, retainedBytes = 0) {
  const root = new URL('../', import.meta.url);
  const url = new URL(path, root);
  if (url.origin !== root.origin || !url.href.startsWith(root.href)) refuse('requires', 'requires', 'material-path');
  assertCurrent();
  if (typeof fetch !== 'function') refuse('requires', 'requires', 'material-reader');
  const controller = new AbortController();
  const abort = () => controller.abort();
  let timedOut = false;
  let reader = null;
  const timer = setTimeout(() => { timedOut = true; abort(); }, ASSET_FETCH_TIMEOUT_MS);
  signal.addEventListener('abort', abort, { once: true });
  try {
    if (signal.aborted) throw new ProjectError('cancelled');
    let response;
    try {
      response = await fetch(url, { cache: 'no-store', credentials: 'same-origin', redirect: 'error', signal: controller.signal });
    } catch {
      assertCurrent();
      return { reason: timedOut ? 'timeout' : 'load' };
    }
    assertCurrent();
    if (timedOut) return { reason: 'timeout' };
    if (response.status === 404 || response.status === 410) return { reason: 'missing' };
    if (!response.ok) return { reason: 'load' };
    const declaredLength = Number(response.headers.get('Content-Length'));
    if (Number.isSafeInteger(declaredLength) && declaredLength > 0) {
      checkLimit('sourceBytes', declaredLength, { member: path });
      checkLimit('fileBytes', retainedBytes + declaredLength, { member: path });
    }
    if (!response.body) return { reason: 'invalid' };
    reader = response.body.getReader();
    const chunks = [];
    let length = 0;
    for (;;) {
      let result;
      try {
        result = await reader.read();
      } catch {
        assertCurrent();
        return { reason: timedOut ? 'timeout' : 'load' };
      }
      assertCurrent();
      if (timedOut) return { reason: 'timeout' };
      if (result.done) break;
      if (!(result.value instanceof Uint8Array)) throw new TypeError('Invalid installed response stream');
      length += result.value.byteLength;
      checkLimit('sourceBytes', length, { member: path });
      checkLimit('fileBytes', retainedBytes + length, { member: path });
      chunks.push(result.value);
    }
    if (!length) return { reason: 'invalid' };
    const bytes = new Uint8Array(length);
    let offset = 0;
    for (const chunk of chunks) {
      bytes.set(chunk, offset);
      offset += chunk.byteLength;
    }
    return { bytes, reason: null };
  } finally {
    clearTimeout(timer);
    signal.removeEventListener('abort', abort);
    controller.abort();
    reader?.releaseLock();
  }
}

/** Authenticate the actual raw declaration once per accepted owner. The
 * optional master authority never replaces or augments its mandatory rows. */
async function readPinnedMaterialDeclaration(signal, assertCurrent) {
  const module = await import('./runtime_history_expectation.js').catch(() => null);
  assertCurrent();
  const expected = module?.referenceExpectation;
  const pin = expected?.declarationSha256;
  if (!Object.isFrozen(expected) || typeof pin !== 'string' || !/^[0-9a-f]{64}$/.test(pin)) {
    refuse('requires', 'requires', 'declaration');
  }
  const observed = await readQualityFile(DECLARATION_PATH, signal, assertCurrent);
  assertCurrent();
  if (observed.reason !== null) refuse('requires', 'requires', 'declaration');
  const digest = await sha256Hex(observed.bytes);
  assertCurrent();
  if (digest !== pin) refuse('requires', 'requires', 'declaration');
  return Object.freeze({ rows: readDeclaration(parseStrictJson(observed.bytes)), digest });
}

function checkedMaterialIdentity(declaration, authority, requirement, copyIds, variant) {
  const { kind, id } = requirement;
  const declared = declaration.rows.get(`${kind}\0${id}`);
  const expected = requirement.files?.[0];
  const paired = sourceVariants(id) === 'paired';
  const base = expected?.path ?? `assets/${sourcePath(id, paired ? VARIANT_STANDARD : VARIANT_SHARED)}`;
  const file = declared?.files[0];
  const owner = { kind, id, variant, copyIds };
  if (!declared || declared.files.length !== 1 || file.path !== base ||
      (!expected && !isKnownSource(id)) || (requirement.files && requirement.files.length !== 1) ||
      (requirement.version !== undefined && declared.version !== requirement.version) ||
      (expected && file.sha256 !== expected.sha256)) {
    refuse('requires', 'requires', 'selected-material', owner);
  }
  if (variant === VARIANT_LOSSLESS) {
    const master = authority?.lookup(declaration.digest, kind, id, declared.version);
    if (!paired || !master || !authority.matches(declaration.digest, master)) {
      refuse('requires', 'requires', 'optional-lossless-authority', owner);
    }
    return master;
  }
  if (variant !== (paired ? VARIANT_STANDARD : VARIANT_SHARED)) refuse('requires', 'requires', 'selected-material', owner);
  return Object.freeze({ kind, id, version: declared.version, path: file.path, sha256: file.sha256 });
}

// Only the private restored-live issuer can authorize absence-based selection.
const RESTORED_LIVE_MATERIAL = Symbol();

// Private raster only: preserve checks at both synchronous boundaries while
// nested glyph guards still observe release and cancellation. Byte readers
// and other custody checks call the underlying full guard directly.
export function scopeLiveMaterialRaster(material, signal, ownerClosed = () => false) {
  let released = false;
  let inRaster = false;
  const requireOpen = () => {
    if (signal.aborted) throw new ProjectError('cancelled');
    if (released || ownerClosed()) throw new ProjectError('changed');
  };
  const assertCurrent = () => {
    requireOpen();
    material.assertCurrent();
  };
  return Object.freeze({ ...material,
    assertCurrent() {
      if (inRaster) requireOpen();
      else assertCurrent();
    },
    withCheckedRaster(paint) {
      if (inRaster) throw new ProjectError('changed');
      assertCurrent();
      inRaster = true;
      try {
        const result = paint();
        if (typeof result?.then === 'function') throw new TypeError('Checked raster must be synchronous');
        assertCurrent();
        return result;
      } finally {
        inRaster = false;
      }
    },
    release() {
      released = true;
      return material.release();
    },
  });
}

/** Retained material for one immutable checked front snapshot. A PDF click
 * owns its accepted inputs independently of later edits. A live composition
 * supplies the additional currentness predicate of its actual grid owner.
 */
export function createCheckedFrontOwner({ jobId, deck, items, tileInputs, watermark, assetMode, backMode,
  artCapture, backOriginal, artFailure, isCurrent = null, enableQualityAssessment = false,
  enableNativeRetention = false, nativeProjectionOnly = false, pdfPicturesOnly = false,
  additionalRetainedBytes = 0, attributeLiveBackErrors = false, restoredMaterial = null }) {
  checkLimit('fileBytes', additionalRetainedBytes);
  validateDeck(deck);
  const tiles = tilesOf(deck);
  const runs = runsOf(deck);
  const byTile = new Map(tileInputs.map((tile) => [tile.tileId, tile]));
  if (!Object.isFrozen(deck) || !Object.isFrozen(items) || tileInputs.length !== tiles.length ||
      byTile.size !== tiles.length || runs.length !== items.length) refuse('deck', 'data.copies', 'owner-association');
  for (const [i, run] of runs.entries()) {
    const item = items[i];
    const tile = byTile.get(run.tileId);
    if (!tile || item.model !== tile.model || !Object.isFrozen(item.model) ||
        item.qty !== run.copyIds.length || !sameArray(item.copyIds, run.copyIds)) {
      refuse('deck', 'data.copies', 'owner-association', { tileId: run.tileId, copyIds: run.copyIds });
    }
  }
  const runOwners = immutablePdfValue(runs.map((run, i) => ({ ...run, index: i,
    editGroupId: byTile.get(run.tileId).editGroupId, model: items[i].model })));
  // C07 retains the complete record. A PDF capture supplies the independent
  // bytes of its effective layers. Live and project callers keep full capture.
  const originals = new Map();
  const originalRows = new Map();
  let pictureOwners = null;
  const refuseOriginal = (attachmentId) => {
    const tile = pictureOwners?.get(attachmentId);
    if (tile) refuse('images', 'data', 'pdf-picture-unavailable',
      { attachmentId, tileId: tile.tileId, editGroupId: tile.editGroupId });
    refuse('images', 'data', 'original-custody', { attachmentId });
  };
  let art = null;
  let originalFailure = artFailure;
  try {
    if (originalFailure) throw originalFailure;
    if (!artCapture || !(artCapture.originals instanceof Map)) refuse('images', 'data', 'source-publication');
    const record = immutableJson(artCapture.record);
    const imagePlan = liveArtPlan(deck, record);
    pictureOwners = pdfPicturesOnly ? pdfPictureOwners(imagePlan) : null;
    const ids = pictureOwners ?? new Set(imagePlan.references.map(({ attachmentId }) => attachmentId));
    if (!Array.isArray(artCapture.rows)) refuse('images', 'data', 'original-custody');
    const rows = new Map(artCapture.rows.map((row) => [row.id, row]));
    if (rows.size !== artCapture.rows.length) refuse('images', 'data', 'original-custody');
    for (const id of ids.keys()) {
      const bytes = artCapture.originals.get(id);
      const row = rows.get(id);
      if (!(bytes instanceof Uint8Array) || !bytes.length || !row ||
          row.byteLength !== bytes.byteLength || !IMAGE_MIMES.includes(row.mime) ||
          ![row.widthPx, row.heightPx].every((value) => Number.isSafeInteger(value) && value > 0)) {
        refuseOriginal(id);
      }
      // The single native route takes its binary members from the same
      // private P07 click capture. It uses this owner for projection only.
      originals.set(id, nativeProjectionOnly ? bytes : new Uint8Array(bytes));
      originalRows.set(id, immutableJson(row));
    }
    if (artCapture.originals.size !== ids.size || rows.size !== ids.size) {
      refuse('images', 'data', 'original-custody');
    }
    let backAttachmentId = null;
    if (backMode === 'custom') {
      if (!backOriginal || !(backOriginal.bytes instanceof Uint8Array) || !backOriginal.bytes.length ||
          typeof backOriginal.id !== 'string' ||
          ![backOriginal.widthPx, backOriginal.heightPx].every((value) => Number.isSafeInteger(value) && value > 0)) {
        refuse('settings', 'data.back', 'original-unavailable');
      }
      backAttachmentId = backOriginal.id;
      const existing = originals.get(backAttachmentId);
      if (existing && (existing.byteLength !== backOriginal.bytes.byteLength ||
          existing.some((byte, i) => byte !== backOriginal.bytes[i]))) {
        refuse('settings', 'data.back', 'original-custody', { attachmentId: backAttachmentId });
      }
      if (!existing) originals.set(backAttachmentId,
        nativeProjectionOnly ? backOriginal.bytes : new Uint8Array(backOriginal.bytes));
    }
    art = immutableJson({ record, plan: imagePlan, backMode, backAttachmentId, originalIds: [...originals.keys()],
      ...(pdfPicturesOnly ? { pdfPicturesOnly: true } : {}) });
  } catch (error) {
    originals.clear();
    originalRows.clear();
    originalFailure = error;
  }

  let plan = null;
  let planFailure = null;
  try {
    if (originalFailure) throw originalFailure;
    const tileSources = new Map();
    const fronts = tiles.map((tile, i) => {
      const input = byTile.get(tile.tileId);
      const owner = { tileId: tile.tileId, editGroupId: tile.editGroupId, copyIds: tile.copyIds };
      if (!input || input.editGroupId !== tile.editGroupId || !sameArray(input.copyIds, tile.copyIds)) {
        refuse('deck', 'data.copies', 'owner-association', owner);
      }
      if (input.failure) refuse('requires', 'requires', input.failure, owner);
      const artTile = art.plan.tiles[i];
      if (artTile?.tileId !== tile.tileId || artTile.editGroupId !== tile.editGroupId) {
        refuse('images', 'data', 'owner-association', owner);
      }
      try {
        const { front, ordinary } = planCheckedOrdinaryFront(input.model, watermark, input.editionPlan,
          ordinaryFacePolicy, artTile.values.frameOpacity, artTile.values.frameRegionOpacity, artTile.values.backgroundFrame);
        tileSources.set(tile.tileId, checkedFrontSources(front, ordinary, owner));
        const projection = immutablePdfValue({ ...owner, model: input.model, editionPlan: input.editionPlan,
          fit: input.fit, source: input.source, front, ordinary });
        if (projection.model !== input.model) refuse('requires', 'requires', 'model-owner', owner);
        return projection;
      } catch (error) {
        if (error instanceof OrdinaryTextUnavailable) {
          const { reason, ...details } = error.detail;
          refuse('requires', 'requires', reason, { ...owner, ...details });
        }
        if (error instanceof CompositionError) refuse('requires', 'requires', error.reason, { ...owner, role: error.field });
        throw error;
      }
    });
    const requirements = [...orderedFrontRequirements(deck.copies, tileSources)];
    const back = backSource(backMode);
    if (back) requirements.push(immutableJson({ requirement: { kind: 'render', id: back },
      copyIds: deck.copies.map(({ copyId }) => copyId) }));
    else if (backMode !== 'none' && backMode !== 'custom') refuse('requires', 'requires', 'back-source');
    plan = Object.freeze({ fronts: Object.freeze(fronts), requirements: Object.freeze(requirements), runs: runOwners, art });
  } catch (error) {
    planFailure = error;
  }

  let active = null;
  let lastAttempt = -1;
  let closed = false;
  let assessingQuality = false;
  let nativeRetention = null;
  // Pin the first successfully read independent declaration for the whole
  // click. Retry can re-read selected files, but cannot change expectations.
  let declaration = null;
  const releaseOriginals = () => {
    originals.clear();
    originalRows.clear();
    declaration = null;
  };
  const requireOwner = () => {
    if (isCurrent !== null && isCurrent() !== true) throw new ProjectError('changed');
  };
  const assertPlan = () => {
    if (closed) throw new ProjectError('changed');
    requireOwner();
    if (planFailure) throw planFailure;
    if (originalFailure) throw originalFailure;
    return plan;
  };
  return Object.freeze({
    snapshotId: deck.snapshotId,
    // The controller can derive its complete requirements before starting an
    // attempt. Both click and attempt use the same sealed plan and refusals.
    projection: assertPlan,
    beginAttempt({ jobId: actualJob, attempt, policy, approved, signal }) {
      if (closed || actualJob !== jobId || !Number.isSafeInteger(attempt) || attempt <= lastAttempt ||
          !signal || signal.aborted || assessingQuality || nativeRetention ||
          (active && !active.signal.aborted)) throw new ProjectError('changed');
      active?.release();
      lastAttempt = attempt;
      const approval = immutablePdfValue(approved);
      let released = false;
      let materialPromise = null;
      let closeMaterial = null;
      let qualityPromise = null;
      let closeQuality = null;
      const assertCurrent = () => {
        if (signal.aborted) throw new ProjectError('cancelled');
        if (closed || released || active !== owner) throw new ProjectError('changed');
        requireOwner();
      };
      const release = () => {
        released = true;
        closeMaterial?.();
        closeQuality?.();
        if (active === owner) active = null;
      };
      const approvedSources = (requirements) => {
        if (!['requested', 'all-standard', 'mixed'].includes(policy) || !Array.isArray(approval) ||
            (policy === 'mixed' ? assetMode !== ASSET_MODE_LOSSLESS || approval.length === 0 : approval.length !== 0)) {
          refuse('requires', 'requires', 'quality-policy');
        }
        const byId = new Map(requirements.map((req) => [req.requirement.id, req]));
        const approvedIds = new Set();
        for (const row of approval) {
          const req = byId.get(row?.assetId);
          if (!req || sourceVariants(row.assetId) !== 'paired' || approvedIds.has(row.assetId) ||
              !Array.isArray(row.copyIds) || row.copyIds.length !== req.copyIds.length ||
              new Set(row.copyIds).size !== row.copyIds.length || !req.copyIds.every((id) => row.copyIds.includes(id))) {
            refuse('requires', 'requires', 'copy-approval', { id: row?.assetId });
          }
          approvedIds.add(row.assetId);
        }
        return approvedIds;
      };
      const generationGuard = (requirements) => {
        const generations = new Map(requirements.map(({ requirement }) => [requirement.id, sourceGeneration(requirement.id)]));
        return () => {
          assertCurrent();
          if ([...generations].some(([id, generation]) => sourceGeneration(id) !== generation)) throw new ProjectError('changed');
        };
      };
      const verifyOriginalHashes = async (assertGeneration) => {
        for (const [id, bytes] of originals) {
          const digest = await attachmentIdOf(bytes);
          assertGeneration();
          if (digest !== id) refuseOriginal(id);
        }
      };
      const verifiedArtOf = async (assertGeneration) => {
        let rows = [...originalRows.values()];
        if (art.backAttachmentId !== null) {
          const id = art.backAttachmentId;
          let row = originalRows.get(id);
          if (!row) {
            if (attributeLiveBackErrors !== true) {
              row = await describe(originals.get(id));
            } else {
              try {
                row = await describe(originals.get(id));
              } catch (error) {
                // A late decode failure must not outlive its admitted owner.
                assertGeneration();
                if (error instanceof ProjectError) {
                  const failure = new ProjectError(error.code, { ...error.details, slot: 'settings',
                    path: 'data.back.attachmentId', role: 'back', attachmentId: id });
                  Object.defineProperty(failure, 'cause', { value: error });
                  throw failure;
                }
                throw error;
              }
            }
          }
          assertGeneration();
          if (row.id !== id || row.widthPx !== backOriginal.widthPx || row.heightPx !== backOriginal.heightPx ||
              row.byteLength !== originals.get(id).byteLength) {
            refuse('settings', 'data.back', 'original-custody', { attachmentId: id });
          }
          if (!originalRows.has(id)) rows = [...rows, row];
        }
        return immutableJson({ ...art, rows });
      };
      const qualifiedDeclaration = async (readSignal, assertGeneration, needsMaster) => {
        if (!declaration) {
          const observed = await readPinnedMaterialDeclaration(readSignal, assertGeneration);
          assertGeneration();
          declaration = observed;
        }
        const authority = needsMaster ? await loadCheckedLosslessAuthority() : null;
        assertGeneration();
        // The per-source plan attributes unavailable authority to its exact
        // copy owner before any variant read takes place.
        return authority?.declarationSha256 === declaration.digest ? authority : null;
      };
      const prepareMaterial = async () => {
        assertCurrent();
        const projection = assertPlan();
        const { fronts, requirements } = projection;
        const approvedIds = approvedSources(requirements);
        const assertGeneration = generationGuard(requirements);
        const controller = new AbortController();
        const retained = new Map();
        const pathReads = new Map();
        let materialClosed = false;
        let nativeRetained = false;
        const assertMaterial = () => {
          assertGeneration();
          if (materialClosed) throw new ProjectError('changed');
        };
        closeMaterial = () => {
          materialClosed = true;
          signal.removeEventListener('abort', closeMaterial);
          controller.abort();
          if (nativeRetention?.checkedInput !== owner) retained.clear();
          pathReads.clear();
        };
        signal.addEventListener('abort', closeMaterial, { once: true });
        try {
          let retainedBytes = additionalRetainedBytes;
          for (const [id, bytes] of originals) {
            checkLimit('sourceBytes', bytes.byteLength, { member: id });
            retainedBytes += bytes.byteLength;
            checkLimit('fileBytes', retainedBytes);
          }
          await verifyOriginalHashes(assertMaterial);
          const variants = requirements.map(({ requirement: { id } }) =>
            variantFor(id, policy === 'all-standard' || approvedIds.has(id) ? ASSET_MODE_STANDARD : assetMode));
          const authority = await qualifiedDeclaration(controller.signal, assertMaterial, variants.includes(VARIANT_LOSSLESS));
          const entries = requirements.map(({ requirement, copyIds }, i) =>
            checkedMaterialIdentity(declaration, authority, requirement, copyIds, variants[i]));
          const missingMasters = restoredMaterial === RESTORED_LIVE_MATERIAL ? [] : null;
          const retain = async (identity, copyIds, allowAbsent = false) => {
            assertMaterial();
            let read = pathReads.get(identity.path);
            if (!read) {
              const observed = await readQualityFile(identity.path, controller.signal, assertMaterial, retainedBytes);
              assertMaterial();
              if (allowAbsent && observed.reason === 'missing') return false;
              if (observed.reason !== null) {
                throw new ProjectError('requires', { reason: 'unreadable', why: observed.reason, ...identity, copyIds });
              }
              const digest = await sha256Hex(observed.bytes);
              assertMaterial();
              retainedBytes += observed.bytes.byteLength;
              read = { bytes: observed.bytes, digest };
              pathReads.set(identity.path, read);
            }
            if (read.digest !== identity.sha256) {
              throw new ProjectError('requires', { reason: 'hash', ...identity, copyIds });
            }
            retained.set(identity, read.bytes);
            return true;
          };
          for (const [i, row] of requirements.entries()) {
            const { requirement, copyIds } = row;
            const allowAbsent = missingMasters !== null && variants[i] === VARIANT_LOSSLESS;
            if (await retain(entries[i], copyIds, allowAbsent)) continue;
            // The same pinned declaration authenticates the standard bytes. Only
            // an observed absent master takes this path; a bad master still refuses.
            const standard = checkedMaterialIdentity(declaration, authority, requirement, copyIds, VARIANT_STANDARD);
            await retain(standard, copyIds);
            assertMaterial();
            entries[i] = standard;
            missingMasters.push(row);
          }
          Object.freeze(entries);
          pathReads.clear();
          const recipe = entries.find((entry) => entry.kind === 'render' && entry.id === 'name-recipes');
          const nameRecipeMaterial = recipe ? Object.freeze({
            data: immutableJson(parseStrictJson(retained.get(recipe))), sha256: recipe.sha256,
          }) : null;
          if (recipe && !nameRecipeProviderMatches(nameRecipeMaterial)) refuse('requires', 'requires', 'name-recipes', { id: recipe.id });
          const verifiedArt = await verifiedArtOf(assertMaterial);
          assertMaterial();
          const material = Object.freeze({
            jobId, attempt, policy, snapshotId: deck.snapshotId, fronts, runs: runOwners, requirements,
            entries, art: verifiedArt, nameRecipeMaterial, declarationSha256: declaration.digest, assertCurrent: assertMaterial,
            ...(missingMasters ? { missingMasters: Object.freeze(missingMasters) } : {}),
            copyBytes(identity) {
              assertMaterial();
              const accepted = entries.find((entry) => sameRecord(identity, entry));
              if (!accepted) refuse('requires', 'requires', 'material-identity');
              return new Uint8Array(retained.get(accepted));
            },
            copyOriginal(id) {
              assertMaterial();
              if (!originals.has(id)) refuse('images', 'data', 'original-custody', { attachmentId: id });
              return new Uint8Array(originals.get(id));
            },
            // The native transport can retain this exact accepted material
            // once, before reserving server work. Abort/release still ends
            // currentness immediately; the transport owns byte custody until
            // its reservation/operation is conclusively retired.
            ...(enableNativeRetention === true ? {
              retainForNativeTransport(checkedInput) {
                assertMaterial();
                if (checkedInput !== owner || !(signal instanceof AbortSignal) || nativeRetained || nativeRetention ||
                    policy !== 'requested' || approval.length !== 0) {
                  throw new ProjectError('changed');
                }
                const retention = Object.freeze({
                  checkedInput: owner, material, projection, signal,
                  release() {
                    if (nativeRetention !== retention) return;
                    nativeRetention = null;
                    if (materialClosed) retained.clear();
                    if (closed) releaseOriginals();
                  },
                });
                nativeRetained = true;
                nativeRetention = retention;
                return retention;
              },
            } : {}),
            release: closeMaterial,
          });
          return material;
        } catch (error) {
          closeMaterial();
          throw error;
        }
      };
      const prepareAssessment = async (onReadFailure) => {
        assertCurrent();
        const { fronts, requirements } = assertPlan();
        const approvedIds = approvedSources(requirements);
        if (![ASSET_MODE_STANDARD, ASSET_MODE_LOSSLESS].includes(assetMode) ||
            approval.some((row) => !isRecord(row) || Object.keys(row).length !== 2 ||
              !Object.hasOwn(row, 'assetId') || !Object.hasOwn(row, 'copyIds')) ||
            (policy === 'mixed' && approvedIds.size >= requirements.filter(({ requirement }) => sourceVariants(requirement.id) === 'paired').length)) {
          refuse('requires', 'requires', 'quality-policy');
        }
        const assertGeneration = generationGuard(requirements);
        const controller = new AbortController();
        const retained = new Map();
        const pathReads = new Map();
        let materialClosed = false;
        const assertMaterial = () => {
          assertGeneration();
          if (materialClosed) throw new ProjectError('changed');
        };
        // Install the disposer before any asynchronous work. A released or
        // cancelled preparation must never repopulate these retained maps.
        closeQuality = () => {
          materialClosed = true;
          signal.removeEventListener('abort', closeQuality);
          controller.abort();
          retained.clear();
          pathReads.clear();
        };
        signal.addEventListener('abort', closeQuality, { once: true });
        try {
          let retainedBytes = additionalRetainedBytes;
          for (const [id, bytes] of originals) {
            checkLimit('sourceBytes', bytes.byteLength, { member: id });
            retainedBytes += bytes.byteLength;
            checkLimit('fileBytes', retainedBytes);
          }
          await verifyOriginalHashes(assertMaterial);
          const verifiedArt = await verifiedArtOf(assertMaterial);
          assertMaterial();
          const needsMaster = assetMode === ASSET_MODE_LOSSLESS &&
            requirements.some(({ requirement }) => sourceVariants(requirement.id) === 'paired');
          const authority = await qualifiedDeclaration(controller.signal, assertMaterial, needsMaster);
          // Qualify every identity before attempting any variant. Missing
          // authority is a whole-attempt refusal, never a claimed file failure.
          const readsPlan = requirements.flatMap(({ requirement, copyIds }) => {
            const variants = sourceVariants(requirement.id) === 'paired' ?
              assetMode === ASSET_MODE_LOSSLESS ? [VARIANT_LOSSLESS, VARIANT_STANDARD] : [VARIANT_STANDARD] : [VARIANT_SHARED];
            return variants.map((variant) => ({ copyIds, variant,
              expected: checkedMaterialIdentity(declaration, authority, requirement, copyIds, variant) }));
          });
          const losslessExpectations = Object.freeze(readsPlan.filter(({ variant }) => variant === VARIANT_LOSSLESS)
            .map(({ expected }) => expected));
          const reads = [];
          const entries = [];
          for (const { copyIds, variant, expected } of readsPlan) {
            assertMaterial();
            const { id, path } = expected;
            let read = pathReads.get(path);
            if (!read) {
              const result = await readQualityFile(path, controller.signal, assertMaterial, retainedBytes);
              assertMaterial();
              if (result.reason === null) {
                const digest = await sha256Hex(result.bytes);
                assertMaterial();
                retainedBytes += result.bytes.byteLength;
                read = { ...result, digest };
              } else read = result;
              pathReads.set(path, read);
            }
            const reason = read.reason ?? (read.digest === expected.sha256 ? null : 'invalid');
            const identity = reason === null ? expected : null;
            if (identity) {
              entries.push(identity);
              retained.set(identity, read.bytes);
            }
            const row = Object.freeze({ assetId: id, copyIds, variant, path, identity, reason });
            reads.push(row);
            // Only an actual attempted failure may start the disclosure clock.
            // The authenticated expectation stays separate from retained bytes.
            assertMaterial();
            if (reason !== null) onReadFailure?.(row, variant === VARIANT_LOSSLESS ?
              Object.freeze({ declarationSha256: declaration.digest, identity: expected }) : undefined);
            assertMaterial();
          }
          pathReads.clear();
          const lease = Object.freeze({ jobId, attempt, policy, snapshotId: deck.snapshotId,
            fronts, runs: runOwners, requirements, reads: Object.freeze(reads), entries: Object.freeze(entries),
            art: verifiedArt, declarationSha256: declaration.digest, losslessExpectations, assertCurrent: assertMaterial,
            copyBytes(identity) {
              assertMaterial();
              if (!retained.has(identity)) refuse('requires', 'requires', 'material-identity');
              return new Uint8Array(retained.get(identity));
            },
            copyOriginal(id) {
              assertMaterial();
              if (!originals.has(id)) refuse('images', 'data', 'original-custody', { attachmentId: id });
              return new Uint8Array(originals.get(id));
            },
            release: closeQuality,
          });
          assertMaterial();
          return lease;
        } catch (error) {
          closeQuality();
          throw error;
        }
      };
      const qualityMaterial = (onReadFailure) => {
        assertCurrent();
        if (onReadFailure !== undefined && typeof onReadFailure !== 'function') throw new TypeError('Invalid read failure callback');
        if (!qualityPromise) {
          assessingQuality = true;
          qualityPromise = prepareAssessment(onReadFailure).finally(() => { assessingQuality = false; });
        }
        return qualityPromise;
      };
      const selectQualityMaterial = async () => {
        const assessed = await qualityMaterial();
        assessed.assertCurrent();
        const { requirements } = assessed;
        const approvedIds = approvedSources(requirements);
        const entries = Object.freeze(requirements.map(({ requirement, copyIds }) => {
          const { kind, id } = requirement;
          const variant = variantFor(id, policy === 'all-standard' || approvedIds.has(id) ? ASSET_MODE_STANDARD : assetMode);
          const row = assessed.reads.find((entry) => entry.assetId === id && entry.variant === variant);
          if (!row?.identity) refuse('requires', 'requires', 'selected-material', { kind, id, variant, copyIds });
          return row.identity;
        }));
        const recipe = entries.find((entry) => entry.kind === 'render' && entry.id === 'name-recipes');
        const nameRecipeMaterial = recipe ? Object.freeze({
          data: immutableJson(parseStrictJson(assessed.copyBytes(recipe))), sha256: recipe.sha256,
        }) : null;
        if (recipe && !nameRecipeProviderMatches(nameRecipeMaterial)) refuse('requires', 'requires', 'name-recipes', { id: recipe.id });
        assessed.assertCurrent();
        return Object.freeze({ jobId, attempt, policy, snapshotId: deck.snapshotId,
          fronts: assessed.fronts, runs: assessed.runs, requirements, entries, art: assessed.art,
          nameRecipeMaterial, declarationSha256: assessed.declarationSha256, assertCurrent: assessed.assertCurrent,
          copyBytes(identity) {
            assessed.assertCurrent();
            if (!entries.includes(identity)) refuse('requires', 'requires', 'material-identity');
            return assessed.copyBytes(identity);
          },
          copyOriginal: assessed.copyOriginal, release: assessed.release,
        });
      };
      const owner = Object.freeze({
        jobId, attempt, signal, policy, approved: approval, snapshotId: deck.snapshotId,
        instance: deck.instance, revision: deck.revision, runs: runOwners,
        assertCurrent,
        projection() { assertCurrent(); return assertPlan(); },
        // The restored live issuer retains selected bytes without exposing this assessment.
        ...(enableQualityAssessment === true ? { prepareQualityMaterial({ onReadFailure } = {}) {
          return qualityMaterial(onReadFailure);
        } } : {}),
        prepareMaterial() {
          assertCurrent();
          if (nativeProjectionOnly) throw new TypeError('Native PDF owns source validation');
          materialPromise ??= enableQualityAssessment === true ? selectQualityMaterial() : prepareMaterial();
          return materialPromise;
        },
        release,
      });
      active = owner;
      return owner;
    },
    release() {
      closed = true;
      active?.release();
      if (!nativeRetention) releaseOriginals();
    },
  });
}

// Preserve the accepted-click entry point and its independent snapshot lifetime.
export const createPdfClickOwner = createCheckedFrontOwner;

// PRIVATE INERT PROPOSAL: no App issuer is installed initially. Only the
// trusted shipped App startup may install its fixed issuer in a separately
// reviewed integration. The verifier has no positive entry before preparation.
let liveCheckedAttemptPreparer = null;

export function createLiveCheckedAttemptPreparer(issuer) {
  if (liveCheckedAttemptPreparer !== null || !issuer || typeof issuer !== 'object' ||
      !Object.isFrozen(issuer) || typeof issuer.consume !== 'function' ||
      typeof issuer.assertCurrent !== 'function') return null;
  const prepare = Object.freeze((admission) => prepareLiveCheckedAttempt(admission, issuer));
  liveCheckedAttemptPreparer = prepare;
  return prepare;
}
// Deny-only identities survive retirement of positive live bindings.
const guardedPreparedImageMaterials = new WeakSet();

export function isGuardedPreparedImageMaterial(material) {
  return guardedPreparedImageMaterials.has(material);
}

const liveCheckedAdmissions = new WeakSet();
const liveCheckedSelections = new WeakMap();
const liveCheckedRoles = new WeakMap();

function liveCheckedFail(reason, owner = {}) {
  refuse('images', 'data.byTile', reason, owner);
}

function liveCheckedSameBytes(a, b) {
  return a instanceof Uint8Array && b instanceof Uint8Array &&
    a.byteLength === b.byteLength && !a.some((byte, i) => byte !== b[i]);
}

function liveCheckedEqual(a, b) {
  if (Object.is(a, b)) return true;
  if (!a || !b || typeof a !== 'object' || typeof b !== 'object') return false;
  if (Array.isArray(a) || Array.isArray(b)) {
    return Array.isArray(a) && Array.isArray(b) && a.length === b.length &&
      Object.keys(a).length === a.length && Object.keys(b).length === b.length &&
      a.every((value, i) => Object.hasOwn(a, i) && Object.hasOwn(b, i) && liveCheckedEqual(value, b[i]));
  }
  if (!isRecord(a) || !isRecord(b)) return false;
  const keys = Object.keys(a);
  return keys.length === Object.keys(b).length &&
    keys.every((key) => Object.hasOwn(b, key) && liveCheckedEqual(a[key], b[key]));
}

function liveCheckedDescriptor(row) {
  const fields = ['id', 'mime', 'byteLength', 'widthPx', 'heightPx'];
  return isRecord(row) && Object.isFrozen(row) && Reflect.ownKeys(row).length === fields.length &&
    fields.every((field) => Object.hasOwn(row, field)) &&
    typeof row.id === 'string' && /^sha256:[0-9a-f]{64}$/.test(row.id) &&
    IMAGE_MIMES.includes(row.mime) &&
    [row.byteLength, row.widthPx, row.heightPx].every((n) => Number.isSafeInteger(n) && n > 0);
}

function liveCheckedTileEqual(a, b) {
  const fields = ['tileId', 'editGroupId', 'kind', 'canonicalId', 'artworkId', 'sourceId', 'artLinkId'];
  return !!a && !!b && fields.every((key) => a[key] === b[key]) &&
    sameArray(a.copyIds, b.copyIds);
}

// The App-owned issuer must provide these exact current identities in its
// frozen snapshot: attempt, signal, publication, publicationOperation, doc,
// sourceRevision, revision, deck, items, tileInputs, owners, records,
// artCapture, backMode, backOriginal, savedBackOriginal, assetMode, watermark, ready,
// reference, checkedReference, historyExpectations and jobId. Its assertCurrent checks
// the real App closure, target/canvas, source and history generations and
// each original/converted source owner. Project data cannot mint this snapshot.
function equalReferenceValue(a, b) {
  if (Object.is(a, b)) return true;
  if (!a || !b || typeof a !== 'object' || typeof b !== 'object' ||
      Array.isArray(a) !== Array.isArray(b) || !Object.isFrozen(a) || !Object.isFrozen(b)) return false;
  const ak = Object.keys(a), bk = Object.keys(b);
  return ak.length === bk.length && ak.every((key) => Object.hasOwn(b, key) && equalReferenceValue(a[key], b[key]));
}

function checkedConvertedReference(checked, ready) {
  const reference = ready?.view;
  const descriptor = reference?.descriptor;
  const resources = reference?.resources;
  if (getReferenceState() !== ready || ready?.state !== 'ready' || !checked || !reference ||
      !equalReferenceValue(reference.descriptor, checked.descriptor) ||
      !equalReferenceValue(reference.resources, checked.resources) ||
      descriptor?.contract !== 'C02' || descriptor.version !== 1 || descriptor.datasetId !== DATASET_ID ||
      descriptor.datasetVersion !== CATALOG_SOURCE.referenceVersion || descriptor.sha256 !== CATALOG_SOURCE.indexSha256 ||
      resources?.manifest?.path !== 'manifest.json' || resources.manifest.sha256 !== CATALOG_SOURCE.manifestSha256 ||
      resources?.index?.path !== 'index.json' || resources.index.sha256 !== CATALOG_SOURCE.indexSha256 ||
      !Number.isSafeInteger(resources.manifest.bytes) || resources.manifest.bytes <= 0 ||
      !Number.isSafeInteger(resources.index.bytes) || resources.index.bytes <= 0) {
    refuse('requires', 'requires', 'restore-catalog-reference');
  }
  return reference;
}

async function prepareLiveCheckedAttempt(admission, issuer) {
  if (!issuer) liveCheckedFail('live-checked-issuer-unavailable');
  if (!admission || (typeof admission !== 'object' && typeof admission !== 'function') ||
      liveCheckedAdmissions.has(admission)) throw new ProjectError('changed');
  liveCheckedAdmissions.add(admission);
  const app = issuer.consume(admission);
  if (!app || !Object.isFrozen(app)) throw new ProjectError('changed');
  const { attempt, signal, publication, publicationOperation, doc, sourceRevision, revision,
    deck, items, tileInputs, owners, records, artCapture, backMode, backOriginal, savedBackOriginal,
    assetMode, watermark, ready, checkedReference, historyExpectations, jobId } = app;
  const assertApp = () => {
    if (signal?.aborted) throw new ProjectError('cancelled');
    if (!attempt || !signal || typeof signal.aborted !== 'boolean' ||
        attempt.controller?.signal !== signal || !publication ||
        publication.operation !== publicationOperation || publication.frame?.doc !== doc ||
        publication.frame?.sourceRevision !== sourceRevision || !historyExpectations ||
        issuer.assertCurrent(admission, app) !== true) throw new ProjectError('changed');
    if (signal.aborted) throw new ProjectError('cancelled');
    if (checkedConvertedReference(checkedReference, ready) !== app.reference) throw new ProjectError('changed');
  };
  assertApp();
  const reference = checkedConvertedReference(checkedReference, ready);
  if (getReferenceState() !== ready || reference !== ready.view ||
      !deck || !Object.isFrozen(deck) || deck.instance !== doc.instance ||
      deck.revision !== doc.revision || !Array.isArray(owners) ||
      !Array.isArray(tileInputs) || !Array.isArray(items) || !Object.isFrozen(items) ||
      !records || !artCapture || !(artCapture.originals instanceof Map) ||
      !Array.isArray(artCapture.rows) || !Object.isFrozen(artCapture.rows) ||
      !['standard', 'lossless'].includes(assetMode) || jobId !== `live-${deck.snapshotId}`) {
    throw new ProjectError('changed');
  }
  const tiles = tilesOf(doc);
  const deckTiles = tilesOf(deck);
  if (tiles.length !== owners.length || tiles.length !== tileInputs.length ||
      tiles.length !== deckTiles.length || !sameArray(doc.copies.map(({ copyId }) => copyId),
        deck.copies.map(({ copyId }) => copyId)) ||
      tiles.some((tile, i) => !liveCheckedTileEqual(tile, deckTiles[i]) ||
        !liveCheckedTileEqual(tile, owners[i]?.tile) ||
        tileInputs[i]?.tileId !== tile.tileId || tileInputs[i]?.editGroupId !== tile.editGroupId ||
        !sameArray(tileInputs[i]?.copyIds, tile.copyIds) || !owners[i]?.canvas ||
        owners[i].sourceReady !== true || owners[i].targetReady !== true ||
        owners[i].model !== owners[i].item?.model || owners[i].canvas !== owners[i].item?.canvas)) {
    liveCheckedFail('live-checked-owner');
  }
  // The saved file is independent of whether a back is printed. Both inputs
  // must explicitly state absence; a custom print uses the same submitted view.
  if (!Object.hasOwn(app, 'savedBackOriginal') || !Object.hasOwn(app, 'backOriginal') ||
      (savedBackOriginal !== null && (!isRecord(savedBackOriginal) || !Object.isFrozen(savedBackOriginal) ||
        Reflect.ownKeys(savedBackOriginal).length !== 2 || !Object.hasOwn(savedBackOriginal, 'attachment') ||
        !Object.hasOwn(savedBackOriginal, 'bytes') || !liveCheckedDescriptor(savedBackOriginal.attachment) ||
        !(savedBackOriginal.bytes instanceof Uint8Array) ||
        savedBackOriginal.bytes.byteLength !== savedBackOriginal.attachment.byteLength))) {
    refuse('settings', 'data.back.attachmentId', 'original-custody', { role: 'back' });
  }
  const savedId = savedBackOriginal?.attachment.id ?? null;
  if (backMode === 'custom') {
    if (!savedBackOriginal || !isRecord(backOriginal) || !Object.isFrozen(backOriginal) ||
        Reflect.ownKeys(backOriginal).length !== 4 ||
        !['id', 'bytes', 'widthPx', 'heightPx'].every((key) => Object.hasOwn(backOriginal, key)) ||
        backOriginal.id !== savedId || backOriginal.bytes !== savedBackOriginal.bytes ||
        backOriginal.widthPx !== savedBackOriginal.attachment.widthPx ||
        backOriginal.heightPx !== savedBackOriginal.attachment.heightPx) {
      refuse('settings', 'data.back.attachmentId', 'original-custody', { role: 'back', attachmentId: savedId });
    }
  } else if (backOriginal !== null) {
    refuse('settings', 'data.back.attachmentId', 'original-custody', { role: 'back', attachmentId: savedId });
  }
  const record = immutableJson(artCapture.record);
  if (records.settings?.back?.attachmentId !== savedId) {
    refuse('settings', 'data.back.attachmentId', 'original-custody', { role: 'back', attachmentId: savedId });
  }
  if (!liveCheckedEqual(record, immutableJson(records.images)) ||
      records.quality?.assetMode !== assetMode || records.settings?.back?.mode !== backMode ||
      !liveCheckedEqual(immutableJson(records.settings.watermark), immutableJson(watermark))) {
    liveCheckedFail('live-checked-record');
  }
  const plan = liveArtPlan(deck, record);
  const rows = artCapture.rows;
  const originals = new Map();
  let total = 0;
  for (const row of rows) {
    assertApp();
    if (!liveCheckedDescriptor(row) || originals.has(row.id)) liveCheckedFail('live-checked-row');
    const input = artCapture.originals.get(row.id);
    if (!(input instanceof Uint8Array) || input.byteLength !== row.byteLength) liveCheckedFail('live-checked-bytes');
    checkLimit('sourceBytes', input.byteLength, { member: row.id });
    total += input.byteLength;
    checkLimit('fileBytes', total);
    const bytes = new Uint8Array(input);
    if (await attachmentIdOf(bytes) !== row.id) liveCheckedFail('live-checked-digest');
    assertApp();
    originals.set(row.id, bytes);
  }
  if (originals.size !== artCapture.originals.size) liveCheckedFail('live-checked-rows');
  const converted = artCapture.convertedCatalogSources;
  const marked = record.byTile.filter(({ base }) => base?.provenance === CONVERTED_CATALOG_PROVENANCE);
  if (!marked.length || !converted || converted.instance !== doc.instance ||
      converted.revision !== revision || !Array.isArray(converted.rows) ||
      !Object.isFrozen(converted.rows) || converted.rows.length !== marked.length) {
    liveCheckedFail('live-converted-coverage');
  }
  let markedIndex = 0;
  let restoredConverted = true;
  for (const [i, tile] of tiles.entries()) {
    const row = record.byTile[i];
    const base = row?.base;
    const owner = owners[i];
    if (row?.tileId !== tile.tileId) liveCheckedFail('live-checked-owner', { tileId: tile.tileId });
    if (owner.converted && base?.provenance !== CONVERTED_CATALOG_PROVENANCE) {
      liveCheckedFail('live-converted-marker', { tileId: tile.tileId });
    }
    if (base?.provenance === CONVERTED_CATALOG_PROVENANCE) {
      const proof = converted.rows[markedIndex++];
      const attached = rows.filter((entry) => entry.id === base.attachmentId);
      const primary = reference.resolve(tile.canonicalId);
      const selected = reference.resolve(tile.artworkId);
      if (tile.kind !== 'catalog' || base.artworkId !== tile.artworkId ||
          !owner.converted || typeof owner.converted.isCurrent !== 'function' ||
          owner.converted.isCurrent() !== true ||
          typeof owner.converted.matchesBytes !== 'function' ||
          !owner.converted.matchesBytes(originals.get(base.attachmentId)) ||
          !sameArray(owner.converted.copyIds, tile.copyIds) ||
          primary?.match !== 'primary' || primary.canonicalId !== tile.canonicalId ||
          !['primary', 'alias'].includes(selected?.match) || selected.canonicalId !== tile.canonicalId ||
          selected.artworkId !== tile.artworkId || reference.tokenStatus(tile.canonicalId) !== 'nonToken' ||
          !proof || !Object.isFrozen(proof) || Reflect.ownKeys(proof).length !== 7 ||
          !Object.isFrozen(proof.copyIds) || proof.tileId !== tile.tileId ||
          proof.editGroupId !== tile.editGroupId || !sameArray(proof.copyIds, tile.copyIds) ||
          proof.canonicalId !== tile.canonicalId || proof.artworkId !== tile.artworkId ||
          proof.provenance !== CONVERTED_CATALOG_PROVENANCE || attached.length !== 1 ||
          !sameRecord(proof.attachment, attached[0]) ||
          !sameRecord(owner.converted.attachment, attached[0]) || attached[0].mime !== 'image/jpeg') {
        liveCheckedFail('live-converted-owner', { tileId: tile.tileId, editGroupId: tile.editGroupId });
      }
      const offline = owner.offline;
      restoredConverted &&= offline?.convertedRow === owner.converted.attachment &&
        offline.ready === ready && typeof offline.matchesConverted === 'function' &&
        offline.matchesConverted(originals.get(base.attachmentId));
    } else if (base && Object.hasOwn(base, 'provenance')) {
      liveCheckedFail('live-converted-marker', { tileId: tile.tileId });
    } else if (tile.kind === 'catalog' || tile.kind === 'catalogToken') {
      // The App issuer rechecks genuine custody. A mixed cold reopen also
      // needs the exact unmarked per-tile archive bytes, after checked transfer.
      const group = record.byEdit.find(({ editGroupId }) => editGroupId === tile.editGroupId);
      const upload = base === null && group?.foreground?.origin === 'upload' && group.foreground.attachmentId;
      if (upload) {
        if (tile.canonicalId === null || (!owner.offline?.uploadOnly && owner.live?.original !== null) ||
            !rows.some(({ id }) => id === upload) || !originals.has(upload)) {
          liveCheckedFail('live-upload-owner', { tileId: tile.tileId });
        }
      } else if (owner.offline) {
        const receipt = owner.offline;
        const attached = rows.find(({ id }) => id === base?.attachmentId);
        if (!receipt.originalRow || receipt.convertedRow || receipt.ready !== ready ||
            receipt.artworkId !== tile.artworkId || !attached || !sameRecord(receipt.originalRow, attached) ||
            typeof receipt.copyBytes !== 'function' ||
            !liveCheckedSameBytes(receipt.copyBytes(), originals.get(attached.id))) {
          liveCheckedFail('live-genuine-owner', { tileId: tile.tileId });
        }
        assertApp();
      } else if (!owner.live && !owner.unresolved) {
        liveCheckedFail('live-genuine-owner', { tileId: tile.tileId });
      }
      if (owner.live || (owner.offline && !owner.offline.stageOriginal)) {
        const primary = reference.resolve(tile.canonicalId);
        const selected = reference.resolve(tile.artworkId);
        if (primary?.match !== 'primary' || primary.canonicalId !== tile.canonicalId ||
            !['primary', 'alias'].includes(selected?.match) ||
            selected.canonicalId !== tile.canonicalId || selected.artworkId !== tile.artworkId ||
            reference.tokenStatus(tile.canonicalId) !== (tile.kind === 'catalogToken' ? 'token' : 'nonToken')) {
          liveCheckedFail('live-genuine-reference', { tileId: tile.tileId });
        }
      }
    }
  }
  // Own a separate saved-back copy even for stock/none. Never clear the
  // App-submitted buffer, including when validation or later acquisition fails.
  let savedBytes = null;
  let savedDisposed = false;
  let hostBackOriginal = null;
  let hostBackDisposed = false;
  let handleIssued = false;
  const disposeSaved = () => {
    if (!savedDisposed && savedBytes) { savedBytes.fill(0); savedDisposed = true; }
  };
  const disposeHostBack = () => {
    if (!hostBackDisposed && hostBackOriginal?.bytes) {
      hostBackOriginal.bytes.fill(0);
      hostBackDisposed = true;
    }
  };
  try {
  let savedProof = null;
  if (savedBackOriginal !== null) {
    const expected = savedBackOriginal.attachment;
    try {
      checkLimit('sourceBytes', expected.byteLength, { member: savedId });
      if (!originals.has(savedId)) checkLimit('fileBytes', total + expected.byteLength, { member: savedId });
      const shared = originals.get(savedId);
      const sharedRows = rows.filter((row) => row.id === savedId);
      if ((shared && (sharedRows.length !== 1 || !sameRecord(sharedRows[0], expected) ||
          !liveCheckedSameBytes(shared, savedBackOriginal.bytes))) || (!shared && sharedRows.length !== 0)) {
        refuse('settings', 'data.back.attachmentId', 'original-custody', { role: 'back', attachmentId: savedId });
      }
      savedBytes = new Uint8Array(savedBackOriginal.bytes);
      const checked = await describe(savedBytes);
      assertApp();
      if (!sameRecord(checked, expected) || !liveCheckedSameBytes(savedBytes, savedBackOriginal.bytes)) {
        refuse('settings', 'data.back.attachmentId', 'original-custody', { role: 'back', attachmentId: savedId });
      }
      savedProof = Object.freeze({ attachment: Object.freeze(checked), bytes: savedBytes });
    } catch (error) {
      // A changed or cancelled owner wins over any late decode failure.
      assertApp();
      if (error instanceof ProjectError) {
        const failure = new ProjectError(error.code, { ...error.details, slot: 'settings',
          path: 'data.back.attachmentId', role: 'back', attachmentId: savedId });
        Object.defineProperty(failure, 'cause', { value: error });
        throw failure;
      }
      throw error;
    }
  }
  assertApp();
  let backProof;
  if (backMode === 'custom') {
    backProof = Object.freeze({ mode: 'custom', stock: null, generation: null,
      id: savedId, bytes: savedProof.bytes, widthPx: savedProof.attachment.widthPx,
      heightPx: savedProof.attachment.heightPx });
  } else {
    const stock = backSource(backMode);
    if (backMode !== 'none' && !stock) {
      refuse('settings', 'data.back', 'back-source', { role: 'back' });
    }
    backProof = Object.freeze({ mode: backMode, stock: stock ?? null,
      generation: stock ? sourceGeneration(stock) : null });
  }
  assertApp();
  const hostArtCapture = { record, originals, rows };
  hostBackOriginal = backProof.mode === 'custom'
    ? { id: backProof.id, bytes: new Uint8Array(backProof.bytes),
      widthPx: backProof.widthPx, heightPx: backProof.heightPx } : null;
  // The common owner already budgets fronts and active custom back. Count
  // an otherwise unrepresented saved-only attachment once during its reads.
  const additionalRetainedBytes = savedProof && backMode !== 'custom' && !originals.has(savedId)
    ? savedProof.bytes.byteLength : 0;
  const owner = createCheckedFrontOwner({ jobId, deck, items, tileInputs, watermark,
    assetMode, backMode, artCapture: hostArtCapture, backOriginal: hostBackOriginal,
    additionalRetainedBytes, attributeLiveBackErrors: true, isCurrent: () => {
      assertApp();
      return true;
    }, restoredMaterial: restoredConverted ? RESTORED_LIVE_MATERIAL : null });
  let input = null;
  let raw = null;
  let selection = null;
  let closed = false;
  let ownerReleased = false;
  let inputReleased = false;
  const close = () => {
    closed = true;
    if (selection) liveCheckedSelections.delete(selection);
    // The checked attempt owns its material's release. Do not release the
    // same material separately before retiring the attempt.
    if (input && !inputReleased) { input.release(); inputReleased = true; }
    if (!ownerReleased) { owner.release(); ownerReleased = true; }
    originals.clear();
    disposeSaved();
    disposeHostBack();
    return true;
  };
  const assertOwner = () => {
    if (closed) throw new ProjectError('changed');
    // The material guard already checks its attempt, and that guard checks
    // the App owner. Use the deepest active guard once.
    if (raw) raw.assertCurrent();
    else if (input) input.assertCurrent();
    else assertApp();
    if (backProof.stock && sourceGeneration(backProof.stock) !== backProof.generation) throw new ProjectError('changed');
  };
  try {
    assertOwner();
    // Authenticate the selected resource for each requirement in this attempt
    // before issuing the existing live role reader.
    input = owner.beginAttempt({ jobId, attempt: 0, policy: 'requested', approved: [], signal });
    raw = await input.prepareMaterial();
    guardedPreparedImageMaterials.add(raw);
    assertOwner();
    if (!liveCheckedEqual(plan.data, raw.art.plan.data) ||
        !liveCheckedEqual(plan.tiles, raw.art.plan.tiles) ||
        !liveCheckedEqual(plan.copies, raw.art.plan.copies) ||
        !liveCheckedEqual(record, raw.art.record)) liveCheckedFail('live-checked-projection');
    if (raw.art.backMode !== backProof.mode ||
        raw.art.backAttachmentId !== (backProof.id ?? null)) {
      refuse('settings', 'data.back', 'original-custody', { role: 'back', attachmentId: savedId });
    }
    if (backProof.stock) {
      const requirement = raw.requirements.at(-1);
      const entry = raw.entries.at(-1);
      if (requirement?.requirement?.kind !== 'render' || requirement.requirement.id !== backProof.stock ||
          !sameArray(requirement.copyIds, deck.copies.map(({ copyId }) => copyId)) ||
          entry?.kind !== 'render' || entry.id !== backProof.stock ||
          sourceGeneration(backProof.stock) !== backProof.generation) {
        refuse('settings', 'data.back', 'back-source', { role: 'back', id: backProof.stock });
      }
    }
    if (backProof.mode === 'custom') {
      const backRows = raw.art.rows.filter((row) => row.id === backProof.id);
      const row = backRows[0];
      if (backRows.length !== 1 || !liveCheckedDescriptor(row) ||
          !sameRecord(row, savedProof.attachment) || row.byteLength !== backProof.bytes.byteLength ||
          row.widthPx !== backProof.widthPx || row.heightPx !== backProof.heightPx) {
        refuse('settings', 'data.back.attachmentId', 'original-custody', { role: 'back', attachmentId: savedId });
      }
      backProof = Object.freeze({ ...backProof, attachment: row });
    }
    const missingMasters = raw.missingMasters ?? Object.freeze([]);
    const pairedCount = raw.requirements.filter(({ requirement }) => sourceVariants(requirement.id) === 'paired').length;
    const policy = missingMasters.length === 0 ? 'requested' :
      missingMasters.length === pairedCount ? 'all-standard' : 'mixed';
    // These ordered rows describe live paint material only. PDF owns its choices.
    const approved = Object.freeze(policy === 'mixed' ? missingMasters.map(({ requirement, copyIds }) =>
      Object.freeze({ assetId: requirement.id, copyIds })) : []);
    const roleCache = new WeakMap();
    const bindings = new Map();
    let reader;
    let selectedMaterial;
    selectedMaterial = scopeLiveMaterialRaster({
      jobId: raw.jobId, attempt: raw.attempt, policy, snapshotId: raw.snapshotId,
      fronts: raw.fronts, runs: raw.runs, requirements: raw.requirements, entries: raw.entries,
      art: raw.art, nameRecipeMaterial: raw.nameRecipeMaterial,
      declarationSha256: raw.declarationSha256,
      assertCurrent: assertOwner,
      copyBytes(identity) {
        assertOwner();
        if (!raw.entries.includes(identity)) liveCheckedFail('live-selected-resource');
        const bytes = raw.copyBytes(identity);
        assertOwner();
        return bytes;
      },
      release: close,
    }, signal, () => closed);
    guardedPreparedImageMaterials.add(selectedMaterial);
    const selectedResult = Object.freeze({
      material: selectedMaterial, assetMode, policy, approved, missingMasters,
    });
    selection = selectedResult;
    const state = { app, admission, issuer, input, raw, selectedResult, selectedMaterial,
      signal, originals, rows, plan, tiles, owners, bindings, assertOwner };
    const requireBinding = (front) =>
      assertLiveCheckedSelectedBinding(front, selectedResult, signal, reader);
    const describeRole = (front, request) => {
      const binding = requireBinding(front);
      const { kind, tileId, editGroupId } = request ?? {};
      if (!['base', 'foreground', 'background'].includes(kind) ||
          tileId !== binding.tileId || editGroupId !== binding.editGroupId) {
        liveCheckedFail('live-role-owner');
      }
      const { typedBase, group, projected } = binding;
      const inherited = kind === 'base' || (kind === 'foreground' && group.foreground === null);
      const typed = inherited ? typedBase : group[kind];
      const draw = kind === 'base' ? projected.base : projected[kind];
      if (!typed || !draw || typed.attachmentId !== draw.attachmentId ||
          (inherited ? typed.artworkId !== draw.artworkId : !sameRecord(draw, typed))) {
        liveCheckedFail('live-role-projection', { tileId, editGroupId });
      }
      const matching = selectedMaterial.art.rows.filter((row) => row.id === typed.attachmentId);
      if (matching.length !== 1 || !liveCheckedDescriptor(matching[0]) ||
          !originals.has(typed.attachmentId)) liveCheckedFail('live-role-custody', { tileId, editGroupId });
      return { kind, tileId, editGroupId, inherited, typed, draw, attachment: matching[0],
        copyIds: binding.copyIds, converted: inherited && typed.provenance === CONVERTED_CATALOG_PROVENANCE };
    };
    const assertRole = (front, role) => {
      const prior = liveCheckedRoles.get(role);
      if (!prior || prior.state !== state || prior.front !== front) throw new ProjectError('changed');
      const now = describeRole(front, prior.request);
      if (now.typed !== prior.use.typed || now.draw !== prior.use.draw ||
          now.attachment !== prior.use.attachment || now.copyIds !== prior.use.copyIds ||
          now.kind !== prior.use.kind || now.inherited !== prior.use.inherited ||
          now.converted !== prior.use.converted) throw new ProjectError('changed');
      return now.attachment;
    };
    reader = Object.freeze({
      claim(front, request) {
        const use = describeRole(front, request);
        let frontRoles = roleCache.get(front);
        if (!frontRoles) { frontRoles = new Map(); roleCache.set(front, frontRoles); }
        const prior = frontRoles.get(use.kind);
        if (prior) { assertRole(front, prior); return prior; }
        const role = Object.freeze({ kind: use.kind, tileId: use.tileId, editGroupId: use.editGroupId,
          copyIds: use.copyIds, inherited: use.inherited, converted: use.converted, attachment: use.attachment });
        liveCheckedRoles.set(role, { state, front, request: Object.freeze({ ...request }), use });
        frontRoles.set(use.kind, role);
        assertRole(front, role);
        return role;
      },
      assertRole,
      copyRoleBytes(front, role) {
        const row = assertRole(front, role);
        const bytes = originals.get(row.id);
        if (!(bytes instanceof Uint8Array) || bytes.byteLength !== row.byteLength) throw new ProjectError('changed');
        const copy = new Uint8Array(bytes);
        if (assertRole(front, role) !== row) throw new ProjectError('changed');
        return copy;
      },
    });
    for (const [i, front] of selectedMaterial.fronts.entries()) {
      const tile = tiles[i];
      const typed = selectedMaterial.art.record.byTile[i];
      const projected = selectedMaterial.art.plan.tiles[i];
      const group = selectedMaterial.art.record.byEdit.find((row) => row.editGroupId === tile.editGroupId);
      if (!tile || !typed || !projected || !group || front.tileId !== tile.tileId ||
          front.editGroupId !== tile.editGroupId || !sameArray(front.copyIds, tile.copyIds) ||
          front.model !== tileInputs[i].model ||
          typed.tileId !== tile.tileId || projected.tileId !== tile.tileId ||
          projected.editGroupId !== tile.editGroupId) liveCheckedFail('live-front-owner');
      const base = typed.base;
      if ((base === null) !== (projected.base === null) ||
          (base && (base.artworkId !== projected.base.artworkId || base.attachmentId !== projected.base.attachmentId))) {
        liveCheckedFail('live-base-projection', { tileId: tile.tileId });
      }
      if ((group.background === null) !== (projected.background === null) ||
          (group.background && !sameRecord(projected.background, group.background)) ||
          (group.foreground === null ? projected.foreground !== projected.base :
            !projected.foreground || !sameRecord(projected.foreground, group.foreground))) {
        liveCheckedFail('live-layer-projection', { tileId: tile.tileId });
      }
      const expectedUses = Object.freeze(['background', 'foreground']
        .filter((kind) => projected[kind] !== null)
        .map((kind) => Object.freeze({ kind, tileId: tile.tileId, editGroupId: tile.editGroupId,
          inherited: kind === 'foreground' && group.foreground === null })));
      bindings.set(front, Object.freeze({ front, selectedResult, material: selectedMaterial,
        attempt: input, appAttempt: attempt, publication, publicationOperation, doc, sourceRevision,
        reference, historyExpectations, signal, liveRoleReader: reader, assetMode, policy, approved,
        requirements: selectedMaterial.requirements, canvas: owners[i].canvas, model: owners[i].model,
        projectedModel: front.model, paintKey: owners[i].key, tileId: tile.tileId, editGroupId: tile.editGroupId,
        copyIds: front.copyIds, typedBase: base, group, projected, expectedUses }));
    }
    liveCheckedSelections.set(selectedResult, state);
    assertOwner();
    const savedBack = savedProof === null ? null : Object.freeze({
      attachment: savedProof.attachment,
      assertCurrent: assertOwner,
      copyBytes() {
        assertOwner();
        const copy = new Uint8Array(savedProof.bytes);
        assertOwner();
        return copy;
      },
    });
    const back = Object.freeze({
      mode: backProof.mode,
      stock: backProof.stock ?? null,
      generation: backProof.generation ?? null,
      attachment: backProof.attachment ?? null,
      assertCurrent: assertOwner,
      copyBytes() {
        assertOwner();
        if (!backProof.bytes) throw new ProjectError('changed');
        const copy = new Uint8Array(backProof.bytes);
        assertOwner();
        return copy;
      },
    });
    const handle = Object.freeze({ selectedResult, liveRoleReader: reader, savedBack, back,
      assertCurrent: assertOwner, release: close });
    handleIssued = true;
    return handle;
  } catch (error) {
    try { close(); } catch (cleanup) {
      const failure = new AggregateError([error, cleanup], 'Live checked owner cleanup incomplete');
      Object.defineProperty(failure, 'retryCleanup', { value: close });
      throw failure;
    }
    throw error;
  }
  } finally {
    if (!handleIssued) { disposeSaved(); disposeHostBack(); }
  }
}

export function assertLiveCheckedSelectedBinding(front, selectedResult, signal, liveRoleReader) {
  const state = liveCheckedSelections.get(selectedResult);
  if (signal?.aborted) throw new ProjectError('cancelled');
  if (!state || state.signal !== signal) throw new ProjectError('changed');
  state.assertOwner();
  const binding = state.bindings.get(front);
  if (!binding || binding.front !== front || binding.selectedResult !== selectedResult ||
      binding.material !== state.selectedMaterial || binding.liveRoleReader !== liveRoleReader ||
      binding.signal !== signal || !state.selectedMaterial.fronts.includes(front)) throw new ProjectError('changed');
  return binding;
}
