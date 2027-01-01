/** Project-scoped demand. Only the project store retains completed masks. */
import { resultKey } from '../project/cutout.js';

const API = '/api/cutout/v1/';
const PREFETCH = 'gprx_cutout_prefetch';
const THREADS = 'gprx_cutout_threads';
const HISTORY = 'gprx_cutout_times_v1';
class InferenceBusy extends Error {}
// Approximate CPU seconds (graph open, run) from the six regional trials per graph.
const seeds = new Map([
  ['birefnet-full-fp16', [0.8, 21.3]], ['birefnet-lite-fp32', [0.2, 5.5]],
  ['toonout-fp16', [2, 15.1]], ['toonout-fp32', [1.8, 14.5]],
]);

function load(key) {
  try { return JSON.parse(globalThis.localStorage?.getItem(key) ?? 'null'); }
  catch { return null; }
}

function save(key, value) {
  try { globalThis.localStorage?.setItem(key, JSON.stringify(value)); }
  catch { /* Private browsing can keep preferences and timing history in memory. */ }
}

function estimates() {
  const history = new Map();
  const stored = load(HISTORY);
  for (const id of seeds.keys()) {
    const pair = stored?.[id];
    if (Array.isArray(pair) && pair.length === 2 && pair.every(n => Number.isFinite(n) && n > 0)) {
      history.set(id, pair);
    }
  }
  return {
    seconds(id, warm) {
      const [open, run] = history.get(id) ?? seeds.get(id) ?? [1, 15];
      return run + (warm ? 0 : open);
    },
    observe(id, timing) {
      const { loadMs, runMs } = timing ?? {};
      if (!(Number.isFinite(runMs) && runMs > 0 && Number.isFinite(loadMs) && loadMs >= 0)) return;
      const previous = history.get(id);
      const update = (index, ms) => previous ? previous[index] * 0.75 + ms / 4000 : ms / 1000;
      // A reused session contributes a run observation only.
      const open = loadMs ? update(0, loadMs) : previous?.[0] ?? seeds.get(id)?.[0] ?? 1;
      history.set(id, [open, update(1, runMs)]);
      save(HISTORY, Object.fromEntries(history));
    },
  };
}

function notify(listeners, value) {
  for (const fn of [...listeners]) {
    try { fn(value); }
    catch (error) { console.error('CutOut subscriber failed', error); }
  }
}

function snapshot(request) {
  const counts = { queued: 0, running: 0, ready: 0, cancelled: 0, failed: 0, total: request.items.length };
  const items = request.items.map(item => {
    counts[item.state]++;
    return { ...item };
  });
  const done = counts.queued + counts.running === 0;
  return { requestId: request.id, intent: request.intent, paused: request.paused && !done, done, counts, items };
}

// A transition can affect several items in one request (e.g. the same artwork on 3 tiles).
function changed(request) {
  if (request.notifying || !request.listeners.size) return;
  request.notifying = true;
  queueMicrotask(() => {
    request.notifying = false;
    if (request.listeners.size) notify(request.listeners, snapshot(request));
  });
}

export function createCutoutQueue({ models, store, readOriginal, fetchImpl = globalThis.fetch }) {
  const requests = new WeakMap();
  const jobs = new Map();
  const active = new Set();
  const lifetime = new AbortController();
  const results = new Set();
  const times = estimates();
  let prefetch = load(PREFETCH) !== false;
  let order = 0, slots = 1, lastModel = null;
  let disposed = false, scheduled = false, changingCapacity = false, drained;
  let retryTimer = null;
  let firstCapacity = true, restoring = null;

  async function local(route, options) {
    const host = globalThis.location?.hostname;
    if (host && !['localhost', '127.0.0.1', '[::1]'].includes(host)) {
      throw new Error('Open the local ProxyForge app to use inference.');
    }
    const response = await fetchImpl(API + route, {
      mode: 'same-origin', redirect: 'error', cache: 'no-store', ...options,
    });
    if (!response.ok) {
      const body = await response.json().catch(() => null);
      if (route === 'run' && response.status === 409 && body?.detail?.code === 'busy') {
        throw new InferenceBusy(body.detail.message);
      }
      const error = new Error(body?.detail?.message || `Local CutOut service returned HTTP ${response.status}.`);
      error.status = response.status;
      throw error;
    }
    return response;
  }

  async function capabilities() {
    return (await local('capabilities', { method: 'GET' })).json();
  }

  // Settings and the first run share one restore. Later reads follow the server,
  // including changes made by another tab.
  function restoreThreads() {
    if (!firstCapacity) return restoring;
    firstCapacity = false;
    const saved = load(THREADS);
    if (!Number.isSafeInteger(saved) || saved < 1) return null;
    restoring = capabilities().then(async ({ capacity, runtime }) => {
      if (disposed || changingCapacity || runtime?.available === false || capacity?.slots !== 1 ||
          load(THREADS) !== saved) return capacity;
      const inferenceThreads = Math.min(saved, capacity.visibleLogicalCPUs);
      if (inferenceThreads === capacity.inferenceThreads) return capacity;
      try { return await setCapacity({ slots: 1, inferenceThreads }); }
      catch (error) {
        if (error.status === 400 && load(THREADS) === saved) save(THREADS, null);
        return capacity;
      }
    }).finally(() => {
      restoring = null;
      schedule();
    });
    return restoring;
  }

  function getCapacity() {
    return restoreThreads() ?? capabilities().then(({ capacity }) => capacity);
  }

  async function setCapacity({ slots: requested, inferenceThreads }) {
    if (changingCapacity) throw new Error('A CPU settings change is already pending.');
    firstCapacity = false;
    changingCapacity = true;
    try {
      // Also drain local source preparation, which the server cannot see yet.
      if (active.size) await new Promise(resolve => { drained = resolve; });
      if (disposed) throw new Error('Studio closed.');
      const response = await local('capacity', {
        method: 'PUT', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ slots: requested, inferenceThreads }),
      });
      const capacity = await response.json();
      save(THREADS, capacity.inferenceThreads);
      slots = capacity.slots;
      lastModel = null;
      return capacity;
    } finally {
      changingCapacity = false;
      schedule();
    }
  }

  function plan({ intent, entries }) {
    if (intent !== 'bulk' && intent !== 'interactive') throw new TypeError('Unknown CutOut intent.');
    const { graphs, runtime } = models.getSnapshot();
    const planned = [];
    for (const { target, input, modelIds } of entries) {
      const { original, region } = input;
      if (original.attachmentId !== target.original.attachmentId || original.width !== target.original.width ||
          original.height !== target.original.height) throw new Error('The original artwork changed.');
      const source = Object.freeze({
        original: Object.freeze({ ...original }), region: Object.freeze({ ...region }),
      });
      const ids = new Set(modelIds);
      function add(modelId, extra) {
        const graph = graphs.find(g => g.pin.modelId === modelId);
        // The static app has no inventory. An archived pin still identifies an exact result.
        const pin = graph?.pin ?? store.listResults(original).find(result =>
          result.pin.modelId === modelId && resultKey(source, result.pin) === result.key)?.pin;
        const key = pin ? resultKey(source, pin) : null;
        const result = key && store.getResult(key);
        const ready = runtime.available && graph?.state === 'ready';
        const item = { target, input: source, modelId, key, cached: Boolean(result), draining: false, prefetch: extra };
        if (result) Object.assign(item, { state: 'ready', result });
        else if (ready || jobs.has(key)) item.state = 'queued';
        else Object.assign(item, { state: 'failed', error: 'Model or local inference runtime unavailable.' });
        planned.push({ item, pin });
        return item;
      }
      const explicit = [...ids].map(id => add(id, false));
      if (intent === 'interactive' && prefetch && explicit.some(item => item.state === 'queued')) {
        for (const { pin, state } of graphs) {
          if (state === 'ready' && !ids.has(pin.modelId)) add(pin.modelId, true);
        }
      }
    }
    return planned;
  }

  function estimate(args) {
    const missing = new Map();
    let hits = 0, unavailable = 0, joined = 0, estimatedSeconds = 0;
    let previous = lastModel;
    for (const { item } of plan(args)) {
      if (item.cached) hits++;
      else if (item.state === 'failed') unavailable++;
      else if (!missing.has(item.key)) {
        missing.set(item.key, item.input);
        if (jobs.has(item.key)) joined++;
        estimatedSeconds += times.seconds(item.modelId, previous === item.modelId);
        previous = item.modelId;
      }
    }
    return { hits, unavailable, joined, uniqueMisses: missing.size, missingInputs: [...missing.values()], estimatedSeconds };
  }

  // Lease the original while the card binding is current. Even a paused job may
  // be cancelled without awaiting its lease, so observe read failures immediately.
  async function captureOriginal(target) {
    try { return { blob: await readOriginal(target, { signal: lifetime.signal }) }; }
    catch (error) { return { error }; }
  }

  function submit(args) {
    if (disposed) throw new Error('Studio closed.');
    const planned = plan(args);
    const request = { id: Object.freeze({}), intent: args.intent, paused: false, listeners: new Set(),
      items: planned.map(entry => entry.item) };
    requests.set(request.id, request);
    const originals = new Map();
    for (const { item, pin } of planned) {
      if (item.state !== 'queued') continue;
      let job = jobs.get(item.key);
      if (!job) {
        const id = item.input.original.attachmentId;
        if (!originals.has(id)) originals.set(id, captureOriginal(item.target));
        job = { key: item.key, pin: Object.freeze({ ...pin }), demands: new Map(), source: originals.get(id) };
        jobs.set(job.key, job);
      }
      if (active.has(job)) item.state = 'running';
      const priority = item.prefetch ? 2 : args.intent === 'bulk' ? 1 : 0;
      job.demands.set(item, { request, priority, order: order++ });
    }
    schedule();
    return request.id;
  }

  function schedule() {
    if (scheduled || disposed || changingCapacity || restoring || retryTimer !== null || active.size >= slots) return;
    scheduled = true;
    queueMicrotask(() => {
      scheduled = false;
      while (!disposed && !changingCapacity && retryTimer === null && active.size < slots) {
        // Rank the individual requesters. A paused interactive request cannot promote a bulk job.
        let next;
        for (const job of jobs.values()) {
          if (active.has(job)) continue;
          for (const [item, { request, priority, order }] of job.demands) {
            if (request.paused) continue;
            if (!next || priority < next.priority || (priority === next.priority && order < next.order)) {
              next = { job, item, priority, order };
            }
          }
        }
        if (!next) break;
        const pending = restoreThreads();
        if (pending) {
          // A failed settings read must not block an otherwise runnable model.
          pending.catch(() => {});
          break;
        }
        run(next.job, next.item);
      }
    });
  }

  async function infer(job, leader, isCurrent) {
    const { input } = leader;
    const { original, region } = input;
    const { width, height } = original;
    const { pin } = job;
    const attemptId = crypto.randomUUID();
    const captured = await job.source;
    if (!isCurrent()) return null;
    if ('error' in captured) throw captured.error;
    const source = captured.blob;
    const body = new FormData();
    body.append('meta', JSON.stringify({ attemptId, original, region, pin }));
    body.append('original', source, 'original');
    if (region.kind === 'region') {
      const plane = await store.readPlane(region.maskId, { signal: lifetime.signal });
      if (!isCurrent()) return null;
      if (plane.width !== width || plane.height !== height) throw new Error('Selection size changed.');
      body.append('coverage', new Blob([plane.samples]), 'coverage');
    }
    // The native slot stays occupied until this response drains, even without live demand.
    const response = await local('run', { method: 'POST', body });
    const samples = new Uint8Array(await response.arrayBuffer());
    if (!isCurrent()) return null;
    const header = JSON.parse(response.headers.get('X-Cutout-Result'));
    if (header?.attemptId !== attemptId || header.width !== width || header.height !== height ||
        header.recipeVersion !== pin.recipeVersion || samples.length !== width * height ||
        !header.provenance || response.headers.get('content-type')?.split(';')[0] !== 'application/octet-stream') {
      throw new Error('Invalid CutOut prediction response.');
    }
    lastModel = pin.modelId;
    times.observe(pin.modelId, header.timing);
    return store.publishResult({
      key: job.key, input, pin, rawMaskId: null, provenance: header.provenance,
    }, { width, height, samples }, { isCurrent, originalBytes: source });
  }

  async function run(job, leader) {
    active.add(job);
    for (const [item, { request }] of job.demands) {
      item.state = 'running';
      changed(request);
    }
    const isCurrent = () => {
      if (!disposed && [...job.demands.keys()].some(item => item.state === 'running')) return true;
      // Retire the key at the discard decision, including during async store admission.
      // A submission before finally runs must now queue a fresh attempt.
      if (jobs.get(job.key) === job) jobs.delete(job.key);
      return false;
    };
    let result, error, cached, retry = false;
    try {
      // An import may have fulfilled a paused request before dispatch.
      result = store.getResult(job.key);
      cached = Boolean(result);
      if (!result) result = await infer(job, leader, isCurrent);
    } catch (failure) {
      retry = failure instanceof InferenceBusy && isCurrent();
      error = failure?.message;
    } finally {
      if (!retry && jobs.get(job.key) === job) jobs.delete(job.key);
      active.delete(job);
      if (!active.size && drained) {
        drained();
        drained = null;
      }
      let delivered = false;
      for (const [item, { request }] of job.demands) {
        if (item.state === 'cancelled') {
          item.draining = false;
          job.demands.delete(item);
        } else if (retry) item.state = 'queued';
        else if (result) {
          Object.assign(item, { state: 'ready', result, cached });
          delivered = true;
        } else Object.assign(item, { state: 'failed', error: error || 'Prediction could not be saved.' });
        changed(request);
      }
      if (delivered && !cached) notify(results, result);
      // A different tab may own the service. Release this slot and let normal
      // priority and pause rules choose the next live demand after the delay.
      if (retry && retryTimer === null) {
        retryTimer = setTimeout(() => {
          retryTimer = null;
          schedule();
        }, 1000);
      }
      schedule();
    }
  }

  function hold(id, paused) {
    const request = requests.get(id);
    if (!request || request.paused === paused || !request.items.some(i => i.state === 'queued' || i.state === 'running')) return;
    request.paused = paused;
    changed(request);
    if (!paused) schedule();
  }

  function cancel(id) {
    const request = requests.get(id);
    if (!request) return;
    for (const item of request.items) {
      if (item.state !== 'queued' && item.state !== 'running') continue;
      const job = jobs.get(item.key);
      item.state = 'cancelled';
      item.draining = active.has(job);
      if (!item.draining) {
        job.demands.delete(item);
        if (!job.demands.size) jobs.delete(job.key);
      }
      changed(request);
    }
    if (!jobs.size && retryTimer !== null) {
      clearTimeout(retryTimer);
      retryTimer = null;
    }
  }

  function cancelAll() {
    const live = new Set();
    for (const job of jobs.values()) {
      for (const { request } of job.demands.values()) live.add(request.id);
    }
    for (const id of live) cancel(id);
    // A replacement project cannot join a publication already bound to the previous store.
    // Active calls still occupy their slots until they drain.
    jobs.clear();
  }

  return {
    estimate, submit, cancel, cancelAll, getCapacity, setCapacity,
    pause: id => hold(id, true),
    resume: id => hold(id, false),
    isModelInUse: id => [...active, ...jobs.values()].some(job => job.pin.modelId === id),
    getPrefetch: () => prefetch,
    setPrefetch(value) {
      prefetch = Boolean(value);
      save(PREFETCH, prefetch);
    },
    getSnapshot: id => snapshot(requests.get(id)),
    subscribe(id, listener) {
      const request = requests.get(id);
      request.listeners.add(listener);
      listener(snapshot(request));
      return () => request.listeners.delete(listener);
    },
    subscribeResults(listener) {
      results.add(listener);
      return () => results.delete(listener);
    },
    dispose() {
      disposed = true;
      cancelAll();
      results.clear();
      lifetime.abort();
    },
  };
}
