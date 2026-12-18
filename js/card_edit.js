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
 * draft (Save applies it); "Reset all edits" removes every edit on the group at once. The artwork
 * has its own reset (↺ on the card) and is never changed here.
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
import { renderCard, measureCardText, fitApprovalLayout, fitApprovals } from './renderer.js';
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
  LINK_UNIT_KEYS,
  applyComposition,
  compositionBase,
  compositionFieldApplies,
  compositionSources,
} from './model.js';
import { createCompositionDraft, mountCompositionControls } from './composition_controls.js';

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
//   onChange(editGroupId), getEditScope?(item) }
let host = null;
const dom = {};
let editingItem = null;
let editingDeckInstance = null;
// Counts the openings of the dialog: what an earlier one asked for is left behind, even when the
// same card is opened again (see stillOpen)
let openings = 0;
let openRequests = 0;
// The split copy's transaction (P02, C01 split) while the dialog edits one, else null:
// { pending, overrides: Map, commit(edits) -> Promise<boolean>, discard() }
let transaction = null;
// The composition draft and its controls while the dialog is open: { draft, ui, lang }
let composition = null;
// Counts the changes to the draft, so a preview, error or fit of an older draft never shows
let draftRevision = 0;
// A Save under way: a second Save (a double press) adds nothing
let saving = false;
// Card creator mode, for a custom card (null otherwise): { onCreate (what Save hands a card that
// is not in the deck yet to), type, bases (the default model of every type), lastShown (field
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
      return { [choiceKey]: choice, [customKey]: choice === 'custom' ? dom[customKey].value : '' };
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
 * The text fields whose form value differs from the generated model.
 */
function collectEdits(base, values) {
  const edits = {};
  for (const field of FIELDS) {
    if (!field.applies(base)) continue;
    for (const key of field.keys) {
      if (!sameValue(values[key], modelValue(base, key))) edits[key] = values[key];
    }
  }
  return edits;
}

/**
 * The record Save stores for the group: the text edits and, when the draft holds any choice, its
 * C05 overrides (valid values, dormant ones included).
 */
function editRecord(base) {
  const record = collectEdits(base, readForm(base));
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
    showHeading(lang);
    showScope(item, lang);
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
  const tile = item.model || base;
  // Rebuilds the type slots, which drops what they hold, so the type line is written again. So is
  // every other field, unless it holds an edit that already reads as it should: typed text stays
  // as typed.
  showFieldsFor(base, lang);
  for (const field of FIELDS) {
    if (!field.applies(base)) continue;
    const was = field.applies(formBase);
    const values = fieldValues(was ? shown : tile, field);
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
  draftRevision++;
  if (dom.previewRetry) dom.previewRetry.disabled = true;
  rebaseForm();
  const base = dialogBase();
  const untouched = untouchedValues();
  const values = readForm(base);
  let anyEdited = false;
  for (const field of FIELDS) {
    const el = fieldEl(field.id);
    if (!el) continue;
    const edited =
      field.applies(base) && field.keys.some((k) => !sameValue(values[k], modelValue(untouched, k)));
    el.classList.toggle('is-edited', edited);
    anyEdited ||= edited;
  }
  const { draft } = composition;
  for (const id of COMPOSITION_FIELD_IDS) {
    const el = fieldEl(id);
    if (!el) continue;
    const edited = !el.hidden && draft.edited(id);
    el.classList.toggle('is-edited', edited);
    // A dormant choice counts too: Reset all clears it
    anyEdited ||= edited || Object.keys(draft.overrides).length > 0;
  }
  dom.resetAllBtn.disabled = !anyEdited && !editStore().has(editKeyOf(item));
  loadVisiblePickerImages();
  drawPreview();
}

let previewBusy = false;
let previewQueued = false;
let previewCanvas = null;
// Only a completed, requested-quality picture may be retained into a later opening, and only
// when it describes that opening's restored model of the very same runtime card and deck.
let publishedPreview = null;

/**
 * The model the draft prints now: the generated model, the text fields as typed, the composition's
 * active choices (never a dormant one), the card's text choices and, in the card creator, the
 * artwork Save gives the card.
 */
function draftModel(base, lang) {
  const edits = collectEdits(base, readForm(base));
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
  return model;
}

function previewStateKey(model, watermark, assetMode, lang) {
  return JSON.stringify([model, watermark, assetMode, lang]);
}

function clearPublishedPreview(lang) {
  publishedPreview = null;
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
      if (!item || !composition) break;
      const opening = openings;
      const revision = draftRevision;
      // Taken before anything is waited for: this drawing keeps to the images chosen now
      const assetMode = host.getAssetMode?.();
      const currentDraft = () => editingItem === item && stillOpen(opening) &&
        revision === draftRevision && !previewQueued;
      const current = () => currentDraft() && host.getAssetMode?.() === assetMode;
      let generations = [];
      const currentGeneration = () => generations.every(([id, generation]) => sourceGeneration(id) === generation);
      try {
        rebaseForm();
        const lang = host.getLang();
        const model = draftModel(dialogBase(), lang);
        const watermark = host.getWatermark();
        generations = compositionSources(model, watermark).map((assetId) => [assetId, sourceGeneration(assetId)]);
        previewCanvas ||= document.createElement('canvas');
        // A Hi-Fi file that fails is replaced by its own Lo-Fi file in this preview only (C04 view)
        const results = await renderCard(previewCanvas, model, watermark, assetMode, { policy: 'view' });
        const fit = await measureCardText(model);
        // Left behind meanwhile, its picture and fit are not shown: the dialog was closed or opened
        // again since (the same card can be opened again: see stillOpen), or the draft changed
        // (the drawing that follows shows it)
        if (!currentDraft()) continue;
        // Switched to other images meanwhile: the preview keeps its picture until those are drawn
        if (host.getAssetMode?.() !== assetMode || !currentGeneration()) {
          previewQueued = true;
          continue;
        }
        showTextFit(fit, lang);
        showPreviewStatus(results, lang);
        if (dom.preview.width !== previewCanvas.width) dom.preview.width = previewCanvas.width;
        if (dom.preview.height !== previewCanvas.height) dom.preview.height = previewCanvas.height;
        const pctx = dom.preview.getContext('2d');
        pctx.clearRect(0, 0, dom.preview.width, dom.preview.height);
        pctx.drawImage(previewCanvas, 0, 0);
        publishedPreview = results.every((result) => !result.failures?.length)
          ? { item, deckInstance: editingDeckInstance, key: previewStateKey(model, watermark, assetMode, lang) }
          : null;
      } catch (err) {
        if (!(err instanceof AssetSourceError)) throw err;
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
          host.onLosslessError?.(err, assetMode);
        }
      }
    } while (previewQueued);
  } catch (err) {
    console.error('[CardEdit] Preview failed:', err);
  } finally {
    previewBusy = false;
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
      text = `⚠ ${t(lang, 'fitShrunkOver', counts)}`;
      actions = ['accept'];
      undo = 'shrink';
    } else {
      text = `⚠ ${t(lang, 'fitOver', counts)}`;
      actions = ['shrink', 'accept'];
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
  if (!stillOpen(openings) || !fit) return;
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
 * text field takes its untouched value. Nothing else changes.
 */
function resetField(id) {
  if (!editingItem || !composition) return;
  rebaseForm();
  if (COMPOSITION_FIELD_IDS.includes(id)) {
    composition.ui.resetField(id);
  } else {
    const field = FIELDS.find((f) => f.id === id);
    if (!field) return;
    field.write(fieldValues(untouchedValues(), field));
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
async function mapCustomBases(cardJson, artIndex) {
  const bases = {};
  for (const key of Object.keys(CUSTOM_CARD_TYPES)) {
    bases[key] = await mapCustomCardToRenderModel(
      { ...cardJson, customCard: key },
      host.getLang(),
      host.getMagicWording(),
      host.getShowNormal(),
      artIndex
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
  const opened = custom;
  const count = editingItem.cardJson.card_images.length;
  const artIndex = (opened.artIndex + delta + count) % count;
  opened.artIndex = artIndex;
  syncArtSwitch();
  const bases = await mapCustomBases(editingItem.cardJson, artIndex);
  // Too late once the dialog has closed or stepped on
  if (custom !== opened || opened.artIndex !== artIndex) return;
  opened.bases = bases;
  setCustomArt(null);
}

/**
 * Sets the artwork Save will give a custom card. A photo picked here that is replaced is let go of
 * (see releaseObjectUrl); the card's own artwork is only replaced on Save.
 */
function setCustomArt(url) {
  if (custom.art && custom.art !== editingItem.customArtUrl) releaseObjectUrl(custom.art);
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
 * Switches a custom card to another type. A text field the new type prints keeps its value when
 * that value differs from the default of the type that last showed the field; otherwise it takes
 * the new type's default. The type line is built from the line as the user last left it and the
 * type it was on (see carryTypeLine), never from what an earlier switch made of it. Fields the new
 * type does not print keep their values while the dialog is open. The values Reset puts back
 * change by the same rules, from the saved type line. The composition draft keeps every explicit
 * choice (a dormant one returns when a type shows its field again) and drops a hidden box's
 * refused text, keeping its last valid number (see switchType in js/composition_controls.js).
 */
function switchCustomType(type) {
  const from = dialogBase();
  const to = custom.bases[type];
  const shown = readForm(from);
  if ('typeLine' in shown && !sameValue(shown.typeLine, custom.values.typeLine)) {
    custom.userTypeLine = { line: shown.typeLine, type: custom.type };
  }
  Object.assign(custom.values, shown);
  for (const field of FIELDS) {
    if (field.applies(from)) custom.lastShown[field.id] = custom.type;
  }
  const carryOver = (values, typeLine) => {
    const next = { ...values };
    for (const field of FIELDS) {
      if (!field.applies(to)) continue;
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
  custom.values = carryOver(custom.values, custom.userTypeLine);
  writeForm(to, custom.values);
  composition.draft.switchType(compositionBase(to));
  composition.ui.render();
  syncRows();
  refreshEditState();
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
    if (!custom.onCreate) hint = 'customCardHintReopen';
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

/**
 * Opens the dialog for a deck item, showing only the fields its card prints, filled from the
 * item's model and its group's saved edits. A custom card opens in the card creator's mode, from
 * its type's defaults while it has no model. `options`:
 * - for a custom card that is not in the deck yet: `onCreate` (what Save hands the new card to),
 *   `context` ('new' or 'copy'), `art` (a photo it starts with, as if picked here) and, for a copy,
 *   `edits` (the source group's record, whose choices it clones);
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
  const create = options?.onCreate ? options : null;
  let base = baseOf(item);
  let current = item.model || base;
  let resetTo = 'base';
  let customState = null;
  let compositionBaseModel = base;
  if (isCustomCard(item.cardJson)) {
    const type = item.cardJson.customCard;
    const bases = await mapCustomBases(item.cardJson, item.artIndex);
    if (request !== openRequests || deckInstance !== host.getDeckInstance?.() ||
        options?.transaction?.isCurrent?.() === false) {
      if (create?.art && create.art !== item.customArtUrl) releaseObjectUrl(create.art);
      options?.transaction?.discard();
      return;
    }
    base = bases[type];
    current = { ...(item.model || base) };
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
      context: create?.context,
      type,
      bases,
      lastShown: Object.fromEntries(FIELDS.map((field) => [field.id, type])),
      savedTypeLine: { line: current.typeLine, type },
      userTypeLine: { line: current.typeLine, type },
      values: { ...current },
      untouched: { ...current },
      art: create?.art ?? item.customArtUrl,
      artIndex: item.artIndex,
    };
  }
  if (!base) return;
  const lang = host.getLang();
  if (options?.transaction && !customState) {
    current = { ...current };
    delete current.descAccepted;
    delete current.pendDescAccepted;
  }
  custom = customState;
  transaction = options?.transaction ?? null;
  editingItem = item;
  editingDeckInstance = deckInstance;
  openings++;
  draftRevision++;
  saving = false;
  pickerQuality.clear();
  showPreviewStatus([], lang);
  invalidateTextFit();
  for (const id of Object.keys(PICKER_SOURCE_FAMILY)) {
    showPickerStatus(document.getElementById(id));
  }

  // The group's saved choices; a custom copy starts from those of the tile it copies
  const record = editStore().get(editKeyOf(item));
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
    dom.cardType.value = custom.type === 'legendary-stats' ? 'legendary' : custom.type;
    dom.legendaryStats.checked = custom.type === 'legendary-stats';
    syncLegendaryStats();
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
  writeForm(base, current);
  formBase = custom ? null : base;
  composition.ui.render();
  syncRows();
  showScope(item, lang);

  // The shared canvas belongs to its last completed draw, not to whichever form is about to open.
  // Keep the old picture and fit only for a matching restored same-card model; a discarded edit,
  // different tile, deck, language, artwork or quality must start with an empty preview instead.
  if (publishedPreview?.item !== item || publishedPreview.deckInstance !== deckInstance ||
      publishedPreview.key !== previewStateKey(draftModel(base, lang), host.getWatermark(), host.getAssetMode?.(), lang)) {
    clearPublishedPreview(lang);
  }

  refreshEditState();
  if (!dom.modal.open) dom.modal.showModal();
  loadVisiblePickerImages();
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
  if (!scope || custom?.onCreate) {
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
  openRequests++;
  const tx = transaction;
  const item = editingItem;
  transaction = null;
  if (dom.modal.open) dom.modal.close();
  if (custom?.art && custom.art !== item?.customArtUrl) releaseObjectUrl(custom.art);
  composition?.ui.destroy();
  composition = null;
  pickerQuality.clear();
  previewFailures = [];
  editingItem = null;
  editingDeckInstance = null;
  custom = null;
  formBase = null;
  draftRevision++;
  if (tx && reason !== 'save') tx.discard();
}

/**
 * Save: one coherent revision of the group's edits (text and composition, dormant choices
 * included), or, for a new custom card, exactly one new copy. A visible number the form refuses
 * blocks it, with the focus on that box and its explanation (a hidden one never does). A split copy
 * commits its split and edits together through its transaction.
 */
async function saveEdits() {
  const item = editingItem;
  if (!item || saving || !composition) return;
  if (!stillOpen(openings)) {
    closeDialog('dismiss');
    return;
  }
  rebaseForm();
  if (!composition.draft.validity().ok) {
    composition.ui.focusFirstInvalid();
    return;
  }
  saving = true;
  const base = dialogBase();
  const key = editKeyOf(item);
  // A choice to print a box without its last lines that the card held stays only while its layout
  // stays as it was: a change asks again, even one back to the layout it was made for
  const saved = editStore().get(key);
  const edits = host.keepFitApprovals(key, saved, editRecord(base), { item, base });
  const onCreate = custom?.onCreate;
  const tx = transaction;
  if (custom) {
    item.cardJson = { ...item.cardJson, customCard: custom.type };
    item.artIndex = custom.artIndex;
    if (custom.art !== item.customArtUrl) {
      if (item.customArtUrl) releaseObjectUrl(item.customArtUrl);
      item.customArtUrl = custom.art;
    }
  }
  if (tx) {
    closeDialog('save');
    await tx.commit(edits);
    return;
  }
  if (Object.keys(edits).length > 0) host.overrides.set(key, edits);
  else host.overrides.delete(key);
  closeDialog('save');
  await (onCreate ? onCreate(item) : host.onChange(key));
}

/**
 * Reset all edits. An ordinary group commits at once with no edits left (text, composition with its
 * dormant choices, fit choices, card text choices) and the dialog closes; the copies' identities,
 * art, type and every other group stay. On a split copy still being made (F6) the same resets go
 * to the draft only and the dialog stays open: nothing is committed until Save.
 */
async function resetAllEdits() {
  const item = editingItem;
  if (!item || !composition) return;
  if (!stillOpen(openings)) {
    closeDialog('dismiss');
    return;
  }
  if (transaction?.pending) {
    const base = dialogBase();
    for (const field of FIELDS) {
      if (field.applies(base)) field.write(fieldValues(base, field));
    }
    composition.draft.resetAll();
    if (custom) {
      custom.values = { ...base };
      custom.untouched = { ...base };
      custom.lastShown = Object.fromEntries(FIELDS.map((field) => [field.id, custom.type]));
      custom.savedTypeLine = { line: base.typeLine, type: custom.type };
      custom.userTypeLine = { ...custom.savedTypeLine };
    }
    composition.ui.render();
    refreshEditState();
    return;
  }
  const key = editKeyOf(item);
  host.overrides.delete(key);
  closeDialog('save');
  await host.onChange(key);
}

/**
 * Wires the dialog up once at startup.
 * @param {{ overrides: Map<string, object>, getLang: () => string, getWatermark: () => object,
 *   getCardText: () => object, getMagicWording: () => boolean, getShowNormal: () => boolean,
 *   getAssetMode: () => string, onLosslessError: (err: Error, assetMode: string) => void,
 *   keepFitApprovals: (cardId: string, before: object, after: object,
 *   editing: { item: object, base: object }) => object,
 *   onChange: (cardId: string) => Promise<void>,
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
  dom.form = $('card-edit-form');
  dom.title = $('card-edit-title');
  dom.intro = $('card-edit-intro');
  dom.scope = $('card-edit-scope');
  dom.closeBtn = $('card-edit-close-btn');
  dom.cancelBtn = $('card-edit-cancel-btn');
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
  dom.artResetBtn = $('card-edit-art-reset');
  dom.artSwitch = $('card-edit-art-switch');
  dom.artPrevBtn = $('card-edit-art-prev');
  dom.artNextBtn = $('card-edit-art-next');
  dom.artLabel = $('card-edit-art-label');
  dom.name = $('card-edit-name');
  dom.typeLine = $('card-edit-typeline');
  dom.typeSlotsBox = $('card-edit-type-slots');
  dom.typeRace = $('card-edit-type-race');
  dom.typeRaces = $('card-edit-type-races');
  dom.typeSlots = [...dom.typeSlotsBox.querySelectorAll('select')];
  dom.typeCustom = $('card-edit-type-custom');
  dom.pendDesc = $('card-edit-pend');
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

  for (const control of [dom.cardType, dom.legendaryStats]) {
    control.addEventListener('change', () => {
      syncLegendaryStats();
      switchCustomType(pickedCustomType());
    });
  }
  dom.artUploadBtn.addEventListener('click', () => dom.artInput.click());
  dom.artInput.addEventListener('change', (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setCustomArt(URL.createObjectURL(file));
    // Clear the input so picking the same file again after a reset still fires 'change'
    e.target.value = '';
  });
  dom.artResetBtn.addEventListener('click', () => setCustomArt(null));
  $('card-edit-art-prev').addEventListener('click', () => stepCustomArt(-1));
  $('card-edit-art-next').addEventListener('click', () => stepCustomArt(1));

  // The slots and the type line text follow each other; the text is what gets saved
  dom.typeSlotsBox.addEventListener('input', composeTypeLine);
  dom.typeLine.addEventListener('input', fillTypeSlots);

  // Any typing, picking or ticking updates the edited marks and the preview (the composition
  // controls tell refreshEditState of their own changes)
  dom.form.addEventListener('input', (e) => {
    if (!isCompositionControl(e.target)) refreshEditState();
  });
  dom.form.addEventListener('change', (e) => {
    if (!isCompositionControl(e.target)) refreshEditState();
  });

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
  dom.modal.addEventListener('click', (e) => {
    // The second click of a double click on a card (which opened the dialog) is not meant for it
    if (e.target === dom.modal && e.detail < 2) closeDialog('dismiss');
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

// Whether an event comes from a composition control (which reports its own changes)
function isCompositionControl(target) {
  return Boolean(
    target?.closest?.(COMPOSITION_FIELD_IDS.map((id) => `[data-edit-field="${id}"]`).join(', '))
  );
}
