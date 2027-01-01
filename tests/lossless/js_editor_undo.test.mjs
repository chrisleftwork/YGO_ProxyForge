// These tests cover the state underneath Card details. Browser integration
// exercises the shared Undo stack and the artwork editor's retained images.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createCompositionDraft } from '../../js/composition_controls.js';
import { compositionBase } from '../../js/model.js';

test('Undo restores a split pair with equal scales and an invalid field without rolling back revision', () => {
  const base = compositionBase({ frameType: 'pendulum-effect', pendScale: 5, level: 4 });
  const draft = createCompositionDraft({ base });
  draft.apply({ type: 'split', on: true });
  draft.apply({ type: 'input', key: 'level', raw: '99' });
  const beforeReset = draft.snapshot();
  draft.resetAll();
  assert.equal(draft.split, false);
  assert.equal(draft.validity().ok, true);
  const revision = draft.revision;
  draft.restore(beforeReset);
  assert.ok(draft.revision > revision);
  assert.equal(draft.split, true);
  assert.equal(draft.raw.level, '99');
  assert.equal(draft.validity().ok, false);
  assert.equal(draft.effective().level, 4);
});

test('Undo keeps generated values current and detaches marker choices from the snapshot', () => {
  const base = compositionBase({ frameType: 'link', linkArrows: [], atk: '1000' });
  const draft = createCompositionDraft({ base });
  draft.apply({ type: 'marker', action: 'toggle', code: 'TL' });
  const beforeReset = draft.snapshot();
  draft.resetAll();
  draft.rebase({ ...base, atk: '1500' });
  draft.restore(beforeReset);
  beforeReset.values.linkArrows.length = 0;
  assert.deepEqual(draft.effective().linkArrows, ['TL']);
  assert.equal(draft.effective().atk, '1500');
});
