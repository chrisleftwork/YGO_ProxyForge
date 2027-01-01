import { createEditor } from './editor.js';
import { createComparisonViewer } from './comparison.js';
import { createEdgePreview, DEFAULT_SETTINGS } from './edges.js';
import { CUTOUT_MODEL_NAMES } from './models.js';
import { planeIdOf, resultKey } from '../project/cutout.js';

const MODELS = Object.entries(CUTOUT_MODEL_NAMES).map(([id, name]) => ({ id, name }));
const ALL = 'all-four';
const sameArea = (a, b) => a && b && a.kind === b.kind && a.maskId === b.maskId && a.framing === b.framing;
const areaLabel = area => area.kind === 'whole' ? 'Whole image'
  : area.framing === 'canvas' ? 'Region · original framing' : 'Region · enlarged';

// Fly the decoded original between the card and the actual fitted editor image.
// Let the browser composite the transform. Never read back the painted card.
function spiral(root, anchor, image, returning) {
  if (!anchor?.isConnected || !image || matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  const from = anchor.getBoundingClientRect();
  const to = root.querySelector('[data-ed=art]').getBoundingClientRect();
  if (!from.width || !from.height || !to.width || !to.height) return;
  const dx = from.x + from.width / 2 - to.x - to.width / 2;
  const dy = from.y + from.height / 2 - to.y - to.height / 2;
  const scale = Math.min(from.width / to.width, from.height / to.height);
  const ghost = document.createElement('canvas');
  const ratio = Math.min(1, root.clientWidth * devicePixelRatio / image.naturalWidth,
    root.clientHeight * devicePixelRatio / image.naturalHeight);
  ghost.width = Math.max(1, Math.round(image.naturalWidth * ratio));
  ghost.height = Math.max(1, Math.round(image.naturalHeight * ratio));
  ghost.getContext('2d').drawImage(image, 0, 0, ghost.width, ghost.height);
  ghost.setAttribute('aria-hidden', 'true');
  Object.assign(ghost.style, { position: 'fixed', left: to.x + 'px', top: to.y + 'px',
    width: to.width + 'px', height: to.height + 'px', pointerEvents: 'none', zIndex: 4 });
  root.append(ghost);
  const opts = { duration: 420, easing: 'cubic-bezier(.22,.66,.32,1)', direction: returning ? 'reverse' : 'normal' };
  const frames = Array.from({ length: 17 }, (_, i) => {
    const t = i / 16, a = Math.PI * (1 - t) * t;
    const x = (dx * Math.cos(a) - dy * Math.sin(a)) * (1 - t);
    const y = (dy * Math.cos(a) + dx * Math.sin(a)) * (1 - t);
    return { opacity: Math.min(1, (1 - t) * 7), transform: 'translate(' + x + 'px,' + y + 'px) rotate(' + (-360 * (1 - t)) +
      'deg) scale(' + (scale + (1 - scale) * t) + ')' };
  });
  const flight = ghost.animate(frames, opts);
  const fade = root.animate([{ opacity: 0 }, { opacity: 1, offset: .55 }, { opacity: 1 }], opts);
  function release() {
    ghost.remove();
    ghost.width = ghost.height = 0;
  }
  return { finished: flight.finished.catch(() => {}).finally(release),
    cancel() { flight.cancel(); fade.cancel(); release(); } };
}

export function mountCutoutStudio(root, hooks) {
  const { store, models, queue, exchange } = hooks;
  const $ = id => root.querySelector('#cutout-' + id);
  const comparison = $('comparison'), roles = $('roles');
  const desk = root.querySelector('.desk');
  const editor = createEditor($('editor'), { onChange: changed });
  const viewer = createComparisonViewer(comparison, { onChoose: choose });
  const worker = createEdgePreview({ onResult: adjusted, onError: edgeFailed });
  let opening = null, card = null, batch = null, busy = false;
  let frame = 0, generation = 0;

  for (const { id, name } of MODELS) $('model').add(new Option(name, id));
  const all = () => $('model').value === ALL;
  const read = async (id, signal) => id ? (await store.readPlane(id, { signal })).samples : null;
  const settings = () => ({ offset: +$('offset').value, blur: +$('blur').value });
  function message(text = '', error = false) {
    $('feedback').textContent = text;
    $('feedback').classList.toggle('error', error);
  }
  function fail(error) {
    const detail = error.message || 'Unable to finish this action.';
    message(detail, true);
    if (roles.open) $('review').textContent = detail;
    if (comparison.open) $('compareHelp').textContent = detail;
  }
  function lock(value) {
    busy = value;
    desk.inert = $('filmstrip').inert = value;
    for (const id of ['close', 'guide', 'models', 'confirm']) $(id).disabled = value;
    refresh();
  }
  async function exclusive(action) {
    if (busy || !opening) return false;
    if (batch) batch.auto = null;
    lock(true);
    try {
      await action();
      return true;
    } catch (error) {
      fail(error);
      return false;
    } finally {
      lock(false);
    }
  }

  // Plane identities belong to the immutable samples. Interactions never hash
  // the deck, serialize drafts or cross into the parent artwork editor.
  function intern(samples) {
    if (!samples) return null;
    const { width, height } = card.target.original;
    if (!card.ids.has(samples)) {
      const ids = card.ids;
      const pending = store.internPlane({ width, height, samples });
      ids.set(samples, pending);
      pending.catch(() => ids.delete(samples));
    }
    return card.ids.get(samples);
  }
  async function checkpoint() {
    if (!card || !card.dirty) return card?.draft ?? null;
    if (!hooks.isCutoutTargetCurrent(card.target)) throw Error('The card changed. Reopen the card to edit its new artwork.');
    const s = editor.state();
    const [maskId, acceptedMaskId, correctionsId, workingKeptId] = await Promise.all([
      intern(s.region), s.hasAccepted ? intern(s.accepted) : null,
      intern(s.pending?.corrections), intern(s.pending?.workingKept),
    ]);
    const draft = {
      region: s.region ? { kind: 'region', maskId, framing: $('layout').value } : { kind: 'whole' },
      acceptedMaskId, pending: s.pending ? { resultKey: card.active.key, correctionsId, workingKeptId } : null,
      edges: settings(), view: s.view, motion: s.motion, overlay: s.overlay,
    };
    if (!hooks.isCutoutTargetCurrent(card.target)) throw Error('The card changed before the draft could be saved.');
    store.saveDraft(card.target, draft);
    card.draft = draft;
    card.dirty = false;
    return draft;
  }

  async function load(target) {
    const original = target.original;
    const { signal } = opening.controller;
    const blob = await hooks.readCutoutOriginal(target, { signal });
    const image = new Image();
    image.src = URL.createObjectURL(blob);
    try { await image.decode(); } finally { URL.revokeObjectURL(image.src); }
    if (image.naturalWidth !== original.width || image.naturalHeight !== original.height) {
      throw Error('The artwork dimensions have changed. Reopen the card.');
    }
    const draft = store.loadDraft(target);
    const area = draft?.region ?? { kind: 'whole' };
    const p = draft?.pending;
    const active = p ? store.getResult(p.resultKey) : null;
    if (p && !active) throw Error('The saved preview is missing its prediction.');
    const [region, accepted, raw, corrections, workingKept] = await Promise.all([
      area.maskId, draft?.acceptedMaskId, active?.rawMaskId, p?.correctionsId, p?.workingKeptId,
    ].map(id => read(id, signal)));
    if (!hooks.isCutoutTargetCurrent(target)) throw Error('The card changed. Reopen Studio from the card.');
    store.retainOriginal(original, blob);
    const ids = new WeakMap();
    if (region) ids.set(region, Promise.resolve(area.maskId));
    if (accepted) ids.set(accepted, Promise.resolve(draft.acceptedMaskId));
    retireBatch();
    card = null;
    $('layout').value = area.framing ?? 'enlarge';
    $('model').value = ALL;
    $('name').textContent = target.name || '';
    $('dimensions').textContent = original.width + ' × ' + original.height + ' px';
    const pending = p ? { raw, corrections, workingKept, label: CUTOUT_MODEL_NAMES[active.pin.modelId] } : null;
    editor.load(image, { ...draft, region, accepted, pending });
    card = { target, image, ids, active, draft, dirty: false, results: store.listResults(original) };
    startBatch(region, area, draft?.edges);
    if (active) {
      batch.results.set(active.pin.modelId, active);
      batch.raw.set(active.pin.modelId, raw);
      updateEdges();
    }
    opening.strip?.update(target);
    desk.scrollTop = 0;
    refresh();
  }

  function selectTarget(target) {
    return exclusive(async () => {
      editor.cancelGesture();
      await checkpoint();
      await load(target);
    });
  }

  async function open({ target, invoker, anchor, filmstrip }) {
    if (opening) return false;
    opening = { invoker, anchor, controller: new AbortController() };
    root.style.opacity = '0';
    root.showModal();
    editor.setCovered(false);
    const loaded = await exclusive(async () => {
      message('Opening original artwork…');
      opening.offModels = models.subscribe(refresh);
      opening.offResults = queue.subscribeResults(receive);
      models.refresh().catch(() => {});
      // Establish the final stage bounds before the editor fits the image.
      opening.strip = filmstrip?.mount($('filmstrip'), { target, selectTarget });
      await load(target);
      opening.animation = spiral(root, anchor, card.image, false);
    });
    root.style.removeProperty('opacity');
    return loaded;
  }

  async function leave() {
    opening.controller.abort();
    opening.offModels?.();
    opening.offResults?.();
    opening.animation?.cancel();
    retireBatch();
    editor.setCovered(true);
    await spiral(root, opening.anchor, card?.image, true)?.finished;
    opening.strip?.destroy();
    const { invoker } = opening;
    opening = card = null;
    editor.clear();
    root.close();
    if (invoker?.isConnected) invoker.focus({ preventScroll: true });
  }
  function close() {
    return exclusive(async () => {
      editor.cancelGesture();
      if (card && !hooks.isCutoutTargetCurrent(card.target)) {
        if (card.dirty && !confirm('The original card changed. Close without saving your new edits?')) return;
        await leave();
        return;
      }
      await checkpoint();
      await leave();
    });
  }

  function retireBatch(superseded = false) {
    batch?.unsubscribe?.();
    // Only this interactive requester lost its input. Other cards and bulk
    // consumers may still need the same in-flight prediction.
    const job = batch?.job;
    if (job && !job.done && (superseded || job.paused)) queue.cancel(job.requestId);
    batch = null;
    worker.invalidate();
    generation = 0;
    cancelAnimationFrame(frame);
    frame = 0;
    editor.setEdgePending(false);
  }

  // One batch is bound to this opening's source, exact area and framing.
  // Slider changes and strokes on the pending mask leave that identity intact.
  function startBatch(region, area, edges = DEFAULT_SETTINGS, superseded = true) {
    retireBatch(superseded);
    message();
    $('offset').value = edges.offset;
    $('blur').value = edges.blur;
    batch = { area, region, results: new Map(), raw: new Map(), masks: new Map(),
      loading: new Set(), errors: new Map(), auto: null, job: null };
    indexResults();
    if (!area && region && card.areas.some(a => a.kind === 'region')) {
      const current = batch;
      const { width, height } = card.target.original;
      planeIdOf({ width, height, samples: region }).then(maskId => {
        if (current !== batch || current.area) return;
        current.area = { kind: 'region', maskId, framing: $('layout').value };
        indexResults();
        refresh();
      }).catch(error => { if (current === batch) fail(error); });
    }
  }

  function indexResults() {
    const areas = new Map();
    for (const result of card.results) {
      const area = result.input.region;
      areas.set(area.kind === 'whole' ? 'whole' : area.maskId + '/' + area.framing, area);
      const id = result.pin.modelId;
      if (!sameArea(batch.area, area) || batch.results.has(id)) continue;
      const item = batch.job?.items.find(i => i.modelId === id);
      if (!item || item.key === result.key) batch.results.set(id, result);
    }
    card.areas = [...areas.values()];
    $('saved').replaceChildren(new Option('Restore an earlier area…', ''));
    card.areas.forEach((area, i) => {
      if (!sameArea(area, batch.area)) $('saved').add(new Option((i + 1) + ' · ' + areaLabel(area), String(i)));
    });
    $('passes').hidden = $('saved').length === 1;
  }

  function changed(s) {
    if (!card) return;
    card.dirty = true;
    if (batch.region !== s.region) {
      // Accept clears the region as part of committing the preview. Let its
      // remaining predictions finish. A new user-drawn input replaces the run.
      const accepted = card.active && !s.pending && !s.region;
      startBatch(s.region, s.region ? null : { kind: 'whole' }, DEFAULT_SETTINGS, !accepted);
    }
    if (!s.pending) card.active = null;
    if (s.editingKept) batch.auto = null;
    refresh();
  }

  function available({ graphs, runtime } = models.getSnapshot()) {
    return new Map(graphs.filter(g => runtime.available && g.state === 'ready').map(g => [g.pin.modelId, g.pin]));
  }

  // Older imported predictions remain viewable offline. Only the matching
  // graph and recipe count as a hit for a new run of an installed model.
  function savedForRun(id, ready) {
    const saved = batch.results.get(id);
    if (!ready.has(id)) return !!saved;
    if (!batch.area) return false;
    const input = { original: card.target.original, region: batch.area };
    return !!store.getResult(resultKey(input, ready.get(id)));
  }

  function refresh() {
    if (!card || !batch) {
      $('exchange').disabled = $('apply').disabled = $('run').disabled = true;
      return;
    }
    const inventory = models.getSnapshot();
    const s = editor.state(), ready = available(inventory), selected = $('model').value;
    const running = batch.job && !batch.job.done;
    const locked = busy || !!s.pending;
    const has = id => batch.results.has(id);
    const usable = id => ready.has(id) || has(id);
    const cached = all() ? batch.results.size > 0 && [...ready.keys()].every(id => savedForRun(id, ready))
      : savedForRun(selected, ready);
    const runnable = all() ? MODELS.some(m => usable(m.id)) : usable(selected);
    const adjusting = generation || frame;
    for (const option of $('model').options) {
      if (option.value === ALL) continue;
      const id = option.value;
      const label = CUTOUT_MODEL_NAMES[id] + (has(id) ? ' · saved' : ready.has(id) ? ''
        : inventory.checking ? ' · checking…' : ' · unavailable');
      if (option.text !== label) option.text = label;
      option.disabled = !usable(id);
    }
    $('model').disabled = $('layout').disabled = $('saved').disabled = locked;
    $('framing').hidden = !s.region;
    $('scope').textContent = s.regionEmpty ? 'Empty region' : s.region ? 'Selected region' : 'Whole image';
    $('timing').textContent = s.pending ? 'Preview' : running ? 'Processing' : cached ? 'Cached'
      : inventory.checking ? 'Checking' : 'Run';
    $('run').disabled = locked || s.regionEmpty || s.editingKept || !runnable || (running && !cached);
    $('run').textContent = s.pending ? 'Preview pending' : s.regionEmpty ? 'Draw a region first'
      : cached ? (all() ? 'Open saved results' : 'Open saved preview') : running ? 'Processing…'
      : inventory.checking ? 'Checking models…'
      : all() ? (ready.size === 4 ? 'Run all four models' : 'Run available models')
      : s.region ? 'Run on selected region' : 'Run on whole image';
    $('runHelp').textContent = s.pending ? 'Previewing ' + s.label + '. Accept keeps this pass. Reject restores your previous selection.'
      : s.editingKept ? 'Choose Whole or Region to start another pass.'
      : s.regionEmpty ? 'Draw on the original or choose Whole to use every pixel.'
      : inventory.checking ? 'Checking models… You can still draw a region, keep it as drawn or open saved results.'
      : !runnable ? 'Open Models to install a model, import saved results, or draw a region and choose Keep as drawn.'
      : cached ? 'Reopen the saved prediction without running the model again.'
      : (all() ? ready.size + ' of 4 models ready. ' : '') +
        (s.region ? 'Only selected pixels reach the model.' : 'Draw on the original to isolate a region.');
    $('job').hidden = !running;
    $('pause').textContent = batch.job?.paused ? 'Resume' : 'Pause';
    $('pause').disabled = !batch.job?.counts.queued;
    $('compare').disabled = busy || !(batch.results.size || running);
    $('apply').disabled = locked || !s.hasAccepted;
    $('apply').title = s.pending ? 'Accept or reject the preview first.' : !s.hasAccepted ? 'Keep a selection first.' : '';
    $('exchange').disabled = busy;
    const { offset, blur } = settings();
    const disabled = busy || !batch.results.size;
    $('offset').disabled = $('blur').disabled = disabled;
    $('reset').disabled = disabled || (!offset && !blur);
    for (const [key, value] of Object.entries({ offset, blur })) {
      root.querySelector('output[for="cutout-' + key + '"]').value =
        (key === 'offset' && value > 0 ? '+' : '') + value + ' px';
    }
    $('version').textContent = adjusting ? 'Updating…' : (offset || blur ? 'Adjusted' : 'Automatic defaults') +
      (s.manual ? ' + edited' : '');
    $('version').classList.toggle('changed', !!(offset || blur || s.manual));
    $('edgeHelp').textContent = batch.results.size ? 'Adjust all saved predictions together. Brush edits stay with your preview.'
      : 'Start with a prediction to adjust its edges.';
    if (comparison.open) {
      $('compareHelp').textContent = batch.edgeError || (s.pending ? 'Accept or reject the active preview before choosing another.'
        : s.editingKept ? 'Choose Whole or Region before opening a preview.'
        : areaLabel(batch.area) + ' · Adjust edges together, then choose a result.');
      for (const { id } of MODELS) {
        const item = batch.job?.items.find(i => i.modelId === id);
        const error = batch.errors.get(id) || item?.error;
        const status = has(id) ? 'Preparing preview…' : item?.state ||
          (ready.has(id) ? 'Not run yet' : inventory.checking ? 'Checking models…' : 'Model unavailable');
        viewer.update(id, {
          selectable: !locked && !s.editingKept && !adjusting && batch.masks.has(id),
          ...(!batch.masks.has(id) && { status, error }),
        });
      }
    }
  }

  $('model').onchange = () => { batch.auto = null; message(); refresh(); };
  $('layout').onchange = () => {
    card.dirty = true;
    startBatch(batch.region, null);
    refresh();
  };
  $('saved').onchange = () => {
    const index = $('saved').value;
    $('saved').value = '';
    if (!index) return;
    const area = card.areas[Number(index)];
    if (batch.region && !confirm('Restore this area and framing? Your drawn region will be replaced. Kept pixels stay unchanged.')) return;
    exclusive(async () => {
      const region = await read(area.maskId, opening.controller.signal);
      $('layout').value = area.framing ?? 'enlarge';
      if (region) card.ids.set(region, Promise.resolve(area.maskId));
      editor.select(region);
      startBatch(region, area);
      compare();
    });
  };

  function receive(result) {
    if (!card || !batch || result.input.original.attachmentId !== card.target.original.attachmentId) return;
    if (card.results.some(row => row.key === result.key)) return;
    card.results.push(result);
    indexResults();
    if (sameArea(batch.area, result.input.region)) {
      const id = result.pin.modelId;
      if (comparison.open || batch.auto === id) hydrate(id);
    }
    refresh();
  }

  async function hydrate(id) {
    const current = batch, result = current.results.get(id);
    if (!result || current.loading.has(id)) return;
    if (current.masks.has(id)) return present(id);
    current.errors.delete(id);
    if (!current.raw.has(id)) {
      current.loading.add(id);
      try {
        const raw = await read(result.rawMaskId, opening.controller.signal);
        if (current !== batch) return;
        current.raw.set(id, raw);
      } catch (error) {
        if (current !== batch) return;
        current.errors.set(id, error.message);
        fail(error);
        refresh();
        return;
      } finally { current.loading.delete(id); }
    }
    updateEdges();
  }

  function run() {
    const current = batch;
    exclusive(async () => {
      const { target } = card;
      if (batch.region) {
        const maskId = await intern(batch.region);
        batch.area = { kind: 'region', maskId, framing: $('layout').value };
        indexResults();
      }
      const selected = $('model').value;
      const ready = available();
      const ids = all() ? [...ready.keys()] : [selected];
      const modelIds = ids.filter(id => !savedForRun(id, ready));
      const input = { original: target.original, region: batch.area };
      for (const id of ids) {
        if (!ready.has(id) || !batch.results.has(id)) continue;
        const key = resultKey(input, ready.get(id));
        if (batch.results.get(id).key === key) continue;
        batch.raw.delete(id);
        batch.masks.delete(id);
        const saved = store.getResult(key);
        if (saved) batch.results.set(id, saved);
        else batch.results.delete(id);
      }
      batch.auto = all() ? null : selected;
      if (modelIds.length) {
        batch.unsubscribe?.();
        const args = { intent: 'interactive', entries: [{ target, input, modelIds }] };
        const seconds = Math.ceil(queue.estimate(args).estimatedSeconds);
        const request = queue.submit(args);
        batch.unsubscribe = queue.subscribe(request, snapshot => {
          if (batch !== current) return;
          batch.job = snapshot;
          const { ready, total, failed } = snapshot.counts;
          const failure = snapshot.items.find(i => i.state === 'failed');
          const progress = (snapshot.paused ? 'Paused · ' : '') + ready + '/' + total + ' ready';
          const estimate = !snapshot.done && seconds ? ' · Estimated total ' + seconds + ' s' : '';
          const retry = failed ? ' · ' + (failure.error || 'Model failed.') + ' Run again to retry missing results.' : '';
          const paused = snapshot.paused ? ' Leaving stops remaining jobs. Completed results stay saved.' : '';
          message(progress + estimate + retry + paused, !!failed);
          for (const item of snapshot.items) {
            if (item.result && !batch.results.has(item.modelId)) receive(item.result);
          }
          refresh();
        });
      }
      if (all()) compare();
      else if (batch.results.has(selected)) await hydrate(selected);
    });
  }
  $('run').onclick = run;
  $('pause').onclick = () => batch.job.paused ? queue.resume(batch.job.requestId) : queue.pause(batch.job.requestId);
  $('cancel').onclick = () => { batch.auto = null; queue.cancel(batch.job.requestId); };

  function present(id) {
    const mask = batch.masks.get(id);
    if (comparison.open) viewer.update(id, { mask });
    if (card.active?.pin.modelId === id) editor.adjust(mask);
    if (batch.auto === id && !comparison.open) choose(id);
  }

  function choose(id) {
    const s = editor.state();
    if (s.pending || s.editingKept || generation || frame || !batch.masks.has(id)) return;
    batch.auto = null;
    if (comparison.open) comparison.close();
    card.active = batch.results.get(id);
    editor.preview(batch.raw.get(id), CUTOUT_MODEL_NAMES[id], batch.masks.get(id));
    if (matchMedia('(max-width:850px), (max-height:520px)').matches) desk.scrollTop = 0;
  }

  function adjusted({ generation: done, entries }) {
    if (!batch || done !== generation) return;
    generation = 0;
    for (const { id, mask } of entries) batch.masks.set(id, mask);
    for (const { id } of entries) present(id);
    editor.setEdgePending(false);
    if (comparison.open && refs.open) references();
    refresh();
  }
  function edgeFailed(error, failed) {
    if (!batch || failed !== generation) return;
    generation = 0;
    batch.edgeError = error.message + ' Reset edges to continue.';
    message(batch.edgeError, true);
    refresh();
  }
  function updateEdges() {
    if (frame) return;
    frame = requestAnimationFrame(() => {
      frame = 0;
      const entries = [];
      for (const [id, raw] of batch.raw) {
        if (!batch.masks.has(id)) entries.push({ id, raw });
      }
      const { width, height } = card.target.original;
      const edges = settings();
      if (entries.length && (edges.offset || edges.blur)) {
        generation = worker.request({ width, height, settings: edges, region: batch.region, entries });
      } else {
        if (generation) worker.invalidate();
        generation = 0;
        adjusted({ generation, entries: entries.map(({ id, raw }) => ({ id, mask: raw })) });
      }
      refresh();
    });
    editor.setEdgePending(true);
    refresh();
  }

  function changeEdges() {
    card.dirty = true;
    batch.masks.clear();
    if (batch.edgeError) message();
    batch.edgeError = null;
    // A previous worker may finish before this animation frame runs.
    generation = 0;
    updateEdges();
  }
  $('offset').oninput = $('blur').oninput = changeEdges;
  $('reset').onclick = () => {
    $('offset').value = $('blur').value = 0;
    changeEdges();
  };

  // Reference proofs are display-only and bounded to the popover's size.
  const refs = comparison.querySelector('#cvReferences');
  function references() {
    const panel = $('comparisonExtra');
    panel.replaceChildren();
    if (!refs.open || !card) return;
    const s = editor.state();
    const proof = (mask, caption) => {
      const canvas = document.createElement('canvas');
      const scale = Math.min(1, 720 / Math.max(s.width, s.height));
      const w = canvas.width = Math.max(1, Math.round(s.width * scale));
      const h = canvas.height = Math.max(1, Math.round(s.height * scale));
      const ctx = canvas.getContext('2d');
      if (mask) {
        const pixels = ctx.createImageData(w, h);
        for (let y = 0; y < h; y++) {
          const row = Math.floor((y + .5) * s.height / h) * s.width;
          for (let x = 0; x < w; x++) {
            pixels.data[(y * w + x) * 4 + 3] = mask[row + Math.floor((x + .5) * s.width / w)];
          }
        }
        ctx.putImageData(pixels, 0, 0);
        ctx.globalCompositeOperation = 'source-in';
      }
      ctx.drawImage(card.image, 0, 0, w, h);
      const figure = document.createElement('figure');
      const label = document.createElement('figcaption');
      label.textContent = caption;
      figure.append(canvas, label);
      panel.append(figure);
    };
    if (s.pending) proof(s.draft, 'Preview · ' + s.label);
    if (s.hasAccepted || s.keptEdited) proof(s.workingKept, s.keptEdited ? 'Kept · pending edits' : 'Kept selection');
    if (!panel.children.length) proof(null, 'Original artwork');
  }
  refs.ontoggle = references;

  function compare() {
    batch.auto = null;
    $('comparisonEdgeSlot').append($('edgeControls'));
    $('comparisonEdgeSlot').hidden = false;
    $('compareHelp').after($('job'), $('feedback'));
    editor.setCovered(true);
    comparison.showModal();
    viewer.open(card.image, batch.region, MODELS);
    for (const id of batch.results.keys()) hydrate(id);
    refresh();
  }
  $('compare').onclick = compare;
  comparison.onclose = () => {
    if (comparison.open) return;
    viewer.close();
    $('edgesHome').append($('edgeControls'));
    $('run').after($('job'), $('runHelp'), $('feedback'));
    $('comparisonEdgeSlot').hidden = true;
    $('comparisonExtra').replaceChildren();
    editor.setCovered(false);
    refresh();
  };

  $('exchange').onclick = () => exclusive(async () => {
    editor.setCovered(true);
    try {
      const draft = await checkpoint();
      if (await exchange.open({ host: root, target: card.target, draft, signal: opening.controller.signal })) {
        await load(card.target);
      }
    } finally { editor.setCovered(false); }
  }).finally(() => { if (root.open) $('exchange').focus({ preventScroll: true }); });

  const choices = () => ({ foreground: $('foreground').value, background: $('background').value });
  function describeRoles() {
    const { foreground, background } = choices();
    $('confirm').disabled = busy || (foreground === 'skip' && background === 'skip');
    $('placement').textContent = foreground !== 'skip'
      ? 'Foreground enables Extended Art (overframe) and keeps the original placement. ' +
        (background === 'skip' ? 'The background slot stays unchanged.' : 'The background has a transparent opening under the selection.')
      : background !== 'skip' ? 'Only the background changes. The existing foreground or inherited original stays above it.'
      : 'Choose at least one layer. Your original artwork is retained.';
  }
  $('foreground').onchange = $('background').onchange = describeRoles;
  $('apply').onclick = () => {
    if (exchange?.local?.() === false) {
      return message('Open ProxyForge locally to apply layers. No models are required.', true);
    }
    const scope = hooks.getCutoutScope(card.target);
    if (!scope) return message('The card has changed. Reopen Studio from the card.', true);
    $('affected').textContent = 'This edit affects ' + scope.copies +
      (scope.copies === 1 ? ' copy' : ' copies') + ' across ' + scope.tiles + (scope.tiles === 1 ? ' tile.' : ' tiles.');
    for (const role of ['foreground', 'background']) {
      const action = scope[role] ? new Option('Replace existing layer', 'replace') : new Option('Add to empty slot', 'add');
      $(role).replaceChildren(new Option('Skip', 'skip'), action);
      $(role).disabled = !scope.canApply;
      if (scope.canApply && role === 'foreground' && !scope[role]) action.selected = true;
    }
    describeRoles();
    if (scope.canApply) {
      $('affected').textContent += ' Review the layers in Edit before saving.';
      $('review').textContent = '';
    } else {
      $('placement').textContent = 'These linked cards use different artwork. Applying here would change them together.';
      $('review').textContent = 'Close Studio to keep your draft. In Cards, use ✂ Split on this card, then open Studio from Edit to apply to that copy.';
    }
    editor.setCovered(true);
    roles.showModal();
  };
  roles.oncancel = event => { if (busy) event.preventDefault(); };
  $('confirm').onclick = () => exclusive(async () => {
    roles.inert = true;
    try {
      const { acceptedMaskId } = await checkpoint();
      const outcome = await hooks.applyCardCutout({ target: card.target, choices: choices(), maskId: acceptedMaskId },
        { signal: opening.controller.signal });
      if (outcome.state === 'review') {
        $('review').textContent = outcome.reason || 'Review the selected card before applying.';
        return;
      }
      roles.close();
      await leave();
    } finally { roles.inert = false; }
  });

  for (const button of root.querySelectorAll('[data-close]')) {
    button.onclick = () => button.closest('dialog').close();
  }
  $('guide').onclick = () => {
    editor.setCovered(true);
    $('help').showModal();
  };
  $('help').onclose = roles.onclose = () => editor.setCovered(false);
  $('models').onclick = () => {
    models.open($('models'));
    const modal = document.getElementById('cutout-models-dialog');
    if (modal?.open) {
      editor.setCovered(true);
      modal.addEventListener('close', () => editor.setCovered(false), { once: true });
    }
  };
  $('close').onclick = close;
  // A repeated Escape can force a native close during load or checkpoint.
  // Only leave() releases the session, after its edits are safe.
  root.addEventListener('close', event => {
    if (event.target === root && opening && !root.open) root.showModal();
  }, true);
  root.oncancel = event => {
    if (event.target !== root) return;
    event.preventDefault();
    if (!editor.cancelGesture()) close();
  };
  return { open, selectTarget, close };
}
