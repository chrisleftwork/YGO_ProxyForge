import assert from 'node:assert/strict';
import test from 'node:test';

import { createCutoutModelManager, CUTOUT_MODEL_NAMES } from '../../js/cutout/models.js';
import { findChrome, settle, startApp } from './_app_harness.mjs';

const base = '/api/cutout/v1/models';
const [full, lite, toon16, toon32] = Object.keys(CUTOUT_MODEL_NAMES);
const graphs = [626080395, 143916968, 492381880, 974344828].map((byteLength, index) => ({
  pin: { modelId: Object.keys(CUTOUT_MODEL_NAMES)[index], weightDigest: String(index).repeat(64), recipeVersion: 1 },
  byteLength, state: index === 1 ? 'ready' : 'missing', sourceUrl: '/resolve/rev/model.onnx', licenseUrl: '#terms', license: 'Terms',
}));
const inventory = { graphs, runtime: { available: true }, install: null };

test('partial install follows only requested graphs, retries the failed graph and leaves shared files ready', async t => {
  const manager = createCutoutModelManager();
  const progress = [];
  const stop = manager.subscribe(s => progress.push(s.graphs.map(g => g.state)));
  const calls = [];
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    calls.push([init.method, url, init.body && JSON.parse(init.body)]);
    switch (calls.length) {
      case 1: return Response.json(inventory);
      case 2: return Response.json({ id: 'a', state: 'running', graphs: [
        { ...graphs[0], state: 'ready' }, { ...graphs[2], state: 'downloading', bytesReceived: 123 },
      ] }, { status: 202 });
      case 3: return Response.json({ id: 'a', state: 'failed', error: { message: 'Offline' },
        graphs: [{ ...graphs[0], state: 'ready' }, graphs[2]] });
      case 4: return Response.json({ id: 'b', state: 'complete', graphs: [{ ...graphs[2], state: 'ready' }] });
      default: throw Error('Unexpected request');
    }
  });
  assert.equal(calls.length, 0);
  await manager.refresh();
  const failed = new Promise(resolve => manager.subscribe(s => { if (s.error) resolve(s); }));
  await manager.install([full, lite, toon16]);
  assert.equal(manager.getSnapshot().graphs[2].bytesReceived, 123);
  assert.equal((await failed).error, 'Offline');
  assert.equal(manager.getSnapshot().graphs[2].bytesReceived, undefined);
  stop();
  await manager.install([full, lite, toon16]);
  assert.deepEqual(calls, [
    ['GET', base, undefined], ['POST', base + '/install', { modelIds: [full, toon16] }],
    ['GET', base + '/install/a', undefined], ['POST', base + '/install', { modelIds: [toon16] }],
  ]);
  assert.deepEqual(progress.at(-1), ['ready', 'ready', 'missing', 'missing']);
  assert.deepEqual(manager.getSnapshot().graphs.map(g => g.state), ['ready', 'ready', 'ready', 'missing']);
});

test('cancel a transfer discovered on reopen without losing installed graphs', async t => {
  const manager = createCutoutModelManager();
  const calls = [];
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    calls.push([init.method, url]);
    if (init.method === 'GET') return Response.json({ ...inventory,
      install: { id: 'active', state: 'running', graphs: [graphs[3]] } });
    return Response.json({ id: 'active', state: 'cancelled', graphs: [graphs[3]] });
  });
  await manager.refresh();
  await manager.cancel();
  assert.deepEqual(calls, [['GET', base], ['DELETE', base + '/install/active']]);
  assert.equal(manager.getSnapshot().install.state, 'cancelled');
  assert.equal(manager.getSnapshot().graphs[1].state, 'ready');
});

test('decline queued removal, withdraw pin before DELETE, restore after refusal, then remove only Lite', async t => {
  const manager = createCutoutModelManager();
  let queued = true;
  manager.bindQueue({ isModelInUse: id => queued && id === lite });
  let attempts = 0;
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    if (init.method === 'GET') return Response.json(inventory);
    assert.equal(url, base + '/' + lite);
    assert.equal(manager.getSnapshot().graphs[1].state, 'removing');
    if (++attempts === 1) return Response.json({ detail: { message: 'Still draining' } }, { status: 409 });
    return new Response(null, { status: 204 });
  });
  await manager.refresh();
  await assert.rejects(manager.remove(lite), /queued/);
  assert.equal(attempts, 0);
  queued = false;
  await assert.rejects(manager.remove(lite), /Still draining/);
  assert.equal(manager.getSnapshot().graphs[1].state, 'ready');
  await manager.remove(lite);
  assert.equal(manager.getSnapshot().graphs[1].state, 'missing');
  assert.equal(manager.getSnapshot().graphs[3].pin.modelId, toon32);
});

test('missing runtime and static server never advertise a runnable service', async t => {
  const manager = createCutoutModelManager();
  const service = t.mock.method(globalThis, 'fetch', async () => Response.json({ ...inventory, runtime: { available: false } }));
  const local = await manager.refresh();
  assert.equal(local.runtime.available, false);
  assert.equal(local.graphs.length, 4);
  service.mock.mockImplementation(async () => new Response('static', { status: 404 }));
  const offline = await manager.refresh();
  assert.equal(offline.available, false);
  assert.equal(offline.checking, false);
  assert.match(offline.error, /local ProxyForge/);
});

test('Studio shows checking while the first inventory is pending, then enables the verified model',
  { skip: !findChrome() && 'No Chrome available' }, async t => {
    const app = await startApp();
    t.after(() => app.close());
    const { page, srv } = app;
    await page.goto(srv.base);
    await page.eval(`__h.addCustom('normal', () => __h.setEditorPhoto())`);
    await settle(page);
    await page.eval(`(() => {
      const original = window.fetch;
      window.fetch = (url, init) => url === '${base}'
        ? new Promise(resolve => { window.verified = () => resolve(Response.json(${JSON.stringify(inventory)})); })
        : original(url, init);
      window.el = id => document.getElementById('cutout-' + id);
      document.querySelector('.btn-cutout-studio').click();
    })()`);
    await page.waitFor("window.verified && el('studio').open && !el('close').disabled", 8000);
    assert.match(await page.eval("el('runHelp').textContent"), /Checking models/);
    assert.equal(await page.eval("el('run').disabled"), true);
    assert.equal(await page.eval("el('exchange').disabled"), false);
    assert.match(await page.eval("el('model').options[2].text"), /Lite.*checking/i);
    await page.eval('window.verified()');
    await page.waitFor("!el('run').disabled && !el('model').options[2].disabled", 5000);
    assert.match(await page.eval("el('runHelp').textContent"), /1 of 4 models ready/);
    assert.deepEqual(page.errors, []);
  });

test('Settings opens all seven choices, displays incremental bytes and delegates CPU and prefetch to the queue',
  { skip: !findChrome() && 'No Chrome available' }, async t => {
    const app = await startApp();
    t.after(() => app.close());
    const { page, srv } = app;
    // Use the actual Settings panel, manager and queue with local service responses.
    srv.rules.set('js/app.js', { transform: () => `
      import { createCutoutModelManager } from './cutout/models.js';
      import { createCutoutQueue } from './cutout/jobs.js';
      window.inventory = ${JSON.stringify(inventory)};
      const capacity = { visibleLogicalCPUs: 6, maxSlots: 1, slots: 1, inferenceThreads: 4, threadsPerSlot: 4 };
      window.fetch = async (url, init) => {
        if (url.endsWith('/models')) return Response.json(window.inventory);
        if (url.endsWith('/capabilities')) return Response.json({ capacity });
        if (!url.endsWith('/capacity') || init.method !== 'PUT') throw Error('Unexpected request');
        window.applied = JSON.parse(init.body);
        return Response.json({ ...capacity, ...window.applied, threadsPerSlot: window.applied.inferenceThreads });
      };
      window.models = createCutoutModelManager();
      window.queue = createCutoutQueue({ models });
      models.bindQueue(queue);
      document.querySelector('#total-cards-badge').textContent = '0';
    ` });
    await page.goto(srv.base);
    await page.eval(`
      document.querySelector('#cutout-models-btn').click();
      window.dialog = document.querySelector('#cutout-models-dialog');
      window.ui = selector => dialog.querySelector(selector);
    `);
    await page.waitFor('dialog?.open && !ui("[data-inventory]").hidden');
    assert.equal(await page.eval(`ui('.model-row a').pathname`), '/blob/rev/model.onnx');
    assert.deepEqual(await page.eval(`Array.from(ui('select').options, option => {
      ui('select').selectedIndex = option.index;
      ui('select').dispatchEvent(new Event('change'));
      return [...dialog.querySelectorAll('.is-selected')].map(row => row.dataset.modelId);
    })`), [[full, lite, toon16, toon32], [full, toon16], [lite, toon32], [full], [lite], [toon16], [toon32]]);
    assert.match(await page.eval(`ui('select').selectedIndex = 2; ui('select').onchange(); ui('[data-size]').textContent`),
      /1 of 2 installed.*974 MB/);
    assert.deepEqual(await page.eval(`[ui('[data-threads]').min, ui('[data-threads]').max, ui('[data-threads]').value, ui('[data-prefetch]').checked]`),
      ['1', '6', '4', true]);
    await page.eval(`ui('[data-prefetch]').click(); ui('[data-threads]').value = '3'; ui('form').requestSubmit()`);
    assert.deepEqual(await page.eval('[queue.getPrefetch(), window.applied]'), [false, { slots: 1, inferenceThreads: 3 }]);
    await page.waitFor(`ui('[data-budget]').textContent.includes('3 threads per run')`);
    await page.send('Emulation.setDeviceMetricsOverride', { width: 360, height: 600, deviceScaleFactor: 1, mobile: false });
    assert.equal(await page.eval('dialog.scrollWidth <= dialog.clientWidth'), true);
    await page.eval(`ui('[data-close]').click(); inventory.runtime.available = false; models.open()`);
    assert.match(await page.eval(`ui('[data-notice]').textContent`), /--cutout/);
    await page.eval(`
      window.fetch = async (url, init) => {
        const graph = inventory.graphs[3];
        if (init.method !== 'DELETE') {
          if (init.method === 'POST') window.installBody = JSON.parse(init.body);
          return Response.json({ id: 'a', state: 'running',
            graphs: [{ ...graph, state: 'downloading', bytesReceived: 1000000 }] });
        }
        return Response.json({ id: 'a', state: 'cancelled', graphs: [graph] });
      };
      ui('[data-install]').click()`);
    await page.waitFor(`!ui('[data-cancel]').hidden`);
    assert.deepEqual(await page.eval(`[window.installBody.modelIds, ui('progress:not([hidden])').value]`), [[toon32], 1000000]);
    await page.eval(`ui('[data-cancel]').click()`);
    await page.waitFor(`models.getSnapshot().install.state === 'cancelled'`);
    assert.equal(await page.eval(`ui('[data-install]').disabled`), false);
    assert.deepEqual(page.errors, []);

    // A new page gets a fresh queue and a service reporting its initial four threads.
    await page.goto(srv.base);
    await page.eval('models.open()');
    assert.deepEqual(await page.eval(`[window.applied, document.querySelector('[data-threads]').value,
      document.querySelector('[data-prefetch]').checked]`), [{ slots: 1, inferenceThreads: 3 }, '3', false]);
    assert.deepEqual(page.errors, []);
  });
