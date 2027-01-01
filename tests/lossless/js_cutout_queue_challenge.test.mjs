// Hold real queue dispatches at the HTTP boundary. Each test decides when native work returns.
import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter, on } from 'node:events';
import { setImmediate as nextTurn } from 'node:timers/promises';
import { createCutoutQueue } from '../../js/cutout/jobs.js';
import { attachmentIdOf } from '../../js/project/attachments.js';
import { createCutoutStore, resultKey } from '../../js/project/cutout.js';
import { duplicateArtwork } from './_two_artwork_fixture.mjs';

const pin = {
  modelId: 'birefnet-lite-fp32', recipeVersion: 1,
  weightDigest: '76ab71c2558d9cc77f53b63724edcd2bf7a42da8eeda48abc41b3332d42e8a52',
};
const inventory = {
  runtime: { available: true }, available: true,
  graphs: [{ pin, state: 'ready', byteLength: 143916968 }],
};

async function card(tileId, bytes, width = 64) {
  const original = {
    attachmentId: await attachmentIdOf(bytes), mime: 'image/png', byteLength: bytes.length,
    width, height: width,
  };
  return {
    target: { tileId, original, binding: new Blob([bytes], { type: original.mime }),
      editGroupId: tileId, copyIds: [tileId] },
    input: { original, region: { kind: 'whole' } }, modelIds: [pin.modelId],
  };
}
const red = await card('red', duplicateArtwork[83764719]);
const copy = await card('duplicate', duplicateArtwork[83764719]);
const blue = await card('blue', duplicateArtwork[83764718]);
const small = await card('small', Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADUlEQVR4nGP4z8AAAAMBAQDJ/pLvAAAAAElFTkSuQmCC',
  'base64'), 1);

function fixture(t, { store = createCutoutStore(), configure, respond } = {}) {
  const events = new EventEmitter();
  const runs = on(events, 'run');
  const calls = [];
  const published = [];
  const queue = createCutoutQueue({
    store,
    models: { getSnapshot: () => inventory, subscribe: () => () => {} },
    readOriginal: async target => target.binding,
    async fetchImpl(url, { body, signal }) {
      if (url.endsWith('/capacity')) return configure(JSON.parse(body));
      const { original, attemptId } = JSON.parse(body.get('meta'));
      calls.push(original.attachmentId);
      const { width, height } = original;
      const response = new Response(new Uint8Array(width * height).fill(127), { headers: {
        'Content-Type': 'application/octet-stream',
        'X-Cutout-Result': JSON.stringify({ attemptId, width, height, recipeVersion: 1,
          provenance: { runtime: 'fixture', effectiveThreads: 1, alignment: null } }),
      } });
      if (respond) return respond(response);
      return new Promise(resolve => events.emit('run', { original, signal, finish: () => resolve(response) }));
    },
  });
  queue.subscribeResults(result => published.push(result.key));
  t.after(() => { queue.dispose(); return runs.return(); });
  async function next(entry) {
    const { value: [run] } = await runs.next();
    assert.equal(run.original.attachmentId, entry.input.original.attachmentId, 'next native input');
    return run;
  }
  async function completed(id) {
    const { promise, resolve } = Promise.withResolvers();
    const off = queue.subscribe(id, snapshot => { if (snapshot.done) resolve(snapshot); });
    const snapshot = await promise;
    off();
    assert.equal(snapshot.counts.ready, snapshot.counts.total, JSON.stringify(snapshot.items.map(i => i.error)));
    return snapshot.items;
  }
  return { queue, store, calls, published, next, completed,
    bulk: (...entries) => queue.submit({ intent: 'bulk', entries }),
    interactive: entry => queue.submit({ intent: 'interactive', entries: [entry] }) };
}

test('cancel, rejoin, cancel again and rejoin from a duplicate during one native attempt', async t => {
  const { queue, bulk, interactive, next, completed, calls, published } = fixture(t);
  function cancel(request) {
    queue.cancel(request);
    const snapshot = queue.getSnapshot(request);
    assert.ok(snapshot.done && snapshot.items[0].draining);
    assert.equal(snapshot.counts.cancelled, 1);
    return request;
  }
  const first = bulk(red);
  const run = await next(red);
  const retired = [cancel(first), cancel(interactive(copy))];
  const live = interactive(copy);
  await nextTurn();
  assert.equal(calls.length, 1);
  assert.ok(!run.signal?.aborted);
  run.finish();
  const [item] = await completed(live);
  assert.equal(item.target.tileId, 'duplicate');
  assert.deepEqual(published, [resultKey(red.input, pin)]);
  for (const id of retired) {
    const [old] = queue.getSnapshot(id).items;
    assert.equal(old.state, 'cancelled');
    assert.ok(!old.result && !old.draining);
  }
  assert.equal(calls.length, 1);
});

test('a cancelled run holds capacity, then interactive beats older bulk without reviving cancelled work', async t => {
  const { queue, bulk, interactive, next, completed, calls, store, published } = fixture(t);
  const old = bulk(red);
  const run = await next(red);
  const waiting = bulk(blue);
  queue.cancel(old);
  const foreground = interactive(small);
  await nextTurn();
  assert.equal(calls.length, 1);
  assert.equal(queue.getSnapshot(foreground).counts.queued, 1);
  run.finish();
  const first = await next(small);
  assert.ok(!store.getResult(resultKey(red.input, pin)));
  assert.deepEqual(published, []);
  first.finish();
  await completed(foreground);
  (await next(blue)).finish();
  await completed(waiting);
  assert.deepEqual(published, [resultKey(small.input, pin), resultKey(blue.input, pin)]);
});

test('same-key submission at the discard boundary gets a usable result even if the first output was dropped', async t => {
  const reading = Promise.withResolvers();
  const body = Promise.withResolvers();
  let first = true;
  const { queue, bulk, interactive, completed, published } = fixture(t, {
    respond(response) {
      if (first) {
        first = false;
        response.arrayBuffer = () => {
          reading.resolve();
          return body.promise;
        };
      }
      return response;
    },
  });
  const old = bulk(red);
  await reading.promise;
  queue.cancel(old);
  // The response reader resumes first. Submit after its current-demand check, before outer cleanup.
  body.resolve(new Uint8Array(64 * 64).fill(127).buffer);
  await Promise.resolve();
  const live = interactive(copy);
  await completed(live);
  assert.equal(queue.getSnapshot(old).counts.cancelled, 1);
  assert.deepEqual(published, [resultKey(red.input, pin)]);
});

test('pausing a batch keeps active work and lets another requester use a shared queued input', async t => {
  const { queue, bulk, interactive, next, completed, calls } = fixture(t);
  const batch = bulk(red, blue, small);
  const run = await next(red);
  queue.pause(batch);
  const live = interactive(small);
  run.finish();
  (await next(small)).finish();
  await completed(live);
  await nextTurn();
  assert.equal(calls.length, 2);
  const held = queue.getSnapshot(batch);
  assert.ok(held.paused);
  assert.equal(held.items[0].state, 'ready');
  assert.equal(held.items[1].state, 'queued');
  queue.resume(batch);
  (await next(blue)).finish();
  await completed(batch);
  assert.equal(calls.length, 3);
});

test('project cancellation during plane hashing publishes nothing', async t => {
  const store = createCutoutStore();
  const entered = Promise.withResolvers();
  const held = {
    ...store,
    publishResult(...args) {
      const pending = store.publishResult(...args);
      entered.resolve();
      return pending;
    },
  };
  const { queue, bulk, next, published, calls } = fixture(t, { store: held });
  const id = bulk(red, blue);
  (await next(red)).finish();
  await entered.promise;
  queue.cancelAll();
  const { promise, resolve } = Promise.withResolvers();
  const off = queue.subscribe(id, snapshot => {
    if (snapshot.done && !snapshot.items.some(i => i.draining)) resolve(snapshot);
  });
  const final = await promise;
  off();
  assert.equal(final.counts.cancelled, 2);
  assert.deepEqual(published, []);
  assert.ok(!store.getResult(resultKey(red.input, pin)));
  assert.equal(calls.length, 1);
});

test('changing the CPU budget waits for drain and keeps queued interactive priority and progress scoped', async t => {
  const applied = Promise.withResolvers();
  let configuring;
  const { queue, bulk, interactive, next, completed, calls } = fixture(t, {
    configure: settings => {
      configuring = settings;
      return applied.promise;
    },
  });
  const old = bulk(red);
  const run = await next(red);
  const background = bulk(blue);
  const updates = [];
  queue.subscribe(background, snapshot => updates.push(snapshot.items[0].state));
  queue.cancel(old);
  const settings = { slots: 1, inferenceThreads: 2 };
  const change = queue.setCapacity(settings);
  const visible = interactive(small);
  await nextTurn();
  assert.equal(configuring, undefined);
  run.finish();
  await nextTurn();
  assert.deepEqual(configuring, settings);
  assert.equal(calls.length, 1);
  applied.resolve(Response.json({ ...settings, visibleLogicalCPUs: 4, maxSlots: 1, threadsPerSlot: 2 }));
  await change;
  const foreground = await next(small);
  assert.deepEqual(updates, ['queued']);
  foreground.finish();
  await completed(visible);
  (await next(blue)).finish();
  await completed(background);
  assert.deepEqual(updates, ['queued', 'running', 'ready']);
});
