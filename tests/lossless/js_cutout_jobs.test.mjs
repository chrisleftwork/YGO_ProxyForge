import test from 'node:test';
import assert from 'node:assert/strict';
import { setImmediate as nextTurn } from 'node:timers/promises';
import { createCutoutQueue } from '../../js/cutout/jobs.js';

const lite = 'birefnet-lite-fp32', full = 'birefnet-full-fp16', toon = 'toonout-fp32';
const original = { attachmentId: 'sha256:' + '1'.repeat(64), width: 2, height: 1, byteLength: 3, mime: 'image/png' };
const whole = { kind: 'whole' };
const region = { kind: 'region', maskId: 'sha256:' + 'a'.repeat(64), framing: 'enlarge' };
const source = new Blob([Uint8Array.of(1, 2, 3)], { type: original.mime });
const other = { ...original, attachmentId: 'sha256:' + '2'.repeat(64) };
const otherSource = new Blob([Uint8Array.of(4, 5, 6)], { type: other.mime });
const entry = (modelIds, area = whole) => ({
  target: { original }, input: { original, region: area }, modelIds,
});
const interactive = (id, area) => ({ intent: 'interactive', entries: [entry([id], area)] });
const bulk = (...entries) => ({ intent: 'bulk', entries });
const capacity = { visibleLogicalCPUs: 8, slots: 1, maxSlots: 1, inferenceThreads: 4, threadsPerSlot: 4 };

test.beforeEach(t => {
  const prior = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  const prefs = new Map();
  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true,
    value: { getItem: k => prefs.get(k), setItem: (k, v) => prefs.set(k, v) },
  });
  t.after(() => {
    if (prior) Object.defineProperty(globalThis, 'localStorage', prior);
    else delete globalThis.localStorage;
  });
});

function prediction(meta, overrides = {}, samples = [128, 0]) {
  const header = { attemptId: meta.attemptId, width: 2, height: 1, recipeVersion: 1,
    provenance: { runtime: 'test', effectiveThreads: 4, alignment: null },
    timing: { loadMs: 1000, runMs: 3000 }, ...overrides };
  return new Response(Uint8Array.from(samples), { headers: {
    'Content-Type': 'application/octet-stream', 'X-Cutout-Result': JSON.stringify(header),
  } });
}

function setup(t, options = {}) {
  const inventory = { runtime: { available: true },
    graphs: [full, lite, toon].map((modelId, i) => ({
      pin: { modelId, recipeVersion: 1, weightDigest: String(i).repeat(64) },
      state: modelId === toon ? 'missing' : 'ready',
    })) };
  const calls = [], saved = new Map();
  const queue = createCutoutQueue({
    models: { getSnapshot: () => inventory },
    readOriginal: options.readOriginal ?? (async () => source),
    store: {
      getResult: key => saved.get(key),
      listResults: () => [...saved.values()],
      readPlane: async id => {
        assert.equal(id, region.maskId);
        return { width: 2, height: 1, samples: Uint8Array.of(255, 0) };
      },
      async publishResult(result, plane, { originalBytes, isCurrent }) {
        if (options.beforePublish) await options.beforePublish();
        if (!isCurrent()) return null;
        assert.equal(originalBytes, result.input.original.attachmentId === original.attachmentId ? source : otherSource);
        assert.deepEqual(plane, { width: 2, height: 1, samples: Uint8Array.of(128, 0) });
        const stored = { ...result, rawMaskId: 'sha256:' + 'b'.repeat(64) };
        saved.set(result.key, stored);
        return stored;
      },
    },
    async fetchImpl(url, init) {
      if (!url.endsWith('/run')) return options.configure(url, init);
      assert.equal(url, '/api/cutout/v1/run');
      assert.equal(init.method, 'POST');
      const meta = JSON.parse(init.body.get('meta'));
      const expected = meta.original.attachmentId === original.attachmentId ? [1, 2, 3] : [4, 5, 6];
      assert.deepEqual([...new Uint8Array(await init.body.get('original').arrayBuffer())], expected);
      if (meta.region.kind === 'whole') assert.equal(init.body.has('coverage'), false);
      else assert.deepEqual([...new Uint8Array(await init.body.get('coverage').arrayBuffer())], [255, 0]);
      calls.push(meta);
      return options.predict ? options.predict(meta) : prediction(meta);
    },
  });
  t.after(() => queue.dispose());
  async function run(args) {
    const id = queue.submit(args);
    const done = Promise.withResolvers();
    const off = queue.subscribe(id, state => { if (state.done) done.resolve(state); });
    const state = await done.promise;
    off();
    return state;
  }
  return { queue, calls, saved, inventory, run };
}

test('interactive selection goes first, bulk beats prefetch, and cached or offline replay needs no install', async t => {
  const { queue, calls, inventory, run } = setup(t);
  const selected = run(interactive(lite));
  const batch = run(bulk(entry([lite], region)));
  assert.equal(queue.isModelInUse(full), true);
  assert.equal((await batch).counts.ready, 1);
  const preview = await selected;
  assert.deepEqual(preview.items.map(item => item.prefetch), [false, true]);
  assert.deepEqual(calls.map(m => [m.pin.modelId, m.region.kind]), [[lite, 'whole'], [lite, 'region'], [full, 'whole']]);
  assert.equal(queue.isModelInUse(full), false);
  assert.equal((await run(interactive(lite, region))).counts.total, 1);
  inventory.graphs = [];
  inventory.runtime.available = false;
  const replay = await run(bulk(entry([lite, full, toon])));
  assert.equal(replay.counts.ready, 2);
  assert.equal(replay.counts.failed, 1);
  assert.equal(calls.length, 3);
});

test('estimates coalesce duplicate sources and learn load separately from warm runs', async t => {
  const { queue, calls, inventory, run } = setup(t, {
    predict: meta => meta.region.kind === 'whole' ? prediction(meta)
      : prediction(meta, { timing: { loadMs: 0, runMs: 5000 } }),
  });
  queue.setPrefetch(false);
  const args = bulk(entry([lite, toon]), entry([lite]), entry([lite], region));
  const estimate = queue.estimate(args);
  assert.equal(estimate.uniqueMisses, 2);
  assert.equal(estimate.unavailable, 1);
  const first = run(interactive(lite));
  assert.equal(queue.estimate(args).joined, 1);
  assert.equal((await first).counts.total, 1);
  const after = queue.estimate(args);
  assert.equal(after.estimatedSeconds, 3);
  assert.equal(after.hits, 2);
  assert.equal(after.missingInputs.length, 1);
  await run(bulk(entry([lite], region)));
  const reopened = setup(t).queue;
  assert.equal(reopened.getPrefetch(), false);
  // The last warm run moves the run estimate to 3.5 s, retaining the 1 s cold load.
  assert.equal(reopened.estimate(interactive(lite)).estimatedSeconds, 4.5);
  await run(bulk(entry([full])));
  assert.equal(queue.estimate(interactive(lite, { ...region, framing: 'canvas' })).estimatedSeconds, 4.5);
  inventory.graphs[1].pin = { ...inventory.graphs[1].pin, recipeVersion: 2 };
  assert.equal(queue.estimate(args).hits, 0);
  assert.equal(calls.length, 3);
});

test('wrong attempt, wrong dimensions, short mask and service refusal fail only the affected item', async t => {
  const replies = [
    m => prediction(m, { attemptId: 'stale' }), m => prediction(m, { height: 2 }),
    m => prediction(m, {}, [1]), () => Response.json({ detail: { message: 'Slot busy' } }, { status: 409 }),
  ];
  const { run, saved } = setup(t, { predict: m => (replies.shift() ?? prediction)(m) });
  const args = bulk(entry([lite]));
  for (let i = 0; i < 4; i++) {
    const failure = await run(args);
    assert.equal(failure.counts.failed, 1);
    if (i === 3) assert.equal(failure.items[0].error, 'Slot busy');
    assert.equal(saved.size, 0);
  }
  assert.equal((await run(args)).counts.ready, 1);
});

test('submit captures each missing original once before deck edits invalidate the targets', async t => {
  let current = true;
  const reads = [];
  const { queue, calls, run } = setup(t, {
    readOriginal(target) {
      if (!current) throw new Error('Artwork changed.');
      reads.push(target.original);
      return target.original === original ? source : otherSource;
    },
  });
  const args = bulk(entry([lite, full]), entry([lite]),
    { target: { original: other }, input: { original: other, region: whole }, modelIds: [lite, full] });
  assert.equal(queue.estimate(args).uniqueMisses, 4);
  assert.deepEqual(reads, []);
  const pending = run(args);
  current = false;
  assert.deepEqual(reads, [original, other]);
  assert.equal((await pending).counts.ready, 5);
  assert.equal((await run(args)).counts.ready, 5);
  assert.equal(calls.length, 4);
  assert.equal(reads.length, 2);
});

test('capture failures are observed even for paused work cancelled before dispatch', async t => {
  let reads = 0;
  const { queue, calls, run } = setup(t, {
    readOriginal() {
      if (++reads === 1) return Promise.reject(new Error('Editor closed.'));
      throw new Error('Original unavailable.');
    },
  });
  const id = queue.submit(bulk(entry([lite, full])));
  queue.pause(id);
  await nextTurn();
  queue.cancel(id);
  assert.equal(queue.getSnapshot(id).counts.cancelled, 2);
  const failure = await run(bulk(entry([lite])));
  assert.equal(failure.items[0].error, 'Original unavailable.');
  assert.equal(calls.length, 0);
});

const refusal = (status = 409, code = 'busy') =>
  Response.json({ detail: { code, message: 'Service refused' } }, { status });

test('two explicit busy refusals retry the same input, releasing the slot between calls', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let attempts = 0, reads = 0;
  const { queue, calls, saved, run } = setup(t, {
    readOriginal() { reads++; return source; },
    predict: meta => ++attempts < 3 ? refusal() : prediction(meta),
    configure: () => Response.json(capacity),
  });
  const pending = run(bulk(entry([lite])));
  await nextTurn();
  assert.equal(calls.length, 1);
  assert.deepEqual(await queue.setCapacity(capacity), capacity);
  t.mock.timers.tick(1000);
  await nextTurn();
  assert.equal(calls.length, 2);
  t.mock.timers.tick(1000);
  assert.equal((await pending).counts.ready, 1);
  assert.equal(calls.length, 3);
  assert.equal(reads, 1);
  assert.equal(saved.size, 1);
});

test('busy work returns to normal priority, pause and cancel rules', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { queue, calls, run } = setup(t, {
    predict: meta => meta.pin.modelId === lite ? refusal() : prediction(meta),
  });
  queue.setPrefetch(false);
  const id = queue.submit(bulk(entry([lite])));
  await nextTurn();
  assert.equal(queue.getSnapshot(id).counts.queued, 1);
  const foreground = run(interactive(full));
  t.mock.timers.tick(1000);
  assert.equal((await foreground).counts.ready, 1);
  await nextTurn();
  assert.deepEqual(calls.map(m => m.pin.modelId), [lite, full, lite]);
  queue.pause(id);
  t.mock.timers.tick(1000);
  await nextTurn();
  assert.equal(calls.length, 3);
  queue.resume(id);
  await nextTurn();
  assert.equal(calls.length, 4);
  queue.cancel(id);
  t.mock.timers.tick(2000);
  await nextTurn();
  assert.equal(calls.length, 4);
  assert.equal(queue.isModelInUse(lite), false);
  assert.equal(queue.getSnapshot(id).counts.cancelled, 1);
});

test('other conflicts and unrelated status codes never retry', async t => {
  const { calls, run } = setup(t, {
    predict: meta => meta.pin.modelId === lite ? refusal(409, 'pin-mismatch') : refusal(503, 'busy'),
  });
  const result = await run(bulk(entry([lite, full])));
  assert.equal(result.counts.failed, 2);
  assert.equal(calls.length, 2);
});

test('replacing the project during publication isolates a new request for the same key', async t => {
  const entered = Promise.withResolvers(), release = Promise.withResolvers();
  const { queue, calls, run, saved } = setup(t, {
    beforePublish() {
      entered.resolve();
      return release.promise;
    },
  });
  const first = run(bulk(entry([lite])));
  await entered.promise;
  queue.cancelAll();
  assert.equal(queue.isModelInUse(lite), true);
  const next = run(bulk(entry([lite])));
  assert.equal((await first).counts.cancelled, 1);
  assert.equal(calls.length, 1);
  release.resolve();
  assert.equal((await next).counts.ready, 1);
  assert.equal(calls.length, 2);
  assert.equal(saved.size, 1);
});

test('capacity PUT drains a running attempt and holds subsequent dispatch even on refusal', async t => {
  const started = Promise.withResolvers(), finish = Promise.withResolvers();
  const updating = Promise.withResolvers(), applied = Promise.withResolvers();
  const { run, queue, calls } = setup(t, {
    async configure(url, { method, body }) {
      if (url === '/api/cutout/v1/capabilities') return Response.json({ version: 1, capacity });
      assert.equal(method, 'PUT');
      assert.equal(url, '/api/cutout/v1/capacity');
      updating.resolve(JSON.parse(body));
      return applied.promise;
    },
    async predict(meta) {
      started.resolve();
      await finish.promise;
      return prediction(meta);
    },
  });
  assert.deepEqual(await queue.getCapacity(), capacity);
  const batch = run(bulk(entry([lite, full])));
  await started.promise;
  const change = { slots: 1, inferenceThreads: 3 };
  const failed = assert.rejects(queue.setCapacity(change), /Unable to adjust/);
  finish.resolve();
  assert.deepEqual(await updating.promise, change);
  assert.equal(calls.length, 1);
  applied.resolve(Response.json({ detail: { message: 'Unable to adjust' } }, { status: 400 }));
  await failed;
  assert.equal((await batch).counts.ready, 2);
});

test('only accepted thread counts persist, restore once before dispatch and clamp to visible CPUs', async t => {
  let effective = capacity;
  const writes = [];
  function configure(url, init) {
    if (url.endsWith('/capabilities')) return Response.json({ capacity: effective, runtime: { available: true } });
    const { slots, inferenceThreads } = JSON.parse(init.body);
    assert.equal(slots, 1);
    if (inferenceThreads > effective.visibleLogicalCPUs) return refusal(400, 'invalid-capacity');
    writes.push(inferenceThreads);
    effective = { ...effective, inferenceThreads, threadsPerSlot: inferenceThreads };
    return Response.json(effective);
  }
  const { queue } = setup(t, { configure });
  await queue.setCapacity({ slots: 1, inferenceThreads: 7 });
  await assert.rejects(queue.setCapacity({ slots: 1, inferenceThreads: 9 }), /Service refused/);
  effective = { ...capacity, visibleLogicalCPUs: 6 };
  const seen = [];
  const reopened = setup(t, {
    configure,
    predict(meta) { seen.push(effective.inferenceThreads); return prediction(meta); },
  });
  await reopened.run(bulk(entry([lite])));
  assert.deepEqual(seen, [6]);
  effective = { ...capacity, inferenceThreads: 2, threadsPerSlot: 2 };
  assert.equal((await reopened.queue.getCapacity()).inferenceThreads, 2);
  await reopened.run(bulk(entry([full])));
  assert.deepEqual(seen, [6, 2]);
  assert.deepEqual(writes, [7, 6]);
  const settings = setup(t, { configure }).queue;
  assert.equal((await settings.getCapacity()).inferenceThreads, 6);
  assert.deepEqual(writes, [7, 6, 6]);
});

test('opening Settings restores once, tolerates a refusal and skips unavailable runtime', async t => {
  const desired = { ...capacity, inferenceThreads: 3, threadsPerSlot: 3 };
  await setup(t, { configure: () => Response.json(desired) }).queue.setCapacity(desired);
  let reads = 0, writes = 0;
  const refused = setup(t, { configure(url) {
    if (url.endsWith('/capabilities')) {
      reads++;
      return Response.json({ capacity, runtime: { available: true } });
    }
    writes++;
    return refusal(400, 'invalid-capacity');
  } });
  const [settings, batch] = await Promise.all([
    refused.queue.getCapacity(), refused.run(bulk(entry([lite]))),
  ]);
  assert.deepEqual(settings, capacity);
  assert.equal(batch.counts.ready, 1);
  assert.equal(reads, 1);
  assert.equal(writes, 1);
  const reset = setup(t, { configure: () => { reads++; return Response.json({ capacity }); } });
  assert.equal((await reset.run(bulk(entry([lite])))).counts.ready, 1);
  assert.equal(reads, 1, 'invalid preference was dropped');
  await setup(t, { configure: () => Response.json(desired) }).queue.setCapacity(desired);
  const missing = setup(t, { configure: () => { reads++; throw Error('Unavailable'); } });
  missing.inventory.runtime.available = false;
  assert.equal((await missing.run(bulk(entry([lite])))).counts.failed, 1);
  assert.equal(reads, 1, 'unavailable graph needs no settings request');
  missing.inventory.runtime.available = true;
  assert.equal((await missing.run(bulk(entry([lite])))).counts.ready, 1);
  assert.equal(reads, 2, 'missing capabilities did not prevent dispatch');
});
