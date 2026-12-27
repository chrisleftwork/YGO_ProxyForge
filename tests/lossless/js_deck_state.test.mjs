// Deck copies, the two exchange formats and the card counts: the real list parser, translations and
// pure deck modules, with a small card reference double and the written passcodes decoded here.
// Plain Node, no dependencies:
//   node --test tests/lossless/js_deck_state.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';

import { projectExchange, toYdk, toYdke } from '../../js/deck_exchange.js';
import {
  DeckStateError,
  MAX_DECK_COPIES,
  appendTiles,
  clearDeck,
  createDeck,
  moveTile,
  restoreDeck,
  sectionTotals,
  sequentialIds,
  setQuantities,
  setQuantity,
  snapshotOf,
  splitCopy,
  tilesOf,
  validateDeck,
} from '../../js/deck_state.js';
import { t } from '../../js/i18n.js';
import { parseDeckInput } from '../../js/parser.js';

const BLUE_EYES = '89631139';
const BLUE_EYES_ART = '89631140';
const ULTIMATE = '23995348';

const V_FILE = '#main\n89631139\n89631140\n#extra\n23995348\n!side\n89631139\n';
const V_LINK = 'ydke://o6lXBaSpVwU=!1CNuAQ==!o6lXBQ==!';
const V2_LINK = 'ydke://o6lXBaOpVwU=!!o6lXBQ==!';

// Which card owns each artwork passcode, and which cards are Tokens
const OWNERS = {
  [BLUE_EYES]: [BLUE_EYES, BLUE_EYES_ART],
  [ULTIMATE]: [ULTIMATE],
  21770261: ['21770261'], // Slime Token, with release dates
  22493812: ['22493812'], // Army Ant Token, with none
  73915052: ['73915052', '73915055'], // Sheep Token and its other artwork
  101: ['101', '103'],
  102: ['102', '103'],
  555: ['555'], // outside the reviewed Token coverage
  4294967296: ['4294967296'], // a primary that is no uint32 (one past the largest passcode)
};
const TOKENS = new Set(['21770261', '22493812', '73915052']);

// The card reference of contract C02, over the rows above
const reference = {
  descriptor: {
    contract: 'C02',
    version: 1,
    datasetId: 'pf-reference',
    datasetVersion: '2026-12-14.test1',
    asOf: '2026-12-14',
    sha256: '0'.repeat(64),
  },
  resolve(rawPasscode) {
    const code = rawPasscode.replace(/^0+/, '');
    const owners = Object.keys(OWNERS).filter((id) => OWNERS[id].includes(code));
    const found = (canonicalId, match) => ({ rawPasscode, canonicalId, artworkId: code, match });
    if (OWNERS[code]) return found(code, 'primary');
    if (owners.length === 1) return found(owners[0], 'alias');
    const match = owners.length > 1 ? 'ambiguous' : 'unknown';
    return { rawPasscode, canonicalId: null, artworkId: null, match };
  },
  tokenStatus(canonicalId) {
    if (!OWNERS[canonicalId] || canonicalId === '555') return 'unknown';
    return TOKENS.has(canonicalId) ? 'token' : 'nonToken';
  },
};

// One new tile of a catalog card as the app would add it
const catalog = (section, code, qty = 1, canonicalId = reference.resolve(code).canonicalId) => ({
  section,
  kind: 'catalog',
  canonicalId,
  artworkId: canonicalId && code,
  rawPasscode: code,
  qty,
});
const local = (section, kind, extra = {}) => ({
  section,
  kind,
  canonicalId: null,
  artworkId: null,
  rawPasscode: null,
  qty: 1,
  ...extra,
});

const importList = (doc, text, ids) =>
  appendTiles(doc, parseDeckInput(text).map((e) => catalog(e.section, e.raw, e.qty)), ids).doc;

const members = (doc, section) =>
  doc.copies.filter((c) => c.section === section).map((c) => [c.copyId, c.editGroupId]);

// Three arrays of little-endian uint32s, read without the code that wrote them
function decodeYdke(link) {
  assert.match(link, /^ydke:\/\/[A-Za-z0-9+/=]*![A-Za-z0-9+/=]*![A-Za-z0-9+/=]*!$/);
  return link
    .slice('ydke://'.length, -1)
    .split('!')
    .map((part) => {
      const bytes = Buffer.from(part, 'base64');
      assert.equal(bytes.length % 4, 0);
      return Array.from({ length: bytes.length / 4 }, (_, i) => String(bytes.readUInt32LE(i * 4)));
    });
}

const emitted = (projection) => [projection.sections.main, projection.sections.extra, projection.sections.side];
const omissions = (projection) =>
  projection.rows.filter((r) => r.code === null).map((r) => [r.copyId, r.reasons[0]]);

// P02-S
test('a repeated card keeps its copies, sections and shared edits through quantity and split', () => {
  const ids = sequentialIds();
  const start = importList(createDeck(), V2_LINK, ids);
  const [a, b, c] = start.copies.map((copy) => copy.copyId);
  const G = start.copies[0].editGroupId;
  assert.deepEqual(members(start, 'main'), [[a, G], [b, G]]);
  assert.deepEqual(members(start, 'side'), [[c, G]]);
  assert.deepEqual(start.copies.map((copy) => copy.artLinkId), [null, null, null]);
  const [mainTile] = tilesOf(start);

  const more = setQuantity(start, mainTile.tileId, 3, ids);
  assert.equal(more.added.length, 1);
  assert.ok(![a, b, c].includes(more.added[0]));
  assert.deepEqual(members(more.doc, 'main'), [[a, G], [b, G], [more.added[0], G]]);
  assert.deepEqual(members(more.doc, 'side'), [[c, G]]);
  const before = JSON.stringify(more.doc);
  assert.throws(
    () => setQuantity(more.doc, mainTile.tileId, 0, ids),
    (err) => err instanceof DeckStateError && err.code === 'quantity'
  );
  assert.equal(JSON.stringify(more.doc), before);

  const split = splitCopy(start, mainTile.tileId, ids);
  assert.equal(split.copyId, b);
  const moved = moveTile(split.doc, split.tileId, 'side', 'whole', ids).doc;
  const H = split.editGroupId;
  assert.notEqual(H, G);
  assert.deepEqual(members(moved, 'main'), [[a, G]]);
  assert.deepEqual(members(moved, 'side'), [[c, G], [b, H]]);
  assert.equal(tilesOf(moved).length, 3);
  assert.deepEqual(Object.keys(moved.editGroups).sort(), [G, H].sort());

  // An edit kept under H is b's alone
  const projection = projectExchange(snapshotOf(moved), { c02: reference, losses: { [H]: ['text'] } });
  assert.deepEqual(
    projection.rows.map((r) => [r.copyId, r.reasons]),
    [[a, []], [c, []], [b, ['text', 'split']]]
  );
});

// V with its Side copy edited apart (L), plus one of everything an exchange leaves out. `spoof` is
// what a saved or forged entry could claim: the passcode of a real card.
function editedDeck(spoof = {}) {
  const ids = sequentialIds();
  let doc = importList(createDeck(), V_FILE, ids);
  const side = tilesOf(doc).find((tile) => tile.section === 'side');
  const split = splitCopy(doc, side.tileId, ids);
  doc = split.doc;
  const added = {};
  // own: what no claim can change
  const add = (name, spec, own = {}) => {
    const out = appendTiles(doc, [{ ...spec, ...spoof, ...own }], ids);
    doc = out.doc;
    added[name] = tilesOf(doc).find((tile) => tile.tileId === out.tileIds[0]);
  };
  add('derivative', local('main', 'custom', { artworkId: BLUE_EYES }));
  add('slime', local('main', 'catalogToken', { canonicalId: '21770261', artworkId: '21770261' }));
  add('custom', local('main', 'custom'));
  doc = moveTile(doc, added.custom.tileId, 'extra', 'whole', ids).doc;
  add('monsterToken', local('side', 'blankMonsterToken'));
  add('nonMonsterToken', local('side', 'blankNonMonsterToken'));
  add('unresolved', local('side', 'catalog'), { rawPasscode: '21593997' });
  return { doc, added, losses: { [split.editGroupId]: ['upload', 'text'] }, edited: split.copyId };
}

// P02-E
test('exchanging V writes its passcodes, section by section, in both formats', () => {
  for (const source of [V_FILE, V_LINK]) {
    const doc = importList(createDeck(), source, sequentialIds());
    const projection = projectExchange(snapshotOf(doc), { c02: reference });
    assert.equal(toYdk(projection), V_FILE);
    assert.equal(toYdke(projection), V_LINK);
    assert.deepEqual(decodeYdke(toYdke(projection)), [[BLUE_EYES, BLUE_EYES_ART], [ULTIMATE], [BLUE_EYES]]);
    assert.deepEqual(omissions(projection), []);
    assert.deepEqual(projection.rows.flatMap((r) => r.reasons), []);
  }
});

test('the edited deck sends V, names every loss and never guesses a passcode', () => {
  const spoofed = { rawPasscode: BLUE_EYES, canonicalId: BLUE_EYES };
  for (const spoof of [{}, spoofed]) {
    const { doc, added, losses, edited } = editedDeck(spoof);
    assert.deepEqual(sectionTotals(doc), { main: 4, extra: 2, side: 4, total: 10 });
    const projection = projectExchange(snapshotOf(doc), { c02: reference, losses });
    assert.deepEqual(projection.totals.full, { main: 4, extra: 2, side: 4 });
    assert.deepEqual(projection.totals.projected, { main: 2, extra: 1, side: 1 });
    assert.equal(toYdk(projection), V_FILE);
    assert.equal(toYdke(projection), V_LINK);
    const copy = (name) => added[name].copyIds[0];
    // With a real card claimed for it, the unresolved entry's own digits still name no card
    assert.deepEqual(omissions(projection), [
      [copy('derivative'), 'custom'],
      [copy('slime'), 'token'],
      [copy('custom'), 'custom'],
      [copy('monsterToken'), 'token'],
      [copy('nonMonsterToken'), 'token'],
      [copy('unresolved'), 'unresolved'],
    ]);
    const eligible = projection.rows.find((r) => r.copyId === edited);
    assert.deepEqual([eligible.code, eligible.reasons], [BLUE_EYES, ['upload', 'text', 'split']]);
  }

  // Only what is left out: nothing to write
  const only = editedDeck(spoofed);
  const names = Object.values(only.added).map((tile) => tile.copyIds[0]);
  const leftOut = { ...only.doc, copies: only.doc.copies.filter((c) => names.includes(c.copyId)) };
  const projection = projectExchange(snapshotOf(leftOut), { c02: reference });
  assert.equal(projection.rows.length, 6);
  assert.equal(toYdk(projection), null);
  assert.equal(toYdke(projection), null);
});

test('Tokens and cards of uncertain origin are left out, whatever their number', () => {
  const ids = sequentialIds();
  // K8: dated, undated and alternate-artwork Tokens beside an edited card, and an entry that names
  // the Sheep Token by its artwork's passcode instead of its owner's
  const k8 = appendTiles(
    createDeck(),
    [
      ...['21770261', '22493812', '73915055', BLUE_EYES].map((code) => catalog('main', code)),
      catalog('main', '73915055', 1, '73915055'),
    ],
    ids
  ).doc;
  // The Token query is only ever put an owner's own passcode, never an artwork's
  const asked = [];
  const watched = {
    ...reference,
    tokenStatus: (canonicalId) => (asked.push(canonicalId), reference.tokenStatus(canonicalId)),
  };
  const tokens = projectExchange(snapshotOf(k8), {
    c02: watched,
    losses: { [k8.copies[3].editGroupId]: ['text'] },
  });
  assert.deepEqual(omissions(tokens), [
    ...k8.copies.slice(0, 3).map((c) => [c.copyId, 'token']),
    [k8.copies[4].copyId, 'unresolved'],
  ]);
  assert.deepEqual(asked, ['21770261', '22493812', '73915052', BLUE_EYES]);
  assert.equal(toYdk(tokens), '#main\n89631139\n#extra\n!side\n');
  assert.deepEqual(decodeYdke(toYdke(tokens)), [[BLUE_EYES], [], []]);

  // K9: outside coverage, an artwork two cards claim, another card's passcode, a known card whose
  // number is no uint32 (left out as unsupported, never wrapped)
  const k9 = appendTiles(
    createDeck(),
    [
      catalog('main', '555'),
      catalog('main', '103', 1, '101'),
      catalog('main', BLUE_EYES, 1, ULTIMATE),
      catalog('main', '4294967296', 1, '4294967296'),
    ],
    ids
  ).doc;
  const uncertain = projectExchange(snapshotOf(k9), { c02: reference });
  assert.deepEqual(
    uncertain.rows.map((r) => r.reasons[0]),
    ['token-unknown', 'ambiguous', 'conflict', 'unsupported']
  );
  assert.equal(toYdk(uncertain), null);
  assert.equal(toYdke(uncertain), null);
});

// P02-N: the words expected are written out here, never taken from the translations
const COUNTS = {
  en: [
    '1 unique card (1 total copy) ready.',
    '1 unique card (3 total copies) ready.',
    '2 unique cards (3 total copies) ready.',
    '0 cards',
    '1 card',
    '3 cards',
  ],
  it: [
    '1 carta unica (1 copia totale) pronta.',
    '1 carta unica (3 copie totali) pronta.',
    '2 carte uniche (3 copie totali) pronte.',
    '0 carte',
    '1 carta',
    '3 carte',
  ],
  fr: [
    '1 carte unique (1 exemplaire) prête.',
    '1 carte unique (3 exemplaires) prête.',
    '2 cartes uniques (3 exemplaires) prêtes.',
    '0 cartes',
    '1 carte',
    '3 cartes',
  ],
  de: [
    '1 einzigartige Karte (1 Kopie) bereit.',
    '1 einzigartige Karte (3 Kopien) bereit.',
    '2 einzigartige Karten (3 Kopien) bereit.',
    '0 Karten',
    '1 Karte',
    '3 Karten',
  ],
  pt: [
    '1 carta única (1 cópia no total) pronta.',
    '1 carta única (3 cópias no total) pronta.',
    '2 cartas únicas (3 cópias no total) prontas.',
    '0 cartas',
    '1 carta',
    '3 cartas',
  ],
};

test('card and copy counts agree with their words in every language', () => {
  const decks = ['1 46986414', '3 46986414', '2 46986414\n1 89631139'].map((text) =>
    appendTiles(
      createDeck(),
      parseDeckInput(text).map((e) => ({ ...local('main', 'catalog'), canonicalId: e.query, qty: e.qty })),
      sequentialIds()
    ).doc
  );
  const counts = (doc) => ({ unique: tilesOf(doc).length, copies: sectionTotals(doc).total });
  const badges = [clearDeck(decks[2]), decks[0], decks[1]];
  for (const [lang, expected] of Object.entries(COUNTS)) {
    const actual = [
      ...decks.map((doc) => t(lang, 'loadedSummary', counts(doc))),
      ...badges.map((doc) => t(lang, 'totalCardsBadge', { count: counts(doc).copies })),
    ];
    assert.deepEqual(actual, expected, lang);
  }
});


// P02-S: each case uses the proposed reducer with an operation-local ID source.
const runQuantityBatch = (doc, changes, ids) => setQuantities(doc, changes, ids).doc;

// Expected fresh IDs are literal and independent of the reducer's returned metadata.
function batchIds() {
  const calls = [];
  return {
    calls,
    ids: {
      copy: () => {
        const id = `new-copy-${calls.length + 1}`;
        calls.push(id);
        return id;
      },
      tile: () => { throw new Error('quantity must not allocate a tile'); },
      group: () => { throw new Error('quantity must not allocate a group'); },
      link: () => { throw new Error('quantity must not allocate a link'); },
    },
  };
}

function balancedBatchFixture() {
  const { doc, tileIds } = appendTiles(
    createDeck({ instance: 'batch-instance' }),
    [
      catalog('main', BLUE_EYES, 1),
      catalog('main', ULTIMATE, 1),
      local('main', 'custom', { qty: 3 }),
      local('side', 'blankMonsterToken', { qty: 9993 }),
    ],
    sequentialIds('base-')
  );
  assert.equal(doc.copies.length, 9998);
  return { doc, tileIds };
}

test('P02-S quantity batch uses final capacity and commits one revision', () => {
  for (const decreaseFirst of [false, true]) {
    const { doc, tileIds: [a, b, c] } = balancedBatchFixture();
    const beforeRows = doc.copies.map((row) => ({ ...row }));
    const beforeGroups = structuredClone(doc.editGroups);
    const requests = [{ tileId: a, qty: 3 }, { tileId: b, qty: 3 }, { tileId: c, qty: 1 }];
    if (decreaseFirst) requests.unshift(requests.pop());
    const { ids, calls } = batchIds();
    const next = runQuantityBatch(doc, requests, ids);
    assert.equal(next.instance, 'batch-instance');
    assert.equal(next.revision, doc.revision + 1);
    assert.equal(next.copies.length, 10000);
    assert.deepEqual(calls, ['new-copy-1', 'new-copy-2', 'new-copy-3', 'new-copy-4']);
    assert.deepEqual(next.copies.slice(0, 7).map((row) => row.copyId), [
      beforeRows[0].copyId, 'new-copy-1', 'new-copy-2',
      beforeRows[1].copyId, 'new-copy-3', 'new-copy-4', beforeRows[2].copyId,
    ]);
    for (const [index, original] of [[1, beforeRows[0]], [2, beforeRows[0]], [4, beforeRows[1]], [5, beforeRows[1]]]) {
      assert.deepEqual(next.copies[index], { ...original, copyId: next.copies[index].copyId, rawPasscode: null });
    }
    assert.deepEqual(next.copies.slice(7), beforeRows.slice(5));
    assert.deepEqual(next.editGroups, beforeGroups);
    assert.deepEqual(doc.copies, beforeRows);
    validateDeck(next);
  }
});

test('P02-S full-deck increase and offsetting decrease are accepted together', () => {
  const { doc, tileIds: [a, b] } = appendTiles(
    createDeck({ instance: 'full-batch' }),
    [catalog('main', BLUE_EYES, 1), local('side', 'custom', { qty: 9999 })],
    sequentialIds('full-')
  );
  const beforeRows = doc.copies.map((row) => ({ ...row }));
  const { ids, calls } = batchIds();
  const next = runQuantityBatch(doc, [{ tileId: a, qty: 2 }, { tileId: b, qty: 9998 }], ids);
  assert.equal(next.copies.length, MAX_DECK_COPIES);
  assert.equal(next.revision, doc.revision + 1);
  assert.deepEqual(calls, ['new-copy-1']);
  assert.deepEqual(next.copies[0], beforeRows[0]);
  assert.deepEqual(next.copies[1], { ...beforeRows[0], copyId: 'new-copy-1', rawPasscode: null });
  assert.deepEqual(next.copies.slice(2), beforeRows.slice(1, -1));
  assert.deepEqual(doc.copies, beforeRows);
  validateDeck(next);
});

test('P02-S rejected quantity batches preserve all rows and do not consume candidate IDs', () => {
  const { doc, tileIds: [a, b, c] } = balancedBatchFixture();
  const beforeRows = doc.copies.map((row) => ({ ...row }));
  const beforeGroups = structuredClone(doc.editGroups);
  const requests = [
    { batch: [{ tileId: a, qty: 2 }, { tileId: b, qty: 0 }], code: 'quantity' },
    { batch: [{ tileId: a, qty: 4 }], code: 'capacity' }, // 9998 + 3 = 10001
    { batch: [{ tileId: a, qty: 2 }, { tileId: a, qty: 1 }], code: 'invalid', reason: 'quantity-duplicate' },
    { batch: [{ tileId: a, qty: 2 }, { tileId: 'missing-tile', qty: 1 }], code: 'tile' },
    ...[-1, 1.5, Number.MAX_SAFE_INTEGER + 1, NaN, Infinity].map((qty) => ({ batch: [{ tileId: c, qty }], code: 'quantity' })),
  ];
  for (const { batch, code, reason } of requests) {
    const input = structuredClone(batch);
    const { ids, calls } = batchIds();
    assert.throws(
      () => runQuantityBatch(doc, batch, ids),
      (error) => error instanceof DeckStateError && error.code === code && (!reason || error.details.reason === reason)
    );
    assert.deepEqual(batch, input);
    assert.deepEqual(calls, []);
    assert.equal(doc.revision, 1);
    assert.deepEqual(doc.copies, beforeRows);
    assert.deepEqual(doc.editGroups, beforeGroups);
  }
});

test('P02-S empty and unchanged batch keeps the exact document', () => {
  const { doc, tileIds: [a, b, c] } = balancedBatchFixture();
  for (const batch of [[], [{ tileId: a, qty: 1 }, { tileId: b, qty: 1 }, { tileId: c, qty: 3 }]]) {
    const { ids, calls } = batchIds();
    assert.strictEqual(runQuantityBatch(doc, batch, ids), doc);
    assert.deepEqual(calls, []);
  }
});

test('P02-S noncontiguous tile members keep physical copy order and identity', () => {
  const made = appendTiles(
    createDeck({ instance: 'interleaved' }),
    [catalog('main', BLUE_EYES, 2), catalog('main', ULTIMATE, 1)],
    sequentialIds('interleave-')
  );
  const [a1, a2, b1] = made.doc.copies;
  const doc = restoreDeck({ ...made.doc, copies: [a1, b1, a2] }, { instance: 'interleaved' });
  const { ids, calls } = batchIds();
  const next = runQuantityBatch(doc, [{ tileId: made.tileIds[0], qty: 3 }], ids);
  assert.equal(next.revision, doc.revision + 1);
  assert.deepEqual(calls, ['new-copy-1']);
  assert.deepEqual(next.copies, [a1, b1, a2, { ...a2, copyId: 'new-copy-1', rawPasscode: null }]);
  assert.deepEqual(doc.copies, [a1, b1, a2]);
  validateDeck(next);
});

test('P02-S mixed no-op and changed entries report independent added and removed IDs', () => {
  const { doc, tileIds: [a, b, c] } = appendTiles(
    createDeck({ instance: 'mixed-batch' }),
    [catalog('main', BLUE_EYES, 2), catalog('main', ULTIMATE, 1), local('side', 'custom', { qty: 2 })],
    sequentialIds('mixed-')
  );
  const [a1, a2, b1, c1, c2] = doc.copies;
  const { ids, calls } = batchIds();
  const result = setQuantities(doc, [
    { tileId: a, qty: 2 }, { tileId: c, qty: 1 }, { tileId: b, qty: 2 },
  ], ids);
  assert.deepEqual(result.added, ['new-copy-1']);
  assert.deepEqual(result.removed, [c2.copyId]);
  assert.deepEqual(calls, ['new-copy-1']);
  assert.equal(result.doc.revision, doc.revision + 1);
  assert.deepEqual(result.doc.copies, [
    a1, a2, b1, { ...b1, copyId: 'new-copy-1', rawPasscode: null }, c1,
  ]);
  assert.deepEqual(doc.copies, [a1, a2, b1, c1, c2]);
  validateDeck(result.doc);
});

test('P02-S rejected colliding candidate IDs leave the document unchanged', () => {
  const { doc, tileIds: [a] } = appendTiles(
    createDeck({ instance: 'collision-batch' }),
    [catalog('main', BLUE_EYES, 1), catalog('main', ULTIMATE, 1)],
    sequentialIds('collision-')
  );
  const before = doc.copies.map((copy) => ({ ...copy }));
  const badSequences = [
    [doc.copies[1].copyId],
    [doc.copies[1].tileId],
    [doc.copies[1].editGroupId],
    ['staged-copy', 'staged-copy'],
    [''],
  ];
  for (const values of badSequences) {
    const calls = [];
    const candidateIds = { copy: () => { const value = values[calls.length]; calls.push(value); return value; } };
    const qty = values.length === 2 ? 3 : 2;
    assert.throws(
      () => setQuantities(doc, [{ tileId: a, qty }], candidateIds),
      (error) => error instanceof DeckStateError && error.code === 'invalid' && error.details.reason === 'copy-id'
    );
    assert.deepEqual(calls, values);
    assert.equal(doc.revision, 1);
    assert.deepEqual(doc.copies, before);
  }
});
