import test from 'node:test';
import assert from 'node:assert/strict';
import { findChrome, startApp } from './_app_harness.mjs';

test('Studio components retain native edits, link late results, and use the newest edge request', {
  skip: !findChrome() && 'needs Chrome',
}, async t => {
  const { srv, page, close } = await startApp();
  t.after(close);
  srv.rules.set('index.html', { transform: html => html.replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, '') });
  await page.send('Emulation.setDeviceMetricsOverride', {
    width: 1400, height: 1050, deviceScaleFactor: 1, mobile: false,
  });
  await page.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'no-preference' }] });
  await page.send('Page.navigate', { url: srv.base });
  await page.waitFor(`!!document.querySelector('#cutout-editor')`);
  await page.eval(`(async () => {
    const { createEditor } = await import('./js/cutout/editor.js');
    const { createComparisonViewer } = await import('./js/cutout/comparison.js');
    const { createEdgePreview } = await import('./js/cutout/edges.js');
    window.studio = document.querySelector('#cutout-studio');
    window.panel = document.querySelector('#cutout-comparison');
    window.root = document.querySelector('#cutout-editor');
    window.button = name => root.querySelector('[data-ed=' + name + ']');
    window.view = name => root.querySelector('[data-view=' + name + ']');
    window.source = document.createElement('canvas');
    source.width = 20; source.height = 12;
    const ctx = source.getContext('2d');
    ctx.fillStyle = '#198078'; ctx.fillRect(0, 0, source.width, source.height);
    window.changes = [];
    window.editor = createEditor(root, { onChange: state => changes.push(state) });
    window.chosen = [];
    window.viewer = createComparisonViewer(panel, { onChoose: id => chosen.push(id) });
    window.delivered = [];
    window.workerErrors = [];
    window.edges = createEdgePreview({
      onResult: ({generation, entries}) => delivered.push({generation, mask: Array.from(entries[0].mask)}),
      onError: error => workerErrors.push(error.message),
    });
    studio.showModal(); editor.load(source);
  })()`);

  async function draw(points) {
    const rect = await page.eval(`button('art').getBoundingClientRect().toJSON()`);
    const send = (type, [x, y]) => page.send('Input.dispatchMouseEvent', {
      type, x: rect.left + x * rect.width / 20, y: rect.top + y * rect.height / 12,
      button: 'left', buttons: type === 'mouseReleased' ? 0 : 1,
      clickCount: type === 'mouseMoved' ? 0 : 1,
    });
    await send('mousePressed', points[0]);
    for (const point of points.slice(1)) {
      await send('mouseMoved', point);
      await page.eval(`new Promise(requestAnimationFrame)`);
    }
    await send('mouseReleased', points.at(-1));
  }

  await page.eval(`button('region').click(); button('size').value = '1'`);
  await draw([[9.5, 5.5]]);
  await page.eval(`button('lasso').click()`);
  await draw([[1, 1], [4, 1], [4, 4], [1, 4]]);
  const lasso = await page.eval(`Array.from(editor.state().region).flatMap((v, i) => v ? [i, v] : [])`);
  assert.deepEqual(lasso,
    [21, 255, 22, 255, 23, 255, 41, 255, 42, 255, 43, 255, 61, 255, 62, 255, 63, 255, 109, 255]);

  await page.eval(`(() => {
    const {region} = editor.state();
    window.raw = new Uint8Array(240);
    raw[21] = 144; raw[22] = 80; raw[99] = 255;
    const adjusted = raw.slice(); adjusted[21] = 200;
    const accepted = new Uint8Array(240); accepted[109] = 178;
    editor.load(source, {region, accepted});
    editor.preview(raw, 'Synthetic', adjusted);
    button('remove').click(); button('size').value = '1';
  })()`);
  await draw([[1.5, 1.5]]);
  assert.deepEqual(await page.eval(`[editor.state().pending.raw[21], editor.state().pending.raw[99],
    editor.state().pending.corrections[21], editor.state().draft[21], editor.state().draft[22]]`), [144, 0, 2, 0, 80]);
  assert.equal(await page.eval(`button('undo').click(); editor.state().draft[21]`), 200);
  assert.equal(await page.eval(`button('redo').click(); editor.state().draft[21]`), 0);

  await page.eval(`(() => {
    view('draft').click(); button('animate').click(); button('overlay').click();
    const {region, accepted, pending, view: savedView, motion, overlay} = changes.at(-1);
    const {raw, corrections} = pending;
    const adjusted = raw.slice(); adjusted[21] = 200;
    editor.clear();
    editor.load(source, {region, accepted, pending: {raw, adjusted, corrections}, view: savedView, motion, overlay});
    editor.setEdgePending(true);
  })()`);
  assert.deepEqual(await page.eval(`button('accept').click(); [editor.state().view, editor.state().motion,
    editor.state().overlay, editor.state().draft[21], editor.state().draft[22],
    button('undo').disabled, button('accept').disabled]`), ['draft', false, false, 0, 80, true, true]);
  assert.deepEqual(await page.eval(`view('raw').click(); editor.adjust(editor.state().pending.raw.slice());
    [editor.state().view, editor.state().pending.corrections[21], editor.state().draft[21]]`), ['raw', 2, 0]);
  assert.deepEqual(await page.eval(`editor.setEdgePending(false); button('accept').click();
    [editor.state().pending, editor.state().accepted[21], editor.state().accepted[22], editor.state().accepted[109]]`),
    [null, 0, 80, 178]);

  await page.eval(`(() => {
    panel.showModal();
    viewer.open(source, null, ['full','lite','toon16','toon32'].map(id => ({id, name:id})));
    viewer.update('full', {mask:raw, selectable:true});
    viewer.update('lite', {status:'Running'});
    document.querySelector('[data-cv-mode=mask]').click();
    document.querySelector('[data-cv=native]').click();
    window.panes = [...panel.querySelectorAll('.cv-pane')];
    panes[0].dispatchEvent(new KeyboardEvent('keydown', {key:'ArrowRight', bubbles:true}));
    window.camera = panes.map(pane => pane.querySelector('canvas').style.transform);
    viewer.update('lite', {mask:raw.slice(), selectable:true});
    viewer.update('full', {selectable:false});
    panel.querySelector('button[data-model-id=full]').click();
  })()`);
  assert.deepEqual(await page.eval(`chosen`), []);
  await page.waitFor(`!panel.querySelector('button[data-model-id=lite]').disabled`, 6000, 'late pane paint');
  await page.eval(`panel.querySelector('button[data-model-id=lite]').click()`);
  assert.deepEqual(await page.eval(`(() => {
    const current = [...panel.querySelectorAll('.cv-pane')];
    const native = current[1].querySelector('canvas');
    return [current.length, current.every((pane,i) => pane === panes[i]),
      current.every((pane,i) => pane.querySelector('canvas').style.transform === camera[i]),
      native.width, native.height, native.getContext('2d').getImageData(1,1,1,1).data[0], chosen];
  })()`), [4, true, true, 20, 12, 144, ['lite']]);
  assert.equal(await page.eval(`viewer.close(); panel.close(); panel.querySelectorAll('.cv-pane').length`), 0);

  srv.rules.set('js/cutout/edge-worker.js', { holdGet: true });
  await page.eval(`window.edgeInput = {width:3,height:1,region:Uint8Array.of(255,255,0),
    entries:[{id:'native',raw:Uint8Array.of(160,0,120)}]};
    edges.request({...edgeInput,settings:{offset:0,blur:0}})`);
  await page.eval(`edges.request({...edgeInput,settings:{offset:-1,blur:0}});
    window.latest = edges.request({...edgeInput,settings:{offset:1,blur:0}})`);
  srv.release('js/cutout/edge-worker.js');
  await page.waitFor(`delivered.length || workerErrors.length`, 3000, 'edge worker');
  assert.deepEqual(await page.eval(`workerErrors`), []);
  assert.deepEqual(await page.eval(`delivered`), [{ generation: await page.eval('latest'), mask: [160, 160, 0] }]);
  assert.deepEqual(await page.eval(`Array.from(edgeInput.entries[0].raw)`), [160, 0, 120]);
  await page.eval(`edges.dispose(); editor.clear(); studio.close()`);
  assert.deepEqual(page.errors, []);
});
