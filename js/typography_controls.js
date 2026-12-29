import { NAME_PRESETS, NAME_PATTERNS, NAME_FONTS, PENDULUM_SIZES } from './typography.js';

/**
 * Field-local character insertion for C08. The host supplies the field, its labelled toggle and
 * panel, translated accessible names, and the current draft identity. No edits are committed here:
 * one input event lets the host update its ordinary draft and its coupled type-line controls.
 */
export const QUICK_CHARACTERS = Object.freeze(['●', 'Я', 'Ɐ', 'Ø', '™', '©', '★', '∞', '☆']);

/**
 * Mount a picker beside one text input or textarea. `revision` must change whenever the target's
 * draft or edit context changes, including A→B→A; `isCurrent` checks that this is still the field
 * and dialog opening for which the picker was mounted. Labels are already localized by the host:
 * { open, close, group, character(glyph) }. The host owns layout and any language-change remount.
 * Returns { close, destroy }. Escape closes the picker before the enclosing dialog sees it.
 */
export function createCharacterPicker({ target, trigger, panel, labels, revision, isCurrent }) {
  if (!target || !trigger || !panel || typeof revision !== 'function' || typeof isCurrent !== 'function' ||
      !labels || typeof labels.character !== 'function') throw new TypeError('Character picker needs a field, controls, labels and draft guards');

  const listeners = [];
  let saved = null;
  let opened = null;
  let composing = false;
  let triggerWasDisabled = false;
  let destroyed = false;
  const listen = (node, type, handler, options) => {
    node.addEventListener(type, handler, options);
    listeners.push(() => node.removeEventListener(type, handler, options));
  };
  const activeContext = () => {
    if (destroyed || !isCurrent() || !target.isConnected || !trigger.isConnected ||
        !panel.isConnected || target.disabled || target.readOnly ||
        target.closest('[hidden], [inert], [aria-hidden="true"]')) return false;
    // Also catch CSS-hidden fields and closed dialogs, including hidden ancestors.
    return target.getClientRects().length > 0 &&
      target.ownerDocument.defaultView.getComputedStyle(target).visibility === 'visible';
  };
  const usable = () => !composing && !trigger.disabled && activeContext();
  const capture = (onBlur = false) => {
    if (!usable() || (!onBlur && target.ownerDocument.activeElement !== target)) return;
    const start = target.selectionStart;
    const end = target.selectionEnd;
    if (start === null || end === null) return;
    saved = { start, end, value: target.value, revision: revision() };
    // Follow a new selection in this same open draft, but never refresh its identity.
    if (opened && Object.is(opened.revision, saved.revision) && opened.value === saved.value) {
      opened.start = start;
      opened.end = end;
    }
  };
  const close = ({ focus = false } = {}) => {
    panel.hidden = true;
    trigger.setAttribute('aria-expanded', 'false');
    trigger.setAttribute('aria-label', labels.open);
    opened = null;
    if (focus && usable()) target.focus();
  };
  const open = () => {
    if (!usable()) return;
    capture();
    const current = revision();
    // No prior caret for this revision means first activation inserts at the end.
    const range = saved && Object.is(saved.revision, current) && saved.value === target.value
      ? saved : { start: target.value.length, end: target.value.length, value: target.value, revision: current };
    opened = { ...range };
    panel.hidden = false;
    trigger.setAttribute('aria-expanded', 'true');
    trigger.setAttribute('aria-label', labels.close);
  };
  const insert = (glyph) => {
    // A pointer can activate a glyph while the text field still has focus.
    capture();
    if (!opened || !usable() || !Object.is(opened.revision, revision()) || opened.value !== target.value) {
      close();
      return;
    }
    const { start, end } = opened;
    target.setRangeText(glyph, start, end, 'end');
    target.focus();
    // Use the field's realm so ordinary form listeners see exactly one bubbling input event.
    target.dispatchEvent(new target.ownerDocument.defaultView.Event('input', { bubbles: true }));
    close();
    capture();
  };

  trigger.type = 'button';
  trigger.setAttribute('aria-expanded', 'false');
  trigger.setAttribute('aria-label', labels.open);
  if (panel.id) trigger.setAttribute('aria-controls', panel.id);
  panel.hidden = true;
  panel.setAttribute('role', 'group');
  panel.setAttribute('aria-label', labels.group);
  panel.replaceChildren(...QUICK_CHARACTERS.map((glyph) => {
    const button = target.ownerDocument.createElement('button');
    button.type = 'button';
    button.textContent = glyph;
    button.setAttribute('aria-label', labels.character(glyph));
    listen(button, 'click', () => insert(glyph));
    return button;
  }));
  for (const event of ['focus', 'select', 'keyup', 'pointerup', 'input']) listen(target, event, () => capture());
  // On blur the form's bubbling input handler has already advanced its draft revision.
  listen(target, 'blur', () => capture(true));
  listen(target, 'compositionstart', () => {
    triggerWasDisabled = trigger.disabled;
    composing = true;
    saved = null;
    close();
    trigger.disabled = true;
  });
  listen(target, 'compositionend', () => {
    composing = false;
    if (activeContext()) {
      trigger.disabled = triggerWasDisabled;
      capture();
    } else {
      // A host that replaces or deactivates this context owns its next disabled state.
      saved = null;
      close();
    }
  });
  listen(trigger, 'click', () => { if (opened) close({ focus: true }); else open(); });
  const escape = (event) => {
    if (event.key !== 'Escape' || !opened) return;
    event.preventDefault();
    event.stopPropagation();
    close({ focus: true });
  };
  listen(trigger, 'keydown', escape);
  listen(panel, 'keydown', escape);
  listen(target, 'keydown', escape);
  return {
    close,
    destroy() {
      close();
      if (composing && activeContext()) trigger.disabled = triggerWasDisabled;
      destroyed = true;
      for (const remove of listeners) remove();
      panel.replaceChildren();
    },
  };
}


/**
 * Mount the name appearance controls for one editor opening. The editor owns
 * the draft and its Save/Cancel transaction. `read` returns the current
 * namePreset, namePattern, nameFont and nameOutline. `onChange` applies
 * one field to that same draft and performs its normal revision/preview update.
 * `isCurrent` must reject stale dialog openings. Labels come from the host locale.
 */
export function mountNameStyleControls({ container, read, onChange, isCurrent, labels }) {
  if (!container || typeof read !== 'function' || typeof onChange !== 'function' ||
      typeof isCurrent !== 'function' || !labels || typeof labels.preset !== 'function' ||
      typeof labels.pattern !== 'function' || typeof labels.font !== 'function') throw new TypeError('Name controls need a current draft and localized labels');
  const text = (value) => {
    if (typeof value !== 'string' || !value.trim()) throw new TypeError('Name control label unavailable');
    return value;
  };
  const fields = [
    { key: 'namePreset', values: NAME_PRESETS, initial: 'auto', option: labels.preset },
    { key: 'namePattern', values: NAME_PATTERNS, initial: 'preset', option: labels.pattern },
    { key: 'nameFont', values: NAME_FONTS, initial: 'auto', option: labels.font },
  ];
  const doc = container.ownerDocument;
  const group = doc.createElement('fieldset');
  const legend = doc.createElement('legend');
  legend.textContent = text(labels.group);
  group.append(legend);
  const listeners = [];
  let destroyed = false;
  for (const field of fields) {
    const row = doc.createElement('div');
    const label = doc.createElement('label');
    const caption = doc.createElement('span');
    const select = doc.createElement('select');
    const reset = doc.createElement('button');
    caption.textContent = text(labels[field.key]);
    select.name = field.key;
    for (const value of field.values) {
      const option = doc.createElement('option');
      option.value = value;
      option.textContent = text(field.option(value));
      select.append(option);
    }
    reset.type = 'button';
    reset.textContent = text(labels.reset);
    reset.setAttribute('aria-label', `${text(labels.reset)}: ${caption.textContent}`);
    label.append(caption, select);
    row.append(label, reset);
    group.append(row);
    field.select = select;
    field.reset = reset;
  }
  const outlineLabel = doc.createElement('label');
  const outline = doc.createElement('input');
  outline.type = 'checkbox';
  outline.name = 'nameOutline';
  outlineLabel.append(outline, ' ', text(labels.nameOutline));
  group.append(outlineLabel);
  const outlineField = { key: 'nameOutline', values: [false, true] };
  const validChoices = (values) => values && [...fields, outlineField].every(
    ({ key, values: choices }) => choices.includes(values[key]));
  const disable = () => {
    for (const field of fields) { field.select.disabled = true; field.reset.disabled = true; }
    outline.disabled = true;
  };
  let renderGeneration = 0;
  const render = () => {
    if (destroyed) return;
    const generation = ++renderGeneration;
    const latest = () => !destroyed && generation === renderGeneration;
    let current = isCurrent();
    if (!latest()) return;
    if (!current) { disable(); return; }
    let values;
    try {
      values = read();
      if (!latest()) return;
      if (!validChoices(values)) {
        throw new TypeError('Invalid saved name appearance');
      }
    } catch (error) { if (latest()) disable(); throw error; }
    // A read can synchronously replace the opening or render a newer draft.
    current = isCurrent();
    if (!latest()) return;
    if (!current) { disable(); return; }
    outline.checked = values.nameOutline;
    outline.disabled = false;
    for (const field of fields) {
      current = isCurrent();
      if (!latest()) return;
      if (!current) { disable(); return; }
      field.select.value = values[field.key];
      field.select.disabled = false;
      const disabled = values[field.key] === field.initial;
      // Only hand focus off while the same enabled Reset still owns it. A host
      // focus move, hidden control or stale opening must never be overridden.
      if (disabled && !field.reset.disabled && doc.activeElement === field.reset &&
          group.isConnected && field.select.isConnected &&
          !field.select.matches(':disabled') &&
          !field.select.closest('[hidden], [inert], [aria-hidden="true"]') &&
          field.select.getClientRects().length > 0 &&
          doc.defaultView.getComputedStyle(field.select).visibility === 'visible') {
        current = isCurrent();
        if (!latest()) return;
        if (!current) { disable(); return; }
        if (doc.activeElement === field.reset) {
          field.select.focus();
          // A focus handler can render a newer draft even in the same opening.
          if (!latest()) return;
          current = isCurrent();
          if (!latest()) return;
          if (!current) { disable(); return; }
        }
      }
      field.reset.disabled = disabled;
    }
  };
  const apply = (field, value) => {
    if (destroyed) return;
    if (!isCurrent()) { render(); return; }
    const values = read();
    if (!validChoices(values) || !field.values.includes(value)) {
      render();
      throw new TypeError('Invalid name control value');
    }
    if (values[field.key] === value) { render(); return; }
    try { onChange(field.key, value); } finally { render(); }
  };
  for (const field of fields) {
    const change = () => apply(field, field.select.value);
    const reset = () => apply(field, field.initial);
    field.select.addEventListener('change', change);
    field.reset.addEventListener('click', reset);
    listeners.push(() => field.select.removeEventListener('change', change));
    listeners.push(() => field.reset.removeEventListener('click', reset));
  }
  const changeOutline = () => apply(outlineField, outline.checked);
  outline.addEventListener('change', changeOutline);
  listeners.push(() => outline.removeEventListener('change', changeOutline));
  render();
  container.append(group);
  return {
    render,
    destroy() {
      if (destroyed) return;
      destroyed = true;
      for (const remove of listeners) remove();
      group.remove();
    },
  };
}


/**
 * Mount the C08 Pendulum box-size control for one editor opening. `read`
 * returns { pendulumSize, explicit }, where explicit says whether the draft has
 * its own stored choice. The host resolves a legacy-absent value before reading.
 * `onChange('pendulumSize', value)` stores an explicit choice; `onReset` clears
 * only that choice. Both callbacks synchronously update the host draft/revision.
 * `isApplicable` hides a non-Pendulum field without changing its dormant value.
 * Labels are supplied by the host: { group, pendulumSize, reset, size(value) }.
 */
export function mountPendulumSizeControl({ container, read, onChange, onReset, isCurrent, isApplicable, labels }) {
  if (!container || typeof read !== 'function' || typeof onChange !== 'function' ||
      typeof onReset !== 'function' || typeof isCurrent !== 'function' ||
      typeof isApplicable !== 'function' || !labels || typeof labels.size !== 'function') {
    throw new TypeError('Pendulum size needs a current draft and localized labels');
  }
  const text = (value) => {
    if (typeof value !== 'string' || !value.trim()) throw new TypeError('Pendulum size label unavailable');
    return value;
  };
  const doc = container.ownerDocument;
  const group = doc.createElement('fieldset');
  const legend = doc.createElement('legend');
  const label = doc.createElement('label');
  const caption = doc.createElement('span');
  const select = doc.createElement('select');
  const reset = doc.createElement('button');
  legend.textContent = text(labels.group);
  caption.textContent = text(labels.pendulumSize);
  select.name = 'pendulumSize';
  for (const value of PENDULUM_SIZES) {
    const option = doc.createElement('option');
    option.value = value;
    option.textContent = text(labels.size(value));
    select.append(option);
  }
  reset.type = 'button';
  reset.textContent = text(labels.reset);
  reset.setAttribute('aria-label', `${text(labels.reset)}: ${caption.textContent}`);
  label.append(caption, select);
  group.append(legend, label, reset);
  let destroyed = false;
  let renderGeneration = 0;
  const disable = () => { select.disabled = true; reset.disabled = true; };
  const readDraft = () => {
    const state = read();
    if (!state || !PENDULUM_SIZES.includes(state.pendulumSize) || typeof state.explicit !== 'boolean') {
      throw new TypeError('Invalid saved Pendulum size');
    }
    return { pendulumSize: state.pendulumSize, explicit: state.explicit };
  };
  const render = () => {
    if (destroyed) return;
    const generation = ++renderGeneration;
    const latest = () => !destroyed && generation === renderGeneration;
    let current = isCurrent();
    if (!latest()) return;
    if (!current) { disable(); group.hidden = true; return; }
    let applicable = isApplicable();
    if (!latest()) return;
    if (typeof applicable !== 'boolean') { disable(); throw new TypeError('Invalid Pendulum applicability'); }
    if (!applicable) { disable(); group.hidden = true; return; }
    let state;
    try { state = readDraft(); } catch (error) { if (latest()) disable(); throw error; }
    if (!latest()) return;
    current = isCurrent();
    if (!latest()) return;
    if (!current) { disable(); group.hidden = true; return; }
    applicable = isApplicable();
    if (!latest()) return;
    if (typeof applicable !== 'boolean') { disable(); throw new TypeError('Invalid Pendulum applicability'); }
    if (!applicable) { disable(); group.hidden = true; return; }
    group.hidden = false;
    select.value = state.pendulumSize;
    select.disabled = false;
    const resetDisabled = !state.explicit;
    if (resetDisabled && !reset.disabled && doc.activeElement === reset && group.isConnected &&
        select.isConnected && !select.matches(':disabled') &&
        !select.closest('[hidden], [inert], [aria-hidden="true"]') &&
        select.getClientRects().length > 0 &&
        doc.defaultView.getComputedStyle(select).visibility === 'visible') {
      current = isCurrent();
      if (!latest()) return;
      if (!current) { disable(); group.hidden = true; return; }
      applicable = isApplicable();
      if (!latest()) return;
      if (typeof applicable !== 'boolean') { disable(); throw new TypeError('Invalid Pendulum applicability'); }
      if (!applicable) { disable(); group.hidden = true; return; }
      if (doc.activeElement === reset) {
        select.focus();
        if (!latest()) return;
        current = isCurrent();
        if (!latest()) return;
        if (!current) { disable(); group.hidden = true; return; }
        applicable = isApplicable();
        if (!latest()) return;
        if (typeof applicable !== 'boolean') { disable(); throw new TypeError('Invalid Pendulum applicability'); }
        if (!applicable) { disable(); group.hidden = true; return; }
      }
    }
    reset.disabled = resetDisabled;
  };
  const apply = (resetting) => {
    if (destroyed) return;
    const generation = renderGeneration;
    const latest = () => !destroyed && generation === renderGeneration;
    let current = isCurrent();
    if (!latest()) return;
    if (!current) { render(); return; }
    let applicable = isApplicable();
    if (!latest()) return;
    if (typeof applicable !== 'boolean') { disable(); throw new TypeError('Invalid Pendulum applicability'); }
    if (!applicable) { render(); return; }
    let state;
    try { state = readDraft(); } catch (error) { if (latest()) disable(); throw error; }
    if (!latest()) return;
    current = isCurrent();
    if (!latest()) return;
    if (!current) { render(); return; }
    applicable = isApplicable();
    if (!latest()) return;
    if (typeof applicable !== 'boolean') { disable(); throw new TypeError('Invalid Pendulum applicability'); }
    if (!applicable) { render(); return; }
    if (!PENDULUM_SIZES.includes(select.value)) { render(); throw new TypeError('Invalid Pendulum size'); }
    if (resetting ? !state.explicit : state.explicit && state.pendulumSize === select.value) { render(); return; }
    try {
      if (resetting) onReset('pendulumSize');
      else onChange('pendulumSize', select.value);
    } finally { render(); }
  };
  const change = () => apply(false);
  const clear = () => apply(true);
  select.addEventListener('change', change);
  reset.addEventListener('click', clear);
  render();
  container.append(group);
  return {
    render,
    destroy() {
      if (destroyed) return;
      destroyed = true;
      select.removeEventListener('change', change);
      reset.removeEventListener('click', clear);
      group.remove();
    },
  };
}
