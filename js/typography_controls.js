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
