/**
 * Save Project and Open Project (P13, C03): one transaction at a time over the committed
 * document, separate from deck exchange.
 *
 * Save captures one immutable committed revision, checks it by the same rules as Open, writes one
 * .pfproject file via Save As or a download. Open stages a separate candidate from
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
 *                                  selectors): an equality-comparable revision covers the active
 *                                  nonreused owner incarnation, source intent epoch and committed
 *                                  state. Pure synchronous read and same stamp in capture().
 *   pending()                      initial non-quantity pending labels, including any active
 *                                  source/locale/editor intent, quantity transaction or incomplete
 *                                  quantity view. Allows existing drafts to reach C01 validation.
 *   pending({includeQuantityDrafts:true})
 *                                  strict later fence adds actual unresolved quantity drafts.
 *   savePreparation()              optional current checked artwork preparation to await on top-level Save.
 *                                  { attempt, settle(signal) }, or null while actual artwork is loading.
 *   artworkPending()               optional passive read of the pending artwork fence for Save.
 *   commitDrafts()                 atomic C01 validation on the still-current old owner;
 *                                  {ok:true} or {ok:false,focus}. The optional focus capability
 *                                  checks exact refused input/epoch, guards native blur, returns
 *                                  true only if focus succeeded. live()/capture() include the
 *                                  private quantity-intent epoch, even for type/revert or ABA.
 *   capture()                      immutable committed snapshot, synchronously:
 *                                  { instance, revision, deck (C01 doc), generatorOf(editGroupId),
 *                                    sourceIdOf(copyId), records: { selection, quality, composition,
 *                                    text, images, typography, settings }, originals: Map id → bytes }
 *                                  cutout optionally holds the Studio snapshot at this Save click.
 *                                  unresolvedCatalogSources optionally carries exact frozen same-entry
 *                                  receipts for unresolved selected-art ordinary catalog tiles.
 *                                  convertedCatalogSources optionally carries frozen { instance,
 *                                  revision, rows } for the same capture. Each frozen row joins
 *                                  tileId, editGroupId, ordered copyIds, canonicalId, artworkId,
 *                                  provenance and the exact frozen attachment descriptor.
 *                                  sourceIdOf returns explicit known null or exact provenance.
 *                                  settingsDataOf uses same immutable committed tile callbacks
 *                                  setNumberOf and sourcePrintedOriginalOf; no default for unavailable facts.
 *   env                            { validators, customTypes, assetRequirements, openReference, readFile,
 *                                    decode } (decode: image decoder, default createImageBitmap)
 *   prepare(candidate, { operation, signal }) builds the new root (models, controls, labels, first render inputs)
 *                                  with no live callbacks; candidate = { parts, staged, checked, deck, cutout }
 *                                  parts normalized and checked as v2, unresolved-source v3, or
 *                                  converted-source v4 when the fixed App host enables it.
 *                                  Reuse this operation and signal for the detached owners. The trusted
 *                                  stage is candidate-only; consumers retain their own original copies.
 *   install(prepared)              synchronous single swap; all or nothing (throws with the old root
 *                                  still in place)
 *   discard(prepared)              releases what prepare made (never the live root's handles)
 *   projectName(), setProjectName(name)  optional editable filename stem, outside the saved records
 *   pickSaveFile(options)          optional native Save As picker, requested only for a checked Blob
 *   hasSaveActivation()            whether a picker can open without another gesture
 *   download(blob, filename, requireCurrent) requests one download synchronously;
 *                                           returns false if the request is unconfirmed
 *   labelOf(owner)                 pure live owner label only for a same-current captured binding:
 *                                  { tileId | editGroupId | copyId | role }; incoming candidate
 *                                  errors use opaque ids without resolving them in the live deck
 *   reveal(owner)                  optional: Repair in the unsupported-items dialog shows and
 *                                  focuses the first listed owner. Global project-budget has
 *                                  exact limit/scope/member metadata and can reveal the overview;
 *                                  without a dedicated control the controller focuses the overview
 *                                  or invoker. Return only after actual current focus succeeds
 *                                  (otherwise throw for fallback). No automatic repair mutation.
 *   restoredHeading()              the element to focus after a successful Open
 *   afterOpen()                    optional, runs after committed Open and normal focus
 * }
 */

import { artworkTrimSourceId } from '../model.js';
import { LIMITS, ProjectError, archiveParts, archiveSize, checkLimit, openArchive, parseStrictJson } from './archive.js';
import {
  defaultDecode, describe, discardStagedCustody, isTrustedStage, readMaskMembers, stageAttachments,
} from './attachments.js';
import { cutoutMaskMembers, encodeCutoutCapture } from './cutout.js';
import {
  attachmentRefs,
  buildManifest,
  captureProjectRecordsForSave,
  CONVERTED_CATALOG_PROVENANCE,
  CONVERTED_PROJECT_VERSION,
  checkDocument,
  checkOpenDocument,
  isLegacyBackgroundFrameRequirement,
  mayNeedCheckedAppearance,
  copyInstalledBytes,
  deckFromRecord,
  deckRecordOf,
  readDeclaration,
  readInstalledFile,
  sha256Hex,
  UNRESOLVED_SETTINGS_REVISION,
  validateManifest,
} from './bindings.js';

export const PROJECT_FILENAME = 'project.pfproject';
export const PROJECT_EXTENSION = '.pfproject';
export const DECLARATION_PATH = 'assets/runtime-resources.json';
const PROJECT_MIME = 'application/octet-stream';

// Strip only the final project extension. Some downloads put one or more
// copy numbers after it. Keep the actual digits, including leading zeroes.
function openedProjectName(name) {
  return (name || PROJECT_FILENAME).replace(/\.pfproject((?:-[0-9]+)*)$/iu, '$1') || 'project';
}

const filenameKey = (name) => name.normalize('NFC').toLowerCase();

function projectFilename(value, copy = '') {
  const ending = /(?:\.pfproject[.\s]*)+$|[.\s]+$/iu;
  const enteredStem = (value ?? '')
    .replace(/[<>:"/\\|?*\p{Cc}\u202A-\u202E\u2066-\u2069]/gu, '-')
    .replace(ending, '')
    .replace(/^[.\s]+/u, '');
  // Windows treats device names as reserved even when they have an extension.
  const reserved = /^(?:con|prn|aux|nul|(?:com|lpt)[1-9¹²³])(?:\s*\.|$)/iu;
  let stem = enteredStem || 'project';
  if (reserved.test(stem)) stem = '_' + stem;
  const encoder = new TextEncoder();
  // Leave room for a numbered browser swap file (e.g. .1.crswap) as well
  // as the extension, without cutting a UTF-8 sequence or a copy suffix.
  const budget = 255 - 16 - PROJECT_EXTENSION.length - copy.length;
  if (encoder.encode(stem).length > budget) {
    const number = (stem.match(/(?:-[0-9]+)+$/u)?.[0] ?? '').slice(-budget);
    const prefix = new Uint8Array(budget - number.length);
    const { written } = encoder.encodeInto(stem, prefix);
    stem = (new TextDecoder().decode(prefix.subarray(0, written)) + number).replace(ending, '');
  }
  return `${stem || 'project'}${copy}${PROJECT_EXTENSION}`;
}

async function pickProjectFile(picker, suggestedName) {
  try {
    return await picker({
      suggestedName,
      types: [{ accept: { [PROJECT_MIME]: [PROJECT_EXTENSION] } }],
      excludeAcceptAllOption: true,
    });
  } catch (error) {
    // An unavailable API may still be exposed in a restricted context.
    // Never turn a dismissed panel or failed write into a second save.
    if (['SecurityError', 'NotSupportedError', 'TypeError'].includes(error?.name)) return null;
    throw error;
  }
}

async function writeProjectFile(handle, blob) {
  const stream = await handle.createWritable();
  try {
    await stream.write(blob);
    await stream.close();
  } catch (error) {
    try { await stream.abort(); } catch { /* stream already closed or errored */ }
    throw error;
  }
}

// Only this controller can authorize the final checked candidate for host preparation.
// A standalone attachment stage, even one using the real decoder, cannot establish this handoff.
const checkedOpenCandidates = new WeakMap();
const checkedImageCandidates = new WeakMap();

function requireCheckedRevision(parts, checked) {
  if (parts.version !== checked.projectVersion || parts.settingsRevision !== checked.settingsRevision) {
    throw new ProjectError('slot-version', { slot: 'settings', found: checked.settingsRevision });
  }
}

export function hasStageCustody(candidate, operation, signal) {
  const binding = checkedOpenCandidates.get(candidate);
  if (!binding || binding.operation !== operation || binding.signal !== signal || signal.aborted) return false;
  try {
    binding.requireCurrent();
    return isTrustedStage(candidate.staged, candidate.parts.attachments, operation, signal) &&
      checkedOpenCandidates.get(candidate) === binding && !signal.aborted;
  } catch {
    return false;
  }
}

/** Only the exact material snapshot admitted with a final checked Open may
 * issue image copies. Standalone checks and revoked candidates have no authority. */
export function hasImageMaterialCustody(material, operation, signal) {
  const candidate = checkedImageCandidates.get(material);
  return !!candidate && candidate.checked.verifiedMaterials === material &&
    hasStageCustody(candidate, operation, signal) && checkedImageCandidates.get(material) === candidate &&
    candidate.checked.verifiedMaterials === material;
}

/** The js/i18n.js keys this module uses (P02 adds them in all five languages). */
export const MESSAGE_KEYS = Object.freeze([
  'projectSaveBtn',
  'projectOpenBtn',
  'projectCancelBtn',
  'projectCheckingArtwork',
  'projectBusySaving',
  'projectBusyOpening',
  'projectBusyOther',
  'projectSaveStarted',
  'projectSaveChoose',
  'projectSaved',
  'projectWriteFailed',
  'projectSaveCancelled',
  'projectOpenCancelled',
  'projectPending',
  'projectDraftInvalid',
  'projectChanged',
  'projectUnsupportedTitle',
  'projectUnsupportedIntro',
  'projectSaveArtworkUnavailable',
  'projectRepairBtn',
  'projectOpenTitle',
  'projectOpenFile',
  'projectOpenCounts',
  'projectOpenWarning',
  'projectReplaceBtn',
  'projectSaveFirstBtn',
  'projectOpened',
  'projectOpenedUpdatedLists',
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

/**
 * The checked (possibly migrated) candidate must fit the same limits as a Save of its normalized version.
 * Use the writer's canonical JSON encoding and STORE size formula. No extra decode, CRC pass,
 * image copying or Blob allocation: original bytes have already been staged and verified.
 */
function checkProjectedArchive(parts, staged, trustedStage, maskMembers) {
  const manifest = buildManifest(parts);
  const json = new TextEncoder().encode(JSON.stringify(manifest));
  checkLimit('manifestBytes', json.length, { member: 'manifest.json' });
  checkLimit('imageMembers', parts.attachments.length + maskMembers.size);
  const members = [{ name: 'manifest.json', size: json.length }];
  for (const row of parts.attachments) {
    // The trusted binding already checked the complete final table against retained originals.
    // Avoid copying an image merely to count its bytes. Keep the check for injected decoders.
    if (!trustedStage) {
      const original = staged.get(row.id);
      if (!original || original.bytes.length !== row.byteLength) {
        throw new ProjectError('attachment', { reason: 'missing-bytes', attachmentId: row.id });
      }
    }
    const name = `images/${row.id.slice('sha256:'.length)}`;
    checkLimit('sourceBytes', row.byteLength, { member: name });
    members.push({ name, size: row.byteLength });
  }
  for (const [id, size] of maskMembers) {
    members.push({ name: `images/${id.slice('sha256:'.length)}`, size });
  }
  checkLimit('fileBytes', archiveSize(members));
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

async function loadDeclaration(readFile, identify = false) {
  let bytes;
  try {
    bytes = await readFile(DECLARATION_PATH);
  } catch {
    // No declaration installed: any requirement is then reported as not installed.
    return { declaration: null, declarationSha256: null };
  }
  // A broken installed declaration is an installation problem, never the project's manifest
  let tree;
  try {
    if (identify) bytes = copyInstalledBytes(bytes);
    tree = parseStrictJson(bytes, { maxDepth: LIMITS.jsonDepth });
  } catch (error) {
    throw new ProjectError('requires', { reason: 'declaration', why: (error && error.code) || 'json' });
  }
  const declaration = readDeclaration(tree);
  // Optional authority is bound to the same private raw bytes that were parsed.
  const declarationSha256 = identify ? await sha256Hex(bytes) : null;
  return { declaration, declarationSha256 };
}

const SUPERSEDED = Symbol('superseded');
const CHECKED_DOWNLOAD_UNCONFIRMED = Symbol('checked download activation unconfirmed');

/**
 * The controller. `ui` defaults to the dialog and status UI below; it is replaceable so the
 * transaction can be driven without a page. The fixed App host enables allowConvertedOpen
 * once it can prepare, publish and retain checked v4 artwork.
 */
export function createProjectController(host, {
  ui = null, checkedLiveSave = null, allowConvertedOpen = false,
} = {}) {
  const view = ui || createDialogUI(host);
  const convertedOpenEnabled = allowConvertedOpen === true;
  // Only fixed App startup wiring can provide this private facet. The current host leaves it unset.
  const { bind, assertCurrent, submit, notifyStarted } = checkedLiveSave ?? {};
  const checkedSaveAdapter = [bind, assertCurrent, submit, notifyStarted].every((method) => typeof method === 'function')
    ? Object.freeze({ bind, assertCurrent, submit, notifyStarted })
    : null;
  let seq = 0;
  let current = null; // { id, kind, abort, parent }
  let clearArtworkPending = null;
  // A download exposes neither the target directory nor the resulting name.
  // Avoid known collisions in this tab without persisting a file history.
  const usedFilenames = new Set();
  function downloadName(value) {
    let name = projectFilename(value);
    for (let n = 2; usedFilenames.has(filenameKey(name)); n++) {
      name = projectFilename(value, '-' + n);
    }
    return name;
  }

  const env = () => host.env || {};
  const readFile = () => env().readFile || readInstalledFile;

  function diagnostic(name, error) {
    try {
      console.warn('Project operation: ' + name + ' failed', error);
    } catch {
      // Even a failed diagnostic cannot change an operation's outcome.
    }
  }

  function effect(name, run) {
    try {
      run();
      return true;
    } catch (error) {
      diagnostic(name, error);
      return false;
    }
  }

  /** Translate before the visible effect, then recheck the operation after any callback. */
  function showStatus(allowed, key, params, options, saveArtwork = false) {
    effect('status', () => {
      if (!allowed()) return;
      const message = host.t(key, params);
      const temporary = saveArtwork && host.artworkPending && view.temporaryStatus &&
        params.operation === host.t('cardArtworkLabel');
      if (!allowed()) return;
      if (temporary) {
        clearArtworkPending = view.temporaryStatus(message, options);
        refreshArtworkPending();
      } else {
        view.status(message, options);
      }
    });
  }

  function refreshArtworkPending() {
    if (!clearArtworkPending || host.artworkPending()) return;
    const clear = clearArtworkPending;
    clearArtworkPending = null;
    effect('status', clear);
  }

  function showPending(allowed, kind, parent, operation) {
    showStatus(allowed, 'projectPending', { operation }, { error: true }, kind === 'save' && !parent);
  }

  /**
   * Only a newer Open may take over another Open that is still staging. Pending and busy
   * refusals precede claiming an operation and committing quantity drafts.
   */
  function begin(kind, parent = null) {
    const previous = current;
    const previousSeq = seq;
    const eligible = () => current === previous && seq === previousSeq && (!parent || isCurrent(parent));
    if (!eligible()) return null;
    if (!parent && previous && !(kind === 'open' && previous.kind === 'open' && previous.staging)) {
      if (kind !== 'save' || previous.kind !== 'save') {
        showStatus(eligible, 'projectBusyOther', undefined, { error: true });
      }
      return null;
    }
    try {
      const preparation = kind === 'save' && !parent ? host.savePreparation?.() : null;
      const pend = parent || preparation
        ? host.pending({ includeQuantityDrafts: true, settlingArtwork: preparation?.attempt })
        : host.pending();
      if (!eligible()) return null;
      if (pend.length > 0) {
        showPending(eligible, kind, parent, pend[0]);
        return null;
      }
      const op = { id: ++seq, kind, abort: new AbortController(), parent, preparation, staging: kind === 'open' && !parent };
      if (!parent) {
        // Claim first: abort listeners may synchronously start another Open.
        current = op;
        if (previous) effect('supersede', () => previous.abort.abort());
      }
      return op;
    } catch (error) {
      diagnostic('preflight', error);
      showStatus(eligible, kind === 'open' ? 'projectOpenErrorTitle' : 'projectSaveErrorTitle', undefined, { error: true });
      return null;
    }
  }

  const isCurrent = (op) => !op.finished && !op.abort.signal.aborted && (op.parent ? isCurrent(op.parent) : current === op);
  // Ownership survives the user's own Cancel until cleanup, but never a newer Open or finished child.
  const owned = (op) => !op.finished && (op.parent ? isCurrent(op.parent) : current === op);
  function gate(op) {
    if (isCurrent(op)) return;
    if (op.userCancelled && owned(op)) throw new ProjectError('cancelled');
    throw SUPERSEDED;
  }
  function cancelOperation(op) {
    if (!owned(op) || op.committing) return;
    op.userCancelled = true;
    effect('cancel', () => op.abort.abort());
  }
  function cancelled(op, error) {
    return op.abort.signal.aborted || (error instanceof ProjectError && error.code === 'cancelled') || error?.name === 'AbortError';
  }
  function operationStatus(op, key, params, options) {
    showStatus(() => owned(op), key, params, options);
  }
  function requireReady(op, { includeQuantityDrafts = true } = {}) {
    gate(op);
    const pend = includeQuantityDrafts ? host.pending({ includeQuantityDrafts: true }) : host.pending();
    gate(op);
    if (pend.length > 0) throw new ProjectError('pending', { operation: pend[0] });
  }
  const sameLive = (a) => {
    const b = host.live();
    return a.instance === b.instance && a.revision === b.revision;
  };
  const hasCurrentBinding = (op, stamp) => stamp != null && owned(op) && sameLive(stamp) && owned(op);
  function liveStamp(op) {
    gate(op);
    const { instance, revision } = host.live();
    gate(op);
    return { instance, revision };
  }
  function requireSameLive(op, stamp) {
    gate(op);
    const same = sameLive(stamp);
    gate(op);
    if (!same) throw new ProjectError('changed');
  }
  // Only a top-level operation may validate/commit existing C01 drafts before its snapshot.
  // A successful ordinary draft commit may advance the revision of the same document.
  function preflightDrafts(op, before) {
    const drafts = host.commitDrafts();
    gate(op);
    const binding = liveStamp(op);
    if (binding.instance !== before.instance ||
        (drafts?.ok !== true && binding.revision !== before.revision)) {
      throw new ProjectError('changed');
    }
    if (drafts?.ok !== true && drafts?.ok !== false) {
      throw new ProjectError('binding-unavailable', { slot: 'deck', reason: 'validator-result' });
    }
    return { drafts, binding };
  }

  // The host owns native invalid-input focus, including suppression of any separate sibling
  // draft commit during this exact focus transition. A raw invoker fallback could blur a draft.
  function focusInvalidDraft(op, stamp, focus) {
    if (!focus || typeof focus.focus !== 'function') return;
    effect('quantity focus', () => {
      const canFocus = () => isCurrent(op) && hasCurrentBinding(op, stamp) && isCurrent(op);
      if (!canFocus()) return;
      const focused = focus.focus();
      if (canFocus() && focused !== true) diagnostic('quantity focus', new Error('Invalid quantity focus unavailable'));
    });
  }

  function busy(op, key) {
    gate(op);
    const message = host.t(key);
    gate(op);
    const cancelLabel = host.t('projectCancelBtn');
    gate(op);
    const clearProgress = view.busy(message, () => cancelOperation(op), cancelLabel, op.kind);
    gate(op);
    return clearProgress;
  }
  async function ask(op, build, stamp = null) {
    const check = () => stamp === null ? gate(op) : requireSameLive(op, stamp);
    check();
    const options = build();
    check();
    const choice = await view.dialog(options);
    check();
    return choice;
  }
  function presentationFailure(op, error, cancelKey) {
    if (error === SUPERSEDED || !owned(op)) return;
    if (cancelled(op, error)) operationStatus(op, cancelKey);
    else if (error instanceof ProjectError && error.code === 'changed') {
      operationStatus(op, 'projectChanged', undefined, { error: true });
    } else diagnostic('refusal presentation', error);
  }

  // Keep ownership through progress and focus; a reentrant newer Open wins and owns its own UI.
  function end(op, focus = null) {
    try {
      // Finalizing is no longer staging. Keep the operation claimed through cleanup.
      if (owned(op)) op.staging = false;
      if (owned(op)) effect('progress', () => view.idle());
      if (owned(op) && focus) effect('focus', focus);
    } finally {
      op.finished = true;
      if (!op.parent && current === op) current = null;
    }
  }

  /** Finish an already committed Open. Ancillary UI failures cannot change its outcome. */
  function finishOpened(op, file, listsUpdated) {
    let committed = null;
    const currentBinding = () => hasCurrentBinding(op, committed);
    try {
      effect('project name', () => {
        if (!owned(op)) return;
        if (file.name) usedFilenames.add(filenameKey(file.name));
        host.setProjectName?.(openedProjectName(file.name));
      });
      effect('binding', () => {
        if (!owned(op)) return;
        const { instance, revision } = host.live();
        committed = { instance, revision };
      });
      effect('status', () => {
        if (!currentBinding()) return;
        const key = listsUpdated ? 'projectOpenedUpdatedLists' : 'projectOpened';
        const message = host.t(key, { name: file.name || PROJECT_FILENAME });
        if (currentBinding()) view.status(message);
      });
    } finally {
      end(op, () => {
        if (!currentBinding()) return;
        const heading = host.restoredHeading && host.restoredHeading();
        if (currentBinding()) view.focus(heading);
      });
    }
    effect('after-open', () => {
      if (!committed || current !== null || typeof host.afterOpen !== 'function') return;
      const live = host.live();
      if (live.instance === committed.instance && Object.is(live.revision, committed.revision)) host.afterOpen();
    });
  }

  /** Turns a refusal into localized lines and an affected-item list. */
  function explain(error, labelOwner = null, { forSave = false } = {}) {
    const t = host.t;
    const items = [];
    const list =
      error && error.code === 'unsupported'
        ? error.details.issues.map((i) => ({ code: i.code, details: i }))
        : [{ code: (error && error.code) || 'invalid', details: (error && error.details) || {} }];
    for (const issue of list) {
      const d = issue.details;
      const where = d.tileId || d.editGroupId || d.copyId || d.role ? d : null;
      // Incoming Open records and unbound errors can name opaque IDs without consulting live items.
      const owner = where
        ? labelOwner?.(d) || (d.role === 'project-budget'
          ? d.member || t('projectSaveBtn') : d.tileId || d.editGroupId || d.copyId || d.role)
        : null;
      const missingArtwork = forSave && issue.code === 'slot' && d.slot === 'images' &&
        d.reason === 'converted-base-custody' && typeof d.tileId === 'string' && d.tileId !== '' &&
        /^data\.byTile\[\d+\]\.base$/.test(d.path ?? '');
      if (missingArtwork) diagnostic('Save artwork validation', d);
      items.push({
        owner,
        where,
        text: missingArtwork ? t('projectSaveArtworkUnavailable') : t('projectReason', {
          reason: reasonOf({ code: issue.code }),
          slot: d.slot || '',
          path: d.path || d.field || d.member || '',
          detail: issue.code === 'limit' ? d.limit : d.reason || d.feature || d.limit || '',
          scope: d.scope || '',
          member: d.member || '',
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

  /**
   * A writer limit can name a particular archive member or the whole project. Reuse the exact
   * attachment references for member owners; aggregate and manifest limits have a project role.
   */
  function budgetIssues(code, details, refs) {
    if (code === 'json-depth') {
      // Both writer recursion and the reader's stack stop at the first rejected container.
      // Report that boundary depth, not an unmeasured maximum depth of the entire document.
      details = {
        ...details, limit: 'jsonDepth', scope: 'member', member: 'manifest.json',
        ...(Number.isSafeInteger(details.max) && details.max >= 0 && details.max < Number.MAX_SAFE_INTEGER ? { actual: details.max + 1 } : {}),
      };
    }
    const hasOwner = details.tileId || details.editGroupId || details.copyId || details.role;
    if (hasOwner) return [{ ...details, code: 'limit' }];
    const member = details.member;
    const attachmentId = details.attachmentId ||
      (typeof member === 'string' && member.length === 'images/'.length + 64 && /^images\/[a-f0-9]{64}$/.test(member)
        ? 'sha256:' + member.slice('images/'.length) : null);
    const affected = attachmentId === null ? [] : refs.filter((r) => r.attachmentId === attachmentId);
    if (affected.length > 0) {
      return affected.map((r) => ({
        ...details, ...r.owner, code: 'limit', slot: r.slot, path: r.path, attachmentId,
      }));
    }
    return [{ ...details, code: 'limit', role: 'project-budget' }];
  }

  function saveRefusal(error, refs) {
    if (!(error instanceof ProjectError)) return error;
    if (error.code === 'limit' || error.code === 'json-depth') {
      return new ProjectError('unsupported', { issues: budgetIssues(error.code, error.details, refs) });
    }
    if (error.code !== 'unsupported') return error;
    const issues = error.details.issues.flatMap((issue) =>
      issue.code === 'limit' || issue.code === 'json-depth' ? budgetIssues(issue.code, issue, refs) : [issue]);
    return new ProjectError('unsupported', { issues });
  }

  // ---------------------------------------------------------------------------------------------
  // Save

  function checkedSaveUnavailable() {
    return new ProjectError('binding-unavailable', { slot: 'images', reason: 'checked-live-save-handoff' });
  }

  function requireCheckedSaveCurrent(op, binding) {
    const { capture } = binding;
    requireReady(op);
    requireSameLive(op, capture);
    if (capture.parent && (op.parent?.abort.signal !== capture.parent.signal ||
        op.parent.base !== capture.parent.base || op.parent.base.instance !== capture.instance ||
        op.parent.base.revision !== capture.revision)) {
      throw new ProjectError('changed');
    }
    // App reasserts the exact accepted binding with its sticky cohort validity. No Boolean can authorize it.
    if (checkedSaveAdapter.assertCurrent(binding) !== binding) throw new ProjectError('changed');
    gate(op);
  }

  function submitCheckedSave(op, binding, blob, requestSave) {
    const submission = Object.freeze({ binding, blob, name: binding.capture.name });
    let open = true;
    let claimed = false;
    let activation = 'unattempted';
    let refusal = null;
    try {
      checkedSaveAdapter.submit(submission, (presented, start) => {
        if (!open || claimed) return false;
        claimed = true;
        try {
          if (presented !== submission || typeof start !== 'function') throw checkedSaveUnavailable();
          requireCheckedSaveCurrent(op, binding);
          // App invokes this callback after setup. Its starter must go straight to the owned
          // activation and echo the exact submission only for definite synchronous initiation.
          activation = 'unconfirmed';
          const outcome = start(requestSave);
          if (outcome === submission) activation = 'started';
          else if (outcome === false) activation = 'refused';
          return activation === 'started';
        } catch (error) {
          refusal = { error };
          return false;
        }
      });
    } catch (error) {
      refusal ??= { error };
    } finally {
      open = false;
    }
    if (activation === 'started') {
      if (refusal) diagnostic('checked Save cleanup', refusal.error);
      return submission;
    }
    if (activation === 'unconfirmed') throw CHECKED_DOWNLOAD_UNCONFIRMED;
    if (refusal) throw refusal.error;
    throw checkedSaveUnavailable();
  }

  /**
   * Saves the committed document. With `parent` (Save first, from the Replace confirmation) it is a
   * child action pinned to that parent's live revision and never approves the replacement.
   * Resolves with true when a file was saved or a download was started.
   */
  async function save({ invoker = null, parent = null } = {}) {
    const op = begin('save', parent);
    if (!op) return false;
    let repairTarget = null;
    let repairBinding = null;
    let focusBinding = null;
    let draftInvalid = false;
    let draftFocus = null;
    let delivered = false;
    let savedFile = null;
    let checkedSaveBinding = null;
    let checkedCaptureRefusal = null;
    let checkedSubmission = null;
    let downloadUnconfirmed = false;
    let clearSaveProgress = null;
    let snap = null;
    let refs = [];
    const parentBase = parent?.base ?? null;
    let filename = PROJECT_FILENAME;
    try {
      const enteredName = host.projectName?.();
      filename = projectFilename(enteredName);
      if (op.preparation) {
        clearSaveProgress = busy(op, 'projectCheckingArtwork');
        await op.preparation.settle(op.abort.signal);
      }
      requireReady(op, { includeQuantityDrafts: parent !== null || Boolean(op.preparation) });
      focusBinding = liveStamp(op);
      if (parent) {
        // Save first uses the parent's already validated original base. A late draft must
        // refuse this child, not be committed behind the Replace confirmation.
        requireSameLive(op, parent.base);
      } else {
        const { drafts, binding } = preflightDrafts(op, focusBinding);
        focusBinding = binding;
        if (!drafts.ok) {
          draftInvalid = true;
          draftFocus = drafts.focus;
          showStatus(() => hasCurrentBinding(op, focusBinding), 'projectDraftInvalid', undefined, { error: true });
          return false;
        }
      }
      requireReady(op);
      requireSameLive(op, focusBinding);
      clearSaveProgress = busy(op, 'projectBusySaving');
      requireReady(op);
      // Capture failures (including producer refusal before a snapshot returns) can still name
      // repair owners. Pin the current binding before calling the synchronous capture.
      requireSameLive(op, focusBinding);
      repairBinding = focusBinding;
      snap = host.capture();
      gate(op);
      requireReady(op);
      requireSameLive(op, repairBinding);
      if (snap.instance !== repairBinding.instance || snap.revision !== repairBinding.revision) {
        throw new ProjectError('changed');
      }
      if (parent && (snap.instance !== parent.base.instance || snap.revision !== parent.base.revision)) {
        throw new ProjectError('changed');
      }
      if (checkedSaveAdapter) {
        const capture = Object.freeze({
          operation: Object.freeze({}),
          signal: op.abort.signal,
          snapshot: snap,
          instance: snap.instance,
          revision: snap.revision,
          name: filename,
          rows: snap.convertedCatalogSources?.rows,
          parent: parent ? Object.freeze({ signal: parent.abort.signal, base: parentBase }) : null,
        });
        try {
          const binding = checkedSaveAdapter.bind(capture);
          if (binding !== null) {
            if (binding?.capture !== capture || !binding.cohort || typeof binding.cohort !== 'object' ||
                !Object.isFrozen(binding)) throw checkedSaveUnavailable();
            requireCheckedSaveCurrent(op, binding);
            checkedSaveBinding = binding;
          }
          gate(op);
        } catch (error) {
          gate(op);
          if (cancelled(op, error)) throw error;
          // Keep existing ordered image/setting diagnoses ahead of a private binding refusal.
          checkedCaptureRefusal = { error };
        }
      }
      const records = {
        ...snap.records,
        deck: deckRecordOf(snap.deck, { generatorOf: snap.generatorOf, sourceIdOf: snap.sourceIdOf }),
      };
      // Compress only the immutable root captured above. Results arriving while
      // this Save is in flight belong to the next one.
      const cutout = snap.cutout ? await encodeCutoutCapture(snap.cutout, {
        signal: op.abort.signal, existingOriginals: snap.originals,
      }) : null;
      gate(op);
      // Originals in order of first reference, each described (and decoded) once
      refs = attachmentRefs(records, cutout?.studio);
      const uses = new Map();
      for (const ref of refs) {
        if (!uses.has(ref.attachmentId)) uses.set(ref.attachmentId, []);
        uses.get(ref.attachmentId).push(ref);
      }
      const rows = [];
      const images = [];
      const failed = [];
      for (const [id, affected] of uses) {
        gate(op);
        // A Studio copy cannot stand in for a missing checked card original.
        const bytes = snap.originals.get(id) ??
          (affected.every((ref) => ref.slot === 'studio') ? cutout.originals.get(id) : undefined);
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
          for (const r of affected) failed.push({ code: error.code, details: { ...error.details, ...r.owner, slot: r.slot, path: r.path, attachmentId: id } });
        }
      }
      gate(op);
      const { declaration } = await loadDeclaration(readFile());
      gate(op);
      let checked = null;
      let parts;
      try {
        const captured = captureProjectRecordsForSave(records, rows, snap);
        parts = { ...captured, attachments: rows, requires: [] };
        if (cutout) parts.studio = cutout.studio;
        checked = await checkDocument(parts,
          { ...env(), mode: 'save', declaration, readFile: readFile(), signal: op.abort.signal });
        requireCheckedRevision(parts, checked);
      } catch (error) {
        if (!(error instanceof ProjectError) || error.code === 'cancelled') throw error;
        const more = error.code === 'unsupported' ? error.details.issues.map((i) => ({ code: i.code, details: i })) : [{ code: error.code, details: error.details }];
        // Capture and document checks can both report a missing descriptor.
        // Reconcile only that exact reference with its primary describe failure.
        const primaryByPath = new Map(failed.map((issue) => [issue.details.path, issue]));
        const referencesByPath = new Map(refs.map((ref) => [ref.path, ref]));
        for (const issue of more) {
          const { code, details } = issue;
          const primary = primaryByPath.get(details.path);
          const reference = referencesByPath.get(details.path);
          const sameReference = code === 'attachment-missing' && details.owner != null &&
            !Object.hasOwn(details, 'reason') && primary && reference &&
            primary.details.slot === details.slot && primary.details.attachmentId === details.attachmentId &&
            ['tileId', 'editGroupId', 'copyId', 'role'].every((key) => reference.owner[key] === details.owner[key]);
          if (!sameReference) {
            failed.push(issue);
          } else if (details.copyIds) {
            primary.details = { ...primary.details, editGroupId: details.editGroupId, copyIds: details.copyIds };
          }
        }
      }
      requireReady(op);
      requireSameLive(op, snap);
      if (failed.length > 0) {
        throw new ProjectError('unsupported', { issues: failed.map((f) => ({ code: f.code, ...f.details })) });
      }

      if (checkedCaptureRefusal) throw checkedCaptureRefusal.error;
      const marked = parts.records.images.byTile.some(({ base }) => base?.provenance === CONVERTED_CATALOG_PROVENANCE);
      if (marked !== (checkedSaveBinding !== null)) throw checkedSaveUnavailable();
      if (checkedSaveBinding) requireCheckedSaveCurrent(op, checkedSaveBinding);
      const manifest = buildManifest({ ...parts, requires: checked.requires });
      if (cutout) {
        for (const [id, bytes] of cutout.masks) images.push({ hex: id.slice('sha256:'.length), bytes });
      }
      const blob = new Blob(archiveParts({ manifest, images }), { type: PROJECT_MIME });
      // Same container rules as Open on the very bytes that will be downloaded
      const reread = await openArchive(blob);
      requireCheckedRevision(validateManifest(reread.manifest, { forSave: true }), checked);
      if (reread.names.length !== images.length + 1) throw new ProjectError('zip-structure', { reason: 'written' });
      requireReady(op);
      requireSameLive(op, snap);
      const requireCurrent = () => {
        if (checkedSaveBinding) requireCheckedSaveCurrent(op, checkedSaveBinding);
        else {
          requireReady(op);
          requireSameLive(op, snap);
        }
      };
      const picker = host.pickSaveFile;
      if (picker) {
        // A confirmed Replace can truncate the file as soon as the picker
        // resolves. Verify the whole archive BEFORE offering that choice.
        view.idle();
        if (host.hasSaveActivation?.() === false) {
          const choice = await ask(op, () => ({
            title: host.t('projectSaveBtn'),
            lines: [filename],
            items: [],
            buttons: [
              { value: 'cancel', label: host.t('projectCancelBtn'), focus: true },
              { value: 'choose', label: host.t('projectSaveChoose'), primary: true },
            ],
          }), snap);
          if (choice !== 'choose') throw new ProjectError('cancelled');
        }
      }

      const download = () => {
        filename = downloadName(enteredName);
        requireCurrent();
        const requested = host.download(blob, filename, requireCurrent);
        usedFilenames.add(filenameKey(filename));
        return requested;
      };
      let selection = null;
      const requestSave = () => {
        if (!picker) return download();
        // The native dialog owns Cancel from here. After Replace, finish
        // writing this checked snapshot even if the live deck changes.
        op.committing = true;
        selection = pickProjectFile(picker, filename);
        return true;
      };
      requireCurrent();
      if (checkedSaveBinding) {
        checkedSubmission = submitCheckedSave(op, checkedSaveBinding, blob, requestSave);
      } else if (requestSave() === false) {
        downloadUnconfirmed = true;
        return false;
      }
      if (selection) {
        const handle = await selection;
        if (handle) {
          if (parent) parent.nativeSaveAttempted = true;
          try {
            await writeProjectFile(handle, blob);
          } catch (error) {
            diagnostic('file write', error);
            operationStatus(op, 'projectWriteFailed', { name: handle.name }, { error: true });
            if (parent) {
              // The next Replace dialog would cover the status. If the
              // warning itself cannot be shown, abandon this Open instead.
              parent.writeWarningPending = true;
              try {
                await ask(op, () => ({
                  title: host.t('projectSaveErrorTitle'),
                  lines: [host.t('projectWriteFailed', { name: handle.name })],
                  items: [],
                  buttons: [{ value: 'close', label: host.t('projectCloseBtn'), focus: true }],
                }));
                parent.writeWarningPending = false;
              } catch (warningError) {
                diagnostic('file write warning', warningError);
              }
            }
            return false;
          }
          savedFile = handle;
          usedFilenames.add(filenameKey(handle.name));
          effect('saved project name', () => {
            if (host.live().instance === snap.instance && owned(op) && host.projectName?.() === enteredName) {
              host.setProjectName?.(openedProjectName(handle.name));
            }
          });
        } else if (download() === false) {
          downloadUnconfirmed = true;
          return false;
        }
      }
      delivered = true;
      return true;
    } catch (error) {
      if (error === CHECKED_DOWNLOAD_UNCONFIRMED) {
        // The starter may have acted. Avoid reporting cancellation, a definite failure or success.
        downloadUnconfirmed = true;
        diagnostic('checked Save activation', error);
        return false;
      }
      if (error === SUPERSEDED || !owned(op)) return false;
      if (cancelled(op, error)) {
        operationStatus(op, 'projectSaveCancelled');
        return false;
      }
      if (error instanceof ProjectError && error.code === 'changed') {
        operationStatus(op, 'projectChanged', undefined, { error: true });
        return false;
      }
      if (error instanceof ProjectError && error.code === 'pending') {
        showPending(() => owned(op), 'save', parent, error.details.operation);
        return false;
      }
      try {
        const presentationBinding = repairBinding ?? focusBinding;
        const labelOwner = repairBinding === null ? null : (owner) => {
          requireSameLive(op, repairBinding);
          const label = host.labelOf(owner);
          requireSameLive(op, repairBinding);
          return label;
        };
        const refused = saveRefusal(error, refs);
        if (refused instanceof ProjectError && refused.code === 'unsupported') {
          // Repair or Cancel only: no output. The child returns to its parent's Replace dialog.
          let items;
          const choice = await ask(op, () => {
            items = explain(refused, labelOwner, { forSave: true });
            return {
              title: host.t('projectUnsupportedTitle'),
              lines: [host.t('projectUnsupportedIntro')],
              items,
              buttons: [
                { value: 'cancel', label: host.t('projectCancelBtn'), focus: true },
                { value: 'repair', label: host.t('projectRepairBtn') },
              ],
            };
          }, presentationBinding);
          const first = items.find((item) => item.where);
          if (choice === 'repair' && first && !parent) repairTarget = first.where;
          if (!parent) showStatus(() => presentationBinding === null
            ? owned(op) : hasCurrentBinding(op, presentationBinding), 'projectUnsupportedTitle', undefined, { error: true });
          return false;
        }
        await ask(op, () => ({
          title: host.t('projectSaveErrorTitle'),
          lines: [host.t('projectKeepIntro')],
          items: explain(refused instanceof ProjectError ? refused : new ProjectError('invalid', { reason: 'internal' }), labelOwner),
          buttons: [{ value: 'close', label: host.t('projectCloseBtn'), focus: true }],
        }), presentationBinding);
        if (!parent) showStatus(() => presentationBinding === null
          ? owned(op) : hasCurrentBinding(op, presentationBinding), 'projectSaveErrorTitle', undefined, { error: true });
      } catch (presentationError) {
        presentationFailure(op, presentationError, 'projectSaveCancelled');
      }
      return false;
    } finally {
      // A completed write or returned download handoff is irrevocable. Status/focus exceptions
      // cannot change it into a project refusal or implicitly approve a parent's Replace.
      if (delivered && checkedSubmission) {
        const noticeIsCurrent = () => {
          try {
            requireCheckedSaveCurrent(op, checkedSubmission.binding);
            return true;
          } catch {
            return false;
          }
        };
        effect('checked Save started notice', () => {
          if (noticeIsCurrent()) checkedSaveAdapter.notifyStarted(checkedSubmission);
        });
        if (!savedFile) showStatus(noticeIsCurrent, 'projectSaveStarted', { name: filename });
      } else if (delivered && !savedFile) {
        showStatus(() => hasCurrentBinding(op, snap), 'projectSaveStarted', { name: filename });
      }
      if (savedFile) operationStatus(op, 'projectSaved', { name: savedFile.name });
      // The view clears only this busy message if a later status has not replaced it.
      if ((downloadUnconfirmed || checkedSubmission) && owned(op) && typeof clearSaveProgress === 'function') {
        effect('Save progress text', clearSaveProgress);
      }
      end(op, parent ? null : () => {
        const canFocus = () => hasCurrentBinding(op, focusBinding);
        if (draftInvalid) {
          focusInvalidDraft(op, focusBinding, draftFocus);
          return;
        }
        if (repairTarget && repairBinding) {
          const canRepair = () => isCurrent(op) && hasCurrentBinding(op, repairBinding) && isCurrent(op);
          let revealed = false;
          effect('repair', () => {
            if (!canRepair() || typeof host.reveal !== 'function') return;
            host.reveal(repairTarget);
            revealed = true;
          });
          if (revealed) return;
          // The whole-project budget has no individual offending tile. When no dedicated repair
          // control exists, focus the project overview without modifying or deleting anything.
          if (repairTarget.role === 'project-budget') {
            let focused = false;
            effect('budget focus', () => {
              if (!canRepair()) return;
              const heading = host.restoredHeading && host.restoredHeading();
              if (!heading || !canRepair()) return;
              view.focus(heading);
              focused = true;
            });
            if (focused) return;
          }
        }
        if (canFocus()) view.returnFocus(invoker);
      });
    }
  }

  // ---------------------------------------------------------------------------------------------
  // Open

  async function open(file, { invoker = null } = {}) {
    const op = begin('open');
    if (!op) return false;
    const operation = Object.freeze({});
    const signal = op.abort.signal;
    let staged = null;
    let candidate = null;
    let imageMaterial = null;
    let prepared = null;
    let opened = false;
    let focusBinding = null;
    let draftInvalid = false;
    let draftFocus = null;
    try {
      requireReady(op, { includeQuantityDrafts: false });
      focusBinding = liveStamp(op);
      const { drafts, binding } = preflightDrafts(op, focusBinding);
      focusBinding = binding;
      if (!drafts.ok) {
        draftInvalid = true;
        draftFocus = drafts.focus;
        showStatus(() => hasCurrentBinding(op, focusBinding), 'projectDraftInvalid', undefined, { error: true });
        return false;
      }
      requireReady(op);
      requireSameLive(op, focusBinding);
      op.base = focusBinding;
      const requireOpenCurrent = () => {
        requireReady(op);
        requireSameLive(op, binding);
      };
      busy(op, 'projectBusyOpening');
      requireOpenCurrent();
      const archive = await openArchive(file);
      gate(op);
      const input = validateManifest(archive.manifest, { allowConvertedOpen: convertedOpenEnabled });
      const converted = input.version === CONVERTED_PROJECT_VERSION;
      if (converted && !convertedOpenEnabled) {
        throw new ProjectError('version', { found: input.version });
      }
      if (converted && input.settingsRevision !== UNRESOLVED_SETTINGS_REVISION) {
        throw new ProjectError('slot-version', { slot: 'settings', found: input.settingsRevision ?? null });
      }
      const decode = env().decode;
      if (converted && decode !== undefined && decode !== defaultDecode) {
        throw new ProjectError('binding-unavailable', { slot: 'images', reason: 'stage-custody' });
      }

      const checkPreparation = converted ? requireOpenCurrent : () => gate(op);
      const readConverted = converted ? readFile() : null;
      const readCurrent = readConverted && (async (path, options) => {
        requireOpenCurrent();
        const bytes = await readConverted(path, { ...options, signal });
        requireOpenCurrent();
        return bytes;
      });
      let checkedInput;
      const maskMembers = input.studio ? cutoutMaskMembers(input.studio) : new Map();
      try {
        checkPreparation();
        staged = await stageAttachments(input.attachments, archive, { signal, operation, decode, maskMembers });
        checkPreparation();
        const identifyDeclaration = input.records.quality?.assetMode === 'lossless' ||
          input.requires.some((requirement) => isLegacyBackgroundFrameRequirement(requirement) ||
            mayNeedCheckedAppearance(requirement) || (requirement.kind === 'render' && artworkTrimSourceId(requirement.id) !== null));
        const { declaration, declarationSha256 } = input.requires.length > 0
          ? await loadDeclaration(readCurrent ?? readFile(), identifyDeclaration)
          : { declaration: null, declarationSha256: null };
        checkPreparation();
        checkedInput = await checkOpenDocument(input, {
          ...env(), declaration, declarationSha256, readFile: readCurrent ?? readFile(), operation, signal,
          allowConvertedOpen: convertedOpenEnabled,
        });
      } finally {
        // Resource reads can be reported as unavailable. Prefer a stale or
        // canceled v4 operation over a misleading resource refusal.
        if (converted) requireOpenCurrent();
      }
      gate(op);
      const { parts, checked } = checkedInput;
      if (converted) {
        if (parts !== input) {
          throw new ProjectError('binding-unavailable', { slot: 'images', reason: 'stage-custody' });
        }
        requireCheckedRevision(parts, checked);
      }
      const deck = deckFromRecord(parts.records.deck);
      const trustedStage = isTrustedStage(staged, parts.attachments, operation, signal);
      requireOpenCurrent();
      if (!trustedStage && (converted || decode === undefined || decode === defaultDecode)) {
        throw new ProjectError('binding-unavailable', { slot: 'images', reason: 'stage-custody' });
      }
      checkProjectedArchive(parts, staged, trustedStage, maskMembers);
      let cutout = null;
      if (parts.studio) {
        const masks = await readMaskMembers(maskMembers, archive, { signal });
        requireOpenCurrent();
        // Each trusted stage read issues an owned copy. Take it once, while
        // the stage is still live, even for an original hidden by a replacement.
        const originals = new Map();
        for (const { attachmentId } of parts.studio.sources) {
          originals.set(attachmentId, staged.get(attachmentId).bytes);
        }
        cutout = Object.freeze({ studio: parts.studio, masks, originals });
      }
      candidate = Object.freeze({ parts, staged, checked, deck, cutout });
      requireOpenCurrent();
      if (trustedStage) {
        checkedOpenCandidates.set(candidate, { operation, signal, requireCurrent: requireOpenCurrent });
        imageMaterial = checked.verifiedMaterials;
        checkedImageCandidates.set(imageMaterial, candidate);
      }
      prepared = await host.prepare(candidate, { operation, signal });
      requireOpenCurrent();
      if (trustedStage && !isTrustedStage(staged, parts.attachments, operation, signal)) {
        throw new ProjectError('binding-unavailable', { slot: 'images', reason: 'stage-custody' });
      }

      // Ask before replacing, Cancel focused; Save first returns here without replacing
      const counts = { main: 0, extra: 0, side: 0, tiles: new Set(parts.records.deck.copies.map((c) => c.tileId)).size };
      for (const c of parts.records.deck.copies) counts[c.section] += 1;
      // From here this Open asks to replace: no newer Open supersedes it, other actions wait
      op.staging = false;
      effect('progress', () => view.idle());
      for (;;) {
        requireReady(op);
        requireSameLive(op, op.base);
        const choice = await ask(op, () => ({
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
        }), op.base);
        if (choice !== 'replace' && choice !== 'save-first') throw new ProjectError('cancelled');
        if (choice === 'save-first') {
          requireReady(op);
          await save({ parent: op });
          if (op.writeWarningPending) return false;
          requireReady(op);
          requireSameLive(op, op.base);
          continue;
        }
        break;
      }
      // An editor or input that began while the dialog was up would be swapped from under the user.
      requireReady(op);
      requireSameLive(op, op.base);
      if (trustedStage && !isTrustedStage(staged, parts.attachments, operation, signal)) {
        throw new ProjectError('binding-unavailable', { slot: 'images', reason: 'stage-custody' });
      }
      host.install(prepared); // one synchronous swap; throws with the old root in place
      prepared = null;
      opened = true;
      return true;
    } catch (error) {
      if (candidate) checkedOpenCandidates.delete(candidate);
      if (imageMaterial) checkedImageCandidates.delete(imageMaterial);
      if (error === SUPERSEDED || !owned(op)) return false;
      if (cancelled(op, error)) {
        operationStatus(op, 'projectOpenCancelled');
        return false;
      }
      if (error instanceof ProjectError && error.code === 'changed') {
        // A native Save first may have written the previous revision.
        // Preserve its outcome instead of claiming nothing was saved.
        if (!op.nativeSaveAttempted) operationStatus(op, 'projectChanged', undefined, { error: true });
        return false;
      }
      if (error instanceof ProjectError && error.code === 'pending') {
        operationStatus(op, 'projectPending', { operation: error.details.operation }, { error: true });
        return false;
      }
      try {
        const known = error instanceof ProjectError ? error : new ProjectError('invalid', { reason: 'internal' });
        const deckHint = known.code === 'zip-structure' && (await looksLikeDeckList(file));
        // The hint reads asynchronously; only the still-current Open may present its refusal.
        gate(op);
        op.staging = false;
        effect('progress', () => view.idle());
        await ask(op, () => {
          const lines = [host.t('projectKeepIntro')];
          if (deckHint) lines.push(host.t('projectDeckFileHint'));
          return {
            title: host.t('projectOpenErrorTitle'),
            lines,
            items: explain(known),
            buttons: [{ value: 'close', label: host.t('projectCloseBtn'), focus: true }],
          };
        }, op.base ?? focusBinding);
        const presentationBinding = op.base ?? focusBinding;
        showStatus(() => presentationBinding == null ? owned(op) : hasCurrentBinding(op, presentationBinding),
          'projectOpenErrorTitle', undefined, { error: true });
      } catch (presentationError) {
        presentationFailure(op, presentationError, 'projectOpenCancelled');
      }
      return false;
    } finally {
      if (candidate) checkedOpenCandidates.delete(candidate);
      if (imageMaterial) checkedImageCandidates.delete(imageMaterial);
      if (prepared) effect('discard', () => host.discard(prepared));
      if (staged) discardStagedCustody(staged, operation, signal);
      if (opened) finishOpened(op, file, candidate.checked.rebasedSelection !== undefined);
      else end(op, () => {
        if (draftInvalid) {
          focusInvalidDraft(op, focusBinding, draftFocus);
          return;
        }
        if (hasCurrentBinding(op, op.base ?? focusBinding)) view.returnFocus(invoker);
      });
    }
  }

  /** Cancels the current operation (the busy Cancel button, Escape on the status). */
  function cancel() {
    if (current) cancelOperation(current);
  }

  /**
   * Wires Save, Open and the reusable file picker. The optional Open progress mount receives
   * the active Cancel button while staging, then null when the takeover ends.
   */
  function attach({ saveButton, openButton, fileInput, statusEl, openProgress }) {
    view.mount(statusEl, openProgress);
    saveButton.addEventListener('click', () => save({ invoker: saveButton }));
    openButton.addEventListener('click', () => fileInput.click());
    fileInput.addEventListener('change', () => {
      const file = fileInput.files && fileInput.files[0];
      fileInput.value = '';
      if (file) open(file, { invoker: openButton });
    });
  }

  return { save, open, cancel, attach, refreshArtworkPending, busy: () => current !== null };
}

// ---------------------------------------------------------------------------------------------
// Dialog and status UI (built here so the shell only mounts buttons; text is always textContent)

function createDialogUI(host) {
  let statusEl = null;
  let cancelBtn = null;
  let showOpenProgress = null;
  let floatingCancel = false;
  let dialogEl = null;
  let clearCurrentStatus = null;

  function mount(el, openProgress) {
    clearCurrentStatus = null;
    statusEl = el;
    showOpenProgress = openProgress ?? null;
  }
  function setStatus(text, { error = false } = {}) {
    if (!statusEl) return;
    statusEl.textContent = text;
    clearCurrentStatus = null;
    statusEl.classList.toggle('status-error', error);
    statusEl.classList.toggle('status-info', !error);
  }
  function temporaryStatus(text, options) {
    setStatus(text, options);
    if (!statusEl) return;
    const statusNode = statusEl.firstChild;
    const clear = () => {
      if (clearCurrentStatus === clear && statusEl.firstChild === statusNode &&
          statusEl.textContent === text) {
        setStatus('');
      }
    };
    clearCurrentStatus = clear;
    return clear;
  }
  function busy(text, onCancel, cancelLabel, kind) {
    const clearProgress = temporaryStatus(text);
    if (!statusEl) return;
    statusEl.setAttribute('aria-busy', 'true');
    const floating = kind === 'open' && showOpenProgress !== null;
    // A superseded Open's button retains its old operation callback.
    if (floating && cancelBtn) {
      cancelBtn.remove();
      cancelBtn = null;
    }
    if (!cancelBtn) {
      cancelBtn = document.createElement('button');
      cancelBtn.type = 'button';
      cancelBtn.className = floating ? 'btn btn-secondary' : 'btn-mini';
      if (!floating) statusEl.after(cancelBtn);
    }
    cancelBtn.textContent = cancelLabel;
    cancelBtn.onclick = onCancel;
    if (floating) {
      floatingCancel = true;
      showOpenProgress(cancelBtn);
    }
    return clearProgress;
  }
  function idle() {
    const button = cancelBtn;
    cancelBtn = null;
    const floating = floatingCancel;
    floatingCancel = false;
    try {
      if (statusEl) statusEl.removeAttribute('aria-busy');
    } finally {
      if (button) button.remove();
      if (floating) showOpenProgress(null);
    }
  }

  function ensureDialog() {
    if (dialogEl) return dialogEl;
    const el = document.createElement('dialog');
    el.className = 'modal project-modal';
    el.id = 'project-modal';
    el.setAttribute('aria-labelledby', 'project-modal-title');
    el.setAttribute('aria-describedby', 'project-modal-body');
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
    el.append(form);
    document.body.append(el);
    dialogEl = el;
    return el;
  }

  function retireDialog(el) {
    if (dialogEl === el) dialogEl = null;
    try { el.remove(); } catch { /* a later dialog builds its own element */ }
  }

  /** A labelled modal; resolves with the chosen button value, or 'cancel' on Escape. */
  function dialog({ title, lines, items, buttons }) {
    const el = ensureDialog();
    if (el.open) throw new Error('Project dialog already open');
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
    let replaceBtn = null;
    row.replaceChildren(
      ...buttons.map((b) => {
        const btn = document.createElement('button');
        btn.type = 'submit';
        btn.value = b.value;
        btn.className = b.primary ? 'btn btn-primary' : 'btn btn-secondary';
        btn.textContent = b.label;
        if (b.focus) focusBtn = btn;
        if (b.value === 'replace') replaceBtn = btn;
        return btn;
      }),
    );
    el.returnValue = '';
    return new Promise((resolve, reject) => {
      if (el.open) {
        reject(new Error('Project dialog already open'));
        return;
      }
      let closingReplace = false;
      const closed = () => {
        if (!closingReplace) resolve(el.returnValue || 'cancel');
      };
      el.addEventListener('close', closed, { once: true });
      try {
        el.showModal();
      } catch (error) {
        el.removeEventListener('close', closed);
        // Retire the element so a delayed close event cannot resolve a later operation.
        if (dialogEl === el) dialogEl = null;
        if (el.open) {
          try { el.close('cancel'); } catch { /* native modal cleanup */ }
        }
        retireDialog(el);
        reject(error);
        return;
      }
      replaceBtn?.addEventListener('click', (event) => {
        if (!event.isTrusted || event.defaultPrevented || closingReplace || !el.open) return;
        event.preventDefault();
        closingReplace = true;
        let closeError;
        try { el.close('replace'); } catch (error) { closeError = error; }
        if (el.open) {
          closingReplace = false;
          return;
        }
        // Some browsers defer the close event past the actual modal closure.
        // Retire this element before completing Replace so its old event
        // cannot resolve a later confirmation. Open still rechecks its owner.
        el.removeEventListener('close', closed);
        retireDialog(el);
        if (closeError || el.returnValue !== 'replace') reject(closeError ?? new Error('Project Replace did not close'));
        else resolve('replace');
      });
      try {
        focusBtn?.focus();
      } catch {
        // The opened dialog remains usable with native modal focus and Escape/close.
      }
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

  return { mount, status: setStatus, temporaryStatus, busy, idle, dialog, focus, returnFocus };
}
