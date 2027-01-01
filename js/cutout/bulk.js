import { LIMITS } from '../project/archive.js';
import { createFilmstrip, mountBulkView } from './bulk-view.js';

const whole = Object.freeze({ kind: 'whole' });
const roles = ['foreground', 'background'];
const review = Object.freeze({
  mode: 'review', preferredModelId: null,
  choices: Object.freeze({ foreground: 'skip', background: 'skip' }),
});

function sameOriginal(a, b) {
  return Boolean(a && b && a.attachmentId === b.attachmentId &&
    a.width === b.width && a.height === b.height);
}

function entryFor(row, modelIds) {
  return { target: row.target, input: { original: row.target.original, region: whole }, modelIds };
}

function describe(row) {
  return {
    tileId: row.tileId ?? row.target.tileId, name: row.name, section: row.section,
    qty: row.qty ?? row.target?.copyIds.length ?? 0, canvas: row.canvas,
    unavailable: row.target ? undefined : row.unavailableReason || row.reason || 'Original artwork unavailable',
  };
}

function scopeSummary(rows, policy) {
  const groups = new Map();
  const replacementNames = { foreground: [], background: [] };
  const replacedGroups = { foreground: new Set(), background: new Set() };
  let appliedBytes = 0;
  const appliedAssets = new Set();
  for (const row of rows) {
    const { original, editGroupId, tileId, copyIds } = row.target;
    const group = editGroupId ?? tileId;
    const affectedCopies = Array.isArray(row.affectedCopies) ? row.affectedCopies.length : row.affectedCopies;
    groups.set(group, Math.max(groups.get(group) ?? 0, affectedCopies ?? copyIds.length));
    if (policy.mode !== 'auto') continue;
    for (const role of roles) {
      const choice = policy.choices[role];
      const occupied = Boolean(row.occupied?.[role]);
      if (choice === 'replace' && occupied) {
        replacedGroups[role].add(group);
        replacementNames[role].push(row.name || 'Untitled card');
      }
      if (choice !== (occupied ? 'replace' : 'add')) continue;
      const asset = JSON.stringify([original.attachmentId, original.width, original.height, role]);
      if (appliedAssets.has(asset)) continue;
      appliedAssets.add(asset);
      // Upper estimate for the lossless RGBA PNG, with row filters and room for container overhead.
      const rawBytes = (4 * original.width + 1) * original.height;
      appliedBytes += rawBytes + Math.ceil(rawBytes / 16384) * 128 + 4096;
    }
  }
  return {
    affectedCopies: [...groups.values()].reduce((sum, copies) => sum + copies, 0),
    replacements: { foreground: replacedGroups.foreground.size, background: replacedGroups.background.size },
    replacementNames, appliedBytes, appliedMembers: appliedAssets.size,
  };
}

function asReason(reason, fallback) {
  return typeof reason === 'string' && reason ? reason : reason?.message || fallback;
}

/** Project-local selection and batch policy. The queue owns inference and Cards owns commits. */
export function createCutoutBulk({
  host, queue, models, store, listCutoutTargets, bindCutoutTarget,
  applyCutoutBatch, openCardCutout, isCutoutTargetCurrent = () => true, estimateArchive = () => ({}),
}) {
  const listeners = new Set();
  const selected = new Set();
  let rows = new Map();
  let modelIds = null;
  let policy = review;
  let batch = null;
  let activeDialog = false;
  let disposed = false;
  let loaded = false;
  let project = {};
  let deckStrips = 0;
  let refreshScheduled = false;
  let viewError = '';
  let view;

  function readyModels() {
    const inventory = models.getSnapshot();
    return inventory.runtime.available
      ? inventory.graphs.filter(graph => graph.state === 'ready').map(graph => graph.pin.modelId)
      : [];
  }

  function estimateWork(request, scope) {
    const work = queue.estimate(request);
    const size = store.estimateBytes({
      ...estimateArchive(),
      inputs: request.entries.map(entry => entry.input), missingInputs: work.missingInputs,
    });
    let reason = '';
    if (work.unavailable) reason = 'Some requested model work is unavailable.';
    else if (size.exceeds || size.projectedBytes + scope.appliedBytes > LIMITS.fileBytes ||
      size.projectedMembers + scope.appliedMembers > LIMITS.imageMembers) {
      reason = 'The worst-case projection exceeds a project archive limit. Choose fewer cards or models.';
    }
    return {
      reason, hits: work.hits, misses: work.uniqueMisses, joined: work.joined ?? 0,
      etaMs: Number.isFinite(work.estimatedSeconds) ? work.estimatedSeconds * 1000 : null,
      addedBytes: size.addedBytes + scope.appliedBytes,
    };
  }

  function preflight() {
    const chosenRows = [...rows.values()].filter(row => row.target && selected.has(row.target.tileId));
    const ready = readyModels();
    const chosenModels = modelIds ?? ready;
    const request = { intent: 'bulk', entries: chosenRows.map(row => entryFor(row, chosenModels)) };
    const scope = scopeSummary(chosenRows, policy);
    const estimate = {
      hits: 0, misses: 0, joined: 0, etaMs: null, addedBytes: null,
      affectedCopies: scope.affectedCopies, replacements: scope.replacements,
      replacementNames: scope.replacementNames,
    };
    let reason = '';
    if (!loaded) reason = 'Checking original artwork.';
    else if (!chosenRows.length) reason = 'Select at least one card with original artwork.';
    else if (!chosenModels.length) reason = 'Select at least one installed model.';
    else if (!chosenModels.every(id => ready.includes(id))) reason = 'A selected model is no longer ready.';
    else {
      try {
        const { reason: refusal, ...projection } = estimateWork(request, scope);
        Object.assign(estimate, projection);
        reason = refusal;
      } catch (error) {
        reason = asReason(error, 'Unable to estimate this batch.');
      }
    }
    if (!reason && policy.mode === 'auto' && (
      !chosenModels.includes(policy.preferredModelId) || roles.every(role => policy.choices[role] === 'skip')
    )) reason = 'Choose a preferred model and at least one layer to apply.';
    return { request, chosenRows, chosenModels, estimate, reason };
  }

  function batchRows(owner) {
    return owner.rows.map(row => {
      const tileId = row.target.tileId;
      const current = rows.get(tileId);
      const matches = sameOriginal(current?.target?.original, row.target.original);
      const items = [...(owner.itemsByTile.get(tileId)?.values() ?? [])];
      const ready = items.filter(item => item.state === 'ready').length;
      const outcome = owner.outcomes.get(tileId);
      const applied = outcome?.state === 'applied';
      let state = 'queued';
      if (items.some(item => item.state === 'running')) state = 'running';
      else if (ready === owner.modelIds.length) state = 'ready';
      else if (ready) state = 'partial';
      else if (!items.some(item => item.state === 'queued')) {
        if (items.some(item => item.state === 'failed')) state = 'failed';
        else if (items.length) state = 'cancelled';
      }
      return {
        ...describe(row), canvas: current?.canvas ?? row.canvas, items, ready,
        total: owner.modelIds.length, state,
        unavailable: matches ? undefined : 'Original artwork changed or is unavailable',
        applied, changed: matches && !applied && !isCutoutTargetCurrent(row.target),
        reason: outcome?.reason ?? (outcome?.state === 'review' ? 'Review required' : undefined),
      };
    });
  }

  function batchSummary(owner) {
    const status = owner.attempt?.snapshot;
    const projected = batchRows(owner);
    const unique = new Map();
    const outstanding = [];
    for (const row of projected) {
      const pending = [];
      for (const item of row.items) {
        const key = item.key ?? JSON.stringify([row.tileId, item.modelId]);
        const active = item.state === 'queued' || item.state === 'running';
        if (!unique.has(key) || active) unique.set(key, item.state);
        if (active) pending.push(item.modelId);
      }
      if (pending.length) {
        const { target, input } = row.items[0];
        outstanding.push({ target, input, modelIds: pending });
      }
    }
    const states = [...unique.values()];
    const eta = outstanding.length ? queue.estimate({ intent: 'bulk', entries: outstanding }).estimatedSeconds : 0;
    const settled = Boolean(status?.done);
    const failed = states.filter(state => state === 'failed').length;
    return {
      rows: projected, settled, paused: Boolean(status?.paused), applying: owner.applying,
      cancelled: owner.cancelled, failed,
      canRetry: settled && !owner.cancelled && !owner.applying &&
        projected.some(row => !row.unavailable && row.items.some(item => item.state === 'failed')),
      total: states.length, done: states.filter(state => state !== 'queued' && state !== 'running').length,
      etaMs: Number.isFinite(eta) ? eta * 1000 : null,
      openCount: projected.filter(row => row.ready && !row.unavailable).length,
    };
  }

  function getSnapshot() {
    const draft = batch ? null : preflight();
    return {
      rows: [...rows.values()].map(row => {
        const card = describe(row);
        return { ...card, selected: Boolean(row.target) && selected.has(card.tileId) };
      }),
      modelIds: draft?.chosenModels ?? batch?.modelIds ?? [], policy: batch?.policy ?? policy,
      estimate: draft?.estimate ?? null, canStart: Boolean(draft && !draft.reason),
      reason: viewError || draft?.reason || '', batch: batch && batchSummary(batch),
    };
  }

  function publish() {
    if (!listeners.size || disposed) return;
    const snapshot = getSnapshot();
    for (const listener of listeners) listener(snapshot);
  }

  function subscribe(listener) {
    if (disposed) return () => {};
    listeners.add(listener);
    listener(getSnapshot());
    return () => listeners.delete(listener);
  }

  function refreshRows() {
    if (disposed) return;
    try {
      const listed = listCutoutTargets();
      rows = new Map(listed.map(row => [row.tileId ?? row.target.tileId, row]));
      loaded = true;
    } catch (error) {
      loaded = false;
      viewError = asReason(error, 'Unable to read the deck artwork.');
    }
    publish();
  }

  function deckChanged() {
    loaded = false;
    if (refreshScheduled || !(activeDialog || deckStrips || batch)) return;
    const current = project;
    refreshScheduled = true;
    queueMicrotask(() => {
      if (current !== project) return;
      refreshScheduled = false;
      if (!loaded) refreshRows();
    });
  }

  function clearDraft() {
    selected.clear();
    modelIds = null;
    policy = review;
    viewError = '';
  }

  async function open(invoker) {
    if (disposed) return;
    activeDialog = true;
    viewError = '';
    view?.open(invoker);
    refreshRows();
    await models.refresh();
  }

  function close() {
    activeDialog = false;
    if (!batch) clearDraft();
    publish();
  }

  function setSelected(tileId, checked) {
    if (batch || !rows.get(tileId)?.target) return;
    if (checked) selected.add(tileId);
    else selected.delete(tileId);
    publish();
  }

  function selectAll() {
    if (batch) return;
    for (const [tileId, row] of rows) if (row.target) selected.add(tileId);
    publish();
  }

  function clearSelection() {
    if (batch) return;
    selected.clear();
    publish();
  }

  function setModels(ids) {
    if (batch) return;
    modelIds = [...new Set(ids)];
    publish();
  }

  function setPolicy(next) {
    if (batch || !['review', 'auto'].includes(next.mode)) return;
    const choices = { ...review.choices, ...next.choices };
    if (!roles.every(role => ['skip', 'add', 'replace'].includes(choices[role]))) return;
    policy = Object.freeze({ mode: next.mode, preferredModelId: next.preferredModelId ?? null, choices: Object.freeze(choices) });
    publish();
  }

  async function finish(owner, snapshot) {
    if (owner.cancelled || owner.policy.mode !== 'auto') return;
    const preferred = new Map(snapshot.items.filter(item => item.modelId === owner.policy.preferredModelId)
      .map(item => [item.target.tileId, item]));
    const candidates = [];
    for (const { target } of owner.rows) {
      const item = preferred.get(target.tileId);
      if (!item) continue;
      if (item.state === 'ready') {
        // A retry can source identical pixels from a fresh binding. Apply keeps the approved binding.
        candidates.push({ target, maskId: item.result.rawMaskId, choices: owner.policy.choices });
      } else {
        owner.outcomes.set(target.tileId, { state: 'review', reason: 'Preferred model result unavailable' });
      }
    }
    if (!candidates.length) return;
    owner.applying = true;
    const { signal } = owner.abort;
    // The Cards owner waits for editors/exports and checks all targets in one commit.
    try {
      const outcomes = await applyCutoutBatch(candidates, { signal });
      if (batch !== owner) return;
      candidates.forEach(({ target }, index) => {
        const outcome = outcomes[index];
        if (!signal.aborted || outcome?.state === 'applied') {
          owner.outcomes.set(target.tileId, outcome ?? { state: 'review' });
        }
      });
    } catch (error) {
      if (batch !== owner || signal.aborted) return;
      const reason = asReason(error, 'Could not apply this batch');
      for (const { target } of candidates) owner.outcomes.set(target.tileId, { state: 'review', reason });
    } finally {
      owner.applying = false;
      publish();
    }
  }

  function submit(owner, request) {
    const id = queue.submit(request);
    owner.attempt?.unsubscribe();
    const attempt = { id, snapshot: null, unsubscribe: () => {} };
    owner.attempt = attempt;
    attempt.unsubscribe = queue.subscribe(id, snapshot => {
      if (disposed || batch !== owner || owner.attempt !== attempt) return;
      const wasDone = attempt.snapshot?.done;
      attempt.snapshot = snapshot;
      for (const item of snapshot.items) {
        const { tileId } = item.target;
        let items = owner.itemsByTile.get(tileId);
        if (!items) owner.itemsByTile.set(tileId, items = new Map());
        items.set(item.modelId, item);
      }
      if (snapshot.done && !wasDone) void finish(owner, snapshot);
      publish();
    });
    return id;
  }

  function start() {
    if (batch || disposed) return null;
    const { request, chosenRows, chosenModels, reason } = preflight();
    if (reason) {
      publish();
      return null;
    }
    const owner = {
      rows: chosenRows, modelIds: [...chosenModels], policy, attempt: null,
      itemsByTile: new Map(), outcomes: new Map(),
      abort: new AbortController(), applying: false, cancelled: false,
    };
    batch = owner;
    viewError = '';
    try {
      return submit(owner, request);
    } catch (error) {
      batch = null;
      viewError = asReason(error, 'Unable to start this batch.');
      publish();
      return null;
    }
  }

  function retryFailed() {
    if (!batch || !batchSummary(batch).canRetry) return null;
    const entries = [];
    for (const row of batchRows(batch)) {
      const failed = row.items.filter(item => item.state === 'failed');
      if (row.unavailable || !failed.length) continue;
      entries.push(entryFor(rows.get(row.tileId), failed.map(item => item.modelId)));
    }
    if (!entries.length) return null;
    const request = { intent: 'bulk', entries };
    try {
      const retryTiles = new Set(entries.map(({ target }) => target.tileId));
      const scope = scopeSummary(batch.rows.filter(row => retryTiles.has(row.target.tileId)), batch.policy);
      const { reason } = estimateWork(request, scope);
      if (reason) throw new Error(reason);
      viewError = '';
      return submit(batch, request);
    } catch (error) {
      viewError = asReason(error, 'Unable to retry this batch.');
      publish();
      return null;
    }
  }

  function cancel() {
    if (!batch || batch.cancelled) return;
    batch.cancelled = true;
    batch.abort.abort();
    const attempt = batch.attempt;
    if (attempt && !attempt.snapshot?.done) queue.cancel(attempt.id);
    publish();
  }

  function changePause(paused) {
    const attempt = batch?.attempt;
    if (!attempt || attempt.snapshot?.done || batch.cancelled) return;
    if (paused) queue.pause(attempt.id);
    else queue.resume(attempt.id);
  }

  function newBatch() {
    if (batch && (!batchSummary(batch).settled || batch.applying)) return;
    batch?.attempt?.unsubscribe();
    batch = null;
    clearDraft();
    publish();
    refreshRows();
  }

  async function resolveTarget(tileId, original) {
    const current = project;
    const target = bindCutoutTarget ? await bindCutoutTarget({ tileId }) : rows.get(tileId)?.target;
    if (disposed || current !== project || !target || (original && !sameOriginal(original, target.original))) return null;
    return target;
  }

  function filmstrip(owner = null) {
    const stripRows = () => {
      if (owner) return batchRows(owner);
      const inBatch = new Map(batch ? batchRows(batch).map(row => [row.tileId, row]) : []);
      return [...rows.values()].map(row => {
        const description = describe(row);
        const current = inBatch.get(description.tileId);
        if (current && !current.unavailable) return current;
        const saved = row.target && store.listResults?.(row.target.original).length;
        return saved ? { ...description, state: 'ready' } : description;
      });
    };
    return createFilmstrip({
      rows: stripRows(),
      subscribe(listener) {
        const update = () => listener({ rows: stripRows() });
        if (!owner) deckStrips++;
        const unsubscribe = subscribe(update);
        const unsubscribeResults = !owner && queue.subscribeResults?.(update);
        return () => {
          unsubscribe();
          if (!owner) deckStrips--;
          if (unsubscribeResults) unsubscribeResults();
        };
      },
      resolveTarget: tileId => resolveTarget(tileId, owner?.rows.find(row => row.target.tileId === tileId)?.target.original),
    });
  }

  function deckFilmstrip() {
    refreshRows();
    return filmstrip();
  }

  async function openResults(tileId, invoker) {
    const owner = batch;
    if (!owner || disposed) return false;
    const available = batchRows(owner).filter(item => !item.unavailable);
    const row = tileId ? available.find(item => item.tileId === tileId)
      : available.find(item => item.ready && !item.changed && !item.applied)
        ?? available.find(item => item.ready && !item.applied)
        ?? available.find(item => item.ready);
    if (!row) return false;
    const original = owner.rows.find(entry => entry.target.tileId === row.tileId).target.original;
    try {
      const target = await resolveTarget(row.tileId, original);
      if (disposed || batch !== owner) return false;
      if (!target) throw new Error('The card or its original artwork changed.');
      viewError = '';
      return (await openCardCutout(target, { invoker, anchor: row.canvas, entry: 'bulk', filmstrip: filmstrip(owner) })) !== false;
    } catch (error) {
      viewError = asReason(error, 'Could not open the selected result.');
      publish();
      return false;
    }
  }

  function projectChanged() {
    if (disposed) return;
    batch?.attempt?.unsubscribe();
    cancel();
    batch = null;
    project = {};
    rows = new Map();
    loaded = false;
    activeDialog = false;
    refreshScheduled = false;
    clearDraft();
    view?.close();
    publish();
  }

  function dispose() {
    if (disposed) return;
    disposed = true;
    cancel();
    batch?.attempt?.unsubscribe();
    unsubscribeModels();
    unsubscribeResults?.();
    listeners.clear();
    view?.destroy();
  }

  const controller = {
    open, close, getSnapshot, subscribe, setSelected, selectAll, clearSelection, setModels, setPolicy,
    start, pause: () => changePause(true), resume: () => changePause(false), cancel, retryFailed,
    newBatch, openResults, deckFilmstrip, deckChanged, projectChanged, dispose,
  };
  const unsubscribeModels = models.subscribe(publish);
  const unsubscribeResults = queue.subscribeResults?.(() => {
    if (activeDialog && !batch) publish();
  });
  if (host) view = mountBulkView({ host, controller, models });
  return controller;
}
