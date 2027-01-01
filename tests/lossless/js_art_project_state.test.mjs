import test from 'node:test';
import assert from 'node:assert/strict';

import {
  ArtStateError,
  documentArtFromRecord,
  prepareCheckedDocumentArt,
  prepareLiveDocumentArt,
} from '../../js/art_editor.js';
import { appendTiles, createDeck, sequentialIds, tilesOf } from '../../js/deck_state.js';
import { CONVERTED_CATALOG_PROVENANCE, activeModeValues, checkedArtPlan, cloneGroupImages, defaultGroupImages, framePlanningOpacity, isIdentity, sameGroupImages,
  validateImagesRecord } from '../../js/art_placement.js';
import { ArtStoreError, createArtIntake, createArtStore } from '../../js/art_sources.js';
import { attachmentIdOf } from '../../js/project/attachments.js';
import { prepareCheckedFront } from '../../js/renderer.js';

const layer = (zoom = 1, dx = 0, dy = 0, opacity = 1) => ({ zoom, dx, dy, opacity });

const source = (attachmentId, origin = 'upload') => ({ origin, attachmentId });

async function makeOriginal(seed, { mime = 'image/png', widthPx = 3, heightPx = 2 } = {}) {
  const bytes = Uint8Array.from(seed);
  return {
    id: await attachmentIdOf(bytes),
    mime,
    byteLength: bytes.byteLength,
    widthPx,
    heightPx,
    bytes,
  };
}

function makeCheckedFixture({
  byTile, byEdit, tileGroups, originals, omitStageIds = [], acceptedBlankTiles = [],
  storeOptions = {}, copies = null,
}) {
  const physicalCopies = copies ?? byTile.map((imageRow, index) => {
    const artworkId = imageRow.base == null ? null : imageRow.base.artworkId;
    return {
      copyId: `physical-${index + 1}`,
      tileId: imageRow.tileId,
      editGroupId: tileGroups[imageRow.tileId],
      section: 'main',
      artLinkId: null,
      kind: artworkId === null ? 'custom' : 'catalog',
      canonicalId: artworkId,
      artworkId,
      sourceId: null,
    };
  });
  const copiesByTile = new Map(byTile.map((row) => [row.tileId, physicalCopies.filter((copy) => copy.tileId === row.tileId)]));
  const copiesByGroup = new Map(byEdit.map((row) => [row.editGroupId,
    physicalCopies.filter((copy) => copy.editGroupId === row.editGroupId)]));
  const records = { deck: { copies: physicalCopies }, images: { byTile, byEdit } };
  const groups = byEdit.map((imageRow) => {
    const joinedCopies = copiesByGroup.get(imageRow.editGroupId);
    const first = joinedCopies[0];
    return {
      editGroupId: imageRow.editGroupId,
      kind: first?.kind ?? 'custom',
      canonicalId: first?.canonicalId ?? null,
      deckRow: { editGroupId: imageRow.editGroupId },
      copies: joinedCopies,
      tileIds: byTile.filter((row) => tileGroups[row.tileId] === imageRow.editGroupId).map((row) => row.tileId),
      compositionRow: {},
      textRow: {},
      imageRow,
      typographyRow: {},
      settingsRow: {},
    };
  });
  const groupById = new Map(groups.map((row) => [row.editGroupId, row]));
  const tiles = byTile.map((imageRow) => {
    const editGroupId = tileGroups[imageRow.tileId];
    const group = groupById.get(editGroupId);
    const physical = copiesByTile.get(imageRow.tileId);
    const first = physical?.[0];
    return {
      tileId: imageRow.tileId,
      section: first?.section ?? 'main',
      editGroupId,
      artLinkId: first?.artLinkId ?? null,
      kind: first?.kind ?? 'custom',
      canonicalId: first?.canonicalId ?? null,
      artworkId: imageRow.base == null ? null : imageRow.base.artworkId,
      sourceId: first?.sourceId ?? null,
      copies: physical,
      group,
      imageRow,
      settingsRow: {},
      selectionRow: null,
    };
  });
  const attachmentRows = originals.map(({ bytes, ...row }) => row);
  const staged = new Map(
    originals.filter((row) => !omitStageIds.includes(row.id)).map((row) => [row.id, row]),
  );
  const candidate = {
    parts: { version: 2, records, attachments: attachmentRows },
    staged,
    checked: { projectVersion: 2 },
    deck: { version: 2, copies: physicalCopies },
  };
  const frame = {
    rows: {
      projectVersion: 2,
      records,
      tileOrder: byTile.map((row) => row.tileId),
      groupOrder: byEdit.map((row) => row.editGroupId),
      copies: records.deck.copies,
      tiles,
      groups,
    },
  };
  const operation = {};
  const signal = new AbortController().signal;
  let bound = true;
  const accepted = new Set(acceptedBlankTiles);
  const blankSourceFacts = new Map(acceptedBlankTiles.map((tileId) => [tileId, {
    tileId,
    imageRow: byTile.find((row) => row.tileId === tileId),
    kind: 'custom',
    sourceId: null,
    artworkId: null,
    decision: 'explicit-blank',
  }]));
  const fixture = {
    candidate,
    frame,
    operation,
    signal,
    storeOptions,
    setBound: (value) => { bound = value; },
    isBound: (actualFrame, actualOperation, actualCandidate, actualSignal) =>
      bound && actualFrame === frame && actualOperation === operation &&
      actualCandidate === candidate && actualSignal === signal && !signal.aborted,
    hasStageCustody: (actualCandidate, actualOperation, actualSignal) =>
      actualCandidate === candidate && actualOperation === operation && actualSignal === signal,
    acceptedBlankTiles: accepted,
    blankSourceFacts,
    acceptsBlank: (tile, actualCandidate, actualFrame, actualOperation, actualSignal) =>
      actualCandidate === candidate && actualFrame === frame && actualOperation === operation &&
      actualSignal === signal && frame.rows.tiles.includes(tile) &&
      accepted.has(tile.tileId) && tile.kind === 'custom' && tile.artworkId === null &&
      blankSourceFacts.get(tile.tileId)?.imageRow === tile.imageRow &&
      blankSourceFacts.get(tile.tileId)?.decision === 'explicit-blank' && tile.imageRow.base === null,
  };
  fixture.acceptsCommittedBlank = acceptsCommittedBlank.bind(null, fixture);
  return fixture;
}

function acceptsCommittedBlank(fixture, tileId) {
  const tile = fixture.frame.rows.tiles.find((row) => row.tileId === tileId);
  return fixture.isBound(fixture.frame, fixture.operation, fixture.candidate, fixture.signal) &&
    fixture.acceptedBlankTiles.has(tileId) && tile?.kind === 'custom' && tile?.artworkId === null &&
    fixture.blankSourceFacts.get(tileId)?.imageRow === tile?.imageRow &&
    fixture.blankSourceFacts.get(tileId)?.decision === 'explicit-blank' && tile?.imageRow.base === null;
}

function makeStoreProbe({ failNextRevoke = false } = {}) {
  const calls = { created: [], revoked: [] };
  let failRevoke = failNextRevoke;
  return {
    calls,
    options: {
      createUrl: (blob) => {
        const url = `private-art:${calls.created.length + 1}:${blob.size}`;
        calls.created.push(url);
        return url;
      },
      revokeUrl: (url) => {
        calls.revoked.push(url);
        if (failRevoke) {
          failRevoke = false;
          throw new Error('synthetic revoke failure');
        }
      },
    },
  };
}

function storeSnapshot(store, ids) {
  return {
    stats: store.stats(),
    entries: ids.map((id) => store.has(id)
      ? { id, row: store.row(id), bytes: [...store.bytes(id)] }
      : { id, absent: true }),
  };
}

async function assertArtStateError(promise, code, attachmentId) {
  await assert.rejects(promise, (error) =>
    error instanceof ArtStateError && error.code === code &&
    (attachmentId === undefined || error.details.attachmentId === attachmentId));
}

test('checked join plan preserves physical order, per-copy bases, hidden refs, and both group layers', async () => {
  const baseOne = await makeOriginal([11, 12, 13]);
  const baseTwo = await makeOriginal([21, 22, 23]);
  const foreground = await makeOriginal([31, 32, 33]);
  const background = await makeOriginal([41, 42, 43]);
  const group = {
    editGroupId: 'group-a',
    foreground: source(foreground.id),
    background: source(background.id, 'imgur-direct'),
    mode: 'overframe',
    normal: {
      foreground: layer(1.25, 0.1, -0.2, 0.75),
      background: layer(0.9, -0.3, 0.4, 0.5),
      frameOpacity: 0.8,
    },
    overframe: {
      foreground: layer(1.5, 0.2, 0.3, 0),
      background: layer(1.1, -0.1, 0.25, 0.6),
      frameOpacity: 0.7,
      backgroundColor: '#19b5d0',
      backgroundFrame: { frame: 'pendulum-effect', border: 'foil', opacity: 0.25 },
      frameRegionOpacity: { outline: 0, title: 0.45, effect: 1 },
    },
  };
  const physicalCopies = [
      { copyId: 'copy-a', tileId: 'tile-a', editGroupId: 'group-a', section: 'main', artLinkId: null,
      kind: 'catalog', canonicalId: '42', artworkId: '101', sourceId: null },
    { copyId: 'copy-b', tileId: 'tile-b', editGroupId: 'group-a', section: 'main', artLinkId: null,
      kind: 'catalog', canonicalId: '42', artworkId: '102', sourceId: null },
  ];
  const fixture = makeCheckedFixture({
    byTile: [
      { tileId: 'tile-a', base: { artworkId: '101', attachmentId: baseOne.id } },
      { tileId: 'tile-b', base: { artworkId: '102', attachmentId: baseTwo.id } },
    ],
    byEdit: [group],
    tileGroups: { 'tile-a': 'group-a', 'tile-b': 'group-a' },
    originals: [baseOne, baseTwo, foreground, background],
    copies: physicalCopies,
  });

  const prepared = await prepareCheckedDocumentArt(
    fixture.candidate,
    fixture.frame,
    { operation: fixture.operation, signal: fixture.signal, isBound: fixture.isBound,
      hasStageCustody: fixture.hasStageCustody, acceptsBlank: fixture.acceptsBlank },
  );
  const { plan, art } = prepared.bundle;
  assert.equal(fixture.frame.rows.copies, fixture.candidate.parts.records.deck.copies);
  assert.deepEqual(plan.copies.map((copy) => copy.copyId), ['copy-a', 'copy-b']);
  assert.deepEqual(plan.copies.map((copy) => [copy.canonicalId, copy.artworkId]),
    [['42', '101'], ['42', '102']]);
  assert.deepEqual(plan.tileOrder, ['tile-a', 'tile-b']);
  assert.deepEqual(plan.references.map((ref) => ref.attachmentId),
    [baseOne.id, baseTwo.id, foreground.id, background.id]);
  assert.deepEqual(plan.tiles.map(({ tileId, base, foreground: front, background: back, mode, values }) => ({
    tileId, base, foreground: front, background: back, mode, values,
  })), [
    {
      tileId: 'tile-a',
      base: { artworkId: '101', attachmentId: baseOne.id },
      foreground: source(foreground.id),
      background: source(background.id, 'imgur-direct'),
      mode: 'overframe',
      values: {
        foreground: layer(1.5, 0.2, 0.3, 0),
        background: layer(1.1, -0.1, 0.25, 0.6),
        frameOpacity: 0.7,
        backgroundColor: '#19b5d0',
        backgroundFrame: { frame: 'pendulum-effect', border: 'foil', opacity: 0.25 },
        frameRegionOpacity: { outline: 0, title: 0.45, effect: 1 },
      },
    },
    {
      tileId: 'tile-b',
      base: { artworkId: '102', attachmentId: baseTwo.id },
      foreground: source(foreground.id),
      background: source(background.id, 'imgur-direct'),
      mode: 'overframe',
      values: {
        foreground: layer(1.5, 0.2, 0.3, 0),
        background: layer(1.1, -0.1, 0.25, 0.6),
        frameOpacity: 0.7,
        backgroundColor: '#19b5d0',
        backgroundFrame: { frame: 'pendulum-effect', border: 'foil', opacity: 0.25 },
        frameRegionOpacity: { outline: 0, title: 0.45, effect: 1 },
      },
    },
  ]);
  assert.deepEqual(art.drawn('tile-a', 'group-a').base,
    { artworkId: '101', attachmentId: baseOne.id });
  assert.deepEqual(art.drawn('tile-b', 'group-a').base,
    { artworkId: '102', attachmentId: baseTwo.id });
  assert.equal(art.drawn('tile-a', 'group-a').values.overframe.foreground.opacity, 0);
  assert.equal(Object.isFrozen(plan.tiles[0].values.frameRegionOpacity), true);
  assert.equal(Object.isFrozen(plan.tiles[0].values.backgroundFrame), true);
  const committed = art.captureCheckedProject(fixture.frame.rows);
  assert.deepEqual(committed.record.byEdit[0], group);
  assert.equal(Object.hasOwn(committed.record.byEdit[0].normal, 'frameRegionOpacity'), false);
  assert.equal(Object.hasOwn(committed.record.byEdit[0].normal, 'backgroundColor'), false);
  assert.equal(Object.hasOwn(committed.record.byEdit[0].normal, 'backgroundFrame'), false);
  prepared.discard(fixture.operation);
});

test('split opacity is absolute and exact state survives a visually opaque frame', () => {
  const group = defaultGroupImages();
  group.normal.frameOpacity = 0.3;
  group.normal.frameRegionOpacity = { outline: 1, title: 1, effect: 1 };
  assert.equal(isIdentity(group), true);
  assert.equal(framePlanningOpacity(group.normal), 1);
  assert.equal(sameGroupImages(group, defaultGroupImages()), false);
  const cloned = cloneGroupImages(group);
  assert.equal(sameGroupImages(cloned, group), true);
  cloned.normal.frameRegionOpacity.title = 0.6;
  assert.equal(framePlanningOpacity(cloned.normal), 0.6);
  assert.equal(isIdentity(cloned), false);
  assert.equal(sameGroupImages(cloned, group), false);
  cloned.normal.frameRegionOpacity.title = 1.1;
  assert.deepEqual(validateImagesRecord({ byEdit: [{ editGroupId: 'group', ...cloned }] }), [
    { path: 'data.byEdit[0].normal.frameRegionOpacity', reason: 'value', editGroupId: 'group' },
  ]);
});

test('background color changes identity and rejects noncanonical or extra values', () => {
  const group = defaultGroupImages();
  const old = cloneGroupImages(group);
  assert.equal(isIdentity(old), true);
  group.normal.backgroundColor = '#00abc3';
  assert.equal(isIdentity(group), false);
  assert.equal(sameGroupImages(group, old), false);
  assert.deepEqual(cloneGroupImages(group), group);
  for (const color of ['transparent', '#abc', '#00ABC3', '#00abc3\n', null]) {
    group.normal.backgroundColor = color;
    assert.deepEqual(validateImagesRecord({ byEdit: [{ editGroupId: 'group', ...group }] }), [
      { path: 'data.byEdit[0].normal.backgroundColor', reason: 'value', editGroupId: 'group' },
    ]);
  }
});

test('background frame changes identity, clones independently, and restricts the recorded selection', () => {
  const group = defaultGroupImages();
  group.normal.backgroundFrame = { frame: 'xyz', border: 'platinum' };
  assert.equal(isIdentity(group), false);
  const cloned = cloneGroupImages(group);
  assert.equal(sameGroupImages(group, cloned), true);
  cloned.normal.backgroundFrame.opacity = 1;
  assert.equal(sameGroupImages(group, cloned), true);
  cloned.normal.backgroundFrame.opacity = 0;
  assert.equal(sameGroupImages(group, cloned), false);
  assert.deepEqual(validateImagesRecord({ byEdit: [{ editGroupId: 'group', ...cloned }] }), []);
  delete cloned.normal.backgroundFrame.opacity;
  cloned.normal.backgroundFrame.border = 'normal';
  assert.equal(group.normal.backgroundFrame.border, 'platinum');
  assert.equal(sameGroupImages(group, cloned), false);
  for (const invalid of [null, { frame: '../effect', border: 'foil' }, { frame: 'xyz', border: 'gold' },
    ...[-0.1, 1.1, Infinity, '0.5', null].map((opacity) => ({ frame: 'xyz', border: 'normal', opacity }))]) {
    cloned.normal.backgroundFrame = invalid;
    assert.deepEqual(validateImagesRecord({ byEdit: [{ editGroupId: 'group', ...cloned }] }), [
      { path: 'data.byEdit[0].normal.backgroundFrame', reason: 'value', editGroupId: 'group' },
    ]);
  }
});

test('background frame linking round-trips independently of its border and placement mode', () => {
  const group = defaultGroupImages();
  group.normal.backgroundFrame = { frame: 'effect', border: 'platinum' };
  group.overframe.backgroundFrame = { frame: 'link', border: 'foil', showNameBox: true };
  group.normal.backgroundFrameLinked = false;
  group.overframe.backgroundFrameLinked = true;
  group.overframe.backgroundBorderLinked = false;
  const restored = cloneGroupImages(JSON.parse(JSON.stringify(group)));
  assert.deepEqual(restored, group);
  const record = { byEdit: [{ editGroupId: 'group', ...restored }] };
  assert.deepEqual(validateImagesRecord(record), []);
  restored.overframe.backgroundFrameLinked = false;
  assert.equal(sameGroupImages(restored, group), false);
  restored.overframe.backgroundFrameLinked = 'yes';
  assert.deepEqual(validateImagesRecord(record), [
    { path: 'data.byEdit[0].overframe.backgroundFrameLinked', reason: 'value', editGroupId: 'group' },
  ]);
});

test('Extended Art effect text outline defaults off and survives saved mode values', () => {
  const group = defaultGroupImages();
  group.mode = 'overframe';
  const asRecord = (value) => ({ byEdit: [{ editGroupId: 'group', ...value }] });
  assert.equal(group.overframe.effectTextOutline ?? false, false);
  assert.deepEqual(validateImagesRecord(asRecord(group)), []);

  const outlined = cloneGroupImages(group);
  outlined.overframe.effectTextOutline = true;
  assert.equal(sameGroupImages(group, outlined), false);
  const restored = cloneGroupImages(JSON.parse(JSON.stringify(outlined)));
  assert.equal(sameGroupImages(outlined, restored), true);
  assert.deepEqual(validateImagesRecord(asRecord(restored)), []);

  restored.overframe.effectTextOutline = 'true';
  assert.deepEqual(validateImagesRecord(asRecord(restored)), [
    { path: 'data.byEdit[0].overframe.effectTextOutline', reason: 'value', editGroupId: 'group' },
  ]);
});

test('header, stat, scale, and printed detail outlines persist independently across artwork modes', () => {
  const fields = ['typeLine', 'atk', 'def', 'pendScale', 'edition', 'setCode', 'passcode', 'watermarkText'];
  const group = defaultGroupImages();
  const asArchive = (value) => ({
    byTile: [{ tileId: 'tile', base: null }],
    byEdit: [{ editGroupId: 'group', ...value }],
  });
  const validate = (archive) => validateImagesRecord(archive, { projectVersion: 4, settingsRevision: 3 });
  const legacy = JSON.parse(JSON.stringify(asArchive(group)));
  const { editGroupId, ...legacyGroup } = legacy.byEdit[0];
  assert.deepEqual(validate(legacy), []);
  for (const mode of ['normal', 'overframe']) {
    legacyGroup.mode = mode;
    assert.equal(activeModeValues(legacyGroup).textOutlines, undefined);
  }

  for (const field of fields) {
    const outlined = cloneGroupImages(group);
    outlined.textOutlines = { [field]: true };
    const archive = JSON.parse(JSON.stringify(asArchive(outlined)));
    assert.deepEqual(validate(archive), []);
    const { editGroupId, ...restored } = archive.byEdit[0];
    assert.equal(sameGroupImages(restored, outlined), true);
    const cloned = cloneGroupImages(restored);
    cloned.textOutlines[field] = false;
    assert.equal(sameGroupImages(restored, cloned), false);
    for (const mode of ['normal', 'overframe']) {
      restored.mode = mode;
      assert.deepEqual(activeModeValues(restored).textOutlines, { [field]: true });
    }
  }

  for (const textOutlines of [{ typeLine: 'true' }, { edition: 'true' }, { unrelated: true }]) {
    assert.deepEqual(validate(asArchive({ ...group, textOutlines })), [
      { path: 'data.byEdit[0].textOutlines', reason: 'value', editGroupId: 'group' },
    ]);
  }
});

test('checked front binds its outline flags to the committed group', async () => {
  const fixture = makeCheckedFixture({
    byTile: [{ tileId: 'tile', base: null }],
    byEdit: [{ editGroupId: 'group', ...defaultGroupImages(), textOutlines: { atk: true } }],
    tileGroups: { tile: 'group' },
    originals: [],
  });
  const record = fixture.frame.rows.records.images;
  for (const rows of [record.byTile, record.byEdit]) {
    rows.forEach(Object.freeze);
    Object.freeze(rows);
  }
  Object.freeze(record);
  const plan = checkedArtPlan(fixture.frame.rows);
  const [tile] = plan.tiles;
  const reachedComposition = new Error('Artwork accepted; stop before loading render sources');
  const front = Object.freeze({
    tileId: tile.tileId, editGroupId: tile.editGroupId, copyIds: Object.freeze([plan.copies[0].copyId]),
    model: Object.freeze({}),
    front: Object.freeze({ get drawPlan() { throw reachedComposition; } }),
    ordinary: Object.freeze({ roles: [] }),
  });
  const material = (artPlan) => Object.freeze({
    fronts: Object.freeze([front]), entries: Object.freeze([]),
    assertCurrent() {}, copyBytes() {}, copyOriginal() {},
    art: Object.freeze({ plan: artPlan, record: plan.data, rows: Object.freeze([]) }),
  });

  await assert.rejects(prepareCheckedFront(front, material(plan)), (error) => error === reachedComposition);
  const wrongValues = Object.freeze({ ...tile.values, textOutlines: Object.freeze({ def: true }) });
  const changed = Object.freeze({ ...plan, tiles: Object.freeze([Object.freeze({ ...tile, values: wrongValues })]) });
  await assert.rejects(prepareCheckedFront(front, material(changed)),
    (error) => error.detail?.role === 'art' && error.detail.reason === 'invalid-owner-material');
});

test('accepted blank, unaccepted blank, generated named base, and uncaptured base stay distinct', async () => {
  const generated = await makeOriginal([51, 52, 53]);
  const group = {
    editGroupId: 'group-b', foreground: null, background: null, mode: 'normal',
    normal: { foreground: layer(), background: layer(), frameOpacity: 1 },
    overframe: { foreground: layer(), background: layer(), frameOpacity: 1 },
  };
  const input = {
    byTile: [
      { tileId: 'blank', base: null },
      { tileId: 'generated', base: { artworkId: null, attachmentId: generated.id } },
    ],
    byEdit: [group],
    tileGroups: { blank: 'group-b', generated: 'group-b' },
    originals: [generated],
  };
  const probe = makeStoreProbe();
  const fixture = makeCheckedFixture({ ...input, acceptedBlankTiles: ['blank'], storeOptions: probe.options });
  const prepared = await prepareCheckedDocumentArt(
    fixture.candidate,
    fixture.frame,
    { operation: fixture.operation, signal: fixture.signal, isBound: fixture.isBound,
      hasStageCustody: fixture.hasStageCustody, acceptsBlank: fixture.acceptsBlank,
      storeOptions: fixture.storeOptions },
  );
  const committed = prepared.bundle.art.captureCheckedProject(
    fixture.frame.rows,
    { acceptsBlank: fixture.acceptsCommittedBlank },
  );
  assert.deepEqual(committed.record.byTile[0], { tileId: 'blank', base: null });
  assert.throws(() => prepared.bundle.art.captureCheckedProject(fixture.frame.rows), (error) =>
    error instanceof ArtStateError && error.code === 'invalid' &&
    error.details.tileId === 'blank' && error.details.reason === 'blank-source-unverified');
  const lease = prepared.bundle.art.leaseCheckedArt(
    fixture.frame.rows,
    { acceptsBlank: fixture.acceptsCommittedBlank },
  );
  assert.equal(lease.artForTile('blank').foreground, null);
  assert.equal(lease.artForTile('generated').foreground.attachmentId, generated.id);
  const blankModel = lease.modelForTile('blank', { artworkUrl: 'legacy', artworkFallbackUrl: 'fallback' });
  const generatedModel = lease.modelForTile('generated', { artworkUrl: 'legacy', artworkFallbackUrl: 'fallback' });
  assert.equal(blankModel.artworkUrl, '');
  assert.equal(blankModel.artworkFallbackUrl, '');
  assert.equal(blankModel.art.foreground, null);
  assert.equal(generatedModel.artworkUrl, '');
  assert.equal(generatedModel.artworkFallbackUrl, '');
  assert.equal(generatedModel.art.foreground.attachmentId, generated.id);
  assert.throws(() => prepared.bundle.art.leaseCheckedArt(fixture.frame.rows), (error) =>
    error instanceof ArtStateError && error.code === 'invalid' &&
    error.details.tileId === 'blank' && error.details.reason === 'blank-source-unverified');
  assert.deepEqual([...committed.originals.get(generated.id)], [...generated.bytes]);
  lease.release();
  prepared.discard(fixture.operation);

  const unaccepted = makeCheckedFixture(input);
  await assert.rejects(
    prepareCheckedDocumentArt(
      unaccepted.candidate,
      unaccepted.frame,
      { operation: unaccepted.operation, signal: unaccepted.signal, isBound: unaccepted.isBound,
        hasStageCustody: unaccepted.hasStageCustody, acceptsBlank: unaccepted.acceptsBlank },
    ),
    (error) => error instanceof ArtStateError && error.code === 'invalid' &&
      error.details.tileId === 'blank' && error.details.reason === 'blank-source-unverified',
  );

  const uncaptured = makeCheckedFixture({
    byTile: [{ tileId: 'uncaptured' }],
    byEdit: [group],
    tileGroups: { uncaptured: 'group-b' },
    originals: [],
  });
  await assert.rejects(
    prepareCheckedDocumentArt(
      uncaptured.candidate,
      uncaptured.frame,
      { operation: uncaptured.operation, signal: uncaptured.signal, isBound: uncaptured.isBound,
        hasStageCustody: uncaptured.hasStageCustody, acceptsBlank: uncaptured.acceptsBlank },
    ),
    (error) => error instanceof ArtStateError && error.code === 'invalid' &&
      error.details.reason === 'owner-rows' && error.details.path === 'data.byTile[0]' &&
      error.details.tileId === 'uncaptured',
  );
});

test('missing checked stage membership is refused despite an identical ID in a separate live store', async () => {
  const original = await makeOriginal([61, 62, 63]);
  const group = {
    editGroupId: 'group-c', foreground: null, background: null, mode: 'normal',
    normal: { foreground: layer(), background: layer(), frameOpacity: 1 },
    overframe: { foreground: layer(), background: layer(), frameOpacity: 1 },
  };
  const oldStore = createArtStore();
  const oldHolder = oldStore.holder('old-live');
  oldHolder.add(original);
  const before = storeSnapshot(oldStore, [original.id]);
  const fixture = makeCheckedFixture({
    byTile: [{ tileId: 'hidden-tile', base: { artworkId: '103', attachmentId: original.id } }],
    byEdit: [group],
    tileGroups: { 'hidden-tile': 'group-c' },
    originals: [original],
    omitStageIds: [original.id],
  });

  await assertArtStateError(
    prepareCheckedDocumentArt(
      fixture.candidate,
      fixture.frame,
      { operation: fixture.operation, signal: fixture.signal, isBound: fixture.isBound,
        hasStageCustody: fixture.hasStageCustody, acceptsBlank: fixture.acceptsBlank,
        storeOptions: fixture.storeOptions },
    ),
    'unknown-original',
    original.id,
  );
  assert.deepEqual(storeSnapshot(oldStore, [original.id]), before);
  oldHolder.release();
});

test('checkedHolder reports typed same-store and within-batch conflicts before changing state', async () => {
  const seed = await makeOriginal([71, 72, 73]);
  const probe = makeStoreProbe();
  const store = createArtStore(probe.options);
  const oldHolder = store.holder('old-holder');
  oldHolder.add(seed);
  const before = storeSnapshot(store, [seed.id]);
  const differentBytes = { ...seed, bytes: Uint8Array.from([71, 72, 74]) };
  const differentWidth = { ...seed, widthPx: seed.widthPx + 1 };
  const repeatedId = `sha256:${'a'.repeat(64)}`;
  const repeatedA = { ...seed, id: repeatedId, bytes: Uint8Array.from([1, 2, 3]) };
  const repeatedB = { ...repeatedA, bytes: Uint8Array.from([1, 2, 4]) };

  for (const [attachmentId, batch] of [
    [seed.id, [differentBytes]],
    [seed.id, [differentWidth]],
    [repeatedId, [repeatedA, repeatedB]],
  ]) {
    assert.throws(
      () => store.checkedHolder(batch, { label: 'rejected-batch' }),
      (error) => error instanceof ArtStoreError && error.name === 'ArtStoreError' &&
        error.code === 'conflicting-original' && Object.isFrozen(error.details) &&
        error.details.attachmentId === attachmentId && Object.keys(error.details).length === 1,
    );
    assert.deepEqual(storeSnapshot(store, [seed.id, repeatedId]), {
      ...before,
      entries: [...before.entries, { id: repeatedId, absent: true }],
    });
  }
  assert.deepEqual(probe.calls.created, []);
  oldHolder.release();
});

test('stale transfer refuses and candidate discard retries revoke without touching old holders', async () => {
  const original = await makeOriginal([81, 82, 83]);
  const group = {
    editGroupId: 'group-d', foreground: null, background: null, mode: 'normal',
    normal: { foreground: layer(), background: layer(), frameOpacity: 1 },
    overframe: { foreground: layer(), background: layer(), frameOpacity: 1 },
  };
  const oldStore = createArtStore();
  const oldHolder = oldStore.holder('old-preview-job');
  oldHolder.add(original);
  const before = storeSnapshot(oldStore, [original.id]);
  const probe = makeStoreProbe({ failNextRevoke: true });
  const fixture = makeCheckedFixture({
    byTile: [{ tileId: 'candidate-tile', base: { artworkId: '104', attachmentId: original.id } }],
    byEdit: [group],
    tileGroups: { 'candidate-tile': 'group-d' },
    originals: [original],
    storeOptions: probe.options,
  });
  const prepared = await prepareCheckedDocumentArt(
    fixture.candidate,
    fixture.frame,
    { operation: fixture.operation, signal: fixture.signal, isBound: fixture.isBound,
      hasStageCustody: fixture.hasStageCustody, acceptsBlank: fixture.acceptsBlank,
      storeOptions: fixture.storeOptions },
  );
  prepared.bundle.art.urlOf(original.id);
  fixture.setBound(false);
  assert.throws(() => prepared.transfer(fixture.operation), (error) =>
    error instanceof ArtStateError && error.code === 'changed' &&
    error.details.reason === 'owner-association');
  fixture.setBound(true);
  assert.throws(() => prepared.discard(fixture.operation), (error) =>
    error instanceof AggregateError && error.errors.length === 1 &&
    error.errors[0].message === 'synthetic revoke failure');
  assert.deepEqual(prepared.bundle.store.stats().holders,
    [{ label: 'prepared', ids: [original.id] }]);
  assert.deepEqual(storeSnapshot(oldStore, [original.id]), before);
  assert.equal(prepared.discard(fixture.operation), true);
  assert.deepEqual(prepared.bundle.store.stats(), { originals: 0, bytes: 0, holders: [] });
  assert.deepEqual(probe.calls.revoked, ['private-art:1:3', 'private-art:1:3']);
  assert.deepEqual(storeSnapshot(oldStore, [original.id]), before);
  oldHolder.release();
});

test('post-prepare source mutation and returned Save/lease copies cannot change owned bytes', async () => {
  const original = await makeOriginal([91, 92, 93, 94]);
  const expectedBytes = [...original.bytes];
  const probe = makeStoreProbe();
  const group = {
    editGroupId: 'group-e', foreground: null, background: null, mode: 'normal',
    normal: { foreground: layer(), background: layer(), frameOpacity: 1 },
    overframe: { foreground: layer(), background: layer(), frameOpacity: 1 },
  };
  const fixture = makeCheckedFixture({
    byTile: [{ tileId: 'stable-tile', base: { artworkId: '105', attachmentId: original.id } }],
    byEdit: [group],
    tileGroups: { 'stable-tile': 'group-e' },
    originals: [original],
    storeOptions: probe.options,
  });
  const prepared = await prepareCheckedDocumentArt(
    fixture.candidate,
    fixture.frame,
    { operation: fixture.operation, signal: fixture.signal, isBound: fixture.isBound,
      hasStageCustody: fixture.hasStageCustody, acceptsBlank: fixture.acceptsBlank,
      storeOptions: fixture.storeOptions },
  );
  const { store, art } = prepared.bundle;
  const captured = art.captureCheckedProject(fixture.frame.rows);
  const lease = art.leaseCheckedArt(fixture.frame.rows);
  original.bytes.fill(0);
  assert.deepEqual([...store.bytes(original.id)], expectedBytes);
  const returnedBytes = store.bytes(original.id);
  const saveBytes = captured.originals.get(original.id);
  const leaseBytes = lease.originals().get(original.id);
  returnedBytes.fill(1);
  saveBytes.fill(2);
  leaseBytes.fill(3);
  assert.deepEqual([...store.bytes(original.id)], expectedBytes);
  assert.deepEqual([...store.originals([original.id]).get(original.id)], expectedBytes);
  assert.deepEqual(captured.record.byTile,
    [{ tileId: 'stable-tile', base: { artworkId: '105', attachmentId: original.id } }]);
  assert.deepEqual(lease.artForTile('stable-tile').foreground.attachmentId, original.id);
  const leasedModel = lease.modelForTile('stable-tile', { artworkUrl: 'legacy', artworkFallbackUrl: 'fallback' });
  assert.equal(leasedModel.artworkUrl, '');
  assert.equal(leasedModel.artworkFallbackUrl, '');
  assert.equal(leasedModel.art.foreground.attachmentId, original.id);
  assert.throws(() => prepared.transfer({}), (error) =>
    error instanceof ArtStateError && error.code === 'changed' &&
    error.details.reason === 'candidate-ownership');
  const transferred = prepared.transfer(fixture.operation);
  assert.strictEqual(transferred, prepared.bundle);
  assert.throws(() => prepared.transfer(fixture.operation), (error) =>
    error instanceof ArtStateError && error.code === 'changed' &&
    error.details.reason === 'candidate-ownership');
  assert.equal(prepared.discard(fixture.operation), false);
  transferred.art.release();
  assert.deepEqual(store.stats().holders, [{ label: 'checked-art', ids: [original.id] }]);
  assert.equal(lease.artForTile('stable-tile').foreground.attachmentId, original.id);
  lease.release();
  assert.deepEqual(store.stats(), { originals: 0, bytes: 0, holders: [] });
  assert.equal(probe.calls.created.length, 1);
  assert.deepEqual(probe.calls.revoked, probe.calls.created);
});

test('pre-return intake release failure is not retried until the same-candidate cleanup capability is called', async () => {
  const original = await makeOriginal([111, 112, 113]);
  const store = createArtStore();
  const oldHolder = store.holder('old-independent');
  oldHolder.add(original);
  const before = storeSnapshot(store, [original.id]);
  const actualCheckedHolder = store.checkedHolder.bind(store);
  const actualHolder = store.holder.bind(store);
  let intakeReleaseCalls = 0;
  let underlyingIntakeReleaseCalls = 0;
  let documentReleaseCalls = 0;
  let explicitRetryCalls = 0;
  const primaryReleaseFailure = new Error('controlled final intake-release failure');

  store.checkedHolder = (entries, options) => {
    const candidateIntake = actualCheckedHolder(entries, options);
    const releaseActualIntake = candidateIntake.release.bind(candidateIntake);
    return new Proxy(candidateIntake, {
      get(target, property, receiver) {
        if (property === 'release') {
          return () => {
            intakeReleaseCalls += 1;
            if (intakeReleaseCalls === 1) {
              throw primaryReleaseFailure;
            }
            underlyingIntakeReleaseCalls += 1;
            return releaseActualIntake();
          };
        }
        return Reflect.get(target, property, receiver);
      },
    });
  };
  store.holder = (label) => {
    const holder = actualHolder(label);
    if (label !== 'candidate-doc') return holder;
    return new Proxy(holder, {
      get(target, property, receiver) {
        if (property === 'release') {
          return () => {
            documentReleaseCalls += 1;
            return target.release();
          };
        }
        return Reflect.get(target, property, receiver);
      },
    });
  };

  let failure;
  try {
    documentArtFromRecord(
      store,
      { byTile: [{ tileId: 'candidate-tile', base: { artworkId: '106', attachmentId: original.id } }], byEdit: [] },
      new Map([[original.id, original]]),
      { label: 'candidate-doc' },
    );
    assert.fail('expected controlled intake finalization failure');
  } catch (error) {
    failure = error;
  }
  assert.ok(failure instanceof AggregateError);
  assert.equal(failure.errors.length, 1);
  assert.strictEqual(failure.errors[0], primaryReleaseFailure);
  assert.equal(typeof failure.retryCleanup, 'function');
  assert.equal(intakeReleaseCalls, 1);
  assert.equal(underlyingIntakeReleaseCalls, 0);
  assert.equal(documentReleaseCalls, 1);
  assert.deepEqual(storeSnapshot(store, [original.id]), {
    stats: {
      originals: 1,
      bytes: original.byteLength,
      holders: [
        { label: 'old-independent', ids: [original.id] },
        { label: 'candidate-doc:restore', ids: [original.id] },
      ],
    },
    entries: [{ id: original.id, row: {
      id: original.id, mime: original.mime, byteLength: original.byteLength,
      widthPx: original.widthPx, heightPx: original.heightPx,
    }, bytes: [...original.bytes] }],
  });

  explicitRetryCalls += 1;
  assert.equal(failure.retryCleanup(), true);
  assert.equal(explicitRetryCalls, 1);
  assert.equal(intakeReleaseCalls, 2);
  assert.equal(underlyingIntakeReleaseCalls, 1);
  assert.equal(documentReleaseCalls, 1);
  assert.equal(failure.retryCleanup(), false);
  assert.deepEqual(storeSnapshot(store, [original.id]), before);
  oldHolder.release();
});

test('ordinary intake maps typed conflict and malformed admission errors to blocked failures while preserving last good and stale semantics', async () => {
  const good = await makeOriginal([121, 122, 123]);
  const retryOriginal = await makeOriginal([124, 125, 126]);
  const exceptionalNew = await makeOriginal([127, 128, 129]);
  const probe = makeStoreProbe();
  const store = createArtStore(probe.options);
  const oldIndependent = store.holder('old-independent-editor');
  oldIndependent.add(good);
  const actualHolder = store.holder.bind(store);
  const setFailure = new Error('controlled role set failure before old-ID drop');
  const dropFailure = new Error('controlled new-ID drop failure before effect');
  let failExceptionalSet = false;
  let failExceptionalDrop = false;
  let exceptionalSetCalls = 0;
  let exceptionalDropCalls = 0;
  let exceptionalOldDropCalls = 0;
  store.holder = (label) => {
    const holder = actualHolder(label);
    if (!label.endsWith(':exceptional')) return holder;
    return new Proxy(holder, {
      get(target, property, receiver) {
        if (property === 'set') {
          return (ids) => {
            if (ids.length === 1 && ids[0] === exceptionalNew.id) {
              exceptionalSetCalls += 1;
              if (failExceptionalSet) {
                failExceptionalSet = false;
                throw setFailure;
              }
            }
            return target.set(ids);
          };
        }
        if (property === 'drop') {
          return (id) => {
            if (id === exceptionalNew.id) {
              exceptionalDropCalls += 1;
              if (failExceptionalDrop) {
                failExceptionalDrop = false;
                throw dropFailure;
              }
            }
            if (id === good.id) exceptionalOldDropCalls += 1;
            return target.drop(id);
          };
        }
        return Reflect.get(target, property, receiver);
      },
    });
  };
  let changes = 0;
  const intake = createArtIntake(store, { onChange: () => { changes += 1; } });

  const initial = await intake.request('foreground', async () => good);
  assert.equal(initial.status, 'ready');
  assert.equal(intake.held('foreground'), good.id);
  let replacement = { ...good, bytes: Uint8Array.from([121, 122, 124]) };
  const conflictLoad = async () => replacement;
  const conflict = await intake.request('foreground', conflictLoad);
  assert.equal(conflict.status, 'failed');
  assert.ok(conflict.error instanceof ArtStoreError);
  assert.equal(conflict.error.code, 'conflicting-original');
  assert.strictEqual(intake.failure('foreground'), conflict.error);
  assert.equal(intake.blocked(), 'failed');
  assert.equal(intake.held('foreground'), good.id);
  assert.deepEqual([...store.bytes(good.id)], [...good.bytes]);
  assert.equal(oldIndependent.has(good.id), true);
  assert.deepEqual(probe.calls.created, []);
  assert.equal(changes, 4);

  replacement = retryOriginal;
  const retried = await intake.retry('foreground');
  assert.equal(retried.status, 'ready');
  assert.equal(retried.source.id, retryOriginal.id);
  assert.equal(intake.failure('foreground'), null);
  assert.equal(intake.blocked(), null);
  assert.equal(intake.held('foreground'), retryOriginal.id);
  assert.equal(oldIndependent.has(good.id), true);
  assert.equal(changes, 6);

  const malformed = await intake.request('background', async () => ({
    id: 'sha256:bad-source', mime: 'image/png', byteLength: 3,
    widthPx: 3, heightPx: 2, bytes: [7, 8, 9],
  }));
  assert.equal(malformed.status, 'failed');
  assert.ok(malformed.error instanceof TypeError);
  assert.strictEqual(intake.failure('background'), malformed.error);
  assert.equal(intake.blocked(), 'failed');
  assert.equal(intake.held('background'), null);
  assert.equal(changes, 8);
  intake.reset('background');
  assert.equal(intake.failure('background'), null);
  assert.equal(intake.blocked(), null);
  assert.equal(changes, 9);

  let finishStale;
  const stale = intake.request('background', () => new Promise((resolve) => { finishStale = resolve; }));
  intake.cancel('background');
  finishStale(good);
  assert.equal((await stale).status, 'stale');
  assert.equal(intake.held('background'), null);
  assert.equal(intake.failure('background'), null);
  assert.equal(intake.blocked(), null);
  assert.equal(changes, 11);

  const exceptionalInitial = await intake.request('exceptional', async () => good);
  assert.equal(exceptionalInitial.status, 'ready');
  assert.equal(intake.held('exceptional'), good.id);
  failExceptionalSet = true;
  failExceptionalDrop = true;
  const exceptional = await intake.request('exceptional', async () => exceptionalNew);
  assert.equal(exceptional.status, 'failed');
  assert.ok(exceptional.error instanceof AggregateError);
  assert.deepEqual(exceptional.error.errors, [setFailure, dropFailure]);
  assert.equal(typeof exceptional.error.retryCleanup, 'function');
  assert.strictEqual(intake.failure('exceptional'), exceptional.error);
  assert.equal(intake.held('exceptional'), good.id);
  assert.equal(intake.blocked(), 'failed');
  assert.equal(exceptionalSetCalls, 1);
  assert.equal(exceptionalDropCalls, 1);
  assert.equal(exceptionalOldDropCalls, 0);
  const exceptionalRoleLabel = store.stats().holders.find(({ label }) => label.endsWith(':exceptional')).label;
  assert.deepEqual(store.stats().holders.find(({ label }) => label === exceptionalRoleLabel).ids,
    [good.id, exceptionalNew.id]);
  intake.cancel('exceptional');
  assert.equal(intake.held('exceptional'), good.id);
  assert.strictEqual(intake.failure('exceptional'), exceptional.error);
  assert.equal(intake.blocked(), 'failed');
  let blockedLoadCalls = 0;
  const blockedRequest = await intake.request('exceptional', async () => {
    blockedLoadCalls += 1;
    return exceptionalNew;
  });
  assert.equal(blockedRequest.status, 'failed');
  assert.strictEqual(blockedRequest.error, exceptional.error);
  assert.equal(blockedLoadCalls, 0);
  assert.equal(exceptionalDropCalls, 1);
  assert.equal(exceptionalOldDropCalls, 0);
  assert.equal(exceptional.error.retryCleanup(), true);
  assert.equal(exceptionalDropCalls, 2);
  assert.equal(exceptionalOldDropCalls, 0);
  assert.deepEqual(store.stats().holders.find(({ label }) => label === exceptionalRoleLabel).ids, [good.id]);
  assert.equal(intake.held('exceptional'), good.id);
  assert.equal(intake.blocked(), 'failed');
  intake.reset('exceptional');
  assert.equal(intake.held('exceptional'), null);
  assert.equal(intake.failure('exceptional'), null);
  assert.equal(intake.blocked(), null);
  assert.equal(exceptionalOldDropCalls, 0);
  assert.deepEqual(store.stats().holders.find(({ label }) => label === exceptionalRoleLabel).ids, []);
  assert.equal(changes, 17);
  intake.close();
  assert.equal(oldIndependent.has(good.id), true);
  oldIndependent.release();
});

test('converted editor checks visit every receipt within one synchronous sweep and expire even on refusal', async (t) => {
  const decode = Object.getOwnPropertyDescriptor(globalThis, 'createImageBitmap');
  t.after(() => {
    if (decode) Object.defineProperty(globalThis, 'createImageBitmap', decode);
    else delete globalThis.createImageBitmap;
  });
  globalThis.createImageBitmap = async () => ({ width: 1, height: 1, close() {} });
  const { bytes, ...attachment } = await makeOriginal(
    [0xff, 0xd8, 0xff, 0xc0, 0, 11, 8, 0, 1, 0, 1, 1, 1, 17, 0, 0xff, 0xd9],
    { mime: 'image/jpeg', widthPx: 1, heightPx: 1 });
  Object.freeze(attachment);
  const { doc } = appendTiles(createDeck(), ['101', '102'].map((id) => ({
    section: 'main', kind: 'catalog', qty: 1, canonicalId: id, artworkId: id,
  })), sequentialIds());
  const tiles = tilesOf(doc);
  const controller = new AbortController();
  const operation = {};
  const visits = new Map();
  let finalChecks = 0;
  let stale = null;
  const prepared = await prepareLiveDocumentArt(doc, {
    operation, signal: controller.signal, groupOf: () => defaultGroupImages(),
    isCurrent(owner, token, signal, sweep) {
      if (sweep) {
        assert.equal(sweep.active, true);
        if (!visits.has(sweep)) visits.set(sweep, []);
      } else if (visits.size) {
        assert.equal([...visits.keys()].at(-1).active, false);
        finalChecks++;
      }
      return owner === doc && token === operation && signal === controller.signal;
    },
    baseOf({ tileId, editGroupId, canonicalId, artworkId, copyIds }) {
      const address = 'https://example.invalid/' + artworkId;
      const cardJson = { card_images: [{ id: artworkId, image_url_cropped: address }] };
      return { kind: 'catalog', cardJson, artworkId, address, selectedId: artworkId,
        converted: Object.freeze({
          provenance: CONVERTED_CATALOG_PROVENANCE, doc, operation, signal: controller.signal,
          tileId, editGroupId, canonicalId, artworkId, copyIds, address, attachment,
          copyBytes: () => bytes.slice(),
          isCurrent(sweep) {
            if (sweep) visits.get(sweep).push(tileId);
            return stale !== tileId;
          },
        }) };
    },
  });
  const publication = prepared.transfer(operation);
  t.after(() => publication.release());
  const open = () => publication.editorSource(tiles[0].tileId, tiles[0].editGroupId, {
    convertedPlacement: { attachment, isCurrent: () => true },
  });
  assert.equal(visits.size, 0);
  open();
  assert.ok(visits.size > 0);
  assert.equal(finalChecks, visits.size);
  for (const [sweep, ids] of visits) {
    assert.equal(sweep.active, false);
    assert.deepEqual(ids, tiles.map((tile) => tile.tileId));
  }
  visits.clear();
  publication.capture();
  assert.equal(visits.size, 0);
  stale = tiles[1].tileId;
  assert.throws(open, { code: 'changed' });
  assert.equal(visits.size, 1);
  assert.equal([...visits.keys()][0].active, false);
  stale = null;
  controller.abort();
  assert.throws(open, { code: 'cancelled' });
});
