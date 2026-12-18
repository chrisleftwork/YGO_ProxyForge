/**
 * Main Application Controller
 * Manages global state, UI orchestration, i18n updates, live canvas previews, and PDF export.
 */

import { t, SUPPORTED_LANGS } from './i18n.js';
import { parseDeckInput, DeckInputError } from './parser.js';
import {
  MAX_DECK_COPIES,
  DeckStateError,
  randomIds,
  createDeck,
  bumpRevision,
  clearDeck,
  tilesOf,
  tileOf,
  runsOf,
  sectionTotals,
  heldArtworks,
  classifySection,
  checkCapacity,
  appendTiles,
  replaceImported,
  setQuantity,
  removeTile,
  moveTile,
  splitCopy,
  duplicateAdd,
  setTileArtwork,
  snapshotOf,
} from './deck_state.js';
import { projectExchange, toYdk, toYdke, groupRows, ExchangeError, SIZE_ADVISORY } from './deck_exchange.js';
import { loadReference, getReferenceState, onReferenceChange, openSnapshot } from './reference.js';
import { createProjectController, isProjectFile } from './project/controller.js';
import { createSelection, SelectionError } from './selection.js';
import { createSelectionView } from './selection_view.js';
import { settingsDataOf, globalRecordsOf } from './project/bindings.js';
import { attachmentIdOf } from './project/attachments.js';
import { ProjectError } from './project/archive.js';
import { resolveDeckCards, fetchAllArtworks } from './api.js';
import { mapYgoProToRenderModel, compositionSources } from './model.js';
import { isBlankToken, createBlankTokenCardJson, mapBlankTokenToRenderModel } from './blank_token.js';
import { isCustomCard, createCustomCardJson, creatorTypeOf, mapCustomCardToRenderModel, CUSTOM_CARD_TYPES } from './custom_card.js';
import { initCatalog } from './catalog.js';
import { initEdisonErrata, getEdisonErrataOverride } from './errata.js';
import { initTokenStats, needsTokenStats, refetchTokenStats } from './tokens.js';
import {
  preloadCoreAssets,
  initAdaptiveFavicon,
  releaseObjectUrl,
  ASSET_MODE_STANDARD,
  ASSET_MODE_LOSSLESS,
  AssetSourceError,
  retryAssetSources,
  sourceGeneration,
} from './assets.js';
import {
  CARD_WIDTH,
  CARD_HEIGHT,
  prepareCard,
  measureCardText,
  textFitLayouts,
  fitApproval,
  fitApprovalLayout,
  fitApprovals,
} from './renderer.js';
import {
  initCardEditDialog,
  openCardEditDialog,
  refreshCardEditDialog,
  refreshCardEditAssets,
  applyCardEdits,
  applyCardText,
  editKeyOf,
} from './card_edit.js';
import { initArtChooser, openArtChooser } from './art_chooser.js';
import { initDuplicateDialog, openDuplicateDialog } from './duplicate_card.js';
import { computeLayout, downloadCutFile, createBrowserPdfAdapter, jobRequirements } from './pdf.js';
import { createPdfJobController, createPdfJobPanel } from './pdf_job.js';
import {
  detectLocalBackend,
  requestServerPdf,
  measureTextViaPythonServer,
  ServerOutdatedError,
  TextFitCheckError,
} from './pdf_server.js';
import { initPrintPreview, refreshPrintPreview } from './print_preview.js';
import { initTheme } from './theme.js';
import { initSettings, nextSettingsOrder, readSettings, saveSettings, syncResetButtons } from './settings.js';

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
    // The picked file itself: a PDF job prints these bytes (C04: no page URL is read later)
    customFile: null,
    // The winning pick's original bytes and their attachment ID, for Save Project (P13)
    original: null,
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
  // The tiles of the committed deck (see deckDoc), Main's then Extra's then Side's, each
  // { uid, tileId, section, qty, editKey, artLinkId, copyIds, cardJson, artIndex, customArtUrl,
  // model, canvas, … }: qty is its number of copies and editKey its edit group (see applyDoc)
  deck: [],
  // Edit group ID -> the model fields the user edited ({ name, desc, attribute, level, linkArrows,
  // ... }, only those that differ from the generated model); applies to every copy of that group
  textOverrides: new CardEdits(),
  // Shared replacements and historical choices, keyed like the other edits. The tile's catalog
  // art is independent of these values.
  photosByGroup: new Map(),
  errataByGroup: new Map(),
  // The generator type of a custom card is shared as well; artwork and placement belong to tiles.
  customTypesByGroup: new Map(),
  // An import or a language refresh is running (see syncBusyControls)
  isLoading: false,
  hasPythonBackend: false,
  // The card images requested: Lo-Fi ('standard') or Hi-Fi ('lossless', see setAssetMode). Every
  // page starts in Lo-Fi; a saved Hi-Fi is selected by the saved settings (see initSettings), and
  // each card then tries its own Hi-Fi files, whatever is installed (C04 v1)
  assetMode: ASSET_MODE_STANDARD,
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
// The PDF job is waiting for the user's choice (see createPdfJobPanel): no spinner, no overlay
let pdfPaused = false;
// The PDF job controller and its panel (see bindEvents)
let pdfJobs = null;
let pdfPanel = null;
// How a language refresh that ended while an import ran went ({ error, untranslated }, see
// lookUpTranslations): the import reports it when it ends, whichever way (see runImport)
let refreshOutcome = null;

// Blank Tokens and custom cards are made in the app: they have no online data, and only Clear
// removes them
const isMadeHere = (cardJson) => isBlankToken(cardJson) || isCustomCard(cardJson);

// ---------------------------------------------------------------------------------------------
// The committed deck (C01, see js/deck_state.js): one document, replaced whole by each change.
// state.deck is its tiles' runtime items, in the same order (see applyDoc).

let deckDoc = createDeck();
// New IDs never repeat one the live deck already holds, a reopened project's IDs included (P13):
// random IDs, checked against a set of the deck's IDs that is rebuilt once per committed revision
const deckIds = (() => {
  const base = randomIds();
  let seen = { doc: null, ids: null };
  const taken = () => {
    if (seen.doc !== deckDoc) {
      const ids = new Set();
      for (const c of deckDoc.copies) ids.add(c.copyId).add(c.tileId).add(c.editGroupId).add(c.artLinkId);
      for (const g of Object.keys(deckDoc.editGroups)) ids.add(g);
      seen = { doc: deckDoc, ids };
    }
    return seen.ids;
  };
  const fresh = (make) => () => {
    for (;;) {
      const id = make();
      if (!taken().has(id)) return taken().add(id), id;
    }
  };
  return { copy: fresh(base.copy), tile: fresh(base.tile), group: fresh(base.group), link: fresh(base.link) };
})();
// Tile ID -> the tile's runtime item (canvas, card data, model…)
const tilesById = new Map();

// A catalog card that is a Token by its own type or frame (the check js/tokens.js makes)
const isCatalogToken = (cardJson) =>
  (cardJson?.frameType || '').toLowerCase() === 'token' || (cardJson?.type || '').toLowerCase() === 'token';

/** The origin of a card (C01 kind), decided when it is added and never changed by edits. */
function kindOf(cardJson) {
  if (isBlankToken(cardJson)) return cardJson.blankToken === 'nonmonster' ? 'blankNonMonsterToken' : 'blankMonsterToken';
  if (isCustomCard(cardJson)) return 'custom';
  return isCatalogToken(cardJson) ? 'catalogToken' : 'catalog';
}

/** The stable ID of a catalog card's artwork at `index` (counted from 0), or null. */
function artworkIdAt(cardJson, index) {
  const id = cardJson?.card_images?.[index]?.id;
  return id === undefined || id === null ? null : String(id);
}

/** Where the artwork with `artworkId` is in a card's artworks now, or -1. */
function artIndexOfId(cardJson, artworkId) {
  if (artworkId === null) return -1;
  return (cardJson?.card_images ?? []).findIndex((img) => String(img?.id) === artworkId);
}

/** The section a card added now goes to (see classifySection): its own, else by its type. */
function sectionFor(cardJson, explicit, destination) {
  return classifySection({ explicit, type: cardJson?.type, frameType: cardJson?.frameType }, destination);
}

/**
 * The section of a card made here (creator, blank Token): its creator type decides it like a
 * catalog frame (a custom Fusion, Synchro, Dark Synchro, Xyz, Link, Skill or Pendulum hybrid goes to
 * Extra), else the header's Main/Side destination. Never a decorative frame style.
 */
function sectionForMadeHere(item, destination) {
  const frameType = item.cardJson?.customCard ?? item.model?.frameType ?? item.cardJson?.frameType;
  return classifySection({ explicit: null, type: item.cardJson?.type, frameType }, destination);
}

// The Main / Side destination chosen in the header for additions that are not Extra Deck cards
function currentDestination() {
  return dom.destinationPicker?.querySelector('input:checked')?.value === 'side' ? 'side' : 'main';
}

/** A tile's runtime item, before it is in the deck: what it draws and its controls. */
function newItem(fields) {
  return {
    uid: uidCounter++,
    tileId: null,
    section: 'main',
    qty: 1,
    artIndex: 0,
    useEdisonErrata: null,
    customArtUrl: null,
    model: null,
    canvas: null,
    errataBtn: null,
    ...fields,
  };
}

/** The deck's copies by section: { main, extra, side, total }. */
const deckTotals = () => sectionTotals(deckDoc);

/**
 * Makes `next` the committed deck: the one place the deck changes. Every tile of it gets its
 * runtime item (an existing one, or the one given in `added` by tile ID), with its section,
 * number of copies, edit group and artwork link; items of tiles no longer there leave the deck
 * (their draws end, and groups no longer retained release their photos). The cards area, the counts and the print preview
 * follow. Tiles are not drawn here: the caller draws the new ones.
 */
function applyDoc(next, added = new Map()) {
  deckDoc = next;
  const tiles = tilesOf(next);
  const live = new Set(tiles.map((tile) => tile.tileId));
  const gone = [...tilesById].filter(([tileId]) => !live.has(tileId));
  for (const [tileId] of gone) tilesById.delete(tileId);
  state.deck = tiles.map((tile) => {
    const item = tilesById.get(tile.tileId) ?? added.get(tile.tileId);
    if (!item) throw new Error(`No item for tile ${tile.tileId}`);
    tilesById.set(tile.tileId, item);
    item.tileId = tile.tileId;
    item.section = tile.section;
    item.qty = tile.qty;
    item.copyIds = tile.copyIds;
    item.editKey = tile.editGroupId;
    item.artLinkId = tile.artLinkId;
    item.artworkId = tile.artworkId;
    if (isCustomCard(item.cardJson)) {
      const type = state.customTypesByGroup.get(item.editKey) ?? item.cardJson.customCard;
      state.customTypesByGroup.set(item.editKey, type);
      if (item.cardJson.customCard !== type) item.cardJson = { ...item.cardJson, customCard: type };
    }
    if (added.has(tile.tileId) && item.customArtUrl && !state.photosByGroup.has(item.editKey)) {
      state.photosByGroup.set(item.editKey, item.customArtUrl);
    }
    if (added.has(tile.tileId) && item.useEdisonErrata != null && !state.errataByGroup.has(item.editKey)) {
      state.errataByGroup.set(item.editKey, item.useEdisonErrata);
    }
    item.customArtUrl = state.photosByGroup.get(item.editKey) ?? null;
    item.useEdisonErrata = state.errataByGroup.get(item.editKey) ?? null;
    return item;
  });
  // Edits of a group the deck no longer holds (a detached split group removed, replaced or shrunk
  // away) go with it; groups that keep a default sharing key stay, as does a split being edited
  for (const key of [...state.textOverrides.keys()]) {
    if (!Object.hasOwn(next.editGroups, key) && key !== pendingSplit?.editGroupId) state.textOverrides.delete(key);
  }
  for (const [, item] of gone) {
    leaveDeck(item);
    item.cardEl?.remove();
  }
  for (const [key, photo] of state.photosByGroup) {
    if (Object.hasOwn(next.editGroups, key)) continue;
    state.photosByGroup.delete(key);
    releasePhoto(photo);
  }
  for (const key of state.errataByGroup.keys()) {
    if (!Object.hasOwn(next.editGroups, key)) state.errataByGroup.delete(key);
  }
  for (const key of state.customTypesByGroup.keys()) {
    if (!Object.hasOwn(next.editGroups, key)) state.customTypesByGroup.delete(key);
  }
  syncGrid();
  updateTotalBadge();
}

/**
 * A change of the deck's content that its rows do not show (edits saved, a photo, an errata
 * choice, a custom card's artwork): the deck takes its next revision, so a PDF or an exchange
 * reviewed before it is out of date.
 */
function touchDeck() {
  deckDoc = bumpRevision(deckDoc);
  syncSelection();
}

// Format and Banlist (P03, X03): the pair and per-tile markers for the card view only (never
// drawn, printed or exchanged)
let selection = null;
let selectionView = null;

/** Hands the committed deck and the tiles' marker slots to the selection (P03); idempotent. */
function syncSelection() {
  if (!selection) return;
  selection.deckChanged(deckDoc);
  selectionView?.syncTiles(
    state.deck.map((it) => ({
      tileId: it.tileId,
      slot: it.markerSlot,
      name: it.model?.name ?? it.cardJson?.name ?? '',
      sectionName: sectionName(it.section),
    }))
  );
}

const SECTION_KEYS = { main: 'sectionMain', extra: 'sectionExtra', side: 'sectionSide' };
const sectionName = (section) => t(state.lang, SECTION_KEYS[section]);

// The heading of each section in the cards area (see syncGrid)
const sectionHeads = {};

function sectionHead(section) {
  if (!sectionHeads[section]) {
    const head = document.createElement('h2');
    head.className = 'deck-section-heading';
    head.dataset.section = section;
    head.tabIndex = -1;
    sectionHeads[section] = head;
  }
  return sectionHeads[section];
}

/**
 * Puts the cards area in the deck's order: each section that has cards under its heading, with
 * its count of copies. Tiles already shown keep their element (and canvas); only the elements
 * out of place move.
 */
function syncGrid() {
  const totals = deckTotals();
  // Copies per edit group, counted once for every tile's ✂ (see syncTileControls)
  const groupCopies = new Map();
  for (const item of state.deck) groupCopies.set(item.editKey, (groupCopies.get(item.editKey) ?? 0) + item.qty);
  const wanted = [];
  for (const section of ['main', 'extra', 'side']) {
    const items = state.deck.filter((item) => item.section === section);
    const head = sectionHead(section);
    if (items.length === 0) continue;
    head.textContent = t(state.lang, 'sectionHeading', { section: sectionName(section), count: totals[section] });
    wanted.push(head);
    items.forEach((item, i) => {
      if (!item.cardEl) item.cardEl = createCardElement(item);
      syncTileControls(item, { tile: i + 1, tiles: items.length, groupCopies: groupCopies.get(item.editKey) ?? 0 });
      wanted.push(item.cardEl);
    });
  }
  const grid = dom.previewGrid;
  let at = grid.firstChild;
  for (const node of wanted) {
    if (node === at) {
      at = at.nextSibling;
      continue;
    }
    grid.insertBefore(node, at);
  }
  while (at) {
    const next = at.nextSibling;
    at.remove();
    at = next;
  }
  syncSelection();
}

/**
 * The copies of each run of the deck in order, for the print preview: a tile's item, or a view
 * of it with the run's own quantity when its copies are not all next to each other.
 */
function deckRuns() {
  return runsOf(deckDoc).map((run) => {
    const item = tilesById.get(run.tileId);
    return run.copyIds.length === item.qty ? item : Object.create(item, { qty: { value: run.copyIds.length } });
  });
}

// What the print preview reads (see initPrintPreview): the deck as runs of copies in order
const previewState = {
  get deck() {
    return deckRuns();
  },
  get pdf() {
    return state.pdf;
  },
  get back() {
    return state.back;
  },
  get lang() {
    return state.lang;
  },
  get assetMode() {
    return state.assetMode;
  },
};

/** How many copies share a tile's edits, in all sections: { copies, tiles }. */
function editScopeOf(item) {
  const key = item.editKey;
  const tiles = state.deck.filter((d) => d.editKey === key);
  return { copies: tiles.reduce((sum, d) => sum + d.qty, 0), tiles: tiles.length };
}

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
  dom.pdfJob = {
    section: document.getElementById('pdf-job'),
    heading: document.getElementById('pdf-job-heading'),
    status: document.getElementById('pdf-job-status'),
    panel: document.getElementById('pdf-job-panel'),
    list: document.getElementById('pdf-job-disclosure'),
    note: document.getElementById('pdf-job-note'),
    exportButton: dom.exportPdfBtn,
    buttons: {
      retry: document.getElementById('pdf-job-retry'),
      allStandard: document.getElementById('pdf-job-all-standard'),
      mixed: document.getElementById('pdf-job-mixed'),
      approve: document.getElementById('pdf-job-approve'),
      decline: document.getElementById('pdf-job-decline'),
      cancel: document.getElementById('pdf-job-cancel'),
    },
  };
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
  dom.assetModeGroup = document.getElementById('asset-mode-group');
  dom.assetModeSwitch = document.getElementById('asset-mode-switch');
  dom.assetModeHelp = document.getElementById('asset-mode-help');

  dom.replaceConfirmModal = document.getElementById('replace-confirm-modal');
  dom.replaceConfirmCounts = document.getElementById('replace-confirm-counts');
  dom.cardEditModal = document.getElementById('card-edit-modal');
  dom.textFitModal = document.getElementById('text-fit-modal');
  dom.textFitTitle = document.getElementById('text-fit-title');
  dom.textFitHint = document.getElementById('text-fit-hint');
  dom.textFitList = document.getElementById('text-fit-list');
  dom.textFitShrinkBtn = document.getElementById('text-fit-shrink-btn');

  dom.destinationPicker = document.getElementById('destination-picker');
  dom.viewSwitch = document.getElementById('view-switch');
  dom.deckInputHint = document.getElementById('deck-input-hint');
  // The pinned part of the header (its height sets the focus scroll margin on desktop)
  dom.previewToolbar = document.querySelector('.toolbar-actions') ?? document.querySelector('.preview-toolbar');
  dom.sectionCounts = document.getElementById('section-counts');
  dom.deckAnnouncer = document.getElementById('deck-announcer');
  dom.duplicateAddBtn = document.getElementById('duplicate-add-btn');
  dom.moveModal = document.getElementById('move-modal');
  dom.moveTitle = document.getElementById('move-title');
  dom.moveTargets = document.getElementById('move-targets');
  dom.movePartGroup = document.getElementById('move-part-group');
  dom.movePartOne = document.getElementById('move-part-one');
  dom.movePartAll = document.getElementById('move-part-all');
  dom.movePartOneLabel = document.getElementById('move-part-one-label');
  dom.movePartAllLabel = document.getElementById('move-part-all-label');
  dom.exchangeYdkBtn = document.getElementById('exchange-ydk-btn');
  dom.exchangeYdkeBtn = document.getElementById('exchange-ydke-btn');
  dom.exchangeModal = document.getElementById('exchange-modal');
  dom.exchangeTitle = document.getElementById('exchange-title');
  dom.exchangeNotice = document.getElementById('exchange-notice');
  dom.exchangeSummary = document.getElementById('exchange-summary');
  dom.exchangeAdvisories = document.getElementById('exchange-advisories');
  dom.exchangeRows = document.getElementById('exchange-rows');
  dom.exchangeCancel = document.getElementById('exchange-cancel-btn');
  dom.exchangeSave = document.getElementById('exchange-save-btn');
  dom.exchangeProceed = document.getElementById('exchange-proceed-btn');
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
  pdfPanel?.retranslate();

  // The load shortcut of this computer: ⌘ Return on a Mac, Ctrl+Enter elsewhere
  if (dom.deckInputHint) {
    dom.deckInputHint.textContent = t(lang, isMacPlatform() ? 'deckShortcutHintMac' : 'deckShortcutHintOther');
  }
  // A button at work keeps saying so, in the new language
  syncBusyLabels();
  selectionView?.retranslate();
  if (dom.previewGrid) syncGrid();
  updateTotalBadge();
}

/** Whether this is a Mac (or an iPad or iPhone), whose shortcuts use ⌘ rather than Ctrl. */
function isMacPlatform() {
  const platform = navigator.userAgentData?.platform || navigator.platform || '';
  return /mac|iphone|ipad|ipod/i.test(platform);
}

// The kind of message on the status line ('info', 'success', 'warn' or 'error')
let statusType = 'info';
// The graver of two kinds of message: an error above a warning above the rest
const STATUS_GRAVITY = ['info', 'success', 'warn', 'error'];
const graver = (a, b) => (STATUS_GRAVITY.indexOf(b) > STATUS_GRAVITY.indexOf(a) ? b : a);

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

/**
 * Writes the status line for the work that took it as `owner`, if that work still has it. The
 * messages that must be seen on that line stay after what it writes (see noticeLine).
 */
function writeStatus(owner, message, type = 'info') {
  // What an import says last, kept even when newer work has taken its line (see runImport)
  if (owner !== null && owner === importLine) importResult = { message, type };
  if (owner !== statusOwner) return false;
  if (owner === noticeLine) setStatus(`${message} ${notices.text}`.trim(), graver(type, notices.type));
  else setStatus(message, type);
  return true;
}

// A PDF that fails says so even when newer work has the status line (CL-Q09). Such messages stay on the status
// line until newer work takes it: noticeLine is that line (an owner, see takeStatus) and notices
// what it shows after its own work's message, so that what ends later (a language refresh, an
// import, a Token stats refetch) is said after them, with the graver kind, rather than replacing
// them. messagesDuringImport are the ones an import running then says after its own message, as
// { key, args, type }: put in words when they are first shown, in the language chosen then.
let noticeLine = null;
let notices = { text: '', type: 'info' };
let messagesDuringImport = [];
// The line an import running took, and what it said there last (see writeStatus)
let importLine = null;
let importResult = null;

/**
 * Adds messages ({ text, type }) after the messages that must be seen on their line (see
 * noticeLine), the line of the work that has it now becoming theirs if it is not yet.
 */
function addNotices(list) {
  if (list.length === 0) return;
  if (noticeLine !== statusOwner) {
    noticeLine = statusOwner;
    notices = { text: '', type: 'info' };
  }
  const text = list.map((m) => m.text).join(' ');
  const type = list.reduce((kind, m) => graver(kind, m.type), 'info');
  notices = { text: `${notices.text} ${text}`.trim(), type: graver(notices.type, type) };
  setStatus(`${dom.statusMessage.textContent} ${text}`.trim(), graver(statusType, type));
}

/**
 * Shows a message that must be seen (`key` and `args`, see t), whoever has the status line now:
 * on the line of the work that took it as `owner` while that work still has it; after an import
 * that is running, when it ends; after the messages that must be seen already on the line; else
 * on a line of its own. Each is said once, in the language chosen when it is first shown.
 */
function reportAlways(owner, key, args, type) {
  if (importing && owner !== statusOwner) {
    messagesDuringImport.push({ key, args, type });
    return;
  }
  const text = t(state.lang, key, args);
  if ((owner !== null && owner === statusOwner) || statusOwner !== noticeLine) {
    // On the work's own line, in place of its progress, else on a line of its own
    if (owner === null || owner !== statusOwner) takeStatus();
    noticeLine = statusOwner;
    notices = { text, type };
    setStatus(text, type);
    return;
  }
  addNotices([{ text, type }]);
}

/** Shows the error of a PDF that failed, whoever has the status line now (see reportAlways) */
function reportExportFailure(owner, key, args) {
  reportAlways(owner, key, args, 'error');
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
 * language refresh runs, until both have ended. Import entry points also wait for a split draft,
 * including its asynchronous photo and editor preparation. The language picker stays available.
 * Export PDF is also unavailable while it makes a PDF. See syncBusyLabels for what they say meanwhile.
 */
function syncBusyControls() {
  const busy = isBusy();
  const importBlocked = busy || pendingSplit !== null;
  state.isLoading = busy;
  dom.loadDeckBtn.disabled = importBlocked;
  dom.clearDeckBtn.disabled = busy;
  dom.exportPdfBtn.disabled = busy || pdfExports > 0 || state.deck.length === 0;
  syncExchangeButtons();
  dom.ydkFileInput.disabled = importBlocked;
  dom.ydkDropzone.classList.toggle('is-busy', importBlocked);
  dom.ydkDropzone.setAttribute('aria-disabled', String(importBlocked));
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
  const exporting = pdfExports > 0 && !pdfPaused;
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

// Both exchanges need a deck, and none while an import or a language refresh runs
function syncExchangeButtons() {
  const off = state.deck.length === 0 || isBusy();
  if (dom.exchangeYdkBtn) dom.exchangeYdkBtn.disabled = off;
  if (dom.exchangeYdkeBtn) dom.exchangeYdkeBtn.disabled = off;
}

function updateTotalBadge() {
  const totals = deckTotals();
  const totalCopies = totals.total;
  dom.totalCardsBadge.textContent = t(state.lang, 'totalCardsBadge', { count: totalCopies });
  if (dom.sectionCounts) {
    dom.sectionCounts.textContent = t(state.lang, 'sectionCounts', totals);
  }
  dom.previewEmpty.hidden = state.deck.length > 0;
  dom.exportPdfBtn.disabled = state.deck.length === 0 || isBusy() || pdfExports > 0;
  syncExchangeButtons();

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
  // The chosen artwork by its ID: where it is now, even if the card's artworks came in another order
  const at = artIndexOfId(item.cardJson, item.artworkId ?? null);
  if (at >= 0) item.artIndex = at;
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
  applyCardEdits(model, input.edits, view.lang, { magicWording: view.useMagicWording });
  applyCardText(model, view.cardText, input.edits);
  return { base, model };
}

// What a tile shows once a model is drawn on it with a watermark, in Lo-Fi or Hi-Fi images (see
// item.painted)
function paintKey(model, watermark, assetMode) {
  return JSON.stringify([model, watermark, assetMode]);
}

/**
 * Rebuilds CardRenderModel for an item (preserving customArtUrl if set) and re-renders its canvas.
 * item.paintPlan says what this draw paints, once it knows (see drawDeckItem).
 */
function renderDeckItem(item, { qualityOnly = false } = {}) {
  if (qualityOnly) item.qualityRefreshing = true;
  return drawDeckItem(item, qualityOnly);
}

/**
 * Only the draw of a tile started last sets its model and paints it: an earlier one that ends
 * later leaves the tile alone, and so does any draw once the tile has left the deck. The tile shows
 * its last card, whole, until the new one is drawn in one go. item.painted records what it shows.
 * A draw settles once the tile's latest draw has ended, or the tile has left the deck (see
 * leaveDeck): whatever waits for an earlier draw (an import, a language refresh) waits for the
 * tile as it is shown, no less and no more. A replaced draw stops waiting for its own images then,
 * so an image only it asked for holds nothing up.
 */
async function drawDeckItem(item, qualityOnly) {
  const draw = (item.draws ?? 0) + 1;
  item.draws = draw;
  const isLatest = () => draw === item.draws;
  // Settles once the tile's latest draw has ended; the draws under way meanwhile share it
  const drawn = (item.drawn ??= settler());
  // What this draw paints, once its model is built: { key, done }, done settling once the tile
  // shows it or the draw has ended without it; null when it paints nothing
  let plan;
  item.paintPlan = new Promise((resolve) => {
    plan = resolve;
  });
  try {
    await paintTile(item, isLatest, plan, drawn.promise, qualityOnly);
  } finally {
    plan(null);
    if (isLatest()) {
      // The tile's latest draw has ended, whether it painted or not (see tileShowsMode)
      item.drawEnded = draw;
      item.qualityRefreshing = false;
      drawn.settle();
      if (item.drawn === drawn) item.drawn = null;
      // A print preview that waits for this tile looks again, even if it painted nothing
      if (tilesById.get(item.tileId) === item) refreshPrintPreview();
    }
  }
  // Replaced meanwhile: settles with the draw that replaced it
  await drawn.promise;
}

// A promise and the function that settles it
function settler() {
  let settle;
  const promise = new Promise((resolve) => {
    settle = resolve;
  });
  return { promise, settle };
}

/** A tile that has left the deck (removed, cleared or replaced): its draws wait for nothing more */
function leaveDeck(item) {
  item.drawn?.settle();
}

async function paintTile(item, isLatest, plan, replaced, qualityOnly) {
  syncCardErrataButton(item);
  const view = cardView();
  // Taken before anything is waited for: the draw keeps to the images chosen when it started
  const assetMode = state.assetMode;
  const { base, model } = await buildModel(tileInput(item), view);
  const current = () => isLatest() && tilesById.get(item.tileId) === item;
  if (!current()) return;
  const modelChanged =
    !qualityOnly ||
    JSON.stringify(item.baseModel) !== JSON.stringify(base) ||
    JSON.stringify(item.model) !== JSON.stringify(model);
  // Keep the generated model so the edit dialog can diff against it and restore it
  item.baseModel = base;
  item.model = model;
  selectionView?.updateTileName(item.tileId, model.name ?? item.cardJson?.name ?? '');
  syncQuantityLabel(item);
  // An open edit dialog for this card catches up with the new base (late Token stats, language)
  if (modelChanged) refreshCardEditDialog(item);
  syncCardEditButtons(item);
  const fitChecked = syncTextFitWarning(item, model);
  if (item.canvas) {
    const key = paintKey(model, view.watermark, assetMode);
    let painted;
    plan({ key, done: new Promise((resolve) => (painted = resolve)) });
    try {
      let paint;
      const generations = compositionSources(model, view.watermark).map((id) => [id, sourceGeneration(id)]);
      const restartIfRetired = () => {
        if (generations.every(([id, generation]) => sourceGeneration(id) === generation)) return false;
        if (current()) {
          renderDeckItem(item, { qualityOnly: true }).catch((err) => console.error(err));
          refreshPrintPreview();
        }
        return true;
      };
      // A Hi-Fi file that fails is replaced by its own Lo-Fi file on this card only (C04 view)
      const prepared = prepareCard(model, view.watermark, assetMode, { policy: 'view' });
      // What it gives once the draw has stopped waiting for it is not used (see drawDeckItem)
      prepared.catch(() => {});
      try {
        paint = await Promise.race([prepared, replaced]);
      } catch (err) {
        if (!current() || restartIfRetired()) return;
        if (!(err instanceof AssetSourceError)) throw err;
        // A source the card needs has no usable file: the tile is not ready and shows no earlier
        // picture as if it were this card. Only the latest draw of a tile still in the deck says
        // so: a draw replaced since, or a tile removed, was left behind
        showTileUnavailable(item, err.results ?? []);
        return;
      }
      if (!paint || !current() || restartIfRetired()) return;
      // The picture and what it was drawn from change together
      paint(item.canvas);
      // The C04 result of every source drawn (js/renderer.js names them `results`)
      const sources = paint.results ?? [];
      const degraded = sources.some((s) => s.failures.length > 0);
      // A tile drawn with a Lo-Fi stand-in is never taken for the Hi-Fi card
      item.painted = degraded ? `${key}#degraded` : key;
      item.paintedMode = assetMode;
      syncTileQuality(item, sources, false);
      // The count says which artwork the tile shows now
      syncArtLabel(item, model.artIndex ?? item.artIndex);
    } finally {
      painted();
    }
  } else {
    syncArtLabel(item, model.artIndex ?? item.artIndex);
  }
  await fitChecked;
  if (current()) refreshPrintPreview();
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
  syncTileQuality(item);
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

/**
 * Whether a tile can go on a print preview sheet drawn in `assetMode`: it shows that mode, or no
 * draw of it is under way that would (one whose latest draw has ended without painting). A tile
 * not drawn yet goes on blank while its first draw is under way, as the sheets fill in with the
 * tiles, except while the sheets change to other card images (`changing`): no sheet is drawn with
 * a blank card then. Until every tile can, the print preview keeps its last sheets.
 */
function tileShowsMode(item, assetMode, changing = false) {
  if (item.qualityRefreshing) return false;
  if (item.paintedMode === assetMode || item.drawEnded === item.draws) return true;
  return item.paintedMode === undefined && !changing;
}

/**
 * Draws the cards with Lo-Fi ('standard') or Hi-Fi ('lossless') images: the tiles, the open edit
 * dialog and the print preview, each keeping its last whole picture until the new one is ready.
 * The deck, its quantities, edits, photos and linked artworks, the scroll position and the view
 * stay as they are. Hi-Fi only while the lossless pack is available. Each draw keeps the mode it
 * started with and only the latest draw paints, so of quick switches the last one wins.
 */
function setAssetMode(mode) {
  const next = mode === ASSET_MODE_LOSSLESS ? ASSET_MODE_LOSSLESS : ASSET_MODE_STANDARD;
  if (dom.assetModeSwitch) dom.assetModeSwitch.checked = next === ASSET_MODE_LOSSLESS;
  if (next === state.assetMode) return;
  state.assetMode = next;
  rerenderAllCards().catch((err) => console.error(err));
  refreshCardEditAssets();
  refreshPrintPreview();
}

// ---------------------------------------------------------------------------------------------
// Card image quality on each tile (C04 v1): a Hi-Fi file that fails is replaced by its own Lo-Fi
// file on the cards that use it, with a warning and Retry beside the card; a source with no usable
// file leaves the card unavailable, never drawn without it.

// The tile part each source role names in a warning
const QUALITY_PART_KEYS = {
  frame: 'qualityPartFrame',
  donor: 'qualityPartLinkRating',
  attribute: 'qualityPartAttribute',
  stars: 'qualityPartStars',
  icon: 'qualityPartIcon',
  logo: 'qualityPartLogo',
  marker: 'qualityPartLinkMarker',
  digit: 'qualityPartLinkRating',
  border: 'qualityPartBorder',
};

/** The parts of a card named by results (role and all), in the interface language, as a list. */
function qualityParts(results) {
  const names = [...new Set(results.map((r) => t(state.lang, QUALITY_PART_KEYS[r.role] ?? 'qualityPartFrame')))];
  try {
    return new Intl.ListFormat(state.lang, { type: 'conjunction' }).format(names);
  } catch {
    return names.join(', ');
  }
}

/**
 * Writes a tile's quality warning and Retry from the results of what it shows (sources, see
 * prepareCard), or from item.quality when sources is left out (a language change). A tile with no
 * failed source shows neither; focus on a Retry that goes away moves to the tile's Edit button.
 */
function syncTileQuality(item, sources = item.quality?.sources ?? [], unavailable = item.quality?.unavailable) {
  item.quality = { sources, unavailable: !!unavailable };
  if (!item.qualityWarning) return;
  const failed = sources.filter((s) => s.failures.length > 0);
  const unusable = failed.filter((s) => s.drawn === null);
  const show = failed.length > 0 || !!unavailable;
  if (show) {
    const key = unavailable ? 'qualityTileUnavailable' : 'qualityTileFallback';
    item.qualityText.textContent = t(state.lang, key, { parts: qualityParts(unavailable ? unusable : failed) });
    const tiles = state.deck.filter((d) => d.section === item.section);
    item.qualityRetry.textContent = t(state.lang, 'qualityRetry');
    item.qualityRetry.setAttribute(
      'aria-label',
      t(state.lang, 'qualityRetryName', {
        name: item.model?.name ?? item.cardJson?.name ?? '',
        section: sectionName(item.section),
        position: tiles.indexOf(item) + 1,
      })
    );
  }
  const hadFocus = document.activeElement === item.qualityRetry;
  item.qualityWarning.hidden = !show;
  item.canvas?.closest('.proxy-card-item')?.classList.toggle('is-unavailable', !!unavailable);
  if (!show && hadFocus) (item.editBtn ?? item.qtyInput)?.focus();
}

/**
 * The tile cannot be drawn: a source it needs has no usable file (results say which). It shows a
 * plain placeholder, never an earlier picture, and is not ready for the print preview or a PDF.
 */
function showTileUnavailable(item, results) {
  const canvas = item.canvas;
  canvas.width = CARD_WIDTH;
  canvas.height = CARD_HEIGHT;
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#2b2b2b';
  ctx.fillRect(0, 0, CARD_WIDTH, CARD_HEIGHT);
  item.painted = null;
  item.paintedMode = undefined;
  syncTileQuality(item, results, true);
  refreshPrintPreview();
}

/** Whether a tile cannot be drawn at all (see showTileUnavailable): the print preview says so. */
function tileBlocked(item) {
  return !!item.quality?.unavailable;
}

/**
 * Retry on a tile: its failed sources are read again from the network (see retryAssetSources),
 * then every card still using one of them is drawn again, once, with the editor and print preview.
 * Warnings clear only when those fresh draws succeed.
 */
function retryTileSources(item) {
  if (!state.deck.includes(item)) return;
  const ids = [...new Set((item.quality?.sources ?? []).filter((s) => s.failures.length > 0).map((s) => s.assetId))];
  if (ids.length === 0) return;
  retryAssetSources(ids);
  refreshQualitySubscribers(ids);
  refreshCardEditAssets();
}

/** Redraws the current tile and sheet subscribers of sources already invalidated by Retry. */
function refreshQualitySubscribers(assetIds) {
  const ids = new Set(assetIds);
  if (ids.size === 0) return;
  const users = state.deck.filter((item) => {
    const sources = item.quality?.sources ?? [];
    return sources.some((source) => ids.has(source.assetId)) ||
      (item.model && compositionSources(item.model, state.watermark).some((id) => ids.has(id)));
  });
  Promise.all(users.map((item) => renderDeckItem(item, { qualityOnly: true }))).catch((err) => console.error(err));
  refreshPrintPreview();
}

/** A view (editor or print preview) reports a source problem it handles itself: logged only. */
function viewSourceProblem(err) {
  console.warn('[Assets] Source unavailable in a view:', err);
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
 * since is still printed. The card images (assetMode, Lo-Fi or Hi-Fi) are kept apart from the
 * sidebar's card settings (view): switching them changes no card's text or its fit (see
 * isTileUnchanged), only the images the PDF prints.
 */
function takeExportSnapshot() {
  const deck = snapshotOf(deckDoc);
  // One photo read per tile, shared by its runs
  const photos = new Map();
  const photoOf = (item) => {
    if (!photos.has(item)) {
      const photo = readPhoto(item);
      // Waited for when the PDF job seals its cards (Export PDF): unread if the export ends first
      photo.catch(() => {});
      photos.set(item, photo);
    }
    return photos.get(item);
  };
  return {
    settings: readSettings(),
    assetMode: state.assetMode,
    view: cardView(),
    pdf: { ...state.pdf },
    back: { ...state.back },
    // The committed deck it prints (C01): its instance, revision and copies in order
    deck,
    // The copies in order, as runs of one tile each (see runsOf), with that tile's card as it is now
    tiles: runsOf(deck).map((run) => {
      const item = tilesById.get(run.tileId);
      const key = editKeyOf(item);
      const revision = state.textOverrides.revision(key);
      return {
        item,
        qty: run.copyIds.length,
        copyIds: run.copyIds,
        section: run.section,
        input: tileInput(item),
        key,
        revision,
        photo: photoOf(item),
      };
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
  const model = applyCardText(
    applyCardEdits({ ...base }, edits, state.lang, { magicWording: state.useMagicWording }),
    state.cardText,
    edits
  );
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
    if (item) openOtherEditor(item);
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
 * Commits a change made by `change(doc)` (a deck_state transition giving { doc, … }), with the
 * runtime items of its new tiles (`added`, by tile ID). A refused change (DeckStateError) changes
 * nothing and says why on the status line.
 * @returns {object|null} what the transition gave, or null when it was refused
 */
function commitChange(change, added = new Map(), owner = null) {
  let result;
  try {
    result = change(deckDoc);
  } catch (err) {
    if (!(err instanceof DeckStateError)) throw err;
    reportDeckError(err, owner);
    return null;
  }
  if (result.doc !== deckDoc) applyDoc(result.doc, added);
  return result;
}

/** Says why the deck refused a change, in place of the status line's message. */
function reportDeckError(err, owner = null) {
  const key = err.code === 'capacity' ? 'errorDeckTooLarge' : err.code === 'quantity' ? 'qtyInvalid' : 'errorDeckChange';
  const text = t(state.lang, key, { max: MAX_DECK_COPIES });
  // An import's refusal belongs to that import's status line (its owner), like its other results
  if (owner) writeStatus(owner, text, 'error');
  else setStatus(text, 'error');
}

/**
 * Adds a card made in the app (a blank Token, a custom card) to the deck as a new tile of one
 * copy, in its own new edit group (the item's editKey, see openCardCreator), and draws it: in the
 * section its type or the header's destination gives, or right after the tile `after` in that
 * tile's section (a custom copy of it).
 */
async function appendMadeHere(item, after = null) {
  const source = after && state.deck.includes(after) ? after : null;
  const section = source ? source.section : sectionForMadeHere(item, currentDestination());
  const spec = {
    section,
    kind: kindOf(item.cardJson),
    canonicalId: null,
    artworkId: null,
    rawPasscode: null,
    qty: 1,
    defaultKey: null,
    editGroupId: item.editKey ?? deckIds.group(),
  };
  const added = new Map();
  const done = commitChange((doc) => {
    const result = appendTiles(doc, [spec], deckIds, { after: source?.tileId ?? null });
    added.set(result.tileIds[0], item);
    return result;
  }, added);
  if (!done) return;
  await renderDeckItem(item);
  item.cardEl?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
}

/**
 * Adds one blank Token ('monster' or 'nonmonster') at the end of the header's destination.
 */
async function addBlankToken(kind) {
  const uid = uidCounter++;
  await appendMadeHere(newItem({ uid, cardJson: createBlankTokenCardJson(kind, uid), editKey: deckIds.group() }));
}

/**
 * Opens the card creator on a new Normal monster; its Save adds the card at the end of its
 * section (Extra for an Extra Deck type, else the header's destination). Its edits are kept
 * under the new card's own edit group from the start.
 */
function openCardCreator() {
  const uid = uidCounter++;
  const item = newItem({ uid, cardJson: createCustomCardJson('normal', uid), editKey: deckIds.group() });
  openOtherEditor(item, { context: 'new', onCreate: (created) => appendMadeHere(created) });
}

// Photos let go of while the edit dialog was open (see releasePhoto)
const photosToRelease = new Set();

/**
 * Lets go of a group's photo when it is replaced, reset or no longer retained. All of the group's
 * tiles use the same URL, and detached drafts have their own. If the edit dialog might still show
 * the old photo, defer releasing it until the dialog closes. PDF snapshots capture the bytes.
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
    const inUse =
      [...state.photosByGroup.values()].includes(url) ||
      state.deck.some((item) => item.customArtUrl === url) ||
      pendingSplit?.item.customArtUrl === url;
    if (!inUse) releaseObjectUrl(url);
  }
}

/** Changes a shared replacement and returns the URL to release after the group redraws. */
function setGroupPhoto(key, url) {
  const previous = state.photosByGroup.get(key) ?? null;
  if (url) state.photosByGroup.set(key, url);
  else state.photosByGroup.delete(key);
  for (const item of state.deck) {
    if (item.editKey === key) item.customArtUrl = url;
  }
  return previous === url ? null : previous;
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
 * after the item in its section, or at the end of its own once the item has left the deck. It is
 * a new card with its own edits and no artwork link.
 */
function openCustomCopy(source, photo) {
  const { cardJson } = source;
  const model = { ...source.model };
  // The form cannot hold "no Level": a monster without one starts at 0, which draws the same
  const hasLevel = model.cardCategory === 'monster' && model.frameType !== 'link';
  if (hasLevel && typeof model.level !== 'number') model.level = 0;
  const uid = uidCounter++;
  // The creator's type comes from what the card is, never from a decorative frame (P05 creatorTypeOf)
  const copy = createCustomCardJson(creatorTypeOf(model), uid);
  if (cardJson.card_images?.length > 0) copy.card_images = cardJson.card_images;
  // A copy of a real card, or of such a copy, prints that card's set code
  const sourceId = isMadeHere(cardJson) ? cardJson.sourceId : cardJson.id;
  if (sourceId) copy.sourceId = sourceId;
  // Never share an object URL between two cards: the dialog owns its own URL of the same photo
  const art = photo ? URL.createObjectURL(photo) : null;
  const item = newItem({ uid, cardJson: copy, artIndex: model.artIndex, model, editKey: deckIds.group() });
  return openCardEditDialog(item, {
    context: 'copy',
    art,
    // The source group's record, so the copy starts from its choices (dormant ones included, P05)
    edits: state.textOverrides.get(editKeyOf(source)),
    onCreate: (created) => appendMadeHere(created, source),
  });
}

/**
 * The artworks a tile may not show, by index into its card's artworks: those its artwork link's
 * other tiles show (see heldArtworks). An ordinary tile holds none, whatever shares its edits.
 */
function heldArtIndexes(item) {
  const held = heldArtworks(deckDoc, item.tileId);
  const images = item.cardJson.card_images ?? [];
  return new Set(images.map((img, n) => (held.has(String(img?.id)) ? n : -1)).filter((n) => n >= 0));
}

/**
 * ⧉ on a tile. A catalog card with an artwork that neither it nor a tile of its artwork link
 * shows offers those artworks: Add puts one new copy right after the tile, in its section, on a
 * new tile with the artwork picked, sharing its edits and its artwork link (both get a new one if
 * it had none). The choice is checked again against the deck as it is when Add is clicked. Any
 * other card, or "Make a custom card", opens the card creator on a copy of the tile instead.
 */
async function duplicateCard(item) {
  // There is nothing to copy before the tile's first draw
  if (!item.model || !commitPendingQuantities()) return;
  const catalog = ['catalog', 'catalogToken'].includes(kindOf(item.cardJson)) && item.artworkId !== null;
  const held = heldArtIndexes(item);
  const shown = artIndexOfId(item.cardJson, item.artworkId ?? null);
  const free = catalog
    ? item.cardJson.card_images.map((_, n) => n).filter((n) => n !== shown && !held.has(n))
    : [];
  // Read the photo before the dialog: the list can be replaced while it is open
  const photo = readPhoto(item);
  // Only Make a custom card waits for it: Add and closing the dialog leave it, read or failed
  photo.catch(() => {});
  const copyWithPhoto = async () => {
    const request = beginEditorRequest();
    try {
      const original = await photo;
      if (request === editorRequest && !dom.cardEditModal.open) await openCustomCopy(item, original);
    } catch (err) {
      console.error(err);
    }
  };
  if (free.length === 0) return copyWithPhoto();

  // Add says where the copy goes: the source's section
  if (dom.duplicateAddBtn) {
    dom.duplicateAddBtn.textContent = t(state.lang, 'duplicateAddToSection', { section: sectionName(item.section) });
  }
  const revision = deckDoc.revision;
  const { choice, artIndex } = await openDuplicateDialog(item, free);
  if (dom.duplicateAddBtn) dom.duplicateAddBtn.textContent = t(state.lang, 'duplicateAddBtn');
  if (choice === 'custom') return copyWithPhoto();
  if (choice !== 'add') return;
  // Out of date: the deck changed while the dialog was open, so the choice is not made
  if (deckDoc.revision !== revision || !state.deck.includes(item)) {
    setStatus(t(state.lang, 'errorDeckChanged'), 'warn');
    return;
  }
  const copy = newItem({
    cardJson: item.cardJson,
    artIndex,
    useEdisonErrata: item.useEdisonErrata,
  });
  const added = new Map();
  const done = commitChange((doc) => {
    const result = duplicateAdd(doc, item.tileId, artworkIdAt(item.cardJson, artIndex), deckIds);
    added.set(result.tileId, copy);
    return result;
  }, added);
  if (!done) return;
  announce(t(state.lang, 'duplicatedStatus', { name: item.model.name, section: sectionName(item.section) }));
  await renderDeckItem(copy);
  copy.cardEl?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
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
  item.paintedMode = undefined;
  canvasWrap.appendChild(canvas);

  // ⚠ while the card's text loses lines with no choice for it (see syncTextFitWarning)
  const fitWarning = document.createElement('span');
  fitWarning.className = 'card-fit-warning';
  fitWarning.textContent = '⚠';
  fitWarning.hidden = true;
  item.fitWarning = fitWarning;
  canvasWrap.appendChild(fitWarning);

  // Quality warning and Retry (see syncTileQuality), outside the canvas and the quantity controls
  const qualityWarning = document.createElement('div');
  qualityWarning.className = 'tile-quality-warning';
  qualityWarning.hidden = true;
  const qualityText = document.createElement('span');
  qualityText.className = 'tile-quality-text';
  const qualityRetry = document.createElement('button');
  qualityRetry.type = 'button';
  qualityRetry.className = 'btn-mini tile-quality-retry';
  qualityRetry.addEventListener('click', () => retryTileSources(item));
  qualityWarning.append(qualityText, qualityRetry);
  item.qualityWarning = qualityWarning;
  item.qualityText = qualityText;
  item.qualityRetry = qualityRetry;

  const controls = document.createElement('div');
  controls.className = 'proxy-card-controls';

  // Quantity controls, unbroken: [−] [N] [+] [marker]. N is typed: a draft until Enter or leaving
  // the field commits it (see commitQuantity); Escape puts the committed quantity back
  const qtyGroup = document.createElement('div');
  qtyGroup.className = 'qty-group';

  const minusBtn = document.createElement('button');
  minusBtn.type = 'button';
  minusBtn.className = 'btn-mini';
  minusBtn.textContent = '−';
  minusBtn.addEventListener('click', () => stepQuantity(item, -1));

  const qtyInput = document.createElement('input');
  qtyInput.type = 'text';
  qtyInput.inputMode = 'numeric';
  qtyInput.autocomplete = 'off';
  qtyInput.spellcheck = false;
  qtyInput.className = 'qty-input';
  qtyInput.value = String(item.qty);
  item.qtyInput = qtyInput;
  qtyInput.addEventListener('input', () => {
    item.qtyDraft = qtyInput.value;
    clearQuantityError(item);
  });
  qtyInput.addEventListener('keydown', (e) => {
    if (e.isComposing) return;
    if (e.key === 'Enter') {
      e.preventDefault();
      commitQuantity(item);
    } else if (e.key === 'Escape' && item.qtyDraft !== undefined && item.qtyDraft !== null) {
      // Escape takes back what was typed; it is not passed on to close anything
      e.preventDefault();
      e.stopPropagation();
      revertQuantity(item);
    }
  });
  qtyInput.addEventListener('blur', () => {
    if (item.qtyDraft !== undefined && item.qtyDraft !== null) commitQuantity(item, { focusOnError: false });
  });

  const plusBtn = document.createElement('button');
  plusBtn.type = 'button';
  plusBtn.className = 'btn-mini';
  plusBtn.textContent = '+';
  plusBtn.addEventListener('click', () => stepQuantity(item, 1));

  // P03's marker goes right after +, inside the group (one slot; nothing in print)
  const markerSlot = document.createElement('span');
  markerSlot.className = 'qty-marker-slot';
  markerSlot.dataset.markerSlot = '';
  item.markerSlot = markerSlot;

  const qtyError = document.createElement('p');
  qtyError.className = 'qty-error';
  qtyError.id = `qty-error-${item.uid}`;
  qtyError.hidden = true;
  item.qtyError = qtyError;

  qtyGroup.append(minusBtn, qtyInput, plusBtn, markerSlot);

  // Artwork switcher: < 1/N >
  // The < > buttons' rows for item.tileLabels below; none on a card with a single artwork
  const artTileLabels = [];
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

    prevArtBtn.addEventListener('click', () => cycleArt(item, -1));
    nextArtBtn.addEventListener('click', () => cycleArt(item, 1));
    artGroup.append(prevArtBtn, artLabel, nextArtBtn);
    artTileLabels.push([prevArtBtn, 'cardPrevArtLabel', true], [nextArtBtn, 'cardNextArtLabel', true]);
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
    if (!commitPendingQuantities() || !state.deck.includes(item)) return;
    const current = item.useEdisonErrata ?? state.useEdisonErrata;
    state.errataByGroup.set(item.editKey, !current);
    for (const sibling of state.deck) {
      if (sibling.editKey === item.editKey) sibling.useEdisonErrata = !current;
    }
    touchDeck();
    await rerenderItemsWithId(item.editKey);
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
    // Clear the input so picking the same file again after a reset still fires 'change'
    e.target.value = '';
    if (!commitPendingQuantities() || !state.deck.includes(item)) return;
    const replaced = setGroupPhoto(item.editKey, URL.createObjectURL(file));
    touchDeck();
    try {
      await rerenderItemsWithId(item.editKey);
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
    if (!commitPendingQuantities() || !state.deck.includes(item) || !item.customArtUrl) return;
    const photo = setGroupPhoto(item.editKey, null);
    touchDeck();
    try {
      await rerenderItemsWithId(item.editKey);
    } finally {
      releasePhoto(photo);
    }
  });

  const editBtn = document.createElement('button');
  editBtn.type = 'button';
  editBtn.className = 'btn-mini btn-edit-text';
  editBtn.textContent = '✎';
  item.editBtn = editBtn;
  const edit = () => {
    if (commitPendingQuantities()) openOtherEditor(item);
  };
  editBtn.addEventListener('click', edit);
  // A click or tap on the card itself does the same
  canvasWrap.addEventListener('click', edit);
  syncCardActionButtons(item);

  // ✂ Split one copy off to edit it alone (see startSplit): shown while its edits are shared
  const splitBtn = document.createElement('button');
  splitBtn.type = 'button';
  splitBtn.className = 'btn-mini btn-split';
  splitBtn.textContent = '✂';
  item.splitBtn = splitBtn;
  splitBtn.addEventListener('click', () => startSplit(item));

  const moveBtn = document.createElement('button');
  moveBtn.type = 'button';
  moveBtn.className = 'btn-mini btn-move';
  moveBtn.textContent = '⇄';
  moveBtn.setAttribute('aria-haspopup', 'dialog');
  item.moveBtn = moveBtn;
  moveBtn.addEventListener('click', () => openMoveDialog(item));

  const duplicateBtn = document.createElement('button');
  duplicateBtn.type = 'button';
  duplicateBtn.className = 'btn-mini';
  duplicateBtn.textContent = '⧉';
  duplicateBtn.addEventListener('click', () => duplicateCard(item));

  const removeBtn = document.createElement('button');
  removeBtn.type = 'button';
  removeBtn.className = 'btn-mini btn-remove';
  removeBtn.textContent = '×';
  removeBtn.addEventListener('click', () => removeDeckTile(item));

  // Their tooltips and names, written again when the language changes (see syncTileLabels): a
  // button that shows a symbol (−, +, ×, ⧉, ✎…) is named by its tooltip, so it is announced by
  // its purpose
  item.tileLabels = [
    ...artTileLabels,
    [minusBtn, 'cardQtyMinusTooltip', true],
    [plusBtn, 'cardQtyPlusTooltip', true],
    [uploadBtn, 'cardUploadArtTooltip', true],
    [resetArtBtn, 'cardResetArtTooltip', true],
    [editBtn, 'cardEditTooltip', true],
    [splitBtn, 'cardSplitTooltip', true],
    [moveBtn, 'cardMoveTooltip', true],
    [duplicateBtn, 'cardDuplicateTooltip', true],
    [removeBtn, 'cardRemoveTooltip', true],
  ];
  syncTileLabels(item);

  actionsGroup.append(errataBtn, uploadBtn, uploadInput, editBtn, resetArtBtn, splitBtn, moveBtn, duplicateBtn, removeBtn);
  controls.append(qtyGroup, artGroup, actionsGroup);
  cardEl.append(canvasWrap, qualityWarning, controls, qtyError);

  return cardEl;
}

/**
 * A tile's controls as its deck row is now: the committed quantity (unless a draft is being
 * typed), the quantity field's name with the card, section and tile, and ✂ while its edits are
 * shared with other copies or it has an artwork link.
 */
function syncTileControls(item, place = null) {
  if (!item.qtyInput) return;
  const typing = item.qtyDraft !== undefined && item.qtyDraft !== null;
  if (!typing) item.qtyInput.value = String(item.qty);
  let where = place;
  if (!where) {
    const tiles = state.deck.filter((d) => d.section === item.section);
    where = { tile: tiles.indexOf(item) + 1, tiles: tiles.length, groupCopies: editScopeOf(item).copies };
  }
  item.qtyPlacement = where;
  syncQuantityLabel(item);
  if (item.splitBtn) item.splitBtn.hidden = !(where.groupCopies > 1 || item.artLinkId !== null);
}

/** Refresh the quantity label from the accepted model and the placement assigned by syncGrid. */
function syncQuantityLabel(item) {
  if (!item.qtyInput || !item.qtyPlacement) return;
  const { tile, tiles } = item.qtyPlacement;
  const name = item.model?.name ?? item.cardJson?.name ?? '';
  item.qtyInput.setAttribute(
    'aria-label',
    t(state.lang, 'cardQtyInputLabel', { name, section: sectionName(item.section), tile, tiles })
  );
}

// ---------------------------------------------------------------------------------------------
// Quantities: typed drafts, committed whole

/**
 * The quantity typed in a tile's field, read strictly: ASCII digits only (spaces around them
 * ignored), a positive safe integer, leading zeros dropped. Null for anything else.
 */
function readQuantity(text) {
  const trimmed = String(text ?? '').trim();
  if (!/^[0-9]+$/.test(trimmed)) return null;
  const n = Number(trimmed);
  return Number.isSafeInteger(n) && n >= 1 ? n : null;
}

function showQuantityError(item, key) {
  item.qtyError.textContent = t(state.lang, key, { max: MAX_DECK_COPIES });
  item.qtyError.hidden = false;
  item.qtyInput.setAttribute('aria-invalid', 'true');
  item.qtyInput.setAttribute('aria-describedby', item.qtyError.id);
}

function clearQuantityError(item) {
  if (!item.qtyError || item.qtyError.hidden) return;
  item.qtyError.hidden = true;
  item.qtyError.textContent = '';
  item.qtyInput.removeAttribute('aria-invalid');
  item.qtyInput.removeAttribute('aria-describedby');
}

/** Puts back a tile's committed quantity in place of what was typed. */
function revertQuantity(item) {
  item.qtyDraft = null;
  clearQuantityError(item);
  item.qtyInput.value = String(item.qty);
}

/**
 * Whether a typed quantity is one the deck can take, as the error key to show when it is not.
 * Checked before any copy is made: a huge but safe number is refused here, not by trying it.
 */
function quantityProblem(item, n) {
  if (n === null) return 'qtyInvalid';
  try {
    checkCapacity(deckTotals().total - item.qty + n);
  } catch {
    return 'qtyTooLarge';
  }
  return null;
}

/**
 * The error key for what was typed in a tile's quantity field, or null. Whole digits too large to
 * count exactly (beyond 9007199254740991) are too many copies, not a malformed number; like any
 * other amount they are refused here, read as text, before any copy is made.
 */
function typedQuantityProblem(item, text) {
  const n = readQuantity(text);
  if (n === null && /^0*[1-9][0-9]*$/.test(String(text ?? '').trim())) return 'qtyTooLarge';
  return quantityProblem(item, n);
}

/**
 * Commits what was typed in a tile's quantity field (Enter, or leaving it). An invalid quantity
 * changes nothing: the field says why, is marked invalid and (unless focusOnError is false) keeps
 * the focus. The same quantity, even typed with leading zeros, only tidies the field.
 * @returns {boolean} whether the tile has a valid committed quantity now
 */
function commitQuantity(item, { focusOnError = true } = {}) {
  if (item.qtyDraft === undefined || item.qtyDraft === null) return true;
  const n = readQuantity(item.qtyDraft);
  const problem = typedQuantityProblem(item, item.qtyDraft);
  if (problem) {
    showQuantityError(item, problem);
    if (focusOnError) item.qtyInput.focus();
    return false;
  }
  item.qtyDraft = null;
  clearQuantityError(item);
  if (n === item.qty) {
    item.qtyInput.value = String(n);
    return true;
  }
  return applyQuantity(item, n);
}

/** Sets a tile's committed quantity and says so. */
function applyQuantity(item, n) {
  const done = commitChange((doc) => setQuantity(doc, item.tileId, n, deckIds));
  if (!done) {
    item.qtyInput.value = String(item.qty);
    return false;
  }
  item.qtyInput.value = String(item.qty);
  const totals = deckTotals();
  announce(
    t(state.lang, 'qtyStatus', {
      name: item.model?.name ?? item.cardJson?.name ?? '',
      count: item.qty,
      section: sectionName(item.section),
      total: totals[item.section],
    })
  );
  return true;
}

/**
 * Commits every quantity still being typed, all or none: before ±, a move, an edit, an import, a
 * change of view, a PDF or an exchange. When one is invalid nothing is committed, the first
 * invalid field shows why and takes the focus, and the action does not happen.
 * @returns {boolean} whether the action can go ahead
 */
function commitPendingQuantities() {
  const typing = state.deck.filter((item) => item.qtyDraft !== undefined && item.qtyDraft !== null);
  if (typing.length === 0) return true;
  const problems = typing.map((item) => [item, typedQuantityProblem(item, item.qtyDraft)]);
  const bad = problems.filter(([, problem]) => problem);
  if (bad.length > 0) {
    for (const [item, problem] of bad) showQuantityError(item, problem);
    bad[0][0].qtyInput.focus();
    return false;
  }
  const total = typing.reduce((sum, item) => sum - item.qty + readQuantity(item.qtyDraft), deckTotals().total);
  try {
    checkCapacity(total);
  } catch {
    showQuantityError(typing[0], 'qtyTooLarge');
    typing[0].qtyInput.focus();
    return false;
  }
  return typing.every((item) => commitQuantity(item));
}

/**
 * − and +: one step from the committed quantity, once, after any typed quantity is committed (a
 * typed 3 then + gives 4). Never below one: − on one does nothing (× removes a tile).
 */
function stepQuantity(item, delta) {
  if (!commitPendingQuantities()) return;
  const n = item.qty + delta;
  if (n < 1) return;
  if (quantityProblem(item, n)) {
    showQuantityError(item, 'qtyTooLarge');
    return;
  }
  applyQuantity(item, n);
}

// ---------------------------------------------------------------------------------------------
// Removal, artwork, move

/**
 * × on a tile: removes it, its copies only (an artwork link it leaves with one tile is cleared).
 * The focus goes to the next tile's ×, else the previous one's, else the section's heading.
 */
function removeDeckTile(item) {
  if (!state.deck.includes(item)) return;
  const at = state.deck.indexOf(item);
  const name = item.model?.name ?? item.cardJson?.name ?? '';
  const done = commitChange((doc) => removeTile(doc, item.tileId));
  if (!done) return;
  const next = state.deck[at] ?? state.deck[at - 1] ?? null;
  const target = next?.cardEl?.querySelector('.btn-remove');
  if (target) target.focus();
  else (state.deck.length > 0 ? sectionHead(state.deck[0].section) : dom.deckTextarea)?.focus();
  announce(t(state.lang, 'removedStatus', { name }));
}

/**
 * ‹ and › on a tile: the previous or next artwork of its card. A tile with an artwork link skips
 * the artworks its link's other tiles show, and stays where it is when there is none; an
 * ordinary tile can show any. A shared replacement stays until explicitly reset.
 */
async function cycleArt(item, delta) {
  if (!item.model || !commitPendingQuantities() || !state.deck.includes(item)) return;
  const artCount = item.cardJson.card_images?.length ?? 1;
  if (artCount < 2) return;
  const held = heldArtIndexes(item);
  const shown = shownArtIndex(item);
  let next = shown;
  do {
    next = (next + delta + artCount) % artCount;
  } while (held.has(next) && next !== shown);
  if (next === shown) return;
  const artworkId = artworkIdAt(item.cardJson, next);
  if (kindOf(item.cardJson) === 'custom' || artworkId === null) {
    touchDeck();
  } else if (!commitChange((doc) => setTileArtwork(doc, item.tileId, artworkId))) {
    return;
  }
  item.artIndex = next;
  await renderDeckItem(item);
}

// The tile whose move dialog is open (see openMoveDialog)
let moving = null;

/**
 * ⇄ on a tile: asks where to move it (each other section, by name) and, for a tile of two or
 * more, whether to move one copy or all of them.
 */
function openMoveDialog(item) {
  if (!commitPendingQuantities() || !state.deck.includes(item)) return;
  moving = { item, revision: deckDoc.revision };
  const lang = state.lang;
  const name = item.model?.name ?? item.cardJson?.name ?? '';
  dom.moveTitle.textContent = t(lang, 'moveTitle', { name, section: sectionName(item.section) });
  const targets = ['main', 'extra', 'side'].filter((s) => s !== item.section);
  dom.moveTargets.replaceChildren(
    ...targets.map((section, i) => {
      const label = document.createElement('label');
      label.className = 'edit-chip';
      const input = document.createElement('input');
      input.type = 'radio';
      input.name = 'move-target';
      input.value = section;
      input.checked = i === 0;
      const text = document.createElement('span');
      text.className = 'edit-chip-label';
      text.textContent = sectionName(section);
      label.append(input, text);
      return label;
    })
  );
  dom.movePartGroup.hidden = item.qty < 2;
  dom.movePartOne.checked = true;
  dom.movePartOneLabel.textContent = t(lang, 'moveOne');
  dom.movePartAllLabel.textContent = t(lang, 'moveAll', { count: item.qty });
  dom.moveModal.returnValue = '';
  dom.moveModal.showModal();
}

/** The move dialog's Move: moves the tile (or its last copy) to the end of the section chosen. */
async function finishMove() {
  const job = moving;
  moving = null;
  if (!job) return;
  const { item } = job;
  // Out of date: the deck changed meanwhile
  if (deckDoc.revision !== job.revision || !state.deck.includes(item)) {
    setStatus(t(state.lang, 'errorDeckChanged'), 'warn');
    return;
  }
  const section = dom.moveTargets.querySelector('input:checked')?.value;
  const part = item.qty > 1 && dom.movePartOne.checked ? 'last' : 'whole';
  const partial = part === 'last';
  const arrived = partial
    ? newItem({
        cardJson: item.cardJson,
        artIndex: item.artIndex,
        useEdisonErrata: item.useEdisonErrata,
      })
    : item;
  // Both moves keep the existing edit group, including its shared photo. applyDoc gives the
  // arriving tile that group's replacement while preserving the tile's own selected base.
  const added = new Map();
  const done = commitChange((doc) => {
    const result = moveTile(doc, item.tileId, section, part, deckIds);
    if (partial) added.set(result.tileId, arrived);
    return result;
  }, added);
  if (!done) return;
  if (partial) await renderDeckItem(arrived);
  arrived.moveBtn?.focus();
  arrived.cardEl?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  const totals = deckTotals();
  announce(
    t(state.lang, 'movedStatus', {
      name: item.model?.name ?? item.cardJson?.name ?? '',
      count: partial ? 1 : item.qty,
      section: sectionName(section),
      main: totals.main,
      extra: totals.extra,
      side: totals.side,
    })
  );
}

/** One polite announcement of a finished change (the cards area's live region). */
function announce(message) {
  if (!dom.deckAnnouncer) return;
  dom.deckAnnouncer.textContent = '';
  // A new node each time, so the same words said twice are read twice
  requestAnimationFrame(() => {
    dom.deckAnnouncer.textContent = message;
  });
}

// ---------------------------------------------------------------------------------------------
// Deck exchange: Download .ydk and Copy YDKE (one loss preview, then one output on consent)

// The open review: { id, action, instance, revision, key, payload, projection, trigger, used }
let exchangeReview = null;
let exchangeReviews = 0;
// A clipboard write under way (only one at a time; see proceedExchange)
let clipboardWrite = null;

// The installed card reference (C02), or null while it is loading or unavailable
function referenceView() {
  const ref = getReferenceState();
  return ref.state === 'ready' ? ref.view : null;
}

/**
 * The resolved catalog card and artwork of a card loaded now, by the installed card reference:
 * its passcode as given (a numeric entry) or the card service's ID. Without a reference, or for a
 * card it does not know, the card service's ID stands.
 */
function catalogIdentity(cardJson, raw) {
  const fallback = String(cardJson.id);
  const view = referenceView();
  if (!view) return fallback;
  for (const code of [raw, fallback]) {
    if (code === null || code === undefined) continue;
    const found = view.resolve(String(code));
    if ((found?.match === 'primary' || found?.match === 'alias') && found.canonicalId) return found.canonicalId;
  }
  return fallback;
}

/** What each edit group would lose in an exchange: its edits, photos and text choices. */
function exchangeLosses() {
  const losses = {};
  const add = (group, code) => {
    losses[group] ??= [];
    if (!losses[group].includes(code)) losses[group].push(code);
  };
  for (const [group, edits] of state.textOverrides) {
    for (const key of Object.keys(edits ?? {})) {
      add(group, /^(name|desc|pendDesc|typeLine|flavor|text)/i.test(key) ? 'text' : 'style');
    }
  }
  for (const group of state.photosByGroup.keys()) add(group, 'upload');
  for (const group of state.errataByGroup.keys()) add(group, 'history');
  return losses;
}

/** The tiles whose card is a Token now, or is drawn as one (an edited frame). */
function tokenTiles() {
  const tiles = new Set();
  for (const item of state.deck) {
    const drawnAsToken = item.model?.cardCategory === 'token' || /token/i.test(item.model?.frameType ?? '');
    if (isCatalogToken(item.cardJson) || drawnAsToken) tiles.add(item.tileId);
  }
  return tiles;
}

/**
 * The exchange of the committed deck for `action` ('ydk' or 'ydke'), as it is now: the projection
 * (see projectExchange), the payload, and the key consent is bound to (instance, revision, card
 * reference, every row's copy, section, code and reasons, the payload). { error } when no
 * exchange is possible (the card reference unavailable, a broken deck).
 */
function buildExchange(action) {
  const view = referenceView();
  const ref = getReferenceState();
  // Why there is no reference: still loading, or the stable code it failed with (see unavailableText)
  if (!view) return { error: 'reference', reason: ref.state === 'unavailable' ? ref.reason ?? 'unavailable' : ref.state };
  const snapshot = snapshotOf(deckDoc);
  const labels = {};
  for (const item of state.deck) labels[item.tileId] = item.model?.name ?? item.cardJson?.name ?? '';
  let projection;
  try {
    projection = projectExchange(snapshot, { c02: view, labels, losses: exchangeLosses(), tokenTiles: tokenTiles() });
  } catch (err) {
    if (!(err instanceof ExchangeError)) throw err;
    return { error: err.code, reason: err.code };
  }
  const payload = action === 'ydk' ? toYdk(projection) : toYdke(projection);
  const key = JSON.stringify([
    action,
    snapshot.instance,
    liveRevision(),
    readSettings(),
    state.back.original?.id ?? null,
    view.descriptor,
    projection.rows.map((r) => [r.copyId, r.section, r.code, r.reasons]),
    payload,
  ]);
  return { action, snapshot, projection, payload, key };
}

const REASON_KEYS = {
  custom: 'exchangeReasonCustom',
  token: 'exchangeReasonToken',
  'token-unknown': 'exchangeReasonTokenUnknown',
  unresolved: 'exchangeReasonUnresolved',
  ambiguous: 'exchangeReasonAmbiguous',
  conflict: 'exchangeReasonConflict',
  unsupported: 'exchangeReasonUnsupported',
  'unknown-origin': 'exchangeReasonUnknownOrigin',
  art: 'exchangeLossArt',
  split: 'exchangeLossSplit',
  link: 'exchangeLossLink',
  shared: 'exchangeLossShared',
  text: 'exchangeLossText',
  style: 'exchangeLossStyle',
  upload: 'exchangeLossUpload',
  history: 'exchangeLossHistory',
};
const reasonText = (code) => t(state.lang, REASON_KEYS[code] ?? 'exchangeLossOther');

// Why no exchange can be prepared, in the page's language (stable codes from js/reference.js and
// ExchangeError, never their English messages)
const REFERENCE_REASON_KEYS = {
  idle: 'exchangeRefLoading',
  loading: 'exchangeRefLoading',
  'fetch-failed': 'exchangeRefRead',
  reference: 'exchangeRefRead',
  'incompatible-version': 'exchangeRefVersion',
};
function unavailableText(lang, built) {
  if (built.error === 'deck') return t(lang, 'exchangeDeckBroken');
  if (built.error === 'too-large') return t(lang, 'exchangeTooLarge');
  return t(lang, 'exchangeUnavailable', { reason: t(lang, REFERENCE_REASON_KEYS[built.reason] ?? 'exchangeRefDamaged') });
}

/** Writes the open review for `built` (see buildExchange); `notice` says why it was rebuilt. */
function showExchangeReview(built, notice = null) {
  const lang = state.lang;
  const action = exchangeReview.action;
  dom.exchangeTitle.textContent = t(lang, action === 'ydk' ? 'exchangeTitleYdk' : 'exchangeTitleYdke');
  dom.exchangeNotice.hidden = !notice;
  dom.exchangeNotice.textContent = notice ?? '';
  const sections = ['main', 'extra', 'side'];
  if (built.error) {
    dom.exchangeSummary.replaceChildren(listItem(unavailableText(lang, built)));
    dom.exchangeAdvisories.replaceChildren();
    dom.exchangeRows.replaceChildren();
    dom.exchangeProceed.hidden = true;
    dom.exchangeProceed.disabled = true;
    return;
  }
  const { projection, payload } = built;
  const { totals, advisories } = projection;
  dom.exchangeSummary.replaceChildren(
    ...sections.map((s) =>
      listItem(t(lang, 'exchangeSectionTotals', { section: sectionName(s), full: totals.full[s], projected: totals.projected[s] }))
    )
  );
  dom.exchangeAdvisories.replaceChildren(
    ...sections
      .filter((s) => advisories[s].full || advisories[s].projected)
      .map((s) => {
        const args = { section: sectionName(s), full: totals.full[s], projected: totals.projected[s], max: SIZE_ADVISORY[s] };
        return listItem(t(lang, advisories[s].projected ? 'exchangeAdvisoryOver' : 'exchangeAdvisoryFullOnly', args));
      })
  );
  const grouped = groupRows(projection.rows);
  const lossy = projection.rows.some((r) => r.reasons.length > 0);
  // Every copy, identical rows joined for display (each keeps its copy IDs), in deck order
  dom.exchangeRows.replaceChildren(
    ...grouped
      .map((g) => {
        const sent = g.code
          ? t(lang, g.converted ? 'exchangeRowConverted' : 'exchangeRowSent', { code: g.code })
          : t(lang, 'exchangeRowOmitted');
        const why = g.reasons.map(reasonText).join(', ');
        return listItem(
          t(lang, 'exchangeRow', { count: g.count, name: g.label, section: sectionName(g.section), sent, why: why || '—' })
        );
      })
  );
  if (payload === null) {
    // Nothing can go out: the reasons, Cancel and Save Project only
    dom.exchangeAdvisories.prepend(listItem(t(lang, 'exchangeNothing')));
    dom.exchangeProceed.hidden = true;
    dom.exchangeProceed.disabled = true;
    return;
  }
  dom.exchangeProceed.hidden = false;
  dom.exchangeProceed.disabled = false;
  const label = action === 'ydk' ? (lossy ? 'exchangeProceedYdkLossy' : 'exchangeProceedYdk') : lossy ? 'exchangeProceedYdkeLossy' : 'exchangeProceedYdke';
  dom.exchangeProceed.textContent = t(lang, label);
}

function listItem(text) {
  const li = document.createElement('li');
  li.textContent = text;
  return li;
}

/**
 * Download .ydk or Copy YDKE: commits any typed quantity first, then opens the review of what
 * the committed deck gives for that action. Nothing goes out before its own Proceed.
 */
function openExchange(action, trigger) {
  if (state.deck.length === 0 || isBusy()) return;
  // A clipboard write still waiting for its answer: one at a time, and say so
  if (clipboardWrite) {
    setStatus(t(state.lang, 'exchangeWriteWaiting'), 'info');
    return;
  }
  if (!commitPendingQuantities()) return;
  const built = buildExchange(action);
  exchangeReview = { id: ++exchangeReviews, action, key: built.key ?? null, trigger, used: false };
  showExchangeReview(built);
  dom.exchangeSave.hidden = !projectSaveHook;
  dom.exchangeModal.returnValue = '';
  dom.exchangeModal.showModal();
  dom.exchangeCancel.focus();
}

/**
 * Proceed in the review: only if the deck, the card reference and every row are exactly as
 * reviewed (even a change back to the same values is a new revision). Otherwise nothing goes out,
 * the review is rebuilt for the deck as it is now and needs its own Proceed. Runs in the click
 * itself, so the clipboard write has the user's activation.
 */
function proceedExchange() {
  const review = exchangeReview;
  if (!dom.exchangeModal.open || !review || review.used || clipboardWrite) return;
  const hadDraft = state.deck.some((item) => item.qtyDraft !== undefined && item.qtyDraft !== null);
  if (hadDraft && !commitPendingQuantities()) {
    const bad = state.deck.find((item) => item.qtyInput?.getAttribute('aria-invalid') === 'true');
    review.trigger = bad?.qtyInput ?? review.trigger;
    closeExchange();
    return;
  }
  const built = buildExchange(review.action);
  if (hadDraft || built.error || built.key !== review.key || built.payload === null) {
    // Stale or no longer possible: a fresh review for the deck as it is, and a fresh consent
    exchangeReview = { ...review, id: ++exchangeReviews, key: built.key ?? null, used: false };
    showExchangeReview(built, t(state.lang, 'exchangeStale'));
    dom.exchangeCancel.focus();
    return;
  }
  review.used = true;
  if (review.action === 'ydk') {
    let message;
    try {
      downloadText(built.payload, 'deck.ydk');
      message = [t(state.lang, 'exchangeDownloadStarted'), 'success'];
    } catch (err) {
      console.error(err);
      review.used = false;
      showExchangeError(t(state.lang, 'exchangeDownloadFailed', { msg: err.message }));
      return;
    }
    closeExchange();
    setStatus(...message);
    return;
  }
  if (!navigator.clipboard?.writeText) {
    review.used = false;
    showExchangeError(t(state.lang, 'exchangeClipboardMissing'));
    return;
  }
  // One write, of the reviewed payload; its result is said for that deck only
  const write = { review };
  clipboardWrite = write;
  dom.exchangeProceed.disabled = true;
  let pending;
  try {
    pending = navigator.clipboard.writeText(built.payload);
  } catch (err) {
    pending = Promise.reject(err);
  }
  Promise.resolve(pending).then(
    () => {
      if (clipboardWrite === write) clipboardWrite = null;
      if (exchangeReview === review) closeExchange();
      setStatus(t(state.lang, 'exchangeCopied'), 'success');
    },
    (err) => {
      if (clipboardWrite === write) clipboardWrite = null;
      console.error(err);
      const text = t(state.lang, 'exchangeClipboardFailed', { msg: err?.message ?? String(err) });
      if (exchangeReview === review && dom.exchangeModal.open) {
        // Retry: Proceed again checks the deck again and needs a new click
        review.used = false;
        dom.exchangeProceed.disabled = false;
        showExchangeError(text);
      } else {
        setStatus(text, 'error');
      }
    }
  );
}

function showExchangeError(text) {
  dom.exchangeNotice.hidden = false;
  dom.exchangeNotice.textContent = text;
}

function closeExchange() {
  if (dom.exchangeModal.open) dom.exchangeModal.close();
}

/** One download of `text` (UTF-8, no BOM) as `name`; its URL is let go of once it has started. */
function downloadText(text, name) {
  downloadBlob(new Blob([text], { type: 'text/plain;charset=utf-8' }), name);
}

/** One download of `blob` as `name`; its URL is let go of once it has started. Throws if it cannot start. */
function downloadBlob(blob, name) {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = name;
  link.hidden = true;
  document.body.append(link);
  try {
    link.click();
  } finally {
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 0);
  }
}

// P13's Save Project for the full committed deck (set when the project controller is there)
let projectSaveHook = null;

/** The review's Save Project: the whole committed deck, never the exchange's projection. */
async function saveProjectFromExchange() {
  if (!projectSaveHook) return;
  closeExchange();
  await projectSaveHook({ deck: snapshotOf(deckDoc), trigger: 'exchange' });
}

// ---------------------------------------------------------------------------------------------
// Save Project / Open Project (P13 controller, C03 v1): the host the controller calls

// A back image still being read (see the back picker): Save and Open wait for it
let backPicking = false;
// Any committed change outside the deck document (settings controls, language, quality, selectors)
let projectTick = 0;
const liveRevision = () => `${deckDoc.revision}.${projectTick}`;

/** What generated a group's cards, from its first tile's unedited source (C03 deck record). */
function generatorOf(item) {
  const card = item?.cardJson ?? {};
  return {
    type: typeof card.type === 'string' ? card.type : '',
    race: typeof card.race === 'string' ? card.race : '',
    typeline: Array.isArray(card.typeline) ? [...card.typeline] : null,
    customType: isCustomCard(card) ? card.customCard : null,
  };
}

/** A readable owner for the project dialogs' lists: tile, edit group, copy or the back. */
function projectLabelOf(owner) {
  if (owner?.role === 'back') return t(state.lang, 'backCustom');
  if (owner?.role === 'selection') {
    const key = owner.path === 'data.formatId' ? 'selectionFormatLabel'
      : owner.path === 'data.banlistId' ? 'selectionBanlistLabel' : 'selectionGroupLabel';
    return t(state.lang, key);
  }
  const item =
    (owner?.tileId && tilesById.get(owner.tileId)) ||
    (owner?.editGroupId && state.deck.find((i) => i.editKey === owner.editGroupId)) ||
    (owner?.copyId && state.deck.find((i) => i.copyIds.includes(owner.copyId))) ||
    null;
  if (!item) return owner?.tileId ?? owner?.editGroupId ?? owner?.copyId ?? '';
  const name = item.model?.name ?? item.cardJson?.name ?? '';
  return `${sectionName(item.section)} · ${name} ×${item.qty}`;
}

/** A failed selection capture names the C03 record that needs repair. */
function captureProjectSelection(doc) {
  try {
    return selection.capture(doc);
  } catch (error) {
    if (!(error instanceof SelectionError)) throw error;
    throw new ProjectError('unsupported', {
      issues: [{
        code: 'slot',
        slot: 'selection',
        path: error.details?.path ?? 'data',
        reason: error.details?.reason ?? 'unavailable',
        role: 'selection',
      }],
    });
  }
}

/** Repair focuses the offending selector or its data Retry. The controller restores the
 * invoker's focus when an owner has no current repair control.
 */
function revealProjectOwner(owner) {
  if (owner?.role !== 'selection') throw new Error('No project repair control for this owner');
  const snapshotIssue = owner.path !== 'data.formatId' && owner.path !== 'data.banlistId';
  const retry = snapshotIssue
    ? document.querySelector('#selection-mount .selection-retry:not([hidden])[aria-disabled="false"]')
    : null;
  const banlist = owner.path === 'data.banlistId' ||
    (snapshotIssue && selection?.getState().pair.formatId === null);
  const target = retry ?? document.getElementById(banlist ? 'selection-banlist' : 'selection-format');
  if (!target || target.disabled) throw new Error('Project repair control is unavailable');
  target.focus();
  if (document.activeElement !== target) throw new Error('Project repair control could not be focused');
}

function initProject() {
  // A committed change of a project control (the saved settings controls, the language, the
  // Lo-Fi/Hi-Fi switch, the destination) is a new revision of the whole document; typing in the
  // deck box, a search field or the editor is not (the deck and its edits have their own revision)
  const projectControls = new Set(Object.keys(readSettings()));
  document.addEventListener(
    'change',
    (e) => {
      const el = e.target;
      if (projectControls.has(el?.id) || projectControls.has(el?.name)) projectTick++;
    },
    true
  );
  const saveButton = document.getElementById('project-save-btn');
  const host = {
    t: (key, params) => t(state.lang, key, params),
    live: () => ({ instance: deckDoc.instance, revision: liveRevision() }),
    pending() {
      const lang = state.lang;
      const pending = [];
      if (importing) pending.push(t(lang, 'busyLoadingCards'));
      if (refreshingRevision) pending.push(t(lang, 'busyChangingLanguage'));
      if (dom.cardEditModal?.open || pendingSplit) pending.push(t(lang, 'editModalTitle'));
      if (backPicking) pending.push(t(lang, 'backCustom'));
      return pending;
    },
    commitDrafts() {
      if (commitPendingQuantities()) return { ok: true };
      const bad = state.deck.find((i) => i.qtyInput?.getAttribute('aria-invalid') === 'true');
      return { ok: false, focus: bad?.qtyInput ?? null };
    },
    // The committed document as it is now, synchronously. Producers' records (P03 selection, P04
    // quality, P05 composition, P12 text, P07 images, P06 typography) join here as they land; until
    // then the controller refuses a non-empty deck as "binding unavailable" (fail closed, by design)
    capture() {
      const doc = deckDoc;
      const byGroup = new Map();
      const byCopy = new Map();
      for (const item of state.deck) {
        if (!byGroup.has(item.editKey)) byGroup.set(item.editKey, item);
        for (const copyId of item.copyIds) byCopy.set(copyId, item);
      }
      const back = state.back.original;
      // One reading of the controls for every record that takes them
      const values = readSettings();
      return {
        instance: doc.instance,
        revision: liveRevision(),
        deck: doc,
        generatorOf: (editGroupId) => generatorOf(byGroup.get(editGroupId)),
        sourceIdOf(copyId) {
          const card = byCopy.get(copyId)?.cardJson;
          return card && isMadeHere(card) && card.sourceId !== undefined && card.sourceId !== null ? String(card.sourceId) : null;
        },
        // P13's interim globals for the six producer records (no per-card rows yet); each producer's
        // own capture replaces its slot when it lands (P03 selection, P04 quality, P05 composition,
        // P12 text, P07 images, P06 typography)
        records: {
          ...globalRecordsOf(values),
          // P03's own capture (throws SelectionError when a pair is set and its data is unavailable)
          ...(selection ? { selection: captureProjectSelection(doc) } : {}),
          settings: settingsDataOf(values, { doc, backAttachmentId: back?.id ?? null }),
        },
        originals: new Map(back ? [[back.id, back.bytes]] : []),
      };
    },
    // Read when the controller needs it: producers (P03's selection) start after the buttons do
    get env() {
      return {
        validators: { ...(selection ? { selection: (data, ctx) => selection.validate(data, ctx) } : {}) },
        customTypes: Object.keys(CUSTOM_CARD_TYPES),
        openReference: openSnapshot,
      };
    },
    // Opening needs every producer's restore; until they are agreed the candidate is refused before
    // anything is replaced (the live work, its handles and saved preferences stay as they are)
    async prepare() {
      throw new ProjectError('binding-unavailable', { slot: 'deck', reason: 'restore' });
    },
    install() {
      throw new ProjectError('binding-unavailable', { slot: 'deck', reason: 'restore' });
    },
    discard() {},
    download: (blob, name) => downloadBlob(blob, name),
    labelOf: projectLabelOf,
    reveal: revealProjectOwner,
    restoredHeading: () => (state.deck.length > 0 ? sectionHead(state.deck[0].section) : dom.deckTextarea),
  };
  const project = createProjectController(host);
  project.attach({
    saveButton,
    openButton: document.getElementById('project-open-btn'),
    fileInput: document.getElementById('project-file-input'),
    statusEl: document.getElementById('project-status'),
  });
  projectSaveHook = () => project.save({ invoker: saveButton });
}

// ---------------------------------------------------------------------------------------------
// Split one copy to edit it alone (C01 split; the editor's draft, committed only on its Save)

// The split being edited: { sourceTileId, copyId, revision, instance, languageRevision, tileId,
// editGroupId, item, staged } (see startSplit), else null
let pendingSplit = null;
// Reserve an editor request before awaiting its photo or other asynchronous preparation.
let editorRequest = 0;

function beginEditorRequest() {
  if (pendingSplit) cancelSplit(pendingSplit);
  return ++editorRequest;
}

function openOtherEditor(item, options) {
  beginEditorRequest();
  return openCardEditDialog(item, options);
}

/**
 * ✂ on a tile: opens the editor on its last copy alone, as a draft: a new tile and a new edit
 * group starting from a copy of the tile's edits, its photo copied, nothing in the deck changed.
 * Save commits the split and its edits in one revision (see finishSplit); Cancel, ×, Escape or a
 * click outside drop the draft (see cancelSplit). One at a time.
 */
async function startSplit(source) {
  if (isBusy() || pendingSplit || dom.cardEditModal.open || !source.model) return;
  if (!commitPendingQuantities() || !state.deck.includes(source)) return;
  beginEditorRequest();
  const tileId = deckIds.tile();
  const editGroupId = deckIds.group();
  const copyId = source.copyIds[source.copyIds.length - 1];
  const seed = state.textOverrides.get(source.editKey);
  // The draft's edits until Save: a deep copy of the source group's, under the new group, without
  // its choices to print a box without lines (approval flags are never cloned: SPEC split)
  const draft = seed ? structuredClone(seed) : null;
  if (draft) for (const key of Object.keys(draft)) if (/Accepted$/.test(key)) delete draft[key];
  const staged = new Map(draft && Object.keys(draft).length > 0 ? [[editGroupId, draft]] : []);
  const item = newItem({
    tileId,
    section: source.section,
    cardJson: source.cardJson,
    artIndex: source.artIndex,
    artworkId: source.artworkId,
    useEdisonErrata: source.useEdisonErrata,
    model: source.model,
    baseModel: source.baseModel,
    editKey: editGroupId,
    copyIds: [copyId],
  });
  pendingSplit = {
    sourceTileId: source.tileId,
    copyId,
    revision: deckDoc.revision,
    instance: deckDoc.instance,
    languageRevision: langRevision,
    tileId,
    editGroupId,
    item,
    staged,
  };
  const split = pendingSplit;
  syncBusyControls();
  if (source.customArtUrl) {
    try {
      const photo = await readPhoto(source);
      if (pendingSplit !== split) return;
      item.customArtUrl = URL.createObjectURL(photo);
    } catch (err) {
      console.error(err);
      if (pendingSplit === split) {
        cancelSplit(split);
        setStatus(t(state.lang, 'errorGeneric', { msg: err.message }), 'error');
      }
      return;
    }
  }
  if (pendingSplit !== split) return;
  // An earlier editor may have finished preparing while the photo was being read. Leave its
  // form and focus alone rather than opening this split over it.
  if (dom.cardEditModal.open || langRevision !== split.languageRevision) {
    cancelSplit(split);
    return;
  }
  const transaction = {
    // Reset all in this draft resets only its own fields and keeps the editor open (F6)
    pending: true,
    overrides: staged,
    isCurrent: () => pendingSplit === split && langRevision === split.languageRevision,
    commit: (edits) => finishSplit(split, edits),
    discard: () => cancelSplit(split),
  };
  // The editor shows after its own awaits (a custom card's bases): judge it only once it has
  // finished opening. If it refused (no base drawn yet, no dialog) the draft goes and ✂ works again
  try {
    await openCardEditDialog(item, { transaction });
  } catch (err) {
    console.error(err);
  }
  if (pendingSplit === split && !dom.cardEditModal?.open) cancelSplit(split);
}

/**
 * The editor's Save on a split draft: if the deck is still as it was when the split started, the
 * copy becomes its own tile and edit group with `edits`, in its place, in one revision, and the
 * new tile's ✎ takes the focus. Otherwise nothing changes and the status line says so.
 */
async function finishSplit(split, edits) {
  if (pendingSplit !== split) return false;
  pendingSplit = null;
  syncBusyControls();
  const source = tilesById.get(split.sourceTileId);
  const stale =
    deckDoc.instance !== split.instance ||
    deckDoc.revision !== split.revision ||
    langRevision !== split.languageRevision ||
    !source ||
    source.copyIds[source.copyIds.length - 1] !== split.copyId;
  if (stale) {
    releasePhoto(split.item.customArtUrl);
    state.textOverrides.delete(split.editGroupId);
    setStatus(t(state.lang, 'splitStale'), 'warn');
    return false;
  }
  const ids = { ...deckIds, tile: () => split.tileId, group: () => split.editGroupId };
  const added = new Map([[split.tileId, split.item]]);
  const done = commitChange((doc) => {
    const result = splitCopy(doc, split.sourceTileId, ids);
    if (edits && Object.keys(edits).length > 0) state.textOverrides.set(split.editGroupId, edits);
    else state.textOverrides.delete(split.editGroupId);
    return result;
  }, added);
  if (!done) {
    state.textOverrides.delete(split.editGroupId);
    releasePhoto(split.item.customArtUrl);
    return false;
  }
  await renderDeckItem(split.item);
  split.item.editBtn?.focus();
  announce(t(state.lang, 'splitStatus', { name: split.item.model?.name ?? '', section: sectionName(split.item.section) }));
  return true;
}

/** The editor closed on a split draft without Save: the draft goes, the deck stays as it was. */
function cancelSplit(split) {
  if (pendingSplit !== split) return;
  pendingSplit = null;
  syncBusyControls();
  // An editor without transactions kept the draft's edits with the others: they go too
  state.textOverrides.delete(split.editGroupId);
  releasePhoto(split.item.customArtUrl);
}

/**
 * The editor saved, reset or created a card's edits under `key` (its edit group): the deck takes
 * its next revision and the group's tiles are drawn again. An editor that does not know split
 * drafts saves one like any card: its Save commits the split here.
 */
async function handleEditsChanged(key, editedItem) {
  if (pendingSplit && pendingSplit.editGroupId === key) {
    await finishSplit(pendingSplit, state.textOverrides.get(key));
    return;
  }
  // The custom-card editor can replace a tile's photo as part of its Save. Publish that photo
  // for the entire group before re-rendering; a split draft follows finishSplit instead.
  const group = state.deck.filter((item) => item.editKey === key);
  const groupPhoto = state.photosByGroup.get(key) ?? null;
  const changed = group.find((item) => item.customArtUrl !== groupPhoto);
  const replaced = changed ? setGroupPhoto(key, changed.customArtUrl) : null;
  // The custom editor also chooses a generator. A partial move retains the edit group, so its
  // members must all regenerate from the same type, each with its own artwork and section.
  const previousType = state.customTypesByGroup.get(key);
  const custom = group.includes(editedItem) && isCustomCard(editedItem.cardJson)
    ? editedItem
    : group.find((item) => isCustomCard(item.cardJson) && item.cardJson.customCard !== previousType);
  if (custom && custom.cardJson.customCard !== previousType) {
    const type = custom.cardJson.customCard;
    state.customTypesByGroup.set(key, type);
    for (const item of group) {
      if (isCustomCard(item.cardJson) && item.cardJson.customCard !== type) {
        item.cardJson = { ...item.cardJson, customCard: type };
      }
    }
  }
  touchDeck();
  for (const item of group) syncCardEditButtons(item);
  try {
    await rerenderItemsWithId(key);
  } finally {
    releasePhoto(replaced);
  }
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

/**
 * The import's choices, taken when it starts: later changes to them reach the next import only.
 * { replaceList, includeSide, destination, artPref }
 */
function importChoices() {
  return {
    replaceList: dom.replaceListToggle.checked,
    includeSide: dom.includeSideToggle.checked,
    destination: currentDestination(),
    artPref: dom.artPrefPicker.querySelector('input:checked')?.value ?? 'standard',
  };
}

async function handleLoadDeck() {
  // One import at a time, and none during a language refresh (Load is disabled then too)
  if (isBusy() || dom.loadDeckBtn.disabled) return;
  // A quantity still being typed is committed first, or the import does not start
  if (!commitPendingQuantities()) return;
  const choices = importChoices();
  await runImport((owner) => loadDeck(owner, choices));
}

/**
 * Runs an import from start to end. Nothing else can start an import, Clear the deck or export it
 * until the import has ended, whichever way it ends.
 */
async function runImport(work) {
  importing = true;
  refreshOutcome = null;
  messagesDuringImport = [];
  const owner = takeStatus();
  importLine = owner;
  importResult = null;
  syncBusyControls();
  try {
    await work(owner);
  } catch (err) {
    console.error(err);
    writeStatus(owner, t(state.lang, 'errorGeneric', { msg: err.message }), 'error');
  } finally {
    importing = false;
    importLine = null;
    // A language refresh that ended during the import and was not reported yet (the import was
    // cancelled or stopped early): said after the import's own message
    const language = languageOutcomeText(refreshOutcome);
    refreshOutcome = null;
    // A PDF that failed meanwhile (CL-Q09), or Hi-Fi switched off (see reportAlways), in the
    // language chosen now
    const queued = messagesDuringImport.map(({ key, args, type }) => ({ text: t(state.lang, key, args), type }));
    messagesDuringImport = [];
    if (owner === statusOwner) {
      if (language) {
        const type = statusType === 'error' ? 'error' : language.type;
        writeStatus(owner, `${dom.statusMessage.textContent} ${language.text}`.trim(), type);
      }
      addNotices(queued);
    } else if (queued.length > 0) {
      // Newer work (a Token stats refetch) has taken the line: they are said there all the same,
      // after what it shows and with what the import itself said, and stay when it ends
      const own = [importResult && { text: importResult.message, type: importResult.type }, language];
      addNotices([...own.filter(Boolean), ...queued]);
    }
    endProgress(owner);
    syncBusyControls();
    updateTotalBadge();
  }
}

/**
 * Loads the list in the deck input, replacing the list or adding to it, with the choices taken
 * when the import started (see importChoices). Run by runImport.
 *
 * Each entry of the list (see parseDeckInput) becomes one tile in its section: the section the
 * list gives it (an excluded Side is read, then left out), else Extra for an Extra Deck card, else
 * the destination. Its artwork is the one its passcode names, else its "[N]", else the artwork
 * preference. Nothing in the deck changes until everything is looked up and checked: a list that
 * cannot be read, has a quantity the deck cannot hold, finds nothing to replace the list with, or
 * is cancelled leaves the deck, its edits and its photos as they were.
 */
async function loadDeck(owner, { replaceList, includeSide, destination, artPref }) {
  const raw = dom.deckTextarea.value.trim();
  if (!raw) {
    writeStatus(owner, t(state.lang, 'errorEmptyInput'), 'error');
    return;
  }

  let entries;
  try {
    entries = parseDeckInput(raw, { includeSide });
  } catch (err) {
    // A ydke:// link that cannot be read (not Base64, a section that ends partway through a
    // passcode, or more than three sections), or a quantity no deck can hold: nothing has changed
    // yet, so say so and stop
    console.error(err);
    let message;
    if (err instanceof DeckInputError && err.code === 'quantity') {
      message = t(state.lang, 'errorImportQuantity', { max: MAX_DECK_COPIES });
    } else if (raw.startsWith('ydke://')) {
      message = t(state.lang, 'errorBadYdke');
    } else {
      message = t(state.lang, 'errorGeneric', { msg: err.message });
    }
    writeStatus(owner, message, 'error');
    return;
  }
  if (entries.length === 0) {
    writeStatus(owner, t(state.lang, 'errorEmptyInput'), 'error');
    return;
  }
  // Every quantity, and the deck they would make, are checked before anything is looked up or
  // any copy is made (the cards made here stay through a Replace)
  const kept = replaceList ? state.deck.filter((item) => isMadeHere(item.cardJson)) : state.deck;
  const incoming = entries.reduce((sum, entry) => sum + entry.qty, 0);
  try {
    checkCapacity(kept.reduce((sum, item) => sum + item.qty, incoming));
  } catch {
    writeStatus(owner, t(state.lang, 'errorImportQuantity', { max: MAX_DECK_COPIES }), 'error');
    return;
  }
  let lang = state.lang;

  const { resolved: found, notFound, failed, untranslated, inEnglish } = await resolveDeckCards(
    entries,
    lang,
    progressOf(owner)
  );
  if (found.length === 0 && (failed.length > 0 || replaceList)) {
    // Nothing loaded: the list, its edits and its photos stay as they are. A failed service
    // is an error in either mode; unknown cards would otherwise replace the list with nothing.
    const message = failed.length > 0
      ? t(state.lang, 'errorGeneric', { msg: failed[0].error.message })
      : t(state.lang, 'errorNotFound', { cards: unique(notFound).join(', ') });
    writeStatus(owner, message, 'error');
    return;
  }
  // Some cards loaded and the card service failed for others: the list is replaced only when the
  // user says so. Nothing has changed yet, so cancelling keeps the list, its edits and its photos.
  if (replaceList && failed.length > 0) {
    const confirmed = await confirmPartialReplace(found.length, failed.length);
    if (!confirmed) {
      writeStatus(owner, t(state.lang, 'importCancelled'), 'info');
      return;
    }
  }
  const allCards = await fetchAllArtworks(found, lang);

  // A "[N]" beyond the card's artworks is not loaded: it names an artwork the card does not have
  const outOfRange = [];
  const resolved = [];
  const cards = [];
  // A passcode that is the card's own (primary) names no particular artwork, so a "[N]" after it
  // chooses one (D29); an artwork passcode keeps its own artwork and its "[N]" is not used
  const ownPasscode = (entry, card) => entry.isId && String(card?.id) === String(Number(entry.query));
  found.forEach((r, i) => {
    const count = allCards[i].card_images?.length ?? 0;
    const choosesArt = r.entry.explicitArt && (!r.entry.isId || ownPasscode(r.entry, allCards[i]));
    if (choosesArt && r.entry.artIndex >= count) {
      outOfRange.push(r.entry.query);
      return;
    }
    resolved.push(r);
    cards.push(allCards[i]);
  });
  // A Replace with nothing left to load leaves the list as it is (an Add goes on to say what it found)
  if (resolved.length === 0 && replaceList) {
    writeStatus(owner, t(state.lang, 'errorArtOutOfRange', { cards: unique(outOfRange).join(', ') }), 'error');
    return;
  }

  // Artwork numbers not used because the passcode names an artwork itself (told in the summary)
  const artIgnored = [];
  const newItems = resolved.map(({ entry }, i) => {
    // A passcode names its own artwork: that one, whatever the artwork preference, unless it is the
    // card's own passcode followed by "[N]" (then that artwork, D29)
    const own = ownPasscode(entry, cards[i]);
    const pinned = entry.isId && !(own && entry.explicitArt) ? artIndexOfId(cards[i], entry.query) : -1;
    if (entry.isId && entry.explicitArt && !own) artIgnored.push(entry.raw ?? entry.query);
    return newItem({
      cardJson: cards[i],
      artIndex: pinned >= 0 ? pinned : entry.artIndex,
      artPinned: pinned >= 0 || entry.explicitArt === true,
    });
  });

  // Pick artworks before any new tile is drawn, so each is drawn once. A passcode or a "[N]" in
  // the decklist already chose one.
  const multiArt = newItems.filter((item) => !item.artPinned && item.cardJson.card_images?.length > 1);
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
  // The installed card reference names each card's catalog identity (loaded once at startup).
  // Wait before the final language check, since the language can change while it is loading.
  await loadReference().catch(() => {});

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

  // One tile per entry, in the list's order, each in its section with its chosen artwork. Edits
  // of the same card and first artwork already in the deck (or kept from before) apply to it.
  const specs = resolved.map(({ entry }, i) => {
    const item = newItems[i];
    const card = item.cardJson;
    item.artworkId = artworkIdAt(card, item.artIndex);
    return {
      section: sectionFor(card, entry.section, destination),
      kind: kindOf(card),
      canonicalId: catalogIdentity(card, entry.isId ? entry.query : null),
      artworkId: item.artworkId,
      rawPasscode: entry.isId ? (entry.raw ?? entry.query) : null,
      raws: entry.raws ?? undefined,
      qty: entry.qty,
    };
  });
  const added = new Map();
  // Applied to the deck as it is now: cards made meanwhile are kept, by Replace too. An Add that
  // found nothing changes nothing
  if (specs.length > 0) {
    const done = commitChange((doc) => {
      const result = replaceList
        ? replaceImported(doc, specs, deckIds)
        : appendTiles(doc, specs, deckIds);
      result.tileIds.forEach((tileId, i) => added.set(tileId, newItems[i]));
      return result;
    }, added, owner);
    if (!done) return;
  }
  if (replaceList) {
    // The cards kept are drawn again with the rest, as a new list
    await rerenderAllCards();
  } else {
    // Append: the cards already in the list keep their tiles; only the new ones are drawn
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
  // Cards missing after a confirmed replacement or an append: the ones the service failed for are
  // told apart from the ones it does not know
  const notLoaded = unique(failed.map((f) => f.query));
  const unknown = unique(notFound.filter((query) => !notLoaded.includes(query)));
  const misses = [
    unknown.length > 0 ? t(state.lang, 'errorNotFound', { cards: unknown.join(', ') }) : '',
    notLoaded.length > 0 ? t(state.lang, 'errorNotLoaded', { cards: notLoaded.join(', ') }) : '',
    outOfRange.length > 0 ? t(state.lang, 'errorArtOutOfRange', { cards: unique(outOfRange).join(', ') }) : '',
    artIgnored.length > 0 ? t(state.lang, 'warnArtNumberIgnored', { cards: unique(artIgnored).join(', ') }) : '',
  ].filter(Boolean);
  if (language?.type === 'error') {
    writeStatus(owner, [language.text, ...misses].join(' '), 'error');
    return;
  }
  if (language) misses.push(language.text);
  const summary = t(state.lang, 'loadedSummary', {
    unique: state.deck.length,
    copies: deckTotals().total,
  });
  if (misses.length > 0) {
    writeStatus(owner, `${summary} ${misses.join(' ')}`, 'warn');
  } else {
    writeStatus(owner, summary, 'success');
  }
}

// Each value once, in the order first given (a card listed under two sections is named once)
const unique = (values) => [...new Set(values)];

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
  // A draft still preparing uses the source card's previous language. A new language may load
  // while the photo or custom bases are awaiting; retire that draft before the refresh starts.
  if (newLang !== state.lang && pendingSplit && !dom.cardEditModal.open) cancelSplit(pendingSplit);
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
 * ends. A refresh that started during an import that has ended since says it on its own, or after
 * the messages that must be seen while they are on the line (see noticeLine).
 */
function reportRefresh(outcome, owner) {
  if (importing) {
    refreshOutcome = outcome;
    return;
  }
  const language = languageOutcomeText(outcome);
  if (owner !== null && owner !== statusOwner) {
    // A PDF's error took the line meanwhile (CL-Q09), or Hi-Fi switched off: what this refresh has
    // to say follows it
    if (language && statusOwner === noticeLine) addNotices([language]);
    return;
  }
  if (owner === null) {
    // The import it started in has reported already; nothing to add when all went well. After
    // messages that must be seen (that import's, or ones that came since), its result follows them
    if (!language) return;
    if (statusOwner === noticeLine) addNotices([language]);
    else writeStatus(takeStatus(), language.text, language.type);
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
  if (!file || dom.ydkFileInput.disabled) return;
  if (!commitPendingQuantities()) return;
  // The choices as they are when the file is given, not once it is read
  const choices = importChoices();
  await runImport(async (owner) => {
    // A ProxyForge project is opened with Open Project, never read as a deck list (checked inside
    // the import, so no other import starts while its first bytes are read)
    if (await isProjectFile(file).catch(() => false)) {
      writeStatus(owner, t(state.lang, 'projectExchangeHint'), 'warn');
      return;
    }
    dom.deckTextarea.value = await readFileText(file);
    await loadDeck(owner, choices);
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
    state.errataByGroup.clear();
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
    getDeckInstance: () => deckDoc.instance,
    getLang: () => state.lang,
    getWatermark: () => state.watermark,
    getCardText: () => state.cardText,
    getMagicWording: () => state.useMagicWording,
    getShowNormal: () => state.showNormal,
    getAssetMode: () => state.assetMode,
    onLosslessError: viewSourceProblem,
    refreshQualitySubscribers,
    keepFitApprovals,
    onChange: handleEditsChanged,
    // How many copies, on how many tiles, the edits of a tile change (shown by the editor)
    getEditScope: editScopeOf,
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
  // The sheets show the committed copies in order, as runs of one tile (see deckRuns)
  initPrintPreview(previewState, { tileShowsMode, tileBlocked });

  // Lo-Fi / Hi-Fi card images (see setAssetMode). The page always starts in Lo-Fi, even where the
  // browser would put back the switch as it was left; a saved Hi-Fi is selected by the saved
  // settings (see initSettings), with or without the Hi-Fi files installed
  if (dom.assetModeSwitch) {
    dom.assetModeSwitch.checked = false;
    dom.assetModeSwitch.addEventListener('change', () =>
      setAssetMode(dom.assetModeSwitch.checked ? ASSET_MODE_LOSSLESS : ASSET_MODE_STANDARD)
    );
  }
  // Escape hides the switch's help without switching, until the pointer or the focus leaves the
  // switch (the class's rule is in css/style.css)
  if (dom.assetModeGroup && dom.assetModeHelp) {
    document.addEventListener('keydown', (e) => {
      if (e.key !== 'Escape' || dom.assetModeGroup.hidden) return;
      if (getComputedStyle(dom.assetModeHelp).display === 'none') return;
      dom.assetModeGroup.classList.add('help-dismissed');
    });
    const showHelpAgain = () => dom.assetModeGroup.classList.remove('help-dismissed');
    dom.assetModeGroup.addEventListener('pointerleave', showHelpAgain);
    dom.assetModeGroup.addEventListener('focusout', (e) => {
      if (!dom.assetModeGroup.contains(e.relatedTarget)) showHelpAgain();
    });
  }

  dom.clearDeckBtn.addEventListener('click', () => {
    // Not while an import or a language refresh runs: it would put cards back afterwards
    if (isBusy()) return;
    // Clear empties the deck, its edits, the quantities being typed and the deck input
    for (const item of state.deck) item.qtyDraft = null;
    applyDoc(clearDeck(deckDoc));
    state.textOverrides.clear();
    dom.deckTextarea.value = '';
    setStatus('', 'info');
  });

  // .ydk dropzone & file picker: a dropped file is ignored while imports are blocked.
  // A button: Enter or Space opens the picker too.
  const pickFile = () => {
    if (!dom.ydkFileInput.disabled) dom.ydkFileInput.click();
  };
  dom.ydkDropzone.addEventListener('click', pickFile);
  dom.ydkDropzone.addEventListener('keydown', (e) => {
    if (e.target !== dom.ydkDropzone || e.altKey || e.ctrlKey || e.metaKey) return;
    if (e.key === 'Enter' && !e.repeat) {
      e.preventDefault();
      pickFile();
    } else if (e.key === ' ') {
      // Space acts when it is let go, as on a button; it never scrolls the sidebar
      e.preventDefault();
    }
  });
  dom.ydkDropzone.addEventListener('keyup', (e) => {
    if (e.target === dom.ydkDropzone && e.key === ' ') pickFile();
  });

  // ⌘ Return on a Mac, Ctrl+Enter elsewhere, in the deck input alone: Load, once. Plain Enter,
  // other chords, a held key, text being composed (IME) and a busy or unavailable Load are left
  // as they are
  dom.deckTextarea.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter' || e.defaultPrevented || e.repeat) return;
    if (e.isComposing || e.keyCode === 229) return;
    const mac = isMacPlatform();
    const chord = mac ? e.metaKey && !e.ctrlKey : e.ctrlKey && !e.metaKey;
    if (!chord || e.shiftKey || e.altKey) return;
    if (isBusy() || dom.loadDeckBtn.disabled) return;
    e.preventDefault();
    handleLoadDeck();
  });

  // Download .ydk and Copy YDKE (see openExchange)
  dom.exchangeYdkBtn?.addEventListener('click', () => openExchange('ydk', dom.exchangeYdkBtn));
  dom.exchangeYdkeBtn?.addEventListener('click', () => openExchange('ydke', dom.exchangeYdkeBtn));
  document.getElementById('exchange-form').addEventListener('submit', (e) => {
    e.preventDefault();
    proceedExchange();
  });
  for (const el of [dom.exchangeCancel, document.getElementById('exchange-close-btn')]) {
    el.addEventListener('click', closeExchange);
  }
  dom.exchangeSave.addEventListener('click', saveProjectFromExchange);
  dom.exchangeModal.addEventListener('click', (e) => {
    if (e.target === dom.exchangeModal) closeExchange();
  });
  dom.exchangeModal.addEventListener('close', () => {
    // Cancel, Escape, × or a click outside: the review and its consent end; the focus goes back
    const review = exchangeReview;
    exchangeReview = null;
    if (review?.trigger?.isConnected && !review.trigger.disabled) review.trigger.focus();
  });

  // The move dialog (see openMoveDialog)
  document.getElementById('move-form').addEventListener('submit', (e) => {
    e.preventDefault();
    dom.moveModal.close('move');
  });
  for (const id of ['move-close-btn', 'move-cancel-btn']) {
    document.getElementById(id).addEventListener('click', () => dom.moveModal.close(''));
  }
  dom.moveModal.addEventListener('click', (e) => {
    if (e.target === dom.moveModal) dom.moveModal.close('');
  });
  dom.moveModal.addEventListener('close', () => {
    const job = moving;
    if (dom.moveModal.returnValue === 'move') {
      finishMove();
      return;
    }
    moving = null;
    // Cancel: the focus goes back to the tile's ⇄
    if (job?.item.moveBtn?.isConnected) job.item.moveBtn.focus();
  });

  // A quantity still being typed is committed before the view changes, or the view stays
  if (dom.viewSwitch) {
    let view = dom.viewSwitch.querySelector('input:checked')?.value ?? 'cards';
    dom.viewSwitch.addEventListener(
      'change',
      (e) => {
        if (commitPendingQuantities()) {
          view = e.target.value;
          return;
        }
        e.stopImmediatePropagation();
        const back = dom.viewSwitch.querySelector(`input[value="${view}"]`);
        if (back) back.checked = true;
      },
      true
    );
  }

  // The header stays above the cards on wide screens: the focus never lands under it
  if (dom.previewToolbar && 'ResizeObserver' in window) {
    const measure = () => {
      const height = Math.ceil(dom.previewToolbar.getBoundingClientRect().height);
      document.documentElement.style.setProperty('--sticky-header-h', `${height}px`);
    };
    new ResizeObserver(measure).observe(dom.previewToolbar);
    measure();
  }
  dom.ydkFileInput.addEventListener('change', (e) => {
    handleYdkFile(e.target.files?.[0]);
    e.target.value = '';
  });
  dom.ydkDropzone.addEventListener('dragover', (e) => {
    // Always taken, so the drop below can turn a file away while busy instead of the browser
    // opening it
    e.preventDefault();
    if (dom.ydkFileInput.disabled) {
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
    backPicking = true;
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      // Drawn from the loaded image from now on (preview and both PDFs), so the URL is let go of
      URL.revokeObjectURL(url);
      // A newer pick replaced this one: nothing has used its image
      if (pick !== backPick) return;
      state.back.customImage = img;
      state.back.customFile = file;
      refreshPrintPreview();
      // The picked file's own bytes, kept for Save Project even if another back is chosen later
      file
        .arrayBuffer()
        .then(async (buffer) => {
          const bytes = new Uint8Array(buffer);
          const id = await attachmentIdOf(bytes);
          if (pick === backPick) state.back.original = { bytes, id };
        })
        .catch((err) => console.error(err))
        .finally(() => {
          if (pick === backPick) backPicking = false;
        });
    };
    // Not an image the browser can read: the back stays as it was, an earlier pick included
    img.onerror = () => {
      URL.revokeObjectURL(url);
      if (pick === backPick) {
        backPicking = false;
        setStatus(t(state.lang, 'backImageError'), 'error');
      }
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

  // One PDF job at a time, for both engines (C04 v1): only it downloads and saves the click's settings
  pdfPanel = createPdfJobPanel(dom.pdfJob, {
    t,
    lang: () => state.lang,
    act: (action, revision, jobId) => pdfJobs.act(action, revision, jobId),
  });
  pdfJobs = createPdfJobController({
    download(blob, filename) {
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = filename;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 5000);
    },
    saveSettings,
    onUpdate(view) {
      pdfPaused = !!view && !view.outcome && view.paused && !view.running;
      pdfPanel.render(view);
      syncBusyLabels();
    },
    log: (event) => console.info('[PDF job]', event),
  });
  // The 30-second threshold is checked again when the page shows again and on input
  document.addEventListener('visibilitychange', () => pdfJobs.wake());
  document.addEventListener('pointerdown', () => pdfJobs.wake(), true);
  document.addEventListener('keydown', () => pdfJobs.wake(), true);
  initProject();
  dom.exportPdfBtn.addEventListener('click', async () => {
    // A quantity still being typed is committed first, or no PDF is made
    if (!commitPendingQuantities()) return;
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
    // A custom back with no picture is a content error, refused before any job starts (no job,
    // no clock, no settings saved): the user picks an image or another back first
    if (back.mode === 'custom' && !back.customFile) {
      setStatus(t(state.lang, 'pdfCustomBackMissing'), 'warn');
      return;
    }
    const pdfOptions = {
      ...pdf,
      backMode: back.mode,
      customBackImage: back.customImage,
      watermark: view.watermark,
      // The images at the click, whatever is switched while the PDF is made
      assetMode: snapshot.assetMode,
    };
    pdfExports++;
    // Its progress and how it ends go on the status line unless newer work has taken it since
    const owner = takeStatus();
    let tokenStats = null;
    const hadFocus = document.activeElement === dom.exportPdfBtn;
    syncBusyControls();
    // Export PDF is disabled while its job runs: the focus goes to the job's heading beside it
    if (hadFocus) dom.pdfJob.heading.focus();
    try {
      // A PDF started before the Token stats arrived waits for them, for 30 seconds at most
      tokenStats = tokenStatsForExport(owner);
      // Meanwhile, cards whose text loses lines with no choice for it are asked about (a refusal
      // or a failed measure starts no job and no clock)
      if (!(await settleTextFit(snapshot, viaServer))) {
        writeStatus(owner, t(state.lang, 'fitExportCancelled'), 'info');
        return;
      }
      await tokenStats.done;
      // Sealed now: each run's model, quantity, copy IDs, photo bytes and print facts
      const items = await Promise.all(
        snapshot.tiles.map(async (tile) => {
          const { model } = await buildModel(tile.input, snapshot.view);
          return { model, qty: tile.qty, copyIds: [...tile.copyIds], photo: (await tile.photo) ?? undefined, tile };
        })
      );
      const requirements = jobRequirements(items, view.watermark, back.mode);
      const runs = items.map(({ model, tile, copyIds }) => {
        const sameSection = snapshot.tiles.filter((x) => x.section === tile.section);
        return {
          copyIds,
          name: model.name,
          sectionName: sectionName(tile.section),
          position: sameSection.indexOf(tile) + 1,
        };
      });
      const sealedItems = items.map(({ model, qty, copyIds, photo }) => ({ model, qty, copyIds, photo }));
      const options = { ...pdfOptions, customBack: back.mode === 'custom' ? back.customFile : null };
      const job = {
        jobId: `j${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`,
        engine: viaServer ? 'python' : 'browser',
        assetMode: snapshot.assetMode,
        snapshotId: snapshot.deck.snapshotId,
        settings: snapshot.settings,
        saveOrder: order,
        filename: `ygo-edison-proxies-${new Date().toISOString().slice(0, 10)}.pdf`,
        requirements,
      };
      const adapter = viaServer
        ? {
            run: ({ jobId, attempt, policy, approved, signal }) =>
              requestServerPdf({ jobId, attempt, policy, approved }, sealedItems, options, { signal }),
          }
        : createBrowserPdfAdapter({
            items: sealedItems,
            options,
            requirements,
            onProgress: (page, total) => writeStatus(owner, t(state.lang, 'exportingPdf', { page, total }), 'info'),
          });
      pdfPanel.setJob({ requirements, runs });
      writeStatus(owner, t(state.lang, 'pdfJobPreparing'), 'info');
      const outcome = await pdfJobs.start(job, adapter);
      if (outcome.status === 'downloaded') {
        const key = outcome.saveFailed ? 'pdfJobSaveFailed' : 'exportPdfDone';
        writeStatus(owner, t(state.lang, key), outcome.saveFailed ? 'warn' : 'success');
      } else if (outcome.status === 'cancelled') writeStatus(owner, t(state.lang, 'pdfJobCancelled'), 'info');
      else if (outcome.error === 'request') reportExportFailure(owner, 'pdfJobContentFailed');
      else reportExportFailure(owner, outcome.error === 'outdated' ? 'serverOutdated' : 'pdfJobTransportFailed');
    } catch (err) {
      console.error(err);
      // Nothing is changed or saved: Export PDF, enabled again, checks again
      const [key, args] =
        err instanceof ServerOutdatedError
          ? ['serverOutdated']
          : err instanceof TextFitCheckError
          ? ['fitCheckFailed']
          : ['errorGeneric', { msg: err.message }];
      // No PDF was made: said even if newer work has the status line now (CL-Q09)
      reportExportFailure(owner, key, args);
    } finally {
      // A wait for the Token stats ends with its PDF, cancelled or not
      tokenStats?.end();
      pdfExports--;
      pdfPaused = false;
      // Still unavailable if an import or a language refresh started meanwhile
      syncBusyControls();
      // The job's panel has closed: focus left in it goes back to Export PDF when it can take it
      if (dom.pdfJob.section.contains(document.activeElement) && !dom.exportPdfBtn.disabled) dom.exportPdfBtn.focus();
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
  const backend = detectLocalBackend().then((found) => {
    state.hasPythonBackend = found.python;
    if (found.python && dom.downloadLocalLink) {
      dom.downloadLocalLink.hidden = true;
    }
    updateTotalBadge();
    return found;
  });
  // The installed card reference (C02): exchange and new imports use it once it is there
  loadReference().catch((err) => console.warn('[Reference] Unavailable:', err));
  // Format and Banlist (P03): a pair change is a committed change of the project document
  selection = createSelection({
    onPairChange: () => {
      projectTick++;
    },
  });
  selectionView = createSelectionView({
    mount: document.getElementById('selection-mount'),
    controller: selection,
    translate: (key, params) => t(state.lang, key, params),
    onAssetFault: ({ marker, src }) => console.warn('[Selection] Indicator picture failed:', marker, src),
  });
  syncSelection();
  onReferenceChange(() => syncExchangeButtons());
  const coreAssets = preloadCoreAssets();
  await Promise.all([
    coreAssets,
    initCatalog(),
    initEdisonErrata(),
    whenTokenStatsSettled(),
    backend,
  ]);
  updateTotalBadge();
}

document.addEventListener('DOMContentLoaded', init);

