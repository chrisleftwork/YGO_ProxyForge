import assert from 'node:assert/strict';
import test from 'node:test';
import { hasConflictingCutoutDraft, planCutoutGroups } from '../../js/cutout/cards.js';

const original = Object.freeze({ attachmentId: 'sha256:' + '1'.repeat(64), width: 64, height: 64,
  mime: 'image/png', byteLength: 512 });
const model = Object.freeze({ frameType: 'normal', isPendulum: false, border: 'normal' });
const entries = [
  { tileId: 'main', editGroupId: 'shared' },
  { tileId: 'side', editGroupId: 'shared' },
  { tileId: 'other', editGroupId: 'other' },
];
const item = (index, changes = {}) => ({ target: { ...entries[index], original, ...changes }, maskId: 'accepted',
  choices: { foreground: 'add', background: 'skip' } });
const ownerOf = ({ stale, opening, changeModel }) => stale ? null : { opening, item: { model: changeModel ?? model } };

test('full linked scope and an independent card produce one eligible write per edit group', () => {
  const { eligible, review } = planCutoutGroups([item(0), item(2), item(1)], entries, ownerOf);
  assert.deepEqual([...eligible.keys()], ['shared', 'other']);
  assert.deepEqual(eligible.get('shared').entries.map(({ index }) => index), [0, 2]);
  assert.deepEqual(eligible.get('shared').scope, entries.slice(0, 2));
  assert.deepEqual(review, []);
});

test('a linked alternate with another source, a stale target or a duplicate request cannot partially apply', () => {
  const differentOriginal = { ...original, attachmentId: 'sha256:' + '2'.repeat(64) };
  for (const second of [item(1, { original: differentOriginal }), item(1, { stale: true }), item(0)]) {
    const { eligible, review } = planCutoutGroups([item(0), second, item(2)], entries, ownerOf);
    assert.deepEqual([...eligible.keys()], ['other']);
    assert.equal(review[0].target.tileId, 'main');
  }
});

test('a linked group must agree on mask, slot choices and card geometry', () => {
  for (const other of [
    { ...item(1), maskId: 'other-selection' },
    { ...item(1), choices: { foreground: 'replace', background: 'skip' } },
    item(1, { changeModel: { ...model, isPendulum: true, pendulumSize: 'large' } }),
  ]) {
    const { eligible, review } = planCutoutGroups([item(0), other], entries, ownerOf);
    assert.equal(eligible.size, 0);
    assert.equal(review.length, 2);
  }
});

test('pending or differently accepted edits veto auto-apply, but the same accepted mask does not', () => {
  assert.equal(hasConflictingCutoutDraft(null, 'accepted'), false);
  assert.equal(hasConflictingCutoutDraft({ acceptedMaskId: 'accepted' }, 'accepted'), false);
  assert.equal(hasConflictingCutoutDraft({ acceptedMaskId: 'hand-correction' }, 'accepted'), true);
  assert.equal(hasConflictingCutoutDraft({ acceptedMaskId: 'accepted', pending: { resultKey: 'raw' } }, 'accepted'), true);
});
