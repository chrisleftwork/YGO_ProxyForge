/**
 * Format and Banlist view (P03, X03 v1): what the person sees and operates, never what is decided.
 *
 * The header gets two native selects (Format, Banlist) with their wrapping summaries, a loading / unavailable notice with a
 * local Retry, and one polite status line. Each tile gets one marker slot right after its quantity plus (the slot P02 mounts
 * as item.markerSlot) and one wrapping details line under its controls, outside the canvas. Nothing here is drawn on a card,
 * written to the model, a snapshot, an exchange or a PDF, and nothing here enforces anything.
 *
 * The controller (js/selection.js) owns the pair, the C02 queries and the X03 marker table. This view reads its frozen state
 * and passes the person's two choices back; it never recomputes a marker, never calls the deck and never redraws the grid.
 *
 *   controller.getState() -> {
 *     generation, pair: { formatId, banlistId },
 *     data: { state: 'loading' | 'ready' | 'unavailable', reason, detail, descriptor },
 *     formats, lists            C02 records, empty unless data is ready
 *     tiles: Map tileId -> { tileId, canonicalId, check: 'none' | 'pending' | 'ready' | 'unavailable',
 *                            forPair, snapshot, pool, restriction, marker: 'none' | 'hand' | 0 | 1 | 2 } }
 *   controller.subscribe(fn) -> unsubscribe       controller.setFormat(id | null)
 *   controller.setBanlist(id | null)              controller.retry()
 *
 * A tile result is shown only when it was computed for the pair and snapshot on screen: a result for an older binding shows
 * nothing and says it is being checked. Every string goes through translate(key, params); names, IDs and dates come from the
 * data and are written as text, never as markup.
 */

import { SUPPORTED_LANGS, t as uiText } from './i18n.js';

const MARKERS = Object.freeze({
  hand: Object.freeze({ file: 'out-of-pool.png', key: 'selectionMarkerOut', tooltipKey: 'selectionMarkerTooltipOut' }),
  0: Object.freeze({ file: 'limited-0.svg', key: 'selectionMarkerForbidden', tooltipKey: 'selectionMarkerTooltipForbidden' }),
  1: Object.freeze({ file: 'limited-1.svg', key: 'selectionMarkerLimited', tooltipKey: 'selectionMarkerTooltipLimited' }),
  2: Object.freeze({ file: 'limited-2.svg', key: 'selectionMarkerSemiLimited', tooltipKey: 'selectionMarkerTooltipSemiLimited' }),
});

const ICON_BASE = new URL('../assets/indicators/', import.meta.url);

/** The asset record of a marker value ('hand', 0, 1 or 2), or null for anything else (including 'none'). */
function markerSpec(marker) {
  if (marker === 'hand') return MARKERS.hand;
  return Number.isInteger(marker) && marker >= 0 && marker <= 2 ? MARKERS[marker] : null;
}

/** The marker as the view will draw it: 'hand', 0, 1, 2, or 'none'. Any other value is not a marker. */
function normalizeMarker(marker) {
  return markerSpec(marker) ? marker : 'none';
}

/** Where a marker's image is served from (the same folder as the module's assets), or null for none. */
export function markerAssetUrl(marker) {
  const spec = markerSpec(marker);
  return spec ? new URL(spec.file, ICON_BASE).href : null;
}

// Reasons the view words itself. Any other reason code (the data may define more) is shown as its own stable code.
// Reasons whose state the sentence already says (a member, a release within or after the cutoff, a listed row) are not repeated.
const REASON_KEYS = Object.freeze({
  'format.unknown-id': 'selectionReasonFormatUnknownId',
  'identity.unknown': 'selectionReasonIdentityUnknown',
  'format.unsupported': 'selectionReasonFormatUnsupported',
  'format.unreviewed': 'selectionReasonFormatUnreviewed',
  'list.unsupported': 'selectionReasonListUnsupported',
  'list.unknown-id': 'selectionReasonListUnknownId',
  'release.missing': 'selectionReasonReleaseMissing',
  'list.gap': 'selectionReasonListGap',
  'list.default': 'selectionReasonListDefault',
  'list.free-row': 'selectionReasonListFreeRow',
  'pool.released-after-cutoff': 'selectionReasonPoolReleasedAfter',
  'pool.whitelist-after-cutoff': 'selectionReasonPoolWhitelistAfter',
  'pool.tournament-ineligible': 'selectionReasonPoolTournamentExcluded',
  'pool.disputed': 'selectionReasonPoolDisputed',
  'pool.token-disputed': 'selectionReasonPoolTokenDisputed',
  'restriction.disputed-row': 'selectionReasonRestrictionDisputed',
  'restriction.anachronistic-row': 'selectionReasonRestrictionAnachronistic',
});
const SELF_EXPLAINING = new Set(['format.member', 'format.excluded', 'release.within-cutoff', 'release.after-cutoff', 'list.row', 'unchecked']);

// Match the reference failure explanations used by deck exchange. The underlying reason codes are
// internal; a person should get a localized explanation and an actionable retry instead.
const UNAVAILABLE_REASON_KEYS = Object.freeze({
  'fetch-failed': 'exchangeRefRead',
  'incompatible-version': 'exchangeRefVersion',
});

const REGION_ORDER = Object.freeze(['TCG', 'OCG']);
const LATEST = '9999-12-31';

// ---------------------------------------------------------------------------------------------
// Pure text: option labels, summaries and per-card details

const contexts = new WeakMap();

function makeContext(state) {
  return {
    formatById: new Map((state.formats ?? []).map((f) => [f.id, f])),
    listById: new Map((state.lists ?? []).map((l) => [l.id, l])),
    asOf: state.data?.descriptor?.asOf ?? null,
  };
}

/** Lookups for one controller state, made once per set of records. */
function contextOf(state) {
  let ctx = contexts.get(state);
  if (!ctx) {
    ctx = makeContext(state);
    contexts.set(state, ctx);
  }
  return ctx;
}

function linkedPart(list, ctx, translate) {
  if (list.linkedFormatId === null) return translate('selectionOptionStandalone');
  const format = ctx.formatById.get(list.linkedFormatId);
  if (!format) return list.linkedFormatId;
  return format.current
    ? translate('selectionOptionLinkedCurrent', { format: format.name, date: ctx.asOf })
    : translate('selectionOptionLinked', { format: format.name, date: format.poolCutoff });
}

/**
 * The text of one option: region, name, the dates that matter (cutoff or current through asOf for a Format; effective date
 * and the linked Format with its cutoff or rolling date, or "standalone", for a list) and the evidence status when it is not
 * plainly supported. ISO days are written as the data has them.
 */
export function optionLabel(kind, record, ctx, translate) {
  const parts = [record.region, record.name];
  if (kind === 'format') {
    parts.push(
      record.current
        ? translate('selectionOptionCurrent', { date: ctx.asOf })
        : translate('selectionOptionCutoff', { date: record.poolCutoff })
    );
  } else {
    parts.push(translate('selectionOptionEffective', { date: record.effectiveDate }), linkedPart(record, ctx, translate));
  }
  if (record.status === 'provisional') parts.push(translate('selectionStatusProvisional'));
  if (record.status === 'unsupported') parts.push(translate('selectionStatusUnsupported'));
  if (kind === 'list') {
    if (record.coverage === 'partial') parts.push(translate('selectionCoveragePartial'));
    else if (record.coverage === 'unsupported' && record.status !== 'unsupported') parts.push(translate('selectionCoverageNone'));
  }
  return parts.join(' · ');
}

/** The sentences that explain a selected option's evidence status (empty for a supported, complete one). */
export function optionExplanation(kind, record, translate) {
  const out = [];
  if (record.status === 'provisional') out.push(translate('selectionExplainProvisional'));
  if (record.status === 'unsupported') out.push(translate('selectionExplainUnsupported'));
  if (kind === 'list') {
    if (record.coverage === 'partial') out.push(translate('selectionExplainPartial'));
    else if (record.coverage === 'unsupported' && record.status !== 'unsupported') out.push(translate('selectionExplainNoLimits'));
  }
  return out.join(' ');
}

/**
 * Options of one select in the order shown: by region (TCG, OCG, then any other), then oldest cutoff or effective date first
 * (a current Format last), then ID. Labels that would read the same get their stable ID appended.
 */
function orderedOptions(kind, records, ctx, translate) {
  const dateOf = (r) => (kind === 'format' ? (r.current ? LATEST : r.poolCutoff) : r.effectiveDate);
  const regions = [...new Set(records.map((r) => r.region))].sort((a, b) => {
    const ia = REGION_ORDER.indexOf(a);
    const ib = REGION_ORDER.indexOf(b);
    return (ia < 0 ? 99 : ia) - (ib < 0 ? 99 : ib) || (a < b ? -1 : a > b ? 1 : 0);
  });
  const labelled = records.map((record) => ({ record, label: optionLabel(kind, record, ctx, translate) }));
  const seen = new Map();
  for (const { label } of labelled) seen.set(label, (seen.get(label) ?? 0) + 1);
  for (const item of labelled) if (seen.get(item.label) > 1) item.label = `${item.label} [${item.record.id}]`;
  return regions.map((region) => ({
    region,
    items: labelled
      .filter(({ record }) => record.region === region)
      .sort((a, b) => {
        const da = dateOf(a.record);
        const db = dateOf(b.record);
        if (da !== db) return da < db ? -1 : 1;
        if (a.record.name !== b.record.name) return a.record.name < b.record.name ? -1 : 1;
        return a.record.id < b.record.id ? -1 : a.record.id > b.record.id ? 1 : 0;
      }),
  }));
}

function reasonLine(code, translate) {
  if (typeof code !== 'string' || code === '' || SELF_EXPLAINING.has(code)) return '';
  const key = Object.hasOwn(REASON_KEYS, code) ? REASON_KEYS[code] : null;
  return translate('selectionReasonLine', { reason: key ? translate(key) : translate('selectionReasonOther', { code }) });
}

function poolSentence(pool, state, translate, context = null) {
  const ctx = context ?? contextOf(state);
  const lines = [];
  if (pool.via === 'format') {
    const format = ctx.formatById.get(state.pair.formatId);
    const params = { format: format ? format.name : state.pair.formatId, region: pool.region ?? format?.region ?? '' };
    if (pool.state === 'in') lines.push(translate('selectionPoolInFormat', params));
    else if (pool.state === 'out') lines.push(translate('selectionPoolOutFormat', params), reasonLine(pool.reason, translate));
    else lines.push(translate('selectionPoolUnknownFormat', params), reasonLine(pool.reason, translate));
  } else if (pool.state === 'unknown') {
    lines.push(translate('selectionPoolUnknownList'), reasonLine(pool.reason, translate));
  } else {
    const basisKey = { linked: 'selectionBasisLinked', rolling: 'selectionBasisRolling', unlinked: 'selectionBasisUnlinked' }[pool.via];
    lines.push(
      translate(pool.state === 'in' ? 'selectionPoolInRelease' : 'selectionPoolOutRelease', {
        region: pool.region ?? '',
        release: pool.releaseDate ?? '',
        cutoff: pool.cutoff ?? '',
        basis: basisKey ? translate(basisKey) : '',
      })
    );
  }
  return lines.filter(Boolean).join(' ');
}

function restrictionSentence(restriction, translate) {
  if (restriction.state === 'limited') return translate('selectionRestrictionLimited', { limit: restriction.limit });
  if (restriction.state === 'unrestricted') {
    return [translate('selectionRestrictionFree'), reasonLine(restriction.reason, translate)].filter(Boolean).join(' ');
  }
  if (restriction.state === 'unknown') {
    return [translate('selectionRestrictionUnknown'), reasonLine(restriction.reason, translate)].filter(Boolean).join(' ');
  }
  return '';
}

/** Whether a tile result was computed for the pair and snapshot the controller reports now. */
function isCurrent(tile, state) {
  const pair = tile.forPair;
  return (
    !!pair &&
    pair.formatId === state.pair.formatId &&
    pair.banlistId === state.pair.banlistId &&
    (tile.snapshot ?? null) === (state.data?.descriptor?.sha256 ?? null)
  );
}

/**
 * What one tile shows: the marker to draw ('hand', 0, 1, 2 or 'none') and the wrapping details text (empty when neither a
 * Format nor a Banlist is chosen). The marker is the controller's own, so the one rule that decides it lives in one place;
 * the view only refuses to draw one for a result that is not for the binding on screen, for a card with no catalog identity,
 * or for a failed or pending check. Suppressed limits are explained here in words, never with a second mark.
 */
function describeTileInContext(tile, state, translate, faultedMarkers, context) {
  const none = { marker: 'none', text: '' };
  if (!tile || tile.check === 'none') return none;
  if (state.pair.formatId === null && state.pair.banlistId === null) return none;
  if (tile.check === 'unavailable') return { marker: 'none', text: translate('selectionDetailUnavailable') };
  if (tile.check !== 'ready' || !isCurrent(tile, state)) return { marker: 'none', text: translate('selectionDetailPending') };
  if (tile.canonicalId === null || tile.canonicalId === undefined) return { marker: 'none', text: translate('selectionDetailUnbound') };

  const marker = normalizeMarker(tile.marker);
  const { pool, restriction } = tile;
  const parts = [];
  if (pool && pool.state !== 'unchecked') parts.push(poolSentence(pool, state, translate, context));
  if (restriction && restriction.state !== 'unchecked') parts.push(restrictionSentence(restriction, translate));
  if (restriction && restriction.state === 'limited') {
    if (marker !== restriction.limit) {
      if (pool?.state === 'out') parts.push(translate('selectionSuppressedOut'));
      else if (pool?.state === 'unknown') parts.push(translate('selectionSuppressedUnknown'));
    } else if (pool?.state === 'unknown' && state.pair.formatId === null) {
      parts.push(translate('selectionLimitShownUnknownPool'));
    }
  }
  const evidence = [...new Set([pool?.evidenceId, restriction?.evidenceId].filter((id) => typeof id === 'string' && id !== ''))];
  if (evidence.length) parts.push(translate('selectionEvidence', { ids: evidence.join(', ') }));
  const spec = markerSpec(marker);
  if (spec && faultedMarkers.has(marker)) parts.push(translate('selectionAssetFault', { marker: translate(spec.key) }));
  return { marker, text: parts.filter(Boolean).join(' ') };
}

export function describeTile(tile, state, translate, faultedMarkers = new Set()) {
  return describeTileInContext(tile, state, translate, faultedMarkers, null);
}

// ---------------------------------------------------------------------------------------------
// The view

const FIELDS = Object.freeze([
  Object.freeze({ kind: 'format', pairKey: 'formatId', labelKey: 'selectionFormatLabel', records: 'formats', set: 'setFormat' }),
  Object.freeze({ kind: 'list', pairKey: 'banlistId', labelKey: 'selectionBanlistLabel', records: 'lists', set: 'setBanlist' }),
]);

// A presentation is useful to the detached view only with the exact checked inputs
// from which this module produced it. A lookalike plan is not a host capability.
const preparedPresentations = new WeakMap();

/**
 * Plan a checked prepared binding without constructing or publishing a view. The caller owns
 * scope and must bind it to its actual checked owner graph, operation, locale and currentness;
 * matching the supplied scope here is not a host seal or authority to activate the plan.
 *
 * projection: immutable selectionPresentation(token, operation) result.
 * scope: frozen { operation, instance, revision, locale }; operation is an opaque object/symbol.
 * metadata: frozen { scope, tiles, faultedMarkers }, with frozen ordered
 * { tileId, name, sectionName } rows and markers whose failure this scope has actually observed.
 * A retained plan never establishes that the controller's stage or the host is still current.
 */
export function prepareSelectionPresentation({ projection, scope, metadata } = {}) {
  const object = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
  const frozenRecord = (value) => {
    if (!object(value) || !Object.isFrozen(value)) return false;
    const prototype = Object.getPrototypeOf(value);
    if (prototype !== Object.prototype && prototype !== null) return false;
    const descriptors = Object.getOwnPropertyDescriptors(value);
    return Reflect.ownKeys(descriptors).every((key) =>
      typeof key === 'string' && Object.hasOwn(descriptors[key], 'value'));
  };
  const frozenData = (value, visiting = new Set()) => {
    if (value === null || value === undefined || typeof value === 'string' || typeof value === 'boolean') return true;
    if (typeof value === 'number') return Number.isFinite(value);
    if (typeof value !== 'object' || !Object.isFrozen(value) || visiting.has(value)) return false;
    const array = Array.isArray(value);
    const prototype = Object.getPrototypeOf(value);
    if (!array && prototype !== Object.prototype && prototype !== null) return false;
    const descriptors = Object.getOwnPropertyDescriptors(value);
    const keys = Reflect.ownKeys(descriptors).filter((key) => !(array && key === 'length'));
    if (keys.some((key) => typeof key !== 'string' || !Object.hasOwn(descriptors[key], 'value')) ||
        (array && (keys.length !== value.length || keys.some((key, index) => key !== String(index))))) return false;
    visiting.add(value);
    const children = keys.map((key) => descriptors[key].value);
    const valid = children.every((child) => frozenData(child, visiting));
    visiting.delete(value);
    return valid;
  };
  const bad = () => { throw new TypeError('Invalid prepared selection presentation'); };
  if (!object(projection) || !frozenData(projection) ||
      !object(projection.pair) || !object(projection.data) ||
      !Array.isArray(projection.formats) || !Object.isFrozen(projection.formats) ||
      !Array.isArray(projection.lists) || !Object.isFrozen(projection.lists) ||
      !Array.isArray(projection.tiles) || !Object.isFrozen(projection.tiles) ||
      !frozenRecord(scope) ||
      (typeof scope.operation !== 'symbol' && !object(scope.operation)) ||
      typeof scope.instance !== 'string' || scope.instance === '' ||
      !Number.isSafeInteger(scope.revision) || scope.revision < 0 ||
      !Number.isSafeInteger(projection.pairGeneration) || projection.pairGeneration < 0 ||
      !Number.isSafeInteger(projection.generation) || projection.generation < 0 ||
      scope.instance !== projection.instance || scope.revision !== projection.revision ||
      !SUPPORTED_LANGS.includes(scope.locale) ||
      !frozenRecord(metadata) || metadata.scope !== scope ||
      !Array.isArray(metadata.tiles) || !frozenData(metadata.tiles) ||
      !Array.isArray(metadata.faultedMarkers) || !frozenData(metadata.faultedMarkers) ||
      metadata.tiles.length !== projection.tiles.length ||
      !['ready', 'loading', 'unavailable'].includes(projection.data.state) ||
      (projection.data.reason !== null && typeof projection.data.reason !== 'string') ||
      !['formatId', 'banlistId'].every((key) => projection.pair[key] === null ||
        (typeof projection.pair[key] === 'string' && projection.pair[key] !== ''))) bad();

  for (const record of [...projection.formats, ...projection.lists]) {
    if (!object(record) || typeof record.id !== 'string' || record.id === '' ||
        typeof record.name !== 'string' || typeof record.region !== 'string' || typeof record.status !== 'string') bad();
  }
  for (const record of projection.formats) {
    if (typeof record.current !== 'boolean' ||
        (record.poolCutoff !== null && typeof record.poolCutoff !== 'string')) bad();
  }
  for (const record of projection.lists) {
    if (typeof record.effectiveDate !== 'string' ||
        (record.linkedFormatId !== null && typeof record.linkedFormatId !== 'string') ||
        typeof record.coverage !== 'string') bad();
  }
  const bound = projection.pair.formatId !== null || projection.pair.banlistId !== null;
  if (projection.data.state === 'ready') {
    if (!object(projection.data.descriptor) || typeof projection.data.descriptor.sha256 !== 'string' ||
        typeof projection.data.descriptor.asOf !== 'string') bad();
  } else if (projection.data.descriptor !== null) bad();
  if (bound && projection.data.state !== 'ready') bad();

  const seen = new Set();
  for (let index = 0; index < projection.tiles.length; index += 1) {
    const tile = projection.tiles[index];
    const meta = metadata.tiles[index];
    if (!object(tile) || typeof tile.tileId !== 'string' || tile.tileId === '' || seen.has(tile.tileId) ||
        !object(tile.forPair) || tile.forPair.formatId !== projection.pair.formatId ||
        tile.forPair.banlistId !== projection.pair.banlistId ||
        (bound ? tile.check !== 'ready' : tile.check !== 'none') ||
        (tile.canonicalId !== null && typeof tile.canonicalId !== 'string') ||
        (tile.snapshot !== null && typeof tile.snapshot !== 'string') ||
        (tile.marker !== 'none' && !markerSpec(tile.marker)) ||
        (!bound && (tile.canonicalId !== null || tile.snapshot !== null || tile.pool !== null ||
          tile.restriction !== null || tile.marker !== 'none')) ||
        (tile.check === 'ready' && (!object(tile.pool) || !object(tile.restriction) ||
          typeof tile.pool.state !== 'string' || typeof tile.pool.via !== 'string' ||
          typeof tile.restriction.state !== 'string' ||
          tile.snapshot !== projection.data.descriptor?.sha256)) ||
        !frozenRecord(meta) || meta.tileId !== tile.tileId ||
        typeof meta.name !== 'string' || typeof meta.sectionName !== 'string') bad();
    seen.add(tile.tileId);
  }

  const faulted = new Set();
  for (const marker of metadata.faultedMarkers) {
    if (!markerSpec(marker) || faulted.has(marker)) bad();
    faulted.add(marker);
  }

  const translate = (key, params) => uiText(scope.locale, key, params);
  const ctx = makeContext(projection);
  const fields = FIELDS.map((spec) => {
    const held = projection.pair[spec.pairKey];
    const records = projection[spec.records];
    const groups = orderedOptions(spec.kind, records, ctx, translate).map(({ region, items }) =>
      Object.freeze({
        region,
        options: Object.freeze(items.map(({ record, label }) => Object.freeze({
          value: record.id,
          label,
          status: record.status,
          selected: record.id === held,
          disabled: record.status === 'unsupported' && record.id !== held,
        }))),
      }));
    const selected = groups.flatMap((group) => group.options).find((option) => option.selected);
    const heldMissing = held !== null && !selected
      ? Object.freeze({ value: held, label: translate('selectionHeldOption', { id: held }) }) : null;
    const fullText = selected?.label ?? heldMissing?.label ?? '';
    const record = held === null ? null : (spec.kind === 'format' ? ctx.formatById : ctx.listById).get(held);
    const note = record ? optionExplanation(spec.kind, record, translate) : '';
    const hint = records.some((item) => item.status === 'unsupported') ? translate('selectionHintUnsupported') : '';
    const id = `selection-${spec.kind === 'format' ? 'format' : 'banlist'}`;
    return Object.freeze({
      kind: spec.kind,
      id,
      label: translate(spec.labelKey),
      value: held ?? '',
      disabled: projection.data.state !== 'ready' && held === null,
      none: Object.freeze({ value: '', label: translate('selectionNone'), selected: held === null, disabled: false }),
      heldMissing,
      groups: Object.freeze(groups),
      fullText,
      summaryHidden: fullText === '',
      note,
      hint,
      describedBy: Object.freeze([note !== '' ? `${id}-note` : null, hint !== '' ? `${id}-hint` : null].filter(Boolean)),
    });
  });

  const ready = projection.data.state === 'ready';
  const failed = projection.data.state === 'unavailable';
  const notice = Object.freeze({
    hidden: ready,
    busy: !ready && !failed,
    text: ready ? '' : failed
      ? translate('selectionUnavailableNote', { code: translate(UNAVAILABLE_REASON_KEYS[projection.data.reason] ?? 'exchangeRefDamaged') })
      : translate('selectionLoadingNote'),
    retry: Object.freeze({ label: translate('selectionRetry'), hidden: !failed, ariaDisabled: failed ? 'false' : 'true' }),
  });
  const tiles = projection.tiles.map((tile, index) => {
    const meta = metadata.tiles[index];
    const result = describeTileInContext(tile, projection, translate, faulted, ctx);
    const spec = markerSpec(result.marker);
    return Object.freeze({
      tileId: tile.tileId,
      name: meta.name,
      sectionName: meta.sectionName,
      groupRole: bound ? 'group' : null,
      groupLabel: bound ? translate('selectionTileGroup', { name: meta.name, section: meta.sectionName }) : null,
      detail: result.text,
      detailHidden: result.text === '',
      hasDescription: result.text !== '',
      marker: result.marker,
      markerMeaning: spec ? translate(spec.key) : '',
      markerTooltip: spec ? translate(spec.tooltipKey) : '',
      markerFaulted: spec ? faulted.has(result.marker) : false,
    });
  });

  const presentation = Object.freeze({
    instance: projection.instance,
    revision: projection.revision,
    pairGeneration: projection.pairGeneration,
    generation: projection.generation,
    locale: scope.locale,
    groupLabel: translate('selectionGroupLabel'),
    fields: Object.freeze(fields),
    notice,
    tiles: Object.freeze(tiles),
  });
  preparedPresentations.set(presentation, { projection, scope, metadata });
  return presentation;
}

const ANNOUNCE_DELAY_MS = 300;
// Room a closed select keeps for its arrow, beyond its padding
const ARROW_ROOM_PX = 22;

/**
 * Mounts the two selects and their notices in `mount` and follows `controller`.
 *
 * @param {object} options
 * @param {HTMLElement} options.mount     #selection-mount: filled once, its elements are kept between refreshes
 * @param {object} options.controller     see the module comment
 * @param {(key: string, params?: object) => string} options.translate   in the language shown now
 * @param {(fault: { marker: string|number, src: string }) => void} [options.onAssetFault]   once per marker and binding
 * @param {Document} [options.doc]
 */
export function createSelectionView({ mount, controller, translate, onAssetFault = null, doc = globalThis.document } = {}) {
  return buildSelectionView({ mount, controller, translate, onAssetFault, doc }).view;
}

// A single controller subscription owns a route, not a particular DOM tree. A
// detached replacement can take that route in the host's silent commit section.
function buildSelectionView({ mount, controller, translate, onAssetFault, doc }, staged = null, sharedRoute = null) {
  if (!mount || !controller || typeof translate !== 'function') throw new TypeError('createSelectionView needs a mount, a controller and translate');
  const route = sharedRoute ?? { owner: null, unsubscribe: null, pending: null };
  let endpoint = null;

  const make = (tag, className, text) => {
    const node = doc.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
  };

  // One page has one view: these IDs are unique in it
  const selectId = (kind) => `selection-${kind === 'format' ? 'format' : 'banlist'}`;

  const fields = FIELDS.map((spec) => {
    const root = make('div', 'selection-field');
    root.dataset.selection = spec.kind;
    const label = make('label', 'selection-label');
    label.htmlFor = selectId(spec.kind);
    const select = make('select', 'selection-select');
    select.id = selectId(spec.kind);
    // The chosen option in full, for the eye only: the select already gives assistive technology all of it. Shown only
    // while the closed select cuts it off
    const summary = make('p', 'selection-summary');
    summary.setAttribute('aria-hidden', 'true');
    summary.hidden = true;
    // What the evidence status of the choice means: this one is the select's description
    const note = make('p', 'selection-note');
    note.id = `${select.id}-note`;
    note.hidden = true;
    const hint = make('p', 'selection-hint');
    hint.id = `${select.id}-hint`;
    root.append(label, select, summary, note, hint);
    return { ...spec, root, label, select, summary, note, hint, optionsKey: null, fullText: '' };
  });

  const notice = make('div', 'selection-notice');
  notice.hidden = true;
  const noticeText = make('span', 'selection-notice-text');
  const retry = make('button', 'btn btn-secondary btn-compact selection-retry');
  retry.type = 'button';
  notice.append(noticeText, retry);
  // The one live region: a change of the pair or of the data is announced once, never per card
  const live = make('span', 'sr-only selection-live');
  live.setAttribute('role', 'status');
  live.setAttribute('aria-live', 'polite');
  live.setAttribute('aria-atomic', 'true');

  mount.classList.add('selection-mount');
  mount.setAttribute('role', 'group');
  mount.replaceChildren(...fields.map((f) => f.root), notice, live);

  /** tileId -> { tileId, slot, group, detail, name, sectionName, marker, sig, token } */
  const tiles = new Map();
  /** Markers whose image failed to decode for this binding: their text stands in. */
  let faulted = new Set();
  let lastState = null;
  let langStamp = 0;
  let detailSeq = 0;
  let disposed = false;
  let cleanupComplete = false;
  let announceTimer = null;
  let pendingChoiceAnnouncement = false;
  let announcedPair = null;
  let announcedData = null;
  let announcedGeneration = null;

  function active() {
    if (disposed || route.owner !== endpoint) return false;
    if (!staged) return true;
    if (staged.phase !== 'committed') return false;
    try { return staged.isCommittedCurrent() === true; } catch { return false; }
  }

  const bound = (state) => state.pair.formatId !== null || state.pair.banlistId !== null;
  const pairKey = (state) => `${state.pair.formatId ?? ''}\u0000${state.pair.banlistId ?? ''}`;

  // -- selects -------------------------------------------------------------------------------

  function rebuildOptions(field, state, ctx) {
    const held = state.pair[field.pairKey];
    const records = state[field.records] ?? [];
    const none = make('option', '', translate('selectionNone'));
    none.value = '';
    const nodes = [none];
    if (held !== null && !records.some((r) => r.id === held)) {
      const heldOption = make('option', '', translate('selectionHeldOption', { id: held }));
      heldOption.value = held;
      nodes.push(heldOption);
    }
    for (const group of orderedOptions(field.kind, records, ctx, translate)) {
      const optgroup = make('optgroup');
      optgroup.label = group.region;
      for (const { record, label } of group.items) {
        const option = make('option', '', label);
        option.value = record.id;
        option.dataset.status = record.status;
        optgroup.append(option);
      }
      nodes.push(optgroup);
    }
    field.select.replaceChildren(...nodes);
  }

  let measurer = null;
  /** Whether the closed select can show `text` whole (unknown, such as while it is not laid out, counts as no). */
  function selectFits(select, text) {
    try {
      const view = doc.defaultView;
      const style = view.getComputedStyle(select);
      const room = select.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight) - ARROW_ROOM_PX;
      if (!(select.clientWidth > 0) || !(room > 0)) return false;
      measurer ??= doc.createElement('canvas').getContext('2d');
      measurer.font = `${style.fontStyle} ${style.fontWeight} ${style.fontSize} ${style.fontFamily}`;
      return measurer.measureText(text).width <= room;
    } catch {
      return false;
    }
  }

  /** The full text under a select only while the select cuts it off. */
  function refreshFit(field) {
    field.summary.hidden = field.fullText === '' || selectFits(field.select, field.fullText);
  }

  function syncField(field, state) {
    const ctx = contextOf(state);
    const held = state.pair[field.pairKey];
    const records = state[field.records] ?? [];
    // The options are written again only for a new language, new data or a held ID the data does not list
    const heldOnly = held !== null && !records.some((r) => r.id === held) ? held : '';
    const key = [langStamp, state.data.descriptor?.sha256 ?? '', state.data.state, heldOnly].join('\u0000');
    if (field.optionsKey !== key) {
      rebuildOptions(field, state, ctx);
      field.optionsKey = key;
    }
    field.select.value = held ?? '';
    // A choice restored from a project stays selected even when it can no longer be newly chosen
    let unsupported = 0;
    for (const option of field.select.querySelectorAll('option[data-status]')) {
      const blocked = option.dataset.status === 'unsupported';
      if (blocked) unsupported += 1;
      option.disabled = blocked && option.value !== held;
    }
    // Nothing to choose while the data is not ready and nothing is held: there is only None
    field.select.disabled = state.data.state !== 'ready' && held === null;
    const record = held === null ? null : (field.kind === 'format' ? ctx.formatById : ctx.listById).get(held);
    // Exactly what the closed select shows, including the ID that tells same-named variants apart
    field.fullText = held === null ? '' : field.select.selectedOptions[0]?.textContent ?? '';
    const explanation = record ? optionExplanation(field.kind, record, translate) : '';
    field.summary.textContent = field.fullText;
    field.note.textContent = explanation;
    field.note.hidden = explanation === '';
    refreshFit(field);
    field.hint.textContent = unsupported > 0 ? translate('selectionHintUnsupported') : '';
    const described = [explanation !== '' ? field.note.id : null, unsupported > 0 ? field.hint.id : null].filter(Boolean);
    if (described.length) field.select.setAttribute('aria-describedby', described.join(' '));
    else field.select.removeAttribute('aria-describedby');
  }

  function syncStaticText() {
    for (const field of fields) field.label.textContent = translate(field.labelKey);
    retry.textContent = translate('selectionRetry');
    mount.setAttribute('aria-label', translate('selectionGroupLabel'));
  }

  // -- notice and announcement -----------------------------------------------------------------

  function syncNotice(state) {
    const ready = state.data.state === 'ready';
    const failed = state.data.state === 'unavailable';
    const hadFocus = doc.activeElement === retry;
    notice.hidden = ready;
    mount.setAttribute('aria-busy', ready || failed ? 'false' : 'true');
    if (!ready) {
      noticeText.textContent = failed
        ? translate('selectionUnavailableNote', { code: translate(UNAVAILABLE_REASON_KEYS[state.data.reason] ?? 'exchangeRefDamaged') })
        : translate('selectionLoadingNote');
    } else {
      noticeText.textContent = '';
    }
    // Retry stays in place (and focusable) while it loads, so the focus is not dropped; it goes to Format once the notice closes
    retry.hidden = !failed && !(hadFocus && !ready);
    retry.setAttribute('aria-disabled', failed ? 'false' : 'true');
    if (hadFocus && ready) fields[0].select.focus();
  }

  function announcement(state) {
    if (state.data.state === 'unavailable') return translate('selectionAnnounceUnavailable');
    let marked = 0;
    let total = 0;
    for (const tile of state.tiles.values()) {
      total += 1;
      if (isCurrent(tile, state) && tile.check === 'ready' && tile.canonicalId != null && normalizeMarker(tile.marker) !== 'none') marked += 1;
    }
    const nameOf = (field) => {
      const id = state.pair[field.pairKey];
      if (id === null) return translate('selectionNone');
      // The region too: a TCG and an OCG choice can share a name
      const record = (field.kind === 'format' ? contextOf(state).formatById : contextOf(state).listById).get(id);
      return record ? `${record.region} ${record.name}` : id;
    };
    return translate('selectionAnnounce', { format: nameOf(fields[0]), banlist: nameOf(fields[1]), marked, total });
  }

  function scheduleAnnouncement(choiceChanged = false) {
    if (choiceChanged) pendingChoiceAnnouncement = true;
    clearTimeout(announceTimer);
    announceTimer = setTimeout(() => {
      announceTimer = null;
      pendingChoiceAnnouncement = false;
      if (!active()) return;
      const text = announcement(controller.getState());
      if (!active()) return;
      // The same words again are still a new announcement
      live.textContent = '';
      if (!active()) return;
      live.textContent = text;
    }, ANNOUNCE_DELAY_MS);
  }

  function watchAnnouncements(state) {
    const pairNow = pairKey(state);
    const dataNow = state.data.state;
    if (announcedPair === null) {
      announcedPair = pairNow;
      announcedData = dataNow;
      announcedGeneration = state.generation;
      return;
    }
    const pairChanged = pairNow !== announcedPair;
    const dataChanged = dataNow !== announcedData;
    const generationChanged = state.generation !== announcedGeneration;
    announcedPair = pairNow;
    announcedData = dataNow;
    announcedGeneration = state.generation;
    if (generationChanged) live.textContent = '';
    if (pairChanged) {
      scheduleAnnouncement(true);
    } else if (dataChanged && (bound(state) || dataNow === 'unavailable')) {
      scheduleAnnouncement();
    } else if (dataChanged && announceTimer !== null && !pendingChoiceAnnouncement) {
      // A status-only announcement for an unavailable load is obsolete once retry starts.
      clearTimeout(announceTimer);
      announceTimer = null;
    }
  }

  // -- tiles -----------------------------------------------------------------------------------

  function clearSlot(rec) {
    rec.token += 1;
    rec.slot.replaceChildren();
    rec.marker = 'none';
  }

  function renderSlot(rec, marker, generation) {
    const failed = marker !== 'none' && faulted.has(marker);
    const sig = `${marker}|${failed ? 'text' : 'image'}|${langStamp}|${generation}`;
    if (rec.slotSig === sig) return;
    rec.slotSig = null;
    clearSlot(rec);
    const spec = markerSpec(marker);
    if (!spec) { rec.slotSig = sig; return; }
    rec.marker = marker;
    const meaning = make('span', 'selection-marker-text sr-only', translate(spec.key));
    if (failed) {
      const fallback = make('span', 'selection-marker-text is-fallback', translate(spec.key));
      fallback.setAttribute('aria-hidden', 'true');
      fallback.title = translate(spec.tooltipKey);
      rec.slot.append(fallback, meaning);
      rec.slotSig = sig;
      return;
    }
    const src = markerAssetUrl(marker);
    const image = doc.createElement('img');
    image.className = marker === 'hand' ? 'selection-marker selection-marker--hand' : 'selection-marker';
    // The words beside it carry the meaning: one accessible meaning per mark
    image.alt = '';
    image.setAttribute('aria-hidden', 'true');
    image.title = translate(spec.tooltipKey);
    image.draggable = false;
    const token = rec.token;
    image.addEventListener('error', () => {
      // A replaced render, a removed tile, an older binding or a closed view owns no fault.
      if (!active() || rec.token !== token || tiles.get(rec.tileId) !== rec ||
          controller.getState().generation !== generation) return;
      if (!faulted.has(marker)) {
        faulted.add(marker);
        if (onAssetFault) {
          try {
            onAssetFault({ marker, src });
          } catch {
            // a failing report must not hide the text that stands in for the icon
          }
        }
      }
      if (active() && rec.token === token && tiles.get(rec.tileId) === rec &&
          controller.getState().generation === generation) renderTiles(controller.getState(), true);
    });
    rec.slot.append(image, meaning);
    image.src = src;
    rec.slotSig = sig;
  }

  function renderTile(rec, state) {
    const result = describeTile(state.tiles.get(rec.tileId), state, translate, faulted);
    const sig = [result.marker, result.text, rec.name, rec.sectionName, bound(state), langStamp, faulted.has(result.marker), state.generation].join('\u0000');
    if (rec.sig === sig) return;
    rec.sig = null;
    const { group, detail } = rec;
    if (group) {
      if (bound(state)) {
        group.setAttribute('role', 'group');
        group.setAttribute('aria-label', translate('selectionTileGroup', { name: rec.name, section: rec.sectionName }));
      } else {
        group.removeAttribute('role');
        group.removeAttribute('aria-label');
      }
    }
    if (detail) {
      detail.textContent = result.text;
      detail.hidden = result.text === '';
    }
    if (group) {
      if (result.text !== '' && detail) group.setAttribute('aria-describedby', detail.id);
      else group.removeAttribute('aria-describedby');
    }
    renderSlot(rec, result.marker, state.generation);
    rec.sig = sig;
  }

  function renderTiles(state, force = false) {
    if (force) for (const rec of tiles.values()) rec.sig = null;
    for (const rec of tiles.values()) renderTile(rec, state);
  }

  function release(rec) {
    clearSlot(rec);
    rec.detail?.remove();
    if (rec.group) {
      rec.group.removeAttribute('role');
      rec.group.removeAttribute('aria-label');
      rec.group.removeAttribute('aria-describedby');
    }
  }

  function adopt(spec) {
    const group = spec.slot.parentElement;
    const tileEl = spec.slot.closest('.proxy-card-item') ?? group?.parentElement?.parentElement ?? null;
    let detail = null;
    if (tileEl) {
      detail = make('p', 'selection-detail');
      detail.id = `selection-detail-${++detailSeq}`;
      detail.hidden = true;
      tileEl.append(detail);
    }
    return { tileId: spec.tileId, slot: spec.slot, group, detail, name: '', sectionName: '', marker: 'none', sig: null, slotSig: null, token: 0 };
  }

  // Populate only the detached, candidate-owned tree from the checked plan.
  // In particular this does not subscribe, measure, focus, start images or
  // ask the live controller to render the old state into the new tree.
  function initializePrepared(plan, slots, faultedMarkers) {
    mount.setAttribute('aria-label', plan.groupLabel);
    mount.setAttribute('aria-busy', plan.notice.busy ? 'true' : 'false');
    for (let i = 0; i < fields.length; i += 1) {
      const field = fields[i];
      const data = plan.fields[i];
      field.label.textContent = data.label;
      const none = make('option', '', data.none.label);
      none.value = data.none.value;
      none.disabled = data.none.disabled;
      const options = [none];
      if (data.heldMissing) {
        const option = make('option', '', data.heldMissing.label);
        option.value = data.heldMissing.value;
        options.push(option);
      }
      for (const group of data.groups) {
        const optgroup = make('optgroup');
        optgroup.label = group.region;
        for (const item of group.options) {
          const option = make('option', '', item.label);
          option.value = item.value;
          option.dataset.status = item.status;
          option.disabled = item.disabled;
          optgroup.append(option);
        }
        options.push(optgroup);
      }
      field.select.replaceChildren(...options);
      field.select.value = data.value;
      field.select.disabled = data.disabled;
      field.fullText = data.fullText;
      field.summary.textContent = data.fullText;
      // An unmeasured detached control cannot prove the selected text fits.
      field.summary.hidden = data.summaryHidden;
      field.note.textContent = data.note;
      field.note.hidden = data.note === '';
      field.hint.textContent = data.hint;
      if (data.describedBy.length) field.select.setAttribute('aria-describedby', data.describedBy.join(' '));
      else field.select.removeAttribute('aria-describedby');
    }
    notice.hidden = plan.notice.hidden;
    noticeText.textContent = plan.notice.text;
    retry.textContent = plan.notice.retry.label;
    retry.hidden = plan.notice.retry.hidden;
    retry.setAttribute('aria-disabled', plan.notice.retry.ariaDisabled);
    for (let i = 0; i < plan.tiles.length; i += 1) {
      const data = plan.tiles[i];
      const rec = adopt(slots[i]);
      rec.name = data.name;
      rec.sectionName = data.sectionName;
      rec.marker = data.marker;
      tiles.set(rec.tileId, rec);
      if (data.groupRole) {
        rec.group.setAttribute('role', data.groupRole);
        rec.group.setAttribute('aria-label', data.groupLabel);
      } else {
        rec.group.removeAttribute('role');
        rec.group.removeAttribute('aria-label');
      }
      rec.detail.textContent = data.detail;
      rec.detail.hidden = data.detailHidden;
      if (data.hasDescription) rec.group.setAttribute('aria-describedby', rec.detail.id);
      else rec.group.removeAttribute('aria-describedby');
      rec.slot.replaceChildren();
      if (data.marker !== 'none') {
        // Required marker meaning is already visible even if supplementary
        // image loading later fails or cannot be started.
        const fallback = make('span', 'selection-marker-text is-fallback', data.markerMeaning);
        fallback.setAttribute('aria-hidden', 'true');
        fallback.title = data.markerTooltip;
        rec.slot.append(fallback, make('span', 'selection-marker-text sr-only', data.markerMeaning));
      }
    }
    faulted = new Set(faultedMarkers);
  }

  function activatePrepared() {
    if (!active()) return;
    try {
      observeResize();
      for (const field of fields) refreshFit(field);
    } catch {
      // The complete prepared text remains available without measurement.
    }
    for (const rec of tiles.values()) {
      const marker = rec.marker;
      const meaning = rec.slot.firstElementChild;
      if (!markerSpec(marker) || faulted.has(marker) || !meaning) continue;
      try {
        const generation = controller.getState().generation;
        const token = rec.token;
        const image = doc.createElement('img');
        image.className = marker === 'hand' ? 'selection-marker selection-marker--hand' : 'selection-marker';
        image.style.display = 'none';
        image.alt = '';
        image.setAttribute('aria-hidden', 'true');
        image.title = meaning.title;
        image.draggable = false;
        const current = () => active() && rec.token === token && tiles.get(rec.tileId) === rec &&
          controller.getState().generation === generation && image.parentNode === rec.slot;
        image.addEventListener('load', () => {
          if (!current()) return;
          image.style.display = '';
          meaning.className = 'selection-marker-text sr-only';
        }, { once: true });
        image.addEventListener('error', () => {
          if (!current()) return;
          faulted.add(marker);
          if (onAssetFault) {
            try { onAssetFault({ marker, src: markerAssetUrl(marker) }); } catch { /* keep fallback */ }
          }
          if (current()) renderTiles(controller.getState(), true);
        }, { once: true });
        rec.slot.prepend(image);
        image.src = markerAssetUrl(marker);
      } catch {
        // The prebuilt fallback remains complete and visible.
      }
    }
  }

  // -- the person's choices ----------------------------------------------------------------------

  const listeners = [];
  const listen = (target, type, fn) => {
    target.addEventListener(type, fn);
    listeners.push(() => target.removeEventListener(type, fn));
  };

  for (const field of fields) {
    listen(field.select, 'change', () => {
      if (!active()) return;
      const id = field.select.value === '' ? null : field.select.value;
      try {
        controller[field.set](id);
      } catch {
        // The controller refused: the select goes back to the pair it holds
      }
      render(true);
    });
  }
  // A wider or narrower select cuts a choice off or not: the full text follows
  let resizeObserver = null;
  function observeResize() {
    if (resizeObserver || typeof doc.defaultView?.ResizeObserver !== 'function') return;
    resizeObserver = new doc.defaultView.ResizeObserver(() => {
      if (active()) for (const field of fields) refreshFit(field);
    });
    for (const field of fields) resizeObserver.observe(field.select);
  }
  listen(retry, 'click', () => {
    if (!active()) return;
    if (retry.getAttribute('aria-disabled') === 'true') return;
    controller.retry();
  });

  // -- one pass ------------------------------------------------------------------------------------

  function render(force = false) {
    if (!active()) return;
    const state = controller.getState();
    if (!force && state === lastState) return;
    const previous = lastState;
    // A new binding may retry an icon that failed for an older document, revision or snapshot.
    if (previous && previous.generation !== state.generation) faulted = new Set();
    for (const field of fields) syncField(field, state);
    syncNotice(state);
    renderTiles(state, force);
    watchAnnouncements(state);
    lastState = state;
  }

  const view = {
    /**
     * Prepare a candidate-only view and a one-use route transfer. The host must
     * supply its real detached root, checked controller token and currentness
     * fences; this method neither installs a root nor authorizes an Open. A
     * cross-locale host must supply the exact checked host capsule bound into
     * the scope; an ownerless call retains the host's same-locale gate.
     */
    prepareProjectView(options) {
      if (!active()) throw new TypeError('Selection view is not current');
      return prepareDetachedSelectionView(options, { route, endpoint, controller, translate, onAssetFault, doc, mount });
    },
    /**
     * The tiles on screen, in deck order: [{ tileId, slot, name, sectionName }]. Safe to call after every committed change and
     * language change; tiles no longer listed give up their slot contents, details line and group attributes.
     */
    syncTiles(list) {
      if (!active()) return;
      const keep = new Set();
      for (const spec of list ?? []) {
        if (!spec || keep.has(spec.tileId) || !spec.slot) continue;
        keep.add(spec.tileId);
        let rec = tiles.get(spec.tileId);
        if (rec && rec.slot !== spec.slot) {
          release(rec);
          rec = null;
        }
        if (!rec) {
          rec = adopt(spec);
          tiles.set(spec.tileId, rec);
        }
        rec.name = spec.name ?? '';
        rec.sectionName = spec.sectionName ?? '';
      }
      for (const [tileId, rec] of tiles) {
        if (keep.has(tileId)) continue;
        release(rec);
        tiles.delete(tileId);
      }
      renderTiles(controller.getState());
    },
    /** Refresh one existing tile's accessible name after its current model has been painted. */
    updateTileName(tileId, name) {
      if (!active()) return;
      const rec = tiles.get(tileId);
      const nextName = name ?? '';
      if (!rec || (rec.name === nextName && rec.sig !== null)) return;
      rec.name = nextName;
      renderTile(rec, controller.getState());
    },
    /** Writes every string again in the language shown now, keeping the selects, their values and the focus. */
    retranslate() {
      if (!active()) return;
      langStamp += 1;
      syncStaticText();
      // Invalidate old-language status text without canceling a pending choice summary.
      live.textContent = '';
      render(true);
    },
    dispose() {
      if (cleanupComplete) return true;
      // A pending transfer must be rolled back or committed before either
      // view can release the one shared subscription. A prepared candidate
      // can only be disposed through its owner's discard path.
      if ((route.pending && !staged?.disposalAuthorized) ||
          (staged && staged.phase !== 'committed' && !staged.disposalAuthorized)) return false;
      // A retired view may release only its own detached tree. Never clear a
      // connected mount after a replacement has taken the shared route.
      if (route.owner !== endpoint && (mount.isConnected ||
          [notice, noticeText, retry, live, ...fields.flatMap((field) =>
            [field.root, field.label, field.select, field.summary, field.note, field.hint])]
            .some((node) => node.isConnected) ||
          [...tiles.values()].some((rec) => rec.slot.isConnected || rec.group?.isConnected || rec.detail?.isConnected))) return false;
      disposed = true;
      clearTimeout(announceTimer);
      if (route.owner === endpoint) {
        route.owner = null;
        route.unsubscribe?.();
        route.unsubscribe = null;
      }
      resizeObserver?.disconnect();
      for (const off of listeners) off();
      for (const rec of tiles.values()) release(rec);
      tiles.clear();
      mount.replaceChildren();
      mount.classList.remove('selection-mount');
      mount.removeAttribute('role');
      mount.removeAttribute('aria-label');
      mount.removeAttribute('aria-busy');
      cleanupComplete = true;
      return true;
    },
  };
  endpoint = { view, render, isDisposed: () => disposed };
  if (!staged) {
    route.owner = endpoint;
    route.unsubscribe = controller.subscribe(() => route.owner?.render());
    observeResize();
    syncStaticText();
    render(true);
  }
  return { view, endpoint, route, tiles, fields, notice, noticeText, retry, live,
    initializePrepared, activatePrepared, setCommittedTranslator(next) { translate = next; }, setInitialState(state) {
      lastState = state;
      announcedPair = pairKey(state);
      announcedData = state.data.state;
      announcedGeneration = state.generation;
    } };
}

// This capability transfers only the selection view's existing notification
// route. The host must independently seal and assign the controller and every
// other owner, and must prove its whole-root visibility/rollback boundary.
function prepareDetachedSelectionView(options, owner) {
  const { presentation, token, operation, signal, root, mount, slots,
    assertCurrent, isCommittedCurrent, host } = options ?? {};
  const { route, endpoint, controller, translate, onAssetFault, doc } = owner;
  const inputs = presentation && preparedPresentations.get(presentation);
  const changed = () => { throw new TypeError('Stale or invalid detached selection view'); };
  if (!inputs || inputs.scope.operation !== operation || !signal ||
      typeof signal.aborted !== 'boolean' || signal.aborted ||
      typeof assertCurrent !== 'function' || typeof isCommittedCurrent !== 'function' ||
      !root || typeof root.contains !== 'function' || root.isConnected ||
      !mount || mount === owner.mount || mount.ownerDocument !== doc || mount.isConnected ||
      !root.contains(mount) || root.contains(owner.mount) || !Array.isArray(slots) ||
      slots.length !== presentation.tiles.length || route.owner !== endpoint || route.pending) changed();

  // P02 owns the real checked candidate and metadata provenance. Bind the
  // exact scope to the controller's original frozen host capsule rather than
  // accepting an arbitrary translator or a locale string as authority.
  const localeBound = Object.hasOwn(inputs.scope, 'owner') || host !== undefined;
  if (localeBound) {
    if (!host || typeof host !== 'object' || Array.isArray(host) || !Object.isFrozen(host) ||
        inputs.scope.owner !== host) changed();
    const descriptors = Object.getOwnPropertyDescriptors(host);
    if (!['operation', 'signal', 'root', 'candidateLocale', 'isCurrent', 'isCommittedCurrent']
      .every((key) => Object.hasOwn(descriptors, key) && Object.hasOwn(descriptors[key], 'value')) ||
        descriptors.operation.value !== operation || descriptors.signal.value !== signal ||
        descriptors.candidateLocale.value !== inputs.scope.locale ||
        !SUPPORTED_LANGS.includes(descriptors.candidateLocale.value) ||
        typeof descriptors.isCurrent.value !== 'function' ||
        descriptors.isCommittedCurrent.value !== isCommittedCurrent) changed();
  }
  // An older two-argument controller silently ignores a third JavaScript
  // argument. A foreign-host check makes that old implementation refuse the
  // new capability instead of falsely certifying the host identity.
  const foreignHost = localeBound ? Object.freeze({}) : null;

  assertCurrent();
  if (!controller.isPreparedCurrent(token, operation, localeBound ? host : undefined) ||
      (localeBound && controller.isPreparedCurrent(token, operation, foreignHost)) ||
      controller.selectionPresentation(token, operation) !== inputs.projection) changed();
  const seenSlots = new Set();
  const seenGroups = new Set();
  const seenTiles = new Set();
  for (let i = 0; i < slots.length; i += 1) {
    const spec = slots[i];
    const slot = spec?.slot;
    const group = slot?.parentElement;
    const tile = slot?.closest?.('.proxy-card-item') ?? group?.parentElement?.parentElement ?? null;
    if (spec?.tileId !== presentation.tiles[i].tileId || !slot || slot.ownerDocument !== doc ||
        slot.isConnected || !root.contains(slot) || !group || !tile || !root.contains(tile) ||
        !tile.contains(group) || mount.contains(slot) || slot.contains(mount) ||
        seenSlots.has(slot) || seenGroups.has(group) || seenTiles.has(tile)) changed();
    seenSlots.add(slot);
    seenGroups.add(group);
    seenTiles.add(tile);
  }

  // Keep only the postcommit predicate in the long-lived view. The metadata's
  // checked scope can own the previous root and is needed only during staging.
  const stage = { phase: 'prepared', isCommittedCurrent, disposalAuthorized: false };
  const candidateTranslate = localeBound ? (key, params) => uiText(inputs.scope.locale, key, params) : translate;
  let candidate;
  const failPreparation = (error) => {
    if (!candidate) throw error;
    if (root.isConnected) throw new AggregateError([error], 'Detached selection cleanup requires the host');
    stage.disposalAuthorized = true;
    try {
      if (!candidate.view.dispose()) throw new Error('Candidate nodes are not safely detached');
    } catch (cleanup) {
      throw new AggregateError([error, cleanup], 'Detached selection cleanup requires the host');
    } finally {
      stage.disposalAuthorized = false;
    }
    throw error;
  };
  try {
    candidate = buildSelectionView({ mount, controller, translate: candidateTranslate, onAssetFault, doc }, stage, route);
    candidate.initializePrepared(presentation, slots, inputs.metadata.faultedMarkers);
    assertCurrent();
    if (root.isConnected || mount.isConnected || slots.some(({ slot }) => slot.isConnected || !root.contains(slot)) ||
        signal.aborted || !controller.isPreparedCurrent(token, operation, localeBound ? host : undefined) ||
        (localeBound && controller.isPreparedCurrent(token, operation, foreignHost)) ||
        controller.selectionPresentation(token, operation) !== inputs.projection) changed();
  } catch (error) {
    // Only detached candidate-owned nodes are touched during preparation.
    failPreparation(error);
  }

  let mountMarkup;
  let controls;
  let tileMarkup;
  try {
    mountMarkup = mount.outerHTML;
    // Keep the actual nodes and their placement, not just serialized markup:
    // listeners and future writes belong to these exact elements.
    controls = [mount, ...mount.querySelectorAll('*')].map((node) =>
      ({ node, parent: node.parentNode, next: node.nextSibling }));
    tileMarkup = presentation.tiles.map((data) => {
      const rec = candidate.tiles.get(data.tileId);
      const tile = rec.slot.closest('.proxy-card-item') ?? rec.group?.parentElement?.parentElement ?? null;
      if (!tile || !root.contains(tile) || rec.detail.parentNode !== tile || !tile.contains(rec.group)) changed();
      return { rec, tile, tileParent: tile.parentNode, tileNext: tile.nextSibling,
        groupParent: rec.group.parentNode, groupNext: rec.group.nextSibling,
        detailNext: rec.detail.nextSibling, slotNext: rec.slot.nextSibling,
        group: rec.group, detail: rec.detail, slot: rec.slot,
        slotChildren: [...rec.slot.children],
        groupMarkup: rec.group.outerHTML, detailMarkup: rec.detail.outerHTML };
    });
  } catch (error) {
    failPreparation(error);
  }
  let verified = false;
  let effectsStarted = false;
  let handle;
  // A DocumentFragment stays disconnected even after its children move into a
  // live document. Check the actual owned nodes as well as the container.
  const disconnected = () => !root.isConnected && controls.every(({ node }) => !node.isConnected) && tileMarkup.every(
    ({ tile, group, detail, slot, slotChildren }) => !tile.isConnected && !group.isConnected &&
      !detail.isConnected && !slot.isConnected && slotChildren.every((node) => !node.isConnected));
  const detachedIntact = () => disconnected() && root.contains(mount) &&
    !root.contains(owner.mount) && !candidate.endpoint.isDisposed() && mount.outerHTML === mountMarkup &&
    controls.every(({ node, parent, next }) => node.parentNode === parent && node.nextSibling === next) &&
    candidate.fields.every((field, i) => mount.contains(field.select) &&
      field.select.value === presentation.fields[i].value) &&
    tileMarkup.every(({ rec, tile, tileParent, tileNext, groupParent, groupNext, detailNext, slotNext,
      group, detail, slot, slotChildren, groupMarkup, detailMarkup }) =>
      candidate.tiles.get(rec.tileId) === rec && rec.group === group && rec.detail === detail &&
      rec.slot === slot && root.contains(tile) && root.contains(slot) && root.contains(group) && root.contains(detail) &&
      tile.parentNode === tileParent && tile.nextSibling === tileNext &&
      group.parentNode === groupParent && group.nextSibling === groupNext && tile.contains(group) &&
      (slot.closest('.proxy-card-item') ?? group.parentElement?.parentElement ?? null) === tile &&
      detail.parentNode === tile && detail.nextSibling === detailNext &&
      slot.parentElement === group && slot.nextSibling === slotNext &&
      slot.children.length === slotChildren.length && slotChildren.every((node, i) => slot.children[i] === node) &&
      group.outerHTML === groupMarkup && detail.outerHTML === detailMarkup);
  const checkedPreparation = () => {
    assertCurrent();
    if (signal.aborted || route.owner !== endpoint || !detachedIntact() ||
        !controller.isPreparedCurrent(token, operation, localeBound ? host : undefined) ||
        (localeBound && controller.isPreparedCurrent(token, operation, foreignHost)) ||
        controller.selectionPresentation(token, operation) !== inputs.projection) changed();
  };

  handle = Object.freeze({
    // The host may prebind this exact object, but its events remain inert until
    // commit and until the host's committed-current predicate accepts it.
    view: candidate.view,
    presentationOwner: localeBound ? host : null,
    // Expose only a refusal/yes check to the controller, never authority to
    // publish the staged tree.
    isSealedCurrent(candidate) {
      if (candidate?.token !== token || candidate.operation !== operation ||
          candidate.projection !== inputs.projection || candidate.signal !== signal ||
          (localeBound && candidate.host !== host) ||
          stage.phase !== 'sealed' || route.pending !== handle || route.owner !== endpoint) return false;
      try { checkedPreparation(); return true; } catch { return false; }
    },
    seal() {
      if (stage.phase !== 'prepared' || route.pending) changed();
      checkedPreparation();
      route.pending = handle;
      stage.phase = 'sealed';
    },
    // Only private assignments: the host must make this part of the same
    // synchronous, nonreentrant section as the controller/root transaction.
    install() {
      if (stage.phase !== 'sealed' || route.pending !== handle || route.owner !== endpoint) return false;
      route.owner = candidate.endpoint;
      stage.phase = 'installed';
      return true;
    },
    // Call after the controller's tentative assignment, before anything can
    // observe the candidate root. A failure is still an invisible refusal.
    verifyInstalled() {
      if (stage.phase !== 'installed' || route.owner !== candidate.endpoint || signal.aborted ||
          !detachedIntact()) changed();
      const state = controller.getState();
      const ticket = controller.ticket();
      const projection = inputs.projection;
      if (ticket.instance !== presentation.instance || ticket.revision !== presentation.revision ||
          ticket.generation !== presentation.pairGeneration || state.generation !== presentation.generation ||
          state.pair !== projection.pair || state.data !== projection.data ||
          state.formats !== projection.formats || state.lists !== projection.lists ||
          state.tiles.size !== projection.tiles.length ||
          !projection.tiles.every((tile) => state.tiles.get(tile.tileId) === tile)) changed();
      // The detached tree is already localized. The accepted root owns future
      // ordinary language changes; this assignment causes no live DOM write.
      if (localeBound) candidate.setCommittedTranslator(translate);
      candidate.setInitialState(state);
      verified = true;
    },
    // Restore the route only while the candidate has never become visible;
    // the host must restore the controller and other owners in that same
    // invisible section before returning control to outside code.
    rollback() {
      if (!['sealed', 'installed'].includes(stage.phase) || !disconnected() ||
          route.pending !== handle) return false;
      if (stage.phase === 'installed') {
        if (route.owner !== candidate.endpoint) return false;
        route.owner = endpoint;
      }
      route.pending = null;
      stage.phase = 'rolled-back';
      return true;
    },
    // Called only after verifyInstalled and the host's coherent root commit.
    // It does not perform DOM work, dispatch, subscribe or call other owners.
    commit() {
      if (stage.phase !== 'installed' || !verified || route.pending !== handle ||
          route.owner !== candidate.endpoint) return false;
      stage.phase = 'committed';
      route.pending = null;
      return true;
    },
    // Supplementary measurement and image work starts only after commit; the
    // prebuilt text fallback is already a complete initial marker meaning.
    activate() {
      if (stage.phase !== 'committed' || effectsStarted) return false;
      try { if (isCommittedCurrent() !== true) return false; } catch { return false; }
      effectsStarted = true;
      candidate.activatePrepared();
      return true;
    },
    discard() {
      if (!['prepared', 'rolled-back', 'discarding'].includes(stage.phase) || !disconnected() ||
          route.owner === candidate.endpoint) return false;
      stage.phase = 'discarding';
      stage.disposalAuthorized = true;
      try {
        if (!candidate.view.dispose()) return false;
      } finally {
        stage.disposalAuthorized = false;
      }
      stage.phase = 'discarded';
      return true;
    },
  });
  return handle;
}
