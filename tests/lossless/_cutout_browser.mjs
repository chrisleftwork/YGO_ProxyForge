import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { launchChrome, startApp } from './_app_harness.mjs';

export const click = (page, selector) => page.eval(`document.querySelector(${JSON.stringify(selector)}).click()`);

export async function convertedDeck(t, count, { size = 128, setup } = {}) {
  const base = process.env.PF_QA_ORIGIN;
  if (base) assert.match(base, /^http:\/\/127\.0\.0\.1:\d+\/?$/);
  const app = await startApp({
    start: base ? () => ({ base, close() {} }) : undefined,
    launch: () => launchChrome({ blockExternal: false }),
  });
  let closing = false;
  t.after(async () => {
    closing = true;
    await app.close();
  });
  const { page, srv } = app;
  // Use shipped catalog metadata so the offline front check can verify current text.
  const catalog = new URL('../../assets/reference/catalog-source.json', import.meta.url);
  const cards = JSON.parse(readFileSync(catalog, 'utf8')).cards.filter(c =>
    c.id >= 10000000 && c.frameType === 'spell' && c.race === 'Normal' &&
    c.card_images.length === 1 && c.card_images[0].id === c.id).slice(0, count);
  const converted = new Set();
  const jpeg = await page.eval(`Array.from({length: ${count}}, (_, i) => {
    const c = document.createElement('canvas');
    c.width = c.height = ${size};
    const ctx = c.getContext('2d');
    ctx.fillStyle = 'rgb(240,' + i*4 + ',30)';
    ctx.fillRect(0, 0, c.width / 2, c.height);
    return c.toDataURL('image/jpeg').split(',')[1];
  })`);
  const proxies = new Map(cards.map((c, i) => [c.card_images[0].image_url_cropped.replace('https://', ''), jpeg[i]]));
  async function respond({ requestId, request }) {
    const url = new URL(request.url);
    const reply = (type, body) => page.send('Fetch.fulfillRequest', {
      requestId, responseCode: 200, body, responseHeaders: [
        { name: 'Content-Type', value: type }, { name: 'Access-Control-Allow-Origin', value: '*' },
      ],
    });
    if (url.origin === new URL(srv.base).origin) return page.send('Fetch.continueRequest', { requestId });
    if (url.hostname === 'db.ygoprodeck.com') {
      const ids = url.searchParams.get('id')?.split(',');
      const names = url.searchParams.get('name')?.split('|');
      const data = cards.filter(c => ids?.includes(String(c.id)) || names?.includes(c.name));
      return reply('application/json', Buffer.from(JSON.stringify({ data })).toString('base64'));
    }
    // Deny direct artwork. Only the converting proxy can deliver the image.
    const address = url.searchParams.get('url');
    if (url.hostname === 'wsrv.nl' && proxies.has(address)) {
      converted.add(address);
      return reply('image/jpeg', proxies.get(address));
    }
    return page.send('Fetch.failRequest', { requestId, errorReason: 'BlockedByClient' });
  }
  // Teardown may close CDP while the last fixture response is in flight.
  page.on('Fetch.requestPaused', event => respond(event).catch(error => {
    if (!closing) page.errors.push(error.message);
  }));
  await page.send('Fetch.enable', { patterns: [{ urlPattern: 'http*' }] });
  await setup?.(page);
  await page.goto(srv.base);
  await page.eval(`__h.setValue(document.querySelector('#lang-select'), 'en');
    document.querySelector('input[name="art-pref"][value="standard"]').click();
    document.querySelector('#deck-input').value = ${JSON.stringify(cards.map(c => c.id).join('\n'))};
    document.querySelector('#load-deck-btn').focus()`);
  // Only a trusted Load requests converted artwork admission.
  for (const type of ['keyDown', 'keyUp']) {
    await page.send('Input.dispatchKeyEvent', { type, key: 'Enter', code: 'Enter', text: type === 'keyDown' ? '\r' : '', windowsVirtualKeyCode: 13 });
  }
  await page.waitFor(`__h.tiles().length === ${count} && __h.paints().every(Boolean)
    && !document.querySelector('#load-deck-btn').disabled && !document.querySelector('#export-pdf-btn').disabled`, count > 2 ? 45000 : 15000, 'loaded deck');
  assert.equal(converted.size, count);
  return page;
}

export async function openEditor(page) {
  await click(page, '#preview-grid .btn-edit-text');
  await page.waitFor(`document.querySelector('#card-edit-modal').open &&
    !document.querySelector('#card-edit-save-btn').disabled`, 10000, 'checked editor');
}

export async function saveAndReopenProject(page) {
  // A tile can temporarily display an extra canvas while its saved artwork redraws.
  const tileCount = "document.querySelectorAll('#preview-grid .proxy-card-item').length";
  const count = await page.eval(tileCount);
  // Capture the project in memory. Reopen in a fresh document with providers blocked.
  await page.eval(`window.showSaveFilePicker = undefined;
    const previous = HTMLAnchorElement.prototype.click;
    HTMLAnchorElement.prototype.click = function() {
      if (!this.download.endsWith('.pfproject')) return previous.call(this);
      window.saved = fetch(this.href).then(r => r.blob());
    };
    document.querySelector('#project-save-btn').click()`);
  await page.waitFor('!!window.saved', 15000, 'project download');
  const project = await page.eval(`saved.then(blob => new Promise(resolve => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.readAsDataURL(blob);
  }))`);
  assert.deepEqual(page.errors, []);
  await page.send('Network.setBlockedURLs', { urls: ['https://*'] });
  await page.goto(await page.eval('location.href'));
  await page.eval(`(async () => {
    const file = new File([await (await fetch(${JSON.stringify(project)})).blob()], 'draft.pfproject');
    const transfer = new DataTransfer();
    transfer.items.add(file);
    const input = document.querySelector('#project-file-input');
    input.files = transfer.files;
    input.dispatchEvent(new Event('change', { bubbles: true }));
  })()`);
  const replace = '#project-modal[open] button[value=replace]';
  await page.waitFor(`document.querySelector('${replace}:enabled')`, 10000, 'replace project');
  await click(page, replace);
  await page.waitFor(`${tileCount} === ${count} && !document.querySelector('#export-pdf-btn').disabled`);
}
