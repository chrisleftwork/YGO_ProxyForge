import test from 'node:test';
import assert from 'node:assert/strict';
import { createCutoutExchange, CutoutPngError } from '../../js/cutout/exchange.js';
import { findChrome, startApp } from './_app_harness.mjs';

const original = {
  attachmentId: 'sha256:' + '1'.repeat(64), mime: 'image/png', width: 2, height: 1, byteLength: 3,
};
const target = { tileId: 'a', original };
const draft = { region: { kind: 'whole' }, acceptedMaskId: 'accepted' };

function fixture(t) {
  const masks = { accepted: [127, 128], first: [0, 43], second: [240, 255] };
  const store = {
    getResult: key => ({ input: { original }, pin: { modelId: 'toonout-fp16' }, rawMaskId: key }),
    readPlane: async key => ({ width: 2, height: 1, samples: Uint8Array.from(masks[key]) }),
    loadDraft: () => draft,
  };
  const calls = [];
  let current = true;
  const service = createCutoutExchange({
    store, readOriginal: async () => new Blob(['abc']), local: () => true,
    isCurrent: candidate => current && candidate === target,
  });
  t.mock.method(globalThis, 'fetch', async (url, { body, method }) => {
    assert.equal(url, '/api/cutout/v1/png');
    assert.equal(method, 'POST');
    const meta = JSON.parse(body.get('meta'));
    assert.deepEqual(meta.original, original);
    assert.equal(await body.get('original').text(), 'abc');
    const masks = await Promise.all(body.getAll('mask').map(async part => [...await part.bytes()]));
    calls.push({ ...meta, masks });
    const type = meta.container === 'png' ? 'image/png' : 'application/zip';
    return new Response(meta.items[0].roles[0], { headers: { 'Content-Type': type } });
  });
  return { service, calls, stale: () => { current = false; } };
}

test('as-run ZIP keeps same-model results distinct and in order despite pending edits', async t => {
  const { service, calls } = fixture(t);
  const pending = { ...draft, pending: { resultKey: 'first' } };
  const result = await service.exportCutout({
    target, draft: pending, format: 'png', selection: 'results', roles: ['mask'], resultKeys: ['second', 'first'],
  });
  assert.equal(result.type, 'application/zip');
  assert.deepEqual(calls[0].items, [
    { name: '01-toonout-fp16', roles: ['mask'] }, { name: '02-toonout-fp16', roles: ['mask'] },
  ]);
  assert.deepEqual(calls[0].masks, [[240, 255], [0, 43]]);
  await assert.rejects(service.exportCutout({ target, draft: pending, format: 'png' }), /Accept or reject/);
  assert.equal(calls.length, 1);
});

test('Apply returns named PNG blobs from accepted L8. Cleanup is a separate explicit export', async t => {
  const { service, calls } = fixture(t);
  const roles = ['foreground', 'background'];
  const layers = await service.makeCutoutLayers({ target, maskId: draft.acceptedMaskId, roles });
  assert.deepEqual(Object.keys(layers), roles);
  for (const role of roles) assert.equal(await layers[role].text(), role);
  const clean = await service.exportCutout({ target, format: 'png', roles: ['cleaned-foreground'] });
  assert.equal(await clean.text(), 'cleaned-foreground');
  assert.deepEqual(calls.map(call => call.masks), Array(3).fill([[127, 128]]));
});

test('target switch after starting a PNG request cannot deliver layers to a different card', async t => {
  const { service, stale, calls } = fixture(t);
  const pending = service.makeCutoutLayers({ target, maskId: 'accepted', roles: ['foreground'] });
  stale();
  await assert.rejects(pending, /Artwork changed/);
  assert.equal(calls.length, 0);
});

test('Apply can distinguish local-only and server PNG messages from internal errors', async t => {
  const apply = service => service.makeCutoutLayers({ target, maskId: 'accepted', roles: ['foreground'] });
  const offline = createCutoutExchange({ local: () => false, isCurrent: () => true });
  await assert.rejects(apply(offline), e => e instanceof CutoutPngError && /Open ProxyForge locally/.test(e.message));
  const { service } = fixture(t);
  const message = 'The original exceeds the supported artwork size.';
  fetch.mock.mockImplementation(async () => Response.json({ detail: { message } }, { status: 413 }));
  await assert.rejects(apply(service), e => e instanceof CutoutPngError && e.message === message);
});

test('Studio file dialog keeps raw downloads available during preview and restores focus on close',
  { skip: !findChrome() && 'Requires Chrome', timeout: 30000 }, async t => {
    const { page, srv, close } = await startApp();
    t.after(close);
    srv.rules.set('index.html', { transform: html => html.replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, '') });
    await page.send('Page.navigate', { url: srv.base });
    await page.waitFor("!!document.querySelector('#cutout-exchange')");
    const state = await page.eval(`(async () => {
      const { createCutoutExchange } = await import('./js/cutout/exchange.js');
      const target = ${JSON.stringify(target)};
      const draft = { ...${JSON.stringify(draft)}, pending: { resultKey: 'one' } };
      const host = document.querySelector('#cutout-studio');
      const invoker = document.querySelector('#cutout-exchange');
      invoker.disabled = false;
      host.showModal();
      invoker.focus();
      const result = { key: 'one', pin: { modelId: 'toonout-fp16', recipeVersion: 1 },
        input: { original: target.original, region: { kind: 'whole' } }, rawMaskId: 'raw' };
      let requested;
      const store = { listResults: () => [result], getResult: () => result,
        readPlane: async () => ({ width: 2, height: 1, samples: Uint8Array.of(29, 31) }) };
      window.fetch = async () => new Response('raw', {headers: {'Content-Type':'image/png'}});
      const downloaded = new Promise(resolve => requested = resolve);
      const service = createCutoutExchange({ store, local: () => true, isCurrent: () => true,
        readOriginal: async () => new Blob(['abc']), downloadBlob: (blob, name) => requested(name) });
      const done = service.open({ host, target, draft });
      const panel = host.querySelector('#cutout-files');
      const gated = panel.querySelector('[data-layers]').hidden;
      if (!panel.querySelector('[data-save]').getClientRects().length) throw Error('Missing result actions');
      const save = panel.querySelector('[data-save]');
      panel.querySelector('[data-toggle]').click();
      const disabled = save.disabled;
      panel.querySelector('[data-toggle]').click();
      save.click();
      const name = await downloaded;
      panel.querySelector('button').click();
      return [gated, disabled, name, await done, document.activeElement === invoker, !panel.isConnected];
    })()`);
    assert.deepEqual(state, [true, true, 'toonout-fp16-mask.png', false, true, true]);
  });

test('offline manual selection carries a checked preview, and decline or stale confirmation keeps prior edits',
  { skip: !findChrome() && 'Requires Chrome', timeout: 30000 }, async t => {
    const { page, srv, close } = await startApp();
    t.after(close);
    srv.rules.set('index.html', { transform: html => html.replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, '') });
    await page.send('Page.navigate', { url: srv.base });
    await page.waitFor("!!document.querySelector('#cutout-exchange')");
    const outcome = await page.eval(`(async () => {
      const { createCutoutExchange } = await import('./js/cutout/exchange.js');
      const { createCutoutStore } = await import('./js/project/cutout.js');
      const { mountCutoutStudio } = await import('./js/cutout/studio.js');
      const { openArchive, archiveParts } = await import('./js/project/archive.js');
      const { attachmentIdOf } = await import('./js/project/attachments.js');
      const canvas = document.createElement('canvas');
      canvas.width = 2; canvas.height = 1;
      const blob = await new Promise(resolve => canvas.toBlob(resolve));
      const original = { width: 2, height: 1, mime: blob.type, byteLength: blob.size,
        attachmentId: await attachmentIdOf(await blob.arrayBuffer()) };
      const store = createCutoutStore();
      const a = { tileId: 'tile-a', original }, b = { tileId: 'tile-b', original };
      store.retainOriginal(original, blob, {target: a});
      const makeDraft = async value => ({
        region: {kind: 'whole'}, pending: null, edges: {offset: 0, blur: 0}, view: 'mask',
        overlay: true, motion: false, acceptedMaskId: await store.internPlane({
          width: 2, height: 1, samples: Uint8Array.of(value, 255),
        }),
      });
      const first = await makeDraft(43), previous = await makeDraft(77);
      store.saveDraft(a, first);
      store.saveDraft(b, previous);
      let current = true, decision = 'decline';
      const exchange = createCutoutExchange({
        store, local: () => false, isCurrent: () => current,
        readOriginal: async () => blob,
        confirmReplace: () => { current = decision !== 'stale'; return decision !== 'decline'; },
      });
      window.fetch = () => { throw Error('unexpected local service request'); };
      const file = await exchange.exportCutout({target: a});
      const archive = await openArchive(file);
      const { manifest } = archive;
      const images = [];
      for (const member of archive.names.filter(name => name.startsWith('images/'))) {
        const hex = member.slice(7);
        images.push({hex, bytes: await archive.readImage(hex)});
      }
      // Correct ZIP checksums with the wrong preview content must still be refused.
      images.find(image => 'sha256:' + image.hex === manifest.previews[0].attachmentId).bytes[0] ^= 1;
      const corrupt = new Blob(archiveParts({manifest, images}));
      const refusal = await exchange.importCutout(corrupt, b).catch(error => error.details?.reason);
      const declined = await exchange.importCutout(file, b);
      decision = 'stale';
      const stale = await exchange.importCutout(file, b).catch(error => error.message);
      const unchanged = store.loadDraft(b).acceptedMaskId === previous.acceptedMaskId;
      current = true; decision = 'accept';
      const imported = await exchange.importCutout(file, b);
      const studio = mountCutoutStudio(document.querySelector('#cutout-studio'), {
        exchange, store, isCutoutTargetCurrent: () => true, readCutoutOriginal: async () => blob,
        models: { subscribe() {}, async refresh() {}, getSnapshot: () => ({graphs: [], runtime: {available:false}}) },
        queue: { subscribeResults() {} },
      });
      await studio.open({target: {tileId: 'empty-card', original}});
      if (!document.querySelector('#cutout-apply').disabled) throw Error('Expected an empty selection');
      const transfer = new DataTransfer();
      transfer.items.add(new File([file], 'transfer.pfcutout'));
      window.importFiles = transfer.files;
      document.querySelector('#cutout-exchange').click();
      return [manifest.format, manifest.previews.length, manifest.attachments[0].mime,
        refusal, declined, stale, unchanged, imported, [...(await store.readPlane(store.loadDraft(b).acceptedMaskId)).samples]];
    })()`);
    assert.deepEqual(outcome, ['ProxyForge.Cutout', 1, 'image/png', 'digest', false,
      'Artwork changed. Reopen Studio on the intended card.', true, true, [43, 255]]);
    await page.waitFor("!!document.querySelector('#cutout-files[open]')");
    await page.eval(`(() => {
      const picker = document.querySelector('#cutout-files input[type=file]');
      picker.files = window.importFiles;
      picker.dispatchEvent(new Event('change'));
    })()`);
    await page.waitFor("!document.querySelector('#cutout-files') && !document.querySelector('#cutout-apply').disabled",
      5000, 'Studio reload of imported selection');
    assert.match(await page.eval(`(() => {
      document.querySelector('#cutout-apply').click();
      return document.querySelector('#cutout-feedback').textContent;
    })()`), /Open ProxyForge locally to apply layers/);
    assert.equal(page.requests.some(({ url }) => url.includes('/api/cutout/')), false);
  });

test('old view-only files preserve kept pixels and conflicting pending runs require informed consent',
  { skip: !findChrome() && 'Requires Chrome', timeout: 30000 }, async t => {
    const { page, srv, close } = await startApp();
    t.after(close);
    await page.send('Page.navigate', { url: srv.base + 'catalog.json' });
    await page.waitFor("location.pathname.endsWith('catalog.json') && document.readyState === 'complete'");
    const state = await page.eval(`(async () => {
      const { createCutoutExchange } = await import('./js/cutout/exchange.js');
      const { createCutoutStore, resultKey } = await import('./js/project/cutout.js');
      const { openArchive, archiveParts } = await import('./js/project/archive.js');
      const { attachmentIdOf } = await import('./js/project/attachments.js');
      const canvas = document.createElement('canvas');
      canvas.width = 2; canvas.height = 1;
      const blob = await new Promise(resolve => canvas.toBlob(resolve));
      const original = { width: 2, height: 1, mime: blob.type, byteLength: blob.size,
        attachmentId: await attachmentIdOf(await blob.arrayBuffer()) };
      const target = { tileId: 'same-art', original };
      const region = {kind: 'whole'};
      const empty = { region, pending: null, acceptedMaskId: null, edges: {offset: 0, blur: 0},
        view: 'mask', motion: false, overlay: false };
      const plane = (...samples) => ({ width: 2, height: 1, samples: Uint8Array.from(samples) });
      const sender = createCutoutStore(), local = createCutoutStore();
      const publish = (store, modelId, strength) => {
        const input = { original, region }, pin = {modelId, weightDigest: 'f'.repeat(64), recipeVersion: 1};
        return store.publishResult({input, pin, key: resultKey(input, pin),
          provenance: {runtime:'test', effectiveThreads:1, alignment:null}},
          plane(strength, 0), {originalBytes:blob});
      };
      const one = await publish(sender, 'toonout-fp16', 64);
      const two = await publish(sender, 'toonout-fp32', 88);
      const localOne = await publish(local, one.pin.modelId, 65);
      const kept = await local.internPlane(plane(11, 222));
      local.saveDraft(target, {...empty, acceptedMaskId: kept});
      const questions = [];
      let consent = false;
      const service = store => createCutoutExchange({store, isCurrent: () => true, local: () => false,
        confirmReplace: async message => {
          questions.push(message);
          if (consent === 'race') await publish(local, 'birefnet-lite-fp32', 21);
          return !!consent;
        }});
      const write = service(sender), read = service(local);
      const viewOnly = await write.exportCutout({target, draft: empty, resultKeys: [two.key]});
      const archive = await openArchive(viewOnly);
      const drafts = archive.manifest.studio.drafts;
      const omitted = drafts.length === 0;
      drafts.push({tileId: null, attachmentId: original.attachmentId, snapshot: empty});
      const images = [];
      for (const name of archive.names.filter(name => name.startsWith('images/'))) {
        const hex = name.slice(7);
        images.push({hex, bytes: await archive.readImage(hex)});
      }
      const legacy = new Blob(archiveParts({manifest: archive.manifest, images}));
      await read.importCutout(legacy, target);
      const preserved = local.loadDraft(target).acceptedMaskId === kept && !!local.getResult(two.key);
      const other = { ...target, tileId:'only-a-view' };
      local.saveDraft(other, empty);
      const manual = await write.exportCutout({target, draft:{...empty, acceptedMaskId:one.rawMaskId}});
      await read.importCutout(manual, other);
      const noPrompt = questions.length === 0 && local.loadDraft(other).acceptedMaskId === one.rawMaskId;

      const unrelated = await write.exportCutout({target, resultKeys:[one.key],
        draft:{...empty, pending:{resultKey:two.key, correctionsId:null, workingKeptId:null}}});
      await read.importCutout(unrelated, {tileId:'fresh', original});
      const unrelatedWarning = questions.pop();
      const three = await publish(sender, 'birefnet-lite-fp32', 20);
      const pending = { resultKey:one.key, correctionsId:await sender.internPlane(plane(1,2)),
        workingKeptId:await sender.internPlane(plane(42,255)) };
      const file = await write.exportCutout({target, resultKeys:[three.key],
        draft:{...empty, pending, acceptedMaskId:one.rawMaskId}});
      const cancelled = !(await read.importCutout(file, target)) && !local.getResult(three.key) &&
        local.loadDraft(target).acceptedMaskId === kept;
      consent = 'race';
      const race = await read.importCutout(file, target).catch(error => error.message);
      const beforeRetry = local.loadDraft(target).acceptedMaskId === kept;
      consent = true;
      await read.importCutout(file, target);
      const after = local.loadDraft(target);
      const samples = async id => [...(await local.readPlane(id)).samples];
      return {omitted, preserved, noPrompt, unrelatedWarning, cancelled, race, beforeRetry, questions,
        localWins: local.getResult(after.pending.resultKey) === localOne,
        accepted: await samples(after.acceptedMaskId), corrections: await samples(after.pending.correctionsId),
        working: await samples(after.pending.workingKeptId)};
    })()`);
    assert.ok(state.omitted && state.preserved && state.noPrompt);
    assert.match(state.unrelatedWarning, /local raw masks/);
    assert.doesNotMatch(state.unrelatedWarning, /Pending edits|replace this card/);
    assert.ok(state.cancelled && state.beforeRetry);
    assert.match(state.race, /changed.*Import again/);
    assert.equal(state.questions.length, 3);
    assert.match(state.questions[0], /ToonOut.*local raw mask/);
    assert.match(state.questions[0], /Pending edits will use the local raw mask/);
    assert.match(state.questions[0], /replace this card.*Cancel/s);
    assert.match(state.questions[2], /BiRefNet/);
    assert.equal(state.localWins, true);
    assert.deepEqual(state.accepted, [64, 0]);
    assert.deepEqual(state.corrections, [1, 2]);
    assert.deepEqual(state.working, [42, 255]);
  });
