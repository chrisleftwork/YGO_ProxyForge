// The translated interface in narrow windows and by keyboard (GH-06, checks U1–U5): each language's
// own words, the Lo-Fi / Hi-Fi switch and its help, the edit, new card and Duplicate dialogs, and
// Reset to saved. Headless Chrome over CDP, the app on a static subpath; the card and its two
// artworks are answered here and every other request that would leave the machine is refused.
// Keys are real key events, and names are the ones Chrome computes for assistive technology.
//   node --test tests/lossless/js_app_ui.test.mjs
// The dictionary checks run without a browser; the rest are skipped when there is no Chrome (set
// CHROME if it is not found). Two opt-ins:
//   PF_UI_FAULT=missing-de-next  takes one German entry out of a copy of the dictionary before the
//                                check of each language's own entries, which must then fail by name
//   PF_UI_SHOTS=<directory>      also saves a screenshot of each state checked there
import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import { losslessAssetPaths } from '../../js/assets.js';
import { SUPPORTED_LANGS, UI_STRINGS, t as translate } from '../../js/i18n.js';
import { findChrome, launchChrome, settle, sleep, startApp } from './_app_harness.mjs';
import { artworkRows, DUPLICATE_CARD, DUPLICATE_RED, duplicateArtwork } from './_two_artwork_fixture.mjs';

const SKIP = findChrome() ? false : 'Chrome or Chromium not found (set CHROME)';
const FAULT = process.env.PF_UI_FAULT ?? '';
const SHOTS = process.env.PF_UI_SHOTS ?? '';

// Every language must have these itself: t() would quietly show the English in their place
const KEYS = [
  'assetModeLabel', 'assetModeHelpLoFi', 'assetModeHelpHiFi', 'assetModeHelpShared', 'backOg',
  'editModalTitle', 'editModalHint', 'customCardTitle', 'customCardHintNew', 'customCardHintCopy',
  'customCardHintReopen', 'duplicateTitle', 'duplicateAddBtn', 'duplicateCustomBtn',
  'cardPrevArtLabel', 'cardNextArtLabel', 'resetSavedSettingsBtn', 'editUndo', 'editRedo',
];
const LANGS = ['en', 'it', 'fr', 'de', 'pt'];

// Checks that need no browser

test('U1: en, it, fr, de and pt each have their own non-blank entry for the 19 interface keys', () => {
  assert.ok(FAULT === '' || FAULT === 'missing-de-next', `unknown PF_UI_FAULT "${FAULT}"`);
  assert.deepEqual([...SUPPORTED_LANGS].sort(), [...LANGS].sort());
  const dictionaries = Object.fromEntries(LANGS.map((lang) => [lang, { ...UI_STRINGS[lang] }]));
  if (FAULT === 'missing-de-next') delete dictionaries.de.cardNextArtLabel;
  const missing = [];
  for (const lang of LANGS) {
    for (const key of KEYS) {
      const own = Object.hasOwn(dictionaries[lang], key) && String(dictionaries[lang][key]).trim() !== '';
      if (!own) missing.push(`${lang}.${key}`);
    }
  }
  assert.deepEqual(missing, [], `${missing.join(', ')} missing`);
});

test('U1: the Hi-Fi help names each language\'s Original YGO back, and no text keeps a placeholder', () => {
  for (const lang of LANGS) {
    const help = translate(lang, 'assetModeHelpHiFi');
    assert.ok(help.includes(UI_STRINGS[lang].backOg), `${lang}: "${help}" names "${UI_STRINGS[lang].backOg}"`);
    for (const key of KEYS) assert.doesNotMatch(translate(lang, key), /\{\w+\}/, `${lang}.${key}`);
  }
});

// The card in the deck: one tile, two artworks, a red and a blue one
const ART = { 88990011: [200, 30, 30], 88990012: [30, 30, 200] };
const CARD = {
  id: 88990011, name: 'Fixture', type: 'Effect Monster', frameType: 'effect', attribute: 'DARK', race: 'Dragon',
  desc: 'Test', level: 4, atk: 100, def: 200,
  card_images: artworkRows(Object.keys(ART)),
};
const MASTERS = losslessAssetPaths().map((p) => `assets/${p}`);
const EFFECT_MASTER = 'assets/lossless frames/Card-effect.webp';
// The Lo-Fi / Hi-Fi files a test takes away from the server
const PACKS = { full: [], absent: MASTERS, 'without the Effect master': [EFFECT_MASTER] };

let app;
let srv;
let page;
let artworkFault;

before(async () => {
  if (SKIP) return;
  app = await startApp({ launch: () => launchChrome({ blockExternal: false }) });
  ({ srv, page } = app);
  page.on('Fetch.requestPaused', (p) => onRequest(p).catch(() => {}));
  await page.send('Fetch.enable', { patterns: [{ urlPattern: '*', requestStage: 'Request' }] });
}, { timeout: 60000 });

after(async () => {
  await app?.close();
});

const fulfil = (requestId, status, type, body) => page.send('Fetch.fulfillRequest', {
  requestId, responseCode: status,
  responseHeaders: [{ name: 'Content-Type', value: type }, { name: 'Access-Control-Allow-Origin', value: '*' }],
  body: Buffer.from(body).toString('base64'),
});

/** The test server's own requests go on; the card and its artworks are answered; the rest fail. */
async function onRequest({ requestId, request }) {
  const url = new URL(request.url);
  if (url.origin === new URL(srv.base).origin) return page.send('Fetch.continueRequest', { requestId });
  if (url.hostname === 'db.ygoprodeck.com') {
    const q = url.searchParams;
    const cards = [CARD, DUPLICATE_CARD].filter((card) =>
      q.get('id')?.split(',').includes(String(card.id)) || q.get('name')?.split('|').includes(card.name));
    return fulfil(requestId, cards.length ? 200 : 400, 'application/json',
      JSON.stringify(cards.length ? { data: cards } : { error: 'No card' }));
  }
  // Artwork comes through the image proxy, with the card service's address as its url
  const image = url.hostname === 'wsrv.nl' ? url.searchParams.get('url') : url.hostname === 'images.ygoprodeck.com' ? url.pathname : '';
  const artworkId = /(\d+)\.jpg$/.exec(image ?? '')?.[1];
  const bytes = duplicateArtwork[artworkId];
  if (bytes) return fulfil(requestId, 200, 'image/png', bytes);
  const color = ART[artworkId];
  if (color) {
    if (artworkFault?.id === artworkId) {
      artworkFault.requests.push(url.href);
      return fulfil(requestId, 503, 'text/plain', 'fixture artwork unavailable');
    }
    return fulfil(requestId, 200, 'image/svg+xml',
      `<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64"><rect width="64" height="64" fill="rgb(${color})"/></svg>`);
  }
  return page.send('Fetch.failRequest', { requestId, errorReason: 'BlockedByClient' });
}

// Page-side geometry and focus helpers, installed after each load
const PAGE_UI = String.raw`
(() => {
  const U = (window.__ui = {});
  U.describe = (el) => !el ? 'nothing' : el === document.body ? 'body' :
    el.tagName.toLowerCase() + (el.id ? '#' + el.id : el.name ? '[' + el.name + ']' : '') + ' ' +
    JSON.stringify((el.getAttribute('aria-label') || el.labels?.[0]?.textContent || el.textContent || '').trim().replace(/\s+/g, ' ').slice(0, 30));
  U.box = (el) => { const r = el.getBoundingClientRect(); return [r.x, r.y, r.width, r.height].map(Math.round); };
  // What keeps el from being seen whole and clicked: [] when nothing does. Scroll to it first
  U.problems = (el) => {
    if (!el || !el.checkVisibility({ visibilityProperty: true })) return ['not shown'];
    const r = el.getBoundingClientRect();
    if (r.width < 1 || r.height < 1) return ['no size'];
    let left = 0, top = 0, right = document.documentElement.clientWidth, bottom = document.documentElement.clientHeight;
    for (let a = el.parentElement; a && a !== document.body; a = a.tagName === 'DIALOG' ? null : a.parentElement) {
      const s = getComputedStyle(a), b = a.getBoundingClientRect();
      if (s.overflowX !== 'visible') { left = Math.max(left, b.left); right = Math.min(right, b.right); }
      if (s.overflowY !== 'visible') { top = Math.max(top, b.top); bottom = Math.min(bottom, b.bottom); }
    }
    const out = [];
    if (r.left < left - 1 || r.right > right + 1 || r.top < top - 1 || r.bottom > bottom + 1) {
      out.push('clipped: ' + U.box(el) + ' in ' + [left, top, right, bottom].map(Math.round));
    }
    const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
    if (!hit || !(el.contains(hit) || [...(el.labels ?? [])].some((l) => l.contains(hit)))) out.push('covered by ' + U.describe(hit));
    if (el.matches('button, a, label, .edit-chip-label') && el.scrollWidth > el.clientWidth + 1) out.push('label cut off');
    return out;
  };
  U.pageOverflows = () => document.documentElement.scrollWidth > document.documentElement.clientWidth;
  // The toolbar's controls that are shown (the view radios are drawn by their labels)
  U.toolbar = () => [...document.querySelectorAll('.preview-toolbar :is(a, button, select, input:not([type="radio"]), .edit-chip-label, .asset-mode-side, .badge)')]
    .filter((el) => el.checkVisibility({ visibilityProperty: true }) && !el.closest('[role="tooltip"]'));
})();
`;

const evaluate = (fn, ...args) => page.eval(`(${fn})(${args.map((a) => JSON.stringify(a)).join(', ')})`);
const active = () => page.eval('__ui.describe(document.activeElement)');
const focused = (selector) => evaluate((s) => document.activeElement === document.querySelector(s), selector);
const focus = (selector) => evaluate((s) => document.querySelector(s).focus(), selector);
const words = (lang, key) => UI_STRINGS[lang][key];

const KEYBOARD = {
  Tab: { key: 'Tab', code: 'Tab', vk: 9 },
  Enter: { key: 'Enter', code: 'Enter', vk: 13, text: '\r' },
  Escape: { key: 'Escape', code: 'Escape', vk: 27 },
  Space: { key: ' ', code: 'Space', vk: 32, text: ' ' },
  ArrowDown: { key: 'ArrowDown', code: 'ArrowDown', vk: 40 },
};

/** A real key press, as the keyboard sends it. */
async function press(name, { shift = false } = {}) {
  const { key, code, vk, text } = KEYBOARD[name];
  const event = { key, code, windowsVirtualKeyCode: vk, nativeVirtualKeyCode: vk, modifiers: shift ? 8 : 0 };
  await page.send('Input.dispatchKeyEvent', { type: text ? 'keyDown' : 'rawKeyDown', ...event, ...(text && { text, unmodifiedText: text }) });
  await page.send('Input.dispatchKeyEvent', { type: 'keyUp', ...event });
}

/** Tab until the focus is on selector; the elements it passed, for the message and the log. */
async function tabTo(selector, { max = 40, shift = false } = {}) {
  const trace = [];
  for (let i = 0; i < max; i++) {
    await press('Tab', { shift });
    trace.push(await active());
    if (await focused(selector)) return trace;
  }
  assert.fail(`${shift ? 'Shift+Tab' : 'Tab'} never reached ${selector}: ${trace.join(' > ')}`);
}

/** Chrome's computed role, accessible name and description of the element. */
async function ax(selector) {
  const { result } = await page.send('Runtime.evaluate', { expression: `document.querySelector(${JSON.stringify(selector)})` });
  assert.ok(result.objectId, `no element ${selector}`);
  const { node: dom } = await page.send('DOM.describeNode', { objectId: result.objectId });
  const { nodes } = await page.send('Accessibility.getFullAXTree');
  const node = nodes.find((n) => n.backendDOMNodeId === dom.backendNodeId && !n.ignored);
  assert.ok(node, `${selector} is not in the accessibility tree`);
  return { role: node.role?.value, name: node.name?.value ?? '', description: node.description?.value ?? '' };
}

/** Scrolls the element into view within whatever holds it, then requires it whole and clickable. */
async function assertUsable(selector, what) {
  const problems = await evaluate((s) => {
    const el = document.querySelector(s);
    el?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    return window.__ui.problems(el);
  }, selector);
  assert.deepEqual(problems, [], `${what}: ${selector}`);
}

async function screenshot(name) {
  if (!SHOTS) return;
  fs.mkdirSync(SHOTS, { recursive: true });
  const { data } = await page.send('Page.captureScreenshot', { format: 'png' });
  fs.writeFileSync(path.join(SHOTS, `${name.replace(/[^\w-]+/g, '-')}.png`), Buffer.from(data, 'base64'));
}

const log = (t, entry) => t.diagnostic(JSON.stringify(entry));

// Waits until the page has stopped asking the server whether files are there
async function availabilitySettled(quietMs = 1200) {
  let count = -1;
  let since = Date.now();
  while (Date.now() - since < quietMs) {
    const now = srv.log.filter((e) => e.method === 'HEAD').length;
    if (now !== count) {
      count = now;
      since = Date.now();
    }
    await sleep(100);
  }
}

// After a dialog or a save: the tiles only have to stop painting
const calm = () => settle(page, { quietMs: 300 });

const tiles = () => page.eval(`document.querySelectorAll('#preview-grid .proxy-card-item').length`);

async function setLanguage(lang) {
  await evaluate((value) => {
    const select = document.getElementById('lang-select');
    select.value = value;
    select.dispatchEvent(new Event('change', { bubbles: true }));
  }, lang);
  await page.waitFor(`document.documentElement.lang === ${JSON.stringify(lang)} && !document.getElementById('load-deck-btn').disabled`,
    15000, `the page in ${lang}`);
}

/**
 * A fresh page (no storage) at this size, in this language, with the pack as given, and the
 * fixture card loaded with its first artwork. The missing-artwork case checks its own outcome.
 */
async function openDeck({ width = 1280, height = 800, lang = 'en', pack = 'full', card = CARD,
  expectArtwork = true } = {}) {
  srv.rules.clear();
  for (const rel of PACKS[pack]) srv.rules.set(rel, { hide: true });
  await page.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false });
  // Away from the app before its storage is cleared, and fully there before the app is loaded
  // again: a late load event would let goto return before the app has started
  await page.send('Page.navigate', { url: 'about:blank' });
  await page.waitFor(`location.href === 'about:blank' && document.readyState === 'complete'`, 10000, 'the blank page');
  await page.send('Storage.clearDataForOrigin', { origin: new URL(srv.base).origin, storageTypes: 'all' });
  srv.log.length = 0;
  await page.goto(srv.base);
  await page.waitFor(`document.readyState === 'complete'`, 10000, 'the app');
  await page.eval(PAGE_UI);
  await setLanguage(lang);
  await evaluate((id) => {
    document.querySelector('input[name="art-pref"][value="standard"]').click();
    document.getElementById('deck-input').value = id;
    document.getElementById('load-deck-btn').click();
  }, String(card.id));
  await page.waitFor(`document.querySelectorAll('#preview-grid .proxy-card-item').length === 1 && !document.getElementById('load-deck-btn').disabled`,
    15000, 'the card loaded');
  if (pack === 'full') await page.waitFor('!__h.group().hidden', 20000, 'the switch to show');
  await availabilitySettled();
  await page.eval('document.fonts.ready.then(() => true)');
  await settle(page);
  if (expectArtwork) {
    const color = card === DUPLICATE_CARD ? DUPLICATE_RED : ART[card.id];
    assert.deepEqual(await artworkColor(), color, 'the tile shows the fixture’s first artwork');
  }
}

// The colour in the middle of the tile's artwork window
const artworkColor = () => page.eval(`[...__h.pixels(__h.tiles()[0]).data.slice((500 * 813 + 406) * 4, (500 * 813 + 406) * 4 + 3)]`);

test('A missing selected original is named on the tile and refuses PDF export before a job starts', { skip: SKIP }, async () => {
  const selected = CARD.card_images[0];
  const fault = { id: String(selected.id), requests: [] };
  artworkFault = fault;
  try {
    await openDeck({ expectArtwork: false });
    const warning = translate('en', 'qualitySelectedArtworkUnavailable', { name: CARD.name, artworkId: fault.id });
    await page.waitFor(`(() => {
      const tile = document.querySelector('#preview-grid .proxy-card-item');
      const notice = tile?.querySelector('.tile-quality-warning');
      return notice?.checkVisibility() && notice.querySelector('.tile-quality-text').textContent === ${JSON.stringify(warning)};
    })()`, 10000, 'the settled warning names the selected original');
    assert.ok(fault.requests.includes(selected.image_url_cropped), 'the selected direct original received the local fault');
    assert.equal(await tiles(), 1, 'the card stays in the deck');

    await page.waitFor(`!document.getElementById('export-pdf-btn').disabled`, 10000, 'Export PDF ready for the user');
    const sideEffects = () => page.eval(`({
      blobs: window.__downloads.length, clicks: window.__anchorDownloads || 0,
      settings: localStorage.getItem('gprx_settings')
    })`);
    const before = await sideEffects();
    await page.eval(`document.getElementById('export-pdf-btn').click()`);
    const refusal = translate('en', 'pdfJobMissingPicture', { name: CARD.name });
    await page.waitFor(`__h.status().text.includes(${JSON.stringify(refusal)})`, 10000, 'the named PDF refusal');
    assert.match((await page.eval('__h.status()')).cls, /\bstatus-error\b/);
    assert.equal(await page.eval(`document.getElementById('pdf-job-panel').hidden`), true, 'no PDF job starts');
    assert.deepEqual(await sideEffects(), before, 'no PDF Blob, download click or settings change');
  } finally {
    artworkFault = null;
  }
});

// U1: the page in each language

test('U1: switching language on a two-artwork tile changes the page language, its labels and the artwork buttons\' names', { skip: SKIP }, async (t) => {
  await openDeck();
  const art = '.proxy-card-item .art-group button';
  for (const lang of [...LANGS.slice(1), 'en']) {
    await setLanguage(lang);
    await settle(page);
    const seen = await page.eval(`({
      lang: document.documentElement.lang,
      cards: document.querySelector('[data-i18n="viewCards"]').textContent.trim(),
      sides: [...document.querySelectorAll('.asset-mode-side')].map((el) => el.textContent),
      help: document.getElementById('asset-mode-help').textContent.replace(/\\s+/g, ' ').trim(),
      placeholders: [document.body.textContent, ...[...document.querySelectorAll('[title], [aria-label], [placeholder]')]
        .flatMap((el) => [el.title, el.getAttribute('aria-label'), el.getAttribute('placeholder')])]
        .join('\\n').match(/\\{\\w+\\}/g) ?? [],
    })`);
    const previous = await ax(`${art}:first-of-type`);
    const next = await ax(`${art}:last-of-type`);
    const toggle = await ax('#asset-mode-switch');
    log(t, { locale: lang, pack: 'full', control: 'page', seen, previous, next, switch: toggle });
    assert.equal(seen.lang, lang);
    assert.equal(seen.cards, words(lang, 'viewCards'), `${lang}: the Cards view label`);
    assert.deepEqual([previous.role, previous.name], ['button', words(lang, 'cardPrevArtLabel')], `${lang}: Previous artwork`);
    assert.deepEqual([next.role, next.name], ['button', words(lang, 'cardNextArtLabel')], `${lang}: Next artwork`);
    assert.deepEqual(seen.sides, ['Lo-Fi', 'Hi-Fi'], `${lang}: the two names are the same in every language`);
    assert.equal(toggle.name, words(lang, 'assetModeLabel'), `${lang}: the switch's name`);
    for (const part of ['Lo-Fi', 'Hi-Fi', words(lang, 'backOg'), words(lang, 'assetModeHelpShared')]) {
      assert.ok(seen.help.includes(part), `${lang}: the help has "${part}": ${seen.help}`);
      assert.ok(toggle.description.includes(part), `${lang}: and says it to assistive technology: ${toggle.description}`);
    }
    assert.deepEqual(seen.placeholders, [], `${lang}: no unfilled placeholder`);
    await screenshot(`u1-${lang}`);
  }
  assert.deepEqual(page.errors, []);
});

// U2: the toolbar, the switch and its help in narrow and wide windows, in French

/** The shown toolbar controls are whole and clickable, none overlaps another, the page does not scroll sideways. */
async function assertToolbar(t, context) {
  const state = await page.eval(`__ui.toolbar().map((el) => {
    el.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    return { control: __ui.describe(el), problems: __ui.problems(el) };
  })`);
  const overlaps = await page.eval(`(() => {
    const boxes = __ui.toolbar().map((el) => [el, el.getBoundingClientRect()]);
    return boxes.flatMap(([a, p], i) => boxes.slice(i + 1)
      .filter(([, q]) => p.left < q.right - 1 && q.left < p.right - 1 && p.top < q.bottom - 1 && q.top < p.bottom - 1)
      .map(([b]) => __ui.describe(a) + ' on ' + __ui.describe(b)));
  })()`);
  const bounds = await page.eval(`__ui.toolbar().map((el) => __ui.describe(el) + ' ' + __ui.box(el))`);
  log(t, { ...context, control: 'toolbar', bounds });
  assert.ok(bounds.length >= 7, `the toolbar's controls: ${bounds.join('; ')}`);
  assert.deepEqual(state.filter((s) => s.problems.length), [], 'every control whole and clickable');
  assert.deepEqual(overlaps, [], 'no control over another');
  assert.equal(await page.eval('__ui.pageOverflows()'), false, 'no sideways scrolling');
}

/** Tab from the toolbar's first link to the switch, then Theme; Shift+Tab back. Both work. */
async function assertSwitchThenTheme(t, context) {
  await focus('.preview-toolbar a');
  const trace = await tabTo('#asset-mode-switch');
  await assertUsable('#asset-mode-switch', 'focused switch');
  await press('Tab');
  assert.ok(await focused('#theme-select'), `Theme follows the switch, not ${await active()}`);
  await assertUsable('#theme-select', 'focused Theme');
  await press('Tab', { shift: true });
  assert.ok(await focused('#asset-mode-switch'), `Shift+Tab goes back to the switch, not ${await active()}`);
  log(t, { ...context, control: 'focus order', trace: [...trace, 'select#theme-select'] });
}

for (const [width, height] of [[320, 700], [900, 700], [901, 700]]) {
  for (const pack of Object.keys(PACKS)) {
    const context = { locale: 'fr', viewport: `${width}x${height}`, pack, theme: 'default' };
    const name = `U2: French ${width}×${height}, ${pack === 'full' ? 'full pack' : pack === 'absent' ? 'no pack' : pack}`;
    test(`${name}: the toolbar wraps with every control usable${pack === 'full' ? ', Tab goes to the switch and then Theme' : ' and the card is drawn'}`, { skip: SKIP }, async (t) => {
      await openDeck({ width, height, lang: 'fr', pack });
      await assertToolbar(t, context);
      if (pack === 'full') await assertSwitchThenTheme(t, context);
      else await assertUsable('#theme-select', 'Theme');
      log(t, { ...context, control: 'requests', switchShown: await page.eval('!__h.group().hidden'),
        head: srv.log.filter((e) => e.method === 'HEAD').length,
        missing: srv.log.filter((e) => e.status === 404 && e.rel?.startsWith('assets/')).length });
      await screenshot(`u2-${width}-${pack}`);
      assert.deepEqual(page.errors, []);
    });
    if (pack === 'full') continue;
    test(`${name}: the switch is there, Tab goes to it and then Theme, and Hi-Fi keeps the card drawn`,
      { skip: SKIP }, async (t) => {
        await openDeck({ width, height, lang: 'fr', pack });
        await assertSwitchThenTheme(t, context);
        await press('Space');
        assert.equal(await page.eval('__h.switchEl().checked'), true, 'Space turns Hi-Fi on');
        await settle(page);
        assert.deepEqual(await artworkColor(), ART[CARD.id], 'the card stays drawn');
        // The help is open over Theme and the badge while the switch has the focus: the toolbar is
        // measured after Escape has closed it
        await press('Escape');
        await assertToolbar(t, { ...context, quality: 'Hi-Fi' });
        await press('Space');
        assert.equal(await page.eval('__h.switchEl().checked'), false);
      });
  }
}

for (const pack of ['full', 'absent']) {
  test(`U2: French 640×400, ${pack === 'full' ? 'full pack' : 'no pack'}: the help is read to its last line by keyboard, and Escape closes it without switching`,
    { skip: SKIP }, async (t) => {
      await openDeck({ width: 640, height: 400, lang: 'fr', pack });
      await focus('#theme-select');
      await tabTo('#asset-mode-switch', { max: 1, shift: true });
      const shown = () => page.eval(`document.getElementById('asset-mode-help').checkVisibility()`);
      await page.waitFor(`document.getElementById('asset-mode-help').checkVisibility()`, 3000, 'the help');
      const last = '#asset-mode-help p:last-child';
      let problems;
      let presses = 0;
      for (; presses <= 20; presses++) {
        problems = await evaluate((s) => window.__ui.problems(document.querySelector(s)), last);
        if (!problems.length) break;
        await press('ArrowDown');
        await sleep(150);
      }
      log(t, { locale: 'fr', viewport: '640x400', pack, control: 'help', presses, problems,
        line: await evaluate((s) => document.querySelector(s).textContent.trim(), last), focus: await active() });
      assert.deepEqual(problems, [], 'the last line can be brought into view by keyboard');
      assert.ok(await focused('#asset-mode-switch'), 'the focus stays on the switch');
      assert.equal(await page.eval('__ui.pageOverflows()'), false, 'no sideways scrolling');
      await screenshot(`u2-help-${pack}`);
      await press('Escape');
      assert.equal(await shown(), false, 'Escape closes the help');
      assert.equal(await page.eval('__h.switchEl().checked'), false, 'without switching');
      assert.ok(await focused('#asset-mode-switch'));
    });
}

// U3: the edit, new card and Duplicate dialogs, in German

const EDIT = '#card-edit-modal';
const DUPLICATE = '#duplicate-modal';

/**
 * Selectors for the edit and Duplicate buttons of the nth tile, by the tile's own id: tiles need
 * not be siblings, and a tile's buttons are told apart by what they show.
 */
async function tileButtons(n) {
  const uid = await evaluate((i) => {
    const tile = document.querySelectorAll('#preview-grid .proxy-card-item')[i];
    for (const button of tile.querySelectorAll('button')) if (button.textContent === '⧉') button.dataset.uiDuplicate = '';
    return tile.dataset.uid;
  }, n - 1);
  const tile = `#preview-grid .proxy-card-item[data-uid="${uid}"]`;
  return { edit: `${tile} .btn-edit-text`, duplicate: `${tile} [data-ui-duplicate]` };
}
const isOpen = (dialog) => page.eval(`document.querySelector(${JSON.stringify(dialog)}).open`);
const fieldValue = (selector) => evaluate((s) => document.querySelector(s).value, selector);

/** Activates the focused-on opener with the keyboard and waits for the dialog. */
async function openWith(opener, dialog, key = 'Enter') {
  await focus(opener);
  assert.ok(await focused(opener), `${opener} takes the focus`);
  await press(key);
  await page.waitFor(`document.querySelector(${JSON.stringify(dialog)}).open`, 5000, `${dialog} to open`);
  await calm();
}

/** The dialog's computed name and description are these German words. */
async function assertDialog(t, context, dialog, title, hint = null) {
  const got = await ax(dialog);
  log(t, { ...context, control: dialog, expected: [title, hint], actual: got });
  assert.equal(got.role, 'dialog');
  assert.equal(got.name, words('de', title), `the dialog is named ${title}`);
  if (!hint) return;
  const expectedHint = words('de', hint);
  if (hint !== 'editModalHint') {
    assert.equal(got.description, expectedHint, `and described by ${hint}`);
    return;
  }
  const description = await evaluate((selector) => {
    const ids = document.querySelector(selector).getAttribute('aria-describedby').trim().split(/\s+/);
    return ids.map((id) => ({ id, text: document.getElementById(id).textContent.trim() }));
  }, dialog);
  const history = [
    words('de', 'historySourceCurrent'),
    translate('de', 'historyLocale', { actual: 'DE' }),
    words('de', 'historyReasonIdentityUnresolved'),
  ].join(' · ');
  assert.deepEqual(description, [
    { id: 'card-edit-intro', text: expectedHint },
    { id: 'card-edit-history', text: history },
  ], 'the edit hint and accepted History provenance describe the dialog');
  assert.equal(got.description, `${expectedHint} ${history}`, 'both parts are exposed to assistive technology');
}

/**
 * Tab, then Shift+Tab, all the way round the open dialog: the focus never lands on the page behind
 * it (leaving for the browser's own bar is fine), and every control the dialog shows is reached,
 * whole, on the way. Nothing in it is wider than it is.
 */
async function assertKeyboardRound(t, context, dialog) {
  // One stop for each control, and one for each group of radio buttons
  const expected = await evaluate((d) => {
    const seen = new Set();
    return [...document.querySelectorAll(`${d} :is(button, input, select, textarea)`)]
      .filter((el) => el.checkVisibility({ visibilityProperty: true, opacityProperty: false }) && !el.disabled && el.tabIndex >= 0)
      .filter((el) => el.type !== 'radio' || !seen.has(el.name) && seen.add(el.name))
      .map((el, i) => { el.dataset.uiStop = el.type === 'radio' ? el.name : String(i); return el.dataset.uiStop; });
  }, dialog);
  assert.ok(expected.length >= 3, `controls in ${dialog}: ${expected.length}`);
  for (const shift of [false, true]) {
    const reached = new Set();
    const trace = [];
    for (let i = 0; i < expected.length + 6 && reached.size < expected.length; i++) {
      await press('Tab', { shift });
      const at = await evaluate((d) => {
        const el = document.activeElement;
        const inside = document.querySelector(d).contains(el);
        const stop = inside ? (el.type === 'radio' ? el.name : el.dataset.uiStop) : undefined;
        // A radio button is drawn by its label. Scrolled into view within the dialog: on focus Chrome
        // shows only the caret of a tall text box
        const drawn = el.type === 'radio' ? el.labels[0] : el;
        if (stop !== undefined) drawn.scrollIntoView({ block: 'nearest', inline: 'nearest' });
        return { inside, body: el === document.body, stop, what: window.__ui.describe(el),
          problems: stop === undefined ? [] : window.__ui.problems(drawn) };
      }, dialog);
      trace.push(at.what);
      assert.ok(at.inside || at.body, `the focus left the dialog for ${at.what} (${trace.join(' > ')})`);
      assert.deepEqual(at.problems, [], `focused ${at.what}`);
      if (at.stop !== undefined) reached.add(at.stop);
    }
    log(t, { ...context, control: `${dialog} ${shift ? 'Shift+Tab' : 'Tab'}`, stops: trace.length });
    assert.deepEqual(expected.filter((s) => !reached.has(s)), [], `reached by ${shift ? 'Shift+Tab' : 'Tab'}: ${trace.join(' > ')}`);
  }
  const wide = await evaluate((d) => {
    const card = document.querySelector(`${d} .modal-card`);
    return [card, ...card.querySelectorAll('.btn, .btn-mini, label, .edit-chip-label, h2, p')]
      .filter((el) => el.checkVisibility() && el.scrollWidth > el.clientWidth + 1).map((el) => window.__ui.describe(el));
  }, dialog);
  assert.deepEqual(wide, [], 'nothing cut off sideways');
  assert.equal(await page.eval('__ui.pageOverflows()'), false, 'no sideways scrolling');
}

/** Cancels with Escape or the Cancel button: nothing added, the focus back on the opener. */
async function cancel(dialog, opener, count, how = 'Escape') {
  if (how === 'Escape') await press('Escape');
  else {
    await focus(how);
    await press('Enter');
  }
  await page.waitFor(`!document.querySelector(${JSON.stringify(dialog)}).open`, 5000, `${dialog} to close`);
  await calm();
  assert.equal(await tiles(), count, 'nothing added');
  assert.ok(await focused(opener), `the focus is back on ${opener}, not on ${await active()}`);
}

/** Types a name into the editor in place of the one there. */
async function typeName(name) {
  await focus('#card-edit-name');
  await page.eval(`document.getElementById('card-edit-name').select()`);
  await page.send('Input.insertText', { text: name });
  assert.equal(await fieldValue('#card-edit-name'), name);
}

async function save() {
  await page.waitFor(`document.querySelector('${EDIT}').open && !document.getElementById('card-edit-save-btn').disabled`,
    10000, 'the editor draft is ready to save');
  await focus('#card-edit-save-btn');
  await press('Enter');
  await page.waitFor(`!document.querySelector('${EDIT}').open`, 5000, 'saved and closed');
  await calm();
}

test('U3: in-place editor keeps changes local and Undo spans both panels', { skip: SKIP }, async () => {
  await openDeck();
  const { edit } = await tileButtons(1);
  await openWith(edit, EDIT);
  const click = async (selector) => {
    await focus(selector);
    await press('Enter');
  };
  const defaultView = () => page.eval(`(() => {
    const dialog = document.querySelector('#card-edit-modal');
    return dialog.parentElement.matches('.preview-area') && !dialog.matches(':modal') &&
      !document.getElementById('preview-content').checkVisibility() &&
      document.getElementById('card-edit-details-tab').getAttribute('aria-pressed') === 'true' &&
      !dialog.querySelector('#card-edit-details > details:not([open])') &&
      document.getElementById('card-edit-undo').disabled &&
      document.getElementById('card-edit-redo').disabled;
  })()`);
  const canRedo = () => page.eval("!document.getElementById('card-edit-redo').disabled");
  assert.equal(await defaultView(), true);
  const before = await fieldValue('#card-edit-name');
  await typeName('First draft');
  await click('#card-edit-restore-btn');
  assert.equal(await isOpen(EDIT), true, 'Reset All stays in the draft until Save');
  assert.equal(await fieldValue('#card-edit-name'), before);
  await click('#card-edit-undo');
  assert.equal(await fieldValue('#card-edit-name'), 'First draft');
  await click('#card-edit-undo');
  assert.equal(await fieldValue('#card-edit-name'), before);
  await click('#card-edit-redo');
  assert.equal(await fieldValue('#card-edit-name'), 'First draft');
  await click('#card-edit-redo');
  assert.equal(await fieldValue('#card-edit-name'), before, 'Redo reapplies Reset all');
  assert.equal(await canRedo(), false);
  await click('#card-edit-undo');
  await typeName('Different draft');
  assert.equal(await canRedo(), false, 'typing after Undo discards the old branch');
  await click('#card-edit-undo');
  assert.equal(await fieldValue('#card-edit-name'), 'First draft');
  await cancel(EDIT, edit, 1);

  // The synthetic catalog card has no verified image source. Use a fresh
  // local custom card for the checked foreground and background controls.
  const add = '#add-custom-card-btn';
  await openWith(add, EDIT);
  const customBefore = await fieldValue('#card-edit-name');
  assert.equal(await defaultView(), true);
  await typeName('Custom draft');
  await click('#card-edit-artwork-tab');
  const master = '.art-ed-master';
  await click(master);
  await click('#card-edit-undo');
  assert.equal(await canRedo(), true);
  // Both the original and the replacement are PNGs. The Restore button
  // indicates whether the foreground has a replacement.
  const foreground = () => evaluate(() => {
    const panel = document.querySelector('[data-layer-panel="foreground"]');
    return {
      status: panel.querySelector('.art-ed-status').textContent,
      canRestore: !panel.querySelector('[data-art-action="use-card"]').disabled,
    };
  });
  const original = await foreground();
  assert.equal(original.canRestore, false);
  const uploaded = { status: translate('en', 'artStatusLoaded', { type: 'PNG', width: 320, height: 320 }), canRestore: true };
  await page.eval(`(async () => {
    const input = document.querySelector('.art-ed-source input[type=file]');
    const transfer = new DataTransfer();
    transfer.items.add(await __h.photo());
    input.files = transfer.files;
    const file = input.files[0];
    const read = file.arrayBuffer.bind(file);
    file.arrayBuffer = () => new Promise(resolve => { window.finishPhoto = () => resolve(read()); });
    input.dispatchEvent(new Event('change', { bubbles: true }));
  })()`);
  await page.waitFor('typeof finishPhoto === "function"', 5000, 'foreground upload pending');
  assert.equal(await page.eval("document.getElementById('card-edit-undo').disabled"), true);
  assert.equal(await canRedo(), false, 'pending upload blocks both directions');
  await page.eval('finishPhoto()');
  await page.waitFor(`!document.getElementById('card-edit-undo').disabled &&
    !document.querySelector('[data-layer-panel="foreground"] [data-art-action="use-card"]').disabled`, 10000, 'upload recorded');
  assert.deepEqual(await foreground(), uploaded);
  const foregroundPanel = '[data-layer-panel="foreground"]';
  assert.equal(await evaluate((selector) => document.querySelector(`${selector} [data-art-action="use-card"]`).textContent, foregroundPanel), 'Restore card art');
  assert.doesNotMatch(await evaluate((selector) => document.querySelector(selector).textContent, foregroundPanel), /The replacement covers the card's selected artwork/);
  assert.equal(await canRedo(), false, 'a new upload discards the undone link change');
  await click('#card-edit-undo');
  assert.deepEqual(await foreground(), original, 'Undo restores the generated artwork');
  await click('#card-edit-details-tab');
  await click('#card-edit-redo');
  await click('#card-edit-artwork-tab');
  assert.deepEqual(await foreground(), uploaded, 'Redo retains the uploaded image across tabs');
  await click('#card-edit-undo');
  assert.equal(await fieldValue('#card-edit-name'), 'Custom draft');
  assert.equal(await page.eval(`document.querySelector('.art-ed-master').getAttribute('aria-pressed')`), 'true');
  await click(master);
  assert.equal(await canRedo(), false, 'a new artwork edit replaces the undone upload');
  assert.equal(await page.eval(`document.querySelector('.art-ed-master').getAttribute('aria-pressed')`), 'false');
  await click('#card-edit-undo');
  assert.equal(await page.eval(`document.querySelector('.art-ed-master').getAttribute('aria-pressed')`), 'true');
  await click('#card-edit-details-tab');
  await click('#card-edit-undo');
  assert.equal(await fieldValue('#card-edit-name'), customBefore);
  await click('#card-edit-redo');
  assert.equal(await fieldValue('#card-edit-name'), 'Custom draft');
  assert.equal(await canRedo(), true, 'one more artwork step remains');
  await cancel(EDIT, add, 1);
  await openWith(add, EDIT);
  assert.equal(await defaultView(), true, 'a new editor starts without prior Undo or Redo entries');
  assert.equal(await fieldValue('#card-edit-name'), customBefore);
  await cancel(EDIT, add, 1);
  assert.deepEqual(page.errors, []);
});

test('linked background frame follows Card Type, can change it, and has one Undo step', { skip: SKIP }, async () => {
  await openDeck();
  const add = '#add-custom-card-btn';
  const type = '#card-edit-card-type';
  const frame = 'select[id$="-background-frame"]';
  const link = 'input[id$="-background-frame-linked"]';
  const click = (selector) => page.eval(`document.querySelector(${JSON.stringify(selector)}).click()`);
  const select = (selector, value) => page.eval(`(() => {
    const input = document.querySelector(${JSON.stringify(selector)});
    input.value = ${JSON.stringify(value)};
    input.dispatchEvent(new Event('change', { bubbles: true }));
  })()`);
  const expectPair = (cardType, background) => page.waitFor(`(() => {
    const type = document.querySelector(${JSON.stringify(type)});
    const frame = document.querySelector(${JSON.stringify(frame)});
    return type.value === ${JSON.stringify(cardType)} && !type.disabled && frame?.value === ${JSON.stringify(background)};
  })()`, 10000, `Card Type ${cardType} with background frame ${background}`);

  await openWith(add, EDIT);
  await click('#card-edit-artwork-tab');
  assert.equal(await fieldValue(frame), '', 'a Normal artwork starts with no background frame');
  await click('input[id$="-mode-overframe"]');
  assert.equal(await page.eval(`document.querySelector(${JSON.stringify(link)}).checked`), true);
  await select(type, 'pendulum-effect');
  await expectPair('pendulum-effect', 'pendulum-effect');
  await select(frame, 'link');
  await expectPair('link', 'link');
  await click('#card-edit-undo');
  await expectPair('pendulum-effect', 'pendulum-effect');

  await click(link);
  await select(frame, 'fusion');
  await expectPair('pendulum-effect', 'fusion');
  await select(type, 'spell');
  await expectPair('spell', 'fusion');
  await click(link);
  await expectPair('spell', 'spell');
  await click('input[id$="-mode-normal"]');
  await expectPair('spell', '');
  await click('input[id$="-mode-overframe"]');
  await expectPair('spell', 'spell');
  await cancel(EDIT, add, 1);
  assert.deepEqual(page.errors, []);
});

/** Saved value S, then a typed one dropped by Escape: the editor opens on S again. */
async function assertDraftDropped(t, context, opener, count) {
  await openWith(opener, EDIT);
  await typeName('Gespeichert');
  await save();
  await openWith(opener, EDIT);
  assert.equal(await fieldValue('#card-edit-name'), 'Gespeichert');
  await typeName('Verworfen');
  await cancel(EDIT, opener, count);
  await openWith(opener, EDIT);
  const reopened = await fieldValue('#card-edit-name');
  log(t, { ...context, control: 'card-edit-name', saved: 'Gespeichert', typedThenEscape: 'Verworfen', reopened });
  assert.equal(reopened, 'Gespeichert', 'the saved value, not the dropped one');
  await cancel(EDIT, opener, count);
}

for (const [width, height] of [[320, 700], [720, 800], [721, 800]]) {
  const context = { locale: 'de', viewport: `${width}x${height}`, pack: 'full', theme: 'default' };
  const name = `U3: German ${width}×${height}`;
  const open = () => openDeck({ width, height, lang: 'de' });

  test(`${name}, editing a card: title and hint, the keyboard stays inside, Escape drops the draft`, { skip: SKIP }, async (t) => {
    await open();
    const { edit } = await tileButtons(1);
    await openWith(edit, EDIT);
    await assertDialog(t, context, EDIT, 'editModalTitle', 'editModalHint');
    await assertKeyboardRound(t, context, EDIT);
    await screenshot(`u3-${width}-edit`);
    const before = await fieldValue('#card-edit-name');
    await typeName('Entwurf');
    await cancel(EDIT, edit, 1);
    await openWith(edit, EDIT);
    assert.equal(await fieldValue('#card-edit-name'), before, 'the draft is gone');
    await cancel(EDIT, edit, 1, '#card-edit-cancel-btn');
    await assertDraftDropped(t, context, edit, 1);
    assert.deepEqual(page.errors, []);
  });

  test(`${name}, a new custom card: its hint, Cancel adds nothing, a saved one opens again`, { skip: SKIP }, async (t) => {
    await open();
    const add = '#add-custom-card-btn';
    await openWith(add, EDIT);
    await assertDialog(t, context, EDIT, 'customCardTitle', 'customCardHintNew');
    await assertKeyboardRound(t, context, EDIT);
    await screenshot(`u3-${width}-new`);
    await typeName('Entwurf');
    await cancel(EDIT, add, 1);
    await openWith(add, EDIT);
    assert.notEqual(await fieldValue('#card-edit-name'), 'Entwurf', 'a new card starts clean');
    await cancel(EDIT, add, 1, '#card-edit-cancel-btn');
    await openWith(add, EDIT);
    await typeName('Neue Karte');
    await save();
    assert.equal(await tiles(), 2);
    const { edit } = await tileButtons(2);
    await openWith(edit, EDIT);
    await assertDialog(t, context, EDIT, 'customCardTitle', 'customCardHintReopen');
    assert.equal(await fieldValue('#card-edit-name'), 'Neue Karte');
    await assertKeyboardRound(t, context, EDIT);
    await cancel(EDIT, edit, 2);
    await assertDraftDropped(t, context, edit, 2);
    assert.deepEqual(page.errors, []);
  });

  test(`${name}, Duplicate: two equal actions, Escape adds nothing, the custom copy has its hint and opens again`, { skip: SKIP }, async (t) => {
    await openDeck({ width, height, lang: 'de', card: DUPLICATE_CARD });
    const { edit: sourceEdit, duplicate } = await tileButtons(1);
    await openWith(duplicate, DUPLICATE);
    assert.equal(await page.eval("document.getElementById('duplicate-name').textContent"), DUPLICATE_CARD.name);
    const alternate = DUPLICATE_CARD.card_images[1].image_url_cropped;
    const selectedArt = '#duplicate-art-picker input:checked + img';
    await page.waitFor(`document.querySelector(${JSON.stringify(selectedArt)})?.naturalWidth === 64`, 10000,
      'the selected alternate artwork thumbnail');
    const thumbnail = await evaluate((selector) => document.querySelector(selector).src, selectedArt);
    assert.equal(new URL(thumbnail).searchParams.get('url'), alternate.replace('https://', ''),
      'Add offers the same owner’s alternate artwork');
    await assertDialog(t, context, DUPLICATE, 'duplicateTitle');
    await assertKeyboardRound(t, context, DUPLICATE);
    const actions = await page.eval(`[...document.querySelectorAll('${DUPLICATE} .btn-row .btn')]
      .map((b) => ({ label: b.textContent.trim(), width: b.getBoundingClientRect().width, height: b.getBoundingClientRect().height }))`);
    log(t, { ...context, control: 'duplicate actions', actions });
    // While the dialog is open, Add names where the copy goes (the source tile's section: Main)
    const addTo = translate('de', 'duplicateAddToSection', { section: words('de', 'sectionMain') });
    assert.deepEqual(actions.map((a) => a.label), [words('de', 'duplicateCustomBtn'), addTo]);
    assert.ok(Math.abs(actions[0].width - actions[1].width) <= 1, `equal widths: ${actions.map((a) => a.width)}`);
    for (const b of ['#duplicate-custom-btn', `${DUPLICATE} button[type="submit"]`]) await assertUsable(b, 'action');
    await screenshot(`u3-${width}-duplicate`);
    await cancel(DUPLICATE, duplicate, 1);

    await openWith(duplicate, DUPLICATE);
    await focus('#duplicate-custom-btn');
    await press('Enter');
    await page.waitFor(`document.querySelector('${EDIT}').open`, 5000, 'the card creator');
    await calm();
    assert.equal(await isOpen(DUPLICATE), false);
    await assertDialog(t, context, EDIT, 'customCardTitle', 'customCardHintCopy');
    await assertKeyboardRound(t, context, EDIT);
    await screenshot(`u3-${width}-copy`);
    await typeName('Entwurf');
    await cancel(EDIT, duplicate, 1);

    await openWith(duplicate, DUPLICATE);
    await focus('#duplicate-custom-btn');
    await press('Enter');
    await page.waitFor(`document.querySelector('${EDIT}').open`, 5000, 'the card creator again');
    assert.equal(await fieldValue('#card-edit-card-type'), 'spell', 'the copy retains the source card type');
    assert.equal(await fieldValue('#card-edit-name'), DUPLICATE_CARD.name, 'a new copy of the source card');
    await typeName('Kopie');
    await focus('#card-edit-undo');
    await press('Enter');
    assert.equal(await fieldValue('#card-edit-name'), DUPLICATE_CARD.name);
    await focus('#card-edit-redo');
    await press('Enter');
    assert.equal(await fieldValue('#card-edit-name'), 'Kopie');
    await save();
    assert.equal(await tiles(), 2);
    const { edit } = await tileButtons(2);
    await openWith(edit, EDIT);
    await assertDialog(t, context, EDIT, 'customCardTitle', 'customCardHintReopen');
    assert.equal(await fieldValue('#card-edit-name'), 'Kopie');
    await cancel(EDIT, edit, 2);
    await openWith(sourceEdit, EDIT);
    assert.equal(await fieldValue('#card-edit-name'), DUPLICATE_CARD.name, 'editing the custom copy leaves the source unchanged');
    await cancel(EDIT, sourceEdit, 2);
    assert.deepEqual(await artworkColor(), DUPLICATE_RED, 'the catalog source retains its selected artwork');
    assert.deepEqual(page.errors, []);
  });
}

// U4: Reset to saved, in German on a narrow phone

test('U4: German 320×700: Reset to saved, reached by Tab, fits, restores the checkbox, hides and hands the focus to Save', { skip: SKIP }, async (t) => {
  await openDeck({ width: 320, height: 700, lang: 'de' });
  const context = { locale: 'de', viewport: '320x700', pack: 'full', theme: 'default' };
  const reset = '#reset-saved-settings-btn';
  const state = () => page.eval(`({ margin: document.getElementById('pdf-safety-margin').checked,
    reset: !document.querySelector('${reset}').hidden })`);
  await focus('#save-settings-btn');
  await press('Enter');
  const saved = await state();
  assert.equal(saved.reset, false, 'nothing to reset right after Save');
  await focus('#pdf-safety-margin');
  await press('Space');
  assert.deepEqual(await state(), { margin: !saved.margin, reset: true });
  const trace = await tabTo(reset, { max: 25 });
  const label = await ax(reset);
  assert.equal(label.name, words('de', 'resetSavedSettingsBtn'));
  await assertUsable(reset, 'Reset to saved');
  assert.equal(await page.eval('__ui.pageOverflows()'), false, 'no sideways scrolling');
  log(t, { ...context, control: reset, bounds: await evaluate((s) => window.__ui.box(document.querySelector(s)), reset), trace });
  await screenshot('u4-before');
  await press('Enter');
  const done = await state();
  log(t, { ...context, control: reset, expected: saved, actual: done, focus: await active() });
  assert.deepEqual(done, saved, 'the checkbox restored, the button hidden');
  assert.ok(await focused('#save-settings-btn'), `the focus goes to Save, not ${await active()}`);
  await assertUsable('#save-settings-btn', 'Save');
  await screenshot('u4-after');
  assert.deepEqual(page.errors, []);
});
