// Real project ZIP, owner joins, attachment staging and Studio codec. The UI,
// producer payload validators, 1px image decoder and installed catalog are doubles.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { appendTiles, createDeck, sequentialIds, tilesOf } from '../../js/deck_state.js';
import { archiveParts, LIMITS, openArchive, writeArchive } from '../../js/project/archive.js';
import { describe, readMaskMembers, stageAttachments } from '../../js/project/attachments.js';
import {
  DEFAULT_SETTINGS, CONVERTED_CATALOG_PROVENANCE as provenance, controlValuesOf, settingsDataOf,
} from '../../js/project/bindings.js';
import { createProjectController, DECLARATION_PATH } from '../../js/project/controller.js';
import * as cutoutStore from '../../js/project/cutout.js';

test('Compressed masks participate in ZIP closure, counts, size, CRC and member digests', async () => {
  const bytes = Uint8Array.of(120, 156, 99, 0, 0, 0, 1, 0, 1);
  const hex = createHash('sha256').update(bytes).digest('hex');
  const maskMembers = new Map([['sha256:' + hex, bytes.length]]);
  const zip = writeArchive({ manifest: {}, images: [{ hex, bytes }] });
  const archive = await openArchive(zip);
  await assert.rejects(stageAttachments([], archive), { code: 'attachment', details: {
    reason: 'member-extra', attachmentId: 'sha256:' + hex,
  } });
  await assert.rejects(stageAttachments([], archive, {
    maskMembers, limits: { ...LIMITS, imageMembers: 0 },
  }), (error) => error.code === 'limit' && error.details.limit === 'imageMembers');
  await assert.rejects(stageAttachments([], archive, {
    maskMembers: new Map([['sha256:' + hex, bytes.length + 1]]),
  }), (error) => error.details.reason === 'size');
  assert.equal((await stageAttachments([], archive, { maskMembers })).size, 0);
  const retained = await readMaskMembers(maskMembers, archive);
  const offset = Buffer.from(zip).indexOf(bytes);
  assert.ok(offset > 0);
  zip[offset] ^= 1;
  await assert.rejects(readMaskMembers(maskMembers, archive), { code: 'zip-crc' });
  assert.deepEqual(retained.get('sha256:' + hex), bytes);
  const wrong = new Blob(archiveParts({ manifest: {}, images: [{ hex, bytes: bytes.slice().reverse() }] }));
  await assert.rejects(readMaskMembers(maskMembers, await openArchive(wrong)), (error) => error.details.reason === 'digest');
});

const png = Uint8Array.from(Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADUlEQVR4nGP4z8AAAAMBAQDJ/pLvAAAAAElFTkSuQmCC', 'base64'));
const jpeg = Uint8Array.of(255, 216, 255, 192, 0, 11, 8, 0, 1, 0, 1, 1, 1, 17, 0, 255, 217);
const reference = Uint8Array.of(1);
const sha256 = createHash('sha256').update(reference).digest('hex');
const declaration = new TextEncoder().encode(JSON.stringify({ version: 1, resources: [
  { kind: 'data', id: 'pf-reference', version: 'fixture',
    files: ['manifest.json', 'index.json'].map((path) => ({ path, sha256 })) },
] }));

async function fixture(t, converted) {
  const state = { decodes: 0, errors: [], installed: null };
  const bitmap = Object.getOwnPropertyDescriptor(globalThis, 'createImageBitmap');
  t.after(() => {
    if (bitmap) Object.defineProperty(globalThis, 'createImageBitmap', bitmap);
    else delete globalThis.createImageBitmap;
  });
  globalThis.createImageBitmap = async () => {
    state.decodes++;
    return { width: 1, height: 1, close() {} };
  };
  const bytes = converted ? jpeg : png;
  const attachment = Object.freeze(await describe(bytes));
  state.decodes = 0;
  const original = { attachmentId: attachment.id, mime: attachment.mime, byteLength: bytes.length, width: 1, height: 1 };
  const spec = converted ? { kind: 'catalog', canonicalId: '101', artworkId: '101' } : { kind: 'custom' };
  const { doc } = appendTiles(createDeck(), ['main', 'side'].map((section) =>
    ({ ...spec, section, qty: 1, defaultKey: null })), sequentialIds());
  const { instance, revision } = doc;
  const targets = tilesOf(doc).map((tile) => ({ ...tile, original }));
  const byEdit = targets.map(({ editGroupId }) => ({ editGroupId }));
  const records = {
    selection: { formatId: null, banlistId: null, snapshot: null, byTile: [] },
    quality: { assetMode: 'standard' }, composition: { byEdit }, text: { globalMode: 'none', byEdit },
    typography: { globalEdition: { choice: 'none', custom: '' }, byEdit },
    images: { byEdit, byTile: targets.map(({ tileId, artworkId }) => ({
      tileId, base: converted ? { artworkId, attachmentId: attachment.id, provenance } : null,
    })) },
    settings: settingsDataOf(controlValuesOf(DEFAULT_SETTINGS), {
      doc, setNumberOf: () => null, sourcePrintedOriginalOf: () => null,
    }),
  };
  const convertedCatalogSources = converted ? Object.freeze({ instance, revision, rows: Object.freeze(
    targets.map(({ tileId, editGroupId, canonicalId, artworkId, copyIds }) => Object.freeze({
      tileId, editGroupId, canonicalId, artworkId, copyIds: Object.freeze(copyIds), provenance, attachment,
    }))) }) : undefined;
  const host = {
    t: (key, params) => key === 'projectReason' ? JSON.stringify(params) : key,
    live: () => ({ instance, revision }), pending: () => [], commitDrafts: () => ({ ok: true }),
    capture: () => ({
      instance, revision, deck: doc, records, cutout: state.store?.capture(),
      generatorOf: () => ({ type: 'Effect', race: '', typeline: null, customType: null }), sourceIdOf: () => null,
      originals: new Map(converted ? [[attachment.id, bytes]] : []), convertedCatalogSources,
    }),
    env: {
      validators: Object.fromEntries(['composition', 'text', 'typography', 'images'].map((slot) => [slot, () => []])),
      assetRequirements: () => [], readFile: async (path) => path === DECLARATION_PATH ? declaration : reference,
      openReference: () => ({ descriptor: { datasetVersion: 'fixture' }, tokenStatus: () => 'nonToken',
        resolve: (id) => ({ match: 'primary', canonicalId: id, artworkId: id }) }),
    },
    prepare: async (candidate) => candidate, install: (candidate) => { state.installed = candidate; },
    discard() {}, download: (file) => { state.file = file; }, labelOf: () => 'card', restoredHeading: () => null,
  };
  const ui = {
    busy() {}, idle() {}, status() {}, focus() {}, returnFocus() {},
    dialog: async ({ title, items }) => {
      if (title === 'projectOpenTitle') return 'replace';
      state.errors.push(items);
      return 'cancel';
    },
  };
  const checkedLiveSave = converted ? {
    bind: (capture) => Object.freeze({ capture, cohort: Object.freeze({}) }),
    assertCurrent: (binding) => binding,
    notifyStarted: (submission) => { state.notified = submission; },
    submit: (submission, activate) => activate(submission, (requestSave) =>
      requestSave() === false ? false : submission),
  } : null;
  const controller = createProjectController(host, { ui, checkedLiveSave, allowConvertedOpen: true });
  return { state, targets, bytes, controller, host };
}

test('Converted Save As writes the checked v4 submission once, with no notice or download on cancel', async (t) => {
  const { state, controller, host } = await fixture(t, true);
  const suggestions = [];
  let written;
  host.projectName = () => 'Studio.2';
  host.pickSaveFile = async ({ suggestedName }) => {
    suggestions.push(suggestedName);
    if (suggestions.length === 1) throw new DOMException('dismissed', 'AbortError');
    return { name: suggestedName, createWritable: async () => ({
      write: async (blob) => { written = blob; }, close: async () => {},
    }) };
  };
  assert.equal(await controller.save(), false);
  assert.equal(state.notified, undefined);
  assert.equal(await controller.save(), true);
  assert.equal(state.file, undefined, 'no anchor download');
  assert.deepEqual(suggestions, ['Studio.2.pfproject', 'Studio.2.pfproject']);
  assert.equal(state.notified.blob, written);
  assert.equal(state.notified.name, suggestions[1]);
  assert.equal(await controller.open(written), true);
  assert.equal(state.installed.parts.version, 4);
});

for (const converted of [false, true]) {
  test(`Existing v${converted ? 4 : 2} still opens without Studio metadata`, async (t) => {
    const { state, controller } = await fixture(t, converted);
    assert.equal(await controller.save(), true, JSON.stringify(state.errors));
    assert.equal(await controller.open(state.file), true, JSON.stringify(state.errors));
    assert.equal(state.installed.parts.version, converted ? 4 : 2);
    assert.equal(Object.hasOwn(state.installed.parts, 'studio'), false);
    assert.equal(state.installed.cutout, null);
  });

  test(`v${converted ? 4 : 2} immediate Save freezes independent drafts and reopens with one shared plane`, async (t) => {
    const { state, targets, bytes, controller } = await fixture(t, converted);
    const store = state.store = cutoutStore.createCutoutStore();
    const original = targets[0].original;
    const source = new Blob([bytes], { type: original.mime });
    const plane = { width: 1, height: 1, samples: Uint8Array.of(128) };
    const maskId = await store.internPlane({ ...plane, samples: Uint8Array.of(255) });
    const region = { kind: 'region', maskId, framing: 'canvas' };
    const input = { original, region };
    const runtimeInfo = { runtime: 'test', effectiveThreads: 1, alignment: { left: 0, top: 0 } };
    const models = ['birefnet-lite-fp32', 'birefnet-full-fp16', 'toonout-fp16', 'toonout-fp32'];
    const keys = [];
    for (const [i, modelId] of models.entries()) {
      const pin = { modelId, weightDigest: String(i + 1).repeat(64), recipeVersion: 1 };
      const key = cutoutStore.resultKey(input, pin);
      keys.push(key);
      await store.publishResult({ key, input, pin, rawMaskId: null, provenance: runtimeInfo }, plane, { originalBytes: source });
    }
    const acceptedMaskId = await store.internPlane(plane);
    const correctionsId = await store.internPlane({ ...plane, samples: Uint8Array.of(2) });
    const pending = { resultKey: keys[0], correctionsId, workingKeptId: acceptedMaskId };
    const draft = { region, acceptedMaskId, pending: null,
      edges: { offset: -1, blur: 0.5 }, view: 'overlay', motion: true };
    for (const [index, target] of targets.entries()) {
      store.retainOriginal(original, source, { target });
      store.saveDraft(target, { ...draft, pending: index === 0 ? pending : null, motion: index === 0 });
    }
    const saving = controller.save();
    store.saveDraft(targets[0], { ...draft, motion: false });
    assert.equal(await saving, true, JSON.stringify(state.errors));
    const archive = await openArchive(state.file);
    assert.equal(archive.names.length, 5);
    assert.equal(archive.manifest.attachments.length, 1);
    assert.equal(archive.manifest.studio.masks.length, 3);
    assert.equal(archive.manifest.studio.drafts.length, 2);
    const file = new Uint8Array(await state.file.arrayBuffer());
    assert.equal(await controller.open(file), true, JSON.stringify(state.errors));
    file.fill(0);
    const { cutout, parts } = state.installed;
    assert.equal(parts.version, converted ? 4 : 2);
    if (converted) assert.equal(parts.records.images.byTile[0].base.provenance, provenance);
    assert.deepEqual(cutout.originals.get(original.attachmentId), bytes);
    assert.equal(state.decodes, 2, 'one original per Save and Open, no masks decoded as pictures');
    const restored = state.store = cutoutStore.restoreCutoutStore(cutout);
    const retained = restored.getOriginalBytes(restored.getOriginalForTile(targets[0].tileId));
    assert.equal(retained.type, original.mime, 'readCutoutOriginal checks the MIME of the restored Blob');
    assert.deepEqual(new Uint8Array(await retained.arrayBuffer()), bytes);
    assert.equal(restored.loadDraft(targets[0]).motion, true);
    assert.equal(restored.loadDraft(targets[1]).motion, false);
    const { acceptedMaskId: id, pending: saved } = restored.loadDraft(targets[0]);
    assert.deepEqual(restored.loadDraft(targets[0]), { ...draft, pending });
    for (const key of keys) assert.equal(restored.getResult(key).rawMaskId, id);
    assert.deepEqual((await restored.readPlane(maskId)).samples, Uint8Array.of(255));
    assert.deepEqual(restored.getResult(saved.resultKey).provenance, runtimeInfo);
    assert.equal(restored.loadDraft(targets[1]).pending, null);
    assert.deepEqual((await restored.readPlane(saved.correctionsId)).samples, Uint8Array.of(2));
    assert.deepEqual((await restored.readPlane(id)).samples, Uint8Array.of(128));
    assert.equal(await controller.save(), true, JSON.stringify(state.errors));
    assert.deepEqual((await openArchive(state.file)).manifest.studio, archive.manifest.studio);
  });
}

test('Open preserves a v3 unresolved catalog source and Studio attachment together', async (t) => {
  const { state, targets: [target], bytes, controller } = await fixture(t, true);
  assert.equal(await controller.save(), true);
  const { manifest } = await openArchive(state.file);
  manifest.version = 3;
  const { deck, images, settings, text } = manifest.records;
  images.v = 1;
  for (const copy of deck.data.copies) copy.canonicalId = null;
  for (const row of images.data.byTile) delete row.base.provenance;
  for (const row of settings.data.byTile) {
    row.setNumber = 1;
    row.unresolvedCatalogSource = { serviceCardId: '101', textSourceCardId: '101',
      printedOriginal: { state: 'digits', digits: '00000101' } };
  }
  for (const row of text.data.byEdit) {
    Object.assign(row, { history: null, current: { desc: '', pendDesc: '' },
      literal: { base: { name: 'Example', typeLine: '' } } });
  }
  const { attachmentId } = target.original;
  manifest.studio = { v: 1, sources: [target.original], masks: [], settings: {}, results: [],
    drafts: [{ tileId: target.tileId, attachmentId, snapshot: null }] };
  const file = new Blob(archiveParts({ manifest, images: [{ hex: attachmentId.slice(7), bytes }] }));
  assert.equal(await controller.open(file), true, JSON.stringify(state.errors));
  assert.equal(state.installed.parts.version, 3);
  assert.deepEqual(state.installed.cutout.originals.get(attachmentId), bytes);
});

test('Open refuses dangling Studio drafts and altered mask members before replacement', async (t) => {
  const { state, targets: [target], bytes, controller } = await fixture(t, false);
  const store = state.store = cutoutStore.createCutoutStore();
  store.retainOriginal(target.original, new Blob([bytes], { type: target.original.mime }), { target });
  const acceptedMaskId = await store.internPlane({ width: 1, height: 1, samples: Uint8Array.of(255) });
  store.saveDraft(target, { region: { kind: 'whole' }, acceptedMaskId, pending: null,
    edges: { offset: 0, blur: 0 }, view: 'overlay', motion: true });
  assert.equal(await controller.save(), true, JSON.stringify(state.errors));
  const archive = await openArchive(state.file);
  const images = [];
  for (const name of archive.names.slice(1)) {
    const hex = name.slice('images/'.length);
    images.push({ hex, bytes: await archive.readImage(hex) });
  }
  const open = (manifest) => controller.open(new Blob(archiveParts({ manifest, images })));
  const dangling = structuredClone(archive.manifest);
  dangling.studio.drafts[0].tileId = 'removed';
  assert.equal(await open(dangling), false);
  const detached = structuredClone(archive.manifest);
  detached.studio.sources[0].byteLength++;
  assert.equal(await open(detached), false);
  const maskHex = archive.manifest.studio.masks[0].memberId.slice(7);
  images.find(({ hex }) => hex === maskHex).bytes[0] ^= 1;
  assert.equal(await open(archive.manifest), false);
  assert.equal(state.installed, null);
});
