/**
 * PDF job controller (C04 v1): one controller for both engines (the browser's jsPDF and the local
 * Python server). It freezes nothing itself: the caller seals the job at the click (snapshot,
 * requested quality, settings and their save order). The controller runs attempts through an
 * engine adapter, pauses on the first required Hi-Fi failure, counts failed Retry rounds, offers
 * mixed quality only after two failed retries or 30 seconds and only with explicit consent to the
 * complete current disclosure, and is the only place that downloads a PDF or saves the click's
 * settings. Adapters return candidates and evidence; they never download, save or choose a policy.
 *
 * An adapter is { run({ jobId, attempt, policy, approved, signal, onFirstFailure }) } resolving to
 * { kind: 'pdf', blob } (a complete candidate for exactly that plan), { kind: 'issues', issues }
 * (typed required-source failures, complete) or { kind: 'plan-changed', issues } (mixed only: the
 * complete current requested-plan failures, [] when everything recovered). Anything it throws is a
 * transport or generic failure: it never establishes a failed Hi-Fi set. onFirstFailure(issue)
 * may report the first typed Hi-Fi failure before the attempt completes (the browser does).
 * An issue is { assetId, copyIds, failures: [{ variant, reason }], standardUsable }.
 */

/** Failed Retry rounds after which mixed quality can be offered. */
export const MIXED_AFTER_RETRIES = 2;
/** Milliseconds after the first required Hi-Fi failure after which mixed quality can be offered. */
export const MIXED_AFTER_MS = 30000;

const hasLossless = (issue) => issue.failures.some((f) => f.variant === 'lossless');
const orderedSet = (rows) =>
  rows
    .map((i) => ({ assetId: i.assetId, copyIds: [...i.copyIds].sort() }))
    .sort((a, b) => (a.assetId < b.assetId ? -1 : a.assetId > b.assetId ? 1 : 0));
const sortedSet = (issues) => orderedSet(issues.filter(hasLossless));
const setKey = (set) => JSON.stringify(set);
const sourceFailureReasons = new Set(['missing', 'load', 'decode', 'invalid', 'timeout']);

function copyIssue(issue) {
  return { ...issue, copyIds: [...issue.copyIds], failures: issue.failures.map((failure) => ({ ...failure })) };
}

function immutableIssue(issue) {
  const copy = copyIssue(issue);
  return Object.freeze({ ...copy, copyIds: Object.freeze(copy.copyIds),
    failures: Object.freeze(copy.failures.map((failure) => Object.freeze(failure))) });
}

/** The exact variants required for a complete checked quality assessment. */
export function checkedQualityVariants(requirement, requested) {
  if (requirement.variants === 'shared') return ['shared'];
  if (requirement.variants !== 'paired') throw new TypeError('Unknown checked source variants');
  if (requested === 'lossless') return ['lossless', 'standard'];
  if (requested === 'standard') return ['standard'];
  throw new TypeError('Unknown checked requested quality');
}

function sameCopyOrder(left, right) {
  return Array.isArray(left) && left.length === right.length &&
    right.every((id, index) => Object.hasOwn(left, index) && left[index] === id);
}

/** Validate the full ordered source/variant closure, including successful
 * checks. A failed Hi-Fi row alone cannot establish that Lo-Fi is usable. */
export function checkedQualityIssues(requirements, requested, policy, checks) {
  if (!['requested', 'all-standard'].includes(policy) || !Array.isArray(checks) || !Object.isFrozen(checks)) {
    throw new TypeError('Incomplete checked quality assessment');
  }
  let index = 0;
  const issues = [];
  for (const requirement of requirements) {
    const reasons = new Map();
    for (const variant of checkedQualityVariants(requirement, requested)) {
      const row = checks[index++];
      if (!row || !Object.isFrozen(row) || row.assetId !== requirement.assetId || row.variant !== variant ||
          !Object.isFrozen(row.copyIds) || !sameCopyOrder(row.copyIds, requirement.copyIds) ||
          (row.reason !== null && !sourceFailureReasons.has(row.reason))) {
        throw new TypeError('Incomplete checked quality assessment');
      }
      reasons.set(variant, row.reason);
    }
    const selected = requirement.variants === 'shared' ? 'shared' : policy === 'all-standard' ? 'standard' : requested;
    if (reasons.get(selected) === null) continue;
    const failures = [Object.freeze({ variant: selected, reason: reasons.get(selected) })];
    let standardUsable = null;
    if (selected === 'lossless') {
      standardUsable = reasons.get('standard') === null;
      if (!standardUsable) failures.push(Object.freeze({ variant: 'standard', reason: reasons.get('standard') }));
    }
    issues.push(Object.freeze({ assetId: requirement.assetId, copyIds: Object.freeze([...requirement.copyIds]),
      failures: Object.freeze(failures), standardUsable }));
  }
  if (index !== checks.length) throw new TypeError('Extra checked quality assessment rows');
  return Object.freeze(issues);
}

/** Mixed requires the exact currently failed Hi-Fi set, with usable standard
 * counterparts and at least one retained Hi-Fi source. */
export function checkedMixedMatches(requirements, issues, approved) {
  const paired = requirements.filter((req) => req.variants === 'paired');
  return issues.length > 0 && issues.length < paired.length &&
    issues.every((issue) => issue.standardUsable === true &&
      issue.failures.length === 1 && issue.failures[0].variant === 'lossless') &&
    setKey(sortedSet(issues)) === setKey(orderedSet(approved));
}

/**
 * @param {{ now?: () => number, setTimer?: (fn: Function, ms: number) => any,
 *   clearTimer?: (id: any) => void, download: (blob: Blob, filename: string) => void,
 *   saveSettings: (settings: object, order: number) => void,
 *   onUpdate?: (view: object) => void, onEnd?: (outcome: object) => void,
 *   log?: (event: object) => void }} deps
 */
export function createPdfJobController(deps) {
  const now = deps.now ?? (() => performance.now());
  const setTimer = deps.setTimer ?? ((fn, ms) => setTimeout(fn, ms));
  const clearTimer = deps.clearTimer ?? ((id) => clearTimeout(id));
  const log = deps.log ?? (() => {});
  let live = null;
  // Checked resources can outlive a cancelled attempt until the adapter settles.
  // Keep their failed disposers even after a terminal outcome or a stale result.
  const pendingCheckedAttempts = new Set();
  const pendingCleanups = new Map();
  let settlingChecked = false;

  const trace = (type, extra = {}) => {
    if (!live) return;
    log({ type, jobId: live.job.jobId, attempt: live.attempt, revision: live.revision, at: now(), ...extra });
  };

  const isCurrent = (owner, attempt) => live === owner && !owner.outcome && owner.running?.attempt === attempt;

  function hiFiIssues() {
    return (live.assessment?.issues ?? []).filter(hasLossless);
  }

  /** Why mixed cannot be offered now (null: it can), once the threshold is reached. */
  function mixedBlock() {
    if (pendingCleanups.size) return 'incomplete';
    const a = live.assessment;
    if (!a || !a.complete) return 'incomplete';
    const hiFi = a.issues.filter(hasLossless);
    if (hiFi.length === 0) return a.issues.length === 0 ? 'recovered' : 'no-hifi';
    if (a.issues.some((i) => !hasLossless(i) || i.failures.some((f) => f.variant !== 'lossless'))) {
      return 'not-replaceable';
    }
    if (hiFi.some((i) => i.standardUsable !== true)) return 'not-replaceable';
    const failed = new Set(hiFi.map((i) => i.assetId));
    const paired = live.job.requirements.filter((r) => r.variants === 'paired');
    if (paired.length > 0 && paired.every((r) => failed.has(r.assetId))) return 'all-lofi';
    return null;
  }

  function actions() {
    if (!live || live.outcome) {
      return { retry: false, allStandard: false, mixed: false, approve: false, decline: false, cancel: false };
    }
    if (pendingCleanups.size) {
      return { retry: live.paused && !live.running, allStandard: false, mixed: false, approve: false, decline: false, cancel: true };
    }
    if (live.queued) {
      return { retry: false, allStandard: false, mixed: false, approve: false, decline: false, cancel: true };
    }
    const running = live.running;
    const hiFi = hiFiIssues().length > 0;
    const paused = live.paused && (!live.job.singleNative || !running);
    const mixedOk = live.thresholdReached && mixedBlock() === null;
    return {
      // A Retry under way cannot be repeated; any other action may replace the attempt under way
      retry: paused && running?.round !== 'retry',
      allStandard: paused && hiFi && (live.job.singleNative
        ? live.lastPolicy !== 'all-standard' && live.nativeStandardUsable
        : running?.policy !== 'all-standard'),
      mixed: paused && mixedOk && !live.disclosure && running?.policy !== 'mixed',
      approve:
        paused && mixedOk && !!live.disclosure && live.disclosure.revision === live.revision && running?.policy !== 'mixed',
      decline: paused && !!live.disclosure,
      cancel: true,
    };
  }

  function view() {
    if (!live) return null;
    const a = live.assessment;
    const running = live.running ?? live.queued;
    return {
      jobId: live.job.jobId,
      engine: live.job.engine,
      requested: live.job.assetMode,
      attempt: live.attempt,
      revision: live.revision,
      running: running ? { policy: running.policy, round: running.round, progress: running.progress ?? null } : null,
      nativeFault: live.nativeFault,
      paused: live.paused,
      firstFailureMs: live.firstFailureMs,
      failedRetries: live.failedRetries,
      thresholdReached: live.thresholdReached,
      assessment: a ? { issues: a.issues.map(copyIssue), complete: a.complete } : null,
      alternativeFault: live.alternativeFault,
      transportError: live.transportError,
      listChanged: live.listChanged,
      mixedBlock: live.thresholdReached ? mixedBlock() : null,
      disclosure: live.disclosure ? { ...live.disclosure, set: orderedSet(live.disclosure.set) } : null,
      actions: actions(),
      outcome: live.outcome,
    };
  }

  const update = () => deps.onUpdate?.(view());

  function stopClock() {
    if (live.timer !== null) clearTimer(live.timer);
    live.timer = null;
  }

  function startClock() {
    live.firstFailureMs = now();
    live.failedRetries = 0;
    trace('first-failure', { firstFailureMs: live.firstFailureMs });
    const owner = live;
    const arm = () => {
      const remaining = Math.max(0, MIXED_AFTER_MS - (now() - owner.firstFailureMs));
      owner.timer = setTimer(() => {
        if (live !== owner || owner.outcome || owner.thresholdReached) return;
        owner.timer = null;
        if (checkThreshold()) update();
        else arm();
      }, remaining);
    };
    arm();
  }

  /** Rechecks the threshold (the wake-up timer, a return to the page, input, a completion). */
  function checkThreshold() {
    if (!live || live.outcome || live.firstFailureMs === null || live.thresholdReached) return false;
    const elapsed = now() - live.firstFailureMs;
    if (live.failedRetries < MIXED_AFTER_RETRIES && elapsed < MIXED_AFTER_MS) return false;
    live.thresholdReached = true;
    stopClock();
    trace('threshold', { failedRetries: live.failedRetries, elapsedMs: elapsed });
    return true;
  }

  function wake() {
    if (checkThreshold()) update();
  }

  /** A new complete requested assessment replaces the earlier one: consent starts again. */
  function setAssessment(issues) {
    live.assessment = { issues: Object.freeze(issues.map(immutableIssue)), complete: true };
    live.revision += 1;
    live.disclosure = null;
    live.approval = null;
    trace('assessment', { set: sortedSet(live.assessment.issues), issues: issues.length });
  }

  function retireCheckedPartial() {
    if (live.job.checkedOutputVersion !== 2 || !live.assessment || live.assessment.complete) return;
    live.assessment = null;
    live.disclosure = null;
    live.approval = null;
    live.revision += 1;
  }

  function finish(status, extra = {}) {
    const owner = live;
    live.outcome = { jobId: live.job.jobId, engine: live.job.engine, status, ...extra };
    stopClock();
    const running = live.running;
    const resolve = owner.resolve;
    live.running = null;
    live.queued = null;
    owner.adapter = null;
    owner.resolve = null;
    running?.controller.abort();
    trace('end', { status, policy: extra.policy ?? null });
    try {
      live.job.release?.();
    } catch {
      // nothing more to let go of
    }
    retryPendingCleanup();
    const outcome = live.outcome;
    update();
    deps.onEnd?.(outcome);
    resolve(outcome);
    return outcome;
  }

  // The C04 result of every source of the PDF made under policy: what was drawn, and for a source
  // drawn in Lo-Fi instead of the Hi-Fi asked for, the failures that were disclosed for it. A
  // source drawn as asked has none, even if an earlier attempt failed it
  function results(policy, approved) {
    const failuresOf = new Map((live.assessment?.issues ?? []).map((i) => [i.assetId, i.failures]));
    return live.job.requirements.map((r) => {
      let drawn;
      if (r.variants === 'shared') drawn = 'shared';
      else if (policy === 'all-standard' || (policy === 'mixed' && approved.has(r.assetId))) drawn = 'standard';
      else drawn = live.job.assetMode;
      const downgraded = drawn === 'standard' && live.job.assetMode === 'lossless';
      return {
        assetId: r.assetId,
        copyIds: [...r.copyIds],
        requested: live.job.assetMode,
        drawn,
        failures: downgraded ? failuresOf.get(r.assetId) ?? [] : [],
      };
    });
  }

  /** One synchronous check and claim: one download, then the click's settings, in their order. */
  function publish(blob, policy, approved, attempt, retainBlob) {
    if (live.outcome || live.published) return;
    // A mixed PDF prints only under the consent given for this very attempt (see act 'approve')
    if (policy === 'mixed' && (live.approval?.attempt !== attempt ||
        live.approval.key !== setKey(orderedSet(live.job.requirements.filter((req) => approved.has(req.assetId)))))) {
      trace('unapproved', { lateAttempt: attempt });
      live.paused = true;
      update();
      return;
    }
    live.published = true;
    try {
      if (retainBlob) deps.download(blob, live.job.filename, retainBlob);
      else deps.download(blob, live.job.filename);
    } catch (error) {
      finish('failed', { policy, error: 'download' });
      return;
    }
    const res = results(policy, approved);
    const downgraded = [
      ...new Set(res.filter((r) => r.drawn === 'standard' && r.requested === 'lossless').flatMap((r) => r.copyIds)),
    ];
    trace('download', { policy });
    let saveFailed = false;
    try {
      saveFailed = deps.saveSettings(live.job.settings, live.job.saveOrder) === false;
    } catch {
      saveFailed = true;
    }
    finish('downloaded', { policy, results: res, downgraded, saveFailed });
  }

  function retainCleanup(error, release = error?.retryCleanup) {
    if (typeof release !== 'function') return;
    const prior = pendingCleanups.get(release);
    if (!prior) pendingCleanups.set(release, { primary: error, latest: error });
    else prior.latest = error;
  }

  function retryPendingCleanup() {
    for (const [release, record] of pendingCleanups) {
      try {
        release();
        pendingCleanups.delete(release);
      } catch (error) {
        record.latest = error;
      }
    }
    return pendingCleanups.size === 0;
  }

  function pauseForCleanup() {
    if (!live || live.outcome) return;
    const running = live.running;
    live.running = null;
    live.queued = null;
    running?.controller.abort();
    retireCheckedPartial();
    live.paused = true;
    live.disclosure = null;
    live.approval = null;
    live.transportError = { kind: 'cleanup' };
    update();
  }

  function releaseCheckedResult(res, primary) {
    const owner = res?.checked ?? res;
    if (typeof owner?.release !== 'function') return pendingCleanups.size === 0;
    const release = () => owner.release();
    try {
      release();
    } catch (cleanup) {
      const error = primary ? new AggregateError([primary, cleanup], 'Checked candidate cleanup failed') : cleanup;
      retainCleanup(error, release);
      trace('checked-release-failed');
    }
    return retryPendingCleanup();
  }

  function assertCheckedResult(job, attempt, policy, checked) {
    if (job.checkedOutputVersion !== 2 || checked?.version !== 2 || checked.jobId !== job.jobId ||
        checked.attempt !== attempt || checked.policy !== policy || checked.snapshotId !== job.snapshotId ||
        typeof checked.assertCurrent !== 'function' || typeof checked.release !== 'function' ||
        !Array.isArray(job.requirements) || !Array.isArray(checked.requirements) ||
        checked.requirements.length !== job.requirements.length) {
      throw new TypeError('Checked PDF candidate does not match the sealed job');
    }
    for (const [index, req] of job.requirements.entries()) {
      const actual = checked.requirements[index];
      if (!Object.hasOwn(job.requirements, index) || !Object.hasOwn(checked.requirements, index) ||
          !req || !actual || actual.assetId !== req.assetId || actual.role !== req.role || actual.variants !== req.variants ||
          !Array.isArray(req.copyIds) || !Array.isArray(actual.copyIds) || actual.copyIds.length !== req.copyIds.length) {
        throw new TypeError('Checked PDF candidate does not match the sealed job');
      }
      for (const [i, id] of req.copyIds.entries()) {
        if (!Object.hasOwn(req.copyIds, i) || !Object.hasOwn(actual.copyIds, i) || actual.copyIds[i] !== id) {
          throw new TypeError('Checked PDF candidate does not match the sealed copies');
        }
      }
    }
    checked.assertCurrent();
  }

  function assertCheckedPdf(job, policy, approved, checked) {
    const alternative = policy !== 'requested';
    if ((alternative && !job.singleNative) || checked.qualityChecks !== undefined) {
      const assessed = checkedQualityIssues(job.requirements, job.assetMode,
        policy === 'all-standard' ? policy : 'requested', checked.qualityChecks);
      if (policy === 'mixed') {
        const consent = job.requirements.filter((req) => approved.has(req.assetId));
        if (!checkedMixedMatches(job.requirements, assessed, consent)) throw new TypeError('Checked mixed plan changed');
      } else if (assessed.length) throw new TypeError('Checked PDF has unresolved source failures');
    }
    const sources = checked.sourceResults;
    if (!Array.isArray(sources) || !Object.isFrozen(sources) || sources.length !== job.requirements.length) {
      throw new TypeError('Incomplete checked PDF drawn sources');
    }
    for (const [index, req] of job.requirements.entries()) {
      const source = sources[index];
      const drawn = req.variants === 'shared' ? 'shared' :
        policy === 'all-standard' || (policy === 'mixed' && approved.has(req.assetId)) ? 'standard' : job.assetMode;
      if (!source || !Object.isFrozen(source) || source.assetId !== req.assetId || source.drawn !== drawn ||
          !Object.isFrozen(source.copyIds) || !sameCopyOrder(source.copyIds, req.copyIds)) {
        throw new TypeError('Checked PDF drawn sources differ from its policy');
      }
    }
    checked.assertCurrent();
  }

  function settle(owner, attempt, res) {
    if (!isCurrent(owner, attempt)) {
      if (!releaseCheckedResult(res, new Error('Checked candidate attempt retired'))) pauseForCleanup();
      trace('late', { lateJobId: owner.job.jobId, lateAttempt: attempt, kind: res?.kind ?? 'error' });
      return;
    }
    const { policy, round, approved, retryAfterFailure } = live.running;
    live.running = null;
    if (res?.kind === 'pdf' && res.blob) {
      const checked = owner.job.checkedOutputVersion !== undefined || !!res.checked;
      let primaryError;
      if (checked) settlingChecked = true;
      try {
        if (!retryPendingCleanup()) {
          primaryError = new Error('Checked resource cleanup remains pending');
          pauseForCleanup();
          return;
        }
        if (checked) {
          try {
            assertCheckedResult(owner.job, attempt, policy, res.checked);
            if (!owner.job.singleNative) assertCheckedPdf(owner.job, policy, approved, res.checked);
            if (policy === 'all-standard' && !owner.job.singleNative) {
              setAssessment(checkedQualityIssues(owner.job.requirements, owner.job.assetMode,
                'requested', res.checked.qualityChecks));
            }
          } catch (error) {
            primaryError = new TypeError('Checked PDF acceptance failed', { cause: error });
            settleError(owner, attempt, primaryError, true);
            return;
          }
        }
        if (round === 'diagnostic') {
          setAssessment([]);
          live.paused = true;
          update();
          return;
        }
        publish(res.blob, policy, approved, attempt, res.retainBlob);
      } finally {
        const clean = releaseCheckedResult(res, primaryError);
        if (checked) settlingChecked = false;
        if (!clean) pauseForCleanup();
      }
      return;
    }
    if (owner.job.singleNative && res?.kind === 'fit') {
      finish('fit', { rows: res.rows, policy, attempt });
      return;
    }
    if (owner.job.singleNative && res?.kind === 'fault') {
      live.nativeFault = res.fault;
      live.assessment = null;
      live.disclosure = null;
      live.approval = null;
      live.revision += 1;
      live.paused = true;
      update();
      return;
    }
    let issues = Array.isArray(res?.issues) ? res.issues : null;
    let checkedRequestedIssues;
    if (owner.job.checkedOutputVersion !== undefined || res?.checked) {
      try {
        assertCheckedResult(owner.job, attempt, policy, res.checked);
        if ((policy === 'mixed' ? res.kind !== 'plan-changed' : res.kind !== 'issues')) {
          throw new TypeError('Unexpected checked quality result');
        }
        issues = checkedQualityIssues(owner.job.requirements, owner.job.assetMode,
          policy === 'all-standard' ? policy : 'requested', res.checked.qualityChecks);
        if (policy === 'all-standard') {
          checkedRequestedIssues = checkedQualityIssues(owner.job.requirements, owner.job.assetMode,
            'requested', res.checked.qualityChecks);
        }
        if (owner.job.singleNative && policy !== 'all-standard' && owner.job.assetMode === 'lossless') {
          live.nativeStandardUsable = checkedQualityIssues(owner.job.requirements, owner.job.assetMode,
            'all-standard', res.checked.qualityChecks).length === 0;
        }
        if (policy !== 'mixed' && issues.length === 0) throw new TypeError('Empty checked failure assessment');
        if (policy === 'mixed' && checkedMixedMatches(owner.job.requirements, issues,
          owner.job.requirements.filter((req) => approved.has(req.assetId)))) {
          throw new TypeError('Checked mixed refusal has no plan change');
        }
      } catch (error) {
        if (!releaseCheckedResult(res, error)) {
          pauseForCleanup();
          return;
        }
        settleError(owner, attempt, error, true);
        return;
      }
      if (!releaseCheckedResult(res)) {
        pauseForCleanup();
        return;
      }
    }
    if (!issues || (res.kind !== 'issues' && res.kind !== 'plan-changed')) {
      settleError(owner, attempt, new Error('Malformed adapter result'), true);
      return;
    }
    live.paused = true;
    if (policy === 'all-standard') {
      // The alternative's own fault: kept apart from the requested assessment
      live.alternativeFault = { policy, issues };
      trace('alternative-failed', { issues: issues.length });
      if (checkedRequestedIssues) {
        if (checkedRequestedIssues.some(hasLossless) && live.firstFailureMs === null) startClock();
        setAssessment(checkedRequestedIssues);
      }
      if (!owner.job.singleNative && !live.assessment?.complete) {
        update();
        run('requested', 'diagnostic');
        return;
      }
      checkThreshold();
      update();
      return;
    }
    // requested (first, Retry or diagnostic) or mixed (changed plan): a complete current list
    const hiFi = issues.some(hasLossless);
    if (hiFi && live.firstFailureMs === null) startClock();
    if (retryAfterFailure && hiFi) {
      live.failedRetries += 1;
      trace('retry-failed', { failedRetries: live.failedRetries });
    }
    if (policy === 'requested' && round !== 'diagnostic') live.alternativeFault = null;
    live.listChanged = res.kind === 'plan-changed' && issues.length > 0;
    setAssessment(issues);
    checkThreshold();
    update();
  }

  function settleError(owner, attempt, error, malformed = false) {
    retainCleanup(error);
    const clean = retryPendingCleanup();
    if (live !== owner || (!malformed && !isCurrent(owner, attempt))) {
      trace('late', { lateJobId: owner.job.jobId, lateAttempt: attempt, kind: 'error' });
      if (!clean) pauseForCleanup();
      return;
    }
    live.running = null;
    if (!clean) {
      pauseForCleanup();
      return;
    }
    const kind = error?.name === 'ServerOutdatedError' ? 'outdated' : error?.kind === 'request' ? 'request' : error instanceof TypeError ? 'invalid' : 'transport';
    trace('error', { kind });
    if (kind !== 'transport') {
      finish('failed', { error: kind, ...(kind === 'request' && error?.detail?.reason === 'invalid-custom-back'
        ? { reason: 'invalid-custom-back' } : owner.job.singleNative && kind === 'request' && error?.detail?.reason === 'title-unavailable' &&
          typeof error.detail.name === 'string' ? { reason: 'title-unavailable', name: error.detail.name } : {}) });
      return;
    }
    // A transport or generic failure: no count, no clock, no consent; Retry or Cancel
    if (owner.job.checkedOutputVersion === 2) {
      live.assessment = null;
      live.disclosure = null;
      live.approval = null;
      live.revision += 1;
    }
    live.transportError = { kind: error?.name === 'QuotaExceededError' ? 'capacity' : error?.kind ?? 'transport' };
    live.paused = true;
    checkThreshold();
    update();
  }

  function run(policy, round, approvedSet = null) {
    if (round !== 'initial') retireCheckedPartial();
    if (!retryPendingCleanup()) {
      pauseForCleanup();
      return;
    }
    if (live.job.checkedOutputVersion === 2 && pendingCheckedAttempts.size) {
      // Take the action immediately and retire the old owner, but do not open
      // another checked attempt until its candidate/cleanup has settled.
      const old = live.running;
      live.running = null;
      live.queued = { policy, round, approvedSet };
      old?.controller.abort();
      trace('superseded', { oldAttempt: old?.attempt });
      update();
      return;
    }
    if (live.running) {
      // An alternative (or a new Retry) retires the active attempt first: it can never count
      const old = live.running;
      live.running = null;
      old.controller.abort();
      trace('superseded', { oldAttempt: old.attempt });
    }
    if (round !== 'initial') live.attempt += 1;
    if (policy !== 'mixed') live.approval = null;
    const attempt = live.attempt;
    const controller = new AbortController();
    const approved = new Set((approvedSet ?? []).map((s) => s.assetId));
    const owner = live;
    live.running = { attempt, policy, round, controller, approved,
      retryAfterFailure: policy === 'requested' && round === 'retry' && live.firstFailureMs !== null };
    if (owner.job.singleNative) live.paused = false;
    live.transportError = null;
    live.nativeFault = null;
    live.nativeStandardUsable = false;
    live.lastPolicy = policy;
    trace('run', { policy, round });
    update();
    if (!isCurrent(owner, attempt)) return;
    let call;
    const checkedAttempt = live.job.checkedOutputVersion === 2 ? { owner, attempt } : null;
    if (checkedAttempt) pendingCheckedAttempts.add(checkedAttempt);
    try {
      call = Promise.resolve(
        live.adapter.run({
          jobId: live.job.jobId,
          attempt,
          policy,
          approved: policy === 'mixed' ? approvedSet.map((s) => ({ assetId: s.assetId, copyIds: [...s.copyIds] })) : [],
          signal: controller.signal,
          onFirstFailure: (issue) => firstFailure(owner, attempt, issue),
          ...(owner.job.singleNative ? { onProgress(progress) {
            if (!isCurrent(owner, attempt)) return;
            const { completed, total } = progress;
            if (!Number.isSafeInteger(completed) || !Number.isSafeInteger(total) ||
                completed < 0 || total <= 0 || completed > total) return;
            const previous = live.running.progress;
            if (previous?.completed === completed && previous.total === total) return;
            live.running.progress = { completed, total };
            update();
          } } : {}),
        })
      );
    } catch (err) {
      call = Promise.reject(err);
    }
    call.then(
      (res) => {
        pendingCheckedAttempts.delete(checkedAttempt);
        settle(owner, attempt, res);
        resumeQueued(owner);
      },
      (err) => {
        pendingCheckedAttempts.delete(checkedAttempt);
        settleError(owner, attempt, err);
        resumeQueued(owner);
      }
    );
  }

  function resumeQueued(owner) {
    if (live !== owner || owner.outcome || !owner.queued || pendingCheckedAttempts.size) return;
    const { policy, round, approvedSet } = owner.queued;
    owner.queued = null;
    run(policy, round, approvedSet);
  }

  /** The browser's early report of the first typed Hi-Fi failure of a requested attempt. */
  function firstFailure(owner, attempt, issue) {
    if (!isCurrent(owner, attempt) || live.running.policy !== 'requested') return;
    if (!issue || !hasLossless(issue)) return;
    const checked = owner.job.checkedOutputVersion === 2;
    if (checked) {
      const requirement = owner.job.requirements.find((req) => req.assetId === issue.assetId);
      if (owner.job.assetMode !== 'lossless' || requirement?.variants !== 'paired' ||
          !sameCopyOrder(issue.copyIds, requirement.copyIds) || issue.standardUsable !== null ||
          issue.failures.length !== 1 || !sourceFailureReasons.has(issue.failures[0].reason)) return;
      if (live.assessment && (live.assessment.complete || live.assessment.attempt !== attempt)) {
        // A new checked failure starts a new incomplete list immediately.
        // A prior complete disclosure cannot describe this new assessment.
        live.assessment = null;
        live.disclosure = null;
        live.approval = null;
      }
    }
    if (live.firstFailureMs === null) startClock();
    // Known failures are shown while the assessment is collected, without
    // consent. For legacy adapters an earlier complete list stays visible.
    if (!live.assessment?.complete) {
      const known = live.assessment?.issues ?? [];
      if (!known.some((i) => i.assetId === issue.assetId)) {
        live.assessment = { issues: Object.freeze([...known, immutableIssue(issue)]), complete: false, attempt };
        if (checked) live.revision += 1;
      }
    }
    live.paused = true;
    update();
  }

  return {
    /** Starts a sealed job. A revised native fit uses the next attempt number.
     * Mixed consent was scoped to the prior attempt and must be given again. */
    start(job, adapter, { attempt = 0, policy = 'requested' } = {}) {
      if (live && !live.outcome) throw new Error('A PDF job is already running');
      if (!Number.isSafeInteger(attempt) || attempt < 0 ||
          (job.singleNative ? !['requested', 'all-standard'].includes(policy) : attempt !== 0 || policy !== 'requested')) {
        throw new TypeError('Invalid initial PDF attempt');
      }
      if (settlingChecked || pendingCheckedAttempts.size || !retryPendingCleanup()) {
        throw new Error('Previous checked PDF resources are still being retired');
      }
      const revision = job.singleNative && live?.job.jobId === job.jobId ? live.revision + 1 : 0;
      if (revision) {
        const revisedPolicy = live.outcome?.policy === 'mixed' ? 'requested' : live.outcome?.policy;
        if (live.outcome?.status !== 'fit' || attempt !== live.attempt + 1 ||
            job.snapshotId !== live.job.snapshotId || policy !== revisedPolicy) {
          throw new TypeError('Native PDF revision does not follow the measured attempt');
        }
      }
      live = {
        job,
        adapter,
        attempt,
        revision,
        nativeFault: null,
        nativeStandardUsable: false,
        lastPolicy: policy,
        firstFailureMs: null,
        failedRetries: 0,
        thresholdReached: false,
        timer: null,
        running: null,
        queued: null,
        paused: false,
        assessment: null,
        alternativeFault: null,
        transportError: null,
        listChanged: false,
        disclosure: null,
        approval: null,
        published: false,
        outcome: null,
        resolve: null,
      };
      const done = new Promise((resolve) => {
        live.resolve = resolve;
      });
      trace('start', { engine: job.engine, requested: job.assetMode });
      run(policy, 'initial');
      return done;
    },

    /**
     * A user action on the panel as it was shown at `revision`: 'retry', 'all-standard', 'mixed'
     * (show the disclosure), 'approve' (consent to exactly that disclosure), 'decline' or 'cancel'.
     * Returns whether it was taken: an action from an older disclosure, a repeated one or one the
     * job does not offer now does nothing.
     */
    act(action, revision, jobId = live?.job.jobId) {
      if (!live || live.outcome || live.job.jobId !== jobId) return false;
      if (checkThreshold()) update();
      const can = actions();
      if (action === 'cancel') {
        finish('cancelled');
        return true;
      }
      if (revision !== live.revision) {
        trace('stale-action', { action, shownRevision: revision });
        return false;
      }
      if (action === 'retry' && can.retry) {
        run('requested', 'retry');
        return true;
      }
      if (action === 'all-standard' && can.allStandard) {
        if (live.disclosure) live.revision += 1;
        live.disclosure = null;
        run('all-standard', 'alternative');
        return true;
      }
      if (action === 'mixed' && can.mixed) {
        const set = Object.freeze(sortedSet(live.assessment.issues).map((row) =>
          Object.freeze({ ...row, copyIds: Object.freeze(row.copyIds) })));
        live.disclosure = Object.freeze({ revision: live.revision, set, key: setKey(set) });
        trace('disclosure', { set: orderedSet(set) });
        update();
        return true;
      }
      if (action === 'approve' && can.approve) {
        const { set, key } = live.disclosure;
        if (key !== setKey(set) || key !== setKey(sortedSet(live.assessment.issues))) {
          live.disclosure = null;
          live.revision += 1;
          update();
          return false;
        }
        live.approval = Object.freeze({ revision: live.revision, attempt: live.attempt + 1, key });
        // Consuming a disclosure retires its actions. Any later mixed attempt needs a fresh one.
        live.disclosure = null;
        live.revision += 1;
        trace('approve', { set: orderedSet(set) });
        run('mixed', 'alternative', set);
        return true;
      }
      if (action === 'decline' && can.decline) {
        live.disclosure = null;
        live.revision += 1;
        trace('decline');
        update();
        return true;
      }
      return false;
    },

    /** Rechecks the time threshold now (page shown again, user input). */
    wake,

    view,
  };
}

// ---- The recovery panel beside Export PDF ----------------------------------------------------

// The part a source role names (roles from the C05 draw plan, see jobRequirements in js/pdf.js)
const PART_KEYS = {
  frame: 'qualityPartFrame',
  donor: 'qualityPartLinkRating',
  digit: 'qualityPartLinkRating',
  marker: 'qualityPartLinkMarker',
  border: 'qualityPartBorder',
  attribute: 'qualityPartAttribute',
  stars: 'qualityPartStars',
  icon: 'qualityPartIcon',
  logo: 'qualityPartLogo',
  back: 'qualityPartBack',
  font: 'qualityPartFont',
  'name-font': 'qualityPartFont',
  'name-recipes': 'qualityPartNameRecipes',
  'name-pattern': 'qualityPartNamePattern',
};
const REASON_KEYS = {
  missing: 'pdfJobReasonMissing',
  load: 'pdfJobReasonLoad',
  decode: 'pdfJobReasonDecode',
  invalid: 'pdfJobReasonInvalid',
  timeout: 'pdfJobReasonTimeout',
};

/**
 * Shows a PDF job in the panel beside Export PDF (C04 v1): its progress, the sources that failed
 * and the copies they affect, and its choices as native buttons, never on the card pixels or in
 * the PDF. Each transition is announced once in the polite live region. Focus never moves on a
 * timeout; a button that goes away while focused hands the focus to the panel's heading, and a
 * panel that closes with the focus inside hands it to Export PDF (or the heading).
 * @param {{ section: HTMLElement, heading: HTMLElement, status: HTMLElement, panel: HTMLElement,
 *   list: HTMLElement, note: HTMLElement, exportButton: HTMLElement, buttons: Record<string,
 *   HTMLButtonElement> }} el buttons: retry, allStandard, mixed, approve, decline, cancel
 * @param {{ t: (lang: string, key: string, params?: object) => string, lang: () => string,
 *   act: (action: string, revision: number) => void }} host
 */
export function createPdfJobPanel(el, host) {
  let shown = null;
  let preparing = false;
  let job = null;
  let announced = '';
  const ACTIONS = {
    retry: 'retry',
    allStandard: 'all-standard',
    mixed: 'mixed',
    approve: 'approve',
    decline: 'decline',
    cancel: 'cancel',
  };
  for (const [name, action] of Object.entries(ACTIONS)) {
    el.buttons[name]?.addEventListener('click', () => {
      if (shown) host.act(action, shown.revision, shown.jobId);
      else if (preparing && action === 'cancel') host.cancelPreparation?.();
    });
  }

  const tr = (key, params) => host.t(host.lang(), key, params);
  const partOf = (assetId) => {
    const role = job?.requirements.find((r) => r.assetId === assetId)?.role ?? (assetId.startsWith('back:') ? 'back' : 'frame');
    return tr(PART_KEYS[role] ?? 'qualityPartFrame');
  };
  // "Name (Main 3), 2 copies" rows for the copies a source affects, by run in print order
  const copyRows = (copyIds) => {
    const ids = new Set(copyIds);
    return (job?.runs ?? [])
      .map((run) => ({ run, count: run.copyIds.filter((id) => ids.has(id)).length }))
      .filter(({ count }) => count > 0)
      .map(({ run, count }) => ({ name: run.name, section: run.sectionName, position: run.position, count }));
  };

  function row(issue, disclosed) {
    const li = document.createElement('li');
    const part = partOf(issue.assetId);
    const reasons = [...new Set((issue.failures ?? []).map((f) => tr(REASON_KEYS[f.reason] ?? 'pdfJobReasonLoad')))];
    const copies = copyRows(issue.copyIds);
    const damagedFrame = job?.singleNative && job.requirements.some(({ assetId, role }) =>
      assetId === issue.assetId && role === 'frame') && issue.failures.some(({ reason }) => ['decode', 'invalid'].includes(reason));
    const head = document.createElement('span');
    head.textContent = disclosed ? tr('pdfJobDisclosurePart', { part }) : tr('pdfJobFailurePart', { part, reasons: reasons.join(', ') });
    const sub = document.createElement('ul');
    for (const c of copies) {
      const item = document.createElement('li');
      const label = tr('pdfJobCopyRow', c);
      item.textContent = damagedFrame
        ? `${tr('pdfJobDamagedFrame', { frame: issue.assetId.slice(issue.assetId.indexOf(':') + 1), name: c.name })} ${label}`
        : label;
      sub.append(item);
    }
    li.append(head, sub);
    return li;
  }

  function nativeFaultRows(fault) {
    if (!fault) return [];
    return copyRows(fault.copyIds).map(({ name, section, position, count }) => {
      const item = document.createElement('li');
      item.textContent = `${tr('pdfJobMissingPicture', { name })} ${tr('pdfJobCopyRow', { name, section, position, count })}`;
      return item;
    });
  }

  function assessmentNote(view) {
    if (view.disclosure) return tr('pdfJobKeepsHiFi');
    const a = view.assessment;
    if (a?.complete && a.issues.length === 0) return tr('pdfJobRecovered');
    const both = a?.issues.find((i) => i.standardUsable === false);
    if (both) return tr('pdfJobBothFailed', { part: partOf(both.assetId) });
    const shared = a?.issues.find((i) => i.failures.every((f) => f.variant !== 'lossless'));
    if (shared) return tr('pdfJobSharedFailed', { part: partOf(shared.assetId) });
    if (view.thresholdReached && view.mixedBlock === null) return tr('pdfJobMixedReady');
    if (a?.issues.length) return tr('pdfJobNothingSaved');
    return '';
  }

  function noteFor(view) {
    if (view.outcome) return '';
    const notes = [];
    if (view.transportError) {
      const { kind } = view.transportError;
      const key = kind === 'fit' ? 'fitCheckFailed' :
        kind === 'material' || kind === 'capacity' ? 'pdfJobContentFailed' : 'pdfJobTransportFailed';
      notes.push(tr(key));
    }
    if (view.nativeFault) notes.push(tr('pdfJobNothingSaved'));
    if (view.alternativeFault) {
      const part = view.alternativeFault.issues.map((i) => partOf(i.assetId)).join(', ');
      notes.push(tr('pdfJobAllStandardFailed', { part }));
    }
    if (view.listChanged && !view.disclosure) notes.push(tr('pdfJobListChanged'));
    notes.push(assessmentNote(view));
    return notes.filter(Boolean).join(' ');
  }

  function statusFor(view) {
    const o = view.outcome;
    if (o) {
      if (o.status === 'cancelled') return tr('pdfJobCancelled');
      if (o.status === 'fit') return tr('fitExportTitle');
      if (o.status === 'failed') {
        if (o.error === 'request' && o.reason === 'title-unavailable') return tr('pdfJobTitleFailed', { name: o.name });
        const key = o.error === 'outdated' ? 'pdfJobServerOld' : o.error === 'request' ? 'pdfJobContentFailed' : 'pdfJobTransportFailed';
        return tr(key);
      }
      const done = o.policy === 'mixed'
        ? tr('pdfJobDoneMixed', { count: o.downgraded.length })
        : tr(o.policy === 'all-standard' || view.requested === 'standard' ? 'pdfJobDoneLoFi' : 'pdfJobDoneHiFi');
      return o.saveFailed ? `${done} ${tr('pdfJobSaveFailed')}` : done;
    }
    if (view.running && !view.paused) {
      if (view.running.progress) return tr('pdfJobNativeProgress', view.running.progress);
      return tr(view.running.round === 'initial' ? 'pdfJobPreparing' : 'pdfJobChecking');
    }
    const hiFi = (view.assessment?.issues ?? []).filter((i) => i.failures.some((f) => f.variant === 'lossless'));
    if (hiFi.length > 0) {
      const paused = tr('pdfJobPaused', { count: hiFi.length });
      return view.actions.mixed || view.actions.approve ? `${paused} ${tr('pdfJobMixedReady')}` : paused;
    }
    return noteFor(view) || tr('pdfJobChecking');
  }

  return {
    /** The sealed job's display facts: requirements and runs ({ copyIds, name, sectionName, position }). */
    setJob(facts) {
      job = facts;
      announced = '';
    },

    /** Draws the accepted export's preparation or the controller's current view. */
    render(view, options = {}) {
      shown = view;
      preparing = options.preparing === true;
      const focusInside = el.section.contains(document.activeElement);
      const active = preparing || (!!view && !view.outcome);
      el.section.classList.toggle('is-active', active);
      el.panel.hidden = !active;
      // One polite announcement per transition (phase, list revision, threshold, outcome)
      const key = view
        ? JSON.stringify([host.lang(), view.outcome?.status, view.paused, view.revision, view.thresholdReached, view.running?.round, view.running?.progress, !!view.transportError, !!view.alternativeFault, !!view.disclosure, view.listChanged])
        : preparing ? tr('pdfJobPreparing') : '';
      if (key !== announced) {
        announced = key;
        const status = view ? statusFor(view) : key;
        if (el.status.textContent !== status) el.status.textContent = status;
      }
      if (!active) {
        if (focusInside && document.activeElement !== el.heading) {
          (el.exportButton && !el.exportButton.disabled ? el.exportButton : el.heading).focus();
        }
        return;
      }
      const disclosed = view?.disclosure;
      const issues = disclosed
        ? view.assessment.issues.filter((i) => disclosed.set.some((s) => s.assetId === i.assetId))
        : view?.assessment?.issues ?? [];
      const showIssues = !!view && (!job?.singleNative || view.paused);
      el.list.replaceChildren(...(showIssues
        ? [...issues.map((i) => row(i, !!disclosed)), ...nativeFaultRows(view.nativeFault)]
        : []));
      el.note.textContent = showIssues ? noteFor(view) : '';
      let lostFocus = false;
      for (const name of Object.keys(ACTIONS)) {
        const button = el.buttons[name];
        if (!button) continue;
        const on = preparing ? name === 'cancel' : !!view.actions[name];
        if (!on && document.activeElement === button) lostFocus = true;
        button.hidden = !on;
        button.disabled = !on;
        // A choice's explanation shows with it: words, not a tooltip
        const help = button.getAttribute('aria-describedby');
        if (help) document.getElementById(help)?.toggleAttribute('hidden', !on);
      }
      if (lostFocus) el.heading.focus();
    },
    finishPreparation(status) {
      if (!preparing) return;
      this.render(null);
      if (status) el.status.textContent = status;
    },
    retranslate() {
      if (shown || preparing) this.render(shown, { preparing });
    },
  };
}
