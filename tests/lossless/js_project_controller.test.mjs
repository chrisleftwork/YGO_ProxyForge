// P13 project controller with inline project data and injected host operations.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';

import { archiveParts, openArchive, ProjectError } from '../../js/project/archive.js';
import { createProjectController } from '../../js/project/controller.js';
import {
  DEFAULT_SETTINGS,
  PROJECT_FORMAT,
  SETTINGS_SLOT_VERSION,
  SLOTS,
  buildManifest,
  checkDocument,
  checkOpenDocument,
  readDeclaration,
  settingsDataOf,
  validateManifest,
} from '../../js/project/bindings.js';

function manifestEnvelope(version, settingsVersion = version === 2 ? SETTINGS_SLOT_VERSION : 1) {
  return {
    format: PROJECT_FORMAT,
    version,
    records: Object.fromEntries(SLOTS.map((slot) => [slot, {
      v: slot === 'settings' ? settingsVersion : 1,
      data: {},
    }])),
    attachments: [],
    requires: [],
  };
}

function emptyRecords() {
  return {
    deck: { version: 1, copies: [], editGroups: [] },
    selection: { formatId: null, banlistId: null, snapshot: null, byTile: [] },
    quality: { assetMode: 'standard' },
    composition: { byEdit: [] },
    text: { globalMode: 'none', byEdit: [] },
    images: { byTile: [], byEdit: [] },
    typography: { globalEdition: { choice: 'none', custom: '' }, byEdit: [] },
    settings: JSON.parse(JSON.stringify(DEFAULT_SETTINGS)),
  };
}

function legacySourcedCustomParts() {
  const tileId = 'tile-custom-1';
  const editGroupId = 'group-custom-1';
  const copyId = 'copy-custom-1';
  const inherited = () => ({ choice: 'inherit', custom: '' });
  const records = emptyRecords();
  records.deck = {
    version: 1,
    copies: [{
      copyId, section: 'main', tileId, editGroupId, artLinkId: null, kind: 'custom',
      rawPasscode: null, canonicalId: null, artworkId: null, sourceId: '89631139',
    }],
    editGroups: [{ editGroupId, sharingKey: null, generator: {
      type: 'Effect', race: 'Warrior', typeline: null, customType: null,
    } }],
  };
  records.composition.byEdit = [{ editGroupId }];
  records.text.byEdit = [{ editGroupId }];
  records.images.byTile = [{ tileId, base: null }];
  records.images.byEdit = [{ editGroupId }];
  records.typography.byEdit = [{ editGroupId }];
  records.settings.byTile = [{ tileId, setNumber: null }]; // v1 has no independently retained original fact
  records.settings.byEdit = [{
    editGroupId, setCode: inherited(), passcode: inherited(), watermarkText: inherited(),
  }];
  const manifest = {
    ...manifestEnvelope(1),
    records: Object.fromEntries(SLOTS.map((slot) => [slot, { v: 1, data: records[slot] }])),
  };
  return validateManifest(manifest);
}

function currentSourcedCustomRecords({ original, imageBase = null }) {
  const tileId = 'tile-custom-1';
  const editGroupId = 'group-custom-1';
  const copyId = 'copy-custom-1';
  const inherited = () => ({ choice: 'inherit', custom: '' });
  const records = emptyRecords();
  records.deck = {
    version: 1,
    copies: [{
      copyId, section: 'main', tileId, editGroupId, artLinkId: null, kind: 'custom',
      rawPasscode: null, canonicalId: null, artworkId: null, sourceId: '89631139',
    }],
    editGroups: [{ editGroupId, sharingKey: null, generator: {
      type: 'Effect', race: 'Warrior', typeline: null, customType: null,
    } }],
  };
  records.composition.byEdit = [{ editGroupId }];
  records.text.byEdit = [{ editGroupId }];
  records.images.byTile = [{ tileId, base: imageBase }];
  records.images.byEdit = [{ editGroupId }];
  records.typography.byEdit = [{ editGroupId }];
  records.settings.byTile = [{ tileId, setNumber: null, sourcePrintedOriginal: original }];
  records.settings.byEdit = [{
    editGroupId, setCode: inherited(), passcode: inherited(), watermarkText: inherited(),
  }];
  return records;
}

function projectFile(records, attachments = [], images = []) {
  const manifest = buildManifest({ records, attachments, requires: [] });
  return new Blob(archiveParts({ manifest, images }), { type: 'application/octet-stream' });
}

function emptyProjectFile() {
  const manifest = buildManifest({ records: emptyRecords(), attachments: [], requires: [] });
  return new Blob(archiveParts({ manifest, images: [] }), { type: 'application/octet-stream' });
}

function onePixelPng() {
  return Uint8Array.from(Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADUlEQVR4nGP4z8AAAAMBAQDJ/pLvAAAAAElFTkSuQmCC',
    'base64',
  ));
}

function fixture(overrides = {}) {
  const calls = {
    commitDrafts: 0,
    capture: 0,
    download: 0,
    prepare: 0,
    install: 0,
    discard: 0,
    fileRead: 0,
    fileReadPaths: [],
    status: [],
    dialogs: [],
    focus: 0,
    returnFocus: 0,
  };
  const live = { instance: {}, revision: 1 };
  const host = {
    t: (key) => key,
    live: () => ({ instance: live.instance, revision: live.revision }),
    pending: () => [],
    commitDrafts: () => { calls.commitDrafts++; return { ok: true }; },
    capture: () => { calls.capture++; throw new Error('unexpected capture'); },
    env: { readFile: async (path) => { calls.fileRead++; calls.fileReadPaths.push(path); throw new Error('unexpected read'); } },
    prepare: async () => { calls.prepare++; return {}; },
    install: () => { calls.install++; },
    discard: () => { calls.discard++; },
    download: () => { calls.download++; },
    labelOf: () => 'Main 1',
    reveal: () => {},
    restoredHeading: () => null,
    ...overrides.host,
  };
  const ui = {
    status: (text, options) => calls.status.push({ text, options }),
    busy: () => {},
    idle: () => {},
    dialog: async (options) => { calls.dialogs.push(options); return 'cancel'; },
    focus: () => { calls.focus++; },
    returnFocus: () => { calls.returnFocus++; },
    ...overrides.ui,
  };
  return { calls, live, host, ui, controller: createProjectController(host, { ui }) };
}

function validators() {
  return Object.fromEntries(['composition', 'images', 'text', 'typography']
    .map((slot) => [slot, () => []]));
}

function materialFixture({ declarationVersion = 'font-fixture-v1', declarationPath = 'assets/test-font.bin',
  declarationHash = null, actualBytes = Uint8Array.of(0x50, 0x46, 0x2d, 0x31) } = {}) {
  const bytes = Uint8Array.of(0x50, 0x46, 0x2d, 0x31);
  const sha256 = createHash('sha256').update(bytes).digest('hex');
  const expected = { kind: 'font', id: 'fixture-font', version: 'font-fixture-v1',
    path: 'assets/test-font.bin', sha256 };
  const records = currentSourcedCustomRecords({
    original: { state: 'digits', digits: '0089631139' },
  });
  const parts = validateManifest(buildManifest({
    records,
    attachments: [],
    requires: [{ kind: expected.kind, id: expected.id, version: expected.version }],
  }));
  const declaration = readDeclaration({ version: 1, resources: [{
    kind: expected.kind,
    id: expected.id,
    version: declarationVersion,
    files: [{ path: declarationPath, sha256: declarationHash || sha256 }],
  }] });
  const reads = [];
  const context = {
    validators: validators(),
    declaration,
    readFile: async (path) => { reads.push(path); return actualBytes.slice(); },
    assetRequirements: (checkedRecords, owners) => {
      assert.deepEqual(owners.tileOrder, ['tile-custom-1']);
      assert.equal(checkedRecords.settings.byTile[0].sourcePrintedOriginal.digits, '0089631139');
      return [{
        kind: expected.kind,
        id: expected.id,
        version: expected.version,
        files: [{ path: expected.path, sha256: expected.sha256 }],
      }];
    },
  };
  return { parts, context, expected, bytes, reads, sha256 };
}

test('the only accepted envelope tuples are v1/settings-v1 and v2/settings-v2', () => {
  assert.equal(validateManifest(manifestEnvelope(1)).version, 1);
  assert.equal(validateManifest(manifestEnvelope(2)).version, 2);
  assert.throws(() => validateManifest(manifestEnvelope(1, 2)), (error) =>
    error instanceof ProjectError && error.code === 'slot-version' && error.details.slot === 'settings');
  assert.throws(() => validateManifest(manifestEnvelope(2, 1)), (error) =>
    error instanceof ProjectError && error.code === 'slot-version' && error.details.slot === 'settings');
});

test('settings capture preserves each tile original fact, including explicit known absence', () => {
  const doc = { copies: [
    { tileId: 'tile-a', editGroupId: 'group-a' },
    { tileId: 'tile-b', editGroupId: 'group-b' },
  ] };
  const result = settingsDataOf({}, {
    doc,
    setNumberOf: () => null,
    sourcePrintedOriginalOf: (tileId) => tileId === 'tile-a'
      ? { state: 'digits', digits: '0089631139' }
      : { state: 'absent' },
  });
  assert.deepEqual(result.byTile, [
    { tileId: 'tile-a', setNumber: null, sourcePrintedOriginal: { state: 'digits', digits: '0089631139' } },
    { tileId: 'tile-b', setNumber: null, sourcePrintedOriginal: { state: 'absent' } },
  ]);
});

test('ambiguous sourced-v1 custom refuses before resource planning or migration', async () => {
  const parts = legacySourcedCustomParts();
  let resourcePlans = 0;
  const validators = Object.fromEntries(['composition', 'images', 'text', 'typography']
    .map((slot) => [slot, () => []]));
  await assert.rejects(checkOpenDocument(parts, {
    validators,
    declaration: null,
    readFile: async () => { throw new Error('no installed read expected'); },
    assetRequirements: () => { resourcePlans++; return []; },
  }), (error) => error instanceof ProjectError && error.code === 'slot' &&
    error.details.slot === 'settings' && error.details.reason === 'legacy-original-unavailable' &&
    error.details.tileId === 'tile-custom-1' && error.details.editGroupId === 'group-custom-1');
  assert.equal(resourcePlans, 0, 'refusal precedes derived resource planning');
});

test('a missing v2 original fact refuses before resource planning', async () => {
  const records = currentSourcedCustomRecords({ original: { state: 'unknown' } });
  const parts = validateManifest(buildManifest({ records, attachments: [], requires: [] }));
  let resourcePlans = 0;
  const validators = Object.fromEntries(['composition', 'images', 'text', 'typography']
    .map((slot) => [slot, () => []]));
  await assert.rejects(checkOpenDocument(parts, {
    validators,
    declaration: null,
    readFile: async () => { throw new Error('no installed read expected'); },
    assetRequirements: () => { resourcePlans++; return []; },
  }), (error) => error instanceof ProjectError && error.code === 'slot' &&
    error.details.slot === 'settings' && error.details.reason === 'original-unavailable' &&
    error.details.tileId === 'tile-custom-1');
  assert.equal(resourcePlans, 0);
});

test('checked material identity returns verified bytes only as isolated copies', async () => {
  const f = materialFixture();
  const { checked } = await checkOpenDocument(f.parts, f.context);
  assert.deepEqual(checked.verifiedMaterials.entries, [f.expected]);
  assert.deepEqual(f.reads, [f.expected.path], 'only the exact pinned local path is read');

  const first = checked.verifiedMaterials.copyBytes(f.expected);
  assert.deepEqual(first, f.bytes);
  first.fill(0);
  assert.deepEqual(checked.verifiedMaterials.copyBytes(f.expected), f.bytes,
    'mutating a returned copy cannot change the retained verified snapshot');

  for (const changed of [
    { ...f.expected, version: 'other-version' },
    { ...f.expected, path: 'assets/other-font.bin' },
    { ...f.expected, sha256: '0'.repeat(64) },
  ]) {
    assert.throws(() => checked.verifiedMaterials.copyBytes(changed), (error) =>
      error instanceof ProjectError && error.code === 'requires' && error.details.reason === 'material-identity');
  }
});

test('installed material version, path, declaration digest, and actual bytes must all match independently', async () => {
  const failures = [
    [materialFixture({ declarationVersion: 'font-fixture-other' }), 'version'],
    [materialFixture({ declarationPath: 'assets/other-font.bin' }), 'inconsistent'],
    [materialFixture({ declarationHash: '0'.repeat(64) }), 'hash'],
    [materialFixture({ actualBytes: Uint8Array.of(0x50, 0x46, 0x2d, 0x32) }), 'hash'],
  ];
  for (const [f, reason] of failures) {
    await assert.rejects(checkOpenDocument(f.parts, f.context), (error) =>
      error instanceof ProjectError && error.code === 'requires' && error.details.reason === reason);
  }
});

test('Open verifies and upgrades artwork trims and Save writes the current material profile', async () => {
  const root = new URL('../../', import.meta.url);
  const raw = await readFile(new URL('assets/runtime-resources.json', root));
  const declaration = readDeclaration(JSON.parse(raw));
  const records = currentSourcedCustomRecords({ original: { state: 'digits', digits: '0089631139' } });
  const ids = ['border:foil', 'border:platinum', 'border:artwork-foil', 'border:artwork-platinum'];
  const plan = ids.map((id) => ({ kind: 'render', id }));
  const requires = plan.map(({ kind, id }) => ({ kind, id, version: declaration.get(`${kind}\0${id}`).version }));
  const savedBeforeTrim = requires.slice(0, 2);
  const installedReader = async (path) => Uint8Array.from(await readFile(new URL(path, root)));
  const context = {
    declaration,
    declarationSha256: createHash('sha256').update(raw).digest('hex'),
    readFile: installedReader,
    validators: validators(),
    assetRequirements: () => plan,
  };
  const open = async (listed, ctx = context, assetMode = 'standard') => {
    const manifest = buildManifest({ records: { ...records, quality: { assetMode } }, attachments: [], requires: listed });
    const archive = await openArchive(new Blob(archiveParts({ manifest, images: [] })));
    return checkOpenDocument(validateManifest(archive.manifest), ctx);
  };
  const restored = await open(savedBeforeTrim);
  assert.deepEqual(restored.checked.requires.map((item) => ({ ...item })), savedBeforeTrim);
  assert.deepEqual(restored.checked.installedAppearances, requires.slice(2));
  for (const id of ids) {
    const identity = restored.checked.verifiedMaterials.imageEntries.find((entry) => entry.id === id);
    assert.ok(identity, id);
    assert.equal(identity.sha256, createHash('sha256').update(await installedReader(identity.path)).digest('hex'));
  }

  const manifest = buildManifest({ records, attachments: [], requires: savedBeforeTrim });
  const file = new Blob(archiveParts({ manifest, images: [] }));
  const reads = [];
  let installed = null;
  const f = fixture({
    host: {
      env: {
        validators: context.validators,
        assetRequirements: context.assetRequirements,
        readFile: (path) => {
          reads.push(path);
          return installedReader(path);
        },
      },
      prepare: async (candidate) => {
        const { installedAppearances, verifiedMaterials } = candidate.checked;
        assert.deepEqual(installedAppearances, requires.slice(2));
        for (const { id } of installedAppearances) {
          const identity = verifiedMaterials.imageEntries.find((entry) => entry.id === id);
          assert.deepEqual(verifiedMaterials.copyBytes(identity), await installedReader(identity.path));
        }
        return candidate;
      },
      install: (candidate) => { installed = candidate; },
    },
    ui: { dialog: async () => 'replace' },
  });
  assert.equal(await f.controller.open(file), true);
  assert.deepEqual(installed.checked.installedAppearances, requires.slice(2));
  assert.equal(reads.filter((path) => path === 'assets/runtime-resources.json').length, 1);

  const saved = await checkDocument({ ...restored.parts, requires: null }, { ...context, mode: 'save' });
  assert.deepEqual(saved.requires, requires.toSorted((a, b) => a.id.localeCompare(b.id)));
  assert.equal((await open(saved.requires)).checked.installedAppearances, undefined);

  const firstTrim = requires.map((item) => item.id.startsWith('border:artwork-')
    ? { ...item, version: 'artwork-trims-c6e7c8fa6709' } : item);
  const upgraded = await open(firstTrim);
  assert.deepEqual(upgraded.checked.requires.map((item) => ({ ...item })), firstTrim);
  assert.deepEqual(upgraded.checked.installedAppearances, requires.slice(2));
  assert.deepEqual((await checkDocument({ ...upgraded.parts, requires: null }, { ...context, mode: 'save' })).requires,
    saved.requires);

  const hiFi = await open(savedBeforeTrim, context, 'lossless');
  const trimReads = hiFi.checked.verifiedMaterials.restore.sourceReads.filter(({ assetId }) => ids.slice(2).includes(assetId));
  assert.deepEqual(trimReads.map(({ assetId, variant, reason }) => [assetId, variant, reason]),
    ids.slice(2).map((id) => [id, 'shared', null]));

  const rejection = (reason) => (error) => error instanceof ProjectError && error.code === 'requires' &&
    error.details.reason === reason;
  await assert.rejects(open(savedBeforeTrim.slice(1)), rejection('missing-triple'));
  await assert.rejects(open(requires.slice(0, 3)), rejection('missing-triple'));
  await assert.rejects(open(firstTrim, { ...context, declarationSha256: '0'.repeat(64) }), rejection('inconsistent'));
  await assert.rejects(open(firstTrim, { ...context, readFile: (path) => path.startsWith('assets/artwork trims/')
    ? Uint8Array.of(17) : installedReader(path) }), rejection('hash'));
  await assert.rejects(open(savedBeforeTrim, { ...context, declarationSha256: '0'.repeat(64) }), rejection('missing-triple'));
  await assert.rejects(open(savedBeforeTrim, { ...context, readFile: (path) => path.startsWith('assets/artwork trims/')
    ? Uint8Array.of(17) : installedReader(path) }), rejection('hash'));
});

test('Open supplies the shared name box of an older styled frame and retains exact material checks', async () => {
  const root = new URL('../../', import.meta.url);
  const raw = await readFile(new URL('assets/runtime-resources.json', root));
  const declaration = readDeclaration(JSON.parse(raw));
  const records = currentSourcedCustomRecords({ original: { state: 'digits', digits: '0089631139' } });
  const ids = ['frame:style/zarc/monster', 'frame:background/zarc'];
  const plan = ids.map((id) => ({ kind: 'frame', id }));
  const requirements = plan.map(({ kind, id }) => ({ kind, id, version: declaration.get(`${kind}\0${id}`).version }));
  const [style, nameBox] = requirements;
  const readInstalled = async (path) => Uint8Array.from(await readFile(new URL(path, root)));
  const context = {
    declaration, declarationSha256: createHash('sha256').update(raw).digest('hex'),
    readFile: readInstalled, validators: validators(), assetRequirements: () => plan,
  };
  const manifest = (document, requires) => buildManifest({ records: document, attachments: [], requires });
  const open = (requires, ctx = context, document = records) => checkOpenDocument(validateManifest(
    manifest(document, requires)), ctx);

  const restored = await open([style], context, { ...records, quality: { assetMode: 'lossless' } });
  assert.deepEqual(restored.checked.installedAppearances, [nameBox]);
  assert.deepEqual(restored.parts.requires, [style]);
  const restoredPanel = restored.checked.verifiedMaterials.imageEntries.find(({ id }) => id === nameBox.id);
  assert.equal(restoredPanel.version, nameBox.version);
  assert.equal(restoredPanel.sha256, createHash('sha256').update(await readInstalled(restoredPanel.path)).digest('hex'));
  const panelReads = restored.checked.verifiedMaterials.restore.sourceReads.filter(({ assetId }) => assetId === nameBox.id);
  assert.deepEqual(panelReads.map(({ variant, reason }) => [variant, reason]), [['shared', null]]);

  const saved = await checkDocument({ ...restored.parts, requires: null }, { ...context, mode: 'save' });
  assert.deepEqual(saved.requires, [nameBox, style]);
  assert.equal((await open(saved.requires)).checked.installedAppearances, undefined);

  const { controller } = fixture({
    host: {
      env: { validators: context.validators, assetRequirements: context.assetRequirements, readFile: readInstalled },
      prepare: async (candidate) => {
        const { installedAppearances, verifiedMaterials } = candidate.checked;
        assert.deepEqual(installedAppearances, [nameBox]);
        const panel = verifiedMaterials.imageEntries.find(({ id }) => id === nameBox.id);
        assert.deepEqual(verifiedMaterials.copyBytes(panel), await readInstalled(panel.path));
        return candidate;
      },
    },
    ui: { dialog: async () => 'replace' },
  });
  assert.equal(await controller.open(new Blob(archiveParts({ manifest: manifest(records, [style]), images: [] }))), true);

  const rejects = (reason) => (error) => error instanceof ProjectError && error.code === 'requires' &&
    error.details.reason === reason;
  await assert.rejects(open([], context), rejects('missing-triple'));
  await assert.rejects(open([style], { ...context, declarationSha256: '0'.repeat(64) }), rejects('missing-triple'));
  await assert.rejects(open([style], { ...context, readFile: (path) => path === restoredPanel.path
    ? Uint8Array.of(17) : readInstalled(path) }), rejects('hash'));
});

test('Save clears its artwork pending notice and a fresh click downloads after settlement', async () => {
  let pending = 'cardArtworkLabel';
  let status = null;
  const f = fixture({
    host: {
      t: (key, params) => params?.operation ? key + ': ' + params.operation : key,
      artworkPending: () => pending === 'cardArtworkLabel',
      pending: () => pending ? [pending] : [],
      env: { validators: {}, assetRequirements: () => [] },
      capture: () => {
        f.calls.capture++;
        return {
          instance: f.live.instance,
          revision: f.live.revision,
          deck: { version: 1, copies: [], editGroups: {} },
          generatorOf: () => null,
          sourceIdOf: () => null,
          records: emptyRecords(),
          originals: new Map(),
        };
      },
    },
    ui: {
      status: (text) => { status = { text }; },
      temporaryStatus: (text) => {
        const notice = { text };
        status = notice;
        return () => { if (status === notice) status = null; };
      },
    },
  });

  assert.equal(await f.controller.save(), false);
  assert.equal(status.text, 'projectPending: cardArtworkLabel');
  assert.equal(f.calls.capture, 0);
  f.controller.refreshArtworkPending();
  assert.equal(status.text, 'projectPending: cardArtworkLabel');

  pending = null;
  f.controller.refreshArtworkPending();
  assert.equal(status, null);
  assert.equal(f.calls.download, 0);
  assert.equal(await f.controller.save(), true);
  assert.equal(f.calls.download, 1);

  pending = 'cardArtworkLabel';
  assert.equal(await f.controller.save(), false);
  pending = 'busyChangingLanguage';
  assert.equal(await f.controller.save(), false);
  f.controller.refreshArtworkPending();
  assert.equal(status.text, 'projectPending: busyChangingLanguage');
});

test('Save waits for checked artwork, then downloads once under the name from the initial click', async () => {
  const attempt = {};
  let finishChecking;
  let checking = true;
  let projectName = 'First Deck';
  const phases = [];
  const downloads = [];
  const f = fixture({
    host: {
      projectName: () => projectName,
      savePreparation: () => checking ? {
        attempt,
        settle: () => new Promise((resolve) => {
          finishChecking = () => { checking = false; resolve(); };
        }),
      } : null,
      pending: (options) => checking && options?.settlingArtwork !== attempt ? ['cardArtworkLabel'] : [],
      env: { validators: {}, assetRequirements: () => [] },
      capture: () => {
        assert.equal(checking, false);
        return {
          instance: f.live.instance,
          revision: f.live.revision,
          deck: { version: 1, copies: [], editGroups: {} },
          generatorOf: () => null,
          sourceIdOf: () => null,
          records: emptyRecords(),
          originals: new Map(),
        };
      },
      download: (_archive, name) => downloads.push(name),
    },
    ui: { busy: (phase) => phases.push(phase) },
  });

  const saved = f.controller.save();
  assert.deepEqual(phases, ['projectCheckingArtwork']);
  assert.deepEqual(downloads, []);
  projectName = 'Later Draft';
  assert.equal(await f.controller.save(), false);
  assert.equal(f.calls.status.length, 0, 'duplicate Save keeps the checking status');
  // Preparation may legitimately publish a new readiness revision.
  f.live.revision++;
  finishChecking();
  assert.equal(await saved, true);
  assert.deepEqual(phases, ['projectCheckingArtwork', 'projectBusySaving']);
  assert.deepEqual(downloads, ['First Deck.pfproject']);
});

test('Cancel or an invalidated artwork preparation never proceeds to project capture', async () => {
  for (const result of ['cancelled', 'changed']) {
    const attempt = {};
    let rejectPreparation;
    const f = fixture({
      host: {
        savePreparation: () => ({
          attempt,
          settle: (signal) => new Promise((_, reject) => {
            rejectPreparation = () => reject(new ProjectError(result));
            signal.addEventListener('abort', rejectPreparation, { once: true });
          }),
        }),
        pending: (options) => options?.settlingArtwork === attempt ? [] : ['cardArtworkLabel'],
      },
    });
    const saving = f.controller.save();
    if (result === 'cancelled') f.controller.cancel();
    else rejectPreparation();
    assert.equal(await saving, false);
    assert.equal(f.calls.capture, 0);
    assert.equal(f.calls.download, 0);
    assert.equal(f.controller.busy(), false);
    assert.equal(f.calls.status.at(-1).text, result === 'cancelled' ? 'projectSaveCancelled' : 'projectChanged');
  }
});

test('Save refuses an invalid quantity draft before capture or download and focuses its guarded target', async () => {
  let focused = 0;
  const f = fixture({ host: {
    commitDrafts: () => { f.calls.commitDrafts++; return { ok: false, focus: { focus: () => { focused++; return true; } } }; },
  } });
  assert.equal(await f.controller.save(), false);
  assert.equal(f.calls.commitDrafts, 1);
  assert.equal(f.calls.capture, 0);
  assert.equal(f.calls.download, 0);
  assert.equal(focused, 1);
  assert.equal(f.calls.returnFocus, 0, 'invalid Save does not invoke the raw return-focus fallback');
  assert.ok(f.calls.status.some((row) => row.text === 'projectDraftInvalid'));
});

test('Open validates quantity drafts before reading the chosen file or preparing a replacement', async () => {
  let focused = 0;
  const f = fixture({ host: {
    commitDrafts: () => { f.calls.commitDrafts++; return { ok: false, focus: { focus: () => { focused++; return true; } } }; },
  } });
  const blob = emptyProjectFile();
  let sizeReads = 0;
  let sliceReads = 0;
  const file = {
    name: 'incoming.pfproject',
    get size() { sizeReads++; return blob.size; },
    slice(start, end) { sliceReads++; return blob.slice(start, end); },
  };
  assert.equal(await f.controller.open(file), false);
  assert.equal(f.calls.commitDrafts, 1);
  assert.equal(sizeReads, 0, 'invalid draft preflight precedes even the archive size check');
  assert.equal(sliceReads, 0, 'invalid draft preflight precedes bounded Blob reads');
  assert.equal(f.calls.fileRead, 0, 'no installed material/declaration read precedes preflight');
  assert.equal(f.calls.prepare, 0);
  assert.equal(f.calls.install, 0);
  assert.equal(focused, 1);
  assert.equal(f.calls.returnFocus, 0, 'invalid Open does not invoke the raw return-focus fallback');
  assert.ok(f.calls.status.some((row) => row.text === 'projectDraftInvalid'));
});

test('Save refuses a capture whose revision changed after accepted draft commit', async () => {
  const f = fixture({ host: {
    commitDrafts: () => { f.calls.commitDrafts++; f.live.revision++; return { ok: true }; },
    capture: () => {
      f.calls.capture++;
      return { instance: f.live.instance, revision: f.live.revision - 1 };
    },
  } });
  assert.equal(await f.controller.save(), false);
  assert.equal(f.calls.capture, 1);
  assert.equal(f.calls.download, 0);
  assert.ok(f.calls.status.some((row) => row.text === 'projectChanged'));
});

test('Save presents a source or custody refusal with its exact owner and never downloads partial output', async () => {
  {
    const f = fixture({ host: {
      capture: () => {
        f.calls.capture++;
        throw new ProjectError('unsupported', { issues: [{
          code: 'attachment-missing', tileId: 'tile-a', editGroupId: 'group-a', copyId: 'copy-a',
          slot: 'images', path: 'images/sha256:abc', reason: 'missing',
        }] });
      },
    } });
    assert.equal(await f.controller.save(), false);
    assert.equal(f.calls.download, 0);
    assert.equal(f.calls.dialogs.length, 1);
    assert.equal(f.calls.dialogs[0].items[0].owner, 'Main 1');
    assert.deepEqual(f.calls.dialogs[0].items[0].where, {
      code: 'attachment-missing',
      tileId: 'tile-a', editGroupId: 'group-a', copyId: 'copy-a',
      slot: 'images', path: 'images/sha256:abc', reason: 'missing',
    });
  }

  // Bounded actual capture -> deckRecordOf -> attachmentRefs -> describe -> checkDocument path.
  const bytes = Uint8Array.of(0x50, 0x46, 0x2d, 0x31);
  const attachmentId = `sha256:${createHash('sha256').update(bytes).digest('hex')}`;
  const deck = {
    version: 1,
    copies: [{ copyId: 'copy-custom-1', section: 'main', tileId: 'tile-custom-1',
      editGroupId: 'group-custom-1', artLinkId: null, kind: 'custom', rawPasscode: null,
      canonicalId: null, artworkId: null }],
    editGroups: { 'group-custom-1': { defaultKey: null } },
  };
  for (const scenario of [
    { originals: new Map(), code: 'attachment-missing', reason: undefined },
    { originals: new Map([[attachmentId, bytes]]), code: 'attachment', reason: 'unsupported' },
  ]) {
    const records = currentSourcedCustomRecords({
      original: { state: 'digits', digits: '0089631139' },
      imageBase: { artworkId: null, attachmentId },
    });
    records.images.byEdit[0].foreground = { artworkId: null, attachmentId };
    let decodes = 0;
    const f = fixture({
      host: {
        labelOf: (owner) => owner.tileId || owner.editGroupId || owner.copyId || 'unowned',
        capture: () => {
          f.calls.capture++;
          return {
            instance: f.live.instance,
            revision: f.live.revision,
            deck,
            generatorOf: () => ({ type: 'Effect', race: 'Warrior', typeline: null, customType: null }),
            sourceIdOf: () => '89631139',
            records,
            originals: scenario.originals,
          };
        },
        env: {
          validators: validators(),
          assetRequirements: () => [],
          decode: async () => { decodes++; throw new Error('unsupported source must fail before decoder'); },
          readFile: async (path) => { f.calls.fileRead++; f.calls.fileReadPaths.push(path); throw new Error('no declaration installed'); },
        },
      },
    });
    assert.equal(await f.controller.save(), false);
    assert.equal(f.calls.capture, 1);
    assert.equal(f.calls.download, 0);
    assert.equal(decodes, 0, 'invalid source bytes fail in probeImage before decoder use');
    assert.deepEqual(f.calls.fileReadPaths, ['assets/runtime-resources.json']);
    assert.equal(f.calls.dialogs.length, 1);
    const items = f.calls.dialogs[0].items;
    const expected = [
      { owner: 'tile-custom-1', where: {
        code: scenario.code, ...(scenario.reason ? { reason: scenario.reason } : {}), attachmentId,
        tileId: 'tile-custom-1', slot: 'images', path: 'data.byTile[0].base.attachmentId',
      } },
      { owner: 'group-custom-1', where: {
        code: scenario.code, ...(scenario.reason ? { reason: scenario.reason } : {}), attachmentId,
        editGroupId: 'group-custom-1', slot: 'images', path: 'data.byEdit[0].foreground.attachmentId',
      } },
    ];
    assert.deepEqual(items.map((item) => ({ owner: item.owner, where: item.where })), expected,
      'each missing or invalid original has exactly one primary issue for each distinct owner/path');
  }
});

test('Save attributes a whole-project budget refusal to project-budget with limit details intact', async () => {
  const f = fixture({ host: {
    capture: () => {
      f.calls.capture++;
      throw new ProjectError('limit', {
        limit: 'fileBytes', actual: 9001, max: 9000, scope: 'project', member: 'manifest.json',
      });
    },
  } });
  assert.equal(await f.controller.save(), false);
  assert.equal(f.calls.download, 0);
  const item = f.calls.dialogs[0].items[0];
  assert.equal(item.where.role, 'project-budget');
  assert.equal(item.where.limit, 'fileBytes');
  assert.equal(item.where.actual, 9001);
  assert.equal(item.where.max, 9000);
  assert.equal(item.where.scope, 'project');
  assert.equal(item.where.member, 'manifest.json');
});

test('Open refuses a real attachment-closure failure before prepare or install', async () => {
  const attachmentId = `sha256:${'a'.repeat(64)}`;
  const records = currentSourcedCustomRecords({
    original: { state: 'digits', digits: '0089631139' },
    imageBase: { artworkId: null, attachmentId },
  });
  const validators = Object.fromEntries(['composition', 'images', 'text', 'typography']
    .map((slot) => [slot, () => []]));
  const parts = validateManifest(buildManifest({ records, attachments: [], requires: [] }));
  await assert.rejects(checkOpenDocument(parts, {
    validators,
    declaration: null,
    readFile: async () => { throw new Error('no installed read expected'); },
    assetRequirements: () => [],
  }), (error) => error instanceof ProjectError && error.code === 'attachment-missing' &&
    error.details.attachmentId === attachmentId && error.details.owner?.tileId === 'tile-custom-1');

  const file = projectFile(records);
  const f = fixture({ host: {
    env: {
      validators,
      assetRequirements: () => [],
      readFile: async () => { throw new Error('unexpected installed read'); },
    },
  } });
  assert.equal(await f.controller.open(file), false);
  assert.equal(f.calls.prepare, 0);
  assert.equal(f.calls.install, 0);
  assert.equal(f.calls.discard, 0);
  const lastDialog = f.calls.dialogs[f.calls.dialogs.length - 1];
  assert.equal(lastDialog?.title, 'projectOpenErrorTitle');
  assert.equal(lastDialog?.items[0]?.owner, 'tile-custom-1', 'Open identifies the incoming tile owner');
  assert.equal(lastDialog?.items[0]?.where?.tileId, 'tile-custom-1');
});

test('Open enforces sourcePixels metadata before reading or decoding the bounded original', async () => {
  const bytes = onePixelPng();
  const hex = createHash('sha256').update(bytes).digest('hex');
  const attachmentId = `sha256:${hex}`;
  const row = { id: attachmentId, mime: 'image/png', byteLength: bytes.byteLength,
    widthPx: 40001, heightPx: 1000 };
  const records = currentSourcedCustomRecords({
    original: { state: 'digits', digits: '0089631139' },
    imageBase: { artworkId: null, attachmentId },
  });
  const file = projectFile(records, [row], [{ hex, bytes }]);
  let decodes = 0;
  const translated = [];
  const f = fixture({
    host: {
      t: (key, params) => { translated.push({ key, params }); return key; },
      env: {
        validators: validators(),
        assetRequirements: () => [],
        readFile: async () => { throw new Error('unexpected installed read'); },
        decode: async () => { decodes++; throw new Error('pixel-limit must precede decode'); },
      },
    },
  });
  assert.equal(await f.controller.open(file), false);
  assert.equal(decodes, 0);
  assert.equal(f.calls.prepare, 0);
  assert.equal(f.calls.install, 0);
  const limit = translated.find((item) => item.key === 'projectReason' &&
    item.params?.detail === 'sourcePixels');
  assert.equal(limit?.params?.actual, 40001000);
  assert.equal(limit?.params?.max, 40000000);
  assert.equal(limit?.params?.scope, 'member');
  assert.equal(limit?.params?.member, `images/${hex}`);
});

test('a late strict-only Open draft preserves the old root and discards the prepared candidate', async () => {
  const file = emptyProjectFile();
  const f = fixture({
    host: {
      env: { validators: {}, assetRequirements: () => [], readFile: async () => { throw new Error('unexpected installed read'); } },
      pending: (options = {}) => options.includeQuantityDrafts && f.lateDraft ? ['quantity'] : [],
      prepare: async () => { f.calls.prepare++; return { candidate: true }; },
      install: () => { f.calls.install++; },
      discard: () => { f.calls.discard++; },
    },
    ui: { dialog: async () => { f.lateDraft = true; return 'replace'; } },
  });
  f.lateDraft = false;
  assert.equal(await f.controller.open(file), false);
  assert.equal(f.calls.commitDrafts, 1, 'only the initial preflight validates drafts');
  assert.equal(f.calls.prepare, 1);
  assert.equal(f.calls.install, 0);
  assert.equal(f.calls.discard, 1);
  assert.ok(f.calls.status.some((row) => row.text === 'projectPending'));
});

test('a draft-intent epoch change during Replace refuses installation even if pending is empty', async () => {
  const file = emptyProjectFile();
  const f = fixture({
    host: {
      env: { validators: {}, assetRequirements: () => [], readFile: async () => { throw new Error('unexpected installed read'); } },
      prepare: async () => { f.calls.prepare++; return { candidate: true }; },
      install: () => { f.calls.install++; },
      discard: () => { f.calls.discard++; },
    },
    ui: { dialog: async () => { f.live.revision++; return 'replace'; } },
  });
  assert.equal(await f.controller.open(file), false);
  assert.equal(f.calls.prepare, 1);
  assert.equal(f.calls.install, 0);
  assert.equal(f.calls.discard, 1);
  assert.ok(f.calls.status.some((row) => row.text === 'projectChanged'));
});

test('Save first is a child of the original Open base and needs a later explicit Replace', async () => {
  const incomingRecords = emptyRecords();
  incomingRecords.settings.destination = 'side';
  const file = projectFile(incomingRecords);
  let dialogCount = 0;
  const sequence = [];
  const oldRecords = emptyRecords();
  let captured = null;
  let installed = null;
  let prepared = null;
  let downloadedBlob = null;
  const f = fixture({
    host: {
      env: {
        validators: {}, assetRequirements: () => [],
        readFile: async (path) => { f.calls.fileRead++; f.calls.fileReadPaths.push(path); throw new Error('no declaration installed'); },
      },
      capture: () => {
        f.calls.capture++;
        sequence.push('capture-old-binding');
        captured = {
          instance: f.live.instance,
          revision: f.live.revision,
          deck: { version: 1, copies: [], editGroups: {} },
          generatorOf: () => null,
          sourceIdOf: () => null,
          records: oldRecords,
          originals: new Map(),
        };
        return captured;
      },
      prepare: async () => { f.calls.prepare++; prepared = { candidate: true }; return prepared; },
      install: (candidate) => {
        f.calls.install++;
        installed = candidate;
        f.live.instance = candidate;
        f.live.revision++;
        sequence.push('install-staged-candidate');
      },
      discard: () => { f.calls.discard++; },
      download: (blob) => { f.calls.download++; downloadedBlob = blob; sequence.push('download-old-snapshot'); },
    },
    ui: { dialog: async () => {
      dialogCount++;
      sequence.push(dialogCount === 1 ? 'first-confirmation' : 'second-confirmation');
      return dialogCount === 1 ? 'save-first' : 'replace';
    } },
  });
  const originalBinding = f.live.instance;
  assert.equal(await f.controller.open(file), true);
  assert.equal(f.calls.commitDrafts, 1, 'the top-level Open preflight runs once; child Save never recommits');
  assert.equal(f.calls.capture, 1);
  assert.equal(f.calls.download, 1, 'Save first downloads the old committed root');
  assert.equal(f.calls.install, 1, 'replacement occurs only after explicit second Replace');
  assert.equal(f.calls.discard, 0);
  assert.equal(dialogCount, 2);
  assert.deepEqual(captured.records, oldRecords, 'Save captures the exact committed old record snapshot');
  assert.equal(captured.instance, originalBinding, 'Save captures the binding present before Open starts');
  assert.equal(installed, prepared, 'the distinct staged candidate installs only after explicit Replace');
  assert.equal(f.live.instance, installed, 'the accepted live binding is the fresh installed candidate');
  assert.notEqual(f.live.instance, originalBinding, 'successful replacement advances to a different binding');
  assert.equal(captured.records.settings.destination, 'main');
  assert.equal(incomingRecords.settings.destination, 'side', 'incoming and old settings are distinguishable');
  const savedArchive = await openArchive(downloadedBlob);
  assert.equal(savedArchive.manifest.records.settings.data.destination, 'main',
    'the downloaded Blob contains the old captured settings');
  assert.deepEqual(sequence, [
    'first-confirmation', 'capture-old-binding', 'download-old-snapshot',
    'second-confirmation', 'install-staged-candidate',
  ]);
  assert.deepEqual(f.calls.fileReadPaths, ['assets/runtime-resources.json'],
    'Save reads only the permitted absent declaration; empty Open performs no installed read');
});

test('Save-first child strict-pending gate stops before child capture or another dialog', async () => {
  const file = emptyProjectFile();
  let dialogCount = 0;
  let lateDraft = false;
  const f = fixture({
    host: {
      env: {
        validators: {}, assetRequirements: () => [],
        readFile: async (path) => { f.calls.fileRead++; f.calls.fileReadPaths.push(path); throw new Error('unexpected installed read'); },
      },
      pending: (options = {}) => options.includeQuantityDrafts && lateDraft ? ['quantity'] : [],
      prepare: async () => { f.calls.prepare++; return { candidate: true }; },
      install: () => { f.calls.install++; },
      discard: () => { f.calls.discard++; },
      download: () => { f.calls.download++; },
    },
    ui: { dialog: async () => {
      dialogCount++;
      lateDraft = true;
      return dialogCount === 1 ? 'save-first' : 'cancel';
    } },
  });
  assert.equal(await f.controller.open(file), false);
  assert.equal(f.calls.commitDrafts, 1, 'the Save-first child must not commit the late draft');
  assert.equal(f.calls.capture, 0);
  assert.equal(f.calls.download, 0);
  assert.equal(f.calls.install, 0);
  assert.equal(f.calls.prepare, 1);
  assert.equal(f.calls.discard, 1);
  assert.equal(dialogCount, 1, 'the strict child pending gate stops before a second dialog');
  assert.equal(f.calls.fileRead, 0, 'strict pending stops before Save declaration or installed-resource reads');
  assert.deepEqual(f.calls.fileReadPaths, [], 'strict-pending callback cannot hide an unexpected read');
  assert.ok(f.calls.status.some((row) => row.text === 'projectPending'));
});

test('an unchanged pending-free failed child returns to the parent confirmation', async () => {
  const file = emptyProjectFile();
  let dialogCount = 0;
  const f = fixture({
    host: {
      env: { validators: {}, assetRequirements: () => [], readFile: async () => { throw new Error('unexpected installed read'); } },
      capture: () => { f.calls.capture++; throw new ProjectError('invalid', { reason: 'bounded-child-failure' }); },
      prepare: async () => { f.calls.prepare++; return { candidate: true }; },
      install: () => { f.calls.install++; },
      discard: () => { f.calls.discard++; },
    },
    ui: { dialog: async () => {
      dialogCount++;
      return dialogCount === 1 ? 'save-first' : dialogCount === 2 ? 'close' : 'cancel';
    } },
  });
  assert.equal(await f.controller.open(file), false);
  assert.equal(dialogCount, 3, 'failed child is followed by a fresh parent confirmation');
  assert.equal(f.calls.commitDrafts, 1);
  assert.equal(f.calls.capture, 1);
  assert.equal(f.calls.download, 0);
  assert.equal(f.calls.install, 0);
  assert.equal(f.calls.discard, 1);
});

test('Save requests a safe project filename and reports the same name', async () => {
  const names = [
    ['', 'project.pfproject'],
    [' .PFPROJECT.pfproject ', 'project.pfproject'],
    ['Duel à São Paulo.PFPROJECT.pfproject', 'Duel à São Paulo.pfproject'],
    [`${'界'.repeat(60)}.PFPROJECT.pfproject`, `${'界'.repeat(60)}.pfproject`],
    ['../deck\\winter:round?\u0000', '-deck-winter-round--.pfproject'],
    ['COM1', '_COM1.pfproject'],
  ];
  for (const [value, expected] of names) {
    let projectName = value;
    let download = null;
    const records = emptyRecords();
    const f = fixture({
      host: {
        t: (key, params) => key === 'projectSaveStarted' ? params.name : key,
        projectName: () => projectName,
        env: {
          validators: {}, assetRequirements: () => [],
          readFile: async () => { throw new Error('no declaration installed'); },
        },
        capture: () => ({
          instance: f.live.instance,
          revision: f.live.revision,
          deck: { version: 1, copies: [], editGroups: {} },
          generatorOf: () => null,
          sourceIdOf: () => null,
          records,
          originals: new Map(),
        }),
        download: (blob, name) => { download = { blob, name }; },
      },
    });
    const saved = f.controller.save();
    projectName = 'Edited after clicking Save';
    assert.equal(await saved, true, expected);
    assert.equal(download.name, expected);
    assert.equal(f.calls.status.at(-1).text, expected);
    const archive = await openArchive(download.blob);
    assert.equal(archive.manifest.records.settings.data.destination, records.settings.destination);
  }
});

function namedProject(name) {
  return new File([emptyProjectFile()], name);
}

function namingFixture() {
  const state = { name: 'Previous', downloads: [] };
  const f = fixture({
    host: {
      projectName: () => state.name,
      setProjectName: (name) => { state.name = name; },
      env: { validators: {}, assetRequirements: () => [], readFile: async () => { throw new Error('no declaration'); } },
      capture: () => ({
        ...f.live,
        deck: { version: 1, copies: [], editGroups: {} },
        records: emptyRecords(), originals: new Map(),
      }),
      download: (blob, name) => state.downloads.push({ blob, name }),
    },
    ui: { dialog: async ({ title }) => title === 'projectOpenTitle' ? 'replace' : 'close' },
  });
  return { ...f, state };
}

test('Open sets the input after install and preserves digits, dots and Unicode on the next Save', async () => {
  const long = '界'.repeat(81);
  for (const [file, stem, expected] of [
    ['test3 copy.pfproject', 'test3 copy', 'test3 copy-2'],
    ['test3 copy.pfproject-2', 'test3 copy-2', 'test3 copy-2'],
    ['2026.v2  Café-03.PFPROJECT-007-2', '2026.v2  Café-03-007-2', '2026.v2  Café-03-007-2'],
    ['12.a-2.pfproject', '12.a-2', '12.a-2-2'],
    ['v.pfproject-2.pfproject', 'v.pfproject-2', 'v.pfproject-2-2'],
    ['deck.pfproject-notes', 'deck.pfproject-notes', 'deck.pfproject-notes'],
    [long + '.pfproject-2', long + '-2', '界'.repeat(75) + '-2'],
    [long + '界.pfproject-02', long + '界-02', '界'.repeat(75) + '-02'],
  ]) {
    const { host, controller, state } = namingFixture();
    let atInstall;
    host.install = () => { atInstall = state.name; };
    assert.equal(await controller.open(namedProject(file)), true);
    assert.equal(atInstall, 'Previous');
    assert.equal(state.name, stem);
    assert.equal(await controller.save(), true);
    assert.equal(state.downloads[0].name, expected + '.pfproject');
    assert.ok(Buffer.byteLength(state.downloads[0].name) <= 239);
    assert.equal(state.name, stem);
  }
});

test('Rejected, canceled, failed and stale Opens keep the input and reserve no download name', async () => {
  for (const reason of ['invalid', 'cancel', 'install', 'changed']) {
    const { controller, host, ui, state, live } = namingFixture();
    const file = reason === 'invalid' ? new File(['invalid'], 'Incoming.pfproject') : namedProject('Incoming.pfproject');
    if (reason === 'install') host.install = () => { throw new Error('install refused'); };
    if (reason === 'cancel') ui.dialog = async () => 'cancel';
    if (reason === 'changed') {
      ui.dialog = async () => { live.revision++; return 'replace'; };
    }
    assert.equal(await controller.open(file), false, reason);
    assert.equal(state.name, 'Previous');
    state.name = 'Incoming';
    assert.equal(await controller.save(), true);
    assert.equal(state.downloads[0].name, 'Incoming.pfproject');
  }
});

test('Superseded staging cannot publish a name after a newer Open', async () => {
  const { controller, host, state } = namingFixture();
  const started = Promise.withResolvers();
  const release = Promise.withResolvers();
  host.prepare = () => { started.resolve(); return release.promise; };
  const first = controller.open(namedProject('first.pfproject'));
  await started.promise;
  host.prepare = async () => ({});
  assert.equal(await controller.open(namedProject('winner.pfproject-2')), true);
  release.resolve({});
  assert.equal(await first, false);
  assert.equal(state.name, 'winner-2');
});

test('Save first uses the old name until Replace, and fallback requests skip known names in this tab', async () => {
  const { controller, state, ui } = namingFixture();
  let choices = ['save-first', 'replace'];
  ui.dialog = async () => choices.shift();
  assert.equal(await controller.open(namedProject('Café.PFPROJECT')), true);
  assert.equal(state.name, 'Café');
  state.name = 'cafe\u0301';
  assert.equal(await controller.save(), true);
  assert.equal(await controller.save(), true);
  state.name = 'Edited 123';
  assert.equal(await controller.save(), true);
  assert.deepEqual(state.downloads.map(({ name }) => name), [
    'Previous.pfproject', 'cafe\u0301-2.pfproject', 'cafe\u0301-3.pfproject', 'Edited 123.pfproject',
  ]);
});

test('Native Save As suggests the exact name, waits for close, and adopts a confirmed rename', async () => {
  const { controller, host, state, calls } = namingFixture();
  assert.equal(await controller.open(namedProject('test3 copy.pfproject')), true);
  const picked = [];
  const written = [];
  const closing = Promise.withResolvers();
  const finish = Promise.withResolvers();
  host.pickSaveFile = async (options) => {
    picked.push(options);
    return {
      name: 'Save.2.pfproject',
      createWritable: async () => ({
        write: async (blob) => written.push(blob),
        close: () => { closing.resolve(); return finish.promise; },
      }),
    };
  };
  const saving = controller.save();
  await closing.promise;
  assert.equal(controller.busy(), true);
  assert.equal(await controller.save(), false);
  assert.equal(state.name, 'test3 copy');
  assert.deepEqual(picked[0].types[0].accept, { 'application/octet-stream': ['.pfproject'] });
  finish.resolve();
  assert.equal(await saving, true);
  assert.equal(state.name, 'Save.2');
  assert.equal(calls.status.at(-1).text, 'projectSaved');
  const second = controller.save();
  state.name = 'Edited while saving';
  assert.equal(await second, true);
  assert.deepEqual(picked.map(p => p.suggestedName), ['test3 copy.pfproject', 'Save.2.pfproject']);
  assert.equal(state.name, 'Edited while saving');
  assert.deepEqual(state.downloads, []);
  assert.equal(written.length, 2);
  for (const blob of written) assert.equal((await openArchive(blob)).manifest.format, PROJECT_FORMAT);
});

test('A slow or canceled build never opens Save As for a refused snapshot', async () => {
  for (const reason of ['cancel', 'changed', 'unsupported']) {
    const { controller, host, live } = namingFixture();
    let picks = 0;
    host.pickSaveFile = () => { picks++; throw new Error('must not select a file'); };
    host.env.readFile = async () => {
      await Promise.resolve();
      if (reason === 'cancel') controller.cancel();
      if (reason === 'changed') live.revision++;
      throw new Error('no declaration');
    };
    if (reason === 'unsupported') {
      const snapshot = host.capture();
      snapshot.records.settings.destination = 'invalid';
      host.capture = () => snapshot;
    }
    assert.equal(await controller.save(), false, reason);
    assert.equal(picks, 0, reason);
  }
});

test('Renew activation only when needed, then finish an authorized write despite a later revision', async () => {
  for (const choice of ['cancel', 'changed', 'choose']) {
    const { controller, host, live, ui, state, calls } = namingFixture();
    const steps = [];
    let written;
    host.hasSaveActivation = () => false;
    ui.dialog = async ({ title }) => {
      steps.push(title);
      if (choice === 'changed') live.revision++;
      return choice === 'cancel' ? 'cancel' : 'choose';
    };
    host.pickSaveFile = async () => {
      steps.push('picker');
      live.revision++;
      controller.cancel();
      return { name: 'Other.pfproject', createWritable: async () => ({
        write: async (blob) => { written = blob; },
        close: async () => steps.push('close'),
      }) };
    };
    assert.equal(await controller.save(), choice === 'choose');
    assert.deepEqual(steps, choice === 'choose' ? ['projectSaveBtn', 'picker', 'close'] : ['projectSaveBtn']);
    assert.equal(state.name, choice === 'choose' ? 'Other' : 'Previous');
    assert.deepEqual(state.downloads, []);
    if (choice === 'choose') {
      assert.equal((await openArchive(written)).manifest.format, PROJECT_FORMAT);
      assert.equal(calls.status.at(-1).text, 'projectSaved');
    }
  }
});

test('Only an unavailable picker falls back once. Dismissal cancels and stream failures report an incomplete file', async () => {
  for (const phase of ['blocked', 'dismissed', 'create', 'write', 'close']) {
    const { controller, host, calls, state } = namingFixture();
    const abort = () => { throw new DOMException('operation aborted', 'AbortError'); };
    let cleanup = 0;
    host.pickSaveFile = async () => {
      if (phase === 'blocked') throw new DOMException('blocked', 'SecurityError');
      if (phase === 'dismissed') abort();
      return { name: 'Other.pfproject', createWritable: async () => {
        if (phase === 'create') abort();
        return {
          write: async () => { if (phase === 'write') abort(); },
          close: async () => { if (phase === 'close') abort(); },
          abort: async () => { cleanup++; },
        };
      } };
    };
    assert.equal(await controller.save(), phase === 'blocked');
    assert.equal(state.downloads.length, phase === 'blocked' ? 1 : 0);
    assert.equal(calls.status.at(-1).text, phase === 'blocked' ? 'projectSaveStarted'
      : phase === 'dismissed' ? 'projectSaveCancelled' : 'projectWriteFailed');
    assert.equal(cleanup, ['write', 'close'].includes(phase) ? 1 : 0);
    assert.equal(state.name, 'Previous');
    assert.equal(controller.busy(), false);
  }
});

test('Save first must warn about an incomplete file before a fresh Replace choice', async (t) => {
  const warn = t.mock.method(console, 'warn', () => {});
  for (const outcome of ['cancel', 'replace', 'stale', 'warning failed']) {
    const { controller, host, state, live, ui, calls } = namingFixture();
    const dialogs = [];
    const failure = new Error('write failed');
    host.pickSaveFile = async () => ({
      name: 'Earlier.pfproject',
      createWritable: async () => ({
        write: async () => {
          if (outcome === 'stale') live.revision++;
          throw failure;
        },
        abort: async () => {},
      }),
    });
    ui.dialog = async (dialog) => {
      dialogs.push(dialog);
      if (dialogs.length === 1) return 'save-first';
      if (dialogs.length === 2) {
        if (outcome === 'warning failed') throw new Error('no dialog available');
        return 'close';
      }
      return outcome;
    };
    const replaced = outcome === 'replace';
    assert.equal(await controller.open(namedProject('Incoming.pfproject')), replaced);
    const titles = ['projectOpenTitle', 'projectSaveErrorTitle'];
    if (outcome === 'cancel' || replaced) titles.push('projectOpenTitle');
    assert.deepEqual(dialogs.map(d => d.title), titles);
    assert.deepEqual(dialogs[1].lines, ['projectWriteFailed']);
    assert.deepEqual(dialogs[1].buttons.map(b => b.value), ['close']);
    assert.equal(calls.install, replaced ? 1 : 0);
    assert.equal(state.name, replaced ? 'Incoming' : 'Previous');
    assert.deepEqual(state.downloads, []);
    assert.ok(warn.mock.calls.some(c => c.arguments.includes(failure)));
    if (outcome === 'stale' || outcome === 'warning failed') {
      assert.equal(calls.status.at(-1).text, 'projectWriteFailed');
    }
  }
});

test('Save first keeps the write receipt when the pending Open becomes stale', async () => {
  for (const changed of ['revision', 'instance']) {
    const { controller, host, live, state, calls, ui } = namingFixture();
    ui.dialog = async () => 'save-first';
    host.pickSaveFile = async () => ({
      name: 'Panel rename.pfproject',
      createWritable: async () => ({
        write: async () => {
          if (changed === 'instance') live.instance = {};
          else live.revision++;
        },
        close: async () => {},
      }),
    });
    assert.equal(await controller.open(namedProject('Incoming.pfproject')), false);
    assert.equal(calls.install, 0);
    assert.equal(calls.status.at(-1).text, 'projectSaved');
    assert.equal(state.name, changed === 'revision' ? 'Panel rename' : 'Previous');
  }
});
