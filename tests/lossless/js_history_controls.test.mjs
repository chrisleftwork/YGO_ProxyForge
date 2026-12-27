// P12 History controls with synthetic receipts, reference data and declaration pins.
import test from 'node:test';
import assert from 'node:assert/strict';

import { createHistoryBook } from '../../js/history_controls.js';
import { effectiveText, selectHistory } from '../../js/errata.js';

const ID = '26202165';
const PIN = Object.freeze({
  datasetId: 'pf-edison', version: 'fixture-v1', path: 'packs/edison.json',
  sha256: 'a'.repeat(64), declarationSha256: 'b'.repeat(64),
});
const REF = Object.freeze({ descriptor: Object.freeze({
  contract: 'fixture-c02', version: 1, datasetId: 'fixture-reference',
  datasetVersion: 'fixture-ref-v1', asOf: 'fixture-date', sha256: 'c'.repeat(64),
}) });
const CURRENT = Object.freeze({ locale: 'en', status: 'ok', desc: 'CURRENT', pendDesc: '' });
const LOCAL = Object.freeze({ locale: null, status: 'local', desc: 'LOCAL', pendDesc: '' });
const LITERAL = Object.freeze({ name: 'Synthetic', typeLine: 'Monster' });
const historyRow = Object.freeze({
  source: 'edison', locale: 'en', desc: 'HISTORY', pendDesc: '',
  evidenceId: 'fixture-history', datasetId: 'pf-edison', version: 'fixture-v1',
});

const view = Object.freeze({
  datasetId: PIN.datasetId, version: PIN.version, sha256: PIN.sha256,
  find(id, source, locale) {
    return id === ID && source === 'edison' && locale === 'en' ? historyRow : null;
  },
  hasOtherLocale(id, sources) {
    return id === ID && sources.includes('edison');
  },
});

function makeBroker({ reference = REF, expected = PIN } = {}) {
  const calls = [];
  const latest = new Map();
  const broker = {
    reference,
    expected(datasetId) {
      return reference && expected?.datasetId === datasetId ? expected : null;
    },
    request(expectedPin, { retry }) {
      const datasetId = expectedPin.datasetId;
      const attemptGeneration = (latest.get(datasetId) ?? 0) + 1;
      latest.set(datasetId, attemptGeneration);
      let resolve;
      const completion = new Promise((r) => { resolve = r; });
      const handle = Object.freeze({
        kind: 'start', datasetId, attemptGeneration, expected: expectedPin,
        reference, referenceDescriptor: reference.descriptor, completion,
      });
      const call = { handle, retry, resolve, receipt: null };
      calls.push(call);
      return handle;
    },
    isCurrent(handle, receipt) {
      const call = calls.find((x) => x.handle === handle);
      return Boolean(call && call.receipt === receipt &&
        latest.get(handle.datasetId) === handle.attemptGeneration);
    },
    settle(call, receipt) {
      call.receipt = receipt;
      call.resolve(receipt);
    },
  };
  return { broker, calls };
}

function readyReceipt(call, changes = {}) {
  const { handle } = call;
  return Object.freeze({
    datasetId: PIN.datasetId, attemptGeneration: handle.attemptGeneration, state: 'ready',
    view, reason: null, detail: null, reference: handle.reference,
    referenceDescriptor: handle.referenceDescriptor, expected: handle.expected,
    verifiedDeclaration: Object.freeze({ datasetId: PIN.datasetId, version: PIN.version,
      path: PIN.path, declaredFileSha256: PIN.sha256, declarationSha256: PIN.declarationSha256 }),
    verifiedFile: Object.freeze({ path: PIN.path, sha256: PIN.sha256 }),
    ...changes,
  });
}

function unavailableReceipt(call, changes = {}) {
  const { handle } = call;
  return Object.freeze({
    datasetId: PIN.datasetId, attemptGeneration: handle.attemptGeneration,
    state: 'unavailable', view: null, reason: 'data-unavailable', detail: 'fixture failure',
    reference: handle.reference, referenceDescriptor: handle.referenceDescriptor,
    expected: handle.expected, verifiedDeclaration: null, verifiedFile: null,
    ...changes,
  });
}

function makeBook({ broker, active = () => true, onChange = () => {} }) {
  const book = createHistoryBook({
    selectHistory,
    receiptBroker: broker,
    isActive: active,
    onChange,
    onObserverError(error) { throw error; },
  });
  book.configure({ mode: 'edison', language: 'en' });
  return book;
}

function addCatalog(book, id = 'G', choice = null) {
  book.addGroup(id, { origin: 'catalog', canonicalId: ID, current: CURRENT, choice, literalBase: LITERAL });
}

async function drainMicrotasks() {
  // Deterministic Promise progression only; no sleep or timer.
  for (let i = 0; i < 8; i++) await Promise.resolve();
}

function unavailableLocalRecord() {
  return {
    editGroupId: 'LOCAL', choice: null, requestedLocale: 'en', current: LOCAL,
    history: null, reason: 'not-applicable', manual: {},
  };
}

test('P12: receipt-aware null-reference owner restores checked local data and refuses a later history request', async () => {
  let active = false;
  const { broker, calls } = makeBroker({ reference: null, expected: null });
  const book = makeBook({ broker, active: () => active });
  book.restore({ globalMode: 'edison', byEdit: [unavailableLocalRecord()] },
    new Map([['LOCAL', { origin: 'custom', canonicalId: null }]]), 'en');

  const detached = book.capture();
  assert.equal(detached.revision, 1);
  assert.equal(book.sourceEpoch, 1);
  assert.deepEqual(detached.rows.get('LOCAL').current, LOCAL);
  assert.equal(detached.rows.get('LOCAL').history, null);
  assert.equal(detached.rows.get('LOCAL').reason, 'not-applicable');
  assert.equal(calls.length, 0, 'checked detached restore does not request a pack');

  active = true;
  addCatalog(book, 'C');
  assert.equal(book.pending, true);
  assert.equal(book.capture(), null);
  await drainMicrotasks();
  assert.equal(calls.length, 0, 'null verified reference and absent expected pin refuse before dispatch');
  assert.equal(book.pending, false);
  assert.equal(book.rowOf('C').history, null);
  assert.equal(book.rowOf('C').reason, 'data-unavailable');
  assert.equal(book.rowOf('LOCAL').reason, 'not-applicable');
});

test('P12: pending is visible before dispatch and a matching current production-selected receipt commits once', async () => {
  const { broker, calls } = makeBroker();
  const revisions = [];
  const book = makeBook({ broker, onChange(revision) { revisions.push(revision); } });
  addCatalog(book);

  assert.equal(book.pending, true);
  assert.equal(book.capture(), null);
  assert.equal(calls.length, 0, 'dispatch is deferred until after pending notification');
  await drainMicrotasks();
  assert.equal(calls.length, 1);
  broker.settle(calls[0], readyReceipt(calls[0]));
  await drainMicrotasks();

  assert.equal(book.pending, false);
  assert.equal(book.revision, 1, 'one coherent publication follows the initial pending state');
  assert.equal(book.rowOf('G').history.evidenceId, 'fixture-history');
  assert.equal(book.rowOf('G').reason, null);
  assert.deepEqual(effectiveText(book.rowOf('G')),
    { desc: 'HISTORY', pendDesc: '', from: { desc: 'history', pendDesc: 'history' } });
  assert.deepEqual(revisions.filter((x) => x > 0), [1]);
  assert.equal(book.capture().rows.get('G').history.version, 'fixture-v1');
});

test('P12: correlated unavailable is distinct from explicit Retry and its fresh ready settlement', async () => {
  const { broker, calls } = makeBroker();
  const book = makeBook({ broker });
  addCatalog(book);
  await drainMicrotasks();
  assert.equal(calls.length, 1);
  broker.settle(calls[0], unavailableReceipt(calls[0]));
  await drainMicrotasks();
  assert.equal(book.pending, false);
  assert.equal(book.rowOf('G').history, null);
  assert.equal(book.rowOf('G').reason, 'data-unavailable');

  assert.equal(book.retryDataset('pf-edison'), true);
  assert.equal(book.pending, true);
  await drainMicrotasks();
  assert.equal(calls.length, 2);
  assert.equal(calls[1].retry, true);
  assert.ok(calls[1].handle.attemptGeneration > calls[0].handle.attemptGeneration);
  broker.settle(calls[1], readyReceipt(calls[1]));
  await drainMicrotasks();
  assert.equal(book.pending, false);
  assert.equal(book.rowOf('G').history.evidenceId, 'fixture-history');
});

test('P12: expected pin is not observed proof; wrong verified bytes and lookalike reference are refused', async () => {
  const { broker, calls } = makeBroker();
  const book = makeBook({ broker });
  addCatalog(book);
  await drainMicrotasks();
  const wrongDigest = readyReceipt(calls[0], {
    verifiedDeclaration: Object.freeze({ datasetId: PIN.datasetId, version: PIN.version,
      path: PIN.path, declaredFileSha256: 'd'.repeat(64), declarationSha256: PIN.declarationSha256 }),
    verifiedFile: Object.freeze({ path: PIN.path, sha256: 'd'.repeat(64) }),
  });
  broker.settle(calls[0], wrongDigest);
  await drainMicrotasks();
  assert.equal(book.rowOf('G').history, null);
  assert.equal(book.rowOf('G').reason, 'data-unavailable');
  assert.notEqual(wrongDigest.verifiedFile.sha256, PIN.sha256,
    'fixture keeps observed bytes distinct from the expected pin');

  const second = makeBroker();
  const secondBook = makeBook({ broker: second.broker });
  addCatalog(secondBook, 'R');
  await drainMicrotasks();
  const lookalike = Object.freeze({ descriptor: Object.freeze({ ...REF.descriptor }) });
  second.broker.settle(second.calls[0], readyReceipt(second.calls[0], { reference: lookalike }));
  await drainMicrotasks();
  assert.equal(secondBook.rowOf('R').history, null,
    'equal descriptor fields on a different reference object do not establish binding');
});

test('P12: stale A→none→A settlement cannot publish or clear the replacement intent', async () => {
  const { broker, calls } = makeBroker();
  const book = makeBook({ broker });
  addCatalog(book, 'G', 'edison');
  await drainMicrotasks();
  const first = calls[0];

  book.setChoice('G', 'none');
  const stableRevision = book.revision;
  assert.equal(book.pending, false);
  assert.equal(book.rowOf('G').choice, 'none');
  book.setChoice('G', 'edison');
  assert.equal(book.pending, true);
  await drainMicrotasks();
  assert.equal(calls.length, 2);

  broker.settle(first, readyReceipt(first));
  await drainMicrotasks();
  assert.equal(book.pending, true, 'stale completion cannot clear newer pending state');
  assert.equal(book.revision, stableRevision, 'stale completion cannot publish a revision');
  assert.equal(book.rowOf('G').choice, 'none');

  broker.settle(calls[1], readyReceipt(calls[1]));
  await drainMicrotasks();
  assert.equal(book.pending, false);
  assert.equal(book.rowOf('G').choice, 'edison');
  assert.equal(book.rowOf('G').history.evidenceId, 'fixture-history');
});

async function splitCancellationCase(initialReceipt, newestEReceipt, expectedE) {
  const { broker, calls } = makeBroker();
  const book = makeBook({ broker });
  addCatalog(book, 'G');
  await drainMicrotasks();
  broker.settle(calls[0], initialReceipt(calls[0]));
  await drainMicrotasks();
  const copied = book.rowOf('G');

  // E has an independent outstanding choice action. This makes a fresh E selection after
  // locale cancel legitimate; it must not force G2's compatible split rollback to reselect.
  book.addGroup('E', { origin: 'catalog', canonicalId: ID, current: CURRENT,
    choice: 'none', literalBase: LITERAL });
  book.setChoice('E', 'edison');
  await drainMicrotasks();
  const oldE = calls.at(-1);
  book.splitGroup('G', 'G2');
  const callsBeforeLocale = calls.length;
  const ticket = book.beginLocale('fr');
  await drainMicrotasks();
  const callsBeforeCancel = calls.length;
  assert.ok(callsBeforeCancel >= callsBeforeLocale);

  assert.equal(book.cancelLocale(ticket), true);
  assert.equal(book.pending, true, 'independent E choice remains an owned new operation');
  await drainMicrotasks();
  const newestE = calls.at(-1);
  assert.ok(newestE.handle.attemptGeneration > oldE.handle.attemptGeneration);
  const countAfterCancel = calls.length;

  broker.settle(oldE, readyReceipt(oldE));
  await drainMicrotasks();
  assert.equal(book.pending, true, 'late old E receipt cannot clear the newest E intent');
  assert.equal(calls.length, countAfterCancel, 'rollback of G2 did not issue a copied-source request');

  broker.settle(newestE, newestEReceipt(newestE));
  await drainMicrotasks();
  assert.equal(book.pending, false);
  const split = book.rowOf('G2');
  assert.deepEqual(split.history, copied.history, 'split rollback preserves positive history or recorded null');
  assert.equal(split.reason, copied.reason);
  assert.equal(split.current.desc, copied.current.desc);
  assert.equal(book.rowOf('E').history?.evidenceId ?? null, expectedE.historyId);
  assert.equal(book.rowOf('E').reason, expectedE.reason);
  assert.equal(calls.length, countAfterCancel, 'no extra G2 selection was started during rollback');
}

test('P12 PI-1: split copy preserves a positive source while independent choice cancellation reselects only its owner', async () => {
  await splitCancellationCase(
    (call) => readyReceipt(call),
    (call) => unavailableReceipt(call),
    { historyId: null, reason: 'data-unavailable' },
  );
});

test('P12 PI-1: split copy preserves recorded absence while independent choice cancellation remains current', async () => {
  await splitCancellationCase(
    (call) => unavailableReceipt(call),
    (call) => readyReceipt(call),
    { historyId: 'fixture-history', reason: null },
  );
});

test('P12 PI-1: compatible Retry-only locale cancellation restores source without a fresh selection', async () => {
  const { broker, calls } = makeBroker();
  const book = makeBook({ broker });
  addCatalog(book);
  await drainMicrotasks();
  broker.settle(calls[0], readyReceipt(calls[0]));
  await drainMicrotasks();
  const committed = book.rowOf('G');

  assert.equal(book.retryDataset('pf-edison'), true);
  await drainMicrotasks();
  const retry = calls.at(-1);
  const ticket = book.beginLocale('fr');
  await drainMicrotasks();
  const countBeforeCancel = calls.length;
  assert.equal(book.cancelLocale(ticket), true);
  await drainMicrotasks();
  assert.equal(calls.length, countBeforeCancel, 'compatible Retry-only intent can roll back without reselecting');
  assert.equal(book.pending, false);
  assert.deepEqual(book.rowOf('G').history, committed.history);

  broker.settle(retry, readyReceipt(retry));
  await drainMicrotasks();
  assert.equal(book.pending, false);
  assert.deepEqual(book.rowOf('G').history, committed.history,
    'late canceled Retry result cannot revive the retired intent');
});
