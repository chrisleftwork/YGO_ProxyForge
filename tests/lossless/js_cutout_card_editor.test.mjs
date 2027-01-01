import test from 'node:test';
import assert from 'node:assert/strict';
import {
  OVERFRAME_RECT, anchorFor, cutoutPlacement, defaultGroupImages, placeLayer, validateImagesRecord,
} from '../../js/art_placement.js';
import { findChrome, startApp } from './_app_harness.mjs';
import { convertedDeck, openEditor, click, saveAndReopenProject } from './_cutout_browser.mjs';
import { createDocumentArt } from '../../js/art_editor.js';
import { createArtStore } from '../../js/art_sources.js';
import { appendTiles, createDeck, duplicateAdd, tilesOf } from '../../js/deck_state.js';

const geometry = { width: 720, height: 1260, normalRect: [75, 180, 660, 510],
  isPendulum: true, backgroundFrame: 'normal', mainBorder: 'normal' };
const both = { foreground: 'add', background: 'add' };

test('Filmstrip lists linked alternate originals in one publication check and refuses stale reads', () => {
  const first = appendTiles(createDeck(), [
    { section: 'main', kind: 'catalog', canonicalId: '101', artworkId: '101', qty: 1 },
  ]).doc;
  const doc = duplicateAdd(first, tilesOf(first)[0].tileId, '102').doc;
  const store = createArtStore();
  const art = createDocumentArt(store);
  const holder = store.holder('fixture');
  const image = (n) => holder.add({ id: 'sha256:' + String(n).repeat(64), mime: 'image/png',
    widthPx: 4, heightPx: 3, byteLength: 1, bytes: Uint8Array.of(n) });
  const tiles = tilesOf(doc);
  tiles.forEach(({ tileId, artworkId }, i) => art.setBase(tileId, { artworkId, attachmentId: image(i + 1) }));
  art.setGroup(tiles[0].editGroupId, {
    ...defaultGroupImages(), foreground: { origin: 'upload', attachmentId: image(3) },
  });
  holder.release();
  let checks = 0;
  const sources = art.cutoutSources(doc, () => { checks++; });
  assert.equal(checks, 1);
  assert.deepEqual([...sources.keys()], tiles.map(tile => tile.tileId));
  const [a, b] = sources.values();
  assert.equal(a.cutoutOriginalId, undefined);
  assert.ok(a.occupied.foreground && a.foregroundId === b.foregroundId);
  assert.notEqual(a.baseOriginal.attachmentId, b.baseOriginal.attachmentId);
  assert.equal(a.original.attachmentId, a.foregroundId);
  assert.equal(b.original.attachmentId, b.foregroundId);
  assert.equal(b.readOriginal().size, 1);
  assert.equal(checks, 2);
  art.setBase(tiles[0].tileId, null);
  assert.throws(() => a.readOriginal(), { code: 'changed' });
  const uploaded = art.cutoutSources(doc, () => {}).get(tiles[0].tileId);
  assert.equal(uploaded.baseOriginal, null);
  assert.equal(uploaded.original.attachmentId, a.foregroundId);
  art.release();
  assert.throws(() => uploaded.readOriginal(), { code: 'changed' });
});

test('CutOut keeps top-anchored Pendulum placement in card coordinates and seeds Extended Art once', () => {
  const group = defaultGroupImages();
  const source = group.normal.foreground = { zoom: 1.37, dx: -0.12, dy: 0.04, opacity: 0.7 };
  const { width, height, normalRect } = geometry;
  const before = placeLayer(normalRect, width, height, source, anchorFor(geometry));
  const next = cutoutPlacement(group, both, geometry);
  assert.equal(group.mode, 'normal');
  assert.deepEqual(next.normal, group.normal);
  assert.equal(next.mode, 'overframe');
  assert.deepEqual(next.overframe.frameRegionOpacity, { outline: 0, title: 0, effect: 0.85 });
  assert.deepEqual(validateImagesRecord({ byEdit: [{ editGroupId: 'group-a', ...next }] }), []);
  for (const role of Object.keys(both)) {
    const layer = next.overframe[role];
    assert.equal(layer.opacity, source.opacity);
    const after = placeLayer(OVERFRAME_RECT, width, height, layer, anchorFor(geometry, next.mode));
    for (const key of Object.keys(before)) assert.ok(Math.abs(after[key] - before[key]) < 1e-9, key);
  }
  next.overframe.frameRegionOpacity.title = 0.35;
  next.foreground = { origin: 'upload', attachmentId: 'sha256:' + 'a'.repeat(64) };
  assert.throws(() => cutoutPlacement(next, both, geometry), { code: 'changed' });
  const again = cutoutPlacement(next, { foreground: 'replace', background: 'skip' }, geometry);
  assert.deepEqual(again, next);
});

test('CutOut checks slots independently and background alone leaves inherited artwork in normal mode', () => {
  const group = defaultGroupImages();
  group.normal.foreground.zoom = 2;
  const apply = (foreground, background) => cutoutPlacement(group, { foreground, background }, geometry);
  assert.throws(() => apply('skip', 'skip'), { code: 'changed' });
  assert.throws(() => apply('add', 'replace'), { code: 'changed' });
  const next = apply('skip', 'add');
  assert.equal(next.mode, 'normal');
  assert.equal(next.foreground, null);
  assert.deepEqual(next.overframe, group.overframe);
  assert.deepEqual(next.normal.background, group.normal.foreground);
});

test('Replace preserves independent background placement only for matching dimensions and mode', () => {
  const group = defaultGroupImages();
  group.background = { origin: 'upload', attachmentId: 'sha256:' + 'a'.repeat(64) };
  const original = { width: geometry.width, height: geometry.height };
  const choices = { foreground: 'skip', background: 'replace' };
  const placed = { zoom: 1.8, dx: 0.3, dy: -0.13, opacity: 0.4 };
  const replace = (backgroundOriginal) => cutoutPlacement(group, choices, { ...geometry, backgroundOriginal });
  group.normal.background = placed;
  assert.deepEqual(replace(original).normal.background, placed);
  assert.deepEqual(replace({ ...original, height: 320 }).normal.background,
    { ...group.normal.foreground, opacity: placed.opacity });
  choices.foreground = 'add';
  const switched = replace(original).overframe;
  assert.deepEqual(switched.background, { ...switched.foreground, opacity: placed.opacity });
  group.mode = 'overframe';
  group.overframe.background = placed;
  group.foreground = { ...group.background };
  choices.foreground = 'replace';
  assert.deepEqual(replace(original).overframe.background, placed);
  assert.deepEqual(replace({ ...original, width: 100 }).overframe.background,
    { ...group.overframe.foreground, opacity: placed.opacity });
});

test('CutOut stages both PNGs in a live creator with one Undo, preserving unsaved text and source', {
  skip: !findChrome() && 'Chrome unavailable', timeout: 60000,
}, async (t) => {
  const app = await startApp();
  t.after(() => app.close());
  const { page, srv } = app;
  await page.goto(srv.base);
  await page.eval(`(async () => {
    window.opening = (await import('./js/card_edit.js')).currentCutoutOpening;
    document.getElementById('add-custom-card-btn').click();
  })()`);
  await page.waitFor('!!opening() && !document.getElementById("card-edit-save-btn").disabled');
  assert.ok(await page.eval('opening().cutoutOriginalId === undefined'));
  await page.eval(`(async () => {
    window.stale = opening();
    __h.setValue(document.getElementById('card-edit-name'), 'Draft subject');
    await __h.setEditorPhoto();
  })()`);
  await page.waitFor('opening()?.original.width === 320');
  assert.ok(await page.eval('opening().cutoutOriginalId === null'));
  const result = await page.eval(`(async () => {
    const make = (width) => {
      const c = document.createElement('canvas');
      c.width = width; c.height = 320;
      return new Promise(resolve => c.toBlob(resolve));
    };
    const current = opening();
    window.uploadId = current.original.attachmentId;
    const choices = { foreground: 'replace', background: 'add' };
    const foreground = await make(320);
    const layers = { foreground, background: await make(12) };
    const invalid = await current.stage({ choices, layers });
    const unchanged = current.isCurrent() && !opening().occupied.background;
    layers.background = foreground;
    const staleApply = await stale.stage({ choices, layers });
    const applied = await current.stage({ choices, layers });
    return [invalid, unchanged, staleApply, applied, current.isCurrent(),
      current.original.attachmentId === opening().original.attachmentId, opening().occupied.background];
  })()`);
  assert.deepEqual(result, [false, true, false, true, false, true, true]);
  const click = (id) => page.eval(`document.getElementById('${id}').click()`);
  await click('card-edit-undo');
  await page.waitFor('opening()?.occupied.background === false');
  assert.ok(await page.eval('opening().cutoutOriginalId === null'));
  assert.equal(await page.eval("document.getElementById('card-edit-name').value"), 'Draft subject');
  assert.equal(await page.eval('opening().original.width'), 320);
  await click('card-edit-redo');
  await page.waitFor('opening()?.occupied.background && !document.getElementById("card-edit-save-btn").disabled');
  assert.ok(await page.eval('opening().cutoutOriginalId === uploadId && opening().original.attachmentId === uploadId'));
  await page.eval(`__h.setValue(document.getElementById('card-edit-card-type'), 'spell', ['change'])`);
  await page.waitFor('opening()?.occupied.background && !document.getElementById("card-edit-save-btn").disabled');
  assert.ok(await page.eval('opening().cutoutOriginalId === uploadId && opening().original.attachmentId === uploadId'));
  await click('card-edit-save-btn');
  await page.waitFor("!document.querySelector('#card-edit-modal').open && document.querySelectorAll('#preview-grid .proxy-card-item').length === 1");
  assert.deepEqual(page.errors, []);
});

async function pngFixture(page) {
  // Stand in only for the native service. The replacement role has transparent
  // corners, so reading it as the original after Add would fail the pixel check.
  await page.send('Page.addScriptToEvaluateOnNewDocument', { source: `(() => {
    const fetch = window.fetch.bind(window);
    window.fetch = async (url, init) => {
      if (url === '/api/health') return Response.json({ status: 'ok', engine: 'python-pillow-reportlab' });
      if (url !== '/api/cutout/v1/png') return fetch(url, init);
      const { original } = JSON.parse(init.body.get('meta'));
      const c = document.createElement('canvas');
      c.width = original.width; c.height = original.height;
      c.getContext('2d').fillRect(10, 10, 30, 30);
      return new Response(await new Promise(resolve => c.toBlob(resolve)));
    };
  })()` });
  await page.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] });
}

async function studio(page, selector, width) {
  await page.waitFor(`!!document.querySelector('${selector}:enabled')`, 6000, selector);
  await click(page, selector);
  await page.waitFor("!!document.querySelector('#cutout-studio[open] #cutout-close:enabled')", 6000, 'Studio original');
  assert.equal(await page.eval("document.querySelector('[data-ed=art]').width"), width);
}

async function originalPixel(page) {
  await click(page, '#cutout-editor [data-view=original]');
  return page.eval(`[...document.querySelector('[data-ed=art]').getContext('2d').getImageData(0, 0, 1, 1).data]`);
}

async function closeStudio(page) {
  await click(page, '#cutout-close');
  await page.waitFor("!document.querySelector('#cutout-studio').open");
}

async function upload(page, selector, width) {
  await page.eval(`(async () => {
    const c = document.createElement('canvas');
    c.width = c.height = ${width};
    const ctx = c.getContext('2d');
    ctx.fillStyle = 'rgb(10, 100, ${width})';
    ctx.fillRect(0, 0, c.width, c.height);
    const input = document.querySelector(${JSON.stringify(selector)});
    const transfer = new DataTransfer();
    transfer.items.add(new File([await new Promise(resolve => c.toBlob(resolve))], 'photo.png', { type: 'image/png' }));
    input.files = transfer.files;
    input.dispatchEvent(new Event('change', { bubbles: true }));
  })()`);
}

async function applySelection(page, foreground = 'replace', background = 'skip', copies = 1) {
  await click(page, '[data-ed=brush]');
  const { x, y } = await page.eval(`(() => {
    const r = document.querySelector('[data-ed=art]').getBoundingClientRect();
    return { x: r.x + r.width/2, y: r.y + r.height/2 };
  })()`);
  for (const type of ['mousePressed', 'mouseMoved', 'mouseReleased']) {
    await page.send('Input.dispatchMouseEvent', { type, x: type === 'mousePressed' ? x : x + 8, y,
      button: 'left', buttons: type === 'mouseReleased' ? 0 : 1, clickCount: 1 });
  }
  await click(page, '[data-ed=keep]');
  await click(page, '#cutout-apply');
  await page.waitFor("!!document.querySelector('#cutout-roles[open]')", 6000, 'Apply role selector');
  assert.match(await page.eval("document.querySelector('#cutout-affected').textContent"), new RegExp(copies + ' cop'));
  for (const [role, value] of Object.entries({ foreground, background })) {
    await page.eval(`__h.setValue(document.querySelector('#cutout-${role}'), '${value}')`);
  }
  assert.ok(await page.eval("!document.querySelector('#cutout-confirm').disabled"));
  await click(page, '#cutout-confirm');
  await page.waitFor("!document.querySelector('#cutout-studio').open", 6000, 'foreground applied');
}

test('A replacement creator photo keeps its Studio original and mask through Add, Split and offline reopen', {
  skip: !findChrome() && 'Chrome unavailable', timeout: 60000,
}, async (t) => {
  const app = await startApp();
  t.after(() => app.close());
  const { page, srv } = app;
  await pngFixture(page);
  await page.goto(srv.base);
  await click(page, '#add-custom-card-btn');
  await page.waitFor("document.querySelector('#card-edit-modal[open] #card-edit-save-btn:enabled')");
  await page.eval("import('./js/card_edit.js').then(m => { window.opening = m.currentCutoutOpening; })");
  for (const width of [160, 192]) {
    await upload(page, '#card-edit-modal .art-ed-source input[type=file]', width);
    await page.waitFor(`opening()?.original.width === ${width}`, 5000, 'replacement photo');
    const id = await page.eval('opening().original.attachmentId');
    await studio(page, '#card-edit-cutout-btn', width);
    await applySelection(page);
    assert.equal(await page.eval('opening().cutoutOriginalId'), id);
    assert.notEqual(await page.eval('opening().foregroundId'), id);
  }
  await page.waitFor("document.querySelector('#card-edit-save-btn:enabled')");
  await click(page, '#card-edit-save-btn');
  await page.waitFor("document.querySelectorAll('#preview-grid .proxy-card-item').length === 1 && document.querySelector('#export-pdf-btn:enabled')");
  // Save a checked split without entering Studio in the split draft. Both copies
  // should still point to the selected photo, even though the role holds a PNG.
  await click(page, '#preview-grid .qty-input + button');
  await page.waitFor("document.querySelector('#preview-grid .btn-split:not([hidden]):enabled') && !document.querySelector('#export-pdf-btn').disabled");
  await click(page, '#preview-grid .btn-split');
  await page.waitFor("document.querySelector('#card-edit-modal[open] #card-edit-save-btn:enabled') && !!opening()");
  assert.ok(await page.eval('opening().cutoutOriginalId === undefined && opening().occupied.foreground'));
  await click(page, '#card-edit-save-btn');
  await page.waitFor("document.querySelectorAll('#preview-grid .proxy-card-item').length === 2 && document.querySelector('#project-save-btn:enabled')");
  await saveAndReopenProject(page);
  for (const selector of ['.btn-cutout-studio', '.proxy-card-item + .proxy-card-item .btn-cutout-studio']) {
    await studio(page, selector, 192);
    assert.ok(await page.eval("!document.querySelector('#cutout-apply').disabled"), 'accepted mask restored');
    assert.deepEqual(await originalPixel(page), [10, 100, 192, 255]);
    await closeStudio(page);
  }
  assert.deepEqual(page.errors, []);
});

test('Two catalog copies use the uploaded photo through Cards Apply, Edit Save and offline reopen', {
  skip: !findChrome() && 'Chrome unavailable', timeout: 60000,
}, async (t) => {
  const page = await convertedDeck(t, 1, { setup: pngFixture });
  await click(page, '#preview-grid .qty-input + button');
  await page.waitFor("document.querySelector('.qty-input').value === '2' && !document.querySelector('#export-pdf-btn').disabled", 8000, 'two copies ready');
  const paints = await page.eval('__h.paints()[0]');
  await upload(page, '#preview-grid input[type=file]', 224);
  await page.waitFor(`__h.paints()[0] > ${paints} && !document.querySelector('#export-pdf-btn').disabled`, 10000, 'uploaded photo');
  await studio(page, '.btn-cutout-studio', 224);
  await applySelection(page, 'replace', 'skip', 2);
  await page.waitFor("!!document.querySelector('#card-edit-modal[open] #card-edit-save-btn:enabled')", 8000, 'staged preview ready');
  await page.eval("__h.setValue(document.querySelector('#card-edit-name'), 'Edited playset')");
  await page.waitFor("!document.querySelector('#card-edit-save-btn').disabled", 8000, 'name edited');
  await click(page, '#card-edit-save-btn');
  await page.waitFor("!document.querySelector('#card-edit-modal').open && !document.querySelector('#project-save-btn').disabled", 8000, 'edited catalog commit');
  await saveAndReopenProject(page);
  assert.equal(await page.eval("document.querySelector('.qty-input').value"), '2');
  await openEditor(page);
  assert.equal(await page.eval("document.querySelector('#card-edit-name').value"), 'Edited playset');
  await studio(page, '#card-edit-cutout-btn', 224);
  assert.ok(await page.eval("!document.querySelector('#cutout-apply').disabled"));
  assert.deepEqual(await originalPixel(page), [10, 100, 224, 255]);
  await closeStudio(page);
  assert.deepEqual(page.errors, []);
});

test('Converted card keeps its JPEG through paired Add, offline project reopen, Replace and removal', {
  skip: !findChrome() && 'Chrome unavailable', timeout: 60000,
}, async (t) => {
  const page = await convertedDeck(t, 2, { setup: pngFixture });
  await openEditor(page);
  const bindEditor = () => page.eval(`(async () => {
    window.opening = (await import('./js/card_edit.js')).currentCutoutOpening;
    window.replacePair = async () => {
      const { baseOriginal: original, stage } = opening();
      const c = document.createElement('canvas');
      c.width = original.width; c.height = original.height;
      const ctx = c.getContext('2d');
      const layer = (x) => {
        ctx.clearRect(0, 0, c.width, c.height);
        ctx.fillStyle = 'green';
        ctx.fillRect(x, 0, c.width / 2, c.height);
        return new Promise(resolve => c.toBlob(resolve));
      };
      return stage({ original, choices: { foreground: 'replace', background: 'replace' },
        layers: { foreground: await layer(0), background: await layer(c.width / 2) } });
    };
  })()`);
  await bindEditor();
  const original = await page.eval('opening().original');
  assert.equal(original.mime, 'image/jpeg');
  const verifyJpeg = async () => {
    await studio(page, '#card-edit-cutout-btn', original.width);
    const [red, , , alpha] = await originalPixel(page);
    assert.ok(red > 220 && alpha === 255, 'Studio reads the donor JPEG, including its opaque red corner');
    await closeStudio(page);
  };
  const saveAndReopen = async (restoreProject = false) => {
    await page.waitFor('!document.querySelector("#card-edit-save-btn").disabled', 10000, 'checked preview');
    const before = await page.eval('__h.paints()');
    await click(page, '#card-edit-save-btn');
    await page.waitFor(`!document.querySelector('#card-edit-modal').open && __h.paints()[0] > ${before[0]} &&
      !document.querySelector('#export-pdf-btn').disabled`, 12000, 'saved and ready for PDF');
    assert.equal(await page.eval('__h.paints()[1]'), before[1]);
    if (restoreProject) {
      await page.eval("[...document.querySelectorAll('#preview-grid button')].find(b => b.textContent === '⧉').click()");
      await page.waitFor('opening()?.source.kind === "prospective"', 10000, 'detached duplicate');
      await verifyJpeg();
      await click(page, '#card-edit-cancel-btn');
      await page.waitFor('!document.querySelector("#card-edit-modal").open && !document.querySelector("#project-save-btn").disabled');
      await saveAndReopenProject(page);
      await bindEditor();
    }
    await openEditor(page);
    assert.deepEqual(await page.eval('opening().baseOriginal'), original);
    await verifyJpeg();
  };
  let previous = null;
  const offsets = () => page.eval(`[...document.querySelectorAll('input[type=number][data-art-value=panX]')]
    .map(input => input.valueAsNumber)`);
  for (const choice of ['add', 'replace']) {
    if (choice === 'add') {
      await studio(page, '#card-edit-cutout-btn', original.width);
      await applySelection(page, 'add', 'add');
      await click(page, '#card-edit-artwork-tab');
      await click(page, '[data-art-action=background-only]');
      await page.eval(`for (const [role, x] of [['background', '-8'], ['foreground', '12']]) {
        __h.setValue(document.querySelector('input[type=range][data-art-value=panX][data-art-role=' + role + ']'), x);
      }`);
    } else assert.ok(await page.eval('replacePair()'));
    assert.deepEqual(await offsets(), [12, -8]);
    const id = await page.eval('opening().foregroundId');
    assert.notEqual(id, previous);
    await saveAndReopen(choice === 'add');
    assert.deepEqual(await offsets(), [12, -8]);
    assert.equal(await page.eval('opening().foregroundId'), id);
    assert.deepEqual(await page.eval('opening().occupied'), { foreground: true, background: true });
    previous = id;
  }
  await click(page, '#card-edit-artwork-tab');
  for (const action of ['use-card', 'remove-background']) {
    const selector = `[data-art-action="${action}"]`;
    assert.ok(await page.eval(`document.querySelector('${selector}').checkVisibility()`));
    await click(page, selector);
  }
  await saveAndReopen();
  assert.deepEqual(await page.eval('opening().occupied'), { foreground: false, background: false });
  assert.deepEqual(page.errors, []);
});

const editSave = '#card-edit-save-btn';
const cardTile = '#preview-grid .proxy-card-item';
const settledDeck = "!document.querySelector('#export-pdf-btn').disabled";

async function editTile(page, index) {
  await page.eval(`document.querySelectorAll('${cardTile} .btn-edit-text')[${index}].click()`);
  await checkedEdit(page, index);
}

async function checkedEdit(page, index) {
  await page.waitFor(`document.querySelector('#card-edit-modal').open && !!cutoutOpening() &&
    !document.querySelector('${editSave}').disabled`, 10000, `usable checked Edit on tile ${index + 1}`);
  await click(page, '#card-edit-artwork-tab');
}

async function saveEdit(page) {
  await click(page, editSave);
  await page.waitFor("!document.querySelector('#card-edit-modal').open", 10000, 'Edit Save');
}

async function saveAndClickTileControls(page, controls) {
  const wasPending = await page.eval(`new Promise((resolve, reject) => {
    const dialog = document.querySelector('#card-edit-modal');
    const observer = new MutationObserver(() => {
      if (dialog.open) return;
      observer.disconnect();
      clearTimeout(timeout);
      const pending = !(${settledDeck});
      for (const [index, selector] of ${JSON.stringify(controls)}) {
        document.querySelectorAll('${cardTile}')[index].querySelector(selector).click();
      }
      resolve(pending);
    });
    const timeout = setTimeout(() => {
      observer.disconnect();
      reject(new Error('Save did not close Edit'));
    }, 10000);
    observer.observe(dialog, { attributes: true, attributeFilter: ['open'] });
    document.querySelector('${editSave}').click();
  })`);
  assert.ok(wasPending, 'the next action is requested before PDF readiness');
}

async function saveAndImmediatelyEdit(page, next) {
  await saveAndClickTileControls(page, [[next, '.btn-edit-text']]);
  await checkedEdit(page, next);
}

function panInput(role, type) {
  return `input[type=${type}][data-art-value=panX][data-art-role=${role}]`;
}

async function setPan(page, role, pan) {
  await page.eval(`__h.setValue(document.querySelector(
    '${panInput(role, 'range')}'), '${pan}')`);
  await page.waitFor(`!document.querySelector('${editSave}').disabled`);
}

async function paintHashes(page, indices) {
  return page.eval(`Promise.all(${JSON.stringify(indices)}.map(index => {
    const tile = document.querySelectorAll('${cardTile}')[index];
    // Cards is hidden as a whole during Edit. Inspect the individual canvases
    // so a hidden primary cannot pass by keeping its old pixels in memory.
    const selected = [...tile.querySelectorAll('canvas.proxy-canvas')].reverse().find(canvas =>
      getComputedStyle(canvas).visibility === 'visible' && canvas.width > 0);
    if (!selected) return null;
    const pixels = __h.pixels(selected);
    return pixels.data.some((value, i) => i % 4 === 3 && value) ? __h.hash(pixels) : null;
  }))`);
}

test('rapid converted cutout edits keep visible art and checked artwork through offline reopen', {
  skip: !findChrome() && 'Chrome unavailable', timeout: 120000,
}, async (t) => {
  const page = await convertedDeck(t, 8, { setup: pngFixture });
  const bind = () => page.eval("import('./js/card_edit.js').then(m => { window.cutoutOpening = m.currentCutoutOpening; })");
  const source = () => page.eval(`(() => {
    const { original, foregroundId, backgroundOriginal, occupied } = cutoutOpening();
    return { original: original.attachmentId, foregroundId, backgroundId: backgroundOriginal?.attachmentId, occupied };
  })()`);
  await bind();
  for (const [index, foreground] of [[0, 'add'], [1, 'add'], [2, 'skip']]) {
    await editTile(page, index);
    await studio(page, '#card-edit-cutout-btn', 128);
    await applySelection(page, foreground, 'add');
    await page.waitFor(`!document.querySelector('${editSave}').disabled`);
    await saveEdit(page);
    await page.waitFor(settledDeck, 15000, 'initial cutout checked fronts');
  }
  const original = [];
  for (const index of [0, 1, 2]) {
    await editTile(page, index);
    original.push(await source());
    await click(page, '#card-edit-cancel-btn');
    await page.waitFor("!document.querySelector('#card-edit-modal').open");
  }
  assert.ok(original[2].backgroundId && !original[2].foregroundId, 'the third tile is background-only');
  const before = await paintHashes(page, [0, 1, 2]);
  assert.ok(before.every(Boolean), 'all three cutout tiles start visible');

  await editTile(page, 0);
  await setPan(page, 'foreground', 15);
  await saveAndImmediatelyEdit(page, 1);
  assert.deepEqual(await source(), original[1]);
  await setPan(page, 'foreground', -16);
  await saveAndImmediatelyEdit(page, 0);
  assert.deepEqual(await source(), original[0], 'the just-saved tile can immediately be edited again');
  const pending = await paintHashes(page, [0, 1, 2]);
  assert.ok(pending.every(Boolean), 'both edited tiles and the normal-mode cutout stay visible during the next Edit');
  await click(page, '#card-edit-cancel-btn');
  await page.waitFor(settledDeck, 15000, 'checked fronts reach PDF readiness');
  const after = await paintHashes(page, [0, 1, 2]);
  assert.notEqual(after[0], before[0]);
  assert.notEqual(after[1], before[1]);
  assert.equal(after[2], before[2]);

  await saveAndReopenProject(page);
  await bind();
  assert.deepEqual(await paintHashes(page, [0, 1, 2]), after);
  for (const index of [0, 1, 2]) {
    await editTile(page, index);
    assert.deepEqual(await source(), original[index]);
    if (index < 2) {
      assert.equal(await page.eval(`document.querySelector('${panInput('foreground', 'number')}').valueAsNumber`),
        [15, -16][index], 'the saved foreground placement reopens');
    }
    await studio(page, '#card-edit-cutout-btn', 128);
    assert.ok(await page.eval("!document.querySelector('#cutout-apply').disabled"), 'manual selection restored');
    await closeStudio(page);
    await click(page, '#card-edit-cancel-btn');
    await page.waitFor("!document.querySelector('#card-edit-modal').open");
  }
  await editTile(page, 2);
  await setPan(page, 'background', 9);
  await saveAndImmediatelyEdit(page, 2);
  assert.deepEqual(await source(), original[2]);
  assert.ok((await paintHashes(page, [0, 1, 2])).every(Boolean), 'a normal-mode Save also retains a visible preview');
  await click(page, '#card-edit-cancel-btn');
  await page.waitFor(settledDeck, 15000, 'reopened project remains ready for PDF');

  await editTile(page, 2);
  const studioName = await page.eval("document.querySelector('#card-edit-name').value");
  await click(page, '#card-edit-cancel-btn');
  await page.waitFor("!document.querySelector('#card-edit-modal').open");
  await editTile(page, 0);
  await setPan(page, 'foreground', 22);
  await page.eval(`(() => {
    const dialog = document.querySelector('#card-edit-modal');
    window.reopenedEdit = false;
    new MutationObserver(() => { if (dialog.open) window.reopenedEdit = true; })
      .observe(dialog, { attributes: true, attributeFilter: ['open'] });
  })()`);
  await saveAndClickTileControls(page, [[1, '.btn-edit-text'], [2, '.btn-cutout-studio']]);
  await page.waitFor(`document.querySelector('#cutout-studio').open &&
    document.querySelector('#cutout-name').textContent === ${JSON.stringify(studioName)} &&
    !document.querySelector('#cutout-apply').disabled`, 15000, 'Studio opens for the last requested card');
  assert.equal(await page.eval('reopenedEdit'), false, 'the superseded Edit does not open behind Studio');
  await closeStudio(page);
  await page.waitFor(settledDeck, 15000, 'the saved placement reaches PDF readiness after Studio');
  assert.equal(await page.eval('reopenedEdit'), false, 'closing Studio does not resurrect the superseded Edit');
  assert.deepEqual(page.errors, []);
});
