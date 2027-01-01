// Local backend detection, the PDF job controller and the retained adapter interfaces.
// requestServerPdf covers the JSON job route. createBrowserPdfAdapter here covers the jsPDF
// compatibility path. Fetch, DOM, canvas, Image and jsPDF are stubs. Plain Node:
//   node --test tests/lossless/js_pdf_server.test.mjs
import test from 'node:test';
import { resolveObjectURL } from 'node:buffer';
import assert from 'node:assert/strict';

import { ASSET_BASE_URL, setAssetBaseUrl } from '../../js/assets.js';
import { createBrowserPdfAdapter, jobRequirements } from '../../js/pdf.js';
import { ServerJobError, ServerOutdatedError, detectLocalBackend, requestServerPdf } from '../../js/pdf_server.js';
import { createPdfJobController } from '../../js/pdf_job.js';
import { CARD_HEIGHT, CARD_WIDTH } from '../../js/renderer.js';

const HEALTH_NOW = { status: 'ok', engine: 'python-pillow-reportlab', api: 3, losslessAssets: true, capabilities: {} };
// What a server from before this change answers (server/main.py at a6c5dd4)
const HEALTH_OLD = { status: 'ok', engine: 'python-pillow-reportlab', api: 2 };

let calls = [];
function stub({ hostname = '127.0.0.1', respond }) {
  calls = [];
  globalThis.window = { location: { hostname } };
  globalThis.fetch = async (url, init = {}) => {
    calls.push({ url, init });
    return respond(url, init);
  };
}
const json = (body, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

test('detectLocalBackend reads identity and pack availability apart', async () => {
  const cases = [
    [HEALTH_NOW, { python: true, losslessAssets: true }],
    [{ ...HEALTH_NOW, losslessAssets: false }, { python: true, losslessAssets: false }],
    [HEALTH_OLD, { python: true, losslessAssets: false }],
    [{ ...HEALTH_NOW, losslessAssets: 'true' }, { python: true, losslessAssets: false }],
    [{ ...HEALTH_NOW, losslessAssets: 1 }, { python: true, losslessAssets: false }],
    [{ ...HEALTH_NOW, engine: 'other' }, { python: false, losslessAssets: false }],
    [{ ...HEALTH_NOW, status: 'down' }, { python: false, losslessAssets: false }],
    [null, { python: false, losslessAssets: false }],
  ];
  for (const [health, want] of cases) {
    stub({ respond: () => json(health) });
    assert.deepEqual(await detectLocalBackend(), want, JSON.stringify(health));
    assert.equal(calls.length, 1);
    assert.equal(calls[0].url, '/api/health');
    assert.equal(calls[0].init.cache, 'no-store');
    assert.equal((await detectLocalBackend()).python, want.python);
  }
});

test('detectLocalBackend: failures and hosts give no backend', async () => {
  const none = { python: false, losslessAssets: false };
  stub({ respond: () => json(HEALTH_NOW, 500) });
  assert.deepEqual(await detectLocalBackend(), none);
  stub({ respond: () => new Response('<!doctype html>', { status: 200 }) });
  assert.deepEqual(await detectLocalBackend(), none);
  stub({ respond: () => Promise.reject(new TypeError('Failed to fetch')) });
  assert.deepEqual(await detectLocalBackend(), none);
  assert.equal((await detectLocalBackend()).python, false);
  for (const hostname of ['example.github.io', '192.168.1.5', '']) {
    stub({ hostname, respond: () => json(HEALTH_NOW) });
    assert.deepEqual(await detectLocalBackend(), none, hostname);
    assert.equal(calls.length, 0, 'never asks a host that is not local');
  }
  stub({ hostname: 'localhost', respond: () => json(HEALTH_NOW) });
  assert.deepEqual(await detectLocalBackend(), { python: true, losslessAssets: true });
});

test('detectLocalBackend gives up after 1.2 s', async () => {
  stub({
    respond: (_url, init) =>
      new Promise((_resolve, reject) => init.signal.addEventListener('abort', () => reject(init.signal.reason))),
  });
  const started = Date.now();
  assert.deepEqual(await detectLocalBackend(), { python: false, losslessAssets: false });
  assert.ok(Date.now() - started >= 1100);
});

// ---- T04-3 · one controller table (js/pdf_job.js, C04 v1) -------------------------------------
// Inline monotonic time with due callbacks and held adapter replies: no sleeps, no global clock.
// A and B share Effect (with DARK and Level); C is Link BL+BR rated 3 with the TL/T/TR donor; the
// Original back. Time starts at the first current required Hi-Fi failure.

const EFFECT = { assetId: 'frame:effect', copyIds: ['a', 'b'], failures: [{ variant: 'lossless', reason: 'invalid' }], standardUsable: true };
const DONOR = { assetId: 'frame:link/TL-T-TR', copyIds: ['c'], failures: [{ variant: 'lossless', reason: 'decode' }], standardUsable: true };
const REQUIREMENTS = [
  { assetId: 'frame:effect', copyIds: ['a', 'b'], variants: 'paired' },
  { assetId: 'attribute:DARK', copyIds: ['a', 'b', 'c'], variants: 'paired' },
  { assetId: 'icon:level', copyIds: ['a', 'b'], variants: 'paired' },
  { assetId: 'frame:link/BL-BR', copyIds: ['c'], variants: 'paired' },
  { assetId: 'frame:link/TL-T-TR', copyIds: ['c'], variants: 'paired' },
  { assetId: 'back:og', copyIds: ['a', 'b', 'c'], variants: 'paired' },
];

function testClock() {
  let t = 0;
  const due = [];
  return {
    now: () => t,
    setTimer(fn, ms) {
      const timer = { at: t + ms, fn };
      due.push(timer);
      return timer;
    },
    clearTimer(timer) {
      const i = due.indexOf(timer);
      if (i >= 0) due.splice(i, 1);
    },
    // Moves time to `to` without running anything
    set(to) {
      t = to;
    },
    // Moves time to `to` and runs the callbacks due by then, in time order, alone
    advance(to) {
      t = to;
      for (const timer of [...due].sort((x, y) => x.at - y.at)) {
        if (timer.at > t) break;
        due.splice(due.indexOf(timer), 1);
        timer.fn();
      }
    },
    pending: () => due.length,
  };
}

const settle = () => new Promise((resolve) => setImmediate(resolve));

function controllerRig() {
  const clock = testClock();
  const replies = [];
  const downloads = [];
  const views = [];
  const events = [];
  // Saved settings with the order rule of js/settings.js: an older order never writes over a newer
  const storage = { writes: [], settled: 0 };
  const save = (settings, order) => {
    if (order < storage.settled) return;
    storage.settled = order;
    storage.writes.push({ settings, order });
  };
  const ctl = createPdfJobController({
    now: clock.now,
    setTimer: clock.setTimer,
    clearTimer: clock.clearTimer,
    download: (blob, filename) => downloads.push({ blob, filename }),
    saveSettings: save,
    onUpdate: (v) => views.push(v),
    log: (e) => events.push(e),
  });
  const adapter = {
    run(req) {
      let resolve;
      let reject;
      const promise = new Promise((res, rej) => {
        resolve = res;
        reject = rej;
      });
      replies.push({ req, resolve, reject });
      return promise;
    },
  };
  const job = (jobId) => ({
    jobId,
    engine: 'python',
    assetMode: 'lossless',
    snapshotId: `s-${jobId}`,
    settings: { 'asset-mode-switch': true, 'pdf-format': 'a4' },
    saveOrder: 3,
    filename: 'proxies.pdf',
    requirements: REQUIREMENTS,
  });
  const reply = async (i, value) => {
    replies[i].resolve(value);
    await settle();
  };
  const view = () => ctl.view();
  const offers = () => views.filter((v, i) => v.thresholdReached && !views[i - 1]?.thresholdReached).length;
  return { clock, replies, downloads, views, events, storage, save, ctl, adapter, job, reply, view, offers };
}

test('T04-3 count: two failed Retry rounds offer mixed; a changed donor needs fresh consent; refusal makes nothing; one PDF keeps the newer Save', async () => {
  const r = controllerRig();
  const done = r.ctl.start(r.job('j1'), r.adapter);
  assert.equal(r.replies[0].req.attempt, 0);
  assert.equal(r.replies[0].req.policy, 'requested');
  // The first required Hi-Fi failure: paused at once with Retry, all-Lo-Fi and Cancel, no mixed
  await r.reply(0, { kind: 'issues', issues: [EFFECT] });
  let v = r.view();
  assert.equal(v.firstFailureMs, 0);
  assert.equal(v.failedRetries, 0);
  assert.deepEqual(
    [v.actions.retry, v.actions.allStandard, v.actions.cancel, v.actions.mixed],
    [true, true, true, false]
  );
  // Retry fails at 5 s: one round counted, still no mixed
  r.clock.advance(5000);
  assert.equal(r.ctl.act('retry', v.revision), true);
  assert.equal(r.ctl.act('retry', v.revision), false, 'a Retry under way is not repeated');
  assert.equal(r.replies[1].req.attempt, 1);
  await r.reply(1, { kind: 'issues', issues: [EFFECT] });
  v = r.view();
  assert.equal(v.failedRetries, 1);
  assert.equal(v.actions.mixed, false);
  // While paused the live deck changes and a newer Save happens (order 5 > the job's 3)
  r.save({ 'asset-mode-switch': false, 'pdf-format': 'letter' }, 5);
  // Retry fails at 8 s: the second round offers mixed, once
  r.clock.advance(8000);
  r.ctl.act('retry', v.revision);
  await r.reply(2, { kind: 'issues', issues: [EFFECT] });
  v = r.view();
  assert.equal(v.failedRetries, 2);
  assert.equal(v.thresholdReached, true);
  assert.equal(v.actions.mixed, true);
  assert.equal(r.offers(), 1);
  // Approve Effect for A/B
  assert.equal(r.ctl.act('mixed', v.revision), true);
  v = r.view();
  assert.deepEqual(v.disclosure.set, [{ assetId: 'frame:effect', copyIds: ['a', 'b'] }]);
  const oldRevision = v.revision;
  assert.equal(r.ctl.act('approve', v.revision), true);
  assert.equal(r.ctl.act('approve', v.revision), false, 'double activation is one approval');
  assert.deepEqual(r.replies[3].req, {
    jobId: 'j1', attempt: 3, policy: 'mixed', approved: [{ assetId: 'frame:effect', copyIds: ['a', 'b'] }],
    signal: r.replies[3].req.signal, onFirstFailure: r.replies[3].req.onFirstFailure,
  });
  // Revalidation finds C's donor failing too: the old approval is gone, a full new disclosure
  await r.reply(3, { kind: 'plan-changed', issues: [EFFECT, DONOR] });
  v = r.view();
  assert.ok(v.revision > oldRevision);
  assert.equal(v.disclosure, null);
  assert.equal(r.ctl.act('approve', oldRevision), false, 'the old approval cannot cover C');
  assert.equal(r.downloads.length, 0);
  // Refusal: nothing made or written
  r.ctl.act('mixed', v.revision);
  assert.deepEqual(r.view().disclosure.set, [
    { assetId: 'frame:effect', copyIds: ['a', 'b'] },
    { assetId: 'frame:link/TL-T-TR', copyIds: ['c'] },
  ]);
  assert.equal(r.ctl.act('decline', v.revision), true);
  assert.equal(r.replies.length, 4);
  assert.equal(r.downloads.length, 0);
  assert.equal(r.storage.writes.length, 1, 'only the newer Save');
  // Explicit consent to the current list: one PDF with exactly those substitutions
  v = r.view();
  r.ctl.act('mixed', v.revision);
  r.ctl.act('approve', v.revision);
  assert.equal(r.replies[4].req.attempt, 4);
  assert.deepEqual(r.replies[4].req.approved, [
    { assetId: 'frame:effect', copyIds: ['a', 'b'] },
    { assetId: 'frame:link/TL-T-TR', copyIds: ['c'] },
  ]);
  await r.reply(4, { kind: 'pdf', blob: new Blob(['%PDF']) });
  const outcome = await done;
  assert.equal(r.downloads.length, 1);
  assert.equal(outcome.status, 'downloaded');
  assert.equal(outcome.policy, 'mixed');
  const drawn = Object.fromEntries(outcome.results.map((x) => [x.assetId, x.drawn]));
  assert.deepEqual(drawn, {
    'frame:effect': 'standard',
    'attribute:DARK': 'lossless',
    'icon:level': 'lossless',
    'frame:link/BL-BR': 'lossless',
    'frame:link/TL-T-TR': 'standard',
    'back:og': 'lossless',
  });
  assert.deepEqual(outcome.downgraded.sort(), ['a', 'b', 'c']);
  // The job's save (order 3) came after the newer Save (5): the newer one stands
  assert.deepEqual(r.storage.writes, [{ settings: { 'asset-mode-switch': false, 'pdf-format': 'letter' }, order: 5 }]);
  assert.equal(r.clock.pending(), 0);
});

test('T04-3 time: no mixed at 29,999 ms; the due callback alone offers it at 30,000 ms; Cancel makes a late success inert', async () => {
  const r = controllerRig();
  const done = r.ctl.start(r.job('j2'), r.adapter);
  await r.reply(0, { kind: 'issues', issues: [EFFECT] });
  let v = r.view();
  r.clock.advance(1000);
  r.ctl.act('retry', v.revision);
  await r.reply(1, { kind: 'issues', issues: [EFFECT] });
  v = r.view();
  assert.equal(v.failedRetries, 1);
  // The next Retry starts at 29,998 ms and is held
  r.clock.advance(29998);
  r.ctl.act('retry', v.revision);
  r.clock.advance(29999);
  r.ctl.wake();
  v = r.view();
  assert.equal(v.thresholdReached, false);
  assert.equal(v.actions.mixed, false);
  // 30,000 ms: only the due callback runs, and offers the choice once, mid-Retry
  r.clock.advance(30000);
  v = r.view();
  assert.equal(v.thresholdReached, true);
  assert.equal(r.offers(), 1);
  assert.equal(v.actions.retry, false, 'the held Retry is not repeated');
  assert.equal(v.actions.cancel, true);
  // It acts only on the complete disclosure it cites, never authorizes by itself
  assert.equal(v.assessment.complete, true);
  assert.equal(v.disclosure, null);
  assert.equal(r.downloads.length, 0);
  // Cancel while waiting, then the held Retry succeeds late
  assert.equal(r.ctl.act('cancel'), true);
  await r.reply(2, { kind: 'pdf', blob: new Blob(['%PDF']) });
  const outcome = await done;
  assert.equal(outcome.status, 'cancelled');
  assert.equal(r.downloads.length, 0);
  assert.equal(r.storage.writes.length, 0);
  assert.equal(r.clock.pending(), 0);
  assert.ok(r.replies[2].req.signal.aborted, 'the held request was abandoned');
  assert.ok(r.events.some((e) => e.type === 'late'), 'the late reply was recorded and ignored');
});

// ---- T04-4 · local job adapter (js/pdf_server.js requestServerPdf, API 3) ----------------------

const HEALTH_V3 = { ...HEALTH_NOW, losslessAssets: false };
const JOB_ITEMS = [
  { qty: 2, copyIds: ['a', 'b'], model: { name: 'A' } },
  { qty: 1, copyIds: ['c'], model: { name: 'C' }, photo: new Blob(['art'], { type: 'image/png' }) },
];
const JOB_OPTIONS = { format: 'a4', backMode: 'og', watermark: { mode: 'none' }, assetMode: 'lossless' };
const JOB = { jobId: 'j7', attempt: 3, policy: 'mixed', approved: [{ assetId: 'frame:effect', copyIds: ['a', 'b'] }] };
const echoed = (job, extra = {}) =>
  new Response(new Blob(['%PDF-1.4']), {
    status: 200,
    headers: { 'Content-Type': 'application/pdf', 'X-PF-Job': job.jobId, 'X-PF-Attempt': String(job.attempt), 'X-PF-Policy': job.policy, ...extra },
  });
function stubJobServer(health, answer) {
  stub({ respond: (url, init) => (url === '/api/health' ? json(health) : answer(url, init)) });
  globalThis.FileReader = class {
    readAsDataURL(blob) {
      blob.arrayBuffer().then((b) => {
        this.result = `data:${blob.type};base64,${Buffer.from(b).toString('base64')}`;
        this.onloadend();
      }, this.onerror);
    }
  };
}
const posted = () => calls.filter((c) => c.url === '/api/export-pdf');

test('T04-4 requestServerPdf: the job, copy IDs and original mode are sent; a PDF counts only with its echoes; nothing is downloaded', async () => {
  stubJobServer(HEALTH_V3, () => echoed(JOB));
  const res = await requestServerPdf(JOB, JOB_ITEMS, JOB_OPTIONS);
  assert.equal(res.kind, 'pdf');
  assert.ok(res.blob.size > 0);
  const body = JSON.parse(posted()[0].init.body);
  assert.deepEqual(body.job, { v: 1, ...JOB });
  assert.deepEqual(body.items.map((i) => i.copyIds), [['a', 'b'], ['c']]);
  assert.equal(body.options.assetMode, 'lossless');
  assert.match(body.items[1].model.artworkUrl, /^data:image\/png;base64,/);
  // Missing or mismatched echoes (a restarted legacy server ignoring the job) are not a result
  for (const bad of [{ 'X-PF-Job': '' }, { 'X-PF-Attempt': '2' }, { 'X-PF-Policy': 'requested' }, { 'Content-Type': 'text/html' }]) {
    stubJobServer(HEALTH_V3, () => echoed(JOB, bad));
    const err = await requestServerPdf(JOB, JOB_ITEMS, JOB_OPTIONS).catch((e) => e);
    assert.ok(err instanceof ServerJobError && err.kind === 'protocol', JSON.stringify(bad));
  }
});

test('T04-4 requestServerPdf: only a typed 409 for this job and attempt is a source result; old servers get nothing', async () => {
  const issue = { assetId: 'frame:effect', copyIds: ['a', 'b'], failures: [{ variant: 'lossless', reason: 'invalid' }], standardUsable: true };
  const typed = (detail) => () => json({ detail }, 409);
  const base = { code: 'lossless_assets_unavailable', message: 'x', jobId: 'j7', attempt: 3, issues: [issue] };
  const requested = { ...JOB, policy: 'requested', approved: [] };
  stubJobServer(HEALTH_V3, typed(base));
  assert.deepEqual(await requestServerPdf(requested, JOB_ITEMS, JOB_OPTIONS), {
    kind: 'issues', code: 'lossless_assets_unavailable', issues: [issue],
  });
  stubJobServer(HEALTH_V3, typed({ ...base, code: 'asset_plan_changed', issues: [] }));
  assert.deepEqual(await requestServerPdf(JOB, JOB_ITEMS, JOB_OPTIONS), { kind: 'plan-changed', issues: [] });
  // Wrong attempt or job, invented copies, unknown reasons, untyped 409, 400 and 500: never consent
  const notResults = [
    typed({ ...base, attempt: 2 }),
    typed({ ...base, jobId: 'j6' }),
    typed({ ...base, issues: [{ ...issue, copyIds: ['a', 'z'] }] }),
    typed({ ...base, issues: [{ ...issue, failures: [{ variant: 'lossless', reason: 'boom' }] }] }),
    typed({ ...base, code: 'something_else' }),
    typed({ ...base, issues: [] }),
    () => new Response('conflict', { status: 409 }),
    () => json({ detail: 'bad request' }, 400),
    () => json({ detail: 'PDF generation failed' }, 500),
  ];
  for (const answer of notResults) {
    stubJobServer(HEALTH_V3, answer);
    const err = await requestServerPdf(requested, JOB_ITEMS, JOB_OPTIONS).catch((e) => e);
    assert.ok(err instanceof ServerJobError, String(err));
  }
  // An API 2 server, or one without api: restart/update, and no job is sent
  const healthBeforeJobs = [{ ...HEALTH_NOW, api: 2 }, HEALTH_OLD, { status: 'ok', engine: 'python-pillow-reportlab' }];
  for (const health of healthBeforeJobs) {
    stubJobServer(health, () => echoed(JOB));
    const err = await requestServerPdf(JOB, JOB_ITEMS, JOB_OPTIONS).catch((e) => e);
    assert.ok(err instanceof ServerOutdatedError, String(err));
    assert.equal(posted().length, 0);
  }
  // Unknown mode or policy, or copy IDs that do not match the quantity: TypeError, nothing asked
  for (const [job, items, options] of [
    [JOB, JOB_ITEMS, { ...JOB_OPTIONS, assetMode: 'Hi-Fi' }],
    [{ ...JOB, policy: 'auto' }, JOB_ITEMS, JOB_OPTIONS],
    [JOB, [{ ...JOB_ITEMS[0], copyIds: ['a'] }], JOB_OPTIONS],
    [JOB, [JOB_ITEMS[0], { ...JOB_ITEMS[1], copyIds: ['a'] }], JOB_OPTIONS],
  ]) {
    stubJobServer(HEALTH_V3, () => echoed(JOB));
    const err = await requestServerPdf(job, items, options).catch((e) => e);
    assert.ok(err instanceof TypeError, String(err));
    assert.equal(calls.length, 0);
  }
});

test('requestServerPdf classifies missing artwork only for the exact ordered requested copies', async () => {
  const requested = { ...JOB, policy: 'requested', approved: [] };
  const items = [
    { qty: 2, copyIds: ['a', 'b'], model: { name: 'A', artworkUrl: 'https://example.invalid/primary' } },
    { qty: 1, copyIds: ['c'], model: { name: 'C', artworkFallbackUrl: 'https://example.invalid/fallback' } },
    { qty: 1, copyIds: ['d'], model: { name: 'D' } },
  ];
  const first = { itemIndex: 0, name: 'A', quantity: 2, reason: 'unavailable', copyIds: ['a', 'b'] };
  const second = { itemIndex: 1, name: 'C', quantity: 1, reason: 'unavailable', copyIds: ['c'] };
  const detail = { code: 'artwork_unavailable', jobId: requested.jobId, attempt: requested.attempt, issues: [first, second] };
  const rejectWith = (answer) => {
    stubJobServer(HEALTH_V3, () => json({ detail: answer }, 409));
    return requestServerPdf(requested, items, JOB_OPTIONS);
  };

  await assert.rejects(rejectWith({ ...detail, message: 'Server detail is for diagnostics' }), (error) => {
    assert.ok(error instanceof ServerJobError);
    assert.equal(error.kind, 'missing-picture');
    assert.deepEqual(error.detail, detail);
    return true;
  });
  for (const answer of [
    { ...detail, jobId: 'other' },
    { ...detail, attempt: requested.attempt - 1 },
    { ...detail, issues: [] },
    { ...detail, issues: [null] },
    { ...detail, issues: [second, first] },
    { ...detail, issues: [first, first] },
    ...[
      { itemIndex: -1 }, { itemIndex: items.length }, { name: 'Different card' }, { quantity: 1 },
      { reason: 'decode' }, { copyIds: ['b', 'a'] }, { copyIds: ['a', 'c'] }, { address: 'unexpected' },
      { itemIndex: 2, name: 'D', quantity: 1, copyIds: ['d'] },
    ].map((patch) => ({ ...detail, issues: [{ ...first, ...patch }] })),
  ]) {
    await assert.rejects(rejectWith(answer), { name: 'ServerJobError', kind: 'protocol' });
  }
});

// ---- T04-4 · the asset mode on both adapters (moved from the pre-job exports) -----------------
// exportDeckViaPythonServer and exportDeckToPdf are gone: one controller drives both engines
// (B04b, C04 v1). Their mode checks stay, on the adapters (T04-1 ledger). An unknown mode is a
// TypeError before anything is read, drawn or sent (LL1-F-008); missing, undefined and null are
// 'standard'; the mode is the one the job was given, whatever is switched meanwhile. Neither
// adapter downloads or saves: it returns a PDF (Blob) or typed source results.

const BAD_MODES = ['Hi-Fi', 'Lossless', '', 0, 1, false, true, ['lossless'], []];
const SAME_AS_STANDARD = [['omitted'], ['undefined', undefined], ['null', null], ['standard', 'standard']];
const BACKS = ['none', 'custom', 'tcg', 'og'];
const withMode = (options, mode) => {
  const copy = { ...options };
  if (mode.length > 1) copy.assetMode = mode[1];
  return copy;
};
// A custom back as sealed bytes (the doubles below decode it to a picture named "custom")
const CUSTOM_BACK = new Blob(['RIFF....WEBPcustom'], { type: 'image/webp' });
const REQUESTED = { jobId: 'j1', attempt: 0, policy: 'requested', approved: [] };
const MODE_ITEMS = [
  { qty: 2, copyIds: ['a', 'b'], model: { name: 'A', artworkUrl: 'https://x/a.jpg' } },
  { qty: 1, copyIds: ['c'], model: { name: 'C', artworkUrl: 'blob:http://127.0.0.1/photo' }, photo: new Blob(['art'], { type: 'image/png' }) },
];
const serverOptions = (backMode) => ({
  format: 'a4', scale: 100, gap: 1, backMode, customBack: backMode === 'custom' ? CUSTOM_BACK : null, watermark: { mode: 'none' },
});
// Counts the bytes read for the request (photo and custom back): none for an unknown mode
function countReads() {
  const counter = { reads: 0 };
  const Reader = globalThis.FileReader;
  globalThis.FileReader = class extends Reader {
    readAsDataURL(blob) {
      counter.reads++;
      super.readAsDataURL(blob);
    }
  };
  return counter;
}

for (const backMode of BACKS) {
  test(`requestServerPdf, ${backMode} back: an unknown mode is a TypeError, nothing converted or sent`, async () => {
    for (const mode of BAD_MODES) {
      stubJobServer(HEALTH_V3, () => echoed(REQUESTED));
      const counter = countReads();
      const err = await requestServerPdf(REQUESTED, MODE_ITEMS, { ...serverOptions(backMode), assetMode: mode }).then(
        () => null,
        (e) => e
      );
      const what = JSON.stringify(mode);
      assert.ok(err instanceof TypeError, `${what}: ${err}`);
      assert.equal(calls.length, 0, `${what}: no health check and no POST`);
      assert.equal(counter.reads, 0, `${what}: no photo or custom back converted`);
    }
  });

  test(`requestServerPdf, ${backMode} back: missing, undefined, null and standard send the same; lossless only differs in its mode`, async () => {
    const sent = [];
    for (const mode of [...SAME_AS_STANDARD, ['lossless', 'lossless']]) {
      stubJobServer(HEALTH_V3, () => echoed(REQUESTED));
      const counter = countReads();
      const res = await requestServerPdf(REQUESTED, MODE_ITEMS, withMode(serverOptions(backMode), mode));
      assert.equal(res.kind, 'pdf', mode[0]);
      assert.equal(posted().length, 1, mode[0]);
      assert.ok(calls.every((c) => !c.url.startsWith('blob:')), `${mode[0]}: the sealed bytes are sent, no page URL is read`);
      assert.equal(counter.reads, backMode === 'custom' ? 2 : 1, `${mode[0]}: the photo, and the custom back, converted once`);
      sent.push(JSON.parse(posted()[0].init.body));
    }
    const standard = sent[0];
    assert.equal(standard.options.assetMode, 'standard');
    assert.equal(standard.options.backMode, backMode);
    assert.equal(
      standard.options.customBackDataUrl,
      backMode === 'custom' ? `data:image/webp;base64,${Buffer.from('RIFF....WEBPcustom').toString('base64')}` : ''
    );
    assert.equal(standard.items[0].model.artworkUrl, 'https://x/a.jpg');
    assert.match(standard.items[1].model.artworkUrl, /^data:image\/png;base64,/);
    for (const body of sent.slice(1, -1)) assert.deepEqual(body, standard);
    assert.deepEqual(sent.at(-1), { ...standard, options: { ...standard.options, assetMode: 'lossless' } });
  });
}

test('requestServerPdf: in every valid mode only a typed 409 for the job is a source result; other answers never are', async () => {
  for (const mode of [...SAME_AS_STANDARD, ['lossless', 'lossless']]) {
    const hifi = mode[0] === 'lossless';
    const issue = {
      assetId: 'frame:effect',
      copyIds: ['a', 'b'],
      failures: [{ variant: hifi ? 'lossless' : 'standard', reason: 'invalid' }],
      standardUsable: hifi ? true : null,
    };
    const code = hifi ? 'lossless_assets_unavailable' : 'required_asset_unavailable';
    const typed = { code, message: 'x', jobId: REQUESTED.jobId, attempt: REQUESTED.attempt, issues: [issue] };
    const answers = [
      [() => json({ detail: typed }, 409), { kind: 'issues', code, issues: [issue] }],
      [() => json({ detail: "Unknown assetMode 'x'" }, 400), 'request'],
      [() => json({ detail: { code: 'something_else' } }, 409), 'protocol'],
      [() => json({ detail: 'PDF generation failed' }, 500), 'server'],
    ];
    for (const [answer, want] of answers) {
      stubJobServer(HEALTH_V3, answer);
      const got = await requestServerPdf(REQUESTED, MODE_ITEMS, withMode(serverOptions('og'), mode)).catch((e) => e);
      if (typeof want === 'string') assert.ok(got instanceof ServerJobError && got.kind === want, `${mode[0]}: ${got}`);
      else assert.deepEqual(got, want, mode[0]);
      assert.equal(posted().length, 1);
    }
  }
});

test('requestServerPdf sends the mode it was given, whatever is switched meanwhile', async () => {
  for (const [given, later, sent] of [
    ['lossless', 'standard', 'lossless'],
    ['standard', 'lossless', 'standard'],
    [null, 'lossless', 'standard'],
  ]) {
    stubJobServer(HEALTH_V3, () => echoed(REQUESTED));
    const options = { ...serverOptions('og'), assetMode: given };
    const run = requestServerPdf(REQUESTED, MODE_ITEMS, options);
    options.assetMode = later;
    await run;
    assert.equal(JSON.parse(posted()[0].init.body).options.assetMode, sent, `${given} then ${later}`);
  }
});

// js/pdf.js, the browser adapter, with jsPDF, canvases, document, fetch and Image as
// recording doubles: every image put in the PDF is traced back to the tile, the custom back or the
// asset files drawn. Asset files arrive as bytes (a .webp with a whole RIFF header) and decode to
// a small opaque picture that remembers its URL.
let rec;
let encoded = [];
function stubBrowser({ jsPDF = true, failImages = false } = {}) {
  rec = { created: 0, encoded: 0, images: 0, docs: 0, saves: 0, outputs: 0, ops: [] };
  const lineage = (x) => (x.tag ? [x.tag] : x.url ? [x.url] : (x.drawn || []).flatMap(lineage));
  globalThis.HTMLCanvasElement = class {
    constructor(tag) {
      this.tag = tag;
      this.width = 300;
      this.height = 150;
      this.drawn = [];
    }
    getContext() {
      const base = {
        drawImage: (src) => this.drawn.push(src),
        getImageData: () => ({ data: new Uint8Array(Math.max(1, this.width * this.height) * 4).fill(255) }),
        measureText: (s) => ({ width: String(s).length * 6 }),
        createLinearGradient: () => ({ addColorStop() {} }),
        createRadialGradient: () => ({ addColorStop() {} }),
      };
      return new Proxy(base, { get: (obj, k) => obj[k] ?? (() => {}) });
    }
    toDataURL(mime, quality) {
      rec.encoded++;
      encoded.push({ mime, quality, from: [...new Set(lineage(this))].sort() });
      return `data:${mime};base64,${encoded.length - 1}`;
    }
  };
  globalThis.document = {
    createElement: () => {
      rec.created++;
      return new HTMLCanvasElement();
    },
    body: { appendChild() {} },
  };
  globalThis.Image = class {
    set src(u) {
      rec.images++;
      // Asset bytes arrive through an object URL (js/assets.js decodeImageBlob): the picture
      // remembers the URL its bytes were fetched from
      const blob = String(u).startsWith('blob:') ? resolveObjectURL(u) : null;
      if (blob) {
        blob.arrayBuffer().then((b) => {
          this.url = decodeURI(Buffer.from(b).subarray(12).toString());
          this.width = this.naturalWidth = 8;
          this.height = this.naturalHeight = 8;
          this.onload();
        });
        return;
      }
      this.url = decodeURI(u);
      this.width = this.naturalWidth = CARD_WIDTH;
      this.height = this.naturalHeight = CARD_HEIGHT;
      queueMicrotask(() => (failImages ? this.onerror() : this.onload()));
    }
  };
  globalThis.fetch = async (url) => {
    if (!String(url).startsWith('./') || failImages) return new Response('', { status: 404 });
    const text = Buffer.from(`RIFF....WEBP${url}`);
    text.writeUInt32LE(text.length - 8, 4);
    return new Response(text, { status: 200 });
  };
  const doc = new Proxy(
    {},
    {
      get: (_, method) => (...args) => {
        if (method === 'save') rec.saves++;
        if (method === 'addImage') args[0] = encoded[Number(args[0].split(',')[1])];
        rec.ops.push([method, ...args]);
        if (method === 'output') {
          rec.outputs++;
          return new Blob(['%PDF-1.4'], { type: 'application/pdf' });
        }
      },
    }
  );
  globalThis.window = jsPDF
    ? {
        jspdf: {
          jsPDF: function (opts) {
            rec.docs++;
            rec.ops.push(['new', opts]);
            return doc;
          },
        },
      }
    : {};
}
const MODEL = { frameType: 'spell', cardCategory: 'spell', name: 'A', desc: '', artworkUrl: '' };
const WATERMARK = { text: '', mode: 'none', effectLogo: false };
const nothingDone = () => ({ created: 0, encoded: 0, images: 0, docs: 0, saves: 0, outputs: 0, ops: [] });
// A sealed browser job of two copies of one card, with its requirements, in a mode
function browserJob(backMode, mode) {
  const items = [{ qty: 2, copyIds: ['a', 'b'], model: MODEL }];
  const options = withMode({ format: 'a4', backMode, watermark: WATERMARK, customBack: backMode === 'custom' ? CUSTOM_BACK : null }, mode);
  return { items, options, requirements: jobRequirements(items, WATERMARK, backMode) };
}
const runRequested = (adapter) => adapter.run({ attempt: 0, policy: 'requested', approved: [], signal: new AbortController().signal });
// The asset files an image put in the PDF was drawn from, or the custom back
const sourcesOf = (ops, format) => ops.filter((o) => o[0] === 'addImage' && o[2] === format).map((o) => o[1].from);
// Every call to jsPDF with the images left out: pages, positions, sizes and marks
const geometry = (ops) => ops.map((o) => (o[0] === 'addImage' ? ['addImage', o[1].mime, o[1].quality, ...o.slice(2)] : o));

for (const backMode of BACKS) {
  test(`createBrowserPdfAdapter, ${backMode} back: an unknown mode is a TypeError before any image, page or PDF, with or without jsPDF`, () => {
    for (const jsPDF of [true, false]) {
      for (const mode of BAD_MODES) {
        stubBrowser({ jsPDF });
        const job = browserJob(backMode, ['bad', mode]);
        assert.throws(() => createBrowserPdfAdapter(job), TypeError, JSON.stringify(mode));
        assert.deepEqual(rec, nothingDone(), JSON.stringify(mode));
      }
    }
  });

  test(`createBrowserPdfAdapter, ${backMode} back: missing, undefined, null and standard agree; lossless keeps the layout; a PDF is returned, never saved`, async () => {
    const runs = [];
    for (const mode of [...SAME_AS_STANDARD, ['lossless', 'lossless']]) {
      stubBrowser();
      const res = await runRequested(createBrowserPdfAdapter(browserJob(backMode, mode)));
      assert.equal(res.kind, 'pdf', mode[0]);
      assert.ok(res.blob.size > 0, mode[0]);
      assert.equal(rec.docs, 1, mode[0]);
      assert.equal(rec.outputs, 1, `${mode[0]}: the PDF is returned`);
      assert.equal(rec.saves, 0, `${mode[0]}: nothing saved by the adapter`);
      runs.push(rec);
    }
    const standard = runs[0];
    for (const run of runs.slice(1, -1)) assert.deepEqual(run.ops, standard.ops);
    const lossless = runs.at(-1);
    assert.deepEqual(geometry(lossless.ops), geometry(standard.ops));
    // Fronts are drawn from the files of the job's mode
    for (const [run, hifi] of [[standard, false], [lossless, true]]) {
      const fronts = sourcesOf(run.ops, 'PNG');
      assert.equal(fronts.length, 2);
      for (const from of fronts) {
        assert.ok(from.some((u) => u.includes('/frames/Card-spell')) !== hifi, from.join());
        assert.ok(from.some((u) => u.includes('/lossless frames/Card-spell')) === hifi, from.join());
      }
    }
    // Backs: only the Original YGO back has a lossless master
    const backs = [standard, lossless].map((run) => sourcesOf(run.ops, 'JPEG'));
    const expected = {
      none: [[], []],
      custom: [[['custom'], ['custom']], [['custom'], ['custom']]],
      tcg: [Array(2).fill(['./assets/backs/Back_card_yugioh_TCG.webp']), Array(2).fill(['./assets/backs/Back_card_yugioh_TCG.webp'])],
      og: [
        Array(2).fill(['./assets/backs/Back_card_yugioh_OG.webp']),
        Array(2).fill(['./assets/lossless backs/Back_card_yugioh_OG.webp']),
      ],
    }[backMode];
    assert.deepEqual(backs, expected);
  });
}

test('createBrowserPdfAdapter uses the mode it was given, whatever is switched meanwhile', async () => {
  for (const [given, later, back] of [
    ['lossless', 'standard', './assets/lossless backs/Back_card_yugioh_OG.webp'],
    ['standard', 'lossless', './assets/backs/Back_card_yugioh_OG.webp'],
    [null, 'lossless', './assets/backs/Back_card_yugioh_OG.webp'],
  ]) {
    stubBrowser();
    const job = browserJob('og', ['given', given]);
    const adapter = createBrowserPdfAdapter(job);
    job.options.assetMode = later;
    await runRequested(adapter);
    assert.equal(rec.saves, 0);
    assert.deepEqual(sourcesOf(rec.ops, 'JPEG')[0], [back]);
  }
});

test('createBrowserPdfAdapter keeps its errors: no jsPDF is an Error; files that fail give typed source results, no PDF, nothing saved', async () => {
  for (const mode of [...SAME_AS_STANDARD, ['lossless', 'lossless']]) {
    stubBrowser({ jsPDF: false });
    const err = await runRequested(createBrowserPdfAdapter(browserJob('og', mode))).catch((e) => e);
    assert.equal(Object.getPrototypeOf(err), Error.prototype, `${mode[0]}: ${err}`);
    assert.equal(err.message, 'jsPDF library not loaded.');
    assert.equal(rec.saves, 0);
  }
  // Files that do not load: no PDF in either mode, never one with cards drawn without them
  // (C04 v1, GH-03; replaces S1's "Lo-Fi still makes the PDF")
  const base = ASSET_BASE_URL;
  try {
    for (const [i, back] of ['none', 'og'].entries()) {
      for (const mode of [...SAME_AS_STANDARD, ['lossless', 'lossless']]) {
        setAssetBaseUrl(`./cold-${i}-${mode[0]}`);
        stubBrowser({ failImages: true });
        const res = await runRequested(createBrowserPdfAdapter(browserJob(back, mode)));
        const hifi = mode[0] === 'lossless';
        assert.equal(res.kind, 'issues', `${mode[0]} ${back}`);
        assert.deepEqual(res.issues.map((x) => x.assetId), back === 'og' ? ['frame:spell', 'back:og'] : ['frame:spell']);
        for (const issue of res.issues) {
          assert.deepEqual(issue.failures[0], { variant: hifi ? 'lossless' : 'standard', reason: 'missing' });
          assert.equal(issue.standardUsable, hifi ? false : null, `${mode[0]} ${issue.assetId}`);
        }
        assert.equal(rec.docs, 0);
        assert.equal(rec.saves, 0);
      }
    }
  } finally {
    setAssetBaseUrl(base);
  }
});
