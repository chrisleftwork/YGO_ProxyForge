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
const sortedSet = (issues) =>
  issues
    .filter(hasLossless)
    .map((i) => ({ assetId: i.assetId, copyIds: [...i.copyIds].sort() }))
    .sort((a, b) => (a.assetId < b.assetId ? -1 : a.assetId > b.assetId ? 1 : 0));
const setKey = (set) => JSON.stringify(set);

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
    const running = live.running;
    const hiFi = hiFiIssues().length > 0;
    const paused = live.paused;
    const mixedOk = live.thresholdReached && mixedBlock() === null;
    return {
      // A Retry under way cannot be repeated; any other action may replace the attempt under way
      retry: paused && running?.round !== 'retry',
      allStandard: paused && hiFi && running?.policy !== 'all-standard',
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
    return {
      jobId: live.job.jobId,
      engine: live.job.engine,
      requested: live.job.assetMode,
      attempt: live.attempt,
      revision: live.revision,
      running: live.running ? { policy: live.running.policy, round: live.running.round } : null,
      paused: live.paused,
      firstFailureMs: live.firstFailureMs,
      failedRetries: live.failedRetries,
      thresholdReached: live.thresholdReached,
      assessment: a ? { issues: a.issues, complete: a.complete } : null,
      alternativeFault: live.alternativeFault,
      transportError: live.transportError,
      listChanged: live.listChanged,
      mixedBlock: live.thresholdReached ? mixedBlock() : null,
      disclosure: live.disclosure,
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
    live.assessment = { issues, complete: true };
    live.revision += 1;
    live.disclosure = null;
    live.approval = null;
    trace('assessment', { set: sortedSet(issues), issues: issues.length });
  }

  function finish(status, extra = {}) {
    const owner = live;
    live.outcome = { jobId: live.job.jobId, engine: live.job.engine, status, ...extra };
    stopClock();
    const running = live.running;
    live.running = null;
    running?.controller.abort();
    trace('end', { status, policy: extra.policy ?? null });
    try {
      live.job.release?.();
    } catch {
      // nothing more to let go of
    }
    const outcome = live.outcome;
    update();
    deps.onEnd?.(outcome);
    owner.resolve(outcome);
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
  function publish(blob, policy, approved, attempt) {
    if (live.outcome || live.published) return;
    // A mixed PDF prints only under the consent given for this very attempt (see act 'approve')
    if (policy === 'mixed' && live.approval?.attempt !== attempt) {
      trace('unapproved', { lateAttempt: attempt });
      live.paused = true;
      update();
      return;
    }
    live.published = true;
    try {
      deps.download(blob, live.job.filename);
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

  function settle(owner, attempt, res) {
    if (!isCurrent(owner, attempt)) {
      trace('late', { lateJobId: owner.job.jobId, lateAttempt: attempt, kind: res?.kind ?? 'error' });
      return;
    }
    const { policy, round, approved, retryAfterFailure } = live.running;
    live.running = null;
    if (res?.kind === 'pdf' && res.blob) {
      if (round === 'diagnostic') {
        setAssessment([]);
        live.paused = true;
        update();
        return;
      }
      publish(res.blob, policy, approved, attempt);
      return;
    }
    const issues = Array.isArray(res?.issues) ? res.issues : null;
    if (!issues || (res.kind !== 'issues' && res.kind !== 'plan-changed')) {
      settleError(owner, attempt, new Error('Malformed adapter result'), true);
      return;
    }
    live.paused = true;
    if (policy === 'all-standard') {
      // The alternative's own fault: kept apart from the requested assessment
      live.alternativeFault = { policy, issues };
      trace('alternative-failed', { issues: issues.length });
      if (!live.assessment?.complete) {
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
    if (live !== owner || (!malformed && !isCurrent(owner, attempt))) {
      trace('late', { lateJobId: owner.job.jobId, lateAttempt: attempt, kind: 'error' });
      return;
    }
    live.running = null;
    const kind = error?.name === 'ServerOutdatedError' ? 'outdated' : error?.kind === 'request' ? 'request' : error instanceof TypeError ? 'invalid' : 'transport';
    trace('error', { kind });
    if (kind !== 'transport') {
      finish('failed', { error: kind });
      return;
    }
    // A transport or generic failure: no count, no clock, no consent; Retry or Cancel
    live.transportError = { kind: error?.kind ?? 'transport' };
    live.paused = true;
    checkThreshold();
    update();
  }

  function run(policy, round, approvedSet = null) {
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
    live.transportError = null;
    trace('run', { policy, round });
    update();
    let call;
    try {
      call = Promise.resolve(
        live.adapter.run({
          jobId: live.job.jobId,
          attempt,
          policy,
          approved: policy === 'mixed' ? approvedSet.map((s) => ({ assetId: s.assetId, copyIds: [...s.copyIds] })) : [],
          signal: controller.signal,
          onFirstFailure: (issue) => firstFailure(owner, attempt, issue),
        })
      );
    } catch (err) {
      call = Promise.reject(err);
    }
    call.then(
      (res) => settle(owner, attempt, res),
      (err) => settleError(owner, attempt, err)
    );
  }

  /** The browser's early report of the first typed Hi-Fi failure of a requested attempt. */
  function firstFailure(owner, attempt, issue) {
    if (!isCurrent(owner, attempt) || live.running.policy !== 'requested') return;
    if (!issue || !hasLossless(issue)) return;
    if (live.firstFailureMs === null) startClock();
    // Known failures are shown while the first assessment is collected: never a disclosure to
    // consent to. A complete earlier assessment stays the one shown until this round completes
    if (!live.assessment?.complete) {
      const known = live.assessment?.issues ?? [];
      if (!known.some((i) => i.assetId === issue.assetId)) {
        live.assessment = { issues: [...known, issue], complete: false };
      }
    }
    live.paused = true;
    update();
  }

  return {
    /** Starts a sealed job (one per page): attempt 0 runs the requested plan. */
    start(job, adapter) {
      if (live && !live.outcome) throw new Error('A PDF job is already running');
      live = {
        job,
        adapter,
        attempt: 0,
        revision: 0,
        firstFailureMs: null,
        failedRetries: 0,
        thresholdReached: false,
        timer: null,
        running: null,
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
      run('requested', 'initial');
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
        const set = sortedSet(live.assessment.issues);
        live.disclosure = { revision: live.revision, set, key: setKey(set) };
        trace('disclosure', { set });
        update();
        return true;
      }
      if (action === 'approve' && can.approve) {
        const { set } = live.disclosure;
        live.approval = { revision: live.revision, attempt: live.attempt + 1, key: live.disclosure.key };
        // Consuming a disclosure retires its actions. Any later mixed attempt needs a fresh one.
        live.disclosure = null;
        live.revision += 1;
        trace('approve', { set });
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
    const head = document.createElement('span');
    head.textContent = disclosed ? tr('pdfJobDisclosurePart', { part }) : tr('pdfJobFailurePart', { part, reasons: reasons.join(', ') });
    const sub = document.createElement('ul');
    for (const c of copies) {
      const item = document.createElement('li');
      item.textContent = tr('pdfJobCopyRow', c);
      sub.append(item);
    }
    li.append(head, sub);
    return li;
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
    if (view.transportError) notes.push(tr('pdfJobTransportFailed'));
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
      if (o.status === 'failed') {
        const key = o.error === 'outdated' ? 'pdfJobServerOld' : o.error === 'request' ? 'pdfJobContentFailed' : 'pdfJobTransportFailed';
        return tr(key);
      }
      const done = o.policy === 'mixed'
        ? tr('pdfJobDoneMixed', { count: o.downgraded.length })
        : tr(o.policy === 'all-standard' || view.requested === 'standard' ? 'pdfJobDoneLoFi' : 'pdfJobDoneHiFi');
      return o.saveFailed ? `${done} ${tr('pdfJobSaveFailed')}` : done;
    }
    if (view.running && !view.paused) return tr(view.running.round === 'initial' ? 'pdfJobPreparing' : 'pdfJobChecking');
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

    /** Draws a controller view (see createPdfJobController's view). */
    render(view) {
      shown = view;
      const focusInside = el.section.contains(document.activeElement);
      const active = !!view && !view.outcome;
      el.section.classList.toggle('is-active', active);
      el.panel.hidden = !active;
      // One polite announcement per transition (phase, list revision, threshold, outcome)
      const key = view
        ? JSON.stringify([host.lang(), view.outcome?.status, view.paused, view.revision, view.thresholdReached, view.running?.round, !!view.transportError, !!view.alternativeFault, !!view.disclosure, view.listChanged])
        : '';
      if (view && key !== announced) {
        announced = key;
        const status = statusFor(view);
        if (el.status.textContent !== status) el.status.textContent = status;
      }
      if (!active) {
        if (focusInside && document.activeElement !== el.heading) {
          (el.exportButton && !el.exportButton.disabled ? el.exportButton : el.heading).focus();
        }
        return;
      }
      const disclosed = view.disclosure;
      const issues = disclosed
        ? view.assessment.issues.filter((i) => disclosed.set.some((s) => s.assetId === i.assetId))
        : view.assessment?.issues ?? [];
      el.list.replaceChildren(...issues.map((i) => row(i, !!disclosed)));
      el.note.textContent = noteFor(view);
      let lostFocus = false;
      for (const name of Object.keys(ACTIONS)) {
        const button = el.buttons[name];
        if (!button) continue;
        const on = !!view.actions[name];
        if (!on && document.activeElement === button) lostFocus = true;
        button.hidden = !on;
        button.disabled = !on;
        // A choice's explanation shows with it: words, not a tooltip
        const help = button.getAttribute('aria-describedby');
        if (help) document.getElementById(help)?.toggleAttribute('hidden', !on);
      }
      if (lostFocus) el.heading.focus();
    },
    retranslate() {
      if (shown) this.render(shown);
    },
  };
}
