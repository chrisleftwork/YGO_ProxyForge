// P03-1 · format and banlist marker table (TEST-PLAN r1, approved row). One node:test table against the production
// markerOf. Pool and restriction results are inline, shaped like the C02 results they stand for. Values come from the
// C02 shared checks K2, K6 and A05. Where a restriction limit is not named in those checks, it is marked synthetic.
// No second resolver, no fixture file, no DOM, no helper.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createSelection, EMPTY_SELECTION, markerOf, SelectionError, selectionData } from '../../js/selection.js';
import { bumpRevision, restoreDeck, tilesOf } from '../../js/deck_state.js';

const EDISON = 'tcg-edison';
const EDISON_LIST = 'tcg-edison:2010-03-01';
const ZOMBIE_LIST = 'tcg-zombie:2007-09-01';
const GOAT_LIST = 'tcg-goat:2005-04-01';

const inPool = { state: 'in', via: 'format', region: 'TCG', cutoff: null, releaseDate: null, reason: 'format.member', evidenceId: null };
const outPool = { state: 'out', via: 'format', region: 'TCG', cutoff: null, releaseDate: null, reason: 'format.excluded', evidenceId: null };
const unknownPool = { state: 'unknown', via: 'format', region: 'TCG', cutoff: null, releaseDate: null, reason: 'format.unreviewed', evidenceId: null };
const unchecked = { state: 'unchecked', via: 'none', region: null, cutoff: null, releaseDate: null, reason: 'unchecked', evidenceId: null };

// [name, selection, pool, restriction, expected marker, source]
const ROWS = [
  ['None/None gives no marker', { formatId: null, banlistId: null }, unchecked,
    { state: 'unchecked', limit: null, reason: 'unchecked', evidenceId: null }, null, 'K2 / A01 both clear'],
  ['format only, confirmed in gives no marker', { formatId: EDISON, banlistId: null }, inPool,
    { state: 'unchecked', limit: null, reason: 'unchecked', evidenceId: null }, null, 'K2 / A01 Change of Heart, format alone'],
  ['format and list, Change of Heart in Edison shows verified 0', { formatId: EDISON, banlistId: EDISON_LIST }, inPool,
    { state: 'limited', limit: 0, reason: 'list.row', evidenceId: null }, 0, 'K2 4031928 → 0'],
  ['K6: Marshmallon in Edison with the Zombie list shows 1', { formatId: EDISON, banlistId: ZOMBIE_LIST }, inPool,
    { state: 'limited', limit: 1, reason: 'list.row', evidenceId: null }, 1, 'K6 31305911 → 1 (limit 1 named by the K6 check)'],
  ['K6: clear format, out by list clock gives hand and keeps limit 1', { formatId: null, banlistId: ZOMBIE_LIST },
    { state: 'out', via: 'linked', region: 'TCG', cutoff: '2007-10-13', releaseDate: '2007-10-24', reason: 'release.after-cutoff', evidenceId: null },
    { state: 'limited', limit: 1, reason: 'list.row', evidenceId: null }, 'hand', 'K6 TCG 2007-10-24 after 2007-10-13, then hand'],
  ['A05: list alone, missing release shows verified 0', { formatId: null, banlistId: GOAT_LIST },
    { state: 'unknown', via: 'linked', region: 'TCG', cutoff: '2005-08-20', releaseDate: null, reason: 'release.missing', evidenceId: null },
    { state: 'limited', limit: 0, reason: 'list.row', evidenceId: null }, 0, 'A05 missing release, limit 0 fixed (synthetic)'],
  ['A05: explicit format with unknown pool hides the limit', { formatId: EDISON, banlistId: GOAT_LIST }, unknownPool,
    { state: 'limited', limit: 0, reason: 'list.row', evidenceId: null }, null, 'A05 explicit format + pool unknown'],
  ['A05: confirmed out gives hand even with a verified limit', { formatId: EDISON, banlistId: GOAT_LIST }, outPool,
    { state: 'limited', limit: 0, reason: 'list.row', evidenceId: null }, 'hand', 'A05 confirmed out → hand alone (limit 0 synthetic)'],
];

for (const [name, selection, pool, restriction, expected, source] of ROWS) {
  test(`P03-1 ${name} [${source}]`, () => {
    const before = JSON.stringify([selection, pool, restriction]);
    assert.equal(markerOf(selection, pool, restriction), expected);
    assert.equal(JSON.stringify([selection, pool, restriction]), before, 'markerOf must not change its inputs');
  });
}

// P03 prepared-binding cases.
const P03_OLD_PAIR = Object.freeze({ formatId: 'tcg-p03-format-one', banlistId: 'tcg-p03:2007-09-01' });
const P03_PAIR = Object.freeze({ formatId: null, banlistId: 'tcg-p03:2007-10-01' });
const P03_DESCRIPTOR = Object.freeze({ contract: 'C02', version: 1, datasetId: 'pf-reference', datasetVersion: 'p03-synthetic-r2', asOf: '2026-12-20', sha256: 'a'.repeat(64) /* synthetic fixture digest */ });
const P03_POOL_UNKNOWN = Object.freeze({ state: 'unknown', via: 'format', region: 'TCG', cutoff: null, releaseDate: null, reason: 'format.unreviewed', evidenceId: 'e-p03-format' });
const P03_POOL_NONE = Object.freeze({ state: 'unchecked', via: 'none', region: null, cutoff: null, releaseDate: null, reason: 'unchecked', evidenceId: null });
const P03_UNCHECKED = Object.freeze({ state: 'unchecked', limit: null, reason: 'unchecked', evidenceId: null });
const p03DeepFreeze = (value) => {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    for (const child of Object.values(value)) p03DeepFreeze(child);
    Object.freeze(value);
  }
  return value;
};

function p03Reference(descriptor = P03_DESCRIPTOR) {
  const calls = { load: 0, retry: 0, subscriptions: 0, deliveries: 0, resolve: [], pool: [], restriction: [], format: [], list: [], formats: 0, lists: 0 };
  const format = Object.freeze({ id: 'tcg-p03-format-one', name: 'Format One', region: 'TCG', current: true,
    poolCutoff: null, banlistId: 'tcg-p03:2007-09-01', status: 'supported', evidenceId: 'e-p03-format' });
  const list = Object.freeze({ id: 'tcg-p03:2007-09-01', name: 'P03 List One', region: 'TCG',
    effectiveDate: '2007-09-01', linkedFormatId: 'tcg-p03-format-one', status: 'supported', coverage: 'complete', evidenceId: 'e-p03-list-one' });
  const secondList = Object.freeze({ id: 'tcg-p03:2007-10-01', name: 'P03 List Two', region: 'TCG',
    effectiveDate: '2007-10-01', linkedFormatId: null, status: 'supported', coverage: 'partial', evidenceId: 'e-p03-list' });
  const view = {
    descriptor,
    resolve(id) {
      calls.resolve.push(id);
      return id === '31305911' ? { canonicalId: id, match: 'primary' } : { canonicalId: null, match: 'unknown' };
    },
    pool(id, formatId, banlistId) {
      calls.pool.push([id, formatId, banlistId]);
      if (formatId !== null) return id === null
        ? { state: 'unknown', via: 'format', region: 'TCG', cutoff: null, releaseDate: null, reason: 'identity.unknown', evidenceId: null }
        : P03_POOL_UNKNOWN;
      if (banlistId !== null) return id === null
        ? { state: 'unknown', via: 'unlinked', region: 'TCG', cutoff: '2007-10-01', releaseDate: null, reason: 'identity.unknown', evidenceId: null }
        : { state: 'unknown', via: 'unlinked', region: 'TCG', cutoff: '2007-10-01', releaseDate: null, reason: 'release.missing', evidenceId: 'e-p03-list' };
      return P03_POOL_NONE;
    },
    restriction(id, banlistId) {
      calls.restriction.push([id, banlistId]);
      if (banlistId === null) return P03_UNCHECKED;
      return id === null
        ? { state: 'unknown', limit: null, reason: 'identity.unknown', evidenceId: null }
        : { state: 'limited', limit: 1, reason: 'list.row', evidenceId: 'e-p03-list#7' };
    },
    format(id) { calls.format.push(id); return id === format.id ? format : null; },
    list(id) { calls.list.push(id); return id === list.id ? list : id === secondList.id ? secondList : null; },
    formats() { calls.formats++; return [format]; },
    lists() { calls.lists++; return [list, secondList]; },
  };
  let current = Object.freeze({ state: 'ready', view });
  const listeners = new Set();
  const reference = {
    state: () => current,
    load: () => { calls.load++; return Promise.resolve(); },
    retry: () => { calls.retry++; return Promise.resolve(); },
    onChange(fn) { calls.subscriptions++; listeners.add(fn); return () => listeners.delete(fn); },
    stage(next) { current = Object.freeze(next); return current; },
    deliver() { calls.deliveries++; for (const fn of [...listeners]) fn(); },
    publish(next) { current = Object.freeze(next); calls.deliveries++; for (const fn of [...listeners]) fn(); },
  };
  return { reference, view, calls, publish: reference.publish, stage: reference.stage, deliver: reference.deliver };
}

function p03Project(instance) {
  const deckRecord = p03DeepFreeze({ version: 1, copies: [
    { copyId: 'copy-a', section: 'main', tileId: 'tile-a', editGroupId: 'group-card', artLinkId: 'link-card', kind: 'catalog', rawPasscode: '31305911', canonicalId: '31305911', artworkId: '83764718', sourceId: null },
    { copyId: 'copy-b', section: 'main', tileId: 'tile-b', editGroupId: 'group-card', artLinkId: 'link-card', kind: 'catalog', rawPasscode: '101', canonicalId: '31305911', artworkId: '83764719', sourceId: null },
    { copyId: 'copy-local', section: 'main', tileId: 'tile-local', editGroupId: 'group-local', artLinkId: null, kind: 'custom', rawPasscode: null, canonicalId: null, artworkId: null, sourceId: null },
  ], editGroups: [
    { editGroupId: 'group-card', sharingKey: { canonicalId: '31305911', artworkId: '83764718' }, generator: { type: 'Effect', race: 'Warrior', typeline: null, customType: null } },
    { editGroupId: 'group-local', sharingKey: null, generator: { type: 'Effect', race: 'Warrior', typeline: null, customType: null } },
  ] });
  const nextDoc = restoreDeck({ version: 1, copies: deckRecord.copies.map(({ sourceId, ...copy }) => copy),
    editGroups: { 'group-card': { defaultKey: '31305911:83764718' }, 'group-local': { defaultKey: null } },
  }, { instance });
  const tileRows = tilesOf(nextDoc);
  const tiles = new Map();
  const groups = new Map();
  for (const tile of tileRows) {
    const copies = deckRecord.copies.filter((copy) => copy.tileId === tile.tileId);
    tiles.set(tile.tileId, { tileId: tile.tileId, section: tile.section, editGroupId: tile.editGroupId, artLinkId: tile.artLinkId,
      kind: tile.kind, canonicalId: tile.canonicalId, artworkId: tile.artworkId, sourceId: copies[0].sourceId, copies });
    let group = groups.get(tile.editGroupId);
    if (!group) { group = { editGroupId: tile.editGroupId, kind: tile.kind, canonicalId: tile.canonicalId, copies: [], tiles: [] }; groups.set(tile.editGroupId, group); }
    group.copies.push(...copies);
    group.tiles.push(tile.tileId);
  }
  return { deckRecord, nextDoc, owners: { tiles, groups, tileOrder: tileRows.map((tile) => tile.tileId), groupOrder: [...groups.keys()] } };
}
function p03CheckedProject(instance, view, pair = P03_PAIR) {
  const project = p03Project(instance);
  return { ...project, data: selectionData(view, tilesOf(project.nextDoc), pair) };
}
function p03Live(refFixture, instance = 'p03-old') {
  const calls = { pairChange: 0, notifications: 0 };
  const controller = createSelection({ reference: refFixture.reference, onPairChange: () => { calls.pairChange++; } });
  const unsubscribe = controller.subscribe(() => { calls.notifications++; });
  const oldDoc = p03Project(instance).nextDoc;
  controller.deckChanged(oldDoc);
  assert.equal(controller.setFormat(P03_OLD_PAIR.formatId), true);
  assert.equal(controller.setBanlist(P03_OLD_PAIR.banlistId), true);
  calls.pairChange = 0;
  calls.notifications = 0;
  return { controller, oldDoc, calls, unsubscribe };
}
function p03Prepare(controller, operation, project, reference) {
  return controller.prepareProjectSelection({ operation, nextDoc: project.nextDoc, deckRecord: project.deckRecord,
    owners: project.owners, data: project.data, reference });
}
function p03Effects(ref, live) { return [ref.calls.load, ref.calls.retry, ref.calls.subscriptions, live.calls.pairChange, live.calls.notifications]; }
function p03Queries(ref) {
  return JSON.stringify([ref.calls.resolve, ref.calls.pool, ref.calls.restriction, ref.calls.format, ref.calls.list, ref.calls.formats, ref.calls.lists]);
}

test('P03 valid prepared binding exposes a frozen ordered projection without publishing', () => {
  const f = p03Reference();
  const live = p03Live(f);
  const project = p03CheckedProject('p03-next', f.view);
  assert.equal(Object.isFrozen(project.deckRecord), true);
  assert.equal(Object.isFrozen(project.data), true);
  assert.strictEqual(project.owners.tiles.get('tile-a').copies[0], project.deckRecord.copies[0]);
  const operation = Object.freeze({ id: 'open-1' });
  const oldState = live.controller.getState();
  const oldPair = live.controller.pair;
  const oldTicket = live.controller.ticket();
  const oldCapture = live.controller.capture(live.oldDoc);
  const effects = p03Effects(f, live);
  const resolveAt = f.calls.resolve.length;
  const poolAt = f.calls.pool.length;
  const restrictionAt = f.calls.restriction.length;
  const token = p03Prepare(live.controller, operation, project, f.view);
  assert.deepEqual(f.calls.resolve.slice(resolveAt), ['31305911']);
  assert.deepEqual(f.calls.pool.slice(poolAt), [
    ['31305911', null, 'tcg-p03:2007-10-01'], [null, null, 'tcg-p03:2007-10-01'],
  ]);
  assert.deepEqual(f.calls.restriction.slice(restrictionAt), [
    ['31305911', 'tcg-p03:2007-10-01'], [null, 'tcg-p03:2007-10-01'],
  ]);
  const queries = p03Queries(f);
  assert.equal(live.controller.isPreparedCurrent(token, operation), true);
  const projection = live.controller.selectionPresentation(token, operation);
  assert.deepEqual(Object.keys(projection).sort(), ['instance', 'revision', 'pairGeneration', 'generation', 'pair', 'data', 'formats', 'lists', 'tiles', 'record'].sort());
  assert.deepEqual(projection.pair, P03_PAIR);
  assert.notDeepEqual(projection.pair, oldPair, 'prepared pair differs from the populated old capture pair');
  assert.deepEqual(projection.record, project.data);
  assert.notStrictEqual(projection.record, project.data);
  assert.deepEqual(projection.tiles.map(({ tileId, canonicalId, marker }) => [tileId, canonicalId, marker]), [
    ['tile-a', '31305911', 1], ['tile-b', '31305911', 1], ['tile-local', null, 'none'],
  ]);
  assert.deepEqual(projection.record.byTile.map(({ tileId, canonicalId, pool, restriction }) => [tileId, canonicalId, pool.state, restriction.state, restriction.limit]), [
    ['tile-a', '31305911', 'unknown', 'limited', 1], ['tile-b', '31305911', 'unknown', 'limited', 1], ['tile-local', null, 'unknown', 'unknown', null],
  ]);
  assert.deepEqual(projection.formats, [{ id: 'tcg-p03-format-one', name: 'Format One', region: 'TCG', current: true,
    poolCutoff: null, banlistId: 'tcg-p03:2007-09-01', status: 'supported', evidenceId: 'e-p03-format' }]);
  assert.deepEqual(projection.lists, [
    { id: 'tcg-p03:2007-09-01', name: 'P03 List One', region: 'TCG', effectiveDate: '2007-09-01',
      linkedFormatId: 'tcg-p03-format-one', status: 'supported', coverage: 'complete', evidenceId: 'e-p03-list-one' },
    { id: 'tcg-p03:2007-10-01', name: 'P03 List Two', region: 'TCG', effectiveDate: '2007-10-01',
      linkedFormatId: null, status: 'supported', coverage: 'partial', evidenceId: 'e-p03-list' },
  ]);
  assert.equal(Object.isFrozen(projection.formats), true);
  assert.equal(Object.isFrozen(projection.formats[0]), true);
  assert.equal(Object.isFrozen(projection.lists), true);
  assert.equal(Object.isFrozen(projection.lists[0]), true);
  assert.equal(Object.isFrozen(projection), true);
  assert.equal(Object.isFrozen(projection.tiles), true);
  assert.equal(Object.isFrozen(projection.tiles[0]), true);
  assert.equal(Object.isFrozen(projection.record.byTile), true);
  assert.throws(() => projection.tiles.push({ tileId: 'forged' }), TypeError);
  assert.throws(() => { projection.tiles[0].marker = 'hand'; }, TypeError);
  assert.strictEqual(live.controller.getState(), oldState);
  assert.strictEqual(live.controller.pair, oldPair);
  assert.equal(live.controller.getState().generation, oldState.generation);
  assert.equal(live.controller.ticket().generation, oldTicket.generation);
  assert.equal(live.controller.isCurrent(oldTicket), true);
  assert.deepEqual(p03Effects(f, live), effects);
  assert.equal(p03Queries(f), queries, 'projection and currentness must be C02-silent');
  assert.equal(projection.instance, project.nextDoc.instance);
  assert.equal(projection.revision, project.nextDoc.revision);
  assert.equal(projection.pairGeneration, oldTicket.generation + 1);
  assert.equal(projection.generation, oldState.generation + 1);
  const foreign = createSelection({ reference: f.reference });
  assert.throws(() => foreign.selectionPresentation(token, operation), (error) => error instanceof SelectionError && error.code === 'changed');
  assert.equal(foreign.discardProjectSelection(token, operation), false);
  foreign.dispose();
  const wrongOperation = Object.freeze({ id: 'wrong-open' });
  assert.throws(() => live.controller.selectionPresentation(token, wrongOperation), (error) => error instanceof SelectionError && error.code === 'changed');
  assert.equal(live.controller.discardProjectSelection(token, wrongOperation), false);
  assert.deepEqual(live.controller.capture(live.oldDoc), oldCapture);
  assert.equal(live.controller.discardProjectSelection(token, operation), true);
  assert.equal(live.controller.isPreparedCurrent(token, operation), false);
  assert.throws(() => live.controller.selectionPresentation(token, operation), (error) => error instanceof SelectionError && error.code === 'changed');
  assert.equal(live.controller.discardProjectSelection(token, operation), false);
  live.unsubscribe();
  live.controller.dispose();
});

test('P03 None/None projection stays tile-ordered while reference data is unavailable', () => {
  const f = p03Reference();
  const live = p03Live(f);
  f.publish({ state: 'unavailable', reason: 'offline', detail: 'local fixture' });
  live.controller.setFormat(null);
  live.controller.setBanlist(null);
  live.calls.pairChange = 0;
  live.calls.notifications = 0;
  const project = p03CheckedProject('p03-none', f.view, { formatId: null, banlistId: null });
  const operation = Object.freeze({ id: 'open-none' });
  const beforeQueries = p03Queries(f);
  const beforeEffects = p03Effects(f, live);
  const token = p03Prepare(live.controller, operation, project, null);
  const projection = live.controller.selectionPresentation(token, operation);
  assert.deepEqual(projection.record, EMPTY_SELECTION);
  assert.equal(projection.data.state, 'unavailable');
  assert.deepEqual(projection.tiles.map(({ tileId, canonicalId, check, marker, pool, restriction }) => [tileId, canonicalId, check, marker, pool, restriction]), [
    ['tile-a', null, 'none', 'none', null, null], ['tile-b', null, 'none', 'none', null, null], ['tile-local', null, 'none', 'none', null, null],
  ]);
  assert.equal(Object.isFrozen(projection.tiles), true);
  assert.equal(p03Queries(f), beforeQueries);
  assert.deepEqual(p03Effects(f, live), beforeEffects);
  assert.equal(live.controller.isPreparedCurrent(token, operation), true);
  f.publish({ state: 'ready', view: f.view });
  const afterReferenceQueries = p03Queries(f);
  assert.equal(live.controller.isPreparedCurrent(token, operation), false);
  assert.equal(live.calls.notifications, 1, 'only the ordinary reference subscription published');
  assert.equal(live.controller.discardProjectSelection(token, operation), true);
  assert.equal(p03Queries(f), afterReferenceQueries, 'stale inspection/discard has no C02 effects');
  live.unsubscribe();
  live.controller.dispose();
});

test('P03 malformed checked selection or owner graph refuses without live mutation', () => {
  const f = p03Reference();
  const good = p03CheckedProject('p03-bad-next', f.view);
  const malformed = [
    ['unknown key', { ...good.data, banlistId: 'missing-list' }, good.owners, 'selection-key', 'data.banlistId'],
    ['descriptor', { ...good.data, snapshot: { ...good.data.snapshot, sha256: 'b'.repeat(64) /* synthetic fixture digest */ } }, good.owners, 'snapshot', 'data.snapshot.sha256'],
    ['row order', { ...good.data, byTile: [good.data.byTile[1], good.data.byTile[0], good.data.byTile[2]] }, good.owners, 'tiles', 'data.byTile[0].tileId'],
    ['identity', { ...good.data, byTile: good.data.byTile.map((row, i) => i === 0 ? { ...row, canonicalId: 'other-card' } : row) }, good.owners, 'identity', 'data.byTile[0].canonicalId'],
    ['recompute', { ...good.data, byTile: good.data.byTile.map((row, i) => i === 0 ? { ...row, restriction: { ...row.restriction, limit: 2 } } : row) }, good.owners, 'recompute', 'data.byTile[0].restriction.limit'],
    ['owner graph', good.data, { ...good.owners, tileOrder: [...good.owners.tileOrder].reverse() }, 'owners', 'data.byTile'],
    ['live Map key/row mismatch', good.data, good.owners, 'changed', 'data'],
  ];
  for (const [name, candidate, owners, reason, path] of malformed) {
    const ref = p03Reference();
    const live = p03Live(ref);
    const operation = Object.freeze({ id: `bad-${name}` });
    const state = live.controller.getState();
    const pair = live.controller.pair;
    const ticket = live.controller.ticket();
    const capture = live.controller.capture(live.oldDoc);
    const effects = p03Effects(ref, live);
    const queries = p03Queries(ref);
    if (name === 'live Map key/row mismatch') {
      const tiles = live.controller.getState().tiles;
      const originalRows = [...tiles.values()];
      const entries = [...tiles.entries()];
      const [tileId, row] = entries[entries.length - 1];
      tiles.delete(tileId);
      tiles.set(`wrong-${tileId}`, row);
      assert.deepEqual([...tiles.values()], originalRows, 'only the last key changed; row values stayed ordered');
      assert.ok([...tiles.values()].every((value, i) => value === originalRows[i]), 'same row objects retain their order');
    }
    const project = { ...good, owners, data: p03DeepFreeze(candidate) };
    assert.throws(() => p03Prepare(live.controller, operation, project, ref.view), (error) =>
      error instanceof SelectionError && error.details.reason === reason && error.details.path === path, name);
    if (name === 'live Map key/row mismatch') assert.equal(p03Queries(ref), queries, 'wrong live Map key refuses before C02 calls');
    assert.strictEqual(live.controller.getState(), state, name);
    assert.strictEqual(live.controller.pair, pair, name);
    assert.equal(live.controller.isCurrent(ticket), true, name);
    assert.deepEqual(live.controller.capture(live.oldDoc), capture, name);
    assert.deepEqual(p03Effects(ref, live), effects, name);
    live.unsubscribe();
    live.controller.dispose();
  }
});

test('P03 pair ABA and document revision changes stale a prepared binding', () => {
  for (const change of ['pair-aba', 'revision']) {
    const f = p03Reference();
    const live = p03Live(f, `p03-old-${change}`);
    const project = p03CheckedProject(`p03-next-${change}`, f.view);
    const operation = Object.freeze({ id: change });
    const token = p03Prepare(live.controller, operation, project, f.view);
    assert.equal(live.controller.isPreparedCurrent(token, operation), true);
    if (change === 'pair-aba') {
      assert.equal(live.controller.setBanlist('tcg-p03:2007-10-01'), true);
      assert.equal(live.controller.setBanlist(P03_OLD_PAIR.banlistId), true);
    } else {
      live.controller.deckChanged(bumpRevision(live.oldDoc));
    }
    if (change === 'pair-aba') assert.deepEqual(live.controller.pair, P03_OLD_PAIR);
    const queryBaseline = p03Queries(f);
    const ticket = live.controller.ticket();
    assert.equal(live.controller.isPreparedCurrent(token, operation), false);
    assert.throws(() => live.controller.selectionPresentation(token, operation), (error) => error instanceof SelectionError && error.code === 'changed');
    assert.equal(live.controller.discardProjectSelection(token, operation), true);
    assert.equal(live.controller.isCurrent(ticket), true, 'ordinary changes remain current');
    assert.equal(p03Queries(f), queryBaseline, 'stale check and discard have no C02 effects');
    live.unsubscribe();
    live.controller.dispose();
  }
});

test('P03 changed C02 descriptor and local display identity invalidate preparation', () => {
  const f = p03Reference();
  const live = p03Live(f);
  const project = p03CheckedProject('p03-next-ref', f.view);
  const operation = Object.freeze({ id: 'ref-change' });
  const token = p03Prepare(live.controller, operation, project, f.view);
  const oldState = live.controller.getState();
  const oldGeneration = oldState.generation;
  const deliveredBefore = f.calls.deliveries;
  const nextReference = p03Reference(Object.freeze({ ...P03_DESCRIPTOR, sha256: 'c'.repeat(64) /* synthetic fixture digest */ }));
  const oldRefState = f.reference.state();
  const changedRefState = f.stage({ state: 'ready', view: nextReference.view });
  assert.notStrictEqual(changedRefState, oldRefState);
  assert.strictEqual(live.controller.getState(), oldState, 'ordinary selection state has not received the staged reference state');
  assert.equal(live.controller.getState().generation, oldGeneration);
  assert.equal(f.calls.deliveries, deliveredBefore, 'reference state change is separate from ordinary listener delivery');
  const staleQueries = JSON.stringify([p03Queries(f), p03Queries(nextReference)]);
  assert.equal(live.controller.isPreparedCurrent(token, operation), false);
  assert.throws(() => live.controller.selectionPresentation(token, operation), (error) => error instanceof SelectionError && error.code === 'changed');
  assert.equal(JSON.stringify([p03Queries(f), p03Queries(nextReference)]), staleQueries, 'old-token inspection is C02-silent before ordinary delivery');
  assert.equal(live.controller.discardProjectSelection(token, operation), true, 'stale prepared token remains safely discardable');
  assert.equal(JSON.stringify([p03Queries(f), p03Queries(nextReference)]), staleQueries, 'stale discard is C02-silent');

  // This checked project matches the new current C02 view; only the live selection's processed stamp is old.
  const nextProject = p03CheckedProject('p03-next-ref-pre-delivery', nextReference.view);
  const preDeliveryQueries = JSON.stringify([p03Queries(f), p03Queries(nextReference)]);
  assert.throws(() => p03Prepare(live.controller, operation, nextProject, nextReference.view), (error) =>
    error instanceof SelectionError && error.code === 'changed' && error.details.path === 'data' && error.details.reason === 'changed');
  assert.equal(JSON.stringify([p03Queries(f), p03Queries(nextReference)]), preDeliveryQueries, 'incoherent old base refuses before C02 recomputation');
  assert.strictEqual(live.controller.getState(), oldState);
  assert.equal(live.controller.getState().generation, oldGeneration);

  f.deliver();
  assert.equal(f.calls.deliveries, deliveredBefore + 1);
  assert.equal(live.calls.notifications, 1, 'changed display state is delivered once');
  const currentProject = p03CheckedProject('p03-next-ref-current', nextReference.view);
  const freshToken = p03Prepare(live.controller, operation, currentProject, nextReference.view);
  const freshCurrentnessQueries = JSON.stringify([p03Queries(f), p03Queries(nextReference)]);
  assert.equal(live.controller.isPreparedCurrent(freshToken, operation), true);
  assert.equal(JSON.stringify([p03Queries(f), p03Queries(nextReference)]), freshCurrentnessQueries, 'fresh currentness check is C02-silent');

  // A new reference-state object with equivalent display data is still a new processed stamp.
  const equivalentToken = p03Prepare(live.controller, operation, currentProject, nextReference.view);
  const dedupState = live.controller.getState();
  const dedupGeneration = dedupState.generation;
  const notificationsBeforeDedup = live.calls.notifications;
  const equivalentRefState = f.stage({ state: 'ready', view: nextReference.view });
  assert.notStrictEqual(equivalentRefState, changedRefState);
  assert.strictEqual(live.controller.getState(), dedupState);
  assert.equal(live.controller.isPreparedCurrent(equivalentToken, operation), false);
  assert.throws(() => live.controller.selectionPresentation(equivalentToken, operation), (error) => error instanceof SelectionError && error.code === 'changed');
  const equivalentProject = p03CheckedProject('p03-equivalent-pre-delivery', nextReference.view);
  const equivalentPrePrepareQueries = JSON.stringify([p03Queries(f), p03Queries(nextReference)]);
  assert.throws(() => p03Prepare(live.controller, operation, equivalentProject, nextReference.view), (error) =>
    error instanceof SelectionError && error.code === 'changed' && error.details.path === 'data' && error.details.reason === 'changed');
  assert.equal(JSON.stringify([p03Queries(f), p03Queries(nextReference)]), equivalentPrePrepareQueries, 'deduplicated state still refuses before its reference state is processed');
  assert.strictEqual(live.controller.getState(), dedupState);
  assert.equal(live.controller.getState().generation, dedupGeneration);
  f.deliver();
  assert.equal(f.calls.deliveries, deliveredBefore + 2);
  assert.strictEqual(live.controller.getState(), dedupState, 'equivalent display update is signature-deduplicated');
  assert.equal(live.controller.getState().generation, dedupGeneration);
  assert.equal(live.calls.notifications, notificationsBeforeDedup, 'deduplicated ordinary update emits no selection notification');
  assert.equal(live.controller.isPreparedCurrent(equivalentToken, operation), false, 'processed reference stamp still invalidates old token');
  assert.equal(live.controller.discardProjectSelection(equivalentToken, operation), true);
  const equivalentFresh = p03Prepare(live.controller, operation, equivalentProject, nextReference.view);
  const equivalentFreshQueries = JSON.stringify([p03Queries(f), p03Queries(nextReference)]);
  assert.equal(live.controller.isPreparedCurrent(equivalentFresh, operation), true);
  assert.equal(JSON.stringify([p03Queries(f), p03Queries(nextReference)]), equivalentFreshQueries, 'deduplicated currentness check is C02-silent');
  live.unsubscribe();
  live.controller.dispose();

  // Local None/None keeps its separate, data-independent display context.
  const none = p03Reference();
  const noneLive = p03Live(none);
  none.publish({ state: 'loading' });
  noneLive.controller.setFormat(null);
  noneLive.controller.setBanlist(null);
  const noneProject = p03CheckedProject('p03-next-local-state', none.view, { formatId: null, banlistId: null });
  const noneOperation = Object.freeze({ id: 'local-display-change' });
  const noneToken = p03Prepare(noneLive.controller, noneOperation, noneProject, null);
  none.publish({ state: 'unavailable', reason: 'offline', detail: 'local fixture' });
  const noneQueryBaseline = p03Queries(none);
  assert.equal(noneLive.controller.isPreparedCurrent(noneToken, noneOperation), false);
  assert.throws(() => noneLive.controller.selectionPresentation(noneToken, noneOperation), (error) => error instanceof SelectionError && error.code === 'changed');
  assert.equal(noneLive.controller.discardProjectSelection(noneToken, noneOperation), true);
  assert.equal(p03Queries(none), noneQueryBaseline);
  noneLive.unsubscribe();
  noneLive.controller.dispose();
});
