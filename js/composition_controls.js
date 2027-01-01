/**
 * The card edit dialog's composition fields (C05): the draft of a card's choices, and the controls
 * that show and change it (frame style, border, Attribute and Spell/Trap icon, Level/Rank and
 * Pendulum Scales, the Link markers with their Hide buttons and Rating, ATK and DEF).
 * js/card_edit.js wires them into the dialog; the C05 rules are those of js/model.js.
 *
 * The draft holds only what the user chose. A key it holds is an explicit choice, kept even when it
 * equals the generated value and while the card's type does not print it; a key it does not hold
 * follows the generated value. A number box keeps its last valid number in the draft while it holds
 * anything else, and a box that does not show is never read and cannot block Save.
 */

import {
  ATTRIBUTE_KEYS,
  BORDER_KEYS,
  COMPOSITION_FIELDS,
  EXTRA_ATTRIBUTE_KEYS,
  FRAME_STYLE_KEYS,
  LINK_MARKER_ORDER,
  LINK_UNIT_KEYS,
  MAX_LEVEL,
  MAX_MANUAL_LINK_RATING,
  MAX_SCALE,
  CompositionError,
  applyComposition,
  compositionFieldApplies,
  effectiveComposition,
  hideLinkMarker,
  linkMarkerState,
  setManualLinkRating,
  toggleLinkMarker,
  unhideLinkMarker,
  validateCompositionValue,
} from './model.js';
import { translateAttribute } from './i18n.js';
import { getAttributeAssetUrl, getIconAssetUrl } from './assets.js';

// The number boxes by draft input key, in the order they stand in the form
const NUMBER_INPUTS = {
  level: { id: 'card-edit-level', min: 0, max: MAX_LEVEL, keys: ['level'] },
  pendScale: { id: 'card-edit-scale', min: 0, max: MAX_SCALE, keys: ['pendScaleLeft', 'pendScaleRight'] },
  pendScaleLeft: { id: 'card-edit-scale-left', min: 0, max: MAX_SCALE, keys: ['pendScaleLeft'] },
  pendScaleRight: { id: 'card-edit-scale-right', min: 0, max: MAX_SCALE, keys: ['pendScaleRight'] },
  linkRating: { id: 'card-edit-link-rating', min: 1, max: MAX_MANUAL_LINK_RATING, keys: LINK_UNIT_KEYS },
};
const SCALE_INPUTS = ['pendScale', 'pendScaleLeft', 'pendScaleRight'];

// The dialog's fields (data-edit-field) by id: the composition keys each one shows. The Link
// markers and their Rating are one unit, so a Reset of either resets both
const DIALOG_FIELDS = {
  frameStyle: ['frameStyle'],
  border: ['border'],
  attribute: ['attribute'],
  level: ['level'],
  levelSide: ['levelSide'],
  pendScale: ['pendScaleLeft', 'pendScaleRight'],
  linkArrows: LINK_UNIT_KEYS,
  linkRating: LINK_UNIT_KEYS,
  spellTrapIcon: ['spellTrapIcon'],
  atk: ['atk'],
  def: ['def'],
};
// A field id or a composition key, as the keys a Reset of it covers
const resetKeys = (key) => DIALOG_FIELDS[key] ?? (LINK_UNIT_KEYS.includes(key) ? LINK_UNIT_KEYS : [key]);

export const FRAME_STYLE_LABELS = Object.freeze({
  auto: 'editFrameStyleAuto',
  raviel: 'editFrameStyleRaviel',
  uria: 'editFrameStyleUria',
  hamon: 'editFrameStyleHamon',
  zarc: 'editFrameStyleZarc',
  rebirth: 'editFrameStyleRebirth',
});
const BORDER_LABELS = { normal: 'editBorderNormal', foil: 'editBorderFoil', platinum: 'editBorderPlatinum' };
const EXTRA_ATTRIBUTE_LABELS = {
  LAUGH: 'editAttributeLaugh',
  MAGIC: 'editAttributeMagic',
  'BOSS-1': 'editAttributeBoss1',
  'BOSS-2': 'editAttributeBoss2',
  'BOSS-3': 'editAttributeBoss3',
  'BOSS-START': 'editAttributeBossStart',
};
const ICON_LABELS = {
  '': 'editIconNormal',
  'quick-play': 'editIconQuickPlay',
  continuous: 'editIconContinuous',
  equip: 'editIconEquip',
  field: 'editIconField',
  ritual: 'editIconRitual',
  counter: 'editIconCounter',
};
// The icons each card can take ('' = Normal, none)
const ICONS = {
  spell: ['', 'quick-play', 'continuous', 'equip', 'field', 'ritual'],
  trap: ['', 'continuous', 'counter'],
};
// The "None" radio's value: an empty string would read as nothing picked
const NONE = 'none';
// The nine plain Attributes, then None, then the prelettered badges
const ATTRIBUTE_CHOICES = [
  ...ATTRIBUTE_KEYS.filter((key) => !EXTRA_ATTRIBUTE_KEYS.includes(key)),
  null,
  ...EXTRA_ATTRIBUTE_KEYS,
];

// Link marker cells, row by row around the artwork (null = the centre cell)
const MARKER_GRID = ['TL', 'T', 'TR', 'L', null, 'R', 'BL', 'B', 'BR'];
const MARKER_ACTIONS = { toggle: toggleLinkMarker, hide: hideLinkMarker, unhide: unhideLinkMarker };

const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const has = (values, key) => Object.hasOwn(values, key);
const pick = (values) =>
  Object.fromEntries(COMPOSITION_FIELDS.filter((key) => has(values, key)).map((key) => [key, structuredClone(values[key])]));

/**
 * A draft of one card's composition choices.
 * @param {{ base: object, saved?: object, resetTo?: 'base' | 'saved' }} options base is the card's
 *   generated composition (compositionBase), saved its stored edits (other keys are left out).
 *   resetTo says what a field's Reset goes back to: 'base' for a card from the deck, 'saved' for
 *   the card creator, whose Reset puts back what the dialog opened with.
 */
export function createCompositionDraft({ base: initialBase, saved = {}, resetTo = 'base' }) {
  let base = initialBase;
  const opened = pick(saved || {});
  const values = pick(opened);
  let raw = {};
  let errors = {};
  let revision = 0;
  let split = false;

  const put = (key, value) => {
    if (value === undefined) {
      if (!has(values, key)) return false;
      delete values[key];
    } else {
      if (has(values, key) && same(values[key], value)) return false;
      values[key] = structuredClone(value);
    }
    revision++;
    return true;
  };
  const putAll = (changes) => Object.entries(changes).map(([k, v]) => put(k, v)).includes(true);
  // What the card prints now, by key
  const shown = () => applyComposition({}, base, values);
  const unit = () => {
    const all = effectiveComposition(base, values);
    return Object.fromEntries(LINK_UNIT_KEYS.map((key) => [key, all[key]]));
  };
  const scalesDiffer = () => {
    const now = shown();
    return now.pendScaleLeft !== now.pendScaleRight;
  };
  const forget = (...inputs) => {
    for (const key of inputs) {
      delete raw[key];
      delete errors[key];
    }
  };
  // Whether a number box shows
  const inputShows = (key) => {
    if (key === 'pendScale' || key === 'pendScaleLeft' || key === 'pendScaleRight') {
      return Boolean(base.isPendulum) && split === (key !== 'pendScale');
    }
    if (key === 'linkRating') return compositionFieldApplies(key, base) && unit().linkArrows.length > 0;
    return compositionFieldApplies(key, base);
  };
  const forgetHidden = () => {
    for (const key of Object.keys(errors)) if (!inputShows(key)) forget(key);
  };
  split = scalesDiffer();

  function takeNumber({ key, raw: text, badInput = false }) {
    const { min, max, keys } = NUMBER_INPUTS[key];
    const trimmed = String(text).trim();
    const refuse = (reason) => {
      raw[key] = String(text);
      errors[key] = reason;
      revision++;
      return { changed: false, error: { key, reason, min, max } };
    };
    if (badInput) return refuse('type');
    const value = trimmed === '' ? null : Number(trimmed);
    if (key === 'linkRating') {
      if (value === null) {
        forget(key);
        // With the markers as generated, the generated Rating comes back; with changed ones, their
        // number
        const now = unit();
        const untouched = same(now.linkArrows, base.linkArrows) && same(now.hiddenLinkArrows, base.hiddenLinkArrows);
        if (untouched) return { changed: putAll(Object.fromEntries(keys.map((k) => [k, undefined]))) };
        return { changed: putAll({ ...now, linkRating: now.linkArrows.length }) };
      }
      let next;
      try {
        next = setManualLinkRating(unit(), value);
      } catch (err) {
        if (!(err instanceof CompositionError)) throw err;
        return refuse(err.reason);
      }
      forget(key);
      return { changed: putAll(next) };
    }
    if (value !== null) {
      const problem = validateCompositionValue(keys[0], value);
      if (problem) return refuse(problem.reason);
    }
    forget(key);
    // An emptied box goes back to the generated number
    return { changed: putAll(Object.fromEntries(keys.map((k) => [k, value ?? undefined]))) };
  }

  function actOnMarker({ action, code }) {
    const before = unit();
    const state = linkMarkerState(before, code);
    const possible = action === 'unhide' ? state === 'hidden' : state !== 'hidden';
    if (!possible) return { changed: false };
    const next = MARKER_ACTIONS[action](before, code);
    forget('linkRating');
    const changed = putAll(next);
    return { changed, announce: { code, state: linkMarkerState(next, code), rating: next.linkRating } };
  }

  return {
    get base() {
      return base;
    },
    get overrides() {
      return pick(values);
    },
    get raw() {
      return { ...raw };
    },
    get errors() {
      return { ...errors };
    },
    // Undo restores invalid input and a manually split pair of equal scales as well
    // as printable choices. Never roll the revision or generated base back.
    snapshot() {
      return { values: pick(values), raw: { ...raw }, errors: { ...errors }, split };
    },
    restore(snapshot) {
      for (const key of Object.keys(values)) delete values[key];
      Object.assign(values, pick(snapshot.values));
      raw = { ...snapshot.raw };
      errors = { ...snapshot.errors };
      split = snapshot.split;
      forgetHidden();
      revision++;
    },
    /** Counts the changes, for work that must not show once the draft has moved on. */
    get revision() {
      return revision;
    },
    /** Whether the two Pendulum Scales have their own boxes. */
    get split() {
      return split;
    },
    /** The last valid value of every field, the ones the type does not print included. */
    effective: () => effectiveComposition(base, values),
    /** Sets the active fields of `model` for drawing (see applyComposition). */
    project: (model, options) => applyComposition(model, base, values, options),

    /**
     * One change: { type: 'set', key, value } (a picker; undefined goes back to the generated
     * value), { type: 'input', key, raw, badInput } (what a box holds; `key` is the box's),
     * { type: 'marker', action: 'toggle' | 'hide' | 'unhide', code } or { type: 'split', on }.
     * @returns {{ changed: boolean, error?: object, announce?: object }}
     */
    apply(intent) {
      if (intent.type === 'marker') return actOnMarker(intent);
      if (intent.type === 'split') {
        split = Boolean(intent.on);
        forget(...SCALE_INPUTS);
        if (split) return { changed: false };
        // Joined, the left side's number goes on both
        const { pendScaleLeft, pendScaleRight } = shown();
        if (pendScaleLeft === pendScaleRight) return { changed: false };
        const both = pendScaleLeft;
        return { changed: putAll({ pendScaleLeft: both, pendScaleRight: both }) };
      }
      if (intent.type === 'input') {
        if (has(NUMBER_INPUTS, intent.key)) return takeNumber(intent);
        // ATK and DEF are words as typed; an empty box prints nothing
        return { changed: put(intent.key, String(intent.raw).trim()) };
      }
      const { key, value } = intent;
      if (value !== undefined) {
        const problem = validateCompositionValue(key, value);
        if (problem || LINK_UNIT_KEYS.includes(key)) return { changed: false, error: problem };
      }
      return { changed: put(key, value) };
    },

    /** Resets one field (a dialog field id or a composition key); the Link fields go together. */
    resetField(key) {
      const keys = resetKeys(key);
      for (const k of keys) put(k, resetTo === 'saved' ? opened[k] : undefined);
      forget(...Object.keys(NUMBER_INPUTS).filter((input) => NUMBER_INPUTS[input].keys.some((k) => keys.includes(k))));
      if (keys.includes('pendScaleLeft')) split = scalesDiffer();
    },

    /** Reset all: every choice goes, the dormant ones too. */
    resetAll() {
      for (const key of Object.keys(values)) put(key, undefined);
      forget(...Object.keys(NUMBER_INPUTS));
      split = scalesDiffer();
    },

    /** Whether a field's Reset would change something. */
    edited(key) {
      const keys = resetKeys(key);
      const invalid = Object.keys(errors).some((input) => NUMBER_INPUTS[input].keys.some((k) => keys.includes(k)));
      if (invalid) return true;
      return keys.some((k) =>
        resetTo === 'saved' ? has(opened, k) !== has(values, k) || !same(opened[k], values[k]) : has(values, k)
      );
    },

    /** The same card's generated values replaced (another language, Token stats): the choices stay. */
    rebase(nextBase) {
      base = nextBase;
      revision++;
      split ||= scalesDiffer();
      forgetHidden();
    },

    /** The card creator's type changed: the choices stay, a hidden box's refused text is dropped. */
    switchType(nextBase) {
      base = nextBase;
      revision++;
      split = scalesDiffer();
      forgetHidden();
    },

    /** Whether Save can go ahead: no box that shows holds refused text. */
    validity() {
      const key = Object.keys(NUMBER_INPUTS).find((input) => errors[input] && inputShows(input));
      return key ? { ok: false, first: { key, reason: errors[key] } } : { ok: true, first: null };
    },

    /** What Save stores: the valid choices, the dormant ones included. */
    commit: () => pick(values),
  };
}

const EYE = 'M1 8s2.5-4.5 7-4.5S15 8 15 8s-2.5 4.5-7 4.5S1 8 1 8Z';
const svg = (paths) =>
  `<svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true" focusable="false" fill="none" ` +
  `stroke="currentColor" stroke-width="1.5">${paths}</svg>`;
// A marker that shows offers to hide it (crossed-out eye), a hidden one to show it (eye)
const MARKER_ICONS = {
  hide: svg(`<path d="${EYE}"/><path d="M2.5 13.5l11-11"/>`),
  unhide: svg(`<path d="${EYE}"/><circle cx="8" cy="8" r="1.8"/>`),
};

/**
 * Shows a draft in the dialog's composition controls and sends their changes to it.
 * @param {Element} container the dialog's form
 * @param {{ draft: object, lang: string, assetMode: string, t: (lang: string, key: string,
 *   params?: object) => string, onChange: () => void,
 *   buildPicker: (container: Element, name: string, options: object[]) => void,
 *   watchImages: (container: Element, assetMode: string) => void }} options onChange is told of
 *   every change to the draft; buildPicker and watchImages are the dialog's own (radio chips, and
 *   the switch to Lo-Fi for a Hi-Fi image that fails)
 */
export function mountCompositionControls(container, options) {
  const { draft, t, onChange, buildPicker, watchImages } = options;
  let { lang, assetMode } = options;
  const listeners = new AbortController();
  const on = (el, type, handler) => el.addEventListener(type, handler, { signal: listeners.signal });
  const $ = (id) => container.querySelector(`#${id}`);
  const field = (id) => container.querySelector(`[data-edit-field="${id}"]`);
  const numberInputs = Object.entries(NUMBER_INPUTS).map(([key, spec]) => [key, $(spec.id), spec]);
  const dom = {
    frameStyle: $('card-edit-frame-style'),
    border: $('card-edit-border'),
    attribute: $('card-edit-attribute'),
    levelLabel: $('card-edit-level-label'),
    levelSide: $('card-edit-level-side'),
    spellTrapIcon: $('card-edit-icon'),
    scaleBothRow: $('card-edit-scale-both'),
    scaleSplit: $('card-edit-scale-split'),
    scaleSidesRow: $('card-edit-scale-sides'),
    arrows: $('card-edit-arrows'),
    status: $('card-edit-arrows-hint'),
    rating: $('card-edit-link-rating'),
    ratingZero: $('card-edit-link-rating-zero'),
    atk: $('card-edit-atk'),
    def: $('card-edit-def'),
  };

  function changed() {
    onChange();
  }

  // Says under a number box why it blocks Save; '' takes that back
  function complain(input, message) {
    let error = $(`${input.id}-error`);
    if (!error) {
      if (!message) return;
      error = document.createElement('p');
      error.id = `${input.id}-error`;
      error.className = 'edit-hint is-warning edit-error';
      error.setAttribute('role', 'alert');
      // Under the row of the split Scales, not squeezed into it
      (input.closest('.edit-scale-sides') ?? input).after(error);
    }
    input.setCustomValidity(message);
    error.hidden = !message;
    if (error.textContent !== message) error.textContent = message;
    if (message) {
      input.setAttribute('aria-invalid', 'true');
      input.setAttribute('aria-describedby', error.id);
    } else {
      input.removeAttribute('aria-invalid');
      input.removeAttribute('aria-describedby');
    }
  }

  const refusal = ({ min, max }) => t(lang, 'editErrorWholeNumber', { min, max });

  // ---- Number boxes, ATK and DEF ------------------------------------------------------------------

  for (const [key, input, spec] of numberInputs) {
    input.min = String(spec.min);
    input.max = String(spec.max);
    on(input, 'input', () => {
      const result = draft.apply({ type: 'input', key, raw: input.value, badInput: input.validity.badInput });
      complain(input, result.error ? refusal(result.error) : '');
      changed();
    });
    // Leaving an emptied box shows the number the card prints
    on(input, 'change', () => {
      if (!draft.errors[key] && !input.validity.badInput && input.value.trim() === '') {
        input.value = printedNumber(draft.project({}), key);
      }
    });
  }

  for (const key of ['atk', 'def']) {
    on(dom[key], 'input', () => {
      draft.apply({ type: 'input', key, raw: dom[key].value });
      changed();
    });
  }

  function printedNumber(shown, key) {
    if (key === 'linkRating') return shown.linkRating || '';
    return shown[NUMBER_INPUTS[key].keys[0]] ?? '';
  }

  // ---- Pickers ------------------------------------------------------------------------------------

  const CHOICES = {
    frameStyle: (value) => value,
    border: (value) => value,
    attribute: (value) => (value === NONE ? null : value),
    levelSide: (value) => value,
    spellTrapIcon: (value) => value || null,
  };
  for (const [key, toValue] of Object.entries(CHOICES)) {
    on(dom[key], 'input', (e) => {
      draft.apply({ type: 'set', key, value: toValue(e.target.value) });
      changed();
    });
  }

  // What each built picker was built from, so it is built again only when that changes: the focus
  // and the images stay otherwise
  const built = new Map();

  function chips(el, name, signature, choices, images) {
    if (built.get(el) === signature) return;
    const focused = el.contains(document.activeElement) ? document.activeElement.value : null;
    built.set(el, signature);
    buildPicker(el, name, choices());
    // Choices named by words alone have no image, and none of the dash that stands for one
    if (images) watchImages(el, assetMode);
    else for (const blank of el.querySelectorAll('.edit-chip-blank')) blank.remove();
    if (focused !== null) [...el.querySelectorAll('input')].find((input) => input.value === focused)?.focus();
  }

  const words = (values, labels) => () => values.map((value) => ({ value, label: t(lang, labels[value]), img: null }));

  function buildPickers(shown) {
    chips(dom.frameStyle, 'card-edit-frame-style', lang, words(FRAME_STYLE_KEYS, FRAME_STYLE_LABELS), false);
    chips(dom.border, 'card-edit-border', lang, words(BORDER_KEYS, BORDER_LABELS), false);
    chips(
      dom.attribute,
      'card-edit-attribute',
      lang,
      () =>
        ATTRIBUTE_CHOICES.map((value) => ({
          value: value ?? NONE,
          label:
            value === null
              ? t(lang, 'editAttributeNone')
              : EXTRA_ATTRIBUTE_LABELS[value]
                ? t(lang, EXTRA_ATTRIBUTE_LABELS[value])
                : translateAttribute(value, lang),
          img: value ? getAttributeAssetUrl(value, assetMode) : null,
        })),
      true
    );
    const icons = ICONS[draft.base.cardCategory];
    if (!icons) return;
    const current = shown.spellTrapIcon || '';
    const offered = icons.includes(current) ? icons : [...icons, current];
    chips(
      dom.spellTrapIcon,
      'card-edit-icon',
      `${lang} ${offered.join()}`,
      () =>
        offered.map((icon) => ({
          value: icon,
          label: t(lang, ICON_LABELS[icon] || icon),
          img: icon ? getIconAssetUrl(icon, assetMode) : null,
        })),
      true
    );
  }

  function check(el, value) {
    for (const input of el.querySelectorAll('input')) input.checked = input.value === value;
  }

  // ---- Pendulum Scales ----------------------------------------------------------------------------

  on(dom.scaleSplit, 'change', () => {
    draft.apply({ type: 'split', on: dom.scaleSplit.checked });
    render();
    changed();
  });

  // ---- Link markers -------------------------------------------------------------------------------

  const cells = new Map();
  dom.arrows.replaceChildren(
    ...MARKER_GRID.map((code) => {
      if (!code) {
        const centre = document.createElement('span');
        centre.className = 'link-arrow-centre';
        centre.setAttribute('aria-hidden', 'true');
        return centre;
      }
      const cell = document.createElement('span');
      cell.className = 'link-marker';
      cell.dataset.marker = code;
      const toggle = document.createElement('button');
      toggle.type = 'button';
      toggle.className = `link-arrow link-arrow-${code}`;
      toggle.dataset.arrow = code;
      const hide = document.createElement('button');
      hide.type = 'button';
      hide.className = 'link-marker-hide';
      hide.dataset.hideArrow = code;
      // The listeners go with these buttons when the grid is built again
      toggle.addEventListener('click', () => actOnMarker(code, 'toggle'));
      hide.addEventListener('click', () => actOnMarker(code, cell.dataset.state === 'hidden' ? 'unhide' : 'hide'));
      cell.append(toggle, hide);
      cells.set(code, { cell, toggle, hide });
      return cell;
    })
  );
  dom.status.setAttribute('role', 'status');
  // The language and type the standing line under the grid was written for
  let hinted = null;

  const direction = (code) => t(lang, `editArrow${code}`);

  function actOnMarker(code, action) {
    const { announce } = draft.apply({ type: 'marker', action, code });
    if (!announce) return;
    showMarkers(draft.project({}));
    complain(dom.rating, '');
    const key = { hidden: 'editLinkNowHidden', on: 'editLinkNowOn', off: 'editLinkNowOff' }[announce.state];
    dom.status.textContent = t(lang, key, { direction: direction(code), rating: announce.rating });
    changed();
  }

  function showMarkers(shown) {
    for (const code of LINK_MARKER_ORDER) {
      const { cell, toggle, hide } = cells.get(code);
      const state = linkMarkerState(shown, code);
      cell.dataset.state = state;
      toggle.disabled = state === 'hidden';
      toggle.classList.toggle('is-on', state === 'on');
      toggle.setAttribute('aria-pressed', String(state === 'on'));
      toggle.title = direction(code);
      toggle.setAttribute('aria-label', toggle.title);
      const action = state === 'hidden' ? 'unhide' : 'hide';
      hide.title = t(lang, state === 'hidden' ? 'editLinkUnhide' : 'editLinkHide', { direction: direction(code) });
      hide.setAttribute('aria-label', hide.title);
      if (hide.dataset.icon !== action) {
        hide.dataset.icon = action;
        hide.innerHTML = MARKER_ICONS[action];
      }
    }
    // Without a lit marker the Rating is 0 and cannot be typed
    const none = shown.linkArrows.length === 0;
    dom.rating.hidden = none;
    dom.rating.disabled = none || Boolean(dom.rating.closest('[hidden]'));
    dom.ratingZero.hidden = !none;
    dom.ratingZero.setAttribute('aria-label', t(lang, 'editLinkRatingLabel'));
    if (none) dom.rating.value = '';
    else if (!draft.errors.linkRating) writeNumber(dom.rating, shown.linkRating);
  }

  // ---- Showing the draft --------------------------------------------------------------------------

  // Leaves alone a box being typed in that already says this, or has just been emptied
  function writeNumber(input, value) {
    const typing = input === document.activeElement && (input.value === '' || Number(input.value) === value);
    if (!typing) input.value = value ?? '';
  }

  function render() {
    const { base } = draft;
    const shown = draft.project({});
    for (const [id, keys] of Object.entries(DIALOG_FIELDS)) {
      const el = field(id);
      if (el) el.hidden = !compositionFieldApplies(keys[0], base);
    }
    // A row goes when none of its fields show
    const rows = new Set(Object.keys(DIALOG_FIELDS).map((id) => field(id)?.closest('[data-edit-row]')));
    for (const row of rows) {
      if (row) row.hidden = [...row.querySelectorAll('[data-edit-field]')].every((el) => el.hidden);
    }
    dom.levelLabel.textContent = t(lang, base.levelStyle === 'rank' ? 'editRankLabel' : 'editLevelLabel');

    buildPickers(shown);
    check(dom.frameStyle, shown.frameStyle);
    check(dom.border, shown.border);
    check(dom.attribute, shown.attribute ?? NONE);
    check(dom.levelSide, shown.levelSide);
    if (ICONS[base.cardCategory]) check(dom.spellTrapIcon, shown.spellTrapIcon ?? '');

    dom.scaleSplit.checked = draft.split;
    dom.scaleBothRow.hidden = draft.split;
    dom.scaleSidesRow.hidden = !draft.split;

    if (compositionFieldApplies('linkArrows', base)) {
      showMarkers(shown);
      const written = `${lang} ${base.frameType}`;
      if (hinted !== written) dom.status.textContent = t(lang, 'editLinkArrowsHint');
      hinted = written;
    } else {
      hinted = null;
    }

    const { errors } = draft;
    for (const [key, input, spec] of numberInputs) {
      // A box that does not show is out of the form's checks
      input.disabled = Boolean(input.closest('[hidden]'));
      if (input.disabled || !errors[key]) complain(input, '');
      else complain(input, refusal(spec));
      if (errors[key] && input.value !== draft.raw[key]) input.value = draft.raw[key];
      // Refused text stays as typed
      if (key !== 'linkRating' && !errors[key]) writeNumber(input, shown[spec.keys[0]]);
    }
    for (const key of ['atk', 'def']) {
      if (dom[key].value.trim() !== String(shown[key] ?? '')) dom[key].value = shown[key] ?? '';
    }
  }

  render();

  return {
    render,
    setLanguage(next) {
      lang = next;
      render();
    },
    /** Lo-Fi or Hi-Fi picker images; the choices, their focus and the form stay. */
    setAssetMode(mode) {
      if (assetMode === mode) return;
      assetMode = mode;
      // The dialog owns each image's request, fallback and Retry lifetime. Rebind images without
      // rebuilding the radio groups, so the selected option and keyboard focus stay in place.
      for (const el of [dom.attribute, dom.spellTrapIcon]) watchImages(el, mode);
    },
    /**
     * Resets a field and shows it. A Reset used from the keyboard disappears with its edit, so the
     * focus goes to the field's own control first.
     */
    resetField(id) {
      const el = field(id);
      const button = document.activeElement;
      const keyboard = Boolean(el?.contains(button)) && button.matches('[data-reset-field]:focus-visible');
      draft.resetField(id);
      render();
      if (keyboard) {
        [...el.querySelectorAll('input:checked, input, select, textarea, button')]
          .find((control) => control !== button && !control.disabled && !control.closest('[hidden]'))
          ?.focus();
      }
    },
    /** Puts the focus on the first box that blocks Save; false when none does. */
    focusFirstInvalid() {
      const { first } = draft.validity();
      if (!first) return false;
      const input = $(NUMBER_INPUTS[first.key].id);
      input.focus();
      input.reportValidity();
      return true;
    },
    destroy() {
      listeners.abort();
      for (const [, input] of numberInputs) complain(input, '');
      dom.status.textContent = '';
    },
  };
}
