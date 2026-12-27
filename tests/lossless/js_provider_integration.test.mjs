// P05 name recipe and checked editor integration with inline provider records.
import test from 'node:test';
import assert from 'node:assert/strict';

// api.js performs a one-time old-cache cleanup at import. Replace any configurable Web Storage
// property with undefined before importing application modules: the cleanup reaches no storage
// method or file. Restore the exact original descriptor immediately after module initialization.
const originalLocalStorageDescriptor = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
if (originalLocalStorageDescriptor && !originalLocalStorageDescriptor.configurable) {
  throw new Error('Cannot isolate nonconfigurable Node Web Storage before application import');
}
Object.defineProperty(globalThis, 'localStorage', { configurable: true, writable: true, value: undefined });
let appModules;
try {
  const settledModules = await Promise.allSettled([
    import('../../js/model.js'),
    import('../../js/custom_card.js'),
    import('../../js/card_edit.js'),
    import('../../js/assets.js'),
    import('../../js/renderer.js'),
    import('../../js/typography.js'),
  ]);
  // Wait for every root before restoring ambient storage. If roots reject, preserve the
  // first original reason in root order and extract no module namespace values.
  const firstRejected = settledModules.find(({ status }) => status === 'rejected');
  if (firstRejected) throw firstRejected.reason;
  appModules = settledModules.map(({ value }) => value);
} finally {
  if (originalLocalStorageDescriptor) {
    Object.defineProperty(globalThis, 'localStorage', originalLocalStorageDescriptor);
  } else {
    delete globalThis.localStorage;
  }
}

const [{
  CompositionError,
  checkedPrintedBaseline,
  checkedSourcePrintedOriginal,
  compositionDrawPlan,
  generatedSourcePrintedOriginal,
  nameRecipeProviderMatches,
  planOrdinaryProjection,
  projectOrdinaryRoles,
  selectedTitlePlan,
  selectedTitleProviderRequirement,
  selectedTitleSharedSourceEntries,
}, { checkedCustomCreatorBase }, { createCheckedEditorDraft }, { AssetSourceError, sourceGeneration },
  { assertSelectedTitleCurrent, prepareSelectedTitle }, { resolveEdition }] = appModules;

const PROVIDER_SHA = '67afe501016345d0e23635a27b3e2555f47604b8e249a0c37e68158dc072d6bb';
const PROVIDER_VERSION = 'p05-name-recipes-v1-67afe5010163';
const PROVIDER_PATH = 'assets/typography/name-recipes.json';

// One inline exact face identity for the explicit ordinary-selector contract double below.
// It is not a real font declaration, measured face, or P06 policy fixture.
const ROLE_FACE = Object.freeze({
  fontId: 'font:small_print',
  version: 'contract-v1',
  path: 'assets/contract-only/small-print.ttf',
  sha256: 'a'.repeat(64),
});

test('legacy and explicit provider-free Auto return no provider requirement', () => {
  assert.equal(selectedTitlePlan({ name: 'Blue-Eyes' }), null);

  const plan = selectedTitlePlan({
    name: 'Blue-Eyes',
    namePreset: 'auto',
    namePattern: 'none',
    nameFont: 'auto',
  });
  assert.equal(plan.recipeProvider, null);
  assert.equal(plan.patternId, null);
  assert.equal(selectedTitleProviderRequirement(plan), null);
});

test('required title selection keeps P04 descriptor separate from P13 semantic version', () => {
  const plan = selectedTitlePlan({
    name: '',
    namePreset: 'rainbowSecretRare',
    namePattern: 'none',
    nameFont: 'auto',
  });

  assert.deepEqual(plan.recipeProvider, {
    kind: 'render', id: 'name-recipes', path: PROVIDER_PATH, sha256: PROVIDER_SHA,
  });
  const required = selectedTitleProviderRequirement(plan);
  assert.deepEqual(required, {
    kind: 'render',
    id: 'name-recipes',
    version: PROVIDER_VERSION,
    files: [{ path: PROVIDER_PATH, sha256: PROVIDER_SHA }],
  });
  assert.notEqual(required.version, required.files[0].sha256);
  assert.equal(selectedTitleProviderRequirement({ recipeProvider: null }), null);

  const autoWithOcg = selectedTitlePlan({ name: '', namePreset: 'auto', namePattern: 'none', nameFont: 'ocg' });
  assert.equal(autoWithOcg.recipeProvider.id, 'name-recipes');
  const autoWithTexture = selectedTitlePlan({ name: '', namePreset: 'auto', namePattern: 'type5', nameFont: 'auto' });
  assert.equal(autoWithTexture.recipeProvider.id, 'name-recipes');
  assert.equal(autoWithTexture.patternId, 'name-pattern:type5');
});

test('provider matcher and selected-choice validation fail closed on invalid inputs', () => {
  assert.equal(nameRecipeProviderMatches(null), false);
  assert.equal(nameRecipeProviderMatches({ sha256: '0'.repeat(64), data: {} }), false);
  assert.equal(nameRecipeProviderMatches({ sha256: PROVIDER_SHA, data: { recipes: {}, faces: {} } }), false);

  assert.throws(() => selectedTitlePlan({
    name: 'Blue-Eyes', namePreset: 'not-a-recipe', namePattern: 'none', nameFont: 'auto',
  }), CompositionError);
  assert.throws(() => selectedTitlePlan({
    name: 'Blue-Eyes', namePreset: 'auto', namePattern: 'type0', nameFont: 'auto',
  }), CompositionError);
  assert.throws(() => selectedTitlePlan({
    name: 'Blue-Eyes', namePreset: 'auto', namePattern: 'none', nameFont: 'system',
  }), CompositionError);

  for (const recipeProvider of [
    { kind: 'render', id: 'name-recipes', path: 'assets/wrong.json', sha256: PROVIDER_SHA },
    { kind: 'render', id: 'other', path: PROVIDER_PATH, sha256: PROVIDER_SHA },
    { kind: 'render', id: 'name-recipes', path: PROVIDER_PATH, sha256: '0'.repeat(64) },
    { kind: 'render', id: 'name-recipes', path: PROVIDER_PATH, sha256: PROVIDER_SHA, version: PROVIDER_VERSION },
    { kind: 'render', id: 'name-recipes', path: PROVIDER_PATH },
  ]) {
    assert.throws(() => selectedTitleProviderRequirement({ recipeProvider }), CompositionError);
  }
});

test('selected-title shared roles keep provider and faces outside image-source classification', () => {
  const plan = selectedTitlePlan({
    name: '', namePreset: 'rainbowSecretRare', namePattern: 'none', nameFont: 'auto',
  });
  const shared = selectedTitleSharedSourceEntries(plan);

  assert.equal(plan.recipeProvider.id, 'name-recipes');
  assert.deepEqual(shared[0], { assetId: 'name-recipes', role: 'name-recipes', variants: 'shared' });
  assert.ok(shared.some(({ assetId, role, variants }) =>
    assetId === 'font:title' && role === 'name-font' && variants === 'shared'));
  assert.ok(shared.every(({ assetId }) => !assetId.startsWith('name-pattern:')));
  assert.deepEqual(selectedTitleSharedSourceEntries(null), []);
});

test('checked printed original preserves known absence, exact digits and independent set number', () => {
  assert.deepEqual(generatedSourcePrintedOriginal({ state: 'absent' }), { state: 'absent' });
  assert.deepEqual(generatedSourcePrintedOriginal({ state: 'selected-id', id: 1234 }), {
    state: 'digits', digits: '00001234',
  });
  assert.deepEqual(generatedSourcePrintedOriginal({ state: 'selected-id', id: '00123' }), {
    state: 'digits', digits: '00000123',
  });
  assert.deepEqual(generatedSourcePrintedOriginal({ state: 'selected-id', id: '000123456789' }), {
    state: 'digits', digits: '000123456789',
  });
  assert.deepEqual(checkedSourcePrintedOriginal({ state: 'absent' }), { state: 'absent' });
  assert.deepEqual(checkedSourcePrintedOriginal({ state: 'digits', digits: '00001234' }), {
    state: 'digits', digits: '00001234',
  });
  for (const id of [0, -1, 1.5, Number.MAX_SAFE_INTEGER + 1, '٠١٢٣']) {
    assert.throws(() => generatedSourcePrintedOriginal({ state: 'selected-id', id }), TypeError);
  }
  assert.throws(() => checkedSourcePrintedOriginal({ state: 'digits', digits: '00000000' }), TypeError);
  assert.throws(() => checkedSourcePrintedOriginal({ state: 'absent', digits: '' }), TypeError);

  const original = (setNumber) => checkedPrintedBaseline({
    projectVersion: 2,
    kind: 'custom',
    sourceId: 'custom:source-a',
    settingsRow: {
      tileId: 'tile-a',
      setNumber,
      sourcePrintedOriginal: { state: 'digits', digits: '00001234' },
    },
    ordinaryOriginal: '',
    language: 'en',
  });
  const first = original(123);
  const second = original(124);
  assert.equal(first.passcode, '00001234');
  assert.equal(second.passcode, '00001234');
  assert.notEqual(first.setCode, second.setCode);

  const localAbsent = checkedPrintedBaseline({
    projectVersion: 2,
    kind: 'blankMonsterToken',
    sourceId: null,
    settingsRow: { tileId: 'tile-local', setNumber: 125, sourcePrintedOriginal: null },
    ordinaryOriginal: '',
    language: 'en',
  });
  assert.equal(localAbsent.passcode, '');
  assert.notEqual(localAbsent.setCode, '');

  assert.throws(() => checkedPrintedBaseline({
    projectVersion: 1,
    kind: 'custom',
    sourceId: 'custom:source-a',
    settingsRow: { tileId: 'tile-a', setNumber: 123 },
    ordinaryOriginal: '',
    language: 'en',
  }), /Legacy sourced original cannot be recovered/);
});

test('checked custom creator carries original absence/number separately without art binding', () => {
  const creator = checkedCustomCreatorBase(
    { cardCategory: 'monster', frameType: 'effect' },
    {
      tileId: 'tile-b',
      sourceId: 'custom:source-b',
      setNumber: 456,
      sourcePrintedOriginal: { state: 'absent' },
      language: 'en',
    },
  );
  assert.equal(creator.passcode, '');
  assert.equal(typeof creator.setCode, 'string');
  assert.notEqual(creator.setCode, '');
  assert.equal(creator.artworkUrl, '');
  assert.equal(creator.artworkFallbackUrl, '');
  assert.throws(() => checkedCustomCreatorBase(
    { art: {} },
    {
      tileId: 'tile-b', sourceId: 'custom:source-b', setNumber: 456,
      sourcePrintedOriginal: { state: 'absent' }, language: 'en',
    },
  ), TypeError);
});

test('checked editor keeps sparse raw fields and isolates Reset from other-owner keys', () => {
  const stamp = Object.freeze({ root: 'r1', item: 'tile-1', group: 'group-1', opening: 1 });
  const source = Object.freeze({ sourceId: 'source-a' });
  let live = true;
  const current = (value) => live && value === stamp;
  const accepts = (next, _ticket, value) => value === stamp && typeof next?.sourceId === 'string';
  const edits = { name: '', typeLine: 'equal literal', desc: 'raw\r\ntext' };
  const draft = createCheckedEditorDraft({ stamp, isCurrent: current, acceptsSource: accepts, source, edits });

  assert.deepEqual(draft.manualValues(), { name: '', typeLine: 'equal literal', desc: 'raw\r\ntext' });
  draft.setManual('typeLine', 'equal literal');
  draft.resetManual('name');
  assert.equal(Object.hasOwn(draft.manualValues(), 'name'), false);
  draft.setManual('desc', '');
  const beforeReset = draft.manualValues();
  assert.equal(Object.hasOwn(beforeReset, 'desc'), true);
  draft.resetAllManual();
  assert.deepEqual(draft.manualValues(), {});
  assert.equal(draft.acceptedSource(), source);

  live = false;
  assert.throws(() => draft.changed(), /Checked editor owner changed/);
});

test('checked editor tickets distinguish ABA and pending source blocks a seal', () => {
  const stamp = Object.freeze({ root: 'r2', item: 'tile-2', group: 'group-2', opening: 2 });
  const sourceA = Object.freeze({ sourceId: 'source-a' });
  const sourceB = Object.freeze({ sourceId: 'source-b' });
  const draft = createCheckedEditorDraft({
    stamp,
    isCurrent: (value) => value === stamp,
    acceptsSource: (next, _ticket, value) => value === stamp && typeof next?.sourceId === 'string',
    source: sourceA,
    edits: { name: '' },
  });

  const first = draft.beginSourceSelection();
  assert.throws(() => draft.seal(draft.revision, {}), /source selection is pending/);
  assert.equal(draft.retireSourceSelection(first), true);
  const second = draft.beginSourceSelection();
  assert.notStrictEqual(first, second);
  assert.equal(draft.retireSourceSelection(first), false);
  assert.equal(draft.acceptSourceSelection(first, sourceA), false);
  assert.equal(draft.acceptSourceSelection(second, sourceB), true);
  assert.equal(draft.acceptedSource(), sourceB);

  const sealed = draft.seal(draft.revision, { namePreset: 'auto', name: 'other-owner-value' });
  assert.equal(sealed.source, sourceB);
  assert.equal(sealed.edits.name, '');
  assert.equal(sealed.edits.namePreset, 'auto');
  assert.throws(() => draft.changed(), /Checked editor owner changed/);
});

test('checked editor rechecks current root after a source predicate and refuses stale acceptance', () => {
  const stamp = Object.freeze({ root: 'r4', item: 'tile-4', group: 'group-4', opening: 4 });
  const sourceA = Object.freeze({ sourceId: 'source-a' });
  const sourceB = Object.freeze({ sourceId: 'source-b' });
  let live = true;
  const draft = createCheckedEditorDraft({
    stamp,
    isCurrent: (value) => live && value === stamp,
    acceptsSource: (next, _ticket, value) => {
      if (next === sourceB) live = false;
      return value === stamp && typeof next?.sourceId === 'string';
    },
    source: sourceA,
    edits: {},
  });

  const ticket = draft.beginSourceSelection();
  assert.equal(draft.acceptSourceSelection(ticket, sourceB), false);
  assert.equal(draft.acceptedSource(), sourceA);
  assert.throws(() => draft.seal(draft.revision, {}), /Checked editor owner changed/);
});

test('checked editor seal guards invalid combined records and stale revisions without retiring the draft', () => {
  const stamp = Object.freeze({ root: 'r5', item: 'tile-5', group: 'group-5', opening: 5 });
  const source = Object.freeze({ sourceId: 'source-a' });
  const draft = createCheckedEditorDraft({
    stamp,
    isCurrent: (value) => value === stamp,
    acceptsSource: (next, _ticket, value) => value === stamp && next === source,
    source,
    edits: { name: '' },
  });

  const initialRevision = draft.revision;
  assert.throws(() => draft.seal(initialRevision, new Map([['namePreset', 'auto']])), TypeError);
  const accessor = {};
  Object.defineProperty(accessor, 'namePreset', { enumerable: true, get() { throw new Error('getter ran'); } });
  assert.throws(() => draft.seal(initialRevision, accessor), TypeError);
  assert.equal(draft.revision, initialRevision);
  draft.setManual('typeLine', 'retained after refusal');
  assert.throws(() => draft.seal(initialRevision, {}), /Checked source or draft changed/);

  const composition = Object.freeze({ frameStyle: 'auto' });
  const sealed = draft.seal(draft.revision, { namePreset: 'auto', composition });
  assert.equal(sealed.edits.name, '');
  assert.equal(sealed.edits.typeLine, 'retained after refusal');
  assert.equal(sealed.edits.namePreset, 'auto');
  assert.equal(sealed.edits.composition, composition);
  assert.throws(() => draft.seal(sealed.revision, {}), /Checked editor owner changed/);
});

test('checked editor rejects Map, arrays and untrusted record members before copying', () => {
  const stamp = Object.freeze({ root: 'r3' });
  const source = Object.freeze({ sourceId: 'source-a' });
  const base = {
    stamp,
    isCurrent: (value) => value === stamp,
    acceptsSource: (next, _ticket, value) => value === stamp && next === source,
    source,
  };
  assert.throws(() => createCheckedEditorDraft({ ...base, edits: new Map([['name', 'x']]) }), TypeError);
  assert.throws(() => createCheckedEditorDraft({ ...base, edits: [] }), TypeError);

  const hidden = {};
  Object.defineProperty(hidden, 'name', { value: 'x', enumerable: false });
  assert.throws(() => createCheckedEditorDraft({ ...base, edits: hidden }), TypeError);
  const symbolKeyed = { name: '' };
  symbolKeyed[Symbol('foreign')] = 'x';
  assert.throws(() => createCheckedEditorDraft({ ...base, edits: symbolKeyed }), TypeError);
  const accessor = {};
  Object.defineProperty(accessor, 'name', { enumerable: true, get() { throw new Error('getter ran'); } });
  assert.throws(() => createCheckedEditorDraft({ ...base, edits: accessor }), TypeError);
});

test('checked projected roles keep zero, empty, legacy/selected title and bracket-part order', () => {
  const editionPlan = resolveEdition({ choice: 'first-en', custom: '' }, { choice: 'none', custom: '' });
  const watermark = { mode: 'none' };
  const model = {
    cardCategory: 'monster', frameType: 'effect', isPendulum: false, isNormalMonster: false,
    levelStyle: 'level', frameStyle: 'auto', border: 'normal', attribute: 'DARK', attributeLabel: 'DARK',
    level: 4, levelSide: 'right', pendScaleLeft: null, pendScaleRight: null,
    atk: '0', def: '0', spellTrapIcon: null, linkArrows: [], hiddenLinkArrows: [], linkRating: null,
    name: 'Blue-Eyes', typeLine: 'Dragon/Effect', desc: '', pendDesc: '', passcode: '00001234',
    setCode: 'SET-EN123', edition: editionPlan.text, editionIsCustom: editionPlan.isCustom,
    watermarkText: '', pendulumSize: 'large', descSyntax: false, pendDescSyntax: false,
    descShrink: false, pendDescShrink: false,
  };
  const drawPlan = compositionDrawPlan(model, watermark);
  const legacy = projectOrdinaryRoles(model, watermark, editionPlan, drawPlan, selectedTitlePlan(model));

  assert.equal(legacy[0].input.role, 'attributeLabel');
  const legacyTitle = legacy.find(({ input }) => input.role === 'legacyTitle');
  const emptyDesc = legacy.find(({ field }) => field === 'desc');
  const zeroStats = legacy.filter(({ input }) => input.role === 'statValue');
  const passcode = legacy.find(({ input }) => input.role === 'passcode');
  assert.equal(legacyTitle.input.text, 'Blue-Eyes');
  assert.equal(emptyDesc.input.text, '');
  assert.deepEqual(emptyDesc.input.metricFontIds, []);
  assert.deepEqual(zeroStats.map(({ input }) => input.text), ['0', '0']);
  assert.ok(legacy.indexOf(legacyTitle) < legacy.indexOf(emptyDesc));
  assert.ok(legacy.indexOf(emptyDesc) < legacy.indexOf(passcode));
  assert.deepEqual(passcode.input.metricFontIds, []);

  const selectedModel = { ...model, namePreset: 'auto', namePattern: 'none', nameFont: 'auto' };
  const selectedPlan = selectedTitlePlan(selectedModel);
  const selectedRoles = projectOrdinaryRoles(
    selectedModel, watermark, editionPlan, compositionDrawPlan(selectedModel, watermark), selectedPlan,
  );
  assert.ok(selectedPlan);
  assert.equal(selectedRoles.some(({ input }) => input.role === 'legacyTitle'), false);

  const spell = {
    ...model,
    cardCategory: 'spell', frameType: 'spell', isNormalMonster: false,
    attribute: 'SPELL', attributeLabel: 'SPELL', level: null, atk: null, def: null,
    spellTrapIcon: 'quick-play', typeLine: '[Quick Play Spell Card]',
  };
  const spellRoles = projectOrdinaryRoles(
    spell, watermark, editionPlan, compositionDrawPlan(spell, watermark), selectedTitlePlan(spell),
  );
  assert.deepEqual(spellRoles.filter(({ input }) => input.role === 'spellTrapHeader')
    .map(({ part, input }) => [part, input.text]), [
      [0, '['], [1, 'Quick'], [2, 'Play'], [3, 'Spell'], [4, 'Card'], [5, ']'],
    ]);
});

test('role adapter accepts a real projected passcode role and refuses incomplete or mismatched response', () => {
  const editionPlan = resolveEdition({ choice: 'first-en', custom: '' }, { choice: 'none', custom: '' });
  const watermark = { mode: 'none' };
  const model = {
    cardCategory: 'monster', frameType: 'effect', isPendulum: false, isNormalMonster: false,
    levelStyle: 'level', frameStyle: 'auto', border: 'normal', attribute: 'DARK', attributeLabel: 'DARK',
    level: 4, levelSide: 'right', pendScaleLeft: null, pendScaleRight: null,
    atk: '0', def: '0', spellTrapIcon: null, linkArrows: [], hiddenLinkArrows: [], linkRating: null,
    name: 'Blue-Eyes', typeLine: 'Dragon/Effect', desc: '', pendDesc: '', passcode: '00001234',
    setCode: 'SET-EN123', edition: editionPlan.text, editionIsCustom: editionPlan.isCustom,
    watermarkText: '', pendulumSize: 'large', descSyntax: false, pendDescSyntax: false,
    descShrink: false, pendDescShrink: false,
  };
  const projected = projectOrdinaryRoles(
    model, watermark, editionPlan, compositionDrawPlan(model, watermark), selectedTitlePlan(model),
  );
  const sourceRole = projected.find(({ input }) => input.role === 'passcode');
  assert.ok(sourceRole);
  assert.equal(sourceRole.input.text, '00001234');
  assert.deepEqual(sourceRole.input.metricFontIds, []);
  const role = { ...sourceRole, ordinal: 0 };
  const policy = Object.freeze({ revision: 'explicit-synthetic-selector-contract' });
  const clusters = Array.from(role.input.text, (text, start) => ({
    text,
    paintText: text,
    primaryId: 'font:small_print',
    fontId: 'font:small_print',
    styleId: 'synthetic-small-print-r1',
    bold: false,
    italic: false,
    start,
    end: start + 1,
  }));
  assert.equal(clusters.length, 8);
  const response = {
    policyRevision: policy.revision,
    roles: [{
      role: role.input.role,
      text: role.input.text,
      syntax: role.input.syntax,
      italic: role.input.italic,
      metricFontIds: role.input.metricFontIds,
      policyRevision: policy.revision,
      clusters,
      faces: [ROLE_FACE],
    }],
    faces: [ROLE_FACE],
  };
  const result = planOrdinaryProjection([role], policy, (inputs, receivedPolicy) => {
    assert.deepEqual(inputs, [role.input]);
    assert.equal(receivedPolicy, policy);
    return response;
  });
  assert.deepEqual(result.plan.roles[0].clusters, clusters);
  assert.deepEqual(result.sourceEntries, [{
    assetId: 'font:small_print', variants: 'shared', identity: { ...ROLE_FACE }, roleIndices: [0],
  }]);

  assert.throws(() => planOrdinaryProjection([role], policy, () => ({ ...response, roles: [] })), /Incomplete ordinary plan/);
  assert.throws(() => planOrdinaryProjection([role], policy, () => ({
    ...response,
    roles: [{ ...response.roles[0], text: 'wrong' }],
  })), /Mismatched ordinary role plan/);
});

test('stale selected-title generation refuses without retrying or loading anything', () => {
  const plan = selectedTitlePlan({ name: '', namePreset: 'rare', namePattern: 'none', nameFont: 'auto' });
  const assetId = plan.recipeProvider.id;
  assert.equal(assetId, 'name-recipes');
  const current = sourceGeneration(assetId);
  const title = {
    plan,
    requested: 'standard',
    sharedSources: selectedTitleSharedSourceEntries(plan),
    generations: new Map([[assetId, current + 1]]),
  };

  assert.throws(() => assertSelectedTitleCurrent(title), (error) => {
    assert.ok(error instanceof AssetSourceError);
    assert.equal(error.assetId, assetId);
    assert.deepEqual(error.results, [{
      assetId, role: 'name-recipes', requested: 'standard', drawn: null,
      failures: [{ variant: 'shared', reason: 'load' }],
    }]);
    return true;
  });
});

test('no selected title is a provider-free no-op and performs no resource work', async () => {
  assert.equal(await prepareSelectedTitle(null, 'standard'), null);
});
