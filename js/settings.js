/**
 * Saved settings: the sidebar's settings and the toolbar's Lo-Fi / Hi-Fi switch, kept in this
 * browser's localStorage (so per page address) and restored at startup. The theme remembers itself
 * (see js/theme.js).
 */

import {
  DEFAULT_MODE, ERRATA_MODE_SETTING, TEXT_MODES, errataModeOf, migrateErrataSettings,
} from './history_controls.js';

const STORAGE_KEY = 'gprx_settings';
export const PDF_IMAGE_FORMAT_CONTROL = 'pdf-image-format';
export const DEFAULT_PDF_IMAGE_FORMAT = 'jpeg';

export function normalizePdfImageFormat(value = DEFAULT_PDF_IMAGE_FORMAT) {
  if (value !== 'jpeg' && value !== 'lossless') throw new TypeError('Invalid PDF image format');
  return value;
}
// The Lo-Fi / Hi-Fi switch (on = Hi-Fi). Its checked state is the current selection whether or not
// it is shown and whatever any pack check says: only a saved true starts in Hi-Fi (C04 v1)
const ASSET_SWITCH = 'asset-mode-switch';

/** The asset mode a set of settings selects (see readSettings): 'lossless' only for a true switch. */
export function assetModeOf(values) {
  return values?.[ASSET_SWITCH] === true ? 'lossless' : 'standard';
}

// The setting controls, by element id or radio group name, in the order they are applied: the
// bleed before the card gap, which its handler resets, and the crop marks before the registration
// marks, whose handler unchecks them
const CONTROLS = [
  'lang-select',
  'include-side-toggle',
  'replace-list-toggle',
  'art-pref',
  'deck-destination',
  ERRATA_MODE_SETTING,
  'magic-wording-toggle',
  'show-normal-toggle',
  'watermark-mode',
  'watermark-text',
  'watermark-effect-logo',
  'edition-choice',
  'edition-custom',
  'set-code-choice',
  'set-code-custom',
  'passcode-choice',
  'passcode-custom',
  'back-mode',
  'pdf-format',
  PDF_IMAGE_FORMAT_CONTROL,
  'pdf-scale',
  'pdf-bleed',
  'pdf-gap',
  'pdf-cut-border',
  'pdf-crop-marks',
  'pdf-safety-margin',
  'pdf-registration-marks',
  ASSET_SWITCH,
];

let onSave = null;
// The defaults, and the saved copy as applying it leaves the controls (null when there is none)
let defaults = null;
let saved = null;
const buttons = {};
// The actions that save the settings or reset them (Save, a download, the two reset buttons), in
// the order they started: the last one taken, and the latest one that saved or reset
let lastOrder = 0;
let settledOrder = 0;

/**
 * Takes the next place in the order of the actions that save or reset the settings. A download
 * that saves its settings when it ends takes its place when it starts (see saveSettings).
 */
export function nextSettingsOrder() {
  lastOrder += 1;
  return lastOrder;
}

function radios(name) {
  return [...document.querySelectorAll(`input[name="${name}"]`)];
}

/** The paired native mode control must represent all three values and the Edison default. */
function errataModeValue(initial, radioGroup = radios) {
  const group = radioGroup(ERRATA_MODE_SETTING);
  if (
    document.getElementById(ERRATA_MODE_SETTING) ||
    group.length !== TEXT_MODES.length ||
    group.some((radio) => radio.type !== 'radio' || radio.form !== group[0].form) ||
    !TEXT_MODES.every((mode) => group.some((radio) => radio.value === mode))
  ) {
    throw new Error('Unavailable errata-mode radio group');
  }
  const defaultSelection = group.filter((radio) => radio.defaultChecked);
  if (defaultSelection.length !== 1 || defaultSelection[0].value !== DEFAULT_MODE) {
    throw new Error('Invalid errata-mode default');
  }
  const selected = initial ? defaultSelection : group.filter((radio) => radio.checked);
  if (selected.length !== 1) throw new Error('No unique errata-mode selection');
  return selected[0].value;
}

/** Ordinary apply/save requires an actual offered mode; it is not legacy preference migration. */
function requireErrataMode(values) {
  errataModeValue(false);
  if (
    !values || typeof values !== 'object' || Array.isArray(values) ||
    !Object.prototype.hasOwnProperty.call(values, ERRATA_MODE_SETTING) ||
    !TEXT_MODES.includes(values[ERRATA_MODE_SETTING])
  ) {
    throw new Error('Invalid errata-mode setting');
  }
}

/**
 * A control's value, or with initial set the value its markup gives it (the default).
 */
function valueOf(key, initial, radioGroup = radios) {
  if (key === ERRATA_MODE_SETTING) return errataModeValue(initial, radioGroup);
  const el = document.getElementById(key);
  if (!el) {
    return radioGroup(key).find((radio) => (initial ? radio.defaultChecked : radio.checked))?.value;
  }
  if (el.type === 'checkbox') return initial ? el.defaultChecked : el.checked;
  if (el.tagName === 'SELECT') {
    if (!initial) return el.value;
    return ([...el.options].find((option) => option.defaultSelected) ?? el.options[0]).value;
  }
  const value = initial ? el.defaultValue : el.value;
  return el.type === 'range' ? Number(value) : value;
}

function collect(initial) {
  return Object.fromEntries(CONTROLS.map((key) => [key, valueOf(key, initial)]));
}

/**
 * The settings as the controls hold them: one value per control, keyed by its id or radio name.
 */
export function readSettings() {
  return collect(false);
}

/** Compare live control values throughout one operation without rerunning radio selectors. */
export function watchSettingsValues(values) {
  const target = document;
  const groups = new Map();
  const liveRadios = (name) => {
    let group = groups.get(name);
    if (!group) {
      group = target.getElementsByName(name);
      groups.set(name, group);
    }
    // The live collection also reflects replacements and name changes.
    return Array.from(group).filter((element) => element.localName === 'input');
  };
  return () => {
    if (document !== target) return false;
    let matches = true;
    for (const key of CONTROLS) {
      if (valueOf(key, false, liveRadios) !== values[key]) matches = false;
    }
    return matches;
  };
}

/**
 * Sets the controls to values in the list's order, as a user would: a control whose value differs
 * at that moment changes and fires input and change. A value that is missing, of the wrong type or
 * not among the control's options is skipped, except an unrepresentable historical mode
 * refuses the operation.
 */
function applySettings(values) {
  // Refuse an unavailable mode before changing any setting. Earlier control events
  // can run app handlers, so check the native group again when its slot is reached.
  requireErrataMode(values);
  for (const key of CONTROLS) {
    if (key === ERRATA_MODE_SETTING) requireErrataMode(values);
    const value = values[key];
    const el = document.getElementById(key);
    let target = el;
    if (!el) {
      target = radios(key).find((radio) => radio.value === value);
      if (!target || target.checked) continue;
      target.checked = true;
    } else if (el.type === 'checkbox') {
      if (typeof value !== 'boolean' || value === el.checked) continue;
      el.checked = value;
    } else if (el.type === 'range') {
      // The range clamps and snaps the value itself
      if (!Number.isFinite(value) || value === Number(el.value)) continue;
      el.value = String(value);
    } else {
      // A select given a value it does not offer would show nothing
      const offered =
        el.tagName !== 'SELECT' || [...el.options].some((option) => option.value === value);
      if (typeof value !== 'string' || !offered || value === el.value) continue;
      el.value = value;
    }
    target.dispatchEvent(new Event('input', { bubbles: true }));
    target.dispatchEvent(new Event('change', { bubbles: true }));
  }
  if (errataModeValue(false) !== values[ERRATA_MODE_SETTING]) {
    throw new Error('Historical mode did not settle to the requested value');
  }
}

function sameValues(a, b) {
  return JSON.stringify(a) === JSON.stringify(b);
}

/**
 * Shows Reset to saved while the settings differ from the saved copy, and Reset to defaults while
 * they differ from the defaults or a saved copy exists.
 */
export function syncResetButtons() {
  if (!defaults) return;
  const current = readSettings();
  buttons.resetSaved.hidden = !saved || sameValues(current, saved);
  buttons.resetDefaults.hidden = !saved && sameValues(current, defaults);
}

function reset(values, button, forgetSaved = false) {
  // Validate the mode before deleting the saved copy or settling the action.
  requireErrataMode(values);
  if (forgetSaved) {
    try {
      localStorage.removeItem(STORAGE_KEY);
    } catch {
      // Storage blocked: there is no saved copy to delete
    }
    saved = null;
  }
  // A download still being made does not save its settings over the reset
  settledOrder = nextSettingsOrder();
  const hadFocus = document.activeElement === button;
  applySettings(values);
  syncResetButtons();
  // A reset button hides once it has done its work (and loses the focus): keep it in the panel
  if (hadFocus) buttons.save.focus();
}

/**
 * Saves values (from readSettings) and reports to the callback whether that worked. order (from
 * nextSettingsOrder) defaults to now. A save whose order is older than a Save, download or reset
 * that has already saved or reset saves nothing and reports nothing: the later action wins.
 */
export function saveSettings(values, order = nextSettingsOrder()) {
  if (order < settledOrder) return;
  settledOrder = order;
  // An ordinary save uses the mode captured with the values (including a PDF's
  // click-time values). Do not default a missing/invalid current snapshot.
  try {
    requireErrataMode(values);
  } catch {
    onSave?.(false);
    return false;
  }
  const canonical = migrateErrataSettings(values);
  // An uploaded back image is not kept, so Custom image is saved as None (front only)
  const copy = canonical['back-mode'] === 'custom'
    ? { ...canonical, 'back-mode': 'none' } : canonical;
  let ok = true;
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(copy));
    saved = copy;
  } catch {
    ok = false;
  }
  syncResetButtons();
  onSave(ok);
  return ok;
}

/**
 * Applies the saved settings over the defaults and binds the Save and reset buttons. Run after the
 * app's own handlers are bound. onSaveResult(ok) runs after every save.
 * Returns the resolved raw errata preference { mode, warning } from P12 for the
 * app to present; applying the migration itself does not write storage.
 */
export function initSettings(onSaveResult) {
  // Validate the paired radio group before binding buttons or applying anything.
  errataModeValue(false);
  const initialDefaults = collect(true);
  onSave = onSaveResult;
  buttons.save = document.getElementById('save-settings-btn');
  buttons.resetSaved = document.getElementById('reset-saved-settings-btn');
  buttons.resetDefaults = document.getElementById('reset-default-settings-btn');
  defaults = initialDefaults;

  let stored = null;
  try {
    stored = JSON.parse(localStorage.getItem(STORAGE_KEY));
  } catch {
    // Storage blocked or a broken saved copy: the defaults
  }
  // Resolve the raw saved copy before merging markup defaults: inserting the new
  // default first would mask an old false preference. Retain P12's warning code.
  const preference = errataModeOf(stored);
  if (stored && typeof stored === 'object' && !Array.isArray(stored)) {
    const migrated = migrateErrataSettings(stored);
    // Only a saved true selects Hi-Fi: false, a missing value (a copy saved before the switch
    // existed) or anything else is Lo-Fi, the default
    const values = { ...defaults, ...migrated, [ASSET_SWITCH]: stored[ASSET_SWITCH] === true };
    applySettings(values);
    saved = readSettings();
  } else {
    // With no saved copy, only establish the canonical mode; preserve all other
    // controls' existing startup behavior.
    applySettings({ [ERRATA_MODE_SETTING]: preference.mode });
  }

  buttons.save.addEventListener('click', () => saveSettings(readSettings()));
  buttons.resetSaved.addEventListener('click', () => reset(saved, buttons.resetSaved));
  buttons.resetDefaults.addEventListener('click', () => reset(defaults, buttons.resetDefaults, true));
  // Bubbling up from a control, these run after the app's own handlers, which can change other
  // controls too (the bleed resets the card gap)
  const sidebar = document.querySelector('.sidebar');
  sidebar.addEventListener('input', syncResetButtons);
  sidebar.addEventListener('change', syncResetButtons);
  // The switch is in the toolbar and the Main/Side destination in the header, outside the sidebar
  const assetSwitch = document.getElementById(ASSET_SWITCH);
  assetSwitch?.addEventListener('input', syncResetButtons);
  assetSwitch?.addEventListener('change', syncResetButtons);
  for (const radio of radios('deck-destination')) radio.addEventListener('change', syncResetButtons);
  syncResetButtons();
  return preference;
}
