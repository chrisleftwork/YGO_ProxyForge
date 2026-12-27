// P12-T · js/errata.js precedence and locale handling (C06 v1, H1-H3).
// One table of the four approved cases, built from inline synthetic strings (O, T, C, FR, "My text": these
// certify no wording) for Sangan 26202165, opened through the production openGoatPack() and resolved with the
// production resolveTextRow()/effectiveText(). The C02 resolve is a stub that knows one primary. No browser,
// fixture file, source download or test-only hook:
//   node --test tests/lossless/js_errata.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';

import { openGoatPack, resolveTextRow, effectiveText } from '../../js/errata.js';

const SANGAN = '26202165';
const resolve = (raw) =>
  raw === SANGAN
    ? { rawPasscode: raw, canonicalId: SANGAN, artworkId: SANGAN, match: 'primary' }
    : { rawPasscode: raw, canonicalId: null, artworkId: null, match: 'unknown' };

async function goatPack(rows) {
  const bytes = new TextEncoder().encode(JSON.stringify({ schema: 1, rows }));
  return openGoatPack(bytes, { resolve, version: 'test1', sha256: createHash('sha256').update(bytes).digest('hex') });
}
const row = (source, locale, desc, evidenceId) => ({ canonicalId: SANGAN, source, locale, desc, evidenceId });

// Each case names the packs in force and the request, then the effective text, the layer it came from, the
// underlying source, the reason and whether the manual key is present. `afterReset` repeats the observation once
// the user has reset that field, which deletes only the manual key.
const CASES = [
  {
    name: 'H1 inherited GOAT in en with both sources: OCG wins, no gap',
    rows: [row('goat-ocg', 'en', 'O', 'test-o'), row('goat-tcg', 'en', 'T', 'test-t')],
    choice: null,
    globalMode: 'goat',
    locale: 'en',
    current: { locale: 'en', status: 'ok', desc: 'C', pendDesc: '' },
    manual: {},
    expect: { desc: 'O', from: 'history', source: 'goat-ocg', evidenceId: 'test-o', reason: null, hasManual: false },
  },
  {
    name: 'H1 only en TCG: manual text masks it, field Reset reveals it with ocg-unavailable',
    rows: [row('goat-tcg', 'en', 'T', 'test-t')],
    choice: null,
    globalMode: 'goat',
    locale: 'en',
    current: { locale: 'en', status: 'ok', desc: 'C', pendDesc: '' },
    manual: { desc: 'My text' },
    expect: { desc: 'My text', from: 'manual', source: 'goat-tcg', evidenceId: 'test-t', reason: 'ocg-unavailable', hasManual: true },
    afterReset: { desc: 'T', from: 'history', source: 'goat-tcg', evidenceId: 'test-t', reason: 'ocg-unavailable', hasManual: false },
  },
  {
    name: 'H2 fr requested with only en TCG: current FR, no history, translation-missing',
    rows: [row('goat-tcg', 'en', 'T', 'test-t')],
    choice: null,
    globalMode: 'goat',
    locale: 'fr',
    current: { locale: 'fr', status: 'ok', desc: 'FR', pendDesc: '' },
    manual: {},
    expect: { desc: 'FR', from: 'current', source: null, evidenceId: null, reason: 'translation-missing', hasManual: false },
  },
  {
    name: 'H3 explicit none under global Edison with an empty manual key: blank until Reset, then current with no warning',
    rows: [row('goat-tcg', 'en', 'T', 'test-t')],
    choice: 'none',
    globalMode: 'edison',
    locale: 'en',
    current: { locale: 'en', status: 'ok', desc: 'C', pendDesc: '' },
    manual: { desc: '' },
    expect: { desc: '', from: 'manual', source: null, evidenceId: null, reason: null, hasManual: true },
    afterReset: { desc: 'C', from: 'current', source: null, evidenceId: null, reason: null, hasManual: false },
  },
];

for (const c of CASES) {
  test(`P12-T ${c.name}`, async () => {
    const goat = await goatPack(c.rows);
    const observe = (manual) => {
      const built = resolveTextRow({
        editGroupId: 'G',
        choice: c.choice,
        globalMode: c.globalMode,
        requestedLocale: c.locale,
        current: c.current,
        manual,
        origin: 'catalog',
        canonicalId: SANGAN,
        packs: { edison: null, goat },
      });
      const text = effectiveText(built);
      assert.equal(text.pendDesc, '', 'the second box stays empty');
      assert.equal(built.choice, c.choice, 'the explicit or inherited choice is preserved');
      return {
        desc: text.desc,
        from: text.from.desc,
        source: built.history ? built.history.source : null,
        evidenceId: built.history ? built.history.evidenceId : null,
        reason: built.reason,
        hasManual: Object.hasOwn(built.manual, 'desc'),
      };
    };
    assert.deepEqual(observe(c.manual), c.expect, 'as requested');
    if (c.afterReset) {
      const { desc: _removed, ...kept } = c.manual;
      assert.deepEqual(observe(kept), c.afterReset, 'after Reset deletes only that manual key');
    }
  });
}

// P12 focused loader receipts. Synthetic bytes and a stub C02-shaped reference exercise
// the loader boundary only; they do not certify a real P11/P13 checked-context supplier.
// Each test imports a fresh module instance to isolate its private slots and replaces fetch
// with a strict in-memory transport; an unexpected request throws rather than using network.
const receiptBytes = (value) => new TextEncoder().encode(JSON.stringify(value));
const receiptHash = (bytes) => createHash('sha256').update(bytes).digest('hex');
const receiptResponse = (bytes) => ({ ok: true, arrayBuffer: async () => bytes.slice().buffer });
const receiptDeferred = () => {
  let resolvePromise;
  const promise = new Promise((resolvePromiseArg) => { resolvePromise = resolvePromiseArg; });
  return { promise, resolve: resolvePromise };
};
let receiptModuleSerial = 0;
async function freshReceiptLoader(t, transport) {
  const before = globalThis.fetch;
  globalThis.fetch = (url, options) => {
    assert.equal(options.redirect, 'error');
    assert.equal(options.cache, 'no-cache');
    return transport(new URL(url));
  };
  t.after(() => { globalThis.fetch = before; });
  const url = new URL('../../js/errata.js', import.meta.url);
  url.searchParams.set('receipt-case', String(++receiptModuleSerial));
  return import(url.href);
}
function receiptFixture() {
  const goatBytes = receiptBytes({ schema: 1, rows: [row('goat-tcg', 'en', 'T', 'receipt-test')] });
  const edisonBytes = receiptBytes({ [SANGAN]: { desc: { en: 'E' } } });
  const goat = { version: 'test-goat', path: 'goat_errata.json', sha256: receiptHash(goatBytes) };
  const edison = { version: 'test-edison', path: 'edison_errata.json', sha256: receiptHash(edisonBytes) };
  const declaration = receiptBytes({ version: 1, resources: [
    { kind: 'data', id: 'pf-goat', version: goat.version, files: [{ path: goat.path, sha256: goat.sha256 }] },
    { kind: 'data', id: 'pf-edison', version: edison.version, files: [{ path: edison.path, sha256: edison.sha256 }] },
  ] });
  const declarationSha256 = receiptHash(declaration);
  const reference = Object.freeze({
    descriptor: Object.freeze({ contract: 'C02', version: 1, datasetId: 'pf-reference',
      datasetVersion: 'test-reference', asOf: '2026-12-18', sha256: 'a'.repeat(64) }),
    resolve,
  });
  return { goatBytes, edisonBytes, declaration, reference,
    goat: { ...goat, declarationSha256 }, edison: { ...edison, declarationSha256 } };
}
const receiptStart = (loader, id, f, operation = 'observe') => loader.beginHistorySlotReceipt(id, {
  operation, reference: f.reference, expected: id === 'pf-goat' ? f.goat : f.edison,
});

// Pre-declaration failure cannot present expected pins as observed, and observation is
// distinct from an explicit retry. Retry must issue fresh work and invalidate the old receipt.
test('P12 receipts: early failure, cached observation and fresh retry', async (t) => {
  const f = receiptFixture();
  let declarationCalls = 0;
  let fileCalls = 0;
  const loader = await freshReceiptLoader(t, async (url) => {
    if (url.pathname.endsWith('/assets/runtime-resources.json')) {
      declarationCalls++;
      if (declarationCalls === 1) throw new Error('synthetic offline declaration');
      return receiptResponse(f.declaration);
    }
    if (url.pathname.endsWith('/goat_errata.json')) { fileCalls++; return receiptResponse(f.goatBytes); }
    throw new Error(`unexpected request ${url.pathname}`);
  });
  const first = receiptStart(loader, 'pf-goat', f);
  const joined = receiptStart(loader, 'pf-goat', f);
  assert.equal(joined.completion, first.completion);
  const failed = await first.completion;
  assert.equal(failed.state, 'unavailable');
  assert.equal(failed.reason, 'fetch-failed');
  assert.equal(failed.verifiedDeclaration, null);
  assert.equal(failed.verifiedFile, null);
  assert.equal(loader.isCurrentHistoryReceipt(first, failed), true);
  assert.equal(loader.isCurrentHistoryReceipt(joined, failed), true);
  const observed = receiptStart(loader, 'pf-goat', f);
  assert.equal(await observed.completion, failed);
  assert.equal(declarationCalls, 1);
  const retry = receiptStart(loader, 'pf-goat', f, 'retry');
  assert.notEqual(retry.attemptGeneration, first.attemptGeneration);
  assert.equal(loader.isCurrentHistoryReceipt(first, failed), false);
  const ready = await retry.completion;
  assert.equal(ready.state, 'ready');
  assert.equal(ready.verifiedDeclaration.declarationSha256, receiptHash(f.declaration));
  assert.equal(ready.verifiedDeclaration.declaredFileSha256, receiptHash(f.goatBytes));
  assert.deepEqual(ready.verifiedFile, { path: f.goat.path, sha256: receiptHash(f.goatBytes) });
  assert.equal(ready.reference, f.reference);
  assert.equal(ready.view.find(SANGAN, 'goat-tcg', 'en').desc, 'T');
  assert.equal(loader.isCurrentHistoryReceipt(retry, ready), true);
  assert.equal(loader.isCurrentHistoryReceipt({ ...retry }, ready), false);
  const otherReference = Object.freeze({ descriptor: f.reference.descriptor, resolve });
  assert.throws(() => loader.beginHistorySlotReceipt('pf-goat', {
    operation: 'observe', reference: otherReference, expected: f.goat,
  }), (error) => error.code === 'ready-context-incompatible');
  assert.equal(declarationCalls, 2);
  assert.equal(fileCalls, 1);
});

// Independently pinned declaration and actual file checks are separate evidence.
test('P12 receipts: declaration mismatch and file mismatch retain only verified evidence', async (t) => {
  const f = receiptFixture();
  let stage = 'declaration';
  let fileCalls = 0;
  const loader = await freshReceiptLoader(t, async (url) => {
    if (url.pathname.endsWith('/assets/runtime-resources.json')) {
      return receiptResponse(stage === 'declaration' ? receiptBytes({ version: 1, resources: [] }) : f.declaration);
    }
    if (url.pathname.endsWith('/goat_errata.json')) { fileCalls++; return receiptBytesResponse(); }
    throw new Error(`unexpected request ${url.pathname}`);
  });
  function receiptBytesResponse() { return receiptResponse(receiptBytes({ schema: 1, rows: [] })); }
  const wrongDeclaration = receiptStart(loader, 'pf-goat', f);
  const first = await wrongDeclaration.completion;
  assert.equal(first.state, 'unavailable');
  assert.equal(first.reason, 'digest-mismatch');
  assert.equal(first.verifiedDeclaration, null);
  assert.equal(first.verifiedFile, null);
  assert.equal(fileCalls, 0);
  stage = 'file';
  const retry = receiptStart(loader, 'pf-goat', f, 'retry');
  const second = await retry.completion;
  assert.equal(second.state, 'unavailable');
  assert.equal(second.reason, 'digest-mismatch');
  assert.equal(second.verifiedDeclaration.declarationSha256, receiptHash(f.declaration));
  assert.equal(second.verifiedFile, null);
  assert.equal(second.view, null);
  assert.equal(loader.isCurrentHistoryReceipt(wrongDeclaration, first), false);
  assert.equal(loader.isCurrentHistoryReceipt(retry, second), true);
  assert.equal(fileCalls, 1);
});

test('P12 receipts: verified file with invalid pack never yields a ready view', async (t) => {
  const f = receiptFixture();
  const invalid = receiptBytes({ schema: 2, rows: [] });
  const expected = { ...f.goat, sha256: receiptHash(invalid) };
  const declaration = receiptBytes({ version: 1, resources: [{
    kind: 'data', id: 'pf-goat', version: expected.version,
    files: [{ path: expected.path, sha256: expected.sha256 }],
  }] });
  expected.declarationSha256 = receiptHash(declaration);
  const loader = await freshReceiptLoader(t, async (url) => {
    if (url.pathname.endsWith('/assets/runtime-resources.json')) return receiptResponse(declaration);
    if (url.pathname.endsWith('/goat_errata.json')) return receiptResponse(invalid);
    throw new Error(`unexpected request ${url.pathname}`);
  });
  const handle = loader.beginHistorySlotReceipt('pf-goat', {
    operation: 'observe', reference: f.reference, expected,
  });
  const result = await handle.completion;
  assert.equal(result.state, 'unavailable');
  assert.equal(result.reason, 'schema-invalid');
  assert.equal(result.view, null);
  assert.equal(result.verifiedDeclaration.declarationSha256, receiptHash(declaration));
  assert.deepEqual(result.verifiedFile, { path: expected.path, sha256: receiptHash(invalid) });
  assert.equal(loader.isCurrentHistoryReceipt(handle, result), true);
});

// Listener delivery is synchronous: retry must invalidate an already-terminal failure
// before the old completion microtask can admit it, without changing that old receipt.
test('P12 receipts: reentrant retry fences the previous terminal failure', async (t) => {
  const f = receiptFixture();
  let calls = 0;
  let retry;
  const loader = await freshReceiptLoader(t, async (url) => {
    if (url.pathname.endsWith('/assets/runtime-resources.json')) {
      if (++calls === 1) throw new Error('synthetic failure');
      return receiptResponse(f.declaration);
    }
    if (url.pathname.endsWith('/goat_errata.json')) return receiptResponse(f.goatBytes);
    throw new Error(`unexpected request ${url.pathname}`);
  });
  const unsubscribe = loader.onHistoryChange((event) => {
    if (event.id === 'pf-goat' && event.state === 'unavailable' && !retry) {
      retry = receiptStart(loader, 'pf-goat', f, 'retry');
    }
  });
  t.after(unsubscribe);
  const old = receiptStart(loader, 'pf-goat', f);
  const failure = await old.completion;
  assert.equal(failure.state, 'unavailable');
  assert.ok(retry);
  assert.equal(loader.isCurrentHistoryReceipt(old, failure), false);
  const ready = await retry.completion;
  assert.equal(ready.state, 'ready');
  assert.equal(loader.isCurrentHistoryReceipt(retry, ready), true);
  assert.equal(calls, 2);
});

// A stuck request in one slot is independent of the other; superseding it resolves the
// old attempt with its own superseded receipt without waiting for its old transport.
test('P12 receipts: independent slots and superseded pending attempt', async (t) => {
  const f = receiptFixture();
  const firstDeclaration = receiptDeferred();
  let declarationCalls = 0;
  const loader = await freshReceiptLoader(t, async (url) => {
    if (url.pathname.endsWith('/assets/runtime-resources.json')) {
      if (++declarationCalls === 1) return firstDeclaration.promise;
      return receiptResponse(f.declaration);
    }
    if (url.pathname.endsWith('/goat_errata.json')) return receiptResponse(f.goatBytes);
    if (url.pathname.endsWith('/edison_errata.json')) return receiptResponse(f.edisonBytes);
    throw new Error(`unexpected request ${url.pathname}`);
  });
  const oldEdison = receiptStart(loader, 'pf-edison', f);
  const goat = receiptStart(loader, 'pf-goat', f);
  const goatReady = await goat.completion;
  assert.equal(goatReady.state, 'ready');
  const newEdison = receiptStart(loader, 'pf-edison', f, 'retry');
  const superseded = await oldEdison.completion;
  assert.equal(superseded.state, 'superseded');
  assert.equal(superseded.verifiedDeclaration, null);
  assert.equal(loader.isCurrentHistoryReceipt(oldEdison, superseded), false);
  const edisonReady = await newEdison.completion;
  assert.equal(edisonReady.state, 'ready');
  assert.equal(loader.isCurrentHistoryReceipt(newEdison, edisonReady), true);
  assert.equal(loader.isCurrentHistoryReceipt(goat, goatReady), true);
  firstDeclaration.resolve(receiptResponse(f.declaration));
});

// Cross-module witness: real receipt-aware production book + real tagged production
// loader, with only the host adapter, C02-shaped reference and transport synthetic.
// The fixture is not evidence of an authenticated P11/P13 reference or live source.
test('P12 receipt seam: pending precedes dispatch and matching production receipt commits once', async (t) => {
  const f = receiptFixture();
  const declarationGate = receiptDeferred();
  const fileGate = receiptDeferred();
  const requests = [];
  const loader = await freshReceiptLoader(t, async (url) => {
    requests.push(url.pathname);
    if (url.pathname.endsWith('/assets/runtime-resources.json')) return declarationGate.promise;
    if (url.pathname.endsWith('/goat_errata.json')) return fileGate.promise;
    throw new Error(`unexpected request ${url.pathname}`);
  });
  const { createHistoryBook } = await import('../../js/history_controls.js');
  const expected = Object.freeze({ datasetId: 'pf-goat', ...f.goat });
  let active = false;
  let handle = null;
  let actualReceipt = null;
  const brokerCalls = [];
  const observerEvents = [];
  const observerErrors = [];
  let book;
  const broker = Object.freeze({
    reference: f.reference,
    expected(id) { return id === expected.datasetId ? expected : null; },
    request(pin, { retry }) {
      brokerCalls.push({ pin, retry });
      handle = loader.beginHistorySlotReceipt(pin.datasetId, {
        operation: retry ? 'retry' : 'observe', reference: f.reference, expected: pin,
      });
      handle.completion.then((receipt) => { actualReceipt = receipt; });
      return handle;
    },
    isCurrent: loader.isCurrentHistoryReceipt,
  });
  book = createHistoryBook({
    selectHistory: loader.selectHistory,
    receiptBroker: broker,
    isActive: () => active,
    onChange(revision, status) { observerEvents.push({ revision, pending: book.pending, status }); },
    onObserverError(error) { observerErrors.push(error); },
  });
  const current = { locale: 'en', status: 'ok', desc: 'CURRENT', pendDesc: '' };
  book.restore({ globalMode: 'goat', byEdit: [{
    editGroupId: 'G', choice: null, requestedLocale: 'en', current,
    history: null, reason: 'data-unavailable', manual: {},
    literal: { base: { name: 'Synthetic', typeLine: 'Monster' }, manual: {} },
  }] }, new Map([['G', { origin: 'catalog', canonicalId: SANGAN }]]), 'en');
  const oldSnapshot = book.capture();
  const oldRow = oldSnapshot.rows.get('G');
  const oldRevision = book.revision;
  const oldEpoch = book.sourceEpoch;
  assert.equal(oldRow.history, null);
  assert.equal(oldRow.reason, 'data-unavailable');
  assert.equal(brokerCalls.length, 0);
  assert.equal(requests.length, 0);
  active = true;
  assert.equal(book.retryDataset('pf-goat'), true);
  assert.equal(book.pending, true, 'pending is registered synchronously');
  assert.equal(book.capture(), null, 'capture refuses while this intent is pending');
  assert.equal(book.rowOf('G'), oldRow, 'the previously committed source stays visible');
  assert.equal(book.revision, oldRevision);
  assert.ok(book.sourceEpoch > oldEpoch);
  assert.equal(brokerCalls.length, 0, 'the physical attempt has not dispatched yet');
  assert.equal(requests.length, 0);
  assert.deepEqual(observerEvents.map(({ revision, pending }) => ({ revision, pending })), [
    { revision: oldRevision, pending: true },
  ]);

  // Bound event-loop turns are an ordering guard, not an elapsed-time sleep. If a
  // transition never arrives, fail this witness rather than leave an unresolved wait.
  async function until(predicate, description) {
    for (let n = 0; n < 1000 && !predicate(); n++) await new Promise((resolveTurn) => setImmediate(resolveTurn));
    assert.ok(predicate(), description);
  }
  await until(() => requests.length === 1, 'declaration request dispatched');
  assert.equal(brokerCalls.length, 1);
  assert.equal(brokerCalls[0].pin, expected);
  assert.equal(brokerCalls[0].retry, true);
  assert.equal(handle.datasetId, 'pf-goat');
  assert.equal(handle.kind, 'start');
  assert.equal(handle.reference, f.reference);
  assert.deepEqual(handle.expected, expected);
  assert.equal(book.pending, true);
  declarationGate.resolve(receiptResponse(f.declaration));
  await until(() => requests.length === 2, 'file request dispatched after declaration verification');
  assert.ok(requests[0].endsWith('/assets/runtime-resources.json'));
  assert.ok(requests[1].endsWith('/goat_errata.json'));
  assert.equal(book.pending, true);
  assert.equal(book.capture(), null);
  assert.equal(book.rowOf('G'), oldRow);
  fileGate.resolve(receiptResponse(f.goatBytes));
  await until(() => !book.pending, 'matching tagged receipt committed');

  assert.ok(actualReceipt, 'the genuine loader completion was observed');
  assert.equal(actualReceipt.state, 'ready');
  assert.equal(actualReceipt.datasetId, handle.datasetId);
  assert.equal(actualReceipt.attemptGeneration, handle.attemptGeneration);
  assert.equal(actualReceipt.reference, f.reference);
  assert.equal(actualReceipt.referenceDescriptor, handle.referenceDescriptor);
  assert.deepEqual(actualReceipt.expected, expected);
  assert.deepEqual(actualReceipt.verifiedDeclaration, {
    datasetId: 'pf-goat', version: f.goat.version, path: f.goat.path,
    declaredFileSha256: receiptHash(f.goatBytes), declarationSha256: receiptHash(f.declaration),
  });
  assert.deepEqual(actualReceipt.verifiedFile, { path: f.goat.path, sha256: receiptHash(f.goatBytes) });
  assert.equal(loader.isCurrentHistoryReceipt(handle, actualReceipt), true);
  const snapshot = book.capture();
  assert.equal(snapshot.revision, oldRevision + 1);
  assert.equal(book.revision, oldRevision + 1);
  assert.equal(snapshot.globalMode, 'goat');
  assert.equal(snapshot.locale, 'en');
  const newRow = snapshot.rows.get('G');
  assert.deepEqual(newRow.history, {
    source: 'goat-tcg', locale: 'en', desc: 'T', pendDesc: '', evidenceId: 'receipt-test',
    datasetId: 'pf-goat', version: f.goat.version,
  });
  assert.equal(newRow.reason, 'ocg-unavailable');
  assert.deepEqual(newRow.current, current);
  assert.deepEqual(newRow.manual, {});
  assert.deepEqual(newRow.literal.base, { name: 'Synthetic', typeLine: 'Monster' });
  assert.equal(oldSnapshot.rows.get('G'), oldRow);
  assert.equal(oldRow.history, null);
  assert.equal(oldRow.reason, 'data-unavailable');
  assert.equal(observerEvents.filter((event) => event.revision === oldRevision + 1).length, 1);
  assert.equal(observerEvents.at(-1).pending, false);
  assert.deepEqual(observerErrors, []);
  assert.equal(requests.length, 2);
});
