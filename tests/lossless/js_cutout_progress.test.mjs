// A real bulk completion while Edit owns an unsaved draft. Only the model service is simulated.
import test from 'node:test';
import assert from 'node:assert/strict';
import { findChrome, settle, startApp } from './_app_harness.mjs';

function modelService() {
  const fetch = window.fetch.bind(window);
  const pin = {
    modelId: 'birefnet-lite-fp32', recipeVersion: 1,
    weightDigest: '76ab71c2558d9cc77f53b63724edcd2bf7a42da8eeda48abc41b3332d42e8a52',
  };
  const runtime = { available: true };
  window.fetch = async (url, options) => {
    if (url === '/api/cutout/v1/models') {
      return Response.json({ runtime, graphs: [{ pin, state: 'ready', byteLength: 143916968 }] });
    }
    if (url === '/api/cutout/v1/capabilities') {
      return Response.json({ version: 1, runtime, capacity: {
        visibleLogicalCPUs: 4, slots: 1, maxSlots: 1, inferenceThreads: 3, threadsPerSlot: 3,
      } });
    }
    if (url !== '/api/cutout/v1/run') return fetch(url, options);
    const { attemptId, original: { width, height } } = JSON.parse(options.body.get('meta'));
    return new Promise(resolve => {
      window.finishMask = () => resolve(new Response(new Uint8Array(width * height).fill(128), {
        headers: {
          'Content-Type': 'application/octet-stream',
          'X-Cutout-Result': JSON.stringify({ attemptId, width, height, recipeVersion: 1,
            provenance: { runtime: 'fixture', effectiveThreads: 3, alignment: null } }),
        },
      }));
    });
  };
}

test('bulk progress reaches the dashboard without revising the deck or repainting the open editor', {
  skip: findChrome() ? false : 'Chrome not found', timeout: 60000,
}, async t => {
  const app = await startApp();
  t.after(() => app.close());
  const { page, srv } = app;
  await page.send('Page.addScriptToEvaluateOnNewDocument', { source: '(' + modelService + ')()' });
  // Instrument only the served copies. Check all three sites were found to avoid vacuous passes.
  const sites = [
    ['app', 'touchDeck', /function touchDeck\(.*\) \{/],
    ['art_editor', 'requireEditorPublication', /const requireEditorPublication = \(\) => \{/],
    ['renderer', 'renderEditorCard', /function renderEditorCard\(.*\) \{/],
  ];
  for (const [file, name, definition] of sites) {
    srv.rules.set('js/' + file + '.js', {
      transform: source => definition.test(source)
        ? source.replace(definition, '$& window.' + name + 'Calls++;\n') + '\nwindow.' + name + 'Calls = 0;\n'
        : source,
    });
  }
  await page.goto(srv.base);
  await page.eval(`__h.addCustom('normal', () => __h.setEditorPhoto())`);
  await settle(page);
  assert.ok(await page.eval(`!!document.querySelector('#cutout-bulk-mount button')`), 'bulk launcher mounted');
  await page.eval(`document.querySelector('#cutout-bulk-mount button').click()`);
  await page.waitFor(`!!document.querySelector('#cutout-bulk input[value="birefnet-lite-fp32"]:enabled')`);
  await page.eval(`
    document.querySelector('#cutout-bulk [data-action="all"]').click();
    const lite = document.querySelector('#cutout-bulk input[value="birefnet-lite-fp32"]');
    if (!lite.checked) lite.click();
  `);
  await page.waitFor(`!!document.querySelector('#cutout-bulk [data-action="start"]:enabled')`);
  await page.eval(`document.querySelector('#cutout-bulk [data-action="start"]').click()`);
  await page.waitFor('typeof window.finishMask === "function"');
  await page.eval(`document.querySelector('#cutout-bulk [data-action="close"]').click();
    document.querySelector('#preview-grid .btn-edit-text').click()`);
  await page.waitFor(`document.querySelector('#card-edit-modal').open &&
    !document.querySelector('#card-edit-save-btn').disabled`);
  await page.eval(`__h.setValue(document.querySelector('#card-edit-name'), 'Unsaved edit')`);
  await settle(page);
  const counters = () => page.eval(`({ touchDeckCalls, requireEditorPublicationCalls, renderEditorCardCalls,
    paints: __h.paints(), name: document.querySelector('#card-edit-name').value,
    open: document.querySelector('#card-edit-modal').open })`);
  const before = await counters();
  assert.equal(before.name, 'Unsaved edit');
  assert.ok(before.open && before.renderEditorCardCalls > 0);
  await page.eval('finishMask()');
  await page.waitFor(`document.querySelector('#cutout-bulk-mount button').textContent.includes('1/1')`);
  assert.match(await page.eval(`document.querySelector('#cutout-bulk [data-action="results"]').textContent`), /Open 1/);
  await settle(page);
  assert.deepEqual(await counters(), before);
});
