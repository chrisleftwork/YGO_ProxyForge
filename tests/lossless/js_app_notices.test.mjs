// The status line for PDF failures and scoped Hi-Fi fallback during a language refresh,
// import or Refetch Token Stats (LL1-F-002 … LL1-F-005, CL-Q09 and QA01).
// The PDF stubs cover the older separate measure-text and JSON export routes. The current
// native single-request route needs its own observation. Headless Chrome on a static subpath:
// every request the page makes is paused before it is sent (CDP Fetch). The app's own files go on
// to the test server; /api/* and the card service are answered here, from fixtures, or held until
// a test answers them; anything else fails. Nothing leaves the machine. The expected words are
// read from the page's own dictionary (js/i18n.js) in the language that should show them.
//   node --test tests/lossless/js_app_notices.test.mjs
import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';

import { findChrome, launchChrome, settle, sleep, startApp } from './_app_harness.mjs';

const SKIP = findChrome() ? false : 'Chrome or Chromium not found (set CHROME)';

// The card in the deck (read from the page's own card cache) and a passcode the service does not know
const CARD = {
  id: 88990011, name: 'Fixture', type: 'Effect Monster', frameType: 'effect', attribute: 'DARK', race: 'Dragon',
  desc: 'Test', level: 4, atk: 100, def: 200, card_images: [{ id: 88990011, image_url: '', image_url_small: '', image_url_cropped: '' }],
};
const MISSING = 99999991;
// The master the card's tile needs in Hi-Fi: failing it is a live viewing failure
const VIEW = 'lossless%20frames/Card-effect.webp';

let app;
let page;
let local;
// Requests a test holds: { match, req, seen }
let holds = [];
const external = new Set();

before(async () => {
  if (SKIP) return;
  app = await startApp({ launch: () => launchChrome({ blockExternal: false }) });
  ({ page } = app);
  local = new URL(app.srv.base).origin + '/';
  page.on('Fetch.requestPaused', (p) => onRequest(p).catch(() => {}));
  await page.send('Fetch.enable', { patterns: [{ urlPattern: '*', requestStage: 'Request' }] });
}, { timeout: 60000 });

after(async () => {
  await app?.close();
});

const json = (status, body) => ({ status, body: JSON.stringify(body), type: 'application/json' });
function fulfil(requestId, { status = 200, body = '', type = 'text/plain', headers = {} }) {
  return page.send('Fetch.fulfillRequest', {
    requestId, responseCode: status,
    responseHeaders: [
      { name: 'Content-Type', value: type },
      { name: 'Access-Control-Allow-Origin', value: '*' },
      { name: 'Cache-Control', value: 'no-store' },
      ...Object.entries(headers).map(([name, value]) => ({ name, value: String(value) })),
    ],
    body: Buffer.from(body).toString('base64'),
  });
}

// The local server's answers: health (API 3), a text fit check that fits, a job-echoing PDF
function serverAnswer(u, postData) {
  if (u.pathname === '/api/health') return json(200, { status: 'ok', api: 3, engine: 'python-pillow-reportlab', losslessAssets: true, capabilities: {} });
  if (u.pathname === '/api/measure-text') {
    const { models } = JSON.parse(postData || '{}');
    return json(200, { results: (models ?? []).map(() => [{ key: 'desc', size: 10, tight: false, lines: 2, lost: 0, omitted: 0 }]) });
  }
  if (u.pathname === '/api/export-pdf') {
    const job = JSON.parse(postData || '{}').job ?? {};
    return {
      status: 200,
      body: '%PDF-1.4\n%%EOF\n',
      type: 'application/pdf',
      headers: { 'X-PF-Job': job.jobId ?? '', 'X-PF-Attempt': job.attempt ?? '', 'X-PF-Policy': job.policy ?? '' },
    };
  }
  return { status: 404 };
}

// The card service: the deck's card by passcode, in any language; nothing else
function serviceAnswer(u) {
  if (u.searchParams.has('type')) return json(200, { data: [] });
  const ids = u.searchParams.get('id')?.split(',') ?? [];
  return ids.includes(String(CARD.id)) ? json(200, { data: [CARD] }) : json(400, { error: 'No card matching your query was found in the database.' });
}

async function onRequest(p) {
  const url = p.request.url;
  const h = holds.find((x) => !x.req && x.match(url));
  if (h) {
    h.req = p.requestId;
    h.hit();
    return;
  }
  const u = new URL(url);
  if (url.startsWith(local)) {
    if (u.pathname.startsWith('/api/')) return fulfil(p.requestId, serverAnswer(u, p.request.postData));
    return page.send('Fetch.continueRequest', { requestId: p.requestId });
  }
  external.add(u.host);
  if (u.hostname === 'db.ygoprodeck.com') return fulfil(p.requestId, serviceAnswer(u));
  return page.send('Fetch.failRequest', { requestId: p.requestId, errorReason: 'BlockedByClient' });
}

/** Holds the next request whose URL matches, until the test answers it. */
function hold(match, what) {
  const h = { match, what, req: null };
  h.seen = new Promise((r) => (h.hit = r));
  holds.push(h);
  return h;
}
async function arrived(h) {
  const t = sleep(15000).then(() => 'late');
  if ((await Promise.race([h.seen, t])) === 'late') throw new Error(`never asked for: ${h.what}`);
}
const failReq = (h) => page.send('Fetch.failRequest', { requestId: h.req, errorReason: 'Failed' });
const respond = (h, a) => fulfil(h.req, a);
const service = (pred) => (u) => u.includes('db.ygoprodeck.com') && pred(u);
const fitHold = () => hold((u) => u.endsWith('/api/measure-text'), 'the text fit check');
const exportHold = () => hold((u) => u.endsWith('/api/export-pdf'), 'the PDF');
const viewHold = () => hold((u) => u.startsWith(local) && u.includes(VIEW), 'the Effect master');
const langHold = (lang) => hold(service((u) => u.includes(`language=${lang}`)), `the ${lang} lookup`);
const importHold = () => hold(service((u) => u.includes(`id=${MISSING}`)), 'the import lookup');
const refetchHold = () => hold(service((u) => u.includes('type=Token')), 'Refetch Token Stats');

/**
 * A fresh page with the card loaded and drawn in Lo-Fi, watched: every write of the status line
 * (its text and class), settings saved and downloads.
 */
async function openDeck() {
  holds = [];
  await page.eval(`location.origin === ${JSON.stringify(new URL(app.srv.base).origin)} && localStorage.clear()`).catch(() => {});
  await page.goto(app.srv.base);
  await page.waitFor('!__h.group().hidden', 20000, 'the switch to show');
  await page.eval(`(() => {
    localStorage.setItem('ygopro_en_${CARD.id}', ${JSON.stringify(JSON.stringify(CARD))});
    document.querySelector('input[name="art-pref"][value="standard"]').click();
    window.__settingsWrites = 0;
    const set = Storage.prototype.setItem;
    Storage.prototype.setItem = function (k, v) {
      if (k === 'gprx_settings') window.__settingsWrites++;
      return set.call(this, k, v);
    };
    return true;
  })()`);
  await load(CARD.id);
  await page.waitFor(`document.querySelectorAll('#preview-grid .proxy-card-item').length === 1 && !document.getElementById('load-deck-btn').disabled`,
    10000, 'the card loaded');
  await settle(page);
  await page.eval(`(() => {
    window.__statusWrites = [];
    const el = document.getElementById('status-message');
    new MutationObserver(() => window.__statusWrites.push({ text: el.textContent, cls: el.className }))
      .observe(el, { childList: true, attributes: true, attributeFilter: ['class'] });
    return true;
  })()`);
}

const load = (input, { replace = false } = {}) => page.eval(`(() => {
  document.getElementById('deck-input').value = ${JSON.stringify(String(input))};
  document.getElementById('replace-list-toggle').checked = ${replace};
  document.getElementById('load-deck-btn').click();
  return true;
})()`);
const setLang = (lang) => page.eval(`(() => { const s = document.getElementById('lang-select'); s.value = ${JSON.stringify(lang)};
  s.dispatchEvent(new Event('change', { bubbles: true })); return true; })()`);
const clickExport = () => page.eval(`document.getElementById('export-pdf-btn').click(), true`);
const exportEnded = () => page.waitFor(`document.getElementById('export-pdf-btn').getAttribute('aria-busy') !== 'true'`, 10000, 'the PDF ended');
const status = () => page.eval('__h.status()');
const toggle = () => page.eval('__h.switchEl().click(), __h.switchEl().checked');
const fallback = async () => {
  await page.waitFor(`(() => { const w = document.querySelector('.tile-quality-warning'); return w && !w.hidden; })()`,
    10000, 'the affected tile warning');
  const state = await page.eval(`(() => {
    const warning = document.querySelector('.tile-quality-warning');
    return { shown: !__h.group().hidden, on: __h.switchEl().checked,
      text: warning.querySelector('.tile-quality-text').textContent.trim(),
      retry: !warning.querySelector('.tile-quality-retry').hidden };
  })()`);
  assert.equal(state.shown, true, 'the quality choice remains available');
  assert.equal(state.on, true, 'the requested Hi-Fi choice remains on');
  assert.ok(state.text, 'the failure is disclosed on its affected tile');
  assert.equal(state.retry, true, 'the affected tile offers Retry');
  return state;
};
const idle = () => page.waitFor(`!document.getElementById('load-deck-btn').disabled`, 10000, 'Load free again');
const downloads = () => page.eval('window.__anchorDownloads || 0');

/** An approved text in `lang` (the page's language when null). */
const words = (key, params = {}, lang = null) => page.eval(`import(new URL('js/i18n.js', document.baseURI).href)
  .then(({ t }) => t(${lang ? JSON.stringify(lang) : `document.getElementById('lang-select').value`}, ${JSON.stringify(key)}, ${JSON.stringify(params)}))`);

/** A live viewing failure: Hi-Fi on, the card's master failed while it is the drawing shown. */
async function viewFails() {
  const v = viewHold();
  assert.equal(await toggle(), true);
  await arrived(v);
  await failReq(v);
  await fallback();
}

/**
 * How often each of `parts` is in `text` (longer parts first, so a message inside a longer one is
 * not counted twice), and what is left once they are taken out.
 */
function partsOf(text, parts) {
  let rest = text;
  const counts = new Map();
  for (const p of [...new Set(parts)].sort((a, b) => b.length - a.length)) {
    counts.set(p, rest.split(p).length - 1);
    rest = rest.split(p).join('\u0001');
  }
  return { counts, rest: rest.replace(/\u0001/g, '').trim() };
}

/**
 * Waits, with a deadline, until the status line holds each of `parts` exactly once and nothing
 * else (when `only`), in class `cls`; then checks it stays so while the page is quiet.
 */
async function lineShows(parts, cls, what, { only = true, ms = 6000 } = {}) {
  const ok = (s) => {
    const { counts, rest } = partsOf(s.text, parts);
    return [...counts.values()].every((n) => n === 1) && (!only || rest === '') && s.cls === `status-message status-${cls}`;
  };
  const end = Date.now() + ms;
  let s;
  while (Date.now() < end) {
    s = await status();
    if (ok(s)) break;
    await sleep(100);
  }
  const { counts, rest } = partsOf(s.text, parts);
  const seen = [...counts].map(([p, n]) => `${n}× "${p.slice(0, 50)}…"`).join(', ');
  assert.ok(ok(s), `${what}: the line is "${s.text}" (${s.cls}): ${seen}${only && rest ? `; also "${rest}"` : ''}`);
  await settle(page);
  assert.deepEqual(await status(), s, `${what}: and stays so`);
  return s;
}

const noPdf = async (writes0, what) => {
  assert.equal(await downloads(), 0, `${what}: no download`);
  assert.equal(await page.eval('window.__downloads.length'), 0, `${what}: no PDF Blob candidate`);
  assert.equal(await page.eval('window.__settingsWrites'), writes0, `${what}: no settings saved`);
};

async function transportPaused(statusBefore, statusWritesBefore, what) {
  await page.waitFor(`!document.getElementById('pdf-job-panel').hidden &&
    !document.getElementById('pdf-job-retry').hidden && !document.getElementById('pdf-job-cancel').hidden`,
    10000, `${what}: the transport failure pauses with Retry/Cancel`);
  const job = await page.eval(`({ panel: !document.getElementById('pdf-job-panel').hidden,
    status: document.getElementById('pdf-job-status').textContent,
    note: document.getElementById('pdf-job-note').textContent,
    retry: !document.getElementById('pdf-job-retry').hidden,
    cancel: !document.getElementById('pdf-job-cancel').hidden,
    mixed: !document.getElementById('pdf-job-mixed').hidden,
    exportDisabled: document.getElementById('export-pdf-btn').disabled })`);
  const transport = await words('pdfJobTransportFailed');
  assert.equal(job.panel, true, `${what}: the paused job panel is visible`);
  assert.ok(job.status.includes(transport) || job.note.includes(transport), `${what}: localized transport status/note: ${JSON.stringify(job)}`);
  assert.deepEqual([job.retry, job.cancel, job.mixed, job.exportDisabled], [true, true, false, true],
    `${what}: the job stays locked at Retry/Cancel without mixed consent`);
  assert.deepEqual(await status(), statusBefore, `${what}: the unrelated application status line stays owned by its prior work`);
  assert.equal(await page.eval('window.__statusWrites.length'), statusWritesBefore, `${what}: no global status message was appended`);
  await settle(page);
  assert.deepEqual(await status(), statusBefore, `${what}: the application status remains unchanged while paused`);
  const afterSettle = await page.eval(`({ panel: !document.getElementById('pdf-job-panel').hidden,
    status: document.getElementById('pdf-job-status').textContent,
    note: document.getElementById('pdf-job-note').textContent,
    retry: !document.getElementById('pdf-job-retry').hidden,
    cancel: !document.getElementById('pdf-job-cancel').hidden,
    mixed: !document.getElementById('pdf-job-mixed').hidden,
    exportDisabled: document.getElementById('export-pdf-btn').disabled })`);
  assert.deepEqual(afterSettle, job, `${what}: the scoped paused transport notice and controls persist through settle`);
  assert.equal(await page.eval('window.__statusWrites.length'), statusWritesBefore,
    `${what}: no global status write is added during settle`);
  return job;
}

async function preparationBaseline(what) {
  const expected = await words('pdfJobPreparing');
  const current = await status();
  assert.deepEqual(current, { text: expected, cls: 'status-message status-info' },
    `${what}: the export owns the localized preparation status when its request arrives`);
  return { current, writes: await page.eval('window.__statusWrites.length') };
}

async function cancelTransportPaused(what) {
  await page.eval(`document.getElementById('pdf-job-cancel').click(), true`);
  await page.waitFor(`document.getElementById('pdf-job-panel').hidden`, 10000, `${what}: the pending job is explicitly cancelled`);
  await exportEnded();
}

// LL1-F-002: a failed PDF and a live switch to Lo-Fi outside an import: both said, once each,
// with the retry guidance, as an error, and the language result that belongs to them after them

for (const lang of [null, 'fr']) {
  for (const order of ['PDF first', 'switch first']) {
    test(`LL1-F-002: a PDF fit check failure and a live switch to Lo-Fi, ${order}${lang ? ', a French refresh pending' : ''}: both said once, as an error`, { skip: SKIP }, async () => {
      await openDeck();
      const writes0 = await page.eval('window.__settingsWrites');
      const fit = fitHold();
      await clickExport();
      await arrived(fit);
      let fr = null;
      if (lang && order === 'PDF first') {
        fr = langHold(lang);
        await setLang(lang);
        await arrived(fr);
      }
      const v = viewHold();
      assert.equal(await toggle(), true);
      if (fr && order === 'PDF first') {
        await respond(fit, { status: 503 });
        await exportEnded();
        await respond(fr, json(400, {}));
      }
      await arrived(v);
      if (order === 'PDF first') {
        if (!fr) await respond(fit, { status: 503 });
        await exportEnded();
        await failReq(v);
        await fallback();
      } else {
        await failReq(v);
        await fallback();
        if (lang) {
          // Preserve switch-first fault order, then keep French pending across the PDF failure.
          fr = langHold(lang);
          await setLang(lang);
          await arrived(fr);
        }
        await respond(fit, { status: 503 });
        await exportEnded();
      }
      const parts = [await words('fitCheckFailed', {}, lang)];
      if (fr) {
        if (order === 'switch first') await respond(fr, json(400, {}));
        await idle();
        parts.push(await words('errorNotTranslated', { cards: CARD.name }, lang));
      }
      await lineShows(parts, 'error', `${order}${lang ? ' with French' : ''}`);
      await noPdf(writes0, order);
      assert.deepEqual(page.errors.filter((e) => !/TextFitCheckError|Server text measure|LosslessAsset/.test(e)), []);
    });
  }
}

test('LL1-F-002: a scoped tile recovery and a malformed PDF 409 are reported separately', { skip: SKIP }, async () => {
  await openDeck();
  const exp = exportHold();
  const v = viewHold();
  assert.equal(await toggle(), true);
  await arrived(v);
  // The PDF is clicked in Hi-Fi; the tile's master fails while the server makes it
  await clickExport();
  await arrived(exp);
  const preparation = await preparationBaseline('malformed 409');
  await failReq(v);
  const tileWarning = await fallback();
  const writesAtScopedFallback = await page.eval('window.__settingsWrites');
  await respond(exp, json(409, { detail: { code: 'lossless_assets_unavailable', message: 'pack incomplete' } }));
  await transportPaused(preparation.current, preparation.writes, 'malformed 409');
  assert.equal((await fallback()).text, tileWarning.text, 'the tile warning stays unchanged beside the job notice');
  await noPdf(writesAtScopedFallback, '409');
  await cancelTransportPaused('malformed 409');
});

for (const order of ['PDF first', 'switch first']) {
  test(`LL1-F-002: a malformed PDF 500 pauses with a scoped job notice during the live switch to Hi-Fi, ${order}`, { skip: SKIP }, async () => {
    await openDeck();
    const exp = exportHold();
    await clickExport();
    await arrived(exp);
    const preparation = await preparationBaseline(`500, ${order}`);
    const v = viewHold();
    assert.equal(await toggle(), true);
    await arrived(v);
    const writesAtSwitch = await page.eval('window.__settingsWrites');
    if (order === 'PDF first') {
      await respond(exp, { status: 500, body: 'boom' });
      await transportPaused(preparation.current, preparation.writes, `500, ${order}, before tile failure`);
      await failReq(v);
      const tileWarning = await fallback();
      assert.equal(tileWarning.text, await words('qualityTileFallback', { parts: await words('qualityPartFrame') }),
        'the later tile failure shows its localized scoped warning');
      await transportPaused(preparation.current, preparation.writes, `500, ${order}, after tile failure`);
      assert.equal((await fallback()).text, tileWarning.text, 'the scoped tile warning remains after the paused state settles');
    } else {
      await failReq(v);
      const tileWarning = await fallback();
      await respond(exp, { status: 500, body: 'boom' });
      await transportPaused(preparation.current, preparation.writes, `500, ${order}`);
      assert.equal((await fallback()).text, tileWarning.text, 'the earlier tile warning survives the transport failure');
    }
    await noPdf(writesAtSwitch, `500, ${order}`);
    await cancelTransportPaused(`500, ${order}`);
  });
}

test('LL1-F-002 control: an untyped 409 is a transport error and does not change the selected quality', { skip: SKIP }, async () => {
  await openDeck();
  assert.equal(await toggle(), true);
  await settle(page);
  const writesAtHifi = await page.eval('window.__settingsWrites');
  const exp = exportHold();
  await clickExport();
  await arrived(exp);
  const preparation = await preparationBaseline('untyped 409 alone');
  await respond(exp, json(409, { detail: { code: 'lossless_assets_unavailable', message: 'pack incomplete' } }));
  await transportPaused(preparation.current, preparation.writes, 'untyped 409 alone');
  await noPdf(writesAtHifi, 'untyped 409');
  assert.deepEqual(await page.eval(`({ shown: !__h.group().hidden, checked: __h.switchEl().checked })`), { shown: true, checked: true });
  await cancelTransportPaused('untyped 409');
});

test('LL1-F-002 controls: one notice with a French refresh pending: the notice, then the language result', { skip: SKIP }, async () => {
  // A PDF failure alone
  await openDeck();
  const fit = fitHold();
  await clickExport();
  await arrived(fit);
  let fr = langHold('fr');
  await setLang('fr');
  await arrived(fr);
  await respond(fit, { status: 503 });
  await exportEnded();
  await respond(fr, json(400, {}));
  await idle();
  await lineShows([await words('fitCheckFailed', {}, 'fr'), await words('errorNotTranslated', { cards: CARD.name }, 'fr')], 'error', 'PDF alone');
  // A switch to Lo-Fi alone
  await openDeck();
  fr = langHold('fr');
  await setLang('fr');
  await arrived(fr);
  const v = viewHold();
  assert.equal(await toggle(), true);
  await respond(fr, json(400, {}));
  await arrived(v);
  await failReq(v);
  await fallback();
  await idle();
  await lineShows([await words('loadedSummary', { unique: 1, copies: 1 }, 'fr'),
    await words('errorNotTranslated', { cards: CARD.name }, 'fr')], 'warn', 'language result; scoped tile warning remains separate');
});

test('LL1-F-002: after both notices, Export again makes the PDF and says only that; the next action says only its own', { skip: SKIP }, async () => {
  await openDeck();
  const writes0 = await page.eval('window.__settingsWrites');
  const fit = fitHold();
  await clickExport();
  await arrived(fit);
  await respond(fit, { status: 503 });
  await exportEnded();
  await viewFails();
  await lineShows([await words('fitCheckFailed')], 'error', 'PDF failure; scoped tile warning remains separate');
  await noPdf(writes0, 'both');
  // Again, by hand: made (in Lo-Fi), and only that is said
  await clickExport();
  await exportEnded();
  await lineShows([await words('exportPdfDone')], 'success', 'the retry');
  assert.equal(await downloads(), 1, 'one download');
  // The next action, unrelated: only its own words
  await load('');
  await lineShows([await words('errorEmptyInput')], 'error', 'the next action');
});

// LL1-F-003: a language refresh started during an import ends after it: what the import had to
// say, a switch to Lo-Fi or a failed PDF among it, stays with its class, and the language result
// is added once

/**
 * An import of an unknown passcode is held at its lookup; `beforeFrench` runs after that held
 * import arrives and before a French refresh starts. The French lookup is then held and `during`
 * runs after the language change (so its text is in French from the start and LL1-F-005 plays no
 * part); the import ends, then the refresh is answered with `frAnswer`.
 */
async function importThenFrench(during, frAnswer, beforeImport = async () => {}, beforeFrench = async () => {}) {
  await openDeck();
  await beforeImport();
  const imp = importHold();
  await load(MISSING);
  await arrived(imp);
  await beforeFrench();
  const fr = langHold('fr');
  await setLang('fr');
  await arrived(fr);
  await during();
  await respond(imp, json(400, {}));
  const summary = await words('loadedSummary', { unique: 1, copies: 1 }, 'fr');
  await page.waitFor(`__h.status().text.includes(${JSON.stringify(summary)})`, 8000, 'the import summary');
  const atImportEnd = await status();
  await respond(fr, frAnswer);
  await idle();
  return { summary, notFound: await words('errorNotFound', { cards: String(MISSING) }, 'fr'), atImportEnd };
}

test('LL1-F-003: a French refresh that ends after the import, untranslated: the switch to Lo-Fi stays, the result is added once', { skip: SKIP }, async () => {
  const { summary, notFound } = await importThenFrench(async () => {}, json(400, {}), async () => {}, viewFails);
  await lineShows([summary, notFound, await words('errorNotTranslated', { cards: CARD.name }, 'fr')],
    'warn', 'untranslated');
});

test('LL1-F-003: a French refresh that ends after the import with a service failure: the switch to Lo-Fi stays, the failure is added as an error', { skip: SKIP }, async () => {
  await importThenFrench(async () => {}, { status: 503, body: 'down' }, async () => {}, viewFails);
  const s = await status();
  const prefix = (await words('errorGeneric', { msg: '\u0002' }, 'fr')).split('\u0002')[0];
  const { counts } = partsOf(s.text, [prefix]);
  assert.deepEqual([...counts.values()], [1], `the failure once; scoped tile recovery is separate: "${s.text}"`);
  assert.equal(s.cls, 'status-message status-error');
});

test('LL1-F-003: a PDF that failed during the import stays an error, with its retry guidance, when a French refresh ends after it', { skip: SKIP }, async () => {
  // Export PDF is clicked first (an import cannot start one), and fails while the import runs
  let fit;
  const { summary, notFound } = await importThenFrench(async () => {
    await respond(fit, { status: 503 });
    await exportEnded();
  }, json(400, {}), async () => {
    fit = fitHold();
    await clickExport();
    await arrived(fit);
  });
  await lineShows([summary, notFound, await words('fitCheckFailed', {}, 'fr'), await words('errorNotTranslated', { cards: CARD.name }, 'fr')],
    'error', 'queued PDF error');
  assert.equal(await downloads(), 0);
});

test('LL1-F-003: a French refresh that ends after the import with every card translated adds nothing', { skip: SKIP }, async () => {
  const { summary, notFound } = await importThenFrench(async () => {}, json(200, { data: [CARD] }), async () => {}, viewFails);
  await lineShows([summary, notFound], 'warn', 'clean');
});

test('LL1-F-003: a French refresh left behind by a German one cannot bring its result back', { skip: SKIP }, async () => {
  await openDeck();
  const imp = importHold();
  await load(MISSING);
  await arrived(imp);
  await viewFails();
  const fr = langHold('fr');
  await setLang('fr');
  await arrived(fr);
  await respond(imp, json(400, {}));
  await page.waitFor(`__h.status().text.includes(${JSON.stringify(await words('loadedSummary', { unique: 1, copies: 1 }, 'fr'))})`, 8000, 'the import summary');
  // German, run to the end (the card found), while the French lookup is still held
  await setLang('de');
  await page.waitFor(`document.getElementById('lang-select').value === 'de'`, 5000, 'German');
  await settle(page);
  const before = await status();
  await respond(fr, json(400, {}));
  await idle();
  await settle(page);
  const after = await status();
  assert.deepEqual(after, before, 'the French result changes nothing');
  assert.ok(!after.text.includes(await words('errorNotTranslated', { cards: CARD.name }, 'fr')));
});

test('LL1-F-003 control: a French refresh that ends before the import: summary, language result and switch, each once', { skip: SKIP }, async () => {
  await openDeck();
  const imp = importHold();
  await load(MISSING);
  await arrived(imp);
  const fr = langHold('fr');
  await setLang('fr');
  await arrived(fr);
  await respond(fr, json(400, {}));
  await viewFails();
  await respond(imp, json(400, {}));
  await idle();
  await lineShows([await words('loadedSummary', { unique: 1, copies: 1 }, 'fr'), await words('errorNotFound', { cards: String(MISSING) }, 'fr'),
    await words('errorNotTranslated', { cards: CARD.name }, 'fr')], 'warn', 'language first; scoped tile warning remains separate');
});

// LL1-F-004: Refetch Token Stats takes the status line while an import runs: what the import had
// to say still reaches the line, once, with its summary, Refetch's own result and the graver class

/**
 * An import of an unknown passcode held; Refetch Token Stats `when` ('before' or 'after') the
 * notices are queued by `notices`; Refetch answered with `refetchAnswer` `ends` ('before' or
 * 'after') the import ends.
 */
async function importAndRefetch({ when, ends, notices, refetchAnswer = json(200, { data: [] }), beforeImport = async () => {} }) {
  await openDeck();
  await beforeImport();
  const imp = importHold();
  await load(MISSING);
  await arrived(imp);
  const rf = refetchHold();
  if (when === 'before') {
    await page.eval(`document.getElementById('refetch-token-stats-btn').click(), true`);
    await arrived(rf);
  }
  await notices();
  if (when === 'after') {
    await page.eval(`document.getElementById('refetch-token-stats-btn').click(), true`);
    await arrived(rf);
  }
  if (ends === 'before') await respond(rf, refetchAnswer);
  await settle(page);
  await respond(imp, json(400, {}));
  await idle();
  if (ends === 'after') {
    await settle(page);
    const atDrain = await status();
    await respond(rf, refetchAnswer);
    await settle(page);
    return atDrain;
  }
  return null;
}
const refetchParts = async () => [await words('tokenStatsRefetched', { tokens: 0, updated: 0 }), await words('loadedSummary', { unique: 1, copies: 1 }),
  await words('errorNotFound', { cards: String(MISSING) })];

for (const when of ['before', 'after']) {
  for (const ends of ['before', 'after']) {
    test(`LL1-F-004: Refetch Token Stats started ${when} the switch to Lo-Fi is queued, ending ${ends} the import: the warning is said once, with the summary and Refetch's result`, { skip: SKIP }, async () => {
      const atDrain = await importAndRefetch({ when, ends, notices: viewFails });
      if (atDrain) assert.equal(atDrain.text.includes(await words('qualityTileFallback', { parts: await words('qualityPartFrame') })), false,
        `tile fallback is not replayed on the status line: "${atDrain.text}"`);
      const s = await lineShows([...(await refetchParts())], 'warn', `${when}/${ends}`);
      const progress = (await words('loadingStatus', { done: '\u0002', total: '\u0002' })).split('\u0002')[0];
      assert.ok(!s.text.includes(progress), 'no progress replayed');
    });
  }
}

test('LL1-F-004: Refetch Token Stats with a failed PDF and a switch to Lo-Fi queued: both said once, as an error', { skip: SKIP }, async () => {
  let fit;
  await importAndRefetch({
    when: 'before', ends: 'after',
    beforeImport: async () => {
      fit = fitHold();
      await clickExport();
      await arrived(fit);
    },
    notices: async () => {
      await respond(fit, { status: 503 });
      await exportEnded();
      await viewFails();
    },
  });
  await lineShows([...(await refetchParts()), await words('fitCheckFailed')], 'error', 'PDF failure queued with import');
  assert.equal(await downloads(), 0);
});

test('LL1-F-004: Refetch Token Stats with a switch to Lo-Fi and then a failed PDF queued: both said once, as an error', { skip: SKIP }, async () => {
  let fit;
  await importAndRefetch({
    when: 'before', ends: 'after',
    beforeImport: async () => {
      fit = fitHold();
      await clickExport();
      await arrived(fit);
    },
    notices: async () => {
      await viewFails();
      await respond(fit, { status: 503 });
      await exportEnded();
    },
  });
  await lineShows([...(await refetchParts()), await words('fitCheckFailed')], 'error', 'PDF failure queued after scoped recovery');
  assert.equal(await downloads(), 0);
});

test('LL1-F-004: Refetch Token Stats takes the line, then the Replace import is cancelled at its confirmation: the scoped tile warning stays separate', { skip: SKIP }, async () => {
  const OTHER = 77777771;
  await openDeck();
  // A Replace with a card the service fails for: it asks before replacing the list
  const lookup = hold(service((u) => u.includes(String(OTHER))), 'the import lookup');
  await load(`${CARD.id}\n${OTHER}`, { replace: true });
  await arrived(lookup);
  await viewFails();
  const rf = refetchHold();
  await page.eval(`document.getElementById('refetch-token-stats-btn').click(), true`);
  await arrived(rf);
  await respond(lookup, { status: 503, body: 'down' });
  await page.waitFor(`document.getElementById('replace-confirm-modal').open`, 8000, 'the Replace confirmation');
  assert.equal(await page.eval(`document.getElementById('replace-confirm-details').textContent`),
    await words('errorNotLoaded', { cards: String(OTHER) }));
  await respond(rf, json(200, { data: [] }));
  await settle(page);
  await page.eval(`document.getElementById('replace-confirm-cancel-btn').click(), true`);
  await idle();
  await lineShows([await words('tokenStatsRefetched', { tokens: 0, updated: 0 }), await words('importCancelled')],
    'success', 'cancelled import');
  assert.equal(await page.eval('__h.tiles().length'), 1, 'the list is unchanged');
});

test('F05: partial Replace asks before dropping an edited split copy with an upload', { skip: SKIP }, async () => {
  await openDeck();
  const replacementId = 77777772;
  const replacement = {
    ...CARD, id: replacementId, name: 'Replacement Fixture',
    card_images: [{ ...CARD.card_images[0], id: replacementId }],
  };
  await page.eval(`localStorage.setItem('ygopro_en_${replacementId}', ${JSON.stringify(JSON.stringify(replacement))})`);
  await load(`2 ${CARD.id}`, { replace: true });
  await idle();
  await settle(page);
  await page.eval(`document.querySelector('#preview-grid .btn-split').click()`);
  const editorReady = `document.getElementById('card-edit-modal').open && !document.getElementById('card-edit-save-btn').disabled`;
  await page.waitFor(editorReady, 10000, 'the split editor');
  await page.eval(`__h.setValue(document.getElementById('card-edit-name'), 'Independent edit')`);
  await page.waitFor(editorReady, 10000, 'the split draft can be saved');
  await page.eval(`document.getElementById('card-edit-save-btn').click()`);
  const split = '#preview-grid .proxy-card-item:has(.btn-edit-text.is-on)';
  await page.waitFor(`!document.getElementById('card-edit-modal').open && __h.tiles().length === 2 && !!document.querySelector('${split}')`,
    10000, 'the edited copy is split');
  await page.eval(`(async () => {
    const input = document.querySelector('${split} input[type=file]');
    const files = new DataTransfer();
    files.items.add(await __h.photo());
    input.files = files.files;
    input.dispatchEvent(new Event('change', { bubbles: true }));
  })()`);
  await page.waitFor(`document.querySelector('${split} .btn-reset-art')?.hidden === false`, 10000, 'the split copy has its upload');
  await settle(page);

  const deck = () => page.eval(`(async () => ({
    quantities: [...document.querySelectorAll('#preview-grid .qty-input')].map((el) => el.value),
    edited: document.querySelectorAll('#preview-grid .btn-edit-text.is-on').length,
    photos: document.querySelectorAll('#preview-grid .btn-reset-art:not([hidden])').length,
    fronts: await __h.hashes(),
  }))()`);
  const original = await deck();
  assert.deepEqual(original.quantities, ['1', '1']);
  assert.equal(original.edited, 1);
  assert.equal(original.photos, 1);
  assert.notEqual(original.fronts[0], original.fronts[1]);

  const badArt = `${CARD.id} [999]`;
  const invalidArt = await words('errorArtOutOfRange', { cards: badArt });
  const unknown = await words('errorNotFound', { cards: String(MISSING) });
  for (const [input, reason] of [[badArt, invalidArt], [MISSING, unknown]]) {
    const partial = `  ${replacementId}\n${input}\n`;
    await load(partial, { replace: true });
    await page.waitFor(`document.getElementById('replace-confirm-modal').open`, 10000, 'the partial Replace confirmation');
    assert.equal(await page.eval(`document.getElementById('replace-confirm-counts').textContent`),
      await words('replaceConfirmCounts', { loaded: 1, skipped: 1 }));
    assert.equal(await page.eval(`document.getElementById('replace-confirm-details').textContent`), reason);
    assert.deepEqual(await deck(), original, 'the deck is untouched while awaiting consent');
    await page.eval(`document.getElementById('replace-confirm-cancel-btn').click()`);
    await idle();
    await lineShows([await words('importCancelled')], 'info', 'partial Replace cancelled');
    assert.deepEqual(await deck(), original, 'Cancel preserves both fronts, the split edit and the upload');
    assert.equal(await page.eval(`document.getElementById('deck-input').value`), partial);
    assert.equal(await page.eval(`document.getElementById('progress-container').hidden`), true);
  }

  await load(`${badArt}\n${MISSING}`, { replace: true });
  await idle();
  await lineShows([invalidArt, unknown], 'error', 'zero accepted entries');
  assert.deepEqual(await deck(), original);
  assert.equal(await page.eval(`document.getElementById('progress-container').hidden`), true);

  await load(`${replacementId}\n${CARD.id} [1]`, { replace: true });
  await idle();
  await lineShows([await words('loadedSummary', { unique: 2, copies: 2 })], 'success', 'corrected Replace imports each entry once');
  const corrected = await deck();
  assert.deepEqual(corrected.quantities, ['1', '1']);
  assert.equal(corrected.edited, 0);
  assert.equal(corrected.photos, 0);
});

test('LL1-F-004: Refetch Token Stats that fails, with a switch to Lo-Fi queued: its error, the summary and the warning, as an error', { skip: SKIP }, async () => {
  await importAndRefetch({ when: 'before', ends: 'before', notices: viewFails, refetchAnswer: { status: 500, body: 'down' } });
  const s = await status();
  const prefix = (await words('tokenStatsRefetchError', { msg: '\u0002' })).split('\u0002')[0];
  const { counts } = partsOf(s.text, [prefix, await words('loadedSummary', { unique: 1, copies: 1 })]);
  assert.ok([...counts.values()].every((n) => n === 1), `each once: "${s.text}"`);
  assert.equal(s.cls, 'status-message status-error');
});

test('LL1-F-004 control: Refetch Token Stats during an import with nothing queued: Refetch\'s result stands', { skip: SKIP }, async () => {
  await importAndRefetch({ when: 'before', ends: 'before', notices: async () => {} });
  const s = await status();
  assert.ok(s.text.includes(await words('tokenStatsRefetched', { tokens: 0, updated: 0 })), s.text);
});

// LL1-F-005: a scoped tile warning is separate from the status-line notices and follows the current language

for (const lang of ['it', 'fr', 'de', 'pt']) {
  test(`LL1-F-005: a tile fallback shown in English updates to ${lang} while import notices remain separate`, { skip: SKIP }, async () => {
    await openDeck();
    const imp = importHold();
    await load(MISSING);
    await arrived(imp);
    await viewFails();
    const redraw = viewHold();
    await setLang(lang);
    await arrived(redraw);
    await failReq(redraw);
    await fallback();
    await page.waitFor(`document.getElementById('lang-select').value === ${JSON.stringify(lang)}`, 5000, lang);
    await settle(page);
    await respond(imp, json(400, {}));
    await idle();
    await lineShows([await words('loadedSummary', { unique: 1, copies: 1 }, lang), await words('errorNotFound', { cards: String(MISSING) }, lang)],
      'warn', lang);
    const expected = await words('qualityTileFallback', { parts: await words('qualityPartFrame', {}, lang) }, lang);
    assert.equal(await page.eval(`document.querySelector('.tile-quality-text').textContent`), expected, 'the scoped warning follows the selected language');
    assert.ok(!(await status()).text.includes(expected),
      'the scoped warning is not replayed on the status line');
  });
}

test('LL1-F-005: a scoped tile warning updates from French to German without rewriting the import notice', { skip: SKIP }, async () => {
  await openDeck();
  const imp = importHold();
  await load(MISSING);
  await arrived(imp);
  await viewFails();
  const frenchRedraw = viewHold();
  await setLang('fr');
  await arrived(frenchRedraw);
  await failReq(frenchRedraw);
  await fallback();
  await settle(page);
  await respond(imp, json(400, {}));
  await idle();
  await lineShows([await words('loadedSummary', { unique: 1, copies: 1 }, 'fr'), await words('errorNotFound', { cards: String(MISSING) }, 'fr')],
    'warn', 'first shown in French');
  const frTile = await words('qualityTileFallback', { parts: await words('qualityPartFrame', {}, 'fr') }, 'fr');
  assert.equal(await page.eval(`document.querySelector('.tile-quality-text').textContent`), frTile);
  const since = await page.eval('window.__statusWrites.length');
  const germanRedraw = viewHold();
  await setLang('de');
  await arrived(germanRedraw);
  await failReq(germanRedraw);
  await fallback();
  await page.waitFor(`document.getElementById('lang-select').value === 'de'`, 5000, 'German');
  await idle();
  await settle(page);
  const de = await words('qualityTileFallback', { parts: await words('qualityPartFrame', {}, 'de') }, 'de');
  assert.equal(await page.eval(`document.querySelector('.tile-quality-text').textContent`), de, 'warning follows the selected language');
  const writes = await page.eval(`window.__statusWrites.slice(${since}).map((w) => w.text)`);
  assert.ok(!writes.some((w) => w.includes(frTile) || w.includes(de)), `tile text stays off the status line: ${JSON.stringify(writes)}`);
  assert.ok(!(await status()).text.includes(de));
});

test('LL1-F-005: a failed PDF queued in English, French chosen before the import ends: first shown in French, with its retry guidance, as an error', { skip: SKIP }, async () => {
  await openDeck();
  const fit = fitHold();
  await clickExport();
  await arrived(fit);
  const imp = importHold();
  await load(MISSING);
  await arrived(imp);
  await respond(fit, { status: 503 });
  await exportEnded();
  const english = await words('fitCheckFailed', {}, 'en');
  await setLang('fr');
  await settle(page);
  await respond(imp, json(400, {}));
  await idle();
  await lineShows([await words('loadedSummary', { unique: 1, copies: 1 }, 'fr'), await words('errorNotFound', { cards: String(MISSING) }, 'fr'),
    await words('fitCheckFailed', {}, 'fr')], 'error', 'queued PDF in French');
  const writes = await page.eval('window.__statusWrites.map((w) => w.text)');
  assert.ok(!writes.some((w) => w.includes(english)), 'never shown in English');
});

test('LL1-F-005 controls: the language unchanged, or chosen before the failure: shown in that language', { skip: SKIP }, async () => {
  for (const [lang, first] of [['en', false], ['fr', true]]) {
    await openDeck();
    if (first) {
      await setLang(lang);
      await settle(page);
    }
    const imp = importHold();
    await load(MISSING);
    await arrived(imp);
    await viewFails();
    await respond(imp, json(400, {}));
    await idle();
    await lineShows([await words('loadedSummary', { unique: 1, copies: 1 }, lang), await words('errorNotFound', { cards: String(MISSING) }, lang)], 'warn', lang);
  }
  // Only the card service was asked, and answered here
  assert.deepEqual([...external].filter((h) => h === 'db.ygoprodeck.com'), ['db.ygoprodeck.com']);
});
