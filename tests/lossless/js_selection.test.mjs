// P03-1 · format and banlist marker table (TEST-PLAN r1, approved row). One node:test table against the production
// markerOf. Pool and restriction results are inline, shaped like the C02 results they stand for. Values come from the
// C02 shared checks K2, K6 and A05. Where a restriction limit is not named in those checks, it is marked synthetic.
// No second resolver, no fixture file, no DOM, no helper.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { markerOf } from '../../js/selection.js';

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
