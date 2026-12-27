// P03 detached selection presentation with synthetic reference data.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createSelection, EMPTY_SELECTION, selectionData } from '../../js/selection.js';
import { prepareSelectionPresentation } from '../../js/selection_view.js';
import { restoreDeck, tilesOf } from '../../js/deck_state.js';

const P03_PRESENTATION_DESCRIPTOR = Object.freeze({
  contract: 'C02', version: 1, datasetId: 'pf-reference', datasetVersion: 'p03-presentation-r1',
  asOf: '2026-12-20', sha256: 'c'.repeat(64),
});
const P03_SUPPORTED_PAIR = Object.freeze({ formatId: 'tcg-p03-edison', banlistId: 'tcg-p03-list:2005-06-01' });
const P03_NONE_PAIR = Object.freeze({ formatId: null, banlistId: null });
const P03_UNSUPPORTED_PAIR = Object.freeze({ formatId: 'tcg-p03-unsupported', banlistId: 'tcg-p03-list:2005-06-01' });

function freezeTree(value) {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    for (const child of Object.values(value)) freezeTree(child);
    Object.freeze(value);
  }
  return value;
}

function makeReferenceFixture(scenario) {
  const calls = { load: 0, retry: 0, subscriptions: 0, deliveries: 0, resolve: 0, pool: 0,
    restriction: 0, format: 0, list: 0, formats: 0, lists: 0 };
  const unsupported = scenario === 'unsupported-unknown';
  const formats = unsupported ? [
        { id: 'ocg-p03-other-unsupported', name: 'Other Unsupported', region: 'OCG', current: false,
          poolCutoff: '2006-01-01', banlistId: 'ocg-p03-other-list:2020-01-01', status: 'unsupported', evidenceId: 'p03-e-other' },
        { id: 'tcg-p03-unsupported', name: 'Unsupported Format', region: 'TCG', current: false,
          poolCutoff: '2005-04-01', banlistId: 'tcg-p03-list:2005-06-01', status: 'unsupported', evidenceId: 'p03-e-unsupported' },
  ] : [
        { id: 'ocg-p03-edison', name: 'Edison Classic', region: 'OCG', current: true,
          poolCutoff: null, banlistId: 'ocg-p03-list:2020-01-01', status: 'supported', evidenceId: 'p03-e-format-ocg' },
        { id: 'tcg-p03-edison', name: 'Edison Classic', region: 'TCG', current: false,
          poolCutoff: '2005-04-01', banlistId: 'tcg-p03-list:2005-06-01', status: 'supported', evidenceId: 'p03-e-format-tcg' },
  ];
  const lists = unsupported ? [
        { id: 'ocg-p03-other-list:2020-01-01', name: 'Other List', region: 'OCG', effectiveDate: '2020-01-01',
          linkedFormatId: 'ocg-p03-other-unsupported', status: 'supported', coverage: 'complete', evidenceId: 'p03-e-other-list' },
        { id: 'tcg-p03-list:2005-06-01', name: 'Edison List', region: 'TCG', effectiveDate: '2005-06-01',
          linkedFormatId: 'tcg-p03-unsupported', status: 'supported', coverage: 'complete', evidenceId: 'p03-e-list' },
  ] : [
        { id: 'ocg-p03-list:2020-01-01', name: 'Edison List', region: 'OCG', effectiveDate: '2020-01-01',
          linkedFormatId: 'ocg-p03-edison', status: 'supported', coverage: 'complete', evidenceId: 'p03-e-list-ocg' },
        { id: 'tcg-p03-list:2005-06-01', name: 'Edison List', region: 'TCG', effectiveDate: '2005-06-01',
          linkedFormatId: 'tcg-p03-edison', status: 'supported', coverage: 'complete', evidenceId: 'p03-e-list' },
  ];
  const view = scenario === 'none-unavailable' ? null : {
    descriptor: P03_PRESENTATION_DESCRIPTOR,
    resolve(raw) {
      calls.resolve++;
      return raw === '31305911'
        ? { canonicalId: '31305911', match: 'primary' }
        : { canonicalId: null, match: 'unknown' };
    },
    pool(id, formatId, banlistId) {
      calls.pool++;
      if (id === null) return { state: 'unknown', via: formatId === null ? 'unlinked' : 'format',
        region: 'TCG', cutoff: null, releaseDate: null, reason: 'identity.unknown', evidenceId: null };
      if (unsupported) return { state: 'unknown', via: 'format', region: 'TCG', cutoff: null,
        releaseDate: null, reason: 'format.unsupported', evidenceId: 'p03-e-unsupported' };
      if (formatId !== null) return { state: 'in', via: 'format', region: 'TCG',
        cutoff: null, releaseDate: null, reason: 'format.member', evidenceId: 'p03-e-format-tcg' };
      if (banlistId !== null) return { state: 'in', via: 'linked', region: 'TCG',
        cutoff: '2005-04-01', releaseDate: '2004-01-01', reason: 'release.within-cutoff', evidenceId: 'p03-e-list' };
      return { state: 'unchecked', via: 'none', region: null, cutoff: null, releaseDate: null,
        reason: 'unchecked', evidenceId: null };
    },
    restriction(id, banlistId) {
      calls.restriction++;
      if (banlistId === null) return { state: 'unchecked', limit: null, reason: 'unchecked', evidenceId: null };
      if (id === null) return { state: 'unknown', limit: null, reason: 'identity.unknown', evidenceId: null };
      return { state: 'limited', limit: 1, reason: 'list.row', evidenceId: 'p03-e-limit' };
    },
    format(id) { calls.format++; return formats.find((record) => record.id === id) ?? null; },
    list(id) { calls.list++; return lists.find((record) => record.id === id) ?? null; },
    formats() { calls.formats++; return formats; },
    lists() { calls.lists++; return lists; },
  };
  let current = scenario === 'none-unavailable'
    ? Object.freeze({ state: 'unavailable', reason: 'fetch-failed', detail: 'synthetic offline fixture' })
    : Object.freeze({ state: 'ready', view });
  const listeners = new Set();
  const reference = {
    state: () => current,
    load() { calls.load++; return Promise.resolve(); },
    retry() { calls.retry++; return Promise.resolve(); },
    onChange(fn) { calls.subscriptions++; listeners.add(fn); return () => listeners.delete(fn); },
    publish(next) {
      current = Object.freeze(next);
      calls.deliveries++;
      for (const listener of [...listeners]) listener();
    },
  };
  return { reference, view, calls };
}

function makeCheckedProject(instance) {
  const deckRecord = freezeTree({
    version: 1,
    copies: [
      { copyId: 'copy-a', section: 'main', tileId: 'tile-a', editGroupId: 'group-card',
        artLinkId: 'link-card', kind: 'catalog', rawPasscode: '31305911', canonicalId: '31305911',
        artworkId: '83764718', sourceId: null },
      { copyId: 'copy-b', section: 'side', tileId: 'tile-b', editGroupId: 'group-card',
        artLinkId: 'link-card', kind: 'catalog', rawPasscode: '31305911', canonicalId: '31305911',
        artworkId: '83764719', sourceId: null },
      { copyId: 'copy-local', section: 'side', tileId: 'tile-local', editGroupId: 'group-local',
        artLinkId: null, kind: 'custom', rawPasscode: null, canonicalId: null, artworkId: null, sourceId: null },
    ],
    editGroups: [
      { editGroupId: 'group-card', sharingKey: { canonicalId: '31305911', artworkId: '83764718' },
        generator: { type: 'Effect', race: 'Warrior', typeline: null, customType: null } },
      { editGroupId: 'group-local', sharingKey: null,
        generator: { type: 'Effect', race: 'Warrior', typeline: null, customType: null } },
    ],
  });
  const nextDoc = restoreDeck({
    version: 1,
    copies: deckRecord.copies.map(({ sourceId, ...copy }) => copy),
    editGroups: { 'group-card': { defaultKey: '31305911:83764718' }, 'group-local': { defaultKey: null } },
  }, { instance });
  const tileRows = tilesOf(nextDoc);
  const tiles = new Map();
  const groups = new Map();
  for (const tile of tileRows) {
    const copies = deckRecord.copies.filter((copy) => copy.tileId === tile.tileId);
    tiles.set(tile.tileId, { tileId: tile.tileId, section: tile.section, editGroupId: tile.editGroupId,
      artLinkId: tile.artLinkId, kind: tile.kind, canonicalId: tile.canonicalId, artworkId: tile.artworkId,
      sourceId: copies[0].sourceId, copies });
    let group = groups.get(tile.editGroupId);
    if (!group) {
      group = { editGroupId: tile.editGroupId, kind: tile.kind, canonicalId: tile.canonicalId, copies: [], tiles: [] };
      groups.set(tile.editGroupId, group);
    }
    group.copies.push(...copies);
    group.tiles.push(tile.tileId);
  }
  return { deckRecord, nextDoc, owners: { tiles, groups, tileOrder: tileRows.map((tile) => tile.tileId), groupOrder: [...groups.keys()] } };
}

function makePreparedBinding(scenario, pair) {
  const fixture = makeReferenceFixture(scenario);
  const controller = createSelection({ reference: fixture.reference });
  const base = makeCheckedProject('p03-base');
  controller.deckChanged(base.nextDoc);
  const project = makeCheckedProject('p03-next');
  const data = pair.formatId === null && pair.banlistId === null
    ? EMPTY_SELECTION
    : selectionData(fixture.view, tilesOf(project.nextDoc), pair);
  const operation = Object.freeze({ id: 'p03-' + scenario + '-operation' });
  const token = controller.prepareProjectSelection({
    operation, nextDoc: project.nextDoc, deckRecord: project.deckRecord, owners: project.owners,
    data, reference: fixture.view,
  });
  const projection = controller.selectionPresentation(token, operation);
  return { fixture, controller, project, operation, token, projection };
}

function makePresentationInput(binding, { locale = 'en', faultedMarkers = [], tiles = null } = {}) {
  const scope = Object.freeze({
    operation: binding.operation, instance: binding.projection.instance,
    revision: binding.projection.revision, locale,
  });
  const defaults = [
    { tileId: 'tile-a', name: 'Mirror Adept', sectionName: 'Main Deck' },
    { tileId: 'tile-b', name: 'Mirror Adept', sectionName: 'Side Deck' },
    { tileId: 'tile-local', name: 'Local Token', sectionName: 'Side Deck' },
  ];
  const metadata = Object.freeze({
    scope,
    tiles: Object.freeze((tiles ?? defaults).map((row) => Object.freeze({ ...row }))),
    faultedMarkers: Object.freeze([...faultedMarkers]),
  });
  return { scope, metadata };
}

test('P03 prepared presentation keeps literal option order and checked tile text without mutation', () => {
  const binding = makePreparedBinding('supported-ready', P03_SUPPORTED_PAIR);
  const input = makePresentationInput(binding);
  const beforeCalls = JSON.stringify(binding.fixture.calls);
  const beforeState = binding.controller.getState();
  const beforePair = binding.controller.pair;

  const plan = prepareSelectionPresentation({ projection: binding.projection, ...input });

  assert.equal(plan.groupLabel, 'Format and Banlist');
  assert.deepEqual(plan.fields.map(({ kind, value, disabled, fullText, summaryHidden, note, hint }) =>
    [kind, value, disabled, fullText, summaryHidden, note, hint]), [
    ['format', 'tcg-p03-edison', false, 'TCG · Edison Classic · cutoff 2005-04-01', false, '', ''],
    ['list', 'tcg-p03-list:2005-06-01', false,
      'TCG · Edison List · effective 2005-06-01 · Edison Classic through 2005-04-01', false, '', ''],
  ]);
  assert.deepEqual(plan.fields[0].groups.map(({ region, options }) =>
    [region, options.map(({ value, label, status, selected, disabled }) => [value, label, status, selected, disabled])]), [
    ['TCG', [['tcg-p03-edison', 'TCG · Edison Classic · cutoff 2005-04-01', 'supported', true, false]]],
    ['OCG', [['ocg-p03-edison', 'OCG · Edison Classic · current through 2026-12-20', 'supported', false, false]]],
  ]);
  assert.deepEqual(plan.fields[1].groups.map(({ region, options }) =>
    [region, options.map(({ value, label, status, selected, disabled }) => [value, label, status, selected, disabled])]), [
    ['TCG', [['tcg-p03-list:2005-06-01', 'TCG · Edison List · effective 2005-06-01 · Edison Classic through 2005-04-01', 'supported', true, false]]],
    ['OCG', [['ocg-p03-list:2020-01-01', 'OCG · Edison List · effective 2020-01-01 · Edison Classic, current through 2026-12-20', 'supported', false, false]]],
  ]);
  assert.deepEqual(plan.fields.map(({ none }) => [none.value, none.selected, none.disabled]), [['', false, false], ['', false, false]]);
  assert.deepEqual(plan.notice, { hidden: true, busy: false, text: '',
    retry: { label: 'Retry', hidden: true, ariaDisabled: 'true' } });
  assert.deepEqual(plan.tiles.map(({ tileId, name, sectionName, groupRole, groupLabel, detail, detailHidden,
    hasDescription, marker, markerMeaning, markerFaulted }) =>
    [tileId, name, sectionName, groupRole, groupLabel, detail, detailHidden, hasDescription, marker, markerMeaning, markerFaulted]), [
    ['tile-a', 'Mirror Adept', 'Main Deck', 'group', 'Mirror Adept, Main Deck: quantity and status',
      'In pool for Edison Classic (TCG). List limit: 1. Evidence: p03-e-format-tcg, p03-e-limit.', false, true, 1, 'Limited', false],
    ['tile-b', 'Mirror Adept', 'Side Deck', 'group', 'Mirror Adept, Side Deck: quantity and status',
      'In pool for Edison Classic (TCG). List limit: 1. Evidence: p03-e-format-tcg, p03-e-limit.', false, true, 1, 'Limited', false],
    ['tile-local', 'Local Token', 'Side Deck', 'group', 'Local Token, Side Deck: quantity and status',
      'Not tied to a catalog card with verified identity. The results of the selected checks are unknown.',
      false, true, 'none', '', false],
  ]);
  // Focused private check: the detached plan carries localized hover text before activation.
  const expectedTooltips = {
    en: 'Limited: at most one copy allowed by the selected Banlist.',
    it: 'Limitata: al massimo una copia ammessa dalla Banlist selezionata.',
    fr: 'Limitée : un exemplaire maximum autorisé par la Banlist sélectionnée.',
    de: 'Limitiert: Höchstens eine Kopie ist laut ausgewählter Banlist erlaubt.',
    pt: 'Limitada: no máximo uma cópia permitida pela Banlist selecionada.',
  };
  for (const [locale, tooltip] of Object.entries(expectedTooltips)) {
    const localized = makePresentationInput(binding, { locale });
    const localizedPlan = prepareSelectionPresentation({ projection: binding.projection, ...localized });
    assert.equal(localizedPlan.tiles[0].markerTooltip, tooltip);
    assert.equal(localizedPlan.tiles[2].markerTooltip, '');
  }
  // Synthetic owner-confirmed asset-fault input; this does not assert that an icon was painted.
  const faultedInput = makePresentationInput(binding, { faultedMarkers: [1] });
  const faultedPlan = prepareSelectionPresentation({ projection: binding.projection, ...faultedInput });
  assert.equal(faultedPlan.tiles[0].marker, 1);
  assert.equal(faultedPlan.tiles[0].markerFaulted, true);
  assert.match(faultedPlan.tiles[0].detail, /The Limited icon could not be loaded\. Its text stands in for it\./);
  assert.equal(Object.isFrozen(plan), true);
  assert.equal(Object.isFrozen(plan.fields[0].groups[0].options[0]), true);
  assert.equal(Object.isFrozen(plan.tiles), true);
  assert.notStrictEqual(plan.tiles, input.metadata.tiles);
  assert.notStrictEqual(plan.tiles[0], input.metadata.tiles[0]);
  assert.strictEqual(binding.controller.getState(), beforeState);
  assert.strictEqual(binding.controller.pair, beforePair);
  assert.equal(JSON.stringify(binding.fixture.calls), beforeCalls);
  binding.controller.dispose();
});

test('P03 None/None unavailable presentation keeps empty selection and ordered markerless rows', () => {
  const binding = makePreparedBinding('none-unavailable', P03_NONE_PAIR);
  const input = makePresentationInput(binding, { locale: 'fr' });
  const beforeCalls = JSON.stringify(binding.fixture.calls);
  const beforeState = binding.controller.getState();

  const plan = prepareSelectionPresentation({ projection: binding.projection, ...input });

  assert.deepEqual(binding.projection.record, EMPTY_SELECTION);
  assert.equal(plan.locale, 'fr');
  assert.equal(plan.groupLabel, 'Format et Banlist');
  assert.deepEqual(plan.fields.map(({ value, label, disabled, fullText, summaryHidden, none, groups }) =>
    [value, label, disabled, fullText, summaryHidden, none.label, none.selected, none.disabled, groups.length]), [
    ['', 'Format', true, '', true, 'Aucun', true, false, 0],
    ['', 'Banlist', true, '', true, 'Aucun', true, false, 0],
  ]);
  assert.deepEqual(plan.notice, {
    hidden: false, busy: false,
    text: 'Les données de Format et de Banlist sont indisponibles (illisibles). Les vérifications qui en dépendent sont désactivées, et le deck et vos choix ne changent pas. Réessayez, ou choisissez Aucun pour effacer un choix.',
    retry: { label: 'Réessayer', hidden: false, ariaDisabled: 'false' },
  });
  assert.deepEqual(plan.tiles.map(({ tileId, name, sectionName, groupRole, groupLabel, detail, detailHidden,
    hasDescription, marker, markerMeaning, markerFaulted }) =>
    [tileId, name, sectionName, groupRole, groupLabel, detail, detailHidden, hasDescription, marker, markerMeaning, markerFaulted]), [
    ['tile-a', 'Mirror Adept', 'Main Deck', null, null, '', true, false, 'none', '', false],
    ['tile-b', 'Mirror Adept', 'Side Deck', null, null, '', true, false, 'none', '', false],
    ['tile-local', 'Local Token', 'Side Deck', null, null, '', true, false, 'none', '', false],
  ]);
  assert.equal(JSON.stringify(binding.fixture.calls), beforeCalls);
  assert.strictEqual(binding.controller.getState(), beforeState);
  binding.controller.dispose();
});

test('P03 held unsupported option remains selected and unknown pool keeps marker absent', () => {
  const binding = makePreparedBinding('unsupported-unknown', P03_UNSUPPORTED_PAIR);
  const input = makePresentationInput(binding);
  const beforeCalls = JSON.stringify(binding.fixture.calls);
  const beforeState = binding.controller.getState();

  const plan = prepareSelectionPresentation({ projection: binding.projection, ...input });

  assert.equal(plan.fields[0].value, 'tcg-p03-unsupported');
  assert.equal(plan.fields[0].fullText,
    'TCG · Unsupported Format · cutoff 2005-04-01 · unsupported');
  assert.deepEqual(plan.fields[0].describedBy, ['selection-format-note', 'selection-format-hint']);
  assert.equal(plan.fields[0].note, 'Unsupported: no reviewed facts, so every card is unknown for it.');
  assert.equal(plan.fields[0].hint, 'Unsupported entries stay listed but cannot be chosen: they have no reviewed facts.');
  assert.deepEqual(plan.fields[0].groups.map(({ region, options }) =>
    [region, options.map(({ value, status, selected, disabled }) => [value, status, selected, disabled])]), [
    ['TCG', [['tcg-p03-unsupported', 'unsupported', true, false]]],
    ['OCG', [['ocg-p03-other-unsupported', 'unsupported', false, true]]],
  ]);
  assert.deepEqual(plan.tiles.slice(0, 2).map(({ marker, markerMeaning, markerFaulted }) =>
    [marker, markerMeaning, markerFaulted]), [['none', '', false], ['none', '', false]]);
  assert.equal(plan.tiles[0].detail,
    'Pool unknown for Unsupported Format (TCG). Reason: the Format is unsupported, so it has no reviewed membership. ' +
    'List limit: 1. The limit is kept in the evidence but not shown: pool membership for the chosen Format is unknown. ' +
    'Evidence: p03-e-unsupported, p03-e-limit.');
  assert.equal(JSON.stringify(binding.fixture.calls), beforeCalls);
  assert.strictEqual(binding.controller.getState(), beforeState);
  binding.controller.dispose();
});

test('P03 presentation rejects malformed scope or metadata and never authorizes a stale projection', () => {
  const binding = makePreparedBinding('supported-ready', P03_SUPPORTED_PAIR);
  const input = makePresentationInput(binding);
  const { scope, metadata } = input;
  const wrongScope = Object.freeze({ ...scope, revision: scope.revision + 1 });
  const wrongInstanceScope = Object.freeze({ ...scope, instance: 'p03-reused-owner-id' });
  const wrongLocaleScope = Object.freeze({ ...scope, locale: 'xx' });
  const clonedScope = Object.freeze({ ...scope });
  const duplicateTiles = Object.freeze([metadata.tiles[0], metadata.tiles[0], metadata.tiles[2]]);
  const reorderedTiles = Object.freeze([metadata.tiles[1], metadata.tiles[0], metadata.tiles[2]]);
  const missingTiles = Object.freeze(metadata.tiles.slice(0, 2));
  const invalid = [
    [scope, Object.freeze({ ...metadata, scope: clonedScope })],
    [wrongScope, Object.freeze({ ...metadata, scope: wrongScope })],
    [wrongInstanceScope, Object.freeze({ ...metadata, scope: wrongInstanceScope })],
    [wrongLocaleScope, Object.freeze({ ...metadata, scope: wrongLocaleScope })],
    [scope, Object.freeze({ ...metadata, tiles: duplicateTiles })],
    [scope, Object.freeze({ ...metadata, tiles: reorderedTiles })],
    [scope, Object.freeze({ ...metadata, tiles: missingTiles })],
    [scope, Object.freeze({ ...metadata, faultedMarkers: Object.freeze(['not-a-marker']) })],
    [scope, Object.freeze({ ...metadata, faultedMarkers: Object.freeze([1, 1]) })],
  ];
  const beforeCalls = JSON.stringify(binding.fixture.calls);
  const beforeState = binding.controller.getState();
  const beforePair = binding.controller.pair;
  for (const [badScope, badMetadata] of invalid) {
    assert.throws(() => prepareSelectionPresentation({
      projection: binding.projection, scope: badScope, metadata: badMetadata,
    }), TypeError);
    assert.strictEqual(binding.controller.getState(), beforeState);
    assert.strictEqual(binding.controller.pair, beforePair);
  }
  assert.equal(JSON.stringify(binding.fixture.calls), beforeCalls);

  const plan = prepareSelectionPresentation({ projection: binding.projection, ...input });
  assert.equal(binding.controller.isPreparedCurrent(binding.token, binding.operation), true);
  assert.equal(Object.hasOwn(plan, 'operation'), false);
  assert.equal(Object.hasOwn(plan, 'token'), false);
  assert.equal(Object.hasOwn(plan, 'commit'), false);
  assert.equal(binding.controller.setFormat(P03_SUPPORTED_PAIR.formatId), true);
  assert.equal(binding.controller.isPreparedCurrent(binding.token, binding.operation), false);
  assert.equal(Object.isFrozen(plan), true);
  assert.equal(binding.controller.discardProjectSelection(binding.token, binding.operation), true);
  assert.equal(binding.controller.isPreparedCurrent(binding.token, binding.operation), false);
  binding.controller.dispose();
});
