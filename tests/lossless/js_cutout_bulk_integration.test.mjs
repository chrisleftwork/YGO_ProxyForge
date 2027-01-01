// Run the real bulk controller, queue and project store. Only native inference and card writes are fixtures.
import test from 'node:test';
import assert from 'node:assert/strict';

import { createCutoutBulk } from '../../js/cutout/bulk.js';
import { createCutoutQueue } from '../../js/cutout/jobs.js';
import { attachmentIdOf } from '../../js/project/attachments.js';
import { createCutoutStore } from '../../js/project/cutout.js';

function waitForBatch(bulk, matches) {
  const complete = Promise.withResolvers();
  const stop = bulk.subscribe(({ batch }) => {
    if (batch && matches(batch)) complete.resolve(batch);
  });
  return complete.promise.finally(stop);
}

test('bulk runs one selected model per original, then applies a cached result once per requested card', {
  timeout: 10000,
}, async (scope) => {
  const bytes = Uint8Array.from(Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADUlEQVR4nGP4z8AAAAMBAQDJ/pLvAAAAAElFTkSuQmCC',
    'base64',
  ));
  const original = { attachmentId: await attachmentIdOf(bytes), mime: 'image/png',
    byteLength: bytes.length, width: 1, height: 1 };
  const blob = new Blob([bytes], { type: original.mime });
  const preferredModelId = 'birefnet-lite-fp32';
  const inventory = {
    runtime: { available: true },
    graphs: [preferredModelId, 'toonout-fp32'].map((modelId, index) => ({
      state: 'ready', pin: { modelId, weightDigest: String(index + 1).repeat(64), recipeVersion: 1 },
    })),
  };
  const models = { getSnapshot: () => inventory, refresh: async () => inventory, subscribe: () => () => {} };
  const store = createCutoutStore();
  const rows = ['first', 'duplicate'].map(tileId => ({
    target: { original, tileId, editGroupId: tileId + '-edits', copyIds: [tileId + '-copy'], binding: {} },
    name: tileId, section: 'main', qty: 1, affectedCopies: 1, affectedTiles: [tileId],
    occupied: { foreground: false, background: false },
  }));
  for (const { target } of rows) store.retainOriginal(original, blob, { target });

  const nativeRequests = [];
  const queue = createCutoutQueue({ models, store, readOriginal: async () => blob,
    fetchImpl(url, { body }) {
      const meta = JSON.parse(body.get('meta'));
      nativeRequests.push({ url, meta });
      const provenance = { runtime: 'fixture', effectiveThreads: 1, alignment: null };
      return new Response(Uint8Array.of(137), { headers: {
        'Content-Type': 'application/octet-stream', 'X-Cutout-Result': JSON.stringify({
          attemptId: meta.attemptId, width: 1, height: 1, recipeVersion: 1, provenance,
        }),
      } });
    },
  });
  scope.after(queue.dispose);
  const applied = [];
  const bulk = createCutoutBulk({
    models, store, queue, listCutoutTargets: () => rows,
    bindCutoutTarget: ({ tileId }) => rows.find(({ target }) => target.tileId === tileId)?.target,
    openCardCutout() {},
    async applyCutoutBatch(items) {
      applied.push(items);
      return items.map(({ target }) => ({ state: 'applied', tileId: target.tileId }));
    },
  });
  scope.after(bulk.dispose);

  await bulk.open();
  bulk.selectAll();
  bulk.setModels([preferredModelId]);
  assert.equal(bulk.getSnapshot().estimate.hits, 0);
  assert.equal(bulk.getSnapshot().estimate.misses, 1);
  assert.ok(bulk.start());
  const reviewed = await waitForBatch(bulk, batch => batch.settled);
  assert.equal(reviewed.openCount, 2);
  assert.equal(reviewed.total, 1);
  assert.deepEqual(applied, [], 'review is the default');
  assert.equal(nativeRequests.length, 1);
  assert.equal(nativeRequests[0].url, '/api/cutout/v1/run');
  assert.equal(nativeRequests[0].meta.pin.modelId, preferredModelId);
  const [saved] = store.listResults(original);
  assert.ok(saved);
  assert.deepEqual([...(await store.readPlane(saved.rawMaskId)).samples], [137]);

  bulk.newBatch();
  await bulk.open();
  bulk.selectAll();
  bulk.setModels([preferredModelId]);
  const choices = { foreground: 'add', background: 'skip' };
  bulk.setPolicy({ mode: 'auto', preferredModelId, choices });
  assert.equal(bulk.getSnapshot().estimate.hits, 2);
  assert.equal(bulk.getSnapshot().estimate.misses, 0);
  assert.ok(bulk.start());
  await waitForBatch(bulk, batch => batch.settled && !batch.applying);
  assert.equal(nativeRequests.length, 1, 'cached bulk starts no inference or prefetch');
  assert.deepEqual(applied, [rows.map(({ target }) => ({ target, maskId: saved.rawMaskId, choices }))]);
});
