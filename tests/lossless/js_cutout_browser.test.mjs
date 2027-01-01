// PF_QA_60=1 repeats gestures on 60 cards. PF_QA_60=bulk also repeats during simulated batch progress.
// PF_QA_LARGE=1 uses 1536px art. PF_QA_ORIGIN can point to an isolated local build.
import test from 'node:test';
import assert from 'node:assert/strict';
import { findChrome } from './_app_harness.mjs';
import { click, convertedDeck, openEditor, saveAndReopenProject } from './_cutout_browser.mjs';

const options = { skip: !findChrome() && 'Set CHROME to Chrome or Chromium', timeout: 120000 };
const bulk = process.env.PF_QA_60 === 'bulk';
const full = bulk || process.env.PF_QA_60 === '1';

// Time real input to the frame following publication to the visible draft canvas.
// Wait for each publication so a later input cannot claim an earlier preview.
async function sample(page, t, type, send) {
  await page.eval(`(() => {
    const ctx = document.querySelector('#card-edit-preview-canvas').getContext('2d');
    const draw = ctx.drawImage;
    const samples = window.previewTimes = [];
    let start;
    const input = event => { start = event.timeStamp; };
    document.addEventListener('${type}', input, true);
    ctx.drawImage = function (...args) {
      draw.apply(this, args);
      if (start == null) return;
      const time = start;
      start = null;
      requestAnimationFrame(() => samples.push(performance.now() - time));
    };
    window.endSample = () => {
      document.removeEventListener('${type}', input, true);
      delete ctx.drawImage;
    };
  })()`);
  for (let i = 0; i < (full ? 21 : 2); i++) {
    await send(i);
    await page.eval(`new Promise((resolve, reject) => {
      const deadline = performance.now() + 3000;
      function frame() {
        if (previewTimes.length > ${i}) resolve();
        else if (performance.now() > deadline) reject(new Error('Missing ${type} preview ${i} '+document.querySelector('#card-edit-preview-status').innerText));
        else requestAnimationFrame(frame);
      }
      frame();
    })`);
  }
  const times = await page.eval('endSample(); previewTimes.slice(1).sort((a,b) => a-b)');
  if (full) t.diagnostic(`${type} ms median ${((times[9]+times[10])/2).toFixed(1)}, p95 ${times[18].toFixed(1)}`);
}

async function gestures(page, t) {
  const start = new Date().toISOString();
  await openEditor(page);
  await page.eval("document.querySelector('#card-edit-name').focus()");
  await sample(page, t, 'input', () => page.send('Input.insertText', { text: 'i' }));
  await click(page, '#card-edit-cancel-btn');
  await page.waitFor("!document.querySelector('#card-edit-modal').open");
  await openEditor(page);
  await click(page, '#card-edit-artwork-tab');
  const before = await page.eval('__h.paints()');
  const [x, y] = await page.eval(`(() => {
    const r = document.querySelector('#card-edit-preview-canvas').getBoundingClientRect();
    return [r.x + r.width/2, r.y + r.height/2];
  })()`);
  const mouse = (type, dx) => page.send('Input.dispatchMouseEvent', {
    type, x: x + dx, y, button: 'left', buttons: type === 'mouseReleased' ? 0 : 1, clickCount: 1,
  });
  await mouse('mousePressed', 0);
  await sample(page, t, 'pointermove', i => mouse('mouseMoved', i % 2 ? 5 : 10));
  await mouse('mouseReleased', full ? 10 : 5);
  if (full) t.diagnostic(`Input window ${start} to ${new Date().toISOString()}`);
  return before;
}

test('converted placement saves without repainting unrelated tiles and typing refreshes the preview', options, async t => {
  const page = await convertedDeck(t, full ? 60 : 2, bulk ? { setup: fakeModels } : {});
  const before = await gestures(page, t);
  if (bulk) {
    await click(page, '#card-edit-cancel-btn');
    await page.waitFor("!document.querySelector('#card-edit-modal').open");
    await click(page, '#cutout-bulk-mount button');
    const model = '#cutout-bulk input[value=birefnet-lite-fp32]';
    await page.waitFor(`document.querySelector('${model}:enabled')`, 10000, 'model inventory');
    await click(page, '#cutout-bulk [data-action=all]');
    await page.eval(`for (const input of document.querySelectorAll('#cutout-bulk input[name=bulk-model]')) {
      if (input.checked !== input.matches('${model}')) input.click();
    }`);
    await page.waitFor("document.querySelector('#cutout-bulk [data-action=start]:enabled')", 15000, 'preflight');
    const [sync, frame] = await page.eval(`new Promise(resolve => {
      const button = document.querySelector('#cutout-bulk [data-action=start]');
      const start = performance.now();
      button.click();
      const sync = performance.now() - start;
      requestAnimationFrame(() => resolve([sync, performance.now() - start]));
    })`);
    t.diagnostic(`Bulk Start handler ${sync.toFixed(1)} ms, next frame ${frame.toFixed(1)} ms`);
    await page.waitFor('runs.length > 0', 10000, 'first mock job');
    await click(page, '#cutout-bulk [data-action=close]');
    const started = await page.eval('runs.length');
    assert.deepEqual(await gestures(page, t), before);
    const finished = await page.eval('runs.length');
    t.diagnostic(`Mock bulk jobs started before/after gestures: ${started}/${finished}`);
    assert.ok(finished > started && finished < 60, 'progress must overlap gestures and still have work left');
  }
  await click(page, '#card-edit-save-btn');
  await page.waitFor(`!document.querySelector('#card-edit-modal').open &&
    __h.paints()[0] > ${before[0]} && !document.querySelector('#export-pdf-btn').disabled`, full ? 60000 : 10000, 'placement saved');
  assert.deepEqual(await page.eval('__h.paints().slice(1)'), before.slice(1));
  await openEditor(page);
  assert.equal(await page.eval("document.querySelector('#card-edit-artwork-tab').disabled"), false);
  assert.deepEqual(page.errors, []);
});

// Only replace the model HTTP service. The real queue, store, worker and dialogs run.
function fakeModels(page) {
  return page.send('Page.addScriptToEvaluateOnNewDocument', { source: '(' + predictions + ')(' + bulk + ')' });
}

function predictions(simulateProgress) {
  const originalFetch = window.fetch.bind(window);
  const ids = ['birefnet-full-fp16', 'birefnet-lite-fp32', 'toonout-fp16', 'toonout-fp32'];
  const graphs = ids.map((modelId, i) => ({
    pin: { modelId, recipeVersion: 1, weightDigest: String(i).repeat(64) }, state: 'ready', byteLength: 100,
  }));
  window.runs = [];
  window.fetch = async (url, options) => {
    if (url === '/api/cutout/v1/models') {
      return Response.json({ runtime: { available: !window.offline }, graphs: window.offline ? [] : graphs });
    }
    if (url !== '/api/cutout/v1/run') return originalFetch(url, options);
    const { attemptId, original: { width, height }, pin } = JSON.parse(options.body.get('meta'));
    window.runs.push(pin.modelId);
    if (simulateProgress) await new Promise(resolve => setTimeout(resolve, 100));
    const raw = new Uint8Array(width * height);
    raw.fill(180 + ids.indexOf(pin.modelId), 0, raw.length / 3);
    return new Response(raw, { headers: {
      'Content-Type': 'application/octet-stream',
      'X-Cutout-Result': JSON.stringify({ attemptId, width, height, recipeVersion: 1,
        provenance: { runtime: 'fixture', effectiveThreads: 1, alignment: null } }),
    } });
  };
}

async function studio(page, selector) {
  await page.waitFor(`document.querySelector('${selector}:enabled')`, 5000, selector);
  await click(page, selector);
  await page.waitFor(`document.querySelector('#cutout-studio[open] #cutout-close:enabled') &&
    document.querySelector('#cutout-studio [data-ed=art]').width > 0`, 6000, 'Studio with original').catch(async error => {
    const status = await page.eval(`[...document.querySelectorAll('#cutout-feedback, #status-message')].map(el => el.innerText)`);
    throw new Error(`${error.message} from ${selector}: ${JSON.stringify([...status, ...page.errors])}`);
  });
}

async function closeStudio(page) {
  await click(page, '#cutout-close');
  await page.waitFor("!document.querySelector('#cutout-studio').open", 5000, 'draft checkpoint');
}

test('Studio brush and four cached edges survive immediate project Save and offline reopen', options, async t => {
  const size = process.env.PF_QA_LARGE === '1' ? 1536 : 128;
  const page = await convertedDeck(t, 1, { size, async setup(page) {
    await page.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] });
    await fakeModels(page);
  } });
  await studio(page, '.btn-cutout-studio');
  assert.equal(await page.eval("document.querySelector('#cutout-model').value"), 'all-four');
  await click(page, '[data-ed=brush]');
  const [x, y] = await page.eval(`(() => {
    const b = document.querySelector('#cutout-editor [data-ed=art]').getBoundingClientRect();
    return [b.x + b.width/2, b.y + b.height/2];
  })()`);
  const start = await page.eval('performance.now()');
  for (const type of ['mousePressed', 'mouseMoved', 'mouseReleased']) {
    await page.send('Input.dispatchMouseEvent', { type, x: type === 'mousePressed' ? x : x+8, y,
      button: 'left', buttons: type === 'mouseReleased' ? 0 : 1, clickCount: 1 });
  }
  assert.equal(await page.eval("document.querySelector('[data-ed=keep]').disabled"), false);
  const brush = await page.eval('performance.now()') - start;
  await click(page, '[data-ed=keep]');
  await page.waitFor("!document.querySelector('#cutout-run').disabled", 5000, 'ready models');
  await click(page, '#cutout-run');
  const choices = "document.querySelectorAll('#cutout-results button:enabled')";
  await page.waitFor(choices + '.length === 4', 10000, 'four results');
  await click(page, '[data-cv=native]');
  const sizes = await page.eval(`[...document.querySelectorAll('.cv-pane canvas:first-child')].map(c => [c.width, c.height, c.style.transform])`);
  assert.deepEqual(sizes, Array(4).fill([size, size, `translate(-${size/2}px, -${size/2}px) scale(1)`]));
  const edges = await page.eval(`new Promise((resolve, reject) => {
    const start = performance.now();
    __h.setValue(document.querySelector('#cutout-offset'), '3');
    __h.setValue(document.querySelector('#cutout-blur'), '1.2');
    if (${choices}.length) return reject(Error('Choice remained enabled during edge update'));
    function frame() {
      const elapsed = performance.now() - start;
      if (${choices}.length === 4) resolve(elapsed);
      else if (elapsed > 10000) reject(Error('Edge preview did not finish'));
      else requestAnimationFrame(frame);
    }
    requestAnimationFrame(frame);
  })`);
  t.diagnostic(`${size}px brush gesture incl. CDP ${brush.toFixed(1)} ms, four updated previews ${edges.toFixed(1)} ms`);
  await click(page, '#cutout-results button:enabled');
  await page.waitFor("!document.querySelector('[data-ed=accept]').disabled");
  assert.deepEqual(await page.eval('[runs.length, new Set(runs).size]'), [4, 4]);
  await closeStudio(page);
  await page.send('Page.addScriptToEvaluateOnNewDocument', { source: 'window.offline = true;' });
  await saveAndReopenProject(page);
  await openEditor(page);
  await studio(page, '#card-edit-cutout-btn');
  await page.waitFor("!document.querySelector('[data-ed=accept]').disabled", 5000, 'pending preview restored');
  assert.deepEqual(await page.eval(`['offset','blur'].map(id => +document.getElementById('cutout-'+id).value)`), [3, 1.2]);
  await click(page, '[data-ed=reject]');
  await click(page, '#cutout-editor [data-view=mask]');
  const center = await page.eval(`document.querySelector('[data-ed=art]').getContext('2d')
    .getImageData(${size/2},${size/2},1,1).data[0]`);
  assert.equal(center, 255, 'Reject preserves the manual selection beneath the pending pass');
  assert.deepEqual(await page.eval('runs'), []);
  await closeStudio(page);
  assert.equal(await page.eval("document.activeElement.id"), 'card-edit-cutout-btn');
  assert.deepEqual(page.errors, []);
});

test('Custom and Duplicate return from Studio to the unsaved form without adding a card', options, async t => {
  const page = await convertedDeck(t, 1);
  const paints = await page.eval('__h.paints()');
  for (const [mode, width] of [['Custom', 320], ['Duplicate', 128]]) {
    if (mode === 'Custom') await click(page, '#add-custom-card-btn');
    else await page.eval("[...document.querySelectorAll('#preview-grid button')].find(b => b.textContent === '⧉').click()");
    await page.waitFor(`document.querySelector('#card-edit-modal').open &&
      !document.querySelector('#card-edit-save-btn').disabled`, 10000, mode);
    if (mode === 'Custom') await page.eval('__h.setEditorPhoto()');
    await page.waitFor("!document.querySelector('#card-edit-save-btn').disabled");
    await page.eval(`__h.setValue(document.querySelector('#card-edit-name'), '${mode} draft')`);
    await studio(page, '#card-edit-cutout-btn');
    assert.equal(await page.eval("document.querySelector('[data-ed=art]').width"), width, mode);
    await closeStudio(page);
    assert.deepEqual(await page.eval(`[document.querySelector('#card-edit-modal').open,
      document.querySelector('#card-edit-name').value]`), [true, mode + ' draft']);
    await click(page, '#card-edit-cancel-btn');
    await page.waitFor("!document.querySelector('#card-edit-modal').open");
    assert.deepEqual(await page.eval('__h.paints()'), paints);
  }
  assert.deepEqual(page.errors, []);
});
