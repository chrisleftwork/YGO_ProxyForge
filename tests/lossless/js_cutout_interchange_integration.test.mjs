// Use the real Chrome image decoder, store, archive and exchange code with no native service.
import test from 'node:test';
import assert from 'node:assert/strict';

import { findChrome, startApp } from './_app_harness.mjs';

test('portable CutOut restores pending work on exact original bytes and refuses different art atomically', {
  skip: findChrome() ? false : 'Chrome or Chromium not found (set CHROME)',
  timeout: 60000,
}, async (scope) => {
  const { page, srv, close } = await startApp();
  scope.after(close);
  await page.send('Page.navigate', { url: srv.base + 'catalog.json' });
  await page.waitFor("location.pathname.endsWith('/catalog.json') && document.readyState === 'complete'");
  const result = await page.eval(`(async () => {
    const { createCutoutStore, resultKey } = await import('./js/project/cutout.js');
    const { attachmentIdOf } = await import('./js/project/attachments.js');
    const { openArchive } = await import('./js/project/archive.js');
    const { createCutoutExchange } = await import('./js/cutout/exchange.js');

    const width = 3;
    const height = 2;
    const plane = samples => ({ width, height, samples: Uint8Array.from(samples) });
    async function card(tileId, red) {
      const canvas = document.createElement('canvas');
      canvas.width = width;
      canvas.height = height;
      const context = canvas.getContext('2d');
      context.fillStyle = 'rgba(170, 48, 192, .51)';
      context.fillRect(0, 0, width, height);
      context.fillStyle = 'rgb(' + red + ', 76, 98)';
      context.fillRect(1, 1, 1, 1);
      const blob = await new Promise(resolve => canvas.toBlob(resolve, 'image/png'));
      const attachmentId = await attachmentIdOf(new Uint8Array(await blob.arrayBuffer()));
      return {
        blob,
        target: { binding: {}, tileId, editGroupId: tileId + '-edits', copyIds: [tileId + '-copy'],
          original: { attachmentId, mime: blob.type, byteLength: blob.size, width, height } },
      };
    }

    const original = await card('author', 21);
    const receiver = { ...original.target, tileId: 'duplicate' };
    const different = await card('different', 22);
    const source = createCutoutStore();
    const destination = createCutoutStore();
    source.retainOriginal(original.target.original, original.blob, { target: original.target });
    destination.retainOriginal(receiver.original, original.blob, { target: receiver });
    destination.retainOriginal(different.target.original, different.blob, { target: different.target });

    const raw = plane([0, 7, 128, 0, 250, 0]);
    const coverage = await source.internPlane(plane([0, 255, 255, 0, 255, 0]));
    const corrections = await source.internPlane(plane([0, 1, 0, 0, 2, 0]));
    const region = { kind: 'region', maskId: coverage, framing: 'canvas' };
    const input = { original: original.target.original, region };
    const results = [];
    for (const [modelId, digit] of [['birefnet-lite-fp32', 'a'], ['toonout-fp32', 'b']]) {
      const pin = { modelId, weightDigest: digit.repeat(64), recipeVersion: 1 };
      const result = await source.publishResult({
        key: resultKey(input, pin), input, pin, rawMaskId: null,
        provenance: { runtime: 'fixture', effectiveThreads: 1, alignment: null },
      }, raw, { isCurrent: () => true, originalBytes: original.blob });
      results.push(result);
    }
    const draft = {
      region, acceptedMaskId: results[0].rawMaskId,
      pending: { resultKey: results[1].key, correctionsId: corrections, workingKeptId: results[0].rawMaskId },
      edges: { offset: 1, blur: 0.5 }, view: 'overlay', motion: false,
    };
    source.saveDraft(original.target, draft);
    const preexisting = { region: { kind: 'whole' }, acceptedMaskId: null, pending: null,
      edges: { offset: -1, blur: 0 }, view: 'overlay', motion: true };
    destination.saveDraft(different.target, preexisting);

    let confirmations = 0;
    const exchange = store => createCutoutExchange({
      store, local: () => false, isCurrent: () => true,
      readOriginal: () => { throw new Error('Expected retained original'); },
      downloadBlob: () => { throw new Error('Expected portable bytes, not a download'); },
      confirmReplace: () => { confirmations++; return false; },
    });
    // Export only one run explicitly. The pending second run remains a draft dependency.
    const file = await exchange(source).exportCutout({ target: original.target, resultKeys: [results[0].key] });
    const archive = await openArchive(file);
    const importer = exchange(destination);
    const imported = await importer.importCutout(file, receiver);
    const matched = destination.loadDraft(receiver);
    const decoded = await destination.readPlane(matched.acceptedMaskId);
    const decodedCorrections = await destination.readPlane(matched.pending.correctionsId);
    const declined = await importer.importCutout(file, receiver);
    let mismatch;
    try { await importer.importCutout(file, different.target); }
    catch (error) { mismatch = error.message; }
    return {
      imported, declined, mismatch, confirmations,
      archivedRuns: archive.manifest.studio.results.length,
      archivedMasks: archive.manifest.studio.masks.length,
      previews: archive.manifest.previews.length,
      downloadedOriginal: archive.names.includes('images/' + receiver.original.attachmentId.slice(7)),
      restoredKeys: destination.listResults(receiver.original).map(result => result.key).sort(),
      keys: results.map(result => result.key).sort(),
      matched, draft, decoded: [...decoded.samples], corrections: [...decodedCorrections.samples],
      different: destination.loadDraft(different.target), preexisting,
    };
  })()`);

  assert.equal(result.imported, true);
  assert.equal(result.declined, false);
  assert.equal(result.confirmations, 1);
  assert.match(result.mismatch, /different artwork/i);
  assert.deepEqual(result.different, result.preexisting);
  assert.equal(result.archivedRuns, 2, 'include the run needed to restore pending work');
  assert.equal(result.archivedMasks, 3, 'two identical model mattes share one member');
  assert.ok(result.previews >= 1);
  assert.equal(result.downloadedOriginal, false);
  assert.deepEqual(result.restoredKeys, result.keys);
  assert.deepEqual(result.matched, result.draft);
  assert.deepEqual(result.decoded, [0, 7, 128, 0, 250, 0]);
  assert.deepEqual(result.corrections, [0, 1, 0, 0, 2, 0]);
  assert.deepEqual(page.requests.filter(({ url }) => /\/api\/cutout\/v1\/(run|png)\b/.test(url)), []);
});
