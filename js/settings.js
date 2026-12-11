/**
 * Saved settings: the sidebar's settings, kept in this browser's localStorage (so per page address)
 * and restored at startup. The theme remembers itself (see js/theme.js).
 */

const STORAGE_KEY = 'gprx_settings';

// The setting controls, by element id or radio group name, in the order they are applied: the
// bleed before the card gap, which its handler resets, and the crop marks before the registration
// marks, whose handler unchecks them
const CONTROLS = [
  'lang-select',
  'include-side-toggle',
  'replace-list-toggle',
  'art-pref',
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
];

let onSave = null;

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

/**
 * Saves values (from readSettings) and reports to the callback whether that worked.
 */
export function saveSettings(values) {
  // An uploaded back image is not kept, so Custom image is saved as None (front only)
  const copy = values['back-mode'] === 'custom' ? { ...values, 'back-mode': 'none' } : values;
  let ok = true;
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(copy));
  } catch {
    ok = false;
  }
  onSave(ok);
}

/**
 * Applies the saved settings over the defaults and binds the Save button. Run after the app's own
 * handlers are bound. onSaveResult(ok) runs after every save.
 */
export function initSettings(onSaveResult) {
  onSave = onSaveResult;
  let stored = null;
  try {
    stored = JSON.parse(localStorage.getItem(STORAGE_KEY));
  } catch {
    // Storage blocked or a broken saved copy: the defaults
  }
  if (stored && typeof stored === 'object') applySettings({ ...collect(true), ...stored });

  document
    .getElementById('save-settings-btn')
    .addEventListener('click', () => saveSettings(readSettings()));
}
