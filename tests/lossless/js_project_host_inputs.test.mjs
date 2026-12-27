// P02/P13 checked host inputs use production C01 validation, ZIP parsing and attachment staging.
// Producer validators, the asset plan and the image decoder are fixture doubles.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { archiveParts, openArchive } from '../../js/project/archive.js';
import { stageAttachments } from '../../js/project/attachments.js';
import {
  DEFAULT_SETTINGS, PROJECT_FORMAT, SLOTS, buildManifest, checkDocument, checkOpenDocument, deckFromRecord,
  validateManifest,
} from '../../js/project/bindings.js';
import {
  joinCheckedRows, prepareCheckedOwnerInputs, isPreparedOwnerInputBound, discardPreparedOwnerInputs,
} from '../../js/project_host_inputs.js';

// Inline only: the known 1x1 PNG already used by the P13 test, not a new fixture file or network.
const PNG = Uint8Array.from(Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADUlEQVR4nGP4z8AAAAMBAQDJ/pLvAAAAAElFTkSuQmCC',
  'base64',
));
const PNG_HEX = createHash('sha256').update(PNG).digest('hex');
const PNG_ID = `sha256:${PNG_HEX}`;
const attachment = { id: PNG_ID, mime: 'image/png', byteLength: PNG.length, widthPx: 1, heightPx: 1 };
const inherit = () => ({ choice: 'inherit', custom: '' });
const choiceRows = (editGroupId) => ({ editGroupId, setCode: inherit(), passcode: inherit(), watermarkText: inherit() });
const copy = (copyId, tileId, editGroupId, kind, sourceId) => ({
  copyId, section: 'main', tileId, editGroupId, artLinkId: null, kind,
  rawPasscode: null, canonicalId: null, artworkId: null, sourceId,
});
const generator = (editGroupId, kind) => ({ editGroupId, sharingKey: null, generator: {
  type: kind === 'custom' ? 'Effect' : 'Token', race: '', typeline: null, customType: null,
} });

// A1, C1, A2, B1 creates noncontiguous A members, two different sourced custom tiles sharing group
// '10', then the integer-like group '2': object key enumeration must not decide group order.
// `legacy` is representable only when all custom sources are null; P13 itself refuses sourced v1.
function fixtureRecords({ legacy = false, sourced = !legacy } = {}) {
  const sourceId = sourced ? 'opaque-source-P' : null;
  const settings = structuredClone(DEFAULT_SETTINGS);
  settings.lang = 'fr';
  settings.watermark = { mode: 'none', text: '', effectLogo: false };
  settings.setCode = { choice: 'custom', custom: 'dormant set' };
  settings.passcode = { choice: 'hidden', custom: 'retained raw' };
  settings.byTile = [
    { tileId: 'A', setNumber: sourced ? 17 : null, ...(legacy ? {} : { sourcePrintedOriginal: sourced ? { state: 'digits', digits: '0089631139' } : null }) },
    { tileId: 'C', setNumber: null, ...(legacy ? {} : { sourcePrintedOriginal: null }) },
    { tileId: 'B', setNumber: null, ...(legacy ? {} : { sourcePrintedOriginal: sourced ? { state: 'absent' } : null }) },
  ];
  settings.byEdit = [
    { ...choiceRows('10'), setCode: { choice: 'custom', custom: '' }, passcode: { choice: 'inherit', custom: 'dormant' } },
    { ...choiceRows('2'), watermarkText: { choice: 'hidden', custom: 'held' } },
  ];
  return {
    deck: { version: 1, copies: [
      copy('A1', 'A', '10', 'custom', sourceId),
      copy('C1', 'C', '2', 'blankMonsterToken', null),
      copy('A2', 'A', '10', 'custom', sourceId),
      copy('B1', 'B', '10', 'custom', sourceId),
    ], editGroups: [generator('10', 'custom'), generator('2', 'blankMonsterToken')] },
    selection: { formatId: null, banlistId: null, snapshot: null, byTile: [] },
    quality: { assetMode: 'standard' },
    // Producer payloads are deliberately synthetic opaque rows. P13 still checks each ordered
    // byEdit/byTile owner join and settings shape; do not represent these as validated C05/C06.
    composition: { byEdit: [
      { editGroupId: '10', base: { level: 0, flag: false }, overrides: { name: '' } },
      { editGroupId: '2', base: { level: null }, overrides: {} },
    ] },
    text: { globalMode: 'goat', byEdit: [
      { editGroupId: '10', literal: { name: '', description: 'same' }, manual: { name: '', description: 'same' } },
      { editGroupId: '2', literal: null, manual: {} },
    ] },
    images: { byTile: [
      { tileId: 'A', base: null }, { tileId: 'C', base: null },
      { tileId: 'B', base: { artworkId: null, attachmentId: PNG_ID } },
    ], byEdit: [
      { editGroupId: '10', foreground: null, background: { attachmentId: PNG_ID } },
      { editGroupId: '2', foreground: null, background: null },
    ] },
    typography: { globalEdition: { choice: 'first-fr', custom: 'dormant edition' }, byEdit: [
      { editGroupId: '10', edition: { choice: 'inherit', custom: '' }, flag: false, size: 0 },
      { editGroupId: '2', edition: { choice: 'custom', custom: '' } },
    ] },
    settings,
  };
}

function manifestOf(records, version) {
  if (version === 2) return buildManifest({ records, attachments: [attachment], requires: [] });
  return { format: PROJECT_FORMAT, version: 1,
    records: Object.fromEntries(SLOTS.map((slot) => [slot, { v: 1, data: records[slot] }])),
    attachments: [attachment], requires: [] };
}

// Actual ZIP write/read, P13 manifest parsing, attachment table/digest/probe and P13 check/open
// including C01 graph, owner/order, settings and v1->v2 migration. The 1x1 decode is a controlled
// synthetic no-browser decoder and producer validators/empty resource plan are explicit doubles.
async function checkedFixture({ legacy = false, sourced = !legacy } = {}) {
  const records = fixtureRecords({ legacy, sourced });
  const manifest = manifestOf(records, legacy ? 1 : 2);
  const file = new Blob(archiveParts({ manifest, images: [{ hex: PNG_HEX, bytes: PNG }] }));
  const archive = await openArchive(file);
  const parsed = validateManifest(archive.manifest);
  const calls = { decodes: 0, releases: 0, installedReads: 0, plans: 0, validators: 0 };
  const plannerInputs = [];
  const staged = await stageAttachments(parsed.attachments, archive, { decode: async () => {
    calls.decodes++;
    return { widthPx: 1, heightPx: 1, release: () => { calls.releases++; } };
  } });
  const validators = Object.fromEntries(['composition', 'images', 'text', 'typography'].map((slot) =>
    [slot, () => { calls.validators++; return []; }]));
  const result = await checkOpenDocument(parsed, {
    validators, declaration: null,
    readFile: async () => { calls.installedReads++; throw new Error('unexpected installed read'); },
    assetRequirements: (checkedRecords, owners, context) => {
      calls.plans++;
      plannerInputs.push({ records: checkedRecords, owners, context });
      return [];
    },
  });
  return { ...result, staged, deck: deckFromRecord(result.parts.records.deck), calls, plannerInputs, parsed, records };
}

function plannerJoin(input) {
  return joinCheckedRows(input.records, input.owners, {
    projectVersion: input.context.projectVersion, language: input.context.language,
  });
}

// D19 candidate case 1: actual P13 Open checker and C01 restoration; the group and copy order
// oracles are literals, not produced by the seam under test.
test('checked v2 rows preserve physical order, opaque owners, and distinct per-tile source facts', async () => {
  const f = await checkedFixture();
  assert.equal(f.parts.version, 2);
  assert.equal(f.checked.projectVersion, 2);
  assert.equal(f.plannerInputs.length, 1);
  const rows = plannerJoin(f.plannerInputs[0]);
  assert.deepEqual(rows.copies.map((c) => c.copyId), ['A1', 'C1', 'A2', 'B1']);
  assert.deepEqual(rows.tileOrder, ['A', 'C', 'B']);
  assert.deepEqual(rows.groupOrder, ['10', '2']);
  assert.deepEqual(rows.groups.map((g) => g.editGroupId), ['10', '2']);
  assert.deepEqual(rows.tiles.map((t) => t.tileId), ['A', 'C', 'B']);
  assert.deepEqual(rows.tiles[0].copies.map((c) => c.copyId), ['A1', 'A2']);
  assert.deepEqual(rows.tiles[2].copies.map((c) => c.copyId), ['B1']);
  assert.deepEqual(rows.groups[0].copies.map((c) => c.copyId), ['A1', 'A2', 'B1']);
  assert.deepEqual(rows.groups[0].tileIds, ['A', 'B']);
  assert.equal(rows.tiles[0].group, rows.groups[0]);
  assert.equal(rows.tiles[2].group, rows.groups[0]);
  assert.equal(rows.tiles[0].sourceId, 'opaque-source-P');
  assert.deepEqual({ ...rows.tiles[0].settingsRow.sourcePrintedOriginal }, { state: 'digits', digits: '0089631139' });
  assert.equal(rows.tiles[0].settingsRow.setNumber, 17);
  assert.deepEqual({ ...rows.tiles[2].settingsRow.sourcePrintedOriginal }, { state: 'absent' });
  assert.equal(rows.tiles[2].settingsRow.setNumber, null);
  assert.equal(rows.tiles[1].settingsRow.sourcePrintedOriginal, null);
  assert.deepEqual(rows.origins, [
    { editGroupId: '10', origin: 'custom', canonicalId: null },
    { editGroupId: '2', origin: 'blankMonsterToken', canonicalId: null },
  ]);
  assert.strictEqual(rows.records, f.parts.records, 'frozen Open records retain P13 identity');
  assert.strictEqual(rows.tiles[0].copies[0], f.parts.records.deck.copies[0]);
  assert.strictEqual(rows.groups[0].deckRow, f.parts.records.deck.editGroups[0]);
  assert.strictEqual(rows.groups[0].deckRow.generator, f.deck.generators.get('10'));
  const before = JSON.stringify(f.parts.records);
  const frame = prepareCheckedOwnerInputs(f, { operation: Symbol('op'), signal: new AbortController().signal });
  assert.deepEqual(frame.nextDoc.copies.map((c) => c.copyId), ['A1', 'C1', 'A2', 'B1']);
  assert.deepEqual(frame.rows.groupOrder, ['10', '2']);
  assert.equal(frame.nextDoc.editGroups['10'].defaultKey, null);
  assert.equal(frame.nextDoc.editGroups['2'].defaultKey, null);
  assert.equal(frame.nextDoc.revision, 0);
  assert.equal(JSON.stringify(f.parts.records), before);
});

// D19 candidate case 2: raw values and immutable ownership, including a real staged 1px original.
test('checked rows keep raw dormant values, local art null vs reference, and a detached Save snapshot', async () => {
  const f = await checkedFixture();
  const rows = plannerJoin(f.plannerInputs[0]);
  assert.equal(rows.records.text.globalMode, 'goat');
  assert.deepEqual({ ...rows.records.typography.globalEdition }, { choice: 'first-fr', custom: 'dormant edition' });
  assert.equal(rows.groups[0].compositionRow.base.level, 0);
  assert.equal(rows.groups[0].compositionRow.base.flag, false);
  assert.equal(rows.groups[0].textRow.manual.name, '');
  assert.equal(rows.groups[0].textRow.manual.description, rows.groups[0].textRow.literal.description);
  assert.equal(rows.groups[0].settingsRow.setCode.custom, '');
  assert.equal(rows.groups[0].settingsRow.passcode.custom, 'dormant');
  assert.equal(rows.tiles[0].imageRow.base, null);
  assert.deepEqual({ ...rows.tiles[2].imageRow.base }, { artworkId: null, attachmentId: PNG_ID });
  assert.deepEqual({ ...rows.records.selection }, { formatId: null, banlistId: null, snapshot: null, byTile: [] });
  assert.equal(rows.tiles[0].selectionRow, null);
  assert.equal(f.calls.installedReads, 0);
  assert.equal(f.calls.decodes, 1);
  assert.equal(f.calls.releases, 1);
  assert.ok(Object.isFrozen(rows) && Object.isFrozen(rows.tiles) && Object.isFrozen(rows.records.settings));
  assert.throws(() => { rows.records.settings.lang = 'de'; }, TypeError);
  assert.throws(() => { rows.tiles.push({}); }, TypeError);
  assert.equal(rows.tiles.some((tile) => tile instanceof Map), false);

  // A real P13 Save callback gives mutable captured records; the join must snapshot them without
  // freezing, changing or retaining the caller's mutable row objects. Owner validators remain doubles.
  const saveParts = structuredClone(f.parts);
  let captured;
  const validators = Object.fromEntries(['composition', 'images', 'text', 'typography'].map((slot) => [slot, () => []]));
  await checkDocument(saveParts, { mode: 'save', validators, declaration: null,
    readFile: async () => { throw new Error('unexpected installed read'); },
    assetRequirements(records, owners, context) { captured = plannerJoin({ records, owners, context }); return []; },
  });
  assert.notStrictEqual(captured.records, saveParts.records);
  assert.equal(Object.isFrozen(saveParts.records.settings), false);
  saveParts.records.settings.lang = 'de';
  saveParts.records.composition.byEdit[0].base.level = 7;
  assert.equal(captured.records.settings.lang, 'fr');
  assert.equal(captured.groups[0].compositionRow.base.level, 0);
});

// D19 candidate case 3: modify only fresh wrappers/maps; never mutate P13's frozen records.
test('checked owner and row association mismatches refuse without changing the old graph', async () => {
  const f = await checkedFixture();
  const { records, owners, context } = f.plannerInputs[0];
  const before = JSON.stringify(records);
  const opts = { projectVersion: context.projectVersion, language: context.language };
  const missing = { ...owners, tiles: new Map(owners.tiles) };
  missing.tiles.delete('A');
  const extra = { ...owners, tiles: new Map(owners.tiles) };
  extra.tiles.set('extra', owners.tiles.get('A'));
  const rekey = { ...owners, tiles: new Map(owners.tiles) };
  rekey.tiles.set('A', { ...owners.tiles.get('A'), tileId: 'B' });
  const clonedCopy = { ...owners, tiles: new Map(owners.tiles) };
  const ownerA = owners.tiles.get('A');
  clonedCopy.tiles.set('A', { ...ownerA, copies: [{ ...ownerA.copies[0] }, ownerA.copies[1]] });
  const reordered = { ...owners, groupOrder: [...owners.groupOrder].reverse() };
  const duplicates = { ...records, settings: { ...records.settings,
    byTile: [records.settings.byTile[0], records.settings.byTile[0], records.settings.byTile[2]] } };
  const absent = { ...records, images: { ...records.images, byTile: records.images.byTile.slice(1) } };
  for (const [r, o] of [[records, missing], [records, extra], [records, rekey], [records, clonedCopy], [records, reordered],
    [duplicates, owners], [absent, owners]]) {
    assert.throws(() => joinCheckedRows(r, o, opts), (error) => error?.code === 'binding-unavailable');
  }
  const changedSource = { ...f.deck, sourceIds: new Map(f.deck.sourceIds) };
  changedSource.sourceIds.set('A1', 'other-source');
  assert.throws(() => prepareCheckedOwnerInputs({ ...f, deck: changedSource },
    { operation: Symbol('bad-source'), signal: new AbortController().signal }),
  (error) => error?.code === 'binding-unavailable');
  const changedGenerator = { ...f.deck, generators: new Map(f.deck.generators) };
  changedGenerator.generators.set('10', { ...changedGenerator.generators.get('10'), race: 'other' });
  assert.throws(() => prepareCheckedOwnerInputs({ ...f, deck: changedGenerator },
    { operation: Symbol('bad-generator'), signal: new AbortController().signal }),
  (error) => error?.code === 'binding-unavailable');
  const reversedDeck = { ...f.deck, deck: { ...f.deck.deck, copies: [...f.deck.deck.copies].reverse() } };
  assert.throws(() => prepareCheckedOwnerInputs({ ...f, deck: reversedDeck },
    { operation: Symbol('bad-order'), signal: new AbortController().signal }),
  (error) => error?.code === 'binding-unavailable');
  assert.equal(JSON.stringify(records), before);
  assert.equal(f.deck.sourceIds.get('A1'), 'opaque-source-P');
});

// D19 candidate case 4: actual P13 legacy check invokes the planner twice, then exposes v2 only.
test('legacy callback preserves absent field and only normalized v2 prepares a detached owner', async () => {
  const f = await checkedFixture({ legacy: true });
  assert.deepEqual(f.plannerInputs.map((x) => x.context.projectVersion), [1, 2]);
  const legacy = plannerJoin(f.plannerInputs[0]);
  const normalized = plannerJoin(f.plannerInputs[1]);
  assert.equal(Object.hasOwn(legacy.tiles[0].settingsRow, 'sourcePrintedOriginal'), false);
  assert.equal(normalized.tiles[0].settingsRow.sourcePrintedOriginal, null);
  assert.equal(legacy.tiles[0].settingsRow.setNumber, null);
  assert.equal(normalized.tiles[0].settingsRow.setNumber, null);
  assert.equal(f.parts.version, 2);
  assert.equal(f.checked.projectVersion, 2);
  const op = Symbol('normalized');
  const frame = prepareCheckedOwnerInputs(f, { operation: op, signal: new AbortController().signal });
  assert.equal(isPreparedOwnerInputBound(frame, op), true);
  assert.throws(() => prepareCheckedOwnerInputs({ ...f, parts: f.parsed },
    { operation: Symbol('raw-v1'), signal: new AbortController().signal }),
  (error) => error?.code === 'binding-unavailable');
  await assert.rejects(checkedFixture({ legacy: true, sourced: true }),
    (error) => error?.code === 'slot' && error.details?.reason === 'legacy-original-unavailable');
});

// D19 candidate case 5: candidate frame and operation custody, not a full host/live-state seal.
test('prepared owner frames isolate operation, abort, changed owner maps, and discard', async () => {
  const f = await checkedFixture();
  const one = Symbol('one');
  const two = Symbol('two');
  const firstSignal = new AbortController();
  const secondSignal = new AbortController();
  const first = prepareCheckedOwnerInputs(f, { operation: one, signal: firstSignal.signal });
  const second = prepareCheckedOwnerInputs(f, { operation: two, signal: secondSignal.signal });
  assert.notEqual(first.nextDoc.instance, second.nextDoc.instance);
  assert.equal(isPreparedOwnerInputBound(first, one), true);
  assert.equal(isPreparedOwnerInputBound(first, two), false);
  assert.equal(discardPreparedOwnerInputs(first, two), false);
  assert.equal(isPreparedOwnerInputBound(first, one), true);
  assert.equal(discardPreparedOwnerInputs(first, one), true);
  assert.equal(discardPreparedOwnerInputs(first, one), false);
  assert.equal(isPreparedOwnerInputBound(first, one), false);
  assert.equal(isPreparedOwnerInputBound(second, two), true);
  const survivorOp = Symbol('survivor');
  const survivor = prepareCheckedOwnerInputs(f, { operation: survivorOp, signal: new AbortController().signal });
  secondSignal.abort();
  assert.equal(isPreparedOwnerInputBound(second, two), false);
  assert.equal(isPreparedOwnerInputBound(survivor, survivorOp), true);
  const aborted = new AbortController();
  aborted.abort();
  assert.throws(() => prepareCheckedOwnerInputs(f, { operation: Symbol('aborted'), signal: aborted.signal }),
    (error) => error?.code === 'cancelled');
  const changed = await checkedFixture();
  const thirdOp = Symbol('three');
  const third = prepareCheckedOwnerInputs(changed, { operation: thirdOp, signal: new AbortController().signal });
  changed.checked.owners.tiles.delete('A');
  assert.equal(isPreparedOwnerInputBound(third, thirdOp), false);
  assert.deepEqual(third.rows.copies.map((c) => c.copyId), ['A1', 'C1', 'A2', 'B1']);
});
