import assert from 'node:assert/strict';
import test from 'node:test';
import { createHash } from 'node:crypto';
import { deflateSync } from 'node:zlib';
import { attachmentIdOf } from '../../js/project/attachments.js';
import {
  createCutoutStore, encodeCutoutCapture, planeIdOf, restoreCutoutStore, resultKey, validateCutoutBundle,
} from '../../js/project/cutout.js';

const whole = Object.freeze({ kind: 'whole' });
const pin = Object.freeze({ modelId: 'birefnet-lite-fp32', weightDigest: 'd'.repeat(64), recipeVersion: 1 });
const zeroEdges = Object.freeze({ offset: 0, blur: 0 });

async function fixture(width = 2, height = 2) {
  // The controller tests supply real images. Here only the immutable bytes and source identity matter.
  const bytes = new TextEncoder().encode(`synthetic original ${width}×${height}`);
  const original = {
    attachmentId: await attachmentIdOf(bytes), mime: 'image/png', byteLength: bytes.length, width, height,
  };
  return { original, bytes: new Blob([bytes], { type: original.mime }) };
}

function resultFor(original, region = whole, modelPin = pin) {
  const input = { original, region };
  return { key: resultKey(input, modelPin), input, pin: modelPin, rawMaskId: null,
    provenance: { runtime: 'test', effectiveThreads: 1, alignment: null } };
}

const plane = (samples, width = 2, height = 2) => ({ width, height, samples: Uint8Array.from(samples) });
const target = (tileId, original) => ({ tileId, original, binding: {} });
const draft = overrides => ({ region: whole, acceptedMaskId: null, pending: null,
  edges: zeroEdges, view: 'overlay', motion: true, ...overrides });

test('capture immediately includes the closed draft and isolates later results and edits', async () => {
  const store = createCutoutStore();
  const { original, bytes } = await fixture();
  const first = target('first', original);
  const second = target('second', original);
  const prediction = plane([18, 83, 144, 221]);
  const result = await store.publishResult(resultFor(original), prediction, { originalBytes: bytes });
  const correctionsId = await store.internPlane(plane([0, 1, 2, 0]));
  store.saveDraft(first, draft({ acceptedMaskId: result.rawMaskId, pending: {
    resultKey: result.key, correctionsId, workingKeptId: result.rawMaskId,
  }, edges: { offset: -2, blur: 1.2 }, view: 'draft', motion: false, overlay: false }));
  store.saveDraft(second, draft({ acceptedMaskId: result.rawMaskId }));

  const capture = store.capture();
  store.saveDraft(first, null);
  await store.publishResult(resultFor(original, whole, { ...pin, modelId: 'toonout-fp32' }),
    plane([0, 0, 190, 255]));
  prediction.samples.fill(0);

  const encoded = await encodeCutoutCapture(capture);
  assert.equal(encoded.studio.results.length, 1);
  assert.equal(encoded.masks.size, 2);
  assert.equal(encoded.originals.size, 1);
  const restored = restoreCutoutStore(encoded);
  assert.equal(restored.getOriginalBytes(original).type, original.mime);
  assert.deepEqual(restored.getOriginalForTile(first.tileId), original);
  const saved = restored.loadDraft(first);
  assert.deepEqual(saved.edges, { offset: -2, blur: 1.2 });
  assert.equal(saved.motion, false);
  assert.equal(saved.overlay, false);
  assert.deepEqual(saved.pending, { resultKey: result.key, correctionsId, workingKeptId: result.rawMaskId });
  assert.equal(restored.loadDraft(second).pending, null);
  const readable = await restored.readPlane(result.rawMaskId);
  assert.deepEqual([...readable.samples], [18, 83, 144, 221]);
  readable.samples.fill(0);
  assert.deepEqual([...(await restored.readPlane(result.rawMaskId)).samples], [18, 83, 144, 221]);
  assert.deepEqual([...(await restored.readPlane(correctionsId)).samples], [0, 1, 2, 0]);

  const existingOriginals = new Map([[original.attachmentId, bytes]]);
  assert.equal((await encodeCutoutCapture(capture, { existingOriginals })).originals.size, 0);
});

test('canonical IDs include big-endian dimensions and identical encoded bytes occupy one member', async () => {
  const store = createCutoutStore();
  const shapes = [await fixture(4, 1), await fixture(1, 4)];
  const samples = [0, 250, 10, 128];
  for (const { original, bytes } of shapes) {
    const { width, height } = original;
    const raw = plane(samples, width, height);
    const result = await store.publishResult(resultFor(original), raw, { originalBytes: bytes });
    const header = Buffer.alloc(8);
    header.writeUInt32BE(width);
    header.writeUInt32BE(height, 4);
    const digest = createHash('sha256').update(header).update(raw.samples).digest('hex');
    assert.equal(result.rawMaskId, 'sha256:' + digest);
    assert.equal(await planeIdOf(raw), result.rawMaskId);
  }
  const encoded = await encodeCutoutCapture(store.capture());
  assert.equal(encoded.studio.masks.length, 2);
  assert.equal(encoded.masks.size, 1);
  const restored = restoreCutoutStore(encoded);
  for (const result of encoded.studio.results) {
    const raw = await restored.readPlane(result.rawMaskId);
    assert.deepEqual(raw, plane(samples, result.input.original.width, result.input.original.height));
  }
});

test('portable validation rejects oversized inflation', async () => {
  const { original, bytes } = await fixture();
  const tile = target('target', original);
  const sender = createCutoutStore();
  const proposed = await sender.publishResult(resultFor(original), plane([0, 32, 64, 255]), { originalBytes: bytes });
  sender.saveDraft(tile, draft({ acceptedMaskId: proposed.rawMaskId }));
  const encoded = await encodeCutoutCapture(sender.capture({ target: tile, resultKeys: [] }));
  assert.equal(encoded.studio.drafts[0].tileId, null);
  const bad = Uint8Array.from(deflateSync(Uint8Array.from([0, 32, 64, 255, 1])));
  const memberId = await attachmentIdOf(bad);
  const row = { ...encoded.studio.masks[0], memberId, byteLength: bad.length };
  const corrupt = { studio: { ...encoded.studio, masks: [row] }, masks: new Map([[memberId, bad]]) };
  await assert.rejects(validateCutoutBundle(corrupt), error => error.details?.reason === 'inflate-length');
});

test('import keeps local raw for a shared key and preserves the sender’s exact kept planes and corrections', async () => {
  const { original, bytes } = await fixture();
  const tile = target('target', original);
  const sender = createCutoutStore();
  const proposed = await sender.publishResult(resultFor(original), plane([0, 32, 64, 255]), { originalBytes: bytes });
  const other = await sender.publishResult(resultFor(original, whole, { ...pin, modelId: 'toonout-fp32' }),
    plane([0, 32, 93, 202]));
  const correctionsId = await sender.internPlane(plane([0, 1, 2, 0]));
  const workingKeptId = await sender.internPlane(plane([0, 32, 0, 255]));
  const importedDraft = draft({ acceptedMaskId: proposed.rawMaskId, pending: {
    resultKey: proposed.key, correctionsId, workingKeptId,
  } });
  sender.saveDraft(tile, importedDraft);
  const recipient = createCutoutStore();
  const existing = await recipient.publishResult(resultFor(original), plane([0, 64, 64, 255]), { originalBytes: bytes });
  recipient.saveDraft(tile, draft({ acceptedMaskId: existing.rawMaskId }));
  const encoded = await encodeCutoutCapture(sender.capture({ target: tile }));
  const checked = await validateCutoutBundle(encoded);
  assert.deepEqual(recipient.importBundle(tile, checked), importedDraft);
  assert.equal(recipient.getResult(existing.key), existing);
  assert.deepEqual(recipient.getResult(other.key), other);
  assert.deepEqual(recipient.loadDraft(tile), importedDraft);

  const reopened = restoreCutoutStore(await encodeCutoutCapture(recipient.capture()));
  const saved = reopened.loadDraft(tile);
  const raw = reopened.getResult(saved.pending.resultKey).rawMaskId;
  assert.equal(raw, existing.rawMaskId);
  assert.deepEqual(await reopened.readPlane(raw), plane([0, 64, 64, 255]));
  assert.deepEqual(await reopened.readPlane(saved.acceptedMaskId), plane([0, 32, 64, 255]));
  assert.deepEqual(await reopened.readPlane(saved.pending.workingKeptId), plane([0, 32, 0, 255]));
  assert.deepEqual(await reopened.readPlane(saved.pending.correctionsId), plane([0, 1, 2, 0]));
});

test('a publication arriving after an import reuses the admitted same-key result', async () => {
  const { original, bytes } = await fixture();
  const tile = target('target', original);
  const sender = createCutoutStore();
  const imported = await sender.publishResult(resultFor(original), plane([0, 32, 128, 255]), { originalBytes: bytes });
  const checked = await validateCutoutBundle(await encodeCutoutCapture(sender.capture({ target: tile })));
  const recipient = createCutoutStore();
  const nativeOutput = plane([0, 30, 127, 255]);
  const publishing = recipient.publishResult(resultFor(original), nativeOutput, { originalBytes: bytes });
  recipient.importBundle(tile, checked);
  assert.equal(await publishing, recipient.getResult(imported.key));
  const encoded = await encodeCutoutCapture(recipient.capture());
  assert.equal(encoded.studio.masks.length, 1);
  assert.equal(encoded.studio.results[0].rawMaskId, imported.rawMaskId);
  assert.notEqual(imported.rawMaskId, await planeIdOf(nativeOutput));
});

test('Save serializes only results rooted in current attachments or live tile drafts', async () => {
  const store = createCutoutStore();
  const removed = await fixture(1, 3);
  const visible = await fixture(3, 1);
  const retained = await fixture(2, 2);
  const removedTile = target('removed-tile', removed.original);
  const liveTile = target('live-tile', retained.original);
  const removedRaw = await store.publishResult(resultFor(removed.original), plane([42, 0, 255], 1, 3),
    { originalBytes: removed.bytes });
  const visibleRaw = await store.publishResult(resultFor(visible.original), plane([3, 0, 255], 3, 1),
    { originalBytes: visible.bytes });
  const retainedRaw = await store.publishResult(resultFor(retained.original), plane([19, 33, 55, 77]),
    { originalBytes: retained.bytes });
  store.saveDraft(removedTile, draft({ acceptedMaskId: removedRaw.rawMaskId }));
  store.saveDraft(liveTile, draft({ acceptedMaskId: retainedRaw.rawMaskId }));

  const capture = store.capture({ tileIds: [liveTile.tileId], attachmentIds: [visible.original.attachmentId] });
  const encoded = await encodeCutoutCapture(capture);
  assert.deepEqual(new Set(encoded.studio.results.map(result => result.key)), new Set([visibleRaw.key, retainedRaw.key]));
  assert.deepEqual([...encoded.originals.keys()].sort(), [visible.original.attachmentId, retained.original.attachmentId].sort());
  assert.deepEqual(encoded.studio.drafts.map(row => row.tileId), [liveTile.tileId]);
  assert.ok(encoded.studio.masks.every(row => row.id !== removedRaw.rawMaskId));
  assert.equal(store.capture({ tileIds: [], attachmentIds: [] }), null, 'deck replacement drops all prior Studio assets');

  const replaced = target(liveTile.tileId, visible.original);
  store.saveDraft(replaced, draft({ acceptedMaskId: visibleRaw.rawMaskId }));
  store.discardTileDrafts(liveTile.tileId, { exceptAttachmentId: replaced.original.attachmentId });
  assert.equal(store.loadDraft(liveTile), null);
  assert.equal(store.loadDraft(replaced).acceptedMaskId, visibleRaw.rawMaskId);
  const afterReplacement = await encodeCutoutCapture(store.capture({ tileIds: [liveTile.tileId], attachmentIds: [] }));
  assert.deepEqual(afterReplacement.studio.sources, [visible.original]);
});

test('a prospective draft promotes to a stable tile and a removed tile is pruned at capture', async () => {
  const store = createCutoutStore();
  const { original, bytes } = await fixture();
  const reservation = {};
  const provisional = { ...target('reserved-tile', original), reservation };
  const committed = target('committed', original);
  store.retainOriginal(original, bytes);
  const acceptedMaskId = await store.internPlane(plane([0, 32, 64, 255]));
  store.saveDraft(provisional, draft({ acceptedMaskId }));
  const older = await fixture(1, 1);
  const obsolete = { ...provisional, original: older.original };
  store.retainOriginal(older.original, older.bytes, { target: obsolete });
  store.saveDraft(obsolete, draft({ view: 'current' }));
  store.discardDraft(obsolete);
  assert.equal(store.loadDraft(obsolete), null);
  assert.equal(store.loadDraft(provisional).acceptedMaskId, acceptedMaskId);
  assert.equal(store.capture(), null);
  assert.equal(store.getOriginalForTile(provisional.tileId), null);
  assert.equal(store.forkDraft({ ...provisional, binding: {} }, committed, { move: true }), true);
  assert.equal(store.loadDraft(provisional), null);
  assert.equal(store.loadDraft(committed).acceptedMaskId, acceptedMaskId);
  assert.equal(store.capture({ tileIds: [] }), null);
  const encoded = await encodeCutoutCapture(store.capture({ tileIds: ['committed'] }));
  assert.equal(encoded.studio.drafts[0].tileId, 'committed');
});

test('cancellation during plane hashing leaves the capture empty', async () => {
  const store = createCutoutStore();
  const { original, bytes } = await fixture();
  let current = true;
  const writing = store.publishResult(resultFor(original), plane([0, 2, 128, 255]),
    { originalBytes: bytes, isCurrent: () => current });
  current = false;
  assert.equal(await writing, null);
  assert.equal(store.capture(), null);
});
