/**
 * Card edit dialog (✎ on each card) with a live preview: text, ATK/DEF, Attribute, Level/Rank,
 * Pendulum Scales, Link Arrows and Link Rating, and the Spell/Trap icon.
 *
 * Edits are stored per card ID as only the model fields that differ from the generated model.
 * They apply to every copy of the card: the preview grid, the browser PDF and the server PDF
 * all render item.model. Fields that were not edited still follow errata and language changes.
 * Each field has its own Reset, which puts that field back in the form (Save applies it);
 * "Reset all edits" removes every edit on the card at once. The artwork has its own reset
 * (↺ on the card) and is never changed here.
 */

import { t, translateAttribute, translateRace, translateSubtype, MONSTER_RACES } from './i18n.js';
import { renderCard } from './renderer.js';
import { LINK_ARROW_ORDER, getAttributeAssetUrl, getIconAssetUrl } from './assets.js';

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

// Type slot suggestions. YGOPRODeck has three Types that are not translated: they print in English.
const SLOT_RACES = [...Object.keys(MONSTER_RACES), 'Cyberse', 'Wyrm', 'Illusion'];

// The type line slots after the Type, in print order. A slot without a label key is named by
// its own words. "Dark Synchro" has no translation, so it stays in English.
const TYPE_SLOTS = [
  { label: 'editTypeSlotSummon', words: ['Ritual', 'Fusion', 'Synchro', 'Xyz', 'Link', 'Dark Synchro'] },
  { words: ['Pendulum'] },
  { label: 'editTypeSlotAbility', words: ['Flip', 'Gemini', 'Spirit', 'Toon', 'Union'] },
  { words: ['Tuner'] },
  { words: ['Effect', 'Normal'] },
];

// Link Arrow picker cells, row by row around the artwork (null = the centre cell)
const ARROW_GRID = ['TL', 'T', 'TR', 'L', null, 'R', 'BL', 'B', 'BR'];

const isMonster = (b) => b.cardCategory === 'monster';
const isLink = (b) => b.frameType === 'link';
const isPendulum = (b) => Boolean(b.isPendulum);
const isSpellTrap = (b) => b.cardCategory === 'spell' || b.cardCategory === 'trap';
const maxLevel = (b) => (b.levelStyle === 'rank' ? MAX_RANK : MAX_LEVEL);

// { overrides: Map<cardId, object>, getLang(), getWatermark(), onChange(cardId) }
let host = null;
const dom = {};
let editingItem = null;
let formArrows = new Set();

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

function baseOf(item) {
  return item.baseModel || item.model;
}

function cardIdOf(item) {
  return String(item.cardJson.id);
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

function fieldEl(id) {
  return dom.form.querySelector(`[data-edit-field="${id}"]`);
}

function syncScaleSplit() {
  const split = dom.scaleSplit.checked;
  dom.scaleBothRow.hidden = split;
  dom.scaleSidesRow.hidden = !split;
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

/**
 * Fills the type slots with the language's words: Type suggestions, then each slot's options.
 */
function buildTypeSlots(lang) {
  dom.typeRaces.replaceChildren(...SLOT_RACES.map((race) => new Option(translateRace(race, lang))));
  TYPE_SLOTS.forEach((slot, i) => {
    const select = dom.typeSlots[i];
    const words = slot.words.map((word) => translateSubtype(word, lang));
    select.replaceChildren(new Option(''), ...words.map((word) => new Option(word)));
    select.previousElementSibling.textContent = slot.label ? t(lang, slot.label) : words.join(' / ');
  });
}

// The option of a slot that matches a type line part, ignoring case
function slotOption(select, part) {
  const word = part.toLowerCase();
  return [...select.options].find((o) => o.value && o.value.toLowerCase() === word);
}

/**
 * Sets the slots from the type line text, which it never changes. The first part is the Type
 * unless it is a slot's word; each later part must be a word of a slot after the previous
 * part's. A line that does not fit is custom: the slots are emptied and turned off.
 */
function fillTypeSlots() {
  const inner = dom.typeLine.value.trim().replace(/^\[/, '').replace(/\]$/, '').trim();
  const parts = inner ? inner.split('/').map((p) => p.trim()) : [];
  let race = '';
  const words = dom.typeSlots.map(() => '');
  let next = 0;
  let fits = true;
  for (const [i, part] of parts.entries()) {
    const slot = dom.typeSlots.findIndex((select, s) => s >= next && slotOption(select, part));
    if (slot >= 0) {
      words[slot] = slotOption(dom.typeSlots[slot], part).value;
      next = slot + 1;
    } else if (i === 0 && part) {
      race = part;
    } else {
      fits = false;
      break;
    }
  }
  dom.typeRace.value = fits ? race : '';
  dom.typeSlots.forEach((select, s) => {
    select.value = fits ? words[s] : '';
  });
  for (const el of [dom.typeRace, ...dom.typeSlots]) el.disabled = !fits;
  dom.typeCustom.hidden = fits;
}

// Writes the filled slots into the type line text, bracketed like a generated type line
function composeTypeLine() {
  const parts = [dom.typeRace.value.trim(), ...dom.typeSlots.map((s) => s.value)].filter(Boolean);
  dom.typeLine.value = parts.length > 0 ? `[${parts.join(' / ')}]` : '';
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
    buildTypeSlots(lang);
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
  const base = baseOf(item);
  const values = readForm(base);
  let anyEdited = false;
  for (const field of FIELDS) {
    const el = fieldEl(field.id);
    if (!el) continue;
    const edited =
      field.applies(base) && field.keys.some((k) => !sameValue(values[k], modelValue(base, k)));
    el.classList.toggle('is-edited', edited);
    anyEdited ||= edited;
  }
  dom.resetAllBtn.disabled = !anyEdited && !host.overrides.has(cardIdOf(item));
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
      const base = baseOf(item);
      const lang = host.getLang();
      const model = applyCardEdits({ ...base }, collectEdits(base, readForm(base)), lang);
      previewCanvas ||= document.createElement('canvas');
      await renderCard(previewCanvas, model, host.getWatermark());
      if (editingItem !== item) continue;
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

function resetField(id) {
  const item = editingItem;
  const field = FIELDS.find((f) => f.id === id);
  if (!item || !field) return;
  const base = baseOf(item);
  field.write(fieldValues(base, field));
  // Putting the arrows back also puts the Link Rating in step with them
  if (id === 'linkArrows') dom.linkRating.value = String(formArrows.size);
  refreshEditState();
}

/**
 * Opens the dialog for a deck item, showing only the fields its card prints.
 */
export function openCardEditDialog(item) {
  const base = baseOf(item);
  const current = item.model || base;
  if (!base || !dom.modal) return;
  editingItem = item;
  const lang = host.getLang();

  buildPickersFor(base, lang);
  // Spell, Trap and Skill type lines are edited as text only
  dom.typeSlotsBox.hidden = !isMonster(base);
  dom.levelLabel.textContent = t(lang, base.levelStyle === 'rank' ? 'editRankLabel' : 'editLevelLabel');
  dom.level.max = String(maxLevel(base));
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

  for (const field of FIELDS) {
    const applies = field.applies(base);
    const el = fieldEl(field.id);
    if (el) el.hidden = !applies;
    if (applies) field.write(fieldValues(current, field));
  }
  // A row of fields disappears when none of its fields apply
  for (const row of dom.form.querySelectorAll('[data-edit-row]')) {
    row.hidden = [...row.querySelectorAll('[data-edit-field]')].every((el) => el.hidden);
  }

  refreshEditState();
  if (!dom.modal.open) dom.modal.showModal();
}

function closeDialog() {
  if (dom.modal.open) dom.modal.close();
  editingItem = null;
}

async function saveEdits() {
  const item = editingItem;
  if (!item) return;
  const base = baseOf(item);
  const edits = collectEdits(base, readForm(base));
  const cardId = cardIdOf(item);
  if (Object.keys(edits).length > 0) {
    host.overrides.set(cardId, edits);
  } else {
    host.overrides.delete(cardId);
  }
  closeDialog();
  await host.onChange(cardId);
}

async function resetAllEdits() {
  const item = editingItem;
  if (!item) return;
  const cardId = cardIdOf(item);
  host.overrides.delete(cardId);
  closeDialog();
  await host.onChange(cardId);
}

/**
 * Wires the dialog up once at startup.
 * @param {{ overrides: Map<string, object>, getLang: () => string, getWatermark: () => object,
 *   onChange: (cardId: string) => Promise<void> }} options
 */
export function initCardEditDialog(options) {
  host = options;
  const $ = (id) => document.getElementById(id);
  dom.modal = $('card-edit-modal');
  if (!dom.modal) return;
  dom.form = $('card-edit-form');
  dom.closeBtn = $('card-edit-close-btn');
  dom.cancelBtn = $('card-edit-cancel-btn');
  dom.resetAllBtn = $('card-edit-restore-btn');
  dom.preview = $('card-edit-preview-canvas');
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
  dom.atk = $('card-edit-atk');
  dom.def = $('card-edit-def');

  buildArrowGrid();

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
      const base = baseOf(editingItem);
      const field = FIELDS.find((f) => f.keys.includes(input.dataset.editKey));
      if (field) input.value = field.read(base)[input.dataset.editKey] ?? '';
    }
    refreshEditState();
  });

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

  dom.closeBtn.addEventListener('click', closeDialog);
  dom.cancelBtn.addEventListener('click', closeDialog);
  dom.modal.addEventListener('click', (e) => {
    if (e.target === dom.modal) closeDialog();
  });
  dom.modal.addEventListener('close', () => {
    editingItem = null;
  });
  dom.form.addEventListener('submit', async (e) => {
    e.preventDefault();
    await saveEdits();
  });
  dom.resetAllBtn.addEventListener('click', resetAllEdits);
}
