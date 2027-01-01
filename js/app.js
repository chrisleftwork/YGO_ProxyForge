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
  setQuantities,
  removeTile,
  moveTile,
  splitCopy,
  duplicateAdd,
  setTileArtwork,
  snapshotOf,
  restoreDeck,
} from './deck_state.js';
import { projectExchange, toYdk, toYdke, groupRows, ExchangeError, SIZE_ADVISORY } from './deck_exchange.js';
import { loadReference, getReferenceState, onReferenceChange, openSnapshot, CATALOG_SOURCE,
  CatalogSourceError } from './reference.js';
import { TOKEN_CATALOG_SOURCE } from './reference_tokens.js';
import * as offlineCatalogModels from './offline_catalog_model.js';
import { createProjectController, isProjectFile, hasStageCustody, DECLARATION_PATH } from './project/controller.js';
import { createSelection, SelectionError } from './selection.js';
import { createSelectionView, prepareSelectionPresentation } from './selection_view.js';
import { settingsDataOf, globalRecordsOf, ownerOrderOf, controlValuesOf, globalControlValuesOf,
  CONVERTED_PROJECT_VERSION, UNRESOLVED_SETTINGS_REVISION,
  deckRecordOf, captureProjectRecordsForSave, attachmentRefs,
  readDeclaration, readInstalledFile, sha256Hex } from './project/bindings.js';
import { attachmentIdOf, ATTACHMENT_ID, IMAGE_MIMES, probeImage } from './project/attachments.js';
import { ProjectError, parseStrictJson, archiveSize } from './project/archive.js';
import { resolveDeckCards, fetchAllArtworks, buildCorsSafeImageUrls, fetchCurrentCatalogText } from './api.js';
import {
  mapYgoProToRenderModel, compositionSources, compositionBase,
  COMPOSITION_VERSION, CompositionError, validateCompositionRecord,
  generatedSourcePrintedOriginal, nameRecipeProviderMatches, setCodeReceiptOf, catalogArtworkSelectionOf,
  checkedFrontProjection, frameSourceId, selectedTitlePlan, selectedTitleSharedSourceEntries, attributeLabelFor,
  currentCatalogText, planCheckedOrdinaryFront, artRect,
} from './model.js';
import { PENDULUM_SIZES, NAME_STYLE_FIELDS, defaultTypography, normalizeEditionChoice, resolveEdition, validateTypographyRecord,
  OrdinaryTextUnavailable, ordinaryFacePolicy } from './typography.js';
import { planCheckedProjectResources, prepareCheckedOwnerInputs, isPreparedOwnerInputBound,
  prepareCheckedMaterialInputs, discardPreparedOwnerInputs, immutablePdfValue, createPdfClickOwner,
  createCheckedFrontOwner } from './project_host_inputs.js';
import * as projectHostInputs from './project_host_inputs.js';
import { isBlankToken, createBlankTokenCardJson, mapBlankTokenToRenderModel } from './blank_token.js';
import { isCustomCard, createCustomCardJson, creatorTypeOf, mapCustomCardToRenderModel, customCreatorTypeLine,
  checkedCustomCreatorBase, CUSTOM_CARD_TYPES } from './custom_card.js';
import { initCatalog, formatSetCode } from './catalog.js';
import {
  selectHistory, PACK_IDS,
  beginHistorySlotReceipt, isCurrentHistoryReceipt,
} from './errata.js';
import {
  createHistoryBook, DEFAULT_MODE, TEXT_MODES, ERRATA_MODE_SETTING, modeLabel, textRecordOf,
  baseTextOf, composeRow, validateTextRecord, describeRow, createTileHistoryControl,
} from './history_controls.js';
import { initTokenStats, needsTokenStats, refetchTokenStats, withTokenStats } from './tokens.js';
import {
  preloadCoreAssets,
  initAdaptiveFavicon,
  releaseObjectUrl,
  decodeImageBlob,
  ASSET_MODE_STANDARD,
  ASSET_MODE_LOSSLESS,
  AssetSourceError,
  ASSET_FETCH_TIMEOUT_MS,
  createConvertedArtworkAdmission,
  isRecoveredCatalogViewCurrent,
  loadOriginalArtwork,
  retryAssetSources,
  backSource, isKnownSource, resolveSource, sourceGeneration, sourcePath, sourceVariants, variantFor,
} from './assets.js';
import {
  CARD_WIDTH,
  CARD_HEIGHT,
  prepareCard,
  prepareRetainedCatalogCard,
  prepareCheckedFront,
  prepareSelectedTitle,
  assertSelectedTitleCurrent,
  measureCardText,
  usesEffectSyntax,
  textFitLayouts,
  fitApprovalLayout,
  fitApprovals,
} from './renderer.js';
import * as checkedRenderer from './renderer.js';
import {
  initCardEditDialog,
  openCardEditDialog,
  refreshCardEditDialog,
  refreshCardEditHistory,
  refreshCardEditAssets,
  refreshCardEditArtSource,
  applyCardEdits,
  applyCardText,
  editKeyOf,
  captureCompositionRow,
  currentCutoutOpening,
  backgroundFrameFor,
} from './card_edit.js';
import { openArtChooser } from './art_chooser.js';
import { prepareLiveDocumentArt, prepareCheckedDocumentArt, prepareProspectiveArtSource,
  transferredRestoredOriginal } from './art_editor.js';
import {
  ART_ACCEPT, ArtSourceError, ATTEMPT_TIMEOUT_MS, artFailureKey, captureGenerated, captureUploadBlob,
  captureCatalog, captureConvertedCatalog, catalogArtAddress, captureBytes,
} from './art_sources.js';
import { cloneGroupImages, defaultGroupImages, sameGroupImages, validateImagesRecord, checkedArtPlan, drawingImageBase,
  checkedUploadWithoutBase, hasUploadedForeground, pdfFrontArtLayers, pdfPictureOwners,
  CONVERTED_CATALOG_PROVENANCE, ArtStateError, sameFrameOpacity, activeModeValues,
  cutoutPlacement, cutoutRoles } from './art_placement.js';
import { createCutoutStore, restoreCutoutStore } from './project/cutout.js';
import { mountCutoutStudio } from './cutout/studio.js';
import { createCutoutModelManager } from './cutout/models.js';
import { createCutoutQueue } from './cutout/jobs.js';
import { createCutoutExchange, CutoutPngError } from './cutout/exchange.js';
import { createCutoutBulk } from './cutout/bulk.js';
import { sameCutoutOriginal, hasConflictingCutoutDraft, planCutoutGroups } from './cutout/cards.js';
import { initDuplicateDialog, openDuplicateDialog } from './duplicate_card.js';
import { computeLayout, downloadCutFile, createBrowserPdfAdapter, checkedJobRequirements,
  prepareCheckedRestoreRecovery } from './pdf.js';
import { createPdfJobController, createPdfJobPanel } from './pdf_job.js';
import {
  detectLocalBackend,
  ServerOutdatedError,
  TextFitCheckError,
} from './pdf_server.js';
import * as pdfServer from './pdf_server.js';
import { initPrintPreview, refreshPrintPreview } from './print_preview.js';
import { initTheme } from './theme.js';
import { DEFAULT_PDF_IMAGE_FORMAT, PDF_IMAGE_FORMAT_CONTROL, normalizePdfImageFormat,
  initSettings, nextSettingsOrder, readSettings, saveSettings, syncResetButtons, watchSettingsValues } from './settings.js';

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

  withEdit(key, edits) {
    const next = new CardEdits();
    for (const [id, value] of this) Map.prototype.set.call(next, id, value);
    next.#changed = new Map(this.#changed);
    next.#cleared = this.#cleared;
    next.#count = this.#count;
    if (Object.keys(edits).length) next.set(key, edits);
    else next.delete(key);
    return next;
  }
}

const state = {
  lang: 'en',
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
    imageFormat: DEFAULT_PDF_IMAGE_FORMAT,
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

let historyProjection = null;
let historyProjectionFailed = false;
let historyModeIntent = DEFAULT_MODE;
let historyModeRevision = 0;
let historyIntent = 0;
let historyLanguageLoading = 0;
let historyLocaleRevision = 0;
const historyWaiters = new Set();
const historySourceRows = new WeakMap();
const preparedHistoryBases = new WeakMap();
let registeredHistoryGroups = new Map();
let historyReselect = new Set();
let historyRetries = new Set();
let historyPublished = null;
// A failed root reversal must retain its owners. Never dispose a possibly
// active candidate or authorize another project operation over it.
let projectRollbackFailure = null;
let catalogTextUpdate = null;
const isBusy = () => importing || refreshingRevision !== 0 || historyProjection !== null || historyBook.pending ||
  projectRollbackFailure !== null;
// The accepted PDF owns interaction through preparation, its attempts and any recovery.
let activePdfExport = null;
// The PDF job is waiting for the user's choice (see createPdfJobPanel): no spinner, no overlay
let pdfPaused = false;
let checkPdfImagePublication = null;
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

let markedLiveFrontCohort = null;
const invalidMarkedLiveFrontCohorts = new WeakSet();
let deckDoc = createDeck();
let historyInstance = deckDoc.instance;
// Only the actual installed C02 loader and the independently generated app
// module can establish this book's source context. Pin each once per live root.
let historyReferenceState = null;
let historyExpectations = null;
let historyReceiptContext = null;

function currentHistoryContext() {
  const context = historyReceiptContext;
  const ready = getReferenceState();
  return context && context.instance === historyInstance && deckDoc.instance === historyInstance && ready === context.ready &&
    ready.state === 'ready' && ready.view === context.reference ? context : null;
}

function isFrozenStringRecord(record, keys) {
  if (!record || Object.getPrototypeOf(record) !== Object.prototype ||
      !Object.isFrozen(record) || Reflect.ownKeys(record).length !== keys.length) return false;
  return keys.every((key) => {
    const field = Object.getOwnPropertyDescriptor(record, key);
    return field && field.enumerable && Object.hasOwn(field, 'value') && typeof field.value === 'string';
  });
}

function bindHistoryReference() {
  if (deckDoc.instance !== historyInstance || historyReceiptContext) return;
  // Read current state rather than accepting a possibly queued listener value.
  const ready = getReferenceState();
  if (ready.state !== 'ready') return;
  historyReferenceState ??= ready;
  if (ready !== historyReferenceState || !historyExpectations) return;
  const { referenceExpectation, datasets } = historyExpectations;
  const reference = ready.view;
  const { descriptor, resources } = reference;
  const { manifest, index } = resources;
  if (descriptor.contract !== 'C02' || descriptor.version !== 1 ||
      descriptor.datasetId !== referenceExpectation.datasetId ||
      descriptor.datasetVersion !== referenceExpectation.version ||
      manifest.path !== 'manifest.json' || index.path !== 'index.json' ||
      manifest.sha256 !== referenceExpectation.manifestSha256 ||
      index.sha256 !== referenceExpectation.indexSha256 || descriptor.sha256 !== index.sha256 ||
      !Number.isSafeInteger(manifest.bytes) || manifest.bytes <= 0 ||
      !Number.isSafeInteger(index.bytes) || index.bytes <= 0 ||
      typeof reference.resolve !== 'function' || getReferenceState() !== ready) return;
  historyReceiptContext = Object.freeze({ instance: historyInstance, ready, reference, datasets });
}

async function loadHistoryExpectation() {
  const instance = historyInstance;
  const owner = historyBook;
  try {
    // Fixed first-party installation artifact, generated and reviewed by P08.
    // Missing or invalid means unavailable; fetched declarations cannot supply pins.
    const module = await import('./runtime_history_expectation.js');
    if (deckDoc.instance !== instance || historyInstance !== instance || historyBook !== owner || historyExpectations) return;
    const { referenceExpectation, historyExpectation } = module;
    const digest = (value) => /^[0-9a-f]{64}$/.test(value);
    const version = (value) => /^[^\u0000-\u001f\s]{1,128}$/.test(value);
    if (!isFrozenStringRecord(referenceExpectation, ['datasetId', 'version', 'manifestPath', 'manifestSha256',
      'indexPath', 'indexSha256', 'declarationSha256']) ||
      referenceExpectation.datasetId !== 'pf-reference' || !version(referenceExpectation.version) ||
      referenceExpectation.manifestPath !== 'assets/reference/manifest.json' ||
      referenceExpectation.indexPath !== 'assets/reference/index.json' ||
      !digest(referenceExpectation.manifestSha256) || !digest(referenceExpectation.indexSha256) ||
      !digest(referenceExpectation.declarationSha256) || typeof historyExpectation !== 'function') return;
    const datasets = new Map();
    for (const [id, path] of Object.entries(PACK_IDS)) {
      const expected = historyExpectation(id);
      if (!isFrozenStringRecord(expected, ['datasetId', 'version', 'path', 'sha256', 'declarationSha256']) ||
          expected.datasetId !== id || expected.path !== path || !version(expected.version) ||
          !digest(expected.sha256) || expected.declarationSha256 !== referenceExpectation.declarationSha256) return;
      datasets.set(id, expected);
    }
    if (deckDoc.instance !== instance || historyInstance !== instance || historyBook !== owner) return;
    invalidateMarkedLiveFrontCohort();
    historyExpectations = Object.freeze({ referenceExpectation, datasets });
    bindHistoryReference();
    if (state.deck.some((item) => compositionRows.get(item)?.liveCatalogSource ||
        compositionRows.get(item)?.unresolvedCatalogSource)) scheduleImagePublication();
  } catch (error) {
    console.warn('[History] Verified expectation unavailable:', error);
  }
}

// The real source book can dispatch only after the same-root verified context
// exists. Binding it never refreshes an earlier choice or synthesizes a receipt.
function createRootHistoryBook(instance) {
  let book;
  const isActive = () => Boolean(book) && historyBook === book && deckDoc.instance === instance && historyInstance === instance;
  const contextOf = () => isActive() ? currentHistoryContext() : null;
  book = createHistoryBook({
    selectHistory,
    receiptBroker: Object.freeze({
      get reference() { return contextOf()?.reference ?? null; },
      expected(id) { return contextOf()?.datasets.get(id) ?? null; },
      request(expected, { retry }) {
        const context = contextOf();
        if (!context || !expected || context.datasets.get(expected.datasetId) !== expected) {
          throw new Error('Verified history declaration unavailable');
        }
        return beginHistorySlotReceipt(expected.datasetId, {
          operation: retry ? 'retry' : 'observe',
          reference: context.reference,
          expected,
        });
      },
      isCurrent(handle, receipt) {
        const context = contextOf();
        if (!context || !isCurrentHistoryReceipt(handle, receipt) ||
            handle.reference !== context.reference || receipt.reference !== context.reference) return false;
        const expected = context.datasets.get(handle.datasetId);
        return expected !== undefined && Object.keys(expected).every((key) =>
          handle.expected[key] === expected[key] && receipt.expected[key] === expected[key]);
      },
    }),
    isActive,
    onChange: () => {
      if (isActive()) invalidateMarkedLiveFrontCohort();
      wakeHistoryProjection();
      if (!historyProjection && dom.loadDeckBtn) syncBusyControls();
    },
    onObserverError: (error) => console.error('[History]', error),
  });
  return book;
}

let historyBook = null;
historyBook = createRootHistoryBook(historyInstance);
historyBook.configure({ mode: DEFAULT_MODE, language: state.lang });
// Typing, Escape and accepted draft retirement can change input intent without changing C01.
let quantityDraftEpoch = 0;
let quantityTransaction = false;
// A propagated presentation failure after logical acceptance blocks dependent capture.
let quantityViewIncomplete = false;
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
let tilesById = new Map();
// C05 belongs to a successful logical model publication on this runtime item.
const compositionRows = new WeakMap();
const checkedLocalBases = new WeakMap();
// The live source owns its own verified bytes and ready-view identity. Neither
// the detached operation nor its material reader survives in this map.
const checkedCatalogSources = new WeakMap();
const convertedArtworkActions = new Map();
const selectedArtworkOwners = new WeakMap();
// A recovered proxy drawable belongs to its live tile. It carries no checked source custody.
const recoveredCatalogSelections = new WeakMap();
const catalogBaseOrigins = new WeakMap();
// The verified installed JPEG stays with its source. Its current paint
// witness can move to a newly verified front of the same entry.
const restoredConvertedPaints = new WeakMap();
const DIRECT_CATALOG_ORIGINAL = 'direct-catalog-original';
const INSTALLED_CATALOG_ORIGINAL = 'installed-catalog-original';
const INSTALLED_UNRESOLVED_ORIGINAL = 'installed-unresolved-original';
const CONVERTED_ARTWORK_ACTION_MS = 2 * (ATTEMPT_TIMEOUT_MS + ASSET_FETCH_TIMEOUT_MS) + 5000;
const CHECKED_CATALOG_ARTWORK_ADDRESS = /^https:\/\/images\.ygoprodeck\.com\/images\/(?:cards|cards_cropped)\/[1-9][0-9]*\.jpg$/;
// Keep one tile's original restored source when it chooses another retained
// artwork. The live tile owns this reference; no gallery is written to a project.
const retainedRestoredArtwork = new WeakMap();
let compositionEpoch = 0;
// A retained local photo is the immutable Blob behind the exact accepted URL.
// Retire this reference with the legacy photo's owner, not with a redraw.
let photoOriginals = new Map();
let photoSourceEpoch = 0;
// Full accepted C07 group inputs with private copies of named layer originals.
// Legacy groups continue to obtain their inputs from the accepted photo draw.
let committedArtGroups = new Map();
let projectCutoutStore = createCutoutStore();
// Services are mounted once. Each call goes to the currently installed project.
const cutoutStore = Object.freeze(Object.fromEntries([
  'getResult', 'listResults', 'publishResult', 'internPlane', 'readPlane', 'loadDraft', 'saveDraft',
  'capture', 'estimateBytes', 'importBundle', 'retainOriginal', 'getOriginalForTile',
  'getOriginalBytes', 'forkDraft', 'discardDraft', 'discardTileDrafts',
].map((name) => [name, (...args) => projectCutoutStore[name](...args)])));
const cutoutBindings = new WeakMap();
const cutoutEditSettled = new EventTarget();
let cutoutApplyWaiters = 0;
let cutoutQueue;
let cutoutStudio;
let cutoutExchange;
let cutoutBulk;
let cutoutModels;
let cutoutProject;
const issuedArtSources = new WeakMap();
let imagePublication = null;
let imagePreparation = null;
let imagePublicationFailure = null;
let imagePublicationEpoch = 0;
let imagePublicationQueued = false;
// Failed disposers also record whether they concern the live publication.
// Detached candidate cleanup must not change the intact old root's stamp.
const imageCleanup = new Map();
let liveFrontPreparation = null;
let ordinaryDisplayRecovery = null;
const attemptedDisplayRecoveries = new WeakSet();
const ordinaryDisplayPaints = new WeakMap();
let liveFrontFailure = null;
let prepareMarkedLiveAttempt = null;
const liveCheckedAdmissions = new WeakMap();
const liveCheckedAppIssuer = Object.freeze({
  consume(admission) {
    const owner = liveCheckedAdmissions.get(admission);
    if (!owner || owner.consumed) throw new ProjectError('changed');
    owner.consumed = true;
    if (!liveCheckedAppIssuer.assertCurrent(admission, owner.snapshot)) throw new ProjectError('changed');
    return owner.snapshot;
  },
  assertCurrent(admission, snapshot) {
    const owner = liveCheckedAdmissions.get(admission);
    if (!owner?.consumed || owner.snapshot !== snapshot) return false;
    owner.requireCurrent();
    return true;
  },
});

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
    errataChoice: null,
    textLocale: null,
    customArtUrl: null,
    model: null,
    canvas: null,
    historyControl: null,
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
function applyDoc(next, added = new Map(), { keepViewIncomplete = false, artworkHandoff = null } = {}) {
  const previous = deckDoc;
  const handoff = prepareSelectedArtworkHandoff(previous, next, added, artworkHandoff);
  if (previous !== next) invalidateMarkedLiveFrontCohort();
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
    item.origin = tile.kind;
    item.canonicalId = tile.canonicalId;
    if (isCustomCard(item.cardJson)) {
      const type = state.customTypesByGroup.get(item.editKey) ?? item.cardJson.customCard;
      state.customTypesByGroup.set(item.editKey, type);
      if (item.cardJson.customCard !== type) item.cardJson = { ...item.cardJson, customCard: type };
    }
    if (added.has(tile.tileId) && item.customArtUrl && !state.photosByGroup.has(item.editKey) &&
        !committedArtGroups.has(item.editKey)) {
      state.photosByGroup.set(item.editKey, item.customArtUrl);
    }
    if (added.has(tile.tileId) && item.errataChoice != null && !state.errataByGroup.has(item.editKey)) {
      state.errataByGroup.set(item.editKey, item.errataChoice);
    }
    item.customArtUrl = state.photosByGroup.get(item.editKey) ?? null;
    item.errataChoice = state.errataByGroup.get(item.editKey) ?? null;
    if (handoff?.target === item) receiveSelectedArtworkHandoff(item, next, handoff);
    else rebindSelectedArtwork(item, previous, next);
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
  for (const key of committedArtGroups.keys()) {
    if (!Object.hasOwn(next.editGroups, key)) committedArtGroups.delete(key);
  }
  for (const [key, committed] of committedArtGroups) {
    for (const [tileId, base] of committed.bases) {
      const item = tilesById.get(tileId);
      if (!item || item.editKey !== key || item.artworkId !== base.artworkId) committed.bases.delete(tileId);
    }
  }
  if (state.deck.length === 0 && historyProjectionFailed) {
    historyProjectionFailed = false;
    dom.errataModeProjectionFailed.hidden = true;
  }
  const occupiedGroups = new Set(state.deck.map((item) => item.editKey));
  let droppedHistory = false;
  for (const id of registeredHistoryGroups.keys()) {
    if (!occupiedGroups.has(id)) {
      historyBook.dropGroup(id);
      registeredHistoryGroups.delete(id);
      droppedHistory = true;
    }
  }
  syncGrid();
  updateTotalBadge();
  syncHistoryNotice();
  if (!keepViewIncomplete) quantityViewIncomplete = false;
  retainUnchangedArtworkPreviews(previous);
  const mayRestoreSource = gone.some(([, item]) => occupiedGroups.has(item.editKey) && !registeredHistoryGroups.has(item.editKey));
  if (historyProjection || droppedHistory || mayRestoreSource) requestHistoryProjection().catch((error) => console.error(error));
  scheduleImagePublication();
}

/**
 * A change of the deck's content that its rows do not show (edits saved, a photo, an errata
 * choice, a custom card's artwork): the deck takes its next revision, so a PDF or an exchange
 * reviewed before it is out of date.
 */
function touchDeck(next = bumpRevision(deckDoc), { editedGroup = null } = {}) {
  const previous = deckDoc;
  if (editedGroup !== null && previous !== next) preserveArtworkRedrawPaints({ doc: next, editedGroup });
  if (previous !== next) invalidateMarkedLiveFrontCohort();
  deckDoc = next;
  for (const item of state.deck) rebindSelectedArtwork(item, previous, next);
  syncSelection();
  if (historyProjection) {
    historyIntent++;
    wakeHistoryProjection();
  }
  scheduleImagePublication();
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
let sectionHeads = {};

function createSectionHeading(section) {
  const head = document.createElement('h2');
  head.className = 'deck-section-heading';
  head.dataset.section = section;
  head.tabIndex = -1;
  return head;
}

function sectionHead(section) {
  if (!sectionHeads[section]) {
    sectionHeads[section] = createSectionHeading(section);
  }
  return sectionHeads[section];
}

/**
 * Puts the cards area in the deck's order: each section that has cards under its heading, with
 * its count of copies. Tiles already shown keep their element (and canvas); only the elements
 * out of place move.
 */
function syncGrid({ publishSelection = true } = {}) {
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
      if (item.quality?.missingArtwork && !currentSelectedArtworkMissing(item)) syncTileQuality(item);
      currentRecoveredCatalogSelection(item);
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
  if (publishSelection) syncSelection();
  syncDeckSummary();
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
  dom.errataModePicker = document.getElementById('errata-mode-picker');
  dom.errataModeUnavailable = document.getElementById('errata-mode-unavailable');
  dom.errataModeProjectionFailed = document.getElementById('errata-mode-projection-failed');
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
  dom.retryAllArtwork = document.getElementById('retry-all-artwork-btn');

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
  dom.pdfImageFormat = document.getElementById(PDF_IMAGE_FORMAT_CONTROL);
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
  dom.pdfFrontStatus = document.getElementById('pdf-front-status');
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
  dom.replaceConfirmDetails = document.getElementById('replace-confirm-details');
  dom.cardEditModal = document.getElementById('card-edit-modal');
  dom.textFitModal = document.getElementById('text-fit-modal');
  dom.textFitTitle = document.getElementById('text-fit-title');
  dom.textFitHint = document.getElementById('text-fit-hint');
  dom.textFitList = document.getElementById('text-fit-list');
  dom.textFitAcceptBtn = document.getElementById('text-fit-accept-btn');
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
function setStatus(message, type = 'info', summaryNotes = null) {
  if (!summaryNotes || dom.statusMessage.textContent !== message || statusType !== type) {
    dom.statusMessage.textContent = message;
    dom.statusMessage.className = `status-message status-${type}`;
  }
  statusType = type;
  deckSummaryNotes = summaryNotes;
}

// The status line and the progress bar belong to the work that took them last: an import, a
// language refresh, a PDF or a Token stats refetch takes them when it starts (takeStatus), and an
// older one still running then writes nothing more there, whether it ends in success, an error or
// a cancellation. A language refresh during an import leaves them to the import, which reports
// how the refresh went when it ends.
let statusOwner = 0;
let statusOwners = 0;
let deckSummaryNotes = null;

/** Takes the status line and the progress bar for new work, hiding an older one's progress */
function takeStatus() {
  statusOwner = ++statusOwners;
  deckSummaryNotes = null;
  dom.progressContainer.hidden = true;
  return statusOwner;
}

/**
 * Writes the status line for the work that took it as `owner`, if that work still has it. The
 * messages that must be seen on that line stay after what it writes (see noticeLine).
 */
function writeStatus(owner, message, type = 'info', summaryNotes = null) {
  // What an import says last, kept even when newer work has taken its line (see runImport)
  if (owner !== null && owner === importLine) importResult = { message, type };
  if (owner !== statusOwner) return false;
  if (owner === noticeLine) setStatus(`${message} ${notices.text}`.trim(), graver(type, notices.type), summaryNotes);
  else setStatus(message, type, summaryNotes);
  return true;
}

function writeDeckSummary(owner, notes = []) {
  const artworkUnavailable = state.deck.some((item) => currentSelectedArtworkMissing(item));
  const summary = t(state.lang, 'loadedSummary', {
    unique: state.deck.length, copies: deckTotals().total, artworkUnavailable,
  });
  const type = notes.reduce((type, note) => graver(type, note.type), artworkUnavailable ? 'warn' : 'success');
  writeStatus(owner, [summary, ...notes.map(({ text }) => text)].join(' '), type, notes);
}

function syncDeckSummary() {
  syncArtworkRetryAll();
  if (deckSummaryNotes) writeDeckSummary(statusOwner, deckSummaryNotes);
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
  setStatus(`${dom.statusMessage.textContent} ${text}`.trim(), graver(statusType, type), deckSummaryNotes);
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
  retireStaleCatalogTextUpdate();
  const busy = isBusy();
  const importBlocked = busy || pendingSplit !== null;
  state.isLoading = busy;
  dom.loadDeckBtn.disabled = importBlocked;
  dom.clearDeckBtn.disabled = busy;
  syncExchangeButtons();
  dom.ydkFileInput.disabled = importBlocked;
  dom.ydkDropzone.classList.toggle('is-busy', importBlocked);
  dom.ydkDropzone.setAttribute('aria-disabled', String(importBlocked));
  syncArtworkRetryAll();
  syncBusyLabels();
}

function syncPdfExportControl() {
  wakeCutoutApply();
  checkPdfImagePublication?.();
  const button = dom.exportPdfBtn;
  if (!button) return;
  const busy = isBusy() || historyProjectionFailed || !historyViewIsCurrent() ||
    activePdfExport !== null || pendingEditorOpenings > 0 || state.deck.length === 0;
  const tiles = busy ? [] : tilesOf(deckDoc);
  const frontBlock = busy ? null : pdfFrontBlock(tiles);
  const message = frontBlock?.error ? pdfFrontFailureText(frontBlock.error, tiles) : '';
  const preparing = frontBlock !== null && !frontBlock.error;
  const exporting = activePdfExport !== null && !pdfPaused;
  const label = t(state.lang, exporting ? 'busyMakingPdf' : preparing ? 'pdfJobPreparing' : 'exportPdfBtn');
  button.disabled = busy || (frontBlock !== null && !frontBlock.waitForBack);
  if (button.textContent !== label) button.textContent = label;
  button.classList.toggle('is-working', exporting || preparing);
  button.setAttribute('aria-busy', String(exporting || preparing));
  if (dom.pdfFrontStatus && dom.pdfFrontStatus.textContent !== message) dom.pdfFrontStatus.textContent = message;
}

// Open's presentation covers the preview without blocking the project's own readiness checks.
let projectOpening = false;

/**
 * Load Deck and Export PDF show their activity on the button and in the preview.
 * Open Project uses the same preview takeover with its own Cancel button.
 */
function syncBusyLabels() {
  let loadWork = null;
  if (importing) loadWork = 'busyLoadingCards';
  else if (refreshingRevision) loadWork = 'busyChangingLanguage';
  else if (historyProjection !== null) loadWork = 'busyChangingHistory';
  const exporting = activePdfExport !== null && !pdfPaused;
  const work = projectOpening ? 'projectBusyOpening' : loadWork ?? (exporting ? 'busyMakingPdf' : null);
  dom.loadDeckBtn.textContent = t(state.lang, loadWork ?? 'loadDeckBtn');
  dom.loadDeckBtn.classList.toggle('is-working', loadWork !== null);
  dom.loadDeckBtn.setAttribute('aria-busy', String(loadWork !== null));
  syncPdfExportControl();
  dom.previewBusy.hidden = work === null;
  dom.previewBusyText.textContent = work ? t(state.lang, work) : '';
  dom.previewContent.setAttribute('aria-busy', String(work !== null));
  syncCoveredCards(projectOpening || loadWork !== null);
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
  syncPdfExportControl();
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

// The composition belongs to the displayed model, even while the next projection is
// drawing. A draft replaces its manual keys (including an empty record after Reset).
function historyNote(owner, edits = null) {
  if (owner.origin !== 'catalog' || tilesById.get(owner.tileId) !== owner) return '';
  const entry = compositionRows.get(owner);
  if (owner.historyDrawFailed) return t(state.lang, 'errataModeProjectionFailed');
  if (!entry?.historyRow || entry.binding.instance !== deckDoc.instance ||
      entry.historyRow.editGroupId !== owner.editKey) return t(state.lang, 'historyCurrentUnavailable');
  const { lang, errataMode } = entry.binding;
  const row = entry.textRow ?? entry.historyRow;
  const words = describeRow(row, { lang, globalMode: errataMode,
    edits: edits ?? (entry.textRow ? null : entry.binding.edits) });
  return [words.source, words.language, words.reason].filter(Boolean).join(' · ');
}

// A Split draft follows its source tile. The editor callback still checks the
// transaction before reading that source, including after a quality-only redraw.
function refreshEditorHistoryFor(owner) {
  if (tilesById.get(owner.tileId) !== owner) return;
  const split = pendingSplit?.source === owner && pendingSplit.transaction;
  refreshCardEditHistory(split ? pendingSplit.item : owner);
}

function syncCardHistory(item, projection = historyPublished, copies = null) {
  const control = item.historyControl;
  if (!control) return;
  const row = item.historyDrawFailed ? null : historyRowFor(item, projection);
  if (row) {
    control.update(row, { lang: state.lang, globalMode: projection.mode,
      edits: state.textOverrides.get(item.editKey), copies: copies ?? editScopeOf(item).copies });
    return;
  }
  // Missing current source is not a C06 row. The genuine choice remains
  // available, with an explicit unavailable caption until a row can settle.
  control.updateUnavailable({
    lang: state.lang,
    globalMode: historyModeIntent,
    choice: item.errataChoice,
    projectionFailed: item.historyDrawFailed,
  });
}

function syncHistoryNotice() {
  dom.errataModeUnavailable.hidden = historyModeIntent === 'none' ||
    !state.deck.some((item) => item.origin === 'catalog' && item.errataChoice === null &&
      !historyRowFor(item, historyPublished)?.history);
}

/**
 * What a deck item's card is drawn from, apart from the sidebar (see cardView): its card,
 * artwork, photo, errata choice and edits, as they are now.
 */
function tileInput(item, projection = historyPublished) {
  // The chosen artwork by its ID: where it is now, even if the card's artworks came in another order
  const at = artIndexOfId(item.cardJson, item.artworkId ?? null);
  if (at >= 0) item.artIndex = at;
  return {
    cardJson: item.cardJson,
    artIndex: item.artIndex,
    errataChoice: item.errataChoice,
    historyRow: historyRowFor(item, projection),
    customArtUrl: item.customArtUrl,
    restoredSource: item.restoredSource ?? null,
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
    errataMode: historyBook.globalMode,
    historyEpoch: historyBook.sourceEpoch,
    useMagicWording: state.useMagicWording,
    showNormal: state.showNormal,
    cardText: { ...state.cardText },
    watermark: { ...state.watermark },
  };
}

// The inputs to C05's generated base and the same committed edits used by buildModel.
// Committed card data and edit records are replaced by their owners. Catalog Token
// stats can also change independently in the registry, so read those effective values.
function compositionBinding(item) {
  const key = editKeyOf(item);
  const card = item.cardJson;
  const source = isMadeHere(card) ? card : withTokenStats(card);
  return {
    instance: deckDoc.instance,
    tileId: item.tileId,
    editGroupId: key,
    draw: item.draws,
    card,
    restoredSource: item.restoredSource ?? null,
    origin: item.origin,
    canonicalId: item.canonicalId,
    textLocale: item.textLocale,
    errataChoice: item.errataChoice,
    customType: state.customTypesByGroup.get(key),
    artworkId: item.artworkId,
    artIndex: item.artIndex,
    customArtUrl: item.customArtUrl,
    artGroup: committedArtGroups.get(key),
    errataMode: item.errataChoice ?? historyBook.globalMode,
    historyEpoch: historyBook.sourceEpoch,
    lang: state.lang,
    langRevision,
    useMagicWording: state.useMagicWording,
    showNormal: state.showNormal,
    attribute: source.attribute,
    level: source.level,
    atk: source.atk,
    def: source.def,
    edits: state.textOverrides.get(key),
    editRevision: state.textOverrides.revision(key),
  };
}

function compositionBindingIsCurrent(item, binding) {
  if (tilesById.get(item.tileId) !== item) return false;
  if (item.restoredSource?.offlineCatalog && !currentOfflineSource(item.restoredSource, item.cardJson, item.artIndex)) return false;
  const current = compositionBinding(item);
  if (isCustomCard(current.card) && current.customType !== current.card.customCard) return false;
  return Object.keys(binding).every((key) => Object.is(binding[key], current[key]));
}

function disposeCompositionRow(item, affectsLive) {
  const entry = compositionRows.get(item);
  if (!entry) return false;
  if (affectsLive && tilesById.get(item.tileId) === item) invalidateMarkedLiveFrontCohort();
  retireCheckedFrontReceipt(entry, affectsLive);
  const base = entry.imageSource?.base;
  const releasePicture = base?.converted?.release ?? base?.original?.release;
  if (releasePicture) releaseImageOwner(releasePicture, affectsLive);
  return compositionRows.delete(item);
}

function retireCompositionRow(item) {
  if (disposeCompositionRow(item, true)) {
    compositionEpoch++;
    refreshEditorHistoryFor(item);
    scheduleImagePublication();
  }
}

function generatedTextSource(binding, base) {
  const locale = isMadeHere(binding.card)
    ? { cardId: null, locale: null, status: 'local', requestedLocale: binding.lang }
    : binding.textLocale;
  const generated = binding.origin === 'catalog' || binding.origin === 'catalogToken';
  const validLocale = locale && locale.requestedLocale === binding.lang &&
    (generated
      ? SUPPORTED_LANGS.includes(locale.locale) &&
        ((locale.status === 'ok' && locale.locale === binding.lang) ||
          (locale.status === 'untranslated' && locale.locale !== binding.lang) ||
          locale.status === 'lookup-error')
      : locale.status === 'local' && locale.locale === null);
  return validLocale && kindOf(binding.card) === binding.origin &&
    [base.desc, base.pendDesc, base.name, base.typeLine].every((value) => typeof value === 'string')
    ? Object.freeze({
      origin: binding.origin,
      canonicalClaim: binding.canonicalId,
      sourceCardId: locale.cardId,
      requestedLocale: binding.lang,
      current: Object.freeze({ locale: locale.locale, status: locale.status, desc: base.desc, pendDesc: base.pendDesc }),
      literalBase: Object.freeze({ name: base.name, typeLine: base.typeLine }),
    }) : null;
}

// A detached unresolved ordinary entry still has a real service source.
// This identity is used for its own source custody, with no C02 owner claim.
function unresolvedCatalogServiceId(item) {
  if (item.origin !== 'catalog' || item.canonicalId !== null || item.artLinkId !== null ||
      deckDoc.editGroups[item.editKey]?.defaultKey !== null) return null;
  const id = item.cardJson.id;
  const validId = typeof id === 'number' ? Number.isSafeInteger(id) && id > 0
    : typeof id === 'string' && /^[1-9]\d*$/.test(id);
  return validId ? String(id) : null;
}

function unresolvedCatalogTextService(item, source, reference) {
  const serviceId = unresolvedCatalogServiceId(item);
  if (!serviceId || source?.origin !== 'catalog' || source.canonicalClaim !== null) return null;
  if (source.sourceCardId === serviceId) return serviceId;
  // The accepted translated entry can have a different service ID only when
  // the same current C02 view independently verifies its relationship.
  const owner = reference?.resolve(serviceId).canonicalId;
  return owner && reference.resolve(source.sourceCardId).canonicalId === owner ? serviceId : null;
}

/** Bind checked live custody to the eligible import and the current C02 view. */
function isUnresolvedImportSource(item, serviceId, reference) {
  if (!serviceId || item.unresolvedImportServiceId !== serviceId || !reference) return false;
  const owner = reference.resolve(serviceId);
  const art = reference.resolve(item.artworkId);
  return owner.match !== 'ambiguous' && art.match !== 'ambiguous' &&
    (owner.canonicalId === null || reference.tokenStatus(owner.canonicalId) !== 'token') &&
    (art.canonicalId === null || (art.canonicalId === owner.canonicalId && art.artworkId === item.artworkId));
}

// Retain the original from this tile's completed paint while the actual
// renderer receipt can still be checked. The actual service selection owns
// the bytes even when C02 cannot establish a canonical owner. Checked catalog
// capture separately requires the verified owner. Later readers own independent bytes.
function retainDrawnCatalogOriginal(item, binding, currentBase, model, draw, selectedId, address, paintCurrent) {
  const selection = catalogArtworkSelectionOf(currentBase);
  const cardId = isMadeHere(binding.card) ? binding.card.sourceId : binding.card.id;
  const original = draw?.original;
  if (!original || binding.customArtUrl || draw.branch !== 'direct-original' ||
      draw.model !== model || draw.artworkModel !== currentBase || draw.canvas !== item.canvas ||
      draw.modelId !== model.id || draw.modelId !== currentBase.id ||
      draw.artIndex !== model.artIndex || draw.artIndex !== currentBase.artIndex ||
      draw.artworkUrl !== model.artworkUrl || draw.artworkUrl !== currentBase.artworkUrl ||
      draw.artworkFallbackUrl !== model.artworkFallbackUrl || draw.artworkFallbackUrl !== address ||
      !selection || draw.selection !== selection || selection.cardId !== String(cardId) ||
      selection.selectedId !== selectedId || selection.artIndex !== draw.artIndex ||
      selection.address !== address || selection.artworkUrl !== draw.artworkUrl ||
      draw.requestAddress !== address || draw.selectedAddress !== address || original.selectedAddress !== address) return null;

  const { id, mime, byteLength, widthPx, heightPx, selectedAddress, responseAddress } = original;
  if (typeof id !== 'string' || !ATTACHMENT_ID.test(id) || !IMAGE_MIMES.includes(mime) ||
      ![byteLength, widthPx, heightPx].every((value) => Number.isSafeInteger(value) && value > 0) ||
      typeof responseAddress !== 'string' || responseAddress === '') return null;

  const current = () => paintCurrent() && draw.canvas === item.canvas &&
    draw.isCurrent() === true && original.isCurrent() === true;
  try {
    if (!current()) return null;
    const bytes = original.copyBytes();
    if (!(bytes instanceof Uint8Array) || bytes.byteLength !== byteLength || !current()) return null;
    const facts = { pictureOrigin: DIRECT_CATALOG_ORIGINAL, ready: getReferenceState(),
      canonicalId: binding.canonicalId, serviceId: selection.cardId, artworkId: selection.selectedId,
      address, artworkUrl: selection.artworkUrl, requestAddress: draw.requestAddress, responseAddress,
      attachment: Object.freeze({ id, mime, byteLength, widthPx, heightPx }) };
    // The independently verified live ordinary selected base can share the
    // redraw holder. The legacy direct proofs below retain their own scope.
    if (!binding.restoredSource && !binding.artGroup && selectedSourceMatches(item, facts)) {
      const retained = retainCatalogPicture(item, draw.canvas, model, paintCurrent, bytes, facts);
      return retained ? Object.freeze({ ...facts.attachment, selectedAddress, responseAddress,
        canvas: draw.canvas, copyBytes: retained.copyBytes, isCurrent: retained.isCurrent, release: retained.release }) : null;
    }
    return Object.freeze({ id, mime, byteLength, widthPx, heightPx, selectedAddress, responseAddress,
      canvas: draw.canvas, copyBytes: () => new Uint8Array(bytes) });
  } catch {
    // The ordinary paint can succeed without an available project original.
    return null;
  }
}

function catalogImageBase(source, pictureOrigin, receipt) {
  const base = Object.freeze({ ...source, pictureOrigin, ...receipt });
  if (pictureOrigin === CONVERTED_CATALOG_PROVENANCE ? receipt.converted : receipt.original) {
    catalogBaseOrigins.set(base, pictureOrigin);
  }
  return base;
}

// Existing original-only consumers keep their stronger C02, role and
// printed/stage checks. The retained byte holder cannot mint this proof.
function genuineCatalogOriginalOf(base) {
  const origin = catalogBaseOrigins.get(base);
  if (base?.kind !== 'catalog' || base.pictureOrigin !== origin || Object.hasOwn(base, 'converted') ||
      ![DIRECT_CATALOG_ORIGINAL, INSTALLED_CATALOG_ORIGINAL, INSTALLED_UNRESOLVED_ORIGINAL].includes(origin) ||
      Object.hasOwn(base, 'stageOriginal') !== (origin === INSTALLED_UNRESOLVED_ORIGINAL) ||
      typeof base.original?.copyBytes !== 'function' ||
      (base.original.isCurrent && base.original.isCurrent() !== true)) return null;
  return base.original;
}

function acceptedConvertedBaseOf(base) {
  return base?.kind === 'catalog' && base.pictureOrigin === CONVERTED_CATALOG_PROVENANCE &&
    catalogBaseOrigins.get(base) === base.pictureOrigin && !Object.hasOwn(base, 'original') &&
    !Object.hasOwn(base, 'stageOriginal') && base.converted?.isCurrent() === true ? base.converted : null;
}

const imageDescriptorFields = ['id', 'mime', 'byteLength', 'widthPx', 'heightPx'];
const sameImageDescriptor = (observed, expected) => Boolean(observed && expected &&
  imageDescriptorFields.every((key) => observed[key] === expected[key]));
const sameImageBytes = (observed, expected) => observed instanceof Uint8Array && expected instanceof Uint8Array &&
  observed.byteLength === expected.byteLength && expected.every((byte, i) => byte === observed[i]);

function selectedArtworkState(item, create = false) {
  const existing = selectedArtworkOwners.get(item);
  if (existing?.root === tilesById && existing.instance === deckDoc.instance) return existing;
  if (!create) return null;
  if (existing) {
    clearSelectedArtworkOwner(existing);
    clearSelectedArtworkGallery(existing);
  }
  const state = { root: tilesById, instance: deckDoc.instance, fences: new Map(),
    owner: null, gallery: null, read: null, drawDoc: null };
  selectedArtworkOwners.set(item, state);
  return state;
}

function selectedArtworkFence(item) {
  return selectedArtworkState(item)?.fences.get(item.artworkId);
}

function abortSelectedArtworkRead(state) {
  if (!state?.read) return;
  const { controller } = state.read;
  state.read = null;
  controller.abort();
}

function clearSelectedArtworkOwner(state) {
  abortSelectedArtworkRead(state);
  const owner = state.owner;
  state.owner = null;
  owner?.source.release();
}

function selectedSourceMatches(item, source, selectedId = item.artworkId) {
  const { pictureOrigin, ready, canonicalId, serviceId, artworkId, address } = source;
  if (![DIRECT_CATALOG_ORIGINAL, CONVERTED_CATALOG_PROVENANCE].includes(pictureOrigin) ||
      !canonicalId || !artworkId || getReferenceState() !== ready || ready.state !== 'ready' || item.origin !== 'catalog' ||
      item.canonicalId !== canonicalId || selectedId !== artworkId || item.restoredSource ||
      kindOf(item.cardJson) !== 'catalog' || String(item.cardJson.id) !== serviceId) return false;
  const service = ready.view.resolve(serviceId);
  const image = item.cardJson.card_images?.[artIndexOfId(item.cardJson, artworkId)];
  return ready.view.resolve(canonicalId).match === 'primary' && ready.view.tokenStatus(canonicalId) === 'nonToken' &&
    ['primary', 'alias'].includes(service.match) && service.canonicalId === canonicalId &&
    ready.view.artwork(canonicalId, artworkId) === artworkId &&
    (image?.image_url_cropped || image?.image_url) === address;
}

function retainSelectedBytes(retained, facts) {
  let owners = 0;
  return Object.freeze({
    ...facts,
    acquire() {
      if (!retained) return false;
      owners++;
      return true;
    },
    release() {
      if (--owners === 0) retained = null;
    },
    copyBytes: () => retained ? new Uint8Array(retained) : null,
    matchesBytes: (candidate) => sameImageBytes(candidate, retained),
  });
}

function bindSelectedArtworkOwner(item, state, doc, source, paintOwner = {}) {
  if (state.owner?.source !== source) {
    if (!source.acquire()) return;
    clearSelectedArtworkOwner(state);
  } else {
    abortSelectedArtworkRead(state);
  }
  const owner = Object.freeze({ doc, tileId: item.tileId, editGroupId: item.editKey,
    copyIds: Object.freeze([...item.copyIds]), source, paintOwner });
  state.owner = owner;
  return owner;
}

function selectedOwnerIsCurrent(item, state, owner) {
  return state.owner === owner && selectedArtworkState(item) === state && owner.doc === deckDoc &&
    tilesById.get(owner.tileId) === item && item.tileId === owner.tileId && item.editKey === owner.editGroupId &&
    sameSourceValue(item.copyIds, owner.copyIds) && selectedSourceMatches(item, owner.source);
}

function isOrdinaryArtworkGallery(item) {
  return item.origin === 'catalog' && item.artLinkId === null && !item.restoredSource &&
    !item.customArtUrl && !committedArtGroups.has(item.editKey);
}

function clearSelectedArtworkGallery(state) {
  if (!state.gallery) return;
  for (const source of state.gallery.sources.values()) source.release();
  state.gallery = null;
}

function currentSelectedArtworkGallery(item, state) {
  const gallery = state?.gallery;
  if (!gallery) return null;
  if (isOrdinaryArtworkGallery(item) && getReferenceState() === gallery.ready &&
      item.cardJson === gallery.card && item.cardJson.card_images === gallery.images &&
      item.editKey === gallery.editGroupId && sameSourceValue(item.copyIds, gallery.copyIds)) return gallery;
  clearSelectedArtworkGallery(state);
  return null;
}

function currentConvertedGallerySource(item, state) {
  const owner = state?.owner;
  if (owner?.source.pictureOrigin === CONVERTED_CATALOG_PROVENANCE && isOrdinaryArtworkGallery(item) &&
      selectedOwnerIsCurrent(item, state, owner)) return owner.source;
  return null;
}

// Keep authenticated source bytes across ordinary selections on this tile.
// The new selected owner still needs its own checked render and paint receipt.
function rememberGallerySource(item, state) {
  const source = currentConvertedGallerySource(item, state);
  if (!source) return;
  const gallery = currentSelectedArtworkGallery(item, state) ?? {
    ready: source.ready, card: item.cardJson, images: item.cardJson.card_images,
    editGroupId: item.editKey, copyIds: item.copyIds, sources: new Map(),
  };
  const previous = gallery.sources.get(source.artworkId);
  if (previous === source || !source.acquire()) return;
  previous?.release();
  gallery.sources.set(source.artworkId, source);
  state.gallery = gallery;
}

function retainedGalleryChoice(item, artworkId) {
  if (!isOrdinaryArtworkGallery(item)) return null;
  const matches = (source) => source && selectedSourceMatches(item, source, artworkId) &&
    buildCorsSafeImageUrls(source.address).primary === source.artworkUrl;
  const prior = currentSelectedArtworkGallery(item, selectedArtworkState(item))?.sources.get(artworkId);
  if (matches(prior)) return prior;
  for (const peer of state.deck) {
    if (peer === item || peer.canonicalId !== item.canonicalId || peer.artworkId !== artworkId) continue;
    const source = currentConvertedGallerySource(peer, selectedArtworkState(peer));
    if (matches(source)) return source;
  }
  return null;
}

function rebindSelectedArtwork(item, previous, next) {
  const state = selectedArtworkState(item);
  currentSelectedArtworkGallery(item, state);
  const prior = state?.owner;
  if (!prior || previous === next) return;
  const [shorter, longer] = prior.copyIds.length <= item.copyIds.length
    ? [prior.copyIds, item.copyIds] : [item.copyIds, prior.copyIds];
  if (prior.doc !== previous || item.tileId !== prior.tileId || item.editKey !== prior.editGroupId ||
      !shorter.length || !shorter.every((id, i) => longer[i] === id) || !selectedSourceMatches(item, prior.source)) {
    clearSelectedArtworkOwner(state);
    return;
  }
  // A deck revision invalidates a pending read, but not an accepted picture
  // whose tile, copy scope, composition and selected source all still match.
  const entry = compositionRows.get(item);
  const reusePaint = prior.copyIds.length === item.copyIds.length && !item.drawn && !item.qualityRefreshing &&
    !item.drawFailure && !item.historyDrawFailed && !item.quality?.unavailable && !item.quality?.missingArtwork &&
    entry?.imageSource?.base?.kind === 'catalog' && compositionBindingIsCurrent(item, entry.binding);
  let owner = bindSelectedArtworkOwner(item, state, next, prior.source, reusePaint ? prior.paintOwner : undefined);
  if (owner && reusePaint) {
    if (imageBaseIsAvailable(item, entry.imageSource.base)) {
      state.drawDoc = next;
      return;
    }
    owner = bindSelectedArtworkOwner(item, state, next, prior.source);
  }
  scheduleSelectedArtworkRedraw(item, state, owner);
}

function scheduleSelectedArtworkRedraw(item, state, owner) {
  if (!owner) return;
  queueMicrotask(() => {
    if (historyProjection || state.drawDoc === owner.doc || !selectedOwnerIsCurrent(item, state, owner)) return;
    renderDeckItem(item).catch((error) => console.warn('[Images] Retained artwork redraw failed:', error));
  });
}

function prepareSelectedArtworkHandoff(previous, next, added, handoff) {
  if (!handoff || next.instance !== previous.instance) return null;
  const { source, target, type } = handoff;
  if (!source || !target) return null;
  const state = selectedArtworkState(source);
  const fence = state?.fences.get(source.artworkId);
  if (!fence) return null;
  const from = tileOf(previous, source.tileId);
  const targetId = [...added].find(([, item]) => item === target)?.[0];
  const to = tileOf(next, targetId);
  const copyId = from?.copyIds.at(-1);
  const remains = from && tileOf(next, from.tileId);
  if (!from || !to || to.tileId === from.tileId || to.copyIds.length !== 1 || to.copyIds[0] !== copyId ||
      !sameSourceValue(remains?.copyIds ?? [], from.copyIds.slice(0, -1)) ||
      to.kind !== from.kind || to.canonicalId !== from.canonicalId || to.artworkId !== from.artworkId ||
      (type === 'move' ? from.copyIds.length < 2 || to.editGroupId !== from.editGroupId || to.section === from.section
        : type !== 'split' || to.editGroupId === from.editGroupId || to.section !== from.section ||
          next.editGroups[to.editGroupId]?.defaultKey !== null)) return { target, artworkId: source.artworkId, fence };
  const retained = state.owner && selectedOwnerIsCurrent(source, state, state.owner) ? state.owner.source : null;
  return { target, artworkId: from.artworkId, fence, retained };
}

function receiveSelectedArtworkHandoff(item, next, handoff) {
  const state = selectedArtworkState(item, true);
  state.fences.set(handoff.artworkId, handoff.fence);
  if (handoff.retained && selectedSourceMatches(item, handoff.retained)) {
    scheduleSelectedArtworkRedraw(item, state, bindSelectedArtworkOwner(item, state, next, handoff.retained));
  }
}

function beginSelectedArtworkRead(item, currentBase, model, paintCurrent, artGroup) {
  const state = selectedArtworkState(item);
  const owner = state?.owner;
  if (!owner || !selectedOwnerIsCurrent(item, state, owner)) return null;
  const { source } = owner;
  const selection = catalogArtworkSelectionOf(currentBase);
  const canvas = item.canvas;
  if (!selection || selection.cardId !== source.serviceId || selection.selectedId !== source.artworkId ||
      selection.artIndex !== item.artIndex || selection.address !== source.address ||
      selection.artworkUrl !== source.artworkUrl || model.id !== currentBase.id ||
      model.artIndex !== selection.artIndex || model.artworkUrl !== selection.artworkUrl ||
      model.artworkFallbackUrl !== selection.address || !canvas?.isConnected || !paintCurrent()) return null;

  // A committed placement still needs a hidden preliminary draw of its
  // selected base. The checked compositor alone reveals the transformed tile.
  const committedBase = artGroup?.bases.get(owner.tileId);
  const committedBaseIsCurrent = () => !artGroup ||
    (committedArtGroups.get(owner.editGroupId) === artGroup && artGroup.bases.get(owner.tileId) === committedBase);
  if (artGroup) {
    if (!committedBaseIsCurrent() || !committedBase ||
        (artGroup.group.foreground !== null && !hasUploadedForeground(artGroup.group)) ||
        committedBase.artworkId !== source.artworkId || committedBase.attachmentId !== source.attachment.id) return null;
    const marked = Object.hasOwn(committedBase, 'provenance');
    const matchesOrigin = marked
      ? committedBase.provenance === CONVERTED_CATALOG_PROVENANCE && source.pictureOrigin === CONVERTED_CATALOG_PROVENANCE
      : source.pictureOrigin === DIRECT_CATALOG_ORIGINAL;
    if (!matchesOrigin || !source.matchesBytes(committedBase.bytes)) return null;
  }

  abortSelectedArtworkRead(state);
  const controller = new AbortController();
  const isCurrent = () => state.read === read && !controller.signal.aborted && paintCurrent() &&
    canvas === item.canvas && canvas.isConnected && selectedOwnerIsCurrent(item, state, owner) &&
    committedBaseIsCurrent();
  const lease = Object.freeze({
    pictureOrigin: source.pictureOrigin, selection, canvas, signal: controller.signal,
    instance: owner.doc.instance, deckRevision: owner.doc.revision,
    tileId: owner.tileId, editGroupId: owner.editGroupId, copyIds: owner.copyIds,
    attachment: source.attachment, selectedAddress: source.address,
    requestAddress: source.requestAddress, responseAddress: source.responseAddress,
    isCurrent,
    copyBytes() {
      if (!isCurrent()) return null;
      const bytes = source.copyBytes();
      return isCurrent() ? bytes : null;
    },
  });
  const read = { state, owner, controller, lease,
    accept: (draw) => completedSelectedArtworkRedraw(draw, lease, owner, currentBase, model) };
  state.read = read;
  return read;
}

// Private App side of the proposed local redraw contract. The holder alone
// never qualifies a fresh paint or a genuine selected original.
function completedSelectedArtworkRedraw(draw, lease, owner, currentBase, model) {
  const receipt = draw?.retainedCatalogBase;
  const { canvas, selection, attachment } = lease;
  if (!lease.isCurrent() || !Object.isFrozen(draw) || draw?.branch !== 'retained-catalog-base' ||
      draw.original !== null || draw.converted !== null || draw.artworkModel !== currentBase ||
      draw.model !== model || draw.canvas !== canvas ||
      draw.selection !== selection || !Object.isFrozen(receipt) || receipt?.retainedArtwork !== lease ||
      receipt.pictureOrigin !== lease.pictureOrigin || receipt.selectedAddress !== lease.selectedAddress ||
      receipt.requestAddress !== lease.requestAddress || receipt.responseAddress !== lease.responseAddress ||
      receipt.attachment !== attachment ||
      draw.isCurrent() !== true || receipt.isCurrent() !== true) return false;
  const bytes = receipt.copyBytes();
  return owner.source.matchesBytes(bytes) && lease.isCurrent() && draw.isCurrent() === true && receipt.isCurrent() === true;
}

// Copy from the completed selected draw before releasing its P04 subscriber.
function retainConvertedDraw(item, binding, currentBase, model, draw, admission, paintCurrent) {
  const receipt = draw.converted;
  const selection = catalogArtworkSelectionOf(currentBase);
  const ready = getReferenceState();
  const root = tilesById;
  const canvas = item.canvas;
  if (binding.origin !== 'catalog' || !binding.canonicalId || binding.customArtUrl ||
      binding.restoredSource || binding.artGroup || ready.state !== 'ready' ||
      admission.root !== root || !selection || admission.selection !== selection ||
      !Object.isFrozen(receipt) || receipt?.admission !== admission ||
      receipt.provenance !== CONVERTED_CATALOG_PROVENANCE ||
      draw.original !== null || draw.artworkModel !== currentBase || draw.model !== model ||
      draw.canvas !== canvas || admission.canvas !== canvas || draw.selection !== selection ||
      selection.cardId !== String(binding.card.id) || selection.selectedId !== binding.artworkId ||
      selection.artIndex !== binding.artIndex || selection.address !== currentBase.artworkFallbackUrl ||
      draw.selectedAddress !== selection.address || receipt.selectedAddress !== selection.address ||
      draw.requestAddress !== selection.artworkUrl || receipt.requestAddress !== selection.artworkUrl ||
      receipt.responseAddress !== selection.artworkUrl || typeof receipt.id !== 'string' ||
      !ATTACHMENT_ID.test(receipt.id) || receipt.mime !== 'image/jpeg' ||
      ![receipt.byteLength, receipt.widthPx, receipt.heightPx].every((n) => Number.isSafeInteger(n) && n > 0)) return null;

  const wasAccepted = () => paintCurrent() && admission.isCurrent() === true &&
    draw.isCurrent() === true && receipt.isCurrent() === true;
  try {
    if (!wasAccepted()) return null;
    const bytes = receipt.copyBytes();
    if (!(bytes instanceof Uint8Array) || bytes.byteLength !== receipt.byteLength || !wasAccepted()) return null;
    const attachment = Object.freeze(Object.fromEntries(imageDescriptorFields.map((key) => [key, receipt[key]])));
    return retainCatalogPicture(item, canvas, model, paintCurrent, bytes, {
      pictureOrigin: CONVERTED_CATALOG_PROVENANCE,
      ready, canonicalId: binding.canonicalId, serviceId: selection.cardId, artworkId: selection.selectedId,
      address: selection.address, artworkUrl: selection.artworkUrl, requestAddress: receipt.requestAddress,
      responseAddress: receipt.responseAddress, attachment,
    });
  } catch {
    return null;
  }
}

function retainCatalogPicture(item, canvas, model, paintCurrent, bytes, facts) {
  if (!selectedSourceMatches(item, facts)) return null;
  const state = selectedArtworkState(item, true);
  const source = retainSelectedBytes(bytes, facts);
  const owner = bindSelectedArtworkOwner(item, state, deckDoc, source);
  if (!owner) return null;
  state.fences.set(item.artworkId, facts.pictureOrigin === CONVERTED_CATALOG_PROVENANCE ? 'converted' : 'original');
  return retainedCatalogDraw(item, state, owner, canvas, model, paintCurrent);
}

function retainedCatalogDraw(item, state, owner, canvas, model, paintCurrent) {
  const { source, copyIds } = owner;
  const { attachment } = source;
  const watch = watchCheckedTarget(canvas, { tileId: owner.tileId, editGroupId: owner.editGroupId }, () => {
    const base = compositionRows.get(item)?.imageSource?.base;
    if (base?.converted?.release === watch.release || base?.original?.release === watch.release) {
      scheduleImagePublication();
    }
  });
  const isCurrent = () => {
    const current = state.owner;
    return current?.paintOwner === owner.paintOwner && selectedOwnerIsCurrent(item, state, current) &&
      item.model === model && item.canvas === canvas && canvas.isConnected && Boolean(item.painted) &&
      paintCurrent() && watch.isCurrent();
  };
  const retained = Object.freeze({
    attachment, copyIds, isCurrent, release: watch.release,
    copyBytes() {
      if (!isCurrent()) return null;
      const copy = source.copyBytes();
      return isCurrent() ? copy : null;
    },
    matchesBytes: (candidate) => isCurrent() && source.matchesBytes(candidate) && isCurrent(),
  });
  if (!isCurrent()) {
    releaseImageOwner(watch.release);
    return null;
  }
  return retained;
}

// The visible upload never acquires its underlying art. Carry only a
// previously authenticated base for this unchanged C02 selection.
function retainBaseUnderUpload(item, binding, currentBase, model, draw, paintCurrent) {
  if (!binding.customArtUrl || draw?.branch !== 'local' || draw.model !== model ||
      draw.artworkModel !== currentBase || draw.canvas !== item.canvas ||
      draw.requestAddress !== binding.customArtUrl || draw.isCurrent() !== true) return null;
  const state = selectedArtworkState(item);
  const owner = state?.owner;
  const selection = catalogArtworkSelectionOf(currentBase);
  if (!owner || !selectedOwnerIsCurrent(item, state, owner) || !selection ||
      selection.cardId !== owner.source.serviceId || selection.selectedId !== owner.source.artworkId ||
      selection.artIndex !== binding.artIndex || selection.address !== owner.source.address ||
      selection.artworkUrl !== owner.source.artworkUrl) return null;
  const retained = retainedCatalogDraw(item, state, owner, item.canvas, model,
    () => paintCurrent() && draw.isCurrent() === true);
  if (!retained) return null;
  if (owner.source.pictureOrigin === CONVERTED_CATALOG_PROVENANCE) {
    return { origin: CONVERTED_CATALOG_PROVENANCE, receipt: { converted: retained } };
  }
  const original = Object.freeze({ ...retained.attachment,
    selectedAddress: owner.source.address, responseAddress: owner.source.responseAddress,
    canvas: item.canvas, copyBytes: retained.copyBytes, isCurrent: retained.isCurrent, release: retained.release });
  return { origin: DIRECT_CATALOG_ORIGINAL, receipt: { original } };
}

function committedUploadWithoutBase(binding) {
  const group = binding.artGroup;
  return Boolean(group && !group.bases.has(binding.tileId) && hasUploadedForeground(group.group) &&
    group.values.foreground?.bytes instanceof Uint8Array && group.values.foreground.bytes.byteLength > 0);
}

// Preserve the selected underlying source separately from the foreground.
function generatedArtworkSource(item, binding, currentBase, model, draw, paintCurrent, converted, retainedPicture) {
  const card = binding.card;
  const restoredSource = binding.restoredSource;
  if (restoredSource?.uploadOnly) {
    if (restoredSource.cardJson !== card || restoredSource.base !== currentBase) return undefined;
    return Object.freeze({ kind: 'uploaded', artworkId: binding.artworkId, dataUrl: currentBase.artworkUrl,
      photo: retainPhotoOriginal(binding.customArtUrl), artGroup: binding.artGroup });
  }
  if (committedUploadWithoutBase(binding)) {
    const selection = catalogArtworkSelectionOf(currentBase);
    return Object.freeze({ kind: 'uploaded', artworkId: binding.artworkId,
      selectedId: selection?.selectedId, address: selection?.address, artGroup: binding.artGroup });
  }
  if (binding.restoredSource?.offlineCatalog) {
    const installed = currentOfflineSource(binding.restoredSource, card, binding.artIndex);
    if (installed?.convertedRow) {
      if (typeof paintCurrent !== 'function') return undefined;
      const paint = { canvas: item.canvas, model, isCurrent: paintCurrent };
      const isCurrent = () => paint.isCurrent() && compositionBindingIsCurrent(item, binding) &&
        currentOfflineSource(binding.restoredSource, card, binding.artIndex) === installed;
      const tile = tileOf(deckDoc, binding.tileId);
      if (tile?.kind !== 'catalog' || tile.canonicalId !== installed.canonicalId || currentBase !== installed.base ||
          binding.artworkId !== installed.artworkId || tile.artworkId !== binding.artworkId ||
          tile.editGroupId !== binding.editGroupId || !sameSourceValue(tile.copyIds, item.copyIds) ||
          (draw && (draw.model !== model || draw.artworkModel !== currentBase || draw.canvas !== item.canvas ||
            draw.branch !== 'local' || draw.requestAddress !== model.artworkUrl || draw.isCurrent() !== true)) ||
          !isCurrent()) return undefined;
      const attachment = installed.convertedRow;
      const receipt = Object.freeze({ attachment, copyIds: tile.copyIds, isCurrent,
        copyBytes: () => isCurrent() ? installed.copyConverted() : null,
        matchesBytes: (bytes) => isCurrent() && installed.matchesConverted(bytes),
      });
      restoredConvertedPaints.set(receipt, paint);
      return catalogImageBase({ kind: 'catalog', artworkId: binding.artworkId, cardJson: card,
        selectedId: binding.artworkId, address: installed.address, dataUrl: currentBase.artworkUrl },
        CONVERTED_CATALOG_PROVENANCE, { converted: receipt });
    }
    const restored = genuineInstalledCatalogSource(binding.restoredSource, card, binding.artIndex);
    if (!restored || binding.artworkId !== restored.artworkId || currentBase !== restored.base) return undefined;
    const { originalRow, artworkId, address, copyBytes } = restored;
    return catalogImageBase({ kind: 'catalog', artworkId, cardJson: card, selectedId: artworkId,
      ...(restored.stageOriginal ? { stageOriginal: restored.stageOriginal } : { address }),
      dataUrl: currentBase.artworkUrl },
      restored.stageOriginal ? INSTALLED_UNRESOLVED_ORIGINAL : INSTALLED_CATALOG_ORIGINAL,
      { original: Object.freeze({ ...originalRow, canvas: item.canvas, copyBytes }) });
  }
  if (isBlankToken(card) || (isCustomCard(card) && !card.card_images)) {
    return binding.artworkId === null && typeof currentBase.artworkUrl === 'string' &&
      currentBase.artworkUrl.startsWith('data:image/png;base64,')
      ? Object.freeze({ kind: 'generated', artworkId: null, cardJson: Object.freeze({ ...card }),
        dataUrl: currentBase.artworkUrl }) : undefined;
  }
  const selected = Array.isArray(card.card_images) ? card.card_images[currentBase.artIndex] : null;
  const id = selected?.id;
  const validId = typeof id === 'number' ? Number.isSafeInteger(id) && id > 0
    : typeof id === 'string' && /^[1-9]\d*$/.test(id);
  const address = selected?.image_url_cropped || selected?.image_url;
  if (!validId || typeof address !== 'string' || !address || address !== currentBase.artworkFallbackUrl ||
      (!isMadeHere(card) && binding.artworkId !== String(id))) return undefined;
  const cardJson = Object.freeze({ ...card, card_images: Object.freeze(card.card_images.map((image) => Object.freeze({ ...image }))) });
  const source = { kind: 'catalog', artworkId: binding.artworkId, cardJson, selectedId: String(id), address };
  if (retainedPicture) return catalogImageBase(source, retainedPicture.origin, retainedPicture.receipt);
  if (converted !== undefined) return catalogImageBase(source, CONVERTED_CATALOG_PROVENANCE, { converted });
  const original = retainDrawnCatalogOriginal(item, binding, currentBase, model, draw, String(id), address, paintCurrent);
  return catalogImageBase(source, DIRECT_CATALOG_ORIGINAL, { original });
}

const EDITOR_TYPOGRAPHY_FIELDS = ['namePreset', 'namePattern', 'pendulumSize'];
const TITLE_FIELDS = [...NAME_STYLE_FIELDS, 'nameOutline'];
const hasTitleChoices = (edits) => TITLE_FIELDS.some((key) => Object.hasOwn(edits ?? {}, key));
const hasPendulumSize = (edits) => Object.hasOwn(edits ?? {}, 'pendulumSize');
const needsEditedTypography = (edits, previous) =>
  hasTitleChoices(edits) || hasPendulumSize(edits) || hasPendulumSize(previous) ||
  edits?.descSyntax === true || edits?.pendDescSyntax === true;

function checkedPendulumSize(model, edits, defaultSize) {
  const explicit = hasPendulumSize(model);
  const size = explicit ? model.pendulumSize : defaultSize;
  if (!PENDULUM_SIZES.includes(size) ||
      (hasPendulumSize(edits) && (!explicit || !Object.is(size, edits.pendulumSize)))) {
    throw new CompositionError('pendulumSize', 'unavailable');
  }
  return size;
}

// C08 stores the durable choices of the accepted generation. Omitted live
// choices are implicit; a present value must agree with the actual draw.
function acceptedTypography(binding, model, view) {
  const { editGroupId, edits } = binding;
  const row = defaultTypography(editGroupId);
  row.pendulumSize = checkedPendulumSize(model, edits, row.pendulumSize);
  for (const key of Object.keys(row)) {
    if (key === 'editGroupId' || key === 'edition' || key === 'pendulumSize') continue;
    if (Object.hasOwn(edits ?? {}, key) && (!Object.hasOwn(model, key) || !Object.is(edits[key], model[key]))) {
      throw new CompositionError(key, 'unavailable');
    }
    if (Object.hasOwn(model, key)) row[key] = model[key];
  }
  // Preserve the ordinary title path when the outline is its only choice.
  if (Object.hasOwn(edits ?? {}, 'nameOutline') && !NAME_STYLE_FIELDS.some((key) => Object.hasOwn(model, key))) {
    for (const key of NAME_STYLE_FIELDS) delete row[key];
  }
  row.edition = Object.freeze({
    choice: normalizeEditionChoice(edits?.editionChoice, { group: true }),
    custom: edits?.editionCustom ?? '',
  });
  const globalEdition = {
    choice: normalizeEditionChoice(view.cardText.editionChoice), custom: view.cardText.editionCustom,
  };
  const issues = validateTypographyRecord({ globalEdition, byEdit: [row] }, {
    editGroupIds: [editGroupId], text: { byEdit: [{ editGroupId, manual: edits ?? {} }] },
  });
  if (issues.length) throw new CompositionError(issues[0].path, issues[0].reason);
  const printed = resolveEdition(row.edition, globalEdition);
  if ((model.edition ?? '') !== printed.text || Boolean(model.editionIsCustom) !== printed.isCustom) {
    throw new Error('Accepted edition changed');
  }
  return Object.freeze(row);
}

// Preserve generated originals before any footer choice or Skill suppression.
// Use the actual same-call receipt of the retained unedited mapper object.
function acceptedPrintedSource(binding, currentBase) {
  const card = binding.card;
  if (binding.restoredSource?.offlineCatalog) {
    const restored = currentOfflineSource(binding.restoredSource, card, currentBase.artIndex);
    if (restored && currentBase === restored.base && binding.lang === binding.restoredSource.lang) return restored.printedSource;
    return Object.freeze({ sourceId: null, sourcePrintedOriginal: null, setNumber: undefined });
  }
  const rawSource = isCustomCard(card) ? card.sourceId : null;
  const validSource = typeof rawSource === 'string' && rawSource.trim() !== '' ||
    typeof rawSource === 'number' && Number.isSafeInteger(rawSource) && rawSource > 0;
  const sourceId = rawSource == null ? null : validSource ? String(rawSource) : undefined;
  const receipt = setCodeReceiptOf(currentBase);
  const restored = checkedLocalBases.get(currentBase);
  if (restored?.cardJson === card && restored.printedSource) return restored.printedSource;
  const knownLocal = isMadeHere(card) && sourceId === null &&
    (receipt === null || restored?.cardJson === card) &&
    currentBase.setCode === '' && currentBase.passcode === '';
  const assignedId = isMadeHere(card) ? rawSource : card.id;
  const validAssignedId = typeof assignedId === 'number' ? Number.isSafeInteger(assignedId) && assignedId > 0
    : typeof assignedId === 'string' && /^[1-9][0-9]*$/.test(assignedId);
  const receiptKeys = ['cardId', 'number', 'language', 'setCode'];
  let setNumber;
  if (knownLocal) setNumber = null;
  else if (validAssignedId && receipt && Object.isFrozen(receipt) &&
      Reflect.ownKeys(receipt).length === receiptKeys.length && receiptKeys.every((key) => Object.hasOwn(receipt, key)) &&
      receipt.cardId === String(assignedId) && receipt.language === binding.lang &&
      Number.isSafeInteger(receipt.number) && receipt.number > 0 && receipt.setCode === currentBase.setCode &&
      formatSetCode(receipt.number, binding.lang) === receipt.setCode) {
    setNumber = receipt.number;
  }
  let sourcePrintedOriginal = sourceId === null ? null : undefined;
  if (isCustomCard(card) && typeof sourceId === 'string' && Array.isArray(card.card_images)) {
    const selected = card.card_images[currentBase.artIndex];
    if (selected) {
      try {
        const fact = generatedSourcePrintedOriginal({ state: 'selected-id', id: selected.id });
        if (fact.digits === currentBase.passcode) sourcePrintedOriginal = fact;
      } catch {
        // Unverified original selection is unavailable to a project capture.
      }
    }
  }
  return Object.freeze({ sourceId, sourcePrintedOriginal, setNumber });
}

/** Bind the ordinary original digits to the same accepted mapper and direct
 * draw that supplied the catalog attachment and allocated printed number. */
function acceptedLiveCatalogSource(binding, currentBase, model, imageSource, printedSource, serviceId) {
  if (!['catalog', 'catalogToken'].includes(binding.origin) || binding.restoredSource?.offlineCatalog ||
      (binding.customArtUrl && (!binding.canonicalId || imageSource?.photo?.url !== binding.customArtUrl)) ||
      printedSource.sourceId !== null || printedSource.sourcePrintedOriginal !== null ||
      !Number.isSafeInteger(printedSource.setNumber) || printedSource.setNumber <= 0) return null;
  const base = imageSource?.base;
  const selection = catalogArtworkSelectionOf(currentBase);
  const printedReceipt = setCodeReceiptOf(currentBase);
  const original = genuineCatalogOriginalOf(base);
  const uploaded = base?.kind === 'uploaded' && binding.canonicalId !== null &&
    Boolean(imageSource.photo || committedUploadWithoutBase(binding));
  if ((!original && !uploaded) || !selection || !printedReceipt ||
      selection.cardId !== serviceId || selection.cardId !== String(binding.card.id) ||
      printedReceipt.cardId !== selection.cardId ||
      printedReceipt.number !== printedSource.setNumber || selection.selectedId !== binding.artworkId ||
      selection.selectedId !== base.selectedId || selection.artIndex !== binding.artIndex ||
      selection.address !== base.address || (original && original.selectedAddress !== base.address)) return null;
  try {
    const ordinaryOriginal = generatedSourcePrintedOriginal({ state: 'selected-id', id: selection.selectedId });
    if (ordinaryOriginal.digits !== currentBase.passcode) return null;
    return Object.freeze({ model, selection, printedReceipt, printedSource, ordinaryOriginal, original });
  } catch {
    return null;
  }
}

function compositionEntryOf(item, binding, base, edits, currentBase, historyRow, model, view, draw, paintCurrent,
  converted, retainedPicture) {
  const textSource = generatedTextSource(binding, currentBase);
  const photoUrl = binding.customArtUrl;
  const expectedUrl = photoUrl || currentBase.artworkUrl;
  const expectedFallback = photoUrl ? '' : currentBase.artworkFallbackUrl;
  // Bind the actual accepted model, rather than recovering source selection
  // from a later card, edited passcode, or another tile in its group.
  let imageSource = null;
  if (model.artworkUrl === expectedUrl && model.artworkFallbackUrl === expectedFallback) {
    const photo = retainPhotoOriginal(photoUrl);
    let imageBase = generatedArtworkSource(item, binding, currentBase, model, draw, paintCurrent, converted, retainedPicture);
    if (photo && imageBase?.kind === 'catalog' && !imageBaseIsAvailable(item, imageBase) &&
        (binding.canonicalId !== null || isCustomCard(binding.card)) &&
        draw?.branch === 'local' && draw.model === model && draw.artworkModel === currentBase &&
        draw.canvas === item.canvas && draw.requestAddress === photoUrl && draw.isCurrent()) {
      imageBase = Object.freeze({ kind: 'uploaded', artworkId: imageBase.artworkId,
        selectedId: imageBase.selectedId, address: imageBase.address, photo });
    }
    imageSource = Object.freeze({ base: imageBase, photo });
  }
  let typographyRow = null;
  try {
    typographyRow = acceptedTypography(binding, model, view);
  } catch {
    // The project cannot capture unavailable choices. Keep the ordinary view.
  }
  const printedSource = acceptedPrintedSource(binding, currentBase);
  const unresolvedServiceId = unresolvedCatalogTextService(item, textSource, referenceView());
  const serviceId = unresolvedServiceId ?? (binding.canonicalId === null ? null : String(binding.card.id));
  const catalogDraw = acceptedLiveCatalogSource(binding, currentBase, model, imageSource, printedSource,
    serviceId);
  const liveCatalogSource = unresolvedServiceId ? null : catalogDraw;
  const unresolvedCatalogSource = unresolvedServiceId && catalogDraw
    ? Object.freeze({ ...catalogDraw, serviceCardId: unresolvedServiceId, textSource }) : null;
  const printedView = Object.freeze({ cardText: Object.freeze({ ...view.cardText }), watermark: Object.freeze({ ...view.watermark }) });
  try {
    const row = captureCompositionRow(binding.editGroupId, base, edits);
    // P05 owns the value copies, including the Link arrays. Seal the row before sharing
    // it with any Save snapshot.
    for (const fields of [row.base, row.overrides]) {
      for (const value of Object.values(fields)) if (Array.isArray(value)) Object.freeze(value);
      Object.freeze(fields);
    }
    const textRow = historyRow ? composeRow(historyRow, edits) : null;
    return { binding, row: Object.freeze(row), textSource, historyRow, textRow, imageSource,
      typographyRow, printedSource, liveCatalogSource, unresolvedCatalogSource, printedView };
  } catch (error) {
    // Invalid or unavailable project data does not change the ordinary card view.
    // Preserve the producer's exact refusal for a subsequent Save of this generation.
    const problem = error instanceof CompositionError
      ? { field: error.field, reason: error.reason }
      : { field: 'model', reason: 'unavailable' };
    return { binding, problem, textSource, historyRow, imageSource, typographyRow,
      printedSource, liveCatalogSource, unresolvedCatalogSource, printedView };
  }
}

function publishCompositionRow(item, binding, base, edits, currentBase, historyRow, model, view, draw, paintCurrent,
  admission, retainedPicture) {
  if (!compositionBindingIsCurrent(item, binding)) return;
  const direct = admission && draw?.branch === 'direct-original';
  let converted = selectedArtworkFence(item) === 'converted' && !direct ? null : undefined;
  if (admission && draw?.branch === 'converted-catalog') {
    selectedArtworkState(item, true).fences.set(item.artworkId, 'converted');
    converted = retainConvertedDraw(item, binding, currentBase, model, draw, admission, paintCurrent);
  }
  const underUpload = retainedPicture ? null : retainBaseUnderUpload(item, binding, currentBase, model, draw, paintCurrent);
  const picture = retainedPicture ?? underUpload;
  let entry;
  try {
    entry = compositionEntryOf(item, binding, base, edits, currentBase, historyRow, model, view,
      draw, paintCurrent, converted, picture);
    if (picture) {
      const { receipt } = picture;
      const imageBase = entry.imageSource?.base;
      const matches = receipt.converted ? acceptedConvertedBaseOf(imageBase) === receipt.converted :
        genuineCatalogOriginalOf(imageBase) === receipt.original;
      if (!matches) return;
    }
    compositionRows.set(item, entry);
    if (direct && genuineCatalogOriginalOf(entry.imageSource?.base) && selectedArtworkFence(item) === 'attempted') {
      selectedArtworkState(item)?.fences.delete(item.artworkId);
    }
  } finally {
    if (converted && compositionRows.get(item)?.imageSource?.base?.converted !== converted) releaseImageOwner(converted.release);
    const hidden = underUpload?.receipt;
    const published = compositionRows.get(item)?.imageSource?.base;
    if (hidden?.original && published?.original !== hidden.original) releaseImageOwner(hidden.original.release);
    if (hidden?.converted && published?.converted !== hidden.converted) releaseImageOwner(hidden.converted.release);
  }
  compositionEpoch++;
  scheduleImagePublication();
  return entry;
}

/** Generates the selected underlying card before its shared photo, history and edits. */
async function generateCurrentModel(input, view) {
  const restored = input.restoredSource;
  if (restored?.offlineCatalog) {
    const source = currentOfflineSource(restored, input.cardJson, input.artIndex);
    if (!source || restored.lang !== view.lang || restored.magic !== view.useMagicWording || restored.showNormal !== view.showNormal) {
      throw new ProjectError('binding-unavailable', { slot: 'deck', reason: 'restore-catalog-current-source' });
    }
    return source.base;
  }
  if (restored?.uploadOnly && restored.cardJson === input.cardJson) return restored.base;
  if (restored && restored.cardJson === input.cardJson && restored.lang === view.lang &&
      restored.magic === view.useMagicWording && restored.showNormal === view.showNormal) {
    return restored.base;
  }
  const model = isBlankToken(input.cardJson)
    ? await mapBlankTokenToRenderModel(input.cardJson, view.lang, view.useMagicWording)
    : isCustomCard(input.cardJson)
      ? await mapCustomCardToRenderModel(
          input.cardJson,
          view.lang,
          view.useMagicWording,
          view.showNormal,
          input.artIndex,
          restored?.dataUrl
        )
      : mapYgoProToRenderModel(
          input.cardJson,
          view.lang,
          input.artIndex,
          false,
          view.useMagicWording,
          view.showNormal
        );
  // A made-here source can legitimately change type/locale while keeping its
  // original generated artwork. Keep the actual restored original in use.
  if (restored && isMadeHere(input.cardJson) && input.cardJson.sourceId == null && !input.cardJson.card_images?.length) {
    model.artworkUrl = restored.dataUrl;
    model.artworkFallbackUrl = '';
  }
  return model;
}

async function buildModel(input, view, preparedBase = null) {
  const currentBase = preparedBase ?? await generateCurrentModel(input, view);
  const base = { ...currentBase };
  // Keep the selected original on currentBase for C07 (including a hidden base
  // below a shared replacement). Ordinary drawing still uses the same photo.
  if (input.customArtUrl) {
    base.artworkUrl = input.customArtUrl;
    base.artworkFallbackUrl = '';
  }
  const row = input.historyRow;
  if (row) {
    // A prepared source remains valid only for the exact generated current
    // pair and literal base. The snapshot is also used by a later PDF draw.
    if (row.requestedLocale !== view.lang || row.choice !== input.errataChoice ||
        row.current.desc !== currentBase.desc || row.current.pendDesc !== currentBase.pendDesc ||
        row.literal?.base.name !== currentBase.name || row.literal?.base.typeLine !== currentBase.typeLine) {
      throw new Error('Historical text source changed');
    }
    Object.assign(base, baseTextOf(row));
  }
  const model = { ...base };
  applyCardEdits(model, input.edits, view.lang, { magicWording: view.useMagicWording });
  applyCardText(model, view.cardText, input.edits);
  return { base, model, currentBase };
}

// Generated source inputs exclude artwork, manual edits and historical choice.
// A source fact can therefore survive an art/quantity change or a shared move.
function historySourceBinding(item) {
  const { instance, tileId, editGroupId, card, restoredSource, origin, canonicalId, textLocale, customType,
    lang, langRevision, useMagicWording, showNormal } = compositionBinding(item);
  return { instance, tileId, editGroupId, card, restoredSource, origin, canonicalId, textLocale, customType,
    lang, langRevision, useMagicWording, showNormal };
}

function rawModelBinding(item) {
  const { artworkId, artIndex, customArtUrl, attribute, level, atk, def } = compositionBinding(item);
  return { ...historySourceBinding(item), artworkId, artIndex, customArtUrl, attribute, level, atk, def };
}

function sameBindings(a, b) {
  return Boolean(a && b && Object.keys(a).every((key) => Object.is(a[key], b[key])));
}

function sameSourceValue(a, b) {
  if (a === b) return true;
  if (!a || !b || typeof a !== 'object' || typeof b !== 'object') return false;
  const array = Array.isArray(a);
  if (array !== Array.isArray(b) || (array && a.length !== b.length)) return false;
  if (!array && [a, b].some((value) => {
    const proto = Object.getPrototypeOf(value);
    return proto !== Object.prototype && proto !== null;
  })) return false;
  // Validated record members are unordered. Array positions and member
  // presence, including absent versus explicitly present values, are exact.
  const keys = Object.keys(a);
  return keys.length === Object.keys(b).length &&
    keys.every((key) => Object.hasOwn(b, key) && sameSourceValue(a[key], b[key]));
}

function historySourceIsCurrent(item) {
  return tilesById.get(item.tileId) === item &&
    (!item.restoredSource?.offlineCatalog || currentOfflineSource(item.restoredSource, item.cardJson, item.artIndex) !== null) &&
    sameBindings(historySourceRows.get(item)?.binding, historySourceBinding(item));
}

function historyRowFor(item, projection) {
  if (!projection || projection.instance !== deckDoc.instance || projection.epoch !== historyBook.sourceEpoch ||
      projection.locale !== state.lang || historyBook.pending || !historySourceIsCurrent(item)) return null;
  const row = projection.rows.get(item.editKey);
  const source = registeredHistoryGroups.get(item.editKey);
  if (!row || row.choice !== item.errataChoice ||
      !source || !sameSourceValue(row.current, source.current) ||
      !sameSourceValue(row.literal?.base, source.literalBase) ||
      (row.history && (!projection.context || projection.context !== currentHistoryContext()))) return null;
  return row;
}

function historyPublicationIsCurrent() {
  const projection = historyPublished;
  return Boolean(projection && projection.instance === deckDoc.instance &&
    projection.epoch === historyBook.sourceEpoch && projection.mode === historyModeIntent &&
    projection.locale === state.lang && !historyBook.pending &&
    (!projection.hasHistory || (projection.context && projection.context === currentHistoryContext())));
}

function historyViewIsCurrent() {
  return state.deck.length === 0 ||
    (historyPublicationIsCurrent() && state.deck.every((item) =>
      !item.drawFailure && !item.historyDrawFailed && historySourceIsCurrent(item)));
}

function wakeHistoryProjection() {
  for (const resolve of historyWaiters) resolve();
  historyWaiters.clear();
}

function waitForHistoryChange() {
  return new Promise((resolve) => historyWaiters.add(resolve));
}

function liveHistoryGroups() {
  const ready = getReferenceState();
  const reference = ready === historyReferenceState ? ready.view : null;
  const groups = new Map();
  const unavailable = new Set();
  for (const item of state.deck) {
    const source = historySourceIsCurrent(item) ? historySourceRows.get(item).source : null;
    if (!source) {
      unavailable.add(item.editKey);
      continue;
    }
    const unresolvedServiceId = unresolvedCatalogTextService(item, source, reference);
    if (source.origin === 'catalog' && source.canonicalClaim === null && !unresolvedServiceId) {
      unavailable.add(item.editKey);
      continue;
    }
    let canonicalId = null;
    if (!unresolvedServiceId && reference && (source.origin === 'catalog' || source.origin === 'catalogToken')) {
      const observed = reference.resolve(source.sourceCardId);
      const claim = reference.resolve(source.canonicalClaim);
      if (claim.match === 'primary' && ['primary', 'alias'].includes(observed.match) &&
          observed.canonicalId === claim.canonicalId) {
        canonicalId = claim.canonicalId;
      } else if (claim.match === 'primary' || ['primary', 'alias'].includes(observed.match)) {
        unavailable.add(item.editKey);
        continue;
      }
    }
    const old = registeredHistoryGroups.get(item.editKey);
    // An independently arriving reference is capability, not new intent for
    // the same already admitted source. A fresh choice/source can reselect it.
    if (old && old.canonicalId === null && canonicalId !== null && !historyReselect.has(item.editKey) &&
        sameSourceValue(old.current, source.current) && sameSourceValue(old.literalBase, source.literalBase)) {
      canonicalId = null;
    }
    const input = { origin: source.origin, canonicalId, choice: item.errataChoice,
      ...(unresolvedServiceId ? { unresolvedServiceId } : {}),
      current: source.current, literalBase: source.literalBase };
    const previous = groups.get(item.editKey);
    if (previous && !sameSourceValue(previous, input)) unavailable.add(item.editKey);
    else if (!previous) groups.set(item.editKey, input);
  }
  for (const id of unavailable) groups.delete(id);
  return groups;
}

function reconcileHistoryGroups(groups) {
  for (const [id, prior] of registeredHistoryGroups) {
    const next = groups.get(id);
    if (!next || next.origin !== prior.origin || next.canonicalId !== prior.canonicalId) {
      historyBook.dropGroup(id);
      registeredHistoryGroups.delete(id);
    }
  }
  if (historyLocaleRevision !== langRevision) {
    const ticket = historyBook.beginLocale(state.lang);
    const pairs = new Map();
    const updated = new Map();
    for (const [id, prior] of registeredHistoryGroups) {
      const next = groups.get(id);
      if (next.current.status === 'local') continue;
      pairs.set(id, { stamp: historyBook.localeSourceStamp(id, ticket), current: next.current, literalBase: next.literalBase });
      updated.set(id, { ...prior, current: next.current, literalBase: next.literalBase });
    }
    if (!historyBook.commitLocale(ticket, state.lang, pairs)) {
      historyBook.cancelLocale(ticket);
      throw new Error('Historical text locale changed');
    }
    for (const [id, input] of updated) registeredHistoryGroups.set(id, input);
    historyLocaleRevision = langRevision;
  }
  historyBook.setGlobalMode(historyModeIntent);
  for (const [id, input] of groups) {
    const prior = registeredHistoryGroups.get(id);
    if (!prior) {
      historyBook.addGroup(id, input);
    } else {
      if (!sameSourceValue(prior.current, input.current) || !sameSourceValue(prior.literalBase, input.literalBase)) {
        if (!historyBook.setCurrent(id, input.current, { stamp: historyBook.sourceStamp(id), literalBase: input.literalBase })) {
          throw new Error('Historical text base changed');
        }
      }
      if (prior.choice !== input.choice) historyBook.setChoice(id, input.choice);
    }
    registeredHistoryGroups.set(id, input);
  }
  for (const id of historyRetries) historyBook.retryDataset(id);
  historyRetries.clear();
  historyReselect.clear();
}

async function prepareHistorySource(item) {
  const input = tileInput(item, null);
  const binding = rawModelBinding(item);
  const sourceBinding = historySourceBinding(item);
  const base = await generateCurrentModel(input, cardView());
  if (tilesById.get(item.tileId) !== item || !sameBindings(binding, rawModelBinding(item))) return;
  historySourceRows.set(item, { binding: sourceBinding, source: generatedTextSource(sourceBinding, base) });
  preparedHistoryBases.set(item, { binding, base });
}

async function runHistoryProjection() {
  try {
    for (;;) {
      const intent = historyIntent;
      const doc = deckDoc;
      if (doc.instance !== historyInstance) throw new Error('Historical text owner changed');
      if (historyLanguageLoading) {
        await waitForHistoryChange();
        continue;
      }
      const items = [...state.deck];
      const preparation = await Promise.allSettled(items.filter((item) => !historySourceIsCurrent(item)).map(prepareHistorySource));
      if (intent !== historyIntent || doc !== deckDoc || historyLanguageLoading) continue;
      const preparationFailure = preparation.find((result) => result.status === 'rejected');
      if (preparationFailure) throw preparationFailure.reason;
      if (items.some((item) => !historySourceIsCurrent(item))) continue;
      reconcileHistoryGroups(liveHistoryGroups());
      while (historyBook.pending && intent === historyIntent && doc === deckDoc) await waitForHistoryChange();
      if (intent !== historyIntent || doc !== deckDoc || historyLanguageLoading) continue;
      const snapshot = historyBook.capture();
      if (!snapshot || snapshot.locale !== state.lang || snapshot.globalMode !== historyModeIntent) {
        throw new Error('Historical text did not settle');
      }
      if (snapshot.rows.size !== registeredHistoryGroups.size ||
          [...registeredHistoryGroups].some(([id, input]) => {
            const row = snapshot.rows.get(id);
            return !row || row.choice !== input.choice || row.requestedLocale !== state.lang ||
              !sameSourceValue(row.current, input.current) || !sameSourceValue(row.literal?.base, input.literalBase);
          })) throw new Error('Historical text group did not settle');
      const hasHistory = [...snapshot.rows.values()].some((row) => row.history !== null);
      const context = currentHistoryContext();
      if (hasHistory && !context) throw new Error('Historical text reference changed');
      const projection = Object.freeze({
        instance: doc.instance, epoch: historyBook.sourceEpoch, mode: snapshot.globalMode,
        locale: snapshot.locale, rows: snapshot.rows, context, hasHistory,
      });
      const draws = await Promise.allSettled(items.map((item) => {
        const action = convertedArtworkActions.get(item);
        if (!action?.waitingForHistory) return drawDeckItem(item, false, projection);
        action.waitingForHistory = false;
        return drawDeckItem(item, false, projection, action);
      }));
      if (intent !== historyIntent || doc !== deckDoc || historyBook.pending ||
          projection.epoch !== historyBook.sourceEpoch || historyLanguageLoading) continue;
      const failure = draws.find((result) => result.status === 'rejected');
      if (failure) throw failure.reason;
      if (items.some((item) => item.drawFailure)) throw items.find((item) => item.drawFailure).drawFailure.error;
      if (items.some((item) => {
        const entry = compositionRows.get(item);
        return !entry || !compositionBindingIsCurrent(item, entry.binding);
      })) throw new Error('Historical text presentation did not settle');
      historyPublished = projection;
      for (const item of items) preparedHistoryBases.delete(item);
      historyProjectionFailed = false;
      dom.errataModeProjectionFailed.hidden = true;
      syncHistoryNotice();
      break;
    }
  } catch (error) {
    historyProjectionFailed = true;
    dom.errataModeProjectionFailed.hidden = false;
    throw error;
  } finally {
    historyProjection = null;
    syncBusyControls();
    refreshPrintPreview();
    scheduleImagePublication();
  }
}

function requestHistoryProjection() {
  invalidateMarkedLiveFrontCohort();
  historyIntent++;
  wakeHistoryProjection();
  if (!historyProjection) {
    historyProjection = Promise.resolve().then(runHistoryProjection);
    syncBusyControls();
  }
  return historyProjection;
}

async function requestHistoryRetryProjection(item) {
  const control = item.historyControl;
  const { retry, select } = control;
  if (document.activeElement !== retry) return requestHistoryProjection();

  const doc = deckDoc;
  const { tileId, editKey } = item;
  let focusMoved = false;
  const trackFocus = ({ target }) => {
    if (target !== document.body) focusMoved = true;
  };
  document.addEventListener('focusin', trackFocus);
  try {
    await requestHistoryProjection();
  } finally {
    document.removeEventListener('focusin', trackFocus);
    // The draw can hide Retry before the overlay uncovers the tile, including on failure.
    if (!focusMoved && document.activeElement === document.body && deckDoc === doc &&
        tilesById.get(tileId) === item && item.tileId === tileId && item.editKey === editKey &&
        item.historyControl === control && retry.hidden && select.isConnected &&
        item.cardEl?.contains(select) && !select.disabled && !select.closest('[hidden], [inert]')) {
      select.focus();
    }
  }
}

// What a tile shows once a model is drawn on it with a watermark, in Lo-Fi or Hi-Fi images (see
// item.painted)
function paintKey(model, watermark, assetMode) {
  const cached = immutablePaintKeys.get(model);
  if (!cached) return JSON.stringify([model, watermark, assetMode]);
  const options = JSON.stringify([watermark, assetMode]);
  if (cached.options !== options) {
    cached.options = options;
    cached.key = JSON.stringify([model, watermark, assetMode]);
  }
  return cached.key;
}

// The same checked front revalidates its paint throughout asset preparation.
// Only models we own and deeply freeze can reuse their serialized paint key.
const immutablePaintKeys = new WeakMap();

function immutablePaintModel(model) {
  const immutable = immutablePdfValue(model);
  if (!immutablePaintKeys.has(immutable)) immutablePaintKeys.set(immutable, {});
  return immutable;
}

/**
 * Rebuilds CardRenderModel for an item (preserving customArtUrl if set) and re-renders its canvas.
 * item.paintPlan says what this draw paints, once it knows (see drawDeckItem).
 */
function renderDeckItem(item, { qualityOnly = false, artworkAction = null } = {}) {
  if (tilesById.get(item.tileId) !== item) return Promise.resolve();
  if (tileNeedsHistoryProjection(item)) {
    return projectHistoryForArtworkAction(artworkAction);
  }
  if (qualityOnly) item.qualityRefreshing = true;
  return drawDeckItem(item, qualityOnly, historyPublished, artworkAction);
}

function tileNeedsHistoryProjection(item) {
  return historyProjection || historyProjectionFailed || item.historyDrawFailed ||
    !historyPublicationIsCurrent() || !historySourceIsCurrent(item);
}

// A deliberate action may need a fresh C05/history projection before it
// can prepare artwork. Carry only that action into its pending projection.
function projectHistoryForArtworkAction(action) {
  if (action?.isCurrent()) action.waitingForHistory = true;
  return requestHistoryProjection();
}

function retireConvertedArtworkAction(item, action = convertedArtworkActions.get(item)) {
  if (!action || convertedArtworkActions.get(item) !== action) return;
  convertedArtworkActions.delete(item);
  action.controller.abort();
}

function revokeStaleConvertedArtworkActions() {
  for (const [item, action] of convertedArtworkActions) {
    if (!action.isCurrent()) retireConvertedArtworkAction(item, action);
  }
}

function checkedCatalogArtworkOwner(item, ready, serviceId, artworkId) {
  if (ready?.state !== 'ready' || getReferenceState() !== ready || !item.canonicalId) return false;
  const { view } = ready;
  const service = view.resolve(serviceId);
  return view.resolve(item.canonicalId).match === 'primary' && view.tokenStatus(item.canonicalId) === 'nonToken' &&
    ['primary', 'alias'].includes(service.match) && service.canonicalId === item.canonicalId &&
    view.artwork(item.canonicalId, artworkId) === artworkId;
}

function unresolvedArtworkRetryOwner(item, ready, serviceId) {
  return ready?.state === 'ready' && getReferenceState() === ready &&
    unresolvedCatalogServiceId(item) === serviceId && isUnresolvedImportSource(item, serviceId, ready.view);
}

// Called after a deliberate Load, artwork selection or Retry.
// The tile map is P04's stable root across revisions and reselection.
async function renderSelectedCatalogArtwork(items, targets, ready, { directRetry, qualityOnly = false } = {}) {
  const redrawWithoutAdmission = () => {
    if (directRetry && !qualityOnly) return;
    return renderDeckItems(targets, undefined, { qualityOnly });
  };
  if (ready?.state !== 'ready' || getReferenceState() !== ready) return redrawWithoutAdmission();
  const doc = deckDoc;
  const root = tilesById;
  const lang = state.lang;
  const revision = langRevision;
  const assetMode = state.assetMode;
  const deadlineMs = Date.now() + CONVERTED_ARTWORK_ACTION_MS;
  const actions = new Map();
  const acquisition = {};
  const owners = new Map(tilesOf(doc).map((tile) => [tile.tileId, tile]));
  for (const item of items) {
    const tile = owners.get(item.tileId);
    const card = item.cardJson;
    if (tile?.kind !== 'catalog' || !tile.artworkId ||
        kindOf(card) !== 'catalog' || item.restoredSource || item.customArtUrl ||
        committedArtGroups.has(tile.editGroupId)) continue;
    const serviceId = String(card.id);
    const checkedOwner = checkedCatalogArtworkOwner(item, ready, serviceId, tile.artworkId);
    const viewOnly = !checkedOwner && directRetry !== undefined &&
      Boolean(currentSelectedArtworkMissing(item)) && unresolvedArtworkRetryOwner(item, ready, serviceId);
    if (!checkedOwner && !viewOnly) continue;
    const artIndex = artIndexOfId(card, tile.artworkId);
    const gallery = card.card_images;
    const row = gallery?.[artIndex];
    const address = row?.image_url_cropped || row?.image_url;
    if (typeof address !== 'string' || !CHECKED_CATALOG_ARTWORK_ADDRESS.test(address)) continue;
    const artworkUrl = buildCorsSafeImageUrls(address).primary;
    const canvas = item.canvas;
    if (!canvas?.isConnected || item.cardEl?.parentElement !== dom.previewGrid || !item.cardEl.contains(canvas)) continue;

    retireConvertedArtworkAction(item);
    const action = {
      root, card, canvas, serviceId, artworkId: tile.artworkId, artIndex, address, artworkUrl, deadlineMs,
      acquisition, directRetry: directRetry ? {} : undefined, viewOnly,
      controller: new AbortController(), waitingForHistory: false, draw: null,
      isCurrent: () => convertedArtworkActions.get(item) === action && !action.controller.signal.aborted &&
        Date.now() < deadlineMs && doc === deckDoc && root === tilesById && root.get(tile.tileId) === item &&
        getReferenceState() === ready && state.lang === lang && langRevision === revision && state.assetMode === assetMode &&
        item.origin === 'catalog' && item.canonicalId === tile.canonicalId && item.artworkId === tile.artworkId &&
        item.editKey === tile.editGroupId && item.copyIds.length === tile.copyIds.length &&
        item.copyIds.every((id, i) => id === tile.copyIds[i]) &&
        item.canvas === canvas && canvas.isConnected && item.cardEl?.parentElement === dom.previewGrid &&
        item.cardEl.contains(canvas) &&
        item.cardJson === card && card.card_images === gallery && gallery[artIndex] === row &&
        String(card.id) === serviceId && String(row.id) === tile.artworkId &&
        (row.image_url_cropped || row.image_url) === address && artIndexOfId(card, tile.artworkId) === artIndex &&
        !item.restoredSource && !item.customArtUrl && !committedArtGroups.has(tile.editGroupId),
    };
    convertedArtworkActions.set(item, action);
    actions.set(item, action);
  }
  if (actions.size === 0) return redrawWithoutAdmission();

  const retire = () => {
    for (const [item, action] of actions) retireConvertedArtworkAction(item, action);
  };
  const timer = setTimeout(retire, Math.max(0, deadlineMs - Date.now()));
  try {
    const result = await renderDeckItems(targets, actions, { qualityOnly });
    if (historyProjection && [...actions.values()].some((action) => action.waitingForHistory)) await historyProjection;
    return result;
  } finally {
    clearTimeout(timer);
    retire();
  }
}

function admitSelectedArtwork(item, action, currentBase, model, isCurrent) {
  if (!action?.isCurrent() || action.draw !== null || !isCurrent()) return null;
  const selection = catalogArtworkSelectionOf(currentBase);
  if (!selection || selection.cardId !== action.serviceId || selection.selectedId !== action.artworkId ||
      selection.artIndex !== action.artIndex || selection.address !== action.address ||
      selection.artworkUrl !== action.artworkUrl || currentBase.id !== model.id ||
      currentBase.artIndex !== model.artIndex || currentBase.artworkUrl !== model.artworkUrl ||
      currentBase.artworkFallbackUrl !== model.artworkFallbackUrl || model.artworkFallbackUrl !== action.address) return null;
  const draw = item.draws;
  const cardJson = immutablePdfValue(action.card);
  action.draw = draw;
  return createConvertedArtworkAdmission({
    root: action.root, cardJson, selection, canvas: action.canvas, signal: action.controller.signal,
    deadlineMs: action.deadlineMs, acquisition: action.acquisition,
    directRetry: action.directRetry, viewOnly: action.viewOnly,
    isCurrent: () => action.isCurrent() && item.draws === draw && item.artIndex === action.artIndex && isCurrent(),
  });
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
async function drawDeckItem(item, qualityOnly, projection = historyPublished, artworkAction = null) {
  if (tilesById.get(item.tileId) === item) invalidateMarkedLiveFrontCohort();
  const priorAction = convertedArtworkActions.get(item);
  if (priorAction?.draw != null) retireConvertedArtworkAction(item, priorAction);
  const selectedState = selectedArtworkState(item);
  abortSelectedArtworkRead(selectedState);
  if (selectedState) {
    currentSelectedArtworkGallery(item, selectedState);
    selectedState.drawDoc = deckDoc;
    if (selectedState.owner && !selectedOwnerIsCurrent(item, selectedState, selectedState.owner)) {
      clearSelectedArtworkOwner(selectedState);
    }
  }
  const draw = (item.draws ?? 0) + 1;
  item.draws = draw;
  // The preliminary draw establishes the real selected base and same-call
  // printed receipt. Source-bound artwork and syntax effects are visible
  // after the checked composer paints the current front.
  if (item.canvas) item.canvas.style.visibility = needsCheckedTilePaint(item) ? 'hidden' : '';
  retireCompositionRow(item);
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
    await paintTile(item, isLatest, plan, drawn.promise, qualityOnly, projection, artworkAction);
  } catch (error) {
    // A superseded draw must wait for the winning draw's outcome. A tile
    // removed from the deck has no remaining picture to publish.
    if (isLatest() && tilesById.get(item.tileId) === item) {
      clearTileRedrawPaint(item);
      retireCompositionRow(item);
      drawn.failure = { error };
      // A non-asset draw failure must not leave a prior picture beside a
      // newly prepared model or source. Recover only on a completed draw.
      item.historyDrawFailed = true;
      item.cardEl?.classList.add('history-draw-failed');
      item.model = null;
      item.baseModel = null;
      item.painted = null;
      item.paintedMode = undefined;
      if (item.fitWarning) item.fitWarning.hidden = true;
      syncCardHistory(item, null);
      refreshEditorHistoryFor(item);
    }
  } finally {
    plan(null);
    if (isLatest()) {
      // The tile's latest draw has ended, whether it painted or not (see tileShowsMode)
      item.drawEnded = draw;
      const previousFailure = item.drawFailure;
      item.drawFailure = drawn.failure;
      item.qualityRefreshing = false;
      drawn.settle();
      if (item.drawn === drawn) item.drawn = null;
      if (previousFailure || drawn.failure) syncBusyControls();
      scheduleImagePublication();
      // A print preview that waits for this tile looks again, even if it painted nothing
      if (tilesById.get(item.tileId) === item) refreshPrintPreview();
    }
  }
  // Replaced meanwhile: settles with the draw that replaced it
  await drawn.promise;
  if (drawn.failure) throw drawn.failure.error;
}

// A promise and the function that settles it
function settler() {
  let settle;
  const promise = new Promise((resolve) => {
    settle = resolve;
  });
  return { promise, settle, failure: null };
}

/** A tile that has left the deck (removed, cleared or replaced): its draws wait for nothing more */
function leaveDeck(item) {
  clearTileRedrawPaint(item);
  retireConvertedArtworkAction(item);
  recoveredCatalogSelections.delete(item);
  const state = selectedArtworkOwners.get(item);
  if (state) {
    clearSelectedArtworkOwner(state);
    clearSelectedArtworkGallery(state);
    selectedArtworkOwners.delete(item);
  }
  retireCompositionRow(item);
  item.drawn?.settle();
}

async function paintTile(item, isLatest, plan, replaced, qualityOnly, projection, artworkAction) {
  const view = cardView();
  // Taken before anything is waited for: the draw keeps to the images chosen when it started
  const assetMode = state.assetMode;
  const input = tileInput(item, projection);
  const binding = compositionBinding(item);
  const intent = historyIntent;
  const rawBinding = rawModelBinding(item);
  const prepared = preparedHistoryBases.get(item);
  preparedHistoryBases.delete(item);
  const currentBase = prepared && sameBindings(prepared.binding, rawBinding)
    ? prepared.base : await generateCurrentModel(input, view);
  const currentDraw = () => isLatest() && tilesById.get(item.tileId) === item &&
    intent === historyIntent && !historyBook.pending && projection?.epoch === historyBook.sourceEpoch;
  const current = () => currentDraw() && compositionBindingIsCurrent(item, binding);
  if (historyProjection && tilesById.get(item.tileId) === item && sameBindings(rawBinding, rawModelBinding(item))) {
    preparedHistoryBases.set(item, { binding: rawBinding, base: currentBase });
  }
  if (!currentDraw()) return;
  if (!current()) {
    projectHistoryForArtworkAction(artworkAction).catch((error) => console.error(error));
    return;
  }
  const source = generatedTextSource(binding, currentBase);
  const previous = historySourceRows.get(item);
  if (!historySourceIsCurrent(item) || !sameSourceValue(previous?.source, source)) {
    historySourceRows.set(item, { binding: historySourceBinding(item), source });
    preparedHistoryBases.set(item, { binding: rawModelBinding(item), base: currentBase });
    projectHistoryForArtworkAction(artworkAction).catch((error) => console.error(error));
    return;
  }
  const { base, model: builtModel } = await buildModel(input, view, currentBase);
  if (!current()) return;
  const model = immutablePaintModel(builtModel);
  const modelChanged =
    !qualityOnly ||
    JSON.stringify(item.baseModel) !== JSON.stringify(base) ||
    JSON.stringify(item.model) !== JSON.stringify(model);
  const publishModelLabels = () => {
    // The source caption and fit belong to the completed picture or
    // its explicit unavailable placeholder.
    syncCardHistory(item, projection);
    selectionView?.updateTileName(item.tileId, model.name ?? item.cardJson?.name ?? '');
    syncQuantityLabel(item);
    if (modelChanged) refreshCardEditDialog(item);
    refreshEditorHistoryFor(item);
    syncCardEditButtons(item);
    return syncTextFitWarning(item, model, input.edits, view);
  };
  const publishModel = (draw, paintCurrent, admission) => {
    item.historyDrawFailed = false;
    item.cardEl?.classList.remove('history-draw-failed');
    item.baseModel = base;
    item.model = model;
    publishCompositionRow(item, binding, base, input.edits, currentBase, input.historyRow, model, view,
      draw, paintCurrent, admission);
    return publishModelLabels();
  };
  let fitChecked;
  if (item.canvas) {
    item.canvas.style.visibility = needsCheckedTilePaint(item, model) ? 'hidden' : '';
    const key = paintKey(model, view.watermark, assetMode);
    let painted;
    plan({ key, done: new Promise((resolve) => (painted = resolve)) });
    let admission = null;
    let retainedRead = null;
    try {
      let paint;
      const generations = compositionSources(model, view.watermark).map((id) => [id, sourceGeneration(id)]);
      const sourcesAreCurrent = () => generations.every(([id, generation]) => sourceGeneration(id) === generation);
      const restartIfRetired = (isDrawCurrent = current) => {
        if (sourcesAreCurrent()) return false;
        if (isDrawCurrent()) {
          renderDeckItem(item, { qualityOnly: true }).catch((err) => console.error(err));
          refreshPrintPreview();
        }
        return true;
      };
      const canvas = item.canvas;
      const paintCurrent = () => current() && item.canvas === canvas && sourcesAreCurrent();
      const fence = selectedArtworkFence(item);
      const covered = committedUploadWithoutBase(binding);
      const localPhoto = binding.customArtUrl?.startsWith('blob:') &&
        model.artworkUrl === binding.customArtUrl && model.artworkFallbackUrl === '';
      const retainedTargetIsCurrent = () => current() && item.canvas === canvas && canvas.isConnected &&
        state.assetMode === assetMode && sameSourceValue(state.watermark, view.watermark);
      const retainedPaintCurrent = () => retainedTargetIsCurrent() && sourcesAreCurrent();
      if (fence && !localPhoto && !covered) {
        retainedRead = beginSelectedArtworkRead(item, currentBase, model, retainedPaintCurrent, binding.artGroup);
      }
      if (!retainedRead && !covered) {
        admission = admitSelectedArtwork(item, artworkAction, currentBase, model, paintCurrent);
        if (admission && !admission.viewOnly && !fence) {
          selectedArtworkState(item, true).fences.set(item.artworkId, 'attempted');
        }
      }
      const recovered = !admission && !retainedRead ? currentRecoveredCatalogSelection(item) : null;
      const recoveredCatalogView = recovered ? {
        canvas, artwork: recovered.artwork,
        isCurrent: () => retainedPaintCurrent() && currentRecoveredCatalogSelection(item) === recovered,
      } : null;
      const recoveredViewIsCurrent = () => recoveredCatalogView.isCurrent() &&
        isRecoveredCatalogViewCurrent(recovered.artwork, model.artworkUrl, model.artworkFallbackUrl);
      const clearRecoveredView = () => {
        if (recoveredCatalogSelections.get(item) === recovered) recoveredCatalogSelections.delete(item);
      };
      const priorMissing = currentSelectedArtworkMissing(item);
      const showUnavailable = async (results) => {
        if (retainedRead && retainedRead.state.read === retainedRead) abortSelectedArtworkRead(retainedRead.state);
        const fit = publishModel();
        showTileUnavailable(item, results);
        await fit;
      };
      const currentViewPaint = () => current() && item.canvas === canvas && !restartIfRetired();
      const drawViewPaint = async (paint) => {
        if (!covered && paint.paintSyntaxView) {
          try {
            const draw = await paint.paintSyntaxView(canvas, resolveAppEdition(input.edits, view), currentViewPaint);
            return draw && { draw, styled: true };
          } catch (error) {
            if (!currentViewPaint()) return null;
            if (!(error instanceof AssetSourceError || error instanceof OrdinaryTextUnavailable)) throw error;
            // The artwork outcome still supplies the current warning and Retry.
            // Keep the literal preliminary pixels hidden when styling failed.
          }
        }
        return currentViewPaint() ? { draw: paint(canvas), styled: false } : null;
      };
      const publishViewPaint = (paint, draw, missingArtwork = null, styled = false) => {
        const sources = paint.results ?? [];
        const styledProxy = styled && draw?.branch === 'proxy';
        const viewOnly = !draw || missingArtwork !== null || styledProxy;
        const coveredPreliminary = covered && !draw && missingArtwork === null;
        const degraded = (viewOnly && !coveredPreliminary) || sources.some((source) => source.failures.length > 0);
        item.painted = styledProxy ? `${key}#view-only` : degraded ? `${key}#degraded` : key;
        item.paintedMode = assetMode;
        const fit = viewOnly ? publishModel() : publishModel(draw, paintCurrent, admission);
        if (styled && viewOnly && currentViewPaint()) canvas.style.visibility = '';
        syncTileQuality(item, sources, false, missingArtwork);
        syncArtLabel(item, model.artIndex ?? item.artIndex);
        return fit;
      };
      const paintWithoutSelectedArtwork = async (missing = priorMissing) => {
        if (!covered && !missing) {
          await showUnavailable([]);
          return;
        }
        // Keep the accepted model's selected address, but do not acquire it for this view-only draw.
        const missingArtView = { ...model, artworkUrl: '', artworkFallbackUrl: '' };
        let paint;
        try {
          paint = await Promise.race([
            prepareCard(missingArtView, view.watermark, assetMode, { policy: 'view' }), replaced,
          ]);
        } catch (error) {
          if (!current() || restartIfRetired()) return;
          if (!(error instanceof AssetSourceError)) throw error;
          await showUnavailable(error.results ?? []);
          return;
        }
        if (!paint || !currentViewPaint()) return;
        const result = await drawViewPaint(paint);
        if (!result || !currentViewPaint() || !result.draw.isCurrent()) return;
        await publishViewPaint(paint, null, missing, result.styled);
        if (current()) refreshPrintPreview();
      };
      if (covered) {
        // This preliminary canvas remains hidden until the checked foreground is painted.
        await paintWithoutSelectedArtwork(null);
        return;
      }
      if ((fence || priorMissing) && !admission && !retainedRead && !localPhoto) {
        if (priorMissing || (fence === 'attempted' && !binding.customArtUrl && !binding.artGroup && !binding.restoredSource)) {
          await paintWithoutSelectedArtwork();
        } else {
          await showUnavailable([]);
        }
        return;
      }

      if (retainedRead) {
        const { lease, owner, state: readState } = retainedRead;
        // Retirement makes the lease stale even if this draw still owns the target.
        const restartRetainedIfRetired = () => restartIfRetired(() =>
          retainedTargetIsCurrent() && readState.read === retainedRead && !lease.signal.aborted &&
          selectedOwnerIsCurrent(item, readState, owner));
        const isTargetCurrent = (actualLease, artworkModel, actualModel, actualCanvas) =>
          actualLease === lease && artworkModel === currentBase && actualModel === model &&
          actualCanvas === canvas && lease.isCurrent();
        let prepared = null;
        let closed = false;
        let retained = null;
        let entry = null;
        let failure = null;
        let sources = [];
        try {
          // Keep custody of a delivered handle even when replacement wins
          // the race before this draw's continuation runs.
          const preparing = prepareRetainedCatalogCard(model, view.watermark, assetMode, {
            artworkModel: currentBase, retainedArtwork: lease, isTargetCurrent,
          }).then((handle) => {
            if (closed) releaseImageOwner(() => handle.release(), false);
            else prepared = handle;
            return handle;
          }, (error) => {
            if (typeof error?.retryCleanup === 'function') {
              queueImageCleanup(() => error.retryCleanup(), false);
            }
            throw error;
          });
          const handle = await Promise.race([preparing, replaced]);
          if (!handle || restartRetainedIfRetired() || !lease.isCurrent()) return;

          // After preparation, release() on the delivered handle owns cleanup
          // even if paintTo refuses or fails partway through the draw.
          handle.assertCurrent();
          sources = handle.results;
          const draw = handle.paintTo(canvas);
          handle.assertCurrent();
          if (!retainedRead.accept(draw)) throw new Error('Retained artwork paint could not be verified');

          const paintedKey = sources.some(({ failures }) => failures.length > 0) ? `${key}#degraded` : key;
          item.model = model;
          item.baseModel = base;
          item.painted = paintedKey;
          item.paintedMode = assetMode;
          retained = retainedCatalogDraw(item, retainedRead.state, owner, canvas, model, retainedPaintCurrent);
          if (!retained || !lease.isCurrent() || !draw.isCurrent()) {
            throw new Error('Retained artwork target changed before publication');
          }

          const origin = lease.pictureOrigin;
          const receipt = origin === CONVERTED_CATALOG_PROVENANCE ? { converted: retained } : {
            original: Object.freeze({ ...lease.attachment, selectedAddress: lease.selectedAddress,
              responseAddress: lease.responseAddress, canvas, copyBytes: retained.copyBytes,
              isCurrent: retained.isCurrent, release: retained.release }),
          };
          entry = publishCompositionRow(item, binding, base, input.edits, currentBase, input.historyRow, model, view,
            draw, retainedPaintCurrent, null, { origin, receipt });
          if (!entry) throw new Error('Retained artwork source could not be published');
          retained = null; // The composition row now owns the durable watch.

          item.historyDrawFailed = false;
          item.cardEl?.classList.remove('history-draw-failed');
          syncTileQuality(item, sources, false);
          if (lease.isCurrent()) {
            syncArtLabel(item, model.artIndex ?? item.artIndex);
            fitChecked = publishModelLabels();
          }
        } catch (error) {
          if (entry && compositionRows.get(item) === entry) retireCompositionRow(item);
          failure = { error };
        } finally {
          closed = true;
          if (retained) releaseImageOwner(retained.release, false);
          if (prepared) releaseImageOwner(() => prepared.release(), false);
        }
        if (failure) {
          if (restartRetainedIfRetired()) return;
          if (lease.isCurrent()) {
            console.warn('[Images] Retained artwork redraw failed:', failure.error);
            await showUnavailable(failure.error?.results ?? sources);
          }
          return;
        }
        return fitChecked?.then(() => {
          if (retainedPaintCurrent()) refreshPrintPreview();
        });
      }
      try {
        const prepared = prepareCard(model, view.watermark, assetMode, {
          policy: 'view', artworkModel: currentBase,
          ...(admission ? { convertedArtworkAdmission: admission } : {}),
          ...(recoveredCatalogView ? { recoveredCatalogView } : {}),
        });
        paint = await Promise.race([prepared, replaced]);
      } catch (err) {
        if (!current() || restartIfRetired()) return;
        if (err instanceof AssetSourceError) {
          if (admission) retireConvertedArtworkAction(item, artworkAction);
          await showUnavailable(err.results ?? []);
        } else if (admission && !admission.isCurrent()) {
          retireConvertedArtworkAction(item, artworkAction);
          await paintWithoutSelectedArtwork();
        } else if (recoveredCatalogView && !recoveredViewIsCurrent()) {
          clearRecoveredView();
          await showUnavailable([]);
        } else {
          throw err;
        }
        return;
      }
      if (!current() || item.canvas !== canvas || restartIfRetired() || !paint) return;
      if (admission && !admission.isCurrent()) {
        retireConvertedArtworkAction(item, artworkAction);
        await paintWithoutSelectedArtwork();
        return;
      }
      if (recoveredCatalogView && !recoveredViewIsCurrent()) {
        clearRecoveredView();
        await showUnavailable([]);
        return;
      }
      const result = await drawViewPaint(paint);
      if (!result || !currentViewPaint() || !result.draw.isCurrent()) return;
      const { draw, styled } = result;
      const missingArtwork = selectedArtworkMissFromDraw(item, currentBase, model, draw);
      if (admission?.viewOnly && draw.recoveredArtwork && draw.isCurrent()) {
        recoveredCatalogSelections.set(item, {
          instance: deckDoc.instance, root: tilesById, canvas, ready: getReferenceState(),
          editGroupId: item.editKey, serviceId: artworkAction.serviceId, artworkId: artworkAction.artworkId,
          gallery: artworkAction.card.card_images, artIndex: artworkAction.artIndex, artwork: draw.recoveredArtwork,
        });
      } else if (admission) {
        recoveredCatalogSelections.delete(item);
      }
      fitChecked = publishViewPaint(paint, draw, missingArtwork, styled);
      if (admission) retireConvertedArtworkAction(item, artworkAction);
    } finally {
      if (admission) retireConvertedArtworkAction(item, artworkAction);
      if (retainedRead && retainedRead.state.read === retainedRead) abortSelectedArtworkRead(retainedRead.state);
      painted();
    }
  } else {
    fitChecked = publishModel();
    syncArtLabel(item, model.artIndex ?? item.artIndex);
  }
  await fitChecked;
  if (current()) refreshPrintPreview();
}

/**
 * Shows ⚠ on a tile while its card's text loses lines in a box and the card has no choice for it
 * (see measureCardText). The edit dialog shows the choices, and Export PDF asks for them.
 */
async function syncTextFitWarning(item, model, edits, view) {
  if (!item.fitWarning) return;
  const checked = needsCheckedTilePaint(item, model);
  let unsettled = false;
  try {
    unsettled = (await measureAppCardText(model, edits, view, checked)).some((box) => box.lost > 0 && !box.accepted);
  } catch (err) {
    console.warn('[Fit] Unable to measure the card text:', err);
  }
  // A later draw of the tile shows its own card
  if (item.model !== model) return;
  const tip = t(state.lang, checked ? 'editEffectSyntaxTileFit' : 'fitTileWarning');
  item.fitWarning.hidden = !unsettled;
  item.fitWarning.title = tip;
  item.fitWarning.setAttribute('aria-label', tip);
}

function resolveAppEdition(edits, view) {
  return resolveEdition({
    choice: normalizeEditionChoice(edits?.editionChoice, { group: true }), custom: edits?.editionCustom ?? '',
  }, {
    choice: normalizeEditionChoice(view.cardText.editionChoice), custom: view.cardText.editionCustom ?? '',
  });
}

function measureAppCardText(model, edits, view, checked) {
  return checked || usesEffectSyntax(model)
    ? measureCardText(model, { watermark: view.watermark, editionPlan: resolveAppEdition(edits, view) })
    : measureCardText(model);
}

// Writes a tile's tooltips and button names in the language chosen now
function syncTileLabels(item) {
  for (const [el, key, named] of item.tileLabels ?? []) {
    el.title = t(state.lang, key);
    if (named) el.setAttribute('aria-label', el.title);
  }
  syncTileQuality(item);
  syncCardHistory(item);
  if (item.fitWarning) {
    const tip = t(state.lang, needsCheckedTilePaint(item) ? 'editEffectSyntaxTileFit' : 'fitTileWarning');
    item.fitWarning.title = tip;
    item.fitWarning.setAttribute('aria-label', tip);
  }
  if (item.qtyErrorKey) syncQuantityErrorText(item);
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
    const art = committedArtGroups.get(item.editKey);
    item.editBtn.classList.toggle('is-on', state.textOverrides.has(editKeyOf(item)) ||
      Boolean(art && !sameGroupImages(art.group, defaultGroupImages())));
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

// Wording changes and edits to other groups can require another checked
// paint of a layered tile. The retained pixels belong only to Cards.
const wordingRedrawPaints = new Map();

function clearWordingRedrawPaint(item) {
  const held = wordingRedrawPaints.get(item);
  if (!held) return;
  held.display.remove();
  wordingRedrawPaints.delete(item);
}

function artworkRedrawBinding(item, wordingChange) {
  const { draw, historyEpoch, useMagicWording, showNormal, ...binding } = compositionBinding(item);
  return wordingChange ? binding : { ...binding, historyEpoch, useMagicWording, showNormal };
}

function wordingRedrawView() {
  return JSON.stringify([state.cardText, state.watermark, state.assetMode, historyModeIntent]);
}

function pruneWordingRedrawPaints(previous = deckDoc) {
  if (!wordingRedrawPaints.size) return;
  const view = wordingRedrawView();
  for (const [item, held] of wordingRedrawPaints) {
    if (held.doc !== (held.wordingChange ? deckDoc : previous) ||
        tilesById.get(item.tileId) !== item || item.canvas !== held.canvas ||
        !item.canvas.isConnected || !sameBindings(held.binding, artworkRedrawBinding(item, held.wordingChange)) ||
        !sameSourceValue(held.copyIds, item.copyIds) ||
        view !== held.view || historyProjectionFailed || item.drawFailure || item.historyDrawFailed ||
        item.quality?.unavailable || item.quality?.missingArtwork ||
        held.generations.some(([id, generation]) => sourceGeneration(id) !== generation)) {
      clearWordingRedrawPaint(item);
    } else held.doc = deckDoc;
  }
}

function preserveArtworkRedrawPaints({ doc = deckDoc, editedGroup = null } = {}) {
  pruneWordingRedrawPaints();
  pruneEditorRedrawPaints();
  if (dom.previewGrid.hidden) return;
  const wordingChange = editedGroup === null;
  const view = wordingRedrawView();
  for (const item of state.deck) {
    if (item.editKey === editedGroup || (editedGroup instanceof Set && editedGroup.has(item.editKey))) continue;
    // A second Save may arrive before the first tile has a checked front.
    // Carry its still-current editor pixels across this unrelated edit.
    const editorPaint = editorRedrawPaints.get(item);
    if (editorPaint && !wordingChange) {
      editorPaint.doc = doc;
      continue;
    }
    const held = wordingRedrawPaints.get(item);
    if (held) {
      if (!wordingChange && !held.wordingChange) held.doc = doc;
      continue;
    }
    const { canvas } = item;
    const entry = compositionRows.get(item);
    if (!entry?.binding.artGroup ||
        !canvas?.isConnected || canvas.style.visibility === 'hidden' || item.drawn ||
        item.drawFailure || item.historyDrawFailed || item.quality?.unavailable || item.quality?.missingArtwork ||
        !compositionBindingIsCurrent(item, entry.binding)) continue;
    const receipt = entry.checkedFrontReceipt;
    const recovery = ordinaryDisplayPaints.get(entry);
    const generations = receipt?.canvas === canvas && receipt.model === item.model &&
      receipt.key === item.painted && receipt.isTargetCurrent()
      ? receipt.results.map(({ assetId }) => [assetId, sourceGeneration(assetId)])
      : recovery && ordinaryDisplayPaintIsCurrent(item) ? recovery.generations : null;
    if (!generations) continue;

    // Match the grid's displayed size instead of retaining a second
    // full-resolution backing store for every edited card in the deck.
    const display = document.createElement('canvas');
    const scale = Math.min(window.devicePixelRatio || 1, 2);
    display.width = Math.round(Math.min(canvas.width, 360, (canvas.clientWidth || 240) * scale));
    display.height = Math.round(canvas.height * display.width / canvas.width);
    display.className = 'proxy-canvas proxy-wording-paint';
    display.setAttribute('aria-hidden', 'true');
    const ctx = display.getContext('2d');
    if (!ctx) continue;
    try {
      ctx.drawImage(canvas, 0, 0, display.width, display.height);
      canvas.after(display);
    } catch {
      continue;
    }
    wordingRedrawPaints.set(item, { display, doc, canvas, view, wordingChange, copyIds: [...item.copyIds],
      binding: artworkRedrawBinding(item, wordingChange), generations });
  }
}

// A completed editor draft can cover its accepted tile while the output
// pipeline prepares the committed front on the tile's own canvas.
const editorRedrawPaints = new Map();

function clearEditorRedrawPaint(item) {
  editorRedrawPaints.get(item)?.display.remove();
  editorRedrawPaints.delete(item);
}

function clearTileRedrawPaint(item) {
  clearWordingRedrawPaint(item);
  clearEditorRedrawPaint(item);
}

function editorRedrawBinding(item) {
  const { draw, ...binding } = compositionBinding(item);
  return binding;
}

function editorRedrawView() {
  return JSON.stringify([wordingRedrawView(), state.lang, state.useMagicWording, state.showNormal]);
}

function pruneEditorRedrawPaints(previous = deckDoc) {
  if (!editorRedrawPaints.size) return;
  const view = editorRedrawView();
  for (const [item, held] of editorRedrawPaints) {
    if (previous !== held.doc || tilesById.get(item.tileId) !== item || item.canvas !== held.canvas ||
        !held.canvas.isConnected || !sameBindings(held.binding, editorRedrawBinding(item)) ||
        !sameSourceValue(held.copyIds, item.copyIds) ||
        view !== held.view || historyProjectionFailed || item.drawFailure || item.historyDrawFailed ||
        item.quality?.unavailable || item.quality?.missingArtwork ||
        held.generations.some(([id, generation]) => sourceGeneration(id) !== generation)) {
      clearEditorRedrawPaint(item);
    } else held.doc = deckDoc;
  }
}

// A quantity or list change may leave another tile's draft on display.
// Only carry it across the revision after checking the new copy lists.
function retainUnchangedArtworkPreviews(previous) {
  if (previous === deckDoc || previous.instance !== deckDoc.instance) return;
  pruneWordingRedrawPaints(previous);
  pruneEditorRedrawPaints(previous);
}

function copyArtworkEditorPaint(copyPreview, group, canvas) {
  if (!group || !copyPreview) return null;
  try {
    return copyPreview((source, generations) => {
      const display = document.createElement('canvas');
      const scale = Math.min(window.devicePixelRatio || 1, 2);
      display.width = Math.round(Math.min(source.width, 360, (canvas?.clientWidth || 240) * scale));
      display.height = Math.round(source.height * display.width / source.width);
      display.className = 'proxy-canvas proxy-art-edit-paint';
      display.setAttribute('aria-hidden', 'true');
      const ctx = display.getContext('2d');
      if (!ctx) return null;
      ctx.drawImage(source, 0, 0, display.width, display.height);
      return { display, generations, view: editorRedrawView() };
    });
  } catch {
    return null;
  }
}

function showEditorRedrawPaint(item, paint) {
  if (!paint || tilesById.get(item.tileId) !== item || !item.canvas?.isConnected ||
      paint.view !== editorRedrawView() || item.drawFailure || item.historyDrawFailed ||
      item.quality?.unavailable || item.quality?.missingArtwork ||
      paint.generations.some(([id, generation]) => sourceGeneration(id) !== generation)) return;
  const { canvas } = item;
  clearTileRedrawPaint(item);
  canvas.style.visibility = 'hidden';
  canvas.after(paint.display);
  editorRedrawPaints.set(item, { ...paint, doc: deckDoc, canvas, copyIds: [...item.copyIds],
    binding: editorRedrawBinding(item) });
}

// Redraws asked for in one task are drawn once, after it: a settings reset changes several
// controls at once, and draws started between them would overlap on each card's canvas
let pendingRerender = null;
function rerenderAllCards() {
  pendingRerender ??= Promise.resolve().then(() => {
    pendingRerender = null;
    const failure = currentOrdinaryDisplayFailure();
    const targets = failure ? state.deck.filter((item) =>
      failure.byTile.has(item.tileId) || !ordinaryDisplayPaintIsCurrent(item)) : state.deck;
    return renderDeckItems(targets).finally(scheduleImagePublication);
  });
  return pendingRerender;
}

async function renderDeckItems(items, artworkActions, { qualityOnly = false } = {}) {
  if (qualityOnly && artworkActions?.size && items.some(tileNeedsHistoryProjection)) {
    // Give the shared projection the artwork action before it starts any tile draws.
    for (const action of artworkActions.values()) {
      if (action.isCurrent()) action.waitingForHistory = true;
    }
    return requestHistoryProjection();
  }
  // Every sibling settles before the requested deck presentation finishes.
  const results = await Promise.allSettled(items.map((item) =>
    renderDeckItem(item, { qualityOnly, artworkAction: artworkActions?.get(item) })));
  const failure = results.find((result) => result.status === 'rejected');
  if (failure) throw failure.reason;
  return results.map((result) => result.value);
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
  // The sheets use a per-run view when one live tile's copies are separated.
  // Its quantity belongs to the run; source and drawing readiness belong to
  // the actual owning tile, never an unrelated object with the same ID.
  const owner = tilesById.get(item.tileId);
  if (!owner || (item !== owner && Object.getPrototypeOf(item) !== owner)) return false;
  if (historyBook.pending || historyProjection !== null || historyProjectionFailed ||
      !historyPublicationIsCurrent() || !historySourceIsCurrent(owner)) return false;
  if (owner.drawFailure || owner.historyDrawFailed) return false;
  const receipt = compositionRows.get(owner)?.checkedFrontReceipt;
  if (receipt && !receipt.isTargetCurrent()) return false;
  if (needsCheckedTilePaint(owner)) {
    const tile = tileOf(deckDoc, owner.tileId);
    if (!tile || !checkedReceiptIsCurrent(tile, deckDoc, projectSourceRevision())) return false;
  }
  if (owner.qualityRefreshing) return false;
  if (owner.paintedMode === assetMode || owner.drawEnded === owner.draws) return true;
  return owner.paintedMode === undefined && !changing;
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
  invalidateMarkedLiveFrontCohort();
  state.assetMode = next;
  rerenderAllCards().catch((err) => console.error(err));
  refreshCardEditAssets();
  refreshPrintPreview();
}

// ---------------------------------------------------------------------------------------------
// Card image quality on each tile (C04 v1): a Hi-Fi file that fails is replaced by its own Lo-Fi
// file on the cards that use it, with a warning and Retry beside the card. A required release
// file with no usable version leaves the card unavailable.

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
  font: 'qualityPartFont',
  'name-font': 'qualityPartFont',
  'name-recipes': 'qualityPartNameRecipes',
  'name-pattern': 'qualityPartNamePattern',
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

// Attribute a failure only when every reported owner resolves in the exact
// attempted deck. Unowned and deck-wide authority errors stay global.
function ordinaryFailuresByTile(error, tiles) {
  if (!(error instanceof ProjectError || error instanceof ArtStateError) ||
      ['changed', 'pending', 'cancelled'].includes(error.code) || typeof error.retryCleanup === 'function') return null;
  const issues = error.details?.issues ?? [error.details];
  if (!Array.isArray(issues) || !issues.length) return null;
  const byTile = new Map();
  for (const issue of issues) {
    const { tileId, editGroupId, copyIds, role } = issue;
    if (role === 'back' || (copyIds != null && !Array.isArray(copyIds)) ||
        (!tileId && !editGroupId && !copyIds?.length)) return null;
    const owners = tiles.filter((tile) => (!tileId || tile.tileId === tileId) &&
      (!editGroupId || tile.editGroupId === editGroupId) &&
      (!copyIds?.length || tile.copyIds.some((id) => copyIds.includes(id))));
    if (!owners.length || copyIds?.some((id) => !owners.some((tile) => tile.copyIds.includes(id)))) return null;
    for (const tile of owners) {
      if (!byTile.has(tile.tileId)) {
        byTile.set(tile.tileId, new ProjectError(error.code, {
          ...issue, tileId: tile.tileId, editGroupId: tile.editGroupId, copyIds: tile.copyIds,
        }));
      }
    }
  }
  return byTile;
}

function currentRecoveredCatalogSelection(item) {
  const recovered = recoveredCatalogSelections.get(item);
  if (!recovered) return null;
  const row = item.cardJson.card_images?.[item.artIndex];
  if (recovered.root === tilesById && tilesById.get(item.tileId) === item && recovered.instance === deckDoc.instance &&
      recovered.canvas === item.canvas && item.canvas.isConnected && item.cardEl?.parentElement === dom.previewGrid &&
      item.cardEl.contains(item.canvas) && recovered.ready === getReferenceState() &&
      item.unresolvedImportServiceId === recovered.serviceId && unresolvedCatalogServiceId(item) === recovered.serviceId &&
      item.editKey === recovered.editGroupId && item.artworkId === recovered.artworkId &&
      item.artIndex === recovered.artIndex && item.cardJson.card_images === recovered.gallery &&
      String(row?.id) === recovered.artworkId && (row.image_url_cropped || row.image_url) === recovered.artwork.selectedAddress &&
      !item.restoredSource && !item.customArtUrl && !committedArtGroups.has(item.editKey)) return recovered;
  recoveredCatalogSelections.delete(item);
  return null;
}

function selectedArtworkMissFromDraw(item, base, model, draw) {
  const selection = catalogArtworkSelectionOf(base);
  if (!selection || draw.branch !== 'missing' || !draw.originalFailure ||
      draw.originalFailure.kind === 'cancelled' || !draw.isCurrent() ||
      draw.artworkModel !== base || draw.model !== model || draw.canvas !== item.canvas ||
      draw.selection !== selection || draw.selectedAddress !== selection.address) return null;
  return currentSelectedArtworkMissing(item, {
    instance: deckDoc.instance, tileId: item.tileId, editGroupId: item.editKey,
    canonicalId: item.canonicalId, serviceId: selection.cardId, artworkId: selection.selectedId,
    address: selection.address,
  });
}

// The selected picture survives quantity and text changes. A draw can publish the fact
// only while it owns the canvas. A later replacement invalidates the fact immediately.
function currentSelectedArtworkMissing(item, missing = item.quality?.missingArtwork) {
  if (!missing || tilesById.get(item.tileId) !== item || missing.instance !== deckDoc.instance ||
      missing.tileId !== item.tileId || missing.editGroupId !== item.editKey ||
      item.origin !== 'catalog' || kindOf(item.cardJson) !== 'catalog' || item.canonicalId !== missing.canonicalId ||
      String(item.cardJson.id) !== missing.serviceId || item.artworkId !== missing.artworkId ||
      item.restoredSource || item.customArtUrl || committedArtGroups.has(item.editKey)) return null;
  const row = item.cardJson.card_images?.[artIndexOfId(item.cardJson, item.artworkId)];
  return (row?.image_url_cropped || row?.image_url) === missing.address ? missing : null;
}

function selectedArtworkRetryIsAllowed(item, missing) {
  if (!missing || !CHECKED_CATALOG_ARTWORK_ADDRESS.test(missing.address)) return false;
  const ready = getReferenceState();
  return checkedCatalogArtworkOwner(item, ready, missing.serviceId, missing.artworkId) ||
    unresolvedArtworkRetryOwner(item, ready, missing.serviceId);
}

function needsCheckedTilePaint(item, model = item.model) {
  return committedArtGroups.has(item.editKey) || usesEffectSyntax(model);
}

function checkedFailureAffectsTile(failure, item) {
  if (failure.byTile) return failure.byTile.has(item.tileId);
  if (failure.wholeDeck) return needsCheckedTilePaint(item);
  const details = failure.error?.details ?? {};
  const issues = details.issues?.length ? details.issues : [details];
  return issues.some(({ tileId, editGroupId, copyIds }) => {
    if (tileId) return tileId === item.tileId;
    if (copyIds?.length) return item.copyIds.some((copyId) => copyIds.includes(copyId));
    if (editGroupId) return editGroupId === item.editKey;
    return needsCheckedTilePaint(item);
  });
}

function checkedArtFailure(item) {
  if (liveFrontFailureIsCurrent(liveFrontFailure) && checkedFailureAffectsTile(liveFrontFailure, item)) {
    return liveFrontFailure;
  }
  if (imageFailureIsCurrent(imagePublicationFailure) && checkedFailureAffectsTile(imagePublicationFailure, item)) {
    return imagePublicationFailure;
  }
  return null;
}

function showCheckedFrontFailure() {
  for (const item of state.deck) {
    if (!checkedArtFailure(item)) continue;
    clearTileRedrawPaint(item);
    const styledProxy = usesEffectSyntax(item.model) &&
      item.painted === `${paintKey(item.model, state.watermark, state.assetMode)}#view-only`;
    if (item.canvas && !styledProxy && !currentSelectedArtworkMissing(item)) item.canvas.style.visibility = 'hidden';
    syncTileQuality(item);
  }
  refreshPrintPreview();
}

/**
 * Writes a tile's quality warning and Retry from the results of what it shows (sources, see
 * prepareCard), or from item.quality when sources is left out (a language change). A tile with no
 * failed source shows neither; focus on a Retry that goes away moves to the tile's Edit button.
 */
function syncTileQuality(item, sources, unavailable, missingArtwork = null) {
  const previousMissing = item.quality?.missingArtwork;
  if (sources === undefined) {
    ({ sources = [], unavailable, missingArtwork = null } = item.quality ?? {});
  }
  missingArtwork = currentSelectedArtworkMissing(item, missingArtwork);
  item.quality = { sources, unavailable: !!unavailable, missingArtwork };
  if (Boolean(previousMissing) !== Boolean(missingArtwork)) syncDeckSummary();
  if (!item.qualityWarning) return;
  const checkedFailure = missingArtwork ? null : checkedArtFailure(item);
  const checkedError = checkedFailure?.byTile?.get(item.tileId) ?? checkedFailure?.error;
  const { reason, id } = checkedError?.details ?? {};
  const textOverflow = reason === 'fit-approval-required';
  const failed = sources.filter((s) => s.failures.length > 0);
  const unusable = failed.filter((s) => s.drawn === null);
  const show = failed.length > 0 || !!unavailable || Boolean(checkedFailure || missingArtwork);
  if (show) {
    const name = item.model?.name ?? item.cardJson?.name ?? '';
    const messages = [];
    if (checkedFailure) {
      const role = sources.find(({ assetId }) => assetId === id)?.role ?? (typeof id === 'string' ? id.split(':', 1)[0] : null);
      if (textOverflow) {
        messages.push(t(state.lang, 'fitExportTitle'));
      } else if (reason === 'protected-frame-unavailable') {
        messages.push(t(state.lang, 'artProtectedFrameUnavailable'));
      } else if (unusable.length || Object.hasOwn(QUALITY_PART_KEYS, role)) {
        const parts = qualityParts(unusable.length ? unusable : [{ role }]);
        messages.push(t(state.lang, 'qualityTileUnavailable', { parts }));
      } else {
        messages.push(t(state.lang, 'artRequiredRenderSourceUnavailable'));
      }
    } else {
      if (missingArtwork) {
        messages.push(t(state.lang, 'qualitySelectedArtworkUnavailable', { name, artworkId: missingArtwork.artworkId }));
      }
      if (unavailable || failed.length > 0) {
        const key = unavailable ? 'qualityTileUnavailable' : 'qualityTileFallback';
        messages.push(t(state.lang, key, { parts: qualityParts(unavailable ? unusable : failed) }));
      }
    }
    item.qualityText.textContent = messages.join(' ');
    const tiles = state.deck.filter((d) => d.section === item.section);
    item.qualityRetry.textContent = t(state.lang, 'qualityRetry');
    item.qualityRetry.setAttribute(
      'aria-label',
      t(state.lang, 'qualityRetryName', {
        name,
        section: sectionName(item.section),
        position: tiles.indexOf(item) + 1,
      })
    );
  }
  const hadFocus = document.activeElement === item.qualityRetry;
  const showRetry = failed.length > 0 || !!unavailable || Boolean(checkedFailure && !textOverflow) ||
    selectedArtworkRetryIsAllowed(item, missingArtwork);
  item.qualityRetry.hidden = !showRetry;
  item.qualityWarning.hidden = !show;
  item.canvas?.closest('.proxy-card-item')?.classList.toggle('is-unavailable', !!unavailable || Boolean(checkedFailure));
  if (!showRetry && hadFocus) (item.editBtn ?? item.qtyInput)?.focus();
}

/**
 * The tile cannot be drawn: a source it needs has no usable file (results say which). It shows a
 * plain placeholder, never an earlier picture, and is not ready for the print preview or a PDF.
 */
function showTileUnavailable(item, results) {
  clearTileRedrawPaint(item);
  const canvas = item.canvas;
  canvas.width = CARD_WIDTH;
  canvas.height = CARD_HEIGHT;
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#2b2b2b';
  ctx.fillRect(0, 0, CARD_WIDTH, CARD_HEIGHT);
  item.painted = null;
  item.paintedMode = undefined;
  syncTileQuality(item, results, true, currentSelectedArtworkMissing(item));
  refreshPrintPreview();
}

/** The print preview requires all of the tile's selected sources. */
function tileBlocked(item) {
  return !!(item.quality?.unavailable || item.quality?.missingArtwork || checkedArtFailure(item) ||
    (usesEffectSyntax(item.model) && item.canvas?.style.visibility === 'hidden'));
}

/**
 * Retry on a tile: shared release-file failures refresh their subscribers and the editor.
 * Only the clicked tile can also retry its missing selected picture through the catalog admission.
 */
function retryTileSources(item) {
  if (!state.deck.includes(item)) return;
  const pendingArtwork = convertedArtworkActions.get(item);
  if (pendingArtwork?.directRetry && pendingArtwork.isCurrent()) return;
  const retryArtwork = selectedArtworkRetryIsAllowed(item, currentSelectedArtworkMissing(item));
  if (retryArtwork && pendingArtwork?.isCurrent()) return;
  const ids = [...new Set((item.quality?.sources ?? []).filter((s) => s.failures.length > 0).map((s) => s.assetId))];
  const failure = checkedArtFailure(item);
  if (failure || ids.length) invalidateMarkedLiveFrontCohort();
  if (failure) {
    const error = failure.byTile?.get(item.tileId) ?? failure.error;
    const failedId = error?.details?.id;
    if (failedId && (failure.generations?.some(([id]) => id === failedId) || isKnownSource(failedId)) &&
        !ids.includes(failedId)) ids.push(failedId);
    if (ids.length) retryAssetSources(ids);
    if (failure === liveFrontFailure) liveFrontFailure = null;
    if (failure === imagePublicationFailure) imagePublicationFailure = null;
    imagePublicationEpoch++;
    if (retryArtwork) {
      refreshQualitySubscribers(ids, item);
    } else {
      const retrySources = new Set(ids);
      const redraw = failure.byTile
        ? renderDeckItems(state.deck.filter((tile) => tile === item || usesRetrySource(tile, retrySources) ||
          (failedId && failure.byTile.get(tile.tileId)?.details.id === failedId)))
        : rerenderAllCards();
      redraw.catch((error) => console.warn('[Images] Artwork retry failed:', error));
    }
    refreshCardEditAssets();
    scheduleImagePublication();
    return;
  }
  if (!retryArtwork && ids.length === 0) return;
  if (ids.length) retryAssetSources(ids);
  refreshQualitySubscribers(ids, retryArtwork ? item : null);
  if (ids.length) refreshCardEditAssets();
}

function usesRetrySource(item, ids) {
  if (!ids.size) return false;
  if ((item.quality?.sources ?? []).some(({ assetId }) => ids.has(assetId))) return true;
  const group = committedArtGroups.get(item.editKey)?.group;
  const values = group?.[group.mode];
  return item.model && compositionSources(item.model, state.watermark, values?.frameOpacity, values?.frameRegionOpacity, values?.backgroundFrame)
    .some((id) => ids.has(id));
}

/** Redraws the clicked artwork owner and the tiles using any invalidated release sources. */
function refreshQualitySubscribers(assetIds, artworkOwner) {
  const ids = new Set(assetIds);
  const qualityOnly = ids.size > 0;
  const users = qualityOnly ? state.deck.filter((item) =>
    item === artworkOwner || usesRetrySource(item, ids)) : [artworkOwner];
  const redraw = artworkOwner
    ? renderSelectedCatalogArtwork([artworkOwner], users, getReferenceState(), {
        directRetry: true, qualityOnly,
      })
    : renderDeckItems(users, undefined, { qualityOnly });
  redraw.catch((error) => console.warn('[Images] Tile retry failed:', error));
  if (qualityOnly) refreshPrintPreview();
}

let retryingAllArtwork = false;

function retryableArtworkTiles() {
  return state.deck.filter((item) => item.cardEl?.parentElement === dom.previewGrid &&
    selectedArtworkRetryIsAllowed(item, currentSelectedArtworkMissing(item)));
}

function syncArtworkRetryAll() {
  const button = dom.retryAllArtwork;
  if (!button) return;
  button.hidden = !retryingAllArtwork && retryableArtworkTiles().length < 2;
  button.disabled = retryingAllArtwork || isBusy();
  button.setAttribute('aria-busy', String(retryingAllArtwork));
}

async function retryAllArtwork() {
  if (retryingAllArtwork || isBusy()) return;
  const items = retryableArtworkTiles().filter((item) => !convertedArtworkActions.get(item)?.isCurrent());
  if (items.length === 0) return;
  retryingAllArtwork = true;
  syncArtworkRetryAll();
  try {
    // Mint all attempts together. Shared history or asset completion cannot redraw one
    // candidate before the other candidates own their own Retry.
    await renderSelectedCatalogArtwork(items, items, getReferenceState(), { directRetry: true });
  } catch (error) {
    console.warn('[Images] Artwork retry failed:', error);
  } finally {
    retryingAllArtwork = false;
    syncArtworkRetryAll();
  }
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
      if (state.deck.some((item) => kindOf(item.cardJson) === 'catalogToken')) compositionEpoch++;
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

function pdfArtCaptureNeeds(tiles) {
  const convertedTiles = tiles.filter(expectsConvertedSaveBase);
  const coveredUploads = tiles.some(({ tileId }) =>
    compositionRows.get(tilesById.get(tileId))?.imageSource?.base?.kind === 'uploaded');
  const retainedArt = tiles.some(({ editGroupId }) => committedArtGroups.has(editGroupId));
  return { convertedTiles, retainedArt, captureRequired: convertedTiles.length > 0 || coveredUploads };
}

/**
 * Everything Export PDF prints and the settings it saves, as they are when it is clicked: the
 * settings, the sidebar's card settings, the print options, the back, and each tile with its
 * quantity, card, edits (with their key and revision, see CardEdits) and checked paint originals.
 * Changes made while the PDF is being made are not in it. The card images
 * (assetMode, Lo-Fi or Hi-Fi) are kept apart from the
 * sidebar's card settings (view): switching them changes no card's text or its fit (see
 * isTileUnchanged), only the images the PDF prints.
 */
function takeExportSnapshot(clickDeck = null) {
  if (photoChangeIsPending()) throw new ProjectError('pending', { operation: t(state.lang, 'cardArtworkLabel') });
  const doc = deckDoc;
  const revision = projectLiveRevision();
  const tiles = checkedLiveProjectTiles(doc);
  const missing = tiles.find(({ tileId }) => currentPdfMissingPicture(tilesById.get(tileId)));
  if (missing) {
    throw new ProjectError('binding-unavailable', { slot: 'images', reason: 'missing-picture',
      tileId: missing.tileId, editGroupId: missing.editGroupId });
  }
  const { convertedTiles, retainedArt, captureRequired } = pdfArtCaptureNeeds(tiles);
  const requiresCohort = retainedArt && convertedTiles.length > 0;
  if (requiresCohort) {
    const block = convertedPdfFrontBlock(doc, tiles);
    if (block) throw new ProjectError(block.error ? 'binding-unavailable' : 'pending',
      { slot: 'images', reason: 'pdf-front-qualification' });
  } else if (retainedArt && missingCheckedReceipt(tiles, doc, projectSourceRevision())) {
    throw new ProjectError('binding-unavailable', { slot: 'images', reason: 'front-material' });
  }
  const cohort = requiresCohort ? markedLiveFrontCohort : null;
  const deck = clickDeck ?? snapshotOf(doc);
  const owners = tiles.map((tile) => {
    const item = tilesById.get(tile.tileId);
    const input = immutablePdfValue(tileInput(item));
    const offline = currentOfflineSource(item.restoredSource, item.cardJson, item.artIndex);
    return { item, docTile: immutablePdfValue(tile), sourceCard: item.cardJson, input, offline,
      key: tile.editGroupId, revision: state.textOverrides.revision(tile.editGroupId) };
  });
  const byTile = new Map(owners.map((owner) => [owner.docTile.tileId, owner]));
  const back = Object.freeze({ ...state.back });
  const backOriginal = captureBackOriginal(back);
  let artCapture = null;
  let artFailure = null;
  try {
    // This actual C07 contributor captures from the committed source frame,
    // not from the later PDF draw or an address that might no longer be owned.
    artCapture = captureProjectImagesWithRows(doc, revision, { forPdf: true });
    const sources = new Map(imagePublication.frame.tiles.map(({ tileId, base }) => [tileId, base]));
    const marks = artCapture.convertedCatalogSources?.rows ?? [];
    if (!sameSourceValue(marks.map(({ tileId }) => tileId), convertedTiles.map(({ tileId }) => tileId))) {
      throw new ProjectError('binding-unavailable', { slot: 'images', reason: 'converted-base-coverage' });
    }
    for (const owner of owners) {
      const base = sources.get(owner.docTile.tileId);
      if (!base) throw new ProjectError('binding-unavailable', { slot: 'images', reason: 'source-publication',
        tileId: owner.docTile.tileId, editGroupId: owner.key });
      owner.artSource = immutablePdfValue({ kind: base.kind, artworkId: base.artworkId,
        selectedId: base.selectedId ?? null, address: base.address ?? null, dataUrl: base.dataUrl ?? null,
        ...(isConvertedImageSource(base) ? { provenance: base.pictureOrigin,
          attachmentId: base.converted.attachment.id } : {}) });
    }
  } catch (error) {
    if (captureRequired) throw error;
    artCapture = null;
    artFailure = error;
  }
  if (doc !== deckDoc || revision !== projectLiveRevision() ||
      (cohort && (cohort !== markedLiveFrontCohort || invalidMarkedLiveFrontCohorts.has(cohort)))) {
    throw new ProjectError('changed');
  }
  return {
    settings: immutablePdfValue(readSettings()),
    assetMode: state.assetMode,
    view: immutablePdfValue(cardView()),
    pdf: immutablePdfValue(state.pdf),
    back,
    backOriginal,
    artCapture,
    artFailure,
    // The committed deck it prints (C01): its instance, revision and copies in order
    deck,
    // The copies in order, as runs of one tile each (see runsOf), with that tile's card as it is now
    owners,
    tiles: runsOf(deck).map((run) => ({ owner: byTile.get(run.tileId),
      qty: run.copyIds.length, copyIds: Object.freeze([...run.copyIds]), section: run.section })),
  };
}

// A bundled-back selection keeps its bounded wait after the fronts have settled.
function canWaitForPdfBackPublication(back) {
  return Boolean(backSource(back.mode) && (imagePublicationQueued || imagePreparation) &&
    !imageFailureIsCurrent(imagePublicationFailure) && !imageCleanup.size && !backPicking &&
    !state.deck.some((item) => item.drawn || item.qualityRefreshing));
}

function pendingPdfImagePublication(snapshot) {
  if (!isPdfImagePublicationFailure(snapshot.artFailure) || !canWaitForPdfBackPublication(snapshot.back)) return null;
  const doc = deckDoc;
  const sourceRevision = projectSourceRevision();
  const layout = projectLayoutTick;
  return () => doc === deckDoc && sourceRevision === projectSourceRevision() &&
    layout === projectLayoutTick && sameBindings(snapshot.back, state.back) &&
    sameSourceValue(snapshot.settings, readSettings());
}


const PDF_IMAGE_PUBLICATION_WAIT_MS = 10000;

// Bound the Export caller only. Other consumers can still use the publication
// when it finishes. A settled waiter must never begin another publication.
async function waitForPdfImagePublication(isCurrent, signal) {
  const deadline = performance.now() + PDF_IMAGE_PUBLICATION_WAIT_MS;
  const withinDeadline = () => performance.now() < deadline;
  let waiting = true;
  let timer;
  let failure;
  let stop;
  const stopped = new Promise((resolve) => {
    stop = () => {
      waiting = false;
      resolve();
    };
    checkPdfImagePublication = () => {
      try {
        if (!isCurrent()) stop();
      } catch (error) {
        failure = error;
        stop();
      }
    };
    timer = setTimeout(stop, PDF_IMAGE_PUBLICATION_WAIT_MS);
  });
  signal.addEventListener('abort', stop, { once: true });
  try {
    signal.throwIfAborted();
    await awaitImagePublication(() => waiting && withinDeadline() && isCurrent(),
      (work) => Promise.race([work, stopped]));
    signal.throwIfAborted();
    if (failure) throw failure;
    return waiting && withinDeadline();
  } finally {
    waiting = false;
    checkPdfImagePublication = null;
    clearTimeout(timer);
    signal.removeEventListener('abort', stop);
  }
}

function isPdfImagePublicationFailure(error) {
  return error instanceof ProjectError && error.code === 'binding-unavailable' &&
    error.details.slot === 'images' && error.details.reason === 'source-publication';
}

function currentPdfMissingPicture(item) {
  if (item.drawn) return false;
  // B11a replaces the pinned-picture reader with the settled selection reader.
  return Boolean(typeof currentSelectedArtworkMissing === 'function'
    ? currentSelectedArtworkMissing(item)
    : currentPinnedArtworkMissing(item));
}

function pdfMissingPictureName(error, snapshot) {
  const details = error instanceof ProjectError ? error.details : null;
  if (details?.slot !== 'images' ||
      !['missing-picture', 'selected-original', 'pdf-picture-unavailable'].includes(details.reason)) return null;
  const item = tilesById.get(details.tileId);
  if (!item || item.editKey !== details.editGroupId ||
      (details.reason !== 'pdf-picture-unavailable' && !currentPdfMissingPicture(item))) return null;
  if (!snapshot) return item.model?.name ?? item.cardJson.name;
  const owner = snapshot.owners.find((candidate) => candidate.item === item);
  if (!owner || owner.sourceCard !== item.cardJson || owner.docTile.artworkId !== item.artworkId) return null;
  return owner.input.cardJson.name;
}

function pdfFrontFailureText(error, tiles) {
  const lang = state.lang;
  const missing = tiles.map(({ tileId }) => tilesById.get(tileId)).find((item) => item && currentPdfMissingPicture(item));
  if (missing) return t(lang, 'pdfJobMissingPicture', { name: missing.model?.name ?? missing.cardJson.name });
  const scoped = ordinaryFailuresByTile(error, tiles);
  if (!scoped) {
    const artKey = error instanceof ArtSourceError ? artFailureKey(error) : null;
    return artKey ? t(lang, artKey, error.details) : t(lang, 'pdfJobContentFailed');
  }
  return [...scoped].map(([tileId, failure]) => {
    const item = tilesById.get(tileId);
    const name = item?.model?.name ?? item?.cardJson.name ?? tileId;
    const { reason, role, id } = failure.details;
    const part = role ?? (typeof id === 'string' ? id.split(':', 1)[0] : null);
    const detail = reason === 'protected-frame-unavailable' ? t(lang, 'artProtectedFrameUnavailable')
      : Object.hasOwn(QUALITY_PART_KEYS, part) ? t(lang, 'qualityTileUnavailable', { parts: t(lang, QUALITY_PART_KEYS[part]) })
        : t(lang, 'artRequiredRenderSourceUnavailable');
    return `${name} · ${detail}`;
  }).join(' ');
}

function pdfFrontBlock(tiles) {
  const { convertedTiles, retainedArt, captureRequired } = pdfArtCaptureNeeds(tiles);
  if (retainedArt && convertedTiles.length) return convertedPdfFrontBlock(deckDoc, tiles);
  if (backPicking || photoChangeIsPending()) return { error: null };
  if (imageCleanup.size) return { error: new ProjectError('binding-unavailable', { slot: 'images', reason: 'cleanup' }) };

  const published = imagePublication && imageFrameIsCurrent(imagePublication.frame);
  if (published && (!retainedArt || !missingCheckedReceipt(tiles, deckDoc, projectSourceRevision()))) return null;
  if (imageFailureIsCurrent(imagePublicationFailure)) return { error: imagePublicationFailure.error };
  if (liveFrontFailureIsCurrent(liveFrontFailure)) return { error: liveFrontFailure.error };
  if (pendingRerender || imagePublicationQueued || imagePreparation || liveFrontPreparation ||
      state.deck.some((item) => item.drawn || item.qualityRefreshing)) {
    const waitForBack = !published && !retainedArt && !captureRequired && canWaitForPdfBackPublication(state.back);
    return { error: null, waitForBack };
  }
  return { error: new ProjectError('binding-unavailable', { slot: 'images', reason: 'source-publication' }) };
}

/**
 * Whether a snapshot's tile (see takeExportSnapshot) still shows the card it was taken from: the
 * tile is still in the list, with the same card, errata choice and sidebar card settings, and its
 * edits have not been saved, reset or cleared since (even back to the same edits).
 */
function isTileUnchanged(snapshot, tile) {
  const { item, input, key, revision } = tile;
  return (
    deckDoc.instance === snapshot.deck.instance && state.deck.includes(item) &&
    JSON.stringify(cardView()) === JSON.stringify(snapshot.view) &&
    item.cardJson === tile.sourceCard &&
    item.errataChoice === input.errataChoice &&
    editKeyOf(item) === key &&
    state.textOverrides.revision(key) === revision
  );
}

async function pdfModelBases(snapshot) {
  return new Map(await Promise.all(snapshot.owners.map(async (owner) =>
    [owner.docTile.tileId, owner.offline?.base ?? await generateCurrentModel(owner.input, snapshot.view)])));
}

/** Build exact output models before either painter measures or draws them. */
async function buildPdfModels(snapshot, bases, extra = new Map()) {
  return Promise.all(
    snapshot.owners.map(async (tile) => {
      const { key } = tile;
      const input = extra.has(key) ? { ...tile.input, edits: { ...tile.input.edits, ...extra.get(key) } } : tile.input;
      const currentBase = bases.get(tile.docTile.tileId);
      const { model: effective } = await buildModel(input, snapshot.view, currentBase);
      // Make the existing implicit ordinary rendering defaults explicit on
      // this actual measured model. Absent selected-title fields stay absent.
      const defaults = defaultTypography(key);
      const model = immutablePdfValue({ ...effective,
        pendulumSize: checkedPendulumSize(effective, input.edits, defaults.pendulumSize),
        descSyntax: effective.descSyntax ?? defaults.descSyntax,
        pendDescSyntax: effective.pendDescSyntax ?? defaults.pendDescSyntax,
        descShrink: effective.descShrink ?? defaults.descShrink,
        pendDescShrink: effective.pendDescShrink ?? defaults.pendDescShrink,
        edition: effective.edition ?? '', editionIsCustom: effective.editionIsCustom ?? false,
        watermarkText: effective.watermarkText ?? snapshot.view.watermark.text,
      });
      return { key, tile, input, currentBase, model };
    })
  );
}

async function measureBrowserPdfModels(cards, view, signal) {
  const measured = [];
  for (let offset = 0; offset < cards.length; offset += 6) {
    // With warm fonts these batches can otherwise keep Cancel waiting for the entire deck.
    if (offset && offset % 24 === 0) await new Promise((resolve) => setTimeout(resolve, 0));
    signal.throwIfAborted();
    const batch = await Promise.all(cards.slice(offset, offset + 6).map(async (card) => {
      const boxes = await measureAppCardText(card.model, card.input.edits, view, true).catch((error) => {
        throw new TextFitCheckError('Unable to measure the card text', { cause: error });
      });
      return { ...card, boxes };
    }));
    measured.push(...batch);
  }
  const found = new Map();
  for (const { key, tile, model, boxes } of measured) {
    for (const box of boxes) {
      if (box.lost === 0 && box.omitted === 0) continue;
      const id = JSON.stringify([key, box.key, box.approval]);
      if (!found.has(id)) {
        const { lost, lines, shrink } = box;
        found.set(id, { key, tileId: tile.docTile.tileId, box: box.key, name: model.name, lost, lines, shrink });
      }
    }
  }
  return { cards: measured, pending: [...found.values()] };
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

/** Native uses the actual painted lines returned with a terminal refusal.
 * The browser measures the same checked output models locally. */
function askTextFit(pending, again, viaServer) {
  const lang = state.lang;
  const canShrink = !again && pending.some(({ shrink }) => !shrink);
  const titleKey = again ? 'fitExportAgainTitle' : 'fitExportTitle';
  const hintKey = viaServer ? (canShrink ? 'fitNativeExportBody' : 'fitNativeExportAgainBody') :
    (canShrink ? 'fitBrowserExportBody' : 'fitBrowserExportAgainBody');
  dom.textFitTitle.dataset.i18n = titleKey;
  dom.textFitTitle.textContent = t(lang, titleKey);
  dom.textFitHint.dataset.i18n = hintKey;
  dom.textFitHint.textContent = t(lang, hintKey);
  // Disabled as well as hidden, so no form submission can select an unavailable action.
  dom.textFitAcceptBtn.hidden = true;
  dom.textFitAcceptBtn.disabled = true;
  dom.textFitShrinkBtn.hidden = !canShrink;
  dom.textFitShrinkBtn.disabled = !canShrink;
  dom.textFitList.replaceChildren(
    ...pending.map(({ tileId, box, name, lost, lines }) => {
      const row = document.createElement('li');
      const text = document.createElement('span');
      const label = t(lang, box === 'pendDesc' ? 'editPendDescLabel' : 'editDescLabel');
      text.textContent = t(lang, 'fitExportRow', { name, box: label, count: lost, total: lines });
      const edit = document.createElement('button');
      edit.type = 'button';
      edit.className = 'btn-mini';
      edit.textContent = t(lang, 'fitEditBtn');
      edit.addEventListener('click', () => dom.textFitModal.close(`edit:${tileId}`));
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

function requirePdfFitRecheck(before, after, choices) {
  const byTile = new Map(after.map((card) => [card.tile.docTile.tileId, card]));
  for (const prior of before) {
    if (!choices.has(prior.key)) continue;
    const next = byTile.get(prior.tile.docTile.tileId);
    const expected = prior.boxes.map((box) => box.key);
    const observed = next?.boxes.map((box) => box.key) ?? [];
    if (!next || expected.length !== observed.length ||
        new Set(expected).size !== expected.length || new Set(observed).size !== observed.length ||
        !expected.every((key) => observed.includes(key))) {
      throw new TextFitCheckError('Unable to verify the changed card text fit');
    }
  }
}

function keepPdfFitChoices(snapshot, choices) {
  for (const [key, chosen] of choices) {
    const tiles = snapshot.owners.filter((tile) => tile.key === key);
    // Copies share their edits; keep the choice if a copy is still as it was at the click.
    if (!tiles.some((tile) => isTileUnchanged(snapshot, tile))) continue;
    const kept = state.textOverrides.get(key);
    keepCardEdits(key, keepFitApprovals(key, kept, { ...kept, ...chosen }));
    rerenderItemsWithId(key);
  }
}

function pdfShrinkChoices(pending) {
  const choices = new Map();
  for (const { key, box, shrink } of pending) {
    if (!shrink) choices.set(key, { ...choices.get(key), [`${box}Shrink`]: true });
  }
  return choices;
}

function pdfFitEditTarget(snapshot, pending, answer) {
  if (!answer.startsWith('edit:')) return null;
  const tileId = answer.slice(5);
  if (!pending.some((row) => row.tileId === tileId)) return null;
  const tile = snapshot.owners.find((owner) => owner.docTile.tileId === tileId);
  return tile && isTileUnchanged(snapshot, tile) ? tile.item : null;
}

async function settleBrowserPdfFit(snapshot, bases, signal) {
  const measure = (choices) => waitForPreparation(signal, async () =>
    measureBrowserPdfModels(await buildPdfModels(snapshot, bases, choices), snapshot.view, signal));
  let { cards, pending } = await measure();
  if (!pending.length) return { cards, deferredChoices: null };
  signal.throwIfAborted();
  const answer = await askTextFit(pending, false, false);
  if (answer !== 'shrink') return { editAfterPdf: pdfFitEditTarget(snapshot, pending, answer) };
  const choices = pdfShrinkChoices(pending);
  if (!choices.size) return {};
  const before = cards;
  ({ cards, pending } = await measure(choices));
  requirePdfFitRecheck(before, cards, choices);
  if (pending.length) {
    signal.throwIfAborted();
    return { editAfterPdf: pdfFitEditTarget(snapshot, pending, await askTextFit(pending, true, false)) };
  }
  return { cards, deferredChoices: choices };
}

/** Exact accepted model and source facts. The native painter owns its
 * measurement and reports overflow before page assembly. */
function pdfClickFrontInput(card, snapshot, viaServer) {
  const { tile, input, currentBase, model } = card;
  const owner = tile.docTile;
  let failure = viaServer || card.boxes ? null : 'fit-unavailable';
  if (!viaServer && card.boxes?.some((box) => box.lost !== 0 || box.omitted !== 0)) {
    failure ??= 'fit-approval-required';
  }
  let editionPlan = null;
  try {
    const typography = acceptedTypography({ editGroupId: owner.editGroupId, edits: input.edits }, model, snapshot.view);
    editionPlan = resolveEdition(typography.edition, {
      choice: normalizeEditionChoice(snapshot.view.cardText.editionChoice),
      custom: snapshot.view.cardText.editionCustom,
    });
  } catch {
    failure ??= 'edition';
  }
  const selection = catalogArtworkSelectionOf(currentBase);
  const offline = tile.offline ?? null;
  const printed = offline?.printedSource ?? acceptedPrintedSource({ card: input.cardJson, lang: snapshot.view.lang,
    restoredSource: input.restoredSource }, currentBase);
  if (printed.setNumber === undefined || printed.sourceId === undefined || printed.sourcePrintedOriginal === undefined) {
    failure ??= 'printed-source';
  }
  const source = tile.artSource;
  if (source) {
    if (source.artworkId !== owner.artworkId || model.artworkUrl !== (input.customArtUrl || currentBase.artworkUrl) ||
        model.artworkFallbackUrl !== (input.customArtUrl ? '' : currentBase.artworkFallbackUrl) ||
        (source.kind === 'catalog' && (offline ? currentBase !== offline.base ||
          source.selectedId !== offline.artworkId || source.address !== offline.address || source.dataUrl !== currentBase.artworkUrl :
          !selection || selection.selectedId !== source.selectedId ||
          selection.address !== source.address || selection.artIndex !== currentBase.artIndex ||
          selection.artworkUrl !== currentBase.artworkUrl ||
          selection.cardId !== String(isMadeHere(input.cardJson) ? input.cardJson.sourceId : input.cardJson.id))) ||
        (source.kind === 'generated' && (owner.artworkId !== null || currentBase.artworkUrl !== source.dataUrl)) ||
        (offline && Boolean(offline.convertedRow) !== (source.provenance === CONVERTED_CATALOG_PROVENANCE)) ||
        (offline?.convertedRow && source.attachmentId !== offline.convertedRow.id)) {
      failure ??= 'selected-original';
    }
  }
  return immutablePdfValue({
    tileId: owner.tileId, editGroupId: owner.editGroupId, copyIds: owner.copyIds, model, editionPlan, failure,
    source: {
      origin: owner.kind, canonicalId: owner.canonicalId, artworkId: owner.artworkId, artLinkId: owner.artLinkId,
      language: snapshot.view.lang, editRevision: tile.revision, errataChoice: input.errataChoice,
      historyRow: input.historyRow, edits: input.edits, selectedArtwork: selection ?? null, acceptedArtwork: source ?? null,
      artIndex: currentBase.artIndex, photoSelected: Boolean(input.customArtUrl), printed,
    },
    fit: viaServer ? null : { engine: 'browser', measured: true,
      boxes: card.boxes.map(({ key, signature, approval, lines, lost, omitted, accepted }) =>
        ({ key, signature, approval, lines, lost, omitted, accepted })) },
  });
}

function isCheckedFitRefusal(error) {
  // The checked renderer and adapter retain the primary error as the first
  // member if their cleanup also fails. Preserve that classification.
  if (error instanceof AggregateError) return isCheckedFitRefusal(error.errors[0]);
  return error instanceof OrdinaryTextUnavailable &&
    ['fit-approval-required', 'ink-outside-box'].includes(error.detail.reason);
}

/** P07 supplies exact private bytes. Form the binary members once for the
 * frozen click, with one member for a picture reused by several owners. */
function freezeNativePdfOriginals(snapshot, projection) {
  const capture = snapshot.artCapture;
  if (!capture) throw snapshot.artFailure ?? new ProjectError('binding-unavailable', { slot: 'images' });
  const originals = new Map();
  for (const row of capture.rows) {
    const bytes = capture.originals.get(row.id);
    if (originals.has(row.id) || !(bytes instanceof Uint8Array) || bytes.byteLength !== row.byteLength) {
      throw new ProjectError('binding-unavailable', { slot: 'images', reason: 'original-custody' });
    }
    originals.set(row.id, Object.freeze({ ...row, blob: new Blob([bytes], { type: row.mime }) }));
  }
  if (snapshot.back.mode === 'custom') {
    const back = snapshot.backOriginal;
    if (!back) throw new ProjectError('binding-unavailable', { slot: 'images', role: 'back' });
    const { id, bytes } = back;
    const { mime, widthPx, heightPx } = probeImage(bytes);
    if (widthPx !== back.widthPx || heightPx !== back.heightPx) throw new ProjectError('changed');
    const previous = originals.get(id);
    if (previous && !sameImageDescriptor(previous, { id, mime, widthPx, heightPx, byteLength: bytes.byteLength })) {
      throw new ProjectError('binding-unavailable', { slot: 'images', role: 'back' });
    }
    if (!previous) {
      originals.set(id, Object.freeze({ id, mime, widthPx, heightPx, byteLength: bytes.byteLength,
        blob: new Blob([bytes], { type: mime }) }));
    }
  }
  if (!sameSourceValue([...originals.keys()], projection.art.originalIds)) {
    throw new ProjectError('binding-unavailable', { slot: 'images', reason: 'original-custody' });
  }
  return Object.freeze([...originals.values()]);
}

function nativePdfFitRows(rows, projection, cardsByTile) {
  if (!Array.isArray(rows) || !rows.length) throw new TypeError('Missing native PDF fit rows');
  const fronts = new Map(projection.fronts.map((front, index) => [front.tileId, { front, index }]));
  const pending = [];
  let last = -1;
  for (const row of rows) {
    const entry = fronts.get(row.tileId);
    const card = cardsByTile.get(row.tileId);
    if (!entry || !card || entry.index <= last || !sameSourceValue(entry.front.copyIds, row.copyIds) ||
        !Array.isArray(row.fits) || !row.fits.length) throw new TypeError('Native PDF fit owner differs');
    last = entry.index;
    const roles = entry.front.ordinary.roles.filter(({ geometry }) => geometry.kind === 'effect');
    const pendingBefore = pending.length;
    let lastRole = -1;
    for (const { role, fit } of row.fits) {
      const roleIndex = roles.findIndex(({ input }) => input.role === role);
      if (roleIndex <= lastRole || fit?.key !== role || !Number.isSafeInteger(fit.lines) ||
          !Number.isSafeInteger(fit.lost) || !Number.isSafeInteger(fit.omitted) ||
          fit.lost < 0 || fit.lost > fit.lines || fit.omitted < 0 || (fit.lost === 0) !== (fit.omitted === 0)) {
        throw new TypeError('Native PDF effect fit differs');
      }
      lastRole = roleIndex;
      if (fit.lost) pending.push({ key: card.key, tileId: row.tileId, name: card.model.name, box: role,
        lost: fit.lost, lines: fit.lines, shrink: roles[roleIndex].geometry.shrink });
    }
    if (pending.length === pendingBefore) throw new TypeError('Native PDF fit row has no affected effect box');
  }
  return pending;
}

function nativeMissingPicture(detail, projection) {
  const front = projection.fronts.find(({ tileId }) => tileId === detail?.tileId);
  const art = projection.art.plan.tiles.find(({ tileId }) => tileId === detail?.tileId);
  if (!front || !art || !sameSourceValue(front.copyIds, detail.copyIds) ||
      !pdfFrontArtLayers(art).some(({ attachmentId }) => attachmentId === detail.attachmentId)) {
    throw new TypeError('Native missing artwork owner differs');
  }
  return { code: 'missing-picture', copyIds: front.copyIds };
}

/**
 * Re-reads every Token's Attribute/Level/ATK/DEF from YGOPRODeck, then redraws the deck.
 */
async function handleRefetchTokenStats() {
  if (state.deck.some((item) => item.origin === 'catalogToken' && item.restoredSource?.offlineCatalog)) {
    setStatus(t(state.lang, 'offlineCatalogUnavailable'), 'warn');
    return;
  }
  dom.refetchTokenStatsBtn.disabled = true;
  const owner = takeStatus();
  writeStatus(owner, t(state.lang, 'refetchTokenStatsBtn') + '…', 'info');
  try {
    const { tokens, updated } = await refetchTokenStats();
    if (state.deck.some((item) => kindOf(item.cardJson) === 'catalogToken')) compositionEpoch++;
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
function commitChange(change, added = new Map(), owner = null, artworkHandoff = null) {
  let result;
  try {
    result = change(deckDoc);
  } catch (err) {
    if (!(err instanceof DeckStateError)) throw err;
    reportDeckError(err, owner);
    return null;
  }
  if (result.doc !== deckDoc) applyDoc(result.doc, added, { artworkHandoff });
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
function addMadeHereTo(doc, item, source) {
  const section = source ? source.section : sectionForMadeHere(item, currentDestination());
  return appendTiles(doc, [{
    section,
    kind: kindOf(item.cardJson),
    canonicalId: null,
    artworkId: null,
    rawPasscode: null,
    qty: 1,
    defaultKey: null,
    editGroupId: item.editKey ?? deckIds.group(),
  }], deckIds, { after: source?.tileId ?? null });
}

async function appendMadeHere(item, after = null) {
  const source = after && state.deck.includes(after) ? after : null;
  const added = new Map();
  const done = commitChange((doc) => {
    const result = addMadeHereTo(doc, item, source);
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
async function openCardCreator() {
  const request = beginEditorRequest();
  if (request === null) return;
  const uid = uidCounter++;
  const item = newItem({ uid, cardJson: createCustomCardJson('normal', uid), editKey: deckIds.group(),
    tileId: deckIds.tile(), copyIds: [deckIds.copy()] });
  return openProspectiveCreator(item, request, { context: 'new' });
}

async function openProspectiveCreator(item, request, options, duplicate = null) {
  const creator = { item, request, doc: deckDoc, view: cardView(), languageRevision: langRevision,
    cardId: item.cardJson.id, tileId: item.tileId, copyId: item.copyIds[0], editGroupId: item.editKey,
    initialCard: item.cardJson, artIndex: item.artIndex, duplicate,
    controller: new AbortController(), generation: 0, proposal: null,
    original: null, submitting: false, reservation: Symbol('creator'), artAttempt: null,
    artPreparing: false, artRequired: false, artSelected: false, artOwner: null,
    artDescriptor: null, artCleanup: null, acceptedArtDraft: null };
  pendingCreator = creator;
  const transaction = Object.freeze({
    // A new card retains its existing creator UI (including the type picker).
    pending: false, overrides: new Map(),
    isCurrent: () => creatorIsCurrent(creator),
    prepare: (cardJson) => {
      if (creator.artRequired || creator.artPreparing || creator.submitting) throw new ProjectError('changed');
      return prepareCreatorProposal(creator, cardJson);
    },
    prepareArt: (cardJson, options) => prepareCreatorArtwork(creator, cardJson, options),
    ...(duplicate?.base && item.cardJson.sourceId != null && item.cardJson.card_images?.length > 1 ? {
      loadArtChoice: (index, isCurrent) => loadDuplicateArtChoice(creator, index, isCurrent),
    } : {}),
    acceptArtDraft: (draft, isCurrent) => acceptCreatorArtDraft(creator, draft, isCurrent),
    commit: (edits) => finishCreator(creator, edits),
    discard: () => { if (!creator.submitting) cancelCreator(creator); },
  });
  creator.transaction = transaction;
  try {
    // The ordinary creator may still be opened at capacity; only Add is refused.
    try { await transaction.prepare(item.cardJson); }
    catch (error) {
      if (!(error instanceof DeckStateError && error.code === 'capacity')) throw error;
    }
    if (transaction.isCurrent()) {
      // onCreate selects the existing creator form; its transaction owns Add.
      await openCardEditDialog(item, {
        ...options, onCreate: appendMadeHere, transaction, localTypeDefaults: Boolean(duplicate?.printed),
      });
    }
  } catch (error) {
    if (transaction.isCurrent()) {
      console.warn('[Creator] New card preparation failed:', error);
      setStatus(t(state.lang, 'errorGeneric', { msg: error.message }), 'error');
    }
    transaction.discard();
  }
  if (pendingCreator === creator && !creator.submitting &&
      (!transaction.isCurrent() || !dom.cardEditModal?.open)) transaction.discard();
}

// Photos let go of while the edit dialog was open (see releasePhoto)
const photosToRelease = new Set();
const photoChanges = new Map();

function photoChangeIsPending() {
  return [...photoChanges.values()].some(({ doc, controller }) => doc === deckDoc && !controller.signal.aborted);
}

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
    if (!inUse) {
      if (photoOriginals.delete(url)) {
        photoSourceEpoch++;
        scheduleImagePublication();
      }
      releaseObjectUrl(url);
    }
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
  const original = photoOriginals.get(item.customArtUrl)?.blob;
  if (original) return Promise.resolve(original);
  return fetch(item.customArtUrl).then((res) => res.blob());
}

function photoBaseIsAvailable(item) {
  const entry = compositionRows.get(item);
  const base = entry?.imageSource?.base;
  return Boolean(base && base.kind !== 'uploaded' && compositionBindingIsCurrent(item, entry.binding) &&
    imageBaseIsAvailable(item, base));
}

async function resetGroupPhoto(item) {
  if (!commitPendingQuantities() || tilesById.get(item.tileId) !== item || !item.customArtUrl ||
      committedArtGroups.has(item.editKey)) return;
  const doc = deckDoc;
  const key = item.editKey;
  const photo = item.customArtUrl;
  photoChanges.get(key)?.controller.abort();
  const members = state.deck.filter((member) => member.editKey === key);
  const missing = members.filter((member) => !photoBaseIsAvailable(member));
  const ready = getReferenceState();
  if (missing.length) {
    const unavailable = () => setStatus(t(state.lang, 'artRequiredRenderSourceUnavailable'), 'warn');
    const selections = missing.map((member) => {
      const entry = compositionRows.get(member);
      const base = entry?.imageSource?.base;
      const { cardJson: card, artworkId, artIndex } = member;
      const address = catalogArtAddress(card, artworkId);
      if (base?.kind !== 'uploaded' || base.selectedId !== artworkId || base.address !== address ||
          !compositionBindingIsCurrent(member, entry.binding) || !imageBaseIsAvailable(member, base) ||
          member.origin !== 'catalog' || kindOf(card) !== 'catalog' || member.restoredSource ||
          !artworkId || artIndexOfId(card, artworkId) !== artIndex || !address ||
          !CHECKED_CATALOG_ARTWORK_ADDRESS.test(address) ||
          !checkedCatalogArtworkOwner(member, ready, String(card.id), artworkId)) return null;
      return { member, entry, address };
    });
    if (selections.includes(null)) return unavailable();

    const controller = new AbortController();
    const attempt = { doc, controller };
    const request = editorRequest;
    photoChanges.set(key, attempt);
    const current = () => photoChanges.get(key) === attempt && !controller.signal.aborted && doc === deckDoc &&
      getReferenceState() === ready && state.photosByGroup.get(key) === photo && !committedArtGroups.has(key) &&
      editorRequest === request && !dom.cardEditModal.open && !pendingSplit &&
      selections.every(({ member, entry, address }) => compositionRows.get(member) === entry &&
        compositionBindingIsCurrent(member, entry.binding) && member.customArtUrl === photo &&
        catalogArtAddress(member.cardJson, member.artworkId) === address);
    try {
      // Preflight the same original the checked redraw will use. Keep the
      // upload in place until every selected base in the group is ready.
      const sources = await Promise.all(selections.map(({ address }) => loadOriginalArtwork(address)));
      if (!current()) return;
      if (!sources.every(({ original }) => original.isCurrent()) ||
          members.some((member) => !missing.includes(member) && !photoBaseIsAvailable(member))) return unavailable();
    } catch {
      if (current()) unavailable();
      return;
    } finally {
      if (photoChanges.get(key) === attempt) {
        photoChanges.delete(key);
        scheduleImagePublication();
      }
    }
  }

  const replaced = setGroupPhoto(key, null);
  discardReplacedCutoutSources(key);
  touchDeck();
  try {
    if (missing.length) await renderSelectedCatalogArtwork(missing, members, ready);
    else await rerenderItemsWithId(key);
  } finally {
    releasePhoto(replaced);
  }
}

async function uploadGroupPhoto(item, file) {
  if (!commitPendingQuantities() || tilesById.get(item.tileId) !== item ||
      committedArtGroups.has(item.editKey)) return;
  const doc = deckDoc;
  const key = item.editKey;
  const previous = item.customArtUrl;
  const controller = new AbortController();
  const attempt = { doc, controller };
  photoChanges.get(key)?.controller.abort();
  photoChanges.set(key, attempt);
  const current = () => photoChanges.get(key) === attempt && !controller.signal.aborted && doc === deckDoc &&
    tilesById.get(item.tileId) === item && item.editKey === key && item.customArtUrl === previous &&
    !committedArtGroups.has(key) && !dom.cardEditModal.open && !pendingSplit;
  let blob;
  try {
    blob = await captureUploadBlob(file, { signal: controller.signal });
    if (!current()) return;
  } catch (error) {
    const noticeKey = artFailureKey(error);
    if (noticeKey && current()) setStatus(t(state.lang, noticeKey, error?.details), 'warn');
    return;
  } finally {
    if (photoChanges.get(key) === attempt) {
      photoChanges.delete(key);
      scheduleImagePublication();
    }
  }

  const url = URL.createObjectURL(blob);
  photoOriginals.set(url, { url, blob, pending: false });
  photoSourceEpoch++;
  const replaced = setGroupPhoto(key, url);
  discardReplacedCutoutSources(key);
  touchDeck();
  try {
    await rerenderItemsWithId(key);
  } finally {
    releasePhoto(replaced);
  }
}

// The existing photo controls and creator use local object URLs for user
// originals and their copies. Read exactly that Blob once while it is owned by
// the accepted draw. The C07 source decoder still has to check its bytes.
function retainPhotoOriginal(url) {
  if (!url) return null;
  if (typeof url !== 'string' || !url.startsWith('blob:')) return undefined;
  const previous = photoOriginals.get(url);
  if (previous) return previous;
  const source = { url, pending: true, blob: null };
  photoOriginals.set(url, source);
  photoSourceEpoch++;
  const finish = (blob) => {
    if (photoOriginals.get(url) !== source) return;
    source.blob = blob instanceof Blob && blob.size > 0 ? blob : null;
    source.pending = false;
    photoSourceEpoch++;
    scheduleImagePublication();
  };
  try {
    fetch(url).then((response) => response.ok ? response.blob() : null).then(finish, () => finish(null));
  } catch {
    finish(null);
  }
  return source;
}

/**
 * Opens the card creator on a copy of a deck item's card, of the same type, starting from the
 * tile's model (its edits included) and showing the same artwork, from the card's own artworks or
 * a copy of its photo (`photo`, a Blob read with readPhoto). Its Save adds the custom card right
 * after the item in its section, or at the end of its own once the item has left the deck. It is
 * a new card with its own edits and no artwork link.
 */
function openCustomCopy(source, photo, restoredCatalog = null) {
  const committedArt = committedArtGroups.get(source.editKey);
  const { cardJson } = source;
  const model = { ...source.model };
  // The form cannot hold "no Level": a monster without one starts at 0, which draws the same
  const hasLevel = model.cardCategory === 'monster' && model.frameType !== 'link';
  if (hasLevel && typeof model.level !== 'number') model.level = 0;
  const uid = uidCounter++;
  // The creator's type comes from what the card is, never from a decorative frame (P05 creatorTypeOf)
  const copy = createCustomCardJson(creatorTypeOf(model), uid);
  // Installed gallery addresses identify saved artwork; they are not new
  // sources for a local duplicate. Use the checked copy of the retained image.
  if (!restoredCatalog && cardJson.card_images?.length > 0) copy.card_images = cardJson.card_images;
  // A copy of a real card, or of such a copy, prints that card's set code
  const sourceId = isMadeHere(cardJson) ? cardJson.sourceId : cardJson.id;
  if (sourceId) copy.sourceId = sourceId;
  const request = editorRequest;
  const options = { context: 'copy', edits: state.textOverrides.get(editKeyOf(source)) };
  const duplicate = captureDuplicateArtwork(source, Boolean(sourceId), restoredCatalog);
  if (duplicate) {
    const item = newItem({
      uid, cardJson: copy, artIndex: model.artIndex, model, editKey: deckIds.group(),
      tileId: deckIds.tile(), copyIds: [deckIds.copy()],
    });
    return openProspectiveCreator(item, request, options, duplicate);
  }
  if (restoredCatalog) {
    setStatus(t(state.lang, 'offlineCatalogUnavailable'), 'warn');
    return;
  }
  if (committedArt && !sameGroupImages(committedArt.group, defaultGroupImages())) {
    setStatus(t(state.lang, 'projectReason', { reason: 'binding-unavailable', slot: 'images' }), 'warn');
    return;
  }
  // Never share an object URL between two cards: the dialog owns its own URL of the same photo
  // A restored blank may carry a different actual generated original. Keep
  // that picture on a user-created derivative through the existing photo path.
  const restored = source.restoredSource;
  if (!photo && restored && checkedLocalBases.has(restored.base)) {
    const bytes = Uint8Array.from(atob(restored.dataUrl.split(',')[1]), (byte) => byte.charCodeAt(0));
    photo = new Blob([bytes], { type: 'image/png' });
  }
  const art = photo ? URL.createObjectURL(photo) : null;
  const item = newItem({ uid, cardJson: copy, artIndex: model.artIndex, model, editKey: deckIds.group() });
  invalidateMarkedLiveFrontCohort();
  return openCardEditDialog(item, {
    ...options, art, artUnavailable: true,
    commitCopy: (submission) => commitCustomCopy(item, source, request, submission),
  });
}

/** Retain the source picture and placement in the duplicate's own draft.
 * A sourced custom card uses a local foreground, not the catalog tile's base
 * receipt. The exact copied bytes are independently checked by the new owner.
 */
function captureDuplicateArtwork(source, sourced, restoredCatalog) {
  const publication = imagePublication;
  if (!publication || !imageFrameIsCurrent(publication.frame) || tilesById.get(source.tileId) !== source) return null;
  if (restoredCatalog && currentRestoredCatalogSource(source) !== restoredCatalog) return null;
  try {
    const { record, originals } = publication.publication.capture();
    const tile = record.byTile.find((row) => row.tileId === source.tileId);
    const row = record.byEdit.find((row) => row.editGroupId === source.editKey);
    if (!tile || !row || !imageFrameIsCurrent(publication.frame)) return null;
    const group = cloneGroupImages(row);
    if (sourced) {
      const attachmentId = group.foreground?.attachmentId ?? tile.base?.attachmentId;
      if (!attachmentId) return null;
      group.foreground = { origin: 'upload', attachmentId };
    }
    const selected = new Map();
    const base = tile.base ?? (sourced ? group.foreground : null);
    const baseDataUrl = !sourced && base ? compositionRows.get(source)?.imageSource?.base?.dataUrl : null;
    if (!sourced && base && !baseDataUrl?.startsWith('data:image/png;base64,')) return null;
    for (const ref of [base, group.foreground, group.background]) {
      if (!ref) continue;
      const bytes = originals.get(ref.attachmentId);
      if (!(bytes instanceof Uint8Array) || !bytes.byteLength) return null;
      selected.set(ref.attachmentId, bytes);
    }
    let printed = null;
    if (restoredCatalog) {
      printed = Object.freeze({
        sourceId: String(restoredCatalog.cardJson.id),
        sourcePrintedOriginal: restoredCatalog.ordinaryOriginal,
        setNumber: restoredCatalog.printedSource.setNumber,
      });
    } else if (sourced && !source.cardJson.card_images) {
      printed = compositionRows.get(source)?.printedSource;
    }
    if (sourced && !source.cardJson.card_images && (!printed?.sourceId || !printed.sourcePrintedOriginal ||
        !Number.isSafeInteger(printed.setNumber) || printed.setNumber <= 0)) return null;
    const studio = cutoutStore.getOriginalForTile(source.tileId, row.foreground ? undefined : base?.attachmentId);
    const cutoutOriginal = studio ? { baseId: base?.attachmentId ?? null, original: studio } : null;
    return { source, group, originals: selected, base, baseDataUrl, printed, restoredCatalog, cutoutOriginal };
  } catch (error) {
    console.warn('[Creator] Duplicate artwork capture unavailable:', error);
    return null;
  }
}

/** Publish the editor's detached copy only after its new group and resources
 * have been accepted. The dialog keeps custody of the photo until then. */
async function commitCustomCopy(item, after, request, submission) {
  const { item: submitted, cardJson, artIndex, customArtUrl, edits, isCurrent } = submission;
  const doc = deckDoc;
  const root = tilesById;
  const editStore = state.textOverrides;
  const initialCard = item.cardJson;
  const key = item.editKey;
  const view = cardView();
  const assetMode = state.assetMode;
  const anchor = root.get(after.tileId) === after ? after : null;
  const destination = currentDestination();
  const current = () => submitted === item && request === editorRequest && doc === deckDoc &&
    root === tilesById && editStore === state.textOverrides && item.cardJson === initialCard &&
    item.editKey === key && item.tileId === null && !Object.hasOwn(doc.editGroups, key) &&
    !editStore.has(key) && !state.photosByGroup.has(key) && !state.customTypesByGroup.has(key) &&
    !committedArtGroups.has(key) && !state.errataByGroup.has(key) &&
    (anchor !== null || currentDestination() === destination) && assetMode === state.assetMode &&
    sameSourceValue(view, cardView()) && !projectRollbackFailure && !quantityTransaction && !quantityViewIncomplete &&
    typeof isCurrent === 'function' && isCurrent() === true;
  const stale = { ok: false, reason: 'stale' };
  const refused = { ok: false, reason: 'refused' };
  if (!current()) return stale;
  if (!validEditCard(item, cardJson, artIndex, customArtUrl) || !edits || typeof edits !== 'object' ||
      Array.isArray(edits) || (customArtUrl && photoOriginals.has(customArtUrl))) return refused;

  const card = { ...initialCard, customCard: cardJson.customCard };
  let added, next, nextEdits, photo;
  try {
    next = addMadeHereTo(doc, { cardJson: card, editKey: key }, anchor);
    added = tileOf(next.doc, next.tileIds[0]);
    if (!added || added.editGroupId !== key || added.kind !== 'custom' || added.qty !== 1 ||
        root.has(added.tileId)) return stale;
    const acceptedEdits = immutablePdfValue(edits);
    const base = needsEditedTypography(acceptedEdits)
      ? await generateCurrentModel({ cardJson: card, artIndex }, view) : null;
    if (!current()) return stale;
    const assertTypography = await prepareEditedTypography(key, base, acceptedEdits, view, assetMode);
    if (!current()) return stale;
    if (customArtUrl) {
      const chosen = await readPhoto({ customArtUrl });
      if (!current()) return stale;
      if (!(chosen instanceof Blob) || !chosen.size || photoOriginals.has(customArtUrl) ||
          [...state.photosByGroup.values()].includes(customArtUrl)) return refused;
      photo = await captureUploadBlob(chosen);
      if (!current()) return stale;
    }
    assertTypography?.();
    if (!current()) return stale;
    nextEdits = editStore.withEdit(key, acceptedEdits);
  } catch (error) {
    if (!current()) return stale;
    if (error instanceof DeckStateError) reportDeckError(error);
    else console.warn('[Creator] Custom copy preparation refused:', error);
    return refused;
  }

  // No callback or await between adopting the detached item and its C01 publication.
  quantityViewIncomplete = true;
  item.cardJson = card;
  item.artIndex = artIndex;
  item.customArtUrl = customArtUrl;
  state.textOverrides = nextEdits;
  if (photo) {
    state.photosByGroup.set(key, customArtUrl);
    photoOriginals.set(customArtUrl, { url: customArtUrl, pending: false, blob: photo });
    photoSourceEpoch++;
  }
  try {
    applyDoc(next.doc, new Map([[added.tileId, item]]));
    void renderDeckItem(item).then(() => {
      if (tilesById.get(added.tileId) === item) item.cardEl?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    }).catch((error) => console.warn('[Creator] Accepted custom copy redraw failed:', error));
  } catch (error) {
    scheduleImagePublication();
    console.warn('[Creator] Accepted custom copy publication incomplete:', error);
  }
  return { ok: true };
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
 * A restored catalog tile can offer only its compatible retained originals for Add.
 */
async function duplicateCard(item) {
  if (creatorSubmissionPending()) return;
  const restored = item.restoredSource;
  const offline = currentRestoredCatalogSource(item);
  if (restored?.offlineCatalog && !offline) {
    setStatus(t(state.lang, 'offlineCatalogUnavailable'), 'warn');
    return;
  }
  // There is nothing to copy before the tile's first draw
  const historyEpoch = historyBook.sourceEpoch;
  const modeRevision = historyModeRevision;
  const languageRevision = langRevision;
  const model = item.model;
  const card = item.cardJson;
  const originalChoice = item.errataChoice;
  const context = historyRowFor(item, historyPublished)?.history ? currentHistoryContext() : null;
  const sourceReady = () => {
    if (!item.model || item.drawFailure || item.historyDrawFailed || item.drawn) return false;
    if (offline && (!state.deck.includes(item) || item.restoredSource !== restored ||
        currentRestoredCatalogSource(item) !== offline)) return false;
    if (!state.deck.includes(item)) {
      // The existing custom-copy fallback may use a previously accepted
      // removed tile, but not a model superseded by a mode/locale intent.
      return item.model === model && item.cardJson === card && item.errataChoice === originalChoice &&
        modeRevision === historyModeRevision && languageRevision === langRevision &&
        (!context || context === currentHistoryContext());
    }
    return !historyBook.pending && historyProjection === null && !historyProjectionFailed &&
      historyBook.sourceEpoch === historyEpoch && historyPublicationIsCurrent();
  };
  if (!sourceReady() || !commitPendingQuantities() || (offline && !sourceReady())) return;
  const reference = referenceView();
  const catalog = ['catalog', 'catalogToken'].includes(kindOf(item.cardJson)) &&
    item.canonicalId !== null && item.artworkId !== null && reference &&
    reference.resolve(String(item.cardJson.id)).canonicalId === item.canonicalId &&
    reference.artwork(item.canonicalId, item.artworkId) === item.artworkId;
  const held = heldArtIndexes(item);
  const shown = artIndexOfId(item.cardJson, item.artworkId ?? null);
  const available = catalog
    ? item.cardJson.card_images.map((_, n) => n).filter((n) => {
      const id = artworkIdAt(item.cardJson, n);
      return n !== shown && !held.has(n) && id !== null && reference.artwork(item.canonicalId, id) === id;
    })
    : [];
  const retained = offline ? new Map() : null;
  if (retained) {
    for (const index of available) {
      const choice = restoredArtworkChoice(item, offline, index);
      if (choice) retained.set(index, choice);
    }
  }
  const free = retained ? [...retained.keys()] : available;
  // Read the photo before the dialog: the list can be replaced while it is open
  const photo = offline ? null : readPhoto(item);
  // Only Make a custom card waits for it: Add and closing the dialog leave it, read or failed
  photo?.catch(() => {});
  const copyWithPhoto = async () => {
    const request = beginEditorRequest();
    if (request === null) return;
    await trackEditorOpening(async () => {
      const doc = deckDoc;
      const current = () => request === editorRequest && doc === deckDoc && !dom.cardEditModal.open && sourceReady();
      try {
        const original = await photo;
        if (!current()) return;
        // A visible card can precede checked image publication. Let preparation
        // for this exact donor finish before offering the detached artwork editor.
        const preparing = imagePreparation;
        if (preparing?.frame.doc === doc && preparing.frame.tiles.some(({ tileId }) => tileId === item.tileId) &&
            (!imagePublication || !imageFrameIsCurrent(imagePublication.frame))) {
          const message = t(state.lang, 'artStatusLoading');
          const previous = { message: dom.statusMessage.textContent, type: statusType, notes: deckSummaryNotes };
          const owner = statusOwner;
          setStatus(message);
          try {
            await preparing.done;
          } finally {
            if (request === editorRequest && statusOwner === owner && dom.statusMessage.textContent === message) {
              setStatus(previous.message, previous.type, previous.notes);
            }
          }
        }
        if (current()) await openCustomCopy(item, original, offline);
      } catch (err) {
        console.error(err);
      }
    });
  };
  if (free.length === 0) return copyWithPhoto();

  // Add says where the copy goes: the source's section
  if (dom.duplicateAddBtn) {
    dom.duplicateAddBtn.textContent = t(state.lang, 'duplicateAddToSection', { section: sectionName(item.section) });
  }
  const revision = deckDoc.revision;
  const thumbnails = retained ? new Map([...retained].map(([index, choice]) =>
    [index, choice.source.base.artworkUrl])) : null;
  let decision;
  try {
    decision = await trackEditorOpening(() => openDuplicateDialog(item, free, thumbnails));
  } finally {
    if (dom.duplicateAddBtn) dom.duplicateAddBtn.textContent = t(state.lang, 'duplicateAddBtn');
  }
  const { choice, artIndex } = decision;
  if (!sourceReady()) return;
  if (choice === 'custom') return copyWithPhoto();
  if (choice !== 'add') return;
  // Out of date: the deck changed while the dialog was open, so the choice is not made
  if (deckDoc.revision !== revision || !state.deck.includes(item) ||
      referenceView() !== reference || item.cardJson !== card || !free.includes(artIndex)) {
    setStatus(t(state.lang, 'errorDeckChanged'), 'warn');
    return;
  }
  const selected = offline ? restoredArtworkChoice(item, offline, artIndex) : null;
  if (offline && (!selected || selected.restored !== retained.get(artIndex)?.restored ||
      selected.source !== retained.get(artIndex)?.source)) {
    setStatus(t(state.lang, 'offlineCatalogUnavailable'), 'warn');
    return;
  }
  const copy = newItem({
    cardJson: selected?.source.cardJson ?? item.cardJson,
    restoredSource: selected?.restored ?? item.restoredSource,
    textLocale: selected?.source.textLocale ?? item.textLocale,
    artIndex: selected?.source.artIndex ?? artIndex,
    errataChoice: item.errataChoice,
  });
  const added = new Map();
  const done = commitChange((doc) => {
    const result = duplicateAdd(doc, item.tileId, artworkIdAt(item.cardJson, artIndex), deckIds);
    added.set(result.tileId, copy);
    return result;
  }, added);
  if (!done) return;
  announce(t(state.lang, 'duplicatedStatus', { name: item.model.name, section: sectionName(item.section) }));
  const ready = getReferenceState();
  if (!offline && ready?.state === 'ready' && ready.view === reference) {
    await renderSelectedCatalogArtwork([copy], [copy], ready);
  } else {
    await renderDeckItem(copy);
  }
  copy.cardEl?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
}

function createCardSurface(item) {
  const cardEl = document.createElement('div');
  cardEl.className = 'proxy-card-item';
  cardEl.dataset.uid = String(item.uid);

  const canvasWrap = document.createElement('div');
  canvasWrap.className = 'proxy-canvas-wrap';

  const canvas = document.createElement('canvas');
  canvas.className = 'proxy-canvas';
  if (tilesById.get(item.tileId) === item) invalidateMarkedLiveFrontCohort();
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
  return { cardEl, canvasWrap };
}

function createQuantityControls(item) {
  // Quantity controls, unbroken: [−] [N] [+] [marker]. N is typed: a draft until Enter or leaving
  // the field commits it (see commitQuantity); Escape puts the committed quantity back
  const qtyGroup = document.createElement('div');
  qtyGroup.className = 'qty-group';

  const minusBtn = document.createElement('button');
  minusBtn.type = 'button';
  minusBtn.className = 'btn-mini';
  minusBtn.textContent = '−';
  minusBtn.addEventListener('click', () => {
    if (isCurrentQuantityInput(item, item.qtyInput)) stepQuantity(item, -1);
  });

  const qtyInput = document.createElement('input');
  qtyInput.type = 'text';
  qtyInput.inputMode = 'numeric';
  qtyInput.autocomplete = 'off';
  qtyInput.spellcheck = false;
  qtyInput.className = 'qty-input';
  qtyInput.value = String(item.qty);
  item.qtyInput = qtyInput;
  qtyInput.addEventListener('input', () => {
    if (!isCurrentQuantityInput(item, qtyInput)) return;
    item.qtyDraft = qtyInput.value;
    quantityDraftEpoch++;
    clearQuantityError(item);
    scheduleImagePublication();
  });
  qtyInput.addEventListener('keydown', (e) => {
    if (e.isComposing || !isCurrentQuantityInput(item, qtyInput)) return;
    if (e.key === 'Enter') {
      e.preventDefault();
      commitQuantity(item);
    } else if (e.key === 'Escape' && hasQuantityDraft(item)) {
      // Escape takes back what was typed; it is not passed on to close anything
      e.preventDefault();
      e.stopPropagation();
      revertQuantity(item);
    }
  });
  qtyInput.addEventListener('blur', () => {
    // A refusal's native focus transfer, or final batch presentation, owns any synchronous blur
    // it causes. Leave that draft in the same transaction instead of committing a sibling.
    if (!quantityTransaction && isCurrentQuantityInput(item, qtyInput) && hasQuantityDraft(item)) {
      commitQuantity(item, { focusOnError: false });
    }
  });

  const plusBtn = document.createElement('button');
  plusBtn.type = 'button';
  plusBtn.className = 'btn-mini';
  plusBtn.textContent = '+';
  plusBtn.addEventListener('click', () => {
    if (isCurrentQuantityInput(item, item.qtyInput)) stepQuantity(item, 1);
  });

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
  return { qtyGroup, qtyError, minusBtn, plusBtn };
}

function createCardElement(item, prepared = null) {
  const { cardEl, canvasWrap } = createCardSurface(item);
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

  const { qtyGroup, qtyError, minusBtn, plusBtn } = createQuantityControls(item);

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

    prevArtBtn.addEventListener('click', (event) => cycleArt(item, -1, event.isTrusted));
    nextArtBtn.addEventListener('click', (event) => cycleArt(item, 1, event.isTrusted));
    artGroup.append(prevArtBtn, artLabel, nextArtBtn);
    artTileLabels.push([prevArtBtn, 'cardPrevArtLabel', true], [nextArtBtn, 'cardNextArtLabel', true]);
  }

  // Action buttons: custom art upload + remove
  const actionsGroup = document.createElement('div');
  actionsGroup.className = 'card-actions-group';

  if (item.origin === 'catalog') {
    item.historyControl = createTileHistoryControl({
      id: `history-${item.uid}`,
      onChoice(choice) {
        if (!commitPendingQuantities() || !state.deck.includes(item)) {
          syncCardHistory(item);
          return;
        }
        if (choice === item.errataChoice) return;
        const id = item.editKey;
        if (choice === null) state.errataByGroup.delete(id);
        else state.errataByGroup.set(id, choice);
        for (const sibling of state.deck) {
          if (sibling.editKey === id) sibling.errataChoice = choice;
        }
        historyReselect.add(id);
        const prior = registeredHistoryGroups.get(id);
        if (prior) {
          historyBook.setChoice(id, choice);
          registeredHistoryGroups.set(id, { ...prior, choice });
        }
        touchDeck();
        requestHistoryProjection().catch((error) => console.error(error));
      },
      onRetry() {
        if (!commitPendingQuantities() || !state.deck.includes(item)) return;
        const mode = item.errataChoice ?? historyModeIntent;
        if (mode === 'none') return;
        historyReselect.add(item.editKey);
        historyRetries.add(mode === 'edison' ? 'pf-edison' : 'pf-goat');
        requestHistoryRetryProjection(item).catch((error) => console.error(error));
      },
    });
  }

  // A button, so the photo can be picked from the keyboard too; it opens the hidden file input
  const uploadBtn = document.createElement('button');
  uploadBtn.type = 'button';
  uploadBtn.className = 'btn-mini btn-upload-art';
  uploadBtn.textContent = '🖼';
  item.uploadArtButton = uploadBtn;

  const uploadInput = document.createElement('input');
  uploadInput.type = 'file';
  uploadInput.accept = ART_ACCEPT;
  uploadInput.hidden = true;
  uploadBtn.addEventListener('click', () => {
    if (committedArtGroups.has(item.editKey)) {
      if (commitPendingQuantities()) openOtherEditor(item);
    } else uploadInput.click();
  });
  uploadInput.addEventListener('change', async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    // Clear the input so picking the same file again after a reset still fires 'change'
    e.target.value = '';
    await uploadGroupPhoto(item, file);
  });

  const resetArtBtn = document.createElement('button');
  resetArtBtn.type = 'button';
  resetArtBtn.className = 'btn-mini btn-reset-art';
  resetArtBtn.textContent = '↺';
  resetArtBtn.hidden = !item.customArtUrl;
  item.resetArtBtn = resetArtBtn;
  resetArtBtn.addEventListener('click', () => resetGroupPhoto(item));

  const editBtn = document.createElement('button');
  editBtn.type = 'button';
  editBtn.className = 'btn-mini btn-edit-text';
  editBtn.textContent = '✎';
  item.editBtn = editBtn;
  const edit = () => {
    if (tilesById.get(item.tileId) === item && commitPendingQuantities()) openOtherEditor(item);
  };
  editBtn.addEventListener('click', edit);
  // A click or tap on the card itself does the same
  canvasWrap.addEventListener('click', edit);
  if (prepared) editBtn.classList.toggle('is-on', prepared.edited);
  else syncCardActionButtons(item);

  const cutoutBtn = document.createElement('button');
  cutoutBtn.type = 'button';
  cutoutBtn.className = 'btn-mini btn-cutout-studio';
  cutoutBtn.textContent = '✦';
  cutoutBtn.title = 'Digital CutOut Studio';
  cutoutBtn.setAttribute('aria-label', cutoutBtn.title);
  cutoutBtn.addEventListener('click', () => openCutoutFromTile(item, cutoutBtn));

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
  if (prepared) {
    for (const [el, key, named] of item.tileLabels) {
      el.title = t(prepared.locale, key);
      if (named) el.setAttribute('aria-label', el.title);
    }
    item.fitWarning.title = t(prepared.locale, 'fitTileWarning');
    item.fitWarning.setAttribute('aria-label', item.fitWarning.title);
  } else syncTileLabels(item);

  actionsGroup.append(uploadBtn, uploadInput, editBtn, cutoutBtn, resetArtBtn, splitBtn, moveBtn, duplicateBtn, removeBtn);
  controls.append(qtyGroup, artGroup, actionsGroup);
  cardEl.append(canvasWrap, qualityWarning, controls, qtyError);
  if (item.historyControl) cardEl.append(item.historyControl.element);

  return cardEl;
}

/**
 * A tile's controls as its deck row is now: the committed quantity (unless a draft is being
 * typed), the quantity field's name with the card, section and tile, and ✂ while its edits are
 * shared with other copies or it has an artwork link.
 */
function syncTileControls(item, place = null) {
  if (!item.qtyInput) return;
  if (!hasQuantityDraft(item)) item.qtyInput.value = String(item.qty);
  let where = place;
  if (!where) {
    const tiles = state.deck.filter((d) => d.section === item.section);
    where = { tile: tiles.indexOf(item) + 1, tiles: tiles.length, groupCopies: editScopeOf(item).copies };
  }
  item.qtyPlacement = where;
  syncQuantityLabel(item);
  syncCardHistory(item, historyPublished, where.groupCopies);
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

const hasQuantityDraft = (item) => item.qtyDraft !== undefined && item.qtyDraft !== null;
const isCurrentQuantityInput = (item, input) => Boolean(input) && tilesById.get(item.tileId) === item && item.qtyInput === input;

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

function syncQuantityErrorText(item) {
  item.qtyError.textContent = t(state.lang, item.qtyErrorKey, { max: MAX_DECK_COPIES });
}

function showQuantityError(item, key) {
  item.qtyErrorKey = key;
  syncQuantityErrorText(item);
  item.qtyError.hidden = false;
  item.qtyInput.setAttribute('aria-invalid', 'true');
  item.qtyInput.setAttribute('aria-describedby', item.qtyError.id);
}

function clearQuantityError(item) {
  if (!item.qtyError || item.qtyError.hidden) return;
  item.qtyErrorKey = null;
  item.qtyError.hidden = true;
  item.qtyError.textContent = '';
  item.qtyInput.removeAttribute('aria-invalid');
  item.qtyInput.removeAttribute('aria-describedby');
}

/** Puts back a tile's committed quantity in place of what was typed. */
function revertQuantity(item) {
  item.qtyDraft = null;
  quantityDraftEpoch++;
  clearQuantityError(item);
  item.qtyInput.value = String(item.qty);
  scheduleImagePublication();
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
function typedQuantityProblem(text) {
  const n = readQuantity(text);
  if (n === null && /^0*[1-9][0-9]*$/.test(String(text ?? '').trim())) return 'qtyTooLarge';
  if (n === null) return 'qtyInvalid';
  return n > MAX_DECK_COPIES ? 'qtyTooLarge' : null;
}

// A C01 quantity change retains the tile and its selected pixels. Reissue only
// their restored base proof for the new ordered copies; Save still needs a
// fresh publication and checked front cohort.
function rebindRestoredQuantityPicture(item, priorCopyIds) {
  const entry = compositionRows.get(item);
  const retained = acceptedConvertedBaseOf(entry?.imageSource?.base);
  const paint = restoredConvertedPaints.get(retained);
  const restored = currentOfflineSource(item.restoredSource, item.cardJson, item.artIndex);
  if (!paint || paint.canvas !== item.canvas || paint.model !== item.model ||
      retained.attachment !== restored?.convertedRow || !sameSourceValue(retained.copyIds, priorCopyIds)) return;
  const common = Math.min(priorCopyIds.length, item.copyIds.length);
  if (!common || priorCopyIds.length === item.copyIds.length ||
      priorCopyIds.slice(0, common).some((id, i) => id !== item.copyIds[i])) return;

  const base = generatedArtworkSource(item, entry.binding, restored.base, item.model, null, paint.isCurrent);
  if (base?.converted?.attachment === retained.attachment) {
    entry.imageSource = Object.freeze({ ...entry.imageSource, base });
  }
}

/** A focus capability for the exact refused draft, including a later project-dialog focus. */
function quantityFocus(doc, epoch, draft) {
  const { item, input, raw } = draft;
  const current = () => doc === deckDoc && epoch === quantityDraftEpoch &&
    isCurrentQuantityInput(item, input) && input.isConnected && !input.disabled &&
    item.qtyDraft === raw && input.value === raw;
  return {
    target: input,
    focus() {
      if (quantityTransaction || quantityViewIncomplete || !current()) return false;
      quantityTransaction = true;
      try {
        if (document.activeElement !== input) input.focus();
        return current() && document.activeElement === input;
      } finally {
        quantityTransaction = false;
      }
    },
  };
}

/**
 * Validate every supplied draft against the same committed deck, then accept one complete C01
 * revision (or only normalize the text when its quantities are unchanged). The returned focus
 * belongs to this exact refusal, so later focus restoration cannot commit a sibling draft.
 */
function commitQuantityDrafts(items) {
  if (quantityTransaction || quantityViewIncomplete) return { ok: false, focus: null };
  if (items.length === 0) return { ok: true };
  const base = deckDoc;
  const epoch = quantityDraftEpoch;
  const oldItems = state.deck;
  const drafts = items.map((item) => ({ item, input: item.qtyInput, raw: item.qtyDraft }));
  const current = () => base === deckDoc && epoch === quantityDraftEpoch && oldItems === state.deck &&
    drafts.every(({ item, input, raw }) => isCurrentQuantityInput(item, input) &&
      input?.isConnected && item.qtyDraft === raw && input.value === raw);

  invalidateMarkedLiveFrontCohort();
  quantityTransaction = true;
  try {
    if (!current()) return { ok: false, focus: null };
    const bad = drafts.map((draft) => ({ draft, problem: typedQuantityProblem(draft.raw) }))
      .filter(({ problem }) => problem);
    if (bad.length) {
      for (const { draft, problem } of bad) showQuantityError(draft.item, problem);
      return { ok: false, focus: quantityFocus(base, epoch, bad[0].draft) };
    }
    const changes = drafts.map(({ item, raw }) => ({ tileId: item.tileId, qty: readQuantity(raw) }));
    let next;
    try {
      // A private allocator: a refused candidate never consumes the live deckIds reservations.
      next = setQuantities(base, changes, randomIds()).doc;
    } catch (error) {
      if (!(error instanceof DeckStateError)) throw error;
      if (!current()) return { ok: false, focus: null };
      if (error.code === 'capacity') {
        showQuantityError(drafts[0].item, 'qtyTooLarge');
        return { ok: false, focus: quantityFocus(base, epoch, drafts[0]) };
      }
      reportDeckError(error);
      return { ok: false, focus: null };
    }

    const changed = next !== base;
    const beforeRows = tilesOf(base);
    const rows = tilesOf(next);
    // Quantity-only changes preserve the tile owners, their order and their existing UI route.
    // Prepare the final member lists before the first assignment; no intermediate doc is live.
    if (!current() || rows.length !== oldItems.length || rows.some((row, i) => {
      const item = oldItems[i];
      return item !== tilesById.get(row.tileId) || item.tileId !== row.tileId ||
        item.section !== row.section || item.editKey !== row.editGroupId || item.artLinkId !== row.artLinkId ||
        item.artworkId !== row.artworkId || item.qty !== beforeRows[i].qty ||
        item.copyIds.length !== beforeRows[i].copyIds.length ||
        item.copyIds.some((id, j) => id !== beforeRows[i].copyIds[j]) ||
        !item.qtyInput?.isConnected || !item.cardEl?.contains(item.qtyInput);
    })) return { ok: false, focus: null };
    const affected = drafts.filter(({ item }, i) => item.qty !== changes[i].qty);

    // The logical commit is assignment-only. Retire precisely the accepted drafts before any
    // control, selection or preview observes the final doc. Native presentation is subsequent;
    // if it throws, this is an incomplete accepted view, never an old-document refusal.
    quantityViewIncomplete = true;
    deckDoc = next;
    if (changed) {
      rows.forEach((row, i) => {
        oldItems[i].qty = row.qty;
        oldItems[i].copyIds = row.copyIds;
        rebindSelectedArtwork(oldItems[i], base, next);
      });
    }
    for (const { item } of drafts) item.qtyDraft = null;
    quantityDraftEpoch++;
    const acceptedEpoch = quantityDraftEpoch;
    for (const { item, input } of drafts) {
      clearQuantityError(item);
      input.value = String(item.qty);
    }
    if (changed) {
      syncGrid({ publishSelection: false });
      updateTotalBadge();
      syncSelection();
    }
    // A later legitimate current-deck action may have taken over during final UI callbacks.
    if (deckDoc === next) quantityViewIncomplete = false;
    if (deckDoc !== next || quantityDraftEpoch !== acceptedEpoch) return { ok: false, focus: null };
    for (const { item } of affected) rebindRestoredQuantityPicture(item, tileOf(base, item.tileId).copyIds);
    if (changed) retainUnchangedArtworkPreviews(base);
    if (affected.length === 1) {
      announceQuantity(affected[0].item);
    } else if (affected.length > 1) {
      const totals = deckTotals();
      announce(`${t(state.lang, 'totalCardsBadge', { count: totals.total })}. ${t(state.lang, 'sectionCounts', totals)}`);
    }
    return { ok: true };
  } finally {
    quantityTransaction = false;
    scheduleImagePublication();
  }
}

/**
 * Commits pending quantities when Enter is pressed in a drafted field or it loses focus.
 * Native blur can precede an action's click, so validate the same complete pending batch here.
 * An invalid quantity changes nothing and the first invalid field receives the error and, when
 * requested, focus. The same quantity, even typed with leading zeros, only tidies the field.
 * @returns {boolean} whether the pending quantities were accepted
 */
function commitQuantity(item, { focusOnError = true } = {}) {
  const result = commitQuantityDrafts(hasQuantityDraft(item) ? state.deck.filter(hasQuantityDraft) : []);
  if (!result.ok && focusOnError) result.focus?.focus();
  return result.ok;
}

/** Sets a tile's committed quantity and says so. */
function applyQuantity(item, n) {
  const priorCopyIds = item.copyIds;
  const done = commitChange((doc) => setQuantity(doc, item.tileId, n, deckIds));
  if (!done) {
    item.qtyInput.value = String(item.qty);
    return false;
  }
  if (deckDoc === done.doc) rebindRestoredQuantityPicture(item, priorCopyIds);
  item.qtyInput.value = String(item.qty);
  announceQuantity(item);
  return true;
}

function announceQuantity(item) {
  const totals = deckTotals();
  announce(
    t(state.lang, 'qtyStatus', {
      name: item.model?.name ?? item.cardJson?.name ?? '',
      count: item.qty,
      section: sectionName(item.section),
      total: totals[item.section],
    })
  );
}

/**
 * Commits every quantity still being typed, all or none: before ±, a move, an edit, an import, a
 * change of view, a PDF or an exchange. When one is invalid nothing is committed, the first
 * invalid field shows why and takes the focus, and the action does not happen.
 * @returns {boolean} whether the action can go ahead
 */
function commitPendingQuantities() {
  const result = commitQuantityDrafts(state.deck.filter(hasQuantityDraft));
  if (!result.ok) result.focus?.focus();
  return result.ok;
}

/**
 * − and +: one step from the committed quantity, once, after any typed quantity is committed (a
 * typed 3 then + gives 4). Never below one: − on one does nothing (× removes a tile).
 */
function stepQuantity(item, delta) {
  if (!commitPendingQuantities() || !isCurrentQuantityInput(item, item.qtyInput)) return;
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

/** The exact selected original already held by this restored tile or another
 * tile of the same catalog card. Match the unedited source and printed facts. */
function genuineInstalledCatalogSource(restored, card, artIndex) {
  const source = currentOfflineSource(restored, card, artIndex);
  return source?.originalRow && typeof source.copyBytes === 'function' &&
    !Object.hasOwn(source, 'convertedRow') && !Object.hasOwn(source, 'copyConverted') &&
    !Object.hasOwn(source, 'stageConverted') ? source : null;
}

function restoredArtworkChoice(item, current, artIndex) {
  if (!current || genuineInstalledCatalogSource(item.restoredSource, item.cardJson, item.artIndex) !== current) return null;
  const artworkId = artworkIdAt(item.cardJson, artIndex);
  const baseFacts = ({ artIndex, artworkUrl, artworkFallbackUrl, passcode, ...facts }) => facts;
  const checkedChoice = (restored) => {
    if (!restored || restored.lang !== item.restoredSource.lang ||
        restored.magic !== item.restoredSource.magic || restored.showNormal !== item.restoredSource.showNormal) return null;
    const source = genuineInstalledCatalogSource(restored, restored.cardJson, artIndex);
    if (!source || source.artworkId !== artworkId || source.ready !== current.ready ||
        !sameSourceValue(source.cardJson, current.cardJson) ||
        !sameSourceValue(source.textLocale, current.textLocale) ||
        !sameSourceValue(source.printedSource, current.printedSource) ||
        !sameSourceValue(baseFacts(source.base), baseFacts(current.base))) return null;
    return { restored, source };
  };
  // Prefer this tile's own retained original on a return to its earlier art.
  const own = checkedChoice(retainedRestoredArtwork.get(item));
  if (own) return own;
  let choice = null;
  for (const sibling of state.deck) {
    if (sibling === item || sibling.origin !== item.origin || sibling.canonicalId !== item.canonicalId) continue;
    for (const restored of [sibling.restoredSource, retainedRestoredArtwork.get(sibling)]) {
      const candidate = checkedChoice(restored);
      if (!candidate) continue;
      // The same selected artwork must not resolve to conflicting retained
      // originals when borrowing from another tile.
      if (choice && !sameSourceValue(choice.source.originalRow, candidate.source.originalRow)) return null;
      choice ??= candidate;
    }
  }
  return choice;
}

/** The independently checked selected source of this current restored tile. */
function currentRestoredCatalogSource(item) {
  const restored = item.restoredSource;
  if (!restored?.offlineCatalog) return null;
  const source = currentOfflineSource(restored, item.cardJson, item.artIndex);
  if (!source || source.artworkId !== item.artworkId ||
      (source.stageOriginal ? currentUnresolvedArchiveSource(item) !== source : String(source.cardJson.id) !== item.canonicalId) ||
      kindOf(source.cardJson) !== item.origin ||
      restored.lang !== state.lang || restored.magic !== state.useMagicWording || restored.showNormal !== state.showNormal) return null;
  return source;
}

/** Catalog cycling and linked Add still require a genuine retained original. */
function currentRestoredArtworkSource(item) {
  const source = currentRestoredCatalogSource(item);
  return source && genuineInstalledCatalogSource(item.restoredSource, item.cardJson, item.artIndex) === source
    ? source : null;
}

/**
 * ‹ and › on a tile: the previous or next artwork of its card. A tile with an artwork link
 * may show only verified same-owner artworks its link's other tiles do not show. It stays where
 * it is when there is none; an ordinary tile can show any available artwork.
 * A shared replacement stays until explicitly reset.
 * Restored catalog cards use only their retained, independently checked originals.
 */
async function cycleArt(item, delta, deliberate) {
  if (!item.model || !commitPendingQuantities() || !state.deck.includes(item)) return;
  const ready = deliberate ? getReferenceState() : null;
  const restored = item.restoredSource;
  const offline = currentRestoredArtworkSource(item);
  if (restored?.offlineCatalog && !offline) {
    setStatus(t(state.lang, 'offlineCatalogUnavailable'), 'warn');
    return;
  }
  const artCount = item.cardJson.card_images?.length ?? 1;
  if (artCount < 2) return;
  const held = heldArtIndexes(item);
  const linked = item.artLinkId !== null;
  const reference = linked ? referenceView() : null;
  const shown = shownArtIndex(item);
  let next = shown;
  let choice = null;
  let unavailable = false;
  do {
    next = (next + delta + artCount) % artCount;
    if (next === shown || held.has(next)) continue;
    if (linked) {
      const artworkId = artworkIdAt(item.cardJson, next);
      if (artworkId === null || reference?.artwork(item.canonicalId, artworkId) !== artworkId) {
        if (offline) unavailable = true;
        continue;
      }
    }
    if (!offline) break;
    choice = restoredArtworkChoice(item, offline, next);
    if (choice) break;
    unavailable = true;
  } while (next !== shown);
  if (next === shown) {
    if (unavailable) setStatus(t(state.lang, 'offlineCatalogUnavailable'), 'warn');
    return;
  }
  const artworkId = artworkIdAt(item.cardJson, next);
  let retained = null;
  if (choice) {
    const done = commitChange((doc) => {
      // First validate C01's actual tile/link transition. Publish the exact
      // independently checked source with that tile before applyDoc observes it.
      const result = setTileArtwork(doc, item.tileId, artworkId);
      if (!retainedRestoredArtwork.has(item)) retainedRestoredArtwork.set(item, restored);
      item.restoredSource = choice.restored;
      item.cardJson = choice.source.cardJson;
      item.textLocale = choice.source.textLocale;
      item.artIndex = choice.source.artIndex;
      return result;
    });
    if (!done) return;
  } else {
    if (kindOf(item.cardJson) === 'custom' || artworkId === null) {
      touchDeck();
    } else {
      const done = commitChange((doc) => {
        const result = setTileArtwork(doc, item.tileId, artworkId);
        if (result.doc !== doc && ready?.state === 'ready' && isOrdinaryArtworkGallery(item)) {
          retained = retainedGalleryChoice(item, artworkId);
          rememberGallerySource(item, selectedArtworkState(item));
        }
        return result;
      });
      if (!done) return;
    }
    item.artIndex = next;
  }
  if (retained && isOrdinaryArtworkGallery(item) && selectedSourceMatches(item, retained)) {
    const state = selectedArtworkState(item, true);
    if (bindSelectedArtworkOwner(item, state, deckDoc, retained)) {
      state.fences.set(artworkId, 'converted');
      await renderDeckItem(item);
      return;
    }
  }
  if (ready?.state === 'ready' && !restored) {
    await renderSelectedCatalogArtwork([item], [item], ready);
  } else {
    await renderDeckItem(item);
  }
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
        restoredSource: item.restoredSource,
        textLocale: item.textLocale,
        unresolvedImportServiceId: item.unresolvedImportServiceId,
        artIndex: item.artIndex,
        errataChoice: item.errataChoice,
      })
    : item;
  // Both moves keep the existing edit group, including its shared photo. applyDoc gives the
  // arriving tile that group's replacement while preserving the tile's own selected base.
  const added = new Map();
  const done = commitChange((doc) => {
    const result = moveTile(doc, item.tileId, section, part, deckIds);
    if (partial) {
      added.set(result.tileId, arrived);
      const art = committedArtGroups.get(item.editKey);
      const base = art?.bases.get(item.tileId);
      if (item.origin === 'custom' && item.cardJson.sourceId == null && !item.cardJson.card_images &&
          item.artworkId === null && base?.artworkId === null && hasUploadedForeground(art.group)) {
        // The last copy keeps this group's checked local original. Register
        // it for the new tile before the new document starts drawing.
        art.bases.set(result.tileId, base);
      }
    }
    return result;
  }, added, null, partial ? { type: 'move', source: item, target: arrived } : null);
  if (!done) return;
  if (partial) forkCutoutTileDraft(item, arrived);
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
let announcementGeneration = 0;
function announce(message) {
  if (!dom.deckAnnouncer) return;
  const node = dom.deckAnnouncer;
  const doc = deckDoc;
  const lang = state.lang;
  const generation = ++announcementGeneration;
  node.textContent = '';
  // A new node each time, so the same words said twice are read twice
  requestAnimationFrame(() => {
    if (dom.deckAnnouncer === node && node.isConnected && deckDoc === doc && state.lang === lang &&
        announcementGeneration === generation) node.textContent = message;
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
 * A catalog import can share edits only when the installed reference independently identifies
 * both the service card and any input passcode as the same owner, and verifies the selected art.
 * An unverified ordinary service entry with matching input digits (or a name) retains
 * its ID as source provenance while its catalog identity and sharing key stay null.
 */
function catalogIdentity(cardJson, kind, rawPasscode, artworkId, view) {
  const id = cardJson.id;
  const validId = typeof id === 'number' ? Number.isSafeInteger(id) && id > 0
    : typeof id === 'string' && /^[1-9]\d*$/.test(id);
  const serviceId = validId ? String(id) : null;
  const service = view?.resolve(serviceId);
  if (!service?.canonicalId) {
    const uncontradicted = serviceId !== null && (!service || service.match === 'unknown') &&
      (rawPasscode === null || rawPasscode.replace(/^0+/, '') === serviceId);
    if (kind === 'catalog') {
      return { canonicalId: null, defaultKey: null, unresolvedImportServiceId: uncontradicted ? serviceId : null };
    }
    return { canonicalId: uncontradicted ? serviceId : null, defaultKey: null };
  }
  const canonicalId = service.canonicalId;
  if (rawPasscode !== null && view.resolve(rawPasscode).canonicalId !== canonicalId) {
    return { canonicalId: null, defaultKey: null };
  }
  if (artworkId === null || view.artwork(canonicalId, artworkId) !== artworkId) {
    return { canonicalId, defaultKey: null };
  }
  return { canonicalId };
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
  for (const [group, { group: art }] of committedArtGroups) {
    if (art.foreground || art.background) add(group, 'upload');
    if (!sameGroupImages(art, defaultGroupImages())) add(group, 'style');
  }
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
  if (!dom.exchangeModal.open || !review || review.used || clipboardWrite || quantityTransaction) return;
  const drafts = state.deck.filter(hasQuantityDraft);
  const hadDraft = drafts.length > 0;
  const result = commitQuantityDrafts(drafts);
  if (!result.ok) {
    review.quantityFocus = result.focus;
    // Closing a native dialog can itself restore focus. Keep that immediate blur in the same
    // refusal; the dialog's close event later uses the exact guarded invalid target.
    quantityTransaction = true;
    try {
      closeExchange();
    } finally {
      quantityTransaction = false;
    }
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

/** Request one download of `blob` as `name`. */
function downloadBlob(blob, name, { keepAliveMs = 0, requireCurrent } = {}) {
  const link = document.createElement('a');
  const url = URL.createObjectURL(blob);
  let attempted = false;
  try {
    link.href = url;
    link.download = name;
    link.hidden = true;
    document.body.append(link);
    requireCurrent?.();
    attempted = true;
    link.click();
    requireCurrent?.();
  } catch (error) {
    // Save may have reached the browser even when the click or its final check throws.
    if (attempted && requireCurrent) return false;
    throw error;
  } finally {
    try {
      link.remove();
    } catch (error) {
      console.warn('Could not remove the download link', error);
    } finally {
      if (attempted) setTimeout(() => URL.revokeObjectURL(url), keepAliveMs);
      else URL.revokeObjectURL(url);
    }
  }
}

// P13's Save Project for the full committed deck (set when the project controller is there)
let projectSaveHook = null;
let refreshProjectArtworkPending = null;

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
// Sheet layout and codec changes can invalidate a capture without retiring card artwork.
let projectLayoutTick = 0;
const liveRevision = () => `${deckDoc.revision}.${projectTick}.${quantityDraftEpoch}`;

// Project operations also depend on the currently published C05 generation. The direct
// input comparison covers a source change even before its scheduled redraw starts.
function projectSourceRevision() {
  const current = state.deck.every((item) => {
    const entry = compositionRows.get(item);
    const base = entry?.imageSource?.base;
    return entry?.row && compositionBindingIsCurrent(item, entry.binding) &&
      (!isConvertedImageSource(base) || base.converted?.isCurrent() === true);
  });
  return projectSourceStamp(current);
}

function projectSourceStamp(current) {
  return `${liveRevision()}.${compositionEpoch}.${current}.${historyBook.sourceEpoch}.${historyBook.pending}.${historyProjection !== null}.${historyProjectionFailed}.${photoSourceEpoch}`;
}

const projectLiveRevision = () => {
  const sourceRevision = projectSourceRevision();
  const paintOptionsKey = JSON.stringify([state.watermark, state.assetMode]);
  const checked = !missingCheckedReceipt(tilesOf(deckDoc), deckDoc, sourceRevision, paintOptionsKey);
  return `${sourceRevision}.${projectLayoutTick}.${imagePublicationEpoch}.${checked}`;
};

function quantityPendingLabel() {
  const first = state.deck.find(hasQuantityDraft);
  return first?.qtyInput?.getAttribute('aria-label') || t(state.lang, 'projectDraftInvalid');
}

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

/** Require exact live runtime coverage of the committed document's ordered tiles and copies. */
function checkedLiveProjectTiles(doc) {
  if (doc !== deckDoc) throw new ProjectError('changed');
  const tiles = tilesOf(doc);
  if (tiles.length !== state.deck.length || tiles.length !== tilesById.size) throw new ProjectError('changed');
  for (const [i, tile] of tiles.entries()) {
    const item = state.deck[i];
    if (!item || item !== tilesById.get(tile.tileId) || item.tileId !== tile.tileId ||
        item.editKey !== tile.editGroupId || item.section !== tile.section ||
        item.artLinkId !== tile.artLinkId || item.artworkId !== tile.artworkId ||
        item.origin !== tile.kind || item.canonicalId !== tile.canonicalId ||
        kindOf(item.cardJson) !== tile.kind || item.qty !== tile.qty ||
        !Array.isArray(item.copyIds) || item.copyIds.length !== tile.copyIds.length ||
        item.copyIds.some((id, j) => id !== tile.copyIds[j])) {
      throw new ProjectError('changed');
    }
  }
  return tiles;
}

/** Capture one immutable C05 row per edit group in the committed physical-copy order. */
function captureProjectComposition(doc, tiles = checkedLiveProjectTiles(doc)) {
  const { groupOrder } = ownerOrderOf(doc);
  const byGroup = new Map();
  for (const tile of tiles) {
    const item = tilesById.get(tile.tileId);
    const owner = { tileId: tile.tileId, editGroupId: tile.editGroupId };
    const entry = compositionRows.get(item);
    if (!entry || !compositionBindingIsCurrent(item, entry.binding)) {
      throw new ProjectError('binding-unavailable', {
        slot: 'composition', path: 'data.byEdit', reason: 'current-generation', ...owner,
      });
    }
    if (entry.problem) {
      const path = `data.byEdit[${groupOrder.indexOf(tile.editGroupId)}]`;
      throw new ProjectError('unsupported', { issues: [{
        code: 'slot', slot: 'composition', path: `${path}.${entry.problem.field}`,
        reason: entry.problem.reason, ...owner,
      }] });
    }
    const row = entry.row;
    const previous = byGroup.get(tile.editGroupId);
    if (previous && JSON.stringify(previous) !== JSON.stringify(row)) {
      throw new ProjectError('unsupported', { issues: [{
        code: 'slot', slot: 'composition', path: `data.byEdit[${groupOrder.indexOf(tile.editGroupId)}]`,
        reason: 'group-disagreement', ...owner,
      }] });
    }
    if (!previous) byGroup.set(tile.editGroupId, row);
  }
  const data = Object.freeze({ byEdit: Object.freeze(groupOrder.map((id) => byGroup.get(id))) });
  const issues = validateCompositionRecord({ v: COMPOSITION_VERSION, data }, groupOrder);
  if (issues.length) {
    throw new ProjectError('unsupported', { issues: issues.map(({ field, reason, editGroupId }) => ({
      code: 'slot', slot: 'composition', path: `data.${field}`, reason, editGroupId,
    })) });
  }
  return data;
}

// Capture the exact source rows used by the current completed draws, together
// with the sparse committed edits. Capture never starts a new source selection.
function captureProjectText(doc, text, liveDoc = doc) {
  const { groupOrder } = ownerOrderOf(doc);
  const liveGroupCount = doc === liveDoc ? groupOrder.length : ownerOrderOf(liveDoc).groupOrder.length;
  const projection = historyPublished;
  const context = currentHistoryContext();
  const reference = referenceView();
  const byGroup = new Map();
  if (text.rows.size !== liveGroupCount || registeredHistoryGroups.size !== liveGroupCount ||
      (groupOrder.length > 0 && (!historyPublicationIsCurrent() || projection.mode !== text.globalMode ||
        projection.rows.size !== liveGroupCount))) {
    throw new ProjectError('binding-unavailable', { slot: 'text', reason: 'source-publication' });
  }
  for (const tile of tilesOf(doc)) {
    const item = tilesById.get(tile.tileId);
    const entry = item && compositionRows.get(item);
    const owner = { tileId: tile.tileId, editGroupId: tile.editGroupId };
    if (!entry || !compositionBindingIsCurrent(item, entry.binding)) {
      throw new ProjectError('binding-unavailable', { slot: 'text', reason: 'current-generation', ...owner });
    }
    const source = entry.textSource;
    if (!source || source.origin !== tile.kind || source.canonicalClaim !== tile.canonicalId ||
        source.requestedLocale !== state.lang || !sameSourceValue(source, historySourceRows.get(item)?.source)) {
      throw new ProjectError('binding-unavailable', { slot: 'text', reason: 'current-source', ...owner });
    }
    const row = historyRowFor(item, projection);
    const admitted = registeredHistoryGroups.get(tile.editGroupId);
    if (!row || row.editGroupId !== tile.editGroupId || row !== entry.historyRow || row !== text.rows.get(tile.editGroupId) ||
        row.requestedLocale !== state.lang || !admitted || admitted.origin !== source.origin || admitted.choice !== row.choice ||
        !sameSourceValue(row.current, source.current) || !sameSourceValue(row.literal?.base, source.literalBase)) {
      throw new ProjectError('binding-unavailable', { slot: 'text', reason: 'source-publication', ...owner });
    }
    if (admitted.canonicalId !== null && admitted.canonicalId !== tile.canonicalId) {
      throw new ProjectError('binding-unavailable', { slot: 'text', reason: 'source-identity', ...owner });
    }
    if (tile.kind === 'catalog' && tile.canonicalId === null) {
      const serviceId = unresolvedCatalogTextService(item, source, reference);
      const reason = (row.choice ?? text.globalMode) === 'none' ? null : 'identity-unresolved';
      if (!serviceId || admitted.unresolvedServiceId !== serviceId || admitted.canonicalId !== null ||
          row.history !== null || row.reason !== reason) {
        throw new ProjectError('binding-unavailable', { slot: 'text', reason: 'source-identity', ...owner });
      }
    } else if (source.origin === 'catalog' || source.origin === 'catalogToken') {
      if (context) {
        const observed = context.reference.resolve(source.sourceCardId);
        const claim = context.reference.resolve(source.canonicalClaim);
        const observedKnown = observed.match === 'primary' || observed.match === 'alias';
        const claimKnown = claim.match === 'primary';
        // C06 permits a recorded unresolved identity, but a known owner must
        // match both the generated source and the admitted book identity.
        if (claim.match === 'alias' || observedKnown !== claimKnown ||
            (claimKnown && observed.canonicalId !== claim.canonicalId) ||
            admitted.canonicalId !== (claimKnown ? claim.canonicalId : null)) {
          throw new ProjectError('binding-unavailable', { slot: 'text', reason: 'source-identity', ...owner });
        }
      } else if (source.origin === 'catalog' && (item.errataChoice ?? historyBook.globalMode) !== 'none') {
        throw new ProjectError('binding-unavailable', { slot: 'text', reason: 'history-context', ...owner });
      }
    }
    if (row.history && context?.datasets.get(row.history.datasetId)?.version !== row.history.version) {
      throw new ProjectError('binding-unavailable', { slot: 'text', reason: 'history-context', ...owner });
    }
    const composed = entry.textRow;
    if (!composed || ![...Object.values(composed.manual), ...Object.values(composed.literal?.manual ?? {})]
      .every((value) => typeof value === 'string')) {
      throw new ProjectError('binding-unavailable', { slot: 'text', reason: 'manual-source', ...owner });
    }
    const previous = byGroup.get(tile.editGroupId);
    if (previous && !sameSourceValue(previous, composed)) {
      throw new ProjectError('binding-unavailable', { slot: 'text', reason: 'group-disagreement', ...owner });
    }
    if (!previous) byGroup.set(tile.editGroupId, composed);
  }
  if (liveDoc !== deckDoc || projection !== historyPublished || context !== currentHistoryContext() ||
      reference !== referenceView() ||
      historyBook.pending || (groupOrder.length > 0 && !historyPublicationIsCurrent())) throw new ProjectError('changed');
  if (groupOrder.some((id) => !byGroup.has(id))) throw new ProjectError('changed');
  const data = textRecordOf(text.globalMode, groupOrder.map((id) => byGroup.get(id)));
  for (const row of data.byEdit) {
    Object.freeze(row.current);
    if (row.history) Object.freeze(row.history);
    Object.freeze(row.manual);
    if (row.literal) {
      Object.freeze(row.literal.base);
      Object.freeze(row.literal.manual);
      Object.freeze(row.literal);
    }
    Object.freeze(row);
  }
  Object.freeze(data.byEdit);
  return Object.freeze(data);
}

/** Committed footer choices, including dormant custom strings. The old editor
 * spells inherit as an empty choice and stores Shrink separately from consent.
 */
function capturePrintedChoices(edits, owner) {
  const result = {};
  for (const key of ['setCode', 'passcode', 'watermarkText']) {
    const raw = edits?.[`${key}Choice`];
    const custom = edits?.[`${key}Custom`] ?? '';
    const allowed = key === 'watermarkText' ? ['hidden', 'custom'] : ['original', 'hidden', 'custom'];
    if ((raw != null && raw !== '' && !allowed.includes(raw)) || typeof custom !== 'string') {
      throw new ProjectError('binding-unavailable', { slot: 'settings', reason: 'printed-choice', ...owner });
    }
    result[key] = Object.freeze({ choice: raw || 'inherit', custom });
  }
  return Object.freeze(result);
}

/** Preserve the actual service-source facts beside the v2 records until the
 * project consumer has a durable representation for unresolved catalog sources. */
function captureUnresolvedCatalogSource(tile, item, entry, textRow, imageRow, originals, reference) {
  const owner = { tileId: tile.tileId, editGroupId: tile.editGroupId };
  const textSource = entry.textSource;
  const serviceId = unresolvedCatalogTextService(item, textSource, reference);
  const archived = currentUnresolvedArchiveSource(item);
  const source = archived ?? entry.unresolvedCatalogSource;
  const base = entry.imageSource?.base;
  const original = genuineCatalogOriginalOf(base);
  if (!serviceId || !reference || !source || source.printedSource !== entry.printedSource ||
      !original || original.canvas !== item.canvas || entry.binding.card !== item.cardJson ||
      !sameSourceValue(tile.copyIds, item.copyIds) || base.artworkId !== tile.artworkId ||
      base.selectedId !== tile.artworkId || textRow?.history !== null ||
      !sameSourceValue(textRow.current, textSource.current) || !sameSourceValue(textRow.literal?.base, textSource.literalBase)) {
    throw new ProjectError('binding-unavailable', { slot: 'settings', reason: 'original-unavailable', ...owner });
  }
  if (archived) {
    const token = archived.stageOriginal;
    if (base.stageOriginal !== token || token.originalRow.id !== original.id || archived.originalRow.id !== original.id ||
        !['mime', 'byteLength', 'widthPx', 'heightPx'].every((key) => token.originalRow[key] === original[key]) ||
        archived.cardJson !== item.cardJson || item.artIndex !== 0 || token.artworkId !== tile.artworkId ||
        token.fact.serviceCardId !== serviceId || token.fact.textSourceCardId !== textSource.sourceCardId ||
        token.language !== textSource.requestedLocale || token.setNumber !== entry.printedSource.setNumber ||
        !sameSourceValue(token.fact.printedOriginal, archived.ordinaryOriginal) ||
        !sameSourceValue(token.textCurrent, textSource.current) || !sameSourceValue(token.literalBase, textSource.literalBase)) {
      throw new ProjectError('binding-unavailable', { slot: 'settings', reason: 'original-unavailable', ...owner });
    }
  } else if (item.restoredSource?.offlineCatalog || !isUnresolvedImportSource(item, serviceId, reference) ||
      source.serviceCardId !== serviceId || source.textSource !== textSource ||
      source.model !== item.model || source.original !== original || source.selection.cardId !== serviceId ||
      source.selection.selectedId !== tile.artworkId || source.selection.artIndex !== item.artIndex ||
      source.printedReceipt.cardId !== serviceId) {
    throw new ProjectError('binding-unavailable', { slot: 'settings', reason: 'original-unavailable', ...owner });
  }
  // Verified Token evidence still contradicts an ordinary catalog origin.
  // Unknown or ambiguous facts do not grant a new canonical owner.
  const serviceOwner = reference.resolve(serviceId);
  const selected = reference.resolve(tile.artworkId);
  if ((serviceOwner.canonicalId !== null && reference.tokenStatus(serviceOwner.canonicalId) === 'token') ||
      (selected.artworkId === tile.artworkId && reference.tokenStatus(selected.canonicalId) === 'token')) {
    throw new ProjectError('binding-unavailable', { slot: 'deck', reason: 'source-identity', ...owner });
  }
  const bytes = originals.get(original.id);
  const observed = original.copyBytes();
  if (imageRow?.tileId !== tile.tileId || imageRow.base?.artworkId !== tile.artworkId ||
      Object.hasOwn(imageRow.base, 'provenance') || imageRow.base.attachmentId !== original.id || !(bytes instanceof Uint8Array) || !(observed instanceof Uint8Array) ||
      bytes.byteLength !== original.byteLength || observed.byteLength !== original.byteLength ||
      bytes.some((byte, i) => byte !== observed[i])) {
    throw new ProjectError('binding-unavailable', { slot: 'images', reason: 'original-custody', ...owner });
  }
  return Object.freeze({ ...owner, copyIds: Object.freeze([...tile.copyIds]), canonicalId: null,
    serviceCardId: serviceId, artworkId: tile.artworkId,
    original: Object.freeze({ id: original.id, mime: original.mime, byteLength: original.byteLength,
      widthPx: original.widthPx, heightPx: original.heightPx,
      ...(archived ? {} : { selectedAddress: original.selectedAddress, responseAddress: original.responseAddress }) }),
    printedOriginal: source.ordinaryOriginal,
    ...(archived ? { stageOriginal: archived.stageOriginal } : { printedReceipt: source.printedReceipt }), textSource });
}

function captureProjectPrintedRecords(doc, text, values, globals, backAttachmentId, images) {
  const { tileOrder, groupOrder } = ownerOrderOf(doc);
  const view = {
    cardText: {
      editionChoice: values['edition-choice'], editionCustom: values['edition-custom'],
      setCodeChoice: values['set-code-choice'], setCodeCustom: values['set-code-custom'],
      passcodeChoice: values['passcode-choice'], passcodeCustom: values['passcode-custom'],
    },
    watermark: { mode: values['watermark-mode'], text: values['watermark-text'], effectLogo: values['watermark-effect-logo'] },
  };
  const typographyByGroup = new Map();
  const choicesByGroup = new Map();
  const sourceByTile = new Map();
  const unresolvedCatalogSources = [];
  const textRows = new Map(text.byEdit.map((row) => [row.editGroupId, row]));
  const imageRows = new Map(images.record.byTile.map((row) => [row.tileId, row]));
  const reference = referenceView();
  for (const tile of tilesOf(doc)) {
    const item = tilesById.get(tile.tileId);
    const entry = item && compositionRows.get(item);
    const owner = { tileId: tile.tileId, editGroupId: tile.editGroupId };
    if (!entry || !compositionBindingIsCurrent(item, entry.binding) || !entry.typographyRow ||
        !sameSourceValue(entry.printedView, view) || !sameSourceValue(state.cardText, view.cardText) ||
        !sameSourceValue(state.watermark, view.watermark)) {
      throw new ProjectError('binding-unavailable', { slot: 'typography', reason: 'current-generation', ...owner });
    }
    const row = entry.typographyRow;
    const choices = capturePrintedChoices(entry.binding.edits, owner);
    const priorRow = typographyByGroup.get(tile.editGroupId);
    const priorChoices = choicesByGroup.get(tile.editGroupId);
    if (priorRow && !sameSourceValue(priorRow, row)) {
      throw new ProjectError('binding-unavailable', { slot: 'typography', reason: 'group-disagreement', ...owner });
    }
    if (priorChoices && !sameSourceValue(priorChoices, choices)) {
      throw new ProjectError('binding-unavailable', { slot: 'settings', reason: 'group-disagreement', ...owner });
    }
    typographyByGroup.set(tile.editGroupId, row);
    choicesByGroup.set(tile.editGroupId, choices);
    sourceByTile.set(tile.tileId, entry.printedSource);
    if (tile.kind === 'catalog' && tile.canonicalId === null) {
      unresolvedCatalogSources.push(captureUnresolvedCatalogSource(tile, item, entry,
        textRows.get(tile.editGroupId), imageRows.get(tile.tileId), images.originals, reference));
    }
  }
  const typography = Object.freeze({ globalEdition: Object.freeze({ ...globals.typography.globalEdition }),
    byEdit: Object.freeze(groupOrder.map((id) => typographyByGroup.get(id))) });
  const problems = validateTypographyRecord(typography, { editGroupIds: groupOrder, text });
  if (problems.length) throw new ProjectError('unsupported', { issues: problems.map((problem) => ({ code: 'slot', slot: 'typography', ...problem })) });

  // The actual per-tile allocation must come from the exact accepted mapper
  // receipt or established local absence.
  for (const [i, tileId] of tileOrder.entries()) {
    const tile = tilesById.get(tileId);
    const owner = { tileId, editGroupId: tile.editKey };
    const source = sourceByTile.get(tileId);
    if (!source || source.sourceId === undefined || source.sourcePrintedOriginal === undefined) {
      throw new ProjectError('binding-unavailable', { slot: 'settings', reason: 'original-unavailable',
        path: `data.byTile[${i}].sourcePrintedOriginal`, ...owner });
    }
    if (source.setNumber === undefined) {
      throw new ProjectError('binding-unavailable', { slot: 'settings', reason: 'source-number',
        path: `data.byTile[${i}].setNumber`, ...owner });
    }
  }
  const settings = settingsDataOf(values, {
    doc, backAttachmentId,
    setNumberOf: (tileId) => sourceByTile.get(tileId).setNumber,
    sourcePrintedOriginalOf: (tileId) => sourceByTile.get(tileId).sourcePrintedOriginal,
    choicesOf: (editGroupId) => choicesByGroup.get(editGroupId),
  });
  const sourceIds = new Map(doc.copies.map(({ copyId, tileId }) => [copyId, sourceByTile.get(tileId).sourceId]));
  if (reference !== referenceView()) throw new ProjectError('changed');
  return { typography, settings, sourceIdOf: (copyId) => sourceIds.get(copyId),
    unresolvedCatalogSources: Object.freeze(unresolvedCatalogSources) };
}

function isConvertedImageSource(base) {
  return Boolean(base && Object.hasOwn(base, 'converted'));
}

function imageBaseIsAvailable(item, base) {
  if (base.kind === 'uploaded') {
    const photo = base.photo;
    if (photo) return photoOriginals.get(item.customArtUrl) === photo && photo.url === item.customArtUrl && Boolean(photo.blob);
    const art = committedArtGroups.get(item.editKey);
    return Boolean(art && base.artGroup === art && hasUploadedForeground(art.group) &&
      art.values.foreground?.bytes instanceof Uint8Array && art.values.foreground.bytes.byteLength > 0);
  }
  if (isConvertedImageSource(base)) return acceptedConvertedBaseOf(base) !== null;
  if (base.kind !== 'catalog') return true;
  const original = genuineCatalogOriginalOf(base);
  return Boolean(original && item.canvas === original.canvas && item.painted);
}

function convertedImageRefusal(tile, index, reason) {
  return new ProjectError('unsupported', { issues: [{
    code: 'slot', slot: 'images', reason, path: `data.byTile[${index}].base`,
    tileId: tile.tileId, editGroupId: tile.editGroupId, copyIds: [...tile.copyIds],
  }] });
}

/** The current accepted image selections and legacy replacement originals.
 * An address is only a source decision; P07 must still admit the actual bytes.
 */
function captureProjectImageSources(doc, revision, liveDoc = doc) {
  const { tileOrder, groupOrder } = ownerOrderOf(doc);
  const tiles = [];
  const groups = new Map();
  const liveTiles = checkedLiveProjectTiles(liveDoc);
  const scopedTiles = liveDoc === doc ? liveTiles : tilesOf(doc);
  for (const [index, tile] of scopedTiles.entries()) {
    const item = tilesById.get(tile.tileId);
    const entry = item && compositionRows.get(item);
    const owner = { tileId: tile.tileId, editGroupId: tile.editGroupId };
    const imageSource = entry?.imageSource;
    if (!entry || !compositionBindingIsCurrent(item, entry.binding) || !imageSource?.base ||
        imageSource.base.artworkId !== tile.artworkId) {
      throw new ProjectError('binding-unavailable', { slot: 'images', reason: 'source-publication', ...owner });
    }
    if (doc !== liveDoc && isConvertedImageSource(imageSource.base)) throw new ProjectError('changed');
    if (!imageBaseIsAvailable(item, imageSource.base)) {
      if (isConvertedImageSource(imageSource.base)) throw convertedImageRefusal(tile, index, 'converted-base-custody');
      throw new ProjectError('binding-unavailable', { slot: 'images', reason: 'selected-original', ...owner });
    }
    const photo = imageSource.photo;
    if (item.customArtUrl) {
      if (!photo || photo !== photoOriginals.get(item.customArtUrl) || photo.url !== item.customArtUrl || !photo.blob) {
        throw new ProjectError('binding-unavailable', { slot: 'images', reason: 'original-unavailable', ...owner });
      }
    } else if (photo !== null) {
      throw new ProjectError('binding-unavailable', { slot: 'images', reason: 'source-publication', ...owner });
    }
    const foreground = photo === null ? null : photo.blob;
    if (groups.has(tile.editGroupId) && groups.get(tile.editGroupId) !== foreground) {
      throw new ProjectError('binding-unavailable', { slot: 'images', reason: 'group-disagreement', ...owner });
    }
    groups.set(tile.editGroupId, foreground);
    tiles.push(Object.freeze({ ...owner, copyIds: Object.freeze([...tile.copyIds]),
      canonicalId: tile.canonicalId, artworkId: tile.artworkId, base: imageSource.base, entry }));
  }
  if (liveDoc !== deckDoc || revision !== projectLiveRevision() ||
      tiles.length !== tileOrder.length || groups.size !== groupOrder.length) throw new ProjectError('changed');
  const byEdit = groupOrder.map((editGroupId) => {
    const committed = committedArtGroups.get(editGroupId);
    if (committed) {
      if (groups.get(editGroupId) !== null) {
        throw new ProjectError('binding-unavailable', { slot: 'images', reason: 'group-disagreement', editGroupId });
      }
      return Object.freeze({ editGroupId, values: committed.values });
    }
    // The current legacy renderer uses normal cover and has no background layer.
    const values = defaultGroupImages();
    const blob = groups.get(editGroupId);
    values.foreground = blob ? Object.freeze({ origin: 'upload', blob }) : null;
    for (const mode of [values.normal, values.overframe]) {
      Object.freeze(mode.foreground);
      Object.freeze(mode.background);
      Object.freeze(mode);
    }
    return Object.freeze({ editGroupId, values: Object.freeze(values) });
  });
  return Object.freeze({ doc, revision, sourceRevision: projectSourceRevision(),
    tiles: Object.freeze(tiles), byEdit: Object.freeze(byEdit) });
}

// Image ownership is tied to the actual committed project inputs and accepted
// draw entries. Exclude only the publication's own pending/ready transition
// from its source stamp, so its transfer cannot invalidate itself.
function imageFrameIsCurrent(frame) {
  if (frame.doc !== deckDoc || quantityTransaction || quantityViewIncomplete ||
      state.deck.some(hasQuantityDraft) || historyBook.pending || historyProjection !== null ||
      historyProjectionFailed || !historyViewIsCurrent() || frame.tiles.length !== state.deck.length) return false;

  let sourceRowsCurrent = true;
  for (const [i, { tileId, entry }] of frame.tiles.entries()) {
    const item = tilesById.get(tileId);
    const { base, photo } = entry.imageSource;
    if (!item || item !== state.deck[i] || compositionRows.get(item) !== entry ||
        !compositionBindingIsCurrent(item, entry.binding) || !imageBaseIsAvailable(item, base) ||
        (photo !== null && (!photo || photoOriginals.get(item.customArtUrl) !== photo || !photo.blob))) return false;
    // A checked catalog base already verified the converted receipt in
    // imageBaseIsAvailable. The upload path verifies the foreground instead.
    if (!entry.row || (base.kind === 'uploaded' && isConvertedImageSource(base) && base.converted?.isCurrent() !== true)) {
      sourceRowsCurrent = false;
    }
  }
  return frame.sourceRevision === projectSourceStamp(sourceRowsCurrent);
}

function imageFailureIsCurrent(failure) {
  if (!failure) return false;
  if (failure.frame) return imageFrameIsCurrent(failure.frame);
  return failure.doc === deckDoc && failure.sourceRevision === projectSourceRevision() &&
    !quantityTransaction && !quantityViewIncomplete && !historyBook.pending && historyProjection === null &&
    !state.deck.some((item) => item.drawn || item.qualityRefreshing || photoOriginals.get(item.customArtUrl)?.pending);
}

// Cards may be showing the accepted draft while the full deck is checked.
// The preview accounts for visibility only. The editor still reads the
// published originals and checks each converted member's own draw below.
function editorTileDisplayed(item) {
  if (!item.canvas?.isConnected) return false;
  if (item.canvas.style.visibility !== 'hidden') return true;
  const held = editorRedrawPaints.get(item) ?? wordingRedrawPaints.get(item);
  return held?.doc === deckDoc && held.canvas === item.canvas && held.display.isConnected;
}

// Bulk Apply has no editor preview to show. Label the wait on the tile,
// leaving the real canvas and the failure/Retry presentation untouched.
function syncPendingArtwork() {
  const preparing = imagePreparation || liveFrontPreparation || state.deck.some((item) => item.drawn);
  for (const item of state.deck) {
    const pending = preparing && item.canvas?.isConnected && !editorTileDisplayed(item) && needsCheckedTilePaint(item) &&
      !item.drawFailure && !item.historyDrawFailed && !item.quality?.unavailable && !item.quality?.missingArtwork &&
      !item.cardEl.classList.contains('is-unavailable');
    if (!pending && item.artLoading) {
      item.artLoading.remove();
      item.artLoading = null;
    } else if (pending && !item.artLoading) {
      const label = document.createElement('span');
      label.className = 'proxy-art-loading';
      label.dataset.i18n = 'artStatusLoading';
      label.textContent = t(state.lang, 'artStatusLoading');
      item.canvas.after(label);
      item.artLoading = label;
    }
  }
}

// Shared edits need current custody for each converted member.
function convertedEditorPlacement(root, source) {
  const members = new Map();
  const reference = currentHistoryContext();
  for (const row of root.frame.tiles) {
    if (row.editGroupId !== source.editKey) continue;
    const { tileId, base } = row;
    const item = tilesById.get(tileId);
    if (!isConvertedImageSource(base) && selectedArtworkFence(item) !== 'converted') continue;
    const receipt = acceptedConvertedBaseOf(base);
    const tile = tileOf(root.frame.doc, tileId);
    if (!receipt || tile?.kind !== 'catalog' || tile.editGroupId !== row.editGroupId ||
        tile.canonicalId !== row.canonicalId || tile.artworkId !== row.artworkId ||
        !sameSourceValue(tile.copyIds, row.copyIds) || !sameSourceValue(tile.copyIds, receipt.copyIds)) return null;
    const owner = liveCheckedSourceOwner(tile, reference, state.watermark, state.assetMode);
    if (owner.item !== item || owner.entry !== row.entry || owner.converted !== receipt ||
        !owner.sourceReady || !owner.targetReady || item.drawn || item.qualityRefreshing ||
        !editorTileDisplayed(item)) return null;
    members.set(tileId, { base, item, canvas: owner.canvas, receipt });
  }
  if (!members.size) return undefined;
  const selected = members.get(source.tileId);
  if (!selected) return null;
  return Object.freeze({ members, attachment: selected.receipt.attachment,
    isCurrent: () => imagePublication === root && [...members.entries()].every(([tileId, member]) =>
      tilesById.get(tileId) === member.item && member.item.canvas === member.canvas &&
      editorTileDisplayed(member.item) && acceptedConvertedBaseOf(member.base) === member.receipt),
  });
}

// Expose a draft source only from the current complete C07 publication. A
// split edits through the still-committed source tile until its own commit.
function editorArtSource(item) {
  const split = pendingSplit?.item === item ? pendingSplit : null;
  if (split && (!splitSourceIsCurrent(split) || langRevision !== split.languageRevision ||
      historyBook.pending || historyBook.rowOf(split.sourceGroupId) !== split.historyRow ||
      (split.historyEpoch !== null && historyBook.sourceEpoch !== split.historyEpoch))) return null;
  const source = split ? split.source : item;
  const root = imagePublication;
  if (!source || tilesById.get(source.tileId) !== source || imageCleanup.size || !root ||
      root.publication.doc !== deckDoc || root.publication.operation !== root.operation ||
      !imageFrameIsCurrent(root.frame)) return null;
  try {
    const convertedPlacement = convertedEditorPlacement(root, source);
    if (convertedPlacement === null) return null;
    const token = root.publication.editorSource(source.tileId, source.editKey, { convertedPlacement });
    if (imagePublication !== root || !imageFrameIsCurrent(root.frame) || imageCleanup.size ||
        token.doc !== deckDoc || token.operation !== root.operation || token.tileId !== source.tileId ||
        token.editGroupId !== source.editKey || !sameSourceValue(token.copyIds, source.copyIds) ||
        (convertedPlacement && (token.kind !== 'converted-placement' || !convertedPlacement.isCurrent()))) return null;
    issuedArtSources.set(token, { item, source, root, split, convertedPlacement, request: editorRequest });
    return token;
  } catch {
    return null;
  }
}

// Return null while the same owner awaits publication, or undefined when it is stale.
function renewEditorArtSource(item, previous) {
  const issued = issuedArtSources.get(previous);
  if (!issued || issued.split || issued.item !== item || issued.request !== editorRequest ||
      previous.doc !== deckDoc || tilesById.get(previous.tileId) !== item || projectRollbackFailure) return;
  return editorArtSource(item);
}

// Import and language settlement wake the same coalesced publication check.
function resumeMarkedLiveQualification() {
  if (importing || refreshingRevision) return;
  const marked = imagePublication?.frame.tiles.some(({ base }) => isConvertedImageSource(base)) ||
    state.deck.some((item) => isConvertedImageSource(compositionRows.get(item)?.imageSource?.base));
  if (marked) scheduleImagePublication();
}

function scheduleImagePublication() {
  const cohort = markedLiveFrontCohort;
  if (cohort) {
    try {
      if (!markedLiveFrontCohortIsCurrent(cohort)) invalidMarkedLiveFrontCohorts.add(cohort);
    } catch {
      invalidMarkedLiveFrontCohorts.add(cohort);
    }
  }
  if (imagePublicationQueued) return;
  imagePublicationQueued = true;
  queueMicrotask(() => {
    imagePublicationQueued = false;
    try {
      retireStaleCatalogTextUpdate();
      revokeStaleConvertedArtworkActions();
      updateImagePublication();
      refreshCardEditArtSource();
    } catch (error) {
      console.warn('[Images] Publication unavailable:', error);
    } finally {
      pruneWordingRedrawPaints();
      pruneEditorRedrawPaints();
      syncPendingArtwork();
      refreshProjectArtworkPending?.();
      syncPdfExportControl();
    }
  });
}

function queueImageCleanup(release, affectsLive = true) {
  if (!imageCleanup.has(release)) {
    imageCleanup.set(release, affectsLive);
    if (affectsLive) imagePublicationEpoch++;
  }
}

function releaseImageOwner(release, affectsLive = true) {
  try {
    release();
    const changed = imageCleanup.get(release) === true;
    if (imageCleanup.delete(release) && changed) imagePublicationEpoch++;
  } catch (error) {
    // Preserve the precise failed owner's cleanup capability. Neither this
    // owner nor any candidate can be treated as a complete Save source yet.
    queueImageCleanup(release, affectsLive);
    console.warn('[Images] Original custody cleanup failed:', error);
  }
}

/** Retry only the already failed disposers, once. Do not begin another
 * preparation or retry a partial root rollback from a cleanup callback. */
function drainImageCleanup() {
  if (projectRollbackFailure || quantityTransaction || imagePreparation || liveFrontPreparation) return;
  for (const [release, affectsLive] of [...imageCleanup]) releaseImageOwner(release, affectsLive);
}

function discardImagePreparation(prepared, operation, affectsLive = true) {
  releaseImageOwner(() => {
    if (!prepared.discard(operation)) throw new Error('Prepared image owner could not be discarded');
  }, affectsLive);
}

/** Retire the old output receipts. A local tile with independently
 * current inputs can keep its accepted pixels while the new root qualifies. */
function retireImageReceipts(publication) {
  if (markedLiveFrontCohort?.publication === publication) retireMarkedLiveFrontCohort();
  const nextFrame = imagePublication?.frame;
  const nextEntries = new Set(nextFrame?.tiles.map(({ entry }) => entry));
  const sameInstance = nextFrame?.doc.instance === publication.frame.doc.instance;
  const nextMarked = sameInstance && nextFrame.tiles.some(({ base }) => isConvertedImageSource(base));
  for (const { entry, base } of publication.frame.tiles) {
    const receipt = entry.checkedFrontReceipt;
    if (receipt?.imageOperation !== publication.operation) continue;
    const paint = restoredConvertedPaints.get(base.converted);
    // A sibling redraw can retire the publication before its replacement
    // exists. Keep the watch for a still-current restored paint so that
    // preparing the next publication can check that tile's own JPEG.
    const liveTile = paint && !imagePublication && publication.frame.doc.instance === deckDoc.instance
      ? tilesById.get(receipt.front.tileId) : null;
    const keepRestoredPaint = liveTile && compositionRows.get(liveTile) === entry &&
      entry.imageSource?.base === base && liveTile.editKey === receipt.front.editGroupId &&
      sameSourceValue(liveTile.copyIds, receipt.front.copyIds) && liveTile.model === receipt.model &&
      liveTile.canvas === receipt.canvas && receipt.canvas.isConnected &&
      liveTile.painted === receipt.key && liveTile.paintedMode === receipt.assetMode &&
      receipt.assetMode === state.assetMode && receipt.key === paintKey(liveTile.model, state.watermark, state.assetMode);
    if ((nextEntries.has(entry) || keepRestoredPaint) && paint?.isCurrent === receipt.isTargetCurrent &&
        acceptedConvertedBaseOf(base)) continue;
    const canKeepDisplay = nextMarked ? !isConvertedImageSource(base) : base.kind === 'generated' && !receipt.qualification;
    const item = sameInstance && nextEntries.has(entry) && canKeepDisplay && tilesById.get(receipt.front.tileId);
    // Current pixels can stay on screen during marked qualification. The
    // output receipt and its target watch still retire with the old root.
    const keepPaint = item && compositionRows.get(item) === entry && compositionBindingIsCurrent(item, entry.binding) &&
      item.model === receipt.model && item.canvas === receipt.canvas && receipt.canvas.isConnected &&
      item.painted === receipt.key && receipt.key === paintKey(item.model, state.watermark, state.assetMode) &&
      receipt.assetMode === state.assetMode && sameSourceValue(item.copyIds, receipt.front.copyIds) &&
      (nextMarked ? entry.imageSource.base === base && item.editKey === receipt.front.editGroupId &&
        item.paintedMode === state.assetMode && !item.drawn && !item.qualityRefreshing &&
        !item.drawFailure && !item.historyDrawFailed && !item.quality?.unavailable && !item.quality?.missingArtwork &&
        receipt.canvas.style.visibility !== 'hidden' && receipt.isTargetCurrent()
        : (receipt.isPaintCurrent ?? receipt.isTargetCurrent)());
    retireCheckedFrontReceipt(entry, true, !keepPaint);
  }
}

function retireCheckedFrontReceipt(entry, affectsLive = true, hide = affectsLive) {
  const receipt = entry?.checkedFrontReceipt;
  if (!receipt) return;
  if (hide && (committedArtGroups.has(receipt.front.editGroupId) || usesEffectSyntax(receipt.model))) {
    receipt.canvas.style.visibility = 'hidden';
  }
  delete entry.checkedFrontReceipt;
  releaseImageOwner(receipt.releaseTarget, affectsLive);
}

function retireImagePublication() {
  if (!imagePublication) return;
  const previous = imagePublication;
  imagePublication = null;
  imagePublicationEpoch++;
  retireImageReceipts(previous);
  releaseImageOwner(() => previous.publication.release());
}

// A committed removal or source replacement can leave an obsolete root with
// no possible rollback to its owners. Incomplete draws alone do not retire it.
function retireUnreachableImagePublication() {
  if (!imagePublication || quantityTransaction) return;
  const { frame } = imagePublication;
  if (frame.doc.instance !== deckDoc.instance || frame.tiles.some(({ tileId, editGroupId, artworkId, entry }) => {
    const item = tilesById.get(tileId);
    return !item || item.editKey !== editGroupId || item.artworkId !== artworkId ||
      item.artIndex !== entry.binding.artIndex || item.customArtUrl !== entry.binding.customArtUrl ||
      (isConvertedImageSource(entry.imageSource?.base) && entry.imageSource.base.converted?.isCurrent() !== true);
  })) retireImagePublication();
}

function liveFrontFailureIsCurrent(failure) {
  return Boolean(failure && imagePublication &&
    failure.imageOperation === imagePublication.operation && imageFrameIsCurrent(imagePublication.frame) &&
    !failure.generations?.some(([id, generation]) => sourceGeneration(id) !== generation) &&
    (!failure.admission || (failure.admission.context === currentHistoryContext() &&
      failure.admission.expectations === historyExpectations)));
}

function imageFailureForDeck(error, doc, binding) {
  const tiles = checkedLiveProjectTiles(doc);
  const byTile = tiles.some(expectsConvertedSaveBase) || imageCleanup.size ? null : ordinaryFailuresByTile(error, tiles);
  return { ...binding, error, byTile, wholeDeck: !byTile };
}

function currentOrdinaryDisplayFailure() {
  if (liveFrontFailureIsCurrent(liveFrontFailure) && !liveFrontFailure.wholeDeck && liveFrontFailure.byTile) {
    return liveFrontFailure;
  }
  if (imageFailureIsCurrent(imagePublicationFailure) && !imagePublicationFailure.wholeDeck && imagePublicationFailure.byTile) {
    return imagePublicationFailure;
  }
  return null;
}

function ordinaryDisplayPaintIsCurrent(item) {
  const entry = compositionRows.get(item);
  const paint = ordinaryDisplayPaints.get(entry);
  const ctx = paint?.canvas.getContext('2d');
  return Boolean(ctx && paint && compositionBindingIsCurrent(item, entry.binding) && item.model === paint.model &&
    item.canvas === paint.canvas && paint.canvas.isConnected && paint.canvas.style.visibility !== 'hidden' &&
    paint.canvas.width === CARD_WIDTH && paint.canvas.height === CARD_HEIGHT &&
    !ctx.isContextLost?.() && !item.drawn && !item.drawFailure && !item.historyDrawFailed &&
    paint.key === item.painted && paint.key === paintKey(item.model, state.watermark, state.assetMode) &&
    sameSourceValue(item.copyIds, paint.copyIds) &&
    paint.generations.every(([id, generation]) => sourceGeneration(id) === generation));
}

// A scoped ordinary failure can leave a healthy tile awaiting its first
// checked paint. Reuse the same P07 custody and front composer on that tile's
// real copies. The private scope never acquires the live output root.
function recoverOrdinaryDisplay(failure) {
  if (failure !== currentOrdinaryDisplayFailure() || attemptedDisplayRecoveries.has(failure) ||
      ordinaryDisplayRecovery || projectRollbackFailure || quantityTransaction || quantityViewIncomplete ||
      imageCleanup.size || backPicking || historyBook.pending || historyProjection || historyProjectionFailed ||
      !historyPublicationIsCurrent() ||
      state.deck.some((item) => item.drawn || item.qualityRefreshing)) return;
  const liveDoc = deckDoc;
  const tiles = checkedLiveProjectTiles(liveDoc);
  if (tiles.some(expectsConvertedSaveBase)) return;
  const targets = tiles.filter(({ tileId }) => {
    const item = tilesById.get(tileId);
    return item?.canvas?.style.visibility === 'hidden' && needsCheckedTilePaint(item) && !failure.byTile.has(tileId);
  });
  attemptedDisplayRecoveries.add(failure);
  if (!targets.length) return;
  const controller = new AbortController();
  const sourceRevision = projectSourceRevision();
  const recovery = { controller, isCurrent: () => ordinaryDisplayRecovery === recovery &&
    !controller.signal.aborted && liveDoc === deckDoc && sourceRevision === projectSourceRevision() &&
    failure === currentOrdinaryDisplayFailure() && !imageCleanup.size && !backPicking &&
    !projectRollbackFailure && !quantityTransaction && !quantityViewIncomplete };
  ordinaryDisplayRecovery = recovery;
  void qualifyOrdinaryDisplay(recovery, liveDoc, targets, failure);
}

async function qualifyOrdinaryDisplay(recovery, liveDoc, tiles, failure) {
  const { controller, isCurrent } = recovery;
  const { signal } = controller;
  const assetMode = state.assetMode;
  const view = immutablePdfValue(cardView());
  const back = Object.freeze({ ...state.back });
  const context = currentHistoryContext();
  const expectations = historyExpectations;
  try {
    for (const liveTile of tiles) {
      if (!isCurrent()) return;
      const owner = liveCheckedSourceOwner(liveTile, context, view.watermark, assetMode);
      const { tileId, editGroupId } = liveTile;
      if (!owner.sourceReady || !owner.targetReady) {
        failure.byTile.set(tileId, unavailableFrontOwner(owner));
        showCheckedFrontFailure();
        continue;
      }
      const doc = restoreDeck({ version: liveDoc.version,
        copies: liveDoc.copies.filter((copy) => copy.tileId === tileId).map((copy) => ({ ...copy, artLinkId: null })),
        editGroups: { [editGroupId]: liveDoc.editGroups[editGroupId] },
      }, { instance: liveDoc.instance });
      const operation = Object.freeze({});
      const current = () => isCurrent() && compositionRows.get(owner.item) === owner.entry &&
        compositionBindingIsCurrent(owner.item, owner.entry.binding) &&
        owner.item.editKey === editGroupId && sameSourceValue(owner.item.copyIds, liveTile.copyIds) &&
        owner.item.canvas === owner.canvas && owner.canvas.isConnected && owner.item.model === owner.model &&
        owner.item.painted === owner.preliminaryKey && !owner.item.drawn && !owner.item.drawFailure &&
        !owner.item.historyDrawFailed && assetMode === state.assetMode && sameSourceValue(view, cardView()) &&
        context === currentHistoryContext() && expectations === historyExpectations;
      let imageOwner = null;
      try {
        const frame = captureProjectImageSources(doc, projectLiveRevision(), liveDoc);
        imageOwner = await prepareImageFrame(frame, operation, signal, (offered, token, attemptSignal) =>
          offered === doc && token === operation && attemptSignal === signal && current());
        if (!current()) continue;
        const artCapture = captureImageRows(imageOwner, imageOwner.capture());
        if (artCapture.convertedCatalogRows) throw new ProjectError('changed');
        const tile = tilesOf(doc)[0];
        const catalogContext = owner.live || owner.unresolved ? context : null;
        await prepareLiveCheckedFronts({ publication: { frame, operation }, owners: [{ ...owner, tile }],
          controller, assetMode, view, back, catalogContext, catalogExpectations: catalogContext ? expectations : null,
          isCurrent: current, display: { artCapture, liveDoc } });
      } catch (error) {
        if (!current() || ['changed', 'cancelled'].includes(error?.code)) continue;
        const displayError = liveFrontProjectError(error, liveTile, error instanceof ArtSourceError);
        failure.byTile.set(tileId, displayError);
        showCheckedFrontFailure();
      } finally {
        if (imageOwner) releaseImageOwner(() => imageOwner.release());
      }
    }
  } catch (error) {
    console.warn('[Images] Checked display recovery failed:', error);
  } finally {
    if (ordinaryDisplayRecovery === recovery) ordinaryDisplayRecovery = null;
    scheduleImagePublication();
    refreshPrintPreview();
  }
}

function updateImagePublication() {
  if (ordinaryDisplayRecovery) {
    if (!ordinaryDisplayRecovery.isCurrent()) ordinaryDisplayRecovery.controller.abort();
    return;
  }
  if (projectRollbackFailure) return;
  if (markedLiveFrontCohort && !markedLiveFrontCohortIsCurrent(markedLiveFrontCohort)) {
    retireMarkedLiveFrontCohort();
  }
  if (liveFrontPreparation) {
    if (!liveFrontPreparation.isCurrent()) liveFrontPreparation.controller.abort();
    return;
  }
  if (liveFrontFailure && !liveFrontFailureIsCurrent(liveFrontFailure)) liveFrontFailure = null;
  if (imagePreparation) {
    if (!imageFrameIsCurrent(imagePreparation.frame)) imagePreparation.controller.abort();
    return; // finish/discard the old private operation before starting another
  }
  if (imagePublicationFailure && !imageFailureIsCurrent(imagePublicationFailure)) imagePublicationFailure = null;
  drainImageCleanup();
  if (deckDoc.copies.length === 0) {
    retireImagePublication();
    imagePublicationFailure = null;
    return;
  }
  if (imageCleanup.size || pendingRerender || historyProjection || state.deck.some((item) => item.drawn || item.qualityRefreshing)) {
    // Settings can queue publication before their redraw has started. The
    // redraw and history projection wake publication again when they settle.
    retireUnreachableImagePublication();
    return;
  }
  if (imagePublication && imageFrameIsCurrent(imagePublication.frame)) {
    updateLiveCheckedFronts(imagePublication);
    return;
  }
  if (imageFailureIsCurrent(imagePublicationFailure)) {
    recoverOrdinaryDisplay(imagePublicationFailure);
    return;
  }
  let frame;
  try {
    frame = captureProjectImageSources(deckDoc, projectLiveRevision());
  } catch (error) {
    // A newly committed deck can be waiting for its draws or local photos.
    // The ordinary view remains usable; Save identifies the missing owner.
    if (!(error instanceof ProjectError)) console.warn('[Images] Source frame unavailable:', error);
    if (state.deck.some((item) => needsCheckedTilePaint(item))) {
      const failure = imageFailureForDeck(error, deckDoc, { doc: deckDoc, sourceRevision: projectSourceRevision() });
      if (imageFailureIsCurrent(failure)) {
        imagePublicationFailure = failure;
        imagePublicationEpoch++;
        showCheckedFrontFailure();
      }
    }
    retireUnreachableImagePublication();
    if (imageFailureIsCurrent(imagePublicationFailure)) recoverOrdinaryDisplay(imagePublicationFailure);
    return;
  }
  if (!imageFrameIsCurrent(frame)) {
    retireUnreachableImagePublication();
    return;
  }
  const attempt = { frame, operation: Object.freeze({}), controller: new AbortController() };
  imagePublicationFailure = null;
  imagePreparation = attempt;
  imagePublicationEpoch++;
  attempt.done = prepareImagePublication(attempt);
}

async function prepareImageFrame(frame, operation, signal, current) {
  const frameTiles = new Map(frame.tiles.map((row) => [row.tileId, row]));
  const groups = new Map(frame.byEdit.map(({ editGroupId, values }) => [editGroupId, values]));
  let prepared = null;
  let transferred = null;
  try {
    prepared = await prepareLiveDocumentArt(frame.doc, {
      operation, signal, isCurrent: current,
      baseOf: (tile) => {
        const row = frameTiles.get(tile.tileId);
        const base = row?.base;
        if (base?.kind !== 'catalog') return base;
        if (isConvertedImageSource(base)) {
          const retained = acceptedConvertedBaseOf(base);
          const isCurrent = (sweep) => current(frame.doc, operation, signal, sweep) &&
            retained !== null && acceptedConvertedBaseOf(base) === retained;
          if (!isCurrent() || tile.kind !== 'catalog' || row.editGroupId !== tile.editGroupId ||
              row.canonicalId !== tile.canonicalId || row.artworkId !== tile.artworkId ||
              !sameSourceValue(row.copyIds, tile.copyIds) || !sameSourceValue(retained.copyIds, tile.copyIds)) {
            throw new ProjectError('binding-unavailable', { slot: 'images', reason: 'converted-base-owner',
              tileId: tile.tileId, editGroupId: tile.editGroupId, copyIds: tile.copyIds });
          }
          const { pictureOrigin, ...input } = base;
          return Object.freeze({ ...input, converted: Object.freeze({
            provenance: CONVERTED_CATALOG_PROVENANCE, doc: frame.doc, operation, signal,
            tileId: tile.tileId, editGroupId: tile.editGroupId, copyIds: row.copyIds,
            canonicalId: tile.canonicalId, artworkId: tile.artworkId, address: base.address,
            attachment: retained.attachment, isCurrent,
            copyBytes: () => isCurrent() ? retained.copyBytes() : null,
          }) });
        }
        // P07 receives this tile's own byte copy, independently of other
        // tiles that chose the same address and of renderer/cache retirement.
        const original = genuineCatalogOriginalOf(base);
        if (!original) {
          throw new ProjectError('binding-unavailable', { slot: 'images', reason: 'selected-original',
            tileId: tile.tileId, editGroupId: tile.editGroupId });
        }
        const { pictureOrigin, original: _original, stageOriginal, ...source } = base;
        if (tile.kind === 'catalog' && tile.canonicalId === null) {
          const item = tilesById.get(tile.tileId);
          const serviceId = item && unresolvedCatalogServiceId(item);
          if (!serviceId || !current(frame.doc, operation, signal) ||
              row.entry.binding.card !== item.cardJson || String(source.cardJson.id) !== serviceId ||
              source.selectedId !== tile.artworkId ||
              !sameSourceValue(tile.copyIds, item.copyIds)) {
            throw new ProjectError('binding-unavailable', { slot: 'images', reason: 'selected-original',
              tileId: tile.tileId, editGroupId: tile.editGroupId });
          }
          const owner = { doc: frame.doc, operation, signal,
            tileId: tile.tileId, editGroupId: tile.editGroupId, copyIds: Object.freeze([...tile.copyIds]),
            kind: tile.kind, canonicalId: tile.canonicalId,
            serviceCardId: serviceId, cardJson: source.cardJson, selectedId: source.selectedId };
          if (stageOriginal) {
            const archive = currentUnresolvedArchiveSource(item);
            if (!archive || archive.stageOriginal !== stageOriginal || archive.originalRow.id !== original.id ||
                archive.cardJson !== source.cardJson) {
              throw new ProjectError('binding-unavailable', { slot: 'images', reason: 'selected-original',
                tileId: tile.tileId, editGroupId: tile.editGroupId });
            }
            source.unresolvedArchiveSource = Object.freeze({ ...owner, stageOriginal,
              isCurrent: () => current(frame.doc, operation, signal) && currentUnresolvedArchiveSource(item) === archive });
          } else {
            if (item.restoredSource?.offlineCatalog || source.address !== original.selectedAddress) {
              throw new ProjectError('binding-unavailable', { slot: 'images', reason: 'selected-original',
                tileId: tile.tileId, editGroupId: tile.editGroupId });
            }
            // This receipt belongs to an actual current service draw.
            source.unresolvedSource = Object.freeze({ ...owner, address: source.address,
              attachmentId: original.id, mime: original.mime, byteLength: original.byteLength,
              widthPx: original.widthPx, heightPx: original.heightPx, responseAddress: original.responseAddress,
              isCurrent: () => current(frame.doc, operation, signal) && unresolvedCatalogServiceId(item) === serviceId });
          }
        }
        const bytes = original.copyBytes();
        if (!(bytes instanceof Uint8Array) || bytes.byteLength !== original.byteLength ||
            !current(frame.doc, operation, signal) || genuineCatalogOriginalOf(base) !== original) {
          throw new ProjectError('binding-unavailable', { slot: 'images', reason: 'original-custody',
            tileId: tile.tileId, editGroupId: tile.editGroupId });
        }
        const retained = committedArtGroups.get(tile.editGroupId)?.bases.get(tile.tileId);
        if (retained && retained.artworkId === tile.artworkId) {
          if (Object.hasOwn(retained, 'provenance') || original.id !== retained.attachmentId ||
              bytes.byteLength !== retained.bytes.byteLength ||
              bytes.some((byte, i) => byte !== retained.bytes[i])) {
            throw new ProjectError('binding-unavailable', { slot: 'images', reason: 'selected-original',
              tileId: tile.tileId, editGroupId: tile.editGroupId });
          }
          return { ...source, bytes: new Uint8Array(retained.bytes) };
        }
        return { ...source, bytes };
      },
      groupOf: (editGroupId) => groups.get(editGroupId),
      acceptsBlank: (tile) => {
        const base = frameTiles.get(tile.tileId)?.base;
        const item = tilesById.get(tile.tileId);
        return Boolean(item && base?.kind === 'uploaded' && imageBaseIsAvailable(item, base));
      },
    });
    if (!current(frame.doc, operation, signal)) {
      const stale = prepared;
      prepared = null;
      discardImagePreparation(stale, operation);
      throw new ProjectError('changed');
    }
    transferred = prepared.transfer(operation);
    prepared = null;
    if (frame.byEdit.some(({ editGroupId }) => committedArtGroups.has(editGroupId))) {
      const { record, originals } = transferred.capture();
      for (const row of record.byEdit) {
        const committed = committedArtGroups.get(row.editGroupId);
        if (committed && !sameGroupImages(row, committed.group)) {
          throw new ProjectError('binding-unavailable', { slot: 'images', reason: 'group-disagreement',
            editGroupId: row.editGroupId });
        }
      }
      for (const [i, row] of record.byTile.entries()) {
        const tile = frame.tiles[i];
        if (tile?.tileId !== row.tileId) throw new ProjectError('changed');
        const retained = committedArtGroups.get(tile.editGroupId)?.bases.get(row.tileId);
        if (!retained || retained.artworkId !== tile.artworkId) continue;
        const bytes = row.base && originals.get(row.base.attachmentId);
        if (row.base?.attachmentId !== retained.attachmentId || !bytes ||
            Object.hasOwn(row.base, 'provenance') !== Object.hasOwn(retained, 'provenance') ||
            row.base.provenance !== retained.provenance ||
            bytes.byteLength !== retained.bytes.byteLength || bytes.some((byte, i) => byte !== retained.bytes[i])) {
          throw new ProjectError('binding-unavailable', { slot: 'images', reason: 'selected-original',
            tileId: row.tileId, editGroupId: tile.editGroupId });
        }
      }
    }
    const catalogTiles = frame.tiles.filter(({ base }) => base.kind === 'catalog');
    if (catalogTiles.length) {
      // Compare P07's independently checked custody with each actual
      // accepted descriptor before any live image publication changes.
      const lease = transferred.lease();
      try {
        for (const { tileId, editGroupId, base } of catalogTiles) {
          const descriptor = isConvertedImageSource(base) ? acceptedConvertedBaseOf(base)?.attachment : genuineCatalogOriginalOf(base);
          if (!descriptor || !sameImageDescriptor(lease.rowOf(descriptor.id), descriptor)) {
            throw new ProjectError('binding-unavailable', { slot: 'images', tileId, editGroupId,
              reason: isConvertedImageSource(base) ? 'converted-base-custody' : 'original-custody' });
          }
        }
      } finally {
        releaseImageOwner(() => lease.release());
      }
    }
    if (!current(frame.doc, operation, signal) || imageCleanup.size) throw new ProjectError('changed');
    return transferred;
  } catch (error) {
    if (prepared) discardImagePreparation(prepared, operation);
    if (transferred) {
      const discarded = transferred;
      releaseImageOwner(() => discarded.release());
    }
    if (typeof error?.retryCleanup === 'function') queueImageCleanup(() => error.retryCleanup());
    throw error;
  }
}

async function prepareImagePublication(attempt) {
  const { frame, operation, controller } = attempt;
  const signal = controller.signal;
  // A fresh private token groups the editor's synchronous source assertions.
  // The first and final frame checks stay complete. Each nested assertion
  // still checks ownership, cancellation and its own retained source.
  const checkedSweeps = new WeakSet();
  const current = (doc, ownerOperation, ownerSignal, sweep) => {
    if (doc !== frame.doc || ownerOperation !== operation || ownerSignal !== signal ||
        signal.aborted || deckDoc !== frame.doc) return false;
    const grouped = sweep?.active === true;
    if (!(grouped && checkedSweeps.has(sweep)) && !imageFrameIsCurrent(frame)) return false;
    if (imagePreparation !== attempt && imagePublication?.operation !== operation) return false;
    if (grouped) checkedSweeps.add(sweep);
    return true;
  };
  let transferred = null;
  try {
    transferred = await prepareImageFrame(frame, operation, signal, current);
    if (!current(frame.doc, operation, signal) || imageCleanup.size) throw new ProjectError('changed');
    const previous = imagePublication;
    imagePublication = { frame, operation, publication: transferred };
    transferred = null;
    cutoutBulk?.deckChanged();
    if (previous) {
      retireImageReceipts(previous);
      releaseImageOwner(() => previous.publication.release());
    }
  } catch (error) {
    if (transferred) {
      const discarded = transferred;
      releaseImageOwner(() => discarded.release());
    }
    if (current(frame.doc, operation, signal)) {
      imagePublicationFailure = imageFailureForDeck(error, frame.doc, { frame });
      retireUnreachableImagePublication();
      showCheckedFrontFailure();
    }
  } finally {
    if (imagePreparation === attempt) imagePreparation = null;
    imagePublicationEpoch++;
    scheduleImagePublication();
  }
}

function matchesConvertedImageRow(tile, row, receipt, originals, retained) {
  if (!retained) return false;
  const { attachment } = retained;
  return Boolean(row?.tileId === tile.tileId && row.base && Object.hasOwn(row.base, 'provenance') &&
    row.base.provenance === CONVERTED_CATALOG_PROVENANCE && row.base.artworkId === tile.artworkId &&
    row.base.attachmentId === attachment.id && receipt && Object.isFrozen(receipt) &&
    receipt.tileId === tile.tileId && receipt.editGroupId === tile.editGroupId &&
    receipt.canonicalId === tile.canonicalId && receipt.artworkId === tile.artworkId &&
    Array.isArray(receipt.copyIds) && Object.isFrozen(receipt.copyIds) && sameSourceValue(receipt.copyIds, tile.copyIds) &&
    receipt.provenance === row.base.provenance && Object.isFrozen(receipt.attachment) &&
    sameImageDescriptor(receipt.attachment, attachment) && retained.matchesBytes(originals.get(attachment.id)));
}

function indexImageRows(rows) {
  if (!Array.isArray(rows)) return null;
  const ids = Array.from(rows, (row) => row?.tileId);
  const byTile = new Map();
  for (const [index, row] of rows.entries()) {
    if (typeof row?.tileId !== 'string') continue;
    byTile.set(row.tileId, byTile.has(row.tileId) ? null : { row, index });
  }
  return { ids, byTile, identified: ids.every((id) => typeof id === 'string') };
}

// Diagnose by unique identity. Validate the ordered lists independently of
// that diagnosis so rearranged but otherwise valid rows still refuse.
function markedSaveRowIssues(frame, captured) {
  const rows = captured.record?.byTile;
  const receipts = captured.convertedCatalogRows;
  const imageIndex = indexImageRows(rows);
  const receiptIndex = Object.isFrozen(receipts) ? indexImageRows(receipts) : null;
  const originals = captured.originals instanceof Map ? captured.originals : null;
  const expectedTiles = frame.tiles.map(({ tileId }) => tileId);
  const expectedConverted = frame.tiles.filter(({ base }) => isConvertedImageSource(base)).map(({ tileId }) => tileId);
  const matchingOrder = (index, expected) => index?.identified &&
    sameSourceValue(index.ids, expected.filter((tileId) => index.byTile.has(tileId)));
  const shared = [];
  if (!matchingOrder(imageIndex, expectedTiles)) {
    shared.push({ code: 'binding-unavailable', slot: 'images', reason: 'image-row-order', path: 'data.byTile' });
  }
  if (!matchingOrder(receiptIndex, expectedConverted)) {
    const reordered = receiptIndex?.identified && receiptIndex.ids.length === expectedConverted.length &&
      expectedConverted.every((id) => receiptIndex.byTile.get(id));
    shared.push({ code: 'slot', slot: 'images', reason: reordered ? 'converted-base-order' : 'converted-base-coverage',
      path: 'data.byTile' });
  }
  if (!originals) shared.push({ code: 'binding-unavailable', slot: 'images', reason: 'original-custody' });
  const issues = [];
  let missingOrdinaryRow = false;
  for (const tile of frame.tiles) {
    const { tileId, base } = tile;
    const capturedImage = imageIndex?.byTile.get(tileId);
    const row = capturedImage?.row;
    const imageRowIndex = capturedImage?.index ?? null;
    if (isConvertedImageSource(base)) {
      const receipt = receiptIndex?.byTile.get(tileId)?.row;
      if ((imageIndex?.identified && !imageIndex.byTile.has(tileId)) ||
          (receiptIndex?.identified && !receiptIndex.byTile.has(tileId))) {
        issues.push(markedSaveBaseIssue(tile, imageRowIndex, 'converted-base-coverage', 'slot'));
      } else if (row && receipt && originals &&
          !matchesConvertedImageRow(tile, row, receipt, originals, acceptedConvertedBaseOf(base))) {
        issues.push(markedSaveBaseIssue(tile, imageRowIndex, 'converted-base-custody', 'slot'));
      }
      continue;
    }
    if (imageIndex?.identified && !imageIndex.byTile.has(tileId)) missingOrdinaryRow = true;
    if (!row) continue;
    const strayMarker = row.base && Object.hasOwn(row.base, 'provenance');
    if (strayMarker) {
      issues.push(markedSaveBaseIssue(tile, imageRowIndex, 'converted-base-marker', 'slot'));
    }
    if (base.kind !== 'catalog' || !originals) continue;
    const original = genuineCatalogOriginalOf(base);
    const sameOriginal = original && row.base?.artworkId === tile.artworkId && row.base?.attachmentId === original.id;
    // A bad marker cannot establish custody. Check bytes independently only for the exact original.
    if (strayMarker && !sameOriginal) continue;
    const bytes = sameOriginal ? originals.get(original.id) : null;
    if (!sameOriginal || !(bytes instanceof Uint8Array) || bytes.byteLength !== original.byteLength) {
      issues.push(markedSaveBaseIssue(tile, imageRowIndex, 'original-custody'));
    }
  }
  if (missingOrdinaryRow && !shared.some(({ reason }) => reason === 'image-row-order')) {
    shared.push({ code: 'binding-unavailable', slot: 'images', reason: 'source-publication', path: 'data.byTile' });
  }
  return [...issues, ...shared];
}

function captureProjectImages(doc, revision, refusalEvidence = null, { forPdf = false } = {}) {
  const frame = captureProjectImageSources(doc, revision);
  const publication = imagePublication;
  if (imageCleanup.size || !publication || !imageFrameIsCurrent(publication.frame)) {
    const error = imageFailureIsCurrent(imagePublicationFailure) ? imagePublicationFailure.error : null;
    throw imageCaptureFailure(frame, error, refusalEvidence ? undefined : frame.tiles[0]);
  }
  try {
    const captured = forPdf ? publication.publication.capture({ forPdf }) : publication.publication.capture();
    const pictures = forPdf ? pdfPictureOwners(captured.plan) : null;
    if (pictures && (pictures.size !== captured.originals.size ||
        [...pictures.keys()].some((id) => !captured.originals.has(id)))) {
      throw new ProjectError('binding-unavailable', { slot: 'images', reason: 'original-custody' });
    }
    const receipts = captured.convertedCatalogRows;
    const expected = frame.tiles.filter(({ base }) => isConvertedImageSource(base));
    if (refusalEvidence && expected.length) {
      const issues = markedSaveRowIssues(frame, captured);
      if (publication !== imagePublication || revision !== projectLiveRevision() || !imageFrameIsCurrent(publication.frame)) {
        throw new ProjectError('changed');
      }
      if (issues.length) throw new ProjectError('unsupported', { issues });
      return { record: captured.record, originals: captured.originals,
        convertedCatalogSources: Object.freeze({ instance: doc.instance, revision, rows: receipts }) };
    }
    if (expected.length ? !Array.isArray(receipts) || !Object.isFrozen(receipts) || receipts.length !== expected.length
      : receipts !== undefined) {
      const first = expected[0];
      if (first) throw convertedImageRefusal(first, frame.tiles.indexOf(first), 'converted-base-coverage');
      throw new ProjectError('binding-unavailable', { slot: 'images', reason: 'converted-base-coverage' });
    }
    let convertedIndex = 0;
    for (const [i, tile] of frame.tiles.entries()) {
      const { tileId, editGroupId, base } = tile;
      const row = captured.record.byTile[i];
      const marked = row?.base && Object.hasOwn(row.base, 'provenance');
      if (isConvertedImageSource(base)) {
        const receipt = receipts[convertedIndex++];
        const retained = acceptedConvertedBaseOf(base);
        if (!retained) throw convertedImageRefusal(tile, i, 'converted-base-custody');
        const attachment = retained.attachment;
        if (row?.tileId !== tileId || !marked || row.base.provenance !== CONVERTED_CATALOG_PROVENANCE ||
            row.base.artworkId !== tile.artworkId || row.base.attachmentId !== attachment.id ||
            !receipt || !Object.isFrozen(receipt) || receipt.tileId !== tileId || receipt.editGroupId !== editGroupId ||
            receipt.canonicalId !== tile.canonicalId || receipt.artworkId !== tile.artworkId ||
            !Array.isArray(receipt.copyIds) || !Object.isFrozen(receipt.copyIds) || !sameSourceValue(receipt.copyIds, tile.copyIds) ||
            receipt.provenance !== row.base.provenance || !Object.isFrozen(receipt.attachment) ||
            !sameImageDescriptor(receipt.attachment, attachment) ||
            ((!pictures || pictures.has(attachment.id)) && !retained.matchesBytes(captured.originals.get(attachment.id)))) {
          throw convertedImageRefusal(tile, i, 'converted-base-custody');
        }
      } else if (marked) {
        throw convertedImageRefusal(tile, i, 'converted-base-marker');
      } else if (base.kind === 'catalog') {
        const original = genuineCatalogOriginalOf(base);
        if (!original || row?.tileId !== tileId || row.base?.attachmentId !== original.id ||
            ((!pictures || pictures.has(original.id)) && captured.originals.get(original.id)?.byteLength !== original.byteLength)) {
          throw new ProjectError('binding-unavailable', { slot: 'images', reason: 'original-custody', tileId, editGroupId });
        }
      }
    }
    if (publication !== imagePublication || revision !== projectLiveRevision() || !imageFrameIsCurrent(publication.frame)) {
      throw new ProjectError('changed');
    }
    return { record: captured.record, originals: captured.originals,
      ...(forPdf ? { rows: captured.rows } : {}),
      ...(receipts ? { convertedCatalogSources: Object.freeze({ instance: doc.instance, revision, rows: receipts }) } : {}) };
  } catch (error) {
    if (forPdf && error instanceof ArtStateError && error.details.reason === 'pdf-picture-unavailable') {
      throw new ProjectError('binding-unavailable', { slot: 'images', ...error.details });
    }
    if (error instanceof ProjectError && ['changed', 'unsupported', 'cancelled'].includes(error.code)) throw error;
    throw imageCaptureFailure(frame, error);
  }
}

function imageCaptureFailure(frame, error, fallback) {
  const reason = error?.details?.reason;
  const tileId = error?.details?.tileId;
  if (typeof reason === 'string' && reason.startsWith('converted-base-')) {
    const index = frame.tiles.findIndex((tile) => tile.tileId === tileId && isConvertedImageSource(tile.base));
    if (index !== -1) return convertedImageRefusal(frame.tiles[index], index, reason);
  }
  return new ProjectError('binding-unavailable', { slot: 'images', reason: reason ?? 'source-publication',
    tileId: tileId ?? fallback?.tileId, editGroupId: error?.details?.editGroupId ?? fallback?.editGroupId });
}

/** An independent P07 reader supplies the metadata of the exact originals
 * captured for the same committed image frame. */
function captureImageRows(publication, record) {
  const lease = publication.lease();
  try {
    return { ...record, rows: immutablePdfValue([...record.originals.keys()].map((id) => lease.rowOf(id))) };
  } finally {
    releaseImageOwner(() => lease.release());
  }
}

function captureProjectImagesWithRows(doc, revision, { forPdf = false } = {}) {
  const captured = captureProjectImages(doc, revision, null, { forPdf });
  if (forPdf) return captured;
  const publication = imagePublication;
  const withRows = captureImageRows(publication.publication, captured);
  if (imageCleanup.size) throw new ProjectError('binding-unavailable', { slot: 'images', reason: 'cleanup' });
  if (publication !== imagePublication || revision !== projectLiveRevision() || !imageFrameIsCurrent(publication.frame)) {
    throw new ProjectError('changed');
  }
  return withRows;
}

function captureBackOriginal(back) {
  return back.original && back.original.bytes instanceof Uint8Array &&
    back.customFile instanceof Blob && back.customFile.size === back.original.bytes.byteLength &&
    back.customImage?.naturalWidth > 0 && back.customImage?.naturalHeight > 0
    ? { id: back.original.id, bytes: new Uint8Array(back.original.bytes),
      widthPx: back.customImage.naturalWidth, heightPx: back.customImage.naturalHeight } : null;
}

function watchCheckedTarget(canvas, owner, onInvalidated) {
  const ctx = canvas.getContext('2d');
  if (!ctx || canvas.width !== CARD_WIDTH || canvas.height !== CARD_HEIGHT) {
    throw new ProjectError('binding-unavailable', { slot: 'requires', reason: 'front-target', ...owner });
  }
  const watch = { canvas, ctx, lost: false, events: new Set(), closed: false };
  watch.invalidate = () => {
    watch.lost = true;
    onInvalidated?.();
  };
  watch.isCurrent = () => !watch.closed && !watch.lost && !ctx.isContextLost?.() &&
    canvas.width === CARD_WIDTH && canvas.height === CARD_HEIGHT;
  watch.release = () => {
    watch.closed = true;
    for (const event of watch.events) {
      canvas.removeEventListener(event, watch.invalidate);
      watch.events.delete(event);
    }
  };
  try {
    for (const event of ['contextlost', 'contextrestored']) {
      canvas.addEventListener(event, watch.invalidate);
      watch.events.add(event);
    }
  } catch (error) {
    releaseImageOwner(watch.release);
    throw error;
  }
  return watch;
}

/** A persistent receipt keeps the native target and scalar source generation
 * stamps. Its closure does not keep the preparation or image frame alive. */
function checkedTargetCurrent(watch, generations, referenceContext = null) {
  return () => watch.isCurrent() && generations.every(([id, generation]) => sourceGeneration(id) === generation) &&
    (referenceContext === null || currentHistoryContext() === referenceContext);
}

// Open and PDF recovery share the reviewed material owners. Keep the new
// recovery routes closed until the generated authority and joint review settle.
const ENABLE_CHECKED_QUALITY_RECOVERY = true;

/** A recovered view uses the same actual retained bytes and ordered owners.
 * Its selected material exposes only the identities P04 approved for display;
 * the view policy is never a persisted preference or a PDF approval. */
async function prepareCheckedQualityView(material, assetMode, signal) {
  material.assertCurrent();
  const recovery = await prepareCheckedRestoreRecovery(material, assetMode, signal);
  recovery.assertCurrent();
  if (recovery.kind !== 'ready' || recovery.requested !== assetMode) {
    const issue = recovery.issues?.[0];
    throw new ProjectError('binding-unavailable', { slot: 'requires', reason: 'restore-quality-unavailable',
      id: issue?.assetId, copyIds: issue?.copyIds, failures: issue?.failures });
  }
  const entries = recovery.entries;
  const recipe = entries.find(({ kind, id }) => kind === 'render' && id === 'name-recipes');
  const nameRecipeMaterial = recipe ? (material.nameRecipeMaterial ?? Object.freeze({
    data: immutablePdfValue(parseStrictJson(material.copyBytes(recipe))), sha256: recipe.sha256,
  })) : null;
  if (recipe && (nameRecipeMaterial.sha256 !== recipe.sha256 || !nameRecipeProviderMatches(nameRecipeMaterial))) {
    throw new ProjectError('binding-unavailable', { slot: 'requires', reason: 'name-recipes', id: recipe.id });
  }
  const assertCurrent = () => {
    recovery.assertCurrent();
    material.assertCurrent();
  };
  assertCurrent();
  const selected = Object.freeze({ fronts: material.fronts, requirements: material.requirements, art: material.art,
    entries, policy: recovery.policy, declarationSha256: material.declarationSha256,
    nameRecipeMaterial, assertCurrent,
    copyBytes(identity) {
      assertCurrent();
      if (!entries.includes(identity)) throw new ProjectError('binding-unavailable', { slot: 'requires', reason: 'material-identity' });
      return material.copyBytes(identity);
    },
    copyOriginal(id) { assertCurrent(); return material.copyOriginal(id); },
    copyCatalogBase(row, front, provenance) { assertCurrent(); return material.copyCatalogBase(row, front, provenance); },
    release() { material.release(); },
  });
  return Object.freeze({ material: selected, recovery });
}

function checkedFrontResult(layer, front, assetMode, standardSources = null) {
  const sources = new Map([...front.front.imageEntries, ...front.front.titleSharedEntries,
    ...front.ordinary.sourceEntries.map(({ assetId }) => ({ assetId, role: 'font' }))].map(({ assetId, role }) => [assetId, role]));
  const results = layer.sourceResults;
  if (!Array.isArray(results) || !Object.isFrozen(results) || results.length !== sources.size ||
      [...results].some((result) => !result || !Object.isFrozen(result) || !sources.has(result.assetId) ||
        result.drawn !== variantFor(result.assetId, standardSources?.has(result.assetId) ? ASSET_MODE_STANDARD : assetMode) ||
        !Array.isArray(result.failures) || result.failures.length) ||
      new Set(results.map(({ assetId }) => assetId)).size !== sources.size) {
    throw new ProjectError('binding-unavailable', { slot: 'requires', reason: 'front-result',
      tileId: front.tileId, editGroupId: front.editGroupId, copyIds: front.copyIds });
  }
  const quality = results.map((result) => ({ ...result, role: sources.get(result.assetId),
    ...(standardSources?.has(result.assetId)
      ? { requested: assetMode, failures: [{ variant: ASSET_MODE_LOSSLESS, reason: 'missing' }] } : {}),
  }));
  return { results, quality };
}

// Only the paint-key comparison is reusable. Receipt ownership, source
// generations and the target watch still take the normal currentness path.
const checkedReceiptPaintOptions = new WeakMap();

function checkedReceiptPaintKeyMatches(receipt, paintOptionsKey) {
  const { model, key } = receipt;
  if (paintOptionsKey === null || !Object.isFrozen(receipt) || !immutablePaintKeys.has(model)) {
    return key === paintKey(model, state.watermark, state.assetMode);
  }
  if (checkedReceiptPaintOptions.get(receipt) === paintOptionsKey) return true;
  if (key !== paintKey(model, state.watermark, state.assetMode)) return false;
  checkedReceiptPaintOptions.set(receipt, paintOptionsKey);
  return true;
}

function checkedReceiptIsCurrent(tile, doc, sourceRevision, paintOptionsKey = null) {
  const item = tilesById.get(tile.tileId);
  const entry = item && compositionRows.get(item);
  const receipt = entry?.checkedFrontReceipt;
  const recovery = receipt?.catalogRecovery;
  const unresolvedRecovery = receipt?.unresolvedRecovery;
  const catalog = ['catalog', 'catalogToken'].includes(tile.kind);
  const offline = catalog && item && currentOfflineSource(item.restoredSource, item.cardJson, item.artIndex);
  const cohort = markedLiveFrontCohort;
  const qualified = receipt?.qualification && cohort?.qualification === receipt.qualification &&
    !invalidMarkedLiveFrontCohorts.has(cohort);
  return Boolean(receipt?.owner && (!receipt.qualification || qualified) &&
    receipt.doc === doc && receipt.sourceRevision === sourceRevision &&
    imagePublication && receipt.imageOperation === imagePublication.operation &&
    imagePublication.frame.sourceRevision === sourceRevision &&
    receipt.model === item.model && receipt.canvas === item.canvas && receipt.canvas.isConnected &&
    receipt.key === item.painted && checkedReceiptPaintKeyMatches(receipt, paintOptionsKey) &&
    receipt.assetMode === state.assetMode && item.paintedMode === state.assetMode && receipt.isTargetCurrent() &&
    (!catalog || offline || (qualified && receipt.converted &&
      acceptedConvertedBaseOf(entry.imageSource?.base) === receipt.converted) ||
      (receipt.liveCatalogSource && receipt.liveCatalogSource === entry.liveCatalogSource && recovery &&
      recovery.context === currentHistoryContext() && recovery.expectations === historyExpectations &&
      checkedLiveCatalogSource(tile, item, entry, recovery.context.reference) === receipt.liveCatalogSource &&
      sameSourceValue(item.cardJson.card_images.map(({ id }) => String(id)), recovery.galleryIds) &&
      sameSourceValue(generatorOf(item), recovery.generator)) ||
      (receipt.unresolvedCatalogSource && receipt.unresolvedCatalogSource === entry.unresolvedCatalogSource &&
        unresolvedRecovery && unresolvedRecovery.context === currentHistoryContext() &&
        unresolvedRecovery.expectations === historyExpectations &&
        checkedLiveUnresolvedCatalogSource(tile, item, entry, unresolvedRecovery.context.reference) === receipt.unresolvedCatalogSource &&
        sameSourceValue(generatorOf(item), unresolvedRecovery.generator))) &&
    receipt.front.tileId === tile.tileId && receipt.front.editGroupId === tile.editGroupId &&
    receipt.front.copyIds.length === tile.copyIds.length && tile.copyIds.every((id, i) => receipt.front.copyIds[i] === id));
}

function missingCheckedReceipt(tiles, doc, sourceRevision, paintOptionsKey = null) {
  const first = tilesById.get(tiles[0]?.tileId);
  const owner = first && compositionRows.get(first)?.checkedFrontReceipt?.owner;
  return tiles.find((tile) => !checkedReceiptIsCurrent(tile, doc, sourceRevision, paintOptionsKey) ||
    compositionRows.get(tilesById.get(tile.tileId))?.checkedFrontReceipt?.owner !== owner);
}

function checkedLiveCatalogSource(tile, item, entry, reference) {
  const source = entry?.liveCatalogSource;
  const base = entry?.imageSource?.base;
  if (!source || !reference || !['catalog', 'catalogToken'].includes(tile.kind) || item.restoredSource?.offlineCatalog ||
      !compositionBindingIsCurrent(item, entry.binding) || kindOf(item.cardJson) !== tile.kind ||
      entry.printedSource !== source.printedSource || source.model !== item.model ||
      (base?.kind === 'uploaded' ? source.original !== null || !imageBaseIsAvailable(item, base) :
        genuineCatalogOriginalOf(base) !== source.original || source.original?.canvas !== item.canvas) ||
      source.selection.selectedId !== tile.artworkId ||
      source.selection.artIndex !== item.artIndex || base.artworkId !== tile.artworkId ||
      item.model.artworkUrl !== (item.customArtUrl || source.selection.artworkUrl) ||
      item.model.artworkFallbackUrl !== (item.customArtUrl ? '' : source.selection.address) ||
      (item.customArtUrl && entry.imageSource.photo?.url !== item.customArtUrl) ||
      entry.binding.card !== item.cardJson) return null;
  const image = item.cardJson.card_images?.[item.artIndex];
  if (!image || String(image.id) !== source.selection.selectedId ||
      (image.image_url_cropped || image.image_url) !== source.selection.address ||
      String(item.cardJson.id) !== source.selection.cardId ||
      source.printedReceipt.cardId !== source.selection.cardId) return null;
  const primary = reference.resolve(tile.canonicalId);
  const service = reference.resolve(source.selection.cardId);
  const selected = reference.resolve(tile.artworkId);
  if (primary.match !== 'primary' || primary.canonicalId !== tile.canonicalId ||
      !['primary', 'alias'].includes(service.match) || service.canonicalId !== tile.canonicalId ||
      !['primary', 'alias'].includes(selected.match) || selected.canonicalId !== tile.canonicalId ||
      selected.artworkId !== tile.artworkId || reference.tokenStatus(tile.canonicalId) !==
      (tile.kind === 'catalogToken' ? 'token' : 'nonToken')) return null;
  return source;
}

function checkedLiveUnresolvedCatalogSource(tile, item, entry, reference) {
  const source = entry?.unresolvedCatalogSource;
  if (!source || !item || !reference || reference !== referenceView() || tile.kind !== 'catalog' ||
      tile.canonicalId !== null || tile.artLinkId !== null || item.restoredSource?.offlineCatalog ||
      item.customArtUrl || !compositionBindingIsCurrent(item, entry.binding) || kindOf(item.cardJson) !== 'catalog') return null;
  const serviceId = unresolvedCatalogTextService(item, entry.textSource, reference);
  const base = entry.imageSource?.base;
  const admitted = registeredHistoryGroups.get(tile.editGroupId);
  const history = historyRowFor(item, historyPublished);
  if (!isUnresolvedImportSource(item, serviceId, reference) ||
      source.serviceCardId !== serviceId || source.textSource !== entry.textSource ||
      source.model !== item.model || entry.binding.card !== item.cardJson || entry.printedSource !== source.printedSource ||
      source.printedReceipt.cardId !== serviceId || source.printedReceipt.number !== source.printedSource.setNumber ||
      genuineCatalogOriginalOf(base) !== source.original || source.original.canvas !== item.canvas ||
      source.selection.cardId !== serviceId || source.selection.selectedId !== tile.artworkId ||
      source.selection.artIndex !== item.artIndex || base.artworkId !== tile.artworkId || base.selectedId !== tile.artworkId ||
      source.selection.address !== base.address || source.original.selectedAddress !== base.address ||
      source.selection.artworkUrl !== item.model.artworkUrl || source.selection.address !== item.model.artworkFallbackUrl ||
      !history || history !== entry.historyRow || history.history !== null ||
      admitted?.unresolvedServiceId !== serviceId || admitted.canonicalId !== null) return null;
  const image = item.cardJson.card_images?.[item.artIndex];
  if (!image || String(image.id) !== tile.artworkId || String(item.cardJson.id) !== serviceId ||
      (image.image_url_cropped || image.image_url) !== source.selection.address) return null;
  return source;
}

function liveCheckedSourceOwner(tile, referenceContext, watermark, assetMode) {
  const item = tilesById.get(tile.tileId);
  const entry = compositionRows.get(item);
  const offline = currentOfflineSource(item.restoredSource, item.cardJson, item.artIndex);
  const live = checkedLiveCatalogSource(tile, item, entry, referenceContext?.reference);
  const unresolved = checkedLiveUnresolvedCatalogSource(tile, item, entry, referenceContext?.reference);
  const base = entry?.imageSource?.base;
  const converted = base?.converted;
  const sourceId = entry?.printedSource?.sourceId;
  const derivedUpload = tile.kind === 'custom' && base?.kind === 'uploaded' &&
    base.artworkId === tile.artworkId && entry.binding.card === item.cardJson &&
    item.cardJson.sourceId != null && sourceId === String(item.cardJson.sourceId) && imageBaseIsAvailable(item, base);
  const sourceReady = offline ? ['catalog', 'catalogToken'].includes(tile.kind) &&
    (!offline.stageOriginal || currentUnresolvedArchiveSource(item) === offline) &&
    (offline.uploadOnly ? entry?.imageSource?.base?.kind === 'uploaded' && imageBaseIsAvailable(item, entry.imageSource.base) :
      offline.convertedRow ? acceptedConvertedBaseOf(entry?.imageSource?.base)?.attachment === offline.convertedRow
        : genuineCatalogOriginalOf(entry?.imageSource?.base)?.id === offline.originalRow.id) &&
    entry.printedSource === offline.printedSource :
    converted?.isCurrent() === true ||
    ((live !== null || unresolved !== null) && historyExpectations !== null) ||
    derivedUpload ||
    (['blankMonsterToken', 'blankNonMonsterToken', 'custom'].includes(tile.kind) &&
      base?.kind === 'generated' && entry.printedSource?.setNumber === null);
  const { model, canvas } = item;
  const key = paintKey(model, watermark, assetMode);
  const preliminaryKey = item.painted;
  const usableFallback = assetMode === ASSET_MODE_LOSSLESS && preliminaryKey === `${key}#degraded` &&
    !item.quality?.unavailable && !item.quality?.missingArtwork &&
    item.quality?.sources.some(({ failures }) => failures.length > 0);
  const targetReady = Boolean(model && canvas?.isConnected && !item.drawFailure && !item.historyDrawFailed &&
    canvas.width === CARD_WIDTH && canvas.height === CARD_HEIGHT &&
    (preliminaryKey === key || usableFallback) && item.paintedMode === assetMode);
  return { tile, item, entry, offline, live, unresolved, converted, model, canvas, key, preliminaryKey, targetReady,
    sourceReady: Boolean(sourceReady && entry?.row && entry.textRow && entry.typographyRow &&
      (sourceId === null || derivedUpload)) };
}

/** Once the actual ordinary generation and its P07 originals have settled,
 * qualify that live root through the same full checked composer as Open.
 * A later edit may proceed while this private preparation is in flight.
 */
function markedBackCustodyFailure() {
  return new ProjectError('binding-unavailable', { slot: 'settings', reason: 'original-custody', role: 'back' });
}

function captureMarkedLiveBack(back) {
  let savedOriginal = null;
  if (back.original !== null || back.customFile !== null || back.customImage !== null) {
    const captured = captureBackOriginal(back);
    if (!captured || !ATTACHMENT_ID.test(captured.id)) throw markedBackCustodyFailure();
    const { id, bytes, widthPx, heightPx } = captured;
    let probe;
    try {
      probe = probeImage(bytes);
    } catch (error) {
      if (!(error instanceof ProjectError)) throw error;
      throw new ProjectError(error.code, { ...error.details, slot: 'settings', role: 'back', attachmentId: id });
    }
    if (probe.widthPx !== widthPx || probe.heightPx !== heightPx) throw markedBackCustodyFailure();
    const attachment = Object.freeze({ id, mime: probe.mime, byteLength: bytes.byteLength, widthPx, heightPx });
    savedOriginal = Object.freeze({ attachment, bytes });
  }
  const stock = back.mode === 'custom' || back.mode === 'none' ? null : backSource(back.mode);
  if ((back.mode === 'custom' && !savedOriginal) || (back.mode !== 'custom' && back.mode !== 'none' && !stock)) {
    throw markedBackCustodyFailure();
  }
  const generation = stock ? sourceGeneration(stock) : null;
  const isCurrent = () => !backPicking && sameBindings(back, state.back) &&
    (!stock || sourceGeneration(stock) === generation) &&
    (!savedOriginal || (back.original.id === savedOriginal.attachment.id &&
      sameImageBytes(back.original.bytes, savedOriginal.bytes) &&
      back.customImage.naturalWidth === savedOriginal.attachment.widthPx &&
      back.customImage.naturalHeight === savedOriginal.attachment.heightPx));
  return Object.freeze({ mode: back.mode, savedOriginal, stock, generation, isCurrent });
}

function assertMarkedBackSelection(expected, handle, material) {
  const { savedOriginal, mode, stock, generation } = expected;
  const retained = handle.savedBack;
  if (savedOriginal) {
    if (!retained || !Object.isFrozen(retained) || !Object.isFrozen(retained.attachment) ||
        !sameImageDescriptor(retained.attachment, savedOriginal.attachment) ||
        typeof retained.assertCurrent !== 'function' || typeof retained.copyBytes !== 'function') {
      throw markedBackCustodyFailure();
    }
    retained.assertCurrent();
    if (!sameImageBytes(retained.copyBytes(), savedOriginal.bytes)) throw markedBackCustodyFailure();
  } else if (retained !== null) {
    throw markedBackCustodyFailure();
  }

  const printed = handle.back;
  const custom = mode === 'custom' ? savedOriginal : null;
  if (!printed || printed.mode !== mode || printed.stock !== stock || printed.generation !== generation ||
      typeof printed.assertCurrent !== 'function' || material.art?.backMode !== mode ||
      material.art?.backAttachmentId !== (custom?.attachment.id ?? null)) throw markedBackCustodyFailure();
  printed.assertCurrent();
  if (custom) {
    if (!Array.isArray(material.art.rows)) throw markedBackCustodyFailure();
    const rows = material.art.rows.filter(({ id }) => id === custom.attachment.id);
    if (rows.length !== 1 || !sameImageDescriptor(printed.attachment, custom.attachment) ||
        !sameImageDescriptor(rows[0], custom.attachment) || typeof printed.copyBytes !== 'function' ||
        !sameImageBytes(printed.copyBytes(), custom.bytes)) throw markedBackCustodyFailure();
  } else if (printed.attachment !== null) {
    throw markedBackCustodyFailure();
  }
}

function markedLiveInputsPending() {
  return projectRollbackFailure || importing || refreshingRevision || dom.cardEditModal?.open ||
    pendingSplit || pendingCreator?.submitting || pendingCreator?.artRequired ||
    state.deck.some((item) => item.qualityRefreshing || photoOriginals.get(item.customArtUrl)?.pending);
}

function markedLiveFrontCohortIsCurrent(cohort) {
  const { publication, doc, assetMode, catalogContext, catalogExpectations, back, targets } = cohort;
  return !invalidMarkedLiveFrontCohorts.has(cohort) && !imageCleanup.size &&
    imagePublication === publication && publication.operation === cohort.publicationOperation &&
    deckDoc === doc && imageFrameIsCurrent(publication.frame) &&
    !markedLiveInputsPending() && state.assetMode === assetMode && currentHistoryContext() === catalogContext &&
    historyExpectations === catalogExpectations && back.isCurrent() &&
    targets.every(({ owner, entry, receipt }) => {
      const item = tilesById.get(owner.tileId);
      const { model, canvas, key } = receipt;
      return item && compositionRows.get(item) === entry && entry.checkedFrontReceipt === receipt &&
        receipt.qualification === cohort.qualification && item.model === model && item.canvas === canvas &&
        canvas.isConnected && item.painted === key && item.paintedMode === assetMode &&
        item.editKey === owner.editGroupId && sameSourceValue(item.copyIds, owner.copyIds) &&
        paintKey(model, state.watermark, assetMode) === key && receipt.isTargetCurrent();
    });
}

function convertedPdfFrontBlock(doc, tiles) {
  try {
    const cohort = markedLiveFrontCohort;
    if (cohort && markedLiveFrontCohortIsCurrent(cohort)) {
      const tile = missingCheckedReceipt(tiles, doc, projectSourceRevision());
      return tile ? { error: unavailableFrontOwner({ tile, sourceReady: true }) } : null;
    }
    if (pendingRerender || markedLiveInputsPending() || backPicking || imagePublicationQueued || imagePreparation ||
        liveFrontPreparation || state.deck.some(({ drawn }) => drawn)) return { error: null };
    if (liveFrontFailureIsCurrent(liveFrontFailure)) return { error: liveFrontFailure.error };
    if (imageFailureIsCurrent(imagePublicationFailure)) return { error: imagePublicationFailure.error };
    if (imageCleanup.size) {
      return { error: new ProjectError('binding-unavailable', { slot: 'images', reason: 'cleanup' }) };
    }
    return { error: null };
  } catch (error) {
    return { error };
  }
}

// Record invalidation before it can be hidden by a same-turn change back.
function invalidateMarkedLiveFrontCohort() {
  const cohort = markedLiveFrontCohort;
  if (!cohort || invalidMarkedLiveFrontCohorts.has(cohort)) return;
  invalidMarkedLiveFrontCohorts.add(cohort);
  scheduleImagePublication();
}

function markedLiveTargetInvalidator(qualification) {
  return () => {
    if (markedLiveFrontCohort?.qualification === qualification) invalidateMarkedLiveFrontCohort();
  };
}

function retireMarkedLiveFrontCohort() {
  const previous = markedLiveFrontCohort;
  if (!previous) return;
  invalidMarkedLiveFrontCohorts.add(previous);
  // The entries own the watches for the pixels they still hold. A later
  // paint replaces those receipts, and composition retirement disposes them.
  markedLiveFrontCohort = null;
}

// The renderer's primary is independent of the disposer. The original
// selected preparation wrappers retain it in the first diagnostic position.
function markedLivePreparationPrimary(error) {
  const seen = new Set();
  let primary = error;
  while (primary instanceof Error && !seen.has(primary)) {
    seen.add(primary);
    const reported = Object.getOwnPropertyDescriptor(primary, 'primaryError')?.value;
    if (reported instanceof Error) {
      primary = reported;
      continue;
    }
    if (!(primary instanceof AggregateError) || !Array.isArray(primary.errors) || primary.errors.length !== 2 ||
        !['Live checked owner cleanup incomplete', 'Checked front and cleanup failed',
          'Checked live image preparation and cleanup failed'].includes(primary.message)) break;
    primary = primary.errors[0];
  }
  return primary;
}

function unavailableFrontOwner({ tile, sourceReady }) {
  return new ProjectError('binding-unavailable', { slot: 'requires', reason: sourceReady ? 'front-target' : 'source-publication',
    tileId: tile.tileId, editGroupId: tile.editGroupId, copyIds: tile.copyIds });
}

function updateLiveCheckedFronts(publication) {
  if (imageCleanup.size || backPicking) return;
  if (liveFrontFailure?.imageOperation === publication.operation) {
    recoverOrdinaryDisplay(liveFrontFailure);
    return;
  }
  const { doc, sourceRevision } = publication.frame;
  const tiles = checkedLiveProjectTiles(doc);
  const marked = publication.frame.tiles.some(({ base }) => isConvertedImageSource(base));
  if (marked) {
    if (markedLiveInputsPending() || markedLiveFrontCohort?.publication === publication) return;
  } else if (!missingCheckedReceipt(tiles, doc, sourceRevision)) return;
  const assetMode = state.assetMode;
  const view = immutablePdfValue(cardView());
  const values = Object.freeze(readSettings());
  const settingsAreCurrent = watchSettingsValues(values);
  const back = Object.freeze({ ...state.back });
  const referenceContext = currentHistoryContext();
  const owners = tiles.map((tile) => liveCheckedSourceOwner(tile, referenceContext, view.watermark, assetMode));
  // Live catalog capture requires same-draw custody and the normal
  // composition and printed records. Converted and genuine inputs reach
  // the shared capture decision with separate source proofs.
  if (owners.some(({ item }) => item.drawn || item.qualityRefreshing)) return;
  const unavailable = owners.filter(({ sourceReady, targetReady }) => !sourceReady || !targetReady);
  if (unavailable.length) {
    if (owners.some(({ item }) => needsCheckedTilePaint(item))) {
      const byTile = new Map(unavailable.map((owner) => [owner.tile.tileId, unavailableFrontOwner(owner)]));
      liveFrontFailure = { imageOperation: publication.operation, error: byTile.values().next().value,
        wholeDeck: marked, byTile: marked ? null : byTile,
        admission: { context: referenceContext, expectations: historyExpectations } };
      imagePublicationEpoch++;
      showCheckedFrontFailure();
      recoverOrdinaryDisplay(liveFrontFailure);
    }
    return;
  }
  const controller = new AbortController();
  const catalogContext = marked || owners.some(({ live, unresolved }) => live !== null || unresolved !== null)
    ? referenceContext : null;
  const catalogExpectations = marked || catalogContext ? historyExpectations : null;
  // A checked paint key can reuse the exact immutable model captured
  // for its owner, even after the original image publication retires.
  const watermarkKey = JSON.stringify(view.watermark);
  const attempt = { publication, owners, controller, assetMode, view, values, back, catalogContext, catalogExpectations, isCurrent: null };
  attempt.isCurrent = () => {
    const inputsAreCurrent = liveFrontPreparation === attempt && !controller.signal.aborted &&
      imagePublication === publication && imageFrameIsCurrent(publication.frame) && imageCleanup.size === 0 &&
      !backPicking && state.assetMode === assetMode && sameSourceValue(cardView(), view) && settingsAreCurrent() &&
      (catalogContext === null || (currentHistoryContext() === catalogContext && historyExpectations === catalogExpectations)) &&
      sameBindings(back, state.back);
    if (!inputsAreCurrent) return false;
    const sameWatermark = JSON.stringify(state.watermark) === watermarkKey;
    return owners.every(({ tile, item, entry, model, canvas, key, preliminaryKey,
        offline, live, unresolved, converted }) =>
        tilesById.get(tile.tileId) === item && compositionRows.get(item) === entry &&
        (!offline || (offline.stageOriginal ? currentUnresolvedArchiveSource(item) === offline :
          currentOfflineSource(item.restoredSource, item.cardJson, item.artIndex) === offline)) &&
        (!live || checkedLiveCatalogSource(tile, item, entry, catalogContext.reference) === live) &&
        (!unresolved || checkedLiveUnresolvedCatalogSource(tile, item, entry, catalogContext.reference) === unresolved) &&
        (!converted || (entry.imageSource?.base?.converted === converted && converted.isCurrent())) &&
        item.model === model && item.canvas === canvas && canvas.isConnected &&
        canvas.width === CARD_WIDTH && canvas.height === CARD_HEIGHT && !item.drawn &&
        !item.drawFailure && !item.historyDrawFailed && item.painted === preliminaryKey && item.paintedMode === assetMode &&
        ((sameWatermark && immutablePaintKeys.has(model)) ||
          paintKey(model, state.watermark, assetMode) === key));
  };
  liveFrontPreparation = attempt;
  imagePublicationEpoch++;
  attempt.done = prepareLiveCheckedFronts(attempt);
}

function assertMarkedRestoredSource(owner, catalogContext, base, originalRows, originals) {
  const { tile, item, entry, offline, converted } = owner;
  const selected = entry.imageSource.base;
  const attachment = originalRows.get(base?.attachmentId);
  const bytes = originals.get(base?.attachmentId);
  const current = offline.stageOriginal ? currentUnresolvedArchiveSource(item) :
    currentOfflineSource(item.restoredSource, item.cardJson, item.artIndex);
  const convertedRow = offline.convertedRow;
  const valid = current === offline && offline.ready === catalogContext.ready &&
    entry.printedSource === offline.printedSource && compositionBindingIsCurrent(item, entry.binding) &&
    offline.canonicalId === tile.canonicalId && offline.artworkId === tile.artworkId &&
    base?.artworkId === tile.artworkId && sameSourceValue(tile.copyIds, item.copyIds) &&
    (convertedRow
      ? !offline.stageOriginal && base.provenance === CONVERTED_CATALOG_PROVENANCE &&
        converted?.attachment === convertedRow && acceptedConvertedBaseOf(selected) === converted &&
        restoredConvertedPaints.has(converted) && sameSourceValue(converted.copyIds, tile.copyIds) &&
        sameImageDescriptor(attachment, convertedRow) && offline.matchesConverted(bytes)
      : !converted && !Object.hasOwn(base, 'provenance') &&
        genuineInstalledCatalogSource(item.restoredSource, item.cardJson, item.artIndex) === offline &&
        sameImageDescriptor(attachment, offline.originalRow) &&
        sameImageDescriptor(genuineCatalogOriginalOf(selected), offline.originalRow) &&
        sameImageBytes(bytes, offline.copyBytes()));
  if (!valid) throw new ProjectError('binding-unavailable', { slot: 'images',
    reason: convertedRow ? 'converted-base-owner' : 'selected-original',
    tileId: tile.tileId, editGroupId: tile.editGroupId, copyIds: tile.copyIds });
}

function liveFrontProjectError(error, tile, selectedRoleFailure = false) {
  if (error instanceof ProjectError) return error;
  const detail = selectedRoleFailure
    ? { slot: 'images', role: 'front', reason: error.reason, sourceKind: error.kind }
    : error instanceof OrdinaryTextUnavailable ? error.detail
      : error instanceof AssetSourceError ? { id: error.assetId, variant: error.variant, reason: error.reason }
        : error instanceof CompositionError ? { role: error.field, reason: error.reason } : { reason: 'front-material' };
  return new ProjectError('binding-unavailable', {
    slot: 'requires', ...detail, tileId: tile?.tileId, editGroupId: tile?.editGroupId, copyIds: tile?.copyIds,
  });
}

function savedProviderGalleryMatches(observed, checked, canonicalId, reference) {
  const byArt = new Map(checked.map((image) => [String(image.id), image.image_url_cropped || image.image_url]));
  const seen = new Set();
  // A numeric localized response may omit alternate images if optional name
  // enrichment is unavailable. The installed owner still supplies the full
  // gallery. Check each observed member and its address against that owner.
  return observed.every((image) => {
    const id = String(image.id);
    if (seen.has(id) || reference.artwork(canonicalId, id) !== id ||
        !byArt.has(id) || byArt.get(id) !== (image.image_url_cropped || image.image_url)) return false;
    seen.add(id);
    return true;
  });
}

async function prepareLiveCheckedFronts(attempt) {
  const { publication, owners, controller, assetMode, view, back, catalogContext, catalogExpectations, isCurrent,
    display = null } = attempt;
  const { doc, sourceRevision } = publication.frame;
  const signal = controller.signal;
  const requireCurrent = () => {
    if (signal.aborted) throw new ProjectError('cancelled');
    if (!isCurrent()) throw new ProjectError('changed');
  };
  let checkedOwner = null;
  let checkedInput = null;
  let material = null;
  let markedHandle = null;
  let admission = null;
  let marked = false;
  let selectedFrontOwner = null;
  let attemptedGenerations = null;
  const receiptOwner = Object.freeze({});
  const receipts = new Map();
  const frontFailures = new Map();
  const markedQuality = new Map();
  const catalogSources = new Map();
  const catalogRecoveries = new Map();
  const unresolvedRecoveries = new Map();
  let affected = owners[0]?.tile;
  try {
    requireCurrent();
    const revision = projectLiveRevision();
    const artCapture = display?.artCapture ?? captureProjectImagesWithRows(doc, revision);
    const captured = captureProjectRecords(doc, revision, artCapture, null, display?.liveDoc ?? doc);
    const { settingsRevision, records } = captureProjectRecordsForSave({
      ...captured.records, deck: deckRecordOf(doc, captured),
    }, artCapture.rows, captured);
    requireCurrent();
    marked = publication.frame.tiles.some(({ base }) => isConvertedImageSource(base));
    if (marked) {
      if (display) throw new ProjectError('changed');
      const index = publication.frame.tiles.findIndex(({ base }) => isConvertedImageSource(base));
      if (index === -1) throw new ProjectError('changed');
      if (typeof prepareMarkedLiveAttempt !== 'function' || !catalogContext || !catalogExpectations) {
        throw convertedImageRefusal(publication.frame.tiles[index], index, 'converted-base-front-material');
      }
    }
    const unresolvedReceipts = new Map((captured.unresolvedCatalogSources ?? []).map((receipt) => [receipt.tileId, receipt]));
    if (records.quality.assetMode !== assetMode || records.settings.lang !== view.lang ||
        records.settings.showNormal !== view.showNormal || records.settings.useMagicWording !== view.useMagicWording ||
        !sameSourceValue(records.settings.watermark, view.watermark) || records.settings.back.mode !== back.mode ||
        records.settings.back.attachmentId !== (back.original?.id ?? null)) throw new ProjectError('changed');
    const deck = snapshotOf(doc);
    const slots = ['composition', 'text', 'typography', 'settings'];
    const byEdit = Object.fromEntries(slots.map((slot) => [slot, new Map(records[slot].byEdit.map((row) => [row.editGroupId, row]))]));
    const byTile = new Map(records.settings.byTile.map((row) => [row.tileId, row]));
    const imageByTile = new Map(records.images.byTile.map((row) => [row.tileId, row]));
    const originalRows = new Map(artCapture.rows.map((row) => [row.id, row]));
    const deckRows = new Map();
    const copiesByTile = new Map();
    let catalogSettings = null;
    const ownsLiveCatalog = ({ live, converted, offline }) => live || (converted && !offline);
    const firstCatalogOwner = owners.find((owner) => owner.unresolved || ownsLiveCatalog(owner));
    if (catalogContext && firstCatalogOwner) {
      const liveTiles = owners.filter(ownsLiveCatalog).map(({ tile }) => tile);
      affected = firstCatalogOwner.tile;
      if (typeof offlineCatalogModels.checkedOfflineCatalogBase !== 'function' ||
          (liveTiles.length && typeof offlineCatalogModels.openCheckedOfflineCatalogSource !== 'function') || !catalogExpectations) {
        throw new ProjectError('binding-unavailable', { slot: 'deck', reason: 'restore-catalog-model-source',
          tileId: affected.tileId, editGroupId: affected.editGroupId, copyIds: affected.copyIds });
      }
      const deckRecord = immutablePdfValue(records.deck ?? deckRecordOf(doc, captured));
      for (const row of deckRecord.editGroups) deckRows.set(row.editGroupId, row);
      for (const copy of deckRecord.copies) {
        if (!copiesByTile.has(copy.tileId)) copiesByTile.set(copy.tileId, []);
        copiesByTile.get(copy.tileId).push(copy);
      }
      catalogSettings = immutablePdfValue(records.settings);
      try {
        const { catalogBytes, tokenBytes } = liveTiles.length
          ? await readOfflineCatalogCompanions(liveTiles, catalogExpectations.referenceExpectation, requireCurrent) : {};
        if (catalogBytes !== undefined) {
          affected = liveTiles.find(({ kind }) => kind === 'catalog');
          catalogSources.set('catalog', await offlineCatalogModels.openCheckedOfflineCatalogSource({
            kind: 'catalog', reference: catalogContext.reference, bytes: catalogBytes }));
          requireCurrent();
        }
        if (tokenBytes !== undefined) {
          affected = liveTiles.find(({ kind }) => kind === 'catalogToken');
          catalogSources.set('catalogToken', await offlineCatalogModels.openCheckedOfflineCatalogSource({
            kind: 'catalogToken', reference: catalogContext.reference, bytes: tokenBytes }));
          requireCurrent();
        }
      } catch (error) {
        requireCurrent();
        if (error instanceof ProjectError && error.code === 'binding-unavailable') {
          const kind = error.details.id === TOKEN_CATALOG_SOURCE.datasetId ? 'catalogToken' :
            error.details.id === CATALOG_SOURCE.datasetId ? 'catalog' : null;
          if (kind) affected = liveTiles.find((tile) => tile.kind === kind) ?? affected;
          throw new ProjectError(error.code, { ...error.details, tileId: affected.tileId,
            editGroupId: affected.editGroupId, copyIds: affected.copyIds });
        }
        if (error instanceof CatalogSourceError) {
          throw new ProjectError('binding-unavailable', { slot: 'requires', reason: error.reason,
            tileId: affected.tileId, editGroupId: affected.editGroupId, copyIds: affected.copyIds });
        }
        throw error;
      }
    }
    const tileInputs = owners.map((owner) => {
      const { tile, item, model, entry, offline, live, unresolved, converted } = owner;
      affected = tile;
      const { editGroupId } = tile;
      const settingsRow = byTile.get(tile.tileId);
      const catalog = offline ?? live ?? unresolved;
      if (marked && offline && !offline.uploadOnly) {
        assertMarkedRestoredSource(owner, catalogContext, imageByTile.get(tile.tileId)?.base, originalRows, artCapture.originals);
      }
      const coveredDerivative = tile.kind === 'custom' && entry.imageSource?.base?.kind === 'uploaded' &&
        imageByTile.get(tile.tileId)?.base === null && entry.printedSource.sourceId !== null;
      const sourceId = coveredDerivative ? entry.printedSource.sourceId : null;
      let setNumber = (coveredDerivative ? entry.printedSource.setNumber : catalog?.printedSource.setNumber) ?? null;
      let ordinaryOriginal = catalog?.ordinaryOriginal.digits ?? '';
      let convertedSource = null;
      if (marked && converted) {
        const source = offline?.convertedRow ? offline : selectedArtworkState(item)?.owner?.source;
        const base = imageByTile.get(tile.tileId)?.base;
        setNumber = entry.printedSource.setNumber;
        if (!source || source.ready !== catalogContext.ready ||
            (offline ? offline.convertedRow !== converted.attachment
              : source.pictureOrigin !== CONVERTED_CATALOG_PROVENANCE || !selectedSourceMatches(item, source)) ||
            !Number.isSafeInteger(setNumber) || setNumber <= 0 ||
            acceptedConvertedBaseOf(entry.imageSource.base) !== converted ||
            base?.provenance !== CONVERTED_CATALOG_PROVENANCE || base.artworkId !== tile.artworkId ||
            base.attachmentId !== converted.attachment.id || !sameSourceValue(converted.copyIds, tile.copyIds)) {
          throw new ProjectError('binding-unavailable', { slot: 'images', reason: 'converted-base-owner',
            tileId: tile.tileId, editGroupId, copyIds: tile.copyIds });
        }
        ordinaryOriginal = generatedSourcePrintedOriginal({ state: 'selected-id', id: tile.artworkId }).digits;
        if (!offline) convertedSource = source;
      }
      const printedOriginal = coveredDerivative ? entry.printedSource.sourcePrintedOriginal : null;
      if (tile.copyIds.some((id) => captured.sourceIdOf(id) !== sourceId) ||
          !settingsRow || settingsRow.setNumber !== setNumber ||
          !sameSourceValue(settingsRow.sourcePrintedOriginal, printedOriginal) ||
          (catalog && entry.printedSource !== catalog.printedSource)) {
        throw new ProjectError('binding-unavailable', { slot: 'settings', reason: 'source-publication',
          tileId: tile.tileId, editGroupId });
      }
      if (live || unresolved) {
        // The actual C07 capture must own the very same selected original
        // retained from this successful ordinary paint. Metadata and bytes
        // are checked again by the material owner before qualified painting.
        const base = imageByTile.get(tile.tileId)?.base;
        const original = catalog.original;
        const row = original && originalRows.get(original.id);
        const uploaded = live && original === null && base === null &&
          hasUploadedForeground(records.images.byEdit.find((group) => group.editGroupId === editGroupId));
        if (!uploaded && (!original || base?.artworkId !== tile.artworkId || base.attachmentId !== original.id ||
            !row || !['mime', 'byteLength', 'widthPx', 'heightPx'].every((key) => row[key] === original[key]) ||
            artCapture.originals.get(original.id)?.byteLength !== original.byteLength)) {
          throw new ProjectError('binding-unavailable', { slot: 'images', reason: 'selected-original',
            tileId: tile.tileId, editGroupId, attachmentId: original.id });
        }
      }
      // Derive the same effective front that the archive's checked planner
      // derives from these actual records, and compare the native model.
      const projected = checkedFrontProjection({
        compositionRow: byEdit.composition.get(editGroupId), textRow: byEdit.text.get(editGroupId),
        typographyRow: byEdit.typography.get(editGroupId), globalEdition: records.typography.globalEdition,
        printed: { projectVersion: settingsRevision, kind: tile.kind, sourceId, canonicalId: tile.canonicalId,
          artworkId: tile.artworkId, settingsRow,
          ordinaryOriginal },
        settings: records.settings, groupSettings: byEdit.settings.get(editGroupId), language: records.settings.lang,
        magicWording: records.settings.useMagicWording,
      });
      if (live || unresolved || convertedSource) {
        requireCurrent();
        const source = catalogSources.get(tile.kind);
        const deckRow = deckRows.get(editGroupId);
        const copies = copiesByTile.get(tile.tileId);
        if ((!unresolved && !source?.isCurrent()) || !deckRow || copies?.length !== tile.copyIds.length ||
            copies.some((copy, i) => copy.copyId !== tile.copyIds[i] || copy.sourceId !== null ||
              copy.editGroupId !== editGroupId || copy.kind !== tile.kind ||
              copy.canonicalId !== tile.canonicalId || copy.artworkId !== tile.artworkId)) {
          throw new ProjectError('binding-unavailable', { slot: 'deck', reason: 'restore-catalog-owner',
            tileId: tile.tileId, editGroupId, copyIds: tile.copyIds });
        }
        const row = immutablePdfValue({ tileId: tile.tileId, editGroupId, kind: tile.kind,
          canonicalId: tile.canonicalId, artworkId: tile.artworkId, sourceId: captured.sourceIdOf(tile.copyIds[0]),
          artLinkId: tile.artLinkId, imageRow: imageByTile.get(tile.tileId),
          copies, settingsRow, group: { deckRow, textRow: byEdit.text.get(editGroupId),
            compositionRow: byEdit.composition.get(editGroupId) } });
        if (unresolved) {
          const unresolvedReceipt = unresolvedReceipts.get(tile.tileId);
          if (settingsRevision !== UNRESOLVED_SETTINGS_REVISION || !unresolvedReceipt ||
              unresolvedReceipt.printedReceipt !== unresolved.printedReceipt ||
              unresolvedReceipt.printedOriginal !== unresolved.ordinaryOriginal || unresolvedReceipt.textSource !== unresolved.textSource ||
              unresolvedReceipt.original.id !== unresolved.original.id) {
            throw new ProjectError('binding-unavailable', { slot: 'settings', reason: 'original-unavailable',
              tileId: tile.tileId, editGroupId, copyIds: tile.copyIds });
          }
          const recovered = offlineCatalogModels.checkedOfflineCatalogBase({ source: unresolved, unresolvedReceipt,
            reference: catalogContext.reference, row, checkedBase: immutablePdfValue(projected.base), settings: catalogSettings,
            language: records.settings.lang, projectVersion: settingsRevision, assertCurrent: requireCurrent });
          requireCurrent();
          const { cardJson, textLocale } = recovered ?? {};
          const text = unresolved.textSource;
          if (!recovered || recovered.unresolvedCatalogSource !== row.settingsRow.unresolvedCatalogSource ||
              String(cardJson?.id) !== unresolved.serviceCardId || cardJson.card_images?.length !== 1 ||
              String(cardJson.card_images[0]?.id) !== tile.artworkId ||
              !sameSourceValue(generatorOf({ cardJson }), deckRow.generator) || !sameSourceValue(generatorOf(item), deckRow.generator) ||
              !sameSourceValue(recovered.ordinaryOriginal, unresolved.ordinaryOriginal) ||
              textLocale?.cardId !== text.sourceCardId || textLocale.requestedLocale !== text.requestedLocale ||
              textLocale.locale !== text.current.locale || textLocale.status !== text.current.status) {
            throw new ProjectError('binding-unavailable', { slot: 'deck', reason: 'restore-catalog-source-equivalence',
              tileId: tile.tileId, editGroupId, copyIds: tile.copyIds });
          }
          unresolvedRecoveries.set(tile.tileId, Object.freeze({ context: catalogContext,
            expectations: catalogExpectations, generator: deckRow.generator }));
        } else {
          const recovered = offlineCatalogModels.checkedOfflineCatalogBase({ source, reference: catalogContext.reference,
            row, checkedBase: immutablePdfValue(projected.base), settings: catalogSettings,
            language: records.settings.lang, projectVersion: settingsRevision, providerTextPolicy: 'online' });
          const restored = recovered?.result;
          const galleryIds = restored?.cardJson?.card_images?.map(({ id }) => String(id));
          const liveGalleryIds = item.cardJson.card_images.map(({ id }) => String(id));
          const galleryMatches = restored?.localeProvenance === offlineCatalogModels.SAVED_PROVIDER_TEXT
            ? savedProviderGalleryMatches(item.cardJson.card_images, restored.cardJson.card_images,
              tile.canonicalId, catalogContext.reference)
            : sameSourceValue(galleryIds?.sort(), [...liveGalleryIds].sort());
          if (!source.isCurrent() || !restored || restored.reference !== catalogContext.reference ||
              restored.canonicalId !== tile.canonicalId || restored.artworkId !== tile.artworkId ||
              restored.address !== (live?.selection.address ?? convertedSource?.address) ||
              !galleryMatches ||
              !sameSourceValue(generatorOf({ cardJson: restored.cardJson }), deckRow.generator) ||
              !sameSourceValue(generatorOf(item), deckRow.generator) ||
              !sameSourceValue(recovered.ordinaryOriginal, live?.ordinaryOriginal ??
                generatedSourcePrintedOriginal({ state: 'selected-id', id: tile.artworkId }))) {
            throw new ProjectError('binding-unavailable', { slot: 'deck', reason: 'restore-catalog-source-equivalence',
              tileId: tile.tileId, editGroupId, copyIds: tile.copyIds });
          }
          requireCurrent();
          // Retain the verified owner proof without retaining its parsed
          // companion in every paint receipt. Track the live gallery order for staleness.
          catalogRecoveries.set(tile.tileId, Object.freeze({ context: catalogContext,
            expectations: catalogExpectations, generator: deckRow.generator, galleryIds: Object.freeze(liveGalleryIds),
            localeProvenance: restored.localeProvenance }));
        }
      }
      const effective = { ...model, edition: model.edition ?? '', editionIsCustom: Boolean(model.editionIsCustom),
        watermarkText: model.watermarkText ?? view.watermark.text };
      const defaults = defaultTypography(editGroupId);
      for (const key of Object.keys(defaults)) {
        if (key !== 'editGroupId' && key !== 'edition') effective[key] ??= defaults[key];
      }
      if (Object.keys(projected.model).some((key) => key !== 'artworkUrl' && key !== 'artworkFallbackUrl' &&
          !sameSourceValue(projected.model[key], effective[key]))) {
        throw new ProjectError('binding-unavailable', { slot: 'requires', reason: 'live-front-model',
          tileId: tile.tileId, editGroupId, copyIds: tile.copyIds });
      }
      return immutablePdfValue({ tileId: tile.tileId, editGroupId, copyIds: tile.copyIds,
        model: projected.model, editionPlan: projected.editionPlan });
    });
    const models = new Map(tileInputs.map(({ tileId, model }) => [tileId, model]));
    const items = Object.freeze(runsOf(deck).map((run) => Object.freeze({ model: models.get(run.tileId),
      qty: run.copyIds.length, copyIds: Object.freeze([...run.copyIds]) })));
    const jobId = `live-${deck.snapshotId}`;
    requireCurrent();
    let recovery = null;
    let selectedResult = null;
    let liveRoleReader = null;
    let markedBack = null;
    let liveStandardSources = null;
    if (marked) {
      markedBack = captureMarkedLiveBack(back);
      const saved = markedBack.savedOriginal;
      const savedId = saved?.attachment.id ?? null;
      if (records.settings.back.attachmentId !== savedId) throw markedBackCustodyFailure();
      if (saved) {
        if (!sameImageBytes(captured.originals.get(savedId), saved.bytes)) throw markedBackCustodyFailure();
        if (artCapture.originals.has(savedId) &&
            (!sameImageBytes(artCapture.originals.get(savedId), saved.bytes) ||
              !sameImageDescriptor(originalRows.get(savedId), saved.attachment))) throw markedBackCustodyFailure();
      }
      const savedBackOriginal = saved
        ? Object.freeze({ attachment: saved.attachment, bytes: new Uint8Array(saved.bytes) })
        : null;
      const backOriginal = markedBack.mode === 'custom' ? Object.freeze({
        id: savedBackOriginal.attachment.id, bytes: savedBackOriginal.bytes,
        widthPx: savedBackOriginal.attachment.widthPx, heightPx: savedBackOriginal.attachment.heightPx,
      }) : null;
      const { ready, reference } = catalogContext;
      const checkedReference = Object.freeze({ descriptor: reference.descriptor, resources: reference.resources });
      const snapshot = Object.freeze({ attempt, signal, publication, publicationOperation: publication.operation,
        doc, sourceRevision, revision, deck, items, tileInputs: Object.freeze(tileInputs),
        owners: Object.freeze(owners), records: Object.freeze(records), artCapture,
        backMode: markedBack.mode, backOriginal, savedBackOriginal, assetMode, watermark: view.watermark,
        ready, reference, checkedReference, historyExpectations: catalogExpectations, jobId });
      const assertMarkedAttempt = () => {
        requireCurrent();
        if (markedLiveInputsPending() || !markedBack.isCurrent() || getReferenceState() !== ready || ready.view !== reference ||
            currentHistoryContext() !== catalogContext || historyExpectations !== catalogExpectations) {
          throw new ProjectError('changed');
        }
      };
      assertMarkedAttempt();
      if (revision !== projectLiveRevision()) throw new ProjectError('changed');
      admission = Object.freeze({});
      liveCheckedAdmissions.set(admission, { snapshot, requireCurrent: assertMarkedAttempt, consumed: false });
      const prepared = await prepareMarkedLiveAttempt(admission);
      if (typeof prepared?.release === 'function') markedHandle = prepared;
      assertMarkedAttempt();
      if (!markedHandle || !Object.isFrozen(markedHandle) || typeof markedHandle.assertCurrent !== 'function' ||
          !liveCheckedAppIssuer.assertCurrent(admission, snapshot)) throw new ProjectError('changed');
      markedHandle.assertCurrent();
      ({ selectedResult, liveRoleReader } = markedHandle);
      material = selectedResult?.material;
      const missingMasters = selectedResult?.missingMasters;
      if (!Object.isFrozen(selectedResult) || selectedResult?.assetMode !== assetMode ||
          !Array.isArray(missingMasters) || !Object.isFrozen(missingMasters) ||
          !Array.isArray(selectedResult.approved) || !Object.isFrozen(selectedResult.approved) ||
          !material || !Object.isFrozen(material) || material.jobId !== jobId || material.snapshotId !== deck.snapshotId ||
          material.attempt !== 0 || material.policy !== selectedResult.policy || !liveRoleReader ||
          !Array.isArray(material.requirements) || !Object.isFrozen(material.requirements) ||
          !Array.isArray(material.entries) || !Object.isFrozen(material.entries) ||
          material.entries.length !== material.requirements.length ||
          !Array.isArray(material.fronts) || material.fronts.length !== owners.length ||
          !Array.isArray(material.runs) || material.runs.length !== items.length ||
          material.runs.some((run, i) => run.model !== items[i].model || !sameSourceValue(run.copyIds, items[i].copyIds))) {
        throw new ProjectError('binding-unavailable', { slot: 'requires', reason: 'live-selected-material' });
      }
      const deckCopyIds = deck.copies.map(({ copyId }) => copyId);
      const missingRows = new Set(missingMasters);
      let missingIndex = 0;
      let pairedCount = 0;
      liveStandardSources = new Set();
      for (const [i, row] of material.requirements.entries()) {
        const { requirement, copyIds } = row;
        const { id, kind } = requirement;
        const variants = sourceVariants(id);
        const selected = material.entries[i];
        if (variants === 'paired') pairedCount++;
        if (missingRows.has(row)) {
          if (assetMode !== ASSET_MODE_LOSSLESS || variants !== 'paired' || row !== missingMasters[missingIndex++]) {
            throw new ProjectError('binding-unavailable', { slot: 'requires', reason: 'live-selected-material', id, copyIds });
          }
          liveStandardSources.add(id);
        }
        const selectedMode = liveStandardSources.has(id) ? ASSET_MODE_STANDARD : assetMode;
        const pairedPath = variants === 'paired' ? `assets/${sourcePath(id, variantFor(id, selectedMode))}` : null;
        const copyOwners = new Set(copyIds);
        if ((!variants && kind !== 'font' && !(kind === 'render' && id === 'name-recipes')) ||
            selected?.kind !== kind || selected.id !== id || (pairedPath && selected.path !== pairedPath) ||
            !Array.isArray(copyIds) || !Object.isFrozen(copyIds) ||
            !sameSourceValue(copyIds, deckCopyIds.filter((copyId) => copyOwners.has(copyId)))) {
          throw new ProjectError('binding-unavailable', { slot: 'requires', reason: 'live-selected-material', id, copyIds });
        }
      }
      const policy = missingIndex === 0 ? 'requested' : missingIndex === pairedCount ? 'all-standard' : 'mixed';
      const approved = selectedResult.approved;
      if (missingIndex !== missingMasters.length || selectedResult.policy !== policy ||
          approved.length !== (policy === 'mixed' ? missingIndex : 0) ||
          approved.some((row, i) => !Object.isFrozen(row) ||
            row.assetId !== missingMasters[i].requirement.id || row.copyIds !== missingMasters[i].copyIds)) {
        throw new ProjectError('binding-unavailable', { slot: 'requires', reason: 'live-selected-material' });
      }
      assertMarkedBackSelection(markedBack, markedHandle, material);
    } else {
      const recoverView = ENABLE_CHECKED_QUALITY_RECOVERY && assetMode === ASSET_MODE_LOSSLESS;
      checkedOwner = createCheckedFrontOwner({ jobId, deck, items, tileInputs, watermark: view.watermark,
        assetMode, backMode: display ? 'none' : back.mode, backOriginal: display ? null : captureBackOriginal(back),
        artCapture, isCurrent,
        enableQualityAssessment: recoverView });
      attemptedGenerations = checkedOwner.projection().requirements.map(({ requirement }) =>
        [requirement.id, sourceGeneration(requirement.id)]);
      checkedInput = checkedOwner.beginAttempt({ jobId, attempt: 0, policy: 'requested', approved: [], signal });
      if (recoverView) {
        material = await checkedInput.prepareQualityMaterial();
        const selected = await prepareCheckedQualityView(material, assetMode, signal);
        material = selected.material;
        recovery = selected.recovery;
      } else {
        material = await checkedInput.prepareMaterial();
      }
      material = projectHostInputs.scopeLiveMaterialRaster(material, signal);
    }
    requireCurrent();
    const generations = material.requirements.map(({ requirement }) => [requirement.id, sourceGeneration(requirement.id)]);
    if (marked) attemptedGenerations = generations;
    let selectedAttempt = null;
    for (const [i, owner] of owners.entries()) {
      const { tile, item, entry, canvas, key, model, live, unresolved } = owner;
      affected = tile;
      if (unresolved && !unresolvedRecoveries.has(tile.tileId)) throw new ProjectError('changed');
      const front = material.fronts[i];
      if (!front?.front || front.tileId !== tile.tileId || front.editGroupId !== tile.editGroupId ||
          front.model !== tileInputs[i].model || front.copyIds.length !== tile.copyIds.length ||
          tile.copyIds.some((id, j) => front.copyIds[j] !== id)) throw new ProjectError('changed');
      let layer = null;
      let watch = null;
      try {
        requireCurrent();
        watch = watchCheckedTarget(canvas, { tileId: tile.tileId, editGroupId: tile.editGroupId },
          marked ? markedLiveTargetInvalidator(admission) : undefined);
        if (marked) {
          const binding = projectHostInputs.assertLiveCheckedSelectedBinding(front, selectedResult, signal, liveRoleReader);
          if (binding.appAttempt !== attempt || binding.publication !== publication ||
              binding.publicationOperation !== publication.operation || binding.doc !== doc ||
              binding.sourceRevision !== sourceRevision || binding.reference !== catalogContext.reference ||
              binding.historyExpectations !== catalogExpectations || binding.canvas !== canvas ||
              binding.model !== model || binding.projectedModel !== tileInputs[i].model || binding.paintKey !== key ||
              binding.tileId !== tile.tileId || binding.editGroupId !== tile.editGroupId ||
              !sameSourceValue(binding.copyIds, tile.copyIds) || binding.requirements !== material.requirements ||
              !sameSourceValue(binding.typedBase, records.images.byTile[i].base) ||
              (selectedAttempt !== null && binding.attempt !== selectedAttempt)) throw new ProjectError('changed');
          selectedAttempt = binding.attempt;
          selectedFrontOwner = tile;
          layer = await checkedRenderer.prepareCheckedLiveSelectedFront(front, selectedResult, { signal, liveRoleReader });
          requireCurrent();
          if (!layer || projectHostInputs.assertLiveCheckedSelectedBinding(front, selectedResult, signal, liveRoleReader) !== binding ||
              layer.selectedResult !== selectedResult || layer.attempt !== selectedAttempt || layer.signal !== signal) {
            throw new ProjectError('changed');
          }
        } else {
          layer = await prepareCheckedFront(front, material, { assetMode,
            policy: recovery?.policy ?? 'requested', approved: recovery?.approved ?? [], signal });
          requireCurrent();
        }
        if (layer.front !== front || layer.material !== material || !watch.isCurrent()) throw new ProjectError('changed');
        layer.assertCurrent();
        // Keep the old witness for an installed JPEG until all marked
        // fronts have painted and the new evidence can replace it.
        if (!marked && entry.checkedFrontReceipt) {
          retireCheckedFrontReceipt(entry);
          requireCurrent();
        }
        layer.paintTo(canvas, (actualFront, actualMaterial, actualCanvas) =>
          isCurrent() && watch.isCurrent() && actualFront === front && actualMaterial === material && actualCanvas === canvas);
        layer.assertCurrent();
        const { results, quality } = recovery ? recovery.frontResults(front, layer) :
          checkedFrontResult(layer, front, assetMode, liveStandardSources);
        const rendered = layer;
        layer = null;
        releaseImageOwner(() => rendered.release());
        requireCurrent();
        const target = watch;
        const isTargetCurrent = checkedTargetCurrent(target, generations, catalogContext);
        let isPaintCurrent;
        if (!marked && entry.imageSource?.base?.kind === 'generated') {
          const usedSources = new Set(results.map(({ assetId }) => assetId));
          isPaintCurrent = checkedTargetCurrent(target, generations.filter(([id]) => usedSources.has(id)));
        }
        if (!isTargetCurrent()) throw new ProjectError('changed');
        requireCurrent();
        receipts.set(entry, Object.freeze({ owner: receiptOwner, imageOperation: publication.operation, doc, sourceRevision,
          model, front, results, canvas, key, assetMode,
          viewPolicy: selectedResult?.policy ?? recovery?.policy ?? 'requested', entries: material.entries,
          requirements: material.requirements, art: material.art, liveCatalogSource: live,
          catalogRecovery: catalogRecoveries.get(tile.tileId) ?? null,
          unresolvedCatalogSource: unresolved, unresolvedRecovery: unresolvedRecoveries.get(tile.tileId) ?? null,
          ...(marked ? { qualification: admission, converted: owner.converted } : {}),
          isTargetCurrent, isPaintCurrent, releaseTarget: target.release }));
        watch = null;
        if (marked) markedQuality.set(entry, quality);
        else syncTileQuality(item, quality, false);
      } catch (error) {
        // A failed live paint can transfer the layer's own unfinished release.
        // The outer catch then owns that exact retry, including its queue key.
        if (marked && layer && error instanceof AggregateError &&
            error.message === 'Checked front and cleanup failed' && typeof error.retryCleanup === 'function' &&
            (error.retryCleanup === layer.release || Object.hasOwn(error, 'primaryError'))) {
          layer = null;
        }
        // An ordinary tile can fail on its own checked material while a
        // sibling still has a valid front. Keep global and marked failures
        // on their existing all-or-nothing path.
        if (display || marked || typeof error?.retryCleanup === 'function' ||
            !(error instanceof OrdinaryTextUnavailable || error instanceof AssetSourceError ||
              (error instanceof ArtSourceError && error.kind !== 'cancelled' && error.kind !== 'changed') ||
              (error instanceof ProjectError && error.details?.reason === 'front-result'))) throw error;
        requireCurrent();
        retireCheckedFrontReceipt(entry);
        frontFailures.set(tile.tileId, liveFrontProjectError(error, tile, error instanceof ArtSourceError));
      } finally {
        if (layer) releaseImageOwner(() => layer.release());
        if (watch) releaseImageOwner(watch.release);
      }
      selectedFrontOwner = null;
    }
    requireCurrent();
    material.assertCurrent();
    if (receipts.size + frontFailures.size !== owners.length ||
        [...receipts.values()].some((receipt) => !receipt.isTargetCurrent())) {
      throw new ProjectError('changed');
    }
    if (marked) {
      const targets = Object.freeze(owners.map(({ entry, item, offline, converted }) => {
        const receipt = receipts.get(entry);
        if (!receipt?.isTargetCurrent()) throw new ProjectError('changed');
        const { tileId, editGroupId, copyIds } = receipt.front;
        const paint = offline?.convertedRow && restoredConvertedPaints.get(converted);
        if (offline?.convertedRow && (!paint || acceptedConvertedBaseOf(entry.imageSource?.base) !== converted)) {
          throw new ProjectError('changed');
        }
        return Object.freeze({ owner: Object.freeze({ tileId, editGroupId, copyIds: Object.freeze([...copyIds]) }),
          entry, item, receipt });
      }));
      markedHandle.assertCurrent();
      markedHandle.savedBack?.assertCurrent();
      markedHandle.back.assertCurrent();
      const convertedRows = artCapture.convertedCatalogSources?.rows;
      if (!convertedRows?.length || !Object.isFrozen(convertedRows) || !admission) throw new ProjectError('changed');
      const cohort = Object.freeze({ publication, publicationOperation: publication.operation, qualification: admission,
        doc, sourceRevision, qualificationRevision: revision, assetMode, catalogContext, catalogExpectations,
        back: markedBack, targets, convertedRows, records: immutablePdfValue(captured.records) });
      const release = markedHandle.release.bind(markedHandle);
      markedHandle = null;
      material = null;
      releaseImageOwner(release);
      requireCurrent();
      if (!markedBack.isCurrent() || targets.some(({ receipt }) => !receipt.isTargetCurrent())) {
        throw new ProjectError('changed');
      }

      // Publish the new paint proofs together. Only the composition entries
      // own the watches, and the installed JPEG follows its replacement
      // proof before the previous entry watch is released.
      const retiredTargets = targets.map(({ entry }) => entry.checkedFrontReceipt?.releaseTarget);
      for (const { entry, item, receipt } of targets) {
        const paint = restoredConvertedPaints.get(receipt.converted);
        if (paint) paint.isCurrent = receipt.isTargetCurrent;
        entry.checkedFrontReceipt = receipt;
        item.painted = receipt.key;
      }
      markedLiveFrontCohort = cohort;
      receipts.clear();
      for (const dispose of retiredTargets) if (dispose) releaseImageOwner(dispose);
      if (!markedLiveFrontCohortIsCurrent(cohort)) {
        invalidateMarkedLiveFrontCohort();
        return;
      }
      for (const { entry, item, receipt } of targets) {
        if (markedLiveFrontCohort !== cohort || invalidMarkedLiveFrontCohorts.has(cohort)) break;
        if (needsCheckedTilePaint(item, receipt.model)) {
          receipt.canvas.style.visibility = '';
          clearTileRedrawPaint(item);
        }
        syncTileQuality(item, markedQuality.get(entry), false);
      }
      return;
    }
    const retainedMaterial = material;
    const retainedInput = checkedInput;
    const retainedOwner = checkedOwner;
    material = checkedInput = checkedOwner = null;
    releaseImageOwner(() => retainedMaterial.release());
    releaseImageOwner(() => retainedInput.release());
    releaseImageOwner(() => retainedOwner.release());
    requireCurrent();
    if ([...receipts.values()].some((receipt) => !receipt.isTargetCurrent())) throw new ProjectError('changed');
    for (const { item, entry } of owners) {
      const receipt = receipts.get(entry);
      if (!receipt) continue;
      if (!display) entry.checkedFrontReceipt = receipt;
      // The deck displays current checked fronts independently. Output still
      // requires a checked receipt for every tile in the same attempt.
      item.painted = receipt.key;
      if (needsCheckedTilePaint(item, receipt.model)) {
        receipt.canvas.style.visibility = '';
        clearTileRedrawPaint(item);
        const used = new Set(receipt.results.map(({ assetId }) => assetId));
        ordinaryDisplayPaints.set(entry, { canvas: receipt.canvas, model: receipt.model, key: receipt.key,
          copyIds: receipt.front.copyIds, generations: generations.filter(([id]) => used.has(id)) });
      }
    }
    if (!display) receipts.clear();
    if (frontFailures.size) {
      liveFrontFailure = { imageOperation: publication.operation, byTile: frontFailures,
        error: frontFailures.values().next().value, generations: attemptedGenerations };
      showCheckedFrontFailure();
    }
  } catch (error) {
    if (typeof error?.retryCleanup === 'function') {
      const retry = error.retryCleanup;
      const ownsMarkedRetry = marked && error instanceof AggregateError &&
        ['Live checked owner cleanup incomplete', 'Checked front and cleanup failed',
          'Checked live image preparation and cleanup failed'].includes(error.message);
      queueImageCleanup(ownsMarkedRetry ? retry : () => retry.call(error));
    }
    if (display) throw error;
    if (imagePublication === publication && imageFrameIsCurrent(publication.frame) && !signal.aborted &&
        (!marked || (liveFrontPreparation === attempt && !markedLiveInputsPending() &&
          currentHistoryContext() === catalogContext && historyExpectations === catalogExpectations))) {
      const primary = marked ? markedLivePreparationPrimary(error) : error;
      if (primary !== error) console.warn('[Images] Marked live preparation cleanup failed:', error);
      const roleFailure = selectedFrontOwner && primary instanceof ArtSourceError;
      const failureOwner = roleFailure ? selectedFrontOwner : affected;
      const failure = liveFrontProjectError(primary, failureOwner, roleFailure);
      const converted = marked || owners.some(({ tile }) => expectsConvertedSaveBase(tile));
      const byTile = converted ? null : ordinaryFailuresByTile(primary, owners.map(({ tile }) => tile));
      liveFrontFailure = { imageOperation: publication.operation, error: failure, generations: attemptedGenerations,
        wholeDeck: !byTile, byTile,
        ...(converted ? { admission: { context: catalogContext, expectations: catalogExpectations } } : {}) };
      showCheckedFrontFailure();
    }
  } finally {
    if (admission) liveCheckedAdmissions.delete(admission);
    for (const receipt of receipts.values()) releaseImageOwner(receipt.releaseTarget);
    receipts.clear();
    if (markedHandle) releaseImageOwner(() => markedHandle.release());
    if (material && !marked) releaseImageOwner(() => material.release());
    if (checkedInput) releaseImageOwner(() => checkedInput.release());
    if (checkedOwner) releaseImageOwner(() => checkedOwner.release());
    if (!display && (!marked || liveFrontPreparation === attempt)) {
      if (liveFrontPreparation === attempt) liveFrontPreparation = null;
      imagePublicationEpoch++;
      scheduleImagePublication();
      refreshPrintPreview();
    }
  }
}

/** The actual committed producer records, shared by Save and checked live
 * front preparation. Only Save may return these after its render fence.
 */
function captureProjectRecords(doc, revision, retainedImages = null, refusalEvidence = null, liveDoc = doc) {
  const byGroup = new Map();
  for (const item of state.deck) {
    if (!byGroup.has(item.editKey)) byGroup.set(item.editKey, item);
  }
  const back = state.back.original;
  const values = readSettings();
  const globals = globalRecordsOf(values);
  const text = historyBook.capture();
  if (doc.instance !== historyInstance || !text ||
      text.globalMode !== values[ERRATA_MODE_SETTING] || text.locale !== state.lang) {
    throw new ProjectError('binding-unavailable', { slot: 'text', reason: 'source' });
  }
  const composition = captureProjectComposition(doc, doc === liveDoc ? undefined : tilesOf(doc));
  const textRecord = captureProjectText(doc, text, liveDoc);
  const images = retainedImages ?? (doc.copies.length ? captureProjectImages(doc, revision, refusalEvidence)
    : { record: { byTile: [], byEdit: [] }, originals: new Map() });
  const printed = captureProjectPrintedRecords(doc, textRecord, values, globals, back?.id ?? null, images);
  const converted = images.convertedCatalogSources;
  if (converted && (converted.instance !== doc.instance || converted.revision !== revision)) throw new ProjectError('changed');
  if (back && converted && (images.originals.has(back.id) ||
      converted.rows.some(({ attachment }) => attachment.id === back.id)) &&
      !sameImageBytes(images.originals.get(back.id), back.bytes)) {
    throw new ProjectError('binding-unavailable', { slot: 'settings', reason: 'original-custody', role: 'back' });
  }
  const captured = {
    instance: doc.instance,
    revision,
    deck: doc,
    generatorOf: (editGroupId) => generatorOf(byGroup.get(editGroupId)),
    sourceIdOf: printed.sourceIdOf,
    ...(printed.unresolvedCatalogSources.length ? { unresolvedCatalogSources: printed.unresolvedCatalogSources } : {}),
    ...(converted ? { convertedCatalogSources: converted } : {}),
    records: {
      ...globals,
      text: textRecord,
      ...(selection && doc === liveDoc ? { selection: captureProjectSelection(doc) } : {}),
      composition,
      images: images.record,
      typography: printed.typography,
      settings: printed.settings,
    },
    originals: new Map([...images.originals, ...(back ? [[back.id, back.bytes]] : [])]),
  };
  if (liveDoc !== deckDoc || revision !== projectLiveRevision() || historyBook.pending || historyProjection !== null || historyProjectionFailed ||
      quantityTransaction || quantityViewIncomplete || state.deck.some(hasQuantityDraft)) throw new ProjectError('changed');
  return captured;
}

function captureSavedProviderText(captured, tiles) {
  const groups = new Set();
  for (const { tileId, editGroupId } of tiles) {
    const item = tilesById.get(tileId);
    const offline = currentOfflineSource(item.restoredSource, item.cardJson, item.artIndex);
    const recovered = compositionRows.get(item)?.checkedFrontReceipt?.catalogRecovery;
    if ((offline ?? recovered)?.localeProvenance === offlineCatalogModels.SAVED_PROVIDER_TEXT) groups.add(editGroupId);
  }
  if (groups.size) {
    captured.savedProviderText = Object.freeze(captured.records.text.byEdit
      .map(({ editGroupId }) => editGroupId).filter((id) => groups.has(id)));
  }
}

function expectsConvertedSaveBase(tile) {
  const item = tilesById.get(tile.tileId);
  if (!item) return false;
  const entry = compositionRows.get(item);
  const base = entry?.imageSource?.base;
  if (isConvertedImageSource(base) && base.artworkId === tile.artworkId) return true;
  const offline = currentOfflineSource(item.restoredSource, item.cardJson, item.artIndex);
  if (offline?.convertedRow && offline.artworkId === tile.artworkId) return true;
  return selectedArtworkFence(item) === 'converted' &&
    !(base?.kind === 'catalog' && base.artworkId === tile.artworkId &&
      compositionBindingIsCurrent(item, entry.binding) && imageBaseIsAvailable(item, base));
}

function markedSaveIssue(tile, slot, role, reason, path, code = 'binding-unavailable') {
  return { code, slot, role, reason, ...(path ? { path } : {}),
    tileId: tile.tileId, editGroupId: tile.editGroupId, copyIds: [...tile.copyIds] };
}

function markedSaveBaseIssue(tile, index, reason, code) {
  const path = index === null ? 'data.byTile' : `data.byTile[${index}].base`;
  return markedSaveIssue(tile, 'images', 'base', reason, path, code);
}

function markedSaveTargetIssue(tile, item, entry, index, evidence) {
  const { doc, publication, operation, sourceRevision } = evidence;
  const frame = publication?.frame;
  const frameTile = frame?.tiles[index];
  if (frame?.doc !== doc || frame.sourceRevision !== sourceRevision ||
      publication.publication.operation !== operation || publication.publication.doc !== doc || frameTile?.entry !== entry ||
      frameTile.tileId !== tile.tileId || frameTile.editGroupId !== tile.editGroupId ||
      !sameSourceValue(frameTile.copyIds, tile.copyIds)) return null;
  const receipt = entry.checkedFrontReceipt;
  const cohort = markedLiveFrontCohort;
  let target;
  if (receipt?.owner && receipt.doc === doc && receipt.imageOperation === operation && receipt.sourceRevision === sourceRevision) {
    target = { owner: receipt.front, model: receipt.model, canvas: receipt.canvas };
  } else if (cohort?.qualification && cohort.publication === publication && cohort.publicationOperation === operation &&
      cohort.doc === doc && cohort.sourceRevision === sourceRevision) {
    const marked = cohort.targets[index];
    if (marked) target = { owner: marked.owner, model: marked.receipt.model, canvas: marked.receipt.canvas };
  }
  if (!target?.canvas || target.model !== item.model || target.owner?.tileId !== tile.tileId ||
      target.owner.editGroupId !== tile.editGroupId || !sameSourceValue(target.owner.copyIds, tile.copyIds)) return null;
  const canvas = target.canvas;
  return canvas !== item.canvas || !canvas.isConnected || canvas.width !== CARD_WIDTH || canvas.height !== CARD_HEIGHT
    ? markedSaveIssue(tile, 'requires', 'front', 'front-target') : null;
}

function orderedMarkedSaveRefusal(evidence, primary) {
  if (primary instanceof ProjectError && ['pending', 'changed', 'cancelled'].includes(primary.code)) return primary;
  const { doc, revision, publication, operation, sourceRevision } = evidence;
  const requireCurrent = () => {
    if (doc !== deckDoc || revision !== projectLiveRevision() || publication !== imagePublication ||
        operation !== imagePublication?.operation || sourceRevision !== projectSourceRevision()) throw new ProjectError('changed');
  };
  requireCurrent();
  const tiles = checkedLiveProjectTiles(doc);
  if (markedLiveInputsPending() || state.deck.some((item) => item.drawn)) return primary;
  const groups = new Map(ownerOrderOf(doc).groupOrder.map((id, index) => [id, index]));
  const foregroundGroups = new Set();
  const issues = [];
  for (const [index, tile] of tiles.entries()) {
    const item = tilesById.get(tile.tileId);
    const entry = compositionRows.get(item);
    if (!entry || !compositionBindingIsCurrent(item, entry.binding)) continue;
    const { base, photo } = entry.imageSource ?? {};
    if (!base || base.artworkId !== tile.artworkId) {
      issues.push(markedSaveBaseIssue(tile, index, 'source-publication'));
    } else if (!imageBaseIsAvailable(item, base)) {
      const converted = isConvertedImageSource(base);
      issues.push(markedSaveBaseIssue(tile, index, converted ? 'converted-base-custody' : 'selected-original',
        converted ? 'slot' : 'binding-unavailable'));
    }
    if (item.customArtUrl && !committedArtGroups.has(tile.editGroupId) &&
        photo && photo === photoOriginals.get(item.customArtUrl) && photo.url === item.customArtUrl &&
        photo.pending === false && !photo.blob &&
        !foregroundGroups.has(tile.editGroupId)) {
      foregroundGroups.add(tile.editGroupId);
      issues.push(markedSaveIssue(tile, 'images', 'foreground', 'original-unavailable',
        `data.byEdit[${groups.get(tile.editGroupId)}].foreground`));
    }
    const target = markedSaveTargetIssue(tile, item, entry, index, evidence);
    if (target) issues.push(target);
  }
  requireCurrent();
  if (!issues.length) return primary;
  const primaryIssues = !primary ? [] : primary.code === 'unsupported' ? primary.details.issues :
    [{ ...primary.details, code: primary.code }];
  const sameIssue = (a, b) => a.tileId === b.tileId && a.editGroupId === b.editGroupId && a.slot === b.slot &&
    a.reason === b.reason && a.code === b.code && (!a.role || !b.role || a.role === b.role) &&
    (!a.path || !b.path || a.path === b.path);
  const ordered = primaryIssues.filter((issue) => {
    if (issue.slot === 'requires' && issue.reason === 'source-publication' && !issue.id &&
        issues.some((other) => other.slot === 'images' && other.role === 'base' &&
          other.tileId === issue.tileId && other.editGroupId === issue.editGroupId &&
          (issue.copyIds === undefined || sameSourceValue(issue.copyIds, other.copyIds)))) return false;
    return !issues.some((other) => sameIssue(issue, other) &&
      (issue.copyIds === undefined || sameSourceValue(issue.copyIds, other.copyIds)));
  });
  ordered.push(...issues);
  const positions = new Map(tiles.map(({ tileId }, index) => [tileId, index]));
  const position = (issue) => positions.get(issue.tileId) ?? tiles.length;
  ordered.sort((a, b) => position(a) - position(b) ||
    Number(b.slot === 'images') - Number(a.slot === 'images'));
  return new ProjectError('unsupported', { issues: ordered });
}

/** Repair focuses an existing control. Failed reveal uses the controller's
 * same-revision invoker fallback.
 */
function revealProjectOwner(owner) {
  const foreground = owner?.role === 'foreground' && owner.reason === 'original-unavailable' &&
    /^data\.byEdit\[(\d+)\]\.foreground$/.exec(owner.path ?? '');
  const unindexedConvertedBase = owner?.role === 'base' && owner.reason === 'converted-base-coverage' &&
    owner.path === 'data.byTile' && typeof owner.tileId === 'string' && typeof owner.editGroupId === 'string' &&
    Array.isArray(owner.copyIds);
  if (owner?.slot === 'images' && owner.role !== 'project-budget' && owner.code !== 'limit' &&
      (foreground || unindexedConvertedBase || owner.reason === 'selected-original' ||
        /^data\.byTile\[\d+\]\.base(?:\.|$)/.test(owner.path ?? ''))) {
    const preferRetry = owner.code === 'slot' && owner.reason === 'converted-base-custody' &&
      typeof owner.tileId === 'string' && owner.tileId !== '' &&
      /^data\.byTile\[\d+\]\.base$/.test(owner.path ?? '');
    revealProjectPhotoControl(owner, foreground ? Number(foreground[1]) : null, preferRetry);
    return;
  }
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

function revealProjectPhotoControl(owner, foregroundIndex = null, preferRetry = false) {
  const doc = deckDoc;
  const item = tilesById.get(owner.tileId);
  const tile = tileOf(doc, owner.tileId);
  const upload = item?.uploadArtButton;
  const retry = preferRetry ? item?.qualityRetry : null;
  const grid = dom.previewGrid;
  const isCurrent = () => doc === deckDoc && item && tile && tilesById.get(owner.tileId) === item &&
    item.editKey === tile.editGroupId && (owner.editGroupId === undefined || owner.editGroupId === tile.editGroupId) &&
    (owner.copyId === undefined || tile.copyIds.includes(owner.copyId)) &&
    (owner.copyIds === undefined || (Array.isArray(owner.copyIds) &&
      owner.copyIds.length === tile.copyIds.length && tile.copyIds.every((id, i) => id === owner.copyIds[i]))) &&
    item.copyIds.length === tile.copyIds.length && tile.copyIds.every((id, i) => id === item.copyIds[i]) &&
    (foregroundIndex === null || (ownerOrderOf(doc).groupOrder[foregroundIndex] === tile.editGroupId &&
      !committedArtGroups.has(tile.editGroupId) && item.customArtUrl &&
      photoOriginals.get(item.customArtUrl)?.pending === false && !photoOriginals.get(item.customArtUrl).blob)) &&
    grid?.isConnected && !grid.inert && item.cardEl?.parentElement === grid;
  const isEnabled = (target) => target?.isConnected && item.cardEl.contains(target) &&
    target.matches(target === retry ? '.tile-quality-retry' : '.btn-upload-art') &&
    !target.matches(':disabled, [aria-disabled="true"]');
  if (!isCurrent() || (!isEnabled(upload) && !isEnabled(retry))) {
    throw new Error('Project photo repair control is unavailable');
  }
  if (grid.hidden) {
    const cards = document.querySelector('#view-switch input[name="view"][value="cards"]');
    if (!cards?.isConnected || cards.disabled) throw new Error('Cards view is unavailable');
    cards.checked = true;
    cards.dispatchEvent(new Event('change', { bubbles: true }));
  }
  if (!isCurrent()) throw new Error('Project photo repair control is unavailable');
  const hidden = '[hidden], [inert], [aria-hidden="true"]';
  const retryVisible = isEnabled(retry) && !retry.closest(hidden) && retry.getClientRects().length > 0 &&
    retry.ownerDocument.defaultView.getComputedStyle(retry).visibility === 'visible';
  const target = retryVisible ? retry : upload;
  if (!isEnabled(target) || target.closest(hidden)) {
    throw new Error('Project photo repair control is unavailable');
  }
  target.focus();
  if (!isCurrent() || !isEnabled(target) || document.activeElement !== target) {
    throw new Error('Project photo repair control could not be focused');
  }
}

/** The candidate's settings must be representable by the existing controls.
 * This only prepares values, with no event dispatch or preference writes.
 */
function prepareProjectControls(records) {
  const current = Object.freeze(readSettings());
  const values = Object.freeze({ ...controlValuesOf(records.settings), ...globalControlValuesOf(records, current) });
  if (Object.keys(values).length !== Object.keys(current).length) {
    throw new ProjectError('binding-unavailable', { slot: 'settings', reason: 'control' });
  }
  const representable = (element, radios, value) => {
    if (!element) return radios.filter((radio) => radio.value === value).length === 1;
    if (element.tagName === 'SELECT') return [...element.options].some((option) => option.value === value);
    if (element.type === 'range' || element.type === 'text') {
      const detached = element.cloneNode(false);
      detached.value = String(value);
      return element.type === 'range' ? Number(detached.value) === value : detached.value === value;
    }
    return element.type === 'checkbox' && typeof value === 'boolean';
  };
  const targets = [];
  for (const key of Object.keys(current)) {
    const value = values[key];
    const el = document.getElementById(key);
    const radios = el ? [] : [...document.getElementsByName(key)].filter((radio) => radio.type === 'radio');
    if (!Object.hasOwn(values, key) || typeof value !== typeof current[key] || !representable(el, radios, value)) {
      throw new ProjectError('binding-unavailable', { slot: 'settings', reason: 'control', path: key });
    }
    const before = el ? (el.type === 'checkbox' ? el.checked : el.value) :
      Object.freeze(radios.map((radio) => radio.checked));
    targets.push(Object.freeze({ key, element: el, radios: Object.freeze(radios), value, before }));
  }
  const assertTargets = () => {
    for (const { key, element, radios, value } of targets) {
      if (document.getElementById(key) !== element) throw new ProjectError('changed');
      if (!element) {
        const now = [...document.getElementsByName(key)].filter((radio) => radio.type === 'radio');
        if (now.length !== radios.length || now.some((radio, i) => radio !== radios[i])) throw new ProjectError('changed');
      }
      if (!representable(element, radios, value)) throw new ProjectError('changed');
    }
  };
  const assertOldValues = () => {
    assertTargets();
    for (const { element, radios, before } of targets) {
      if (element ? !Object.is(element.type === 'checkbox' ? element.checked : element.value, before) :
          radios.some((radio, i) => radio.checked !== before[i])) throw new ProjectError('changed');
    }
  };
  const applied = (expected) => {
    const observed = readSettings();
    return Object.keys(observed).length === Object.keys(expected).length &&
      Object.keys(expected).every((key) => Object.is(observed[key], expected[key]));
  };
  // Property assignments only: no attributes, events, translation, redraw or
  // preference persistence. The old values are retained through validation.
  const rollback = () => {
    assertTargets();
    for (const { element, radios, before } of targets) {
      if (!element) radios.forEach((radio, i) => { radio.checked = before[i]; });
      else if (element.type === 'checkbox') element.checked = before;
      else element.value = before;
    }
    assertOldValues();
    if (!applied(current)) throw new ProjectError('changed');
  };
  return Object.freeze({ values, current, targets: Object.freeze(targets), assertTargets, assertOldValues,
    stage() {
      assertOldValues();
      try {
        for (const { element, radios, value } of targets) {
          if (!element) radios.find((radio) => radio.value === value).checked = true;
          else if (element.type === 'checkbox') element.checked = value;
          else element.value = String(value);
        }
        if (!applied(values)) throw new ProjectError('binding-unavailable', { slot: 'settings', reason: 'control-commit' });
      } catch (error) {
        rollback();
        throw error;
      }
    },
    rollback,
  });
}

/** The app-owned settings side of a root transaction. Stage only the logical
 * runtime settings: connected control/view publication belongs to the final
 * sealed whole-root install. Old references survive an invisible rollback.
 */
function prepareRootSettings(frame, controls, history, back, selectionOwner, projection, operation, signal, requireCurrent) {
  const { settings, quality, text } = frame.rows.records;
  const { values } = controls;
  const snapshot = projection.data.descriptor;
  const expectedSelectionTicket = Object.freeze({
    instance: projection.instance, revision: projection.revision, generation: projection.pairGeneration,
    sha256: snapshot?.sha256 ?? null, snapshot,
  });
  if (back.mode !== settings.back.mode || (back.original?.id ?? null) !== settings.back.attachmentId ||
      (settings.back.attachmentId !== null && (!back.customImage || !back.customFile))) {
    throw new ProjectError('binding-unavailable', { slot: 'settings', path: 'data.back.attachmentId', reason: 'back-consumer' });
  }
  const next = {
    lang: settings.lang, useMagicWording: settings.useMagicWording, showNormal: settings.showNormal,
    watermark: { ...settings.watermark },
    cardText: {
      editionChoice: values['edition-choice'], editionCustom: values['edition-custom'],
      setCodeChoice: settings.setCode.choice, setCodeCustom: settings.setCode.custom,
      passcodeChoice: settings.passcode.choice, passcodeCustom: settings.passcode.custom,
    },
    back: { ...back },
    pdf: {
      format: settings.pdf.format, imageFormat: values[PDF_IMAGE_FORMAT_CONTROL],
      scale: settings.pdf.scale, gap: settings.pdf.gap,
      safetyMargin: settings.pdf.safetyMargin, cutBorder: settings.pdf.cutBorder,
      cropMarks: settings.pdf.cropMarks, bleed: settings.pdf.bleed, registrationMarks: settings.pdf.registrationMarks,
    },
    assetMode: quality.assetMode,
  };
  if (history.book.globalMode !== text.globalMode || history.book.locale !== settings.lang) {
    throw new ProjectError('binding-unavailable', { slot: 'text', reason: 'restore-source' });
  }
  const keys = Object.keys(next);
  const before = Object.fromEntries(keys.map((key) => [key, state[key]]));
  const fieldsOf = (settingsState) => Object.fromEntries(keys.map((key) => {
    const value = settingsState[key];
    return [key, value && typeof value === 'object' ? Object.freeze({ ...value }) : value];
  }));
  const beforeFields = fieldsOf(before);
  const nextFields = fieldsOf(next);
  const matches = (refs, fields) => keys.every((key) => {
    const value = state[key];
    return Object.is(value, refs[key]) && (value === null || typeof value !== 'object' ||
      Object.keys(value).length === Object.keys(fields[key]).length &&
      Object.keys(fields[key]).every((field) => Object.is(value[field], fields[key][field])));
  });
  const oldDoc = deckDoc;
  const oldBook = historyBook;
  const oldInstance = historyInstance;
  const oldMode = historyModeIntent;
  const oldReference = historyReferenceState;
  const oldContext = historyReceiptContext;
  const oldExpectations = historyExpectations;
  let phase = 'prepared';
  const assertCurrent = () => {
    requireCurrent();
    controls.assertOldValues();
    if (phase !== 'prepared' || !sameSourceValue(readSettings(), controls.current) ||
        !matches(before, beforeFields) || historyModeIntent !== oldMode || historyInstance !== oldInstance ||
        historyReferenceState !== oldReference || historyReceiptContext !== oldContext ||
        historyExpectations !== oldExpectations) throw new ProjectError('changed');
  };
  const rollback = (ownerOperation) => {
    if (ownerOperation !== operation || !['staged', 'validated'].includes(phase) || deckDoc !== oldDoc || historyBook !== history.book ||
        historyInstance !== frame.nextDoc.instance || !matches(next, nextFields) || historyModeIntent !== text.globalMode ||
        historyExpectations !== oldExpectations) {
      throw new ProjectError('changed');
    }
    Object.assign(state, before);
    historyBook = oldBook;
    historyInstance = oldInstance;
    historyModeIntent = oldMode;
    historyReferenceState = oldReference;
    historyReceiptContext = oldContext;
    phase = 'rolled-back';
  };
  return Object.freeze({
    controls, assertCurrent,
    stage(ownerOperation) {
      if (ownerOperation !== operation || signal.aborted) throw new ProjectError('changed');
      assertCurrent();
      Object.assign(state, next);
      historyBook = history.book;
      historyInstance = frame.nextDoc.instance;
      historyModeIntent = text.globalMode;
      historyReferenceState = null;
      historyReceiptContext = null;
      phase = 'staged';
    },
    rollback,
    // Only the actual newly installed root and native controls can finalize
    // this transaction. Until then the previous settings owner is retained.
    validate(ownerOperation) {
      if (ownerOperation !== operation || signal.aborted || phase !== 'staged' || deckDoc !== frame.nextDoc ||
          historyBook !== history.book || historyInstance !== frame.nextDoc.instance || !matches(next, nextFields) ||
          historyModeIntent !== text.globalMode || historyExpectations !== oldExpectations) throw new ProjectError('changed');
      controls.assertTargets();
      const applied = readSettings();
      if (Object.keys(applied).length !== Object.keys(values).length ||
          Object.keys(values).some((key) => !Object.is(applied[key], values[key]))) {
        throw new ProjectError('binding-unavailable', { slot: 'settings', reason: 'control-commit' });
      }
      const pair = selectionOwner.getState().pair;
      if (selection !== selectionOwner || !selectionOwner.isCurrent(expectedSelectionTicket) ||
          pair?.formatId !== frame.rows.records.selection.formatId || pair?.banlistId !== frame.rows.records.selection.banlistId) {
        throw new ProjectError('binding-unavailable', { slot: 'selection', reason: 'restore-owner' });
      }
      const tiles = checkedLiveProjectTiles(frame.nextDoc);
      bindHistoryReference();
      if (frame.rows.groups.some(({ textRow }) => textRow.history !== null) && !currentHistoryContext()) {
        throw new ProjectError('binding-unavailable', { slot: 'text', reason: 'history-context' });
      }
      if (historyBook.pending || historyProjection !== null || historyProjectionFailed ||
          (tiles.length > 0 && (!historyViewIsCurrent() || historyPublished.rows.size !== frame.rows.groupOrder.length ||
            tiles.some((tile) => !historyRowFor(tilesById.get(tile.tileId), historyPublished))))) {
        throw new ProjectError('binding-unavailable', { slot: 'text', reason: 'projection' });
      }
      phase = 'validated';
    },
    commit(ownerOperation) {
      if (ownerOperation !== operation || phase !== 'validated') return false;
      phase = 'committed';
      return true;
    },
    discard(ownerOperation) {
      if (ownerOperation !== operation || phase === 'committed' || phase === 'discarded') return false;
      if (phase === 'staged' || phase === 'validated') rollback(ownerOperation);
      phase = 'discarded';
      return true;
    },
  });
}

/** Restore the checked C06 source book into an inactive new owner. Its sparse
 * manual edits belong to the same group, independently of the source row.
 */
function prepareProjectHistory(frame) {
  const { rows, nextDoc } = frame;
  const text = rows.records.text;
  const book = createRootHistoryBook(nextDoc.instance);
  const origins = new Map(rows.origins.map(({ editGroupId, origin, canonicalId }) => [editGroupId, { origin, canonicalId }]));
  try {
    book.restore(text, origins, rows.language);
  } catch {
    throw new ProjectError('binding-unavailable', { slot: 'text', reason: 'restore-source' });
  }
  const captured = book.capture();
  if (!captured || captured.rows.size !== rows.groupOrder.length || captured.globalMode !== text.globalMode ||
      captured.locale !== rows.language) throw new ProjectError('binding-unavailable', { slot: 'text', reason: 'restore-source' });
  const edits = new CardEdits();
  const expected = [];
  const composed = rows.groups.map(({ editGroupId, textRow, compositionRow, typographyRow, settingsRow }) => {
    const record = { ...textRow.manual, ...textRow.literal?.manual };
    if (Object.keys(compositionRow.overrides).length) record.composition = compositionRow.overrides;
    const defaults = defaultTypography(editGroupId);
    for (const key of Object.keys(defaults)) {
      if (key === 'editGroupId' || key === 'edition' || !Object.hasOwn(typographyRow, key)) continue;
      if (EDITOR_TYPOGRAPHY_FIELDS.includes(key) || typographyRow[key] !== defaults[key]) {
        record[key] = typographyRow[key];
      }
    }
    if (!Object.hasOwn(typographyRow, 'namePreset')) record.nameOutline = typographyRow.nameOutline;
    // The native group edition control uses the existing literal choices.
    // Preserve all custom strings, including those of inactive choices.
    const edition = typographyRow.edition;
    const editionChoice = edition.choice === 'inherit' ? '' :
      ['none', 'custom'].includes(edition.choice) ? edition.choice : resolveEdition(edition, rows.records.typography.globalEdition).text;
    try {
      if (normalizeEditionChoice(editionChoice, { group: true }) !== edition.choice) throw new Error('Edition choice changed');
    } catch {
      throw new ProjectError('binding-unavailable', { slot: 'typography', reason: 'restore-edition-control', editGroupId });
    }
    if (editionChoice) record.editionChoice = editionChoice;
    if (edition.custom !== '') record.editionCustom = edition.custom;
    for (const key of ['setCode', 'passcode', 'watermarkText']) {
      const { choice, custom } = settingsRow[key];
      if (choice !== 'inherit') record[`${key}Choice`] = choice;
      if (custom !== '') record[`${key}Custom`] = custom;
    }
    const committed = immutablePdfValue(record);
    const printed = capturePrintedChoices(committed, { editGroupId });
    if (Object.keys(printed).some((key) => printed[key].choice !== settingsRow[key].choice ||
        printed[key].custom !== settingsRow[key].custom)) {
      throw new ProjectError('binding-unavailable', { slot: 'settings', reason: 'restore-printed-choice', editGroupId });
    }
    if (Object.keys(committed).length) edits.set(editGroupId, committed);
    expected.push(composeRow(textRow, committed));
    const source = captured.rows.get(editGroupId);
    if (!source) throw new ProjectError('binding-unavailable', { slot: 'text', reason: 'restore-source', editGroupId });
    return composeRow(source, committed);
  });
  if (!sameSourceValue(textRecordOf(text.globalMode, composed), textRecordOf(text.globalMode, expected))) {
    throw new ProjectError('binding-unavailable', { slot: 'text', reason: 'restore-source' });
  }
  return Object.freeze({ book, edits });
}

/** The candidate's staged back copy supplies both the display element and
 * its original Blob/bytes. No part is borrowed from the current back. */
async function prepareProjectBack(candidate, frame, operation, signal, requireCurrent) {
  const { mode, attachmentId } = frame.rows.records.settings.back;
  if (attachmentId === null) {
    return Object.freeze({ state: { mode, customImage: null, customFile: null, original: null }, discard() {} });
  }
  const owner = { slot: 'settings', path: 'data.back.attachmentId', attachmentId };
  const requireCustody = () => {
    requireCurrent();
    if (!hasStageCustody(candidate, operation, signal)) {
      throw new ProjectError('binding-unavailable', { ...owner, reason: 'stage-custody' });
    }
  };
  requireCustody();
  const row = candidate.parts.attachments.find((entry) => entry.id === attachmentId);
  const original = candidate.staged.get(attachmentId);
  if (!row || !(original?.bytes instanceof Uint8Array) || original.bytes.byteLength !== row.byteLength ||
      original.byteLength !== row.byteLength || original.mime !== row.mime ||
      original.widthPx !== row.widthPx || original.heightPx !== row.heightPx) {
    throw new ProjectError('binding-unavailable', { ...owner, reason: 'back-original' });
  }
  const bytes = original.bytes;
  if (await attachmentIdOf(bytes) !== attachmentId) throw new ProjectError('binding-unavailable', { ...owner, reason: 'back-original' });
  requireCustody();
  const file = new Blob([bytes], { type: row.mime });
  let image;
  try {
    image = await decodeImageBlob(file, signal);
    requireCustody();
    if (image.naturalWidth !== row.widthPx || image.naturalHeight !== row.heightPx) {
      throw new ProjectError('binding-unavailable', { ...owner, reason: 'back-dimensions' });
    }
    return Object.freeze({ state: { mode, customImage: image, customFile: file, original: { id: attachmentId, bytes } },
      discard() { image.removeAttribute('src'); } });
  } catch (error) {
    image?.removeAttribute('src');
    if (signal.aborted) throw new ProjectError('cancelled');
    if (error instanceof ProjectError) throw error;
    throw new ProjectError('binding-unavailable', { ...owner, reason: 'back-decode' });
  }
}

/** Retain independent original bytes from the actual checked P07 bundle and
 * back owner alongside the already verified front/font material. No URL or
 * installed image is acquired here; the complete composer still needs the
 * retained selected image entries from its verified resource producer.
 */
function prepareProjectOriginalMaterial(candidate, frame, verified, bundle, back, signal) {
  verified.assertCurrent();
  const assertArtCurrent = bundle.art.bindCheckedRecord(frame.rows);
  const { plan } = bundle;
  if (plan.data !== verified.artPlan.data || !sameSourceValue(plan, verified.artPlan)) {
    throw new ProjectError('binding-unavailable', { slot: 'images', reason: 'checked-plan-association' });
  }
  const { originals } = bundle.art.captureCheckedProject(frame.rows, { acceptsBlank: (tileId) =>
    frame.rows.tiles.some((row) => row.tileId === tileId && checkedUploadWithoutBase(row, frame.rows.projectVersion)) });
  const attachmentRows = new Map(candidate.parts.attachments.map((row) => [row.id, row]));
  const ids = [...new Set(plan.references.map(({ attachmentId }) => attachmentId))];
  const backAttachmentId = frame.rows.records.settings.back.attachmentId;
  if (plan.data !== frame.rows.records.images || originals.size !== ids.length || ids.some((id) => !originals.has(id))) {
    throw new ProjectError('binding-unavailable', { slot: 'images', reason: 'original-custody' });
  }
  const rows = ids.map((id) => bundle.art.rowOf(id));
  if (backAttachmentId !== null) {
    const original = back.original;
    const row = attachmentRows.get(backAttachmentId);
    const shared = originals.get(backAttachmentId);
    if (!original || original.id !== backAttachmentId || !(original.bytes instanceof Uint8Array) ||
        !row || row.byteLength !== original.bytes.byteLength ||
        (shared && (shared.byteLength !== original.bytes.byteLength || shared.some((byte, i) => byte !== original.bytes[i])))) {
      throw new ProjectError('binding-unavailable', { slot: 'settings', reason: 'original-custody', attachmentId: backAttachmentId });
    }
    if (!shared) {
      rows.push(row);
      originals.set(backAttachmentId, new Uint8Array(original.bytes));
    }
  }
  for (const row of rows) {
    const bytes = originals.get(row.id);
    const checked = attachmentRows.get(row.id);
    if (!checked || !(bytes instanceof Uint8Array) || bytes.byteLength !== row.byteLength ||
        !['mime', 'byteLength', 'widthPx', 'heightPx'].every((key) => checked[key] === row[key])) {
      throw new ProjectError('binding-unavailable', { slot: 'images', reason: 'original-custody', attachmentId: row.id });
    }
  }
  const art = Object.freeze({ record: plan.data, plan, rows: immutablePdfValue(rows),
    originalIds: Object.freeze([...originals.keys()]), backMode: back.mode, backAttachmentId });
  let closed = false;
  let inRaster = false;
  const requireOpen = () => {
    if (signal.aborted) throw new ProjectError('cancelled');
    if (closed) throw new ProjectError('changed');
  };
  const assertCheckedMaterial = () => {
    requireOpen();
    verified.assertCurrent();
    assertArtCurrent();
    verified.assertCurrent();
  };
  assertCheckedMaterial();
  return Object.freeze({ ...verified, art,
    assertCurrent() {
      if (inRaster) requireOpen();
      else assertCheckedMaterial();
    },
    // Inner glyph and layer guards share one complete snapshot check during
    // a synchronous private raster. Confirm it again before retaining pixels.
    withCheckedRaster(paint) {
      assertCheckedMaterial();
      if (inRaster) throw new ProjectError('changed');
      inRaster = true;
      let result;
      try {
        result = paint();
      } finally {
        inRaster = false;
      }
      assertCheckedMaterial();
      return result;
    },
    copyBytes(identity) {
      assertCheckedMaterial();
      return verified.copyBytes(identity);
    },
    copyOriginal(id) {
      assertCheckedMaterial();
      const bytes = originals.get(id);
      if (!bytes) throw new ProjectError('binding-unavailable', { slot: 'images', reason: 'original-custody', attachmentId: id });
      return new Uint8Array(bytes);
    },
    copyCatalogBase(row, front, provenance) {
      assertCheckedMaterial();
      const index = frame.rows.tiles.indexOf(row);
      const base = row?.imageRow.base;
      const drawn = plan.tiles[index];
      const bytes = originals.get(base?.attachmentId);
      if (frame.rows.projectVersion !== CONVERTED_PROJECT_VERSION || index < 0 || verified.fronts[index] !== front ||
          !base || (base.provenance ?? null) !== provenance || drawn?.tileId !== row.tileId ||
          drawn.editGroupId !== row.editGroupId || drawn.base?.artworkId !== row.artworkId ||
          drawn.base.attachmentId !== base.attachmentId || !sameSourceValue(front.copyIds, row.copies.map(({ copyId }) => copyId)) ||
          (provenance === CONVERTED_CATALOG_PROVENANCE && attachmentRows.get(base.attachmentId)?.mime !== 'image/jpeg') ||
          !(bytes instanceof Uint8Array)) {
        throw new ProjectError('binding-unavailable', { slot: 'images', reason: 'selected-base-owner',
          tileId: row?.tileId, editGroupId: row?.editGroupId });
      }
      return new Uint8Array(bytes);
    },
    release() { closed = true; originals.clear(); verified.release(); },
  });
}

const sameNodes = (parent, nodes) => parent.childNodes.length === nodes.length &&
  nodes.every((node, i) => parent.childNodes[i] === node);

/** The old root stays owned by the app until the checked Open is accepted. */
function captureActiveProjectRoot() {
  checkedLiveProjectTiles(deckDoc);
  const mount = document.getElementById('selection-mount');
  if (!selection || !selectionView || !mount?.isConnected) {
    throw new ProjectError('binding-unavailable', { slot: 'selection', reason: 'restore-owner' });
  }
  return Object.freeze({
    doc: deckDoc, revision: projectLiveRevision(), book: historyBook,
    controls: Object.freeze(readSettings()), back: state.back,
    deck: state.deck, tiles: tilesById, edits: state.textOverrides,
    photos: state.photosByGroup, choices: state.errataByGroup, types: state.customTypesByGroup,
    photoOriginals, committedArtGroups, sectionHeads,
    groups: registeredHistoryGroups, reselect: historyReselect, retries: historyRetries,
    history: historyPublished, images: imagePublication, imageFailure: imagePublicationFailure,
    selection, view: selectionView, mount, mountParent: mount.parentNode, mountNext: mount.nextSibling,
    nextUid: uidCounter,
    grid: dom.previewGrid, gridNodes: Object.freeze([...dom.previewGrid.childNodes]),
    sheets: dom.printPreview, sheetNodes: Object.freeze([...dom.printPreview.childNodes]),
  });
}

function projectRootIsCurrent(root) {
  return deckDoc === root.doc && historyBook === root.book && projectLiveRevision() === root.revision &&
    state.deck === root.deck && tilesById === root.tiles && state.textOverrides === root.edits &&
    state.photosByGroup === root.photos && state.errataByGroup === root.choices &&
    state.customTypesByGroup === root.types && state.back === root.back && photoOriginals === root.photoOriginals &&
    committedArtGroups === root.committedArtGroups &&
    sectionHeads === root.sectionHeads &&
    registeredHistoryGroups === root.groups && historyReselect === root.reselect && historyRetries === root.retries &&
    historyPublished === root.history && imagePublication === root.images && imagePublicationFailure === root.imageFailure &&
    selection === root.selection && selectionView === root.view && uidCounter === root.nextUid &&
    document.getElementById('selection-mount') === root.mount && root.mount.parentNode === root.mountParent &&
    root.mount.nextSibling === root.mountNext && root.mount.isConnected &&
    root.grid === dom.previewGrid && document.getElementById('preview-grid') === root.grid &&
    root.grid.isConnected && sameNodes(root.grid, root.gridNodes) &&
    root.sheets === dom.printPreview && document.getElementById('print-preview') === root.sheets &&
    root.sheets.isConnected && sameNodes(root.sheets, root.sheetNodes) &&
    sameSourceValue(readSettings(), root.controls);
}

/** Capture the actual shell translations that ordinary applyTranslations
 * would apply, leaving the retired view and detached candidate alone.
 */
function projectLocaleWrites(lang, retiring) {
  const writes = [[document.documentElement, 'lang', lang, true]];
  for (const [source, key, attribute] of [
    ['data-i18n', 'textContent', false],
    ['data-i18n-placeholder', 'placeholder', true],
    ['data-i18n-aria-label', 'aria-label', true],
  ]) {
    for (const node of document.querySelectorAll(`[${source}]`)) {
      if (retiring.some((parent) => parent.contains(node)) || node.parentElement?.closest('[data-i18n]')) continue;
      // Translating labels must never remove a setting control or change a
      // selected option's value by replacing its implicit label-as-value.
      if (!attribute && ((node.tagName === 'OPTION' && !node.hasAttribute('value')) ||
          node.querySelector('input, select, textarea, button, option'))) {
        throw new ProjectError('binding-unavailable', { slot: 'settings', reason: 'restore-locale-control' });
      }
      const textKey = node.getAttribute(source);
      writes.push([node, key, t(lang, textKey), attribute, source, textKey]);
    }
  }
  if (dom.deckInputHint) writes.push([dom.deckInputHint, 'textContent',
    t(lang, isMacPlatform() ? 'deckShortcutHintMac' : 'deckShortcutHintOther')]);
  return writes;
}

/** Prepare the actual candidate mount/grid and native shell without
 * changing their connected counterparts. A visible print view still needs
 * the print-preview owner's independent root/epoch replacement capability.
 */
function prepareProjectShell(frame, oldRoot, controls) {
  const { settings } = frame.rows.records;
  const cardsView = () => oldRoot.sheets.hidden && !oldRoot.grid.hidden &&
    dom.viewSwitch.querySelector('input:checked')?.value === 'cards';
  if (!cardsView() || activePdfExport) {
    throw new ProjectError('binding-unavailable', { slot: 'deck', reason: 'restore-output-owner' });
  }
  const root = document.createDocumentFragment();
  const mount = oldRoot.mount.cloneNode(false);
  const grid = oldRoot.grid.cloneNode(false);
  root.append(mount, grid);
  const { values } = controls;
  const totals = sectionTotals(frame.nextDoc);
  const showLargeWarning = totals.total > 54 && !state.hasPythonBackend;
  const retiring = [oldRoot.mount, oldRoot.grid, oldRoot.sheets];
  const localeChanged = settings.lang !== state.lang;
  const read = (node, key, attribute) => attribute ? node.getAttribute(key) : node[key];
  const write = (node, key, value, attribute) => {
    if (!attribute) node[key] = value;
    else if (value === null) node.removeAttribute(key);
    else node.setAttribute(key, value);
  };
  const writes = [
    ...(localeChanged ? projectLocaleWrites(settings.lang, retiring) : []),
    [dom.editionCustom, 'hidden', values['edition-choice'] !== 'custom'],
    [dom.setCodeCustom, 'hidden', values['set-code-choice'] !== 'custom'],
    [dom.passcodeCustom, 'hidden', values['passcode-choice'] !== 'custom'],
    [dom.backUploadGroup, 'hidden', settings.back.mode !== 'custom'],
    [dom.pdfScaleValue, 'textContent', `${settings.pdf.scale}%`],
    [dom.pdfGapValue, 'textContent', `${settings.pdf.gap} mm`],
    [dom.pdfCutBorderValue, 'textContent', `${settings.pdf.cutBorder} mm`],
    [dom.pdfCropMarks, 'disabled', settings.pdf.registrationMarks],
    [dom.previewEmpty, 'hidden', totals.total > 0],
    [dom.totalCardsBadge, 'textContent', t(settings.lang, 'totalCardsBadge', { count: totals.total })],
    [dom.sectionCounts, 'textContent', t(settings.lang, 'sectionCounts', totals)],
    [dom.deckAnnouncer, 'textContent', ''],
    [dom.largeDeckWarning, 'hidden', !showLargeWarning],
    ...(showLargeWarning ? [[dom.largeDeckWarningText, 'textContent',
      t(settings.lang, 'largeDeckWarning', { count: totals.total })]] : []),
    [dom.errataModeUnavailable, 'hidden', true],
    [dom.errataModeProjectionFailed, 'hidden', true],
    [dom.exportPdfBtn, 'disabled', true],
    [dom.exchangeYdkBtn, 'disabled', true],
    [dom.exchangeYdkeBtn, 'disabled', true],
  ].map(([node, key, value, attribute = false, source, textKey]) => {
    if (!node?.isConnected) throw new ProjectError('binding-unavailable', { slot: 'settings', reason: 'restore-shell' });
    return { node, key, value, attribute, source, textKey, before: read(node, key, attribute),
      parent: node.parentNode, next: node.nextSibling,
      children: key === 'textContent' ? [...node.childNodes] : null };
  });
  let published = false;
  let candidateNodes = null;
  const assertCurrent = () => {
    if (!cardsView() || activePdfExport ||
        writes.some(({ node, key, attribute, source, textKey, before, parent, next, children }) => !node.isConnected ||
          (node.id && document.getElementById(node.id) !== node) || node.parentNode !== parent || node.nextSibling !== next ||
          read(node, key, attribute) !== before || (source && node.getAttribute(source) !== textKey) ||
          (children && !sameNodes(node, children)))) throw new ProjectError('changed');
  };
  const assertPublishable = () => {
    assertCurrent();
    // Removing a focused node can synchronously run blur handlers. Only
    // ordinary native elements may cross this private publication boundary.
    const changedControls = controls.targets.flatMap(({ element, radios }) => element ? [element] : radios);
    const affected = [...retiring, ...changedControls, ...writes.map(({ node }) => node), dom.backFileInput];
    const active = document.activeElement;
    const custom = (node) => node.localName.includes('-') || node.hasAttribute('is');
    const removed = [...retiring, mount, grid, ...writes.filter(({ children }) => children).map(({ node }) => node)];
    if (affected.some((node) => !node?.isConnected || custom(node)) ||
        [...retiring, ...changedControls, dom.backFileInput].some((node) => node.contains(active)) ||
        writes.some(({ node, key, value }) => node.contains(active) &&
          (key === 'textContent' ? node !== active : (key === 'hidden' || key === 'disabled') && value === true)) ||
        removed.some((node) => [node, ...node.querySelectorAll('*')].some(custom))) {
      throw new ProjectError('changed');
    }
  };
  return Object.freeze({
    root, mount, grid, localeChanged, assertCurrent, assertPublishable,
    publish() {
      // All shape, focus, value, route and runtime checks are complete. No
      // callback, await or ordinary view update belongs in these native writes.
      published = true;
      candidateNodes = [...grid.childNodes];
      oldRoot.mount.replaceWith(mount);
      oldRoot.grid.replaceChildren(...candidateNodes);
      oldRoot.sheets.replaceChildren();
      for (const { node, key, value, attribute } of writes) {
        if (read(node, key, attribute) !== value) write(node, key, value, attribute);
      }
    },
    rollback() {
      if (!published) return;
      for (const { node, key, before, attribute, children } of [...writes].reverse()) {
        if (children) {
          if (!sameNodes(node, children)) node.replaceChildren(...children);
        } else if (read(node, key, attribute) !== before) write(node, key, before, attribute);
      }
      if (!sameNodes(oldRoot.sheets, oldRoot.sheetNodes)) oldRoot.sheets.replaceChildren(...oldRoot.sheetNodes);
      if (!sameNodes(oldRoot.grid, oldRoot.gridNodes)) oldRoot.grid.replaceChildren(...oldRoot.gridNodes);
      if (candidateNodes && !sameNodes(grid, candidateNodes)) grid.replaceChildren(...candidateNodes);
      if (mount.parentNode === oldRoot.mountParent) mount.replaceWith(oldRoot.mount);
      if (mount.parentNode !== root) root.append(mount);
      published = false;
    },
  });
}

/** For a made-here card the archive's generator describes a real local
 * constructor. Catalog and sourced-custom cards also need their authoritative
 * source/gallery; their checked text and composition alone are insufficient.
 */
function restoredLocalCard(row, front, uid, uploadOnly = false) {
  const sourced = row.kind === 'custom' && row.sourceId !== null;
  if (row.kind === 'catalog' || row.kind === 'catalogToken' || (sourced && !uploadOnly)) return null;
  const { generator } = row.group.deckRow;
  const cardJson = row.kind === 'custom' && Object.hasOwn(CUSTOM_CARD_TYPES, generator.customType)
    ? createCustomCardJson(generator.customType, uid)
    : row.kind === 'blankMonsterToken' || row.kind === 'blankNonMonsterToken'
      ? createBlankTokenCardJson(row.kind === 'blankMonsterToken' ? 'monster' : 'nonmonster', uid)
      : null;
  const actual = generatorOf({ cardJson });
  if (!cardJson || kindOf(cardJson) !== row.kind || row.canonicalId !== null || row.artworkId !== null ||
      (!sourced && (row.settingsRow.setNumber !== null || row.settingsRow.sourcePrintedOriginal !== null ||
        front.base.passcode !== '' || front.base.setCode !== '')) ||
      row.group.textRow.current.status !== 'local' || row.group.textRow.current.locale !== null ||
      creatorTypeOf(front.base) !== (row.kind === 'custom' ? generator.customType :
        row.kind === 'blankMonsterToken' ? 'token' : 'token-no-stats') ||
      Object.keys(actual).some((key) => !sameSourceValue(actual[key], generator[key]))) {
    throw new ProjectError('binding-unavailable', { slot: 'deck', reason: 'restore-local-generator',
      tileId: row.tileId, editGroupId: row.editGroupId, copyIds: front.copyIds });
  }
  return immutablePdfValue(sourced ? { ...cardJson, sourceId: row.sourceId } : cardJson);
}

function currentOfflineSource(restored, card, artIndex) {
  const source = checkedCatalogSources.get(restored);
  return source && source.instance === deckDoc.instance && getReferenceState() === source.ready &&
    source.cardJson === card && source.artIndex === artIndex && source.base === restored.base &&
    (!source.stageOriginal || transferredRestoredOriginal(source.stageOriginal, source.instance) === source.stageOriginal)
    ? source : null;
}

// Staged runtime validation can read an already transferred original, but
// only the accepted active root may issue a live archived-source receipt.
function currentUnresolvedArchiveSource(item) {
  if (tilesById.get(item.tileId) !== item) return null;
  const source = currentOfflineSource(item.restoredSource, item.cardJson, item.artIndex);
  return source?.stageOriginal && source.isCommittedCurrent() &&
    unresolvedCatalogServiceId(item) === source.stageOriginal.fact.serviceCardId &&
    source.artworkId === item.artworkId ? source : null;
}

/** Acquire the same independently registered companion bytes for both live
 * Save qualification and a checked Open. P11 verifies these exact bytes
 * against the actual current ready view. */
async function readOfflineCatalogCompanions(rows, expected, assertCurrent) {
  const fail = (reason, id) => new ProjectError('binding-unavailable', { slot: 'requires', reason, id });
  assertCurrent();
  let declaration;
  try {
    const bytes = await readInstalledFile(DECLARATION_PATH);
    if (await sha256Hex(bytes) !== expected.declarationSha256) throw fail('declaration', 'pf-reference');
    declaration = readDeclaration(parseStrictJson(bytes));
  } catch (error) {
    assertCurrent();
    if (error instanceof ProjectError) throw error;
    throw fail('declaration', 'pf-reference');
  }
  assertCurrent();
  const readCompanion = async (source) => {
    assertCurrent();
    const declared = declaration.get(`data\0${source.datasetId}`);
    if (declared?.version !== source.version || declared.files.length !== 1 ||
        declared.files[0].path !== source.path || declared.files[0].sha256 !== source.sha256) {
      throw fail('restore-catalog-registration', source.datasetId);
    }
    let bytes;
    try {
      bytes = await readInstalledFile(source.path);
    } catch {
      assertCurrent();
      throw fail('restore-catalog-unreadable', source.datasetId);
    }
    assertCurrent();
    if (bytes.byteLength !== source.bytes || await sha256Hex(bytes) !== source.sha256) {
      throw fail('restore-catalog-digest', source.datasetId);
    }
    assertCurrent();
    return bytes;
  };
  const catalogBytes = rows.some(({ kind }) => kind === 'catalog') ? await readCompanion(CATALOG_SOURCE) : undefined;
  const tokenBytes = rows.some(({ kind }) => kind === 'catalogToken') ? await readCompanion(TOKEN_CATALOG_SOURCE) : undefined;
  return { catalogBytes, tokenBytes };
}

async function prepareOfflineCatalogTiles(candidate, frame, operation, material, signal, requireCurrent) {
  const rows = frame.rows.tiles.filter(({ kind }) => kind === 'catalog' || kind === 'catalogToken');
  if (!rows.length) return null;
  const ready = getReferenceState();
  const checked = candidate.checked.reference;
  const expectations = historyExpectations;
  const reference = ready.view;
  const expected = expectations?.referenceExpectation;
  const fail = (reason, id) => new ProjectError('binding-unavailable', { slot: 'requires', reason, id });
  if (ready.state !== 'ready' || !checked || !expected || !reference ||
      !sameSourceValue(reference.descriptor, checked.descriptor) ||
      !sameSourceValue(reference.resources, checked.resources) ||
      reference.descriptor.datasetId !== expected.datasetId || reference.descriptor.datasetVersion !== expected.version ||
      reference.resources.manifest.sha256 !== expected.manifestSha256 || reference.resources.index.sha256 !== expected.indexSha256) {
    throw fail('restore-catalog-reference', 'pf-reference');
  }
  const assertCurrent = () => {
    requireCurrent();
    if (getReferenceState() !== ready || historyExpectations !== expectations || candidate.checked.reference !== checked) {
      throw new ProjectError('changed');
    }
    material.assertCurrent();
  };
  assertCurrent();
  for (const { textRow } of frame.rows.groups) {
    if (!textRow.history) continue;
    const { datasetId, version } = textRow.history;
    const expectedPack = expectations.datasets.get(datasetId);
    const observed = candidate.checked.datasets.get(datasetId);
    if (!expectedPack || expectedPack.version !== version || observed?.version !== version ||
        observed.digests.get(expectedPack.path) !== expectedPack.sha256) throw fail('restore-history-source', datasetId);
  }
  const companionRows = rows.filter((row) => !row.settingsRow.unresolvedCatalogSource);
  const { catalogBytes, tokenBytes } = await readOfflineCatalogCompanions(companionRows, expected, assertCurrent);
  const reader = await offlineCatalogModels.openOfflineCatalogModelSource({ frame, operation, material, reference, catalogBytes, tokenBytes,
    isCurrent(atFrame, atOperation, atMaterial, atReference) {
      assertCurrent();
      return !signal.aborted && atFrame === frame && atOperation === operation && atMaterial === material && atReference === reference;
    } });
  const tiles = new Map();
  for (const row of rows) {
    const source = await reader.prepareTile(row.tileId);
    source.assertCurrent();
    if (source.row !== row || !sameSourceValue(generatorOf({ cardJson: source.cardJson }), row.group.deckRow.generator)) {
      throw new ProjectError('binding-unavailable', { slot: 'deck', reason: 'restore-catalog-generator', tileId: row.tileId });
    }
    tiles.set(row.tileId, source);
  }
  reader.assertCurrent();
  return Object.freeze({ ready, tiles, assertCurrent: reader.assertCurrent });
}

/** Exact detached generated-card owners and their checked front transfers. */
function prepareCheckedProjectTiles(frame, material, shell, oldRoot, history, controls, signal, catalog, recovery,
  restoredOriginals, isCommittedCurrent) {
  const tiles = tilesOf(frame.nextDoc);
  if (tiles.length !== frame.rows.tiles.length || tiles.length !== material.fronts.length) {
    throw new ProjectError('binding-unavailable', { slot: 'deck', reason: 'owner-rows' });
  }
  material.assertCurrent();
  if (material.art.record !== frame.rows.records.images || material.art.plan.data !== material.art.record) {
    throw new ProjectError('binding-unavailable', { slot: 'images', reason: 'checked-plan-association' });
  }
  const originalRows = new Map(material.art.rows.map((row) => [row.id, row]));
  const artGroups = new Map();
  for (const { editGroupId, imageRow } of frame.rows.groups) {
    const legacy = defaultGroupImages();
    if (imageRow.foreground?.origin === 'upload') legacy.foreground = imageRow.foreground;
    if (sameGroupImages(legacy, imageRow)) continue;

    // A nondefault group is restored as the same full C07 owner used by
    // accepted artwork edits, never as a flattened legacy foreground photo.
    const group = immutablePdfValue(cloneGroupImages(imageRow));
    if (!sameGroupImages(group, imageRow) || validateImagesRecord({ byEdit: [{ editGroupId, ...group }] }).length) {
      throw new ProjectError('binding-unavailable', { slot: 'images', reason: 'restore-image-editor', editGroupId });
    }
    const values = { ...group };
    for (const layer of ['foreground', 'background']) {
      const ref = group[layer];
      if (ref === null) continue;
      const meta = originalRows.get(ref.attachmentId);
      const bytes = material.copyOriginal(ref.attachmentId);
      if (!meta || !IMAGE_MIMES.includes(meta.mime) || !(bytes instanceof Uint8Array) ||
          !bytes.byteLength || bytes.byteLength !== meta.byteLength) {
        throw new ProjectError('binding-unavailable', { slot: 'images', reason: 'original-custody',
          editGroupId, layer, attachmentId: ref.attachmentId });
      }
      values[layer] = Object.freeze({ ...ref, bytes });
    }
    artGroups.set(editGroupId, Object.freeze({ group, values: Object.freeze(values), bases: new Map() }));
  }
  material.assertCurrent();
  const locale = frame.rows.language;
  const totals = sectionTotals(frame.nextDoc);
  const settings = frame.rows.records.settings;
  const cardText = {
    editionChoice: controls.values['edition-choice'], editionCustom: controls.values['edition-custom'],
    setCodeChoice: settings.setCode.choice, setCodeCustom: settings.setCode.custom,
    passcodeChoice: settings.passcode.choice, passcodeCustom: settings.passcode.custom,
  };
  const view = { lang: locale, useMagicWording: settings.useMagicWording, showNormal: settings.showNormal,
    cardText, watermark: settings.watermark };
  const assetMode = frame.rows.records.quality.assetMode;
  const layers = new Map();
  const targetWatches = new Map();
  const live = new Map();
  const photos = new Map();
  const photoRecords = new Map();
  const headings = {};
  const owners = [];
  for (const section of ['main', 'extra', 'side']) {
    const members = tiles.filter((tile) => tile.section === section);
    if (!members.length) continue;
    const head = createSectionHeading(section);
    headings[section] = head;
    const sectionLabel = t(locale, SECTION_KEYS[section]);
    head.textContent = t(locale, 'sectionHeading', { section: sectionLabel, count: totals[section] });
    shell.grid.append(head);
    for (const [position, tile] of members.entries()) {
      const i = owners.length;
      const row = frame.rows.tiles[i];
      const front = material.fronts[i];
      const where = { slot: 'deck', tileId: tile.tileId, editGroupId: tile.editGroupId, copyIds: tile.copyIds };
      if (!row || !front || row.tileId !== tile.tileId || front.tileId !== tile.tileId ||
          row.editGroupId !== tile.editGroupId || front.editGroupId !== tile.editGroupId ||
          row.section !== tile.section || row.artLinkId !== tile.artLinkId || row.artworkId !== tile.artworkId ||
          row.kind !== tile.kind || row.canonicalId !== tile.canonicalId ||
          row.copies.length !== tile.copyIds.length || front.copyIds.length !== tile.copyIds.length ||
          tile.copyIds.some((id, j) => row.copies[j].copyId !== id || front.copyIds[j] !== id)) {
        throw new ProjectError('binding-unavailable', { ...where, reason: 'owner-association' });
      }
      // Reserve only candidate-local UIDs. The active allocator and active
      // tiles are untouched during preparation and refusal.
      const uid = oldRoot.nextUid + i;
      if (!Number.isSafeInteger(uid)) throw new ProjectError('changed');
      const edits = history.edits.get(tile.editGroupId);
      const base = compositionBase(front.base);
      const projected = { ...front.base };
      applyCardEdits(projected, edits, locale, { magicWording: settings.useMagicWording });
      applyCardText(projected, cardText, edits);
      projected.edition ??= '';
      projected.editionIsCustom = Boolean(projected.editionIsCustom);
      projected.watermarkText ??= settings.watermark.text;
      const defaults = defaultTypography(tile.editGroupId);
      for (const key of Object.keys(defaults)) {
        if (key !== 'editGroupId' && key !== 'edition' && Object.hasOwn(front.model, key)) {
          projected[key] ??= defaults[key];
        }
      }
      if (Object.keys(base).some((key) => !sameSourceValue(base[key], row.group.compositionRow.base[key])) ||
          Object.keys(front.model).some((key) => !sameSourceValue(projected[key], front.model[key]))) {
        throw new ProjectError('binding-unavailable', { ...where, reason: 'restore-edit-projection' });
      }
      const catalogSource = catalog?.tiles.get(tile.tileId) ?? null;
      const uploadOnly = checkedUploadWithoutBase(row, frame.rows.projectVersion);
      const cardJson = catalogSource?.cardJson ?? restoredLocalCard(row, front, uid, uploadOnly);
      if (!cardJson) throw new ProjectError('binding-unavailable', { ...where,
        reason: row.kind === 'custom' ? 'restore-source-gallery' : 'restore-catalog-source' });
      // Edition keeps its hidden custom text. Pendulum choices and manual
      // text stay in the group when the Pendulum box is inactive.
      const typography = row.group.typographyRow;
      const otherFooterChoices = [row.group.settingsRow.setCode, row.group.settingsRow.passcode,
        row.group.settingsRow.watermarkText];
      if (/[\r\n]/.test(typography.edition.custom) ||
          otherFooterChoices.some(({ choice, custom }) => (choice !== 'custom' && custom !== '') || /[\r\n]/.test(custom)) ||
          (front.base.cardCategory === 'skill' && row.kind !== 'custom' &&
            row.group.settingsRow.passcode.choice !== 'inherit')) {
        throw new ProjectError('binding-unavailable', { ...where, reason: 'restore-editor-choices' });
      }
      const artTile = material.art.plan.tiles[i];
      const recordedValues = activeModeValues(row.group.imageRow);
      if (artTile?.tileId !== tile.tileId || artTile.editGroupId !== tile.editGroupId ||
          (uploadOnly ? artTile.base !== null :
            !artTile.base || artTile.base.artworkId !== tile.artworkId ||
              !sameSourceValue(artTile.base, drawingImageBase(row.imageRow.base))) ||
          artTile.mode !== row.group.imageRow.mode ||
          !sameSourceValue(artTile.values, recordedValues) ||
          !sameFrameOpacity(artTile.values, recordedValues)) {
        throw new ProjectError('binding-unavailable', { ...where, slot: 'images', reason: 'restore-source-art' });
      }
      const artGroup = artGroups.get(tile.editGroupId) ?? null;
      const source = Object.freeze({ cardJson, front, row, edits, artTile, artGroup, catalogSource, uploadOnly });
      const item = {
        uid, tileId: tile.tileId, editKey: tile.editGroupId, section, qty: tile.qty,
        copyIds: front.copyIds, artLinkId: tile.artLinkId, artworkId: tile.artworkId,
        origin: tile.kind, canonicalId: tile.canonicalId, sourceId: row.sourceId,
        model: front.model, baseModel: front.base, errataChoice: row.group.textRow.choice,
        cardJson, artIndex: catalogSource?.artIndex ?? 0, textLocale: catalogSource?.textLocale ?? null,
        customArtUrl: null, restoredSource: null,
      };
      const cardEl = createCardElement(item, { locale, edited: history.edits.has(tile.editGroupId) || artGroup !== null });
      item.cardEl = cardEl;
      cardEl.dataset.tileId = tile.tileId;
      item.canvas.width = CARD_WIDTH;
      item.canvas.height = CARD_HEIGHT;
      const canvasWrap = item.canvas.parentNode;
      const qtyGroup = item.qtyInput.parentNode;
      const controls = qtyGroup.parentNode;
      const qtyError = item.qtyError;
      item.qtyPlacement = Object.freeze({ tile: position + 1, tiles: members.length, groupCopies: row.group.copies.length });
      item.splitBtn.hidden = !(item.qtyPlacement.groupCopies > 1 || item.artLinkId !== null);
      item.qtyInput.setAttribute('aria-label', t(locale, 'cardQtyInputLabel', {
        name: front.model.name, section: sectionLabel, tile: position + 1, tiles: members.length,
      }));
      shell.grid.append(cardEl);
      owners.push(Object.freeze({ tile, row, front, source, edits, uid, item, cardEl, canvasWrap, canvas: item.canvas,
        controls, qtyGroup, input: item.qtyInput, qtyError, slot: item.markerSlot }));
    }
  }
  const gridNodes = Object.freeze([...shell.grid.childNodes]);
  const slots = Object.freeze(owners.map(({ tile, slot }) => Object.freeze({ tileId: tile.tileId, slot })));
  const failLayer = (error, tile, front) => {
    if (typeof error?.retryCleanup === 'function') {
      queueImageCleanup(() => error.retryCleanup(), false);
    }
    if (error instanceof ProjectError) throw error;
    const detail = error instanceof OrdinaryTextUnavailable ? error.detail :
      error instanceof AssetSourceError ? { id: error.assetId, variant: error.variant, reason: error.reason } :
        { reason: 'front-material' };
    throw new ProjectError('binding-unavailable', { slot: 'requires', ...detail,
      tileId: tile.tileId, editGroupId: tile.editGroupId, copyIds: front.copyIds });
  };
  const assertOwners = () => {
    material.assertCurrent();
    catalog?.assertCurrent();
    if (shell.root.isConnected || shell.grid.isConnected || !shell.root.contains(shell.grid) ||
        !sameNodes(shell.grid, gridNodes)) throw new ProjectError('changed');
    for (const { tile, row, front, source, edits, uid, item, cardEl, canvasWrap, canvas, controls, qtyGroup, input, qtyError, slot } of owners) {
      const ready = live.get(tile.tileId);
      const watch = targetWatches.get(tile.tileId);
      if (item.tileId !== tile.tileId || item.editKey !== row.editGroupId || item.model !== (ready?.model ?? front.model) ||
          item.baseModel !== (ready?.base ?? front.base) || item.restoredSource !== (ready?.restoredSource ?? null) ||
          item.cardJson !== source.cardJson ||
          item.uid !== uid || item.section !== tile.section || item.artLinkId !== tile.artLinkId ||
          item.artworkId !== tile.artworkId || item.origin !== tile.kind || item.canonicalId !== tile.canonicalId ||
          item.sourceId !== row.sourceId || item.artIndex !== (source.catalogSource?.artIndex ?? 0) ||
          item.textLocale !== (source.catalogSource?.textLocale ?? null) ||
          item.customArtUrl !== (ready?.photo?.url ?? null) || item.errataChoice !== row.group.textRow.choice ||
          source.artGroup !== (artGroups.get(tile.editGroupId) ?? null) ||
          (ready && source.artGroup && ready.artBase !== (source.artGroup.bases.get(tile.tileId) ?? null)) ||
          history.edits.get(tile.editGroupId) !== edits ||
          item.copyIds !== front.copyIds || item.qty !== tile.qty || item.cardEl !== cardEl ||
          cardEl.dataset.tileId !== tile.tileId || cardEl.dataset.uid !== String(item.uid) ||
          cardEl.parentNode !== shell.grid || item.canvas !== canvas ||
          canvas.parentNode !== canvasWrap || canvasWrap.parentNode !== cardEl ||
          canvas.width !== CARD_WIDTH || canvas.height !== CARD_HEIGHT ||
          controls.parentNode !== cardEl || qtyGroup.parentNode !== controls || qtyError.parentNode !== cardEl ||
          item.qtyInput !== input || input.parentElement !== qtyGroup || input.value !== String(tile.qty) ||
          item.markerSlot !== slot || slot.parentElement !== qtyGroup || !cardEl.contains(qtyGroup) ||
          (watch && (watch.lost || watch.ctx.isContextLost?.())) ||
          (ready?.receipt && (item.painted !== ready.receipt.key || item.paintedMode !== assetMode || item.quality !== ready.quality))) {
        throw new ProjectError('changed');
      }
    }
  };
  const assertCurrent = () => {
    assertOwners();
    for (const { tile, front } of owners) {
      try {
        layers.get(tile.tileId)?.assertCurrent();
      } catch (error) {
        failLayer(error, tile, front);
      }
    }
  };
  const releaseLayers = (keepTargets = false) => {
    for (const [tileId, layer] of layers) {
      layers.delete(tileId);
      releaseImageOwner(() => layer.release(), keepTargets);
    }
    if (!keepTargets) for (const watch of targetWatches.values()) releaseImageOwner(watch.release, false);
    targetWatches.clear();
  };
  const discard = () => {
    if (shell.grid.isConnected || owners.some(({ cardEl, slot }) => cardEl.isConnected || slot.isConnected)) {
      throw new Error('Checked tile owner is not detached');
    }
    releaseLayers();
    for (const url of photoRecords.keys()) releaseImageOwner(() => releaseObjectUrl(url), false);
    photoRecords.clear();
    photos.clear();
    artGroups.clear();
  };
  return Object.freeze({
    owners: Object.freeze(owners), slots, live, photos, photoRecords, artGroups, headings, assertCurrent, discard, releaseLayers,
    async prepareLayers() {
      assertCurrent();
      const generations = material.requirements.map(({ requirement }) => [requirement.id, sourceGeneration(requirement.id)]);
      for (const { tile, row, front, source, edits, item, canvas } of owners) {
        material.assertCurrent();
        try {
          const groupArt = row.group.imageRow;
          const uploadOnly = source.uploadOnly;
          const originalId = source.artTile.base?.attachmentId;
          const originalRow = originalRows.get(originalId);
          const offline = source.catalogSource;
          const stageOriginal = restoredOriginals.get(tile.tileId);
          const fact = row.settingsRow.unresolvedCatalogSource;
          if (fact && (!stageOriginal || !offline || stageOriginal.fact !== fact ||
              offline.unresolvedCatalogSource !== fact ||
              !sameSourceValue(stageOriginal.originalRow, originalRow) ||
              String(offline.cardJson.id) !== fact.serviceCardId || offline.artIndex !== 0 ||
              offline.artworkId !== tile.artworkId || offline.cardJson.card_images?.length !== 1 ||
              String(offline.cardJson.card_images[0].id) !== tile.artworkId ||
              offline.textLocale?.cardId !== fact.textSourceCardId ||
              offline.textLocale?.requestedLocale !== frame.rows.language ||
              !sameSourceValue(offline.ordinaryOriginal, fact.printedOriginal) ||
              offline.printedSource?.sourceId !== null || offline.printedSource?.sourcePrintedOriginal !== null ||
              offline.printedSource.setNumber !== row.settingsRow.setNumber)) {
            throw new ProjectError('binding-unavailable', { slot: 'deck', reason: 'restore-catalog-source',
              tileId: tile.tileId, editGroupId: tile.editGroupId });
          }
          const marked = row.imageRow.base?.provenance === CONVERTED_CATALOG_PROVENANCE;
          const expected = marked ? offline?.convertedRow : offline?.originalRow;
          if (uploadOnly ? offline && !offline.uploadOnly :
              !originalRow || (offline ? expected !== originalRow : originalRow.mime !== 'image/png') ||
                (marked ? originalRow.mime !== 'image/jpeg' : !IMAGE_MIMES.includes(originalRow.mime))) {
            throw new ProjectError('binding-unavailable', { slot: 'images', reason: 'restore-generated-original',
              tileId: tile.tileId, editGroupId: tile.editGroupId, attachmentId: originalId });
          }
          const original = uploadOnly ? null : offline
            ? await (marked ? offline.copyConverted() : offline.copyOriginal()) : material.copyOriginal(originalId);
          assertOwners();
          const prefix = uploadOnly ? '' : `data:${originalRow.mime};base64,`;
          if (!uploadOnly && (!(original instanceof Uint8Array) || original.length !== originalRow.byteLength)) {
            throw new ProjectError('binding-unavailable', { slot: 'images', reason: 'restore-generated-original',
              tileId: tile.tileId, editGroupId: tile.editGroupId, attachmentId: originalId });
          }
          const dataUrl = uploadOnly ? '' : await new Promise((resolve, reject) => {
            const reader = new FileReader();
            const finish = (complete, value) => {
              signal.removeEventListener('abort', abort);
              reader.onload = reader.onerror = reader.onabort = null;
              complete(value);
            };
            const abort = () => {
              finish(reject, new ProjectError('cancelled'));
              reader.abort();
            };
            reader.onload = () => finish(resolve, reader.result);
            reader.onerror = () => finish(reject, reader.error);
            reader.onabort = () => finish(reject, new ProjectError('cancelled'));
            if (signal.aborted) {
              abort();
              return;
            }
            signal.addEventListener('abort', abort, { once: true });
            try {
              reader.readAsDataURL(new Blob([original], { type: originalRow.mime }));
            } catch (error) {
              finish(reject, error);
            }
          });
          assertOwners();
          if (typeof dataUrl !== 'string' || !dataUrl.startsWith(prefix)) throw new ProjectError('changed');
          let currentBase;
          if (row.kind === 'custom' && !uploadOnly) {
            // Regenerate the type and printed facts against the checked embedded PNG.
            // The receiving browser's logo rasterization cannot replace that attachment.
            currentBase = await generateCurrentModel({
              cardJson: source.cardJson, artIndex: 0, restoredSource: { dataUrl },
            }, view);
            assertOwners();
            const generatedBase = compositionBase(currentBase);
            if (currentBase.artworkUrl !== dataUrl || setCodeReceiptOf(currentBase) !== null ||
                currentBase.setCode !== '' || currentBase.passcode !== '' ||
                Object.keys(row.group.compositionRow.base).some((key) =>
                  !sameSourceValue(generatedBase[key], row.group.compositionRow.base[key]))) {
              throw new ProjectError('binding-unavailable', { slot: 'deck', reason: 'restore-local-base',
                tileId: tile.tileId, editGroupId: tile.editGroupId });
            }
            for (const value of Object.values(currentBase)) if (Array.isArray(value)) Object.freeze(value);
            Object.freeze(currentBase);
          } else {
            currentBase = immutablePdfValue({ ...(offline?.currentBase ?? front.base), id: source.cardJson.id,
              artIndex: offline?.artIndex ?? 0, artworkCount: offline ? source.cardJson.card_images.length : 1,
              artworkUrl: dataUrl, artworkFallbackUrl: '' });
          }
          if (!offline) checkedLocalBases.set(currentBase, Object.freeze({ cardJson: source.cardJson,
            ...(uploadOnly && row.sourceId !== null ? { printedSource: Object.freeze({ sourceId: row.sourceId,
              sourcePrintedOriginal: row.settingsRow.sourcePrintedOriginal, setNumber: row.settingsRow.setNumber }) } : {}) }));
          // Placement keeps the checked image row, including its converted
          // provenance. The drawing projection carries only the selected picture.
          const artBase = source.artGroup && !uploadOnly ? Object.freeze({ ...row.imageRow.base, bytes: original }) : null;
          if (artBase) source.artGroup.bases.set(tile.tileId, artBase);
          let photo = photoRecords.get(photos.get(tile.editGroupId)) ?? null;
          if (!source.artGroup && !photo && groupArt.foreground) {
            const id = groupArt.foreground.attachmentId;
            const bytes = material.copyOriginal(id);
            const meta = originalRows.get(id);
            if (!meta || meta.byteLength !== bytes.length) throw new ProjectError('changed');
            const blob = new Blob([bytes], { type: meta.mime });
            const url = URL.createObjectURL(blob);
            photo = Object.freeze({ url, blob, pending: false });
            photoRecords.set(url, photo);
            photos.set(tile.editGroupId, url);
          }
          const historyRow = history.book.rowOf(tile.editGroupId);
          if (!historyRow || (!offline && (historyRow.history !== null || historyRow.current.status !== 'local'))) {
            throw new ProjectError('binding-unavailable', { slot: 'text', reason: 'restore-local-source',
              tileId: tile.tileId, editGroupId: tile.editGroupId });
          }
          const built = await buildModel({ cardJson: source.cardJson, artIndex: item.artIndex, errataChoice: item.errataChoice,
            historyRow, customArtUrl: photo?.url ?? null, edits }, view, currentBase);
          assertOwners();
          const model = built.model;
          model.edition ??= '';
          model.editionIsCustom = Boolean(model.editionIsCustom);
          model.watermarkText ??= settings.watermark.text;
          const defaults = defaultTypography(tile.editGroupId);
          for (const key of Object.keys(defaults)) {
            if (key !== 'editGroupId' && key !== 'edition' && Object.hasOwn(front.model, key)) {
              model[key] ??= defaults[key];
            }
          }
          if (Object.keys(front.model).some((key) => key !== 'artworkUrl' && key !== 'artworkFallbackUrl' &&
              !sameSourceValue(model[key], front.model[key]))) throw new ProjectError('binding-unavailable', {
            slot: 'deck', reason: 'restore-local-base', tileId: tile.tileId, editGroupId: tile.editGroupId });
          const restoredSource = Object.freeze({ cardJson: source.cardJson, base: currentBase,
            lang: locale, magic: settings.useMagicWording, showNormal: settings.showNormal, dataUrl: currentBase.artworkUrl,
            ...(offline ? { offlineCatalog: true } : {}), ...(uploadOnly ? { uploadOnly: true } : {}) });
          if (offline) {
            offline.assertCurrent();
            const cardJson = source.cardJson;
            const artIndex = offline.artIndex;
            const selected = cardJson.card_images[artIndex];
            const address = selected.image_url_cropped || selected.image_url;
            const bytes = uploadOnly ? null : new Uint8Array(original);
            // Transfer a private copy and the archived facts before the
            // candidate retires. Gallery URLs are identity metadata only.
            const copyBytes = () => {
              if (!currentOfflineSource(restoredSource, cardJson, artIndex)) throw new ProjectError('changed');
              return new Uint8Array(bytes);
            };
            const liveSource = Object.freeze({ instance: frame.nextDoc.instance, ready: catalog.ready,
              cardJson, base: currentBase, artIndex, artworkId: offline.artworkId, canonicalId: tile.canonicalId,
              ...(stageOriginal ? { stageOriginal, isCommittedCurrent } : { address }),
              provenance: offline.provenance, textLocale: offline.textLocale, installedText: offline.installedText,
              localeProvenance: offline.localeProvenance, printedSource: offline.printedSource,
              ordinaryOriginal: offline.ordinaryOriginal,
              ...(uploadOnly ? { uploadOnly: true } : marked ? { convertedRow: originalRow, copyConverted: copyBytes,
                matchesConverted: (other) => sameImageBytes(other, bytes) }
                : { originalRow, copyBytes }) });
            checkedCatalogSources.set(restoredSource, liveSource);
          }
          live.set(tile.tileId, { currentBase, base: immutablePdfValue(built.base), model: immutablePaintModel(model),
            restoredSource, photo, artBase });
          Object.assign(item, { model: live.get(tile.tileId).model, baseModel: live.get(tile.tileId).base,
            restoredSource, customArtUrl: photo?.url ?? null });
          item.resetArtBtn.hidden = photo === null;
          assertOwners();
          item.historyControl?.update(historyRow, {
            lang: locale,
            globalMode: history.book.globalMode,
            edits,
            copies: item.qtyPlacement.groupCopies,
          });
          const watch = watchCheckedTarget(canvas, { tileId: tile.tileId, editGroupId: tile.editGroupId });
          targetWatches.set(tile.tileId, watch);
          const layer = await prepareCheckedFront(front, material, { assetMode,
            policy: recovery?.policy ?? 'requested', approved: recovery?.approved ?? [], signal });
          layers.set(tile.tileId, layer);
          if (layer.front !== front || layer.material !== material) throw new ProjectError('changed');
          layer.assertCurrent();
          layer.paintTo(canvas, (actualFront, actualMaterial, actualCanvas) => {
            assertOwners();
            return actualFront === front && actualMaterial === material && actualCanvas === canvas;
          });
          layer.assertCurrent();
          const { results, quality } = recovery ? recovery.frontResults(front, layer) : checkedFrontResult(layer, front, assetMode);
          item.quality = Object.freeze({ sources: immutablePdfValue(quality), unavailable: false });
          live.get(tile.tileId).quality = item.quality;
          item.painted = paintKey(item.model, settings.watermark, assetMode);
          item.paintedMode = assetMode;
          live.get(tile.tileId).receipt = Object.freeze({ doc: frame.nextDoc, model: item.model, front, results, canvas, key: item.painted, assetMode,
            viewPolicy: recovery?.policy ?? 'requested',
            entries: material.entries, requirements: material.requirements, art: material.art,
            isTargetCurrent: checkedTargetCurrent(watch, generations),
            releaseTarget: watch.release });
        } catch (error) {
          failLayer(error, tile, front);
        }
      }
      assertCurrent();
      if (layers.size !== owners.length || owners.some(({ tile }) => !live.get(tile.tileId)?.receipt)) throw new ProjectError('changed');
    },
  });
}

/** Stage the checked generated-card runtime and actual original publication
 * together, keeping the old root and its readers intact until acceptance. */
function prepareProjectRuntime(frame, history, view, oldRoot, checkedTiles, localeChanged, isCommittedCurrent) {
  const deck = checkedTiles.owners.map(({ item }) => item);
  const tiles = new Map(deck.map((item) => [item.tileId, item]));
  const photos = new Map(checkedTiles.photos);
  const newPhotoOriginals = new Map(checkedTiles.photoRecords);
  const artGroups = new Map(checkedTiles.artGroups);
  const choices = new Map(frame.rows.groups.filter(({ textRow }) => textRow.choice !== null)
    .map(({ editGroupId, textRow }) => [editGroupId, textRow.choice]));
  const types = new Map(deck.filter((item) => isCustomCard(item.cardJson))
    .map((item) => [item.editKey, item.cardJson.customCard]));
  const groups = new Map();
  const reselect = new Set();
  const retries = new Set();
  const captured = history.book.capture();
  const receiptOwner = Object.freeze({});
  const nextUid = oldRoot.nextUid + deck.length;
  if (!captured || !Number.isSafeInteger(nextUid)) throw new ProjectError('changed');
  const old = { langRevision, historyLocaleRevision, projectTick, compositionEpoch, photoSourceEpoch };
  let stagedImages = null;
  const settings = frame.rows.records.settings;
  const printedView = { lang: frame.rows.language, useMagicWording: settings.useMagicWording,
    showNormal: settings.showNormal, cardText: null, watermark: settings.watermark };
  return Object.freeze({
    stage(bundle) {
      // Rejoin the privately prepared committed groups to the actual P07
      // bundle before replacing the active C01 and artwork runtime maps.
      const rows = frame.rows;
      bundle.art.assertCheckedRecord(rows);
      if (bundle.plan.data !== rows.records.images) throw new ProjectError('changed');
      if (artGroups.size) {
        const artRows = rows.groups.filter(({ editGroupId }) => artGroups.has(editGroupId));
        const artTiles = rows.tiles.filter(({ editGroupId }) => artGroups.has(editGroupId));
        if (artRows.length !== artGroups.size) throw new ProjectError('changed');
        const backedTileIds = new Set(artTiles.filter(({ imageRow }) => imageRow.base !== null).map(({ tileId }) => tileId));
        const originals = bundle.art.originalsOf({ byEdit: artRows.map(({ imageRow }) => imageRow),
          byTile: artTiles.map(({ imageRow }) => imageRow) });
        const matchesOriginal = (id, bytes) => {
          const original = originals.get(id);
          return original instanceof Uint8Array && bytes instanceof Uint8Array && original.byteLength > 0 &&
            original.byteLength === bytes.byteLength && original.every((byte, i) => byte === bytes[i]);
        };
        for (const { editGroupId, imageRow, tileIds } of artRows) {
          const retained = artGroups.get(editGroupId);
          if (!sameGroupImages(retained.group, imageRow) || !sameGroupImages(cloneGroupImages(retained.values), retained.group) ||
              !sameSourceValue([...retained.bases.keys()], tileIds.filter((tileId) => backedTileIds.has(tileId))) ||
              photos.has(editGroupId)) {
            throw new ProjectError('binding-unavailable', { slot: 'images', reason: 'restore-image-editor', editGroupId });
          }
          for (const layer of ['foreground', 'background']) {
            const ref = retained.group[layer];
            if (ref && !matchesOriginal(ref.attachmentId, retained.values[layer].bytes)) {
              throw new ProjectError('binding-unavailable', { slot: 'images', reason: 'original-custody',
                editGroupId, layer, attachmentId: ref.attachmentId });
            }
          }
        }
        for (const { tileId, editGroupId, imageRow } of artTiles) {
          const retained = artGroups.get(editGroupId).bases.get(tileId);
          const base = imageRow.base;
          const covered = base === null && frame.rows.projectVersion === CONVERTED_PROJECT_VERSION &&
            hasUploadedForeground(artGroups.get(editGroupId).group);
          const { bytes, ...retainedBase } = retained ?? {};
          if (covered ? retained !== undefined :
              !base || !sameSourceValue(retainedBase, base) || !matchesOriginal(base.attachmentId, bytes)) {
            throw new ProjectError('binding-unavailable', { slot: 'images', reason: 'original-custody', tileId, editGroupId });
          }
        }
      }
      deckDoc = frame.nextDoc;
      state.deck = deck;
      tilesById = tiles;
      state.textOverrides = history.edits;
      state.photosByGroup = photos;
      photoOriginals = newPhotoOriginals;
      committedArtGroups = artGroups;
      sectionHeads = checkedTiles.headings;
      state.errataByGroup = choices;
      state.customTypesByGroup = types;
      registeredHistoryGroups = groups;
      historyReselect = reselect;
      historyRetries = retries;
      historyPublished = null;
      imagePublication = null;
      imagePublicationFailure = null;
      selectionView = view;
      uidCounter = nextUid;
      if (localeChanged) langRevision++;
      historyLocaleRevision = langRevision;
      projectTick++;
      compositionEpoch++;
      photoSourceEpoch++;
      if (!deck.length) return;

      // The co-owned book already restored the exact checked rows. Rebind
      // the real current reference to this new root before publishing them.
      const hasCatalog = deck.some((item) => item.restoredSource?.offlineCatalog);
      if (hasCatalog) bindHistoryReference();
      const context = hasCatalog ? currentHistoryContext() : null;
      if (hasCatalog && !context) throw new ProjectError('binding-unavailable', { slot: 'text', reason: 'history-context' });
      for (const { item, tile } of checkedTiles.owners) {
        const ready = checkedTiles.live.get(tile.tileId);
        const binding = historySourceBinding(item);
        const source = generatedTextSource(binding, ready.currentBase);
        const row = captured.rows.get(item.editKey);
        const offline = currentOfflineSource(ready.restoredSource, item.cardJson, item.artIndex);
        if (!source || !row || (!offline && row.history !== null) || !row.literal ||
            (ready.restoredSource.offlineCatalog && (!offline || offline.ready !== context?.ready)) ||
            !sameSourceValue(row.current, source.current) || !sameSourceValue(row.literal.base, source.literalBase)) {
          throw new ProjectError('binding-unavailable', { slot: 'text', reason: 'restore-source', tileId: tile.tileId });
        }
        historySourceRows.set(item, { binding, source });
        const archived = offline?.stageOriginal;
        const unresolvedServiceId = archived ? unresolvedCatalogTextService(item, source, context?.reference) : null;
        if (archived && (!unresolvedServiceId || archived.fact.serviceCardId !== unresolvedServiceId ||
            archived.fact.textSourceCardId !== source.sourceCardId || row.history !== null)) {
          throw new ProjectError('binding-unavailable', { slot: 'text', reason: 'restore-source', tileId: tile.tileId });
        }
        const input = { origin: source.origin, canonicalId: offline ? tile.canonicalId : null, choice: item.errataChoice,
          ...(unresolvedServiceId ? { unresolvedServiceId } : {}), current: source.current, literalBase: source.literalBase };
        if (archived && groups.has(item.editKey) && !sameSourceValue(groups.get(item.editKey), input)) {
          throw new ProjectError('binding-unavailable', { slot: 'text', reason: 'group-disagreement', tileId: tile.tileId });
        }
        groups.set(item.editKey, input);
      }
      historyPublished = Object.freeze({ instance: frame.nextDoc.instance, epoch: historyBook.sourceEpoch,
        mode: captured.globalMode, locale: captured.locale, rows: captured.rows, context,
        hasHistory: [...captured.rows.values()].some((row) => row.history !== null) });
      printedView.cardText = state.cardText;
      for (const { item, tile, row } of checkedTiles.owners) {
        const ready = checkedTiles.live.get(tile.tileId);
        const binding = compositionBinding(item);
        const entry = compositionEntryOf(item, binding, ready.base, history.edits.get(item.editKey),
          ready.currentBase, historyRowFor(item, historyPublished), ready.model, printedView, null, ready.receipt.isTargetCurrent);
        const expected = row.group.compositionRow;
        const expectedTypography = { nameOutline: false, ...row.group.typographyRow };
        const offline = currentOfflineSource(ready.restoredSource, item.cardJson, item.artIndex);
        const recordedBase = entry.imageSource?.base;
        const offlineMatches = !offline || (recordedBase?.artworkId === tile.artworkId &&
          (offline.uploadOnly ? recordedBase.kind === 'uploaded' :
            offline.convertedRow ? acceptedConvertedBaseOf(recordedBase)?.attachment === offline.convertedRow
              : genuineCatalogOriginalOf(recordedBase)?.id === offline.originalRow.id));
        if (!entry.row || !entry.textSource || !entry.textRow ||
            !sameSourceValue(entry.typographyRow, expectedTypography) || !recordedBase ||
            entry.imageSource.photo !== ready.photo || recordedBase.dataUrl !== ready.currentBase.artworkUrl || !offlineMatches ||
            entry.printedSource.sourceId !== row.sourceId || entry.printedSource.setNumber !== row.settingsRow.setNumber ||
            !sameSourceValue(entry.printedSource.sourcePrintedOriginal, row.settingsRow.sourcePrintedOriginal ?? null) ||
            Object.keys(expected.base).some((key) => !sameSourceValue(entry.row.base[key], expected.base[key])) ||
            Object.keys(entry.row.overrides).length !== Object.keys(expected.overrides).length ||
            Object.keys(expected.overrides).some((key) => !sameSourceValue(entry.row.overrides[key], expected.overrides[key]))) {
          throw new ProjectError('binding-unavailable', { slot: 'deck', reason: 'restore-current-source', tileId: tile.tileId });
        }
        entry.checkedFrontReceipt = ready.receipt;
        compositionRows.set(item, entry);
      }

      const imageFrame = captureProjectImageSources(deckDoc, projectLiveRevision());
      bundle.art.assertCheckedRecord(rows);
      for (const { editGroupId, values } of imageFrame.byEdit) {
        if (artGroups.has(editGroupId) && values !== artGroups.get(editGroupId).values) throw new ProjectError('changed');
      }
      const restoredMarks = Object.freeze(imageFrame.tiles.filter(({ base }) => isConvertedImageSource(base))
        .map(({ tileId, editGroupId, copyIds, canonicalId, artworkId, base }) => Object.freeze({
          tileId, editGroupId, copyIds, canonicalId, artworkId, provenance: CONVERTED_CATALOG_PROVENANCE,
          attachment: base.converted.attachment,
        })));
      const coveredTileIds = new Set(imageFrame.tiles.filter(({ base }) => base.kind === 'uploaded').map(({ tileId }) => tileId));
      let closed = false;
      const requirePublished = () => {
        if (closed || imagePublication?.publication !== publication || !imageFrameIsCurrent(imageFrame) ||
            ((restoredMarks.length || coveredTileIds.size ||
              frame.rows.tiles.some((tile) => tile.settingsRow.unresolvedCatalogSource)) && !isCommittedCurrent())) {
          throw new ProjectError('changed');
        }
      };
      const acceptsBlank = (tileId) => coveredTileIds.has(tileId);
      const publication = Object.freeze({
        doc: frame.nextDoc,
        operation: Object.freeze({}),
        editorSource(tileId, editGroupId, { convertedPlacement } = {}) {
          requirePublished();
          return bundle.art.editorSource(frame.nextDoc, tileId, editGroupId, {
            operation: publication.operation,
            isCurrent(doc, operation) {
              requirePublished();
              return doc === frame.nextDoc && operation === publication.operation;
            },
            acceptsBlank,
            convertedPlacement,
          });
        },
        cutoutSources() {
          return bundle.art.cutoutSources(frame.nextDoc, requirePublished);
        },
        capture({ forPdf = false } = {}) {
          requirePublished();
          const result = bundle.art.captureCheckedProject(rows, { acceptsBlank, pdfDeck: forPdf ? frame.nextDoc : null });
          requirePublished();
          return restoredMarks.length ? { ...result, convertedCatalogRows: restoredMarks } : result;
        },
        lease() {
          requirePublished();
          return bundle.art.leaseCheckedArt(rows, { acceptsBlank });
        },
        release() { closed = true; bundle.art.release(); },
      });
      stagedImages = { frame: imageFrame, operation: publication.operation, publication, restored: true };
      imagePublication = stagedImages;
      for (const { item } of checkedTiles.owners) {
        const entry = compositionRows.get(item);
        entry.checkedFrontReceipt = Object.freeze({ ...entry.checkedFrontReceipt, owner: receiptOwner,
          imageOperation: stagedImages.operation, sourceRevision: imageFrame.sourceRevision });
      }
    },
    assertStaged() {
      if (deckDoc !== frame.nextDoc || state.deck !== deck || tilesById !== tiles || uidCounter !== nextUid ||
          state.textOverrides !== history.edits || photoOriginals !== newPhotoOriginals || committedArtGroups !== artGroups ||
          sectionHeads !== checkedTiles.headings ||
          state.photosByGroup !== photos || state.errataByGroup !== choices ||
          state.customTypesByGroup !== types || registeredHistoryGroups !== groups ||
          historyReselect !== reselect || reselect.size || historyRetries !== retries || retries.size ||
          imagePublication !== stagedImages || imagePublicationFailure !== null || selectionView !== view ||
          (deck.length && (!historyViewIsCurrent() || !stagedImages || !imageFrameIsCurrent(stagedImages.frame) ||
            checkedTiles.owners.some(({ tile }) => !checkedTiles.live.get(tile.tileId)?.receipt?.isTargetCurrent())))) {
        throw new ProjectError('changed');
      }
    },
    rollback() {
      deckDoc = oldRoot.doc;
      state.deck = oldRoot.deck;
      tilesById = oldRoot.tiles;
      state.textOverrides = oldRoot.edits;
      state.photosByGroup = oldRoot.photos;
      photoOriginals = oldRoot.photoOriginals;
      committedArtGroups = oldRoot.committedArtGroups;
      sectionHeads = oldRoot.sectionHeads;
      state.errataByGroup = oldRoot.choices;
      state.customTypesByGroup = oldRoot.types;
      registeredHistoryGroups = oldRoot.groups;
      historyReselect = oldRoot.reselect;
      historyRetries = oldRoot.retries;
      historyPublished = oldRoot.history;
      imagePublication = oldRoot.images;
      imagePublicationFailure = oldRoot.imageFailure;
      selectionView = oldRoot.view;
      uidCounter = oldRoot.nextUid;
      ({ langRevision, historyLocaleRevision, projectTick, compositionEpoch, photoSourceEpoch } = old);
      for (const item of deck) {
        compositionRows.delete(item);
        historySourceRows.delete(item);
      }
    },
  });
}

// The live view must not retain the rejected/retired project or its P13
// stage through a closure. Ordinary revisions of the winning root still work.
function currentProjectView(root) {
  return () => root.accepted && selection === root.owner && selectionView === root.view &&
    deckDoc.instance === root.instance && historyInstance === root.instance &&
    document.getElementById('selection-mount') === root.mount && root.mount.isConnected;
}

/** The actual P13 candidate gets one private operation and one fresh C01
 * frame. Every preparation here is detached, including the source book,
 * presentation and material capabilities. No live root is retired here.
 */
async function prepareDetachedProjectOwners(candidate, operation, signal, oldRoot, isLiveCurrent) {
  const selectionOwner = selection;
  const hasNamedOriginals = candidate?.parts?.attachments?.length > 0;
  let frame = null;
  let token = null;
  let art = null;
  let materialOwner = null;
  let settingsOwner = null;
  let backOwner = null;
  let shell = null;
  let checkedTiles = null;
  let viewHandle = null;
  let seal = null;
  let viewSealed = false;
  let controllerStaged = false;
  let settingsStaged = false;
  let controlsStaged = false;
  let restoreRuntime = null;
  let transferred = null;
  let installed = false;
  let discarded = false;
  const committedRoot = { accepted: false, owner: selectionOwner, instance: null, view: null, mount: null };
  let rollbackFailure = null;
  const oldHostCurrent = () => !signal.aborted && selection === selectionOwner &&
    isLiveCurrent() && (!hasNamedOriginals || hasStageCustody(candidate, operation, signal));
  const hostBinding = Object.freeze({
    operation, signal, root: oldRoot, candidateLocale: candidate?.checked?.language, isCurrent: oldHostCurrent,
    isCommittedCurrent: currentProjectView(committedRoot),
  });
  const isCurrent = (atFrame, atOperation, atCandidate, atSignal) =>
    atFrame === frame && atOperation === operation && atCandidate === candidate && atSignal === signal &&
    oldHostCurrent() && (!token || (controllerStaged ? seal.isStagedCurrent(operation) :
      selectionOwner.isPreparedCurrent(token, operation, hostBinding)));
  const requireCurrent = () => {
    if (signal?.aborted) throw new ProjectError('cancelled');
    if (!frame || !isCurrent(frame, operation, candidate, signal) || !isPreparedOwnerInputBound(frame, operation)) {
      throw new ProjectError('changed');
    }
  };
  const rollback = () => {
    const failures = [];
    const undo = (action) => {
      try { action(); } catch (error) { failures.push(error); }
    };
    undo(() => shell?.rollback());
    if (restoreRuntime) undo(() => { restoreRuntime(); restoreRuntime = null; });
    if (controlsStaged) undo(() => { settingsOwner.controls.rollback(); controlsStaged = false; });
    if (settingsStaged) undo(() => { settingsOwner.rollback(operation); settingsStaged = false; });
    if (controllerStaged) undo(() => {
      if (!seal.rollback(operation)) throw new ProjectError('changed');
      controllerStaged = false;
    });
    if (viewSealed) undo(() => {
      if (!viewHandle.rollback()) throw new ProjectError('changed');
      viewSealed = false;
    });
    undo(() => { if (!projectRootIsCurrent(oldRoot)) throw new ProjectError('changed'); });
    if (failures.length) {
      rollbackFailure = new AggregateError(failures, 'Project root rollback could not be verified');
      projectRollbackFailure = { error: rollbackFailure, oldRoot, frame, token, art, transferred, materialOwner,
        settingsOwner, backOwner, shell, checkedTiles, viewHandle, seal };
      throw rollbackFailure;
    }
  };
  const discard = () => {
    if (installed || discarded) return;
    if (rollbackFailure) throw rollbackFailure;
    if (viewSealed || controllerStaged || settingsStaged || controlsStaged || restoreRuntime) rollback();
    // A tentative logical root must roll back before any of its handles go.
    if (settingsOwner) {
      if (!settingsOwner.discard(operation)) {
        throw new ProjectError('binding-unavailable', { slot: 'settings', reason: 'candidate-cleanup' });
      }
      settingsOwner = null;
    }
    if (viewHandle) {
      const ownedView = viewHandle;
      viewHandle = null;
      releaseImageOwner(() => {
        if (!ownedView.discard()) throw new Error('Prepared selection view cleanup incomplete');
      }, false);
    }
    if (checkedTiles) {
      const ownedTiles = checkedTiles;
      checkedTiles = null;
      releaseImageOwner(() => ownedTiles.discard(), false);
    }
    if (materialOwner) {
      const ownedMaterial = materialOwner;
      materialOwner = null;
      releaseImageOwner(() => ownedMaterial.release(), false);
    }
    if (transferred) {
      const ownedArt = transferred;
      transferred = null;
      releaseImageOwner(() => ownedArt.art.release(), false);
    }
    if (backOwner) {
      const ownedBack = backOwner;
      backOwner = null;
      releaseImageOwner(() => ownedBack.discard(), false);
    }
    try {
      if (art) {
        const ownedArt = art;
        art = null;
        discardImagePreparation(ownedArt, operation, false);
      }
    } finally {
      try {
        if (token) {
          const ownedToken = token;
          token = null;
          if (!selectionOwner.discardProjectSelection(ownedToken, operation)) {
            throw new ProjectError('binding-unavailable', { slot: 'selection', reason: 'candidate-cleanup' });
          }
        }
      } finally {
        if (frame) {
          const ownedFrame = frame;
          frame = null;
          if (!discardPreparedOwnerInputs(ownedFrame, operation)) {
            throw new ProjectError('binding-unavailable', { slot: 'deck', reason: 'candidate-cleanup' });
          }
        }
      }
    }
    discarded = true;
    // The candidate is fully detached, including a verified rollback if one
    // was necessary. Retry a failed disposer once before returning the
    // original refusal or cancellation. A persistent failure stays queued.
    drainImageCleanup();
  };
  try {
    const restoredCutout = restoreCutoutStore(candidate.cutout ?? null);
    frame = prepareCheckedOwnerInputs(candidate, { operation, signal });
    if (frame.rows.language !== hostBinding.candidateLocale || frame.rows.records.settings.lang !== hostBinding.candidateLocale) {
      throw new ProjectError('binding-unavailable', { slot: 'settings', reason: 'restore-locale' });
    }
    committedRoot.instance = frame.nextDoc.instance;
    if (hasNamedOriginals && !hasStageCustody(candidate, operation, signal)) {
      throw new ProjectError('binding-unavailable', { slot: 'images', reason: 'stage-custody' });
    }
    requireCurrent();
    const verified = prepareCheckedMaterialInputs(frame, operation, { isCurrent });
    materialOwner = verified;
    const controls = prepareProjectControls(frame.rows.records);
    const history = prepareProjectHistory(frame);
    if (!selectionOwner) throw new ProjectError('binding-unavailable', { slot: 'selection', reason: 'restore-owner' });
    token = selectionOwner.prepareProjectSelection({ operation, nextDoc: frame.nextDoc,
      deckRecord: frame.rows.records.deck, owners: candidate.checked.owners,
      data: candidate.checked.rebasedSelection ?? frame.rows.records.selection,
      reference: candidate.checked.reference, host: hostBinding });
    const projection = selectionOwner.selectionPresentation(token, operation);
    const scope = Object.freeze({ operation, instance: frame.nextDoc.instance, revision: frame.nextDoc.revision,
      locale: frame.rows.language, owner: hostBinding });
    const metadata = Object.freeze({ scope, faultedMarkers: Object.freeze([]), tiles: Object.freeze(frame.rows.tiles.map((tile, i) => {
      const front = verified.fronts[i];
      if (front?.tileId !== tile.tileId) throw new ProjectError('binding-unavailable', { slot: 'selection', reason: 'source-name', tileId: tile.tileId });
      return Object.freeze({ tileId: tile.tileId, name: front.model.name, sectionName: t(scope.locale, SECTION_KEYS[tile.section]) });
    })) });
    const presentation = prepareSelectionPresentation({ projection, scope, metadata });
    requireCurrent();

    // The controller's actual trusted stage proof is separate from explicit
    // local intentional absence, which the current generated sources cannot attest.
    const artPlan = checkedArtPlan(frame.rows);
    const blank = artPlan.tiles.find((tile, i) =>
      tile.base === null && !checkedUploadWithoutBase(frame.rows.tiles[i], frame.rows.projectVersion));
    if (blank) throw new ProjectError('binding-unavailable', { slot: 'images', reason: 'blank-source-unverified',
      tileId: blank.tileId, editGroupId: blank.editGroupId });
    if (artPlan.references.length && !hasStageCustody(candidate, operation, signal)) {
      const { tileId, editGroupId, attachmentId, path } = artPlan.references[0];
      throw new ProjectError('binding-unavailable', { slot: 'images', reason: 'stage-custody', tileId, editGroupId, attachmentId, path });
    }
    art = await prepareCheckedDocumentArt(candidate, frame, { operation, signal,
      isBound: (atFrame, atOperation, atCandidate, atSignal) =>
        isCurrent(atFrame, atOperation, atCandidate, atSignal) && isPreparedOwnerInputBound(atFrame, atOperation),
      hasStageCustody, acceptsBlank: (row) => checkedUploadWithoutBase(row, frame.rows.projectVersion) });
    const restoredOriginals = new Map();
    for (const row of frame.rows.tiles) {
      const fact = row.settingsRow.unresolvedCatalogSource;
      if (!fact) continue;
      requireCurrent();
      const staged = art.bundle.restoredOriginalOf(row.tileId);
      if ((frame.rows.settingsRevision ?? frame.rows.projectVersion) !== UNRESOLVED_SETTINGS_REVISION ||
          !staged || !Object.isFrozen(staged) ||
          staged.instance !== frame.nextDoc.instance ||
          staged.tileId !== row.tileId || staged.editGroupId !== row.editGroupId ||
          !sameSourceValue(staged.copyIds, row.copies.map(({ copyId }) => copyId)) ||
          staged.artworkId !== row.artworkId || staged.fact !== fact || staged.setNumber !== row.settingsRow.setNumber ||
          staged.language !== frame.rows.language || staged.originalRow.id !== row.imageRow.base?.attachmentId ||
          staged.textCurrent !== row.group.textRow.current || staged.literalBase !== row.group.textRow.literal.base) {
        throw new ProjectError('binding-unavailable', { slot: 'images', reason: 'stage-custody', tileId: row.tileId });
      }
      restoredOriginals.set(row.tileId, staged);
    }
    backOwner = await prepareProjectBack(candidate, frame, operation, signal, requireCurrent);
    let material = prepareProjectOriginalMaterial(candidate, frame, verified, art.bundle, backOwner.state, signal);
    materialOwner = material;
    let recovery = null;
    const assetMode = frame.rows.records.quality.assetMode;
    if (assetMode === ASSET_MODE_LOSSLESS && material.requirements.some(({ requirement }) => sourceVariants(requirement.id) === 'paired')) {
      if (!ENABLE_CHECKED_QUALITY_RECOVERY) {
        throw new ProjectError('binding-unavailable', { slot: 'requires', reason: 'checked-quality-recovery-unavailable' });
      }
      const selected = await prepareCheckedQualityView(material, assetMode, signal);
      material = materialOwner = selected.material;
      recovery = selected.recovery;
    }
    const catalog = await prepareOfflineCatalogTiles(candidate, frame, operation, material, signal, requireCurrent);
    settingsOwner = prepareRootSettings(frame, controls, history, backOwner.state, selectionOwner, projection,
      operation, signal, requireCurrent);
    const assertCurrent = () => {
      requireCurrent();
      material.assertCurrent();
      settingsOwner.assertCurrent();
      if (candidate.parts.attachments.length > 0 && !hasStageCustody(candidate, operation, signal)) {
        throw new ProjectError('changed');
      }
      if (!hasNamedOriginals && candidate.staged.size !== 0) throw new ProjectError('changed');
      shell?.assertCurrent();
      checkedTiles?.assertCurrent();
    };
    assertCurrent();
    shell = prepareProjectShell(frame, oldRoot, controls);
    checkedTiles = prepareCheckedProjectTiles(frame, material, shell, oldRoot, history, controls, signal, catalog, recovery,
      restoredOriginals, hostBinding.isCommittedCurrent);
    viewHandle = oldRoot.view.prepareProjectView({
      presentation, token, operation, signal, root: shell.root, mount: shell.mount, slots: checkedTiles.slots,
      assertCurrent, isCommittedCurrent: hostBinding.isCommittedCurrent, host: hostBinding,
    });
    await checkedTiles.prepareLayers();
    assertCurrent();
    committedRoot.view = viewHandle.view;
    committedRoot.mount = shell.mount;
    const runtime = prepareProjectRuntime(frame, history, viewHandle.view, oldRoot, checkedTiles, shell.localeChanged,
      hostBinding.isCommittedCurrent);
    const finishEffect = (effect) => {
      try { effect(); } catch (error) { console.error('[Project] Committed root effect failed:', error); }
    };
    const install = () => {
      if (installed || discarded || rollbackFailure) throw new ProjectError('changed');
      assertCurrent();
      // Closing Replace can restore focus to the card whose editor was just closed.
      // Move focus before publication so blur handlers run on the still-current root.
      if (oldRoot.grid.contains(document.activeElement)) {
        document.getElementById('project-open-btn')?.focus({ preventScroll: true });
        assertCurrent();
      }
      shell.assertPublishable();
      try {
        viewHandle.seal();
        viewSealed = true;
        seal = selectionOwner.sealProjectSelection(token, operation, hostBinding, viewHandle);
        seal.stage(operation);
        controllerStaged = true;
        // Still the real old nonselection root. P07's original operation and
        // P13 stage custody must be checked before any logical root changes.
        assertCurrent();
        transferred = art.transfer(operation);
        art = null;
        settingsOwner.stage(operation);
        settingsStaged = true;
        if (!viewHandle.install()) throw new ProjectError('changed');
        restoreRuntime = runtime.rollback;
        runtime.stage(transferred);
        controlsStaged = true;
        controls.stage();
        settingsOwner.validate(operation);
        runtime.assertStaged();
        if (!seal.isStagedCurrent(operation)) throw new ProjectError('changed');
        viewHandle.verifyInstalled();
        // The old connected view has not changed. Everything fallible in
        // the owners has been verified; native publication is synchronous.
        shell.publish();
        if (Object.values(sectionHeads).some((head) => !head.isConnected || head.parentNode !== oldRoot.grid) ||
            (state.deck.length && oldRoot.grid.firstChild !== sectionHeads[state.deck[0].section])) {
          throw new ProjectError('changed');
        }
        if (committedArtGroups.size && missingCheckedReceipt(tilesOf(deckDoc), deckDoc, projectSourceRevision())) {
          throw new ProjectError('binding-unavailable', { slot: 'images', reason: 'restore-current-source' });
        }
      } catch (error) {
        rollback();
        throw error;
      }
      // These private phase transitions have no foreign calls or DOM work.
      // Their conditions were checked above, without yielding in between.
      if (!viewHandle.commit() || !seal.commit(operation) || !settingsOwner.commit(operation)) {
        rollbackFailure = new Error('Verified project owner could not commit');
        projectRollbackFailure = { error: rollbackFailure, oldRoot, frame, token, transferred, materialOwner,
          settingsOwner, backOwner, shell, checkedTiles, viewHandle, seal };
        throw rollbackFailure;
      }
      installed = true;
      committedRoot.accepted = true;
      restoreRuntime = null;
      cutoutQueue?.cancelAll();
      projectCutoutStore = restoredCutout;
      finishEffect(() => cutoutBulk?.projectChanged());
      // The verified display is installed; the accepted runtime retains its
      // own originals, while the detached composer/material can retire.
      checkedTiles.releaseLayers(true);
      checkedTiles = null;
      const retiredMaterial = materialOwner;
      materialOwner = null;
      releaseImageOwner(() => retiredMaterial.release());
      const acceptedArt = transferred;
      transferred = null;
      // The new root owns the decoded back and the live selection view.
      backOwner = null;
      settingsOwner = null;
      token = null;
      const installedFrame = frame;
      frame = null;
      historyIntent++;
      historyModeRevision++;
      if (shell.localeChanged) refreshOutcome = null;
      imagePublicationEpoch++;
      // Effects and retirement are after acceptance. None may turn a
      // successfully installed root into a failed Open.
      releaseImageOwner(() => {
        if (!discardPreparedOwnerInputs(installedFrame, operation)) throw new Error('Prepared frame cleanup incomplete');
      });
      if (installedFrame.nextDoc.copies.length === 0) releaseImageOwner(() => acceptedArt.art.release());
      if (oldRoot.images) releaseImageOwner(() => oldRoot.images.publication.release());
      releaseImageOwner(() => {
        if (!oldRoot.view.dispose()) throw new Error('Retired selection view cleanup incomplete');
      });
      for (const item of oldRoot.deck) {
        // Retiring a previous root's rows must not invalidate the new root's
        // already accepted source generation.
        finishEffect(() => disposeCompositionRow(item, false));
        finishEffect(() => leaveDeck(item));
      }
      for (const url of new Set([...oldRoot.photos.values(), ...oldRoot.deck.map((item) => item.customArtUrl)])) {
        releaseImageOwner(() => releasePhoto(url));
      }
      clearTimeout(typedRedraw);
      typedRedraw = null;
      finishEffect(() => { dom.backFileInput.value = ''; });
      finishEffect(syncBusyControls);
      finishEffect(syncResetButtons);
      if (recovery) {
        finishEffect(() => { for (const item of state.deck) syncTileQuality(item); });
        finishEffect(refreshPrintPreview);
      }
      if (shell.localeChanged) finishEffect(() => pdfPanel?.retranslate());
      finishEffect(scheduleImagePublication);
      if (!historyExpectations) finishEffect(() => { void loadHistoryExpectation(); });
      finishEffect(() => viewHandle.activate());
      finishEffect(() => seal.publish(operation));
    };
    return Object.freeze({ install, discard });
  } catch (error) {
    if (typeof error?.retryCleanup === 'function') {
      queueImageCleanup(() => error.retryCleanup(), false);
    }
    discard();
    if (signal?.aborted) throw new ProjectError('cancelled');
    if (error instanceof SelectionError) {
      if (error.code === 'changed') throw new ProjectError('changed');
      throw new ProjectError('binding-unavailable', { slot: 'selection', ...error.details });
    }
    if (error instanceof ArtStateError) {
      if (error.code === 'changed') throw new ProjectError('changed');
      throw new ProjectError('binding-unavailable', { slot: 'images', ...error.details });
    }
    throw error;
  }
}

// The live Save capture owns the current sheet gap and scale. Checked
// fronts are composed and measured at card dimensions.
function sameMarkedSaveFrontRecords(records, checked) {
  const { gap, scale } = checked.settings.pdf;
  const settings = { ...records.settings, pdf: { ...records.settings.pdf, gap, scale } };
  return sameSourceValue({ ...records, settings }, checked);
}

function createMarkedProjectSaveFacet() {
  const captures = new WeakMap();
  const bindings = new WeakMap();
  const operations = new WeakSet();

  function remember(snapshot, cohort, refusalEvidence = null) {
    const marked = Object.hasOwn(snapshot, 'convertedCatalogSources');
    const failure = marked && liveFrontFailureIsCurrent(liveFrontFailure) ? liveFrontFailure : null;
    captures.set(snapshot, { marked, cohort, publication: imagePublication, failure, refusalEvidence });
    return snapshot;
  }

  function requireCurrent(binding) {
    const owner = bindings.get(binding);
    if (!owner || owner.phase === 'notice-rejected') throw new ProjectError('changed');
    const { capture, cohort } = binding;
    const { snapshot, signal, instance, revision, rows, parent } = capture;
    if (signal.aborted || parent?.signal.aborted) throw new ProjectError('cancelled');
    if (cohort !== markedLiveFrontCohort || !markedLiveFrontCohortIsCurrent(cohort)) {
      if (cohort === markedLiveFrontCohort) invalidateMarkedLiveFrontCohort();
      throw new ProjectError('changed');
    }
    if (snapshot.deck !== deckDoc || instance !== deckDoc.instance || revision !== projectLiveRevision() ||
        rows !== cohort.convertedRows || projectSourceRevision() !== cohort.sourceRevision ||
        (parent && (parent.base.instance !== instance || parent.base.revision !== revision))) {
      throw new ProjectError('changed');
    }
    return owner;
  }

  const adapter = Object.freeze({
    bind(capture) {
      const { operation, signal, snapshot, instance, revision, rows, parent } = capture;
      const saved = captures.get(snapshot);
      if (!saved || !(signal instanceof AbortSignal) || !operation || typeof operation !== 'object' ||
          !Object.isFrozen(capture) || !Object.isFrozen(operation) || operations.has(operation) ||
          snapshot.deck !== deckDoc || instance !== snapshot.instance || revision !== snapshot.revision ||
          instance !== deckDoc.instance || revision !== projectLiveRevision() ||
          (parent && (!(parent.signal instanceof AbortSignal) || parent.signal === signal ||
            parent.base?.instance !== instance || parent.base?.revision !== revision))) {
        throw new ProjectError('changed');
      }
      operations.add(operation);
      captures.delete(snapshot);
      if (signal.aborted || parent?.signal.aborted) throw new ProjectError('cancelled');
      if (!saved.marked) {
        if (Object.hasOwn(snapshot, 'convertedCatalogSources') || rows !== undefined) throw new ProjectError('changed');
        return null;
      }

      // Keep the capture tied to the same P07 publication even when the
      // preparation produced a failure in place of a qualified cohort.
      const { cohort, publication, failure } = saved;
      const converted = snapshot.convertedCatalogSources;
      if (!converted || !rows || converted.rows !== rows || converted.instance !== instance ||
          converted.revision !== revision || !publication || publication !== imagePublication ||
          !imageFrameIsCurrent(publication.frame)) throw new ProjectError('changed');
      const currentFailure = failure && failure === liveFrontFailure && liveFrontFailureIsCurrent(failure) ? failure.error : null;
      const refusal = saved.refusalEvidence ? orderedMarkedSaveRefusal(saved.refusalEvidence, currentFailure) : currentFailure;
      if (refusal) throw refusal;
      if (!cohort || cohort !== markedLiveFrontCohort || cohort.publication !== publication ||
          rows !== cohort.convertedRows || !sameMarkedSaveFrontRecords(snapshot.records, cohort.records) ||
          !sameSourceValue(tilesOf(snapshot.deck).map(({ tileId, editGroupId, copyIds }) => ({ tileId, editGroupId, copyIds })),
            cohort.targets.map(({ owner }) => owner))) {
        throw new ProjectError('binding-unavailable', { slot: 'images', reason: 'checked-live-save-handoff' });
      }
      const savedOriginal = cohort.back.savedOriginal;
      if (snapshot.records.settings.back.attachmentId !== (savedOriginal?.attachment.id ?? null) ||
          (savedOriginal && !sameImageBytes(snapshot.originals.get(savedOriginal.attachment.id), savedOriginal.bytes))) {
        throw markedBackCustodyFailure();
      }
      const binding = Object.freeze({ capture, cohort });
      bindings.set(binding, { submission: null, phase: 'bound' });
      requireCurrent(binding);
      return binding;
    },

    assertCurrent(binding) {
      requireCurrent(binding);
      return binding;
    },

    submit(submission, activate) {
      const { binding, blob, name } = submission;
      const owner = requireCurrent(binding);
      if (owner.phase !== 'bound' || !Object.isFrozen(submission) || !(blob instanceof Blob) ||
          name !== binding.capture.name || typeof activate !== 'function') {
        throw new ProjectError('binding-unavailable', { slot: 'images', reason: 'checked-live-save-handoff' });
      }
      owner.submission = submission;
      owner.phase = 'setup';
      const start = (requestSave) => {
        if (owner.phase !== 'setup') return false;
        try {
          requireCurrent(binding);
        } catch {
          owner.phase = 'refused';
          return false;
        }

        owner.phase = 'unconfirmed';
        const requested = requestSave();
        if (requested === false) return;
        // Acknowledge initiation only. The controller awaits native file completion.
        owner.phase = 'started';
        return submission;
      };
      try {
        activate(submission, start);
      } finally {
        if (owner.phase === 'setup') owner.phase = 'refused';
      }
    },

    notifyStarted(submission) {
      const owner = requireCurrent(submission.binding);
      if (owner.phase !== 'started' || owner.submission !== submission) {
        owner.phase = 'notice-rejected';
        throw new ProjectError('changed');
      }
      // The controller publishes the localized delivery status for this receipt.
      owner.phase = 'noticed';
    },
  });
  return { remember, adapter };
}


function finishCatalogTextUpdate(check) {
  if (catalogTextUpdate !== check) return;
  catalogTextUpdate = null;
  check.controller.abort();
  const offer = document.getElementById('project-text-update');
  const focused = offer.contains(document.activeElement);
  offer.hidden = true;
  offer.querySelector('[role="status"]').textContent = '';
  if (focused) document.getElementById('project-open-btn').focus();
}

function retireStaleCatalogTextUpdate() {
  if (catalogTextUpdate && !catalogTextUpdate.isCurrent()) finishCatalogTextUpdate(catalogTextUpdate);
}

function captureCatalogTextUpdate(projectBusy) {
  const doc = deckDoc;
  const book = historyBook;
  const sourceEpoch = book.sourceEpoch;
  const revision = liveRevision();
  const locale = state.lang;
  const localeRevision = langRevision;
  const view = cardView();
  const groups = new Map();
  for (const tile of tilesOf(doc)) {
    const item = tilesById.get(tile.tileId);
    const row = item && historyRowFor(item, historyPublished);
    const source = item && currentOfflineSource(item.restoredSource, item.cardJson, item.artIndex);
    const owner = row && row.history === null && source && source.installedText && !source.stageOriginal &&
      ['catalog', 'catalogToken'].includes(tile.kind) && source.canonicalId === tile.canonicalId &&
      tile.canonicalId !== null && source.artworkId === tile.artworkId &&
      item.textLocale === source.textLocale && row.requestedLocale === locale &&
      row.literal?.base.name === source.base.name && row.literal.base.typeLine === source.base.typeLine
      ? { item, source, row, input: rawModelBinding(item), revision: state.textOverrides.revision(tile.editGroupId) }
      : null;
    const members = groups.get(tile.editGroupId) ?? [];
    members.push(owner);
    groups.set(tile.editGroupId, members);
  }
  for (const [id, members] of groups) {
    if (members.some((owner) => !owner || owner.row !== members[0]?.row ||
        owner.source.canonicalId !== members[0]?.source.canonicalId)) groups.delete(id);
  }
  if (!groups.size) return null;
  const controller = new AbortController();
  const isCurrent = () => deckDoc === doc && historyBook === book && book.sourceEpoch === sourceEpoch &&
    !book.pending && state.lang === locale && langRevision === localeRevision && liveRevision() === revision &&
    [...groups.values()].every((members) => members.every(({ item, source, row, input, revision: editRevision }) =>
      tilesById.get(item.tileId) === item && book.rowOf(item.editKey) === row &&
      state.textOverrides.revision(item.editKey) === editRevision && sameBindings(input, rawModelBinding(item)) &&
      currentOfflineSource(item.restoredSource, item.cardJson, item.artIndex) === source));
  return { book, view, locale, groups, controller, isCurrent, projectBusy, changes: null };
}

function checkedCatalogTextUpdate(owner, response, view) {
  const { item, row, source } = owner;
  const text = currentCatalogText(response, source.base.isPendulum);
  if (!text || (response.locale !== 'en' && sameSourceValue(text, source.installedText)) ||
      (text.name === source.base.name && text.desc === source.base.desc && text.pendDesc === source.base.pendDesc)) return null;
  const edits = state.textOverrides.get(item.editKey);
  const edition = resolveAppEdition(edits, view);
  const group = committedArtGroups.get(item.editKey)?.group;
  const { frameOpacity = 1, frameRegionOpacity, backgroundFrame } = group?.[group.mode] ?? {};
  // Prepare both visible text and the generated text the editor can reveal on Reset.
  try {
    planCheckedOrdinaryFront({ ...item.model, ...text }, view.watermark, edition, ordinaryFacePolicy, frameOpacity, frameRegionOpacity, backgroundFrame);
    const display = Object.fromEntries(Object.keys(text).map((field) => [field, edits?.[field] ?? text[field]]));
    planCheckedOrdinaryFront({ ...item.model, ...display }, view.watermark, edition, ordinaryFacePolicy, frameOpacity, frameRegionOpacity, backgroundFrame);
  } catch (error) {
    if (error instanceof OrdinaryTextUnavailable || error instanceof CompositionError) return null;
    throw error;
  }
  return { text, current: Object.freeze({ locale: response.locale, status: 'ok', desc: text.desc, pendDesc: text.pendDesc }),
    literalBase: Object.freeze({ ...row.literal.base, name: text.name }) };
}

async function checkOpenedCatalogText(projectBusy) {
  if (catalogTextUpdate) finishCatalogTextUpdate(catalogTextUpdate);
  const check = captureCatalogTextUpdate(projectBusy);
  if (!check) return;
  catalogTextUpdate = check;
  try {
    const response = await fetchCurrentCatalogText([...check.groups.values()].map(([owner]) =>
      owner.source.canonicalId), check.locale, check.controller.signal);
    if (catalogTextUpdate !== check || !check.isCurrent() || projectBusy()) return;
    const changes = new Map();
    for (const [id, owners] of check.groups) {
      const offered = response.get(owners[0].source.canonicalId);
      if (!offered) continue;
      const updates = owners.map((owner) => checkedCatalogTextUpdate(owner, offered, check.view));
      if (updates.some((update) => update === null)) continue;
      const [{ current, literalBase }] = updates;
      changes.set(id, { owners, text: updates[0].text, current, literalBase });
    }
    if (!changes.size) return;
    const count = new Set([...changes.values()].map(({ owners }) => owners[0].source.canonicalId)).size;
    const offer = document.getElementById('project-text-update');
    offer.hidden = false;
    offer.querySelector('[role="status"]').textContent =
      t(check.locale, count === 1 ? 'projectTextUpdateOne' : 'projectTextUpdateMany', { count });
    check.changes = changes;
  } finally {
    if (!check.changes) finishCatalogTextUpdate(check);
  }
}

function applyCatalogTextUpdate() {
  const check = catalogTextUpdate;
  if (!check?.changes) return;
  if (!check.isCurrent()) {
    finishCatalogTextUpdate(check);
    return;
  }
  if (check.projectBusy() || isBusy()) return;
  const rows = new Map();
  const accept = [];
  for (const [id, { owners, text, current, literalBase }] of check.changes) {
    rows.set(id, { stamp: check.book.sourceStamp(id), current, literalBase });
    for (const { item, source } of owners) {
      const base = Object.freeze({ ...source.base, ...text });
      const textLocale = Object.freeze({ cardId: source.canonicalId, requestedLocale: check.locale,
        locale: check.locale, status: 'ok', source: 'online' });
      accept.push(prepareRestoredCatalogFacing(item, source, base, check.locale, textLocale,
        offlineCatalogModels.SAVED_PROVIDER_TEXT));
    }
  }
  finishCatalogTextUpdate(check);
  if (!check.isCurrent() || !check.book.updateCurrentText(rows)) return;
  for (const commit of accept) commit();
  for (const [id, { current, literalBase }] of rows) {
    registeredHistoryGroups.set(id, { ...registeredHistoryGroups.get(id), current, literalBase });
  }
  projectTick += 1;
  requestHistoryProjection().catch((error) => console.warn('[Project] Current text redraw failed:', error));
}

function initProject() {
  const projectNameInput = document.getElementById('project-name-input');
  // A committed change of a project control (the saved settings controls, the language, the
  // Lo-Fi/Hi-Fi switch, the destination) is a new revision of the whole document; typing in the
  // deck box, a search field or the editor is not (the deck and its edits have their own revision)
  const projectControls = new Set(Object.keys(readSettings()));
  const pdfFields = {
    'pdf-format': 'format', [PDF_IMAGE_FORMAT_CONTROL]: 'imageFormat', 'pdf-scale': 'scale',
    'pdf-gap': 'gap', 'pdf-cut-border': 'cutBorder', 'pdf-crop-marks': 'cropMarks',
    'pdf-bleed': 'bleed', 'pdf-safety-margin': 'safetyMargin', 'pdf-registration-marks': 'registrationMarks',
  };
  const projectControlChanged = (e) => {
    const el = e.target;
    const key = projectControls.has(el?.id) ? el.id : el?.name;
    if (!projectControls.has(key)) return;
    if (Object.hasOwn(pdfFields, key)) {
      const value = el.type === 'checkbox' ? el.checked : el.type === 'range' ? Number(el.value) : el.value;
      if (value === state.pdf[pdfFields[key]]) return;
    }
    if (key === 'back-mode' && el.value === state.back.mode) return;
    if (key === 'asset-mode-switch' && el.checked === (state.assetMode === ASSET_MODE_LOSSLESS)) return;

    if (key === PDF_IMAGE_FORMAT_CONTROL) {
      // Encoding changes the settings fence without retiring C07 originals.
      projectLayoutTick++;
      invalidateMarkedLiveFrontCohort();
      liveFrontPreparation?.controller.abort();
      syncPdfExportControl();
      return;
    }
    const sheetLayoutOnly = el.id === 'pdf-gap' || el.id === 'pdf-scale';
    // An active qualification already captured the full settings. Keep its
    // existing invalidation path if a layout change interrupts that work.
    if (sheetLayoutOnly && !imagePreparation && !liveFrontPreparation && !ordinaryDisplayRecovery) {
      projectLayoutTick++;
      refreshPrintPreview();
      syncPdfExportControl();
      return;
    }
    invalidateMarkedLiveFrontCohort();
    projectTick++;
    scheduleImagePublication();
  };
  // Text inputs change the committed sidebar before the debounce or blur.
  document.addEventListener('input', projectControlChanged, true);
  document.addEventListener('change', projectControlChanged, true);
  dom.cardEditModal?.addEventListener('beforetoggle', (event) => {
    if (event.newState === 'open') invalidateMarkedLiveFrontCohort();
  });
  dom.cardEditModal?.addEventListener('close', resumeMarkedLiveQualification);
  const checkedLiveSave = typeof prepareMarkedLiveAttempt === 'function' ? createMarkedProjectSaveFacet() : null;
  const saveButton = document.getElementById('project-save-btn');
  const preparedRoots = new WeakSet();
  let project = null;
  document.getElementById('project-text-update-accept').addEventListener('click', applyCatalogTextUpdate);
  document.getElementById('project-text-update-keep').addEventListener('click', () => {
    if (catalogTextUpdate) finishCatalogTextUpdate(catalogTextUpdate);
  });
  const host = {
    afterOpen() {
      void checkOpenedCatalogText(() => project.busy()).catch((error) =>
        console.warn('[Project] Current text check unavailable:', error));
    },
    t: (key, params) => t(state.lang, key, params),
    projectName: () => projectNameInput?.value,
    setProjectName: (name) => { projectNameInput.value = name; },
    get pickSaveFile() {
      return typeof window.showSaveFilePicker === 'function' ? window.showSaveFilePicker.bind(window) : null;
    },
    hasSaveActivation: () => navigator.userActivation?.isActive !== false,
    live: () => ({ instance: deckDoc.instance, revision: projectLiveRevision() }),
    // Initial project readiness still allows C01 to validate existing drafts. After that
    // preflight, the controller can ask for the strict input fence at later operation gates.
    savePreparation() {
      const front = liveFrontPreparation;
      const attempt = front ?? imagePreparation;
      const publication = front?.publication;
      const frame = publication?.frame ?? attempt?.frame;
      const layoutTick = projectLayoutTick;
      if (!attempt?.done || !frame || !imageFrameIsCurrent(frame) ||
          state.deck.some((item) => item.drawn || item.qualityRefreshing) ||
          (front && (imagePublication !== publication || !front.isCurrent()))) return null;
      return {
        attempt,
        async settle(signal) {
          const requireCurrent = () => {
            if (signal.aborted) throw new ProjectError('cancelled');
            if (projectLayoutTick !== layoutTick || !imageFrameIsCurrent(frame) ||
                attempt.controller.signal.aborted) throw new ProjectError('changed');
          };
          requireCurrent();
          await waitForPreparation(signal, () => attempt.done);
          requireCurrent();
          if (front) {
            if (imagePublication !== publication) throw new ProjectError('changed');
            return;
          }

          // Image preparation can publish one checked front attempt for this same frame.
          // Never wait for a replacement caused by a later deck or settings change.
          const ready = imagePublication;
          if (ready?.frame !== frame || ready.operation !== attempt.operation) {
            if (imagePublicationFailure?.frame === frame && imageFailureIsCurrent(imagePublicationFailure)) return;
            throw new ProjectError('changed');
          }
          const following = liveFrontPreparation;
          if (!following) return;
          if (following.publication !== ready || !following.isCurrent()) throw new ProjectError('changed');
          await waitForPreparation(signal, () => following.done);
          requireCurrent();
          if (following.controller.signal.aborted || imagePublication !== ready) throw new ProjectError('changed');
        },
      };
    },
    artworkPending(settlingArtwork = null) {
      return photoChangeIsPending() || state.deck.some((item) => photoOriginals.get(item.customArtUrl)?.pending) ||
        Boolean((imagePreparation && imagePreparation !== settlingArtwork) ||
          (liveFrontPreparation && liveFrontPreparation !== settlingArtwork) ||
          (deckDoc.copies.length === 0 && imagePublication) || imageCleanup.size);
    },
    pending({ includeQuantityDrafts = false, settlingArtwork = null } = {}) {
      // Only the next top-level attempt may retry cleanup before P13 claims
      // and stamps its live revision. Child Save and later operation gates
      // retain their original binding.
      if (!includeQuantityDrafts && project && !project.busy() && imageCleanup.size) drainImageCleanup();
      const lang = state.lang;
      const pending = [];
      if (projectRollbackFailure) pending.push(t(lang, 'projectChanged'));
      if (importing) pending.push(t(lang, 'busyLoadingCards'));
      if (refreshingRevision) pending.push(t(lang, 'busyChangingLanguage'));
      if (historyBook.pending || historyProjection !== null || (!historyProjectionFailed && !historyViewIsCurrent())) {
        pending.push(t(lang, 'busyChangingHistory'));
      }
      if (historyProjectionFailed) pending.push(t(lang, 'errataModeProjectionFailed'));
      if (dom.cardEditModal?.open || pendingSplit || pendingCreator?.submitting || pendingCreator?.artRequired) {
        pending.push(t(lang, 'editModalTitle'));
      }
      if (backPicking) pending.push(t(lang, 'backCustom'));
      if (host.artworkPending(settlingArtwork)) pending.push(t(lang, 'cardArtworkLabel'));
      if (quantityTransaction || quantityViewIncomplete || (includeQuantityDrafts && state.deck.some(hasQuantityDraft))) {
        pending.push(quantityPendingLabel());
      }
      return pending;
    },
    commitDrafts() {
      return commitQuantityDrafts(state.deck.filter(hasQuantityDraft));
    },
    // The committed document as it is now, synchronously. The controller requires the
    // full producer records before it can save a non-empty deck.
    capture() {
      if (projectRollbackFailure) throw new ProjectError('changed');
      if (pendingCreator?.submitting || pendingCreator?.artRequired) {
        throw new ProjectError('pending', { operation: t(state.lang, 'customCardTitle') });
      }
      if (quantityTransaction || quantityViewIncomplete || state.deck.some(hasQuantityDraft)) {
        throw new ProjectError('pending', { operation: quantityPendingLabel() });
      }
      if (backPicking) throw new ProjectError('pending', { operation: t(state.lang, 'backCustom') });
      if (historyBook.pending || historyProjection !== null || !historyViewIsCurrent()) {
        throw new ProjectError('pending', { operation: t(state.lang, 'busyChangingHistory') });
      }
      if (historyProjectionFailed) throw new ProjectError('binding-unavailable', { slot: 'text', reason: 'projection' });
      if (photoChangeIsPending() || imagePreparation || liveFrontPreparation || (deckDoc.copies.length === 0 && imagePublication)) {
        throw new ProjectError('pending', { operation: t(state.lang, 'cardArtworkLabel') });
      }
      if (imageCleanup.size) throw new ProjectError('binding-unavailable', { slot: 'images', reason: 'cleanup' });
      const doc = deckDoc;
      const revision = projectLiveRevision();
      const tiles = tilesOf(doc);
      const publication = imagePublication;
      const refusalEvidence = tiles.some(expectsConvertedSaveBase)
        ? Object.freeze({ doc, revision, publication, operation: publication?.operation, sourceRevision: projectSourceRevision() })
        : null;
      let captured;
      try {
        captured = captureProjectRecords(doc, revision, null, refusalEvidence);
        captured.cutout = cutoutStore.capture({ tileIds: tiles.map(({ tileId }) => tileId),
          attachmentIds: attachmentRefs(captured.records).map(({ attachmentId }) => attachmentId) });
      } catch (error) {
        if (refusalEvidence && error instanceof ProjectError &&
            ((error.code === 'binding-unavailable' && error.details.slot === 'images') ||
              (error.code === 'unsupported' && error.details.issues.every(({ slot }) => slot === 'images')))) {
          throw orderedMarkedSaveRefusal(refusalEvidence, error);
        }
        throw error;
      }
      if (captured.convertedCatalogSources || refusalEvidence) {
        if (!refusalEvidence) throw new ProjectError('changed');
        if (doc !== deckDoc || revision !== projectLiveRevision() || historyBook.pending || historyProjection !== null || historyProjectionFailed ||
            quantityTransaction || quantityViewIncomplete || state.deck.some(hasQuantityDraft)) throw new ProjectError('changed');
        if (checkedLiveSave && captured.convertedCatalogSources) {
          // P13 still runs its ordered file diagnostics before a deferred bind refusal.
          if (markedLiveFrontCohort?.doc === doc && markedLiveFrontCohortIsCurrent(markedLiveFrontCohort)) {
            captureSavedProviderText(captured, tiles);
          }
          return checkedLiveSave.remember(captured, markedLiveFrontCohort, refusalEvidence);
        }
        const primary = liveFrontFailureIsCurrent(liveFrontFailure) ? liveFrontFailure.error : null;
        throw orderedMarkedSaveRefusal(refusalEvidence, primary) ??
          new ProjectError('binding-unavailable', { slot: 'images', reason: 'converted-base-front-material' });
      }
      const sourceRevision = projectSourceRevision();
      // Each ordinary tile must have the actual checked paint of this current root.
      const missing = missingCheckedReceipt(tiles, doc, sourceRevision);
      if (missing) {
        const { tileId, editGroupId } = missing;
        if (liveFrontFailureIsCurrent(liveFrontFailure)) throw liveFrontFailure.error;
        throw new ProjectError('binding-unavailable', {
          slot: 'requires', reason: 'source-publication', tileId, editGroupId,
        });
      }
      if (doc !== deckDoc || revision !== projectLiveRevision() || historyBook.pending || historyProjection !== null || historyProjectionFailed ||
          quantityTransaction || quantityViewIncomplete || state.deck.some(hasQuantityDraft)) throw new ProjectError('changed');
      captureSavedProviderText(captured, tiles);
      return checkedLiveSave ? checkedLiveSave.remember(captured, null) : captured;
    },
    // Read when the controller needs it: producers (P03's selection) start after the buttons do
    get env() {
      return {
        validators: {
          composition: (data, { owners }) => validateCompositionRecord({ v: COMPOSITION_VERSION, data }, owners.groupOrder),
          text(data, context) {
            const problems = validateTextRecord(data, context);
            if (context.mode !== 'save' || problems?.length) return problems;
            const tile = [...context.owners.tiles.values()].find(({ kind }) => kind === 'catalog' || kind === 'catalogToken');
            if (!tile) return problems;
            // Save's independently verified dataset view must agree with the
            // live recovery proof, just as the detached Open checks it.
            const live = currentHistoryContext();
            if (!live || !context.reference ||
                !sameSourceValue(live.reference.descriptor, context.reference.descriptor) ||
                !sameSourceValue(live.reference.resources, context.reference.resources)) {
              throw new ProjectError('binding-unavailable', { slot: 'requires', reason: 'restore-catalog-reference',
                id: 'pf-reference', tileId: tile.tileId, editGroupId: tile.editGroupId,
                copyIds: tile.copies.map(({ copyId }) => copyId) });
            }
            for (const row of data.byEdit) {
              if (!row.history) continue;
              const { datasetId, version } = row.history;
              const expected = live.datasets.get(datasetId);
              const observed = context.datasets.get(datasetId);
              if (!expected || expected.version !== version || observed?.version !== version ||
                  observed.digests.get(expected.path) !== expected.sha256) {
                throw new ProjectError('binding-unavailable', { slot: 'text', reason: 'restore-history-source',
                  id: datasetId, editGroupId: row.editGroupId });
              }
            }
            return problems;
          },
          images: validateImagesRecord,
          typography: (data, { owners, text }) => validateTypographyRecord(data, { editGroupIds: owners.groupOrder, text }),
          ...(selection ? { selection: (data, ctx) => selection.validate(data, ctx) } : {}),
        },
        customTypes: Object.keys(CUSTOM_CARD_TYPES),
        openReference: openSnapshot,
        assetRequirements: (records, owners, checked) =>
          planCheckedProjectResources(records, owners, checked).map(({ requirement }) => requirement),
        nameRecipeProviderMatches,
      };
    },
    async prepare(candidate, { operation, signal }) {
      if (projectRollbackFailure) throw new ProjectError('changed');
      if (imageCleanup.size) throw new ProjectError('binding-unavailable', { slot: 'images', reason: 'cleanup' });
      const oldRoot = captureActiveProjectRoot();
      const prepared = await prepareDetachedProjectOwners(candidate, operation, signal, oldRoot, () =>
        projectRootIsCurrent(oldRoot) &&
        host.pending({ includeQuantityDrafts: true }).length === 0 && imageCleanup.size === 0);
      preparedRoots.add(prepared);
      return prepared;
    },
    install(prepared) {
      if (!preparedRoots.has(prepared) || projectRollbackFailure) throw new ProjectError('changed');
      prepared.install();
      preparedRoots.delete(prepared);
    },
    discard(prepared) {
      if (!preparedRoots.has(prepared)) return;
      prepared.discard();
      preparedRoots.delete(prepared);
    },
    download: (blob, name, requireCurrent) => downloadBlob(blob, name, {
      keepAliveMs: 60_000,
      requireCurrent,
    }),
    labelOf: projectLabelOf,
    reveal: revealProjectOwner,
    restoredHeading: () => {
      if (!state.deck.length) return dom.deckTextarea;
      const heading = sectionHeads[state.deck[0].section];
      return heading?.isConnected && heading.parentNode === dom.previewGrid ? heading : null;
    },
  };
  project = createProjectController(host, {
    checkedLiveSave: checkedLiveSave?.adapter ?? null, allowConvertedOpen: true,
  });
  project.attach({
    saveButton,
    openButton: document.getElementById('project-open-btn'),
    fileInput: document.getElementById('project-file-input'),
    statusEl: document.getElementById('project-status'),
    openProgress(cancelButton) {
      projectOpening = cancelButton !== null;
      if (cancelButton) {
        cancelButton.setAttribute('aria-describedby', dom.previewBusyText.id);
        dom.previewBusyText.after(cancelButton);
      }
      syncBusyLabels();
      cancelButton?.focus({ preventScroll: true });
    },
  });
  projectSaveHook = () => project.save({ invoker: saveButton });
  refreshProjectArtworkPending = project.refreshArtworkPending;
  return project;
}

// ---------------------------------------------------------------------------------------------
// Split one copy to edit it alone (C01 split; the editor's draft, committed only on its Save)

// The split being edited: { sourceTileId, copyId, revision, instance, languageRevision, historyEpoch, tileId,
// editGroupId, item, staged } (see startSplit), else null
let pendingSplit = null;
// The unsourced creator owns a prospective copy and group until its Add.
let pendingCreator = null;
// Reserve an editor request before awaiting its photo or other asynchronous preparation.
let editorRequest = 0;
let pendingEditorOpenings = 0;

function creatorSubmissionPending() {
  if (!pendingCreator?.submitting) return false;
  setStatus(t(state.lang, 'projectPending', { operation: t(state.lang, 'customCardTitle') }), 'info');
  return true;
}

function beginEditorRequest({ studio = false } = {}) {
  if (activePdfExport || creatorSubmissionPending()) return null;
  // Opening Studio alone does not suspend or invalidate the checked fronts.
  if (!studio) invalidateMarkedLiveFrontCohort();
  if (pendingSplit) cancelSplit(pendingSplit);
  if (pendingCreator) cancelCreator(pendingCreator);
  return ++editorRequest;
}

function creatorIsCurrent(creator) {
  const { item } = creator;
  const donor = creator.duplicate;
  return pendingCreator === creator && editorRequest === creator.request && deckDoc === creator.doc &&
    item.tileId === creator.tileId && item.editKey === creator.editGroupId &&
    item.copyIds.length === 1 && item.copyIds[0] === creator.copyId && item.cardJson.id === creator.cardId &&
    langRevision === creator.languageRevision && state.lang === creator.view.lang &&
    state.useMagicWording === creator.view.useMagicWording && state.showNormal === creator.view.showNormal &&
    (!donor?.restoredCatalog || currentRestoredCatalogSource(donor.source) === donor.restoredCatalog) &&
    !creator.controller.signal.aborted && !projectRollbackFailure && !quantityTransaction && !quantityViewIncomplete;
}

function creatorArtIsCurrent(creator) {
  const { item } = creator;
  return creatorIsCurrent(creator) && item.cardJson === creator.initialCard &&
    item.customArtUrl === null && item.artIndex === creator.artIndex && item.restoredSource == null;
}

function releaseCreatorArtSource(owner) {
  // An abort may already have attempted its release. Keep that failed
  // disposer for a later explicit retry instead of retrying it immediately.
  if (owner.cleanupFailure) queueImageCleanup(owner.release, false);
  else releaseImageOwner(owner.release, false);
}

function retireCreatorArtOwner(creator, retry = false) {
  const owner = creator.artOwner;
  creator.artOwner = null;
  creator.artDescriptor = null;
  if (owner) {
    releaseCreatorArtSource(owner);
    if (imageCleanup.has(owner.release)) creator.artCleanup = owner.release;
  } else if (retry && creator.artCleanup && imageCleanup.has(creator.artCleanup)) {
    releaseImageOwner(creator.artCleanup, false);
  }
  if (creator.artCleanup && !imageCleanup.has(creator.artCleanup)) creator.artCleanup = null;
  return creator.artCleanup === null;
}

function cancelCreator(creator) {
  if (pendingCreator !== creator) return;
  pendingCreator = null;
  retireCreatorArtOwner(creator);
  creator.controller.abort();
  creator.proposal = null;
  creator.original = null;
  creator.base = null;
  creator.acceptedArtDraft = null;
  for (const target of creator.cutoutTargets?.values() ?? []) cutoutStore.discardDraft(target);
  releasePhoto(creator.item.customArtUrl);
}

/** Check one gallery image for the detached custom copy before retiring its
 * current draft. Converted bytes become an independent local foreground. */
async function loadDuplicateArtChoice(creator, index, isCurrent) {
  const { duplicate, initialCard, controller: { signal } } = creator;
  const descriptor = creator.artDescriptor;
  const current = () => descriptor?.isCurrent() && isCurrent() === true &&
    tilesById.get(duplicate.source.tileId) === duplicate.source;
  const artworkId = artworkIdAt(initialCard, index);
  if (!current() || !artworkId || artIndexOfId(initialCard, artworkId) !== index) return null;
  if (index === creator.artIndex) {
    const choice = { index, base: duplicate.base, originals: duplicate.originals };
    creator.pendingGalleryChoice = choice;
    return choice;
  }
  const ready = getReferenceState();
  const canonical = ready?.view?.resolve(String(initialCard.sourceId));
  const address = catalogArtAddress(initialCard, artworkId);
  const referenceCurrent = () => current() && getReferenceState() === ready;
  if (ready?.state !== 'ready' || !['primary', 'alias'].includes(canonical?.match) ||
      ready.view.artwork(canonical.canonicalId, artworkId) !== artworkId || !address) return null;
  let id;
  let bytes;
  try {
    const captured = await captureCatalog(address, { signal });
    id = captured.id;
    bytes = captured.bytes;
  } catch (error) {
    if (!referenceCurrent() || !(error instanceof ArtSourceError) ||
        error.kind !== 'unavailable' || !error.retryable ||
        ready.view.tokenStatus(canonical.canonicalId) !== 'nonToken') return null;
    const request = Object.freeze({
      requestId: Symbol('duplicate-gallery'), cardJson: immutablePdfValue(initialCard),
      artworkId, selectedIndex: index, selectedAddress: address,
      requestAddress: buildCorsSafeImageUrls(address).primary,
    });
    try {
      const captured = await captureConvertedCatalog(request, {
        signal, isCurrent: (requestId) => requestId === request.requestId && referenceCurrent(),
      });
      id = captured.attachment.id;
      bytes = captured.copyBytes();
    } catch {
      return null;
    }
  }
  if (!referenceCurrent() || !bytes) return null;
  const choice = { index, base: { artworkId: null, attachmentId: id }, originals: new Map([[id, bytes]]), ready };
  creator.pendingGalleryChoice = choice;
  return choice;
}

/** Build a real detached C01 addition for the selected local type. The
 * reservation, rather than a committed tile, owns its source and IDs. */
async function prepareCreatorProposal(creator, cardJson, choice = null) {
  const { item } = creator;
  const { duplicate } = creator;
  const selected = choice ?? creator.galleryChoice;
  const artIndex = selected?.index ?? creator.artIndex;
  if (!creatorIsCurrent(creator) || !isCustomCard(cardJson) || cardJson.id !== creator.cardId ||
      (!duplicate && (cardJson.sourceId != null || cardJson.card_images))) {
    throw new ProjectError('changed');
  }
  const card = immutablePdfValue(cardJson);
  const sectionForCreator = () => duplicate?.source.section ?? sectionForMadeHere({ cardJson: card }, currentDestination());
  const section = sectionForCreator();
  const previous = creator.proposal;
  if (previous?.isCurrent() && previous.artIndex === artIndex && sameSourceValue(previous.card, card)) return previous;
  const generation = ++creator.generation;
  creator.proposal = null;
  const current = () => creatorIsCurrent(creator) && generation === creator.generation && section === sectionForCreator();
  const next = appendTiles(creator.doc, [{ section, kind: 'custom', canonicalId: null,
    artworkId: null, rawPasscode: null, qty: 1, defaultKey: null, editGroupId: item.editKey }], {
    ...deckIds, copy: () => item.copyIds[0], tile: () => item.tileId,
  }, { after: duplicate?.source.tileId ?? null }).doc;
  // A checked local derivative already owns its printed number. Avoid making
  // a fresh registry allocation while constructing the detached type model.
  const baseCard = duplicate?.printed ? { ...card, sourceId: null } : card;
  let base = await generateCurrentModel({ cardJson: baseCard, artIndex,
    restoredSource: duplicate?.baseDataUrl ? { dataUrl: duplicate.baseDataUrl } : null }, creator.view);
  if (duplicate?.printed) {
    base = checkedCustomCreatorBase(base, { ...duplicate.printed, tileId: item.tileId, language: creator.view.lang });
  }
  if (!current()) throw new ProjectError('changed');
  let original = creator.original;
  if (card.sourceId == null && !duplicate?.base && original?.dataUrl !== base.artworkUrl) {
    // This is the actual generated reset artwork shared by unsourced types.
    // A failure does not qualify a prospective C07 source; the existing
    // ordinary creator can still add its card through the legacy path.
    try {
      const captured = await captureGenerated(base.artworkUrl, { signal: creator.controller.signal });
      original = { dataUrl: base.artworkUrl, captured };
    } catch (error) {
      if (!current()) throw new ProjectError('changed');
      console.warn('[Creator] Generated original unavailable for checked artwork:', error);
      original = null;
    }
  }
  if (!current()) throw new ProjectError('changed');
  creator.original = original;
  creator.base = base;
  let proposal;
  const isCurrent = () => creator.proposal === proposal && current();
  const source = original ? Object.freeze({
    kind: 'generated', artworkId: null, cardJson: card, dataUrl: original.dataUrl,
    attachmentId: original.captured.id, mime: original.captured.mime, byteLength: original.captured.byteLength,
    widthPx: original.captured.widthPx, heightPx: original.captured.heightPx,
    copyBytes() {
      if (!isCurrent()) throw new ProjectError('changed');
      return new Uint8Array(original.captured.bytes);
    },
  }) : null;
  proposal = Object.freeze({ doc: next, card, section, artIndex, base: immutablePdfValue(base), source,
    ...(duplicate ? { duplicateArt: { group: duplicate.group, originals: selected?.originals ?? duplicate.originals,
      base: selected?.base ?? duplicate.base, replaceForeground: choice !== null } } : {}),
    tileId: item.tileId, editGroupId: item.editKey, copyIds: Object.freeze([...item.copyIds]), isCurrent });
  creator.proposal = proposal;
  return proposal;
}

/** Accept the exact captured draft while its independent editor opening and
 * the old prospective source are still current. Supersession happens later. */
function acceptCreatorArtDraft(creator, draft, isCurrent) {
  try {
    const descriptor = creator.artDescriptor;
    if (creator.submitting || creator.artPreparing || !descriptor?.isCurrent() ||
        !Object.isFrozen(draft) || draft?.source !== descriptor.artSource ||
        typeof draft.isCurrent !== 'function' || typeof isCurrent !== 'function' ||
        isCurrent() !== true || draft.isCurrent() !== true || !descriptor.isCurrent()) return false;
    creator.acceptedArtDraft = draft;
    return true;
  } catch {
    return false;
  }
}

/** Prepare the selected type's genuine artwork owner within this reservation.
 * A failed replacement may retry the same accepted P07 snapshot after its old
 * opening has retired, but never invent a replacement draft or source. */
async function prepareCreatorArtwork(creator, cardJson, { previousDraft = null, choice = null, isCurrent } = {}) {
  const callerCurrent = () => {
    try {
      return creatorArtIsCurrent(creator) && typeof isCurrent === 'function' && isCurrent() === true;
    } catch {
      return false;
    }
  };
  if (!callerCurrent()) return { ok: false, reason: 'stale' };
  if (creator.submitting || creator.artPreparing) return { ok: false, reason: 'refused' };
  if (choice && (choice !== creator.pendingGalleryChoice ||
      (choice.ready && choice.ready !== getReferenceState()))) return { ok: false, reason: 'refused' };
  const initial = !creator.artRequired && !creator.artSelected;
  creator.artRequired = true;
  if (!isCustomCard(cardJson) || !sameSourceValue(cardJson, { ...creator.initialCard, customCard: cardJson.customCard }) ||
      (creator.artSelected ? !previousDraft || previousDraft !== creator.acceptedArtDraft : previousDraft !== null)) {
    return { ok: false, reason: 'refused' };
  }

  const attempt = {};
  const signal = creator.controller.signal;
  const requestCurrent = () => creator.artAttempt === attempt && callerCurrent();
  creator.artAttempt = attempt;
  creator.artPreparing = true;
  const unavailable = () => {
    if (!initial) return { ok: false, reason: 'refused' };
    creator.artRequired = false;
    return { ok: false, reason: 'unavailable' };
  };
  try {
    if (!retireCreatorArtOwner(creator, true)) return { ok: false, reason: 'refused' };
    if (!requestCurrent()) return { ok: false, reason: 'stale' };
    let proposal;
    try {
      proposal = await prepareCreatorProposal(creator, cardJson, choice);
    } catch (error) {
      if (!requestCurrent()) return { ok: false, reason: 'stale' };
      if (error instanceof DeckStateError && error.code === 'capacity') return unavailable();
      throw error;
    }
    if (!requestCurrent() || !proposal.isCurrent()) return { ok: false, reason: 'stale' };
    if (!proposal.source && !proposal.duplicateArt) return unavailable();
    const sourceCurrent = (offered, reservation, ownerSignal) => offered === proposal &&
      reservation === creator.reservation && ownerSignal === signal &&
      requestCurrent() && proposal.isCurrent();
    const owner = await prepareProspectiveArtSource(proposal, {
      parentDoc: creator.doc, reservation: creator.reservation, signal, isCurrent: sourceCurrent,
      previousDraft,
      acceptsDraft: (draft, offered, reservation, ownerSignal) => draft === previousDraft &&
        draft === creator.acceptedArtDraft && sourceCurrent(offered, reservation, ownerSignal),
    });
    if (!sourceCurrent(proposal, creator.reservation, signal)) {
      releaseCreatorArtSource(owner);
      if (creator.artAttempt === attempt && imageCleanup.has(owner.release)) creator.artCleanup = owner.release;
      return { ok: false, reason: 'stale' };
    }
    if (owner.source?.kind !== 'prospective' || owner.source.operation !== proposal ||
        owner.source.reservation !== creator.reservation || owner.source.doc !== proposal.doc ||
        owner.source.copyIds !== proposal.copyIds) {
      releaseCreatorArtSource(owner);
      if (imageCleanup.has(owner.release)) creator.artCleanup = owner.release;
      return { ok: false, reason: 'refused' };
    }
    creator.artOwner = owner;
    const descriptor = Object.freeze({ ok: true, proposal, artSource: owner.source,
      isCurrent: () => creator.artDescriptor === descriptor && creator.artOwner === owner &&
        sourceCurrent(proposal, creator.reservation, signal),
    });
    creator.artDescriptor = descriptor;
    if (choice) {
      creator.galleryChoice = choice;
      creator.pendingGalleryChoice = null;
    }
    creator.artSelected = true;
    return descriptor;
  } catch (error) {
    if (typeof error?.retryCleanup === 'function') {
      const release = () => error.retryCleanup();
      queueImageCleanup(release, false);
      if (creator.artAttempt === attempt) creator.artCleanup = release;
    }
    console.warn('[Creator] Checked artwork preparation refused:', error);
    return { ok: false, reason: requestCurrent() ? 'refused' : 'stale' };
  } finally {
    if (creator.artAttempt === attempt) creator.artPreparing = false;
  }
}

/** Ordinary creator Add uses the reserved C01 owner and its detached edits.
 * The photo is retained before publishing the new copy and its edit group. */
async function finishCreator(creator, edits) {
  // Save has closed the form. A submitted Add now owns its pending work
  // until acceptance or explicit failure, not until the next editor opens.
  if (pendingCreator !== creator) {
    setStatus(t(state.lang, 'errorDeckChanged'), 'warn');
    return false;
  }
  if (creator.submitting || creator.artRequired || creator.artPreparing) return false;
  creator.submitting = true;
  const { item } = creator;
  const card = item.cardJson;
  const photo = item.customArtUrl;
  const view = cardView();
  const assetMode = state.assetMode;
  let prepared, nextEdits, nextPhotos, nextOriginals, original, base;
  try {
    if (!creatorIsCurrent(creator)) throw new ProjectError('changed');
    const acceptedEdits = immutablePdfValue(edits);
    prepared = await prepareCreatorProposal(creator, card);
    base = creator.base;
    const assertTypography = await prepareEditedTypography(item.editKey, base, acceptedEdits, view, assetMode);
    if (photo) {
      if (!photo.startsWith('blob:') || photoOriginals.has(photo)) throw new ProjectError('changed');
      const chosen = await readPhoto(item);
      if (!(chosen instanceof Blob) || !chosen.size) throw new ProjectError('changed');
      original = await captureUploadBlob(chosen, { signal: creator.controller.signal });
    }
    if (!prepared.isCurrent() || item.cardJson !== card || item.customArtUrl !== photo ||
        state.textOverrides.has(item.editKey) || state.photosByGroup.has(item.editKey) ||
        state.customTypesByGroup.has(item.editKey) || committedArtGroups.has(item.editKey) ||
        tilesById.has(item.tileId) || (photo && photoOriginals.has(photo))) throw new ProjectError('changed');
    if (assertTypography && (assetMode !== state.assetMode || !sameSourceValue(view, cardView()))) {
      throw new ProjectError('changed');
    }
    assertTypography?.();
    nextEdits = state.textOverrides.withEdit(item.editKey, acceptedEdits);
    nextPhotos = state.photosByGroup;
    nextOriginals = photoOriginals;
    if (photo) {
      nextPhotos = new Map(nextPhotos);
      nextOriginals = new Map(nextOriginals);
      nextPhotos.set(item.editKey, photo);
      nextOriginals.set(photo, { url: photo, pending: false, blob: original });
    }
    if (tilesOf(prepared.doc).some((tile) => tile.tileId !== item.tileId && !tilesById.has(tile.tileId))) {
      throw new ProjectError('changed');
    }
  } catch (error) {
    if (pendingCreator === creator) {
      if (error instanceof DeckStateError) reportDeckError(error);
      else setStatus(t(state.lang, 'errorDeckChanged'), 'warn');
      cancelCreator(creator);
    }
    return false;
  }

  // No await or dialog callback may observe partially published ownership.
  // applyDoc installs the exact next document before presentation work.
  quantityViewIncomplete = true;
  state.textOverrides = nextEdits;
  state.photosByGroup = nextPhotos;
  photoOriginals = nextOriginals;
  if (photo) photoSourceEpoch++;
  return publishCreator(creator, prepared, base);
}

/** Install the accepted C01 reservation and its genuine mapper result. Both
 * Add paths stage and publish their logical group inputs before this call. */
async function publishCreator(creator, prepared, base, displayPaint = null, acceptedCutoutId = null) {
  const { item } = creator;
  pendingCreator = null;
  creator.proposal = null;
  creator.original = null;
  creator.base = null;
  creator.acceptedArtDraft = null;
  try {
    applyDoc(prepared.doc, new Map([[item.tileId, item]]), { keepViewIncomplete: true });
    const inherited = creator.duplicate?.cutoutOriginal;
    const selected = creator.duplicate && prepared.duplicateArt?.base?.attachmentId;
    for (const target of creator.cutoutTargets?.values() ?? []) {
      if (target.original.attachmentId === acceptedCutoutId) {
        cutoutStore.forkDraft(target, { tileId: item.tileId, original: target.original }, { move: true });
      } else cutoutStore.discardDraft(target);
    }
    if (inherited && inherited.original.attachmentId === acceptedCutoutId &&
        (selected ?? creator.duplicate.base?.attachmentId ?? null) === inherited.baseId) {
      cutoutStore.retainOriginal(inherited.original, null, { target: { tileId: item.tileId, original: inherited.original } });
    }
    // Reuse the genuine selected mapper result in the ordinary history/draw
    // pipeline, with its same-call printed receipt intact.
    const binding = historySourceBinding(item);
    const source = generatedTextSource(binding, base);
    if (source) {
      historySourceRows.set(item, { binding, source });
      preparedHistoryBases.set(item, { binding: rawModelBinding(item), base });
    }
    quantityViewIncomplete = false;
    await requestHistoryProjection();
    if (deckDoc === prepared.doc && item.canvas?.style.visibility === 'hidden' && !checkedArtFailure(item)) {
      showEditorRedrawPaint(item, displayPaint);
    }
    item.cardEl?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  } catch (error) {
    if (quantityViewIncomplete) scheduleImagePublication();
    console.warn('[Creator] Accepted card publication incomplete:', error);
    setStatus(t(state.lang, 'errorGeneric', { msg: error.message }), 'error');
  } finally {
    if (!retireCreatorArtOwner(creator)) scheduleImagePublication();
    creator.controller.abort();
  }
  return true;
}

/** The checked creator Add keeps the current P07 opening alive through the
 * final check. Its original bytes and group values become committed inputs
 * only when the exact reserved document and selected card are accepted. */
async function commitCreatorArt(creator, { item, transaction, edits, artSource, artDraft, copyCardsPreview, isCurrent }) {
  const descriptor = creator?.artDescriptor;
  const proposal = descriptor?.proposal;
  const stale = () => ({ ok: false, reason: 'stale' });
  const refused = () => ({ ok: false, reason: 'refused' });
  const current = () => {
    try {
      return Boolean(creator && descriptor && creatorArtIsCurrent(creator) &&
        creator.item === item && creator.transaction === transaction && !creator.artPreparing &&
        creator.artDescriptor === descriptor && creator.artOwner?.source === artSource &&
        descriptor.artSource === artSource && artSource.operation === proposal &&
        descriptor.isCurrent() && artDraft?.source === artSource && Object.isFrozen(artDraft) &&
        typeof artDraft.isCurrent === 'function' && artDraft.isCurrent() === true &&
        typeof isCurrent === 'function' && isCurrent() === true && descriptor.isCurrent());
    } catch {
      return false;
    }
  };
  if (!current()) return stale();
  if (creator.submitting) return refused();
  // As with an ordinary submitted Add, a competing editor cannot cancel
  // this reservation while its retained originals are being validated.
  creator.submitting = true;
  const view = cardView();
  const assetMode = state.assetMode;
  try {
    if (!edits || typeof edits !== 'object' || Array.isArray(edits)) return refused();
    const key = creator.editGroupId;
    const acceptedEdits = immutablePdfValue(edits);
    const base = creator.base;
    captureCompositionRow(key, base, acceptedEdits);
    const assertTypography = await prepareEditedTypography(key, base, acceptedEdits, view, assetMode);
    if (!current()) return stale();
    let group = artDraft.group();
    const values = artDraft.values();
    if (validateImagesRecord({ byEdit: [{ ...group, editGroupId: key }] }).length ||
        !sameGroupImages(group, cloneGroupImages(values))) return refused();
    const sourced = proposal.card.sourceId != null;
    // Reset in a sourced duplicate restores the original picture as its
    // locally retained foreground, without the donor's catalog receipt.
    if (sourced && group.foreground === null && proposal.duplicateArt?.base) {
      const { attachmentId } = proposal.duplicateArt.base;
      const foreground = { origin: 'upload', attachmentId };
      group = { ...group, foreground };
      values.foreground = { ...foreground, bytes: proposal.duplicateArt.originals.get(attachmentId) };
    }
    if (sourced && (!creator.duplicate || !hasUploadedForeground(group))) return refused();
    group = immutablePdfValue(group);
    const retained = { ...group };
    for (const layer of ['foreground', 'background']) {
      const ref = group[layer];
      if (ref === null) continue;
      const bytes = values[layer].bytes;
      if (!(bytes instanceof Uint8Array) || !bytes.byteLength) return refused();
      const copy = new Uint8Array(bytes);
      const id = await attachmentIdOf(copy);
      if (!current()) return stale();
      if (id !== ref.attachmentId) return refused();
      retained[layer] = Object.freeze({ ...ref, bytes: copy });
    }

    // An independent sourced derivative keeps its local foreground. For other
    // creators the checked reset base remains embedded, even under a photo.
    const bases = new Map();
    if (!sourced) {
      const inherited = creator.duplicate?.base;
      const source = proposal.source;
      const bytes = inherited ? creator.duplicate.originals.get(inherited.attachmentId) : source?.copyBytes();
      const expectedId = inherited?.attachmentId ?? source?.attachmentId;
      if (!(bytes instanceof Uint8Array) || !bytes.byteLength || !expectedId) return refused();
      const baseId = await attachmentIdOf(bytes);
      if (!current()) return stale();
      if (baseId !== expectedId) return refused();
      bases.set(item.tileId, Object.freeze({ artworkId: null, attachmentId: baseId, bytes }));
    }

    const tile = tileOf(proposal.doc, item.tileId);
    if (!tile || tile.editGroupId !== key || tile.qty !== 1 || tile.copyIds[0] !== creator.copyId ||
        tile.kind !== 'custom' || tile.artworkId !== null || tile.section !== proposal.section ||
        state.textOverrides.has(key) || state.photosByGroup.has(key) || state.customTypesByGroup.has(key) ||
        state.errataByGroup.has(key) ||
        committedArtGroups.has(key) || tilesById.has(tile.tileId)) return stale();
    if (isBusy() || imageCleanup.size || state.deck.some(hasQuantityDraft)) return refused();
    const existing = checkedLiveProjectTiles(deckDoc);
    const nextEdits = state.textOverrides.withEdit(key, acceptedEdits);
    let nextArt = committedArtGroups;
    // As for a committed artwork edit, a group with no departure from its
    // defaults uses the ordinary generated original. Its exact data URL is
    // retained in the accepted mapper result. A checked change owns the full
    // artwork state and hidden base, with no parallel legacy photo owner.
    if (!sameGroupImages(group, defaultGroupImages())) {
      if (existing.length && (!imagePublication || !imageFrameIsCurrent(imagePublication.frame))) return refused();
      const context = currentHistoryContext();
      if (existing.some((member) => {
        const owner = liveCheckedSourceOwner(member, context, state.watermark, state.assetMode);
        return !owner.sourceReady || !owner.targetReady || owner.item.drawn || owner.item.qualityRefreshing;
      })) return refused();
      nextArt = new Map(committedArtGroups);
      nextArt.set(key, Object.freeze({ group, values: Object.freeze(retained), bases }));
    }
    if (!current() || (assertTypography && (assetMode !== state.assetMode || !sameSourceValue(view, cardView())))) {
      return stale();
    }
    assertTypography?.();
    const displayPaint = copyArtworkEditorPaint(copyCardsPreview, nextArt.get(key)?.group, item.canvas);

    // One synchronous logical acceptance, followed by the ordinary live
    // history/draw/publication pipeline. No old editor callback can observe
    // an accepted selected type without its corresponding group and copy.
    quantityViewIncomplete = true;
    item.cardJson = proposal.card;
    item.artIndex = proposal.artIndex;
    if (creator.duplicate?.printed || creator.duplicate?.baseDataUrl) {
      const { printed } = creator.duplicate;
      if (printed) checkedLocalBases.set(base, Object.freeze({ cardJson: item.cardJson, printedSource: printed }));
      item.restoredSource = Object.freeze({ cardJson: item.cardJson, base, uploadOnly: Boolean(printed),
        lang: view.lang, magic: view.useMagicWording, showNormal: view.showNormal, dataUrl: base.artworkUrl });
    }
    state.textOverrides = nextEdits;
    committedArtGroups = nextArt;
    const selectedOriginal = proposal.duplicateArt?.base;
    const inheritedOriginal = creator.duplicate?.cutoutOriginal;
    const inheritedId = artDraft.cutoutOriginalId !== null && inheritedOriginal &&
      inheritedOriginal.baseId === (selectedOriginal?.attachmentId ?? null)
      ? inheritedOriginal.original.attachmentId : null;
    const acceptedCutoutId = artDraft.cutoutOriginalId ?? inheritedId ??
      (selectedOriginal?.artworkId ? selectedOriginal.attachmentId : null) ?? group.foreground?.attachmentId ??
      selectedOriginal?.attachmentId ?? proposal.source?.attachmentId;
    await publishCreator(creator, proposal, base, displayPaint, acceptedCutoutId);
    return { ok: true };
  } catch (error) {
    console.warn('[Creator] Checked Add preparation refused:', error);
    return current() ? refused() : stale();
  } finally {
    if (pendingCreator === creator) creator.submitting = false;
  }
}

async function trackEditorOpening(open) {
  pendingEditorOpenings++;
  try {
    syncPdfExportControl();
    return await open();
  } finally {
    pendingEditorOpenings--;
    syncPdfExportControl();
  }
}

function openOtherEditor(item, applyingCutout = null) {
  if (state.deck.includes(item) && (historyProjection !== null || historyProjectionFailed)) return;
  const request = beginEditorRequest();
  if (request === null) return;
  const doc = deckDoc;
  return trackEditorOpening(async () => {
    // A Save publishes its new image sources asynchronously. Opening the
    // modal too early would bind no artwork and suspend the checked redraw.
    const current = () => request === editorRequest && doc === deckDoc && tilesById.get(item.tileId) === item &&
      !projectOpening && !activePdfExport && !isBusy() && !dom.cardEditModal.open &&
      (applyingCutout ? applyingCutout() : !document.querySelector('dialog[open]'));
    if (committedArtGroups.size || item.restoredSource?.uploadOnly) {
      if (!imagePublication || !imageFrameIsCurrent(imagePublication.frame)) {
        await awaitImagePublication(current);
        if (!current()) return;
      }
      // Edit pauses the converted deck's entire pass. Don't strand a newly
      // applied layer on another tile that has no temporary picture.
      const uncovered = () => liveFrontPreparation && state.deck.some((member) =>
        needsCheckedTilePaint(member) && !editorTileDisplayed(member));
      if (uncovered()) {
        const message = t(state.lang, 'artStatusLoading');
        const previous = { message: dom.statusMessage.textContent, type: statusType, notes: deckSummaryNotes };
        const owner = statusOwner;
        setStatus(message);
        try {
          while (current() && uncovered()) await liveFrontPreparation.done;
        } finally {
          if (statusOwner === owner && dom.statusMessage.textContent === message) {
            setStatus(previous.message, previous.type, previous.notes);
          }
        }
        if (!current()) return;
      }
    }
    return openCardEditDialog(item);
  });
}

function currentCutoutSources() {
  const root = imagePublication;
  if (!root || !imageFrameIsCurrent(root.frame)) return null;
  try {
    return root.publication.cutoutSources();
  } catch (error) {
    if (!(error instanceof ArtStateError || error instanceof ProjectError)) throw error;
    return null;
  }
}

function cutoutSourceFor(item, opening, checkedSource = undefined) {
  const source = opening ?? (checkedSource === undefined ? currentCutoutSources()?.get(item.tileId) : checkedSource);
  if (!source?.original || (opening && !source.isCurrent())) return null;
  const split = pendingSplit?.item === item ? pendingSplit : null;
  const creator = pendingCreator?.item === item ? pendingCreator : null;
  const inherited = creator?.duplicate?.cutoutOriginal;
  const donor = split?.source ?? item;
  let retained = null;
  if (source.cutoutOriginalId !== null) {
    retained = inherited && (source.baseOriginal?.attachmentId ?? null) === inherited.baseId &&
      (source.cutoutOriginalId === undefined || source.cutoutOriginalId === inherited.original.attachmentId)
      ? inherited.original
      : cutoutStore.getOriginalForTile(donor.tileId,
        source.cutoutOriginalId ?? (source.foregroundId ? undefined : source.original.attachmentId));
  }
  const blob = retained && cutoutStore.getOriginalBytes(retained);
  return blob ? { ...source, original: retained, readOriginal: () => blob } : source;
}

function cutoutOriginalForTile(item) {
  const base = compositionRows.get(item)?.imageSource?.base;
  const attachmentId = base?.converted?.attachment.id ?? base?.original?.id;
  const foreground = item.customArtUrl || committedArtGroups.get(item.editKey)?.group.foreground;
  return foreground || item.artworkId === null ? cutoutStore.getOriginalForTile(item.tileId)
    : attachmentId ? cutoutStore.getOriginalForTile(item.tileId, attachmentId) : null;
}

function forkCutoutTileDraft(source, destination, original = cutoutOriginalForTile(source)) {
  if (original) cutoutStore.forkDraft({ tileId: source.tileId, original }, { tileId: destination.tileId, original },
    { move: !tilesById.has(source.tileId) });
}

function discardReplacedCutoutSources(editGroupId, exceptAttachmentId) {
  for (const item of state.deck) {
    if (item.editKey === editGroupId) {
      cutoutStore.discardTileDrafts(item.tileId, { exceptAttachmentId });
    }
  }
}

function rememberAppliedCutoutSource(item, attachmentId) {
  const original = cutoutStore.getOriginalForTile(item.tileId, attachmentId);
  if (!original) return;
  for (const member of state.deck) {
    if (member !== item && member.editKey === item.editKey && member.artworkId === item.artworkId) {
      cutoutStore.retainOriginal(original, null, { target: { tileId: member.tileId, original } });
    }
  }
}

function bindCutoutTarget({ tileId, opening = null }, checkedSource) {
  const item = opening && pendingSplit?.tileId === tileId ? pendingSplit.item
    : opening && pendingCreator?.tileId === tileId ? pendingCreator.item : tilesById.get(tileId);
  if (!item || projectOpening || isBusy()) return null;
  const source = cutoutSourceFor(item, opening, checkedSource);
  if (!source) return null;
  const { editKey, artworkId, artIndex, customArtUrl } = item;
  const artGroup = committedArtGroups.get(editKey);
  const instance = deckDoc.instance;
  const store = projectCutoutStore;
  const copyIds = Object.freeze([...item.copyIds]);
  const binding = Object.freeze({});
  const reservation = opening?.source?.reservation;
  const target = Object.freeze({ binding, original: source.original, tileId,
    editGroupId: editKey, copyIds, name: item.model?.name ?? item.cardJson.name,
    ...(reservation && { reservation }) });
  cutoutBindings.set(binding, { target, item, opening, source, originalBlob: null,
    isCurrent() {
      if (store !== projectCutoutStore || instance !== deckDoc.instance || projectOpening ||
          item.tileId !== tileId || item.editKey !== editKey || item.artworkId !== artworkId ||
          item.artIndex !== artIndex || item.customArtUrl !== customArtUrl ||
          committedArtGroups.get(editKey) !== artGroup || !sameSourceValue(item.copyIds, copyIds)) return false;
      return opening ? opening.isCurrent() : tilesById.get(tileId) === item;
    },
  });
  return target;
}

function cutoutOwner(target) {
  const owner = cutoutBindings.get(target?.binding);
  return owner && owner.target === target && owner.isCurrent() ? owner : null;
}

const isCutoutTargetCurrent = (target) => cutoutOwner(target) !== null;

async function readCutoutOriginal(target, { signal } = {}) {
  signal?.throwIfAborted();
  const owner = cutoutOwner(target);
  if (!owner) throw new ArtStateError('changed', { reason: 'cutout-source' });
  if (owner.originalBlob) return owner.originalBlob;
  const source = owner.source.isCurrent() ? owner.source : cutoutSourceFor(owner.item, owner.opening);
  if (!sameCutoutOriginal(target.original, source?.original)) {
    throw new ArtStateError('changed', { reason: 'cutout-source' });
  }
  const blob = source.readOriginal();
  if (blob?.size !== target.original.byteLength || blob.type !== target.original.mime) {
    throw new ArtStateError('changed', { reason: 'cutout-source' });
  }
  owner.originalBlob = blob;
  return owner.originalBlob;
}

function getCutoutScope(target) {
  const owner = cutoutOwner(target);
  if (!owner) return null;
  const { item, source } = owner;
  const detached = pendingSplit?.item === item || pendingCreator?.item === item;
  const { copies, tiles } = detached ? { copies: 1, tiles: 1 } : editScopeOf(item);
  const sharesOtherArtwork = tiles > 1 && state.deck.some((member) => member.editKey === item.editKey &&
    (member.artworkId !== item.artworkId || member.artIndex !== item.artIndex));
  return { ...source.occupied, copies, tiles, canApply: !sharesOtherArtwork };
}

function listCutoutTargets() {
  const groups = new Map();
  const sources = currentCutoutSources();
  for (const { editKey, copyIds } of state.deck) {
    if (!groups.has(editKey)) groups.set(editKey, []);
    groups.get(editKey).push(...copyIds);
  }
  return state.deck.map((item) => {
    const { tileId, editKey, copyIds, section, qty, canvas } = item;
    const target = bindCutoutTarget({ tileId }, sources?.get(tileId) ?? null);
    const source = cutoutOwner(target)?.source;
    const affectedCopyIds = groups.get(editKey);
    return { target, tileId, editGroupId: editKey, copyIds: [...copyIds], affectedCopyIds: [...affectedCopyIds],
      available: Boolean(target), reason: target ? undefined : 'Original artwork is unavailable.',
      name: item.model?.name ?? item.cardJson.name, section, qty, canvas,
      affectedCopies: affectedCopyIds.length, occupied: source?.occupied };
  });
}

async function openCardCutout(target, { invoker, anchor, entry, filmstrip } = {}) {
  if (!cutoutStudio || !isCutoutTargetCurrent(target)) return false;
  if (entry === 'cards') filmstrip ??= cutoutBulk?.deckFilmstrip();
  return cutoutStudio.open({ target, invoker, anchor, entry, filmstrip });
}

async function openCutoutFromTile(item, invoker) {
  if (!commitPendingQuantities() || dom.cardEditModal.open || activePdfExport) return;
  const request = beginEditorRequest({ studio: true });
  if (request === null) return;
  const doc = deckDoc;
  const current = () => request === editorRequest && deckDoc === doc && tilesById.get(item.tileId) === item &&
    !document.querySelector('dialog[open]') && !activePdfExport && !projectOpening;
  invoker.disabled = true;
  try {
    let target = bindCutoutTarget({ tileId: item.tileId });
    if (!target && current()) {
      await awaitImagePublication(current);
      if (current()) target = bindCutoutTarget({ tileId: item.tileId });
    }
    if (!current()) return;
    invoker.disabled = false;
    if (target) await openCardCutout(target, { invoker, anchor: item.canvas, entry: 'cards' });
    else setStatus('Original artwork is unavailable for Digital CutOut Studio.', 'warn');
  } catch (error) {
    if (current()) setStatus('Original artwork is unavailable for Digital CutOut Studio.', 'warn');
    console.warn('[CutOut] Artwork could not open:', error);
  } finally {
    invoker.disabled = false;
  }
}

async function openCutoutFromEditor({ item, opening, invoker, anchor, entry }) {
  const target = bindCutoutTarget({ tileId: item.tileId, opening });
  if (!target) return false;
  const split = pendingSplit?.item === item ? pendingSplit : null;
  if (split) {
    const from = { tileId: split.sourceTileId, original: target.original };
    if (!cutoutStore.loadDraft(target)) cutoutStore.forkDraft(from, target);
    split.cutoutTarget = target;
  } else if (pendingCreator?.item === item) {
    const creator = pendingCreator;
    creator.cutoutTargets ??= new Map();
    creator.cutoutTargets.set(target.original.attachmentId, target);
  }
  return openCardCutout(target, { invoker, anchor, entry });
}

const reviewCutout = (target, reason) => ({ state: 'review', reason, tileId: target?.tileId });

async function applyCardCutout({ target, maskId, choices }, { signal } = {}) {
  const owner = cutoutOwner(target);
  const scope = getCutoutScope(target);
  if (!owner || !scope) return reviewCutout(target, 'The card or its artwork changed.');
  if (!scope.canApply) return reviewCutout(target, 'Use Split copy to apply to a single copy.');
  try {
    const roles = cutoutRoles(scope, choices);
    const layers = await cutoutExchange.makeCutoutLayers({ target, maskId, roles }, { signal });
    if (!owner.isCurrent() || signal?.aborted) return reviewCutout(target, 'The card or its artwork changed.');
    if (!owner.opening && (dom.cardEditModal.open || activePdfExport || cutoutProject?.busy())) {
      return reviewCutout(target, 'Close the other editor or export before applying.');
    }
    const current = () => owner.isCurrent() && !signal?.aborted;
    if (!owner.opening) await openOtherEditor(owner.item, current);
    const opening = owner.opening ?? currentCutoutOpening(owner.item);
    const original = opening && cutoutSourceFor(owner.item, opening)?.original;
    if (!current() || !opening || !sameCutoutOriginal(original, target.original)) {
      return reviewCutout(target, 'The artwork editor could not bind the original.');
    }
    const blob = await readCutoutOriginal(target, { signal });
    if (!current() || !opening.isCurrent()) return reviewCutout(target, 'The card or its artwork changed.');
    cutoutStore.retainOriginal(target.original, blob, { target });
    const staged = await opening.stage({ layers, choices, signal, isCurrent: current, original: target.original });
    return staged ? { state: 'staged', tileId: target.tileId }
      : reviewCutout(target, 'The card or its artwork layers changed.');
  } catch (error) {
    if (signal?.aborted) return reviewCutout(target, 'Apply cancelled.');
    if (error instanceof CutoutPngError) return reviewCutout(target, error.message);
    return reviewCutout(target, error?.details?.reason === 'cutout-roles'
      ? 'The artwork layers changed. Choose Add or Replace again.' : 'The selected artwork could not be applied.');
  }
}

function cutoutApplyWaiting() {
  return Boolean(dom.cardEditModal?.open || document.getElementById('cutout-studio')?.open ||
    activePdfExport || pendingEditorOpenings || pendingCreator || pendingSplit ||
    imagePreparation || imagePublicationQueued || pendingRerender || historyProjection || photoChangeIsPending() ||
    state.deck.some((item) => item.drawn || item.qualityRefreshing));
}

function wakeCutoutApply() {
  if (cutoutApplyWaiters && !cutoutApplyWaiting()) cutoutEditSettled.dispatchEvent(new Event('settled'));
}

async function waitForCutoutApply(signal) {
  signal?.throwIfAborted();
  while (cutoutApplyWaiting()) {
    cutoutApplyWaiters++;
    try {
      await new Promise((resolve) => {
        const settled = () => {
          cutoutEditSettled.removeEventListener('settled', settled);
          signal?.removeEventListener('abort', settled);
          resolve();
        };
        cutoutEditSettled.addEventListener('settled', settled, { once: true });
        signal?.addEventListener('abort', settled, { once: true });
      });
      signal?.throwIfAborted();
    } finally {
      cutoutApplyWaiters--;
    }
  }
}

async function stageBulkCutoutLayers({ target, maskId, choices, owner }, signal) {
  const roles = cutoutRoles(owner.source.occupied, choices);
  const { original } = target;
  const blob = await readCutoutOriginal(target, { signal });
  const layers = await cutoutExchange.makeCutoutLayers({ target, maskId, roles }, { signal });
  const pngs = new Map();
  for (const role of roles) {
    const png = layers[role];
    if (!(png instanceof Blob) || png.type !== 'image/png') throw new ArtStateError('invalid');
    const image = await captureBytes(new Uint8Array(await png.arrayBuffer()), { origin: 'upload', signal });
    if (image.mime !== 'image/png' || image.widthPx !== original.width || image.heightPx !== original.height) {
      throw new ArtStateError('invalid', { reason: 'cutout-size' });
    }
    pngs.set(role, image);
  }
  return { blob, pngs };
}

function prepareBulkCutoutGroup({ entries, scope }, captured, pngs) {
  const { target, choices, owner } = entries[0];
  const { editGroupId, original } = target;
  const row = captured.byEdit.get(editGroupId);
  if (!row) throw new ArtStateError('changed');
  const { model } = owner.item;
  const group = cutoutPlacement(row, choices, { width: original.width, height: original.height,
    normalRect: artRect(model), isPendulum: model.isPendulum, backgroundOriginal: owner.source.backgroundOriginal,
    backgroundFrame: backgroundFrameFor(model.frameType), mainBorder: model.border ?? 'normal' });
  for (const role of cutoutRoles(row, choices)) {
    const image = pngs.get(role);
    if (!image) throw new ArtStateError('changed');
    group[role] = { origin: image.origin, attachmentId: image.id };
  }
  if (validateImagesRecord({ byEdit: [{ ...group, editGroupId }] }).length) throw new ArtStateError('invalid');
  const values = { ...group };
  for (const role of ['foreground', 'background']) {
    const ref = group[role];
    if (!ref) continue;
    const png = pngs.get(role);
    const bytes = png?.id === ref.attachmentId ? png.bytes : captured.originals.get(ref.attachmentId);
    if (!bytes) throw new ArtStateError('changed');
    values[role] = Object.freeze({ ...ref, bytes });
  }
  const bases = new Map();
  for (const tile of scope) {
    const base = captured.byTile.get(tile.tileId)?.base;
    const frameBase = captured.frame.get(tile.tileId)?.base;
    if (base === null && frameBase?.kind === 'uploaded' && hasUploadedForeground(group)) continue;
    const bytes = base && captured.originals.get(base.attachmentId);
    if (!bytes || base.artworkId !== tile.artworkId) throw new ArtStateError('changed');
    if (isConvertedImageSource(frameBase) && !matchesConvertedImageRow(tile,
      captured.byTile.get(tile.tileId), captured.converted.get(tile.tileId), captured.originals,
      acceptedConvertedBaseOf(frameBase))) throw new ArtStateError('changed');
    bases.set(tile.tileId, Object.freeze({ ...base, bytes }));
  }
  return Object.freeze({ group: immutablePdfValue(group), values: Object.freeze(values), bases });
}

function checkedBulkCutoutGroups(items, doc, results) {
  const { eligible, review } = planCutoutGroups(items, tilesOf(doc), (target, { maskId }, index) => {
    const owner = cutoutOwner(target);
    if (owner && hasConflictingCutoutDraft(cutoutStore.loadDraft(target), maskId)) {
      results[index] = reviewCutout(target, 'Review the existing Studio edits before applying.');
      return null;
    }
    return owner;
  });
  for (const { index, target } of review) results[index] = reviewCutout(target, 'Review the shared edit scope.');
  return eligible;
}

async function applyCutoutBatch(items, { signal } = {}) {
  const results = items.map(({ target }) => reviewCutout(target, 'The card or its artwork changed.'));
  const store = projectCutoutStore;
  try {
    await waitForCutoutApply(signal);
    if (projectCutoutStore !== store || isBusy() || cutoutProject?.busy() || !imagePublication ||
        !imageFrameIsCurrent(imagePublication.frame)) return results;
    const staged = new Map();
    for (const [id, { entries }] of checkedBulkCutoutGroups(items, deckDoc, results)) {
      try {
        await waitForCutoutApply(signal);
        if (projectCutoutStore !== store) return results;
        if (entries.some(({ owner }) => !owner.isCurrent())) continue;
        staged.set(id, await stageBulkCutoutLayers(entries[0], signal));
      } catch (error) {
        if (signal?.aborted) throw error;
        const reason = error instanceof CutoutPngError ? error.message : 'The selected layers could not be applied.';
        for (const { index, target } of entries) results[index] = reviewCutout(target, reason);
      }
    }
    await waitForCutoutApply(signal);
    const doc = deckDoc;
    const root = imagePublication;
    if (!staged.size || projectCutoutStore !== store || !root || !imageFrameIsCurrent(root.frame) ||
        isBusy() || cutoutProject?.busy()) return results;
    const eligible = checkedBulkCutoutGroups(items, doc, results);
    if (!eligible.size) return results;
    const picture = root.publication.capture();
    const captured = { originals: picture.originals,
      byEdit: new Map(picture.record.byEdit.map((row) => [row.editGroupId, row])),
      byTile: new Map(picture.record.byTile.map((row) => [row.tileId, row])),
      converted: new Map(picture.convertedCatalogRows?.map((row) => [row.tileId, row])),
      frame: new Map(root.frame.tiles.map((row) => [row.tileId, row])) };
    const nextArt = new Map(committedArtGroups);
    const nextPhotos = new Map(state.photosByGroup);
    const replaced = [];
    const editedGroups = new Set();
    for (const [key, planned] of eligible) {
      const layers = staged.get(key);
      const { entries } = planned;
      if (!layers || entries.some(({ owner }) => !owner.isCurrent())) continue;
      let art;
      try {
        art = prepareBulkCutoutGroup(planned, captured, layers.pngs);
      } catch (error) {
        if (!(error instanceof ArtStateError)) throw error;
        for (const { index, target } of entries) results[index] = reviewCutout(target, 'The card or its artwork changed.');
        continue;
      }
      const { blob } = layers;
      for (const { target } of entries) cutoutStore.retainOriginal(target.original, blob, { target });
      nextArt.set(key, art);
      if (nextPhotos.has(key)) replaced.push(nextPhotos.get(key));
      nextPhotos.delete(key);
      editedGroups.add(key);
      for (const { index, target } of entries) results[index] = { state: 'applied', tileId: target.tileId };
    }
    if (!editedGroups.size) return results;
    committedArtGroups = nextArt;
    state.photosByGroup = nextPhotos;
    const affected = state.deck.filter((item) => editedGroups.has(item.editKey));
    for (const item of affected) {
      item.customArtUrl = null;
      syncCardEditButtons(item);
    }
    touchDeck(bumpRevision(doc), { editedGroup: editedGroups });
    void renderDeckItems(affected).catch((error) => console.warn('[CutOut] Batch redraw failed:', error))
      .finally(() => replaced.forEach(releasePhoto));
    return results;
  } catch (error) {
    if (!signal?.aborted) console.warn('[CutOut] Batch Apply was refused:', error);
    return items.map(({ target }) => reviewCutout(target, signal?.aborted ? 'Apply cancelled.' : 'The batch could not be applied.'));
  }
}

let cutoutArchiveEstimate;
function estimateCutoutArchive() {
  const revision = projectLiveRevision();
  if (cutoutArchiveEstimate?.doc === deckDoc && cutoutArchiveEstimate.revision === revision) return cutoutArchiveEstimate.totals;
  const captured = captureProjectRecords(deckDoc, revision);
  const baseAttachmentIds = [...captured.originals.keys()];
  const deck = deckRecordOf(deckDoc, captured);
  const baseManifestBytes = new TextEncoder().encode(JSON.stringify({ deck, records: captured.records,
    convertedCatalogSources: captured.convertedCatalogSources?.rows })).byteLength;
  const totals = { baseManifestBytes, baseAttachmentIds, baseMembers: baseAttachmentIds.length,
    baseBytes: archiveSize([{ name: 'manifest.json', size: baseManifestBytes },
      ...[...captured.originals].map(([id, bytes]) => ({ name: `images/${id.slice(7)}`, size: bytes.byteLength }))]) };
  cutoutArchiveEstimate = { doc: deckDoc, revision, totals };
  return totals;
}

function initCutoutServices() {
  const studio = document.getElementById('cutout-studio');
  const bulk = document.getElementById('cutout-bulk-mount');
  cutoutModels = createCutoutModelManager();
  cutoutQueue = createCutoutQueue({ models: cutoutModels, store: cutoutStore, readOriginal: readCutoutOriginal });
  cutoutModels.bindQueue(cutoutQueue);
  cutoutExchange = createCutoutExchange({ store: cutoutStore, readOriginal: readCutoutOriginal, downloadBlob,
    isCurrent: isCutoutTargetCurrent, local: () => state.hasPythonBackend });
  cutoutStudio = mountCutoutStudio(studio, { store: cutoutStore, models: cutoutModels, queue: cutoutQueue,
    exchange: cutoutExchange, readCutoutOriginal, applyCardCutout, getCutoutScope, isCutoutTargetCurrent });
  studio.addEventListener('close', () => queueMicrotask(wakeCutoutApply));
  cutoutBulk = createCutoutBulk({ host: bulk, queue: cutoutQueue, models: cutoutModels, store: cutoutStore,
    listCutoutTargets, bindCutoutTarget, applyCutoutBatch, openCardCutout, isCutoutTargetCurrent,
    estimateArchive: estimateCutoutArchive });
}

/** Split can retain an installed converted JPEG through the checked placement editor. */
function prepareRestoredConvertedSplit(item) {
  const root = imagePublication;
  const restored = item.restoredSource;
  const installed = currentOfflineSource(restored, item.cardJson, item.artIndex);
  const context = currentHistoryContext();
  if (!root || imageCleanup.size || !installed?.convertedRow || !context || installed.ready !== context.ready ||
      restored.lang !== state.lang || restored.magic !== state.useMagicWording || restored.showNormal !== state.showNormal) return null;

  try {
    if (!imageFrameIsCurrent(root.frame)) return null;
    const tile = tileOf(deckDoc, item.tileId);
    if (tile?.kind !== 'catalog' || item.origin !== tile.kind || tile.canonicalId !== installed.canonicalId ||
        item.canonicalId !== tile.canonicalId || tile.artworkId !== installed.artworkId ||
        item.artworkId !== tile.artworkId || item.editKey !== tile.editGroupId ||
        !sameSourceValue(item.copyIds, tile.copyIds)) return null;
    const placement = convertedEditorPlacement(root, item);
    const receipt = placement?.members.get(tile.tileId)?.receipt;
    if (!receipt || receipt.attachment !== installed.convertedRow || !restoredConvertedPaints.has(receipt)) return null;

    const captured = root.publication.capture();
    const row = captured.record.byTile.find(({ tileId }) => tileId === tile.tileId);
    const mark = captured.convertedCatalogRows?.find(({ tileId }) => tileId === tile.tileId);
    if (!matchesConvertedImageRow(tile, row, mark, captured.originals, receipt)) return null;

    const current = () => imagePublication === root && !imageCleanup.size &&
      currentHistoryContext() === context && placement.isCurrent() &&
      sameSourceValue(item.copyIds, tile.copyIds) &&
      currentOfflineSource(item.restoredSource, item.cardJson, item.artIndex) === installed;
    return current() ? current : null;
  } catch {
    return null;
  }
}

/** Source facts for a split. The draft checks its separate history choice
 * and inherited epoch independently of unrelated repaints. */
function splitSourceBinding(source) {
  const { draw, historyEpoch, ...binding } = compositionBinding(source);
  return binding;
}

function splitSourceIsCurrent(split) {
  const source = tilesById.get(split.sourceTileId);
  return source === split.source &&
    deckDoc.instance === split.instance && deckDoc.revision === split.revision &&
    source.copyIds[source.copyIds.length - 1] === split.copyId &&
    sameBindings(split.sourceBinding, splitSourceBinding(source)) &&
    sameSourceValue(split.cardText, state.cardText) &&
    (!split.offlineSource || currentRestoredArtworkSource(source) === split.offlineSource) &&
    (!split.convertedSourceCurrent || split.convertedSourceCurrent());
}

function validEditCard(item, card, artIndex, photo) {
  if (!card || !Number.isInteger(artIndex) || artIndex < 0 ||
      !(photo === null || (typeof photo === 'string' && photo.startsWith('blob:')))) return false;
  if (!isCustomCard(item.cardJson)) {
    return sameSourceValue(card, item.cardJson) && artIndex === item.artIndex && photo === item.customArtUrl;
  }
  return Object.hasOwn(CUSTOM_CARD_TYPES, card.customCard) &&
    sameSourceValue(card, { ...item.cardJson, customCard: card.customCard }) &&
    artIndex < (card.card_images?.length || 1);
}

async function prepareTypographyImage(assetId, assetMode, field) {
  if (!isKnownSource(assetId)) throw new CompositionError(field, 'unavailable');
  const { image, result } = await resolveSource(assetId, assetMode, 'requested');
  if (!image || result.drawn !== variantFor(assetId, assetMode) || result.failures.length) {
    throw new CompositionError(field, 'unavailable');
  }
}

/** Check the exact projected typography and its selected materials. A
 * dormant Pendulum size does not select a frame. Clearing a live edit
 * record separately requires the replacement frame of each member. */
async function prepareEditedTypography(editGroupId, base, edits, view, assetMode, previous, checkDefaultFrame = false) {
  if (!checkDefaultFrame && !needsEditedTypography(edits, previous)) return null;
  captureCompositionRow(editGroupId, base, edits);
  const model = applyCardEdits({ ...base }, edits, view.lang, { magicWording: view.useMagicWording });
  applyCardText(model, view.cardText, edits);
  acceptedTypography({ editGroupId, edits }, model, view);

  const plan = hasTitleChoices(edits) ? selectedTitlePlan(model) : null;
  const patternId = plan?.patternId;
  const checkPendulumFrame = model.isPendulum && (hasPendulumSize(edits) || hasPendulumSize(previous));
  const frameId = checkDefaultFrame || checkPendulumFrame ? frameSourceId(model) : null;
  const assetIds = selectedTitleSharedSourceEntries(plan).map(({ assetId }) => assetId);
  if (patternId) assetIds.push(patternId);
  if (frameId) assetIds.push(frameId);
  const generations = assetIds.map((id) => [id, sourceGeneration(id)]);
  const assertGenerations = () => {
    if (generations.some(([id, generation]) => sourceGeneration(id) !== generation)) throw new ProjectError('changed');
  };

  let title;
  try {
    title = plan ? await prepareSelectedTitle(plan, assetMode) : null;
    if (patternId) await prepareTypographyImage(patternId, assetMode, 'namePattern');
    if (frameId) await prepareTypographyImage(frameId, assetMode, 'frame');
  } finally {
    assertGenerations();
  }
  assertSelectedTitleCurrent(title);
  return () => {
    assertGenerations();
    assertSelectedTitleCurrent(title);
  };
}

function editSaveRefusalReason(error) {
  if (error instanceof CompositionError) {
    const field = error.field.split('.').at(-1);
    if (field === 'name' || TITLE_FIELDS.includes(field)) return 'title';
    if (field === 'frame' || field === 'pendulumSize') return 'frame';
  }
  if (error instanceof AssetSourceError && error.results?.some(({ role }) =>
    role === 'name-recipes' || role === 'name-font' || role === 'name-pattern')) return 'title';
  return 'refused';
}

/** Ordinary Save, Reset All and split Save write synchronously after
 * checking this proof. Preparation leaves live and draft records alone. */
async function prepareEditSave({ item, transaction, cardJson, artIndex, customArtUrl, edits, isCurrent }) {
  const doc = deckDoc;
  const request = editorRequest;
  const root = tilesById;
  const editStore = state.textOverrides;
  const view = cardView();
  const assetMode = state.assetMode;
  const split = pendingSplit?.item === item ? pendingSplit : null;
  const source = split?.source ?? item;
  if (!source || !edits || typeof edits !== 'object' || Array.isArray(edits) ||
      !validEditCard(item, cardJson, artIndex, customArtUrl)) return { ok: false, reason: 'refused' };

  const acceptedEdits = immutablePdfValue(edits);
  const key = item.editKey;
  const owners = split ? [tileOf(doc, source.tileId)] : tilesOf(doc).filter((tile) => tile.editGroupId === key);
  const members = owners.map((tile) => {
    const member = tile && root.get(tile.tileId);
    return { tile, member, base: member?.baseModel, binding: member && compositionBinding(member) };
  });
  const current = () => doc === deckDoc && request === editorRequest && root === tilesById &&
    editStore === state.textOverrides && key === item.editKey && root.get(source.tileId) === source &&
    !committedArtGroups.has(source.editKey) && !projectRollbackFailure && !quantityTransaction && !quantityViewIncomplete &&
    assetMode === state.assetMode && sameSourceValue(view, cardView()) &&
    (split ? pendingSplit === split && split.transaction === transaction && transaction.isCurrent() === true &&
        item.tileId === split.tileId && item.editKey === split.editGroupId && sameSourceValue(item.copyIds, [split.copyId]) &&
        item.cardJson === source.cardJson && item.artworkId === source.artworkId && item.customArtUrl === split.photoUrl &&
        !root.has(item.tileId) && !Object.hasOwn(doc.editGroups, key)
      : transaction == null && pendingSplit === null) &&
    typeof isCurrent === 'function' && isCurrent() === true && sameSourceValue(acceptedEdits, edits) &&
    members.length > 0 && members.every(({ tile, member, base, binding }) => member && tile.editGroupId === source.editKey &&
      member.editKey === tile.editGroupId && member.artworkId === tile.artworkId && member.baseModel === base &&
      sameSourceValue(member.copyIds, tile.copyIds) && compositionBindingIsCurrent(member, binding));
  const stale = { ok: false, reason: 'stale' };
  if (!current()) return stale;
  const checks = [];
  const preparedCurrent = () => {
    if (!current()) return false;
    try {
      for (const check of checks) check();
      return true;
    } catch {
      return false;
    }
  };
  try {
    const previous = editStore.get(source.editKey);
    const checkDefaultFrame = !split && editStore.has(key) && Object.keys(acceptedEdits).length === 0;
    if (checkDefaultFrame || needsEditedTypography(acceptedEdits, previous)) {
      for (const { member, base: currentBase } of members) {
        const index = member === source ? artIndex : member.artIndex;
        let base = currentBase;
        if (isCustomCard(member.cardJson) && (member.cardJson.customCard !== cardJson.customCard || index !== member.artIndex)) {
          base = await generateCurrentModel({
            cardJson: { ...member.cardJson, customCard: cardJson.customCard },
            artIndex: index, restoredSource: member.restoredSource,
          }, view);
          if (!current()) return stale;
        }
        checks.push(await prepareEditedTypography(key, base, acceptedEdits, view, assetMode, previous, checkDefaultFrame));
        if (!current()) return stale;
      }
    }
  } catch (error) {
    if ((error instanceof ProjectError && error.code === 'changed') || !preparedCurrent()) return stale;
    console.warn('[CardEdit] Edit preparation refused:', error);
    return { ok: false, reason: editSaveRefusalReason(error) };
  }
  return preparedCurrent() ? { ok: true, isCurrent: preparedCurrent } : stale;
}

/** Stage the new generator for a checked upload-only custom tile. Its saved
 * printed facts and upload belong to the tile independently of its type. */
async function prepareRestoredCustomType(item, cardJson, view) {
  const restored = item.restoredSource;
  if (!restored?.uploadOnly) return null;
  const local = checkedLocalBases.get(restored.base);
  const entry = compositionRows.get(item);
  const printed = local?.printedSource ?? { sourceId: null, setNumber: null, sourcePrintedOriginal: null };
  if (restored.offlineCatalog || item.origin !== 'custom' || item.artworkId !== null ||
      restored.cardJson !== item.cardJson || local?.cardJson !== item.cardJson ||
      printed.sourceId !== (item.cardJson.sourceId ?? null) ||
      !validEditCard(item, cardJson, item.artIndex, item.customArtUrl) ||
      entry?.imageSource?.base?.kind !== 'uploaded' || !compositionBindingIsCurrent(item, entry.binding)) {
    throw new ProjectError('binding-unavailable', { slot: 'deck', reason: 'restore-local-generator', tileId: item.tileId });
  }
  // The mapper supplies only local generator defaults. The checked receipt
  // supplies the original passcode and the number for this view's set code.
  const generated = await mapCustomCardToRenderModel({ ...cardJson, sourceId: null },
    view.lang, view.useMagicWording, view.showNormal, item.artIndex, restored.dataUrl);
  const base = immutablePdfValue(checkedCustomCreatorBase(generated, {
    ...printed, tileId: item.tileId, language: view.lang,
  }));
  return {
    base,
    restored: Object.freeze({ ...restored, cardJson, base, lang: view.lang,
      magic: view.useMagicWording, showNormal: view.showNormal }),
    local: Object.freeze({ ...local, cardJson }),
  };
}

/** Prepare accepted text and artwork together. Nothing in the old document,
 * group maps or split reservation changes until the final currentness check.
 */
async function commitArtEdits({
  item, transaction, edits, artSource, artDraft, customType = null, copyCardsPreview, isCurrent,
} = {}) {
  if (artSource?.kind === 'prospective') {
    if (customType !== null) return { ok: false, reason: 'refused' };
    return commitCreatorArt(pendingCreator, { item, transaction, edits, artSource, artDraft, copyCardsPreview, isCurrent });
  }
  const issued = issuedArtSources.get(artSource);
  const split = issued?.split;
  const source = issued?.source;
  const root = issued?.root;
  const convertedPlacement = issued?.convertedPlacement;
  const current = () => {
    try {
      return Boolean(issued && issued.item === item && issued.request === editorRequest &&
        issuedArtSources.get(artSource) === issued &&
        imagePublication === root && root.publication.doc === deckDoc && artSource.doc === deckDoc &&
        artSource.operation === root.operation && !imageCleanup.size && !isBusy() && imageFrameIsCurrent(root.frame) &&
        (!convertedPlacement || convertedPlacement.isCurrent()) &&
        tilesById.get(source.tileId) === source && source.tileId === artSource.tileId &&
        source.editKey === artSource.editGroupId && sameSourceValue(source.copyIds, artSource.copyIds) &&
        transaction === (split?.transaction ?? null) && pendingSplit === split &&
        (!split || (item === split.item && splitSourceIsCurrent(split) && transaction.isCurrent() === true &&
          item.tileId === split.tileId && item.editKey === split.editGroupId && item.section === source.section &&
          sameSourceValue(item.copyIds, [split.copyId]) && item.cardJson === source.cardJson &&
          item.restoredSource === source.restoredSource && item.artIndex === source.artIndex &&
          item.artworkId === source.artworkId && item.customArtUrl === split.photoUrl)) &&
        typeof isCurrent === 'function' && isCurrent() === true &&
        (artDraft === null || (artDraft?.source === artSource && artDraft.isCurrent() === true)));
    } catch {
      return false;
    }
  };
  const stale = () => ({ ok: false, reason: 'stale' });
  const refused = () => ({ ok: false, reason: 'refused' });
  if (!current()) return stale();
  if (artDraft === null && (split || !edits || Object.keys(edits).length)) return refused();

  const key = split ? split.editGroupId : source.editKey;
  const view = cardView();
  const assetMode = state.assetMode;
  let nextDoc;
  let nextEdits;
  let nextArt;
  let nextPhotos;
  let replacedPhoto = null;
  const customCards = new Map();
  const typeBook = historyBook;
  const typeStamp = customType === null ? null : typeBook.sourceStamp(key);
  const priorCustomText = customType === null ? null : registeredHistoryGroups.get(key);
  let nextCustomText = null;
  try {
    if (!edits || typeof edits !== 'object' || Array.isArray(edits)) return refused();
    const acceptedEdits = immutablePdfValue(edits);
    const members = split ? [source] : state.deck.filter((member) => member.editKey === key);
    const typeChanged = customType !== null;
    if (typeChanged && (split || artDraft === null || typeof customType !== 'string' ||
        !Object.hasOwn(CUSTOM_CARD_TYPES, customType) || !typeStamp || typeBook.pending ||
        priorCustomText?.origin !== 'custom' || priorCustomText.canonicalId !== null ||
        state.customTypesByGroup.get(key) !== source.cardJson.customCard || !members.includes(source) ||
        members.some((member) => member.origin !== 'custom' || !isCustomCard(member.cardJson) ||
          member.cardJson.customCard !== source.cardJson.customCard))) return refused();
    const previous = state.textOverrides.get(source.editKey);
    const typographyChecks = [];
    for (const member of members) {
      let base = member.baseModel;
      if (typeChanged) {
        const cardJson = { ...member.cardJson, customCard: customType };
        const replacement = await prepareRestoredCustomType(member, cardJson, view);
        base = replacement?.base ?? await generateCurrentModel({ ...tileInput(member), cardJson }, view);
        customCards.set(member, { cardJson, replacement });
        if (!current()) return stale();
        const text = generatedTextSource({ ...historySourceBinding(member), card: cardJson }, base);
        if (text?.origin !== 'custom' || text.current.status !== 'local' ||
            (nextCustomText && (!sameSourceValue(text.current, nextCustomText.current) ||
              !sameSourceValue(text.literalBase, nextCustomText.literalBase)))) return refused();
        nextCustomText = { ...priorCustomText, current: text.current, literalBase: text.literalBase };
      }
      if (typeChanged || needsEditedTypography(acceptedEdits, previous)) {
        typographyChecks.push(await prepareEditedTypography(key, base, acceptedEdits, view, assetMode, previous, typeChanged));
        if (!current()) return stale();
      } else {
        captureCompositionRow(key, base, acceptedEdits);
      }
    }
    nextEdits = state.textOverrides.withEdit(key, acceptedEdits);
    nextArt = new Map(committedArtGroups);
    nextPhotos = new Map(state.photosByGroup);
    if (artDraft !== null) {
      // The source record is from the actual old publication, including hidden
      // bases and dormant placement modes. The draft never writes that owner.
      const captured = root.publication.capture();
      const oldRow = captured.record.byEdit.find(({ editGroupId }) => editGroupId === source.editKey);
      if (!oldRow || !current()) return stale();
      const group = immutablePdfValue(artDraft.group());
      const values = artDraft.values();
      if (validateImagesRecord({ byEdit: [{ ...group, editGroupId: key }] }).length ||
          !sameGroupImages(group, cloneGroupImages(values))) return refused();
      // The converted receipt belongs to the hidden tile base. The checked
      // role values and their exact attachment bytes are validated separately.
      const retained = { ...group };
      for (const layer of ['foreground', 'background']) {
        const ref = group[layer];
        if (ref === null) continue;
        const bytes = values[layer].bytes;
        if (!(bytes instanceof Uint8Array) || !bytes.byteLength) return refused();
        const copy = new Uint8Array(bytes);
        const id = await attachmentIdOf(copy);
        if (!current()) return stale();
        if (id !== ref.attachmentId) return refused();
        retained[layer] = Object.freeze({ ...ref, bytes: copy });
      }
      const changed = !sameGroupImages(oldRow, group);
      const prior = committedArtGroups.get(source.editKey);
      if (prior && !sameGroupImages(prior.group, oldRow)) return refused();
      // Unchanged legacy groups keep their already-owned photo. A checked
      // change, including returning to exact defaults, retains its complete
      // C07 inputs and the exact per-tile hidden bases accepted at this edit.
      if (changed || prior) {
        const bases = new Map();
        const capturedBases = new Map(captured.record.byTile.map((row) => [row.tileId, row]));
        const convertedRows = new Map(captured.convertedCatalogRows?.map((row) => [row.tileId, row]));
        const tiles = split ? [tileOf(deckDoc, source.tileId)] : tilesOf(deckDoc).filter((tile) => tile.editGroupId === key);
        for (const tile of tiles) {
          const row = capturedBases.get(tile.tileId);
          const base = row?.base;
          if (base === null && hasUploadedForeground(group) &&
              compositionRows.get(tilesById.get(tile.tileId))?.imageSource?.base?.kind === 'uploaded') continue;
          const bytes = base && captured.originals.get(base.attachmentId);
          if (!base || base.artworkId !== tile.artworkId || !(bytes instanceof Uint8Array) || !bytes.byteLength) return refused();
          const marked = convertedPlacement?.members.get(tile.tileId);
          if (marked && !matchesConvertedImageRow(tile, row, convertedRows.get(tile.tileId), captured.originals, marked.receipt)) {
            return refused();
          }
          // capture() returned independently owned originals; retain that
          // exact byte copy without duplicating it for shared attachment IDs.
          bases.set(split ? split.tileId : tile.tileId, Object.freeze({ ...base, bytes }));
        }
        nextArt.set(key, Object.freeze({ group, values: Object.freeze(retained), bases }));
      }
      if (changed || prior) {
        replacedPhoto = split ? item.customArtUrl : nextPhotos.get(key);
        nextPhotos.delete(key);
      } else if (split && item.customArtUrl) {
        nextPhotos.set(key, item.customArtUrl);
      }
    }
    if (split) {
      const result = splitCopy(deckDoc, split.sourceTileId,
        { ...deckIds, tile: () => split.tileId, group: () => split.editGroupId });
      if (result.copyId !== split.copyId || result.tileId !== split.tileId ||
          result.editGroupId !== key || result.sourceGroupId !== source.editKey) return stale();
      nextDoc = result.doc;
      if (tilesOf(nextDoc).some((tile) => tile.tileId !== split.tileId && !tilesById.has(tile.tileId))) return refused();
    } else {
      nextDoc = bumpRevision(deckDoc);
    }
    if (tilesOf(nextDoc).some(({ editGroupId }) => nextArt.has(editGroupId))) {
      const context = currentHistoryContext();
      if (checkedLiveProjectTiles(deckDoc).some((tile) => {
        const owner = liveCheckedSourceOwner(tile, context, state.watermark, state.assetMode);
        return !owner.sourceReady || !owner.targetReady || owner.item.drawn || owner.item.qualityRefreshing;
      })) return refused();
    }
    if (typographyChecks.length && (assetMode !== state.assetMode || !sameSourceValue(view, cardView()))) return stale();
    for (const check of typographyChecks) check();
  } catch (error) {
    console.warn('[Images] Artwork edit preparation refused:', error);
    return current() ? { ok: false, reason: editSaveRefusalReason(error) } : stale();
  }
  if (!current()) return stale();
  const displayPaint = copyArtworkEditorPaint(copyCardsPreview, nextArt.get(key)?.group, item.canvas);
  const releaseReplaced = () => {
    if (replacedPhoto) releaseImageOwner(() => releasePhoto(replacedPhoto));
  };

  // This is the synchronous accepted transition. The staged maps own the
  // new logical inputs before any redraw, DOM update or old-reader cleanup.
  const previousIncomplete = quantityViewIncomplete;
  quantityViewIncomplete = true;
  if (nextCustomText) {
    // Open freezes the restored text base. An accepted custom type change
    // explicitly replaces that local generator without changing the group.
    if (historyBook !== typeBook || typeBook.pending || registeredHistoryGroups.get(key) !== priorCustomText ||
        !typeBook.replaceSource(key, nextCustomText, typeStamp)) {
      quantityViewIncomplete = previousIncomplete;
      return stale();
    }
    registeredHistoryGroups.set(key, nextCustomText);
  }
  state.textOverrides = nextEdits;
  committedArtGroups = nextArt;
  state.photosByGroup = nextPhotos;
  if (customCards.size) {
    state.customTypesByGroup.set(key, customType);
    for (const [member, { cardJson, replacement }] of customCards) {
      if (replacement) {
        checkedLocalBases.set(replacement.base, replacement.local);
        member.restoredSource = replacement.restored;
      }
      member.cardJson = cardJson;
    }
  }
  issuedArtSources.delete(artSource);
  const photo = nextPhotos.get(key) ?? null;
  if (split) {
    pendingSplit = null;
    item.customArtUrl = photo;
  } else {
    for (const member of state.deck) if (member.editKey === key) member.customArtUrl = photo;
  }
  try {
    if (split) {
      applyDoc(nextDoc, new Map([[split.tileId, item]]), {
        keepViewIncomplete: true, artworkHandoff: { type: 'split', source, target: item },
      });
      if (!split.cutoutTarget && artDraft?.cutoutOriginalId !== null) forkCutoutTileDraft(source, item, split.cutoutOriginal);
      inheritSplitHistory(split, source);
      syncBusyControls();
    } else {
      touchDeck(nextDoc, { editedGroup: key });
    }
    if (artDraft && artDraft.cutoutOriginalId !== undefined) {
      const saved = nextArt.get(key);
      const currentOriginal = artDraft.cutoutOriginalId ?? saved?.group.foreground?.attachmentId ?? saved?.bases.get(item.tileId)?.attachmentId;
      if (artDraft.cutoutOriginalId) rememberAppliedCutoutSource(item, artDraft.cutoutOriginalId);
      discardReplacedCutoutSources(key, currentOriginal);
    }
    for (const member of state.deck) {
      if (member.editKey === key) syncCardEditButtons(member);
    }
    if (deckDoc !== nextDoc) {
      releaseReplaced();
      return { ok: true };
    }
    quantityViewIncomplete = false;
    showEditorRedrawPaint(item, displayPaint);
    void rerenderItemsWithId(key).then(() => {
      if (!split) return;
      const focus = () => {
        if (editorRequest === issued.request && tilesById.get(split.tileId) === item && !dom.cardEditModal.open) {
          item.editBtn?.focus();
          announce(t(state.lang, 'splitStatus', { name: item.model?.name ?? '', section: sectionName(item.section) }));
        }
      };
      if (dom.cardEditModal.open) dom.cardEditModal.addEventListener('close', focus, { once: true });
      else focus();
    }).catch((error) => {
      console.warn('[Images] Accepted artwork redraw failed:', error);
      setStatus(t(state.lang, 'errorGeneric', { msg: error.message }), 'error');
    }).finally(releaseReplaced);
  } catch (error) {
    // Logical acceptance already happened. The incomplete owner must stay
    // unavailable to checked output until its presentation recovers.
    if (deckDoc === nextDoc) {
      quantityViewIncomplete = true;
      scheduleImagePublication();
    }
    releaseReplaced();
    console.warn('[Images] Accepted artwork publication incomplete:', error);
    setStatus(t(state.lang, 'errorGeneric', { msg: error.message }), 'error');
  }
  return { ok: true };
}

// A redraw can finish before the replacement C07 publication is ready.
// Wait for scheduled publication only while the caller's inputs remain current.
async function awaitImagePublication(isCurrent, waitFor = (work) => work) {
  while (isCurrent() && (!imagePublication || !imageFrameIsCurrent(imagePublication.frame))) {
    const draws = state.deck.flatMap((item) => item.drawn ? [item.drawn.promise] : []);
    if (draws.length) {
      await waitFor(Promise.all(draws));
      continue;
    }
    scheduleImagePublication();
    await Promise.resolve();
    // A superseded front attempt must finish releasing its readers before
    // updateImagePublication can start the next image preparation.
    const preparation = imagePreparation ?? liveFrontPreparation;
    if (!preparation) return;
    await waitFor(preparation.done);
  }
}

/**
 * ✂ on a tile: opens the editor on its last copy alone, as a draft: a new tile and a new edit
 * group starting from a copy of the tile's edits, its photo copied, nothing in the deck changed.
 * Save commits the split and its edits in one revision (see finishSplit); Cancel, ×, Escape or a
 * click outside drop the draft (see cancelSplit). One at a time.
 */
async function startSplit(source) {
  if (creatorSubmissionPending()) return;
  if (isBusy() || historyProjectionFailed || !historyViewIsCurrent() || pendingSplit || dom.cardEditModal.open || !source.model) return;
  if (!commitPendingQuantities() || !state.deck.includes(source)) return;
  const entry = compositionRows.get(source);
  if (source.drawn || !source.baseModel || !entry || !compositionBindingIsCurrent(source, entry.binding) ||
      !sameSourceValue(entry.printedView.cardText, state.cardText)) {
    setStatus(t(state.lang, 'splitStale'), 'warn');
    return;
  }
  const offlineSource = currentRestoredArtworkSource(source);
  const convertedSourceCurrent = source.restoredSource?.offlineCatalog && !offlineSource
    ? prepareRestoredConvertedSplit(source) : null;
  if (source.restoredSource?.offlineCatalog && !offlineSource && !convertedSourceCurrent) {
    setStatus(t(state.lang, 'offlineCatalogUnavailable'), 'warn');
    return;
  }
  if (beginEditorRequest() === null) return;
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
    restoredSource: source.restoredSource,
    textLocale: source.textLocale,
    unresolvedImportServiceId: source.unresolvedImportServiceId,
    artIndex: source.artIndex,
    artworkId: source.artworkId,
    errataChoice: source.errataChoice,
    model: structuredClone(source.model),
    baseModel: structuredClone(source.baseModel),
    editKey: editGroupId,
    copyIds: [copyId],
  });
  invalidateMarkedLiveFrontCohort();
  pendingSplit = {
    source,
    cutoutOriginal: cutoutOriginalForTile(source),
    sourceTileId: source.tileId,
    sourceBinding: splitSourceBinding(source),
    cardText: entry.printedView.cardText,
    offlineSource,
    convertedSourceCurrent,
    copyId,
    revision: deckDoc.revision,
    instance: deckDoc.instance,
    languageRevision: langRevision,
    historyEpoch: source.errataChoice === null ? historyBook.sourceEpoch : null,
    historyRow: historyBook.rowOf(source.editKey),
    sourceGroupId: source.editKey,
    tileId,
    editGroupId,
    item,
    staged,
  };
  const split = pendingSplit;
  const isCurrent = () => pendingSplit === split && splitSourceIsCurrent(split) && langRevision === split.languageRevision &&
    !historyBook.pending && historyBook.rowOf(split.sourceGroupId) === split.historyRow &&
    (split.historyEpoch === null || split.historyEpoch === historyBook.sourceEpoch);
  syncBusyControls();
  if (!isCurrent()) {
    cancelSplit(split);
    return;
  }
  if (source.customArtUrl) {
    try {
      const photo = await readPhoto(source);
      if (!isCurrent()) {
        cancelSplit(split);
        return;
      }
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
  if (source.restoredSource?.uploadOnly || committedArtGroups.has(split.sourceGroupId)) {
    await awaitImagePublication(isCurrent);
  }
  // An earlier editor may have finished preparing while the photo was being read. Leave its
  // form and focus alone rather than opening this split over it.
  if (dom.cardEditModal.open || !isCurrent()) {
    cancelSplit(split);
    return;
  }
  const transaction = {
    // Reset all in this draft resets only its own fields and keeps the editor open (F6)
    pending: true,
    overrides: staged,
    isCurrent,
    commit: (edits) => finishSplit(split, edits),
    discard: () => cancelSplit(split),
  };
  split.transaction = transaction;
  split.photoUrl = item.customArtUrl;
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
  if (split.convertedSourceCurrent || committedArtGroups.has(split.sourceGroupId)) {
    cancelSplit(split);
    return false;
  }
  pendingSplit = null;
  syncBusyControls();
  const source = tilesById.get(split.sourceTileId);
  const stale =
    historyBook.pending || historyProjection !== null ||
    !splitSourceIsCurrent(split) ||
    langRevision !== split.languageRevision ||
    historyBook.rowOf(split.sourceGroupId) !== split.historyRow ||
    (split.historyEpoch !== null && split.historyEpoch !== historyBook.sourceEpoch);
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
  }, added, null, { type: 'split', source, target: split.item });
  if (!done) {
    state.textOverrides.delete(split.editGroupId);
    releasePhoto(split.item.customArtUrl);
    return false;
  }
  if (!split.cutoutTarget) forkCutoutTileDraft(source, split.item, split.cutoutOriginal);
  inheritSplitHistory(split, source);
  await renderDeckItem(split.item);
  split.item.editBtn?.focus();
  announce(t(state.lang, 'splitStatus', { name: split.item.model?.name ?? '', section: sectionName(split.item.section) }));
  return true;
}

function inheritSplitHistory(split, source) {
  const parent = registeredHistoryGroups.get(source.editKey);
  if (parent && historyBook.rowOf(source.editKey)) {
    try {
      historyBook.splitGroup(source.editKey, split.editGroupId);
      registeredHistoryGroups.set(split.editGroupId, { ...parent });
    } catch (error) {
      historyBook.dropGroup(split.editGroupId);
      console.warn('[History] Split source must be prepared again:', error);
    }
  }
}

/** The editor closed on a split draft without Save: the draft goes, the deck stays as it was. */
function cancelSplit(split) {
  if (pendingSplit !== split) return;
  pendingSplit = null;
  if (split.cutoutTarget) {
    const target = split.cutoutTarget;
    if (splitSourceIsCurrent(split) && cutoutStore.loadDraft(target)) {
      cutoutStore.forkDraft(target, { tileId: split.sourceTileId, original: target.original }, { move: true });
    } else {
      cutoutStore.discardDraft(target);
    }
  }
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
  if (changed) discardReplacedCutoutSources(key);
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
  touchDeck(undefined, { editedGroup: key });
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
 * Asks before applying a Replace import that would omit some requested entries.
 * @returns {Promise<boolean>} true for Replace the list; Cancel, ×, Escape and a click outside the
 *   dialog give false
 */
function confirmPartialReplace(loaded, skipped, notices) {
  dom.replaceConfirmCounts.textContent = t(state.lang, 'replaceConfirmCounts', { loaded, skipped });
  dom.replaceConfirmDetails.textContent = notices.join(' ');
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

async function handleLoadDeck(event) {
  // One import at a time, and none during a language refresh (Load is disabled then too)
  if (isBusy() || dom.loadDeckBtn.disabled) return;
  // A quantity still being typed is committed first, or the import does not start
  if (!commitPendingQuantities()) return;
  const choices = importChoices();
  await runImport((owner) => loadDeck(owner, choices, event.isTrusted));
}

/**
 * Runs an import from start to end. Nothing else can start an import, Clear the deck or export it
 * until the import has ended, whichever way it ends.
 */
async function runImport(work) {
  invalidateMarkedLiveFrontCohort();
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
    resumeMarkedLiveQualification();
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
        if (deckSummaryNotes) {
          writeDeckSummary(owner, [...deckSummaryNotes, language]);
        } else {
          const type = statusType === 'error' ? 'error' : language.type;
          writeStatus(owner, `${dom.statusMessage.textContent} ${language.text}`.trim(), type);
        }
      }
      addNotices(queued);
    } else if (queued.length > 0 || language || (importResult && importResult.type !== 'success')) {
      // Newer work has taken the line. Retain the import's warning, error or cancellation
      // and any language result even when no global PDF notice was queued.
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
async function loadDeck(owner, { replaceList, includeSide, destination, artPref }, deliberate) {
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

  const { resolved: found, notFound, failed } = await resolveDeckCards(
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
  const enrichedCards = await fetchAllArtworks(found, lang);
  const allCards = found.map(({ cardJson }, i) => {
    const enriched = enrichedCards[i];
    // An artwork lookup may be shared by two names for the same service ID.
    // Retain this entry's own accepted text and identity; take only its art list.
    return enriched && String(enriched.id) === String(cardJson.id) &&
      Array.isArray(enriched.card_images) && enriched.card_images !== cardJson.card_images
      ? { ...cardJson, card_images: enriched.card_images } : cardJson;
  });

  // C02 distinguishes primary codes from artwork aliases even if the service
  // identifies a returned record by the alias itself.
  await loadReference().catch(() => {});
  const ready = getReferenceState();
  const reference = ready.state === 'ready' ? ready.view : null;
  // A "[N]" beyond the card's artworks is not loaded: it names an artwork the card does not have
  const outOfRange = [];
  const missingPinnedArt = [];
  const artIgnored = [];
  const resolved = [];
  found.forEach(({ entry, textLocale }, i) => {
    const card = allCards[i];
    const raw = entry.raw ?? entry.query;
    const claim = entry.isId ? reference?.resolve(raw) : null;
    const own = entry.isId && (claim?.match === 'primary'
      ? reference.resolve(String(card.id)).canonicalId === claim.canonicalId
      : (!claim || claim.match === 'unknown') && String(card.id) === entry.query);
    const pinned = entry.isId && !(own && entry.explicitArt) ? artIndexOfId(card, entry.query) : -1;
    if (entry.isId && entry.explicitArt && !own) artIgnored.push(raw);
    if (claim?.match === 'alias' && pinned < 0) {
      missingPinnedArt.push(raw);
      return;
    }
    if (entry.explicitArt && (!entry.isId || own) && entry.artIndex >= (card.card_images?.length ?? 0)) {
      outOfRange.push(`${raw} [${entry.artIndex + 1}]`);
      return;
    }
    resolved.push({ entry, textLocale, card, pinned });
  });
  const notLoaded = unique(failed.map(({ query }) => query));
  const unknown = unique(notFound.filter((query) => !notLoaded.includes(query)));
  // Translate at the point of use, since the language can change while the import waits.
  const importWarnings = () => [
    unknown.length > 0 ? t(state.lang, 'errorNotFound', { cards: unknown.join(', ') }) : '',
    notLoaded.length > 0 ? t(state.lang, 'errorNotLoaded', { cards: notLoaded.join(', ') }) : '',
    outOfRange.length > 0 ? t(state.lang, 'errorArtOutOfRange', { cards: unique(outOfRange).join(', ') }) : '',
    missingPinnedArt.length > 0 ? t(state.lang, 'errorPinnedArtUnavailable', { cards: unique(missingPinnedArt).join(', ') }) : '',
    artIgnored.length > 0 ? t(state.lang, 'warnArtNumberIgnored', { cards: unique(artIgnored).join(', ') }) : '',
  ].filter(Boolean);
  // A Replace with nothing left to load leaves the list as it is (an Add goes on to say what it found)
  if (resolved.length === 0 && replaceList) {
    writeStatus(owner, importWarnings().join(' '), 'error');
    return;
  }
  const skipped = entries.length - resolved.length;
  if (replaceList && skipped > 0 && !(await confirmPartialReplace(resolved.length, skipped, importWarnings()))) {
    writeStatus(owner, t(state.lang, 'importCancelled'), 'info');
    return;
  }

  const newItems = resolved.map(({ entry, textLocale, card, pinned }) => {
    return newItem({
      cardJson: card,
      textLocale: acceptedTextLocale(textLocale, card, lang),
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
  let untranslatedItems = newItems.filter((item) => item.textLocale?.status === 'untranslated');
  // Cards found by their English name that are in English because the card service did not
  // answer for the language (CL-Q07)
  let inEnglishItems = newItems.filter((item) => item.textLocale?.status === 'lookup-error');
  // The language changed while the cards were loading: they take the one chosen last (the
  // cards already in the list are looked up again by that language change itself). If the card
  // service fails for some, those keep the language they have and the import ends in an error;
  // cards with no text in that language keep the text they have and are named.
  let translationError = null;
  while (lang !== state.lang) {
    lang = state.lang;
    const outcome = await lookUpTranslations(newItems, lang, progressOf(owner));
    swapInTranslations(newItems, outcome);
    translationError = outcome.error;
    untranslatedItems = outcome.untranslated;
    inEnglishItems = inEnglishItems.filter((item) => !outcome.found.has(item));
  }

  // One tile per entry, in the list's order, each in its section with its chosen artwork. Edits
  // of the same verified card and first artwork already in the deck (or kept from before) apply to it.
  if (resolved.length > 0 && reference !== referenceView()) {
    writeStatus(owner, t(state.lang, 'errorDeckChanged'), 'warn');
    return;
  }
  const specs = resolved.map(({ entry }, i) => {
    const item = newItems[i];
    const card = item.cardJson;
    item.artworkId = artworkIdAt(card, item.artIndex);
    const rawPasscode = entry.isId ? (entry.raw ?? entry.query) : null;
    const kind = kindOf(card);
    const { unresolvedImportServiceId, ...identity } = catalogIdentity(card, kind, rawPasscode, item.artworkId, reference);
    item.unresolvedImportServiceId = unresolvedImportServiceId;
    return {
      section: sectionFor(card, entry.section, destination),
      kind,
      ...identity,
      artworkId: item.artworkId,
      rawPasscode,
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
  if (deliberate && importLine === owner && ready.state === 'ready' && newItems.length > 0) {
    await renderSelectedCatalogArtwork(newItems, replaceList ? state.deck : newItems, ready);
  } else if (replaceList) {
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
  const misses = importWarnings();
  if (language?.type === 'error') {
    writeStatus(owner, [language.text, ...misses].join(' '), 'error');
    return;
  }
  const notes = misses.map((text) => ({ text, type: 'warn' }));
  if (language) notes.push(language);
  writeDeckSummary(owner, notes);
}

// Each value once, in the order first given (a card listed under two sections is named once)
const unique = (values) => [...new Set(values)];

// The API's per-occurrence source fact must belong to the exact returned card
// and requested language. Query-level omission summaries are not source facts.
function acceptedTextLocale(fact, card, lang) {
  return fact && fact.cardId === String(card.id) && fact.requestedLocale === lang ? fact : null;
}

/**
 * Looks up the online data of items' cards (not Blank Tokens or custom cards) in lang.
 * @returns {Promise<{ found: Map<object, object>, error: Error|null, untranslated: object[] }>}
 *   found: the entry-bound result for each item (the API can answer one card for the cards of
 *   several items); error: why the card service failed for some of them, or null; untranslated:
 *   the items whose card the service answered has no text in lang
 */
async function lookUpTranslations(items, lang, onProgress) {
  const online = items.filter((item) => !isMadeHere(item.cardJson) && !item.restoredSource?.offlineCatalog);
  const idEntries = online.map((item) => ({
    query: String(item.cardJson.id),
    isId: true,
    qty: item.qty,
    artIndex: item.artIndex,
  }));
  const { resolved, failed } = await resolveDeckCards(idEntries, lang, onProgress);
  const itemOf = new Map(idEntries.map((entry, i) => [entry, online[i]]));
  const reference = referenceView();
  const found = new Map();
  const failedIds = new Set(failed.map((f) => f.query));
  let identityError = null;
  for (const result of resolved) {
    const item = itemOf.get(result.entry);
    const serviceId = String(item.cardJson.id);
    const returnedId = String(result.cardJson.id);
    if (returnedId !== serviceId) {
      const owner = reference?.resolve(serviceId).canonicalId;
      if (!owner || reference.resolve(returnedId).canonicalId !== owner) {
        failedIds.add(serviceId);
        identityError ??= new Error('Card service returned a different card');
        continue;
      }
    }
    found.set(item, result);
  }
  return {
    found,
    lang,
    failedIds,
    attempted: new Set(online),
    error: failed[0]?.error ?? identityError,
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
function swapInTranslations(items, { found, lang, failedIds, attempted }) {
  for (const item of items) {
    if (!attempted.has(item)) continue;
    const result = found.get(item);
    if (result) {
      const updated = result.cardJson;
      item.cardJson = { ...updated, id: item.cardJson.id, card_images: item.cardJson.card_images };
      item.textLocale = acceptedTextLocale(result.textLocale, updated, lang);
    } else if (!isMadeHere(item.cardJson) && item.textLocale) {
      // Retain the actual earlier pair, including its service identity and
      // locale. A same-locale no-match cannot be represented as untranslated.
      const previous = item.textLocale;
      const status = failedIds.has(String(item.cardJson.id)) ? 'lookup-error'
        : previous.locale !== lang ? 'untranslated' : null;
      item.textLocale = Object.freeze({ ...previous, requestedLocale: lang, status });
    }
  }
}

// Retain the original art authority when only the restored facing changes.
function prepareRestoredCatalogFacing(item, installed, base, lang, textLocale,
    localeProvenance = installed.localeProvenance) {
  const restored = Object.freeze({ ...item.restoredSource, base, lang });
  const origin = installed.archiveSource ?? installed;
  const current = () => currentOfflineSource(restored, installed.cardJson, installed.artIndex) === source;
  const requireCurrent = () => {
    if (!current()) throw new ProjectError('changed');
  };
  const source = Object.freeze({ ...installed, base, textLocale, localeProvenance, archiveSource: origin,
    ...(origin.convertedRow ? {
      copyConverted() { requireCurrent(); return origin.copyConverted(); },
      matchesConverted(bytes) { return current() && origin.matchesConverted(bytes); },
    } : origin.originalRow ? {
      copyBytes() { requireCurrent(); return origin.copyBytes(); },
    } : {}),
  });
  return () => {
    checkedCatalogSources.set(restored, source);
    item.restoredSource = restored;
    item.textLocale = textLocale;
  };
}

/** Stage the locale's facing without replacing an archived original or
 * accepting a translation outside the installed source's checked text. */
function prepareRestoredLocale(lang) {
  const view = { ...cardView(), lang };
  const ready = currentHistoryContext()?.ready;
  const updates = [];
  for (const item of state.deck) {
    const restored = item.restoredSource;
    if (!restored) continue;
    if (!restored.offlineCatalog) {
      const local = checkedLocalBases.get(restored.base);
      if (!local?.printedSource) continue;
      if (local.cardJson !== item.cardJson) throw new ProjectError('changed');
      const base = Object.freeze({ ...restored.base,
        attributeLabel: attributeLabelFor(restored.base.attribute, lang, view.useMagicWording && lang === 'en'),
        typeLine: customCreatorTypeLine(item.cardJson, lang, view.useMagicWording, view.showNormal),
        setCode: local.printedSource.setNumber === null ? '' : formatSetCode(local.printedSource.setNumber, lang),
      });
      updates.push(() => {
        checkedLocalBases.set(base, local);
        item.restoredSource = Object.freeze({ ...restored, base, lang });
      });
      continue;
    }

    const installed = currentOfflineSource(restored, item.cardJson, item.artIndex);
    const tile = tileOf(deckDoc, item.tileId);
    // Unresolved archived custody binds the original locale and raw row.
    if (!ready || installed?.ready !== ready || installed.stageOriginal ||
        !tile || tile.kind !== item.origin || installed.canonicalId !== tile.canonicalId ||
        installed.artworkId !== tile.artworkId ||
        tilesById.get(tile.tileId) !== item || !sameSourceValue(tile.copyIds, item.copyIds) ||
        item.textLocale !== installed.textLocale) throw new ProjectError('changed');
    const textLocale = Object.freeze({ ...installed.textLocale, requestedLocale: lang,
      status: installed.textLocale.locale === lang ? 'ok' : 'untranslated' });
    const base = offlineCatalogModels.refaceCheckedCatalogBase(installed.base, item.cardJson,
      tile, installed.printedSource.setNumber, view);
    updates.push(prepareRestoredCatalogFacing(item, installed, base, lang, textLocale));
  }
  return updates;
}

async function handleLanguageChange(newLang) {
  if (!SUPPORTED_LANGS.includes(newLang)) return;
  let restoredLocale = [];
  if (newLang !== state.lang) {
    try {
      restoredLocale = prepareRestoredLocale(newLang);
    } catch {
      dom.langSelect.value = state.lang;
      setStatus(t(state.lang, 'offlineCatalogUnavailable'), 'warn');
      return;
    }
  }
  // A draft still preparing uses the source card's previous language. A new language may load
  // while the photo or custom bases are awaiting; retire that draft before the refresh starts.
  if (newLang !== state.lang && pendingSplit && !dom.cardEditModal.open) cancelSplit(pendingSplit);
  if (newLang !== state.lang) {
    for (const item of state.deck) historyReselect.add(item.editKey);
  }
  invalidateMarkedLiveFrontCohort();
  for (const commit of restoredLocale) commit();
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
  const originatingImport = quiet ? importLine : null;
  const lang = state.lang;
  if (state.deck.length === 0) {
    // Nothing to look up; an older refresh still running is out of date
    refreshingRevision = 0;
    historyLanguageLoading = 0;
    const ticket = historyBook.beginLocale(lang);
    if (!historyBook.commitLocale(ticket, lang, new Map())) throw new Error('Historical text locale changed');
    historyLocaleRevision = revision;
    historyIntent++;
    wakeHistoryProjection();
    syncBusyControls();
    return;
  }

  refreshingRevision = revision;
  historyLanguageLoading = revision;
  historyIntent++;
  wakeHistoryProjection();
  const owner = quiet ? 0 : takeStatus();
  syncBusyControls();
  const isCurrent = () => revision === langRevision;
  const requestedItems = [...state.deck];
  let outcome;
  try {
    // Blank Tokens and custom cards have no online data; they re-render in the new language below
    outcome = await lookUpTranslations(
      requestedItems,
      lang,
      quiet ? undefined : progressOf(owner, isCurrent)
    );
    if (!isCurrent()) return;
    // Cards the service failed for, and cards with no text in this language, keep their text
    swapInTranslations(state.deck, outcome);
    outcome.untranslated.push(...requestedItems.filter((item) =>
      item.restoredSource?.offlineCatalog && item.textLocale?.status === 'untranslated' &&
      item.textLocale.requestedLocale === lang));
    historyLanguageLoading = 0;
    wakeHistoryProjection();
    await rerenderAllCards();
  } catch (err) {
    console.error(err);
    outcome = { error: err, untranslated: [] };
    if (isCurrent() && historyLanguageLoading === revision) {
      // An entire failed lookup keeps each known last accepted pair and marks
      // the actual lookup failure in the newly requested language.
      const attempted = new Set(requestedItems.filter((item) => !isMadeHere(item.cardJson) && !item.restoredSource?.offlineCatalog));
      const failedIds = new Set([...attempted].map((item) => String(item.cardJson.id)));
      swapInTranslations(state.deck, { found: new Map(), lang, failedIds, attempted });
      historyLanguageLoading = 0;
      wakeHistoryProjection();
      await requestHistoryProjection().catch((error) => console.error(error));
    }
  } finally {
    if (isCurrent()) {
      refreshingRevision = 0;
      historyLanguageLoading = 0;
      wakeHistoryProjection();
      resumeMarkedLiveQualification();
      if (outcome) reportRefresh(outcome, quiet ? null : owner, originatingImport);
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
function reportRefresh(outcome, owner, originatingImport) {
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
    if (statusOwner === originatingImport || statusOwner === noticeLine) addNotices([language]);
    else writeStatus(takeStatus(), language.text, language.type);
    return;
  }
  if (language?.type === 'error') {
    writeStatus(owner, language.text, 'error');
    return;
  }
  writeDeckSummary(owner, language ? [language] : []);
}

/**
 * Reads a dropped or picked .ydk (or text) file into the deck input and loads it, as one import.
 */
async function handleYdkFile(file, deliberate) {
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
    await loadDeck(owner, choices, deliberate);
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

// The job panel stays where it is in the sidebar. Inert its sibling surfaces up to
// the page root, and leave the PDF's separate fit dialog available.
function lockPdfInteractions() {
  const { section } = dom.pdfJob;
  const fit = dom.textFitModal;
  const inerted = [];
  // Inert handles pointer targeting and tab order. Capture also stops the page's
  // drop defaults and actions dispatched directly to controls in those surfaces.
  const events = ['click', 'auxclick', 'beforeinput', 'input', 'change', 'submit',
    'dragstart', 'dragover', 'drop', 'paste', 'keydown', 'keyup'];
  function blockOrdinaryAction(event) {
    const surface = fit.open ? fit : section;
    const inside = event.target instanceof Node && surface.contains(event.target);
    if (event.type === 'keydown') {
      pdfJobs.wake();
      // Leave Tab, activation of the job's buttons, and Escape in its dialog to the browser.
      if (!inside && event.key !== 'Tab') event.preventDefault();
    } else {
      const transfer = ['dragstart', 'dragover', 'drop', 'paste'].includes(event.type);
      if (inside && !transfer) return;
      event.preventDefault();
    }
    event.stopImmediatePropagation();
  }
  const unlock = () => {
    for (const type of events) window.removeEventListener(type, blockOrdinaryAction, true);
    for (const sibling of inerted) sibling.inert = false;
  };
  try {
    for (let node = section; node !== document.body; node = node.parentElement) {
      for (const sibling of node.parentElement.children) {
        if (sibling === node || sibling === fit || sibling.inert) continue;
        inerted.push(sibling);
        sibling.inert = true;
      }
    }
    for (const type of events) window.addEventListener(type, blockOrdinaryAction, true);
  } catch (error) {
    unlock();
    throw error;
  }
  return unlock;
}

function restorePdfFocus(focusBefore) {
  // Restore only focus taken by this export. Export can be unavailable after a readiness refusal.
  const current = document.activeElement;
  if (current && current !== document.body && !dom.pdfJob.section.contains(current) &&
      !dom.textFitModal.contains(current)) return;
  const target = [focusBefore, dom.exportPdfBtn, dom.deckTextarea].find((control) =>
    control?.isConnected && control !== document.body && !control.disabled &&
    !control.closest('[inert], [hidden]'));
  target?.focus();
}

async function waitForPreparation(signal, work) {
  signal.throwIfAborted();
  let abort;
  const cancelled = new Promise((_, reject) => {
    abort = () => reject(signal.reason);
    signal.addEventListener('abort', abort, { once: true });
  });
  try {
    const result = await Promise.race([Promise.resolve().then(() => {
      signal.throwIfAborted();
      return work();
    }), cancelled]);
    signal.throwIfAborted();
    return result;
  } finally {
    signal.removeEventListener('abort', abort);
  }
}

function bindEvents() {
  dom.langSelect.addEventListener('change', (e) => handleLanguageChange(e.target.value));
  dom.loadDeckBtn.addEventListener('click', handleLoadDeck);
  dom.addMonsterTokenBtn.addEventListener('click', () => addBlankToken('monster'));
  dom.addNonMonsterTokenBtn.addEventListener('click', () => addBlankToken('nonmonster'));
  dom.addCustomCardBtn.addEventListener('click', openCardCreator);
  dom.refetchTokenStatsBtn.addEventListener('click', handleRefetchTokenStats);
  dom.errataModePicker.addEventListener('change', async (e) => {
    const control = e.target;
    if (control.name !== ERRATA_MODE_SETTING || !control.checked || !TEXT_MODES.includes(control.value)) return;
    const mode = control.value;
    if (mode === historyModeIntent) return;
    historyModeIntent = mode;
    historyModeRevision++;
    for (const item of state.deck) {
      if (item.errataChoice === null) historyReselect.add(item.editKey);
    }
    historyBook.setGlobalMode(mode);
    // An inherited split still preparing its detached base belongs to the
    // previous source generation. An already open transaction is also fenced
    // by its captured epoch, without dismissing an unrelated editor.
    if (pendingSplit?.historyEpoch != null && !dom.cardEditModal.open) cancelSplit(pendingSplit);
    // A global intent must leave every explicit group choice and edit alone.
    // The ordinary render takes the new global mode only for inherited groups.
    if (state.deck.length === 0 && historyProjection === null) {
      syncHistoryNotice();
      return;
    }
    await requestHistoryProjection().catch((error) => console.error('[History] Card text update failed:', error));
  });

  dom.magicWordingToggle.addEventListener('change', async (e) => {
    if (e.target.checked !== state.useMagicWording && state.deck.some((item) => item.restoredSource?.offlineCatalog)) {
      e.target.checked = state.useMagicWording;
      setStatus(t(state.lang, 'offlineCatalogUnavailable'), 'warn');
      return;
    }
    if (e.target.checked !== state.useMagicWording) preserveArtworkRedrawPaints();
    state.useMagicWording = e.target.checked;
    if (state.deck.length > 0) {
      await rerenderAllCards();
    }
  });

  dom.showNormalToggle.addEventListener('change', async (e) => {
    if (e.target.checked !== state.showNormal && state.deck.some((item) => item.restoredSource?.offlineCatalog)) {
      e.target.checked = state.showNormal;
      setStatus(t(state.lang, 'offlineCatalogUnavailable'), 'warn');
      return;
    }
    if (e.target.checked !== state.showNormal) preserveArtworkRedrawPaints();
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
    get overrides() { return state.textOverrides; },
    getDeckInstance: () => deckDoc.instance,
    getLang: () => state.lang,
    getWatermark: () => state.watermark,
    getCardText: () => state.cardText,
    getMagicWording: () => state.useMagicWording,
    getShowNormal: () => state.showNormal,
    getAssetMode: () => state.assetMode,
    getArtSource: editorArtSource,
    renewArtSource: renewEditorArtSource,
    openCutout: openCutoutFromEditor,
    historyNote(item, edits) {
      const split = pendingSplit?.item === item ? pendingSplit : null;
      if (split && !split.transaction.isCurrent()) return '';
      return historyNote(split ? split.source : item, edits);
    },
    canRestoreLegacyArt(item, artIndex) {
      if (item.restoredSource?.uploadOnly) return false;
      if (!item.cardJson.card_images) return true;
      return tilesById.get(item.tileId) === item && item.artIndex === artIndex &&
        groupCanRestorePhotoBase(item.editKey);
    },
    async restoredCustomTypeBase(item, cardJson) {
      return (await prepareRestoredCustomType(item, cardJson, cardView()))?.base;
    },
    restoredCustomArtwork(item) {
      const restored = item.restoredSource;
      return isCustomCard(item.cardJson) && restored && !restored.offlineCatalog &&
        checkedLocalBases.has(restored.base) ? restored.dataUrl : null;
    },
    requiresArtSource(item) {
      if (!item) return false;
      const split = pendingSplit?.item === item ? pendingSplit : null;
      return Boolean(split?.convertedSourceCurrent || item.restoredSource?.uploadOnly ||
        committedArtGroups.has(split?.sourceGroupId ?? item.editKey));
    },
    commitArtEdits,
    prepareEditSave,
    onLosslessError: viewSourceProblem,
    refreshQualitySubscribers,
    keepFitApprovals,
    onChange: handleEditsChanged,
    onClosed: resumeMarkedLiveQualification,
    // How many copies, on how many tiles, the edits of a tile change (shown by the editor)
    getEditScope: editScopeOf,
  });
  // Photos let go of while the dialog was open, which can show one (see releasePhoto)
  dom.cardEditModal.addEventListener('close', releaseUnusedPhotos);
  dom.cardEditModal.addEventListener('close', syncPdfExportControl);
  initDuplicateDialog();

  // Replace confirmation when some requested entries would be skipped (confirmPartialReplace)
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
  dom.textFitAcceptBtn.addEventListener('click', () => {
    if (!dom.textFitAcceptBtn.disabled) closeTextFit('accept');
  });
  dom.textFitModal.addEventListener('click', (e) => {
    if (e.target === dom.textFitModal) closeTextFit('');
  });
  document.getElementById('text-fit-form').addEventListener('submit', (e) => {
    e.preventDefault();
    if (!dom.textFitShrinkBtn.disabled) closeTextFit('shrink');
  });
  dom.textFitModal.addEventListener('close', () => {
    const resolve = onTextFitClosed;
    onTextFitClosed = null;
    dom.textFitList.replaceChildren();
    resolve?.(dom.textFitModal.returnValue);
  });
  // The sheets show the committed copies in order, as runs of one tile (see deckRuns)
  initPrintPreview(previewState, {
    tileShowsMode, tileBlocked,
    historyNote(run) {
      const owner = tilesById.get(run.tileId);
      return owner && (run === owner || Object.getPrototypeOf(run) === owner) ? historyNote(owner) : '';
    },
  });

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

  dom.retryAllArtwork?.addEventListener('click', retryAllArtwork);

  dom.clearDeckBtn.addEventListener('click', () => {
    // Not while an import or a language refresh runs: it would put cards back afterwards
    if (isBusy()) return;
    // Clear empties the deck, its edits, the quantities being typed and the deck input
    if (state.deck.some(hasQuantityDraft)) quantityDraftEpoch++;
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
    handleLoadDeck(e);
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
    // A queued close from the previous dialog opening must leave the new review active.
    if (dom.exchangeModal.open) return;
    // Cancel, Escape, × or a click outside: the review and its consent end; the focus goes back
    const review = exchangeReview;
    exchangeReview = null;
    if (review?.quantityFocus) review.quantityFocus.focus();
    else if (review?.trigger?.isConnected && !review.trigger.disabled) review.trigger.focus();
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
        const textReady = !historyBook.pending && historyProjection === null && !historyProjectionFailed && historyViewIsCurrent();
        if ((e.target.value !== 'print' || textReady) && commitPendingQuantities()) {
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
    handleYdkFile(e.target.files?.[0], e.isTrusted);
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
    handleYdkFile(e.dataTransfer?.files?.[0], e.isTrusted);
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
    if (state.back.mode === e.target.value) return;
    invalidateMarkedLiveFrontCohort();
    state.back.mode = e.target.value;
    dom.backUploadGroup.hidden = state.back.mode !== 'custom';
  });
  // The image picked last is the back, however long an earlier one takes to decode
  let backPick = 0;
  dom.backFileInput.addEventListener('change', (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const pick = ++backPick;
    invalidateMarkedLiveFrontCohort();
    backPicking = true;
    projectTick++;
    scheduleImagePublication();
    const settle = () => {
      if (pick !== backPick) return;
      backPicking = false;
      projectTick++;
      scheduleImagePublication();
    };
    const fail = (error) => {
      if (pick !== backPick) return;
      if (error) console.error(error);
      settle();
      setStatus(t(state.lang, 'backImageError'), 'error');
    };
    let url;
    try {
      url = URL.createObjectURL(file);
      const img = new Image();
      img.onload = async () => {
        URL.revokeObjectURL(url);
        if (pick !== backPick) return;
        let original;
        try {
          const bytes = new Uint8Array(await file.arrayBuffer());
          original = { bytes, id: await attachmentIdOf(bytes) };
        } catch (error) {
          fail(error);
          return;
        }
        if (pick !== backPick) return;
        // Publish the accepted picture and the exact original together. A
        // newer or failed pick cannot overwrite any part of the old back.
        state.back = { ...state.back, customImage: img, customFile: file, original };
        settle();
        try {
          refreshPrintPreview();
        } catch (error) {
          console.error(error);
        }
      };
      img.onerror = () => {
        URL.revokeObjectURL(url);
        fail();
      };
      img.src = url;
    } catch (error) {
      if (url) URL.revokeObjectURL(url);
      fail(error);
    }
  });

  // PDF settings
  dom.pdfFormat.addEventListener('change', (e) => {
    state.pdf.format = e.target.value;
  });
  dom.pdfImageFormat.addEventListener('change', (e) => {
    state.pdf.imageFormat = normalizePdfImageFormat(e.target.value);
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
    if (state.pdf.bleed === e.target.checked) return;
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

  // One PDF job at a time, for both engines: only it downloads and saves the click's settings.
  pdfPanel = createPdfJobPanel(dom.pdfJob, {
    t,
    lang: () => state.lang,
    act: (action, revision, jobId) => pdfJobs.act(action, revision, jobId),
    cancelPreparation: () => activePdfExport?.abort(new ProjectError('cancelled')),
  });
  pdfJobs = createPdfJobController({
    download(blob, filename, retainBlob) {
      const release = retainBlob?.();
      let url;
      const a = document.createElement('a');
      const dispose = () => {
        if (url) URL.revokeObjectURL(url);
        release?.();
      };
      try {
        url = URL.createObjectURL(blob);
        a.href = url;
        a.download = filename;
        dom.pdfJob.section.appendChild(a);
        a.click();
        setTimeout(dispose, retainBlob ? 60000 : 5000);
      } catch (error) {
        dispose();
        throw error;
      } finally {
        a.remove();
      }
    },
    saveSettings,
    onUpdate(view) {
      pdfPaused = !!view && !view.outcome && view.paused && !view.running;
      try {
        pdfPanel.render(view);
        syncBusyLabels();
      } catch (error) {
        // A display failure must not stop the controller settling the job.
        console.error('[PDF] Unable to update the export panel:', error);
      }
    },
    log: (event) => console.info('[PDF job]', event),
  });
  // The 30-second threshold is checked again when the page shows again and on input
  document.addEventListener('visibilitychange', () => pdfJobs.wake());
  document.addEventListener('pointerdown', () => pdfJobs.wake(), true);
  document.addEventListener('keydown', () => pdfJobs.wake(), true);
  const project = initProject();
  cutoutProject = project;
  initCutoutServices();
  dom.exportPdfBtn.addEventListener('click', async () => {
    if (activePdfExport) return;
    if (project.busy()) {
      setStatus(t(state.lang, 'projectBusyOther'), 'warn');
      return;
    }
    if (isBusy() || historyProjectionFailed || !historyViewIsCurrent() ||
        pendingEditorOpenings || pendingCreator || pendingSplit || document.querySelector('dialog[open]')) return;
    // A quantity still being typed is committed first, or no PDF is made
    if (!commitPendingQuantities()) return;
    if (state.deck.length === 0) {
      setStatus(t(state.lang, 'exportPdfEmpty'), 'warn');
      return;
    }
    const doc = deckDoc;
    const frontBlock = pdfFrontBlock(tilesOf(doc));
    if (frontBlock && !frontBlock.waitForBack) {
      syncPdfExportControl();
      return;
    }
    // The accepted job keeps its deck and settings through every attempt.
    let snapshot;
    try {
      snapshot = takeExportSnapshot();
    } catch (error) {
      const missingName = pdfMissingPictureName(error);
      if (missingName !== null) {
        reportExportFailure(null, 'pdfJobMissingPicture', { name: missingName });
        return;
      }
      if (error instanceof ProjectError && error.details.reason === 'pdf-front-qualification') {
        syncPdfExportControl();
        return;
      }
      if (error instanceof ProjectError) {
        setStatus(t(state.lang, 'projectReason', { reason: error.code, ...error.details }), 'warn');
        return;
      }
      console.error(error);
      setStatus(t(state.lang, 'errorGeneric', { msg: error.message }), 'error');
      return;
    }
    const publicationIsCurrent = pendingPdfImagePublication(snapshot);
    const projectIsCurrent = () => doc.instance === deckDoc.instance;
    const assertProjectCurrent = () => {
      if (!projectIsCurrent()) throw new ProjectError('changed');
    };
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
    const options = Object.freeze({
      ...pdf,
      backMode: back.mode,
      customBackImage: back.customImage,
      customBack: back.mode === 'custom' ? back.customFile : null,
      watermark: view.watermark,
      assetMode: snapshot.assetMode,
    });
    const owner = takeStatus();
    const preparation = new AbortController();
    const { signal } = preparation;
    const prepare = (work) => waitForPreparation(signal, work);
    let unlock;
    let tokenStats = null;
    let checkedClick = null;
    let editAfterPdf = null;
    let preparationResult = '';
    const focusBefore = document.activeElement;
    const fail = (key, args) => {
      preparationResult = t(state.lang, key, args);
      reportExportFailure(owner, key, args);
    };
    activePdfExport = preparation;
    try {
      unlock = lockPdfInteractions();
      pdfPanel.render(null, { preparing: true });
      syncBusyControls();
      dom.pdfJob.heading.focus();
      if (publicationIsCurrent) {
        writeStatus(owner, t(state.lang, 'pdfJobPreparing'), 'info');
        const ready = await waitForPdfImagePublication(publicationIsCurrent, signal);
        if (!publicationIsCurrent()) throw new ProjectError('changed');
        if (!ready) {
          fail('pdfJobImagesPending');
          return;
        }
        snapshot = takeExportSnapshot(snapshot.deck);
      }
      // Resolve the bounded Token wait before deriving the frozen models.
      tokenStats = tokenStatsForExport(owner);
      if (!tokenStatsDone) dom.pdfJob.status.textContent = t(state.lang, 'exportWaitingTokenStats');
      await prepare(() => tokenStats.done);
      dom.pdfJob.status.textContent = t(state.lang, 'pdfJobPreparing');
      const bases = await prepare(() => pdfModelBases(snapshot));
      let originals = null;
      const { format, scale, gap, safetyMargin, registrationMarks, cropMarks, bleed, cutBorder,
        backMode, assetMode, imageFormat, watermark } = options;
      const nativeOptions = viaServer ? Object.freeze({
        format, scale, gap, safetyMargin, registrationMarks, cropMarks, bleed, cutBorder, backMode,
        backAttachmentId: backMode === 'custom' ? snapshot.backOriginal.id : null,
        assetMode, pdfImageFormat: imageFormat, watermark,
      }) : null;
      const jobId = `j${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;
      const filename = `ygo-edison-proxies-${new Date().toISOString().slice(0, 10)}.pdf`;
      let stagedShrink = new Map();
      let firstAttempt = 0;
      let policy = 'requested';

      while (true) {
        assertProjectCurrent();
        const fitted = viaServer
          ? { cards: await prepare(() => buildPdfModels(snapshot, bases, stagedShrink)), deferredChoices: stagedShrink }
          : await settleBrowserPdfFit(snapshot, bases, signal);
        assertProjectCurrent();
        if (!fitted.cards) {
          editAfterPdf = fitted.editAfterPdf;
          preparationResult = t(state.lang, 'fitExportCancelled');
          writeStatus(owner, preparationResult, 'info');
          break;
        }
        const { cards, deferredChoices } = fitted;
        const byTile = new Map(cards.map((card) => [card.tile.docTile.tileId, card]));
        // Ordered runs use the same sealed model for every copy of a tile.
        const items = snapshot.tiles.map((tile) => ({
          tile, model: byTile.get(tile.owner.docTile.tileId).model, qty: tile.qty,
          copyIds: tile.copyIds,
        }));
        const positions = new Map();
        const runs = items.map(({ model, tile, copyIds }) => {
          const position = (positions.get(tile.section) ?? 0) + 1;
          positions.set(tile.section, position);
          return { copyIds, name: model.name, sectionName: t(view.lang, SECTION_KEYS[tile.section]), position };
        });
        const sealedItems = Object.freeze(items.map(({ model, qty, copyIds }) =>
          Object.freeze({ model, qty, copyIds })));
        checkedClick = createPdfClickOwner({ jobId, deck: snapshot.deck, items: sealedItems,
          tileInputs: cards.map((card) => pdfClickFrontInput(card, snapshot, viaServer)),
          watermark: view.watermark, assetMode: snapshot.assetMode, backMode: back.mode,
          artCapture: snapshot.artCapture, artFailure: snapshot.artFailure, backOriginal: snapshot.backOriginal,
          isCurrent: projectIsCurrent,
          enableQualityAssessment: ENABLE_CHECKED_QUALITY_RECOVERY && !viaServer,
          pdfPicturesOnly: true, nativeProjectionOnly: viaServer });
        const projection = checkedClick.projection();
        if (viaServer && originals === null) originals = freezeNativePdfOriginals(snapshot, projection);
        const requirements = checkedJobRequirements(projection);
        const job = Object.freeze({
          jobId,
          engine: viaServer ? 'python' : 'browser',
          singleNative: viaServer,
          checkedOutputVersion: 2,
          assetMode: snapshot.assetMode,
          snapshotId: snapshot.deck.snapshotId,
          settings: snapshot.settings,
          saveOrder: order,
          filename,
          requirements,
        });
        const browser = viaServer ? null : createBrowserPdfAdapter({
          checkedOutputVersion: 2,
          items: sealedItems,
          options,
          requirements,
          onProgress(page, total) {
            const progress = t(state.lang, 'exportingPdf', { page, total });
            dom.pdfJob.status.textContent = progress;
            writeStatus(owner, progress, 'info');
          },
        });

        let pendingSettlement;
        const acceptedClick = checkedClick;
        async function runAttempt(attempt) {
          const checkedInput = acceptedClick.beginAttempt(attempt);
          const assertCurrent = () => {
            if (checkedClick !== acceptedClick) throw new ProjectError('changed');
            checkedInput.assertCurrent();
          };
          let staged;
          let handedOff = false;
          const checkedResult = (qualityChecks) => Object.freeze({ version: 2, jobId,
            attempt: attempt.attempt, policy: attempt.policy, snapshotId: job.snapshotId,
            requirements, assertCurrent, release, ...(qualityChecks ? { qualityChecks } : {}) });
          const release = () => {
            try { checkedInput.release(); }
            finally {
              staged?.release?.();
              staged = null;
            }
          };
          try {
            if (browser) {
              const result = await browser.run({ ...attempt, checkedInput });
              handedOff = !!result?.checked;
              return result;
            }

            assertCurrent();
            const nativeJob = Object.freeze({
              jobId, attempt: attempt.attempt, snapshotId: job.snapshotId,
              policy: attempt.policy, approved: attempt.approved,
            });
            staged = await pdfServer.requestSingleExportPdf({
              job: nativeJob, options: nativeOptions, projection: checkedInput.projection(), originals,
              signal: attempt.signal, onProgress: attempt.onProgress,
            });
            assertCurrent();
            const { blob, retainBlob } = staged;
            if (!(blob instanceof Blob) || blob.type !== 'application/pdf' || !blob.size) {
              throw new TypeError('Native PDF bytes are unavailable');
            }
            const checked = checkedResult();
            handedOff = true;
            return { kind: 'pdf', blob, retainBlob, checked };
          } catch (error) {
            if (viaServer && !attempt.signal.aborted) {
              assertCurrent();
              if (error.kind === 'fit' && Array.isArray(error.detail?.cards)) {
                return { kind: 'fit', rows: nativePdfFitRows(error.detail.cards, projection, byTile) };
              }
              if (error.kind === 'missing-picture') {
                return { kind: 'fault', fault: nativeMissingPicture(error.detail, projection) };
              }
              if (error.kind === 'material' && Array.isArray(error.detail?.quality) &&
                  Array.isArray(error.detail?.issues) && error.detail.actionable !== false) {
                const checked = checkedResult(immutablePdfValue(error.detail.quality));
                handedOff = true;
                return { kind: error.detail.code === 'asset-plan-changed' ? 'plan-changed' : 'issues', checked };
              }
            }
            if (!isCheckedFitRefusal(error)) throw error;
            const refusal = Object.assign(new Error(error.message, { cause: error }), { kind: 'request' });
            if (typeof error.retryCleanup === 'function') refusal.retryCleanup = () => error.retryCleanup();
            throw refusal;
          } finally {
            if (!handedOff) releaseImageOwner(release);
          }
        }

        pdfPanel.setJob({ requirements, runs, singleNative: viaServer });
        writeStatus(owner, t(state.lang, 'pdfJobPreparing'), 'info');
        signal.throwIfAborted();
        const outcome = await pdfJobs.start(job, {
          run(attempt) {
            const result = runAttempt(attempt).catch((error) => {
              if (projectIsCurrent() || typeof error?.retryCleanup === 'function') throw error;
              throw new TypeError('PDF project changed', { cause: error });
            });
            // Native Cancel still waits for retirement, without retaining a PDF result.
            if (viaServer) pendingSettlement = result.then(() => undefined, () => undefined);
            return result;
          },
        }, { attempt: firstAttempt, policy });
        if (pendingSettlement) {
          await pendingSettlement;
          pendingSettlement = null;
        }
        if (outcome.status !== 'cancelled' && outcome.status !== 'downloaded') assertProjectCurrent();

        if (outcome.status === 'fit') {
          const answer = await askTextFit(outcome.rows, stagedShrink.size > 0, true);
          assertProjectCurrent();
          const choices = answer === 'shrink' ? pdfShrinkChoices(outcome.rows) : null;
          if (choices?.size && !stagedShrink.size) {
            // This stream ended with fit data and no PDF. Stage the choice on
            // a fresh attempt while keeping the original deck, bytes and settings.
            checkedClick = null;
            releaseImageOwner(() => acceptedClick.release());
            stagedShrink = choices;
            firstAttempt = outcome.attempt + 1;
            policy = outcome.policy === 'mixed' ? 'requested' : outcome.policy;
            pdfPanel.render(null, { preparing: true });
            continue;
          }
          editAfterPdf = pdfFitEditTarget(snapshot, outcome.rows, answer);
          writeStatus(owner, t(state.lang, 'fitExportCancelled'), 'info');
        } else if (outcome.status === 'downloaded') {
          if (deferredChoices?.size) {
            try { keepPdfFitChoices(snapshot, deferredChoices); }
            catch (error) { console.error('[PDF] Unable to keep the accepted text fit choices:', error); }
          }
          const key = outcome.saveFailed ? 'pdfJobSaveFailed' : 'exportPdfDone';
          writeStatus(owner, t(state.lang, key), outcome.saveFailed ? 'warn' : 'success');
        } else if (outcome.status === 'cancelled') writeStatus(owner, t(state.lang, 'pdfJobCancelled'), 'info');
        else if (outcome.error === 'request') {
          const key = outcome.reason === 'invalid-custom-back' ? 'backImageError' :
            outcome.reason === 'title-unavailable' ? 'pdfJobTitleFailed' : 'pdfJobContentFailed';
          reportExportFailure(owner, key, outcome.reason === 'title-unavailable' ? { name: outcome.name } : undefined);
        }
        else reportExportFailure(owner, outcome.error === 'outdated' ? 'serverOutdated' : 'pdfJobTransportFailed');
        break;
      }
    } catch (err) {
      if (signal.aborted && err === signal.reason) {
        preparationResult = t(state.lang, 'pdfJobCancelled');
        writeStatus(owner, preparationResult, 'info');
        return;
      }
      console.error(err);
      // Nothing is changed or saved: Export PDF, enabled again, checks again
      const missingName = pdfMissingPictureName(err, snapshot);
      if (missingName !== null) {
        fail('pdfJobMissingPicture', { name: missingName });
        return;
      }
      if (err instanceof ProjectError && err.code === 'changed') {
        fail('projectChanged');
        return;
      }
      if (isPdfImagePublicationFailure(err)) {
        fail(imagePublicationQueued || imagePreparation ? 'pdfJobImagesPending' : 'pdfJobContentFailed');
        return;
      }
      const [key, args] =
        err instanceof ServerOutdatedError
          ? ['serverOutdated']
          : err instanceof TextFitCheckError
          ? ['fitCheckFailed']
          : err?.kind === 'request' || err?.name === 'QuotaExceededError' ||
            (err instanceof ProjectError && err.details?.reason === 'fit-approval-required')
          ? ['pdfJobContentFailed']
          : ['errorGeneric', { msg: err.message }];
      // No PDF was made: said even if newer work has the status line now (CL-Q09)
      fail(key, args);
    } finally {
      activePdfExport = null;
      pdfPaused = false;
      unlock?.();
      try {
        // The Token wait and checked originals belong to this PDF.
        tokenStats?.end();
        if (checkedClick) releaseImageOwner(() => checkedClick.release());
        syncBusyControls();
        if (imageCleanup.size) scheduleImagePublication();
        if (ENABLE_CHECKED_QUALITY_RECOVERY && !viaServer) {
          // A checked PDF Retry may have advanced an installed-source generation.
          // Requalify the current view independently of the finished click.
          scheduleImagePublication();
          refreshPrintPreview();
        }
      } finally {
        try {
          pdfPanel.finishPreparation(preparationResult);
        } finally {
          restorePdfFocus(focusBefore);
          if (editAfterPdf) openOtherEditor(editAfterPdf);
        }
      }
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
  // Resolve the fixed P02 installer before live preparation or project controller startup.
  if (typeof projectHostInputs.createLiveCheckedAttemptPreparer === 'function' &&
      typeof projectHostInputs.assertLiveCheckedSelectedBinding === 'function' &&
      typeof checkedRenderer.prepareCheckedLiveSelectedFront === 'function') {
    const prepare = projectHostInputs.createLiveCheckedAttemptPreparer(liveCheckedAppIssuer);
    if (typeof prepare === 'function') prepareMarkedLiveAttempt = prepare;
  }
  bindEvents();
  initAdaptiveFavicon();
  initTheme();
  const preference = initSettings((ok) =>
    showToast(t(state.lang, ok ? 'settingsSaved' : 'settingsSaveError'), ok ? 'success' : 'error')
  );
  if (!preference || !TEXT_MODES.includes(preference.mode) ||
      readSettings()[ERRATA_MODE_SETTING] !== preference.mode ||
      deckDoc.copies.length !== 0 || historyBook.pending || historyProjection !== null) {
    throw new Error('Historical mode settings did not settle');
  }
  // A browser-restored radio may already match the saved preference, in which
  // case settings deliberately emits no change. Establish the empty book's
  // canonical startup intent from the settled native control either way.
  historyModeIntent = preference.mode;
  historyBook.setGlobalMode(preference.mode);
  if (historyBook.pending || historyBook.globalMode !== preference.mode) {
    throw new Error('Historical mode settings did not settle');
  }
  syncHistoryNotice();
  if (preference.warning) {
    showToast(t(state.lang, 'errataModePreferenceWarning', { mode: modeLabel(state.lang, preference.mode) }), 'warn');
  }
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
      scheduleImagePublication();
    },
  });
  selectionView = createSelectionView({
    mount: document.getElementById('selection-mount'),
    controller: selection,
    translate: (key, params) => t(state.lang, key, params),
    onAssetFault: ({ marker, src }) => console.warn('[Selection] Indicator picture failed:', marker, src),
  });
  syncSelection();
  onReferenceChange(() => {
    invalidateMarkedLiveFrontCohort();
    revokeStaleConvertedArtworkActions();
    for (const item of state.deck) {
      const state = selectedArtworkState(item);
      currentSelectedArtworkGallery(item, state);
      if (state?.owner && !selectedSourceMatches(item, state.owner.source)) clearSelectedArtworkOwner(state);
    }
    bindHistoryReference();
    syncExchangeButtons();
    if (state.deck.some((item) => {
      const entry = compositionRows.get(item);
      return entry?.liveCatalogSource || entry?.unresolvedCatalogSource || isConvertedImageSource(entry?.imageSource?.base);
    })) scheduleImagePublication();
  });
  bindHistoryReference();
  loadHistoryExpectation();
  const coreAssets = preloadCoreAssets();
  await Promise.all([
    coreAssets,
    initCatalog(),
    whenTokenStatsSettled(),
    backend,
  ]);
  updateTotalBadge();
}

document.addEventListener('DOMContentLoaded', init);

