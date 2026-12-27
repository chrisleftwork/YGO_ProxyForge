// P11-L · js/reference.js lookup (C02 v1 revision 2): identity, Token origin and regional clocks.
// One synthetic snapshot is built in memory from inline values, serialized, digested with node:crypto and
// opened through the production openSnapshot(). Expected values are written from the rules, not computed by
// the module. Negative cases recompute the digest, so only the structural check can reject them.
// Plain Node, no fixtures, no provider, no installed asset:
//   node --test tests/lossless/js_reference.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';

import { openSnapshot, ReferenceDataError } from '../../js/reference.js';

// Synthetic primaries. The ids and dates echo real cards only as labels for the rules under test.
const CARDS = {
  '4031928': { label: 'Change of Heart', tcg: '2002-05-01', ocg: null, state: 'nonToken' },
  '21323861': { label: 'Acid Rain', tcg: '2005-06-30', ocg: null, state: 'unknown' }, // uncovered by review
  '39674352': { label: 'Gogiga Gagagigo', tcg: '2004-07-01', ocg: '2005-03-17', state: 'nonToken' },
  '45151304': { label: 'Amduat Zenet', tcg: '2026-12-03', ocg: null, state: 'nonToken' },
  '21770261': { label: 'Slime Token', tcg: '2022-06-16', ocg: '2020-06-01', state: 'token' },
  '22493812': { label: 'Army Ant Token', tcg: null, ocg: null, state: 'token' },
  '73915052': { label: 'Sheep Token', tcg: '2006-04-28', ocg: '2006-08-10', state: 'token' },
  '83764719': { label: 'Monster Reborn', tcg: '2002-05-01', ocg: '1999-03-27', state: 'nonToken' },
  '89631139': { label: 'Blue-Eyes White Dragon', tcg: null, ocg: null, state: 'nonToken' },
  '5550002': { label: 'OCG equal day', tcg: null, ocg: '2005-04-09', state: 'nonToken' },
  '5550003': { label: 'OCG +1 day', tcg: null, ocg: '2005-04-10', state: 'nonToken' },
  '5550006': { label: 'after asOf', tcg: '2026-12-15', ocg: null, state: 'nonToken' },
};
const ALIASES = { '83764718': '83764719', '73915055': '73915052' }; // image -> owning primary
const AMBIGUOUS = ['9000001'];
const ASOF = '2026-12-14';

const numeric = (a, b) => a.length - b.length || (a < b ? -1 : a > b ? 1 : 0);
const IDS = Object.keys(CARDS).sort(numeric);
const ORD = new Map(IDS.map((id, k) => [id, k]));
const N = IDS.length;

function bitset(ordinals) {
  const bytes = Buffer.alloc((N + 7) >> 3);
  for (const o of ordinals) bytes[o >> 3] |= 1 << (o & 7);
  return bytes.toString('base64');
}

const EVIDENCE = [
  ['decision:p11l-goat-linked', 'decision', 'reviewed', 'synthetic linked TCG GOAT clock'],
  ['decision:p11l-ocg-goat-linked', 'decision', 'reviewed', 'synthetic linked OCG GOAT clock'],
  ['decision:p11l-rolling', 'decision', 'reviewed', 'synthetic current formats through asOf'],
  ['decision:p11l-standalone', 'decision', 'reviewed', 'synthetic standalone TCG list'],
  ['review:p11l-token-coverage', 'review', 'reviewed', 'synthetic reviewed Token coverage'],
  ['source:p11l-goat-membership', 'source', 'reviewed', 'synthetic explicit TCG GOAT membership'],
].map(([id, kind, status, reason]) => ({ id, kind, status, locator: null, reason, corrections: [] }))
  .sort((a, b) => (a.id < b.id ? -1 : 1));
const EV = new Map(EVIDENCE.map((e, k) => [e.id, k]));
const ev = (id) => EV.get(id);

function baseIndex() {
  const days = [...new Set(IDS.flatMap((id) => [CARDS[id].tcg, CARDS[id].ocg]).filter(Boolean))].sort();
  const dayIndex = (d) => (d === null ? -1 : days.indexOf(d));
  const covered = IDS.filter((id) => CARDS[id].state !== 'unknown').map((id) => ORD.get(id));
  const token = IDS.filter((id) => CARDS[id].state === 'token').map((id) => ORD.get(id));
  return {
    contract: 'C02',
    version: 1,
    datasetId: 'pf-reference',
    datasetVersion: 'p11l-synthetic.1',
    asOf: ASOF,
    schema: 1,
    cards: {
      ids: IDS,
      aliases: Object.entries(ALIASES)
        .sort(([a], [b]) => numeric(a, b))
        .map(([image, owner]) => [image, ORD.get(owner)]),
      ambiguous: AMBIGUOUS,
      noOwnImage: IDS.flatMap((id, k) => (CARDS[id].noOwnImage ? [k] : [])),
    },
    tokens: { covered: bitset(covered), token: bitset(token), evidence: ev('review:p11l-token-coverage') },
    days,
    release: {
      TCG: IDS.map((id) => dayIndex(CARDS[id].tcg)),
      OCG: IDS.map((id) => dayIndex(CARDS[id].ocg)),
    },
    formats: [
      {
        id: 'ocg-advanced', name: 'Advanced', region: 'OCG', current: true, poolCutoff: null,
        banlistId: 'ocg-advanced:2026-10-01', status: 'supported', evidence: ev('decision:p11l-rolling'),
        domain: 'listed', in: bitset([]), out: [], unknown: [],
      },
      {
        id: 'ocg-goat', name: 'OCG Goat', region: 'OCG', current: false, poolCutoff: '2005-04-09',
        banlistId: 'ocg-goat:2005-03-01', status: 'supported', evidence: ev('decision:p11l-ocg-goat-linked'),
        domain: 'listed', in: bitset([]), out: [], unknown: [],
      },
      {
        id: 'tcg-advanced', name: 'Advanced', region: 'TCG', current: true, poolCutoff: null,
        banlistId: 'tcg-advanced:2026-10-19', status: 'supported', evidence: ev('decision:p11l-rolling'),
        domain: 'listed', in: bitset([]), out: [], unknown: [],
      },
      {
        id: 'tcg-goat', name: 'Goat', region: 'TCG', current: false, poolCutoff: '2005-08-20',
        banlistId: 'tcg-goat:2005-04-01', status: 'supported', evidence: ev('source:p11l-goat-membership'),
        domain: 'listed', in: bitset([ORD.get('21323861')]), out: [], unknown: [],
      },
    ],
    lists: [
      {
        id: 'ocg-advanced:2026-10-01', name: 'Advanced OCG 2026-10-01', region: 'OCG', effectiveDate: '2026-10-01',
        linkedFormatId: 'ocg-advanced', status: 'supported', coverage: 'complete', evidence: ev('decision:p11l-rolling'),
        rows: [], unknown: [],
      },
      {
        id: 'ocg-goat:2005-03-01', name: 'OCG Goat 2005-03-01', region: 'OCG', effectiveDate: '2005-03-01',
        linkedFormatId: 'ocg-goat', status: 'supported', coverage: 'complete', evidence: ev('decision:p11l-ocg-goat-linked'),
        rows: [], unknown: [],
      },
      {
        id: 'tcg-advanced:2026-10-19', name: 'Advanced TCG 2026-10-19', region: 'TCG', effectiveDate: '2026-10-19',
        linkedFormatId: 'tcg-advanced', status: 'supported', coverage: 'complete', evidence: ev('decision:p11l-rolling'),
        rows: [], unknown: [],
      },
      {
        id: 'tcg-goat:2005-04-01', name: 'Goat 2005-04-01', region: 'TCG', effectiveDate: '2005-04-01',
        linkedFormatId: 'tcg-goat', status: 'supported', coverage: 'complete', evidence: ev('decision:p11l-goat-linked'),
        rows: [], unknown: [],
      },
      {
        id: 'tcg-synthetic-standalone:2005-04-01', name: 'Synthetic standalone 2005-04-01', region: 'TCG',
        effectiveDate: '2005-04-01', linkedFormatId: null, status: 'supported', coverage: 'complete',
        evidence: ev('decision:p11l-standalone'), rows: [], unknown: [],
      },
    ].sort((a, b) => (a.id < b.id ? -1 : 1)),
    evidence: EVIDENCE,
  };
}

// Serialize, digest the exact bytes and return the pair the production loader receives.
function pair(index) {
  const bytes = Buffer.from(JSON.stringify(index) + '\n', 'utf8');
  const sha256 = createHash('sha256').update(bytes).digest('hex');
  const manifest = JSON.stringify({
    contract: 'C02', version: 1, datasetId: 'pf-reference', datasetVersion: index.datasetVersion, asOf: index.asOf, sha256,
  });
  return { manifest, index: bytes };
}

const open = (index) => openSnapshot(pair(index));

async function rejects(promise, reason) {
  await assert.rejects(promise, (err) => {
    assert.ok(err instanceof ReferenceDataError, `expected ReferenceDataError, got ${err && err.name}`);
    assert.equal(err.reason, reason, err.detail);
    return true;
  });
}

test('identity: raw text is kept, leading zeros are stripped only for lookup, a primary beats its alias', async () => {
  const view = await open(baseIndex());
  assert.deepEqual(view.resolve('04031928'), { rawPasscode: '04031928', canonicalId: '4031928', artworkId: '4031928', match: 'primary' });
  assert.deepEqual(view.resolve('4031928'), { rawPasscode: '4031928', canonicalId: '4031928', artworkId: '4031928', match: 'primary' });
  assert.deepEqual(view.resolve('83764718'), { rawPasscode: '83764718', canonicalId: '83764719', artworkId: '83764718', match: 'alias' });
  assert.deepEqual(view.resolve('83764719'), { rawPasscode: '83764719', canonicalId: '83764719', artworkId: '83764719', match: 'primary' });
  assert.deepEqual(view.resolve('73915055'), { rawPasscode: '73915055', canonicalId: '73915052', artworkId: '73915055', match: 'alias' });
  assert.equal(view.artwork('83764719', '83764718'), '83764718');
  assert.equal(view.artwork('83764719', '4031928'), null);
});

test('unknown, malformed, zero and ambiguous codes return null IDs and never a guessed owner', async () => {
  const view = await open(baseIndex());
  assert.deepEqual(view.resolve('9000001'), { rawPasscode: '9000001', canonicalId: null, artworkId: null, match: 'ambiguous' });
  for (const raw of ['9000002', '0', '00', '-1', '12ab', ' 4031928', '4031928 ', '', '4031928.0']) {
    assert.deepEqual(
      view.resolve(raw),
      { rawPasscode: raw, canonicalId: null, artworkId: null, match: 'unknown' },
      `raw ${JSON.stringify(raw)}`,
    );
  }
});

test('Token origin: owner-checked, uncovered and alias keys stay unknown, no default negative', async () => {
  const view = await open(baseIndex());
  assert.equal(view.tokenStatus('21770261'), 'token'); // dated Token
  assert.equal(view.tokenStatus('22493812'), 'token'); // undated Token
  assert.equal(view.tokenStatus('73915052'), 'token'); // Sheep Token primary
  assert.equal(view.tokenStatus('89631139'), 'nonToken'); // reviewed ordinary monster
  assert.equal(view.tokenStatus('21323861'), 'unknown'); // outside reviewed coverage
  assert.equal(view.tokenStatus('73915055'), 'unknown'); // raw alias as a non-primary key
  assert.equal(view.tokenStatus('9000002'), 'unknown'); // absent
  assert.equal(view.tokenStatus(null), 'unknown');
  const r = view.resolve('73915055');
  assert.equal(view.tokenStatus(r.canonicalId), 'token'); // resolve first, then classify the owner
});

test('an alias that duplicates a primary is rejected as invalid data', async () => {
  const index = baseIndex();
  index.cards.aliases.push(['4031928', ORD.get('83764719')]);
  index.cards.aliases.sort((a, b) => numeric(a[0], b[0]));
  await rejects(open(index), 'index-invalid');
});

test('a broken format-list link is rejected even when the digest is recomputed', async () => {
  const index = baseIndex();
  index.formats.find((f) => f.id === 'tcg-goat').banlistId = 'tcg-goat:2005-04-02';
  await rejects(open(index), 'broken-reference');
});

test('linked TCG clock: Acid Rain (2005-06-30) is in against the linked GOAT cutoff 2005-08-20', async () => {
  const view = await open(baseIndex());
  assert.deepEqual(
    pick(view.pool('21323861', null, 'tcg-goat:2005-04-01')),
    { state: 'in', via: 'linked', region: 'TCG', cutoff: '2005-08-20', releaseDate: '2005-06-30', evidenceId: 'decision:p11l-goat-linked' },
  );
});

test('standalone TCG clock: the same card is out against its own effective day 2005-04-01', async () => {
  const view = await open(baseIndex());
  assert.deepEqual(
    pick(view.pool('21323861', null, 'tcg-synthetic-standalone:2005-04-01')),
    { state: 'out', via: 'unlinked', region: 'TCG', cutoff: '2005-04-01', releaseDate: '2005-06-30', evidenceId: 'decision:p11l-standalone' },
  );
});

test('explicit format membership: Acid Rain is in via the format, with no list clock or release day', async () => {
  const view = await open(baseIndex());
  assert.deepEqual(
    pick(view.pool('21323861', 'tcg-goat', null)),
    { state: 'in', via: 'format', region: 'TCG', cutoff: null, releaseDate: null, evidenceId: 'source:p11l-goat-membership' },
  );
});

test('OCG linked cutoff 2005-04-09 is inclusive; one day later is out', async () => {
  const view = await open(baseIndex());
  const equal = view.pool('5550002', null, 'ocg-goat:2005-03-01');
  assert.deepEqual(pick(equal), { state: 'in', via: 'linked', region: 'OCG', cutoff: '2005-04-09', releaseDate: '2005-04-09', evidenceId: 'decision:p11l-ocg-goat-linked' });
  const next = view.pool('5550003', null, 'ocg-goat:2005-03-01');
  assert.deepEqual(pick(next), { state: 'out', via: 'linked', region: 'OCG', cutoff: '2005-04-09', releaseDate: '2005-04-10', evidenceId: 'decision:p11l-ocg-goat-linked' });
  assert.equal(view.pool('39674352', null, 'ocg-goat:2005-03-01').state, 'in'); // Gogiga Gagagigo, OCG 2005-03-17
});

test('rolling current formats use asOf 2026-12-14 as the cutoff: Amduat Zenet 2026-12-03 is in, 2026-12-15 is out', async () => {
  const view = await open(baseIndex());
  assert.deepEqual(
    pick(view.pool('45151304', null, 'tcg-advanced:2026-10-19')),
    { state: 'in', via: 'rolling', region: 'TCG', cutoff: ASOF, releaseDate: '2026-12-03', evidenceId: 'decision:p11l-rolling' },
  );
  assert.equal(view.pool('5550006', null, 'tcg-advanced:2026-10-19').state, 'out');
  assert.equal(view.format('tcg-advanced').poolCutoff, null);
});

test('a missing release date is unknown with release.missing; the verified list cutoff is still reported', async () => {
  const view = await open(baseIndex());
  assert.deepEqual(
    pick(view.pool('22493812', null, 'tcg-goat:2005-04-01')),
    { state: 'unknown', via: 'linked', region: 'TCG', cutoff: '2005-08-20', releaseDate: null, evidenceId: 'decision:p11l-goat-linked' },
  );
  assert.equal(view.pool('22493812', null, 'tcg-goat:2005-04-01').reason, 'release.missing');
});

test('an unknown identity is unknown on every list axis, never out or in', async () => {
  const view = await open(baseIndex());
  assert.equal(view.pool('9000002', null, 'tcg-goat:2005-04-01').state, 'unknown');
  assert.equal(view.pool('9000002', null, 'tcg-goat:2005-04-01').reason, 'identity.unknown');
});

function pick(result) {
  const { state, via, region, cutoff, releaseDate, evidenceId } = result;
  return { state, via, region, cutoff, releaseDate, evidenceId };
}
