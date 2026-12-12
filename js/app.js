/**
 * Main Application Controller
 * Manages global state, UI orchestration, i18n updates, live canvas previews, and PDF export.
 */

import { t, SUPPORTED_LANGS } from './i18n.js';
import { parseDeckInput } from './parser.js';
import { resolveDeckCards, fetchAllArtworks } from './api.js';
import { mapYgoProToRenderModel } from './model.js';
import { isBlankToken, createBlankTokenCardJson, mapBlankTokenToRenderModel } from './blank_token.js';
import { isCustomCard, createCustomCardJson, mapCustomCardToRenderModel } from './custom_card.js';
import { initCatalog } from './catalog.js';
import { initEdisonErrata, getEdisonErrataOverride } from './errata.js';
import { initTokenStats, needsTokenStats, refetchTokenStats } from './tokens.js';
import { preloadCoreAssets, initAdaptiveFavicon, releaseObjectUrl } from './assets.js';
import {
  prepareCard,
  measureCardText,
  textFitLayouts,
  fitApproval,
  fitApprovalLayout,
  fitApprovals,
} from './renderer.js';
import { initCardEditDialog, openCardEditDialog, refreshCardEditDialog, applyCardEdits, applyCardText, editKeyOf } from './card_edit.js';
import { initArtChooser, openArtChooser } from './art_chooser.js';
import { initDuplicateDialog, openDuplicateDialog } from './duplicate_card.js';
import { computeLayout, downloadCutFile, exportDeckToPdf } from './pdf.js';
import {
  detectPythonBackend,
  exportDeckViaPythonServer,
  measureTextViaPythonServer,
  ServerOutdatedError,
  TextFitCheckError,
} from './pdf_server.js';
import { initPrintPreview, refreshPrintPreview } from './print_preview.js';
import { initTheme } from './theme.js';
import { initSettings, nextSettingsOrder, readSettings, saveSettings } from './settings.js';

/**
 * The cards' edits by key (see editKeyOf), a Map that also counts its changes: revision(key)
 * changes each time the key's edits are saved, reset or cleared, even back to edits it had before.
 */
class CardEdits extends Map {
  #changed = new Map();
  #cleared = 0;
  #count = 0;

  set(key, edits) {
    this.#changed.set(key, ++this.#count);
    return super.set(key, edits);
  }

  delete(key) {
    this.#changed.set(key, ++this.#count);
    return super.delete(key);
  }

  clear() {
    this.#changed.clear();
    this.#cleared = ++this.#count;
    super.clear();
  }

  revision(key) {
    return Math.max(this.#changed.get(key) ?? 0, this.#cleared);
  }
}

const state = {
  lang: 'en',
  useEdisonErrata: true,
  useMagicWording: false,
  showNormal: false,
  watermark: {
    mode: 'bottom',
    text: 'PROXY - NOT FOR TOURNAMENT USE',
    effectLogo: true,
  },
  // Edition, set code and passcode of every card (see applyCardText)
  cardText: {
    editionChoice: 'none',
    editionCustom: '',
    setCodeChoice: 'original',
    setCodeCustom: '',
    passcodeChoice: 'original',
    passcodeCustom: '',
  },
  back: {
    mode: 'none',
    customImage: null,
  },
  pdf: {
    format: 'a4',
    scale: 100,
    gap: 1,
    safetyMargin: false,
    cutBorder: 0,
    cropMarks: true,
    bleed: true,
    registrationMarks: false,
  },
  // Array of { uid, cardJson, qty, artIndex, customArtUrl, model, canvas }
  deck: [],
  // Card ID -> the model fields the user edited ({ name, desc, attribute, level, linkArrows, ... },
  // only those that differ from the generated model); applies to every copy of that card
  textOverrides: new CardEdits(),
  // An import or a language refresh is running (see syncBusyControls)
  isLoading: false,
  hasPythonBackend: false,
};

let uidCounter = 1;

// An import is running, from reading a file to drawing its last tile. There is one at a time.
let importing = false;
// Each language change takes the next revision, and only the latest revision's refresh may change
// the deck. refreshingRevision is that revision while its refresh runs, else 0.
let langRevision = 0;
let refreshingRevision = 0;

const isBusy = () => importing || refreshingRevision !== 0;
// PDFs being made (Export PDF is disabled meanwhile, so normally one): while there is one, Export
// PDF and the card area say so
let pdfExports = 0;
// How a language refresh that ended while an import ran went ({ error, untranslated }, see
// lookUpTranslations): the import reports it when it ends, whichever way (see runImport)
let refreshOutcome = null;

// Blank Tokens and custom cards are made in the app: they have no online data, and only Clear
// removes them
const isMadeHere = (cardJson) => isBlankToken(cardJson) || isCustomCard(cardJson);

const dom = {};

function cacheDom() {
  dom.langSelect = document.getElementById('lang-select');
  dom.deckTextarea = document.getElementById('deck-input');
  dom.ydkDropzone = document.getElementById('ydk-dropzone');
  dom.ydkFileInput = document.getElementById('ydk-file-input');
  dom.includeSideToggle = document.getElementById('include-side-toggle');
  dom.replaceListToggle = document.getElementById('replace-list-toggle');
  dom.artPrefPicker = document.getElementById('art-pref-picker');
  dom.loadDeckBtn = document.getElementById('load-deck-btn');
  dom.clearDeckBtn = document.getElementById('clear-deck-btn');
  dom.addMonsterTokenBtn = document.getElementById('add-monster-token-btn');
  dom.addNonMonsterTokenBtn = document.getElementById('add-nonmonster-token-btn');
  dom.addCustomCardBtn = document.getElementById('add-custom-card-btn');
  dom.refetchTokenStatsBtn = document.getElementById('refetch-token-stats-btn');
  dom.edisonErrataToggle = document.getElementById('edison-errata-toggle');
  dom.magicWordingToggle = document.getElementById('magic-wording-toggle');
  dom.showNormalToggle = document.getElementById('show-normal-toggle');
  dom.openErrataModalBtn = document.getElementById('open-errata-modal-btn');
  dom.errataModal = document.getElementById('errata-modal');
  dom.errataForm = document.getElementById('errata-form');
  dom.errataCloseBtn = document.getElementById('errata-close-btn');
  dom.errataCancelBtn = document.getElementById('errata-cancel-btn');
  dom.errataCardName = document.getElementById('errata-card-name');
  dom.errataLookupStatus = document.getElementById('errata-lookup-status');
  dom.errataCardPasscode = document.getElementById('errata-card-passcode');
  dom.errataLang = document.getElementById('errata-lang');
  dom.errataCardDesc = document.getElementById('errata-card-desc');
  dom.progressContainer = document.getElementById('progress-container');
  dom.progressBar = document.getElementById('progress-bar');
  dom.statusMessage = document.getElementById('status-message');

  dom.watermarkMode = document.getElementById('watermark-mode');
  dom.watermarkText = document.getElementById('watermark-text');
  dom.watermarkEffectLogo = document.getElementById('watermark-effect-logo');
  dom.editionChoice = document.getElementById('edition-choice');
  dom.editionCustom = document.getElementById('edition-custom');
  dom.setCodeChoice = document.getElementById('set-code-choice');
  dom.setCodeCustom = document.getElementById('set-code-custom');
  dom.passcodeChoice = document.getElementById('passcode-choice');
  dom.passcodeCustom = document.getElementById('passcode-custom');

  dom.backModePicker = document.getElementById('back-mode-picker');
  dom.backUploadGroup = document.getElementById('back-upload-group');
  dom.backFileInput = document.getElementById('back-file-input');

  dom.pdfFormat = document.getElementById('pdf-format');
  dom.pdfScale = document.getElementById('pdf-scale');
  dom.pdfScaleValue = document.getElementById('pdf-scale-value');
  dom.pdfGap = document.getElementById('pdf-gap');
  dom.pdfGapValue = document.getElementById('pdf-gap-value');
  dom.pdfCutBorder = document.getElementById('pdf-cut-border');
  dom.pdfCutBorderValue = document.getElementById('pdf-cut-border-value');
  dom.pdfCropMarks = document.getElementById('pdf-crop-marks');
  dom.pdfBleed = document.getElementById('pdf-bleed');
  dom.pdfSafetyMargin = document.getElementById('pdf-safety-margin');
  dom.pdfRegistrationMarks = document.getElementById('pdf-registration-marks');
  dom.exportPdfBtn = document.getElementById('export-pdf-btn');
  dom.exportCutFileBtn = document.getElementById('export-cut-file-btn');

  dom.previewGrid = document.getElementById('preview-grid');
  dom.previewEmpty = document.getElementById('preview-empty');
  dom.previewContent = document.getElementById('preview-content');
  dom.previewBusy = document.getElementById('preview-busy');
  dom.printPreview = document.getElementById('print-preview');
  dom.previewBusyText = document.getElementById('preview-busy-text');
  dom.totalCardsBadge = document.getElementById('total-cards-badge');
  dom.largeDeckWarning = document.getElementById('large-deck-warning');
  dom.largeDeckWarningText = document.getElementById('large-deck-warning-text');
  dom.downloadLocalLink = document.getElementById('download-local-link');
  dom.toast = document.getElementById('toast');

  dom.replaceConfirmModal = document.getElementById('replace-confirm-modal');
  dom.replaceConfirmCounts = document.getElementById('replace-confirm-counts');
  dom.cardEditModal = document.getElementById('card-edit-modal');
  dom.textFitModal = document.getElementById('text-fit-modal');
  dom.textFitTitle = document.getElementById('text-fit-title');
  dom.textFitHint = document.getElementById('text-fit-hint');
  dom.textFitList = document.getElementById('text-fit-list');
  dom.textFitShrinkBtn = document.getElementById('text-fit-shrink-btn');
}

function applyTranslations() {
  const lang = state.lang;
  document.documentElement.lang = lang;

  document.querySelectorAll('[data-i18n]').forEach((el) => {
    const key = el.getAttribute('data-i18n');
    el.textContent = t(lang, key);
  });

  document.querySelectorAll('[data-i18n-placeholder]').forEach((el) => {
    const key = el.getAttribute('data-i18n-placeholder');
    el.setAttribute('placeholder', t(lang, key));
  });

  document.querySelectorAll('[data-i18n-aria-label]').forEach((el) => {
    el.setAttribute('aria-label', t(lang, el.getAttribute('data-i18n-aria-label')));
  });

  // A button at work keeps saying so, in the new language
  syncBusyLabels();
  updateTotalBadge();
}

// The kind of message on the status line ('info', 'success', 'warn' or 'error')
let statusType = 'info';

/** Writes the status line now (an action's own message, such as an unreadable back image) */
function setStatus(message, type = 'info') {
  dom.statusMessage.textContent = message;
  dom.statusMessage.className = `status-message status-${type}`;
  statusType = type;
}

// The status line and the progress bar belong to the work that took them last: an import, a
// language refresh, a PDF or a Token stats refetch takes them when it starts (takeStatus), and an
// older one still running then writes nothing more there, whether it ends in success, an error or
// a cancellation. A language refresh during an import leaves them to the import, which reports
// how the refresh went when it ends.
let statusOwner = 0;
let statusOwners = 0;

/** Takes the status line and the progress bar for new work, hiding an older one's progress */
function takeStatus() {
  statusOwner = ++statusOwners;
  dom.progressContainer.hidden = true;
  return statusOwner;
}

/** Writes the status line for the work that took it as `owner`, if that work still has it */
function writeStatus(owner, message, type = 'info') {
  if (owner !== statusOwner) return false;
  setStatus(message, type);
  return true;
}

// A PDF that fails says so even when newer work has the status line (CL-Q09): exportFailure is
// the line it took for its error, so a language refresh that ends later adds its result after it;
// exportFailureDuringImport is the error an import running then says after its own message
let exportFailure = 0;
let exportFailureDuringImport = null;

/** Shows the error of a PDF that failed, whoever has the status line now (see exportFailure) */
function reportExportFailure(owner, message) {
  if (writeStatus(owner, message, 'error')) return;
  if (importing) {
    exportFailureDuringImport = message;
    return;
  }
  exportFailure = takeStatus();
  writeStatus(exportFailure, message, 'error');
}

/** Hides the progress bar of the work that took it as `owner`, if that work still has it */
function endProgress(owner) {
  if (owner === statusOwner) dom.progressContainer.hidden = true;
}

// The bottom toast: shown for a few seconds, then it fades
let toastTimer = 0;
function showToast(message, type) {
  dom.toast.textContent = message;
  dom.toast.className = `toast is-shown status-${type}`;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => dom.toast.classList.remove('is-shown'), 3000);
}

/**
 * The progress of the lookups of the work that took the status line as `owner`: a callback for
 * resolveDeckCards that writes nothing once newer work has taken the status line, or once
 * `isCurrent` says this work is out of date.
 */
function progressOf(owner, isCurrent = () => true) {
  return (done, total) => {
    if (owner !== statusOwner || !isCurrent()) return;
    if (total <= 0) {
      dom.progressContainer.hidden = true;
      return;
    }
    dom.progressContainer.hidden = false;
    const pct = Math.round((done / total) * 100);
    dom.progressBar.style.width = `${pct}%`;
    setStatus(t(state.lang, 'loadingStatus', { done, total }), 'info');
  };
}

/**
 * What a language lookup left to say ({ error, untranslated }, see lookUpTranslations), for the
 * cards still in the deck: the loading error, and the cards that have no text in the language
 * and keep the text they had. Null when there is nothing to say.
 */
function languageOutcomeText(outcome) {
  if (!outcome) return null;
  const namesOf = (items = []) => [
    ...new Set(items.filter((item) => state.deck.includes(item)).map((item) => item.cardJson.name)),
  ];
  const names = namesOf(outcome.untranslated);
  // Cards loaded in English because the card service did not answer (CL-Q07)
  const english = namesOf(outcome.inEnglish);
  const parts = [
    outcome.error ? t(state.lang, 'errorGeneric', { msg: outcome.error.message }) : '',
    english.length > 0 ? t(state.lang, 'errorLoadedInEnglish', { cards: english.join(', ') }) : '',
    names.length > 0 ? t(state.lang, 'errorNotTranslated', { cards: names.join(', ') }) : '',
  ].filter(Boolean);
  if (parts.length === 0) return null;
  return { text: parts.join(' '), type: outcome.error ? 'error' : 'warn' };
}

/**
 * Load, Clear, Export PDF, the drop zone and the file picker are unavailable while an import or a
 * language refresh runs, until both have ended. The language picker stays available. Export PDF
 * is also unavailable while it makes a PDF. See syncBusyLabels for what they say meanwhile.
 */
function syncBusyControls() {
  const busy = isBusy();
  state.isLoading = busy;
  dom.loadDeckBtn.disabled = busy;
  dom.clearDeckBtn.disabled = busy;
  dom.exportPdfBtn.disabled = busy || pdfExports > 0 || state.deck.length === 0;
  dom.ydkFileInput.disabled = busy;
  dom.ydkDropzone.classList.toggle('is-busy', busy);
  dom.ydkDropzone.setAttribute('aria-disabled', String(busy));
  syncBusyLabels();
}

/**
 * The work going on, in words: Load Deck says "Loading cards…" during an import and "Changing
 * language…" during a language refresh, Export PDF says "Making PDF…" while it makes one, each
 * with a spinner, and the card area is dimmed under the pulsing logo with the same words.
 */
function syncBusyLabels() {
  let loadWork = null;
  if (importing) loadWork = 'busyLoadingCards';
  else if (refreshingRevision) loadWork = 'busyChangingLanguage';
  const exporting = pdfExports > 0;
  const work = loadWork ?? (exporting ? 'busyMakingPdf' : null);
  dom.loadDeckBtn.textContent = t(state.lang, loadWork ?? 'loadDeckBtn');
  dom.loadDeckBtn.classList.toggle('is-working', loadWork !== null);
  dom.loadDeckBtn.setAttribute('aria-busy', String(loadWork !== null));
  dom.exportPdfBtn.textContent = t(state.lang, exporting ? 'busyMakingPdf' : 'exportPdfBtn');
  dom.exportPdfBtn.classList.toggle('is-working', exporting);
  dom.exportPdfBtn.setAttribute('aria-busy', String(exporting));
  dom.previewBusy.hidden = work === null;
  dom.previewBusyText.textContent = work ? t(state.lang, work) : '';
  dom.previewContent.setAttribute('aria-busy', String(work !== null));
  syncCoveredCards(work !== null);
}

// The control among the cards that had the focus when the overlay covered them
let coveredFocus = null;

/**
 * While the overlay covers the cards (or the print preview), none of their buttons can be used,
 * by click, tap or key: they are inert, out of the tab order. The overlay's words, the sidebar and
 * the dialogs stay usable. When the overlay goes, a control that had the focus gets it back.
 */
function syncCoveredCards(covered) {
  const areas = [dom.previewGrid, dom.printPreview].filter(Boolean);
  if (areas.every((area) => Boolean(area.inert) === covered)) return;
  if (covered) {
    const active = document.activeElement;
    coveredFocus = active && areas.some((area) => area.contains?.(active)) ? active : null;
    // At once: the browser moves the focus off an inert control only at its next rendering, and a
    // key pressed before that would still press the covered button
    coveredFocus?.blur();
  }
  for (const area of areas) area.inert = covered;
  if (!covered) {
    const back = coveredFocus;
    coveredFocus = null;
    // Covering the cards moved the focus to the page; nothing else has taken it since
    const unfocused = !document.activeElement || document.activeElement === document.body;
    if (back?.isConnected && !back.disabled && unfocused) back.focus();
  }
}

function updateTotalBadge() {
  const totalCopies = state.deck.reduce((sum, item) => sum + item.qty, 0);
  dom.totalCardsBadge.textContent = t(state.lang, 'totalCardsBadge', { count: totalCopies });
  dom.previewEmpty.hidden = state.deck.length > 0;
  dom.exportPdfBtn.disabled = state.deck.length === 0 || isBusy() || pdfExports > 0;

  if (dom.largeDeckWarning && dom.largeDeckWarningText) {
    const showLargeWarning = totalCopies > 54 && !state.hasPythonBackend;
    dom.largeDeckWarning.hidden = !showLargeWarning;
    if (showLargeWarning) {
      dom.largeDeckWarningText.textContent = t(state.lang, 'largeDeckWarning', { count: totalCopies });
    }
  }
  refreshPrintPreview();
}

function syncCardErrataButton(item) {
  if (!item.errataBtn) return;
  const hasErrata = Boolean(getEdisonErrataOverride(item.cardJson.id, state.lang));
  item.errataBtn.hidden = !hasErrata;
  if (!hasErrata) return;

  const isOn = item.useEdisonErrata ?? state.useEdisonErrata;
  item.errataBtn.classList.toggle('is-on', isOn);
  item.errataBtn.setAttribute('aria-pressed', String(isOn));
  item.errataBtn.textContent = t(state.lang, isOn ? 'cardErrataOn' : 'cardErrataOff');
  item.errataBtn.title = t(state.lang, 'cardErrataTooltip');
}

/**
 * What a deck item's card is drawn from, apart from the sidebar (see cardView): its card,
 * artwork, photo, errata choice and edits, as they are now.
 */
function tileInput(item) {
  return {
    cardJson: item.cardJson,
    artIndex: item.artIndex,
    useEdisonErrata: item.useEdisonErrata,
    customArtUrl: item.customArtUrl,
    edits: state.textOverrides.get(editKeyOf(item)),
  };
}

/**
 * The sidebar settings every card is drawn with, as they are now. A copy: later changes do not
 * reach it.
 */
function cardView() {
  return {
    lang: state.lang,
    useEdisonErrata: state.useEdisonErrata,
    useMagicWording: state.useMagicWording,
    showNormal: state.showNormal,
    cardText: { ...state.cardText },
    watermark: { ...state.watermark },
  };
}

/**
 * Builds the CardRenderModel of a card (see tileInput) with the sidebar settings of view (see
 * cardView), its photo (customArtUrl) in place of its artwork.
 * @returns {Promise<{ base: object, model: object }>} base is the generated model, before the
 *   user's edits and the edition, set code and passcode choices
 */
async function buildModel(input, view) {
  const effectiveErrata = input.useEdisonErrata ?? view.useEdisonErrata;
  const model = isBlankToken(input.cardJson)
    ? await mapBlankTokenToRenderModel(input.cardJson, view.lang, view.useMagicWording)
    : isCustomCard(input.cardJson)
      ? await mapCustomCardToRenderModel(
          input.cardJson,
          view.lang,
          view.useMagicWording,
          view.showNormal,
          input.artIndex
        )
      : mapYgoProToRenderModel(
          input.cardJson,
          view.lang,
          input.artIndex,
          effectiveErrata,
          view.useMagicWording,
          view.showNormal
        );
  if (input.customArtUrl) {
    model.artworkUrl = input.customArtUrl;
    model.artworkFallbackUrl = '';
  }
  const base = { ...model };
  applyCardEdits(model, input.edits, view.lang);
  applyCardText(model, view.cardText, input.edits);
  return { base, model };
}

// What a tile shows once a model is drawn on it with a watermark (see item.painted)
function paintKey(model, watermark) {
  return JSON.stringify([model, watermark]);
}

/**
 * Rebuilds CardRenderModel for an item (preserving customArtUrl if set) and re-renders its canvas.
 * item.paintPlan says what this draw paints, once it knows (see drawDeckItem).
 */
function renderDeckItem(item) {
  return drawDeckItem(item);
}

/**
 * Only the draw of a tile started last sets its model and paints it: an earlier one that ends
 * later leaves the tile alone, and so does any draw once the tile has left the deck. The tile shows
 * its last card, whole, until the new one is drawn in one go. item.painted records what it shows.
 */
async function drawDeckItem(item) {
  const draw = (item.draws ?? 0) + 1;
  item.draws = draw;
  const isLatest = () => draw === item.draws;
  // What this draw paints, once its model is built: { key, done }, done settling once the tile
  // shows it or the draw has ended without it; null when it paints nothing (see matchingPaints)
  let plan;
  item.paintPlan = new Promise((resolve) => {
    plan = resolve;
  });
  try {
    await paintTile(item, isLatest, plan);
  } finally {
    plan(null);
  }
}

async function paintTile(item, isLatest, plan) {
  syncCardErrataButton(item);
  const view = cardView();
  const { base, model } = await buildModel(tileInput(item), view);
  if (!isLatest()) return;
  // Keep the generated model so the edit dialog can diff against it and restore it
  item.baseModel = base;
  item.model = model;
  // An open edit dialog for this card catches up with the new base (late Token stats, language)
  refreshCardEditDialog(item);
  syncCardEditButtons(item);
  const fitChecked = syncTextFitWarning(item, model);
  if (item.canvas) {
    const key = paintKey(model, view.watermark);
    let painted;
    plan({ key, done: new Promise((resolve) => (painted = resolve)) });
    try {
      const paint = await prepareCard(model, view.watermark);
      if (!isLatest() || !state.deck.includes(item)) return;
      paint(item.canvas);
      item.painted = key;
      // The count says which artwork the tile shows now
      syncArtLabel(item, model.artIndex ?? item.artIndex);
    } finally {
      painted();
    }
  } else {
    syncArtLabel(item, model.artIndex ?? item.artIndex);
  }
  await fitChecked;
  refreshPrintPreview();
}

/**
 * Shows ⚠ on a tile while its card's text loses lines in a box and the card has no choice for it
 * (see measureCardText). The edit dialog shows the choices, and Export PDF asks for them.
 */
async function syncTextFitWarning(item, model) {
  if (!item.fitWarning) return;
  let unsettled = false;
  try {
    unsettled = (await measureCardText(model)).some((box) => box.lost > 0 && !box.accepted);
  } catch (err) {
    console.warn('[Fit] Unable to measure the card text:', err);
  }
  // A later draw of the tile shows its own card
  if (item.model !== model) return;
  const tip = t(state.lang, 'fitTileWarning');
  item.fitWarning.hidden = !unsettled;
  item.fitWarning.title = tip;
  item.fitWarning.setAttribute('aria-label', tip);
}

// Writes a tile's tooltips and button names in the language chosen now
function syncTileLabels(item) {
  for (const [el, key, named] of item.tileLabels ?? []) {
    el.title = t(state.lang, key);
    if (named) el.setAttribute('aria-label', el.title);
  }
  syncCardErrataButton(item);
  if (item.fitWarning) {
    const tip = t(state.lang, 'fitTileWarning');
    item.fitWarning.title = tip;
    item.fitWarning.setAttribute('aria-label', tip);
  }
}

/**
 * The artwork a tile shows, counted from 0: the one it asks for, or its card's last when it asks
 * for a number beyond them (a "[5]" on a card with three), as the card's model does.
 */
function shownArtIndex(item) {
  const count = item.cardJson.card_images?.length ?? 1;
  return Math.max(0, Math.min(item.artIndex, count - 1));
}

/**
 * Writes a tile's artwork count for the artwork at `index` (counted from 0, clamped to its
 * card's artworks): the one its canvas shows once drawn (see drawDeckItem), so the count changes
 * with the picture, not when a step is asked for.
 */
function syncArtLabel(item, index) {
  if (!item.artLabel) return;
  const count = item.cardJson.card_images?.length ?? 1;
  const shown = Math.max(0, Math.min(index, count - 1));
  item.artLabel.textContent = `${shown + 1}/${count}`;
}

// A new tile's buttons; the artwork count is the one it asks for until it is drawn
function syncCardActionButtons(item) {
  syncArtLabel(item, item.artIndex);
  syncCardEditButtons(item);
}

function syncCardEditButtons(item) {
  if (item.editBtn) {
    item.editBtn.classList.toggle('is-on', state.textOverrides.has(editKeyOf(item)));
  }
  if (item.resetArtBtn) {
    item.resetArtBtn.hidden = !item.customArtUrl;
  }
}

// Redraws the tiles whose edits are kept under `key` (see editKeyOf)
async function rerenderItemsWithId(key) {
  const targets = state.deck.filter((d) => editKeyOf(d) === key);
  await Promise.all(targets.map((d) => renderDeckItem(d)));
}

// Redraws asked for in one task are drawn once, after it: a settings reset changes several
// controls at once, and draws started between them would overlap on each card's canvas
let pendingRerender = null;
function rerenderAllCards() {
  pendingRerender ??= Promise.resolve().then(() => {
    pendingRerender = null;
    return Promise.all(state.deck.map((item) => renderDeckItem(item)));
  });
  return pendingRerender;
}

// Typing in a sidebar text field redraws the deck once the typing pauses
let typedRedraw = null;
function redrawAfterTyping() {
  clearTimeout(typedRedraw);
  typedRedraw = setTimeout(() => {
    typedRedraw = null;
    return rerenderAllCards();
  }, 200);
}

// Starts a redraw that typing has scheduled now, without waiting for the pause
function flushTypedRedraw() {
  if (typedRedraw === null) return;
  clearTimeout(typedRedraw);
  typedRedraw = null;
  rerenderAllCards();
}

// Tokens loaded before ./token_stats.json arrived were drawn without their stats. Once it has
// loaded, the ones it fills are drawn again; if it is missing they keep what they have.
let tokenStatsSettled = null;
// Whether that has happened (see tokenStatsForExport)
let tokenStatsDone = false;
function whenTokenStatsSettled() {
  tokenStatsSettled ??= initTokenStats()
    .then(() => {
      const missing = state.deck.filter((item) => needsTokenStats(item.cardJson));
      return Promise.all(missing.map((item) => renderDeckItem(item)));
    })
    .catch((err) => console.warn('[Tokens] Unable to redraw Tokens:', err))
    .then(() => {
      tokenStatsDone = true;
    });
  return tokenStatsSettled;
}

// How long Export PDF waits at most for ./token_stats.json before it prints the Tokens as they are
const TOKEN_STATS_WAIT_MS = 30000;

/**
 * The wait of the PDF that took the status line as `owner` for the Token stats: `done` settles
 * once they have arrived and the Tokens they fill are drawn again (see whenTokenStatsSettled), or
 * after TOKEN_STATS_WAIT_MS, whichever is first. Stats that arrive later still draw the Tokens on
 * screen again. While it waits the status line says so, and then shows what it showed before,
 * if that PDF still has the status line. `end` ends the wait with its PDF, however that ends: its
 * timer stops and it writes nothing more (the stats keep loading for the next PDF).
 */
function tokenStatsForExport(owner) {
  const settled = whenTokenStatsSettled();
  if (tokenStatsDone) return { done: Promise.resolve(), end() {} };
  const before = dom.statusMessage.textContent;
  const beforeType = statusType;
  const wrote = writeStatus(owner, t(state.lang, 'exportWaitingTokenStats'), 'info');
  let timer = null;
  let ended = false;
  const limit = new Promise((resolve) => {
    timer = setTimeout(resolve, TOKEN_STATS_WAIT_MS);
  });
  const end = () => {
    ended = true;
    clearTimeout(timer);
  };
  const done = Promise.race([settled, limit]).then(() => {
    if (ended) return;
    end();
    if (wrote) writeStatus(owner, before, beforeType);
  });
  return { done, end };
}

/**
 * Everything Export PDF prints and the settings it saves, as they are when it is clicked: the
 * settings, the sidebar's card settings, the print options, the back, and each tile with its
 * quantity, card, edits (with their key and revision, see CardEdits) and photo. Changes made while
 * the PDF is being made are not in it. A photo is read at once, so a photo replaced or removed
 * since is still printed.
 */
function takeExportSnapshot() {
  return {
    settings: readSettings(),
    view: cardView(),
    pdf: { ...state.pdf },
    back: { ...state.back },
    tiles: state.deck.map((item) => {
      const photo = readPhoto(item);
      // Waited for when the cards are made (see exportItems): unread if the export ends first
      photo.catch(() => {});
      const key = editKeyOf(item);
      const revision = state.textOverrides.revision(key);
      return { item, qty: item.qty, input: tileInput(item), key, revision, photo };
    }),
  };
}

/**
 * Whether a snapshot's tile (see takeExportSnapshot) still shows the card it was taken from: the
 * tile is still in the list, with the same card, errata choice and sidebar card settings, and its
 * edits have not been saved, reset or cleared since (even back to the same edits).
 */
function isTileUnchanged(snapshot, tile) {
  const { item, input, key, revision } = tile;
  return (
    state.deck.includes(item) &&
    JSON.stringify(cardView()) === JSON.stringify(snapshot.view) &&
    item.cardJson === input.cardJson &&
    item.useEdisonErrata === input.useEdisonErrata &&
    editKeyOf(item) === key &&
    state.textOverrides.revision(key) === revision
  );
}

/**
 * The cards of a snapshot (see takeExportSnapshot) as the exporters take them: each card's model
 * and quantity, and tileCanvas, which gives the tile while it shows that very card drawn in full
 * (else null: the card is drawn on its own); tile and shown are its tile and what that tile shows
 * then (see matchingPaints). A photo is printed from its copy, through an object URL added to
 * urls, which the caller releases; the URLs are made once every card is ready, so a card that
 * fails leaves none behind.
 */
async function exportItems(snapshot, urls) {
  const cards = await Promise.all(
    snapshot.tiles.map(async ({ item, qty, input, photo }) => {
      const { model } = await buildModel(input, snapshot.view);
      return { item, qty, model, copy: await photo };
    })
  );
  // The photos' URLs are made only once every card is ready: a card that fails leaves none
  return cards.map(({ item, qty, model, copy }) => {
    const shown = paintKey(model, snapshot.view.watermark);
    let printed = model;
    if (copy) {
      const url = URL.createObjectURL(copy);
      urls.push(url);
      printed = { ...model, artworkUrl: url };
    }
    return {
      model: printed,
      qty,
      tile: item,
      shown,
      tileCanvas: () => (item.painted === shown ? item.canvas : null),
    };
  });
}

/**
 * The boxes of a snapshot's cards (see takeExportSnapshot) whose text loses lines with no choice
 * for it (see measureCardText), once for each edit key, box, layout and loss: copies of a card
 * share their edits, so their choices. `extra` holds edits by key, laid over the cards' own, that
 * are not kept yet. A PDF made by the local server (viaServer) loses the lines the server's fonts
 * lose: they wrap slightly differently from the browser's, so only the server's measure stands for
 * it, and a choice stands only for the very lines it was made for (see fitApproval): one made for
 * the browser's count, or for other lines, asks again.
 * @returns {Promise<{ key: string, tile: object, box: 'desc' | 'pendDesc', name: string,
 *   lost: number, lines: number, approval: string }[]>}
 * @throws {TextFitCheckError} for a PDF made by the server, if the server or the browser cannot
 *   measure every box (see measureTextViaPythonServer): the PDF is not made
 */
async function unsettledTextFit(snapshot, viaServer, extra = new Map()) {
  const cards = await Promise.all(
    snapshot.tiles.map(async (tile) => {
      const { key } = tile;
      const input = extra.has(key) ? { ...tile.input, edits: { ...tile.input.edits, ...extra.get(key) } } : tile.input;
      const { model } = await buildModel(input, snapshot.view);
      // A card whose text the browser cannot measure is printed as it is rather than holding up
      // a PDF the browser makes. The server's PDF needs the browser's boxes too: they carry the
      // layout that a Print without these lines is kept for
      const boxes = await measureCardText(model).catch((err) => {
        if (viaServer) throw new TextFitCheckError('Unable to measure the card text', { cause: err });
        console.warn('[Fit] Unable to measure the card text:', err);
        return [];
      });
      return { key, tile, model, boxes };
    })
  );
  if (viaServer) {
    const measured = await measureTextViaPythonServer(
      cards.map((c) => c.model),
      cards.map((c) => c.boxes.map((b) => b.key))
    );
    cards.forEach((card, i) => {
      card.boxes = card.boxes.map((b) => {
        const { lost, lines, omitted } = measured[i].get(b.key);
        const approval = fitApproval(b.signature, { lines, lost, omitted });
        const accepted = fitApprovals(card.model, b.key).includes(approval);
        return { ...b, lost, lines, omitted, approval, accepted };
      });
    });
  }
  const found = new Map();
  for (const { key, tile, model, boxes } of cards) {
    for (const box of boxes) {
      const id = JSON.stringify([key, box.key, box.approval]);
      if (box.lost === 0 || box.accepted || found.has(id)) continue;
      const { lost, lines, approval } = box;
      found.set(id, { key, tile, box: box.key, name: model.name, lost, lines, approval });
    }
  }
  return [...found.values()];
}

// The layout of each box (see textFitLayouts) of a card drawn from `base`, a generated model (see
// buildModel), with `edits`, by box key
function fitLayoutsWith(base, edits) {
  const model = applyCardText(applyCardEdits({ ...base }, edits, state.lang), state.cardText, edits);
  return new Map(textFitLayouts(model).map(({ key, signature }) => [key, signature]));
}

/**
 * A card's edits (by key, see editKeyOf) as they are kept when they change from `before` to
 * `after`. A choice to print a box without its last lines (see fitApproval) that the card held
 * before stays only for a copy whose layout of that box the change leaves as it was: any other
 * change asks again, even one back to a text or layout chosen for earlier (A, then B, then A
 * again), and so does a choice for a layout no copy showed. A choice made with the change (the
 * edit dialog's or Export PDF's) stays for a layout a copy takes. Copies with another layout
 * (another errata choice) keep theirs. Each copy's layout comes from the generated model it is
 * drawn from; `editing` ({ item, base }) is the copy the edit dialog saves and the generated model
 * it saves it with (a custom card can change its type there), in the list or not yet.
 */
function keepFitApprovals(key, before, after, editing = null) {
  const copies = state.deck.filter((item) => editKeyOf(item) === key && item !== editing?.item);
  const layouts = copies.map((item) => [item.baseModel, item.baseModel]);
  if (editing) layouts.push([editing.item.baseModel, editing.base]);
  const changes = layouts.map(([was, base]) => ({
    before: was ? fitLayoutsWith(was, before) : new Map(),
    after: base ? fitLayoutsWith(base, after) : new Map(),
  }));
  const kept = { ...after };
  for (const box of ['desc', 'pendDesc']) {
    const field = `${box}Accepted`;
    const held = new Set(fitApprovals(before, box));
    const taken = new Set(changes.map((c) => c.after.get(box)));
    const same = changes.filter((c) => c.before.get(box) === c.after.get(box));
    const unchanged = new Set(same.map((c) => c.after.get(box)));
    const approvals = [...new Set(fitApprovals(after, box))].filter((approval) =>
      (held.has(approval) ? unchanged : taken).has(fitApprovalLayout(approval))
    );
    if (approvals.length > 0) kept[field] = approvals.join(' ');
    else delete kept[field];
  }
  return kept;
}

// Keeps a card's edits (by key, see editKeyOf), none when nothing is left of them
function keepCardEdits(key, edits) {
  if (Object.keys(edits).length > 0) state.textOverrides.set(key, edits);
  else state.textOverrides.delete(key);
}

// Settles the open text fit question (see askTextFit)
let onTextFitClosed = null;

/**
 * Asks what Export PDF prints for cards whose text loses lines (see unsettledTextFit). `again`
 * asks after Shrink to fit, for the cards that still lose lines: it offers no Shrink.
 * @returns {Promise<string>} 'shrink', 'accept' (Print without these lines), 'edit:<uid>' (the
 *   card's Edit) or '' (Cancel, ×, Escape and a click outside the dialog)
 */
function askTextFit(pending, again) {
  const lang = state.lang;
  dom.textFitTitle.textContent = t(lang, again ? 'fitExportAgainTitle' : 'fitExportTitle');
  dom.textFitHint.textContent = t(lang, again ? 'fitExportAgainBody' : 'fitExportBody');
  // Disabled as well as hidden, so no Enter or other submit of the form can answer Shrink again
  dom.textFitShrinkBtn.hidden = again;
  dom.textFitShrinkBtn.disabled = again;
  dom.textFitList.replaceChildren(
    ...pending.map(({ tile, box, name, lost, lines }) => {
      const row = document.createElement('li');
      const text = document.createElement('span');
      const label = t(lang, box === 'pendDesc' ? 'editPendDescLabel' : 'editDescLabel');
      text.textContent = t(lang, 'fitExportRow', { name, box: label, count: lost, total: lines });
      const edit = document.createElement('button');
      edit.type = 'button';
      edit.className = 'btn-mini';
      edit.textContent = t(lang, 'fitEditBtn');
      edit.addEventListener('click', () => dom.textFitModal.close(`edit:${tile.item.uid}`));
      row.append(text, edit);
      return row;
    })
  );
  dom.textFitModal.returnValue = '';
  dom.textFitModal.showModal();
  return new Promise((resolve) => {
    onTextFitClosed = resolve;
  });
}

/**
 * Before a PDF is made from a snapshot, asks about the cards whose text loses lines with no choice
 * for it (see askTextFit). Shrink to fit tightens their lines, and asks again about the ones that
 * still lose lines; Print without these lines prints them as they are, for as long as their text
 * and layout stay the same. Only once the PDF goes ahead (Cancel changes no card; a card's Edit
 * cancels and opens it), the snapshot prints each card with the edits it had at the click and the
 * choices made for it. The choices are also kept with the card's edits, but only if the card is
 * still in the list as it was at the click (see isTileUnchanged): a card cleared, removed or
 * loaded again, or edits saved or reset meanwhile, keep what was done to them, and are asked
 * about again next time. A Shrink to fit kept changes the layout of the card's copies, so their
 * earlier Print without these lines is dropped (see keepFitApprovals).
 * viaServer: the PDF is made by the local server (see unsettledTextFit).
 * @returns {Promise<boolean>} whether the PDF goes ahead
 * @throws {TextFitCheckError} if the text fit cannot be checked (see unsettledTextFit): no card
 *   is changed, a Shrink to fit already chosen included
 */
async function settleTextFit(snapshot, viaServer) {
  let pending = await unsettledTextFit(snapshot, viaServer);
  if (pending.length === 0) return true;
  const choices = new Map();
  const choose = (key, edits) => choices.set(key, { ...choices.get(key), ...edits });
  let answer = await askTextFit(pending, false);
  if (answer === 'shrink') {
    for (const { key, box } of pending) choose(key, { [`${box}Shrink`]: true });
    pending = await unsettledTextFit(snapshot, viaServer, choices);
    if (pending.length > 0) answer = await askTextFit(pending, true);
  }
  if (answer === 'accept') {
    for (const { key, tile, box, approval } of pending) {
      // For these very lines of this layout: copies of a card with another layout (another
      // errata choice) each keep their own, and so does the browser's measure of the same layout
      const field = `${box}Accepted`;
      const kept = choices.get(key)?.[field] ?? tile.input.edits?.[field];
      const approvals = new Set(fitApprovals({ [field]: kept }, box)).add(approval);
      choose(key, { [field]: [...approvals].join(' ') });
    }
  } else if (answer !== 'shrink') {
    const uid = answer.startsWith('edit:') ? answer.slice(5) : null;
    const item = uid && state.deck.find((d) => String(d.uid) === uid);
    if (item) openCardEditDialog(item);
    return false;
  }
  for (const [key, chosen] of choices) {
    const tiles = snapshot.tiles.filter((tile) => tile.key === key);
    // Copies of a card share their edits, so the edits are kept if any copy is still as it was
    const keep = tiles.some((tile) => isTileUnchanged(snapshot, tile));
    for (const tile of tiles) tile.input = { ...tile.input, edits: { ...tile.input.edits, ...chosen } };
    if (keep) {
      const kept = state.textOverrides.get(key);
      keepCardEdits(key, keepFitApprovals(key, kept, { ...kept, ...chosen }));
      rerenderItemsWithId(key);
    }
  }
  return true;
}

/**
 * Settles once the tiles about to show the cards a PDF prints show them, so the PDF can print
 * those tiles as they are. A tile that shows its card already, or whose draw paints something
 * else (a change made since, which can wait on an image the PDF does not need), is not waited
 * for: the PDF prints that card from its own drawing (see exportItems' tileCanvas).
 */
async function matchingPaints(items) {
  await Promise.all(
    items.map(async ({ tile, shown }) => {
      if (tile.painted === shown) return;
      const plan = await tile.paintPlan;
      if (plan?.key === shown) await plan.done;
    })
  );
}

/**
 * Re-reads every Token's Attribute/Level/ATK/DEF from YGOPRODeck, then redraws the deck.
 */
async function handleRefetchTokenStats() {
  dom.refetchTokenStatsBtn.disabled = true;
  const owner = takeStatus();
  writeStatus(owner, t(state.lang, 'refetchTokenStatsBtn') + '…', 'info');
  try {
    const { tokens, updated } = await refetchTokenStats();
    await rerenderAllCards();
    writeStatus(owner, t(state.lang, 'tokenStatsRefetched', { tokens, updated }), 'success');
  } catch (err) {
    console.error(err);
    writeStatus(owner, t(state.lang, 'tokenStatsRefetchError', { msg: err.message }), 'error');
  } finally {
    dom.refetchTokenStatsBtn.disabled = false;
  }
}

/**
 * Adds a card made in the app, or a duplicate, to the deck, drawing only its tile: right after
 * `after` while that is in the deck, else at the end.
 */
async function appendDeckItem(item, after = null) {
  const at = state.deck.indexOf(after);
  const cardEl = createCardElement(item);
  if (at >= 0) {
    state.deck.splice(at + 1, 0, item);
    dom.previewGrid.querySelector(`[data-uid="${after.uid}"]`).after(cardEl);
  } else {
    state.deck.push(item);
    dom.previewGrid.appendChild(cardEl);
  }
  updateTotalBadge();
  await renderDeckItem(item);
  cardEl.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
}

/**
 * Adds one blank Token ('monster' or 'nonmonster') to the end of the deck.
 */
async function addBlankToken(kind) {
  const uid = uidCounter++;
  await appendDeckItem({
    uid,
    cardJson: createBlankTokenCardJson(kind, uid),
    qty: 1,
    artIndex: 0,
    useEdisonErrata: null,
    customArtUrl: null,
    model: null,
    canvas: null,
    errataBtn: null,
  });
}

/**
 * Opens the card creator on a new Normal monster; its Save adds the card to the end of the deck.
 */
function openCardCreator() {
  const uid = uidCounter++;
  const item = {
    uid,
    cardJson: createCustomCardJson('normal', uid),
    qty: 1,
    artIndex: 0,
    useEdisonErrata: null,
    customArtUrl: null,
    model: null,
    canvas: null,
    errataBtn: null,
  };
  openCardEditDialog(item, { onCreate: appendDeckItem });
}

// Photos let go of while the edit dialog was open (see releasePhoto)
const photosToRelease = new Set();

/**
 * Lets go of a photo's object URL a tile no longer shows (its photo stepped off, replaced or
 * reset, the tile removed, the list replaced or cleared): revoked, and its image forgotten (see
 * releaseObjectUrl). Every tile, custom copy and PDF has its own URL of a photo, so no other card
 * loses it; a tile that still shows the URL keeps it. While the edit dialog is open, which shows a
 * tile's photo, it is let go of once the dialog closes.
 */
function releasePhoto(url) {
  if (!url) return;
  photosToRelease.add(url);
  releaseUnusedPhotos();
}

function releaseUnusedPhotos() {
  if (dom.cardEditModal.open) return;
  for (const url of photosToRelease) {
    photosToRelease.delete(url);
    if (!state.deck.some((item) => item.customArtUrl === url)) releaseObjectUrl(url);
  }
}

/**
 * A deck item's photo as a Blob, or null without one. The read starts at once, so the Blob stays
 * usable after the item's own object URL is revoked (its photo replaced or reset, the tile
 * removed or the list replaced).
 */
function readPhoto(item) {
  if (!item.customArtUrl) return Promise.resolve(null);
  return fetch(item.customArtUrl).then((res) => res.blob());
}

/**
 * Opens the card creator on a copy of a deck item's card, of the same type, starting from the
 * tile's model (its edits included) and showing the same artwork, from the card's own artworks or
 * a copy of its photo (`photo`, a Blob read with readPhoto). Its Save adds the custom card right
 * after the item, or at the end once the item has left the deck.
 */
function openCustomCopy(source, photo) {
  const { cardJson } = source;
  const model = { ...source.model };
  // The form cannot hold "no Level": a monster without one starts at 0, which draws the same
  const hasLevel = model.cardCategory === 'monster' && model.frameType !== 'link';
  if (hasLevel && typeof model.level !== 'number') model.level = 0;
  const uid = uidCounter++;
  const copy = createCustomCardJson(model.frameType, uid);
  if (cardJson.card_images?.length > 0) copy.card_images = cardJson.card_images;
  // A copy of a real card, or of such a copy, prints that card's set code
  const sourceId = isMadeHere(cardJson) ? cardJson.sourceId : cardJson.id;
  if (sourceId) copy.sourceId = sourceId;
  // Never share an object URL between two cards: the dialog owns its own URL of the same photo
  const art = photo ? URL.createObjectURL(photo) : null;
  const item = {
    uid,
    cardJson: copy,
    qty: 1,
    artIndex: model.artIndex,
    useEdisonErrata: null,
    customArtUrl: null,
    model,
    canvas: null,
    errataBtn: null,
  };
  return openCardEditDialog(item, { art, onCreate: (created) => appendDeckItem(created, source) });
}

/**
 * The artworks shown by the tiles linked to a deck item. Tiles are linked when ⧉ adds the same
 * card again (see duplicateCard): they share one `artLink` key and keep to different artworks. A
 * tile never duplicated that way is linked to nothing.
 */
function linkedArtworks(item) {
  if (!item.artLink) return new Set();
  const linked = state.deck.filter((d) => d !== item && d.artLink === item.artLink);
  return new Set(linked.map((d) => d.model.artIndex));
}

/**
 * ⧉ on a tile. A real card with an artwork that neither it nor a linked tile shows offers those
 * artworks: Add puts the card in again right after the tile with the one picked, linked to it.
 * Any other card, or "Make a custom card", opens the card creator on a copy of the tile.
 */
async function duplicateCard(item) {
  // There is nothing to copy before the tile's first draw
  if (!item.model) return;
  const held = linkedArtworks(item).add(item.model.artIndex);
  const free = isMadeHere(item.cardJson)
    ? []
    : item.cardJson.card_images.map((_, n) => n).filter((n) => !held.has(n));
  // Read the photo before the dialog: the list can be replaced while it is open
  const photo = readPhoto(item);
  // Only Make a custom card waits for it: Add and closing the dialog leave it, read or failed
  photo.catch(() => {});
  const copyWithPhoto = async () => {
    try {
      await openCustomCopy(item, await photo);
    } catch (err) {
      console.error(err);
    }
  };
  if (free.length === 0) return copyWithPhoto();

  const { choice, artIndex } = await openDuplicateDialog(item, free);
  if (choice === 'custom') return copyWithPhoto();
  if (choice !== 'add') return;
  item.artLink ??= item.uid;
  await appendDeckItem(
    {
      uid: uidCounter++,
      cardJson: item.cardJson,
      qty: 1,
      artIndex,
      useEdisonErrata: item.useEdisonErrata,
      customArtUrl: null,
      model: null,
      canvas: null,
      errataBtn: null,
      artLink: item.artLink,
      editKey: editKeyOf(item),
    },
    item
  );
}

function createCardElement(item) {
  const cardEl = document.createElement('div');
  cardEl.className = 'proxy-card-item';
  cardEl.dataset.uid = String(item.uid);

  const canvasWrap = document.createElement('div');
  canvasWrap.className = 'proxy-canvas-wrap';

  const canvas = document.createElement('canvas');
  canvas.className = 'proxy-canvas';
  item.canvas = canvas;
  // A new tile shows nothing yet (a replaced list draws the cards it keeps again)
  item.painted = null;
  canvasWrap.appendChild(canvas);

  // ⚠ while the card's text loses lines with no choice for it (see syncTextFitWarning)
  const fitWarning = document.createElement('span');
  fitWarning.className = 'card-fit-warning';
  fitWarning.textContent = '⚠';
  fitWarning.hidden = true;
  item.fitWarning = fitWarning;
  canvasWrap.appendChild(fitWarning);

  const controls = document.createElement('div');
  controls.className = 'proxy-card-controls';

  // Quantity controls: [-] N [+]
  const qtyGroup = document.createElement('div');
  qtyGroup.className = 'qty-group';

  const minusBtn = document.createElement('button');
  minusBtn.type = 'button';
  minusBtn.className = 'btn-mini';
  minusBtn.textContent = '−';
  minusBtn.addEventListener('click', () => {
    if (item.qty > 1) {
      item.qty--;
      qtySpan.textContent = String(item.qty);
      updateTotalBadge();
    }
  });

  const qtySpan = document.createElement('span');
  qtySpan.className = 'qty-value';
  qtySpan.textContent = String(item.qty);

  const plusBtn = document.createElement('button');
  plusBtn.type = 'button';
  plusBtn.className = 'btn-mini';
  plusBtn.textContent = '+';
  plusBtn.addEventListener('click', () => {
    item.qty++;
    qtySpan.textContent = String(item.qty);
    updateTotalBadge();
  });

  qtyGroup.append(minusBtn, qtySpan, plusBtn);

  // Artwork switcher: < 1/N >
  const artCount = Array.isArray(item.cardJson.card_images) ? item.cardJson.card_images.length : 1;
  const artGroup = document.createElement('div');
  artGroup.className = 'art-group';

  if (artCount > 1) {
    const prevArtBtn = document.createElement('button');
    prevArtBtn.type = 'button';
    prevArtBtn.className = 'btn-mini';
    prevArtBtn.textContent = '‹';

    const artLabel = document.createElement('span');
    artLabel.className = 'art-label';
    // Written with ✎ and ↺, after every draw (the card creator can change the artwork too)
    item.artLabel = artLabel;

    const nextArtBtn = document.createElement('button');
    nextArtBtn.type = 'button';
    nextArtBtn.className = 'btn-mini';
    nextArtBtn.textContent = '›';

    const cycleArt = async (delta) => {
      let next;
      if (item.artLink) {
        // A linked tile steps from the artwork it shows to the next one no linked tile shows, and
        // stays where it is when there is none
        const held = linkedArtworks(item);
        const shown = item.model.artIndex;
        next = shown;
        do {
          next = (next + delta + artCount) % artCount;
        } while (held.has(next) && next !== shown);
        if (next === shown) return;
      } else {
        next = (shownArtIndex(item) + delta + artCount) % artCount;
      }
      // Stepping drops the tile's photo, let go of once the tile shows the artwork instead
      const photo = item.customArtUrl;
      item.customArtUrl = null;
      item.artIndex = next;
      try {
        await renderDeckItem(item);
      } finally {
        releasePhoto(photo);
      }
    };

    prevArtBtn.addEventListener('click', () => cycleArt(-1));
    nextArtBtn.addEventListener('click', () => cycleArt(1));
    artGroup.append(prevArtBtn, artLabel, nextArtBtn);
  }

  // Action buttons: per-card errata + custom art upload + remove
  const actionsGroup = document.createElement('div');
  actionsGroup.className = 'card-actions-group';

  const errataBtn = document.createElement('button');
  errataBtn.type = 'button';
  errataBtn.className = 'btn-mini btn-errata';
  item.errataBtn = errataBtn;
  syncCardErrataButton(item);
  errataBtn.addEventListener('click', async () => {
    const current = item.useEdisonErrata ?? state.useEdisonErrata;
    item.useEdisonErrata = !current;
    await renderDeckItem(item);
  });

  // A button, so the photo can be picked from the keyboard too; it opens the hidden file input
  const uploadBtn = document.createElement('button');
  uploadBtn.type = 'button';
  uploadBtn.className = 'btn-mini btn-upload-art';
  uploadBtn.textContent = '🖼';

  const uploadInput = document.createElement('input');
  uploadInput.type = 'file';
  uploadInput.accept = 'image/*';
  uploadInput.hidden = true;
  uploadBtn.addEventListener('click', () => uploadInput.click());
  uploadInput.addEventListener('change', async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const replaced = item.customArtUrl;
    item.customArtUrl = URL.createObjectURL(file);
    // Clear the input so picking the same file again after a reset still fires 'change'
    e.target.value = '';
    try {
      await renderDeckItem(item);
    } finally {
      releasePhoto(replaced);
    }
  });

  const resetArtBtn = document.createElement('button');
  resetArtBtn.type = 'button';
  resetArtBtn.className = 'btn-mini btn-reset-art';
  resetArtBtn.textContent = '↺';
  resetArtBtn.hidden = !item.customArtUrl;
  item.resetArtBtn = resetArtBtn;
  resetArtBtn.addEventListener('click', async () => {
    const photo = item.customArtUrl;
    if (!photo) return;
    item.customArtUrl = null;
    try {
      await renderDeckItem(item);
    } finally {
      releasePhoto(photo);
    }
  });

  const editBtn = document.createElement('button');
  editBtn.type = 'button';
  editBtn.className = 'btn-mini btn-edit-text';
  editBtn.textContent = '✎';
  item.editBtn = editBtn;
  editBtn.addEventListener('click', () => openCardEditDialog(item));
  // A click or tap on the card itself does the same
  canvasWrap.addEventListener('click', () => openCardEditDialog(item));
  syncCardActionButtons(item);

  const duplicateBtn = document.createElement('button');
  duplicateBtn.type = 'button';
  duplicateBtn.className = 'btn-mini';
  duplicateBtn.textContent = '⧉';
  duplicateBtn.addEventListener('click', () => duplicateCard(item));

  const removeBtn = document.createElement('button');
  removeBtn.type = 'button';
  removeBtn.className = 'btn-mini btn-remove';
  removeBtn.textContent = '×';
  removeBtn.addEventListener('click', () => {
    state.deck = state.deck.filter((d) => d.uid !== item.uid);
    releasePhoto(item.customArtUrl);
    cardEl.remove();
    updateTotalBadge();
  });

  // Their tooltips and names, written again when the language changes (see syncTileLabels): a
  // button that shows a symbol (−, +, ×, ⧉, ✎…) is named by its tooltip, so it is announced by
  // its purpose
  item.tileLabels = [
    [minusBtn, 'cardQtyMinusTooltip', true],
    [plusBtn, 'cardQtyPlusTooltip', true],
    [uploadBtn, 'cardUploadArtTooltip', true],
    [resetArtBtn, 'cardResetArtTooltip', true],
    [editBtn, 'cardEditTooltip', true],
    [duplicateBtn, 'cardDuplicateTooltip', true],
    [removeBtn, 'cardRemoveTooltip', true],
  ];
  syncTileLabels(item);

  actionsGroup.append(errataBtn, uploadBtn, uploadInput, editBtn, resetArtBtn, duplicateBtn, removeBtn);
  controls.append(qtyGroup, artGroup, actionsGroup);
  cardEl.append(canvasWrap, controls);

  return cardEl;
}

function renderPreviewGrid() {
  dom.previewGrid.innerHTML = '';
  for (const item of state.deck) {
    const cardEl = createCardElement(item);
    dom.previewGrid.appendChild(cardEl);
  }
  updateTotalBadge();
}

// Settles the open Replace confirmation (see confirmPartialReplace)
let onReplaceConfirmClosed = null;

/**
 * Asks before a Replace import that loaded some cards while the card service failed for others.
 * @returns {Promise<boolean>} true for Replace the list; Cancel, ×, Escape and a click outside the
 *   dialog give false
 */
function confirmPartialReplace(loaded, failed) {
  dom.replaceConfirmCounts.textContent = t(state.lang, 'replaceConfirmCounts', { loaded, failed });
  dom.replaceConfirmModal.returnValue = '';
  dom.replaceConfirmModal.showModal();
  return new Promise((resolve) => {
    onReplaceConfirmClosed = resolve;
  });
}

async function handleLoadDeck() {
  // One import at a time, and none during a language refresh (Load is disabled then too)
  if (isBusy()) return;
  await runImport(loadDeck);
}

/**
 * Runs an import from start to end. Nothing else can start an import, Clear the deck or export it
 * until the import has ended, whichever way it ends.
 */
async function runImport(work) {
  importing = true;
  refreshOutcome = null;
  exportFailureDuringImport = null;
  const owner = takeStatus();
  syncBusyControls();
  try {
    await work(owner);
  } catch (err) {
    console.error(err);
    writeStatus(owner, t(state.lang, 'errorGeneric', { msg: err.message }), 'error');
  } finally {
    importing = false;
    // A language refresh that ended during the import and was not reported yet (the import was
    // cancelled or stopped early): said after the import's own message
    const language = languageOutcomeText(refreshOutcome);
    refreshOutcome = null;
    if (language) {
      const type = statusType === 'error' ? 'error' : language.type;
      writeStatus(owner, `${dom.statusMessage.textContent} ${language.text}`.trim(), type);
    }
    // A PDF that failed meanwhile (CL-Q09)
    if (exportFailureDuringImport) {
      const text = `${dom.statusMessage.textContent} ${exportFailureDuringImport}`.trim();
      writeStatus(owner, text, 'error');
      exportFailureDuringImport = null;
    }
    endProgress(owner);
    syncBusyControls();
    updateTotalBadge();
  }
}

/**
 * Loads the list in the deck input, replacing the list or adding to it. Run by runImport.
 */
async function loadDeck(owner) {
  const raw = dom.deckTextarea.value.trim();
  if (!raw) {
    writeStatus(owner, t(state.lang, 'errorEmptyInput'), 'error');
    return;
  }

  let entries;
  try {
    entries = parseDeckInput(raw, { includeSide: dom.includeSideToggle.checked });
  } catch (err) {
    // A ydke:// link that cannot be read (not Base64, a section that ends partway through a
    // passcode, or more than three sections): nothing has changed yet, so say so and stop
    console.error(err);
    const message = raw.startsWith('ydke://')
      ? t(state.lang, 'errorBadYdke')
      : t(state.lang, 'errorGeneric', { msg: err.message });
    writeStatus(owner, message, 'error');
    return;
  }
  if (entries.length === 0) {
    writeStatus(owner, t(state.lang, 'errorEmptyInput'), 'error');
    return;
  }
  const replaceList = dom.replaceListToggle.checked;
  const artPref = dom.artPrefPicker.querySelector('input:checked').value;
  let lang = state.lang;

  const { resolved, notFound, failed, untranslated, inEnglish } = await resolveDeckCards(
    entries,
    lang,
    progressOf(owner)
  );
  if (resolved.length === 0 && (failed.length > 0 || replaceList)) {
    // Nothing loaded: the list, its edits and its photos stay as they are. A failed service
    // is an error in either mode; unknown cards would otherwise replace the list with nothing.
    const message = failed.length > 0
      ? t(state.lang, 'errorGeneric', { msg: failed[0].error.message })
      : t(state.lang, 'errorNotFound', { cards: notFound.join(', ') });
    writeStatus(owner, message, 'error');
    return;
  }
  // Some cards loaded and the card service failed for others: the list is replaced only when the
  // user says so. Nothing has changed yet, so cancelling keeps the list, its edits and its photos.
  if (replaceList && failed.length > 0) {
    const confirmed = await confirmPartialReplace(resolved.length, failed.length);
    if (!confirmed) {
      writeStatus(owner, t(state.lang, 'importCancelled'), 'info');
      return;
    }
  }
  const cards = await fetchAllArtworks(resolved, lang);

  const newItems = resolved.map(({ entry }, i) => ({
    uid: uidCounter++,
    cardJson: cards[i],
    qty: entry.qty,
    artIndex: entry.artIndex,
    useEdisonErrata: null,
    customArtUrl: null,
    model: null,
    canvas: null,
    errataBtn: null,
    // A card loaded by passcode keeps its edits under that passcode (see editKeyOf)
    editKey: entry.isId ? String(parseInt(entry.query, 10)) : String(cards[i].id),
  }));

  // Pick artworks before any new tile is drawn, so each is drawn once. A "[N]" in the
  // decklist already chose one.
  const multiArt = newItems.filter(
    (item, i) => !resolved[i].entry.explicitArt && item.cardJson.card_images?.length > 1
  );
  if (artPref === 'alternate') {
    for (const item of multiArt) item.artIndex = 1;
  } else if (artPref === 'ask' && multiArt.length > 0) {
    await openArtChooser(multiArt);
  }

  // Cards found by their English name that have no text in the language: they are in English
  let untranslatedItems = newItems.filter((item, i) =>
    untranslated.includes(resolved[i].entry.query)
  );
  // Cards found by their English name that are in English because the card service did not
  // answer for the language (CL-Q07)
  const inEnglishQueries = inEnglish.map((f) => f.query);
  let inEnglishItems = newItems.filter((item, i) =>
    inEnglishQueries.includes(resolved[i].entry.query)
  );
  // The language changed while the cards were loading: they take the one chosen last (the
  // cards already in the list are looked up again by that language change itself). If the card
  // service fails for some, those keep the language they have and the import ends in an error;
  // cards with no text in that language keep the text they have and are named.
  let translationError = null;
  while (lang !== state.lang) {
    lang = state.lang;
    const outcome = await lookUpTranslations(newItems, lang, progressOf(owner));
    swapInTranslations(newItems, outcome.found);
    translationError = outcome.error;
    untranslatedItems = outcome.untranslated;
    inEnglishItems = inEnglishItems.filter((item) => !outcome.found.has(item));
  }

  if (replaceList) {
    // Blank Tokens and custom cards stay; the photos of everything else are let go of
    const kept = state.deck.filter((old) => isMadeHere(old.cardJson));
    const dropped = state.deck.filter((old) => !isMadeHere(old.cardJson));
    state.deck = [...newItems, ...kept];
    for (const old of dropped) releasePhoto(old.customArtUrl);
    renderPreviewGrid();
    await rerenderAllCards();
  } else {
    // Append: the cards already in the list keep their tiles; only the new ones are drawn
    state.deck.push(...newItems);
    for (const item of newItems) {
      dom.previewGrid.appendChild(createCardElement(item));
    }
    updateTotalBadge();
    await Promise.all(newItems.map((item) => renderDeckItem(item)));
  }

  // How the language lookups went: these cards', and the list's if its language changed during
  // the import. A failure shows the loading error instead of "ready".
  const language = languageOutcomeText({
    error: translationError ?? refreshOutcome?.error ?? null,
    untranslated: [...untranslatedItems, ...(refreshOutcome?.untranslated ?? [])],
    inEnglish: inEnglishItems,
  });
  refreshOutcome = null;
  if (language?.type === 'error') {
    writeStatus(owner, language.text, 'error');
    return;
  }
  const totalCopies = state.deck.reduce((sum, item) => sum + item.qty, 0);
  const summary = t(state.lang, 'loadedSummary', {
    unique: state.deck.length,
    copies: totalCopies,
  });
  // Cards missing after a confirmed replacement or an append: the ones the service failed for are
  // told apart from the ones it does not know
  const notLoaded = failed.map((f) => f.query);
  const unknown = notFound.filter((query) => !notLoaded.includes(query));
  const misses = [
    unknown.length > 0 ? t(state.lang, 'errorNotFound', { cards: unknown.join(', ') }) : '',
    notLoaded.length > 0 ? t(state.lang, 'errorNotLoaded', { cards: notLoaded.join(', ') }) : '',
    language?.text ?? '',
  ].filter(Boolean);
  if (misses.length > 0) {
    writeStatus(owner, `${summary} ${misses.join(' ')}`, 'warn');
  } else {
    writeStatus(owner, summary, 'success');
  }
}

/**
 * Looks up the online data of items' cards (not Blank Tokens or custom cards) in lang.
 * @returns {Promise<{ found: Map<object, object>, error: Error|null, untranslated: object[] }>}
 *   found: the card found for each item, by item (the API can answer one card for the cards of
 *   several items); error: why the card service failed for some of them, or null; untranslated:
 *   the items whose card the service answered has no text in lang
 */
async function lookUpTranslations(items, lang, onProgress) {
  const online = items.filter((item) => !isMadeHere(item.cardJson));
  const idEntries = online.map((item) => ({
    query: String(item.cardJson.id),
    isId: true,
    qty: item.qty,
    artIndex: item.artIndex,
  }));
  const { resolved, failed } = await resolveDeckCards(idEntries, lang, onProgress);
  const itemOf = new Map(idEntries.map((entry, i) => [entry, online[i]]));
  const found = new Map(resolved.map((r) => [itemOf.get(r.entry), r.cardJson]));
  const failedIds = new Set(failed.map((f) => f.query));
  return {
    found,
    error: failed[0]?.error ?? null,
    untranslated: online.filter(
      (item) => !found.has(item) && !failedIds.has(String(item.cardJson.id))
    ),
  };
}

/**
 * Gives items the looked-up data of their cards, keeping the card ID and the artworks each card
 * was loaded with (and their order), so artIndex still points at the chosen one and the set code
 * stays the same.
 */
function swapInTranslations(items, found) {
  for (const item of items) {
    const updated = found.get(item);
    if (updated) {
      item.cardJson = { ...updated, id: item.cardJson.id, card_images: item.cardJson.card_images };
    }
  }
}

async function handleLanguageChange(newLang) {
  if (!SUPPORTED_LANGS.includes(newLang)) return;
  state.lang = newLang;
  applyTranslations();
  // The tiles there are now say what their buttons do in the new language, before their cards
  // are looked up again
  for (const item of state.deck) syncTileLabels(item);
  await refreshDeckLanguage();
}

/**
 * Looks the deck's cards up again in the language chosen now and redraws the deck. A later
 * language change takes over: this refresh then changes nothing and writes nothing. A refresh
 * started during an import leaves the progress bar and the status line to the import, which
 * reports how the refresh went (see runImport); one that outlives the import reports it itself.
 */
async function refreshDeckLanguage() {
  const revision = ++langRevision;
  // A newer language change decides whether there is an error to report
  refreshOutcome = null;
  // Started during an import: the import's status line and progress bar stay its own
  const quiet = importing;
  const lang = state.lang;
  if (state.deck.length === 0) {
    // Nothing to look up; an older refresh still running is out of date
    refreshingRevision = 0;
    syncBusyControls();
    return;
  }

  refreshingRevision = revision;
  const owner = quiet ? 0 : takeStatus();
  syncBusyControls();
  const isCurrent = () => revision === langRevision;
  let outcome;
  try {
    // Blank Tokens and custom cards have no online data; they re-render in the new language below
    outcome = await lookUpTranslations(
      state.deck,
      lang,
      quiet ? undefined : progressOf(owner, isCurrent)
    );
    if (!isCurrent()) return;
    // Cards the service failed for, and cards with no text in this language, keep their text
    swapInTranslations(state.deck, outcome.found);
    await rerenderAllCards();
  } catch (err) {
    console.error(err);
    outcome = { error: err, untranslated: [] };
  } finally {
    if (isCurrent()) {
      refreshingRevision = 0;
      if (outcome) reportRefresh(outcome, quiet ? null : owner);
      endProgress(owner);
      syncBusyControls();
      updateTotalBadge();
    }
  }
}

/**
 * Says how the latest language refresh went: the deck's summary, the cards with no text in the
 * language, or the loading error instead of "ready". During an import, the import says it when it
 * ends. A refresh that started during an import that has ended since says it on its own.
 */
function reportRefresh(outcome, owner) {
  if (importing) {
    refreshOutcome = outcome;
    return;
  }
  const language = languageOutcomeText(outcome);
  if (owner !== null && owner !== statusOwner) {
    // A PDF's error took the line meanwhile (CL-Q09): what this refresh has to say follows it
    if (language && statusOwner === exportFailure) {
      writeStatus(exportFailure, `${dom.statusMessage.textContent} ${language.text}`, 'error');
    }
    return;
  }
  if (owner === null) {
    // The import it started in has reported already; nothing to add when all went well
    if (language) writeStatus(takeStatus(), language.text, language.type);
    return;
  }
  if (language?.type === 'error') {
    writeStatus(owner, language.text, 'error');
    return;
  }
  const totalCopies = state.deck.reduce((sum, item) => sum + item.qty, 0);
  const summary = t(state.lang, 'loadedSummary', {
    unique: state.deck.length,
    copies: totalCopies,
  });
  if (language) writeStatus(owner, `${summary} ${language.text}`, 'warn');
  else writeStatus(owner, summary, 'success');
}

/**
 * Reads a dropped or picked .ydk (or text) file into the deck input and loads it, as one import.
 */
async function handleYdkFile(file) {
  if (!file || isBusy()) return;
  await runImport(async (owner) => {
    dom.deckTextarea.value = await readFileText(file);
    await loadDeck(owner);
  });
}

function readFileText(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ''));
    reader.onerror = () => reject(reader.error);
    reader.readAsText(file);
  });
}

function bindEvents() {
  dom.langSelect.addEventListener('change', (e) => handleLanguageChange(e.target.value));
  dom.loadDeckBtn.addEventListener('click', handleLoadDeck);
  dom.addMonsterTokenBtn.addEventListener('click', () => addBlankToken('monster'));
  dom.addNonMonsterTokenBtn.addEventListener('click', () => addBlankToken('nonmonster'));
  dom.addCustomCardBtn.addEventListener('click', openCardCreator);
  dom.refetchTokenStatsBtn.addEventListener('click', handleRefetchTokenStats);
  dom.edisonErrataToggle.addEventListener('change', async (e) => {
    state.useEdisonErrata = e.target.checked;
    for (const item of state.deck) {
      item.useEdisonErrata = null;
    }
    if (state.deck.length > 0) {
      await rerenderAllCards();
    }
  });

  dom.magicWordingToggle.addEventListener('change', async (e) => {
    state.useMagicWording = e.target.checked;
    if (state.deck.length > 0) {
      await rerenderAllCards();
    }
  });

  dom.showNormalToggle.addEventListener('change', async (e) => {
    state.showNormal = e.target.checked;
    if (state.deck.length > 0) {
      await rerenderAllCards();
    }
  });

  // Pre-errata suggestion modal
  let errataLookupTimer = null;
  let lastLookedUpName = '';

  async function lookupErrataPasscode(rawName) {
    const name = rawName.trim();
    if (!name || name === lastLookedUpName) return;
    lastLookedUpName = name;

    dom.errataLookupStatus.textContent = t(state.lang, 'errataLookupSearching');
    dom.errataLookupStatus.className = 'status-message status-info';
    try {
      const { resolved } = await resolveDeckCards(
        [{ query: name, isId: false, qty: 1, artIndex: 0 }],
        state.lang
      );
      if (resolved[0]?.cardJson) {
        const c = resolved[0].cardJson;
        dom.errataCardPasscode.value = String(c.id);
        dom.errataLookupStatus.textContent = t(state.lang, 'errataLookupFound', {
          id: c.id,
          name: c.name,
        });
        dom.errataLookupStatus.className = 'status-message status-success';
      } else {
        dom.errataLookupStatus.textContent = t(state.lang, 'errataLookupNotFound');
        dom.errataLookupStatus.className = 'status-message status-warn';
      }
    } catch {
      dom.errataLookupStatus.textContent = t(state.lang, 'errataLookupNotFound');
      dom.errataLookupStatus.className = 'status-message status-warn';
    }
  }

  dom.openErrataModalBtn.addEventListener('click', () => {
    dom.errataLang.value = state.lang;
    dom.errataLookupStatus.textContent = '';
    lastLookedUpName = '';
    dom.errataModal.showModal();
  });

  const closeErrataModal = () => dom.errataModal.close();
  dom.errataCloseBtn.addEventListener('click', closeErrataModal);
  dom.errataCancelBtn.addEventListener('click', closeErrataModal);
  dom.errataModal.addEventListener('click', (e) => {
    if (e.target === dom.errataModal) closeErrataModal();
  });

  dom.errataCardName.addEventListener('input', () => {
    clearTimeout(errataLookupTimer);
    errataLookupTimer = setTimeout(() => lookupErrataPasscode(dom.errataCardName.value), 500);
  });
  dom.errataCardName.addEventListener('blur', () => {
    clearTimeout(errataLookupTimer);
    lookupErrataPasscode(dom.errataCardName.value);
  });

  dom.errataForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    const cardName = dom.errataCardName.value.trim();
    const cardDesc = dom.errataCardDesc.value.trim();
    const textLang = dom.errataLang.value || state.lang;
    if (!cardName || !cardDesc) return;

    if (!dom.errataCardPasscode.value.trim()) {
      await lookupErrataPasscode(cardName);
    }

    const passcode = dom.errataCardPasscode.value.trim() || 'UNKNOWN';
    const issueTitle = `[Pre-Errata] ${cardName} (${passcode})`;
    const jsonSnippet = JSON.stringify(
      {
        [passcode]: {
          name: cardName,
          desc: {
            [textLang]: cardDesc,
          },
        },
      },
      null,
      2
    );

    const issueBody = [
      '### Edison Pre-Errata Text Suggestion',
      '',
      `- **Card Name:** ${cardName}`,
      `- **Passcode / ID:** \`${passcode}\``,
      `- **Language:** \`${textLang}\``,
      '',
      '**Pre-errata effect text:**',
      `> ${cardDesc.replace(/\n/g, '\n> ')}`,
      '',
      '**Ready-to-paste `edison_errata.json` snippet:**',
      '```json',
      jsonSnippet,
      '```',
    ].join('\n');

    const issueUrl =
      'https://github.com/GregorioCavulla/YGO_ProxyForge/issues/new' +
      `?title=${encodeURIComponent(issueTitle)}` +
      `&body=${encodeURIComponent(issueBody)}`;

    window.open(issueUrl, '_blank', 'noopener,noreferrer');
    dom.errataForm.reset();
    closeErrataModal();
  });

  // Per-card edit dialog (js/card_edit.js), also the card creator; edits are kept in
  // state.textOverrides under each tile's key (editKeyOf)
  initCardEditDialog({
    overrides: state.textOverrides,
    getLang: () => state.lang,
    getWatermark: () => state.watermark,
    getCardText: () => state.cardText,
    getMagicWording: () => state.useMagicWording,
    getShowNormal: () => state.showNormal,
    keepFitApprovals,
    onChange: rerenderItemsWithId,
  });
  // Photos let go of while the dialog was open, which can show one (see releasePhoto)
  dom.cardEditModal.addEventListener('close', releaseUnusedPhotos);
  initArtChooser();
  initDuplicateDialog();

  // Replace confirmation after an import the card service partly failed (confirmPartialReplace)
  const closeReplaceConfirm = () => dom.replaceConfirmModal.close();
  for (const id of ['replace-confirm-close-btn', 'replace-confirm-cancel-btn']) {
    document.getElementById(id).addEventListener('click', closeReplaceConfirm);
  }
  dom.replaceConfirmModal.addEventListener('click', (e) => {
    if (e.target === dom.replaceConfirmModal) closeReplaceConfirm();
  });
  document.getElementById('replace-confirm-form').addEventListener('submit', (e) => {
    e.preventDefault();
    dom.replaceConfirmModal.close('replace');
  });
  dom.replaceConfirmModal.addEventListener('close', () => {
    onReplaceConfirmClosed?.(dom.replaceConfirmModal.returnValue === 'replace');
    onReplaceConfirmClosed = null;
  });

  // What Export PDF prints for cards whose text loses lines (askTextFit)
  const closeTextFit = (value) => dom.textFitModal.close(value);
  for (const id of ['text-fit-close-btn', 'text-fit-cancel-btn']) {
    document.getElementById(id).addEventListener('click', () => closeTextFit(''));
  }
  document.getElementById('text-fit-accept-btn').addEventListener('click', () => closeTextFit('accept'));
  dom.textFitModal.addEventListener('click', (e) => {
    if (e.target === dom.textFitModal) closeTextFit('');
  });
  document.getElementById('text-fit-form').addEventListener('submit', (e) => {
    e.preventDefault();
    if (!dom.textFitShrinkBtn.disabled) closeTextFit('shrink');
  });
  dom.textFitModal.addEventListener('close', () => {
    onTextFitClosed?.(dom.textFitModal.returnValue);
    onTextFitClosed = null;
  });
  initPrintPreview(state);

  dom.clearDeckBtn.addEventListener('click', () => {
    // Not while an import or a language refresh runs: it would put cards back afterwards
    if (isBusy()) return;
    const cleared = state.deck;
    state.deck = [];
    for (const item of cleared) releasePhoto(item.customArtUrl);
    state.textOverrides.clear();
    dom.deckTextarea.value = '';
    renderPreviewGrid();
    setStatus('', 'info');
  });

  // .ydk dropzone & file picker: dimmed while an import or a language refresh runs, when a
  // dropped file is ignored
  dom.ydkDropzone.addEventListener('click', () => {
    if (!isBusy()) dom.ydkFileInput.click();
  });
  dom.ydkFileInput.addEventListener('change', (e) => {
    handleYdkFile(e.target.files?.[0]);
    e.target.value = '';
  });
  dom.ydkDropzone.addEventListener('dragover', (e) => {
    // Always taken, so the drop below can turn a file away while busy instead of the browser
    // opening it
    e.preventDefault();
    if (isBusy()) {
      if (e.dataTransfer) e.dataTransfer.dropEffect = 'none';
      return;
    }
    dom.ydkDropzone.classList.add('dragover');
  });
  dom.ydkDropzone.addEventListener('dragleave', () => {
    dom.ydkDropzone.classList.remove('dragover');
  });
  dom.ydkDropzone.addEventListener('drop', (e) => {
    e.preventDefault();
    dom.ydkDropzone.classList.remove('dragover');
    handleYdkFile(e.dataTransfer?.files?.[0]);
  });

  // Watermark controls
  dom.watermarkMode.addEventListener('change', async (e) => {
    state.watermark.mode = e.target.value;
    await rerenderAllCards();
  });
  dom.watermarkText.addEventListener('input', (e) => {
    state.watermark.text = e.target.value;
    redrawAfterTyping();
  });
  dom.watermarkEffectLogo.addEventListener('change', async (e) => {
    state.watermark.effectLogo = e.target.checked;
    await rerenderAllCards();
  });
  // Edition, set code and passcode of every card: a choice, and its text for Custom text
  for (const name of ['edition', 'setCode', 'passcode']) {
    const choice = dom[`${name}Choice`];
    const custom = dom[`${name}Custom`];
    choice.addEventListener('change', async () => {
      state.cardText[`${name}Choice`] = choice.value;
      custom.hidden = choice.value !== 'custom';
      await rerenderAllCards();
    });
    custom.addEventListener('input', () => {
      state.cardText[`${name}Custom`] = custom.value;
      redrawAfterTyping();
    });
  }

  // Card back controls
  dom.backModePicker.addEventListener('change', (e) => {
    state.back.mode = e.target.value;
    dom.backUploadGroup.hidden = state.back.mode !== 'custom';
  });
  // The image picked last is the back, however long an earlier one takes to decode
  let backPick = 0;
  dom.backFileInput.addEventListener('change', (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const pick = ++backPick;
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      // Drawn from the loaded image from now on (preview and both PDFs), so the URL is let go of
      URL.revokeObjectURL(url);
      // A newer pick replaced this one: nothing has used its image
      if (pick !== backPick) return;
      state.back.customImage = img;
      refreshPrintPreview();
    };
    // Not an image the browser can read: the back stays as it was, an earlier pick included
    img.onerror = () => {
      URL.revokeObjectURL(url);
      if (pick === backPick) setStatus(t(state.lang, 'backImageError'), 'error');
    };
    img.src = url;
  });

  // PDF settings
  dom.pdfFormat.addEventListener('change', (e) => {
    state.pdf.format = e.target.value;
  });
  dom.pdfScale.addEventListener('input', (e) => {
    state.pdf.scale = Number(e.target.value) || 100;
    dom.pdfScaleValue.textContent = `${state.pdf.scale}%`;
  });
  dom.pdfGap.addEventListener('input', (e) => {
    state.pdf.gap = Number(e.target.value) || 0;
    dom.pdfGapValue.textContent = `${state.pdf.gap} mm`;
  });
  dom.pdfCutBorder.addEventListener('input', (e) => {
    state.pdf.cutBorder = Number(e.target.value) || 0;
    dom.pdfCutBorderValue.textContent = `${state.pdf.cutBorder} mm`;
  });
  dom.pdfCropMarks.addEventListener('change', (e) => {
    state.pdf.cropMarks = e.target.checked;
  });
  dom.pdfBleed.addEventListener('change', (e) => {
    state.pdf.bleed = e.target.checked;
    const nextGap = state.pdf.bleed ? 1 : 0;
    state.pdf.gap = nextGap;
    dom.pdfGap.value = String(nextGap);
    dom.pdfGapValue.textContent = `${nextGap} mm`;
  });
  dom.pdfSafetyMargin.addEventListener('change', (e) => {
    state.pdf.safetyMargin = e.target.checked;
  });
  dom.pdfRegistrationMarks.addEventListener('change', (e) => {
    state.pdf.registrationMarks = e.target.checked;
    // Crop marks can end a fraction of a millimetre from a registration mark
    dom.pdfCropMarks.disabled = state.pdf.registrationMarks;
    if (state.pdf.registrationMarks) {
      dom.pdfCropMarks.checked = false;
      state.pdf.cropMarks = false;
    }
  });

  dom.exportPdfBtn.addEventListener('click', async () => {
    if (state.deck.length === 0) {
      setStatus(t(state.lang, 'exportPdfEmpty'), 'warn');
      return;
    }
    // The PDF prints the deck as it is now and saves the settings as they are now, once its
    // download has started, unless a Save, a cut file or a reset started after it
    const snapshot = takeExportSnapshot();
    const order = nextSettingsOrder();
    const viaServer = state.hasPythonBackend;
    // Tiles still waiting for the typing to pause are drawn now, with what the PDF prints
    flushTypedRedraw();
    const { view, pdf, back } = snapshot;
    const pdfOptions = {
      ...pdf,
      backMode: back.mode,
      customBackImage: back.customImage,
      watermark: view.watermark,
    };
    const photoUrls = [];
    pdfExports++;
    // Its progress and how it ends go on the status line unless newer work has taken it since
    const owner = takeStatus();
    let tokenStats = null;
    syncBusyControls();
    try {
      // A PDF started before the Token stats arrived waits for them, for 30 seconds at most
      tokenStats = tokenStatsForExport(owner);
      // Meanwhile, cards whose text loses lines with no choice for it are asked about
      if (!(await settleTextFit(snapshot, viaServer))) {
        writeStatus(owner, t(state.lang, 'fitExportCancelled'), 'info');
        return;
      }
      await tokenStats.done;
      const items = await exportItems(snapshot, photoUrls);
      if (viaServer) {
        const { cols, rows } = computeLayout(pdf);
        writeStatus(
          owner,
          t(state.lang, 'exportingPdf', {
            page: 1,
            total: Math.max(1, Math.ceil(items.reduce((s, d) => s + d.qty, 0) / (cols * rows))),
          }),
          'info'
        );
        await exportDeckViaPythonServer(items, pdfOptions);
      } else {
        await matchingPaints(items);
        await exportDeckToPdf(items, pdfOptions, (page, total) => {
          writeStatus(owner, t(state.lang, 'exportingPdf', { page, total }), 'info');
        });
      }
      writeStatus(owner, t(state.lang, 'exportPdfDone'), 'success');
      saveSettings(snapshot.settings, order);
    } catch (err) {
      console.error(err);
      // Nothing is changed or saved: Export PDF, enabled again, checks again
      const message =
        err instanceof ServerOutdatedError
          ? t(state.lang, 'serverOutdated')
          : err instanceof TextFitCheckError
          ? t(state.lang, 'fitCheckFailed')
          : t(state.lang, 'errorGeneric', { msg: err.message });
      // No PDF was made: said even if newer work has the status line now (CL-Q09)
      reportExportFailure(owner, message);
    } finally {
      // A wait for the Token stats ends with its PDF, cancelled or not
      tokenStats?.end();
      // The PDF's own copies of the photos (see exportItems)
      for (const url of photoUrls) releaseObjectUrl(url);
      pdfExports--;
      // Still unavailable if an import or a language refresh started meanwhile
      syncBusyControls();
    }
  });
  dom.exportCutFileBtn.addEventListener('click', () => {
    downloadCutFile(state.pdf);
    saveSettings(readSettings());
  });
}

async function init() {
  cacheDom();
  applyTranslations();
  bindEvents();
  initAdaptiveFavicon();
  initTheme();
  initSettings((ok) =>
    showToast(t(state.lang, ok ? 'settingsSaved' : 'settingsSaveError'), ok ? 'success' : 'error')
  );
  // The local PDF server is used from the moment it answers, however long the rest takes: an
  // Export PDF clicked after that goes through it, one clicked before goes through the browser
  const backend = detectPythonBackend().then((hasPython) => {
    state.hasPythonBackend = hasPython;
    if (hasPython && dom.downloadLocalLink) {
      dom.downloadLocalLink.hidden = true;
    }
    updateTotalBadge();
  });
  await Promise.all([
    preloadCoreAssets(),
    initCatalog(),
    initEdisonErrata(),
    whenTokenStatsSettled(),
    backend,
  ]);
  updateTotalBadge();
}

document.addEventListener('DOMContentLoaded', init);

