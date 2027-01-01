// F06 and the paired-PDF portion of F01. Needs Chrome, Node 22+ and the project's Python
// requirements installed in .venv (or set PF_TEST_PYTHON to the Python executable).
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { once } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createInterface } from 'node:readline';

import { findChrome, launchChrome, REPO, settle, sleep, startStatic } from './_app_harness.mjs';
import { DUPLICATE_CARD, DUPLICATE_RED, DUPLICATE_BLUE, duplicateArtwork } from './_two_artwork_fixture.mjs';
import { t } from '../../js/i18n.js';

const PYTHON = process.env.PF_TEST_PYTHON ?? path.join(REPO, '.venv', process.platform === 'win32' ? 'Scripts/python.exe' : 'bin/python');
const PROBE = path.join(REPO, 'tests/lossless/_shared_art_pdf.py');
const UPLOAD = [20, 180, 90];
const RESTORED = [UPLOAD, DUPLICATE_BLUE];
const SKIP = findChrome() ? false : 'Chrome or Chromium not found (set CHROME)';

async function poll(observe, label, timeout = 25000) {
  const deadline = Date.now() + timeout;
  do {
    const value = await observe();
    if (value) return value;
    await sleep(100);
  } while (Date.now() < deadline);
  throw new Error(`Timed out waiting for ${label}`);
}

async function nativeApp(directory, scope) {
  const command = spawn(PYTHON, [PROBE, 'serve'], {
    cwd: REPO, stdio: ['ignore', 'pipe', 'pipe'],
    env: { ...process.env, PYTHONPATH: REPO, PROXYFORGE_CACHE_DIR: path.join(directory, 'empty-cache') },
  });
  let stderr = '';
  command.stderr.setEncoding('utf8').on('data', (chunk) => { stderr += chunk; });
  const closed = new Promise((resolve) => command.once('close', resolve));
  const lines = createInterface({ input: command.stdout });
  scope.after(async () => {
    command.kill();
    const timeout = setTimeout(() => command.kill('SIGKILL'), 5000);
    try {
      await closed;
    } finally {
      clearTimeout(timeout);
    }
    assert.doesNotMatch(stderr, /tried to contact a provider/);
  });
  const [base] = await Promise.race([
    once(lines, 'line'),
    new Promise((_, reject) => command.once('error', reject)),
    closed.then((code) => { throw new Error(`Native app exited (${code}): ${stderr}`); }),
  ]);
  await poll(async () => {
    try {
      return (await fetch(new URL('/api/health', base))).ok;
    } catch {
      return false;
    }
  }, 'the real Python server');
  return base;
}

async function withPage(base, directory, { fixtures = false } = {}, run) {
  fs.mkdirSync(directory);
  const page = await launchChrome({ blockExternal: false, downloadPath: directory });
  const origin = new URL(base).origin;
  const externalArt = [];
  const receiverErrors = [];
  const exportPaths = [];
  try {
    page.on('Fetch.requestPaused', ({ requestId, request }) => {
      async function answer() {
        const url = new URL(request.url);
        if (url.origin === origin || ['blob:', 'data:'].includes(url.protocol)) {
          if (request.method === 'POST' && url.pathname.startsWith('/api/export-pdf')) exportPaths.push(url.pathname);
          return page.send('Fetch.continueRequest', { requestId });
        }
        const fulfill = (type, bytes) => page.send('Fetch.fulfillRequest', {
          requestId, responseCode: 200, body: bytes.toString('base64'),
          responseHeaders: [
            { name: 'Content-Type', value: type },
            { name: 'Access-Control-Allow-Origin', value: '*' },
            { name: 'Cache-Control', value: 'no-store' },
          ],
        });
        if (fixtures) {
          const wanted = url.searchParams.get('id')?.split(',').includes(String(DUPLICATE_CARD.id)) ||
            url.searchParams.get('name')?.split('|').includes(DUPLICATE_CARD.name);
          if (url.hostname === 'db.ygoprodeck.com' && (wanted || url.searchParams.get('type') === 'Token')) {
            return fulfill('application/json', Buffer.from(JSON.stringify({ data: wanted ? [DUPLICATE_CARD] : [] })));
          }
          const image = url.hostname === 'wsrv.nl' ? url.searchParams.get('url') :
            url.hostname === 'images.ygoprodeck.com' ? url.pathname : '';
          const bytes = duplicateArtwork[/(\d+)\.jpg$/.exec(image ?? '')?.[1]];
          if (bytes) return fulfill('image/png', bytes);
        } else if (['images.ygoprodeck.com', 'wsrv.nl'].includes(url.hostname)) {
          externalArt.push(url.href);
        }
        return page.send('Fetch.failRequest', { requestId, errorReason: 'BlockedByClient' });
      }
      answer().catch((error) => receiverErrors.push(error));
    });
    await page.send('Fetch.enable', { patterns: [{ urlPattern: '*' }] });
    await page.goto(base);
    await run(page, exportPaths);
    assert.deepEqual(externalArt, [], 'a fresh offline reopen and export use the project attachments');
    assert.deepEqual(receiverErrors, []);
  } finally {
    await page.close();
  }
}

async function click(page, selector) {
  const query = `document.querySelector(${JSON.stringify(selector)})`;
  await page.waitFor(`!!${query} && !${query}.disabled && ${query}.checkVisibility()`, 20000, selector);
  await page.eval(`${query}.click(), true`);
}

const tiles = '#preview-grid .proxy-card-item';
const original = `${tiles}:nth-child(1 of .proxy-card-item)`;
const alternate = `${tiles}:nth-child(2 of .proxy-card-item)`;

function assertColors(actual, expected, label, tolerance) {
  assert.equal(actual.length, expected.length, label);
  for (const [index, samples] of actual.entries()) {
    for (const sample of samples) {
      assert.ok(sample.every((channel, c) => Math.abs(channel - expected[index][c]) <= tolerance),
        `${label}, front ${index + 1}: RGB ${sample} differs from ${expected[index]}`);
    }
  }
}

async function expectTiles(page, colors, uploads, label) {
  let state;
  try {
    await poll(async () => {
      state = await page.eval(`({
        rendered: __h.tiles().map((c) => {
          const { width, height, data } = __h.pixels(c);
          const offset = 4 * (Math.floor(height * .44) * width + Math.floor(width / 2));
          return [...data.slice(offset, offset + 3)];
        }),
        resetButtons: [...document.querySelectorAll('${tiles} .btn-reset-art')].map((button) => !button.hidden),
        status: document.querySelector('#status-message').textContent.trim(),
      })`);
      return state.rendered.length === colors.length && state.rendered.every((rgb, i) =>
        rgb.length === 3 && rgb.every((channel, c) => Math.abs(channel - colors[i][c]) <= 5)) &&
        JSON.stringify(state.resetButtons) === JSON.stringify(uploads);
    }, label);
  } catch (error) {
    throw new Error(`${error.message}: ${JSON.stringify(state)}`, { cause: error });
  }
}

async function downloaded(directory, extension, page, button) {
  await click(page, button);
  return poll(() => {
    const files = fs.readdirSync(directory).filter((file) => file.endsWith(extension));
    assert.ok(files.length <= 1, `Expected one ${extension} download: ${files}`);
    return files[0] && path.join(directory, files[0]);
  }, `the ${extension} download`, 40000).catch(async (error) => {
    const status = await page.eval(`[...document.querySelectorAll('#status-message, #project-status, dialog[open]')]
      .map((node) => node.innerText.trim()).filter(Boolean)`);
    throw new Error(`${error.message}: ${JSON.stringify(status)}`, { cause: error });
  });
}

async function reopen(page, projectPath) {
  assert.equal(await page.eval('__h.tiles().length'), 0, 'the fresh profile opens with an empty deck');
  await page.send('DOM.enable');
  const { root } = await page.send('DOM.getDocument');
  const { nodeId } = await page.send('DOM.querySelector', { nodeId: root.nodeId, selector: '#project-file-input' });
  await page.send('DOM.setFileInputFiles', { nodeId, files: [projectPath] });
  await click(page, '#project-modal[open] button[value=replace]');
  await expectTiles(page, RESTORED, [true, false], 'offline reopened artwork');
}

test('F06/F01: resetting a split alternate preserves the shared upload in the project and both PDFs', { skip: SKIP, timeout: 240000 }, async (scope) => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'pf-shared-art-'));
  scope.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const staticApp = await startStatic();
  scope.after(() => staticApp.close());
  const authoring = path.join(directory, 'authoring');
  let projectPath;
  await withPage(staticApp.base, authoring, { fixtures: true }, async (page) => {
    // This fixture reopens the browser's download from the private test directory.
    await page.eval('window.showSaveFilePicker = undefined');
    await page.eval(`__h.setValue(document.querySelector('#lang-select'), 'en', ['change']);
      document.querySelector('input[name="art-pref"][value="standard"]').click();
      document.querySelector('#deck-input').value = '${DUPLICATE_CARD.id}'; true`);
    await click(page, '#load-deck-btn');
    await expectTiles(page, [DUPLICATE_RED], [false], 'original catalog artwork');

    await page.eval(`(async () => {
      const canvas = document.createElement('canvas');
      canvas.width = canvas.height = 64;
      const ctx = canvas.getContext('2d');
      ctx.fillStyle = 'rgb(${UPLOAD})';
      ctx.fillRect(0, 0, 64, 64);
      const photo = await new Promise((resolve) => canvas.toBlob(resolve, 'image/png'));
      const input = document.querySelector('${original} input[type=file]');
      const data = new DataTransfer();
      data.items.add(new File([photo], 'upload.png', { type: 'image/png' }));
      input.files = data.files;
      input.dispatchEvent(new Event('change', { bubbles: true }));
    })()`);
    await expectTiles(page, [UPLOAD], [true], 'original uploaded artwork');
    await click(page, `${original} button[title=${JSON.stringify(t('en', 'cardDuplicateTooltip'))}]`);
    const selected = '#duplicate-modal[open] input[value="1"]:checked + img';
    await page.waitFor(`document.querySelector('${selected}')?.naturalWidth === 64`, 15000, 'the selected alternate artwork');
    await click(page, '#duplicate-add-btn');
    await expectTiles(page, [UPLOAD, UPLOAD], [true, true], 'Duplicate shares the upload across both artworks');
    const copyIds = () => page.eval(`[...document.querySelectorAll('${tiles}')].map((tile) => tile.dataset.uid)`);
    const [originalTile, linkedTile] = await copyIds();

    await click(page, `${alternate} .btn-split`);
    await page.waitFor('document.querySelector("#card-edit-modal").open', 15000, 'the split editor');
    await click(page, '#card-edit-modal[open] #card-edit-save-btn');
    await page.waitFor('!document.querySelector("#card-edit-modal").open', 15000, 'the saved split');
    await expectTiles(page, [UPLOAD, UPLOAD], [true, true], 'the split retains its inherited artwork until Reset');
    await settle(page);
    const [unchangedTile, splitTile] = await copyIds();
    assert.equal(unchangedTile, originalTile, 'the first tile is still the original');
    assert.notEqual(splitTile, linkedTile, 'the alternate now occupies its own split tile');
    await page.waitFor('!document.querySelector("#export-pdf-btn").disabled', 15000, 'the split front is ready');
    await click(page, `${alternate} .btn-reset-art`);
    await expectTiles(page, RESTORED, [true, false], 'Reset on the split restores only its alternate');
    if (await page.eval('document.querySelector("#pdf-bleed").checked')) await click(page, '#pdf-bleed');
    projectPath = await downloaded(authoring, '.pfproject', page, '#project-save-btn');
  });

  const nativeBase = await nativeApp(directory, scope);
  for (const { engine, base, python } of [
    { engine: 'browser', base: staticApp.base, python: false },
    { engine: 'python', base: nativeBase, python: true },
  ]) {
    const destination = path.join(directory, engine);
    await withPage(base, destination, {}, async (page, exportPaths) => {
      if (python) {
        await page.waitFor('document.querySelector("#download-local-link").hidden', 15000, 'native backend detection');
      }
      await reopen(page, projectPath);
      const pdf = await downloaded(destination, '.pdf', page, '#export-pdf-btn');
      assert.deepEqual(exportPaths, python ? ['/api/export-pdf/single'] : [], `${engine} export route`);
      const samples = JSON.parse(execFileSync(PYTHON, [PROBE, pdf], { encoding: 'utf8' }));
      assertColors(samples, RESTORED, `${engine} PDF`, 8);
      scope.diagnostic(`${engine} PDF front RGB samples: ${JSON.stringify(samples)}`);
    });
  }
});
