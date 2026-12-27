/** Checked, editable catalog sources shared by project Open and live Save.
 * The actual owner supplies its checked rows and installed companion bytes.
 * No live catalog assignment, lookup request, artwork URL resolution or
 * editor publication occurs here.
 */
import {
  CATALOG_SOURCE, CatalogSourceError, getReferenceState, openCatalogSource,
} from './reference.js';
import { TOKEN_CATALOG_SOURCE, openTokenCatalogSource } from './reference_tokens.js';
import {
  MONSTER_RACES, MONSTER_SUBTYPES, SPELL_TRAP_HEADERS, ATTRIBUTE_LABELS,
  translateRace, translateSubtype, getSpellTrapHeader,
} from './i18n.js';
import {
  applyComposition, attributeLabelFor, checkedPrintedBaseline, compositionBase, CompositionError,
  generatedSourcePrintedOriginal, LINK_MARKER_ORDER, MAX_LEVEL, MAX_SCALE,
  MONSTER_ATTRIBUTE_KEYS, SPELL_TRAP_ICONS_BY_CATEGORY, validateCompositionBase,
  validateCompositionModel,
} from './model.js';
import { baseTextOf } from './history_controls.js';
import { isPreparedOwnerInputBound } from './project_host_inputs.js';
import { attachmentIdOf, probeImage } from './project/attachments.js';
import { checkedUploadWithoutBase } from './art_placement.js';
import { ProjectError } from './project/archive.js';
import { formatSetCode } from './catalog.js';

const LANGUAGES = ['en', 'it', 'fr', 'de', 'pt'];
export const SAVED_PROVIDER_TEXT = 'saved-provider-text';
const GOD_FRAMES = Object.freeze({
  10000000: 'obelisk', 10000010: 'ra', 10000020: 'slifer',
});
const SUBTYPE_ORDER = [
  'Fusion', 'Ritual', 'Synchro', 'Xyz', 'Pendulum', 'Link', 'Toon', 'Spirit',
  'Union', 'Gemini', 'Flip', 'Tuner', 'Effect', 'Normal',
];
const MARKERS = Object.freeze({
  'Top-Left': 'TL', Top: 'T', 'Top-Right': 'TR', Left: 'L', Right: 'R',
  'Bottom-Left': 'BL', Bottom: 'B', 'Bottom-Right': 'BR',
});
const FRAME_KEYS = [
  'spell', 'trap', 'skill', 'token', 'normal', 'effect', 'fusion', 'ritual',
  'synchro', 'xyz', 'link', 'normal_pendulum', 'effect_pendulum',
  'fusion_pendulum', 'ritual_pendulum', 'synchro_pendulum', 'xyz_pendulum',
];

function refuse(reason, row = null, slot = 'deck', detail = {}) {
  throw new ProjectError('binding-unavailable', {
    slot, reason, ...(row ? { tileId: row.tileId, editGroupId: row.editGroupId,
      copyIds: Array.isArray(row.copies) ? row.copies.map((copy) => copy?.copyId) : [] } : {}), ...detail,
  });
}

const positiveId = (id) => typeof id === 'string' && /^[1-9][0-9]*$/.test(id);
const originalId = (id) => typeof id === 'string' && /^sha256:[0-9a-f]{64}$/.test(id);
const frozenRecord = (value) => value !== null && typeof value === 'object' &&
  !Array.isArray(value) && Object.isFrozen(value) &&
  [Object.prototype, null].includes(Object.getPrototypeOf(value));
const frozenArray = (value) => Array.isArray(value) && Object.isFrozen(value);
const sameArray = (a, b) => Array.isArray(a) && Array.isArray(b) &&
  a.length === b.length && a.every((value, i) => value === b[i]);
const sameField = (a, b) => Array.isArray(a) || Array.isArray(b) ? sameArray(a, b) : a === b;
const sameFields = (actual, expected) => expected !== null && typeof expected === 'object' &&
  Object.keys(expected).every((key) => Object.hasOwn(actual, key) && sameField(actual[key], expected[key]));
const boundedInteger = (value, max) => Number.isSafeInteger(value) && value >= 0 && value <= max;

function freezeModel(model) {
  for (const value of Object.values(model)) if (Array.isArray(value)) Object.freeze(value);
  return Object.freeze(model);
}

// Match the legacy mapper's printed frame decisions on explicit, supported
// catalog fields. A conflicting or unsupported archive never becomes a
// default Effect frame.
function frameOf(card, row) {
  const raw = card.frameType;
  if (!FRAME_KEYS.includes(raw) || typeof card.type !== 'string' || !card.type) {
    refuse('restore-catalog-frame', row);
  }
  const type = card.type.toLowerCase();
  if (raw === 'spell' || raw === 'trap' || raw === 'skill') {
    if (!type.includes(raw)) refuse('restore-catalog-frame', row);
    return raw;
  }
  if (['spell', 'trap', 'skill'].some((word) => type.includes(word))) {
    refuse('restore-catalog-frame', row);
  }
  if (Object.hasOwn(GOD_FRAMES, String(card.id))) return GOD_FRAMES[card.id];
  if (raw.endsWith('_pendulum')) {
    if (!type.includes('pendulum')) refuse('restore-catalog-frame', row);
    const base = ['xyz', 'synchro', 'fusion', 'ritual', 'normal'].find((word) => type.includes(word)) ?? 'effect';
    if (raw !== `${base}_pendulum`) refuse('restore-catalog-frame', row);
    return `pendulum-${base}`;
  }
  if (type.includes('pendulum')) refuse('restore-catalog-frame', row);
  if (raw === 'token') {
    if (type !== 'token') refuse('restore-catalog-frame', row);
    return raw;
  }
  const extra = ['link', 'xyz', 'synchro', 'fusion', 'ritual'].find((word) => type.includes(word));
  if (extra !== undefined && extra !== raw || type.includes('token') ||
      (type.startsWith('normal') && raw !== 'normal')) {
    refuse('restore-catalog-frame', row);
  }
  return raw;
}

function typeLineOf(card, category, locale, showNormal, magic, row) {
  if (typeof card.race !== 'string' || !card.race.trim()) refuse('restore-catalog-type-line', row, 'text');
  if (category === 'skill') {
    return `[${card.race} / ${translateSubtype('Skill', locale)}]`;
  }
  if (category === 'spell' || category === 'trap') {
    if (!SPELL_TRAP_HEADERS[category]?.[locale]) refuse('restore-catalog-type-line', row, 'text');
    return magic && category === 'spell' ? '[Magic Card]' : `[${getSpellTrapHeader(category, locale)}]`;
  }
  if (!Object.hasOwn(MONSTER_RACES, card.race) || !MONSTER_RACES[card.race][locale]) {
    refuse('restore-catalog-race', row, 'text');
  }
  const parts = [translateRace(card.race, locale)];
  const rawType = card.type.toLowerCase();
  if (row.kind === 'catalogToken') {
    if (rawType !== 'token' || Object.hasOwn(card, 'typeline')) refuse('restore-catalog-type-line', row, 'text');
  } else {
    if (!frozenArray(card.typeline) || card.typeline[0]?.toLowerCase() !== card.race.toLowerCase()) {
      refuse('restore-catalog-type-line', row, 'text');
    }
    const words = card.typeline.slice(1).map((word) => word.toLowerCase());
    if (!words.length || new Set(words).size !== words.length ||
        words.some((word) => !SUBTYPE_ORDER.some((subtype) => subtype.toLowerCase() === word))) {
      refuse('restore-catalog-type-line', row, 'text');
    }
    for (const subtype of SUBTYPE_ORDER) {
      if (words.includes(subtype.toLowerCase()) && (subtype !== 'Normal' || showNormal)) {
        if (!MONSTER_SUBTYPES[subtype]?.[locale]) refuse('restore-catalog-type-line', row, 'text');
        parts.push(translateSubtype(subtype, locale));
      }
    }
  }
  if (showNormal && row.kind === 'catalogToken') {
    parts.push(translateSubtype('Normal', locale));
  }
  return `[${parts.join(' / ')}]`;
}

/** Localize generated facing from an already checked catalog base. The
 * installed companion supplies the same name and effect strings. */
export function refaceCheckedCatalogBase(base, card, tile, setNumber, { lang, useMagicWording, showNormal }) {
  const magic = useMagicWording && lang === 'en';
  return freezeModel({ ...base,
    attributeLabel: attributeLabelFor(base.attribute, lang, magic),
    typeLine: typeLineOf(card, base.cardCategory, lang, showNormal, magic, tile),
    setCode: setNumber === null ? '' : formatSetCode(setNumber, lang),
  });
}

function statOf(value, row) {
  if (value === -1 || value === '?') return '?';
  if (!Number.isSafeInteger(value) || value < 0) refuse('restore-catalog-stat', row, 'composition');
  return String(value);
}

function generatedModel(result, row, settings, locale, projectVersion) {
  const card = result.cardJson;
  const frameType = frameOf(card, row);
  const cardCategory = ['spell', 'trap', 'skill'].includes(frameType) ? frameType : 'monster';
  const monster = cardCategory === 'monster';
  const isLink = frameType === 'link';
  const isPendulum = frameType.startsWith('pendulum-');
  const levelStyle = frameType === 'xyz' || frameType === 'pendulum-xyz' ? 'rank' : 'level';
  const magic = settings.useMagicWording && locale === 'en';
  const attribute = monster ? card.attribute : cardCategory === 'skill' ? null : cardCategory.toUpperCase();
  if ((monster && !MONSTER_ATTRIBUTE_KEYS.includes(attribute)) ||
      (attribute !== null && !ATTRIBUTE_LABELS[attribute]?.[locale])) {
    refuse('restore-catalog-attribute', row, 'composition');
  }
  if (monster && !isLink && !boundedInteger(card.level, MAX_LEVEL)) refuse('restore-catalog-level', row, 'composition');
  if (isPendulum && (!boundedInteger(card.scale, MAX_SCALE) ||
      typeof card.pend_desc !== 'string' || typeof card.monster_desc !== 'string')) {
    refuse('restore-catalog-pendulum', row, 'composition');
  }
  let linkArrows = [];
  if (isLink) {
    if (!frozenArray(card.linkmarkers) || !boundedInteger(card.linkval, LINK_MARKER_ORDER.length) ||
        card.linkval === 0 || card.linkmarkers.length !== card.linkval ||
        new Set(card.linkmarkers).size !== card.linkmarkers.length ||
        card.linkmarkers.some((marker) => !Object.hasOwn(MARKERS, marker))) {
      refuse('restore-catalog-link', row, 'composition');
    }
    linkArrows = card.linkmarkers.map((marker) => MARKERS[marker]);
  }
  let spellTrapIcon = null;
  if (cardCategory === 'spell' || cardCategory === 'trap') {
    const race = card.race.toLowerCase();
    if (race !== 'normal') {
      if (!SPELL_TRAP_ICONS_BY_CATEGORY[cardCategory].includes(race)) {
        refuse('restore-catalog-icon', row, 'composition');
      }
      spellTrapIcon = race;
    }
  }
  const typeLine = typeLineOf(card, cardCategory, locale, settings.showNormal, magic, row);
  const text = row.group.textRow;
  const desc = isPendulum ? card.monster_desc : card.desc;
  const pendDesc = isPendulum ? card.pend_desc : '';
  if (typeof card.name !== 'string' || !card.name || text.literal?.base.name !== card.name ||
      text.literal.base.typeLine !== typeLine || text.current.desc !== desc || text.current.pendDesc !== pendDesc) {
    refuse('restore-catalog-current-text', row, 'text');
  }
  const original = generatedSourcePrintedOriginal({ state: 'selected-id', id: result.artworkId });
  let printed;
  try {
    printed = checkedPrintedBaseline({
      projectVersion, kind: row.kind, sourceId: row.sourceId,
      canonicalId: row.canonicalId, artworkId: row.artworkId,
      settingsRow: row.settingsRow, ordinaryOriginal: original.digits, language: locale,
    });
  } catch {
    refuse('restore-catalog-printed-original', row, 'settings');
  }
  const model = {
    id: card.id, name: card.name, cardCategory, frameType, attribute,
    attributeLabel: attributeLabelFor(attribute, locale, magic),
    level: monster && !isLink ? card.level : null, levelStyle, typeLine, spellTrapIcon,
    isNormalMonster: monster && ['normal', 'pendulum-normal'].includes(frameType) &&
      !card.type.toLowerCase().includes('effect'),
    desc, isPendulum, pendDesc, pendScale: isPendulum ? card.scale : null,
    linkArrows, linkRating: isLink ? card.linkval : null,
    atk: monster ? statOf(card.atk, row) : null,
    def: monster && !isLink ? statOf(card.def, row) : null,
    // These fields are deliberately empty. The owner transfers the actual
    // verified selected original, preserving its gallery identity separately.
    artworkUrl: '', artworkFallbackUrl: '', artworkCount: card.card_images.length,
    artIndex: result.artIndex, ...printed,
  };
  const composition = compositionBase(model);
  if (validateCompositionBase(composition).length ||
      Object.keys(composition).length !== Object.keys(row.group.compositionRow.base).length ||
      !sameFields(composition, row.group.compositionRow.base)) {
    refuse('restore-catalog-composition-base', row, 'composition');
  }
  applyComposition(model, composition, {}, { lang: locale, magicWording: magic });
  try {
    validateCompositionModel(model);
  } catch (error) {
    if (error instanceof CompositionError) refuse('restore-catalog-composition-base', row, 'composition');
    throw error;
  }
  const currentBase = freezeModel(model);
  const baseModel = freezeModel({ ...currentBase, ...baseTextOf(text) });
  return { currentBase, baseModel, composition: freezeModel(composition), original };
}

function requireCheckedCatalogBase(row, composition, baseModel, checkedBase) {
  const checkedBaseKeys = [...Object.keys(composition), 'name', 'typeLine', 'desc', 'pendDesc',
    'passcode', 'setCode', 'attributeLabel', 'artworkUrl', 'artworkFallbackUrl'];
  if (!frozenRecord(checkedBase) || Object.keys(checkedBase).length !== checkedBaseKeys.length ||
      checkedBaseKeys.some((key) => !Object.hasOwn(checkedBase, key)) || !sameFields(baseModel, checkedBase)) {
    refuse('restore-catalog-checked-base', row);
  }
}

// The companion still owns the card, its generator and the selected art.
// Only the three raw strings can come from the project's recorded source.
function restoreProviderText(source, input, policy) {
  let result;
  try {
    result = source.lookupRestored(input);
  } catch (error) {
    if ((policy !== 'online' && policy !== 'recorded') || !(error instanceof CatalogSourceError) ||
        error.reason !== 'current-text-mismatch') throw error;
    const { canonicalId, artworkId, current, literalBase, requestedLocale } = input;
    const checked = source.lookup({ canonicalId, artworkId });
    const pendulum = checked.cardJson.frameType.endsWith('_pendulum');
    if (typeof literalBase.name !== 'string' || !literalBase.name || typeof current.desc !== 'string' ||
        typeof current.pendDesc !== 'string' || (!pendulum && current.pendDesc !== '')) throw error;
    const cardJson = Object.freeze({ ...checked.cardJson, name: literalBase.name,
      ...(pendulum ? { monster_desc: current.desc, pend_desc: current.pendDesc } : { desc: current.desc }) });
    return Object.freeze({ ...checked, cardJson,
      textLocale: Object.freeze({ cardId: canonicalId, requestedLocale, locale: current.locale, status: current.status }),
      localeProvenance: SAVED_PROVIDER_TEXT });
  }
  // A recorded snapshot keeps its original provenance on resave, even when
  // a later installed companion happens to contain the same strings.
  return policy === 'recorded' ? Object.freeze({ ...result, localeProvenance: SAVED_PROVIDER_TEXT }) : result;
}

function unresolvedSelectedCatalog(row) {
  return row?.kind === 'catalog' && row.canonicalId === null && positiveId(row.artworkId);
}

/** A version 3 unresolved tile has checked archived provenance and a single
 * retained selected original. Its editable base is the archived C05/C06
 * source itself; the P11 companion cannot reconstruct an unverified owner.
 */
function archivedUnresolvedModel(row, checkedBase, settings, language, projectVersion) {
  const { group, settingsRow } = row;
  const { deckRow, compositionRow, textRow } = group;
  const fact = settingsRow?.unresolvedCatalogSource;
  const generator = deckRow?.generator;
  if (projectVersion !== 3 || !unresolvedSelectedCatalog(row) || row.sourceId !== null ||
      row.artLinkId !== null || !frozenRecord(settingsRow) || settingsRow.tileId !== row.tileId ||
      !frozenRecord(fact) || !frozenRecord(fact.printedOriginal) ||
      !frozenRecord(deckRow) || deckRow.editGroupId !== row.editGroupId || deckRow.sharingKey !== null ||
      !frozenRecord(generator) || generator.customType !== null || typeof generator.type !== 'string' ||
      generator.type === 'Token' || typeof generator.race !== 'string' ||
      (generator.typeline !== null && (!frozenArray(generator.typeline) ||
        generator.typeline.some((word) => typeof word !== 'string'))) ||
      !frozenRecord(compositionRow) || compositionRow.editGroupId !== row.editGroupId ||
      !frozenRecord(compositionRow.base) || validateCompositionBase(compositionRow.base).length ||
      !frozenRecord(textRow) || textRow.editGroupId !== row.editGroupId || textRow.history !== null ||
      textRow.requestedLocale !== language || !frozenRecord(textRow.current) || !frozenRecord(textRow.literal) ||
      !frozenRecord(textRow.literal.base) || !LANGUAGES.includes(textRow.current.locale) ||
      !(textRow.current.status === 'ok' ? textRow.current.locale === language :
        textRow.current.status === 'lookup-error' ||
        (textRow.current.status === 'untranslated' && textRow.current.locale !== language)) ||
      typeof textRow.current.desc !== 'string' || typeof textRow.current.pendDesc !== 'string' ||
      typeof textRow.literal.base.name !== 'string' || typeof textRow.literal.base.typeLine !== 'string') {
    refuse('restore-catalog-unresolved-source', row);
  }
  if (compositionRow.base.frameType === 'token' || compositionRow.base.cardCategory === 'token') {
    refuse('restore-catalog-unresolved-source', row, 'composition');
  }
  let printed;
  try {
    printed = checkedPrintedBaseline({ projectVersion, kind: row.kind, sourceId: row.sourceId,
      canonicalId: row.canonicalId, artworkId: row.artworkId, settingsRow, language });
  } catch {
    refuse('restore-catalog-printed-original', row, 'settings');
  }

  const current = textRow.current;
  const literal = textRow.literal.base;
  // These are exactly the archived service ID, generator, literal and current
  // text and selected stable image ID. The current render model is retained
  // separately; this card snapshot has no remote address or other gallery.
  const cardJson = Object.freeze({ id: fact.serviceCardId, type: generator.type, race: generator.race,
    ...(generator.typeline === null ? {} : { typeline: generator.typeline }),
    name: literal.name, desc: current.desc,
    ...(compositionRow.base.isPendulum ? { monster_desc: current.desc, pend_desc: current.pendDesc } : {}),
    card_images: Object.freeze([Object.freeze({ id: row.artworkId })]) });
  const model = { id: cardJson.id, name: literal.name, typeLine: literal.typeLine,
    desc: current.desc, pendDesc: current.pendDesc, ...printed,
    artworkUrl: '', artworkFallbackUrl: '', artworkCount: 1, artIndex: 0 };
  const composition = compositionRow.base;
  applyComposition(model, composition, {}, { lang: language, magicWording: settings.useMagicWording });
  try {
    validateCompositionModel(model);
  } catch (error) {
    if (error instanceof CompositionError) refuse('restore-catalog-composition-base', row, 'composition');
    throw error;
  }
  const currentBase = freezeModel(model);
  const baseModel = freezeModel({ ...currentBase, ...baseTextOf(textRow) });
  requireCheckedCatalogBase(row, composition, baseModel, checkedBase);
  const textLocale = Object.freeze({ cardId: fact.textSourceCardId, requestedLocale: language,
    locale: current.locale, status: current.status });
  return { cardJson, currentBase, baseModel, composition, ordinaryOriginal: fact.printedOriginal,
    textLocale, localeProvenance: 'checked-archived-text', unresolvedCatalogSource: fact };
}

// P11's public lookup objects have no exported authenticity brand. Record
// the exact genuine reader returned by its installed-byte opener before
// permitting either owner to use the shared equivalence check.
const checkedReaders = new WeakMap();

export async function openCheckedOfflineCatalogSource({ kind, reference, bytes } = {}) {
  const ready = getReferenceState();
  if (!['catalog', 'catalogToken'].includes(kind)) refuse('restore-catalog-source', null, 'requires');
  if (ready.state !== 'ready' || ready.view !== reference) throw new ProjectError('changed');
  const source = await (kind === 'catalog'
    ? openCatalogSource({ reference, bytes })
    : openTokenCatalogSource({ reference, bytes }));
  if (getReferenceState() !== ready || source.reference !== reference || !source.isCurrent()) {
    throw new ProjectError('changed');
  }
  checkedReaders.set(source, { kind, reference, ready });
  return source;
}

/** Shared proof that the source reconstructs this checked tile's editable
 * base. Verified origins use the genuine installed companion. A live v3
 * unresolved origin supplies its same-draw source and actual P13 capture
 * receipt so it can qualify the very same archived reconstruction as Open.
 * Artwork-byte custody, generator equality and publication/retirement
 * remain with the actual P02/P07 owners.
 */
export function checkedOfflineCatalogBase({
  source, reference, row, checkedBase, settings, language, projectVersion, unresolvedReceipt, assertCurrent,
  providerTextPolicy,
} = {}) {
  const unresolved = projectVersion === 3 && unresolvedSelectedCatalog(row);
  const binding = checkedReaders.get(source);
  if ((!unresolved && (!binding || binding.reference !== reference || binding.kind !== row?.kind ||
      unresolvedReceipt !== undefined)) ||
      !frozenRecord(row) || !frozenRecord(row.group) || typeof row.tileId !== 'string' || !row.tileId ||
      typeof row.editGroupId !== 'string' || !row.editGroupId ||
      row.sourceId !== null || (!unresolved && !positiveId(row.canonicalId)) || !positiveId(row.artworkId) ||
      !frozenArray(row.copies) || row.copies.length === 0 ||
      [...row.copies].some((copy) => !frozenRecord(copy) || typeof copy.copyId !== 'string' || !copy.copyId ||
        copy.tileId !== row.tileId || copy.editGroupId !== row.editGroupId || copy.kind !== row.kind ||
        copy.canonicalId !== row.canonicalId || copy.artworkId !== row.artworkId || copy.sourceId !== null) ||
      new Set(row.copies.map(({ copyId }) => copyId)).size !== row.copies.length ||
      !frozenRecord(row.settingsRow) || row.settingsRow.tileId !== row.tileId ||
      !frozenRecord(row.group.deckRow) || row.group.deckRow.editGroupId !== row.editGroupId ||
      !frozenRecord(row.group.compositionRow) || row.group.compositionRow.editGroupId !== row.editGroupId ||
      !frozenRecord(row.group.compositionRow.base) || !frozenRecord(row.group.textRow) ||
      row.group.textRow.editGroupId !== row.editGroupId ||
      !frozenRecord(settings) || settings.lang !== language || !LANGUAGES.includes(language) ||
      typeof settings.useMagicWording !== 'boolean' || typeof settings.showNormal !== 'boolean' ||
      ![1, 2, 3].includes(projectVersion)) {
    refuse('restore-catalog-owner', row);
  }
  if (unresolved) {
    const ready = getReferenceState();
    if (ready.state !== 'ready' || ready.view !== reference || typeof assertCurrent !== 'function' ||
        !frozenRecord(source) || !frozenRecord(unresolvedReceipt) ||
        Object.hasOwn(unresolvedReceipt, 'stageOriginal')) {
      refuse('restore-catalog-unresolved-source', row);
    }
    if (assertCurrent() === false || getReferenceState() !== ready) throw new ProjectError('changed');

    const receipt = unresolvedReceipt;
    const { selection, printedReceipt, printedSource, ordinaryOriginal, original, textSource } = source;
    const fact = row.settingsRow.unresolvedCatalogSource;
    const text = row.group.textRow;
    if (!frozenRecord(fact) || !frozenRecord(fact.printedOriginal) ||
        row.artLinkId !== null || row.copies.some((copy) => copy.artLinkId !== null) ||
        receipt.tileId !== row.tileId || receipt.editGroupId !== row.editGroupId || receipt.canonicalId !== null ||
        receipt.artworkId !== row.artworkId || !frozenArray(receipt.copyIds) ||
        !sameArray(receipt.copyIds, row.copies.map(({ copyId }) => copyId)) ||
        source.serviceCardId !== fact.serviceCardId || receipt.serviceCardId !== fact.serviceCardId ||
        !frozenRecord(selection) || selection.cardId !== fact.serviceCardId || selection.selectedId !== row.artworkId ||
        !Number.isSafeInteger(selection.artIndex) || selection.artIndex < 0 ||
        typeof selection.address !== 'string' || !selection.address ||
        source.model?.artIndex !== selection.artIndex || String(source.model?.id) !== fact.serviceCardId ||
        source.model.artworkUrl !== selection.artworkUrl || source.model.artworkFallbackUrl !== selection.address) {
      refuse('restore-catalog-unresolved-source', row);
    }
    // These are the same retained same-call facts captured by P02 and
    // validated by P13. The v3 row is a value copy of their durable fields.
    if (!frozenRecord(printedReceipt) || receipt.printedReceipt !== printedReceipt ||
        !frozenRecord(printedSource) || printedSource.sourceId !== null || printedSource.sourcePrintedOriginal !== null ||
        printedSource.setNumber !== row.settingsRow.setNumber || printedReceipt.cardId !== fact.serviceCardId ||
        printedReceipt.number !== row.settingsRow.setNumber || printedReceipt.language !== language ||
        !frozenRecord(ordinaryOriginal) || receipt.printedOriginal !== ordinaryOriginal ||
        !sameFields(ordinaryOriginal, fact.printedOriginal)) {
      refuse('restore-catalog-printed-original', row, 'settings');
    }
    const metadataKeys = ['id', 'mime', 'byteLength', 'widthPx', 'heightPx', 'selectedAddress', 'responseAddress'];
    if (!frozenRecord(original) || !frozenRecord(receipt.original) ||
        !originalId(original.id) || typeof original.copyBytes !== 'function' ||
        typeof original.mime !== 'string' || !original.mime ||
        ![original.byteLength, original.widthPx, original.heightPx].every((value) => Number.isSafeInteger(value) && value > 0) ||
        original.selectedAddress !== selection.address || typeof original.responseAddress !== 'string' || !original.responseAddress ||
        !metadataKeys.every((key) => receipt.original[key] === original[key]) ||
        !frozenRecord(row.imageRow) || row.imageRow.tileId !== row.tileId || !frozenRecord(row.imageRow.base) ||
        row.imageRow.base.artworkId !== row.artworkId || row.imageRow.base.attachmentId !== original.id) {
      refuse('restore-catalog-original-custody', row, 'images');
    }
    if (!frozenRecord(textSource) || receipt.textSource !== textSource ||
        textSource.origin !== 'catalog' || textSource.canonicalClaim !== null ||
        textSource.sourceCardId !== fact.textSourceCardId || textSource.requestedLocale !== language ||
        !frozenRecord(textSource.current) || !frozenRecord(textSource.literalBase) ||
        !sameFields(textSource.current, text.current) || !sameFields(textSource.literalBase, text.literal?.base)) {
      refuse('restore-catalog-current-text', row, 'text');
    }

    const recovered = archivedUnresolvedModel(row, checkedBase, settings, language, projectVersion);
    if (printedReceipt.setCode !== recovered.currentBase.setCode) {
      refuse('restore-catalog-printed-original', row, 'settings');
    }
    // A current reference can contradict an ordinary origin, but it cannot
    // turn this isolated source into a canonical owner.
    const service = reference.resolve(fact.serviceCardId);
    const textOwner = reference.resolve(fact.textSourceCardId);
    const selected = reference.resolve(row.artworkId);
    const known = (entry) => ['primary', 'alias'].includes(entry.match) && entry.canonicalId !== null;
    if ((known(service) && reference.tokenStatus(service.canonicalId) === 'token') ||
        (known(textOwner) && reference.tokenStatus(textOwner.canonicalId) === 'token') ||
        (selected.artworkId === row.artworkId && reference.tokenStatus(selected.canonicalId) === 'token') ||
        (fact.serviceCardId !== fact.textSourceCardId &&
          (!known(service) || !known(textOwner) || service.canonicalId !== textOwner.canonicalId))) {
      refuse('restore-catalog-source-identity', row);
    }
    if (assertCurrent() === false || getReferenceState() !== ready) throw new ProjectError('changed');
    return Object.freeze(recovered);
  }
  const assertSourceCurrent = () => {
    if (getReferenceState() !== binding.ready || binding.ready.view !== reference ||
        source.reference !== reference || !source.isCurrent()) throw new ProjectError('changed');
  };
  assertSourceCurrent();
  const text = row.group.textRow;
  if (text.requestedLocale !== language || !frozenRecord(text.current) ||
      !frozenRecord(text.literal) || !frozenRecord(text.literal.base) ||
      (text.history !== null && (!frozenRecord(text.history) ||
        typeof text.history.desc !== 'string' || typeof text.history.pendDesc !== 'string'))) {
    refuse('restore-catalog-current-locale', row, 'text');
  }
  let result;
  try {
    result = restoreProviderText(source, {
      canonicalId: row.canonicalId, artworkId: row.artworkId,
      current: text.current, literalBase: text.literal.base, requestedLocale: language,
    }, providerTextPolicy);
  } catch (error) {
    assertSourceCurrent();
    if (error instanceof CatalogSourceError) refuse(error.reason, row, 'deck');
    throw error;
  }
  const card = result.cardJson;
  if (!frozenRecord(result) || !frozenRecord(card) || result.reference !== reference ||
      result.canonicalId !== row.canonicalId || result.artworkId !== row.artworkId ||
      String(card.id) !== row.canonicalId || !frozenArray(card.card_images) ||
      !boundedInteger(result.artIndex, card.card_images.length - 1) ||
      card.card_images[result.artIndex] !== result.selected || String(result.selected.id) !== row.artworkId ||
      reference.tokenStatus(row.canonicalId) !== (row.kind === 'catalogToken' ? 'token' : 'nonToken') ||
      (row.kind === 'catalogToken' && (!result.tokenStats || !result.tokenStatsEvidence?.length)) ||
      (result.localeProvenance !== 'checked-current-text-match' &&
        !(providerTextPolicy && result.localeProvenance === SAVED_PROVIDER_TEXT)) ||
      result.textLocale.cardId !== row.canonicalId || result.textLocale.requestedLocale !== language ||
      result.textLocale.locale !== text.current.locale || result.textLocale.status !== text.current.status) {
    refuse('restore-catalog-source-identity', row);
  }
  const generated = generatedModel(result, row, settings, language, projectVersion);
  requireCheckedCatalogBase(row, generated.composition, generated.baseModel, checkedBase);
  assertSourceCurrent();
  return Object.freeze({
    result, currentBase: generated.currentBase, baseModel: generated.baseModel,
    composition: generated.composition, ordinaryOriginal: generated.original,
  });
}

/**
 * Prepare the editable catalog sources for an independently bound P02 Open
 * operation. Verified origins use the genuine P11 readers and installed
 * companion bytes. A version 3 unresolved origin uses its checked archived
 * base and retained original material; the host binds its P07 stage token
 * and authenticates the transfer before it publishes the live source.
 * isCurrent must authenticate (frame, operation, material, reference) and
 * retirement of this actual owner. Never retain these preparation handles
 * beyond that owner.
 */
export async function openOfflineCatalogModelSource({
  frame, operation, material, reference, catalogBytes, tokenBytes, isCurrent,
} = {}) {
  const ready = getReferenceState();
  if (!frozenRecord(frame) || !frozenRecord(frame.rows) || !frozenRecord(material) ||
      !frozenArray(frame.rows.tiles) || !frozenArray(material.fronts) ||
      material.fronts.length !== frame.rows.tiles.length ||
      !frozenRecord(material.art) || !frozenRecord(material.art.plan) ||
      material.art.plan.data !== frame.rows.records.images ||
      !frozenArray(material.art.plan.tiles) || !frozenArray(material.art.plan.copies) ||
      !frozenArray(material.art.rows) || typeof material.copyOriginal !== 'function' ||
      typeof material.assertCurrent !== 'function' || typeof isCurrent !== 'function' ||
      ready.state !== 'ready' || ready.view !== reference ||
      !LANGUAGES.includes(frame.rows.language) ||
      frame.rows.records.settings.lang !== frame.rows.language ||
      typeof frame.rows.records.settings.useMagicWording !== 'boolean' ||
      typeof frame.rows.records.settings.showNormal !== 'boolean') {
    refuse('restore-catalog-owner');
  }
  const assertCurrent = () => {
    if (getReferenceState() !== ready || ready.view !== reference ||
        !isPreparedOwnerInputBound(frame, operation) ||
        isCurrent(frame, operation, material, reference) !== true) throw new ProjectError('changed');
    if (material.assertCurrent() === false) throw new ProjectError('changed');
  };
  assertCurrent();
  const projectVersion = frame.rows.projectVersion;
  const settingsVersion = frame.rows.settingsRevision ?? projectVersion;
  const providerTextGroups = new Set(frame.rows.records.text.savedProviderText);
  const isArchived = (row) => settingsVersion === 3 && unresolvedSelectedCatalog(row);
  const kinds = new Set(frame.rows.tiles.filter((row) => !isArchived(row)).map(({ kind }) => kind));
  const sources = new Map();
  try {
    if (kinds.has('catalog')) {
      if (catalogBytes === undefined) refuse('restore-catalog-source', null, 'requires', { id: CATALOG_SOURCE.datasetId });
      sources.set('catalog', await openCheckedOfflineCatalogSource({ kind: 'catalog', reference, bytes: catalogBytes }));
      assertCurrent();
    }
    if (kinds.has('catalogToken')) {
      if (tokenBytes === undefined) refuse('restore-catalog-source', null, 'requires', { id: TOKEN_CATALOG_SOURCE.datasetId });
      sources.set('catalogToken', await openCheckedOfflineCatalogSource({ kind: 'catalogToken', reference, bytes: tokenBytes }));
      assertCurrent();
    }
  } catch (error) {
    assertCurrent();
    if (error instanceof CatalogSourceError) refuse(error.reason, null, 'requires');
    throw error;
  }

  async function prepareTile(tileId) {
    assertCurrent();
    const matching = frame.rows.tiles.filter((row) => row.tileId === tileId);
    const row = matching[0];
    const archived = isArchived(row);
    const source = sources.get(row?.kind);
    if (matching.length !== 1 || !frozenRecord(row) || !frozenRecord(row.group) ||
        row.sourceId !== null || !positiveId(row.artworkId) ||
        (!archived && (!source || !positiveId(row.canonicalId) || !source.isCurrent()))) {
      refuse('restore-catalog-owner', row);
    }
    if (archived && (!frozenArray(row.copies) || !row.copies.length ||
        row.copies.some((copy) => !frozenRecord(copy) || typeof copy.copyId !== 'string' || !copy.copyId ||
          copy.tileId !== row.tileId || copy.editGroupId !== row.editGroupId || copy.kind !== 'catalog' ||
          copy.sourceId !== null || copy.canonicalId !== null || copy.artworkId !== row.artworkId ||
          copy.artLinkId !== null) || new Set(row.copies.map(({ copyId }) => copyId)).size !== row.copies.length ||
        frame.nextDoc?.editGroups?.[row.editGroupId]?.defaultKey !== null)) {
      refuse('restore-catalog-owner', row);
    }
    const i = frame.rows.tiles.indexOf(row);
    const front = material.fronts[i];
    const copies = row.copies.map(({ copyId }) => copyId);
    const artTiles = material.art.plan.tiles.filter((tile) => tile.tileId === tileId);
    const artTile = artTiles[0];
    const uploadOnly = checkedUploadWithoutBase(row, projectVersion);
    const artCopies = material.art.plan.copies.filter((copy) => copy.tileId === tileId);
    if (!frozenRecord(front) || front.tileId !== tileId || front.editGroupId !== row.editGroupId ||
        !frozenArray(front.copyIds) || !sameArray(front.copyIds, copies) ||
        artTiles.length !== 1 || !frozenRecord(artTile) || artTile.editGroupId !== row.editGroupId ||
        artCopies.some((copy) => copy.editGroupId !== row.editGroupId) ||
        !sameArray(artCopies.map(({ copyId }) => copyId), copies) ||
        (uploadOnly ? archived || artTile.base !== null ||
          artTile.foreground?.attachmentId !== row.group.imageRow.foreground.attachmentId :
          !frozenRecord(artTile.base) || artTile.base.artworkId !== row.artworkId ||
          row.imageRow.base?.artworkId !== row.artworkId ||
          !originalId(artTile.base.attachmentId) || row.imageRow.base.attachmentId !== artTile.base.attachmentId)) {
      refuse('restore-catalog-original-owner', row, 'images');
    }
    const marked = row.imageRow.base?.provenance === 'catalog-converted-jpeg';
    const id = uploadOnly ? artTile.foreground.attachmentId : artTile.base.attachmentId;
    const originalRows = material.art.rows.filter((entry) => entry.id === id);
    const metadata = originalRows[0];
    if (originalRows.length !== 1 || !frozenRecord(metadata) ||
        !Number.isSafeInteger(metadata.byteLength) || metadata.byteLength <= 0 ||
        (projectVersion === 4 && typeof material.copyCatalogBase !== 'function') ||
        (marked && (projectVersion !== 4 || archived || metadata.mime !== 'image/jpeg'))) {
      refuse('restore-catalog-original-custody', row, 'images');
    }
    const locale = frame.rows.language;
    const settings = frame.rows.records.settings;
    let recovered;
    try {
      recovered = archived
        ? archivedUnresolvedModel(row, front.base, settings, locale, settingsVersion)
        : checkedOfflineCatalogBase({ source, reference, row, checkedBase: front.base,
          settings, language: locale, projectVersion: settingsVersion,
          providerTextPolicy: providerTextGroups.has(row.editGroupId) ? 'recorded' : undefined });
    } catch (error) {
      assertCurrent();
      throw error;
    }
    assertCurrent();
    const { result, currentBase, baseModel, composition, ordinaryOriginal } = recovered;
    const card = archived ? recovered.cardJson : result.cardJson;

    const assertTileCurrent = () => {
      assertCurrent();
      if ((!archived && !source.isCurrent()) || frame.rows.tiles[i] !== row || material.fronts[i] !== front ||
          !material.art.plan.tiles.includes(artTile) || !material.art.rows.includes(metadata)) {
        throw new ProjectError('changed');
      }
    };
    const copySelected = async () => {
      assertTileCurrent();
      const retained = projectVersion === 4 && !uploadOnly
        ? material.copyCatalogBase(row, front, marked ? row.imageRow.base.provenance : null)
        : material.copyOriginal(id);
      if (!(retained instanceof Uint8Array) || retained.byteLength !== metadata.byteLength) {
        refuse('restore-catalog-original-custody', row, 'images');
      }
      const bytes = new Uint8Array(retained);
      let checked;
      try {
        checked = probeImage(bytes);
        if (await attachmentIdOf(bytes) !== id) refuse('restore-catalog-original-digest', row, 'images');
      } catch (error) {
        assertTileCurrent();
        if (error instanceof ProjectError && error.code === 'binding-unavailable') throw error;
        refuse('restore-catalog-original-custody', row, 'images');
      }
      assertTileCurrent();
      if (checked.mime !== metadata.mime || checked.widthPx !== metadata.widthPx || checked.heightPx !== metadata.heightPx) {
        refuse('restore-catalog-original-metadata', row, 'images');
      }
      return bytes;
    };
    // Validate the independently retained original before exposing any
    // editable source. A caller may obtain an independent verified copy
    // through the same current owner while installing its actual artwork.
    await copySelected();
    assertTileCurrent();
    // Carry the already verified English wording so a later online check
    // can recognize an English fallback without reading another companion.
    const installedCard = archived ? null : source.lookup({ canonicalId: row.canonicalId, artworkId: row.artworkId }).cardJson;
    const installedText = installedCard && Object.freeze({ name: installedCard.name,
      desc: currentBase.isPendulum ? installedCard.monster_desc : installedCard.desc,
      pendDesc: currentBase.isPendulum ? installedCard.pend_desc : '' });
    return Object.freeze({
      frame, operation, material, row, front, cardJson: card,
      artIndex: archived ? 0 : result.artIndex, artworkId: row.artworkId,
      textLocale: archived ? recovered.textLocale : result.textLocale,
      localeProvenance: archived ? recovered.localeProvenance : result.localeProvenance,
      provenance: archived ? null : result.provenance,
      ...(archived ? { unresolvedCatalogSource: recovered.unresolvedCatalogSource } : {}),
      lang: locale, magic: settings.useMagicWording, showNormal: settings.showNormal,
      currentBase, baseModel, composition, installedText,
      printedSource: Object.freeze({ sourceId: null, sourcePrintedOriginal: null, setNumber: row.settingsRow.setNumber }),
      ordinaryOriginal, assertCurrent: assertTileCurrent,
      ...(uploadOnly ? { uploadOnly: true } : marked ? { convertedRow: metadata, copyConverted: copySelected }
        : { originalRow: metadata, copyOriginal: copySelected }),
    });
  }

  return Object.freeze({ frame, operation, material, reference, assertCurrent, prepareTile });
}
