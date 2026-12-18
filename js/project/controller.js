/**
 * Save Project and Open Project (P13, C03 v1): one transaction at a time over the committed
 * document, separate from deck exchange.
 *
 * Save captures one immutable committed revision, checks it by the same rules as Open, writes one
 * project.pfproject and hands it to the browser's download. Open stages a separate candidate from
 * the chosen file, checks the container, every record, join, original, installed resource and
 * catalog claim, lets the app prepare it without live callbacks, asks before replacing, then swaps
 * once. Anything refused, cancelled, superseded or overtaken by a newer live revision discards only
 * the candidate: the current work, its handles and the saved preferences stay exactly as they were.
 *
 * The app (js/app.js, P02) supplies the host below and mounts the buttons; producers supply their
 * record captures and value validators through it. This module never writes storage, never fetches
 * outside the installed app and never dispatches import, preference or language handlers.
 *
 * host = {
 *   t(key, params)                 localized text (js/i18n.js keys listed in MESSAGE_KEYS)
 *   live()                         { instance, revision } of the live document (deck, edits, settings,
 *                                  selectors): any committed change advances it
 *   pending()                      labels of unfinished inputs (an open card editor, import, back
 *                                  pick, language, image, Token data); empty when the document is
 *                                  committed. Save and Open refuse while it is not empty, and Open
 *                                  asks again immediately before the swap
 *   commitDrafts()                 validates quantity drafts (C01); { ok } or { ok: false, focus }
 *   capture()                      immutable committed snapshot, synchronously:
 *                                  { instance, revision, deck (C01 doc), generatorOf(editGroupId),
 *                                    sourceIdOf(copyId), records: { selection, quality, composition,
 *                                    text, images, typography, settings }, originals: Map id → bytes }
 *   env                            { validators, customTypes, assetRequirements, openReference, readFile,
 *                                    decode } (decode: image decoder, default createImageBitmap)
 *   prepare(candidate, { signal }) builds the new root (models, controls, labels, first render inputs)
 *                                  with no live callbacks; candidate = { parts, staged, checked, deck }
 *   install(prepared)              synchronous single swap; all or nothing (throws with the old root
 *                                  still in place)
 *   discard(prepared)              releases what prepare made (never the live root's handles)
 *   download(blob, filename)       starts one download; throws when it cannot
 *   labelOf(owner)                 a readable owner for a list: { tileId | editGroupId | copyId | role }
 *   reveal(owner)                  optional: Repair in the unsupported-items dialog shows and
 *                                  focuses the first listed owner (its tile, editor or the back
 *                                  control); without it Repair only closes the dialog
 *   restoredHeading()              the element to focus after a successful Open
 * }
 */

import { LIMITS, ProjectError, archiveParts, openArchive, parseStrictJson } from './archive.js';
import { describe, stageAttachments } from './attachments.js';
import {
  attachmentRefs,
  buildManifest,
  checkDocument,
  deckFromRecord,
  deckRecordOf,
  readDeclaration,
  readInstalledFile,
  validateManifest,
} from './bindings.js';

export const PROJECT_FILENAME = 'project.pfproject';
export const PROJECT_EXTENSION = '.pfproject';
export const DECLARATION_PATH = 'assets/runtime-resources.json';
const PROJECT_MIME = 'application/octet-stream';

/** The js/i18n.js keys this module uses (P02 adds them in all five languages). */
export const MESSAGE_KEYS = Object.freeze([
  'projectSaveBtn',
  'projectOpenBtn',
  'projectCancelBtn',
  'projectBusySaving',
  'projectBusyOpening',
  'projectBusyOther',
  'projectSaveStarted',
  'projectSaveCancelled',
  'projectOpenCancelled',
  'projectPending',
  'projectDraftInvalid',
  'projectChanged',
  'projectUnsupportedTitle',
  'projectUnsupportedIntro',
  'projectRepairBtn',
  'projectOpenTitle',
  'projectOpenFile',
  'projectOpenCounts',
  'projectOpenWarning',
  'projectReplaceBtn',
  'projectSaveFirstBtn',
  'projectOpened',
  'projectOpenErrorTitle',
  'projectSaveErrorTitle',
  'projectKeepIntro',
  'projectCloseBtn',
  'projectDeckFileHint',
  'projectExchangeHint',
  'projectReason',
]);

// Reasons are one key with a `reason` parameter; the dictionary picks the sentence per reason
// (see the P02 patch note). Unknown codes fall back to 'invalid'.
const REASONS = Object.freeze([
  'limit',
  'zip',
  'manifest',
  'format',
  'version',
  'invalid',
  'attachment',
  'attachment-missing',
  'attachment-unreferenced',
  'requires',
  'identity',
  'link',
  'binding-unavailable',
  'unreadable',
  'cancelled',
]);

function reasonOf(error) {
  const code = error && error.code;
  if (!code) return 'invalid';
  if (code.startsWith('zip-')) return 'zip';
  if (code.startsWith('manifest') || code.startsWith('json-')) return 'manifest';
  if (code === 'slot-version') return 'version';
  if (code === 'envelope' || code === 'slot') return 'invalid';
  return REASONS.includes(code) ? code : 'invalid';
}

/** Whether a file is (most likely) a project rather than a deck list: for the import box hint. */
export async function isProjectFile(file) {
  if (!file) return false;
  if (typeof file.name === 'string' && file.name.toLowerCase().endsWith(PROJECT_EXTENSION)) return true;
  try {
    const head = new Uint8Array(await file.slice(0, 4).arrayBuffer());
    return head[0] === 0x50 && head[1] === 0x4b && head[2] === 0x03 && head[3] === 0x04;
  } catch {
    return false;
  }
}

/** Whether refused bytes look like a deck list (.ydk or YDKE), to point at the import box instead. */
async function looksLikeDeckList(file) {
  try {
    const text = new TextDecoder().decode(await file.slice(0, 4096).arrayBuffer());
    return /^\s*(#main|#extra|!side|ydke:\/\/)/m.test(text);
  } catch {
    return false;
  }
}

async function loadDeclaration(readFile) {
  let bytes;
  try {
    bytes = await readFile(DECLARATION_PATH);
  } catch {
    return null; // no declaration installed: any requirement is then reported as not installed
  }
  // A broken installed declaration is an installation problem, never the project's manifest
  let tree;
  try {
    tree = parseStrictJson(bytes, { maxDepth: LIMITS.jsonDepth });
  } catch (error) {
    throw new ProjectError('requires', { reason: 'declaration', why: (error && error.code) || 'json' });
  }
  return readDeclaration(tree);
}

const SUPERSEDED = Symbol('superseded');

/**
 * The controller. `ui` defaults to the dialog and status UI below; it is replaceable so the
 * transaction can be driven without a page.
 */
export function createProjectController(host, { ui = null } = {}) {
  const view = ui || createDialogUI(host);
  let seq = 0;
  let current = null; // { id, kind, abort, parent }

  const env = () => host.env || {};
  const readFile = () => env().readFile || readInstalledFile;

  /**
   * Whether a new top-level operation may start now; says why not, and changes nothing else (so a
   * refused action leaves the document, drafts and focus alone). Only a newer Open may take over,
   * and only from an Open that is still staging its candidate: once an Open asks to replace (its
   * dialog, a Save first child, the swap) every other action waits for it.
   */
  function admissible(kind) {
    if (!current) return true;
    if (kind === 'open' && current.kind === 'open' && current.staging) return true;
    view.status(host.t('projectBusyOther'), { error: true });
    return false;
  }
  function begin(kind, parent = null) {
    if (!parent) {
      if (!admissible(kind)) return null;
      if (current) current.abort.abort(); // the newer Open supersedes the one still staging
    }
    const op = { id: ++seq, kind, abort: new AbortController(), parent, staging: kind === 'open' && !parent };
    if (!parent) current = op;
    return op;
  }
  /** The first unfinished input, refused by name (the user retries when it has finished). */
  function refusePending() {
    const pend = host.pending();
    if (pend.length === 0) return false;
    view.status(host.t('projectPending', { operation: pend[0] }), { error: true });
    return true;
  }
  const isCurrent = (op) => !op.abort.signal.aborted && (op.parent ? isCurrent(op.parent) : current === op);
  // Still the operation in charge apart from the user's own Cancel of it
  const owned = (op) => (op.parent ? isCurrent(op.parent) : current === op);
  function gate(op) {
    if (isCurrent(op)) return;
    // The user's Cancel is reported as cancelled; a newer operation's takeover stays silent
    if (op.userCancelled && owned(op)) throw new ProjectError('cancelled');
    throw SUPERSEDED;
  }
  // Only the operation in charge touches progress: a superseded one (or the child of one) leaves the
  // newer operation's busy state, Cancel button and status alone
  function end(op) {
    if (owned(op)) view.idle();
    if (!op.parent && current === op) current = null;
  }
  const sameLive = (a) => {
    const b = host.live();
    return a.instance === b.instance && a.revision === b.revision;
  };

  /** Turns a refusal into localized lines and an affected-item list. */
  function explain(error) {
    const t = host.t;
    const items = [];
    const list =
      error && error.code === 'unsupported'
        ? error.details.issues.map((i) => ({ code: i.code, details: i }))
        : [{ code: (error && error.code) || 'invalid', details: (error && error.details) || {} }];
    for (const issue of list) {
      const d = issue.details;
      const where = d.tileId || d.editGroupId || d.copyId || d.role ? d : null;
      const owner = where ? host.labelOf(d) : null;
      items.push({
        owner,
        where,
        text: t('projectReason', {
          reason: reasonOf({ code: issue.code }),
          slot: d.slot || '',
          path: d.path || d.field || d.member || '',
          detail: d.reason || d.feature || d.limit || '',
          kind: d.kind || '',
          id: d.id || d.attachmentId || '',
          version: d.version || '',
          max: d.max ?? '',
          actual: d.actual ?? '',
        }),
      });
    }
    return items;
  }

  // ---------------------------------------------------------------------------------------------
  // Save

  /**
   * Saves the committed document. With `parent` (Save first, from the Replace confirmation) it is a
   * child action pinned to that parent's live revision and never approves the replacement.
   * Resolves with true when a download was started.
   */
  async function save({ invoker = null, parent = null } = {}) {
    // Busy and pending refusals come before drafts are committed: a refused Save changes nothing
    if (!parent && !admissible('save')) return false;
    if (refusePending()) return false;
    const drafts = host.commitDrafts();
    if (!drafts.ok) {
      view.status(host.t('projectDraftInvalid'), { error: true });
      drafts.focus?.focus?.();
      return false;
    }
    const op = begin('save', parent);
    if (!op) return false;
    let repairTarget = null;
    try {
      view.busy(host.t('projectBusySaving'), () => {
        op.userCancelled = true;
        op.abort.abort();
      });
      const snap = host.capture();
      if (parent && (snap.instance !== parent.base.instance || snap.revision !== parent.base.revision)) return false;
      const records = {
        ...snap.records,
        deck: deckRecordOf(snap.deck, { generatorOf: snap.generatorOf, sourceIdOf: snap.sourceIdOf }),
      };
      // Originals in order of first reference, each described (and decoded) once
      const refs = attachmentRefs(records);
      const order = [...new Set(refs.map((r) => r.attachmentId))];
      const rows = [];
      const images = [];
      const failed = [];
      for (const id of order) {
        if (op.abort.signal.aborted) throw new ProjectError('cancelled');
        const bytes = snap.originals.get(id);
        const affected = refs.filter((r) => r.attachmentId === id);
        if (!bytes) {
          for (const r of affected) failed.push({ code: 'attachment-missing', details: { ...r.owner, slot: r.slot, path: r.path, attachmentId: id } });
          continue;
        }
        try {
          const row = await describe(bytes, { decode: env().decode });
          if (row.id !== id) throw new ProjectError('attachment', { reason: 'digest', attachmentId: id });
          rows.push(row);
          images.push({ hex: id.slice('sha256:'.length), bytes });
        } catch (error) {
          if (!(error instanceof ProjectError) || error.code === 'cancelled') throw error;
          for (const r of affected) failed.push({ code: error.code, details: { ...error.details, ...r.owner, slot: r.slot, path: r.path } });
        }
      }
      gate(op);
      const declaration = await loadDeclaration(readFile());
      gate(op);
      let checked = null;
      try {
        checked = await checkDocument(
          { records, attachments: rows, requires: [] },
          { ...env(), mode: 'save', declaration, readFile: readFile(), signal: op.abort.signal },
        );
      } catch (error) {
        if (!(error instanceof ProjectError) || error.code === 'cancelled') throw error;
        const more = error.code === 'unsupported' ? error.details.issues.map((i) => ({ code: i.code, details: i })) : [{ code: error.code, details: error.details }];
        failed.push(...more);
      }
      gate(op);
      if (failed.length > 0) {
        throw new ProjectError('unsupported', { issues: failed.map((f) => ({ code: f.code, ...f.details })) });
      }
      if (!sameLive(snap)) throw new ProjectError('changed');

      const manifest = buildManifest({ records, attachments: rows, requires: checked.requires });
      const blob = new Blob(archiveParts({ manifest, images }), { type: PROJECT_MIME });
      // Same container rules as Open on the very bytes that will be downloaded
      const reread = await openArchive(blob);
      validateManifest(reread.manifest);
      if (reread.names.length !== rows.length + 1) throw new ProjectError('zip-structure', { reason: 'written' });
      gate(op);
      if (!sameLive(snap)) throw new ProjectError('changed');
      host.download(blob, PROJECT_FILENAME);
      view.status(host.t('projectSaveStarted', { name: PROJECT_FILENAME }));
      return true;
    } catch (error) {
      if (error === SUPERSEDED || !owned(op)) return false;
      if (op.abort.signal.aborted || (error instanceof ProjectError && error.code === 'cancelled') || error?.name === 'AbortError') {
        view.status(host.t('projectSaveCancelled'));
        return false;
      }
      if (error instanceof ProjectError && error.code === 'changed') {
        view.status(host.t('projectChanged'), { error: true });
        return false;
      }
      if (error instanceof ProjectError && error.code === 'unsupported') {
        // Repair or Cancel only: nothing was written. Repair takes the user to the first listed item.
        const items = explain(error);
        const choice = await view.dialog({
          title: host.t('projectUnsupportedTitle'),
          lines: [host.t('projectUnsupportedIntro')],
          items,
          buttons: [
            { value: 'cancel', label: host.t('projectCancelBtn'), focus: true },
            { value: 'repair', label: host.t('projectRepairBtn') },
          ],
        });
        const first = items.find((item) => item.where);
        // A child Save returns to its parent's Replace dialog instead (that dialog covers the page)
        if (choice === 'repair' && first && !parent && typeof host.reveal === 'function') {
          repairTarget = first.where;
        }
        if (!parent && owned(op)) view.status(host.t('projectUnsupportedTitle'), { error: true });
        return false;
      }
      await view.dialog({
        title: host.t('projectSaveErrorTitle'),
        lines: [host.t('projectKeepIntro')],
        items: explain(error instanceof ProjectError ? error : new ProjectError('invalid', { reason: 'internal' })),
        buttons: [{ value: 'close', label: host.t('projectCloseBtn'), focus: true }],
      });
      if (!parent && owned(op)) view.status(host.t('projectSaveErrorTitle'), { error: true });
      return false;
    } finally {
      end(op);
      if (repairTarget) {
        try {
          host.reveal(repairTarget);
        } catch {
          view.returnFocus(invoker);
        }
      } else if (!parent) view.returnFocus(invoker);
    }
  }

  // ---------------------------------------------------------------------------------------------
  // Open

  async function open(file, { invoker = null } = {}) {
    // Unfinished inputs (an open editor, an import, a back pick…) are named first; nothing starts
    if (!admissible('open') || refusePending()) return false;
    const op = begin('open');
    if (!op) return false;
    op.base = host.live();
    const signal = op.abort.signal;
    let prepared = null;
    let opened = false;
    view.busy(host.t('projectBusyOpening'), cancel);
    try {
      const archive = await openArchive(file);
      gate(op);
      const parts = validateManifest(archive.manifest);
      const staged = await stageAttachments(parts.attachments, archive, { signal, decode: env().decode });
      gate(op);
      const declaration = parts.requires.length > 0 ? await loadDeclaration(readFile()) : null;
      gate(op);
      const checked = await checkDocument(parts, { ...env(), mode: 'open', declaration, readFile: readFile(), signal });
      gate(op);
      const deck = deckFromRecord(parts.records.deck);
      prepared = await host.prepare({ parts, staged, checked, deck }, { signal });
      gate(op);
      if (!sameLive(op.base)) throw new ProjectError('changed');

      // Ask before replacing, Cancel focused; Save first returns here without replacing
      const counts = { main: 0, extra: 0, side: 0, tiles: new Set(parts.records.deck.copies.map((c) => c.tileId)).size };
      for (const c of parts.records.deck.copies) counts[c.section] += 1;
      // From here this Open asks to replace: no newer Open supersedes it, other actions wait
      op.staging = false;
      view.idle();
      for (;;) {
        const choice = await view.dialog({
          title: host.t('projectOpenTitle'),
          lines: [
            host.t('projectOpenFile', { name: file.name || PROJECT_FILENAME }),
            host.t('projectOpenCounts', counts),
            host.t('projectOpenWarning'),
          ],
          items: [],
          buttons: [
            { value: 'cancel', label: host.t('projectCancelBtn'), focus: true },
            { value: 'save-first', label: host.t('projectSaveFirstBtn') },
            { value: 'replace', label: host.t('projectReplaceBtn'), primary: true },
          ],
        });
        gate(op);
        if (choice !== 'replace' && choice !== 'save-first') throw new ProjectError('cancelled');
        if (choice === 'save-first') {
          await save({ parent: op });
          gate(op);
          if (!sameLive(op.base)) throw new ProjectError('changed');
          continue;
        }
        break;
      }
      gate(op);
      if (!sameLive(op.base)) throw new ProjectError('changed');
      // An editor or input that began while the dialog was up would be swapped from under the user
      const pend = host.pending();
      if (pend.length > 0) throw new ProjectError('pending', { operation: pend[0] });
      host.install(prepared); // one synchronous swap; throws with the old root in place
      prepared = null;
      opened = true;
      view.status(host.t('projectOpened', { name: file.name || PROJECT_FILENAME }));
      return true;
    } catch (error) {
      if (error === SUPERSEDED || current !== op) return false;
      const cancelled = error instanceof ProjectError && error.code === 'cancelled';
      if (signal.aborted || cancelled || (error && error.name === 'AbortError')) {
        view.status(host.t('projectOpenCancelled'));
        return false;
      }
      if (error instanceof ProjectError && error.code === 'changed') {
        view.status(host.t('projectChanged'), { error: true });
        return false;
      }
      if (error instanceof ProjectError && error.code === 'pending') {
        view.status(host.t('projectPending', { operation: error.details.operation }), { error: true });
        return false;
      }
      const known = error instanceof ProjectError ? error : new ProjectError('invalid', { reason: 'internal' });
      const lines = [host.t('projectKeepIntro')];
      if (known.code === 'zip-structure' && (await looksLikeDeckList(file))) lines.push(host.t('projectDeckFileHint'));
      // The hint reads the file asynchronously too. An older Open cannot show its error over
      // the winner's work, or restore focus after the winner has already finished.
      if (current !== op) return false;
      if (signal.aborted) {
        view.status(host.t('projectOpenCancelled'));
        return false;
      }
      op.staging = false;
      await view.dialog({
        title: host.t('projectOpenErrorTitle'),
        lines,
        items: explain(known),
        buttons: [{ value: 'close', label: host.t('projectCloseBtn'), focus: true }],
      });
      if (owned(op)) view.status(host.t('projectOpenErrorTitle'), { error: true });
      return false;
    } finally {
      if (prepared) {
        try {
          host.discard(prepared);
        } catch {
          // releasing a candidate never touches the live document
        }
      }
      const ownsFocus = current === op;
      end(op);
      // Only the winner owns progress and focus: a superseded Open leaves both to the newer one
      if (opened) view.focus(host.restoredHeading && host.restoredHeading());
      else if (ownsFocus) view.returnFocus(invoker);
    }
  }

  /** Cancels the current operation (the busy Cancel button, Escape on the status). */
  function cancel() {
    if (current) {
      current.userCancelled = true;
      current.abort.abort();
    }
  }

  /**
   * Wires the app's buttons: Save, Open (its own single file picker, cleared after each pick so the
   * same file can be retried) and the status element (role=status) the busy state and results use.
   */
  function attach({ saveButton, openButton, fileInput, statusEl }) {
    view.mount(statusEl);
    saveButton.addEventListener('click', () => save({ invoker: saveButton }));
    openButton.addEventListener('click', () => fileInput.click());
    fileInput.addEventListener('change', () => {
      const file = fileInput.files && fileInput.files[0];
      fileInput.value = '';
      if (file) open(file, { invoker: openButton });
    });
  }

  return { save, open, cancel, attach, busy: () => current !== null };
}

// ---------------------------------------------------------------------------------------------
// Dialog and status UI (built here so the shell only mounts buttons; text is always textContent)

function createDialogUI(host) {
  let statusEl = null;
  let cancelBtn = null;
  let dialogEl = null;

  function mount(el) {
    statusEl = el;
  }
  function setStatus(text, { error = false } = {}) {
    if (!statusEl) return;
    statusEl.textContent = text;
    statusEl.classList.toggle('status-error', error);
    statusEl.classList.toggle('status-info', !error);
  }
  function busy(text, onCancel) {
    setStatus(text);
    if (!statusEl) return;
    statusEl.setAttribute('aria-busy', 'true');
    // One Cancel button at a time: a newer operation replaces the superseded one's
    if (cancelBtn) cancelBtn.remove();
    cancelBtn = document.createElement('button');
    cancelBtn.type = 'button';
    cancelBtn.className = 'btn-mini';
    cancelBtn.textContent = host.t('projectCancelBtn');
    cancelBtn.addEventListener('click', onCancel);
    statusEl.after(cancelBtn);
  }
  function idle() {
    if (statusEl) statusEl.removeAttribute('aria-busy');
    if (cancelBtn) {
      cancelBtn.remove();
      cancelBtn = null;
    }
  }

  function ensureDialog() {
    if (dialogEl) return dialogEl;
    dialogEl = document.createElement('dialog');
    dialogEl.className = 'modal project-modal';
    dialogEl.id = 'project-modal';
    dialogEl.setAttribute('aria-labelledby', 'project-modal-title');
    dialogEl.setAttribute('aria-describedby', 'project-modal-body');
    const form = document.createElement('form');
    form.className = 'modal-card';
    form.method = 'dialog';
    const header = document.createElement('div');
    header.className = 'modal-header';
    const title = document.createElement('h2');
    title.id = 'project-modal-title';
    header.append(title);
    const body = document.createElement('div');
    body.id = 'project-modal-body';
    const list = document.createElement('ul');
    list.className = 'project-modal-list';
    const row = document.createElement('div');
    row.className = 'btn-row';
    form.append(header, body, list, row);
    dialogEl.append(form);
    document.body.append(dialogEl);
    return dialogEl;
  }

  /** A labelled modal; resolves with the chosen button value, or 'cancel' on Escape. */
  function dialog({ title, lines, items, buttons }) {
    const el = ensureDialog();
    el.querySelector('#project-modal-title').textContent = title;
    const body = el.querySelector('#project-modal-body');
    body.replaceChildren(...lines.map((line) => Object.assign(document.createElement('p'), { textContent: line })));
    const list = el.querySelector('.project-modal-list');
    list.replaceChildren(
      ...items.map(({ owner, text }) => {
        const li = document.createElement('li');
        li.textContent = owner ? `${owner}: ${text}` : text;
        return li;
      }),
    );
    list.hidden = items.length === 0;
    const row = el.querySelector('.btn-row');
    let focusBtn = null;
    row.replaceChildren(
      ...buttons.map((b) => {
        const btn = document.createElement('button');
        btn.type = 'submit';
        btn.value = b.value;
        btn.className = b.primary ? 'btn btn-primary' : 'btn btn-secondary';
        btn.textContent = b.label;
        if (b.focus) focusBtn = btn;
        return btn;
      }),
    );
    el.returnValue = '';
    return new Promise((resolve) => {
      el.addEventListener('close', () => resolve(el.returnValue || 'cancel'), { once: true });
      el.showModal();
      focusBtn?.focus();
    });
  }

  function focus(el) {
    if (el && typeof el.focus === 'function') {
      if (!el.hasAttribute('tabindex') && !/^(A|BUTTON|INPUT|SELECT|TEXTAREA)$/.test(el.tagName)) el.setAttribute('tabindex', '-1');
      el.focus();
    }
  }
  function returnFocus(invoker) {
    if (invoker && invoker.isConnected) invoker.focus();
  }

  return { mount, status: setStatus, busy, idle, dialog, focus, returnFocus };
}
