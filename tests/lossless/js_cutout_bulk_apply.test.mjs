import assert from 'node:assert/strict';
import test from 'node:test';
import { findChrome, settle, startApp } from './_app_harness.mjs';

function serviceFixture() {
  const fetch = window.fetch.bind(window);
  const pin = { modelId: 'birefnet-lite-fp32', recipeVersion: 1, weightDigest: 'a'.repeat(64) };
  window.bulkCalls = { inference: 0, png: 0, commits: 0 };
  window.fetch = async (url, options) => {
    if (url === '/api/health') return Response.json({ status: 'ok', engine: 'python-pillow-reportlab', api: 3 });
    if (url === '/api/cutout/v1/models') {
      return Response.json({ runtime: { available: true }, graphs: [{ pin, state: 'ready', byteLength: 100 }] });
    }
    if (url === '/api/cutout/v1/run') {
      const { attemptId, original: { width, height } } = JSON.parse(options.body.get('meta'));
      window.bulkCalls.inference++;
      return new Promise(resolve => {
        window.finishMask = () => resolve(new Response(new Uint8Array(width * height).fill(127), {
          headers: { 'Content-Type': 'application/octet-stream', 'X-Cutout-Result': JSON.stringify({
            attemptId, width, height, recipeVersion: 1,
            provenance: { runtime: 'fixture', effectiveThreads: 1, alignment: null },
          }) },
        }));
      });
    }
    if (url === '/api/cutout/v1/png') {
      const { items } = JSON.parse(options.body.get('meta'));
      if (!['foreground', 'background'].includes(items[0].roles.join())) throw new Error('Unexpected layer choice');
      window.bulkCalls.png++;
      const blob = options.body.get('original');
      if (window.holdPng) {
        window.holdPng = false;
        return new Promise(resolve => { window.releasePng = () => resolve(new Response(blob)); });
      }
      return new Response(blob);
    }
    return fetch(url, options);
  };
}

const options = {
  skip: findChrome() ? false : 'Chrome unavailable', timeout: 60000,
};
const launcher = '#cutout-bulk-mount button';
const dashboardRows = '#cutout-bulk .bulk-dashboard .bulk-list button';
const studio = '#cutout-studio';
const studioButton = '#preview-grid .btn-cutout-studio';
const editButton = '#preview-grid .btn-edit-text';
const click = (page, selector, index = 0) => page.eval(`document.querySelectorAll(${JSON.stringify(selector)})[${index}].click()`);

async function cards(t, count = 2) {
  const { page, srv, close } = await startApp();
  t.after(close);
  await page.send('Page.addScriptToEvaluateOnNewDocument', { source: '(' + serviceFixture + ')()' });
  srv.rules.set('js/app.js', {
    transform: source => source.replace(/function touchDeck\(.*\) \{/, '$& window.bulkCalls.commits++;') + `
      window.bulkDraft = index => {
        const { target } = listCutoutTargets()[index];
        return target && cutoutStore.loadDraft(target);
      };`,
  });
  await page.goto(srv.base);
  await page.eval(`(async () => {
    for (let i = 0; i < ${count}; i++) await __h.addCustom('normal', async () => {
      __h.setValue(document.querySelector('#card-edit-name'), 'Batch card ' + (i + 1));
      await __h.setEditorPhoto();
    });
    window.bulkAction = name => document.querySelector('#cutout-bulk [data-action="' + name + '"]');
  })()`);
  await settle(page);
  return page;
}

async function startBatch(page, { count = 2, role = 'background', choice = 'add' } = {}) {
  await click(page, launcher);
  await page.waitFor(`!!document.querySelector('#cutout-bulk input[value="birefnet-lite-fp32"]:enabled')`);
  await page.eval(`
    const choose = (name, value) => __h.setValue(document.querySelector('#cutout-bulk select[name="' + name + '"]'), value, ['change']);
    document.querySelectorAll('#cutout-bulk input[name="bulk-card"]').forEach((input, i) => {
      if (i < ${count} && !input.checked) input.click();
    });
    choose('mode', 'auto');
    choose('preferred', 'birefnet-lite-fp32');
    choose(${JSON.stringify(role)}, ${JSON.stringify(choice)});
  `);
  assert.equal(await page.eval(`bulkAction('start').disabled ? document.querySelector('#cutout-bulk [data-field="estimate"]').textContent : ''`), '');
  await page.eval(`bulkAction('start').click()`);
  await page.waitFor(`typeof window.finishMask === 'function'`);
  await page.eval(`bulkAction('close').click()`);
}

async function editName(page, index, name) {
  await click(page, editButton, index);
  await page.waitFor(`document.querySelector('#card-edit-modal').open && !document.querySelector('#card-edit-save-btn').disabled`);
  await page.eval(`__h.setValue(document.querySelector('#card-edit-name'), ${JSON.stringify(name)})`);
  await settle(page);
}

async function finishMask(page) {
  await page.eval('finishMask()');
  await page.waitFor(`bulkAction('results').textContent.includes('Open 2')`);
}

async function settledRows(t, page, applied) {
  await click(page, launcher);
  try {
    await page.waitFor(`Array.from(document.querySelectorAll(${JSON.stringify(dashboardRows)}))
      .filter(button => button.textContent.includes('Applied')).length === ${applied}`, 8000, `${applied} applied rows`);
  } catch (error) {
    t.diagnostic(await page.eval(`document.querySelector('#cutout-bulk .bulk-dashboard').textContent`));
    for (const message of page.console.filter(({ text }) => text.startsWith('[CutOut] Batch'))) {
      t.diagnostic(message.text);
    }
    throw error;
  }
  return page.eval(`Array.from(document.querySelectorAll(${JSON.stringify(dashboardRows)}), row => row.innerText)`);
}

async function studioFor(page, index) {
  await click(page, studioButton, index);
  await page.waitFor(`document.querySelector('${studio}').open && document.querySelector('#cutout-close:enabled') &&
    document.querySelector('[data-ed=art]').width === 320`, 8000, 'Studio artwork and controls');
}

async function dab(page) {
  const [x, y] = await page.eval(`(() => {
    const art = document.querySelector('[data-ed=art]').getBoundingClientRect();
    const stage = document.querySelector('[data-ed=stage]').getBoundingClientRect();
    return [(Math.max(art.left, stage.left) + Math.min(art.right, stage.right)) / 2,
      (Math.max(art.top, stage.top) + Math.min(art.bottom, stage.bottom)) / 2];
  })()`);
  for (const type of ['mousePressed', 'mouseReleased']) {
    await page.send('Input.dispatchMouseEvent', { type, x, y, button: 'left', clickCount: 1 });
  }
}

test('auto-apply waits for Edit and publishes both eligible targets in one revision', options, async t => {
  const page = await cards(t);
  await startBatch(page);
  await editName(page, 0, 'Unsaved name');
  const before = await page.eval('bulkCalls.commits');
  const paints = await page.eval('__h.paints()');
  await finishMask(page);
  assert.deepEqual(await page.eval('bulkCalls'), { inference: 1, png: 0, commits: before });
  assert.equal(await page.eval(`document.querySelector('#card-edit-name').value`), 'Unsaved name');
  await click(page, '#card-edit-cancel-btn');
  await page.waitFor(`!document.querySelector('#card-edit-modal').open`);
  await settledRows(t, page, 2);
  await page.waitFor(`__h.paints().every((count, i) => count > ${JSON.stringify(paints)}[i])`, 5000, 'both committed tiles to repaint');
  assert.deepEqual(await page.eval('bulkCalls'), { inference: 1, png: 2, commits: before + 1 });
  assert.deepEqual(page.errors, []);
});

test('auto-apply waits for Studio to save a pending correction and sends that card to review', options, async t => {
  const page = await cards(t);
  await startBatch(page);
  await studioFor(page, 0);
  const before = await page.eval('bulkCalls.commits');
  await finishMask(page);
  assert.deepEqual(await page.eval('bulkCalls'), { inference: 1, png: 0, commits: before });
  await page.waitFor(`!document.querySelector('#cutout-compare').disabled`);
  await click(page, '#cutout-compare');
  await page.waitFor(`document.querySelector('#cutout-results button:enabled')`);
  await click(page, '#cutout-results button:enabled');
  await page.waitFor(`!document.querySelector('#cutout-comparison').open && !document.querySelector('[data-ed=accept]').disabled`);
  await click(page, '[data-ed=remove]');
  await dab(page);
  assert.deepEqual(await page.eval('bulkCalls'), { inference: 1, png: 0, commits: before });
  await click(page, '#cutout-close');
  await page.waitFor(`!document.querySelector('${studio}').open`, 5000, 'Studio checkpoint and close');
  const rows = await settledRows(t, page, 1);
  assert.match(rows[0], /draft|review/i);
  assert.match(rows[1], /Applied/);
  await page.waitFor(`bulkDraft(0)?.pending?.correctionsId`, 5000, 'preserved pending correction');
  assert.deepEqual(await page.eval('bulkCalls'), { inference: 1, png: 1, commits: before + 1 });
  assert.deepEqual(page.errors, []);
});

test('saving an unrelated edit before and during PNG preparation preserves the two eligible writes', options, async t => {
  const page = await cards(t, 3);
  await startBatch(page);
  await editName(page, 2, 'Saved while results wait');
  const before = await page.eval('bulkCalls.commits');
  await finishMask(page);
  assert.deepEqual(await page.eval('bulkCalls'), { inference: 1, png: 0, commits: before });
  await page.eval('window.holdPng = true');
  await click(page, '#card-edit-save-btn');
  await page.waitFor(`!document.querySelector('#card-edit-modal').open && typeof window.releasePng === 'function'`, 8000, 'a PNG pending after Save');
  await editName(page, 2, 'Saved again during PNG');
  await click(page, '#card-edit-save-btn');
  await page.waitFor(`!document.querySelector('#card-edit-modal').open`);
  await page.eval('releasePng()');
  await settledRows(t, page, 2);
  assert.deepEqual(await page.eval('bulkCalls'), { inference: 1, png: 2, commits: before + 3 });
  assert.deepEqual(page.errors, []);
});

test('auto-apply Replace preserves an accepted Studio correction and applies the other card', options, async t => {
  const page = await cards(t);
  await studioFor(page, 0);
  await click(page, '[data-ed=region]');
  await dab(page);
  await page.waitFor(`!document.querySelector('[data-ed=keep]').disabled && !document.querySelector('[data-ed=keep]').hidden`);
  await click(page, '[data-ed=keep]');
  await click(page, '#cutout-close');
  await page.waitFor(`!document.querySelector('${studio}').open`, 5000, 'manual draft saved');
  const accepted = await page.eval(`bulkDraft(0)?.acceptedMaskId`);
  assert.ok(accepted);
  await startBatch(page, { role: 'foreground', choice: 'replace' });
  const before = await page.eval('bulkCalls.commits');
  await finishMask(page);
  const rows = await settledRows(t, page, 1);
  assert.match(rows[0], /draft|review/i);
  assert.match(rows[1], /Applied/);
  await page.waitFor(`bulkDraft(0)?.acceptedMaskId === ${JSON.stringify(accepted)}`, 5000, 'preserved kept selection');
  assert.deepEqual(await page.eval('bulkCalls'), { inference: 1, png: 1, commits: before + 1 });
  assert.deepEqual(page.errors, []);
});
