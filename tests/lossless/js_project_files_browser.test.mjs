// Node 22+ and Chrome/Chromium (or CHROME). Only synthetic project data is used.
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { openArchive } from '../../js/project/archive.js';
import { findChrome, launchChrome, sleep, startApp } from './_app_harness.mjs';

const options = { skip: !findChrome() && 'Set CHROME to Chrome or Chromium', timeout: 120000 };
const nameInput = '#project-name-input';
const openButton = '#project-open-btn';
const saveButton = '#project-save-btn';
const fileInput = '#project-file-input';
const declaration = 'assets/runtime-resources.json';
const dialog = '#project-modal[open]';
const button = value => `${dialog} button[value="${value}"]`;
const status = 'document.querySelector("#project-status").textContent.trim()';
const query = selector => `document.querySelector(${JSON.stringify(selector)})`;
const readName = page => page.eval(`${query(nameInput)}.value.normalize('NFC')`);

async function click(page, selector) {
  const target = query(selector);
  await page.waitFor(`${target}?.checkVisibility() && !${target}.disabled`, 15000, selector);
  const [x, y] = await page.eval(`(() => {
    const el = ${target};
    el.scrollIntoView({ block: 'center' });
    const bounds = el.getBoundingClientRect();
    return [bounds.x + bounds.width / 2, bounds.y + bounds.height / 2];
  })()`);
  for (const type of ['mousePressed', 'mouseReleased']) {
    await page.send('Input.dispatchMouseEvent', { type, x, y, button: 'left', clickCount: 1 });
  }
}

async function poll(observe, label) {
  const deadline = Date.now() + 15000;
  do {
    const value = await observe();
    if (value) return value;
    await sleep(50);
  } while (Date.now() < deadline);
  throw new Error(`Timed out waiting for ${label}`);
}

async function setup(scope) {
  const folder = await fs.mkdtemp(path.join(os.tmpdir(), 'pf-project-browser-'));
  const downloads = path.join(folder, 'downloads');
  await fs.mkdir(downloads);
  let app;
  scope.after(async () => {
    try {
      await app?.close();
    } finally {
      await fs.rm(folder, { recursive: true, force: true });
    }
  });
  app = await startApp({ launch: () => launchChrome({ downloadPath: downloads }) });
  const { page, srv } = app;
  const chosen = [];
  const started = [];
  const progress = new Map();
  page.on('Page.fileChooserOpened', event => chosen.push(event));
  page.on('Page.downloadWillBegin', event => started.push(event));
  page.on('Page.downloadProgress', event => progress.set(event.guid, event.state));
  await page.send('DOM.enable');
  await page.send('Page.setInterceptFileChooserDialog', { enabled: true });
  await page.goto(srv.base);
  await page.eval(`__h.setValue(document.querySelector('#lang-select'), 'en')`);
  await page.send('Page.addScriptToEvaluateOnNewDocument', { source: 'window.showSaveFilePicker = undefined;' });
  await page.eval('window.showSaveFilePicker = undefined');

  async function select(file) {
    const n = chosen.length;
    await click(page, openButton);
    const { backendNodeId, mode } = await poll(() => chosen[n], 'Chrome file chooser');
    assert.equal(mode, 'selectSingle');
    const { node } = await page.send('DOM.describeNode', { backendNodeId });
    assert.ok(node.attributes.includes(fileInput.slice(1)));
    assert.ok(!node.attributes.includes('accept'), 'the chooser permits nonstandard extensions');
    await page.send('DOM.setFileInputFiles', { backendNodeId, files: [file] });
  }

  async function save(expected) {
    const n = started.length;
    await click(page, saveButton);
    const event = await poll(() => started[n], 'Chrome download start');
    assert.equal(event.suggestedFilename.normalize('NFC'), expected);
    await poll(() => progress.get(event.guid) === 'completed', 'Chrome download completion');
    assert.equal(started.length, n + 1);
    const entries = await fs.readdir(downloads);
    const entry = entries.find(filename => filename.normalize('NFC') === expected);
    assert.ok(entry, `Expected ${expected} on disk. Found ${entries.join(', ')}`);
    const file = path.join(downloads, entry);
    return { file, bytes: await fs.readFile(file) };
  }

  return { page, srv, folder, downloads, started, select, save };
}

async function setName(page, value) {
  await page.eval(`${query(nameInput)}.focus(); ${query(nameInput)}.select()`);
  await page.send('Input.insertText', { text: value });
  assert.equal(await readName(page), value);
}

async function addCard(page, label) {
  await page.eval(`__h.addCustom('spell', () => {
    __h.setValue(document.querySelector('#card-edit-name'), ${JSON.stringify(label)});
  })`);
  await page.waitFor(`!${query(saveButton)}.disabled`);
}

async function waitStatus(page, text) {
  await page.waitFor(`${status}.includes(${JSON.stringify(text)})`, 15000, text).catch(async error => {
    throw new Error(`${error.message}. Project status was ${JSON.stringify(await page.eval(status))}`);
  });
}

async function replace(page, expected) {
  await click(page, button('replace'));
  await page.waitFor(`!${query(dialog)} && ${query(nameInput)}.value.normalize('NFC') === ${JSON.stringify(expected)}
    && document.querySelector('#preview-grid .proxy-card-item')`, 15000, `installed project named ${expected}`);
}

async function changePDFScale(page) {
  await page.eval(`(() => {
    const scale = document.querySelector('#pdf-scale');
    __h.setValue(scale, scale.value === '100' ? '95' : '100', ['input']);
  })()`);
}

test('Open restores the filename, fallback downloads keep their extension and reopen from disk', options, async t => {
  const { page, srv, folder, downloads, select, save } = await setup(t);
  await addCard(page, 'Synthetic project fixture');
  const stem = 'Épreuve v2.7 42';
  await setName(page, stem);
  const seed = await save(`${stem}.pfproject`);
  const legacy = path.join(folder, `${stem}.pfproject-2`);
  const malformed = path.join(folder, 'Invalid.pfproject');
  await fs.copyFile(seed.file, legacy);
  await fs.writeFile(malformed, 'Malformed project');
  const { manifest } = await openArchive(seed.bytes);
  assert.equal(manifest.records.deck.data.copies.length, 1);

  await page.goto(srv.base);
  assert.equal(await readName(page), '');
  await select(seed.file);
  await page.waitFor(`${query(button('replace'))}?.checkVisibility()`);
  assert.equal(await readName(page), '');
  await replace(page, stem);
  const numbered = await save(`${stem}-2.pfproject`);
  assert.deepEqual(await fs.readFile(seed.file), seed.bytes, 'opening and re-saving preserves the first file');
  assert.deepEqual(numbered.bytes, seed.bytes);

  await select(legacy);
  await replace(page, `${stem}-2`);
  const legacySave = await save(`${stem}-2-2.pfproject`);
  assert.deepEqual(legacySave.bytes, seed.bytes);

  const changed = 'Nouvelle édition 3.5 70';
  await setName(page, `${changed}.pfproject`);
  const edited = await save(`${changed}.pfproject`);
  const repeated = await save(`${changed}-2.pfproject`);
  assert.deepEqual(repeated.bytes, edited.bytes);
  assert.deepEqual(edited.bytes, seed.bytes, 'a different name does not edit project contents');
  assert.equal((await fs.readdir(downloads)).length, 5);

  await page.goto(srv.base);
  await select(repeated.file);
  await replace(page, `${changed}-2`);
  const before = await page.eval('__h.hashes()');

  // CDP asks Chrome to dispatch its trusted file chooser cancellation event.
  await page.eval(`${query(fileInput)}.addEventListener('cancel', event => window.__fileChooserCancelled = event.isTrusted, { once: true })`);
  await page.send('Page.setInterceptFileChooserDialog', { enabled: true, cancel: true });
  await click(page, openButton);
  await page.waitFor('window.__fileChooserCancelled === true');
  await page.send('Page.setInterceptFileChooserDialog', { enabled: true, cancel: false });
  assert.equal(await readName(page), `${changed}-2`);
  assert.equal(await page.eval(`!!${query(dialog)}`), false);

  await select(seed.file);
  await click(page, button('cancel'));
  await waitStatus(page, 'Opening cancelled');
  assert.equal(await readName(page), `${changed}-2`);
  await select(malformed);
  await click(page, button('close'));
  await waitStatus(page, "This project can't be opened");

  srv.rules.set(declaration, { holdGet: true });
  await select(seed.file);
  await poll(() => srv.held(declaration), 'Open validation waiting for the declaration');
  await changePDFScale(page);
  srv.release(declaration);
  await waitStatus(page, 'The current project changed meanwhile');
  assert.equal(await page.eval(`!!${query(dialog)}`), false);
  assert.equal(await readName(page), `${changed}-2`);
  assert.deepEqual(await page.eval('__h.hashes()'), before);
});

// Replace just the OS picker. The production writer writes to a real private Chrome OPFS handle.
function mockPicker() {
  const state = window.__projectPicker = { requests: [] };
  window.showSaveFilePicker = options => new Promise((resolve, reject) => {
    state.requests.push({ options, active: navigator.userActivation.isActive });
    state.resolve = resolve;
    state.reject = reject;
  });
}

test('native Save As cancellation, replacement and write errors use one delivery attempt', options, async t => {
  const { page, srv, folder, downloads, started, select } = await setup(t);
  await addCard(page, 'Synthetic native fixture');
  await setName(page, 'Native 7');
  await page.eval(`(async () => {
    (${mockPicker})();
    const folder = await navigator.storage.getDirectory();
    const handle = window.__projectFile = await folder.getFileHandle('Native chosen.pfproject', { create: true });
    const old = await handle.createWritable();
    await old.write('old contents');
    await old.close();
  })()`);
  const claim = async n => {
    await page.waitFor(`__projectPicker.requests.length === ${n} || ${query(button('choose'))}?.checkVisibility()`);
    if (await page.eval(`${query(button('choose'))}?.checkVisibility() ?? false`)) await click(page, button('choose'));
    await page.waitFor(`__projectPicker.requests.length === ${n}`);
    const call = await page.eval('__projectPicker.requests.at(-1)');
    assert.equal(call.active, true);
    assert.deepEqual(call.options.types.flatMap(type => Object.values(type.accept).flat()), ['.pfproject']);
    return call.options.suggestedName;
  };
  const request = async n => {
    await click(page, saveButton);
    return claim(n);
  };
  const acceptReplacement = () => page.eval(`(async () => {
    // Emulate the local picker truncating an existing file before returning it.
    const cleared = await __projectFile.createWritable();
    await cleared.close();
    __projectPicker.resolve(__projectFile);
  })()`);
  const record = () => page.eval(`(async () => {
    const { openArchive } = await import('./js/project/archive.js');
    const { manifest } = await openArchive(await __projectFile.getFile());
    return manifest.records;
  })()`);

  srv.rules.set(declaration, { holdGet: true });
  await click(page, saveButton);
  await poll(() => srv.held(declaration), 'Save validation waiting for the declaration');
  assert.equal(await page.eval('__projectPicker.requests.length'), 0, 'offer no picker during validation');
  await changePDFScale(page);
  srv.release(declaration);
  await waitStatus(page, 'The current project changed meanwhile');
  assert.equal(await page.eval('__projectPicker.requests.length'), 0);
  assert.equal(await page.eval('__projectFile.getFile().then(file => file.text())'), 'old contents');

  await page.waitFor('!navigator.userActivation.isActive', 10000, 'first activation to expire');
  await page.eval(`${query(saveButton)}.click()`);
  await page.waitFor(`${query(button('choose'))}?.checkVisibility()`);
  assert.equal(await page.eval('__projectPicker.requests.length'), 0, 'wait for a fresh gesture');
  assert.equal(await claim(1), 'Native 7.pfproject');

  await page.eval(`__projectPicker.reject(new DOMException('Cancelled by fixture', 'AbortError'))`);
  await waitStatus(page, 'Save cancelled');
  assert.equal(await readName(page), 'Native 7');
  assert.deepEqual(await fs.readdir(downloads), []);
  assert.equal(started.length, 0);

  assert.equal(await request(2), 'Native 7.pfproject');
  await acceptReplacement();
  await waitStatus(page, 'Saved project to Native chosen.pfproject');
  assert.equal(await readName(page), 'Native chosen');
  const saved = await record();
  assert.equal(saved.deck.data.copies.length, 1);

  assert.equal(await request(3), 'Native chosen.pfproject');
  // While the mock picker is open, simulate a concurrent app update to the live project.
  await changePDFScale(page);
  await setName(page, 'Next draft');
  await acceptReplacement();
  await waitStatus(page, 'Saved project to Native chosen.pfproject');
  assert.equal(await readName(page), 'Next draft');
  assert.deepEqual(await record(), saved, 'the accepted Save finishes writing its checked snapshot');

  assert.equal(await request(4), 'Next draft.pfproject');
  await page.eval(`__projectPicker.resolve({ name: 'Native chosen.pfproject', createWritable() {
    throw new DOMException('Fixture write failure', 'AbortError');
  } })`);
  await waitStatus(page, 'may be incomplete');
  assert.equal(started.length, 0, 'a native write failure must not download another copy');
  assert.deepEqual(await fs.readdir(downloads), []);

  const candidate = path.join(folder, 'Candidate.pfproject');
  const encoded = await page.eval(`__projectFile.getFile().then(file => new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result.split(',')[1]);
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(file);
  }))`);
  await fs.writeFile(candidate, Buffer.from(encoded, 'base64'));
  await select(candidate);
  await click(page, button('save-first'));
  assert.equal(await claim(5), 'Next draft.pfproject');
  await page.eval(`__projectPicker.resolve({ name: 'Could not write.pfproject', createWritable() {
    throw new DOMException('Fixture write failure', 'AbortError');
  } })`);
  await page.waitFor(`${query(dialog)}?.textContent.includes('Could not write.pfproject may be incomplete')`);
  assert.equal(await page.eval(`!!${query(button('replace'))}`), false);
  await click(page, button('close'));
  await page.waitFor(`${query(button('replace'))}?.checkVisibility()`);
  assert.equal(await readName(page), 'Next draft');
  await click(page, button('cancel'));
  await waitStatus(page, 'Opening cancelled');
  assert.equal(started.length, 0);
});
