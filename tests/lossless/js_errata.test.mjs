// P12-T · js/errata.js precedence and locale handling (C06 v1, H1-H3).
// One table of the four approved cases, built from inline synthetic strings (O, T, C, FR, "My text": these
// certify no wording) for Sangan 26202165, opened through the production openGoatPack() and resolved with the
// production resolveTextRow()/effectiveText(). The C02 resolve is a stub that knows one primary. No browser,
// fixture file, source download or test-only hook:
//   node --test tests/lossless/js_errata.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';

import { openGoatPack, resolveTextRow, effectiveText } from '../../js/errata.js';

const SANGAN = '26202165';
const resolve = (raw) =>
  raw === SANGAN
    ? { rawPasscode: raw, canonicalId: SANGAN, artworkId: SANGAN, match: 'primary' }
    : { rawPasscode: raw, canonicalId: null, artworkId: null, match: 'unknown' };

async function goatPack(rows) {
  const bytes = new TextEncoder().encode(JSON.stringify({ schema: 1, rows }));
  return openGoatPack(bytes, { resolve, version: 'test1', sha256: createHash('sha256').update(bytes).digest('hex') });
}
const row = (source, locale, desc, evidenceId) => ({ canonicalId: SANGAN, source, locale, desc, evidenceId });

// Each case names the packs in force and the request, then the effective text, the layer it came from, the
// underlying source, the reason and whether the manual key is present. `afterReset` repeats the observation once
// the user has reset that field, which deletes only the manual key.
const CASES = [
  {
    name: 'H1 inherited GOAT in en with both sources: OCG wins, no gap',
    rows: [row('goat-ocg', 'en', 'O', 'test-o'), row('goat-tcg', 'en', 'T', 'test-t')],
    choice: null,
    globalMode: 'goat',
    locale: 'en',
    current: { locale: 'en', status: 'ok', desc: 'C', pendDesc: '' },
    manual: {},
    expect: { desc: 'O', from: 'history', source: 'goat-ocg', evidenceId: 'test-o', reason: null, hasManual: false },
  },
  {
    name: 'H1 only en TCG: manual text masks it, field Reset reveals it with ocg-unavailable',
    rows: [row('goat-tcg', 'en', 'T', 'test-t')],
    choice: null,
    globalMode: 'goat',
    locale: 'en',
    current: { locale: 'en', status: 'ok', desc: 'C', pendDesc: '' },
    manual: { desc: 'My text' },
    expect: { desc: 'My text', from: 'manual', source: 'goat-tcg', evidenceId: 'test-t', reason: 'ocg-unavailable', hasManual: true },
    afterReset: { desc: 'T', from: 'history', source: 'goat-tcg', evidenceId: 'test-t', reason: 'ocg-unavailable', hasManual: false },
  },
  {
    name: 'H2 fr requested with only en TCG: current FR, no history, translation-missing',
    rows: [row('goat-tcg', 'en', 'T', 'test-t')],
    choice: null,
    globalMode: 'goat',
    locale: 'fr',
    current: { locale: 'fr', status: 'ok', desc: 'FR', pendDesc: '' },
    manual: {},
    expect: { desc: 'FR', from: 'current', source: null, evidenceId: null, reason: 'translation-missing', hasManual: false },
  },
  {
    name: 'H3 explicit none under global Edison with an empty manual key: blank until Reset, then current with no warning',
    rows: [row('goat-tcg', 'en', 'T', 'test-t')],
    choice: 'none',
    globalMode: 'edison',
    locale: 'en',
    current: { locale: 'en', status: 'ok', desc: 'C', pendDesc: '' },
    manual: { desc: '' },
    expect: { desc: '', from: 'manual', source: null, evidenceId: null, reason: null, hasManual: true },
    afterReset: { desc: 'C', from: 'current', source: null, evidenceId: null, reason: null, hasManual: false },
  },
];

for (const c of CASES) {
  test(`P12-T ${c.name}`, async () => {
    const goat = await goatPack(c.rows);
    const observe = (manual) => {
      const built = resolveTextRow({
        editGroupId: 'G',
        choice: c.choice,
        globalMode: c.globalMode,
        requestedLocale: c.locale,
        current: c.current,
        manual,
        origin: 'catalog',
        canonicalId: SANGAN,
        packs: { edison: null, goat },
      });
      const text = effectiveText(built);
      assert.equal(text.pendDesc, '', 'the second box stays empty');
      assert.equal(built.choice, c.choice, 'the explicit or inherited choice is preserved');
      return {
        desc: text.desc,
        from: text.from.desc,
        source: built.history ? built.history.source : null,
        evidenceId: built.history ? built.history.evidenceId : null,
        reason: built.reason,
        hasManual: Object.hasOwn(built.manual, 'desc'),
      };
    };
    assert.deepEqual(observe(c.manual), c.expect, 'as requested');
    if (c.afterReset) {
      const { desc: _removed, ...kept } = c.manual;
      assert.deepEqual(observe(kept), c.afterReset, 'after Reset deletes only that manual key');
    }
  });
}
