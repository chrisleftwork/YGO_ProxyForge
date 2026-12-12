/**
 * Card edit dialog (✎ on each card) with a live preview: text, ATK/DEF, Attribute, Level/Rank,
 * Pendulum Scales, Link Arrows and Link Rating, the Spell/Trap icon, and the card's own choice of
 * the edition, set code, passcode and watermark text the sidebar sets for every card.
 *
 * Edits are stored per card ID as only the model fields that differ from the generated model.
 * They apply to every copy of the card: the preview grid, the browser PDF and the server PDF
 * all render item.model. Fields that were not edited still follow errata and language changes.
 * Each field has its own Reset, which puts that field back in the form (Save applies it);
 * "Reset all edits" removes every edit on the card at once. The artwork has its own reset
 * (↺ on the card) and is never changed here.
 *
 * Custom cards (js/custom_card.js) open in the card creator's mode: a card type picker under the
 * preview switches the frame, the fields and the type line slots' words, and edits are stored
 * against that type's defaults.
 * Beside the picker, the card's artwork can be uploaded or reset; Save makes it the card's own.
 */

import { t, translateAttribute, translateRace, translateSubtype, MONSTER_RACES } from './i18n.js';
import { renderCard, measureCardText, fitApprovalLayout, fitApprovals } from './renderer.js';
import { LINK_ARROW_ORDER, getAttributeAssetUrl, getIconAssetUrl, releaseObjectUrl } from './assets.js';
import { CUSTOM_CARD_TYPES, isCustomCard, mapCustomCardToRenderModel } from './custom_card.js';

const MONSTER_ATTRIBUTES = ['DARK', 'LIGHT', 'EARTH', 'WATER', 'FIRE', 'WIND', 'DIVINE'];

// Icons that can sit in the "[ Spell Card ]" / "[ Trap Card ]" brackets ('' = Normal, no icon)
const SPELL_TRAP_ICONS = {
  spell: ['', 'quick-play', 'continuous', 'equip', 'field', 'ritual'],
  trap: ['', 'continuous', 'counter'],
};
const ICON_LABEL_KEYS = {
  '': 'editIconNormal',
  'quick-play': 'editIconQuickPlay',
  continuous: 'editIconContinuous',
  equip: 'editIconEquip',
  field: 'editIconField',
  ritual: 'editIconRitual',
  counter: 'editIconCounter',
};

const MAX_LEVEL = 12;
const MAX_RANK = 13;
const MAX_SCALE = 13;
const MAX_LINK_RATING = LINK_ARROW_ORDER.length;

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

// Link Arrow picker cells, row by row around the artwork (null = the centre cell)
const ARROW_GRID = ['TL', 'T', 'TR', 'L', null, 'R', 'BL', 'B', 'BR'];

const isMonster = (b) => b.cardCategory === 'monster';
const isLink = (b) => b.frameType === 'link';
const isPendulum = (b) => Boolean(b.isPendulum);
const printsNormal = (b) => b.isNormalMonster || b.frameType === 'token';
const isSpellTrap = (b) => b.cardCategory === 'spell' || b.cardCategory === 'trap';
const maxLevel = (b) => (b.levelStyle === 'rank' ? MAX_RANK : MAX_LEVEL);

// { overrides: Map<cardId, object>, getLang(), getWatermark(), getCardText(), getMagicWording(),
//   getShowNormal(), onChange(cardId) }
let host = null;
const dom = {};
let editingItem = null;
let formArrows = new Set();
// Card creator mode, for a custom card (null otherwise): { onCreate (what Save hands a card that
// is not in the deck yet to), type, bases (the default model of every type), lastShown (field
// id -> the type that last showed it), savedTypeLine and userTypeLine (the type line as saved
// and as the user last left it, each { line, type } with the type it was made on), values (every
// field's value, hidden ones included), untouched (what the fields would hold had the user not
// touched them since the dialog opened: their Reset values), art (the artwork Save gives the
// card: its custom art, a photo picked here, or null for the blank one or the artwork its card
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
 * Value of a model field as the dialog sees it. Models made before the Pendulum Scale could
 * differ per side only have `pendScale`.
 */
function modelValue(model, key) {
  if (key === 'pendScaleLeft' || key === 'pendScaleRight') return model[key] ?? model.pendScale ?? null;
  return model[key] ?? null;
}

function arrowKey(arrows) {
  const lit = new Set(arrows || []);
  return LINK_ARROW_ORDER.filter((c) => lit.has(c)).join('-');
}

// Text boxes turn the API's "\r\n" line breaks into "\n", so those alone are not an edit
const asText = (v) => String(v ?? '').replace(/\r\n?/g, '\n');

function sameValue(a, b) {
  if (Array.isArray(a) || Array.isArray(b)) return arrowKey(a) === arrowKey(b);
  return asText(a) === asText(b);
}

/**
 * Whole number from a number box, clamped to [min, max]. An empty box keeps `fallback`.
 */
function readInt(input, min, max, fallback) {
  const raw = input.value.trim();
  if (raw === '') return fallback;
  const n = Math.round(Number(raw));
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, n));
}

function pickerValue(container) {
  return container.querySelector('input:checked')?.value ?? '';
}

function setPickerValue(container, value) {
  for (const input of container.querySelectorAll('input')) {
    input.checked = input.value === value;
  }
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
 * Every editable field: which cards print it (from the generated model), the model keys it
 * sets, and how it reads from / writes to the form.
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
    id: 'attribute',
    keys: ['attribute'],
    applies: isMonster,
    read: (b) => ({ attribute: pickerValue(dom.attributePicker) || modelValue(b, 'attribute') }),
    write: (v) => setPickerValue(dom.attributePicker, v.attribute ?? ''),
  },
  {
    id: 'level',
    keys: ['level'],
    applies: (b) => isMonster(b) && !isLink(b),
    read: (b) => ({ level: readInt(dom.level, 0, maxLevel(b), modelValue(b, 'level')) }),
    write: (v) => {
      dom.level.value = v.level ?? '';
    },
  },
  {
    // Dark Synchro Level stars can run from either side
    id: 'levelSide',
    keys: ['levelSide'],
    applies: (b) => b.frameType === 'dark-synchro',
    read: (b) => ({ levelSide: pickerValue(dom.levelSidePicker) || modelValue(b, 'levelSide') }),
    write: (v) => setPickerValue(dom.levelSidePicker, v.levelSide ?? ''),
  },
  {
    // Left and right share one box unless "different scales" is ticked
    id: 'pendScale',
    keys: ['pendScaleLeft', 'pendScaleRight'],
    applies: isPendulum,
    read: (b) => {
      if (dom.scaleSplit.checked) {
        return {
          pendScaleLeft: readInt(dom.scaleLeft, 0, MAX_SCALE, modelValue(b, 'pendScaleLeft')),
          pendScaleRight: readInt(dom.scaleRight, 0, MAX_SCALE, modelValue(b, 'pendScaleRight')),
        };
      }
      const both = readInt(dom.scaleBoth, 0, MAX_SCALE, modelValue(b, 'pendScaleLeft'));
      return { pendScaleLeft: both, pendScaleRight: both };
    },
    write: (v) => {
      dom.scaleSplit.checked = !sameValue(v.pendScaleLeft, v.pendScaleRight);
      dom.scaleBoth.value = v.pendScaleLeft ?? '';
      dom.scaleLeft.value = v.pendScaleLeft ?? '';
      dom.scaleRight.value = v.pendScaleRight ?? '';
      syncScaleSplit();
    },
  },
  {
    id: 'linkArrows',
    keys: ['linkArrows'],
    applies: isLink,
    read: () => ({ linkArrows: LINK_ARROW_ORDER.filter((c) => formArrows.has(c)) }),
    write: (v) => {
      formArrows = new Set(v.linkArrows || []);
      syncArrowButtons();
    },
  },
  {
    id: 'linkRating',
    keys: ['linkRating'],
    applies: isLink,
    read: (b) => ({ linkRating: readInt(dom.linkRating, 1, MAX_LINK_RATING, modelValue(b, 'linkRating')) }),
    write: (v) => {
      dom.linkRating.value = v.linkRating ?? '';
    },
  },
  {
    id: 'spellTrapIcon',
    keys: ['spellTrapIcon'],
    applies: isSpellTrap,
    read: () => ({ spellTrapIcon: pickerValue(dom.iconPicker) || null }),
    write: (v) => setPickerValue(dom.iconPicker, v.spellTrapIcon || ''),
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
  {
    id: 'atk',
    keys: ['atk'],
    applies: (b) => b.atk !== null && b.atk !== undefined,
    read: () => ({ atk: dom.atk.value.trim() }),
    write: (v) => {
      dom.atk.value = v.atk ?? '';
    },
  },
  {
    id: 'def',
    keys: ['def'],
    applies: (b) => b.def !== null && b.def !== undefined,
    read: () => ({ def: dom.def.value.trim() }),
    write: (v) => {
      dom.def.value = v.def ?? '';
    },
  },
  cardTextField('edition', () => true),
  cardTextField('setCode', () => true),
  // Skill cards print no passcode
  cardTextField('passcode', (b) => b.cardCategory !== 'skill'),
  cardTextField('watermarkText', () => true),
];

/**
 * Applies stored edits to a freshly generated model (the localized Attribute label follows an
 * edited Attribute).
 */
export function applyCardEdits(model, edits, lang) {
  if (!edits) return model;
  Object.assign(model, edits);
  if (edits.attribute) model.attributeLabel = translateAttribute(edits.attribute, lang);
  return model;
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

// What each field's Reset puts back
function untouchedValues() {
  return custom ? custom.untouched : dialogBase();
}

/**
 * The key a tile's edits are kept under. A card loaded by passcode keeps the passcode it was
 * loaded by, even when the API answers it as part of another card, so cards loaded by different
 * passcodes have their own edits. Tiles linked by ⧉ share their source's key; any other card uses
 * its card ID.
 */
export function editKeyOf(item) {
  return item.editKey ?? String(item.cardJson.id);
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
 * The model fields whose form value differs from the generated model.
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

// The fields whose controls showFieldsFor builds again
const REBUILT_FIELDS = new Set(['typeLine', 'attribute', 'spellTrapIcon']);

/**
 * A deck card's tile can be drawn again while its dialog is open, from a new generated model (the
 * Token stats arrive, the language changes). The form then takes the new model's values in every
 * field it had left as generated, and keeps the rest: what was changed here and the card's own
 * edits, explicit zeroes included. A field the new model prints and the old one did not shows what
 * the tile shows. Save then stores only those edits, and the preview shows what Save will print. A
 * custom card's defaults do not change while its dialog is open.
 */
function rebaseForm() {
  const item = editingItem;
  if (!item || custom || !formBase) return;
  const base = baseOf(item);
  if (base === formBase) return;
  const lang = host.getLang();
  const edits = collectEdits(formBase, readForm(formBase));
  const shown = applyCardEdits({ ...base }, edits, lang);
  const tile = item.model || base;
  // Rebuilds the pickers and the type slots, which drops what they hold, so those are written
  // again. So is every other field, unless it holds an edit that already reads as it should: typed
  // text stays as typed.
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

function syncScaleSplit() {
  const split = dom.scaleSplit.checked;
  dom.scaleBothRow.hidden = split;
  dom.scaleSidesRow.hidden = !split;
  syncHiddenNumbers();
}

// A number box the card does not show is left out of the form's checks, so a number it kept from
// another card type (Rank 13 after Xyz, then Spell or Link) cannot block Save. It keeps its value
// for a switch back, and its checks return when it shows again
function syncHiddenNumbers() {
  for (const input of dom.form.querySelectorAll('input[type="number"]')) {
    input.disabled = Boolean(input.closest('[hidden]'));
  }
}

// A text box for Custom text shows only while Custom text is chosen
function syncCardTextCustom(key) {
  dom[`${key}Custom`].hidden = dom[`${key}Choice`].value !== 'custom';
}

function syncArrowButtons() {
  for (const btn of dom.arrowGrid.querySelectorAll('[data-arrow]')) {
    const on = formArrows.has(btn.dataset.arrow);
    btn.classList.toggle('is-on', on);
    btn.setAttribute('aria-pressed', String(on));
  }
}

function toggleArrow(code) {
  if (formArrows.has(code)) {
    // No Link frame has zero arrows, so the last one stays on
    if (formArrows.size === 1) {
      dom.arrowHint.textContent = t(host.getLang(), 'editLinkLastArrow');
      dom.arrowHint.classList.add('is-warning');
      return;
    }
    formArrows.delete(code);
  } else {
    formArrows.add(code);
  }
  dom.arrowHint.textContent = t(host.getLang(), 'editLinkArrowsHint');
  dom.arrowHint.classList.remove('is-warning');
  // The Link Rating follows the number of arrows (it can still be changed on its own after)
  dom.linkRating.value = String(formArrows.size);
  syncArrowButtons();
  refreshEditState();
}

function buildArrowGrid() {
  dom.arrowGrid.replaceChildren(
    ...ARROW_GRID.map((code) => {
      if (!code) {
        const centre = document.createElement('span');
        centre.className = 'link-arrow-centre';
        centre.setAttribute('aria-hidden', 'true');
        return centre;
      }
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = `link-arrow link-arrow-${code}`;
      btn.dataset.arrow = code;
      btn.setAttribute('aria-pressed', 'false');
      btn.addEventListener('click', () => toggleArrow(code));
      return btn;
    })
  );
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
        icon.src = img;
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

function buildPickersFor(base, lang) {
  if (isMonster(base)) {
    buildTypeSlots(base, lang);
    const attrs = [...MONSTER_ATTRIBUTES];
    const current = modelValue(base, 'attribute');
    if (current && !attrs.includes(current)) attrs.push(current);
    buildPicker(
      dom.attributePicker,
      'card-edit-attribute',
      attrs.map((attr) => ({ value: attr, label: translateAttribute(attr, lang), img: getAttributeAssetUrl(attr) }))
    );
  }
  if (isSpellTrap(base)) {
    const icons = [...SPELL_TRAP_ICONS[base.cardCategory]];
    const current = base.spellTrapIcon || '';
    if (!icons.includes(current)) icons.push(current);
    buildPicker(
      dom.iconPicker,
      'card-edit-icon',
      icons.map((icon) => ({
        value: icon,
        label: t(lang, ICON_LABEL_KEYS[icon] || icon),
        img: icon ? getIconAssetUrl(icon) : null,
      }))
    );
  }
}

/**
 * Marks edited fields (which shows their Reset), enables "Reset all edits" and redraws the preview.
 */
function refreshEditState() {
  const item = editingItem;
  if (!item) return;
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
  dom.resetAllBtn.disabled = !anyEdited && !host.overrides.has(editKeyOf(item));
  drawPreview();
}

let previewBusy = false;
let previewQueued = false;
let previewCanvas = null;

/**
 * Renders the form's current state. Draws off-screen first so the preview never flashes blank;
 * calls that arrive while one is drawing collapse into one more redraw.
 */
async function drawPreview() {
  if (previewBusy) {
    previewQueued = true;
    return;
  }
  previewBusy = true;
  try {
    do {
      previewQueued = false;
      const item = editingItem;
      if (!item) break;
      rebaseForm();
      const base = dialogBase();
      const lang = host.getLang();
      const edits = collectEdits(base, readForm(base));
      const model = applyCardEdits({ ...base }, edits, lang);
      applyCardText(model, host.getCardText(), edits);
      // A custom card type's defaults have the blank artwork; the card's own, or a photo picked
      // here, goes on top
      if (custom?.art) {
        model.artworkUrl = custom.art;
        model.artworkFallbackUrl = '';
      }
      previewCanvas ||= document.createElement('canvas');
      await renderCard(previewCanvas, model, host.getWatermark());
      const fit = await measureCardText(model);
      if (editingItem !== item) continue;
      showTextFit(fit, lang);
      if (dom.preview.width !== previewCanvas.width) dom.preview.width = previewCanvas.width;
      if (dom.preview.height !== previewCanvas.height) dom.preview.height = previewCanvas.height;
      const pctx = dom.preview.getContext('2d');
      pctx.clearRect(0, 0, dom.preview.width, dom.preview.height);
      pctx.drawImage(previewCanvas, 0, 0);
    } while (previewQueued);
  } catch (err) {
    console.error('[CardEdit] Preview failed:', err);
  } finally {
    previewBusy = false;
  }
}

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
      btn.hidden = action === 'undo' ? !undo : !actions.includes(action);
      if (action === 'undo') btn.dataset.undo = undo;
    }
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
  if (!editingItem || !fit) return;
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

function resetField(id) {
  const field = FIELDS.find((f) => f.id === id);
  if (!editingItem || !field) return;
  rebaseForm();
  field.write(fieldValues(untouchedValues(), field));
  // Putting the arrows back also puts the Link Rating in step with them
  if (id === 'linkArrows') dom.linkRating.value = String(formArrows.size);
  refreshEditState();
}

/**
 * Shows only the fields a card prints, with the pickers, labels and ranges it needs.
 */
function showFieldsFor(base, lang) {
  buildPickersFor(base, lang);
  // Spell, Trap and Skill type lines are edited as text only
  dom.typeSlotsBox.hidden = !isMonster(base);
  dom.levelLabel.textContent = t(lang, base.levelStyle === 'rank' ? 'editRankLabel' : 'editLevelLabel');
  dom.level.max = String(maxLevel(base));
  for (const field of FIELDS) {
    const el = fieldEl(field.id);
    if (el) el.hidden = !field.applies(base);
  }
  // A card's watermark text stays while the watermark is off, so Save keeps it
  fieldEl('watermarkText').hidden = host.getWatermark().mode === 'none';
  // A row of fields disappears when none of its fields apply
  for (const row of dom.form.querySelectorAll('[data-edit-row]')) {
    row.hidden = [...row.querySelectorAll('[data-edit-field]')].every((el) => el.hidden);
  }
  syncHiddenNumbers();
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
  drawPreview();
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
 * Switches a custom card to another type. A field the new type prints keeps its value when that
 * value differs from the default of the type that last showed the field, clamped the way the
 * form clamps it; otherwise it takes the new type's default. The type line is built from the
 * line as the user last left it and the type it was on (see carryTypeLine), never from what an
 * earlier switch made of it. Fields the new type does not print keep their values while the
 * dialog is open. The values Reset puts back change by the same rules, from the saved type line.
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
    // Written into the form and read back, so they come out clamped
    writeForm(to, next);
    return Object.assign(next, readForm(to));
  };

  custom.type = type;
  showFieldsFor(to, host.getLang());
  custom.untouched = carryOver(custom.untouched, custom.savedTypeLine);
  custom.values = carryOver(custom.values, custom.userTypeLine);
  writeForm(to, custom.values);
  refreshEditState();
}

/**
 * Opens the dialog for a deck item, showing only the fields its card prints, filled from the
 * item's model. A custom card opens in the card creator's mode, from its type's defaults while it
 * has no model. `create` is given for a custom card that is not in the deck yet: Save hands the
 * card to `create.onCreate`, and `create.art` is a photo it starts with, as if picked here.
 */
export async function openCardEditDialog(item, create = null) {
  if (!dom.modal) return;
  const lang = host.getLang();
  let base = baseOf(item);
  let current = item.model || base;
  if (isCustomCard(item.cardJson)) {
    const type = item.cardJson.customCard;
    const bases = await mapCustomBases(item.cardJson, item.artIndex);
    base = bases[type];
    current = item.model || base;
    // Opened again before the last open showed (a quick double click): drop that one's photo
    if (custom?.art && custom.art !== editingItem?.customArtUrl) releaseObjectUrl(custom.art);
    custom = {
      onCreate: create?.onCreate,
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
    buildCardTypeSelect(lang);
    dom.cardType.value = type === 'legendary-stats' ? 'legendary' : type;
    dom.legendaryStats.checked = type === 'legendary-stats';
    syncLegendaryStats();
  } else {
    custom = null;
  }
  if (!base) return;
  editingItem = item;

  dom.title.textContent = t(lang, custom ? 'customCardTitle' : 'editModalTitle');
  dom.customBox.hidden = !custom;
  dom.resetAllBtn.hidden = Boolean(custom);
  showFieldsFor(base, lang);
  dom.arrowHint.textContent = t(lang, 'editLinkArrowsHint');
  dom.arrowHint.classList.remove('is-warning');
  for (const btn of dom.arrowGrid.querySelectorAll('[data-arrow]')) {
    btn.title = t(lang, `editArrow${btn.dataset.arrow}`);
    btn.setAttribute('aria-label', btn.title);
  }
  for (const btn of dom.form.querySelectorAll('[data-reset-field]')) {
    btn.title = t(lang, 'editFieldResetTooltip');
  }
  dom.resetAllBtn.title = t(lang, 'editResetAllTooltip');
  dom.artUploadBtn.title = t(lang, 'cardUploadArtTooltip');
  dom.artResetBtn.title = t(lang, 'cardResetArtTooltip');
  for (const btn of [dom.artUploadBtn, dom.artResetBtn]) btn.setAttribute('aria-label', btn.title);
  dom.artResetBtn.hidden = !custom?.art;
  if (custom) syncArtSwitch();
  writeForm(base, current);
  formBase = custom ? null : base;

  refreshEditState();
  if (!dom.modal.open) dom.modal.showModal();
}

function closeDialog() {
  if (dom.modal.open) dom.modal.close();
  // A photo picked here and not saved is dropped
  if (custom?.art && custom.art !== editingItem.customArtUrl) releaseObjectUrl(custom.art);
  editingItem = null;
  custom = null;
  formBase = null;
}

async function saveEdits() {
  const item = editingItem;
  if (!item) return;
  rebaseForm();
  const base = dialogBase();
  const cardId = editKeyOf(item);
  // A choice to print a box without its last lines that the card held stays only while its layout
  // stays as it was: a change asks again, even one back to the layout it was made for
  const saved = host.overrides.get(cardId);
  const edits = host.keepFitApprovals(cardId, saved, collectEdits(base, readForm(base)), { item, base });
  const onCreate = custom?.onCreate;
  if (custom) {
    item.cardJson = { ...item.cardJson, customCard: custom.type };
    item.artIndex = custom.artIndex;
    if (custom.art !== item.customArtUrl) {
      if (item.customArtUrl) releaseObjectUrl(item.customArtUrl);
      item.customArtUrl = custom.art;
    }
  }
  if (Object.keys(edits).length > 0) {
    host.overrides.set(cardId, edits);
  } else {
    host.overrides.delete(cardId);
  }
  closeDialog();
  await (onCreate ? onCreate(item) : host.onChange(cardId));
}

async function resetAllEdits() {
  const item = editingItem;
  if (!item) return;
  const cardId = editKeyOf(item);
  host.overrides.delete(cardId);
  closeDialog();
  await host.onChange(cardId);
}

/**
 * Wires the dialog up once at startup.
 * @param {{ overrides: Map<string, object>, getLang: () => string, getWatermark: () => object,
 *   getCardText: () => object, getMagicWording: () => boolean, getShowNormal: () => boolean,
 *   keepFitApprovals: (cardId: string, before: object, after: object,
 *   editing: { item: object, base: object }) => object,
 *   onChange: (cardId: string) => Promise<void> }} options overrides, keepFitApprovals (what
 *   Save keeps of the card's choices to print a box without its last lines) and onChange take the
 *   key of editKeyOf
 */
export function initCardEditDialog(options) {
  host = options;
  const $ = (id) => document.getElementById(id);
  dom.modal = $('card-edit-modal');
  if (!dom.modal) return;
  dom.form = $('card-edit-form');
  dom.title = $('card-edit-title');
  dom.closeBtn = $('card-edit-close-btn');
  dom.cancelBtn = $('card-edit-cancel-btn');
  dom.resetAllBtn = $('card-edit-restore-btn');
  dom.preview = $('card-edit-preview-canvas');
  dom.customBox = $('card-edit-custom');
  dom.cardType = $('card-edit-card-type');
  dom.legendaryStatsBox = $('card-edit-legendary-stats-box');
  dom.legendaryStats = $('card-edit-legendary-stats');
  dom.artUploadBtn = $('card-edit-art-upload');
  dom.artInput = $('card-edit-art-input');
  dom.artResetBtn = $('card-edit-art-reset');
  dom.artSwitch = $('card-edit-art-switch');
  dom.artLabel = $('card-edit-art-label');
  dom.name = $('card-edit-name');
  dom.typeLine = $('card-edit-typeline');
  dom.typeSlotsBox = $('card-edit-type-slots');
  dom.typeRace = $('card-edit-type-race');
  dom.typeRaces = $('card-edit-type-races');
  dom.typeSlots = [...dom.typeSlotsBox.querySelectorAll('select')];
  dom.typeCustom = $('card-edit-type-custom');
  dom.attributePicker = $('card-edit-attribute');
  dom.levelLabel = $('card-edit-level-label');
  dom.level = $('card-edit-level');
  dom.levelSidePicker = $('card-edit-level-side');
  dom.iconPicker = $('card-edit-icon');
  dom.scaleBothRow = $('card-edit-scale-both');
  dom.scaleBoth = $('card-edit-scale');
  dom.scaleSplit = $('card-edit-scale-split');
  dom.scaleSidesRow = $('card-edit-scale-sides');
  dom.scaleLeft = $('card-edit-scale-left');
  dom.scaleRight = $('card-edit-scale-right');
  dom.arrowGrid = $('card-edit-arrows');
  dom.arrowHint = $('card-edit-arrows-hint');
  dom.linkRating = $('card-edit-link-rating');
  dom.pendDesc = $('card-edit-pend');
  dom.desc = $('card-edit-desc');
  dom.descFit = $('card-edit-desc-fit');
  dom.pendDescFit = $('card-edit-pend-fit');
  dom.atk = $('card-edit-atk');
  dom.def = $('card-edit-def');
  dom.editionChoice = $('card-edit-edition');
  dom.editionCustom = $('card-edit-edition-custom');
  dom.setCodeChoice = $('card-edit-set-code');
  dom.setCodeCustom = $('card-edit-set-code-custom');
  dom.passcodeChoice = $('card-edit-passcode');
  dom.passcodeCustom = $('card-edit-passcode-custom');
  dom.watermarkTextChoice = $('card-edit-watermark');
  dom.watermarkTextCustom = $('card-edit-watermark-custom');

  buildArrowGrid();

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

  // Any typing, picking or ticking updates the edited marks and the preview
  dom.form.addEventListener('input', refreshEditState);
  dom.form.addEventListener('change', (e) => {
    // Once the user leaves a number box, show the number actually used (clamped, or the
    // original one if the box was emptied)
    const input = e.target;
    if (input instanceof HTMLInputElement && input.dataset.editKey && editingItem) {
      rebaseForm();
      const base = dialogBase();
      const field = FIELDS.find((f) => f.keys.includes(input.dataset.editKey));
      if (field) input.value = field.read(base)[input.dataset.editKey] ?? '';
    }
    refreshEditState();
  });

  for (const key of CARD_TEXT_KEYS) {
    dom[`${key}Choice`].addEventListener('change', () => syncCardTextCustom(key));
  }

  dom.scaleSplit.addEventListener('change', () => {
    // Splitting starts both sides from the shared value; joining keeps the left one
    if (dom.scaleSplit.checked) {
      dom.scaleLeft.value = dom.scaleBoth.value;
      dom.scaleRight.value = dom.scaleBoth.value;
    } else {
      dom.scaleBoth.value = dom.scaleLeft.value;
    }
    syncScaleSplit();
  });

  for (const btn of dom.form.querySelectorAll('[data-reset-field]')) {
    btn.addEventListener('click', () => resetField(btn.dataset.resetField));
  }
  for (const el of [dom.descFit, dom.pendDescFit]) {
    el.addEventListener('click', (e) => {
      const btn = e.target.closest('[data-fit-action]');
      if (btn) chooseTextFit(el.dataset.fitBox, btn.dataset.fitAction, btn.dataset.undo);
    });
  }

  dom.closeBtn.addEventListener('click', closeDialog);
  dom.cancelBtn.addEventListener('click', closeDialog);
  dom.modal.addEventListener('click', (e) => {
    // The second click of a double click on a card (which opened the dialog) is not meant for it
    if (e.target === dom.modal && e.detail < 2) closeDialog();
  });
  // Escape closes the dialog without closeDialog(). close() also fires this event, a task later:
  // by then the dialog may be open again (for another card), so only an event that still finds
  // it closed clears the state.
  dom.modal.addEventListener('close', () => {
    if (!dom.modal.open) closeDialog();
  });
  dom.form.addEventListener('submit', async (e) => {
    e.preventDefault();
    await saveEdits();
  });
  dom.resetAllBtn.addEventListener('click', resetAllEdits);
}
