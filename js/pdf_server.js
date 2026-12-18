/**
 * Local Python Backend PDF Client
 * Detects whether the app is served by the local FastAPI + Pillow + ReportLab backend
 * and sends deck models to POST /api/export-pdf for fast multi-threaded PDF export.
 */

import { normalizeAssetMode } from './assets.js';

/**
 * What the local server offers, from its health answer (read with no-store, so a server restarted
 * since, or a pack installed or removed since, is seen on the next page load).
 * @returns {Promise<{ python: boolean, losslessAssets: boolean }>} python: the page is served by the
 *   local FastAPI backend; losslessAssets: that backend has the whole lossless pack (an older server
 *   without the field has not)
 */
export async function detectLocalBackend() {
  const none = { python: false, losslessAssets: false };
  const host = window.location.hostname;
  if (host !== '127.0.0.1' && host !== 'localhost') {
    return none;
  }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 1200);
  try {
    const resp = await fetch('/api/health', { signal: controller.signal, cache: 'no-store' });
    if (!resp.ok) return none;
    const data = await resp.json();
    const python = data?.status === 'ok' && data?.engine === 'python-pillow-reportlab';
    return { python, losslessAssets: python && data?.losslessAssets === true };
  } catch {
    return none;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * The server revision this app needs (see health in server/main.py): 2 answers /api/measure-text
 * with omitted counts; 3 takes PDF jobs (copy IDs, job attempt and policy, typed source failures
 * and echoed job headers, C04 v1). A server without "api" in its health answer is revision 1.
 */
export const SERVER_API = 3;

/** How long one local PDF request may take before it is given up (a transport failure). */
export const SERVER_PDF_WAIT_MS = 120000;

/** How long Export PDF waits for the server's text fit check (see measureTextViaPythonServer). */
export const TEXT_MEASURE_WAIT_MS = 30000;

/**
 * The server could not check how the card text fits: it failed, answered with results that are
 * not complete, or did not answer within TEXT_MEASURE_WAIT_MS. A PDF made by the server is not
 * made without that check (the browser's fonts wrap slightly differently from the server's).
 */
export class TextFitCheckError extends Error {
  constructor(message, options) {
    super(message, options);
    this.name = 'TextFitCheckError';
  }
}

/**
 * The text fit check failed because the local server is older than this app (SERVER_API): it was
 * started before the app's files were updated, and only a restart of the server mends it.
 */
export class ServerOutdatedError extends TextFitCheckError {
  constructor(message, options) {
    super(message, options);
    this.name = 'ServerOutdatedError';
  }
}

/** The codes of the server's 409 answers for sources a PDF needs (C04 v1). */
const LOSSLESS_ASSETS_UNAVAILABLE = 'lossless_assets_unavailable';
const REQUIRED_ASSET_UNAVAILABLE = 'required_asset_unavailable';
const ASSET_PLAN_CHANGED = 'asset_plan_changed';

/**
 * The pre-job (API 2) error for a refused lossless pack. No PDF path throws it any more (PDF jobs
 * get typed source results, see requestServerPdf); kept only while js/app.js still imports it.
 */
export class LosslessAssetsUnavailableError extends Error {
  constructor(message, options) {
    super(message, options);
    this.name = 'LosslessAssetsUnavailableError';
  }
}

/** The server's revision as its health answer gives it (1 if it has none), or null if it does not answer. */
async function serverApi() {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 1200);
  try {
    const resp = await fetch('/api/health', { signal: controller.signal, cache: 'no-store' });
    if (!resp.ok) return null;
    const api = (await resp.json())?.api;
    return Number.isInteger(api) ? api : 1;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

const isCount = (n) => Number.isInteger(n) && n >= 0;

/**
 * The results of /api/measure-text, if they hold one row for each box `expected` names, card by
 * card, each with whole numbers of lines, of lost lines (no more lost than there are lines) and of
 * characters on those (omitted, none when no line is lost).
 * @throws {TextFitCheckError} for anything else: a missing, extra, repeated or unknown box, a
 *   missing or extra card, or a row that is not a count
 */
function checkedMeasureResults(data, expected) {
  const fail = (why) => {
    throw new TextFitCheckError(`Server text measure answer is not complete: ${why}`);
  };
  const results = data?.results;
  if (!Array.isArray(results)) fail('no results');
  if (results.length !== expected.length) fail(`${results.length} cards for ${expected.length}`);
  return results.map((rows, i) => {
    if (!Array.isArray(rows)) fail(`card ${i} has no boxes`);
    const want = new Set(expected[i]);
    const byKey = new Map();
    for (const row of rows) {
      const key = row?.key;
      if (typeof key !== 'string' || !want.has(key)) fail(`card ${i} has an unknown box ${JSON.stringify(key)}`);
      if (byKey.has(key)) fail(`card ${i} has box ${key} twice`);
      if (
        !isCount(row.lines) ||
        !isCount(row.lost) ||
        row.lost > row.lines ||
        !isCount(row.omitted) ||
        (row.lost === 0 && row.omitted > 0)
      ) {
        const counts = { lines: row.lines, lost: row.lost, omitted: row.omitted };
        fail(`card ${i} box ${key} has ${JSON.stringify(counts)}`);
      }
      byKey.set(key, row);
    }
    for (const key of want) if (!byKey.has(key)) fail(`card ${i} has no box ${key}`);
    return byKey;
  });
}

/**
 * How the local server prints the text boxes of each model (see measure_card_text in
 * server/renderer.py): its fonts wrap slightly differently from the browser's. Waits
 * TEXT_MEASURE_WAIT_MS at most, for the answer and for all of its body; a later answer is dropped.
 * @param {object[]} models CardRenderModels
 * @param {string[][]} expected the keys of the boxes of each model (see measureCardText)
 * @returns {Promise<Map<string, { key: string, size: number, tight: boolean, lines: number,
 *   lost: number, omitted: number }>[]>} each model's boxes by key
 * @throws {TextFitCheckError} if the server fails, does not answer in time or answers with
 *   results that are not complete (see checkedMeasureResults): a ServerOutdatedError if the
 *   server is older than SERVER_API, whatever the failure
 */
export async function measureTextViaPythonServer(models, expected) {
  try {
    return await measureText(models, expected);
  } catch (err) {
    const api = await serverApi();
    if (api !== null && api < SERVER_API) {
      throw new ServerOutdatedError(`Local server is revision ${api}, the app needs ${SERVER_API}: ${err.message}`, {
        cause: err,
      });
    }
    throw err;
  }
}

async function measureText(models, expected) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TEXT_MEASURE_WAIT_MS);
  try {
    const resp = await fetch('/api/measure-text', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ models }),
      signal: controller.signal,
    });
    if (!resp.ok) throw new TextFitCheckError(`Server text measure error (${resp.status})`);
    return checkedMeasureResults(await resp.json(), expected);
  } catch (err) {
    if (err instanceof TextFitCheckError) throw err;
    const why = controller.signal.aborted ? `no answer in ${TEXT_MEASURE_WAIT_MS / 1000} s` : err.message;
    throw new TextFitCheckError(`Server text measure failed: ${why}`, { cause: err });
  } finally {
    clearTimeout(timer);
  }
}

// ---- PDF jobs (API 3, C04 v1) -----------------------------------------------------------------

const JOB_ID = /^[A-Za-z0-9_-]{1,64}$/;
const POLICIES = new Set(['requested', 'all-standard', 'mixed']);
const VARIANTS = new Set(['lossless', 'standard', 'shared']);
const REASONS = new Set(['missing', 'load', 'decode', 'invalid', 'timeout']);

/**
 * The local server could not make a job's PDF for a reason that says nothing about the card
 * images: no answer in time, a network or server error, a refused request or an answer that is
 * not what was asked for. It never counts as a failed Hi-Fi file (C04 v1): the user can retry or
 * cancel. kind: 'timeout', 'network', 'server', 'request' or 'protocol'.
 */
export class ServerJobError extends Error {
  constructor(kind, message, options) {
    super(message, options);
    this.name = 'ServerJobError';
    this.kind = kind;
  }
}

/**
 * The server's revision and model capabilities from a fresh health answer.
 * @returns {Promise<{ api: number, capabilities: object } | null>} null if it does not answer
 */
export async function serverCapabilities() {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 1200);
  try {
    const resp = await fetch('/api/health', { signal: controller.signal, cache: 'no-store' });
    if (!resp.ok) return null;
    const data = await resp.json();
    const api = Number.isInteger(data?.api) ? data.api : 1;
    const caps = data?.capabilities && typeof data.capabilities === 'object' ? data.capabilities : {};
    return { api, capabilities: caps };
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

/** Reads a Blob as a data: URL. */
function blobToDataUrl(blob) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onloadend = () => resolve(String(reader.result || ''));
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(blob);
  });
}

/**
 * The issues of a typed 409 answer for this job, checked: each names a source, the copies of this
 * request it affects, its failures and whether its Lo-Fi file was usable. Anything else is not
 * a source failure (null): it can never open the job's recovery choices.
 */
function checkedIssues(detail, job, copyIds) {
  if (detail?.jobId !== job.jobId || detail?.attempt !== job.attempt || !Array.isArray(detail?.issues)) return null;
  const seen = new Set();
  const issues = [];
  for (const issue of detail.issues) {
    const { assetId, copyIds: ids, failures, standardUsable } = issue ?? {};
    if (typeof assetId !== 'string' || !assetId || seen.has(assetId)) return null;
    seen.add(assetId);
    if (!Array.isArray(ids) || ids.length === 0 || new Set(ids).size !== ids.length) return null;
    if (!ids.every((id) => copyIds.has(id))) return null;
    if (!Array.isArray(failures) || failures.length === 0) return null;
    if (!failures.every((f) => VARIANTS.has(f?.variant) && REASONS.has(f?.reason))) return null;
    if (!(standardUsable === null || typeof standardUsable === 'boolean')) return null;
    issues.push({
      assetId,
      copyIds: [...ids],
      failures: failures.map(({ variant, reason }) => ({ variant, reason })),
      standardUsable,
    });
  }
  return issues;
}

/**
 * Asks the local server for one attempt of a PDF job and returns what it answered, without
 * downloading anything: only the PDF job controller publishes (C04 v1). The images, the custom back
 * and every photo are sent from the job's own bytes, never from a page URL that may be gone.
 * @param {{ jobId: string, attempt: number, policy: 'requested' | 'all-standard' | 'mixed',
 *   approved: { assetId: string, copyIds: string[] }[] }} job
 * @param {{ model: object, qty: number, copyIds: string[], photo?: Blob }[]} items in print order
 * @param {object} options the print options, with assetMode (the requested mode, always) and
 *   customBack (a Blob) for a custom back
 * @param {{ signal?: AbortSignal }} [control] aborting gives up the attempt (a transport failure)
 * @returns {Promise<{ kind: 'pdf', blob: Blob } | { kind: 'issues', code: string, issues: object[] }
 *   | { kind: 'plan-changed', issues: object[] }>}
 * @throws {ServerOutdatedError} the server is older than SERVER_API: nothing was sent
 * @throws {ServerJobError} for anything that is not a source result (see ServerJobError)
 * @throws {TypeError} for an unknown mode or policy, or a malformed job: nothing was sent
 */
export async function requestServerPdf(job, items, options, control = {}) {
  const assetMode = normalizeAssetMode(options.assetMode);
  if (!JOB_ID.test(job?.jobId ?? '') || !Number.isInteger(job.attempt) || job.attempt < 0) {
    throw new TypeError('Malformed PDF job');
  }
  if (!POLICIES.has(job.policy)) throw new TypeError(`Unknown PDF policy: ${String(job.policy)}`);
  const approved = job.policy === 'mixed' ? job.approved ?? [] : [];
  const copyIds = new Set();
  for (const item of items) {
    if (!Array.isArray(item.copyIds) || item.copyIds.length !== item.qty) throw new TypeError('Copy IDs do not match quantity');
    for (const id of item.copyIds) {
      if (copyIds.has(id)) throw new TypeError('Duplicate copy ID');
      copyIds.add(id);
    }
  }

  const caps = await serverCapabilities();
  if (caps === null) throw new ServerJobError('network', 'Local server did not answer its health check');
  if (caps.api < SERVER_API) {
    throw new ServerOutdatedError(`Local server is revision ${caps.api}, the app needs ${SERVER_API}`);
  }

  const payloadItems = await Promise.all(
    items.map(async ({ model, qty, copyIds: ids, photo }) => ({
      qty,
      copyIds: [...ids],
      model: photo ? { ...model, artworkUrl: await blobToDataUrl(photo), artworkFallbackUrl: '' } : { ...model },
    }))
  );
  const customBackDataUrl =
    options.backMode === 'custom' && options.customBack ? await blobToDataUrl(options.customBack) : '';

  const controller = new AbortController();
  const abort = () => controller.abort();
  control.signal?.addEventListener('abort', abort);
  if (control.signal?.aborted) controller.abort();
  const timer = setTimeout(abort, SERVER_PDF_WAIT_MS);
  let resp;
  let body;
  try {
    try {
      resp = await fetch('/api/export-pdf', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          items: payloadItems,
          options: {
            format: options.format,
            scale: options.scale,
            gap: options.gap,
            safetyMargin: options.safetyMargin,
            cutBorder: options.cutBorder,
            cropMarks: options.cropMarks,
            bleed: options.bleed,
            registrationMarks: options.registrationMarks,
            backMode: options.backMode,
            customBackDataUrl,
            watermark: options.watermark,
            assetMode,
          },
          job: { v: 1, jobId: job.jobId, attempt: job.attempt, policy: job.policy, approved },
        }),
        signal: controller.signal,
      });
      body = resp.ok ? await resp.blob() : await resp.text();
    } catch (err) {
      const kind = controller.signal.aborted ? 'timeout' : 'network';
      throw new ServerJobError(kind, `Local PDF request failed (${kind})`, { cause: err });
    }
  } finally {
    clearTimeout(timer);
    control.signal?.removeEventListener('abort', abort);
  }

  if (resp.ok) {
    const type = String(resp.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();
    const echoed =
      resp.headers.get('X-PF-Job') === job.jobId &&
      resp.headers.get('X-PF-Attempt') === String(job.attempt) &&
      resp.headers.get('X-PF-Policy') === job.policy;
    if (type !== 'application/pdf' || !(body.size > 0) || !echoed) {
      throw new ServerJobError('protocol', 'Local server answer does not match the PDF job');
    }
    return { kind: 'pdf', blob: body };
  }
  if (resp.status === 409) {
    let detail = null;
    try {
      detail = JSON.parse(body)?.detail;
    } catch {
      // not JSON: not a source result
    }
    const issues = checkedIssues(detail, job, copyIds);
    if (issues !== null) {
      if (detail.code === ASSET_PLAN_CHANGED && job.policy === 'mixed') return { kind: 'plan-changed', issues };
      if ((detail.code === LOSSLESS_ASSETS_UNAVAILABLE || detail.code === REQUIRED_ASSET_UNAVAILABLE) && issues.length > 0) {
        return { kind: 'issues', code: detail.code, issues };
      }
    }
    throw new ServerJobError('protocol', 'Local server answered 409 without a usable source result');
  }
  if (resp.status === 400) {
    const error = new ServerJobError('request', 'Local PDF rejected the captured content');
    try {
      const detail = JSON.parse(body)?.detail;
      if (typeof detail === 'string') error.detail = detail;
    } catch {
      // A non-JSON reply still represents a refused request, never a source failure.
    }
    throw error;
  }
  throw new ServerJobError('server', `Local PDF request failed (${resp.status})`);
}
