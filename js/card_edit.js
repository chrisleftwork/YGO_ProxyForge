/**
 * Card edit dialog (✎ on each card) with a live preview: text, the card's composition (frame style,
 * border, Attribute, Level/Rank, Pendulum Scales, Link markers and Rating, the Spell/Trap icon,
 * ATK/DEF: see js/composition_controls.js) and the card's own choice of the edition, set code,
 * passcode and watermark text the sidebar sets for every card.
 *
 * Edits are kept per edit group (C01 editGroupId, see editKeyOf) as one record: the text fields that
 * differ from the generated model, and `composition`, the sparse C05 overrides (explicit choices,
 * dormant ones included: see js/model.js). They apply to every copy in the group: the preview grid,
 * the browser PDF and the server PDF all render item.model. Fields that were not edited still follow
 * errata and language changes. Each field has its own Reset, which puts that field back in the
 * draft (Save applies it); "Reset all edits" removes the text and composition edits on the group.
 * A checked artwork opening keeps its own draft and submits it with Save in the same revision.
 *
 * The dialog edits a draft: Cancel, ×, Escape or a click outside discard it, Save commits it as one
 * revision. A split copy (✂, P02) opens with a transaction: its Save commits the split and its edits
 * together, its dismissal discards both, and Reset all only resets the draft (F6).
 *
 * Custom cards (js/custom_card.js) open in the card creator's mode: a card type picker under the
 * preview switches the frame, the fields and the type line slots' words, and edits are stored
 * against that type's defaults. Beside the picker, the card's artwork can be uploaded or reset; Save
 * makes it the card's own.
 */

import { t, translateRace, translateSubtype, MONSTER_RACES } from './i18n.js';
import { renderEditorCard, releaseEditorTextLayer, fitApprovalLayout, fitApprovals, usesEffectSyntax } from './renderer.js';
import { NAME_PATTERNS, NAME_PRESETS, NAME_FONTS, PENDULUM_SIZES,
  normalizeEditionChoice, resolveEdition, parseEffectText, OrdinaryTextUnavailable } from './typography.js';
import { mountNameStyleControls, mountPendulumSizeControl } from './typography_controls.js';
import {
  ASSET_MODE_STANDARD,
  AssetSourceError,
  resolveSource,
  sourceUrl,
  variantFor,
  sourceGeneration,
  retryAssetSources,
  releaseObjectUrl,
} from './assets.js';
import { CUSTOM_CARD_TYPES, isCustomCard, mapCustomCardToRenderModel } from './custom_card.js';
import {
  COMPOSITION_FIELDS,
  COMPOSITION_TYPE_KEYS,
  LINK_MARKER_ORDER,
  LINK_UNIT_KEYS,
  CompositionError,
  applyComposition,
  artRect,
  compositionBase,
  compositionFieldApplies,
  compositionAndTitleSources,
  validateCompositionModel,
  validateCompositionRow,
  validateCompositionValue,
  validateLinkUnit,
} from './model.js';
import { FRAME_STYLE_LABELS, createCompositionDraft, mountCompositionControls } from './composition_controls.js';
import { createArtEditor } from './art_editor.js';
import { ART_ACCEPT, artFailureKey, captureUploadBlob } from './art_sources.js';
import { ArtStateError } from './art_placement.js';

// The type line slots after the Type, in print order. A slot without a label key is named by
// its own words. "Dark Synchro" has no translation, so it stays in English. In the card creator a
// slot offers only the words its card type prints (`prints`): the type's own Summon, Pendulum on
// Pendulum types, Normal on Normal types and the Token (which prints as a Normal monster), and
// Effect and the Abilities on the others.
const TYPE_SLOTS = [
  {
    label: 'editTypeSlotSummon',
    words: ['Ritual', 'Fusion', 'Synchro', 'Xyz', 'Link', 'Dark Synchro'],
    // "Xyz" goes with the xyz and pendulum-xyz frames, "Dark Synchro" with dark-synchro
    prints: (word, b) => word.toLowerCase().replace(' ', '-') === b.frameType.replace(/^pendulum-/, ''),
  },
  { words: ['Pendulum'], prints: (word, b) => isPendulum(b) },
  {
    label: 'editTypeSlotAbility',
    words: ['Flip', 'Gemini', 'Spirit', 'Toon', 'Union'],
    prints: (word, b) => !printsNormal(b),
  },
  { words: ['Tuner'], prints: () => true },
  { words: ['Effect', 'Normal'], prints: (word, b) => (word === 'Normal') === printsNormal(b) },
];

const isMonster = (b) => b.cardCategory === 'monster';
const isPendulum = (b) => Boolean(b.isPendulum);
const printsNormal = (b) => b.isNormalMonster || b.frameType === 'token';

// The dialog's composition fields (data-edit-field ids), each shown, checked and reset by the
// composition controls (js/composition_controls.js); the Link markers and Rating are one unit
const COMPOSITION_FIELD_IDS = [
  'frameStyle',
  'border',
  'attribute',
  'level',
  'levelSide',
  'pendScale',
  'linkArrows',
  'linkRating',
  'spellTrapIcon',
  'atk',
  'def',
];

// { overrides: Map<editGroupId, object>, getLang(), getWatermark(), getCardText(), getMagicWording(),
//   getShowNormal(), getAssetMode(), onLosslessError(err, assetMode), keepFitApprovals(...),
//   prepareEditSave?(submission), onChange(editGroupId), getEditScope?(item) }
let host = null;
const dom = {};
let editingItem = null;
let editingDeckInstance = null;
// Counts the openings of the dialog: what an earlier one asked for is left behind, even when the
// same card is opened again (see stillOpen)
let openings = 0;
let openRequests = 0;
let inputSelectionFrame = null;
// The split copy's transaction (P02, C01 split) while the dialog edits one, else null:
// { pending, overrides: Map, commit(edits) -> Promise<boolean>, discard() }
let transaction = null;
// The composition draft and its controls while the dialog is open: { draft, ui, lang }
let composition = null;
// C06 raw own-key choices for this opening only. Save merges them back into the
// group's single combined edit record; closing the dialog discards the draft.
const CHECKED_MANUAL_KEYS = Object.freeze(['name', 'typeLine', 'desc', 'pendDesc']);
let manualDraft = null;
// Sparse C08 choices belong to the same opening as the literal text and art.
const NAME_STYLE_CHOICES = {
  namePreset: NAME_PRESETS, namePattern: NAME_PATTERNS, nameFont: NAME_FONTS, nameOutline: [false, true],
};
const SHRINK_KEYS = ['descShrink', 'pendDescShrink'];
const STORED_TYPOGRAPHY_KEYS = [...Object.keys(NAME_STYLE_CHOICES), 'pendulumSize',
  'descSyntax', 'pendDescSyntax', 'editionCustom', ...SHRINK_KEYS];
let typographyDraft = null;
let nameStyleControls = null;
let pendulumSizeControl = null;
let effectSyntaxControls = [];
const EFFECT_BOXES = ['desc', 'pendDesc'];
let checkedPreview = null;
// Counts the changes to the draft, so a preview, error or fit of an older draft never shows
let draftRevision = 0;
// A Save under way: a second Save (a double press) adds nothing
let saving = false;
// One persistent P07 view, with a separately qualified source for each dialog opening.
let artEditor = null;
let artOpening = null;
let artCleanupFailure = null;
// Card creator mode, for a custom card (null otherwise): { context, onCreate, commitCopy,
// type, bases (the default model of every type), lastShown (field
// id -> the type that last showed it), savedTypeLine and userTypeLine (the type line as saved
// and as the user last left it, each { line, type } with the type it was made on), values (every
// text field's value, hidden ones included), untouched (what the text fields would hold had the
// user not touched them since the dialog opened: their Reset values), art (the artwork Save gives
// the card: its custom art, a photo picked here, or null for the blank one or the artwork its card
// data holds), artIndex (which of the card data's artworks Save gives the card) }
let custom = null;
// The generated model a deck card's form was last filled from (see rebaseForm); null in the card
// creator and while the dialog is closed
let formBase = null;
// The card's choices for text that does not fit its box, as the buttons under the box set them
// (see fitField): <box>Shrink (true or null) and <box>Accepted (the choices to print it without
// its last lines, see fitApproval in js/renderer.js, or null)
const fitChoices = {};
// The latest measurement of the preview's boxes (see showTextFit), by box key
let lastFit = {};

/**
 * Value of a model field as the dialog sees it.
 */
function modelValue(model, key) {
  return model[key] ?? null;
}

// Text boxes turn the API's "\r\n" line breaks into "\n", so those alone are not an edit
const asText = (v) => String(v ?? '').replace(/\r\n?/g, '\n');

function sameValue(a, b) {
  return asText(a) === asText(b);
}

/**
 * The field of a text chosen in the sidebar (see applyCardText): "As in the sidebar" stores
 * nothing; any other choice is the card's own, with its text for Custom text.
 */
function cardTextField(key, applies) {
  const choiceKey = `${key}Choice`;
  const customKey = `${key}Custom`;
  return {
    id: key,
    keys: [choiceKey, customKey],
    applies,
    read: () => {
      const choice = dom[choiceKey].value;
      // C08 retains the literal custom edition while a different choice prints.
      const custom = key === 'edition' && Object.hasOwn(typographyDraft ?? {}, customKey)
        ? typographyDraft[customKey] : dom[customKey].value;
      return { [choiceKey]: choice, [customKey]: key === 'edition' || choice === 'custom' ? custom : '' };
    },
    write: (v) => {
      dom[choiceKey].value = v[choiceKey] ?? '';
      dom[customKey].value = v[customKey] ?? '';
      syncCardTextCustom(key);
    },
  };
}

/**
 * The choices for text that loses lines in a box ('desc' or 'pendDesc', see measureCardText in
 * js/renderer.js), stored with the card's edits: <box>Shrink tightens the box's lines, and
 * <box>Accepted prints it without the very lines it loses, for as long as the text and its layout
 * stay the ones it was chosen for: once a Save changes them, even back, it asks again (see
 * keepFitApprovals in js/app.js). They have no form control: the buttons under the box set them.
 */
function fitField(box, applies) {
  const keys = [`${box}Shrink`, `${box}Accepted`];
  return {
    id: `${box}Fit`,
    keys,
    applies,
    read: () => Object.fromEntries(keys.map((k) => [k, fitChoices[k] ?? null])),
    write: (v) => {
      for (const k of keys) fitChoices[k] = v[k] ?? null;
    },
  };
}

/**
 * Every text field: which cards print it (from the generated model), the model keys it sets, and
 * how it reads from / writes to the form. The composition fields are the draft's (see
 * js/composition_controls.js).
 */
const FIELDS = [
  {
    id: 'name',
    keys: ['name'],
    applies: () => true,
    read: () => ({ name: dom.name.value }),
    write: (v) => {
      dom.name.value = v.name ?? '';
    },
  },
  {
    // Monster/Skill type line, or the "[ Spell Card ]" header; non-monster Tokens print neither
    id: 'typeLine',
    keys: ['typeLine'],
    applies: (b) => b.cardCategory !== 'token',
    read: () => ({ typeLine: dom.typeLine.value }),
    write: (v) => {
      dom.typeLine.value = v.typeLine ?? '';
      fillTypeSlots();
    },
  },
  {
    id: 'pendDesc',
    keys: ['pendDesc'],
    applies: isPendulum,
    read: () => ({ pendDesc: dom.pendDesc.value }),
    write: (v) => {
      dom.pendDesc.value = v.pendDesc ?? '';
    },
  },
  {
    id: 'desc',
    keys: ['desc'],
    applies: () => true,
    read: () => ({ desc: dom.desc.value }),
    write: (v) => {
      dom.desc.value = v.desc ?? '';
    },
  },
  fitField('pendDesc', isPendulum),
  fitField('desc', () => true),
  cardTextField('edition', () => true),
  cardTextField('setCode', () => true),
  // Skill cards print no passcode
  cardTextField('passcode', (b) => b.cardCategory !== 'skill'),
  cardTextField('watermarkText', () => true),
];

/**
 * Applies a group's stored edits to a freshly generated model: its text edits, then its C05
 * composition as the active projection only (a dormant choice never reaches the picture, the fit
 * or the asset requests; see applyComposition in js/model.js). The localized Attribute label
 * follows an edited Attribute. Mutates and returns model.
 * @param {object} model the generated CardRenderModel
 * @param {object | undefined} edits the group's record: text keys and `composition`
 * @param {string} lang
 * @param {{ magicWording?: boolean }} [opts]
 */
export function applyCardEdits(model, edits, lang, { magicWording = false } = {}) {
  const base = compositionBase(model);
  const compositionEdits = storedComposition(model, edits);
  for (const [key, value] of Object.entries(edits ?? {})) {
    // Composition keys only ever come from `composition`, through the projection
    if (key === 'composition' || COMPOSITION_FIELDS.includes(key)) continue;
    model[key] = value;
  }
  return applyComposition(model, base, compositionEdits, { lang, magicWording });
}

/** Normalize pre-C05 flat runtime edit records before projecting or opening an editor. */
function storedComposition(model, edits) {
  if (edits?.composition) return edits.composition;
  const keys = COMPOSITION_FIELDS.filter((key) => Object.hasOwn(edits ?? {}, key));
  if (!keys.length) return {};
  const values = compositionBase({ ...model, ...edits });
  const out = Object.fromEntries(keys.filter((key) => !LINK_UNIT_KEYS.includes(key)).map((key) => [key, values[key]]));
  if (keys.some((key) => LINK_UNIT_KEYS.includes(key)) && values.frameType === 'link') {
    for (const key of LINK_UNIT_KEYS) out[key] = values[key];
  }
  return out;
}

/**
 * Capture C05 from the caller's accepted, pre-edit mapper result and the same
 * group's committed combined edit record. Pass undefined explicitly for a
 * checked absent edit-map entry. The caller owns publication and generation
 * currency. The returned row and marker arrays belong to the caller.
 */
export function captureCompositionRow(editGroupId, generatedModel, committedEdits) {
  if (typeof editGroupId !== 'string' || editGroupId === '') throw new CompositionError('editGroupId', 'type');
  if (!isCheckedEditRecord(generatedModel)) throw new CompositionError('model', 'type');
  if (arguments.length < 3 || (committedEdits !== undefined && !isCheckedEditRecord(committedEdits))) {
    throw new CompositionError('overrides', 'type');
  }
  const edits = committedEdits ?? {};
  for (const key of COMPOSITION_TYPE_KEYS) {
    if (Object.hasOwn(edits, key)) throw new CompositionError(key, 'unknown-key');
  }
  const nested = Object.hasOwn(edits, 'composition');
  if (nested && !isCheckedEditRecord(edits.composition)) throw new CompositionError('overrides', 'type');

  // The real mappers provide these fields, including explicit nulls for
  // absent values. Legacy Pendulum models have one shared scale.
  for (const key of [...COMPOSITION_TYPE_KEYS, 'attribute', 'level', 'atk', 'def',
    'spellTrapIcon', 'linkArrows', 'linkRating']) {
    if (!Object.hasOwn(generatedModel, key) || generatedModel[key] === undefined ||
        (COMPOSITION_TYPE_KEYS.includes(key) && generatedModel[key] === null)) {
      throw new CompositionError(key, 'unavailable');
    }
  }
  for (const key of ['pendScaleLeft', 'pendScaleRight']) {
    if (!Object.hasOwn(generatedModel, key) && !Object.hasOwn(generatedModel, 'pendScale')) {
      throw new CompositionError(key, 'unavailable');
    }
  }
  if (generatedModel.frameType === 'dark-synchro' &&
      (!Object.hasOwn(generatedModel, 'levelSide') || generatedModel.levelSide == null)) {
    throw new CompositionError('levelSide', 'unavailable');
  }
  if (!Array.isArray(generatedModel.linkArrows)) throw new CompositionError('linkArrows', 'type');
  if (Object.hasOwn(generatedModel, 'hiddenLinkArrows') &&
      (!Array.isArray(generatedModel.hiddenLinkArrows) || generatedModel.hiddenLinkArrows.length)) {
    throw new CompositionError('hiddenLinkArrows', 'range');
  }
  for (const [key, original] of [['frameStyle', 'auto'], ['border', 'normal']]) {
    if (Object.hasOwn(generatedModel, key) && generatedModel[key] !== original) {
      throw new CompositionError(key, 'range');
    }
  }

  // Validate legacy value representations before the existing projection can
  // turn bad values into defaults. These copies are for validation only.
  const generated = { ...generatedModel };
  const legacy = nested ? {} : Object.fromEntries(COMPOSITION_FIELDS
    .filter((key) => Object.hasOwn(edits, key)).map((key) => [key, edits[key]]));
  for (const input of [generated, legacy]) {
    for (const key of ['level', 'pendScale', 'pendScaleLeft', 'pendScaleRight', 'linkRating']) {
      if (!Object.hasOwn(input, key)) continue;
      if (input[key] === undefined) throw new CompositionError(key, 'type');
      if (typeof input[key] === 'string') input[key] = input[key] === '' ? null : Number(input[key].trim());
    }
    if (typeof input.attribute === 'string') input.attribute = input.attribute === '' ? null : input.attribute.toUpperCase();
    if (input.spellTrapIcon === '') input.spellTrapIcon = null;
    for (const key of ['atk', 'def']) {
      if (typeof input[key] === 'number' && Number.isFinite(input[key])) input[key] = String(input[key]);
    }
    for (const key of ['linkArrows', 'hiddenLinkArrows']) {
      // API marker order need not be canonical. Sorting retains bad codes and
      // repeats so the existing validators can still reject them.
      if (Array.isArray(input[key])) {
        input[key] = [...input[key]].sort((a, b) => LINK_MARKER_ORDER.indexOf(a) - LINK_MARKER_ORDER.indexOf(b));
      }
    }
  }
  if (generated.frameType === 'link' && generated.linkRating === null) {
    throw new CompositionError('linkRating', 'type');
  }
  validateCompositionModel(generated);
  for (const [key, value] of Object.entries(legacy)) {
    const problem = validateCompositionValue(key, value);
    if (problem) throw new CompositionError(problem.field, problem.reason);
  }
  // The old flat format did not store hidden markers. Do not let the legacy
  // projection discard an explicit hidden choice.
  if (Object.hasOwn(legacy, 'hiddenLinkArrows') && legacy.hiddenLinkArrows.length) {
    throw new CompositionError('hiddenLinkArrows', 'range');
  }
  // An arrows-only flat edit may use the existing legacy rating completion.
  // An explicit rating must be valid with the actual lit list before projection.
  if (Object.hasOwn(legacy, 'linkRating')) {
    const [problem] = validateLinkUnit({
      linkArrows: Object.hasOwn(legacy, 'linkArrows') ? legacy.linkArrows : generated.linkArrows,
      hiddenLinkArrows: [],
      linkRating: legacy.linkRating,
    });
    if (problem) throw new CompositionError(problem.field, problem.reason);
  }

  const row = {
    editGroupId,
    base: compositionBase(generatedModel),
    overrides: Object.fromEntries(Object.entries(storedComposition(generatedModel, edits))
      .map(([key, value]) => [key, Array.isArray(value) ? [...value] : value])),
  };
  const [problem] = validateCompositionRow(row);
  if (problem) throw new CompositionError(problem.field, problem.reason);
  return row;
}

// Model keys of the texts beside the card text box that are chosen rather than typed. The choice
// for a key is stored as `<key>Choice`, and the text of a Custom choice as `<key>Custom`.
const CARD_TEXT_KEYS = ['edition', 'setCode', 'passcode', 'watermarkText'];

/**
 * Sets the edition, set code, passcode and watermark text a model prints from the choices for
 * them: the sidebar's, with the card's own (in its edits) laid over them. Original keeps the
 * model's own, None and Hidden print nothing, Custom prints its text, and any other choice (a
 * standard edition) prints itself. Without a choice (the sidebar has none for the watermark) the
 * model keeps its own; a model without watermarkText prints the global watermark text. An edition
 * chosen as Custom text is marked editionIsCustom, so it prints as typed even when it reads like a
 * standard one.
 */
export function applyCardText(model, sidebar, edits = {}) {
  for (const key of CARD_TEXT_KEYS) {
    const choices = edits[`${key}Choice`] ? edits : sidebar;
    const choice = choices[`${key}Choice`];
    if (!choice || choice === 'original') continue;
    model[key] =
      choice === 'custom' ? (choices[`${key}Custom`] ?? '') : choice === 'none' || choice === 'hidden' ? '' : choice;
    if (key === 'edition' && choice === 'custom') model.editionIsCustom = true;
    else if (key === 'edition') delete model.editionIsCustom;
  }
  return model;
}

// Each opening owns its Undo and Redo stacks. History never contains a live document,
// a prospective reservation or a renderer. The artwork editor retains only
// the sources needed to reproduce a step, independently of the current type.
let workspace = null;

function syncEditHistory(artBlocked) {
  // Neither direction can cancel intake or consume a step while the
  // current artwork source is being renewed.
  const busy = !workspace || workspace.restoring || saving || custom?.prospective?.pending ||
    custom?.upload || (artOpening?.ready &&
      ['pending', 'stale'].includes(artBlocked === undefined ? artEditor.blocked() : artBlocked));
  dom.undo.disabled = Boolean(busy || !workspace.undo.length);
  dom.redo.disabled = Boolean(busy || !workspace.redo.length);
}

function releaseStep(step) {
  if (step.art) artEditor.releaseSnapshot(step.art);
  const url = step.custom?.art;
  if (!url || url === custom?.art || url === editingItem?.customArtUrl) return;
  const usesUrl = (entry) => entry.custom?.art === url;
  if (!workspace?.undo.some(usesUrl) && !workspace?.redo.some(usesUrl)) releaseObjectUrl(url);
}

function clearSteps(stack) {
  while (stack.length) releaseStep(stack.pop());
}

function discardPendingStep(owner) {
  if (owner.pendingStep) releaseStep(owner.pendingStep);
  owner.pendingStep = null;
}

function snapshotEdit(owner) {
  return {
    fields: owner.fields,
    base: formBase,
    manual: { ...manualDraft },
    typography: { ...typographyDraft },
    fit: { ...fitChoices },
    composition: composition.draft.snapshot(),
    custom: custom && {
      type: custom.type, artIndex: custom.artIndex, art: custom.art, bases: { ...custom.bases },
      lastShown: { ...custom.lastShown }, values: { ...custom.values }, untouched: { ...custom.untouched },
      savedTypeLine: { ...custom.savedTypeLine }, userTypeLine: { ...custom.userTypeLine },
      untouchedManual: { ...custom.untouchedManual },
    },
    art: artOpening?.ready && artEditor.open ? artEditor.snapshot() : null,
  };
}

function recordEdit(owner, step, group = null) {
  owner.undo.push(step);
  clearSteps(owner.redo);
  owner.group = group;
  owner.time = performance.now();
  if (owner.undo.length > 100) releaseStep(owner.undo.shift());
  syncEditHistory();
}

function rememberChange(group = null) {
  const owner = workspace;
  if (!owner || owner.restoring || custom?.prospective?.pending || saving ||
      !composition || !owner.fields || !stillOpen(openings)) return;
  const now = performance.now();
  if (group && owner.group === group && now - owner.time < 800) {
    owner.time = now;
    return;
  }
  recordEdit(owner, snapshotEdit(owner), group);
}

async function restoreEdit(direction) {
  const owner = workspace;
  syncEditHistory();
  if (!owner || dom[direction].disabled || !stillOpen(openings)) return;
  const source = owner[direction];
  const destination = direction === 'undo' ? owner.redo : owner.undo;
  const step = source.at(-1);
  owner.group = null;
  owner.restoring = true;
  try {
    // Retain the current pictures before a type switch can retire their source.
    // Publish this step only after the entire restore succeeds.
    owner.pendingStep = snapshotEdit(owner);
    syncEditHistory();
    if (custom?.prospective) {
      const { type, artIndex } = step.custom;
      // Recreate a live proposal. A past descriptor can never authorize Save.
      const cycle = artIndex !== custom.artIndex;
      if (cycle || type !== custom.type || !artOpening?.ready) {
        await switchProspectiveType(type, cycle ? artIndex : null);
        if (owner !== workspace || !artOpening?.ready || custom.type !== type || custom.artIndex !== artIndex) return;
      }
    }
    if (step.art && artEditor.restore(step.art) === false) {
      setArtNotice(dom.saveNotice, 'artEditorUnavailable');
      return;
    }
    if (custom) {
      const activeBase = dialogBase();
      Object.assign(custom, step.custom);
      if (custom.prospective) custom.bases[custom.type] = activeBase;
      selectCustomType(custom.type);
      dom.artResetBtn.hidden = !custom.art || Boolean(artOpening);
      syncArtSwitch();
      if (artOpening && !custom.prospective?.tx.loadArtChoice) dom.artSwitch.hidden = true;
    }
    const base = dialogBase();
    manualDraft = step.manual;
    typographyDraft = step.typography;
    showFieldsFor(base, host.getLang());
    // Generated fields can change behind the editor (e.g. late Token stats).
    // Keep following them unless this step had an explicit user value.
    const fields = { ...step.fields };
    if (step.base && step.base !== base) {
      for (const field of FIELDS) {
        if (!field.applies(base) || Object.hasOwn(step.manual, field.id)) continue;
        if (!field.applies(step.base) || field.keys.every((key) => sameValue(fields[key], step.base[key]))) {
          Object.assign(fields, fieldValues(base, field));
        }
      }
    }
    writeForm(base, fields);
    Object.assign(fitChoices, step.fit);
    composition.draft.rebase(compositionBase(base));
    composition.draft.restore(step.composition);
    composition.ui.render();
    syncRows();
    mountDialogTypography(host.getLang());
    invalidateTextFit();
    refreshEditState();
    if (workspace !== owner || !stillOpen(openings)) return;
    destination.push(owner.pendingStep);
    owner.pendingStep = null;
    releaseStep(source.pop());
  } catch (error) {
    console.warn('[CardEdit] Could not restore edit:', error);
    if (workspace === owner) setArtNotice(dom.saveNotice, 'artEditorUnavailable');
  } finally {
    discardPendingStep(owner);
    owner.restoring = false;
    syncEditHistory();
  }
}

function selectEditorPanel(artwork) {
  dom.detailsTab.setAttribute('aria-pressed', String(!artwork));
  dom.artworkTab.setAttribute('aria-pressed', String(artwork));
  // Composition uses [hidden] to distinguish fields a card cannot print
  // from those on the other tab. Tabs never change which fields are valid.
  dom.details.classList.toggle('is-away', artwork);
  dom.artwork.hidden = !artwork;
  if (workspace) workspace.group = null;
}

function openWorkspace() {
  const sidebar = document.querySelector('.sidebar');
  const opener = document.activeElement;
  workspace = { opener, x: window.scrollX, y: window.scrollY, undo: [], redo: [], locked: [] };
  for (const section of dom.details.querySelectorAll(':scope > details')) section.open = true;
  selectEditorPanel(false);
  syncEditHistory();
  for (const node of [sidebar, ...dom.modal.parentElement.children]) {
    if (!node || node === dom.modal || node.inert) continue;
    workspace.locked.push(node);
    node.inert = true;
  }
  dom.modal.parentElement.classList.add('editing-card');
  dom.modal.show();
  dom.modal.scrollIntoView({ block: 'start', behavior: 'instant' });
  dom.details.scrollTop = dom.artwork.scrollTop = dom.previewRail.scrollTop = 0;
  dom.form.scrollTop = 0;
  dom.form.querySelector('.card-edit-layout').scrollTop = 0;
  dom.detailsTab.focus({ preventScroll: true });
}

function releaseWorkspace() {
  if (!workspace) return;
  const { opener, x, y, undo, redo, locked } = workspace;
  clearSteps(undo);
  clearSteps(redo);
  discardPendingStep(workspace);
  workspace = null;
  dom.modal.parentElement.classList.remove('editing-card');
  for (const node of locked) node.inert = false;
  if (opener?.isConnected) opener.focus({ preventScroll: true });
  window.scrollTo({ left: x, top: y, behavior: 'instant' });
}

function wireWorkspace() {
  dom.detailsTab.addEventListener('click', () => selectEditorPanel(false));
  dom.artworkTab.addEventListener('click', () => selectEditorPanel(true));
  dom.cutoutBtn?.addEventListener('click', async () => {
    const item = editingItem;
    const owner = workspace;
    try {
      const opening = currentCutoutOpening(item);
      if (!opening) throw new ArtStateError('unavailable');
      setArtNotice(dom.artCommitNotice, null);
      const opened = await host.openCutout({
        item, opening, invoker: dom.cutoutBtn, anchor: dom.preview,
        entry: custom?.context === 'copy' ? 'duplicate' : custom ? 'custom' : 'edit',
      });
      if (opened === false && workspace === owner) setArtNotice(dom.artCommitNotice, 'artEditorUnavailable');
    } catch {
      if (owner === workspace && editingItem === item) setArtNotice(dom.artCommitNotice, 'artEditorUnavailable');
    }
  });
  dom.undo.addEventListener('click', () => restoreEdit('undo'));
  dom.redo.addEventListener('click', () => restoreEdit('redo'));
  dom.form.addEventListener('focusout', () => { if (workspace) workspace.group = null; });
  dom.form.addEventListener('pointerdown', () => { if (workspace) workspace.group = null; }, true);
  dom.form.addEventListener('invalid', (event) => {
    if (!dom.details.contains(event.target)) return;
    selectEditorPanel(false);
    const section = event.target.closest('details');
    if (section) section.open = true;
  }, true);
  dom.details.addEventListener('input', ({ target }) => {
    if (dom.nameStyle.contains(target) || dom.pendulumSize.contains(target) ||
        target.closest('[data-effect-syntax], [data-text-outline]')) return;
    rememberChange(target.matches('textarea, input[type="text"], input[type="number"]') ? target : null);
  }, true);
  dom.details.addEventListener('click', ({ target }) => {
    if (target.closest('[data-arrow], [data-hide-arrow]')) rememberChange();
  }, true);
  document.addEventListener('keydown', (event) => {
    if (event.key !== 'Escape' || event.defaultPrevented || event.isComposing ||
        !dom.modal.open || document.querySelector('dialog:modal') || (custom?.prospective && saving)) return;
    event.preventDefault();
    closeDialog('dismiss');
  });
}

function baseOf(item) {
  return item.baseModel || item.model;
}

// The model the form's edits are made against: the generated one, or the custom card type's defaults
function dialogBase() {
  return custom ? custom.bases[custom.type] : baseOf(editingItem);
}

// What each text field's Reset puts back
function untouchedValues() {
  return custom ? custom.untouched : dialogBase();
}

/**
 * The key a tile's edits are kept under: its C01 edit group (copies that share edits share it; a
 * split copy has its own). A card from before edit groups falls back to its card ID.
 */
export function editKeyOf(item) {
  return item.editKey ?? String(item.cardJson.id);
}

// Where the open dialog's group keeps its edits: a split's staged map until Save, else the deck's
function editStore() {
  return transaction?.overrides ?? host.overrides;
}

function fieldValues(model, field) {
  return Object.fromEntries(field.keys.map((k) => [k, modelValue(model, k)]));
}

function readForm(base) {
  const values = {};
  for (const field of FIELDS) {
    if (field.applies(base)) Object.assign(values, field.read(base));
  }
  return values;
}

function writeForm(base, values) {
  for (const field of FIELDS) {
    if (field.applies(base)) field.write(fieldValues(values, field));
  }
}

/**
 * Active text choices for the preview and form rebase. C06 uses explicit
 * presence; the other fields keep their existing value comparison. Creating
 * a custom copy also starts from the source content explicitly supplied by
 * the copy action, even for fields the source group had never edited.
 */
function collectEdits(base, values) {
  const edits = {};
  for (const field of FIELDS) {
    if (!field.applies(base)) continue;
    for (const key of field.keys) {
      if (CHECKED_MANUAL_KEYS.includes(key)) {
        if (Object.hasOwn(manualDraft, key)) edits[key] = manualDraft[key];
        else if (custom?.context === 'copy' && !sameValue(values[key], modelValue(base, key))) {
          edits[key] = values[key];
        }
        continue;
      }
      if (!sameValue(values[key], modelValue(base, key))) edits[key] = values[key];
    }
  }
  return edits;
}

function draftEdits(base) {
  const choices = { ...typographyDraft };
  // The UI's shrink choice survives a type change that hides its effect box.
  for (const key of SHRINK_KEYS) {
    const choice = fitChoices[key];
    if (typeof choice === 'boolean' && (Object.hasOwn(choices, key) || choice !== base[key])) {
      choices[key] = choice;
    } else {
      delete choices[key];
    }
  }
  return { ...collectEdits(base, readForm(base)), ...choices };
}

/**
 * The record Save stores for the group: the text edits and, when the draft holds any choice, its
 * C05 overrides (valid values, dormant ones included).
 */
function editRecord(base) {
  // The rendered fields omit dormant ones; the committed C06 record must not.
  const record = { ...draftEdits(base), ...manualDraft };
  // Skill hides the passcode control and skips its paint. Save the last
  // active choice so another type can show and edit it again after Open.
  if (base.cardCategory === 'skill' && custom?.values.passcodeChoice) {
    record.passcodeChoice = custom.values.passcodeChoice;
    if (record.passcodeChoice === 'custom') record.passcodeCustom = custom.values.passcodeCustom ?? '';
  }
  const overrides = composition.draft.commit();
  if (Object.keys(overrides).length > 0) record.composition = overrides;
  return record;
}

// The fields whose controls showFieldsFor builds again
const REBUILT_FIELDS = new Set(['typeLine']);

/**
 * A deck card's tile can be drawn again while its dialog is open, from a new generated model (the
 * Token stats arrive, the language changes). The form then takes the new model's values in every
 * text field it had left as generated, and keeps the rest: what was changed here and the card's own
 * edits. The composition draft keeps its explicit choices and follows the new generated values
 * elsewhere (rebase). Save then stores only those edits, and the preview shows what Save will
 * print. A custom card's defaults do not change while its dialog is open.
 */
function rebaseForm() {
  const item = editingItem;
  if (!item) return;
  const lang = host.getLang();
  if (composition && composition.lang !== lang) {
    composition.lang = lang;
    composition.ui.setLanguage(lang);
    mountDialogTypography(lang);
    showHeading(lang);
    showScope(item, lang);
    if (artOpening?.ready) artEditor.retranslate();
  }
  if (custom || !formBase) return;
  const base = baseOf(item);
  if (base === formBase) return;
  // The tile drawn again from the same model (other card images, say): nothing to take, so the
  // fields, their pickers and the focus stay as they are
  if (JSON.stringify(base) === JSON.stringify(formBase)) {
    formBase = base;
    return;
  }
  const edits = collectEdits(formBase, readForm(formBase));
  const shown = { ...base, ...edits };
  const manualShown = { ...base, ...manualDraft };
  const tile = item.model || base;
  // Rebuilds the type slots, which drops what they hold, so the type line is written again. So is
  // every other field, unless it holds an edit that already reads as it should: typed text stays
  // as typed.
  showFieldsFor(base, lang);
  for (const field of FIELDS) {
    if (!field.applies(base)) continue;
    const was = field.applies(formBase);
    const values = fieldValues(CHECKED_MANUAL_KEYS.includes(field.id) ? manualShown : (was ? shown : tile), field);
    const read = field.read(base);
    const kept =
      was &&
      !REBUILT_FIELDS.has(field.id) &&
      field.keys.some((k) => k in edits) &&
      field.keys.every((k) => sameValue(read[k], values[k]));
    if (!kept) field.write(values);
  }
  composition.draft.rebase(compositionBase(base));
  composition.ui.render();
  formBase = base;
}

/**
 * Called when a deck card's tile has been drawn again: an open dialog for it takes the new
 * generated model (see rebaseForm).
 */
export function refreshCardEditDialog(item) {
  if (item === editingItem) refreshEditState();
}

function fieldEl(id) {
  return dom.form.querySelector(`[data-edit-field="${id}"]`);
}

// A text box for Custom text shows only while Custom text is chosen
function syncCardTextCustom(key) {
  dom[`${key}Custom`].hidden = dom[`${key}Choice`].value !== 'custom';
}

// Each slot's words in the language: all of them, or in the card creator those its card type prints
function slotWordsFor(base, lang) {
  return TYPE_SLOTS.map(({ words, prints }) =>
    (custom ? words.filter((word) => prints(word, base)) : words).map((word) => translateSubtype(word, lang))
  );
}

/**
 * Fills the type slots with the language's words: Type suggestions, then each slot's options.
 * A slot with no word for the card creator's card type is left out.
 */
function buildTypeSlots(base, lang) {
  const races = Object.keys(MONSTER_RACES).map((race) => new Option(translateRace(race, lang)));
  dom.typeRaces.replaceChildren(...races);
  slotWordsFor(base, lang).forEach((words, i) => {
    const { label } = TYPE_SLOTS[i];
    const select = dom.typeSlots[i];
    select.replaceChildren(new Option(''), ...words.map((word) => new Option(word)));
    select.previousElementSibling.textContent = label ? t(lang, label) : words.join(' / ');
    select.parentElement.hidden = words.length === 0;
  });
}

// The option of a slot that matches a type line part, ignoring case
function slotOption(select, part) {
  const word = part.toLowerCase();
  return [...select.options].find((o) => o.value && o.value.toLowerCase() === word);
}

/**
 * Splits a type line into its Type and each slot's word as written, given the words each slot
 * offers. The first part is the Type unless it is a slot's word; each later part must be a word
 * of a slot after the previous part's (ignoring case). Null for a line that does not fit.
 */
function splitTypeLine(line, slotWords) {
  const inner = line.trim().replace(/^\[/, '').replace(/\]$/, '').trim();
  const parts = inner ? inner.split('/').map((p) => p.trim()) : [];
  const split = { race: '', words: slotWords.map(() => '') };
  let next = 0;
  for (const [i, part] of parts.entries()) {
    const word = part.toLowerCase();
    const slot = slotWords.findIndex((words, s) => s >= next && words.some((w) => w.toLowerCase() === word));
    if (slot >= 0) {
      split.words[slot] = part;
      next = slot + 1;
    } else if (i === 0 && part) {
      split.race = part;
    } else {
      return null;
    }
  }
  return split;
}

// A type line from its parts, bracketed and joined like a generated one; empty parts are left out
function joinTypeLine(parts) {
  const filled = parts.filter(Boolean);
  return filled.length > 0 ? `[${filled.join(' / ')}]` : '';
}

// Each slot's word as the type line text writes it (set by fillTypeSlots and composeTypeLine)
const typedSlotWords = [];

/**
 * Sets the slots from the type line text, which it never changes. A line that does not fit the
 * slots is custom: the slots are emptied and turned off. Each slot remembers its word as
 * written, so picking another slot keeps the typed spelling.
 */
function fillTypeSlots() {
  const slotWords = dom.typeSlots.map((select) => [...select.options].map((o) => o.value).filter(Boolean));
  const split = splitTypeLine(dom.typeLine.value, slotWords);
  dom.typeRace.value = split?.race ?? '';
  dom.typeSlots.forEach((select, s) => {
    const typed = split?.words[s] ?? '';
    select.value = typed ? slotOption(select, typed).value : '';
    typedSlotWords[s] = typed;
  });
  for (const el of [dom.typeRace, ...dom.typeSlots]) el.disabled = !split;
  dom.typeCustom.hidden = Boolean(split);
}

// A slot's word for the type line: as typed while the slot still holds it, else as picked
function slotWord(select, s) {
  const typed = typedSlotWords[s];
  return select.value && typed && typed.toLowerCase() === select.value.toLowerCase() ? typed : select.value;
}

// Writes the filled slots into the type line text, bracketed like a generated type line. Words
// already in the text keep their spelling; only a newly picked word takes the slot's, and the
// text then holds that spelling (picking a slot's old word again gives the slot's spelling).
function composeTypeLine() {
  const words = dom.typeSlots.map(slotWord);
  words.forEach((word, s) => {
    typedSlotWords[s] = word;
  });
  dom.typeLine.value = joinTypeLine([dom.typeRace.value.trim(), ...words]);
}

/**
 * Fills a radio-chip picker with { value, label, img } options.
 */
export function buildPicker(container, name, options) {
  container.replaceChildren(
    ...options.map(({ value, label, img }) => {
      const chip = document.createElement('label');
      chip.className = 'edit-chip';
      chip.title = label;
      const input = document.createElement('input');
      input.type = 'radio';
      input.name = name;
      input.value = value;
      chip.append(input);
      if (img) {
        const icon = document.createElement('img');
        icon.loading = 'lazy';
        // Composition assets are loaded once through C04, including source validation and Retry.
        // The independent artwork pickers keep their normal native image URLs.
        if (Object.hasOwn(PICKER_SOURCE_FAMILY, container.id)) icon.dataset.sourceUrl = img;
        else icon.src = img;
        icon.alt = '';
        chip.append(icon);
      } else {
        const blank = document.createElement('span');
        blank.className = 'edit-chip-blank';
        blank.setAttribute('aria-hidden', 'true');
        blank.textContent = '—';
        chip.append(blank);
      }
      const text = document.createElement('span');
      text.className = 'edit-chip-label';
      text.textContent = label;
      chip.append(text);
      return chip;
    })
  );
}

// Whether the dialog is still open as it was opened at `opening` (see openings): not closed, nor
// opened again since, for this card or another
function stillOpen(opening) {
  return Boolean(dom.modal.open && editingItem) && opening === openings &&
    editingDeckInstance === host.getDeckInstance?.();
}

function draftPendulumSize(base) {
  const source = Object.hasOwn(typographyDraft, 'pendulumSize') ? typographyDraft : base;
  return Object.hasOwn(source, 'pendulumSize') ? source.pendulumSize : 'large';
}

export function backgroundFrameFor(frameType) {
  if (frameType === 'legendary-stats') return 'legendary';
  if (frameType === 'token-no-stats') return 'token';
  if (frameType === 'spell-icon') return 'spell';
  if (frameType === 'trap-icon') return 'trap';
  return frameType;
}

function draftArtGeometry(model) {
  const style = composition.draft.effective().frameStyle;
  const frame = style && style !== 'auto' && model.cardCategory === 'monster' ? style : model.frameType;
  return {
    backgroundFrame: backgroundFrameFor(frame),
    normalRect: artRect({ ...model, pendulumSize: draftPendulumSize(model) }),
    isPendulum: isPendulum(model),
  };
}

function linkedMainFrameChoice(frame) {
  const base = dialogBase();
  if (Object.hasOwn(FRAME_STYLE_LABELS, frame)) {
    return base.cardCategory === 'monster' ? { frameStyle: frame } : null;
  }
  if (backgroundFrameFor(base.frameType) === frame) return { frameStyle: 'auto' };
  // A catalog card's rendering style can change. Its printed Card Type cannot.
  if (!(custom?.checkedType || custom?.prospective) || !Object.hasOwn(CUSTOM_CARD_TYPES, frame)) return null;
  return { type: frame, frameStyle: 'auto' };
}

function setLinkedFrameStyle(frameStyle) {
  if (frameStyle === undefined || composition.draft.effective().frameStyle === frameStyle) return;
  composition.draft.apply({ type: 'set', key: 'frameStyle', value: frameStyle });
  composition.ui.render();
}

function syncDraftArtBorder(bound) {
  if (bound?.ready && bound.current()) artEditor.setMainBorder(composition.draft.effective().border);
}

function syncDraftArtwork(model) {
  if (!artOpening?.ready || !artEditor.open) return;
  syncDraftArtBorder(artOpening);
  const geometry = draftArtGeometry(model);
  const key = JSON.stringify(geometry);
  if (key === artOpening.geometryKey) return;
  artEditor.setGeometry(geometry);
  artOpening.geometryKey = key;
}

function mountDialogTypography(lang) {
  nameStyleControls?.destroy();
  pendulumSizeControl?.destroy();
  for (const control of effectSyntaxControls) control.destroy();
  effectSyntaxControls = [];
  nameStyleControls = null;
  pendulumSizeControl = null;
  const request = openRequests;
  const opening = openings;
  const item = editingItem;
  const key = editKeyOf(item);
  const tx = transaction;
  const store = editStore();
  const draft = typographyDraft;
  const isCurrent = () => request === openRequests && stillOpen(opening) && editingItem === item &&
    editKeyOf(item) === key && transaction === tx && editStore() === store && typographyDraft === draft &&
    tx?.isCurrent?.() !== false && !saving && !custom?.prospective?.pending &&
    (!artOpening || artOpening.current());
  const refreshTypography = () => {
    invalidateTextFit();
    refreshEditState();
  };
  const updateSize = (field, value) => {
    if (!isCurrent()) return;
    const base = dialogBase();
    rememberChange();
    const before = draftPendulumSize(base);
    if (value === undefined) delete draft[field];
    else draft[field] = value;
    if (draftPendulumSize(base) !== before) fitChoices.pendDescAccepted = null;
    refreshTypography();
  };
  nameStyleControls = mountNameStyleControls({
    container: dom.nameStyle,
    isCurrent,
    read: () => {
      const model = { ...dialogBase(), ...draft };
      return {
        namePreset: Object.hasOwn(model, 'namePreset') ? model.namePreset : 'auto',
        namePattern: Object.hasOwn(model, 'namePattern') ? model.namePattern : 'preset',
        nameFont: Object.hasOwn(model, 'nameFont') ? model.nameFont : 'auto',
        nameOutline: model.nameOutline ?? false,
      };
    },
    onChange(field, value) {
      if (!isCurrent()) return;
      rememberChange();
      draft[field] = value;
      refreshTypography();
    },
    labels: {
      group: t(lang, 'editNameStyleGroup'),
      namePreset: t(lang, 'editNamePresetLabel'),
      namePattern: t(lang, 'qualityPartNamePattern'),
      nameFont: t(lang, 'editNameFontLabel'),
      nameOutline: t(lang, 'editNameOutlineLabel'),
      font: (value) => value === 'ocg' ? 'OCG' : t(lang, 'editNamePreset_auto'),
      reset: t(lang, 'editFieldReset'),
      preset: (value) => t(lang, `editNamePreset_${value}`),
      pattern: (value) => value.startsWith('type')
        ? t(lang, 'editNamePatternType', { number: value.slice(4) })
        : t(lang, value === 'preset' ? 'editNamePatternPreset' : 'editNamePatternNone'),
    },
  });
  pendulumSizeControl = mountPendulumSizeControl({
    container: dom.pendulumSize,
    isCurrent,
    isApplicable: () => isPendulum(dialogBase()),
    read: () => ({
      pendulumSize: draftPendulumSize(dialogBase()),
      explicit: Object.hasOwn(draft, 'pendulumSize'),
    }),
    onChange: updateSize,
    onReset: (field) => updateSize(field, undefined),
    labels: {
      group: t(lang, 'editPendulumSizeGroup'),
      pendulumSize: t(lang, 'editPendulumSizeLabel'),
      reset: t(lang, 'editFieldReset'),
      size: (value) => t(lang, 'editPendulumSize_' + value),
    },
  });
  effectSyntaxControls = EFFECT_BOXES.map((key) => mountEffectSyntax(key, lang, isCurrent));
}

function clearEffectFit(key) {
  const shrink = `${key}Shrink`;
  delete typographyDraft[shrink];
  fitChoices[shrink] = null;
  fitChoices[`${key}Accepted`] = null;
}

// The inherited copy is taken from the model or the creator's saved source,
// since reading a textarea would normalize the original line endings.
function inheritedEffect(key) {
  return (custom?.context === 'copy' ? custom.values[key] : modelValue(dialogBase(), key)) ?? '';
}

function mountEffectSyntax(key, lang, isCurrent) {
  const flag = `${key}Syntax`;
  const applies = FIELDS.find(({ id }) => id === key).applies;
  const block = document.createElement('div');
  const label = document.createElement('label');
  block.dataset.effectSyntax = '';
  const toggle = document.createElement('input');
  toggle.type = 'checkbox';
  toggle.checked = typographyDraft[flag] === true;
  const fieldLabel = t(lang, key === 'pendDesc' ? 'editPendDescLabel' : 'editDescLabel');
  label.append(toggle, ' ', t(lang, 'editEffectSyntaxUse'));
  toggle.setAttribute('aria-label', `${fieldLabel} · ${t(lang, 'editEffectSyntaxUse')}`);

  const help = document.createElement('details');
  const summary = document.createElement('summary');
  summary.textContent = t(lang, 'editEffectSyntaxHelp');
  const explanation = document.createElement('p');
  explanation.className = 'edit-hint';
  explanation.textContent = t(lang, 'editEffectSyntaxGuide');
  help.append(summary, explanation);

  const repair = document.createElement('p');
  repair.className = 'edit-hint is-warning';
  repair.setAttribute('role', 'status');
  repair.hidden = true;
  repair.textContent = t(lang, 'editEffectSyntaxRepair');

  const consent = document.createElement('div');
  consent.className = 'edit-fit';
  consent.hidden = true;
  const message = document.createElement('p');
  message.className = 'edit-hint';
  message.setAttribute('role', 'status');
  message.textContent = t(lang, 'editEffectSyntaxConsent');
  const copy = document.createElement('button');
  copy.type = 'button';
  copy.className = 'edit-fit-btn';
  copy.textContent = t(lang, 'editEffectSyntaxCopy');
  const cancel = document.createElement('button');
  cancel.type = 'button';
  cancel.className = copy.className;
  cancel.textContent = t(lang, 'editEffectSyntaxCancel');
  consent.append(message, copy, cancel);
  block.append(label, help, repair, consent);
  dom[key].after(block);

  let pending = null;
  let destroyed = false;
  const dismiss = (focus = false) => {
    pending = null;
    consent.hidden = true;
    if (focus) toggle.focus();
  };
  const commit = (enabled) => {
    if (enabled) typographyDraft[flag] = true;
    else delete typographyDraft[flag];
    clearEffectFit(key);
    refreshEditState();
  };
  const current = () => !destroyed && isCurrent() && applies(dialogBase());
  // The control handles its own changes. General form input would bump the
  // draft revision before an inherited-copy request can be confirmed.
  block.addEventListener('input', (event) => event.stopPropagation());
  block.addEventListener('change', (event) => event.stopPropagation());
  toggle.addEventListener('change', () => {
    if (!current()) return;
    const enabled = toggle.checked;
    if (enabled && !Object.hasOwn(manualDraft, key)) {
      toggle.checked = false;
      pending = { raw: inheritedEffect(key), base: dialogBase(), revision: draftRevision };
      consent.hidden = false;
      copy.focus();
      return;
    }
    rememberChange();
    commit(enabled);
  });
  copy.addEventListener('click', () => {
    const request = pending;
    if (request && current()) rebaseForm();
    if (!request || !current() || request.revision !== draftRevision || request.base !== dialogBase() ||
        request.raw !== inheritedEffect(key) || Object.hasOwn(manualDraft, key)) {
      dismiss(current());
      return;
    }
    rememberChange();
    manualDraft[key] = request.raw;
    dismiss();
    commit(true);
    if (current()) toggle.focus();
  });
  cancel.addEventListener('click', () => dismiss(true));
  block.addEventListener('keydown', (event) => {
    if (event.key !== 'Escape' || (!pending && !help.open)) return;
    event.preventDefault();
    event.stopPropagation();
    if (pending) dismiss(true);
    else {
      help.open = false;
      summary.focus();
    }
  });
  return {
    render() {
      if (pending && (!current() || pending.revision !== draftRevision)) {
        dismiss(consent.contains(document.activeElement) && current());
      }
      toggle.checked = typographyDraft[flag] === true;
      const raw = manualDraft[key];
      const malformed = toggle.checked && current() && typeof raw === 'string' &&
        !/[\uD800-\uDFFF]/u.test(raw) && parseEffectText(raw, { syntax: true }).malformedLines.length > 0;
      repair.hidden = !malformed;
    },
    destroy() {
      destroyed = true;
      block.remove();
    },
  };
}

function changedCheckedCustomType() {
  return custom?.checkedType && custom.type !== editingItem.cardJson.customCard ? custom.type : null;
}

function checkedPreviewReady(base = null) {
  const typeChanged = changedCheckedCustomType() !== null;
  const selectedName = typographyDraft.nameOutline === true ||
    ['namePreset', 'namePattern', 'nameFont'].some((key) => Object.hasOwn(typographyDraft, key));
  if (!typeChanged && !selectedName) return true;
  if (!checkedPreview?.current() || (typeChanged && !checkedPreview.exact)) return false;
  try {
    checkedPreview.assertCurrent?.();
    if (!base) return true;
    const lang = host.getLang();
    return checkedPreview.key === previewStateKey(
      draftModel(base, lang), host.getWatermark(), host.getAssetMode?.(), lang);
  } catch {
    return false;
  }
}

function syncSaveButton() {
  const inert = saving || Boolean(custom?.prospective?.pending);
  const unavailable = inert || Boolean(custom?.upload) || Boolean(custom?.prospective && !artOpening?.ready);
  const artBlocked = !unavailable && artOpening?.ready ? artEditor.blocked() : null;
  syncEditHistory(artBlocked);
  dom.nameStyle.inert = inert;
  dom.previewControls.inert = inert;
  dom.pendulumSize.inert = inert;
  if (dom.cutoutBtn) dom.cutoutBtn.disabled = !host.openCutout || unavailable || !artOpening?.ready ||
    artOpening.waiting || Boolean(artBlocked);
  dom.saveBtn.disabled = unavailable ||
    Boolean(artOpening && (!artOpening.ready || artBlocked)) || !checkedPreviewReady();
}

/** Bind the existing form, including a prospective creator or an uncommitted split. */
export function currentCutoutOpening(item = editingItem) {
  const bound = artOpening;
  if (!item || item !== editingItem || !bound?.ready || !workspace?.fields) return null;
  const revision = draftRevision;
  return artEditor.cutoutOpening(() => bound === artOpening && revision === draftRevision &&
    !bound.waiting && !saving && !workspace?.restoring && !custom?.upload && !custom?.prospective?.pending);
}

// The composition source family of each image-bearing picker.
const PICKER_SOURCE_FAMILY = {
  'card-edit-attribute': 'attribute',
  'card-edit-icon': 'icon',
};
const pickerQuality = new Map();
let previewFailures = [];
let previewFailureRevision = -1;

function showQualityNotice(status, retry, results, lang, focusTarget) {
  if (!status || !retry) return;
  const unavailable = results.filter((r) => r.drawn === null);
  const fallback = results.filter((r) => r.drawn === ASSET_MODE_STANDARD);
  const message = (key, rows) => t(lang, key, {
    parts: [...new Set(rows.map((r) => r.label))].join(', '),
  });
  const text = [
    unavailable.length ? message('qualityTileUnavailable', unavailable) : '',
    fallback.length ? message('qualityTileFallback', fallback) : '',
  ].filter(Boolean).join(' ');
  if (status.textContent !== text) status.textContent = text;
  retry.textContent = t(lang, 'qualityRetry');
  if (!results.length && document.activeElement === retry) focusTarget?.focus();
  status.hidden = retry.hidden = !results.length;
}

function showPickerStatus(container) {
  const results = [...(pickerQuality.get(container)?.failures.values() ?? [])];
  const focusedOption = container.querySelector('input:checked') ?? container.querySelector('input');
  showQualityNotice(
    document.getElementById(`${container.id}-status`),
    document.getElementById(`${container.id}-retry`),
    results,
    host.getLang(),
    focusedOption
  );
}

function pickerAssetId(container, value) {
  return `${PICKER_SOURCE_FAMILY[container.id]}:${value}`;
}

// One option owns its display node and last resolved generation, separate from the shared decoded
// image in C04's cache. Display that exact image without a second native URL request.
function watchPickerOption(container, state, img) {
  const chip = img.closest('.edit-chip');
  const value = chip?.querySelector('input')?.value;
  if (!value) return;
  const assetId = pickerAssetId(container, value);
  const image = img.cloneNode(false);
  image.removeAttribute('src');
  image.dataset.sourceUrl = sourceUrl(assetId, variantFor(assetId, state.mode)) ?? '';
  image.dataset.assetMode = state.mode;
  image.dataset.assetState = 'pending';
  img.replaceWith(image);
  state.options.set(assetId, { image, label: chip.title, generation: null });
}

async function loadPickerOption(container, state, assetId, option) {
  const generation = sourceGeneration(assetId);
  if (option.generation === generation) return;
  option.generation = generation;
  const current = () => stillOpen(state.opening) && pickerQuality.get(container) === state &&
    container.contains(option.image) && host.getAssetMode?.() === state.mode &&
    state.options.get(assetId) === option && option.generation === generation;
  const publishable = () => current() && sourceGeneration(assetId) === generation;
  const finish = (drawn, failed) => {
    if (failed) state.failures.set(assetId, { assetId, label: option.label, drawn });
    else state.failures.delete(assetId);
    if (drawn === null) option.image.dataset.sourceUrl = sourceUrl(assetId, variantFor(assetId, state.mode)) ?? '';
    option.image.dataset.assetMode = drawn ?? state.mode;
    option.image.dataset.assetState = drawn === null ? 'unavailable' : 'ready';
    showPickerStatus(container);
  };
  option.image.dataset.assetState = 'pending';
  try {
    const { image, result } = await resolveSource(assetId, state.mode, 'view');
    if (!publishable()) return;
    if (image) {
      const canvas = document.createElement('canvas');
      canvas.width = image.naturalWidth || image.width;
      canvas.height = image.naturalHeight || image.height;
      canvas.getContext('2d').drawImage(image, 0, 0);
      const decoded = option.image.cloneNode(false);
      decoded.loading = 'eager';
      decoded.src = canvas.toDataURL('image/png');
      await decoded.decode();
      if (!publishable()) return;
      decoded.dataset.sourceUrl = sourceUrl(assetId, result.drawn) ?? '';
      option.image.replaceWith(decoded);
      option.image = decoded;
    } else {
      option.image.removeAttribute('src');
    }
    finish(result.drawn, result.failures.length > 0);
  } catch (err) {
    if (!publishable()) return;
    console.error('[CardEdit] Picker source unavailable:', err);
    option.image.removeAttribute('src');
    finish(null, true);
  } finally {
    // A tile, preview or PDF Retry can retire the generation while this option is resolving.
    // Join the current generation if the picker is still visible; an old result never publishes.
    if (current() && sourceGeneration(assetId) !== generation) loadVisiblePickerImages();
  }
}

function loadVisiblePickerImages() {
  for (const [container, state] of pickerQuality) {
    if (!stillOpen(state.opening) || state.mode !== host.getAssetMode?.() || container.closest('[hidden]')) continue;
    for (const [assetId, option] of state.options) void loadPickerOption(container, state, assetId, option);
  }
}

/**
 * Notes the mode a picker's images were made for. A Hi-Fi option image that fails is replaced by
 * the same option's Lo-Fi image, on that option only (C04 views): the rest of the page keeps its
 * quality. Only a visible picker asks for images. An image of a dialog closed
 * or opened again since, or one a rebuilt picker no longer holds, was left behind.
 */
function watchPickerImages(container, mode) {
  const previous = pickerQuality.get(container);
  const failures = new Map();
  if (previous?.opening === openings && previous.mode === mode) {
    for (const chip of container.querySelectorAll('.edit-chip')) {
      const value = chip.querySelector('input')?.value;
      const assetId = pickerAssetId(container, value);
      const failed = previous.failures.get(assetId);
      if (failed) failures.set(assetId, { ...failed, label: chip.title });
    }
  }
  const state = { opening: openings, mode, failures, options: new Map() };
  pickerQuality.set(container, state);
  for (const img of container.querySelectorAll('img')) watchPickerOption(container, state, img);
  showPickerStatus(container);
  loadVisiblePickerImages();
}

function retryPicker(container) {
  const state = pickerQuality.get(container);
  if (!state || !stillOpen(state.opening) || state.mode !== host.getAssetMode?.()) return;
  const ids = [...state.failures.keys()];
  if (!ids.length) return;
  retryAssetSources(ids);
  host.refreshQualitySubscribers?.(ids);
  loadVisiblePickerImages();
  drawPreview();
}

// Wait with the current form intact while a same-owner redraw qualifies new
// artwork. Save and preview still require the current checked source.
function ensureCurrentArtOpening() {
  const bound = artOpening;
  if (!bound?.ready) return true;
  if (artEditor.blocked() !== 'stale') {
    bound.waiting = false;
    return true;
  }
  if (saving) return false;
  const next = !transaction ? host.renewArtSource?.(editingItem, bound.source) : undefined;
  const result = next === null ? 'pending' : artEditor.rebindSource(next);
  if (result === 'stale') {
    closeDialog('dismiss');
    return false;
  }
  checkedPreview = null;
  bound.waiting = result === 'pending';
  if (bound.waiting) {
    // Placement controls still edit the same draft while the checked image source is pending.
    syncDraftArtBorder(bound);
    syncSaveButton();
    return false;
  }
  releaseEditorTextLayer(bound);
  bound.source = next;
  draftRevision++;
  return true;
}

export function refreshCardEditArtSource() {
  if (saving || transaction || !artOpening?.ready || artOpening.source?.kind === 'prospective') return;
  if (artOpening.waiting || artEditor.blocked() === 'stale') refreshEditState();
}

/**
 * The card images were switched (Lo-Fi or Hi-Fi): an open dialog shows the pickers' images and
 * draws the preview in the new ones. Its fields, what they hold, the picked options and the focus
 * stay as they are; the preview keeps its last whole picture until the new one is drawn.
 */
export function refreshCardEditAssets() {
  if (!editingItem || !host || !composition) return;
  if (editingDeckInstance !== host.getDeckInstance?.()) {
    closeDialog('dismiss');
    return;
  }
  if (custom?.prospective && !saving && !custom.prospective.current()) {
    closeDialog('dismiss');
    return;
  }
  const mode = host.getAssetMode?.();
  if (composition.assetMode !== mode) {
    composition.assetMode = mode;
    previewFailureRevision = -1;
    if (dom.previewRetry) dom.previewRetry.disabled = true;
    composition.ui.setAssetMode(mode);
    for (const [container, state] of pickerQuality) {
      if (state.mode !== mode) watchPickerImages(container, mode);
    }
  }
  if (!ensureCurrentArtOpening()) return;
  loadVisiblePickerImages();
  drawPreview();
}

/**
 * Marks edited fields (which shows their Reset), enables "Reset all edits" and redraws the preview.
 */
function refreshEditState() {
  const item = editingItem;
  if (!item || !composition) return;
  // A replaced deck cannot rebase an editor still bound to the prior runtime instance.
  if (editingDeckInstance !== host.getDeckInstance?.()) {
    closeDialog('dismiss');
    return;
  }
  if (custom?.prospective && !saving && !custom.prospective.current()) {
    closeDialog('dismiss');
    return;
  }
  if (custom?.prospective && (custom.prospective.pending || saving)) {
    syncProspectiveControls();
    return;
  }
  if (!ensureCurrentArtOpening()) return;
  draftRevision++;
  setArtNotice(dom.saveNotice, null);
  if (dom.previewRetry) dom.previewRetry.disabled = true;
  const opening = openings;
  rebaseForm();
  if (!stillOpen(opening) || editingItem !== item) return;
  showHistoryNote(item);
  const base = dialogBase();
  syncDraftArtwork(base);
  const untouched = untouchedValues();
  const values = readForm(base);
  if (workspace) workspace.fields = values;
  let anyEdited = Object.keys(manualDraft).length > 0 || Object.keys(typographyDraft).length > 0;
  for (const field of FIELDS) {
    const el = fieldEl(field.id);
    if (!el) continue;
    const outlined = Boolean(el.querySelector('[data-text-outline]:checked'));
    const edited = field.applies(base) && ((outlined && (field.id !== 'typeLine' || !dom.typeLineOutline.hidden)) ||
      (CHECKED_MANUAL_KEYS.includes(field.id)
      ? Object.hasOwn(manualDraft, field.id)
      : field.keys.some((k) => !sameValue(values[k], modelValue(untouched, k)))));
    el.classList.toggle('is-edited', edited);
    anyEdited ||= edited || (field.id === 'typeLine' && outlined);
  }
  const { draft } = composition;
  for (const id of COMPOSITION_FIELD_IDS) {
    const el = fieldEl(id);
    if (!el) continue;
    const outlined = Boolean(el.querySelector('[data-text-outline]:checked'));
    const edited = !el.hidden && (outlined || draft.edited(id));
    el.classList.toggle('is-edited', edited);
    // A dormant choice counts too: Reset all clears it
    anyEdited ||= edited || outlined || Object.keys(draft.overrides).length > 0;
  }
  dom.resetAllBtn.disabled = saving || (!anyEdited && !editStore().has(editKeyOf(item))) ||
    Boolean(artOpening && !artOpening.ready);
  syncSaveButton();
  syncProspectiveControls();
  loadVisiblePickerImages();
  drawPreview();
  if (stillOpen(opening) && editingItem === item) {
    pendulumSizeControl?.render();
    for (const control of effectSyntaxControls) control.render();
  }
}

let previewBusy = false;
let previewQueued = false;
let previewCanvas = null;
// Only a completed, requested-quality picture may be retained into a later opening, and only
// when it describes that opening's restored model of the very same runtime card and deck.
let publishedPreview = null;
let cardsEditPreview = null;

/**
 * The model the draft prints now: the generated model, the text fields as typed, the composition's
 * active choices (never a dormant one), the card's text choices and, in the card creator, the
 * artwork Save gives the card.
 */
function draftModel(base, lang) {
  const edits = draftEdits(base);
  const model = { ...base };
  for (const [key, value] of Object.entries(edits)) model[key] = value;
  composition.draft.project(model, { lang, magicWording: host.getMagicWording?.() });
  applyCardText(model, host.getCardText(), edits);
  // A custom card type's defaults have the blank artwork; the card's own, or a photo picked
  // here, goes on top
  if (custom?.art) {
    model.artworkUrl = custom.art;
    model.artworkFallbackUrl = '';
  }
  if (custom?.prospective && !artOpening?.ready) {
    throw new ArtStateError('unavailable', { reason: 'creator-art-owner' });
  }
  if (artOpening) {
    if (!artOpening.ready || !artEditor.open) throw new ArtStateError('unavailable', { reason: 'editor-owner' });
    syncDraftArtwork(model);
    artEditor.decorate(model);
  }
  return model;
}

function previewStateKey(model, watermark, assetMode, lang) {
  return JSON.stringify([model, watermark, assetMode, lang]);
}

function clearPublishedPreview(lang) {
  publishedPreview = null;
  cardsEditPreview = null;
  checkedPreview = null;
  const ctx = dom.preview.getContext('2d');
  ctx.fillStyle = '#2b2b2b';
  ctx.fillRect(0, 0, dom.preview.width, dom.preview.height);
  showTextFit([], lang);
}

/**
 * Renders the form's current state. Draws off-screen first so the preview never flashes blank;
 * calls that arrive while one is drawing collapse into one more redraw. A drawing shows only while
 * the dialog is open as it was (no close or new opening since), the draft is the one it drew
 * (draftRevision) and the images are the quality it drew in: an older preview, error or fit never
 * replaces a newer one.
 */
async function drawPreview() {
  invalidateTextFit();
  if (previewBusy) {
    previewQueued = true;
    return;
  }
  previewBusy = true;
  try {
    do {
      previewQueued = false;
      const item = editingItem;
      if (!item || !composition || !ensureCurrentArtOpening()) break;
      if (custom?.prospective && (custom.prospective.pending || !artOpening?.ready)) break;
      const opening = openings;
      const revision = draftRevision;
      const bound = artOpening;
      const tx = transaction;
      // Taken before anything is waited for: this drawing keeps to the images chosen now
      const assetMode = host.getAssetMode?.();
      const currentDraft = () => editingItem === item && stillOpen(opening) &&
        artOpening === bound && transaction === tx && tx?.isCurrent?.() !== false &&
        revision === draftRevision && !previewQueued;
      const current = () => currentDraft() && host.getAssetMode?.() === assetMode;
      let generations = [];
      const currentGeneration = () => generations.every(([id, generation]) => sourceGeneration(id) === generation);
      try {
        rebaseForm();
        const lang = host.getLang();
        const model = draftModel(dialogBase(), lang);
        const watermark = host.getWatermark();
        const { frameOpacity = 1, frameRegionOpacity, backgroundFrame } = model.art?.values ?? {};
        const sources = compositionAndTitleSources(model, watermark, frameOpacity, frameRegionOpacity, backgroundFrame);
        const key = previewStateKey(model, watermark, assetMode, lang);
        generations = [...sources.imageEntries, ...sources.titleSharedEntries]
          .map(({ assetId }) => [assetId, sourceGeneration(assetId)]);
        previewCanvas ||= document.createElement('canvas');
        // Every current source-bound draft shares the checked text layout,
        // including implicit generated artwork and existing editor openings.
        const sidebar = bound?.ready || usesEffectSyntax(model) ? host.getCardText() : null;
        const editionPlan = sidebar ? resolveEdition({
          choice: normalizeEditionChoice(model.editionChoice, { group: true }), custom: model.editionCustom ?? '',
        }, {
          choice: normalizeEditionChoice(sidebar.editionChoice), custom: sidebar.editionCustom ?? '',
        }) : null;
        // A Hi-Fi file that fails is replaced by its own Lo-Fi file in this preview only (C04 view)
        const { results, fit, assertCurrent } = await renderEditorCard(
          previewCanvas, model, watermark, assetMode, editionPlan, bound?.ready ? bound : null);
        // Left behind meanwhile, its picture and fit are not shown: the dialog was closed or opened
        // again since (the same card can be opened again: see stillOpen), or the draft changed
        // (the drawing that follows shows it)
        if (!currentDraft()) continue;
        if (bound && artEditor.blocked() === 'stale') {
          if (ensureCurrentArtOpening()) previewQueued = true;
          continue;
        }
        // Switched to other images meanwhile: the preview keeps its picture until those are drawn
        if (host.getAssetMode?.() !== assetMode || !currentGeneration()) {
          previewQueued = true;
          continue;
        }
        assertCurrent?.();
        showTextFit(fit, lang);
        showPreviewStatus(results, lang);
        if (bound) setArtNotice(dom.artPreviewNotice, null);
        if (dom.preview.width !== previewCanvas.width) dom.preview.width = previewCanvas.width;
        if (dom.preview.height !== previewCanvas.height) dom.preview.height = previewCanvas.height;
        const pctx = dom.preview.getContext('2d');
        pctx.clearRect(0, 0, dom.preview.width, dom.preview.height);
        pctx.drawImage(previewCanvas, 0, 0);
        if (artOpening?.ready) artEditor.refreshFramePreview?.();
        const exact = results.every((result) => !result.failures?.length);
        checkedPreview = sources.titlePlan || model.nameOutline === true || changedCheckedCustomType() !== null ? {
          current: () => current() && currentGeneration() && lang === host.getLang(),
          assertCurrent,
          key,
          exact,
        } : null;
        publishedPreview = exact ? { item, deckInstance: editingDeckInstance, key } : null;
        cardsEditPreview = exact && bound?.ready && model.art && assertCurrent ? {
          current: () => current() && currentGeneration() && lang === host.getLang(),
          key, assertCurrent, generations,
        } : null;
      } catch (err) {
        if (bound?.ready && currentDraft() && artEditor.blocked() === 'stale') {
          if (ensureCurrentArtOpening()) previewQueued = true;
          continue;
        }
        if (err instanceof CompositionError &&
            (err.field === 'name' || Object.hasOwn(NAME_STYLE_CHOICES, err.field))) {
          if (current()) {
            const lang = host.getLang();
            clearPublishedPreview(lang);
            showPreviewStatus([], lang);
            dom.previewStatus.textContent = t(lang, 'editNameStyleUnavailable');
            dom.previewStatus.hidden = false;
          }
          continue;
        }
        if (err instanceof OrdinaryTextUnavailable && !bound) {
          if (current()) {
            const lang = host.getLang();
            clearPublishedPreview(lang);
            showPreviewStatus([], lang);
            dom.previewStatus.textContent = t(lang, 'editEffectSyntaxUnavailable');
            dom.previewStatus.hidden = false;
          }
          continue;
        }
        if (!(err instanceof AssetSourceError)) {
          if (!bound) throw err;
          if (current()) {
            clearPublishedPreview(host.getLang());
            showPreviewStatus([], host.getLang());
            const protectedFrameUnavailable = err instanceof OrdinaryTextUnavailable &&
              err.detail.role === 'art' && err.detail.reason === 'protected-frame-unavailable';
            if (dom.artPreviewNotice) {
              setArtNotice(dom.artPreviewNotice, protectedFrameUnavailable ? 'artProtectedFrameUnavailable' : 'artPreviewUnavailable');
            }
            console.warn('[CardEdit] Checked draft preview unavailable:', err);
          }
          continue;
        }
        if (currentDraft() && !currentGeneration()) {
          previewQueued = true;
          continue;
        }
        // A source this draft needs has no usable file, in either quality: the preview shows no
        // earlier picture as if it were this draft, and says beside the card which part is
        // missing. Only for the draft as it is shown: not for a dialog closed or opened again
        // since, nor a draft changed since (the drawing that follows asks for its own images)
        if (current()) {
          clearPublishedPreview(host.getLang());
          showPreviewStatus(err.results ?? [], host.getLang());
          if (bound && dom.artPreviewNotice) setArtNotice(dom.artPreviewNotice, null);
          host.onLosslessError?.(err, assetMode);
        }
      }
    } while (previewQueued);
  } catch (err) {
    console.error('[CardEdit] Preview failed:', err);
  } finally {
    previewBusy = false;
    if (editingItem && typographyDraft) syncSaveButton();
  }
}

/**
 * Shows the current preview's failed source parts beside the canvas, with local Retry.
 * A successful requested-quality draw clears the notice.
 */
function showPreviewStatus(results, lang) {
  previewFailures = results.filter((r) => r.failures?.length);
  previewFailureRevision = draftRevision;
  if (dom.previewRetry) dom.previewRetry.disabled = false;
  const unavailable = previewFailures.some((r) => r.drawn === null);
  const rows = (unavailable ? previewFailures.filter((r) => r.drawn === null) : previewFailures)
    .map((r) => ({ ...r, label: t(lang, PREVIEW_PART_KEYS[r.role] ?? 'qualityPartFrame') }));
  showQualityNotice(dom.previewStatus, dom.previewRetry, rows, lang, dom.name);
}

function retryPreview() {
  if (!stillOpen(openings) || !previewFailures.length || previewFailureRevision !== draftRevision) return;
  const ids = previewFailures.map((r) => r.assetId);
  retryAssetSources(ids);
  host.refreshQualitySubscribers?.(ids);
  loadVisiblePickerImages();
  drawPreview();
}

// The word for each part of a card a source can be (the same words as the tile warnings)
const PREVIEW_PART_KEYS = {
  font: 'qualityPartFont',
  'name-font': 'qualityPartFont',
  'name-recipes': 'qualityPartNameRecipes',
  'name-pattern': 'qualityPartNamePattern',
  frame: 'qualityPartFrame',
  donor: 'qualityPartLinkRating',
  digit: 'qualityPartLinkRating',
  marker: 'qualityPartLinkMarker',
  border: 'qualityPartBorder',
  attribute: 'qualityPartAttribute',
  stars: 'qualityPartStars',
  icon: 'qualityPartIcon',
  logo: 'qualityPartLogo',
};

/**
 * Writes under the Effect and Pendulum boxes what fits in them (see measureCardText): the size the
 * text prints at and how many lines the box holds, or, when the text loses lines, how many and
 * the choices for them (Shrink to fit, Print without these lines), then the choice made, which
 * Undo takes back.
 */
function showTextFit(boxes, lang) {
  lastFit = Object.fromEntries(boxes.map((b) => [b.key, b]));
  for (const el of [dom.pendDescFit, dom.descFit]) {
    const box = lastFit[el.dataset.fitBox];
    el.hidden = !box;
    if (!box) continue;
    const counts = { count: box.lost, total: box.lines, size: box.size, minSize: box.minSize };
    const capacity = t(lang, 'fitCapacity', { full: box.capacityFull, min: box.capacityMin, minSize: box.minSize });
    let text;
    let actions = [];
    let undo = '';
    if (box.lost === 0) {
      if (box.tight) text = t(lang, 'fitShrunkOk', counts);
      else text = box.lines ? `${t(lang, 'fitOk', counts)} ${capacity}` : capacity;
      if (box.tight) undo = 'shrink';
    } else if (box.accepted) {
      text = t(lang, 'fitAccepted', counts);
      undo = 'accept';
    } else if (box.tight) {
      text = `⚠ ${t(lang, box.approvable === false ? 'editEffectSyntaxOver' : 'fitShrunkOver', counts)}`;
      if (box.approvable !== false) actions = ['accept'];
      undo = 'shrink';
    } else {
      text = `⚠ ${t(lang, box.approvable === false ? 'editEffectSyntaxOver' : 'fitOver', counts)}`;
      actions = box.approvable === false ? ['shrink'] : ['shrink', 'accept'];
    }
    const hint = el.querySelector('.edit-hint');
    hint.textContent = text;
    hint.classList.toggle('is-warning', box.lost > 0 && !box.accepted);
    for (const btn of el.querySelectorAll('[data-fit-action]')) {
      const action = btn.dataset.fitAction;
      btn.disabled = false;
      btn.hidden = action === 'undo' ? !undo : !actions.includes(action);
      if (action === 'undo') btn.dataset.undo = undo;
    }
  }
}

/** Keep the last painted preview's fit information visible, but never authorize it for a new draft. */
function invalidateTextFit() {
  lastFit = {};
  for (const el of [dom.pendDescFit, dom.descFit]) {
    for (const btn of el.querySelectorAll('[data-fit-action]')) btn.disabled = true;
  }
}

/**
 * A button under a box: Shrink to fit, Print without these lines (the lines the preview leaves
 * off, in the layout it shows; copies of the card with another layout keep theirs, see
 * measureCardText), or Undo, which takes back Print without these lines for this layout, as the
 * browser and the local server measure it.
 */
function chooseTextFit(box, action, undo) {
  const fit = lastFit[box];
  if (!stillOpen(openings) || !fit || (action === 'accept' && fit.approvable === false)) return;
  rememberChange();
  let accepted = fitApprovals(fitChoices, box);
  if (action === 'shrink') fitChoices[`${box}Shrink`] = true;
  if (action === 'accept') accepted.push(fit.approval);
  if (action === 'undo' && undo === 'shrink') fitChoices[`${box}Shrink`] = null;
  if (action === 'undo' && undo === 'accept') {
    accepted = accepted.filter((approval) => fitApprovalLayout(approval) !== fit.signature);
  }
  if (action !== 'shrink') fitChoices[`${box}Accepted`] = [...new Set(accepted)].join(' ') || null;
  refreshEditState();
}

/**
 * A field's Reset: a composition field goes back in the draft (to the generated value, or in the
 * card creator to what it held when the dialog opened), the Link markers and Rating together; a
 * C06 field restores the copy creator's opening value and manual-key state.
 * In other openings it clears the manual key and reveals the generated value.
 * Other text fields take their untouched value.
 */
function resetField(id) {
  if (!editingItem || !composition) return;
  rebaseForm();
  rememberChange();
  artEditor?.resetTextOutlines(id);
  if (COMPOSITION_FIELD_IDS.includes(id)) {
    composition.ui.resetField(id);
  } else {
    const field = FIELDS.find((f) => f.id === id);
    if (!field) return;
    if (CHECKED_MANUAL_KEYS.includes(id)) {
      if (EFFECT_BOXES.includes(id)) {
        delete typographyDraft[`${id}Syntax`];
        clearEffectFit(id);
      }
      const copyOpening = custom?.context === 'copy';
      const values = fieldValues(copyOpening ? custom.untouched : dialogBase(), field);
      if (copyOpening && Object.hasOwn(custom.untouchedManual, id)) {
        values[id] = custom.untouchedManual[id];
        manualDraft[id] = values[id];
      } else {
        delete manualDraft[id];
      }
      field.write(values);
      if (custom) {
        custom.values[id] = values[id];
        custom.lastShown[id] = custom.type;
        if (id === 'typeLine') {
          custom.userTypeLine = copyOpening ? { ...custom.savedTypeLine } : { line: values[id], type: custom.type };
        }
      }
    } else {
      if (id === 'edition') delete typographyDraft.editionCustom;
      field.write(fieldValues(untouchedValues(), field));
    }
  }
  refreshEditState();
}

/**
 * Shows only the text fields a card prints; the composition controls show their own (see
 * js/composition_controls.js render).
 */
function showFieldsFor(base, lang) {
  if (isMonster(base)) buildTypeSlots(base, lang);
  // Spell, Trap and Skill type lines are edited as text only
  dom.typeSlotsBox.hidden = !isMonster(base);
  dom.typeLineOutline.hidden = base.cardCategory !== 'spell' && base.cardCategory !== 'trap';
  for (const field of FIELDS) {
    const el = fieldEl(field.id);
    if (el) el.hidden = !field.applies(base);
  }
  // A card's watermark text stays while the watermark is off, so Save keeps it
  fieldEl('watermarkText').hidden = host.getWatermark().mode === 'none';
  syncRows();
}

// A row of fields disappears when none of its fields shows
function syncRows() {
  for (const row of dom.form.querySelectorAll('[data-edit-row]')) {
    row.hidden = [...row.querySelectorAll('[data-edit-field]')].every((el) => el.hidden);
  }
}

// The type picked under the preview: Legendary prints ATK and DEF when its box is ticked
function pickedCustomType() {
  const type = dom.cardType.value;
  return type === 'legendary' && dom.legendaryStats.checked ? 'legendary-stats' : type;
}

function syncLegendaryStats() {
  dom.legendaryStatsBox.hidden = dom.cardType.value !== 'legendary';
}

// Every card type's default model for a custom card, showing its artwork at artIndex
async function mapCustomBases(cardJson, artIndex, restoredArtwork = null, checkedItem = null) {
  const bases = {};
  for (const key of Object.keys(CUSTOM_CARD_TYPES)) {
    const typedCard = { ...cardJson, customCard: key };
    const restoredBase = checkedItem ? await host.restoredCustomTypeBase?.(checkedItem, typedCard) : undefined;
    bases[key] = restoredBase ?? await mapCustomCardToRenderModel(
      typedCard,
      host.getLang(),
      host.getMagicWording(),
      host.getShowNormal(),
      artIndex,
      restoredArtwork
    );
  }
  return bases;
}

// The ‹ n/N › switcher shows only while the custom card's data holds several artworks
function syncArtSwitch() {
  const count = editingItem.cardJson.card_images?.length ?? 0;
  dom.artSwitch.hidden = count < 2;
  dom.artLabel.textContent = `${custom.artIndex + 1}/${count}`;
}

/**
 * Steps a custom card to its next or previous artwork: the preview shows it, with its passcode,
 * and a photo picked here is dropped. Save makes the step the card's own.
 */
async function stepCustomArt(delta) {
  if (!custom || saving) return;
  const opened = custom;
  const count = editingItem.cardJson.card_images?.length;
  if (!(count > 1)) return;
  const artIndex = (opened.artIndex + delta + count) % count;
  if (opened.prospective) {
    if (artOpening?.ready && opened.prospective.tx.loadArtChoice) {
      await switchProspectiveType(opened.type, artIndex);
    }
    return;
  }
  if (artOpening) return;
  cancelCustomUpload();
  syncSaveButton();
  rememberChange();
  opened.artIndex = artIndex;
  syncArtSwitch();
  const bases = await mapCustomBases(editingItem.cardJson, artIndex);
  // Too late once the dialog has closed or stepped on
  if (custom !== opened || opened.artIndex !== artIndex) return;
  opened.bases = bases;
  refreshEditState();
}

function cancelCustomUpload() {
  const upload = custom?.upload;
  if (!upload) return;
  custom.upload = null;
  upload.abort();
  setArtNotice(dom.saveNotice, null);
}

async function uploadCustomArt(file) {
  if (!file || artOpening || !custom || custom.prospective || saving) return;
  cancelCustomUpload();
  const opened = custom;
  const opening = openings;
  const artIndex = opened.artIndex;
  const upload = new AbortController();
  opened.upload = upload;
  const current = () => custom === opened && stillOpen(opening) && opened.upload === upload &&
    opened.artIndex === artIndex && !upload.signal.aborted && !artOpening && !saving;
  setArtNotice(dom.saveNotice, 'artStatusLoading');
  syncSaveButton();
  let blob;
  try {
    blob = await captureUploadBlob(file, { signal: upload.signal });
    if (!current()) return;
  } catch (error) {
    if (current()) setArtNotice(dom.saveNotice, artFailureKey(error), error?.details);
    return;
  } finally {
    if (custom === opened && opened.upload === upload) {
      opened.upload = null;
      syncSaveButton();
    }
  }
  setArtNotice(dom.saveNotice, null);
  setCustomArt(URL.createObjectURL(blob));
}

/**
 * Sets the artwork Save will give a custom card. A photo picked here that is replaced is let go of
 * (see releaseObjectUrl); the card's own artwork is only replaced on Save.
 */
function setCustomArt(url) {
  if (artOpening || !custom || custom.prospective) return;
  rememberChange();
  custom.art = url;
  dom.artResetBtn.hidden = !url;
  refreshEditState();
}

function buildCardTypeSelect(lang) {
  const pendulum = document.createElement('optgroup');
  pendulum.label = translateSubtype('Pendulum', lang);
  const options = [];
  for (const [type, { label }] of Object.entries(CUSTOM_CARD_TYPES)) {
    if (!label) continue;
    const option = new Option(label(lang), type);
    if (!type.startsWith('pendulum-')) {
      options.push(option);
      continue;
    }
    if (pendulum.childElementCount === 0) options.push(pendulum);
    pendulum.append(option);
  }
  dom.cardType.replaceChildren(...options);
}

/**
 * The type line an edited monster line gets when a custom card switches from type `from` (the
 * one the line was made on) to `to`. A part the user left at the default of `from` takes the
 * default of `to`. Any other part keeps what the user made of it: the Type always, and a slot's
 * word, or its emptied slot, where `to` offers it. A word that stays keeps its spelling. A line
 * that does not fit the slots, or that the switch leaves as it was, is kept as written.
 */
function switchTypeLine(line, from, to) {
  const lang = host.getLang();
  const fromWords = slotWordsFor(from, lang);
  const toWords = slotWordsFor(to, lang);
  const edited = splitTypeLine(line, fromWords);
  if (!edited) return line;
  const before = splitTypeLine(from.typeLine, fromWords);
  const after = splitTypeLine(to.typeLine, toWords);
  const same = (a, b) => a.toLowerCase() === b.toLowerCase();
  const keeps = (word, s) =>
    same(word, after.words[s]) ||
    (!same(word, before.words[s]) && (!word || toWords[s].some((w) => same(w, word))));
  const parts = [
    edited.race === before.race ? after.race : edited.race,
    ...edited.words.map((word, s) => (keeps(word, s) ? word : after.words[s])),
  ];
  const editedParts = [edited.race, ...edited.words];
  return parts.every((part, i) => part === editedParts[i]) ? line : joinTypeLine(parts);
}

/**
 * The type line a custom card switching to type `to` gets from `line`, made on `type`. A line
 * left at that type's default, or made for another card category, takes the default of `to`; a
 * monster line keeps the user's changes (see switchTypeLine), and any other is kept as written.
 */
function carryTypeLine({ line, type }, to) {
  const from = custom.bases[type];
  if (sameValue(line, from.typeLine) || from.cardCategory !== to.cardCategory) return to.typeLine;
  return isMonster(to) ? switchTypeLine(line, from, to) : line;
}

/**
 * Switches a custom card to another type. A C06 manual value stays exact, even
 * if the new type hides the field; an untouched field follows the generated
 * base. For a new custom copy, its unedited source content keeps the existing
 * carry rules (including the type slots). Other fields and composition keep
 * their existing draft and last-valid-value rules.
 */
function applyCustomType(type, selectedBase = null) {
  const from = dialogBase();
  const to = selectedBase ?? custom.bases[type];
  const active = document.activeElement;
  const pendulumHadFocus = !isPendulum(to) && fieldEl('pendDesc').contains(active);
  const shown = readForm(from);
  for (const key of EFFECT_BOXES) {
    if (Object.hasOwn(shown, key) && sameValue(shown[key], custom.values[key])) shown[key] = custom.values[key];
  }
  if ('typeLine' in shown && !sameValue(shown.typeLine, custom.values.typeLine)) {
    custom.userTypeLine = { line: shown.typeLine, type: custom.type };
  }
  Object.assign(custom.values, shown);
  for (const field of FIELDS) {
    if (field.applies(from)) custom.lastShown[field.id] = custom.type;
  }
  const carryOver = (values, typeLine, useManual = false) => {
    const next = { ...values };
    for (const field of FIELDS) {
      if (!field.applies(to)) continue;
      if (CHECKED_MANUAL_KEYS.includes(field.id)) {
        if (useManual && Object.hasOwn(manualDraft, field.id)) {
          next[field.id] = manualDraft[field.id];
          continue;
        }
        if (custom.context !== 'copy') {
          next[field.id] = modelValue(to, field.id);
          continue;
        }
      }
      if (field.id === 'typeLine') {
        next.typeLine = carryTypeLine(typeLine, to);
        continue;
      }
      const shownBy = custom.bases[custom.lastShown[field.id]];
      const keeps = field.keys.some((k) => !sameValue(modelValue(values, k), modelValue(shownBy, k)));
      Object.assign(next, fieldValues(keeps ? values : to, field));
    }
    return next;
  };

  custom.type = type;
  showFieldsFor(to, host.getLang());
  custom.untouched = carryOver(custom.untouched, custom.savedTypeLine);
  custom.values = carryOver(custom.values, custom.userTypeLine, true);
  custom.bases[type] = to;
  writeForm(to, custom.values);
  composition.draft.switchType(compositionBase(to));
  composition.ui.render();
  syncRows();
  if (pendulumHadFocus && (document.activeElement === active || document.activeElement === document.body)) {
    (dom.cardType.disabled ? dom.cancelBtn : dom.cardType).focus();
  }
}

function selectCustomType(type) {
  dom.cardType.value = type === 'legendary-stats' ? 'legendary' : type;
  dom.legendaryStats.checked = type === 'legendary-stats';
  syncLegendaryStats();
}

function syncProspectiveControls() {
  if (!custom?.prospective) return;
  const busy = custom.prospective.pending || saving;
  dom.cardType.disabled = busy;
  dom.legendaryStats.disabled = busy;
  dom.editFields.inert = busy;
  dom.artPrevBtn.disabled = busy;
  dom.artNextBtn.disabled = busy;
  syncSaveButton();
  dom.resetAllBtn.disabled = true;
}

function switchCustomType(type, frameStyle) {
  if (!custom || !Object.hasOwn(CUSTOM_CARD_TYPES, type)) return;
  if (custom.prospective) return switchProspectiveType(type, null, frameStyle);
  if (!Object.hasOwn(custom.bases, type)) return;
  if (saving || (artOpening && (!custom.checkedType || !artOpening.ready ||
      !ensureCurrentArtOpening() || artOpening.waiting))) {
    if (custom) selectCustomType(custom.type);
    return;
  }
  if (type === custom.type) return;
  rememberChange();
  applyCustomType(type);
  setLinkedFrameStyle(frameStyle);
  selectCustomType(custom.type);
  refreshEditState();
}

// Prepare only through the real reservation. The request predicate is already
// valid during preparation; the returned descriptor adds proposal/source
// currentness once it exists. A later attempt revokes this one.
async function prepareCreatorArt(state, card, choice = null) {
  const attempt = {};
  state.attempt = attempt;
  const isCurrent = () => state.attempt === attempt && state.current();
  try {
    if (typeof state.tx.prepareArt !== 'function' || typeof state.tx.acceptArtDraft !== 'function' ||
        typeof host.commitArtEdits !== 'function') return { ok: false, reason: 'refused' };
    if (!isCurrent()) return { ok: false, reason: 'stale' };
    const result = await state.tx.prepareArt(card, { previousDraft: state.carry, choice, isCurrent });
    if (!isCurrent()) return { ok: false, reason: 'stale' };
    if (result?.ok !== true) {
      return { ok: false, reason: result?.ok === false &&
        (result.reason === 'unavailable' || result.reason === 'stale')
        ? result.reason : 'refused' };
    }
    const { proposal, artSource } = result;
    const item = state.item;
    if (!Object.isFrozen(result) || !proposal || !Object.isFrozen(proposal) ||
        !artSource || !Object.isFrozen(artSource) ||
        proposal.card?.id !== card.id || proposal.card.customCard !== card.customCard ||
        proposal.base?.id !== card.id || !Object.isFrozen(proposal.base) || artSource.kind !== 'prospective' ||
        artSource.operation !== proposal || artSource.doc !== proposal.doc ||
        proposal.tileId !== item.tileId || proposal.editGroupId !== editKeyOf(item) ||
        artSource.tileId !== proposal.tileId || artSource.editGroupId !== proposal.editGroupId ||
        artSource.copyIds !== proposal.copyIds || proposal.copyIds.length !== 1 ||
        proposal.copyIds[0] !== item.copyIds[0] || item.copyIds.length !== 1 ||
        typeof result.isCurrent !== 'function' || typeof proposal.isCurrent !== 'function' ||
        result.isCurrent() !== true || proposal.isCurrent() !== true || !isCurrent()) {
      return { ok: false, reason: 'refused' };
    }
    return result;
  } catch (error) {
    console.warn('[CardEdit] Creator artwork preparation refused:', error);
    return { ok: false, reason: isCurrent() ? 'refused' : 'stale' };
  }
}

async function switchProspectiveType(type, artIndex = null, frameStyle) {
  const opened = custom;
  const state = opened.prospective;
  if (saving || state.pending || (artIndex === null && type === opened.type && artOpening?.ready)) {
    selectCustomType(opened.type);
    return;
  }
  if (!state.current()) {
    closeDialog('dismiss');
    return;
  }
  let choice = null;
  if (artIndex !== null) {
    const bound = artOpening;
    const current = () => custom === opened && state.current() && bound?.current();
    state.pending = true;
    syncProspectiveControls();
    setArtNotice(dom.artCommitNotice, 'artStatusLoading');
    try {
      choice = await state.tx.loadArtChoice(artIndex, current);
    } catch (error) {
      console.warn('[CardEdit] Duplicate artwork selection unavailable:', error);
    } finally {
      if (custom === opened) {
        state.pending = false;
        syncProspectiveControls();
      }
    }
    if (!current()) return;
    setArtNotice(dom.artCommitNotice, choice ? null : 'artEditorUnavailable');
    if (!choice) return;
  }
  if (artOpening?.ready) {
    try {
      const bound = artOpening;
      const previous = artEditor.captureDraft();
      const current = () => custom === opened && bound.current() && previous.source === bound.source &&
        previous.isCurrent() === true;
      // The old source must still be live when the reservation accepts the
      // complete captured draft. Retiring the editor comes afterwards.
      if (!current() || state.tx.acceptArtDraft(previous, current) !== true || !current()) {
        throw new ArtStateError('changed', { reason: 'creator-draft' });
      }
      state.carry = previous;
    } catch (error) {
      selectCustomType(opened.type);
      if (!state.current() || artEditor.blocked() === 'stale') closeDialog('dismiss');
      else setArtNotice(dom.artCommitNotice, 'artCommitRefused');
      return;
    }
  } else if (state.selected && !state.carry) {
    selectCustomType(opened.type);
    setArtNotice(dom.artCommitNotice, 'artEditorUnavailable');
    return;
  }

  // A refused proposal leaves both stacks intact. A history restore
  // already owns its pending step across this same source replacement.
  const owner = workspace;
  if (!owner || !stillOpen(openings)) return;
  if (!owner.restoring && owner.fields && (type !== opened.type || choice)) {
    owner.pendingStep = snapshotEdit(owner);
  }
  state.pending = true;
  draftRevision++;
  syncProspectiveControls();
  clearPublishedPreview(host.getLang());
  try {
    // A failed independent editor cleanup still has its exact retry owner.
    // Another explicit type choice may retry it before asking P02 to replace
    // the source, never while the old independent holder is unsettled.
    const retainedFailure = Boolean(artCleanupFailure);
    // Keep the inert controls in flow while the replacement is prepared.
    // Collapsing the pane here would reset its scroll position.
    const retired = artOpening ? retireArtOpening({ keepLayout: artOpening.ready }) : !retainedFailure;
    if (!retired && !(retainedFailure && retryArtCleanup())) {
      setArtNotice(dom.artCommitNotice, 'artEditorUnavailable');
      return;
    }
    state.descriptor = null;
    const card = { ...state.item.cardJson, customCard: type };
    const result = await prepareCreatorArt(state, card, choice);
    if (custom !== opened) return;
    if (!state.current() || result.reason === 'stale') {
      closeDialog('dismiss');
      return;
    }
    if (result.ok !== true) {
      setArtNotice(dom.artCommitNotice, 'artEditorUnavailable');
      return;
    }
    if (!owner.restoring && owner.pendingStep) {
      recordEdit(owner, owner.pendingStep);
      owner.pendingStep = null;
    }
    state.descriptor = result;
    state.selected = true;
    applyCustomType(type, result.proposal.base);
    setLinkedFrameStyle(frameStyle);
    if (choice) {
      opened.artIndex = result.proposal.artIndex;
      syncArtSwitch();
    }
    startArtOpening(result.artSource, state.item, result.proposal.base, result);
    if (artOpening.ready) state.carry = null;
  } catch (error) {
    console.warn('[CardEdit] Creator artwork type switch refused:', error);
    if (custom === opened) closeDialog('dismiss');
  } finally {
    if (!owner.restoring) discardPendingStep(owner);
    if (custom === opened) {
      state.pending = false;
      if (!artOpening?.ready) {
        if (dom.artEditorContainer) dom.artEditorContainer.hidden = true;
        dom.previewControls.hidden = true;
      }
      selectCustomType(opened.type);
      refreshEditState();
    }
  }
}

/**
 * The heading and the description under it, chosen on every open: an edit of a real card or a
 * blank Token, a split copy, or a custom card that is new, a copy of a tile, or one opened again.
 * The scope line says how many copies on how many tiles the edits change (getEditScope, P02).
 */
function showHeading(lang) {
  let title = 'editModalTitle';
  let hint = 'editModalHint';
  if (custom) {
    title = 'customCardTitle';
    if (!custom.context) hint = 'customCardHintReopen';
    else hint = custom.context === 'copy' ? 'customCardHintCopy' : 'customCardHintNew';
  }
  // The keys are set too, so a translation pass keeps the text that was chosen
  for (const [el, key] of [[dom.title, title], [dom.intro, hint]]) {
    el.dataset.i18n = key;
    el.textContent = t(lang, key);
  }
}

/**
 * The composition choices a custom copy starts with (C05 "custom derivative clones
 * presentation"): every choice of the source group (dormant ones included, when the host gives
 * them as create.edits), and each active value the source prints that differs from the creator
 * type's default, so the copy looks as the tile did. The Link markers and Rating go together.
 */
function seedComposition(sourceModel, typeBase, sourceOverrides = {}) {
  const seed = { ...structuredClone(sourceOverrides) };
  const sourceBase = compositionBase(sourceModel);
  for (const key of COMPOSITION_FIELDS) {
    if (LINK_UNIT_KEYS.includes(key) || !compositionFieldApplies(key, sourceBase)) continue;
    const value = sourceModel[key] === undefined ? sourceBase[key] : sourceModel[key];
    if (JSON.stringify(value) !== JSON.stringify(typeBase[key])) seed[key] = structuredClone(value);
  }
  if (compositionFieldApplies('linkArrows', sourceBase)) {
    const unit = Object.fromEntries(LINK_UNIT_KEYS.map((k) => [k, structuredClone(sourceModel[k] ?? sourceBase[k])]));
    if (LINK_UNIT_KEYS.some((k) => JSON.stringify(unit[k]) !== JSON.stringify(typeBase[k]))) Object.assign(seed, unit);
  }
  return seed;
}

function setArtNotice(element, key, params) {
  element.hidden = !key;
  if (key) {
    if (params && Object.keys(params).length) delete element.dataset.i18n;
    else element.dataset.i18n = key;
    element.textContent = t(host.getLang(), key, params);
  } else {
    delete element.dataset.i18n;
    element.textContent = '';
  }
}

function mountArtEditor() {
  if (artEditor) return;
  if (dom.artSection) throw new ArtStateError('unavailable', { reason: 'editor-mount' });
  const section = document.createElement('section');
  section.className = 'form-group card-edit-art';
  const container = document.createElement('div');
  const notice = () => {
    const element = document.createElement('p');
    element.setAttribute('role', 'status');
    element.hidden = true;
    return element;
  };
  dom.artCommitNotice = notice();
  dom.artPreviewNotice = notice();
  dom.artSection = section;
  dom.artEditorContainer = container;
  // Keep commit feedback by Save even when the preview rail has scrolled.
  dom.artCommitNotice.id = 'card-edit-art-commit-notice';
  dom.artCommitNotice.className = 'edit-hint is-warning';
  dom.saveNotice.after(dom.artCommitNotice);
  dom.previewStatus.after(dom.artPreviewNotice);
  section.append(container);
  dom.artwork.append(section);
  artEditor = createArtEditor({
    container,
    t: (key, params) => t(host.getLang(), key, params),
    backgroundFrameLabel: (frame) => Object.hasOwn(FRAME_STYLE_LABELS, frame)
      ? t(host.getLang(), FRAME_STYLE_LABELS[frame])
      : CUSTOM_CARD_TYPES[frame]?.label?.(host.getLang()) ?? frame,
    previewSurface: dom.preview,
    previewRail: dom.previewRail,
    previewControls: dom.previewControls,
    onBeforeChange: rememberChange,
    textOutlineControls: dom.form.querySelectorAll('[data-text-outline]'),
    canChangeMainFrame: (frame) => Boolean(editingItem && composition && linkedMainFrameChoice(frame)),
    onMainFrameChange(frame) {
      if (saving || !artOpening?.ready || !artOpening.current() || artOpening.waiting ||
          custom?.prospective?.pending) return;
      const choice = linkedMainFrameChoice(frame);
      if (!choice) return;
      if (choice.type) {
        switchCustomType(choice.type, choice.frameStyle);
      } else {
        rememberChange();
        setLinkedFrameStyle(choice.frameStyle);
        refreshEditState();
      }
    },
    onMainBorderChange(border) {
      if (saving || !artOpening?.ready || !artOpening.current()) return false;
      composition.draft.apply({ type: 'set', key: 'border', value: border });
      composition.ui.render();
      return true;
    },
    onChange() {
      // The artwork snapshot and the composition (including its linked border)
      // must be back together before the dialog can request its next paint.
      if (workspace?.restoring || !artOpening?.ready || !artOpening.current()) {
        syncEditHistory();
        return;
      }
      setArtNotice(dom.artCommitNotice, null);
      refreshEditState();
    },
  });
}

function retryArtCleanup() {
  if (!artCleanupFailure) return true;
  try {
    if (typeof artCleanupFailure.retryCleanup !== 'function' || !artCleanupFailure.retryCleanup()) return false;
    artCleanupFailure = null;
    return true;
  } catch (error) {
    artCleanupFailure = error;
    return false;
  }
}

function retireArtOpening({ keepLayout = false } = {}) {
  const bound = artOpening;
  artOpening = null;
  if (bound) releaseEditorTextLayer(bound);
  if (dom.artEditorContainer && !keepLayout) dom.artEditorContainer.hidden = true;
  if (artCleanupFailure) return false;
  if (!bound) return true;
  try {
    artEditor?.discard({ keepLayout });
    return true;
  } catch (error) {
    artCleanupFailure = error;
    console.warn('[CardEdit] Artwork draft cleanup retained:', error);
    return false;
  }
}

function startArtOpening(source, item, base, descriptor = null) {
  const opening = openings;
  const tx = transaction;
  const bound = {
    source,
    ready: false,
    waiting: false,
    geometryKey: null,
    current: () => artOpening === bound && editingItem === item &&
      stillOpen(opening) && transaction === tx && tx?.isCurrent?.() !== false &&
      (!descriptor || (custom?.prospective?.descriptor === descriptor &&
        descriptor.artSource === source && descriptor.proposal.card.customCard === custom.type &&
        descriptor.proposal.base === dialogBase() &&
        descriptor.isCurrent() === true && descriptor.proposal.isCurrent() === true)),
  };
  artOpening = bound;
  try {
    mountArtEditor();
    dom.artSection.hidden = false;
    setArtNotice(dom.artCommitNotice, null);
    setArtNotice(dom.artPreviewNotice, null);
    if (!source) throw new ArtStateError('unavailable', { reason: 'editor-owner' });
    // A retained failed close is the only cleanup retried on a later explicit opening.
    if (!retryArtCleanup()) throw artCleanupFailure;
    const scope = tx ? { copies: 1, tiles: 1 } : host.getEditScope?.(item);
    const geometry = draftArtGeometry(base);
    artEditor.start({
      artSource: source,
      tileId: source.tileId,
      editGroupId: source.editGroupId,
      binding: { doc: source.doc, operation: source.operation, tileId: source.tileId,
        editGroupId: source.editGroupId, copyIds: source.copyIds },
      isCurrent: bound.current,
      keepPlacementWhileWaiting: !tx && !descriptor,
      mainBorder: composition.draft.effective().border,
      ...geometry,
      copies: scope?.copies ?? source.copyIds.length,
      shared: Boolean(scope && (scope.copies > 1 || scope.tiles > 1)),
    });
    bound.geometryKey = JSON.stringify(geometry);
    bound.ready = true;
    dom.artEditorContainer.hidden = false;
    dom.previewControls.hidden = false;
  } catch (error) {
    if (dom.artEditorContainer) dom.artEditorContainer.hidden = true;
    dom.previewControls.hidden = true;
    if (artEditor?.open && !artCleanupFailure) artCleanupFailure = error;
    if (dom.artCommitNotice) setArtNotice(dom.artCommitNotice, 'artEditorUnavailable');
    console.warn('[CardEdit] Checked artwork opening unavailable:', error);
  }
}

/**
 * Opens the dialog for a deck item, showing only the fields its card prints, filled from the
 * item's model and its group's saved edits. A custom card opens in the card creator's mode, from
 * its type's defaults while it has no model. `options`:
 * - for a custom card that is not in the deck yet: `context` ('new' or 'copy') and `art`
 *   (a photo it starts with). New cards use the creator callback or transaction. A copy
 *   takes `edits` from the source group and submits its detached draft through `commitCopy`;
 * - for a split copy (P02): `transaction`, see the top of this file.
 */
export async function openCardEditDialog(item, options = null) {
  if (!dom.modal) return;
  // A delayed split can arrive after its host has retired the transaction. It must not dismiss
  // a newer editor or claim its draft, photo or focus. Discard is scoped to that split by the host.
  if (options?.transaction?.isCurrent?.() === false) {
    options.transaction.discard();
    return;
  }
  if (editingItem) closeDialog('dismiss');
  const request = ++openRequests;
  const deckInstance = host.getDeckInstance?.();
  const create = options?.onCreate || options?.commitCopy ? options : null;
  const tx = options?.transaction ?? null;
  let artSource = null;
  let requiresArt = false;
  let initialArtUnavailable = create?.artUnavailable === true;
  if (!create) {
    try {
      requiresArt = host.requiresArtSource?.(item) === true;
      if (typeof host.commitArtEdits === 'function' && typeof host.getArtSource === 'function') {
        artSource = host.getArtSource(item);
      }
    } catch (error) {
      requiresArt = true;
      console.warn('[CardEdit] Artwork source lookup failed:', error);
    }
  }
  let checkedArt = Boolean(artSource || requiresArt);
  // Existing ordinary tiles publish their generated base and effective model
  // together. An effective model alone cannot supply the original for Reset.
  if (!isCustomCard(item.cardJson) && !item.baseModel) return;
  let base = baseOf(item);
  let current = item.model || base;
  let resetTo = 'base';
  let customState = null;
  let compositionBaseModel = base;
  if (isCustomCard(item.cardJson)) {
    const type = item.cardJson.customCard;
    // The current artwork capability belongs to the tile and its edit group.
    // Ordinary type choices reuse that artwork draft with the new geometry.
    let checkedType = Boolean(artSource && !create && !tx && item.origin === 'custom');
    let bases = {};
    try {
      if (!checkedArt || checkedType) {
        // Checked local copies already retain their printed source and set
        // number. Type defaults need only the unsourced form values.
        const defaultsCard = create?.localTypeDefaults ? { ...item.cardJson, sourceId: null } : item.cardJson;
        bases = await mapCustomBases(defaultsCard, item.artIndex, host.restoredCustomArtwork?.(item), checkedType ? item : null);
      }
    } catch (error) {
      if (!checkedType) throw error;
      checkedType = false;
      console.warn('[CardEdit] Checked type preparation unavailable:', error);
    }
    if (checkedArt) bases[type] = item.baseModel;
    if (request !== openRequests || deckInstance !== host.getDeckInstance?.() ||
        options?.transaction?.isCurrent?.() === false) {
      if (create?.art && create.art !== item.customArtUrl) releaseObjectUrl(create.art);
      options?.transaction?.discard();
      return;
    }
    let prospective = null;
    // Only a real prospective reservation can give an uncommitted tile its
    // own independently retained artwork draft.
    if (create && tx && ('prepareArt' in tx || 'acceptArtDraft' in tx)) {
      prospective = { tx, item, attempt: null, descriptor: null, selected: false, carry: null, pending: false,
        current: () => request === openRequests && deckInstance === host.getDeckInstance?.() && tx.isCurrent?.() === true };
      const prepared = retryArtCleanup() ? await prepareCreatorArt(prospective, item.cardJson)
        : { ok: false, reason: 'refused' };
      if (!prospective.current() || prepared.reason === 'stale') {
        tx.discard();
        return;
      }
      if (prepared.ok === true) {
        prospective.descriptor = prepared;
        prospective.selected = true;
        artSource = prepared.artSource;
        bases[type] = prepared.proposal.base;
        checkedArt = true;
      } else if (prepared.reason === 'unavailable') {
        // An explicitly unavailable initial source has never been selected.
        // Preserve ordinary Add, but make artwork unavailability visible.
        prospective = null;
        initialArtUnavailable = true;
      } else {
        // A refused/malformed checked preparation cannot authorize legacy Add.
        checkedArt = true;
      }
    }
    base = bases[type];
    current = { ...(prospective?.descriptor && create.context !== 'copy' ? base : item.model || base) };
    if (options?.transaction || create?.context === 'copy') {
      delete current.descAccepted;
      delete current.pendDescAccepted;
    }
    compositionBaseModel = base;
    resetTo = 'saved';
    // Opened again before the last open showed (a quick double click): drop that one's photo
    if (custom?.art && custom.art !== editingItem?.customArtUrl) releaseObjectUrl(custom.art);
    customState = {
      onCreate: create?.onCreate,
      commitCopy: create?.commitCopy,
      context: create?.context,
      type,
      bases,
      lastShown: Object.fromEntries(FIELDS.map((field) => [field.id, type])),
      savedTypeLine: { line: current.typeLine, type },
      userTypeLine: { line: current.typeLine, type },
      values: { ...current },
      untouched: { ...current },
      art: checkedArt ? null : create?.art ?? item.customArtUrl,
      artIndex: item.artIndex,
      checkedType,
      prospective,
    };
  }
  if (!base) {
    options?.transaction?.discard();
    return;
  }
  const lang = host.getLang();
  if (options?.transaction && !customState) {
    current = { ...current };
    delete current.descAccepted;
    delete current.pendDescAccepted;
  }
  // Read the actual committed group (or the split's detached copy) once the
  // opening has survived its awaits. Copy creation has its own source record.
  const record = (options?.transaction?.overrides ?? host.overrides).get(editKeyOf(item));
  const seed = create?.context === 'copy' ? create.edits : record;
  const nextManual = seed === undefined || isCheckedEditRecord(seed)
    ? Object.fromEntries(CHECKED_MANUAL_KEYS
      .filter((key) => Object.hasOwn(seed ?? {}, key)).map((key) => [key, seed[key]]))
    : null;
  const nextTypography = Object.fromEntries(STORED_TYPOGRAPHY_KEYS
    .filter((key) => nextManual && Object.hasOwn(seed ?? {}, key)).map((key) => [key, seed[key]]));
  const invalidTypography = Object.entries({ ...NAME_STYLE_CHOICES, pendulumSize: PENDULUM_SIZES })
    .some(([key, choices]) => [base, nextTypography].some((record) =>
      Object.hasOwn(record, key) && !choices.includes(record[key])));
  if (!nextManual || invalidTypography || Object.values(nextManual).some((value) => typeof value !== 'string')) {
    if (create?.art && create.art !== item.customArtUrl) releaseObjectUrl(create.art);
    options?.transaction?.discard();
    throw new TypeError(invalidTypography ? 'Invalid saved name appearance or Pendulum size' : 'Invalid raw manual text');
  }
  current = { ...current, ...nextTypography };
  for (const key of SHRINK_KEYS) {
    current[key] = Object.hasOwn(nextTypography, key) ? nextTypography[key] : modelValue(base, key);
    fitChoices[key] = current[key];
  }
  for (const key of CHECKED_MANUAL_KEYS) {
    if (Object.hasOwn(nextManual, key)) current[key] = nextManual[key];
    else if (create?.context !== 'copy') current[key] = modelValue(base, key);
  }
  if (customState) {
    // The draft starts with the saved choice even when the current type
    // (Skill) has no visible passcode inputs to read back.
    if (base.cardCategory === 'skill') {
      current.passcodeChoice = seed?.passcodeChoice ?? '';
      current.passcodeCustom = seed?.passcodeCustom ?? '';
    }
    customState.values = { ...current };
    customState.untouched = { ...current };
    customState.untouchedManual = { ...nextManual };
    customState.savedTypeLine = { line: current.typeLine, type: customState.type };
    customState.userTypeLine = { ...customState.savedTypeLine };
  }
  manualDraft = nextManual;
  typographyDraft = nextTypography;
  checkedPreview = null;
  custom = customState;
  transaction = tx;
  editingItem = item;
  editingDeckInstance = deckInstance;
  cardsEditPreview = null;
  const opening = ++openings;
  const currentOpening = () => request === openRequests && stillOpen(opening) && editingItem === item;
  draftRevision++;
  saving = false;
  pickerQuality.clear();
  showPreviewStatus([], lang);
  invalidateTextFit();
  for (const id of Object.keys(PICKER_SOURCE_FAMILY)) {
    showPickerStatus(document.getElementById(id));
  }

  // The group's saved choices; a custom copy starts from those of the tile it copies
  let saved = storedComposition(base, record);
  if (custom && create?.context === 'copy') {
    saved = seedComposition(current, compositionBase(base), storedComposition(current, create.edits));
  }
  composition?.ui.destroy();
  const draft = createCompositionDraft({ base: compositionBase(compositionBaseModel), saved, resetTo });
  composition = {
    draft,
    lang,
    assetMode: host.getAssetMode?.(),
    ui: mountCompositionControls(dom.form, {
      draft,
      lang,
      assetMode: host.getAssetMode?.(),
      t,
      onChange: refreshEditState,
      buildPicker,
      watchImages: watchPickerImages,
    }),
  };

  if (custom) {
    buildCardTypeSelect(lang);
    selectCustomType(custom.type);
  }
  showHeading(lang);
  dom.customBox.hidden = !custom;
  dom.resetAllBtn.hidden = Boolean(custom && !transaction?.pending);
  showFieldsFor(base, lang);
  for (const btn of dom.form.querySelectorAll('[data-reset-field]')) {
    btn.title = t(lang, 'editFieldResetTooltip');
  }
  dom.resetAllBtn.title = t(lang, 'editResetAllTooltip');
  dom.artUploadBtn.title = t(lang, 'cardUploadArtTooltip');
  dom.artResetBtn.title = t(lang, 'cardResetArtTooltip');
  dom.artPrevBtn.title = t(lang, 'cardPrevArtLabel');
  dom.artNextBtn.title = t(lang, 'cardNextArtLabel');
  for (const btn of [dom.artUploadBtn, dom.artResetBtn]) btn.setAttribute('aria-label', btn.title);
  dom.artResetBtn.hidden = !custom?.art;
  if (custom) syncArtSwitch();
  dom.artPrevBtn.disabled = false;
  dom.artNextBtn.disabled = false;
  dom.cardType.disabled = checkedArt && !custom?.prospective && !custom?.checkedType;
  dom.legendaryStats.disabled = dom.cardType.disabled;
  dom.artUploadBtn.hidden = checkedArt;
  if (checkedArt) {
    dom.artResetBtn.hidden = true;
    if (!custom?.prospective?.tx.loadArtChoice) dom.artSwitch.hidden = true;
  }
  writeForm(base, current);
  formBase = custom ? null : base;
  composition.ui.render();
  syncRows();
  showScope(item, lang);
  showHistoryNote(item);

  if (checkedArt) {
    clearPublishedPreview(lang);
    if (!dom.modal.open) openWorkspace();
    if (!currentOpening()) return;
    startArtOpening(artSource, item, base, custom?.prospective?.descriptor);
  } else if (initialArtUnavailable) {
    mountArtEditor();
    dom.artSection.hidden = false;
    dom.artEditorContainer.hidden = true;
    setArtNotice(dom.artPreviewNotice, null);
    setArtNotice(dom.artCommitNotice, 'artEditorUnavailable');
  }
  // The shared canvas belongs to its last completed draw, not to whichever form is about to open.
  // Keep the old picture and fit only for a matching restored same-card model; a discarded edit,
  // different tile, deck, language, artwork or quality must start with an empty preview instead.
  if (!checkedArt && (publishedPreview?.item !== item || publishedPreview.deckInstance !== deckInstance ||
      publishedPreview.key !== previewStateKey(draftModel(base, lang), host.getWatermark(), host.getAssetMode?.(), lang))) {
    clearPublishedPreview(lang);
  }

  if (!dom.modal.open) openWorkspace();
  if (!currentOpening()) return;
  dom.artworkTab.disabled = !dom.artSection || dom.artSection.hidden;
  dom.previewControls.hidden = !artOpening?.ready;
  mountDialogTypography(lang);
  refreshEditState();
  loadVisiblePickerImages();
}

// A source can retire or recover without changing the displayed model. Leave
// the draft, preview and focus alone, even if the user typed during the draw.
export function refreshCardEditHistory(item) {
  if (item === editingItem && stillOpen(openings)) showHistoryNote(item);
}

function showHistoryNote(item) {
  const note = item && !custom ? host.historyNote?.(item, manualDraft) ?? '' : '';
  if (dom.historyNote.textContent !== note) dom.historyNote.textContent = note;
  dom.historyNote.hidden = !note;
}

/**
 * The line under the heading that says how far the edits reach (P02 getEditScope): this copy alone,
 * or every copy on every tile sharing the group. Absent markup or host leaves it out.
 */
function showScope(item, lang) {
  const el = dom.scope;
  if (!el) return;
  // A split copy is edited alone; any other tile shares its group's edits with every copy in it
  const scope = transaction ? { copies: 1, tiles: 1 } : host.getEditScope?.(item);
  if (!scope || custom?.context) {
    el.hidden = true;
    return;
  }
  el.hidden = false;
  el.textContent = t(lang, scope.copies > 1 ? 'editScopeShared' : 'editScopeOne', scope);
}

/**
 * Closes the dialog. `reason` is 'save' (the draft was committed), or 'dismiss' (Cancel, ×, Escape, a
 * click outside, another opening): a dismissed split draft is discarded through its transaction,
 * once, and nothing in the deck's edits changes. A photo picked here and not saved is dropped.
 */
function closeDialog(reason = 'dismiss') {
  cancelInputSelection();
  cancelCustomUpload();
  openRequests++;
  const tx = transaction;
  const item = editingItem;
  transaction = null;
  nameStyleControls?.destroy();
  pendulumSizeControl?.destroy();
  for (const control of effectSyntaxControls) control.destroy();
  effectSyntaxControls = [];
  nameStyleControls = null;
  pendulumSizeControl = null;
  dom.nameStyle.inert = false;
  dom.pendulumSize.inert = false;
  dom.customBox.inert = false;
  setArtNotice(dom.saveNotice, null);
  retireArtOpening();
  if (dom.artSection) {
    dom.artSection.hidden = true;
    setArtNotice(dom.artCommitNotice, null);
    setArtNotice(dom.artPreviewNotice, null);
  }
  dom.editFields.inert = false;
  dom.closeBtn.disabled = false;
  dom.cancelBtn.disabled = false;
  showHistoryNote(null);
  const wasOpen = dom.modal.open;
  if (wasOpen) dom.modal.close();
  releaseWorkspace();
  if (custom?.art && custom.art !== item?.customArtUrl) releaseObjectUrl(custom.art);
  composition?.ui.destroy();
  composition = null;
  typographyDraft = null;
  checkedPreview = null;
  cardsEditPreview = null;
  manualDraft = null;
  pickerQuality.clear();
  previewFailures = [];
  editingItem = null;
  editingDeckInstance = null;
  custom = null;
  formBase = null;
  draftRevision++;
  if (tx && reason !== 'save') tx.discard();
  // Resume the host after draft cleanup even if the native close event is delayed.
  if (wasOpen && !dom.modal.open) host.onClosed?.();
}

/**
 * The host owns the actual atomic transition. Keep the exact opening and its
 * artwork holders live until the host finishes validating the submitted draft.
 */
async function commitBoundArt(edits, artDraft) {
  const bound = artOpening;
  const item = editingItem;
  const tx = transaction;
  const opening = openings;
  const revision = draftRevision;
  const sameOpening = () => artOpening === bound && editingItem === item &&
    openings === opening && transaction === tx;
  const isCurrent = () => bound.current() && revision === draftRevision &&
    artEditor.blocked() !== 'stale' &&
    (artDraft === null || (artDraft.isCurrent() === true && checkedPreviewReady()));
  if (!bound.ready) return;
  if (!isCurrent()) {
    if (sameOpening()) closeDialog('dismiss');
    return;
  }
  saving = true;
  syncProspectiveControls();
  if (custom?.prospective) {
    dom.closeBtn.disabled = true;
    dom.cancelBtn.disabled = true;
  }
  syncSaveButton();
  dom.resetAllBtn.disabled = true;
  setArtNotice(dom.artCommitNotice, null);
  let result;
  try {
    result = await host.commitArtEdits({
      item,
      transaction: tx,
      edits: structuredClone(edits),
      artSource: bound.source,
      artDraft,
      customType: changedCheckedCustomType(),
      copyCardsPreview(copy) {
        const paint = cardsEditPreview;
        if (artDraft === null || previewBusy || !paint?.current() || !isCurrent()) return null;
        const lang = host.getLang();
        const key = previewStateKey(draftModel(dialogBase(), lang), host.getWatermark(), host.getAssetMode?.(), lang);
        if (paint.key !== key || dom.preview.getContext('2d')?.isContextLost?.()) return null;
        paint.assertCurrent();
        return copy(dom.preview, paint.generations);
      },
      isCurrent,
    });
  } catch (error) {
    console.warn('[CardEdit] Artwork commit refused:', error);
  }
  if (!sameOpening()) return;
  saving = false;
  if (custom?.prospective) {
    dom.closeBtn.disabled = false;
    dom.cancelBtn.disabled = false;
  }
  // The old root can be deliberately retired by an accepted commit. Close
  // that exact opening on success without querying that old root again.
  if (result?.ok === true) {
    closeDialog('save');
  } else if (!bound.current()) {
    closeDialog('dismiss');
  } else if (artEditor.blocked() === 'stale') {
    refreshEditState();
  } else if (result?.reason === 'stale') {
    closeDialog('dismiss');
  } else {
    refreshEditState();
    if (sameOpening()) {
      nameStyleControls?.render();
      if (sameOpening()) setArtNotice(dom.artCommitNotice, editRefusalKey(result?.reason));
    }
  }
}

/**
 * Submit a detached copy. The host installs its new group, edits and photo
 * together, then acknowledges ownership of the exact item. On refusal the
 * photo stays with this opening and its usual dismissal handles release.
 */
async function commitCustomCopy(edits, base) {
  const opened = custom;
  if (typeof opened.commitCopy !== 'function') {
    setArtNotice(dom.saveNotice, 'artCommitRefused');
    return;
  }
  const item = editingItem;
  const group = editKeyOf(item);
  const request = openRequests;
  const opening = openings;
  const revision = draftRevision;
  const store = editStore();
  const initialCard = item.cardJson;
  const initialPhoto = item.customArtUrl;
  const { type, artIndex, art: customArtUrl } = opened;
  const sameOpening = () => request === openRequests && openings === opening &&
    editingItem === item && custom === opened;
  const isCurrent = () => sameOpening() && stillOpen(opening) && saving &&
    revision === draftRevision && editStore() === store && editKeyOf(item) === group &&
    item.cardJson === initialCard && item.customArtUrl === initialPhoto &&
    opened.type === type && opened.artIndex === artIndex && opened.art === customArtUrl &&
    dialogBase() === base && checkedPreviewReady();

  saving = true;
  dom.editFields.inert = true;
  dom.customBox.inert = true;
  setArtNotice(dom.saveNotice, null);
  syncSaveButton();
  let result;
  try {
    if (isCurrent()) {
      result = await opened.commitCopy({
        item,
        cardJson: structuredClone({ ...initialCard, customCard: type }),
        artIndex,
        customArtUrl,
        edits: structuredClone(edits),
        isCurrent,
      });
    }
  } catch (error) {
    console.warn('[CardEdit] Custom copy commit refused:', error);
  }
  if (!sameOpening() || !dom.modal.open) return;
  if (result?.ok === true) {
    closeDialog('save');
    return;
  }
  if (result?.reason === 'stale' || !stillOpen(opening)) {
    closeDialog('dismiss');
    return;
  }
  saving = false;
  dom.editFields.inert = false;
  dom.customBox.inert = false;
  refreshEditState();
  if (sameOpening() && stillOpen(opening)) {
    nameStyleControls?.render();
    if (sameOpening() && stillOpen(opening)) setArtNotice(dom.saveNotice, 'artCommitRefused');
  }
}

function editRefusalKey(reason) {
  switch (reason) {
    case 'title': return 'editNameStyleUnavailable';
    case 'frame': return 'editSaveFrameUnavailable';
    case 'stale': return 'editSaveCheckStale';
    default: return 'artCommitRefused';
  }
}

/** An unbound edit and Reset All share the same group/material preflight. */
async function commitUnboundEdit(edits, base, { resetAll = false } = {}) {
  const item = editingItem;
  const opening = openings;
  const request = openRequests;
  const sameOpening = () => editingItem === item && openings === opening && openRequests === request;
  const tx = transaction;
  const openedCustom = custom;
  const appliesCustomDraft = !resetAll && Boolean(openedCustom);
  const { cardJson: originalCard, artIndex: originalArtIndex, customArtUrl: originalPhoto } = item;
  const cardJson = appliesCustomDraft ? { ...originalCard, customCard: openedCustom.type } : originalCard;
  const artIndex = appliesCustomDraft ? openedCustom.artIndex : originalArtIndex;
  const customArtUrl = appliesCustomDraft ? openedCustom.art : originalPhoto;
  const needsPreparation = resetAll || (tx ? tx.pending === true : !openedCustom?.context);
  const key = editKeyOf(item);
  const store = editStore();
  const saved = store.get(key);
  let submittedEdits = edits;
  saving = true;
  if (needsPreparation) {
    const revision = draftRevision;
    const resetAllWasDisabled = dom.resetAllBtn.disabled;
    const isCurrent = () => sameOpening() && stillOpen(opening) && saving &&
      transaction === tx && tx?.isCurrent?.() !== false && !artOpening && custom === openedCustom &&
      draftRevision === revision && editStore() === store && editKeyOf(item) === key &&
      store.get(key) === saved && item.cardJson === originalCard &&
      item.artIndex === originalArtIndex && item.customArtUrl === originalPhoto &&
      (!appliesCustomDraft || (openedCustom.type === cardJson.customCard &&
        openedCustom.artIndex === artIndex && openedCustom.art === customArtUrl)) &&
      dialogBase() === base && (resetAll || checkedPreviewReady());
    dom.editFields.inert = true;
    dom.customBox.inert = true;
    dom.resetAllBtn.disabled = true;
    setArtNotice(dom.saveNotice, null);
    syncSaveButton();
    let failure = 'refused';
    try {
      if (!isCurrent()) failure = 'stale';
      else if (typeof host.prepareEditSave === 'function') {
        submittedEdits = structuredClone(edits);
        const result = await host.prepareEditSave({
          item, transaction: tx, cardJson, artIndex, customArtUrl, edits: submittedEdits, isCurrent,
        });
        if (!isCurrent()) failure = 'stale';
        else if (result?.ok === true) {
          failure = 'stale';
          if (typeof result.isCurrent === 'function' && result.isCurrent() === true && isCurrent()) failure = null;
        } else if (result?.ok === false) failure = result.reason ?? 'refused';
      }
    } catch (error) {
      console.warn('[CardEdit] Edit preparation refused:', error);
    }
    if (!sameOpening() || !dom.modal.open) return;
    if (failure !== null) {
      saving = false;
      dom.editFields.inert = false;
      dom.customBox.inert = false;
      dom.resetAllBtn.disabled = resetAllWasDisabled;
      syncSaveButton();
      if (sameOpening() && dom.modal.open) {
        if (draftRevision === revision) setArtNotice(dom.saveNotice, editRefusalKey(failure));
        nameStyleControls?.render();
        if (sameOpening() && dom.modal.open) pendulumSizeControl?.render();
      }
      return;
    }
  }

  if (appliesCustomDraft) {
    item.cardJson = cardJson;
    item.artIndex = artIndex;
    if (customArtUrl !== originalPhoto) {
      if (originalPhoto) releaseObjectUrl(originalPhoto);
      item.customArtUrl = customArtUrl;
    }
  }
  if (!tx) {
    if (Object.keys(submittedEdits).length > 0) store.set(key, submittedEdits);
    else store.delete(key);
  }
  if (needsPreparation) {
    // Both host paths start publication synchronously. Enter that path
    // before closing the dialog can dispatch focus events.
    const completion = tx ? tx.commit(submittedEdits) : host.onChange(key);
    if (sameOpening() && dom.modal.open) closeDialog('save');
    await completion;
    return;
  }
  const onCreate = openedCustom?.onCreate;
  closeDialog('save');
  if (tx) await tx.commit(submittedEdits);
  else await (onCreate ? onCreate(item) : host.onChange(key));
}

/**
 * Save: one coherent revision of the group's edits (text and composition, dormant choices
 * included), or, for a new custom card, exactly one new copy. A visible number the form refuses
 * blocks it, with the focus on that box and its explanation (a hidden one never does). A split copy
 * commits its split and edits together through its transaction.
 */
async function saveEdits() {
  const item = editingItem;
  const opening = openings;
  const request = openRequests;
  const sameOpening = () => editingItem === item && openings === opening && openRequests === request;
  if (!item || saving || !composition || custom?.upload ||
      (custom?.prospective && (custom.prospective.pending || !artOpening?.ready))) return;
  if (!stillOpen(openings)) {
    closeDialog('dismiss');
    return;
  }
  if (artOpening) {
    if (!artOpening.ready || !ensureCurrentArtOpening() || artEditor.blocked()) return;
  } else if (!custom?.context && host.requiresArtSource?.(item) === true) {
    closeDialog('dismiss');
    return;
  }
  rebaseForm();
  if (!sameOpening() || !stillOpen(opening)) return;
  if (!composition.draft.validity().ok) {
    selectEditorPanel(false);
    for (const section of dom.details.querySelectorAll(':scope > details')) section.open = true;
    composition.ui.focusFirstInvalid();
    return;
  }
  const base = dialogBase();
  if (!checkedPreviewReady(base)) {
    checkedPreview = null;
    syncSaveButton();
    drawPreview();
    return;
  }
  const key = editKeyOf(item);
  // A choice to print a box without its last lines that the card held stays only while its layout
  // stays as it was: a change asks again, even one back to the layout it was made for
  const store = editStore();
  const saved = store.get(key);
  const edits = host.keepFitApprovals(key, saved, editRecord(base), { item, base });
  if (artOpening) {
    let artDraft;
    try {
      syncDraftArtwork(base);
      artDraft = artEditor.captureDraft();
      if (artDraft.source !== artOpening.source || !artDraft.isCurrent()) {
        closeDialog('dismiss');
        return;
      }
    } catch (error) {
      if (artEditor.blocked() === 'stale') refreshEditState();
      else if (!artOpening.current()) closeDialog('dismiss');
      else {
        setArtNotice(dom.artCommitNotice, 'artCommitRefused');
        console.warn('[CardEdit] Artwork draft capture refused:', error);
      }
      return;
    }
    await commitBoundArt(edits, artDraft);
    return;
  }
  if (custom?.context === 'copy' && !transaction) {
    await commitCustomCopy(edits, base);
    return;
  }
  if (!sameOpening() || !stillOpen(opening)) return;
  await commitUnboundEdit(edits, base);
}

// Reset is an undoable text/composition draft action, including on a shared
// group. Artwork has its own reset. Only Save writes the group's edits.
async function resetAllEdits() {
  const item = editingItem;
  if (!item || !composition || saving || custom?.prospective) return;
  if (!stillOpen(openings)) {
    closeDialog('dismiss');
    return;
  }
  if (artOpening) {
    if (!artOpening.ready || !artOpening.current()) {
      closeDialog('dismiss');
      return;
    }
    if (!ensureCurrentArtOpening()) return;
  }
  if (!artOpening && !custom?.context && host.requiresArtSource?.(item) === true) {
    closeDialog('dismiss');
    return;
  }
  rememberChange();
  artEditor?.resetTextOutlines();
  const base = dialogBase();
  manualDraft = {};
  for (const key of Object.keys(typographyDraft)) delete typographyDraft[key];
  for (const key of EFFECT_BOXES) clearEffectFit(key);
  for (const field of FIELDS) {
    if (field.applies(base)) field.write(fieldValues(base, field));
  }
  composition.draft.resetAll();
  if (custom) {
    custom.values = { ...base };
    custom.untouched = { ...base };
    custom.untouchedManual = {};
    custom.lastShown = Object.fromEntries(FIELDS.map((field) => [field.id, custom.type]));
    custom.savedTypeLine = { line: base.typeLine, type: custom.type };
    custom.userTypeLine = { ...custom.savedTypeLine };
  }
  composition.ui.render();
  nameStyleControls?.render();
  invalidateTextFit();
  refreshEditState();
}

/**
 * Wires the dialog up once at startup.
 * @param {{ overrides: Map<string, object>, getLang: () => string, getWatermark: () => object,
 *   getCardText: () => object, getMagicWording: () => boolean, getShowNormal: () => boolean,
 *   getAssetMode: () => string, onLosslessError: (err: Error, assetMode: string) => void,
 *   keepFitApprovals: (cardId: string, before: object, after: object,
 *   editing: { item: object, base: object }) => object,
 *   onChange: (cardId: string) => Promise<void>,
 *   onClosed?: () => void,
 *   getArtSource?: (item: object) => object|null,
 *   openCutout?: (request: object) => Promise<boolean>,
 *   renewArtSource?: (item: object, source: object) => object|null|undefined,
 *   requiresArtSource?: (item: object) => boolean,
 *   commitArtEdits?: (submission: object) => Promise<{ok: boolean, reason?: string}>,
 *   prepareEditSave?: (submission: object) => Promise<{ok: boolean, isCurrent?: () => boolean, reason?: string}>,
 *   getEditScope?: (item: object) => { copies: number, tiles: number } }} options overrides,
 *   keepFitApprovals and onChange take the key of editKeyOf (the edit group); getAssetMode gives
 *   the card images (Lo-Fi 'standard' or Hi-Fi 'lossless') the pickers and the preview show, and
 *   onLosslessError is told when a lossless one fails
 */
export function initCardEditDialog(options) {
  host = options;
  const $ = (id) => document.getElementById(id);
  dom.modal = $('card-edit-modal');
  if (!dom.modal) return;
  // Keep dialog.open as the host's transaction boundary. show() lays the
  // editor out inside the workspace without a top-layer overlay or backdrop.
  document.querySelector('.preview-area').prepend(dom.modal);
  dom.form = $('card-edit-form');
  dom.details = $('card-edit-details');
  dom.artwork = $('card-edit-artwork');
  dom.previewRail = dom.form.querySelector('.card-edit-preview');
  dom.previewControls = $('card-edit-preview-controls');
  dom.detailsTab = $('card-edit-details-tab');
  dom.artworkTab = $('card-edit-artwork-tab');
  dom.cutoutBtn = $('card-edit-cutout-btn');
  dom.undo = $('card-edit-undo');
  dom.redo = $('card-edit-redo');
  dom.editFields = dom.form.querySelector('.card-edit-fields');
  dom.title = $('card-edit-title');
  dom.intro = $('card-edit-intro');
  dom.scope = $('card-edit-scope');
  dom.historyNote = document.createElement('p');
  dom.historyNote.id = 'card-edit-history';
  dom.historyNote.className = 'modal-hint';
  dom.historyNote.hidden = true;
  dom.historyNote.setAttribute('role', 'status');
  (dom.scope ?? dom.intro).after(dom.historyNote);
  dom.modal.setAttribute('aria-describedby',
    [dom.modal.getAttribute('aria-describedby'), dom.historyNote.id].filter(Boolean).join(' '));
  dom.closeBtn = $('card-edit-close-btn');
  dom.cancelBtn = $('card-edit-cancel-btn');
  dom.saveBtn = $('card-edit-save-btn');
  dom.saveNotice = document.createElement('p');
  dom.saveNotice.className = 'edit-hint is-warning';
  dom.saveNotice.setAttribute('role', 'status');
  dom.saveNotice.hidden = true;
  dom.saveBtn.parentElement.before(dom.saveNotice);
  dom.resetAllBtn = $('card-edit-restore-btn');
  dom.preview = $('card-edit-preview-canvas');
  dom.previewStatus = $('card-edit-preview-status');
  dom.previewRetry = $('card-edit-preview-retry');
  dom.customBox = $('card-edit-custom');
  dom.cardType = $('card-edit-card-type');
  dom.legendaryStatsBox = $('card-edit-legendary-stats-box');
  dom.legendaryStats = $('card-edit-legendary-stats');
  dom.artUploadBtn = $('card-edit-art-upload');
  dom.artInput = $('card-edit-art-input');
  dom.artInput.accept = ART_ACCEPT;
  dom.artResetBtn = $('card-edit-art-reset');
  dom.artSwitch = $('card-edit-art-switch');
  dom.artPrevBtn = $('card-edit-art-prev');
  dom.artNextBtn = $('card-edit-art-next');
  dom.artLabel = $('card-edit-art-label');
  dom.name = $('card-edit-name');
  dom.nameStyle = document.createElement('div');
  dom.nameStyle.className = 'form-group card-edit-name-style';
  fieldEl('name').after(dom.nameStyle);
  dom.typeLine = $('card-edit-typeline');
  dom.typeLineOutline = $('card-edit-type-line-outline');
  dom.typeSlotsBox = $('card-edit-type-slots');
  dom.typeRace = $('card-edit-type-race');
  dom.typeRaces = $('card-edit-type-races');
  dom.typeSlots = [...dom.typeSlotsBox.querySelectorAll('select')];
  dom.typeCustom = $('card-edit-type-custom');
  dom.pendDesc = $('card-edit-pend');
  dom.pendulumSize = document.createElement('div');
  dom.pendulumSize.className = 'card-edit-pendulum-size';
  fieldEl('pendDesc').prepend(dom.pendulumSize);
  dom.desc = $('card-edit-desc');
  dom.descFit = $('card-edit-desc-fit');
  dom.pendDescFit = $('card-edit-pend-fit');
  dom.editionChoice = $('card-edit-edition');
  dom.editionCustom = $('card-edit-edition-custom');
  dom.setCodeChoice = $('card-edit-set-code');
  dom.setCodeCustom = $('card-edit-set-code-custom');
  dom.passcodeChoice = $('card-edit-passcode');
  dom.passcodeCustom = $('card-edit-passcode-custom');
  dom.watermarkTextChoice = $('card-edit-watermark');
  dom.watermarkTextCustom = $('card-edit-watermark-custom');

  wireWorkspace();
  wireInputSelection();

  // The P07 preview pan target is outside the inert editor fields. Capture
  // before its own listeners, including moves from a captured pointer that
  // started before Add. Leave pointerup/cancel alone to settle the gesture.
  for (const eventName of ['pointerdown', 'pointermove']) {
    dom.form.addEventListener(eventName, (event) => {
      if (custom?.prospective && saving) {
        event.preventDefault();
        event.stopImmediatePropagation();
      }
    }, true);
  }
  // Install before P07 is mounted: its document capture listener otherwise
  // undoes an active gesture on Escape, changing the submitted snapshot.
  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && custom?.prospective && saving) {
      event.preventDefault();
      event.stopImmediatePropagation();
    }
  }, true);

  for (const control of [dom.cardType, dom.legendaryStats]) {
    control.addEventListener('change', () => {
      syncLegendaryStats();
      switchCustomType(pickedCustomType());
    });
  }
  dom.artUploadBtn.addEventListener('click', () => dom.artInput.click());
  dom.artInput.addEventListener('change', (e) => {
    const file = e.target.files?.[0];
    // Picking the same file again after a reset still fires 'change'.
    e.target.value = '';
    void uploadCustomArt(file);
  });
  dom.artResetBtn.addEventListener('click', () => {
    if (!custom || artOpening || custom.prospective || saving) return;
    cancelCustomUpload();
    syncSaveButton();
    if (host.canRestoreLegacyArt?.(editingItem, custom.artIndex) === false) {
      setArtNotice(dom.saveNotice, 'artRequiredRenderSourceUnavailable');
      return;
    }
    setArtNotice(dom.saveNotice, null);
    setCustomArt(null);
  });
  $('card-edit-art-prev').addEventListener('click', () => stepCustomArt(-1));
  $('card-edit-art-next').addEventListener('click', () => stepCustomArt(1));

  // The slots and the type line text follow each other; the text is what gets saved
  dom.typeSlotsBox.addEventListener('input', () => {
    if (!manualDraft || !stillOpen(openings) || !isMonster(dialogBase())) return;
    composeTypeLine();
    manualDraft.typeLine = dom.typeLine.value;
  });
  dom.typeLine.addEventListener('input', fillTypeSlots);
  // Programmatic writes and focus/change events do not create manual keys.
  for (const key of CHECKED_MANUAL_KEYS) {
    const field = FIELDS.find((f) => f.id === key);
    dom[key].addEventListener('input', () => {
      if (manualDraft && stillOpen(openings) && field.applies(dialogBase())) {
        manualDraft[key] = dom[key].value;
      }
    });
  }

  dom.editionCustom.addEventListener('input', () => {
    if (typographyDraft && stillOpen(openings)) typographyDraft.editionCustom = dom.editionCustom.value;
  });

  // Composition, typography and artwork controls report their own draft changes.
  const refreshFormEdit = (event) => {
    // Leaving Name after its input preview settled does not change that draft.
    if (event.type === 'change' && event.target === dom.name && manualDraft?.name === dom.name.value &&
        checkedPreview?.current() && checkedPreviewReady(dialogBase())) return;
    const path = event.composedPath();
    if (!event.target.hasAttribute('data-text-outline') && !isCompositionControl(event.target) &&
        !path.includes(dom.nameStyle) &&
        !path.includes(dom.pendulumSize) && !dom.artEditorContainer?.contains(event.target)) refreshEditState();
  };
  dom.form.addEventListener('input', refreshFormEdit);
  dom.form.addEventListener('change', refreshFormEdit);

  for (const key of CARD_TEXT_KEYS) {
    dom[`${key}Choice`].addEventListener('change', () => syncCardTextCustom(key));
  }

  for (const btn of dom.form.querySelectorAll('[data-reset-field]')) {
    btn.addEventListener('click', () => resetField(btn.dataset.resetField));
  }
  for (const el of [dom.descFit, dom.pendDescFit]) {
    el.addEventListener('click', (e) => {
      const btn = e.target.closest('[data-fit-action]');
      if (btn) chooseTextFit(el.dataset.fitBox, btn.dataset.fitAction, btn.dataset.undo);
    });
  }

  dom.closeBtn.addEventListener('click', () => closeDialog('dismiss'));
  dom.cancelBtn.addEventListener('click', () => closeDialog('dismiss'));
  dom.modal.addEventListener('cancel', (e) => {
    if (custom?.prospective && saving) e.preventDefault();
  });
  // Escape closes the dialog without closeDialog(). close() also fires this event, a task later:
  // by then the dialog may be open again (for another card), so only an event that still finds
  // it closed clears the state.
  dom.modal.addEventListener('close', () => {
    if (!dom.modal.open && editingItem) closeDialog('dismiss');
  });
  dom.form.addEventListener('submit', async (e) => {
    e.preventDefault();
    await saveEdits();
  });
  dom.resetAllBtn.addEventListener('click', resetAllEdits);
  dom.previewRetry?.addEventListener('click', retryPreview);
  for (const id of Object.keys(PICKER_SOURCE_FAMILY)) {
    $(`${id}-retry`)?.addEventListener('click', () => retryPicker($(id)));
  }
}

function cancelInputSelection() {
  if (inputSelectionFrame === null) return;
  cancelAnimationFrame(inputSelectionFrame);
  inputSelectionFrame = null;
}

function wireInputSelection() {
  const selector = 'input[data-select-all]';
  let composing = null;
  const select = (input) => {
    if (dom.modal.open && input === document.activeElement && input !== composing &&
        !input.disabled && !input.closest('[hidden], [inert]')) input.select();
  };
  dom.form.addEventListener('focusin', ({ target }) => {
    if (target.matches(selector)) select(target);
  });
  dom.form.addEventListener('click', (event) => {
    const input = event.target;
    if (!input.matches(selector) || event.button !== 0 || event.detail === 0 || input === composing) return;
    cancelInputSelection();
    select(input);
    // The native click can still move the caret after the event listener runs.
    inputSelectionFrame = requestAnimationFrame(() => {
      inputSelectionFrame = null;
      select(input);
    });
  });
  for (const type of ['pointerdown', 'keydown', 'input', 'focusout', 'compositionstart']) {
    dom.form.addEventListener(type, cancelInputSelection, true);
  }
  dom.form.addEventListener('compositionstart', ({ target }) => {
    if (target.matches(selector)) composing = target;
  });
  for (const type of ['focusout', 'compositionend']) {
    dom.form.addEventListener(type, ({ target }) => {
      if (composing === target) composing = null;
    });
  }
}

// Whether an event comes from a composition control (which reports its own changes)
function isCompositionControl(target) {
  return Boolean(
    target?.closest?.(COMPOSITION_FIELD_IDS.map((id) => `[data-edit-field="${id}"]`).join(', '))
  );
}


// Proposed checked editor contribution. The host owns root/instance/operation stamps, staged
// originals, other owner drafts and commit/rollback. Existing legacy dialog does not enter this
// path until a checked host supplies and reviews the complete binding.
// The host supplies an owned per-group plain data record, never CardEdits or a
// live object with accessor-backed state. Other owners' enumerable keys remain.
function isCheckedEditRecord(value) {
  if (value === null || typeof value !== 'object' ||
      ![Object.prototype, null].includes(Object.getPrototypeOf(value))) return false;
  return Reflect.ownKeys(value).every((key) => {
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    return typeof key === 'string' && descriptor?.enumerable === true && Object.hasOwn(descriptor, 'value');
  });
}

/** Sparse C06 own-key draft and one current source-selection attempt. Owner inputs and the
 * accepted source tuple are immutable in this scope; no live document or URL is mutated here.
 * isCurrent checks the exact captured owner stamp. acceptsSource validates exact accepted
 * source/content/number/provenance and matching owner request; both are synchronous predicates.
 */
export function createCheckedEditorDraft({ stamp, isCurrent, acceptsSource, source, edits }) {
  if (typeof isCurrent !== 'function' || typeof acceptsSource !== 'function' ||
      !isCheckedEditRecord(edits) ||
      isCurrent(stamp) !== true || acceptsSource(source, null, stamp) !== true || isCurrent(stamp) !== true) {
    throw new TypeError('Checked editor owner input is unavailable');
  }
  const manual = {};
  for (const key of CHECKED_MANUAL_KEYS) {
    if (!Object.hasOwn(edits, key)) continue;
    if (typeof edits[key] !== 'string') throw new TypeError('Invalid raw manual text');
    manual[key] = edits[key];
  }
  let acceptedSource = source;
  let acceptedTicket = null;
  let pending = null;
  let revision = 0;
  let retired = false;
  const current = () => !retired && isCurrent(stamp) === true;
  const requireCurrent = () => {
    if (!current()) throw new Error('Checked editor owner changed');
  };
  return {
    get revision() { return revision; },
    get pending() { return pending !== null; },
    manualValues: () => ({ ...manual }),
    acceptedSource: () => acceptedSource,
    setManual(key, value) {
      requireCurrent();
      if (!CHECKED_MANUAL_KEYS.includes(key) || typeof value !== 'string') {
        throw new TypeError('Invalid raw manual field');
      }
      manual[key] = value;
      revision++;
    },
    resetManual(key) {
      requireCurrent();
      if (!CHECKED_MANUAL_KEYS.includes(key)) throw new TypeError('Invalid raw manual field');
      delete manual[key];
      revision++;
    },
    resetAllManual() {
      requireCurrent();
      for (const key of CHECKED_MANUAL_KEYS) delete manual[key];
      revision++;
    },
    // Other active draft changes must also invalidate preview and fit attempts. A change
    // that invalidates source inputs must retire/restart the selection, not just call this.
    changed() {
      requireCurrent();
      revision++;
    },
    retireSourceSelection(ticket) {
      if (!current() || ticket !== pending || pending === null) return false;
      pending = null;
      revision++;
      return true;
    },
    beginSourceSelection() {
      requireCurrent();
      // The new token has unique object identity, even when the gallery index repeats.
      pending = Object.freeze({ revision: ++revision });
      return pending;
    },
    acceptSourceSelection(ticket, next) {
      if (!current() || ticket !== pending || pending === null) return false;
      if (acceptsSource(next, ticket, stamp) !== true) return false;
      if (!current() || ticket !== pending) return false;
      acceptedSource = next;
      acceptedTicket = ticket;
      pending = null;
      revision++;
      return true;
    },
    // Seal only for the current coherent owner root; the caller supplies the same revision's
    // complete other-owner edit values. Group commit/application belongs to P02.
    seal(expectedRevision, otherEdits) {
      requireCurrent();
      if (pending !== null) throw new Error('Original source selection is pending');
      if (!isCheckedEditRecord(otherEdits)) {
        throw new TypeError('Checked combined edits are unavailable');
      }
      if (expectedRevision !== revision || acceptsSource(acceptedSource, acceptedTicket, stamp) !== true) {
        throw new Error('Checked source or draft changed');
      }
      requireCurrent();
      if (pending !== null || expectedRevision !== revision) throw new Error('Checked draft changed');
      const merged = { ...otherEdits };
      for (const key of CHECKED_MANUAL_KEYS) delete merged[key];
      Object.assign(merged, manual);
      retired = true;
      return Object.freeze({ stamp, revision, source: acceptedSource, edits: Object.freeze(merged) });
    },
    discard() {
      retired = true;
      pending = null;
      revision++;
    },
  };
}
