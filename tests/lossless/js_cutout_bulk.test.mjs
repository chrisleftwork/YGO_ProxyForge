import test from 'node:test';
import assert from 'node:assert/strict';

import { createCutoutBulk } from '../../js/cutout/bulk.js';
import { LIMITS } from '../../js/project/archive.js';

const lite = 'birefnet-lite-fp32';
const toon = 'toonout-fp32';

function row(tileId, art = tileId, qty = 1) {
  const copyIds = Array.from({ length: qty }, (_, i) => tileId + i);
  return {
    tileId, name: 'Card ' + tileId, section: 'main', qty, affectedCopies: qty,
    target: {
      tileId, copyIds, editGroupId: tileId, binding: {},
      original: { attachmentId: art, mime: 'image/png', byteLength: 30, width: 3, height: 2 },
    },
    occupied: { foreground: true, background: false },
  };
}

function fixture({ listed, hits = [], archive = {}, applyCutoutBatch, isCutoutTargetCurrent } = {}) {
  let rows = listed ?? [row('a', 'shared', 2), row('b', 'shared'), row('c')];
  const runs = [];
  const cancelled = [];
  const opened = [];
  const models = {
    getSnapshot: () => ({ runtime: { available: true }, graphs: [lite, toon].map(modelId => ({
      pin: { modelId }, state: 'ready',
    })) }),
    refresh: async () => models.getSnapshot(), subscribe: () => () => {},
  };
  function emit(run, change, done, paused = run.snapshot.paused) {
    run.snapshot = { ...run.snapshot, done, paused, items: run.snapshot.items.map(change) };
    run.listener?.(run.snapshot);
  }
  const queue = {
    estimate({ entries }) {
      const missing = new Map();
      let cached = 0;
      for (const { input, modelIds } of entries) {
        for (const modelId of modelIds) {
          const key = `${input.original.attachmentId}/${modelId}`;
          if (hits.includes(key)) cached++;
          else missing.set(key, input);
        }
      }
      return { hits: cached, uniqueMisses: missing.size, joined: 0, unavailable: 0,
        estimatedSeconds: missing.size, missingInputs: [...missing.values()] };
    },
    submit(request) {
      const run = { request, snapshot: { paused: false, done: false, items: request.entries.flatMap(entry =>
        entry.modelIds.map(modelId => ({ ...entry, modelId, state: 'queued',
          key: `${entry.input.original.attachmentId}/${modelId}` }))) } };
      runs.push(run);
      return run;
    },
    subscribe(run, listener) {
      run.listener = listener;
      listener(run.snapshot);
      return () => { run.listener = null; };
    },
    cancel(run) {
      cancelled.push(run);
      emit(run, item => item.state === 'ready' ? item : { ...item, state: 'cancelled' }, true);
    },
    pause: run => emit(run, item => item, false, true),
    resume: run => emit(run, item => item, false, false),
  };
  const bulk = createCutoutBulk({
    queue, models, store: {
      estimateBytes({ missingInputs }) {
        const addedBytes = missingInputs.length * 10;
        return { addedBytes, projectedBytes: addedBytes, projectedMembers: missingInputs.length, ...archive };
      },
    },
    listCutoutTargets: () => rows,
    bindCutoutTarget: ({ tileId }) => rows.find(item => item.tileId === tileId)?.target ?? null,
    applyCutoutBatch, isCutoutTargetCurrent,
    openCardCutout: (target, options) => { opened.push({ target, options }); },
  });
  return { bulk, runs, cancelled, opened, emit, setRows: value => { rows = value; } };
}

const ready = item => ({ ...item, state: 'ready', result: { rawMaskId: 'mask/' + item.key } });
const failed = item => ({ ...item, state: 'failed', error: 'Inference failed' });

test('bulk lists selected targets in deck order, counts unique misses and retries only failed work', async () => {
  const absent = { tileId: 'missing', name: 'Missing art', target: null, reason: 'Original not present' };
  const { bulk, runs, opened, emit } = fixture({ listed: [row('a', 'same', 2), absent, row('b', 'same'), row('c')],
    hits: [`same/${toon}`] });
  await bulk.open();
  bulk.setSelected('c', true);
  bulk.setSelected('missing', true);
  bulk.selectAll();
  const result = bulk.getSnapshot();
  assert.deepEqual(result.rows.filter(item => item.selected).map(item => item.tileId), ['a', 'b', 'c']);
  assert.equal(result.rows[1].unavailable, 'Original not present');
  assert.equal(result.estimate.hits, 2);
  assert.equal(result.estimate.misses, 3);
  assert.equal(result.estimate.affectedCopies, 4);
  assert.equal(result.estimate.addedBytes, 30);
  assert.equal(bulk.start(), runs[0]);
  assert.equal(runs[0].request.intent, 'bulk');

  bulk.pause();
  assert.equal(bulk.getSnapshot().batch.paused, true);
  bulk.resume();
  assert.equal(bulk.getSnapshot().batch.paused, false);
  emit(runs[0], item => item.target.tileId === 'c' && item.modelId === toon ? failed(item) : ready(item), true);
  assert.equal(bulk.getSnapshot().batch.openCount, 3);
  assert.equal(bulk.getSnapshot().batch.total, 4);
  assert.equal(bulk.getSnapshot().batch.rows[2].state, 'partial');
  await bulk.openResults('c');
  assert.equal(opened[0].target.tileId, 'c');
  assert.equal(opened[0].options.entry, 'bulk');
  assert.equal(typeof opened[0].options.filmstrip.mount, 'function');

  bulk.retryFailed();
  assert.deepEqual(runs[1].request.entries.map(({ target, modelIds }) => [target.tileId, modelIds]), [['c', [toon]]]);
  emit(runs[1], ready, true);
  assert.equal(bulk.getSnapshot().batch.rows[2].ready, 2);
  assert.equal(bulk.getSnapshot().batch.canRetry, false);
  bulk.dispose();
});

test('preferred-model apply waits for the entire batch and does not substitute other masks', async () => {
  const attempts = [];
  const stale = new Set();
  let finishApply;
  const { bulk, runs, emit, setRows } = fixture({ isCutoutTargetCurrent: target => !stale.has(target.tileId), applyCutoutBatch(items, { signal }) {
    attempts.push({ items, signal });
    return new Promise(resolve => { finishApply = resolve; });
  } });
  await bulk.open();
  bulk.selectAll();
  const choices = { foreground: 'replace', background: 'add' };
  bulk.setPolicy({ mode: 'auto', preferredModelId: toon, choices });
  assert.deepEqual(bulk.getSnapshot().estimate.replacementNames.foreground, ['Card a', 'Card b', 'Card c']);
  bulk.start();
  emit(runs[0], item => item.target.tileId === 'a' && item.modelId === toon ? ready(item) : item, false);
  assert.equal(attempts.length, 0);
  emit(runs[0], item => item.target.tileId === 'b' && item.modelId === toon ? failed(item) : ready(item), true);
  assert.deepEqual(attempts[0].items.map(({ target, maskId }) => [target.tileId, maskId]),
    [['a', `mask/shared/${toon}`], ['c', `mask/c/${toon}`]]);
  assert.equal(bulk.getSnapshot().batch.applying, true);
  assert.equal(bulk.getSnapshot().batch.openCount, 3);
  stale.add('a');
  stale.add('c');
  finishApply([{ state: 'applied' }, { state: 'review', reason: 'Artwork changed' }]);
  await Promise.resolve();
  const { rows } = bulk.getSnapshot().batch;
  assert.equal(rows[0].applied, true);
  assert.equal(rows[0].changed, false);
  assert.match(rows[1].reason, /preferred model/i);
  assert.equal(rows[2].reason, 'Artwork changed');
  assert.equal(rows[2].changed, true);
  assert.equal(attempts.length, 1);

  const approved = runs[0].request.entries[1].target;
  const rebound = row('b', 'shared');
  setRows([row('a', 'shared', 2), rebound, row('c')]);
  await bulk.open();
  bulk.retryFailed();
  assert.equal(runs[1].request.entries[0].target, rebound.target);
  emit(runs[1], ready, true);
  assert.equal(attempts[1].items.length, 1);
  assert.equal(attempts[1].items[0].target, approved);
  finishApply([{ state: 'review', reason: 'Original approval became stale' }]);
  await Promise.resolve();
  assert.equal(bulk.getSnapshot().batch.rows[1].reason, 'Original approval became stale');
  bulk.dispose();
});

test('archive ceilings refuse Start before submitting to the queue', async () => {
  const { bulk, runs } = fixture({ archive: { projectedBytes: LIMITS.fileBytes + 1 } });
  await bulk.open();
  bulk.selectAll();
  bulk.setModels([lite]);
  assert.equal(bulk.getSnapshot().canStart, false);
  assert.match(bulk.getSnapshot().reason, /worst-case projection exceeds a project archive limit/i);
  assert.equal(bulk.start(), null);
  assert.equal(runs.length, 0);
  bulk.dispose();
});

test('changing artwork removes its old result from Open N and prevents stale retries', async () => {
  const { bulk, runs, emit, opened, setRows } = fixture({ listed: [row('a')] });
  await bulk.open();
  bulk.selectAll();
  bulk.start();
  emit(runs[0], item => item.modelId === lite ? ready(item) : failed(item), true);
  assert.equal(bulk.getSnapshot().batch.openCount, 1);
  setRows([row('a', 'new-original')]);
  await bulk.open();
  assert.equal(bulk.getSnapshot().batch.openCount, 0);
  assert.equal(bulk.getSnapshot().batch.canRetry, false);
  assert.equal(await bulk.openResults('a'), false);
  assert.equal(opened.length, 0);
  bulk.dispose();
});

test('Open N prefers unchanged targets and leaves the changed card available for explicit review', async () => {
  const a = row('a');
  const b = row('b');
  const stale = new Set();
  const { bulk, runs, emit, opened, setRows } = fixture({ listed: [a, b],
    isCutoutTargetCurrent: target => !stale.has(target.binding) });
  await bulk.open();
  bulk.selectAll();
  bulk.setModels([lite]);
  bulk.start();
  emit(runs[0], ready, true);
  stale.add(a.target.binding);
  const rebound = row('a');
  setRows([rebound, b]);
  await bulk.open();
  assert.equal(bulk.getSnapshot().batch.openCount, 2);
  assert.equal(bulk.getSnapshot().batch.rows[0].changed, true);
  assert.equal(bulk.getSnapshot().batch.rows[0].unavailable, undefined);
  await bulk.openResults();
  await bulk.openResults('a');
  assert.deepEqual(opened.map(({ target }) => target), [b.target, rebound.target]);
  stale.add(b.target.binding);
  await bulk.openResults();
  assert.equal(opened.at(-1).target, rebound.target);
  bulk.dispose();
});

test('a project replacement detaches live work and aborts a deferred automatic apply', async () => {
  let applySignal;
  const { bulk, runs, cancelled, emit, setRows } = fixture({ applyCutoutBatch(_items, { signal }) {
    applySignal = signal;
    return new Promise(resolve => signal.addEventListener('abort', () => resolve([]), { once: true }));
  } });
  await bulk.open();
  bulk.selectAll();
  bulk.start();
  bulk.projectChanged();
  assert.deepEqual(cancelled, [runs[0]]);
  assert.equal(bulk.getSnapshot().batch, null);

  setRows([row('next-project')]);
  await bulk.open();
  bulk.selectAll();
  bulk.setModels([lite]);
  bulk.setPolicy({ mode: 'auto', preferredModelId: lite, choices: { background: 'add' } });
  bulk.start();
  emit(runs[1], ready, true);
  assert.equal(applySignal.aborted, false);
  bulk.projectChanged();
  assert.equal(applySignal.aborted, true);
  assert.equal(bulk.getSnapshot().batch, null);
  bulk.dispose();
});
