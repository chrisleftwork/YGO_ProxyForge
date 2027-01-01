// Exercise both surfaces, the controller and queue in a temporary browser.
// Synthetic cards and an in-memory inference response need no artwork or weights.
import assert from 'node:assert/strict';
import test from 'node:test';
import { findChrome, startApp } from './_app_harness.mjs';

async function fixture() {
  const { createCutoutBulk } = await import('./js/cutout/bulk.js');
  const { createCutoutQueue } = await import('./js/cutout/jobs.js');
  const { createCutoutStore, resultKey } = await import('./js/project/cutout.js');
  const { attachmentIdOf } = await import('./js/project/attachments.js');
  const { mountCutoutStudio } = await import('./js/cutout/studio.js');
  const graphs = ['birefnet-lite-fp32', 'birefnet-full-fp16', 'toonout-fp16'].map((modelId, i) => ({
    name: ['Lite', 'Full', 'Missing'][i], pin: { modelId, recipeVersion: 1, weightDigest: String(i).repeat(64) },
    state: i === 2 ? 'missing' : 'ready',
  }));
  const rows = await Promise.all(['A', 'B', 'C'].map(async (tileId, i) => {
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = 8;
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = i ? 'red' : 'blue';
    ctx.fillRect(0, 0, 8, 8);
    const blob = await new Promise(resolve => canvas.toBlob(resolve));
    const original = { attachmentId: await attachmentIdOf(await blob.arrayBuffer()),
      byteLength: blob.size, mime: blob.type, width: 8, height: 8 };
    const name = 'Card ' + tileId;
    return {
      tileId, name, section: 'main', qty: i ? 1 : 2, canvas, blob,
      target: i === 1 ? null : { tileId, name, copyIds: i ? ['3'] : ['1', '2'], editGroupId: tileId, original },
      occupied: { foreground: i === 0 },
    };
  }));
  const inventory = { graphs, runtime: { available: true } };
  const host = document.getElementById('cutout-bulk-mount');
  const models = { getSnapshot: () => inventory, subscribe: () => () => {}, refresh: async () => inventory };
  const input = { original: rows[0].target.original, region: { kind: 'whole' } };
  const pin = graphs[0].pin;
  const provenance = { runtime: 'test', effectiveThreads: 1, alignment: null };
  const store = createCutoutStore();
  await store.publishResult({ key: resultKey(input, pin), input, pin, provenance },
    { width: 8, height: 8, samples: new Uint8Array(64).fill(128) }, { originalBytes: rows[0].blob });
  const readOriginal = async target => rows.find(row => row.tileId === target.tileId).blob;
  const gate = new Promise(resolve => { window.finish = resolve; });
  window.calls = [];
  const queue = createCutoutQueue({
    models, store, readOriginal,
    async fetchImpl(url, { body }) {
      const { attemptId, pin, original } = JSON.parse(body.get('meta'));
      const tile = rows.find(row => row.target?.original.attachmentId === original.attachmentId);
      window.calls.push(tile.tileId + '/' + graphs.find(g => g.pin.modelId === pin.modelId).name);
      await gate;
      if (pin.modelId === graphs[1].pin.modelId) return Response.json({}, { status: 503 });
      return new Response(new Uint8Array(64), { headers: {
        'Content-Type': 'application/octet-stream',
        'X-Cutout-Result': JSON.stringify({ attemptId, width: 8, height: 8, recipeVersion: 1, provenance }),
      } });
    },
  });
  const isCutoutTargetCurrent = target => rows.some(row => row.target === target);
  window.studio = mountCutoutStudio(document.getElementById('cutout-studio'), {
    queue, models, store, readCutoutOriginal: readOriginal, isCutoutTargetCurrent,
  });
  window.controller = createCutoutBulk({
    host, queue, models, store, listCutoutTargets: () => rows, isCutoutTargetCurrent,
    // The existing project fits. Only the projected additional results cross the limit.
    estimateArchive: () => ({ baseBytes: window.overLimit ? 512 * 1024 * 1024 - store.estimateBytes().knownBytes - 1024 : 0 }),
    openCardCutout: (target, options) => studio.open({ ...options, target }),
  });
  window.rebindFirst = () => {
    rows[0] = { ...rows[0], target: { ...rows[0].target } };
    controller.deckChanged();
  };
  window.q = selector => document.querySelector(selector);
  window.action = key => q('#cutout-bulk [data-action="' + key + '"]');
  window.choose = (name, value) => {
    const select = q('#cutout-bulk select[name="' + name + '"]');
    select.value = value;
    select.dispatchEvent(new Event('change'));
  };
  await studio.open({ target: rows[0].target, filmstrip: controller.deckFilmstrip() });
}

test('Cards navigation, bulk review, limits and partial progress use the same submitted tiles', {
  skip: findChrome() ? false : 'Chrome not installed', timeout: 30000,
}, async t => {
  const { page, srv, close } = await startApp();
  t.after(close);
  srv.rules.set('index.html', { transform: html => html.replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, '') });
  await page.goto(srv.base);
  await page.eval('(' + fixture + ')()');
  await page.waitFor('document.querySelectorAll(".cutout-strip-list button").length === 3');
  await page.eval(`q('[aria-label="Next card"]').click()`);
  await page.waitFor(`q('.cutout-strip-list [aria-current]').dataset.tileId === 'C'`);
  assert.equal(await page.eval(`q('[aria-label="Next card"]').disabled`), true);
  await page.eval('studio.close()');
  await page.eval(`q('#cutout-bulk-mount button').click(); q('[name=bulk-card][value=A]').click()`);
  assert.equal(await page.eval(`q('#cutout-bulk [name=mode]').value`), 'review');
  assert.equal(await page.eval(`q('[name=bulk-model][value=toonout-fp16]').disabled`), true);
  assert.match(await page.eval(`q('[data-field=count]').textContent`), /1 tile · 2 copies/);
  await page.eval(`action('all').click()`);
  assert.match(await page.eval(`q('[data-field=count]').textContent`), /2 tiles · 3 copies/);
  assert.match(await page.eval(`q('[data-field=estimate]').textContent`),
    /1 cached · 3 unique runs.*Estimated time \d+.*3 affected copies.*Worst-case project growth \d+.*Compression/s);
  await page.eval(`choose('mode','auto'); choose('preferred','birefnet-lite-fp32')`);
  assert.equal(await page.eval(`action('start').disabled`), true);
  await page.eval(`choose('foreground','replace')`);
  assert.match(await page.eval(`q('.bulk-warning').innerText`), /no editor Undo.*1 occupied foreground slot on Card A/s);
  await page.send('Emulation.setDeviceMetricsOverride', { width: 375, height: 680, deviceScaleFactor: 1, mobile: false });
  assert.equal(await page.eval(`q('#cutout-bulk').scrollWidth <= q('#cutout-bulk').clientWidth`), true);
  await page.send('Emulation.clearDeviceMetricsOverride');
  await page.eval(`window.overLimit = true; choose('mode','review')`);
  assert.equal(await page.eval(`action('start').disabled`), true);
  assert.match(await page.eval(`q('[data-field=estimate]').textContent`),
    /worst-case projection exceeds a project archive limit.*fewer cards or models/i);
  await page.eval(`window.overLimit = false; action('clear').click(); action('all').click();
    action('start').click(); action('pause').click()`);
  assert.deepEqual(await page.eval('window.calls'), []);
  assert.equal(await page.eval(`action('pause').textContent`), 'Resume');
  assert.equal(await page.eval(`action('results').textContent`), 'Open 1 result');
  await page.eval(`action('pause').click(); action('results').click()`);
  await page.waitFor(`q('.cutout-strip-list button') && !q('#cutout-bulk').open`);
  await page.eval(`q('[data-ed=overlay]').click(); q('.cutout-strip [aria-expanded]').click(); q('[aria-label="Next card"]').click()`);
  await page.waitFor(`q('.cutout-strip-list [aria-current]').dataset.tileId === 'C'`);
  assert.equal(await page.eval(`q('.cutout-strip-list').hidden`), true);
  assert.match(await page.eval(`q('.cutout-strip [role=status]').textContent`), /2 of 2.*Queued/);
  assert.equal(await page.eval(`q('[data-ed=overlay]').checked`), true);
  await page.eval(`finish()`);
  await page.waitFor(`q('#cutout-bulk-mount button').textContent.includes('4/4')`);
  assert.match(await page.eval(`q('.cutout-strip [role=status]').textContent`), /Partial.*1\/2/);
  await page.eval(`q('.cutout-strip [aria-expanded]').click()`);
  assert.deepEqual(await page.eval('window.calls.sort()'), ['A/Full', 'C/Full', 'C/Lite']);
  assert.match(await page.eval(`q('.cutout-strip [aria-current]').innerText`), /Card C.*Partial.*1\/2/s);
  assert.equal(await page.eval(`q('#cutout-bulk-mount button').textContent`), 'Bulk cutouts · 4/4');
  await page.eval(`q('[aria-label="Previous card"]').click()`);
  await page.waitFor(`q('.cutout-strip-list [aria-current]').dataset.tileId === 'A'`);
  assert.equal(await page.eval(`q('[data-ed=overlay]').checked`), false);
  await page.eval('studio.close()');
  await page.eval(`q('#cutout-bulk-mount button').click()`);
  assert.equal(await page.eval(`action('results').textContent`), 'Open 2 results');
  assert.equal(await page.eval(`action('retry').hidden`), false);
  await page.eval('rebindFirst()');
  assert.match(await page.eval(`q('.bulk-dashboard .bulk-list button:enabled').innerText`), /Card A.*Changed since batch/s);
  assert.equal(await page.eval(`action('results').textContent`), 'Open 2 results');
  await page.eval(`action('results').click()`);
  await page.waitFor(`q('.cutout-strip-list [aria-current]')`);
  assert.equal(await page.eval(`q('.cutout-strip-list [aria-current]').dataset.tileId`), 'C');
  assert.match(await page.eval(`q('.cutout-strip-list button').innerText`), /Changed since batch/);
  await page.eval(`q('.cutout-strip-list button').click()`);
  await page.waitFor(`q('.cutout-strip-list [aria-current]').dataset.tileId === 'A'`);
  await page.eval('studio.close()');
  await page.eval(`q('#cutout-bulk-mount button').click()`);
  await page.eval(`action('new').click(); controller.dispose()`);
  assert.deepEqual(page.errors, []);
});
