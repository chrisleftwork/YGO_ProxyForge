// Ordinary typography planning and measured fit binding with synthetic font evidence.
// Run from the source root with node --test tests/lossless/js_ordinary_typography.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';

import {
  OrdinaryTextUnavailable,
  layoutPlannedEffectBox,
  planOrdinaryRole,
  planOrdinaryRoles,
  validTextFitResult,
} from '../../js/typography.js';

function face(fontId, version = 'synthetic-v1') {
  return {
    fontId,
    version,
    path: `synthetic-policy/${fontId}/${version}`,
    sha256: version === 'synthetic-v1' ? 'a'.repeat(64) : 'b'.repeat(64),
  };
}

function evidenceKey(fontId, text) {
  return JSON.stringify([fontId, text]);
}

function covered(paintText, styleId) {
  return { state: 'covered', paintText, styleId };
}

function makePolicy({ evidence = new Map(), identity = null, candidate = null } = {}) {
  const calls = [];
  let identityCalls = 0;
  return {
    calls,
    policy: {
      revision: 'synthetic-policy-r1',
      identity(fontId) {
        identityCalls += 1;
        return identity ? identity(fontId, identityCalls) : face(fontId);
      },
      candidate(faceIdentity, cluster) {
        calls.push([faceIdentity.fontId, cluster.text]);
        if (candidate) return candidate(faceIdentity, cluster, calls);
        return evidence.get(evidenceKey(faceIdentity.fontId, cluster.text)) ?? { state: 'unknown' };
      },
    },
  };
}

function roleInput(role, text, metricFontIds, { syntax = false, italic = false } = {}) {
  return { role, text, syntax, italic, metricFontIds };
}

test('keeps the metric primary and includes only an actually selected fallback', () => {
  const evidence = new Map([
    [evidenceKey('font:effect', 'A'), covered('A', 'synthetic-effect-r1')],
    [evidenceKey('font:effect', '●'), { state: 'missing' }],
    [evidenceKey('font:link_rating', '●'), covered('●', 'synthetic-link-r1')],
  ]);
  const { policy, calls } = makePolicy({ evidence });

  const plan = planOrdinaryRole(roleInput('desc', 'A●', ['font:effect']), policy);

  assert.deepEqual(plan.clusters.map(({ text, primaryId, fontId, styleId, start, end }) => ({
    text, primaryId, fontId, styleId, start, end,
  })), [
    { text: 'A', primaryId: 'font:effect', fontId: 'font:effect',
      styleId: 'synthetic-effect-r1', start: 0, end: 1 },
    { text: '●', primaryId: 'font:effect', fontId: 'font:link_rating',
      styleId: 'synthetic-link-r1', start: 1, end: 2 },
  ]);
  assert.deepEqual(plan.faces.map(({ fontId }) => fontId), ['font:effect', 'font:link_rating']);
  assert.deepEqual(calls, [
    ['font:effect', 'A'],
    ['font:effect', '●'],
    ['font:link_rating', '●'],
  ]);
});

test('keeps Ɐ and ∀ distinct while following the nominated OCG and Link-then-OCG routes', () => {
  const evidence = new Map([
    [evidenceKey('font:effect', 'Ɐ'), { state: 'missing' }],
    [evidenceKey('font:ocg', 'Ɐ'), covered('Ɐ', 'synthetic-ocg-2c6f')],
    [evidenceKey('font:effect', '∀'), covered('∀', 'synthetic-effect-2200')],
    [evidenceKey('font:effect', '●'), { state: 'missing' }],
    [evidenceKey('font:link_rating', '●'), { state: 'missing' }],
    [evidenceKey('font:ocg', '●'), covered('●', 'synthetic-ocg-25cf')],
  ]);
  const { policy, calls } = makePolicy({ evidence });

  const plan = planOrdinaryRole(roleInput('desc', 'Ɐ∀●', ['font:effect']), policy);

  assert.deepEqual(plan.clusters.map(({ text, primaryId, fontId, styleId, start, end }) => ({
    text, primaryId, fontId, styleId, start, end,
  })), [
    { text: 'Ɐ', primaryId: 'font:effect', fontId: 'font:ocg',
      styleId: 'synthetic-ocg-2c6f', start: 0, end: 1 },
    { text: '∀', primaryId: 'font:effect', fontId: 'font:effect',
      styleId: 'synthetic-effect-2200', start: 1, end: 2 },
    { text: '●', primaryId: 'font:effect', fontId: 'font:ocg',
      styleId: 'synthetic-ocg-25cf', start: 2, end: 3 },
  ]);
  assert.deepEqual(calls, [
    ['font:effect', 'Ɐ'], ['font:ocg', 'Ɐ'],
    ['font:effect', '∀'],
    ['font:effect', '●'], ['font:link_rating', '●'], ['font:ocg', '●'],
  ]);
  assert.deepEqual(plan.faces.map(({ fontId }) => fontId), ['font:effect', 'font:ocg']);
});

test('fails closed on unknown policy evidence, thrown policy errors, and exhausted misses', () => {
  const unknown = makePolicy({
    evidence: new Map([[evidenceKey('font:type_bold', '★'), { state: 'unknown' }]]),
  });
  assert.throws(
    () => planOrdinaryRole(roleInput('typeLine', '★', ['font:type_bold']), unknown.policy),
    (error) => error instanceof OrdinaryTextUnavailable
      && error.detail.reason === 'unknown-coverage-or-style'
      && error.detail.fontId === 'font:type_bold'
      && error.detail.start === 0 && error.detail.end === 1,
  );
  assert.deepEqual(unknown.calls, [['font:type_bold', '★']]);

  const sentinel = new Error('synthetic selected-policy failure');
  const thrown = makePolicy({ candidate: () => { throw sentinel; } });
  assert.throws(
    () => planOrdinaryRole(roleInput('typeLine', '★', ['font:type_bold']), thrown.policy),
    (error) => error === sentinel,
  );
  assert.deepEqual(thrown.calls, [['font:type_bold', '★']]);

  const exhausted = makePolicy({ candidate: () => ({ state: 'missing' }) });
  assert.throws(
    () => planOrdinaryRole(roleInput('typeLine', '★', ['font:type_bold']), exhausted.policy),
    (error) => error instanceof OrdinaryTextUnavailable && error.detail.reason === 'cluster-unavailable',
  );
  assert.deepEqual(exhausted.calls, [
    ['font:type_bold', '★'], ['font:link_rating', '★'], ['font:ocg', '★'],
  ]);
});

test('parses effect syntax only for effect roles and refuses a mixed-style cluster', () => {
  const literalText = '<b>A</b>';
  const literalEvidence = new Map();
  for (const scalar of new Set(Array.from(literalText))) {
    literalEvidence.set(
      evidenceKey('font:small_print', scalar),
      covered(scalar, 'synthetic-small-print-r1'),
    );
  }
  const { policy } = makePolicy({ evidence: literalEvidence });
  const literal = planOrdinaryRole(roleInput('passcode', literalText, ['font:small_print']), policy);
  assert.equal(literal.clusters.map(({ text }) => text).join(''), literalText);

  assert.throws(
    () => planOrdinaryRole(
      roleInput('desc', '<b>e</b>\u0301', ['font:effect'], { syntax: true }),
      policy,
    ),
    (error) => error instanceof OrdinaryTextUnavailable && error.detail.reason === 'mixed-cluster-style',
  );
});

test('deduplicates identities and reports roleIndex for unavailable and conflicting roles', () => {
  const stableEvidence = new Map([
    [evidenceKey('font:type_bold', 'A'), covered('A', 'synthetic-type-r1')],
    [evidenceKey('font:type_bold', '7'), covered('7', 'synthetic-type-r1')],
  ]);
  const stable = makePolicy({ evidence: stableEvidence });
  const plan = planOrdinaryRoles([
    roleInput('typeLine', 'A', ['font:type_bold']),
    roleInput('statValue', '7', ['font:type_bold']),
  ], stable.policy);
  assert.deepEqual(plan.faces.map(({ fontId }) => fontId), ['font:type_bold']);

  assert.throws(
    () => planOrdinaryRole(roleInput('typeLine', 'A', ['font:ocg']), stable.policy),
    TypeError,
  );

  const unavailableEvidence = new Map([
    [evidenceKey('font:type_bold', 'A'), covered('A', 'synthetic-type-r1')],
    [evidenceKey('font:small_print', 'x'), { state: 'missing' }],
    [evidenceKey('font:ocg', 'x'), { state: 'missing' }],
  ]);
  const unavailable = makePolicy({ evidence: unavailableEvidence });
  assert.throws(
    () => planOrdinaryRoles([
      roleInput('typeLine', 'A', ['font:type_bold']),
      roleInput('passcode', 'x', ['font:small_print']),
    ], unavailable.policy),
    (error) => error instanceof OrdinaryTextUnavailable
      && error.detail.reason === 'cluster-unavailable'
      && error.detail.role === 'passcode'
      && error.detail.roleIndex === 1,
  );

  const conflicting = makePolicy({
    evidence: stableEvidence,
    identity: (fontId, count) => face(fontId, `synthetic-v${count}`),
  });
  assert.throws(
    () => planOrdinaryRoles([
      roleInput('typeLine', 'A', ['font:type_bold']),
      roleInput('statValue', '7', ['font:type_bold']),
    ], conflicting.policy),
    (error) => error instanceof OrdinaryTextUnavailable
      && error.detail.reason === 'conflicting-face-identity'
      && error.detail.roleIndex === 1,
  );
});

test('binds exact planned clusters to measured row spans and rejects mismatched fit input', () => {
  const evidence = new Map([
    [evidenceKey('font:effect', 'A'), covered('A', 'synthetic-effect-r1')],
    [evidenceKey('font:effect', 'B'), covered('B', 'synthetic-effect-r1')],
  ]);
  const { policy } = makePolicy({ evidence });
  const box = {
    key: 'desc', text: 'A\nBB', syntax: false, italic: false,
    width: 100, maxHeight: 12, minSize: 10, maxSize: 10, shrink: false,
  };
  const plan = planOrdinaryRole(roleInput('desc', box.text, ['font:effect']), policy);
  const measuredCalls = [];
  const result = layoutPlannedEffectBox(box, plan, (clusters, size, metricFontIds) => {
    measuredCalls.push({ clusters, size, metricFontIds });
    const text = clusters.map(({ text }) => text).join('');
    return { advance: text.length, left: 0, right: text.length };
  });

  assert.deepEqual(result.rowSpans, [{ start: 0, end: 1 }, { start: 2, end: 4 }]);
  assert.deepEqual(
    { lines: result.fit.lines, shown: result.fit.shown, lost: result.fit.lost,
      omitted: result.fit.omitted, omittedRanges: result.fit.omittedRanges },
    { lines: 2, shown: 1, lost: 1, omitted: 2, omittedRanges: [[2, 4]] },
  );
  assert.equal(validTextFitResult(result.fit, box, result.rowSpans), true);
  assert.equal(validTextFitResult({
    ...result.fit, omitted: 1, omittedRanges: [[3, 4]],
  }, box, result.rowSpans), false);
  assert.equal(measuredCalls.length, 2);
  assert.deepEqual(measuredCalls.map(({ clusters, size, metricFontIds }) => ({
    spans: clusters.map(({ text, start, end }) => ({ text, start, end })), size, metricFontIds,
  })), [
    { spans: [{ text: 'A', start: 0, end: 1 }], size: 10, metricFontIds: ['font:effect'] },
    { spans: [{ text: 'B', start: 2, end: 3 }, { text: 'B', start: 3, end: 4 }],
      size: 10, metricFontIds: ['font:effect'] },
  ]);
  assert.strictEqual(result.rows[0].measure.selectedClusters, measuredCalls[0].clusters);
  assert.strictEqual(result.rows[1].measure.selectedClusters, measuredCalls[1].clusters);
  assert.strictEqual(result.rows[0].measure.selectedClusters[0], plan.clusters[0]);
  assert.deepEqual(result.rows[1].measure.selectedClusters, [plan.clusters[1], plan.clusters[2]]);

  assert.throws(
    () => layoutPlannedEffectBox({ ...box, text: 'A' }, plan, () => ({ advance: 1, left: 0, right: 1 })),
    TypeError,
  );
  assert.throws(
    () => layoutPlannedEffectBox(box, plan, () => null),
    (error) => error instanceof OrdinaryTextUnavailable && error.detail.reason === 'unmeasurable',
  );
});
