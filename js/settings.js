/**
 * Saved settings: the sidebar's settings and the toolbar's Lo-Fi / Hi-Fi switch, kept in this
 * browser's localStorage (so per page address) and restored at startup. The theme remembers itself
 * (see js/theme.js).
 */

const STORAGE_KEY = 'gprx_settings';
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
  'edison-errata-toggle',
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

/**
 * A control's value, or with initial set the value its markup gives it (the default).
 */
function valueOf(key, initial) {
  const el = document.getElementById(key);
  if (!el) {
    return radios(key).find((radio) => (initial ? radio.defaultChecked : radio.checked))?.value;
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

/**
 * Sets the controls to values in the list's order, as a user would: a control whose value differs
 * at that moment changes and fires input and change. A value that is missing, of the wrong type or
 * not among the control's options is skipped.
 */
function applySettings(values) {
  for (const key of CONTROLS) {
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

function reset(values, button) {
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
  // An uploaded back image is not kept, so Custom image is saved as None (front only)
  const copy = values['back-mode'] === 'custom' ? { ...values, 'back-mode': 'none' } : values;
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
 */
export function initSettings(onSaveResult) {
  onSave = onSaveResult;
  buttons.save = document.getElementById('save-settings-btn');
  buttons.resetSaved = document.getElementById('reset-saved-settings-btn');
  buttons.resetDefaults = document.getElementById('reset-default-settings-btn');
  defaults = collect(true);

  let stored = null;
  try {
    stored = JSON.parse(localStorage.getItem(STORAGE_KEY));
  } catch {
    // Storage blocked or a broken saved copy: the defaults
  }
  if (stored && typeof stored === 'object' && !Array.isArray(stored)) {
    // Only a saved true selects Hi-Fi: false, a missing value (a copy saved before the switch
    // existed) or anything else is Lo-Fi, the default
    const values = { ...defaults, ...stored, [ASSET_SWITCH]: stored[ASSET_SWITCH] === true };
    applySettings(values);
    saved = readSettings();
  }

  buttons.save.addEventListener('click', () => saveSettings(readSettings()));
  buttons.resetSaved.addEventListener('click', () => reset(saved, buttons.resetSaved));
  buttons.resetDefaults.addEventListener('click', () => {
    try {
      localStorage.removeItem(STORAGE_KEY);
    } catch {
      // Storage blocked: there is no saved copy to delete
    }
    saved = null;
    reset(defaults, buttons.resetDefaults);
  });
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
}
