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

const MARKERS = Object.freeze({
  hand: Object.freeze({ file: 'out-of-pool.png', key: 'selectionMarkerOut' }),
  0: Object.freeze({ file: 'limited-0.svg', key: 'selectionMarkerForbidden' }),
  1: Object.freeze({ file: 'limited-1.svg', key: 'selectionMarkerLimited' }),
  2: Object.freeze({ file: 'limited-2.svg', key: 'selectionMarkerSemiLimited' }),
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

/** Lookups for one controller state, made once per set of records. */
function contextOf(state) {
  let ctx = contexts.get(state);
  if (!ctx) {
    ctx = {
      formatById: new Map((state.formats ?? []).map((f) => [f.id, f])),
      listById: new Map((state.lists ?? []).map((l) => [l.id, l])),
      asOf: state.data?.descriptor?.asOf ?? null,
    };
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

function poolSentence(pool, state, translate) {
  const ctx = contextOf(state);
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
export function describeTile(tile, state, translate, faultedMarkers = new Set()) {
  const none = { marker: 'none', text: '' };
  if (!tile || tile.check === 'none') return none;
  if (state.pair.formatId === null && state.pair.banlistId === null) return none;
  if (tile.check === 'unavailable') return { marker: 'none', text: translate('selectionDetailUnavailable') };
  if (tile.check !== 'ready' || !isCurrent(tile, state)) return { marker: 'none', text: translate('selectionDetailPending') };
  if (tile.canonicalId === null || tile.canonicalId === undefined) return { marker: 'none', text: translate('selectionDetailUnbound') };

  const marker = normalizeMarker(tile.marker);
  const { pool, restriction } = tile;
  const parts = [];
  if (pool && pool.state !== 'unchecked') parts.push(poolSentence(pool, state, translate));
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

// ---------------------------------------------------------------------------------------------
// The view

const FIELDS = Object.freeze([
  Object.freeze({ kind: 'format', pairKey: 'formatId', labelKey: 'selectionFormatLabel', records: 'formats', set: 'setFormat' }),
  Object.freeze({ kind: 'list', pairKey: 'banlistId', labelKey: 'selectionBanlistLabel', records: 'lists', set: 'setBanlist' }),
]);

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
  if (!mount || !controller || typeof translate !== 'function') throw new TypeError('createSelectionView needs a mount, a controller and translate');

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
  let announceTimer = null;
  let announcedPair = null;
  let announcedData = null;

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

  function scheduleAnnouncement() {
    clearTimeout(announceTimer);
    announceTimer = setTimeout(() => {
      announceTimer = null;
      if (disposed) return;
      const text = announcement(controller.getState());
      // The same words again are still a new announcement
      live.textContent = '';
      live.textContent = text;
    }, ANNOUNCE_DELAY_MS);
  }

  function watchAnnouncements(state) {
    const pairNow = pairKey(state);
    const dataNow = state.data.state;
    if (announcedPair === null) {
      announcedPair = pairNow;
      announcedData = dataNow;
      return;
    }
    const pairChanged = pairNow !== announcedPair;
    const dataChanged = dataNow !== announcedData;
    announcedPair = pairNow;
    announcedData = dataNow;
    if (pairChanged || (dataChanged && (bound(state) || dataNow === 'unavailable'))) scheduleAnnouncement();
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
    rec.slotSig = sig;
    clearSlot(rec);
    const spec = markerSpec(marker);
    if (!spec) return;
    rec.marker = marker;
    const meaning = make('span', failed ? 'selection-marker-text is-fallback' : 'selection-marker-text sr-only', translate(spec.key));
    if (failed) {
      rec.slot.append(meaning);
      return;
    }
    const src = markerAssetUrl(marker);
    const image = doc.createElement('img');
    image.className = 'selection-marker';
    // The words beside it carry the meaning: one accessible meaning per mark
    image.alt = '';
    image.draggable = false;
    const token = rec.token;
    image.addEventListener('error', () => {
      // A replaced render, a removed tile, an older binding or a closed view owns no fault.
      if (disposed || rec.token !== token || tiles.get(rec.tileId) !== rec ||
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
      renderTiles(controller.getState(), true);
    });
    rec.slot.append(image, meaning);
    image.src = src;
  }

  function renderTile(rec, state) {
    const result = describeTile(state.tiles.get(rec.tileId), state, translate, faulted);
    const sig = [result.marker, result.text, rec.name, rec.sectionName, bound(state), langStamp, faulted.has(result.marker), state.generation].join('\u0000');
    if (rec.sig === sig) return;
    rec.sig = sig;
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

  // -- the person's choices ----------------------------------------------------------------------

  const listeners = [];
  const listen = (target, type, fn) => {
    target.addEventListener(type, fn);
    listeners.push(() => target.removeEventListener(type, fn));
  };

  for (const field of fields) {
    listen(field.select, 'change', () => {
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
  if (typeof doc.defaultView?.ResizeObserver === 'function') {
    resizeObserver = new doc.defaultView.ResizeObserver(() => {
      for (const field of fields) refreshFit(field);
    });
    for (const field of fields) resizeObserver.observe(field.select);
  }
  listen(retry, 'click', () => {
    if (retry.getAttribute('aria-disabled') === 'true') return;
    controller.retry();
  });

  // -- one pass ------------------------------------------------------------------------------------

  function render(force = false) {
    if (disposed) return;
    const state = controller.getState();
    if (!force && state === lastState) return;
    const previous = lastState;
    lastState = state;
    // A new binding may retry an icon that failed for an older document, revision or snapshot.
    if (previous && previous.generation !== state.generation) faulted = new Set();
    for (const field of fields) syncField(field, state);
    syncNotice(state);
    renderTiles(state, force);
    watchAnnouncements(state);
  }

  const unsubscribe = controller.subscribe(() => render());
  syncStaticText();
  render(true);

  return {
    /**
     * The tiles on screen, in deck order: [{ tileId, slot, name, sectionName }]. Safe to call after every committed change and
     * language change; tiles no longer listed give up their slot contents, details line and group attributes.
     */
    syncTiles(list) {
      if (disposed) return;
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
      if (disposed) return;
      const rec = tiles.get(tileId);
      const nextName = name ?? '';
      if (!rec || rec.name === nextName) return;
      rec.name = nextName;
      renderTile(rec, controller.getState());
    },
    /** Writes every string again in the language shown now, keeping the selects, their values and the focus. */
    retranslate() {
      if (disposed) return;
      langStamp += 1;
      syncStaticText();
      render(true);
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      clearTimeout(announceTimer);
      unsubscribe();
      resizeObserver?.disconnect();
      for (const off of listeners) off();
      for (const rec of tiles.values()) release(rec);
      tiles.clear();
      mount.replaceChildren();
      mount.classList.remove('selection-mount');
      mount.removeAttribute('role');
      mount.removeAttribute('aria-label');
      mount.removeAttribute('aria-busy');
    },
  };
}
